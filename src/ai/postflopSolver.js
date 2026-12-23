'use strict';

const { fastMonteCarloEquity } = require('./fastEval');
const { analyzeBoardAndHand } = require('./boardAnalyzer');
const { getFlopRangeStrategy, allocateHandToFlopStrategy } = require('./flopCbetChartEngine');
const { analyzeMultiwaySpot } = require('./multiwayEngine');
const { evaluateLeadBluff, evaluateCheckRaiseBluff, scoreBluffCandidate, theoreticalBluffShare } = require('./bluffEngine');
const { evaluateBluffCatch, shouldTrapCheckStrongHand, computeMDF, scoreBluffCatcher } = require('./bluffCatchEngine');
const { decidePreflopV2 } = require('./preflopEngine');
const { getBayesianExploitProfile } = require('./exploitEngine');
const { mergePersonaStyleMod, buildPersonaVillainGuessHint } = require('./personaEngine');

/**
 * Hold'em AI V2.5 Unified Postflop Solver & /api/gto-eval Review Engine
 *
 * Orchestrates all 5 GTO charts + 3 advanced strategic engines:
 *   1. flopCbetChartEngine  (184 Deep SRP/3BP + 20/30/40BB Short-Stack 49-Flop + BB Donk)
 *   2. multiwayEngine       (Per-seat 169-class ranges + 3p/4p/5+p C-bet contraction + Closing vs Sandwich)
 *   3. bluffEngine          (b/(1+2b) balanced bluff share + blocker scoring + scare-card barrels + Delayed C-Bet + XR semi-bluffs)
 *   4. bluffCatchEngine     (MDF 1/(1+b) + unblocking-bluffs ranking + line-inconsistency + maniac traps + 500BB 1-pair moat)
 *
 * Strict performance budget: < 2 ms avg (< 10 ms budget), < 512 MB RAM ceiling.
 */

function computeGeometricMult(spr, phase) {
  const streetsLeft = phase === 'flop' ? 3 : (phase === 'turn' ? 2 : 1);
  if (spr <= 0.4 || spr > 42) return 0;
  const g = (Math.pow(1 + 2 * spr, 1 / streetsLeft) - 1) / 2;
  return Math.max(0.35, Math.min(1.50, Number(g.toFixed(2))));
}

function normalizeMix4(fold, call, raise, allin, allowFold) {
  const f = allowFold ? Math.max(0, fold) : 0;
  const c = Math.max(0, call);
  const r = Math.max(0, raise);
  const a = Math.max(0, allin);
  const s = f + c + r + a || 1;
  const nf = Math.round((f / s) * 100);
  const nc = Math.round((c / s) * 100);
  const nr = Math.round((r / s) * 100);
  const na = Math.max(0, 100 - nf - nc - nr);
  return { fold: nf, call: nc, raise: nr, allin: na };
}

function decideHoldemV2(ctx) {
  const {
    phase = 'preflop',
    community = [],
    holeCards = [],
    toCall = 0,
    pot = 300,
    bb = 200,
    chips = 100000,
    bet = 0,
    minRaise = 200,
    activeOpps = 1,
    pos = 'BTN',
    isIP = true,
    playersBehindToAct = 0,
    isPFA = false,
    is3BetPot = false,
    effStackBB = 100,
    exProf = null,
    styleMod = null,
    personaId = null,
    tiltLevel = 0,
    roundChips,
    rangeTracker = null,
    multiwayBook = null,
    activeOppIds = [],
    heroId = null,
    primaryOppId = null,
    oppActionLine = [],
    flopCheckedThrough = false
  } = ctx;

  const mergedStyleMod = personaId ? mergePersonaStyleMod(personaId, styleMod, tiltLevel) : styleMod;

  // ===================== A. PREFLOP =====================
  if (phase === 'preflop' || !Array.isArray(community) || community.length < 3) {
    return decidePreflopV2(mergedStyleMod !== styleMod ? { ...ctx, styleMod: mergedStyleMod } : ctx);
  }

  // ===================== B. POSTFLOP SETUP =====================
  const _bb = Math.max(1, bb || 2);
  const _pot = Math.max(_bb, pot || _bb);
  const _toCall = Math.max(0, toCall || 0);
  const maxTotal = (bet || 0) + (chips || 0);
  const currentBet = (bet || 0) + _toCall;
  const minRaiseTotal = Math.min(maxTotal, currentBet + Math.max(_bb, minRaise || _bb));
  const _round = typeof roundChips === 'function' ? roundChips : (v => Math.max(_bb, Math.round(v)));
  const _effBB = Math.max(1, effStackBB || (maxTotal / _bb));
  const spr = (_effBB * _bb) / _pot;
  const betRatio = _toCall / _pot;
  const isDeep = _effBB > 200 || spr > 18;
  const isRiver = phase === 'river';
  const isFlop = phase === 'flop';

  const baseEx = exProf || {
    archetype: 'balanced', tag: '均衡型',
    maniacScore: 0, stationScore: 0, nitScore: 0,
    bluffShift: 0, valShift: 0, callShift: 0, trapFreq: 0.08,
    foldToBetEst: 0.43, foldToCbetEst: 0.45, riverAggEst: 0.30, postOverbetEst: 0.08
  };
  const sm = mergedStyleMod || { bluffMod: 0, callMod: 0, valMod: 0, trapBonus: 0, sizeBias: 1.0 };
  const ex = sm.trapBonus > 0
    ? { ...baseEx, trapFreq: Math.min(0.32, (baseEx.trapFreq || 0.08) + sm.trapBonus) }
    : baseEx;

  const info = analyzeBoardAndHand(holeCards, community);
  const mw = analyzeMultiwaySpot({
    activeOpps: activeOpps || 1,
    isIP,
    playersBehindToAct,
    phase,
    multiwayBook,
    activeOppIds
  });
  const blockerEval = scoreBluffCandidate(info);

  // Compute Bayesian Range Equity + Range/Nut Advantage (upgraded MC precision, ~0.3-0.9 ms << 10 ms budget)
  let eq = 0.5;
  let rangeAdv = 0;
  let nutAdv = 0;
  let usedRangeTracker = false;

  if (rangeTracker && primaryOppId !== null && primaryOppId !== undefined) {
    const rRes = rangeTracker.computeEquityAndAdvantage(heroId, primaryOppId, holeCards, community, activeOpps || 1, 280);
    eq = rRes.equity;
    rangeAdv = rRes.rangeAdv;
    nutAdv = rRes.nutAdv;
    usedRangeTracker = true;
  } else {
    eq = fastMonteCarloEquity(holeCards, community, activeOpps || 1, 420);
  }

  // Equity Realization (EqR)
  let eqR = 1.0 + (mw.isClosingPosition ? 0.045 : (isIP ? 0.025 : -0.045));
  if (mw.isMultiway) eqR -= Math.min(0.08, (mw.totalInPot - 2) * 0.03);
  if (mw.isSandwiched) eqR -= 0.025;
  if (isDeep && !isRiver) {
    if (info.hasFlushDraw || info.hasOESD || info.handTier === 'NUTS_STRONG') eqR += 0.05;
    else if (info.effectiveMadeCat === 1 && !info.isOverpair) eqR -= 0.07;
  }
  const realizedEq = Math.max(0.02, Math.min(0.98, eq * eqR));

  // ===================== C. FLOP FIRST-TO-ACT: 5-TABLE GTO SOLVER CHART ROUTER =====================
  let flopChartReport = null;
  if (isFlop && _toCall === 0 && chips > _bb) {
    const chartRes = getFlopRangeStrategy({
      community,
      pos,
      isIP,
      isPFA,
      is3BetPot,
      activeOpps: activeOpps || 1,
      effStackBB: _effBB
    });
    if (chartRes) {
      const alloc = allocateHandToFlopStrategy(chartRes, {
        handTier: info.handTier,
        boardInfo: info,
        exploitProfile: ex,
        effStackBB: _effBB,
        spr,
        equity: realizedEq,
        rangeAdv,
        activeOpps: activeOpps || 1,
        isSandwiched: mw.isSandwiched,
        blockerBluffScore: blockerEval.score,
        styleMod: sm
      });
      flopChartReport = {
        canonicalKey: chartRes.key,
        sourceTable: chartRes.sourceTable,
        matchLevel: chartRes.matchLevel,
        matchDesc: chartRes.matchDesc,
        neighbors: chartRes.neighbors,
        spotType: chartRes.spotType,
        textureTag: chartRes.features.textureTag,
        shortStackShifted: chartRes.shortStackShifted,
        stackBand: chartRes.stackBand || 'deep',
        isDonkNode: chartRes.isDonkNode,
        donkTriggered: chartRes.donkTriggered,
        isOopSrpPfa: !!chartRes.isOopSrpPfa,
        regime: alloc.regime,
        handTier: alloc.handTier,
        rangeDist: alloc.rangeDist,
        handDist: alloc.handDist,
        bestKey: alloc.bestKey,
        pickedKey: alloc.pickedKey
      };

      const pickedMult = alloc.pickedMult;
      const chkPct = alloc.handDist.chk || 0;
      const allinPct = alloc.handDist.allin || 0;
      const raisePct = Math.max(0, 100 - chkPct - allinPct);
      const uiMix = normalizeMix4(0, chkPct, raisePct, allinPct, false);
      const rangeMeta = {
        rangeAdv: Number(rangeAdv.toFixed(4)),
        nutAdv: Number(nutAdv.toFixed(4)),
        usedRangeTracker
      };

      if (alloc.pickedKey === 'chk' || pickedMult <= 0) {
        return {
          action: 'check',
          raiseTo: 0,
          realizedEq,
          evDiffBB: Number(((realizedEq * _pot) / _bb).toFixed(1)),
          foldEq: 0,
          spr,
          ...rangeMeta,
          mix: uiMix,
          flopChart: flopChartReport,
          boardInfo: info,
          multiwayInfo: mw,
          summary: `[${chartRes.matchDesc}·${mw.posDesc}] ${chartRes.spotType} 持[${info.handLabel}/${info.handTier}]，表策略=${alloc.regime}，执行过牌控池（理论过牌 ${Math.round(alloc.rangeDist.chk || 0)}% · 本手过牌 ${Math.round(chkPct)}%）。`
        };
      }

      if (alloc.pickedKey === 'allin' || pickedMult >= 50) {
        return {
          action: 'allin',
          raiseTo: maxTotal,
          realizedEq,
          evDiffBB: Number(((realizedEq - 0.45) * 4).toFixed(1)),
          foldEq: 0.48,
          spr,
          ...rangeMeta,
          mix: uiMix,
          flopChart: flopChartReport,
          boardInfo: info,
          multiwayInfo: mw,
          summary: `[${chartRes.matchDesc}·短码全下] ${chartRes.spotType} 持[${info.handLabel}]，有效后手 ${Math.round(_effBB)}BB 触发短码翻牌全下。`
        };
      }

      const betSize = Math.min(chips, Math.max(minRaise || _bb, _round(_pot * pickedMult)));
      const raiseTo = Math.min(maxTotal, Math.max(minRaiseTotal, (bet || 0) + betSize));
      const pctLabel = Math.round(pickedMult * 100);
      return {
        action: raiseTo >= maxTotal ? 'allin' : 'raise',
        raiseTo,
        realizedEq,
        evDiffBB: Number(Math.max(0.2, (realizedEq - 0.35) * (_pot / _bb) * 0.45).toFixed(1)),
        foldEq: Math.min(0.65, 0.25 + pickedMult * 0.28),
        spr,
        ...rangeMeta,
        mix: uiMix,
        flopChart: flopChartReport,
        boardInfo: info,
        multiwayInfo: mw,
        summary: `[${chartRes.matchDesc}·${mw.posDesc}] ${chartRes.spotType}${chartRes.donkTriggered ? '·大盲低面Donk' : ''}，持[${info.handLabel}/${info.handTier}] 分配至 ${pctLabel}% 池（${alloc.pickedKey} · 剥削:${ex.tag}）。`
      };
    }
  }

  // ===================== D. TURN / RIVER FIRST-TO-ACT (toCall === 0) =====================
  if (_toCall === 0) {
    if (chips <= _bb) {
      return {
        action: 'check', raiseTo: 0, realizedEq, evDiffBB: Number(((realizedEq * _pot) / _bb).toFixed(1)),
        foldEq: 0, spr, mix: { fold: 0, call: 100, raise: 0, allin: 0 }, boardInfo: info, multiwayInfo: mw,
        summary: `[V2·${phase}] 筹码不足，过牌摊牌。`
      };
    }

    // 1. Bounded Slow-Play Trap Check (protects checking range & traps Maniacs without being 100% deterministic)
    const trapDec = shouldTrapCheckStrongHand({ phase, boardInfo: info, exploitProfile: ex, isMultiway: mw.isMultiway });
    if (trapDec.trap) {
      return {
        action: 'check', raiseTo: 0, realizedEq, evDiffBB: Number(((realizedEq * _pot) / _bb + 0.6).toFixed(1)),
        foldEq: 0, spr, mix: { fold: 0, call: Math.round(trapDec.prob * 100), raise: Math.round((1 - trapDec.prob) * 100), allin: 0 },
        boardInfo: info, multiwayInfo: mw,
        summary: `[V2·${phase}·陷阱保护] 对抗【${ex.tag}】，以 ${Math.round(trapDec.prob * 100)}% 混合频率用[${info.handLabel}]过牌慢打设套。`
      };
    }

    // 2. Value Betting (Multiway elevates value threshold & strips thin 1-pair bets!)
    const geoMult = computeGeometricMult(spr, phase);
    const runoutTighten = (info.isFlushCompleting || info.isStraightCompleting) ? 0.05 : 0;
    const valThresh = (isRiver ? 0.60 : 0.56) + runoutTighten + mw.valueThreshAdd - ex.stationScore * 0.08 + (sm.valMod || 0);

    const eligibleValue = info.handTier === 'NUTS_STRONG' ||
      (info.handTier === 'TOP_PAIR_GOOD' && realizedEq >= valThresh && !(mw.isSandwiched && realizedEq < 0.72));

    if (eligibleValue) {
      let chosenMult;
      if (spr <= 1.15) {
        chosenMult = spr;
      } else if (info.handTier === 'NUTS_STRONG') {
        if (isRiver && !info.fourFlush && !info.fourStraight && !mw.isMultiway && (nutAdv >= 0.04 || ex.stationScore >= 0.30)) {
          chosenMult = Math.min(1.45, Math.max(0.85, geoMult || 1.20));
        } else {
          chosenMult = geoMult > 0 ? geoMult : (mw.isMultiway ? 0.66 : (isRiver ? 0.80 : 0.72));
        }
      } else {
        // TOP_PAIR_GOOD: 500BB deep-stack pot control (never overbet 1 pair at high SPR!)
        chosenMult = isDeep
          ? (isRiver ? (realizedEq >= 0.68 ? 0.55 : 0.35) : 0.50)
          : (mw.isMultiway ? 0.45 : (isRiver ? 0.60 : 0.58));
      }

      // Heavy-cannon persona sizing preference (e.g. Rooney): step up strong value sizing toward 75%/100%/125% (never violates 500BB single-pair moat)
      const hcBias = Math.max(0, Math.min(0.45, Number(sm.heavyCannonBias) || 0));
      if (hcBias > 0 && spr > 1.15 && !mw.isMultiway) {
        if (info.handTier === 'NUTS_STRONG') {
          chosenMult = Math.min(1.35, Math.max(0.85, chosenMult * (1 + hcBias * 0.45)));
        } else if (info.handTier === 'TOP_PAIR_GOOD' && !isDeep) {
          chosenMult = Math.min(0.82, chosenMult * (1 + hcBias * 0.35));
        }
      }

      const checkBackProb = (info.handTier === 'TOP_PAIR_GOOD' && (info.fourFlush || info.fourStraight || mw.isSandwiched || (isDeep && !isIP && isRiver && realizedEq < 0.66))) ? 0.45 : 0.10;
      if (Math.random() < checkBackProb) {
        return {
          action: 'check', raiseTo: 0, realizedEq, evDiffBB: Number(((realizedEq * _pot) / _bb).toFixed(1)),
          foldEq: 0, spr, mix: normalizeMix4(0, Math.round(checkBackProb * 100), Math.round((1 - checkBackProb) * 100), 0, false),
          boardInfo: info, multiwayInfo: mw,
          summary: `[V2·${phase}·${mw.posDesc}·SPR ${spr.toFixed(1)}] 持[${info.handLabel}] 混合过牌控池。`
        };
      }

      const betSize = Math.min(chips, Math.max(minRaise || _bb, _round(_pot * chosenMult)));
      const raiseTo = Math.min(maxTotal, Math.max(minRaiseTotal, (bet || 0) + betSize));
      const isJam = raiseTo >= maxTotal;
      return {
        action: isJam ? 'allin' : 'raise',
        raiseTo,
        realizedEq,
        evDiffBB: Number(Math.max(0.4, (realizedEq - 0.5) * (betSize / _bb) * 1.1).toFixed(1)),
        foldEq: 0.38,
        spr,
        mix: normalizeMix4(0, Math.round(checkBackProb * 100), isJam ? 0 : Math.round((1 - checkBackProb) * 100), isJam ? Math.round((1 - checkBackProb) * 100) : 0, false),
        boardInfo: info,
        multiwayInfo: mw,
        summary: `[V2·${phase}·${mw.posDesc}·SPR ${spr.toFixed(1)}] ${info.runoutLabel ? info.runoutLabel + '，' : ''}持[${info.handLabel}] 范围胜率 ${Math.round(realizedEq * 100)}%，价值下注 ${Math.round((betSize / _pot) * 100)}% 池（剥削:${ex.tag}）。`
      };
    }

    // 3. Dedicated Bluffing Engine (b/(1+2b) balanced bluff share + blocker scoring + scare-card barrels + Delayed Turn C-Bet)
    const isDelayedCbetSpot = phase === 'turn' && flopCheckedThrough && (isIP || isPFA);
    const bluffDec = evaluateLeadBluff({
      phase,
      boardInfo: info,
      exploitProfile: ex,
      multiwayInfo: mw,
      isPFA,
      isDelayedCbetSpot,
      rangeAdv,
      nutAdv,
      spr,
      styleMod: sm
    });

    if (bluffDec.shouldBluff && bluffDec.sizingMult > 0) {
      const betSize = Math.min(chips, Math.max(minRaise || _bb, _round(_pot * bluffDec.sizingMult)));
      const raiseTo = Math.min(maxTotal, Math.max(minRaiseTotal, (bet || 0) + betSize));
      // Deep-stack sanity: never shove 500BB as a bluff
      if (betSize <= _pot * 1.55) {
        return {
          action: raiseTo >= maxTotal ? 'allin' : 'raise',
          raiseTo,
          realizedEq,
          evDiffBB: 0.4,
          foldEq: Math.min(0.68, 0.36 + bluffDec.sizingMult * 0.22),
          spr,
          mix: normalizeMix4(0, Math.round((1 - bluffDec.bluffFreq) * 100), Math.round(bluffDec.bluffFreq * 100), 0, false),
          boardInfo: info,
          multiwayInfo: mw,
          bluffReport: bluffDec,
          summary: `[V2·${phase}·吓唬引擎] 持[${info.handLabel}] ${bluffDec.reason}，下注 ${Math.round(bluffDec.sizingMult * 100)}% 池。`
        };
      }
    }

    // Default Check (MEDIUM_SDV / unblocked AIR / multiway control)
    return {
      action: 'check', raiseTo: 0, realizedEq, evDiffBB: Number(((realizedEq * _pot) / _bb).toFixed(1)),
      foldEq: 0, spr, mix: { fold: 0, call: 100, raise: 0, allin: 0 }, boardInfo: info, multiwayInfo: mw,
      summary: `[V2·${phase}·${mw.posDesc}·SPR ${spr.toFixed(1)}] 持[${info.handLabel}] 范围胜率 ${Math.round(realizedEq * 100)}%，过牌控池实现摊牌权益。`
    };
  }

  // ===================== E. FACING A BET / RAISE (toCall > 0): BLUFF-CATCHING & CHECK-RAISE ENGINE =====================
  const facingRaise = (bet || 0) > 0;
  const catchEval = evaluateBluffCatch({
    phase,
    betRatio,
    toCall: _toCall,
    pot: _pot,
    bb: _bb,
    chips,
    spr,
    effStackBB: _effBB,
    isIP,
    facingRaise,
    realizedEq,
    boardInfo: info,
    exploitProfile: ex,
    multiwayInfo: mw,
    oppActionLine,
    usedRangeTracker,
    styleMod: sm
  });

  // Value Raise OR Balanced Check-Raise Semi-Bluff (10%–25% XR semi-bluff mix)
  const canRaise = chips > _toCall + (minRaise || _bb) * 0.5;
  let wantValueRaise = false;
  let xrBluffDec = { shouldRaiseBluff: false, freq: 0, reason: '' };

  if (canRaise) {
    if (info.isNutOrNearNut || (info.effectiveMadeCat >= 3 && !info.fourFlush) || (info.isTwoPair && !info.flushPresent && !info.fourStraight && !facingRaise && !mw.isSandwiched)) {
      wantValueRaise = true;
    } else if (!isDeep && !mw.isMultiway && spr <= 2.4 && info.handTier === 'TOP_PAIR_GOOD' && catchEval.effCallEq >= 0.68) {
      wantValueRaise = true;
    }
    if (!wantValueRaise) {
      xrBluffDec = evaluateCheckRaiseBluff({
        phase,
        boardInfo: info,
        betRatio,
        exploitProfile: ex,
        multiwayInfo: mw,
        facingRaise
      });
    }
  }

  if (wantValueRaise || xrBluffDec.shouldRaiseBluff) {
    const raiseMult = spr <= 2.0 ? 99 : (isRiver ? 2.5 : (betRatio <= 0.40 ? 3.2 : 2.65));
    const targetTo = raiseMult >= 50
      ? maxTotal
      : Math.min(maxTotal, Math.max(minRaiseTotal, _round(Math.max(currentBet * raiseMult, currentBet + _pot * 0.65))));
    const cappedTo = (isDeep && !info.isNutOrNearNut && targetTo > currentBet + _pot * 2.2)
      ? Math.min(maxTotal, Math.max(minRaiseTotal, _round(currentBet + _pot * 1.45)))
      : targetTo;

    if (cappedTo > currentBet) {
      const isJam = cappedTo >= maxTotal;
      const rMix = wantValueRaise
        ? normalizeMix4(0, 22, isJam ? 0 : 78, isJam ? 78 : 0, true)
        : normalizeMix4(25, 45, isJam ? 0 : 30, isJam ? 30 : 0, true);
      return {
        action: isJam ? 'allin' : 'raise',
        raiseTo: cappedTo,
        realizedEq: catchEval.effCallEq,
        evDiffBB: Number(Math.max(0.6, (catchEval.effCallEq - catchEval.potOdds) * (_pot / _bb)).toFixed(1)),
        foldEq: xrBluffDec.shouldRaiseBluff ? 0.48 : 0.35,
        spr,
        mix: rMix,
        boardInfo: info,
        multiwayInfo: mw,
        bluffCatchReport: catchEval,
        summary: `[V2·${phase}·${mw.posDesc}] 持[${info.handLabel}] 面对 ${Math.round(betRatio * 100)}% 池，执行${wantValueRaise ? '强牌价值反加' : xrBluffDec.reason}（范围胜率 ${Math.round(catchEval.effCallEq * 100)}%）。`
      };
    }
  }

  if (catchEval.shouldCall) {
    const edge = catchEval.effCallEq - catchEval.potOdds;
    const callMix = edge > 0.10 ? normalizeMix4(5, 90, 5, 0, true) : normalizeMix4(30, 70, 0, 0, true);
    const isAllInCall = _toCall >= chips;
    return {
      action: isAllInCall ? 'allin' : 'call',
      raiseTo: isAllInCall ? maxTotal : 0,
      realizedEq: catchEval.effCallEq,
      evDiffBB: Number(Math.max(0.1, catchEval.evCall / _bb).toFixed(1)),
      foldEq: 0,
      spr,
      mix: callMix,
      boardInfo: info,
      multiwayInfo: mw,
      bluffCatchReport: catchEval,
      summary: `[V2·${phase}·抓鸡引擎] 持[${info.handLabel}]${catchEval.unblockerNote ? `(${catchEval.unblockerNote})` : ''} 面对 ${Math.round(betRatio * 100)}% 池（MDF ${Math.round(catchEval.effMdf * 100)}%），${catchEval.lineTag ? catchEval.lineTag + '，' : ''}实效胜率 ${Math.round(catchEval.effCallEq * 100)}% > 赔率 ${Math.round(catchEval.potOdds * 100)}%，正 EV 跟注。`
    };
  }

  return {
    action: 'fold',
    raiseTo: 0,
    realizedEq: catchEval.effCallEq,
    evDiffBB: 0,
    foldEq: 0,
    spr,
    mix: normalizeMix4(85, 15, 0, 0, true),
    boardInfo: info,
    multiwayInfo: mw,
    bluffCatchReport: catchEval,
    summary: `[V2·${phase}·抓鸡引擎] 持[${info.handLabel}] 面对 ${Math.round(betRatio * 100)}% 池（MDF ${Math.round(catchEval.effMdf * 100)}%${catchEval.deepOnePairFold ? ' · 500BB单对护城河' : ''}），实效胜率 ${Math.round(catchEval.effCallEq * 100)}% < 赔率 ${Math.round(catchEval.potOdds * 100)}%，纪律弃牌止损。`
  };
}

/**
 * Upgraded /api/gto-eval 5-Dimension Review Evaluator:
 * Exposes exact 5-table Solver Chart lookup + plain-Chinese commentary on Multiway balance,
 * Bluff/Value ratio b/(1+2b), Blockers, and MDF Bluff-Catching!
 */
function evaluateSpotForReviewV2(ctx) {
  // AI Coach MUST stay 100% objective V2.5+ GTO for Hero — never tinted by Hero's chosen avatar persona!
  const dec = decideHoldemV2({ ...ctx, personaId: null, tiltLevel: 0, styleMod: null });
  const bInfo = dec.boardInfo || analyzeBoardAndHand(ctx.holeCards, ctx.community);
  const mw = dec.multiwayInfo || analyzeMultiwaySpot({
    activeOpps: ctx.activeOpps || 1,
    isIP: !!ctx.isIP,
    playersBehindToAct: ctx.playersBehindToAct || 0,
    phase: ctx.phase || 'flop'
  });

  // Always compute Flop Chart reference on flop/turn/river (using first 3 community cards!) so review displays exact canonical flop key!
  let flopChart = dec.flopChart || null;
  if (!flopChart && Array.isArray(ctx.community) && ctx.community.length >= 3) {
    const raw = getFlopRangeStrategy({
      community: ctx.community.slice(0, 3),
      pos: ctx.pos || (ctx.isIP ? 'BTN' : 'BB'),
      isIP: !!ctx.isIP,
      isPFA: !!ctx.isPFA,
      is3BetPot: !!ctx.is3BetPot,
      activeOpps: ctx.activeOpps || 1,
      effStackBB: ctx.effStackBB || 100
    });
    if (raw) {
      const alloc = allocateHandToFlopStrategy(raw, {
        handTier: bInfo.handTier,
        boardInfo: bInfo,
        exploitProfile: ctx.exProf || null,
        effStackBB: ctx.effStackBB || 100,
        spr: dec.spr || 10,
        equity: dec.realizedEq || 0.5,
        activeOpps: ctx.activeOpps || 1,
        isSandwiched: mw.isSandwiched
      });
      flopChart = {
        canonicalKey: raw.key,
        sourceTable: raw.sourceTable,
        matchLevel: raw.matchLevel,
        matchDesc: raw.matchDesc,
        neighbors: raw.neighbors,
        spotType: raw.spotType,
        textureTag: raw.features.textureTag,
        shortStackShifted: raw.shortStackShifted,
        stackBand: raw.stackBand || 'deep',
        isDonkNode: raw.isDonkNode,
        donkTriggered: raw.donkTriggered,
        regime: alloc.regime,
        handTier: alloc.handTier,
        rangeDist: alloc.rangeDist,
        handDist: alloc.handDist,
        bestKey: alloc.bestKey,
        pickedKey: alloc.pickedKey
      };
    }
  }

  const toCall = Number(ctx.toCall) || 0;
  const pot = Math.max(1, Number(ctx.pot) || 1);
  const betRatio = toCall > 0 ? toCall / pot : (dec.raiseTo > 0 ? Math.max(0.25, (dec.raiseTo - (ctx.bet || 0)) / pot) : 0.66);
  const mdf = computeMDF(betRatio, { isIP: !!ctx.isIP, activeOpps: ctx.activeOpps || 1, isDeep: (ctx.effStackBB || 100) > 200 });
  const theoBluff = theoreticalBluffShare(betRatio, ctx.phase || 'river');
  const blockerScore = scoreBluffCandidate(bInfo);
  const catchScore = scoreBluffCatcher(bInfo, ctx.phase || 'river');

  const userAct = ctx.userAction || null;
  const userMatched = !userAct || userAct === dec.action || (userAct === 'bet' && dec.action === 'raise');

  const effBBVal = Math.round(ctx.effStackBB || 100);
  const isMtt = !!ctx.isTournament;
  const sizingHint = effBBVal <= 45
    ? '短码(≤45BB)推荐尺码 25% / 50% / 100%'
    : (ctx.is3BetPot ? '3BP 底池推荐尺码 30% / 60% / 90%' : '深码 SRP 推荐尺码 33% / 75% / 125%');

  const fiveDimReview = {
    boardAndChart: flopChart
      ? `牌面同构键 ${flopChart.canonicalKey}（${flopChart.matchDesc} · 来源 ${flopChart.sourceTable}${isMtt && effBBVal <= 45 ? ' · MTT 短码深度联动' : ''}），理论频次：${Object.entries(flopChart.rangeDist).map(([k, v]) => `${k} ${v}%`).join(' / ')}`
      : `${bInfo.textureTag}${bInfo.runoutLabel ? ' · ' + bInfo.runoutLabel : ''}（翻前阶段 · ${sizingHint}）`,
    multiwayBalance: mw.isMultiway
      ? `${mw.posDesc}：多人底池持续下注频率收缩至单挑的 ${Math.round(mw.cbetScale * 100)}%，应剥离纯空气诈唬、抬高价值门槛（仅顶级阻断保留小比例诈唬）${mw.isSandwiched ? '；夹心位严防后位加注' : ''}。`
      : `${mw.posDesc}：单挑底池可完整执行 Solver 理论频率与阻断牌极化策略（${sizingHint}）。`,
    bluffValueAndBlockers: `当前尺度(${Math.round(betRatio * 100)}%池)理论平衡诈唬占比约 ${Math.round(theoBluff * 100)}%；手牌 [${bInfo.handLabel}/${bInfo.handTier}] 阻断分 ${blockerScore.score >= 0 ? '+' : ''}${blockerScore.score.toFixed(2)}${blockerScore.reasons.length ? '（' + blockerScore.reasons.join('、') + '）' : '（无显著价值阻断）'}。`,
    mdfBluffCatchAndDepth: toCall > 0
      ? `面对 ${Math.round(betRatio * 100)}% 池，理论 MDF=${Math.round(mdf.rawMdf * 100)}%（综合位置/人数实效 MDF=${Math.round(mdf.effMdf * 100)}%），所需胜率 ${Math.round(mdf.potOddsReq * 100)}%${catchScore.note ? '；' + catchScore.note : ''}；有效后手 ${effBBVal}BB${effBBVal > 200 ? '（超深码单对严禁无脑打光）' : (effBBVal <= 45 ? '（短码已自动切换 20/30/40BB 策略表）' : '')}。`
      : `有效后手 ${effBBVal}BB · SPR ${(dec.spr || 0).toFixed(1)}${effBBVal <= 45 ? '（已切换短码 20-40BB 表尺度）' : (effBBVal > 200 ? '（500BB 超深码单对注重控池）' : '')} · ${sizingHint}。`,
    verdict: userAct
      ? (userMatched ? `✅ 你的选择 (${userAct}) 符合 V2.5 GTO 推荐 (${dec.action})` : `⚠️ 你的选择 (${userAct}) 偏离 V2.5 GTO 推荐 (${dec.action})，建议结合牌面频率与阻断牌微调`)
      : `V2.5 推荐：${dec.action}${dec.raiseTo > 0 ? ' → ' + dec.raiseTo : ''}`,
    sizingHint,
    // Backward compatibility aliases
    boardStructure: flopChart ? `${flopChart.canonicalKey} (${flopChart.matchDesc})` : bInfo.textureTag,
    theoryFrequencies: flopChart
      ? Object.entries(flopChart.rangeDist).map(([k, v]) => `${k}:${v}%`).join(' / ')
      : `Fold:${dec.mix.fold}% / Call:${dec.mix.call}% / Raise:${dec.mix.raise}% / AllIn:${dec.mix.allin}%`
  };

  // ===================== PLAIN-CHINESE 5-STEP QUICK SUMMARY (3-Second Read!) =====================
  const isPreflop = (ctx.phase === 'preflop') || !Array.isArray(ctx.community) || ctx.community.length < 3;
  const bbVal = Math.max(1, Number(ctx.bb) || 200);
  const eqPct = Math.round((dec.realizedEq || 0.5) * 100);
  const ex = ctx.exProf || (ctx.primaryOppStats ? getBayesianExploitProfile({ stats: ctx.primaryOppStats }, ctx.tableSize || 6) : { archetype: 'balanced', nitScore: 0, maniacScore: 0, stationScore: 0 });
  const rankCnMap = { 14: 'A', 13: 'K', 12: 'Q', 11: 'J', 10: '10', 9: '9', 8: '8', 7: '7', 6: '6', 5: '5', 4: '4', 3: '3', 2: '2' };
  const boardHighRank = !isPreflop
    ? Math.max(...ctx.community.map(c => Number(c && c.rank) || 2))
    : 14;
  const hiCardTxt = rankCnMap[boardHighRank] || '高牌';
  const fmtChip = (n) => Math.max(0, Math.round(Number(n) || 0)).toLocaleString('en-US');

  // Detect board suit concentration across flop/turn/river
  let boardMaxSuit = 1;
  if (!isPreflop) {
    const sc = {};
    for (const c of ctx.community) {
      if (c && c.suit) sc[c.suit] = (sc[c.suit] || 0) + 1;
    }
    boardMaxSuit = Math.max(1, ...Object.values(sc));
  }

  // Exact opponent bet size relative to pot BEFORE their bet (pot already includes toCall)
  const potBeforeBet = Math.max(bbVal, pot - toCall);
  const villainBetRatio = toCall > 0 ? (toCall / potBeforeBet) : 0;

  // 1. 公共牌
  let qsBoard = '';
  if (isPreflop) {
    qsBoard = effBBVal <= 45
      ? `翻牌前短码局，当前有效后手约 ${effBBVal} 大盲`
      : `翻牌前阶段，当前筹码深度约 ${effBBVal} 大盲`;
  } else if (bInfo.fourFlush) {
    qsBoard = `极湿 ${hiCardTxt} 高四同花面，随时面临同花重击`;
  } else if (bInfo.isMonotone || bInfo.flushPresent || boardMaxSuit >= 3) {
    qsBoard = `湿润 ${hiCardTxt} 高成花面，同花威胁很大`;
  } else if (bInfo.pairedBoard) {
    qsBoard = `公对 ${hiCardTxt} 高牌面，双方都难击中强牌`;
  } else if (bInfo.wetness >= 0.56 || (bInfo.straightBoard && boardMaxSuit >= 2)) {
    qsBoard = `湿润 ${hiCardTxt} 高同花连张面，成顺成花风险高`;
  } else if (bInfo.straightBoard) {
    qsBoard = `连张 ${hiCardTxt} 高顺子面，注意防顺子反超`;
  } else if (bInfo.isTwoTone || boardMaxSuit === 2) {
    qsBoard = `带听花 ${hiCardTxt} 高两色面，存在听牌威胁`;
  } else {
    qsBoard = `干燥 ${hiCardTxt} 高彩虹面，对翻前加注方非常有利`;
  }

  // 2. 我手牌
  let qsHeroHand = '';
  if (isPreflop) {
    if (eqPct >= 66) qsHeroHand = `超强起手牌（胜率 ${eqPct}%），可直接做大底池`;
    else if (eqPct >= 55) qsHeroHand = `中上优质起手（胜率 ${eqPct}%），可主动进池`;
    else if (eqPct >= 45) qsHeroHand = `边缘投机牌（胜率 ${eqPct}%），看位置与赔率`;
    else qsHeroHand = `偏弱起手牌（胜率 ${eqPct}%），不宜硬拼底池`;
  } else if (bInfo.handTier === 'NUTS_STRONG') {
    qsHeroHand = `${bInfo.handLabel}（胜率 ${eqPct}%），超强价值成牌`;
  } else if (bInfo.handTier === 'TOP_PAIR_GOOD') {
    qsHeroHand = `${bInfo.handLabel}（胜率 ${eqPct}%），稳健成牌可拿价值`;
  } else if (bInfo.handTier === 'STRONG_DRAW') {
    const drawTxt = (bInfo.hasFlushDraw && bInfo.hasOESD)
      ? '两头顺加同花听牌'
      : (bInfo.hasFlushDraw ? '同花强听牌' : '两头顺强听牌');
    qsHeroHand = `${drawTxt}（胜率 ${eqPct}%），强力听牌`;
  } else if (bInfo.handTier === 'MEDIUM_SDV') {
    qsHeroHand = `${bInfo.handLabel}（胜率 ${eqPct}%），中等成牌适合控池`;
  } else if (bInfo.handTier === 'BLOCKER_BLUFF') {
    qsHeroHand = `${bInfo.handLabel}带好阻断（胜率 ${eqPct}%），可伺机偷池`;
  } else {
    qsHeroHand = `${bInfo.handLabel}无强听牌（胜率 ${eqPct}%），缺乏摊牌价值`;
  }

  // 3. 对手行动
  const rawVPos = String(ctx.villainPos || '').trim();
  const posCn = { BTN: '庄位', SB: '小盲', BB: '大盲', UTG: '枪口位', 'UTG+1': '前位', MP: '中位', LJ: '中后位', HJ: '关前位', CO: '关煞位' }[rawVPos] || '对手';
  let qsVillainAction = '';
  if (toCall > 0) {
    if (isPreflop) {
      const raiseBB = ((toCall + (Number(ctx.bet) || 0)) / bbVal).toFixed(1).replace(/\.0$/, '');
      qsVillainAction = (ctx.preflopRaiseCount || 0) >= 2
        ? `${posCn}翻前反加至 ${raiseBB} 大盲，强势施压`
        : `${posCn}翻前加注至 ${raiseBB} 大盲，主动开池`;
    } else {
      const pct = Math.max(10, Math.round(villainBetRatio * 100));
      if (villainBetRatio >= 1.10) qsVillainAction = `${posCn}超池重炮 ${pct}% 底池，极度施压`;
      else if (villainBetRatio >= 0.92) qsVillainAction = `${posCn}满池重注（${pct}%底池），强势施压`;
      else if (villainBetRatio >= 0.62) qsVillainAction = `${posCn}重注 ${pct}% 底池，持续施压`;
      else if (villainBetRatio >= 0.35) qsVillainAction = `${posCn}下注 ${pct}% 底池，标准试探`;
      else qsVillainAction = `${posCn}小注 ${pct}% 底池，低成本试探`;
    }
  } else {
    qsVillainAction = isPreflop
      ? '前面无人加注，轮到你决定是否率先开池'
      : '前面全员过牌，轮到你掌控底池节奏';
  }

  // 4. 猜测手牌
  const personaHint = ctx.villainPersonaId
    ? buildPersonaVillainGuessHint(ctx.villainPersonaId, toCall, villainBetRatio, isPreflop)
    : null;
  let qsVillainGuess = '';
  if (toCall > 0) {
    if (ex.archetype === 'nit_rock' || ex.nitScore >= 0.35) {
      qsVillainGuess = '紧弱型对手重注，强成手居多、诈唬很少';
    } else if (ex.archetype === 'maniac' || ex.maniacScore >= 0.35) {
      qsVillainGuess = '激进型对手爱施压，范围很宽、诈唬偏多';
    } else if (ex.archetype === 'calling_station' || ex.stationScore >= 0.40) {
      qsVillainGuess = '跟注站很少主动重注，一旦加注多为实牌';
    } else if (personaHint) {
      qsVillainGuess = personaHint;
    } else if (isPreflop) {
      qsVillainGuess = (ctx.preflopRaiseCount || 0) >= 2
        ? '高对与大高牌为主，混入少量同花连张反加'
        : '常规开池范围：口袋对、同花高牌与连张为主';
    } else if (villainBetRatio >= 0.65) {
      qsVillainGuess = '偏两极：顶对强牌/暗三为主，混少量听牌诈唬';
    } else {
      qsVillainGuess = '范围较宽：中等对子、强听牌和试探高牌都有';
    }
  } else {
    qsVillainGuess = personaHint || (isPreflop
      ? '对手尚未表态，整体仍为随机起手范围'
      : '对手过牌示弱，多为弱对子、听牌或准备弃牌');
  }

  // 5. 建议行动 + 顶部醒目大徽章 headline
  const act = dec.action || (toCall === 0 ? 'check' : 'fold');
  let headline = '';
  let qsAction = '';
  if (act === 'allin') {
    const amt = fmtChip((Number(ctx.bet) || 0) + (Number(ctx.chips) || 0));
    headline = `推荐：全下 ${amt}`;
    qsAction = effBBVal <= 35
      ? `全下 ${amt} — 短码已达推挤区间，直接打满施压`
      : `全下 ${amt} — 牌力明显领先，直接收割最大价值`;
  } else if (act === 'raise') {
    const toAmt = fmtChip(dec.raiseTo);
    const putAmt = Math.max(0, (dec.raiseTo || 0) - (Number(ctx.bet) || 0));
    const putPct = Math.max(20, Math.min(180, Math.round((putAmt / Math.max(1, pot)) * 100)));
    const isRiver = ctx.phase === 'river';
    if (toCall === 0 && !isPreflop) {
      headline = `推荐：下注 ${toAmt}（${putPct}%底池）`;
      qsAction = bInfo.handTier === 'NUTS_STRONG' || bInfo.handTier === 'TOP_PAIR_GOOD'
        ? (isRiver
          ? `下注 ${putPct}% 底池 — 河牌强成手直接打价值，榨干跟注`
          : `下注 ${putPct}% 底池 — 稳健拿价值，防对手免费看牌`)
        : (bInfo.handTier === 'STRONG_DRAW'
          ? `下注 ${putPct}% 底池 — 强听牌半诈唬，赢池与成牌双收益`
          : `下注 ${putPct}% 底池 — 靠牌面与阻断优势小注偷池`);
    } else if (toCall === 0 && isPreflop) {
      headline = `推荐：加注至 ${toAmt}`;
      qsAction = `开池加注至 ${toAmt} — 牌力达标，主动抢夺底池主导权`;
    } else if (isPreflop) {
      headline = `推荐：加注至 ${toAmt}`;
      qsAction = eqPct >= 62
        ? `反加至 ${toAmt} — 起手牌力领先，主动做大底池抢主权`
        : `反加至 ${toAmt} — 借高牌阻断轻度反击，向开池者施压`;
    } else {
      headline = `推荐：加注至 ${toAmt}`;
      qsAction = bInfo.handTier === 'NUTS_STRONG' || eqPct >= 68
        ? (isRiver
          ? `加注至 ${toAmt} — 河牌强成手直接反加，收割对手价值`
          : `加注至 ${toAmt} — 强牌直接做大底池，打掉听牌赔率`)
        : `加注至 ${toAmt} — 借阻断牌与听牌主动反击施压`;
    }
  } else if (act === 'call') {
    const callAmt = fmtChip(toCall);
    headline = `推荐：跟注 ${callAmt}`;
    qsAction = bInfo.handTier === 'STRONG_DRAW'
      ? `跟注 ${callAmt} — 听牌赔率划算，稳妥看下一张补牌`
      : (effBBVal > 200
        ? `跟注 ${callAmt} — 牌力足够抓鸡，但深码不宜加注打光`
        : `跟注 ${callAmt} — 胜率满足跟注赔率，留池继续对抗`);
  } else if (act === 'check') {
    headline = '推荐：过牌';
    qsAction = bInfo.handTier === 'NUTS_STRONG' || eqPct >= 62
      ? '过牌慢打 — 强牌偶尔隐藏牌力，保护过牌范围'
      : (bInfo.handTier === 'MEDIUM_SDV' || bInfo.handTier === 'TOP_PAIR_GOOD'
        ? '过牌控池 — 中等摊牌价值，免费看下张更稳妥'
        : '过牌放弃 — 牌力与胜率偏弱，不强行造大底池');
  } else {
    headline = '推荐：弃牌';
    qsAction = effBBVal > 200 && bInfo.effectiveMadeCat === 1
      ? '果断弃牌 — 对手重压范围极强，超深码单对及时止损'
      : '果断弃牌 — 胜率低于跟注赔率，避免硬跟丢大筹码';
  }

  const quickSummary = {
    actionType: act,
    headline,
    board: qsBoard,
    heroHand: qsHeroHand,
    villainAction: qsVillainAction,
    villainGuess: qsVillainGuess,
    action: qsAction
  };

  return {
    ...dec,
    flopChart,
    boardInfo: bInfo,
    multiwayInfo: mw,
    fiveDimReview,
    quickSummary
  };
}

module.exports = {
  decideHoldemV2,
  evaluateSpotForReviewV2,
  computeGeometricMult
};

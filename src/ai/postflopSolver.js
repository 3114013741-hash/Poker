'use strict';

const { fastMonteCarloEquity } = require('./fastEval');
const { analyzeBoardAndHand } = require('./boardAnalyzer');
const { getFlopRangeStrategy, allocateHandToFlopStrategy } = require('./flopCbetChartEngine');
const { analyzeMultiwaySpot } = require('./multiwayEngine');
const { evaluateLeadBluff, evaluateCheckRaiseBluff, scoreBluffCandidate, theoreticalBluffShare } = require('./bluffEngine');
const { evaluateBluffCatch, shouldTrapCheckStrongHand, computeMDF, scoreBluffCatcher } = require('./bluffCatchEngine');
const { decidePreflopV2 } = require('./preflopEngine');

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
    roundChips,
    rangeTracker = null,
    multiwayBook = null,
    activeOppIds = [],
    heroId = null,
    primaryOppId = null,
    oppActionLine = [],
    flopCheckedThrough = false
  } = ctx;

  // ===================== A. PREFLOP =====================
  if (phase === 'preflop' || !Array.isArray(community) || community.length < 3) {
    return decidePreflopV2(ctx);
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

  const ex = exProf || {
    archetype: 'balanced', tag: '均衡型',
    maniacScore: 0, stationScore: 0, nitScore: 0,
    bluffShift: 0, valShift: 0, callShift: 0, trapFreq: 0.08,
    foldToBetEst: 0.43, foldToCbetEst: 0.45, riverAggEst: 0.30, postOverbetEst: 0.08
  };
  const sm = styleMod || { bluffMod: 0, callMod: 0, valMod: 0 };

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
        blockerBluffScore: blockerEval.score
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

      if (alloc.pickedKey === 'chk' || pickedMult <= 0) {
        return {
          action: 'check',
          raiseTo: 0,
          realizedEq,
          evDiffBB: Number(((realizedEq * _pot) / _bb).toFixed(1)),
          foldEq: 0,
          spr,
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
  const dec = decideHoldemV2(ctx);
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

  return {
    ...dec,
    flopChart,
    boardInfo: bInfo,
    multiwayInfo: mw,
    fiveDimReview
  };
}

module.exports = {
  decideHoldemV2,
  evaluateSpotForReviewV2,
  computeGeometricMult
};

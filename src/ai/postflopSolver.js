'use strict';

const { fastMonteCarloEquity } = require('./fastEval');
const { analyzeBoardAndHand } = require('./boardAnalyzer');
const { getFlopRangeStrategy, allocateHandToFlopStrategy } = require('./flopCbetChartEngine');
const { decidePreflopV2 } = require('./preflopEngine');

/**
 * Hold'em AI V2 Unified Postflop Solver & /api/gto-eval Review Engine
 *
 * Architecture:
 * - Preflop -> preflopEngine.js (15BB..500BB multi-depth)
 * - Flop first-to-act (PFA C-Bet or BB Low-Board Donk) -> flopCbetChartEngine.js
 *     (184 Exact Solver Boards L1 -> L2 Top-3 Neighbor -> L3 Texture Fallback + 6-Tier Hand Bucket Allocator)
 * - Turn / River & Facing-Bet nodes -> Bayesian Range-vs-Range Equity + Range/Nut Advantage +
 *     Deep-Stack SPR Protection (>200BB one-pair cap, geometric sizing up to SPR 40) +
 *     Blocker-Driven River Polarization (restores real Value:Bluff ratio!) + Bounded Dynamic Exploit
 *
 * Performance budget: < 2–4 ms per decision on 1-core Render CPU (zero blocking, < 512 MB RAM).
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
    tableSize = 6,
    activeOpps = 1,
    pos = 'BTN',
    isIP = true,
    isPFA = false,
    is3BetPot = false,
    effStackBB = 100,
    exProf = null,
    styleMod = null,
    roundChips,
    rangeTracker = null,
    heroId = null,
    primaryOppId = null,
    oppActionLine = []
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
  const potOdds = _toCall > 0 ? _toCall / (_pot + _toCall) : 0;
  const betRatio = _toCall / _pot;
  const isMultiway = (activeOpps || 1) >= 2;
  const isDeep = _effBB > 200 || spr > 18;
  const isRiver = phase === 'river';
  const isFlop = phase === 'flop';

  const ex = exProf || {
    archetype: 'balanced', tag: '均衡型',
    maniacScore: 0, stationScore: 0, nitScore: 0,
    bluffShift: 0, valShift: 0, callShift: 0, trapFreq: 0.08
  };
  const sm = styleMod || { bluffMod: 0, callMod: 0, valMod: 0 };

  const info = analyzeBoardAndHand(holeCards, community);

  // Compute True Bayesian Range Equity (or ultra-fast fallback MC if stateless /api/gto-eval call)
  let eq = 0.5;
  let rangeAdv = 0;
  let nutAdv = 0;
  let villainStrongShare = 0.22;
  let usedRangeTracker = false;

  if (rangeTracker && primaryOppId !== null && primaryOppId !== undefined) {
    const rRes = rangeTracker.computeEquityAndAdvantage(heroId, primaryOppId, holeCards, community, activeOpps || 1, 180);
    eq = rRes.equity;
    rangeAdv = rRes.rangeAdv;
    nutAdv = rRes.nutAdv;
    villainStrongShare = rRes.villainStrongShare;
    usedRangeTracker = true;
  } else {
    eq = fastMonteCarloEquity(holeCards, community, activeOpps || 1, 280);
  }

  // Equity Realization (EqR)
  let eqR = 1.0 + (isIP ? 0.045 : -0.045);
  if (isMultiway) eqR -= Math.min(0.06, ((activeOpps || 1) - 1) * 0.025);
  if (isDeep && !isRiver) {
    if (info.hasFlushDraw || info.hasOESD || info.handTier === 'NUTS_STRONG') eqR += 0.05;
    else if (info.effectiveMadeCat === 1 && !info.isOverpair) eqR -= 0.07;
  }
  const realizedEq = Math.max(0.02, Math.min(0.98, eq * eqR));

  // ===================== C. FLOP FIRST-TO-ACT: 184-FLOP GTO SOLVER CHART ENGINE =====================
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
        rangeAdv
      });
      flopChartReport = {
        canonicalKey: chartRes.key,
        matchLevel: chartRes.matchLevel,
        matchDesc: chartRes.matchDesc,
        neighbors: chartRes.neighbors,
        spotType: chartRes.spotType,
        textureTag: chartRes.features.textureTag,
        shortStackShifted: chartRes.shortStackShifted,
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
          summary: `[184表·${chartRes.key}·${chartRes.matchDesc}] ${chartRes.spotType} 持[${info.handLabel}/${info.handTier}]，表策略=${alloc.regime}，执行过牌控池（理论过牌 ${Math.round(alloc.rangeDist.chk || 0)}% · 本手过牌 ${Math.round(chkPct)}%）。`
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
          summary: `[184表·${chartRes.key}·短码全下] ${chartRes.spotType} 持[${info.handLabel}]，有效后手 ${Math.round(_effBB)}BB 触发动态低牌面全下。`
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
        summary: `[184表·${chartRes.key}·${chartRes.matchDesc}] ${chartRes.spotType}${chartRes.donkTriggered ? '·大盲低面Donk' : ''}${chartRes.shortStackShifted ? '·短码换挡' : ''}，持[${info.handLabel}/${info.handTier}] 分配至 ${pctLabel}% 池（${alloc.pickedKey} · 剥削:${ex.tag}）。`
      };
    }
  }

  // ===================== D. TURN / RIVER FIRST-TO-ACT (toCall === 0) =====================
  if (_toCall === 0) {
    if (chips <= _bb) {
      return {
        action: 'check', raiseTo: 0, realizedEq, evDiffBB: Number(((realizedEq * _pot) / _bb).toFixed(1)),
        foldEq: 0, spr, mix: { fold: 0, call: 100, raise: 0, allin: 0 }, boardInfo: info,
        summary: `[V2·${phase}] 筹码不足，过牌摊牌。`
      };
    }

    // Bounded Maniac Trap (mixed, NEVER 100% deterministic!)
    if (ex.maniacScore >= 0.35 && !isMultiway && info.handTier === 'NUTS_STRONG' && !isRiver && Math.random() < ex.trapFreq) {
      return {
        action: 'check', raiseTo: 0, realizedEq, evDiffBB: Number(((realizedEq * _pot) / _bb + 0.6).toFixed(1)),
        foldEq: 0, spr, mix: { fold: 0, call: 65, raise: 35, allin: 0 }, boardInfo: info,
        summary: `[V2·${phase}] 对抗【${ex.tag}】，以 ${Math.round(ex.trapFreq * 100)}% 混合频率用[${info.handLabel}]过牌设套诱导超池。`
      };
    }

    // Determine value/bluff eligibility & sizing
    const geoMult = computeGeometricMult(spr, phase);
    const runoutTighten = (info.isFlushCompleting || info.isStraightCompleting) ? 0.05 : 0;
    const valThresh = (isRiver ? 0.60 : 0.56) + runoutTighten - ex.stationScore * 0.08 + (sm.valMod || 0);

    // 1. Value Bet / Polarized Overbet (NUTS_STRONG or TOP_PAIR_GOOD)
    if (info.handTier === 'NUTS_STRONG' || (info.handTier === 'TOP_PAIR_GOOD' && realizedEq >= valThresh)) {
      let chosenMult;
      if (spr <= 1.15) {
        chosenMult = spr;
      } else if (info.handTier === 'NUTS_STRONG') {
        // Deep stacks: use geometric sizing (up to 1.35x) or overbet on brick/safe boards when having nut advantage
        if (isRiver && !info.fourFlush && !info.fourStraight && (nutAdv >= 0.04 || ex.stationScore >= 0.30)) {
          chosenMult = Math.min(1.45, Math.max(0.85, geoMult || 1.15));
        } else {
          chosenMult = geoMult > 0 ? geoMult : (isRiver ? 0.80 : 0.72);
        }
      } else {
        // TOP_PAIR_GOOD: deep-stack pot control -> NEVER overbet 1 pair at high SPR!
        if (isDeep) {
          chosenMult = isRiver ? (realizedEq >= 0.68 ? 0.55 : 0.35) : 0.50;
        } else {
          chosenMult = isRiver ? 0.60 : 0.58;
        }
      }

      // Check-back frequency with thin top pair on scary river or deep OOP
      const checkBackProb = (info.handTier === 'TOP_PAIR_GOOD' && (info.fourFlush || info.fourStraight || (isDeep && !isIP && isRiver && realizedEq < 0.66))) ? 0.45 : 0.12;
      if (Math.random() < checkBackProb) {
        return {
          action: 'check', raiseTo: 0, realizedEq, evDiffBB: Number(((realizedEq * _pot) / _bb).toFixed(1)),
          foldEq: 0, spr, mix: normalizeMix4(0, Math.round(checkBackProb * 100), Math.round((1 - checkBackProb) * 100), 0, false),
          boardInfo: info,
          summary: `[V2·${phase}·SPR ${spr.toFixed(1)}] 持[${info.handLabel}] 在高风险牌面混合过牌控池。`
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
        summary: `[V2·${phase}·SPR ${spr.toFixed(1)}] ${info.runoutLabel ? info.runoutLabel + '，' : ''}持[${info.handLabel}] 范围胜率 ${Math.round(realizedEq * 100)}%（范围优势 ${rangeAdv >= 0 ? '+' : ''}${Math.round(rangeAdv * 100)}%），价值下注 ${Math.round((betSize / _pot) * 100)}% 池（剥削:${ex.tag}）。`
      };
    }

    // 2. Turn Semi-Bluff (STRONG_DRAW)
    if (!isRiver && info.handTier === 'STRONG_DRAW' && !isMultiway) {
      const semiFreq = Math.max(0.15, Math.min(0.80, 0.58 + ex.nitScore * 0.20 - ex.stationScore * 0.30 + (sm.bluffMod || 0)));
      if (Math.random() < semiFreq) {
        const mult = info.hasNutFlushDraw || (info.hasFlushDraw && info.hasOESD) ? 0.75 : 0.55;
        const betSize = Math.min(chips, Math.max(minRaise || _bb, _round(_pot * mult)));
        const raiseTo = Math.min(maxTotal, Math.max(minRaiseTotal, (bet || 0) + betSize));
        return {
          action: raiseTo >= maxTotal ? 'allin' : 'raise',
          raiseTo,
          realizedEq,
          evDiffBB: 0.6,
          foldEq: 0.44,
          spr,
          mix: normalizeMix4(0, Math.round((1 - semiFreq) * 100), Math.round(semiFreq * 100), 0, false),
          boardInfo: info,
          summary: `[V2·${phase}] 持[${info.handLabel}] 强听牌半诈唬下注 ${Math.round(mult * 100)}% 池，兼具弃牌率与补牌权益。`
        };
      }
    }

    // 3. RESTORED: Blocker-Driven River & Turn Polarized Bluffing!
    // (Fixes legacy airBlock bug that caused 0% river bluff frequency!)
    const canRiverPolarBluff = isRiver && info.effectiveMadeCat === 0 && !info.blocksMissedFlushDraw;
    if ((info.handTier === 'BLOCKER_BLUFF' || canRiverPolarBluff) && !isMultiway && ex.stationScore < 0.45) {
      // Polarized GTO river bluff frequency scales with sizing B/(P+B) and blocker quality
      const sizingMult = (info.nutFlushBlocker || info.bluffScore >= 0.20) ? (isRiver ? 1.10 : 0.78) : (isRiver ? 0.75 : 0.66);
      const gtoBluffBase = isRiver ? (info.handTier === 'BLOCKER_BLUFF' ? 0.30 : 0.18) : 0.20;
      const blockerBoost = Math.max(-0.14, Math.min(0.28, info.bluffScore * 0.95));
      const exploitBoost = ex.nitScore * 0.18 - ex.stationScore * 0.40 - ex.maniacScore * 0.20 + (sm.bluffMod || 0) * 0.6;
      const bluffFreq = Math.max(0.03, Math.min(0.62, gtoBluffBase + blockerBoost + exploitBoost + (rangeAdv > 0.04 ? 0.07 : 0)));

      if (Math.random() < bluffFreq) {
        const betSize = Math.min(chips, Math.max(minRaise || _bb, _round(_pot * sizingMult)));
        const raiseTo = Math.min(maxTotal, Math.max(minRaiseTotal, (bet || 0) + betSize));
        // Never shove 500BB as a river bluff! Cap bluff at 1.25x pot.
        if (betSize <= _pot * 1.35) {
          return {
            action: raiseTo >= maxTotal ? 'allin' : 'raise',
            raiseTo,
            realizedEq,
            evDiffBB: 0.4,
            foldEq: Math.min(0.68, 0.38 + info.bluffScore * 0.5),
            spr,
            mix: normalizeMix4(0, Math.round((1 - bluffFreq) * 100), Math.round(bluffFreq * 100), 0, false),
            boardInfo: info,
            summary: `[V2·${phase}·阻断诈唬] 持[${info.handLabel}]${info.blockerNote ? `(${info.blockerNote})` : ''}，按 GTO 极化比例以 ${Math.round(sizingMult * 100)}% 池执行平衡诈唬。`
          };
        }
      }
    }

    // Default Check (MEDIUM_SDV / unblocked AIR)
    return {
      action: 'check', raiseTo: 0, realizedEq, evDiffBB: Number(((realizedEq * _pot) / _bb).toFixed(1)),
      foldEq: 0, spr, mix: { fold: 0, call: 100, raise: 0, allin: 0 }, boardInfo: info,
      summary: `[V2·${phase}·SPR ${spr.toFixed(1)}] 持[${info.handLabel}] 范围胜率 ${Math.round(realizedEq * 100)}%，过牌控池实现摊牌权益。`
    };
  }

  // ===================== E. FACING A BET / RAISE (toCall > 0) =====================
  const facingRaise = (bet || 0) > 0;
  const lineArr = Array.isArray(oppActionLine) ? oppActionLine : [];
  const obCount = lineArr.filter(t => t === 'F:OB' || t === 'T:OB' || t === 'R:OB').length;
  const facingHeavyPressure = facingRaise || betRatio >= 1.05 || obCount >= 2;

  // Adjust call equity with blocker bluff-catching, runout, exploit, and deep-stack reverse implied odds
  let eqAdj = 0;
  if (!usedRangeTracker) {
    // Only apply heuristic sizing penalty when stateless (rangeTracker ALREADY narrowed villain range!)
    eqAdj -= (phase === 'river' ? 0.06 : 0.03) + (facingRaise ? 0.07 : 0) + (betRatio >= 0.9 ? 0.05 : 0);
  } else {
    // Light refinement for multi-street check-raise / heavy polarization
    if (facingRaise) eqAdj -= 0.035;
    if (obCount >= 2 && ex.maniacScore < 0.30) eqAdj -= 0.03;
  }

  // Blocker-based bluff catching on river
  if (isRiver) eqAdj += (info.bluffCatchScore || 0) * 0.45;
  // Bounded exploit call shift (negative callShift = call wider vs maniac, positive = fold tighter vs nit)
  eqAdj -= (ex.callShift || 0) + (sm.callMod || 0);

  // 500 BB Deep-Stack Reverse Implied Odds Protection for One Pair!
  // Facing a Check-Raise or giant multi-street bet at SPR > 12 with 1 pair -> respect nutted range!
  let deepOnePairGuard = false;
  if (isDeep && info.effectiveMadeCat === 1 && !info.isNutOrNearNut) {
    if (facingRaise && _toCall >= _pot * 0.55) {
      eqAdj -= 0.08;
      deepOnePairGuard = true;
    } else if (betRatio >= 1.10 && phase !== 'flop' && ex.maniacScore < 0.35) {
      eqAdj -= 0.07;
      deepOnePairGuard = true;
    } else if (_toCall >= _bb * 45 && ex.maniacScore < 0.40) {
      // Facing >45BB bet with a single pair in 500BB game -> strong caution
      eqAdj -= 0.09;
      deepOnePairGuard = true;
    }
  }

  // Nut/near-nut protection: never fold monsters
  if (info.isNutOrNearNut && !info.playsBoard) eqAdj += 0.08;

  const effCallEq = Math.max(0.02, Math.min(0.98, realizedEq + eqAdj));

  // Implied odds for draws on flop/turn
  let impliedOddsBonus = 0;
  if (!isRiver && spr >= 3.0 && (info.hasFlushDraw || info.hasOESD)) {
    impliedOddsBonus = Math.min(_pot * 0.25, chips * 0.06) * (isIP ? 1.15 : 0.90);
  }
  const evCall = effCallEq * (_pot + _toCall) - _toCall + impliedOddsBonus;

  // Value Raise & Balanced Semi-Bluff / Blocker Check-Raise
  const canRaise = chips > _toCall + (minRaise || _bb) * 0.5;
  let wantValueRaise = false;
  let wantBluffRaise = false;

  if (canRaise) {
    // STRICT 500BB RULE: NEVER value-raise one pair into a huge stack-off at high SPR!
    if (info.isNutOrNearNut || (info.effectiveMadeCat >= 3 && !info.fourFlush) || (info.isTwoPair && !info.flushPresent && !info.fourStraight && !facingRaise)) {
      wantValueRaise = true;
    } else if (!isDeep && spr <= 2.4 && info.handTier === 'TOP_PAIR_GOOD' && effCallEq >= 0.68) {
      wantValueRaise = true;
    }

    // Balanced Semi-Bluff / Blocker Raise (Flop/Turn strong draws OR River nut-blocker polarization!)
    if (!isMultiway && !facingRaise && ex.stationScore < 0.40 && ex.maniacScore < 0.40) {
      if (!isRiver && info.handTier === 'STRONG_DRAW' && betRatio <= 0.85) {
        const xrProb = (info.hasFlushDraw && info.hasOESD) ? 0.55 : (info.hasNutFlushDraw ? 0.32 : 0.20);
        if (Math.random() < xrProb) wantBluffRaise = true;
      } else if (isRiver && info.nutFlushBlocker && info.effectiveMadeCat === 0 && betRatio <= 0.80 && Math.random() < 0.22) {
        wantBluffRaise = true;
      }
    }
  }

  if (wantValueRaise || wantBluffRaise) {
    // Sizing: NEVER blindly use raiseMult=99 (500BB jam)! Scale reasonably by SPR & bet size.
    const raiseMult = spr <= 2.0 ? 99 : (isRiver ? 2.5 : (betRatio <= 0.40 ? 3.2 : 2.65));
    const targetTo = raiseMult >= 50
      ? maxTotal
      : Math.min(maxTotal, Math.max(minRaiseTotal, _round(Math.max(currentBet * raiseMult, currentBet + _pot * 0.65))));
    // Deep stack safety: even with value raise (non-nuts), don't overshoot into senseless 5x-pot jam
    const cappedTo = (isDeep && !info.isNutOrNearNut && targetTo > currentBet + _pot * 2.2)
      ? Math.min(maxTotal, Math.max(minRaiseTotal, _round(currentBet + _pot * 1.45)))
      : targetTo;

    if (cappedTo > currentBet) {
      const isJam = cappedTo >= maxTotal;
      const rMix = wantValueRaise
        ? normalizeMix4(0, 22, isJam ? 0 : 78, isJam ? 78 : 0, true)
        : normalizeMix4(20, 40, isJam ? 0 : 40, isJam ? 40 : 0, true);
      return {
        action: isJam ? 'allin' : 'raise',
        raiseTo: cappedTo,
        realizedEq: effCallEq,
        evDiffBB: Number(Math.max(0.6, (effCallEq - potOdds) * (_pot / _bb)).toFixed(1)),
        foldEq: wantBluffRaise ? 0.48 : 0.35,
        spr,
        mix: rMix,
        boardInfo: info,
        summary: `[V2·${phase}·SPR ${spr.toFixed(1)}] 持[${info.handLabel}] 面对 ${Math.round(betRatio * 100)}% 池，执行${wantValueRaise ? '强牌价值反加' : '阻断/听牌半诈唬过牌加注'}（范围胜率 ${Math.round(effCallEq * 100)}%）。`
      };
    }
  }

  // Call vs Fold decision (with pure-air river guard & MDF sanity)
  const isHopelessAir = (phase === 'turn' || phase === 'river') && info.effectiveMadeCat === 0 && !info.hasFlushDraw && !info.hasOESD && effCallEq < potOdds + 0.04;
  if (evCall > 0 && !isHopelessAir) {
    const edge = effCallEq - potOdds;
    const callMix = edge > 0.10 ? normalizeMix4(5, 90, 5, 0, true) : normalizeMix4(30, 70, 0, 0, true);
    const isAllInCall = _toCall >= chips;
    return {
      action: isAllInCall ? 'allin' : 'call',
      raiseTo: isAllInCall ? maxTotal : 0,
      realizedEq: effCallEq,
      evDiffBB: Number(Math.max(0.1, evCall / _bb).toFixed(1)),
      foldEq: 0,
      spr,
      mix: callMix,
      boardInfo: info,
      summary: `[V2·${phase}·SPR ${spr.toFixed(1)}] 持[${info.handLabel}]${info.blockerNote ? `(${info.blockerNote})` : ''} 面对 ${Math.round(betRatio * 100)}% 池，实效范围胜率 ${Math.round(effCallEq * 100)}% > 赔率 ${Math.round(potOdds * 100)}%，正 EV 跟注（剥削:${ex.tag}）。`
    };
  }

  return {
    action: 'fold',
    raiseTo: 0,
    realizedEq: effCallEq,
    evDiffBB: 0,
    foldEq: 0,
    spr,
    mix: normalizeMix4(85, 15, 0, 0, true),
    boardInfo: info,
    summary: `[V2·${phase}·SPR ${spr.toFixed(1)}] 持[${info.handLabel}] 面对 ${Math.round(betRatio * 100)}% 池${deepOnePairGuard ? '（超深码单对控池纪律）' : ''}，实效胜率 ${Math.round(effCallEq * 100)}% < 赔率 ${Math.round(potOdds * 100)}%，纪律弃牌止损。`
  };
}

/**
 * Dedicated review evaluator for /api/gto-eval endpoint:
 * Exposes exact 184-flop Solver Chart breakdown + 5-dimension commentary comparing user's action vs GTO.
 */
function evaluateSpotForReviewV2(ctx) {
  const dec = decideHoldemV2(ctx);
  const bInfo = dec.boardInfo || analyzeBoardAndHand(ctx.holeCards, ctx.community);

  // Also include raw flop chart info on any flop spot (even if facing bet, so review shows theoretical board texture!)
  let flopChart = dec.flopChart || null;
  if (!flopChart && ctx.phase === 'flop' && Array.isArray(ctx.community) && ctx.community.length >= 3) {
    const raw = getFlopRangeStrategy({
      community: ctx.community,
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
        equity: dec.realizedEq || 0.5
      });
      flopChart = {
        canonicalKey: raw.key,
        matchLevel: raw.matchLevel,
        matchDesc: raw.matchDesc,
        neighbors: raw.neighbors,
        spotType: raw.spotType,
        textureTag: raw.features.textureTag,
        shortStackShifted: raw.shortStackShifted,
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

  // 5-Dimension structured review commentary
  const userAct = ctx.userAction || null;
  const userMatched = !userAct || userAct === dec.action || (userAct === 'bet' && dec.action === 'raise');
  const fiveDimReview = {
    boardStructure: flopChart
      ? `标准同构键 ${flopChart.canonicalKey}（${flopChart.matchDesc} · ${flopChart.textureTag}），牌面策略类型：${flopChart.regime}`
      : `${bInfo.textureTag}${bInfo.runoutLabel ? ' · ' + bInfo.runoutLabel : ''}（湿润度 ${Math.round((bInfo.wetness || 0.3) * 100)}%）`,
    handTierAndBlockers: `手牌分层 [${bInfo.handLabel} / ${bInfo.handTier}]${bInfo.blockerNote ? ' · 阻断：' + bInfo.blockerNote : ' · 无关键阻断'}`,
    depthAndSPR: `有效后手 ${Math.round(ctx.effStackBB || 100)}BB · SPR ${(dec.spr || 0).toFixed(1)}${(ctx.effStackBB || 100) > 200 ? '（超深码单对控池区）' : ((ctx.effStackBB || 100) <= 45 ? '（短码换挡区）' : '')}`,
    theoryFrequencies: flopChart
      ? Object.entries(flopChart.rangeDist).map(([k, v]) => `${k}:${v}%`).join(' / ')
      : `Fold:${dec.mix.fold}% / Call:${dec.mix.call}% / Raise:${dec.mix.raise}% / AllIn:${dec.mix.allin}%`,
    verdict: userAct
      ? (userMatched ? `✅ 你的选择 (${userAct}) 符合 V2 GTO 推荐 (${dec.action})` : `⚠️ 你的选择 (${userAct}) 偏离 V2 GTO 推荐 (${dec.action})，建议参考理论频次调整`)
      : `V2 推荐：${dec.action}${dec.raiseTo > 0 ? ' → ' + dec.raiseTo : ''}`
  };

  return {
    ...dec,
    flopChart,
    boardInfo: bInfo,
    fiveDimReview
  };
}

module.exports = {
  decideHoldemV2,
  evaluateSpotForReviewV2,
  computeGeometricMult
};

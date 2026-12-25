'use strict';

/**
 * Bluff-Catching & Anti-Steal Engine (抓鸡引擎)
 *
 * Implements:
 * 1. Exact Minimum Defense Frequency (MDF = 1 / (1 + b)) adjusted for OOP, multiway shared defense,
 *    and deep-stack implied odds, paired with narrowed-range equity vs pot odds b / (1 + 2b).
 * 2. Unblocking-Bluffs Ranking:
 *      Among equal bluff-catchers, prefers hands that BLOCK villain's value AND UNBLOCK villain's
 *      missed draws (explicitly penalizing bluff-catchers holding a missed-flush-draw card on river!).
 * 3. Line-Inconsistency & Maniac Trap Detection:
 *      Flags suspicious lines (PF:Call -> F:X -> T:X -> R:OB, consecutive overbets from maniacs,
 *      high river aggression) -> widens catch-downs vs Maniac and mixes Flop/Turn slow-play traps.
 * 4. 500 BB Deep-Stack Moat:
 *      At effStackBB > 200, strictly prevents stacking off 500 BB with ordinary 1-pair / top-pair
 *      bluff-catchers; over-folds 1-pair against NitRock multi-street heavy barrels or Turn Check-Raise.
 */

function computeMDF(betRatio, { isIP = true, activeOpps = 1, isDeep = false } = {}) {
  const b = Math.max(0.05, Number(betRatio) || 0.5);
  const rawMdf = 1 / (1 + b);
  // Multiway defense burden is shared across all callers: MDF^(1/activeOpps) or scaled down
  let effMdf = activeOpps > 1 ? Math.pow(rawMdf, 1 + (activeOpps - 1) * 0.45) : rawMdf;
  if (!isIP) effMdf *= 0.94;
  if (isDeep) effMdf *= 0.95;
  return {
    rawMdf: Number(rawMdf.toFixed(3)),
    effMdf: Number(Math.max(0.15, Math.min(0.88, effMdf)).toFixed(3)),
    potOddsReq: Number((b / (1 + 2 * b)).toFixed(3))
  };
}

/**
 * Score a bluff-catching hand by value-blocking + bluff-unblocking properties.
 * Returns { adj (-0.12..+0.12), note }.
 */
function scoreBluffCatcher(boardInfo, phase = 'river') {
  if (!boardInfo) return { adj: 0, note: '' };
  let adj = 0;
  const notes = [];

  if (phase === 'river') {
    // Unblocking villain's missed flush draws is THE #1 river bluff-catching tiebreaker
    if (boardInfo.unblocksMissedDraws) {
      adj += 0.055;
      notes.push('不阻断对手落空同花诈唬(+抓鸡优先级)');
    } else if (boardInfo.blocksMissedFlushDraw) {
      adj -= 0.065;
      notes.push('阻断对手落空听牌(-弃牌倾向)');
    }
  }

  if (boardInfo.nutFlushBlocker && boardInfo.flushPresent) {
    adj += 0.045;
    notes.push('阻断坚果同花价值');
  }
  if (boardInfo.tripsBlocker && boardInfo.pairedBoard) {
    adj += 0.04;
    notes.push('阻断公对三条/葫芦');
  }
  if (boardInfo.straightBlocker && (boardInfo.fourStraight || boardInfo.isStraightCompleting)) {
    adj += 0.03;
    notes.push('阻断顺子价值');
  }

  return {
    adj: Number(Math.max(-0.10, Math.min(0.11, adj)).toFixed(3)),
    note: notes.join(' · ')
  };
}

/**
 * Inspect opponent's cross-street action line for polarization, trap, or bluff-inconsistency clues.
 */
function analyzeLineConsistency(oppActionLine, { phase = 'river', betRatio = 0.5, facingRaise = false, exploitProfile = null }) {
  const arr = Array.isArray(oppActionLine) ? oppActionLine : [];
  const ex = exploitProfile || { maniacScore: 0, nitScore: 0, stationScore: 0, riverAggEst: 0.30, postOverbetEst: 0.08 };
  const has = (tok) => arr.includes(tok);
  const obCount = arr.filter(t => t === 'F:OB' || t === 'T:OB' || t === 'R:OB').length;

  let eqAdj = 0;
  let verdict = 'neutral';
  let tag = '';

  // 1. Suspicious River Ambush: Flop X -> Turn X -> River sudden Overbet/Big Bet
  if (phase === 'river' && has('F:X') && has('T:X') && betRatio >= 0.85) {
    if (ex.nitScore >= 0.35) {
      eqAdj -= 0.05;
      verdict = 'nit_trap';
      tag = '紧弱对手连过→河牌重注(警惕慢打暗三)';
    } else {
      eqAdj += 0.055 + ex.maniacScore * 0.04;
      verdict = 'suspicious_steal';
      tag = '线路破绽[翻/转过牌→河牌突袭偷池，放宽抓鸡]';
    }
  }
  // 2. Flop Bet -> Turn Check (capped weakness) -> River Bet
  else if (phase === 'river' && (has('F:B') || has('F:OB')) && has('T:X') && betRatio <= 1.15) {
    eqAdj += 0.04;
    verdict = 'capped_river_stab';
    tag = '线路破绽[转牌示弱→河牌开火，范围受限可抓鸡]';
  }
  // 3. Consecutive Overbets across streets
  else if (obCount >= 2 || (obCount >= 1 && betRatio >= 1.05)) {
    if (ex.maniacScore >= 0.32 || ex.riverAggEst >= 0.48) {
      eqAdj += 0.065;
      verdict = 'maniac_overbet';
      tag = '疯狗连续超池(极化偏诈唬，抓鸡放宽)';
    } else if (ex.nitScore >= 0.30) {
      eqAdj -= 0.095;
      verdict = 'nit_heavy_value';
      tag = '紧弱连续超池(极高概率坚果价值)';
    } else {
      eqAdj -= 0.045;
      verdict = 'polarized_overbet';
      tag = '连续超池极化重注(需强成牌或去阻断抓鸡)';
    }
  }
  // 4. Turn / Flop Check-Raise followed by heavy continuation
  else if ((has('F:XR') && (has('T:B') || has('T:OB'))) || (has('T:XR') && phase === 'river') || (facingRaise && phase === 'turn')) {
    if (ex.maniacScore < 0.35) {
      eqAdj -= (ex.nitScore >= 0.25 ? 0.095 : 0.055);
      verdict = 'heavy_xr_value';
      tag = '遭遇转牌/过牌加注重压(偏重价值)';
    }
  }

  return { eqAdj: Number(eqAdj.toFixed(3)), verdict, tag, obCount };
}

/**
 * Master Bluff-Catching Evaluation when facing a bet or raise (toCall > 0).
 */
function evaluateBluffCatch({
  phase = 'river',
  betRatio = 0.5,
  toCall = 0,
  pot = 1000,
  bb = 200,
  chips = 50000,
  spr = 10,
  effStackBB = 100,
  isIP = true,
  facingRaise = false,
  realizedEq = 0.5,
  boardInfo,
  exploitProfile = null,
  multiwayInfo = null,
  oppActionLine = [],
  usedRangeTracker = false,
  styleMod = null,
  story = null,
  blockerDefAdj = 0
}) {
  const isRiver = phase === 'river';
  const isDeep = effStackBB >= 200 || spr > 18;
  const ex = exploitProfile || { archetype: 'balanced', maniacScore: 0, nitScore: 0, stationScore: 0, callShift: 0, tag: '均衡型' };
  const mw = multiwayInfo || { totalInPot: 2, isMultiway: false, callReqAdd: 0, isSandwiched: false };
  const sm = styleMod || { callMod: 0 };

  const potBeforeBet = pot > toCall ? Math.max(bb, pot - toCall) : Math.max(bb, pot);
  const villainBetOverPot = toCall > 0 ? Math.max(betRatio, toCall / potBeforeBet) : 0;

  const mdfInfo = computeMDF(betRatio, { isIP, activeOpps: Math.max(1, (mw.totalInPot || 2) - 1), isDeep });
  const unblocker = scoreBluffCatcher(boardInfo, phase);
  const lineInfo = analyzeLineConsistency(oppActionLine, { phase, betRatio, facingRaise, exploitProfile: ex });

  const storyAdj = (story && typeof story.villainStoryCallAdj === 'number') ? story.villainStoryCallAdj : 0;
  const blkAdj = Number(blockerDefAdj) || 0;
  let eqAdj = unblocker.adj + lineInfo.eqAdj + storyAdj + blkAdj;

  // Only apply static sizing range penalty if stateless (RangeTracker already narrowed opponent's range!)
  if (!usedRangeTracker) {
    eqAdj -= (isRiver ? 0.055 : 0.03) + (facingRaise ? 0.065 : 0) + (betRatio >= 0.90 ? 0.045 : 0);
  } else {
    if (facingRaise) eqAdj -= 0.03;
  }

  // Opponent exploit call adjustment (negative callShift = call wider vs maniac; positive = fold more vs nit)
  eqAdj -= (ex.callShift || 0) + (sm.callMod || 0);

  // Multiway & sandwich call tightening
  eqAdj -= (mw.callReqAdd || 0);

  // 500 BB Deep-Stack Moat: strictly protect single pairs from stacking off 200-500 BB!
  let deepOnePairFold = false;
  let hardDeepRiverOnePairFold = false;
  let maniacDeepRiverCatchMix = false;
  const isOnePairBluffCatcher = boardInfo && boardInfo.effectiveMadeCat === 1 && !boardInfo.isNutOrNearNut;
  if (isDeep && isOnePairBluffCatcher) {
    // 0. Hard Stop-Loss on River: >=200BB deep, ordinary 1-pair facing >150% pot AND >80BB overbet/shove
    if (isRiver && villainBetOverPot > 1.50 && toCall > bb * 80) {
      const isConfirmedHighManiac = (ex.archetype === 'maniac' && (ex.maniacScore || 0) >= 0.50);
      const hasStrongBluffCatchBlockers = !boardInfo.blocksMissedFlushDraw && (
        unblocker.adj >= 0.02 ||
        boardInfo.unblocksMissedDraws ||
        ((boardInfo.handTier === 'TOP_PAIR_GOOD' || boardInfo.isOverpair) && !boardInfo.flushPresent && !boardInfo.fourStraight)
      );
      if (isConfirmedHighManiac && hasStrongBluffCatchBlockers) {
        // Narrow exception: retain small-proportion bluff-catch vs confirmed high-score maniac with strong blockers
        eqAdj -= 0.12;
        maniacDeepRiverCatchMix = true;
      } else {
        eqAdj -= 0.28;
        deepOnePairFold = true;
        hardDeepRiverOnePairFold = true;
      }
    }
    // 1. Against NitRock multi-street heavy barrels or Turn Check-Raise -> decisive over-fold
    else if (ex.nitScore >= 0.25 && (facingRaise || betRatio >= 0.70 || lineInfo.obCount >= 1)) {
      eqAdj -= 0.14;
      deepOnePairFold = true;
    }
    // 2. Facing a Check-Raise or giant multi-street bet (> 45 BB or > 110% pot) with 1 pair at 500 BB
    else if ((facingRaise && toCall >= pot * 0.50) || (betRatio >= 1.10 && phase !== 'flop' && ex.maniacScore < 0.40)) {
      eqAdj -= 0.10;
      deepOnePairFold = true;
    }
    // 3. Facing a massive absolute chip commitment (> 60 BB) with ordinary 1 pair at 500 BB -> refuse to stack off!
    else if (toCall >= bb * 60 && ex.maniacScore < 0.45) {
      eqAdj -= 0.13;
      deepOnePairFold = true;
    }
  }

  // Monster protection: never fold nuts / near-nuts
  if (boardInfo && boardInfo.isNutOrNearNut && !boardInfo.playsBoard) {
    eqAdj += 0.09;
    deepOnePairFold = false;
    hardDeepRiverOnePairFold = false;
    maniacDeepRiverCatchMix = false;
  }

  // --- Clamped Persona Micro-Traits (NiKo: Finals Choke on river >=75% marginal catch; Maguire: Iron Defense bluff-catch) ---
  const riverChokeBias = Math.max(0, Math.min(0.12, Number(sm.riverPressureFoldBias) || 0));
  const ironCatchBonus = Math.max(0, Math.min(0.10, Number(sm.bluffCatchBonus) || 0));
  let personaCatchNote = '';

  // NiKo: ONLY on river facing heavy bet >= 75% pot with marginal 1-pair bluff-catcher (NEVER folds 2P/sets/nuts or small/med bets!)
  const isNikoRiverPressureSpot = riverChokeBias > 0 && isRiver && betRatio >= 0.75 && isOnePairBluffCatcher &&
    !boardInfo.isTwoPair && !boardInfo.isSet && !boardInfo.isOverpair;
  if (isNikoRiverPressureSpot) {
    eqAdj -= riverChokeBias * 0.38; // Mild ~3.8% equity squeeze on marginal river pressure
    personaCatchNote = '河牌重压抗压微降';
  }

  // Maguire: Turn/River facing pressure with legitimate made bluff-catcher (NEVER calls hopeless pure air or breaks 500BB moat!)
  const isMaguireCatchSpot = ironCatchBonus > 0 && (phase === 'turn' || phase === 'river') && betRatio >= 0.35 &&
    !deepOnePairFold && !hardDeepRiverOnePairFold && boardInfo && boardInfo.effectiveMadeCat >= 1 && !boardInfo.playsBoard;
  if (isMaguireCatchSpot) {
    const blockerBoost = unblocker.adj >= 0 ? 1.15 : 0.75;
    eqAdj += ironCatchBonus * 0.40 * blockerBoost; // Mild ~3.2%-3.7% defense bump with valid bluff-catcher
    personaCatchNote = '铁血防守抓鸡加成';
  }

  const effCallEq = Math.max(0.02, Math.min(0.98, realizedEq + eqAdj));
  const potOdds = toCall / Math.max(1, pot + toCall);

  // Draw implied odds on flop/turn
  let impliedBonus = 0;
  if (!isRiver && spr >= 3.0 && boardInfo && (boardInfo.hasFlushDraw || boardInfo.hasOESD)) {
    impliedBonus = Math.min(pot * 0.25, chips * 0.06) * (isIP ? 1.15 : 0.88);
  }
  const evCall = effCallEq * (pot + toCall) - toCall + impliedBonus;

  const isHopelessAir = (phase === 'turn' || phase === 'river') && boardInfo && boardInfo.effectiveMadeCat === 0 && !boardInfo.hasFlushDraw && !boardInfo.hasOESD && effCallEq < potOdds + 0.04;
  let shouldCall = evCall > 0 && !isHopelessAir && !hardDeepRiverOnePairFold;
  if (maniacDeepRiverCatchMix && shouldCall) {
    // Small-proportion bluff-catch exception (~30%) vs confirmed high-score maniac on >=200BB river 1-pair shove
    const maniacCallProb = Math.min(0.38, 0.22 + ((ex.maniacScore || 0.5) - 0.5) * 0.32);
    if (Math.random() > maniacCallProb) {
      shouldCall = false;
      deepOnePairFold = true;
    }
  }

  // Bounded mixed-frequency tie-breakers strictly inside the marginal bluff-catcher zone
  const eqEdge = effCallEq - potOdds;
  if (isNikoRiverPressureSpot && shouldCall && eqEdge < 0.16) {
    // 8%–12% mild extra fold probability under >=75% river pressure with marginal 1-pair
    const chokeFoldProb = Math.max(0.08, Math.min(0.12, riverChokeBias));
    if (Math.random() < chokeFoldProb) shouldCall = false;
  } else if (isMaguireCatchSpot && !shouldCall && !isHopelessAir && !hardDeepRiverOnePairFold && eqEdge >= -0.055) {
    // 6%–10% iron-defense hero-call mix on close marginal bluff-catchers
    const ironCallProb = Math.max(0.06, Math.min(0.10, ironCatchBonus));
    if (Math.random() < ironCallProb) shouldCall = true;
  }

  return {
    shouldCall,
    effCallEq: Number(effCallEq.toFixed(3)),
    evCall,
    potOdds: Number(potOdds.toFixed(3)),
    mdf: mdfInfo.rawMdf,
    effMdf: mdfInfo.effMdf,
    unblockerAdj: unblocker.adj,
    unblockerNote: unblocker.note,
    lineVerdict: lineInfo.verdict,
    lineTag: lineInfo.tag || (story && story.villainStoryLeak ? story.villainStoryLabel : ''),
    storyAdj,
    deepOnePairFold,
    personaCatchNote
  };
}

/**
 * Determine whether Hero should slow-play Check a strong hand on Flop/Turn to protect checking range
 * and trap Maniac / hyper-aggressive opponents (always bounded, never 100% deterministic!).
 */
function shouldTrapCheckStrongHand({ phase, boardInfo, exploitProfile, isMultiway = false }) {
  if (phase === 'river' || isMultiway || !boardInfo) return { trap: false, prob: 0 };
  const ex = exploitProfile || { maniacScore: 0, trapFreq: 0.08 };
  if (boardInfo.handTier !== 'NUTS_STRONG') return { trap: false, prob: 0 };
  // Never trap on ultra-wet 4-flush / 4-straight boards where free cards are fatal
  if (boardInfo.fourFlush || boardInfo.fourStraight) return { trap: false, prob: 0 };

  const baseTrap = ex.maniacScore >= 0.32 ? Math.min(0.55, ex.trapFreq || 0.35) : 0.08;
  return {
    trap: Math.random() < baseTrap,
    prob: Number(baseTrap.toFixed(2))
  };
}

module.exports = {
  computeMDF,
  scoreBluffCatcher,
  analyzeLineConsistency,
  evaluateBluffCatch,
  shouldTrapCheckStrongHand
};

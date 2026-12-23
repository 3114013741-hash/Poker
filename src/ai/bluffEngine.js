'use strict';

/**
 * Balanced Bluffing & Pressure Engine (吓唬引擎)
 *
 * Implements solver-grounded bluff construction:
 * 1. Sizing-anchored optimal bluff ratio:
 *      River pure bluff share = b / (1 + 2b)
 *        33% -> 19.9% | 75% -> 30.0% | 100% -> 33.3% | 125% -> 35.7% | 150% -> 37.5%
 *      Flop/Turn semi-bluff quota = b / (1 + 2b) + 0.05..0.10 (draws retain realization equity)
 * 2. Lightweight Blocker Scoring:
 *      + Rewards blocking villain's calling value (nut flush A/K, 2nd nut flush, straight, trips/set, top pair)
 *      - Penalizes blocking villain's folding range (missed flush draw cards, low disconnected trash)
 * 3. Scare-Card Multi-Street Barrels + Delayed Turn C-Bet + OOP Check-Raise Semi-Bluff (10%-25% XR semi-bluff mix)
 * 4. Opponent Profile Modulation:
 *      - NitRock / high fold-to-bet -> +10%..+20% bluff boost
 *      - CallingStation -> slashes pure river air bluffs toward 0%, shifts to thin value
 */

function theoreticalBluffShare(betFrac, phase = 'river') {
  const b = Math.max(0.15, Math.min(2.5, Number(betFrac) || 0.75));
  const riverOptimal = b / (1 + 2 * b);
  if (phase === 'river') return Number(riverOptimal.toFixed(4));
  // Flop/Turn draws retain showdown equity -> +6%..+9% semi-bluff allowance
  const semiBoost = phase === 'flop' ? 0.08 : 0.06;
  return Number(Math.min(0.48, riverOptimal + semiBoost).toFixed(4));
}

/**
 * Fast zero-allocation Blocker Bluff Candidate Scorer (-0.30 .. +0.45).
 */
function scoreBluffCandidate(boardInfo) {
  if (!boardInfo) return { score: 0, reasons: [] };
  let score = 0;
  const reasons = [];

  if (boardInfo.nutFlushBlocker) {
    score += 0.26;
    reasons.push('持有坚果同花阻断牌');
  } else if (boardInfo.secondNutFlushBlocker) {
    score += 0.13;
    reasons.push('持有次坚果同花阻断牌');
  }

  if (boardInfo.straightBlocker) {
    score += (boardInfo.fourStraight || boardInfo.isStraightCompleting) ? 0.18 : 0.09;
    reasons.push('阻断对手顺子价值组合');
  }

  if (boardInfo.tripsBlocker && boardInfo.pairedBoard) {
    score += 0.15;
    reasons.push('阻断公对三条/葫芦');
  }

  if (boardInfo.hasNutFlushDraw) {
    score += 0.12;
    reasons.push('坚果同花听牌高后备胜率');
  } else if (boardInfo.hasFlushDraw || boardInfo.hasOESD) {
    score += 0.08;
    reasons.push('强听牌半诈唬权益');
  }

  // Penalty for blocking opponent's folding range (missed flush draw cards!)
  if (boardInfo.blocksMissedFlushDraw) {
    score -= 0.20;
    reasons.push('阻断对手落空听牌(不利诈唬)');
  } else if (boardInfo.unblocksMissedDraws) {
    score += 0.05;
    reasons.push('不阻断对手弃牌听牌');
  }

  return {
    score: Number(Math.max(-0.30, Math.min(0.45, score)).toFixed(3)),
    reasons
  };
}

/**
 * Evaluate whether Hero should fire a Bluff / Semi-Bluff / Delayed C-Bet / Scare-Card Barrel
 * when checked to (toCall === 0).
 */
function evaluateLeadBluff({
  phase = 'river',
  boardInfo,
  exploitProfile = null,
  multiwayInfo = null,
  isPFA = false,
  isDelayedCbetSpot = false,
  rangeAdv = 0,
  nutAdv = 0,
  spr = 10,
  styleMod = null,
  story = null
}) {
  const isRiver = phase === 'river';
  const ex = exploitProfile || { stationScore: 0, nitScore: 0, maniacScore: 0, foldToBetEst: 0.43, foldToCbetEst: 0.45 };
  const mw = multiwayInfo || { isMultiway: false, banAirMultiBarrel: false, isSandwiched: false };
  const sm = styleMod || { bluffMod: 0 };
  const st = story || null;

  const hasStrongDraw = !isRiver && !!(boardInfo && (boardInfo.hasFlushDraw || boardInfo.hasOESD));
  // Allow Turn Pair + Flush/OESD Combo Draws to semi-bluff instead of freezing in the dead zone!
  const isPairPlusStrongDraw = hasStrongDraw && boardInfo && boardInfo.effectiveMadeCat === 1 && !boardInfo.isOverpair;

  // Never bluff with made value hands (except Turn Pair + Strong Draw combo semi-bluff!)
  if (!boardInfo || (boardInfo.effectiveMadeCat >= 1 && !isPairPlusStrongDraw)) {
    return { shouldBluff: false, bluffFreq: 0, targetBluffShare: 0, sizingMult: 0, blockerScore: 0, reason: '' };
  }

  const blocker = scoreBluffCandidate(boardInfo);
  const hasEliteRiverBlocker = isRiver && (boardInfo.nutFlushBlocker || blocker.score >= 0.22) && !boardInfo.blocksMissedFlushDraw;

  // Credible Story Guard: Capped hero on high dry board + brick turn/river CANNOT fire incoherent air overbet bluffs!
  if (st && st.blockIncoherentOverbetBluff && !hasStrongDraw && !hasEliteRiverBlocker) {
    return {
      shouldBluff: false,
      bluffFreq: 0.01,
      targetBluffShare: 0,
      sizingMult: 0,
      blockerScore: blocker.score,
      storyGuarded: true,
      reason: '连贯性护栏：高牌干燥面前街已示弱封顶，禁止砖头面用纯空气硬唬超池'
    };
  }

  const isProbeSpot = !!(st && st.isProbeSpot);
  const isTurnDefDonk = !!(st && st.isTurnDefenderDonkSpot);
  const effectiveDelayed = isDelayedCbetSpot || !!(st && st.isDelayedCbetSpot);
  const isLimpedLead = !!(st && st.isLimpedPotLeadSpot);

  // Multiway pure-air multi-barrel ban on Turn/River (preserve strong draws, elite river blockers, and Turn Probe after Flop XX!)
  const allowProbeOrLimpStab = !isRiver && (isProbeSpot || effectiveDelayed || isLimpedLead) && (blocker.score >= 0.05 || boardInfo.hasGutshot || hasStrongDraw);
  if (mw.banAirMultiBarrel && !hasStrongDraw && !hasEliteRiverBlocker && !allowProbeOrLimpStab) {
    return { shouldBluff: false, bluffFreq: 0, targetBluffShare: 0, sizingMult: 0, blockerScore: blocker.score, reason: '多人底池禁止无胜率空气连开' };
  }

  // CallingStation protection: crush river pure air bluff frequency toward 0% (allow tiny elite-blocker stab only vs moderate station)
  if (isRiver && ex.stationScore >= 0.40) {
    if (hasEliteRiverBlocker && ex.stationScore < 0.72 && !mw.isSandwiched) {
      const tinyFreq = Number(Math.max(0.05, Math.min(0.11, 0.14 - ex.stationScore * 0.12)).toFixed(3));
      return {
        shouldBluff: Math.random() < tinyFreq,
        bluffFreq: tinyFreq,
        targetBluffShare: theoreticalBluffShare(0.75, 'river'),
        sizingMult: 0.75,
        blockerScore: blocker.score,
        isScareBarrel: false,
        isDelayedCbetSpot: false,
        reason: `混战/跟注站保留极佳阻断牌小比例河牌诈唬（${Math.round(tinyFreq * 100)}%，阻断分 +${blocker.score.toFixed(2)}）`
      };
    }
    return { shouldBluff: false, bluffFreq: 0.01, targetBluffShare: 0, sizingMult: 0, blockerScore: blocker.score, reason: '面对跟注站砍掉河牌纯空气诈唬' };
  }

  // Pick optimal polarized sizing based on blocker strength, scare runout, story context, and street
  let sizingMult = isRiver ? 0.75 : 0.62;
  const isScareBarrel = !!(
    (boardInfo.isOvercardScare && isPFA) ||
    (boardInfo.isFlushCompleting && (boardInfo.nutFlushBlocker || boardInfo.secondNutFlushBlocker)) ||
    (boardInfo.isStraightCompleting && boardInfo.straightBlocker) ||
    (boardInfo.isBoardPairing && isPFA && boardInfo.tripsBlocker)
  );

  if (isRiver && (boardInfo.nutFlushBlocker || blocker.score >= 0.22 || nutAdv >= 0.08)) {
    sizingMult = spr >= 2.2 ? 1.25 : 1.00;
  } else if (isScareBarrel) {
    sizingMult = isRiver ? 1.00 : 0.78;
  } else if (isTurnDefDonk) {
    sizingMult = 0.50;
  } else if (isProbeSpot) {
    sizingMult = isRiver ? 0.66 : 0.58;
  } else if (effectiveDelayed || isLimpedLead) {
    sizingMult = 0.50;
  } else if (hasStrongDraw) {
    sizingMult = (boardInfo.hasNutFlushDraw || (boardInfo.hasFlushDraw && boardInfo.hasOESD)) ? 0.75 : 0.58;
  }

  // Credible Story Guard sizing cap: if Hero is capped on a high dry board (even with elite blocker), NEVER overbet!
  if (st && st.blockIncoherentOverbetBluff) {
    sizingMult = Math.min(sizingMult, 0.50);
  }

  // Heavy-cannon persona sizing preference (e.g. Rooney): step polarized bluffs & strong semi-bluffs toward 75%/100%/125%
  const hcBias = Math.max(0, Math.min(0.45, Number(sm.heavyCannonBias) || 0));
  if (hcBias > 0 && !mw.isMultiway && !(st && st.blockIncoherentOverbetBluff) && (isRiver || hasStrongDraw || isScareBarrel)) {
    if (isRiver) {
      sizingMult = sizingMult < 0.95 ? 1.00 : Math.min(1.25, sizingMult * (1 + hcBias * 0.30));
    } else {
      sizingMult = Math.min(1.00, Math.max(0.75, sizingMult * (1 + hcBias * 0.35)));
    }
    sizingMult = Number(Math.min(1.25, sizingMult).toFixed(2));
  }

  // Anchor frequency directly to theoretical bluff share b / (1 + 2b)
  const targetBluffShare = theoreticalBluffShare(sizingMult, phase);
  let freq = targetBluffShare;

  // Blocker selection shifts probability sharply toward high-blocker combos and away from bad blockers
  freq += blocker.score * 0.90;

  // Scare-card barrel, Turn Probe (punishing capped villain check), Delayed C-bet & Coherent Barrel boosts
  if (isScareBarrel) freq += 0.10;
  if (isProbeSpot) freq += mw.isMultiway ? 0.12 : 0.20;
  if (isTurnDefDonk) freq += mw.isMultiway ? 0.08 : 0.16;
  if (effectiveDelayed) freq += mw.isMultiway ? 0.09 : 0.16;
  if (isLimpedLead && !isRiver) freq += 0.10;
  if (st && st.coherentBarrelBoost > 0) freq += st.coherentBarrelBoost;
  if (rangeAdv >= 0.05) freq += 0.06;
  if (nutAdv >= 0.06) freq += 0.05;

  // Turn strong draw semi-bluff boost (equity + fold equity)
  if (hasStrongDraw) freq = Math.max(freq, targetBluffShare + 0.34);

  // Opponent Exploit Adjustments
  // NitRock / High Fold-to-Bet -> +10%..+20% bluff quota
  const highFoldBonus = Math.max(0, (ex.foldToBetEst || 0.43) - 0.48) * 0.85;
  freq += ex.nitScore * 0.18 + highFoldBonus;
  // CallingStation -> sharp cut
  freq -= ex.stationScore * (isRiver ? 0.55 : 0.35);
  // Maniac -> less air bluffing (let them hang themselves)
  freq -= ex.maniacScore * 0.22;
  freq += (sm.bluffMod || 0) * 0.6;

  // Multiway / Sandwich contraction (keep strong draws, probe stabs, and elite-blocker river bluffs alive)
  if (mw.isMultiway) {
    freq *= (hasStrongDraw ? 0.78 : (hasEliteRiverBlocker ? 0.36 : ((isProbeSpot || effectiveDelayed) ? 0.48 : 0.24)));
    if (hasEliteRiverBlocker && !mw.isSandwiched && ex.stationScore < 0.72) {
      freq = Math.max(freq, 0.075);
    }
  }
  if (mw.isSandwiched) freq *= hasStrongDraw ? 0.84 : 0.68;

  // Credible Story Guard frequency clamp for capped Hero even with elite blocker
  if (st && st.blockIncoherentOverbetBluff) {
    freq = Math.min(freq, 0.08);
  }

  // Hard cap: never bluff river with blocksMissedFlushDraw unless high-score nut blocker overrides
  if (isRiver && boardInfo.blocksMissedFlushDraw && blocker.score < 0.05) {
    freq *= 0.25;
  }

  freq = Math.max(0, Math.min(0.72, Number(freq.toFixed(3))));
  const shouldBluff = freq > 0.02 && Math.random() < freq;

  const tagParts = [];
  if (isTurnDefDonk) tagParts.push('转牌低面防守方主动反抢(Donk)');
  else if (isProbeSpot) tagParts.push('对手翻牌示弱封顶·主动试探下注(Probe)');
  else if (isScareBarrel) tagParts.push('惊悚牌连枪');
  else if (effectiveDelayed) tagParts.push('延迟持续下注(Delayed C-Bet)');
  else if (hasStrongDraw) tagParts.push('强听牌半诈唬');
  else tagParts.push('尺码锚定平衡诈唬');
  if (blocker.reasons.length) tagParts.push(blocker.reasons[0]);

  return {
    shouldBluff,
    bluffFreq: freq,
    targetBluffShare,
    sizingMult,
    blockerScore: blocker.score,
    isScareBarrel,
    isDelayedCbetSpot: effectiveDelayed,
    isProbeSpot,
    isTurnDefDonk,
    reason: `${tagParts.join(' · ')}（理论诈唬占比 ${Math.round(targetBluffShare * 100)}%，阻断评分 ${blocker.score >= 0 ? '+' : ''}${blocker.score.toFixed(2)}）`
  };
}

/**
 * Evaluate OOP / IP Check-Raise Semi-Bluff (or Low-Board Defender Counter XR / River Blocker XR) when facing a bet.
 * Keeps Check-Raise range ~10%–25% semi-bluffs with randomized mixed frequencies.
 */
function evaluateCheckRaiseBluff({
  phase = 'flop',
  boardInfo,
  betRatio = 0.5,
  exploitProfile = null,
  multiwayInfo = null,
  facingRaise = false,
  story = null,
  isIP = false
}) {
  const isRiver = phase === 'river';
  const ex = exploitProfile || { stationScore: 0, nitScore: 0, maniacScore: 0 };
  const mw = multiwayInfo || { isMultiway: false, semiBluffRaiseScale: 1.0, isSandwiched: false };
  const isLowBoardXr = !!(story && story.isLowBoardXrSpot && !facingRaise);
  const isSmallFlopCbet = phase === 'flop' && !facingRaise && betRatio <= 0.48;
  const isMedFlopCbet = phase === 'flop' && !facingRaise && betRatio <= 0.72;

  if (facingRaise || !boardInfo) {
    return { shouldRaiseBluff: false, freq: 0, reason: '' };
  }
  if (ex.stationScore >= 0.42 || ex.maniacScore >= 0.45 || betRatio > 0.90) {
    return { shouldRaiseBluff: false, freq: 0, reason: '' };
  }

  // Allow weak/bottom pair with backdoor draw/gutshot to XR-protect vs small range C-bets on Flop!
  const isWeakPairBackdoorXr = phase === 'flop' && isSmallFlopCbet && !isIP &&
    boardInfo.effectiveMadeCat === 1 && boardInfo.handTier === 'MEDIUM_SDV' &&
    !boardInfo.isOverpair && !boardInfo.isTopPair &&
    (boardInfo.hasBackdoorFlush || boardInfo.hasGutshot);

  if (boardInfo.effectiveMadeCat >= 1 && !isWeakPairBackdoorXr) {
    return { shouldRaiseBluff: false, freq: 0, reason: '' };
  }

  const blocker = scoreBluffCandidate(boardInfo);
  let baseFreq = 0;
  let tag = '';

  if (!isRiver) {
    if (boardInfo.hasFlushDraw && boardInfo.hasOESD) {
      baseFreq = isLowBoardXr ? 0.54 : (isSmallFlopCbet ? 0.52 : 0.44);
      tag = isLowBoardXr ? '低牌面组合听牌反打过牌加注' : '组合听牌半诈唬过牌加注';
    } else if (boardInfo.hasNutFlushDraw) {
      baseFreq = isLowBoardXr ? 0.36 : (isSmallFlopCbet ? 0.36 : 0.28);
      tag = isLowBoardXr ? '低牌面坚果听花反打过牌加注' : '坚果同花听牌过牌加注';
    } else if (boardInfo.hasFlushDraw || boardInfo.hasOESD) {
      baseFreq = isLowBoardXr ? 0.28 : (isSmallFlopCbet ? 0.28 : 0.19);
      tag = isLowBoardXr ? '低牌面强听牌过牌加注压榨高牌' : '强听牌全牌面混合过牌加注';
    } else if (isWeakPairBackdoorXr) {
      baseFreq = isLowBoardXr ? 0.22 : 0.17;
      tag = '面对小注弱对+后门听牌过牌加注反打';
    } else if (isLowBoardXr && (boardInfo.hasGutshot || boardInfo.hasBackdoorFlush || blocker.score >= 0.08)) {
      baseFreq = (boardInfo.hasGutshot && boardInfo.hasBackdoorFlush) ? 0.24
        : (boardInfo.hasGutshot ? 0.18 : 0.15);
      tag = '低小牌面后门/卡顺过牌加注反制(压榨对手落空AK/AQ)';
    } else if (isSmallFlopCbet && !isIP && (boardInfo.hasGutshot || boardInfo.hasBackdoorFlush || blocker.score >= 0.08)) {
      // V3.0 Full-Board OOP Check-Raise vs small 25-45% range C-bets (dry A/K-high, paired, two-tone, connected!)
      baseFreq = (boardInfo.hasGutshot && boardInfo.hasBackdoorFlush) ? 0.22
        : (boardInfo.hasGutshot ? 0.16 : (boardInfo.hasBackdoorFlush ? 0.14 : 0.12));
      tag = '面对小注全牌面后门/阻断过牌加注反击';
    } else if (isMedFlopCbet && !isIP && boardInfo.hasBackdoorFlush && (boardInfo.hasGutshot || blocker.score >= 0.10)) {
      baseFreq = 0.14;
      tag = '后门强听+阻断过牌加注';
    }
  } else if (boardInfo.nutFlushBlocker && !boardInfo.blocksMissedFlushDraw && betRatio <= 0.80) {
    // Polarized river nut-blocker check-raise bluff (~14%–22%)
    baseFreq = 0.16 + Math.max(0, blocker.score - 0.15) * 0.35;
    tag = '河牌坚果阻断极化反加诈唬';
  }

  if (baseFreq <= 0) return { shouldRaiseBluff: false, freq: 0, reason: '' };

  let freq = baseFreq * (mw.semiBluffRaiseScale || 1.0);
  if (isLowBoardXr && story.villainBigPreflop) freq += 0.03;
  freq += ex.nitScore * 0.08;
  freq -= ex.stationScore * 0.22;
  freq = Math.max(0, Math.min(0.55, Number(freq.toFixed(3))));

  return {
    shouldRaiseBluff: freq > 0.02 && Math.random() < freq,
    freq,
    blockerScore: blocker.score,
    isLowBoardXr,
    isFullBoardSmallCbetXr: isSmallFlopCbet && !isIP,
    reason: `${tag}（混合频率 ${Math.round(freq * 100)}%）`
  };
}

module.exports = {
  theoreticalBluffShare,
  scoreBluffCandidate,
  evaluateLeadBluff,
  evaluateCheckRaiseBluff
};

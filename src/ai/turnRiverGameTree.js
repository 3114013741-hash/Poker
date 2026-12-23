'use strict';

/**
 * Lightweight Analytical Turn & River Game-Tree Engine (V3.0, < 0.25 ms, zero heavy tables)
 *
 * Bridges the gap between heuristic Turn/River play and Solver equilibrium without bloating RAM:
 *   1. 6-Class Runout Shift Matrix (brick / flush_complete / straight_complete / board_pair / overcard / scare_ak)
 *      -> dynamically updates rangeAdvShift & nutAdvShift based on who owns the new runout
 *   2. Exact Geometric Bet Sizing Planner:
 *      g = ((2 * SPR + 1)^(1/n) - 1) / 2  for n in {1, 2} remaining streets
 *      -> snaps cleanly to 75% / 100% / 125% / 150% polarized hammers while honoring the 500BB 1-pair moat
 *   3. Analytical Polarized Equilibrium:
 *      -> River bluff-to-value alpha = B / (B + P), bluff share = B / (2B + P)
 *      -> Turn semi-bluff quota = 1.8x - 2.1x river bluff share
 *      -> Defense MDF + positive/negative blocker weighting
 *   4. River Thin Value Engine:
 *      -> Extracts 33% - 55% thin value when opponent is capped and river is non-scary
 */

function classifyRunoutShift({ community = [], boardInfo = null, isPFA = false, story = null, phase = 'turn' }) {
  const comm = Array.isArray(community) ? community : [];
  if (comm.length < 4 || !boardInfo) {
    return {
      runoutClass: 'brick',
      runoutClassCn: '普通砖头牌',
      rangeAdvShift: 0,
      nutAdvShift: 0,
      isScaryForOnePair: false,
      favorsHero: false,
      note: ''
    };
  }

  const prevCards = comm.slice(0, comm.length - 1);
  const newCard = comm[comm.length - 1];
  const newRank = Number(newCard && newCard.rank) || 2;
  const prevMaxRank = Math.max(...prevCards.map(c => Number(c && c.rank) || 2));

  let runoutClass = 'brick';
  let runoutClassCn = '砖头牌(Brick)';
  let rangeAdvShift = 0;
  let nutAdvShift = 0;
  let isScaryForOnePair = false;
  let note = '牌面结构未变，延续前街范围与位置优势';

  if (boardInfo.isFlushCompleting || boardInfo.fourFlush) {
    runoutClass = 'flush_complete';
    runoutClassCn = boardInfo.fourFlush ? '四同花极湿牌面' : '成花牌(Flush)';
    isScaryForOnePair = true;
    // Flush completing equalizes/shifts nut advantage toward caller/defender unless Hero holds nut flush/blocker
    rangeAdvShift = isPFA ? -0.04 : 0.04;
    nutAdvShift = boardInfo.nutFlushBlocker || boardInfo.effectiveMadeCat >= 5 ? 0.08 : -0.05;
    note = '同花听牌成牌，单对价值缩水，坚果同花与阻断牌主导极化博弈';
  } else if (boardInfo.isStraightCompleting || boardInfo.fourStraight) {
    runoutClass = 'straight_complete';
    runoutClassCn = boardInfo.fourStraight ? '四连张成顺面' : '成顺牌(Straight)';
    isScaryForOnePair = true;
    rangeAdvShift = isPFA ? -0.045 : 0.045;
    nutAdvShift = boardInfo.effectiveMadeCat >= 4 ? 0.07 : (boardInfo.straightBlocker ? 0.04 : -0.04);
    note = '顺子连接补齐，防守方连张覆盖更厚，单对需谨慎控池';
  } else if (boardInfo.isBoardPairing) {
    runoutClass = 'board_pair';
    runoutClassCn = '公牌成对(Paired)';
    isScaryForOnePair = newRank <= 8 && isPFA;
    if (newRank >= 11) {
      rangeAdvShift = isPFA ? 0.06 : -0.05;
      nutAdvShift = isPFA ? 0.05 : -0.04;
      note = '高牌成对显著利好翻前进攻方，可积极极化施压';
    } else {
      rangeAdvShift = isPFA ? -0.04 : 0.05;
      nutAdvShift = isPFA ? -0.04 : 0.06;
      note = '中低公牌成对利好防守方三条/葫芦覆盖，进攻方需精选连枪';
    }
  } else if ((newRank === 14 || newRank === 13) && newRank > prevMaxRank) {
    runoutClass = 'scare_ak';
    runoutClassCn = newRank === 14 ? '吓人A高张(Scare A)' : '吓人K高张(Scare K)';
    isScaryForOnePair = !isPFA;
    rangeAdvShift = isPFA ? 0.085 : -0.07;
    nutAdvShift = isPFA ? 0.065 : -0.05;
    note = `掉落吓人 ${newRank === 14 ? 'A' : 'K'}，翻前进攻方范围与坚果优势大幅扩张，非常适合连枪施压`;
  } else if (newRank > prevMaxRank && newRank >= 10) {
    runoutClass = 'overcard';
    runoutClassCn = '高张过牌(Overcard)';
    isScaryForOnePair = !isPFA && newRank >= 12;
    rangeAdvShift = isPFA ? 0.055 : -0.04;
    nutAdvShift = isPFA ? 0.04 : -0.03;
    note = '掉落高张高牌，范围优势向翻前加注方倾斜';
  } else {
    // Brick
    runoutClass = 'brick';
    runoutClassCn = '砖头牌(Brick)';
    const heroAggro = !!(story && story.coherentBarrelBoost >= 0.10);
    rangeAdvShift = heroAggro ? 0.03 : 0;
    nutAdvShift = heroAggro ? 0.025 : 0;
    note = '掉落无关砖头牌，前街已建立的强范围/封顶格局保持不变';
  }

  return {
    runoutClass,
    runoutClassCn,
    rangeAdvShift: Number(rangeAdvShift.toFixed(3)),
    nutAdvShift: Number(nutAdvShift.toFixed(3)),
    isScaryForOnePair,
    favorsHero: rangeAdvShift > 0.02 || nutAdvShift > 0.02,
    note
  };
}

/**
 * Exact Geometric Bet Sizing Planner:
 *   g = ((2 * SPR + 1)^(1/n) - 1) / 2  for n remaining streets (Turn=2, River=1)
 * Snaps cleanly into polarized cash-game sizes (50% / 75% / 100% / 125% / 150%)
 * while strictly protecting the 500BB 1-pair moat.
 */
function planGeometricSizing(spr, phase = 'turn', { isPolarized = false, isDeep = false, isOnePair = false, isMultiway = false } = {}) {
  const n = phase === 'flop' ? 3 : (phase === 'turn' ? 2 : 1);
  const s = Math.max(0.1, Number(spr) || 4);
  const rawG = (Math.pow(1 + 2 * s, 1 / n) - 1) / 2;

  // Deep-stack 1-pair moat: never overbet 1-pair at high SPR!
  if (isDeep && isOnePair) {
    const capped = Math.max(0.35, Math.min(0.55, rawG));
    return { rawG: Number(rawG.toFixed(2)), mult: Number(capped.toFixed(2)), isOverbet: false, label: `${Math.round(capped * 100)}%控池尺码` };
  }

  if (s <= 1.15 && n === 1) {
    return { rawG: Number(s.toFixed(2)), mult: Number(s.toFixed(2)), isOverbet: s >= 1.0, label: '几何全下' };
  }

  let mult = rawG;
  if (isMultiway) {
    mult = Math.max(0.45, Math.min(0.80, rawG * 0.85));
  } else if (isPolarized) {
    // Snap cleanly to high-EV Solver geometric buckets (75% / 100% / 125% / 150%)
    if (rawG >= 1.38) mult = 1.50;
    else if (rawG >= 1.12) mult = 1.25;
    else if (rawG >= 0.88) mult = 1.00;
    else if (rawG >= 0.62) mult = 0.75;
    else mult = Math.max(0.45, Number(rawG.toFixed(2)));
  } else {
    mult = Math.max(0.40, Math.min(1.00, rawG));
  }

  mult = Number(Math.max(0.33, Math.min(1.50, mult)).toFixed(2));
  const isOverbet = mult >= 1.05;
  const label = isOverbet
    ? `几何超池 ${Math.round(mult * 100)}% 池`
    : `几何尺码 ${Math.round(mult * 100)}% 池`;
  return { rawG: Number(rawG.toFixed(2)), mult, isOverbet, label };
}

/**
 * Analytical Polarized Equilibrium Bluff Ratio:
 *   River bluff-to-value ratio alpha = B / (B + P) = b / (1 + b)
 *   River bluff share of betting range = b / (1 + 2b)
 *   Turn semi-bluff share = ~1.85x river bluff share (capped cleanly at 0.56)
 */
function computeAnalyticalBluffQuota(betFrac, phase = 'river') {
  const b = Math.max(0.20, Math.min(2.5, Number(betFrac) || 0.75));
  const alphaBluffToValue = b / (1 + b);
  const riverBluffShare = b / (1 + 2 * b);
  const turnSemiBluffShare = Math.min(0.56, riverBluffShare * 1.85);
  return {
    alphaBluffToValue: Number(alphaBluffToValue.toFixed(4)),
    riverBluffShare: Number(riverBluffShare.toFixed(4)),
    turnSemiBluffShare: Number(turnSemiBluffShare.toFixed(4)),
    targetShare: phase === 'river' ? Number(riverBluffShare.toFixed(4)) : Number(turnSemiBluffShare.toFixed(4))
  };
}

/**
 * River Thin Value Engine:
 * Actively bets 33%–55% pot when opponent's range is capped (or calling station) and Hero holds
 * a clear thin-value hand (strong top pair / good second pair / overpair) on a safe runout!
 */
function evaluateRiverThinValue({
  boardInfo,
  story = null,
  multiwayInfo = null,
  exploitProfile = null,
  realizedEq = 0.5,
  runoutShift = null,
  isDeep = false,
  isIP = true
}) {
  if (!boardInfo || boardInfo.fourFlush || boardInfo.fourStraight) {
    return { shouldBet: false, sizingMult: 0, prob: 0, reason: '' };
  }
  const rs = runoutShift || { isScaryForOnePair: false, runoutClass: 'brick' };
  const mw = multiwayInfo || { isMultiway: false, isSandwiched: false };
  const ex = exploitProfile || { stationScore: 0, nitScore: 0, maniacScore: 0 };
  const villainCapped = !!(story && (story.villainCapped || story.isProbeSpot || story.isDelayedCbetSpot || story.isLimpedPotLeadSpot));

  // Eligible tiers: TOP_PAIR_GOOD (not handled by monster branch) or strong MEDIUM_SDV
  const isTopPair = boardInfo.handTier === 'TOP_PAIR_GOOD';
  const isMedPair = boardInfo.handTier === 'MEDIUM_SDV' && boardInfo.effectiveMadeCat === 1 && !boardInfo.playsBoard;
  if (!isTopPair && !isMedPair) return { shouldBet: false, sizingMult: 0, prob: 0, reason: '' };
  if (mw.isMultiway && !isTopPair && ex.stationScore < 0.30) {
    return { shouldBet: false, sizingMult: 0, prob: 0, reason: '' };
  }

  // Equity threshold drops cleanly when villain is capped or a calling station
  const scareAdd = rs.isScaryForOnePair ? 0.07 : 0;
  const cappedDisc = villainCapped ? 0.055 : 0;
  const stationDisc = ex.stationScore * 0.06;
  const reqEq = (isTopPair ? 0.56 : 0.59) + scareAdd + (mw.isMultiway ? 0.05 : 0) - cappedDisc - stationDisc;

  if (realizedEq < reqEq) return { shouldBet: false, sizingMult: 0, prob: 0, reason: '' };

  let prob = isTopPair ? 0.78 : (villainCapped ? 0.66 : 0.48);
  if (ex.stationScore >= 0.30) prob += 0.14;
  if (ex.maniacScore >= 0.38) prob -= 0.18; // Prefer bluff-catching vs maniacs over thin-betting into XR
  if (rs.isScaryForOnePair) prob -= 0.22;
  if (mw.isMultiway) prob *= 0.70;
  if (!isIP && isDeep && isMedPair) prob *= 0.78;
  prob = Math.max(0.15, Math.min(0.88, Number(prob.toFixed(2))));

  const sizingMult = isTopPair
    ? (realizedEq >= 0.70 && !isDeep ? 0.55 : 0.45)
    : (villainCapped && realizedEq >= 0.64 ? 0.42 : 0.33);

  return {
    shouldBet: Math.random() < prob,
    sizingMult,
    prob,
    isCappedTarget: villainCapped,
    reason: villainCapped
      ? `河牌薄价值榨取（对手范围已封顶，下注 ${Math.round(sizingMult * 100)}% 池榨取中弱对子跟注）`
      : `河牌稳健薄价值（胜率 ${Math.round(realizedEq * 100)}%，下注 ${Math.round(sizingMult * 100)}% 池）`
  };
}

/**
 * Positive / Negative Blocker-Weighted Defense Adjustment on Turn & River.
 * Rewards calling with cards that block villain's completed value AND unblock missed draws;
 * penalizes anti-blockers that block villain's folding/bluffing draws on brick runouts.
 */
function evaluateBlockerWeightedDefense({ boardInfo, phase = 'river', runoutShift = null }) {
  if (!boardInfo || (phase !== 'turn' && phase !== 'river')) {
    return { adj: 0, note: '' };
  }
  const rs = runoutShift || { runoutClass: 'brick' };
  let adj = 0;
  const notes = [];

  if (rs.runoutClass === 'flush_complete') {
    if (boardInfo.nutFlushBlocker) { adj += 0.04; notes.push('阻断坚果同花(+抓鸡权重)'); }
    else if (boardInfo.secondNutFlushBlocker) { adj += 0.02; notes.push('阻断次坚果同花'); }
  } else if (rs.runoutClass === 'straight_complete') {
    if (boardInfo.straightBlocker) { adj += 0.035; notes.push('阻断成顺价值组合'); }
  } else if (rs.runoutClass === 'board_pair') {
    if (boardInfo.tripsBlocker) { adj += 0.03; notes.push('阻断三条/葫芦'); }
  } else if (phase === 'river' && rs.runoutClass === 'brick') {
    if (boardInfo.unblocksMissedDraws) { adj += 0.03; notes.push('砖头河牌不阻断落空听牌(+抓鸡)'); }
    else if (boardInfo.blocksMissedFlushDraw) { adj -= 0.04; notes.push('砖头河牌反阻断对手诈唬(-偏弃牌)'); }
  }

  return {
    adj: Number(Math.max(-0.06, Math.min(0.06, adj)).toFixed(3)),
    note: notes.join(' · ')
  };
}

module.exports = {
  classifyRunoutShift,
  planGeometricSizing,
  computeAnalyticalBluffQuota,
  evaluateRiverThinValue,
  evaluateBlockerWeightedDefense
};

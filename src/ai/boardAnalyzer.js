'use strict';

const { cardObjToInt, evalInts, scoreCategory, STRAIGHT_HIGH } = require('./fastEval');

/**
 * Authoritative Unified Board Texture, Runout, Hand-Tier & Blocker/Unblocker Analyzer.
 * Replaces inconsistent V4 / V7.2 / V19 duplicated analyzers.
 *
 * Key fixes vs legacy:
 * - Correctly identifies nut flush blocker when Ace of flush suit is ALREADY on board (K becomes nut blocker)
 * - Explicitly guards !hasFlush so made flushes are not misclassified as flush bluff blockers
 * - Detects missed straight draws as well as missed flush draws for river bluff-catching/bluffing
 * - Classifies hero's hand into 6 clean strategic buckets:
 *     NUTS_STRONG | TOP_PAIR_GOOD | MEDIUM_SDV | STRONG_DRAW | BLOCKER_BLUFF | AIR
 */

const _evalBuf = new Uint8Array(7);

function analyzeBoardAndHand(holeCards, community) {
  const holeInts = [];
  if (Array.isArray(holeCards)) {
    for (let i = 0; i < holeCards.length; i++) {
      const id = cardObjToInt(holeCards[i]);
      if (id >= 0) holeInts.push(id);
    }
  }
  const boardInts = [];
  if (Array.isArray(community)) {
    for (let i = 0; i < community.length; i++) {
      const id = cardObjToInt(community[i]);
      if (id >= 0) boardInts.push(id);
    }
  }

  const bLen = boardInts.length;
  if (bLen < 3) {
    return {
      bLen,
      wetness: 0.3,
      wetScore: 0,
      isMonotone: false,
      isTwoTone: false,
      isRainbow: true,
      flushPresent: false,
      fourFlush: false,
      pairedBoard: false,
      tripsBoard: false,
      straightBoard: false,
      fourStraight: false,
      runoutType: 'preflop',
      runoutLabel: '',
      nutFlushBlocker: false,
      secondNutFlushBlocker: false,
      straightBlocker: false,
      tripsBlocker: false,
      blocksMissedFlushDraw: false,
      unblocksMissedDraws: false,
      bluffScore: 0,
      bluffCatchScore: 0,
      madeCat: 0,
      effectiveMadeCat: 0,
      handTier: 'AIR',
      hasFlushDraw: false,
      hasNutFlushDraw: false,
      hasOESD: false,
      hasGutshot: false,
      hasBackdoorFlush: false,
      isOverpair: false,
      isTopPair: false,
      topPairGoodKicker: false,
      isWeakPair: false,
      isSet: false,
      isTwoPair: false,
      isNutOrNearNut: false,
      playsBoard: false,
      handLabel: '高牌',
      textureTag: '翻前阶段',
      blockerNote: ''
    };
  }

  // Board suits & ranks
  const bSuitCnt = [0, 0, 0, 0];
  const bSuitMask = [0, 0, 0, 0];
  const bRankCnt = new Uint8Array(15);
  let bRankMask = 0;
  let highBoardRank = 2;
  let secondBoardRank = 2;

  const sortedBoardRanks = [];
  for (let i = 0; i < bLen; i++) {
    const c = boardInts[i];
    const r = (c >> 2) + 2;
    const s = c & 3;
    bSuitCnt[s]++;
    bSuitMask[s] |= (1 << (r - 2));
    bRankCnt[r]++;
    bRankMask |= (1 << (r - 2));
    sortedBoardRanks.push(r);
  }
  sortedBoardRanks.sort((a, b) => b - a);
  highBoardRank = sortedBoardRanks[0];
  secondBoardRank = sortedBoardRanks[1] || 2;

  let maxSuitCnt = 0;
  let flushSuit = -1;
  let distinctSuits = 0;
  for (let s = 0; s < 4; s++) {
    if (bSuitCnt[s] > 0) distinctSuits++;
    if (bSuitCnt[s] > maxSuitCnt) {
      maxSuitCnt = bSuitCnt[s];
      flushSuit = s;
    }
  }
  const isMonotone = maxSuitCnt >= 3 && bLen === 3;
  const isTwoTone = maxSuitCnt === 2 && bLen === 3;
  const isRainbow = distinctSuits >= 3 && maxSuitCnt === 1;
  const flushPresent = maxSuitCnt >= 3;
  const fourFlush = maxSuitCnt >= 4;

  // Board pairs / trips
  let pairedRank = 0;
  let pairCountOnBoard = 0;
  let tripsBoard = false;
  for (let r = 14; r >= 2; r--) {
    if (bRankCnt[r] >= 3) { tripsBoard = true; if (r > pairedRank) pairedRank = r; }
    if (bRankCnt[r] >= 2) { pairCountOnBoard++; if (r > pairedRank) pairedRank = r; }
  }
  const pairedBoard = pairedRank > 0;

  // Straight connectivity on board (5-rank sliding window, wheel-aware)
  const augMask = bRankMask | ((bRankMask & (1 << 12)) ? 1 : 0); // bit 0..13 where bit 0=A-low if we shift? Better: explicit loop
  let maxInWindow = 0;
  let straightWindowHigh = 0;
  for (let hi = 5; hi <= 14; hi++) {
    let cnt = 0;
    for (let r = hi - 4; r <= hi; r++) {
      const rr = r === 1 ? 14 : r;
      if (bRankCnt[rr] > 0) cnt++;
    }
    if (cnt > maxInWindow) {
      maxInWindow = cnt;
      straightWindowHigh = hi;
    }
  }
  const straightBoard = maxInWindow >= 3;
  const fourStraight = maxInWindow >= 4;

  // Missed flop flush draw on turn/river
  let missedFlushSuit = -1;
  if (bLen >= 4) {
    const flopS = [0, 0, 0, 0];
    for (let i = 0; i < 3; i++) flopS[boardInts[i] & 3]++;
    for (let s = 0; s < 4; s++) {
      if (flopS[s] === 2 && bSuitCnt[s] === 2) { missedFlushSuit = s; break; }
    }
  }

  // Runout classification (Turn / River)
  let runoutType = 'flop';
  let runoutLabel = '';
  let isFlushCompleting = false;
  let isBoardPairing = false;
  let isOvercardScare = false;
  let isStraightCompleting = false;
  if (bLen >= 4) {
    const lastC = boardInts[bLen - 1];
    const lastR = (lastC >> 2) + 2;
    const lastS = lastC & 3;
    const prevSuitCnt = bSuitCnt[lastS] - 1;
    const prevRankCnt = bRankCnt[lastR] - 1;
    let prevMaxR = 2;
    for (let i = 0; i < bLen - 1; i++) {
      const r = (boardInts[i] >> 2) + 2;
      if (r > prevMaxR) prevMaxR = r;
    }
    isFlushCompleting = prevSuitCnt >= 2;
    isBoardPairing = prevRankCnt >= 1;
    isOvercardScare = lastR >= 12 && lastR > prevMaxR;

    // Check if new card created/completed a 4-to-a-straight window
    let maxWinWithNew = 0;
    for (let hi = 5; hi <= 14; hi++) {
      let cnt = 0;
      let includesNew = false;
      for (let r = hi - 4; r <= hi; r++) {
        const rr = r === 1 ? 14 : r;
        if (bRankCnt[rr] > 0) {
          cnt++;
          if (rr === lastR) includesNew = true;
        }
      }
      if (includesNew && cnt > maxWinWithNew) maxWinWithNew = cnt;
    }
    isStraightCompleting = maxWinWithNew >= 4;

    const streetName = bLen === 4 ? '转牌' : '河牌';
    if (isFlushCompleting) {
      runoutType = 'flush_complete';
      runoutLabel = prevSuitCnt >= 3 ? `${streetName}[四同花惊悚牌]` : `${streetName}[成花牌]`;
    } else if (isBoardPairing) {
      runoutType = 'board_pair';
      runoutLabel = `${streetName}[公对牌]`;
    } else if (isOvercardScare) {
      runoutType = 'overcard';
      runoutLabel = `${streetName}[惊悚高张]`;
    } else if (isStraightCompleting) {
      runoutType = 'straight_complete';
      runoutLabel = `${streetName}[成顺湿润牌]`;
    } else {
      runoutType = 'brick';
      runoutLabel = `${streetName}[砖头牌]`;
    }
  }

  // Wetness score (0..6 integer and 0.1..0.95 normalized)
  const wetScore = (flushPresent ? 2 : (isTwoTone ? 1 : 0)) + (straightBoard ? 2 : 0) + (fourFlush || fourStraight ? 2 : 0);
  let wetness = 0.20 + (flushPresent ? 0.35 : (isTwoTone ? 0.15 : 0)) + (fourStraight ? 0.25 : (straightBoard ? 0.15 : 0)) - (pairedBoard ? 0.08 : 0);
  wetness = Math.max(0.10, Math.min(0.95, Number(wetness.toFixed(2))));

  const textureTag = flushPresent ? '同花面' : (pairedBoard ? '公对牌面' : (straightBoard ? '湿润连接面' : (isTwoTone ? '双花中等面' : '干燥彩虹面')));

  // Hero hand evaluation
  let madeCat = 0;
  let evScore = 0;
  let playsBoard = false;
  if (holeInts.length >= 2) {
    _evalBuf[0] = holeInts[0];
    _evalBuf[1] = holeInts[1];
    for (let i = 0; i < bLen; i++) _evalBuf[2 + i] = boardInts[i];
    evScore = evalInts(_evalBuf, 2 + bLen);
    madeCat = scoreCategory(evScore);
    if (bLen === 5) {
      for (let i = 0; i < 5; i++) _evalBuf[i] = boardInts[i];
      const bScore = evalInts(_evalBuf, 5);
      if (bScore === evScore) playsBoard = true;
    }
  }

  const h0 = holeInts[0] !== undefined ? holeInts[0] : -1;
  const h1 = holeInts[1] !== undefined ? holeInts[1] : -1;
  const r0 = h0 >= 0 ? (h0 >> 2) + 2 : 0;
  const r1 = h1 >= 0 ? (h1 >> 2) + 2 : 0;
  const s0 = h0 >= 0 ? (h0 & 3) : -1;
  const s1 = h1 >= 0 ? (h1 & 3) : -1;
  const holeHi = Math.max(r0, r1);
  const holeLo = Math.min(r0, r1);
  const isPocketPair = r0 > 0 && r0 === r1;
  const heroPairedBoard = (r0 > 0 && bRankCnt[r0] > 0) || (r1 > 0 && bRankCnt[r1] > 0);

  const isBoardPairOnly = madeCat === 1 && !isPocketPair && !heroPairedBoard && pairCountOnBoard >= 1;
  const isBoardTwoPairOnly = madeCat === 2 && !isPocketPair && !heroPairedBoard && pairCountOnBoard >= 2;
  const effectiveMadeCat = (playsBoard || isBoardPairOnly || isBoardTwoPairOnly) ? 0 : madeCat;

  // Draws (Flop / Turn only)
  const allSuitCnt = [bSuitCnt[0], bSuitCnt[1], bSuitCnt[2], bSuitCnt[3]];
  if (s0 >= 0) allSuitCnt[s0]++;
  if (s1 >= 0) allSuitCnt[s1]++;

  let hasFlushDraw = false;
  let hasNutFlushDraw = false;
  let hasBackdoorFlush = false;
  if (bLen < 5 && madeCat < 5) {
    for (let s = 0; s < 4; s++) {
      if (allSuitCnt[s] === 4 && (s0 === s || s1 === s)) {
        hasFlushDraw = true;
        // True nut flush draw: highest card of suit not on board
        let nutR = 14;
        while (nutR >= 2 && (bSuitMask[s] & (1 << (nutR - 2)))) nutR--;
        if ((s0 === s && r0 === nutR) || (s1 === s && r1 === nutR)) hasNutFlushDraw = true;
      } else if (bLen === 3 && allSuitCnt[s] === 3 && s0 === s && s1 === s) {
        hasBackdoorFlush = true;
      }
    }
  }

  let hasOESD = false;
  let hasGutshot = false;
  if (bLen < 5 && madeCat < 4 && h0 >= 0 && h1 >= 0) {
    const allMask = bRankMask | (1 << (r0 - 2)) | (1 << (r1 - 2));
    // Count how many missing ranks complete a straight
    let straightOuts = 0;
    for (let cand = 0; cand < 13; cand++) {
      const bit = 1 << cand;
      if (allMask & bit) continue;
      if (STRAIGHT_HIGH[allMask | bit] > 0 && STRAIGHT_HIGH[bRankMask | bit] === 0) {
        straightOuts++;
      }
    }
    if (straightOuts >= 2) hasOESD = true;
    else if (straightOuts === 1) hasGutshot = true;
  }

  // Pair / Made-hand granularity
  let isOverpair = false;
  let isTopPair = false;
  let topPairGoodKicker = false;
  let isWeakPair = false;
  let isSet = false;
  let isTwoPair = false;
  let isNutFlush = false;
  let isSecondNutFlush = false;

  if (madeCat === 5 && flushSuit >= 0) {
    let heroTopF = 0;
    if (s0 === flushSuit && r0 > heroTopF) heroTopF = r0;
    if (s1 === flushSuit && r1 > heroTopF) heroTopF = r1;
    if (heroTopF > 0) {
      let higherMissing = 0;
      for (let r = 14; r > heroTopF; r--) {
        if (!(bSuitMask[flushSuit] & (1 << (r - 2)))) higherMissing++;
      }
      if (higherMissing === 0) isNutFlush = true;
      else if (higherMissing === 1) isSecondNutFlush = true;
    }
  }
  if (madeCat === 3 && isPocketPair && bRankCnt[r0] >= 1) isSet = true;
  if (madeCat === 2 && !isBoardTwoPairOnly) {
    // True two pair (not board pair + pocket pair below top card? Still two pair, flag board-paired caveat)
    isTwoPair = (bRankCnt[r0] > 0 && bRankCnt[r1] > 0) || (isPocketPair && r0 > highBoardRank && pairedBoard);
  }

  if (madeCat === 1 && !isBoardPairOnly) {
    if (isPocketPair) {
      if (r0 > highBoardRank) isOverpair = true;
      else if (r0 < secondBoardRank) isWeakPair = true;
    } else if (r0 === highBoardRank || r1 === highBoardRank) {
      isTopPair = true;
      const kicker = r0 === highBoardRank ? r1 : r0;
      topPairGoodKicker = kicker >= 10 || (highBoardRank === 14 && kicker >= 9);
    } else {
      isWeakPair = true;
    }
  }

  const isNutOrNearNut = !playsBoard && (
    madeCat >= 6 ||
    (madeCat === 5 && (isNutFlush || isSecondNutFlush) && !pairedBoard) ||
    (madeCat === 4 && !fourFlush && !pairedBoard) ||
    (isSet && !fourFlush)
  );

  // Accurate Blocker / Unblocker analysis
  const hasFlush = madeCat === 5;
  let nutFlushBlocker = false;
  let secondNutFlushBlocker = false;
  if (flushPresent && !hasFlush && flushSuit >= 0) {
    let nutR = 14;
    while (nutR >= 2 && (bSuitMask[flushSuit] & (1 << (nutR - 2)))) nutR--;
    let secR = nutR - 1;
    while (secR >= 2 && (bSuitMask[flushSuit] & (1 << (secR - 2)))) secR--;
    if ((s0 === flushSuit && r0 === nutR) || (s1 === flushSuit && r1 === nutR)) nutFlushBlocker = true;
    else if ((s0 === flushSuit && r0 === secR) || (s1 === flushSuit && r1 === secR)) secondNutFlushBlocker = true;
  }

  const straightBlocker = straightBoard && madeCat < 4 && (
    (r0 > 0 && r0 <= straightWindowHigh && r0 >= straightWindowHigh - 4 && bRankCnt[r0] === 0) ||
    (r1 > 0 && r1 <= straightWindowHigh && r1 >= straightWindowHigh - 4 && bRankCnt[r1] === 0)
  );
  const tripsBlocker = pairedBoard && madeCat < 3 && (r0 === pairedRank || r1 === pairedRank);
  const blocksMissedFlushDraw = missedFlushSuit >= 0 && (s0 === missedFlushSuit || s1 === missedFlushSuit);
  const unblocksMissedDraws = missedFlushSuit >= 0 && !blocksMissedFlushDraw;
  const topCardBlocker = r0 === highBoardRank || r1 === highBoardRank;

  let bluffScore = 0;
  if (nutFlushBlocker) bluffScore += 0.25;
  else if (secondNutFlushBlocker) bluffScore += 0.12;
  if (straightBlocker && (fourStraight || runoutType === 'straight_complete')) bluffScore += 0.16;
  if (tripsBlocker && pairedBoard) bluffScore += 0.14;
  if (topCardBlocker && effectiveMadeCat === 0) bluffScore += 0.06;
  if (blocksMissedFlushDraw) bluffScore -= 0.18;

  let bluffCatchScore = 0;
  if (unblocksMissedDraws) bluffCatchScore += 0.08;
  if (blocksMissedFlushDraw) bluffCatchScore -= 0.09;
  if (nutFlushBlocker && flushPresent) bluffCatchScore += 0.06;
  if (tripsBlocker && pairedBoard) bluffCatchScore += 0.05;

  // Classify into 6 clean strategic Hand Tiers
  let handTier = 'AIR';
  if (
    isNutOrNearNut ||
    effectiveMadeCat >= 3 ||
    isTwoPair ||
    (isOverpair && holeHi >= 12 && !fourFlush && !fourStraight)
  ) {
    handTier = 'NUTS_STRONG';
  } else if (
    isOverpair ||
    (isTopPair && topPairGoodKicker) ||
    (effectiveMadeCat === 2 && !isBoardTwoPairOnly)
  ) {
    handTier = 'TOP_PAIR_GOOD';
  } else if (
    hasFlushDraw ||
    hasOESD ||
    (hasGutshot && hasBackdoorFlush && holeHi >= 11)
  ) {
    handTier = 'STRONG_DRAW';
  } else if (effectiveMadeCat === 1) {
    handTier = 'MEDIUM_SDV';
  } else if (
    bluffScore >= 0.08 ||
    hasGutshot ||
    (hasBackdoorFlush && holeHi >= 12) ||
    (holeHi === 14 && bLen === 3)
  ) {
    handTier = 'BLOCKER_BLUFF';
  } else {
    handTier = 'AIR';
  }

  let handLabel = '高牌';
  if (playsBoard) handLabel = '公牌面(无加强)';
  else if (madeCat >= 6) handLabel = ['高牌', '一对', '两对', '三条', '顺子', '同花', '葫芦', '四条', '同花顺', '皇家同花顺'][madeCat];
  else if (madeCat === 5) handLabel = isNutFlush ? '坚果同花' : (isSecondNutFlush ? '次坚果同花' : '同花');
  else if (madeCat === 4) handLabel = '顺子';
  else if (madeCat === 3) handLabel = isSet ? '暗三' : '明三条';
  else if (madeCat === 2) handLabel = isBoardTwoPairOnly ? '公两对(仅高牌)' : '两对';
  else if (madeCat === 1) {
    if (isBoardPairOnly) handLabel = '公对(仅高牌)';
    else if (isOverpair) handLabel = '超对';
    else if (isTopPair) handLabel = topPairGoodKicker ? '顶对强踢脚' : '顶对';
    else handLabel = isWeakPair ? '弱对' : '中对';
  } else if (hasFlushDraw && hasOESD) handLabel = '同花+两头顺组合听';
  else if (hasFlushDraw) handLabel = hasNutFlushDraw ? '坚果同花听牌' : '同花听牌';
  else if (hasOESD) handLabel = '两头顺听牌';
  else if (hasGutshot) handLabel = '卡顺听牌';

  const notes = [];
  if (nutFlushBlocker) notes.push('坚果同花阻断');
  else if (secondNutFlushBlocker) notes.push('次坚果花阻断');
  if (straightBlocker) notes.push('顺子阻断');
  if (tripsBlocker) notes.push('三条/葫芦阻断');
  if (unblocksMissedDraws) notes.push('反阻断错失听牌');

  return {
    bLen,
    wetness,
    wetScore,
    isMonotone,
    isTwoTone,
    isRainbow,
    flushPresent,
    fourFlush,
    pairedBoard,
    tripsBoard,
    straightBoard,
    fourStraight,
    highBoardRank,
    secondBoardRank,
    runoutType,
    runoutLabel,
    isFlushCompleting,
    isBoardPairing,
    isOvercardScare,
    isStraightCompleting,
    nutFlushBlocker,
    secondNutFlushBlocker,
    straightBlocker,
    tripsBlocker,
    blocksMissedFlushDraw,
    unblocksMissedDraws,
    bluffScore,
    bluffCatchScore,
    madeCat,
    effectiveMadeCat,
    handTier,
    hasFlushDraw,
    hasNutFlushDraw,
    hasOESD,
    hasGutshot,
    hasBackdoorFlush,
    isOverpair,
    isTopPair,
    topPairGoodKicker,
    isWeakPair,
    isSet,
    isTwoPair,
    isNutFlush,
    isSecondNutFlush,
    isNutOrNearNut,
    playsBoard,
    handLabel,
    textureTag,
    blockerNote: notes.join(' · ')
  };
}

module.exports = {
  analyzeBoardAndHand
};

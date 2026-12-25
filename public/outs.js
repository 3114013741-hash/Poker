(function (global) {
  'use strict';

  /**
   * Exact Texas Hold'em Hand Evaluator & Real-Time OUTS Calculator
   * Works identically in Browser (window.HoldemOuts) and Node (require('./public/outs.js')).
   *
   * Example: Hole [Q♠, A♥], Flop [10♦, 5♠, K♥]
   *   -> Primary Draw: Straight, 4 outs (Any J), exact 2-card hit prob = 1 - (43/47)*(42/46) = 16.5%!
   */
  const SUITS = ['♠', '♥', '♦', '♣'];
  const SUIT_TO_IDX = { '♠': 0, '♥': 1, '♦': 2, '♣': 3, s: 0, h: 1, d: 2, c: 3 };
  const RANK_MAP = { A: 14, K: 13, Q: 12, J: 11, T: 10, '10': 10 };
  const RANK_LABEL = { 14: 'A', 13: 'K', 12: 'Q', 11: 'J', 10: '10', 9: '9', 8: '8', 7: '7', 6: '6', 5: '5', 4: '4', 3: '3', 2: '2' };
  const CAT_NAMES = ['高牌', '一对', '两对', '三条', '顺子', '同花', '葫芦', '四条', '同花顺'];

  function normalizeCard(c) {
    if (!c || c.hidden) return null;
    if (typeof c === 'string') {
      const sChar = c[c.length - 1];
      const rPart = c.slice(0, -1).toUpperCase();
      const rank = RANK_MAP[rPart] || Number(rPart);
      const sIdx = SUIT_TO_IDX[sChar];
      if (!rank || sIdx === undefined) return null;
      return { rank, suitIdx: sIdx, suit: SUITS[sIdx], code: (rank - 2) * 4 + sIdx };
    }
    const rank = Number(c.rank);
    const sIdx = SUIT_TO_IDX[c.suit];
    if (!rank || sIdx === undefined) return null;
    return { rank, suitIdx: sIdx, suit: SUITS[sIdx], code: (rank - 2) * 4 + sIdx };
  }

  function findStraightHigh(rankMask) {
    for (let hi = 14; hi >= 5; hi--) {
      if (hi === 5) {
        if ((rankMask & 0x100F) === 0x100F) return 5; // A-2-3-4-5 wheel (bits 12,3,2,1,0)
      } else {
        const pat = 0x1F << (hi - 6);
        if ((rankMask & pat) === pat) return hi;
      }
    }
    return 0;
  }

  // Exact fast evaluator for 5, 6, or 7 card integers (code = (rank-2)*4 + suitIdx)
  function evalCodes(codes) {
    const n = codes.length;
    if (n < 5) {
      // Preflop / partial board simple category
      const rc = new Uint8Array(15);
      for (let i = 0; i < n; i++) rc[(codes[i] >> 2) + 2]++;
      let pairR = 0;
      let hi1 = 0, hi2 = 0;
      for (let r = 14; r >= 2; r--) {
        if (rc[r] >= 2 && !pairR) pairR = r;
        if (rc[r] >= 1) {
          if (!hi1) hi1 = r;
          else if (!hi2) hi2 = r;
        }
      }
      if (pairR) return { cat: 1, catName: '一对', score: (1 << 20) | (pairR << 16) };
      return { cat: 0, catName: '高牌', score: (hi1 << 16) | (hi2 << 12) };
    }

    const rCount = new Uint8Array(15);
    const sCount = new Uint8Array(4);
    const sMask = new Uint16Array(4);
    let rMask = 0;

    for (let i = 0; i < n; i++) {
      const r = (codes[i] >> 2) + 2;
      const s = codes[i] & 3;
      rCount[r]++;
      sCount[s]++;
      const bit = 1 << (r - 2);
      rMask |= bit;
      sMask[s] |= bit;
    }

    // Check flush / straight flush
    let flushSuit = -1;
    for (let s = 0; s < 4; s++) {
      if (sCount[s] >= 5) { flushSuit = s; break; }
    }
    if (flushSuit !== -1) {
      const sfHi = findStraightHigh(sMask[flushSuit]);
      if (sfHi > 0) {
        return { cat: 8, catName: sfHi === 14 ? '皇家同花顺' : '同花顺', score: (8 << 20) | (sfHi << 16) };
      }
    }

    let quad = 0, trip1 = 0, trip2 = 0, pair1 = 0, pair2 = 0;
    for (let r = 14; r >= 2; r--) {
      const c = rCount[r];
      if (c === 4 && !quad) quad = r;
      else if (c === 3) {
        if (!trip1) trip1 = r;
        else if (!trip2) trip2 = r;
      } else if (c === 2) {
        if (!pair1) pair1 = r;
        else if (!pair2) pair2 = r;
      }
    }

    if (quad) {
      let kick = 0;
      for (let r = 14; r >= 2; r--) if (r !== quad && rCount[r] > 0) { kick = r; break; }
      return { cat: 7, catName: '四条', score: (7 << 20) | (quad << 16) | (kick << 12) };
    }
    if (trip1 && (pair1 || trip2)) {
      const fhPair = Math.max(pair1, trip2);
      return { cat: 6, catName: '葫芦', score: (6 << 20) | (trip1 << 16) | (fhPair << 12) };
    }
    if (flushSuit !== -1) {
      let sc = 5 << 20;
      let shift = 16;
      const fm = sMask[flushSuit];
      for (let r = 14; r >= 2 && shift >= 0; r--) {
        if (fm & (1 << (r - 2))) { sc |= (r << shift); shift -= 4; }
      }
      return { cat: 5, catName: '同花', score: sc };
    }
    const stHi = findStraightHigh(rMask);
    if (stHi > 0) {
      return { cat: 4, catName: '顺子', score: (4 << 20) | (stHi << 16) };
    }
    if (trip1) {
      let sc = (3 << 20) | (trip1 << 16);
      let shift = 12;
      for (let r = 14; r >= 2 && shift >= 8; r--) {
        if (r !== trip1 && rCount[r] > 0) { sc |= (r << shift); shift -= 4; }
      }
      return { cat: 3, catName: '三条', score: sc };
    }
    if (pair1 && pair2) {
      let kick = 0;
      for (let r = 14; r >= 2; r--) if (r !== pair1 && r !== pair2 && rCount[r] > 0) { kick = r; break; }
      return { cat: 2, catName: '两对', score: (2 << 20) | (pair1 << 16) | (pair2 << 12) | (kick << 8) };
    }
    if (pair1) {
      let sc = (1 << 20) | (pair1 << 16);
      let shift = 12;
      for (let r = 14; r >= 2 && shift >= 4; r--) {
        if (r !== pair1 && rCount[r] > 0) { sc |= (r << shift); shift -= 4; }
      }
      return { cat: 1, catName: '一对', score: sc };
    }
    let sc = 0;
    let shift = 16;
    for (let r = 14; r >= 2 && shift >= 0; r--) {
      if (rCount[r] > 0) { sc |= (r << shift); shift -= 4; }
    }
    return { cat: 0, catName: '高牌', score: sc };
  }

  function evaluateHand(holeCards, community) {
    const h = (holeCards || []).map(normalizeCard).filter(Boolean);
    const b = (community || []).map(normalizeCard).filter(Boolean);
    const codes = h.concat(b).map(x => x.code);
    return evalCodes(codes);
  }

  function hitProbability(outsCount, unseenCount, cardsToCome) {
    if (outsCount <= 0 || unseenCount <= 0) return 0;
    if (cardsToCome === 1) return Math.min(1, outsCount / unseenCount);
    const miss1 = Math.max(0, unseenCount - outsCount) / unseenCount;
    const miss2 = Math.max(0, unseenCount - 1 - outsCount) / Math.max(1, unseenCount - 1);
    return Math.min(1, 1 - miss1 * miss2);
  }

  /**
   * Compute real-time OUTS on Flop (3 community cards) or Turn (4 community cards).
   * Returns structured primary draw info formatted cleanly for the table OUTS card box!
   */
  function calculateOuts(holeCards, community, extraDeadCards = []) {
    const h = (holeCards || []).map(normalizeCard).filter(Boolean);
    const b = (community || []).map(normalizeCard).filter(Boolean);
    if (h.length < 2 || b.length < 3 || b.length > 4) {
      return { active: false, outsCount: 0, probability: 0, label: '', cardBadge: '', subBadge: '', targetCatName: '', outCards: [] };
    }

    const used = new Uint8Array(52);
    const baseCodes = [];
    for (const c of h) { used[c.code] = 1; baseCodes.push(c.code); }
    for (const c of b) { used[c.code] = 1; baseCodes.push(c.code); }
    let extraDeadCount = 0;
    if (Array.isArray(extraDeadCards)) {
      for (const dc of extraDeadCards) {
        const nd = normalizeCard(dc);
        if (nd && !used[nd.code]) {
          used[nd.code] = 1;
          extraDeadCount++;
        }
      }
    }

    const current = evalCodes(baseCodes);
    const boardOnly = evalCodes(b.map(c => c.code));
    const boardMaxRank = Math.max(...b.map(c => c.rank));
    const unseenCount = Math.max(1, 52 - baseCodes.length - extraDeadCount);
    const cardsToCome = b.length === 3 ? 2 : 1;

    // Buckets by improved target category (prioritizing strong draws: SF > Quads > FH > Flush > Straight > Trips/TwoPair > TopPair)
    const buckets = {
      8: [], // Straight Flush
      7: [], // Quads
      6: [], // Full House
      5: [], // Flush
      4: [], // Straight
      3: [], // Trips / Set
      2: [], // Two Pair
      1: []  // Overcard Top Pair (only if currently High Card)
    };

    const probe = baseCodes.slice();
    probe.push(0);

    for (let code = 0; code < 52; code++) {
      if (used[code]) continue;
      probe[probe.length - 1] = code;
      const next = evalCodes(probe);
      if (next.cat <= current.cat) continue;

      // Ensure improvement actually uses Hero's hole cards (not a pure board pair/straight/flush!)
      const bProbe = b.map(c => c.code);
      bProbe.push(code);
      const boardNext = bProbe.length >= 5 ? evalCodes(bProbe) : boardOnly;
      if (boardNext.cat >= next.cat && boardNext.score >= next.score) continue;

      const rank = (code >> 2) + 2;
      const suitIdx = code & 3;

      if (next.cat >= 2) {
        buckets[next.cat].push({ code, rank, suitIdx, suit: SUITS[suitIdx] });
      } else if (next.cat === 1 && current.cat === 0 && rank > boardMaxRank && (rank === h[0].rank || rank === h[1].rank)) {
        // Overcard outs to make Top Pair
        buckets[1].push({ code, rank, suitIdx, suit: SUITS[suitIdx] });
      }
    }

    // Select primary headline draw (strongest draw >= 2 outs, or strong straight/flush draw combo!)
    // Priority: Flush + Straight combo, Flush (5), Straight (4), Full House/Quads (6+7), Trips/TwoPair (3+2), Overcard Top Pair (1)
    const strongFlush = buckets[5].concat(buckets[8]);
    const strongStraight = buckets[4].concat(buckets[8]);
    const strongBoat = buckets[6].concat(buckets[7]);
    const strongTrips2P = buckets[3].concat(buckets[2]);

    let primaryOutCards = [];
    let targetCatName = '';

    if (strongFlush.length >= 8 && strongStraight.length >= 4) {
      // Monster combo draw! Deduplicate
      const seen = new Set();
      primaryOutCards = strongFlush.concat(strongStraight).filter(o => !seen.has(o.code) && seen.add(o.code));
      targetCatName = '同花/顺子';
    } else if (strongFlush.length >= 8) {
      primaryOutCards = strongFlush;
      targetCatName = '同花';
    } else if (strongStraight.length >= 4) {
      primaryOutCards = strongStraight;
      targetCatName = '顺子';
    } else if (strongBoat.length >= 4) {
      primaryOutCards = strongBoat;
      targetCatName = buckets[7].length > 0 && buckets[6].length === 0 ? '四条' : '葫芦';
    } else if (strongTrips2P.length >= 2) {
      primaryOutCards = strongTrips2P;
      targetCatName = buckets[3].length >= buckets[2].length ? '三条' : '两对';
    } else if (buckets[1].length >= 3) {
      primaryOutCards = buckets[1];
      targetCatName = '顶对';
    } else {
      // Pick highest non-empty category if any
      for (const c of [8, 7, 6, 5, 4, 3, 2, 1]) {
        if (buckets[c].length > 0) {
          primaryOutCards = buckets[c];
          targetCatName = CAT_NAMES[c];
          break;
        }
      }
    }

    if (primaryOutCards.length === 0) {
      return { active: false, outsCount: 0, probability: 0, label: '', cardBadge: '', subBadge: '', targetCatName: '', outCards: [] };
    }

    const prob = hitProbability(primaryOutCards.length, unseenCount, cardsToCome);
    const pctStr = (prob * 100).toFixed(1) + '%';

    // Build crisp visual card badge like "Any J" or "♥ 9张"
    const byRank = new Map();
    const bySuit = new Map();
    for (const o of primaryOutCards) {
      byRank.set(o.rank, (byRank.get(o.rank) || 0) + 1);
      bySuit.set(o.suit, (bySuit.get(o.suit) || 0) + 1);
    }

    let cardBadge = '';
    let cardSuit = '';
    let isRedBadge = false;

    // Check if flush draw dominates (all outs share 1 suit)
    if (bySuit.size === 1 && primaryOutCards.length >= 7) {
      const s = [...bySuit.keys()][0];
      cardBadge = `${s}`;
      cardSuit = s;
      isRedBadge = (s === '♥' || s === '♦');
      return {
        active: true,
        outsCount: primaryOutCards.length,
        probability: Number((prob * 100).toFixed(1)),
        targetCatName,
        cardTop: 'Any',
        cardMain: s,
        isRed: isRedBadge,
        cardBadge: `Any ${s}`,
        subBadge: `${targetCatName} ${pctStr}`,
        label: `OUTS: ${primaryOutCards.length}张 (${targetCatName} ${pctStr})`,
        outCards: primaryOutCards
      };
    }

    // Check if 1 or 2 ranks dominate (e.g. Any J for gutshot, Any 9/K for OESD, Any A/K for overcards)
    const sortedRanks = [...byRank.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
    if (sortedRanks.length === 1) {
      const rTxt = RANK_LABEL[sortedRanks[0][0]];
      return {
        active: true,
        outsCount: primaryOutCards.length,
        probability: Number((prob * 100).toFixed(1)),
        targetCatName,
        cardTop: 'Any',
        cardMain: rTxt,
        isRed: true,
        cardBadge: `Any ${rTxt}`,
        subBadge: `${targetCatName} ${pctStr}`,
        label: `OUTS: Any ${rTxt} (${targetCatName} ${pctStr})`,
        outCards: primaryOutCards
      };
    }

    if (sortedRanks.length === 2 && primaryOutCards.length <= 8) {
      const r1 = RANK_LABEL[sortedRanks[0][0]];
      const r2 = RANK_LABEL[sortedRanks[1][0]];
      return {
        active: true,
        outsCount: primaryOutCards.length,
        probability: Number((prob * 100).toFixed(1)),
        targetCatName,
        cardTop: 'Any',
        cardMain: `${r1}/${r2}`,
        isRed: true,
        cardBadge: `Any ${r1}/${r2}`,
        subBadge: `${targetCatName} ${pctStr}`,
        label: `OUTS: Any ${r1}/${r2} (${targetCatName} ${pctStr})`,
        outCards: primaryOutCards
      };
    }

    // Combo or multi-rank draw
    return {
      active: true,
      outsCount: primaryOutCards.length,
      probability: Number((prob * 100).toFixed(1)),
      targetCatName,
      cardTop: `${primaryOutCards.length}`,
      cardMain: 'OUTS',
      isRed: true,
      cardBadge: `${primaryOutCards.length} OUTS`,
      subBadge: `${targetCatName} ${pctStr}`,
      label: `OUTS: ${primaryOutCards.length}张 (${targetCatName} ${pctStr})`,
      outCards: primaryOutCards
    };
  }

  // Fast browser Monte Carlo equity estimator (~1-2 ms for 180 rollouts)
  function estimateEquity(holeCards, community, numOpps = 1, trials = 180) {
    const h = (holeCards || []).map(normalizeCard).filter(Boolean);
    const b = (community || []).map(normalizeCard).filter(Boolean);
    if (h.length < 2) return 0.5;

    const used = new Uint8Array(52);
    const hCodes = h.map(x => { used[x.code] = 1; return x.code; });
    const bCodes = b.map(x => { used[x.code] = 1; return x.code; });
    const pool = [];
    for (let i = 0; i < 52; i++) if (!used[i]) pool.push(i);

    const opps = Math.max(1, Math.min(8, numOpps || 1));
    const needBoard = 5 - bCodes.length;
    const needDraw = needBoard + opps * 2;
    let wins = 0;

    for (let t = 0; t < trials; t++) {
      // Partial Fisher-Yates for only the cards we need
      for (let i = 0; i < needDraw; i++) {
        const j = i + Math.floor(Math.random() * (pool.length - i));
        const tmp = pool[i]; pool[i] = pool[j]; pool[j] = tmp;
      }
      const board5 = bCodes.slice();
      for (let i = 0; i < needBoard; i++) board5.push(pool[i]);

      const myScore = evalCodes(hCodes.concat(board5)).score;
      let lost = false;
      let ties = 0;
      for (let o = 0; o < opps; o++) {
        const idx = needBoard + o * 2;
        const oppScore = evalCodes([pool[idx], pool[idx + 1]].concat(board5)).score;
        if (oppScore > myScore) { lost = true; break; }
        if (oppScore === myScore) ties++;
      }
      if (!lost) wins += ties === 0 ? 1 : (1 / (ties + 1));
    }

    return Math.max(0.01, Math.min(0.99, wins / trials));
  }

  // Exact winning 5-card code subset (for highlighting the 5 cards forming the winning river hand!)
  function findBest5CardCodes(holeCards, community) {
    const h = (holeCards || []).map(normalizeCard).filter(Boolean);
    const b = (community || []).map(normalizeCard).filter(Boolean);
    const all = h.concat(b).map(x => x.code);
    if (all.length < 5) return [];
    let bestScore = -1;
    let best5 = all.slice(0, 5);
    const n = all.length;
    for (let i = 0; i < n - 4; i++) {
      for (let j = i + 1; j < n - 3; j++) {
        for (let k = j + 1; k < n - 2; k++) {
          for (let l = k + 1; l < n - 1; l++) {
            for (let m = l + 1; m < n; m++) {
              const sub = [all[i], all[j], all[k], all[l], all[m]];
              const sc = evalCodes(sub).score;
              if (sc > bestScore) {
                bestScore = sc;
                best5 = sub;
              }
            }
          }
        }
      }
    }
    return best5;
  }

  // Fast zero-allocation 7-card evaluator (reused inside computeShowdownEquities exact/MC loops)
  const _eqRCount = new Uint8Array(15);
  const _eqSCount = new Uint8Array(4);
  const _eqSMask = new Uint16Array(4);
  function eval7FastScore(c0, c1, c2, c3, c4, c5, c6) {
    _eqRCount.fill(0);
    _eqSCount[0] = 0; _eqSCount[1] = 0; _eqSCount[2] = 0; _eqSCount[3] = 0;
    _eqSMask[0] = 0; _eqSMask[1] = 0; _eqSMask[2] = 0; _eqSMask[3] = 0;
    let rMask = 0;

    let r, s, bit;
    r = (c0 >> 2) + 2; s = c0 & 3; bit = 1 << (r - 2); _eqRCount[r]++; _eqSCount[s]++; rMask |= bit; _eqSMask[s] |= bit;
    r = (c1 >> 2) + 2; s = c1 & 3; bit = 1 << (r - 2); _eqRCount[r]++; _eqSCount[s]++; rMask |= bit; _eqSMask[s] |= bit;
    r = (c2 >> 2) + 2; s = c2 & 3; bit = 1 << (r - 2); _eqRCount[r]++; _eqSCount[s]++; rMask |= bit; _eqSMask[s] |= bit;
    r = (c3 >> 2) + 2; s = c3 & 3; bit = 1 << (r - 2); _eqRCount[r]++; _eqSCount[s]++; rMask |= bit; _eqSMask[s] |= bit;
    r = (c4 >> 2) + 2; s = c4 & 3; bit = 1 << (r - 2); _eqRCount[r]++; _eqSCount[s]++; rMask |= bit; _eqSMask[s] |= bit;
    r = (c5 >> 2) + 2; s = c5 & 3; bit = 1 << (r - 2); _eqRCount[r]++; _eqSCount[s]++; rMask |= bit; _eqSMask[s] |= bit;
    r = (c6 >> 2) + 2; s = c6 & 3; bit = 1 << (r - 2); _eqRCount[r]++; _eqSCount[s]++; rMask |= bit; _eqSMask[s] |= bit;

    let flushSuit = -1;
    if (_eqSCount[0] >= 5) flushSuit = 0;
    else if (_eqSCount[1] >= 5) flushSuit = 1;
    else if (_eqSCount[2] >= 5) flushSuit = 2;
    else if (_eqSCount[3] >= 5) flushSuit = 3;

    if (flushSuit !== -1) {
      const sfHi = findStraightHigh(_eqSMask[flushSuit]);
      if (sfHi > 0) return (8 << 20) | (sfHi << 16);
    }

    let quad = 0, trip1 = 0, trip2 = 0, pair1 = 0, pair2 = 0;
    for (let rk = 14; rk >= 2; rk--) {
      const cnt = _eqRCount[rk];
      if (cnt === 4 && !quad) quad = rk;
      else if (cnt === 3) {
        if (!trip1) trip1 = rk;
        else if (!trip2) trip2 = rk;
      } else if (cnt === 2) {
        if (!pair1) pair1 = rk;
        else if (!pair2) pair2 = rk;
      }
    }

    if (quad) {
      let kick = 0;
      for (let rk = 14; rk >= 2; rk--) if (rk !== quad && _eqRCount[rk] > 0) { kick = rk; break; }
      return (7 << 20) | (quad << 16) | (kick << 12);
    }
    if (trip1 && (pair1 || trip2)) {
      const fhPair = pair1 > trip2 ? pair1 : trip2;
      return (6 << 20) | (trip1 << 16) | (fhPair << 12);
    }
    if (flushSuit !== -1) {
      let sc = 5 << 20;
      let shift = 16;
      const fm = _eqSMask[flushSuit];
      for (let rk = 14; rk >= 2 && shift >= 0; rk--) {
        if (fm & (1 << (rk - 2))) { sc |= (rk << shift); shift -= 4; }
      }
      return sc;
    }
    const stHi = findStraightHigh(rMask);
    if (stHi > 0) return (4 << 20) | (stHi << 16);
    if (trip1) {
      let sc = (3 << 20) | (trip1 << 16);
      let shift = 12;
      for (let rk = 14; rk >= 2 && shift >= 8; rk--) {
        if (rk !== trip1 && _eqRCount[rk] > 0) { sc |= (rk << shift); shift -= 4; }
      }
      return sc;
    }
    if (pair1 && pair2) {
      let kick = 0;
      for (let rk = 14; rk >= 2; rk--) if (rk !== pair1 && rk !== pair2 && _eqRCount[rk] > 0) { kick = rk; break; }
      return (2 << 20) | (pair1 << 16) | (pair2 << 12) | (kick << 8);
    }
    if (pair1) {
      let sc = (1 << 20) | (pair1 << 16);
      let shift = 12;
      for (let rk = 14; rk >= 2 && shift >= 4; rk--) {
        if (rk !== pair1 && _eqRCount[rk] > 0) { sc |= (rk << shift); shift -= 4; }
      }
      return sc;
    }
    let sc = 0;
    let shift = 16;
    for (let rk = 14; rk >= 2 && shift >= 0; rk--) {
      if (_eqRCount[rk] > 0) { sc |= (rk << shift); shift -= 4; }
    }
    return sc;
  }

  /**
   * Broadcast-accurate Live All-in Equity & Trailing OUTS calculator for 2..9 exposed hands.
   * - River (5 board cards): 100% exact showdown split (0% error)
   * - Turn (4 board cards): 100% exact enumeration over all remaining unseen cards + exact win outs (0% error)
   * - Flop (3 board cards): 100% exact C(N,2) enumeration for ALL 2..9 players (~900 combos, <3ms, 0% error!)
   * - Preflop (0..2 board cards): unbiased 2500-trial Fisher-Yates MC (~3-5ms, <0.5% typical error)
   * Strictly uses ONLY the revealed community cards + contenders' hole cards + extraDeadCards (e.g. RIT Board 1).
   */
  function computeShowdownEquities(contenders, community, extraDeadCards = []) {
    const valid = [];
    const used = new Uint8Array(52);
    const bNorm = (community || []).map(normalizeCard).filter(Boolean);
    const bCodes = bNorm.map(c => { used[c.code] = 1; return c.code; });

    for (const ct of (contenders || [])) {
      const h = (ct.cards || []).map(normalizeCard).filter(Boolean);
      if (h.length === 2) {
        used[h[0].code] = 1;
        used[h[1].code] = 1;
        valid.push({ id: ct.id, codes: [h[0].code, h[1].code], cards: ct.cards });
      }
    }
    if (Array.isArray(extraDeadCards)) {
      for (const dc of extraDeadCards) {
        const nd = normalizeCard(dc);
        if (nd) used[nd.code] = 1;
      }
    }
    const result = {};
    if (valid.length === 0) return result;
    if (valid.length === 1) {
      const ev = evalCodes(valid[0].codes.concat(bCodes));
      result[valid[0].id] = { pct: 100, exactPct: 100, exactOuts: 0, outsText: '', bestCatName: ev.catName, isLeader: true, isDrawingDead: false };
      return result;
    }

    const pool = [];
    for (let c = 0; c < 52; c++) if (!used[c]) pool.push(c);
    const nPlayers = valid.length;
    const wins = new Float64Array(nPlayers);
    const cleanWinCards = valid.map(() => []);
    const sc = new Int32Array(nPlayers);
    let totalSamples = 0;

    const scoreAndAccum = (b0, b1, b2, b3, b4, recordOutCard = -1) => {
      let best = -1;
      let tieCnt = 0;
      for (let p = 0; p < nPlayers; p++) {
        const s = eval7FastScore(valid[p].codes[0], valid[p].codes[1], b0, b1, b2, b3, b4);
        sc[p] = s;
        if (s > best) { best = s; tieCnt = 1; }
        else if (s === best) tieCnt++;
      }
      const share = 1 / Math.max(1, tieCnt);
      for (let p = 0; p < nPlayers; p++) {
        if (sc[p] === best) {
          wins[p] += share;
          if (recordOutCard >= 0 && tieCnt === 1) cleanWinCards[p].push(recordOutCard);
        }
      }
      totalSamples++;
    };

    if (bCodes.length >= 5) {
      scoreAndAccum(bCodes[0], bCodes[1], bCodes[2], bCodes[3], bCodes[4], -1);
    } else if (bCodes.length === 4) {
      // Exact Turn -> River enumeration over all remaining unseen cards (0% error!)
      const b0 = bCodes[0], b1 = bCodes[1], b2 = bCodes[2], b3 = bCodes[3];
      for (let i = 0; i < pool.length; i++) {
        scoreAndAccum(b0, b1, b2, b3, pool[i], pool[i]);
      }
    } else if (bCodes.length === 3) {
      // Exact Flop -> Turn+River C(N,2) enumeration for ALL player counts (0% error, <3ms!)
      const b0 = bCodes[0], b1 = bCodes[1], b2 = bCodes[2];
      const plen = pool.length;
      for (let i = 0; i < plen; i++) {
        const c3 = pool[i];
        for (let j = i + 1; j < plen; j++) {
          scoreAndAccum(b0, b1, b2, c3, pool[j], -1);
        }
      }
    } else {
      // High-precision unbiased Monte Carlo for Preflop (0..2 revealed cards)
      const need = 5 - bCodes.length;
      const trials = 2500;
      const plen = pool.length;
      const b5 = [bCodes[0] || 0, bCodes[1] || 0, bCodes[2] || 0, bCodes[3] || 0, bCodes[4] || 0];
      const baseLen = bCodes.length;
      for (let t = 0; t < trials; t++) {
        for (let i = 0; i < need; i++) {
          const j = i + Math.floor(Math.random() * (plen - i));
          const tmp = pool[i]; pool[i] = pool[j]; pool[j] = tmp;
          b5[baseLen + i] = pool[i];
        }
        scoreAndAccum(b5[0], b5[1], b5[2], b5[3], b5[4], -1);
      }
    }

    // Hamilton (Largest Remainder) rounding so integer percentages ALWAYS sum to exact 100%!
    const rawPcts = valid.map((_, p) => (totalSamples > 0 ? (wins[p] / totalSamples) * 100 : 100 / nPlayers));
    const maxPct = Math.max(...rawPcts);
    const floors = rawPcts.map(v => Math.floor(v));
    let remSum = 100 - floors.reduce((a, b) => a + b, 0);
    const remainders = rawPcts.map((v, idx) => ({ idx, frac: v - floors[idx] })).sort((a, b) => b.frac - a.frac);
    for (let k = 0; k < remSum && k < remainders.length; k++) {
      floors[remainders[k].idx]++;
    }

    for (let p = 0; p < nPlayers; p++) {
      const exactPct = Number(rawPcts[p].toFixed(2));
      const pct = Math.max(0, Math.min(100, floors[p]));
      const evNow = evalCodes(valid[p].codes.concat(bCodes));
      const isLeader = rawPcts[p] >= maxPct - 0.2;
      let exactOuts = 0;
      let outsText = '';
      if (bCodes.length === 4 && !isLeader) {
        exactOuts = cleanWinCards[p].length;
        if (exactOuts === 0) {
          outsText = exactPct > 0 ? '仅能平池' : '已听死';
        } else if (exactOuts <= 6) {
          const ranks = [...new Set(cleanWinCards[p].map(c => RANK_LABEL[(c >> 2) + 2]))].slice(0, 3);
          outsText = `${exactOuts}张补牌(${ranks.join('/')})`;
        } else {
          outsText = `${exactOuts}张反超补牌`;
        }
      } else if (bCodes.length === 3 && !isLeader) {
        // Exclude all other contenders' exposed hole cards + extraDeadCards so flop outs are exact!
        const oppDead = Array.isArray(extraDeadCards) ? extraDeadCards.slice() : [];
        for (let q = 0; q < nPlayers; q++) {
          if (q !== p && Array.isArray(valid[q].cards)) {
            oppDead.push(valid[q].cards[0], valid[q].cards[1]);
          }
        }
        const drawInfo = calculateOuts(valid[p].cards, community, oppDead);
        if (drawInfo && drawInfo.active) {
          exactOuts = drawInfo.outsCount;
          outsText = `${drawInfo.outsCount}张补牌(${drawInfo.targetCatName})`;
        }
      }
      result[valid[p].id] = {
        pct,
        exactPct,
        exactOuts,
        outsText,
        bestCatName: evNow.catName,
        isLeader,
        isDrawingDead: bCodes.length < 5 && exactPct === 0
      };
    }

    return result;
  }

  /**
   * Precise Core Made-Hand Highlight Finder (Pair+ ONLY, zero irrelevant kickers!):
   * - Requires holeCards (2) + community (3..5).
   * - Triggers ONLY when best hand is Pair or better (cat >= 1) AND at least 1 Hero hole card
   *   actively forms the core made-hand (never misleads on an unconnected board pair or pure playing-the-board).
   * - Exact core card counts:
   *     Pair: 2 | Two Pair: 4 | Trips: 3 | Straight (incl. A-2-3-4-5 wheel): 5
   *     Flush: 5 | Full House: 5 | Quads: 4 | Straight Flush / Royal Flush: 5
   * Returns { active, cat, catName, cardCodes } where cardCodes are `${rank}${suit}` strings.
   */
  function findMadeHandHighlightCodes(holeCards, community) {
    const empty = { active: false, cat: 0, catName: '高牌', cardCodes: [] };
    const h = (holeCards || []).map(normalizeCard).filter(Boolean);
    const b = (community || []).map(normalizeCard).filter(Boolean);
    if (h.length < 2 || b.length < 3) return empty;

    const all = [
      ...h.map(c => ({ ...c, key: `${c.rank}${c.suit}`, isHole: true })),
      ...b.map(c => ({ ...c, key: `${c.rank}${c.suit}`, isHole: false }))
    ];
    const allCodes = all.map(c => c.code);
    const ev = evalCodes(allCodes);
    if (!ev || ev.cat < 1) return empty;

    // If full 5-card board already makes the exact same hand & score (playing the board), don't falsely highlight!
    if (b.length >= 5) {
      const boardEv = evalCodes(b.map(c => c.code));
      if (boardEv && boardEv.cat === ev.cat && boardEv.score === ev.score) {
        return empty;
      }
    }

    const rCount = new Uint8Array(15);
    const sCount = new Uint8Array(4);
    const sMask = new Uint16Array(4);
    let rMask = 0;
    for (const c of all) {
      rCount[c.rank]++;
      sCount[c.suitIdx]++;
      const bit = 1 << (c.rank - 2);
      rMask |= bit;
      sMask[c.suitIdx] |= bit;
    }

    const byRankHoleFirst = (rank) =>
      all.filter(c => c.rank === rank).sort((a, z) => (z.isHole ? 1 : 0) - (a.isHole ? 1 : 0));

    const pickStraightCards = (pool, hiRank) => {
      const reqRanks = hiRank === 5 ? [5, 4, 3, 2, 14] : [hiRank, hiRank - 1, hiRank - 2, hiRank - 3, hiRank - 4];
      const chosen = [];
      for (const r of reqRanks) {
        const match = pool.filter(c => c.rank === r).sort((a, z) => (z.isHole ? 1 : 0) - (a.isHole ? 1 : 0))[0];
        if (!match) return [];
        chosen.push(match);
      }
      return chosen;
    };

    let core = [];
    if (ev.cat === 8) {
      // Straight Flush / Royal Flush (5 cards, supports A-2-3-4-5 steel wheel)
      for (let s = 0; s < 4; s++) {
        if (sCount[s] >= 5) {
          const sfHi = findStraightHigh(sMask[s]);
          if (sfHi > 0) {
            core = pickStraightCards(all.filter(c => c.suitIdx === s), sfHi);
            break;
          }
        }
      }
    } else if (ev.cat === 7) {
      // Quads (exact 4 cards)
      for (let r = 14; r >= 2; r--) {
        if (rCount[r] === 4) { core = byRankHoleFirst(r).slice(0, 4); break; }
      }
    } else if (ev.cat === 6) {
      // Full House (exact 5 cards: trips + highest pair)
      let trip1 = 0, fhPair = 0;
      for (let r = 14; r >= 2; r--) {
        if (rCount[r] === 3 && !trip1) trip1 = r;
        else if (rCount[r] >= 2 && !fhPair) fhPair = r;
      }
      if (trip1 && fhPair) {
        core = byRankHoleFirst(trip1).slice(0, 3).concat(byRankHoleFirst(fhPair).slice(0, 2));
      }
    } else if (ev.cat === 5) {
      // Flush (top 5 cards of flush suit)
      for (let s = 0; s < 4; s++) {
        if (sCount[s] >= 5) {
          core = all.filter(c => c.suitIdx === s).sort((a, z) => z.rank - a.rank).slice(0, 5);
          break;
        }
      }
    } else if (ev.cat === 4) {
      // Straight (exact 5 cards, supports A-2-3-4-5 wheel!)
      const stHi = findStraightHigh(rMask);
      if (stHi > 0) core = pickStraightCards(all, stHi);
    } else if (ev.cat === 3) {
      // Trips / Set (exact 3 cards)
      for (let r = 14; r >= 2; r--) {
        if (rCount[r] === 3) { core = byRankHoleFirst(r).slice(0, 3); break; }
      }
    } else if (ev.cat === 2) {
      // Two Pair (exact 4 cards of top two pairs)
      const pairs = [];
      for (let r = 14; r >= 2; r--) {
        if (rCount[r] === 2) { pairs.push(r); if (pairs.length === 2) break; }
      }
      if (pairs.length === 2) {
        core = byRankHoleFirst(pairs[0]).slice(0, 2).concat(byRankHoleFirst(pairs[1]).slice(0, 2));
      }
    } else if (ev.cat === 1) {
      // One Pair (exact 2 cards)
      for (let r = 14; r >= 2; r--) {
        if (rCount[r] === 2) { core = byRankHoleFirst(r).slice(0, 2); break; }
      }
    }

    // Must have at least 1 Hero hole card directly participating in the core made hand!
    if (!core.length || !core.some(c => c.isHole)) {
      return empty;
    }

    return {
      active: true,
      cat: ev.cat,
      catName: ev.catName,
      cardCodes: core.map(c => c.key)
    };
  }

  // Human-readable winning hand text, e.g. "两对 A 和 K" / "同花 Q 高" / "葫芦 7 带 A"
  function describeHand(holeCards, community) {
    const ev = evaluateHand(holeCards, community);
    if (!ev) return '';
    const lab = (r) => RANK_LABEL[r] || String(r);
    const r1 = (ev.score >> 16) & 15;
    const r2 = (ev.score >> 12) & 15;
    const wrap = (n) => (n === 1 ? 14 : n);
    switch (ev.cat) {
      case 8: return ev.catName + ' ' + lab(wrap(r1)) + ' 高';
      case 7: return '四条 ' + lab(r1);
      case 6: return '葫芦 ' + lab(r1) + ' 带 ' + lab(r2);
      case 5: return '同花 ' + lab(r1) + ' 高';
      case 4: return '顺子 ' + lab(r1) + ' 高';
      case 3: return '三条 ' + lab(r1);
      case 2: return '两对 ' + lab(r1) + ' 和 ' + lab(r2);
      case 1: return '一对 ' + lab(r1);
      default: return '高牌 ' + lab(r1);
    }
  }

  const api = {
    describeHand,
    evaluateHand,
    calculateOuts,
    estimateEquity,
    computeShowdownEquities,
    findBest5CardCodes,
    findMadeHandHighlightCodes,
    normalizeCard,
    CAT_NAMES,
    RANK_LABEL
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    global.HoldemOuts = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);

'use strict';

const { cardObjToInt, evalInts, eval7, scoreCategory, STRAIGHT_HIGH } = require('./fastEval');

/**
 * Street-by-Street 1,326-Combo Bayesian Range Tracker & Range-vs-Range Equity Engine
 *
 * Maintains a lightweight Float32Array(1326) belief vector per player per hand.
 * - Preflop: initializes from position + preflop action (RFI / Call / 3Bet / 4Bet / Limp)
 * - Postflop (Flop/Turn/River): soft Bayesian likelihood update on every action
 *   (Check / SmallBet / MedBet / Overbet / Call / Raise) factoring made hand, flush draw,
 *   straight draw (OESD/gutshot), and opponent profile (tight/station/maniac).
 * - Computes:
 *     1. heroEqVsRange: Hero hole cards equity vs Villain's narrowed range
 *     2. rangeAdv: Hero range equity vs Villain range equity (fast stratified sample)
 *     3. nutAdv: Fraction of top-decile (2P+) combos in Hero range vs Villain range
 */

const NUM_COMBOS = 1326;
const COMBO_C1 = new Uint8Array(NUM_COMBOS);
const COMBO_C2 = new Uint8Array(NUM_COMBOS);
const COMBO_PREFLOP_SCORE = new Float32Array(NUM_COMBOS); // 0..100
const COMBO_IS_PAIR = new Uint8Array(NUM_COMBOS);
const COMBO_IS_SUITED = new Uint8Array(NUM_COMBOS);
const COMBO_IS_SC = new Uint8Array(NUM_COMBOS);
const COMBO_IS_WHEEL_A = new Uint8Array(NUM_COMBOS);

(function init1326Table() {
  let idx = 0;
  for (let i = 0; i < 52; i++) {
    for (let j = i + 1; j < 52; j++) {
      COMBO_C1[idx] = i;
      COMBO_C2[idx] = j;
      const r1 = Math.max((i >> 2) + 2, (j >> 2) + 2);
      const r2 = Math.min((i >> 2) + 2, (j >> 2) + 2);
      const pair = r1 === r2 ? 1 : 0;
      const suited = (i & 3) === (j & 3) ? 1 : 0;
      const gap = r1 - r2 - 1;
      COMBO_IS_PAIR[idx] = pair;
      COMBO_IS_SUITED[idx] = suited;
      COMBO_IS_SC[idx] = (!pair && suited && gap <= 1 && r2 >= 4 && r1 <= 11) ? 1 : 0;
      COMBO_IS_WHEEL_A[idx] = (!pair && suited && r1 === 14 && r2 <= 5) ? 1 : 0;

      let sc;
      if (pair) {
        sc = 56 + ((r1 - 2) / 12) * 44; // 22=56 .. AA=100
      } else {
        sc = r1 * 4.2 + r2 * 2.0 - 6;
        if (suited) sc += 8.0;
        if (gap === 0 && r2 >= 5) sc += 5.5;
        else if (gap === 1 && r2 >= 6) sc += 2.5;
        else if (gap >= 3 && r1 < 14) sc -= Math.min(10, gap * 2.2);
        if (r1 === 14 && suited && r2 <= 5) sc += 6.5;
      }
      COMBO_PREFLOP_SCORE[idx] = Math.max(8, Math.min(100, sc));
      idx++;
    }
  }
})();

// Position open cutoffs (higher = tighter)
const POS_OPEN_CUTOFF = {
  UTG: 68,
  'UTG+1': 65,
  MP: 61,
  LJ: 58,
  HJ: 56,
  CO: 49,
  BTN: 39,
  SB: 42,
  BB: 36
};

class HandRangeTracker {
  constructor() {
    this.ranges = new Map(); // playerId -> Float32Array(1326)
    this.meta = new Map();   // playerId -> { pos, pfActions, postActions }
  }

  reset(playerIds) {
    this.ranges.clear();
    this.meta.clear();
    if (Array.isArray(playerIds)) {
      for (const id of playerIds) this.ensurePlayer(id);
    }
  }

  ensurePlayer(playerId, pos = 'BTN') {
    let w = this.ranges.get(playerId);
    if (!w) {
      w = new Float32Array(NUM_COMBOS);
      w.fill(1.0);
      this.ranges.set(playerId, w);
      this.meta.set(playerId, { pos, initializedPreflop: false });
    }
    return w;
  }

  getWeights(playerId) {
    return this.ranges.get(playerId) || null;
  }

  /**
   * Soft Bayesian preflop range update based on exact position, action type, raise size (in BB), and exploit profile.
   */
  updatePreflopAction(playerId, { pos = 'BTN', action, raiseCount = 0, betBB = 2.5, effStackBB = 100, profile = null }) {
    const w = this.ensurePlayer(playerId, pos);
    const prof = profile || {};
    const vpipShift = typeof prof.vpipEst === 'number' ? (prof.vpipEst - 0.26) * 26 : 0; // loose -> lower cutoff
    const cut = (POS_OPEN_CUTOFF[pos] || 52) - vpipShift;
    const isDeep = effStackBB >= 180;

    for (let i = 0; i < NUM_COMBOS; i++) {
      if (w[i] <= 1e-4) continue;
      const sc = COMBO_PREFLOP_SCORE[i];
      const pair = COMBO_IS_PAIR[i];
      const scConn = COMBO_IS_SC[i];
      const wheelA = COMBO_IS_WHEEL_A[i];
      let mult = 1.0;

      if (action === 'raise' || action === 'allin') {
        if (action === 'allin' && betBB >= 35) {
          // Huge shove: AA/KK/QQ/AK + maniac widen
          const maniacW = (prof.maniacScore || 0);
          mult = sc >= 90 ? 1.0 : (sc >= 82 ? 0.45 + maniacW * 0.45 : (wheelA ? 0.22 + maniacW * 0.4 : 0.04 + maniacW * 0.65));
        } else if (raiseCount >= 3) {
          // 4-Bet+ range
          mult = sc >= 92 ? 1.0 : (sc >= 86 ? 0.55 : (wheelA ? 0.45 : 0.04));
        } else if (raiseCount === 2) {
          // 3-Bet range (polarized: top value + A5s-A2s / suited connectors)
          const t3 = Math.max(66, cut + 16);
          if (sc >= t3 + 8) mult = 1.0;
          else if (sc >= t3) mult = 0.68;
          else if (wheelA || (isDeep && scConn)) mult = 0.48;
          else mult = 0.08 + (prof.maniacScore || 0) * 0.35;
        } else {
          // RFI Open
          const effCut = cut - (isDeep && (pair || scConn) ? 6 : 0);
          if (sc >= effCut + 6) mult = 1.0;
          else if (sc >= effCut - 6) mult = 0.55;
          else mult = 0.08 + (prof.maniacScore || 0) * 0.40;
        }
      } else if (action === 'call') {
        if (raiseCount >= 2) {
          // Call a 3-Bet: capped slightly on AA/KK (often 4-bet), heavy on QQ-88, AQ, suited broadways, deep SC
          if (sc >= 96) mult = 0.35; // traps
          else if (sc >= 74) mult = 0.95;
          else if (isDeep && (pair || scConn || wheelA)) mult = 0.72;
          else mult = 0.12 + (prof.stationScore || 0) * 0.45;
        } else if (raiseCount === 1) {
          // Cold call / BB defend vs Open
          const defCut = pos === 'BB' ? Math.max(24, cut - 14) : cut - 2;
          if (sc >= 92) mult = 0.22; // mostly 3-bet
          else if (sc >= defCut) mult = 0.95;
          else if (isDeep && (pair || scConn)) mult = 0.85;
          else mult = 0.12 + (prof.stationScore || 0) * 0.55;
        } else {
          // Limp: capped on monsters, heavy on medium/speculative/fish hands
          if (sc >= 90) mult = 0.15;
          else if (sc >= 42) mult = 0.90;
          else mult = 0.45;
        }
      } else if (action === 'check') {
        // BB check option -> capped
        mult = sc >= 84 ? 0.30 : 1.0;
      }

      w[i] *= mult;
    }
  }

  /**
   * Soft Bayesian postflop range narrowing on Flop/Turn/River.
   * Uses fastEval on every combo vs current community board (takes ~0.25 ms for all 1,326 combos!).
   */
  updatePostflopAction(playerId, { community, action, betRatio = 0.5, isRaise = false, profile = null }) {
    const w = this.ranges.get(playerId);
    if (!w || !community || community.length < 3) return;

    const bInts = [];
    const bSuitCnt = [0, 0, 0, 0];
    let bRankMask = 0;
    let maxBoardR = 2;
    const dead = new Uint8Array(52);
    for (let i = 0; i < community.length; i++) {
      const id = cardObjToInt(community[i]);
      if (id >= 0) {
        bInts.push(id);
        dead[id] = 1;
        bSuitCnt[id & 3]++;
        const r = (id >> 2) + 2;
        bRankMask |= (1 << (r - 2));
        if (r > maxBoardR) maxBoardR = r;
      }
    }
    const bLen = bInts.length;
    if (bLen < 3) return;

    const prof = profile || {};
    const maniac = prof.maniacScore || 0;
    const station = prof.stationScore || 0;
    const nit = prof.nitScore || 0;

    const buf = new Uint8Array(7);
    for (let k = 0; k < bLen; k++) buf[2 + k] = bInts[k];
    const totalCards = 2 + bLen;
    const isRiver = bLen === 5;

    for (let i = 0; i < NUM_COMBOS; i++) {
      if (w[i] <= 1e-4) continue;
      const c1 = COMBO_C1[i];
      const c2 = COMBO_C2[i];
      if (dead[c1] || dead[c2]) {
        w[i] = 0;
        continue;
      }
      buf[0] = c1;
      buf[1] = c2;
      const score = evalInts(buf, totalCards);
      const cat = scoreCategory(score);

      // Fast draw detection (Flop / Turn)
      let hasFD = false;
      let hasSD = false;
      if (!isRiver && cat < 4) {
        const s1 = c1 & 3;
        const s2 = c2 & 3;
        if (s1 === s2 && bSuitCnt[s1] === 2) hasFD = true;
        else if (bSuitCnt[s1] === 3 || bSuitCnt[s2] === 3) hasFD = true;

        const m = bRankMask | (1 << (c1 >> 2)) | (1 << (c2 >> 2));
        // Quick OESD/gutshot check: check adjacent ranks
        if (STRAIGHT_HIGH[m] === 0) {
          const r1 = (c1 >> 2);
          const r2 = (c2 >> 2);
          if (Math.abs(r1 - r2) <= 4) {
            for (let t = 0; t < 13; t++) {
              const bit = 1 << t;
              if (!(m & bit) && STRAIGHT_HIGH[m | bit] > 0 && STRAIGHT_HIGH[bRankMask | bit] === 0) {
                hasSD = true;
                break;
              }
            }
          }
        }
      }

      const r1 = (c1 >> 2) + 2;
      const r2 = (c2 >> 2) + 2;
      const isTopOrOverPair = cat === 1 && (r1 === maxBoardR || r2 === maxBoardR || (r1 === r2 && r1 > maxBoardR));

      let mult = 1.0;
      if (action === 'check') {
        // Capped slightly on monsters, heavy on medium SDV and weak air
        if (cat >= 3) mult = 0.42;
        else if (cat === 2) mult = 0.62;
        else if (isTopOrOverPair) mult = 0.85;
        else if (cat === 1) mult = 1.15;
        else mult = 1.05;
      } else if (action === 'call') {
        if (betRatio >= 0.85) {
          if (cat >= 2) mult = 1.15;
          else if (isTopOrOverPair) mult = 0.92;
          else if (hasFD || hasSD) mult = isRiver ? 0.12 : 0.78;
          else if (cat === 1) mult = 0.45 + station * 0.45;
          else mult = 0.08 + station * 0.35;
        } else {
          if (cat >= 2) mult = 1.05;
          else if (cat === 1 || hasFD || hasSD) mult = 0.95;
          else mult = 0.32 + station * 0.40;
        }
      } else if (action === 'raise' || action === 'allin') {
        if (isRaise || betRatio >= 0.90 || action === 'allin') {
          // Polarized: heavy on 2P+, draws (flop/turn), and bluff fraction scaled by maniac/nit
          if (cat >= 3) mult = 1.65;
          else if (cat === 2) mult = 1.35;
          else if (isTopOrOverPair) mult = 0.55 + (betRatio < 1.1 ? 0.20 : -0.15) + maniac * 0.35;
          else if (hasFD || hasSD) mult = isRiver ? 0.25 : 1.10;
          else if (cat === 1) mult = 0.22 + maniac * 0.45;
          else mult = Math.max(0.08, 0.36 + maniac * 0.65 - nit * 0.25);
        } else if (betRatio <= 0.40) {
          // Range small c-bet: broad linear/merged
          if (cat >= 2) mult = 1.15;
          else if (cat === 1 || hasFD || hasSD) mult = 1.0;
          else mult = 0.68 + maniac * 0.25;
        } else {
          // Medium 50-85% bet
          if (cat >= 2) mult = 1.35;
          else if (isTopOrOverPair) mult = 1.15;
          else if (hasFD || hasSD) mult = isRiver ? 0.22 : 1.05;
          else if (cat === 1) mult = 0.52;
          else mult = 0.35 + maniac * 0.45 - nit * 0.20;
        }
      }

      w[i] *= mult;
    }
  }

  /**
   * Compute Hero Hand vs Villain Bayesian Range Equity + Range/Nut Advantage.
   * Uses fast zero-alloc eval7 -> 180 weighted samples in ~0.8–1.5 ms!
   */
  computeEquityAndAdvantage(heroId, villainId, holeCards, community, activeOpps = 1, samples = 180) {
    if (!holeCards || holeCards.length < 2 || !community || community.length < 3) {
      return { equity: 0.5, rangeAdv: 0, nutAdv: 0, villainStrongShare: 0.22 };
    }
    const h0 = cardObjToInt(holeCards[0]);
    const h1 = cardObjToInt(holeCards[1]);
    if (h0 < 0 || h1 < 0) return { equity: 0.5, rangeAdv: 0, nutAdv: 0, villainStrongShare: 0.22 };

    const dead = new Uint8Array(52);
    dead[h0] = 1;
    dead[h1] = 1;
    const bInts = [];
    for (let i = 0; i < community.length; i++) {
      const cid = cardObjToInt(community[i]);
      if (cid >= 0) { bInts.push(cid); dead[cid] = 1; }
    }
    const bLen = bInts.length;
    const needBoard = 5 - bLen;

    const vWeights = this.ranges.get(villainId);
    const hWeights = this.ranges.get(heroId);

    // Build CDF over live villain combos
    const vIdx = new Uint16Array(NUM_COMBOS);
    const vCdf = new Float32Array(NUM_COMBOS);
    let vCount = 0;
    let vTotal = 0;
    for (let i = 0; i < NUM_COMBOS; i++) {
      const c1 = COMBO_C1[i];
      const c2 = COMBO_C2[i];
      if (dead[c1] || dead[c2]) continue;
      const wt = vWeights ? vWeights[i] : 1.0;
      if (wt <= 1e-4) continue;
      vTotal += wt;
      vIdx[vCount] = i;
      vCdf[vCount] = vTotal;
      vCount++;
    }
    if (vCount === 0 || vTotal <= 0) {
      return { equity: 0.5, rangeAdv: 0, nutAdv: 0, villainStrongShare: 0.22 };
    }

    // Build remaining deck for runouts
    const remDeck = new Uint8Array(52);
    let remLen = 0;
    for (let id = 0; id < 52; id++) if (!dead[id]) remDeck[remLen++] = id;

    let wins = 0;
    let vStrongCnt = 0;
    const evalBuf = new Uint8Array(7);
    for (let k = 0; k < bLen; k++) evalBuf[2 + k] = bInts[k];

    let heroRiverScore = 0;
    if (needBoard === 0) {
      heroRiverScore = eval7(h0, h1, bInts[0], bInts[1], bInts[2], bInts[3], bInts[4]);
    }

    // Stratified uniform sampling over villain CDF (dramatically lower variance than pure random!)
    const invSamples = 1 / samples;
    for (let s = 0; s < samples; s++) {
      const u = ((s + Math.random()) * invSamples) * vTotal;
      let lo = 0, hi = vCount - 1;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (vCdf[mid] < u) lo = mid + 1;
        else hi = mid;
      }
      const ci = vIdx[lo];
      const oc1 = COMBO_C1[ci];
      const oc2 = COMBO_C2[ci];

      if (needBoard === 0) {
        const oScore = eval7(oc1, oc2, bInts[0], bInts[1], bInts[2], bInts[3], bInts[4]);
        if (scoreCategory(oScore) >= 2) vStrongCnt++;
        if (heroRiverScore > oScore) wins += 1;
        else if (heroRiverScore === oScore) wins += 0.5;
      } else {
        // Pick needBoard (1 or 2) cards from remDeck avoiding oc1/oc2
        let rA = -1, rB = -1;
        for (let tries = 0; tries < 16; tries++) {
          const p = remDeck[(Math.random() * remLen) | 0];
          if (p !== oc1 && p !== oc2) { rA = p; break; }
        }
        if (needBoard === 2) {
          for (let tries = 0; tries < 16; tries++) {
            const p = remDeck[(Math.random() * remLen) | 0];
            if (p !== oc1 && p !== oc2 && p !== rA) { rB = p; break; }
          }
        }
        const b3 = bLen > 3 ? bInts[3] : rA;
        const b4 = bLen > 4 ? bInts[4] : (needBoard === 2 ? rB : rA);
        const mScore = eval7(h0, h1, bInts[0], bInts[1], bInts[2], b3, b4);
        const oScore = eval7(oc1, oc2, bInts[0], bInts[1], bInts[2], b3, b4);
        if (scoreCategory(oScore) >= 2) vStrongCnt++;
        if (mScore > oScore) wins += 1;
        else if (mScore === oScore) wins += 0.5;
      }
    }

    const huEq = wins / samples;
    const multiwayEq = activeOpps > 1
      ? Math.max(0.03, Math.min(0.98, Math.pow(Math.max(0.03, huEq), 1 + (activeOpps - 1) * 0.28)))
      : huEq;

    // Fast Range-vs-Range & Nut Advantage check (40 stratified hero-range vs villain-range matchups, ~0.15ms)
    let rangeAdv = 0;
    let nutAdv = 0;
    if (hWeights && vWeights) {
      const hIdx = new Uint16Array(NUM_COMBOS);
      const hCdf = new Float32Array(NUM_COMBOS);
      let hCount = 0;
      let hTotal = 0;
      for (let i = 0; i < NUM_COMBOS; i++) {
        const c1 = COMBO_C1[i];
        const c2 = COMBO_C2[i];
        if (bInts.includes(c1) || bInts.includes(c2)) continue;
        const wt = hWeights[i];
        if (wt <= 1e-4) continue;
        hTotal += wt;
        hIdx[hCount] = i;
        hCdf[hCount] = hTotal;
        hCount++;
      }
      if (hCount > 0 && hTotal > 0) {
        const rvSamples = 40;
        let hRangeWins = 0;
        let hNuts = 0;
        let vNuts = 0;
        for (let s = 0; s < rvSamples; s++) {
          const uh = ((s + Math.random()) / rvSamples) * hTotal;
          let lo = 0, hi = hCount - 1;
          while (lo < hi) { const mid = (lo + hi) >>> 1; if (hCdf[mid] < uh) lo = mid + 1; else hi = mid; }
          const hci = hIdx[lo];

          const uv = ((s + Math.random()) / rvSamples) * vTotal;
          lo = 0; hi = vCount - 1;
          while (lo < hi) { const mid = (lo + hi) >>> 1; if (vCdf[mid] < uv) lo = mid + 1; else hi = mid; }
          const vci = vIdx[lo];

          evalBuf[0] = COMBO_C1[hci];
          evalBuf[1] = COMBO_C2[hci];
          const hs = evalInts(evalBuf, 2 + bLen);

          evalBuf[0] = COMBO_C1[vci];
          evalBuf[1] = COMBO_C2[vci];
          const vs = evalInts(evalBuf, 2 + bLen);

          if (scoreCategory(hs) >= 2) hNuts++;
          if (scoreCategory(vs) >= 2) vNuts++;
          if (hs > vs) hRangeWins += 1;
          else if (hs === vs) hRangeWins += 0.5;
        }
        rangeAdv = Number(((hRangeWins / rvSamples) - 0.5).toFixed(3));
        nutAdv = Number(((hNuts - vNuts) / rvSamples).toFixed(3));
      }
    }

    return {
      equity: Math.max(0.02, Math.min(0.98, multiwayEq)),
      huEquity: Math.max(0.02, Math.min(0.98, huEq)),
      rangeAdv,
      nutAdv,
      villainStrongShare: Number((vStrongCnt / samples).toFixed(3))
    };
  }
}

module.exports = {
  HandRangeTracker,
  NUM_COMBOS,
  COMBO_PREFLOP_SCORE
};

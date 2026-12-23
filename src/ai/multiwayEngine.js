'use strict';

const { cardObjToInt } = require('./fastEval');

/**
 * Multiway Balancing Engine (Per-Seat 169-Class Range Tracker + Multiway Contraction + Sandwich Penalty)
 *
 * Memory & GC discipline:
 * - Each active opponent uses a compact Float32Array(169) (only 676 bytes per player!).
 * - Zero heap churn on hot paths.
 *
 * Strategic rules:
 * 1. Independent Bayesian narrowing per active opponent (Open/Call/Limp/3B/4B + Flop/Turn/River actions)
 * 2. Multiway C-Bet contraction: 2p=1.00, 3p=0.62, 4p=0.42, 5+p=0.28
 * 3. Relative Position: Closing Position (IP, 0 behind to act) vs Sandwich Position (players behind to act)
 * 4. Multiway Turn/River pure-air multi-barrel ban + elevated value thresholds
 */

const NUM_169 = 169;

// Map (hiRank 2..14, loRank 2..14, suited 0|1) -> canonical 0..168 index
// Upper triangle (r1 > r2): suited; Lower triangle (r1 < r2): offsuit; Diagonal: pairs
function handTo169Index(rHi, rLo, suited) {
  const i = 14 - rHi; // 0=A .. 12=2
  const j = 14 - rLo;
  if (i === j) return i * 13 + i;
  return suited ? (i * 13 + j) : (j * 13 + i);
}

// Precompute static 169 hand strength table (0..100) once at startup
const HAND169_SCORE = new Float32Array(NUM_169);
const HAND169_IS_PAIR = new Uint8Array(NUM_169);
const HAND169_IS_SC = new Uint8Array(NUM_169);
const HAND169_IS_WHEEL_A = new Uint8Array(NUM_169);

(function init169Meta() {
  for (let i = 0; i < 13; i++) {
    for (let j = 0; j < 13; j++) {
      const idx = i * 13 + j;
      const suited = j > i;
      const rHi = 14 - Math.min(i, j);
      const rLo = 14 - Math.max(i, j);
      const pair = i === j;
      const gap = pair ? 0 : (rHi - rLo - 1);
      HAND169_IS_PAIR[idx] = pair ? 1 : 0;
      HAND169_IS_SC[idx] = (!pair && suited && gap <= 1 && rLo >= 4 && rHi <= 11) ? 1 : 0;
      HAND169_IS_WHEEL_A[idx] = (!pair && suited && rHi === 14 && rLo <= 5) ? 1 : 0;
      let sc;
      if (pair) sc = 56 + ((rHi - 2) / 12) * 44;
      else {
        sc = rHi * 4.2 + rLo * 2.0 - 6;
        if (suited) sc += 8.0;
        if (gap === 0 && rLo >= 5) sc += 5.5;
        else if (gap === 1 && rLo >= 6) sc += 2.5;
        else if (gap >= 3 && rHi < 14) sc -= Math.min(10, gap * 2.2);
        if (rHi === 14 && suited && rLo <= 5) sc += 6.5;
      }
      HAND169_SCORE[idx] = Math.max(8, Math.min(100, sc));
    }
  }
})();

class MultiwayRangeBook {
  constructor() {
    this.seatRanges = new Map(); // seatId -> Float32Array(169)
    this.seatStrength = new Map(); // seatId -> scalar tightness estimate (0..1)
  }

  reset(seatIds) {
    this.seatRanges.clear();
    this.seatStrength.clear();
    if (Array.isArray(seatIds)) {
      for (let i = 0; i < seatIds.length; i++) this.ensureSeat(seatIds[i]);
    }
  }

  ensureSeat(seatId) {
    let arr = this.seatRanges.get(seatId);
    if (!arr) {
      arr = new Float32Array(NUM_169);
      arr.fill(1.0);
      this.seatRanges.set(seatId, arr);
      this.seatStrength.set(seatId, 0.45);
    }
    return arr;
  }

  updatePreflop(seatId, { pos = 'BTN', action = 'call', raiseCount = 0, effStackBB = 100 }) {
    const w = this.ensureSeat(seatId);
    const posCut = { UTG: 68, 'UTG+1': 65, MP: 61, LJ: 58, HJ: 56, CO: 49, BTN: 39, SB: 43, BB: 36 }[pos] || 52;
    const isDeep = effStackBB >= 180;
    let sumW = 0;
    let weightedSc = 0;

    for (let i = 0; i < NUM_169; i++) {
      if (w[i] <= 1e-4) continue;
      const sc = HAND169_SCORE[i];
      let m = 1.0;
      if (action === 'raise' || action === 'allin') {
        if (raiseCount >= 3) m = sc >= 90 ? 1.0 : (HAND169_IS_WHEEL_A[i] ? 0.45 : 0.06);
        else if (raiseCount === 2) m = sc >= posCut + 16 ? 1.0 : (HAND169_IS_WHEEL_A[i] || (isDeep && HAND169_IS_SC[i]) ? 0.50 : 0.08);
        else m = sc >= posCut ? 1.0 : (sc >= posCut - 6 ? 0.50 : 0.08);
      } else if (action === 'call') {
        if (raiseCount >= 2) m = sc >= 96 ? 0.35 : (sc >= 74 ? 1.0 : (isDeep && (HAND169_IS_PAIR[i] || HAND169_IS_SC[i]) ? 0.72 : 0.10));
        else if (raiseCount === 1) m = sc >= 92 ? 0.25 : (sc >= posCut - 8 ? 0.95 : (isDeep && (HAND169_IS_PAIR[i] || HAND169_IS_SC[i]) ? 0.80 : 0.14));
        else m = sc >= 90 ? 0.18 : (sc >= 40 ? 0.90 : 0.45); // limp
      } else if (action === 'check') {
        m = sc >= 84 ? 0.35 : 1.0;
      }
      w[i] *= m;
      sumW += w[i];
      weightedSc += w[i] * sc;
    }
    if (sumW > 0) {
      this.seatStrength.set(seatId, Number(((weightedSc / sumW) / 100).toFixed(3)));
    }
  }

  updatePostflop(seatId, { action = 'check', betRatio = 0.5, isRaise = false }) {
    const cur = this.seatStrength.get(seatId) || 0.50;
    let next = cur;
    if (action === 'raise' || action === 'allin') {
      next = Math.min(0.95, cur + (isRaise ? 0.18 : (betRatio >= 0.9 ? 0.14 : 0.08)));
    } else if (action === 'call') {
      next = Math.min(0.88, cur + (betRatio >= 0.75 ? 0.09 : 0.04));
    } else if (action === 'check') {
      next = Math.max(0.25, cur - 0.05);
    }
    this.seatStrength.set(seatId, Number(next.toFixed(3)));
  }

  /**
   * Compute combined multiway opponent pressure across all active opponents still in the pot.
   */
  getActiveOppsPressure(activeOppIds) {
    if (!Array.isArray(activeOppIds) || activeOppIds.length === 0) {
      return { avgOppStrength: 0.50, maxOppStrength: 0.50, count: 0 };
    }
    let sum = 0;
    let maxS = 0;
    for (let i = 0; i < activeOppIds.length; i++) {
      const s = this.seatStrength.get(activeOppIds[i]) || 0.50;
      sum += s;
      if (s > maxS) maxS = s;
    }
    return {
      avgOppStrength: Number((sum / activeOppIds.length).toFixed(3)),
      maxOppStrength: Number(maxS.toFixed(3)),
      count: activeOppIds.length
    };
  }
}

/**
 * Evaluate multiway pot balancing parameters, relative closing/sandwich position,
 * value threshold elevation, and bluff restrictions.
 */
function analyzeMultiwaySpot({
  activeOpps = 1,
  isIP = true,
  playersBehindToAct = 0,
  phase = 'flop',
  multiwayBook = null,
  activeOppIds = []
}) {
  const opps = Math.max(1, activeOpps || 1);
  const totalInPot = opps + 1;
  const isMultiway = totalInPot >= 3;

  // Exact C-bet contraction schedule: 2p=1.0, 3p=0.62, 4p=0.42, 5+p=0.28
  let cbetScale = 1.0;
  if (totalInPot === 3) cbetScale = 0.62;
  else if (totalInPot === 4) cbetScale = 0.42;
  else if (totalInPot >= 5) cbetScale = 0.28;

  // Closing position: IP AND nobody left to act behind us after we act
  const behind = Math.max(0, Number(playersBehindToAct) || 0);
  const isClosingPosition = isIP && behind === 0;
  const isSandwiched = isMultiway && (!isIP || behind > 0);

  // Value threshold elevation & call tightening in multiway + sandwich spots
  let valueThreshAdd = 0;
  let callReqAdd = 0;
  let semiBluffRaiseScale = 1.0;

  if (isMultiway) {
    valueThreshAdd += Math.min(0.14, (totalInPot - 2) * 0.05);
    callReqAdd += Math.min(0.08, (totalInPot - 2) * 0.025);
    semiBluffRaiseScale = totalInPot === 3 ? 0.55 : 0.25;
  }
  if (isSandwiched) {
    valueThreshAdd += 0.04;
    callReqAdd += 0.045;
    semiBluffRaiseScale *= 0.50;
  }

  // Strictly prohibit pure-air multi-street barrels on Turn/River against >=2 callers
  const banAirMultiBarrel = isMultiway && (phase === 'turn' || phase === 'river');

  const oppPressure = multiwayBook
    ? multiwayBook.getActiveOppsPressure(activeOppIds)
    : { avgOppStrength: 0.50, maxOppStrength: 0.50, count: opps };

  // If opponents' narrowed ranges in multiway are unusually strong, tighten value/call slightly
  if (isMultiway && oppPressure.maxOppStrength >= 0.72) {
    callReqAdd += 0.025;
  }

  const posDesc = !isMultiway
    ? (isIP ? '单挑后位(IP)' : '单挑前位(OOP)')
    : (isClosingPosition
      ? `${totalInPot}人池关门位(IP)`
      : `${totalInPot}人池夹心位(后方${behind}人待表态)`);

  return {
    totalInPot,
    isMultiway,
    cbetScale,
    isClosingPosition,
    isSandwiched,
    playersBehindToAct: behind,
    valueThreshAdd: Number(valueThreshAdd.toFixed(3)),
    callReqAdd: Number(callReqAdd.toFixed(3)),
    semiBluffRaiseScale: Number(semiBluffRaiseScale.toFixed(3)),
    banAirMultiBarrel,
    oppPressure,
    posDesc
  };
}

module.exports = {
  MultiwayRangeBook,
  analyzeMultiwaySpot,
  handTo169Index,
  HAND169_SCORE
};

'use strict';

const { cardObjToInt, VAL_TO_RANK_CHAR } = require('./fastEval');

/**
 * Multi-Depth Preflop GTO + Bounded Exploit Engine (15 BB to 500 BB)
 *
 * Fixes all legacy preflop bugs:
 * 1. Exact position calculation relative to active players (no dead-seat pollution)
 * 2. Exact spot classification: RFI / vsLimp / vsOpen / vs3Bet / vs4Bet / vsShove
 * 3. True 500 BB deep-stack calibration:
 *    - NEVER randomly 500BB blind-shoves QQ/AK/JJ preflop (uses 4-bet/5-bet sizing instead)
 *    - Elevates implied-odds suited connectors, suited wheel aces, and pocket pairs at 200-500BB
 *    - Tightens dominated offsuit broadways (KJo/QJo/ATo/A9o) against 3-bets at deep SPR
 * 4. Bounded exploit integration (wide vs nits, value-heavy iso vs stations, disciplined call-down vs maniacs)
 */

function canonicalHandKey(holeCards) {
  if (!Array.isArray(holeCards) || holeCards.length < 2) return '72o';
  const c0 = cardObjToInt(holeCards[0]);
  const c1 = cardObjToInt(holeCards[1]);
  if (c0 < 0 || c1 < 0) return '72o';
  const r0 = (c0 >> 2) + 2;
  const r1 = (c1 >> 2) + 2;
  const hi = Math.max(r0, r1);
  const lo = Math.min(r0, r1);
  const s0 = c0 & 3;
  const s1 = c1 & 3;
  if (hi === lo) return `${VAL_TO_RANK_CHAR[hi]}${VAL_TO_RANK_CHAR[lo]}`;
  return `${VAL_TO_RANK_CHAR[hi]}${VAL_TO_RANK_CHAR[lo]}${s0 === s1 ? 's' : 'o'}`;
}

function evaluatePreflopHand(holeCards) {
  if (!Array.isArray(holeCards) || holeCards.length < 2) {
    return { key: '72o', hi: 7, lo: 2, pair: false, suited: false, gap: 4, score: 15, eqVsATC: 0.34, isWheelBluff: false, isSuitedConn: false, isDominatedOff: false, isSetMine: false };
  }
  const c0 = cardObjToInt(holeCards[0]);
  const c1 = cardObjToInt(holeCards[1]);
  if (c0 < 0 || c1 < 0) {
    return { key: '72o', hi: 7, lo: 2, pair: false, suited: false, gap: 4, score: 15, eqVsATC: 0.34, isWheelBluff: false, isSuitedConn: false, isDominatedOff: false, isSetMine: false };
  }
  const r0 = (c0 >> 2) + 2;
  const r1 = (c1 >> 2) + 2;
  const hi = Math.max(r0, r1);
  const lo = Math.min(r0, r1);
  const pair = hi === lo;
  const suited = (c0 & 3) === (c1 & 3);
  const gap = pair ? 0 : (hi - lo - 1);
  const key = canonicalHandKey(holeCards);

  let score;
  if (pair) {
    score = 58 + ((hi - 2) / 12) * 42; // 22=58 .. AA=100
  } else {
    score = hi * 4.25 + lo * 2.05 - 5.5;
    if (suited) score += 8.2;
    if (hi === 14 && lo >= 12) score += 6.5;
    else if (hi === 14 && lo >= 10) score += 3.8;
    else if (hi === 13 && lo >= 11) score += 3.0;
    if (gap === 0 && lo >= 5) score += 5.8;
    else if (gap === 1 && lo >= 6) score += 2.6;
    else if (gap >= 3 && hi < 14) score -= Math.min(11, gap * 2.3);
    if (hi === 14 && suited && lo <= 5) score += 7.0;
    if (hi <= 9 && !suited && gap >= 2) score -= 6.5;
  }
  score = Math.max(8, Math.min(100, Number(score.toFixed(1))));

  let eqVsATC;
  if (pair) eqVsATC = 0.50 + ((hi - 2) / 12) * 0.35;
  else eqVsATC = 0.28 + (hi / 14) * 0.24 + (lo / 14) * 0.13 + (suited ? 0.032 : 0);
  eqVsATC = Math.max(0.30, Math.min(0.86, eqVsATC));

  const isWheelBluff = !pair && suited && hi === 14 && lo <= 5;
  const isSuitedConn = !pair && suited && gap <= 1 && lo >= 4 && hi <= 11;
  const isDominatedOff = !pair && !suited && (
    (hi === 14 && lo <= 10) ||
    (hi === 13 && lo <= 11) ||
    (hi === 12 && lo <= 11) ||
    (hi === 11 && lo <= 10)
  );
  const isSetMine = pair && hi <= 10;

  return { key, hi, lo, pair, suited, gap, score, eqVsATC, isWheelBluff, isSuitedConn, isDominatedOff, isSetMine };
}

function sampleActionMix(mix, allowFold = true) {
  const f = allowFold ? Math.max(0, mix.fold || 0) : 0;
  const c = Math.max(0, mix.call || 0);
  const r = Math.max(0, mix.raise || 0);
  const a = Math.max(0, mix.allin || 0);
  const total = f + c + r + a;
  if (total <= 0) return allowFold ? 'fold' : 'call';
  let roll = Math.random() * total;
  if (roll < f) return 'fold';
  roll -= f;
  if (roll < c) return 'call';
  roll -= c;
  if (roll < r) return 'raise';
  return 'allin';
}

function normalizeMix(mix, allowFold = true) {
  const f = allowFold ? Math.max(0, mix.fold || 0) : 0;
  const c = Math.max(0, mix.call || 0);
  const r = Math.max(0, mix.raise || 0);
  const a = Math.max(0, mix.allin || 0);
  const s = f + c + r + a || 1;
  const nf = Math.round((f / s) * 100);
  const nc = Math.round((c / s) * 100);
  const nr = Math.round((r / s) * 100);
  const na = Math.max(0, 100 - nf - nc - nr);
  return { fold: nf, call: nc, raise: nr, allin: na };
}

function decidePreflopV2(ctx) {
  const {
    holeCards, toCall = 0, pot = 300, bb = 200, chips = 100000, bet = 0, minRaise = 200,
    tableSize = 6, activeOpps = 1, pos = 'BTN', isIP = true, preflopRaiseCount = 0,
    effStackBB = 100, exProf = null, limpersInPot = 0, styleMod = null,
    roundChips, villainAllIn = false
  } = ctx;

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
  const raiseSizeBB = currentBet / _bb;
  const isDeep = _effBB >= 180;
  const isUltraDeep = _effBB >= 300;
  const isShort = _effBB <= 25;

  const ex = exProf || { archetype: 'balanced', maniacScore: 0, stationScore: 0, nitScore: 0, tag: '均衡型' };
  const sm = styleMod || { openMod: 0, bluffMod: 0, callMod: 0, valMod: 0 };

  const pf = evaluatePreflopHand(holeCards);
  let score = pf.score;

  // Depth-aware playability calibration (15BB..500BB)
  if (isShort) {
    if (pf.hi >= 13 || pf.pair) score += 4.5;
    if (pf.isSuitedConn) score -= 5.5;
  } else if (isDeep) {
    if (pf.isSuitedConn || pf.isWheelBluff || pf.isSetMine) score += (isUltraDeep ? 6.5 : 4.5);
    if (pf.isDominatedOff && (preflopRaiseCount >= 1 || activeOpps >= 2)) score -= (isUltraDeep ? 9.0 : 6.5);
  }

  // Exact Spot Classification (fixes BB facing 2BB min-raise bug!)
  const isFacingHugeShove = villainAllIn || _toCall >= chips * 0.55 || raiseSizeBB >= Math.max(18, _effBB * 0.35);
  let spot = 'RFI';
  if (isFacingHugeShove) spot = 'vsShove';
  else if (preflopRaiseCount >= 3) spot = 'vs4Bet';
  else if (preflopRaiseCount === 2) spot = 'vs3Bet';
  else if (preflopRaiseCount === 1) spot = 'vsOpen';
  else if (limpersInPot > 0) spot = 'vsLimp';
  else spot = 'RFI';

  // Position open thresholds (table-size calibrated up to 9-Max)
  const cutTable = tableSize <= 2
    ? { BTN: 38, SB: 38, BB: 46 }
    : (tableSize <= 4
      ? { UTG: 60, HJ: 60, CO: 54, BTN: 44, SB: 48, BB: 46 }
      : (tableSize <= 6
        ? { UTG: 69, 'UTG+1': 67, MP: 64, LJ: 62, HJ: 60, CO: 53, BTN: 43, SB: 47, BB: 45 }
        : { UTG: 73, 'UTG+1': 70, MP: 66, LJ: 63, HJ: 60, CO: 53, BTN: 43, SB: 47, BB: 45 }));

  let openCut = cutTable[pos] !== undefined ? cutTable[pos] : 56;
  const isStealPos = pos === 'BTN' || pos === 'SB';
  const nitStealWeight = isStealPos ? (tableSize <= 2 ? 15.5 : 12.0) : 7.5;
  openCut -= ex.nitScore * nitStealWeight; // aggressively steal blinds vs high-fold nits
  openCut -= ex.stationScore * 4.0;        // iso value wider vs stations
  openCut += (sm.openMod || 0) * 60;
  if (sm.tiltActive) openCut -= 3.2;       // Mild clamped tilt (+3%..+7% wider RFI, cools down automatically)

  let mix = { fold: 100, call: 0, raise: 0, allin: 0 };
  let targetRaiseTo = 0;
  let note = '';

  // ===================== SPOT 1: RFI / vsLimp =====================
  if (spot === 'RFI' || spot === 'vsLimp') {
    const isoCut = openCut + limpersInPot * 3.5;
    const isNitStealSizing = isStealPos && ex.nitScore >= 0.35 && limpersInPot === 0;
    if (_toCall === 0) {
      // BB free check or iso-raise vs limpers
      if (score >= isoCut + 4 && chips > _bb) {
        const isoMult = Math.min(5.5, 3.0 + limpersInPot * 1.0);
        targetRaiseTo = Math.min(maxTotal, Math.max(minRaiseTotal, _round(_bb * isoMult)));
        mix = { fold: 0, call: 15, raise: 85, allin: 0 };
        note = `${pos} 隔离加注 limper`;
      } else {
        mix = { fold: 0, call: 100, raise: 0, allin: 0 };
        note = `${pos} 免费看翻牌`;
      }
    } else if (_effBB <= 15 && score >= openCut + 1) {
      // Short-stack push/fold
      const shoveW = score >= openCut + 7 ? 90 : 60;
      mix = { fold: 100 - shoveW, call: 0, raise: 0, allin: shoveW };
      targetRaiseTo = maxTotal;
      note = `${Math.round(_effBB)}BB 短码推挤范围`;
    } else if (score >= isoCut + 4 && chips > _toCall) {
      const openMult = isNitStealSizing
        ? 2.15
        : ((isDeep ? 2.6 : (pos === 'BTN' || pos === 'CO' ? 2.3 : 2.5)) + limpersInPot * 0.9 + ex.stationScore * 0.6);
      targetRaiseTo = Math.min(maxTotal, Math.max(minRaiseTotal, _round(_bb * openMult)));
      mix = { fold: 0, call: 0, raise: 100, allin: 0 };
      note = isNitStealSizing
        ? `${pos} 位针对紧弱岩石低成本 2.15BB 宽偷盲(${pf.key})`
        : `${pos} 位 ${Math.round(_effBB)}BB 标准开池(${pf.key})`;
    } else if (score >= isoCut - 3 && chips > _toCall) {
      const rPct = Math.round(35 + (score - (isoCut - 3)) * 8);
      const cPct = (pos === 'SB' || (limpersInPot > 0 && isIP && isDeep)) ? Math.min(40, 100 - rPct) : 0;
      const edgeMult = isNitStealSizing ? 2.15 : (pos === 'SB' ? 3.0 : 2.5);
      targetRaiseTo = Math.min(maxTotal, Math.max(minRaiseTotal, _round(_bb * edgeMult)));
      mix = { fold: Math.max(0, 100 - rPct - cPct), call: cPct, raise: rPct, allin: 0 };
      note = `${pos} 位边缘混合开池(${pf.key})`;
    } else if (pos === 'SB' && _toCall <= _bb * 0.6 && score >= 44) {
      mix = { fold: 25, call: 75, raise: 0, allin: 0 };
      note = `SB 半盲高赔率补齐(${pf.key})`;
    } else {
      mix = { fold: 100, call: 0, raise: 0, allin: 0 };
      note = `${pos} 位纪律弃牌(${pf.key})`;
    }
  }

  // ===================== SPOT 2: vsOpen (Facing 1 Raise) =====================
  else if (spot === 'vsOpen') {
    const val3BCut = (tableSize <= 2 ? 75 : (isIP ? 82 : 84)) - ex.maniacScore * 5 - ex.nitScore * 3 + (sm.valMod || 0) * 50 - (sm.tiltActive ? 2.5 : 0);
    const callCut = (pos === 'BB' && raiseSizeBB <= 3.5)
      ? (tableSize <= 2 ? 36 : 47)
      : (isIP ? 58 : 65);
    const sizePenalty = Math.max(0, (raiseSizeBB - 3.0) * 2.8);
    const effCallCut = callCut + sizePenalty - ex.stationScore * 4 - ex.maniacScore * 5;
    const threeBetMult = isIP ? (isDeep ? 3.1 : 3.0) : (isDeep ? 4.0 : 3.6);
    targetRaiseTo = Math.min(maxTotal, Math.max(minRaiseTotal, _round(currentBet * threeBetMult)));

    if (score >= val3BCut && chips > _toCall) {
      // Deep stacks: NEVER random shove vs an open! Always 3-bet raise!
      const canJam = _effBB <= 24;
      mix = canJam ? { fold: 0, call: 10, raise: 30, allin: 60 } : { fold: 0, call: score >= 94 ? 8 : 18, raise: score >= 94 ? 92 : 82, allin: 0 };
      note = `面对 ${raiseSizeBB.toFixed(1)}BB 开池，强牌价值 3-Bet(${pf.key})`;
    } else if ((pf.isWheelBluff || (isDeep && pf.isSuitedConn)) && (isIP || pos === 'BB' || pos === 'SB') && raiseSizeBB <= 4.0 && ex.stationScore < 0.35 && chips > _toCall * 3) {
      // Polarized GTO 3-Bet bluff mix (blocked AA/AK or deep playable SC)
      const b3 = Math.min(72, (pf.isWheelBluff ? 60 : 32) + (sm.tiltActive ? 7 : 0));
      mix = { fold: 10, call: 90 - b3, raise: b3, allin: 0 };
      note = `${Math.round(_effBB)}BB 极化 3-Bet 轻诈唬/跟注混合(${pf.key})`;
    } else if (pf.isSetMine && _effBB >= 40 && _toCall <= chips * 0.06 && raiseSizeBB <= 5.0) {
      mix = { fold: 5, call: 90, raise: 5, allin: 0 };
      note = `深码(${Math.round(_effBB)}BB) 暗三高隐含赔率跟注(${pf.key})`;
    } else if (score >= effCallCut) {
      mix = { fold: 10, call: 82, raise: 8, allin: 0 };
      note = `${pos} 面对 ${raiseSizeBB.toFixed(1)}BB 开池标准防守跟注(${pf.key})`;
    } else if (score >= effCallCut - 5 && pos === 'BB' && potOdds <= 0.34) {
      mix = { fold: 45, call: 55, raise: 0, allin: 0 };
      note = `BB 赔率边缘防守混合(${pf.key})`;
    } else {
      mix = { fold: 100, call: 0, raise: 0, allin: 0 };
      note = `面对 ${raiseSizeBB.toFixed(1)}BB 加注纪律弃牌(${pf.key})`;
    }
  }

  // ===================== SPOT 3: vs3Bet =====================
  else if (spot === 'vs3Bet') {
    const fourBetTo = Math.min(maxTotal, Math.max(minRaiseTotal, _round(currentBet * (isIP ? 2.35 : 2.65))));
    targetRaiseTo = fourBetTo;

    if (score >= 95 && chips > _toCall) {
      // AA, KK (and AKs at <=100BB): at 500BB NEVER blind-jam 500BB; raise to 2.4-2.6x 4-Bet!
      mix = _effBB <= 45 ? { fold: 0, call: 5, raise: 25, allin: 70 } : { fold: 0, call: 15, raise: 85, allin: 0 };
      note = `顶级牌面对 3-Bet 价值 4-Bet(${pf.key}·${Math.round(_effBB)}BB)`;
    } else if (score >= 88 && chips > _toCall) {
      // QQ, JJ, AKo: at 500BB mix 4-bet & flat call (0% 500BB shove!)
      mix = _effBB <= 35 ? { fold: 0, call: 20, raise: 20, allin: 60 } : { fold: 0, call: isDeep ? 58 : 45, raise: isDeep ? 42 : 55, allin: 0 };
      note = `强牌面对 3-Bet 控池/4-Bet 混合(${pf.key})`;
    } else if (pf.isWheelBluff && _effBB >= 60 && ex.stationScore < 0.30 && chips > _toCall * 3) {
      mix = { fold: 35, call: 30, raise: 35, allin: 0 };
      note = `A小同花阻断 AA/AK，轻 4-Bet 诈唬混合(${pf.key})`;
    } else if (pf.isDominatedOff && isDeep && ex.maniacScore < 0.35) {
      mix = { fold: 95, call: 5, raise: 0, allin: 0 };
      note = `深码面对 3-Bet 弃掉被支配杂色高张(${pf.key})`;
    } else if ((score >= (isIP ? 73 : 78) || (isDeep && (pf.pair || pf.isSuitedConn) && _toCall <= chips * 0.08)) && raiseSizeBB <= 16) {
      mix = { fold: 20, call: 80, raise: 0, allin: 0 };
      note = `深码跟注 3-Bet 博取翻后隐含赔率(${pf.key})`;
    } else {
      mix = { fold: 100, call: 0, raise: 0, allin: 0 };
      note = `面对 3-Bet 纪律弃牌(${pf.key})`;
    }
  }

  // ===================== SPOT 4: vs4Bet =====================
  else if (spot === 'vs4Bet') {
    const fiveBetTo = Math.min(maxTotal, Math.max(minRaiseTotal, _round(currentBet * 2.2)));
    targetRaiseTo = isUltraDeep ? fiveBetTo : maxTotal;

    if (pf.key === 'AA' || pf.key === 'KK') {
      // Even at 500BB, AA/KK can 5-bet value (or jam <= 150BB)
      mix = _effBB <= 150 ? { fold: 0, call: 15, raise: 0, allin: 85 } : { fold: 0, call: 30, raise: 65, allin: 5 };
      note = `面对 4-Bet 持 ${pf.key} 强力反击/慢打混合`;
    } else if (pf.key === 'QQ' || pf.key === 'AKs') {
      // At 500BB, QQ/AKs mostly flat 4-bet instead of committing 500BB preflop!
      mix = _effBB <= 110 ? { fold: 5, call: 40, raise: 0, allin: 55 } : { fold: 12, call: 76, raise: 12, allin: 0 };
      note = `超深码(${Math.round(_effBB)}BB) 面对 4-Bet 用 ${pf.key} 跟注控池而非盲推`;
    } else if ((pf.key === 'AKo' || pf.key === 'JJ' || (isDeep && pf.suited && pf.hi >= 12 && pf.lo >= 10)) && _toCall <= chips * 0.14) {
      mix = { fold: 45, call: 55, raise: 0, allin: 0 };
      note = `面对 4-Bet 边缘跟注(${pf.key})`;
    } else {
      mix = { fold: 100, call: 0, raise: 0, allin: 0 };
      note = `面对 4-Bet 纪律弃牌(${pf.key})`;
    }
  }

  // ===================== SPOT 5: vsShove (Huge Preflop Jam) =====================
  else {
    // Require AA/KK (and QQ/AKs vs maniac or shorter stacks) at 500BB!
    if (ex.maniacScore >= 0.35) {
      const estEq = pf.eqVsATC * (0.76 + 0.24 * ex.maniacScore) - (activeOpps >= 2 ? 0.04 : 0);
      const req = potOdds + 0.03;
      if (estEq >= req) {
        mix = { fold: 0, call: 100, raise: 0, allin: 0 };
        note = `面对【${ex.tag}】大额全下，估算胜率 ${Math.round(estEq * 100)}% > 赔率 ${Math.round(potOdds * 100)}%，有界抓鸡跟注`;
      } else {
        mix = { fold: 100, call: 0, raise: 0, allin: 0 };
        note = `面对全下胜率不足，等待强牌抓鸡`;
      }
    } else {
      let callScoreReq = 96.5; // 500BB default: AA/KK only!
      if (_effBB <= 15) callScoreReq = 64;
      else if (_effBB <= 28) callScoreReq = 75;
      else if (_effBB <= 55) callScoreReq = 85;
      else if (_effBB <= 110) callScoreReq = 91;
      else if (_effBB <= 220) callScoreReq = 94.5;

      if (score >= callScoreReq) {
        mix = { fold: 0, call: 100, raise: 0, allin: 0 };
        note = `面对 ${Math.round(raiseSizeBB)}BB 翻前全下(有效 ${Math.round(_effBB)}BB)，持 ${pf.key} 强牌接战`;
      } else {
        mix = { fold: 100, call: 0, raise: 0, allin: 0 };
        note = `超深码(${Math.round(_effBB)}BB) 面对 ${Math.round(raiseSizeBB)}BB 全下，严格纪律弃牌(${pf.key})`;
      }
    }
  }

  const normMix = normalizeMix(mix, _toCall > 0);
  let picked = sampleActionMix(normMix, _toCall > 0);

  if (picked === 'raise' && chips <= _toCall + (minRaise || _bb) * 0.5) {
    picked = 'allin';
  }
  if (picked === 'call' && _toCall === 0) picked = 'check';
  if (picked === 'call' && _toCall >= chips) picked = 'allin';
  if (picked === 'fold' && _toCall === 0) picked = 'check';

  const finalRaiseTo = picked === 'allin'
    ? maxTotal
    : (picked === 'raise' ? Math.min(maxTotal, Math.max(minRaiseTotal, targetRaiseTo || minRaiseTotal)) : 0);

  return {
    action: picked,
    raiseTo: finalRaiseTo,
    realizedEq: Number((pf.eqVsATC).toFixed(3)),
    evDiffBB: picked === 'fold' ? 0 : Number(((score - 55) * 0.08).toFixed(1)),
    foldEq: picked === 'raise' || picked === 'allin' ? 0.42 : 0,
    spr,
    spot,
    handKey: pf.key,
    mix: normMix,
    summary: `[V2翻前·${spot}·${Math.round(_effBB)}BB] ${note}（剥削:${ex.tag}）。`
  };
}

module.exports = {
  canonicalHandKey,
  evaluatePreflopHand,
  decidePreflopV2
};

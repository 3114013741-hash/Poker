'use strict';

const { cardObjToInt, VAL_TO_RANK_CHAR, fastMonteCarloEquity } = require('./fastEval');

// Cached equity of each of the 169 starting hands vs ONE random hand (lazy Monte-Carlo, computed once per process)
const _eqRandomCache = new Map();
function equityVsRandomHand(holeCards, key) {
  let v = _eqRandomCache.get(key);
  if (v === undefined) {
    v = fastMonteCarloEquity(holeCards, [], 1, 2400);
    _eqRandomCache.set(key, v);
  }
  return v;
}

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
 *    - Supports pot-odds multiway overcalling (e.g. 43s/54s/65s) and balanced IP flatting ranges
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
  const isMttShort = _effBB <= 42;
  const isHU = tableSize <= 2;

  const ex = exProf || { archetype: 'balanced', maniacScore: 0, stationScore: 0, nitScore: 0, light3BetScore: 0, villain3BetEst: isHU ? 0.14 : 0.085, tag: '均衡型' };
  const light3B = Math.max(0, Math.min(1, Number(ex.light3BetScore) || 0));
  const sm = styleMod || { openMod: 0, bluffMod: 0, callMod: 0, valMod: 0 };

  const pf = evaluatePreflopHand(holeCards);
  let score = pf.score;

  // Helpers for exact GTO hand groups (light 4-bet blockers, suited broadways, suited aces, speculative connectors)
  const isSuitedAce = !pf.pair && pf.suited && pf.hi === 14;
  const isSuitedBroadway = !pf.pair && pf.suited && pf.hi >= 11 && pf.lo >= 9;
  const isLowSuitedConn = !pf.pair && pf.suited && (
    (pf.gap === 0 && pf.lo >= 3 && pf.hi <= 8) || // 43s, 54s, 65s, 76s, 87s
    (pf.gap === 1 && pf.lo >= 3 && pf.hi <= 8)    // 53s, 64s, 75s, 86s
  );
  const isSpecPlayable = pf.isSuitedConn || isLowSuitedConn || pf.isWheelBluff || pf.isSetMine;
  const isLight4BetBlocker = pf.isWheelBluff || pf.key === 'KJo' || pf.key === 'QJo' || pf.key === 'KQo' || pf.key === 'AJo' || pf.key === 'ATo';
  const isSqueezeBluffSuited = pf.isWheelBluff || (pf.suited && (
    (pf.hi === 13 && pf.lo >= 9) ||
    (pf.hi === 12 && pf.lo >= 9) ||
    (pf.hi === 11 && pf.lo >= 9) ||
    (pf.hi === 10 && pf.lo >= 8) ||
    (pf.gap === 0 && pf.lo >= 6 && pf.hi <= 10)
  ));

  // Depth-aware playability calibration (15BB..500BB)
  if (isShort) {
    if (pf.hi >= 13 || pf.pair) score += 4.5;
    if (pf.isSuitedConn) score -= 5.5;
  } else if (isDeep) {
    if (pf.isSuitedConn || pf.isWheelBluff || pf.isSetMine) score += (isUltraDeep ? 6.5 : 4.5);
    if (pf.isDominatedOff && (preflopRaiseCount >= 1 || activeOpps >= 2) && !isHU) score -= (isUltraDeep ? 8.0 : 5.5);
  }

  // Exact Spot Classification (fixes BB facing 2BB min-raise bug!)
  const isFacingHugeShove = villainAllIn || _toCall >= chips * 0.55 || raiseSizeBB >= Math.max(22, _effBB * 0.35);
  const shoveManiacOn = !!(ex.pfShoveMania && _toCall > 0 && (villainAllIn || isFacingHugeShove));
  let spot = 'RFI';
  if (isFacingHugeShove) spot = 'vsShove';
  else if (preflopRaiseCount >= 3) spot = 'vs4Bet';
  else if (preflopRaiseCount === 2) spot = 'vs3Bet';
  else if (preflopRaiseCount === 1) spot = 'vsOpen';
  else if (limpersInPot > 0) spot = 'vsLimp';
  else spot = 'RFI';

  // Position open thresholds (table-size calibrated up to 9-Max)
  const cutTable = isHU
    ? { BTN: 38, SB: 38, BB: 46 }
    : (tableSize <= 4
      ? { UTG: 58, HJ: 58, CO: 52, BTN: 42, SB: 46, BB: 46 }
      : (tableSize <= 6
        ? { UTG: 66, 'UTG+1': 64, MP: 61, LJ: 59, HJ: 57, CO: 51, BTN: 42, SB: 46, BB: 45 }
        : { UTG: 70, 'UTG+1': 67, MP: 63, LJ: 60, HJ: 57, CO: 51, BTN: 42, SB: 46, BB: 45 }));

  let openCut = cutTable[pos] !== undefined ? cutTable[pos] : 56;
  const isStealPos = pos === 'BTN' || pos === 'SB';
  const nitStealWeight = isStealPos ? (isHU ? 15.5 : 12.0) : 7.5;
  openCut -= ex.nitScore * nitStealWeight; // aggressively steal blinds vs high-fold nits
  openCut -= ex.stationScore * 4.0;        // iso value wider vs stations
  openCut += (sm.openMod || 0) * 60;
  if (sm.tiltActive) openCut -= 3.2;       // Mild clamped tilt (+3%..+7% wider RFI, cools down automatically)

  let mix = { fold: 100, call: 0, raise: 0, allin: 0 };
  let targetRaiseTo = 0;
  let note = '';
  let v3Tag = '';

  // ===================== SPOT 1: RFI / vsLimp (Iso-Raise + Deep Multiway Over-Limp Odds) =====================
  if (spot === 'RFI' || spot === 'vsLimp') {
    const isNitStealSizing = isStealPos && ex.nitScore >= 0.35 && limpersInPot === 0;
    const isLimpSpot = limpersInPot > 0;
    // Iso-Raise sizing: 3.5BB + 1BB*limpers IP, 4.5BB + 1BB*limpers OOP
    const isoMult = Math.min(8.5, (isIP ? 3.5 : 4.5) + limpersInPot * 1.0);
    const isoCut = openCut + limpersInPot * 1.8;

    if (_toCall === 0) {
      // BB free check or Iso-Raise vs limpers
      if (score >= (isLimpSpot ? isoCut + 2 : openCut + 4) && chips > _bb) {
        targetRaiseTo = Math.min(maxTotal, Math.max(minRaiseTotal, _round(_bb * isoMult)));
        mix = { fold: 0, call: 12, raise: 88, allin: 0 };
        v3Tag = 'iso_raise';
        note = `${pos} 隔离加注 ${limpersInPot} 名平跟者至 ${isoMult.toFixed(1)}BB(${pf.key})`;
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
    } else if (isLimpSpot) {
      // Iso-Raise strong hands, allow profitable over-limping with speculative implied-odds hands in multiway/deep pots
      if (score >= isoCut + 1 && chips > _toCall) {
        targetRaiseTo = Math.min(maxTotal, Math.max(minRaiseTotal, _round(_bb * isoMult)));
        const overLimpShare = (pf.pair && pf.hi <= 7 && isIP && _effBB >= 100 && limpersInPot >= 2) ? 35 : 0;
        mix = { fold: 0, call: overLimpShare, raise: 100 - overLimpShare, allin: 0 };
        v3Tag = overLimpShare > 0 ? 'deep_overlimp_mix' : 'iso_raise';
        note = overLimpShare > 0
          ? `${pos} 面对多名平跟者混合隔离/跟入挖暗三(${pf.key})`
          : `${pos} 隔离加注至 ${isoMult.toFixed(1)}BB 抢占主动权(${pf.key})`;
      } else if (score >= isoCut - 4 && chips > _toCall && (isIP || pf.isSuitedConn || pf.pair)) {
        const rPct = isIP ? 65 : 50;
        targetRaiseTo = Math.min(maxTotal, Math.max(minRaiseTotal, _round(_bb * isoMult)));
        const cPct = (pos === 'SB' && _toCall <= _bb * 0.6)
          ? (100 - rPct)
          : ((isSpecPlayable && isIP && _effBB >= 80) ? (100 - rPct) : 0);
        mix = { fold: Math.max(0, 100 - rPct - cPct), call: cPct, raise: rPct, allin: 0 };
        v3Tag = 'iso_raise';
        note = `${pos} 混合隔离加注/平跟入池(${pf.key})`;
      } else if (isSpecPlayable && _effBB >= 80 && potOdds <= 0.30 && (isIP || (pos === 'SB' && _toCall <= _bb * 0.6))) {
        const cPct = (limpersInPot >= 2 || potOdds <= 0.22 || isDeep) ? 80 : 62;
        const rPct = (isIP && (pf.isWheelBluff || pf.isSuitedConn)) ? 12 : 0;
        targetRaiseTo = Math.min(maxTotal, Math.max(minRaiseTotal, _round(_bb * isoMult)));
        mix = { fold: Math.max(0, 100 - cPct - rPct), call: cPct, raise: rPct, allin: 0 };
        v3Tag = 'pot_odds_overlimp';
        note = `${pos} 多人溜入赔率合适(${Math.round(potOdds * 100)}%)，投机牌高隐含赔率跟入(${pf.key})`;
      } else if (pos === 'SB' && _toCall <= _bb * 0.6 && (pf.suited || pf.pair) && score >= 42) {
        mix = { fold: 30, call: 70, raise: 0, allin: 0 };
        note = `SB 半盲高赔率补齐(${pf.key})`;
      } else {
        mix = { fold: 100, call: 0, raise: 0, allin: 0 };
        note = `面对平跟者缺乏赔率与可玩性，纪律弃牌(${pf.key})`;
      }
    } else if (score >= openCut + 3 && chips > _toCall) {
      const openMult = isNitStealSizing
        ? 2.15
        : ((isDeep ? 2.6 : (pos === 'BTN' || pos === 'CO' ? 2.3 : 2.5)) + ex.stationScore * 0.6);
      targetRaiseTo = Math.min(maxTotal, Math.max(minRaiseTotal, _round(_bb * openMult)));
      mix = { fold: 0, call: 0, raise: 100, allin: 0 };
      note = isNitStealSizing
        ? `${pos} 位针对紧弱岩石低成本 2.15BB 宽偷盲(${pf.key})`
        : `${pos} 位 ${Math.round(_effBB)}BB 标准开池(${pf.key})`;
    } else if (score >= openCut - 3 && chips > _toCall) {
      const rPct = Math.round(40 + (score - (openCut - 3)) * 9);
      const cPct = (pos === 'SB' && _toCall <= _bb * 0.6) ? Math.min(30, 100 - rPct) : 0;
      const edgeMult = isNitStealSizing ? 2.15 : (pos === 'SB' ? 3.0 : 2.5);
      targetRaiseTo = Math.min(maxTotal, Math.max(minRaiseTotal, _round(_bb * edgeMult)));
      mix = { fold: Math.max(0, 100 - rPct - cPct), call: cPct, raise: rPct, allin: 0 };
      note = `${pos} 位边缘混合开池(${pf.key})`;
    } else if (pos === 'SB' && _toCall <= _bb * 0.6 && score >= 46 && (pf.suited || pf.pair || isLowSuitedConn)) {
      mix = { fold: 40, call: 60, raise: 0, allin: 0 };
      note = `SB 半盲高赔率补齐(${pf.key})`;
    } else {
      mix = { fold: 100, call: 0, raise: 0, allin: 0 };
      note = `${pos} 位纪律弃牌(${pf.key})`;
    }
  }

  // ===================== SPOT 2: vsOpen (Balanced Cold-Call + Multiway Pot-Odds Overcall + Polarized 3-Bet) =====================
  else if (spot === 'vsOpen') {
    const isSqueeze = !isHU && activeOpps >= 2 && _pot >= _bb * (raiseSizeBB + 2.0);
    const callersBehindPot = isSqueeze ? Math.max(1, Math.min(3, Math.round((_pot / _bb - raiseSizeBB - 1.5) / Math.max(1.5, raiseSizeBB)))) : 0;
    const hasDeadMoney = callersBehindPot >= 1;
    const isNonBB = !isHU && pos !== 'BB';

    // Sizing: IP 3.0x, OOP 4.0x, Squeeze +0.9x per cold-caller
    const threeBetMult = (isIP ? (isDeep ? 3.1 : 3.0) : (isDeep ? 4.0 : 3.7)) + callersBehindPot * 0.9;
    targetRaiseTo = Math.min(maxTotal, Math.max(minRaiseTotal, _round(currentBet * threeBetMult)));

    if (isNonBB) {
      // Non-BB (HJ/CO/BTN/SB): balanced 3-Bet + IP cold-calling + multiway pot-odds overcalling!
      const pos3BShift = pos === 'BTN' ? -2.0 : (pos === 'CO' ? -0.5 : (pos === 'SB' ? 0.0 : 2.0));
      const val3BCut = 76.0 + pos3BShift + (isSqueeze ? 1.5 : 0) - ex.maniacScore * 4.5 - ex.nitScore * 2.0 + (sm.valMod || 0) * 40 - (sm.tiltActive ? 2.5 : 0);
      const sizePen = Math.max(0, (raiseSizeBB - 3.0) * 2.4);

      const goodOvercallOdds = hasDeadMoney && potOdds <= 0.31 && raiseSizeBB <= 5.5 && _toCall <= chips * 0.06;
      const greatOvercallOdds = (hasDeadMoney && potOdds <= 0.26 && raiseSizeBB <= 5.5) || (callersBehindPot >= 2 && potOdds <= 0.31);
      const deepImplied = _effBB >= 100 && _toCall <= chips * 0.05 && raiseSizeBB <= 4.2;
      const ultraDeepImplied = _effBB >= 180 && _toCall <= chips * 0.04 && raiseSizeBB <= 4.8;
      const isSmallMidPair = pf.pair && pf.hi <= 8;

      // 1. Value 3-Bet + Balanced Flat-Call Mix (protects flatting range & stops deep 55-88 from blindly 3-betting!)
      if (score >= val3BCut && !isSmallMidPair && chips > _toCall && raiseSizeBB <= 7.0) {
        const canJam = _effBB <= 22;
        if (canJam) {
          mix = { fold: 0, call: 5, raise: 25, allin: 70 };
          v3Tag = isSqueeze ? 'squeeze_3bet' : 'value_3bet';
          note = `${pos} 短码强牌面对开池全下反击(${pf.key})`;
        } else if (score >= 92) {
          // AA/KK/QQ/AKs: mostly 3-Bet/Squeeze, small IP trap at ultra-deep
          const trapShare = (isIP && !isSqueeze && isUltraDeep && raiseSizeBB <= 3.5) ? 12 : 0;
          mix = { fold: 0, call: trapShare, raise: 100 - trapShare, allin: 0 };
          v3Tag = isSqueeze ? 'squeeze_3bet' : 'value_3bet';
          note = isSqueeze
            ? `${pos} 顶级牌主动 3-Bet 挤压抢回主动权(${pf.key})`
            : `${pos} 顶级牌主动价值 3-Bet(${pf.key})`;
        } else {
          // Strong playable hands (AQs, AJs, KQs, JJ, TT, 99): mix flat-calls IP to keep range balanced & uncapped
          let flatShare = 0;
          if (isIP && raiseSizeBB <= 4.2) {
            if (!isSqueeze) flatShare = isDeep ? 42 : 32;
            else if (goodOvercallOdds) flatShare = 28;
            else flatShare = 18;
          } else if (goodOvercallOdds && pf.suited) {
            flatShare = 25;
          }
          if (ex.maniacScore >= 0.40) flatShare = Math.max(0, flatShare - 15);
          mix = { fold: 0, call: flatShare, raise: 100 - flatShare, allin: 0 };
          v3Tag = isSqueeze ? 'squeeze_3bet' : 'balanced_3bet_flat';
          note = flatShare >= 25
            ? `${pos} 强牌混合平跟/3-Bet 平衡范围，防平跟范围封顶(${pf.key})`
            : (isSqueeze ? `${pos} 强牌主动 3-Bet 挤压(${pf.key})` : `${pos} 主动价值 3-Bet(${pf.key})`);
        }
      }
      // 2. Multiway Pot-Odds Overcall (dead money already in pot -> profitable call with 43s/54s/65s/suited connectors/wheels!)
      else if (goodOvercallOdds && (isLowSuitedConn || pf.isSuitedConn || pf.isWheelBluff) && (isIP || (pos === 'SB' && greatOvercallOdds))) {
        const isPureLowSpec = isLowSuitedConn && !isSqueezeBluffSuited;
        const canSqz = ex.stationScore < 0.35 && chips > _toCall * 3 && raiseSizeBB <= 4.2;
        const sqzPct = canSqz
          ? (pf.isWheelBluff ? 32 : (isPureLowSpec ? (isIP ? 10 : 5) : (isIP ? 24 : 18)))
          : 0;
        const baseCall = (greatOvercallOdds || isDeep) ? 76 : 64;
        const callPct = Math.min(100 - sqzPct, isPureLowSpec ? baseCall : Math.max(52, baseCall - 10));
        mix = { fold: Math.max(0, 100 - callPct - sqzPct), call: callPct, raise: sqzPct, allin: 0 };
        v3Tag = 'pot_odds_overcall';
        note = `${pos} 多人底池赔率合适(${Math.round(potOdds * 100)}%)且深码隐含赔率高，投机牌平跟入池(${pf.key})`;
      }
      // 3. Pocket Pairs Set-Mining & Balanced Mid-Pair Flat (works both HU and Multiway Overcall!)
      else if (pf.isSetMine && _effBB >= 40 && _toCall <= chips * 0.06 && raiseSizeBB <= 4.8 && (isIP || (goodOvercallOdds && _effBB >= 75))) {
        const isMidPair = pf.hi >= 7;
        const rPct = (isMidPair && !isSqueeze && raiseSizeBB <= 3.5) ? (isDeep ? 22 : 30) : (isIP && !isSqueeze && isMidPair ? 15 : 8);
        const cPct = (goodOvercallOdds || isDeep || isMidPair) ? Math.min(86, 100 - rPct - 4) : 72;
        mix = { fold: Math.max(0, 100 - cPct - rPct), call: cPct, raise: rPct, allin: 0 };
        v3Tag = hasDeadMoney ? 'multiway_set_mine' : 'balanced_pair_flat';
        note = hasDeadMoney
          ? `${pos} 多人底池赔率合适(${Math.round(potOdds * 100)}%)，口袋对跟注挖暗三(${pf.key})`
          : `${pos} 有位置高隐含赔率口袋对平跟/混合 3-Bet(${pf.key})`;
      }
      // 4. Polarized Suited 3-Bet / Balanced Flat Mix (A5s-A2s, KTs, QJs, JTs, T9s, 98s, 76s)
      else if (isSqueezeBluffSuited && raiseSizeBB <= 4.5 && ex.stationScore < 0.35 && chips > _toCall * 3) {
        if (isIP && !isSqueeze && deepImplied && raiseSizeBB <= 3.8) {
          // Deep IP balanced mix instead of pure 3-bet or fold
          const b3 = pf.isWheelBluff
            ? Math.min(54, Math.round(44 - sizePen * 2 + ex.nitScore * 12))
            : Math.min(40, Math.round((pos === 'BTN' ? 32 : 28) - sizePen * 2 + ex.nitScore * 10));
          const flatP = pf.isWheelBluff
            ? Math.min(46, 92 - b3)
            : Math.min(62, (pos === 'BTN' ? 94 : 84) - b3);
          mix = { fold: Math.max(0, 100 - b3 - flatP), call: flatP, raise: b3, allin: 0 };
          v3Tag = 'balanced_suited_mix';
          note = `${pos} 深码有位置平衡平跟与 3-Bet 阻断混合(${pf.key})`;
        } else {
          const base3B = pf.isWheelBluff ? 56 : (isIP ? 42 : (pos === 'SB' ? 42 : 28));
          const b3 = Math.max(16, Math.min(68, Math.round(base3B - sizePen * 3 + (ex.nitScore * 14) + (sm.tiltActive ? 6 : 0))));
          const flatP = (isIP && raiseSizeBB <= 3.6 && (pf.isSuitedConn || isSuitedBroadway)) ? Math.min(40, 100 - b3) : 0;
          mix = { fold: Math.max(0, 100 - b3 - flatP), call: flatP, raise: b3, allin: 0 };
          v3Tag = isSqueeze ? 'squeeze_3bet' : 'bluff_3bet';
          note = isSqueeze
            ? `${pos} 借同花阻断牌轻度挤压 3-Bet(${pf.key})`
            : `${pos} 同花阻断牌混合 3-Bet/跟注(${pf.key})`;
        }
      }
      // 5. Deep-Stack IP Speculative Suited Connectors Balance (43s, 54s, 65s, 53s, 64s, 75s on BTN/CO)
      else if ((isLowSuitedConn || pf.isSuitedConn) && isIP && deepImplied && raiseSizeBB <= 3.8 && (pos === 'BTN' || ultraDeepImplied)) {
        const isTrueConn = pf.gap === 0;
        let callP = pos === 'BTN'
          ? (isTrueConn ? (isUltraDeep ? 64 : 52) : (isUltraDeep ? 46 : 34))
          : (isTrueConn ? 42 : 24);
        if (potOdds <= 0.34) callP += 8;
        const rP = (pos === 'BTN' && isTrueConn && ex.stationScore < 0.35 && chips > _toCall * 3) ? 14 : 6;
        callP = Math.min(callP, 100 - rP);
        mix = { fold: Math.max(0, 100 - callP - rP), call: callP, raise: rP, allin: 0 };
        v3Tag = 'deep_board_coverage_flat';
        note = `${pos} 深码有位置平跟投机同花连张，平衡范围并增强低牌面覆盖(${pf.key})`;
      }
      // 6. Balanced BTN / CO Strong Playable Flat & 3-Bet Mix (works both HU and Multiway)
      else if ((pos === 'BTN' || pos === 'CO') && score >= (pos === 'BTN' ? 60 : 65) + sizePen && raiseSizeBB <= 4.0 && !pf.isDominatedOff) {
        const rPct = isSqueeze ? 28 : 22;
        const cPct = hasDeadMoney ? 64 : (pos === 'BTN' ? 66 : 56);
        mix = { fold: Math.max(0, 100 - cPct - rPct), call: Math.min(cPct, 100 - rPct), raise: rPct, allin: 0 };
        v3Tag = hasDeadMoney ? 'pot_odds_overcall' : 'balanced_ip_flat';
        note = hasDeadMoney
          ? `${pos} 多人底池精选可玩牌跟注/挤压混合(${pf.key})`
          : `${pos} 有位置精选牌平衡平跟/3-Bet 混合(${pf.key})`;
      }
      // 7. Anti-Maniac Isolation
      else if (ex.maniacScore >= 0.45 && score >= 68 && raiseSizeBB <= 6.5) {
        mix = { fold: 10, call: 35, raise: 55, allin: 0 };
        v3Tag = 'value_3bet';
        note = `针对激进疯狗主动 3-Bet 隔离价值(${pf.key})`;
      } else {
        mix = { fold: 100, call: 0, raise: 0, allin: 0 };
        note = `${pos} 赔率与牌力均不足，纪律弃牌(${pf.key})`;
      }
    } else {
      // HU BB or Multiway BB Defense: healthy pot-odds call + speculative defense + polarized 3-Bet!
      const val3BCut = (isHU ? 74 : 78) - ex.maniacScore * 5 - ex.nitScore * 2 + (sm.valMod || 0) * 45 - (sm.tiltActive ? 2.5 : 0);
      const callCut = (raiseSizeBB <= 3.5) ? (isHU ? 35 : 46) : (isHU ? 44 : 54);
      const sizePenalty = Math.max(0, (raiseSizeBB - 3.0) * 2.8);
      const effCallCut = callCut + sizePenalty - ex.stationScore * 3.5 - ex.maniacScore * 4.5;

      if (score >= val3BCut && chips > _toCall) {
        const canJam = _effBB <= 24;
        const flatBB = (!isHU && pf.pair && pf.hi <= 8 && hasDeadMoney) ? 55 : (score >= 92 ? 6 : 18);
        mix = canJam ? { fold: 0, call: 10, raise: 30, allin: 60 } : { fold: 0, call: flatBB, raise: 100 - flatBB, allin: 0 };
        v3Tag = 'value_3bet';
        note = `BB 面对 ${raiseSizeBB.toFixed(1)}BB 开池强牌价值 3-Bet(${pf.key})`;
      } else if ((pf.isWheelBluff || (isSqueezeBluffSuited && (isHU || !isSqueeze))) && raiseSizeBB <= 4.2 && ex.stationScore < 0.35 && chips > _toCall * 3) {
        const b3 = Math.min(70, (pf.isWheelBluff ? (isHU ? 34 : (hasDeadMoney ? 32 : 52)) : (isHU ? 20 : 30)) + (sm.tiltActive ? 6 : 0));
        mix = { fold: isHU ? 5 : 10, call: Math.max(0, (isHU ? 95 : 90) - b3), raise: b3, allin: 0 };
        v3Tag = 'bluff_3bet';
        note = `BB 极化 3-Bet 轻诈唬/防守混合(${pf.key})`;
      } else if (pf.isSetMine && _effBB >= 35 && _toCall <= chips * 0.06 && raiseSizeBB <= 5.0) {
        mix = { fold: 5, call: 88, raise: 7, allin: 0 };
        note = `BB 口袋对高隐含赔率跟注(${pf.key})`;
      } else if (
        !isHU && (isLowSuitedConn || pf.isSuitedConn || pf.isWheelBluff) &&
        ((potOdds <= 0.29 && raiseSizeBB <= 4.5) || (hasDeadMoney && potOdds <= 0.34 && raiseSizeBB <= 5.0) || (isDeep && potOdds <= 0.34 && raiseSizeBB <= 3.5))
      ) {
        // Multiway / Deep BB Pot-Odds Speculative Defense (43s, 54s, 65s, 53s, 64s etc.)
        const b3 = (!hasDeadMoney && pf.gap === 0 && raiseSizeBB <= 3.2 && ex.stationScore < 0.35 && chips > _toCall * 3) ? 12 : 6;
        const cPct = (potOdds <= 0.24 || hasDeadMoney || isDeep) ? (92 - b3) : (82 - b3);
        mix = { fold: Math.max(0, 100 - cPct - b3), call: cPct, raise: b3, allin: 0 };
        v3Tag = 'bb_pot_odds_spec_defend';
        note = `BB 底池赔率合适(${Math.round(potOdds * 100)}%)，用投机同花连张保盲跟注看翻牌(${pf.key})`;
      } else if (!isHU && hasDeadMoney && pf.suited && potOdds <= 0.24 && raiseSizeBB <= 4.0 && score >= 32) {
        mix = { fold: 18, call: 82, raise: 0, allin: 0 };
        v3Tag = 'bb_multiway_odds_defend';
        note = `BB 多人底池极佳赔率(${Math.round(potOdds * 100)}%)，同花牌保盲跟注(${pf.key})`;
      } else if (score >= effCallCut) {
        mix = { fold: 8, call: 84, raise: 8, allin: 0 };
        note = `BB 面对 ${raiseSizeBB.toFixed(1)}BB 开池标准赔率防守(${pf.key})`;
      } else if (score >= effCallCut - 5 && potOdds <= 0.34) {
        mix = { fold: 45, call: 55, raise: 0, allin: 0 };
        note = `BB 赔率边缘防守混合(${pf.key})`;
      } else {
        mix = { fold: 100, call: 0, raise: 0, allin: 0 };
        note = `BB 面对 ${raiseSizeBB.toFixed(1)}BB 加注纪律弃牌(${pf.key})`;
      }
    }
  }

  // ===================== SPOT 3: vs3Bet (V3.0 HU & Blind Defense + Multiway/Deep Pot-Odds Call!) =====================
  else if (spot === 'vs3Bet') {
    const fourBetTo = Math.min(maxTotal, Math.max(minRaiseTotal, _round(currentBet * (isIP ? 2.30 : 2.60))));
    targetRaiseTo = fourBetTo;
    const isBlindBattle = isHU || pos === 'BTN' || pos === 'SB' || pos === 'CO';
    const std3BSize = isIP ? 9.5 : 11.0;
    const sizeAdj = Math.max(-4, Math.min(8, (raiseSizeBB - std3BSize) * 1.15));
    // Dynamic anti-Light-3-Bet Shark adjustment (when villain 3-Bets > 19-20%!)
    const antiSharkCutDrop = Math.min(3.0, light3B * 8.5 + ex.maniacScore * 5.0);
    const antiShark4BBoost = Math.round(light3B * 28 + ex.maniacScore * 14);
    const shortMode = isMttShort; // <= 42 BB

    // 1. Top Premium Value 4-Bet (AA, KK, QQ, AKs, AKo — NEVER blind-jam 500BB!)
    if (score >= 92 && chips > _toCall) {
      mix = shortMode
        ? { fold: 0, call: 5, raise: 20, allin: 75 }
        : { fold: 0, call: isIP && isDeep ? 18 : 10, raise: isIP && isDeep ? 82 : 90, allin: 0 };
      v3Tag = 'value_4bet';
      note = `顶级牌面对 3-Bet 价值 4-Bet(${pf.key}·${Math.round(_effBB)}BB)`;
    }
    // 2. Strong Value 4-Bet / Call Mix (JJ, TT, AQs, AJs, KQs)
    else if (score >= (isBlindBattle ? 82 : 85) - light3B * 4 && chips > _toCall) {
      if (shortMode && _effBB <= 32) {
        mix = { fold: 0, call: 15, raise: 15, allin: 70 };
      } else {
        const fourBPct = Math.min(80, (isIP ? 36 : 56) + antiShark4BBoost);
        mix = { fold: 0, call: 100 - fourBPct, raise: fourBPct, allin: 0 };
      }
      v3Tag = 'value_4bet';
      note = `${isIP ? '有位置' : '无位置'}强牌面对 3-Bet 4-Bet/跟注混合(${pf.key})`;
    }
    // 3. Polarized Blocker Light 4-Bet Bluffs (A5s-A2s, KJo, QJo, ATo, KQo blocking AA/KK/AK/QQ!)
    else if (isLight4BetBlocker && isBlindBattle && _effBB >= 40 && ex.stationScore < 0.35 && chips > _toCall * 2.5 && raiseSizeBB <= 18) {
      const isWheel = pf.isWheelBluff;
      const base4B = isWheel ? (isIP ? 42 : 52) : (isIP ? 34 : 38);
      const fourBPct = Math.min(72, base4B + antiShark4BBoost);
      const callPct = isWheel ? (isIP ? 46 : 22) : (isIP && (pf.key === 'KQo' || pf.key === 'AJo') ? 45 : (isIP ? 18 : 8));
      const fPct = Math.max(0, 100 - fourBPct - callPct);
      mix = { fold: fPct, call: Math.min(callPct, 100 - fourBPct), raise: fourBPct, allin: 0 };
      v3Tag = 'light_4bet_bluff';
      note = `${pf.key} 阻断对手 AA/KK/AK 强牌，轻 4-Bet 阻断反击混合${light3B >= 0.3 ? '（反制高频轻3-Bet）' : ''}`;
    }
    // 4. Wide IP / HU Defense Flat-Call Range (calibrated so HU Fold-to-3Bet stays squarely on V3.0 baseline!)
    else if (
      isIP && isBlindBattle && raiseSizeBB <= 19.5 &&
      (
        (isSuitedAce && pf.lo >= 5) ||
        (isSuitedBroadway && pf.hi >= 12) ||
        (pf.pair && pf.hi >= 7) ||
        score >= (isHU ? 66 : 68) + sizeAdj - antiSharkCutDrop
      )
    ) {
      const isStrongDef = isSuitedAce || isSuitedBroadway || (pf.pair && pf.hi >= 6) || score >= 65 - antiSharkCutDrop;
      const callPct = isStrongDef ? 90 : Math.min(88, Math.round(68 + light3B * 22 - sizeAdj * 3));
      const fourBMix = (light3B >= 0.30 && (pf.pair || isSuitedAce)) ? 14 : 0;
      mix = { fold: Math.max(0, 100 - callPct - fourBMix), call: callPct, raise: fourBMix, allin: 0 };
      v3Tag = 'ip_3bet_defend';
      note = `有位置面对 ${raiseSizeBB.toFixed(1)}BB 3-Bet 宽范围防守跟注(${pf.key}·防过度弃牌)`;
    }
    // 5. OOP Blind Defense (tighter calls, slightly more 4-bet pressure with playable suited/pairs)
    else if (
      !isIP && raiseSizeBB <= 18.5 &&
      (
        (pf.pair && pf.hi >= 8) ||
        (isSuitedAce && pf.lo >= 8) ||
        (isSuitedBroadway && pf.hi >= 12) ||
        score >= (isHU ? 71 : 74) + sizeAdj - antiSharkCutDrop
      )
    ) {
      const fourBMix = (light3B >= 0.25 && (pf.pair || isSuitedAce)) ? 24 : 10;
      const callPct = Math.min(82, Math.round(70 + light3B * 15 - sizeAdj * 3));
      mix = { fold: Math.max(0, 100 - callPct - fourBMix), call: callPct, raise: fourBMix, allin: 0 };
      v3Tag = 'oop_3bet_defend';
      note = `无位置面对 3-Bet 精选跟注/反击防守(${pf.key})`;
    }
    // 6. Standard Ring / Deep-Stack Implied Odds & Multiway Pot-Odds Call vs 3-Bet
    else if (
      (
        score >= (isIP ? 70 : 75) + sizeAdj - antiSharkCutDrop ||
        (isDeep && (pf.pair || pf.isSuitedConn) && _toCall <= chips * 0.08) ||
        (!isHU && isLowSuitedConn && _effBB >= 120 && ((potOdds <= 0.28 && _toCall <= chips * 0.06) || (isDeep && isIP && potOdds <= 0.33 && raiseSizeBB <= 11 && _toCall <= chips * 0.05)))
      ) && raiseSizeBB <= 20
    ) {
      const cPct = (!isHU && isLowSuitedConn && !pf.isSuitedConn) ? (potOdds <= 0.27 ? 74 : 58) : 82;
      mix = { fold: 100 - cPct, call: cPct, raise: 0, allin: 0 };
      v3Tag = (!isHU && potOdds <= 0.28) ? 'deep_3bet_odds_call' : 'deep_3bet_implied_call';
      note = `深码面对 3-Bet 赔率合适(${Math.round(potOdds * 100)}%)，跟注博取翻后隐含赔率(${pf.key})`;
    }
    // 7. Short-Stack <= 35BB Jam-or-Fold vs 3-Bet
    else if (shortMode && _effBB <= 32 && score >= (isHU ? 64 : 72) - antiSharkCutDrop) {
      mix = { fold: 20, call: 25, raise: 0, allin: 55 };
      targetRaiseTo = maxTotal;
      v3Tag = 'short_4bet_jam';
      note = `短码(${Math.round(_effBB)}BB) 面对 3-Bet 4-Bet 全下反击(${pf.key})`;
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
    } else if ((pf.key === 'AKo' || pf.key === 'JJ' || pf.key === 'TT' || pf.key === 'AQs' || (isDeep && pf.suited && pf.hi >= 12 && pf.lo >= 10)) && _toCall <= chips * 0.16) {
      mix = { fold: isHU ? 25 : 42, call: isHU ? 75 : 58, raise: 0, allin: 0 };
      note = `面对 4-Bet 防守跟注(${pf.key})`;
    } else {
      mix = { fold: 100, call: 0, raise: 0, allin: 0 };
      note = `面对 4-Bet 纪律弃牌(${pf.key})`;
    }
  }

  // ===================== SPOT 5: vsShove (Huge Preflop Jam) =====================
  else {
    // Confirmed "every-hand shove" maniac: call by REAL equity vs their (very wide) jam range & pot odds incl. antes.
    // Bypasses the deep-stack "AA/KK only" discipline which would let a shove-bot farm our blinds forever.
    if (shoveManiacOn) {
      const w = Math.max(0.25, Math.min(1, Number(ex.shoveWidth) || Number(ex.recentShoveRate) || 1));
      const behind = Math.min(3, Math.max(0, Number(ctx.playersBehindToAct) || 0));
      const otherLive = Math.max(0, (activeOpps || 1) - 1);
      const eqRand = equityVsRandomHand(holeCards, pf.key);
      // Effective pot odds: cap call & pot at Hero's stack when the shover covers us
      const effCall = Math.min(_toCall, chips);
      const effPot = Math.max(_bb, _pot - Math.max(0, _toCall - chips));
      const effPotOdds = effCall > 0 ? effCall / (effPot + effCall) : potOdds;
      // vs a narrower jam range our raw equity shrinks; extra live opponents / players still to act squeeze it further
      const estEq = eqRand - 0.17 * (1 - w) - 0.022 * behind - 0.04 * otherLive;
      const req = effPotOdds + 0.008;
      if (estEq >= req) {
        mix = { fold: 0, call: 100, raise: 0, allin: 0 };
        note = `对手近期高频翻前全下(${ex.preflopAllInCount || 0}次/近${Math.min(10, 12)}手, 宽度≈${Math.round(w * 100)}%)，${pf.key} 估算胜率 ${Math.round(estEq * 100)}% ≥ 赔率 ${Math.round(effPotOdds * 100)}%，宽范围抓鸡跟注`;
        v3Tag = 'shove_maniac_call';
      } else {
        mix = { fold: 100, call: 0, raise: 0, allin: 0 };
        note = `对手高频全下但 ${pf.key} 估算胜率 ${Math.round(estEq * 100)}% < 赔率 ${Math.round(effPotOdds * 100)}%，弃牌`;
        v3Tag = 'shove_maniac_fold';
      }
    } else if (ex.maniacScore >= 0.35) {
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
    v3Tag,
    handKey: pf.key,
    mix: normMix,
    summary: `[V3翻前·${spot}·${Math.round(_effBB)}BB] ${note}（剥削:${ex.tag}）。`
  };
}

module.exports = {
  canonicalHandKey,
  evaluatePreflopHand,
  decidePreflopV2
};

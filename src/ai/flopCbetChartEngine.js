'use strict';

const fs = require('fs');
const path = require('path');
const { cardObjToInt, VAL_TO_RANK_CHAR } = require('./fastEval');

/**
 * GTO Solver 184-Flop C-Bet Chart Lookup, Generalization & 6-Tier Hand Bucket Allocator
 *
 * - Singleton load of src/ai/data/flopCbetCharts.json (~100 KB) at module require time
 * - Canonicalizes any 3 flop cards to exact R1R2R3-suit isomorphic key (1,755 flops covered)
 * - L1 Exact Match (184 boards) -> L2 Top-3 Inverse-Distance Interpolation (<0.2 ms) -> L3 Texture Fallback
 * - Position interpolation (SRP UTG..BTN, 3BP SBvsBTN / BBvsBTN / IP, Multiway contraction)
 * - Short-stack <=45BB sizing downshift (b125/b75/b33 -> b100/b50/b25, <=22BB jam blend) & BB Low-Board 25% Donk
 * - Hand-Tier Bucket Allocator mapping 6 hand tiers into exact sizing buckets + Exploit + 500BB Deep-Stack guard
 */

const CHART_PATH = path.join(__dirname, 'data', 'flopCbetCharts.json');

// Singleton in-memory store (loaded once on startup, zero disk I/O per decision)
const RAW_CHARTS = JSON.parse(fs.readFileSync(CHART_PATH, 'utf8'));
const EXACT_BOARDS = RAW_CHARTS.exactBoards || {};
const FALLBACK_BY_TEXTURE = RAW_CHARTS.fallbackByTexture || {};
const SHORT_STACK_RULES = RAW_CHARTS.shortStackRules || {};
const GLOBAL_MEANS = (RAW_CHARTS.meta && RAW_CHARTS.meta.globalMeans) || {};

// Pre-index exactBoards by `${pairType}|${suitClass}` for ultra-fast L2 neighbor search (<0.05 ms!)
const BOARD_INDEX_BY_GROUP = new Map();
for (const [key, entry] of Object.entries(EXACT_BOARDS)) {
  const f = entry.features || {};
  const grp = `${f.pairType || 'unpaired'}|${f.suitClass || 'rainbow'}`;
  if (!BOARD_INDEX_BY_GROUP.has(grp)) BOARD_INDEX_BY_GROUP.set(grp, []);
  BOARD_INDEX_BY_GROUP.get(grp).push(entry);
}

const SRP_POS_ALPHA = {
  UTG: 0.0,
  MP: 0.30,
  HJ: 0.40,
  CO: 0.70,
  BTN: 1.0,
  SB: 0.65,
  BB: 0.50
};

const SIZING_MULT_MAP = {
  b150: 1.50,
  b125: 1.25,
  b100: 1.00,
  b90: 0.90,
  b75: 0.75,
  b60: 0.60,
  b50: 0.50,
  b33: 0.33,
  b30: 0.30,
  b25: 0.25,
  allin: 99,
  chk: 0
};

function normalizeDist100(dist) {
  const keys = Object.keys(dist);
  let sum = 0;
  for (const k of keys) {
    const v = Math.max(0, Number(dist[k]) || 0);
    dist[k] = v;
    sum += v;
  }
  const out = {};
  if (sum <= 0) {
    for (const k of keys) out[k] = k === 'chk' ? 100 : 0;
    return out;
  }
  let acc = 0;
  let maxKey = keys[0];
  let maxVal = -1;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const scaled = Number(((dist[k] / sum) * 100).toFixed(2));
    out[k] = scaled;
    acc += scaled;
    if (scaled > maxVal) { maxVal = scaled; maxKey = k; }
  }
  const diff = Number((100 - acc).toFixed(2));
  if (Math.abs(diff) > 0) {
    out[maxKey] = Number(Math.max(0, out[maxKey] + diff).toFixed(2));
  }
  return out;
}

function classifyTextureTag(v1, v2, v3, pairType, suitClass, broadwayCount, connected) {
  if (pairType === 'trips') return 'trips';
  const scSuffix = suitClass === 'twoTone' ? 'twoTone' : 'rainbow';

  if (pairType === 'highPair' || pairType === 'lowPair') {
    const pairRank = pairType === 'highPair' ? v1 : v2;
    return pairRank >= 10 ? `paired_high_${scSuffix}` : `paired_low_${scSuffix}`;
  }
  if (suitClass === 'monotone') {
    return broadwayCount >= 1 ? 'monotone_broadway' : 'monotone_low';
  }
  if (broadwayCount === 3) {
    return `tripleBroadway_${scSuffix}`;
  }
  if (broadwayCount === 2) {
    return v1 === 14 ? `A_broadway_${scSuffix}` : `KQJ_broadway_${scSuffix}`;
  }
  if (connected) {
    return broadwayCount >= 1 ? `connected_high_${scSuffix}` : `connected_low_${scSuffix}`;
  }
  if (broadwayCount === 1) {
    return v1 === 14 ? `A_low_${scSuffix}` : `singleBroadway_${scSuffix}`;
  }
  return `low9_${scSuffix}`;
}

/**
 * Canonicalize any 3 flop cards (Card objects `{rank, suit}` or strings like `'As'`, `'K♣'`, or 0..51 ints)
 * into exact `R1R2R3-suit` isomorphic key + feature vector.
 */
function canonicalizeFlop(cards) {
  if (!Array.isArray(cards) || cards.length < 3) return null;
  const parsed = [];
  for (let i = 0; i < 3; i++) {
    const id = cardObjToInt(cards[i]);
    if (id < 0) return null;
    parsed.push({ rank: (id >> 2) + 2, suit: id & 3 });
  }
  // Sort descending by rank; tie-break by suit for determinism
  parsed.sort((a, b) => (b.rank - a.rank) || (a.suit - b.suit));

  const v1 = parsed[0].rank;
  const v2 = parsed[1].rank;
  const v3 = parsed[2].rank;
  const s1 = parsed[0].suit;
  const s2 = parsed[1].suit;
  const s3 = parsed[2].suit;

  const uniqueSuits = new Set([s1, s2, s3]).size;
  const suitClass = uniqueSuits === 1 ? 'monotone' : (uniqueSuits === 2 ? 'twoTone' : 'rainbow');

  let pairType;
  let suitCode;
  if (v1 === v2 && v2 === v3) {
    pairType = 'trips';
    suitCode = 'sdc';
  } else if (v1 === v2 && v2 > v3) {
    pairType = 'highPair';
    suitCode = uniqueSuits === 2 ? 'sds' : 'sdc';
  } else if (v1 > v2 && v2 === v3) {
    pairType = 'lowPair';
    suitCode = uniqueSuits === 2 ? 'ssd' : 'csd';
  } else {
    pairType = 'unpaired';
    if (uniqueSuits === 1) suitCode = 'sss';
    else if (uniqueSuits === 3) suitCode = 'cds';
    else if (s1 === s2) suitCode = 'ssd';
    else if (s1 === s3) suitCode = 'sds';
    else suitCode = 'dss';
  }

  const rStr = `${VAL_TO_RANK_CHAR[v1]}${VAL_TO_RANK_CHAR[v2]}${VAL_TO_RANK_CHAR[v3]}`;
  const key = `${rStr}-${suitCode}`;
  const broadwayCount = (v1 >= 10 ? 1 : 0) + (v2 >= 10 ? 1 : 0) + (v3 >= 10 ? 1 : 0);
  const span = v1 - v3;
  const isWheelConn = pairType === 'unpaired' && v1 === 14 && v2 <= 5;
  const connected = pairType === 'unpaired' && (span <= 4 || isWheelConn);
  const textureTag = classifyTextureTag(v1, v2, v3, pairType, suitClass, broadwayCount, connected);

  return {
    key,
    ranks: [VAL_TO_RANK_CHAR[v1], VAL_TO_RANK_CHAR[v2], VAL_TO_RANK_CHAR[v3]],
    suit: suitCode,
    features: {
      v1, v2, v3,
      pairType,
      suitClass,
      broadwayCount,
      connected,
      span,
      textureTag
    }
  };
}

function blendFreqObjects(listWithWeights) {
  const acc = {};
  let wSum = 0;
  for (const { dist, weight } of listWithWeights) {
    if (!dist || weight <= 0) continue;
    wSum += weight;
    for (const [k, v] of Object.entries(dist)) {
      acc[k] = (acc[k] || 0) + (Number(v) || 0) * weight;
    }
  }
  if (wSum <= 0) return null;
  for (const k of Object.keys(acc)) acc[k] /= wSum;
  return normalizeDist100(acc);
}

/**
 * 3-Layer lookup returning raw SRP (`utg`, `btn`) and 3BP (`sbVsBtn`, `bbVsBtn`) chart entries.
 * L1 Exact (184) -> L2 Top-3 Inverse-Distance Interpolation -> L3 Texture Fallback
 */
function lookupRawFlopChart(cards) {
  const canon = canonicalizeFlop(cards);
  if (!canon) return null;

  // L1: Exact 184-board hit
  if (EXACT_BOARDS[canon.key]) {
    const e = EXACT_BOARDS[canon.key];
    return {
      key: canon.key,
      matchLevel: 'L1_EXACT',
      matchDesc: `精确命中184表(${canon.key})`,
      neighbors: [canon.key],
      features: e.features || canon.features,
      rawCategory: e.rawCategory || '',
      srp: {
        utg: normalizeDist100({ ...e.srp.utg }),
        btn: normalizeDist100({ ...e.srp.btn })
      },
      bp3: {
        sbVsBtn: normalizeDist100({ ...e.bp3.sbVsBtn }),
        bbVsBtn: normalizeDist100({ ...e.bp3.bbVsBtn })
      }
    };
  }

  // L2: Nearest Top-3 inverse-distance weighted interpolation inside same (pairType, suitClass)
  const f = canon.features;
  const grpKey = `${f.pairType}|${f.suitClass}`;
  const candidates = BOARD_INDEX_BY_GROUP.get(grpKey) || [];
  if (candidates.length > 0) {
    const scored = [];
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      const cf = c.features;
      let dist =
        Math.abs(f.v1 - cf.v1) * 1.35 +
        Math.abs(f.v2 - cf.v2) * 1.00 +
        Math.abs(f.v3 - cf.v3) * 0.80 +
        Math.abs(f.broadwayCount - cf.broadwayCount) * 2.1 +
        (f.connected !== cf.connected ? 2.6 : 0) +
        (f.textureTag !== cf.textureTag ? 1.4 : 0) +
        (canon.suit !== c.suit ? 0.5 : 0);
      // Small epsilon prevents div-by-zero
      scored.push({ entry: c, dist, weight: 1 / (dist + 0.35) });
    }
    scored.sort((a, b) => a.dist - b.dist);
    const topK = scored.slice(0, Math.min(3, scored.length));
    return {
      key: canon.key,
      matchLevel: 'L2_NEIGHBOR',
      matchDesc: `近邻插值(${topK.map(x => x.entry.key).join('/')})`,
      neighbors: topK.map(x => x.entry.key),
      features: f,
      rawCategory: topK[0].entry.rawCategory || f.textureTag,
      srp: {
        utg: blendFreqObjects(topK.map(x => ({ dist: x.entry.srp.utg, weight: x.weight }))),
        btn: blendFreqObjects(topK.map(x => ({ dist: x.entry.srp.btn, weight: x.weight })))
      },
      bp3: {
        sbVsBtn: blendFreqObjects(topK.map(x => ({ dist: x.entry.bp3.sbVsBtn, weight: x.weight }))),
        bbVsBtn: blendFreqObjects(topK.map(x => ({ dist: x.entry.bp3.bbVsBtn, weight: x.weight })))
      }
    };
  }

  // L3: Texture fallback
  const fb = FALLBACK_BY_TEXTURE[f.textureTag] || GLOBAL_MEANS;
  return {
    key: canon.key,
    matchLevel: 'L3_TEXTURE',
    matchDesc: `纹理兜底(${f.textureTag})`,
    neighbors: [f.textureTag],
    features: f,
    rawCategory: f.textureTag,
    srp: {
      utg: normalizeDist100({ ...(fb.srp && fb.srp.utg ? fb.srp.utg : { b125: 10, b75: 15, b33: 35, chk: 40 }) }),
      btn: normalizeDist100({ ...(fb.srp && fb.srp.btn ? fb.srp.btn : { b125: 15, b75: 15, b33: 30, chk: 40 }) })
    },
    bp3: {
      sbVsBtn: normalizeDist100({ ...(fb.bp3 && fb.bp3.sbVsBtn ? fb.bp3.sbVsBtn : { b150: 2, b90: 10, b60: 20, b30: 28, chk: 40 }) }),
      bbVsBtn: normalizeDist100({ ...(fb.bp3 && fb.bp3.bbVsBtn ? fb.bp3.bbVsBtn : { b150: 2, b90: 12, b60: 22, b30: 26, chk: 38 }) })
    }
  };
}

/**
 * Downshift deep sizing palette to short-stack palette (<= 45BB) & ultra-short (<= 22BB) flop jam blend.
 */
function applyShortStackShift(dist, effStackBB, textureTag, is3BetPot) {
  const threshold = SHORT_STACK_RULES.effectiveBbThreshold || 45;
  if (effStackBB > threshold) {
    return { dist: normalizeDist100({ ...dist }), shortStackShifted: false };
  }

  const out = { allin: 0, b100: 0, b50: 0, b25: 0, chk: Number(dist.chk) || 0 };
  if (is3BetPot) {
    out.b100 += (Number(dist.b150) || 0) + (Number(dist.b90) || 0);
    out.b50 += (Number(dist.b60) || 0);
    out.b25 += (Number(dist.b30) || 0);
  } else {
    const map = SHORT_STACK_RULES.deepToShortSizingMap || { b125: 'b100', b75: 'b50', b33: 'b25', chk: 'chk' };
    for (const [k, v] of Object.entries(dist)) {
      if (k === 'chk') continue;
      const target = map[k] || 'b50';
      out[target] = (out[target] || 0) + (Number(v) || 0);
    }
  }

  // Ultra-short (<= 22BB) dynamic low boards blend flop all-in jam frequency
  const ultraThresh = SHORT_STACK_RULES.ultraShortBbThreshold || 22;
  const jamTextures = SHORT_STACK_RULES.ultraShortJamTextures || [];
  if (effStackBB <= ultraThresh && jamTextures.includes(textureTag)) {
    const betPool = out.b100 + out.b50 + out.b25;
    if (betPool > 0) {
      const jamShare = Math.min(28, Math.max(12, betPool * 0.35));
      const scale = Math.max(0, (betPool - jamShare) / betPool);
      out.allin = jamShare;
      out.b100 *= scale;
      out.b50 *= scale;
      out.b25 *= scale;
    }
  }

  return { dist: normalizeDist100(out), shortStackShifted: true };
}

/**
 * Get contextualized Flop GTO range distribution for any position, pot type, stack depth, and player count.
 */
function getFlopRangeStrategy({ community, pos = 'BTN', isIP = true, isPFA = true, is3BetPot = false, activeOpps = 1, effStackBB = 100 }) {
  const raw = lookupRawFlopChart(community);
  if (!raw) return null;

  const textureTag = raw.features.textureTag;
  const numOpps = Math.max(1, activeOpps || 1);

  // Special Node: BB OOP non-PFA -> evaluate BB Low-Board 25% Donk rule from shortStackRules.bbLowBoardDonk
  if (!isPFA && !isIP) {
    const donkCfg = SHORT_STACK_RULES.bbLowBoardDonk || { sizing: 'b25', defaultFreq: 0.02, triggerTextures: {} };
    const trig = donkCfg.triggerTextures || {};
    const isBB = pos === 'BB';
    let donkPct = (isBB && trig[textureTag] !== undefined)
      ? Number(trig[textureTag])
      : Math.round((donkCfg.defaultFreq || 0.02) * 100);
    if (numOpps >= 2) donkPct *= Math.pow(0.65, numOpps - 1);
    const donkSizing = donkCfg.sizing || 'b25';
    const dist = normalizeDist100({
      [donkSizing]: donkPct,
      chk: Math.max(0, 100 - donkPct)
    });
    return {
      ...raw,
      spotType: isBB && trig[textureTag] !== undefined ? 'BB_LOW_BOARD_DONK' : 'OOP_NON_PFA',
      isDonkNode: true,
      donkTriggered: isBB && trig[textureTag] !== undefined,
      shortStackShifted: effStackBB <= (SHORT_STACK_RULES.effectiveBbThreshold || 45),
      rangeDist: dist
    };
  }

  // PFA C-Bet node (SRP or 3BP)
  let baseDist;
  let spotType;
  if (is3BetPot) {
    if (!isIP) {
      if (pos === 'SB') {
        baseDist = { ...raw.bp3.sbVsBtn };
        spotType = '3BP_SB_OOP';
      } else if (pos === 'BB') {
        baseDist = { ...raw.bp3.bbVsBtn };
        spotType = '3BP_BB_OOP';
      } else {
        // Interpolate between SB (tighter) and BB (wider) for EP/MP OOP 3BP
        baseDist = blendFreqObjects([
          { dist: raw.bp3.sbVsBtn, weight: 0.65 },
          { dist: raw.bp3.bbVsBtn, weight: 0.35 }
        ]);
        spotType = `3BP_${pos}_OOP`;
      }
    } else {
      // 3BP IP: use SB/BB mean as base, lower chk by ~8% and shift toward b30/b60
      const mean3bp = blendFreqObjects([
        { dist: raw.bp3.sbVsBtn, weight: 0.5 },
        { dist: raw.bp3.bbVsBtn, weight: 0.5 }
      ]);
      const chkDrop = Math.min(mean3bp.chk * 0.45, 8.5);
      baseDist = {
        ...mean3bp,
        chk: Math.max(0, mean3bp.chk - chkDrop),
        b30: (mean3bp.b30 || 0) + chkDrop * 0.65,
        b60: (mean3bp.b60 || 0) + chkDrop * 0.35
      };
      spotType = `3BP_${pos}_IP`;
    }
  } else {
    // SRP: linear interpolation between UTG (0.0) and BTN (1.0)
    const alpha = SRP_POS_ALPHA[pos] !== undefined ? SRP_POS_ALPHA[pos] : (isIP ? 0.85 : 0.35);
    baseDist = blendFreqObjects([
      { dist: raw.srp.utg, weight: 1 - alpha },
      { dist: raw.srp.btn, weight: alpha }
    ]);
    spotType = `SRP_${pos}_${isIP ? 'IP' : 'OOP'}`;
  }

  // Multiway contraction (preserve relative sizing structure, contract total bet freq by ~0.66^(opps-1))
  if (numOpps >= 2) {
    const shrinkFactor = Math.pow(0.66, numOpps - 1);
    const mwDist = {};
    let newBetSum = 0;
    for (const [k, v] of Object.entries(baseDist)) {
      if (k === 'chk') continue;
      const nv = (Number(v) || 0) * shrinkFactor;
      mwDist[k] = nv;
      newBetSum += nv;
    }
    mwDist.chk = Math.max(0, 100 - newBetSum);
    baseDist = normalizeDist100(mwDist);
    spotType += `_MW${numOpps + 1}`;
  }

  // Short-stack <=45BB sizing shift
  const { dist: finalDist, shortStackShifted } = applyShortStackShift(baseDist, effStackBB, textureTag, is3BetPot);

  return {
    ...raw,
    spotType,
    isDonkNode: false,
    donkTriggered: false,
    shortStackShifted,
    rangeDist: finalDist
  };
}

/**
 * Hand-Tier Bucket Allocator:
 * Allocates hero's specific hand tier (`NUTS_STRONG`, `TOP_PAIR_GOOD`, `MEDIUM_SDV`,
 * `STRONG_DRAW`, `BLOCKER_BLUFF`, `AIR`) into the chart's sizing buckets while respecting
 * board regime (Range-Small / Polarized-Big / High-Check), dynamic exploit profile, and 500BB deep-stack guard.
 */
function allocateHandToFlopStrategy(chartRes, { handTier = 'MEDIUM_SDV', boardInfo = null, exploitProfile = null, effStackBB = 100, spr = 10, equity = 0.5, rangeAdv = 0 }) {
  if (!chartRes || !chartRes.rangeDist) return null;

  const dist = chartRes.rangeDist;
  const ex = exploitProfile || { archetype: 'balanced', stationScore: 0, nitScore: 0, maniacScore: 0, trapFreq: 0.08 };
  const isDeep = effStackBB > 200 || spr > 18;

  // Partition sizing keys into small (<=35%), medium (45-80%), large/overbet (>=85% or allin), check
  const chkFreq = dist.chk || 0;
  const smallFreq = (dist.b25 || 0) + (dist.b30 || 0) + (dist.b33 || 0);
  const bigFreq = (dist.b75 || 0) + (dist.b90 || 0) + (dist.b100 || 0) + (dist.b125 || 0) + (dist.b150 || 0) + (dist.allin || 0);

  let regime = 'BALANCED';
  if (chartRes.isDonkNode) regime = chartRes.donkTriggered ? 'BB_DONK_ACTIVE' : 'OOP_CHECK_RANGE';
  else if (chkFreq >= 70) regime = 'HIGH_CHECK';
  else if (smallFreq >= 65) regime = 'RANGE_SMALL_BET';
  else if (bigFreq >= 30 || (bigFreq >= smallFreq && chkFreq < 70)) regime = 'POLARIZED_BIG';

  // Weight multiplier matrix per handTier & sizing category
  const weights = {};
  for (const [k, v] of Object.entries(dist)) {
    if (v <= 0) { weights[k] = 0; continue; }
    const mult = SIZING_MULT_MAP[k] || 0;
    const isChk = k === 'chk';
    const isSmall = !isChk && mult <= 0.35;
    const isMed = !isChk && mult > 0.35 && mult <= 0.80;
    const isBig = !isChk && mult > 0.80;

    let factor = 1.0;

    if (regime === 'BB_DONK_ACTIVE') {
      // Low-board BB 25% Donk: lead with strong made hands, strong draws, and top pair; check medium/air
      if (handTier === 'NUTS_STRONG') factor = isChk ? 0.45 : 2.3;
      else if (handTier === 'STRONG_DRAW') factor = isChk ? 0.65 : 1.9;
      else if (handTier === 'TOP_PAIR_GOOD') factor = isChk ? 0.75 : 1.5;
      else if (handTier === 'BLOCKER_BLUFF') factor = isChk ? 0.95 : 0.85;
      else if (handTier === 'MEDIUM_SDV') factor = isChk ? 1.45 : 0.30;
      else factor = isChk ? 1.85 : 0.12;
    } else if (regime === 'OOP_CHECK_RANGE') {
      factor = isChk ? 2.5 : (handTier === 'NUTS_STRONG' || handTier === 'STRONG_DRAW' ? 0.8 : 0.15);
    } else if (regime === 'RANGE_SMALL_BET') {
      // High-frequency range c-bet board: bet broad range small, check small fraction of vulnerable medium / trap
      if (handTier === 'NUTS_STRONG') factor = isChk ? 0.55 : (isSmall ? 1.25 : 1.15);
      else if (handTier === 'TOP_PAIR_GOOD') factor = isChk ? 0.50 : 1.30;
      else if (handTier === 'STRONG_DRAW') factor = isChk ? 0.55 : 1.25;
      else if (handTier === 'BLOCKER_BLUFF') factor = isChk ? 0.70 : 1.15;
      else if (handTier === 'MEDIUM_SDV') factor = isChk ? 1.25 : 0.95;
      else factor = isChk ? 1.35 : 0.85;
    } else if (regime === 'POLARIZED_BIG') {
      // Polarized board: NUTS + TOP_PAIR + STRONG_DRAW + BLOCKER_BLUFF go big; MEDIUM_SDV + AIR check!
      if (handTier === 'NUTS_STRONG') factor = isBig ? 2.15 : (isMed ? 1.45 : (isSmall ? 0.80 : 0.30));
      else if (handTier === 'TOP_PAIR_GOOD') {
        // 500BB Deep-Stack protection: prefer medium/controlled sizing over huge overbet with 1 pair!
        if (isDeep) factor = isBig ? 0.72 : (isMed ? 1.55 : (isSmall ? 1.15 : 0.80));
        else factor = isBig ? 1.45 : (isMed ? 1.40 : (isSmall ? 0.90 : 0.45));
      } else if (handTier === 'STRONG_DRAW') {
        factor = isBig ? 1.75 : (isMed ? 1.35 : (isSmall ? 0.85 : 0.45));
      } else if (handTier === 'BLOCKER_BLUFF') {
        factor = isBig ? 1.35 : (isMed ? 1.05 : (isSmall ? 0.90 : 0.90));
      } else if (handTier === 'MEDIUM_SDV') {
        factor = isChk ? 2.25 : (isSmall ? 0.70 : (isMed ? 0.35 : 0.12));
      } else {
        // Pure AIR: check heavily on polarized boards
        factor = isChk ? 2.60 : (isSmall ? 0.30 : 0.12);
      }
    } else if (regime === 'HIGH_CHECK') {
      // Defensive / monotone / low-connected board: strict check discipline; bet only nuts + nut draws
      if (handTier === 'NUTS_STRONG') factor = isChk ? 0.72 : 1.85;
      else if (handTier === 'STRONG_DRAW' && boardInfo && boardInfo.hasNutFlushDraw) factor = isChk ? 0.82 : 1.50;
      else if (handTier === 'TOP_PAIR_GOOD') factor = isChk ? 1.25 : 0.85;
      else if (handTier === 'MEDIUM_SDV') factor = isChk ? 1.85 : 0.25;
      else if (handTier === 'BLOCKER_BLUFF') factor = isChk ? 1.75 : 0.35;
      else factor = isChk ? 2.80 : 0.08;
    } else {
      // BALANCED mixed board
      if (handTier === 'NUTS_STRONG') factor = isBig ? 1.80 : (isMed ? 1.45 : (isSmall ? 1.05 : 0.35));
      else if (handTier === 'TOP_PAIR_GOOD') factor = isDeep && isBig ? 0.75 : (isMed || isSmall ? 1.35 : (isBig ? 1.10 : 0.55));
      else if (handTier === 'STRONG_DRAW') factor = isChk ? 0.60 : 1.40;
      else if (handTier === 'BLOCKER_BLUFF') factor = isChk ? 0.95 : 1.05;
      else if (handTier === 'MEDIUM_SDV') factor = isChk ? 1.75 : (isSmall ? 0.80 : 0.30);
      else factor = isChk ? 2.20 : (isSmall ? 0.40 : 0.15);
    }

    // --- Practical Adjustment 1: Dynamic Player Exploit ---
    if (ex.stationScore > 0.20) {
      const s = ex.stationScore;
      if (handTier === 'AIR' || handTier === 'BLOCKER_BLUFF') {
        factor *= isChk ? (1 + 1.4 * s) : Math.max(0.10, 1 - 0.80 * s);
      } else if (handTier === 'NUTS_STRONG' || handTier === 'TOP_PAIR_GOOD') {
        factor *= isChk ? Math.max(0.25, 1 - 0.65 * s) : (isBig || isMed ? (1 + 0.55 * s) : 1.15);
      }
    }
    if (ex.nitScore > 0.20) {
      const n = ex.nitScore;
      if (!isChk && (handTier === 'BLOCKER_BLUFF' || handTier === 'AIR' || handTier === 'STRONG_DRAW')) {
        factor *= (1 + 0.45 * n);
      } else if (isChk && handTier !== 'MEDIUM_SDV') {
        factor *= Math.max(0.55, 1 - 0.35 * n);
      }
    }
    if (ex.maniacScore > 0.25) {
      const m = ex.maniacScore;
      if (handTier === 'NUTS_STRONG' || (handTier === 'TOP_PAIR_GOOD' && equity >= 0.72)) {
        // Bounded trap frequency (never 100% deterministic)
        factor *= isChk ? (1 + 1.8 * m) : Math.max(0.45, 1 - 0.35 * m);
      } else if (handTier === 'AIR' || handTier === 'BLOCKER_BLUFF') {
        factor *= isChk ? (1 + 1.2 * m) : Math.max(0.18, 1 - 0.70 * m);
      }
    }

    // --- Practical Adjustment 2: Range Advantage subtle tilt ---
    if (rangeAdv >= 0.06 && !isChk) factor *= 1.10;
    else if (rangeAdv <= -0.06 && isChk) factor *= 1.15;

    // --- Practical Adjustment 3: 500BB Deep-Stack Never-Jam-1Pair Guard ---
    if (isDeep && k === 'allin' && handTier !== 'NUTS_STRONG') {
      factor = 0;
    }

    weights[k] = v * Math.max(0, factor);
  }

  const handDist = normalizeDist100(weights);

  // Sample action from handDist
  let r = Math.random() * 100;
  let pickedKey = 'chk';
  for (const [k, pct] of Object.entries(handDist)) {
    r -= pct;
    if (r <= 0) { pickedKey = k; break; }
  }

  // Also identify top recommended key (argmax) for review / deterministic reporting
  let bestKey = 'chk';
  let bestPct = -1;
  for (const [k, pct] of Object.entries(handDist)) {
    if (pct > bestPct) { bestPct = pct; bestKey = k; }
  }

  return {
    regime,
    handTier,
    rangeDist: dist,
    handDist,
    pickedKey,
    pickedMult: SIZING_MULT_MAP[pickedKey] || 0,
    bestKey,
    bestMult: SIZING_MULT_MAP[bestKey] || 0
  };
}

module.exports = {
  canonicalizeFlop,
  lookupRawFlopChart,
  getFlopRangeStrategy,
  allocateHandToFlopStrategy,
  SIZING_MULT_MAP,
  SHORT_STACK_RULES
};

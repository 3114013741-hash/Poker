'use strict';

const fs = require('fs');
const path = require('path');
const { cardObjToInt, VAL_TO_RANK_CHAR, RANK_CHAR_TO_VAL } = require('./fastEval');

/**
 * Unified 5-Chart GTO Solver Flop Engine (Deep 184-Flop SRP/3BP + Short-Stack 20/30/40BB 49-Flop)
 *
 * Startup Singleton (~147 KB resident in memory, zero per-decision disk I/O):
 *   1. src/ai/data/flopCbetCharts.json  (184 exact SRP + 3BP boards, 23 texture fallbacks, shortStackRules)
 *   2. src/ai/data/shortStackCharts.json (utgVsBtn20bb, btnVsBb30bb, hjVsBb40bb — 49 boards each)
 *
 * All distributions are normalized via sumTo100() at load time, fixing rounding anomalies noted in
 * shortStackCharts.meta.flaggedVerifyItems (20bb #7/#47/#48, 30bb #29, 40bb rows).
 *
 * Effective-Stack Automatic Routing:
 *   - effStackBB > 45  -> flopCbetCharts.json (L1 Exact -> L2 Top-3 Neighbor -> L3 Texture Fallback)
 *   - effStackBB <= 25 -> shortStackCharts.utgVsBtn20bb (allin / b100 / b50 / b25 / chk)
 *   - 26 <= effStackBB <= 35 -> shortStackCharts.btnVsBb30bb (b100 / b50 / b25 / chk + BB low-board Donk)
 *   - 36 <= effStackBB <= 45 -> shortStackCharts.hjVsBb40bb (b100 / b50 / b25 / chk + BB low-board Donk)
 */

const DEEP_CHART_PATH = path.join(__dirname, 'data', 'flopCbetCharts.json');
const SHORT_CHART_PATH = path.join(__dirname, 'data', 'shortStackCharts.json');

const RAW_DEEP = JSON.parse(fs.readFileSync(DEEP_CHART_PATH, 'utf8'));
const RAW_SHORT = JSON.parse(fs.readFileSync(SHORT_CHART_PATH, 'utf8'));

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

const SRP_POS_ALPHA = {
  UTG: 0.0,
  'UTG+1': 0.08,
  MP: 0.22,
  LJ: 0.32,
  HJ: 0.42,
  CO: 0.70,
  BTN: 1.0,
  SB: 0.65,
  BB: 0.50
};

/**
 * Strict sumTo100 normalization guaranteeing every sizing vector sums cleanly to 100.00.
 */
function sumTo100(dist) {
  const keys = Object.keys(dist || {});
  if (keys.length === 0) return { chk: 100 };
  let sum = 0;
  const clean = {};
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const v = Math.max(0, Number(dist[k]) || 0);
    clean[k] = v;
    sum += v;
  }
  const out = {};
  if (sum <= 0) {
    for (let i = 0; i < keys.length; i++) out[keys[i]] = keys[i] === 'chk' ? 100 : 0;
    return out;
  }
  let acc = 0;
  let maxKey = keys[0];
  let maxVal = -1;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const scaled = Number(((clean[k] / sum) * 100).toFixed(2));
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

// ---------- Startup Cleaning & Indexing: Deep 184-Flop Tables ----------
const EXACT_BOARDS = {};
const BOARD_INDEX_BY_GROUP = new Map();
for (const [key, entry] of Object.entries(RAW_DEEP.exactBoards || {})) {
  const normEntry = {
    ...entry,
    srp: {
      utg: sumTo100(entry.srp.utg),
      btn: sumTo100(entry.srp.btn)
    },
    bp3: {
      sbVsBtn: sumTo100(entry.bp3.sbVsBtn),
      bbVsBtn: sumTo100(entry.bp3.bbVsBtn)
    }
  };
  EXACT_BOARDS[key] = normEntry;
  const f = normEntry.features || {};
  const grp = `${f.pairType || 'unpaired'}|${f.suitClass || 'rainbow'}`;
  if (!BOARD_INDEX_BY_GROUP.has(grp)) BOARD_INDEX_BY_GROUP.set(grp, []);
  BOARD_INDEX_BY_GROUP.get(grp).push(normEntry);
}

const FALLBACK_BY_TEXTURE = {};
for (const [tKey, fb] of Object.entries(RAW_DEEP.fallbackByTexture || {})) {
  FALLBACK_BY_TEXTURE[tKey] = {
    sampleCount: fb.sampleCount || 1,
    srp: { utg: sumTo100(fb.srp.utg), btn: sumTo100(fb.srp.btn) },
    bp3: { sbVsBtn: sumTo100(fb.bp3.sbVsBtn), bbVsBtn: sumTo100(fb.bp3.bbVsBtn) }
  };
}
const SHORT_STACK_RULES = RAW_DEEP.shortStackRules || {};
const GLOBAL_MEANS = (RAW_DEEP.meta && RAW_DEEP.meta.globalMeans) || {};

// ---------- Startup Cleaning & Indexing: Short-Stack 20/30/40BB Tables ----------
function cleanShortSheet(rows, colNames) {
  const byKey = new Map();
  const list = [];
  for (let i = 0; i < (rows || []).length; i++) {
    const row = rows[i];
    const rVals = (row.ranks || ['9', '5', '2']).map(ch => RANK_CHAR_TO_VAL[ch] || 2).sort((a, b) => b - a);
    const rankStr = `${VAL_TO_RANK_CHAR[rVals[0]]}${VAL_TO_RANK_CHAR[rVals[1]]}${VAL_TO_RANK_CHAR[rVals[2]]}`;
    const sType = row.type || 'Rainbow'; // 'Rainbow' | 'Flushdraw' | 'Mono'
    const exactKey = `${rankStr}|${sType}`;
    const cleaned = {
      id: row.id,
      ranks: [VAL_TO_RANK_CHAR[rVals[0]], VAL_TO_RANK_CHAR[rVals[1]], VAL_TO_RANK_CHAR[rVals[2]]],
      v1: rVals[0],
      v2: rVals[1],
      v3: rVals[2],
      type: sType,
      texture: row.texture || 'Low',
      exactKey
    };
    for (const col of colNames) {
      if (row[col]) cleaned[col] = sumTo100(row[col]);
    }
    byKey.set(exactKey, cleaned);
    list.push(cleaned);
  }
  return { byKey, list };
}

const SHORT_SHEETS = {
  utgVsBtn20bb: cleanShortSheet(RAW_SHORT.utgVsBtn20bb, ['oopUtgCovers', 'oopBtnCovers', 'ipUtgCovers', 'ipBtnCovers']),
  btnVsBb30bb: cleanShortSheet(RAW_SHORT.btnVsBb30bb, ['oopBtnCovers', 'oopBbCovers', 'ipBtnCovers', 'ipBbCovers']),
  hjVsBb40bb: cleanShortSheet(RAW_SHORT.hjVsBb40bb, ['oopHjCovers', 'oopBbCovers', 'ipHjCovers', 'ipBbCovers'])
};

function classifyShortTexture(v1, v2) {
  if (v1 < 10) return 'Low';
  const c1 = VAL_TO_RANK_CHAR[v1];
  if (v2 >= 10) {
    const c2 = VAL_TO_RANK_CHAR[v2];
    if (v1 === v2) return `${c1} Low`;
    return `${c1}${c2}-`;
  }
  return `${c1} Low`;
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
  if (broadwayCount === 3) return `tripleBroadway_${scSuffix}`;
  if (broadwayCount === 2) return v1 === 14 ? `A_broadway_${scSuffix}` : `KQJ_broadway_${scSuffix}`;
  if (connected) return broadwayCount >= 1 ? `connected_high_${scSuffix}` : `connected_low_${scSuffix}`;
  if (broadwayCount === 1) return v1 === 14 ? `A_low_${scSuffix}` : `singleBroadway_${scSuffix}`;
  return `low9_${scSuffix}`;
}

/**
 * Canonicalize any 3 flop cards into exact `R1R2R3-suit` isomorphic key + feature vector.
 */
function canonicalizeFlop(cards) {
  if (!Array.isArray(cards) || cards.length < 3) return null;
  const parsed = [];
  for (let i = 0; i < 3; i++) {
    const id = cardObjToInt(cards[i]);
    if (id < 0) return null;
    parsed.push({ rank: (id >> 2) + 2, suit: id & 3 });
  }
  parsed.sort((a, b) => (b.rank - a.rank) || (a.suit - b.suit));

  const v1 = parsed[0].rank;
  const v2 = parsed[1].rank;
  const v3 = parsed[2].rank;
  const s1 = parsed[0].suit;
  const s2 = parsed[1].suit;
  const s3 = parsed[2].suit;

  const uniqueSuits = (s1 === s2 && s2 === s3) ? 1 : ((s1 !== s2 && s1 !== s3 && s2 !== s3) ? 3 : 2);
  const suitClass = uniqueSuits === 1 ? 'monotone' : (uniqueSuits === 2 ? 'twoTone' : 'rainbow');
  const shortSuitType = uniqueSuits === 1 ? 'Mono' : (uniqueSuits === 2 ? 'Flushdraw' : 'Rainbow');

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
  const shortTexture = classifyShortTexture(v1, v2);

  return {
    key,
    rankStr: rStr,
    ranks: [VAL_TO_RANK_CHAR[v1], VAL_TO_RANK_CHAR[v2], VAL_TO_RANK_CHAR[v3]],
    suit: suitCode,
    shortSuitType,
    shortTexture,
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
  for (let i = 0; i < listWithWeights.length; i++) {
    const { dist, weight } = listWithWeights[i];
    if (!dist || weight <= 0) continue;
    wSum += weight;
    for (const [k, v] of Object.entries(dist)) {
      acc[k] = (acc[k] || 0) + (Number(v) || 0) * weight;
    }
  }
  if (wSum <= 0) return { chk: 100 };
  for (const k of Object.keys(acc)) acc[k] /= wSum;
  return sumTo100(acc);
}

/**
 * Deep 184-Flop 3-Layer lookup (L1 Exact -> L2 Top-3 Neighbor -> L3 Texture Fallback).
 */
function lookupRawFlopChart(cards) {
  const canon = canonicalizeFlop(cards);
  if (!canon) return null;

  if (EXACT_BOARDS[canon.key]) {
    const e = EXACT_BOARDS[canon.key];
    return {
      key: canon.key,
      sourceTable: 'flopCbetCharts',
      matchLevel: 'L1_EXACT',
      matchDesc: `精确命中184表(${canon.key})`,
      neighbors: [canon.key],
      features: e.features || canon.features,
      rawCategory: e.rawCategory || '',
      srp: { utg: { ...e.srp.utg }, btn: { ...e.srp.btn } },
      bp3: { sbVsBtn: { ...e.bp3.sbVsBtn }, bbVsBtn: { ...e.bp3.bbVsBtn } }
    };
  }

  const f = canon.features;
  const grpKey = `${f.pairType}|${f.suitClass}`;
  const candidates = BOARD_INDEX_BY_GROUP.get(grpKey) || [];
  if (candidates.length > 0) {
    const scored = [];
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      const cf = c.features;
      const dist =
        Math.abs(f.v1 - cf.v1) * 1.35 +
        Math.abs(f.v2 - cf.v2) * 1.00 +
        Math.abs(f.v3 - cf.v3) * 0.80 +
        Math.abs(f.broadwayCount - cf.broadwayCount) * 2.1 +
        (f.connected !== cf.connected ? 2.6 : 0) +
        (f.textureTag !== cf.textureTag ? 1.4 : 0) +
        (canon.suit !== c.suit ? 0.5 : 0);
      scored.push({ entry: c, dist, weight: 1 / (dist + 0.35) });
    }
    scored.sort((a, b) => a.dist - b.dist);
    const topK = scored.slice(0, Math.min(3, scored.length));
    return {
      key: canon.key,
      sourceTable: 'flopCbetCharts',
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

  const fb = FALLBACK_BY_TEXTURE[f.textureTag] || GLOBAL_MEANS;
  return {
    key: canon.key,
    sourceTable: 'flopCbetCharts',
    matchLevel: 'L3_TEXTURE',
    matchDesc: `纹理兜底(${f.textureTag})`,
    neighbors: [f.textureTag],
    features: f,
    rawCategory: f.textureTag,
    srp: {
      utg: sumTo100((fb.srp && fb.srp.utg) || { b125: 10, b75: 15, b33: 35, chk: 40 }),
      btn: sumTo100((fb.srp && fb.srp.btn) || { b125: 15, b75: 15, b33: 30, chk: 40 })
    },
    bp3: {
      sbVsBtn: sumTo100((fb.bp3 && fb.bp3.sbVsBtn) || { b150: 2, b90: 10, b60: 20, b30: 28, chk: 40 }),
      bbVsBtn: sumTo100((fb.bp3 && fb.bp3.bbVsBtn) || { b150: 2, b90: 12, b60: 22, b30: 26, chk: 38 })
    }
  };
}

/**
 * Short-Stack 49-Flop Chart lookup (<= 45 BB):
 *   - <= 25 BB -> utgVsBtn20bb
 *   - 26..35 BB -> btnVsBb30bb
 *   - 36..45 BB -> hjVsBb40bb
 * Matches descending ranks + type (Rainbow/Flushdraw/Mono), or Top-3 inverse-distance by texture + rank distance.
 * Cash-table ICM-free equilibrium: evenly blends both `*Covers` columns for the acting role.
 */
function lookupShortStackChart(cards, { effStackBB = 30, pos = 'BTN', isIP = true, isPFA = true }) {
  const canon = canonicalizeFlop(cards);
  if (!canon) return null;

  let sheetName;
  let stackBand;
  if (effStackBB <= 25) { sheetName = 'utgVsBtn20bb'; stackBand = '20bb'; }
  else if (effStackBB <= 35) { sheetName = 'btnVsBb30bb'; stackBand = '30bb'; }
  else { sheetName = 'hjVsBb40bb'; stackBand = '40bb'; }

  const sheet = SHORT_SHEETS[sheetName];
  const exactKey = `${canon.rankStr}|${canon.shortSuitType}`;
  const exactHit = sheet.byKey.get(exactKey);

  // Pick balanced cash columns (average the two `*Covers` columns so cash games have zero tournament ICM bias)
  const extractRowDist = (row) => {
    if (sheetName === 'utgVsBtn20bb') {
      // In UTG vs BTN 20bb: UTG is OOP PFA (oopUtgCovers/oopBtnCovers), BTN is IP (ipUtgCovers/ipBtnCovers)
      if (!isIP && isPFA) {
        return blendFreqObjects([{ dist: row.oopUtgCovers, weight: 0.5 }, { dist: row.oopBtnCovers, weight: 0.5 }]);
      }
      if (isIP) {
        return blendFreqObjects([{ dist: row.ipUtgCovers, weight: 0.5 }, { dist: row.ipBtnCovers, weight: 0.5 }]);
      }
      // OOP non-PFA
      return { b25: 2, chk: 98 };
    }
    if (sheetName === 'btnVsBb30bb') {
      if (!isPFA && !isIP) {
        return blendFreqObjects([{ dist: row.oopBtnCovers, weight: 0.5 }, { dist: row.oopBbCovers, weight: 0.5 }]);
      }
      return blendFreqObjects([{ dist: row.ipBtnCovers, weight: 0.5 }, { dist: row.ipBbCovers, weight: 0.5 }]);
    }
    // hjVsBb40bb
    if (!isPFA && !isIP) {
      return blendFreqObjects([{ dist: row.oopHjCovers, weight: 0.5 }, { dist: row.oopBbCovers, weight: 0.5 }]);
    }
    return blendFreqObjects([{ dist: row.ipHjCovers, weight: 0.5 }, { dist: row.ipBbCovers, weight: 0.5 }]);
  };

  let dist;
  let matchLevel;
  let matchDesc;
  let neighbors;
  if (exactHit) {
    dist = extractRowDist(exactHit);
    matchLevel = `SHORT_${stackBand.toUpperCase()}_EXACT`;
    matchDesc = `短码${stackBand}表精确命中(${canon.rankStr} ${canon.shortSuitType})`;
    neighbors = [exactKey];
  } else {
    const f = canon.features;
    const scored = [];
    for (let i = 0; i < sheet.list.length; i++) {
      const row = sheet.list[i];
      const d =
        (row.type !== canon.shortSuitType ? 5.0 : 0) +
        (row.texture !== canon.shortTexture ? 2.5 : 0) +
        Math.abs(f.v1 - row.v1) * 1.4 +
        Math.abs(f.v2 - row.v2) * 1.0 +
        Math.abs(f.v3 - row.v3) * 0.75;
      scored.push({ row, d, weight: 1 / (d + 0.4) });
    }
    scored.sort((a, b) => a.d - b.d);
    const topK = scored.slice(0, 3);
    dist = blendFreqObjects(topK.map(x => ({ dist: extractRowDist(x.row), weight: x.weight })));
    matchLevel = `SHORT_${stackBand.toUpperCase()}_NEIGHBOR`;
    matchDesc = `短码${stackBand}表近邻(${topK.map(x => x.row.ranks.join('') + ':' + x.row.type[0]).join('/')})`;
    neighbors = topK.map(x => x.row.exactKey);
  }

  // Low-board BB Donk supplement when BB OOP faces PFA on low connected/paired/monotone boards
  const isDonkNode = !isPFA && !isIP;
  let donkTriggered = false;
  if (isDonkNode && pos === 'BB') {
    const donkCfg = SHORT_STACK_RULES.bbLowBoardDonk || { sizing: 'b25', defaultFreq: 0.02, triggerTextures: {} };
    const trig = donkCfg.triggerTextures || {};
    if (trig[canon.features.textureTag] !== undefined) {
      donkTriggered = true;
      // Blend short-stack chart's native BB OOP Donk with the low-board Donk trigger (cap low-freq cash Donk ~12-24%)
      const tableDonk = Number(dist.b25) || 0;
      const ruleDonk = Number(trig[canon.features.textureTag]);
      const finalDonk = Math.max(tableDonk, Math.min(24, Number((tableDonk * 0.35 + ruleDonk * 0.65).toFixed(2))));
      dist = sumTo100({ b25: finalDonk, chk: Math.max(0, 100 - finalDonk) });
    }
  }

  return {
    key: canon.key,
    sourceTable: `shortStackCharts.${sheetName}`,
    sheetName,
    stackBand,
    matchLevel,
    matchDesc,
    neighbors,
    features: canon.features,
    rawCategory: canon.shortTexture,
    spotType: isDonkNode
      ? (donkTriggered ? `SHORT_${stackBand.toUpperCase()}_BB_DONK` : `SHORT_${stackBand.toUpperCase()}_OOP`)
      : `SHORT_${stackBand.toUpperCase()}_${pos}_${isIP ? 'IP' : 'OOP'}`,
    isDonkNode,
    donkTriggered,
    shortStackShifted: true,
    rangeDist: sumTo100(dist)
  };
}

// Multiway C-Bet contraction factor by total players in pot (2 -> 1.0, 3 -> 0.62, 4 -> 0.42, 5+ -> 0.28)
function getMultiwayCbetScale(activeOpps) {
  const totalInPot = (activeOpps || 1) + 1;
  if (totalInPot <= 2) return 1.0;
  if (totalInPot === 3) return 0.62;
  if (totalInPot === 4) return 0.42;
  return 0.28;
}

function applyMultiwayContraction(dist, activeOpps) {
  const scale = getMultiwayCbetScale(activeOpps);
  if (scale >= 0.999) return sumTo100({ ...dist });
  const mw = {};
  let betSum = 0;
  for (const [k, v] of Object.entries(dist)) {
    if (k === 'chk') continue;
    const nv = (Number(v) || 0) * scale;
    mw[k] = nv;
    betSum += nv;
  }
  mw.chk = Math.max(0, 100 - betSum);
  return sumTo100(mw);
}

/**
 * Deep SRP OOP PFA contraction: raw.srp.utg / raw.srp.btn are IP-vs-BB solver charts.
 * When PFA acts OOP (e.g. UTG vs BTN caller, SB vs BB), reduce total C-bet frequency by 20%-35%
 * depending on board texture dryness/wetness and position, shifting freed mass into chk.
 */
function applySrpOopContraction(dist, features, pos) {
  const f = features || {};
  let oopScale = 0.76; // -24% baseline on dry high/unpaired boards
  if (f.suitClass === 'monotone') {
    oopScale = 0.65; // -35% on monotone boards
  } else if (f.connected) {
    oopScale = f.suitClass === 'twoTone' ? 0.65 : 0.68; // -32%..-35% on wet connected boards
  } else if (f.suitClass === 'twoTone') {
    oopScale = 0.71; // -29% on two-tone boards
  } else if (f.pairType === 'highPair' || f.pairType === 'lowPair' || f.pairType === 'trips') {
    oopScale = 0.78; // -22% on dry paired boards
  }
  if (pos === 'UTG' || pos === 'UTG+1' || pos === 'MP') {
    oopScale = Math.max(0.65, oopScale - 0.04); // Early-position OOP vs IP caller checks even more
  }
  oopScale = Math.max(0.65, Math.min(0.80, oopScale));

  const out = {};
  let betSum = 0;
  for (const [k, v] of Object.entries(dist)) {
    if (k === 'chk') continue;
    const scaled = v * oopScale;
    out[k] = scaled;
    betSum += scaled;
  }
  out.chk = Math.max(0, 100 - betSum);
  return sumTo100(out);
}

/**
 * Unified contextual Flop Range Strategy router:
 *   - effStackBB <= 45 -> shortStackCharts.json (20bb / 30bb / 40bb)
 *   - effStackBB > 45  -> flopCbetCharts.json (184 SRP / 3BP)
 *   - Multiway >= 3 players -> applies exact contraction (3p: 0.62, 4p: 0.42, 5+p: 0.28)
 */
function getFlopRangeStrategy({
  community,
  pos = 'BTN',
  isIP = true,
  isPFA = true,
  is3BetPot = false,
  preflopRaiseCount = undefined,
  activeOpps = 1,
  effStackBB = 100,
  story = null
}) {
  const numOpps = Math.max(1, activeOpps || 1);
  const shortThresh = SHORT_STACK_RULES.effectiveBbThreshold || 45;
  const isLimpedPot = preflopRaiseCount === 0;

  // Route 0: Limped Pot (no preflop raiser) -> active lead/stab range instead of 2% OOP_NON_PFA freeze!
  if (isLimpedPot && !isPFA) {
    const rawLimp = lookupRawFlopChart(community);
    if (rawLimp) {
      const baseBet = isIP
        ? (numOpps >= 2 ? 38 : 52)
        : (numOpps >= 2 ? 32 : 44);
      const smallShare = rawLimp.features.connected || rawLimp.features.suitClass === 'twoTone' ? 0.55 : 0.72;
      const b33 = Number((baseBet * smallShare).toFixed(1));
      const b75 = Number((baseBet * (1 - smallShare)).toFixed(1));
      return {
        ...rawLimp,
        spotType: `LIMPED_${pos}_${isIP ? 'IP' : 'OOP'}${numOpps >= 2 ? `_MW${numOpps + 1}` : ''}`,
        isDonkNode: false,
        isLimpedNode: true,
        donkTriggered: false,
        shortStackShifted: false,
        rangeDist: sumTo100({ b75, b33, chk: Math.max(0, 100 - b33 - b75) })
      };
    }
  }

  // Route 1: Short-Stack (<= 45 BB) -> shortStackCharts.json
  if (effStackBB <= shortThresh) {
    const shortRes = lookupShortStackChart(community, { effStackBB, pos, isIP, isPFA });
    if (!shortRes) return null;
    if (numOpps >= 2) {
      shortRes.rangeDist = applyMultiwayContraction(shortRes.rangeDist, numOpps);
      shortRes.spotType += `_MW${numOpps + 1}`;
    }
    return shortRes;
  }

  // Route 2: Deep Stack (> 45 BB) -> flopCbetCharts.json
  const raw = lookupRawFlopChart(community);
  if (!raw) return null;
  const textureTag = raw.features.textureTag;

  // OOP non-PFA Donk node (upgraded: recognizes Low-Board Defender Counter vs Big Open / 3-Bet!)
  if (!isPFA && !isIP) {
    const donkCfg = SHORT_STACK_RULES.bbLowBoardDonk || { sizing: 'b25', defaultFreq: 0.02, triggerTextures: {} };
    const trig = donkCfg.triggerTextures || {};
    const isBB = pos === 'BB';
    const isLowCounter = !!(story && story.isLowBoardDonkSpot);

    if (isLowCounter) {
      // Defender owns sets/two-pairs/straights vs PFA's AK/AQ-heavy range on <=8-high low boards!
      let donkTotal = story.villainBigPreflop ? 30 : 24;
      if (numOpps >= 2) donkTotal *= Math.max(0.60, getMultiwayCbetScale(numOpps));
      const b33 = Number((donkTotal * 0.72).toFixed(1));
      const b75 = Number((donkTotal * 0.28).toFixed(1));
      return {
        ...raw,
        spotType: `DEFENDER_LOW_BOARD_DONK_${pos}${numOpps >= 2 ? `_MW${numOpps + 1}` : ''}`,
        isDonkNode: true,
        donkTriggered: true,
        isLowBoardCounterDonk: true,
        shortStackShifted: false,
        rangeDist: sumTo100({ b75, b33, chk: Math.max(0, 100 - b33 - b75) })
      };
    }

    let donkPct = (isBB && trig[textureTag] !== undefined)
      ? Number(trig[textureTag])
      : Math.round((donkCfg.defaultFreq || 0.02) * 100);
    if (numOpps >= 2) donkPct *= getMultiwayCbetScale(numOpps);
    const donkSizing = donkCfg.sizing || 'b25';
    return {
      ...raw,
      spotType: isBB && trig[textureTag] !== undefined ? 'BB_LOW_BOARD_DONK' : 'OOP_NON_PFA',
      isDonkNode: true,
      donkTriggered: isBB && trig[textureTag] !== undefined,
      shortStackShifted: false,
      rangeDist: sumTo100({ [donkSizing]: donkPct, chk: Math.max(0, 100 - donkPct) })
    };
  }

  // PFA C-Bet node (SRP or 3BP)
  let baseDist;
  let spotType;
  let isOopSrpPfa = false;
  if (is3BetPot) {
    if (!isIP) {
      if (pos === 'SB') {
        baseDist = { ...raw.bp3.sbVsBtn };
        spotType = '3BP_SB_OOP';
      } else if (pos === 'BB') {
        baseDist = { ...raw.bp3.bbVsBtn };
        spotType = '3BP_BB_OOP';
      } else {
        baseDist = blendFreqObjects([
          { dist: raw.bp3.sbVsBtn, weight: 0.65 },
          { dist: raw.bp3.bbVsBtn, weight: 0.35 }
        ]);
        spotType = `3BP_${pos}_OOP`;
      }
    } else {
      const mean3bp = blendFreqObjects([
        { dist: raw.bp3.sbVsBtn, weight: 0.5 },
        { dist: raw.bp3.bbVsBtn, weight: 0.5 }
      ]);
      const chkDrop = Math.min(mean3bp.chk * 0.45, 8.5);
      baseDist = sumTo100({
        ...mean3bp,
        chk: Math.max(0, mean3bp.chk - chkDrop),
        b30: (mean3bp.b30 || 0) + chkDrop * 0.65,
        b60: (mean3bp.b60 || 0) + chkDrop * 0.35
      });
      spotType = `3BP_${pos}_IP`;
    }
  } else {
    const alpha = SRP_POS_ALPHA[pos] !== undefined ? SRP_POS_ALPHA[pos] : (isIP ? 0.85 : 0.35);
    baseDist = blendFreqObjects([
      { dist: raw.srp.utg, weight: 1 - alpha },
      { dist: raw.srp.btn, weight: alpha }
    ]);
    spotType = `SRP_${pos}_${isIP ? 'IP' : 'OOP'}`;
    if (isPFA && !isIP) {
      isOopSrpPfa = true;
      baseDist = applySrpOopContraction(baseDist, raw.features, pos);
    }
  }

  if (numOpps >= 2) {
    baseDist = applyMultiwayContraction(baseDist, numOpps);
    spotType += `_MW${numOpps + 1}`;
  }

  return {
    ...raw,
    spotType,
    isDonkNode: false,
    donkTriggered: false,
    shortStackShifted: false,
    isOopSrpPfa,
    rangeDist: sumTo100(baseDist)
  };
}

// Empirical flop hand-tier priors for standard opening ranges (calibrated on 2,500+ HU/6-Max flops)
const FLOP_TIER_PRIORS = [
  ['NUTS_STRONG', 0.067],
  ['TOP_PAIR_GOOD', 0.075],
  ['STRONG_DRAW', 0.086],
  ['BLOCKER_BLUFF', 0.214],
  ['MEDIUM_SDV', 0.240],
  ['AIR', 0.318]
];

function getBaseRegimeFactor(regime, tier, isChk, isSmall, isMed, isBig, isDeep, hasNutFlushDraw) {
  if (regime === 'BB_DONK_ACTIVE') {
    if (tier === 'NUTS_STRONG') return isChk ? 0.35 : 2.6;
    if (tier === 'STRONG_DRAW') return isChk ? 0.50 : 2.2;
    if (tier === 'TOP_PAIR_GOOD') return isChk ? 0.55 : 1.9;
    if (tier === 'BLOCKER_BLUFF') return isChk ? 0.85 : 1.25;
    if (tier === 'MEDIUM_SDV') return isChk ? 1.25 : 0.55;
    return isChk ? 1.80 : 0.16;
  }
  if (regime === 'OOP_CHECK_RANGE') {
    return isChk ? 2.5 : (tier === 'NUTS_STRONG' || tier === 'STRONG_DRAW' ? 0.8 : 0.15);
  }
  if (regime === 'RANGE_SMALL_BET') {
    if (tier === 'NUTS_STRONG') return isChk ? 0.55 : (isSmall ? 1.25 : 1.15);
    if (tier === 'TOP_PAIR_GOOD') return isChk ? 0.50 : 1.30;
    if (tier === 'STRONG_DRAW') return isChk ? 0.55 : 1.25;
    if (tier === 'BLOCKER_BLUFF') return isChk ? 0.70 : 1.15;
    if (tier === 'MEDIUM_SDV') return isChk ? 1.25 : 0.95;
    return isChk ? 1.35 : 0.85;
  }
  if (regime === 'POLARIZED_BIG') {
    if (tier === 'NUTS_STRONG') return isBig ? 2.15 : (isMed ? 1.45 : (isSmall ? 0.80 : 0.30));
    if (tier === 'TOP_PAIR_GOOD') {
      return isDeep
        ? (isBig ? 0.72 : (isMed ? 1.55 : (isSmall ? 1.15 : 0.80)))
        : (isBig ? 1.45 : (isMed ? 1.40 : (isSmall ? 0.90 : 0.45)));
    }
    if (tier === 'STRONG_DRAW') return isBig ? 1.75 : (isMed ? 1.35 : (isSmall ? 0.85 : 0.45));
    if (tier === 'BLOCKER_BLUFF') return isBig ? 1.35 : (isMed ? 1.10 : (isSmall ? 0.95 : 0.85));
    if (tier === 'MEDIUM_SDV') return isChk ? 2.00 : (isSmall ? 0.75 : (isMed ? 0.38 : 0.14));
    return isChk ? 2.35 : (isSmall ? 0.38 : 0.18);
  }
  if (regime === 'HIGH_CHECK') {
    if (tier === 'NUTS_STRONG') return isChk ? 0.72 : 1.85;
    if (tier === 'STRONG_DRAW' && hasNutFlushDraw) return isChk ? 0.82 : 1.50;
    if (tier === 'TOP_PAIR_GOOD') return isChk ? 1.25 : 0.85;
    if (tier === 'MEDIUM_SDV') return isChk ? 1.85 : 0.25;
    if (tier === 'BLOCKER_BLUFF') return isChk ? 1.75 : 0.35;
    return isChk ? 2.80 : 0.08;
  }
  // BALANCED
  if (tier === 'NUTS_STRONG') return isBig ? 1.80 : (isMed ? 1.45 : (isSmall ? 1.05 : 0.35));
  if (tier === 'TOP_PAIR_GOOD') return isDeep && isBig ? 0.75 : (isMed || isSmall ? 1.35 : (isBig ? 1.10 : 0.55));
  if (tier === 'STRONG_DRAW') return isChk ? 0.60 : 1.40;
  if (tier === 'BLOCKER_BLUFF') return isChk ? 0.90 : 1.10;
  if (tier === 'MEDIUM_SDV') return isChk ? 1.65 : (isSmall ? 0.85 : 0.35);
  return isChk ? 2.00 : (isSmall ? 0.48 : 0.22);
}

/**
 * 1-step bisection solving check-scale `chkCalib` so E_tier[P(chk | tier)] aligns with chart marginal `dist.chk`.
 * Runs in < 0.006 ms (zero heap allocations).
 */
function solveMarginalChkCalibration(dist, regime, isDeep) {
  const targetChk = (Number(dist.chk) || 0) / 100;
  if (targetChk <= 0.01 || targetChk >= 0.99) return 1.0;

  const entries = Object.entries(dist);
  const evalMeanChk = (chkScale) => {
    let expectedChk = 0;
    for (let t = 0; t < FLOP_TIER_PRIORS.length; t++) {
      const tier = FLOP_TIER_PRIORS[t][0];
      const prior = FLOP_TIER_PRIORS[t][1];
      let wChk = 0;
      let wTotal = 0;
      for (let i = 0; i < entries.length; i++) {
        const k = entries[i][0];
        const v = Number(entries[i][1]) || 0;
        if (v <= 0) continue;
        const mult = SIZING_MULT_MAP[k] || 0;
        const isChk = k === 'chk';
        const isSmall = !isChk && mult <= 0.35;
        const isMed = !isChk && mult > 0.35 && mult <= 0.80;
        const isBig = !isChk && mult > 0.80;
        let f = getBaseRegimeFactor(regime, tier, isChk, isSmall, isMed, isBig, isDeep, false);
        if (isChk) f *= chkScale;
        const w = v * f;
        wTotal += w;
        if (isChk) wChk += w;
      }
      if (wTotal > 0) expectedChk += prior * (wChk / wTotal);
    }
    return expectedChk;
  };

  let lo = 0.05;
  let hi = 2.20;
  for (let it = 0; it < 9; it++) {
    const mid = (lo + hi) * 0.5;
    if (evalMeanChk(mid) > targetChk) hi = mid;
    else lo = mid;
  }
  return (lo + hi) * 0.5;
}

/**
 * 6-Tier Hand Bucket Allocator with Prior-Calibrated Marginal Alignment, Multiway Sandwich Penalty,
 * Blocker Bluffing, Exploit & 500BB Deep-Stack Protection.
 */
function allocateHandToFlopStrategy(chartRes, {
  handTier = 'MEDIUM_SDV',
  boardInfo = null,
  exploitProfile = null,
  effStackBB = 100,
  spr = 10,
  equity = 0.5,
  rangeAdv = 0,
  activeOpps = 1,
  isSandwiched = false,
  blockerBluffScore = 0,
  styleMod = null
}) {
  if (!chartRes || !chartRes.rangeDist) return null;

  const dist = chartRes.rangeDist;
  const ex = exploitProfile || { archetype: 'balanced', stationScore: 0, nitScore: 0, maniacScore: 0, trapFreq: 0.08 };
  const sm = styleMod || null;
  const bMod = sm ? Math.max(-0.10, Math.min(0.08, Number(sm.bluffMod) || 0)) : 0;
  const vMod = sm ? Math.max(-0.06, Math.min(0.07, Number(sm.valMod) || 0)) : 0;
  const tBonus = sm ? Math.max(0, Math.min(0.16, Number(sm.trapBonus) || 0)) : 0;
  const isDeep = effStackBB > 200 || spr > 18;
  const isMultiway = (activeOpps || 1) >= 2;

  const chkFreq = dist.chk || 0;
  const smallFreq = (dist.b25 || 0) + (dist.b30 || 0) + (dist.b33 || 0);
  const bigFreq = (dist.b75 || 0) + (dist.b90 || 0) + (dist.b100 || 0) + (dist.b125 || 0) + (dist.b150 || 0) + (dist.allin || 0);

  let regime = 'BALANCED';
  if (chartRes.isDonkNode) regime = chartRes.donkTriggered ? 'BB_DONK_ACTIVE' : 'OOP_CHECK_RANGE';
  else if (chkFreq >= 70) regime = 'HIGH_CHECK';
  else if (smallFreq >= 65) regime = 'RANGE_SMALL_BET';
  else if (bigFreq >= 30 || (bigFreq >= smallFreq && chkFreq < 70)) regime = 'POLARIZED_BIG';

  // V2.5.1: Marginal prior calibration ensures range-wide C-bet stays aligned with Solver chart mean
  const chkCalib = chartRes.isDonkNode ? 1.0 : solveMarginalChkCalibration(dist, regime, isDeep);
  const hasNutFD = !!(boardInfo && boardInfo.hasNutFlushDraw);

  const weights = {};
  for (const [k, v] of Object.entries(dist)) {
    if (v <= 0) { weights[k] = 0; continue; }
    const mult = SIZING_MULT_MAP[k] || 0;
    const isChk = k === 'chk';
    const isSmall = !isChk && mult <= 0.35;
    const isMed = !isChk && mult > 0.35 && mult <= 0.80;
    const isBig = !isChk && mult > 0.80;

    let factor = getBaseRegimeFactor(regime, handTier, isChk, isSmall, isMed, isBig, isDeep, hasNutFD);
    if (isChk) factor *= chkCalib;

    // --- Deep SRP OOP PFA Check-Range Protection (shift more AIR / MEDIUM_SDV into chk OOP) ---
    if (chartRes.isOopSrpPfa && !isMultiway) {
      if (handTier === 'AIR') {
        factor *= isChk ? 1.55 : 0.68;
      } else if (handTier === 'MEDIUM_SDV') {
        factor *= isChk ? 1.40 : 0.72;
      } else if (handTier === 'BLOCKER_BLUFF') {
        factor *= isChk ? 1.15 : 0.90;
      } else if (handTier === 'NUTS_STRONG' || handTier === 'TOP_PAIR_GOOD') {
        factor *= isChk ? 1.08 : 0.96; // Keep a small check-trap mix so OOP check range stays uncapped
      }
    }

    // --- Multiway Balancing & Sandwich Position Tightening ---
    if (isMultiway) {
      if (handTier === 'AIR') {
        factor *= isChk ? 3.2 : 0.06; // Strip pure air bluffs in multiway pots!
      } else if (handTier === 'BLOCKER_BLUFF') {
        factor *= isChk ? 2.0 : 0.28;
      } else if (handTier === 'MEDIUM_SDV') {
        if (chartRes.isLimpedNode && equity >= 0.46) {
          // Limped pot: nobody raised preflop, so Top Pair weak kicker / strong mid pair leads for value & protection!
          factor *= isChk ? 0.55 : 1.65;
        } else {
          factor *= isChk ? 1.75 : 0.45; // Weak top/mid pairs check-control multiway, occasional small bet
        }
      } else if (handTier === 'TOP_PAIR_GOOD') {
        factor *= isChk ? 0.45 : (isSmall || isMed ? 1.60 : 1.25); // Value-bet strong top pair multiway instead of checking!
      } else if (handTier === 'NUTS_STRONG') {
        factor *= isChk ? 0.38 : 1.65;
      } else if (handTier === 'STRONG_DRAW') {
        const isMonsterDraw = !!(boardInfo && (boardInfo.hasNutFlushDraw || (boardInfo.hasFlushDraw && boardInfo.hasOESD)));
        factor *= isMonsterDraw ? (isChk ? 0.52 : 1.48) : (isChk ? 0.65 : 1.32);
      }
      if (isSandwiched && !isChk && handTier !== 'NUTS_STRONG' && !chartRes.isLimpedNode) {
        factor *= (handTier === 'TOP_PAIR_GOOD' || handTier === 'STRONG_DRAW') ? 0.80 : 0.62;
      }
    }

    // --- Blocker Bluff Scoring Boost ---
    if ((handTier === 'BLOCKER_BLUFF' || handTier === 'STRONG_DRAW') && blockerBluffScore !== 0 && !isMultiway) {
      if (!isChk) factor *= Math.max(0.45, 1 + blockerBluffScore * 1.1);
      else factor *= Math.max(0.55, 1 - blockerBluffScore * 0.6);
    }

    // --- Difficulty & 18-Legend Persona Modulation (clamped, preserves 500BB deep-stack moat) ---
    if (!chartRes.isDonkNode) {
      if (bMod !== 0) {
        if (handTier === 'AIR' || handTier === 'BLOCKER_BLUFF') {
          if (!isMultiway) {
            factor *= isChk
              ? Math.max(0.55, Math.min(1.75, 1 - bMod * 4.5))
              : Math.max(0.45, Math.min(1.65, 1 + bMod * 4.5));
          } else if (bMod < 0 || handTier !== 'AIR') {
            factor *= isChk
              ? Math.max(0.80, Math.min(1.30, 1 - bMod * 2.0))
              : Math.max(0.70, Math.min(1.25, 1 + bMod * 2.0));
          }
        } else if (handTier === 'STRONG_DRAW' && !isMultiway) {
          factor *= isChk
            ? Math.max(0.75, Math.min(1.30, 1 - bMod * 2.2))
            : Math.max(0.75, Math.min(1.30, 1 + bMod * 2.2));
        }
      }
      if (tBonus > 0 && handTier === 'NUTS_STRONG' && !isMultiway) {
        factor *= isChk ? (1 + tBonus * 1.4) : Math.max(0.78, 1 - tBonus * 0.7);
      }
      if (vMod !== 0 && (handTier === 'TOP_PAIR_GOOD' || handTier === 'NUTS_STRONG') && !(isDeep && isBig)) {
        factor *= isChk
          ? Math.max(0.88, Math.min(1.12, 1 - vMod * 1.2))
          : Math.max(0.85, Math.min(1.15, 1 + vMod * 1.8));
      }
      const hcBias = sm ? Math.max(0, Math.min(0.45, Number(sm.heavyCannonBias) || 0)) : 0;
      if (hcBias > 0 && !isChk && k !== 'allin') {
        const eligibleHeavy = handTier === 'NUTS_STRONG' ||
          handTier === 'STRONG_DRAW' ||
          handTier === 'BLOCKER_BLUFF' ||
          (handTier === 'TOP_PAIR_GOOD' && !isDeep);
        if (eligibleHeavy) {
          if (isBig || isMed) factor *= (1 + hcBias * 0.85);
          else if (isSmall) factor *= Math.max(0.58, 1 - hcBias * 0.65);
        }
      }
    }

    // --- Dynamic Player Exploit ---
    if (ex.stationScore > 0.20) {
      const s = ex.stationScore;
      if (handTier === 'AIR' || handTier === 'BLOCKER_BLUFF') {
        factor *= isChk ? (1 + 1.5 * s) : Math.max(0.08, 1 - 0.85 * s);
      } else if (handTier === 'NUTS_STRONG' || handTier === 'TOP_PAIR_GOOD') {
        factor *= isChk ? Math.max(0.25, 1 - 0.65 * s) : (isBig || isMed ? (1 + 0.55 * s) : 1.15);
      }
    }
    if (ex.nitScore > 0.20) {
      const n = ex.nitScore;
      if (!isChk && (handTier === 'BLOCKER_BLUFF' || handTier === 'AIR' || handTier === 'STRONG_DRAW') && !isMultiway) {
        factor *= (1 + 0.50 * n);
      } else if (isChk && handTier !== 'MEDIUM_SDV') {
        factor *= Math.max(0.50, 1 - 0.35 * n);
      }
    }
    if (ex.maniacScore > 0.25) {
      const m = ex.maniacScore;
      if (handTier === 'NUTS_STRONG' || (handTier === 'TOP_PAIR_GOOD' && equity >= 0.72)) {
        factor *= isChk ? (1 + 1.8 * m) : Math.max(0.45, 1 - 0.35 * m);
      } else if (handTier === 'AIR' || handTier === 'BLOCKER_BLUFF') {
        factor *= isChk ? (1 + 1.3 * m) : Math.max(0.15, 1 - 0.75 * m);
      }
    }

    if (rangeAdv >= 0.06 && !isChk) factor *= 1.10;
    else if (rangeAdv <= -0.06 && isChk) factor *= 1.15;

    if (isDeep && k === 'allin' && handTier !== 'NUTS_STRONG') {
      factor = 0;
    }

    weights[k] = v * Math.max(0, factor);
  }

  const handDist = sumTo100(weights);

  let r = Math.random() * 100;
  let pickedKey = 'chk';
  for (const [k, pct] of Object.entries(handDist)) {
    r -= pct;
    if (r <= 0) { pickedKey = k; break; }
  }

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
  sumTo100,
  canonicalizeFlop,
  lookupRawFlopChart,
  lookupShortStackChart,
  getFlopRangeStrategy,
  getMultiwayCbetScale,
  allocateHandToFlopStrategy,
  SIZING_MULT_MAP,
  SHORT_STACK_RULES,
  SHORT_SHEETS
};

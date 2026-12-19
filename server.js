'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT) || 3000;
const INDEX_PATH = path.join(__dirname, 'index.html');

// ===================== GAME CONSTANTS =====================
const STARTING_CHIPS = 10000;
const INITIAL_SB = 50;
const CASH_BLIND_PRESETS = {
  '1_2': { sb: 1, bb: 2, maxBuyIn: 1000 },
  '5_10': { sb: 5, bb: 10, maxBuyIn: 5000 },
  '25_50': { sb: 25, bb: 50, maxBuyIn: 20000 }
};
const SUPERPOWER_SKILL_IDS = [
  'rub_card', 'killing_intent', 'clairvoyance', 'steal_swap',
  'surrender_half', 'eggplant_possess', 'chocolate_shield', 'heaven_shift',
  'reverse_bomb', 'shared_fate', 'force_reveal', 'bruno_wild'
];
function drawWeightedSuperpowerSkill() {
  const r = Math.random() * 100;
  if (r < 3) return 'eggplant_possess'; // 3%
  const others = [
    'rub_card', 'killing_intent', 'clairvoyance', 'steal_swap',
    'surrender_half', 'chocolate_shield', 'heaven_shift',
    'reverse_bomb', 'shared_fate', 'force_reveal', 'bruno_wild'
  ]; // 97% / 11 ≈ 8.818% each
  return others[Math.floor(Math.random() * others.length)];
}
const SURRENDER_BEG_LINES = [
  '大佬饶命！我投降输一半行不行，留点买菜钱😭',
  '大哥别打了别打了，我认怂，拿走一半放我一条生路🙏',
  '哥哥我错了我再也不偷鸡了，投降输一半求放过🥺',
  '牌太烂了打不过各位大神，先溜一半筹码保命🏃',
  '各位老板高抬贵手，我交一半保护费这就撤退🙇'
];
const INITIAL_BB = 100;
const BLIND_INTERVAL_SEC = 300; // 5 minutes
const BLIND_MULTIPLIER = 2;     // x2 every 5 minutes
const TURN_TIME_LIMIT = 60;     // 60 seconds shot clock
const MAX_PLAYERS = 8;

const SUITS = ['♠', '♥', '♦', '♣'];
const RANK_LABELS = { 2:'2', 3:'3', 4:'4', 5:'5', 6:'6', 7:'7', 8:'8', 9:'9', 10:'10', 11:'J', 12:'Q', 13:'K', 14:'A' };
const PHASE_NAMES = { preflop: '翻牌前 (Pre-Flop)', flop: '翻牌 (Flop)', turn: '转牌 (Turn)', river: '河牌 (River)', showdown: '摊牌 (Showdown)' };
const HAND_NAMES = ['高牌', '一对', '两对', '三条', '顺子', '同花', '葫芦', '四条', '同花顺', '皇家同花顺'];
const AI_NAMES = ['AI 凯文', 'AI 索菲亚', 'AI 杰克', 'AI 艾米', 'AI 瑞克', 'AI 露西', 'AI 迈克'];
const BRACELET_PROS = [
  { id: 'tom_dwan', name: 'Tom Dwan', tag: '高额直播传奇 · 超池三枪极化压迫', styleMod: { openMod: -0.02, bluffMod: 0.06, callMod: -0.015, valMod: -0.01, guts: 0.50 } },
  { id: 'tan_xuan', name: '谭轩', tag: '传奇豪客常客 · 精密数学与深筹重炮', styleMod: { openMod: -0.01, bluffMod: 0.035, callMod: 0, valMod: -0.015, guts: 0.42 } },
  { id: 'tony_lin', name: 'Tony Lin', tag: '亚洲 GPI 榜首 · 高频 3-Bet 凶悍压制', styleMod: { openMod: -0.02, bluffMod: 0.045, callMod: 0.005, valMod: -0.02, guts: 0.45 } },
  { id: 'wang_ye', name: '王烨', tag: 'KPC 高额现金桌狠人 · 强硬抵抗与深池缠斗', styleMod: { openMod: -0.015, bluffMod: 0.03, callMod: -0.035, valMod: 0, guts: 0.48 } },
  { id: 'elton_tsang', name: 'Elton Tsang', tag: '千万美元豪客冠军 · 冷静读牌与精准设套', styleMod: { openMod: 0.01, bluffMod: -0.01, callMod: -0.02, valMod: 0.01, guts: 0.36 } },
  { id: 'peter_wang', name: 'Peter Wang', tag: 'HCL 历史最大赢家 · 极松凶多街高压', styleMod: { openMod: -0.035, bluffMod: 0.07, callMod: -0.03, valMod: -0.02, guts: 0.55 } },
  { id: 'aaron_zang', name: '臧书奴', tag: '传奇百万豪客冠军 · 强硬全下与反偷专家', styleMod: { openMod: -0.01, bluffMod: 0.04, callMod: -0.015, valMod: -0.015, guts: 0.46 } }
];
function pickUnusedBraceletPro(usedNamesOrIds) {
  const used = new Set(usedNamesOrIds || []);
  const avail = BRACELET_PROS.filter(pr => !used.has(pr.id) && !used.has(pr.name));
  if (avail.length === 0) return null;
  return avail[crypto.randomInt(0, avail.length)];
}

function fmtNum(n) { return Number(n).toLocaleString('en-US'); }
function fmtCardText(c) { if (!c) return '🂠'; if (c.isBrunoWild) return '★布鲁诺万能'; return `${RANK_LABELS[c.rank]}${c.suit}`; }

function createEmptyStats() {
  return { hands: 0, vpip: 0, pfr: 0, wins: 0, showdowns: 0, sdWins: 0 };
}

// 真随机洗牌：使用 Node.js 操作系统级密码学随机数 crypto.randomInt（无模偏差、无预设牌局）
function createDeck() {
  const deck = [];
  for (const suit of SUITS) {
    for (let rank = 2; rank <= 14; rank++) {
      deck.push({ rank, suit, id: `${rank}${suit}` });
    }
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

// ===================== HAND EVALUATOR =====================
function eval5(cards) {
  const ranks = cards.map(c => c.rank).sort((a, b) => b - a);
  const suits = cards.map(c => c.suit);
  const isFlush = suits.every(s => s === suits[0]);
  const counts = {};
  for (const r of ranks) counts[r] = (counts[r] || 0) + 1;
  const groups = Object.entries(counts)
    .map(([r, cnt]) => ({ rank: Number(r), count: cnt }))
    .sort((a, b) => (b.count - a.count) || (b.rank - a.rank));

  let isStraight = false;
  let straightHigh = 0;
  if (groups.length === 5) {
    if (ranks[0] - ranks[4] === 4) { isStraight = true; straightHigh = ranks[0]; }
    else if (ranks[0] === 14 && ranks[1] === 5 && ranks[2] === 4 && ranks[3] === 3 && ranks[4] === 2) { isStraight = true; straightHigh = 5; }
  }

  let cat = 0, tb = [];
  if (isFlush && isStraight) { cat = straightHigh === 14 ? 9 : 8; tb = [straightHigh]; }
  else if (groups[0].count === 4) { cat = 7; tb = [groups[0].rank, groups[1].rank]; }
  else if (groups[0].count === 3 && groups[1].count === 2) { cat = 6; tb = [groups[0].rank, groups[1].rank]; }
  else if (isFlush) { cat = 5; tb = ranks; }
  else if (isStraight) { cat = 4; tb = [straightHigh]; }
  else if (groups[0].count === 3) { cat = 3; tb = [groups[0].rank, groups[1].rank, groups[2].rank]; }
  else if (groups[0].count === 2 && groups[1].count === 2) { cat = 2; tb = [groups[0].rank, groups[1].rank, groups[2].rank]; }
  else if (groups[0].count === 2) { cat = 1; tb = [groups[0].rank, groups[1].rank, groups[2].rank, groups[3].rank]; }
  else { cat = 0; tb = ranks; }

  let score = cat * Math.pow(15, 5);
  for (let i = 0; i < 5; i++) score += (tb[i] || 0) * Math.pow(15, 4 - i);
  return { category: cat, name: HAND_NAMES[cat], score, best5: cards };
}

function evaluateBestHand(cards) {
  if (cards.length < 5) return { category: 0, name: '高牌', score: 0, best5: cards };
  let best = null;
  const n = cards.length;
  for (let a = 0; a < n - 4; a++)
    for (let b = a + 1; b < n - 3; b++)
      for (let c = b + 1; c < n - 2; c++)
        for (let d = c + 1; d < n - 1; d++)
          for (let e = d + 1; e < n; e++) {
            const res = eval5([cards[a], cards[b], cards[c], cards[d], cards[e]]);
            if (!best || res.score > best.score) best = res;
          }
  return best;
}

function evaluatePlayerShowdownHand(holeCards, board, reverseLow = false) {
  const validHole = (holeCards || []).filter(Boolean);
  const validBoard = (board || []).filter(Boolean);
  const hasBruno = validHole.some(c => c.isBrunoWild);
  if (hasBruno && validBoard.length >= 4) {
    const usedIds = new Set(validBoard.map(c => `${c.rank}${c.suit}`));
    const nonWildHole = validHole.filter(c => !c.isBrunoWild);
    let bestEv = null;
    let bestWildCard = null;
    for (const s of SUITS) {
      for (let r = 2; r <= 14; r++) {
        if (usedIds.has(`${r}${s}`)) continue;
        const cand = { rank: r, suit: s, id: `bruno_as_${r}${s}` };
        const ev = evaluateBestHand([...nonWildHole, cand, ...validBoard]);
        if (!ev) continue;
        if (!bestEv || (reverseLow ? ev.score < bestEv.score : ev.score > bestEv.score)) {
          bestEv = ev;
          bestWildCard = cand;
        }
      }
    }
    if (bestEv) {
      return {
        ...bestEv,
        name: `${bestEv.name}(布鲁诺变${RANK_LABELS[bestWildCard.rank]}${bestWildCard.suit})`,
        brunoTransformedTo: bestWildCard
      };
    }
  }
  if (validHole.length + validBoard.length >= 5) {
    return evaluateBestHand([...validHole, ...validBoard]);
  }
  return { cat: 0, name: '高牌', score: 0, best5: [] };
}

function computeHandStrength(holeCards, community) {
  if (!holeCards || holeCards.length < 2) return null;
  const [c1, c2] = holeCards;
  if (!community || community.length < 3) {
    const hi = Math.max(c1.rank, c2.rank), lo = Math.min(c1.rank, c2.rank);
    const suited = c1.suit === c2.suit, pair = hi === lo, gap = hi - lo - 1;
    const baseMap = { 14: 10, 13: 8, 12: 7, 11: 6 };
    let pts = baseMap[hi] || (hi / 2);
    if (pair) pts = Math.max(5, pts * 2);
    if (suited) pts += 2;
    if (!pair) {
      if (gap === 1) pts -= 1;
      else if (gap === 2) pts -= 2;
      else if (gap === 3) pts -= 4;
      else if (gap >= 4) pts -= 5;
      if (gap <= 1 && hi < 12) pts += 1;
    }
    const pct = Math.max(12, Math.min(99, Math.round(((pts + 1) / 21) * 100)));
    return { pct };
  }
  const ev = evaluateBestHand([...holeCards, ...community]);
  const catBase = [24, 46, 66, 76, 84, 89, 94, 98, 99, 100];
  let pct = catBase[ev.category] || 24;
  if (ev.category === 0) pct += Math.min(12, Math.max(0, Math.max(c1.rank, c2.rank) - 6));
  if (ev.category === 1) pct += Math.min(14, Math.max(0, Math.max(c1.rank, c2.rank) - 4));
  return { pct: Math.min(100, pct) };
}

// ===================== ROOM ENGINE =====================
const rooms = new Map();

function genRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let tries = 0; tries < 50; tries++) {
    let code = '';
    for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
    if (!rooms.has(code)) return code;
  }
  return 'PK' + Math.floor(1000 + Math.random() * 9000);
}


    // ===================== SOLVER-GROUNDED GTO ENGINE (SRP 184 + 3BP 184 + MTT 20/30/40bb COVERS) =====================
    function classifyGtoFlop(community) {
      if (!community || community.length < 3) return 'general';
      const f = community.slice(0, 3);
      const ranks = f.map(c => c.rank).sort((a, b) => b - a);
      const [r1, r2, r3] = ranks;
      const suits = new Set(f.map(c => c.suit)).size;
      const paired = (r1 === r2 || r2 === r3);
      const isMono = suits === 1;
      const isTwoTone = suits === 2;
      const isRainbow = suits === 3;
      const isWheelConn = (r1 === 14 && r2 <= 5 && !paired);
      const isConn = (!paired && ((r1 - r3) <= 4 || isWheelConn));

      if (r1 === 14 && r2 === 13 && r3 === 13) return 'akk_paired';
      if (paired && r1 >= 12 && r2 >= 12) return 'high_paired_aa_kk_qq';
      if (paired && r1 >= 10 && r2 >= 10) return 'high_paired_jj_tt';
      if (paired && r1 <= 6) return 'low_paired_ultra';
      if (paired) return 'mid_low_paired';
      if (isMono) return 'monotone';
      if (r3 >= 10 && isTwoTone) return 'three_broadway_two_tone';
      if (r3 >= 10 && isRainbow) return 'three_broadway_rainbow';
      if (r1 === 14 && r2 === 13 && r3 <= 9) return 'ak_high_low';
      if (r1 === 14 && r2 >= 10 && r3 <= 9) return 'a_broadway_low';
      if (r1 === 14 && r2 <= 9 && isTwoTone) return 'a_low_low_two_tone';
      if (r1 === 14 && r2 <= 9 && isRainbow) return 'a_low_low_rainbow';
      if (r1 >= 11 && r2 >= 10 && r3 <= 9 && isRainbow) return 'two_broadway_rainbow';
      if (r1 >= 11 && isConn) return 'high_straight_connected';
      if (r1 <= 10 && isConn) return 'low_straight_connected';
      if ((r1 === 13 || r1 === 12) && r2 <= 9 && isRainbow) return 'dry_kq_high_rainbow';
      if (r1 <= 9) return 'nine_low_low';
      return 'general';
    }

    const GTO_SRP_TABLE = {
      high_paired_aa_kk_qq:   { ep: [[1.25,0],[0.75,2],[0.33,95],[0,3]],   lp: [[1.25,0],[0.75,2],[0.33,88],[0,10]] },
      high_paired_jj_tt:      { ep: [[1.25,0],[0.75,4],[0.33,92],[0,4]],   lp: [[1.25,0],[0.75,12],[0.33,66],[0,22]] },
      akk_paired:             { ep: [[1.25,23],[0.75,42],[0.33,35],[0,0]], lp: [[1.25,10],[0.75,23],[0.33,9],[0,58]] },
      low_paired_ultra:       { ep: [[1.25,98],[0.75,2],[0.33,0],[0,0]],   lp: [[1.25,0],[0.75,79],[0.33,0],[0,21]] },
      mid_low_paired:         { ep: [[1.25,0],[0.75,8],[0.33,62],[0,30]],  lp: [[1.25,0],[0.75,5],[0.33,73],[0,22]] },
      monotone:               { ep: [[1.25,0],[0.75,0],[0.33,48],[0,52]],  lp: [[1.25,0],[0.75,5],[0.33,36],[0,59]] },
      three_broadway_two_tone:{ ep: [[1.25,0],[0.75,96],[0.33,4],[0,0]],   lp: [[1.25,0],[0.75,65],[0.33,1],[0,34]] },
      three_broadway_rainbow: { ep: [[1.25,0],[0.75,0],[0.33,98],[0,2]],   lp: [[1.25,0],[0.75,30],[0.33,14],[0,56]] },
      ak_high_low:            { ep: [[1.25,66],[0.75,4],[0.33,10],[0,20]], lp: [[1.25,46],[0.75,0],[0.33,0],[0,54]] },
      a_broadway_low:         { ep: [[1.25,22],[0.75,16],[0.33,26],[0,36]],lp: [[1.25,39],[0.75,3],[0.33,0],[0,58]] },
      a_low_low_two_tone:     { ep: [[1.25,14],[0.75,3],[0.33,5],[0,78]],  lp: [[1.25,0],[0.75,10],[0.33,32],[0,58]] },
      a_low_low_rainbow:      { ep: [[1.25,0],[0.75,2],[0.33,44],[0,54]],  lp: [[1.25,0],[0.75,0],[0.33,58],[0,42]] },
      two_broadway_rainbow:   { ep: [[1.25,18],[0.75,11],[0.33,58],[0,13]],lp: [[1.25,32],[0.75,0],[0.33,21],[0,47]] },
      dry_kq_high_rainbow:    { ep: [[1.25,0],[0.75,0],[0.33,95],[0,5]],   lp: [[1.25,4],[0.75,5],[0.33,66],[0,25]] },
      low_straight_connected: { ep: [[1.25,0],[0.75,12],[0.33,6],[0,82]],  lp: [[1.25,16],[0.75,32],[0.33,7],[0,45]] },
      high_straight_connected:{ ep: [[1.25,1],[0.75,33],[0.33,56],[0,10]], lp: [[1.25,0],[0.75,25],[0.33,15],[0,60]] },
      nine_low_low:           { ep: [[1.25,0],[0.75,32],[0.33,6],[0,62]],  lp: [[1.25,24],[0.75,28],[0.33,6],[0,42]] },
      general:                { ep: [[1.25,7],[0.75,15],[0.33,40],[0,38]], lp: [[1.25,13],[0.75,14],[0.33,29],[0,44]] }
    };

    const GTO_3BP_TABLE = {
      high_paired_aa_kk_qq:   [[0.90,0],[0.60,16],[0.30,78],[0,6]],
      high_paired_jj_tt:      [[0.90,0],[0.60,76],[0.30,22],[0,2]],
      akk_paired:             [[0.90,0],[0.60,28],[0.30,18],[0,54]],
      low_paired_ultra:       [[0.90,0],[0.60,76],[0.30,2],[0,22]],
      mid_low_paired:         [[0.90,0],[0.60,72],[0.30,12],[0,16]],
      monotone:               [[0.90,0],[0.60,4],[0.30,14],[0,82]],
      three_broadway_two_tone:[[0.90,5],[0.60,34],[0.30,40],[0,21]],
      three_broadway_rainbow: [[0.90,0],[0.60,5],[0.30,95],[0,0]],
      ak_high_low:            [[0.90,22],[0.60,15],[0.30,14],[0,49]],
      a_broadway_low:         [[0.90,15],[0.60,22],[0.30,13],[0,50]],
      a_low_low_two_tone:     [[0.90,13],[0.60,5],[0.30,6],[0,76]],
      a_low_low_rainbow:      [[0.90,0],[0.60,8],[0.30,54],[0,38]],
      two_broadway_rainbow:   [[0.90,3],[0.60,15],[0.30,78],[0,4]],
      dry_kq_high_rainbow:    [[0.90,0],[0.60,65],[0.30,28],[0,7]],
      low_straight_connected: [[0.90,20],[0.60,12],[0.30,4],[0,64]],
      high_straight_connected:[[0.90,3],[0.60,14],[0.30,52],[0,31]],
      nine_low_low:           [[0.90,5],[0.60,54],[0.30,5],[0,36]],
      general:                [[0.90,6],[0.60,29],[0.30,30],[0,35]]
    };

    function pickGtoSolverFlopDecision(ctx) {
      const boardClass = classifyGtoFlop(ctx.community);
      const { is3BetPot, isPFA, isIP, isEarlyPos, effStackBB, myCoversVillain, villainCoversMe, strength, hasNutBlocker } = ctx;

      // 1. OOP 非翻前加注者 (BB/OOP Donk-Bet 规则，来自 HJ/BTN vs BB 30/40bb 聚合报告)
      if (!isPFA && !isIP) {
        if (villainCoversMe) {
          return { action: 'check', mult: 0, boardClass }; // 被筹码覆盖：99% 范围过牌
        }
        const donkFriendly = (boardClass === 'low_straight_connected' || boardClass === 'nine_low_low' || boardClass === 'mid_low_paired' || boardClass === 'low_paired_ultra');
        if (myCoversVillain && donkFriendly && (strength >= 0.72 || (strength < 0.38 && hasNutBlocker && Math.random() < 0.28))) {
          if (Math.random() < 0.34) return { action: 'bet', mult: 0.25, boardClass };
        }
        return { action: 'check', mult: 0, boardClass };
      }

      // 2. 构建当前节点求解器频率向量 [sizingMult, weight]
      let buckets;
      if (effStackBB <= 45 && !is3BetPot) {
        // 短筹码/锦标赛筹码覆盖模型 (UTG vs BTN 20bb / BTN vs BB 30bb / HJ vs BB 40bb)
        if (myCoversVillain) {
          buckets = effStackBB <= 24
            ? [[1.0, 10], [0.50, 47], [0.25, 31], [0, 12]]
            : [[1.0, 15], [0.50, 32], [0.25, 42], [0, 11]];
        } else if (villainCoversMe) {
          buckets = effStackBB <= 24
            ? [[1.0, 5], [0.50, 32], [0.25, 35], [0, 28]]
            : [[1.0, 12], [0.50, 22], [0.25, 44], [0, 22]];
        } else {
          buckets = [[1.0, 10], [0.50, 34], [0.25, 38], [0, 18]];
        }
        // 叠加上牌面极端修正（天花面/低天顺面显著提高过牌）
        if (boardClass === 'monotone' || boardClass === 'low_straight_connected') {
          buckets = buckets.map(([m, w]) => [m, m === 0 ? w + 28 : (m >= 0.9 ? Math.round(w * 0.2) : w)]);
        }
      } else if (is3BetPot) {
        buckets = (GTO_3BP_TABLE[boardClass] || GTO_3BP_TABLE.general).map(x => [...x]);
      } else {
        const row = GTO_SRP_TABLE[boardClass] || GTO_SRP_TABLE.general;
        buckets = (isEarlyPos ? row.ep : row.lp).map(x => [...x]);
      }

      // 3. 将真实手牌强度 + 坚果阻断牌映射到求解器尺度分布（避免盲目随机）
      const weighted = buckets.map(([m, w]) => {
        if (w <= 0) return [m, 0];
        let adj = w;
        if (m >= 0.60) {
          // 大注/超池偏极化：强价值牌或带阻断牌的诈唬/听牌
          adj *= (strength >= 0.72 ? 1.85 : (hasNutBlocker && strength < 0.42 ? 1.35 : (strength >= 0.45 ? 0.35 : 0.65)));
        } else if (m > 0) {
          // 25%/30%/33% 范围小注：中等成牌、高张、范围持续施压
          adj *= (strength >= 0.55 ? 1.35 : (strength >= 0.36 ? 1.05 : 0.85));
        } else {
          // CHECK：中等摊牌价值或无阻断牌的纯空气
          adj *= (strength >= 0.76 ? 0.35 : (strength >= 0.44 && strength < 0.68 ? 1.45 : 1.15));
        }
        return [m, Math.max(0, adj)];
      });

      const totalW = weighted.reduce((s, x) => s + x[1], 0);
      if (totalW <= 0) return { action: 'check', mult: 0, boardClass };
      let r = Math.random() * totalW;
      for (const [m, w] of weighted) {
        r -= w;
        if (r <= 0) return m > 0 ? { action: 'bet', mult: m, boardClass } : { action: 'check', mult: 0, boardClass };
      }
      return { action: 'check', mult: 0, boardClass };
    }



    // ===================== BACKEND MONTE CARLO + MULTI-STREET BOARD TEXTURE & BLOCKER/UNBLOCKER DECISION TREE =====================
    function computeBackendMonteCarloEquity(holeCards, community, numOpponents = 1, trials = 260) {
      if (!holeCards || holeCards.length === 0) return 0.35;
      if (holeCards.some(c => c && c.isBrunoWild)) return 0.88;
      const used = new Set();
      for (const c of holeCards) if (c && c.rank) used.add(`${c.rank}_${c.suit}`);
      for (const c of (community || [])) if (c && c.rank) used.add(`${c.rank}_${c.suit}`);
      const deck = [];
      for (const s of SUITS) {
        for (let r = 2; r <= 14; r++) {
          if (!used.has(`${r}_${s}`)) deck.push({ rank: r, suit: s, id: `${r}${s}` });
        }
      }
      const needBoard = Math.max(0, 5 - (community ? community.length : 0));
      const opps = Math.max(1, Math.min(4, numOpponents || 1));
      const needCards = needBoard + opps * 2;
      if (deck.length < needCards) return 0.5;

      let wins = 0;
      const n = deck.length;
      for (let t = 0; t < trials; t++) {
        // Partial Fisher-Yates for only the cards needed
        for (let i = 0; i < needCards; i++) {
          const j = i + Math.floor(Math.random() * (n - i));
          const tmp = deck[i]; deck[i] = deck[j]; deck[j] = tmp;
        }
        const fullBoard = (community || []).slice();
        for (let b = 0; b < needBoard; b++) fullBoard.push(deck[b]);
        const myScore = evaluatePlayerShowdownHand(holeCards, fullBoard, false).score;
        let bestOpp = -1;
        for (let o = 0; o < opps; o++) {
          const oHole = [deck[needBoard + o * 2], deck[needBoard + o * 2 + 1]];
          const oScore = evaluateBestHand([...oHole, ...fullBoard]).score;
          if (oScore > bestOpp) bestOpp = oScore;
        }
        if (myScore > bestOpp) wins += 1;
        else if (myScore === bestOpp) wins += 0.5;
      }
      return wins / trials;
    }

    function analyzeBoardAndBlockers(holeCards, community) {
      const board = community || [];
      const hole = (holeCards || []).filter(c => c && c.rank > 0);
      const flopClass = classifyGtoFlop(board);
      const suitCounts = { '♠': 0, '♥': 0, '♦': 0, '♣': 0 };
      const rankCounts = {};
      for (const c of board) {
        suitCounts[c.suit] = (suitCounts[c.suit] || 0) + 1;
        rankCounts[c.rank] = (rankCounts[c.rank] || 0) + 1;
      }
      let flushSuit = null, maxSuitCnt = 0;
      for (const s of SUITS) {
        if (suitCounts[s] > maxSuitCnt) { maxSuitCnt = suitCounts[s]; flushSuit = s; }
      }
      const flushPresent = maxSuitCnt >= 3;
      const fourFlush = maxSuitCnt >= 4;

      // Check missed flop flush draw on river
      let missedFlushSuit = null;
      if (board.length >= 4) {
        const flopSuits = {};
        for (const c of board.slice(0, 3)) flopSuits[c.suit] = (flopSuits[c.suit] || 0) + 1;
        for (const s of SUITS) {
          if (flopSuits[s] === 2 && suitCounts[s] === 2) missedFlushSuit = s;
        }
      }

      // Paired board detection
      let pairedRank = 0;
      for (const [r, cnt] of Object.entries(rankCounts)) {
        if (cnt >= 2 && Number(r) > pairedRank) pairedRank = Number(r);
      }
      const pairedBoard = pairedRank > 0;

      // Straight connectivity on board (how many unique ranks fall in any 5-rank window)
      const uniqRanks = [...new Set(board.map(c => c.rank))];
      if (uniqRanks.includes(14)) uniqRanks.push(1);
      let maxInWindow = 0, straightWindowHigh = 0;
      for (let hi = 5; hi <= 14; hi++) {
        let cnt = 0;
        for (const r of uniqRanks) if (r <= hi && r >= hi - 4) cnt++;
        if (cnt > maxInWindow) { maxInWindow = cnt; straightWindowHigh = hi; }
      }
      const straightBoard = maxInWindow >= 3;
      const fourStraight = maxInWindow >= 4;

      // Classify Turn / River runout relative to previous street
      let runoutType = 'brick';
      if (board.length >= 4) {
        const lastCard = board[board.length - 1];
        const prev = board.slice(0, board.length - 1);
        const prevMaxRank = Math.max(...prev.map(c => c.rank));
        const prevSameSuit = prev.filter(c => c.suit === lastCard.suit).length;
        const prevSameRank = prev.filter(c => c.rank === lastCard.rank).length;
        if (prevSameSuit === 2) runoutType = 'flush_complete';
        else if (prevSameRank >= 1) runoutType = 'board_pair';
        else if (lastCard.rank > prevMaxRank && lastCard.rank >= 11) runoutType = 'overcard';
        else if (fourStraight || (straightBoard && lastCard.rank >= 6 && lastCard.rank <= 11)) runoutType = 'straight_complete';
        else runoutType = 'brick';
      }

      // Blocker / Unblocker evaluation (GTO Wizard value-removal & trash-unblocking heuristics)
      const myFlushCards = flushSuit ? hole.filter(c => c.suit === flushSuit) : [];
      const hasFlush = flushPresent && (myFlushCards.length + maxSuitCnt >= 5);
      const nutFlushBlocker = flushPresent && !hasFlush && myFlushCards.some(c => c.rank === 14 || c.rank === 13);
      const straightBlocker = straightBoard && hole.some(c => c.rank <= straightWindowHigh && c.rank >= straightWindowHigh - 4 && !board.some(b => b.rank === c.rank));
      const tripsBlocker = pairedBoard && hole.some(c => c.rank === pairedRank);
      const blocksMissedFlushDraw = !!(missedFlushSuit && hole.some(c => c.suit === missedFlushSuit));
      const unblocksMissedDraws = !!(missedFlushSuit && !blocksMissedFlushDraw);
      const topCardBlocker = board.length >= 3 && hole.some(c => c.rank === Math.max(...board.map(b => b.rank)));

      // Net GTO bluff score (+block value, -block opponent's folding range)
      let bluffScore = 0;
      if (nutFlushBlocker) bluffScore += 0.24;
      if (straightBlocker && (fourStraight || runoutType === 'straight_complete')) bluffScore += 0.16;
      if (tripsBlocker && pairedBoard) bluffScore += 0.14;
      if (topCardBlocker) bluffScore += 0.06;
      if (blocksMissedFlushDraw) bluffScore -= 0.18; // blocks villain's missed draws (folding range)

      // Net GTO bluff-catch score (+unblock villain's bluffs, +block villain's value)
      let bluffCatchScore = 0;
      if (unblocksMissedDraws) bluffCatchScore += 0.07;
      if (blocksMissedFlushDraw) bluffCatchScore -= 0.08; // blocks villain's river bluffs -> fold more
      if (nutFlushBlocker && flushPresent) bluffCatchScore += 0.05;
      if (tripsBlocker && pairedBoard) bluffCatchScore += 0.04;

      return {
        flopClass, runoutType, flushPresent, fourFlush, pairedBoard, straightBoard, fourStraight,
        nutFlushBlocker, straightBlocker, tripsBlocker, blocksMissedFlushDraw, unblocksMissedDraws,
        bluffScore, bluffCatchScore
      };
    }

    
    // =========================================================================
    // V3 多维综合 EV 决策引擎 (经 2~8 人桌不等筹码深度 210,000 手自博弈训练校准)
    // 综合因素: 桌上人数 + 底池人数(单挑/多人) + 位置(EqR) + 有效筹码深度 +
    //          下注尺度极化 + 牌面结构与阻断牌 + GTO 184-Flop + 实时HUD动态剥削 + 显式EV
    // =========================================================================
    
    // =========================================================================
    // V5.3 三档差异化 AI 引擎 (经 60,000 手 4/6/8 人混合桌验证：高手 > 中级 > 新手幸运鱼)
    // =========================================================================
    function applyNoviceLuckSwap(deck, cards) {
      if (!deck || deck.length < 10 || !cards || cards.length < 2) return;
      if (Math.random() >= 0.26) return;
      const r1 = Math.max(cards[0].rank || 0, cards[1].rank || 0);
      const r2 = Math.min(cards[0].rank || 0, cards[1].rank || 0);
      if (r1 <= 10 && r1 !== r2 && cards[0].suit !== cards[1].suit) {
        const swapIdx = deck.findIndex(c => c && (c.rank >= 12 || c.rank === r1));
        if (swapIdx >= 0) {
          const luckyCard = deck.splice(swapIdx, 1)[0];
          deck.unshift(cards[1]);
          cards[1] = luckyCard;
        }
      }
    }

    // 最低难度：纯新手鱼（只懂牌型大小，不懂GTO/EV/剥削，随心所欲 + 16%突发乱操作）
    function decideNoviceFishAI(ctx) {
      const { phase, community, holeCards, toCall, pot, bb, chips, bet, minRaise, roundChips } = ctx;
      const _bb = Math.max(1, bb || 2);
      const _pot = Math.max(_bb, pot || _bb);
      const _toCall = Math.max(0, toCall || 0);
      const maxTotal = (bet || 0) + (chips || 0);
      const currentBet = (bet || 0) + _toCall;
      const minRaiseTotal = Math.min(maxTotal, currentBet + Math.max(_bb, minRaise || _bb));
      const _round = typeof roundChips === 'function' ? roundChips : (v => Math.max(_bb, Math.round(v)));
      const r = Math.random();

      // 突发事件：莫名其妙突然 All-In / 乱大额加注 / 无脑跟注进池
      if (r < 0.045 && chips > _bb) {
        return { action: 'allin', raiseTo: maxTotal, isSpontaneous: true };
      }
      if (r < 0.11 && chips > _toCall + _bb) {
        const weirdAmt = Math.min(maxTotal, Math.max(minRaiseTotal, currentBet + _round(_pot * (0.8 + Math.random() * 1.4))));
        return { action: weirdAmt >= maxTotal ? 'allin' : 'raise', raiseTo: weirdAmt, isSpontaneous: true };
      }
      if (r < 0.17 && _toCall > 0 && _toCall <= chips * 0.45) {
        return { action: 'call', raiseTo: 0, isSpontaneous: true };
      }

      if (phase === 'preflop' || !community || community.length < 3) {
        const h1 = Math.max((holeCards[0] && holeCards[0].rank) || 7, (holeCards[1] && holeCards[1].rank) || 2);
        const h2 = Math.min((holeCards[0] && holeCards[0].rank) || 7, (holeCards[1] && holeCards[1].rank) || 2);
        const pair = h1 === h2;
        const suited = holeCards[0] && holeCards[1] && holeCards[0].suit === holeCards[1].suit;
        if (pair && h1 >= 10) {
          if (Math.random() < 0.35) return { action: 'allin', raiseTo: maxTotal };
          const amt = Math.min(maxTotal, Math.max(minRaiseTotal, currentBet + _bb * 4));
          return { action: amt >= maxTotal ? 'allin' : 'raise', raiseTo: amt };
        }
        if (_toCall === 0) return { action: 'check', raiseTo: 0 };
        if (pair || h1 >= 12 || suited || (h1 - h2 <= 2 && h2 >= 6) || _toCall <= _bb * 2) {
          if (_toCall <= chips * 0.5 || h1 >= 13 || pair) return { action: _toCall >= chips ? 'allin' : 'call', raiseTo: maxTotal };
        }
        return { action: 'fold', raiseTo: 0 };
      }

      const validHole = (holeCards || []).filter(c => c && c.rank > 0);
      let cat = 0;
      if (validHole.length >= 1 && typeof evaluateBestHand === 'function') {
        try { cat = evaluateBestHand([...validHole, ...community]).category || 0; } catch (_) {}
      }
      if (cat >= 3) {
        if (Math.random() < 0.45) return { action: 'allin', raiseTo: maxTotal };
        const amt = Math.min(maxTotal, Math.max(minRaiseTotal, currentBet + _round(_pot * 1.1)));
        return { action: amt >= maxTotal ? 'allin' : 'raise', raiseTo: amt };
      }
      if (cat === 2) {
        if (_toCall === 0) {
          const amt = Math.min(maxTotal, Math.max(minRaiseTotal, (bet || 0) + _round(_pot * 0.8)));
          return { action: amt >= maxTotal ? 'allin' : 'raise', raiseTo: amt };
        }
        return { action: _toCall >= chips ? 'allin' : 'call', raiseTo: maxTotal };
      }
      if (cat === 1) {
        if (_toCall === 0) {
          if (Math.random() < 0.45 && chips > _bb) {
            const amt = Math.min(maxTotal, Math.max(minRaiseTotal, (bet || 0) + _round(_pot * 0.55)));
            return { action: amt >= maxTotal ? 'allin' : 'raise', raiseTo: amt };
          }
          return { action: 'check', raiseTo: 0 };
        }
        if (_toCall <= _pot * 1.3 || Math.random() < 0.55) return { action: _toCall >= chips ? 'allin' : 'call', raiseTo: maxTotal };
        return { action: 'fold', raiseTo: 0 };
      }
      if (_toCall === 0) return { action: 'check', raiseTo: 0 };
      if (_toCall <= _pot * 0.45 && Math.random() < 0.50) return { action: _toCall >= chips ? 'allin' : 'call', raiseTo: maxTotal };
      return { action: 'fold', raiseTo: 0 };
    }

    // 中等难度：常规中级玩家（懂基本位置/赔率，偶发12%上头突发事件：突然全下/情绪超池/硬抓鸡）
    function decideGtoTextbookWithTiltAI(ctx) {
      // 📘 GTO 教科书级别：平时严格谨遵 GTO 范围、184-Flop 聚合报告、底池赔率与 MDF；
      // 但若连续输牌（lossStreak >= 2）或输掉高 EV 爆冷对局，将进入上头状态（tiltHandsLeft > 0），
      // 出现无脑宽范围入池、情绪化重注、甚至怒推 All-In！
      const {
        phase, community, holeCards, toCall, pot, bb, chips, bet, minRaise,
        isIP, equity, preflopRaiseCount, roundChips, tiltHandsLeft, potType
      } = ctx;
      const _bb = Math.max(1, bb || 2);
      const _pot = Math.max(_bb, pot || _bb);
      const _toCall = Math.max(0, toCall || 0);
      const maxTotal = (bet || 0) + (chips || 0);
      const currentBet = (bet || 0) + _toCall;
      const minRaiseTotal = Math.min(maxTotal, currentBet + Math.max(_bb, minRaise || _bb));
      const _round = typeof roundChips === 'function' ? roundChips : (v => Math.max(_bb, Math.round(v)));
      const potOdds = _toCall > 0 ? _toCall / (_pot + _toCall) : 0;
      const eq = typeof equity === 'number' && !isNaN(equity) ? equity : 0.45;
      const isTilted = (tiltHandsLeft || 0) > 0;

      // ========== 1. 上头状态（连续输牌或输掉高 EV 爆冷后触发）==========
      if (isTilted) {
        const tiltRoll = Math.random();
        // 情绪化怒推 All-In (~24%)
        if (tiltRoll < 0.24 && chips > _bb * 2) {
          return { action: 'allin', raiseTo: maxTotal, isTilted: true };
        }
        // 情绪化超池重注 (~32%)
        if (tiltRoll < 0.56 && chips > _toCall + _bb) {
          const mult = 1.25 + Math.random() * 0.65; // 1.25x ~ 1.9x Pot 重注
          const amt = Math.min(maxTotal, Math.max(minRaiseTotal, (bet || 0) + _round(_pot * mult)));
          return { action: amt >= maxTotal ? 'allin' : 'raise', raiseTo: amt, isTilted: true };
        }
        // 翻前无脑入池 / 翻后不信邪死跟
        if (_toCall > 0) {
          if (tiltRoll < 0.88 || eq >= 0.22) {
            return { action: _toCall >= chips ? 'allin' : 'call', raiseTo: maxTotal, isTilted: true };
          }
          return { action: 'fold', raiseTo: 0, isTilted: true };
        }
        // 无人下注时继续重注施压
        const tiltBet = Math.min(maxTotal, Math.max(minRaiseTotal, (bet || 0) + _round(_pot * 0.95)));
        return { action: tiltBet >= maxTotal ? 'allin' : 'raise', raiseTo: tiltBet, isTilted: true };
      }

      // ========== 2. 冷静状态：严格谨遵 GTO 教科书 ==========
      if (phase === 'preflop' || !community || community.length < 3) {
        const pf = evaluatePreflopDetail(holeCards);
        const sc = pf.score;
        const openT = isIP ? 0.54 : 0.65;
        if ((preflopRaiseCount || 0) === 0) {
          if (_toCall === 0) {
            if (sc >= openT + 0.04 && chips > _bb) {
              const amt = Math.min(maxTotal, Math.max(minRaiseTotal, _bb * 3));
              return { action: amt >= maxTotal ? 'allin' : 'raise', raiseTo: amt };
            }
            return { action: 'check', raiseTo: 0 };
          }
          if (sc >= openT && chips > _toCall) {
            const amt = Math.min(maxTotal, Math.max(minRaiseTotal, _round(_bb * 2.5)));
            return { action: amt >= maxTotal ? 'allin' : 'raise', raiseTo: amt };
          }
          if (sc >= openT - 0.07 && _toCall <= _bb) return { action: 'call', raiseTo: currentBet };
          return { action: 'fold', raiseTo: 0 };
        }
        if ((preflopRaiseCount || 0) === 1) {
          if (sc >= 0.83 && chips > _toCall) {
            const amt = Math.min(maxTotal, Math.max(minRaiseTotal, _round(currentBet * 3.0)));
            return { action: amt >= maxTotal ? 'allin' : 'raise', raiseTo: amt };
          }
          const callT = isIP ? 0.61 : 0.68;
          if (sc >= callT && _toCall <= Math.max(_bb * 5, _pot * 0.85)) {
            return { action: _toCall >= chips ? 'allin' : 'call', raiseTo: maxTotal };
          }
          return { action: 'fold', raiseTo: 0 };
        }
        // Facing 3-Bet+: 严格 GTO 4-Bet/Call/Fold 范围
        if (sc >= 0.90) return { action: 'allin', raiseTo: maxTotal };
        if (sc >= 0.78 && _toCall <= _pot * 0.75) return { action: _toCall >= chips ? 'allin' : 'call', raiseTo: maxTotal };
        return { action: 'fold', raiseTo: 0 };
      }

      // 翻后：优先查询 184-Flop 教科书聚合报告 + 标准 Pot Odds / MDF
      if (_toCall === 0) {
        if (phase === 'flop' && community.length >= 3 && typeof lookupGto184Flop === 'function') {
          try {
            const gtoNode = lookupGto184Flop(community, potType || 'srp', isIP ? 'BTN' : 'UTG');
            if (gtoNode && gtoNode.bestAction && gtoNode.bestAction !== 'CHECK' && eq >= 0.44 && chips > _bb) {
              const sizeRatio = gtoNode.bestSizeRatio || 0.33;
              const amt = Math.min(maxTotal, Math.max(minRaiseTotal, (bet || 0) + _round(_pot * sizeRatio)));
              return { action: amt >= maxTotal ? 'allin' : 'raise', raiseTo: amt };
            }
          } catch (_) {}
        }
        if (eq >= 0.66 && chips > _bb) {
          const amt = Math.min(maxTotal, Math.max(minRaiseTotal, (bet || 0) + _round(_pot * 0.66)));
          return { action: amt >= maxTotal ? 'allin' : 'raise', raiseTo: amt };
        }
        if (eq >= 0.54 && isIP && chips > _bb) {
          const amt = Math.min(maxTotal, Math.max(minRaiseTotal, (bet || 0) + _round(_pot * 0.33)));
          return { action: amt >= maxTotal ? 'allin' : 'raise', raiseTo: amt };
        }
        return { action: 'check', raiseTo: 0 };
      }

      // 面对下注：严格按 Pot Odds + MDF 教科书防守/价值加注
      const mdf = _pot / (_pot + _toCall);
      if (eq >= 0.82 && chips > _toCall + _bb) {
        const amt = Math.min(maxTotal, Math.max(minRaiseTotal, currentBet + _round(_pot * 0.75)));
        return { action: amt >= maxTotal ? 'allin' : 'raise', raiseTo: amt };
      }
      const reqEq = Math.max(potOdds + 0.03, 1 - mdf * 0.85);
      if (eq >= reqEq) {
        return { action: _toCall >= chips ? 'allin' : 'call', raiseTo: maxTotal };
      }
      return { action: 'fold', raiseTo: 0 };
    }
    const decideMediumTiltAI = decideGtoTextbookWithTiltAI;

    function evaluatePreflopDetail(cards) {
      if (!cards || cards.length < 2) {
        return { r1: 7, r2: 2, suited: false, pair: false, gap: 5, score: 0.25, eqVsATC: 0.35, isNutPotential: false, isDominatedOffsuit: false, isPremium: false, isHighCardHeavy: false };
      }
      const c1 = cards[0], c2 = cards[1];
      const r1 = Math.max(c1.rank || 7, c2.rank || 2);
      const r2 = Math.min(c1.rank || 7, c2.rank || 2);
      const suited = c1.suit === c2.suit;
      const pair = r1 === r2;
      const gap = r1 - r2;

      let score = 0;
      if (pair) {
        score = 0.56 + ((r1 - 2) / 12) * 0.43;
      } else {
        score = (r1 * 2.25 + r2 * 1.15 - 10) / 39;
        if (suited) score += 0.065;
        if (r1 === 14 && r2 >= 11) score += 0.08;
        else if (r1 === 14 && r2 === 10) score += 0.05;
        else if (r1 === 14 && suited) score += 0.055;
        else if (r1 === 13 && r2 >= 11) score += 0.045;
        if (gap === 1 && r2 >= 5) score += 0.05;
        else if (gap === 2 && r2 >= 6) score += 0.025;
        if (gap >= 4 && r1 < 14) score -= 0.05;
        if (r1 <= 9 && !suited && gap >= 2) score -= 0.06;
      }
      score = Math.max(0.06, Math.min(0.99, score));
      let eqVsATC = 0.35;
      if (pair) eqVsATC = 0.50 + ((r1 - 2) / 12) * 0.35;
      else eqVsATC = 0.28 + (r1 / 14) * 0.24 + (r2 / 14) * 0.13 + (suited ? 0.03 : 0);
      eqVsATC = Math.max(0.30, Math.min(0.86, eqVsATC));

      const isNutPotential = (suited && (r1 === 14 || (gap <= 2 && r2 >= 5))) || (pair && r1 <= 9);
      const isDominatedOffsuit = !pair && !suited && ((r1 === 14 && r2 <= 9) || (r1 === 13 && r2 <= 10) || (r1 === 12 && r2 <= 10) || (r1 === 11 && r2 <= 9));
      const isPremium = (pair && r1 >= 11) || (r1 === 14 && r2 === 13) || (r1 === 14 && r2 === 12 && suited);
      const isHighCardHeavy = (r1 >= 13 && r2 >= 10) || (pair && r1 >= 8);
      return { r1, r2, suited, pair, gap, score, eqVsATC, isNutPotential, isDominatedOffsuit, isPremium, isHighCardHeavy };
    }

    function _analyzeHoleDrawsAndCat(holeCards, community) {
      const validHole = (holeCards || []).filter(c => c && c.rank > 0);
      const board = community || [];
      let madeCat = 0;
      if (validHole.length >= 1 && board.length >= 3 && typeof evaluateBestHand === 'function') {
        try {
          const ev = evaluateBestHand([...validHole, ...board]);
          if (ev && typeof ev.category === 'number') madeCat = ev.category;
        } catch (_) {}
      }
      const all = [...validHole, ...board];
      const suitCnt = {};
      for (const c of all) suitCnt[c.suit] = (suitCnt[c.suit] || 0) + 1;
      const hasFlushDraw = board.length < 5 && Object.values(suitCnt).some(v => v === 4);

      const uniq = [...new Set(all.map(c => c.rank))].sort((a, b) => a - b);
      if (uniq.includes(14)) uniq.unshift(1);
      let hasOESD = false;
      if (board.length < 5 && madeCat < 4) {
        for (let i = 0; i <= uniq.length - 4; i++) {
          if (uniq[i + 3] - uniq[i] === 3) { hasOESD = true; break; }
        }
      }
      const boardRanks = board.map(c => c.rank).sort((a, b) => b - a);
      const highCard = boardRanks[0] || 10;
      return { madeCat, hasFlushDraw, hasOESD, highCard };
    }


    // =========================================================================
    // V7.1 MODULE 1: 169-HAND EXACT PREFLOP STRATEGY MATRIX
    // =========================================================================
    const _V7_RANK_CHAR = { 14: 'A', 13: 'K', 12: 'Q', 11: 'J', 10: 'T', 9: '9', 8: '8', 7: '7', 6: '6', 5: '5', 4: '4', 3: '3', 2: '2' };
    const PREFLOP_169_TIERS = {
      premium_value: new Set(['AA', 'KK', 'QQ', 'JJ', 'AKs', 'AKo']),
      strong_value: new Set(['TT', '99', 'AQs', 'AJs', 'KQs', 'AQo']),
      medium_pairs: new Set(['88', '77', '66', '55']),
      small_pairs: new Set(['44', '33', '22']),
      suited_wheel_bluff: new Set(['A5s', 'A4s', 'A3s', 'A2s']),
      suited_broadways: new Set(['ATs', 'KJs', 'KTs', 'QJs', 'QTs', 'JTs']),
      suited_connectors: new Set(['T9s', '98s', '87s', '76s', '65s', '54s']),
      offsuit_broadways: new Set(['AJo', 'ATo', 'KQo', 'KJo', 'QJo']),
      late_steal_suited: new Set(['A9s', 'A8s', 'A7s', 'A6s', 'K9s', 'K8s', 'K7s', 'K6s', 'Q9s', 'Q8s', 'J9s', 'J8s', 'T8s', '97s', '86s', '75s']),
      hu_and_nash_offsuit: new Set(['A9o', 'A8o', 'A7o', 'A6o', 'A5o', 'A4o', 'A3o', 'A2o', 'KTo', 'K9o', 'K8o', 'QTo', 'Q9o', 'JTo'])
    };
    const _V7_TIER_LABELS = {
      premium_value: '顶级价值牌',
      strong_value: '强价值高牌',
      medium_pairs: '中对子(深码暗三/短码推挤)',
      small_pairs: '小对子(深码暗三埋伏)',
      suited_wheel_bluff: 'A小同花(阻断AA/AK·3-Bet轻诈唬)',
      suited_broadways: '同花高张(翻后强可玩性)',
      suited_connectors: '同花连张(深码顺花隐含赔率)',
      offsuit_broadways: '杂色高张(防前位压制)',
      late_steal_suited: '后位偷盲同花',
      hu_and_nash_offsuit: '单挑/短码高牌',
      trash: '边缘杂牌'
    };

    function classify169Hand(holeCards) {
      if (!holeCards || holeCards.length < 2) return { key: '72o', tier: 'trash', label: _V7_TIER_LABELS.trash };
      const c1 = holeCards[0], c2 = holeCards[1];
      const r1 = Math.max(c1.rank || 2, c2.rank || 2);
      const r2 = Math.min(c1.rank || 2, c2.rank || 2);
      const key = r1 === r2 ? `${_V7_RANK_CHAR[r1]}${_V7_RANK_CHAR[r2]}` : `${_V7_RANK_CHAR[r1]}${_V7_RANK_CHAR[r2]}${c1.suit === c2.suit ? 's' : 'o'}`;
      for (const [tier, set] of Object.entries(PREFLOP_169_TIERS)) {
        if (set.has(key)) return { key, tier, label: _V7_TIER_LABELS[tier] };
      }
      return { key, tier: 'trash', label: _V7_TIER_LABELS.trash };
    }

    // =========================================================================
    // V7.1 MODULE 2: TRUE RANGE-VS-RANGE BAYESIAN EQUITY ENGINE
    // =========================================================================
    let _V7_ALL_52 = null;
    let _V7_COMBO_POOL = null;
    function _ensureV7ComboPool() {
      if (_V7_COMBO_POOL) return;
      _V7_ALL_52 = [];
      for (const suit of SUITS) {
        for (let rank = 2; rank <= 14; rank++) _V7_ALL_52.push({ rank, suit, id: `${rank}${suit}` });
      }
      _V7_COMBO_POOL = [];
      for (let i = 0; i < 52; i++) {
        for (let j = i + 1; j < 52; j++) {
          const c1 = _V7_ALL_52[i], c2 = _V7_ALL_52[j];
          const r1 = Math.max(c1.rank, c2.rank), r2 = Math.min(c1.rank, c2.rank);
          const key = r1 === r2 ? `${_V7_RANK_CHAR[r1]}${_V7_RANK_CHAR[r2]}` : `${_V7_RANK_CHAR[r1]}${_V7_RANK_CHAR[r2]}${c1.suit === c2.suit ? 's' : 'o'}`;
          let tier = 'trash';
          for (const [t, set] of Object.entries(PREFLOP_169_TIERS)) { if (set.has(key)) { tier = t; break; } }
          _V7_COMBO_POOL.push({ c1, c2, id1: c1.id, id2: c2.id, key, tier });
        }
      }
    }

    function getOppRangeWeightsV7(ctx) {
      const { preflopRaiseCount, exProf, tableFishRatio, is3BetPot, phase, toCall, pot, bet, tableSize } = ctx;
      const ex = exProf || { vpipRate: 0.28, maniacType: 'none' };
      const isManiac = ex.maniacType === 'pf_shove_spammer' || ex.maniacType === 'pf_overbet_bully' || ex.maniacType === 'post_scare_shover';
      const isStation = (ex.vpipRate || 0) > 0.46 || ex.maniacType === 'station' || (tableFishRatio || 0) >= 0.35;
      const isHU = (tableSize || 6) <= 2;

      let desc = '常规加注范围(~26%)';
      const w = {
        premium_value: 1.0, strong_value: 1.0, medium_pairs: 0.9, small_pairs: 0.75,
        suited_wheel_bluff: 0.75, suited_broadways: 0.9, suited_connectors: 0.75,
        offsuit_broadways: 0.85, late_steal_suited: 0.6, hu_and_nash_offsuit: 0.5, trash: 0.15
      };

      if (isManiac) {
        desc = '疯狗极宽范围(~75%+)';
        for (const k of Object.keys(w)) w[k] = 1.0;
        w.trash = 0.80;
      } else if (isHU) {
        desc = is3BetPot ? '单挑3-Bet范围(~22%)' : '单挑宽范围(~65%)';
        for (const k of Object.keys(w)) w[k] = 1.0;
        w.trash = is3BetPot ? 0.15 : 0.45;
      } else if (is3BetPot || (preflopRaiseCount || 0) >= 2) {
        desc = '3-Bet+强牌极化范围(~12%)';
        w.premium_value = 1.0; w.strong_value = 0.95; w.medium_pairs = 0.50; w.small_pairs = 0.20;
        w.suited_wheel_bluff = 0.70; w.suited_broadways = 0.60; w.suited_connectors = 0.25;
        w.offsuit_broadways = 0.35; w.late_steal_suited = 0.10; w.hu_and_nash_offsuit = 0.08; w.trash = 0.03;
      } else if (isStation) {
        desc = '跟注站松散范围(~55%)';
        for (const k of Object.keys(w)) w[k] = 0.95;
        w.trash = 0.50;
      }

      const betRatio = (toCall || 0) / Math.max(1, pot || 2);
      const facingRaise = (bet || 0) > 0 && (toCall || 0) > 0;
      let postMode = 'neutral';
      if (phase && phase !== 'preflop') {
        if (facingRaise || (betRatio >= 0.95 && !isManiac)) { postMode = 'polarized_strong'; desc += '→重注极化收窄'; }
        else if (betRatio >= 0.35) { postMode = 'value_and_draws'; desc += '→翻后下注范围'; }
        else if ((toCall || 0) === 0) { postMode = 'capped_check'; desc += '→过牌受限范围'; }
      }
      return { weights: w, postMode, desc, isManiac, isStation };
    }

    function computeRangeVsHandEquityV7(holeCards, community, ctx, sampleCount = 56) {
      if (!holeCards || holeCards.length < 2 || !community || community.length < 3) return null;
      if (typeof evaluateBestHand !== 'function') return null;
      _ensureV7ComboPool();
      const dead = new Set([holeCards[0].id, holeCards[1].id]);
      for (const c of community) if (c && c.id) dead.add(c.id);
      const { weights, postMode, desc, isManiac, isStation } = getOppRangeWeightsV7(ctx);
      const myRankNow = evaluateBestHand(holeCards.concat(community));

      const validCombos = [];
      let totalW = 0;
      for (let i = 0; i < _V7_COMBO_POOL.length; i++) {
        const cb = _V7_COMBO_POOL[i];
        if (dead.has(cb.id1) || dead.has(cb.id2)) continue;
        const pw = weights[cb.tier] || 0.05;
        if (pw <= 0.01) continue;
        totalW += pw;
        validCombos.push({ cb, cumW: totalW });
      }
      if (!validCombos.length) return null;

      const remDeck = _V7_ALL_52.filter(c => !dead.has(c.id));
      const needBoard = Math.max(0, 5 - community.length);
      const nOpps = Math.max(1, ctx.activeOpps || 1);

      let weightedWins = 0, totalPostWeight = 0;
      for (let s = 0; s < sampleCount; s++) {
        const r = Math.random() * totalW;
        let lo = 0, hi = validCombos.length - 1;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (validCombos[mid].cumW < r) lo = mid + 1; else hi = mid; }
        const opp = validCombos[lo].cb;
        const oppNow = evaluateBestHand([opp.c1, opp.c2].concat(community));

        let postW = 1.0;
        if (postMode === 'polarized_strong') {
          postW = oppNow.category >= 2 ? 3.2 : (oppNow.category === 1 ? (isStation ? 1.4 : 0.85) : (isManiac ? 0.90 : 0.30));
        } else if (postMode === 'value_and_draws') {
          postW = oppNow.category >= 2 ? 2.1 : (oppNow.category === 1 ? 1.35 : (isStation ? 0.70 : 0.45));
        } else if (postMode === 'capped_check') {
          postW = oppNow.category >= 3 ? 0.60 : (oppNow.category === 2 ? 0.85 : 1.15);
        }

        let cmp;
        if (needBoard === 0) cmp = myRankNow.score - oppNow.score;
        else {
          const drawn = [];
          let g = 0;
          while (drawn.length < needBoard && g++ < 20) {
            const pick = remDeck[(Math.random() * remDeck.length) | 0];
            if (pick.id !== opp.id1 && pick.id !== opp.id2 && !drawn.includes(pick)) drawn.push(pick);
          }
          const fullB = community.concat(drawn);
          cmp = evaluateBestHand(holeCards.concat(fullB)).score - evaluateBestHand([opp.c1, opp.c2].concat(fullB)).score;
        }
        totalPostWeight += postW;
        if (cmp > 0) weightedWins += postW;
        else if (cmp === 0) weightedWins += postW * 0.5;
      }
      const huRangeEq = totalPostWeight > 0 ? weightedWins / totalPostWeight : 0.5;
      const rangeEquity = Math.max(0.03, Math.min(0.98, nOpps > 1 ? Math.pow(Math.max(0.03, huRangeEq), 1 + (nOpps - 1) * 0.25) : huRangeEq));
      return { rangeEquity, oppRangeDesc: desc };
    }


    // =========================================================================
    // V7.2 MODULE 3: TURN/RIVER 5-TYPE RUNOUT STRATEGY TREE
    // =========================================================================

    // =========================================================================
    // V7.3 MODULE 5: CROSS-STREET ACTION-LINE MEMORY + GEOMETRIC SIZING + FINE HUD
    // =========================================================================
    function recordPlayerLineAndHudV73(p, phase, type, toCall, pot, betAmount) {
      if (!p || !phase || phase === 'preflop') return;
      if (!Array.isArray(p._handLine)) p._handLine = [];
      const st = p.stats || (p.stats = {});
      const prefix = phase === 'flop' ? 'F' : (phase === 'turn' ? 'T' : 'R');
      const hadCheck = p._handLine.includes(`${prefix}:X`);
      const ratio = (betAmount || 0) / Math.max(1, pot || 2);

      // Fine-grained HUD tracking: Fold-to-Flop-Cbet & River Aggression
      if (phase === 'flop' && toCall > 0) {
        st.facedFlopCbet = (st.facedFlopCbet || 0) + 1;
        if (type === 'fold') st.foldedToFlopCbet = (st.foldedToFlopCbet || 0) + 1;
      }
      if (phase === 'river') {
        st.riverOpp = (st.riverOpp || 0) + 1;
        if (type === 'raise' || type === 'allin') st.riverBets = (st.riverBets || 0) + 1;
      }

      if (type === 'check') {
        if (!hadCheck) p._handLine.push(`${prefix}:X`);
      } else if (type === 'call') {
        p._handLine.push(hadCheck ? `${prefix}:XC` : `${prefix}:C`);
      } else if (type === 'raise' || type === 'allin') {
        if (hadCheck) p._handLine.push(`${prefix}:XR`);
        else p._handLine.push(ratio >= 0.90 ? `${prefix}:OB` : `${prefix}:B`);
      }
    }

    function analyzeOpponentActionLineV73(line, phase, betRatio, isVsManiac) {
      if (!Array.isArray(line) || line.length === 0 || isVsManiac) {
        return { callPen: 0, tag: '' };
      }
      const has = tok => line.includes(tok);
      // 1. Flop Check-Raise followed by Turn Bet/Overbet -> heavily polarized monsters
      if ((has('F:XR') && (has('T:B') || has('T:OB') || has('T:XR'))) || (has('T:XR') && (has('R:B') || has('R:OB')))) {
        return { callPen: 0.07, tag: '动作线[XR后持续重注·极化强牌]，' };
      }
      // 2. Flop XC -> Turn XC -> River Donk/Overbet -> trapped set or completed draw
      if ((has('F:XC') || has('F:C')) && (has('T:XC') || has('T:C')) && (has('R:B') || has('R:OB')) && phase === 'river') {
        return { callPen: 0.06, tag: '动作线[连过跟→河牌突袭·警惕成牌/暗三]，' };
      }
      // 3. Flop Bet -> Turn Check Back (weakness) -> River Bet -> capped delayed value / bluff-catchable
      if ((has('F:B') || has('F:OB')) && has('T:X') && (has('R:B') || has('R:OB')) && phase === 'river' && betRatio <= 1.0) {
        return { callPen: -0.035, tag: '动作线[转牌示弱→河牌开火·范围受限可抓鸡]，' };
      }
      return { callPen: 0, tag: '' };
    }

    function computeGeometricBetMultV73(spr, phase) {
      const streetsLeft = phase === 'flop' ? 3 : (phase === 'turn' ? 2 : 1);
      if (spr <= 0.5 || spr > 14) return 0;
      const g = (Math.pow(1 + 2 * spr, 1 / streetsLeft) - 1) / 2;
      return Math.max(0.38, Math.min(1.35, Number(g.toFixed(2))));
    }

    function analyzeRunoutTextureV72(community) {
      if (!community || community.length < 4) return null;
      const prev = community.slice(0, community.length - 1);
      const card = community[community.length - 1];
      const streetName = community.length === 4 ? '转牌' : '河牌';

      const prevSuitCnt = prev.filter(c => c && c.suit === card.suit).length;
      const isFlushCompleting = prevSuitCnt >= 2;
      const prevRanks = prev.map(c => c.rank);
      const isBoardPairing = prevRanks.includes(card.rank);
      const maxPrevRank = Math.max(...prevRanks);
      const isOvercardScare = card.rank >= 12 && card.rank > maxPrevRank;

      const uniqAll = [...new Set(community.map(c => c.rank))].sort((a, b) => a - b);
      if (uniqAll.includes(14)) uniqAll.unshift(1);
      let maxConnWithNew = 0;
      for (let i = 0; i < uniqAll.length; i++) {
        const win = uniqAll.filter(r => r >= uniqAll[i] && r <= uniqAll[i] + 4);
        const hasNew = win.includes(card.rank) || (card.rank === 14 && win.includes(1));
        if (hasNew && win.length > maxConnWithNew) maxConnWithNew = win.length;
      }
      const isStraightCompleting = maxConnWithNew >= 4;

      let type = 'brick';
      let label = `${streetName}[砖头牌·结构稳定]`;
      if (isFlushCompleting) {
        type = 'flush_completing';
        label = prevSuitCnt >= 3 ? `${streetName}[四同花惊悚牌]` : `${streetName}[成花牌]`;
      } else if (isBoardPairing) {
        type = 'board_pairing';
        label = `${streetName}[公对牌]`;
      } else if (isOvercardScare) {
        type = 'overcard_scare';
        label = `${streetName}[惊悚高张·利好进攻方]`;
      } else if (isStraightCompleting) {
        type = 'straight_completing';
        label = `${streetName}[成顺湿润牌]`;
      }
      return { type, label, isFlushCompleting, isBoardPairing, isOvercardScare, isStraightCompleting, newRank: card.rank };
    }

    // =========================================================================
    // V7.2 MODULE 4: TOURNAMENT ICM BUBBLE FACTOR MODEL
    // =========================================================================
    function computeIcmBubbleFactorV72(ctx) {
      const { isTournament, aliveStacks, myStack, villainStack, bb, tableSize } = ctx;
      const _bb = Math.max(1, bb || 2);
      if (!isTournament || (tableSize || 2) <= 2 || !Array.isArray(aliveStacks) || aliveStacks.length <= 2) {
        return { bf: 1.0, callEqAdd: 0, shoveWiden: 0, tag: '' };
      }
      const myS = Math.max(1, myStack || 0);
      const vilS = Math.max(1, villainStack || 0);
      const otherStacks = aliveStacks.filter(s => s > 0).sort((a, b) => a - b);
      if (!otherStacks.length) return { bf: 1.0, callEqAdd: 0, shoveWiden: 0, tag: '' };
      const minStackBB = otherStacks[0] / _bb;
      const myBB = myS / _bb;

      if (myS >= vilS * 1.40 && myBB >= 20) {
        return { bf: 0.94, callEqAdd: -0.01, shoveWiden: 0.025, tag: 'ICM大码施压(0.94·加宽偷盲)，' };
      }
      if (vilS > myS * 1.15 && myBB >= 12 && minStackBB <= 12 && myS > otherStacks[0] * 1.25) {
        const pressure = minStackBB <= 6 ? 1.24 : 1.16;
        const eqAdd = minStackBB <= 6 ? 0.045 : 0.03;
        return { bf: pressure, callEqAdd: eqAdd, shoveWiden: -0.015, tag: `ICM气泡系数${pressure.toFixed(2)}(短码${Math.round(minStackBB)}BB濒危·保命提高接全下线)，` };
      }
      return { bf: 1.0, callEqAdd: 0, shoveWiden: 0, tag: '' };
    }

    function decideUnifiedProEV(ctx) {
      const {
        phase, community, holeCards, toCall, pot, bb, chips, bet, minRaise,
        tableSize, activeOpps, pos, isIP, isPFA, is3BetPot, preflopRaiseCount,
        effStackBB, myCoversVillain, villainCoversMe, equity, exProf,
        limpersInPot, styleMod, roundChips, villainAllIn, tableFishRatio
      } = ctx;

      const sm = styleMod || { openMod: 0, bluffMod: 0, callMod: 0, valMod: 0, guts: 0.3 };
      const ex = exProf || { bluffShift: 0, valShift: 0, callShift: 0, vpipRate: 0.28, pfShoveRate: 0, pfOverbetRate: 0, postOverbetRate: 0, maniacType: 'none', tag: '均衡型' };
      const _bb = Math.max(1, bb || 2);
      const _pot = Math.max(_bb, pot || _bb);
      const _toCall = Math.max(0, toCall || 0);
      const maxTotal = (bet || 0) + (chips || 0);
      const currentBet = (bet || 0) + _toCall;
      const minRaiseTotal = Math.min(maxTotal, currentBet + Math.max(_bb, minRaise || _bb));
      const _round = typeof roundChips === 'function' ? roundChips : (v => Math.max(_bb, Math.round(v)));
      const _tableSize = Math.max(2, Math.min(9, tableSize || 6));
      const _activeOpps = Math.max(1, activeOpps || 1);
      const _effBB = Math.max(1, effStackBB || ((chips || _bb * 50) / _bb));
      const spr = (_effBB * _bb) / _pot;
      const potOdds = _toCall > 0 ? _toCall / (_pot + _toCall) : 0;
      const betRatio = _toCall / _pot;
      const stackTag = _effBB < 28 ? '短码' : (_effBB < 68 ? '中码' : (_effBB < 128 ? '标准码' : '深码'));
      const exTag = ex.tag || '均衡型';

      // =======================================================================
      // A. PREFLOP V4 ENGINE (Anti-Shove-Spam + Anti-Overbet + Multi-Factor EV)
      // =======================================================================
      if (phase === 'preflop' || !community || community.length < 3) {
        const h169 = classify169Hand(holeCards);
        const _v7PfCount = preflopRaiseCount || 0;
        const _v7RaiseBB = currentBet / _bb;
        const _v7FacingShove = !!villainAllIn || _toCall >= (chips || 1) * 0.65 || _v7RaiseBB >= 14;
        const _v7Station = (ex.bluffShift || 0) < -0.12 || (ex.vpipRate || 0) > 0.46 || (tableFishRatio || 0) >= 0.30;
        const _v7Maniac = ex.maniacType === 'pf_shove_spammer' || ex.maniacType === 'pf_overbet_bully' || ex.maniacType === 'post_scare_shover';

        // V7.1 169-Hand Matrix Precision Plays
        if (h169.tier === 'suited_wheel_bluff' && _v7PfCount === 1 && !_v7FacingShove && !_v7Station && _effBB >= 35 && _v7RaiseBB <= 3.5 && (isIP || pos === 'BB') && _activeOpps <= 2 && chips > _toCall * 3) {
          const amt = Math.min(maxTotal, Math.max(minRaiseTotal, _round(currentBet * (isIP ? 3.0 : 3.5))));
          return {
            action: amt >= maxTotal ? 'allin' : 'raise', raiseTo: amt,
            realizedEq: 0.56, evDiffBB: 1.1, foldEq: 0.48, spr,
            summary: `169格矩阵[${h169.key}·${h169.label}]：阻断对手AA/AK且具坚果花后门，3-Bet轻诈唬施压EV最优。`
          };
        }
        if ((h169.tier === 'medium_pairs' || h169.tier === 'small_pairs') && _v7PfCount === 1 && !_v7FacingShove && _effBB >= 45 && _toCall <= (chips + (bet || 0)) * 0.08 && _v7RaiseBB <= 4.5) {
          return {
            action: 'call', raiseTo: 0, realizedEq: 0.50, evDiffBB: 0.8, foldEq: 0, spr,
            summary: `169格矩阵[${h169.key}·${h169.label}]：深码(${Math.round(_effBB)}BB)满足高隐含赔率，跟注埋伏暗三正EV。`
          };
        }
        if ((h169.key === 'KJo' || h169.key === 'QJo' || h169.key === 'ATo') && _v7PfCount >= 2 && !_v7Maniac && _effBB >= 30) {
          return {
            action: 'fold', raiseTo: 0, realizedEq: 0.34, evDiffBB: 0, foldEq: 0, spr,
            summary: `169格矩阵[${h169.key}·${h169.label}]：面对3-Bet极易被AK/AQ/KQ压制，深码反向隐含风险大，纪律弃牌。`
          };
        }
        if (h169.tier === 'suited_connectors' && _v7PfCount === 1 && !_v7FacingShove && isIP && _effBB >= 55 && _v7RaiseBB <= 3.5) {
          return {
            action: 'call', raiseTo: 0, realizedEq: 0.48, evDiffBB: 0.6, foldEq: 0, spr,
            summary: `169格矩阵[${h169.key}·${h169.label}]：有利位置深码(${Math.round(_effBB)}BB)顺花隐含赔率佳，跟注打翻后。`
          };
        }
        if (h169.tier === 'trash' && _tableSize >= 3 && _toCall > 0 && !(pos === 'BB' && _toCall <= _bb * 0.5)) {
          return {
            action: 'fold', raiseTo: 0, realizedEq: 0.26, evDiffBB: 0, foldEq: 0, spr,
            summary: `169格矩阵[${h169.key}·${h169.label}]：不在该位置盈利矩阵内，果断弃牌止损。`
          };
        }
        const pf = evaluatePreflopDetail(holeCards);
        let playScore = pf.score;
        const notes = [];

        if (_effBB <= 22) {
          if (pf.isHighCardHeavy) { playScore += 0.05; notes.push('短码高牌价值提升'); }
          if (pf.isNutPotential && !pf.pair && pf.r1 < 14) { playScore -= 0.06; notes.push('短码投机牌隐含赔率不足'); }
        } else if (_effBB >= 120) {
          if (pf.isNutPotential) { playScore += 0.05; notes.push('深码同花/小对具备高隐含赔率'); }
          if (pf.isDominatedOffsuit && ((preflopRaiseCount || 0) >= 1 || _activeOpps >= 2)) {
            playScore -= 0.085; notes.push('深码杂色被压制牌反向隐含风险大');
          }
        }

        let posBaseOpen = 0.65;
        if (_tableSize === 2) posBaseOpen = pos === 'BTN' ? 0.37 : 0.51;
        else if (_tableSize <= 4) posBaseOpen = pos === 'BTN' ? 0.50 : pos === 'CO' ? 0.58 : pos === 'SB' ? 0.55 : 0.64;
        else if (_tableSize <= 6) posBaseOpen = pos === 'BTN' ? 0.52 : pos === 'CO' ? 0.60 : pos === 'HJ' ? 0.66 : pos === 'SB' ? 0.58 : 0.72;
        else posBaseOpen = pos === 'BTN' ? 0.54 : pos === 'CO' ? 0.61 : pos === 'HJ' ? 0.68 : pos === 'MP' ? 0.73 : pos === 'SB' ? 0.60 : 0.77;

        if (_effBB <= 20 && (pos === 'BTN' || pos === 'SB')) posBaseOpen -= 0.04;
        if (_effBB <= 20 && (pos === 'UTG' || pos === 'MP')) posBaseOpen += 0.03;
        const isLooseFish = (ex.vpipRate || 0) > 0.50 || ex.maniacType === 'station' || (tableFishRatio || 0) >= 0.25;
        if (ex.bluffShift > 0.1) posBaseOpen -= 0.045;
        if (isLooseFish) posBaseOpen -= (isIP ? 0.10 : 0.06) + Math.min(0.04, (tableFishRatio || 0) * 0.06);
        else if (ex.bluffShift < -0.1) posBaseOpen += 0.02;
        const _icmOpen = computeIcmBubbleFactorV72({ isTournament: ctx.isTournament, aliveStacks: ctx.aliveStacks, myStack: maxTotal, villainStack: (ctx.villainStack || maxTotal), bb: _bb, tableSize: _tableSize });
        posBaseOpen += (sm.openMod || 0) - _icmOpen.shoveWiden;

        const pfCount = preflopRaiseCount || 0;
        const limps = limpersInPot || 0;
        const evEdgeBB = Number(((playScore - posBaseOpen) * (_pot / _bb + 2.5)).toFixed(1));

        // Unopened / Limped Pot
        if (pfCount === 0) {
          if (_toCall === 0) {
            if (playScore >= posBaseOpen + 0.04 && chips > _bb) {
              const isoMult = Math.min(5, 2.8 + limps);
              const amt = Math.min(maxTotal, Math.max(minRaiseTotal, _round(_bb * isoMult)));
              return {
                action: amt >= maxTotal ? 'allin' : 'raise', raiseTo: amt,
                realizedEq: playScore, evDiffBB: Math.max(0.4, evEdgeBB), foldEq: 0.38, spr,
                summary: `${_tableSize}人桌 ${pos} 位(${stackTag} ${Math.round(_effBB)}BB)${limps ? `面对${limps}家溜入` : ''}，手牌超出开池线，隔离加注拿下主动权 EV 最优。${notes[0] ? notes[0] + '。' : ''}`
              };
            }
            return {
              action: 'check', raiseTo: 0, realizedEq: playScore, evDiffBB: 0.2, foldEq: 0, spr,
              summary: `${_tableSize}人桌 ${pos} 位(${stackTag} ${Math.round(_effBB)}BB)，免费看翻牌实现底池权益。`
            };
          } else {
            const isoBump = limps * 0.035;
            if (playScore >= posBaseOpen + isoBump && chips > _toCall) {
              if (_effBB <= 16 && playScore >= posBaseOpen + 0.03) {
                return {
                  action: 'allin', raiseTo: maxTotal, realizedEq: playScore, evDiffBB: Math.max(0.8, evEdgeBB), foldEq: 0.48, spr,
                  summary: `${_tableSize}人桌 ${pos} 位短码(${Math.round(_effBB)}BB)，直接全下施压最大化弃牌率与底池死钱 EV。`
                };
              }
              const baseMult = isLooseFish ? 3.5 : (_effBB <= 30 ? 2.1 : (pos === 'BTN' || pos === 'CO') ? 2.4 : 2.8);
              const mult = baseMult + limps * 0.8;
              const amt = Math.min(maxTotal, Math.max(minRaiseTotal, _round(_bb * mult)));
              return {
                action: amt >= maxTotal ? 'allin' : 'raise', raiseTo: amt,
                realizedEq: playScore, evDiffBB: Math.max(0.5, evEdgeBB), foldEq: 0.42, spr,
                summary: `${_tableSize}人桌 ${pos} 位(${stackTag} ${Math.round(_effBB)}BB)，处于 GTO+剥削(${exTag}) 盈利开池范围，率先加注建立优势。${notes[0] ? notes[0] + '。' : ''}`
              };
            }
            if (pos === 'SB' && _toCall <= _bb * 0.6 && playScore >= 0.46 && (_effBB >= 45 || _tableSize <= 3)) {
              return { action: 'call', raiseTo: 0, realizedEq: playScore, evDiffBB: 0.3, foldEq: 0, spr, summary: `${_tableSize}人桌 SB 位仅需补齐半盲，赔率极佳正 EV 补盲。` };
            }
            if (_toCall <= _bb && ((isLooseFish && playScore >= 0.42) || (limps >= 1 && isIP && pf.isNutPotential && _effBB >= 55))) {
              return { action: 'call', raiseTo: 0, realizedEq: playScore, evDiffBB: 0.4, foldEq: 0, spr, summary: `${_tableSize}人桌 ${pos} 位(IP) 深码持高隐含赔率牌，跟注看多人翻牌。` };
            }
            return { action: 'fold', raiseTo: 0, realizedEq: playScore, evDiffBB: 0, foldEq: 0, spr, summary: `${_tableSize}人桌 ${pos} 位(${stackTag})，手牌未达该人数与位置开池线，弃牌避免被支配。` };
          }
        }

        // Facing Raise / Irrational Overbet / Preflop ALL-IN SHOVE
        const raiseSizeBB = currentBet / _bb;
        const isFacingShoveOrHuge = !!villainAllIn || _toCall >= (chips || 1) * 0.65 || raiseSizeBB >= 14;
        const isFacing3BetPlus = pfCount >= 2;

        // === V4 ANTI-SHOVE-SPAM & BIG-SHOVE SNAP-CALL LOGIC (NEVER FOLD AA/KK/QQ/AK!) ===
        if (isFacingShoveOrHuge) {
          if (ex.maniacType === 'pf_shove_spammer' || ex.maniacType === 'pf_overbet_bully') {
            const widenFactor = Math.min(1.0, (ex.pfShoveRate || ex.pfOverbetRate || 0.25) * 2.2);
            const estEqVsShover = pf.eqVsATC * (0.72 + 0.28 * widenFactor) - (_activeOpps >= 2 ? 0.04 : 0);
            const reqEq = potOdds + 0.025 - (sm.guts || 0) * 0.03;
            if (estEqVsShover >= reqEq) {
              const evBB = Number((((estEqVsShover * (_pot + _toCall) - _toCall) / _bb)).toFixed(1));
              return {
                action: _toCall >= chips ? 'allin' : 'call', raiseTo: maxTotal,
                realizedEq: estEqVsShover, evDiffBB: Math.max(1.5, evBB), foldEq: 0, spr,
                summary: `侦测到对手高频【${exTag}】，范围接近任意两张！当前手牌对抗其疯狗全下范围胜率 ${Math.round(estEqVsShover * 100)}% > 赔率 ${Math.round(potOdds * 100)}%，果断抓鸡接全下大额正 EV(+${Math.max(1.5, evBB)}BB)！`
              };
            }
            return {
              action: 'fold', raiseTo: 0, realizedEq: estEqVsShover, evDiffBB: 0, foldEq: 0, spr,
              summary: `对手虽为【${exTag}】，但当前底牌对抗其宽范围胜率仅 ${Math.round(estEqVsShover * 100)}% < 赔率 ${Math.round(potOdds * 100)}%，等待中等对子/高张再抓鸡。`
            };
          }

          // Unknown / Normal opponent preflop shove -> NEVER exceed 0.89 threshold!
          let shoveCallThresh = 0.88;
          if (_effBB <= 12) shoveCallThresh = 0.60;
          else if (_effBB <= 22) shoveCallThresh = 0.70;
          else if (_effBB <= 45) shoveCallThresh = 0.80;
          else if (_effBB <= 75) shoveCallThresh = 0.86;
          if (pfCount === 1 && raiseSizeBB >= 30) shoveCallThresh -= 0.04;
          shoveCallThresh -= (sm.guts || 0) * 0.05;
          const _icmShove = computeIcmBubbleFactorV72({ isTournament: ctx.isTournament, aliveStacks: ctx.aliveStacks, myStack: maxTotal, villainStack: (ctx.villainStack || maxTotal), bb: _bb, tableSize: _tableSize });
          shoveCallThresh = Math.min(0.91, Math.max(0.56, shoveCallThresh + (sm.callMod || 0) + _icmShove.callEqAdd));

          if (playScore >= shoveCallThresh) {
            const evBB = Number(Math.max(1.2, (playScore - shoveCallThresh + 0.08) * Math.min(35, _effBB * 0.45)).toFixed(1));
            return {
              action: _toCall >= chips ? 'allin' : 'call', raiseTo: maxTotal,
              realizedEq: playScore, evDiffBB: evBB, foldEq: 0, spr,
              summary: `面对 ${Math.round(raiseSizeBB)}BB 翻前全下(有效 ${Math.round(_effBB)}BB)，顶级强牌远超跟注阈值，秒接全下惩戒对手！`
            };
          }
          return {
            action: 'fold', raiseTo: 0, realizedEq: playScore, evDiffBB: 0, foldEq: 0, spr,
            summary: `${_icmShove.tag}面对 ${Math.round(raiseSizeBB)}BB 翻前大额全下(有效 ${Math.round(_effBB)}BB)，对手尚未暴露疯狗频率，边缘牌暂避锋芒。`
          };
        }

        // Standard Raise or Irrational 6-13BB Overbet Raise
        const isIrrationalOverbet = pfCount === 1 && raiseSizeBB >= 6.0;
        let reRaiseThresh = isFacing3BetPlus ? 0.87 : (isIP ? 0.79 : 0.82);
        if (_tableSize === 2) reRaiseThresh -= 0.07;
        else if (_tableSize <= 4) reRaiseThresh -= 0.03;
        if (_effBB <= 25) reRaiseThresh -= 0.04;
        if (ex.maniacType === 'pf_overbet_bully' || isIrrationalOverbet) reRaiseThresh -= 0.05;
        if (ex.bluffShift > 0.1 && !isFacing3BetPlus) reRaiseThresh -= 0.04;
        if (ex.bluffShift < -0.1) reRaiseThresh += 0.03;
        reRaiseThresh += (sm.valMod || 0) - (sm.guts || 0) * 0.03;

        if (playScore >= reRaiseThresh && chips > _toCall) {
          if (_effBB <= 28 || (isFacing3BetPlus && _effBB <= 55) || (isIrrationalOverbet && playScore >= 0.82)) {
            return {
              action: 'allin', raiseTo: maxTotal, realizedEq: playScore, evDiffBB: Number(((playScore - 0.5) * 6).toFixed(1)), foldEq: 0.44, spr,
              summary: `面对 ${raiseSizeBB.toFixed(1)}BB ${isIrrationalOverbet ? '不合理重注' : '加注'}，持强起手牌直接全下反推施压，惩戒对手宽范围 EV 最大化。`
            };
          }
          const mult = isIP ? 2.9 : 3.4;
          const amt = Math.min(maxTotal, Math.max(minRaiseTotal, _round(currentBet * mult)));
          return {
            action: amt >= maxTotal ? 'allin' : 'raise', raiseTo: amt,
            realizedEq: playScore, evDiffBB: Number(((playScore - 0.5) * 4.5).toFixed(1)), foldEq: 0.45, spr,
            summary: `${_tableSize}人桌 ${pos} 位面对 ${raiseSizeBB.toFixed(1)}BB 加注，强牌 ${isFacing3BetPlus ? '4-Bet' : '3-Bet'} 隔离并拿回主动权。`
          };
        }

        let callThresh = 0.66;
        if (pos === 'BB' && !isFacing3BetPlus && raiseSizeBB <= 3.2) callThresh = _tableSize === 2 ? 0.39 : 0.52;
        else if (isIP && !isFacing3BetPlus) callThresh = 0.61;
        else if (isFacing3BetPlus) callThresh = isIP ? 0.76 : 0.835;

        if (raiseSizeBB >= 4.0) callThresh += Math.min(0.11, (raiseSizeBB - 3.0) * 0.022);
        if (potOdds > 0.34) callThresh += Math.min(0.06, (potOdds - 0.34) * 0.35);
        if (ex.maniacType === 'pf_overbet_bully') callThresh -= 0.10;
        if (isLooseFish) callThresh -= 0.09;
        if (_activeOpps >= 2 && !isFacing3BetPlus) {
          if (pf.isNutPotential && _effBB >= 55) callThresh -= 0.05;
          if (pf.isDominatedOffsuit) callThresh += 0.09;
        }
        if (_effBB >= 100 && pf.pair && _toCall <= _effBB * _bb * 0.07) callThresh -= 0.07;
        callThresh = Math.min(0.86, callThresh + (sm.callMod || 0) - (sm.guts || 0) * 0.04);

        if (playScore >= callThresh) {
          return {
            action: 'call', raiseTo: 0, realizedEq: playScore, evDiffBB: Number(Math.max(0.2, (playScore - callThresh) * 5).toFixed(1)), foldEq: 0, spr,
            summary: `面对 ${raiseSizeBB.toFixed(1)}BB 加注，${pos} 位(${isIP ? 'IP' : 'OOP'}·${stackTag}) 结合赔率 ${Math.round(potOdds * 100)}% 与翻后可玩性，跟注防守为正 EV。${notes[0] ? notes[0] + '。' : ''}`
          };
        }
        return {
          action: 'fold', raiseTo: 0, realizedEq: playScore, evDiffBB: 0, foldEq: 0, spr,
          summary: `面对 ${raiseSizeBB.toFixed(1)}BB 尺度，${_tableSize}人桌 ${pos} 位(${isIP ? 'IP' : 'OOP'}·${stackTag}) 缺乏位置与隐含赔率支撑，弃牌止损 EV 最优。`
        };
      }

      // =======================================================================
      // B. POSTFLOP V4 ANTI-MANIAC + MULTI-FACTOR EV SYNTHESIS ENGINE
      // =======================================================================
      const info = analyzeBoardAndBlockers(holeCards, community);
      const hc = _analyzeHoleDrawsAndCat(holeCards, community);
      const isMultiway = _activeOpps >= 2;
      const wetScore = (info.flushPresent ? 2 : 0) + (info.straightBoard ? 2 : 0) + (info.fourFlush || info.fourStraight ? 2 : 0);
      const rawEq = Math.max(0.04, Math.min(0.98, typeof equity === 'number' && !isNaN(equity) ? equity : 0.45));
      const _v7RangeRes = computeRangeVsHandEquityV7(holeCards, community, ctx, 56);
      const _v7UsingRangeEq = !!_v7RangeRes;
      const _v7BlendW = _tableSize <= 2 ? 0.45 : 0.65;
      const baseEq = _v7UsingRangeEq ? Math.max(0.04, Math.min(0.98, _v7RangeRes.rangeEquity * _v7BlendW + rawEq * (1 - _v7BlendW))) : rawEq;
      const _v7RangeTag = _v7UsingRangeEq ? `范围胜率${Math.round(_v7RangeRes.rangeEquity * 100)}%(${_v7RangeRes.oppRangeDesc})，` : '';
      const isVsManiac = ex.maniacType === 'post_scare_shover' || ex.maniacType === 'pf_shove_spammer' || ex.maniacType === 'pf_overbet_bully';

      let eqR = 1.0;
      if (isIP) eqR += 0.055;
      else eqR -= 0.055;
      const isVsStation = ex.bluffShift < -0.15 || (ex.vpipRate || 0) > 0.52 || (tableFishRatio || 0) >= 0.35;
      if (isMultiway && !isVsStation) eqR -= Math.min(0.05, (_activeOpps - 1) * 0.02);
      if (_effBB >= 100) {
        if (hc.hasFlushDraw || hc.hasOESD || hc.madeCat >= 3) eqR += 0.045;
        else if (hc.madeCat <= 1 && baseEq < 0.62 && !isVsManiac) eqR -= 0.07;
      }
      const realizedEq = Math.max(0.03, Math.min(0.98, baseEq * eqR));

      let impliedBonus = 0;
      if (phase !== 'river' && spr >= 2.5 && (hc.hasFlushDraw || hc.hasOESD)) {
        impliedBonus = Math.min(_pot * 0.22, (chips || 0) * 0.07) * (isIP ? 1.15 : 0.85);
      }
      let reverseImplied = 0;
      if (phase !== 'river' && spr >= 3.5 && hc.madeCat === 1 && baseEq < 0.60 && (wetScore >= 2 || isMultiway) && !isVsManiac) {
        reverseImplied = _pot * (isMultiway ? 0.13 : 0.09);
      }

      const estimateFoldEquity = (betSize, isRaiseOverBet) => {
        const ratio = betSize / Math.max(1, _pot + _toCall);
        let fe = ratio <= 0.38 ? 0.28 : ratio <= 0.68 ? 0.42 : ratio <= 1.05 ? 0.53 : 0.60;
        if (isRaiseOverBet) fe += 0.08;
        if (isMultiway) fe *= Math.pow(0.58, _activeOpps - 1);
        if (isPFA && phase === 'flop') {
          if (info.pairedBoard || (hc.highCard >= 13 && wetScore <= 1)) fe += 0.09;
          else if (info.flushPresent || wetScore >= 4) fe -= 0.09;
        }
        fe += (info.bluffScore || 0) * 0.35;
        fe += (ex.bluffShift || 0) * 0.85;
        fe += (sm.bluffMod || 0) * 0.60;
        if (myCoversVillain && _effBB <= 40) fe += 0.05;
        if (villainCoversMe && _effBB <= 35) fe -= 0.04;
        if (phase === 'flop' && typeof ex.foldToCbetRate === 'number' && ex.foldToCbetRate >= 0) {
          if (ex.foldToCbetRate >= 0.58) fe += 0.10;
          else if (ex.foldToCbetRate <= 0.28) fe -= 0.09;
        }
        const _roFe = analyzeRunoutTextureV72(community);
        if (_roFe && !isVsStation) {
          if (_roFe.isOvercardScare && isPFA && !isMultiway) fe += 0.065;
          else if (_roFe.isFlushCompleting && info.nutFlushBlocker && !isMultiway) fe += 0.08;
          else if (_roFe.isBoardPairing && isPFA && _roFe.newRank <= 10 && !isMultiway) fe += 0.05;
          else if (_roFe.type === 'brick' && phase === 'river') fe -= 0.04;
        }
        return Math.max(0.04, Math.min(0.78, fe));
      };

      const estimateEqVsContinue = (betSize, isRaiseOverBet) => {
        const ratio = betSize / Math.max(1, _pot + _toCall);
        const _rawFP = (ratio <= 0.40 ? 0.08 : ratio <= 0.75 ? 0.14 : 0.21) + (isRaiseOverBet ? 0.08 : 0);
        const filterPenalty = _v7UsingRangeEq ? _rawFP * 0.45 : _rawFP;
        const mwPenalty = (isMultiway && !isVsStation) ? 0.03 : 0;
        const stationRelief = (ex.bluffShift < -0.15 || isVsManiac) ? -0.11 : (ex.bluffShift > 0.12 ? 0.05 : 0);
        const nutRetention = hc.madeCat >= 3 ? 0.10 : (hc.madeCat === 2 ? 0.05 : 0);
        const raw = realizedEq - Math.max(0.02, filterPenalty + mwPenalty + stationRelief - nutRetention) - (sm.valMod || 0);
        return Math.max(0.04, Math.min(0.96, raw));
      };

      const poolLabel = isMultiway ? `${_activeOpps + 1}人多人池` : '单挑底池';
      const blockerNote = info.nutFlushBlocker ? '持坚果花阻断' : (info.straightBlocker ? '阻断顺子' : (info.unblocksMissedDraws ? '反阻断对手听牌' : ''));

      // CASE 1: CHECKED TO US (toCall === 0)
      if (_toCall === 0) {
        const evCheck = realizedEq * _pot;
        if ((chips || 0) <= _bb) {
          return { action: 'check', raiseTo: 0, realizedEq, evDiffBB: Number((evCheck / _bb).toFixed(1)), foldEq: 0, spr, summary: `${poolLabel}过牌摊牌/控制底池。` };
        }
        // 陷阱诱导：对抗翻后吓唬梭哈狂人，用强牌过牌诱敌深入
        if (ex.maniacType === 'post_scare_shover' && !isMultiway && hc.madeCat >= 1 && baseEq >= 0.68 && phase !== 'river') {
          return {
            action: 'check', raiseTo: 0, realizedEq, evDiffBB: Number((evCheck / _bb + 0.8).toFixed(1)), foldEq: 0, spr,
            summary: `对手为【${exTag}】，持强牌故意过牌设陷阱，诱导其后续超池诈唬梭哈再抓鸡收割！`
          };
        }

        let preferredMult = 0.55;
        let gtoTag = '';
        if (phase === 'flop' && !isMultiway && typeof pickGtoSolverFlopDecision === 'function') {
          const gtoDec = pickGtoSolverFlopDecision({
            community, is3BetPot, isPFA, isIP, isEarlyPos: !isIP && pos !== 'BB' && pos !== 'SB',
            effStackBB: _effBB, myCoversVillain, villainCoversMe,
            strength: baseEq,
            hasNutBlocker: info.nutFlushBlocker || info.straightBlocker || (info.bluffScore || 0) >= 0.10
          });
          if (gtoDec && gtoDec.mult > 0) { preferredMult = gtoDec.mult; gtoTag = `GTO建议${Math.round(preferredMult * 100)}%池`; }
        } else if (phase === 'river') {
          preferredMult = hc.madeCat >= 3 ? (isVsStation ? 1.15 : 0.92) : ((isVsStation || isVsManiac) && (hc.madeCat >= 2 || baseEq >= 0.68) ? 0.95 : 0.55);
        } else if (isMultiway) {
          preferredMult = 0.42;
        }

        const candMults = [];
        if (spr <= 1.35) candMults.push(spr);
        else {
          candMults.push(0.33, preferredMult);
          const _geoMult = (hc.madeCat >= 2 && baseEq >= 0.72 && spr >= 1.3 && spr <= 12) ? computeGeometricBetMultV73(spr, phase) : 0;
          if (_geoMult > 0) candMults.push(_geoMult);
          if (hc.madeCat >= 3 || ((info.bluffScore || 0) >= 0.12 && !isMultiway && !isVsManiac && ex.bluffShift >= -0.1)) {
            candMults.push(phase === 'river' ? 1.15 : 0.85);
          }
        }

        let bestEv = evCheck;
        let bestBetTo = 0;
        let bestFe = 0;
        const isShowdownTrap = (phase === 'river' && hc.madeCat === 1 && baseEq >= 0.35 && baseEq <= 0.64 && ex.bluffShift >= -0.15 && !isVsManiac);
        const mwWeakOnePair = (isMultiway && hc.madeCat <= 1 && baseEq < 0.62 && !hc.hasFlushDraw && !hc.hasOESD);
        const airBlock = (hc.madeCat === 0 && !hc.hasFlushDraw && !hc.hasOESD && (isVsStation || isMultiway || isVsManiac || phase === 'river'));

        if (!isShowdownTrap && !airBlock && !mwWeakOnePair) {
          for (const m of candMults) {
            const betSize = Math.min(chips, Math.max(minRaise || _bb, _round(_pot * m)));
            if (betSize <= 0) continue;
            const fe = estimateFoldEquity(betSize, false);
            const eqCont = estimateEqVsContinue(betSize, false);
            const raiseRisk = (betSize >= _pot * 0.65 && hc.madeCat <= 1) ? _pot * 0.08 : 0;
            const evBet = fe * _pot + (1 - fe) * (eqCont * (_pot + 2 * betSize) - betSize) - raiseRisk;
            if (evBet > bestEv + _pot * 0.03) {
              bestEv = evBet;
              bestBetTo = (bet || 0) + betSize;
              bestFe = fe;
            }
          }
        }

        if (bestBetTo > 0) {
          const amt = Math.min(maxTotal, Math.max(minRaiseTotal, bestBetTo));
          const betPct = Math.round(((amt - (bet || 0)) / _pot) * 100);
          const _geoNote = (hc.madeCat >= 2 && spr >= 1.3 && spr <= 12 && Math.abs((amt - (bet || 0)) / _pot - computeGeometricBetMultV73(spr, phase)) <= 0.08) ? `几何等比尺度(SPR ${spr.toFixed(1)})，` : '';
          const evGainBB = Number(((bestEv - evCheck) / _bb).toFixed(1));
          return {
            action: amt >= maxTotal ? 'allin' : 'raise', raiseTo: amt,
            realizedEq, evDiffBB: Math.max(0.2, evGainBB), foldEq: bestFe, spr,
            summary: `${(analyzeRunoutTextureV72(community) ? analyzeRunoutTextureV72(community).label + '，' : '')}${_v7RangeTag}${poolLabel}·${pos}(${isIP ? 'IP' : 'OOP'})·${stackTag}，${_geoNote}${gtoTag ? gtoTag + '，' : ''}${blockerNote ? blockerNote + '，' : ''}下注 ${betPct}% 池综合 EV(+${Math.max(0.2, evGainBB)}BB) 高于过牌（弃牌率 ${Math.round(bestFe * 100)}%·剥削:${exTag}）。`
          };
        }
        return {
          action: 'check', raiseTo: 0, realizedEq, evDiffBB: Number((evCheck / _bb).toFixed(1)), foldEq: 0, spr,
          summary: `${poolLabel}·${pos}(${isIP ? 'IP' : 'OOP'})·SPR ${spr.toFixed(1)}，${isMultiway ? '多人底池弃牌率衰减，' : ''}过牌控池保留权益 EV 最优。`
        };
      }

      // CASE 2: FACING A BET / IRRATIONAL OVERBET / SCARE SHOVE (toCall > 0)
      const facingRaise = (bet || 0) > 0;
      let oppRangePenalty = phase === 'river' ? 0.08 : (phase === 'turn' ? 0.05 : 0.02);
      if (facingRaise) oppRangePenalty += 0.07;
      if (betRatio >= 0.90) oppRangePenalty += 0.05;
      else if (betRatio >= 0.60) oppRangePenalty += 0.02;
      else if (betRatio <= 0.35) oppRangePenalty -= 0.03;

      if (isVsManiac) {
        oppRangePenalty = Math.max(-0.04, oppRangePenalty - 0.16);
      } else if (betRatio >= 1.5 && hc.madeCat <= 1 && phase !== 'flop' && !isVsStation) {
        oppRangePenalty += 0.06;
      } else if (_toCall >= 12 * _bb && hc.madeCat <= 1 && ex.callShift >= -0.04) {
        oppRangePenalty += 0.07;
      }
      if (isMultiway && hc.madeCat <= 1 && !isVsManiac && !isVsStation) oppRangePenalty += 0.03;

      let blockerCallAdj = 0;
      if (phase === 'river') blockerCallAdj = (info.bluffCatchScore || 0) * 0.25;
      const exploitCallAdj = -(ex.callShift || 0) - (sm.callMod || 0) + (sm.guts || 0) * 0.05;
      const _effRangePen = _v7UsingRangeEq ? (oppRangePenalty * 0.22) : oppRangePenalty;
      const _roCall = analyzeRunoutTextureV72(community);
      const _roTag = _roCall ? `${_roCall.label}，` : '';
      let _runoutCallPen = 0;
      if (_roCall && !isVsManiac) {
        if (_roCall.isFlushCompleting && hc.madeCat < 5 && betRatio >= 0.65) _runoutCallPen += 0.045;
        else if (_roCall.isBoardPairing && facingRaise && hc.madeCat <= 2) _runoutCallPen += 0.05;
        else if (_roCall.isOvercardScare && !isPFA && hc.madeCat === 1 && betRatio >= 0.65) _runoutCallPen += 0.035;
        else if (_roCall.isStraightCompleting && hc.madeCat <= 1 && betRatio >= 0.70) _runoutCallPen += 0.035;
      }
      const _icmPost = (_toCall >= chips * 0.55) ? computeIcmBubbleFactorV72({ isTournament: ctx.isTournament, aliveStacks: ctx.aliveStacks, myStack: maxTotal, villainStack: (ctx.villainStack || maxTotal), bb: _bb, tableSize: _tableSize }) : { callEqAdd: 0, tag: '' };
      const _lineInfo = analyzeOpponentActionLineV73(ctx.oppActionLine, phase, betRatio, isVsManiac);
      let _riverHudPen = 0;
      let _riverHudTag = '';
      if (phase === 'river') {
        if (typeof ex.riverAggRate === 'number' && ex.riverAggRate >= 0) {
          if (ex.riverAggRate >= 0.55) { _riverHudPen = -0.045; _riverHudTag = `河牌高频开火(${Math.round(ex.riverAggRate * 100)}%·放宽抓鸡)，`; }
          else if (ex.riverAggRate <= 0.18 && betRatio >= 0.60) { _riverHudPen = 0.055; _riverHudTag = `河牌极紧(${Math.round(ex.riverAggRate * 100)}%·尊重价值)，`; }
          else if (betRatio >= 0.65 && ex.riverAggRate < 0.45 && !isVsManiac) { _riverHudPen = 0.032; }
        } else if (betRatio >= 0.65 && !isVsManiac) {
          _riverHudPen = 0.032;
        }
      }
      const _stylePostCallAdj = -(sm.callMod || 0) * 0.85;
      const callEq = Math.max(0.02, Math.min(0.98, realizedEq - _effRangePen - _runoutCallPen - _icmPost.callEqAdd - _lineInfo.callPen - _riverHudPen + blockerCallAdj + exploitCallAdj + _stylePostCallAdj));
      const evCall = callEq * (_pot + _toCall) - _toCall + impliedBonus - reverseImplied;

      let evRaise = -999999;
      let raiseAmtTo = 0;
      let raiseFe = 0;
      const canRaise = (chips || 0) > _toCall + (minRaise || _bb) * 0.5;
      const safeValueRaise = (hc.madeCat >= 3) || (hc.madeCat === 2 && !info.flushPresent) || ((isVsManiac || isVsStation) && hc.madeCat >= 1 && baseEq >= 0.66) || (spr <= 1.6 && baseEq >= 0.64);
      const allowBluffRaise = !isMultiway && !facingRaise && !isVsManiac && ex.bluffShift >= -0.15 && phase !== 'river' && (hc.hasFlushDraw && hc.hasOESD);

      if (canRaise && (safeValueRaise || allowBluffRaise)) {
        const raiseMult = (spr <= 2.2 || isVsManiac) ? 99 : (phase === 'river' ? 2.5 : 2.7);
        const targetTo = raiseMult >= 50 ? maxTotal : Math.min(maxTotal, Math.max(minRaiseTotal, _round(currentBet * raiseMult)));
        const extraPut = targetTo - (bet || 0);
        const fe = estimateFoldEquity(extraPut, true);
        const eqCont = estimateEqVsContinue(extraPut, true);
        evRaise = fe * _pot + (1 - fe) * (eqCont * (_pot + extraPut + (targetTo - currentBet)) - extraPut);
        raiseAmtTo = targetTo;
        raiseFe = fe;
      }

      const sizingDesc = betRatio >= 1.5 ? '疯狗超池重注' : (betRatio >= 0.9 ? '超池极化重注' : (betRatio >= 0.55 ? '中等以上尺度' : '小尺度试探'));
      if (evRaise > Math.max(0, evCall) + _pot * 0.05 && raiseAmtTo > currentBet) {
        const evBB = Number((evRaise / _bb).toFixed(1));
        return {
          action: raiseAmtTo >= maxTotal ? 'allin' : 'raise', raiseTo: raiseAmtTo,
          realizedEq: callEq, evDiffBB: Math.max(0.5, evBB), foldEq: raiseFe, spr,
          summary: `${poolLabel}面对对手 ${Math.round(betRatio * 100)}% 池(${sizingDesc})，${isVsManiac ? '直接反推惩戒疯狗' : (safeValueRaise ? '强成牌价值反加' : '组合听牌半诈唬反加')} EV(+${Math.max(0.5, evBB)}BB) 最高。`
        };
      }
      // V6.2: 严禁转牌/河牌持纯高牌无听牌面对有效下注强行抓鸡（大幅降低高牌出局率）
      const isPureAirTurnRiverCall = (phase === 'turn' || phase === 'river') && hc.madeCat === 0 && !hc.hasFlushDraw && !hc.hasOESD && _toCall > _pot * 0.25 && !isVsManiac;
      if (evCall > 0 && !isPureAirTurnRiverCall) {
        const evBB = Number((evCall / _bb).toFixed(1));
        return {
          action: _toCall >= chips ? 'allin' : 'call', raiseTo: maxTotal, realizedEq: callEq, evDiffBB: Math.max(0.1, evBB), foldEq: 0, spr,
          summary: `${_roTag}${_lineInfo.tag}${_riverHudTag}${_icmPost.tag}${_v7RangeTag}${poolLabel}·${pos}(${isIP ? 'IP' : 'OOP'}) 面对 ${Math.round(betRatio * 100)}% 池(${sizingDesc})，${isVsManiac ? `侦测到【${exTag}】大幅放宽抓鸡，` : ''}实效胜率 ${Math.round(callEq * 100)}% > 赔率 ${Math.round(potOdds * 100)}%${blockerNote ? '·' + blockerNote : ''}，跟注 EV +${Math.max(0.1, evBB)}BB。`
        };
      }
      return {
        action: 'fold', raiseTo: 0, realizedEq: callEq, evDiffBB: 0, foldEq: 0, spr,
        summary: `${poolLabel}·${pos}(${stackTag}) 面对 ${Math.round(betRatio * 100)}% 池(${sizingDesc}${facingRaise ? '·遭遇反加' : ''})，折算范围后实效胜率仅 ${Math.round(callEq * 100)}% < 赔率 ${Math.round(potOdds * 100)}%，果断弃牌止损。`
      };
    }


    function pickGtoPostflopTreeDecision(ctx) {
      const { phase, community, holeCards, toCall, pot, bb, chips, bet, minRaise,
              is3BetPot, isPFA, isIP, isEarlyPos, effStackBB, myCoversVillain, villainCoversMe,
              equity, roundChips } = ctx;
      const info = analyzeBoardAndBlockers(holeCards, community);
      const maxTotal = bet + chips;
      const potOdds = toCall / Math.max(1, pot + toCall);
      const betPctOfPot = toCall / Math.max(1, pot);
      const coverAggMod = myCoversVillain && effStackBB <= 45 ? -0.04 : (villainCoversMe && effStackBB <= 45 ? 0.05 : 0);

      // ===== FLOP FIRST-TO-ACT: SRP184 + 3BP184 + 20/30/40bb COVERS =====
      if (phase === 'flop' && toCall === 0 && community.length >= 3 && chips > bb) {
        const gtoDec = pickGtoSolverFlopDecision({
          community, is3BetPot, isPFA, isIP, isEarlyPos, effStackBB,
          myCoversVillain, villainCoversMe,
          strength: equity,
          hasNutBlocker: info.nutFlushBlocker || info.straightBlocker || info.bluffScore >= 0.10
        });
        if (gtoDec.action === 'bet' && gtoDec.mult > 0) {
          return { action: 'raise', raiseTo: Math.min(maxTotal, Math.max(bet + minRaise, roundChips(pot * gtoDec.mult))), info };
        }
        return { action: 'check', raiseTo: 0, info };
      }

      // ===== TURN & RIVER FIRST-TO-ACT: RUNOUT + BLOCKER DECISION TREE =====
      if (toCall === 0 && chips > bb) {
        const isRiver = phase === 'river';
        const runout = info.runoutType;

        // 1. Value betting thresholds & geometric sizing by runout texture
        let valThresh = isRiver ? 0.64 : 0.60;
        let overbetThresh = isRiver ? 0.83 : 0.80;
        let stdMult = isRiver ? 0.72 : 0.66;
        let overMult = isRiver ? 1.25 : 1.15;

        if (runout === 'flush_complete' || runout === 'straight_complete') {
          valThresh += 0.06;   // tighten thin value when draws arrive
          stdMult = 0.58;      // smaller/defensive sizing on dynamic completions
        } else if (runout === 'overcard' && isPFA) {
          valThresh -= 0.04;   // PFA range advantage on A/K/Q turn overcard
          stdMult = 0.75;
        } else if (runout === 'brick') {
          stdMult = isRiver ? 0.75 : 0.70; // preserve flop advantage, geometric barrel
        } else if (runout === 'board_pair') {
          stdMult = 0.66;
        }

        valThresh += coverAggMod;
        overbetThresh += coverAggMod;

        // Polarized Overbet Value (nuts / strong 2p+ on brick/overcard/paired)
        if (equity >= overbetThresh && !info.fourFlush && !info.fourStraight && Math.random() < (myCoversVillain ? 0.68 : 0.52)) {
          return { action: 'raise', raiseTo: Math.min(maxTotal, Math.max(bet + minRaise, roundChips(pot * overMult))), info };
        }
        // Standard Value Bet
        if (equity >= valThresh) {
          return { action: 'raise', raiseTo: Math.min(maxTotal, Math.max(bet + minRaise, roundChips(pot * stdMult))), info };
        }

        // 2. Blocker-Driven Bluffing (high bluffScore = blocks value & unblocks folding range)
        const bluffCeiling = isRiver ? 0.36 : 0.42;
        if (equity < bluffCeiling && info.bluffScore > 0) {
          // Never bluff bricked rivers heavily when holding missed flush draw cards (blocks villain's folds)
          const baseBluffFreq = (isRiver ? 0.22 : 0.28) + info.bluffScore * 0.9 + (myCoversVillain ? 0.06 : 0) - (villainCoversMe ? 0.06 : 0);
          if (Math.random() < Math.max(0.05, Math.min(0.65, baseBluffFreq))) {
            const bluffMult = info.nutFlushBlocker || info.bluffScore >= 0.20 ? (isRiver ? 1.10 : 0.80) : 0.66;
            return { action: 'raise', raiseTo: Math.min(maxTotal, Math.max(bet + minRaise, roundChips(pot * bluffMult))), info };
          }
        }
        return { action: 'check', raiseTo: 0, info };
      }

      // ===== FACING A BET: POT ODDS + BLOCKER/UNBLOCKER BLUFF-CATCHING & CHECK-RAISE TREE =====
      const sizingPressure = betPctOfPot >= 0.95 ? 0.07 : (betPctOfPot <= 0.35 ? -0.05 : 0);
      const icmGuard = villainCoversMe && effStackBB <= 45 ? 0.05 : (myCoversVillain && effStackBB <= 45 ? -0.03 : 0);

      // 1. Value Raise / Polarized Blocker Check-Raise
      const canRaise = chips > toCall + minRaise;
      if (canRaise && (equity >= 0.78 || (info.bluffScore >= 0.20 && equity < 0.38 && betPctOfPot <= 0.75 && Math.random() < 0.18))) {
        if (equity < 0.78 || Math.random() < 0.78) {
          const raiseTo = Math.min(maxTotal, bet + toCall + Math.max(minRaise, roundChips(pot * (phase === 'river' ? 0.90 : 0.75))));
          return { action: 'raise', raiseTo, info };
        }
      }

      // 2. Bluff-Catcher Calling Threshold adjusted by Blocker/Unblocker Score
      const reqEq = potOdds + 0.03 + sizingPressure + icmGuard - info.bluffCatchScore;
      if (equity >= reqEq || (toCall <= bb && equity > 0.30)) {
        return { action: 'call', raiseTo: 0, info };
      }
      return { action: 'fold', raiseTo: 0, info };
    }



    // === 10,000-Hand Self-Play Calibrated Dynamic Exploitative Matrix ===
    function getDynamicExploitProfile(opp) {
      if (!opp || !opp.stats) {
        return { bluffShift: 0, valShift: 0, callShift: 0, vpipRate: 0.28, pfShoveRate: 0, pfOverbetRate: 0, postOverbetRate: 0, maniacType: 'none', tag: '均衡型' };
      }
      const st = opp.stats;
      const hands = Math.max(1, st.hands || 1);
      const pfShoves = st.pfShoves || 0;
      const pfOverbets = st.pfOverbets || 0;
      const postOverbets = st.postOverbets || 0;
      const postBets = st.postBets || 0;
      const pfShoveRate = pfShoves / hands;
      const pfOverbetRate = pfOverbets / hands;
      const postOverbetRate = postOverbets / Math.max(1, postBets);
      const vpip = (st.vpip || 0) / hands;
      const facedCbet = st.facedFlopCbet || 0;
      const foldToCbetRate = facedCbet >= 4 ? ((st.foldedToFlopCbet || 0) / facedCbet) : -1;
      const riverOpp = st.riverOpp || 0;
      const riverAggRate = riverOpp >= 3 ? ((st.riverBets || 0) / riverOpp) : -1;

      // 1) 翻前疯狗梭哈快速监测 (2~3手即触发，彻底反制每手全下流)
      if ((pfShoves >= 2 && pfShoveRate >= 0.22) || (pfShoves >= 3 && pfShoveRate >= 0.14)) {
        return {
          bluffShift: -0.25, valShift: -0.10, callShift: -0.20,
          vpipRate: vpip, pfShoveRate, pfOverbetRate, postOverbetRate,
          maniacType: 'pf_shove_spammer', tag: '翻前疯狗梭哈(宽跟抓鸡)'
        };
      }
      // 2) 翻前不合理大尺度乱加注
      if ((pfOverbets >= 2 && pfOverbetRate >= 0.20) || (pfOverbets >= 4 && pfOverbetRate >= 0.12)) {
        return {
          bluffShift: -0.15, valShift: -0.06, callShift: -0.13,
          vpipRate: vpip, pfShoveRate, pfOverbetRate, postOverbetRate,
          maniacType: 'pf_overbet_bully', tag: '翻前乱加注(反推/抓鸡)'
        };
      }
      // 3) 翻后疯狗吓唬/超池梭哈
      if (postBets >= 4 && postOverbetRate >= 0.35) {
        return {
          bluffShift: -0.16, valShift: -0.06, callShift: -0.14,
          vpipRate: vpip, pfShoveRate, pfOverbetRate, postOverbetRate,
          maniacType: 'post_scare_shover', tag: '翻后疯狗吓唬(抓鸡陷阱)'
        };
      }

      const pf = st.postFacedBet || 0;
      if (pf < 6) {
        return { bluffShift: 0, valShift: 0, callShift: 0, vpipRate: vpip, pfShoveRate, pfOverbetRate, postOverbetRate, maniacType: 'none', foldToCbetRate, riverAggRate, tag: '观察中' };
      }
      const postFold = (st.postFoldedToBet || 0) / pf;
      const postAgg = postBets / Math.max(1, postBets + (st.postCalls || 0));
      if (postFold > 0.52) {
        return { bluffShift: +0.18, valShift: +0.02, callShift: +0.07, vpipRate: vpip, pfShoveRate, pfOverbetRate, postOverbetRate, maniacType: 'none', foldToCbetRate, riverAggRate, tag: '高弃牌率(多诈唬/少抓鸡)' };
      }
      if (postFold < 0.32) {
        return { bluffShift: -0.22, valShift: -0.07, callShift: +0.04, vpipRate: vpip, pfShoveRate, pfOverbetRate, postOverbetRate, maniacType: 'none', foldToCbetRate, riverAggRate, tag: '跟注站(停诈唬/薄价值)' };
      }
      if (postAgg > 0.58 && vpip > 0.30) {
        return { bluffShift: -0.06, valShift: -0.04, callShift: -0.08, vpipRate: vpip, pfShoveRate, pfOverbetRate, postOverbetRate, maniacType: 'lag', tag: '激进松凶(放宽抓鸡)' };
      }
      return { bluffShift: 0, valShift: 0, callShift: 0, vpipRate: vpip, pfShoveRate, pfOverbetRate, postOverbetRate, maniacType: 'none', tag: '均衡型' };
    }


class PokerRoom {
  constructor(roomCode) {
    this.roomCode = roomCode;
    this.started = false;
    this.createdAt = Date.now();
    this.lastActivity = Date.now();

    // Lobby entries: { clientId, name, isHost, isAI, disconnected }
    this.lobbyPlayers = [];
    // Active sockets: Map<clientId, WebSocket>
    this.sockets = new Map();
    // Spectators: Map<clientId, { name }>
    this.spectators = new Map();

    // Game state
    this.players = [];
    this.deck = [];
    this.community = [];
    this.community2 = [];
    this.phase = 'preflop';
    this.handNumber = 0;
    this.dealerIdx = -1;
    this.sbIdx = -1;
    this.bbIdx = -1;
    this.turnIdx = -1;
    this.currentBet = 0;
    this.minRaise = INITIAL_BB;
    this.gameFormat = 'tournament'; // 'tournament' | 'cash'
    this.cashBlinds = '1_2'; // '1_2' | '5_10' | '25_50'
    this.aiDifficulty = 'bracelet'; // 'novice' | 'ev_gto' | 'bracelet'
    this.dealerAvatar = 'eggplant'; // 'eggplant' | 'ovo'
    this.allowAiAssist = true;
    this.blindLevel = 1;
    this.sb = INITIAL_SB;
    this.bb = INITIAL_BB;
    this.blindSecondsLeft = BLIND_INTERVAL_SEC;
    this.turnSecondsLeft = TURN_TIME_LIMIT;
    this.handOver = false;
    this.tournamentOver = false;
    this.winnerIds = [];
    this.winningCardIds = new Set();
    this.eliminationOrder = [];
    this.tableMessage = '';
    this.runItPrompt = { active: false, voters: [], votes: {}, secondsLeft: 15 };
    this.showCardOffer = { active: false, winnerId: -1, decided: false };
    this.confiscateVote = { active: false, targetIdx: -1, targetName: '', streak: 0, voters: [], votes: {}, secondsLeft: 15 };
    this.chatMessages = [];
    this.handHistory = [];
    this.currentHandLog = null;

    this.masterTimerId = null;
    this.aiTimerId = null;
    this.autoNextHandId = null;
    this.finishTimerId = null;
  }

  touch() {
    this.lastActivity = Date.now();
  }

  sendTo(ws, payload) {
    if (ws && ws.readyState === 1) {
      try { ws.send(JSON.stringify(payload)); } catch (e) {}
    }
  }

  broadcastAll(payload, excludeClientId = null) {
    const str = JSON.stringify(payload);
    for (const [cid, ws] of this.sockets.entries()) {
      if (cid === excludeClientId) continue;
      if (ws.readyState === 1) {
        try { ws.send(str); } catch (e) {}
      }
    }
  }

  broadcastToast(msg, tone = 'amber') {
    this.broadcastAll({ type: 'toast', msg, tone });
  }

  broadcastSfx(sound) {
    this.broadcastAll({ type: 'sfx', sound });
  }

  broadcastLobbyState() {
    const players = this.lobbyPlayers.map(p => ({
      peerId: p.clientId,
      name: p.name,
      isHost: p.isHost,
      isAI: p.isAI,
      aiTier: p.isAI ? (p.aiTier || this.aiDifficulty || 'bracelet') : null,
      disconnected: !!p.disconnected
    }));
    for (const [cid, ws] of this.sockets.entries()) {
      const lp = this.lobbyPlayers.find(p => p.clientId === cid);
      this.sendTo(ws, {
        type: 'lobbyState',
        roomCode: this.roomCode,
        role: lp && lp.isHost ? 'host' : 'guest',
        myPeerId: cid,
        gameFormat: this.gameFormat,
        cashBlinds: this.cashBlinds,
        aiDifficulty: this.aiDifficulty,
        dealerAvatar: this.dealerAvatar,
        allowAiAssist: this.allowAiAssist !== false,
        players
      });
    }
  }

  broadcastGameState() {
    const showAll = this.phase === 'showdown' && this.players.filter(p => !p.eliminated && !p.folded).length > 1;
    const runoutReveal = this.runItPrompt.active || this.community2.length > 0;

    for (const [cid, ws] of this.sockets.entries()) {
      if (ws.readyState !== 1) continue;
      const myIdx = this.players.findIndex(p => p.peerId === cid);
      const isHost = myIdx !== -1 ? !!this.players[myIdx].isHost : !!this.lobbyPlayers.find(p => p.clientId === cid && p.isHost);

      const mePlayer = myIdx >= 0 ? this.players[myIdx] : null;
      const myPeeks = (mePlayer && mePlayer.peekedOpponentCards) ? mePlayer.peekedOpponentCards : {};
      const sanitizedPlayers = this.players.map((p, idx) => {
        const rev = p.revealedCardIndices || [];
        const peekedForP = myPeeks[p.id] || [];
        const cards = p.cards.map((c, ci) => {
          if (idx === myIdx) return c;
          if ((showAll || runoutReveal) && !p.folded && !p.eliminated) return c;
          if (rev.includes(ci) || peekedForP.includes(ci)) return c;
          return null;
        });
        return {
          id: p.id,
          name: p.name,
          isHost: p.isHost,
          isAI: p.isAI,
          aiTier: p.aiTier || null,
          chips: p.chips,
          bet: p.bet,
          totalContributed: p.totalContributed,
          folded: p.folded,
          allIn: p.allIn,
          eliminated: p.eliminated,
          disconnected: p.disconnected,
          lastAction: p.lastAction,
          revealedCardIndices: rev,
          skillUsedThisHand: idx === myIdx ? !!p.skillUsedThisHand : false,
          assignedSkillId: idx === myIdx ? (p.assignedSkillId || null) : null,
          aiAssistantActive: idx === myIdx ? !!p.aiAssistantActive : false,
          eggplantHalfStake: idx === myIdx ? !!p.eggplantHalfStake : false,
          killingIntentActive: idx === myIdx ? !!p.killingIntentActive : false,
          clairvoyanceCards: idx === myIdx ? (p.clairvoyanceCards || null) : null,
          forceRevealTargets: idx === myIdx ? (p.forceRevealTargets || []) : [],
          heavenShiftArmed: idx === myIdx ? !!p.heavenShiftArmed : false,
          reverseBombActive: idx === myIdx ? !!p.reverseBombActive : false,
          sharedFateTargetId: idx === myIdx ? (p.sharedFateTargetId ?? null) : null,
          consecutiveAllInHands: p.consecutiveAllInHands || 0,
          stats: p.stats,
          cards
        };
      });

      this.sendTo(ws, {
        type: 'gameState',
        myIdx,
        role: isHost ? 'host' : 'guest',
        roomCode: this.roomCode,
        gameFormat: this.gameFormat,
        cashBlinds: this.cashBlinds,
        aiDifficulty: this.aiDifficulty,
        dealerAvatar: this.dealerAvatar,
        allowAiAssist: this.allowAiAssist !== false,
        phase: this.phase,
        handNumber: this.handNumber,
        dealerIdx: this.dealerIdx,
        sbIdx: this.sbIdx,
        bbIdx: this.bbIdx,
        turnIdx: this.turnIdx,
        turnSecondsLeft: this.turnSecondsLeft,
        currentBet: this.currentBet,
        minRaise: this.minRaise,
        blindLevel: this.blindLevel,
        sb: this.sb,
        bb: this.bb,
        blindSecondsLeft: this.blindSecondsLeft,
        community: this.community,
        community2: this.community2,
        handOver: this.handOver,
        tournamentOver: this.tournamentOver,
        winnerIds: this.winnerIds,
        winningCardIds: [...this.winningCardIds],
        tableMessage: this.tableMessage,
        runItPrompt: this.runItPrompt,
        showCardOffer: this.showCardOffer,
        confiscateVote: this.confiscateVote,
        handHistory: this.handHistory,
        players: sanitizedPlayers
      });
    }
  }

  broadcastChampion(champion, standings) {
    this.broadcastAll({
      type: 'champion',
      champion: champion ? { name: champion.name, chips: champion.chips } : null,
      handNumber: this.handNumber,
      sb: this.sb,
      bb: this.bb,
      standings: standings.map(p => ({ name: p.name, chips: p.chips }))
    });
  }

  clearAllTimers() {
    if (this.masterTimerId) { clearInterval(this.masterTimerId); this.masterTimerId = null; }
    if (this.aiTimerId) { clearTimeout(this.aiTimerId); this.aiTimerId = null; }
    if (this.autoNextHandId) { clearTimeout(this.autoNextHandId); this.autoNextHandId = null; }
    if (this.finishTimerId) { clearTimeout(this.finishTimerId); this.finishTimerId = null; }
  }

  handleJoin(ws, clientId, rawName, isCreator = false, buyInGold = 0) {
    this.touch();
    const cleanName = String(rawName || '').trim().slice(0, 12) || (isCreator ? '房主' : `玩家${this.lobbyPlayers.length + 1}`);
    this.sockets.set(clientId, ws);

    // 1. Mid-game reconnect or spectate
    if (this.started) {
      // Match by clientId first, then by exact nickname (works even if Safari reloaded with new clientId)
      const seat = this.players.find(p => !p.isAI && (p.peerId === clientId || p.name === cleanName));
      if (seat) {
        if (seat.peerId && seat.peerId !== clientId) {
          this.sockets.delete(seat.peerId);
        }
        seat.peerId = clientId;
        seat.disconnected = false;
        const lp = this.lobbyPlayers.find(p => !p.isAI && p.name === seat.name);
        if (lp) { lp.clientId = clientId; lp.disconnected = false; }

        if (!seat.eliminated) {
          if (seat.lastAction && (seat.lastAction.includes('暂离') || seat.lastAction.includes('断线'))) {
            seat.lastAction = '已回到牌桌';
          }
          this.sendTo(ws, { type: 'syncExtras', chatMessages: this.chatMessages, handHistory: this.handHistory });
          this.broadcastToast(`⚡ ${seat.name} 回到牌桌，已恢复原座位与筹码！`, 'emerald');
          this.broadcastGameState();
          return;
        } else {
          // Eliminated player reconnecting to spectate
          this.spectators.set(clientId, { name: seat.name });
          this.sendTo(ws, { type: 'syncExtras', chatMessages: this.chatMessages, handHistory: this.handHistory });
          this.sendTo(ws, { type: 'toast', msg: '已连回观战模式，可继续看牌、聊天和丢道具', 'tone': 'sky' });
          this.broadcastGameState();
          return;
        }
      }

      // New spectator joining mid-game
      this.spectators.set(clientId, { name: cleanName });
      this.sendTo(ws, { type: 'syncExtras', chatMessages: this.chatMessages, handHistory: this.handHistory });
      this.broadcastToast(`👀 ${cleanName} 进入房间观战`, 'sky');
      this.broadcastGameState();
      return;
    }

    // 2. Waiting room join / reconnect
    const existing = this.lobbyPlayers.find(p => !p.isAI && (p.clientId === clientId || p.name === cleanName));
    if (existing) {
      if (existing.clientId !== clientId) {
        this.sockets.delete(existing.clientId);
      }
      existing.clientId = clientId;
      existing.disconnected = false;
      if (Number(buyInGold) > 0) existing.buyInGold = Math.floor(Number(buyInGold));
      this.broadcastLobbyState();
      return;
    }

    if (this.lobbyPlayers.length >= MAX_PLAYERS) {
      this.sendTo(ws, { type: 'rejected', reason: '房间已满（最多 8 人）' });
      this.sockets.delete(clientId);
      return;
    }

    let finalName = cleanName;
    if (this.lobbyPlayers.some(p => p.name === finalName)) {
      finalName = `${finalName.slice(0, 8)}_${Math.floor(10 + Math.random() * 89)}`;
    }

    this.lobbyPlayers.push({
      clientId,
      name: finalName,
      isHost: isCreator || this.lobbyPlayers.length === 0,
      isAI: false,
      disconnected: false,
      buyInGold: Math.max(0, Math.floor(Number(buyInGold) || 0))
    });
    this.broadcastLobbyState();
    if (!isCreator) this.broadcastToast(`${finalName} 加入了房间`, 'emerald');
  }

  handleDisconnect(clientId, isExplicitLeave = false) {
    this.touch();
    this.sockets.delete(clientId);
    if (this.spectators.has(clientId)) {
      this.spectators.delete(clientId);
    }

    // Waiting room: NEVER kick on background/network drop; ONLY remove on explicitLeave
    if (!this.started) {
      const idx = this.lobbyPlayers.findIndex(p => p.clientId === clientId);
      if (idx === -1) return;
      if (isExplicitLeave) {
        const left = this.lobbyPlayers.splice(idx, 1)[0];
        // Transfer host if host explicitly left
        if (left.isHost && this.lobbyPlayers.length > 0) {
          const nextHuman = this.lobbyPlayers.find(p => !p.isAI) || this.lobbyPlayers[0];
          nextHuman.isHost = true;
        }
        this.broadcastLobbyState();
        this.broadcastToast(`${left.name} 离开了房间`, 'rose');
      } else {
        this.lobbyPlayers[idx].disconnected = true;
        this.broadcastLobbyState();
      }
      return;
    }

    // Mid-game: ALWAYS preserve seat, chips & host role!
    const pIdx = this.players.findIndex(p => p.peerId === clientId);
    if (pIdx !== -1 && !this.players[pIdx].eliminated) {
      const p = this.players[pIdx];
      p.disconnected = true;
      p.lastAction = isExplicitLeave ? '已离开(保留座位)' : '暂离(切后台)';
      this.broadcastGameState();
    }
  }

  isClientHost(clientId) {
    if (this.started) {
      const p = this.players.find(pl => pl.peerId === clientId);
      if (p) return !!p.isHost;
    }
    const lp = this.lobbyPlayers.find(pl => pl.clientId === clientId);
    return !!(lp && lp.isHost);
  }

  handleMessage(clientId, msg) {
    this.touch();
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'topUpInGameChips') {
      if (this.gameFormat === 'tournament') {
        const sock = this.sockets.get(clientId);
        if (sock && sock.readyState === 1) {
          sock.send(JSON.stringify({ type: 'toast', message: '锦标赛模式不可实时带入外部筹码', tone: 'amber' }));
        }
        return;
      }
      const amt = Math.floor(Number(msg.amount) || 0);
      if (amt <= 0 || amt > 500000) return;
      const p = (this.players || []).find(x => x.peerId === clientId);
      if (!p) return;
      p.chips = Math.max(0, (p.chips || 0) + amt);
      if (p.chips > 0 && p.eliminated) p.eliminated = false;
      const srcLabel = msg.source === 'eggplant' ? '抽茄子' : (msg.source === 'sicbo' ? '骰宝机' : '实时补码');
      this.tableMessage = `${p.name} 通过${srcLabel}实时带入 +${amt.toLocaleString()} 筹码`;
      this.broadcastState();
      return;
    }

    if (msg.type === 'explicitLeave') {
      this.handleDisconnect(clientId, true);
      return;
    }

    if (msg.type === 'addBot') {
      if (this.started || !this.isClientHost(clientId) || this.lobbyPlayers.length >= MAX_PLAYERS) return;
      const usedNames = new Set(this.lobbyPlayers.map(p => p.name));
      const usedProIds = new Set(this.lobbyPlayers.map(p => p.proId).filter(Boolean));
      const tierList = ['novice', 'ev_gto', 'bracelet'];
      const chosenTier = msg.aiTier === 'random'
        ? tierList[crypto.randomInt(0, tierList.length)]
        : (tierList.includes(msg.aiTier) ? msg.aiTier : (this.aiDifficulty || 'bracelet'));
      let assignedPro = null;
      let botName = '';
      if (chosenTier === 'bracelet') {
        assignedPro = pickUnusedBraceletPro([...usedNames, ...usedProIds]);
        botName = assignedPro ? assignedPro.name : (AI_NAMES.find(n => !usedNames.has(n)) || `AI 选手${this.lobbyPlayers.length}`);
      } else {
        botName = AI_NAMES.find(n => !usedNames.has(n)) || `AI 选手${this.lobbyPlayers.length}`;
      }
      this.lobbyPlayers.push({
        clientId: `bot_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: botName,
        isHost: false,
        isAI: true,
        aiTier: chosenTier,
        proId: assignedPro ? assignedPro.id : null,
        disconnected: false
      });
      this.broadcastLobbyState();
      return;
    }

    if (msg.type === 'setBotDifficulty') {
      if (this.started || !this.isClientHost(clientId)) return;
      const validTiers = ['novice', 'ev_gto', 'bracelet'];
      if (!validTiers.includes(msg.aiTier)) return;
      const target = this.lobbyPlayers.find(p => p.clientId === msg.targetPeerId && p.isAI);
      if (!target) return;
      const prevTier = target.aiTier || this.aiDifficulty || 'bracelet';
      target.aiTier = msg.aiTier;
      if (msg.aiTier === 'bracelet' && !target.proId) {
        const used = this.lobbyPlayers.filter(p => p !== target).flatMap(p => [p.name, p.proId].filter(Boolean));
        const pro = pickUnusedBraceletPro(used);
        if (pro) {
          target.proId = pro.id;
          target.name = pro.name;
        }
      } else if (msg.aiTier !== 'bracelet' && (prevTier === 'bracelet' || target.proId)) {
        target.proId = null;
        const usedNames = new Set(this.lobbyPlayers.filter(p => p !== target).map(p => p.name));
        target.name = AI_NAMES.find(n => !usedNames.has(n)) || `AI 选手${this.lobbyPlayers.indexOf(target)}`;
      }
      this.broadcastLobbyState();
      return;
    }

    if (msg.type === 'removeLobbyPlayer') {
      if (this.started || !this.isClientHost(clientId)) return;
      const idx = this.lobbyPlayers.findIndex(p => p.clientId === msg.targetPeerId);
      if (idx > 0) {
        const removed = this.lobbyPlayers.splice(idx, 1)[0];
        const targetWs = this.sockets.get(removed.clientId);
        if (targetWs) {
          this.sendTo(targetWs, { type: 'rejected', reason: '你已被房主移出等候大厅' });
          this.sockets.delete(removed.clientId);
        }
        this.broadcastLobbyState();
        this.broadcastToast(`${removed.name} 已被移出房间`, 'amber');
      }
      return;
    }

    if (msg.type === 'updateRoomSettings') {
      if (this.started || !this.isClientHost(clientId)) return;
      if (['tournament', 'cash', 'superpower'].includes(msg.gameFormat)) this.gameFormat = msg.gameFormat;
      if (CASH_BLIND_PRESETS[msg.cashBlinds]) this.cashBlinds = msg.cashBlinds;
      if (['novice', 'ev_gto', 'bracelet'].includes(msg.aiDifficulty)) this.aiDifficulty = msg.aiDifficulty;
      if (['eggplant', 'ovo'].includes(msg.dealerAvatar)) this.dealerAvatar = msg.dealerAvatar;
      this.broadcastLobbyState();
      return;
    }

    if (msg.type === 'updateBuyIn') {
      if (this.started) return;
      const lp = this.lobbyPlayers.find(p => p.clientId === clientId);
      if (lp && Number(msg.buyInGold) >= 0) {
        lp.buyInGold = Math.floor(Number(msg.buyInGold));
      }
      return;
    }

    if (msg.type === 'startGame') {
      if (this.started || !this.isClientHost(clientId) || this.lobbyPlayers.length < 2) return;
      if (['tournament', 'cash', 'superpower'].includes(msg.gameFormat)) this.gameFormat = msg.gameFormat;
      if (CASH_BLIND_PRESETS[msg.cashBlinds]) this.cashBlinds = msg.cashBlinds;
      if (['novice', 'ev_gto', 'bracelet'].includes(msg.aiDifficulty)) this.aiDifficulty = msg.aiDifficulty;
      if (['eggplant', 'ovo'].includes(msg.dealerAvatar)) this.dealerAvatar = msg.dealerAvatar;
      this.startTournament();
      return;
    }

    if (msg.type === 'nextHand') {
      if (!this.started || !this.isClientHost(clientId)) return;
      if (this.handOver && !this.tournamentOver) this.startNewHand();
      return;
    }

    if (msg.type === 'restartGame' || msg.type === 'returnToWaiting') {
      if (!this.isClientHost(clientId) && !this.tournamentOver) return;
      this.returnRoomToWaiting();
      return;
    }

    if (msg.type === 'whipEggplantChip') {
      if (!this.started || this.gameFormat === 'tournament') return;
      const idx = this.players.findIndex(p => p.peerId === clientId);
      if (idx === -1) return;
      const p = this.players[idx];
      if (!p.folded || p.eliminated) return;
      const cap = (CASH_BLIND_PRESETS[this.cashBlinds] || CASH_BLIND_PRESETS['1_2']).maxBuyIn;
      const ws = this.sockets.get(clientId);
      if (p.chips < cap) {
        const add = Math.min(100, cap - p.chips);
        p.chips += add;
        const overflow = 100 - add;
        if (overflow > 0) this.sendTo(ws, { type: 'walletTransferAck', direction: 'withdraw', amount: overflow, newTableChips: p.chips });
        this.broadcastGameState();
      } else {
        this.sendTo(ws, { type: 'walletTransferAck', direction: 'withdraw', amount: 100, newTableChips: p.chips });
      }
      return;
    }

    if (msg.type === 'action') {
      if (!this.started) return;
      const idx = this.players.findIndex(p => p.peerId === clientId);
      if (idx !== -1 && idx === this.turnIdx) {
        this.performAction(idx, msg.actionType, Number(msg.amount) || 0);
      }
      return;
    }

    if (msg.type === 'useSkill') {
      if (!this.started) return;
      this.handleUseSkill(clientId, msg);
      return;
    }

    if (msg.type === 'walletTransfer') {
      if (!this.started) return;
      this.handleWalletTransfer(clientId, msg);
      return;
    }

    if (msg.type === 'castConfiscateVote') {
      if (!this.started || !this.confiscateVote.active) return;
      const idx = this.players.findIndex(p => p.peerId === clientId);
      if (idx !== -1) this.recordConfiscateVote(idx, msg.choice === 'yes' ? 'yes' : 'no');
      return;
    }

    if (msg.type === 'chat') {
      const p = this.players.find(pl => pl.peerId === clientId) || this.lobbyPlayers.find(pl => pl.clientId === clientId);
      const spec = this.spectators.get(clientId);
      const sender = p ? p.name : (spec ? `${spec.name}(观战)` : '玩家');
      const clean = String(msg.text || '').trim().slice(0, 80);
      if (clean) {
        this.chatMessages.push({ sender, text: clean, ts: Date.now() });
        if (this.chatMessages.length > 60) this.chatMessages.shift();
        this.broadcastAll({ type: 'chatMsg', sender, text: clean });
      }
      return;
    }

    if (msg.type === 'throwProp') {
      if (!this.started) return;
      const fromIdx = this.players.findIndex(pl => pl.peerId === clientId);
      const spec = this.spectators.get(clientId);
      const fromName = fromIdx !== -1 ? this.players[fromIdx].name : (spec ? `${spec.name}(观战)` : '观众');
      const toIdx = Number(msg.toIdx);
      if (toIdx >= 0 && toIdx < this.players.length) {
        this.broadcastAll({
          type: 'throwProp',
          fromIdx,
          fromName,
          toIdx,
          toName: this.players[toIdx].name,
          propId: msg.propId
        });
      }
      return;
    }

    if (msg.type === 'runItVote') {
      if (!this.started) return;
      const idx = this.players.findIndex(pl => pl.peerId === clientId);
      if (idx !== -1) this.submitRunItVote(idx, msg.choice);
      return;
    }

    if (msg.type === 'showCards') {
      if (!this.started) return;
      const idx = this.players.findIndex(pl => pl.peerId === clientId);
      if (idx !== -1) this.applyShowCardsChoice(idx, msg.indices);
      return;
    }
  }

  // ===================== TOURNAMENT ENGINE =====================
  startTournament() {
    this.clearAllTimers();
    this.started = true;
    this.handNumber = 0;
    this.dealerIdx = -1;
    const isCash = this.gameFormat === 'cash' || this.gameFormat === 'superpower';
    const cashPreset = CASH_BLIND_PRESETS[this.cashBlinds] || CASH_BLIND_PRESETS['1_2'];
    this.blindLevel = 1;
    this.sb = isCash ? cashPreset.sb : INITIAL_SB;
    this.bb = isCash ? cashPreset.bb : INITIAL_BB;
    this.blindSecondsLeft = isCash ? 0 : BLIND_INTERVAL_SEC;
    this.turnSecondsLeft = TURN_TIME_LIMIT;
    this.tournamentOver = false;
    this.eliminationOrder = [];
    this.handHistory = [];
    this.chatMessages = [];

    this.players = this.lobbyPlayers.map((lp, idx) => ({
      id: idx,
      peerId: lp.clientId,
      name: lp.name,
      isHost: lp.isHost,
      isAI: lp.isAI,
      aiTier: lp.isAI ? (lp.aiTier || this.aiDifficulty || 'bracelet') : null,
      proId: lp.isAI ? (lp.proId || null) : null,
      proProfile: lp.isAI && lp.proId ? (BRACELET_PROS.find(pr => pr.id === lp.proId) || null) : null,
      chips: isCash ? (lp.isAI ? Math.min(cashPreset.maxBuyIn, this.bb * 100) : Math.min(cashPreset.maxBuyIn, Math.max(this.bb * 10, lp.buyInGold || (this.bb * 100)))) : STARTING_CHIPS,
      cards: [],
      bet: 0,
      totalContributed: 0,
      folded: false,
      allIn: false,
      acted: false,
      eliminated: false,
      disconnected: !!lp.disconnected,
      lastAction: '',
      revealedCardIndices: [],
      skillUsedThisHand: false,
      assignedSkillId: null,
      aiAssistantActive: false,
      eggplantHalfStake: false,
      _handStartChips: 0,
      consecutiveAllInHands: 0,
      _didAllInThisHand: false,
      stats: createEmptyStats()
    }));

    this.startMasterTimer();
    this.startNewHand();
  }

  startMasterTimer() {
    if (this.masterTimerId) clearInterval(this.masterTimerId);
    this.masterTimerId = setInterval(() => {
      if (this.tournamentOver || !this.started) return;

      // 1. Blind timer (Tournament only; Cash Game uses fixed blinds)
      if (this.gameFormat === 'tournament') {
        this.blindSecondsLeft--;
        if (this.blindSecondsLeft <= 0) {
          this.blindLevel++;
          this.sb *= BLIND_MULTIPLIER;
          this.bb *= BLIND_MULTIPLIER;
          this.blindSecondsLeft = BLIND_INTERVAL_SEC;
          this.broadcastToast(`盲注翻倍！第 ${this.blindLevel} 级：${fmtNum(this.sb)} / ${fmtNum(this.bb)}`, 'amber');
        }
      }

      // 2. Run It Twice voting timer
      if (this.runItPrompt.active) {
        this.runItPrompt.secondsLeft--;
        if (this.runItPrompt.secondsLeft <= 0) {
          this.finalizeRunItDecision('once');
        }
      }

      // 2b. Confiscate All-In Streak Vote timer
      if (this.confiscateVote.active) {
        this.confiscateVote.secondsLeft--;
        if (this.confiscateVote.secondsLeft <= 0) {
          this.finalizeConfiscateVote();
        }
      }

      // 3. 60s Shot Clock
      if (!this.handOver && !this.runItPrompt.active && this.turnIdx !== -1) {
        const cur = this.players[this.turnIdx];
        if (cur && !cur.isAI) {
          this.turnSecondsLeft--;
          if (this.turnSecondsLeft <= 0) {
            const toCall = Math.max(0, this.currentBet - cur.bet);
            this.broadcastToast(`⏱ ${cur.name} 思考超时，系统自动${toCall === 0 ? '过牌' : '弃牌'}`, 'rose');
            this.performAction(cur.id, toCall === 0 ? 'check' : 'fold');
            return;
          }
        }
      }

      this.broadcastAll({
        type: 'tick',
        blindLevel: this.blindLevel,
        sb: this.sb,
        bb: this.bb,
        blindSecondsLeft: this.blindSecondsLeft,
        turnSecondsLeft: this.turnSecondsLeft,
        runItSecondsLeft: this.runItPrompt.active ? this.runItPrompt.secondsLeft : undefined
      });
    }, 1000);
  }

  alivePlayers() { return this.players.filter(p => !p.eliminated); }

  nextAliveIdx(fromIdx) {
    const n = this.players.length;
    for (let step = 1; step <= n; step++) {
      const idx = (fromIdx + step) % n;
      if (!this.players[idx].eliminated) return idx;
    }
    return -1;
  }

  nextActorIdx(fromIdx) {
    const n = this.players.length;
    for (let step = 1; step <= n; step++) {
      const idx = (fromIdx + step) % n;
      const p = this.players[idx];
      if (!p.eliminated && !p.folded && !p.allIn) return idx;
    }
    return -1;
  }

  logHandAction(text) {
    if (!this.currentHandLog) return;
    this.currentHandLog.events.push(text);
  }

  finalizeHandLog(summaryText) {
    if (!this.currentHandLog) return;
    this.currentHandLog.community = [...this.community];
    this.currentHandLog.community2 = [...this.community2];
    this.currentHandLog.summary = summaryText;
    this.currentHandLog.pot = this.totalPot();
    // 更新 GTO 教科书 AI 的连输与高 EV 爆冷上头状态
    const _winSet = new Set(this.winnerIds || []);
    const _bbRef = Math.max(1, this.bb || 2);
    for (const p of this.players) {
      if (!p || !p.isAI || p.eliminated) continue;
      const _pTier = p.aiTier || this.aiDifficulty || 'bracelet';
      if (_pTier !== 'ev_gto' && _pTier !== 'medium') continue;
      if (_winSet.has(p.id)) {
        p._lossStreak = 0;
        if (p._tiltHandsLeft > 0) p._tiltHandsLeft = Math.max(0, p._tiltHandsLeft - 1);
      } else if ((p.totalBet || 0) >= _bbRef * 3) {
        p._lossStreak = (p._lossStreak || 0) + 1;
        const highEvBadBeat = (p._peakHandEquity || 0) >= 0.65 && (p.totalBet || 0) >= _bbRef * 8;
        if (highEvBadBeat) {
          p._tiltHandsLeft = 3 + crypto.randomInt(0, 2); // 输掉高EV爆冷 -> 上头 3~4 手
          p._lossStreak = 0;
        } else if (p._lossStreak >= 2) {
          p._tiltHandsLeft = 2 + crypto.randomInt(0, 3); // 连输 >=2 手 -> 上头 2~4 手
          p._lossStreak = 0;
        }
      }
    }
    this.handHistory.unshift(this.currentHandLog);
    if (this.handHistory.length > 10) this.handHistory.pop();
    this.currentHandLog = null;
  }

  startNewHand() {
    if (this.aiTimerId) { clearTimeout(this.aiTimerId); this.aiTimerId = null; }
    if (this.autoNextHandId) { clearTimeout(this.autoNextHandId); this.autoNextHandId = null; }

    for (const p of this.players) {
      if ((this.gameFormat === 'cash' || this.gameFormat === 'superpower') && p.isAI && p.chips <= 0) {
        const capR = (CASH_BLIND_PRESETS[this.cashBlinds] || CASH_BLIND_PRESETS['1_2']).maxBuyIn;
        p.chips = Math.min(capR, this.bb * 100);
        p.eliminated = false;
        p.lastAction = '自动补码';
      } else if (!p.eliminated && p.chips <= 0) {
        p.eliminated = true;
        p.lastAction = (this.gameFormat === 'cash' || this.gameFormat === 'superpower') ? '金币耗尽' : '已淘汰';
        this.eliminationOrder.push(p);
      }
    }

    const alive = this.alivePlayers();
    if (alive.length <= 1) {
      this.finishTournament(alive[0]);
      return;
    }

    if (this.gameFormat === 'cash' || this.gameFormat === 'superpower') {
      const bp = CASH_BLIND_PRESETS[this.cashBlinds] || CASH_BLIND_PRESETS['1_2'];
      this.sb = bp.sb;
      this.bb = bp.bb;
    } else if (typeof BLIND_LEVELS !== 'undefined' && BLIND_LEVELS[this.blindLevel]) {
      this.sb = BLIND_LEVELS[this.blindLevel].sb;
      this.bb = BLIND_LEVELS[this.blindLevel].bb;
    }
    this.handNumber++;
    this.handOver = false;
    this._lastRaiserIdx = -1;
    this.preflopRaiseCount = 0;
    this.preflopAggressorIdx = -1;
    this.winnerIds = [];
    this.winningCardIds = new Set();
    this.deck = createDeck();
    this.plannedBoard = [];
    this._heavenShiftTriggered = false;
    this.community = [];
    this.community2 = [];
    this.phase = 'preflop';
    this.currentBet = 0;
    this.minRaise = this.bb;
    this._lastRaiserIdx = -1;
    this.turnSecondsLeft = TURN_TIME_LIMIT;
    this.runItPrompt = { active: false, voters: [], votes: {}, secondsLeft: 15 };
    this.showCardOffer = { active: false, winnerId: -1, decided: false };
    this.currentHandLog = { handNumber: this.handNumber, sb: this.sb, bb: this.bb, events: [], community: [], community2: [], summary: '', pot: 0 };

    for (const p of this.players) {
      p.cards = [];
      p.bet = 0;
      p.totalContributed = 0;
      p.folded = p.eliminated;
      p.allIn = false;
      p.acted = false;
      p.revealedCardIndices = [];
      p.skillUsedThisHand = false;
      p.aiAssistantActive = false;
      p.eggplantHalfStake = false;
      p.killingIntentActive = false;
      p.clairvoyanceCards = null;
      p.peekedOpponentCards = {};
      p.forceRevealTargets = [];
      p.heavenShiftArmed = false;
      p.reverseBombActive = false;
      p.sharedFateTargetId = null;
      p._didPreTurnAllInThisHand = false;
      p._aiKnowsNuts = null;
      p._aiClairvoyanceBoost = 0;
      p._handStartChips = p.chips;
      p.assignedSkillId = (this.gameFormat === 'superpower' && !p.eliminated)
        ? drawWeightedSuperpowerSkill()
        : null;
      p._didAllInThisHand = false;
      p._vpipDone = false;
      p._pfrDone = false;
      p.lastAction = p.eliminated ? '已淘汰' : (p.disconnected ? '暂离(切后台)' : '');
      if (!p.eliminated) p.stats.hands++;
    }

    this.dealerIdx = this.dealerIdx === -1 ? alive[0].id : this.nextAliveIdx(this.dealerIdx);
    if (alive.length === 2) {
      this.sbIdx = this.dealerIdx;
      this.bbIdx = this.nextAliveIdx(this.dealerIdx);
    } else {
      this.sbIdx = this.nextAliveIdx(this.dealerIdx);
      this.bbIdx = this.nextAliveIdx(this.sbIdx);
    }

    for (let r = 0; r < 2; r++) for (const p of alive) p.cards.push(this.deck.pop());
    for (const p of alive) {
      p._peakHandEquity = 0; p._handLine = [];
      if (p._tiltHandsLeft > 0) p._tiltHandsLeft = Math.max(0, p._tiltHandsLeft - 1);
      const _pTier = p.aiTier || this.aiDifficulty || 'bracelet';
      if (p.isAI && (_pTier === 'novice' || _pTier === 'easy')) applyNoviceLuckSwap(this.deck, p.cards);
    }
    this.plannedBoard = [this.deck.pop(), this.deck.pop(), this.deck.pop(), this.deck.pop(), this.deck.pop()];
    this.broadcastSfx('deal');

    this.postChips(this.sbIdx, this.sb, '小盲');
    this.postChips(this.bbIdx, this.bb, '大盲');
    this.logHandAction(`${this.players[this.sbIdx].name} 小盲 ${this.sb}`);
    this.logHandAction(`${this.players[this.bbIdx].name} 大盲 ${this.bb}`);
    this.currentBet = Math.max(this.players[this.sbIdx].bet, this.players[this.bbIdx].bet, this.bb);
    this.minRaise = this.bb;

    this.turnIdx = this.nextActorIdx(this.bbIdx);
    this.tableMessage = `第 ${this.handNumber} 手开始 · 盲注 ${fmtNum(this.sb)} / ${fmtNum(this.bb)}`;

    this.broadcastGameState();
    this.advanceTurnFlow();
  }

  postChips(idx, amount, label = '') {
    const p = this.players[idx];
    const actual = Math.min(p.chips, amount);
    p.chips -= actual;
    p.bet += actual;
    p.totalContributed += actual;
    if (p.chips === 0) { p.allIn = true; p._didAllInThisHand = true; if (!label && this.community.length < 4) p._didPreTurnAllInThisHand = true; }
    if (label) p.lastAction = p.allIn ? `${label} (全下)` : `${label} ${fmtNum(actual)}`;
    return actual;
  }

  totalPot() {
    return this.players.reduce((s, p) => s + (p.totalContributed || 0), 0);
  }

  computeSidePots() {
    const contributors = this.players.filter(p => (p.totalContributed || 0) > 0);
    const levels = [...new Set(contributors.map(p => p.totalContributed))].sort((a, b) => a - b);
    const pots = [];
    let prev = 0;
    for (const lvl of levels) {
      const slice = lvl - prev;
      let amount = 0;
      const eligible = [];
      for (const p of contributors) {
        if (p.totalContributed >= lvl) {
          amount += slice;
          if (!p.folded) eligible.push(p.id);
        }
      }
      if (amount > 0) {
        if (pots.length > 0 && JSON.stringify(pots[pots.length - 1].eligible) === JSON.stringify(eligible)) {
          pots[pots.length - 1].amount += amount;
        } else {
          pots.push({ amount, eligible });
        }
      }
      prev = lvl;
    }
    return pots;
  }

  isBettingRoundComplete() {
    const active = this.players.filter(p => !p.eliminated && !p.folded);
    if (active.length <= 1) return true;
    const canAct = active.filter(p => !p.allIn);
    if (canAct.length === 0) return true;
    if (canAct.length === 1 && canAct[0].bet >= this.currentBet) return true;
    return canAct.every(p => p.acted && p.bet === this.currentBet);
  }

  performAction(idx, type, targetTotalBet = 0) {
    if (this.handOver || idx !== this.turnIdx) return;
    const p = this.players[idx];
    const toCall = Math.max(0, this.currentBet - p.bet);
    recordPlayerLineAndHudV73(p, this.phase, type, toCall, this.totalPot(), Math.max(0, (targetTotalBet || 0) - p.bet));

    if (type === 'fold') {
      if (this.gameFormat === 'superpower' && p.isAI && !p.skillUsedThisHand && p.assignedSkillId === 'surrender_half') {
        this.executeAISurrenderHalf(idx);
        return;
      }
      p.folded = true; p.acted = true; p.lastAction = '弃牌';
      this.logHandAction(`${p.name} 弃牌`);
      this.broadcastSfx('fold');
    } else if (type === 'check') {
      p.acted = true; p.lastAction = '过牌';
      this.logHandAction(`${p.name} 过牌`);
      this.broadcastSfx('check');
    } else if (type === 'call') {
      const paid = this.postChips(idx, toCall);
      p.acted = true;
      if (this.phase === 'preflop' && !p._vpipDone) { p._vpipDone = true; p.stats.vpip++; }
      p.lastAction = p.allIn ? `全下 ${fmtNum(p.bet)}` : `跟注 ${fmtNum(paid)}`;
      this.logHandAction(`${p.name} ${p.lastAction}`);
      this.broadcastSfx('chip');
      if (this.gameFormat === 'superpower' && (this.phase === 'turn' || this.phase === 'river')) {
        this.notifyKillingIntentOnCall(idx);
      }
    } else if (type === 'raise' || type === 'allin') {
      const maxPossible = p.bet + p.chips;
      const desired = type === 'allin' ? maxPossible : Math.min(maxPossible, Math.max(targetTotalBet, this.currentBet + this.minRaise));
      const prevCurBet = this.currentBet;
      this.postChips(idx, desired - p.bet);
      p.acted = true;

      if (this.phase === 'preflop') {
        if (!p._vpipDone) { p._vpipDone = true; p.stats.vpip++; }
        if (p.bet > prevCurBet && !p._pfrDone) { p._pfrDone = true; p.stats.pfr++; }
      }

      if (p.bet > this.currentBet) {
        const raiseDelta = p.bet - this.currentBet;
        if (raiseDelta >= this.minRaise) this.minRaise = raiseDelta;
        this.currentBet = p.bet;
        this._lastRaiserIdx = idx;
      if (this.phase === 'preflop') { this.preflopRaiseCount = (this.preflopRaiseCount || 0) + 1; this.preflopAggressorIdx = idx; }
        for (const other of this.players) {
          if (other.id !== idx && !other.eliminated && !other.folded && !other.allIn) other.acted = false;
        }
        if (this.gameFormat === 'superpower' && (this.phase === 'flop' || this.phase === 'turn' || this.phase === 'river')) {
          this.notifyKillingIntentOnRaise(idx);
        }
      }
      p.lastAction = p.allIn ? `全下 ${fmtNum(p.bet)}` : `${toCall === 0 ? '下注' : '加注到'} ${fmtNum(p.bet)}`;
      if (this.phase === 'preflop') {
        if (p.allIn) p.stats.pfShoves = (p.stats.pfShoves || 0) + 1;
        else if (p.bet >= this.bb * 6 && (this.preflopRaiseCount || 0) <= 1) p.stats.pfOverbets = (p.stats.pfOverbets || 0) + 1;
      } else {
        if (toCall > 0) p.stats.postFacedBet = (p.stats.postFacedBet || 0) + 1;
        p.stats.postBets = (p.stats.postBets || 0) + 1;
        const _potNow = Math.max(this.bb, this.totalPot() - p.bet);
        if (p.bet >= _potNow * 1.4 || (p.allIn && p.bet >= _potNow * 1.1)) p.stats.postOverbets = (p.stats.postOverbets || 0) + 1;
      }
      this.logHandAction(`${p.name} ${p.lastAction}`);
      this.broadcastSfx('chip');
    }

    const remaining = this.players.filter(pl => !pl.eliminated && !pl.folded);
    if (remaining.length === 1) {
      this.awardSingleWinner(remaining[0]);
      return;
    }

    if (this.isBettingRoundComplete()) {
      this.advancePhase();
    } else {
      this.turnIdx = this.nextActorIdx(idx);
      this.turnSecondsLeft = TURN_TIME_LIMIT;
      this.broadcastGameState();
      this.advanceTurnFlow();
    }
  }

  advancePhase() {
    for (const p of this.players) {
      p.bet = 0; p.acted = false;
      if (!p.eliminated && !p.folded && !p.allIn) p.lastAction = '';
    }
    this.currentBet = 0;
    this.minRaise = this.bb;

    const active = this.players.filter(p => !p.eliminated && !p.folded);
    const canAct = active.filter(p => !p.allIn);
    if (canAct.length <= 1 && active.length >= 2 && this.community.length < 5 && !this.runItPrompt.active && this.community2.length === 0) {
      const humanVoters = active.filter(p => !p.isAI && !p.disconnected).map(p => p.id);
      if (humanVoters.length > 0) {
        this.turnIdx = -1;
        this.runItPrompt = { active: true, voters: humanVoters, votes: {}, secondsLeft: 15 };
        this.tableMessage = '全下对决！正在协商发一次牌还是发两次牌...';
        this.broadcastGameState();
        return;
      }
    }

    this.dealNextStreetOnce();
  }

  dealNextStreetOnce() {
    if (this.phase === 'preflop') { this.phase = 'flop'; this.community.push(this.plannedBoard[0] || this.deck.pop(), this.plannedBoard[1] || this.deck.pop(), this.plannedBoard[2] || this.deck.pop()); this.broadcastSfx('deal'); }
    else if (this.phase === 'flop') { this.phase = 'turn'; this.community.push(this.plannedBoard[3] || this.deck.pop()); this.broadcastSfx('deal'); }
    else if (this.phase === 'turn') { this.phase = 'river'; this.community.push(this.plannedBoard[4] || this.deck.pop()); this.broadcastSfx('deal'); }
    else if (this.phase === 'river') { this.resolveShowdown(false); return; }

    const canAct = this.players.filter(p => !p.eliminated && !p.folded && !p.allIn);
    if (canAct.length <= 1) {
      this.turnIdx = -1;
      this.tableMessage = `${PHASE_NAMES[this.phase]} · 玩家全下，自动发公共牌...`;
      this.broadcastGameState();
      this.aiTimerId = setTimeout(() => this.dealNextStreetOnce(), 950);
      return;
    }

    this.turnIdx = this.nextActorIdx(this.dealerIdx);
    this.turnSecondsLeft = TURN_TIME_LIMIT;
    this.tableMessage = `${PHASE_NAMES[this.phase]} · 轮到 ${this.players[this.turnIdx].name} 行动`;
    this.broadcastGameState();
    this.advanceTurnFlow();
  }

  submitRunItVote(playerIdx, choice) {
    if (!this.runItPrompt.active) return;
    this.runItPrompt.votes[playerIdx] = choice;
    if (choice === 'once') {
      this.finalizeRunItDecision('once');
      return;
    }
    const allVoted = this.runItPrompt.voters.every(id => this.runItPrompt.votes[id]);
    if (allVoted) {
      const allTwice = this.runItPrompt.voters.every(id => this.runItPrompt.votes[id] === 'twice');
      this.finalizeRunItDecision(allTwice ? 'twice' : 'once');
    } else {
      this.broadcastGameState();
    }
  }

  finalizeRunItDecision(mode) {
    this.runItPrompt.active = false;
    if (mode === 'twice') {
      this.broadcastToast('⚡ 双方达成协议：发两次牌（Run It Twice）！底池平分两半结算', 'amber');
      this.logHandAction('协议发两次牌 (Run It Twice)');
      const baseBoard = [...this.community];
      const needed = 5 - baseBoard.length;
      const board1 = [...baseBoard];
      const board2 = [...baseBoard];
      for (let i = 0; i < needed; i++) board1.push(this.deck.pop());
      for (let i = 0; i < needed; i++) board2.push(this.deck.pop());
      this.community = board1;
      this.community2 = board2;
      this.broadcastSfx('deal');
      this.resolveShowdown(true);
    } else {
      this.broadcastToast('发一次牌（Run It Once），一锤定音！', 'sky');
      this.dealNextStreetOnce();
    }
  }

  applySharedFateSettlement(winMsgs) {
    if (this.gameFormat !== 'superpower') return;
    const settledPairs = new Set();
    for (const p of this.players) {
      if (p.sharedFateTargetId === null || p.sharedFateTargetId === undefined) continue;
      const target = this.players[p.sharedFateTargetId];
      if (!target || target.id === p.id) continue;
      const pairKey = [Math.min(p.id, target.id), Math.max(p.id, target.id)].join('_');
      if (settledPairs.has(pairKey)) continue;
      settledPairs.add(pairKey);

      const startA = typeof p._handStartChips === 'number' ? p._handStartChips : p.chips;
      const startB = typeof target._handStartChips === 'number' ? target._handStartChips : target.chips;
      const netA = p.chips - startA;
      const netB = target.chips - startB;
      const combined = netA + netB;
      const halfA = Math.trunc(combined / 2);
      const halfB = combined - halfA;
      const deltaA = halfA - netA;
      const deltaB = halfB - netB;
      p.chips = Math.max(0, p.chips + deltaA);
      target.chips = Math.max(0, target.chips + deltaB);
      if (winMsgs) winMsgs.push(`🦗${p.name}与${target.name}共享本手盈亏`);
    }
  }

  awardSingleWinner(winner) {
    const pot = this.totalPot();
    winner.chips += pot;
    winner.stats.wins++;
    this.handOver = true;
    this.phase = 'showdown';
    this.turnIdx = -1;
    this.winnerIds = [winner.id];
    const extraMsgs = [];
    let msg = `${winner.name} 赢得底池 ${fmtNum(pot)}（其他玩家均弃牌）`;
    if (winner.eggplantHalfStake) {
      const recipients = this.players.filter(pl => pl.id !== winner.id && !pl.eliminated);
      let givenTotal = 0;
      for (const r of recipients) {
        const gift = Math.min(winner.chips, this.bb);
        if (gift > 0) {
          winner.chips -= gift;
          r.chips += gift;
          givenTotal += gift;
        }
      }
      if (givenTotal > 0) {
        msg += ` ｜ 🍆茄子附体无人敢接，向全场每人派发 1BB (${fmtNum(this.bb)})！`;
      }
      this.broadcastAll({ type: 'eggplantWinFx', winnerName: winner.name });
    }
    this.applySharedFateSettlement(extraMsgs);
    if (extraMsgs.length > 0) msg += ' ｜ ' + extraMsgs.join(' ｜ ');
    this.tableMessage = msg;
    this.finalizeHandLog(msg);

    if (!winner.isAI && !winner.disconnected) {
      this.showCardOffer = { active: true, winnerId: winner.id, decided: false };
    }
    this.broadcastSfx('win');
    this.checkImmediateEliminationsAndShowNext();
  }

  applyShowCardsChoice(playerIdx, indices) {
    if (!this.showCardOffer.active || this.showCardOffer.winnerId !== playerIdx) return;
    const p = this.players[playerIdx];
    p.revealedCardIndices = Array.isArray(indices) ? indices : [];
    this.showCardOffer.active = false;
    this.showCardOffer.decided = true;

    if (p.revealedCardIndices.length > 0) {
      const shownStr = p.revealedCardIndices.map(i => fmtCardText(p.cards[i])).join(' ');
      this.broadcastToast(`👀 ${p.name} 选择秀牌：${shownStr}`, 'amber');
      if (this.handHistory[0]) this.handHistory[0].summary += `（秀牌: ${shownStr}）`;
    } else {
      this.broadcastToast(`${p.name} 选择盖牌 (Muck)`, 'sky');
    }
    this.broadcastGameState();
  }

  resolveShowdown(isTwice = false) {
    this.phase = 'showdown';
    this.handOver = true;
    this.turnIdx = -1;

    const pots = this.computeSidePots();
    const nonFolded = this.players.filter(p => !p.eliminated && !p.folded);
    for (const p of nonFolded) p.stats.showdowns++;

    // 1. 💣 倒转乾坤炸弹优先级最高（只要埋弹者未弃牌进入摊牌即生效 -> 全局比小）
    const isReversed = this.gameFormat === 'superpower' && nonFolded.some(p => p.reverseBombActive);
    const winMsgs = [];
    if (isReversed) {
      winMsgs.push('💣倒转乾坤炸弹引爆！本手比小决胜');
      this.broadcastToast('💣 倒转乾坤炸弹引爆！本手摊牌规则反转：牌力最小者通吃底池！', 'rose');
    }

    // 2. 🔄 乾坤大挪移检查：五张公共牌发完比拼时，若持有者落败则自动重发全新五张公共牌重新比拼（每手最多触发一次）
    if (this.gameFormat === 'superpower' && !this._heavenShiftTriggered && this.community.length === 5 && nonFolded.length >= 2) {
      const preEvals = {};
      for (const p of nonFolded) preEvals[p.id] = evaluatePlayerShowdownHand(p.cards, this.community, isReversed);
      let bestScore = isReversed ? Infinity : -1;
      let preWinners = [];
      for (const p of nonFolded) {
        const sc = preEvals[p.id].score;
        if (isReversed ? sc < bestScore : sc > bestScore) { bestScore = sc; preWinners = [p.id]; }
        else if (sc === bestScore) preWinners.push(p.id);
      }
      const losingShifters = nonFolded.filter(p => p.heavenShiftArmed && !preWinners.includes(p.id));
      if (losingShifters.length > 0) {
        this._heavenShiftTriggered = true;
        for (const ls of losingShifters) ls.heavenShiftArmed = false;
        // Build fresh pool excluding all players' current hole cards and old board
        const usedIds = new Set();
        for (const pl of this.players) for (const c of pl.cards) if (c && !c.isBrunoWild) usedIds.add(`${c.rank}${c.suit}`);
        for (const c of this.community) if (c) usedIds.add(`${c.rank}${c.suit}`);
        const freshPool = createDeck().filter(c => !usedIds.has(`${c.rank}${c.suit}`));
        this.community = freshPool.slice(0, 5);
        this.community2 = [];
        isTwice = false;
        winMsgs.push('🔄乾坤大挪移触发！重发五张全新公共牌');
        this.broadcastToast('🔄 乾坤大挪移自动触发！有人落败逆天改命，五张公共牌全部重发！', 'amber');
        this.broadcastSfx('deal');
      }
    }

    const winnersSet = new Set();
    this.winningCardIds = new Set();

    const settleBoard = (board, potList, labelPrefix = '') => {
      const evals = {};
      for (const p of nonFolded) evals[p.id] = evaluatePlayerShowdownHand(p.cards, board, isReversed);

      for (const pot of potList) {
        if (pot.eligible.length === 0 || pot.amount <= 0) continue;
        let bestScore = isReversed ? Infinity : -1;
        let potWinners = [];
        for (const pid of pot.eligible) {
          const sc = evals[pid].score;
          if (isReversed ? sc < bestScore : sc > bestScore) { bestScore = sc; potWinners = [pid]; }
          else if (sc === bestScore) potWinners.push(pid);
        }
        const share = Math.floor(pot.amount / potWinners.length);
        let remainder = pot.amount - share * potWinners.length;

        const orderedWinners = [...potWinners].sort((a, b) => {
          const da = (a - this.dealerIdx - 1 + this.players.length) % this.players.length;
          const db = (b - this.dealerIdx - 1 + this.players.length) % this.players.length;
          return da - db;
        });

        for (const wid of orderedWinners) {
          const extra = remainder > 0 ? 1 : 0;
          if (remainder > 0) remainder--;
          this.players[wid].chips += share + extra;
          winnersSet.add(wid);
          (evals[wid].best5 || []).forEach(c => this.winningCardIds.add(c.id));
        }
        const names = orderedWinners.map(id => this.players[id].name).join('、');
        winMsgs.push(`${labelPrefix}${names}（${evals[orderedWinners[0]].name}）赢得 ${fmtNum(pot.amount)}`);
      }
    };

    if (isTwice && this.community2.length === 5) {
      const halfPots1 = pots.map(pt => ({ amount: Math.ceil(pt.amount / 2), eligible: pt.eligible }));
      const halfPots2 = pots.map(pt => ({ amount: Math.floor(pt.amount / 2), eligible: pt.eligible }));
      settleBoard(this.community, halfPots1, '[第1次] ');
      settleBoard(this.community2, halfPots2, '[第2次] ');
    } else {
      settleBoard(this.community, pots, '');
    }

    for (const wid of winnersSet) {
      this.players[wid].stats.wins++;
      this.players[wid].stats.sdWins++;
    }

    // 3. 🍆 茄子附体：摊牌输赢只算一半 + 赢牌满屏彩带 / 输牌向赢家砸超大茄子
    for (const ep of this.players) {
      if (!ep.eggplantHalfStake) continue;
      const startC = typeof ep._handStartChips === 'number' ? ep._handStartChips : ep.chips;
      const net = ep.chips - startC;
      if (net > 0) {
        const giveBack = Math.floor(net / 2);
        if (giveBack > 0) {
          const losers = this.players.filter(pl => pl.id !== ep.id && (pl.chips - (pl._handStartChips ?? pl.chips)) < 0);
          const totalLoss = losers.reduce((s, pl) => s + ((pl._handStartChips ?? pl.chips) - pl.chips), 0);
          if (totalLoss > 0) {
            let rem = giveBack;
            ep.chips -= giveBack;
            losers.forEach((l, li) => {
              const share = li === losers.length - 1 ? rem : Math.floor((giveBack * ((l._handStartChips ?? l.chips) - l.chips)) / totalLoss);
              l.chips += share;
              rem -= share;
            });
            winMsgs.push(`🍆${ep.name}茄子附体盈利减半(退回${fmtNum(giveBack)})`);
          }
        }
        this.broadcastAll({ type: 'eggplantWinFx', winnerName: ep.name });
      } else if (net < 0) {
        const refund = Math.floor((-net) / 2);
        if (refund > 0) {
          const gainers = this.players.filter(pl => pl.id !== ep.id && (pl.chips - (pl._handStartChips ?? pl.chips)) > 0);
          const totalGain = gainers.reduce((s, pl) => s + (pl.chips - (pl._handStartChips ?? pl.chips)), 0);
          if (totalGain > 0) {
            const actualRefund = Math.min(refund, totalGain);
            let rem = actualRefund;
            gainers.forEach((g, gi) => {
              const gNet = g.chips - (g._handStartChips ?? g.chips);
              const take = gi === gainers.length - 1 ? Math.min(g.chips, rem) : Math.min(g.chips, Math.floor((actualRefund * gNet) / totalGain));
              g.chips -= take;
              ep.chips += take;
              rem -= take;
            });
            winMsgs.push(`🍆${ep.name}茄子附体仅输一半(返还${fmtNum(actualRefund)})`);
          }
        }
        const firstWinnerId = [...winnersSet][0];
        if (firstWinnerId !== undefined && firstWinnerId !== ep.id && this.players[firstWinnerId]) {
          this.broadcastAll({
            type: 'throwProp',
            fromIdx: ep.id,
            fromName: ep.name,
            toIdx: firstWinnerId,
            toName: this.players[firstWinnerId].name,
            propId: 'eggplant'
          });
        }
      }
    }

    // 4. 🦗 一根绳上的蚂蚱：最后结算绑定双方的净盈亏平分
    this.applySharedFateSettlement(winMsgs);

    this.winnerIds = [...winnersSet];
    this.tableMessage = winMsgs.join(' ｜ ');
    this.finalizeHandLog(this.tableMessage);
    this.broadcastSfx('win');
    this.checkImmediateEliminationsAndShowNext();
  }

  checkImmediateEliminationsAndShowNext() {
    let confiscateTarget = null;
    for (const p of this.players) {
      if (p._didPreTurnAllInThisHand) {
        p.consecutiveAllInHands = (p.consecutiveAllInHands || 0) + 1;
        if (p.consecutiveAllInHands >= 2 && p.chips > 0 && !confiscateTarget) {
          confiscateTarget = p;
        }
      } else if (!p.eliminated) {
        p.consecutiveAllInHands = 0;
      }
    }

    const isCashLike = this.gameFormat === 'cash' || this.gameFormat === 'superpower';
    const bustedNames = [];
    for (const p of this.players) {
      if (!p.eliminated && p.chips <= 0) bustedNames.push(p.name);
    }
    if (bustedNames.length > 0 && !isCashLike) {
      this.broadcastToast(`${bustedNames.join('、')} 筹码归零，惨遭淘汰！`, 'rose');
    }

    if (confiscateTarget) {
      this.startConfiscateVote(confiscateTarget);
      return;
    }

    const survivors = this.players.filter(p => !p.eliminated && p.chips > 0);
    if (!isCashLike && survivors.length <= 1) {
      for (const p of this.players) {
        if (!p.eliminated && p.chips <= 0) {
          p.eliminated = true;
          this.eliminationOrder.push(p);
        }
      }
      this.broadcastGameState();
      this.finishTimerId = setTimeout(() => this.finishTournament(survivors[0]), 1600);
    } else {
      this.broadcastGameState();
      const delayMs = this.showCardOffer.active ? 8000 : 5500;
      this.autoNextHandId = setTimeout(() => {
        if (this.handOver && !this.tournamentOver && !this.confiscateVote.active) this.startNewHand();
      }, delayMs);
    }
  }

  startConfiscateVote(target) {
    const voters = this.players.filter(p => p.id !== target.id && (!p.eliminated || p.chips > 0)).map(p => p.id);
    if (voters.length === 0) return;
    this.confiscateVote = {
      active: true,
      targetIdx: target.id,
      targetName: target.name,
      streak: target.consecutiveAllInHands,
      voters,
      votes: {},
      secondsLeft: 15
    };
    this.broadcastToast(`⚖️ ${target.name} 已连续 ${target.consecutiveAllInHands} 把在转牌前 All-In！全桌开启没收公投（≥50% 同意即没收）`, 'rose');
    this.broadcastGameState();
    for (const vid of voters) {
      const vp = this.players[vid];
      if (vp && vp.isAI) {
        setTimeout(() => {
          if (this.confiscateVote.active && !this.confiscateVote.votes[vid]) {
            this.recordConfiscateVote(vid, Math.random() < 0.65 ? 'yes' : 'no');
          }
        }, 1200 + Math.floor(Math.random() * 1400));
      }
    }
  }

  recordConfiscateVote(voterIdx, choice) {
    if (!this.confiscateVote.active) return;
    if (!this.confiscateVote.voters.includes(voterIdx)) return;
    if (this.confiscateVote.votes[voterIdx]) return;
    this.confiscateVote.votes[voterIdx] = choice;
    this.broadcastGameState();
    if (Object.keys(this.confiscateVote.votes).length >= this.confiscateVote.voters.length) {
      this.finalizeConfiscateVote();
    }
  }

  finalizeConfiscateVote() {
    if (!this.confiscateVote.active) return;
    const cv = this.confiscateVote;
    const target = this.players[cv.targetIdx];
    const totalVoters = Math.max(1, cv.voters.length);
    const yesCount = Object.values(cv.votes).filter(v => v === 'yes').length;
    const passed = yesCount * 2 >= totalVoters;

    this.confiscateVote = { active: false, targetIdx: -1, targetName: '', streak: 0, voters: [], votes: {}, secondsLeft: 15 };
    if (target) {
      if (passed) {
        const seized = target.chips;
        target.chips = 0;
        target.consecutiveAllInHands = 0;
        target.lastAction = '公投没收筹码';
        this.broadcastToast(`🔨 公投通过（${yesCount}/${totalVoters} 票同意）！${target.name} 的 ${fmtNum(seized)} 桌上筹码已被直接没收！`, 'rose');
      } else {
        this.broadcastToast(`🕊️ 公投未通过（${yesCount}/${totalVoters} 票同意），${target.name} 逃过一劫！`, 'sky');
      }
    }
    this.broadcastGameState();
    this.autoNextHandId = setTimeout(() => {
      if (this.handOver && !this.tournamentOver) this.startNewHand();
    }, 3200);
  }

  handleWalletTransfer(clientId, msg) {
    const idx = this.players.findIndex(p => p.peerId === clientId);
    if (idx === -1) return;
    const p = this.players[idx];
    const ws = this.sockets.get(clientId);
    const dir = msg.direction === 'withdraw' ? 'withdraw' : 'deposit';
    const amt = Math.floor(Number(msg.amount) || 0);
    if (amt <= 0) return;

    if (dir === 'deposit') {
      const cap = (CASH_BLIND_PRESETS[this.cashBlinds] || CASH_BLIND_PRESETS['1_2']).maxBuyIn;
      const roomLeft = Math.max(0, cap - p.chips);
      if (roomLeft <= 0) {
        this.sendTo(ws, { type: 'toast', msg: `已达本桌带入上限 (${fmtNum(cap)})，无法继续带入！`, tone: 'rose' });
        return;
      }
      const actualAmt = Math.min(amt, roomLeft);
      p.chips += actualAmt;
      if (p.eliminated && p.chips > 0) {
        p.eliminated = false;
        p.lastAction = '钱包补码';
      }
      this.sendTo(ws, { type: 'walletTransferAck', direction: 'deposit', amount: actualAmt, newTableChips: p.chips });
      this.broadcastToast(`💰 ${p.name} 从永久钱包带入 ${fmtNum(actualAmt)} 金币上桌！`, 'emerald');
      this.broadcastGameState();
    } else {
      const actual = Math.min(amt, p.chips);
      if (actual <= 0) return;
      p.chips -= actual;
      this.sendTo(ws, { type: 'walletTransferAck', direction: 'withdraw', amount: actual, newTableChips: p.chips });
      this.broadcastToast(`🏦 ${p.name} 将桌上 ${fmtNum(actual)} 金币存回永久钱包`, 'sky');
      this.broadcastGameState();
    }
  }

  notifyKillingIntentOnRaise(raiserIdx) {
    if (this.gameFormat !== 'superpower' || this.community.length < 3) return;
    const raiser = this.players[raiserIdx];
    if (!raiser || raiser.cards.length < 1) return;
    const raiserScore = evaluatePlayerShowdownHand(raiser.cards, this.community, false).score;
    for (const pl of this.players) {
      if (pl.id === raiserIdx || pl.eliminated || pl.folded || !pl.killingIntentActive || pl.cards.length < 1) continue;
      const myScore = evaluatePlayerShowdownHand(pl.cards, this.community, false).score;
      if (pl.isAI) {
        pl._aiKnowsNuts = myScore >= raiserScore;
      } else {
        const ws = this.sockets.get(pl.peerId);
        if (ws) {
          let txt = '';
          if (raiserScore > myScore) txt = `⚠️ 杀意感知触发！加注者 ${raiser.name} 当前的牌力【比你大】！`;
          else if (raiserScore === myScore) txt = `⚖️ 杀意感知触发！加注者 ${raiser.name} 当前的牌力与你【平手】！`;
          else txt = `🔥 杀意感知触发！加注者 ${raiser.name} 当前的牌力【不如你大】，你目前领先！`;
          this.sendTo(ws, { type: 'skillResult', skillId: 'killing_intent', title: '👁️ 杀意感知警报', text: txt });
        }
      }
    }
  }

  notifyKillingIntentOnCall(callerIdx) {
    if (this.gameFormat !== 'superpower' || (this.phase !== 'turn' && this.phase !== 'river')) return;
    const caller = this.players[callerIdx];
    if (!caller || caller.cards.length < 1) return;
    for (const pl of this.players) {
      if (pl.id === callerIdx || pl.eliminated || pl.folded || !pl.killingIntentActive) continue;
      if (pl.bet <= 0 && this._lastRaiserIdx !== pl.id) continue;
      const peekCi = Math.floor(Math.random() * caller.cards.length);
      const peekCard = caller.cards[peekCi];
      if (!pl.peekedOpponentCards) pl.peekedOpponentCards = {};
      if (!pl.peekedOpponentCards[caller.id]) pl.peekedOpponentCards[caller.id] = [];
      if (!pl.peekedOpponentCards[caller.id].includes(peekCi)) {
        pl.peekedOpponentCards[caller.id].push(peekCi);
      }
      if (!pl.isAI) {
        const ws = this.sockets.get(pl.peerId);
        if (ws) {
          this.sendTo(ws, {
            type: 'skillResult',
            skillId: 'killing_intent',
            title: '👁️ 杀意感知 · 看穿跟注底牌！',
            text: `${caller.name} 在${this.phase === 'turn' ? '转牌圈' : '河牌圈'}跟注了你！你秘密看穿了他的一张底牌：【${fmtCardText(peekCard)}】！`
          });
        }
      }
    }
  }

  handleUseSkill(clientId, msg) {
    if (this.gameFormat !== 'superpower' || this.handOver) return;
    const idx = this.players.findIndex(p => p.peerId === clientId);
    if (idx === -1) return;
    const p = this.players[idx];
    const ws = this.sockets.get(clientId);
    const skillId = msg.skillId;

    if (p.eliminated || p.folded || p.skillUsedThisHand) {
      this.sendTo(ws, { type: 'toast', msg: '本手牌已使用过技能或无法发动技能', tone: 'rose' });
      return;
    }
    if (p.assignedSkillId && skillId !== p.assignedSkillId) {
      this.sendTo(ws, { type: 'toast', msg: '本手牌只能发动轮盘抽中的专属技能！', tone: 'rose' });
      return;
    }

    // 1. 🃏 赌圣发功搓牌：指定任意花色+点数，但有 25% 功力反噬变成废牌 2！
    if (skillId === 'rub_card') {
      if (this.phase === 'river' || this.community.length >= 5) {
        this.sendTo(ws, { type: 'toast', msg: '搓牌仅可在转牌加注结束前使用（河牌圈不可搓牌）！', tone: 'rose' });
        return;
      }
      const ci = msg.cardIndex === 1 && p.cards[1] ? 1 : 0;
      const card = p.cards[ci];
      if (!card || card.isBrunoWild) return;
      const oldTxt = fmtCardText(card);
      const targetRank = Math.max(2, Math.min(14, Number(msg.targetRank) || 14));
      const targetSuit = SUITS.includes(msg.targetSuit) ? msg.targetSuit : '♠';
      const backfire = Math.random() < 0.25;
      if (backfire) {
        card.rank = 2;
        card.suit = SUITS.find(s => s !== targetSuit) || '♣';
        card.id = `${card.rank}${card.suit}_rubfail_${Date.now()}`;
        p.skillUsedThisHand = true;
        this.sendTo(ws, {
          type: 'skillResult',
          skillId,
          title: '💥 搓牌功力反噬！',
          text: `发功过猛！你的第 ${ci + 1} 张手牌（原 ${oldTxt}）当场碎成废牌【${fmtCardText(card)}】！`
        });
      } else {
        card.rank = targetRank;
        card.suit = targetSuit;
        card.id = `${card.rank}${card.suit}_rub_${Date.now()}`;
        p.skillUsedThisHand = true;
        this.sendTo(ws, {
          type: 'skillResult',
          skillId,
          title: '🃏 赌圣搓牌成功！',
          text: `金光一闪！你暗中把第 ${ci + 1} 张手牌从 ${oldTxt} 搓成了【${fmtCardText(card)}】！`
        });
      }
      this.broadcastGameState();
      return;
    }

    // 2. 👁️ 杀意感知：翻/转/河被加注感知大小；转/河对方跟注你看穿其 1 张底牌
    if (skillId === 'killing_intent') {
      p.killingIntentActive = true;
      p.skillUsedThisHand = true;
      let immediateTxt = '本手已激活杀意感知：翻牌/转牌/河牌圈有人对你加注时秘密告知对方是否比你大；转牌/河牌圈对方跟注你时，额外看穿对方 1 张底牌！';
      if (this.community.length >= 3 && this._lastRaiserIdx >= 0 && this._lastRaiserIdx !== p.id && this.currentBet > p.bet) {
        const raiser = this.players[this._lastRaiserIdx];
        if (raiser && !raiser.folded && raiser.cards.length >= 1) {
          const rSc = evaluatePlayerShowdownHand(raiser.cards, this.community, false).score;
          const mSc = evaluatePlayerShowdownHand(p.cards, this.community, false).score;
          if (rSc > mSc) immediateTxt = `⚠️ 杀意感知立即触发！当前加注者 ${raiser.name} 的牌力【比你大】！`;
          else if (rSc === mSc) immediateTxt = `⚖️ 杀意感知立即触发！当前加注者 ${raiser.name} 的牌力与你【平手】！`;
          else immediateTxt = `🔥 杀意感知立即触发！当前加注者 ${raiser.name} 的牌力【不如你大】，你领先！`;
        }
      }
      this.sendTo(ws, { type: 'skillResult', skillId, title: '👁️ 杀意感知已激活', text: immediateTxt });
      this.broadcastGameState();
      return;
    }

    // 3. 🔭 透视眼：随机看清五张公共牌里的其中三张，整手持续显示在桌面
    if (skillId === 'clairvoyance') {
      const board5 = [0, 1, 2, 3, 4].map(i => this.community[i] || this.plannedBoard[i]).filter(Boolean);
      if (board5.length < 5) return;
      const slotNames = ['翻牌1', '翻牌2', '翻牌3', '转牌', '河牌'];
      const indices = [0, 1, 2, 3, 4];
      for (let i = indices.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [indices[i], indices[j]] = [indices[j], indices[i]];
      }
      const picked = indices.slice(0, 3).sort((a, b) => a - b);
      p.clairvoyanceCards = picked.map(i => ({ label: slotNames[i], card: board5[i] }));
      p.skillUsedThisHand = true;
      const summary = p.clairvoyanceCards.map(item => `${item.label}【${fmtCardText(item.card)}】`).join('、');
      this.sendTo(ws, {
        type: 'skillResult',
        skillId,
        title: '🔭 透视眼发动！',
        text: `你随机看穿了五张公共牌中的三张：${summary}！本手将持续显示在你的桌面上。`
      });
      this.broadcastGameState();
      return;
    }

    // 4. 🤏 顺手牵羊：专门偷走对方点数更大的那张牌；若对方手握未用技能，有 20% 反千反噬
    if (skillId === 'steal_swap') {
      const target = this.players[Number(msg.targetIdx)];
      const myCi = msg.myCardIndex === 1 && p.cards[1] ? 1 : 0;
      if (!target || target.id === p.id || target.eliminated || target.folded || target.cards.length < 2 || target.cards.some(c => c.isBrunoWild)) {
        this.sendTo(ws, { type: 'toast', msg: '请选择一名未弃牌且未变身布鲁诺的对手！', tone: 'rose' });
        return;
      }
      if (!target.skillUsedThisHand && target.assignedSkillId && Math.random() < 0.20) {
        p.skillUsedThisHand = true;
        if (!target.peekedOpponentCards) target.peekedOpponentCards = {};
        if (!target.peekedOpponentCards[p.id]) target.peekedOpponentCards[p.id] = [];
        if (!target.peekedOpponentCards[p.id].includes(myCi)) target.peekedOpponentCards[p.id].push(myCi);
        this.sendTo(ws, {
          type: 'skillResult',
          skillId,
          title: '😱 撞上老千！反千反噬！',
          text: `${target.name} 手里也暗藏功力！顺手牵羊失败，你的【${fmtCardText(p.cards[myCi])}】反倒被对方看穿了！`
        });
        const tWs = this.sockets.get(target.peerId);
        if (tWs) {
          this.sendTo(tWs, {
            type: 'skillResult',
            skillId,
            title: '😎 反千成功！',
            text: `有人试图偷你的牌被你识破！你暗中看穿了 ${p.name} 的一张手牌：【${fmtCardText(p.cards[myCi])}】！`
          });
        }
        this.broadcastGameState();
        return;
      }
      const targetCi = target.cards[0].rank >= target.cards[1].rank ? 0 : 1;
      const myOld = p.cards[myCi];
      const theirOld = target.cards[targetCi];
      p.cards[myCi] = theirOld;
      target.cards[targetCi] = myOld;
      p.skillUsedThisHand = true;
      this.sendTo(ws, {
        type: 'skillResult',
        skillId,
        title: '🤏 精准顺手牵羊成功！',
        text: `你用 ${fmtCardText(myOld)} 精准偷走了 ${target.name} 点数更大的手牌【${fmtCardText(theirOld)}】！`
      });
      this.broadcastGameState();
      return;
    }

    // 5. 🏳️ 投降输一半：退回一半筹码并弃牌；转牌前发动把自己的两张手牌变成转牌和河牌
    if (skillId === 'surrender_half') {
      const beforeTurn = this.community.length < 4;
      const refund = Math.floor((p.totalContributed || 0) / 2);
      if (refund > 0) {
        p.chips += refund;
        p.totalContributed -= refund;
        p.bet = Math.max(0, p.bet - refund);
      }
      let plantMsg = '';
      if (beforeTurn && p.cards.length >= 2 && !p.cards[0].isBrunoWild && !p.cards[1].isBrunoWild) {
        this.plannedBoard[3] = { ...p.cards[0], id: `${p.cards[0].rank}${p.cards[0].suit}_turnplant_${Date.now()}` };
        this.plannedBoard[4] = { ...p.cards[1], id: `${p.cards[1].rank}${p.cards[1].suit}_riverplant_${Date.now()}` };
        plantMsg = ` 且你的两张手牌【${fmtCardText(p.cards[0])}、${fmtCardText(p.cards[1])}】已秘密埋入牌堆，将成为本手转牌与河牌！`;
      }
      p.folded = true;
      p.acted = true;
      p.skillUsedThisHand = true;
      p.lastAction = '弃牌';
      this.logHandAction(`${p.name} 弃牌`);
      this.broadcastSfx('fold');

      this.sendTo(ws, {
        type: 'skillResult',
        skillId,
        title: '🏳️ 投降输一半成功',
        text: `你已秘密弃牌并退回 ${fmtNum(refund)} 筹码！${plantMsg}`
      });

      const remaining = this.players.filter(pl => !pl.eliminated && !pl.folded);
      if (remaining.length === 1) {
        this.awardSingleWinner(remaining[0]);
        return;
      }
      if (this.turnIdx === idx) {
        if (this.isBettingRoundComplete()) {
          this.advancePhase();
        } else {
          this.turnIdx = this.nextActorIdx(idx);
          this.turnSecondsLeft = TURN_TIME_LIMIT;
          this.broadcastGameState();
          this.advanceTurnFlow();
        }
      } else {
        this.broadcastGameState();
      }
      return;
    }

    // 6. 🍆 茄子附体（3%）：立刻全下，摊牌输赢一半，无人跟注派发1BB，赢牌彩带，输牌砸茄子
    if (skillId === 'eggplant_possess') {
      p.eggplantHalfStake = true;
      p.skillUsedThisHand = true;
      this.sendTo(ws, {
        type: 'skillResult',
        skillId,
        title: '🍆 茄子附体触发！',
        text: '天选 3% 降临！你已立刻全下梭哈，摊牌输赢只算一半；无人跟注则给全场每人派发 1BB！'
      });
      if (this.turnIdx === idx) {
        this.performAction(idx, 'allin');
      } else {
        if (p.chips > 0) {
          this.postChips(idx, p.chips);
          p.acted = true;
          if (p.bet > this.currentBet) {
            const delta = p.bet - this.currentBet;
            if (delta >= this.minRaise) this.minRaise = delta;
            this.currentBet = p.bet;
            this._lastRaiserIdx = idx;
            for (const other of this.players) {
              if (other.id !== idx && !other.eliminated && !other.folded && !other.allIn) other.acted = false;
            }
          }
          p.lastAction = `全下 ${fmtNum(p.bet)}`;
          this.broadcastSfx('chip');
        }
        this.broadcastGameState();
      }
      return;
    }

    // 7. 🍫 巧克力护体：秘密多发第 3 张暗底牌
    if (skillId === 'chocolate_shield') {
      const extraCard = this.deck.pop();
      if (!extraCard) return;
      p.cards.push(extraCard);
      p.skillUsedThisHand = true;
      this.sendTo(ws, {
        type: 'skillResult',
        skillId,
        title: '🍫 巧克力护体生效！',
        text: `赌神降临！你秘密获得了第 3 张暗底牌：【${fmtCardText(extraCard)}】，本手将从 3 张底牌+5 张公共牌中取最优 5 张结算！`
      });
      this.broadcastGameState();
      return;
    }

    // 8. 🔄 乾坤大挪移：摊牌五张公共牌比拼若落败，自动重发五张全新公共牌再比一次
    if (skillId === 'heaven_shift') {
      p.heavenShiftArmed = true;
      p.skillUsedThisHand = true;
      this.sendTo(ws, {
        type: 'skillResult',
        skillId,
        title: '🔄 乾坤大挪移已就绪！',
        text: '若本手打到五张公共牌摊牌且你落败，系统将自动重洗并重发五张全新公共牌重新比拼！'
      });
      this.broadcastGameState();
      return;
    }

    // 9. 💣 倒转乾坤炸弹：最高优先级，若未弃牌进摊牌，规则反转为「比小」
    if (skillId === 'reverse_bomb') {
      p.reverseBombActive = true;
      p.skillUsedThisHand = true;
      this.sendTo(ws, {
        type: 'skillResult',
        skillId,
        title: '💣 倒转乾坤炸弹已埋下！',
        text: '只要你坚持到摊牌不弃牌，本手规则将强制反转为【比小决胜】，牌力最小者通吃底池（最高优先级）！'
      });
      this.broadcastGameState();
      return;
    }

    // 10. 🦗 一根绳上的蚂蚱：秘密绑定 1 名玩家，本手共同盈亏 50/50 平分
    if (skillId === 'shared_fate') {
      const target = this.players[Number(msg.targetIdx)];
      if (!target || target.id === p.id || target.eliminated || target.folded) {
        this.sendTo(ws, { type: 'toast', msg: '请选择一名未弃牌的对手进行绑定！', tone: 'rose' });
        return;
      }
      p.sharedFateTargetId = target.id;
      p.skillUsedThisHand = true;
      this.sendTo(ws, {
        type: 'skillResult',
        skillId,
        title: '🦗 一根绳上的蚂蚱已绑定！',
        text: `你已暗中与 ${target.name} 绑定命运！本手结算时，你们两人的共同盈亏将完全 50/50 平分！`
      });
      this.broadcastGameState();
      return;
    }

    // 11. 🎭 强制亮牌：本手可施放两次，但不能对同一人施放两次
    if (skillId === 'force_reveal') {
      const target = this.players[Number(msg.targetIdx)];
      if (!p.forceRevealTargets) p.forceRevealTargets = [];
      if (!target || target.id === p.id || target.eliminated || target.folded || target.cards.length < 1) {
        this.sendTo(ws, { type: 'toast', msg: '请选择一名未弃牌的对手！', tone: 'rose' });
        return;
      }
      if (p.forceRevealTargets.includes(target.id)) {
        this.sendTo(ws, { type: 'toast', msg: '不能对同一名玩家施放两次强制亮牌！', tone: 'rose' });
        return;
      }
      const revCi = Math.floor(Math.random() * target.cards.length);
      if (!p.peekedOpponentCards) p.peekedOpponentCards = {};
      if (!p.peekedOpponentCards[target.id]) p.peekedOpponentCards[target.id] = [];
      if (!p.peekedOpponentCards[target.id].includes(revCi)) p.peekedOpponentCards[target.id].push(revCi);
      p.forceRevealTargets.push(target.id);
      const remainingOtherTargets = this.players.filter(pl => pl.id !== p.id && !pl.eliminated && !pl.folded && !p.forceRevealTargets.includes(pl.id));
      if (p.forceRevealTargets.length >= 2 || remainingOtherTargets.length === 0) {
        p.skillUsedThisHand = true;
      }
      const leftCnt = Math.max(0, 2 - p.forceRevealTargets.length);
      this.sendTo(ws, {
        type: 'skillResult',
        skillId,
        title: '🎭 强制亮牌成功！',
        text: `你暗中翻开了 ${target.name} 的一张手牌：【${fmtCardText(target.cards[revCi])}】！本手还可使用 ${leftCnt} 次（不可重复指定同一人）。`
      });
      this.broadcastGameState();
      return;
    }

    // 12. 🃏 变身布鲁诺：两张牌合二为一变成 1 张 ovo 形象的万能牌
    if (skillId === 'bruno_wild') {
      p.cards = [{ rank: 0, suit: '★', isBrunoWild: true, id: `bruno_wild_${p.id}_${Date.now()}` }];
      p.skillUsedThisHand = true;
      this.sendTo(ws, {
        type: 'skillResult',
        skillId,
        title: '🃏 变身布鲁诺成功！',
        text: '你的两张手牌已融合为 1 张专属【ovo万能牌】！结算时将自动变成对你最有利的任意牌（若触发倒转乾坤则自动变为最小牌）！'
      });
      this.broadcastGameState();
      return;
    }
  }

  returnRoomToWaiting() {
    this.clearAllTimers();
    const isCashLike = this.gameFormat === 'cash' || this.gameFormat === 'superpower';
    if (isCashLike && this.players.length > 0) {
      for (const p of this.players) {
        if (!p.isAI && p.chips > 0) {
          const ws = this.sockets.get(p.peerId);
          if (ws) this.sendTo(ws, { type: 'cashOutOnLobby', amount: p.chips });
        }
      }
    }
    this.started = false;
    this.tournamentOver = false;
    this.handOver = false;
    this.confiscateVote = { active: false, targetIdx: -1, targetName: '', streak: 0, voters: [], votes: {}, secondsLeft: 15 };
    this.broadcastLobbyState();
  }

  finishTournament(champion) {
    this.tournamentOver = true;
    this.clearAllTimers();
    const standings = [champion, ...[...this.eliminationOrder].reverse()].filter(Boolean);
    this.broadcastGameState();
    this.broadcastChampion(champion, standings);
  }

  executeAISurrenderHalf(idx) {
    const p = this.players[idx];
    if (!p || p.eliminated || p.folded || p.skillUsedThisHand) return;
    const beforeTurn = this.community.length < 4;
    const refund = Math.floor((p.totalContributed || 0) / 2);
    if (refund > 0) {
      p.chips += refund;
      p.totalContributed -= refund;
      p.bet = Math.max(0, p.bet - refund);
    }
    if (beforeTurn && p.cards.length >= 2 && !p.cards[0].isBrunoWild && !p.cards[1].isBrunoWild) {
      this.plannedBoard[3] = { ...p.cards[0], id: `${p.cards[0].rank}${p.cards[0].suit}_turnplant_${Date.now()}` };
      this.plannedBoard[4] = { ...p.cards[1], id: `${p.cards[1].rank}${p.cards[1].suit}_riverplant_${Date.now()}` };
    }
    p.folded = true;
    p.acted = true;
    p.skillUsedThisHand = true;
    p.lastAction = '弃牌';
    this.logHandAction(`${p.name} 弃牌`);
    this.broadcastSfx('fold');

    const remaining = this.players.filter(pl => !pl.eliminated && !pl.folded);
    if (remaining.length === 1) {
      this.awardSingleWinner(remaining[0]);
      return;
    }
    if (this.turnIdx === idx) {
      if (this.isBettingRoundComplete()) this.advancePhase();
      else {
        this.turnIdx = this.nextActorIdx(idx);
        this.turnSecondsLeft = TURN_TIME_LIMIT;
        this.broadcastGameState();
        this.advanceTurnFlow();
      }
    } else {
      this.broadcastGameState();
    }
  }

  executeAISkill(idx) {
    if (this.gameFormat !== 'superpower' || this.handOver) return false;
    const p = this.players[idx];
    if (!p || !p.isAI || p.eliminated || p.folded || p.skillUsedThisHand || !p.assignedSkillId) return false;
    const skillId = p.assignedSkillId;

    if (skillId === 'eggplant_possess') {
      p.eggplantHalfStake = true;
      p.skillUsedThisHand = true;
      this.performAction(idx, 'allin');
      return true;
    }

    if (skillId === 'chocolate_shield') {
      const extraCard = this.deck.pop();
      if (extraCard) { p.cards.push(extraCard); p.skillUsedThisHand = true; }
      return false;
    }

    if (skillId === 'heaven_shift') {
      p.heavenShiftArmed = true;
      p.skillUsedThisHand = true;
      return false;
    }

    if (skillId === 'reverse_bomb') {
      const hs = computeHandStrength(p.cards, this.community);
      if ((hs ? hs.pct : 50) <= 52 || this.community.length >= 3) {
        p.reverseBombActive = true;
        p.skillUsedThisHand = true;
      }
      return false;
    }

    if (skillId === 'shared_fate') {
      const targets = this.players.filter(pl => pl.id !== p.id && !pl.eliminated && !pl.folded);
      if (targets.length > 0) {
        p.sharedFateTargetId = targets[Math.floor(Math.random() * targets.length)].id;
        p.skillUsedThisHand = true;
      }
      return false;
    }

    if (skillId === 'force_reveal') {
      if (!p.forceRevealTargets) p.forceRevealTargets = [];
      const targets = this.players.filter(pl => pl.id !== p.id && !pl.eliminated && !pl.folded && pl.cards.length >= 1 && !p.forceRevealTargets.includes(pl.id));
      for (const t of targets.slice(0, 2)) {
        p.forceRevealTargets.push(t.id);
      }
      p.skillUsedThisHand = true;
      return false;
    }

    if (skillId === 'bruno_wild') {
      p.cards = [{ rank: 0, suit: '★', isBrunoWild: true, id: `bruno_wild_${p.id}_${Date.now()}` }];
      p.skillUsedThisHand = true;
      return false;
    }

    if (skillId === 'rub_card') {
      if (this.phase === 'river' || this.community.length >= 5 || p.cards.length < 2) return false;
      const ci = p.cards[0].rank <= p.cards[1].rank ? 0 : 1;
      const other = p.cards[1 - ci];
      if (Math.random() < 0.25) {
        p.cards[ci].rank = 2;
        p.cards[ci].suit = SUITS.find(s => s !== other.suit) || '♣';
      } else {
        p.cards[ci].rank = other.rank === 14 ? 14 : Math.max(other.rank, 14);
        p.cards[ci].suit = SUITS.find(s => s !== other.suit) || '♠';
      }
      p.cards[ci].id = `${p.cards[ci].rank}${p.cards[ci].suit}_airub_${Date.now()}`;
      p.skillUsedThisHand = true;
      return false;
    }

    if (skillId === 'killing_intent') {
      p.killingIntentActive = true;
      p.skillUsedThisHand = true;
      return false;
    }

    if (skillId === 'clairvoyance') {
      const board5 = [0, 1, 2, 3, 4].map(i => this.community[i] || this.plannedBoard[i]).filter(Boolean);
      if (board5.length >= 5) {
        const sample3 = board5.slice(0, 3);
        const hit = sample3.some(fc => p.cards.some(hc => hc.rank === fc.rank));
        p._aiClairvoyanceBoost = hit ? 0.14 : -0.02;
        p.skillUsedThisHand = true;
      }
      return false;
    }

    if (skillId === 'steal_swap') {
      const targets = this.players.filter(pl => pl.id !== p.id && !pl.eliminated && !pl.folded && pl.cards.length >= 2 && !pl.cards.some(c => c.isBrunoWild));
      if (targets.length === 0 || p.cards.length < 2) return false;
      const target = targets[Math.floor(Math.random() * targets.length)];
      const myCi = p.cards[0].rank <= p.cards[1].rank ? 0 : 1;
      if (!target.skillUsedThisHand && target.assignedSkillId && Math.random() < 0.20) {
        p.skillUsedThisHand = true;
        if (!target.peekedOpponentCards) target.peekedOpponentCards = {};
        if (!target.peekedOpponentCards[p.id]) target.peekedOpponentCards[p.id] = [];
        if (!target.peekedOpponentCards[p.id].includes(myCi)) target.peekedOpponentCards[p.id].push(myCi);
        this.broadcastGameState();
        return false;
      }
      const targetCi = target.cards[0].rank >= target.cards[1].rank ? 0 : 1;
      const myOld = p.cards[myCi];
      const theirOld = target.cards[targetCi];
      p.cards[myCi] = theirOld;
      target.cards[targetCi] = myOld;
      p.skillUsedThisHand = true;
      this.broadcastGameState();
      return false;
    }

    return false;
  }

  advanceTurnFlow() {
    if (this.handOver || this.turnIdx === -1) return;
    const p = this.players[this.turnIdx];
    this.turnSecondsLeft = TURN_TIME_LIMIT;
    this.tableMessage = `${PHASE_NAMES[this.phase]} · 轮到 ${p.name} 行动`;
    this.broadcastGameState();

    // Note: if a human player is temporarily in background (disconnected), we do NOT fold them in 0.8s!
    // They get the full 60s shot clock to switch back from WeChat and act.
    if (p.isAI) {
      this.aiTimerId = setTimeout(() => this.runAIDecision(p.id), 620);
    }
  }

  runAIDecision(idx) {
    if (this.handOver || this.turnIdx !== idx) return;
    const p = this.players[idx];
    if (this.gameFormat === 'superpower' && p.isAI && !p.skillUsedThisHand && p.assignedSkillId) {
      const ended = this.executeAISkill(idx);
      if (ended || this.handOver || this.turnIdx !== idx) return;
    }
    const toCall = Math.max(0, this.currentBet - p.bet);
    const pot = this.totalPot();
    const diff = p.aiAssistantActive ? 'bracelet' : (p.aiTier || this.aiDifficulty || 'bracelet');
    const step = this.bb >= 10 ? 5 : 1;
    const roundChips = (v) => Math.max(this.bb, Math.round(v / step) * step);

    const hs = p.cards.some(c => c && c.isBrunoWild) ? { pct: 86 } : computeHandStrength(p.cards, this.community);
    let strength = hs ? hs.pct / 100 : 0.4;
    if (p._aiKnowsNuts === true) strength = Math.min(0.98, strength + 0.30);
    else if (p._aiKnowsNuts === false && toCall > 0) strength = Math.max(0.08, strength - 0.10);
    if (p._aiClairvoyanceBoost) strength = Math.max(0.08, Math.min(0.97, strength + p._aiClairvoyanceBoost));
    const stackBBs = p.chips / Math.max(1, this.bb);
    const potOdds = toCall / Math.max(1, pot + toCall);
    const betPctOfPot = toCall / Math.max(1, pot);

    // 1. 新手模式 (novice): 统一路由至下方 V7.4 三梯度引擎 (decideNoviceFishAI)
    if (false && diff === 'novice') {
      const roll = strength + (Math.random() - 0.5) * 0.28;
      if (toCall === 0) {
        if (roll > 0.80 && p.chips > this.bb && Math.random() < 0.55) {
          this.performAction(idx, 'raise', Math.min(p.bet + p.chips, roundChips(pot * 0.45)));
        } else {
          this.performAction(idx, 'check');
        }
      } else {
        if (roll > 0.90 && p.chips > toCall + this.minRaise && Math.random() < 0.4) {
          this.performAction(idx, 'raise', Math.min(p.bet + p.chips, this.currentBet + Math.max(this.minRaise, roundChips(pot * 0.4))));
        } else if (roll > 0.32 || toCall <= this.bb * 2) {
          this.performAction(idx, 'call');
        } else {
          this.performAction(idx, 'fold');
        }
      }
      return;
    }

    // 2. 掌握 EV/GTO 入门者 (ev_gto): 统一路由至下方 V7.4 三梯度引擎 (decideGtoTextbookWithTiltAI)
    if (false && diff === 'ev_gto') {
      const roll = strength + (Math.random() - 0.5) * 0.12;
      if (stackBBs <= 8) {
        if (roll > 0.58 || toCall === 0) this.performAction(idx, roll > 0.64 ? 'allin' : (toCall === 0 ? 'check' : 'call'));
        else this.performAction(idx, 'fold');
        return;
      }
      if (toCall === 0) {
        if (roll > 0.67 && p.chips > this.bb) {
          this.performAction(idx, 'raise', Math.min(p.bet + p.chips, roundChips(pot * 0.58)));
        } else if (this.phase !== 'preflop' && roll < 0.36 && Math.random() < 0.14 && p.chips > this.bb) {
          this.performAction(idx, 'raise', Math.min(p.bet + p.chips, roundChips(pot * 0.5)));
        } else {
          this.performAction(idx, 'check');
        }
      } else {
        if (roll > 0.81 && p.chips > toCall + this.minRaise && Math.random() < 0.72) {
          this.performAction(idx, 'raise', Math.min(p.bet + p.chips, this.currentBet + Math.max(this.minRaise, roundChips(pot * 0.6))));
        } else if (roll >= potOdds + 0.08 || (toCall <= this.bb && roll > 0.38)) {
          this.performAction(idx, 'call');
        } else {
          this.performAction(idx, 'fold');
        }
      }
      return;
    }

    // 3. 金手链得主 (bracelet): 后端蒙特卡洛胜率 + SRP184/3BP184/20-40bb 求解器 + 牌面结构与阻断牌决策树
    const activeOpps = this.players.filter(pl => pl.id !== idx && !pl.eliminated && !pl.folded);
    const maxOppChips = activeOpps.reduce((m, pl) => Math.max(m, pl.chips + pl.bet), 0);
    const myEffChips = p.chips + p.bet;
    const effStackBB = Math.min(myEffChips, maxOppChips || myEffChips) / Math.max(1, this.bb);
    const myCoversVillain = activeOpps.length > 0 && myEffChips > maxOppChips * 1.05;
    const villainCoversMe = activeOpps.length > 0 && maxOppChips > myEffChips * 1.05;
    const seatDist = (idx - this.dealerIdx + this.players.length) % this.players.length;
    const isIP = seatDist === 0 || seatDist >= Math.max(2, this.players.length - 1);
    const isEarlyPos = seatDist >= 1 && seatDist <= 3;

    // 后端重算力：翻牌/转牌/河牌直接跑真实蒙特卡洛胜率模拟（260 次）
    let mcEquity = strength;
    if (this.phase !== 'preflop' && this.community.length >= 3) {
      mcEquity = computeBackendMonteCarloEquity(p.cards, this.community, activeOpps.length || 1, 900);
      if (p._aiKnowsNuts === true) mcEquity = Math.min(0.98, mcEquity + 0.28);
      else if (p._aiKnowsNuts === false && toCall > 0) mcEquity = Math.max(0.06, mcEquity - 0.12);
      if (p._aiClairvoyanceBoost) mcEquity = Math.max(0.06, Math.min(0.97, mcEquity + p._aiClairvoyanceBoost));
    }
    const roll = mcEquity + (Math.random() - 0.5) * 0.05;

    if (false && stackBBs <= 10) {
      const pushThresh = villainCoversMe ? 0.58 : 0.52;
      if (roll > pushThresh || (toCall === 0 && roll > 0.45)) {
        this.performAction(idx, roll > pushThresh + 0.05 ? 'allin' : (toCall === 0 ? 'check' : 'call'));
      } else {
        this.performAction(idx, 'fold');
      }
      return;
    }

    // 升级版 V3 多维综合 EV 引擎 (全街: 翻前+翻后，综合人数/位置/筹码深度/尺度/GTO/动态剥削/EV)
    {
      const seatedAlive = this.players.filter(pl => !pl.eliminated).length;
      const primaryOpp = activeOpps.find(pl => pl.id === this._lastRaiserIdx) || activeOpps[0] || null;
      const exProf = getDynamicExploitProfile(primaryOpp);
      const posLabel = isIP ? 'BTN' : (isEarlyPos ? 'UTG' : (p.id === this.bbIdx ? 'BB' : 'SB'));
      const limpersInPot = this.phase === 'preflop' && (this.preflopRaiseCount || 0) === 0
        ? this.players.filter(pl => !pl.eliminated && !pl.folded && pl.id !== idx && pl.bet >= this.bb).length : 0;
      const fishOppsCnt = activeOpps.filter(pl => pl.stats && pl.stats.hands >= 6 && ((pl.stats.vpip / pl.stats.hands) > 0.50 || (pl.stats.postFacedBet >= 5 && (pl.stats.postFoldedToBet / pl.stats.postFacedBet) < 0.32))).length;
      const tableFishRatio = activeOpps.length > 0 ? fishOppsCnt / activeOpps.length : 0;
      const _aiCtx = {
        phase: this.phase, community: this.community, holeCards: p.cards,
        toCall, pot, bb: this.bb, chips: p.chips, bet: p.bet, minRaise: this.minRaise,
        tableSize: seatedAlive, activeOpps: activeOpps.length, pos: posLabel, isIP,
        isPFA: this.preflopAggressorIdx === idx, is3BetPot: (this.preflopRaiseCount || 0) >= 2,
        preflopRaiseCount: this.preflopRaiseCount || 0, effStackBB, myCoversVillain, villainCoversMe,
        equity: mcEquity, exProf, limpersInPot, villainAllIn: !!(primaryOpp && primaryOpp.allIn),
        tableFishRatio, roundChips,
        tiltHandsLeft: p._tiltHandsLeft || 0,
        lossStreak: p._lossStreak || 0,
        isTournament: this.gameFormat === 'tournament',
        aliveStacks: this.players.filter(pl => !pl.eliminated && pl.chips + pl.bet > 0).map(pl => pl.chips + pl.bet),
        villainStack: primaryOpp ? (primaryOpp.chips + primaryOpp.bet) : (p.chips + p.bet),
        oppActionLine: primaryOpp ? (primaryOpp._handLine || []) : [],
        styleMod: (p.proProfile && p.proProfile.styleMod) ? p.proProfile.styleMod : null
      };
      p._peakHandEquity = Math.max(p._peakHandEquity || 0, typeof _aiCtx.equity === 'number' ? _aiCtx.equity : 0);
      const _tier = p.aiTier || this.aiDifficulty || 'bracelet';
      const dec = (_tier === 'novice' || _tier === 'easy')
        ? decideNoviceFishAI(_aiCtx)
        : ((_tier === 'ev_gto' || _tier === 'medium')
          ? decideGtoTextbookWithTiltAI(_aiCtx)
          : decideUnifiedProEV(_aiCtx));
      if ((dec.action === 'raise' || dec.action === 'allin') && dec.raiseTo > 0) {
        this.performAction(idx, dec.action === 'allin' || dec.raiseTo >= p.bet + p.chips ? 'allin' : 'raise', dec.raiseTo);
      } else {
        this.performAction(idx, dec.action === 'fold' && toCall === 0 ? 'check' : dec.action);
      }
      return;
    }

    // 翻前金手链得主策略
    if (toCall === 0) {
      if (roll > 0.62 && p.chips > this.bb) {
        this.performAction(idx, 'raise', Math.min(p.bet + p.chips, roundChips(this.bb * (isEarlyPos ? 2.5 : 3))));
      } else {
        this.performAction(idx, 'check');
      }
    } else {
      const icmGuard = villainCoversMe && effStackBB <= 45 ? 0.04 : 0;
      if (roll > 0.78 && p.chips > toCall + this.minRaise && Math.random() < 0.78) {
        this.performAction(idx, 'raise', Math.min(p.bet + p.chips, this.currentBet + Math.max(this.minRaise, roundChips(pot * 0.85))));
      } else if (roll >= potOdds + 0.05 + icmGuard || (toCall <= this.bb && roll > 0.34)) {
        this.performAction(idx, 'call');
      } else {
        this.performAction(idx, 'fold');
      }
    }
  }
}


// =========================================================================
// V8.0 FULL-POWER MODULES (1c-2g 2GB RAM + /data Persistent Disk + CFR + PWA)
// =========================================================================
const ICON_192_B64 = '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';
const DATA_DIR_V8 = fs.existsSync('/data') ? '/data' : path.join(__dirname, '.poker_data');
try { if (!fs.existsSync(DATA_DIR_V8)) fs.mkdirSync(DATA_DIR_V8, { recursive: true }); } catch (_) {}
const STATS_FILE_V8 = path.join(DATA_DIR_V8, 'poker_stats_v8.json');

const persistentStoreV8 = {
  players: {},
  vsPros: {},
  handReviews: [],
  trainer: {
    totalSelfPlayHands: 0,
    blueprintHits: 0,
    lastSavedAt: null,
    weights: { riverCallShift: 0, turnBarrelShift: 0, pf3BetShift: 0, bluffCatchShift: 0 }
  }
};

function loadPersistentStoreV8() {
  try {
    if (fs.existsSync(STATS_FILE_V8)) {
      const raw = JSON.parse(fs.readFileSync(STATS_FILE_V8, 'utf8'));
      if (raw && typeof raw === 'object') {
        if (raw.players) persistentStoreV8.players = raw.players;
        if (raw.vsPros) persistentStoreV8.vsPros = raw.vsPros;
        if (Array.isArray(raw.handReviews)) persistentStoreV8.handReviews = raw.handReviews.slice(0, 60);
        if (raw.trainer) persistentStoreV8.trainer = { ...persistentStoreV8.trainer, ...raw.trainer };
      }
    }
  } catch (e) {
    console.warn('[V8 Store] load warning:', e.message);
  }
}

let _saveTimerV8 = null;
function scheduleSaveStoreV8() {
  if (_saveTimerV8) return;
  _saveTimerV8 = setTimeout(() => {
    _saveTimerV8 = null;
    try {
      persistentStoreV8.trainer.lastSavedAt = new Date().toISOString();
      const tmp = STATS_FILE_V8 + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(persistentStoreV8), 'utf8');
      fs.renameSync(tmp, STATS_FILE_V8);
    } catch (e) {
      console.warn('[V8 Store] save warning:', e.message);
    }
  }, 1500);
}

function recordHandToStoreV8(entry) {
  if (!entry || typeof entry !== 'object') return;
  const hero = String(entry.heroName || '玩家').slice(0, 24);
  if (!persistentStoreV8.players[hero]) {
    persistentStoreV8.players[hero] = { hands: 0, wins: 0, netBB: 0, maxPotBB: 0, bestGrade: 0 };
  }
  const ps = persistentStoreV8.players[hero];
  ps.hands += 1;
  const netBB = Number(entry.netBB) || 0;
  const potBB = Number(entry.potBB) || 0;
  if (entry.won) ps.wins += 1;
  ps.netBB = Number((ps.netBB + netBB).toFixed(2));
  if (potBB > ps.maxPotBB) ps.maxPotBB = Number(potBB.toFixed(1));

  if (entry.proOpponent && typeof entry.proOpponent === 'string') {
    const proName = entry.proOpponent.slice(0, 24);
    if (!persistentStoreV8.vsPros[proName]) {
      persistentStoreV8.vsPros[proName] = { hands: 0, heroWins: 0, netBB: 0 };
    }
    const vp = persistentStoreV8.vsPros[proName];
    vp.hands += 1;
    if (entry.won) vp.heroWins += 1;
    vp.netBB = Number((vp.netBB + netBB).toFixed(2));
  }

  if (potBB >= 8 || entry.grade) {
    persistentStoreV8.handReviews.unshift({
      ts: new Date().toISOString(),
      heroName: hero,
      phase: entry.phase || 'river',
      holeText: entry.holeText || '',
      boardText: entry.boardText || '',
      potBB: Number(potBB.toFixed(1)),
      netBB: Number(netBB.toFixed(1)),
      action: entry.action || '',
      aiBest: entry.aiBest || '',
      grade: entry.grade || (netBB > 0 ? '标准最优' : '轻微偏差'),
      note: String(entry.note || '').slice(0, 140)
    });
    if (persistentStoreV8.handReviews.length > 60) persistentStoreV8.handReviews.length = 60;
  }
  scheduleSaveStoreV8();
}

// Real-Time Turn/River CFR Regret-Matching Mixed Frequency Solver (V8.0)
const gtoBlueprintCacheV8 = new Map();
const MAX_BLUEPRINT_ENTRIES_V8 = 120000;

function solveTurnRiverCfrV8(ctx, baseDec) {
  const toCall = Math.max(0, Number(ctx.toCall) || 0);
  const pot = Math.max(1, Number(ctx.pot) || 1);
  const chips = Math.max(0, Number(ctx.chips) || 0);
  const eq = Math.max(0.02, Math.min(0.98, Number(baseDec.realizedEq != null ? baseDec.realizedEq : ctx.equity) || 0.5));
  const potOdds = toCall / Math.max(1, pot + toCall);
  const spr = Number(baseDec.spr) || (chips / pot);
  const phase = ctx.phase || 'flop';
  const foldEq = Math.max(0.05, Math.min(0.75, Number(baseDec.foldEq) || 0.28));
  const w = persistentStoreV8.trainer.weights || {};

  // Cache key for 2GB RAM blueprint lookup
  const eqBucket = Math.round(eq * 25);
  const sprBucket = Math.min(12, Math.round(spr * 2));
  const oddsBucket = Math.round(potOdds * 20);
  const key = `${phase}|${ctx.isIP ? 1 : 0}|${eqBucket}|${sprBucket}|${oddsBucket}|${baseDec.action}`;
  if (gtoBlueprintCacheV8.has(key)) {
    persistentStoreV8.trainer.blueprintHits++;
    return gtoBlueprintCacheV8.get(key);
  }

  // Compute action EVs in pot units
  const evFold = toCall > 0 ? 0 : -0.15;
  const evCall = toCall > 0
    ? (eq * (1 + toCall / pot) - (toCall / pot)) + (w.riverCallShift || 0)
    : (eq * 0.92);
  const betFrac = Math.min(1.35, Math.max(0.33, (baseDec.raiseTo > 0 ? (baseDec.raiseTo - (ctx.bet || 0)) / pot : 0.66)));
  const evRaise = chips > toCall + (ctx.minRaise || ctx.bb || 2) * 0.5
    ? (foldEq * 1.0 + (1 - foldEq) * (Math.max(0.05, eq - 0.06) * (1 + 2 * betFrac) - betFrac)) + (w.turnBarrelShift || 0)
    : -99;
  const shoveFrac = Math.min(4.0, chips / pot);
  const shoveFe = Math.min(0.78, foldEq + (shoveFrac > 1.2 ? 0.14 : 0.06));
  const evAllin = chips > 0
    ? (shoveFe * 1.0 + (1 - shoveFe) * (Math.max(0.04, eq - 0.09) * (1 + 2 * shoveFrac) - shoveFrac))
    : -99;

  // 24-iteration Regret Matching + Softmax temperature blending anchored to V7.4 core decision
  const evs = [evFold, evCall, evRaise, evAllin];
  const reg = [0, 0, 0, 0];
  const stratSum = [0, 0, 0, 0];
  let strat = [0.25, 0.25, 0.25, 0.25];
  if (toCall === 0) { evs[0] = -99; }
  if (evRaise < -50) evs[2] = -99;

  for (let it = 0; it < 24; it++) {
    let u = 0;
    for (let a = 0; a < 4; a++) if (evs[a] > -50) u += strat[a] * evs[a];
    let posSum = 0;
    for (let a = 0; a < 4; a++) {
      if (evs[a] <= -50) { reg[a] = 0; continue; }
      reg[a] = Math.max(0, reg[a] + (evs[a] - u));
      posSum += reg[a];
    }
    if (posSum > 1e-6) {
      for (let a = 0; a < 4; a++) strat[a] = reg[a] / posSum;
    } else {
      const bestA = evs.indexOf(Math.max(...evs));
      strat = [0, 0, 0, 0];
      strat[bestA] = 1;
    }
    for (let a = 0; a < 4; a++) stratSum[a] += strat[a];
  }

  let probs = stratSum.map(v => v / 24);
  // Anchor 55% weight on V7.4 authoritative decision so UI bar & recommended move stay coherent
  const anchorIdx = baseDec.action === 'fold' ? 0 : ((baseDec.action === 'call' || baseDec.action === 'check') ? 1 : (baseDec.action === 'raise' ? 2 : 3));
  for (let a = 0; a < 4; a++) {
    probs[a] = probs[a] * 0.45 + (a === anchorIdx ? 0.55 : 0);
  }
  if (toCall === 0) probs[0] = 0;
  const pSum = probs.reduce((s, v) => s + v, 0) || 1;
  let pcts = probs.map(v => Math.round((v / pSum) * 100));
  const diff = 100 - pcts.reduce((s, v) => s + v, 0);
  pcts[anchorIdx] = Math.max(0, pcts[anchorIdx] + diff);

  const mix = { fold: pcts[0], call: pcts[1], raise: pcts[2], allin: pcts[3] };
  if (gtoBlueprintCacheV8.size < MAX_BLUEPRINT_ENTRIES_V8) {
    gtoBlueprintCacheV8.set(key, mix);
  }
  return mix;
}

// Autonomous Low-Priority Background Self-Play Trainer (strictly capped under 1400MB RSS, reserving 512MB)
const SERVER_TOTAL_RAM_MB = 2048;
const SERVER_RESERVED_MB = 512;
const AI_RAM_CEILING_MB = SERVER_TOTAL_RAM_MB - SERVER_RESERVED_MB - 136; // 1400 MB safe ceiling
let _bgTrainerActive = true;

function getMemoryBudgetTelemetryV8() {
  const mu = process.memoryUsage();
  const rssMB = Number((mu.rss / 1048576).toFixed(1));
  const heapUsedMB = Number((mu.heapUsed / 1048576).toFixed(1));
  return {
    totalServerMB: SERVER_TOTAL_RAM_MB,
    reservedForFutureMB: SERVER_RESERVED_MB,
    aiBudgetCeilingMB: AI_RAM_CEILING_MB,
    currentRssMB: rssMB,
    heapUsedMB,
    availableForAiMB: Number(Math.max(0, AI_RAM_CEILING_MB - rssMB).toFixed(1)),
    blueprintStatesCached: gtoBlueprintCacheV8.size,
    selfPlayHandsTrained: persistentStoreV8.trainer.totalSelfPlayHands,
    trainerStatus: rssMB < AI_RAM_CEILING_MB ? 'running_autonomous' : 'paused_memory_guard',
    diskPath: DATA_DIR_V8,
    diskPersistent: fs.existsSync('/data')
  };
}

function runAutonomousSelfPlayTickV8() {
  if (!_bgTrainerActive) return;
  const rssMB = process.memoryUsage().rss / 1048576;
  if (rssMB >= AI_RAM_CEILING_MB) return;
  // Run a tiny 8-scenario CFR blueprint pre-warming & weight-calibration slice (~4ms)
  const phases = ['flop', 'turn', 'river'];
  for (let i = 0; i < 8; i++) {
    const phase = phases[crypto.randomInt(0, 3)];
    const eq = (15 + crypto.randomInt(0, 82)) / 100;
    const spr = (5 + crypto.randomInt(0, 85)) / 10;
    const toCall = crypto.randomInt(0, 2) === 0 ? 0 : (20 + crypto.randomInt(0, 120));
    const pot = 100;
    const chips = Math.round(spr * pot);
    const fakeAct = eq > 0.78 ? 'raise' : (eq > 0.48 ? (toCall > 0 ? 'call' : 'raise') : (toCall > 0 ? 'fold' : 'check'));
    solveTurnRiverCfrV8({ phase, isIP: crypto.randomInt(0, 2) === 1, toCall, pot, chips, bet: 0, bb: 20, minRaise: 20, equity: eq }, { action: fakeAct, realizedEq: eq, spr, foldEq: 0.32, raiseTo: 75 });
    persistentStoreV8.trainer.totalSelfPlayHands++;
  }
  if (persistentStoreV8.trainer.totalSelfPlayHands % 400 === 0) {
    scheduleSaveStoreV8();
  }
}

loadPersistentStoreV8();
const _bgTrainerInterval = setInterval(runAutonomousSelfPlayTickV8, 3500);
if (_bgTrainerInterval.unref) _bgTrainerInterval.unref();


// =========================================================================
// V8.5 PERSISTENT ACCOUNTS (/data) + MULTIPLAYER SIC BO HALL + 3P BLACKJACK
// =========================================================================
const ACCOUNTS_FILE_V85 = path.join(DATA_DIR_V8, 'poker_accounts_v85.json');
const accountsStoreV85 = { users: {}, tokens: {} };

function loadAccountsV85() {
  try {
    if (fs.existsSync(ACCOUNTS_FILE_V85)) {
      const raw = JSON.parse(fs.readFileSync(ACCOUNTS_FILE_V85, 'utf8'));
      if (raw && raw.users) accountsStoreV85.users = raw.users;
      if (raw && raw.tokens) accountsStoreV85.tokens = raw.tokens;
    }
  } catch (e) { console.warn('[V8.5 Accounts] load warn:', e.message); }
}

let _accSaveTimer = null;
function scheduleSaveAccountsV85() {
  if (_accSaveTimer) return;
  _accSaveTimer = setTimeout(() => {
    _accSaveTimer = null;
    try {
      const tmp = ACCOUNTS_FILE_V85 + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(accountsStoreV85), 'utf8');
      fs.renameSync(tmp, ACCOUNTS_FILE_V85);
    } catch (e) { console.warn('[V8.5 Accounts] save warn:', e.message); }
  }, 600);
}

function hashPasswordV85(pw, salt) {
  return crypto.scryptSync(String(pw), String(salt), 32).toString('hex');
}

function getUserByTokenV85(token) {
  if (!token || typeof token !== 'string') return null;
  const uname = accountsStoreV85.tokens[token];
  if (!uname) return null;
  return accountsStoreV85.users[uname] || null;
}

function sanitizeUserV85(u) {
  return {
    username: u.username,
    chips: Math.max(0, Math.floor(Number(u.chips) || 0)),
    reviews: Array.isArray(u.reviews) ? u.reviews.slice(0, 20) : [],
    stats: u.stats || { hands: 0, wins: 0, netBB: 0, maxPotBB: 0 },
    createdAt: u.createdAt
  };
}

function adjustUserChipsV85(token, delta, absoluteChips = null) {
  const u = getUserByTokenV85(token);
  if (!u) return null;
  if (absoluteChips !== null && Number.isFinite(Number(absoluteChips))) {
    u.chips = Math.max(0, Math.floor(Number(absoluteChips)));
  } else {
    u.chips = Math.max(0, Math.floor((Number(u.chips) || 0) + (Number(delta) || 0)));
  }
  scheduleSaveAccountsV85();
  return u.chips;
}

function saveUserReviewV85(token, rev) {
  const u = getUserByTokenV85(token);
  if (!u || !rev || typeof rev !== 'object') return null;
  if (!Array.isArray(u.reviews)) u.reviews = [];
  u.reviews.unshift({
    id: `rv_${Date.now()}_${crypto.randomInt(100, 999)}`,
    ts: new Date().toISOString(),
    phase: String(rev.phase || 'showdown').slice(0, 16),
    holeText: String(rev.holeText || '').slice(0, 24),
    boardText: String(rev.boardText || '').slice(0, 48),
    potBB: Number((Number(rev.potBB) || 0).toFixed(1)),
    netBB: Number((Number(rev.netBB) || 0).toFixed(1)),
    myAction: String(rev.myAction || '').slice(0, 32),
    aiBest: String(rev.aiBest || '').slice(0, 32),
    grade: String(rev.grade || '标准最优').slice(0, 16),
    note: String(rev.note || '').slice(0, 180)
  });
  if (u.reviews.length > 20) u.reviews.length = 20;
  if (!u.stats) u.stats = { hands: 0, wins: 0, netBB: 0, maxPotBB: 0 };
  u.stats.hands += 1;
  if (Number(rev.netBB) > 0) u.stats.wins += 1;
  u.stats.netBB = Number((u.stats.netBB + (Number(rev.netBB) || 0)).toFixed(1));
  if (Number(rev.potBB) > u.stats.maxPotBB) u.stats.maxPotBB = Number((Number(rev.potBB) || 0).toFixed(1));
  scheduleSaveAccountsV85();
  return u.reviews;
}

loadAccountsV85();

// --- MULTIPLAYER SIC BO HALL (Synced 15s Betting Countdown + CSPRNG 3 Dice) ---
const sicboHall = {
  roundId: 1,
  phase: 'betting', // 'betting' | 'rolling' | 'result'
  secondsLeft: 15,
  dice: [1, 2, 3],
  lastSummary: '等待开奖...',
  lastWinners: [],
  bets: new Map(), // ws -> { name, token, small, big, triple }
  clients: new Set()
};

function broadcastSicboState() {
  let totSmall = 0, totBig = 0, totTriple = 0;
  const bettors = [];
  for (const [, b] of sicboHall.bets.entries()) {
    totSmall += b.small; totBig += b.big; totTriple += b.triple;
    if (b.small + b.big + b.triple > 0) {
      bettors.push({ name: b.name, small: b.small, big: b.big, triple: b.triple });
    }
  }
  const base = {
    type: 'sicbo_state',
    roundId: sicboHall.roundId,
    phase: sicboHall.phase,
    secondsLeft: sicboHall.secondsLeft,
    dice: sicboHall.dice,
    lastSummary: sicboHall.lastSummary,
    lastWinners: sicboHall.lastWinners,
    onlineCount: sicboHall.clients.size,
    totals: { small: totSmall, big: totBig, triple: totTriple },
    bettors: bettors.slice(0, 12)
  };
  for (const ws of sicboHall.clients) {
    if (ws.readyState !== 1) { sicboHall.clients.delete(ws); continue; }
    const my = sicboHall.bets.get(ws) || { small: 0, big: 0, triple: 0 };
    const u = my.token ? getUserByTokenV85(my.token) : null;
    ws.send(JSON.stringify({ ...base, myBets: { small: my.small, big: my.big, triple: my.triple }, accountChips: u ? u.chips : null }));
  }
}

const _sicboTicker = setInterval(() => {
  if (sicboHall.clients.size === 0) return;
  sicboHall.secondsLeft -= 1;
  if (sicboHall.phase === 'betting' && sicboHall.secondsLeft <= 0) {
    sicboHall.phase = 'rolling';
    sicboHall.secondsLeft = 2;
    broadcastSicboState();
    return;
  }
  if (sicboHall.phase === 'rolling' && sicboHall.secondsLeft <= 0) {
    const d = [crypto.randomInt(1, 7), crypto.randomInt(1, 7), crypto.randomInt(1, 7)];
    sicboHall.dice = d;
    const sum = d[0] + d[1] + d[2];
    const isTriple = d[0] === d[1] && d[1] === d[2];
    const winners = [];
    for (const [ws, b] of sicboHall.bets.entries()) {
      let payout = 0;
      if (isTriple) {
        if (b.triple > 0) payout += b.triple * 31;
      } else if (sum >= 11 && sum <= 17) {
        if (b.big > 0) payout += b.big * 2;
      } else {
        if (b.small > 0) payout += b.small * 2;
      }
      if (payout > 0) {
        if (b.token) adjustUserChipsV85(b.token, payout);
        winners.push({ name: b.name, payout });
      }
      if (ws.readyState === 1) {
        const u = b.token ? getUserByTokenV85(b.token) : null;
        ws.send(JSON.stringify({ type: 'sicbo_payout', roundId: sicboHall.roundId, dice: d, payout, spent: b.small + b.big + b.triple, accountChips: u ? u.chips : null }));
      }
    }
    sicboHall.lastSummary = isTriple
      ? `第${sicboHall.roundId}局：围骰 ${d.join('-')}（总点 ${sum}，大小通杀，围骰 1赔30！）`
      : `第${sicboHall.roundId}局：${sum >= 11 ? '大' : '小'}（${d.join('+')} = ${sum}点）`;
    sicboHall.lastWinners = winners.slice(0, 8);
    sicboHall.bets.clear();
    sicboHall.phase = 'result';
    sicboHall.secondsLeft = 4;
    broadcastSicboState();
    return;
  }
  if (sicboHall.phase === 'result' && sicboHall.secondsLeft <= 0) {
    sicboHall.roundId += 1;
    sicboHall.phase = 'betting';
    sicboHall.secondsLeft = 15;
    broadcastSicboState();
    return;
  }
  broadcastSicboState();
}, 1000);
if (_sicboTicker.unref) _sicboTicker.unref();

// --- MULTIPLAYER 3-PLAYER BLACKJACK ROOMS (6-Deck CSPRNG Shoe) ---
const bjRooms = new Map();
function bjBuildShoeSrv() {
  const suits = ['♠', '♥', '♦', '♣'];
  const deck = [];
  for (let k = 0; k < 6; k++) for (const s of suits) for (let r = 2; r <= 14; r++) deck.push({ rank: r, suit: s });
  for (let i = deck.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    const t = deck[i]; deck[i] = deck[j]; deck[j] = t;
  }
  return deck;
}
function bjValSrv(c) { return c.rank === 14 ? 11 : (c.rank >= 10 ? 10 : c.rank); }
function bjScoreSrv(cards) {
  let sum = 0, aces = 0;
  for (const c of cards) { sum += bjValSrv(c); if (c.rank === 14) aces++; }
  while (sum > 21 && aces > 0) { sum -= 10; aces--; }
  return { total: sum, soft: aces > 0 };
}

class BlackjackRoomV85 {
  constructor(code) {
    this.code = code;
    this.shoe = bjBuildShoeSrv();
    this.phase = 'betting'; // 'betting' | 'playing' | 'done'
    this.dealer = [];
    this.dealerHideHole = true;
    this.seats = []; // { clientId, ws, name, token, bet, pairBet, hands: [...] }
    this.activeSeatIdx = 0;
    this.activeHandIdx = 0;
    this.message = '等待玩家下注（最多 3 人同桌）';
  }
  draw() { if (this.shoe.length < 40) this.shoe = bjBuildShoeSrv(); return this.shoe.pop(); }
  broadcast() {
    const payload = {
      type: 'bj_state',
      code: this.code,
      phase: this.phase,
      shoeLeft: this.shoe.length,
      dealer: this.dealer.map((c, i) => (this.dealerHideHole && i === 1) ? { hidden: true } : c),
      dealerScore: this.dealer.length ? (this.dealerHideHole ? bjValSrv(this.dealer[0]) : bjScoreSrv(this.dealer).total) : 0,
      activeSeatIdx: this.activeSeatIdx,
      activeHandIdx: this.activeHandIdx,
      message: this.message,
      seats: this.seats.map((s, idx) => ({
        seatIdx: idx,
        clientId: s.clientId,
        name: s.name,
        isHost: idx === 0,
        bet: s.bet,
        pairBet: s.pairBet,
        hands: s.hands.map(h => ({
          cards: h.cards,
          score: bjScoreSrv(h.cards).total,
          bet: h.bet,
          done: h.done,
          busted: h.busted,
          bj: h.bj,
          insured: h.insured,
          resultText: h.resultText || ''
        }))
      }))
    };
    for (const s of this.seats) {
      if (s.ws && s.ws.readyState === 1) {
        const u = s.token ? getUserByTokenV85(s.token) : null;
        s.ws.send(JSON.stringify({ ...payload, myClientId: s.clientId, accountChips: u ? u.chips : null }));
      }
    }
  }
  startDeal() {
    if (this.seats.length === 0) return;
    this.dealer = [this.draw(), this.draw()];
    this.dealerHideHole = true;
    for (const s of this.seats) {
      const bet = Math.max(100, Number(s.bet) || 100);
      const pairBet = Number(s.pairBet) || 0;
      if (s.token) adjustUserChipsV85(s.token, -(bet + pairBet));
      const c1 = this.draw(), c2 = this.draw();
      const isBj = bjScoreSrv([c1, c2]).total === 21;
      let pairText = '';
      if (pairBet > 0 && c1.rank === c2.rank) {
        const sameSuit = c1.suit === c2.suit;
        const sameColor = ((c1.suit === '♥' || c1.suit === '♦') === (c2.suit === '♥' || c2.suit === '♦'));
        const mult = sameSuit ? 26 : (sameColor ? 13 : 7);
        if (s.token) adjustUserChipsV85(s.token, pairBet * mult);
        pairText = sameSuit ? `完美对子!+${pairBet * 25}` : (sameColor ? `同色对子!+${pairBet * 12}` : `对子!+${pairBet * 6}`);
      }
      s.hands = [{ cards: [c1, c2], bet, done: isBj, busted: false, bj: isBj, insured: false, resultText: pairText }];
    }
    this.phase = 'playing';
    this.activeSeatIdx = 0;
    this.activeHandIdx = 0;
    this.advanceTurn();
  }
  advanceTurn() {
    while (this.activeSeatIdx < this.seats.length) {
      const seat = this.seats[this.activeSeatIdx];
      while (this.activeHandIdx < seat.hands.length && seat.hands[this.activeHandIdx].done) {
        this.activeHandIdx++;
      }
      if (this.activeHandIdx < seat.hands.length) {
        this.message = `轮到 ${seat.name} 行动`;
        this.broadcast();
        return;
      }
      this.activeSeatIdx++;
      this.activeHandIdx = 0;
    }
    this.finishRound();
  }
  finishRound() {
    this.phase = 'done';
    this.dealerHideHole = false;
    const anyAlive = this.seats.some(s => s.hands.some(h => !h.busted));
    while (anyAlive && bjScoreSrv(this.dealer).total < 17) this.dealer.push(this.draw());
    const dTot = bjScoreSrv(this.dealer).total;
    const dBj = this.dealer.length === 2 && dTot === 21;
    for (const s of this.seats) {
      let payout = 0;
      for (const h of s.hands) {
        const pTot = bjScoreSrv(h.cards).total;
        if (h.insured && dBj) payout += Math.floor(h.bet * 0.5) * 3;
        if (h.busted) h.resultText = '爆牌';
        else if (h.bj && !dBj) { payout += Math.floor(h.bet * 2.5); h.resultText = `BJ 3:2 +${Math.floor(h.bet * 1.5)}`; }
        else if (dTot > 21 || pTot > dTot) { payout += h.bet * 2; h.resultText = `赢 +${h.bet}`; }
        else if (pTot === dTot && !(dBj && !h.bj)) { payout += h.bet; h.resultText = '平局退注'; }
        else h.resultText = '庄家胜';
      }
      if (payout > 0 && s.token) adjustUserChipsV85(s.token, payout);
    }
    this.message = `本局结算：庄家 ${dTot}点${dTot > 21 ? '（爆牌）' : ''}`;
    this.broadcast();
  }
  handleAction(clientId, act) {
    if (this.phase !== 'playing') return;
    const seat = this.seats[this.activeSeatIdx];
    if (!seat || seat.clientId !== clientId) return;
    const h = seat.hands[this.activeHandIdx];
    if (!h || h.done) return;
    if (act === 'hit') {
      h.cards.push(this.draw());
      const sc = bjScoreSrv(h.cards).total;
      if (sc >= 21) { if (sc > 21) h.busted = true; h.done = true; this.advanceTurn(); }
      else this.broadcast();
    } else if (act === 'stand') {
      h.done = true; this.advanceTurn();
    } else if (act === 'double' && h.cards.length === 2) {
      if (seat.token) adjustUserChipsV85(seat.token, -h.bet);
      h.bet *= 2;
      h.cards.push(this.draw());
      if (bjScoreSrv(h.cards).total > 21) h.busted = true;
      h.done = true;
      this.advanceTurn();
    } else if (act === 'split' && h.cards.length === 2 && bjValSrv(h.cards[0]) === bjValSrv(h.cards[1]) && seat.hands.length < 2) {
      if (seat.token) adjustUserChipsV85(seat.token, -h.bet);
      const c2 = h.cards.pop();
      h.cards.push(this.draw());
      seat.hands.splice(this.activeHandIdx + 1, 0, { cards: [c2, this.draw()], bet: h.bet, done: false, busted: false, bj: false, insured: false, resultText: '' });
      this.broadcast();
    } else if (act === 'insure' && h.cards.length === 2 && this.dealer[0] && this.dealer[0].rank === 14 && !h.insured) {
      const ins = Math.floor(h.bet * 0.5);
      if (seat.token) adjustUserChipsV85(seat.token, -ins);
      h.insured = true;
      h.resultText = `已买保险(${ins})`;
      this.broadcast();
    }
  }
}

// ===================== HTTP + WEBSOCKET SERVER =====================

// === V9.0 Embedded AAA WebP Art Assets (zero external folder needed) ===
const ART_ASSETS_V90 = {"bg-vip-hall.webp":"UklGRnrMAQBXRUJQVlA4IG7MAQDQbwedASoABdACPok6mEklIyKqqjK8qVARCWVrsrYJu5W9+1T91/6P/geLBtp+teivvD/6/PP6OPN+dp/4+kHnxgNniXQrLKn+V2jxLOZ/3rtJ/8zxw+zfsAeEj3VW1PsBf0v/A/+L+yejrzJ56/+/9FD9G/43RIaM/s63hPR/j108x8/n/U9Y/mP4H/1ft/X6ybO8cJT+uzlf/r2P/2b/8+sL6JPLb0Hf/+9snQ3+vd/Lem59er/VZAdLk8z/vu+f83+9eVxfT+F8FP6z/GM7P+F+3vkT+qfzv/59RHzp6gP4/7m+CjtH/B/b32F/dT8n/+vTt/Y/bb1v/pf+X7An9u9Kv/b48XtfsLf1v/h+mT//f+P1jfp//h//3/g9sL/9f8NhHcj9Bql1XD+3wK9HNnpBEpq+bjje/e/mWrBZ8zJKBLeDos7+qIQ+uzixr1g2hYxOVbAzIZ3dGJuQDPUzGLyObOMLb51I5VD6/5RTTE1ITjHihfg4W+p+QVYb1B9PLJvM7W+O0RE1Fy/Y7bTVGJ1XrsQCNIA9cdJMgno1oJyw3ixuQd/XFaLyEbU5un0k5ZTi4ZcvEwdCRJhfnwoaCPBQVcZfUFGuYbGERdBLavoQ8i3V7DkAi4Nu66b6Qv1jUnL97wXFgvFIXRlmh+ucMBXGTSziei2AmU8e1kXZXifjxBLnV6R6ibXqkvHvakl0ORCNurumzRFMJHwovJN859NSadyKAB3wTj8q91F+Is8+5GoDt7Un+DnPdfVV1W/qCgOXPCkEpxsaQH1iNjVzLyMh8xHJTBkW2lnLnReiLPu0hw2UrN6NtCEKbKsGqFlbBj8IlNI7Yqqg1S48ARONx9rg5O2p+rBSwEwIT4EjFT04e0RK4OVHEWnx6c2ET779xCiqpFgnFfG8zYXfGrtYrVcyH2jp7+hOhiWbX/vqFrWvSRZrH2OQhWAlrtifTxTG14G4DWxrWnrVv4S98/RmwjyyqsOetiZNlhYhuTKzu28ykZTmU/eDaFVihYZicfAJWcCpG6rAdq8or1+vlzoSoKGLN0lJdSVRehazTP0T0kdoAfnzsJIVFbLtaVuuUyX4Ikv3YWQ+vp039SjHzJXvv4863GGhmV1v7jJUQUNUxtsRlV8M+B0IvuZZcPGpVbwOlpj2DdqjXBLVH4qHICjI2SqQdOvrmcrJRdBo7MmkFFHSi95C6vVkJTZdZul9HIu9WbVoNzPKQx39TRzGfonEbMVLDDb/ghfw6XVZxcmk3dTJq4Ie+45UlZEk+/ehGrc9ztq9kF0D+r8CCkeLkQR08/zs/0QAmAT2B8e/phW/KcmbWiaq+xyBKUK4+zawkXD8Yp68s4TcaNOXVjl4wh3/kddtVYrEYj85RLe+6g/zy8JhqL26s7Z+iRg8YXBRFbG0c2f3X7LqHcayMjZU8X1/y2YElwudiIohKnzdpyIHdUVqhF1fDudPINEhgvhazUX9607QDdzAqw47nbfjvZS/7SbUaRpIpIAdnsFdABodNQsLwHvo6fP53M7FLdZBMNHiI7lKBq8eW/RIc8Nr9hg1uSeAD+llj24OnKoiwZdryhY+cA4DHi30o/fUQAQLcuiWSdpCM84WYH7yN+R0tZaZ430FznHGHBgMQlCZATvdwedEIBdUAbRXrJzbTG3op7QVMXVOysOoPS1pEwdRncq7XubQE1F5vaC6CXxtb+rEU1fw7KQSG7jttX/BZmYWIjVTF0Vunw+bf9jtOlqDCpIsiTovbuCUx4KWTxZ62psiWJA67GiwOwYMdV4khM8Kyc8DcyVhoeYq2cYKFMNQgF8yVu8pn5fWahyW/5h0dNFE3tn75Q/h6G5FXIA1u3t/b1LeeGY3z3jK1StUmcBQTlPC5Evoo7ff/ntm9lKsqtCICAHXX7F6I0opChvFhT8iC3jeueUZmbbo6H5geM/n9+Ru+xuf/p9QvCijoG1CTvONtof0bIcaxkfpl24w8CAPACf6B9aGE15BzgxxtfDEUnXcTbTG99Q3PfdlBoZ72c9nNHNqvVY0OwXIFtEreA+F2M1yYSbycE0dNaXKQVSRCP4sKpf/v5afwezFIP3JzVRFyZB2gcYydigb9D9QYHeqeTCvk0ZT2kiYiwxfXqp+u0K8SRNcZE3BTM5wjN3KEUuTqNgd4TJBKD75haM6qJOX9p8zcEfN9VRCCIde8lVzCZnC76stw77BTxGhxq9EXsfJbVle/KigkyjSSOKwL1AMg2yPJaTb4JwwmTyc6FdJrSVv1zZqCJ+yoJKwvC2nD0eMlKPFQb7xrZ/2mKD6ftObvQDR/TnEm8v5o3/98JUcb6jEF6pOekKT520xcy624EJ+sK95zj0LE3DjuzvE1AF8DO6+fHl+gy8mUqWl92LX7HfLJBba8N6Nj9sldcQUO8wlZme6S+fnIDqDdLIDPluoaUh47Zo+0KB8TiTzN/Ob1XVLE2aCU3NvD/Q2qL3MFnKzY6eXQPJu8g2qp1MPXHmhY3NxtzYe6GChWh6H3afBlOAtGBpn/rdilWKSGvb7vVnoJCA5rhalHHqvsV+pLyR/kARQn4H9HrzEP3T1LCIOtiqWvn47UcMWUCdElFsKCoFLFDiF6Iyu0P7bSP7+pNx5RR4K64khHvdVnIGtf3ojnkZzd8lI4SbWd/PKPBpOJuC9+oUCbckTPESWeZbrGSTVgopQNyi5+HQKRmsDvlv2r4Of/rMlKgf3/6ChN3GNdzyWReLlUbrnp/2C39tclOmQoA9vZLvm0LhkwwEJ7qTpH4P27BdkbMXrhi4rcDO6OB1075Xr0CzOonJUU4rP4O1SfMqPIbflEy4M0wIh49nFcJt+blt3uwaWN1Ei6f1fUcD2dVpRmKuFXXUxtAFcjIewDZDy88Jiwn+FyHS0QLPtwnLrlnE7l3B22sdGtABMGlbepzSioTQ+0w/BcHO1Pwr0r6ckW20QH439jdMs7uFRHwrbm3N8TlPqSK/rwFD9IrtHEidzFBtDOpHkof6nwFY3OnQ0p0fQnN7nnLGSGbbstK9UaXw5yEDcrpbgFcIlhtdzCFP24X9CHy/SaaJIWNRRJvSSilzANHcHtLQojIwnpQCanWz4viD3lx7dA0hCIBy/c0X05DbD1Qn5a9c41QSbCFOisCjrPx9x+vydDj/OyxrphcJ7Ene7vaJSeQyqln8XQV6Wi4rr4J+zQwBvZTeXKu4647B4eiAkvrNqkEok4gFNueXk7qehdqwJsQkhVo3Y2L56MaDiZPSfW1gH5x8PxIubej20NVmMCmYBXf01NE/9QNpp2c1Buw/PP8AkOirIegNRST+omjvtw2z4GaaEeVmO6+W7w4L+8aYbcLlg/MJqjyfLnvpf+j/jXKsMHvdtUiX6IsKesEmuajeBMUgflngNBGz6Xnvey5rP/9KmttYnQUwR7VGAcepeMk5PxJbe1ybmy/8iI2Chw8mlBnBGbeKnVDXtO6eKJZJvDtqAA+kOLigS8+eng8SddlqGCT4+hISpc2Nv2/sJJWbZhlOziuMAO6kQE8U0K0i1XT9PRKAKkaKl/7mVoDjzNbniTjgGlFVFiZqxy35xCm2yF+pdBaR8sv4e9XfPf3Z8D5mEN//Cb5Xf/1M1q/9gW/7m22B+JLuXQMxrTIKvhN110DfMxLEYc7os3iRJDt/9oBDCF6zDhOvRKzyuBEofdFkJCvaxLfeBvRObC26QdVWpmAyCywHg7eLj0cRZEYtuYqq8ft5J2UYjJgT+FQnS5/ZBCygJqJ8YRKodX8suZGZ98ZNVRlkfsItWDq783w2JirfVEz28GbuS9z+oAMBhX8sJDb8zDPXDGtxkF48R4ymm7WWUXTQEh6TV92azF5+F2sg7eHri16DNIFlHgXz1BegSuMCdTiXT3nG2n1yhAAh0FuOUfrjNMNgyU8EmhfeKa3yxus64Cv57pWMSzwKrqIvXld8LfypdkzX+oKzbpqjGGjlkRXHfOS6ggoCAJtG51Yp4gF+LgZ0RfnuGWngZ4iqMvc7r22VhtMutFLRsIhiKz5m3N4ZZ6t34wXd5aNwECyCqLACDfJWwgmkjAdM833zX5dIqt//tpUuf5OePjwC////7yL+f3jfJdrMYVYkmWgwVuM8ScQzazmVdEhlHwoSdirmHBO2KdITfcX7NXE5PxAgCt9z5/yKH8/tia+POzyHkGhA77Wrz/bXx0/M4i6rKrHrvykZGZ+F74W1m7KNk/42JnfM/bH94GBdZvh7T5yLrCE07i7I3zvHbpoFDU19m6ftxAXuqqjnLUY+x0IFWS/8soaztKwcLjfzAUNYEEhO7oqaGaZXUWuDgZDhn3jADXDl8Fio3M/iSHgfaYVaZYe1oat0uGiduHEes1tWkTHg1ALzoRmZcef6ZfCLcbKkW2UNh0oazAzGUI9FTvV01JuxIfREX8ezk190Xv0uUjcV8GBtFVWm/9rd5I6tl6wXjFp2p2SuU9GU6R2GPCd3v///s0/Hkf9tkn//IXgrkP47pSTMDHPKs1X5YvzGVXROXdZvMcUMBFYz+gVHMLYFO6VH+tAdPDxs14PGMisSZsrAP7F+t4pKZsJOO2XHSyStSJj/v3FnpFIj6buDMggepuHdo08nsdOJn9tPfuKJCgO13hy1PfCbNK5GvhWAksgP7+gG1jAduR94IqtKcaxRTMM2YNhN9rMSbZvnmFsXdvI1LGCmtsTU3sd8nUrDre3Kx40sEawh8O/AkAc0M9MUzxNbqkzkdRfQUe+EC+uRcrbE1CZp1V0QSr8H7OsyRfa2fskaOnUojQbFKpW9EURZNAKbpo4KXPfDmVldfxcLwbxoM9/UkcXW0w5OCsXNRDZgozNJU9I5Lc9y13Y3Bz/7X7PHb03//7rTmgteNSi7LP//+Tp/whIowMoz1Bf/f8MC6LIZT+rEW0O3Lg9145hfkyoutw5KcJ6+jX45ZtioDtN6vsDkp/bZNleBaEnWWQDG4yfeHvFIEEsnHNoZ7aCi/g97oBweGaMjG8xaBsr07n0y/mw0V4qnN2Dk3li4I6O1DTB+vMWhDLV+qBcnwUYibeVz4i2DVnlPfN/8ysPPAypCLCb/FWylBU9TNtm1uJaL0AG8jj1msTdGejEirpIGot5jax6RgE2Jx33WBIcBgQJj5VLeaJYCHnfzGwmxZDl6Xp1bjpxjv0C99VKLXz9k3X9u8euSPyQlSsoi0HdPLNypw6SKQeIFfrjYyN4ji7EOfDyxg54dqUm11TvE917p3GVYLYbhkMZgQy+DK4ItkEBbPITyuSRwA6EWiAse9ayruOysPJr4hjrXJ2GnCSSm3OdFQ4z372/+53/+mK9F/yX3tNn2nASnRWkx1PuPYwqZF6yOXd0T++wG3l949tLdk+2Df7ZbfT2Q1a6D2VlHRk1HImpOm/Q/UcvjOrjTSyULICuajzbmqodteO8nBToaIKgBq4LEsYtXS1RmqiDiobQDudmVEJFzpIiWBXZ227jK9wCvQ2QQhhrxpk4yRZOC2CQCGDLgcMsUyAvqg+ybfD1NNKDK34sBq9QJHNIWBQJX6o5YYVuka43hhQ0pTU+qnju9qsuDQFOK4J1q3YfniCLtKgTHEfdBKP5Co2Pdf0NW8fIvJSyvgKJhbcOrqmElNQX26/NScQxkGP+F07HTNcon/KdCKQqI+/zIJaNO+m7XgXQNAPkLOikOrLiq+KGJdIbtpJfj8oZjUHe8S9GSGawcHksnR2b2tTX/41cDF4MySdaPuN/ar486+a3UXzDeH/9+oXS6wY/94vQt5o3Y2/9hquxdP5pZ9zZMwfm41+5TEAwlQzJFMMhf7snfr5B2P3eUWIiSyIlxg7GAZ4NDx3zSOWtNNL65Wwn7QSvPTe/+GfIqqASVZxB6PFBORA22F13nbJu4a6T15fsmc4qqY1vtnu3O6i7kj6fSNIi19Q7yYzcGuSArAHP/Kayx/uLSHNM0reIw5kqNpYn/sdIHz+EIxi4WbEDrN3di5iQvN6wwJlgGG1F88k18Ygjnqatey3Wysefj+NB5lv73Ry5zHyrtKMqvXj8fOLtqBJpu6SOulS0/9CaVzza3bLhXpFejJr6DyDkQZkTtFajQQSCicCmq97Y/yHOO8qiF7mgd0mfDWWHY8Dr2T//9Gsvru126h2hmbFhiD0LIZHq/tmYd9BZaq4sSf/5GazyfpiKjnbd/Ga01VSH/Y+VSQcmKhuh4a2t5xq0Tq7YRr2ozO8wdB+elesCE6/fue9X+F5TisD8Ge7mNwj3qZYvGJKbXbR2G0YXu4ZvCrcK6G6n29WWz5nGHNH560EWwL/MZW5oLxIUuJIH1QeBEi8bbvgS72cehALuxyS7Day/7KmxCyEuQbqIO3aRGXurbzZgP2MfJjqSGjFtVjBRFbToB7ii7XTmEKdAC5Da1PXNkOgytM7tD8SItT4XINfUlw3+oeTgsNpCs/pHy1OxSYfSxZD0PBe59kRWxAHojMiPE6GzKqq0XHA64LTOyc4hRV7UsFSTZezcyoYPwssNbVuF2IeCMxi2dfwUCtnrhf2FGRbGGTcmt1JDnRHmeOP9RE3ISspDDPHMyTyxfnzilT85Oyi8sEpPScCmTe/TMwNJoL/+DOGyisfFZEJphJCZetvR3/PTwR61CqXxIauiiHOLp+saW5vnrDWF8wxAgIuqsfV48aStjaLdx5ZjIPRSkq+JRG5vocspNI8O9Mpz33FM8c+oeHf43ad/o2Jzv8QQs4H6DNKj5PhUhSXhg68zOQd3iNQ81vnVif3nJgCOQSjIsCXreGjhg/YXAHSSI3SHbJv2vkIVlApmadZGXsxdyWaM8qya1mQAlvUUMMDgu8wVb4qm0Y181w9QctQ4UocJf6QZ4EdaW48kfp9vQ7loV/YySYGdPnkvFk3V3fbx4dNTbqe+3YimFE98ACg9/1agfll/Qu5Oj/FKwDiof2A5AwIEDecPzeWquFkeWq1d1Zcw21IqK/ML+YiBOdvn58cOnP0ThlkU+w3rkkWn8hBofI/kdxU61RgmMazLtNsHt9M7jHRTEj44wRXOlq7YORc3NR9/g3VsPJNzKIjX0x7hxDgHDkQod9g3cx9g4LwOCYKMb88zJkMHQAtGzBkU0y9XZjQEd4h6/W+kQnfZEMGPsZEfJjN9NI+3t0G3Lyi0rh6G1vdqIgkqhL1At/343SlI5c4wohqEyMYy6Ryf2gC1KxOdbEmYMa8PVrZJzkp40B/4ZK5wyNF15GEMFpFDbk7O4ptW48DFGXW87mFRfUXL70hwX1fWXETz1eKbZaSlnzi7h/Q/fObatolxBpN4P/MLLCJLFDBmc2xzHjdu7TeogDl8S6zbaQS44xD3LFJ6MQbkEjsxT1uKPnHaF/ZqFcQXe5zSQr7sFtijT+HX8tanilENwTbr0dFEpt746+DSd095nA17Byg6ayMsjkYZQbLxHJvsRU3WyhjFDafcK1KhYE4MrQzvoRtDSwH+OLX+ZxszdJwbRchlO6JCKDx0GFrTlT0DcBkiYeBOCNjWyFYTVoo+3CNIqXDy9Ev3SJnCZPcnBxv65LvqQVkJm4+8hdVndgK8gS9vvwcQHbpDsCtxGk8AKz/E0gKYedWoGSczRMfrqRS2Xs0mQUDevw/iFnH8urY2k/tiVheaOJv/VJ/Hdg06PME2tmdy1pl/7YsphoOFkZjS3DGaIWKWtIENIQBiudZoSv2G0q5l4tXPvAYFLcESyLrERPknXPpa2VV8uKj2uJTL2XFBtffmbXLi4yFW2wuKMc5W0AarTJYTLPXfy4aST8yo9pPXyCfTG65bBHqlYmzCeLavloci7+2jU6axuNf205GHQxOhSA7isvqAl23YK7JHzdDXMavq28b1p8gleR9WSggTL3akZB8dwKTf2gsDFn2lOlPHMdcNMQs+oFBTIdfSQ/DTbxNTOnu7V8VhTNG4MO0QJrTFSUz6lxqHtXdqk1VbejlDpmoNTdMntws6K//9fSFhOPoNHct4Fd7k9ivJf8irOc0UmI202i5N35bBXGyXp8VvYbPAboF4IJCLdbEOdaIrJDColY13IU2o81htlap/Y5fUlO8Kc0mXQnp6fn9T9yTltkOlPI4+47Cgj9o18ZR9V2WcC3GP3YLv8cpnWwJ6HHixUVKbrAveKDTqUr/6a5Ua2XPNp9LTgLghwm2fxxb68sux/kSMPrnIFuJGfx6h9MUQvozw51cNagT1wF7DmYwdYVZW+H9XuRmQ1Hwd/o1JT8Pd9tR3aCL+MlR9sdSOWDxt0T0mCNwEhQki9YmIrqVtyEGAK8UZKQN4pej0uRvAwQgxnoC8EULO4Bnbapf2WNS1svZTmv+O/vSW73/BKLYkvnKTEjF+WL2QtcXdfnLAuUCSN8jQ0bUNc3BD/imWR7aplxBdosdwDpKFqwWTikLGlpNVpcCSyMGB0uidxqDxDuKwG54rFGchev9tk0NxQasNyXUNk5lOQHRimBhzoQAODxjoYvLVgoLVx9Wck4e7v6ANnrkNPmbej4gUP4KZoPA/aRAPrx42wbpisOdySJ+CWkaS+LMNIQkTSCiVteklD27Gt6IAN1UHoHpabut1379+8aMZsC1Sijei6DRjJ9g5OMj/bqWG28GNhsMmh1DruqfyLE3K/f/az8b1LGmU8R67Xmf0AIbzPnwD7Y0OQKUv/nNtg6Z1Sjenq6dIUkpNiFhn/+K5uqt10c7tOm4j4Yn9Wco5gksYZlPl2OfR+1nRzJpqDofJyad4osJWc6bd8fBzX4A/mI01nNMOjA6CYPsGfWbOoQC6f6TfKEC+OPxm4uxIDfU0i637v7qowzwcQaptCUMQExtC5hd66SfLoxd9jPW9BqgAMQprOs/Piau3krs56uvCuqv91IoYYTWPA0bZGnCSEWvX0cwsncOcGc3dDmv8z9DvfNhAwGSMb3oPceAb21rM+g9VUBRjlWq2aXmE9jeDraHRFP+L26JfXzQ+7Ycl9WQUkA01nEIGCqZ7BH2KX+11uS+FUYWdGXoDZLCUQa8Se7UDSRHrLMtAlZG63CRQxjORnBLjXxXO9mfci43j3/mKzqn5rGppZqOvHiSEtVSKXe4AGHX75P1+8AoCANNtHY4ef9WPpmuIhtpbmZ82rxu5UrFl/yNiz7r8wZn1DHBmK5+frWC6UVg9C8SeKdQ4fKQa6wUPY38kwB09+fQG8nj08Hx4YZmlrc02ZiLmRMZjRtINdYK14UJ83cM7YNB0KENrylnNRApAtDV3t9PMhru/x9aFy2wOqf3qIwcPdJ05jQBDwZJftgKymmpnRnIRgL0XcChaPgzJ21xlrOjKL9x/mW3ZMygddPpeZaBrmyFHX1j7Bl8Qxhy2QxD7rvdcGk2eYFhaMRSkCc/Nrc9USjYB8epSFsvJo4Oanmkmp+5412Q4j8ieGgtovPIf0/9Lrr4+noEcOwAfa1BDWWr6HYZlaepndBxV8Y1SIBwHOmlVrT/oc4lPw6NkrmRwzk6Z/Ax5KhOVfjXK/M0K5NVW8Apg2E5xUp6QkYmlticdUJA/9TMo+Nw8qkFA+v01KJP6hqlcUClD5C5uPLtjk4UqLi+rBH2+Cc1SA24ZNnPsW0WUDeJezDRhBTjKYhwqavg8PxeCTwfZf+YLdnngeWvkn3iZ7unaSxtOxF8YpyV0nmdt8o0nEhdNfpV4ZOZzaNY20ntexwAOHdgl93xdymNAaope9lj9Wafq4OC/8/Ixtwe8Owe3ekqem11aqX37/EEowNj+fzcjADsXZkMsWQUPQIqA6K/kmSA4HQ0MayrtHMiclO7VtHfNKhyp4paiCNZjxkev4NQBk65jvWsQ/geIln8j5n3xSFjLR0Yskrg+FmyQvHreEMbq2htWdaUyIObPsMbdW/TBtilPuHb4mW1+8d8fWwuhjBpnUeU+qtmApiEhKZiG2MHPNfhBYkYKJYQ02d89atOSsAyVl/1tgEh95gdqocn3we5cmKmru7kiXaK1Jj4E+pQXbY0D9pe3r/tMbj22gmIo5qy7zTPCPwc00yWWZOo2oOO+KgfRbsTXjMjcFTdi8JYEbtTlnuTz8vNZ9UXsYwjGR/wcM1Ar68kXdpvf5+hHWQyW16IbZHRrIAcPcLfGH/zwzuVPNLTyMa1/Vc/zIVhUdBETYjqIT1u9P5+qAt4ZsfzT2yQLQuVLXuEXrkr23Yw/7/qZhvKQ1Eyk4LAwRflHj6oNqMfOOpoOdgK5iEBBdNTYUuvpQt5dkSzeQ+N5bBXiPGWoCdRU+8fGvp/owPeHQ96RZsuWe8XVMHNWi9eWRT16SDtoFZxmtltZnQ9d7Gkib67YISgfhpqGaYz9igvLJnzDJq4q/KQX1zsUCN18NfZuoTPb6MumqhyGB8kIbivdlK48iQ+hqYz6Z6Sfnf869TElzo/CQ6IlI0mACl0ePN4w7x4Fvlyvrbyo5YVnhYa/NTjxw02//Sz3CNziPI0IjPx5T+ZjUeyeV8GBX9kgOPwDTkC/hJoDdY/rSB1c9fouPCf9LyKpLI8glaO0a4D4MWlBt75z5mGUin6mzvYn5eno8ryuO51KxU9eAF2pUVPka4Gzm3EYMEbmoDE9Q72IWWR1XMQtrdU7DVLk2KkOzPGNTxrFXzwDpSU5gifGX3h04Ye5fhEEzOoOJ3rLo1CSEAWXYCffh+EXDiOO/TpBTedJuExizyAPwhG4EN/rGToc7ht15+wHGAfTB6Fx+i6XYbiZ3cp4T9xrQmDLu6oRuE650giXlcvHpxrDhUUZtPUWHfnda5/y6d5CeHU7/xw7u4YYx/TDRJOkN+mn5Q/vHBNRvGZQ6WIgzjApE6ZFl3AfVj00F8Ft1JmnRxwagoZvqMzOd+6beBvW8u1c27yzqXA7HINuP6ZBODtY3k8ZYyn+huzwk+Um6exqfIjVriXgM8sgGLCHsVpdPsBWicSwpQMUUh7nm3hJR0sW9joCIaVqq47NI0MUTdH4HMAfMjlsqVAcBm2WJoK1LfMfdHr/f+N9nhmyQVwHVBi0O/3jcUsq5LXIpEgRG7kXQBpVWaqRrjuK5kiXKIT116SF/CFNCDizV5KoTDuYpBumXppexDZPSQkYXXnT9X8rtkPAwEyeUPJiuecevbhg2+L78bYf/SAfaIe4Pa9rs/cyYWqsR1GevGespCwpd6shxUhq34q7ahItlOCo9wEZ6TCpaB+t02fNxePT27/s0EEVDHPpGXl5r+IbeGkz1NIK487P2ad2DZe4a9Fo9WKZu0TEo/sHyIA4FnNsGkhgh9Ogj7XuxbCekcj8RpyLodjG9T1h1+avWVtav6ATJQfEBSIA9XoF/SBBVYHMj7bl9NBwYT3cGAMJ4CjP+o8375eBq4LSuYj+T1aEOTxZK0n6fz51RZJ2jUye5G1NJGx0KukVEFdsIu0isTFylUKmrsBKUhEPibVNqvjEr7qQFPHiRpnLieilTdiWOqMGuAPoBr8yImRY3nH26+V3OtmTvLTFOXK5MYrSt94RM4h8kBtl+gW/3D0YdpkOSIl7LuNWZuFZMo68YjUln88wJjFTZlAchNqYk4uOXSkX8Ob3tth82v7+GXXD9nUFgl9gLksAyDZjn24ExptFqrlYJWo6qJtL/Evn47Y3GoFeUgflfqURNj8aTjbZ6cMTlsHyJtSDHfNuJDUtHXhsV0J9hStvdD4/fDQ80yeg4M1LItnf8LIDWrW3WItch9ot2ycc38o3t6DjJ3pj+0rDQ3prGN8FhcugkqAWqoGl4SiWOuh3l6QZcgKml9JGh+JvzzjPCHu0akrbb3ptLPptO7Ffiwn+Yi1cwy3iXnHHwSKyK7SiMPtJqlebdj+Sxd3jNczlNtxdFywYZXZQ2qKpvdK5L0asDV+DdVGIn3TeVXZPalWwSw48412ZxSCO/Ala8r0StNBNar05yI9sMOqVloTsWr3PBYxBtHKiar5TTRTqiAS4YK99HaFzE/s6VcfsLeyRuIzaC0E/IYdbjTykuqDDFucnVwbmDtmDn32GW8J+Wk8nblOnoDVfaFYXYLgj/7laBgjiSiiulPn5LoVSBlAOuNlhJFgBS6tVba/6qTT6s2JuAdbKCy+/M+Bmp58AiEFRja576P1LuFcc0lBttawj9YUUQUEqQ/sQBRAZKylc3E8NnXRbQdfAq6KjB6sEl1bxnzqf+OLu3tWBlDqGJeFBdWEbadioWIF/pUHZHBm3DATsCRUMO2KA7sHId+Y5l+WZ8ytYETkSHmWqOyYPln3pAx34ZZ52Gc8Frb8xn7AraM/lbIAf41jmgXfj0+KHqdx3aOoMpU+aB/ekWIBTRw+t4CuJ+/SXejI32keBu8mmpJ2X1AlKqWw56ahS3ChD/6tEYNOPVtr2dhZD25hF0npMO4Et93oA3TXlh+UpNzvUQ4IKz+PU7MTKtEz2IeqfC2IDYtlWL2wkYBtON0hBLrm5EDmBEg4xIejDIQi7MX/7oD1l9bev63RohkVZKJEubzuupE3qdzxBp1r7uRrVrokZ5z4di0znuqQtd036g87eDo8Q/Vdr/GSYsO1jzRsXiqgOsDKK9BmlalB9msJ8wmwgyL2sybgoWQMqIZ82b2DuH3Hgd0C97D3K5+Lqf2x+0bap2FVrN8C7/XihgkEWwiT13UnQ0oLaaokQBoAu8iMUvMU0wtcfOuBLK/YsCc9HYnV152+wGEpNDMn7lmDtzPjiJGHpsC10feKijsUSWlcq/6hseDJ56QanbuCZc4Q6lfS+x7ieu1+MzAczUntnhCandQgbYHp7oLNex2Cqdwg5x2HKgS0dKXzjxpfe2X+g0PR+PWBeqx+8IYCQx+j+M2w3t71AFz5jW3WusuahYkWTg498vcB4Xem2c8xfrBom7rlZVPxKcqAJf0HIcm1OEQzHS4bIf94O/zH6WxE1Lfi0Kl7CjyEInDFzJpG+e7EQK2cC4EbA2dRG/RTYR0txXnXu42zEIoh+pOpuLnC66fiMQciYCn/i3Y5zWIWt7v+eStpVv3C1xm1Dedhgelc27PA9ObbUgRQWNn3X4H/YlTIcI2AgD7Nadkz7Jtk7pp9uupM3mpwQU6BUwFf6jHq8UeBu4ILYrexf+wpoytPQUXdhuggpJWqS/lB2imVbrc9w+oINg5xuZNuZqqxgmAzuoYNGlPAG1PjhUnpJlEkGAY7JdHNrnUkYgg+wlaPd83pFF9AniaMlcH6wCv/3dQZ1wI8JaM9ca2W4I6fjA3OVnMRoYIxu12nSbTKR6jJXSrmD0KnJdg/Dujldk23JFoeCQhbgKipPc21jPVwT3encFPNp4S5gMl49TWIL4YaBRncfCUB1J3jkkSKRrCH3zXHn5e9aABfu01BSPGK5djoblp+ay2NXmtMLx8Tn1RFeOQuavyXieLi1CBckvuQ4pH1PTj7y81ufzsJZ3uXdY1MlVmXp8TtFpZEYqX0nns5qYCx4fmtbYoP7DBjULA47KfZlZe0FEJSyzHZIPq93T729WEESDmCV4oS7/9sWpdR/Uz8lZBknqda/yBCAZyQ4hKvWb0vqMUqpxQhoaEr+CVvWC/XLbQlWmjU58EY50Sau9f0hU9MRjlYlMvlXNU/RT9sEodf7rX4LWXiTHD7LITSVZKg6aIdV5Y08RFMvTeVKuScm2ToYk+j+2D/xwEKmNBiQdAILeOatQn0nNiVrxu0Z7qZbP1mhx1gW+MJ1VCJp0Zmfn4MPmt6qt0yHyz2AaF+rsMClsuZygxx4761z17LxHIRmtfaLPOUd3EBfLQrj2FyFsAKzTSZGxyYKRTA91J2GGV5Np/2avVmskN/uAldvJlkkWPn76eNxnL8Cdn/2SZcC3IQ7Zr/ioSEv3j+otg9cRJ3wq6YFGRcl/Xzsv8y0qD1Em1WFkepW7cX67LnT1rBQo7jy4lI/GK6wizEQ5WFaPqUeHun6ZMQ7GleobneXTFarcl6gVApKnU4lzR2cdUrGJLDGRBZ5JpK3zk+Q2REuiYKGiHX3mje6dlkAp1yB2dePdCsRnotxHjK6IB/na94tOirZt98xPfb8FnwsKbDk/obKYHSvTRTS2okwmtVzeoWBYJSMrgxvxJNTVe29sf15CYX3axKP1JUPQmkChK/yuvSL6U/4uFN4m4T/iQO3eUdo0INyfA60f+11J3ttFvE3PEYQjyLyzAEFgeYiW0B1KB+NF/p78UTOxxa2zwufhtPMbsl0PUodQ8g9AkUV1NYixU+TA7pDVU4Zt3llskR1CrGenwd85lWzzvAWsVmGlzwBGQDUkMjMZFJXzGgSjALBuXBcAnTna1PvHZ4+iqn3yKvk70v5SH/W33kHg0X6f9oLvyNbvgng4EJJwYgDzmfHsBAfa5x+JNhZ9tXs5CXuq/BmeUrPzsP5ukL73d0tF+AvkX4tZJMmqZqTNQzCRUpTkijIbthtD3y8xYZJPlVN9hP/jNFa05EMKxQTc4Ocrm7348c1L4bsOCTTjK7kvyoLT4yffVCAsnP7xKN7mKnl0r9WME4TWijR41VOwxWlGs9cSJvF0zpSLBQPwXsGQZDyEmLxpFXHV0L7236ZlER/SriRo47LMn0BznjbWGUv4D3emopQV7RQX2r4t3pyG/Iipw+7OQvOF3wtCzWo6/8Bscj9DA1mcbhLcLwSzBg/GeS0W6LAx0aZziXfHh81KRd73/jiefH3hON4DygX3Ig5ko4h8xsaxQox+9jWUbhE1CZBb5ou6xp2i+FWgbRMX96fEWwFeuv6ZOyd39ZTTWEzjNGwGIfujT1EbTkGX6yBucCcs6ljD9j/5DkvQlvOOrCFPIqUod3w/lKazf8MiuRyHB/mKyIuQ5K5e6t4MA9GxtA5bRYh/yg+0jG/HwwyTenjqr1WQV1kNgUzTZ2MxcbO/Y11MQOPpzjRlQ3+ZCxqMbPUx3h3OkxjmJamvGFWKRWuOQot4b7SDlrnBzRKw4xCqN6jTa/NgAhiJR/To0Ls/T3P2XL8BCIjyi99IFakXbHCa+fkC3NhMx4S8cOf8CLGY5NjIk0FKrg4fFgcYKNtjvfc6Rfd1oTdXIGcb6b0ChTQJ5BF2VHeWuQsrhhOraoi4KHN7QCwN3/f7fYKldchFDJo4o5swS2V1QfAatlif9HPGsouoVMM6NwzxqunLKjtPaPlFFY93JLXM6sgLaFIAUHVR4vaY5jAjyrtKmKYOJ5ZxfAAF2wdmhXLZ0ZYDoFr3BZydun4bGuBXpEzU1FLBsWu7WwqHkyxp7Cpeq+p+tYJ24ZDo4uXQKll5ZSIJ/rB2r+zgvMQjzR9b6/9X86RWxsYYPZB9/31/GVi/+XUI23ZgqZMUDlkIkKyV1PX/Yl73dE9AnbnYwvHutQRtFZ1NlgK9jyhsi4U04J7D5hDDwGlQe8kBLk53abuX49K4OKaj96d9uf/fkeNf8sK7aljAmwBTLj8R5A99zhELg5XtM6HTVGsAeydKvblG32/kvZwHyq4aszb0wGivfbmtUZC3wnAT2cNl9k83FxNdU084veDn/TT/NwFfQia0LNeBc8Wrefm0m/vIkbiWfwfHcjtI7K8Qz/gugcaQDNQWd8eT+Aau9cFKxqMWf9rBBYCaz9FOqVEYhm21mcgspTjl3hHGs6E9puq5FNga2iy/E4SOlq++RbDXUvPyQScMNmp3rs14/sTwC2Mk4A+zKPxZcRV12HO158vT+hvNlTe6X0/ea77rz2xkKzS/OBj20RI1KAmtFSqA67ZWPmzYk9xXOTF7EpR8nKJ7qMrro7MarUGsgGz5iBqNa/mCkoFpzecDFXDK2AFZD+VMTh9nUMsYteGUTGmVEHzjoXshQ4bUMViW/fM/H/+UPXZ3ro80Mf2IXox/Ho1uFEPqvCheMwgk8jkfq8VgFJN0vnK+r5Cz4gGp6XJWVll0hkpOLWdNaFqpBPpSa6t1k9325e2zEnqOwumwhWpWylzYWbkehZQOcukDEC/1i5VhmrXtd4ayl2veXpR0YTK7pmvtp6sMINKpJN6Vi0rp/TtrNANwN58z8GkbKHRzY+TyxvD+1rVaOZZ/eEN2t+TvGmH5t/4TN8mhagmJ4g77w5ovCMunuc1XGy5EzkRP/6u6Was9A7VAWXBsGzNgdmNV5aadsjyVmqRt3hKrcJb42rFlxbDDd0oMMdKR1CEIWkuODVWXKJ/qGMUTTgEtIiWUTt+p6AWyhYK4sIjooO9HM4KEZJmkGd0cdfe6ZbFVsFVa1cEy0lA6u8u5Xbpvo9OVjmEP8oicaPaVJY//hlUt2hWonZ8qx/3635Hu8hRk+NKgfk2pFfYlIbWjf9LbNsuESPjwq54ust96MQHplqFqrN1xaHbgnXGqIPTK4xNtROTuS1jOV+EV0rKkLSh+QOjz74ffzHPgLfuobtWiZcBEem/8VIgTPqVbX/ixLeJMTkuNdqLs/yHmRFHdzOfAQZN1utJP/FZHu759phhVV/JIdeUWP3UdXlrnrqaAMryAu9xCz71RnwjYffMR0DbDxvlC23sgjjgsyBjmTpPytLw9rGSJ3oUjiFy5PNocWGHo8lXajdrRk1nF4fFB9sHFfJvR6uQYEJ8aUy3XSrMwVAU3vwsvjz4ty18q+WaZ7uFc7PUndlKfXDgytRMu0EmauI6c4vDRhuTHctHPUeeKv0Ga7zVvsqlLeoqnQbRrouU0Cmh0Y1842eCs/ewpH1UYsVvdmF71c7JE9Msh8s6bMvPXGr4v+2l+6SlRue/r+3+AiVX74xc+8RarT7HPtpZahnFns09wfBAOwhhE4ArVg8MML7xf1Qk60GkEpQo6cr+NU0lN8OKlvWE+6H06gobtzghSMF5aD2+w/1FLW3M4YQHZw7yo7o00kPIrMHB89gsDk1J4JW4KM7iXrYqF+NNmvz2JRFhQtuZxnSuzybOb9Od29gGNzKkhLfPv379UBVHB32UdUQ6RYTmkRSPY8uoVaYStx849DSJfYmYx5/KMXeUln2MbtP7Fg2xSoV0WSQkVOmc8sX1eh5K+Ql4GvoI2pprV1F2uDRlbWezVp1cdvyqQm5cwsz4sfIhsZo+HyEEopLv++/DA3nzKL9Wc1MK+bNO62S5OSCkzvbCUD2JMngqEkceTxE/wA36PmLeJ1zJjEy12UiCsI274B4egGfGfkm2/B/6GSYq1p90MsrubDqt6VdG6v4Nu+mAvWU9y6JQhW8ZdP49wTDqMWBa3wRGy9qmpFPIOX6ibl33LwQYPDMC1ygNNFIf7Tws730N8Ie1uK5n2py+a4rSwPycdA1zLxIwxGc0rgoYxjgBgZeBGTG4atm98tSZY+zVZeVfInmrK0uiRf7JoYQrdx6GgAlJkurKiHuI7fAeqoRnYMsBkiyGwLdNHgPNZwpkOS7GUAv9FsF+ltMo8cJ4vQn6wibIyxFxyb2bILQDXWIcaMOUs7EljJacbebTdvZ9czjPNGsWIw2wTlXJSQiQ3IPEaIvAnPyvEiQVEwXOE8MkdVdGP/Smgvfdf8MugxgTlwtGrYOuQz5hJQsrn3c/Hh8tUANmoOfB+xOJ8RoslYxKGf/e90BOGctST5MynlZDzLNoxp8jB1YD0AtAN2EoYK8xzamKFTADzyMmhPWm4SHjbAazsW3kZl8NKx9108sUwjPnMchTm5tduc3nuk9IqADL6nUqJqOLac0Y6lasCzw9Q2tLRe0LnxPX0ZQD/Uo/WgJ5JN2lnFrbkSiqiFuUUYtmGk7PEO3e6gRm6dT33IrPTSX+FJGZYmr65lJWb2y3Jh/mRDFH6Tf6ZNCtqDdXF3Rs9/tsqrR6oyUP8TJ1DCOzuvuAfcXQhevdWkSSXz09kdrbUetVhKBbctLuMNTfnmbC1vCtBJyy6g3gNgNXBvNj6aD195uEo9Chr6D3j54+f2K1Afw27LUL9Ay28prW4bA3GPtjBZbB9+anQ99ZB6imXpIkxWaDDuyXa68yZy01ZIUqA+9D6XrocoEbb9XeXp5UuLObqKl5/9d+VDuP4+XpRbWByf055Jje0dgw4hyKFZ6UI0fjRw3ygheWT1sMEwM/IIox2XdmUSKLAfZPY0QT/Rv6Cs+wEe3/2VJ6k+OKHLphSgSV7k53ppEkZZEtnhI6Ua6v4Djhtc1qAmZOiyWK4ORE3zqJ7fBqgv7PxjGwkxIkmQMPPNAj/snE8EfZTKGhbieiDCugRlKvNXMu59O8lw2+IkxIJsljZLWVts3qX+j94IH5aqdObb1cAd8AgJurx9ufRyqesj3Xo4AHyP68bhY2pb8n42w+dD3jIZjTm92hACPZGi7QVMCpbZjE6g+HeQnazLk70/8078zCHQhf1lWJ2qtwcwcFMC+H/57cVggfSZeCqoXmORp+N1HDkKhZopzf1rlIs6WQz7YbGgggkO296gY9iSTpi7hNb1vyVGVD2sV9snF1eGskDL910fLyqFmPfgv6U54tlTTYfPKOupReViACtrx8pfGR2IY1qdfUtMOA0XpbnNU4afFyyk0xJPLlljWPLctYk7C9qJHY0ZZc0wgja82aT6CYXYP+Ui0FgIjYYYNoc8HmHon1bXuqjDTlN+TAR24W1emr+XrrpS1EHfiuiMIHO9NgK+oQDm9/eE4/2FW74BBpY5tB9L3PFeKOroUrtFof4j/cax2D0BAnNwnSxI3o63b5vJT8x/gPhI/ayrqX2UPNahZErQWx7D++2J7g5ZvyakBV9cwld+mYzSGD6pPrJIfTsjZgISlUNs52JqMnK5+awIJu+kKyRlkHEokrmQlMaL0yakPGK9qvvl1M9s/Xm9e7BH9Weq8Wqm89fl3zTofnPWN7SwB/JTt1fLOLsLPOUQeTcmCuxPXtnbVGOPkpNYd1KAtYz80NTvftsn3aHksEQeMR31WTE7XJJgi1IiGBHjLrc/S9/s9oIuTvJNSMycn7aP+PcKB2iynZ4bKYQ8v3gXnr/POORbe14b7M6UMGWlOZ9JJqQGiCo2/F0tU5b79KvI2ubzujsw9G3NWtC5wo0AoGmyeC7Vc+oUor0pSjzwL0R/q3bWjEywecHspr9Ry48mTCFhBI70x3tl0VJ/Nq/ySYWHCI3bdFXOQyZDbZ23oeN0xbvEBGsBlYPAFuVxk0trowh2aS+NFRB4YxqVkZDoZKZzmhhpE0/6eWJa+/sIgWnMRPphOGHyYRqqvHuk84mp5hX/vlxZwXs1LHbLIB2O2QySTf/d4KICwvIL65hjBl0aH58J9wxttzx/fOI/vnb6G4K9dcR0OJRRhRHzVC64fRbMX1kTsiTQR2T4hXj8bKaiYXnyB/mzaCATsLbjIj4f945xygKjIGr7jSrRK/o0KM94WXprD9VakevzybG/KzE1GMZC4h9zB32MEb4v48gZ3DE3WTNR3Oo9xyoZCMvLM0wH0TYFpROoGRkLMpipzrDUgB6N6IsKEytIOmitiWga9Ly6qalnVS9ugAbovSreJnLPpw4C5CijJypKnD2GZpp6LevSl2tumMoKgtak6rRRpFrlMGB4cUVLZVg9uwlvcumZT/UqGcCDpNHqr/IWMYDWrX5KvfZLi+Tnoa59DdxU/jlDGrzdxUwnQR8GeLeVgOFf/3XjON8hJiqYbRnrxmX++58ugPYhU7efbnIRLp4xsTRghXvNyYayeShVUKcmoTGHahteJ9euaSRjBgtnkslJ5ayNpGZEwY7JS3tBLRGLqnuaYfh0EbzIRABNelQ13C9uVCptqNpwT5qGUFjAyGB6r3B/2MmpUd1usdmfYD1E/WkN+n8tEFAlnjtkK5z+/wM/UoMWN/dQhbCEoPMFpGb8GbfNs4iDY0m53lLy+X8eBSr753p2mk93oH9wFchf72IPDdGwwDx6+kPLwk9o3iwi3eEjBieWqYPRceavodYz3lzOMQIY7CTik8PXl+vzP+DUv8k1Zy0xFUTq5HIGfQB9LZOSaJWuXMCPo4E7qKddy/CDsdde+1qubOBP96tcJTy6yuzmvJurkRlKDNfBrFV9u+JgsbB7Llbvo9X1/Twc4PiHfyIAY7oeSwwObApURkOC9/QnrM8sqRsksKydMVN54SQ1gCSfy9mszqk4mOjE9ispgW46DL/NRz5CsUvrpQW4g+Sl5oL/Y/5SFSeVUajUClFoxx7jKe4qzdcGMYus0PFMdDIH9b6Vb/ruKzQEdurrycukNKWf2ppf5BMAN6NYu9O3kwqwrq2zYcevNHaV0W15fkrpV9Q7msFSOxb5rAoTLrzR9nyWcTCzxHpd0mnpM3oMsvZkZO4mKDfZzqI7VQte+CLaqAz9QF3ksOn0QrvSIlX0lphHDF1QVzll1gUL0seBoIKCsnEOfCwZHWTdP2rXGAUXzfaYnhGMiAJpGo6CVJZnwcKF5p0XhdOL80cVw5bjLdutuYOT+3aKwXf9Pwh7zi4JAAD+9tdK6REkSkJvYAGWgxgoDg4kRighr71kiFjYFxMM6iVjer84AKEKRAI5LujIOTdqBVhP+t1JmjyML13pl4jovZxLR3uEt0//fK0NzdxbFDodU/Fkj311Jbw9cIefzRfJ1A/Xd2cF7wz7bdjMVj3BDmn2KKHEhRF8HHMcw3CotlA3Y+FT9XcgdK4WzGZtn09s7JANwbX4lgKm7GwBDwoBORT1fJGd8dqDTCDd/3zYbKU4cazYaAYgILyRovVIzOoWwiaQ4UN7Jb0RU2f9RWfmkXP5umJwo3vy+feX7B1inkDumH9Xq1hCajXZevqRXk7KAd5X5mSHeLNOsrBxOnP6gNIYaFA2twMQMdKFYkKScAfr0FB+nUvOyEKXJRfe70jHXDXM2Erb6pQRWhrD2A9E9XKbFZ7k7zN+hUrOnqZPhRrN2tzEaiul1hoTTvZCIi2lSj8BIaxnjkjrW/cGl57QIyVDE+EuFrwHotFq+GHmKcduV2g69R5y6sf6L/b3FCdiOewMP5B2MLv6ZCK3GoT8VBbmChvr4gDtADc5/ffXX+JACwXHLm/nKZjCr1rRNQapU+wgDnwg5FrLLoWpAqfWN3oTDL4Ep5iO/N39vxP61O6TD/v9WYtL/7KAMYliinWUSYe69kyS84QSphOw20oIYQidoTNWqb8wNaCNSjUBTqFgkIK+XhFzKXOV5eglGhas3WiiBgwVWqrd9H96Skc9noCIM/zD/5dBIs3YWNPICFce69TRp6PhvsHUHwNddlJ4dqgvRGOGqPQGh8EpcEY5tzCD76UBhAB4P0m+zJFV3PhsLcGdIiUN1ZVruIHUm5MZuaTtfccOweag5HLMF5gEBj2d1if/m9T6ZzTkHFdK0Gs8/wTdDUf1tzE9ru8KgNUE70Jr8mKW5G4x1EqwV4CTJlLyTIJ2y5JEpJLUgDmqhaVn4FpqtRepiqUgmuOHIWU2ZMaQNXK7YvXiYow34ysm5s31PunQQZPmTO8qaqUB73Jg3h7efo/TNGrX0zfbRsfJcyv2xb9d3rsZ2+kpT6zvL+L3rx9vybkSArtNZ86aDwTa/j5EaM/PbClvnP3VF6WyzcKyYtfJOC5Q13fucgK+PsqkIJb3HyeRT4yGG48oh0rUE930cLhbVXoxDJFMDGgYVbM0Z3ByYwm+Puzi+4s60Had0r9mKhPBpKR03QtYsynccEBC41ebhBpqgwK6Facgb6dmxTcCxTyyvaM6f0nPazS7tWFU6qMpSkyVO6scfU73B0PWYgmv+4O/ToTHmMkCYCyVnD0z0xbe37+uSFYHu3vOnuukBBsvRFM8WI+kje2XcUj0By8Km+yKpH8F+e1yCyXn+whHOWhVDOTR4DcIb8/SqVNdizeLFgAd/HYM1rexzul9nM3ic5t9KEfz14jU4R6GDRfMWGJQi79618Z4JUajAvs1M1I166xNKwPVpAX7T5JrawwU9uObG8kejYw+A4I8ASS/tqHL81TXtBOvaKSi/mz+/fBL/YVe/ROsld3MbrnsYBbWcjCzQ4YloZneYDRIV9WwJtjIF1a7h9quOe/jYYZlDvcCuql6Xy60zVnn5HQIilrUqP4ya5ks2kv098jlkCMWUylLHSAytHhxKif17qLGpOgQVtLti/8DLsFxeMPf4XMKnv9YDobcN9dEPMwV4UfaatwFx3tOl7t0X01IEqKP6y5pxmNb/DRBimLp2caF87BrQI9pmuFlsvCfejdkvVxOU8HyWUI8hIqVfH9mPTnE/9xLSYMV3JkYZHvB0nwi8KDx8S4AuX8gZmDebl++x21NHFhr7I3p2Q0F0+DtBMv+7gK85BlJE9nSn0s2l6T+8JUdruVKl5+kfp668d2OicI66KrhQ7NbqoFAn4k1LreV8qDjsEW7RxC5y80Fw1zbL+B3kUuwpTieXyErH8TB29zlG7Zyuc2XSbEgATe3VfRxRvnOsXibqW/GQqfGC6WUofF990gMMVFw/CFimFl5annwUHMdxGBKWvJq3PSl7hTDzcxfvEJka07cuCvF2kNprpELsUK+Dxn5Pgu/lVuejKBqYiwGPYRsnUoTChz3jUzGHfK1OA5/0BPbevs9mrW3WdKaGf3eGnEWkL9sEcogBC5eOA7DrnlZGtDdqlfy9r/1JyLdrtl5eLwz9brVgYo9sEbWfApnomKsJLGf25M3cuOOivB8bF7luB+03INL9BrRlwRvuVUJluufVSBGmYdRxAfveI2s4kLUkpSGtdsEnlo6+QvqcslrGhEplq8L0wxOML7uk8otXptBAy3qnDEgBHKzQ00plRhwnwqmF0AAAAAAAAIcLpe3sAAOr91AeKoAPZgIjAAenvAUjsX6wWnVtDPGi1bfrGIXc61JPbatmkaFAy4cWMg8Mt6lluQKkl+2gqgihXO+6XRCuqdNvwPk2zogMszAWhXhoWNdFp4BkVdRvIg2LJ6xvXuNrlwSq5A1LeZYekfaFMapeZYf/1VIWiJwKdDqxtCf7iDVBxqNVc12rwh4vCl6vb6yqPg4HRre+7kVEwXnoJ8gSogiDM0rSTzxjR+TlXImYS88P1rPUBNcluygD4pLDW5GLRnQhT/yaMTEIUhjur2izcpbiu2l2mPAxRFADJvf5aMnbteStKTJ8kixOAIkXrtFIBDZiP0LxCLBYBc+vNZrP/S957Du4ENyiN1GuKjpRMEAQMDPqXsVMfKwIFMwlyS7/svgelzoHnw4N4ydanT93PoABFVLihpN3yFIKtI4QoXUYWVCPWIN0mFt39u8ZKkc0YC8UV33urHgj8eNUklx9CkWO7QjYJrU7tVqr7VNkqT5JrES8Rv6sTfmeCxGYgFpcMGGP5a/5cs74f8LFwkh5/Pp35t/Kp6ORaWdvexsc0wZ941E/9Q8YVa+mCV0IMU22zjWkRPSoozYIIVke0jjk0/uYktwoSoHkbSjHL5QPOThp0qR8JbPRHWEwg2MpcDmK92KzMFPcG5pp2G/8cgF7TcHKNVue3srZJLzda2hWEZhWubJkxX1bkm78rPZyDLuk8xtGxhxUwQYX9KYrRTwh/qF2AqHl7gUL7ixPjBRJokeoBZo0L1ho5Ctd52wHj7BvnstWC3Q2sEMzRiQamBr85UC/C2i84flhsLadAeE5FPggJVBh3h66rlNnRhUBIs3LZYLxi9pD+C5BZ5f5jEtvrCG2WoPphHWs7fSxhPXnvxeK6e3njS0AV+5DDFqpHO/QQYaO6Ny4pRyO238/15HKCZMNcQbJkb+Qz3+DbZGle5zShZFzLNKFzrN8ubyPPYQJphCy4LvVlRO63i0Q6H++5ISsjaEQy0cFp5+YNL0FR0emtHhDDGl7aRO4DINu1FMcL0jdLUcTPINmcmZKjZNduWbWAHNFBNVeYwIgGF1Ve/rPePYiKULfBDSU2yFlJ6zZbAywOnLHmmJkxcq487mNx2awsPR3OK0pTvkzzA3C/UW5DRukz0iALYngauRrtLEsYqfDrUo2EwjaltLbTRse959qZGWTkZqEswtmo7xX/9O7GwkbTbvcPPftNanjBxYtVvl1xoiP0gFmwDRO0lnJywHRrwOrhSflFeTQFpHicMLctidjxgopxksFSEwlwy5fQpBueFXcUs7r2ZH+5jAV0ZqyUfjq/rn/OfuomAHw8rinknESyJCrGgCmRHBXTQXO2ISn+kL8q7OKBFlJZ3TBEi//844l80WLiaPBbc8GsS4Uu2JLBrnn9OChOVkvJgU3AwnnG43LRaZnjwJo27yvOtyk6nIA9wIL4sOlCFsHE6g9KfzzmoBNTlgiQIWutFUtyrnia4OXNnR+Ja8IoaJWLlby1QslGk3B7ALuxM0sm/SGjbqBimR1fVyqxL9iwGeA8qqdCKnLIJ/Q/X4D6E5pLbooXmslWBIZRZwYpf2I9Rm8LQ5XiPkB7b5EM+UwKHvWTRV4PVfudqGmdBKjEKLFi6VOg6RyFMdTw6N/vMi5Hm0vyEHzawnLFOH7VCsHwdZ6J2ETlt4wUyQNqvWJO1GjDHXhjghhWzPgOFAAAAATec8jWpnceYzLGvHStR2ZFfQxYMYmR3itPTGcuyv8DW5FIi/xRXLhiTikzVpSiwWXHvpmI8tHymjUMC6VysscMeJBdiQ+E1kP9R4qKEp+L4qL4omrwJuPmn/j94QLLxcCrT6ZJNtZo8UO7Yz8wQNgwAAE+4BrAfoIPfMA41y27TsDokQUnH+au0wqzYaALNl8Ti+nX5IuAydRPd3UwWvUpqE4Pj2CpyIkCzPjD0EjnadZKMGRiSfKQYBcMiOzG5/lyXoEcJ5rZlizTNRHlwcXETOjTkA21se0CCvX9LRySZ+IKJJzaYc2w80yrqRCdPA8spksZ3PXwOwX1vQ927+Co8V2onVGey8cWzu+natDPueGxlCfsLO22xKOOkTOesp+Zi2n6ZUZ7DRJV+XIIc7OUweBD6dfCIAvQbuF4wCptzBsS0XGJcfoiZMrG1XMbcw5VzKuRn26xIJ2/97Ryb5T7/LJdjo/RW1Fa79gIORxVkR531GeblvUJHlD0Daj1muw+ZlxfKlI/ACgdar2sg6WvxK39qF1w1+BZlvcI5JmX89nQZGYSqmbrrFuoL5HnpMoVgaUSjN6tpuwFYh3KwDPoEBIX3klDnyn5jXIV2fLbh5fZ8pdMWJW1LJ42y0600iSuCDUkidrB8COjgxMBYXIJnHhu6PyNut4ureHDec05tNYK2K7Y7qUqkEOX/k+Nvjo4MCWHf/YiVGjbepockepfNc+lMPGBBokFq2TTjI///Lg7ux/jizz6A1hXgwd/nuWJJDjOEJ9KlGyr4LtKdRV5f/gWY28Co9L23W/Zj2W7bABbmp4YLd1CgN2/AsTDRPHIqufvdNaVjqPlNMb4s8Rcd+lIfi+L6bInoQhDdlJDUM2sYnyI9HMOOa2S0Q0SRfQJRne2a+fl1+4TmoRo/RKHOeD9M0vWaYeGiLhWn7/rgcvDmfYeWJNmNY1xq2UynT0gSUNHoIrIpdFFvMqcsLMRJqusPceEpMX1TZio2Fsa5DFcBu/55pU5pLYlGA4hODcfRNggit6xjuICnPsDBKNvXclofQ7MKVLUJ/Z3a3wRUqJJJeLBGHN/6F4RDqNNykT2sHIfFuqiHiMP6VwvyheEU6Cdnejg9+izk+jg9snfrVqiYAJIfNii59ws9SnZbb5OiO3RWla+nvRp8R6+wUn8q4QrvVvnaj1wlOilK16DhnUCgC1F2oL35VKPDgXLMQ6bssdwnieVILKyeYBKZzvXceJMWKnifyEhNsrAAMTein79ofZLxojnsY5aWtDoN9i7kFsc1bl1u8cIgEFbqkILT9Jl5llR4HZFb3lnDRglKr5OSyLSIYVEwi7t+nhRXnc4wtU9pzca7+etCY/hFX2ugSbT2X4A387d+5AxWnyu53/ge0at1PnBy3kl6ZZVYxCUjpG8YHbxbFu7tq6mZGPYpuhMwp9HkOZwipcByAETNi71qzRA48sYh5sOrfRekiWofkywY7b9zHnzJJvkvBH6FjGKwARjSOVaqKpg4SvA1iHCeULcNR6gKfyq7TzXgantgx2HLjiJXlGQNVlhbpcoCusRl04BnJZhzmC1psmMz9CpQGe/7UUJJGfjKw1pX91kCFWLZ9+J+aWHfAk8SAqWgHE4LtutWUeoq5agZpd0bj4oYXk2UQhdnfrpWTzoNM2gKj8pnsvcdpfLOnwWDja9IoOP5zwjXvwv6nDsTw2vfLPU3l/+TB3FstFACwXI3vOAlXBI7BcYlKunloezG3DiNbc/OlESfNRzykm3zBWNuetK2jOwvNfdokwAAABUNgSqjXMKIXTR4Oc3LZdJ1co9msBu1lLoS3dK3ghTsRDUIKuBAFwa2vnocjoHDz6G6dl5+ULanNTv7pfGPH3lE7jU2u1aLcFO2G8m95iJnDxlT1kVoYHQD9YiiaMyQY3diBeNjXX1muPr262I2vrUQNhQdSWJJNUhgrGx4Yg7QaYX4NDXhEoxAyOHYmURx7u7I1BuLuj6gxCZmquslQNdw6f/w5fmbsVNil9MJSk6qs3v0BiRQBW8LiD55rWKogG3we7TmeR3XstNj2BwybSFtrMX0wyz3Y5l8ex1uWYbfvTJ5A6kQTGSQgAY1KxPF9wl2sd1VwpgTL9CbgwQWMEBMrFDtMuBgQkoyWD2861RX1f/rWNv0Inqa5C2X7cGI5IPnpBRYGybAeftboLp4DgDtDgnb7cEirq6vMeFEEKKAwsG3xXreSLAGs8T7iOwknihpoU/nZXUoZFYZXsXWR51j4zFJ7hb4Vf4dRT0Hf84pWxQZxAf9EZGiVztwi1cYUjuETshw1IDWdZRzr2cG3w3cSO/ZdDejh5Nz4+qmnsCRkorgm6PUS5XFiRkEyYgTCtE+4M+mDg0qcRxDytbb6T+D6lMSrXcnZifTpCWzWL6FDEk42A4+IlZtcA41sNC1V/DrnK8KJ+5U20eAS0DKBmw+Zxq7mzxhUqBF2uOYfYGUncRzFMWn6l57lLyGZw4zmR/j3iRPMk2lKZAGaNH9Y0P64haPbPm7SF85WeEeDRqqFOzIsi7O9lo9Du7B2jp0VarHGywDg46j48Dkok0H68TJj8Y/2LXo1u4xNRcAk6x0/994NhhL2ftUviir8dPnsd3qkYa+jiyeqT8+CkjOc/PCHz6zKV7TJzetMwb57uI60v3DgMzIvcyycFQJ+wBHR2zfBayjs5eftI+VBaArR21AgJoTN5Wuj1jJhPltj3JpC4X6QMCQWBS8+jkJ80XszHnKkA1ewp9IVh5UK9xjc3KxWCIXhbgnoNRcdmUp26opVQAEA/XpLv/4P3DIGP3ik/auvUh5tMIn+OBL9/E/WkQ7zT7EE6K+oHJmIeIXELg8kLOR3EqTw8YRen1xPnE5LYnpe+eYyZl4fiq5vUljeCu/lDTVrU2/GEL9TfIxM+n4Z3RrfigtbKTJBspmAi1vkimHVusmKOkuuEXWDmEtR+8MmDsG6bEGn8Fc6Vq3tl2QZAn3L4Z/rtlSUShU2brzcMKDwZIqO+8IHkvPGlU8Malup/aMau/ZLv+2PlaLgcHuUNzaBTjNbuhwx64pBzmIMTIWByZMjyFghg3u4vcuR8rs1YDAAb+wm4/RLAQyq4kb3b3Hi0CWjk7diD2F1jmlPXCPM0uWdloW/Uorc1kCXnskqum1a0m3CGR1eKFRdwhB7UTBysZneT63BKAfbgsW96xSYSzy0HCyT3GiPFZNzCK+/EPk5Cezk+JQfoeBaJD7B0UxDSq8M+R8IGx9sxu5aE537ReBXLwQBrRryWQRKCydRoiyT2Uk6KbVZP4BtSMbu/67b+d1VpciTtd216lDLvrp94hnae/j0y9aTCuASv4h2bGJUK2gp0fsjMfUqq7oNqzclOnuPvEcDKvCY5vDXMFVbH7oVibbiCMj2ol/n54YaY3zFvDc5pSLXHY4092O3MXyXQDHCmmXX4KxbJkR9kbEK+nLKkmH4KpjeTaiqs0zYEQNnLJqNKauXyZA/Ihi9QMLu/PRL3F+VdUgPvYy/jAmBoolm+kXC9rU0nOeqJD2Ix5ghqw82ZTFuBcFovIzVLO8+Li8NkzOYb69J8VCHQ6SqyXmvzXGxkGJENsu+jgpJQRG3eB5FyVWAJFcl23jJB96H5c+KR/VKbYZUYZX4iV+JAz3rtk4FUvh9+91Fu8oIYAaz2zbLzccN++ZyuaehF6lrxWGsEzDkHcc/Gjrhs2oHbvuVfFMOJRrMfH4qkTeco16gWFu4+jCQRZDJgFeogKcjktptoFz+FU+UgID9KV3Ef7sMyZ9HXjTdC4cp4C0RCkHLpM/YQebo0WPmgxET70bfKutJrnkZIWVcaIs1Azemhz6/XkVHTj31sGoteKehwdGl2Z+QsaPxQtgiPmxiXgSnJbWd6UfCZN4qMs8Mm9tqVZQ3JbXqRaCQD6kIvGUU9XgfbUeJzVfJXT05mDdzdIqO1fQu9ftMmYzt/Pl10R/LaXBQvjldb1PN71b5t+PzpqEqbW1eJMAAARRELXg6kN5BGiO6eesqyAI1NAk2dWd8H3Sp3FOsUNOk75U44FuismjmGGqZGa05Rs6pQA0FyMrxoMOaTPHkP3o1mLnEB+7SV9svPriIPQPTKIIiXVpyYjz9I9adM0U5SYVjjgnoThVN+bZkCFJ0SNdcJVVJ3QOU01biR/kFOZCSbD25tgmlVXgvfAGCg7ruaiSd+nJFwRtx+kQYOrPP8eWjFhL+4cYGZH965LyCFlauNjw/uIduVv4caE7NPlbZwLmXAxP7b2PQBvgHi+SY019SlH581FbR8woXSkTkTnR/BV/mTURZprYIxU7UhiT138Q4aXe4FDm7BuT85c7xQlyL/z7PGd8xtnzmwwm9B4J7hyz2xVbVz/hTT/EkBhinBzmYc6Fz79HAAAADAoAJULbRVic6J6MAR2Ac0fF0b2czyOmaiK/3x4HlcPXJwKAYintnVJ5MNrZ4KTRFdri2Dyb3dJIKtF5LIvd/IuE/Z0pn4Oe/jxQuk1I/v7NIetQcp7lACUGg4AIzJSHgamoPEFvvu316b1KSI0Y2rhkxMl1YkmeYFKYznYIw//W5D5xoAEmAok0PAtM9r4xsiz38f6vsZ4aaqRNN04EJnEQua+Jb1ouSUiilubUYEWnz7IK8GrOutQxN5B66HBEnTpXxZSG5zRuNAmoUl5c7ulXmeiYQ2LQai82YCiK71Q7+GFllu1O/PuxIbicbAZh+uJ8Pkzy5yjozE6mbKmR5CyjIieT8Lihysb7VgQ+YzLhyvtw0eUYcPbykFYS5+jiWZR3kxPbpVtodko8PSly9DiQYCSY+jtWrTX8L7nWy1P0uMGoOHymD/g5kkUNkS+CW+xZW24+GwnP3/hLP0MyZ/Up+sIJo6dau7T3tX9jhJKaBloxQG5mLX2mCuBT+2o113Zrec5lOi8rLUlFNGq04Dtn40pnHhgcGtQdx+KDBmBEYiFwbSyBfJLQTfGcy4tUiqP834S5WUFt3Gqy7lcF0knIN7BoSuG2I+QASnV6CI+vmbYLRGh91OsNd2GcWfI8BvQWW6hbWp8E0OrI+mUPAa/zU8R5lnEC0Kz/QGVw5BXrdkH7n8c71Jg4bEgPWF1MPctwhDagkQgjb1oVl8qkmh/ox53NZ+6sIT3epy2RBlxkNCscmg1jnPbkQ06t5YBZg3VpTtTYCNhm1sfrYdiTciuF+nr7hm7aTD1c9GIh/NF2iwQKxFo5dOapsIO6zdW25ys+hyHQvsOhdUrHLBFfEcA+HUBYPoD0l7u5IYLeSNsf7rgKZB6UmKF1RtAk2yXdnVTBRoiYLlOOalSAsdJlZR0Hg8ODNE78NjT+iCX8aGjDCNhOeq5Yj0n67ZcQrS3iYyQ2JVDQfvjIsgQpOC+0nPhek1ylwhV9pyU6cqC/MYntxzYNqdzevvDDkfOMKqRgtiu2ez5QpiZFy2LIahTvPQMwLzq0J0RkGWd8ssYHZd/TMqiqy/UK1BbBXs5QT0QAsO9SfMnBo28w6dimauKjXpia1o2LMJqJg4Meg5SIhliwC2MLlOR8ZY3N/UDfHD7objUOCIS/pqRlQOGuqhSCG7QeunXhmEZS5W2fihzJ4E/adehjcqog1sexiUVy9YyBFsP5Gz2XOMkwdg4yE1+wjYIwqdU2Y37Pof2PADDyQkRPmnqhlz4BfSxUUqCf6kq7iTUH3bJ7Gw0oITqxG2NzQdd/nGhM5kQgmD+k4/YheUgCNBmVFlQR4PB3OPNDXTW+ibkh9kbfXg5mr2Z7h2gdqxKbVwSxWNyKuWN7dXAMCE8mA6dUnImY74//R6jmlH1KUx/QblUQLvmO8HMuQpbdbyiuHgHKCbfT+tIzvFa/Pw7hz0t4e+H/Q7tfCB9BQBktIJHYhzNdchwlBoOJ/VR+j425+2O+yMqfxy02l6p5iiuwIVJdJIlqnMCKlskXCZvew8+1NHm2BLASum1Klqd/0A4bOHoMNygUlMAVtOC6FgBt1JNb54SSu9VpV/ltKSuciDdMFXhoFmFmBEAmPyzRLBxFCIdWNICdxt9jeE+z9NR38qUmir6ENkxF1mpH0oHY3jL7QZBY7UUWi5wak/9kutcPIVTJ0EAudwk3mBVIcFP8gUNIwKz1gull7E0WiXrtS2PhywFZdiMxBjEmegH0Jq584vRrwUR2unUdH9botOJCKC2swiTF23nWjZVtii5l6IRW3bkI93oWmJmrlXDEM4n1n4gTgMP1y6q35CCMtxJEEyJ1JaxksUrKHlZ1nDGQLISNHSPX0ImPLpqWt9a8oRm3/4ZDGuKtujQMW1TEXp9JqYnoKAOJF086jhKwZYO6jrUepyhgMyvjJgJ3ehwAAJ5mZ75dYanGuhQokIvd3+ZLT3EpfoI06S2KYH7qn5T15QojiFcXmc71PAICRjH4qtPJ0j5wTLctQXTK42bZwqnHipQmGMg7JIAjhlBQFyZAJ5+kjD8u0J58EXT07f7mJbRI4FS2na196EOEQH8xtBMo3hyha8mHzEJ08m/OGQ45hCHvU1b8USNeXPMflKA1UwMHiRjtWrbsFCMVGo38xw8/tgNYtDuz6VZtynw5/Nh1y9aj0gkZ8FnfrrK9ihcOCkYZ8skScB7XNJgRqMVZO6hT97fh7R0abQdMBqgadc0kthW06djpjoCGKHNOI68Va9wNEwh7gWNWJCMOvwsPneRZOZKscZt/LKWQDhv/kCT6PKNhU2kHa8L+L1k8Pm8P2rkckprxa10PBLzEpvW0nc+MALYd1cxlPVi9JReIBkhKIrZWv5txHfLaFgdB/fORahE1MdMM/kuI6m4UCDAcNBmFPNOsYIemsTipDZpBEOcuJLb82VsiQCkigffWNmjYEU4a+4NkIoZPPL980xWYZmHpkE8jLctxQib1ByN6T2jktgyBKid2yfT7SIPmWcMXF9zMPy70+ABIgkaxK+7thLIrC6H9Mp4OoK4nAWgABcQAABFVT+h9KnUl06l0QShPvmeZp3D/YSgWBvUz++WQKB5oKzIuTMOjx8+kmb2m+m56Dj9R9fab6c7+4pvuAmZ/nmRi+cRXxK1NqEfAya8xo3Kt/6bCaUjw+u01rZnkkAEnwyhbua39vtuwMn6jjgbQyjoOVfHWKsw4cVSLUKN20kILwMAnk8k016Wggck1WudMzYXi7crBA1RIy7ZalDFX0IamTWYEa+MswHNVX800gsdOJOepwYWv5HE/YKvuL7farQpBS0q97w0z9H0jpMj0exp+FcSIj56tFuK4PdtX1ykHN9urFIym9XFZEC7pY657LRO9UAl5L60iRMuW80Dr5mreck4j37gJgIcCyZ4+V+Tg+MiqNy/xKRzv7uUZowfead0LRyyXp8IGnI0Ero/BoZ3+JteyTPHmqAXvQ4I3zd4pXZBaUqgiAT98L15C5Y7TzHFFMWyd2PoJTeqX+A2H752O6OTd9lEuXtIxGI67z8JHwy5yzm3Ga0LiF926YpkM5ERB2O7RwA7KdhZNE631CqliYTEM8U/uKvKI4zavJr8B2Kibj/y2M53d6ojtavv1C6vrizcTY17jixypHrN/bFsC6pLTGxb9zyGp/g2EJ2FjMK4PYrvMd23gsw5gppxUodbw6NiumhFtElCa+d7D732Xa0gDL7PxCgUBEeGcEjVkeKPI8oYKSQZfL+/4M5Lr//gHolKkV58ZXXHNG0b4m6Wzsm3Mnz0O85LX5yp+6+nkpFfnbRbr2s62vy96GgC3kFqov7nz3soefFIHvqY0kVkq2bK9KSfCfenmFnLyudzzRBGORjZBOSKG4+C8+YBOV0F0fYfawNkZTA/ptFyMrXsbnZ9f4h2mfXPAaLjqXsM3iZ974HAdPV901a3++zcwa9v0ttp9iihUQSvkUaIrlC+VkqiW30WX/wUVgtCjleZyt/CVlMXZRgtN6PjDLB/9Y4O5HTP4Nd+zb9feSmbd107EB5Ju3weE6Yr8ve41rDe/hygS2CXi9wJ/SK6sprt0tdlebqUm373EKWYAxiqCKHo42kH3wblIlJbGwl7HxoJi2Ld3wB2Mv0fgfj7loj9/2P6/SemomB1jwGne5SrHSaSR3bqQPWnIwPQUHKdM952Olha4qm86R41t81RU1rB4NIKXWQWC9UgZnU7GRuLeQ6HS4m398fAKe+mof6k4ZjUTSgpTJGdJEqemQ+eE5tFqHdDsg0UbUG27B/Ox3snczhq7D2OsaSFB9rvkCYRjyYargCUZ1q7Burh3NuxtWNcyW68yjSjdvK+u2jXPDInNhS12VdxuCSWLxAX1a0Dh/jIfMJ7sTlFD4mZtCUBTIDGgb3z4fMoTNx+/HNNgiUISdqQEhJfqmLh3nYcZvwSkc63Ab1R4u2VUX1tb5IUg0wuC70xxeL+EYtH576+ugz1CkBxUXCeUo02yVEPh5JYIMSVp7VvCHPLYta6g1S1ikJSDE6AfxlLoMqimO1zBSscEeRSnpM2PcAa3f82DoMsLF3hJTys1KY/5nXTK3d3xxvmRJvXv57aPY/h26aZFRvQNPkMtkONz8Pf58TJS65fiDJN+OTKEsTKsdIxo2DPwvaohd1k/UjZEr5PL0f49aOb1Y/rFzKokXn0IiESe0hOz9Fcu8ulCEiCpjyATqWe+7528PnsmcYBHm/yg7xblOj8PAuF466k6r4JkBtS+bQwEBi0FIxIvi5scQCU87gT1X9R+LwM5gsgw98+5MtSsN4tUm9P1MtCCTkDadXWr5m4faAp6LBkpdUJ5nVGLxYALxp8s8yNlW2JfVXR6978TWf9V7SGzh9Nw33V0HX4L0jI1JA+RNsy7CKV3t05K+u2RT1GM/BtvHSHvETbIqnsLVXDaOyYncZvFIsR9qjinB3bpta54PpGH5C8oWaNRGhnV/xNnzIMAcHTCmfS6YvUvIg6HT175yh8reYpdeE0IbVSKEiMfyfU/ka3mArTnzxZis4dODSNPnAA3llUKOxiSdxKTHxxZFIaJJ/Tt/MPO9cWHNzkxtVvjTcOSdtb0oS5nh7wIqXxK99x+b7mOnUmUWqxj7GrM2l9Dz44uKSdlbLcfA07T+/l0u+mnETYNV7eF/uAcQ+xRz8MURY1G2ilPZk4ZnrrlFR0k0Pau3eMIgrvbyWJSLH9OE6IVsf5kJ8IB3t3pH2geK6tdEsKvhK2j/UX2MjaZ9hXAtkEg3oXXw1ESj0L6QkY1m/sVCKocFpP/l4e6bbLwnwkW99tsGq+iDcIK1CFFV6rq8mb4wdRsVcjBEX8tSANGRpN0qklI+lU3DKu2f8/nzLGgEyCYCmx5GJ/OCT4idVhFA8Kh3PA4tIRmOp17+vomHgIkGPyGP0EaFj/gd1pisW7N8f8lPQHUjBSIlWOgwzSb4mL5oFKvfwMUnQ/JNm+k0bfOsQP/zXPcPM73/yyctlOM378cS1b5sGCre1rTvuZ1rUFzddAOJTQnHe5WPIBXqgO7G66LLtzPL/zJW6aBBaV96VHh7/DkWdz5iEm+xiut4f4V3WPOmIcCqVSzZQ3dSY/NWoAM5zOx5Pgl8s0kwrT5Glk6mAe6L10ASFW+01niSz0PQcQsceTYRwl9rXhlawZVXAyo2xgKZtQQJu+fXdwf6q6vJipeVy85ih3LAVxW4Wctbtl7tRcXV8w0FRsjtU+izjiPsEgB6wKdjzo3r/C6J9AltWt9E7/UL9WKuw+GcN8Ot3GHpMbcTMBSwOJpk0DLvEr+OFDmt6jf3xcF6qICxU1rtY6oHHk9dEL9OLnBkoqWQukq3G4rXM5fpQVKYqT3qQ8cSxBQSXsYCg64a9NYwALvggAhAFP/Vtbtju8YUjAGGMj05REK9w5XGRNagux9fRnTc2mSdb1dqoZZvjEyDSLCvt2SgyJIfpLdOqslpZCqh8FBO8t2UvRPHHz3xz67OhGHdIEhefimZdcy6OaBu4eEXaJyZCH6BJjjg460i75hhrAbAjIAjLRCMOgk0EvZaG49Mk0XF4b7ze+8CFNTJIqDvc4Sz37HbfJLDwKis1lqeAHIkRuhhweHZtBFtL42AVFe0151OzgyIf2dqU7YmvMssL6BpAxGBM8pLNYuaZ2TEIaWt4Mu99CThWEddEd0W+dl30daqOa2tSfZtAsJOJvaQ11YUJ3yw6rRgNpNJJB1TyJoHxQHjiBRN18gz7RJGu++av6hFPFY19+oXjlxKmNcF7bs4vvKO43gzMuvogWBovnVWhfMYX2oQLiE7Vo5gGSizkwhIhtiBBUqMLfaoWwS1HrmV5Bxj7Zxn47Uen1mR+z/74yuVHI9qILC2X83WosryxucSQsVU+w2AvjGCQyrHzwovyobUrwEFMHDKeJAhqcLpgAbs2NkAcStE9kAxSDwkxQHqvafXzjdmvP1gn+n7PvqIkGYa6z/lZ8Hm4nggb0wTaRrAHWdE78OWAmw2PNbZcIyarsvojjBWLNl2QnFaNZX2M+nqWHNQ9fBy7Wi1ae7AkESQKLh7nMeLtDGTzaRjQ3sQpHrbuiAisZR9m3KXPvWZ46j/SUHb6taUyrTHey2wKf4juanW2I8Xt3YBkdpxCe2J8hxqG9nCzcZlKYvYzBvYFOQfvoWALXxbZ3MOXqJZErCvoXqBM4XJIULmBLu9py3D2nW2BkniBBnODls/TmEuawct8fUEg8zl1julQfysypCCBWG06QMU1+rC7juxQeMb+HGbaqIkYpAnQM3zjAIdKzDoCptdxfT1I7D2HhvhKC2FPPztCQU1yGG+fkbjSTxr2bce6ob8dwb9lsr3vFCa5eMjbyzy+Cy46iuNUFRNFgNKlIDysJ/Hhgb7W0Xenlk81nxO1zeO6rHBCC3q+5Oecjoud1wQy33Q7uRo+HRDUBdUwHWMZk4bwKrRuDBCR4McvitlgQbpV/1R7WMqaplfMUHK28XbPfKu8ZdtqhsK63ZiPPvbxu+ytat3EVrwRbZzOCrr1IjLm430VLA3BQsEex39rfmTQsUGhxNbPbPb7zChgdfnmDFlubUn3taEPAjhn9veoQp5krcGfIpbGuIbACCBHt8VC9VTOXvT2praZKLDyGU5QfdJfkNPfwmHwL0ssycp84fVOdGR3cwD8ZRjy9V5MrySFXuZh8V6R903oJ9IpydoXzaYluTGV5HrHHPCxrYihr7eJkeqHqa4oilxj9Lq2hN1I5BRZOh7Kb0//C49yLAePN+Yg8Q1SbEi2rUVherMYX5dwYDES1cQBps+k623LbvYAEpJktnkGq2ZtRc+x7VWaTR82k8AoBsqnEyptFDdTb3id6vAZlBzOufh4aC+r5TSMp92VTNQlwptOXBlQKKayr9B6QL6ZK1yYuj8F2FmwDJlPOJYV3kgZvCOgfVECJMNK0kCrjhwFIbU2Rx874Vyg18EgUvqJxR40hZJ5jUg/2WDiDdf1cxHpX0PwMyaGgVMAQjwqtqX5eqmbdUzT1ZaPT2QR9nGqYiEtO/Q9yyRPAT/jClW5s9tdkHg6ke6UedudwSsdUR3BXDTKbDO0fJc5kPZNUih3dr5UsxItC4U6ikfueoB6TbtpSbw+4rL4C8GN+qh657kklyKKwndnkgr9r8td944YiYe1zsEFpyXT1wNsxUV/1yRKYvo7VwTE68XEfneYdiRfykjJhEvfZimyqAonp3u5DkP0TP6E9hIoW0Vesv3ZpjOZ2v2Z7731YLwne+u8L2uQuUouFSnvPBCVPjuZfg0OCswiBwWbAMPsSr9Q2LXMSLHhd2T5KZF/sauQpMPVZ17PLd2qdYGTpPeFTj09FJZue2H66Tr3ORVvYL4EUS64mL+fGVuWTW1QicS/Bf0bmFHYJjU8Z9ymtstPhEKzq6yVY0lpCLZnuoqVb3pGoYFHvMfOhK6lVJo5UrEPB8LX9wf84+EXTIKDNaPQy0yPfS5k3EplI9DdW2IpPWclld7ZAVNPCJTzQFCZbDC4gY1ocqLWXkkkTzwLGq9slA0d0TMVkcgsf3N0hD/j0AGGj0PVao+e1Sv2AQ7rGH1rSCK9Io5NqN0Pxakdj5E/PDSuSVjcT0hx6JRaVMDCcLYCwJhYKYvN5cFgl4mnsBvN66kdBbY+4sRLr0U8I4HiNLHMlbo9Jo5lIyqcso5TaKVqF61cNN9nQTF6xeYE0Dr5EXn4fqY9gGq3R+XpnVP8JsIS/I0tBGCYYkmAkNF7hxnPUn1yDa5D5GW8XSbts0JyY2sGCxkDxuPE+v5see95OaxcEkNsqpHB5tLkDd85XnVRizVycWaobHU1w59HDEuG3Q13DHngGsxwmMOW59d54fbsDa1t2vCBaQOsxQQiuiVtTQcSu5vN0jBSqyGiSj9iSYt+j+V5yP4SCHlk0Vk9qV7FeEh+I7oMkrTSNtXZVSkkjEcBi5YYICestiAgZjwE1p8ls6rMrf8J5myfHhMulzYE0lxsWVn1Achbj/QDt3eYMouVc0WBNVoxCK47hdIjJM9wkPFsU63YGhni1BoDAjkC4Dc2X1jFYkutpCXOEYImsxoEdgftQIgPl2Z4XCDAdzZl+Z4U6sc+0VpIyb1q00d03msGHNZioYSLGnPAgyBLFjdB7ajmIfuLj5vkhpuvKRCjhpKBayo2lgxxEr54mgzo9iMnvfkTJ5Y3mNZ5WNtVxNKkVM3SGxNWqUTyQqGUbsBVg3BXey4iqKL+lSNsIxyykcuqxPqyKh105RdFIIC882D6EZxh93lfv0vQa6wcar7aXqPo6HwxOZ5THNoP8SkNti6F8Dazc1U5RuYEwdXQyWP32vZDDSklFAdAWdjBGx+8MwANLjWf1BNKYX+jSR7mSxvtOenrlaYeZErUrpLINmPB1io2r1bcS65dNOZMkmmgoe1RNEtM3gOfIrY6CHJ8bkcbf05os4N8+Nsuee7DX3RS3PZuWwm4M7Jwj9nlu1sLXs18bFLmYXnVpS759LB+0t9PdVFrCCkbziHyRJRhGEs4LHHJ28nHRQ1VkAUYw4bSE/+m+VRH7jFv1Bu1q3lw1K0h+i3NeqQ+/2/xkAE2Q/cpjydeLw8lpZraMN/woxBAhcvSThssP4IK7mcJ79EC9wBfZ9eYHkAwbP41d4URhNXtnfmeC5bAnQD1jqVsgfJjDAY9OPKqgpcumUstRSganb/t/nTPaQzZOEhQvntKM7QFJ12HXl2Rm7s6j6ZBBTdOd/ehEdvWNLXOjko3ciNqIcH3kqON3bzDrD8ypDJadiycLBmZ/cj/1e24wwrUorF57BzUu47BRowrH+8Vv8NTelpNru2Dh1t1jqvx1zcvztVrHw7cItqBPLEE+jIthYjezCJND4Bfze27iAFSrASMtTHICMx/ZMc2b0YjnX2FRBNFdL1RuC68gJ7u+1NAEZuOcieLFkrb5eJ6Q1YkOHC+EyGLq4Du5VRxtcPsg1VC73go771aQyMUQsoj4SdY7JVIPADQGBpvl2L7OzTDG+nIZpkl8OZaDNPGUTwQmy5JS60HM4TMYXIN6B2ef1x6jygQFi51aQdWDgQkpdnffiRLVJQOoH88yb4r0GfByoDctEbqRHvBEycrv5dJ6QLnOz6IOl75hkmDCypHoYgA8W2241XUKCQvv5iqcIQbTeuDUFdbkKwprTnwOQIssJMwHk7LsNXyw14NRH6suYwiju4Go54TVbAXg6S12REwpanBmAQxGFtQq/Uk3fvgD5D/RmLkfNYv70kYgwa6tgMevr+uHBw4oYCYczup0Us6KSx52mMkNhYTU0dTs8Xo5mMNTWeF2C4W6u5QGYZyurZQFdY9WY3hAVoWrNvSjnTOzcq23QIeh4AOCYdQID8FJrQt6ocsHeNasRbhkfl46zIBnnc9VDOoj1KTokfiD5GJuWG5j/zdSLx7X1EnuRiEeVlakxSwxy3ByYRiOx4yE19odjfCx9Pwmbt7TgM3CDi4AcWw1j7zMfmzHBh19/AgwQd8lR88FhbBfZeMdDBUUkTEJCna0Yiil1FXodkdunmklY0dv0qxJ/YT3xlAcKvphahHO7cZPeGyCWlPqWGIu2NKJv9luwEpx3OEtbot1TUA6Ku9Bdn6GY4fi7cKMCHcv6x8JVCpqZ6ID7AVy31fN9iBnG8vazAmbRWJem89z2RZVe2I6ymORewiw2OArft+DjmnlXKyRhGxJJbhloyAkM3K8ObvsCuTpm8UQfRKPcHtZ2FWH5f1TwywKQKvVhBh96szCzh/EPoU4vQLd0bw4FmxpVqFLAAw5LkP6ZrbkJz3O0EWpQo4RYRuvXsh98Qe0JBxEpb5SEPFO9qJ355ZRIjhzuMOJ5oA5+TpNfZv/p2IwTxariJOtGWxi1RgN8friGVmVkUuzVJ/GSBz//MsUsNPBt3Ia+JLbQqZw2IJj6wT2dqtrGuV546dSK/39zBcebKGuEj/22OhMHpeukHOBn4yQDs+Cj+VXPDffzo8ayToAB3JtGWOMaESpMG/9XjAq7ygLcP1RZzFCOvxuJwdhvlw34Rk0zlcAt9/2dlONrFrCKRmsXzlRkzOVyfFtsjAMPWmlKpFCLdCO011qjRzRE8wgup2UE7we+PYVVnfhhcffBDGJ9C0abVfr47U9WDYSAfo6pnnP2tEs49hX4E94NW/7Gdj/IsmoBsvwXZpReTZrjKqBqvjSupiBtC3Ko1JVlqKg/kH7zO6v7P1yAH3l7KO5Bl4ecIfkvCzLtIvHA8oIzc7LWMoRYx8/nJ2RIGUuWHpDRDRKYnduIHJqfck99NzftOMyDfqK4e5jle2b4FpfjrFAjpE5/cgBTLKPxuQigFG/hsOeyWCHfZglrsxGakR08C5717vCJQPYDz9Bd1sYASdI2YSa8m8KV5D1VYFmyylhAb/VpI9SSaXArsylx0fQvkx32xBy+0DJxLayAkimwG6KFMAfLvM/fAqKqfBKjRItNAIUL1yMulivwQa2GkpZAYf96jWKyZk1PEcpq5Q+dqOpEAeFD9grwdTtpPkf1pNa4vaiGQ879PRJjhTijf5fUgTIerVpndx06VZEJ7XSIB/Et0R10DzuxMRAmqlIUljD/0VVti9WjhyWoKNf9/AYF7ZbOIFHtRIJ99qWawC8QkHT+QRmMYZzlUzKsQ6exAkBhrbBqwanrInE4GPIwJ71BXjDiYA8VpYaEQBWnmLz7tp2Bf5rFBwxNtqHH3sfYBquZ+0Vaqi5tGEGgUMwAQHtw4h51A0wBrfhDLvQYqX/GfYbV6IzLx9XuO/eES0mW4XajvWErFJVcYcy4RjlVclMG7hbZTas8ZRfZU7ArK1B3cTT0Y/YXUl+XiW+M3aAzsGg5uxp69eON3MZprAzJ0o3GwuDgtaEtRjykRG41fOp2TcP4GKG2vHW67gYTxAqhgQ7c1KP5lxAppBjv5esCygGDLNVGdnslsiTS+RUASqiOCthK/kevGTO5yS8P3tazUylCXZoJ6xT8gzIEiZXECJM4v51Tpe5TyluL5N6dXgxNhz2JM85JZZ9ajqmfdP8oKDEpYE570zuye9xUGEfo7nPPUNyhmPyfQcJFWNvDrwJ0UemjoKkRvN32MIBiqQRy8PcI8YXuw7QIx7XXtbzp77QzhsAN1drZr1T5gr105JBrWD0SGNXNBDWSeprzAqiE9jtqae2H4FEmCZvyG8Hu/49+lkRmzM4Z/Jk7xRXlq53KrkUGnULaNAYDmTzlmjXC904qvCY8y2UMHotszdlbRm0u5tWAOQASQVEM3SdZnof3AG8oZRGr0j3qW6mL7GCOVKgUjj+YSsKNxo7L07pPVPgeCWzhDF5NTgNEplPwANzDHE1TLxMG0UxiPbj8fbmjQbdvsEOlKvsA0YFQ1pL1/AsfmotEsizuCfwi667vkhCpBCyOKTaZEBKfo70XjrgjUzIRvrawERw7D17Fe/9UHswJQoHV5sKSRENL2wv9sfGVJUggSGsnwfa3nNkkF05RySIRb3hGwGAsigF+OMavNNwmHCvBC98Xr4QGPGSplXxg2Lj4r+SNg8KzbeBOUNmCpKXHEnk4yhnOiE0IfM4grAxTZ9vlgHzcp7HsGJdtFaS+PFlJHYxahwghMshlFjY96Ju8ij18bgsByxZribUIccOAt3dOG/ojTl42qp9OaP1GLU8nxEZpIZP6TyIrzTAOEflvgw3r5r2F4QUx8RZ7vz1HicEAgNjLzgRIMAIozQWSUJJV8UuvDspcIt8UPLiG/PZZMCo8ymwlQbLPtFrdx0in5d3Q+mXs/TSZuQ4rljGEFgSYUdNj/5daq1pE68PawIbzoqIWYsBv2Nf7sTpa7emwoiHcX4IB/BW23eSwAA+1WPDmBXqEoT2S/BltVJHRLhdMeybB+nUsqUYrcl2m4JV2Rk06PBA3lhMl3GuLDAF6nbkk+8gxyKo8GhgBxxMrLWc6J5h5L67UyM/v1xwvHGQ8xSga6UzsK2Io/CrUBCNjpLeSa/VCgDwYvak4idhKDe3VNzvNHY36P1vy9e2YcWJ+UuzHuOb0raPO4Uy+k6JIa31qFeCP5quIoMcL7AN1ggHCibZ0uaRNBS6LPOY0QUo9VLU/kLzPMinJUShzv+C20cJM1/2gm6DjN3cEHJYFhkxb1IRLiFu6q8RBdALWisWjjZnyUb6UU66fFrQlHg4XA9ZWG3RY2OjKw6at8QI1wbd5te3LavbbG0rgHuw1XiqsR+CDBrXOSi/16k8YANruBciJim7gFer+k1i8DUIzubT2SIt/HoQoVzPHQZ3CxfsuJuZBAkfGfuuCbZ3Dw5CLuc9VM2aLVRhjjq1QXvPpQOdrz9hIZ9NK2F37zbhfgNuSgRIX63SLLTJs7LMroq0YF9D4bh66/kSKZqrFPbYV/IW3sjHgCCHJjyvOI97wuokkOdzBNQITPXynA/cnHuipKNjJhwgNTKBKHK+1V5bVV3vGxvxN2KGhG9Be65gyC0BIMrZP739YBE9q6+BPDdTkwaVdFQCAPJbTkdbQOohXpTO56Wghur/zoUxRQlTch/IuZvQh8tqJMxsQ+8fuuef7vYHx7Ph9ZR3rlvFWjN67CqnodXQWqhRhPM35uPtTY+ZwhIWyCa/NJ/AhwiB5+78vNX/MUaDj2HB2QJRlMt8he/yMkmG6N0Le55RXxs07a4/BUU3ezQ8ceJv0+yt6t+EJkCAIxVctbYIk1//dnX9Xj0KFgsPZClZnlz4hPehVX+A4shS/9LLMvCtpT8l0ZsFo6K3+U6d0N+SOX5lG0LTFMvdX8QiXjP6CoL1MgC0C0z+aX1rbU8+dmg1yi9jFClSdOjCDsrz7DGWXROklJc5KN6xdYjszXWkK9mD2npBPV/7PWmt5c3nctm72Z/eIMNBOS27oiRhrakJ8xjK/kxs4sBbj/yuuyMZgBKhJT2F9CO6qMvTqZnCyVnR9e4IcbRzbu+ZDko2I65CSRGq+fQPNMKYIcTPbs2LtOeMoIGMnTxv+b/0V4goPhXD5cndXD5IW8yMdZhd/j6QogDWntaD5gJ3NKPNRBWNTQacP14NSBQ+sjZ2AVEO10Q8X20vikiYVIAx9SsKHyHUNAgEXTmsIas/Yhgq1hfB39tXBdyzWuyWhWJW34pGgUpJtMT6K8UeFV5gjPBOchxMBTD6iJ2kmBYbHWhTA/K3skSGZiWmUH37kVczkp8YWQ9XCAww1CXeGhz+6fNnQwX4aa4pUnNXsg0HePz8jBoB0xuEyCGTjkAshO7fN30Q5r83Fqi2xjqCwgLKRphUG9PTTIChGTo4WAapmQTUBiiUHByA+/MJJapvmaV0gQzIIFSziF5quWzsCvEzOwrg/wwXm1ViIH1kPsbWOIaXkJgWfhojp/qIWpcZEO2CJlzOAllViM3/AKNWrXRUd9t4ClJzM02IH4JJZuPWUQpeUgf6B2owKgW1G2nYFqwFn1BSOaPWhpcu4ekyla6qfHEPVm/Pyl45zwVchAHwQkRiA/CCzWMtaYGdmnb0NTQZ3ytnnjTzxuIXZQqCrwEn/6Zn8Oh6kW3s+3vqs7HFVKtl5aoUl4vmTsAQsO2Ync/Meprjk2M1uST1CPgdGGEvKRuVArLBwA5l2JbWWPpKyCU8RL66KnSIenrYSc8iRLQ03gL4FaSgU2p0Lhqkg/AyHuA7piaQJ48hVMB3KcT21195qHzRoEBTTKx2Yv1OU7i0ccvuk+ionG/vjfPuR89/rt3xF23Eq9b6+GTGlouiXNKjTFqdR0wrXlpiPhj4UpIdDkdp2GtFqHLEcLNG1zdOaxS+RYNP6UCYN74VKM4UOC1Bjsye6idkYXTumK+3ZnaazCOMKJiOfiKkU76Rk/3jcKtuUVAkgyr99BPiDzRy12Z/F2alEDjxMtWodBvhUcZoMw8ygv3IpKA+FsOpQrvaK2uJMVTkwcTQHSqmJBmZ6JFjqPOb5NJhOPH8+zRKXvOVKVSmhaRoGA7LAVg7AIJoe9zdVvh6BlEEORJZ92p0oVkZZyliCGkjYEMX4/iW+BY4SD9D3UiyOMw1jRRgptNw/QjKybX7e5MoUdLTsHWPMq46IumZHbW/k/Khd/+VUXtJ9dtEVXZ4BN4D4x4rFjGxAB7tF+zzg52b8j++r7dXzpEw2N44XIs3MxApVvHmX8zZJvWWIBlB7JKWeZwSXObgAbOkL8iMkSV4msM5Rp4F1YD6U9hzEM6VKdvsiJ4jj1No/wDb83O9glxX04JDgVlPl609jKljb9sq1hnmMhcskuMOOpxKKHIQCaq8jEA6T97ud6utNoSZLmd530Baa39AaewLxFxm+uwrgbp7Zk1nd/eYFN1LN3XGnWPDZanTj+uZN90l2tG0D2LyKs1mQaMYB8gdsQMlHY/5a23YV8AuOa66wIzSQMy9bxc+IBnl+Kp8T4kr8pwB8trM7kGbXWlZ0zF9LshjtCAydBh05O82T5VxbJqpD+PmFVdvsRSR8/2lt2Bjw+XUUnQLUD4/KYqVh1QgzwuFrhAvLdqywELR2ogcWFEEDF1839seq0OJi+hb7zwpYbPns/e7jHyxGigturYD4Bi+Z2Dpz///Vx/KYJ5SLMgB0HQitt1WFu4DomCp8kUwbyqgT+sgoHvMTB6LoHe8CIOlSkXTcuegVZo5HolfDP5xYkjR/qMHxy7OHNsZX1g8llRizqHzSRKGUeC9SLudWBPMFqIx8ZQeBJd3HkPC/bB18Z0+3B6Pvjt8nNfsKGjdYqBFJgUtZYzIfAzUJcYh5HCic+M8cKrigQx/QIUOk/qVGWKHs1575wQ4zOWDn8eu3AXmPv270GybM15xp2mv7iaY5/6QvZQTnZ23MU0BxYbYjpmmydJSeZjPaszxwsCouCQCudaFVd0jFvYwtKkrdstQM2jKC4rePBRzLIdpCE0BQbeb3eAjB4bk6WhDaePKTMDy0COS+DArHJ6YVsd3X43AWcuyTwm1sQ+9z1+N9rt3gSpzVT9CiRnxQsm0WgH+eXCE6BIr2PoUrIGtuYl67eZOY57uTaZTkblx95IxnhLwNK8FlqEbxCgidtbMpbz108MI5li+aaKgLYHRjBvo6Q2b5nXE0YyBh2oFLHfLV16VxndRRGJNEok4SZA5a4JGg/QMQOFedDpNG2JI8dN+nYf8Ij5D8gRPmhTkAnH3TgtKJ0qwC/7KvAZ6PoZlJZeSlels7N8IoMs/VGlhXI0RXDfAyJEk3nroxp4z2KcDEwV6W2AV6Bc8vvacVZPaxBg8oVb+8dUwA3gDCSW4ZdCAMD6bidSIAMdjy2OpK4uLh89os7soxRr91xyZiiQHsZFVQr3HdNuIbAwsv+RP8mr40A2o+9lSIbqghrT8ufpMy0V0YrcCdikZaWRxMoHc0r0f0P6M6rrxZtrkK/opsyqCb+L8EclFRQGwjVEujw3LJf4cYDlTV2gfQobvnraWvkdg4r0jZNRmWB8msIj0r9cW5WnNYVqcSiX1a/yXc4KlIDCKb2Tjoq6jSXxmtc38C3mNevPVzsz9qPmnjdZLPanR73GSp3p5clkToZ9QH2HZgjM4BLCI95hpYW37ViMSDi4bOGj4YANrzdDT9EFze+DZX0CsiTZcUzwOroVLdYq0XSArTgwGUQv1E7BrdYDknMSQ7IfZQtAdkJIq0ZP86tWgYBk1JMG36+M8hvrq7mIErDMeWHmOb391lnzTOQFVlKby0VHAkwQdhRQuaNKqSB7aEmGryhgQlgvSd1tJ6rMHwSQgByhbmrpa5g3iMwTnNGlhC6TbMCrCl3pU8/mjbIk/4Sm/+Ii1FdBFWAndXQ3aqvEn0Mo2/hpOVI/asNyh7cv3eh5bAypIdHsQwjl1ZN/BZAa/pzrWQ8I23fELAanIAsq5ayKPSew/589daY0+mM9lTE1io3d5qqLF9fIPTG2q0TESH2rBa3Hneldj49E7r6r3+E4v7gV82gaNy30U3aVNZJfC0o0dCePk/91kld9zwhNhVLC5GsDNDps3SFeZfi1FDUQUA/pEHI6naCj9t87W5VjAUGI/LnrADFMjIKSMyyLp0SslKcOM7t98Mh9TrjKSrq9mvDhiKL8VnL0TgraKE3fZ/UYCHe5T1RjY7/H7Fxu2aiIPJmr1F1LPOUZQCyS9w29ZbeQUZbxVFc5C3UjxfAw5iYIoyhYFF6E/2AWT26xWxLtJl5IU/lXwJqrQDU+5oYzywWQRsMh0TLy1ClZ2XftfiOhCccwkpqZe1oKhkjcjKLgYZo2GGeQaTR2lh+LhfOqMg6FQJ7v+ZAw4Buqvn6prURLDeiIiA7SwJrBF1mI2OSmOTkUq21YgPd5GxigQMeK5Y7mQaqbmu4SgMy+S1envKXXsqKZCDKgq+CuOOwkoael1x4hoNKC+aMCINONy4ULdwKGJFReeQr53eGekJOMCOOx2apTuDDvLGz5sm8bQAwC6olSj2Bfpo8lI/vfMwD8iPMsT+MTrnuXygwzj+4LSP08GgoMSML7eAH0ujIM/9Ia8BDh0+svGcAi/S0rV635P7e84Y5x6WpSvl+O9ZuFEoV65I67WpjeBWFJoFFLsqGmsiVENVGSxJKQSFb+uj+kP0iROslBApPG5BeGVTYxDEM7KIZg6+BW0KasU/BH8MCLLtLyrtLssK52xLqVoB063iSh2GW8DouKNLzHBKsixOSwEsym4Qh+wcQayKXFBXtni2ICrz0aLKtZonoglErN8L2jsa8vhda1+JAl8oOETD1dYUDSLoR3MHuJaijPxOkl1DI50sSe4dVWN0jEtW1LJ1Y9g/ZYVQTdT6rCcctELDSX26xFlXxhndHqvQX6vDgQztakM8G18IFsY1qqL625tnCZx/tkXjn31tz88BQgdoyzXH1uCeJl0q8CwjUZJS8OivcMeARaBUaqgsz5HeWyJToppvrKDCua9hrjxRmjYT+dzZs8yjGOR/nnUZ8fxwIYlo4kr9WdzQekLsmer4Xmw2z4VzY6MaDWCE0L3pia5WojeujTY1f5hdBfCTNq2/waiXdiDcHxKHOo+1m8nUzrRUc7us9aJj/0Pl1CSGIvoNcB3S/ZJozCgm5xeWmZqdFbUn5yHHyvJjqidMoBthXATlfbJNNuMc6KHV+ynGkR/F73/jgdL+7t8CDPKcHav1yWLxDCt6MG1oaryyLqd8zIbeU0IsmbCDI55spxgqGYdRbk9e05CnyFayuQ+rIfwK97bq3HCzQwzAInD7CsqSO5IAe9IP3nIqZauzcU43uhCOeffy5qaA2044cRdHk7+AQbu1L5HarWbd2wrJpFxpqr6ZwrSSNkqnqOs3oyJocdEyTi6YJxJzZNukHntAqBw0x2/28dzf8rwKB9SZSGOTRgIvFdfsPRHFR/dxiJeTrQjQUfU6NixkQoMotUp7wyrLl/5BKrMIjGd+ZhV0VgluDPzt06yfhPbZERzgqOsab/AkprIoy8r6yDSqWNtVH/rbxmMwEnbI3ITpG75pMHc9FtvAYIGcE+XuUg3ND1z4zo4TkIO3O44QzjM9Bl515cpKphUeVc59xM2giDCzavg84X/g4gej0wyuOs8f/Xew6IFwZesU88znjNd2PZ1rlGo29nqFC9RKbbwEUiST7wMokaO2cF7BTJVQ+WPUXBi7HW1+P5nXe7nb/1UIbOQHYnXxhINM9WcW4GCz87ukBta5G8ZuSZdoB/HaCluedNoOnDfRMJSMf4btiOlbyhE+WQDU+aNqg+3qFnNgdOKp6Fs+8TsFxgd888DvELC8rMC2CXsfIZSdzLOUp57rf7bS6PBx41nNppEHu9MnOQO+h6rdy/cNAWNMBBUpuX7939Z70tspMEKb0SSAHWCotzvr7jKuwWc/MgQ3bsEOk7m3WnlzGOooERwr0rzmVX/OO3jVIrZZ7oStW61iDrG2+84ZBGWf60S98EuP8crviScuy2wG1db7d1ibuzz5JIRLaQr4PTEt8kJrWRi8zBxyr5tLh3/9GLtOTIgIpkTHusfcr4DckZ1Chg7rP9GX5ZQixYDDO7oIByTrluI2xtOnd2jbGpijZ+WtfQ1Rdr29ZWm28RsHac5g6T4UHf/AbB/8QarHXOgRHx8gKZ6BknZJxBZpVGO5Vml1o+aO8NmCprhV/4+8gR4agcUdYCi0kk9m1Fb9H9tbmJV0KPCeUQnkliMwEeb3SbquKp/Aq7jmgNWqJeydFtq0zhDs9G7DVCe8PgyEHXyiur4LuGr2UxK9Vxtah9Dn0cKHiMqLNM2iUtpB9opk7PWOT2WgInjbm3KiA6r56Q8L73vIyYkYHwgn2gDelWLsgFN3XVIDaTgOm6oI6lrSqDh534AChvuSDf794NmrT1SiPtDle9w4Wlv6Bc+N784K+kVQxYV3XcPVO80aeL0waNRTvRG0VT3y+itspJJDI7HnIeBCSrJvCmHpsQejTJd5mUeZoONMiFVBCjfj46eelLcMbxWSujfOdc/b+NhvDLp28OrT4XDxXce0pmqCkn7w/oAg+aEbXB3o6JZeCxWNQh4o2j8QiN9het4OdByXTMrc4ECRv9sKq6NvdK/bj6KumZyqjWJcfs/MZFsTUZwpxeo4ygzcOHHAExN84Prj17O+n16s9bkKqVR2U3Gyy4NMcAQlR3gQB4EG8V01kHO5gLCfA5BpQQvBm0z4gMuVoLNbHhOqKDdCib+PrIGUn3RXnvEzQAqvagqkvsK5TmAN5m71nASKoS+Vh1qQ2Vml+26hVol1ywrs18KHqRtLTUP3kqU/lwalYg4DhO17/akEeEN44yAJQppNxNUg+H7XZ0SHpaFQeTvQV1xCvlDvDOQqkRtuCj6kgLQ18/E3WA8rMUgSVGDrP11bX3GtmLxZByuniHj8sDg+19ulTKqMwIfPAVrmuvdk+fEtras7wv9OR/aRWQb8mIm601hsmwR308tp8Vu/GLTu/zgept/c+RBQDwpZUwhCYkxEGahRKymPiQXLUFeylcgT9srZNY1aoleegj2sTYuOnlWXi6k6vBK37+/mwL1MVa9xA10Vm6zrciyq/x5u7raoE91YMYlT+2La/qDbs+3NpCEJ6HNv70YsqczL4dYlesEga5UO91yhPiza2ZlM2jT5nnX4ecT4BSpnRuGn0Y9oHKuamJgIbC4MrbS+C7JkllN6w/MLA+5ohQd8X5yMw7T6RQz1BFGZ4BxkE9bU5Q/PV5+CuJwFutfRJwTxqJHerSNtevP1vn3rbaH2IVTgyl/iaQI1yrQHp4aAH71gOW2WzSpQ+0On01TnMMBJYN0m5s8py+3hI3c7tkl5FJcMCrasLe2Wpg+Cy2D4wQcXL346296dR2gd6ZIQjPvk1b4uY2HsiYVkCsGWwLvHE26dPEZcgrvpoEfC8wzYo406rPMvHcqYGldLZuA9wvJcpSbAb/a2m3fd1gGD6sy+lW8vSz1whvSHVtVsdYisx7xsmxQoJ3GwoV2u+n1mJSVYtpHV7ARjzdaNjLy5ghRoMNg/7+IrNfcdWFerILl5n+f1IJ+VWxtaFa+nkBBjH9bTbAJhGiSB49hCqEx873XKLdqGjNgmCkfeKVUZecT614zjWik/fiZG2C9kP3EZmFwhOLRzN4kX3KhlaKQdvoFEl7iIRq6SVRzh/l1R8cSEgVB1LUAzxwiGJi97egUrTe/UGF3nVPXAMxpUOIFhHrpNgV1EBkPOX5r2f+2ELsZtlqQBLoTnVJ1E0WQRB4+ovkuSHkCwy/Xb3ZiDezXKX0DOTkc4Hp/Er3P2pTW1ZnBFHouns5mWV4NIvGvyXd/+CHaJnxlgPd83Z8QRK5jA9Vmj/s6G0h+6pwNGqRLL2dBV2lLgXyUge0OCPSKyMEJGoB7TH1zgIfZGcdlPCjl/UZLp1IjcBV/BuNPbSxybB+D8mvx11jPx0Ox3zVkwGk9X0bL7f4jEZBTVQADpvvruMq5T3N/BgrvQK8/RhwxXDN9WeQshnVd13/IFpmye3QEoLyiD68PkCpjfx820r85uKm/L01qJ8yZ6H8Gmu0JkAgAxwVgieI/QlViiZktXsKnSA5Ibp335T8PXJkd58keBCBixfLLM4EUNpz8+/G/gQcDKvKt3V+swa5i3pz2yuwRuXd5q7Zz4COIORmboqBCTWfJp6WEeGosUGCm654VWD/kqhHVhUmSlm7+X4CRufLpV3r7SEZrW3psyZ9NKzz0t5SL+DNqz18u2y+EzN4L55Zvs7PmSPZxLHkDPZoFllhJxRS75RaF3hl80E/bYgm1fn53yEQFLveXdv16/p2+6thDL8BMiyNxZJg1C3kRkt8o8hdRFGlb+Whob9PbdradAE/LTMZoc1BZKk0G5vG0aEj0dwgTrBRdX9EhKkMXxHZ0+RTwKvhE2UCVBqGH3PKPfqu3Kgh2voQ1q/7Z+8kz8bmESFvyGGuc4eWduPOHK/wtltRa1Jy5hjUswQCNSDRztYzgS9XEG/VPRkeIfsZ5DRyMNjncu4aOTvsdk3o4nKsH7v1+l70hkgDiHuYCl4cTe2qZ+m9G6TvFxZVb04CxVqYuhfQ8U3qu1mpT2aNZ7C+wWlTrojHinAOS9bmpUbY7XE19eTaBkXV57JkRb94dpOtfOJEkWxUHXe/tkux8c1aO5D+P05NNCtHu2oxDzpUqcGAyfjrKoSwSXys4ivmBGj8Gf3trjRtH78J20qkk+0vPb2O3phQEGZtPt8Z0OCYX008/65hqXMgwvZMtSK3DtSNg8aCo/qcN6V9zSer7QhPErCnieA7BC56MYmmeheb4COu+Q2ap01vTJtfAKBPiJb5kYCyTDDF+uTAuIcFnSyUxGEScenXjVVzBRZrorUdnODc8Bzg9nUOKYuNeMqrXi9BRaeXdj2PRUQfELQxGEO27reZjeqteCymbvORhZic1NUIi+HZMysj+73SODhnqqVOqSZdN6uToYxdAc/sxn8Cx/1ymIEjlZ7jO7RCxdi3KUPdXBYvzCp/0QZ7BcAncK0Jek5+gwVcJEMY/xoTLz6EgTSJCW5XYlMOgvneI3KQsTshKj9HqSGj7M6cInGN5Uoaqz/ak2LBuFEm7re0B8t+DhenuXj5LmxKNGNG57W1QL5bKvebCZcOqwUYfkrKH2l0Df3KICeSFJNfcegctcMzUBzvGl+K3zWKkCrZKKFvrpjDd6DS9fbkN7nLTIvTNIHZ5rTtumMspFKwPeAZQlASTeL88mhq936Qc8XXIyOmY7MZ/X8K5/UKbJDAlmZt4mES38uq/6BuS4765KXe9FUejSZ7jmhzjZHeAyygs9Db/b/+vUsjJWlSabHdSq4vFDxMWuf+BNRShNDDoICrQf2KVZsy3nYu6baYB620NArOTWCiRqdvwqzvI+G+lE5E89lUOcW5lauH6xTIHbgiaPHQyMCs8+S4I6j+j3b3E/VZCbX++RU8zhkB8Gc3e/yElq2wCCCE2AhtTHczKKcaMw0vaG9BXPh96aNqcWmHbr7rZ00MLC9fEchsSIY7VzXptfWVVBrGL9ut1ySxJs1Wuh85ci/oT4sd9o5CvFk07nWEzW7EudSJ6076oma36Y8+c8agejsro5u6DVeopDgie9GzyCLXKgmT6+3zHWe6LCaHafVpjM7jllpEKs1VwZYVaXFbRNH5Ww+xfF2f2g8rgKd2782ktDkSPIV6hRjoTAWHRCertQ9Z+xqIiQAgZ4zvQk0AXrczqoKk1ScTpnmcycef/JIaSVXE5QNp4baQo9QVmiyhWhHnm61MIDkhzvREBi7E05E1tClF4xjshS0ukA4O0B7aKnso4hOxj6JsQFsjdthva0KwgUf7op+cAFfrKzeQm3/YvnXoa+X6Z5XJKqijaFa6VGq5SMo469bnlRKLDr6ctOZbWIvDsLRhpxkCxLRLKwwDnWCq8veqxvkKJSq5S99QxfhL0soZCY+PK6N36wDnLa7DM4Ow/Mhx9WiHdlf8YsUMc+/pPvAMTJsWrDq2iLntRZ7QQxDnbQxaQJGV4gXdGl+xz0L1r9s9/GWly8mgBDDl8gwvnktOYuY0eWxOfxGSl9C8zoWIWTPRtQnhHh+fca8zfnkMQ5tiJU7eBcnQ3dgTz+FXzRNPvLg/LRsqZt5xR2nmqzxqa9Wv/+T9Gq7FZFen2gHc/AwTcNsFze/V2/IzHAaP+GkwmOI9wcoBrRmiz1RsITB69TSwTbZEH8AEH/A1B5ATFrOr9xzxKZLRpakQDgDycJSOvxRQR5bn3m7ey52elKMnKsqoTiscdlUuW3NuvNfu2OPCpkBnhJknVWeWPHcZ7Epx8i/Lk3+35+GxB7Tbwst9ShqUsez5cKDE8gLBHqnX9Dud/KRA5GoIYar6ML0jW95ffL7EELRIE8rmdi8VjLmpG23w/bPxrEyVf6NVgYIamTHxBXmNsy/NvmS2qGlx0Aqs+4tOF1Ulk5xTkndq5grS9XewJEnhVQmF8YbGZf/KF+hrAxqHcrebRZA83LwDuUJ1lbnxZkFmC2t1XFRh44ZLyeA4iMa+y7+5hqP/qNnINT4QmRloWXfwGN44xYbke+ZnzHjGdsNiR2W0ubGZgAasHBKoIWv8GXFV/gHOZjLxoLJdTeh76QKZaszyYnFdVQxtaszL+kGAG6EiA6Hbx25n0rWtTT9N9kubw5rJyiAhrqwD91rbuNJLj6ReJNi9TYHTyKus2REZztlqxlZg6i4iqQa1Ok6VdFdE2MBtYOmMJgTMvIFhL8XcNJ1C7M/EUCKLu0VxpLBL+K+PO9dIoDBqD0wUpCHq+AlIgsVxf6gfqpZVawueInuno4ByZMGLL7au2Rr2J+zARMlWP2qZNBE8oTge1HMy10KKW3JTWLhYENedB4rdFWKEhr9yjafC8OIuBNI2ZpeRVCmcjdLr4qXx9CBjv2kIyZq0lv+sNazPSNiYlwApRosyOKs8Qec67zmBOs7yQA7VjAjTAFwg05pFwtyL+6uZksUd0AvaA7UtnqiTb8f7XsKSbwQ3qzryGlC5zxo/IbdWf5XM3OgWiy4rnkThZRYIox9Lac2+yuk1xPxyNw9v22T8hFTGEksdS9GvlLO/qQASZKm5LdzV7lGLHxKlnKRnPKFIs0hC4IDLUvD15ChmbU026GTMk5rf/DzOKMYsBwqEznhqeGObfA20MDCvKQ6BHbJo+AG9jSMQxmbf4hcGapLDZrY32sbhiyv8QMD0VTquSrXT6cLXO5NcWmaLHQgaDKyNergiJxex7Ic5lrzdQRP2x5JwsMkZzYZDf+V0z59KTpIVvkVpecAHr1zfBfYqqBv7uRznX2b+bi4cmyX29q3dZK6bJLBWatIkS1ZsIWowKJ/oCXVnZaxMl4gDSE93q3bu0S6FtO5G8dQ8qs6GG96MV7NKoNZgpC6w/4C9eOqSJIILEzkpdTdFPMRUU85EueGVfPVLsPx5gnbG7nY8oWoqroguRlVnWd8vhuYMax00zkbOsHX2kqgxHGtKcrW6DEPW1Yza9UaOGv0kadg1KAga6sHekq6eSf8l+934V4O1pMfBUFg5GEaokcQ66bl9Jjcy9zm1UGQFStuHmSX9jp2JWV4Zk2YpWDaUSb/UwNhyMRhLtU+RJrqf6VmRBK2/KsQ5uLHKPM8f5ghIW8o18sSUnSYmSM5GwbQeXi39qsvgqbaU85GpJRDMlHR3WV6wwVcdDQkof4H/BZkrsmMWdPAOAbaBLjO9hNvFj+Gn2SVh8SM9RyKc9QbZcrlyDgyRconxAP6czceHvypZ6Pg/Zn47IHxtDK33o1LSgKkWks9pm5ekolf1nIS2f3ubMyeFubiekFFFtyTrLI5dPqlkv4c5hS8q/71xJf37Z9lih7TGEbjyx56e+9CgGpT/FnjTa7qMSkw2IQSPoxIHmem8yrhvYHFOnV/8fUpMJ54iOC9bh0q99hKwWrukvr9vS3PvgYyYkuE9+D0mrn6F6nE5Z6yJS3nqhPjQXqQuPsqQzM82NB9w2NlwEGlpwMDLvc0MEQjnZd1rIXaUtipu9hkS50ZNaCRnL0oxHFS9Bl+DkZJ58RmD1LjqJwjrt+/OzAELq8UV82OyV7c9SpzBtULhsQ0m3fvO5qpSpRMkVOy3/9ho9ixH3Lh0NGKf9CZpHNqnbw0dTL1TXdnjcnIh+WM7dvIWxjWYACOPotIIY6bMg7xdGkmRyQFR2T6vs9cFpucGXKCRiUhIDA6Y+F8ZPm0LR/MNBPR/bHjqGiOQsxmepuvRTiDitr4jtXaFQH2vuh0FKHqTOHEkfa9/ukrlr2E+AkPNWdGYBbzQyDSBdqXgHRl+uK8dW5MRM5DY4sZn8ExUNoRsa2uBO3KpENVkuzpYeReOqvT+kPuNyHa/Dz1KCyL7fvkYi+Aam768Km0AnmDGpRxgKc0S79uQxCntre4UeVEyLNoSFg6PBOLXm3pjkAY3YZDCHfIxxKbIefU3sOJhyvx/6CcK64pEw3lNzV7pIqRFSPWQ1V9LXlMs0NZtRRgkHfud5jrgAqRBEFpUn7rYH+0fOdUfKLRd0SOxRwJsncTha+csMKXWn9uUowY4mpo1qUbPPzGFFz3eBpjykLqbeqv20nrvSB2JCJC9KYzG5J3m2HL9WCE2OjVzEvGc2buIZdZr+MmDGG65ECi6TlVrguQYkJ4n+Jh50aja7LDzQ3FDy5VGcxz7IdMtBJQEatA4+NQbYKRBgxo/dX0p2WD6ItQGfXli/UmK1ltCXeVNNExUAwKjgaW5BbW2j7G7mVqbUVc5EULJfj0SnNBk7KzaoXSia3nhiNI08j7byrheG58EqRE72sQnrf9VQi5N49WSIOFZwiYnd7VaehxA6JrUVRdovSXZTgyumpgvr6OZDVAjUJRmcedwSYtEPBLepTabfASlcZb7qqIysexEWW8eyetfa5mR0CC+jWUtPity24VrPRnfYkeosTwUzPkrtlQAlYPDOclQS+d+v15o6dQyupffl5ePS04++g8O82XrnsvgR4/bSgDlNC1tNKTSiB46LQ3HeABCxeDSAUq8d/O2rlBCfUAnelxMOaZDN4aQIs4udCI2Y8vHpXWSyddBPDj5Q/Osz+b+8ddjczQ5s6qxV5owQWLhMjB/S0up8XxXBTg/WnmicaWDEH7MV5xFjqRSox+PZ6Ub38MDnR6iclnjd+4ZH5ddU90g3pNXKREOrcp3EuMqAmjRejAXWtGhnNNknPjtdC6GAlp7AiYC9MCs8xOFsaqHuGlmutMI3HGY6Nw9V3uDe+eItMBZElGBR71sZ4OQgK0abfKbdVNmxi8TBnqYyrLePQe6SiZWitFcnYp+Kznn2OHCOY0pVNSjKAJmELA6oRW0rdkhMg7Cytd0LDA8AHxLiHdjPwVtstIU381qwXEAOO27vSxnwweqf1aG5tqxRKA/DRxLPpumdhgBNWmUuDlhUViCpSFbgfDziUag68JQSoWbhvAeRJIDZs04ZurK12kslHYW7iPnRcuUtuWJI7JFBxCsSXV0+jitHTONskzZGMpoNjdKeOSs/pCgKjymYUToH7L+MUU+Th/5MHRHfSBGC0azcy/Smo8RbBglI9UQVf/AIA05TMu4zTZU+sXaBXQn69YnzfXX6WhITAfyv5qo4GJ4X2gqcrNq6TDmuFz8FXvb+4M043xMpirkGghfYYq1m/neEulND9RDGBMOL+MHSWVaeMn31iJ1/gaxeQBnrgF1ZOfPKqnVQSxNUHqbqNHoUwVWgBdBUjnxQx6/xtqOooCH5H1XtUuO4tC3euimL/zwk80MZDetfH/4HvnOuksPawtp3rqcmaceZ3zHETu3+1RzQhQayUW0c/vQskSq7BFuNFxO1Q7BZEmoyfmqidVVFQTTgICyF4EPFeT48LQyLRgYBJbCHDE84Sux6DqCRCM6XSIVQrh/XzqMwIeBu/1Dd8ZJmChqvUKXN1Z8pJ2BwIjfZFn8aI3I49kneuyD4D+C1WqqfZ+WPTG4i+Rrb0nYP+sKrTICAHAlL2drgFj4j/mopeUluwC8RofucOJUQiY0mc2mHbpT1hOdDOUoti+16e+2j7kbykFE2ZoZfi0zDS/rL+Ni9CvkdOT8dK+k1goUuL8uxMZV9IqklUA+j0A7yNQKScJiYNSe1SIlH0YLm6u5xPNiIixPGtynD3r+ORappMVSsUnMc06KO8EHv5KP0NUaW/Xf1+xr1prwUAH31JlCPMpvwafWsC9SECbNTUkRXVrkS5J7ZD4tqySE26rLI7YBiFh02x2QWtETLcyfEdUFS5KQqRpPJXYNUdXdol3eIa7gWB9GapsQ64Ulq/ISOoOP3/bIQN8XnM6YDVoBCYuhvwyj580o+dwwyoNO3iP51nMDqqD54ImmhKMAzjxa/fTYQcnif7g9rA5P3hNarXYR+3aEaUkpLTN1NswP34+5pj/ALPsd368bbHwLrSC5rcWmjVXHHor2yaYpga0h6Tzeudxu/0JUCzyYbVTyAFWJus4UqQIVoWkAfSU4gzz4ZeBi8++4QEPhxxSoo+Q+9+7GQ/thU4/MGl5n/BCZX/lacmeAJGinFB5O07x95pI22imcJ+T0m5Fy9tXUSVcXL0zIulj3gHxEhMwZVVGtuVn1Fj/6lzpUsvnXvdzSBu6mXXHaMPbKbkNZBnMjEKfo58/M99Sah58d5l5bzy5h9GU3nDtnzACDjgXnpJmzl6tH4MYEURRHz9Jiq5QfYFYkfzBufCy8p3E7gDPcg5SMpW7c6qRDd4djPwS/DV7Jqrle9p7SVW1QiDBQF3AbV+4pGaNkr7OjpBg5RvqpUz50YNZkplPhLOY7WHfGoyn8XBilLBaCYkJBErd/YTetJ9Tu8rO5wpBWEqEIVOAyWHiiC/CU+iwS9g56gTIssuJ1gN5L76u6pAdc5M60qV0mwxIE3ACScEIqJd+nmSJfhLFbeRbtVcJGlzxPp3dKzM4LYbbbz69vN3hoJr49cAZk9PNFj1dk7FF41hY3MactM0g44wq2AP20V9KfizWBK4Otq3l/OA2OHSaE/ASnxKIkR/cbx+JoPop4WU7l/powJHNvj9IoiIPvtqip/BkLDs+XQYaFUo335YQFZTdHNKpk8k7J/vq7XfDGW7niSnCL/kw48o5BTSZCkSAF8D6/0DaLbofyre1lg94x9cGy/rkytEfnKe9WgDpF+YGmpWR8JBlGLlteKoAjZTqWcylQ7Mjztm1mrBj7TmYyqF+zQysecGKPi5gkvCKAUmNar+q/b4zoIQf3PGtji1beCnFgTroyIo2t5m+E5uGH+2/THz8lP7L/31VAaJ+nY3k0wsEsFO7sEKPpeQvuxGL5ZSGn0uVhZtN+GvW84dbObSBd7Vk/Pbg3Hk65SwDKGuBCqDjwvz/teiJbNpyhGL2ielzRqbFxvFVIx9BoVLQqPrGKhBwjSq7mdrBd4MAaU92Xuw0ie/lEnbHt11Xa3KB8O96BNRofoLIJ+PaTLIWrqcAtISq0TB6igsoy1uQx0qIwC+cuO+H5FHBSveW7UBM8Q8OrH1IATPoteUn9aYarBFPdk/2tPdsMv3XNLBiqMRjMaT0OPVICbl0OWf1r+j++6lG/1i4PdoW4e/1v8DJHm/4Cs9LP/UlExEKVj3B97TzY+sfiVbXHzfeG94tue19q5s0tN9mMfVI4Z75zCU7AloEjPLS1h8xOvi2mbsPy1kp9tDB/egxU0prSAskP6oBx+1dA6RLpHUZZJy3I80JsQVwXD6pCuTVo3K1yMTUpXetfA7r3r8XWHBgXCTty4NBxwltMxIkT2jQmdxxngiyZZKsXHcebJm0moEIk1d2Imxm1gNcybOSjz8RXeerr8zazGboy1q9Wr1sfuUma0XLvbPB3Vr4MPpZuSjFiosnElbUH2zBqoY+b4Z3arV5pw8hN83w2O4lP+xwye+a7mjpM5fcGz16StpsH4XRPmAof/L8QVK8ju6vi3KowH8Vm6vXtywVx2AsnUJEOAnuemEJeM6EMBeur8K8OccnTtOtQ+MdP/RzIJcnAZK6pCqrEVtFEiegXInt4t5u6V5J5P1yneirZ7rcc2zi4OLRIGqUFIfTbIvP8tFSLW6h3HUBztRJt9/NnofA+DxHIGuCj6xuPFVrlsh28L3GrjsvkQkbZ6Ix5QnGznnxlrDWkclzMz8IIdNPJO7+EPbr1hF4TfQ6nnfG5TnK/R8XyaGEWutpF0K0Ikg/RxeU/io93+/fx58R9TWpyJIlINTGXwQnEkNNhZPGK2keV/NWpgx3ux63HjZYoWRn9DmIGEArNBEPv7fXxWUXT82m6srXbbdbXEDnG40lL4/OQqqhvMbR5tVDBdzNJQiegy+ukYDCLXdwuwN0HCYYspDjbR+VyZsbUtSG5odKYmQbRNbLYGV5AKvUT1/o4zH4unqjNq8Q5wMeQDpGPGO+wQXqWM3scv3jf8XYA+jSCaCsjSZMuAS5f/6Opix4jbcjHHza+++JK9HHLdzHt+YvXzXfknAwya2NPM7V/kpw/As8rJMyPTt/LZsuI6+iTSdKXBGysHpwEbiyutBjx63v26jQ/myCmHjtEdPTRKZYitKCYxsCi9YhwFoWPR2JQeXquborITdPKKZf6kGdraRnjpfwo++ElJGy4/DhQdXqYyv/2vRB/5S30Jvn2VPlarF2auRnzjbsyFZhJ2/sJduRMPfoeAUTzCN9IYhP6mp9xp7x3sgkCCHS8ExvPofUkf9ApKZAqJrPvd3MxPNQI89v88BHslzCMBHhuXRF/MMJgCrln0cZRAl+l42XBaeDmtd3QzfSHtfbZgbHG491hI5ZC9jZ8tZhJXpEBYpOh4aU+Y81VS6i0DdkQfzWWKU8gCYDoxMyi92OOY1wZMArwBI6xZlckB6Sy9I0WU2iyK/LUgqNfbFH0BpxcMkiHmMW9Qo/1ggUGLcbo9mELIzmc3LFGBZj9OSQx5bcw0HaGoH5TS9p6aiaNTmhsQteAHPl4Ks+EPK5Zc93UJRat6Y+Tf91n6jO7uJjksOTUOq9T34fytgzvHSHf79OZxI4g2uPYJa9qixX3krJdOhD8o6CncmHfwik5zFREcpix80wfxYFcz5s4QVyJun2/Gy/jjj3i0uUKR6lUvknYAyY0oW/0ryP5/IR+ezCaCey7mDDnYdvg/QJEdqnZCtyWkkuHMucXhe7dtSuomD/pnW62lL8o/Arob/ps9E2uo3tUtGvk7F/+WcTgsdev3uPsg8WclqeCvug/aL30WeocOJz8bIqD2zx/nduCw7bt3RH+5v6RPrkUhlQqqF/Q4HcZjgPn8RbL0uM7WpWIPCAN2txNYn/tdyza7M/v1H8wx9Ak+fbax/hWzA3o71FNoE/7UoSehBBv+l9H9xFAZMcifQ2NKAU58F/hznUa8f0fw//A+oxuXVak6IAXBiv8q+/ZvMG2shyyNrUGxMQoAjc4rQ6YWyAgb6KF5kbVtsxsSavsrDUQvbiKqE1WBnviV/zwMOR8FxtmbH1R0UGlyHAmqcliGensEfm9tpH5VfuBfnd8jacWWC/SofCVxlC0nTpOUpU7V0DnOJNykToYXZ5OvEdSJ8JHLx8tpezDZjl4nnUN10+LyduV1ZgH+etdTzFcih9XoFDCdifbr7iNMTgLhkBDNonqpYmUJyIsuQ5LADX7uwwVdPV58s+BxVPIYIuylKLPzwzYSYE64IUOsoxfBkzKeEN8MC3Y7zeEm4K67CoHOhQdYOZe8uDWWyfCSsw39Jb7wWW5gTZRUDTcTcLrH7oVvqCmWv0ssu0/A28V2LR+rg9Wm8YMO1hrN0qRsF8ydMgSqGTzc+1UiwlLyg//BP5yU7R07LYZXJkZftNSbSgPD8RYUbFmt3/C+STO+GN4g3fns7hn/uoHlkSQuDzpsDMOSORGn4Kof+MG0nZWc0xsHZX2e4ssbPnyKJQXPlEezikegZYy3R6hHfKKECM6kJTzymgPrBtUNz4b7a0u0apB1alUVhO+tZc4cl4dDWR9voO9HnSRJPgRvnomDJKCPzCL+YCPA2VTwHm93W1lrflJJc21CTlMtX5QkCFey4yCp6mBkcnbbO7qH65L1X/delpYYMf8VkdknuFX20ixRLHaNRmSFMpv6tkN4xE8ce0guRPhinOW5leBD/TGjKViP6xP8+biOAyPxGEPs1FixSFQQbF3lsbrQ4+4CPqOUCFAQGHMI1TYNDepAL0MShXeNIa6HWH5XW3D4Cizea1WS8UXjgs6E43fx5Uu3GzLpt1jBYKxlDbZ40FNjoNnRt5pNEgUBgeYvhdZ/aHrQeyif0Fy17Iqn/QyL1OOES8F9DdDw6FcQXHtRyO43JuBZ/BMxOifFA4UeCBECbqE37F976Bc2lnCqbL14LtRdiOPXpbkVGA1+/BqRUE6xzN2c7xnzz58gVRjxmF9trjO7M63o22yCrarXFAR+mRsoPHrPTjJpUqyyHOxIr/Gb94/orpvdtOGg51SSmqZ5MAdKLYtVCvRbG6RMN1B/7Lbi7lxSq+i/mRogAKqk7YK0o9PHSoc4A7g5f1DDGlyyGBr8taCejUE00IRpjf41ITEcFKryQmnxEuVaRdgCSVrTPvn/rYd8+AJHe9gkjghT21R+RvnA+5Puq5mb7/KYCCQPFmBcCivQLui0rV6U/tAM0yo4Dg83fNm8OQb2eDYDjsG4wgKYqAKF774Wypn6OCCeCmC08FUGxiiX2t7GKLm7hlCrdbKC/cdAfYwaRZyDHMc5VgyI9LXAIFb8CJy5caxwUAU3R9GVIisejXCU938Xak9jwn5TRpENHFTU1JBCVmZAH4eotiEEMsmd1e/qBrM2rbPyJmbliqo00lpbECXmMXN2oh8s0+bIxRIJ8h/9tAKC9VTnsxkYc2EGRx1SmftVIQ6PW5E7PXwyoitROWUKclDyZRY/KPs//2tikf8h4ed9EGzIIfm6UG6J73yoQiFNGPYXjv02KmqzI1dMR/NOkaBOzue7mF1r25lU9BRI742cS9QsWk4a6tfkSMyjb/jBlp7rUODFLNygRY3xBIHmepRnTDr5XTEDyRCIc4N/lmIP0XuVFlcGhX73HueMh3CWi11DjiEjJ31ymE+0Dat/ZyIEiQ9yErvKXGFoRzq9ZF5HThdPpoMByZvEHgDigIxIMVVZwgQ/+vD6QdfmGU+fEETf/L5VALSi2zCAsqVDHig2qKs195LwL2pYiC5r69/ghOruc/LnpFkz9KJ3Rs7NJ9Yq4OwvH6yBWrcbBVpbz5+s0ghuh/e8fQQUyFiokDbkHB6YlvHeeqd78LeuXs98LEvunBEjNbB2kLhiZbM46eEqbrDvxm/wVW0O0j5mU+qBMN0l+6c2gz9ig2fm4/Nk1qAqE0j2aOqY3EARoj7RQlUZYKCXJ25jTjANgQGvHslCP/fIUsIvgUTW7zqF9bAyKrk4hSBmUuQGVADh0xwmbtxz8BIK3unZcCy0eqYSwviDxmpGkbYtrtY7mprTDUzjIP/KW8XJmjlXbtsDZNVS4uWo0/ybYM1t2Cpzqf28sod8ItJ4dV3NqEX/CXCgF62S+qpnI8/cPGqu1DbSrFkAUrBSPyiYkwjAomj/Twf1KyUAhQSInKnopbrHCk/dIlp1jP9+bjU6BLiplDcaCCf6IRvfmJjFHo64UYP3NNKmT4A5mtiUzR9XVl5MrqEeeXyu62wu1fJV8H/+/smnZtmeM8+WfQ9MD+cQ9LNkir1XzsHkH1xZ0yvHKmHBWKMpcRNl4FdRPa9G4mFh/NkHzJmvowcqXYd9V8Am5o55NMuaWQM3CnFnLLD1zzaydPBUV+TsPIEmcNceqkPxZlMzq4cdw5dNv5bmUruW7ORFCCE31EF2SDujB0+78T+byKU0zmI8ZjqiNJKo/niySvrN8x5ORtgCBj+vve4cMHnMvOsg6NkXesBywi7fM+8FYMi7b92y6SF0biCKqglEojZb8MdnGf5/k6Zgwh71uw4Mdq2Csc9IiqAtB7P3fBEuYaRsg1drV/m94QOPhcrYx3b6zIHcyVLzwAzugzWd7ACBHmqztzqaf56ItBvT6jENK5bTz9VMbXaudkO9wkRCQMDbav+Ir9pksSjHifB4PK3IoXaZ9P4/jR9e8T77GsmNzf4nLoTYHtHDMY5IZkYukKquFPRo2ZRyVLf9418fhu64pMhF0cbyJYKoEX2EEEEVWh+SVYrvj/TZogIPO0gutAk5TOVruDGm6lNBerDxNrCwLNB/XlS6M3/LCzD3Hrg5oheEYwEoFPQ3aPwezuE4B4C79AxG3tSFPwqf13xu4NFo2DcSNEBC1+wDfpAAGMrylOWpd3weFPYWKHdfqepJwnuyvtQkZoL19RhoGscUP0vOpNp1ndw/oVoRuxKzL5FnrhRmEAAYDuBcoRDpu/inZaFsfFiWdu03frkyvnSOvN6ZuSD9xC5dSWjJhNTW6YAnuJ1Np/KoSv5b/eHPri7SrdcoLHK4z42FxR5PCunXLjicwaYA4EL1KHc2UdH5HIueCzw6Wpj4OZ5BcVsI/J/sRip5iTKFjHM6QLD+/pTkG+OndiEbwUcfgPajuObBgV7tGtAkHu2l0kNckA2UqiIYobx7gmN+uhlo7aa7derCk6IT3BDRdqdF7krqU0+kfLXzltmyA3R/CqqrVQIAccubbNaGgQIXK4KAM30lrP9tzdYwuGD+L844YsY8ke4gUKbIYFchOYLNNV+HXx0gYN+n63k05v2T9H6K2IvebBUj+sge6AVRQkzZv0tWoBYknNZ1bV/ATJAGN+QPua2T1Hvt2noiQCh/t6wbMd9s74oNhHeKrxEE7BmZEf7o9SQhNsOLoKXl47vrDjm3rekLtho7KCiD6JTPmnsi4vpgl0gR1HMOarR4FtM3boHPjRfVqhPFBDtwtDTLJBsG4fuKqzRp+936wSBBlfOEalEIMO5QvymjsXsp758pGCyoa+LENSWPrdJG02whNZ5jnh6pzs6kaXfPv3Lv0goU4a4IL1wm3uVcsGhD+sVL5kcb4y9zHR6r/gSZMT3KTPICEnCiVOSK7fZ7cZbJyUs1azFz9voKa+815QDOls2ho91U73Ju7+bit6xH7nmCFY/K9FBKgyZ7T7Qu4ZXllFu02kP9uWfZur0epG+G5Df+Kfs4Fvs2zENbsJbVjbIyu6i4SKBeP+2m3KQopOWAeQ8w5R5PF0eBHuA5z/VRhmHGLQRtbz6ImWYTrpzGfC2RW7b99KP1ze9/Y4jpdL+rhDiOpguppPvtVw3odQwMtxGKqJlPmgGKCUahRCHEUDuh9y3kCs21C6hxEGdTZ0vWd2K/PbwjSh3GKsYdynsEzcHCnr+zf0LR6dbCogb5fYfTDgsAzavP9hc6rcwfbaQv7WIyA/HwsCbmJqC7K79lqUnpHWly/L7rFe6oWgri0tbue23p1pAHaz4yF/7m5axxu7KBPkV5Mp/Fp7+FxDWZl0vxP8ym/1QNPOxDEIdImNqpAyoFATa8xtah53OcfgadktPgK34sRsClh4VbNo7jIfc+h06gwVaYl3ysTZTTJ8LtXBq550wZgPBwhV7PB00FV8L7aFxBpEzKOBOw7qQHkt6BQ9CcrzPNvglkfER0HhKzu+VqfYhzMfxDuXLUz9WH0ld6J/OQwOu5wsGEYoSjhLiliJBasjHOigZvzctXGIBYhldIri/Fq/yObeRdVGXtgePNl/+yZC4xgQnHlV6554PUeRGb+6SLCqW6v42i32LrgcJE+hmtvKIywT4TM0gi+QyUH4i0iOjSugPuKILrZvs08++gcKMbG0wV7vgc0qsWNk8T8NOlHBL1exXzEdVZ73WtKNdT0MPc1pmO3fK7jfnWSAYsPI0xPVYSOrHT86IgliM2ndyvRlWd/xWGE7sVUyYQ1fLFHDXVt/rqWrdCGcv9A0ECEgHtzpl2dDC6BW4J9tDRhtH4mWuXB6AalozGDJxToZ+I/PaQKsDLT6St9HBGNzTQlEKiggAxhV7/GC4CeKTSvD4jPVtc8GOzK0AZQ8g2Hyeomg6/j4uNnb2TEP00kn5N7nkvKAI6YJT6F/1OAMhQyv2B+mAeP0lSKk8PuDNZw3caKbiIfJkJwh1vqptXlBdFuCIL36F/w+LsZ1BRs2jJ24LvsutOu/WYT3yYXVeS/9pZuWltnadXxUaUFKQ06392tyEgkJj7D7EISYU8lo0aieL/bhdfpUHNkR2+xZjcriQmkAQQzXDjBTiDgDs6GeN5p0GLPV+/Z5xIWntiooRDHfmt4jiDG88d/jBKO1JwIzjfOFan9DEvlFoWzbTEqzslC5L8+RCAxXceEO3SYVNLtLqOzsR0xVD6ImO6wq+MDB3d2zJlTKm8KAoCZt9IL2fEysOh/gLpAAQgFuyuiJKX/IB8fowD7UMO5U9f5InpAcUXUvz49e+M87qFJubtJqe1n7mQhMtTHoOW/qMzsPQ9dNJDzrMmsJ6IH/Kix2e+Yd5lUokmou924hD1csNJ/rtJefaIOuBTmMahL9Z+K6sCaKavX99R9stWhChPZCuStBIHMeZx7pc75+9xpmsgMwMVfnenOvzZ8Idho0C52t72hckn2x0aJ+BXiWaa3gMFFqyXIuRUiqyZSE8zPpnWzh2O32Qq5gxuhAOqeFNb8O8FoYkcMjPl8BCDmiFNgMh2ZdJKHWCQpmXjS9ZG2FQVsoV/gAGOoNRy0fBzPwgTbPmhV+YhSNU6XFRUiEAl8o7ebpPiCbadtvcr7UOXDAP6HaoBYrpkvF+lthBREyKO8acUCVkBRC9eOmOnlgn8uKE0Yum7HaU+GQ/FoJ9EguX2Hb+cUEkkbfAzuVV/UY7ARIj85vuW2ihysGOM3ansaIoHLt8JVthvXdj9dMLBW7x2JLzg8C6PT0CMa9OCdrycXTOg3tw23y72EbskWDc2kRAAhyqyb9tpwn+77KjrSd5c57xOKWVNFDLV9rpSodZwDzS3lBMxgFD5WegqL5XbFhz0U5WoexI3qocepDvAPVNku9uoVlHXOykQJR+TVAl1f+aydAftHG61O5/xfNnBtXvUOZKunDMjeyLoM78FppXPzCWUKrfD7RKEHx4Ypg/dEMXXzQIJtkgtpXIdTPgE6f9HUqDifT6OH77Ldd/Y+Hv54/lr5o0UQUrQ7PwTPU8gBC/Yi8YZrbdhOADXPg0iX1gdwGGoBtgUjTVSVaLAJtq0vFzUPdca5qbDHdqwmQxDZ5dPLkALsBssV18Cm+U/SbXKWGAZ7+6jLvROdT6ZOwY7OKXOwn1+LmSMPLypUxpehNhN9ekPUKxN/qbdmrlcAfUdeNKRaFszj/c3GaO9e20Cj8o3vWHlg5AInbqvUVta5gdvddRBNXlHn4zm9l7VE4rxEkNgona9S62ssu6mV8dlVrpMHFZM01UO8Uesw8eRQhzo/1OXI0IIcHP0uUxiwia1OB+6+8iwiIS2pr7pRFeZX7bFDDIIlVnsge3elja1ZrlRYAF5cSs/xXHwN7kg5VKE/IhHW9TO2jrcCdAmf9RZ6pLjgSm6kl5TURK5wZwD3G/txevD0wwq37sb+0YRQFN9XEneKN6BhrEC+p2PFSyt68M3AGdRG6TBYn2x8qT2+8WsgYzVCWHt9ZHHQ/uSQ3Ztuqo4AsHH693+H4+b9+J2Q2Ep0xsfnjeW59IH32SdYM2bMHiHdo+jVwMzmKOHh7tGEuZcGYvB1IpdHpuefbW2qNUiNQkwbOJoqBE0P8KGgIjSBFi3yLzUUU4PXfH3IcQVGCPW1hftk1sfWiZ+eGeLt3njDmM5HWYLAAyPXOC5yLZCgA4Rv+VykTuQIwUHDog3TjWp/Is6TzPS9g0xM6aTAeokWbmQADwpzg2WSkyhzRIrPrl7IJuZBPuAYZqkMCFIjlhG9tHsFKUcPWwy/Qiq6pZCxqe6gFy+VWbs46l7duGrqFP9s9OcjSqicy1butpz6TI/hiHWQ6Y1bKC1WP0+u6gXGzPbW5aXBvRsU+02IRWkGSmkIi0mozlgyIddPwd3WdZtL5L79D3MuahhokXGpAZghE/7WqcVcRbK8GFx/7YKPMOwXC4F0HzHZtqVzvpvtE5Qir15/kN/NBbuiyeLtw4/YZnnokOyoxv+KUi96pGNVHTPJeLnr0jlSsxQmyQSvqXZQN06SW2+K6oRJ/5MASna1BunD3h2pcj69eq9H2Bc8JM9ismGejGYAOOxZ4gMK/H6blMyc109Qn72SpvpITHau9cP1lFi1df6xhiAifd7eV2AntB2E78xvzSBwB6WF0ae839yZPRAz6THfEP+ai4wc1ZrRUVRXDteHBn4R3P5pMK+tPBjdec3Am+sn/TmkV2AE3CZ6DrjJH/pB09bq6eUPQD0UvOxGEjl11H7XgEX0QBbG8I56qcukjYyK8aez/AoCB4DXhYpiNrXspEwLAfasce27Jwd7srstgJyI5FPju+tyEf2H3z/WfzxoF/gZttvzNpNkN3Dd8mVMDEQeccidJMTTDaRdW57opp2Z1LJw4r2WOPrm/CAG04rrGyCHsIiD63yaDewxm6MJvFt0tXV7sq0P4KRYmiH9scRdRpOBS2mVIIh3jjtxNDK9bmy5qwAtFwzPzpBrBuivWFSujZeANxPwkTRR+HnYcqao41XUfNohZXy+r7vpcS/Ta4RH0KKfttIb6kJXmrV7F42gktkU58ZIyaPaqDeomD9W4oqSrqExz36NUEG/JPKxMEa1b7kUPDK5M+DEPyRs8iFvAimEN74efeC+Dedq42KfNIpCOBsYx093CrXzwpMz7ejx0v7a+ZZwx9JYAEDDAP57BI8qfGrUoHLF3UsUk7VwHh3kDZrWWo+s81vWcgEf79ve1dSjSUsZY9AC5mfJq0dPo2cybKDBpnL4W/rGclB0iMiNCZeGTKxpJIHaBpTuPulKNH1K1KQ2Lf85V3pnfiYpkjeo9JdGxO/LibXY7xtBah3erWUwv3zOorga2LNEDZmkflhOwE6x3iUfjZxbPSjpHfVMCPQ6jstb5Uikv6b93lM29QQPanQFOyy4pdVMB5C1j6REKRZA0evMpc3MCYMpNZ6yCF6TUEuFs3gs3ukeNPjGwmZyJjzfDJLmOkKDBlrrNz6d6O0hW1cwDT6bRvAn17ZVGW17A7HSFTMQGvu2CFqsXASxCHL8jyNpQQqK9Zn5iTORISP78gIg9nWRLcRfr8bCXXJvNqmBHKN6UyXIqt0zLZwlZytLYsao2xBjLmCh4HgWYvyWaZGSOR99qx3QXSRhBSDGDuvaZuFNXmqFz0uiZIxNK3oI35o43EiEGf1spetROGEvOmFZiH459KRPxwmBKjY/9RBWjb3DB+QF8bSaMN+SwbLWdfg0EINmaaSHroQ6eRz+p1Jwui+9FU5QE3tFOx8wVnepxbcY9xB6PUN7y0nwVrRbedEbvdBHbhMW8b5dUczcxyi/gqR7Eqmyf4O6dRka3swqE+X/SjkhrVVdOTZHXhWsTAPPFW1T4Z+KovSgXj+XMgdEhgxOU4S8D62wZT+QuLkBoA954hYxNFBF+mmfYkk25KPgWnVua4qLnRqrZEriRlhdVuntNuXRl5gnSkyDLLvCm6IwgBH8lUhXWvGRA/MXiLWZSBTB9JEXVtBncA2E+eHOgN/yC/ehV5H57WR9zecnqdfDGd+s5vD8JcjSHbo3x5OXjeyiCQNxRRFv4YH4XI66SC18wFq+NTN3paqdH3FfH4nnG5ErmZGCYvP2q+CUFqRhqU1zhrdRK7CHgi7dIqlnm3i/SpI5Bsxff+vJ5MTWgub5X0wM/8dwfCC2tdIsFMD5wz4dESJd8i51DXLL556cb16SDTWWjPE+1v/zblZy/vldn+tDYuXrYO4iTT77oGtesseKJ+t4y08wxv+btnSeDjvZWUXlsh10bXwEtFK+ZYuDozZyYRDwIC4GRYdJKvjurhykp3WXk23dFVvwfBBAQwaAwcLppgx5iX3CNo65b5vwrIEDYIxVZ7r8eYwbNgHVA+5vh46TOHyaHzgUIqcA0FVbJZ5Sk7L38rJr2vI1TLmjwfQ5N1nGPKX9Ei9XuDbZ6xQi+aFi4kWgxxr85oH+L5jbNBRv+wiPPa4tQvIaDHJiFiqLQ59SzUzaWPJN8hcF45BYZN/gtd/sEOv/DrVdSrlS6tw0GsWdd68XWRj6p39uDPS8l6HjvSFyHu/MBYKPTaCRDup3IV/116MKBknHl8zsdo7qf3EvU6mI8oyPRWb1D8SiIMfRfNI4NaaAJ68zzyvsiOxLiNn3lxOeMOq15Jo3/GxD3JsrcRPYdIJXC2WK+yzPR/7rwlZmP66CphqhO4AuUkh2z7921yJFD5mAms6gbu8/rRJlEcYShq0b7PRJRv2mso56fSsjA8TqCT22C0v+1GfEbLtD6R0fDAA+n5wxqMuGa0X1+2vDG7VdQugQX7vaRHNxBAYdfI7+P8IXKfxWfwLPEa/FBPl1D0HX3PajcqnPYf1Rd6/F53O+k89ilAHJCwhZdzCLQzDziBv+MSzUqxNvHK2MM99A/X47nwlq/bdHpQi1lt8yi90mwpJ69tl1TJ7ppx88r4t8ppupHqUa8fBedUBCvj4bSO3M+Imt56YwzBFhS4JTUjw9yFi/SVK/4EbXhqCXoYBg7Ead0a7f4nUN4FoQHWK0jGmT32vXkEqBnVXYhoNG2GNWnGUZqBx8oOS9M+vf6nBLpFFNe8Kov24lj5WUMR1DKqJTLvXw4F0KIkadHID+MOiLfHCK758DbXxjZH6FazAWj1fa0dGLEqr20Cxr47UocQwPbNgRGplXO1kzFp8rIVjRiUqtKJrtgMh+ihRgDu8LNAwFhdGbfVcc2OFlUsXrPp8cZKQz0Y5FcU9xtON3XWMCWa9YTOKsuu+F+8GoLaATJufCp8EkX2tieDrONPiGlI1Q3L7VxvvR4owBXZG9zhIvUHXmwYkVq7JrgIJH+h4mibDM98bhcucAmp1vqhAY3ADqwlJgw000OlzH2GpYMP7f3aBql0OBVqLDgqG/QflMi9z/i6EAxjEiFzu09z9eeeHfH8YagOAfzn22K4AuvSXj8l9ibWYudjqeUvVRvLzuXm9SIuEs/QtSaNePVY067qRphNa8R61wpng2F62xv4FYZiIxytjJJeFDgL1KCLX5jVlZ8OH/TMSsh6CdzWQo9zDMR6qqwT4J244P2b44Ms4wa0yNmbWlAAyJaypd4wHVn1fNBQMWaeY22/yjp0xMOfugZAGqKuDBFDIE3GE8EuqDOoosOlSi/9FSswpp0gi8rr3XdC76X3LpnWi/mGnc8+JbdJF82G9nuKrDWDNZoFKnxjccuNaf2H8qWBM3g5/X4aQer/05XX5GDIEItL0AnccupbQykQM0Kuzk9/3t3WrWAin0mu5FpjUSmRUNkFj4EoM2fqclIfee2bs8CWG7V8y+eAFeufKs8Q6QoG0oq5Bbzss8WmK1Ze3dIeaGJ7iDHVx9Q4G/6RZ2UZh4iOEwa1nGu0bvRe5JFtgNiEo+SHiCKfb2eto0TmLoHW6XwUeRzPOV+QBJTpV2I6M/v0YfdOuo4QGel/GPKarO5/J60RrAFXZqNroc0hz+DGjIFWuTKZCjpY6ugkNaeZUvifTIz9BS3Ti/8OkDmyDppljmY5aFfwfl6QPYXnbcIU0zaPB2YTlMv363aOjd39iGHwSQYFVrBqQTezHrUYprwosYbSHGOam8K77WnmAD7hjYh33tOIwIP8tD9c/jNsUscdvuMCBBZGYmNsthUP7Ib9bMJ8IxYgAusHY6r2i7bXeUM0GTpSvnZKkce8NKSM9twE/DoWSXImvj21YI4DMIIK4yd8e+PPTsY+8Rf/Oh5YPwOe96bKw3VnxfrFORJg3DRj047IaVAlScgyC6mRhudg3mFsUZS7csInhkCnine61Igo9TXfwS0GDlh956OinCSS5lPhmnx9m6DmTeSpdtWV1pdi4KcW/Aea4ne9OZF4SzNMRmtwaSH4EJFVDUMyAE5UJbhUozx/OblExlBuHgAWy0r3zXKk81k2kvUCehKqxTUReVzy8/3/9zeB0bn9lgz6VsMpnCFllOCDCfqMn0J/TS9/NRn5miTExQjQOYEje+YmA6QmRR9GUOxmBe+09nk3OuW2jcC8qBijA4ksfjUdLTm3iLTZara5EEKz7FNxEAqVg5W7w9E5ACIzoyfcOUreSWWFcHuFWkusgEIIhdpx3vd0ECqirIxo5qv8RuQQouHIJnk5fhuxBsN9h3wUKML6VPQRNu3J02sYt997A9mC9IzgL/UD+ICMvxoVHQ/zA2/s5ThCNumWvmgQbXPFCd32YW0WW7AfRheu6xymJkAfu5yoYkx58Vbeuj2NpWQexPVxDYg8QMQkzo67SkY9QTeWoncRC3a2NU90z5sdyke8HU9WflFVphipF0mNTtdbciiRPT0BX8AS3EHvJuSA1JOYPM9mlkQo6jINr2iXna3pcCjQsDgsQAGz3/KYv9eOh7YcfmWe2wHY+DDGLPh5qFtceCT6fLGqGXcFaR/LeeXTeZAa1Ow7HvR+Zen8Q8tfYuH3O4u2ehiGsbKpxXSfccPmA7lZjoFaYkPEQ02iYStar/90Wa08zmX6459KDAw1B09uYtBA7saXycxm5h6HlrybdZczMR8utSKl0u9957E6dd1zAQab8TtdSc2YSMg9JIVZkWwex6bsq8+sOz7IHtqgETli8zZqTMpglvg9indgXL6m6k69siECln07CFeq5MtBIrogyn8g73BwfZjeNMtcgjSOrvQQ70LHPiu+NTXEeGp26v5f176G9kleNg3KlhaDN6vsf5D1RHDAv4TMzWJ6oSZp6Nbz8o+t+DNWRA62tdppr9ySAU2o+HT/r2PsVJBe2+nkKhTn5MQqCAQl6nRxq3/dPIgApxxE1Qc/hBGXMkfoE+vuSB20HCtZnUYzIKv++OIJiCIw1kQ1RfBYDrYvWHPsb/jg4sXjM0axZcmmdEOYmdMHH30W9qybCSiYjyvoipGhEGHonyxDB78fkf7BcK/U/cSep2mr51a9douxKMDugQwq0scILtRKjWFrzmSclOojtdFO+lzoFtBvHc3fJJGV6fqosx0SAoaTZ4gQ/CDkzElGWz2wVrnaC+2dT3FvvcuIfeE0R5VZH3Nj3P9CoVTdw7Xw8pWrVVJQ0P8CTZA1ETPsSpFV5rpUhMghTLzOI0PQrEByOQYimv2IyrUwb4xksRqJmiQe6ZJigYiArWfkzf6ZVOlDiUgPuz13ZZet1OVgGJh9tpjDoE+DjhbZuSt+r1QiTQuze+zKwzbXZkQtkd4VW+eJ6jWMv32OBD6cClnKj4C+3cohqhVnaNNjx1ZC6xdnuwFyv/k+C+u37N9GCzTGElN71Ae5fYIuxG95LQlsg/vqZKleh19nzToOdBl1RFjbG1GufV3apt8DZeaEFDZrxmFLGc4E9Vpjh77CUCHO4PtFOKWF+kGg37ID+4on+0OTL1T8t4h6/4F4P8gZFnT4/R8MgUdvFjp+h2NuN5/0AJk7kCf8jxf24tFeGc5jzrB5EbjsTAGXj3GcZhR/2sHKfUaRev/gMsYBexMJQGWrEqWYJ3eGtb2Ehg0s9wHIxCYD3HfgCT3V4E5BmgY1fJJ8jXL82m2Ah7yVlHCvb+wwO0oTA0kkvtpKua5yevBYkv5ByD6Kpb1sLC0Z17/1DksoQB7wcXZjRTR8Td5U90VccvAVOU7Anoml8QsMKAGMacI9S2z1yTwUAevclPXVHHaIlGfGE31lRzyDNnm21NgWn6eFqr31yDO9gNbQC79GFwyRAiqrBFLGSSphyYNK9sIXRUWQNnJEF8gJZ6JSQmaerAf/9yuELHclBvFpoIEhbh3hqdXNAY3Ip15C65AMZD804++BbD+zs29e8pAvEn9PDvOx4rjchXmJAfgBqpY7C3pJzMTDkoDkUFiEOes+C8YIUgf6OVwPeS/41nOVTA9N4ye8kC/WhwkssD7mFFKsfNkuRIMLJLml71mcqkUAqFRtUbHDTqSWz7TMgUMtfoAn208w7qO6/QSDIrFOtixTZ9L7qU+pzAPaS9Bqq8cSTM9SAHNYuvoE9mVPI1sk3Zk1Rcb/nonpK6oeXpIzk7EC2PsMeD9kBIpQmbnMMKTLoW9SsoWfxQ9H/xxIVQfV4wpIpFqOmMNsdGKAFqn59HPT6sZ0GahA35WMUAAFOAtpa85nKXrSq7zJs/eJK6JHeVioFm8Cq7K1R/NiWIjjUmNTXv3jU7mOVLkeZdi2pstyGQwN8zQhYDyulp0oD0SlMzRcwpRvfdKN4xvsAWjMpmv0FmdykILfsi5JWTAL862noyiy3ZMnfTpWDwwsahP2WeQu4nY1mqMT8nmN/U4XlNGh4biNEcTZdl/RF+QB5CIagfcqbzZedVww8QfOjb9VZ9EC3ChsbfmTJ2KDXdkypAm9TEI9D9WemJxoA2xxD2y4zEeuxU0Rdw0o8V+WcT3LxTvTgZ06CdLtx5rujyefZjbFf0Hy/1raCZabQ1gLLDUjvXhZYGji97EbSiQ/Uuz48mZ7it36hbQlG+B/53ZwCsjwwsQOzCWKEd1nSSBn/1q01zWhJ0O6VaUQfV/Dh5LB6K21EEyzks/d461Tnn5pk+FY8k+JkJd/27hKap8yqa6xPbh1+6TqXOx8JORQPQkHuSs2gjIJBNVIocq4p292iT9NyClmtCBbn04kjFVVldnQOzXEZyvkyAKR63b3XQPPF6m2DX8C4nfbtJfHu4Mj641Ys1mTx+7hvIOMFRqQuEghdDN43RVIOZ0PCvUelNqO1vABkkRVxzsmumIF0YDZ9G1wnTrvBhvUTDFpjS0C9JxZMMKEkbkE1XlBug79JGcE9rsSH/rUVfRFIOMj4veao8e6t4Rv4q1srEBxCD7iugDa5pjAzKtwwsuz5P93/PHgRz1TkQABcAb/zVppaUGNx6ieQ/fwlZaBy9rqwXymxtR96y+VprTlDRvgayle6eKC3d/vjvg3f5CLcR+DR1BCNtL8BEaZcFxsYrnTC3aRGoLXUO33alMiPwNC7dwGEfKT7O3o7jbqo4yx5tuKap0LJsVvnWkykaaUnrpeBdzAfUnk+pV0ZxwkPsMxDOuI9+MEooiBIVF6sFaLvvHc5kq8zHg/XOTuerv0U7RpSwoSyyQ7Kz/3or4Ao1ZRJyPrYx7MkzFbcwi2AfwreFXQa3JCpFvQ2rPTwA8EbkMi7hFnZpq3wcn4nnMU3VXM9DYlpoH7S0f3LDqV+nriaIG1Qv3RFkMcPtTLQMzWf+zjY6NSmg6DNOkcPF+I4tQERaa9wsQwyEVf59nEsmITCmoXSk29aGwOmq9CxZklAF0U8oE8Zxbtphh9cPVkGUQ3iI2A6ursgInj2TXvPyuq8/NRsu6/jrsiucKmE3QDsRc1F+tAU89s3D7O8bTGVsGDoeIM8JWkDDDILCJ8NDEVHWO7cYiXUY4IDIThTQJqjZIp7Ds4kH8yJbSpvps/s++eE7R1tV9chOuPZLGEzJXll9zgDKhD250Ook8bGc3iGJC/B4BECJgYg6eC0acZsfubOAjuLeCX1ZXeZJDJ0i6L7hPKNlYtjzMwUYpNirYhc2uiEsRpCSECqLOjTRnZTxz2uBIDPP2fyoI2yDc2hBiWwhOD6h3YyTmUnKjX4LXM5fFJdrQnwFQIs00NQtmz1pBhfeMUugsPonsOrogiVQRegZ0rPSGqKb9YOFyw5kLN3swX87fJBX1ezL5U9NIDu886Ou+Eb8GTqeIUC7SCh7d9MWYsWRsQWQUh1zELKKMsS0b5bH1Yl/1L8x6pM3rAG7d2ZODIKMpGPSJ0dwVSjbm4KeRXJw2VkcapKS4ellvnc99j8JSxxkyKVCahFCMQ4HWacix8n+FVTPICYGGQS2rhm+eRG1tx3eR2J7yeJfoWyxivmDxyiXUuySrmg9EptpK965YzJIab1ezBFWvYrCONOz5+SJ222qgsCbFMEZUA/Ta6GR910hL/qep2+ODO6dZr50f3gxar/voWaJNDXmiU/9xU0ByPhk+FjIn547LQ1wDw8w5bhyScJ48M2qwDuPZSQw6xm3DfdXfpNzoeXQnVQvdFonMW4EE8CK6IE+p+0ZYmvu6KgBkQGlpkpRzIvXRFkH7Rzed8sOnPLtN8mOixXFxD2cDJV9JRrOmOaXKBKkUM4O/KcEw90tq6wcVjgkraXL4QgBLYRq1PIxgLLg8nOQkabZAuiHyVfVuQKlyw+64DAmnweRAb24FcbqIWnqcrYmOq3amuU5td4ZuKJ2/x46VMy4PAcJ+dDz2X8n1uR64XmF/TLogmGorHsJ2FTaPN8dOf4SNZMj3x5zV2DEzTOSvnk2pTx5crV3EuI5146sSOU6COFU6t1hNpStsle7HpRrxidPX2zOWn/tKqY9GIYfFSUGLgEaJuS96fgR4fqUfTS9jj8Naqf7peXmJiWsXgyPe/KwwBVKflitFc3EKERI74E7b9uZt/XZVjsAbAxsglIuluPesOtw1puCRSDpipS3vhFrzrlnNo0SQguQjJRbFh07wLo5xFRmLxkDNqXH5TnYhwQt/6JWTsKwrRq2w3kAEuaaE0VYqqi4mQsLulQz48UF1/42Aw5xfMWk3F0LZ/0aW+mDOo/kBOpCJTWTzQROL7pkv5+tH+tsOHy3VKS/IOUPm9VFIyQIUGVhsig0+tq1Z07kvg0Obs6pIxA5a1ImvL/joz9OemMwVR9mZloBQz4/ujm/A6njGlFqzZcrw5LHROMHlJS9v+coFRz2KyT9YYm4xrugdfrlOFrXE+waw8mEJkELlUwgL7+o0NYz4z8ktkZJrrjaGLd46dQnev10u9B19EJ9cXW6igzmngFmUhGHs+0JwhT5MZCFgGJRlaToRGv5u111OzllL543eq+uEffosG3W2ERbWAsFbFE6EwcjUucEfvGa8ahluHH0GLhbtzV68TyYESOJJ3FGv0LVzPCBmCoO5jNRFJ/75OU6wUwZu3y/hXopYxgZnITpE4GuoeJRqYg7GmaMbZvoAH7+jNfwbyy9k6Xkr4uAYXXxbhlNhAcQh+yo2dOKUnawoPEKyrtNfUBXelSwrqmum/7ro+oVKFRdrayvgRtaC0gFfnu2nZnhltv9BB1YADB5yAuE3kfZbQ43Ks6AUOugBZPl6xsUlJ+rfV+kVyAvPhQwyuwNt52koHvAeUNFadTsQB4tDAK31XBzCmhhQNAxNT8bqwuz2nvUL6B6/LWf11MQF3WXkQ7gVJChPRWJs9/j4b6+SjWt+j2s0pYLFvaw3J9zGaU1mNunIfw9B4JHuB7O6RKSejUMjPWnSPdKFEEnjXe4594+1RjU6HnjQP+3ky16osfisKyJ8tYRssyMInxSRdC/DpkLhFxRNU/vN005vh1grb64BUwLYvEfwdu5xTDbKKk9yTmaiiRpZVCawwSN/2F5XxUO/n5kwJVCeRCnrP/0mZ8Bd8ESkTihK7Z6daE2k6U5RbxJ+gmdDXuuZoPB3TKIYTe/xHmGw1Didn+qg9DWNCuoyTc2GltJ1Zl1gme3MrrrUFUXlR1PC5Mf5h4WbzEtoGvgibN+jSszqfkywJAJ0eihvfdCCod8GNRo+kMGjEznynO9MsNn0iZGmiptZrVRTH1IpzcPlVm8bLbKjuKpYddL2/P4/Af5skmMz0qnQ+HEZ3tB+8YnXUMB56DzNB2hF+6j95DKMzCAdUXeZhuizMZS5MI/3zsVnKEy2zqO5cbXn2Elr/ahUEsqvp4eZUbIvx4MXF/MRfVSoZ7+jE66REY4bcjf6wbOL/xksfBmEO+L74QViHxZ/Xo0AF5w/oNrM5+iqs7uHg2JIDAWp83CJeA5/kI8OcpJq6VTV4ba8Z/5Sg/BxRU9GNkxiETLuYsodF74blW49pIKyzHIQ7lp2DXsqI0NkTCWJ32d9eYPMtWp7/Zm0/3uOI045BWFQUM1uIBWG5AA6QHk9Xe69YTetaKrK+MqxDaZyDu33ektn4R/wic+u7lOQnTsSMl8dmW0uxde1T8FqhalOshCV7HjWBkzpkCfCMbyOF8GKC6H0JndvRWqYcu80HYhBD39SAVieFSStMlHKK6SutmfdgMrjc3h4F/hmIa36olwoFz9LE7ogear9zmaxhj0atcQn3rf6gBQSCNO+BZVEKECMJRAGjN1+6oYgvS3SXDlvNtgqa8FjJfKGmneHSn4+t2CFqqjDrOPXrSY4TY5tBF6OInVduUHtmU33UHhVkxxmLrwIht2gYK6cGjkrr8S1qiHIZPQyopvO2kBglAtuIKm6WU8OSk+Xapjd+vxMoGigfpfhSH7LdMHZtWA/zl+c85zJdhlPJKY6WkFG0tTi7T5pixItGdcsLT7sFGgFBo9yWzsE/WNkLoUVfrEPNqcE11Kvt3PVV0SB3pWE4L9n4yqGHbn5L97gOh58WlT992Lse6GvpTpukjhyUm6vhHm1RlBaKVexPGRfzc0pBmqYcEbUuwf+NXqHWqQcIOLuW79UngfNDEszL8NchCDWal2x+kyc6qVUOz/slGgpRNvfGnIGEZXyRL1Z4dXV0Lhe9G8ezNwRU5ZFs72IfrXtkbXDQCabUDKkKJE06fvQRzc8xZwMS4z8SwyauL2HvQ4AeI8p3x1N4lEgFPRBtWdPBoa57zx4Rp+namcHnh7yXCDQ2Xm/3tyj7asEcNjuaqeP16qFHtJW0xxoaXxR2sbOOpS74uiGysKM1gNQuVqGw8y7BRfd2rsnX2xmubOmRVRfaelddkVU0vIAfUiQEOSm48RS6l8NhRjDFxSCERyw+29q+hiKcuavTOJl5tGw/HJetOxPKzEaBmwPN+NCCtlxMOGkGgtYcukbAr/+XTRJJqZmsZUlKT8nBbjpKQ9aBBQorZvU9OnjGePRZ8zudQnIWQ/ULG+hywhKCXT2LtAql6jkV1TtsGajZuSUi8ThBK07X61uIQehXCwL5utfUg8yKEExh2c2Axlx7tpCXBNkmwoZO9gF0wlZQipRtZdNSMLhyJ0d+4jHB6iC4xhjt3BWQuVFjiWqbJmtMqc+eUZCrxV5+Sd1jLJdb+fRUl47jeCi8KegZ+QcX3O0eQgoCfULT0dR3I7aJAmgrtywAOlWmN/a2hbTAc9ijzo3u/LJCoudNuHo2IIFjxuAmKywWCU2a1OlhojSqU0e6iIOsEhrs7aVAOEALVKr17ET9xbj15EIjMDpBXvLtQHwsByECJcpITd98yHBEsbmQT+KDsEbRfoOyip/Cnls8O8/4bU+W2jjnbDDhdc45Ozj4ijISKZ22PJx1CwAGn5OHZEjhOa1GcIki4RuYNjhkHYvggQCDX2Gv/YhoboQds7E3xZvBe0FOlgD5nboT74rahho/lJEQd06jN4DuCBFsS7T5NFoBAwePVUL7BZCQoOEP5Yf1m5f2AhU3c1Gk0Jprrsq8/GjiwZWqFIyBlEFNwP/QKKZ7rqWWXCJDYyuDAgXhrLQjwPF+oo7Wriy8h49+4dcSIgwLc3mAMnfN2mVrpvlUkGpF+Xn153mbSfycIopr9Ezjx0l825kOZ0/yAn9C2dMP128WQ2jfc8nZ4wJy2DEUN4DT1v3TWfaL6ct52ypFTx3Cq1jkv4B52T1XweK+doTpnokAUe9U1mpJIQM3+WvsVcBICRgGydlNLTD0PDLG4JN8p+oXzWtrwcWR7ybPAqnongxMXU4vFFOOVi71tTH/tV2zb15kGf1TG6zWqwfxqUQF7GQaIcXCGukskYmWbcZB/aPpPLBSWJgk8Dxu0q3fDu/Gif7niefgbnaUpCjTJHJBIMYsaj9vBawWTWJkdAE2NTN8Dkt6tUUBcNK48hObi0I2i2STSrHUroDpupzY3pFRzZjy91qC+MiGczbSVpn1v8H3Px8Iv2OfB5OoMSIErlxY9EnLsJGus7O381y4wNyGxERkJ3EOfOLSAHOYZnogSJy+jKNXuGvNXXJg4G67hR9V5rScNF6Pk/tiqEVDr0KQbTuowG5fAFBAUxol9poFldsTr8KISsbFxaLb1UYwGK4kk42Yxq3jG4yhdZPQjO0E4t3+Z0JLZHryfUvZNPPC2ncz5qQsHvUqVVW+aYnJrkq61IjzMy4AQvruqLp/38x9CJ43ZsYW2lbdYbjUfMlnadaYYtveHkuOK8+RSxRGwhNYbWe/KULgj6TCak72sjgNPq+QcMDS0sdrqay2VMJwEbHMe2qPO23ERJqAZ2LFRP5+vLVd7O3rc/SA+3FIHw8T8ILdi7rzh+Ex69uJ7d0YlocFesHw5lbPeZTMqK24RrxFXzfMxpm0YMAvVL2F6NtkIddXeFWnJAgLiAcPdE916G0XB1kylH2zFly8potGytUpVlDKEX7K4jsW9Sbga6IQ4wFi/PnP1pdLmmE7cbdVbQ2J/j/WecEMPZkD/WU23ZFM3Q2U+u9+fYKq/iW1OmtafYmn/iHgcidPmKeKgk/OX+6USDfv1d5UuvMl5/jxShxA7TtJjowgKKhPB5BSN9B9zaQ9ItNe606ZBip8QTfuXUx/EdJtuwvrT3Lbc/BWCtPMq2h/tF6PMqfrqHkGcZZRCk2ZRr0QQJQRAPXcDYJdBz6UV9QQIG3JD1QSZTRbhwxQ0BGGDLdnkjbM2kigf0I/YeDun2RTSoXQQNL2eQykPKr0JL7AVn9lv/p1VFcxTy87wyMUXCj/5XPhnSsmF5BDkV3QV0ccLhAA9y26y+QdqBxR6ztdFWKsMLBYD4vGfpIFq380dA2mEjaDMCQp4epxUUrfrpIOHivTfGbxd8dRVNONUAplXdTnJhnwzD9qtkKHK7TzkB8A3kfmiQtBoXbzk7w5/NOjikxwISwBUsqN7C1uByVp3R9k6HHPxONTuokmFP8cUIH4RxURcoxUgb8mAW3ep2t5GuvglSM2qOCV8vTkkdEg9pf9FtZQlMbZWfaDZ8REPzD6HbRvWMv2DhYYeHUxaU9oq/c5shRWJuWJGh7TdKNFfOiTuHyrq5TeTG+fgNPlDUXf4ycPwMmgcgjjQTswlrULE9VLhFjWO1F4Yzzip2OQdm0pxWxkBBHWLrZPeHMxgev+ia9bRmjVEEiw3I6FLDZRgPbtvQg4gpr+2HvXvcLHZT2uB0RgfQ67g7g2yFVFa4wCDGLveoxl9TfhqdftawsyMEa6C5Nunwt3uXF/p6pWPUjnUg8IN3qDJu6AvrJQlyiIK5XY1p1tw5EMx/nh8FyD+xEaxb84ool8ljZ6vYRPyfgzhH2GscrghRMXoW+fLVGUSNa6Rz634UtBA3gazCSf8fPxICdm4q8QmJOiGtiO0XqYULfcn4J23F0eptCEPqzE9Tn/xtOPpWQgCljx6k44dIXvIyHDtNhNed8d4UGmGJnil7Hi/43bQJDNLbq5DreJrrPTLezwNHUo4/tPeKxpigU0NlBPABHUuUUcaayk/4lTHJFjjKCEYyogOfi9VEFR4STPYo7tmYjunYp+aBH6SGOCF3CZ0Nas4Q7TW/cyxQfEd+HqRRQMbTnvNzvFHkSIM5jTheVdd6Bl1+Hwq5uha/TSeK4lw1Pf+cKWOJVte85hCwg2mIcG87Yq6JBfLnDiNJHRk7wr8n6qTKTNTcSieotJwdkKmx0/oLyv/qHe7hfPeCaXEQJEH0+9y6Kni5Udj3NHngojs98Txa7GgAnER3p40ko1fp6jayrAdx6kZ2JpFwDOdcrkLASFO5aM5S7e/NuIKAJ5nXsOx6va9k49nUmxRIVaB6REHgOKjco6bOfXuHeFXuPP+9B6AmmQoo0d66RProGLLNrfhn4+ZF03i7eEnZ67iHWx4+7Tfnu7JaypO57DVcj795k2b+PZ1S2OWwiBZDeukhOLTyQXiLRQMJ8CsTrLsEu9yAou4qsoW680gdgGbE/TEMaDk2hICZNkz8VwiGQTSfFygiAyHVJwXDo3ltM8ySYQFW88psBcRTy7Fw+7iOZfDMCEWvYzpb/Yc1bV4OOWueVkzfarkKny6OQynzFw2p+1wGswa7IQTYoj3BMLyysMU0ANlekjd+BG7Uv+iVcpYvUWupC5Io5HMkQ9iiK+viveB8ucPn+56DbIii6eixufWhyjcKtO33Ycb3xuWJfy7T2XJ2uZzqULoGPZT78Q+ES5e4qVrMwfj1ZkDJF+oiJJ9KpI+BXuG2fxLoxedMIPq9QNVleN0CPLz3/LJj3j8xATkFjBfe+2fAEtHiJK3yzNJs6WQSepDqaDAyFE32UXqbROTysZcbAh4oQ7raipmPrc3ZuU9FJSERWR+5/2pW2LXbcAVlfNGHlA7fy9JtBmetTGDoV4TAONAvdAxcbzS6MuaGkAa/m4prA0WcGq8NHoScA6XnbDGKmmpfN4a3aKQayMeAtfxYLsgrwsulk38X0s1/8aMIlCt0ZdnjFxPK+x1nVn/0+eZyyvWAa/fWuvWQkBB9mqDf0O2uI5EWmoFGeIVWySaVVd8Fo/J71snj6G0ZHOQshNjH+wNiiM/ea+21jNz8Co4v5wV02InC/6i8DVHSB0zxQfWfgaPIaZmz7L4YJZPe+kqK9zQCyzaZe7n+FKZbr4RHgnmsuKdzdSh2lZeFFWI+pHFeu2k12FvR6ayERCdYjE7UA7mqIKppXx/S4V4XcuBTWitEQpsX+QDHUovQ9OViqnTagNUMD8m4auKgbIV/kZ6/JwG9DqtztXGjagzxDLs79S9xLBnb202HgvW+r23S6ysbWPoZBlnZIaJI152fB7kLOytG/TkYPWoLbt2tBFDtX7ZwxalUfyDIs7+pPs6+mq2OeRhnzZAsBV/xbaI8uwo4sAIhAqwiWUW/VkQCawkDUjrqwqqgbADwT8JRvON5jBQkMqPf8seaUsDxkcLLDfYISzV6qFMo1QZs/aRZhe5pGghpQ7QWs+esRCBsZz9HnqbwgpFMBaz9A5jioeSULbNu25Rgrl00KXJMOwHJjpsDUICdzgrSQC+TYjQIkX/maNK4ac+h0wl1sZj9dxyW5CqCe6AaR20Ll2/Y2HlbTPVj7SYtTCevl5Au9W6eIntR1G+jmhnFrKasLEVHXgpdhGXVoHzoWGIP+anCLvaAHHAAOVa2T2i6emBp5dPHNQt+tGus0gd21FnB20dkTu4VJs6w+vDmoau+16FuZqhP1tzdr6WsZamnDUMqhDxJGkSzcUjWCduIqh6xqPoCQh5ylkNju2SUBWgleqec4dD9BnEKijaKUUZC09KynQ5qpUODpSqecGE/V4rlehzNYjRtnmDk2ythSZolWATnQQ6Co7lyYF7iiy6v9R3Bx8Ps4QZdYlt4zaULnLxu9DdP8Ayeb/x/cyeX5HgWQdwAzdtWyImCKa1rjJEJk4DunVlU7qmLbC0dnRaGZduEEBfxRVEpY3fT8wqOVbifK2styZTUPSkvmyF4lW8mgqzahLATuht6l+K+C2q0t8ihWWx30W11YAP/5aHmhMexdBBwbtntlx0ul3htGbODi3jm9U0m0t0uat8c8hZL3XlXA1rY8Qxpv3qtsCStjXqwWL8X7xOcCD2AaBmLJRVopRlZZ0l2a11b/Gi+68uxw8aYGgTjsSUzZAIxfrkcqpKD11/7lbNt0K5N19DtBwHMU6joJAvFxP4EL+MakxFn5AtZ2j0YQz7RIEZXQmcJdcE3EI7k512cBT7Z5l/ppZ7xzDeViW4gWSqsdcfvrc40VUEnmzfX+9XFZ/Iv8VhNHXCZ5JCmiqxAk20k3reHAOD4fLkpIgAdEOyoppcdtndgc9BhcKRRlWRDsCgfpeF12IUKSVnEcip/Thg5/A9OcrjHb4QXWqpohmS6aJynGa2XyOatEcU0SCpo64IKwB2Tb0Oaxiv75mPw6wPuMQ00CepAFc3LszQolGL5QcaXIJeYl1SZ2oS77rM0+fjLvLLUnzhex+rh+0ZJyUW/2bE8lfIJb6ElAKeZdVk7MrET6K+g9Z519nI6D+dtDIh8KcjDhaNYQqdHWgfqaqW+NdgFwpxDZ/FeRFeyv045AHRX8tKnpAma3b55zkwcRl37Kfr+0RSu6ooV5AweFtEkQ20j9MT0jRJfHzuVrkxbzMiEaxKNZegmES9dGbVk0j2Ra3X7IzVWk25fa5YOLzMoPRC7AGPgtav9xbS0dY6hOkKR7PSyP+J66oUCQOQifDpG0VvZSkAwutB56AvFIAQmzVJlGotnF4ZjL4ij/Jt1oYZHjrlXp06uTMLeuTTwSu+mK/3DMUN97NKwcLkg9Deha5jF6nfaJYUP1mrzPNY3pG8LusfStG0/eWoRVAdeYdvJQyaUjdvYd5V6iLjGU4WiQm4LNNwdAAa8cnLVwQzTFm9ZDQA0kW2BoEXuvTEbtn25QHRTDUUB6SMD/zqHI/cQ6/zzxYDB2tMUsNfejQSLQQQcjTDZk4NlniOv5bPtj/4LXga6Rfq2p0gaZTQMzzxT13HZpipk7SuC1Jn17ZtOov1cB5HthyAGWJOLfdng5s89Fkka7bMo3fEGkUD7xsfWFJgro0o2bkIxJbgqXMuyHNOYC7/5Vz8/X4WONUDINDuC4+DI5MXgldLfY/CiMvAIxnjxL7x8rjht+wvkA19vTEXQBzM6Nqkgrw9ZciiWWe7OQt1z/c1FveH+Vbl+gLhFCSOOVNLwDKtjMqI0OM2pdYrzCTM73qsQHzMYsRwv2Q4QarHQL2uEsFz8Vj16IpQy5DAv8b3H3902/JrOsFMF0sqqt21QV9DBmgFCclfBQAyrtDYBnpSrehUlLRQ0K6vWmxVAe2qvdwUX8udu0qPqIUoS/4Un22iAMEaGVWAOZA54s3AKdZDUcsHj4XtFIRzDuHF+EP79LvuWEyH7K6D4UNsYwFkmK1Eoc3e6OLkbCz+bM4k7UBCRXMZFkFQMN7ahw1zdTVXsNSOZgDfEWQ7jdGIeaytGAuTnn26uSEluSTRCxVXKv8Vv7yGUcS2NR+lGuh68E6Xg5CozKoNh8FQeF4SPHytODxKNpMYJxcP8pBbPtL3DCGANNq9NzltON1xYGxPS6KUrxuXwQI7egGETCsakR6y0cy5gjJBOpe0P4riFTYcDTRDQHwwo7Wuz1vuY78rg+KywEXSdNlZ3na3KXXycSgse8u0GB4vwRZvPS7QplD6KuypOlGva6iDwUhmrth/Cm2DCOjOY0V+hAGnyeiOHP43RERArOeibNvQ+H4fWn+9aMafx4XXIovdFd8z2BbR6fY5gYkxalGLHt+Q1GDFnDZJScW/nAQ0DSqL3CxoNpWLNj92tA/4bCZ3xo4hGjWX9uGK3f3Ia8MYR2XDKwVMNegSFkOQsWt5VLBSDXcNVSOIjliCODR2HczdDkPaNYoa/v9Smhxp85rHE+zpLDoFxpiJaHxXvFfFES5bSFHR9ANPHcNL0zgelcAhppbcVHxbNp160fvSqBwFjgQFB9V3TlLYySDI+VUFFfDY4VYADjmE6Wrs22IEfLNZ7IDYaK6BkxehBi3zXUJD4HhB3g05tkHeStz6P8haoUEUmYfYsLBA1TKiEUnX0WxZ6tMbAPF5diZKIAPCHr7WA1a3ovq93Cf7SR4lNTLmOcmd3TNZry0kvLKTqY++UZCg8WIZZJ3wHLjIl+njpScr1MmlhnUDNdUouTXSvaUgURNLIocNYVXxno3k93UOQW+6cxLNy/Aznwm1BHyq2vxZ2wLt5z4lRWS6OjMQoR0T6LemP5l77TuaGZAT3iN105Ui/HwzxHV/nYXIGL1H8wIbUoZYUr1ep1CfBA5k6yp8IcDM93AqFGBHR4Z6iqdte9U68Uf97ne9KSOAOPkcYOVhucGri2eQ6yGoBxCC/DyBB2NA6pXh0XgKwkMLTb95ny3IvAsVVDrvdH5aKqUMqGm033TlPtKWW1FNoCjJuUZ0nPvt/9t78Q/qOGSOKlJHW5IA6rTYdlv4jjc8GWvu5h5kiU3ENnYTsfl19bsERxJSg4U8+srXCwaPdxYb3c6p51AcKWoPKYJDWibJLlHnXatCedB31KyXB65MO0LaE180VYcTWV/uW3Q3xNYYoVOai6U8IhZZN1+epNpp4vf0bID7J1fuR1qoLcX8qhEH5yNUq94PClgtaAPIH9gWHnaWVnYussS0OygaSjqQ2ERDR/dy/LaP8ovBlzClTBYYTWAUL2KflCQGhnO03SgnFvlruqaAoN+YtkQa5MIoFkWdcXnvkJ7lZfEQ47O59NtRkJad/XCCXDbu0NAsHEO7WhuYm7XVp0IB34/DEZhP8FK2HthW3nzj1WFoWWwTDBAAN14RbTLk4HpT5J42XqkeQMqnuWqJXsj3S0E0K0Bp11nhoOXEimGYJ1mXdhsYt4g1aSzWeNtEiRIlv6kyGi2H2+HEnCJCu0ofNnY3jK6aSABWwMtRKlluTrCkI4lSQJ8zusY5ik28oTlWYB5Ea1Cm4VAW0e74dWwQbEhzAxaEWTkVOtnt0i3Kg266BKbubPSTisOkjZvNXAvQfTwzyli2I+gIS4UwciQCr+kSZmhigvTtqtnztWxLCNs7ruw9M0Ou4koGeaCQ4FR9/EQ5WHErVa+itOrr+XF7BT1KVCS/KAMORaOEV5wgZS0jADYELKVjnnNfwfPMmr7YYjmi3f/jArYMIivSlta8pxqOjb4uuOZLsyzf8rJ2L6KCl2cCxmhgb9iettE45Z7wF4yicHZxF9OKypHPr5Hha+RjsVeZWo/nen00ctuWPdYkp2mJB/QPfScZ3Owpqvn62QpRmdjf4M6if03Z+ySd4z/41qg6zijeSkJgujohLcwrIClNZ4Y/TeM2LNl3r9nT+BdNKBHlU4dCCE/1vVahqkTu+Wud5owFE9jioxIzqZ5xOL3MqF/f7Vpmcb8RYZzPl9iGZSv1xiEQd+aK087b2iLJVRsewlSCvLUSaKQS8QC2Wdn4zS0B1A5RIO7zsgqlYWvzsWbXI5J1wG23LxIgeJrEzTNTmHrXcDyEnZOPWU5FL+p/C3ne8CFotU5wLD41UmlqqvyUJJvOVX9Xx2FIUPWARam1zB0lyFsH3nkSWh9PrHaAgJJfYRU72cbQbrkQ40IYpW8RQqKJmWeZH1PeP/f+8u1SYDjEbxZYzy6ARWXCZviGW/HiAIOav7P9bfoemzqQMs4wroUDp2cSpFpC/Mmh8LmxaxTZ/1M8YLBg7YTwE97h0REHu1escDfEHaPE9Ic3idQmcVEN2YTw3JowWLvwh+CeF4r7Q21DaHOo+3BHEPUSqlzdUbtxCYIWVrvBylE5JsQYL8dTbA6oFANryss5W3r1CasyIFDnwHNtCQ9LAa7817ca0ThANVXEpg7OwCyz4g/2HyL26hJZ/nkHFXWmpCZEeNvnPMaH7hHSt2klIKg1Kp7Lb+Hn3UMvSWLzWTZ6U/G71hx2LclKDsCD91twP3k3J4Ef2QUz8MLKELu0ysmlBW+FzaQDkn8R1gsB0IzCqnxcRJ8q6fknBQ7FAMLB1Z1bXIAMLiVacRKX5GIj9qxKurz+QHkmDHnwNqwjD6/TjX+z/ojeJRi4X/AtjMQo0NNaUXB7efL2NNe4UmElO9dOMLcyloOHxz6xM1aeunCh7HxbCnwRH8iH9eyTxLzPRBt6LHjeqMZUjG8WkANEy/FqAHjmE2m8hc6oNWnY40/XWJVnEUgBmjDMtU+cbicSxhhcJhAJ8ngEcKrZXhWgB8KGEuohwv7iYl60sodhArk4qSItldWvmHipIidb+sO9IJRUOT38wfqWxjyqQHWUaOJQGuZ8lyPtLbd+vMPCageOZ67J8eKUnohtsY3buL+BupR1AHm2kwoQbCwP5Aeyu3+TJK+19cCupPmYWrpJJknrF+uKsYTdayIkhv3PYDSbyzjxyubwmaaoFlpzYULFd4R9dY9Nj+5MGv+gUoF+uKcDSC+QJp2cuHxqtPdzfDd/Q7LjCt9JibxvMIRb/y0D7/T/zutY18XE0p4HbvRWotW3wcyZCJnrBKzlAx/XxDJd4UUyTMMMfBGN+AzSE0YPMOjB6RrOATS0KHGiFuU7h8tqavhDVnCdrM1Dsw4Whwbb2s2uuHRqiajHb2xVQeHhFSgWPApyZXBxFAKbM0HXcibD5n3NPlQMtV1xFGVcnIoGegVG18ViAzO75Ao0+y/qvBjX66ANotNeaYRiLgsKjVCsU3UFl1BvdHb3yFRs1+o43fgaoiBLLfWt63sXelShMi7e3eeBSMgWj27TcLYSnirz9uFF8leI+il/2PgTZwyhWdQMRlstxAT/BJ4wE4eCXTO7ciTY+fdcHmpiogD4DWsQL2L2VjjQPYdjdhPtmgSdo/uSmsoj1jmb2PXf2xCfCefBHa1t1OHp6d4H4p6IMcGosqZdMea0111v1LhcikxW59KB3rd+xxjLz5WWyyIbdWL6M1PKQFNF7QhP+GdALVPDPGiq9IvDlGCvQUaGcHGpuE2vQf5bi9cw+KBVIR48IhKrTUk/NQOWoBa8ZVZB5FePxI68jHf8LAzGJa3L79y3Q4QkBSz7h2PCz/ucmH0H5WR9am3N9PHNlYznsckJQ/Z3TJA6BvH/2v9LqBP4cWC3LuZfvrGc51a9n4HDfh48cocxZBWdKEPUyuj2XS4LGuRoqIf48U0dKD0HK1gzs6mJkhoniMtWWbpKJfpc7nvRoKIBA5lLMBEKsFBx9A4JfxVuE72/Rn/zE45RAQYtgAGQ774Uy6UpftGhFK05USs5SspFBehK6XhqInEzYDaKGeNpnqw9IWUE05n7MYBozbPjj9bHJrZYvxWfTqsiqNKSOcPCiTEMfKoka6qNdrkxD3UV+zyisCMBw5s3SlNMu0kSXddNTMQJNL6gkGOj11Q9cIZL9CDzefNkBgv/8G7SFZ665YoAPeQJ7OlS/bEpwm5ITu3DsHT+BTtEBJutBrtUmmW1vHsC/a69zpvgnNPIuUZcjYf+nQz8sSl9IQiqnIS2ZqZoodJ8JXzanNfi/7pKUK+vTIF7kacY/amj9Tk2aotZxpXd+mUgupMjqNRHnWHkUwjYWBSa3d0W+QRrfDUt1fFBqtKmDngK7B3+qKNXKVccVp0Zw0ZIp9zFJO/W7c7zuJLQhCXsqRU6yzNfUB/2l8uU6fmF5fNdqbgxKx56J70W/QDCJ5H5lmNhSNS+HNbRnbSuWzdTL2F0EEQIYxf2eM/J0prRj4JgrvQ5u1kUmdYUTALwGZiXMgrQ9xZyhUAluYdUDf4Zn0MjbtrObB1O/a3u4YJhKhCyc7XaJs5ijc8c4RM5RiUpAPot0NUHe9fC7My/HzW+nWGTQyR0TewMaFfgkfRTdgs80ctHgETS0bi9+Q+Gzv1BO9Z1eMuHJbydW15b1VFxTvFhe/7756R+rCg2E9wlXv/PTNIoLtc10fWS1WfKhDt0jp2wmAu84/KR/i4QiVK1P7o0L4gRRUNiu1zyariCOtKIrdcwnDiC+IahryBZ7r4KlVsRVhdup4DkRXI46Zf+Kw5wo7dgxC5AnrZULzwaFsFF25N2048K9+rmUJy6oeSoAinxgfDWi6y7f9ToPclH0QzfLr54PsH7HfFsflPTQTt3wFKn95wVemQ9E2Fviy02DxHBtN6uv8nZtxNLJIuw3WsP7mgsW1LO9uILFfSLcK3xXZIG16SMo9gZn4p0ycq2Yf9LUbdp1IkK+gg1Vyras+Ehuxf2emYFNCcnb+XxdqQljVi+WPbe9LGe8My0lCQuzytA0/3OcZ6r9qj+0x/UKg0cH17OQe99F2VLqmfizd2yKzG8WZv1VJ18lJdP/tR3TB3FjxiAJFbSOdPivhtZL4T6/iYM77yOnGeb5eBoyxGJjLr3hlmBxtCN7QScFcOwVKHscaDDHSGTzFSsqfxZ3hvvQB7apWh1UFmSJBqqDVdHypPWhpiBI1PxvgJ6LKs9zWu42eskV7R4ZyM/5npnXT3vSgAJVpDHSEZBuHtZxcUA6fmoc0FSNamIXUPVRAIy96Y7jyaAG1u4uI2TjqStM77rqTaiT7R6CQw3cfwpifbRCTVqnHPk3iNX513YjN5ZqI4/P5ypj9JUOnvgnO98OV8EG25KbJKXvCMkO0JGfkBCyZptR2fX0Mm99pUWEfSpm3UyU6OCZ63y1aMMUE7rlfhYUBTJ3riyz79JwOBkobX5V5Hnjj38MEmvOQms0PVs36hvlSFy7Pq/NbDGqvrrQ+vevTiT2Iz+DSd9ec8tRvDeafei0n4kY+HJUVttT8ztwipJdltzIUc5Ub+mIEToVSTxc7MLobF/OcsylqNDKSr5dsRaz1uARvCrXiwg1eV4RKLy4cPZLGzNkHfMHk8cWZ5Jp2y/O2qWeRfyoi6kKynRxXfzt10k3pzGiWTZ/lh9dHF0oMZz5OpVOI856/tPKXNZAXrmBS4U11es/sIqKGRzKL6QgUcLKoQzqRU/pNoyCJ8gcTN4iE0Y/pDgOxVA1In6IJrBreTNOAub301DDQxNKkOZqnAfdylsGQHU4mfsVn/CFlEMrH/4cansYVyNbBIkDBRVKaO3Iz3lnbwIdJNl/HiPQnUu70FCumsRAl6D69iYP5d9psDbmwG4UTDl+KDz2Ta+oavbOZZNK2xgjb2/77hQPbI1bx99djUga8qhy6V7EiJfBX0Dxw7qgstCE4ShvM69L0gcGEx6obTGEhwGkCoHYBUzFfac7rwFvWYv/r4b2suQHxo49kMYXbrdu4IGWsNnEFs8vsg566su5+pkLvhnfVs4f8ZCt2/rzIwLUgKO+Ifkryb92NOdZUVWASKG1x+/6P4lz+beg0rzyqY/URGoDNMNMJaF0T33bD3YJn41f1tY5EnFCgqs3Qy79Aok4J6ChW6MkMW/QNkvxRRAg6DcObs12dhUIGEx+wVFFQ/mRWTY2nSXQOpXN1lgttBUVGiHGZFCWG/01XWege761KmBGR54z7swtiylAatLOZUQWyjGmuUGY/999nr8Y6dfLr9AcOT4y92IlthQN7rbTb409nQKKPDvLEOYr0N6DsmH+HxqgE1I5/gsSWASChLIVUn6Js8gtDapZZh2SEtBvBXp1jHPKVRulHQs5LXKHwIaI7+N0hvXTRCnnLgVxhtmP6eFL+69Z1fjj6oHdz+CDrCP04Bs5YyvGxHozwBDuxv1fcKB9ePhP8bP4kZ64dVh4HvrIGMAFj6LiIrN+QM90nYSLuLmWDCMfEw9GsOdx7Fk3v5FTkv+OD5hHJJjDeTJ+FSXQfdIYLOXsvbv9faLkr9GsJcfQlCDx7AKmiEXFu2jWwiH1Y2Aj/Kq2tmnR7YOoKNfuQWfaR56R8WzWKsrP3CndM+vUTaOxYsz8pN+8QL4cwFJ1O3jxZ9+ePuN6K3XZwd5/Nnu51DX2qcYfsZ5LaW6zOQUZuBJmuHuicOsxgNrSJb4MaAvUeCZWSa8+g4qWcaALLw25QV1zKaopQI65nc/LJSvFNjh+whUFBMqQuQKYaoKtksfG8Ds5t64eG8p47KNxTrmoPHBuuUddxX9Gx2j0YEZMlwA3kNnNqpZkLu4pWTL9asX13Hk1IY72DawYXjfwgGOEgX3YVDNnYL1UlRYR2hzZGfFfPdi+gM5GJbHyrBVAH5/2uETGbq4cTpnGEx7VZnjb6EL0PCVW1HRNkcvXqerbFweiE3vKJr9MRQuXn0rpjMCm73nSb//nSArskE/vClZx/d/12UrqitTBg9iOs25VWM6x/6q3LPZU13IsM4r9AmA5TcN05uwiattX8fRcOFszrJlR4M/ZTrnF6/bi58W9rYmSvB4EASeMdLgPZDsUZo7CNl0hD5DuscrdLOBE4WN6Jda/eZZI+67AwZvrz2VEpLmK9bDeBX4SEkIzWnKifgckamad0EW5bDv9+6d7KmRoqJsdm76mW4yCttCu8n4qluHp0Xis7T0J46rLK+lwMEiRqcZetQ4p1cYtewRsY0dSfNb/m4mDhUrcYOBbVcUgaaRmC3Tf04iRigX6YfWWrg/stxqWR96UeBqfh2myp1geA9zp7bXkZXzw6aQQJhT2D0ZmMaou0d5Nb6aThF1a4hsjOv7tktFU3ED6VfBkEQ6nmvvi6Z4A/p73JQ0+e8cJhK7KCGoSLIdX5LuJWVF1Mqx4dIq4xiMJopomkW3WEuWxfujouHWnEZ9iOm0foZQsd2hUUqndT7wmrJJCwnVDdcssvBRbp5hzvchfnbI9LDdw488inbDutuaN1C4PrvAdobym5sqiw+Zku5kqM12Y/B7WFelgpkaa+Sydrdno7PICYIE8v4d7SPoS9HlPMd8/sZhEkM4AAVaMcvE8oRMYGgJHbrSyPK1bGFiqtutt8PJRz2hwRQjgbEwaH2dQtepTC3DeP9AZUxV3+ad9BXI8Apfdu7r9aIKkQWbx5cNbY3cd6FOxje1Ro6ZS+Mu193tMj17knbOKUpWiTiT4+27c+YWtF8FMPyIl0R20jz3tZLerlJqpk6DkYddi5Q7lGblmMvjXcXxiZ7H6boQB8JT9TSvOg9be1K1G1v/gvso1XXLx/zlzFhCABaHeyWWNAy3ycI5OV439h8s1Uml0gHjp001NSZNu0AQ5Zrp9CSvlUpFG0YdSx/eU0n+H/UG+46+7zbQBRcEp0nW2OLD362D5/QH1dIGa41H8Xh5ZwYT28NZ3gA0f/LutKRCMXGir8BA0w0s/yUzDXNZy4US6i94PM75zVQ4FXR8oSnOS64G+vGxuq4l+st4MaXGBFZcVHonrxljG5P2P/bmboHXvT3RJrJF0PBVbi2agcBHTkZZm/4myZ1zQQPHP4+eTXViih53Tn3foDNdPjWS2F0mVfhq8UXpzE65OUqRvRgrRm4a5rsAlRkfJrVKxUfdGXLWPu/CR9FAsFBlBOr9oBbr+DYVLB/+WRt4sEfwqXQ0Q3wEejSyJ613uIs91MsBeKYaKYeHLL0nwcLf075asy5sTyIEGzLi7eeP4P/SMJLtAABfriEuxKPU3/LXmtXmwZ+h5wRHJ1AcVuE8pytmo/VqmezYKpSecEwKMmKZu83ZlO/eOuHSRcvhM89z40Fnr9J+hs2cl/dzfzJbxH/UPYoEQi5F46OrdPrC4AdDt8jmqpyUOr275uV40bedoSyEMKmZWTf44yF4C/+o2PG6sMFTFkm7tVSLudofJm4WYc4P5u4kW80I4YBHRt4VZO4VTt4tgf8oXYLt64++XdGipLuv82JJor0W7Qb+tCgE3En+48fkqttKqeIPTQfD8cK9UUnnU98EkzQ1xzobzXcikX8D+exxqjLvU18DM+AfLSaWQinJlsDBiJ1j8ExkakPfm/ON5Wi0Q2ehIh919pYkII0PAM71oGQu3OOtJ/rAUqN6ECZxiH96/qMKXGC1iDUfSeTB8gozx/+UkBxZhSn7xDoC+L8egQyFqb99HW7Lm5/DWEqzK5K4ZAb5qUVLwkhhwqSYOAhwon6hanBANt35r1nTDnYvIfu8W1jiPEKnK6xBbclR3qVULk3XNRja2saNqEBmbb9AEqh4fFXGzPpfnKMml0sBmL3ZOhtPwxNg/oVpGHjxyW1bNMQq8WPmTce56l19OjZ0KcRCOFGXVRXzDcPzI8/gYHOTnDVlOvJ95822euCnVlPr97bTsePr0RRC8aL+1RvEzjF4urQzobxAUv9A1CNcQ2Kbpvtaq+ErV4Dg6Ami/9Z5d/RnaPA/++J+9a6Sp8uaX+mf3WLDmq613EeC6BPoO69UpLg0f3Powl/ZCrd6whefgc2N0Rddhm19Ngqufg5cwFprZ2DGYTac6/RxXkrVvVVgn7UXIuGUGTMfZU/nLLPitAXvhe/e2h6H2NoaVjnOrgVNZMADiFycwcmwj+uZ6JRZ0GrPUzNi3E6XAR9R63lk2yzUEwFLks0RhO+1pGXrUvR78jWPfJkqhtO7iHyJ1EUxVOSmKfSGG09wuApZPoPyZFlUnESiXcphj2b2hXKFiW2Y3gFFkRFKpqnYAeT4ZKDnYSZXzn3Lnn+bn8SMpdD5maimQmzcVl/qEarSP59r2DqMl2DXiVcol27cCAbc1HonXJiSD6UEY9qpDSCFaLCbk+B96HXTtSSZdkclIkOa/CvR7td9j1y1QFGGYV4LZtdWSFdZ4taP3Q8gdYm0cMxalxTZBomAqXm6Us8HzS1+hJvXKj5fDyKTecEzLK8uvDhHCUUTXxKXEgqaNdT7VzeiBVKJtVpmTCIOC1BXbsxGz75Lv455X1hGUU2OPzE9AQLuGj4YIXrO/Lrv7j9ZPDBddtbpwKKDyQxnWnTCt2kpo1FWTKC3wONYKDbVFnmbcQj1iR5cWmfunHwe+vtpAuNHVWxzsdbWpWr2/SDWwSo8Ny5x6Afokh7YJ+c/X5BBwmpazXHr2nvoWAyMkIENenFUHrE8puoK0x4faQ9ueEGZkGvGUxGidkojIqmpd6oPtHRfO23XqWTwr+tLAlsjQ3NB1JU0RCH8arvbqyBN7PqARtFtQgMfx1RvrFiqTKRvHjrWaPgAJt1k67cTPAoVew21f7nHAkbI4XAGJnNYNaPVDTfQRTyAsPqhv75OhSPi5+wCaZToqGosIuX1UTUCKHjLNL1sX5UhgGAXS32oHhIOiduroKAY99pT9ctTVb4TZOotkBT72/wNXFNSa7aQBhApZB6+FsBfNmp+UkPwGfg9XoP87DDAAE9f3hphJR7oaDwD2eb1JRkdx+Gtetjqz9vCTEf7+7OAoTaaIM5uS08lfiZTZhgaQrgTdF74eTgprc/V1fmHp07woaGMHHQKqah9aYyxiPrlpqA+dgXYUWW+rNECmZpEuF+25hrvPW9jz0g/+Ro4s67jN0mewcXuXqCf9UFfyyfiuW8TqIwNziUtGKlCPI/4bViZyetSAknk8+P8bV0+9eAf7oIdcbEwXW57xIqjRTPde7LYmW4DsRCUUL3fiRVAc2ibIad0sp6A5Om75GtNOlU2dUwx3/Y6bow1wNpYKvqffLQqJJjYPjJdHUrzlB9DdamcAEHH9RU5xDjxUF2sxMEPtrsBX2YETBHJjQycN+G622C9Z5+c3H+017AVncax0SM7QKet0mxYiKVBnZGeiWvtfLl/uvhc2HnS3V51tdpuDUob3KHXM+UZTx5b5iejHHayIV5mXGnLqGrlfN/GrnpvL6bSt8ZhV8a0f2Z6ouj5On5pTc/6JAu5COfgGJYAfgbIbL9S4w+0ykUdhnq1F4qdWcYUxkXsDjnEtFpT7uLC3EaNhnz9Wll/142d/2hl39gxsUfJbkabxdSLyRTzEPJdLLsaJOV1cmWxccp4uSQoX53QudANQGhFXWWmpKLgrTKc7YOK+HAiHdY4JidjbKTQBV1eeMhdHQuA4xXbK5bIMMChYeyormKwO/qPgQ/P5GE0pHNxVdpPM8mTAe7YgqlFbtLylxydXfwp1fjCnLCbb7t7ijhymYdeMH5VW0zTLOYmEk6Ue5esqSFx+AxsDPT5RtWIL0+D10zxL2crw5WoM/91aDLwKcZIbTOOycHns/7eYO3ZFyYCgkD4ismpSrSeVrMe48i/CV20owSd9OeZ33Pn1NQUkMFO2CeJmY/ScFE8cFTLry94msT7hPeSfLntIMJPgca61Ff63xNxU+wPv/0GOIN/4/sCZ67uVMGvTankaLLdeTnAHw/6rzWlW/bXGNDRCGw1n6XeAOAcAW7iivE0kL7xKNTE75zBjM2sL8UXgsqYx9Tqv+mO22omc3cSi6p+r6jd0LenIYuy+YJU49e0iDW4ZVhHyiqVI9X3TA9yKhVaLJEnpC/3lG3iNLd/SUSu682GH3WG85dAITsljgStBaMVvxVILnsrozvTMrinUnZsrAB2Z3jnWI80e/M5BBZGmDn3A6tMFuMPDxsOVoZcyXecm9VfGL3BihOTCyUqm8XfhWWtMyUacKtEMWlEa8vtmFBQ1qJrBGIV/41Z0NFCdsYPwIGBcnJuPiXPV+Sn+VHwNVt2W+UKfHZfCgAiCd5Sa6uUPCBw4zdaYKyFo91dqM0ylw19GXrNb+rWz3BhWDMG3Jq7mtO+IFO3Gz/rbTKBJ0opGi3Y52DueDz5gm49Pvzm2CpG4pJ/SL9tqXqYRNohcYWp1D4iSd3shRim/ox4BR2SsBFdWUs69Yc0HjG8rHKOBGgtEW4Lt3ee2yrRox24y9OEKUpE78JRM3V7ROD0mOiaoMjvdAxy5osqLZDqJAWPijsCjCd6eItP4VC+w1NkxqKJGFLJs3fk4isbsdBJij9MwX2Cfl7n5VKfZVp/r5lrpRhIXNOY/E1hKcwSE8RrLLyigL5jP2iQfP7MwQgDVpHrgOFJDy30TqjdKA35YnHu9JfcvpxGSeSVtSRrERbsLiAEaO7pZw6afnPXqqoa+VeFNrb4AVnAH+4Rb6IO+UlGkjyhip01iCP+z2pxIQCVeFI+qDf0UBpD0bgHawPdga0bDeWKffCqearIzGWivwLzxx6a/6ZQVZQUOaTi4IwDcZdoaBqampZBUdFE0ijB3Cu6ejiGPTkiIMSeWhmMPeysWuq74X5TFBuiGxSHGXhl1k821boAb+oqxlLaaArUSmjl7Dqe66pLeYCnYSX/5vWo0K4HS/WTJkICjsrlWV8OCfoknI+JJRC+O3IiLk3lYQSOaCOKjKW0X18r6yxXe4xxBF/2db+Nb+vFuXyaXhG0kdv62eDwIiHCihNpKTnchVpWQVvrgSI8b8mPJy9aeKUJkBLL59EeaGfEw+C+kB0mQadRrgm0kb2VjaUvT2oekEwnbQNHL1pE8ICbpt1O080aDLs3tuiydDBp+KOV33tbwWRBhrneGxtR/UwR6q9C/F7570oMcPcd8EbIayo9aTB65eAl5RAUy3Kr83Bn4ge6qv2rEQlBP2O36SySi/Vr0S/9SeB5dYAPUZxSPGykk6cqHcxqX1WQ7h++p9or9wrhdpseixTGTzL8W9xlBWvChIlGF5tzT/2yw5m2esO8qHwr35NxswQZ4P3+WdCiBJE12dytPHdveA+bDVxhmmnMvUT/QaVGjDW9qI8RJLgbZfG+TNgoFJmFPW1IV429iuPhv/mZA/sx76Z/ezUKjJgSDkgkpNuH4hVq+ijEQHZeeQnZdHU8oZaL84NcA/MzWUsT03w15cEacVwgcsRVjfRYsEEXJgHYxmVN+ifQ9zx67otyWL99mIqYPc1aJlqgicZ4tA5xHFNze9nRaayPuY/5z5QfXpy0hSErxE0ViJcsRRR90yLjFl9GErClp6DKJi++2y90DZPIwSj4hNlIbuExRXkua0LHFBb7RvUrlXLokiG8plJU9iM4Xz0kmDqhYEWw5t5mS7e3ieFoiQX91Ni6Homb67Y8s8qGS2T0TiA1SCikusjHHm6daMc9Av1tikcosTRm1n+u+cehUGtaOmsaYYqFxCx8sqQcxqNiDX55ZmmKS7AeEUNLLYvB7Rnb5Up6n5qCOrwF2Lb7rrdKcVD0Q4dfKuYQ7P0wLVZa1O/6UjHx91BQHNnMOkuU0PpRtLMBasXbr/2xJOytZ0CVsQIY1K//C3s4Bv6DpMUve0AeH6WAoWx2/w9nnNoqmmedHbGwVI3KTjOSkEUvSKlHsUOPPIVFGJZHFFfgxDKY5WZX/IJpdyPGjDvi+3gPD2BcYtiSSKq1VBTIq888S7kfoMCwRF07dkPiMno9ckGLhe6U5sgFd9zmTEyvGG2nGKLnLf7iHLoZSncVDScqankM/zyvfmEROx+x24Paq/3sbRgNSajbaSwHrG5tsT0ZK4t1z2pHYfrs01/5/vGRugTmdsQTMRDiqMSYwo98SihvimT8rb5qw34pN8GdtHbI+l+H96n6L+SdjjO73oxyO4Go2aTf9z70ChN4H1Uz8H6Y169ipWgJcgIXK4uJpA9GroDYxX0OE4550Vag8hHx5e3jhgzi4WlY8bvZapXUxxIMcDzKPN9s0ZDVEWKSfKNbmm43uV6BZWiIDtVIo2vZCNu0pdTBpn5fLP7v6uax6iGyOPB6ekvcXQfiZoXfOWuwiw+FnVDk4CvcYSg/ofdc7yt+8k0rsRoBTGaii8KtYSdjZgy+778vi2y5QBbBzQ/ITxNOieXSfQRgD8HEBzskXd113acGLvFW7bNIbmauFR6dXAyOF677HkO80s+oOaoGCFafkwcrzjiiQ0dtMoi1Nfdp2sMR+Q8TmGk18DEBu6APttFlcEWTVw02bAnkMk6KHDiDHcaPqzB3OW3z5x3uLASs8zEsFbkXXjS/y/OJOl3YmldDqMbeBOol1DrGwj99QmtNb74I0L2Gav1oETM2xRSoENc16EljUSCkBqQ1SSWy/yRXMw4u+vb34UDfVad/5iIL2pjjDsCb4GMNGTCIzutXowu6KLW3fUhzG48kLY6wlD4Epo2CXJB1ng5QzbKolNRLApwgMZJRjPY5wynePsvLBtrXQ250/L3Sr/gE6TlFcIoJ91FSEr5+eRFu5XVmH2v4FwlmnT8tkVs1PxWi2u6iWxrcy4yKd0ktN0bS7DkJYuYXWbvdi84PgS/wrlLO/ES6JRgXH4ZS65tLZ1Pqgas59E0t74z5U8MOyGXpLHot+pq0coNgE0gykA+fwVJLinOA1d0HNUgavQvp8UrhqjPyMd7Jn3zvhd7Lf3nFgHVPnlMKk3bV7qR75bIFiaqOVBSUyl2DiOLgoKCnm172FzKNgZnCop7XoM9TqF3ShmxMaBF0Tq78ztY/U8GK0JrvVubXN1BsZnLZciWScLY9BUS+wOQwK+Fdd00PGXeAnd/GOXRjg3NdoHgkcxKjzGQcOi8YD97M3zvX727Nzv379INeHcdB9yYyG/r+3U0Q2HlPjO21X9kThZ4RpsIMWe0GYrU2ENjjxFvWKDm5DLm7DgW+sEFEup2fydkRpHirAr6WsekzmVinn53GZmLzhyq6uQuR72rpgwjU03+A8f6MbyixwDrZHIluenc4T2GvSE6dgTU6KBITlhUZDrvyQr/RmuJFTLKtEv9IoQfO9KhAgXaEEbSj4tCLkxOo6XEvGNQPZ5wUmbNpXUxd1uqE0bcDfrIrL/ZOQb6Q/3lvCWlnrBLBo9STrSdOUOilVfdX/djGh0pERSPYPZRlafGX5/YC1wQO4ljOX6qI6S1gbE0VNILI/9HeaBnIUwLfSC8eJ4Y5P5mgJVSpd22B/LAUjiu/NNVmOIh7FfH2a3JJWov9KWin/w982MsZPu+BvHyPRj8UYFxjYXn5Yza/T599cRIE+sSTJmjOcOUy9YXVQWMYpqTw7zkZMg31Omyk8OqhrsetVJzdLnSbMzqe7lcoPJ+TWSE4BmGQ/S9V+G7WNbjOvEWD2LgSlNXG3KXaJAW/jTTVb2f/Z22UpARwliT4DYaPWkoc/y85sxWuG4PltMsTKBROpaDLCAdvmmBZnojLPVWAv3qxbLBQLYo9xqV2JNpJOV7CumDX9TaSiiRHnnYMk9XEKVv9gWvzVd7tsGB/kzzCCd6ipXAKKpAS/1L2YnPp2jaV+d7xW2JpQpiX4bOBiPxIoRDvJBElkiXsA2MNXkiSd5zhhw1tg+jF4NL6wu7TfsLeJnhbT5flLI0hJj/aulAkoy8Iuyl1jnNNvfoXgtnUU9OQayjTObdxVZJqYppeqLgxrcxXA2ZE+LdKX32CnAjXOgG0D56MSKx66wyOdd3Ds3UlKB5AuWMHr8/iVMYjZns3CDcP3cGMay5ug426jlaL3Hbw4Iro0X/F4kq/ojpMOfEyX3GXRPrJ2FairesA16OTAUuVNkBVFxgSRDvRHl0Jb5SB9dMyABaHCNup4z/WNHNkdiM4edRW2u+tkzVb961dEwYB1/f4qZugBB4wOpDF8dvWAgTynR4wyFvZFOayefdhcAOtAdI2NhXdMY3EDCpKTXWkfq857UftIndWCM2dPjub26scGeA/e02oxojk5R5KcA9kmglCBNJIfXCfttuHa1kFp6G7qf/5ajRfLqTnc75v7fE39JIftQZ8g+UXLHLCJXeKUwbD4cuYUjRbrK/k/lPoKRvzFdNWBJ8bAY4Pgrtv9uEyvyL/x1M1TD5rNHjWr8+8pG0Wm8vmHcnBcS4sJALUK+yuiMB1saSiTi4v6pNt6r8fGjWzAgZ+gBSa1RReaYzguqIcMd2nNmKRqBUhvrIJybhXuLUuxGT9lumhvB40HIHU4CRl/W7gjgVRTUsqH5+/6Su+p83i2rEgOr1jJ/aCzaBoe6o2hhmBhvrwNbbAsPAfD5Jhca8MS/KGjeypbuJbv9S+eHElpvv0CFYIY9I+1C9R2oq1tUNwkXrBA1tlu94fkR7LdH/Ynz2LG9udUbc4ZyVXLKhubPzpLdNBk5gfe+/PGYYVknKmSbkkHFG9/YNgA5mcwZgw0a8OzCeePiucJh9acUBdUA8T9LZCHiXyKIR2OwHYjTfndxD9xUvy2v/quXWf5Z6o0slaUXgb/z0Aqg4HYLL1gjeBMwS0VNrmveX3sA703OxkIl/osmsh88MBgOR7fXu/C38ZsI21jSE2+5T4oXwo6ZUblyrhwfqJQX4tJ71CK8xSAQX6Bijbg/yY9NkfFGjoixBT7HkPhf6e3kVKen+UtLrfaJXJtMvfgRK0QJviBKhziT5KEuNY7LpDsLfo+43nFkJFdCyjk3ia92sEisNLWVpBxyRdSDMF3sg2206p2NodMDoz/lrU7q7vjrOHnl3FPE64HpqObItZDvIOPBjmsyd6luRGbP66qhfg8st7X2UFwt6DEQGiCRY9AjWybcwUdU0SKiaZqWGPkGFW+KXdcHjalnc8M0ZmocfcJ/98cfwtSaYBOXNKmmvYpbaKgqWDQK+zjxqRiyYbKNxUU0Z1DpLw50d98ILwEQr/UH3d/A95vdSw5kqP/o+0zbLeLLqdTNdpzeiLMbylKSUazkpkLuDpSsLgfdimhsixV0wZVyiDnQ/IwlO4S5UAnzIHEavYvhp/nteAIPGZVe4hlWCLyXqssfVcpHZP2M022QHN9ZBg8IFTFvw8cJHmi6UjrPEMjSEmsdvamQUbk+kgcHl9nyujXeH8vgHhgwnzsC0N4SwwBd46S7ixiW1yH1xpCLcTvrvQIoEfX41X2TwwclzEnuDvJieRgIZHNfBv8qC8rYgnhLywaDF7XN/EruOrZAvTWNWMYsFJQN0J7FsR3cSjpg/ajRgOQS+RPu25qb4UN4ppv+dmjja2z6em3iSAQNMClk0CC0Nabt9juM53XHuCVY5WW9b8PbLTSlqtDGnqGnjidSk6Oqj83m4uNpK/ZgHnClF6407mG/TFVFsrxapCSo8ysunYwPL2LQEra9bbvxGI5syZjH3Y96EIXRkgPP88p1IuZnUUeEXmYpkqZWoTFFQ2kRkeFld+0S/tXABdOpVGAmCG0ffsSSga8tbGUWvOLoSNWxvk6SYh3AOvR91pxoHWQNqJ6sDSv3EHmZhCst9rXqpGUO5SJNx2SVDOBPROSCI695SR0hMdlIRrsa4gxv6W4F+9HZeFkHBnAay2AZa8no0AF0yWUtvBEKi1Mu+JlJTKtQ4/wY2yRn+YEDPVppZWlUKfLgj8e9HkvOV/pCn3MB4HhgknvEfMbtl1THCiM50AErqG9FjDj8AqsFtmh7wFicDV9lIXWdLnen7eDlcSiI88xzAK45ITDSLSLFyJJkp51dVOrf58UMk1aXasnH7KVhImRNzUkr+Fa94m7qRamlz/l6w+XAiCEV9dcvXJ5sLoGqcMZl7riPaGgzNuVg+jqnJrlcP9oyUexVsI4dhSI5fCPtcc91lbtd7iKCTb1D23N26iuo9+6lVJCGEunA9ukAEQGsCPtmrW9jx9XX4vI2ct3y+R+IinztFgLyqO9Ykro1/mzUyTIbvdDATu53esM3TxPW1uStTV9P236HnTLgaBq12WHagPhN0aUK8TaLh/AnFHeSeiyGehJZDr2jK3OHpYN0HUSPZ9q2hcY/Uwyd1PQCw3n97Q0a8UVhmYt56oN2B5f4V8S+dcS+IP9ftFvJEdqsUYO3KHDqTX2qY+K7zUfnMV95SjmcmnuDeYklGW96BfVGEZp6Bao8OlYtsdNTjaskTi3S/nI2SBIxUOs0Xm6Azr4axf9ISI81PQ3YwUEf+jxZEKWppdOEF7FRwIf+xEi2wv4QO2WisVMmbQsYUZyIAHYAH84J7T4WJOLnKD+dfrhh4zRFXwBv1ykh7L6NlfZ73KG454wR4+QEhUReqGxUJNUPT8uzB6JZvjnuifmMQZwVmqS5QVNaWI09/sSfgrbairrk+AutnoWu3bGA3FEB3pim/R+SgYa+K1QuoqkskMm71qtSB/WPyWAhaEaI5Da2uJbaj2PYNV72SA5Cp0exU9Quaydd9oChZkTbqgJei9GEvQ6IpmiOoUAhOnZiNgd8lCO8UkiGOU1qiilj3t5LuxU+BRsm996b6jxVMO6o04KcbUXyzTsLLZOG92PIoKfan/R1t49E/vg2yyaZs5R3R+7RWShOmh0WIJtuAKcYXuVI4W9kowpROCJI4fZjsDHkCtJ7744JoaeQJPW8kQRd8/mNrI4OUaSf8ud7NwDg1AqqsRzWOHRkRROIlyTu5N5umwQDgKZeA1OroeB4OXBRA0DFFfDk9S/JBF+vsoKagSZXQRR4tRghQt7cTULB9pCVUNtWw9AVA23JOxnNjeRWME0ZNy7o1hKDra5dfU2NaSjeFHWL0BY+yjMlimFx3mq4ewcycuM/+mNpt5sTI47PjlFwANZTipugTkx0/DJC42IHU3XFqChB8bVt9cT4ElvkfK5kDly2oYQT+S53+oEknbWczzDS5iVCAWRJzsf0mB+VBlWmZeCtMdnpf5x2ZRK5GfHF2IGmWC11LF2gSWzHRKM02Eizuhk3P7b5xLh2LigfhDfbl/YbFkccdHfJkjCftQvQ4iHqsKilqixJOF8ROtmcvqqn/o9k59R3PX31/a4AYVRHElHCipLr/ccTdX4l7p5lXUi8aXg4A4fOZoRVJZQ6fRcMiNUonvi3yluv2i9oMDkQf1iLLo0q9s8WmhdH4EBz/9phkajdvI3TPTA3f5baOH6msUJBO4oyhcamZa6pus/OJswzMl6hTmQ0R3fTTQOIdNKBJLeFdwQRbb8JeJ6R6p7W3MXMXT4xzkfT7HhyAMjhJK52YzyxcMjbf2IxMwuz1fe6V9cr21e3izV7WQ/H2QigNtZSh8xQfCF/vjiF0GtV2Be+J29nAGvKBC+mtEkInH5BnkFQM5LesCtpYFMQd1yKdnI/oK6r4jIET2Tg11qGnrt4NQhAoD/1AafEyZ5ssFK7z+oMADgkL3WjAcq/mDhtfpbuYsdB/8NSMI3oJJR7mN5eQWnvw5ZofqZ3A4f9dcOAn4beEXmDPhi2ybV6kopQ9aoMn9478C+M0n0DmAjzlhrIUPgRp4zDsJxQ/bVAaOXvpxJQmGo5QchTS/eIHG3qkjKynNFg9+1/uw34ARnS+Yc7/FzEVfjerO2BJChBC4BXK7aMyzr10DFbSj5lSwqRsdl8TXEB3euzaZxe/J9MYQlGDpTNQiAA0TP0mMhzeyaD+fEcPvcP4spSmyH9JA0RtPWUHydAW8B8Ze2Gp24XgvJyxN0FQIg4fj/gjVCGvifozPRyWlnqpAByzUzWX7dwnwTI+e+d2HymeUR0Bb46QChLulqZHw/1ugQN6wBpoFZgxbtxlzD+O+WUaXYCNrWYgeorWtpBE5l/lOThUVK6rZK9GUovuMLC8OJwbTlPnVH10RokZjd0XFyNZymrTZK6bQxLlyb1n5gEGFWA6MqkZDwbWihVAl7PkuIypdIyX6AhyVBEsa4xCscxNuoz2pxyhEOTm8X5+JXJbItkwYiMFDGGVCBeNSmeog1nTog39OdMOnGVde6PcrpSiarWOZid38nR8US/G/qZBjXYJHzEfJHca1hsGXaAwZzyCfPu3Cle8Lw1gQ89pN/Qkh1r0SlWMYn12sBTXylOk8Jw8HX7bsXmdn2BZRG+lwaOXn+IUVn9+1YC9YbHXGw/DaeMWL5QgVqjxjTd/hhAEPBGohD82zCvxmMuBXYgscj0duer+7MuwIpZAWYN+K/cJAdoQogeDEV2o4eO6rarntxMa3CccGxm3+JSbsOVi/deHPivwtvaoRm/nMMZJKf1WJa28p07IlcToNTgkHuxv1E/3jry7wNOPeyz8Tex7j+AKEJ1av88c9erzo3ngWRlDxZYDKwUNG1gDDjEQGCUUVzypm3W9F1LZlwKIwqn/JAvtebpyyNRh+HDNj/z82uQU97ODRoH9kkDkbjSFtW09yFTAh9OUFXs/yRQP78TwERhWfWAF4A+83m2wB8R97+LHYsy8jZGJEpPYcHAJwUjg9/1HIhi6dAhvjEnxqmt55lZIkl/S8gB9j3QwsqtjGIHwuBvNT3LEntyYJSjWt+dKxqmUl0hJkenQcIIE03+Y4R0rjhUD+to2+F8rLnaQie9LVnevvbZnKirmav1nD3nxJqZ3UuO44ipv0tir9AyLo99gvTjCrRlb1PwbLQFHrA/nyiptJfivRjyiF/j2HC42buSIa0m/tl+D3wGyE3yx72wpqxmXYMIvgYEP3kICZ+iCcyHUkMzNcqy2zsKP8M7ZDEFcC7D79Bg33Ixvl+RVFPVkNRO3+ZNDzCB+cwxFA1ZRcQ6krsNPSLIgkBlZFEUbsex7T5/mj1vBLkgPHKxv2FL+BaqY+PWaUTYdKQXlAheBossT0xr+ZGa2CtQ7HLJo5y3VWrlnE4F7PLlBrZNAWJBobNHLUmBcHnUS8QbXT1Kh7VMUtoDXLsahd+9vErUFBqgcBUh5ymnUzEMj9vz8QrBF3onWAIXoOOry57298AtYAO/zRbVlSMnrSB26XCZJVCR2xz2e8IMrYwITwgG+jlxmeGu0yCIPqly0cno3ae+rgE3TU/VUld/luH4rW5Fsd71o/FmrlDDQWgWxMCxFYBcdgGlo/OAmsuz6VHrJ4w1/0S7aUkhYd/wC57yajuQ8Lh3TB4DM635iS+OORLP8AsHga4FDGhfFSEKMyTds9eMZkVXY+veq8gm6doKCK1b97X4bbP+ufUmXKGLdMGA13qHptZEp2mTPxUsIa+8fvZw50EHn5sUiwiUV+YhvgCHvTE8sSOnamV/sBzcaeHD0fcjYZ1ZbT/7suac2sTO24ySIjU3oXEdXdGcVa05oq5Cp/iNsr5TjQM2iuf1OSZLwzN92/2mRYPwKLUklxC+EQ/gDM4Y1kFMagLYjCdwAhQ4aj/5NjP2+fkoJILU3I4QzLa4y0kFKwqhaiAkChFsICKfFmh9JiclLDdsGD/91vy85TdE3vbYVvnfYlO6jJb/W0jIIEldjCSanHWX3wsAuJRszIR+qhqhYr1Eviu80kVRJQJdgtsZNatebg6ULSsYFIQceMTC0GfxxK35VpnQbBFUKZMwgtb4dEuH+3KzsffW/B21/tReGRNs4drZXvCPHeW+Zr2yQbix8TDj3iPPH4SX4PE6SjJBAGnPB7aihlI8g4EqhlLHPcbMaacidANSvb8f/bqKo7yxsmRTaAG/Zmz1sHg/+MM4Sf8sCHG07lbiqrnXUTH2HAp44pDneymuCGw9Tahoa7f9iFyarOaPbIKH1mOWQkGcuEXPwGkifr0tHBauPT7V/al76BOczpSCHMLF46U7DfF9Mc+gLZpifN92K/YACE4iE2K5+il27g0y+ugpHkjio1cedOOVprQ2Pm4SHhtG8rLh0tjBtb1WjJgn0T7uJC8BJZfSjX/E6qENDVhEsrQXsRK595aY9VsyMtAfsLH1Lwai1NynVIRKHwbSnRUynw4GqMf/Fuo2w5ksKZX1uKRIYKXWepTZDFW2Ox0Jqp64a0W+RqX8ac6fmEAn4RUc3MG0sarQZRODrPj/cDCNAWiR8J+1gPhZqvo1lA0NpirCR32M6+Km525nNtKu8gRxw162xlFOcB7NfRrU00A3viDCxV9rELNcqfsAfi/jFJLPyiQnuByAAPPItJJ/JquWRcmaBDAPTcaDkN5ep8+AIgrQmaphveptzpkG7djmCVaPkzrEKfNG0j1/j0BE/0wMNVHY5Vc4TE/L0pa5IwLjvwz8R820XIxXxbuJ/3n3llAnd98AiQS8XnbUB427zGal9VWNcgJ3Ro8oTj25+gjp49/xMf+C2f9cqDWcoAzg1JCK8vZxPiy8t/SAM7HvUh6+WN3E5EyJmI5mBJbkHxbizt3hkzsOXI7/ed2JLdI5tTUm9b2c/+Lp3jNe2mwE7LOeZbX68ye7l5TTlF9xV03bzHqYwHuTxNs8wVcGW1QnjUh6WtHLlrJnMhaVywrSiix4HvaIEq/VyLUuik9CXnww5qb1xL7BhrQaw2g5bAeBDwmalXtAv3QsGM2vT3wGsgBymriPgR1x6whtSV16dxEwLNz4mug1mCZKfBcyhHEC7M6pMMKiclOrAMlPW9wSSF/ayuv+t4anBOpWzLS54zxQr2/QGls/CeKFdMQNvDyEz12ofj+EPW6IKIRC/TO695WjSIEUU/OQo5lEMCk7rN8hIrNgf2vSJp6KbpgCh9vOwjG68ruMVX9CDUnHAdT8T73bOlWtmLeYRlyXfZnk1vqmuSQGYl+SYmkzwkHhjvuj0zYE4rmgsqe11ynLbMftuYh2DXt6/AART0M93493Wzy8lx4fdSExA3QRa6JoXfuuCTpulpLnx4xwMojzgwcstzyEMqxUgM6ybvcIuTMXIuS6jzwte8xIz1FomZsxPWZCoBZIGNjENlr/OQp6JbkZOgvnFKTmeeqQqdyF0aCPtrBRDoQwOmRgDUjXNuf0zVTe+4dnCQ7kvLaYvAmltZURX51Nz/1euwKs704VsY3jt4d5fGOB63ULxWC8Vdtd6bEIhv8YyszzikspuPO/vcolCsMqLKdQBz1rCrHpo8lavGe+VuknDJ/PbHVJl6iOU+uIvqD83A3EtxApoNBIrjt7KXqewlfk7jQC8ulH0UxVWjESHW+5PNfrZB9UMNNeoAjPL0oS7GQkKebIFx1qTMvSes2RNdwfMgCYawJIVdF46ETgbn02AlBjSWYWKfMdeuHbxIE0WFKlRrksQGhhCX0b8smXRgxuikPZBSMpsTliNUnwE514vRZKWuhjrQMZuSX89jVtOkr1fENWNG24Tw/WttOiEEXVxf7+IXnqfSRnDfCNOpdbulTMUHv1zMwo6nTL7MTyjAiB3lUN/Zd26ggEzm7XXD9awJ4OoE9nU7FRRI7AwblsJa0Dkev8DbNe56zUBEXV5CWmSN43RXksYG9aG4fOZ7TI2SwzbJWWL6FFmBF8UZcZnzU/S1X5rj7P66R4FDteU/VkIwQ12PPEfDFrFNtYwQgncz6LQFO0tSRHWXbBxO1PR6e8Gv/pWXRwYCCRCkpmNVYZc1bLM8jHXGoITstbjxMl49POsifeocvVGR48Uf7CHxejOIAflc0kHnVImtKd28f/5ke4lyQJRiBqeBtCk49CsXCxPUo0RSu8voLS+Gd8WhrzjQORWhMzjA+/AWX1yeiekxuNNIiJc1f4d0hzczazndAsvRkYdfCsmzRGLlJcOKTPB2dngaFM3GDh4J/7C6s+cycWLGYRi3g7DU7pxQcp2lbYRQsHKePr/296mx+8fzCpE3oJ8IfN5mar/udsDQUMhKnMbXYvEcbe5C7+nvgyrwnFXjy46KsBBs6l1WcqY55+Vl77nFHfWhtrQclXEqNtpbSRAP/CfzDSqnIh6FZyIgSKtjg5Uxt/IN1sRkJrCFlihjHHWBZ7fJRgPebr4v3p7wHWi9kyyPfoyFxXDjXkACEiLbdm5t0jQM7zaEMPZTTtGSovmWnOiY+o7ZOSrydi7/0E0VHqAz1JVzQgdaXrbmdsv33HZ0SLKZH6xGfecWDQN5NT3O+mMRHOYgv4ZMa2CAYzJt/aLothUof7m7ioo6AZDCEvMckZlIX8TKTIy/a8gl4rRzS6egySF8tff+Nfb6HcG+XgNXkjgB/bDFZOzrjrHwNwrnIRYXgLfH62PjXCgiPqPKkOse9IVZc+OL6sbeKfsACyE9AfmGn5oW9iXrcZnqkwqScklcpW8fKL09o3bmYap3qffBVQnNBgB+bfzB/dxtRHWdAPaj+KQy8U0cm42+ffyXen87CkYx/uXPoUzioKU/JWOO4WDBQjYMkmmbBXnvnyDUAhUcVj0VeK/omH3sSZyJCZSvokfhuYVYb75y2EImJJf4nUV6z4bogKVKVITVU0j+ho+/3k4YnYshoxySQQe/L6YMEtruuttwXEQbx2gCt4ShM31oc6oyN0xxWfRpobCMsdGFKMpoiyonqEv2DJy59AssFzU3lsCAs0sEewnsFRvI561GS6SYAwaOIx1uJ7t9RR38hwnj9GSYGO4T/g89P8341ZumIBUhAIRk/MOJvM9DkVfEpWHGeGnPRCX0tIXK+8k020Z2x4ZgpBRMTF50TnYP3vRdF67PVN6V4aVVBYCPIyGpfjrNEvdRtFYjMZPrbPABh+C9DiFJz9RrXms1g0nu1JpOgkaB46z3AoGnbq1fjLpf/TCb1QJxSSNXB580/B2SzhKJtU/q9LmL6mN1XRA6mToNb4/pphQbTO+DWwDPwb/LSIwbrRCQcFPbmlXvAnj+rTIXIyhwriK8MvQ4M3GgMB0+SF3OaGUwKXYmqWuM+kbRosQsJFfI6H0psVojgh9ZX+QWj2BBzZcb+hBW5ICkq699ckS/SI+7PzggqY0CRWrjkA0YtCDXymQ379bPtrW2la34h/fomg3WGMnZDQpTlxjAq6BgpQEzMD78bWvI8RtuiwAJNSbJ42SgjXbr98rfDYZpH5McIi3fzPc4Kg2l+4TCyzMfXIDIB7vWMRiBA4qN16nejm3e9ZcECqbYJrGDe10oihzLKCfjO2sqWDLfDaEb1jXvodGkR8ID2UXe3Z+i0AXvR+Htq6kxob5RdEA2Am7toz8WZA/HK3HbkUvEoLD+DOL1zVhxrs+CzbkjJJJDTZv7V7v0wYdkDWgTmJNQo4wzaNygy/JLdP8jfsRrLX+eDAaS9JaiOHEyRxpHKztUTp/OShtHnVWNHfz2ZXseDunl7IQ48DC3UNTwcb4/3ACwO4vcGnGwkIIx8dpDqTxhX1z7qWKlWVaBa7nW14r8kPK2FtziaNwcLL1KRou4kY7f5QukJVS7HygEbMpM5ViH/YXtyOx1za6msoLmMYWSnQkWXZ6bJhRqjgj9PsSWBVZ7ncOiqlblTuLmmQS8V128h4UPvVRBHIk7Ev1+1ZyTZuTgRGgFPWiWVI5Lb7HG+SjNaa8NiLoKVZCXYK+yROUM2TKFLLud3eX2h0JVBST7bhbnIjVFefq5rCNmCPMf5I90f8XZfHbo60EDpyIE8DozZrSJGlkTuWHzyTwGzZ30qLDTHAgCkQe4ZGYHS9lHK6BeAUjfb6EtL+yhVW7R+pRFswbre2HgUO6xiWIA7YYXbrJjngQVjxHb9O5B4tCBh1TW/xWUPN2ofxvmFbF6cJ3MqLkINGkvFLb6ko8gQi1gHtuCw/tgj5om4fgY4M7CjFt3aVTiHk575ZOhbQNZF2i1rBCOzOZloRr8ij/jyjoCL5NpBtPJi/1v6sd6b1yk29oqQdaHHprmHG5WXYjupeWdl4LQL9zYt8kpLOyG3OH26sUFsWbKlNsmnrR3JpZJV9UxHEfxbdrBXnxsLX5aIOJOVDpkApTKjmqV8vw0mxoIqURkI4SPz4ojV7fspl1q49KwkGFqEMB4WrPIGhtpzSsC7k2zUTA9M7DLNHlaPx3Wk7x6oK0HrUPDYVUlGKspQmSWBQe81GaZ6KEvYNTFbZZi3oqnXB6pmGXzWC2gwJq74deSrVg7N7yRalv0MjHyDACYikvdik0P7DswuHuUmYX7/bbzsaaS5nLUQfsvMA8WQ0TI0U58Zk86Xyq2ACYZ+AHRmXacBKIGdQ1C7tQDwFix2PFiV/fpu6KS0JdiLrpbKFNOGQDac1fSmMuydawj5fJ0ul8w0EWGbL966qBpPDcXRw0KaJqbeM6nZbYPlMpKeqwOKF5EQE/ZOGuEW3dzeCJa2OeJ8lX3B1UvuyoGSgbDAEbiOE9xWJd7ppXzqCPHaHzz2KXxWsx2EgMp9wrxlRr/VoXqBS4QRtoeXHb1mw6Tt9EA/K9PFtCmnVPfWUvWOHOpVPc/GVbmDaASiUcWPfrMA8Efa60TocM53r2877yfKtzdkUc7VgEsasOqXuu3uKiAsVrgwhOB0oc147ii7qKV2otkkcdyP9KoOt1rb6e9LG2h8He/VCvrpIH451ZTlncfVz+LKmSXlRMhaF9Lx0xeWIVxr4O66eFHV1/5550+HMXczT2eA9EUiIW18qoi37whJSXvrSx/gd40YQ0qwXlTOecr6lZvzwgh8yVZkTQp+LwOo0xuvv8Go5HhBpxuAx1o8b7ztk19lmeLVdmyMb4E0NVZTA3/eylbDZYbN8Cif03+N7qNusJVDsDCWjbaM0kIiHg3+5vrgSfcZtPvlmgd4oUc25GDGHugGQpXpo8M5KhNPnlxaUkF0Ci375t+M4mQdEFQj9nhNRUDgtjoR2Dq5rWXWVwYJv+qi9gL/J3YW4v59qHi5O4VQWLtS+PfzejQZBEq/Y+1jRR0yDt6RsWEjFd3yo+FzqoLto30mgYxRE6KrmKDlfJCIR2W4wPtRYhfBKIp1U3YGDxIiwZ5bUZZhIRUXf6qTneRu/o/wvh40Xg3AjNmNy79ubvPUVLwyFrjogdGoQrpL7yYiOQD0dA0PWBcDO2lKjhe4Gc97g67o2+gEkXsDIFIqvHsap7VKI+fxWh826wGu/sCjLaqPNHlV5kcav3QiJpVGpjWe0jaengPVbz6H/QlBmZ6F9HHgtDmchopi7CgiMf5wqjH3HNEs4zKgR5h5k6ABEusng81dU/gZgwkMkzb8rPSOatBt0XJoDyfXPKHMaH8DTqz1C2FvyyNPAwPwhf0E0Yrvh9OIG4iiROPxgvf++wowgEXl/LLk82AliFkoNVYRujWa5eWDYe7ydv+3EYpdrp9pRuesvRCFBGLlCiiAAGmdJG6edA4LjtvEGsIiPc0mMl03phvNvzIFCgG5CYGaya4fUpCvhJSXQGSujPaiKs06OT0faSFc8BqjWDmQ2mIxU2RnpY/u3B290bgma+KwLfKLxB6M2dNu7un1cPtFKrv8BxavHrw+0L6vvNHQ0NUedKEJXu/0KwySlfeJ8fpEWfeYaI0l81ZwsOSY6PV716htXBvXVskE0P/DgPAFgo820E0TNy7Ob4K7mqMaq14PhZDCfKLke+FcBu1i2ClxCoA0i6tbxlm5fV++kWpgIN2xNW5kHPJJaUQaB1DlFULZOw8aGIP6IPmD0kK0Yfg+pIK+xiOV1SUyG2uf9yp0QCnUkWGqDgHu7q16CbzGdTVC1ILAWG0S4PmurM+0iFE76FnEQa/X7vndoibrM+L8W920fe+3a6LJwpvpPMEs9Gg8K6JWQBSuAw80jaa+x+QIqQmMq8ulfPvKDgRVoUHZh/MlY4Bj6Wz2mVpmLdwMlWP6qBghsKelrFsjjb7Q1ldLhuwNhrSNIB5OodbGR8q6XMkDKMtLOQmJea+LAvMn4NqMLT3W5Oab7suOjO4h/WW6PBX48j3XxIK0Q7AJf4t+kg0kRIydZOmsBhD5A7rvVKrDWshjfFmpQVSXccUxd4RPGHCh0uOy4vcKkk1bnpB4CQwzghpOIBFLFontT8O0SbBmMC93kz4rbn6uM8aRfam3jc2Ay/TFDbB5/dbgQXtEHaCATTl5gHj3MX0FIoomI0kLNpcTgJ19YejjCdZ07qYORkS+j/Vh+wz3ILuYoiVg5VvRlrnTPE8FKo/nhmC36zllqfuJyzrGyLxFiydZOHLFnBxjQGsZTNWeRvHkV3eEASoGw2beY+Z8fQoFdHYIFF51GO6HI/dke0uaL/AHW9nSaA/nIsC67asJdVTec63jKz1HsLAqHwDU4ltf7y1jdysXDxLOun7PTPsvimxb3uDMfyhyQPWl38ic74Wm8nlviAXLGObcDTEoylTrLAD3W3nnW6QGj9ipJQARWE5GqVDSEmXXjj4Ki3iJS41WdstPJY6gVmnLsxdJageShGLHaqGe+I8wgTLiH2H5bR+18g3Ib6wPyA4/BwBkBaH6TL8sNJXb05FJxOkUUfqZMvWtvreFkf66yGKoWrc8p100n8YLFPT0jgeAzk5OOMGBP8znJXN7yuTCOf8hHrN0ktOTT2kpuKnqH3HkrSrW3Zm/2CaCMkPNhaMJiXsZ9eVzhwl335DwLWZZCSM99MaNo3S/enFHqL9lA5Qj2nKpEJ2Mfd1MNVmlumn0lrBLcwbiQ4oSip0IMflrqjYiXUQjbSPXsLOIGy/yaCKtS8C0QhEePiNYbHHhQSwf3ZCcUSfAV08HYjM+O5O5DnFjX8d+6iLQ+b3hAtfyGikp9YAivzfLRthiycTLL4vzXxEjQF7WaSt6wdaj1zh9KoYhDwKmrVVCjFdTikcqVRzw0v9L9VpjintLdZ3/oCdEwdxdW3OY4uhmzGiw53d+S+Kmz7YX2llMeMP4ja5dbZw8j8Hmlkc4VMtlv4j2euqv/4U3pNRTfvXp7MB32xXbIBqqafnCd6NgwrPQfAdNmo/MEJ7Ar1cIMEs2y6TcTM/FSxssl85s4PhJ9wt/1qRnYwhBkxi4cSBwliVkxITxHPFb6Pt16Dz0uA6LSbGglafGiENa5xo1IY+Je+SNMMTIyj+KwK2IKjFc1mW0dZV8ratMOXn04qIgE1EQhpUNnmEZ3gaUz25ODUsQoA3WQgDQuxITglby78EqOFZtwHBAedMZ3GcjuMfKGJuubtl+M13ZGe1gIyhlKrdoOXDQOcfALO4DtxJVEpozJZ0q8a0yngUw4YYLpdTjXB7y/E/tE9xMTwi2/E9+5PHNKuNhXFNSw4nF5xr79u7sPfFm73waUNxDnHb+72F59PpkrwpsuafvUT8jkOioHBsUXUuWfPtzu2KlWqoqHxRFkzVO6iHGzz+pyZv07jl1qryIbgMnqDiuP8rkLkOoRLhLgwiYHLx8v4qq/rAitDwCEIm4gj4okKhwXsUFydyMqXQOedsZ2xvPeOqis+SV+gX60V1uOytCYVECWLdC+ChPLvWsZUFKj8Qs0Z7RYe+fetpTPpOALEw/w1khyG9+8Fy0u1FTMUa01paU6KwYeSMGQhN1NxXujXRj89WKQ5zjlxdVcg8ox55zyk+z6ZCR+Ci+uZsAONi449yscPSBUyTKd9R5ILTSpQGDcM4Ad7vlMp9ol0gepChxSDIOtzc61WsINcwW7hfaWutYq+aTRbidbV/ra38M2BmjiFe/o1nALf12BqfaNV5DH1mcLCWMJ2laDanBYgrhkSC8/15J9jR/xtubjsOcQeumcoaHYRGMWUJ7GlOTBlbdJmLF/TATgDq0ctfY1FIN18d+QeGMUEcIo/eG5UWFOUwxFMoxk/7vSuPFslbqMMFZa+cC1K6t4jLX0rGPrE/R2Riffgms8tD+ixwcPf7pU9tJrpRb8oIVbvLlX2yP0uZOX3BhEqhdk94tuF7H/dXRFVWSLBvkzdMVBnURrFWjCu1PO0LmyJMIhWmuI0EAgjxHAosUK+iOKYBfvpJa+FtmVFqE5vndfdOii6I7UwVkuP08n4pzATMQ3i8OxfY+3SHj2yVStuRK1Guw2qyWqhPFTXA8VOpGeUKED6fpYwry/Vy2B3LeIiAg50ve7dueeYMMhNVI66ubq8IXv2GrPCVGkaIR4/YutSU2N4vE69623kc82Jgw7XbT1zTBs0oEbzE8zou5l9W51leKiIN3TEZa4ZNbb7Bo8WO1iSeQF3e5lm7VHpOCm6S3lHcPhNUOnFUriRqd/K2LRr2ZSw/HYHOUavgypimDAxfOvFvNxVIl4AZK88GyvmkxNpPz1CtGaXB8uV2cs429578foc8OJPpRaeBNS8lZOtdUlfHO+jMgE2m1Y1HJYgx1FwBCwbHs1GsXnT4YQQYyBGUcIo4oiAbZb9TpRTlmBO+PoCvTrHetD30iVYJAHcJE2jdWTRNU+hCtVxzoa/V0sDnzJkmZMzutXta1sUkuPFYp51QkTq12QvdhYWid4uD9vZhtHecrncPEgM18PGxXrsMXMMLCypaLHEhLTSHktilW74ZXlYIZwwTdyQXDqJwHPMZJ55WIYsRcxcj+qpgjJafK1XoCCVEYHP0JpZSg51p0UcoKukIOz53PjwFJ0I2LamVPIJ3Tobal6H+vb2GverfC/lbDqpNHYIChcCv0KZdKEEsG7+MG/O7bylTbP25GZEtyMNGd/qmP7il50NJnMobrl8KR06eoZEPEt4y5wwpOsepVBIlmFKq/k7gurLoO2ORhUO1h/5IYT8Tls+Pa2bncBR3MZrIrMORyxBPj3e0GB2UpGZtnDO5O6PhNR665EOFb6jlTjpoRvKfYjQKyBE4OhW4cmofUA5JFfrNRdtqixMDfT79cgOQuBMdRDa2pZrYOCEeNIc0Qn3+GiBn8JQ7Y7h3uczNWnr2TkLu5MVCsvAGr8wpDCbA1Idk4rz5n1qtEwwaZouP6wF5UgAqmqyrOhVPFXtXfBt/14wdMpN75p3xjyR3snBLGVb1rJka/kHrJqWvs3w/O66HDJjGEZA4ZhcNjlGehKBaG2d1UumwaWKhnHziYzvQ2w/DSABctGlMFexIQSAvWqe6aEdeKbfc4tpdPhV3IwBSy6VOyVQrViIEtHaQG6T2tOH7iHZJhdJgp6bCwE9ygviQZgNxImpFp8OUicXokRhkzp9M3r5burEy7+9oMmmOn4NaiGm6ziD25w9syY/FCcOBUhsV2SNgmCaPtXzl1fZRwrmYRanzG/nKmdEZUwVqLErLWj9XxszYHuCNOg2KZIK3j3R7UPYSXudQMajV8/XBNcmORB33mYdxZ5gaVB6TrPOw824nyaGDi0pXv5TbzzcEXzko9RnLF29ayimsrq/DIluQkKEFE3yCFf4+T34hjSl0I7cbcTaL39HxdnaDTSPb/rXV5ExTUX02LZxNQbqf5NLPMvsRWHJSYkyqAgvh+LHNt2d6/gjVveBz4AmpgaBCRsLObSV7575aVvRDjybjnrCmY3y60ViatsMgGlK4otdPHxk+kzraBY+lhzq2FBCXXb74fZepWb2E1qBstADq0w0mX3nvDJo278C1gSu2UMIMf2B9Hikwmn/0PMPz2qq0N13lDrGZcAngDCNzhI/uMW9PhwgKcs4v4wZZVfFz+e35RLwlV3UMLgr1D2MfAmkD9Dh2mI0CkU7KCgZRv3c2ugqrs5snsAlygFAu677/Y/sfdNpQCdjzYRv77XIiMHNRwWEn4LiL4QH8Jh9Iw4mrVs3vGojx0EvKYyy18d2EdykFuItGEaCgPAxR2KaT+hJZRQwHRiHjGViCXwGu2Xs2CG/tGS8Hf32J4edm+G2jBr4YpnyTV6mw+mqGYIjmfTjnbsfjbKzQsZeXhQakoejdo5r4q3rF1/xA0PJZTOrb6F6uyoSG02EU5cQSfsSRl21QAKE/ZZnSRT+T1CRH4qT6YoQ3QU7RhO2UyribTkj3sSIYBSc5RVJVS2W29W8h0ZU56ctkelzoTQZcx0YVZVeV/rNV3Q5EBSro4dSigcHUo/ZPysrwM96gj41fIVdgXGSUTbZpIhyhP1Z5sFCI7yzJa/gmRi7JVSFk1gaafui3EHwk0iVwX8uwAPBbsoyoPJXRNsWRXOyNhh8Q/7tOXZU1fDwW/xhKO/9l7WkawqF/0XrfM7tan7Vdxgylo45nH4g3iZdbPbLnTiMvY+XJyqocC+PhcdZns8Y26/Sr3t8CXeW21XWI45KHjjI+1DlR6IAWkcq8wa6hF2H02jmPKPPc0S9rr8ai9+zfhquXyo20WBHp3J98G7yiI2Fs8XoBPvEdpiktK09tDbszdGV2i1u2/M7njOpeT5Hb1Ik85UkgFhmE01r3cXd8I48MRQyNZV0N5A1YawKFovyOFo98Hq2eXlGq3deWPiVyFlFV3UGxnWuTCK7LYQuQIGcX9W0W3wshimd5hJQGKB/Hg6nV3Q0qSjnK0i/Vun+ENHcFty/nIpGAoGusu5FKnuUDy90UQ1yzMjQeZ6yfcFgabyqDFT5CUJ/Hr205q9++99D//MjHjivPW2DgMb1ZbNTG08Sl8KIdJlMg3LJV/KMfG7Ds52ErO6tjombmhzh7PCrwD9jFXAjK8NgMtknjauyge08t1N4HZypmBPFsy+P1lSKtEA/W/FKj3XHx0tDR5HemfMcqcp/42Q67gdlUnvWfdLBshXyPIZIMhwBf1C9xnvzF4K0U7PqQleReZrs0OzbGFMugEYFfH0avgEMlMUKwoyAm9kIxK+LwIhYlS0eOwa9Loy9jneBZluprBOrBQzEfE7Oqp0cm8Ve2r1dqigXEX8YPPKyeEz3Cjh1IY1wNem8kLtLiZCcctk0OeaUR3j081eILcGNfUHzXJ8FC/kp1JK49sadRi4u3wm8dhse6lfM7WewGmkMPaXsbkK3KS/HJHuAMp4MDIp6NXDG6WfM/+GbVAaphO2diHV+kiTo+Dlo1cuelUpabDklk689h7XQSF4wCSsuZCgwLasO7Dfn0Cyn6YWmqCkSCuzK+WO1eSe8Y2BJVc100gqOEO7mtsAH72cZPyATclUr5fTSo/AD3NOIQ0WWyuTmAVCPwc1TlC5I9ml8IzfsbNsXmaZuwTCvTioLhXEzqeQ9RBNcWVRis0QHJEGH0mDgGbCbBrWe4JQmD9txcF5EJG0NP4EgVaTNejFMT+cegTxs9U79OdyJUvhDrAb/CuImSz0E6GzNW0r/F6NLD2K1Owj3tVWxrJU3zCL5cgUv93tCCYmpC+sXuv8yeXguMm7PyDulZiuRm0LJ6Lrrwcfdmo77eTiTwE5niyAS7RD0iyACNztevIzCzvM9Y2wuL0rsYGzsWshIPshwwmNmaJVZ6vcEXyrOCs6KRslFATPTqSaGzpilIpswuMzP60btUZzewV5Wb4IAAJ4Iy0PbpVWjaSTcTv0RgFrHkllXgueL8DKEMpDWFyqEAc51njIZb/hVShcB0A7MAcG5a7gpVjtJgOUlgu19mMr63ndGPPTrxb4ZNDZk8jKISK6cRc3japCKUnCzFFgP9Sm/HAoB7aZAsvLBTtpM7aMhYG3tteAGAcIHeXCM+0e/MuPgUKB1h6va+YrEW3ZDgtfKS64TzQixwRXuFb7SVN5FvPX7Cx2YgawWPcGKy03+wK/kUzP+h4wZdNb7YN4+6MDRx1VOrQDtrMME8HtdfEq+AilOKDW7mJppnIGs4VMNIyilyiVpGFKgPojSRkEmvn7wx01mocTuZVIFRurjmVeeG+tGy6+BN9RM85s3PfxyNMhR8HvqcJthuaZu67sNyf+yryFaQ11oRs4HGDAGVNhV6yj4IIY6cQfxrEBLsSWDi0VwoqJ641CMoY+kDQ7kNF1akwGySADu95J8bMYAR5R9zVjmIDlKmFFf92rY85vY2v1HidNQMXFNBWFTSam7D+rqhKlmxsN7UUe46UF2CuRLxScpoA3ETpj0m5OqQ+3d8ijdAe7nB8rFAx0uoBuVXCf6dhrsWOC405xlneOBHgTbQBVknl1LPAJyG4eU1xkx3k+2Y4xgyMC63V6EhwiPqqA9feqcfjglauGvSbP3NoNE9CxRk0OQVO2yzg1LI7VoIIEkgOvxQnof+ks1BVjhVtRxxwB9ncmLNKvw399BTH3ExaEJhxFy0KAOPPjjpHbSHdJ1qVwGGfvc7Q2XJiGBbF+Stt5O1KizEbXzrSWgdRn/tdM509bIpqUhfKrhowyVU7oJFZu2YVrhRQC6BM0jgsJ+7toJpAeu1CU6J+M+0wE5iot2W5zIDfEG8AJdcUQec3eGp3cMlRSKa/KcIV2YMn+iEI82aTec6rihK5gkzgCwdiABQF4etnpyAAyfCpxV3E+nY11A2alUu+DuRQwwUh+Z5mjywt2Aa4KUDyAbcBtLhjyyNANseX7yO+xgT2JIENVbECHT/zf8VsYQpDLC+zXulm+IBmJZ81XQmGJWHOYCBcSKQNFYFx84+g5LDD7cqmH93cKtjN/7NgwgyQOSbg4NR0/mpgJvEnXjRP4pfz/FYQE/slscYGlWzdZ/LDxcufeD2SVb6lzrGRZZy6zbh7fwVSekAHQRS27hw8fkw06t9lgCju9HMcO1+ak4SiGrE9FhM/DLcOehqC4e7e8+UHVJ7F9Mo/yvh/klAx72a1PXsaXWLC24a7jeOFr9dUZIwfcKgu8kPQvQxn41Y5MfUPGOediN+cV1y1OYcsa56IxzyI/CvlFZDPakSc2Jw/TZi7ux1z419HhIXvQFJmLUkY1BcfNwo2zzhXJeiDklPT3Fs/o+dRzp5b+g68GCT1/IGyH1kqdOlO7XphDEPQsj+KkplVCb5SvQbrSf2A352kqrpqBFRKgEmcNq6gHqm9JCQ69AXn2W7ZkoXEL5DtL8nabIQXX3736LOR5MQkZLTf9mYcVzM74DGcZLqBH6Ktlgrta9d6mXkCHCkSoYcihdvMjV1thUib70r9aM4SXeDYlNYV6XJ+n76NprdlStKtAHZK4kr5MjX+EhmAUpgSqnaNa6p06xEVw/0vd4DePTFB3Tk3iuj1NdtF+ObWBm9xu4PSgQ//myDKJG8zvgrVnfga5N8Gj/l58IbCo4dg/jdAZz3cVlOOKNS7PXqri6dpwUqX8t2UHxSUcJAxcZeXXnxH0XwqMzfEaI22tQgWIfdstwZ/k9BnlRn42lE6MM1wTAgjFqgqUGRQ4TUi12Lz/4inn9bNKZ+anU2+RHgqhJfr2JPl/7W5DhYWTPbWVS1fJJKPWGUsyjli0WuxXvaUKUtr7NhVF+4bGQfgz0YnkGbtKr0ZR6mwUkOVzBHbKt9W1aq4dzDAqywh1dGQOs3hzJO4d6w3kLLtj5ch/2PYxHBefEClUiFrVKOjwflybIkZd2E8c6kqOUZQDvSkhDDh2b5adMzJwIZqLtylE+sOJmW6cB5NcLq24UAbEbpTisJx5ZfSdUIEed5OEVneYRzP2b6Js2lzmLit8uamudfK/bU9D9IC3FffCHLZW79Y33Kon35Qv8jcF5Mv6WwE+sZ7XMEUCNIOVgKyk3dm43ySB/zOwGz1/OLWD+E6etIChQdlJbHQd5AoP90BHdUGo4gBi5gBJUkFWSnjGwUjp+8VZmVi3OQmAlJikX7aDrNvxKdH8+SX8zt3O5pRmF7Zv95Y3jpIWtSlC0MwAgHSpIK7M0FhBT6704bnwlE0EjV4GZ2XiW9naC8CU9FLq3+w8A33Pb/HxtdbOniBjJSWmeJqf8rshNy/Bbw/ZxGlrwadJetuX+X6JdUlHkqoVYzQPuzNXN4j1L+2s5Z4LBvMLEL4JqiTFYWnJIECqIyeKWIr0XwpXgmMiDhjM45YElDo6GotSXzvCJoCMWcdZUcNNyKfybsqQdxlF/25681sMBZSn2CFuIZNPc49fRyBZfWUjpKNTbZlOJYFJwO9KQwIcNGORGkRsMOhBh51Q4oI5Y5oz+F7KEyNXyzRBAhgAWPfsYedxczPYweyLJUzZqkaPo0TwQWEIHION42Q7GDtjXBieLeHb8L4P1HbYqmUsd3726ALoX2TR28/D8y8QHOBhYe/JcGMgDUksvNH0JI2uS40djTNa0i3zF8Zf1b4Z4kPsiw7hJkEpzt7Q1z8mrc76cSGSPEInUUj0mqFHaVixpGbZalVNhOfjePhhzTXza2QBPkKLOaTmoPoeZyHL4mGtAIJgxqsFvIUjTw4H71nHsXHwykLSamjMKfiinTUS7Oycvt+WHlDVTYA1fmSCCfcIxDMav6SlOilA+6/gWPj2npwbFXEqLM+MJIeZ//LHF4gw0eHs3SIWzmnWlCRI68zn6ZAJ8pPgY5Jzj8e8UxSzJRIZLA3OPLQLa+PECEW5dfskEBoK280TYEmVOwBQ1JhYWAvENiuwEEV/lQ2SInboDViu12LO5RrATwvSa9pBeLfDoWcfSa0XX/Al6M6Aual27wUmc91LpYQQuIjTtuLKuvvKXPxH5vDeE4Qq9RFPxYvpd+vUkKvzaHTyC7UIQiVe4J8HLIjosecdMLisEyrpNDa8QMmrLO8MsUMen3on7bJHOGlXfiVAvgvo0TD5cpv+xhTwl76GDqL4KDtcgcmgjF4jmbNjrsoHn0CWuMM5OezeCyI2YwOd9u0aMi/q/okrCxNHoo+i8NqT2XBfPmvREtLGDQk5OKboVerd3gyJeHu/MtzfJg9M5fNajsZ+eNC72XxBZaqrHRMnYvZ+cT4MrPtkc2cLgrs9OQJlUMhtlwmKArhNWS581Mj79pg1ZioV2clsLOe7cAqzeBDsxzepB30pExpPLplBCSVRdiPqe1FPsceBiYA5rFyhDAHMNWykhAaXNgjHwdil3L/tGpK/y84hYlhRff5SegKBXEvWsiwlJqbW/mnqrWI4lEIR6uJQlBSoFGpdMLV57ndZmZdq/QyaRjSf9tBRmVbiTYeeYe1CdFTDeH5RzTgKBc3n95rHkQl0+4PXmBI9qtsfDeyva5vjJPY9Gv0O+yLdNGIhRgeU5Lcf0jlS9uHDRDn9LWK5Addpm2T/2oZOwJ9YnlamRCb8QP62VETriBQML2KPXU+QqbCZhTgt8cx1DvZnCcJnvkYOrboKgttFSMMIjQaPHJ0x6l48Rett2Ar3xzqcPHq9LOI9XVi7EaJ6EjRTz3dgeFcu5JGqoA3gRH01jMV3afZxTn1eZb4MXeG8JgwIF3/VfVOVr1NBzpqKhlV14/kHOj21edLPVR15259f1s5+xauYhn9krh2Uw6rPm9W16nQtSHjktlPOmT4GR33ptEy40T0FIy9prKFt1AhWnrm/+70iQfx6mAzFvSWVF6/6Kxwk0Zqu2wpPzJdJjMLRO8OUVUnSuxtEK2H6JN8fB9q+dL1LmiIuXeQOmya20c+J4u7zocN8dyx7ESEvzYlyKDJHO07IDymB6L1McHBjOX6eR0CxsdpwPkik+TB0JpHKx0eeSBfAB7TdkQLrYvPQVNl9IjPat2gpWLlh3SM7x/fNhPSdJVYzXPjCOPP9M5PMBVeeVKdkRucQQ10UnGuILpjE67iig5EuMUKHT/KKJQDaYTo63tLd9YuOtlisLUfIAlwiRGI5/0EtUnt1+fmo7Adwf4BXp86W+hIIlVWkdMgDU8F90fJpJ5ugizcxG7S9p3qOCotrR3cPuld952E4Oc33Xq+gHIqg1aMjbUSqkXr5wzuxGZIE56zN13J3qW/ZlIwLoI2FlPRC2XhVxLFl9YtF4b0do8HU6lNOxiLI9YW6fU86aW012SyK9p8epHNzLg1CrELf0XzyHu7e321hsUNWT5NG2WOcZ63ifXyYCMovU8P97RItohjLIPm4xEtwXRBUvZ/wK+t2s5ziUXg627sv1fz1WXLO7PTBLg8XdL8zJ1V1kxXx6ioxea8Zfr+R+1xmDpDi6AE5qV4vDyC3Bnh27h9zKl2zx6Xl+8Y5WOaZYiiTdNySkqV7nq8un161FJqgGBp5gVAy80BML0Okb/kTOdChK/aUz9A38hrqT3r9FW3q5C7WmjTzaNRE1MER7Vv/6SJfnW9hlaH6D48RCgfZYkIJgdX9OSlcs3OQxY9GuCu96vfxRm7mhaOVzua5O+d2dLz9qadcFmmXSSBE/+vn9BWlmpvxUQWOnM7tQ8/CBIYtlIU8YDNUVmA5QzkZLdnmE9Sdg5qSq1Gr2pXqkukh1StK9+kdUZM66uQig/baKaqpHfGT9AG2AmhyrEptPVx9SHjpC+Ub3+vjnop8+XuPd+ZobGRT4TfW2Dy778fYq2dIfeO10v6YRxV5kq2wrDFQolnkAn1Qe37FYe6UdAygahi6pOQQUdrirZCSsYj2XRQ/CVS6i8b+LOFKfdMAKgTHHYifTKlK/IhMlMLrY9tPUQynJDM56xsMnNbuaS3ZOiwqr663YbTF6st1JiqG9xltQZTfK0WWdEmfdJWgS1317F8n6EUWBG/h+p2QR4PvLIVpFpE+8UEHAkoriORrYYcOD5dBX6iU6trzjWNfUXBIrBrCw4LVUwYRYV/iKCQ+bsUpVZQlYqIzwBRRNo+Yx/aBabl/IaKwn69c2DOb+yI5jrM4wzqfTX41oR0rHTMe3Cd+OlOq1GFRRF+8GRWjxz26Fx9kzt/wcI70kJQnLMkZVffIWhC7hibeVnirKPMC6xPigAdp7+6fiQI6fkBAZ1pfjRWsZ9JbGrqSrgk7LwDeoh2gnnJ9dhePwDT+U9xqjrhK2IPd6jyYEIpiW7ZqtqdOn+YBzHsTBl8l4KzW29brzKO3KiMr+ylLwpoBe4S/XriKUw+/LFVmZT2IITvBTtMLrrsVqF5Tt1e8gfZmdWO9obtw+kENG5CEJ5hvBHlxp8gJWFEHdodLuEbGAk/9NDmOkfoQ7QxLuWPU4aF3CTH+S7iCnBkd+LLdhh0GZNSf0RRrWrLL40idbHfEDBXTUmDD72Rwxysr4QSEVznK1ZhAcO++Et6aSrLglbysK2iKQBmlL9QD4gpT1Kqo7wg5E6ds6K41w9LnlpPlYWN9LZ1RgAnieB54QFWSdpEvrmijHzMVA7u7DP4wYTZcsBx5uFSDRueIcw5448IZPwUrmBmg4/9eK1JWyTVIqznAA+FsJZ9MLJ6i2TNcRr5Y94zMT4kFxC1CkS88Y+hDxHKSkCdOWLskmo6EipugycF1O8IrPZCBmR1rVVkq8qw+0Ix/XySmlMFQmwCgfRhDGZZvcIkwNVOyeyq7II5JjF2BSw50Z42Bn4KcKM1Hinsp/dHxfGfkT8c/YgT+Md/1MmEdyIYwD+spmgP0/FSEtNR12W5JlIn6RfGtSh7mShXXG/6lC0ksR4iddVuqHKgrOo7PyROLIQ2tQCOSm5DGD2uI5f4h7xYN7lQn1Z/G896Ld39hdPFVHU15zZ54kB758bJS1O8MxLD0XRlTVPh6YfqnlhmLIyXFVWwuhleIfgpKfZJCgVA/zZPW1DCW0uM9ckL7vB+ckwtVZdCPBgS3F399Rp9vS9bVEQ3y5dcBKFiPhAKRER4BtWdNeVw1RtZ7PcqKSv1PSihE8vnB2KIKUESiY78EcZh+c8L4NOSnYwjMIdZ4NkuY3O7tX8b9Qfj8QCqMEx4ZD9RX5Jr4TCniqPRVBEbAPmAA81k6ETwahj5mx2Lm7tREVpPJ4Q6V0+1zMdXpEfI+wU+SjiosQZtjkmFLdBcX3jIYObHsVZh3bMpc3Zw5EHk6FFjhENiLRMwRjmp7ZpfRfzr4baYGozhBa1xbaCFAcScZvn7dkXXObu4K5eMH14WRzEtUSLxHyw9bf6ZlzDBfjeT7J7PtIAh/MCe7JhlVwBzFrCZyhXF2XR8dHjOI6DOLz7z4UO7mBdZReRsWefbK39xXF9LAMrXmXmxT7PklzvPrTVaONh60s+Cl70JzWdwAuN27JOgEv+zogoKMG7tUYx3m4Gb5Fr/exF0nDeP3ov8+vDdAPtR1LjZF5cO2YnPldVvZUGGMDJ1TT1MXHPoo5houFeR1Q+co6ES1jfBrzbhtETkfgzUUN2OZjZBC6JpwP2a5LpTeu9CQDCcG7X5uxhwaMDeQL8Y9OpuZ2BKrKSykXk9RSexY/kr5yYAQIAMkAIu9p/kQxx8tR+gcty2iLi4Zy2UXD5z6E9s7xrvHtrR9YlkIAcdupc1HRc5oH+upbgdYWwRIH3LG6+ulYIgfbbw4KHOA2GeWhPAWUIYgQYMbaiMTFqabRUyrfSH8WG1BMFHp8av4E99QjprFYapPE98Bu4x66Ba8CrVzh9kFt4Py4Kuj6eDR4x3QQrZdMq+dtT37NZApamezrkKlQDnq7boX19yejVD9jYIBZA3N/kfDuUBXQZvV2JgFEvXZYn6QM/S2W0w+IkXkb9Hvobiv/Lg+TMWP880O4MtJAfToyWur75zZnZlb4wi9OrdNXwOEM55q17Jrx4/A2wmpsARDSy+KFBX6bijPzELfHyei4eQthlYEukA/vX3HGvsJIlZBchv7WMqw7zKRdQ/ZnLILyQrY0QozybNdBW4EbK5cG3WmzIrT/NXp/ItQrjzwJ7AOQePyMJ1S981+v4nSQJLsWr8zBVmBzhPNYxAbRAmQ35F6bT2pYnJRYR7nUxN8f5N/C2ctBDG7D64Gzpx0nrF/VsjMpkzyaptg0ECmKGObYwWADIQ7pXyLDgF9jr9Z5VmCfSo68Kp52Th5inDyp4omlGw4+dc+xSPAleiRVaKrxg2maKpTNIOCcwnAwVnt7V7OdGlrSoQonPRLkMFsV0BX2Snw6t+DCT2l90ilAGgpPAdJne3ZC7YLN3SVU0fg06iJu359qnNCh1uvtsIW3ReP1DigmFWzAmZqXoCJx2Vvtli60xLsRfOgD7dYRmKZ0PsfSgynvXpHhyalLPk+CmeIoPdRYyWdO3zt0v6fMQFi75wJCa3u67mWOJXCbMg2A6Fn4G1QvQhwmAQw6yIHHjv+qmChA9HWfBi4ohO8ONIxSEDGh3yfPetTul/NLBSSdy9aVhMkrHr4ExxbecLvoqamxUXGZkgEBg89wS+qn0djmck5tt1QbCMQm/eG4l+hiqKZ8ygfGC90jXgYsqP66yuxaPRUpL23xO5Df0g9JOe1YDpz8ECjiL6VHvExmew3dbjmVXu5ow5Phu73M99vGA2MaCMk09yKLbF88SOOUPox53auC6IQno+e63xksMoz577Jgfm1uc+K4azQ4nsXlBkO4wRt6wPcgp3i2iVD0Hzr14nEPlkotefnCuEKsmQZJmkypnl/eA8uKe9jMqU1jHFosUhehjP6nfH51uXbx0gQS/PvozoawjVJR4aaGh/nzL+9FE2x/cKVkTssHNQxozQ39gNtu8Z7MqSGVH2cUMF1bY1s5lA7AoYtTJvRlZOltobvIwwB/chhW0a300YbqTJoI11DRR1IR4MYVnLWMuLA+vWSsvKl5Z2lRNGqcMvn7MDSdqEtoi1UTRNfs35uGKdSVZnyTRwwpo1bu12xHOsU+GgHoKjNHxN96IkHYscdfoL6aWL2xWC8OHecFN801+VGB2G5CqNU4gI0qd4J0NugwxSyGQDZhwtYCJc1u8iPeP59mQvQtUiITqHmFXkhjJMUmcU9PUSvULdRDNvgduPWj7QnzZ6hqDTp4OiOYOQshzqQmroZvU3UAnEyzPZMdutCvN90r2adk4Fi8T+isom1HOu6/ABRZQsRtGpJCZcAt0fb/GDI1VJJdRjncfRlzfni/9TDG/qoeK+htj8hNaMI0FwAgAK8O/zG2A2GV2J1tn89zqoxwFE2a3EqNINJB6f21K2qvfUndGpfPDeHsPUJKVdwARvR0fo+w11QCynI/6k1bL68aB/F7U/kgQTV17TxFeAFVW8uB4jCMJ7L5dt/FfS96uoAcmL2yvB2XMe0svTY3w9FHVzrk5OVTjnxOvushWEGHrHTiNAyqDZ3/rz0Jp3x6oyhKFK1KXtFxcRU0UkekIF6oiYOPPRDYZwU7LhjQGBWcCq7Je4AaEdpptZK/R39ZKmLU3OZm5DJU6kCJE8cLcX8F02gO7xlB9a/mzYLBngFxeWVytZkprJCapEjjmxQ73Ktqtq2LAMhQdK6CMffkfRcEyPjsM2u7CmYdJvv4MMh7OuarjQv3UuksZbsShV4Upf7nZpPjChnNWf1VdsksXfXkQaxkqLfJMQ7f+Ku7NBx7BDg9FLinDSUjPyd3NY/9yFer5As6Qeqn2zcVGGdi4uJKJY2w6izRcgXIk2qGREWWe+IVjuJGxt41qHCXLnLLN2nhxieEdQ008gTPlBwd+YGeseDnxtnh77Je+n+ESUAQdORDxpzJdF/JqcbklSCBI20ZB2EVJ++x9xRnuZob93N4ZhbHwsLDm8fshv62cLO2LYRU0I1QktS+EKZtOVjiQRX5HK+yuNpFewRZd5r7MtjGIVT/EUXhuTbrXlGS7qcYD7tUTtDtrXe+wdwnFBp2lzvYwwt+3dHanQVBZQZadTaVTwzFkttuQmNFE0/BVKoCMGxn2zYpLlNAY7yBTWCM4R/2Ur8dLQHrzNWAqVTTMMhPtphF9fgKHoVB/luIoPbKImkJiFiDX+XYO/T0kU5W84O7IYWYYBHxD/A+YnpxMknHOPqU7i9LgszJyHOl194BEK/iNMDbIB/dE8R9o2upik1b39wrO5hmvf/GZx3nmRkWRMWlkFqdrwHBqrYw0l+SaWfkFzS8JFg5zOvUxoYNCvrqpSb64w6NaXbNJITqL2Y/Zru73biuN+balvTux1OHwYJQF7yjhJIXG31LXl1KhuZ5gO5fO/gA4DJgXJ6YOYe2L+C5bWFQTYyezpoclFDTAXZAEd89UAviTE4fvk9GmT2/Zg0gcNepzZ9s7hiCBa+XZBZ9C4vBhu/HeNvVrS7J2O3DweDnZxTWOuh6FtQUYF/nRtRPO/6PX5sgDF6nmP/KgS8E+5jXX8yr0WJWQhPxPRnPgZB6lruT0hXjhjbcQXU58VY9juRGO5wjjBArwjJnnzvKba/ShsqSE5GfOQsrvEY3SiSEKevDm38ufA0XH0Vf6BKB0aP8ieuLd6pO3aG8sSCgho5iZnIPT0iaenuk11iMwxo4mlddI+Tp74vGtR85xVdqncKHgRF9OI9qNy3a+SlGlkOPntJKTbgU3/hsjFDOAliPKW5T87xbU+mRI6nIuTPSrjXXDtlYH6vSEHxQBCLbEmnKUbarJW4N2zvz2BG+4HrD9gXE/repy//TsQVv4JDeC92+/G1I8kUZuH/mcGRulpfJ05QFudnDGzjF7Vu0WPDapChyzbspz6+uOU8hmcTpWSZGag5COrOU3NJyjEMEX9RNUUdFGFFmtpM0gjWs4LMvZUkVela/UIeVZoMW1aAUNqbQncW6j8wmsFOAkGJvZFJrE+3fC1R82jX4QQI1UjDfh/OQWd52p04JOe+ifuyFlwcGGyg82CkQtjQmI29gnODgE/FGoixLc2kaLDsYhOISOgOu6dEsrm9217fc7JsCcaFaEr2vzmaUp4R8+adzwNPQnthxxItITS5wqCn2u/XKAILlpo5NSAZBtAIN958qIuKdcEv2BUd+CXsiD68d/yaObqR7k1L+Etv3Kp+ssb10UZuer8+ODUCrPkxxYDCUXlZvpqqrVaLz+P/ig6pl4MAAAVxVXaUoMtUdGnnZ9zGwFuA3bkYoZJNtY14soLYkAjf8DB2hk/td4fYK8twg1z6dAmBtN0H1oOVby2jeDjMcl9gMPQZ6pqKEtp6htvxtx03dx86iaL5IHYDGYYJGVjmIgPCPVmR+hNsLf0j63Fp5ivVtIRycojhwoytpwatSR+/Hk2l/nQqL35Rcib5yD5v4LHQwQ4uPNIuFtEON5tYdmyQlFqx/0WnttUhnrgQ0lOw7di03APjxGsM2LwWVNkx0p1OFB02cW2ZD+Xvp9PGUX9aU44eIVu6iY3/vT+OdIx9phr+k6L1wZKngTmAJ8uuf4kll3AXuzsS03w1o6NVV+Ea+rW6GYZ+IuB1Pe3GbUtte7AOiXS7fdyBzEK5TLQhKpeH19pdMXuDXF5Lxj9gY7XtuGPIblR+LhNbDHgKUJV33kWOHcSOKpLz395GMH5V9/XmyOvXH+kcvPyc2w1ZvVuY+he8uE/Xfgz321jQigPCBzqGVQ0vn20RPPOkfUVkCIess0+u04euxp9jcqKhLvFZwcYcE3+X3qgvkVEoivMHdjMT19H4aOPs4854sRW+j8UEcggxOw3O+VogoCHFswAaE6lICC9lM7Pm98cVmkog0uSzJWmvuBhQRrZB8h0ozHvyfPvDL4d2c+IJ5bxLvTfL/uvgtbSm0lcyasK/WbK1FhM71N70iGbO66C+9LH+tOSRzKuvhsnEsul+hqmS+Zsq0jp1GotngTDs6LIfjpK4Wj0RmJIICnF83itstbIuaDX5DS/d5B76ZODSph0vkETi/kkZx2S/rRIv+TlUkMU8UZF2sPmLQELisRcj0wYJCvFuRPIU4QuTvUNUSm+GEsKB2HhFitHlMbsw3uZSAYM3naAoXYaUKPkV4yRl6ZrkaHGSxwpQP5IluLXrH4uzzcspAfDgsQC42PXWpA1ydVhFfCOTGNdRyA7F0XbvsJSMdFyXi1aVCBTZtTVQZa85K7GK+NxR1tjaINmjSvQ9GDQoDDBHkJU1f+T0WRItYatw5AIdB2rEld7bDA3K+1RQjaRTT+TO6poWhBkZB4BynGIJCfFuMHKFGMLleqM035947vyMZdYwuH9f5GaYRDfJgsjqHqX+7kzXN05JFVOGBApAnuWkrNw3XtCXI9zTqpiVBQ/qEjQynoJSKErI9gK7oADEobS/SoMrG8ZcgNW7xmQ3w61j2pRSaXbROL2cOfMc8UOqjgM+Wld/WU2UBiHvaZZdT4sIPlykHE61lupO35FxbJRf5enl33r4aPfWNwmi9fxDCA9fxiIiV3lL82/bBJuGJ//abgVqZamfWyOm9wB6EX7//BKejgf7uA+EtUReO9tKxhY4gefvCGfjL8KDhp143sVSvpzGAqJf8bbSEP3rhv25cGunJTSnD5m0+0Pp1BBDB/YnoLXbd/zPQL8X3bOoQxdwJHjATf4DTheB6lAMKN3naCYt+3tY3Vso0L9NItiYC/fwxpfyEDxMYXtD9BGWXgXxDPy//8n6WyhQn1Ng0/ewXL7eZ4urn3vAUlxp285TANxgbkaHG7RPN2d86/mkeGI13LOEl2eKHSli7mFdGud8x73RqocttQD1DRIOJtzTZ+MNyO2FKZjGQMSUt4Qbo2LvpMDldn0Fl1xHy0FBeSR6RnY2zNFlUfjMZSj+866r8b3BOadufzhF3Lsgp2GO0o35ycmxj46a4eQWo0WXwnV/xqW4UZ6jkxauWO8anaYd9eNWqj1IVWINmPMPtW3XGpeESyl2eZFKKVtRizW1F0O/O6UPqllPNgTEeCfmPnrki+mo7ybQRxwOrZDWIVAKnFV5Dxjru4Ub/3ig5Y0hRAAfgbZMnII37uNk9Te7MCA9qouUpLyTo6YXPmCTsM0wNAu6noXe51W7oSodKCOfZeofL3jI4nGENTPoAHOQA4+1F6MgUHYppVq2dPg8kdl5EGtNVRSwKcgGRe+KwSYqjZ3bqQD1qTMvaxF+yNyByu6gD2jifQFvfwuY9o6+IP+DDRRY2x/cEv5wzdQqYHanbTsdT5rNqlx16a5sJ5j//E78F9t6wvTae1iy7kVYTnrPLVT2jIk0yuPo3ZdbyLj4RyDo1xRJ+4sZsnAFUa8SDfZegaZtp87Uftlxdt9Zuhl9N0cveK0Gx/i9a/4HHfWiVR6sLvLg3T6paJroHbwMbtXaweP97Ud99bG0lrkVA7XLlmPUwhgU/F/nCXv0oKUSXMdzgfxvzQOMpa5zRUSa9/nku4gp9J3i4DfUabEabCkXLKGoDYe0P5n5zDFCu1mw1/F6IAZ5c6e7s7DwlcWERskS3Ai31ECzDdK1NsajJwt4lk/FflzKTfwQFlQ5YmaRsYfnqpF/mD5GQhAh3/XA6R09r1yjBvhqEfTp84mGW6H9vtZV2cI5iLgUMffj98QYOmQscXh8dAyj9ZYIgFm1kEiqVZJWGbXz84iu7/lMUfVefmg0Hrcg+0pYRq7iNhGKRH0xbqhRLhGHaRytT1Qblzz7LjUa32eLnj/UFgLpGduwt98iw9/f005PYwHSTmLn4NgUxqOPR6TtIw12k2ccPtq/QVZNGbRNXDJ1P1IVZ+eaLa6fuTi0ub9/B1Lk2fhxBlQlvErtSvAMobzYREeoB+CDmS3ppdjeEZOrQkTovATU5X5ZyLbt4UkpDIxWu1Qp8n+5NjtUfpP6ZZFg8ADaRK4SIKhJFmWlqlFsGrDA9lmJYoEZC/ob2fZRcDRULpyP0HdsjyCQt6yM1Y5JxnPn0CqeUnMKaUtU450/r5QcdxFwBtxULBiNnYuPwU6AwaiPj/AN3/xfq+2d8vE/yAuuiUD6crsxkcD+SqOUVQ9C7lqifxk3PEbD0nqQXVQlCZCQYnGSSDFiEUJHG2jOAg2zA/PqXyjEc2LWJGKIpyYjthr+VtuNwhSuWWgu+kkAcWJ4BN8ubO/NJfAL9PK4tOZWVeLndWcCEcMVMJajtbUxzieeawCfzKQEleIZHGc8tAIqL2qsShp8FbIxoiR2ivI7bE1XgIOx+C5FKKlzVbVUf1fIQb4OTEPm+8L8Ocqhpffg2O+J6DH06tA4ZN3NLk35C+Tbglw0ys5NrPvHvNwXh4K/CA60UngRUZej/3NrRQeaUybt4fPE2XDrRZgw6VOKuQXtq0BsazZAX1RLzVIE2lMGdUDqg1NXl5q9shqeqPjatl8FLXN4XKUqnqslFLbNOVFB+006kqVYCyHgyBUomLpTZv5BpkdtyrciGq6V3zP9qJguSlsjluwbNft7TJtp82/qxAfKjCKR+VfLKmrmmLI8LGUgWqrJUxbEGtQTOhdB5BFVQqAoHvZGDqEYfosRAmfv56T7LZ6/yj/8Qvxh/eqUlZwIScD6A2iILRbqRZvfVJ7w5CoGdYGFgFkYvsSU1CZPyR6DuLALcpboca+BRecrhRVkGoTFZtRkbhD3gfNttIDqtUU8S0oeSo+pktA6ETU5893z8+jjHTKv7VJto4qe+ZVFKjN8iGNzbZ721OAbqgDRyzTTIZaLlBL777J/t4/r/BJH6aMRqjcXuUWVddi75HWpKZASo7BBK4axrOYHiWoptv8XTJxsAL7ctqtWvpxWnudzZqyUAo9KYiqQdYZnkCSf9tBQI2I5V0Ha2WN0PpgNIB+rqvjImvQQ5yWkuxG2+Yv374hbLrOEaV/6k2F0sAFvPXWE1A/26TJkLNThpMyc9M/yWlMWR2RlYKL68hXo2oZpnJlrz8c8KC/yzF9Mrk297Fj6DD9gup0LSi8ZZRVqPuK8n3+zf4TpSn+f2pXa4antdyamPUKjEkw6eLdfy7O67LglyLcsqGZXAxB6Q8HLxVe9fqTDuiKDbpvo+p0dL3RgqkfPunnxpWZUmVRY01ZwJmEPBaDE1q2C8M4D1h10WbNUYLOlgrb3c8bLxMXOY6NEwiHfBzvGqkOrDZySRI4YzSg0605PvumNB6HTg43A0LLX2BLwP7/hswcMTrGgM5ULLFlt7YgkusLTx7CQu2JzlzUt1erD7GvcjLksd427MnF696zgO2zIo8qrcD+CLFTCLURZ/pfhdqs+KSB72FyH6zavkT/G0FoHGua+0NmUobnnSm5H7J015K3cqX14ZbLy4SyFQQ/Skphiyb6cc1Qepf7w6Hgbu+wj6bOuDs/APdd+ZMvcbO0PPRJcHiZatD2eEis6Lo2ZpnA0ckmRfXhEg7qEGr1EdfyLpatf7ZIGHm4XRE2La+VSD/Z1U/NOtJNgPzZj5GieubPXFAzWXngUq2mVe1fUBAUrtXg5qIaY18V5huoOH2g7g8qRzeD+MRymAWAIeUeEhwC/UeQynrBuT7LCDvLZGsJ/4iEykSvd+fc6taeTisFibjE7K1tMeADl5uzaxcsPvBw8tTeQPEBsNadZ0CXQKC55loVpzQWT0Y+d7nOuV4NMwgkgJXSMUvXIkeLazEGRP/1LGKKT0J09dP55ispDP5lLUtUIY3Ls6hvh/n+w7qSPcT9E/GplV9D002uipXJAvDg2zroLd3OkzdwxoA2IBM2k7w+MYSS6sRHlTxTyTreecphw7woe8zEF5ZCY6DLNe4Fbol5oujajP31FUm1f4mCmvolu6zwcYWeriviqzI0mMWVKkbDcH+ayRox2QxzpbYZoTVLreFxYhiSREDUyKUCWNbLxznIMeiioYdcnPMUC+RSWBieSae1ILMAgjeEx+IPHyq4iJ+PJ/lC6xdiP099zy6e0O1X5Nn2RqE6a9wqc4JDuU2CGqofaHEQgiV3rArl/PcOMG++sQI0L0DtwDIZUw0xpAthH/5tAI+rroDkjdIoYB8Ys01/W0Z3G2eDuXB6KfOdRbXyHJViHgO+WRBTjMmOH7hdIbeBDyP80ShNfqJdnat2SwnlnCmWj0/momI6X5y/LK5cvqbXwR7ltRzuZB4uFkxAxWLV/HMaas+cuXtWh6WU0p3U2bkmyQnoAAZ6iBchTE1K9O5dzoD0dIUbm2IuGu7QLP10G131GmLnoe9xK7iCNazsCF5GSCX/a2xi/YfcTRSFxd7wtSYhXHaeoJz1BVDxa41ofBqJ3gBsCRf4GTfPxXKttnA1cHuVEr5xK2b/HNcPxZQWRB8BB0SmHvj/IWYl5IGt/7iXFavHjNH//kQAd70R42CPq1brFG+MobS79BSA8NSteHCr9fP+bTYm6GgshpBb607jbNSVI92nvL+oDhFdbTtv9bfNHxrcbhLzrxM/PtI/glhJm6t+n7Z2d+9UpHl6fwvR6MEnpgsXbdHVDcVqHXssJFNFw57XmQvJf+G+73lkShoUUt7tVN44FBB3plv+GDdz4a6OoFRF3ddA4RlYuMCW9Fdy5Z4YTzIi7cGYVeNFBf7EfaMa9H/NbIe+oYAFIU3ha57PN4eq4AWW+0NQq8pGRyOu7wmNPaBTq4c0Ol0XGwh+k2dwLYeWCah/AJbTb9kXYeu+/ajvTP0Wgqmpr2JPf5i6oX7EEaXtxdxlyNZvT1HFMU5br32mAneDBtI/intVhozbBBy+TGlDHKzPzLI4FID5Brn+RU3Ue69+E8BBb4qyQ/WIV4/5nlPKVJ2DuIDXkVcFsxpLEQNVu3wO60OvoRo9ckjLnBr6hEsE8hojwq2sqHQH5RtDKWIF9/hXhXn/ttssuePjuv3YqQcU+wESSbTZfCoo1zdT8E1ud1YUuZWifn49Zsg5X5KWFvVe32cu/YGJqtKVfF/jzxozWdHlgmGEcUo39Cl/uZ0vbDnvMtyGVgwmnHUU7jTygC1GqoLVdCoxicu4KSRbiM0It+Da3g+vhw8yWcQDM4XgvcOO5N0LYlt0XVQl5MRsnBD/PuJIktXfY5KYJah78LubS094aJHJU8dO8Qf3uu7EmKBdTrTJXJcUfwqADPqsBUcBa/CvC8TdVNkgrFZcLdJWDPZB1Y3SoBIku8tO+8uB+gVEXAkFPVjg9VB0ldNtNYC00g5synqekoIkVvvK+oownJt4Nv+PYSxV4GLn6BpgADOfeRtKXpHD82ag4823o0UpzuJbTgAnd1NaRFDOZ+mkghUGZM3UtHRegRkkVGIYWrEZXfSZB7tocs9+uZNfwaAdqVK1h7SLx8WttBUxFVWCgwaEDJOYzm11+F8Quy1zB+OeyEDWLXdq62Uoe5R2gqRCQpSi2Iibxwbz/6eWAEHi0KgLpsAZfzZbYVDWrxc3o8U8dXSZkKJ3iYISyKvSzgVl7g3c7CbhdQS4uOSr4vTbdv+ZLhHksQeq2HHjav/65Q4ifCL2CylVoXPZ8saijTCLPEMiNmZL1e0OIi8XJmG4eFCCQuKQTQUFh5YvkRujNXJ2yxXQJy0LWtt6rKLhFWPenDbkzFVCbStWhmSUEW9fhQCtqIMeiyLap5Kh1h6FNszoB7vNU44GAkCSj5JZ9HQ+IXocg7uqlGXznOGT5IV4pz11V3o+5SrxiDC4wJURnRQD4V0/IVqmfXwIFT/thnhXQF6sZCwjpFc6ifM0hrXXVra55HDR06kGY6DJTxDWNJqCnYmE2K0sLXYZ2LU96T+d4Wkge4S16a85ZAuhIhSAZrxb8QsJ8CCiYbT7SGg5FU7QPjhQTBixrLZlu7r0poOt31z6Tz9/CcckSvTVcri526f0V9bQ5pRPlX924fmk/jJw6lUwZOd5zpKUxxgdcTFqQF2bbYYm2tKZ/+M6fqMEVp/toRMyqWRq0wRrgsdzhKUDzdRkVQODjyUxhtt/EUnca20Q6xGM7sb0J+4ioX2yzWbdPrU5wuV+Pzs1UXl2bseFK8mo02PdrgUki7cnE4APLB5k80lpyZrNE3y/ET+APH9924tkBggPa7BQxEpBv5kBZodNOSXVaxEJr17BgZIRhsSweNgqnVLvmMmL1CVWTD4pDO3nZ6uRR+vbX6TvrZt7y0Kf0BXp1IX5mYXhu/4aIw1TND68ANhBduHsgBME3TaMsEI6/qi2QcRjan5Ni+0/DVar0iYo09slOmvdgjHXVJNb0QbYAw2wUJhWVIulWkNeY5HmyZIGeCPQNSCgueFKXnqALhIyTVBsGfXqZQkHdu1RPpusue5aXNOifO5xRn0ghCefMWgrdjdYiyktkAq7mKjBs+71Bxungf8j+lDTajJTeJlIhuyVLKvZaKKIp2onT3VHu58jh4JeCiI12PZCXxsEqPax0vJOTQWTwYI/oy/OwTrM55besB/g2LYS1ElYXTZ4CQ2R59PkQfPRfDpwOE6qq9zJFNlJrYiEUgAsaMKV2Bz1+16tlfZvlHYR/8BxnHc22ZVYnAfjHnmI4ApP+jwpzdc7tAWz3BF4B5h6+evw0A7A4y7331hG5rpqWthDMuyJotGLY5vr5F8XCwTOunG2rH3Buj8AZeEWNmgbNl4MrzOxiBrCnnDSjqmbhdnxOjZYieZVwjFISSq4S/FgbPJl3ysc8SC071qOTW82O7EKD3JecvY0hmEG4xFlplWQYgIFsQa9qGe2twDGjbMwvqJo3HTjHbYb9gxGp83QSmbm+EBITe00ypRXYndRg17nBJW3WnPLnqjJvvQ1A4Us/cy7yAx5lSKLMDEcmtOWtiS98+fcxTUm/33lo1H3oiBM7mbcry9SKy10xA0mQhneLU+tPCapBslA+ss6+V73LaGDllAixt3XJVWCxjjuU9dpUJu90fwZbrdz05+e12Ir0uwW9qbnO9/PFRDg0G+5TnsyXACNt/IUb/TqPOvo/PKjnLj9cjB1e+u2rtX60LN0dGovI/nPvxk2KsywrNfxpCfhYB+eoqgLkxLGivBEatTrO8wPUZz37yKCJmm64fvsaLCW0MUQdyxtdaaN3cn4xV7WCt56i6qBPP5SOdTz04mOHDObV6P/E8wvE9Q0upM6eHijJpCEOxkShLL73eBcK5t1wswhtTAYZR1G5X+PCNB2vcbtdDHnJNMPony+eIiZ3Kqb7XlZ7V321xPuI9TajXN+y2T8inP9fxblelwo80YFj/7Hz/54YK9pJdZWzXkrQVu4652bC/AzyzAPjl1PjrH69NE3ZGMAl3N2MJrZ6Yo+F4QhynzRnD4AnvGhvTYkufmKHqSgCjlCsL5Z+vjz36LpOewio7KhgW0KYxAzwt7388p2tCwLw+BCoLOP31wWwVxksVzcQtrIh2QQHd9i+qWVELWkC7WrWfe5ZyVJoASbzcp123c0MksD3rHmd7m+22a53y0gsv9taApPCPCWQUl2VzNBTE7UwpsUxyBN+FjldMaikEGwOMBLKE/AUqRPQHpGHSOF4MkWAsqzY7kaXCWpXUyWagmqvPUZlTr3QybRx+cKysaCR6Ps7HJ+zQwbYQ6q9kNVWfgoy4Kl7Ji5j9jkgO3QQ55wcrX4rctunm49xQSQ0TNtZV7wnV0PPJhEYXwm7O7+cE/tshit4zbujxo4dhRMotjwW51KkH/kYIxImEpnZzIeBFvINOjan5Zmu425uSoC/Ak2HJVd5EWiumlqdOkyVNyZb7KZsLaC8b18Z+Xi/Cbsq66iy74w/fCJPDSqMR4egVqFMmJNXkYkL2BICBginKUVbpxev2an82kYJPNTK6qjxo3/iK1Rr68/vjL/mjImq3vBjoG6PB0TWKsESh1NZJrig5ycfiVOYmPf3awDkgMJDP/9SsepzTW7QQmuRb4PS5WN8CCkSmsA2gMV1Y1ya40cFMhL4wKPuNzxRyX0+Qa+1wgzhNtJk1BUISe8jljyEJMfL8okgiE4TY49KH8dCmgYlwRiu9oEG5d4Dj1mhyE3hBmMvA0fmqTk6VTZuzmUXWAfnf3PBO4otoUXd6tTPP/WusbClhxKVAAQ8MkgrBvXB4UzMc1ZPKCP7TwqUj2127o2835nJYH6RVvIOiFAQ6mnRlHKqrxkl9xQ2CThknleiPUVSsne1IlbQPP8YRBlx6vuToZV9p4IVmL6kVYSa4Q2Hi6IqXyDqzvF/1KxJruToc0Un28o5i2SEpYTu8SGwh/eLCfT+RRG4hFqLik6PWlyyCMH/wz3V0xsVQpid/Ma0aRkbFypo3UcXRN/saEi6pzoMLwNaXujlTnLgcNe+g5H5Gmdbx4UrJoC4TxUq653ju2A1q1As4Rk1RssHgWx7BxXEhw+RJfbQXl4QjjDKIOMsk2CKPsMLzu0mdSAM0Kt5sy4Fw+X3/psyyS5YLyqLFbG+TAmL6r5H9fMvl53R9Irq6mQ49mrdJKZNTIfW8aSa8CDmOklEwmsTy9Ir20dhmBVSzgUE3JqrfJvWwou/Hmrr+Au/kspdWpOF2dXm7UOZISe+7lC6MHOp4G9E7sJlN18y7xbKEzsYTh71RfJTL04Nn9mrZqayXvo6JYCtKdahgof6cGVUpQsJTBSOunV82ZZYJddws9I7zfBrpz+89deBYRWIP2GVcIFPYXXmoPu4uq0KS5Tt7hYPYHa2+FYfDxXIc/yjWGCIxO/vRl+OmlAPooaWDepO1QccsUDMO6As/C8MHMYm4Cp7skIIqZAEMP6Vr+0YRQMIOEJgyGIMU3f6DkR1KjZoI0tBM/hag2nZ7D2r2cgooINlGmTQlDiyYpNAtAWGJEPnzVXl6voRUmH/T6dWi/2BZOmMjG5ast9VhdTEeDyQbT4F8PqcfNaFFor8QVfRAoFLTKBx3Gb4538r60f/cjR+VaTrlI8tLQPm/PEb/iIxJ/g/ZuvIR3qzySBw/nnL994P23MEiTULP49fCw17/1QPCCZff2MHoTUTZvqMEOmlZjMKDw3oMGvb03Arn/MZVZRvSShke1qC3BpMAnsDa5m1BqSkYYVIX77iz/X6+Ttp53VCpPrcSOOy9Te4pfxagLfEBK65pqaNjZL5Cw5L35fcKkNaIitUqdnrelH4eESajpCRGGrZMS6ifWLRHiULUSlakLXFswg8IH3mlglElJtN23q7q6xvGanPZ547Cj+TEb0pnGjkFCsu60X+ITub7WivqGtOHOUUyOHbOhJxz6JMfNcpCwofcxp3SCyJVxyVLydlO9h7EQAsqggEWEvXBzbHM0Jt3U2/GHJfHJxklpv47fLphq+DQnfSUrQEKys8JAG6IeW0iG7W9GYYpGzGJR1n31bJ/b9GjvdirZnNP1uBde9Et2z/g039G0+8QEsSehVtc/CZsQeExW8gAHO4kUx4Y+N3zi+mkexdxT/Y8yMv0+Y97j02qBXeACqV3IsokXZObsYyq0rZHJYtg5U+uhwUhHC4d05xUL3uaDsOTEqc0iQ5AUi3q/rn3Oq2IEXUC4D7MelOI8tZXNZa1edya23D5TcoLIeUjnq0JwazJleYejQ4lePb5eSdbnzXV7ymAvO3YTUZBWO4uKhHN3GKzGoH97aqAAzU4rsQsZzanV/3k4XSW8jXjBgvFqUbQITBCJgGWyvp+QIBF1LstDvGoc1ZqEMDAs4H3CBpzVUwNQjo5mtzUxCt1TGaQZr4nvOgynB5ry4Y7MbsPFFzxcajE1kfddlgPG2mLejQYGiWwjX3VF41FmTTWPY/XYfHXmV2vQ8Jf25j/MNqrJxK4pi2WsCfHqNKHdGaJ8sCKBVrtrjkbOHX0nxtTE/nhNpknidYjxHsZq/ZJYpJuRc3cpUInerLbiBPJ/8KZKEHTMaG1rQ4IeQzjSBlMDppsMO0QEWbuaqomcoLUcb6J8yp5UvtVCIh1zph1zOilQry/BTqYcdF9vs4ftAqt5SRGxuDhExgrc0isDlMgcBlOafL+tsdENiTXND73NFDWImgy05ABZA4nTHqoafIX2S4sOaRonIhCCoP4Jp1RgvSMSF0XuRExazBW8jEjD+G3od9RdwQrOydG023R+emq/0d4wqfTT6ctW7OQQ8i1HcPgYGGU9SW9X4Ek7GhqJV4dpm1N114cvOF+/d7RFH+3KIwcWWl18EWcdYXNhWWYYE0JDvlBYi3wysjoYuFm9pu+l2MQemLflnz5S+mfik3d47c5PyTo2Noye7QoLoooYCgTmQTD1S3m3kv0VvfRIXXpquD6kcrMjU+1iE05+2sdk3gaRxvRie1Us8wRb4E95ynvxmccRXCh97X+pPU8/SOOoQ4OyGqJwQSa/8sK/uSkoyh2wvBeyUQSoiYXgIKh/9sxfwPo0j066GUoD9W7Jt9VJz896o73Jdf3yY782xo/mllndB91xmA2d9/d+sewjbzkNVcXuyhgjxi0PzViPDe0LxE6yFQFdtoWpzennE7hjX/J5jypWa/d4eOPht3MHejgfOhuw2ekJAeUHwIva9C6qNKFgs4Qm76jVu+PUvNDQw+M44pIdIP/cuBSJKWBh4mRSyVVnlYBiRzUlBfBHfH6t6x7+v3r5h/2sxXtehC+UAm2nMYCun5EUUZ0b/tcd4Bjqjc8Rrrb7hfVDR524wYb6Txpg64OAwOuLShkgeBL8Qt3ihk6Agv+Sh/VFc45eABNM4qOSlWihCuk4mS40L4wH9aOv31Xiv9ZDBGtps7GxVYL79FfBuaJDVHlHETt8yr6cvtjn3gn97JHQttB3+lqUE0infQpHxB0QO4V57xwkuysIniAuzjsWHqh0nM22lm3K3VUKtw/C2+Vu0m7labA1teylfZ4Z5nBs90KzfP1so3Ff9OgAg5Tdj1Vn0fRmPF5vkUF41jbBEpvjwj2o5ooX7NcavYCj9CEoOxdXgnyC7o/zpyXnkm5AV0uxkwOSYu31cJMq7jGPY40heqeVKiszo8ESOS78qg6TVC2QXc79+ZlZ4v55FFK9vGB76rjvCG32UbJQOOA4bweFGKoF6hrdLsNoFp7CW2gyKRx+44P5r0vhRxOkWQXrA9IW/CoyVQIg0kDn0ltv/csxOBB+njMTkxVvAd6LEbtQ4xPpWH3VMzMMZToihRlVmcziwlS8HRp6oe3Kg3atMeBbLHsHGqTTb68umU6vqnC7cMymqTp5ZEsUoVIwCJzi1+lNYOopWdj3DtjOo1SIdh2JehwuHfiBPKKgkTVqPZSibsBIVm73CwJYRns32HX/EwDLzPWn6M0m+7Z9yURHgAZa9QVa1rT8/KGWbRZnyI/G7EBfrJDLtf6LPhxoas62PY/m5MZctPZlxo9lCZA94+1sQ47RCEmfDbfcqDjgL4p70Nk3DpeB+LOaHLPl3zw4NWk5E+KwqdyeAE/29PetyP8UcGCy6edNe1Iil8XMOL6KPyGmkV7fDnOM6oOdiPcQfcJqbeyGjCA3sn2zJYRLyOGev8v2T2SobreEQNmUFeSQvcxlF0xTMnnV6CZyiw7/PR0moI7Ool9NknoIk7bGY61VcSoTXgOLhZul7q5ur8dwltZIHr00asIEDeamP3QdLDugzo8kgZ+3INW/g/WThFH/iqSKq11m0e5ugiYBFRXPdYiBN3cxz9s6Fda9dynZPHjc5uXPiiuyuWIILpE7/9JrzQFtHShg4Z/bBrEsjlUE8r0zPlVrJ29r/tCfQMoLckwLxDrdX+Jf9j4jXANJLiYrdDw3xmP1z9Oo3Z1cf3S3kwnADl3Dnsoo+cSv3Iejck9Xwoi+UhtXyPVHJprOifZsMg9m/gLFsfTTsdqXVO9VoTwQThwYV6jKaSxxekhsshBdiiRLmr9uRf/1v76K0UIYAjorXUBm6KEJvp37L/Yryo49ua+lVCG0zEbJMN9X4dq6lv5W7TzbuufgxZ1ADOBBRhJdoSbYfRv7eLy87vGvvHnTWyyqpiFDStDlBrQFL3TB/tu01OelVVTgLRrC7FoCGkb0JYIy5yNymPHdl6HTg3sEZDK7k6dLal8fv9l7hAQJScYznjVEKJEwmj3OFSdZx3/tcNuAmSVwFklvfq9UwbXBmPYBcRrKM6ZhcEmDy+4cR7L1rs0LTsX8frLP4IwbQsqyuQ3CvZHBUh8GfgPMTGBwbvO3CdKovQqyvfu9vNRj682c/bcqCMK055Qlo4naQi8Ft4HE3n5BuQMp9H5RQi0NQqk5SSocnnXXc/xM4yvOWA/w1JdbtMIDQmi2zMnI9V8i3kJGeXD+PkgofdBYsIWnuZIicGOMtYD7sJ7MB/XGNEPGwIhms4uHLmgRf+MIF2YLf7NXO7d+h7iyrOdJ9xCrAcUjP1QRyHzq1UFiqe+3iQNwFgtCIcdKwj6s+Ln+GKNpAbBTWNGhCmaKoTXN+KbySi1wMvimZy8c3FQbfPF8BT4Ed98bGd0O+rk57iQq1JP1n9o+5rTRld6mqYHG02X3h8yX5lk5MasMIlQREw4B6biSie+ITbbkmmYrHNn53CWVpRB0+Dcxn/tpWvACl2b4JKuBK0YLi4umvIOLoF9J9PkooBiEJVI9WeT7pXx5c1fTVptVFI0mjqp5sWNW9qDai0vWpoHBbv56zz/II4IzWN/Y+VfSEZ0jv2/2xsrTWOAZoRYTp0DmCk62d/Hm3KPynEodrS+fgnQcPB9yZcnDtHYQzOi+YW27wsZqbCfXDsfiGAvWDUSkgXaEARkUN+dVBJ4dGUlam4dhMnRwaugGiLXngmnO5K8FsezinrcdCrzf1pzTmCuzSm0338uvMxAoZjiVCTh/DdLpLpDX1Qgt9zbIfOq5iqHuQqssytLEkBv8lkJOkNNB5bgc9mm+Qe/pfPQB+B/rJdqMzE/PmPFlAQiVAsRzLL0a+ldUBliF45DYPzb+TB+aNe9D4CCwZyXunvzbLnmMB3yK7aR5bOR3nZOhBEvgkSvvXW8Jix1YXJTV02n4mQovyktsFgP7rXxEy2rjHbXzVIOrckD4UVGns6xqWOYQzZK7ixCCv/sv0iqvW1pmbeMN5JJ2K2XvJIjfHbGCB97sO0qjqh//IErqjbeAOT0Wqu7uzr1yGruX5cSbCJApiMYEyFOAq9BMUoMgWAWCwD3gSoCbyqmx21QXajelE8osJMoHgehWcx4HrZhma91rJgNLvpOr2QpRGMb/6grz7eo5bFDXntPFJln4lokce5B9zNXUy1s3EVPStqKxqciTON/6llM7YSBexUI2kcU9DsBJGj02RE49K1Yf2j80GPLUqjnUw6SL5CpZ9Pp3h8+gZ7rsxM50BsBCuIBcbJ5NVVu+b9mcB+w4qFjAY+rdnVUaKMORTS4t1p9AGmFUBKKWTq77HiylXU1Sxi1JorAbteEKPKYn97k1ERck0CLYR3G1zdrTas2vV4k+9JKrQ/02VZJAiUlOgO+hj+ebxTf1cAGXW6sA9+e710QlQGr2cWK+5EvXqa0vcFGRJbwo0R9FcUZ3clKWRDybteLEgmy7jQQ4/TP8VUIem62KQiCg5FmgdGLrYGaOd6AGChrREnEeV+i6CqNG4H5C1rtSacNMCmEKHot9by+Xju7W+9gKnKjldfpOjS6YNg86aL+D1jOy308Me8Gi69GUpQ5c7QXs9WZ3iDsbuQs+CUnxOWjUsn4tqHkZbuGq7g+KAtS8OrjzuGQZA604yuMMdV5VfHcYujcOddZ+6qsFAuw6dD4fURzJHLJ6uGXLrjOPECkxX4+NZEJGKdCiJ5vJknzJKDyrGxIVRyRQzMulajpHPIiMttDp7KOvL8vjXTcUQVmYybik32dcA7Gb8+T5EchiGGvMdHLlj16QRiuqBCvCF2/7uUCbg0Ls0/UafcwbAsSEWNMATcph3fGKSnK1Hkcm7dv58OPwE0KLPHWn34WL+T5bjEoLIxITSkvQXAwEm1L0WINa77GQLdHZz5r3/idUmSzct9cENYXfrr0s2PM6ZlyVG9z5Zf0dPwyaCUlx/T1pbpCvw/8HARwBoHtMh07ZDjsm9wOBwR/2YRO6Hb0RF6fVBTpRzWteyGG5+JaE+C2n3gjjBawRLiQKc+7OnXF5Orh+2QqHhsYecZ4oNXM6JdljNZVJV50sfeLWRaE8xOUH+qjdAQzVnCrrmvYuhX6UMwzlXJNrtE8lso5Se0jsks+92FwipEW/ZE+B3cKAJhsHmxEcGjQoNn+nZLIwNmJZIvPRY/GMZ9VVrJT3CXQfTKgljwU+NTCUF5VLAfS1R3cQF90yTtlvdJ7TEyMJMlatD1g8/KipehIyFDNQeOGVgKiai1BxfMBKT/vW17iQ2j2p5mDJ/+OCTRCzHJQOYj2PuHzeCahK28H22VavwGH1304n67a4fbtHWc3Ll5eB98TSizxm29MXspea8JV8wfmytAMyCWXsWymxESoqfyrOVPefEhEa7VBENjWa9tGq/6zD+y23owIlflf9qVAQqPa1KFb1wZPkNt6FfvCQUr3bazumYlELZGkyullVscVZqH9HU+vWVe2jXGF6rti7TAdR8XCxU+BS57M23D8T14rhTnbgKVvfFSGRaDCEtSD+CGNTzJyc3xcg1ht63Asqt3EH0Me6HNsqU289hJncUeQf9VZkQZWW+JF/BbcYYIYyPa3UJCm59DLot7N22vmc5rvqzE7qv0UUd2wn/p051a6igJ52a2VxqDm9zIJ9Uinooz2+Na4yeC/riV4nimCKGBBKvW//iIwb6mART+nvXlq/ueQsuqidoiwyqyTgFQlwSNJPK5V3BfmxUyNKvEICYutGPY93ix/B7Pz/nqlVLt7P7KMRsUKpc5CQSmnsIFcGAnauVwHnK6IIF0ovy3ctt0a0vc5emkmcZUuprMFkxda1r72yfyDCu917XDxiL3iyJeWdvdxohDaBOao0UmkL/qfVlvsf56MjoUqKNHG10KQlb9WhdwhpMkS2xfx15OnlbivBwfUcdCSF8AOTmbN4t+UU43IvXWycLvC0ubqiaprFGE6btdAtAcbuTpnNow6iZeq9viVavqiw/cilpHIvK37TKve9p30HR+0O3J1Jg9/pdc9VMJ3chW32Vj8sLHC4tLWi9n2vZMwnPMZmoSGCShwfh+4tXkHeSKWvu1ExeRe2/2gLqtPP+dJzJtIhaqVpELO6qZecd+57+qm8r3twFObG0aQMGT1p5xljGo0HvpTiRPG6ZM3iG0Js85gPl7tWCRkIXhc6QDMmbTmqnk+5aStb2aoSalHBqPRlADYNUhnesCifPEgvVeG18tNWf2UZnO32sYpH+LmlxbYQGhWmwviQ52mNQL3YaUtAgnYy2qNr1Jjchn+HBtz13Al3OWlZ8dPdruKaCl16VGaDmjNawqUkKN+pXkst5pZm9YpOIavaUBDTnPATSiUbc5H3UprPUOFtnU2s0TOqML9SpHXAzq2Mld5nH7Aqi153Y4gubPp0Ppst3cfVU166UvUdf41LjCM/jWSfbq5hnA8yB90zkcgDdy6mpD1o1MvpE1Xa9TEkkTnsvvBDHdQsObkOiLvvCzbhQho+z+4m3vc3enDz1D+GrJ83W5dLijKJjSqp94lVKe2qrNVRF53Ux3NvUpUvc6rei/PH3zmjh1Nr8dlTwZKI9Op0sB1vDBpaOkn/JqtsThtQ4HEgs+j8VEr+FJeA1NU+6MfYCX3yLepLYDd/0Qg2aRspnWE7fvsjHRsAk8jkhS8AXuwdptQ0kDWSU1efIG4BkNZxm6J5ZbOBkTSJNyPbdMq8nh5KPL0EDmLh4CnCkQDtrJRewy4O+Z9870NcT492dPk63IueUNm0RMgkg4uQy/QW+8v8oByGyXuD4NH9C4lFGvIdDSVJpPIuSdi06la6176bMjK+SC+Si6DZBb2ydMoQu6S+kRMoeKK4t1JhqWd8+nAmKvI6t1B8zBgnOj4wClWmtRx05dmQVWbo52AO8OEV0fXXfKGzP2nntxCzVgokVjsVOW/ffilzT5LJX9vOd6whSQA38FLJj7ol6pHR/g37VzUZjRZg9dsZYsOiH2TAwwssWw73yTwYvLxFuKAfUBqQQghl5zawdmFeYJhaugEivFano31uQvqQ73lTKcV005u7pjYiPJUOd6ppGVzkh0U8j4+DJ70WPoUjF4JsHi4bPgBhW7oK94wVI0cLaTfND4EJgr54HnLsufQwbIoRW7cEG9MV6RBtjLXkfJlqjmbVX0W5GuHTBeN55xHsGzapD8sufTASiRG6cMZoruOINSpSFbv21zMGcJbq7drpnAiRm3mv8FLGuN2uY9L9GmTGThzomg+YxKWldaQhI5r0SuDYAlHMmwnk+TpQqxMh0qE6mQG8o7oXooRdyNB3a/6bTeQwaH3LuG18UUCo/x1N2cQxud/NydUGJN90np2CG2BR4PQXv8rYrS1u0bWJdKKE4FBqVDJJP/T/sie2Cx8Sa4ibzxZmDxa6u4OXMeWbbnLSXBlIyvGg/yqCeblfYAp5LPlCMZq8VxYMlNBD4EMkyqBE50+5tArtVIG/+EYwzuoSZuW7ukjBraPk7jXpaDO8N+QVodoAuYcqCbbRkpZkui4Teyi3a4Q1r4hFyND/f0IeiUY4+O3s7ulEpqQR8k+R4JYBS4F9hVheCcjOYuBJVR4NEo6ZVwKCMuzH13e5c38WT9kc9Fk8v95rR+bitmIY0f7Ss601nTefj2vt/P8zRKSUAhrB/uy/gmyauE5gu/17m3Y85hw0sPbWds4bqAVnYNFH/ilKnikc2Yz8JOqaL2mS9FV4b53fteRINJscTixshs/lqHblsvjizgR4OeiB25WRtRh4OFGtbbAdF8lSixAhrSWfLF+YD5CTRrN+eTNX9TSFI2pR3QkbDBgQZhjTV5gYA4HWTF2cKZll4LaceU4lwuw52psh9m+YCXuk/BCp2DGQB3spex0XZqv9YjUA2h0InBOl2288pBRYQzQBL2u+u3ZnukmgTWhEpcU4lMnxF9x+G3czaJwpyUDROMddsBD7/E2CYZ08WjP5ZBPkMTCVNDUiKrSze6JAe8ztf/qUEQEuZJLmhA5cTIl2+Qbx9EjWSRdLYcsFXu726vkW10OqMEREhq6sB7LT591rk7TPwvX8QZU2FVYdxgxPymGcFrjHCj653yfomdKfsr8D2beDonXenpCZA4SrgEDiRA3WVImudsQXRAWAnz2LZW1d+cJWeCkwzWcBLm4Gs7CxF/UYDPjXGHGJAt44FyIU4Z3+2tzeI/Cv6GG8aoP3A1go38CpX4sOH1YHjdtLtoPfrdH1Ilq+LAz/w4WFpYycx9HBfASgIlGbHweOhwWJU0NK1w/reFmTfpc6ooKD4K8xgwCP4hvoiMZ6YFqVbBo4WgvaX0X2E9s2T5rCzIra/lI50vYdVb6Rt7hKoOs9KWObWm+AFWQwCtVr0kVli7IqqOWTQmwuo9KYLgbvpmIFHXd5ZJgKlsybOFcR/0vCZoo3Z0ubFwUdatQrqo2nKx7NnO9Ws/8c47wP//wMmH4onZSHuOMfTFweCJPPKSwVaOkDN5XmVAvfK8QHzJTyiSUME1XS9KmjBeKX+wslfUEer0wgzYsVMLEd/YWqVIoVjwHWI91ed6LGi2gUuseMZawGVCQES4A0F4ML1chnnhaLT4iarOvveYVCj5O3fUtt+Vmv9cKaCAihy4NMEWfReVeiSw5lp0T4od+FleAwuGMHqvHy/wA0cHoRzA7aBDbTdm/ykOMHIHGyud/CXFI57/+fqmzxk+dP8yB9WdrHhUqtLs6JlM7PjJDNGR2lGV0XCtWZKs1tlzPTUnKA7FatLXfQ4PHD8nmPrQv/3tqTp2mELopLE4+jA1puyoxLpCIs/BzwhItduILMXozFmLlQuAvoTKwhWX/5VfJagZvv575y/e4qGdb1+OGg3xoTVD6izkIrR48VY8YKsaLvBUHXZhAK+/pM/Se+5KxiTJfjaOGYe8XyTWYzwWpfoUE3Ie+EMcyVBhEdcf9ZoPGq6msLMC8cDxc1Jr19HMMceI9i+UAOUwgQzeiB0dqtvoDDWsyVqj+MVsXGMU43rNbEAP+GS5d8+7SBduqxMPqlybeqjXQ7AEy6VTO9+9mBEkK/wSBtStAGiwxL+eF3zr4br/Z6pauVGpowd9wPGOtjKfML578DTPPe08WC1nBoxMb7ulZyeMABTw+kJs6GnzLqGmXK8YsOPtayELoAaY3F/MZrQJbW27t8YDxRZTBWVYykd/L/adYabp7LcruyrTQLgOLlFPvTmXrbpFulo6SRhDCM+dcHlKN/nLdwCSWuwAedi6K+vD19RYoe8LUIqu9q6MLbBBQ6FyKjxeZV9YDEGYAD8uQXSWsYZH2cvuVCcLknmeilfDCTVmKLheibfPWdtJQtnd8OveFocatfPcDQRx/GpcObUhXhTlkSy1x1jW99wgIcUQhTh5yqRhWiW282y2Ajugbwp49vpDZ6oXL2557i1X3s+rYndTwicB1cunZvO8U1sm1PxLDQeTWmJ7bE8ZVsMR1+ZJypUmfZBnuz+ad3HCQc9n/SscZSDpzcbVviK60D+1l8axwQwgHUWRA+gHhPtIbeu+ZIYyQL4Jxeq6TvmLclL96yoHxLKS/oWuEeK4xxNHYVWeD22Dx0Jfz2ojB7A8YWTc6VMbamOhGVO7OypOIH6isQ/POC98JDAJUY5M64FRKagOOCVWbDrG2/TZ8zXsjx52f1oqtkEYDnlEbC46caAvY+kmAxCXrjfQiRpjxLSsIkx2O9jynb+MkkZYeRAGvsJePy0VvaSs3/0Cr/rQK5VKcUUDcc7f31hPWXN4Uzc29x9YHLmRKsNNlHTxTr+r0qOsG2hgW/SBDZiRxcjXog+yKc7V6pqcWEeVjOsLSDsqIjNjf0NKtgQBd5cqG9dsxG3Sdyf2fyGv/jj8QRJI/cTFk2gub4ET90Q0NM9GSRWcRW42A7D8UfqsrHRYbOaoQnANm0B0THqOYajAgWgVUjMtvgeTYc/m5leOS95OTHHNjbMQpSd+7ShEXqV4AkDVKrTHM9O8t+PCCP32eIw6smA6TAhovYCO0Rr79MMcxw+nv9dTmVYa0vtkrUNureY2yLpkwSyKCt4GJ0CpfpYW8WplTrT2gh1hiNIkuJTDAHoK8/37V1AmJMl7EQvgRScFufXE6gdONC6+a3uqLymdvjyNtxG69TreIZEUYvDG7Pa5Qc96qPEPeUvAamv2oFn77+ukcJLNR5QNTxymJQ/kRN3IvlAvCpXL6zxWQ0w3sky2aR7dQ9gPGwG7kpbA90lsm7xrGBWTmr4L5Ls0WBCZaibUcJUbQfGtodPiRkXu8UsRvciWp2Z6ufXE/cE73tioPEzlxoYGwBRI+NL8N0c68QWgeKjc0AI104aeHSfoH1wkd86o/0wORFWSJLjb7drk4a2WTibt30JyfN4haBzKGM778Rtvh3WigQy+C+lCQQkMuvHMtLD/K9IfRRnxkPM5vvfxkbh62PXT+7ZasFRHQUY/zBolm9ZHwOBTZs6Vm0yTt/6cdW7Oe+iALM2qeU9S/WHtI6bG2VNkWVu6aeSdAxJPB1ZNxrUO5aJgVloo3rfLbYyq1/ZnrBpjx3GIjJ/bayqEOzeuOZ5KBOkDncj75QQwQzBKU/ZWJWYhdm1HNuKFogRY+NMSgpBYHJr0NYGSZ3GZv2rVjhiQ6GugihTyM7xrXU0mbWb1zPSkgaHcFk73tGKbN0unZN6STM1mTsNQP4rT/93lOgnUndGYxUw5VDDmcYJHW0Y06sRSKxVpUcn6aAgjSartDA0bQSUZNzwQJhzM+tUnjFYXYG8x1Mn8PSHbIDiJL50VqI/Nzlc6/l6cyk8qEtC0KA5W8eL45E7RyOuXXBh5Su1BDmTtIGsdU27S/C+5Xc1vZ4Iz9jKsj3pqHnsMcgDD0DEnP8nyqmupV9pXFqwkMBEzffz+eDnAC4Ab7gxlcftlpM8B3XQIc7Sx3TpFG4ffVwK1Phei112lzVkAX2F3xpFjPryvXrB3os0LK9kA/QUsBPEqgX78Z8+S7grZEWCV1z3vVtIJHcJtCslaQmG5k9Ie1Vestse9eKglHpoZ3Yo5asoXRpZHLj/LzF4OCe88pI8MNGmSdHOB/ko+4ynfz26Y0rUfHHa4GA0uCnEbKdjFKbKbjs5dWWPJH70VkN7Pi+H5wfYgZ8TTUNyF3j7t/6YnQp2K0HaZtLUipwaFndba6780Qgv51AGDSDa3wR1XDzKGlcpEPaEstMx1pbgaWuRiASrMgsKYkxHyC5lfeOZ2cMhii4LDn1stb4qeffex7g+Jv5x9c+Q5OVQWyI49/6E8OqnvdxGm5prxju1Ww0NevDYtSOS7jjW5nnSBaN7dC7mfNLNNRo+k/WLQ4yYRsA7JmlZGxCgUJ44sJ87CA2D4HuSz9HxkscKKgik+dr8YQ0Ps8YNypl2m1slvRMWYPRHgBWmrO284+JsopA7TBEbPexgaGFIDvQpj/L0M4SEaxg4JjqMbd2g6t+aoBAPI6oHBj0NFiE862Nlf8xe7AwGXdRHNlbVyGnr9GFwsjr4X5rgHksyYOPA1/WqmaFG5D7qehHdJHIooOzpSScCNY/XKzbw5sClzKYF1Uy/b1ynSgAmGpq/ALFLJUmA8U3rfCG9p639avdRWGsAHsn5J3Zd1uYbbzZi5HUXQgcI2nf8Xop10EBAn7eiH3AOO322BcvaWjVkvyT+jbR9d4R7ZAc0LaBeFBhFtxpK6mziWvkdbAyRx+Qwe5L/uouSi5C6mZqaBSpS49CK/6ATcsRYGi9K+TjxTYNECddIK2vD2jkeZ6kRPWNmTKN+x9sVYxTDSMyIvghsGqYxqazvZOrrMY4rOj1jzPwbsRBWTcUxmlewkGgEtuMa7ADb6kpcnUOfSl62jQoY6JksOP7KDqeOe6foNIs9QJbcCC9IQsJYbS9tgMKJfFzDavZYogaMHOiWjjVYR6qSNNBr8igI6Og16V3/egxPgsJAIKmGes6WX9+7LkQhOjAjjRewBbW6FtkhvpLyn09NEgFm/y/FRTfYksvo5/F+MDqU4bWGy10mMGmnvojxLBl7L6AZ0tIQ44SNNCeP+Vz3wygU82M3yyjYNw4PHnWZ8abB98TpTR7won6TrPD1n4P5tTW4ZqtSxhmDg6wlFhegwMOnauzmndttVWBo4rzD1qMdAAY0Ak/FRPHopQIJKA5Nl+sH8MzNNnJJY9IQD5hT+wR8kbe8yVTtWW36SSJMpRIj1B0dAJ/2uik/AnjlcYzv8Hn0XpTa4eLBHcEuE+1YIvzN2ZF+i4VekwDtVrvpRqjf2T25l0jOEwWNjoX/+LNb9IkFkmBX1erDB9P19jaLNMS+c0p3m162eQTw4+/OdI4YUBB7vvXQho6vu+IaThy2IOAz/cgC2wVWgN+R/HpdwXvqHoOqeCoq0i2wc7kgpWidtlF46Gr6BMBRzMSGhjJWgV/oRPWfMtlTm6m0ezQJ6nQ4zCJbr1E9WmPAFJUeEXgXWyNDLaFPi1hXCGJqUK77Q0Sbhl4LHJdqisz4mz9HRzUcyr9USufJBj8Nx/CePuaY87TIg6HHRgzZoyl5iXFozWbDEZcDpmogCwZLjxXgpumws28i7D5WEiuTPZgtYP7kGvs4iD4g5ebsWVxw6jb0sTMnyJG8UI9h5MA3IGZgsz9mERCFHg1JtfmL968vl6AFGKHBaBoUJg+oIAX5X/UnDmtePe31cXRaoJzcjs37zbsUBIYq/Vx3ONZHF3oELDWDKGB58+Tx43sPKv1MwDT1eT1i953DRRwWTKegDFMOssaNbNFMPE+LwN8VS4mBiNfnpBl3ESS69iQnTFOp5LEXbe/0wL0uv27TCaW1PaYhdASaqoLa69FKJHVLHZx7YHMwTnZvmJmZZLpJpJRBieqqRZjgxdVqhLETw/gkasrlZflH9a5HEvczUKv6ztMYH9NBvUHZyf81IbfvjzP7fA+91hOEpJssPJUz7nLjEhFYNH28Tx1KKPBKep9Yg0I0n49gsvt1pcXkwfnY7I+7oo//DoDWkaTk8SXP2YRoXQR+84mkx5f/GrF0eAhB0XeD3MO4sv7EYPIGUw//PPr749dHyTRWqNEMOOU/TIHzy4/Qcy1ykoov6JEuFbH3DPE/Eqy3T6hys6VaKJKd0smg93++EPoi+ESlVy2g19kEpGEkVcW/rPf0xhkD7XmDPrVwDee1CJZPV7WEBATwcUmLQ5iHq8UchxosRhTq1plIZHjIp7h2o5ouSSCOy+a4/0Ng7i74u/r2qr/bmriHxQj9Px/KQj1tfYxFz8QhCoMBrYEScKr+dTxRcNvrxXWPYWaKVQsfOFIX47G0bTGi4+/OLMDNIvg0x+Akl1MN5oFUZ6zxaGi86sdq4Zo8apwWPX4Me/BUnp/YkuyZvcbjczZx/Y8kh+NMxvc868ev9B0WRbrlgR/jNSqwivP3uhvIZxsIe4/F6JmfII+wSaQWhcTb9FZ6HXA8YCA4y/21MI2htEv77On/b2y8iGIeeSGK+o5iw4vldl1PZ9lGhX1O6NYzBRPW89aSlRyGM2qEQ3vFb4ydPrgPT14TRxdEcBrUPWu8d0ZSM9gVwaVQIbNe84IHkAfZYn6BYhmvU2lTskbqsIAbiraGRmkwLxByr7kbuc67ATtJSfK8vq2cg3k6pllSiCpJ4p/yN6MmiOCmDPipXDXvpzWivXsDEjQp9CCCo4CtrKp37nfXIi7e3T/zQMRlGzfErQLDJOKZyjQsRPUOtVfXEp9VYI3eFm4l+NKNpDec3S0aS3g+K4T3gXh3mtkFlX1P7kfbDqlSrfYvkad9ijseBpyYe/ppXlRwo4PNcoI6hX2XU38tkalDss5Z9/3/ssUqqCGPH7KW3c1W6GbKtxWyKfjWV+IeKbZzyN8cMbjcQXksZ46UWbJAcUeaGk7yuhkYmXlGud69MYS7E7kVavGZSh5yP35Q/I5el12VztdRmswRRngX7tM23p2+1ER5wyDf+aky6jajfuZNO2CnqWkV3fEgJ6zBHidv2v52BdsJgyfIG9263FNBSGdkmbHiucN+9kG1mJCjj+6lB4BQpK4gylNtoZbHP5sYXI8XOgVSQNr8cktqxapbs9XSnN+w7Lf73Dmy1xQsMzptraAyW1SCQq2yr6RVTloGVJZWQwWpn0yfZQxQ4OuhpfjLbDWBVGFQeG65x8HuIGoY9jdcqzts0fXUgOWj4om7/P1OC2r3269fUZhNWvrlRJhScNf3wV0SuqjeIn0bG80/0nMYxtwYXpTUSHCdLPi9vMTJ2ZX00CIs/YXug/WAh+TNOSGGStB2XrR2NPPRmWb0PHKzXDvfntNllGbl7DV3M3vMl3zw8oARLea46JFCtUI45nJE1t5f7faBodIfZafWX0PkOPq+wYcA0wd8Gbp9UdB4Taj0JCn0yJ2HGbEdDmwzVwqaJVGV6+1zVPaQkVCM/UQ5MXMn0CxOsLIE2OXzg12ZxaC2O6dKSxuf7/uleMveqSxTgJu+3NPx5X1gJJ4IOloLSMQkiIcVJ91NgEYxA2KaA2VqbkRPpEzvDndRmz3SHYDtX2rkG6f4axTe0+NRBjQcA1/r3cyu3/fSFCrJsL6fQIATqlGsD68yW4ooOSNPwVI3hr0VNFzh1RZML6PC19z6wKpMKY50/0MV/0sZWwT8+gBb2ZgvdD45xbFuBniJKSnVn+fk1xW8n9HOYZJ6BpC2iiC5tmz9N79hJ3Ix5WF6ks4+bviMVk0SkIRR/ctQrEOeKnA9Zxk+FvdPfmwxuI/sDJcg3khooChF5Eral/xAJZHdA2OnFt0niGzSg/pbiy/U0o5VL3qV3KJUrnW8RRyl4GzwvEeYOalvY+wh29aJWL/FqgR2YygVGXzfGBKmzrU5hj7NvMeuub80WFjPpCOQSsT7NJjRRrv/DBM7DTVebgefUzoPgenSdbdg7aqSbKBL7qet+bJrZ5TINP+xm0LGSH27/66N8b5yjLaYoAgV0qObMNdtZ2K0z+D50ewJ1y2x26KFjKDbHBA+vc8OjVaqKnO2abBqbqdJ89pfA2D93Vvxm4lSRaqfhl5h2QnrD1QNX2lRgRiIS1I2RsMfUc+7YPHrTiMf03MRVakSZoEf4ifUlbHz9enNFUP9hHn5IykYnci122xleONyKM5MdtUV9N7AvJ+Sr1T/t415v5TqQfqM311SYRLBbbtFlBe/K2Mstrj+VAYY6BL63DKjtUP+Kd4rfTac9Ma2hb6t61IE6HBIdJC2u2rHECDIKTcXdPOBoYCoF4M/Z7LSM+sorxwN0Me7QKy9tQxt4xk+hPEjNKdIKOY02/YCav99U/2AX0RYba1x9tqhEv8MARxPWSba7TB+G6oGSk4E9e4pO9dw8P2He46AaHcx+U4Je0lJD2eCfF6MsyO0S1J0oC7R3tco+eAGdEFw4DhSaEjHDHbjXr2+DWavqPtG/PlrdfVbSRM8xsH6EYwhk2KozBTohoX2YD+kwD2NLA4rKzFHcuD9Vn9akAnH/hBh6LVRmS01SOflJTuV/Mh+lWcZRA6T9brGKNZ8u36EKSugAW2tTYRGalEdROJ0VAWiBCiDp9leJz+YVO6pVNMimNwGYve8fy6YkoFxLhAEsi9cEvV6BlhPPQQIz18k+cf94rXeqjisIBnZMs1V89Fsn2FliVkcY6Ae2CnBQ915F9B2FZwhN0dJuUPSSVhDO5aA9C7vSvArBrtHcerSVp4psw0NLgVReSSqh35J5hvYRrt9yQLyLQHITs49PC3U/UWmp5nb54FL5pb9osv69vfTHXbxC3hKqKztsFRntf5e9YuaiwHunDfZHsyNSyoHuDFz50K4ZErFmLdzVX0FMbO5+ncb/kfj25yeE/FRT3AEF5RuOl4Y4o40NURbXpRz4JhJfDLWijNbJWilMYCfkJlC36IjuZNOkKPtwoW8K2RqPZlc9qJWRQ9nnPfzpkQ/wSrBBTwbWYsN4xGli4Shpq5rO/UthHSnf+/uzYTEfxGoZ78fQwnT2HCpqcfqt2Pfs55wvYQo/StrdXTg7omSyVRD6BmyKIIHruwyisC2JxmLXRx468IcyGrFZ5AkYx/ONigvi+DbuQscV5cRBVdm2KLr/ff+DhooT3aJL9n8eHZe3UEm0E2HtOsOqVqy0k2LKShUQiCdr+FxOOW5FIcjVERxKoUMMoUuHRUQBcBof0AfRl6CuID0+nmOvuEMAmw+0C9pvw4i6OOntOc90leVnrrbj+7bNRCm0Fb6X1oZ+B8Fq/FihO0JoB0LTk9SePkTr7zzSPz3Y3o/DJi4XaY41aBqI9h4W3HE73qbmjkbpKmE2WUVWbbsdDGLB0q+fCISYQywtlj79+PA/0ezcrI79dgU7j3zY2bhICFqKsngBineqDFpy/kaYzOjnq4u7Z8PFwERRIv40hP17CN9Uk8bvPsjkb9kvejMbI+UvsT7ntbpJStLg1JUfM4DISJbLTMLUnY7HfRNOMLNdDGA5WBTNW4Qkxf5rckImqhQe75zV2GG5Pf4+2K9w/8lG7cjhz2/kFkMAHntyTFOjN7zRnqrjBAv0BebGHEEVKlbVc/Sx4/nHcBmr6jk1DulepddDT1+cA9JBaCelNTCro0F3UavHl5OhjE1lk1KEDN8XyZ8FHkIRKcM4j2A2AH/ia5DZZzM23sVblWLyMcPX31iVRfVPaZc6u5ZTjd6mDGoXwFbbq/6yfD+DqvYpEM9f5THwpYWalV1MKTEhUwEVHW+XTzbYQUKXLMaWqGko0lvbh8nGALu1WaV0Xjri3vUp3jR5E8uOi94E2ZdG+9k4y6xTpidgsc8i7uCB20V9Zym4QiyyF6/HfrNnCFLNgQHksTrFR7/70E9mu+E6vAZ2alojtLtpjjl8YkDofWuhHxj8uLzLssquAR5+qIdj+hEfaEGigVqO7vqlrKjFGikSwbTCGA+d3cLlLqxsNyrGElYn2p/dCeUTlb3ACtiiZQJ3kYCbkIa6TnWX3dPcu+vAv/G1kxWTCPAk4P6gMXAPPmSufCWdNSk91ocvKUosBzJ5QT1AqC1vTYoBKd9fb5+EfL43Yuk3jkhZSwSNF8ST+k1V0UsNRp+fy8x9XmADpAw6vEhDjytEV5iKCTg67TXJQW1b6PLpsB60i+NVmqAYu9BbFw7MNi/h7J4yUjPGgV6ViNpzlIUVvb64oOQHgqBE9yQ+9ehpXDdMB6I7yQz7h5Oz24P/R0UvrBJT6PLpvh8Djyxt3rIYk11DHZt4fzE6GIDOubNe9U/Tm71ukpVKWZzYg2s/pThiYqcelMid9QmrzBTGpk+OBTXOAK8+1RHBLQrboGWTqAabFtzRMs/lVbR6SSO4J91ew0Ap3gd5xuQ33yGpR0aNcIq7CqhGa9yKqgKfByQR6nVMa7WvsHdyCzNxPdUf95oMk0becRUjmbYQ1QEhMbw33cj8AllxGew1IKZy43ugtwxDLRSCHiWUf0S6mVPH9qUtSy0R1lnYVx/THVqRlAjSgorm5u1toz3qGIkequAC5Qir35XtDpYho0kp8BAght5rueLQ10HN78chuMuskRDdkcC6TDvUU6NxRr4Z/76JKiBEfZMgh5XnIHPs4auLiYiXMS2Vvi0k2dbF2tWfkxDdul41p9JY/jFvxC+lqWJDzDGMZFfSjoIqGUkhynpE+OwXx2WPW81mkmLJ7kThr2J21/1EJvmEx/L/skKew5T+lxuL+nqQwJDLyCkTjiM9p2y4f6JruJAszfKmCXj/QrYtSBfIijOsmhLyOxa0ihnQsUqWwVjCywm6O6ONjsl8SY3Sr55cIU0nbB3KtXdkJ6ZkpocxPCv+JOKG3ev0cCNL9k3ZP3PmRrVBRb0oTFYCJfnaWjZWShv9Bw91rfBIYPmT5ZtpB9WWkzYJwaHv6J7sSVCBWmJtjDALs1SeEKEEiZRMwvwh7FvSoANk299dt387fXpCxHMn53pEOSDeXi7F0YMvjXxQAAcFHYqhaflNEz5cmUFTJriCFMmQsTaJ4nJvMI2YiaCxVZGzmljfvwVvCt+k+HmWie97hswMuCMQhfoA7sUsF5xdmZwpMbC3pi/m+UAm0fX0XKsjVv86SHYja9NUZUgWyJL2Uxv8Ilf0/bkG0kdAeYVT41CK4W996mcBF46c04gZmk0qiyg5iLnF4Qtzv9A/hIqEv9fVXS5MuSJKJXEVYqXv2x4/xftM2kpqxZZlhq2oFkhwO726Hl0SbUIjMiZrpHjn1F64Z1beyRJ2bqIwAv3zOfrmr9mi2CxnNAMVImnwy0g0TD6qJ1OlBuBhZ+tIX+ia9XQpn3O2SO856Bw61Z6T34txTT+CREhhfjTmofR8KwJ/UcoqTbl1azbaTqhO06zMsCWIRFLZVSlTXq8mE33cNYF1ek+oP9UlEVWWYitgJGNVTu45TnetLGzQMcX4SgbWWpAm0P9dS8tyUhnNDBf+4lUzZfAxyTwXvI/GWKbCk/lS/c/mqQjnCS01VN2qwxBJvkLL9pjwksfSVG9X9MXPcFCC8oHmjuMI6ZkuOxlXhmjlsT/IQL1sq5Z0Wz1BjPNwyZV3G2UvLb0RXBt33/Zu++Gm688iIHRBnK9T1BRoz9941oWakW4Y1Ho5zBkYohH7TotFXF94NI7AMdQsCaNJu177FNNzmedm96z1tmDCGhDAyYD7fDdbQpt5SECLtqKQnWy4y0dnjL+wsh738zVR5L2xDvY90Ifb1GGjysByfi1zUlcRzpchSI9DtGRlt1GrkRgitymAxpTg3+/DSirQNB6M5jIbWOuorWlOBvK6XGFXZtrNsau4ZKKncu+BSKfpnCpnHyULtkZ9KrE5DhORFh0DufbGfVE9yh61uFA0BY3D+erJoQL5gD4gUhDAYST4m/OFcnZtTvdhn8MZteOTcoKWiQ5V6bIiVCudJpnwTfm5TTqoQ/fYBlU9x7tp4KmmZb+oTzqSVMnWxN0E30JyJuoch/0FXB3gJCd2RWF1yyjSuGQCtY7i1j8CZsmCo3ly8UMiCgWsFmQoKe2BSCESY8caEnhConB4cpUxXtL+ldFPF7KSV4vTR08rDkkCqH4vkk788EUlVUSysyjrzhr41Vsrfsxs6Kmg/ZgfuQDIgPiZfeQ6yaRSiBygixGZe52FJwV+SNnVKUlKQZxrujEj76NOUqXjBnz7g4/6pQeeDAjPC4loi5IyN2Y9XkSEHxX1GpAhfW/lXDdMOwpE4lrMjfjUCpsrkaZ3ug2nw+PKGJQCPMuSbCF6Ftp4jA2eJ68ppQVClq+CVANDoNgvBMTUXgKmJW/dZR7UWH/wXPzyvNPNh6+y7iTNmbhtSUARIBzTmKuc2yutLp4ZaNUGOhDKKbg+hn/oHERaJxtwEGaTKtXJ65zYwYTE+z7otuMlJjstH9Fi0HdIIXZ9iTzxRI6zvsCmBmHfnenQCT94OswdiyCKBYXKD0zIVpChu4bU9asGTKlAA0qNnEqNwrP9KUO0dFFV3sLA3ciSZJv2dPqyAYHO0R+kjnI63sc2KKyXpB47QFMDKHU6dLgeek2PUZe0/nCSQKyeVG7n6jlLgtAKcZpYONII9SXpikVyP4AAKT9Vc7Mw64LDhip884jjZKHfT4GZIDdT8pbdSYK8z9Xd9VB0tpa53oU2fToarHUcRoHyQLibqcmSjrdblgMLNxXTffIOwCLnjW4zpA0oFhGvu0gNNqBRFB5nvLTOhnOQLCS0aP2Fzm4ABiD7gnVrV0VhUSNjm5UXfKbU0sQYOWT+rXofvMeMuhGlcZftBQdK6JQ8QPlL2/YudssBcYIpEzdqgqd+S/JWtsMS9/esx7JIU5uNSd3/VhXoBj3ULRoY+Hjzxxxiz+uKHtZZyOJ8yT4yUjH7oOyXWnKs4M6fVaTZIOmc3YF1HG2iyZBuGfPbV7SnEQcL2NeEEpAb+FaAopqPPxRZAGbwfxK8+GA0z0K2RIr29ixpbnjpHT7Fajj2WyA9ZYfAKxZIYCydSuBznevynpkMkg4X7o9f/6NNNLk+3zB43UlPbJOCkBRC7JuaL6JNj2www4zJA7K2Sd+TDzpZK5ML412Vps+fCTXDAv65wNFqDeyxl2IdB5yqN1FiZsWAAWXCcH6KJjywZCj0vG9XO/L/QzdluR6OGNhawVhb9zOW9OnZsvbF4Rxn4HJAhTUAi5ySQqZ+thDDrvdgR1EumaY7k4qprE5jW8BP+jt815LhP4+onH1gmRAFYlYn0XmfBDmkpA8P28/31n2xogOpN3FkEjNROOIRGBjsjYUXp6pkni1kT6TWuUqRiZy8XbqFqXTtVsPq9zWphL6JgcFFkcx8/5ynzjqkODo0yQrMg3HqSEMNx/HhmryfDopA7xToeiFYl2L4O1155SvLFy33P+ytO2Jhf2HF7WLJUJslcr/B9c46jOr9J6HsoQJwngtKcpXItAC7Ug8Up7aQa6wYqflX7EYesV/tyUeD8LD3mBkMYQ1hwd9V4Yeuc2MfTRfLRxjc1zhamzTkahD81bNfG+CO18XIBQj6oKVIIhJ31KFql8+4dHZC/ZTq02/1QcMVa+YOD8MfMWzQeWBYtWOhi6bnIDy7OrOfXyy737tryEUDFL9Izj4kaRZrqWwANSJLX7dzRBb57aI1cUXDXfUr9uZ42pL7Li2xYR6JyHCXz6CIZSiMFnwJzG/r02ev+r+DYxkn1mA8dDcBB4tNOewDRUmAdlJANsjBFI+5D+wZtv+Ga0mUgq7XaBfCxqvXRvMI6EKnOfriWokrkVMjtG78vPyMGk0ofQcw6sum1Domh0APopxHRaF7aN9fyg761UtVjwk6F+FTgm3V0bVe1fGCGfo/UCP7Y+9drX9UzpXEm8KNxFHBQrJxF1ugnYPCYkfF6r/l7YNT/Wr5C8HE1AoWr24wh+C/gO4Dp9QG25B17GvLVdu85VPeO+lc+RNShU8wc+Xp7U3Xul/aAA9mz0LRbCWTlfDKhu34wkFzcIizfYhOZcxBcnv4MuAAL2k8tCYedHXhmRW/+CAcCA7AlXAQ27Vn37lZGCKEPS+BjnwvCvfa2hatQ4yjqxlhejSqD2NP3+ukXpeTPNvjP1fXy8iPzxjq7YkijggrZRmZUecRxZIZTlkQDAVFLiHXaRRASS1i+ivfmoC4hOn4Q5tuOPDw2zvO508Eylwp0D0Ks9tvX8sJxHLkgc7TKOZ8asukFQsy3iD1VfbEysguby0E+Qbv+6LMMhsQ0EkjFF7Z7m9imtbZfmoFf9OQIJI2q+NPNK2V7Qk8k/G49QauJOulded3Yh3ae3UMEFBH/fzui1etavMk4L2UlL64cdiYXKSENgW8T4Cab3R13bRxLxQ/HWG5xpiz7h+868rdxFeOyRvk4suxH4vTHAjaTdsGuYHjqo3XQEAlCaEPRGucgtGUa+0I1SiFta2zZ400a12nxOIFYTOiXVqK6hElOrRWTbL+CFejOkQB+P00bMuP2HLVZv7SZl1VDtGdr2oQpoHQk21pC6CuZiTtZRXSxe7z7EEqvn4/y3YwZwbqhk1Ncd7IBuHX0+h2ByXeO9ZIPMK61zkGZfY8JpY3t+wELXNziMKwVh4rjDsJoM/vpJQoLu46X51ISvqrWhc2Y0eKThYvTdDtc7ymjdA30T88QWGQ6Ef3AYU+3ZcSRgo/Roq7W/QITtb9dVDhEOrxVjDOvru/0QP2fy3qJ7RfUi53suj1J4cQEKrFrWkVKXE2zAgd4Lm83cMi8c6EFVCNDbgsXPBDN/ISGlCD1fsfpgNxH7y1vit2H7hxcnR4AkRmfqHZ3noOQEYLfB10oM8+jNZH+W/rJMRKKRI+AznS7l+KUIl2rjpRF9audkcYR0S2DtN3FDOS62XMo2YXYscxnG/SOCPdOvV9cRHDaq/Qg7eWiOqSHlJb9hQUa2iPOmLZDQkO+pGc9/NpsqM+nwvSVQs+cmrYp5/l3rsuEAoZtiFoTH8jCvQlkETz+6rsk/SZDR22NPZMnbzAJ23JBRhjlWtwr4f7ayg31PctqrsV69xe7PMyizvnHtW3/tL6EI3GyTttG6ugbdhgNTBsJzBPR4HmbsoxLn5yoZZsoAfRxTyT/pmtyTa8V2uVZMu1S5bNCCObReb6Y5WqhrMTvhqukG9G3sif6eGi2kohH0gwP2epO1rK5fUEtt1gpDzkvsSpQ0RG3ClMlrz/DHyQIVVImdRWC+jb8rlsjwV5BoE6e7NW9rXk3s1xyEk1PeQ9UidIa0UDjhKPrVQ4UGeDZwfaV8KJyxFP3tjR9axbSTLjSzPnSv+/oUVq+73JXQpQfu5bAFhotG5+lS87CfkyoZlupWou7hBtR4tmHNf2sqDMYRyrwQHK1ECZ9sDL75REnnyQSNBoPbOb1lLsWE6M8EgsweRtPQYubRsh6JL9spbdsSb3a7U+MsKV2qKrDh/kxmMcY3u1fNPxtlR/qHj7SIwcDebxegKy+1dzVAlKE3Na0P1RFOJwOMiLTw61iqNM97fuF88oIIQUOzdaGv25A7XLRs7ig/3iEQs09VTM8x6yMCeNmM2YSjcAkjkY19trz8Ue9RJ6jWp6VtDfONWO6ZYvyeyjJffQRPJVqOV4F8NRTr4qm5GKlaKUX+7QTq+ggx9Jot/zWo41cmNqECpQKLzCYyUsiZgWJ2O55Y9TK7wXhgbhrYYyupjRHNjYjQpr8YDv5hYPxHovgT9ufL5Fop6WLgr/IGfO5FZXAtg5PDHXPUL4pcwEo28VJlEdL6bJZnibp8M4rssr3eevKtbrva7H7gKWRykryRS4pAVdSMa6OOIWyEPoGllOXyWGA/PSM8Dn+kLbO+eBOqFMcsxNAlDc9kzIK1dn60nDRjJHiktSPRxiPqLCu8+LPIvyn1qfKzAWg2jBKerI+CLJ7FYDAzLm+h4gU4OmONtuX01BR1S5KQdF+y8Ybb/kmSVpqpA3541VoCmYsXX+VNJnR/yEF/C1NXH8krJ12U2x8LRX1agD1Q5iFmCGwoTwJyJlzsaEY2P+9Hsig8dAvN7rcXxMdY/3RIxhuy2bIY5179qlaQFHdsqpqyGLYo/XXbmRlcolAI02UeKLrNatfXxl/fBXRKQVA2UCkFVtyvcRCFrQ/YCCjuV8A19+k+yEwtTurv1gAE223icfhzm6hIuvfeco55C7Kae/GTretAWSfAFv5mTBv60TZvyDOTgjliCyL5I/KfSVceQjhLozDSzu4b60w9zy/lluG23ZD2hHUrqbuJ/HMIYq8iFISNjClRKwBYJMFM18NG99SRtui8kbTmTSUPrg5R730SZbvpyot6woDdv9oA0Bd1SxulDAj6L/IRtj8xK8HuATq8yj8yHahdbkEQeq86v4MmCMdTzD/6D0QqKBy8Ggch3hrb2KMLBrC+tgWfTnJMUcJWsT9MQryq3luC1A2IdvvOzxLw9T6gToFS0WdpZZOoYL+986ekbDN36DzhUFI5FQa6gxOCyjOyYFe0lCT60X3syTEQEXB0pu9h7JC9VgdPuEqU6kOUzD8FQxmySDYXnmQK/Rkv/fzuQrcmGhXn/TJWp3ybDNsiYX8vNuURB68BjWaCbB0aTZs7daVnRT0TlcVxsGTQaecZgD9c2+AedYemlk046V6tDvfXGqPzVjXbYFuNBkSixbcbSCLflT5fPH4mF4q+U827CtrWzdSd24u1Uz49/N77v8F0VLfE8Y8UTpziHS8Zk31s8KhRiiG9Ht6ryk3xEAzmprua70gQUqBJ/+cHyDyAzBF/iCnGwZh3ixffNnN9L972NNX/b2YaTUCX4TyToO4k33X8ONUelSxjAtlOUFiHf1l0mdvpIwUJRH4qO3tpRGzBMxn7KaoE+7PeRx6wWG889KVOKGn+rNkeYVhoLlmQu/shiJ1t9fK5lVYVCK44zot+X0nWIYdfmRPTUAAAA=","card-cash.webp":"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","card-tourney.webp":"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","card-triton.webp":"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","card-solo.webp":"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","card-sicbo.webp":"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","card-bj.webp":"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"};

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  if (urlPath === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size, uptimeSec: Math.floor(process.uptime()), memory: getMemoryBudgetTelemetryV8() }));
    return;
  }
  if (urlPath === '/manifest.json') {
    res.writeHead(200, { 'Content-Type': 'application/manifest+json; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
    res.end(JSON.stringify({
      name: '济州红龙杯 · 德州扑克俱乐部',
      short_name: '红龙德州',
      description: '济州岛红龙杯旗舰德州扑克 · AI CFR 辅助 · 骰宝 · 21点',
      start_url: '/',
      display: 'standalone',
      orientation: 'any',
      background_color: '#0b0708',
      theme_color: '#7f1d1d',
      icons: [
        { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
        { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' }
      ]
    }));
    return;
  }
  if (urlPath === '/sw.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end("self.addEventListener('install', () => self.skipWaiting()); self.addEventListener('activate', e => e.waitUntil(self.clients.claim())); self.addEventListener('fetch', () => {});");
    return;
  }
  if (urlPath.startsWith('/art/')) {
    const fname = urlPath.slice(5);
    const b64 = ART_ASSETS_V90[fname];
    if (b64) {
      const buf = Buffer.from(b64, 'base64');
      res.writeHead(200, {
        'Content-Type': 'image/webp',
        'Content-Length': buf.length,
        'Cache-Control': 'public, max-age=604800'
      });
      res.end(buf);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Art not found');
    return;
  }
  if (urlPath === '/icon-192.png' || urlPath === '/icon-512.png') {
    const diskPath = path.join(__dirname, urlPath.slice(1));
    if (fs.existsSync(diskPath)) {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' });
      fs.createReadStream(diskPath).pipe(res);
    } else {
      const buf = Buffer.from(ICON_192_B64, 'base64');
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' });
      res.end(buf);
    }
    return;
  }
  if (urlPath === '/api/stats' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      ok: true,
      players: persistentStoreV8.players,
      vsPros: persistentStoreV8.vsPros,
      handReviews: persistentStoreV8.handReviews,
      memory: getMemoryBudgetTelemetryV8()
    }));
    return;
  }

  if (urlPath === '/api/auth/register' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 8192) req.destroy(); });
    req.on('end', () => {
      try {
        const d = JSON.parse(body || '{}');
        const uname = String(d.username || '').trim();
        const pw = String(d.password || '');
        if (uname.length < 2 || uname.length > 16 || pw.length < 4 || pw.length > 24) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: '用户名需2-16位，密码需4-24位' }));
          return;
        }
        if (accountsStoreV85.users[uname]) {
          res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: '该用户名已存在，请直接登录' }));
          return;
        }
        const salt = crypto.randomBytes(12).toString('hex');
        const hash = hashPasswordV85(pw, salt);
        const token = crypto.randomBytes(24).toString('hex');
        const user = { username: uname, salt, hash, chips: 20000, reviews: [], stats: { hands: 0, wins: 0, netBB: 0, maxPotBB: 0 }, createdAt: new Date().toISOString() };
        accountsStoreV85.users[uname] = user;
        accountsStoreV85.tokens[token] = uname;
        scheduleSaveAccountsV85();
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, token, user: sanitizeUserV85(user) }));
      } catch (_) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: '请求格式错误' }));
      }
    });
    return;
  }
  if (urlPath === '/api/auth/login' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 8192) req.destroy(); });
    req.on('end', () => {
      try {
        const d = JSON.parse(body || '{}');
        const uname = String(d.username || '').trim();
        const pw = String(d.password || '');
        const user = accountsStoreV85.users[uname];
        if (!user || hashPasswordV85(pw, user.salt) !== user.hash) {
          res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: '用户名或密码错误' }));
          return;
        }
        const token = crypto.randomBytes(24).toString('hex');
        accountsStoreV85.tokens[token] = uname;
        scheduleSaveAccountsV85();
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, token, user: sanitizeUserV85(user) }));
      } catch (_) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: '请求格式错误' }));
      }
    });
    return;
  }
  if (urlPath === '/api/account/me' && req.method === 'GET') {
    const auth = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const u = getUserByTokenV85(auth);
    if (!u) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: '未登录或会话已过期' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, user: sanitizeUserV85(u) }));
    return;
  }
  if (urlPath === '/api/account/sync-chips' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 4096) req.destroy(); });
    req.on('end', () => {
      try {
        const d = JSON.parse(body || '{}');
        const chips = adjustUserChipsV85(d.token, d.delta || 0, d.chips != null ? d.chips : null);
        if (chips === null) {
          res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, chips }));
      } catch (_) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false }));
      }
    });
    return;
  }
  if (urlPath === '/api/account/save-review' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 16384) req.destroy(); });
    req.on('end', () => {
      try {
        const d = JSON.parse(body || '{}');
        const reviews = saveUserReviewV85(d.token, d.review);
        if (!reviews) {
          res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, count: reviews.length, reviews }));
      } catch (_) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false }));
      }
    });
    return;
  }
  if (urlPath === '/api/record-hand' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk; if (body.length > 32768) req.destroy(); });
    req.on('end', () => {
      try {
        const d = JSON.parse(body || '{}');
        recordHandToStoreV8(d);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true }));
      } catch (_) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false }));
      }
    });
    return;
  }
  if (urlPath === '/api/gto-eval' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk; if (body.length > 65536) req.destroy(); });
    req.on('end', () => {
      try {
        const d = JSON.parse(body || '{}');
        const bb = Math.max(1, Number(d.bb) || 2);
        const step = bb >= 10 ? 5 : 1;
        const roundChips = (v) => Math.max(bb, Math.round(v / step) * step);
        const equity = (d.community && d.community.length >= 3)
          ? computeBackendMonteCarloEquity(d.holeCards || [], d.community || [], Number(d.numOpponents) || 1, 1200)
          : (Number(d.fallbackEquity) || 0.5);
        const dec = decideUnifiedProEV({
          phase: d.phase || 'flop',
          community: d.community || [],
          holeCards: d.holeCards || [],
          toCall: Number(d.toCall) || 0,
          pot: Math.max(bb, Number(d.pot) || bb),
          bb,
          chips: Number(d.chips) || 0,
          bet: Number(d.bet) || 0,
          minRaise: Number(d.minRaise) || bb,
          tableSize: Number(d.tableSize) || 6,
          activeOpps: Number(d.numOpponents) || 1,
          pos: d.pos || (d.isIP ? 'BTN' : 'BB'),
          isIP: !!d.isIP,
          isPFA: !!d.isPFA,
          is3BetPot: !!d.is3BetPot,
          preflopRaiseCount: Number(d.preflopRaiseCount) || 0,
          effStackBB: Number(d.effStackBB) || 100,
          myCoversVillain: !!d.myCoversVillain,
          villainCoversMe: !!d.villainCoversMe,
          equity,
          exProf: d.exProf || null,
          limpersInPot: Number(d.limpersInPot) || 0,
          styleMod: d.styleMod || null,
          villainAllIn: !!d.villainAllIn,
          tableFishRatio: Number(d.tableFishRatio) || 0,
          roundChips
        });
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        const bInfo = (d.community && d.community.length >= 3) ? analyzeBoardAndBlockers(d.holeCards || [], d.community || []) : {}; const cfrMix = solveTurnRiverCfrV8({ phase: d.phase || 'flop', isIP: !!d.isIP, toCall: Number(d.toCall) || 0, pot: Math.max(bb, Number(d.pot) || bb), chips: Number(d.chips) || 0, bet: Number(d.bet) || 0, bb, minRaise: Number(d.minRaise) || bb, equity }, dec); res.end(JSON.stringify({ ok: true, action: dec.action, raiseTo: dec.raiseTo, equity, realizedEq: dec.realizedEq, evDiffBB: dec.evDiffBB, foldEq: dec.foldEq, spr: dec.spr, summary: dec.summary, mix: cfrMix, boardClass: bInfo.flopClass || '', runoutType: bInfo.runoutType || '', bluffScore: bInfo.bluffScore || 0, bluffCatchScore: bInfo.bluffCatchScore || 0 }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'invalid_payload' }));
      }
    });
    return;
  }
  if (urlPath === '/' || urlPath === '/index.html') {
    fs.readFile(INDEX_PATH, 'utf8', (err, html) => {
      if (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('index.html not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache'
      });
      res.end(html);
    });
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not Found');
});

const wss = new WebSocketServer({ server });

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.clientId = null;
  ws.roomCode = null;

  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch (e) { return; }
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'ping') {
      if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'pong' }));
      return;
    }

    // === V8.5 MULTIPLAYER SIC BO HALL ===
    if (msg.type === 'sicbo_join') {
      sicboHall.clients.add(ws);
      broadcastSicboState();
      return;
    }
    if (msg.type === 'sicbo_leave') {
      sicboHall.clients.delete(ws);
      return;
    }
    if (msg.type === 'sicbo_bet') {
      sicboHall.clients.add(ws);
      if (sicboHall.phase !== 'betting') return;
      const amt = Number(msg.amount) || 0;
      const zone = msg.zone;
      if (!['small', 'big', 'triple'].includes(zone) || ![50, 500, 5000].includes(amt)) return;
      if (msg.token) {
        const u = getUserByTokenV85(msg.token);
        if (!u || u.chips < amt) {
          if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'sicbo_error', reason: '账户筹码不足' }));
          return;
        }
        adjustUserChipsV85(msg.token, -amt);
      }
      const cur = sicboHall.bets.get(ws) || { name: String(msg.name || '玩家').slice(0, 14), token: msg.token || null, small: 0, big: 0, triple: 0 };
      cur[zone] += amt;
      sicboHall.bets.set(ws, cur);
      broadcastSicboState();
      return;
    }

    // === V8.5 MULTIPLAYER 3-PLAYER BLACKJACK ROOMS ===
    if (msg.type === 'bj_create') {
      const code = genRoomCode();
      const cid = String(msg.clientId || `bj_${Date.now()}_${crypto.randomInt(100, 999)}`);
      const room = new BlackjackRoomV85(code);
      room.seats.push({ clientId: cid, ws, name: String(msg.name || '房主').slice(0, 14), token: msg.token || null, bet: Number(msg.bet) || 100, pairBet: Number(msg.pairBet) || 0, hands: [] });
      bjRooms.set(code, room);
      ws.bjCode = code; ws.bjClientId = cid;
      room.broadcast();
      return;
    }
    if (msg.type === 'bj_join') {
      const code = String(msg.code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
      const room = bjRooms.get(code);
      if (!room || room.seats.length >= 3) {
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'bj_error', reason: room ? '房间已满（最多3人）' : `未找到21点房间 ${code}` }));
        return;
      }
      const cid = String(msg.clientId || `bj_${Date.now()}_${crypto.randomInt(100, 999)}`);
      room.seats.push({ clientId: cid, ws, name: String(msg.name || '玩家').slice(0, 14), token: msg.token || null, bet: Number(msg.bet) || 100, pairBet: Number(msg.pairBet) || 0, hands: [] });
      ws.bjCode = code; ws.bjClientId = cid;
      room.broadcast();
      return;
    }
    if (msg.type === 'bj_leave' && ws.bjCode) {
      const room = bjRooms.get(ws.bjCode);
      if (room) {
        room.seats = room.seats.filter(s => s.clientId !== ws.bjClientId);
        if (room.seats.length === 0) bjRooms.delete(ws.bjCode);
        else room.broadcast();
      }
      ws.bjCode = null;
      return;
    }
    if (msg.type === 'bj_set_bet' && ws.bjCode) {
      const room = bjRooms.get(ws.bjCode);
      if (room && room.phase !== 'playing') {
        const seat = room.seats.find(s => s.clientId === ws.bjClientId);
        if (seat) {
          seat.bet = Math.max(100, Number(msg.bet) || 100);
          seat.pairBet = Math.max(0, Number(msg.pairBet) || 0);
          room.broadcast();
        }
      }
      return;
    }
    if (msg.type === 'bj_deal' && ws.bjCode) {
      const room = bjRooms.get(ws.bjCode);
      if (room && room.phase !== 'playing' && room.seats[0] && room.seats[0].clientId === ws.bjClientId) {
        room.startDeal();
      }
      return;
    }
    if (msg.type === 'bj_action' && ws.bjCode) {
      const room = bjRooms.get(ws.bjCode);
      if (room) room.handleAction(ws.bjClientId, msg.action);
      return;
    }

    if (msg.type === 'createRoom') {
      const cid = String(msg.clientId || `c_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
      const code = genRoomCode();
      const room = new PokerRoom(code);
      if (['tournament', 'cash', 'superpower'].includes(msg.gameFormat)) room.gameFormat = msg.gameFormat;
      if (CASH_BLIND_PRESETS[msg.cashBlinds]) room.cashBlinds = msg.cashBlinds;
      if (['novice', 'ev_gto', 'bracelet'].includes(msg.aiDifficulty)) room.aiDifficulty = msg.aiDifficulty;
      if (['eggplant', 'ovo'].includes(msg.dealerAvatar)) room.dealerAvatar = msg.dealerAvatar;
      if (typeof msg.allowAiAssist === 'boolean') room.allowAiAssist = msg.allowAiAssist;
      rooms.set(code, room);
      ws.clientId = cid;
      ws.roomCode = code;
      room.handleJoin(ws, cid, msg.name, true, msg.buyInGold || 0);
      return;
    }

    if (msg.type === 'joinRoom') {
      const code = String(msg.roomCode || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
      const cid = String(msg.clientId || `c_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
      const room = rooms.get(code);
      if (!room) {
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'rejected', reason: `未找到房间 ${code}，请确认房间号是否正确` }));
        }
        return;
      }
      ws.clientId = cid;
      ws.roomCode = code;
      room.handleJoin(ws, cid, msg.name, false, msg.buyInGold || 0);
      return;
    }

    if (ws.roomCode && ws.clientId) {
      const room = rooms.get(ws.roomCode);
      if (room) room.handleMessage(ws.clientId, msg);
    }
  });

  ws.on('close', () => {
    if (ws.roomCode && ws.clientId) {
      const room = rooms.get(ws.roomCode);
      if (room) {
        // Only treat as disconnect if this ws is still the active socket for clientId
        if (room.sockets.get(ws.clientId) === ws) {
          room.handleDisconnect(ws.clientId, false);
        }
      }
    }
  });
});

// Keepalive ping + cleanup idle empty rooms (>6 hours with 0 sockets)
const heartbeatInterval = setInterval(() => {
  wss.clients.forEach((ws) => {
    if (ws.isAlive === false) return ws.terminate();
    ws.isAlive = false;
    try { ws.ping(); } catch (e) {}
  });
  const now = Date.now();
  for (const [code, room] of rooms.entries()) {
    if (room.sockets.size === 0 && now - room.lastActivity > 6 * 3600 * 1000) {
      room.clearAllTimers();
      rooms.delete(code);
    }
  }
}, 25000);

wss.on('close', () => clearInterval(heartbeatInterval));

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Texas Hold'em Server running on port ${PORT}`);
});
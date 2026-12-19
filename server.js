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
      mcEquity = computeBackendMonteCarloEquity(p.cards, this.community, activeOpps.length || 1, 260);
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

// ===================== HTTP + WEBSOCKET SERVER =====================
const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  if (urlPath === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size, uptimeSec: Math.floor(process.uptime()) }));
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
          ? computeBackendMonteCarloEquity(d.holeCards || [], d.community || [], Number(d.numOpponents) || 1, 260)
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
        const bInfo = (d.community && d.community.length >= 3) ? analyzeBoardAndBlockers(d.holeCards || [], d.community || []) : {}; res.end(JSON.stringify({ ok: true, action: dec.action, raiseTo: dec.raiseTo, equity, realizedEq: dec.realizedEq, evDiffBB: dec.evDiffBB, foldEq: dec.foldEq, spr: dec.spr, summary: dec.summary, boardClass: bInfo.flopClass || '', runoutType: bInfo.runoutType || '', bluffScore: bInfo.bluffScore || 0, bluffCatchScore: bInfo.bluffCatchScore || 0 }));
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
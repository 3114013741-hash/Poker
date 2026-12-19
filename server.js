'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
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

function fmtNum(n) { return Number(n).toLocaleString('en-US'); }
function fmtCardText(c) { if (!c) return '🂠'; if (c.isBrunoWild) return '★布鲁诺万能'; return `${RANK_LABELS[c.rank]}${c.suit}`; }

function createEmptyStats() {
  return { hands: 0, vpip: 0, pfr: 0, wins: 0, showdowns: 0, sdWins: 0 };
}

function createDeck() {
  const deck = [];
  for (const suit of SUITS) {
    for (let rank = 2; rank <= 14; rank++) {
      deck.push({ rank, suit, id: `${rank}${suit}` });
    }
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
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
      if (!opp || !opp.stats) return { bluffShift: 0, valShift: 0, callShift: 0, tag: '样本不足' };
      const st = opp.stats;
      const pf = st.postFacedBet || 0;
      if (pf < 6) return { bluffShift: 0, valShift: 0, callShift: 0, tag: '观察中' };
      const postFold = (st.postFoldedToBet || 0) / pf;
      const vpip = (st.vpip || 0) / Math.max(1, st.hands || 1);
      const postAgg = (st.postBets || 0) / Math.max(1, (st.postBets || 0) + (st.postCalls || 0));
      if (postFold > 0.52) {
        return { bluffShift: +0.18, valShift: +0.02, callShift: +0.07, tag: '高弃牌率(多诈唬/少抓鸡)' };
      }
      if (postFold < 0.32) {
        return { bluffShift: -0.22, valShift: -0.07, callShift: +0.04, tag: '跟注站(停诈唬/薄价值)' };
      }
      if (postAgg > 0.58 && vpip > 0.30) {
        return { bluffShift: -0.06, valShift: -0.04, callShift: -0.07, tag: '激进松凶(放宽抓鸡)' };
      }
      return { bluffShift: 0, valShift: 0, callShift: 0, tag: '均衡型' };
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
      const used = new Set(this.lobbyPlayers.map(p => p.name));
      const botName = AI_NAMES.find(n => !used.has(n)) || `AI 选手${this.lobbyPlayers.length}`;
      this.lobbyPlayers.push({
        clientId: `bot_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: botName,
        isHost: false,
        isAI: true,
        disconnected: false
      });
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
      if (this.phase !== 'preflop') { if (toCall > 0) p.stats.postFacedBet = (p.stats.postFacedBet || 0) + 1; p.stats.postBets = (p.stats.postBets || 0) + 1; }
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
    const diff = p.aiAssistantActive ? 'bracelet' : (this.aiDifficulty || 'bracelet');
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

    // 1. 新手模式 (novice): 松弱跟注站，很少加注/诈唬，常无视赔率跟注
    if (diff === 'novice') {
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

    // 2. 掌握 EV/GTO 入门者 (ev_gto): 标准底池赔率 + 稳健持续下注 + 合理3-bet
    if (diff === 'ev_gto') {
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

    if (stackBBs <= 10) {
      const pushThresh = villainCoversMe ? 0.58 : 0.52;
      if (roll > pushThresh || (toCall === 0 && roll > 0.45)) {
        this.performAction(idx, roll > pushThresh + 0.05 ? 'allin' : (toCall === 0 ? 'check' : 'call'));
      } else {
        this.performAction(idx, 'fold');
      }
      return;
    }

    if (this.phase !== 'preflop' && this.community.length >= 3) {
      const primaryOpp = activeOpps.find(pl => pl.id === this._lastRaiserIdx) || activeOpps[0] || null;
      const exProf = getDynamicExploitProfile(primaryOpp);
      const adjEq = Math.max(0.05, Math.min(0.98, mcEquity - exProf.valShift));
      const dec = pickGtoPostflopTreeDecision({
        phase: this.phase,
        community: this.community,
        holeCards: p.cards,
        toCall,
        pot,
        bb: this.bb,
        chips: p.chips,
        bet: p.bet,
        minRaise: this.minRaise,
        is3BetPot: (this.preflopRaiseCount || 0) >= 2,
        isPFA: this.preflopAggressorIdx === idx,
        isIP,
        isEarlyPos,
        effStackBB,
        myCoversVillain,
        villainCoversMe,
        equity: adjEq,
        roundChips
      });
      if (dec.action === 'raise' && dec.raiseTo > 0) {
        this.performAction(idx, dec.raiseTo >= p.bet + p.chips ? 'allin' : 'raise', dec.raiseTo);
      } else {
        this.performAction(idx, dec.action);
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
        const dec = pickGtoPostflopTreeDecision({
          phase: d.phase || 'flop',
          community: d.community || [],
          holeCards: d.holeCards || [],
          toCall: Number(d.toCall) || 0,
          pot: Math.max(bb, Number(d.pot) || bb),
          bb,
          chips: Number(d.chips) || 0,
          bet: Number(d.bet) || 0,
          minRaise: Number(d.minRaise) || bb,
          is3BetPot: !!d.is3BetPot,
          isPFA: !!d.isPFA,
          isIP: !!d.isIP,
          isEarlyPos: !!d.isEarlyPos,
          effStackBB: Number(d.effStackBB) || 100,
          myCoversVillain: !!d.myCoversVillain,
          villainCoversMe: !!d.villainCoversMe,
          equity,
          roundChips
        });
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, action: dec.action, raiseTo: dec.raiseTo, equity, boardClass: dec.info.flopClass, runoutType: dec.info.runoutType, bluffScore: dec.info.bluffScore, bluffCatchScore: dec.info.bluffCatchScore }));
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
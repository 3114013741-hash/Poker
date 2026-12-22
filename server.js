'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { WebSocketServer } = require('ws');
const holdemAI = require('./src/ai');

const OWNER_HOST_KEY = (process.env.OWNER_HOST_KEY || 'POKER-VIP-2026').trim();
const HOST_URL_SECRET = (process.env.HOST_URL_SECRET || OWNER_HOST_KEY || 'POKER-VIP-2026').trim();
const OWNER_RESET_CODE = (process.env.OWNER_RESET_CODE || '').trim();
const OWNER_LOCK_DIR = process.env.DATA_DIR || (fs.existsSync('/data') ? '/data' : path.join(__dirname, 'data'));
const OWNER_DEVICE_LOCK_FILE = path.join(OWNER_LOCK_DIR, 'owner_device_lock_v13.json');

// V20.0 Owner-Only 50-Hand AI Texas Hold'em Review Archive (Pure strategy review, zero balance/account data)

// ===== V28.0 CHALLENGE TOP-10 LEADERBOARD (21点 & 猜大小 10手挑战赛) =====
const CHALLENGE_LB_FILE = path.join(OWNER_LOCK_DIR, 'challenge_leaderboard_v28.json');
function loadChallengeLB() {
  try {
    if (fs.existsSync(CHALLENGE_LB_FILE)) {
      const p = JSON.parse(fs.readFileSync(CHALLENGE_LB_FILE, 'utf8'));
      return {
        bj: Array.isArray(p.bj) ? p.bj.slice(0, 10) : [],
        sicbo: Array.isArray(p.sicbo) ? p.sicbo.slice(0, 10) : [],
        tower: Array.isArray(p.tower) ? p.tower.slice(0, 10) : []
      };
    }
  } catch (_) {}
  return { bj: [], sicbo: [], tower: [] };
}
let challengeLB = loadChallengeLB();
function saveChallengeLB() {
  try {
    if (!fs.existsSync(OWNER_LOCK_DIR)) fs.mkdirSync(OWNER_LOCK_DIR, { recursive: true });
    fs.writeFileSync(CHALLENGE_LB_FILE, JSON.stringify(challengeLB, null, 2));
  } catch (_) {}
}
function submitChallengeScore(game, name, score, hands) {
  const key = game === 'sicbo' ? 'sicbo' : (game === 'tower' ? 'tower' : 'bj');
  if (!Array.isArray(challengeLB[key])) challengeLB[key] = [];
  const cleanName = String(name || '江湖客').trim().slice(0, 14) || '江湖客';
  const cleanScore = Math.max(0, Math.min(99999999, Math.floor(Number(score) || 0)));
  const cleanHands = key === 'tower'
    ? Math.max(5, Math.min(9999, Math.floor(Number(hands) || 50)))
    : Math.max(1, Math.min(10, Math.floor(Number(hands) || 10)));
  const entry = { id: crypto.randomBytes(4).toString('hex'), name: cleanName, score: cleanScore, hands: cleanHands, ts: Date.now() };
  challengeLB[key].push(entry);
  if (key === 'tower') {
    challengeLB[key].sort((a, b) => a.hands - b.hands || b.score - a.score || a.ts - b.ts);
  } else {
    challengeLB[key].sort((a, b) => b.score - a.score || a.ts - b.ts);
  }
  challengeLB[key] = challengeLB[key].slice(0, 10);
  saveChallengeLB();
  const rank = challengeLB[key].findIndex(x => x.id === entry.id) + 1;
  return { top10: challengeLB[key], rank: rank > 0 ? rank : null };
}

const OWNER_REVIEWS_FILE = path.join(OWNER_LOCK_DIR, 'owner_ai_reviews_v18.json');
const OWNER_REVIEW_MAX_HANDS = 100;
const OWNER_REVIEW_MAX_SESSIONS = 20;
const OWNER_REVIEW_MAX_STARRED = 100;

function loadOwnerReviewsV18() {
  try {
    if (fs.existsSync(OWNER_REVIEWS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(OWNER_REVIEWS_FILE, 'utf8'));
      return {
        hands: Array.isArray(parsed.hands) ? parsed.hands.slice(0, OWNER_REVIEW_MAX_HANDS) : [],
        sessions: Array.isArray(parsed.sessions) ? parsed.sessions.slice(0, OWNER_REVIEW_MAX_SESSIONS) : [],
        starred: Array.isArray(parsed.starred) ? parsed.starred.slice(0, OWNER_REVIEW_MAX_STARRED) : []
      };
    }
  } catch (_) {}
  return { hands: [], sessions: [], starred: [] };
}

function saveOwnerReviewsV18(store) {
  try {
    if (!fs.existsSync(OWNER_LOCK_DIR)) fs.mkdirSync(OWNER_LOCK_DIR, { recursive: true });
    const clean = {
      updatedAt: new Date().toISOString(),
      hands: Array.isArray(store.hands) ? store.hands.slice(0, OWNER_REVIEW_MAX_HANDS) : [],
      sessions: Array.isArray(store.sessions) ? store.sessions.slice(0, OWNER_REVIEW_MAX_SESSIONS) : [],
      starred: Array.isArray(store.starred) ? store.starred.slice(0, OWNER_REVIEW_MAX_STARRED) : []
    };
    const tmp = OWNER_REVIEWS_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(clean), 'utf8');
    fs.renameSync(tmp, OWNER_REVIEWS_FILE);
  } catch (e) {
    console.warn('[V18] Failed to save owner reviews:', e.message);
  }
}

const OWNER_AUDIT_LOG_FILE = path.join(OWNER_LOCK_DIR, 'owner_audit_log_v13.json');
const OWNER_MASTER_SWITCH_FILE = path.join(OWNER_LOCK_DIR, 'owner_master_switch_v14.json');
function isEnvMasterSwitchForcedOff() {
  const v = String(process.env.ONLINE_MASTER_SWITCH || '').trim().toLowerCase();
  return v === '0' || v === 'false' || v === 'off';
}
function loadMasterSwitchState() {
  if (isEnvMasterSwitchForcedOff()) return false;
  try {
    if (fs.existsSync(OWNER_MASTER_SWITCH_FILE)) {
      const obj = JSON.parse(fs.readFileSync(OWNER_MASTER_SWITCH_FILE, 'utf8'));
      if (typeof obj.enabled === 'boolean') return obj.enabled;
    }
  } catch (_) {}
  return true;
}
function saveMasterSwitchState(enabled) {
  try {
    fs.mkdirSync(OWNER_LOCK_DIR, { recursive: true });
    fs.writeFileSync(OWNER_MASTER_SWITCH_FILE, JSON.stringify({ enabled: Boolean(enabled), updatedAt: new Date().toISOString() }, null, 2), 'utf8');
  } catch (e) { console.error('[V14 MasterSwitch] save error:', e.message); }
}


function sha256Hex(s) {
  return crypto.createHash('sha256').update(String(s || '')).digest('hex');
}
function loadOwnerDeviceLock() {
  try {
    if (fs.existsSync(OWNER_DEVICE_LOCK_FILE)) {
      const obj = JSON.parse(fs.readFileSync(OWNER_DEVICE_LOCK_FILE, 'utf8'));
      if (obj && obj.tokenHash) return obj;
    }
  } catch (_) {}
  return null;
}
function saveOwnerDeviceLock(obj) {
  try {
    fs.mkdirSync(OWNER_LOCK_DIR, { recursive: true });
    fs.writeFileSync(OWNER_DEVICE_LOCK_FILE, JSON.stringify(obj, null, 2), 'utf8');
  } catch (e) { console.error('[V13 DeviceLock] save error:', e.message); }
}
function deleteOwnerDeviceLock() {
  try { if (fs.existsSync(OWNER_DEVICE_LOCK_FILE)) fs.unlinkSync(OWNER_DEVICE_LOCK_FILE); } catch (_) {}
}
function appendOwnerAuditLog(entry) {
  try {
    fs.mkdirSync(OWNER_LOCK_DIR, { recursive: true });
    let arr = [];
    if (fs.existsSync(OWNER_AUDIT_LOG_FILE)) {
      arr = JSON.parse(fs.readFileSync(OWNER_AUDIT_LOG_FILE, 'utf8')) || [];
    }
    arr.push({ ts: new Date().toISOString(), ...entry });
    if (arr.length > 500) arr = arr.slice(-500);
    fs.writeFileSync(OWNER_AUDIT_LOG_FILE, JSON.stringify(arr, null, 2), 'utf8');
  } catch (_) {}
}
function parseCookieToken(req) {
  const raw = (req && req.headers && req.headers.cookie) || '';
  const m = raw.match(/(?:^|;\s*)poker_owner_dev=([a-f0-9]{64})/);
  return m ? m[1] : '';
}
function isAuthorizedOwnerDevice(token) {
  const lock = loadOwnerDeviceLock();
  if (!lock || !lock.tokenHash) return false;
  const t = String(token || '').trim();
  if (!t || t.length < 32) return false;
  const h = sha256Hex(t);
  try {
    return crypto.timingSafeEqual(Buffer.from(h, 'hex'), Buffer.from(lock.tokenHash, 'hex'));
  } catch (_) {
    return false;
  }
}

const PORT = Number(process.env.PORT) || 3000;
const INDEX_PATH = path.join(__dirname, 'index.html');

// ===================== GAME CONSTANTS =====================
const STARTING_CHIPS = 10000;
const INITIAL_SB = 50;
const CASH_BLIND_PRESETS = {
  '100_200': { sb: 100, bb: 200, maxBuyIn: 100000 },
  '1_2': { sb: 100, bb: 200, maxBuyIn: 100000 },
  '5_10': { sb: 100, bb: 200, maxBuyIn: 100000 },
  '25_50': { sb: 100, bb: 200, maxBuyIn: 100000 }
};
const SUPERPOWER_SKILL_IDS = [
  'rub_card', 'killing_intent', 'clairvoyance', 'steal_swap',
  'surrender_half', 'eggplant_possess', 'chocolate_shield', 'heaven_shift',
  'reverse_bomb', 'shared_fate', 'force_reveal', 'bruno_wild'
];
function drawChocolateCard(deck, holeCards) {
  if (!Array.isArray(deck) || deck.length === 0) return null;
  const refs = (holeCards || []).slice(0, 2).filter(c => c && !c.isBrunoWild);
  if (refs.length > 0) {
    const matchIdxs = [];
    for (let i = 0; i < deck.length; i++) {
      const c = deck[i];
      if (!c) continue;
      const ok = refs.some(h => {
        if (c.suit === h.suit) return true;
        const diff = Math.abs(c.rank - h.rank);
        if (diff === 1) return true;
        if ((c.rank === 14 && h.rank === 2) || (c.rank === 2 && h.rank === 14)) return true;
        return false;
      });
      if (ok) matchIdxs.push(i);
    }
    if (matchIdxs.length > 0) {
      const pickIdx = matchIdxs[Math.floor(Math.random() * matchIdxs.length)];
      return deck.splice(pickIdx, 1)[0];
    }
  }
  return deck.pop();
}

function drawWeightedSuperpowerSkill() {
  const r = Math.random() * 100;
  if (r < 3) return 'eggplant_possess'; // 3%
  if (r < 8) return 'bruno_wild';       // 5% (Plan A nerf)
  const others = [
    'rub_card', 'killing_intent', 'clairvoyance', 'steal_swap',
    'surrender_half', 'chocolate_shield', 'heaven_shift',
    'reverse_bomb', 'shared_fate', 'force_reveal'
  ]; // 92% / 10 = 9.2% each
  return others[Math.floor(Math.random() * others.length)];
}
const SURRENDER_BEG_LINES = [
  '大佬饶命！我投降输一半行不行，留点买菜钱😭',
  '大哥别打了别打了，我认怂，拿走一半放我一条生路🙏',
  '哥哥我错了我再也不偷鸡了，投降输一半求放过🥺',
  '牌太烂了打不过各位大神，先溜一半🪙积分保命🏃',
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
  { id: 'tom_dwan', name: '超池三枪', tag: '超池三枪 · 极化压迫型', styleMod: { openMod: -0.02, bluffMod: 0.06, callMod: -0.015, valMod: -0.01, guts: 0.50 } },
  { id: 'tan_xuan', name: '精密深炮', tag: '精密深炮 · 数学重炮型', styleMod: { openMod: -0.01, bluffMod: 0.035, callMod: 0, valMod: -0.015, guts: 0.42 } },
  { id: 'tony_lin', name: '高频3B压', tag: '高频3B压 · 侵略挤压型', styleMod: { openMod: -0.02, bluffMod: 0.045, callMod: 0.005, valMod: -0.02, guts: 0.45 } },
  { id: 'wang_ye', name: '深池缠斗', tag: '深池缠斗 · 强硬抓鸡型', styleMod: { openMod: -0.015, bluffMod: 0.03, callMod: -0.035, valMod: 0, guts: 0.48 } },
  { id: 'elton_tsang', name: '冷静设套', tag: '冷静设套 · 读牌陷阱型', styleMod: { openMod: 0.01, bluffMod: -0.01, callMod: -0.02, valMod: 0.01, guts: 0.36 } },
  { id: 'peter_wang', name: '极松多街', tag: '极松多街 · 松凶高压型', styleMod: { openMod: -0.035, bluffMod: 0.07, callMod: -0.03, valMod: -0.02, guts: 0.55 } },
  { id: 'aaron_zang', name: '全下反偷', tag: '全下反偷 · 范围反击型', styleMod: { openMod: -0.01, bluffMod: 0.04, callMod: -0.015, valMod: -0.015, guts: 0.46 } }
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
  const isUnique5 = new Set(cards.map(c => `${c.rank}_${c.suit}`)).size === 5;
  const isFlush = isUnique5 && suits.every(s => s === suits[0]);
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
  else if (groups[0].count >= 4) { cat = 7; tb = [groups[0].rank, groups[1] ? groups[1].rank : groups[0].rank]; }
  else if (groups[0].count === 3 && groups[1].count === 2) { cat = 6; tb = [groups[0].rank, groups[1].rank]; }
  else if (isFlush) { cat = 5; tb = ranks; }
  else if (isStraight) { cat = 4; tb = [straightHigh]; }
  else if (groups[0].count === 3) { cat = 3; tb = [groups[0].rank, groups[1].rank, groups[2].rank]; }
  else if (groups[0].count === 2 && groups[1].count === 2) { cat = 2; tb = [groups[0].rank, groups[1].rank, groups[2].rank]; }
  else if (groups[0].count === 2) { cat = 1; tb = [groups[0].rank, groups[1].rank, groups[2].rank, groups[3].rank]; }
  else { cat = 0; tb = ranks; }

  let score = cat * Math.pow(15, 5);
  for (let i = 0; i < 5; i++) score += (tb[i] || 0) * Math.pow(15, 4 - i);
  return { cat, category: cat, name: HAND_NAMES[cat], score, best5: cards };
}

function evaluateBestHand(cards) {
  if (cards.length < 5) return { cat: 0, category: 0, name: '高牌', score: 0, best5: cards };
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

function evaluatePlayerShowdownHand(holeCards, board, reverseLow = false, removedBoardIndices = null) {
  const validHole = (holeCards || []).filter(Boolean);
  const rawBoard = (board || []).filter(Boolean);
  const hasRemoved = Array.isArray(removedBoardIndices) && removedBoardIndices.length > 0;
  let validBoard = hasRemoved ? rawBoard.filter((_, idx) => !removedBoardIndices.includes(idx)) : rawBoard;
  // Safety guard: if multiple burn_bridge + steal_swap leave <5 total cards, restore removed cards from end until >=5
  if (hasRemoved && (validHole.length + validBoard.length < 5)) {
    const restored = [...validBoard];
    for (let idx = rawBoard.length - 1; idx >= 0 && (validHole.length + restored.length < 5); idx--) {
      if (removedBoardIndices.includes(idx) && rawBoard[idx]) restored.push(rawBoard[idx]);
    }
    validBoard = restored;
  }
  const hasBruno = validHole.some(c => c.isBrunoWild);
  if (hasBruno && (validHole.length + validBoard.length >= 5)) {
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
        // V23.0 Plan A: Bruno no longer adapts to reverse_bomb — always transforms into highest hand
        if (!bestEv || ev.score > bestEv.score) {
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
  const _evCat = typeof ev.cat === 'number' ? ev.cat : (ev.category || 0);
  let pct = catBase[_evCat] || 24;
  if (_evCat === 0) pct += Math.min(12, Math.max(0, Math.max(c1.rank, c2.rank) - 6));
  if (_evCat === 1) pct += Math.min(14, Math.max(0, Math.max(c1.rank, c2.rank) - 4));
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
          return { action: 'check', mult: 0, boardClass }; // 被🪙积分覆盖：99% 范围过牌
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
        // 短🪙积分/锦标赛🪙积分覆盖模型 (UTG vs BTN 20bb / BTN vs BB 30bb / HJ vs BB 40bb)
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



    // ===================== BACKEND MONTE CARLO (V2 ZERO-ALLOC FAST EVAL) =====================
    function computeBackendMonteCarloEquity(holeCards, community, numOpponents = 1, trials = 260) {
      return holdemAI.fastMonteCarloEquity(holeCards, community, numOpponents, trials);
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
    // V3 多维综合 EV 决策引擎 (经 2~8 人桌不等🪙积分深度 210,000 手自博弈训练校准)
    // 综合因素: 桌上人数 + 底池人数(单挑/多人) + 位置(EqR) + 有效🪙积分深度 +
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
        try { const _ne = evaluateBestHand([...validHole, ...community]); cat = _ne ? (typeof _ne.cat === 'number' ? _ne.cat : (_ne.category || 0)) : 0; } catch (_) {}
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
      let handName = '高牌';
      let evScore = 0;
      if (validHole.length >= 1 && board.length >= 3 && typeof evaluateBestHand === 'function') {
        try {
          const ev = evaluateBestHand([...validHole, ...board]);
          if (ev) {
            madeCat = typeof ev.cat === 'number' ? ev.cat : (typeof ev.category === 'number' ? ev.category : 0);
            if (ev.name) handName = ev.name;
            evScore = ev.score || 0;
          }
        } catch (_) {}
      }
      const all = [...validHole, ...board];
      const suitCnt = {};
      for (const c of all) suitCnt[c.suit] = (suitCnt[c.suit] || 0) + 1;
      const hasFlushDraw = board.length < 5 && madeCat < 5 && Object.values(suitCnt).some(v => v === 4);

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
      const holeRanks = validHole.map(c => c.rank).sort((a, b) => b - a);
      const isPocketPair = validHole.length >= 2 && validHole[0].rank === validHole[1].rank;

      // Board-only evaluation to detect "playing the board" (e.g., board pair/two-pair/flush)
      const boardRankCnt = {};
      for (const r of boardRanks) boardRankCnt[r] = (boardRankCnt[r] || 0) + 1;
      const boardPairs = Object.entries(boardRankCnt).filter(([, c]) => c >= 2).map(([r]) => Number(r));
      const boardSuitCnt = {};
      for (const c of board) boardSuitCnt[c.suit] = (boardSuitCnt[c.suit] || 0) + 1;
      let playsBoard = false;
      if (board.length >= 5 && typeof evaluateBestHand === 'function') {
        try {
          const bEv = evaluateBestHand(board);
          if (bEv && bEv.score === evScore) playsBoard = true;
        } catch (_) {}
      }

      // Check whether hero's pair is ONLY a board pair (hero didn't pair either hole card and isn't a pocket pair)
      const heroPairedBoard = holeRanks.some(r => boardRanks.includes(r));
      const isBoardPairOnly = madeCat === 1 && !isPocketPair && !heroPairedBoard && boardPairs.length > 0;
      const isBoardTwoPairOnly = madeCat === 2 && !isPocketPair && !heroPairedBoard && boardPairs.length >= 2;

      // Pair granularity
      let isOverpair = false, isTopPair = false, topPairGoodKicker = false, isWeakPair = false;
      if (madeCat === 1 && !isBoardPairOnly) {
        if (isPocketPair) {
          if (holeRanks[0] > highCard) isOverpair = true;
          else if (holeRanks[0] >= (boardRanks[1] || 0)) isTopPair = false;
          else isWeakPair = true;
        } else if (holeRanks.includes(highCard)) {
          isTopPair = true;
          const kicker = holeRanks[0] === highCard ? (holeRanks[1] || 2) : holeRanks[0];
          topPairGoodKicker = kicker >= 10;
        } else {
          isWeakPair = true;
        }
      }

      // Flush / Straight / Set nut-rank detection
      let isNutFlush = false, isSecondNutFlush = false, isSet = false;
      if (madeCat === 5) {
        let fSuit = null;
        for (const [s, cnt] of Object.entries(suitCnt)) if (cnt >= 5) { fSuit = s; break; }
        const heroFlushRanks = fSuit ? validHole.filter(c => c.suit === fSuit).map(c => c.rank).sort((a, b) => b - a) : [];
        const boardFlushRanks = fSuit ? board.filter(c => c.suit === fSuit).map(c => c.rank) : [];
        if (heroFlushRanks.length > 0) {
          const myTop = heroFlushRanks[0];
          let higherMissing = 0;
          for (let r = 14; r > myTop; r--) {
            if (!boardFlushRanks.includes(r)) higherMissing++;
          }
          if (higherMissing === 0) isNutFlush = true;
          else if (higherMissing === 1) isSecondNutFlush = true;
        }
      }
      if (madeCat === 3 && isPocketPair && boardRanks.includes(holeRanks[0])) isSet = true;

      const effectiveMadeCat = (playsBoard || isBoardPairOnly || isBoardTwoPairOnly) ? 0 : madeCat;
      const boardPaired = boardPairs.length > 0;
      const isFourFlushBoard = Object.values(boardSuitCnt).some(v => v >= 4);
      const isNutOrNearNut = !playsBoard && (
        madeCat >= 6 ||
        (madeCat === 5 && (isNutFlush || isSecondNutFlush) && !boardPaired) ||
        (madeCat === 4 && !isFourFlushBoard && !boardPaired && heroPairedBoard === false && holeRanks[0] >= highCard) ||
        (isSet && !isFourFlushBoard)
      );
      const isStrongMade = !playsBoard && (
        madeCat >= 4 ||
        (madeCat === 3 && !isFourFlushBoard) ||
        (madeCat === 2 && !isBoardTwoPairOnly && !isFourFlushBoard && boardPairs.length < 2)
      );

      let handLabel = handName;
      if (playsBoard) handLabel = '公牌面(无加强)';
      else if (madeCat >= 6) handLabel = handName;
      else if (madeCat === 5) handLabel = isNutFlush ? '坚果同花' : (isSecondNutFlush ? '次坚果同花' : '同花');
      else if (madeCat === 4) handLabel = '顺子';
      else if (madeCat === 3) handLabel = isSet ? '暗三' : '明三条';
      else if (madeCat === 2) handLabel = isBoardTwoPairOnly ? '公两对(仅高牌)' : '两对';
      else if (madeCat === 1) {
        if (isBoardPairOnly) handLabel = '公对(仅高牌)';
        else if (isOverpair) handLabel = '超对';
        else if (isTopPair) handLabel = topPairGoodKicker ? '顶对强踢脚' : '顶对';
        else handLabel = isWeakPair ? '中/弱对' : '中对';
      } else {
        if (hasFlushDraw && hasOESD) handLabel = '同花+两头顺强听牌';
        else if (hasFlushDraw) handLabel = '同花听牌';
        else if (hasOESD) handLabel = '两头顺听牌';
        else handLabel = '高牌';
      }

      return {
        madeCat, effectiveMadeCat, handName, handLabel,
        hasFlushDraw, hasOESD, highCard,
        playsBoard, isBoardPairOnly, isOverpair, isTopPair, topPairGoodKicker, isWeakPair,
        isNutFlush, isSecondNutFlush, isSet, isNutOrNearNut, isStrongMade
      };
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
      const { preflopRaiseCount, exProf, tableFishRatio, is3BetPot, phase, toCall, pot, bet, tableSize, oppActionLine } = ctx;
      const ex = exProf || { vpipRate: 0.28, maniacType: 'none', postOverbetRate: 0, riverAggRate: -1 };
      const isManiac = ex.maniacType === 'pf_shove_spammer' || ex.maniacType === 'pf_overbet_bully' || ex.maniacType === 'post_scare_shover';
      const isLag = ex.maniacType === 'lag' || (ex.postOverbetRate || 0) >= 0.30 || (phase === 'river' && (ex.riverAggRate || -1) >= 0.50);
      const isTightValue = ((ex.riverAggRate || -1) >= 0 && ex.riverAggRate <= 0.22) || (ex.bluffShift || 0) >= 0.12;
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
      const line = Array.isArray(oppActionLine) ? oppActionLine : [];
      const priorOB = line.filter(t => t === 'F:OB' || t === 'T:OB' || t === 'R:OB').length;
      const curIsOB = betRatio >= 0.95;
      const isConsecOB = (priorOB >= 2) || (priorOB >= 1 && curIsOB) || (betRatio >= 1.45 && phase !== 'flop');

      let postMode = 'neutral';
      if (phase && phase !== 'preflop') {
        if (isConsecOB) {
          postMode = 'consecutive_overbet';
          desc += isManiac || isLag ? '→连续超池(极化偏吓唬)' : (isTightValue ? '→连续超池(极化重价值)' : '→连续超池(大牌/诈唬两极化)');
        } else if (facingRaise || (betRatio >= 0.95 && !isManiac)) {
          postMode = 'polarized_strong';
          desc += '→重注极化收窄';
        } else if (betRatio >= 0.35) {
          postMode = 'value_and_draws';
          desc += '→翻后下注范围';
        } else if ((toCall || 0) === 0) {
          postMode = 'capped_check';
          desc += '→过牌受限范围';
        }
      }
      return { weights: w, postMode, desc, isManiac, isLag, isTightValue, isStation };
    }

    function computeRangeVsHandEquityV7(holeCards, community, ctx, sampleCount = 96) {
      if (!holeCards || holeCards.length < 2 || !community || community.length < 3) return null;
      if (typeof evaluateBestHand !== 'function') return null;
      _ensureV7ComboPool();
      const dead = new Set([holeCards[0].id, holeCards[1].id]);
      for (const c of community) if (c && c.id) dead.add(c.id);
      const { weights, postMode, desc, isManiac, isLag, isTightValue, isStation } = getOppRangeWeightsV7(ctx);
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
        const oppCat = typeof oppNow.cat === 'number' ? oppNow.cat : (typeof oppNow.category === 'number' ? oppNow.category : 0);

        // Detect whether opponent has a flush draw on flop/turn (semi-bluff weight)
        let oppHasDraw = false;
        if (needBoard > 0 && oppCat < 4) {
          const sc = {};
          for (const c of community) sc[c.suit] = (sc[c.suit] || 0) + 1;
          sc[opp.c1.suit] = (sc[opp.c1.suit] || 0) + 1;
          sc[opp.c2.suit] = (sc[opp.c2.suit] || 0) + 1;
          if (Object.values(sc).some(v => v === 4)) oppHasDraw = true;
        }

        let postW = 1.0;
        if (postMode === 'consecutive_overbet') {
          // Polarized range: heavy weight on monsters (2p+) and bluffs/draws, very light on medium 1-pair
          if (oppCat >= 2) postW = isTightValue ? 4.8 : (isManiac ? 2.6 : 3.8);
          else if (oppCat === 1) postW = isStation ? 0.85 : 0.35;
          else postW = isManiac ? 1.85 : (isLag ? 1.20 : (isTightValue ? 0.18 : (oppHasDraw ? 1.15 : 0.60)));
        } else if (postMode === 'polarized_strong') {
          postW = oppCat >= 2 ? 3.2 : (oppCat === 1 ? (isStation ? 1.35 : 0.80) : (isManiac ? 1.15 : (oppHasDraw ? 0.95 : 0.32)));
        } else if (postMode === 'value_and_draws') {
          postW = oppCat >= 2 ? 2.2 : (oppCat === 1 ? 1.35 : (oppHasDraw ? 1.10 : (isStation ? 0.70 : 0.42)));
        } else if (postMode === 'capped_check') {
          postW = oppCat >= 3 ? 0.55 : (oppCat === 2 ? 0.85 : 1.18);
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
      return { rangeEquity, oppRangeDesc: desc, postMode };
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

    function analyzeOpponentActionLineV73(line, phase, betRatio, isVsManiac, exProf, boardInfo) {
      const arr = Array.isArray(line) ? line : [];
      const ex = exProf || {};
      const has = tok => arr.includes(tok);
      const obTokens = arr.filter(t => t === 'F:OB' || t === 'T:OB' || t === 'R:OB').length;
      const curIsOB = betRatio >= 0.95;
      const priorStreetOB = (phase === 'turn' && has('F:OB')) || (phase === 'river' && (has('F:OB') || has('T:OB')));
      const isConsecOverbet = obTokens >= 2 || (priorStreetOB && curIsOB);
      const isTripleBarrel = (has('F:B') || has('F:OB')) && (has('T:B') || has('T:OB')) && (phase === 'river' && betRatio >= 0.65);

      const isBluffyOpp = isVsManiac || ex.maniacType === 'lag' || (ex.postOverbetRate || 0) >= 0.30 || (phase === 'river' && (ex.riverAggRate || -1) >= 0.50);
      const isTightOpp = ((ex.riverAggRate || -1) >= 0 && ex.riverAggRate <= 0.22) || (ex.bluffShift || 0) >= 0.12;
      const unblocksMissed = !!(boardInfo && boardInfo.unblocksMissedDraws);
      const scaryCompleted = !!(boardInfo && (boardInfo.flushPresent || boardInfo.fourStraight));

      // 0. Consecutive Overbets (F:OB->T:OB, T:OB->R:OB, F:OB->T:OB->R:OB) -> Polarized bluff vs monster classifier
      if (isConsecOverbet || (isTripleBarrel && betRatio >= 1.10)) {
        if (isBluffyOpp) {
          return {
            callPen: -0.075, isConsecOverbet: true, overbetVerdict: 'bluff_likely',
            tag: '连续超池[对手高频吓唬·偏诈唬，强抓鸡牌可跟]，'
          };
        }
        if (isTightOpp || (scaryCompleted && !unblocksMissed)) {
          return {
            callPen: 0.115, isConsecOverbet: true, overbetVerdict: 'value_heavy',
            tag: '连续超池[牌面与形象偏重价值·大牌概率高]，'
          };
        }
        const adjPen = unblocksMissed ? 0.02 : 0.065;
        return {
          callPen: adjPen, isConsecOverbet: true, overbetVerdict: 'polarized',
          tag: unblocksMissed
            ? '连续超池[极化大牌/纯诈唬·反阻断听牌可适度抓鸡]，'
            : '连续超池[极化大牌/纯诈唬·需强成牌或阻断牌防守]，'
        };
      }

      if (arr.length === 0 || isVsManiac) {
        return { callPen: 0, isConsecOverbet: false, overbetVerdict: 'none', tag: '' };
      }
      // 1. Flop Check-Raise followed by Turn Bet/Overbet -> heavily polarized monsters
      if ((has('F:XR') && (has('T:B') || has('T:OB') || has('T:XR'))) || (has('T:XR') && (has('R:B') || has('R:OB')))) {
        return { callPen: 0.075, isConsecOverbet: false, overbetVerdict: 'value_heavy', tag: '动作线[XR后持续重注·极化强牌]，' };
      }
      // 2. Flop XC -> Turn XC -> River Donk/Overbet -> trapped set or completed draw
      if ((has('F:XC') || has('F:C')) && (has('T:XC') || has('T:C')) && (has('R:B') || has('R:OB')) && phase === 'river') {
        return { callPen: 0.065, isConsecOverbet: false, overbetVerdict: 'value_heavy', tag: '动作线[连过跟→河牌突袭·警惕成牌/暗三]，' };
      }
      // 3. Flop Bet -> Turn Check Back (weakness) -> River Bet -> capped delayed value / bluff-catchable
      if ((has('F:B') || has('F:OB')) && has('T:X') && (has('R:B') || has('R:OB')) && phase === 'river' && betRatio <= 1.0) {
        return { callPen: -0.035, isConsecOverbet: false, overbetVerdict: 'bluff_likely', tag: '动作线[转牌示弱→河牌开火·范围受限可抓鸡]，' };
      }
      // 4. Standard Triple Barrel (non-overbet) -> moderately value-weighted
      if (isTripleBarrel) {
        return { callPen: isTightOpp ? 0.07 : 0.035, isConsecOverbet: false, overbetVerdict: 'polarized', tag: '动作线[三枪持续施压·收缩抓鸡范围]，' };
      }
      return { callPen: 0, isConsecOverbet: false, overbetVerdict: 'none', tag: '' };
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
      const _v7RangeRes = computeRangeVsHandEquityV7(holeCards, community, ctx, 96);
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
      const _lineInfo = analyzeOpponentActionLineV73(ctx.oppActionLine, phase, betRatio, isVsManiac, ex, info);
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
      // Hero's own hand strength & overbet discipline adjustment
      let _heroStrengthAdj = 0;
      const _facingHeavyOB = _lineInfo.isConsecOverbet || (betRatio >= 1.35 && phase !== 'flop');
      if (hc.isNutOrNearNut && !hc.playsBoard) {
        // Monsters / nut or 2nd-nut flushes should never be over-penalized into folding
        _heroStrengthAdj = +0.06;
      } else if (_facingHeavyOB) {
        if (hc.effectiveMadeCat === 0 && !hc.hasFlushDraw && !hc.hasOESD) {
          _heroStrengthAdj = -0.14;
        } else if (hc.isWeakPair && _lineInfo.overbetVerdict !== 'bluff_likely') {
          _heroStrengthAdj = -0.11;
        } else if (hc.isTopPair || hc.isOverpair) {
          if (_lineInfo.overbetVerdict === 'bluff_likely') _heroStrengthAdj = +0.05;
          else if (_lineInfo.overbetVerdict === 'value_heavy') _heroStrengthAdj = -0.05;
        } else if (hc.isStrongMade) {
          _heroStrengthAdj = +0.04;
        }
      }
      const _effLinePen = (hc.isNutOrNearNut && !hc.playsBoard) ? Math.min(0.02, _lineInfo.callPen) : _lineInfo.callPen;
      const _stylePostCallAdj = -(sm.callMod || 0) * 0.85;
      const callEq = Math.max(0.02, Math.min(0.98, realizedEq - _effRangePen - _runoutCallPen - _icmPost.callEqAdd - _effLinePen - _riverHudPen + blockerCallAdj + exploitCallAdj + _stylePostCallAdj + _heroStrengthAdj));
      const evCall = callEq * (_pot + _toCall) - _toCall + impliedBonus - reverseImplied;

      let evRaise = -999999;
      let raiseAmtTo = 0;
      let raiseFe = 0;
      const canRaise = (chips || 0) > _toCall + (minRaise || _bb) * 0.5;
      const safeValueRaise = (hc.isNutOrNearNut && !hc.playsBoard)
        || (hc.effectiveMadeCat >= 4 && !info.pairedBoard)
        || (hc.effectiveMadeCat === 3 && !info.fourFlush && !info.fourStraight)
        || (hc.effectiveMadeCat === 2 && !info.flushPresent && !info.fourStraight)
        || ((isVsManiac || isVsStation) && ((phase !== 'river' && hc.effectiveMadeCat >= 1 && !hc.isWeakPair && baseEq >= 0.68) || (phase === 'river' && hc.effectiveMadeCat >= 2 && baseEq >= 0.72)))
        || (spr <= 1.6 && baseEq >= 0.64 && hc.effectiveMadeCat >= 1);
      const allowBluffRaise = !isMultiway && !facingRaise && !isVsManiac && ex.bluffShift >= -0.15 && phase !== 'river' && (hc.hasFlushDraw && hc.hasOESD);

      if (canRaise && (safeValueRaise || allowBluffRaise)) {
        const raiseMult = (spr <= 2.2 || isVsManiac) ? 99 : (phase === 'river' ? 2.5 : (betRatio <= 0.40 ? 3.2 : 2.7));
        const targetTo = raiseMult >= 50 ? maxTotal : Math.min(maxTotal, Math.max(minRaiseTotal, _round(Math.max(currentBet * raiseMult, currentBet + _pot * 0.65))));
        const extraPut = targetTo - (bet || 0);
        const fe = estimateFoldEquity(extraPut, true);
        const eqCont = estimateEqVsContinue(extraPut, true);
        evRaise = fe * _pot + (1 - fe) * (eqCont * (_pot + extraPut + (targetTo - currentBet)) - extraPut);
        raiseAmtTo = targetTo;
        raiseFe = fe;
      }

      const sizingDesc = betRatio >= 1.5 ? '疯狗超池重注' : (betRatio >= 0.9 ? '超池极化重注' : (betRatio >= 0.55 ? '中等以上尺度' : '小尺度试探'));
      const _handTag = `持[${hc.handLabel}]，`;
      if (evRaise > Math.max(0, evCall) + _pot * 0.05 && raiseAmtTo > currentBet) {
        const evBB = Number((evRaise / _bb).toFixed(1));
        return {
          action: raiseAmtTo >= maxTotal ? 'allin' : 'raise', raiseTo: raiseAmtTo,
          realizedEq: callEq, evDiffBB: Math.max(0.5, evBB), foldEq: raiseFe, spr,
          summary: `${_handTag}${_lineInfo.tag}${poolLabel}面对对手 ${Math.round(betRatio * 100)}% 池(${sizingDesc})，${isVsManiac ? '直接反推惩戒疯狗' : (safeValueRaise ? '强成牌价值反加' : '组合听牌半诈唬反加')}，实效胜率 ${Math.round(callEq * 100)}%，EV(+${Math.max(0.5, evBB)}BB) 最高。`
        };
      }
      // V23.3: 仅在真正无成牌无听牌且实效胜率低时禁止转/河牌空气抓鸡（绝不误杀强成牌）
      const isPureAirTurnRiverCall = (phase === 'turn' || phase === 'river') && hc.effectiveMadeCat === 0 && !hc.hasFlushDraw && !hc.hasOESD && callEq < 0.42 && _toCall > _pot * 0.25 && !isVsManiac;
      if (evCall > 0 && !isPureAirTurnRiverCall) {
        const evBB = Number((evCall / _bb).toFixed(1));
        return {
          action: _toCall >= chips ? 'allin' : 'call', raiseTo: maxTotal, realizedEq: callEq, evDiffBB: Math.max(0.1, evBB), foldEq: 0, spr,
          summary: `${_handTag}${_roTag}${_lineInfo.tag}${_riverHudTag}${_icmPost.tag}${_v7RangeTag}${poolLabel}·${pos}(${isIP ? 'IP' : 'OOP'}) 面对 ${Math.round(betRatio * 100)}% 池(${sizingDesc})，${isVsManiac ? `侦测到【${exTag}】大幅放宽抓鸡，` : ''}实效胜率 ${Math.round(callEq * 100)}% > 赔率 ${Math.round(potOdds * 100)}%${blockerNote ? '·' + blockerNote : ''}，跟注 EV +${Math.max(0.1, evBB)}BB。`
        };
      }
      const _foldReason = callEq < potOdds
        ? `折算范围后实效胜率仅 ${Math.round(callEq * 100)}% < 赔率 ${Math.round(potOdds * 100)}%，果断弃牌止损。`
        : (isPureAirTurnRiverCall
          ? `无成牌且无听牌支撑，面对${sizingDesc}避免高牌强行抓鸡，果断弃牌止损。`
          : `综合反向隐含赔率与对手范围压制，跟注期望为负，果断弃牌止损。`);
      return {
        action: 'fold', raiseTo: 0, realizedEq: callEq, evDiffBB: 0, foldEq: 0, spr,
        summary: `${_handTag}${_lineInfo.tag}${poolLabel}·${pos}(${stackTag}) 面对 ${Math.round(betRatio * 100)}% 池(${sizingDesc}${facingRaise ? '·遭遇反加' : ''})，${_foldReason}`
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

      // 4) 河牌偷鸡狂魔 (高频率河牌进攻 -> 宽跟抓鸡)
      if (riverOpp >= 4 && riverAggRate >= 0.56) {
        return {
          bluffShift: -0.12, valShift: -0.04, callShift: -0.15,
          vpipRate: vpip, pfShoveRate, pfOverbetRate, postOverbetRate,
          maniacType: 'river_bluff_maniac', foldToCbetRate, riverAggRate, tag: '河牌偷鸡狂(宽跟抓鸡)'
        };
      }
      // 5) 紧弱岩石 (超低入池率 -> 积极偷盲与持续施压)
      if (hands >= 8 && vpip <= 0.17) {
        return {
          bluffShift: +0.18, valShift: -0.02, callShift: +0.08,
          vpipRate: vpip, pfShoveRate, pfOverbetRate, postOverbetRate,
          maniacType: 'nit_rock', foldToCbetRate, riverAggRate, tag: '紧弱岩石(高频偷盲)'
        };
      }

      const pf = st.postFacedBet || 0;
      if (pf < 6) {
        if (hands >= 6 && vpip >= 0.52) {
          return { bluffShift: -0.20, valShift: +0.15, callShift: -0.04, vpipRate: vpip, pfShoveRate, pfOverbetRate, postOverbetRate, maniacType: 'calling_station', foldToCbetRate, riverAggRate, tag: '松弱跟注站(少诈唬重价值)' };
        }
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
    this.rangeTracker = new holdemAI.HandRangeTracker();
    this.multiwayBook = new holdemAI.MultiwayRangeBook();
    this._flopBetOccurred = false;
    this.autoNextTimer = null;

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
    this.runItTwiceActive = false;
    this.hpMode = false;
    this.hpPhase = 'idle'; // 'entry' | 'skill' | 'resurrect' | 'showdown'
    this.hpPot = 0;
    this.hpPhaseSecondsLeft = 15;
    this.hpPendingSkills = {};
    this.hpResurrectQueue = [];
    this.hpResurrectState = {};
    if (this.hpRevealTimerId) { clearTimeout(this.hpRevealTimerId); this.hpRevealTimerId = null; }
    this.hpRankingReveal = null;
    this.hpDuelFx = null;
    this.hpRiverRaised = false;
    this.hpBloodBattleActive = false;
    this.hpStillWaterActive = false;
    this.hpLightningActive = false;
    this.hpLightningHolderId = -1;
    this.hpLightningCasterId = -1;
    this.hpLightningStruck = false;
    this.hpLightningFx = null;
    this.hpShowdownFx = null;
    this.hpRemovedBoardIndices = [];
    this.hpBloodBattleCasterIds = [];
    this.hpRiverRaiserId = -1;
    this._hpSkillLogs = [];
    this._hpUsedKeys = new Set(); // playerId -> { streak: 0, lastDice: null, lastMsg: '' }
    this.tourneyResurrectQueue = [];
    this.tourneyResurrectState = {};
    this.hpRevealTimerId = null;
    this.hpRankingReveal = null;
    this.phase = 'preflop';
    this.handNumber = 0;
    this.dealerIdx = -1;
    this.sbIdx = -1;
    this.bbIdx = -1;
    this.turnIdx = -1;
    this.currentBet = 0;
    this.minRaise = INITIAL_BB;
    this.gameFormat = 'tournament'; // 'tournament' | 'cash'
    this.cashBlinds = '100_200'; // '1_2' | '5_10' | '25_50'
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
    if (typeof persistActiveRoomsSnapshotV204 === 'function') persistActiveRoomsSnapshotV204(false);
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
    const runoutReveal = this.runItPrompt.active || this.runItTwiceActive || this.community2.length > 0;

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
          if (this.gameFormat === 'tournament' && mePlayer && mePlayer.eliminated && !p.eliminated) return c;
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
          skillChoices: idx === myIdx ? (Array.isArray(p.skillChoices) ? p.skillChoices : []) : [],
          aiAssistantActive: idx === myIdx ? !!p.aiAssistantActive : false,
          eggplantHalfStake: !!p.eggplantHalfStake,
          eggplantFlop: (idx === myIdx || this.hpPhase === 'ranking' || this.hpPhase === 'showdown') && Array.isArray(p.eggplantFlop) ? p.eggplantFlop.map(c => ({ rank: c.rank, suit: c.suit })) : [],
          killingIntentActive: idx === myIdx ? !!p.killingIntentActive : false,
          clairvoyanceCards: (idx === myIdx && p.assignedSkillId === 'clairvoyance') ? (p.clairvoyanceCards || null) : null,
          clairvoyanceIntel: (idx === myIdx && p.assignedSkillId === 'clairvoyance') ? (p.clairvoyanceIntel || null) : null,
          sharedFatePeeks: (idx === myIdx && p.assignedSkillId === 'shared_fate') ? (p.sharedFatePeeks || null) : null,
          hpRiverActed: !!p.hpRiverActed,
          forceRevealTargets: idx === myIdx ? (p.forceRevealTargets || []) : [],
          heavenShiftArmed: idx === myIdx ? !!p.heavenShiftArmed : false,
          reverseBombActive: idx === myIdx ? !!p.reverseBombActive : false,
          sharedFateTargetId: idx === myIdx ? (p.sharedFateTargetId ?? null) : null,
          consecutiveAllInHands: p.consecutiveAllInHands || 0,
          hpEntryDone: !!p.hpEntryDone,
          hpSkillDone: !!p.hpSkillDone,
          hpLastStand: !!p.hpLastStand,
          indulgenceActive: !!p.indulgenceActive,
          hpSpentEntry: p.hpSpentEntry || 0,
          hpSpentSkill: p.hpSpentSkill || 0,
          holmesGuessesLeft: idx === myIdx ? (p.holmesGuessesLeft ?? 2) : 0,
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
        runItTwiceActive: !!this.runItTwiceActive,
        hpMode: this.gameFormat === 'superpower',
        hpPhase: this.hpPhase,
        hpPot: this.hpPot || 0,
        hpPhaseSecondsLeft: this.hpPhaseSecondsLeft || 0,
        hpResurrectQueue: this.hpResurrectQueue || [],
        hpResurrectState: this.hpResurrectState || {},
        hpWinTarget: this.players.length <= 5 ? 30 : 40,
        hpMaxHands: 10,
        tourneyResurrectQueue: this.tourneyResurrectQueue || [],
        tourneyResurrectState: this.tourneyResurrectState || {},
        hpRankingReveal: this.hpRankingReveal || null,
        hpDuelFx: this.hpDuelFx || null,
        hpRiverRaised: !!this.hpRiverRaised,
        hpBloodBattleActive: !!this.hpBloodBattleActive,
        hpStillWaterActive: !!this.hpStillWaterActive,
        hpLightningActive: !!this.hpLightningActive,
        hpLightningHolderId: this.hpLightningHolderId ?? -1,
        hpLightningFx: this.hpLightningFx || null,
        hpShowdownFx: this.hpShowdownFx || null,
        hpRemovedBoardIndices: Array.isArray(this.hpRemovedBoardIndices) ? [...this.hpRemovedBoardIndices] : [],
        hpBloodBattleCasterIds: Array.isArray(this.hpBloodBattleCasterIds) ? [...this.hpBloodBattleCasterIds] : [],
        hpRiverRaiserName: (this.hpRiverRaiserId >= 0 && this.players[this.hpRiverRaiserId]) ? this.players[this.hpRiverRaiserId].name : '',
        handOver: this.handOver,
        tournamentOver: this.tournamentOver,
        winnerIds: this.winnerIds,
        winningCardIds: [...this.winningCardIds],
        tableMessage: this.tableMessage,
        runItPrompt: this.runItPrompt,
        showCardOffer: this.showCardOffer,
        confiscateVote: this.confiscateVote,
        handHistory: this.handOver ? this.handHistory.slice(0, 20) : undefined,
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
    if (this.autoNextTimer) { clearTimeout(this.autoNextTimer); this.autoNextTimer = null; }
    if (this.finishTimerId) { clearTimeout(this.finishTimerId); this.finishTimerId = null; }
    if (this.hpRevealTimerId) { clearTimeout(this.hpRevealTimerId); this.hpRevealTimerId = null; }
  }

  handleJoin(ws, clientId, rawName, isCreator = false, buyInGold = 0) {
    this.touch();
    const rawTrimmed = String(rawName || '').trim().slice(0, 12);
    const isPlaceholderName = !rawTrimmed || /^(玩家\s*\d*|房主)$/.test(rawTrimmed);
    const cleanName = rawTrimmed || (isCreator ? '房主' : `玩家${this.lobbyPlayers.length + 1}`);
    this.sockets.set(clientId, ws);

    // 1. Mid-game reconnect or spectate
    if (this.started) {
      const isGenericName = /^玩家\d*$|^房主$/.test(cleanName);
      let seat = this.players.find(p => !p.isAI && p.peerId === clientId)
        || this.players.find(p => !p.isAI && p.disconnected && p.name === cleanName);
      if (!seat && isGenericName) {
        const disconnectedHumans = this.players.filter(p => !p.isAI && !p.eliminated && p.disconnected);
        if (disconnectedHumans.length === 1) {
          seat = disconnectedHumans[0];
        }
      }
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
          this.broadcastToast(`⚡ ${seat.name} 回到牌桌，已恢复原座位与🪙积分！`, 'emerald');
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

    // 2. Waiting room join / reconnect (V20.2: STRICTLY match by clientId so friends with same default nickname '玩家' NEVER hijack the host seat!)
    const existing = this.lobbyPlayers.find(p => !p.isAI && p.clientId === clientId);
    if (existing) {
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

    if (isPlaceholderName) {
      this.sendTo(ws, { type: 'rejected', reason: '请先输入你的专属昵称再进入联机房间（不能使用默认「玩家」或「房主」）！' });
      this.sockets.delete(clientId);
      return;
    }

    const finalName = cleanName;
    const takenNames = new Set(this.lobbyPlayers.map(p => String(p.name || '').trim().toLowerCase()));
    if (takenNames.has(finalName.toLowerCase())) {
      this.sendTo(ws, { type: 'rejected', reason: `昵称「${finalName}」已被房间内其他玩家使用，请换一个专属昵称！` });
      this.sockets.delete(clientId);
      return;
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
          sock.send(JSON.stringify({ type: 'toast', message: '锦标赛模式不可实时带入外部虚拟积分', tone: 'amber' }));
        }
        return;
      }
      const amt = Math.floor(Number(msg.amount) || 0);
      if (amt <= 0 || amt > 500000) return;
      const p = (this.players || []).find(x => x.peerId === clientId);
      if (!p) return;
      p.chips = Math.max(0, (p.chips || 0) + amt);
      if (p.chips > 0 && p.eliminated) p.eliminated = false;
      const srcLabel = msg.source === 'eggplant' ? '抽茄子' : (msg.source === 'sicbo' ? '猜大小' : '实时补码');
      this.tableMessage = `${p.name} 通过${srcLabel}实时带入 +${amt.toLocaleString()} 🪙积分`;
      this.broadcastGameState();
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
        assignedPro = BRACELET_PROS[crypto.randomInt(0, BRACELET_PROS.length)];
        botName = '金手链级别人机';
      } else if (chosenTier === 'ev_gto') {
        botName = 'GTO教科书人机';
      } else {
        botName = '新手练习人机';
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
      if (msg.aiTier === 'bracelet') {
        const pro = BRACELET_PROS[crypto.randomInt(0, BRACELET_PROS.length)];
        target.proId = pro ? pro.id : null;
        target.name = '金手链级别人机';
      } else if (msg.aiTier === 'ev_gto') {
        target.proId = null;
        target.name = 'GTO教科书人机';
      } else {
        target.proId = null;
        target.name = '新手练习人机';
      }
      this.broadcastLobbyState();
      return;
    }

    if (msg.type === 'renamePlayer') {
      if (this.started) return;
      const lp = this.lobbyPlayers.find(p => !p.isAI && p.clientId === clientId);
      if (!lp) return;
      const newName = String(msg.name || '').trim().slice(0, 12);
      if (!newName || /^(玩家\s*\d*|房主)$/.test(newName)) {
        this.sendTo(ws, { type: 'toast', msg: '请输入有效的专属昵称（不能使用默认「玩家」或「房主」）', tone: 'rose' });
        return;
      }
      const dup = this.lobbyPlayers.find(p => p.clientId !== clientId && String(p.name || '').trim().toLowerCase() === newName.toLowerCase());
      if (dup) {
        this.sendTo(ws, { type: 'toast', msg: `昵称「${newName}」已被房间内其他玩家使用，请换一个！`, tone: 'rose' });
        return;
      }
      const oldName = lp.name;
      if (oldName === newName) return;
      lp.name = newName;
      this.broadcastLobbyState();
      this.broadcastToast(`✏️ ${oldName} 已将昵称修改为「${newName}」`, 'emerald');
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
      if (['eggplant', 'ovo', 'jerry', 'yuanting', 'dishen'].includes(msg.dealerAvatar)) this.dealerAvatar = msg.dealerAvatar;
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
      if (['eggplant', 'ovo', 'jerry', 'yuanting', 'dishen'].includes(msg.dealerAvatar)) this.dealerAvatar = msg.dealerAvatar;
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
        const add = Math.min(1000, cap - p.chips);
        p.chips += add;
        const overflow = 1000 - add;
        if (overflow > 0) this.sendTo(ws, { type: 'walletTransferAck', direction: 'withdraw', amount: overflow, newTableChips: p.chips });
        this.broadcastGameState();
      } else {
        this.sendTo(ws, { type: 'walletTransferAck', direction: 'withdraw', amount: 1000, newTableChips: p.chips });
      }
      return;
    }

    if (msg.type === 'action') {
      if (!this.started) return;
      const idx = this.players.findIndex(p => p.peerId === clientId);
      if (idx !== -1 && idx === this.turnIdx && !this.handOver && !this.runItPrompt.active) {
        const curP = this.players[idx];
        let actType = msg.actionType;
        const toCall = Math.max(0, this.currentBet - curP.bet);
        if (actType === 'call' && toCall === 0) actType = 'check';
        if (actType === 'check' && toCall > 0) actType = 'call';
        this.performAction(idx, actType, Number(msg.amount) || 0);
      } else {
        // Client state was out of sync — immediately push fresh gameState so buttons snap back in sync
        this.broadcastGameState();
      }
      return;
    }

    if (msg.type === 'useSkill') {
      if (!this.started || this.gameFormat === 'superpower') return;
      this.handleUseSkill(clientId, msg);
      return;
    }

    if (msg.type === 'walletTransfer') {
      if (!this.started) return;
      this.handleWalletTransfer(clientId, msg);
      return;
    }

    if (msg.type === 'castConfiscateVote') {
      return; // V22.1: Confiscate vote removed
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

    if (msg.type === 'requestResync') {
      if (this.started) this.broadcastGameState();
      else this.broadcastLobbyState();
      return;
    }

    if (msg.type === 'runItVote') {
      if (!this.started) return;
      const idx = this.players.findIndex(pl => pl.peerId === clientId);
      if (idx !== -1) this.submitRunItVote(idx, msg.choice);
      return;
    }

    if (msg.type === 'hpEntryAction') {
      if (!this.started || this.gameFormat !== 'superpower') return;
      const idx = this.players.findIndex(pl => pl.peerId === clientId);
      if (idx !== -1) this.handleHpEntry(idx, msg.choice === 'enter' ? 'enter' : 'fold');
      return;
    }
    if (msg.type === 'hpRiverAction') {
      if (!this.started || this.gameFormat !== 'superpower') return;
      const idx = this.players.findIndex(pl => pl.peerId === clientId);
      if (idx !== -1) this.handleHpRiverAction(idx, msg.choice);
      return;
    }
    if (msg.type === 'hpSkillOperating') {
      if (!this.started || this.gameFormat !== 'superpower' || this.hpPhase !== 'skill') return;
      const idx = this.players.findIndex(pl => pl.peerId === clientId);
      if (idx !== -1 && this.players[idx] && !this.players[idx].hpSkillDone) {
        const pl = this.players[idx];
        if (msg.chosenSkillId && Array.isArray(pl.skillChoices) && pl.skillChoices.includes(msg.chosenSkillId)) {
          pl.assignedSkillId = msg.chosenSkillId;
          if (pl.assignedSkillId === 'eggplant_possess') pl.eggplantHalfStake = true;
        }
        pl.hpSkillOperating = true;
        pl.lastAction = '⚙️ 操作技能中...';
        this.hpPhaseSecondsLeft = Math.max(this.hpPhaseSecondsLeft || 0, 25);
        this.broadcastGameState();
      }
      return;
    }
    if (msg.type === 'hpSkillSubmit') {
      if (!this.started || this.gameFormat !== 'superpower') return;
      const idx = this.players.findIndex(pl => pl.peerId === clientId);
      if (idx !== -1) this.handleHpSkillSubmit(idx, msg);
      return;
    }
    if (msg.type === 'hpResurrectGuess') {
      if (!this.started || this.gameFormat !== 'superpower') return;
      const idx = this.players.findIndex(pl => pl.peerId === clientId);
      if (idx !== -1) this.handleHpResurrectGuess(idx, msg.guess === 'big' ? 'big' : 'small');
      return;
    }
    if (msg.type === 'tourneyResurrectGuess') {
      if (!this.started || this.gameFormat !== 'tournament') return;
      const idx = this.players.findIndex(pl => pl.peerId === clientId);
      if (idx !== -1) this.handleTourneyResurrectGuess(idx, msg.guess === 'big' ? 'big' : 'small');
      return;
    }

    if (msg.type === 'cashReviveGrant') {
      if (!this.started || (this.gameFormat !== 'cash' && this.gameFormat !== 'superpower')) return;
      const idx = this.players.findIndex(pl => pl.peerId === clientId);
      const amt = Math.max(0, Math.min(100000, Math.floor(Number(msg.amount) || 0)));
      if (idx !== -1 && amt > 0 && this.players[idx].chips <= 0) {
        const rp = this.players[idx];
        rp.chips += amt;
        rp.eliminated = false;
        rp.allIn = false;
        rp.folded = false;
        rp.bet = 0;
        rp.lastAction = '绝境复活';
        this.tournamentOver = false;
        this.broadcastToast(`${rp.name} 完成绝境小游戏复活，获得 +${amt.toLocaleString()} 积分！`, 'emerald');
        this.broadcastGameState();
        if (this.handOver && this.players.filter(pl => !pl.eliminated && pl.chips > 0).length >= 2) {
          if (this.autoNextTimer) { clearTimeout(this.autoNextTimer); this.autoNextTimer = null; }
          this.autoNextTimer = setTimeout(() => {
            if (this.handOver && !this.tournamentOver) this.startNewHand();
          }, 1200);
        }
      }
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
      chips: this.gameFormat === 'superpower' ? 12 : (isCash ? 100000 : STARTING_CHIPS),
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
      try {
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

      // 1.5 V24.6 HP Superpower clockwise turn-by-turn timer (paused during 1v1 duel animation)
      if (this.gameFormat === 'superpower' && !this.handOver && (this.hpPhase === 'entry' || this.hpPhase === 'skill' || this.hpPhase === 'turn_bet' || this.hpPhase === 'river_bet')) {
        if (this.hpDuelFx && this.hpDuelFx.active) return;
        if (this.turnIdx >= 0 && this.players[this.turnIdx] && !this.players[this.turnIdx].isAI) {
          this.hpPhaseSecondsLeft = Math.max(0, (this.hpPhaseSecondsLeft || 0) - 1);
          this.broadcastAll({
            type: 'tick',
            blindLevel: this.blindLevel,
            sb: this.sb,
            bb: this.bb,
            blindSecondsLeft: this.blindSecondsLeft,
            turnSecondsLeft: this.hpPhaseSecondsLeft,
            hpPhase: this.hpPhase,
            hpPhaseSecondsLeft: this.hpPhaseSecondsLeft
          });
          if (this.hpPhaseSecondsLeft <= 0) {
            if (this.hpPhase === 'entry') this.handleHpEntry(this.turnIdx, 'fold');
            else if (this.hpPhase === 'skill') this.handleHpSkillSubmit(this.turnIdx, { action: 'skip' });
            else if (this.hpPhase === 'turn_bet' || this.hpPhase === 'river_bet') {
              const autoAct = this.hpBloodBattleActive ? (this.hpRiverRaised ? 'call' : 'raise') : (this.hpRiverRaised ? 'fold' : 'check');
              this.handleHpRiverAction(this.turnIdx, autoAct);
            }
          }
        }
        return;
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
      } catch (err) { console.error('[PokerRoom] masterTimer error:', err); }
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


  // ===================== V24.0 HP SUPERPOWER ENGINE (5 HP, 15s BLIND SKILL, 20 HP WIN, 2x DICE RESURRECT) =====================
  getHpWinTarget() {
    return this.players.length <= 5 ? 30 : 40;
  }

  getHpSkillCost(skillId) {
    const FREE_SET = new Set(['true_man_1v1', 'clairvoyance', 'eggplant_possess', 'surrender_half', 'bruno_wild', 'lightning', 'blood_battle', 'heaven_shift', 'indulgence', 'burn_bridge', 'holmes', 'still_water']);
    return FREE_SET.has(skillId) ? 0 : 1;
  }

  applyHpDelta(p, delta) {
    if (!p) return 0;
    p.chips += delta;
    if (p.chips <= 0) {
      p.chips = 0;
      p.hpLastStand = true;
    }
    return p.chips;
  }

  startHpHand() {
    const alive = this.players.filter(p => !p.eliminated && p.chips > 0);
    const winTarget = this.getHpWinTarget();
    const victor = alive.find(p => p.chips >= winTarget);
    if (victor) {
      this.finishHpMatch(victor, `🏆 ${victor.name} 生命值达到 ${victor.chips} HP，强制获胜！`);
      return;
    }
    if (this.handNumber >= 10) {
      const sorted = [...alive].sort((a, b) => b.chips - a.chips);
      const leader = sorted[0] || this.players[0];
      this.finishHpMatch(leader, `🏆 10 手对局已满！按当前血量强制结算，${leader.name} 以 ${leader.chips} HP 夺冠！`);
      return;
    }
    if (alive.length <= 1) {
      this.finishHpMatch(alive[0] || this.players[0], alive[0] ? `🏆 ${alive[0].name} 存活到最后，赢得血战超能力冠军！` : '对局结束');
      return;
    }

    this.handNumber++;
    this.handOver = false;
    this.hpMode = true;
    this.hpPhase = 'entry';
    this.hpPot = 0;
    this.hpPhaseSecondsLeft = 20;
    this.hpPendingSkills = {};
    this.hpResurrectQueue = [];
    this.hpResurrectState = {};
    this.hpBloodBattleActive = false;
    this.hpStillWaterActive = false;
    this.hpLightningActive = false;
    this.hpLightningHolderId = -1;
    this.hpLightningCasterId = -1;
    this.hpLightningStruck = false;
    this.hpLightningFx = null;
    this.hpShowdownFx = null;
    this.hpRemovedBoardIndices = [];
    this.hpBloodBattleCasterIds = [];
    this.hpRoundPressers = new Set();
    this.hpRoundScapegoatUsers = [];
    this.winnerIds = [];
    this.winningCardIds = new Set();
    this.deck = createDeck();
    this.plannedBoard = [this.deck.pop(), this.deck.pop(), this.deck.pop(), this.deck.pop(), this.deck.pop()];
    this._heavenShiftTriggered = false;
    this.community = [];
    this.community2 = [];
    this.runItTwiceActive = false;
    this.phase = 'preflop';
    this.turnIdx = -1;
    this.currentBet = 0;
    this.runItPrompt = { active: false, voters: [], votes: {}, secondsLeft: 15 };
    this.showCardOffer = { active: false, winnerId: -1, decided: false };
    this.currentHandLog = { handNumber: this.handNumber, sb: 1, bb: 1, events: [], community: [], community2: [], summary: '', pot: 0 };

    // Rotate dealer clockwise
    let d = this.dealerIdx;
    for (let i = 1; i <= this.players.length; i++) {
      const idx = (d + i + this.players.length) % this.players.length;
      if (!this.players[idx].eliminated && this.players[idx].chips > 0) { this.dealerIdx = idx; break; }
    }

    for (const p of this.players) {
      p.cards = [];
      p.preSkillCards = [];
      p.bet = 0;
      p.totalContributed = 0;
      p.folded = p.eliminated || p.chips <= 0;
      p.allIn = false;
      p.acted = false;
      p.lastAction = p.eliminated ? '已淘汰' : '';
      p.revealedCardIndices = [];
      p.assignedSkillId = null;
      p.skillChoices = [];
      p.skillUsedThisHand = false;
      p.hpEntryDone = p.folded;
      p.hpSkillDone = false;
      p.hpLastStand = false;
      p.hpSpentEntry = 0;
      p.hpSpentSkill = 0;
      p.holmesGuessesLeft = 2;
      p.eggplantHalfStake = false;
      p.eggplantFlop = [];
      p.reverseBombActive = false;
      p.heavenShiftArmed = false;
      p.indulgenceActive = false;
      p._stealSwapDone = false;
      p.sharedFateTargetId = null;
      p.passTollActive = false;
      p.passTollCollected = 0;
      p.scapegoatActive = false;
      p.heavenShiftArmed = false;
      p.clairvoyanceCards = null;
      p.clairvoyanceIntel = null;
      p.sharedFatePeeks = null;
      p.forceRevealTargets = [];
      p.peekedOpponentCards = {};
      p._handStartChips = p.chips;
      if (!p.folded) {
        p.cards = [this.deck.pop(), this.deck.pop()];
        p.preSkillCards = [...p.cards];
      }
    }

    // Forced SB & BB entry (the 2 alive players immediately clockwise after Dealer)
    const sbIdx = this.findNextHpActor(this.dealerIdx, 'entry');
    let lastBlindIdx = this.dealerIdx;
    if (sbIdx !== -1) {
      const sb = this.players[sbIdx];
      sb.hpEntryDone = true;
      const pay = sb.hpLastStand ? 0 : Math.min(1, sb.chips);
      this.applyHpDelta(sb, -pay);
      sb.bet = pay;
      sb.totalContributed = pay;
      sb.hpSpentEntry = pay;
      this.hpPot += pay;
      sb.lastAction = sb.hpLastStand ? '⚔️ 小盲背水(-1HP)' : '⚔️ 小盲强制入局(-1HP)';
      lastBlindIdx = sbIdx;
    }
    const bbIdx = this.findNextHpActor(lastBlindIdx, 'entry');
    if (bbIdx !== -1) {
      const bb = this.players[bbIdx];
      bb.hpEntryDone = true;
      const pay = bb.hpLastStand ? 0 : Math.min(1, bb.chips);
      this.applyHpDelta(bb, -pay);
      bb.bet = pay;
      bb.totalContributed = pay;
      bb.hpSpentEntry = pay;
      this.hpPot += pay;
      bb.lastAction = bb.hpLastStand ? '⚔️ 大盲背水(-1HP)' : '⚔️ 大盲强制入局(-1HP)';
      lastBlindIdx = bbIdx;
    }

    this.hpDuelFx = null;
    this.advanceHpEntryTurn(lastBlindIdx);
  }

  findNextHpActor(fromIdx, phase) {
    const n = this.players.length;
    for (let step = 1; step <= n; step++) {
      const idx = (fromIdx + step + n) % n;
      const p = this.players[idx];
      if (!p || p.eliminated || p.folded) continue;
      if (phase === 'entry' && !p.hpEntryDone) return idx;
      if (phase === 'skill' && !p.hpSkillDone) return idx;
      if ((phase === 'turn_bet' || phase === 'river_bet') && !p.hpRiverActed) return idx;
    }
    return -1;
  }

  findNextLightningTarget(fromId) {
    const n = this.players.length;
    for (let step = 1; step <= n; step++) {
      const idx = (fromId + step + n) % n;
      const p = this.players[idx];
      if (p && !p.eliminated && !p.folded && p.hpSpentEntry > 0) return p;
    }
    return null;
  }

  advanceHpEntryTurn(afterIdx) {
    if (this.hpPhase !== 'entry' || this.handOver) return;
    if (this.aiTimerId) { clearTimeout(this.aiTimerId); this.aiTimerId = null; }
    const nextIdx = this.findNextHpActor(afterIdx, 'entry');
    if (nextIdx === -1) {
      this.turnIdx = -1;
      this.checkHpEntryComplete();
      return;
    }
    this.turnIdx = nextIdx;
    this.hpPhaseSecondsLeft = 20;
    const cur = this.players[nextIdx];
    this.tableMessage = `❤️ 第 ${this.handNumber}/10 手 · 大小盲已强制入场，轮到【${cur.name}】决定是否入局（-1 HP 或 弃牌）`;
    this.broadcastSfx('deal');
    this.broadcastGameState();

    if (cur.isAI || cur.disconnected) {
      this.aiTimerId = setTimeout(() => {
        if (this.hpPhase !== 'entry' || this.handOver || this.turnIdx !== nextIdx) return;
        const [a, b] = cur.cards;
        const hi = Math.max(a.rank, b.rank);
        const want = (cur.hpLastStand || cur.chips >= 1) && (a.rank === b.rank || hi >= 11 || a.suit === b.suit || Math.random() < 0.65);
        this.handleHpEntry(nextIdx, want ? 'enter' : 'fold');
      }, 700);
    }
  }

  handleHpEntry(playerIdx, choice) {
    if (this.hpPhase !== 'entry' || this.handOver) return;
    if (playerIdx !== this.turnIdx) return;
    const p = this.players[playerIdx];
    if (!p || p.eliminated || p.hpEntryDone) return;
    if (this.aiTimerId) { clearTimeout(this.aiTimerId); this.aiTimerId = null; }
    p.hpEntryDone = true;
    if (choice === 'enter' && (p.hpLastStand || p.chips >= 1)) {
      const pay = p.hpLastStand ? 0 : 1;
      if (pay > 0) this.applyHpDelta(p, -pay);
      p.bet = pay;
      p.totalContributed = pay;
      p.hpSpentEntry = Math.max(1, pay);
      this.hpPot += pay;
      p.lastAction = p.hpLastStand ? '⚔️ 背水一战(0HP)' : '⚔️ 已入局(-1HP)';
    } else {
      p.folded = true;
      p.lastAction = '弃牌保血';
    }
    this.broadcastSfx(choice === 'enter' ? 'chips' : 'fold');
    this.advanceHpEntryTurn(playerIdx);
  }

  checkHpEntryComplete() {
    if (this.hpPhase !== 'entry' || this.handOver) return;
    const entered = this.players.filter(p => !p.eliminated && !p.folded);
    if (entered.length <= 1) {
      if (entered.length === 1) {
        entered[0].chips += this.hpPot;
        entered[0].bet = 0;
        this.broadcastToast(`其他玩家均未入局，退回 ${entered[0].name} 的底池血量，开启下一手`, 'sky');
      } else {
        this.broadcastToast('全员弃牌，直接开始下一手', 'sky');
      }
      this.hpPot = 0;
      this.handOver = true;
      this.hpPhase = 'showdown';
      this.broadcastGameState();
      this.autoNextHandId = setTimeout(() => this.startNewHand(), 2200);
      return;
    }

    // Deal 3 Flop cards & draw 1 random skill uniformly from all 18 skills
    this.phase = 'flop';
    this.community = [this.plannedBoard[0], this.plannedBoard[1], this.plannedBoard[2]];
    this.hpPhase = 'skill';
    this.hpPendingSkills = {};

    const HP_SKILL_POOL = [
      'true_man_1v1', 'clairvoyance', 'eggplant_possess', 'surrender_half',
      'bruno_wild', 'reverse_bomb', 'shared_fate', 'holmes',
      'steal_swap', 'rub_card', 'chocolate_shield', 'heaven_shift',
      'blood_battle', 'still_water', 'pass_toll', 'peace_dove',
      'lightning', 'scapegoat', 'indulgence', 'burn_bridge'
    ];
    for (const p of entered) {
      p.preSkillCards = [...p.cards];
      // V26.0: Deal 3 unique candidate skills (3-Choose-1) to reduce pure RNG and boost strategy
      const poolCopy = [...HP_SKILL_POOL];
      const picks = [];
      for (let k = 0; k < 3 && poolCopy.length > 0; k++) {
        const ri = crypto.randomInt(0, poolCopy.length);
        picks.push(poolCopy.splice(ri, 1)[0]);
      }
      p.skillChoices = picks;
      p.assignedSkillId = null;
      p.hpSkillDone = false;
      p.hpSkillOperating = false;
      p.skillUsedThisHand = false;
      p.lastAction = '等待 3 选 1';
      if (picks.includes('clairvoyance')) {
        p.clairvoyanceCards = [
          { label: '转牌', card: this.plannedBoard[3] },
          { label: '河牌', card: this.plannedBoard[4] }
        ];
      }
    }

    const _SK_NAMES = {
      true_man_1v1: '🥊 真男人1V1', clairvoyance: '🔭 透视眼', eggplant_possess: '🍆 茄子附体',
      surrender_half: '🏳️ 投降输一半', bruno_wild: '🎰 变身布鲁诺', reverse_bomb: '💣 倒转乾坤',
      shared_fate: '🦗 一根绳蚂蚱', holmes: '🕵️ 福尔摩斯', steal_swap: '🤏 顺手牵羊',
      rub_card: '🃏 赌圣搓牌', chocolate_shield: '🍫 巧克力护体', heaven_shift: '🔄 乾坤大挪移',
      blood_battle: '🩸 血战到底', still_water: '🧊 静水监狱', pass_toll: '💸 过路费',
      peace_dove: '🕊️ 和平鸽', lightning: '⚡ 闪电', scapegoat: '🐐 替罪羊',
      indulgence: '🎭 乐不思蜀', burn_bridge: '🌉 过河拆桥'
    };
    for (const p of entered) {
      p.clairvoyanceIntel = null;
      p.sharedFatePeeks = null;
      if (Array.isArray(p.skillChoices) && p.skillChoices.includes('clairvoyance')) {
        p.clairvoyanceIntel = entered
          .filter(x => x.id !== p.id)
          .map(x => ({
            name: x.name,
            skillText: x.assignedSkillId
              ? (_SK_NAMES[x.assignedSkillId] || '⚡ 超能力')
              : (Array.isArray(x.skillChoices) && x.skillChoices.length
                ? x.skillChoices.map(id => _SK_NAMES[id] || id).join(' / ')
                : '⚡ 候选超能力')
          }));
      }
      if (Array.isArray(p.skillChoices) && p.skillChoices.includes('shared_fate')) {
        p.sharedFatePeeks = entered
          .filter(x => x.id !== p.id && x.cards && x.cards.length > 0)
          .map(x => {
            const c = x.cards[crypto.randomInt(0, x.cards.length)];
            return { playerId: x.id, name: x.name, chips: x.chips, card: { rank: c.rank, suit: c.suit } };
          });
      }
    }

    this.broadcastSfx('deal');
    this.advanceHpSkillTurn(this.dealerIdx);
  }

  advanceHpSkillTurn(afterIdx) {
    if (this.hpPhase !== 'skill' || this.handOver) return;
    if (this.aiTimerId) { clearTimeout(this.aiTimerId); this.aiTimerId = null; }
    const aliveCont = this.players.filter(p => !p.eliminated && !p.folded && p.hpSpentEntry > 0);
    if (aliveCont.length <= 1) {
      this.turnIdx = -1;
      this.resolveHpSkillsAndShowdown();
      return;
    }
    const nextIdx = this.findNextHpActor(afterIdx, 'skill');
    if (nextIdx === -1) {
      this.turnIdx = -1;
      this.resolveHpSkillsAndShowdown();
      return;
    }
    this.turnIdx = nextIdx;
    this.hpPhaseSecondsLeft = 30;
    const cur = this.players[nextIdx];
    this.tableMessage = `⚡ 翻牌已发！轮到【${cur.name}】从 3 个候选中选 1 个技能（或跳过 / 弃牌）`;
    this.broadcastGameState();

    if (cur.isAI || cur.disconnected) {
      this.aiTimerId = setTimeout(() => {
        if (this.hpPhase !== 'skill' || this.handOver || this.turnIdx !== nextIdx) return;
        this.autoSubmitHpSkillForPlayer(cur);
      }, 1150);
    }
  }

  autoSubmitHpSkillForPlayer(p) {
    if (!p || p.folded || p.hpSkillDone) return;
    const evNow = evaluateBestHand([...(p.cards || []), ...(this.community || [])]);
    let sk = p.assignedSkillId;
    if (!sk && Array.isArray(p.skillChoices) && p.skillChoices.length > 0) {
      const affordable = p.skillChoices.filter(id => {
        const c = p.hpLastStand ? 0 : this.getHpSkillCost(id);
        return c === 0 || p.chips >= c;
      });
      if (!affordable.length) {
        this.handleHpSkillSubmit(p.id, { action: 'skip' });
        return;
      }
      const pref = evNow.category >= 2
        ? ['blood_battle', 'true_man_1v1', 'eggplant_possess', 'pass_toll', 'chocolate_shield', 'lightning', 'still_water', 'burn_bridge']
        : (evNow.category === 0
          ? ['bruno_wild', 'reverse_bomb', 'heaven_shift', 'surrender_half', 'clairvoyance', 'peace_dove', 'rub_card', 'steal_swap', 'indulgence']
          : ['clairvoyance', 'rub_card', 'burn_bridge', 'holmes', 'shared_fate', 'indulgence', 'still_water', 'scapegoat', 'lightning']);
      sk = pref.find(id => affordable.includes(id)) || affordable[crypto.randomInt(0, affordable.length)];
    }
    if (!sk) {
      this.handleHpSkillSubmit(p.id, { action: 'skip' });
      return;
    }
    const cost = this.getHpSkillCost(sk);
    const effectiveCost = p.hpLastStand ? 0 : cost;
    if (effectiveCost > 0 && p.chips < effectiveCost) {
      this.handleHpSkillSubmit(p.id, { action: 'skip' });
      return;
    }
    const opps = this.players.filter(x => !x.eliminated && !x.folded && x.id !== p.id);
    const randOpp = opps.length > 0 ? opps[crypto.randomInt(0, opps.length)] : null;
    if (sk === 'surrender_half') {
      this.handleHpSkillSubmit(p.id, { action: 'use', chosenSkillId: sk, retreat: evNow.category === 0 });
    } else if (sk === 'clairvoyance') {
      const fullEv = evaluateBestHand([...p.cards, ...this.plannedBoard]);
      this.handleHpSkillSubmit(p.id, { action: 'use', chosenSkillId: sk, retreat: fullEv.category === 0 });
    } else if (sk === 'rub_card') {
      const repIdx = p.cards[0].rank <= p.cards[1].rank ? 0 : 1;
      const wantRank = this.community[0] ? this.community[0].rank : 14;
      const wantSuit = SUITS[crypto.randomInt(0, 4)];
      this.handleHpSkillSubmit(p.id, { action: 'use', chosenSkillId: sk, replaceIdx: repIdx, targetRank: wantRank, targetSuit: wantSuit });
    } else if (sk === 'burn_bridge') {
      let bestBi = 0, bestSc = -1;
      for (let bi = 0; bi < Math.min(3, this.community.length); bi++) {
        const fc = this.community[bi];
        const sc = (p.cards.some(c => c.rank === fc.rank) ? 20 : 0) + fc.rank;
        if (sc > bestSc) { bestSc = sc; bestBi = bi; }
      }
      this.handleHpSkillSubmit(p.id, { action: 'use', chosenSkillId: sk, boardIdx: bestBi });
    } else if (sk === 'holmes') {
      const cnt = { '♠': 0, '♥': 0, '♦': 0, '♣': 0 };
      (p.cards || []).forEach(c => { if (c && cnt[c.suit] !== undefined) cnt[c.suit]++; });
      const bestSuit = SUITS.reduce((a, b) => cnt[b] > cnt[a] ? b : a, p.cards[0] ? p.cards[0].suit : '♠');
      this.handleHpSkillSubmit(p.id, { action: 'use', chosenSkillId: sk, guessSuit: bestSuit });
    } else if (sk === 'steal_swap' || sk === 'shared_fate' || sk === 'peace_dove' || sk === 'true_man_1v1') {
      this.handleHpSkillSubmit(p.id, { action: 'use', chosenSkillId: sk, targetId: randOpp ? randOpp.id : -1 });
    } else {
      this.handleHpSkillSubmit(p.id, { action: 'use', chosenSkillId: sk });
    }
  }

  handleHpSkillSubmit(playerIdx, msg) {
    if (this.hpPhase !== 'skill' || this.handOver) return;
    if (playerIdx !== this.turnIdx) return;
    const p = this.players[playerIdx];
    if (!p || p.eliminated || p.folded || p.hpSkillDone) return;
    if (this.aiTimerId) { clearTimeout(this.aiTimerId); this.aiTimerId = null; }
    if (msg.action !== 'fold' && msg.action !== 'skip') {
      if (msg.chosenSkillId && Array.isArray(p.skillChoices) && p.skillChoices.includes(msg.chosenSkillId)) {
        p.assignedSkillId = msg.chosenSkillId;
      } else if (!p.assignedSkillId && Array.isArray(p.skillChoices) && p.skillChoices.length > 0) {
        p.assignedSkillId = p.skillChoices[0];
      }
      if (p.assignedSkillId === 'eggplant_possess') {
        p.eggplantHalfStake = true;
      }
    }
    const sk = p.assignedSkillId;
    const cost = this.getHpSkillCost(sk);

    if (msg.action === 'fold') {
      p.folded = true;
      p.hpSkillDone = true;
      p.hpSkillOperating = false;
      p.lastAction = '弃牌退场';
      this.hpPendingSkills[p.id] = { action: 'fold' };
      this.broadcastSfx('fold');
      this.advanceHpSkillTurn(playerIdx);
      return;
    }

    if (msg.action === 'skip') {
      p.hpSkillDone = true;
      p.hpSkillOperating = false;
      p.lastAction = '⏭️ 跳过技能';
      this.hpPendingSkills[p.id] = { action: 'skip' };
      this.broadcastSfx('check');
      this.advanceHpSkillTurn(playerIdx);
      return;
    }

    const effectiveCost = p.hpLastStand ? 0 : cost;
    if (effectiveCost > 0 && p.chips < effectiveCost) {
      p.hpSkillDone = true;
      p.hpSkillOperating = false;
      p.lastAction = '⏭️ 跳过技能';
      this.hpPendingSkills[p.id] = { action: 'skip' };
      this.advanceHpSkillTurn(playerIdx);
      return;
    }

    // Immediate retreat for 投降输一半
    if (sk === 'surrender_half' && msg.retreat) {
      p.hpSkillDone = true;
      p.hpSkillOperating = false;
      p.skillUsedThisHand = true;
      p.folded = true;
      p.chips += p.hpSpentEntry;
      this.hpPot = Math.max(0, this.hpPot - p.hpSpentEntry);
      p.bet = 0;
      p.lastAction = '🏳️ 投降回血(+1HP)';
      this.hpPendingSkills[p.id] = { action: 'resolved_surrender' };
      this.broadcastToast(`🏳️ ${p.name} 发动【投降输一半】撤退，成功回血 +1 HP！`, 'emerald');
      this.broadcastSfx('fold');
      this.advanceHpSkillTurn(playerIdx);
      return;
    }

    // Immediate optional exit for 🔭 透视眼 (50% chance to heal +1 HP!)
    if (sk === 'clairvoyance' && msg.retreat) {
      p.hpSkillDone = true;
      p.hpSkillOperating = false;
      p.skillUsedThisHand = true;
      p.folded = true;
      const luckyHeal = crypto.randomInt(0, 2) === 0;
      if (luckyHeal) {
        p.chips += 1;
        p.lastAction = '🔭 透视退出(+1HP)';
        this.broadcastToast(`🔭 ${p.name} 透视终局后立即退出，幸运触发 50% 回血 +1 HP！`, 'emerald');
      } else {
        p.lastAction = '🔭 透视退出';
        this.broadcastToast(`🔭 ${p.name} 透视终局后立即退出（未触发回血）`, 'sky');
      }
      this.hpPendingSkills[p.id] = { action: 'resolved_clairvoyance_fold' };
      this.broadcastSfx('fold');
      this.advanceHpSkillTurn(playerIdx);
      return;
    }

    // Immediate 🕊️ 和平鸽 (1 HP): force chosen opponent to fold, refund all HP they spent, and take 1 card!
    if (sk === 'peace_dove') {
      if (effectiveCost > 0) {
        this.applyHpDelta(p, -effectiveCost);
        p.hpSpentSkill += effectiveCost;
      }
      p.hpSkillDone = true;
      p.hpSkillOperating = false;
      p.skillUsedThisHand = true;
      this.hpPendingSkills[p.id] = { action: 'resolved_peace_dove' };
      const opps = this.players.filter(x => !x.eliminated && !x.folded && x.id !== p.id);
      const t = opps.find(x => x.id === Number(msg.targetId)) || opps[0];
      if (t) {
        const refundEntry = Math.min(this.hpPot, t.hpSpentEntry || 0);
        const totalRefund = (t.hpSpentEntry || 0) + (t.hpSpentSkill || 0);
        t.folded = true;
        t.hpSkillDone = true;
        t.chips += totalRefund;
        this.hpPot = Math.max(0, this.hpPot - refundEntry);
        t.bet = 0;
        t.hpLastStand = (t.chips <= 0);
        let takenMsg = '';
        if (t.cards && t.cards.length > 0) {
          const stolen = t.cards[crypto.randomInt(0, t.cards.length)];
          p.cards.push({ rank: stolen.rank, suit: stolen.suit, id: `pd_${this.handNumber}_${p.id}_${Date.now()}` });
          takenMsg = '，并顺手收编了对方 1 张底牌！';
        }
        t.lastAction = `🕊️ 被和平鸽劝退(+${totalRefund}HP)`;
        p.lastAction = `🕊️ 和平鸽劝退${t.name}(+1牌)`;
        this.broadcastToast(`🕊️ ${p.name} 对 ${t.name} 放出【和平鸽】：强制弃牌返还 ${totalRefund} HP${takenMsg}`, 'emerald');
        this.broadcastSfx('fold');
      } else {
        p.lastAction = '🕊️ 和平鸽';
      }
      this.advanceHpSkillTurn(playerIdx);
      return;
    }

    // Immediate dramatic Octagon Cage 1v1 duel animation when 真男人 1V1 is used (Scheme 3!)
    if (sk === 'true_man_1v1') {
      p.hpSkillDone = true;
      p.hpSkillOperating = false;
      p.skillUsedThisHand = true;
      this.hpPendingSkills[p.id] = { action: 'resolved_duel' };
      const opps = this.players.filter(x => !x.eliminated && !x.folded && x.id !== p.id);
      if (opps.length > 0) {
        const target = opps.find(x => x.id === Number(msg.targetId)) || opps[crypto.randomInt(0, opps.length)];
        const myEv = evaluateBestHand([...p.preSkillCards, ...this.community]);
        const opEv = evaluateBestHand([...target.preSkillCards, ...this.community]);
        const _SK_MAP = {
          true_man_1v1: '🥊 真男人1V1', clairvoyance: '🔭 透视眼', eggplant_possess: '🍆 茄子附体',
          surrender_half: '🏳️ 投降输一半', bruno_wild: '🎰 变身布鲁诺', reverse_bomb: '💣 倒转乾坤',
          shared_fate: '🦗 一根绳蚂蚱', holmes: '🕵️ 福尔摩斯', steal_swap: '🤏 顺手牵羊',
          rub_card: '🃏 赌圣搓牌', chocolate_shield: '🍫 巧克力护体', heaven_shift: '🔄 乾坤大挪移',
          blood_battle: '🩸 血战到底', still_water: '🧊 静水监狱', pass_toll: '💸 过路费',
          peace_dove: '🕊️ 和平鸽', lightning: '⚡ 闪电', scapegoat: '🐐 替罪羊', indulgence: '🎭 乐不思蜀', burn_bridge: '🌉 过河拆桥', indulgence: '🎭 乐不思蜀', burn_bridge: '🌉 过河拆桥'
        };
        let result = 'tie';
        let stolenSkillText = '';
        let repeatMyTurn = false;
        if (myEv.score > opEv.score) {
          result = 'win';
          p.chips += 1;
          target.folded = true;
          target.hpSkillDone = true;
          delete this.hpPendingSkills[target.id];
          target.lastAction = '🥊 八角笼KO出局';
          const targetStolenCand = target.assignedSkillId || (Array.isArray(target.skillChoices) ? target.skillChoices.find(id => id !== 'true_man_1v1') : null);
          if (targetStolenCand && targetStolenCand !== 'true_man_1v1') {
            const stolenId = targetStolenCand;
            p.assignedSkillId = stolenId;
            p.hpSkillDone = false;
            p.skillUsedThisHand = false;
            repeatMyTurn = true;
            stolenSkillText = _SK_MAP[stolenId] || stolenId;
            if (stolenId === 'clairvoyance') {
              p.clairvoyanceCards = [{ label: '转牌', card: this.plannedBoard[3] }, { label: '河牌', card: this.plannedBoard[4] }];
              p.clairvoyanceIntel = this.players.filter(x => !x.eliminated && !x.folded && x.id !== p.id).map(x => ({ name: x.name, skillText: _SK_MAP[x.assignedSkillId] || '⚡ 超能力' }));
            } else if (stolenId === 'eggplant_possess') {
              p.eggplantHalfStake = true;
            } else if (stolenId === 'shared_fate') {
              p.sharedFatePeeks = this.players.filter(x => !x.eliminated && !x.folded && x.id !== p.id && x.cards && x.cards.length > 0).map(x => {
                const c = x.cards[crypto.randomInt(0, x.cards.length)];
                return { playerId: x.id, name: x.name, chips: x.chips, card: { rank: c.rank, suit: c.suit } };
              });
            }
          }
          p.lastAction = stolenSkillText ? `🥊 KO夺技(${stolenSkillText})` : '🥊 八角笼KO(+1HP)';
        } else if (myEv.score < opEv.score) {
          result = 'lose';
          p.folded = true;
          p.lastAction = '🥊 八角笼落败(弃牌)';
        } else {
          p.lastAction = '🥊 八角笼打平';
        }
        this.hpDuelFx = {
          active: true,
          octagon: true,
          id: `duel_${this.handNumber}_${p.id}_${Date.now()}`,
          attackerName: p.name,
          defenderName: target.name,
          attackerCards: (p.preSkillCards || p.cards || []).map(c => ({ rank: c.rank, suit: c.suit })),
          defenderCards: (target.preSkillCards || target.cards || []).map(c => ({ rank: c.rank, suit: c.suit })),
          flopCards: this.community.map(c => ({ rank: c.rank, suit: c.suit })),
          attackerHandName: myEv.name,
          defenderHandName: opEv.name,
          stolenSkillText,
          result
        };
        this.tableMessage = `🥊 八角笼死斗：${p.name} 点名挑战 ${target.name}！`;
        this.broadcastSfx(result === 'win' ? 'win' : 'boom');
        this.broadcastGameState();
        this.hpRevealTimerId = setTimeout(() => {
          this.hpDuelFx = null;
          if (repeatMyTurn && !p.folded) {
            const prevIdx = (playerIdx - 1 + this.players.length) % this.players.length;
            this.advanceHpSkillTurn(prevIdx);
          } else {
            this.advanceHpSkillTurn(playerIdx);
          }
        }, 3200);
        return;
      }
      this.advanceHpSkillTurn(playerIdx);
      return;
    }

    this.hpPendingSkills[p.id] = {
      action: 'use',
      retreat: msg.retreat !== undefined ? !!msg.retreat : true,
      replaceIdx: Number(msg.replaceIdx) || 0,
      targetRank: Number(msg.targetRank) || 14,
      targetSuit: msg.targetSuit || '♠',
      targetId: msg.targetId !== undefined ? Number(msg.targetId) : -1,
      brunoCards: Array.isArray(msg.brunoCards) ? msg.brunoCards : null,
      holmesChoices: Array.isArray(msg.holmesChoices) ? msg.holmesChoices : null,
      stealFaceUp: !!msg.stealFaceUp,
      myCardIdx: msg.myCardIdx !== undefined ? Number(msg.myCardIdx) : -1,
      boardIdx: msg.boardIdx !== undefined ? Number(msg.boardIdx) : 0,
      guessSuit: msg.guessSuit || '♠'
    };
    p.hpSkillDone = true;
    p.hpSkillOperating = false;
    // Stealth: do not hint pass_toll on lastAction differently
    p.lastAction = '✅ 技能已锁定';
    this.broadcastSfx('chips');
    this.advanceHpSkillTurn(playerIdx);
  }

  resolveHpSkillsAndShowdown() {
    if (this.aiTimerId) { clearTimeout(this.aiTimerId); this.aiTimerId = null; }
    if (this.autoNextHandId) { clearTimeout(this.autoNextHandId); this.autoNextHandId = null; }
    this.hpPhase = 'showdown';
    const logs = [];
    const entered = this.players.filter(p => !p.eliminated && p.hpSpentEntry > 0);
    const usedKeys = new Set();
    for (const c of this.plannedBoard) if (c) usedKeys.add(`${c.rank}${c.suit}`);
    for (const p of entered) for (const c of (p.cards || [])) if (c) usedKeys.add(`${c.rank}${c.suit}`);

    const activeBeforeSkills = entered.filter(p => !p.folded);

    // PASS 0A: 🧊 静水监狱 (Still Water Prison) — nullifies ALL skills on the table this hand!
    const stillWaterUser = activeBeforeSkills.find(p => p.assignedSkillId === 'still_water' && this.hpPendingSkills[p.id] && this.hpPendingSkills[p.id].action === 'use');
    if (stillWaterUser) {
      stillWaterUser.skillUsedThisHand = true;
      this.hpStillWaterActive = true;
      this.hpBloodBattleActive = false;
      this.hpBloodBattleCasterIds = [];
      this.hpRemovedBoardIndices = [];
      for (const p of entered) {
        p.eggplantHalfStake = false;
        p.eggplantFlop = [];
        p.reverseBombActive = false;
        p.sharedFateTargetId = null;
        p.passTollActive = false;
        p.scapegoatActive = false;
        p.heavenShiftArmed = false;
        p.indulgenceActive = false;
      }
      logs.push(`🧊${stillWaterUser.name}发动【静水监狱】！全场所有技能失效！`);
      this.broadcastToast(`🧊 ${stillWaterUser.name} 发动【静水监狱】！本手场上所有技能全部失效！`, 'sky');
    } else {
      // PASS 0B: Check 2-player shared_fate -> immediate 握手言和
      if (activeBeforeSkills.length === 2) {
        const sfUser = activeBeforeSkills.find(p => p.assignedSkillId === 'shared_fate' && this.hpPendingSkills[p.id] && this.hpPendingSkills[p.id].action === 'use' && (p.chips >= 1 || p.hpLastStand));
        if (sfUser) {
          for (const p of activeBeforeSkills) {
            p.chips += p.hpSpentEntry;
            p.bet = 0;
          }
          this.hpPot = 0;
          this.handOver = true;
          this.phase = 'showdown';
          this.tableMessage = `🤝 ${sfUser.name} 发动【一根绳蚂蚱】·仅剩两人触发「握手言和」！退回双方本手消耗血量，开启下一局`;
          this.broadcastToast(this.tableMessage, 'amber');
          this.broadcastGameState();
          this.autoNextHandId = setTimeout(() => this.startNewHand(), 3800);
          return;
        }
      }

      // PASS 1: Deduct skill cost & resolve all non-steal skills
      for (const p of entered) {
        if (p.folded) continue;
        const sub = this.hpPendingSkills[p.id];
        if (!sub || sub.action !== 'use') continue;
        const sk = p.assignedSkillId;
        const rawCost = this.getHpSkillCost(sk);
        const cost = p.hpLastStand ? 0 : rawCost;
        if (cost > 0) {
          if (p.chips < cost) continue;
          this.applyHpDelta(p, -cost);
          p.hpSpentSkill += cost;
        } else if (rawCost > 0 && p.hpLastStand) {
          logs.push(`⚔️${p.name}背水一战免费放技能`);
        }
        p.skillUsedThisHand = true;

        if (sk === 'surrender_half') {
          if (sub.retreat !== false) {
            p.folded = true;
            p.chips += p.hpSpentEntry;
            this.hpPot = Math.max(0, this.hpPot - p.hpSpentEntry);
            p.bet = 0;
            logs.push(`🏳️${p.name}投降撤退(退还1HP)`);
          } else {
            logs.push(`🏳️${p.name}选择硬刚到底`);
          }
        } else if (sk === 'clairvoyance') {
          logs.push(`🔭${p.name}发动透视眼窥视终局`);
        } else if (sk === 'eggplant_possess') {
          p.eggplantHalfStake = true;
        } else if (sk === 'blood_battle') {
          this.hpBloodBattleActive = true;
          if (!this.hpBloodBattleCasterIds.includes(p.id)) this.hpBloodBattleCasterIds.push(p.id);
          logs.push(`🩸${p.name}发动【血战到底】(发动者转牌免费)！`);
          this.broadcastToast(`🩸 ${p.name} 发动【血战到底】！转牌与河牌全员强制加压（发动者转牌免费）！`, 'rose');
        } else if (sk === 'pass_toll') {
          // Completely stealth — NO public log, NO toast, NO UI change!
          p.passTollActive = true;
          p.passTollCollected = 0;
        } else if (sk === 'lightning') {
          this.hpLightningActive = true;
          this.hpLightningCasterId = p.id;
          this.hpLightningHolderId = -1; // V25.4: starts on first actor of next round (Turn)!
          this.hpLightningStruck = false;
          logs.push(`⚡${p.name}挂上【闪电】！下轮首行动者起判黑桃2-9扣3HP！`);
          this.broadcastToast(`⚡ ${p.name} 挂上【闪电】！下轮首位行动者开始抽牌判定，劈中别人回 +3 HP！`, 'amber');
        } else if (sk === 'scapegoat') {
          p.scapegoatActive = true;
          logs.push(`🐐${p.name}发动【替罪羊】`);
        } else if (sk === 'indulgence') {
          p.indulgenceActive = true;
          logs.push(`🎭${p.name}发动【乐不思蜀】(0HP护盾)`);
          this.broadcastToast(`🎭 ${p.name} 发动【乐不思蜀】：本手加压与技能均 0 HP，不扣血也不回血！`, 'sky');
        } else if (sk === 'burn_bridge') {
          const bi = (Number.isInteger(sub.boardIdx) && sub.boardIdx >= 0 && sub.boardIdx < Math.min(3, this.plannedBoard.length)) ? sub.boardIdx : 0;
          const fc = this.plannedBoard[bi];
          if (fc) {
            if (!this.hpRemovedBoardIndices.includes(bi)) this.hpRemovedBoardIndices.push(bi);
            p.cards.push({ rank: fc.rank, suit: fc.suit, id: `bb_${this.handNumber}_${p.id}_${bi}` });
            logs.push(`🌉${p.name}过河拆桥抽走翻牌 ${RANK_LABELS[fc.rank]}${fc.suit}！`);
            this.broadcastToast(`🌉 ${p.name} 发动【过河拆桥】抽走翻牌【${RANK_LABELS[fc.rank]}${fc.suit}】归为己用，该公共牌对全场失效！`, 'amber');
          }
        } else if (sk === 'heaven_shift') {
          // V25.2 Reworked (0 HP): Arm Heaven Shift; triggers in showdown ONLY if user is NOT 1st place!
          p.heavenShiftArmed = true;
          logs.push(`🔄${p.name}蓄力【乾坤大挪移】`);
          this.broadcastToast(`🔄 ${p.name} 已蓄力【乾坤大挪移】（公示若非第1名将手牌替换转河牌重算）`, 'sky');
        } else if (sk === 'bruno_wild') {
          const reshaped = [];
          const brunoLocalUsed = new Set(this.plannedBoard.filter(Boolean).map(c => `${c.rank}${c.suit}`));
          const pickSafeSuit = (rank, prefSuit) => {
            if (!brunoLocalUsed.has(`${rank}${prefSuit}`)) return prefSuit;
            const alt = SUITS.find(su => !brunoLocalUsed.has(`${rank}${su}`));
            return alt || prefSuit;
          };
          if (Array.isArray(sub.brunoCards) && sub.brunoCards.length === 2) {
            for (let k = 0; k < 2; k++) {
              const bc = sub.brunoCards[k];
              const r = Math.max(2, Math.min(14, Number(bc.rank) || 14));
              const pref = SUITS.includes(bc.suit) ? bc.suit : '♠';
              const su = pickSafeSuit(r, pref);
              brunoLocalUsed.add(`${r}${su}`);
              reshaped.push({ rank: r, suit: su, id: `bruno_${this.handNumber}_${p.id}_${k}` });
            }
          } else {
            const pool4 = [];
            for (let k = 0; k < 4; k++) {
              const r = 2 + crypto.randomInt(0, 13);
              const pref = SUITS[crypto.randomInt(0, 4)];
              const su = pickSafeSuit(r, pref);
              brunoLocalUsed.add(`${r}${su}`);
              pool4.push({ rank: r, suit: su, id: `bruno_${this.handNumber}_${p.id}_${k}` });
            }
            const curFlop = (this.community || []).slice(0, 3);
            let bestPair = [pool4[0], pool4[1]], bestSc = -1;
            for (let i = 0; i < 4; i++) {
              for (let j = i + 1; j < 4; j++) {
                const ev = evaluateBestHand([pool4[i], pool4[j], ...curFlop]);
                if (ev && ev.score > bestSc) { bestSc = ev.score; bestPair = [pool4[i], pool4[j]]; }
              }
            }
            reshaped.push(bestPair[0], bestPair[1]);
          }
          p.cards = reshaped;
          logs.push(`🎰${p.name}布鲁诺4抽2重塑手牌`);
        } else if (sk === 'rub_card') {
          const repIdx = (sub.replaceIdx === 1 && p.cards.length > 1) ? 1 : 0;
          const rubUsed = new Set(this.plannedBoard.filter(Boolean).map(c => `${c.rank}${c.suit}`));
          p.cards.forEach((c, idx) => { if (c && idx !== repIdx) rubUsed.add(`${c.rank}${c.suit}`); });
          const pickRubSuit = (rank, prefSuit) => {
            if (!rubUsed.has(`${rank}${prefSuit}`)) return prefSuit;
            return SUITS.find(su => !rubUsed.has(`${rank}${su}`)) || prefSuit;
          };
          if (crypto.randomInt(0, 100) < 25) {
            const su = pickRubSuit(2, SUITS[crypto.randomInt(0, 4)]);
            p.cards[repIdx] = { rank: 2, suit: su, id: `rub2_${this.handNumber}_${p.id}` };
            logs.push(`🃏${p.name}搓牌搓糊变2！`);
          } else {
            const r = Math.max(2, Math.min(14, Number(sub.targetRank) || 14));
            const su = pickRubSuit(r, SUITS.includes(sub.targetSuit) ? sub.targetSuit : '♠');
            p.cards[repIdx] = { rank: r, suit: su, id: `rub_${this.handNumber}_${p.id}` };
            logs.push(`🃏${p.name}赌圣搓牌成功`);
          }
        } else if (sk === 'chocolate_shield') {
          const c3 = drawChocolateCard(this.deck, p.cards);
          if (c3) p.cards.push(c3);
          logs.push(`🍫${p.name}巧克力护体(+第3张牌)`);
        } else if (sk === 'holmes') {
          const guessSuit = SUITS.includes(sub.guessSuit) ? sub.guessSuit : (p.cards[0] ? p.cards[0].suit : '♠');
          const suitCnt = { '♠': 0, '♥': 0, '♦': 0, '♣': 0 };
          entered.filter(x => !x.folded).forEach(x => {
            (x.cards || []).forEach(c => { if (c && suitCnt[c.suit] !== undefined) suitCnt[c.suit]++; });
          });
          const maxCnt = Math.max(...Object.values(suitCnt));
          const topSuits = SUITS.filter(s => suitCnt[s] === maxCnt);
          if (suitCnt[guessSuit] === maxCnt) {
            if (!p.indulgenceActive) p.chips += 1;
            for (let ci = 0; ci < Math.min(2, p.cards.length); ci++) {
              p.cards[ci] = { ...p.cards[ci], suit: guessSuit };
            }
            logs.push(`🕵️${p.name}福尔摩斯猜中最多花色【${guessSuit}】(+1HP+手牌变色)`);
            this.broadcastToast(`🕵️ ${p.name} 福尔摩斯猜中场上最多花色【${guessSuit}】！回血 +1 HP 并将两张手牌全部变为【${guessSuit}】！`, 'emerald');
          } else {
            logs.push(`🕵️${p.name}福尔摩斯猜【${guessSuit}】未中(最多:${topSuits.join('/')})`);
            this.broadcastToast(`🕵️ ${p.name} 福尔摩斯猜【${guessSuit}】未中（场上最多花色为 ${topSuits.join('/')}）`, 'sky');
          }
        } else if (sk === 'reverse_bomb') {
          p.reverseBombActive = true;
          logs.push(`💣${p.name}引爆倒转乾坤`);
        } else if (sk === 'shared_fate') {
          const opps = entered.filter(x => x.id !== p.id && !x.folded);
          const t = opps.find(x => x.id === sub.targetId) || opps[0];
          if (t) {
            p.sharedFateTargetId = t.id;
            logs.push(`🦗${p.name}绑定${t.name}命运共享`);
          }
        }
      }

      // PASS 1.5 (PASSIVE): 🍆 茄子附体 — auto-triggers for any non-folded bearer (unless canceled by 静水监狱)
      // Deals a private 4-card flop (p.eggplantFlop); auto-presses Turn & River; showdown uses own hole + 4 private flop + public Turn & River + pairwise +/-1 HP!
      for (const p of entered) {
        if (p.folded || !p.eggplantHalfStake) continue;
        p.skillUsedThisHand = true;
        const privFlop = [];
        for (let k = 0; k < 4 && this.deck.length > 0; k++) {
          privFlop.push(this.deck.pop());
        }
        p.eggplantFlop = privFlop;
        const fStr = privFlop.map(c => `${RANK_LABELS[c.rank]}${c.suit}`).join(' ');
        logs.push(`🍆${p.name}被动触发【茄子附体】获4张专属翻牌(${fStr})，转河自动加压+全员单挑比牌！`);
        this.broadcastToast(`🍆 ${p.name} 被【茄子附体】！获得4张专属翻牌，转河每轮自动加压，终局额外与全员逐一比牌 ±1 HP！`, 'purple');
      }

      // PASS 2: 🤏 顺手牵羊 resolves LAST (steal 1 random card without returning; once per hand; guard target >=2 cards)
      for (const p of entered) {
        if (p.folded || p._stealSwapDone) continue;
        const sub = this.hpPendingSkills[p.id];
        if (!sub || sub.action !== 'use' || p.assignedSkillId !== 'steal_swap' || !p.skillUsedThisHand) continue;
        const opps = entered.filter(x => x.id !== p.id && !x.folded && x.cards.length >= 2);
        const t = opps.find(x => x.id === sub.targetId) || opps[0];
        if (t) {
          const tIdx = crypto.randomInt(0, t.cards.length);
          const [stolenCard] = t.cards.splice(tIdx, 1);
          if (stolenCard) {
            p.cards.push(stolenCard);
            p._stealSwapDone = true;
            logs.push(`🤏${p.name}顺手牵羊直接偷走${t.name} 1张手牌(不归还)！`);
            this.broadcastToast(`🤏 ${p.name} 发动【顺手牵羊】直接偷走了 ${t.name} 的 1 张手牌（不还回去）！`, 'purple');
          }
        }
      }
    }

    // 3. Deal Turn (4th card) -> Enter Turn Betting Round ('turn_bet')!
    this.community = this.plannedBoard.slice(0, 4);
    this.phase = 'turn';
    this.hpRankingReveal = null;
    this._hpSkillLogs = logs;
    this._hpUsedKeys = usedKeys;
    this.broadcastSfx('deal');

    const turnContenders = entered.filter(p => !p.folded);
    if (turnContenders.length >= 2) {
      this.startHpBetRound('turn_bet');
      return;
    }
    this.community = [...this.plannedBoard];
    this.phase = 'river';
    this.startHpFinalRevealAndRanking();
  }

  startHpBetRound(roundPhase) {
    this.hpPhase = roundPhase;
    this.hpRiverRaised = false;
    this.hpRiverRaiserId = -1;
    this.hpRoundPressers = new Set();
    this.hpRoundScapegoatUsers = [];
    for (const p of this.players) {
      p.hpRiverActed = p.eliminated || p.folded || p.hpSpentEntry <= 0;
    }
    // If lightning is active and unassigned (-1, new Turn start) or holder folded -> assign to first actor clockwise from dealer!
    if (this.hpLightningActive) {
      const h = this.hpLightningHolderId >= 0 ? this.players[this.hpLightningHolderId] : null;
      if (!h || h.eliminated || h.folded) {
        const firstIdx = this.findNextHpActor(this.dealerIdx, roundPhase);
        this.hpLightningHolderId = firstIdx >= 0 ? this.players[firstIdx].id : -1;
      }
    }
    this.advanceHpRiverTurn(this.dealerIdx);
  }

  resolveHpRoundScapegoats() {
    if (!Array.isArray(this.hpRoundScapegoatUsers) || this.hpRoundScapegoatUsers.length === 0) return;
    const pressers = [...(this.hpRoundPressers || [])];
    for (const holderId of this.hpRoundScapegoatUsers) {
      const holder = this.players[holderId];
      const candidates = pressers.filter(id => id !== holderId && this.players[id] && !this.players[id].eliminated);
      if (candidates.length > 0) {
        const victimId = candidates[crypto.randomInt(0, candidates.length)];
        const victim = this.players[victimId];
        const pay = (victim.hpLastStand || victim.indulgenceActive) ? 0 : 1;
        if (pay > 0) {
          this.applyHpDelta(victim, -pay);
          victim.bet += pay;
          victim.totalContributed += pay;
          this.hpPot += pay;
        }
        const msg = `🐐 替罪羊生效！【${holder.name}】本轮加压的 1 HP 由【${victim.name}】随机替罪承担！`;
        this._hpSkillLogs = this._hpSkillLogs || [];
        this._hpSkillLogs.push(msg);
        this.broadcastToast(msg, 'amber');
      }
    }
    this.hpRoundScapegoatUsers = [];
  }

  runLightningCheckForActor(cur, onDone) {
    if (!this.hpLightningActive || this.hpLightningHolderId !== cur.id) {
      if (onDone) onDone();
      return;
    }
    const drawSuit = SUITS[crypto.randomInt(0, 4)];
    const drawRank = 2 + crypto.randomInt(0, 13);
    const hit = (drawSuit === '♠' && drawRank >= 2 && drawRank <= 9);
    let nextHolderName = '';
    let casterHealName = '';
    let immuneIndulgence = false;
    if (hit) {
      this.hpLightningActive = false;
      this.hpLightningStruck = true;
      this.hpLightningHolderId = -1;
      if (cur.indulgenceActive) {
        immuneIndulgence = true;
      } else {
        this.applyHpDelta(cur, -3);
        if (this.hpLightningCasterId >= 0 && this.hpLightningCasterId !== cur.id) {
          const caster = this.players[this.hpLightningCasterId];
          if (caster && !caster.eliminated && !caster.indulgenceActive) {
            caster.chips += 3;
            casterHealName = caster.name;
          }
        }
      }
      const healTxt = casterHealName ? `，施法者【${casterHealName}】回血 +3 HP！` : '！';
      const msg = immuneIndulgence
        ? `⚡ 闪电劈中【${cur.name}】但被【乐不思蜀】免疫，扣除 0 HP！`
        : `⚡ 闪电劈中！【${cur.name}】判定抽出 ${drawSuit}${RANK_LABELS[drawRank]}（黑桃2-9），直接扣除 3 HP${healTxt}`;
      this._hpSkillLogs = this._hpSkillLogs || [];
      this._hpSkillLogs.push(msg);
      this.broadcastSfx('boom');
    } else {
      const nextT = this.findNextLightningTarget(cur.id);
      this.hpLightningHolderId = nextT ? nextT.id : -1;
      nextHolderName = nextT ? nextT.name : '下一位';
      this.broadcastSfx('deal');
    }
    this.hpLightningFx = {
      active: true,
      id: `lt_${this.handNumber}_${cur.id}_${Date.now()}`,
      targetName: cur.name,
      card: { rank: drawRank, suit: drawSuit },
      hit,
      hpAfter: cur.chips,
      nextHolderName,
      casterHealName,
      immuneIndulgence
    };
    this.tableMessage = hit
      ? `⚡ 闪电劈中！【${cur.name}】抽出 ${drawSuit}${RANK_LABELS[drawRank]}，扣除 3 HP！`
      : `⚡ 闪电判定：【${cur.name}】抽出 ${drawSuit}${RANK_LABELS[drawRank]}，安全过关！`;
    this.broadcastGameState();
    this.hpRevealTimerId = setTimeout(() => {
      this.hpLightningFx = null;
      if (onDone) onDone();
    }, 2400);
  }

  advanceHpRiverTurn(afterIdx) {
    if ((this.hpPhase !== 'turn_bet' && this.hpPhase !== 'river_bet') || this.handOver) return;
    if (this.aiTimerId) { clearTimeout(this.aiTimerId); this.aiTimerId = null; }
    const aliveContenders = this.players.filter(p => !p.eliminated && !p.folded && p.hpSpentEntry > 0);
    if (aliveContenders.length <= 1) {
      this.resolveHpRoundScapegoats();
      this.turnIdx = -1;
      if (aliveContenders.length === 1) {
        this._hpSkillLogs.push(`😈 ${aliveContenders[0].name} 加压逼退全场！`);
      }
      this.community = [...this.plannedBoard];
      this.phase = 'river';
      this.startHpFinalRevealAndRanking();
      return;
    }
    const nextIdx = this.findNextHpActor(afterIdx, this.hpPhase);
    if (nextIdx === -1) {
      this.resolveHpRoundScapegoats();
      this.turnIdx = -1;
      if (this.hpPhase === 'turn_bet') {
        // Move to River (5th card) betting round!
        this.community = [...this.plannedBoard];
        this.phase = 'river';
        this.broadcastSfx('deal');
        this.startHpBetRound('river_bet');
      } else {
        this.startHpFinalRevealAndRanking();
      }
      return;
    }
    const cur = this.players[nextIdx];
    const proceedTurn = () => {
      if ((this.hpPhase !== 'turn_bet' && this.hpPhase !== 'river_bet') || this.handOver) return;
      this.turnIdx = nextIdx;
      this.hpPhaseSecondsLeft = 20;
      const streetName = this.hpPhase === 'turn_bet' ? '转牌' : '河牌';
      if (cur.eggplantHalfStake) {
        this.tableMessage = `🍆 【茄子附体】${cur.name} 彻底上头！${streetName}自动无脑${this.hpRiverRaised ? '跟压' : '加压'}...`;
      } else if (this.hpBloodBattleActive) {
        this.tableMessage = `🩸 【血战到底】${streetName}强制加压！轮到【${cur.name}】必须加压/跟压（禁过禁弃）`;
      } else {
        this.tableMessage = this.hpRiverRaised
          ? `🩸 ${streetName}血战加压中！轮到【${cur.name}】决定：跟压 (-1 HP) 或 弃牌止损`
          : `🃏 ${streetName}已发！轮到【${cur.name}】决定：过牌 / 加压 (-1 HP) / 弃牌`;
      }
      this.broadcastGameState();

      if (cur.eggplantHalfStake) {
        this.aiTimerId = setTimeout(() => {
          if ((this.hpPhase !== 'turn_bet' && this.hpPhase !== 'river_bet') || this.handOver || this.turnIdx !== nextIdx) return;
          this.handleHpRiverAction(nextIdx, this.hpRiverRaised ? 'call' : 'raise');
        }, 750);
      } else if (cur.isAI || cur.disconnected) {
        this.aiTimerId = setTimeout(() => {
          if ((this.hpPhase !== 'turn_bet' && this.hpPhase !== 'river_bet') || this.handOver || this.turnIdx !== nextIdx) return;
          if (this.hpBloodBattleActive) {
            this.handleHpRiverAction(nextIdx, this.hpRiverRaised ? 'call' : 'raise');
            return;
          }
          const isRevNow = this.players.filter(x => !x.eliminated && x.hpSpentEntry > 0 && x.reverseBombActive).length % 2 === 1;
          const ev = evaluatePlayerShowdownHand(cur.cards, this.community, isRevNow, this.hpRemovedBoardIndices);
          if (this.hpRiverRaised) {
            const callOk = cur.hpLastStand || cur.chips === 0 || (isRevNow ? ev.category <= 1 : ev.category >= 1) || Math.random() < 0.35;
            this.handleHpRiverAction(nextIdx, callOk ? 'call' : 'fold');
          } else {
            const strongHand = isRevNow ? (ev.category === 0) : (ev.category >= 2);
            if ((cur.hpLastStand || cur.chips >= 1) && (strongHand || Math.random() < 0.22)) this.handleHpRiverAction(nextIdx, 'raise');
            else this.handleHpRiverAction(nextIdx, 'check');
          }
        }, 850);
      }
    };
    this.runLightningCheckForActor(cur, proceedTurn);
    return;
  }

  handleHpRiverAction(playerIdx, choice) {
    if ((this.hpPhase !== 'turn_bet' && this.hpPhase !== 'river_bet') || this.handOver || playerIdx !== this.turnIdx) return;
    const p = this.players[playerIdx];
    if (!p || p.eliminated || p.folded || p.hpRiverActed) return;
    if (this.aiTimerId) { clearTimeout(this.aiTimerId); this.aiTimerId = null; }

    // 🩸 血战到底 / 🍆 茄子附体: strictly forbid fold & check!
    if ((this.hpBloodBattleActive || p.eggplantHalfStake) && (choice === 'fold' || choice === 'check')) {
      choice = this.hpRiverRaised ? 'call' : 'raise';
    }

    const streetName = this.hpPhase === 'turn_bet' ? '转牌' : '河牌';

    if (choice === 'fold') {
      p.folded = true;
      p.hpRiverActed = true;
      p.lastAction = `🏳️ ${streetName}弃牌`;
      this.broadcastSfx('fold');
      this.advanceHpRiverTurn(playerIdx);
      return;
    }

    const bloodTurnFree = (this.hpPhase === 'turn_bet' && this.hpBloodBattleActive && this.hpBloodBattleCasterIds.includes(p.id));
    if (!this.hpRiverRaised && choice === 'raise' && (p.hpLastStand || p.chips >= 1 || p.scapegoatActive || p.indulgenceActive || bloodTurnFree)) {
      this.hpRoundPressers.add(p.id);
      if (p.indulgenceActive) {
        p.lastAction = `🎭 ${streetName}乐不思蜀加压(0HP)`;
      } else if (bloodTurnFree) {
        p.lastAction = `🩸 血战转牌免费加压(0HP)`;
      } else if (p.scapegoatActive && !p.hpLastStand) {
        this.hpRoundScapegoatUsers.push(p.id);
        p.lastAction = `🩸 ${streetName}加压`;
      } else if (!p.hpLastStand && p.chips >= 1) {
        this.applyHpDelta(p, -1);
        p.bet += 1;
        p.totalContributed += 1;
        this.hpPot += 1;
        p.lastAction = p.hpLastStand ? `⚔️ 背水加压(-1HP)` : `🩸 ${streetName}加压(-1HP)`;
      } else {
        p.lastAction = `⚔️ 背水加压(0HP)`;
      }
      this.hpRiverRaised = true;
      this.hpRiverRaiserId = p.id;
      for (const other of this.players) {
        if (!other.eliminated && !other.folded && other.hpSpentEntry > 0) {
          other.hpRiverActed = (other.id === p.id);
        }
      }
      this.broadcastToast(`🩸 ${p.name} ${streetName}加压 +1 HP！其余玩家需跟压或弃牌！`, 'rose');
      this.broadcastSfx('chips');
      this.advanceHpRiverTurn(playerIdx);
      return;
    }

    if (this.hpRiverRaised && choice === 'call') {
      this.hpRoundPressers.add(p.id);
      if (p.indulgenceActive) {
        p.lastAction = `🎭 ${streetName}乐不思蜀跟压(0HP)`;
      } else if (bloodTurnFree) {
        p.lastAction = `🩸 血战转牌免费跟压(0HP)`;
      } else if (p.scapegoatActive && !p.hpLastStand) {
        this.hpRoundScapegoatUsers.push(p.id);
        p.lastAction = `🩸 ${streetName}跟压`;
      } else if (!p.hpLastStand && p.chips >= 1) {
        this.applyHpDelta(p, -1);
        p.bet += 1;
        p.totalContributed += 1;
        this.hpPot += 1;
        p.lastAction = p.hpLastStand ? `⚔️ 背水跟压(-1HP)` : `🩸 ${streetName}跟压(-1HP)`;
      } else {
        p.lastAction = '⚔️ 背水跟到底(0HP)';
      }
      p.hpRiverActed = true;
      this.broadcastSfx('chips');
      this.advanceHpRiverTurn(playerIdx);
      return;
    }

    // Check (过牌) — Stealth 💸 过路费 trigger!
    p.hpRiverActed = true;
    p.lastAction = `✋ ${streetName}过牌`;
    for (const holder of this.players) {
      if (holder.id === p.id || !holder.passTollActive || (holder.passTollCollected || 0) >= 3) continue;
      if (!p.hpLastStand && !p.indulgenceActive && !holder.indulgenceActive && p.chips >= 1) {
        this.applyHpDelta(p, -1);
        holder.chips += 1;
        holder.passTollCollected = (holder.passTollCollected || 0) + 1;
        // Private notification ONLY to payer and holder (NO public broadcast!)
        const payerWs = this.getWsByPlayerId ? this.getWsByPlayerId(p.id) : null;
        if (payerWs) this.sendTo(payerWs, { type: 'toast', message: '💸 你过牌时被暗中扣除了 1 HP 过路费！（是否告知他人由你决定）', color: 'amber' });
        const holderWs = this.getWsByPlayerId ? this.getWsByPlayerId(holder.id) : null;
        if (holderWs) this.sendTo(holderWs, { type: 'toast', message: `💸 过路费暗中入账 +1 HP（累计 ${holder.passTollCollected}/3 HP）`, color: 'emerald' });
      }
    }
    this.broadcastSfx('check');
    this.advanceHpRiverTurn(playerIdx);
  }

  startHpFinalRevealAndRanking() {
    const logs = this._hpSkillLogs || [];
    const entered = this.players.filter(p => !p.eliminated && p.hpSpentEntry > 0);

    this.hpLightningActive = false;
    this.hpLightningHolderId = -1;

    this.hpPhase = 'final_reveal';
    this.hpRankingReveal = null;

    const SKILL_LABEL_MAP = {
      true_man_1v1: { icon: '🥊', name: '真男人1V1' },
      clairvoyance: { icon: '🔭', name: '透视眼' },
      eggplant_possess: { icon: '🍆', name: '茄子附体' },
      surrender_half: { icon: '🏳️', name: '投降输一半' },
      bruno_wild: { icon: '🎰', name: '变身布鲁诺' },
      reverse_bomb: { icon: '💣', name: '倒转乾坤' },
      shared_fate: { icon: '🦗', name: '一根绳蚂蚱' },
      holmes: { icon: '🕵️', name: '福尔摩斯' },
      steal_swap: { icon: '🤏', name: '顺手牵羊' },
      rub_card: { icon: '🃏', name: '赌圣搓牌' },
      chocolate_shield: { icon: '🍫', name: '巧克力护体' },
      heaven_shift: { icon: '🔄', name: '乾坤大挪移' },
      blood_battle: { icon: '🩸', name: '血战到底' },
      still_water: { icon: '🧊', name: '静水监狱' },
      pass_toll: { icon: '💸', name: '过路费' },
      peace_dove: { icon: '🕊️', name: '和平鸽' },
      lightning: { icon: '⚡', name: '闪电' },
      scapegoat: { icon: '🐐', name: '替罪羊' },
      indulgence: { icon: '🎭', name: '乐不思蜀' },
      burn_bridge: { icon: '🌉', name: '过河拆桥' }
    };

    const contenders = entered.filter(p => !p.folded);
    if (contenders.length === 0) {
      this.handOver = true;
      this.phase = 'showdown';
      this.hpPhase = 'showdown';
      this.hpPot = 0;
      this.tableMessage = logs.join(' ｜ ') || '本手无人进入比牌，开启下一手';
      this.broadcastGameState();
      this.autoNextHandId = setTimeout(() => this.startNewHand(), 2400);
      return;
    }

    this.tableMessage = '🃏 5张公共牌已全部发出！全员查看终局牌面（2秒后按排名依次亮牌）...';
    this.broadcastGameState();

    this.hpRevealTimerId = setTimeout(() => {
      if (this.tournamentOver) return;

      if (contenders.length === 1) {
        const w = contenders[0];
        const sk = SKILL_LABEL_MAP[w.assignedSkillId] || { icon: '⚡', name: '无技能' };
        const wBoard = (w.eggplantHalfStake && Array.isArray(w.eggplantFlop) && w.eggplantFlop.length === 4 && this.community.length >= 5)
          ? [...w.eggplantFlop, this.community[3], this.community[4]]
          : this.community;
        const ev = evaluatePlayerShowdownHand(w.cards, wBoard, false, (w.eggplantHalfStake && w.eggplantFlop.length === 4) ? null : this.hpRemovedBoardIndices);
        const wPotGain = w.indulgenceActive ? Math.ceil(this.hpPot / 2) : this.hpPot;
        const wEggBonus = 0;
        this.hpPhase = 'ranking';
        this.hpRankingReveal = {
          active: true,
          isReversed: false,
          currentIndex: 0,
          total: 1,
          item: {
            rank: 1,
            total: 1,
            playerId: w.id,
            name: w.name,
            cards: (w.cards || []).map(c => ({ rank: c.rank, suit: c.suit })),
            best5: (ev.best5 || [...(w.cards || []), ...this.community].slice(0, 5)).map(c => ({
              rank: c.rank,
              suit: c.suit,
              fromHole: (w.cards || []).some(hc => hc && hc.rank === c.rank && hc.suit === c.suit)
            })),
            skillId: w.assignedSkillId,
            skillIcon: sk.icon,
            skillName: sk.name,
            handName: ev.name || '独享底池',
            isWinner: true,
            hpPot: this.hpPot,
            hpNetDelta: (w.chips + wPotGain + wEggBonus + (w.hpSpentSkill || 0)) - (w._handStartChips ?? w.chips),
            hpAfter: Math.max(0, w.chips + wPotGain + wEggBonus + (w.hpSpentSkill || 0))
          }
        };
        this.tableMessage = `👑 第 1 名：${w.name}（${sk.icon}${sk.name}）独享底池 +${this.hpPot} HP！`;
        this.broadcastSfx('win');
        this.broadcastGameState();

        this.hpRevealTimerId = setTimeout(() => {
          this.hpRankingReveal = null;
          this.phase = 'showdown';
          this.handOver = true;
          this.hpPhase = 'showdown';
          w.chips += wPotGain;
          if (w.indulgenceActive) logs.push(`🎭${w.name}乐不思蜀仅拿底池一半(+${wPotGain}HP)`);
          if (w.eggplantHalfStake) {
            this.broadcastAll({ type: 'eggplantWinFx', winnerName: w.name });
          }
          if (w.hpSpentSkill > 0) {
            w.chips += w.hpSpentSkill;
            logs.push(`⚡${w.name}获胜返还技能消耗+${w.hpSpentSkill}HP`);
          }
          w.stats.wins++;
          this.winnerIds = [w.id];
          logs.push(`🏆 ${w.name} 独享底池 +${wPotGain} HP`);
          this.hpPot = 0;
          this.tableMessage = logs.join(' ｜ ');
          this.finalizeHpPostShowdown();
        }, 2400);
        return;
      }

      const revCnt = entered.filter(p => p.reverseBombActive).length;
      const isReversed = revCnt % 2 === 1;
      if (isReversed) logs.push(`💣倒转乾坤(×${revCnt})比小决胜`);
      else if (revCnt >= 2) logs.push(`💣倒转乾坤(×${revCnt})负负得正比大`);

      const evalContenders = (brd) => {
        const map = {};
        let best = isReversed ? Infinity : -1;
        let ws = [];
        for (const p of contenders) {
          const useEggBoard = !!(p.eggplantHalfStake && Array.isArray(p.eggplantFlop) && p.eggplantFlop.length === 4 && brd.length >= 5);
          const pBoard = useEggBoard ? [...p.eggplantFlop, brd[3], brd[4]] : brd;
          const ev = evaluatePlayerShowdownHand(p.cards, pBoard, isReversed, useEggBoard ? null : this.hpRemovedBoardIndices);
          map[p.id] = ev;
          if (isReversed ? ev.score < best : ev.score > best) { best = ev.score; ws = [p.id]; }
          else if (ev.score === best) ws.push(p.id);
        }
        return { map, ws };
      };

      const computeRankingAndProjection = (resObj, isFinalPass) => {
        const winIds = resObj.ws;
        const worstToBest = [...contenders].sort((a, b) => {
          const sa = resObj.map[a.id].score;
          const sb = resObj.map[b.id].score;
          return isReversed ? (sb - sa) : (sa - sb);
        });
        const bestToWorst = [...worstToBest].reverse();
        const rankMap = {};
        bestToWorst.forEach((p, idx) => {
          if (idx > 0 && resObj.map[p.id].score === resObj.map[bestToWorst[idx - 1].id].score) {
            rankMap[p.id] = rankMap[bestToWorst[idx - 1].id];
          } else {
            rankMap[p.id] = idx + 1;
          }
        });

        const projSettle = {};
        for (const p of contenders) projSettle[p.id] = 0;
        const projShare = Math.floor(this.hpPot / winIds.length);
        let projRem = this.hpPot - projShare * winIds.length;
        for (const wid of winIds) {
          const baseGain = projShare + (projRem > 0 ? 1 : 0);
          if (projRem > 0) projRem--;
          const rawGain = this.players[wid].indulgenceActive ? Math.ceil(baseGain / 2) : baseGain;
          const binders = contenders.filter(x => x.id !== wid && x.sharedFateTargetId === wid);
          if (binders.length > 0) {
            const splitGain = Math.ceil(rawGain / (1 + binders.length));
            projSettle[wid] += splitGain + (this.players[wid].hpSpentSkill || 0);
            for (const b of binders) projSettle[b.id] += splitGain;
          } else {
            projSettle[wid] += rawGain + (this.players[wid].hpSpentSkill || 0);
          }
        }
        // V25.6: 🍆 茄子附体 pairwise +/-1 HP showdown side-bet (respects isReversed & indulgenceActive; deduplicates double-eggplant)
        for (const p of contenders) {
          if (!p.eggplantHalfStake) continue;
          const mySc = resObj.map[p.id].score;
          for (const o of contenders) {
            if (o.id === p.id) continue;
            if (o.eggplantHalfStake && o.id < p.id) continue;
            if (o.indulgenceActive || p.indulgenceActive) continue;
            const opSc = resObj.map[o.id].score;
            if (mySc === opSc) continue;
            const pBeatsO = isReversed ? (mySc < opSc) : (mySc > opSc);
            if (pBeatsO) { projSettle[o.id] -= 1; projSettle[p.id] += 1; }
            else { projSettle[p.id] -= 1; projSettle[o.id] += 1; }
          }
        }

        const revealItems = worstToBest.map(p => {
          const sk = SKILL_LABEL_MAP[p.assignedSkillId] || { icon: '⚡', name: '无技能' };
          const ev = resObj.map[p.id];
          const b5 = (ev && Array.isArray(ev.best5) && ev.best5.length === 5)
            ? ev.best5
            : [...(p.cards || []), ...this.community].slice(0, 5);
          const finalHp = p.chips + (projSettle[p.id] || 0);
          const netDelta = finalHp - (p._handStartChips ?? p.chips);
          return {
            rank: rankMap[p.id],
            total: contenders.length,
            playerId: p.id,
            name: p.name,
            cards: (p.cards || []).map(c => ({ rank: c.rank, suit: c.suit })),
            best5: b5.map(c => ({
              rank: c.rank,
              suit: c.suit,
              fromHole: (p.cards || []).some(hc => hc && hc.rank === c.rank && hc.suit === c.suit)
            })),
            skillId: p.assignedSkillId,
            skillIcon: sk.icon,
            skillName: sk.name,
            handName: ev ? ev.name : '比牌',
            isWinner: winIds.includes(p.id),
            hpPot: this.hpPot,
            hpNetDelta: netDelta,
            hpAfter: Math.max(0, finalHp),
            isPreShift: !isFinalPass
          };
        });
        return { winIds, revealItems };
      };

      const settleFinalShowdown = (finalRes, finalWinIds) => {
        this.hpRankingReveal = null;
        this.hpShowdownFx = null;
        this.phase = 'showdown';
        this.handOver = true;
        this.hpPhase = 'showdown';

        const share = Math.floor(this.hpPot / finalWinIds.length);
        let rem = this.hpPot - share * finalWinIds.length;
        this.winningCardIds = new Set();
        for (const wid of finalWinIds) {
          const baseGain = share + (rem > 0 ? 1 : 0);
          if (rem > 0) rem--;
          const wp = this.players[wid];
          const rawGain = wp.indulgenceActive ? Math.ceil(baseGain / 2) : baseGain;
          if (wp.indulgenceActive) logs.push(`🎭${wp.name}乐不思蜀拿底池一半(+${rawGain}HP)`);
          const binders = contenders.filter(x => x.id !== wid && x.sharedFateTargetId === wid);
          if (binders.length > 0) {
            const splitGain = Math.ceil(rawGain / (1 + binders.length));
            wp.chips += splitGain;
            for (const b of binders) {
              b.chips += splitGain;
              logs.push(`🦗${b.name}与${wp.name}平分获胜血量(各+${splitGain}HP)`);
            }
          } else {
            wp.chips += rawGain;
          }
          if (wp.hpSpentSkill > 0) {
            wp.chips += wp.hpSpentSkill;
            logs.push(`⚡${wp.name}获胜返还技能+${wp.hpSpentSkill}HP`);
          }
          wp.stats.wins++;
          wp.stats.sdWins++;
          (finalRes.map[wid].best5 || []).forEach(c => c && c.id && this.winningCardIds.add(c.id));
        }
        this.winnerIds = [...finalWinIds];
        const winNames = finalWinIds.map(id => this.players[id].name).join('、');
        logs.push(`🏆 ${winNames}(${finalRes.map[finalWinIds[0]].name}) 赢走 ${this.hpPot} HP`);

        for (const p of contenders) {
          if (!p.eggplantHalfStake) continue;
          const mySc = finalRes.map[p.id].score;
          let eggGain = 0, eggPay = 0;
          for (const o of contenders) {
            if (o.id === p.id) continue;
            if (o.eggplantHalfStake && o.id < p.id) continue;
            if (o.indulgenceActive || p.indulgenceActive) continue;
            const opSc = finalRes.map[o.id].score;
            if (mySc === opSc) continue;
            const pBeatsO = isReversed ? (mySc < opSc) : (mySc > opSc);
            if (pBeatsO) { o.chips -= 1; p.chips += 1; eggGain++; }
            else { p.chips -= 1; o.chips += 1; eggPay++; }
          }
          if (eggGain > 0 || eggPay > 0) {
            logs.push(`🍆${p.name}茄子单挑比牌：吸+${eggGain}HP / 赔-${eggPay}HP`);
          }
          if (finalWinIds.includes(p.id) || eggGain > eggPay) {
            this.broadcastAll({ type: 'eggplantWinFx', winnerName: p.name });
          }
        }

        this.hpPot = 0;
        this.tableMessage = logs.join(' ｜ ');
        this.finalizeHandLog(this.tableMessage);
        this.broadcastSfx('win');
        this.finalizeHpPostShowdown();
      };

      const runRevealSequence = (revealItems, roundTag, isPreShift, onComplete) => {
        let stepIdx = 0;
        const showNextRank = () => {
          if (this.tournamentOver) return;
          if (stepIdx >= revealItems.length) {
            if (onComplete) onComplete();
            return;
          }
          const item = revealItems[stepIdx];
          this.hpPhase = 'ranking';
          this.hpRankingReveal = {
            active: true,
            isReversed,
            roundTag,
            isPreShift,
            currentIndex: stepIdx,
            total: revealItems.length,
            item
          };
          const prefix = isPreShift ? '📋 初次公示 · ' : (roundTag === 'post_shift' ? '🌀 重算公示 · ' : '');
          this.tableMessage = item.isWinner
            ? `${prefix}👑 第 ${item.rank} 名：${item.name}（${item.handName} · ${item.skillIcon}${item.skillName}）`
            : `${prefix}🎖️ 第 ${item.rank} 名：${item.name}（${item.handName} · ${item.skillIcon}${item.skillName}）`;
          this.broadcastSfx(item.isWinner ? 'win' : 'deal');
          this.broadcastGameState();

          const holdMs = isPreShift ? (item.isWinner ? 1900 : 1450) : (item.isWinner ? 2800 : 2200);
          stepIdx++;
          this.hpRevealTimerId = setTimeout(showNextRank, holdMs);
        };
        showNextRank();
      };

      const startShowdownFlow = () => {
        if (this.tournamentOver) return;
        this.hpShowdownFx = null;
        const initRes = evalContenders(this.community);
        const triggeredShifters = contenders.filter(p => p.heavenShiftArmed && !initRes.ws.includes(p.id) && p.cards.length >= 2 && this.community.length >= 5);

        if (triggeredShifters.length === 0) {
          contenders.filter(p => p.heavenShiftArmed && initRes.ws.includes(p.id)).forEach(p => {
            logs.push(`🔄${p.name}已是第1名，无需触发乾坤大挪移`);
          });
          const { winIds, revealItems } = computeRankingAndProjection(initRes, true);
          runRevealSequence(revealItems, 'final', false, () => settleFinalShowdown(initRes, winIds));
          return;
        }

        // Pass 1: Initial Reveal -> Vortex Animation -> Swap Hole Cards with Turn & River -> Recalculate & Final Reveal!
        const pass1 = computeRankingAndProjection(initRes, false);
        runRevealSequence(pass1.revealItems, 'pre_shift', true, () => {
          if (this.tournamentOver) return;
          this.hpRankingReveal = null;
          const swaps = [];
          for (const sh of triggeredShifters) {
            const oldH0 = sh.cards[0];
            const oldH1 = sh.cards[1];
            const oldT = this.community[3];
            const oldR = this.community[4];
            sh.cards[0] = oldT;
            sh.cards[1] = oldR;
            this.community[3] = oldH0;
            this.community[4] = oldH1;
            if (this.plannedBoard.length >= 5) {
              this.plannedBoard[3] = oldH0;
              this.plannedBoard[4] = oldH1;
            }
            swaps.push({
              name: sh.name,
              oldHole: [{ rank: oldH0.rank, suit: oldH0.suit }, { rank: oldH1.rank, suit: oldH1.suit }],
              newHole: [{ rank: oldT.rank, suit: oldT.suit }, { rank: oldR.rank, suit: oldR.suit }]
            });
            logs.push(`🌀${sh.name}非第1名触发【乾坤大挪移】手牌与转河牌互换重算！`);
          }
          const shNames = triggeredShifters.map(x => x.name).join('、');
          this.hpShowdownFx = {
            active: true,
            type: 'heaven_shift',
            id: `hs_${this.handNumber}_${Date.now()}`,
            title: '🌀 乾坤大挪移！时空漩涡启动！',
            subtitle: `【${shNames}】初次公示未获第 1 名！两张手牌与转牌、河牌互换，重新计算并公示！`,
            swaps
          };
          this.tableMessage = `🌀 【${shNames}】发动【乾坤大挪移】漩涡互换手牌与转河牌，重新结算！`;
          this.broadcastSfx('boom');
          this.broadcastGameState();

          this.hpRevealTimerId = setTimeout(() => {
            if (this.tournamentOver) return;
            this.hpShowdownFx = null;
            const postRes = evalContenders(this.community);
            const pass2 = computeRankingAndProjection(postRes, true);
            runRevealSequence(pass2.revealItems, 'post_shift', false, () => settleFinalShowdown(postRes, pass2.winIds));
          }, 3000);
        });
      };

      // 💣 倒转乾坤 pre-reveal animation (比大 -> 比小)
      if (isReversed) {
        this.hpShowdownFx = {
          active: true,
          type: 'reverse_bomb',
          id: `rev_${this.handNumber}_${Date.now()}`,
          revCount: revCnt,
          title: '💣 倒转乾坤生效！',
          subtitle: '本局胜负规则逆转：从「比大决胜」变为「比小决胜」！（牌型越小越强）'
        };
        this.tableMessage = '💣 倒转乾坤触发！本局从「比大」逆转为「比小」！';
        this.broadcastSfx('boom');
        this.broadcastGameState();
        this.hpRevealTimerId = setTimeout(startShowdownFlow, 2400);
      } else {
        startShowdownFlow();
      }
    }, 2000);
  }

  finalizeHpPostShowdown() {
    // 1. Check 30/40 HP instant victory OR 10-hand cap forced settlement!
    const winTarget = this.getHpWinTarget();
    const victor = this.players.find(p => !p.eliminated && p.chips >= winTarget);
    if (victor) {
      this.broadcastGameState();
      this.finishTimerId = setTimeout(() => {
        this.finishHpMatch(victor, `🏆 ${victor.name} 生命值达到 ${victor.chips} HP，强制获胜！`);
      }, 3200);
      return;
    }
    if (this.handNumber >= 10) {
      const alive = this.players.filter(p => !p.eliminated).sort((a, b) => b.chips - a.chips);
      const leader = alive[0] || this.players[0];
      this.broadcastGameState();
      this.finishTimerId = setTimeout(() => {
        this.finishHpMatch(leader, `🏆 10 手对局已满！按当前血量强制结算，${leader.name} 以 ${leader.chips} HP 夺冠！`);
      }, 3200);
      return;
    }

    // 2. Check anyone <= 0 HP -> Single-Die Resurrection (12 HP full revive!)
    const zeroHumans = [];
    for (const p of this.players) {
      if (!p.eliminated && p.chips <= 0) {
        if (p.isAI || p.disconnected) {
          const rolls = this.rollSingleDieUntilTwoStreak();
          p.chips = 12;
          this.broadcastToast(`🎲 ${p.name} 单骰子挑战 ${rolls} 次后连中 2 次大小，12 HP 满血复活！`, 'emerald');
        } else {
          p.chips = 0;
          zeroHumans.push(p.id);
          this.hpResurrectState[p.id] = {
            streak: 0,
            lastDie: null,
            lastHit: null,
            revived: false,
            rollSeq: 0,
            lastMsg: '单骰子猜大小（1–3小 / 4–6大），连续猜中 2 次即 12 HP 满血复活（猜错清零继续）！'
          };
        }
      }
    }

    if (zeroHumans.length > 0) {
      this.hpPhase = 'resurrect';
      this.hpResurrectQueue = zeroHumans;
      this.broadcastGameState();
      return;
    }

    this.broadcastGameState();
    this.autoNextHandId = setTimeout(() => this.startNewHand(), 3600);
  }

  handleHpResurrectGuess(playerIdx, guess) {
    if (this.hpPhase !== 'resurrect' || !this.hpResurrectQueue.includes(playerIdx)) return;
    const p = this.players[playerIdx];
    const st = this.hpResurrectState[playerIdx];
    if (!p || !st || st.revived) return;

    const die = 1 + crypto.randomInt(0, 6);
    const actual = die >= 4 ? 'big' : 'small';
    const hit = (guess === actual);
    st.lastDie = die;
    st.lastHit = hit;
    st.rollSeq = (st.rollSeq || 0) + 1;

    if (hit) {
      st.streak = (st.streak || 0) + 1;
      if (st.streak >= 2) {
        p.chips = 12;
        st.revived = true;
        st.lastMsg = `🎉 开出 ${die} 点（${actual === 'big' ? '大' : '小'}），连续猜中 2 次！12 HP 满血复活！`;
        this.broadcastToast(`🎲 ${p.name} 连中 2 次单骰子，12 HP 满血复活！`, 'emerald');
        this.broadcastSfx('win');
      } else {
        st.lastMsg = `✅ 开出 ${die} 点（${actual === 'big' ? '大' : '小'}）猜中！连胜 1/2，再中 1 次即可复活！`;
        this.broadcastSfx('chips');
      }
    } else {
      st.streak = 0;
      st.lastMsg = `❌ 开出 ${die} 点（${actual === 'big' ? '大' : '小'}）猜错！连胜清零，请继续猜大小直至连中 2 次！`;
      this.broadcastSfx('fold');
    }

    const allDone = this.hpResurrectQueue.every(id => this.hpResurrectState[id] && this.hpResurrectState[id].revived);
    this.broadcastGameState();
    if (allDone) {
      this.autoNextHandId = setTimeout(() => this.startNewHand(), 2200);
    }
  }

  rollSingleDieUntilTwoStreak() {
    let streak = 0;
    let rolls = 0;
    while (streak < 2 && rolls < 200) {
      rolls++;
      const die = 1 + crypto.randomInt(0, 6);
      const guessBig = crypto.randomInt(0, 2) === 1;
      const isBig = die >= 4;
      if (guessBig === isBig) streak++;
      else streak = 0;
    }
    return rolls;
  }

  getWsByPlayerId(playerId) {
    const p = this.players && this.players[playerId];
    if (!p || !this.clients) return null;
    for (const [ws, info] of this.clients.entries()) {
      if (info && info.name === p.name) return ws;
    }
    return null;
  }

  finishHpMatch(champion, reasonText) {
    this.tournamentOver = true;
    this.handOver = true;
    this.tableMessage = reasonText;
    const standings = [...this.players].sort((a, b) => (b.chips || 0) - (a.chips || 0));
    this.broadcastGameState();
    this.broadcastChampion(champion, standings);
  }

  startNewHand() {
    if (this.aiTimerId) { clearTimeout(this.aiTimerId); this.aiTimerId = null; }
    if (this.autoNextHandId) { clearTimeout(this.autoNextHandId); this.autoNextHandId = null; }
    if (this.gameFormat === 'superpower') {
      this.startHpHand();
      return;
    }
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
    this.runItTwiceActive = false;
    this.community2 = [];
    this.phase = 'preflop';
    this.currentBet = 0;
    this.minRaise = this.bb;
    this._lastRaiserIdx = -1;
    this.turnSecondsLeft = TURN_TIME_LIMIT;
    this.runItPrompt = { active: false, voters: [], votes: {}, secondsLeft: 15 };
    this.showCardOffer = { active: false, winnerId: -1, decided: false };
    this.currentHandLog = { handNumber: this.handNumber, sb: this.sb, bb: this.bb, events: [], community: [], community2: [], summary: '', pot: 0 };
    if (this.rangeTracker) {
      this.rangeTracker.reset(this.players.filter(pl => !pl.eliminated).map(pl => pl.id));
    }
    if (this.multiwayBook) {
      this.multiwayBook.reset(this.players.filter(pl => !pl.eliminated).map(pl => pl.id));
    }
    this._flopBetOccurred = false;

    for (const p of this.players) {
      p.cards = [];
      p.bet = 0;
      p._emaVpipCounted = false;
      p._emaPfrCounted = false;
      if (!p.eliminated) holdemAI.onNewHandDecay(p);
      p.totalContributed = 0;
      p.folded = p.eliminated;
      p.allIn = false;
      p.acted = false;
      p.revealedCardIndices = [];
      p.pendingForceReveal = null;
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

    if (this.turnIdx === -1 || this.isBettingRoundComplete()) {
      this.broadcastGameState();
      this.advancePhase();
      return;
    }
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
      const contribIds = [];
      for (const p of contributors) {
        if (p.totalContributed >= lvl) {
          amount += slice;
          contribIds.push(p.id);
          if (!p.folded) eligible.push(p.id);
        }
      }
      if (amount > 0) {
        if (eligible.length === 0 && contribIds.length > 0) {
          // Refund uncalled dead slice contributed only by folded players so zero chips vanish
          const per = Math.floor(amount / contribIds.length);
          let rem = amount - per * contribIds.length;
          for (const cid of contribIds) {
            const extra = rem > 0 ? 1 : 0;
            if (rem > 0) rem--;
            this.players[cid].chips += per + extra;
          }
        } else if (pots.length > 0 && JSON.stringify(pots[pots.length - 1].eligible) === JSON.stringify(eligible)) {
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
    const _potBeforeAct = Math.max(this.bb || 2, this.totalPot());
    const _putAmt = type === 'call' ? toCall : Math.max(0, (targetTotalBet || 0) - p.bet);
    recordPlayerLineAndHudV73(p, this.phase, type, toCall, _potBeforeAct, _putAmt);
    try {
      const _posInfo = holdemAI.computeExactPosition(this.players, this.dealerIdx, idx);
      const _seatedAliveCount = this.players.filter(pl => !pl.eliminated).length;
      const _prof = holdemAI.getBayesianExploitProfile(p, _seatedAliveCount);
      holdemAI.recordRollingAction(p, {
        phase: this.phase,
        type,
        toCall,
        pot: _potBeforeAct,
        betAmount: _putAmt,
        bb: this.bb || 200,
        isAllIn: type === 'allin' || _putAmt >= p.chips,
        pfRaiseCount: this.preflopRaiseCount || 0
      });
      if (this.phase === 'flop' && (type === 'raise' || type === 'allin')) {
        this._flopBetOccurred = true;
      }
      if (this.rangeTracker && type !== 'fold') {
        if (this.phase === 'preflop') {
          this.rangeTracker.updatePreflopAction(p.id, {
            pos: _posInfo.pos,
            action: type,
            raiseCount: (type === 'raise' || type === 'allin') ? (this.preflopRaiseCount || 0) + 1 : (this.preflopRaiseCount || 0),
            betBB: ((targetTotalBet || (p.bet + _putAmt)) / Math.max(1, this.bb || 200)),
            effStackBB: (p.chips + p.bet) / Math.max(1, this.bb || 200),
            profile: _prof
          });
          if (this.multiwayBook) {
            this.multiwayBook.updatePreflop(p.id, {
              pos: _posInfo.pos,
              action: type,
              raiseCount: (type === 'raise' || type === 'allin') ? (this.preflopRaiseCount || 0) + 1 : (this.preflopRaiseCount || 0),
              effStackBB: (p.chips + p.bet) / Math.max(1, this.bb || 200)
            });
          }
        } else if (this.community && this.community.length >= 3) {
          this.rangeTracker.updatePostflopAction(p.id, {
            community: this.community,
            action: type,
            betRatio: _putAmt / Math.max(1, _potBeforeAct),
            isRaise: toCall > 0 && (type === 'raise' || type === 'allin'),
            profile: _prof
          });
          if (this.multiwayBook) {
            this.multiwayBook.updatePostflop(p.id, {
              action: type,
              betRatio: _putAmt / Math.max(1, _potBeforeAct),
              isRaise: toCall > 0 && (type === 'raise' || type === 'allin')
            });
          }
        }
      }
    } catch (_) {}

    if (type === 'fold') {
      if (this.gameFormat === 'superpower' && !p.skillUsedThisHand && p.assignedSkillId === 'surrender_half') {
        this.executePassiveSurrenderHalf(idx);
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
      const startIdx = baseBoard.length;
      const needed = Math.max(0, 5 - startIdx);
      const usedKeys = new Set();
      for (const pl of this.players) {
        for (const c of (pl.cards || [])) if (c && !c.isBrunoWild) usedKeys.add(`${c.rank}${c.suit}`);
      }
      for (const c of baseBoard) if (c) usedKeys.add(`${c.rank}${c.suit}`);
      const popFresh = () => {
        while (this.deck.length > 0) {
          const c = this.deck.pop();
          if (c && !usedKeys.has(`${c.rank}${c.suit}`)) {
            usedKeys.add(`${c.rank}${c.suit}`);
            return c;
          }
        }
        const fallback = createDeck().find(c => !usedKeys.has(`${c.rank}${c.suit}`));
        if (fallback) usedKeys.add(`${fallback.rank}${fallback.suit}`);
        return fallback;
      };
      const board1 = [...baseBoard];
      for (let i = 0; i < needed; i++) {
        const planned = this.plannedBoard[startIdx + i];
        if (planned && !usedKeys.has(`${planned.rank}${planned.suit}`)) {
          usedKeys.add(`${planned.rank}${planned.suit}`);
          board1.push(planned);
        } else {
          board1.push(popFresh());
        }
      }
      const board2 = [...baseBoard];
      for (let i = 0; i < needed; i++) {
        board2.push(popFresh());
      }
      this.runItTwiceActive = true;
      this.turnIdx = -1;
      this.community = [...baseBoard];
      this.community2 = [...baseBoard];

      // Build full street-by-street dealing sequence so players clearly see Board 1 then Board 2
      const steps = [];
      if (startIdx === 0) {
        steps.push({ board: 1, cards: board1.slice(0, 3), phase: 'flop', msg: '⚡【第 1 次发牌 · 翻牌】发出前 3 张公共牌...', delay: 1300, sfx: 'deal' });
      }
      if (startIdx <= 3) {
        steps.push({ board: 1, cards: board1.slice(0, 4), phase: 'turn', msg: '⚡【第 1 次发牌 · 转牌】发出第 4 张公共牌...', delay: 1300, sfx: 'deal' });
      }
      if (startIdx <= 4) {
        steps.push({ board: 1, cards: board1.slice(0, 5), phase: 'river', msg: '⚡【第 1 次发牌 · 河牌】第 1 次公共牌发完！准备发第 2 次...', delay: 1700, sfx: 'deal' });
      }
      if (startIdx === 0) {
        steps.push({ board: 2, cards: board2.slice(0, 3), phase: 'flop', msg: '⚡【第 2 次发牌 · 翻牌】发出前 3 张公共牌...', delay: 1300, sfx: 'deal' });
      }
      if (startIdx <= 3) {
        steps.push({ board: 2, cards: board2.slice(0, 4), phase: 'turn', msg: '⚡【第 2 次发牌 · 转牌】发出第 4 张公共牌...', delay: 1300, sfx: 'deal' });
      }
      if (startIdx <= 4) {
        steps.push({ board: 2, cards: board2.slice(0, 5), phase: 'river', msg: '⚡【第 2 次发牌 · 河牌】两次发牌全部发完，正在结算双底池...', delay: 1400, sfx: 'deal' });
      }

      this.tableMessage = '⚡ 双方达成协议：发两次牌（Run It Twice）！即将逐张发出第 1 次与第 2 次公共牌...';
      this.broadcastGameState();

      let stepIdx = 0;
      const runNextStep = () => {
        if (this.handOver || this.tournamentOver) return;
        if (stepIdx >= steps.length) {
          this.community = board1;
          this.community2 = board2;
          this.resolveShowdown(true);
          return;
        }
        const st = steps[stepIdx++];
        if (st.board === 1) this.community = st.cards;
        else this.community2 = st.cards;
        this.phase = st.phase;
        this.tableMessage = st.msg;
        if (st.sfx) this.broadcastSfx(st.sfx);
        this.broadcastGameState();
        this.aiTimerId = setTimeout(runNextStep, st.delay);
      };
      this.aiTimerId = setTimeout(runNextStep, 900);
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
      const transferToA = halfA - netA; // >0: B pays A; <0: A pays B
      if (transferToA > 0) {
        const actual = Math.min(target.chips, transferToA);
        target.chips -= actual;
        p.chips += actual;
        if (winMsgs && actual > 0) winMsgs.push(`🦗命运共同体：${target.name}→${p.name} ${fmtNum(actual)}`);
      } else if (transferToA < 0) {
        const actual = Math.min(p.chips, -transferToA);
        p.chips -= actual;
        target.chips += actual;
        if (winMsgs && actual > 0) winMsgs.push(`🦗命运共同体：${p.name}→${target.name} ${fmtNum(actual)}`);
      }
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
    if (this.gameFormat === 'superpower' && winner.assignedSkillId === 'surrender_half' && !winner.folded && !winner.skillUsedThisHand && pot > 0) {
      winner.chips += pot;
      winner.skillUsedThisHand = true;
      extraMsgs.push(`🏳️${winner.name}未投降收池，触发【投降输一半】奖励翻倍(+${fmtNum(pot)})`);
    }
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

    // 1. 💣 倒转乾坤炸弹优先级最高（V23.1 奇偶叠加：1人比小、2人负负得正变回比大、3人又比小，以此类推）
    const reverseHolders = this.gameFormat === 'superpower' ? nonFolded.filter(p => p.reverseBombActive) : [];
    const reverseCnt = reverseHolders.length;
    const isReversed = (reverseCnt % 2 === 1);
    const winMsgs = [];
    if (isReversed) {
      const names = reverseHolders.map(p => p.name).join('、');
      if (reverseCnt >= 3) {
        winMsgs.push(`💣×${reverseCnt} 倒转乾坤多重叠加(${names})·奇数生效比小决胜`);
        this.broadcastToast(`💣×${reverseCnt} 倒转乾坤多重叠加（奇数生效）！本手规则仍为【比小】决胜！`, 'rose');
      } else {
        winMsgs.push('💣倒转乾坤炸弹引爆！本手比小决胜');
        this.broadcastToast('💣 倒转乾坤炸弹引爆！本手摊牌规则反转：牌力最小者通吃底池！', 'rose');
      }
    } else if (reverseCnt >= 2) {
      const names = reverseHolders.map(p => p.name).join('、');
      winMsgs.push(`💣×${reverseCnt} 倒转乾坤负负得正(${names})·恢复比大决胜！`);
      this.broadcastToast(`💣×${reverseCnt} 倒转乾坤偶数抵消（负负得正）！本手恢复【比大】规则！`, 'amber');
    }

    // 2. 🔄 乾坤大挪移检查：五张公共牌发完比拼时，若持有者落败则自动重发全新五张公共牌重新比拼（每手最多触发一次）
    if (this.gameFormat === 'superpower' && !this._heavenShiftTriggered && this.community.length === 5 && nonFolded.length >= 2) {
      const evalBoardWinners = (brd) => {
        const pe = {};
        for (const p of nonFolded) pe[p.id] = evaluatePlayerShowdownHand(p.cards, brd, isReversed);
        let best = isReversed ? Infinity : -1;
        let ws = [];
        for (const p of nonFolded) {
          const sc = pe[p.id].score;
          if (isReversed ? sc < best : sc > best) { best = sc; ws = [p.id]; }
          else if (sc === best) ws.push(p.id);
        }
        return ws;
      };
      const preWinners1 = evalBoardWinners(this.community);
      const preWinners2 = (isTwice && this.community2.length === 5) ? evalBoardWinners(this.community2) : null;
      const losingShifters = nonFolded.filter(p => p.heavenShiftArmed && (!preWinners1.includes(p.id) || (preWinners2 && !preWinners2.includes(p.id))));
      if (losingShifters.length > 0) {
        this._heavenShiftTriggered = true;
        for (const ls of losingShifters) ls.heavenShiftArmed = false;
        // Build fresh pool excluding all players' current hole cards and BOTH old boards
        const usedIds = new Set();
        for (const pl of this.players) for (const c of pl.cards) if (c && !c.isBrunoWild) usedIds.add(`${c.rank}${c.suit}`);
        for (const c of this.community) if (c) usedIds.add(`${c.rank}${c.suit}`);
        for (const c of (this.community2 || [])) if (c) usedIds.add(`${c.rank}${c.suit}`);
        const freshPool = createDeck().filter(c => !usedIds.has(`${c.rank}${c.suit}`));
        this.community = freshPool.slice(0, 5);
        if (isTwice && this.community2.length === 5) {
          this.community2 = freshPool.slice(5, 10);
          winMsgs.push('🔄乾坤大挪移触发！双牌面全部重发');
        } else {
          this.community2 = [];
          isTwice = false;
          winMsgs.push('🔄乾坤大挪移触发！重发五张全新公共牌');
        }
        this.broadcastToast('🔄 乾坤大挪移自动触发！有人落败逆天改命，五张公共牌全部重发！', 'amber');
        this.broadcastSfx('deal');
      }
    }

    const winnersSet = new Set();
    const trueSplitCoWinners = new Map(); // Only true same-board tie splits (potWinners.length > 1)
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

        if (orderedWinners.length > 1) {
          for (const wid of orderedWinners) {
            if (!trueSplitCoWinners.has(wid)) trueSplitCoWinners.set(wid, new Set());
            for (const ow of orderedWinners) if (ow !== wid) trueSplitCoWinners.get(wid).add(ow);
          }
        }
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
        const losers = this.players.filter(pl => pl.id !== ep.id && (pl.chips - (pl._handStartChips ?? pl.chips)) < 0);
        const totalLoss = losers.reduce((s, pl) => s + ((pl._handStartChips ?? pl.chips) - pl.chips), 0);
        const giveBack = Math.min(Math.floor(net / 2), totalLoss, ep.chips);
        if (giveBack > 0 && losers.length > 0) {
          let rem = giveBack;
          ep.chips -= giveBack;
          losers.forEach((l, li) => {
            const share = li === losers.length - 1 ? rem : Math.floor((giveBack * ((l._handStartChips ?? l.chips) - l.chips)) / totalLoss);
            l.chips += share;
            rem -= share;
          });
          winMsgs.push(`🍆${ep.name}茄子附体盈利减半(退回${fmtNum(giveBack)})`);
        }
        this.broadcastAll({ type: 'eggplantWinFx', winnerName: ep.name });
      } else if (net < 0) {
        const gainers = this.players.filter(pl => pl.id !== ep.id && (pl.chips - (pl._handStartChips ?? pl.chips)) > 0);
        const totalGain = gainers.reduce((s, pl) => s + (pl.chips - (pl._handStartChips ?? pl.chips)), 0);
        const targetRefund = Math.min(Math.floor((-net) / 2), totalGain);
        if (targetRefund > 0 && gainers.length > 0) {
          let rem = targetRefund;
          let actualTransferred = 0;
          gainers.forEach((g, gi) => {
            const gNet = g.chips - (g._handStartChips ?? g.chips);
            const desired = gi === gainers.length - 1 ? rem : Math.floor((targetRefund * gNet) / totalGain);
            const take = Math.max(0, Math.min(g.chips, gNet, rem, desired));
            g.chips -= take;
            ep.chips += take;
            rem -= take;
            actualTransferred += take;
          });
          if (actualTransferred > 0) {
            winMsgs.push(`🍆${ep.name}茄子附体仅输一半(返还${fmtNum(actualTransferred)})`);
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

    // 3.3 🃏 变身布鲁诺（V23.7）：仅在同一副牌面真正平分底池时，布鲁诺持有者上交 25% 收益所得给同池平分获胜者（两次发牌各赢一半不误判）
    if (this.gameFormat === 'superpower' && trueSplitCoWinners.size > 0) {
      for (const [wpId, coSet] of trueSplitCoWinners.entries()) {
        const bp = this.players[wpId];
        if (!bp || !bp.cards || !bp.cards.some(c => c && c.isBrunoWild)) continue;
        const otherWinners = [...coSet].map(id => this.players[id]).filter(Boolean);
        if (otherWinners.length === 0) continue;
        const startC = typeof bp._handStartChips === 'number' ? bp._handStartChips : bp.chips;
        const wonShare = Math.max(0, (bp.chips - startC) + (bp.totalContributed || 0));
        const tax = Math.min(bp.chips, Math.floor(wonShare * 0.25));
        if (tax > 0) {
          bp.chips -= tax;
          const each = Math.floor(tax / otherWinners.length);
          let rem = tax - each * otherWinners.length;
          for (const ow of otherWinners) {
            const add = each + (rem > 0 ? 1 : 0);
            if (rem > 0) rem--;
            ow.chips += add;
          }
          winMsgs.push(`🃏${bp.name}布鲁诺平分上交25%收益(${fmtNum(tax)})给其他获胜者`);
        }
      }
    }

    // 3.4 💣 倒转乾坤炸弹（V23.2）：通过倒转乾坤触发获胜后，本局净收益减半（差额按亏损比例退还输家）
    if (this.gameFormat === 'superpower' && isReversed) {
      for (const wpId of winnersSet) {
        const rp = this.players[wpId];
        if (!rp || !rp.reverseBombActive) continue;
        const startC = typeof rp._handStartChips === 'number' ? rp._handStartChips : rp.chips;
        const net = rp.chips - startC;
        if (net > 0) {
          const giveBack = Math.min(rp.chips, Math.floor(net / 2));
          if (giveBack > 0) {
            const losers = this.players.filter(l => l.id !== rp.id && !l.eliminated && l.chips < (typeof l._handStartChips === 'number' ? l._handStartChips : l.chips));
            const totalLoss = losers.reduce((s, l) => s + ((typeof l._handStartChips === 'number' ? l._handStartChips : l.chips) - l.chips), 0);
            rp.chips -= giveBack;
            if (totalLoss > 0 && losers.length > 0) {
              let rem = giveBack;
              losers.forEach((l, li) => {
                const lLoss = (typeof l._handStartChips === 'number' ? l._handStartChips : l.chips) - l.chips;
                const add = li === losers.length - 1 ? rem : Math.floor((giveBack * lLoss) / totalLoss);
                l.chips += add;
                rem -= add;
              });
            }
            winMsgs.push(`💣${rp.name}倒转乾坤获胜收益减半(退还${fmtNum(giveBack)})`);
          }
        }
      }
    }

    // 3.5 🏳️ 投降输一半（V23.0）：未投降且最终赢池/平局分池，奖励翻倍
    if (this.gameFormat === 'superpower') {
      for (const wpId of winnersSet) {
        const wp = this.players[wpId];
        if (!wp || wp.folded || wp.eliminated || wp.assignedSkillId !== 'surrender_half' || wp.skillUsedThisHand) continue;
        const startC = typeof wp._handStartChips === 'number' ? wp._handStartChips : wp.chips;
        const wonAmount = Math.max(0, (wp.chips - startC) + (wp.totalContributed || 0));
        if (wonAmount > 0) {
          wp.chips += wonAmount;
          wp.skillUsedThisHand = true;
          winMsgs.push(`🏳️${wp.name}未投降赢/平底池，触发【投降输一半】奖励翻倍(+${fmtNum(wonAmount)})`);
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
    const newlyBusted = [];
    for (const p of this.players) {
      if (!p.eliminated && p.chips <= 0) {
        bustedNames.push(p.name);
        newlyBusted.push(p);
      }
    }

    // V22.1: Confiscate vote disabled per user request
    confiscateTarget = null;

    // V24.1: Online Tournament Single-Die Big/Small Resurrection (2 consecutive hits -> revive with min alive chips)
    if (!isCashLike && this.gameFormat === 'tournament' && newlyBusted.length > 0) {
      const aliveBefore = this.players.filter(p => !p.eliminated && p.chips > 0);
      const minAliveChips = aliveBefore.length > 0
        ? Math.min(...aliveBefore.map(x => x.chips))
        : Math.max(this.bb * 10, 1000);
      const humanQueue = [];
      for (const p of newlyBusted) {
        p.chips = 0;
        if (p.isAI || p.disconnected) {
          const rolls = this.rollSingleDieUntilTwoStreak();
          p.chips = minAliveChips;
          this.broadcastToast(`🎲 ${p.name} 单骰子挑战 ${rolls} 次后连中 2 次大小，以全场最少积分 ${fmtNum(minAliveChips)} 复活！`, 'emerald');
        } else {
          humanQueue.push(p.id);
          this.tourneyResurrectState[p.id] = {
            streak: 0,
            lastDie: null,
            lastHit: null,
            revived: false,
            rollSeq: 0,
            reviveChips: minAliveChips,
            lastMsg: `单骰子猜大小（1–3小 / 4–6大），连中 2 次以 ${fmtNum(minAliveChips)} 复活（猜错继续）！`
          };
        }
      }
      if (humanQueue.length > 0) {
        this.tourneyResurrectQueue = humanQueue;
        this.broadcastToast(`🎲 ${humanQueue.map(id => this.players[id].name).join('、')} 积分归零，进入单骰子复活赛！`, 'amber');
        this.broadcastGameState();
        return;
      }
    } else if (bustedNames.length > 0 && !isCashLike) {
      this.broadcastToast(`${bustedNames.join('、')} 🪙积分归零，惨遭淘汰！`, 'rose');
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
      const delayMs = this.showCardOffer.active ? 8000 : (this.community2.length > 0 ? 10500 : 5500);
      this.autoNextHandId = setTimeout(() => {
        if (this.handOver && !this.tournamentOver && !this.confiscateVote.active && this.tourneyResurrectQueue.length === 0) this.startNewHand();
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
        target.lastAction = '公投没收🪙积分';
        this.broadcastToast(`🔨 公投通过（${yesCount}/${totalVoters} 票同意）！${target.name} 的 ${fmtNum(seized)} 桌上🪙积分已被直接没收！`, 'rose');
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
    if (this.gameFormat === 'tournament' || this.gameFormat === 'superpower') {
      this.sendTo(ws, {
        type: 'toast',
        msg: this.gameFormat === 'tournament'
          ? '锦标赛不可从钱包带入复活！归零后请通过单骰子猜大小复活'
          : '血战超能力模式使用生命值，不可从钱包带入！',
        tone: 'rose'
      });
      return;
    }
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
      if (!pl.peekedOpponentCards) pl.peekedOpponentCards = {};
      if (!pl.peekedOpponentCards[caller.id]) pl.peekedOpponentCards[caller.id] = [];
      const already = pl.peekedOpponentCards[caller.id];
      // V23.0: Always peek the caller's HIGHEST-rank card (preferring unpeeked highest first)
      const rankScore = (c) => (!c ? -1 : (c.isBrunoWild ? 99 : (c.rank || 0)));
      const unpeekedIdxs = caller.cards.map((_, i) => i).filter(i => !already.includes(i));
      const pool = unpeekedIdxs.length > 0 ? unpeekedIdxs : caller.cards.map((_, i) => i);
      let peekCi = pool[0];
      for (const ci of pool) {
        if (rankScore(caller.cards[ci]) > rankScore(caller.cards[peekCi])) peekCi = ci;
      }
      const peekCard = caller.cards[peekCi];
      if (!already.includes(peekCi)) already.push(peekCi);
      if (!pl.isAI) {
        const ws = this.sockets.get(pl.peerId);
        if (ws) {
          this.sendTo(ws, {
            type: 'skillResult',
            skillId: 'killing_intent',
            title: '👁️ 杀意感知 · 看穿较大底牌！',
            text: `${caller.name} 在${this.phase === 'turn' ? '转牌圈' : '河牌圈'}跟注！你秘密看穿了他点数较大的一张底牌：【${fmtCardText(peekCard)}】！`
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
      // V23.2: Rub card usable at ALL times (preflop/flop/turn/river)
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

    // 4. 🤏 顺手牵羊（V23.0）：若目标有明牌（布鲁诺/强制亮牌），可自选偷明牌或暗牌；20% 反千惩罚不变
    if (skillId === 'steal_swap') {
      const target = this.players[Number(msg.targetIdx)];
      const myCi = msg.myCardIndex === 1 && p.cards[1] ? 1 : 0;
      if (!target || target.id === p.id || target.eliminated || target.folded || target.cards.length < 1) {
        this.sendTo(ws, { type: 'toast', msg: '请选择一名未弃牌的对手！', tone: 'rose' });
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
      const revList = target.revealedCardIndices || [];
      const publicIdxs = target.cards.map((c, i) => (c && (c.isBrunoWild || revList.includes(i))) ? i : -1).filter(i => i >= 0);
      const hiddenIdxs = target.cards.map((c, i) => (!c || (!c.isBrunoWild && !revList.includes(i))) ? i : -1).filter(i => i >= 0);
      const stealMode = msg.stealMode === 'public' ? 'public' : (msg.stealMode === 'hidden' ? 'hidden' : 'auto');
      const rankVal = (c) => (!c ? -1 : (c.isBrunoWild ? 99 : (c.rank || 0)));
      let pool = hiddenIdxs.length > 0 ? hiddenIdxs : publicIdxs;
      if (stealMode === 'public' && publicIdxs.length > 0) pool = publicIdxs;
      else if (stealMode === 'hidden' && hiddenIdxs.length > 0) pool = hiddenIdxs;
      else if (stealMode === 'auto' && publicIdxs.length > 0 && hiddenIdxs.length === 0) pool = publicIdxs;
      let targetCi = pool[0];
      for (const ci of pool) {
        if (rankVal(target.cards[ci]) > rankVal(target.cards[targetCi])) targetCi = ci;
      }
      const myOld = p.cards[myCi];
      const theirOld = target.cards[targetCi];
      p.cards[myCi] = theirOld;
      target.cards[targetCi] = myOld;
      if (Array.isArray(target.revealedCardIndices)) {
        target.revealedCardIndices = target.revealedCardIndices.filter(i => i !== targetCi);
      }
      if (theirOld && theirOld.isBrunoWild) {
        if (!Array.isArray(p.revealedCardIndices)) p.revealedCardIndices = [];
        if (!p.revealedCardIndices.includes(myCi)) p.revealedCardIndices.push(myCi);
        this.broadcastToast(`🤏 惊天盗窃！${p.name} 顺手牵羊偷走了 ${target.name} 的【🃏 布鲁诺万能牌】！`, 'amber');
      }
      p.skillUsedThisHand = true;
      this.sendTo(ws, {
        type: 'skillResult',
        skillId,
        title: '🤏 精准顺手牵羊成功！',
        text: `你用 ${fmtCardText(myOld)} 偷走了 ${target.name} 的${stealMode === 'public' ? '明牌' : '手牌'}【${fmtCardText(theirOld)}】！`
      });
      this.broadcastGameState();
      return;
    }

    // 5. 🏳️ 投降输一半（V22.1 已改为被动技能：正常点击弃牌即自动生效）
    if (skillId === 'surrender_half') {
      this.sendTo(ws, { type: 'toast', msg: '🏳️ 「投降输一半」已改为被动技能：直接点击【弃牌】即可自动退回一半下注并埋牌！', tone: 'emerald' });
      return;
    }
    if (false) {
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
        text: `你已秘密弃牌并退回 ${fmtNum(refund)} 🪙积分！${plantMsg}`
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
        if (this.isBettingRoundComplete()) {
          this.advancePhase();
        } else {
          this.broadcastGameState();
        }
      }
      return;
    }

    // 7. 🍫 巧克力护体：秘密多发第 3 张暗底牌
    if (skillId === 'chocolate_shield') {
      const extraCard = drawChocolateCard(this.deck, p.cards);
      if (!extraCard) return;
      p.cards.push(extraCard);
      p.skillUsedThisHand = true;
      this.sendTo(ws, {
        type: 'skillResult',
        skillId,
        title: '🍫 巧克力护体生效！',
        text: `牌桌大师降临！你秘密获得了第 3 张暗底牌：【${fmtCardText(extraCard)}】（与前两张同花色或点数相邻），本手将从 3 张底牌+5 张公共牌中取最优 5 张结算！`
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

    // 11. 🎭 强制亮牌（V23.2）：2 选 1 猜牌复制，且本手可用 2 次（不可重复指定同一人）
    if (skillId === 'force_reveal') {
      const target = this.players[Number(msg.targetIdx)];
      if (!Array.isArray(p.forceRevealTargets)) p.forceRevealTargets = [];
      if (!target || target.id === p.id || target.eliminated || target.folded || target.cards.length < 1) {
        this.sendTo(ws, { type: 'toast', msg: '请选择一名未弃牌的对手！', tone: 'rose' });
        return;
      }
      // Step 2: submit guess
      if (typeof msg.choiceIndex === 'number' && p.pendingForceReveal && p.pendingForceReveal.targetId === target.id) {
        const ch = p.pendingForceReveal;
        p.pendingForceReveal = null;
        if (!p.forceRevealTargets.includes(target.id)) p.forceRevealTargets.push(target.id);
        const remOthers = this.players.filter(pl => pl.id !== p.id && !pl.eliminated && !pl.folded && !p.forceRevealTargets.includes(pl.id));
        if (p.forceRevealTargets.length >= 2 || remOthers.length === 0) p.skillUsedThisHand = true;
        const leftCnt = Math.max(0, 2 - p.forceRevealTargets.length);
        const picked = ch.options[msg.choiceIndex];
        const isCorrect = msg.choiceIndex === ch.correctIndex;
        if (isCorrect && picked) {
          const realCard = target.cards[ch.realCardIdx] || picked;
          p.cards.push({ ...realCard, id: `copied_${realCard.rank}_${realCard.suit}_${Date.now()}`, isCopiedReveal: true });
          if (!Array.isArray(target.revealedCardIndices)) target.revealedCardIndices = [];
          if (!target.revealedCardIndices.includes(ch.realCardIdx)) target.revealedCardIndices.push(ch.realCardIdx);
          this.broadcastToast(`🎭 强制亮牌命中！${p.name} 猜中并复制了 ${target.name} 的【${fmtCardText(realCard)}】，该牌已向全桌公开！`, 'amber');
          this.sendTo(ws, {
            type: 'skillResult',
            skillId,
            title: '🎭 猜牌命中！复制成功！',
            text: `你精准猜中了 ${target.name} 的底牌【${fmtCardText(realCard)}】！已复制加入你的手牌，且 ${target.name} 已向全桌展示此牌！（本手还剩 ${leftCnt} 次）`
          });
        } else {
          this.sendTo(ws, {
            type: 'skillResult',
            skillId,
            title: '🎭 猜牌未中',
            text: `很遗憾，${target.name} 手里并没有你选择的【${picked ? fmtCardText(picked) : '?'}】，未能复制对手手牌。（本手还剩 ${leftCnt} 次）`
          });
        }
        this.broadcastGameState();
        return;
      }
      if (p.forceRevealTargets.includes(target.id)) {
        this.sendTo(ws, { type: 'toast', msg: '不能对同一名玩家施放两次强制亮牌！', tone: 'rose' });
        return;
      }
      // Step 1: generate 2 candidates (1 real from target + 1 decoy not in target/caster/board)
      const nonBrunoIdxs = target.cards.map((c, i) => (c && !c.isBrunoWild) ? i : -1).filter(i => i >= 0);
      const realIdx = nonBrunoIdxs.length > 0 ? nonBrunoIdxs[Math.floor(Math.random() * nonBrunoIdxs.length)] : 0;
      const realCard = target.cards[realIdx];
      const forbidden = new Set();
      for (const c of [...target.cards, ...p.cards, ...this.community]) {
        if (c && !c.isBrunoWild) forbidden.add(`${c.rank}_${c.suit}`);
      }
      const decoyPool = [];
      for (const s of SUITS) {
        for (let r = 2; r <= 14; r++) {
          if (!forbidden.has(`${r}_${s}`)) decoyPool.push({ rank: r, suit: s, id: `decoy_${r}_${s}` });
        }
      }
      const decoy = decoyPool[Math.floor(Math.random() * decoyPool.length)];
      const options = [{ rank: realCard.rank, suit: realCard.suit, isBrunoWild: !!realCard.isBrunoWild, id: realCard.id }, decoy];
      const order = Math.random() < 0.5 ? [0, 1] : [1, 0];
      const shuffled = order.map(k => options[k]);
      const correctIndex = order.indexOf(0);
      p.pendingForceReveal = { targetId: target.id, targetName: target.name, realCardIdx: realIdx, options: shuffled, correctIndex };
      this.sendTo(ws, {
        type: 'forceRevealChallenge',
        targetIdx: target.id,
        targetName: target.name,
        options: shuffled
      });
      return;
    }

    // 12. 🃏 变身布鲁诺（V23.0 方案 A）：全桌广播 + 明牌展示 + 取消倒转乾坤自适应 + 可被顺手牵羊偷走
    if (skillId === 'bruno_wild') {
      p.cards = [{ rank: 0, suit: '★', isBrunoWild: true, id: `bruno_wild_${p.id}_${Date.now()}` }];
      p.revealedCardIndices = [0];
      p.skillUsedThisHand = true;
      this.broadcastToast(`🃏 全桌警报：${p.name} 已变身布鲁诺（明牌威慑，怕倒转乾坤、可被顺手牵羊偷走）！`, 'amber');
      this.sendTo(ws, {
        type: 'skillResult',
        skillId,
        title: '🃏 变身布鲁诺成功！（全桌已明牌广播）',
        text: '你的两张手牌已融合为 1 张明牌【ovo万能牌】！正常比大时自动变最强神牌（注意：不再适配倒转乾坤，且可被顺手牵羊偷走）！'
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

  executePassiveSurrenderHalf(idx) {
    const p = this.players[idx];
    if (!p || p.eliminated || p.folded || p.skillUsedThisHand) return;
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
    if (!p.isAI) {
      const pWs = this.sockets.get(p.peerId);
      if (pWs) {
        this.sendTo(pWs, {
          type: 'skillResult',
          skillId: 'surrender_half',
          title: '🏳️ 投降输一半（被动生效）',
          text: `你弃牌时被动触发了「投降输一半」，已自动退回 ${fmtNum(refund)} 🪙积分！${plantMsg}`
        });
      }
    }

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
      const extraCard = drawChocolateCard(this.deck, p.cards);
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
      if (!Array.isArray(p.forceRevealTargets)) p.forceRevealTargets = [];
      const targets = this.players.filter(pl => pl.id !== p.id && !pl.eliminated && !pl.folded && pl.cards.length >= 1 && !p.forceRevealTargets.includes(pl.id));
      for (const target of targets.slice(0, 2 - p.forceRevealTargets.length)) {
        p.forceRevealTargets.push(target.id);
        if (Math.random() < 0.5) {
          const nonBruno = target.cards.map((c, i) => (c && !c.isBrunoWild) ? i : -1).filter(i => i >= 0);
          const ci = nonBruno.length > 0 ? nonBruno[Math.floor(Math.random() * nonBruno.length)] : 0;
          const realCard = target.cards[ci];
          if (realCard) {
            p.cards.push({ ...realCard, id: `ai_copied_${realCard.rank}_${realCard.suit}_${Date.now()}`, isCopiedReveal: true });
            if (!Array.isArray(target.revealedCardIndices)) target.revealedCardIndices = [];
            if (!target.revealedCardIndices.includes(ci)) target.revealedCardIndices.push(ci);
            this.broadcastToast(`🎭 强制亮牌命中！${p.name} 猜中并复制了 ${target.name} 的【${fmtCardText(realCard)}】，该牌已向全桌公开！`, 'amber');
          }
        }
      }
      p.skillUsedThisHand = true;
      return false;
    }

    if (skillId === 'bruno_wild') {
      p.cards = [{ rank: 0, suit: '★', isBrunoWild: true, id: `bruno_wild_${p.id}_${Date.now()}` }];
      p.revealedCardIndices = [0];
      p.skillUsedThisHand = true;
      this.broadcastToast(`🃏 全桌警报：${p.name} 已变身布鲁诺（明牌威慑）！`, 'amber');
      return false;
    }

    if (skillId === 'rub_card') {
      if (p.cards.length < 2) return false;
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
      const targets = this.players.filter(pl => pl.id !== p.id && !pl.eliminated && !pl.folded && pl.cards.length >= 1);
      if (targets.length === 0 || p.cards.length < 2) return false;
      // AI prioritizes stealing a public Bruno wild card if one exists!
      const brunoTarget = targets.find(t => t.cards.some(c => c && c.isBrunoWild));
      const target = brunoTarget || targets[Math.floor(Math.random() * targets.length)];
      const myCi = p.cards[0].rank <= p.cards[1].rank ? 0 : 1;
      if (!target.skillUsedThisHand && target.assignedSkillId && Math.random() < 0.20) {
        p.skillUsedThisHand = true;
        if (!target.peekedOpponentCards) target.peekedOpponentCards = {};
        if (!target.peekedOpponentCards[p.id]) target.peekedOpponentCards[p.id] = [];
        if (!target.peekedOpponentCards[p.id].includes(myCi)) target.peekedOpponentCards[p.id].push(myCi);
        this.broadcastGameState();
        return false;
      }
      const rankVal = (c) => (!c ? -1 : (c.isBrunoWild ? 99 : (c.rank || 0)));
      let targetCi = 0;
      for (let k = 1; k < target.cards.length; k++) if (rankVal(target.cards[k]) > rankVal(target.cards[targetCi])) targetCi = k;
      const myOld = p.cards[myCi];
      const theirOld = target.cards[targetCi];
      p.cards[myCi] = theirOld;
      target.cards[targetCi] = myOld;
      if (Array.isArray(target.revealedCardIndices)) target.revealedCardIndices = target.revealedCardIndices.filter(i => i !== targetCi);
      if (theirOld && theirOld.isBrunoWild) {
        if (!Array.isArray(p.revealedCardIndices)) p.revealedCardIndices = [];
        if (!p.revealedCardIndices.includes(myCi)) p.revealedCardIndices.push(myCi);
        this.broadcastToast(`🤏 惊天盗窃！${p.name} 顺手牵羊偷走了 ${target.name} 的【🃏 布鲁诺万能牌】！`, 'amber');
      }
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
      this.aiTimerId = setTimeout(() => {
        try { this.runAIDecision(p.id); } catch (err) {
          console.error('[PokerRoom] runAIDecision error, fallback check/fold:', err);
          try {
            const cur = this.players[p.id];
            if (cur && !this.handOver && this.turnIdx === p.id) {
              const toCall = Math.max(0, this.currentBet - cur.bet);
              this.performAction(p.id, toCall === 0 ? 'check' : 'fold');
            }
          } catch (_) {}
        }
      }, 620);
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

    // 3. 金手链得主 (bracelet): V2 统一引擎（184-Flop Solver 表 + 逐街贝叶斯 Range + 500BB 深码保护 + 有界动态剥削）
    const activeOpps = this.players.filter(pl => pl.id !== idx && !pl.eliminated && !pl.folded);
    const maxOppChips = activeOpps.reduce((m, pl) => Math.max(m, pl.chips + pl.bet), 0);
    const myEffChips = p.chips + p.bet;
    const effStackBB = Math.min(myEffChips, maxOppChips || myEffChips) / Math.max(1, this.bb);
    const myCoversVillain = activeOpps.length > 0 && myEffChips > maxOppChips * 1.05;
    const villainCoversMe = activeOpps.length > 0 && maxOppChips > myEffChips * 1.05;
    const exactPos = holdemAI.computeExactPosition(this.players, this.dealerIdx, idx);
    const posLabel = exactPos.pos;
    const isIP = exactPos.isIP;

    {
      const seatedAlive = this.players.filter(pl => !pl.eliminated).length;
      const primaryOpp = activeOpps.find(pl => pl.id === this._lastRaiserIdx) || activeOpps[0] || null;
      const _tier = p.aiTier || this.aiDifficulty || 'bracelet';
      const limpersInPot = this.phase === 'preflop' && (this.preflopRaiseCount || 0) === 0
        ? this.players.filter(pl => !pl.eliminated && !pl.folded && pl.id !== idx && pl.bet >= this.bb).length : 0;

      if (_tier === 'bracelet') {
        const exProfV2 = holdemAI.getBayesianExploitProfile(primaryOpp, seatedAlive);
        const _v2Ctx = {
          phase: this.phase,
          community: this.community,
          holeCards: p.cards,
          toCall,
          pot,
          bb: this.bb,
          chips: p.chips,
          bet: p.bet,
          minRaise: this.minRaise,
          tableSize: seatedAlive,
          activeOpps: activeOpps.length,
          pos: posLabel,
          isIP,
          playersBehindToAct: exactPos.playersBehindToAct || 0,
          isPFA: this.preflopAggressorIdx === idx,
          is3BetPot: (this.preflopRaiseCount || 0) >= 2,
          preflopRaiseCount: this.preflopRaiseCount || 0,
          effStackBB,
          myCoversVillain,
          villainCoversMe,
          exProf: exProfV2,
          limpersInPot,
          villainAllIn: !!(primaryOpp && primaryOpp.allIn),
          roundChips,
          rangeTracker: this.rangeTracker,
          multiwayBook: this.multiwayBook,
          activeOppIds: activeOpps.map(pl => pl.id),
          flopCheckedThrough: !this._flopBetOccurred,
          heroId: p.id,
          primaryOppId: primaryOpp ? primaryOpp.id : null,
          oppActionLine: primaryOpp ? (primaryOpp._handLine || []) : [],
          styleMod: (p.proProfile && p.proProfile.styleMod) ? p.proProfile.styleMod : null
        };
        const dec = holdemAI.decideHoldemV2(_v2Ctx);
        p._peakHandEquity = Math.max(p._peakHandEquity || 0, typeof dec.realizedEq === 'number' ? dec.realizedEq : 0);
        if ((dec.action === 'raise' || dec.action === 'allin') && dec.raiseTo > 0) {
          this.performAction(idx, dec.action === 'allin' || dec.raiseTo >= p.bet + p.chips ? 'allin' : 'raise', dec.raiseTo);
        } else {
          this.performAction(idx, dec.action === 'fold' && toCall === 0 ? 'check' : dec.action);
        }
        return;
      }

      // novice / ev_gto tiers keep their intentionally distinct personalities using fast zero-alloc MC equity
      let mcEquity = strength;
      if (this.phase !== 'preflop' && this.community.length >= 3) {
        mcEquity = holdemAI.fastMonteCarloEquity(p.cards, this.community, activeOpps.length || 1, 200);
        if (p._aiKnowsNuts === true) mcEquity = Math.min(0.98, mcEquity + 0.28);
        else if (p._aiKnowsNuts === false && toCall > 0) mcEquity = Math.max(0.06, mcEquity - 0.12);
        if (p._aiClairvoyanceBoost) mcEquity = Math.max(0.06, Math.min(0.97, mcEquity + p._aiClairvoyanceBoost));
      }
      const exProf = getDynamicExploitProfile(primaryOpp);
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
      const dec = (_tier === 'novice' || _tier === 'easy')
        ? decideNoviceFishAI(_aiCtx)
        : decideGtoTextbookWithTiltAI(_aiCtx);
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
const ICON_192_B64 = '';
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
const MAX_BLUEPRINT_ENTRIES_V8 = 20000;
const BLUEPRINT_DISK_FILE_V18 = path.join(DATA_DIR_V8, 'gto_blueprint_v18.json.gz');
let _blueprintDirtyCountV18 = 0;
let _blueprintLoadedFromDiskV18 = 0;
let _blueprintLastSavedAtV18 = null;

function loadBlueprintFromDiskV18() {
  try {
    if (!fs.existsSync(BLUEPRINT_DISK_FILE_V18)) return 0;
    const raw = zlib.gunzipSync(fs.readFileSync(BLUEPRINT_DISK_FILE_V18)).toString('utf8');
    const parsed = JSON.parse(raw);
    const entries = Array.isArray(parsed && parsed.entries) ? parsed.entries : [];
    let loaded = 0;
    for (const item of entries) {
      if (!Array.isArray(item) || item.length !== 2) continue;
      const [k, arr] = item;
      if (typeof k === 'string' && Array.isArray(arr) && arr.length === 4 && gtoBlueprintCacheV8.size < MAX_BLUEPRINT_ENTRIES_V8) {
        gtoBlueprintCacheV8.set(k, { fold: arr[0], call: arr[1], raise: arr[2], allin: arr[3] });
        loaded++;
      }
    }
    _blueprintLoadedFromDiskV18 = loaded;
    console.log(`[V18.1] Warm-loaded ${loaded} CFR blueprint states from ${BLUEPRINT_DISK_FILE_V18}`);
    return loaded;
  } catch (e) {
    console.warn('[V18.1] Failed to load blueprint from disk:', e.message);
    return 0;
  }
}

let _bpSavingAsyncV204 = false;
function saveBlueprintToDiskV18(force = false) {
  if (!force && (_blueprintDirtyCountV18 < 400 || _bpSavingAsyncV204)) return false;
  if (gtoBlueprintCacheV8.size === 0) return false;
  try {
    if (!fs.existsSync(DATA_DIR_V8)) fs.mkdirSync(DATA_DIR_V8, { recursive: true });
    const entries = [];
    for (const [k, v] of gtoBlueprintCacheV8.entries()) {
      entries.push([k, [v.fold || 0, v.call || 0, v.raise || 0, v.allin || 0]]);
    }
    const payload = JSON.stringify({ v: 181, savedAt: new Date().toISOString(), count: entries.length, entries });
    const tmp = BLUEPRINT_DISK_FILE_V18 + '.tmp';
    if (force) {
      const gz = zlib.gzipSync(Buffer.from(payload, 'utf8'), { level: 6 });
      fs.writeFileSync(tmp, gz);
      fs.renameSync(tmp, BLUEPRINT_DISK_FILE_V18);
      _blueprintDirtyCountV18 = 0;
      _blueprintLastSavedAtV18 = new Date().toISOString();
      return true;
    }
    _bpSavingAsyncV204 = true;
    zlib.gzip(Buffer.from(payload, 'utf8'), { level: 4 }, (err, gz) => {
      if (err) { _bpSavingAsyncV204 = false; return; }
      fs.promises.writeFile(tmp, gz)
        .then(() => fs.promises.rename(tmp, BLUEPRINT_DISK_FILE_V18))
        .then(() => { _blueprintDirtyCountV18 = 0; _blueprintLastSavedAtV18 = new Date().toISOString(); })
        .catch(() => {})
        .finally(() => { _bpSavingAsyncV204 = false; });
    });
    return true;
  } catch (e) {
    _bpSavingAsyncV204 = false;
    console.warn('[V18.1] Failed to save blueprint to disk:', e.message);
    return false;
  }
}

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

  // V20.0: 48-iteration Discounted CFR (DCFR with linear iteration weighting & board/blocker shift)
  const texBonus = (w.overbetPolarShift || 0) + (w.cbetFreqShift || 0) * 0.5;
  if (evs[2] > -50) evs[2] += texBonus;
  if (evs[1] > -50 && toCall > 0) evs[1] += (w.bluffCatchShift || 0);
  for (let it = 0; it < 64; it++) {
    const iterW = it + 1;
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
    for (let a = 0; a < 4; a++) stratSum[a] += strat[a] * iterW;
  }

  let probs = stratSum.map(v => v / 2080);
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
    _blueprintDirtyCountV18++;
  }
  return mix;
}

// Conservative Render Memory Guard (default 512MB unless RENDER_MEMORY_MB is explicitly set)
const SERVER_TOTAL_RAM_MB = Math.max(256, Number(process.env.RENDER_MEMORY_MB) || 512);
const SERVER_RESERVED_MB = Math.round(SERVER_TOTAL_RAM_MB * 0.25);
const AI_RAM_CEILING_MB = Math.max(240, SERVER_TOTAL_RAM_MB - SERVER_RESERVED_MB);
let _bgTrainerActive = process.env.ENABLE_BG_TRAINER === '1';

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
    diskPersistent: fs.existsSync('/data'),
    blueprintLoadedFromDisk: _blueprintLoadedFromDiskV18,
    blueprintLastSavedAt: _blueprintLastSavedAtV18,
    blueprintDiskKB: fs.existsSync(BLUEPRINT_DISK_FILE_V18) ? Number((fs.statSync(BLUEPRINT_DISK_FILE_V18).size / 1024).toFixed(1)) : 0
  };
}

function runAutonomousSelfPlayTickV8() {
  if (!_bgTrainerActive) return;
  if (typeof rooms !== 'undefined' && rooms.size > 0) return; // Zero CPU contention during live online games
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
    saveBlueprintToDiskV18(false);
  }
}


// =========================================================================
// V20.0 DISK-BACKED AI ENGINES:
// 1. 169 x 6 x 4 x 4 Preflop GTO Mixed-Frequency Matrix (/data/gto_preflop_matrix_v19.json.gz)
// 2. Postflop Board Texture & Blocker Equity Analyzer
// 3. Owner-Only Adaptive Exploit Profile (/data/owner_exploit_profile_v19.json)
// 4. 240-Puzzle High-Difficulty GTO Trainer & Wrong-Answer Notebook (/data/gto_puzzles_v19.json)
// =========================================================================
const PREFLOP_MATRIX_FILE_V19 = path.join(DATA_DIR_V8, 'gto_preflop_matrix_v19.json.gz');
const OWNER_EXPLOIT_FILE_V19 = path.join(OWNER_LOCK_DIR, 'owner_exploit_profile_v19.json');
const GTO_PUZZLES_PROGRESS_FILE_V19 = path.join(OWNER_LOCK_DIR, 'gto_puzzles_v19.json');

const PREFLOP_RANKS_V19 = ['A', 'K', 'Q', 'J', 'T', '9', '8', '7', '6', '5', '4', '3', '2'];
const PREFLOP_POS_V19 = ['UTG', 'MP', 'CO', 'BTN', 'SB', 'BB'];
const PREFLOP_STACKS_V19 = [100, 50, 25, 15];
const PREFLOP_SPOTS_V19 = ['RFI', 'vsOpen', 'vs3Bet', 'vs4Bet'];
let gtoPreflopMatrixV19 = {};

function rankNumToCharV19(r) {
  if (r === 14) return 'A';
  if (r === 13) return 'K';
  if (r === 12) return 'Q';
  if (r === 11) return 'J';
  if (r === 10) return 'T';
  return String(r);
}

function canonicalHandKeyV19(cards) {
  if (!Array.isArray(cards) || cards.length < 2) return null;
  const r1 = Number(cards[0].rank || 0), r2 = Number(cards[1].rank || 0);
  if (!r1 || !r2) return null;
  const hi = Math.max(r1, r2), lo = Math.min(r1, r2);
  const c1 = rankNumToCharV19(hi), c2 = rankNumToCharV19(lo);
  if (hi === lo) return c1 + c2;
  const suited = cards[0].suit && cards[1].suit && cards[0].suit === cards[1].suit;
  return c1 + c2 + (suited ? 's' : 'o');
}

function scoreCanonicalHandV19(hiIdx, loIdx, suited) {
  // hiIdx, loIdx in 0..12 where 0='A', 12='2'
  const pair = hiIdx === loIdx;
  if (pair) return 100 - hiIdx * 3.1; // AA=100, KK=96.9, ..., 22=62.8
  const gap = Math.abs(loIdx - hiIdx) - 1;
  const hiVal = 14 - hiIdx, loVal = 14 - loIdx;
  let sc = hiVal * 4.4 + loVal * 2.1;
  if (suited) sc += 8.5;
  if (gap === 0) sc += 5.5;
  else if (gap === 1) sc += 2.8;
  else if (gap === 2) sc += 0.5;
  else sc -= Math.min(10, gap * 1.8);
  // Wheel Ace suited bonus (A5s-A2s blocker & straight equity)
  if (hiIdx === 0 && suited && loVal <= 5) sc += 7.5;
  return Math.max(12, Math.min(96, Number(sc.toFixed(1))));
}

function buildPreflopMatrixV19() {
  const mat = {};
  const rfiCut = { UTG: 70, MP: 64, CO: 56, BTN: 43, SB: 46, BB: 40 };
  const vsOpen3B = { UTG: 82, MP: 79, CO: 76, BTN: 73, SB: 75, BB: 77 };
  const vsOpenCall = { UTG: 73, MP: 67, CO: 61, BTN: 53, SB: 63, BB: 45 };

  for (let i = 0; i < 13; i++) {
    for (let j = i; j < 13; j++) {
      const combos = i === j ? [false] : [true, false];
      for (const suited of combos) {
        const hand = i === j ? (PREFLOP_RANKS_V19[i] + PREFLOP_RANKS_V19[j]) : (PREFLOP_RANKS_V19[i] + PREFLOP_RANKS_V19[j] + (suited ? 's' : 'o'));
        const sc = scoreCanonicalHandV19(i, j, suited);
        const isWheelBlocker = (i === 0 && suited && j >= 9); // A5s-A2s
        const isSuitedConn = (suited && j - i === 1 && i >= 4 && i <= 9); // T9s-54s
        const isPremium = sc >= 89; // QQ+, AK

        for (const pos of PREFLOP_POS_V19) {
          for (const stack of PREFLOP_STACKS_V19) {
            for (const spot of PREFLOP_SPOTS_V19) {
              let f = 0, c = 0, r = 0, a = 0, sizeBB = 2.5;
              if (spot === 'RFI') {
                const cut = rfiCut[pos] - (stack <= 15 ? 4 : 0);
                if (stack <= 15 && sc >= cut + 2) {
                  // 15BB ICM Push/Fold & min-raise mix
                  if (sc >= 88) { r = 65; a = 35; sizeBB = 2.0; }
                  else if (sc >= cut + 8) { a = 85; r = 15; sizeBB = 15; }
                  else { a = 60; f = 40; sizeBB = 15; }
                } else if (sc >= cut + 6) {
                  r = 100; sizeBB = (pos === 'BTN' || pos === 'CO') ? 2.3 : (pos === 'SB' ? 3.0 : 2.5);
                } else if (sc >= cut - 3) {
                  r = Math.round(35 + (sc - (cut - 3)) * 6.5);
                  c = pos === 'SB' ? Math.min(35, 100 - r) : 0;
                  f = Math.max(0, 100 - r - c);
                  sizeBB = pos === 'SB' ? 3.0 : 2.5;
                } else {
                  f = 100;
                }
              } else if (spot === 'vsOpen') {
                const c3 = vsOpen3B[pos], cc = vsOpenCall[pos];
                if (isPremium) {
                  r = stack <= 25 ? 35 : 92; a = stack <= 25 ? 65 : 8; sizeBB = 9.0;
                } else if (sc >= c3) {
                  r = stack <= 25 ? 40 : 75; a = stack <= 25 ? 45 : 5; c = Math.max(0, 100 - r - a); sizeBB = 8.5;
                } else if ((isWheelBlocker || isSuitedConn) && (pos === 'BTN' || pos === 'SB' || pos === 'BB')) {
                  // Polarized GTO 3-bet bluff mix
                  r = isWheelBlocker ? 65 : 35; c = isWheelBlocker ? 35 : 50; f = Math.max(0, 100 - r - c); sizeBB = 9.0;
                } else if (sc >= cc) {
                  c = 80; r = 10; f = 10; sizeBB = 8.0;
                } else if (sc >= cc - 5 && pos === 'BB') {
                  c = 55; f = 45;
                } else {
                  f = 100;
                }
              } else if (spot === 'vs3Bet') {
                if (sc >= 94) { // AA, KK, AKs
                  r = stack <= 50 ? 35 : 80; a = stack <= 50 ? 65 : 20; sizeBB = 22;
                } else if (sc >= 87) { // QQ, JJ, AKo
                  r = 45; c = 45; a = stack <= 25 ? 10 : 10; sizeBB = 21;
                } else if (isWheelBlocker && stack >= 50) {
                  r = 45; c = 25; f = 30; sizeBB = 22; // 4-bet bluff blocker
                } else if (sc >= 74) {
                  c = 70; f = 30;
                } else {
                  f = 100;
                }
              } else {
                // vs4Bet
                if (sc >= 96) { a = 95; c = 5; sizeBB = stack; }
                else if (sc >= 90) { a = 60; c = 35; f = 5; sizeBB = stack; }
                else if (sc >= 84) { c = 40; a = 15; f = 45; }
                else { f = 100; }
              }
              const s = f + c + r + a || 100;
              const nf = Math.round(f * 100 / s), nc = Math.round(c * 100 / s), nr = Math.round(r * 100 / s);
              const na = Math.max(0, 100 - nf - nc - nr);
              mat[`${hand}|${pos}|${stack}|${spot}`] = [nf, nc, nr, na, sizeBB, Math.round(sc)];
            }
          }
        }
      }
    }
  }
  return mat;
}

function initPreflopMatrixV19() {
  try {
    if (fs.existsSync(PREFLOP_MATRIX_FILE_V19)) {
      const raw = zlib.gunzipSync(fs.readFileSync(PREFLOP_MATRIX_FILE_V19)).toString('utf8');
      const parsed = JSON.parse(raw);
      if (parsed && parsed.matrix && Object.keys(parsed.matrix).length >= 15000) {
        gtoPreflopMatrixV19 = parsed.matrix;
        console.log(`[V20.0] Loaded ${Object.keys(gtoPreflopMatrixV19).length} Preflop GTO matrix entries from ${PREFLOP_MATRIX_FILE_V19}`);
        return;
      }
    }
  } catch (e) {
    console.warn('[V20.0] Preflop matrix reload fallback:', e.message);
  }
  gtoPreflopMatrixV19 = buildPreflopMatrixV19();
  try {
    if (!fs.existsSync(DATA_DIR_V8)) fs.mkdirSync(DATA_DIR_V8, { recursive: true });
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify({ v: 190, count: Object.keys(gtoPreflopMatrixV19).length, matrix: gtoPreflopMatrixV19 }), 'utf8'), { level: 6 });
    const tmp = PREFLOP_MATRIX_FILE_V19 + '.tmp';
    fs.writeFileSync(tmp, gz);
    fs.renameSync(tmp, PREFLOP_MATRIX_FILE_V19);
    console.log(`[V20.0] Generated & persisted ${Object.keys(gtoPreflopMatrixV19).length} Preflop GTO entries (${(gz.length / 1024).toFixed(1)} KB gz)`);
  } catch (e) {
    console.warn('[V20.0] Failed saving preflop matrix:', e.message);
  }
}

function lookupPreflopGtoV19(cards, position, stackBB, spot) {
  const hand = typeof cards === 'string' ? cards : canonicalHandKeyV19(cards);
  if (!hand) return null;
  const pos = PREFLOP_POS_V19.includes(position) ? position : 'BTN';
  const st = stackBB <= 18 ? 15 : (stackBB <= 35 ? 25 : (stackBB <= 70 ? 50 : 100));
  const sp = PREFLOP_SPOTS_V19.includes(spot) ? spot : 'RFI';
  const entry = gtoPreflopMatrixV19[`${hand}|${pos}|${st}|${sp}`];
  if (!entry) return null;
  return {
    hand, pos, stackBucket: st, spot: sp,
    mix: { fold: entry[0], call: entry[1], raise: entry[2], allin: entry[3] },
    sizeBB: entry[4],
    strengthScore: entry[5]
  };
}

function analyzeBoardAndBlockersV19(holeCards, boardCards) {
  if (!Array.isArray(boardCards) || boardCards.length < 3 || !Array.isArray(holeCards) || holeCards.length < 2) {
    return { wetness: 0.3, hasNutFlushBlocker: false, hasStraightBlocker: false, textureTag: '翻前阶段', blockerNote: '' };
  }
  const suitCnt = {};
  const rankCnt = {};
  for (const c of boardCards) {
    suitCnt[c.suit] = (suitCnt[c.suit] || 0) + 1;
    rankCnt[c.rank] = (rankCnt[c.rank] || 0) + 1;
  }
  const maxSuitEntry = Object.entries(suitCnt).sort((a, b) => b[1] - a[1])[0] || ['', 0];
  const maxSuit = maxSuitEntry[0], maxSuitN = maxSuitEntry[1];
  const isPaired = Object.values(rankCnt).some(v => v >= 2);
  const uniqRanks = [...new Set(boardCards.map(c => Number(c.rank)))].sort((a, b) => a - b);
  let connPairs = 0;
  for (let i = 1; i < uniqRanks.length; i++) if (uniqRanks[i] - uniqRanks[i - 1] <= 2) connPairs++;

  let wetness = 0.25;
  if (maxSuitN >= 3) wetness += 0.38;
  else if (maxSuitN === 2) wetness += 0.16;
  if (connPairs >= 2) wetness += 0.25;
  else if (connPairs === 1) wetness += 0.10;
  if (isPaired) wetness -= 0.08;
  wetness = Math.max(0.1, Math.min(0.95, Number(wetness.toFixed(2))));

  const hasNutFlushBlocker = maxSuitN >= 3 && holeCards.some(c => c.suit === maxSuit && (c.rank === 14 || c.rank === 13));
  const topBoardRank = uniqRanks[uniqRanks.length - 1] || 10;
  const hasStraightBlocker = connPairs >= 2 && holeCards.some(c => Math.abs(Number(c.rank) - topBoardRank) <= 2);

  const textureTag = maxSuitN >= 3 ? '同花面' : (isPaired ? '公对牌面' : (connPairs >= 2 ? '湿润连接面' : '干燥牌面'));
  const notes = [];
  if (hasNutFlushBlocker) notes.push('持有坚果同花阻断牌（有利极化施压/半诈唬）');
  if (hasStraightBlocker) notes.push('持有顺子关键阻断牌');
  return { wetness, hasNutFlushBlocker, hasStraightBlocker, textureTag, blockerNote: notes.join(' · ') };
}

// 3. Owner-Only Adaptive Exploit Profile
function loadOwnerExploitV19() {
  try {
    if (fs.existsSync(OWNER_EXPLOIT_FILE_V19)) {
      const p = JSON.parse(fs.readFileSync(OWNER_EXPLOIT_FILE_V19, 'utf8'));
      if (p && typeof p === 'object') return p;
    }
  } catch (_) {}
  return {
    enabled: false,
    hands: 0, vpipHands: 0, pfrHands: 0, faced3Bet: 0, folded3Bet: 0,
    riverFacedBet: 0, riverCalled: 0, postAggr: 0, postPass: 0,
    updatedAt: null
  };
}

function saveOwnerExploitV19(prof) {
  try {
    if (!fs.existsSync(OWNER_LOCK_DIR)) fs.mkdirSync(OWNER_LOCK_DIR, { recursive: true });
    prof.updatedAt = new Date().toISOString();
    const tmp = OWNER_EXPLOIT_FILE_V19 + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(prof), 'utf8');
    fs.renameSync(tmp, OWNER_EXPLOIT_FILE_V19);
  } catch (_) {}
}

function computeExploitAdjustmentsV19(p) {
  const n = Math.max(1, p.hands || 0);
  const vpipPct = p.hands ? Math.round((p.vpipHands / n) * 100) : 25;
  const pfrPct = p.hands ? Math.round((p.pfrHands / n) * 100) : 18;
  const riverCallPct = p.riverFacedBet ? Math.round((p.riverCalled / p.riverFacedBet) * 100) : 40;
  const af = p.postPass > 0 ? Number((p.postAggr / p.postPass).toFixed(2)) : 2.0;

  let bot3BetBoost = 0, botRiverBluffShift = 0, botValueThinShift = 0;
  const warnings = [];
  if (p.hands >= 6) {
    if (vpipPct > 36) {
      bot3BetBoost = 0.14;
      warnings.push(`你历史入池率 VPIP ${vpipPct}% 偏松，进化大师会提高 3-Bet 隔离频率`);
    }
    if (riverCallPct > 55 && p.riverFacedBet >= 3) {
      botRiverBluffShift = -0.18;
      botValueThinShift = 0.16;
      warnings.push(`你河牌跟注率 ${riverCallPct}% 偏高，进化大师会减少诈唬并做更薄价值重注`);
    } else if (riverCallPct < 25 && p.riverFacedBet >= 3) {
      botRiverBluffShift = 0.16;
      warnings.push(`你河牌弃牌偏多，进化大师会增加河牌极化诈唬压力`);
    }
    if (af < 1.3) {
      bot3BetBoost += 0.08;
      warnings.push(`翻后激进度 AF=${af} 偏被动，大师会更频繁抢夺底池主动权`);
    }
  }
  return {
    vpipPct, pfrPct, riverCallPct, af,
    adjustments: {
      bot3BetBoost: Number(bot3BetBoost.toFixed(2)),
      botRiverBluffShift: Number(botRiverBluffShift.toFixed(2)),
      botValueThinShift: Number(botValueThinShift.toFixed(2))
    },
    warnings
  };
}

// 4. 240-Puzzle High-Difficulty GTO Library
const GTO_PUZZLE_BANK_V19 = (function generate240Puzzles() {
  const templates = [
    {
      cat: 'river_bluffcatch', catLabel: '河牌抓诈与阻断牌',
      spots: [
        { hole: ['A♠', 'Q♦'], board: ['K♠', '9♠', '4♣', '2♥', '7♠'], pos: 'BB', stackBB: 95, potBB: 24, toCallBB: 18, villain: 'BTN 河牌 75% 底池重注 (18BB)', best: 'raise', mix: { fold: 10, call: 25, raise: 65, allin: 0 }, evLoss: { fold: 1.85, call: 0.72, raise: 0, allin: 1.4 }, explain: '你持有坚果同花阻断牌 A♠，对手极难持有坚果同花；直接转化为河牌极化反加诈唬（或抓诈）EV 远高于盲目弃牌。' },
        { hole: ['J♥', 'J♦'], board: ['A♠', '8♣', '5♦', '3♠', '2♣'], pos: 'CO', stackBB: 88, potBB: 18, toCallBB: 22, villain: 'BB 河牌超池 120% 重注 (22BB)', best: 'fold', mix: { fold: 82, call: 18, raise: 0, allin: 0 }, evLoss: { fold: 0, call: 2.35, raise: 4.8, allin: 6.1 }, explain: '面对河牌超池极化下注，你需要 >35% 胜率；JJ 既打不过任何 Ax 也未阻断对手顺子/暗三条价值组合，GTO 果断弃牌止损。' },
        { hole: ['K♣', 'Q♣'], board: ['K♦', 'T♠', '6♥', '4♠', '9♦'], pos: 'BTN', stackBB: 100, potBB: 20, toCallBB: 10, villain: 'SB 河牌半池下注 (10BB)', best: 'call', mix: { fold: 5, call: 88, raise: 7, allin: 0 }, evLoss: { fold: 3.1, call: 0, raise: 1.55, allin: 3.9 }, explain: '顶对好踢脚面对半池只需 25% 胜率，牌面错失黑桃听牌较多，KQ 是标准抓诈牌；加注会被更好牌跟注而打跑所有诈唬，跟注最优。' },
        { hole: ['A♦', '5♦'], board: ['Q♦', '8♦', '3♣', 'K♠', '2♦'], pos: 'BTN', stackBB: 105, potBB: 28, toCallBB: 0, villain: 'BB 河牌过牌', best: 'raise', mix: { fold: 0, call: 8, raise: 78, allin: 14 }, evLoss: { fold: 9.0, call: 5.4, raise: 0, allin: 0.85 }, explain: '河牌击中坚果同花且位置有利，对手过牌范围含大量 Kx/Qx/小同花，必须做 75%~100% 价值重注榨取最大 EV。' }
      ]
    },
    {
      cat: 'icm_15bb', catLabel: '15BB 泡沫期 ICM',
      spots: [
        { hole: ['A♥', '7♣'], board: [], pos: 'BTN', stackBB: 15, potBB: 2.5, toCallBB: 1, villain: '前位全弃，泡沫期盲注 1/2', best: 'allin', mix: { fold: 8, call: 0, raise: 22, allin: 70 }, evLoss: { fold: 1.15, call: 1.6, raise: 0.35, allin: 0 }, explain: '15BB 筹码深度在 BTN 位持 A7o 具备极佳 A 阻断牌，直接全下施压盲注位 ICM 压力，收盲 EV 显著优于平跟或弃牌。' },
        { hole: ['5♠', '5♦'], board: [], pos: 'UTG', stackBB: 14, potBB: 2.5, toCallBB: 1, villain: '8人桌前位开局，后位多名深码', best: 'fold', mix: { fold: 68, call: 0, raise: 12, allin: 20 }, evLoss: { fold: 0, call: 1.9, raise: 0.85, allin: 0.92 }, explain: '8人桌泡沫期 UTG 后方有 7 名玩家，14BB 持 55 全下遇强牌风险过高，在 ICM 惩罚下小对子前位应偏紧弃牌。' },
        { hole: ['K♠', 'J♠'], board: [], pos: 'SB', stackBB: 16, potBB: 4.5, toCallBB: 2, villain: 'BTN 2.2BB 开池，BB 18BB', best: 'allin', mix: { fold: 5, call: 15, raise: 0, allin: 80 }, evLoss: { fold: 1.45, call: 0.82, raise: 0.9, allin: 0 }, explain: 'BTN 开池范围很宽，16BB 在 SB 持 KJs 拥有高牌力与同花连张韧性，直接再全下（Reshove）弃牌率极高且被跟注也有可观胜率。' },
        { hole: ['Q♦', '9♦'], board: [], pos: 'CO', stackBB: 15, potBB: 2.5, toCallBB: 1, villain: 'UTG/MP 弃牌，盲注偏紧', best: 'raise', mix: { fold: 12, call: 0, raise: 68, allin: 20 }, evLoss: { fold: 0.95, call: 1.3, raise: 0, allin: 0.42 }, explain: '15BB 在 CO 位持 Q9s 适合 2BB 最小开池偷盲，既给盲注施压又保留面对 3-Bet 全下时安全弃牌的弹性。' }
      ]
    },
    {
      cat: '3bet_cbet', catLabel: '3-Bet 底池翻牌圈',
      spots: [
        { hole: ['A♣', 'K♦'], board: ['Q♠', '7♦', '2♣'], pos: 'BTN', stackBB: 92, potBB: 19, toCallBB: 0, villain: 'CO 翻前跟注你的 3-Bet，翻牌过牌', best: 'raise', mix: { fold: 0, call: 18, raise: 82, allin: 0 }, evLoss: { fold: 5.0, call: 0.65, raise: 0, allin: 2.9 }, explain: '干燥 Q 高牌面你作为 3-Bet 进攻方具备极强范围与坚果优势（AA/KK/QQ/AQ），持 AKo 用 1/3 底池高频持续下注能轻松打走对手中小口袋对和听牌。' },
        { hole: ['A♥', '5♥'], board: ['9♣', '8♣', '6♦'], pos: 'SB', stackBB: 88, potBB: 21, toCallBB: 0, villain: 'BTN 跟注你的 3-Bet，翻牌行动到你', best: 'call', mix: { fold: 0, call: 78, raise: 22, allin: 0 }, evLoss: { fold: 4.0, call: 0, raise: 0.95, allin: 3.4 }, explain: '9-8-6 湿润中低连接面极度利好 BTN 跟注范围（大量两对/顺子/暗三条），SB 逆位置无听牌 A5s 应高频过牌控池而非盲目 C-Bet。' },
        { hole: ['T♠', 'T♦'], board: ['J♥', '5♣', '2♠'], pos: 'CO', stackBB: 90, potBB: 20, toCallBB: 7, villain: 'BTN 3-Bet 进攻方翻牌 1/3 池持续下注 (7BB)', best: 'call', mix: { fold: 4, call: 90, raise: 6, allin: 0 }, evLoss: { fold: 2.8, call: 0, raise: 1.3, allin: 4.1 }, explain: '面对 1/3 小尺度高频 C-Bet，第二大对子 TT 领先对手大量空气与低对，标准跟注控池并保护过牌跟注范围。' },
        { hole: ['Q♠', 'Q♥'], board: ['A♦', '9♠', '4♠'], pos: 'BTN', stackBB: 94, potBB: 22, toCallBB: 0, villain: 'BB 跟注 3-Bet 后过牌', best: 'call', mix: { fold: 0, call: 74, raise: 26, allin: 0 }, evLoss: { fold: 5.0, call: 0, raise: 0.58, allin: 2.7 }, explain: 'A 高面 QQ 属于典型中等摊牌价值牌（抓诈强但被 Ax 压制），且持 Q♠ 阻断黑桃听牌，翻牌后位过牌控池可防止底池失控。' }
      ]
    },
    {
      cat: 'wet_control', catLabel: '湿润牌面控池',
      spots: [
        { hole: ['K♥', 'Q♦'], board: ['K♠', 'J♠', 'T♣'], pos: 'CO', stackBB: 96, potBB: 14, toCallBB: 0, villain: 'BB 过牌', best: 'call', mix: { fold: 0, call: 72, raise: 28, allin: 0 }, evLoss: { fold: 4.0, call: 0, raise: 0.62, allin: 2.8 }, explain: 'K-J-T 单张成顺湿润面，KQ 虽为顶对+两端顺子听牌，但在多人或宽防守池中过牌控池可防被过牌加注逼出底池，同时延迟转牌拿价值。' },
        { hole: ['9♠', '8♠'], board: ['T♠', '7♦', '2♠'], pos: 'BTN', stackBB: 100, potBB: 12, toCallBB: 4, villain: 'SB 翻牌下注 4BB', best: 'raise', mix: { fold: 0, call: 32, raise: 68, allin: 0 }, evLoss: { fold: 4.2, call: 0.45, raise: 0, allin: 1.6 }, explain: '同花听牌 + 两端顺子听牌（15 张强补牌，胜率超过 54%！），具备极强底池权益，直接加注半诈唬既能夺取弃牌率也能为成牌做大底池。' },
        { hole: ['A♦', 'J♦'], board: ['J♣', '9♥', '8♥'], pos: 'MP', stackBB: 95, potBB: 16, toCallBB: 12, villain: 'BB 翻牌 3/4 池反主动下注 (12BB)', best: 'call', mix: { fold: 15, call: 75, raise: 10, allin: 0 }, evLoss: { fold: 1.9, call: 0, raise: 1.25, allin: 3.5 }, explain: '顶对顶踢脚在湿润面面对领先下注不应轻易弃牌，但加注只会把底池打大到对手两对/顺子手里，先跟注评估转牌安全度最优。' },
        { hole: ['7♣', '7♥'], board: ['7♠', '6♠', '5♦'], pos: 'BTN', stackBB: 100, potBB: 15, toCallBB: 0, villain: 'BB 过牌', best: 'raise', mix: { fold: 0, call: 10, raise: 90, allin: 0 }, evLoss: { fold: 6.0, call: 1.75, raise: 0, allin: 1.2 }, explain: '顶暗三条在极度湿润的 7-6-5 牌面绝不能慢打！必须用 66%~75% 重注向大量听牌收费并保护手牌。' }
      ]
    },
    {
      cat: 'turn_overbet', catLabel: '转牌极化超池',
      spots: [
        { hole: ['A♠', 'T♠'], board: ['A♣', '8♦', '3♥', '2♣'], pos: 'BTN', stackBB: 90, potBB: 18, toCallBB: 0, villain: 'BB 翻牌跟注后转牌过牌', best: 'raise', mix: { fold: 0, call: 25, raise: 75, allin: 0 }, evLoss: { fold: 5.0, call: 0.55, raise: 0, allin: 2.1 }, explain: '转牌 2♣ 为空白张，BTN 持有顶对中踢脚在安全牌面可以继续施压 50%~66% 拿薄价值，同时保护手牌免受免费河牌反超。' },
        { hole: ['6♠', '5♠'], board: ['K♦', '9♠', '3♠', 'A♥'], pos: 'CO', stackBB: 92, potBB: 20, toCallBB: 0, villain: 'BB 翻牌跟注后转牌过牌', best: 'raise', mix: { fold: 0, call: 30, raise: 70, allin: 0 }, evLoss: { fold: 4.0, call: 0.48, raise: 0, allin: 2.4 }, explain: '转牌发出 A♥ 极大增强 CO 进攻方范围优势，持黑桃同花听牌可借高张惊悚牌开出转牌二枪半诈唬，迫使对手 Kx/9x 陷入两难。' },
        { hole: ['Q♣', 'J♣'], board: ['Q♦', '9♦', '4♠', 'K♠'], pos: 'BB', stackBB: 86, potBB: 24, toCallBB: 28, villain: 'BTN 转牌 115% 超池下注 (28BB)', best: 'fold', mix: { fold: 76, call: 24, raise: 0, allin: 0 }, evLoss: { fold: 0, call: 1.95, raise: 4.5, allin: 5.8 }, explain: '转牌 K♠ 让对手大量 Kx 听牌反超且超池下注极度极化，QJ 变成第二大对子弱踢脚且无方块/黑桃阻断，面对超池重注应纪律弃牌。' },
        { hole: ['8♦', '8♣'], board: ['Q♥', '8♠', '4♣', '2♦'], pos: 'BTN', stackBB: 98, potBB: 22, toCallBB: 0, villain: 'BB 过牌', best: 'raise', mix: { fold: 0, call: 5, raise: 90, allin: 5 }, evLoss: { fold: 8.0, call: 2.1, raise: 0, allin: 1.1 }, explain: '干燥牌面击中中暗三条且无同花/顺子威胁，面对对手封顶范围（大量 Qx），转牌直接打 120% 超池价值下注能为河牌全下铺垫 SPR。' }
      ]
    }
  ];

  // Expand cleanly to 240 unique puzzles with varied stack/pot/suit rotations
  const bank = [];
  const suitRot = [
    { '♠': '♠', '♥': '♥', '♦': '♦', '♣': '♣' },
    { '♠': '♥', '♥': '♣', '♦': '♠', '♣': '♦' },
    { '♠': '♦', '♥': '♠', '♦': '♣', '♣': '♥' },
    { '♠': '♣', '♥': '♦', '♦': '♥', '♣': '♠' }
  ];
  const remapCard = (c, m) => c.slice(0, -1) + (m[c.slice(-1)] || c.slice(-1));
  let pid = 1;
  for (let round = 0; round < 12; round++) {
    const sm = suitRot[round % 4];
    const scale = round < 4 ? 1 : (round < 8 ? 1.1 : 0.9);
    for (const grp of templates) {
      for (const sp of grp.spots) {
        bank.push({
          id: `pz_${pid}`,
          idx: pid,
          cat: grp.cat,
          catLabel: grp.catLabel,
          hole: sp.hole.map(c => remapCard(c, sm)),
          board: sp.board.map(c => remapCard(c, sm)),
          pos: sp.pos,
          stackBB: Math.max(12, Math.round(sp.stackBB * scale)),
          potBB: Number((sp.potBB * scale).toFixed(1)),
          toCallBB: Number((sp.toCallBB * scale).toFixed(1)),
          villain: sp.villain,
          best: sp.best,
          mix: sp.mix,
          evLoss: sp.evLoss,
          explain: sp.explain
        });
        pid++;
      }
    }
  }
  return bank;
})();

function loadPuzzleProgressV19() {
  try {
    if (fs.existsSync(GTO_PUZZLES_PROGRESS_FILE_V19)) {
      const p = JSON.parse(fs.readFileSync(GTO_PUZZLES_PROGRESS_FILE_V19, 'utf8'));
      if (p && typeof p === 'object') return p;
    }
  } catch (_) {}
  return { solved: 0, correct: 0, streak: 0, bestStreak: 0, wrongIds: [], solvedIds: [] };
}

function savePuzzleProgressV19(prog) {
  try {
    if (!fs.existsSync(OWNER_LOCK_DIR)) fs.mkdirSync(OWNER_LOCK_DIR, { recursive: true });
    const tmp = GTO_PUZZLES_PROGRESS_FILE_V19 + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(prog), 'utf8');
    fs.renameSync(tmp, GTO_PUZZLES_PROGRESS_FILE_V19);
  } catch (_) {}
}

initPreflopMatrixV19();

loadPersistentStoreV8();
loadBlueprintFromDiskV18();
const _bgTrainerInterval = _bgTrainerActive ? setInterval(runAutonomousSelfPlayTickV8, 3500) : null;
const _bpPeriodicSaveV18 = _bgTrainerActive ? setInterval(() => saveBlueprintToDiskV18(false), 300000) : null;
if (_bpPeriodicSaveV18 && _bpPeriodicSaveV18.unref) _bpPeriodicSaveV18.unref();
if (_bgTrainerInterval && _bgTrainerInterval.unref) _bgTrainerInterval.unref();


// =========================================================================
// V8.5 PERSISTENT ACCOUNTS (/data) + MULTIPLAYER SIC BO HALL + 3P BLACKJACK
// =========================================================================
const ACCOUNTS_FILE_V85 = path.join(DATA_DIR_V8, 'poker_accounts_v85.json');
const accountsStoreV85 = { users: {}, tokens: {} };

function loadAccountsV85() {
  try { if (fs.existsSync(ACCOUNTS_FILE_V85)) fs.unlinkSync(ACCOUNTS_FILE_V85); } catch (_) {}
  return; // V15.0: zero server-side player accounts or point ledgers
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

// V20.0+ multiplayer SicBo is disabled; keep ticker off to eliminate idle 1s CPU wakeups
const _sicboTicker = null;
if (false) setInterval(() => {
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
if (_sicboTicker && _sicboTicker.unref) _sicboTicker.unref();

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
const ART_ASSETS_V90 = {"bg-vip-hall.webp":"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","card-cash.webp":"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","card-tourney.webp":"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","card-triton.webp":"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","card-solo.webp":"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","card-sicbo.webp":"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","card-bj.webp":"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"};

const server = http.createServer((req, res) => {
  try {
    const u = new URL(req.url || '/', 'http://localhost');
    if (u.pathname === '/api/challenge/leaderboard' && req.method === 'GET') {
      const game = u.searchParams.get('game') === 'sicbo' ? 'sicbo' : 'bj';
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: true, game, top10: challengeLB[game] || [] }));
      return;
    }
    if (u.pathname === '/api/challenge/submit' && req.method === 'POST') {
      let body = '';
      req.on('data', c => { body += c; if (body.length > 4096) req.destroy(); });
      req.on('end', () => {
        try {
          const d = JSON.parse(body || '{}');
          const out = submitChallengeScore(d.game, d.name, d.score, d.hands);
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: true, ...out }));
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false }));
        }
      });
      return;
    }
  } catch (_) {}

  const urlPath = (req.url || '/').split('?')[0];
  // === V15.0 Compliance Guards: PWA Disabled + Cloud Accounts Disabled (Zero Server Point Ledgers) ===
  if (urlPath === '/manifest.json' || urlPath === '/sw.js' || urlPath === '/icon-192.png' || urlPath === '/icon-512.png') {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('PWA disabled');
    return;
  }
  if (urlPath.startsWith('/api/auth/') || urlPath.startsWith('/api/account/')) {
    res.writeHead(410, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: '云账户与服务器积分存储功能已下线' }));
    return;
  }
  if (urlPath === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size, uptimeSec: Math.floor(process.uptime()), memory: getMemoryBudgetTelemetryV8() }));
    return;
  }
  if (urlPath === '/manifest.json') {
    res.writeHead(200, { 'Content-Type': 'application/manifest+json; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
    res.end(JSON.stringify({
      name: '金麟杯 · 德州扑克俱乐部',
      short_name: '金麟德州',
      description: '金麟德州策略训练馆德州扑克 · AI CFR 辅助 · 猜大小 · 21点',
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

  // V20.0 Owner-Only 50-Hand AI Texas Hold'em Review Endpoints
  if (urlPath === '/api/owner/reviews' && req.method === 'GET') {
    const hdrToken = String(req.headers['x-owner-device-token'] || parseCookieToken(req) || '').trim();
    if (!isAuthorizedOwnerDevice(hdrToken)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '仅限已绑定的唯一开房者设备访问个人 50 手复盘档案' }));
      return;
    }
    const store = loadOwnerReviewsV18();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, maxHands: OWNER_REVIEW_MAX_HANDS, maxStarred: OWNER_REVIEW_MAX_STARRED, hands: store.hands, sessions: store.sessions, starred: store.starred || [] }));
    return;
  }
  if (urlPath === '/api/owner/reviews' && req.method === 'DELETE') {
    const hdrToken = String(req.headers['x-owner-device-token'] || parseCookieToken(req) || '').trim();
    if (!isAuthorizedOwnerDevice(hdrToken)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '仅限已绑定的唯一开房者设备清空复盘档案' }));
      return;
    }
    const _prevSt = loadOwnerReviewsV18(); saveOwnerReviewsV18({ hands: [], sessions: [], starred: _prevSt.starred || [] });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (urlPath === '/api/owner/reviews/hand' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk; if (body.length > 32768) req.destroy(); });
    req.on('end', () => {
      try {
        const data = JSON.parse(body || '{}');
        const tok = String(data.deviceToken || req.headers['x-owner-device-token'] || parseCookieToken(req) || '').trim();
        if (!isAuthorizedOwnerDevice(tok)) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: '仅限唯一开房者设备写入复盘' }));
          return;
        }
        const hand = data.hand;
        if (!hand || typeof hand !== 'object' || !hand.id) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: '无效的手牌复盘数据' }));
          return;
        }
        const store = loadOwnerReviewsV18();
        store.hands = [hand, ...store.hands.filter(h => h && h.id !== hand.id)].slice(0, OWNER_REVIEW_MAX_HANDS);
        saveOwnerReviewsV18(store);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, count: store.hands.length, maxHands: OWNER_REVIEW_MAX_HANDS }));
      } catch (_) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: '请求格式错误' }));
      }
    });
    return;
  }
  if (urlPath === '/api/owner/reviews/session' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk; if (body.length > 65536) req.destroy(); });
    req.on('end', () => {
      try {
        const data = JSON.parse(body || '{}');
        const tok = String(data.deviceToken || req.headers['x-owner-device-token'] || parseCookieToken(req) || '').trim();
        if (!isAuthorizedOwnerDevice(tok)) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: '仅限唯一开房者设备写入单盘总结' }));
          return;
        }
        const session = data.session;
        if (!session || typeof session !== 'object' || !session.sessionId) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: '无效的单盘复盘数据' }));
          return;
        }
        const store = loadOwnerReviewsV18();
        store.sessions = [session, ...store.sessions.filter(s => s && s.sessionId !== session.sessionId)].slice(0, OWNER_REVIEW_MAX_SESSIONS);
        saveOwnerReviewsV18(store);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, sessionCount: store.sessions.length }));
      } catch (_) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: '请求格式错误' }));
      }
    });
    return;
  }

  // V20.0 Star / Unstar Permanent Favorite Hand (max 100, never overwritten by 50-hand FIFO)
  if (urlPath === '/api/owner/reviews/star' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk; if (body.length > 32768) req.destroy(); });
    req.on('end', () => {
      try {
        const data = JSON.parse(body || '{}');
        const tok = String(data.deviceToken || req.headers['x-owner-device-token'] || parseCookieToken(req) || '').trim();
        if (!isAuthorizedOwnerDevice(tok)) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: '仅限唯一开房者设备收藏牌谱' }));
          return;
        }
        const store = loadOwnerReviewsV18();
        const handId = String(data.handId || (data.hand && data.hand.id) || '');
        if (!handId) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false })); return; }
        const exists = (store.starred || []).some(h => h && h.id === handId);
        let isStarred = false;
        if (exists) {
          store.starred = store.starred.filter(h => h && h.id !== handId);
          isStarred = false;
        } else {
          const target = data.hand || store.hands.find(h => h && h.id === handId);
          if (target) {
            store.starred = [{ ...target, starredAt: Date.now() }, ...(store.starred || [])].slice(0, OWNER_REVIEW_MAX_STARRED);
            isStarred = true;
          }
        }
        saveOwnerReviewsV18(store);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, isStarred, starredCount: store.starred.length }));
      } catch (_) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false }));
      }
    });
    return;
  }

  // V20.0 Owner Adaptive Exploit Profile APIs
  if (urlPath === '/api/owner/exploit' && req.method === 'GET') {
    const tok = String(req.headers['x-owner-device-token'] || parseCookieToken(req) || '').trim();
    if (!isAuthorizedOwnerDevice(tok)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '仅限唯一开房者设备访问自适应剥削档案' }));
      return;
    }
    const prof = loadOwnerExploitV19();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, enabled: Boolean(prof.enabled), profile: { ...prof, ...computeExploitAdjustmentsV19(prof) } }));
    return;
  }
  if (urlPath === '/api/owner/exploit/toggle' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk; if (body.length > 4096) req.destroy(); });
    req.on('end', () => {
      try {
        const data = JSON.parse(body || '{}');
        const tok = String(data.deviceToken || req.headers['x-owner-device-token'] || parseCookieToken(req) || '').trim();
        if (!isAuthorizedOwnerDevice(tok)) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false }));
          return;
        }
        const prof = loadOwnerExploitV19();
        prof.enabled = Boolean(data.enabled);
        saveOwnerExploitV19(prof);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, enabled: prof.enabled, profile: { ...prof, ...computeExploitAdjustmentsV19(prof) } }));
      } catch (_) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false }));
      }
    });
    return;
  }
  if (urlPath === '/api/owner/exploit/update' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk; if (body.length > 8192) req.destroy(); });
    req.on('end', () => {
      try {
        const data = JSON.parse(body || '{}');
        const tok = String(data.deviceToken || req.headers['x-owner-device-token'] || parseCookieToken(req) || '').trim();
        if (!isAuthorizedOwnerDevice(tok)) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false }));
          return;
        }
        const prof = loadOwnerExploitV19();
        prof.hands = (prof.hands || 0) + 1;
        if (data.vpip) prof.vpipHands = (prof.vpipHands || 0) + 1;
        if (data.pfr) prof.pfrHands = (prof.pfrHands || 0) + 1;
        if (data.postAggr) prof.postAggr = (prof.postAggr || 0) + 1;
        if (data.postPass) prof.postPass = (prof.postPass || 0) + 1;
        if (data.riverFacedBet) {
          prof.riverFacedBet = (prof.riverFacedBet || 0) + 1;
          if (data.riverCalled) prof.riverCalled = (prof.riverCalled || 0) + 1;
        }
        saveOwnerExploitV19(prof);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, enabled: Boolean(prof.enabled), profile: { ...prof, ...computeExploitAdjustmentsV19(prof) } }));
      } catch (_) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false }));
      }
    });
    return;
  }

  // V20.0 Preflop 169x6x4 GTO Matrix Lookup API
  if (urlPath === '/api/gto/preflop' && req.method === 'GET') {
    const qs = new URL(req.url, 'http://localhost').searchParams;
    const hit = lookupPreflopGtoV19(qs.get('hand') || 'AKs', qs.get('pos') || 'BTN', Number(qs.get('stack') || 100), qs.get('spot') || 'RFI');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: Boolean(hit), matrixSize: Object.keys(gtoPreflopMatrixV19).length, result: hit }));
    return;
  }

  // V20.0 240-Puzzle GTO Trainer APIs
  if (urlPath === '/api/puzzles/list' && req.method === 'GET') {
    const qs = new URL(req.url, 'http://localhost').searchParams;
    const cat = qs.get('cat') || 'all';
    const tok = String(req.headers['x-owner-device-token'] || parseCookieToken(req) || '').trim();
    const isOwner = isAuthorizedOwnerDevice(tok);
    const prog = isOwner ? loadPuzzleProgressV19() : { solved: 0, correct: 0, streak: 0, bestStreak: 0, wrongIds: [], solvedIds: [] };
    let list = GTO_PUZZLE_BANK_V19;
    if (cat === 'wrong') {
      const wSet = new Set(prog.wrongIds || []);
      list = GTO_PUZZLE_BANK_V19.filter(p => wSet.has(p.id));
    } else if (cat === 'daily') {
      const daySeed = Math.floor(Date.now() / 86400000);
      const start = (daySeed * 7) % GTO_PUZZLE_BANK_V19.length;
      list = Array.from({ length: 10 }, (_, k) => GTO_PUZZLE_BANK_V19[(start + k * 3) % GTO_PUZZLE_BANK_V19.length]);
    } else if (cat !== 'all') {
      list = GTO_PUZZLE_BANK_V19.filter(p => p.cat === cat);
    }
    const sanitized = list.slice(0, 30).map(p => ({
      id: p.id, idx: p.idx, cat: p.cat, catLabel: p.catLabel,
      hole: p.hole, board: p.board, pos: p.pos, stackBB: p.stackBB, potBB: p.potBB, toCallBB: p.toCallBB, villain: p.villain
    }));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, totalBank: GTO_PUZZLE_BANK_V19.length, isOwner, progress: prog, puzzles: sanitized }));
    return;
  }

  if (urlPath === '/api/puzzles/answer' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk; if (body.length > 4096) req.destroy(); });
    req.on('end', () => {
      try {
        const data = JSON.parse(body || '{}');
        const pz = GTO_PUZZLE_BANK_V19.find(p => p.id === data.puzzleId);
        if (!pz) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false })); return; }
        const chosen = String(data.action || 'fold');
        const isCorrect = chosen === pz.best || (pz.mix[chosen] >= 35);
        const evLoss = Number((pz.evLoss && pz.evLoss[chosen] != null) ? pz.evLoss[chosen] : 1.5);
        const tok = String(data.deviceToken || req.headers['x-owner-device-token'] || parseCookieToken(req) || '').trim();
        let prog = null;
        if (isAuthorizedOwnerDevice(tok)) {
          prog = loadPuzzleProgressV19();
          prog.solved = (prog.solved || 0) + 1;
          if (isCorrect) {
            prog.correct = (prog.correct || 0) + 1;
            prog.streak = (prog.streak || 0) + 1;
            prog.bestStreak = Math.max(prog.bestStreak || 0, prog.streak);
            prog.wrongIds = (prog.wrongIds || []).filter(id => id !== pz.id);
          } else {
            prog.streak = 0;
            if (!(prog.wrongIds || []).includes(pz.id)) prog.wrongIds = [pz.id, ...(prog.wrongIds || [])].slice(0, 100);
          }
          if (!(prog.solvedIds || []).includes(pz.id)) prog.solvedIds = [pz.id, ...(prog.solvedIds || [])].slice(0, 240);
          savePuzzleProgressV19(prog);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: true, isCorrect, chosen, best: pz.best, evLoss, mix: pz.mix, explain: pz.explain, progress: prog
        }));
      } catch (_) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false }));
      }
    });
    return;
  }

  if (urlPath === '/api/owner/status' && req.method === 'GET') {
    const lock = loadOwnerDeviceLock();
    const hdrToken = String(req.headers['x-owner-device-token'] || parseCookieToken(req) || '').trim();
    const isThisDevice = isAuthorizedOwnerDevice(hdrToken);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      bound: Boolean(lock),
      isThisDevice,
      boundAt: lock ? lock.boundAt : null,
      deviceLabel: lock ? lock.deviceLabel : null,
      masterSwitchOn: loadMasterSwitchState(),
      envForcedOff: isEnvMasterSwitchForcedOff(),
      activeOnlineRooms: rooms.size + bjRooms.size,
      maxOnlineRooms: 1
    }));
    return;
  }
  if (urlPath === '/api/owner/master-switch' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk; if (body.length > 4096) req.destroy(); });
    req.on('end', () => {
      try {
        const data = JSON.parse(body || '{}');
        const tok = String(data.deviceToken || req.headers['x-owner-device-token'] || parseCookieToken(req) || '').trim();
        if (!isAuthorizedOwnerDevice(tok)) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: '仅限已绑定的开发者专属手机可操作联机总电闸' }));
          return;
        }
        if (isEnvMasterSwitchForcedOff()) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Render 环境变量 ONLINE_MASTER_SWITCH 已强制关闭联机总电闸' }));
          return;
        }
        const nextVal = Boolean(data.enabled);
        saveMasterSwitchState(nextVal);
        appendOwnerAuditLog({ event: 'master_switch_toggle', enabled: nextVal });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, masterSwitchOn: nextVal }));
      } catch (_) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: '请求格式错误' }));
      }
    });
    return;
  }
  if (urlPath === '/api/owner/bind' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk; if (body.length > 4096) req.destroy(); });
    req.on('end', () => {
      try {
        const data = JSON.parse(body || '{}');
        const key = String(data.key || '').trim();
        const resetCode = String(data.resetCode || '').trim();
        if (key !== OWNER_HOST_KEY) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: '开发者初始密钥不正确' }));
          return;
        }
        const existing = loadOwnerDeviceLock();
        const existingToken = String(data.deviceToken || req.headers['x-owner-device-token'] || parseCookieToken(req) || '').trim();
        if (existing) {
          if (isAuthorizedOwnerDevice(existingToken)) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, alreadyBoundThisDevice: true, boundAt: existing.boundAt, deviceLabel: existing.deviceLabel }));
            return;
          }
          // Allow reset ONLY if developer explicitly set OWNER_RESET_CODE in Render env vars and supplies it
          if (!(OWNER_RESET_CODE && resetCode && resetCode === OWNER_RESET_CODE)) {
            res.writeHead(403, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              ok: false,
              lockedToOtherDevice: true,
              error: '开发者建房权限已唯一锁定至开发者专属手机，即使输入密码，其他任何设备也无法绑定或创建联机房间！'
            }));
            return;
          }
        }
        const deviceToken = crypto.randomBytes(32).toString('hex');
        const deviceLabel = String(data.deviceLabel || '开发者专属手机').slice(0, 40);
        const lockObj = {
          tokenHash: sha256Hex(deviceToken),
          boundAt: new Date().toISOString(),
          deviceLabel,
          uaHash: sha256Hex(req.headers['user-agent'] || '').slice(0, 16)
        };
        saveOwnerDeviceLock(lockObj);
        appendOwnerAuditLog({ event: 'device_bound', deviceLabel });
        const isHttps = req.headers['x-forwarded-proto'] === 'https';
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': `poker_owner_dev=${deviceToken}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000${isHttps ? '; Secure' : ''}`
        });
        res.end(JSON.stringify({ ok: true, deviceToken, boundAt: lockObj.boundAt, deviceLabel }));
      } catch (_) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: '请求格式错误' }));
      }
    });
    return;
  }
  if (urlPath === '/api/owner/unbind' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk; if (body.length > 4096) req.destroy(); });
    req.on('end', () => {
      try {
        const data = JSON.parse(body || '{}');
        const tok = String(data.deviceToken || req.headers['x-owner-device-token'] || parseCookieToken(req) || '').trim();
        const resetCode = String(data.resetCode || '').trim();
        const allowed = isAuthorizedOwnerDevice(tok) || (OWNER_RESET_CODE && resetCode && resetCode === OWNER_RESET_CODE);
        if (!allowed) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: '仅限已绑定的开发者本机可解绑' }));
          return;
        }
        deleteOwnerDeviceLock();
        appendOwnerAuditLog({ event: 'device_unbound' });
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': 'poker_owner_dev=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'
        });
        res.end(JSON.stringify({ ok: true }));
      } catch (_) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: '请求格式错误' }));
      }
    });
    return;
  }
  if (urlPath === '/api/owner/verify' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk; if (body.length > 4096) req.destroy(); });
    req.on('end', () => {
      try {
        const data = JSON.parse(body || '{}');
        const ok = String(data.key || '').trim() === OWNER_HOST_KEY;
        res.writeHead(ok ? 200 : 403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(ok ? { ok: true } : { ok: false, error: '房主密钥不正确' }));
      } catch (_) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: '请求格式错误' }));
      }
    });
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
  if ((urlPath === '/api/gto-eval' || urlPath === '/api/ai-decision') && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk; if (body.length > 65536) req.destroy(); });
    req.on('end', () => {
      try {
        const d = JSON.parse(body || '{}');
        const bb = Math.max(1, Number(d.bb) || 2);
        const step = bb >= 10 ? 5 : 1;
        const roundChips = (v) => Math.max(bb, Math.round(v / step) * step);
        const exProfResolved = d.primaryOppStats
          ? holdemAI.getBayesianExploitProfile({ stats: d.primaryOppStats }, Number(d.tableSize) || 6)
          : (d.exProf || null);
        const evalRes = holdemAI.evaluateSpotForReviewV2({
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
          activeOpps: Number(d.numOpponents || d.activeOpps) || 1,
          pos: d.pos || (d.isIP ? 'BTN' : 'BB'),
          isIP: !!d.isIP,
          playersBehindToAct: Number(d.playersBehindToAct) || 0,
          isPFA: !!d.isPFA,
          is3BetPot: !!d.is3BetPot,
          preflopRaiseCount: Number(d.preflopRaiseCount) || 0,
          effStackBB: Number(d.effStackBB) || 100,
          myCoversVillain: !!d.myCoversVillain,
          villainCoversMe: !!d.villainCoversMe,
          exProf: exProfResolved,
          limpersInPot: Number(d.limpersInPot) || 0,
          styleMod: d.styleMod || null,
          villainAllIn: !!d.villainAllIn,
          oppActionLine: Array.isArray(d.oppActionLine) ? d.oppActionLine : [],
          flopCheckedThrough: !!d.flopCheckedThrough,
          userAction: d.userAction || null,
          roundChips
        });
        const bInfo = evalRes.boardInfo || {};
        const fc = evalRes.flopChart || null;
        const mwInfo = evalRes.multiwayInfo || null;
        let engineTag = fc
          ? `V2.5 Solver · ${fc.canonicalKey} (${fc.matchDesc}) · ${fc.spotType}`
          : `V2.5 引擎 · ${bInfo.textureTag || '翻前'}${bInfo.blockerNote ? ' · ' + bInfo.blockerNote : ''}`;
        let exploitNote = '';
        if (urlPath === '/api/gto-eval') {
          const hdrTok = String(req.headers['x-owner-device-token'] || parseCookieToken(req) || '').trim();
          if (isAuthorizedOwnerDevice(hdrTok)) {
            const expProf = loadOwnerExploitV19();
            const expCalc = computeExploitAdjustmentsV19(expProf);
            if (expCalc.warnings.length) exploitNote = expCalc.warnings[0];
          }
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          ok: true,
          engineVersion: 'v2.5',
          action: evalRes.action,
          raiseTo: evalRes.raiseTo,
          equity: evalRes.realizedEq,
          realizedEq: evalRes.realizedEq,
          evDiffBB: evalRes.evDiffBB,
          foldEq: evalRes.foldEq,
          spr: evalRes.spr,
          summary: evalRes.summary,
          mix: evalRes.mix,
          engineTag,
          flopChart: fc,
          multiwayInfo: mwInfo,
          fiveDimReview: evalRes.fiveDimReview,
          boardInfoV19: {
            wetness: bInfo.wetness || 0.3,
            hasNutFlushBlocker: !!bInfo.nutFlushBlocker,
            hasStraightBlocker: !!bInfo.straightBlocker,
            textureTag: bInfo.textureTag || '翻前阶段',
            blockerNote: bInfo.blockerNote || ''
          },
          exploitNote,
          boardClass: fc ? fc.textureTag : (bInfo.textureTag || ''),
          runoutType: bInfo.runoutType || '',
          bluffScore: bInfo.bluffScore || 0,
          bluffCatchScore: bInfo.bluffCatchScore || 0
        }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'invalid_payload' }));
      }
    });
    return;
  }
  if (urlPath === '/' || urlPath === '/index.html') {
    if (!_cachedIndexRaw) {
      try {
        _cachedIndexRaw = fs.readFileSync(INDEX_PATH);
        _cachedIndexGz = zlib.gzipSync(_cachedIndexRaw, { level: 6 });
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('index.html not found');
        return;
      }
    }
    const ae = String(req.headers['accept-encoding'] || '');
    if (ae.includes('gzip') && _cachedIndexGz) {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Encoding': 'gzip',
        'Content-Length': _cachedIndexGz.length,
        'Cache-Control': 'no-cache'
      });
      res.end(_cachedIndexGz);
    } else {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': _cachedIndexRaw.length,
        'Cache-Control': 'no-cache'
      });
      res.end(_cachedIndexRaw);
    }
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not Found');
});

let _cachedIndexRaw = null;
let _cachedIndexGz = null;
server.on('error', (err) => { console.error('[HTTP Server Error]', err); });

const wss = new WebSocketServer({ server, perMessageDeflate: false });
wss.on('error', (err) => { console.error('[WSS Error]', err); });


// =========================================================================
// V27.1: 港式沙蟹（梭哈）权威联机房间 (ShowHandRoom, sh_* routes)
// =========================================================================
const SH_SUITS = ['♠', '♥', '♦', '♣'];
const SH_SUIT_RANK = { '♠': 4, '♥': 3, '♦': 2, '♣': 1 };
const SH_RANKS = [7, 8, 9, 10, 11, 12, 13, 14];
const SH_RANK_LBL = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
const shFmtRank = r => SH_RANK_LBL[r] || String(r);
const shFmtCard = c => c ? `${shFmtRank(c.rank)}${c.suit}` : '?';
const SH_ANTE = 100;
const SH_SKILL_STEP = 1200;
const SH_BANK_NOTE_VAL = 2000;
const SH_CHARS = {
  god: { id: 'god', name: '赌神', side: '正派', skillName: '液晶透视' },
  saint: { id: 'saint', name: '赌圣', side: '正派', skillName: '特异搓牌' },
  king: { id: 'king', name: '赌王', side: '反派', skillName: '袖口换牌' },
  boss: { id: 'boss', name: '仇笑痴', side: '反派', skillName: '强行掀底' },
  french: { id: 'french', name: '法国赌神', side: '反派', skillName: '西洋控牌' },
  dajun: { id: 'dajun', name: '大军', side: '反派', skillName: '发功破招' },
  knight: { id: 'knight', name: '赌侠', side: '正派', skillName: '后发制人' },
  kingofcheats: { id: 'kingofcheats', name: '千王之王', side: '正派', skillName: '听牌辨真' },
  sakura: { id: 'sakura', name: '东瀛赌后', side: '反派', skillName: '樱花盲注' },
  haitang: { id: 'haitang', name: '海棠千金', side: '正派', skillName: '借花献佛' }
};
const SH_CHAR_IDS = Object.keys(SH_CHARS);

function shMakeDeck32() {
  const d = [];
  for (const s of SH_SUITS) for (const r of SH_RANKS) d.push({ rank: r, suit: s });
  for (let i = d.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

function shEval5(cards) {
  if (!cards || cards.length < 5) return { cat: 0, score: 0, name: '散牌' };
  const rs = cards.map(c => c.rank).sort((a, b) => b - a);
  const cnt = {};
  for (const r of rs) cnt[r] = (cnt[r] || 0) + 1;
  const groups = Object.entries(cnt).map(([r, c]) => ({ r: +r, c })).sort((a, b) => b.c - a.c || b.r - a.r);
  const flush = cards.every(c => c.suit === cards[0].suit);
  const uniq = [...new Set(rs)];
  const straight = uniq.length === 5 && (uniq[0] - uniq[4] === 4);
  const highSuit = Math.max(...cards.map(c => SH_SUIT_RANK[c.suit] || 0));
  let cat = 0, name = '散牌';
  if (straight && flush) { cat = 8; name = rs[0] === 14 ? '皇家同花顺' : '同花顺'; }
  else if (groups[0].c === 4) { cat = 7; name = '四条（铁支）'; }
  else if (groups[0].c === 3 && groups[1].c === 2) { cat = 6; name = '葫芦'; }
  else if (flush) { cat = 5; name = '同花'; }
  else if (straight) { cat = 4; name = '顺子'; }
  else if (groups[0].c === 3) { cat = 3; name = '三条'; }
  else if (groups[0].c === 2 && groups[1].c === 2) { cat = 2; name = '两对'; }
  else if (groups[0].c === 2) { cat = 1; name = '一对'; }
  let score = cat * 1e11;
  groups.forEach((g, idx) => { score += g.r * Math.pow(20, 4 - idx) * 10; });
  score += highSuit;
  return { cat, score, name };
}

function shRankTxt(r) { return r === 14 ? 'A' : r === 13 ? 'K' : r === 12 ? 'Q' : r === 11 ? 'J' : String(r); }
function shEvalVisible(cards) {
  if (!cards || !cards.length) return { cat: 0, score: 0, label: '无' };
  const cnt = {};
  for (const c of cards) cnt[c.rank] = (cnt[c.rank] || 0) + 1;
  const groups = Object.entries(cnt).map(([r, c]) => ({ r: +r, c })).sort((a, b) => b.c - a.c || b.r - a.r);
  const g0 = groups[0];
  let cat = 0, label = shRankTxt(g0.r);
  if (g0.c === 4) { cat = 4; label = `明四条${shRankTxt(g0.r)}`; }
  else if (g0.c === 3) { cat = 3; label = `明三条${shRankTxt(g0.r)}`; }
  else if (g0.c === 2 && groups[1] && groups[1].c === 2) { cat = 2; label = `明两对${shRankTxt(g0.r)}/${shRankTxt(groups[1].r)}`; }
  else if (g0.c === 2) { cat = 1; label = `明对${shRankTxt(g0.r)}`; }
  else {
    const topCard = cards.reduce((a, b) => (b.rank > a.rank || (b.rank === a.rank && (SH_SUIT_RANK[b.suit] || 0) > (SH_SUIT_RANK[a.suit] || 0)) ? b : a));
    label = `单张${topCard.suit}${shRankTxt(topCard.rank)}`;
  }
  const primaryCards = cards.filter(c => c.rank === g0.r);
  const bestPrimarySuit = Math.max(...primaryCards.map(c => SH_SUIT_RANK[c.suit] || 0));
  const r1 = groups[0] ? groups[0].r : 0;
  const r2 = groups[1] ? groups[1].r : 0;
  const r3 = groups[2] ? groups[2].r : 0;
  const r4 = groups[3] ? groups[3].r : 0;
  const score = cat * 1e8 + r1 * 1e6 + r2 * 1e4 + r3 * 100 + r4 * 5 + bestPrimarySuit;
  return { cat, score, label };
}

function shEvalDraws(cards) {
  if (!cards || cards.length < 3) return { flushDraw: false, straightDraw: false, flushCount: 0 };
  const sCnt = {};
  for (const c of cards) sCnt[c.suit] = (sCnt[c.suit] || 0) + 1;
  const maxS = Math.max(...Object.values(sCnt));
  const flushDraw = (cards.length === 3 && maxS >= 3) || (cards.length === 4 && maxS >= 4);
  const uniq = [...new Set(cards.map(c => c.rank))].sort((a, b) => a - b);
  let straightDraw = false;
  if (uniq.length >= 3) {
    const span = uniq[uniq.length - 1] - uniq[0];
    if ((cards.length === 3 && span <= 4 && uniq.length === 3) || (cards.length === 4 && span <= 4 && uniq.length === 4)) straightDraw = true;
  }
  return { flushDraw, straightDraw, flushCount: maxS };
}


function shMcEquity(myCards, oppVisList, knownHolesMap = {}, rollouts = 20) {
  const seen = new Set(myCards.map(c => c.rank + c.suit));
  for (const ov of oppVisList) for (const c of ov.vis) seen.add(c.rank + c.suit);
  for (const k of Object.values(knownHolesMap)) if (k) seen.add(k.rank + k.suit);
  const rem = [];
  for (const s of SH_SUITS) for (const r of SH_RANKS) if (!seen.has(r + s)) rem.push({ rank: r, suit: s });
  const needMe = 5 - myCards.length;
  let wins = 0;
  for (let t = 0; t < rollouts; t++) {
    // Fisher-Yates partial shuffle
    const pool = rem.slice();
    const draw = n => {
      const out = [];
      for (let i = 0; i < n && pool.length; i++) {
        const j = Math.floor(Math.random() * pool.length);
        out.push(pool[j]);
        pool[j] = pool[pool.length - 1];
        pool.pop();
      }
      return out;
    };
    const me5 = myCards.concat(draw(needMe));
    const mySc = shEval5(me5).score;
    let bestOpp = -1;
    for (const ov of oppVisList) {
      const kh = knownHolesMap[ov.id];
      const base = kh ? [kh, ...ov.vis] : ov.vis.slice();
      const o5 = base.concat(draw(5 - base.length));
      const sc = shEval5(o5).score;
      if (sc > bestOpp) bestOpp = sc;
    }
    if (mySc > bestOpp) wins += 1;
    else if (mySc === bestOpp) wins += 0.5;
  }
  return wins / rollouts;
}

class ShowHandRoom {
  constructor(code) {
    this.code = code;
    this.players = [];
    this.phase = 'lobby';
    this.handNumber = 0;
    this.street = 2;
    this.deck = [];
    this.pot = 0;
    this.currentBet = 0;
    this.turnIdx = -1;
    this.logs = [];
    this.lastSummary = null;
    this.timer = null;
  }

  addPlayer(ws, name, charId) {
    const id = this.players.length;
    const picked = SH_CHARS[charId] ? charId : SH_CHAR_IDS.find(c => !this.players.some(p => p.charId === c)) || 'god';
    const p = {
      id, ws, name: (name || SH_CHARS[picked].name).slice(0, 12), charId: picked,
      isHost: id === 0, isAI: false, stack: 2000, preTaskDone: true,
      needsChore: false, choreTarget: null, bankNoteLeft: true, bankNoteUsedThisHand: false,
      skillMilestone: 2000 + SH_SKILL_STEP, stickerTurns: 0, stickerText: '',
      teaPayerTargetId: null, bodyguardTargetId: null, muzzledNextHand: false, muzzledNow: false,
      cards: [], holeExposed: false, skillUsed: false, skillSealed: false,
      cheatedThisHand: false, caughtThisHand: false, catchAttemptedBy: {}, peekedMap: {},
      bet: 0, totalBet: 0, folded: false, allIn: false, acted: false, lastAction: '', startStackHand: 2000
    };
    this.players.push(p);
    this.broadcast();
    return p;
  }

  fillAIAndStart() {
    while (this.players.length < 4) {
      const used = new Set(this.players.map(p => p.charId));
      const cId = SH_CHAR_IDS.find(c => !used.has(c)) || SH_CHAR_IDS[this.players.length % SH_CHAR_IDS.length];
      const id = this.players.length;
      const st = [1000, 1500, 2000][crypto.randomInt(0, 3)];
      this.players.push({
        id, ws: null, name: SH_CHARS[cId].name, charId: cId,
        isHost: false, isAI: true, stack: st, preTaskDone: true,
        needsChore: false, choreTarget: null, bankNoteLeft: true, bankNoteUsedThisHand: false,
        skillMilestone: st + SH_SKILL_STEP, stickerTurns: 0, stickerText: '',
        teaPayerTargetId: null, bodyguardTargetId: null, muzzledNextHand: false, muzzledNow: false,
        cards: [], holeExposed: false, skillUsed: false, skillSealed: false,
        cheatedThisHand: false, caughtThisHand: false, catchAttemptedBy: {}, peekedMap: {},
        bet: 0, totalBet: 0, folded: false, allIn: false, acted: false, lastAction: '', startStackHand: st
      });
    }
    this.startHand();
  }

  addLog(msg) { this.logs.push(msg); if (this.logs.length > 24) this.logs.shift(); }

  getRichest(excludeId = -1) {
    const cands = this.players.filter(p => p.id !== excludeId);
    return [...(cands.length ? cands : this.players)].sort((a, b) => b.stack - a.stack)[0];
  }

  startHand() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    const waitH = this.players.find(p => !p.isAI && (p.stack <= 0 || p.needsChore));
    if (waitH) { this.phase = 'waiting_revive'; this.broadcast(); return; }
    this.handNumber++;
    this.phase = 'playing';
    this.street = 2;
    this.deck = shMakeDeck32();
    this.pot = 0;
    this.currentBet = 0;
    this.logs = [];
    this.lastSummary = null;

    for (const p of this.players) {
      if (p.isAI && p.stack <= 0) {
        const boss = this.getRichest(p.id);
        p.stack = [1000, 1200, 1500][crypto.randomInt(0, 3)];
        this.addLog(`👟 ${p.name} 给 ${boss.name} 擦完皮鞋，重获 ${p.stack} 积分回桌`);
      }
      p.cards = []; p.holeExposed = false; p.skillUsed = false; p.skillSealed = false;
      p.cheatedThisHand = false; p.caughtThisHand = false; p.catchAttemptedBy = {}; p.peekedMap = {};
      p.bet = 0; p.totalBet = 0; p.folded = false; p.allIn = false; p.acted = false;
      p.bankNoteUsedThisHand = false; p.lastAction = '';
      p.muzzledNow = p.muzzledNextHand; p.muzzledNextHand = false;
      if (p.stickerTurns > 0) p.stickerTurns--;
      p.startStackHand = p.stack;
    }

    for (const p of this.players) {
      const payer = this.players.find(x => x.id === p.teaPayerTargetId);
      if (payer && payer.id !== p.id && payer.stack >= SH_ANTE) {
        payer.stack -= SH_ANTE; payer.totalBet += SH_ANTE; this.pot += SH_ANTE;
        p.lastAction = `🍵 ${payer.name}代交`;
        this.addLog(`🍵 ${payer.name} 替 ${p.name} 交了 ${SH_ANTE} 茶位底注`);
        p.teaPayerTargetId = null;
      } else {
        const a = Math.min(p.stack, SH_ANTE);
        p.stack -= a; p.totalBet += a; this.pot += a; p.teaPayerTargetId = null;
      }
    }
    for (const p of this.players) {
      if (p.stack <= 0) { p.allIn = true; p.acted = true; }
      p.cards.push(this.deck.pop()); p.cards.push(this.deck.pop());
    }
    this.addLog(`第 ${this.handNumber} 手开局：已发 1 暗 1 明，底池 ${this.pot} 积分`);
    const canBetCount = this.players.filter(p => !p.folded && !p.allIn && p.stack > 0).length;
    if (canBetCount < 2) {
      this.startRunoutAndShowdown();
      return;
    }
    this.turnIdx = this.pickFirstActor();
    if (this.turnIdx === -1) { this.startRunoutAndShowdown(); return; }
    this.broadcast();
    this.maybeScheduleAI();
  }

  pickFirstActor() {
    let bestI = -1, bestS = -1, bestLabel = '';
    for (let i = 0; i < this.players.length; i++) {
      const p = this.players[i];
      if (p.folded || p.allIn || p.stack <= 0) continue;
      const ev = shEvalVisible(p.cards.slice(1));
      if (ev.score > bestS) { bestS = ev.score; bestI = i; bestLabel = ev.label; }
    }
    this.firstActorId = bestI;
    if (bestI >= 0) {
      this.addLog(`👑 明牌最大：${this.players[bestI].name}（${bestLabel}）先说话`);
    }
    return bestI;
  }

  nextActorIdx(fromI) {
    const n = this.players.length;
    for (let s = 1; s <= n; s++) {
      const i = (fromI + s) % n;
      const p = this.players[i];
      if (p && !p.folded && !p.allIn && (!p.acted || p.bet < this.currentBet)) return i;
    }
    return -1;
  }

  advanceTurn(afterI) {
    const alive = this.players.filter(p => !p.folded);
    if (alive.length <= 1) { this.finishHand(true); return; }
    const nxt = this.nextActorIdx(afterI);
    if (nxt !== -1) { this.turnIdx = nxt; this.broadcast(); this.maybeScheduleAI(); return; }
    const canStillBet = alive.filter(p => !p.allIn && p.stack > 0).length >= 2;
    if (this.street >= 5 || !canStillBet) {
      this.startRunoutAndShowdown();
      return;
    }
    this.street++;
    this.currentBet = 0;
    this.players.forEach(p => { p.bet = 0; p.acted = p.folded || p.allIn; });
    alive.forEach(p => p.cards.push(this.deck.pop()));
    this.addLog(`发第 ${this.street} 张明牌！明牌最大者先表态`);
    this.turnIdx = this.pickFirstActor();
    if (this.turnIdx === -1) this.startRunoutAndShowdown();
    else { this.broadcast(); this.maybeScheduleAI(); }
  }

  startRunoutAndShowdown() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    const alive = this.players.filter(p => !p.folded);
    if (this.street < 5) {
      this.phase = 'runout';
      this.turnIdx = -1;
      this.addLog('🔥 梭哈全下！正在逐张发完剩余明牌...');
      this.broadcast();
      const dealNext = () => {
        if (this.phase !== 'runout') return;
        this.street++;
        alive.forEach(p => { if (p.cards.length < 5 && this.deck.length) p.cards.push(this.deck.pop()); });
        this.addLog(`🃏 发出第 ${this.street} 张明牌！`);
        this.broadcast();
        if (this.street < 5) {
          this.timer = setTimeout(dealNext, 800);
        } else {
          this.timer = setTimeout(() => this.enterShowdownReveal(), 750);
        }
      };
      this.timer = setTimeout(dealNext, 800);
    } else {
      this.enterShowdownReveal();
    }
  }

  enterShowdownReveal() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.phase = 'showdown';
    this.turnIdx = -1;
    this.addLog('🃏 全部牌已发完！双方亮出底牌，3 秒后结算...');
    this.broadcast();
    this.timer = setTimeout(() => this.finishHand(false), 3200);
  }

  handleAction(pIdx, action, amount = 200) {
    if (this.phase !== 'playing' || pIdx !== this.turnIdx) return;
    const p = this.players[pIdx];
    if (!p || p.folded || p.allIn) return;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    const toCall = Math.max(0, this.currentBet - p.bet);
    if (action === 'fold') {
      p.folded = true; p.acted = true; p.lastAction = '弃牌';
      this.addLog(`🏳️ ${p.name} 弃牌`);
    } else if (action === 'check_call') {
      const pay = Math.min(p.stack, toCall);
      p.stack -= pay; p.bet += pay; p.totalBet += pay; this.pot += pay;
      if (p.stack === 0) p.allIn = true;
      p.acted = true; p.lastAction = toCall === 0 ? '过牌' : `跟注 ${pay}`;
      this.addLog(toCall === 0 ? `✋ ${p.name} 过牌` : `✅ ${p.name} 跟注 ${pay}`);
    } else if (action === 'raise') {
      if (p.muzzledNow) return this.handleAction(pIdx, 'check_call');
      const add = Math.max(100, Math.min(p.stack, Number(amount) || 200));
      const pay = Math.min(p.stack, (this.currentBet + add) - p.bet);
      p.stack -= pay; p.bet += pay; p.totalBet += pay; this.pot += pay;
      if (p.bet > this.currentBet) {
        this.currentBet = p.bet;
        this.players.forEach(o => { if (o.id !== p.id && !o.folded && !o.allIn) o.acted = false; });
      }
      if (p.stack === 0) p.allIn = true;
      p.acted = true; p.lastAction = `加压 +${pay}`;
      this.addLog(`🔥 ${p.name} 加压至 ${this.currentBet}`);
    } else if (action === 'allin') {
      if (p.muzzledNow) return this.handleAction(pIdx, 'check_call');
      const prevBet = this.currentBet;
      const pay = p.stack; p.stack = 0; p.bet += pay; p.totalBet += pay; this.pot += pay; p.allIn = true;
      if (p.bet > prevBet) {
        this.currentBet = p.bet;
        this.players.forEach(o => { if (o.id !== p.id && !o.folded && !o.allIn) o.acted = false; });
        p.lastAction = '梭哈全下';
        this.addLog(`💥 ${p.name} 喊出 SHOW HAND 全下（${pay} 积分）！`);
      } else {
        p.lastAction = '跟注全下';
        this.addLog(`✅ ${p.name} 跟注全下（${pay} 积分）！`);
      }
      p.acted = true;
    }
    this.advanceTurn(pIdx);
  }

  handleBankNote(pIdx) {
    if (this.phase !== 'playing') return;
    const p = this.players[pIdx];
    if (!p || p.folded || !p.bankNoteLeft) return;
    p.bankNoteLeft = false; p.bankNoteUsedThisHand = true; p.stack += SH_BANK_NOTE_VAL; p.allIn = false;
    p.lastAction = '拍出银行本票';
    this.addLog(`🏦 ${p.name} 拍出【瑞士银行本票】+${SH_BANK_NOTE_VAL} 积分！「我有一张瑞士银行本票，值两千万！」`);
    this.broadcast({ fx: { type: 'bankNote', name: p.name } });
  }

  handleUseSkill(pIdx, payload = {}) {
    if (this.phase !== 'playing') return;
    const p = this.players[pIdx];
    if (!p || p.folded || p.skillUsed || p.skillSealed) return;
    p.skillUsed = true;
    const opps = this.players.filter(x => x.id !== p.id && !x.folded);
    let t = opps.find(x => x.id === Number(payload.targetId)) || opps[0];
    if (['boss', 'french', 'dajun'].includes(p.charId) && t) {
      const guard = opps.find(x => x.id === t.bodyguardTargetId);
      if (guard && guard.id !== p.id) {
        this.addLog(`🛡️ ${guard.name} 替 ${t.name} 挡了一刀！`);
        t.bodyguardTargetId = null; t = guard;
      }
    }
    if (p.charId === 'god' && t) {
      p.peekedMap[t.id] = { ...t.cards[0] };
      p.lastAction = `透视 ${t.name}`;
      this.addLog(`👓 ${p.name} 发动【液晶透视】，暗中窥探了 ${t.name} 的暗牌`);
    } else if (p.charId === 'saint') {
      const good = Math.random() < 0.70;
      if (good) {
        const idx = this.deck.findIndex(c => c.rank >= 13 || p.cards.slice(1).some(m => m.rank === c.rank));
        if (idx >= 0) { const n = this.deck.splice(idx, 1)[0]; this.deck.push(p.cards[0]); p.cards[0] = n; }
        p.lastAction = '搓牌成功'; this.addLog(`✨ ${p.name} 发动【特异搓牌】，发功成功！`);
      } else if (this.deck.length) {
        const n = this.deck.splice(crypto.randomInt(0, this.deck.length), 1)[0]; this.deck.push(p.cards[0]); p.cards[0] = n;
        p.lastAction = '搓牌失手'; this.addLog(`💦 ${p.name} 发动【特异搓牌】，结果失手搓歪了！`);
      }
    } else if (p.charId === 'king' && this.deck.length) {
      const idx = this.deck.findIndex(c => c.rank >= 12 || p.cards.slice(1).some(m => m.rank === c.rank));
      const n = this.deck.splice(idx >= 0 ? idx : 0, 1)[0]; this.deck.push(p.cards[0]); p.cards[0] = n;
      p.cheatedThisHand = true; p.lastAction = '袖口微动';
      this.addLog(`🎩 ${p.name} 动作似乎有点可疑...`);
    } else if (p.charId === 'boss' && t) {
      t.holeExposed = true; p.lastAction = `掀翻 ${t.name}`;
      this.addLog(`🔥 ${p.name} 发动【强行掀底】，亮出 ${t.name} 的暗牌 ${shFmtCard(t.cards[0])}！`);
    } else if (p.charId === 'french' && p.cards.length >= 2 && this.deck.length >= 3) {
      // 西洋控牌：暗中窥看牌堆顶 3 张，选最契合自己牌型的 1 张替换自己最弱明牌（可抓老千）
      const visCnt = {};
      for (const c of p.cards) visCnt[c.rank] = (visCnt[c.rank] || 0) + 1;
      let weakIdx = 1;
      for (let i = 1; i < p.cards.length; i++) {
        const cur = p.cards[i], wk = p.cards[weakIdx];
        const curMult = visCnt[cur.rank] > 1 ? 100 : 0;
        const wkMult = visCnt[wk.rank] > 1 ? 100 : 0;
        if (curMult + cur.rank < wkMult + wk.rank) weakIdx = i;
      }
      const top3 = this.deck.slice(-3);
      let bestPickIdx = -1, bestScore = -1;
      for (let k = 0; k < top3.length; k++) {
        const cand = p.cards.slice();
        cand[weakIdx] = top3[k];
        const sc = cand.length >= 5 ? shEval5(cand).score : shEvalVisible(cand).score;
        const dr = shEvalDraws(cand);
        const bonus = (dr.flushDraw ? 6e7 : 0) + (dr.straightDraw ? 4e7 : 0);
        if (sc + bonus > bestScore) { bestScore = sc + bonus; bestPickIdx = k; }
      }
      const deckIdx = this.deck.length - 3 + Math.max(0, bestPickIdx);
      const chosen = this.deck.splice(deckIdx, 1)[0];
      const oldCard = p.cards[weakIdx];
      this.deck.unshift(oldCard);
      p.cards[weakIdx] = chosen;
      p.cheatedThisHand = true;
      p.lastAction = '西洋控牌';
      this.addLog(`🇫🇷 ${p.name} 优雅切牌发动【西洋控牌】，明牌悄然换成 ${shFmtCard(chosen)}！（可疑手法，可抓老千）`);
    } else if (p.charId === 'dajun' && t) {
      t.skillSealed = true; t.raiseCapHalf = true; p.lastAction = `封禁 ${t.name}`;
      this.addLog(`⚡ ${p.name} 发动【发功破招】，封禁 ${t.name} 本局技能且本街加压上限减半！`);
    } else if (p.charId === 'knight' && this.deck.length >= 2 && p.cards.length >= 2) {
      const cA = this.deck.pop(), cB = this.deck.pop();
      const scA = shEvalVisible(p.cards.slice(0, -1).concat([cA])).score;
      const scB = shEvalVisible(p.cards.slice(0, -1).concat([cB])).score;
      const pick = scA >= scB ? cA : cB, ret = scA >= scB ? cB : cA;
      this.deck.unshift(ret); this.deck.unshift(p.cards[p.cards.length - 1]);
      p.cards[p.cards.length - 1] = pick;
      p.lastAction = '后发制人';
      this.addLog(`🃏 ${p.name} 发动【后发制人】，从牌堆顶连看 2 张择优换得 ${shFmtCard(pick)}！`);
    } else if (p.charId === 'kingofcheats') {
      const cheaters = this.players.filter(x => x.id !== p.id && !x.folded && x.cheatedThisHand);
      p.cheatHunterBoost = true;
      if (cheaters.length) {
        p.lastAction = '侦测到老千！';
        this.addLog(`🔍 ${p.name} 发动【听牌辨真】：「桌上有人出千！」本手抓老千奖励翻倍至 +600！`);
      } else {
        p.stack += 100; p.lastAction = '全场清白 +100';
        this.addLog(`🔍 ${p.name} 发动【听牌辨真】：暂未发现出千，稳健获 +100 积分返利`);
      }
    } else if (p.charId === 'sakura') {
      this.sakuraBlind4 = true; this.sakuraOwnerId = p.id;
      p.lastAction = '樱花盲注';
      this.addLog(`🌸 ${p.name} 发动【樱花盲注】！第 4 张牌暂时盖暗，迷雾笼罩牌桌！`);
    } else if (p.charId === 'haitang') {
      const rich = this.getRichest(p.id);
      if (rich && rich.id !== p.id) {
        const sponsor = Math.min(rich.stack, 150);
        rich.stack -= sponsor; p.stack += sponsor;
        rich.stickerTurns = 2; rich.stickerText = '💸 谢谢老板';
        p.lastAction = '借花献佛';
        this.addLog(`💃 ${p.name} 发动【借花献佛】，请大老板 ${rich.name} 赞助了 ${sponsor} 积分！`);
      }
    }
    this.broadcast();
  }

  handleCatchCheater(pIdx, targetId) {
    if (this.phase !== 'playing') return;
    const acc = this.players[pIdx];
    const t = this.players.find(x => x.id === Number(targetId) && !x.folded && x.id !== acc.id);
    if (!acc || !t || acc.folded || acc.catchAttemptedBy[t.id]) return;
    acc.catchAttemptedBy[t.id] = true;
    if (t.cheatedThisHand) {
      t.caughtThisHand = true; t.folded = true; t.holeExposed = true;
      const fine = Math.min(t.stack, 200); t.stack -= fine; acc.stack += fine;
      this.addLog(`🚨 ${acc.name} 当场抓包 ${t.name} 出千！判负并赔付 ${fine} 积分！`);
    } else {
      const fine = Math.min(acc.stack, 200); acc.stack -= fine; t.stack += fine;
      this.addLog(`❌ ${acc.name} 诬告 ${t.name} 抓错老千，反赔 ${fine} 积分！`);
    }
    if (this.players.filter(p => !p.folded).length <= 1) this.finishHand();
    else this.broadcast();
  }

  handleBossPrivilege(pIdx, privType, targetId) {
    const p = this.players[pIdx];
    const t = this.players.find(x => x.id === Number(targetId) && x.id !== p.id);
    if (!p || !t) return;
    if (privType === 'tea') { p.teaPayerTargetId = t.id; this.addLog(`🍵 大佬特权：${p.name} 指定 ${t.name} 下一手代交茶位底注！`); }
    else if (privType === 'guard') { p.bodyguardTargetId = t.id; this.addLog(`🛡️ 大佬特权：${p.name} 指定 ${t.name} 当下一手保镖挡刀！`); }
    else if (privType === 'muzzle') { t.muzzledNextHand = true; this.addLog(`🤐 大佬特权：${p.name} 封嘴 ${t.name}，下一手不准加压！`); }
    else if (privType === 'sticker') { t.stickerTurns = 3; t.stickerText = '大慈善家'; this.addLog(`😎 大佬特权：${p.name} 给 ${t.name} 贴上【大慈善家】贴纸 3 局！`); }
    else if (privType === 'shoe') { this.addLog(`👟 大佬特权：${p.name} 赏了 ${t.name} 一次现场擦皮鞋！`); }
    this.broadcast();
  }

  finishHand() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.phase = 'summary'; this.turnIdx = -1;
    const alive = this.players.filter(p => !p.folded);
    const evalMap = {}; alive.forEach(p => evalMap[p.id] = shEval5(p.cards));
    let winners = [];
    if (alive.length === 1) winners = [alive[0]];
    else {
      let best = -1;
      for (const p of alive) {
        if (evalMap[p.id].score > best) { best = evalMap[p.id].score; winners = [p]; }
        else if (evalMap[p.id].score === best) winners.push(p);
      }
    }
    const share = Math.floor(this.pot / Math.max(1, winners.length));
    let rem = this.pot - share * winners.length;
    winners.forEach(w => { w.stack += share + (rem > 0 ? 1 : 0); if (rem > 0) rem--; });

    const triggers = [];
    for (const p of this.players) {
      if (p.stack >= p.skillMilestone) {
        p.skillMilestone += SH_SKILL_STEP;
        triggers.push({ playerId: p.id, name: p.name });
      }
      if (p.stack <= 0 && !p.isAI) {
        p.needsChore = true;
        const boss = this.getRichest(p.id);
        p.choreTarget = { name: boss.name, charId: boss.charId };
      }
    }
    this.lastSummary = {
      handNumber: this.handNumber, pot: this.pot,
      winners: winners.map(w => ({ id: w.id, name: w.name, charId: w.charId, handName: alive.length === 1 ? '对手全弃' : evalMap[w.id].name })),
      players: this.players.map(p => ({
        id: p.id, name: p.name, charId: p.charId, folded: p.folded, cards: p.cards,
        handName: p.folded ? '已弃牌' : (alive.length === 1 ? '独享底池' : evalMap[p.id].name),
        delta: p.stack - p.startStackHand, stack: p.stack
      })),
      logs: this.logs.slice(-5),
      bossTriggers: triggers
    };
    this.pot = 0;
    this.broadcast();
  }

  maybeScheduleAI() {
    if (this.phase !== 'playing' || this.turnIdx < 0) return;
    const p = this.players[this.turnIdx];
    if (!p) { this.startRunoutAndShowdown(); return; }
    if (p.folded || p.allIn || p.stack <= 0) { this.advanceTurn(p.id); return; }
    if (!p.isAI) return;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.phase !== 'playing' || this.turnIdx !== p.id) return;
      try {
      const opps = this.players.filter(o => o.id !== p.id && !o.folded);
      const myEv = p.cards.length >= 5 ? shEval5(p.cards) : shEvalVisible(p.cards);
      const myDraws = shEvalDraws(p.cards);
      let maxOppVisCat = 0, oppHasThreatDraw = false, topOpp = opps[0];
      for (const o of opps) {
        const ov = shEvalVisible(o.cards.slice(1));
        const od = shEvalDraws(o.cards.slice(1));
        if (ov.cat > maxOppVisCat) { maxOppVisCat = ov.cat; topOpp = o; }
        if (od.flushDraw || od.straightDraw) oppHasThreatDraw = true;
      }
      // Tactical skill timing
      if (!p.skillUsed && !p.skillSealed && opps.length) {
        if ((p.charId === 'king' || p.charId === 'god') && this.street >= 2 && this.street <= 3) {
          this.handleUseSkill(p.id, { targetId: topOpp.id });
        } else if (p.charId === 'boss' && this.street >= 3 && (maxOppVisCat >= 1 || Math.max(...topOpp.cards.slice(1).map(c => c.rank)) >= 13)) {
          this.handleUseSkill(p.id, { targetId: topOpp.id });
        } else if (p.charId === 'french' && this.street >= 3 && (myEv.cat >= 1 || myDraws.flushDraw)) {
          this.handleUseSkill(p.id, { targetId: topOpp.id });
        } else if (p.charId === 'dajun' && this.street >= 3) {
          this.handleUseSkill(p.id, { targetId: topOpp.id });
        } else if (p.charId === 'saint' && this.street >= 4 && myEv.cat <= 1) {
          this.handleUseSkill(p.id, {});
        }
      }
      const toCall = Math.max(0, this.currentBet - p.bet);
      const potOdds = toCall > 0 ? toCall / Math.max(1, this.pot + toCall) : 0;
      let strength = myEv.cat * 0.24 + (myEv.cat === 0 ? (Math.max(...p.cards.map(c => c.rank)) - 7) * 0.025 : 0.14);
      if (myDraws.flushDraw) strength += 0.22;
      if (myDraws.straightDraw) strength += 0.16;
      if (maxOppVisCat >= 2 && myEv.cat < maxOppVisCat) strength -= 0.28;
      else if (maxOppVisCat >= 1 && myEv.cat === 0) strength -= 0.18;
      if (oppHasThreatDraw && this.street >= 4 && myEv.cat <= 1) strength -= 0.12;
      const canRaise = !p.muzzledNow && p.stack > toCall + 100;
      const snap50 = v => Math.max(100, Math.round(v / 50) * 50);

      if (p.stack <= 0) {
        this.handleAction(p.id, 'check_call');
      } else if (strength >= 0.62 && canRaise) {
        const sz = strength >= 0.85 && this.street >= 4 ? p.stack : snap50(this.pot * (0.65 + Math.random() * 0.55));
        this.handleAction(p.id, sz >= p.stack * 0.85 ? 'allin' : 'raise', sz);
      } else if (toCall === 0) {
        if ((strength >= 0.36 || (Math.random() < 0.18 && maxOppVisCat === 0)) && canRaise) {
          const sz = snap50(this.pot * (0.35 + Math.random() * 0.35));
          this.handleAction(p.id, 'raise', Math.min(p.stack, sz));
        } else {
          this.handleAction(p.id, 'check_call');
        }
      } else if (strength >= potOdds + 0.06 || (toCall <= 150 && strength >= 0.22)) {
        if (strength >= 0.55 && canRaise && Math.random() < 0.45) {
          this.handleAction(p.id, 'raise', Math.min(p.stack, snap50(this.pot * 0.75)));
        } else {
          this.handleAction(p.id, 'check_call');
        }
      } else {
        this.handleAction(p.id, 'fold');
      }
      } catch (err) {
        console.error('[SH AI Error]', err);
        this.handleAction(p.id, 'check_call');
      }
    }, 900);
  }

  serializeFor(viewerId) {
    const viewer = this.players[viewerId];
    return {
      type: 'sh_state', roomCode: this.code, viewerId, phase: this.phase,
      handNumber: this.handNumber, street: this.street, pot: this.pot,
      currentBet: this.currentBet, turnIdx: this.turnIdx, firstActorId: this.firstActorId, logs: this.logs, lastSummary: this.lastSummary,
      players: this.players.map(p => {
        const isMe = p.id === viewerId;
        const peeked = viewer && viewer.peekedMap && viewer.peekedMap[p.id];
        const showHole = isMe || p.holeExposed || this.phase === 'showdown' || this.phase === 'summary';
        return {
          id: p.id, name: p.name, charId: p.charId, isHost: p.isHost, isAI: p.isAI,
          stack: p.stack, bankNoteLeft: p.bankNoteLeft, skillMilestone: p.skillMilestone,
          stickerTurns: p.stickerTurns, stickerText: p.stickerText, muzzledNow: p.muzzledNow,
          skillUsed: p.skillUsed, skillSealed: p.skillSealed,
          needsChore: isMe ? p.needsChore : false, choreTarget: isMe ? p.choreTarget : null,
          bet: p.bet, folded: p.folded, allIn: p.allIn, lastAction: p.lastAction,
          holeExposed: p.holeExposed, peekedHole: !showHole && peeked ? peeked : null,
          cards: p.cards.map((c, idx) => (idx === 0 && !showHole ? null : c))
        };
      })
    };
  }

  broadcast(extra = {}) {
    for (const p of this.players) {
      if (p.ws && p.ws.readyState === 1) p.ws.send(JSON.stringify({ ...this.serializeFor(p.id), ...extra }));
    }
  }
}
const shRooms = new Map();

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.missedPings = 0;
  ws.clientId = null;
  ws.roomCode = null;

  ws.on('error', (err) => {
    console.warn('[WS Client Error]', err && err.message ? err.message : err);
  });

  ws.on('pong', () => { ws.isAlive = true; ws.missedPings = 0; });

  ws.on('message', (raw) => {
    ws.isAlive = true;
    ws.missedPings = 0;
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch (e) { return; }
    if (!msg || typeof msg !== 'object') return;
    try {
      handleWsMessageSafely(ws, msg);
    } catch (err) {
      console.error('[WS Message Handler Error]', msg.type, err);
    }
  });

  function handleWsMessageSafely(ws, msg) {

    if (msg.type === 'ping') {
      if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
      return;
    }

    // === V8.5 MULTIPLAYER SIC BO HALL ===
    // === V20.0: SicBo (猜大小) & Blackjack (1v1 21点) are strictly local/solo (multiplayer disabled) ===
    if (typeof msg.type === 'string' && (msg.type.startsWith('sicbo_') || msg.type.startsWith('bj_'))) {
      return;
    }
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
          if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'sicbo_error', reason: '🪙账户虚拟积分不足' }));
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
      const devTok = String(msg.ownerDeviceToken || ws._ownerCookieToken || '').trim();
      if (!isAuthorizedOwnerDevice(devTok)) {
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'bj_error', reason: '仅限开发者本人已绑定的专属手机可创建 21 点联机房，其他用户请游玩单机 21 点' }));
        return;
      }
      if (!loadMasterSwitchState()) {
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'bj_error', reason: '联机总电闸当前已关闭，全站仅开放单机 21 点模式' }));
        return;
      }
      if (rooms.size + bjRooms.size >= 1) {
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'bj_error', reason: '全服同时仅允许存在 1 间联机切磋房，请先结束当前房间后再新建' }));
        return;
      }
      appendOwnerAuditLog({ event: 'create_bj_room' });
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


    // V27.1: 港式沙蟹（梭哈）联机路由 (sh_*)
    if (typeof msg.type === 'string' && msg.type.startsWith('sh_')) {
      if (msg.type === 'sh_createRoom') {
        let code = String(crypto.randomInt(1000, 9999));
        for (let tries = 0; tries < 20 && shRooms.has(code); tries++) code = String(crypto.randomInt(1000, 9999));
        const r = new ShowHandRoom(code);
        shRooms.set(code, r);
        const p = r.addPlayer(ws, msg.name, msg.charId);
        ws.shRoom = r; ws.shPlayerId = p.id;
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'sh_joined', roomCode: code, playerId: p.id, isHost: true }));
        }
        r.broadcast();
        return;
      }
      if (msg.type === 'sh_joinRoom') {
        const code = String(msg.roomCode || msg.code || '').trim();
        const r = shRooms.get(code);
        if (!r || r.phase !== 'lobby' || r.players.length >= 4) {
          if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'sh_error', message: '沙蟹房间不存在、已开局或已满（最多4人）' }));
          return;
        }
        const p = r.addPlayer(ws, msg.name, msg.charId);
        ws.shRoom = r; ws.shPlayerId = p.id;
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'sh_joined', roomCode: code, playerId: p.id, isHost: false }));
        }
        r.broadcast();
        return;
      }
      const r = ws.shRoom;
      const pid = ws.shPlayerId;
      if (!r || pid === undefined || pid < 0) return;
      if (msg.type === 'sh_preTaskDone') {
        const p = r.players[pid];
        if (p) {
          p.stack = Math.max(1000, Math.min(2000, Number(msg.stack) || 1000));
          p.preTaskDone = true; p.needsChore = false; p.choreTarget = null;
          p.skillMilestone = p.stack + SH_SKILL_STEP;
          r.addLog(`💰 ${p.name} 完成前置任务，带入 ${p.stack} 虚拟积分重回牌桌`);
          if (r.phase === 'waiting_revive' || r.phase === 'summary') {
            const stillWaiting = r.players.some(x => !x.isAI && (x.stack <= 0 || x.needsChore));
            if (!stillWaiting) {
              r.startHand();
              return;
            }
          }
          r.broadcast();
        }
      } else if (msg.type === 'sh_startGame' && pid === 0) {
        r.fillAIAndStart();
      } else if (msg.type === 'sh_nextHand') {
        r.startHand();
      } else if (msg.type === 'sh_action') {
        r.handleAction(pid, msg.action, msg.amount);
      } else if (msg.type === 'sh_useSkill') {
        r.handleUseSkill(pid, msg);
      } else if (msg.type === 'sh_bankNote') {
        r.handleBankNote(pid);
      } else if (msg.type === 'sh_catchCheater') {
        r.handleCatchCheater(pid, msg.targetId);
      } else if (msg.type === 'sh_bossPrivilege') {
        r.handleBossPrivilege(pid, msg.privType, msg.targetId);
      }
      return;
    }

    if (msg.type === 'createRoom') {
      // V21.0: Stateless hidden-URL host secret check (?host=...) — zero localStorage/device-lock bugs, never blocks join/start/reconnect
      const hostSec = String(msg.hostSecret || '').trim();
      if (HOST_URL_SECRET && hostSec !== HOST_URL_SECRET) {
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'error', message: '请通过开发者专属开房链接进入后创建房间（好友直接输入房间号即可加入）' }));
        return;
      }
      if (rooms.size >= 20) {
        for (const [oldCode, oldRoom] of rooms.entries()) {
          if (oldRoom.sockets.size === 0) { oldRoom.clearAllTimers(); rooms.delete(oldCode); break; }
        }
      }
      if (rooms.size >= 20) {
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'error', message: '当前在线房间数已达上限（20间），请稍后再试' }));
        return;
      }
      const cid = String(msg.clientId || `c_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
      const code = genRoomCode();
      const room = new PokerRoom(code);
      if (['tournament', 'cash', 'superpower'].includes(msg.gameFormat)) room.gameFormat = msg.gameFormat;
      if (CASH_BLIND_PRESETS[msg.cashBlinds]) room.cashBlinds = msg.cashBlinds;
      if (['novice', 'ev_gto', 'bracelet'].includes(msg.aiDifficulty)) room.aiDifficulty = msg.aiDifficulty;
      if (['eggplant', 'ovo', 'jerry', 'yuanting', 'dishen'].includes(msg.dealerAvatar)) room.dealerAvatar = msg.dealerAvatar;
      // V22.2: Tournament enables AI Coach (lazy-loaded on client); online cash/superpower keeps AI Coach OFF
      room.allowAiAssist = (room.gameFormat === 'tournament');
      rooms.set(code, room);
      ws.clientId = cid;
      ws.roomCode = code;
      room.handleJoin(ws, cid, msg.name, true, msg.buyInGold || 0);
      if (typeof persistActiveRoomsSnapshotV204 === 'function') persistActiveRoomsSnapshotV204(false);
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
  }

  ws.on('close', () => {
    try { sicboHall.clients.delete(ws); sicboHall.bets.delete(ws); } catch (_) {}
    if (ws.bjCode) {
      const bj = bjRooms.get(ws.bjCode);
      if (bj) {
        bj.seats = bj.seats.filter(s => s.clientId !== ws.bjClientId);
        if (bj.seats.length === 0) bjRooms.delete(ws.bjCode);
        else bj.broadcast();
      }
      ws.bjCode = null;
    }
    if (ws.shRoom) {
      const sr = ws.shRoom;
      const p = sr.players && sr.players[ws.shPlayerId];
      if (p && p.ws === ws) p.ws = null;
      const hasLiveHuman = (sr.players || []).some(x => !x.isAI && x.ws && x.ws.readyState === 1);
      if (!hasLiveHuman) {
        if (sr.timer) { clearTimeout(sr.timer); sr.timer = null; }
        if (sr.code) shRooms.delete(sr.code);
      }
      ws.shRoom = null;
    }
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

// Keepalive ping + cleanup idle empty rooms (>6 hours with 0 sockets) & stale shRooms
const heartbeatInterval = setInterval(() => {
  wss.clients.forEach((ws) => {
    if (ws.isAlive === false) {
      ws.missedPings = (ws.missedPings || 0) + 1;
      if (ws.missedPings >= 3) return ws.terminate();
    } else {
      ws.missedPings = 0;
    }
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
  for (const [code, sr] of shRooms.entries()) {
    const hasLive = (sr.players || []).some(x => !x.isAI && x.ws && x.ws.readyState === 1);
    if (!hasLive) {
      if (sr.timer) { clearTimeout(sr.timer); sr.timer = null; }
      shRooms.delete(code);
    }
  }
}, 25000);
if (heartbeatInterval.unref) heartbeatInterval.unref();

wss.on('close', () => clearInterval(heartbeatInterval));

// === V20.4: Lightweight Async Room Persistence (/data/active_rooms_v20.json) + Crash Guards ===
const ACTIVE_ROOMS_FILE_V204 = path.join(DATA_DIR_V8, 'active_rooms_v20.json');
let _roomsSaveTimerV204 = null;

function persistActiveRoomsSnapshotV204(immediate = false) {
  const doSave = () => {
    try {
      if (!fs.existsSync(DATA_DIR_V8)) fs.mkdirSync(DATA_DIR_V8, { recursive: true });
      const now = Date.now();
      const list = [];
      for (const [code, room] of rooms.entries()) {
        if (now - (room.lastActivity || now) > 2 * 3600 * 1000) continue;
        list.push({
          roomCode: code,
          lastActivity: room.lastActivity || now,
          gameFormat: room.gameFormat,
          cashBlinds: room.cashBlinds,
          aiDifficulty: room.aiDifficulty,
          dealerAvatar: room.dealerAvatar,
          allowAiAssist: room.allowAiAssist,
          lobbyPlayers: (room.lobbyPlayers || []).map(lp => ({
            clientId: lp.clientId,
            name: lp.name,
            isHost: !!lp.isHost,
            isAI: !!lp.isAI,
            aiTier: lp.aiTier || null,
            proId: lp.proId || null,
            disconnected: !lp.isAI,
            buyInGold: lp.buyInGold || 0
          }))
        });
      }
      const data = JSON.stringify({ v: 204, savedAt: now, rooms: list });
      const tmp = ACTIVE_ROOMS_FILE_V204 + '.tmp';
      if (immediate) {
        fs.writeFileSync(tmp, data, 'utf8');
        fs.renameSync(tmp, ACTIVE_ROOMS_FILE_V204);
      } else {
        fs.promises.writeFile(tmp, data, 'utf8')
          .then(() => fs.promises.rename(tmp, ACTIVE_ROOMS_FILE_V204))
          .catch(() => {});
      }
    } catch (_) {}
  };
  if (immediate) { doSave(); return; }
  if (_roomsSaveTimerV204) return;
  _roomsSaveTimerV204 = setTimeout(() => { _roomsSaveTimerV204 = null; doSave(); }, 800);
}

function restoreActiveRoomsSnapshotV204() {
  try {
    if (!fs.existsSync(ACTIVE_ROOMS_FILE_V204)) return;
    const raw = JSON.parse(fs.readFileSync(ACTIVE_ROOMS_FILE_V204, 'utf8'));
    if (!raw || !Array.isArray(raw.rooms)) return;
    const now = Date.now();
    let restored = 0;
    for (const item of raw.rooms) {
      if (!item || !item.roomCode || rooms.has(item.roomCode)) continue;
      if (now - (item.lastActivity || 0) > 2 * 3600 * 1000) continue;
      const room = new PokerRoom(item.roomCode);
      room.lastActivity = item.lastActivity || now;
      if (['tournament', 'cash', 'superpower'].includes(item.gameFormat)) room.gameFormat = item.gameFormat;
      if (CASH_BLIND_PRESETS[item.cashBlinds]) room.cashBlinds = item.cashBlinds;
      if (['novice', 'ev_gto', 'bracelet'].includes(item.aiDifficulty)) room.aiDifficulty = item.aiDifficulty;
      if (['eggplant', 'ovo', 'jerry', 'yuanting', 'dishen'].includes(item.dealerAvatar)) room.dealerAvatar = item.dealerAvatar;
      room.allowAiAssist = (room.gameFormat === 'tournament');
      if (Array.isArray(item.lobbyPlayers)) room.lobbyPlayers = item.lobbyPlayers;
      rooms.set(item.roomCode, room);
      restored++;
    }
    if (restored > 0) console.log(`[V20.4] Restored ${restored} active room(s) from disk.`);
  } catch (e) {
    console.warn('[V20.4] Failed to restore rooms snapshot:', e.message);
  }
}

restoreActiveRoomsSnapshotV204();
process.on('uncaughtException', (err) => { console.error('[V20.4 uncaughtException]', err); });
process.on('unhandledRejection', (err) => { console.error('[V20.4 unhandledRejection]', err); });

let _shuttingDown = false;
function gracefulShutdown(sig) {
  if (_shuttingDown) return;
  _shuttingDown = true;
  console.log(`[Shutdown] Received ${sig}, persisting state and closing gracefully...`);
  try { clearInterval(heartbeatInterval); } catch (_) {}
  try { if (_bgTrainerInterval) clearInterval(_bgTrainerInterval); } catch (_) {}
  try { if (_bpPeriodicSaveV18) clearInterval(_bpPeriodicSaveV18); } catch (_) {}
  try { for (const room of rooms.values()) room.clearAllTimers(); } catch (_) {}
  try { persistActiveRoomsSnapshotV204(true); } catch (_) {}
  try { saveBlueprintToDiskV18(true); } catch (_) {}
  try { wss.close(); } catch (_) {}
  try {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2500).unref();
  } catch (_) {
    process.exit(0);
  }
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Texas Hold'em Server running on port ${PORT} (AI V2 · 184-Flop Solver · RAM budget ${SERVER_TOTAL_RAM_MB}MB)`);
});
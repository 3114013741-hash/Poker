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
function fmtCardText(c) { return c ? `${RANK_LABELS[c.rank]}${c.suit}` : '🂠'; }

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

      const sanitizedPlayers = this.players.map((p, idx) => {
        const rev = p.revealedCardIndices || [];
        const cards = p.cards.map((c, ci) => {
          if (idx === myIdx) return c;
          if ((showAll || runoutReveal) && !p.folded && !p.eliminated) return c;
          if (rev.includes(ci)) return c;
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
          stats: p.stats,
          cards
        };
      });

      this.sendTo(ws, {
        type: 'gameState',
        myIdx,
        role: isHost ? 'host' : 'guest',
        roomCode: this.roomCode,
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

  handleJoin(ws, clientId, rawName, isCreator = false) {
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
      disconnected: false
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

    if (msg.type === 'startGame') {
      if (this.started || !this.isClientHost(clientId) || this.lobbyPlayers.length < 2) return;
      this.startTournament();
      return;
    }

    if (msg.type === 'nextHand') {
      if (!this.started || !this.isClientHost(clientId)) return;
      if (this.handOver && !this.tournamentOver) this.startNewHand();
      return;
    }

    if (msg.type === 'restartGame') {
      if (!this.isClientHost(clientId)) return;
      this.clearAllTimers();
      this.started = false;
      this.tournamentOver = false;
      this.handOver = false;
      this.broadcastLobbyState();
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
    this.blindLevel = 1;
    this.sb = INITIAL_SB;
    this.bb = INITIAL_BB;
    this.blindSecondsLeft = BLIND_INTERVAL_SEC;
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
      chips: STARTING_CHIPS,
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
      stats: createEmptyStats()
    }));

    this.startMasterTimer();
    this.startNewHand();
  }

  startMasterTimer() {
    if (this.masterTimerId) clearInterval(this.masterTimerId);
    this.masterTimerId = setInterval(() => {
      if (this.tournamentOver || !this.started) return;

      // 1. Blind timer
      this.blindSecondsLeft--;
      if (this.blindSecondsLeft <= 0) {
        this.blindLevel++;
        this.sb *= BLIND_MULTIPLIER;
        this.bb *= BLIND_MULTIPLIER;
        this.blindSecondsLeft = BLIND_INTERVAL_SEC;
        this.broadcastToast(`盲注翻倍！第 ${this.blindLevel} 级：${fmtNum(this.sb)} / ${fmtNum(this.bb)}`, 'amber');
      }

      // 2. Run It Twice voting timer
      if (this.runItPrompt.active) {
        this.runItPrompt.secondsLeft--;
        if (this.runItPrompt.secondsLeft <= 0) {
          this.finalizeRunItDecision('once');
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
      if (!p.eliminated && p.chips <= 0) {
        p.eliminated = true;
        p.lastAction = '已淘汰';
        this.eliminationOrder.push(p);
      }
    }

    const alive = this.alivePlayers();
    if (alive.length <= 1) {
      this.finishTournament(alive[0]);
      return;
    }

    this.handNumber++;
    this.handOver = false;
    this.winnerIds = [];
    this.winningCardIds = new Set();
    this.deck = createDeck();
    this.community = [];
    this.community2 = [];
    this.phase = 'preflop';
    this.currentBet = 0;
    this.minRaise = this.bb;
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
    if (p.chips === 0) p.allIn = true;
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
        for (const other of this.players) {
          if (other.id !== idx && !other.eliminated && !other.folded && !other.allIn) other.acted = false;
        }
      }
      p.lastAction = p.allIn ? `全下 ${fmtNum(p.bet)}` : `${toCall === 0 ? '下注' : '加注到'} ${fmtNum(p.bet)}`;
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
    if (this.phase === 'preflop') { this.phase = 'flop'; this.community.push(this.deck.pop(), this.deck.pop(), this.deck.pop()); this.broadcastSfx('deal'); }
    else if (this.phase === 'flop') { this.phase = 'turn'; this.community.push(this.deck.pop()); this.broadcastSfx('deal'); }
    else if (this.phase === 'turn') { this.phase = 'river'; this.community.push(this.deck.pop()); this.broadcastSfx('deal'); }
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

  awardSingleWinner(winner) {
    const pot = this.totalPot();
    winner.chips += pot;
    winner.stats.wins++;
    this.handOver = true;
    this.phase = 'showdown';
    this.turnIdx = -1;
    this.winnerIds = [winner.id];
    const msg = `${winner.name} 赢得底池 ${fmtNum(pot)}（其他玩家均弃牌）`;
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

    const winnersSet = new Set();
    const winMsgs = [];
    this.winningCardIds = new Set();

    const settleBoard = (board, potList, labelPrefix = '') => {
      const evals = {};
      for (const p of nonFolded) evals[p.id] = evaluateBestHand([...p.cards, ...board]);

      for (const pot of potList) {
        if (pot.eligible.length === 0 || pot.amount <= 0) continue;
        let bestScore = -1, potWinners = [];
        for (const pid of pot.eligible) {
          if (evals[pid].score > bestScore) { bestScore = evals[pid].score; potWinners = [pid]; }
          else if (evals[pid].score === bestScore) potWinners.push(pid);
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
          evals[wid].best5.forEach(c => this.winningCardIds.add(c.id));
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

    this.winnerIds = [...winnersSet];
    this.tableMessage = winMsgs.join(' ｜ ');
    this.finalizeHandLog(this.tableMessage);
    this.broadcastSfx('win');
    this.checkImmediateEliminationsAndShowNext();
  }

  checkImmediateEliminationsAndShowNext() {
    const bustedNames = [];
    for (const p of this.players) {
      if (!p.eliminated && p.chips <= 0) bustedNames.push(p.name);
    }
    if (bustedNames.length > 0) {
      this.broadcastToast(`${bustedNames.join('、')} 筹码归零，惨遭淘汰！`, 'rose');
    }

    const survivors = this.players.filter(p => !p.eliminated && p.chips > 0);
    if (survivors.length <= 1) {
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
        if (this.handOver && !this.tournamentOver) this.startNewHand();
      }, delayMs);
    }
  }

  finishTournament(champion) {
    this.tournamentOver = true;
    this.clearAllTimers();
    const standings = [champion, ...[...this.eliminationOrder].reverse()].filter(Boolean);
    this.broadcastGameState();
    this.broadcastChampion(champion, standings);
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
    const toCall = Math.max(0, this.currentBet - p.bet);
    const pot = this.totalPot();

    const hs = computeHandStrength(p.cards, this.community);
    const strength = hs ? hs.pct / 100 : 0.4;
    const roll = strength + (Math.random() - 0.5) * 0.18;
    const stackBBs = p.chips / Math.max(1, this.bb);

    if (stackBBs <= 6) {
      if (roll > 0.56 || toCall === 0) this.performAction(idx, roll > 0.62 ? 'allin' : (toCall === 0 ? 'check' : 'call'));
      else this.performAction(idx, 'fold');
      return;
    }

    const potOdds = toCall / Math.max(1, pot + toCall);
    if (toCall === 0) {
      if (roll > 0.72 && p.chips > this.bb) {
        const betSize = Math.min(p.bet + p.chips, Math.max(this.bb, Math.round((pot * 0.55) / 5) * 5));
        this.performAction(idx, 'raise', betSize);
      } else this.performAction(idx, 'check');
    } else {
      if (roll > 0.82 && p.chips > toCall + this.minRaise && Math.random() < 0.65) {
        const raiseTo = Math.min(p.bet + p.chips, this.currentBet + Math.max(this.minRaise, Math.round((pot * 0.5) / 5) * 5));
        this.performAction(idx, 'raise', raiseTo);
      } else if (roll >= potOdds + 0.14 || (toCall <= this.bb && roll > 0.35)) this.performAction(idx, 'call');
      else this.performAction(idx, 'fold');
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
      rooms.set(code, room);
      ws.clientId = cid;
      ws.roomCode = code;
      room.handleJoin(ws, cid, msg.name, true);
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
      room.handleJoin(ws, cid, msg.name, false);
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
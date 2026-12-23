'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const holdemAI = require('./src/ai');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const INDEX_PATH = path.join(__dirname, 'index.html');

// ===================== PURE HOLD'EM CONSTANTS =====================
const SUITS = ['♠', '♥', '♦', '♣'];
const SUIT_CHAR = { '♠': 's', '♥': 'h', '♦': 'd', '♣': 'c' };
const RANKS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];
const RANK_TEXT = { 14: 'A', 13: 'K', 12: 'Q', 11: 'J', 10: '10', 9: '9', 8: '8', 7: '7', 6: '6', 5: '5', 4: '4', 3: '3', 2: '2' };
const HAND_CAT_CN = ['高牌', '一对', '两对', '三条', '顺子', '同花', '葫芦', '四条', '同花顺'];

const CASH_DEFAULTS = {
  sb: 100,
  bb: 200,
  startChips: 100000
};

// MTT blind escalation tuned so effective stacks naturally transition through 50BB -> 40BB -> 30BB -> 20BB
// enabling deep integration with src/ai/data/shortStackCharts.json!
const MTT_LEVELS = [
  { level: 1, sb: 100, bb: 200, ante: 0 },
  { level: 2, sb: 150, bb: 300, ante: 25 },
  { level: 3, sb: 200, bb: 400, ante: 50 },
  { level: 4, sb: 300, bb: 600, ante: 75 },
  { level: 5, sb: 400, bb: 800, ante: 100 },
  { level: 6, sb: 600, bb: 1200, ante: 150 },
  { level: 7, sb: 800, bb: 1600, ante: 200 },
  { level: 8, sb: 1200, bb: 2400, ante: 300 },
  { level: 9, sb: 2000, bb: 4000, ante: 500 },
  { level: 10, sb: 3000, bb: 6000, ante: 750 }
];
const MTT_START_CHIPS = 10000; // 50 BB at L1 -> quickly enters 40/30/20 BB shortStackCharts range
const MTT_HANDS_PER_LEVEL = 5;
const DISCONNECT_GRACE_MS = 90000; // 90s iOS Safari background seat preservation

const AI_NAMES = ['Alex', 'Meshal', 'Elena', 'Marcus', 'Chloe', 'Victor', 'Sofia', 'Leo', 'Nora', 'Liam'];
const AI_AVATARS = ['avatar_1', 'avatar_2', 'avatar_3', 'avatar_4', 'avatar_5', 'avatar_6', 'avatar_7', 'avatar_8', 'avatar_9'];

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon'
};

function createShuffledDeck() {
  const deck = [];
  for (const s of SUITS) {
    for (const r of RANKS) {
      deck.push({ rank: r, suit: s, id: `${r}${SUIT_CHAR[s]}` });
    }
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = deck[i];
    deck[i] = deck[j];
    deck[j] = tmp;
  }
  return deck;
}

function roundToStep(v, bb) {
  const step = bb >= 50 ? 25 : (bb >= 10 ? 5 : 1);
  return Math.max(bb, Math.round(v / step) * step);
}

function makeFreshStats() {
  return {
    hands: 0,
    vpip: 0,
    pfr: 0,
    pfShoves: 0,
    pfOverbets: 0,
    postBets: 0,
    postOverbets: 0,
    postCalls: 0,
    postFacedBet: 0,
    postFoldedToBet: 0,
    facedFlopCbet: 0,
    foldedToFlopCbet: 0,
    riverOpp: 0,
    riverBets: 0
  };
}

function evaluateBestHandScore(holeCards, community) {
  const all = [...(holeCards || []), ...(community || [])].map(c => holdemAI.cardObjToInt(c)).filter(x => x >= 0);
  if (all.length === 7) return holdemAI.eval7(all[0], all[1], all[2], all[3], all[4], all[5], all[6]);
  if (all.length === 6) return holdemAI.eval6(all[0], all[1], all[2], all[3], all[4], all[5]);
  if (all.length === 5) return holdemAI.eval5(all[0], all[1], all[2], all[3], all[4]);
  return 0;
}

function handCatNameFromScore(score) {
  const cat = score >> 20;
  return HAND_CAT_CN[cat] || '高牌';
}

function generateRoomCode(existingMap) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let attempt = 0; attempt < 100; attempt++) {
    let code = '';
    for (let i = 0; i < 4; i++) code += chars[crypto.randomInt(0, chars.length)];
    if (!existingMap.has(code)) return code;
  }
  return String(crypto.randomInt(1000, 9999));
}

// ===================== PURE HOLD'EM ONLINE ROOM =====================
class HoldemRoom {
  constructor(code, options = {}) {
    this.code = code;
    this.format = options.format === 'tournament' ? 'tournament' : 'cash';
    this.maxSeats = Math.max(2, Math.min(9, Number(options.maxSeats) || 9));
    this.aiDifficulty = ['rookie', 'pro', 'master'].includes(options.aiDifficulty) ? options.aiDifficulty : 'master';
    this.createdAt = Date.now();
    this.lastActivityAt = Date.now();

    this.started = false;
    this.tournamentOver = false;
    this.handOver = true;
    this.handNumber = 0;
    this.blindLevelIdx = 0;

    const lv = this.format === 'tournament' ? MTT_LEVELS[0] : CASH_DEFAULTS;
    this.sb = lv.sb;
    this.bb = lv.bb;
    this.ante = lv.ante || 0;
    this.startChips = this.format === 'tournament' ? MTT_START_CHIPS : CASH_DEFAULTS.startChips;

    this.players = []; // seated players (humans + AI)
    this.clients = new Map(); // clientId -> ws
    this.disconnectTimers = new Map(); // clientId -> Timeout (90s grace)
    this.hostClientId = null;

    // Active hand state
    this.phase = 'waiting'; // waiting | preflop | flop | turn | river | showdown
    this.deck = [];
    this.community = [];
    this.pot = 0;
    this.currentBet = 0;
    this.minRaise = this.bb;
    this.dealerIdx = -1;
    this.sbIdx = -1;
    this.bbIdx = -1;
    this.turnIdx = -1;
    this.preflopRaiseCount = 0;
    this.streetRaiseCount = 0;
    this.preflopAggressorIdx = -1;
    this.lastRaiserIdx = -1;
    this.flopBetOccurred = false;
    this.winnerIds = [];
    this.lastPotWon = 0;
    this.lastActionEvent = null;
    this.eliminationOrder = [];
    this.standings = [];
    this.actionLog = [];

    this.rangeTracker = new holdemAI.HandRangeTracker();
    this.multiwayBook = new holdemAI.MultiwayRangeBook();

    this.turnTimer = null;
    this.turnDeadline = 0;
    this.aiTimer = null;
    this.nextHandTimer = null;
  }

  touch() {
    this.lastActivityAt = Date.now();
  }

  clearTimers(includeDisconnect = false) {
    if (this.turnTimer) { clearTimeout(this.turnTimer); this.turnTimer = null; }
    if (this.aiTimer) { clearTimeout(this.aiTimer); this.aiTimer = null; }
    if (this.nextHandTimer) { clearTimeout(this.nextHandTimer); this.nextHandTimer = null; }
    this.turnDeadline = 0;
    if (includeDisconnect) {
      for (const t of this.disconnectTimers.values()) clearTimeout(t);
      this.disconnectTimers.clear();
    }
  }

  hasConnectedHumans() {
    return this.players.some(p => !p.isAI && !p.disconnected && this.clients.has(p.clientId));
  }

  hasGraceHumans() {
    const now = Date.now();
    return this.players.some(p => !p.isAI && p.disconnected && p.disconnectedAt && (now - p.disconnectedAt) < DISCONNECT_GRACE_MS);
  }

  sendTo(ws, payload) {
    if (ws && ws.readyState === 1) {
      try { ws.send(JSON.stringify(payload)); } catch (_) {}
    }
  }

  broadcast(payload) {
    const raw = JSON.stringify(payload);
    for (const ws of this.clients.values()) {
      if (ws && ws.readyState === 1) {
        try { ws.send(raw); } catch (_) {}
      }
    }
  }

  broadcastToast(text, tone = 'info') {
    this.broadcast({ type: 'toast', text, tone });
  }

  cancelDisconnectTimer(clientId) {
    const t = this.disconnectTimers.get(clientId);
    if (t) {
      clearTimeout(t);
      this.disconnectTimers.delete(clientId);
    }
  }

  // Zero-entry-fee join: humans join completely free with default chips + persistent playerToken!
  addHuman(ws, clientId, rawName, rawToken = '') {
    this.touch();
    const name = String(rawName || '玩家').trim().slice(0, 14) || '玩家';
    const token = String(rawToken || '').trim() || crypto.randomBytes(12).toString('hex');
    const existing = this.players.find(p => !p.isAI && (p.clientId === clientId || (rawToken && p.playerToken === rawToken)));
    if (existing) {
      this.cancelDisconnectTimer(existing.clientId);
      if (existing.clientId !== clientId) {
        this.clients.delete(existing.clientId);
        if (this.hostClientId === existing.clientId) this.hostClientId = clientId;
        existing.clientId = clientId;
      }
      existing.disconnected = false;
      existing.disconnectedAt = 0;
      existing.name = name;
      this.clients.set(existing.clientId, ws);
      if (!this.hostClientId) this.hostClientId = existing.clientId;
      this.sendStateToAll();
      if (this.format === 'cash' && existing.needsRevive && existing.chips <= 0) {
        this.sendTo(ws, { type: 'reviveRequired', reason: 'chips_zero', roomCode: this.code });
      }
      return { ok: true, reconnected: true, playerId: existing.id, playerToken: existing.playerToken };
    }

    if (this.started) {
      return { ok: false, error: '牌局已开始，请新建房间或等待下一局' };
    }
    if (this.players.length >= this.maxSeats) {
      return { ok: false, error: '房间座位已满' };
    }

    const seatId = this.players.length;
    const player = {
      id: seatId,
      clientId,
      playerToken: token,
      name,
      avatar: AI_AVATARS[seatId % AI_AVATARS.length],
      isAI: false,
      aiDifficulty: null,
      disconnected: false,
      disconnectedAt: 0,
      chips: this.startChips,
      cards: [],
      bet: 0,
      totalBet: 0,
      folded: false,
      allIn: false,
      acted: false,
      eliminated: false,
      needsRevive: false,
      finishRank: null,
      lastAction: '',
      handCat: '',
      stats: makeFreshStats(),
      handLine: []
    };
    this.players.push(player);
    this.clients.set(clientId, ws);
    if (!this.hostClientId) this.hostClientId = clientId;
    this.sendStateToAll();
    return { ok: true, reconnected: false, playerId: seatId, playerToken: token };
  }

  // Seamless reconnect via persistent playerToken (within 90s grace window!)
  rejoinHuman(ws, playerToken, clientId) {
    this.touch();
    const p = this.players.find(pl => !pl.isAI && ((playerToken && pl.playerToken === playerToken) || (clientId && pl.clientId === clientId)));
    if (!p) {
      return { ok: false, reason: 'seat_not_found' };
    }
    this.cancelDisconnectTimer(p.clientId);
    if (clientId && p.clientId !== clientId) {
      this.clients.delete(p.clientId);
      if (this.hostClientId === p.clientId) this.hostClientId = clientId;
      p.clientId = clientId;
    }
    p.disconnected = false;
    p.disconnectedAt = 0;
    this.clients.set(p.clientId, ws);
    if (!this.hostClientId) this.hostClientId = p.clientId;

    // If it is currently this player's turn and a short disconnect auto-act timer was pending, restore full turn!
    if (!this.handOver && this.turnIdx === p.id && this.aiTimer) {
      clearTimeout(this.aiTimer);
      this.aiTimer = null;
      this.scheduleCurrentTurn();
    } else {
      this.sendStateToAll();
    }

    if (this.format === 'cash' && p.needsRevive && p.chips <= 0) {
      this.sendTo(ws, { type: 'reviveRequired', reason: 'chips_zero', roomCode: this.code });
    }
    return { ok: true, playerId: p.id, clientId: p.clientId, playerToken: p.playerToken };
  }

  addAI(difficulty) {
    this.touch();
    if (this.started) return { ok: false, error: '牌局已开始，无法新增人机' };
    if (this.players.length >= this.maxSeats) return { ok: false, error: '房间座位已满' };
    const diff = ['rookie', 'pro', 'master'].includes(difficulty) ? difficulty : this.aiDifficulty;
    const usedNames = new Set(this.players.map(p => p.name));
    const pickName = AI_NAMES.find(n => !usedNames.has(n)) || `AI-${this.players.length + 1}`;
    const seatId = this.players.length;
    this.players.push({
      id: seatId,
      clientId: `ai_${seatId}_${crypto.randomBytes(3).toString('hex')}`,
      playerToken: '',
      name: pickName,
      avatar: AI_AVATARS[(seatId + 1) % AI_AVATARS.length],
      isAI: true,
      aiDifficulty: diff,
      disconnected: false,
      disconnectedAt: 0,
      chips: this.startChips,
      cards: [],
      bet: 0,
      totalBet: 0,
      folded: false,
      allIn: false,
      acted: false,
      eliminated: false,
      needsRevive: false,
      finishRank: null,
      lastAction: diff === 'master' ? 'AI V2.5' : (diff === 'pro' ? '进阶AI' : '新手AI'),
      handCat: '',
      stats: makeFreshStats(),
      handLine: []
    });
    this.sendStateToAll();
    return { ok: true };
  }

  removeLastAI() {
    this.touch();
    if (this.started) return { ok: false, error: '牌局进行中不可移除人机' };
    for (let i = this.players.length - 1; i >= 0; i--) {
      if (this.players[i].isAI) {
        this.players.splice(i, 1);
        this.players.forEach((p, idx) => { p.id = idx; });
        this.sendStateToAll();
        return { ok: true };
      }
    }
    return { ok: false, error: '当前没有可移除的人机' };
  }

  handleDisconnect(clientId, isExplicitLeave = false) {
    this.clients.delete(clientId);
    const p = this.players.find(pl => !pl.isAI && pl.clientId === clientId);
    if (!p) return;

    // Explicit "Leave Room" button click -> clean immediate removal
    if (isExplicitLeave) {
      this.cancelDisconnectTimer(clientId);
      if (!this.started) {
        this.players = this.players.filter(pl => pl.clientId !== clientId);
        this.players.forEach((pl, idx) => { pl.id = idx; });
        if (this.hostClientId === clientId) {
          const nextHuman = this.players.find(pl => !pl.isAI);
          this.hostClientId = nextHuman ? nextHuman.clientId : null;
        }
        this.sendStateToAll();
        return;
      }
      p.disconnected = true;
      p.disconnectedAt = 0;
      this.sendStateToAll();
      if (!this.handOver && this.turnIdx === p.id) {
        const toCall = Math.max(0, this.currentBet - p.bet);
        this.applyAction(p.id, toCall === 0 ? 'check' : 'fold', 0);
      }
      return;
    }

    // Accidental / iOS Safari background disconnect -> PRESERVE seat, chips & hole cards for 90s!
    p.disconnected = true;
    p.disconnectedAt = Date.now();
    this.touch();
    this.sendStateToAll();

    // Schedule 90s grace expiration (only removes waiting-room seat if still gone after 90s)
    this.cancelDisconnectTimer(clientId);
    const graceTimer = setTimeout(() => {
      this.disconnectTimers.delete(clientId);
      const stillGone = this.players.find(pl => !pl.isAI && pl.clientId === clientId && pl.disconnected);
      if (!stillGone) return;
      if (!this.started) {
        this.players = this.players.filter(pl => pl.clientId !== clientId);
        this.players.forEach((pl, idx) => { pl.id = idx; });
        if (this.hostClientId === clientId) {
          const nextHuman = this.players.find(pl => !pl.isAI);
          this.hostClientId = nextHuman ? nextHuman.clientId : null;
        }
        this.sendStateToAll();
      }
    }, DISCONNECT_GRACE_MS);
    if (graceTimer.unref) graceTimer.unref();
    this.disconnectTimers.set(clientId, graceTimer);

    // If it's currently their turn, give them an 8s brief app-switch grace before auto-check/fold
    if (this.started && !this.handOver && this.turnIdx === p.id) {
      if (this.turnTimer) { clearTimeout(this.turnTimer); this.turnTimer = null; }
      if (this.aiTimer) { clearTimeout(this.aiTimer); this.aiTimer = null; }
      this.aiTimer = setTimeout(() => {
        if (!this.handOver && this.turnIdx === p.id && p.disconnected) {
          const toCall = Math.max(0, this.currentBet - p.bet);
          this.applyAction(p.id, toCall === 0 ? 'check' : 'fold', 0);
        }
      }, 8000);
    }
  }

  startGame(requesterClientId) {
    this.touch();
    if (this.started) return { ok: false, error: '牌局已开始' };
    if (this.hostClientId && requesterClientId !== this.hostClientId) {
      return { ok: false, error: '仅房主可开始牌局' };
    }
    // Auto-fill 1 AI if solo player starts an online room alone
    if (this.players.length < 2) this.addAI(this.aiDifficulty);
    this.started = true;
    this.tournamentOver = false;
    this.handNumber = 0;
    this.blindLevelIdx = 0;
    this.eliminationOrder = [];
    this.standings = [];
    this.startNewHand();
    return { ok: true };
  }

  // Dedicated Cash Hold'em Revive Grant (called after 10-round 3-Dice task completes!)
  handleCashReviveGrant(clientId, rawAmount) {
    this.touch();
    if (this.format !== 'cash') {
      return { ok: false, error: '锦标赛模式不支持复活任务' };
    }
    const p = this.players.find(pl => !pl.isAI && pl.clientId === clientId);
    if (!p) return { ok: false, error: '未找到玩家座位' };
    if (p.chips > 0 && !p.needsRevive) return { ok: false, error: '当前仍有筹码，无需复活' };

    const amt = Math.max(10000, Math.min(100000, Math.round((Number(rawAmount) || 10000) / 1000) * 1000));
    p.chips = amt;
    p.eliminated = false;
    p.needsRevive = false;
    p.folded = false;
    p.allIn = false;
    p.bet = 0;
    p.totalBet = 0;
    p.lastAction = `复活 +${amt.toLocaleString()}`;

    // Guarantee at least 1 opponent also has chips
    const otherPlayable = this.players.filter(o => o.id !== p.id && !o.eliminated && o.chips > 0);
    if (otherPlayable.length === 0) {
      for (const o of this.players) {
        if (o.id !== p.id && o.isAI) {
          o.chips = this.startChips;
          o.eliminated = false;
          o.needsRevive = false;
        }
      }
    }

    this.broadcastToast(`🔥 ${p.name} 完成三骰子复活任务，携带 ${amt.toLocaleString()} 筹码重返牌桌！`, 'emerald');
    this.sendStateToAll();

    if (this.started && this.handOver && !this.tournamentOver) {
      if (this.nextHandTimer) clearTimeout(this.nextHandTimer);
      this.nextHandTimer = setTimeout(() => {
        if (this.handOver && !this.tournamentOver) this.startNewHand();
      }, 450);
    }
    return { ok: true, chips: amt };
  }

  startNewHand() {
    this.clearTimers();
    this.touch();
    if (!this.started || this.tournamentOver) return;

    // Cash mode maintenance: auto-top-up busted AIs; pause if all humans are awaiting revive!
    if (this.format === 'cash') {
      for (const p of this.players) {
        if (p.isAI && p.chips <= 0) {
          p.chips = this.startChips;
          p.eliminated = false;
          p.needsRevive = false;
          p.lastAction = '自动补码';
        } else if (!p.isAI && p.chips <= 0) {
          p.eliminated = true;
          p.needsRevive = true;
          p.lastAction = '待复活';
        }
      }
      const playableHumans = this.players.filter(p => !p.isAI && !p.eliminated && p.chips > 0);
      if (playableHumans.length === 0) {
        // Wait cleanly for busted human(s) to finish their 10-round 3-Dice revive mission!
        this.handOver = true;
        this.phase = 'waiting';
        this.sendStateToAll();
        for (const p of this.players) {
          if (!p.isAI && p.needsRevive) {
            this.sendTo(this.clients.get(p.clientId), { type: 'reviveRequired', reason: 'chips_zero', roomCode: this.code });
          }
        }
        return;
      }
    } else {
      // MTT mode: check elimination & champion
      const aliveMtt = this.players.filter(p => !p.eliminated && p.chips > 0);
      if (aliveMtt.length <= 1) {
        this.finishTournament(aliveMtt[0] || null);
        return;
      }
      // Escalate blinds every MTT_HANDS_PER_LEVEL hands
      const nextLvIdx = Math.min(MTT_LEVELS.length - 1, Math.floor(this.handNumber / MTT_HANDS_PER_LEVEL));
      if (nextLvIdx > this.blindLevelIdx) {
        this.blindLevelIdx = nextLvIdx;
        const lv = MTT_LEVELS[this.blindLevelIdx];
        this.sb = lv.sb;
        this.bb = lv.bb;
        this.ante = lv.ante;
        this.broadcastToast(`⏱️ 锦标赛升盲至 Level ${lv.level}：${lv.sb}/${lv.bb}${lv.ante ? ' (前注 ' + lv.ante + ')' : ''}`, 'amber');
      }
    }

    const activeSeats = this.players.filter(p => !p.eliminated && p.chips > 0);
    if (activeSeats.length < 2) {
      if (this.format === 'tournament') this.finishTournament(activeSeats[0] || null);
      return;
    }

    this.handNumber++;
    this.handOver = false;
    this.phase = 'preflop';
    this.deck = createShuffledDeck();
    this.community = [];
    this.burnCount = 0;
    this.allinRunout = null;
    this.pot = 0;
    this.currentBet = 0;
    this.minRaise = this.bb;
    this.preflopRaiseCount = 0;
    this.streetRaiseCount = 0;
    this.preflopAggressorIdx = -1;
    this.lastRaiserIdx = -1;
    this.flopBetOccurred = false;
    this.winnerIds = [];
    this.lastPotWon = 0;
    this.actionLog = [];

    for (const p of this.players) {
      p.cards = [];
      p.bet = 0;
      p.totalBet = 0;
      p.folded = p.eliminated || p.chips <= 0;
      p.allIn = false;
      p.acted = false;
      p.handCat = '';
      p.handLine = [];
      p._vpipDone = false;
      p._pfrDone = false;
      if (!p.folded) {
        p.lastAction = '';
        p.stats.hands = (p.stats.hands || 0) + 1;
        holdemAI.onNewHandDecay(p);
      }
    }

    // Advance Dealer button to next active seat
    this.dealerIdx = this.nextActiveSeat(this.dealerIdx);
    const isHU = activeSeats.length === 2;
    this.sbIdx = isHU ? this.dealerIdx : this.nextActiveSeat(this.dealerIdx);
    this.bbIdx = this.nextActiveSeat(this.sbIdx);

    // Post antes (MTT) & blinds
    if (this.ante > 0) {
      for (const p of activeSeats) this.postChips(p, this.ante, false);
    }
    const sbPlayer = this.players[this.sbIdx];
    const bbPlayer = this.players[this.bbIdx];
    this.postChips(sbPlayer, this.sb, true);
    this.postChips(bbPlayer, this.bb, true);
    sbPlayer.lastAction = `小盲 ${sbPlayer.bet}`;
    bbPlayer.lastAction = `大盲 ${bbPlayer.bet}`;
    this.currentBet = Math.max(sbPlayer.bet, bbPlayer.bet);

    // Deal 2 hole cards to each active seat
    for (const p of activeSeats) {
      p.cards = [this.deck.pop(), this.deck.pop()];
    }

    // Initialize Bayesian Range Tracker & Multiway Book
    this.rangeTracker.reset();
    this.multiwayBook.reset();
    for (const p of activeSeats) {
      this.rangeTracker.ensurePlayer(p.id);
      this.multiwayBook.ensureSeat(p.id);
    }

    this.lastActionEvent = { kind: 'deal', handNumber: this.handNumber, ts: Date.now() };

    // Preflop first to act: HU -> SB/BTN; 3+ -> UTG (left of BB)
    this.turnIdx = isHU ? this.sbIdx : this.nextActiveSeat(this.bbIdx);
    this.sendStateToAll();
    this.scheduleCurrentTurn();
  }

  nextActiveSeat(fromIdx) {
    const n = this.players.length;
    for (let step = 1; step <= n; step++) {
      const idx = (fromIdx + step + n) % n;
      const p = this.players[idx];
      if (p && !p.eliminated && p.chips > 0) return idx;
    }
    return 0;
  }

  nextActingSeat(fromIdx) {
    const n = this.players.length;
    for (let step = 1; step <= n; step++) {
      const idx = (fromIdx + step + n) % n;
      const p = this.players[idx];
      if (p && !p.eliminated && !p.folded && !p.allIn) return idx;
    }
    return -1;
  }

  postChips(p, amount, countTowardStreetBet = true) {
    const actual = Math.max(0, Math.min(p.chips, Math.floor(amount)));
    p.chips -= actual;
    if (countTowardStreetBet) p.bet += actual;
    p.totalBet += actual;
    this.pot += actual;
    if (p.chips === 0) p.allIn = true;
    return actual;
  }

  scheduleCurrentTurn() {
    this.clearTimers();
    if (this.handOver || this.turnIdx < 0) return;
    const p = this.players[this.turnIdx];
    if (!p || p.folded || p.allIn || p.eliminated) {
      this.advanceTurnOrStreet();
      return;
    }

    if (p.isAI || p.disconnected) {
      const delay = p.disconnected ? 8000 : (450 + crypto.randomInt(0, 350));
      this.aiTimer = setTimeout(() => this.runAITurn(p.id), delay);
    } else {
      this.turnDeadline = Date.now() + 30000;
      this.sendStateToAll();
      this.turnTimer = setTimeout(() => {
        if (!this.handOver && this.turnIdx === p.id) {
          const toCall = Math.max(0, this.currentBet - p.bet);
          this.applyAction(p.id, toCall === 0 ? 'check' : 'fold', 0);
        }
      }, 30500);
    }
  }

  runAITurn(seatId) {
    if (this.handOver || this.turnIdx !== seatId) return;
    const p = this.players[seatId];
    if (!p || p.folded || p.allIn || p.eliminated) return;

    const toCall = Math.max(0, this.currentBet - p.bet);
    if (p.disconnected) {
      this.applyAction(seatId, toCall === 0 ? 'check' : 'fold', 0);
      return;
    }

    const activeOpps = this.players.filter(o => o.id !== seatId && !o.eliminated && !o.folded);
    const seatedAlive = this.players.filter(o => !o.eliminated && (o.chips > 0 || o.totalBet > 0)).length;
    const exactPos = holdemAI.computeExactPosition(this.players, this.dealerIdx, seatId);
    const maxOppEff = activeOpps.length ? Math.max(...activeOpps.map(o => o.chips + o.bet)) : (p.chips + p.bet);
    const effStackBB = Math.min(p.chips + p.bet, maxOppEff) / Math.max(1, this.bb);
    const primaryOpp = activeOpps.find(o => o.id === this.lastRaiserIdx) || activeOpps[0] || null;
    const exProf = holdemAI.getBayesianExploitProfile(primaryOpp, seatedAlive);

    const styleMod = p.aiDifficulty === 'rookie'
      ? { openMod: -0.06, bluffMod: -0.08, callMod: 0.06, valMod: -0.04 }
      : (p.aiDifficulty === 'pro' ? { openMod: -0.01, bluffMod: -0.02, callMod: 0.01, valMod: 0 } : null);

    const limpersInPot = this.phase === 'preflop' && this.preflopRaiseCount === 0
      ? this.players.filter(o => !o.eliminated && !o.folded && o.id !== seatId && o.bet >= this.bb).length
      : 0;

    let dec;
    try {
      dec = holdemAI.decideHoldemV2({
        phase: this.phase,
        community: this.community,
        holeCards: p.cards,
        toCall,
        pot: this.pot,
        bb: this.bb,
        chips: p.chips,
        bet: p.bet,
        minRaise: this.minRaise,
        tableSize: seatedAlive,
        activeOpps: activeOpps.length,
        pos: exactPos.pos,
        isIP: exactPos.isIP,
        playersBehindToAct: exactPos.playersBehindToAct,
        isPFA: this.preflopAggressorIdx === seatId,
        is3BetPot: this.preflopRaiseCount >= 2,
        preflopRaiseCount: this.preflopRaiseCount,
        effStackBB,
        isTournament: this.format === 'tournament',
        exProf: p.aiDifficulty === 'rookie' ? null : exProf,
        styleMod,
        limpersInPot,
        primaryOppId: primaryOpp ? primaryOpp.id : null,
        heroId: p.id,
        rangeTracker: this.rangeTracker,
        multiwayBook: this.multiwayBook,
        activeOppIds: activeOpps.map(o => o.id),
        oppActionLine: primaryOpp ? primaryOpp.handLine : [],
        flopCheckedThrough: !this.flopBetOccurred,
        roundChips: (v) => roundToStep(v, this.bb)
      });
    } catch (err) {
      console.error('[HoldemAI Error]', err.message);
      dec = { action: toCall === 0 ? 'check' : 'fold', raiseTo: 0 };
    }

    let act = dec.action || (toCall === 0 ? 'check' : 'fold');
    if ((act === 'raise' || act === 'allin') && this.streetRaiseCount >= 4 && toCall > 0) {
      act = toCall >= p.chips ? 'allin' : 'call';
    }
    this.applyAction(seatId, act, dec.raiseTo || 0);
  }

  handleHumanAction(clientId, action, raiseTo) {
    this.touch();
    if (this.handOver || this.turnIdx < 0) return;
    const p = this.players[this.turnIdx];
    if (!p || p.isAI || p.clientId !== clientId) return;
    this.applyAction(p.id, action, Number(raiseTo) || 0);
  }

  applyAction(seatId, rawAct, rawRaiseTo = 0) {
    if (this.handOver || this.turnIdx !== seatId) return;
    const p = this.players[seatId];
    if (!p || p.folded || p.allIn || p.eliminated) return;

    this.clearTimers();
    const toCall = Math.max(0, this.currentBet - p.bet);
    const potBefore = Math.max(this.bb, this.pot);
    const seatedAlive = this.players.filter(o => !o.eliminated && (o.chips > 0 || o.totalBet > 0)).length;
    const exactPos = holdemAI.computeExactPosition(this.players, this.dealerIdx, seatId);
    const effStackBB = (p.chips + p.bet) / Math.max(1, this.bb);

    let act = rawAct;
    if (act === 'fold' && toCall === 0) act = 'check';
    if (act === 'check' && toCall > 0) act = 'call';

    let putAmt = 0;
    if (act === 'fold') {
      p.folded = true;
      p.acted = true;
      p.lastAction = '弃牌';
      if (this.phase !== 'preflop') {
        p.stats.postFacedBet++;
        p.stats.postFoldedToBet++;
        if (this.phase === 'flop') { p.stats.facedFlopCbet++; p.stats.foldedToFlopCbet++; }
      }
    } else if (act === 'check') {
      p.acted = true;
      p.lastAction = '过牌';
      if (this.phase !== 'preflop') p.handLine.push(`${this.phase[0].toUpperCase()}:X`);
    } else if (act === 'call') {
      putAmt = this.postChips(p, toCall, true);
      p.acted = true;
      p.lastAction = p.allIn ? `全下 ${p.bet}` : `跟注 ${putAmt}`;
      if (this.phase === 'preflop' && !p._vpipDone) { p._vpipDone = true; p.stats.vpip++; }
      if (this.phase !== 'preflop') {
        p.stats.postFacedBet++;
        p.stats.postCalls++;
        if (this.phase === 'flop') p.stats.facedFlopCbet++;
        p.handLine.push(`${this.phase[0].toUpperCase()}:C`);
      }
    } else {
      // raise / allin
      const maxTotal = p.bet + p.chips;
      const minLegal = Math.min(maxTotal, this.currentBet + Math.max(this.bb, this.minRaise));
      const target = act === 'allin'
        ? maxTotal
        : Math.min(maxTotal, Math.max(minLegal, roundToStep(rawRaiseTo || minLegal, this.bb)));
      putAmt = this.postChips(p, target - p.bet, true);
      p.acted = true;
      if (p.allIn) act = 'allin';

      if (this.phase === 'preflop') {
        if (!p._vpipDone) { p._vpipDone = true; p.stats.vpip++; }
        if (p.bet > this.currentBet && !p._pfrDone) { p._pfrDone = true; p.stats.pfr++; }
        if (p.allIn) p.stats.pfShoves++;
        else if (p.bet >= this.bb * 6 && this.preflopRaiseCount <= 1) p.stats.pfOverbets++;
      } else {
        if (toCall > 0) p.stats.postFacedBet++;
        p.stats.postBets++;
        if (putAmt >= potBefore * 1.15) p.stats.postOverbets++;
        if (this.phase === 'river') { p.stats.riverOpp++; p.stats.riverBets++; }
        p.handLine.push(putAmt >= potBefore * 0.90 ? `${this.phase[0].toUpperCase()}:OB` : `${this.phase[0].toUpperCase()}:B`);
      }

      if (p.bet > this.currentBet) {
        const delta = p.bet - this.currentBet;
        if (delta >= this.minRaise) this.minRaise = delta;
        this.currentBet = p.bet;
        this.lastRaiserIdx = seatId;
        this.streetRaiseCount++;
        if (this.phase === 'preflop') {
          this.preflopRaiseCount++;
          this.preflopAggressorIdx = seatId;
        }
        for (const o of this.players) {
          if (o.id !== seatId && !o.folded && !o.allIn && !o.eliminated) o.acted = false;
        }
      }
      p.lastAction = p.allIn ? `全下 ${p.bet}` : (toCall === 0 ? `下注 ${putAmt}` : `加注至 ${p.bet}`);
    }

    // Update rolling exploit stats + Bayesian range tracker
    const profNow = holdemAI.getBayesianExploitProfile(p, seatedAlive);
    holdemAI.recordRollingAction(p, {
      phase: this.phase, type: act, toCall, pot: potBefore, betAmount: putAmt, bb: this.bb, isAllIn: p.allIn, pfRaiseCount: this.preflopRaiseCount
    });
    if (this.phase === 'flop' && (act === 'raise' || act === 'allin')) this.flopBetOccurred = true;
    if (act !== 'fold') {
      if (this.phase === 'preflop') {
        this.rangeTracker.updatePreflopAction(p.id, {
          pos: exactPos.pos, action: act, raiseCount: this.preflopRaiseCount, betBB: p.bet / Math.max(1, this.bb), effStackBB, profile: profNow
        });
        this.multiwayBook.updatePreflop(p.id, { pos: exactPos.pos, action: act, raiseCount: this.preflopRaiseCount, effStackBB });
      } else {
        this.rangeTracker.updatePostflopAction(p.id, {
          community: this.community, action: act, betRatio: putAmt / potBefore, isRaise: toCall > 0 && (act === 'raise' || act === 'allin'), profile: profNow
        });
        this.multiwayBook.updatePostflop(p.id, { action: act, betRatio: putAmt / potBefore, isRaise: toCall > 0 && (act === 'raise' || act === 'allin') });
      }
    }

    this.lastActionEvent = { kind: act, seatId, amount: putAmt, phase: this.phase, ts: Date.now() };
    this.actionLog.push({
      phase: this.phase,
      seatId,
      name: p.name,
      action: act,
      amount: putAmt,
      pot: this.pot,
      community: this.community.slice()
    });

    this.advanceTurnOrStreet();
  }

  advanceTurnOrStreet() {
    const aliveInHand = this.players.filter(p => !p.eliminated && !p.folded);
    if (aliveInHand.length <= 1) {
      this.concludeHand();
      return;
    }

    const canAct = aliveInHand.filter(p => !p.allIn);
    const streetDone = canAct.length === 0 || canAct.every(p => p.acted && p.bet === this.currentBet);

    if (streetDone) {
      // If <= 1 player can still bet, run out remaining streets smoothly
      if (canAct.length <= 1 && this.phase !== 'river') {
        this.runOutBoardAndConclude();
        return;
      }
      this.advanceStreet();
      return;
    }

    const nextIdx = this.nextActingSeat(this.turnIdx);
    if (nextIdx === -1) {
      this.advanceStreet();
      return;
    }
    this.turnIdx = nextIdx;
    this.sendStateToAll();
    this.scheduleCurrentTurn();
  }

  advanceStreet() {
    for (const p of this.players) {
      p.bet = 0;
      p.acted = false;
      if (!p.folded && !p.eliminated) p.lastAction = '';
    }
    this.currentBet = 0;
    this.minRaise = this.bb;
    this.streetRaiseCount = 0;

    if (this.phase === 'preflop') {
      this.phase = 'flop';
      if (this.deck.length > 3) { this.deck.pop(); this.burnCount = (this.burnCount || 0) + 1; }
      this.community.push(this.deck.pop(), this.deck.pop(), this.deck.pop());
      this.lastActionEvent = { kind: 'flop', count: 3, burnCount: this.burnCount, ts: Date.now() };
    } else if (this.phase === 'flop') {
      this.phase = 'turn';
      if (this.deck.length > 1) { this.deck.pop(); this.burnCount = (this.burnCount || 0) + 1; }
      this.community.push(this.deck.pop());
      this.lastActionEvent = { kind: 'turn', count: 1, burnCount: this.burnCount, ts: Date.now() };
    } else if (this.phase === 'turn') {
      this.phase = 'river';
      if (this.deck.length > 1) { this.deck.pop(); this.burnCount = (this.burnCount || 0) + 1; }
      this.community.push(this.deck.pop());
      this.lastActionEvent = { kind: 'river', count: 1, burnCount: this.burnCount, ts: Date.now() };
    } else {
      this.concludeHand();
      return;
    }

    // First postflop actor: left of dealer
    this.turnIdx = this.nextActingSeat(this.dealerIdx);
    if (this.turnIdx === -1) {
      this.runOutBoardAndConclude();
      return;
    }
    this.sendStateToAll();
    this.scheduleCurrentTurn();
  }

  runOutBoardAndConclude() {
    const startLen = this.community.length;
    const startBurnCount = this.burnCount || 0;
    let streetsToDeal = 0;

    // Deal remaining streets with official 1 burn card before each street!
    if (this.community.length === 0) {
      if (this.deck.length > 3) { this.deck.pop(); this.burnCount = (this.burnCount || 0) + 1; }
      this.community.push(this.deck.pop(), this.deck.pop(), this.deck.pop());
      streetsToDeal++;
    }
    if (this.community.length === 3) {
      if (this.deck.length > 1) { this.deck.pop(); this.burnCount = (this.burnCount || 0) + 1; }
      this.community.push(this.deck.pop());
      streetsToDeal++;
    }
    if (this.community.length === 4) {
      if (this.deck.length > 1) { this.deck.pop(); this.burnCount = (this.burnCount || 0) + 1; }
      this.community.push(this.deck.pop());
      streetsToDeal++;
    }

    const cardsToDeal = Math.max(0, this.community.length - startLen);
    if (cardsToDeal > 0) {
      // Exact timing budget: 650ms opening + 560ms per street (tap+burn) + 1240ms per card (flip+1000ms pause) + 2800ms winner sweep
      const durationMs = 650 + streetsToDeal * 560 + cardsToDeal * 1240 + 2800;
      this.allinRunout = {
        active: true,
        handNumber: this.handNumber,
        startLen,
        startBurnCount,
        cardsToDeal,
        streetsToDeal,
        durationMs,
        ts: Date.now()
      };
    } else {
      this.allinRunout = null;
    }

    this.phase = 'showdown';
    this.concludeHand();
  }

  concludeHand() {
    this.clearTimers();
    this.handOver = true;
    this.turnIdx = -1;
    const survivors = this.players.filter(p => !p.eliminated && !p.folded);
    this.winnerIds = [];
    this.lastPotWon = this.pot;

    if (survivors.length === 1) {
      survivors[0].chips += this.pot;
      survivors[0].lastAction = `赢池 +${this.pot.toLocaleString()}`;
      this.winnerIds = [survivors[0].id];
    } else {
      this.phase = 'showdown';
      const scores = new Map();
      for (const p of survivors) {
        const sc = evaluateBestHandScore(p.cards, this.community);
        scores.set(p.id, sc);
        p.handCat = handCatNameFromScore(sc);
      }

      // Exact multi-way side-pot distribution
      const layers = [...new Set(this.players.filter(p => p.totalBet > 0).map(p => p.totalBet))].sort((a, b) => a - b);
      let prev = 0;
      const wonBySeat = new Map();
      for (const cap of layers) {
        let layerPot = 0;
        for (const p of this.players) layerPot += Math.max(0, Math.min(p.totalBet, cap) - prev);
        const elig = survivors.filter(p => p.totalBet >= cap);
        if (elig.length > 0 && layerPot > 0) {
          let best = -1;
          for (const p of elig) { const s = scores.get(p.id); if (s > best) best = s; }
          const winners = elig.filter(p => scores.get(p.id) === best);
          const share = Math.floor(layerPot / winners.length);
          for (const w of winners) {
            w.chips += share;
            wonBySeat.set(w.id, (wonBySeat.get(w.id) || 0) + share);
          }
          const rem = layerPot - share * winners.length;
          if (rem > 0) {
            winners[0].chips += rem;
            wonBySeat.set(winners[0].id, (wonBySeat.get(winners[0].id) || 0) + rem);
          }
        }
        prev = cap;
      }
      for (const [id, amt] of wonBySeat.entries()) {
        if (amt > 0) {
          this.winnerIds.push(id);
          const pl = this.players[id];
          if (pl) pl.lastAction = `${pl.handCat} 赢 +${amt.toLocaleString()}`;
        }
      }
    }

    this.lastActionEvent = { kind: 'potWin', winnerIds: this.winnerIds, amount: this.pot, ts: Date.now() };
    this.pot = 0;
    for (const p of this.players) p.bet = 0;

    // Post-hand bust handling — strictly separated for Cash vs Tournament MTT!
    const bustedHumansForRevive = [];
    if (this.format === 'cash') {
      for (const p of this.players) {
        if (p.isAI && p.chips <= 0) {
          p.chips = this.startChips;
          p.eliminated = false;
          p.needsRevive = false;
          p.lastAction = '自动补码';
        } else if (!p.isAI && p.chips <= 0) {
          p.eliminated = true;
          p.needsRevive = true;
          p.lastAction = '筹码归零 · 待复活';
          bustedHumansForRevive.push(p);
        }
      }
    } else {
      // Tournament MTT: standard elimination (NO dice revive!)
      const newlyOut = this.players.filter(p => !p.eliminated && p.chips <= 0);
      const aliveRemaining = this.players.filter(p => !p.eliminated && p.chips > 0).length;
      newlyOut.forEach((p, i) => {
        p.eliminated = true;
        p.needsRevive = false;
        p.finishRank = aliveRemaining + newlyOut.length - i;
        p.lastAction = `第 ${p.finishRank} 名出局`;
        this.eliminationOrder.push(p);
      });
      const survivorsLeft = this.players.filter(p => !p.eliminated && p.chips > 0);
      if (survivorsLeft.length <= 1) {
        this.sendStateToAll();
        const finishDelay = (this.allinRunout && this.allinRunout.active) ? (this.allinRunout.durationMs + 800) : 1200;
        this.nextHandTimer = setTimeout(() => this.finishTournament(survivorsLeft[0] || null), finishDelay);
        return;
      }
    }

    this.sendStateToAll();

    // Explicitly push reviveRequired event to busted cash players (delayed slightly if All-in runout is playing)
    for (const p of bustedHumansForRevive) {
      this.sendTo(this.clients.get(p.clientId), {
        type: 'reviveRequired',
        reason: 'chips_zero',
        roomCode: this.code,
        deferForRunout: !!(this.allinRunout && this.allinRunout.active)
      });
    }

    // Schedule next hand automatically only if playable humans exist (or in MTT)
    // Dynamically extend wait time when All-in Runout is playing so clients never get cut off mid-river!
    const playableHumans = this.players.filter(p => !p.isAI && !p.eliminated && p.chips > 0);
    if (this.format === 'tournament' || playableHumans.length > 0) {
      const nextDelay = (this.allinRunout && this.allinRunout.active)
        ? (this.allinRunout.durationMs + 1200)
        : 3600;
      this.nextHandTimer = setTimeout(() => {
        if (this.handOver && !this.tournamentOver) this.startNewHand();
      }, nextDelay);
    }
  }

  finishTournament(champion) {
    this.clearTimers();
    this.tournamentOver = true;
    this.handOver = true;
    if (champion) champion.finishRank = 1;
    this.standings = [
      ...(champion ? [champion] : []),
      ...[...this.eliminationOrder].reverse()
    ].map((p, idx) => ({
      rank: idx + 1,
      id: p.id,
      name: p.name,
      isAI: p.isAI,
      chips: p.chips
    }));
    this.sendStateToAll();
    this.broadcast({
      type: 'tournamentFinished',
      champion: champion ? { id: champion.id, name: champion.name, chips: champion.chips } : null,
      standings: this.standings,
      handNumber: this.handNumber,
      level: MTT_LEVELS[this.blindLevelIdx]
    });
  }

  buildStateFor(clientId) {
    const me = this.players.find(p => !p.isAI && p.clientId === clientId) || null;
    const isShowdown = this.phase === 'showdown' && this.players.filter(p => !p.eliminated && !p.folded).length > 1;
    const lv = this.format === 'tournament' ? MTT_LEVELS[this.blindLevelIdx] : null;
    const aliveCount = this.players.filter(p => !p.eliminated && (p.chips > 0 || p.totalBet > 0)).length;

    return {
      type: 'state',
      roomCode: this.code,
      format: this.format,
      started: this.started,
      tournamentOver: this.tournamentOver,
      handOver: this.handOver,
      handNumber: this.handNumber,
      phase: this.phase,
      burnCount: this.burnCount || 0,
      allinRunout: this.allinRunout || null,
      sb: this.sb,
      bb: this.bb,
      ante: this.ante,
      blindLevel: lv ? lv.level : 0,
      handsToNextBlind: lv ? (MTT_HANDS_PER_LEVEL - (this.handNumber % MTT_HANDS_PER_LEVEL)) : 0,
      aliveCount,
      maxSeats: this.maxSeats,
      pot: this.pot,
      currentBet: this.currentBet,
      minRaise: this.minRaise,
      dealerIdx: this.dealerIdx,
      sbIdx: this.sbIdx,
      bbIdx: this.bbIdx,
      turnIdx: this.turnIdx,
      turnDeadline: this.turnDeadline,
      preflopRaiseCount: this.preflopRaiseCount,
      preflopAggressorIdx: this.preflopAggressorIdx,
      community: this.community,
      winnerIds: this.winnerIds,
      lastPotWon: this.lastPotWon,
      lastActionEvent: this.lastActionEvent,
      standings: this.standings,
      isHost: !!(me && this.hostClientId === clientId),
      mySeatId: me ? me.id : -1,
      myNeedsRevive: !!(me && this.format === 'cash' && me.needsRevive && me.chips <= 0),
      players: this.players.map(p => {
        const reveal = (me && p.id === me.id) || (isShowdown && !p.folded && !p.eliminated);
        return {
          id: p.id,
          name: p.name,
          avatar: p.avatar,
          isAI: p.isAI,
          aiDifficulty: p.aiDifficulty,
          disconnected: p.disconnected,
          chips: p.chips,
          bet: p.bet,
          totalBet: p.totalBet,
          folded: p.folded,
          allIn: p.allIn,
          eliminated: p.eliminated,
          needsRevive: p.needsRevive,
          finishRank: p.finishRank,
          lastAction: p.lastAction,
          handCat: reveal ? p.handCat : '',
          cards: reveal ? p.cards : (p.cards.length ? [{ hidden: true }, { hidden: true }] : [])
        };
      })
    };
  }

  sendStateToAll() {
    for (const [cid, ws] of this.clients.entries()) {
      this.sendTo(ws, this.buildStateFor(cid));
    }
  }
}

// ===================== HTTP + WEBSOCKET SERVER =====================
const rooms = new Map();

function readJsonBody(req, limit = 65536) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > limit) {
        req.destroy();
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      try { resolve(JSON.parse(body || '{}')); }
      catch (e) { reject(new Error('Invalid JSON')); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  const raw = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(raw);
}

function serveStaticFile(res, filePath) {
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache, no-store, must-revalidate' : 'public, max-age=300'
    });
    res.end(content);
  });
}

function createAppServer() {
  const server = http.createServer(async (req, res) => {
    try {
      const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = parsedUrl.pathname;

      if (pathname === '/health' && req.method === 'GET') {
        const mem = process.memoryUsage();
        return sendJson(res, 200, {
          ok: true,
          mode: 'pure-holdem-v3',
          rooms: rooms.size,
          uptimeSec: Math.round(process.uptime()),
          rssMB: Number((mem.rss / 1048576).toFixed(1)),
          heapMB: Number((mem.heapUsed / 1048576).toFixed(1))
        });
      }

      if (pathname === '/api/rooms' && req.method === 'GET') {
        const list = [];
        for (const r of rooms.values()) {
          if (!r.started && r.players.length < r.maxSeats) {
            list.push({
              code: r.code,
              format: r.format,
              players: r.players.length,
              maxSeats: r.maxSeats,
              sb: r.sb,
              bb: r.bb
            });
          }
        }
        return sendJson(res, 200, { ok: true, rooms: list });
      }

      // Solo mode real V2.5+ AI Decision API
      if (pathname === '/api/ai-decision' && req.method === 'POST') {
        const d = await readJsonBody(req);
        const bb = Math.max(1, Number(d.bb) || 200);
        const tableSize = Math.max(2, Number(d.tableSize) || 6);
        const exProf = d.primaryOppStats
          ? holdemAI.getBayesianExploitProfile({ stats: d.primaryOppStats }, tableSize)
          : (d.exProf || null);
        const dec = holdemAI.decideHoldemV2({
          phase: d.phase || 'preflop',
          community: Array.isArray(d.community) ? d.community : [],
          holeCards: Array.isArray(d.holeCards) ? d.holeCards : [],
          toCall: Math.max(0, Number(d.toCall) || 0),
          pot: Math.max(bb, Number(d.pot) || bb),
          bb,
          chips: Math.max(0, Number(d.chips) || 0),
          bet: Math.max(0, Number(d.bet) || 0),
          minRaise: Math.max(bb, Number(d.minRaise) || bb),
          tableSize,
          activeOpps: Math.max(1, Number(d.activeOpps) || 1),
          pos: d.pos || 'BTN',
          isIP: !!d.isIP,
          playersBehindToAct: Number(d.playersBehindToAct) || 0,
          isPFA: !!d.isPFA,
          is3BetPot: !!d.is3BetPot,
          preflopRaiseCount: Number(d.preflopRaiseCount) || 0,
          effStackBB: Number(d.effStackBB) || 100,
          isTournament: !!d.isTournament,
          exProf,
          styleMod: d.styleMod || null,
          limpersInPot: Number(d.limpersInPot) || 0,
          oppActionLine: Array.isArray(d.oppActionLine) ? d.oppActionLine : [],
          flopCheckedThrough: !!d.flopCheckedThrough,
          roundChips: (v) => roundToStep(v, bb)
        });
        return sendJson(res, 200, { ok: true, decision: dec });
      }

      // AI 复盘/教练 5-Dim GTO Evaluation API
      if (pathname === '/api/gto-eval' && req.method === 'POST') {
        const d = await readJsonBody(req);
        const bb = Math.max(1, Number(d.bb) || 200);
        const tableSize = Math.max(2, Number(d.tableSize) || 6);
        const exProf = d.primaryOppStats
          ? holdemAI.getBayesianExploitProfile({ stats: d.primaryOppStats }, tableSize)
          : (d.exProf || null);
        const evalRes = holdemAI.evaluateSpotForReviewV2({
          phase: d.phase || 'flop',
          community: Array.isArray(d.community) ? d.community : [],
          holeCards: Array.isArray(d.holeCards) ? d.holeCards : [],
          toCall: Math.max(0, Number(d.toCall) || 0),
          pot: Math.max(bb, Number(d.pot) || bb),
          bb,
          chips: Math.max(0, Number(d.chips) || 0),
          bet: Math.max(0, Number(d.bet) || 0),
          minRaise: Math.max(bb, Number(d.minRaise) || bb),
          tableSize,
          activeOpps: Math.max(1, Number(d.numOpponents || d.activeOpps) || 1),
          pos: d.pos || (d.isIP ? 'BTN' : 'BB'),
          isIP: !!d.isIP,
          playersBehindToAct: Number(d.playersBehindToAct) || 0,
          isPFA: !!d.isPFA,
          is3BetPot: !!d.is3BetPot,
          preflopRaiseCount: Number(d.preflopRaiseCount) || 0,
          effStackBB: Number(d.effStackBB) || 100,
          isTournament: !!d.isTournament,
          villainPos: d.villainPos || '',
          exProf,
          userAction: d.userAction || null,
          roundChips: (v) => roundToStep(v, bb)
        });
        return sendJson(res, 200, { ok: true, ...evalRes });
      }

      // Fast Equity API for Solo / Online Hero HUD
      if (pathname === '/api/equity' && req.method === 'POST') {
        const d = await readJsonBody(req);
        const hole = Array.isArray(d.holeCards) ? d.holeCards : [];
        const comm = Array.isArray(d.community) ? d.community : [];
        const opps = Math.max(1, Math.min(8, Number(d.activeOpps) || 1));
        if (hole.length < 2) return sendJson(res, 200, { ok: true, equity: 0.5 });
        const eq = holdemAI.fastMonteCarloEquity(hole, comm, opps, 360);
        return sendJson(res, 200, { ok: true, equity: Number(eq.toFixed(4)) });
      }

      // Static frontend routes
      if (pathname === '/favicon.ico') {
        res.writeHead(204);
        return res.end();
      }

      if (pathname === '/' || pathname === '/index.html') {
        return serveStaticFile(res, INDEX_PATH);
      }

      if (pathname.startsWith('/public/')) {
        const rel = pathname.slice('/public/'.length);
        const resolved = path.resolve(PUBLIC_DIR, rel);
        if (!resolved.startsWith(PUBLIC_DIR + path.sep)) {
          res.writeHead(403);
          return res.end('Forbidden');
        }
        return serveStaticFile(res, resolved);
      }

      return sendJson(res, 404, { ok: false, error: 'Route not found (Pure Texas Hold\'em V3)' });
    } catch (err) {
      console.error('[HTTP Error]', err.message);
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  });

  const wss = new WebSocketServer({ server, perMessageDeflate: false });

  wss.on('connection', (ws) => {
    ws.isAlive = true;
    ws.clientId = null;
    ws.roomCode = null;

    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('error', () => {});

    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(String(raw || '{}')); } catch (_) { return; }
      if (!msg || typeof msg.type !== 'string') return;

      if (msg.type === 'ping') {
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
        return;
      }

      const clientId = String(msg.clientId || ws.clientId || crypto.randomBytes(6).toString('hex'));
      ws.clientId = clientId;

      if (msg.type === 'createRoom') {
        const code = generateRoomCode(rooms);
        const room = new HoldemRoom(code, {
          format: msg.format === 'tournament' ? 'tournament' : 'cash',
          maxSeats: Number(msg.maxSeats) || 9,
          aiDifficulty: msg.aiDifficulty || 'master'
        });
        rooms.set(code, room);
        ws.roomCode = code;
        const res = room.addHuman(ws, clientId, msg.name, msg.playerToken);
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'roomJoined', roomCode: code, ...res }));
        return;
      }

      if (msg.type === 'joinRoom') {
        const code = String(msg.roomCode || '').trim().toUpperCase();
        const room = rooms.get(code);
        if (!room) {
          if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'error', message: `未找到房间 ${code}` }));
          return;
        }
        ws.roomCode = code;
        const res = room.addHuman(ws, clientId, msg.name, msg.playerToken);
        if (!res.ok) {
          if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'error', message: res.error }));
          return;
        }
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'roomJoined', roomCode: code, ...res }));
        return;
      }

      if (msg.type === 'REJOIN_ROOM') {
        const code = String(msg.roomCode || '').trim().toUpperCase();
        const room = rooms.get(code);
        if (!room) {
          if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'rejoinFailed', reason: 'room_expired', roomCode: code }));
          return;
        }
        const res = room.rejoinHuman(ws, msg.playerToken, clientId);
        if (!res.ok) {
          if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'rejoinFailed', reason: res.reason, roomCode: code }));
          return;
        }
        ws.roomCode = code;
        ws.clientId = res.clientId;
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'rejoinSuccess', roomCode: code, ...res }));
        return;
      }

      const room = rooms.get(ws.roomCode || String(msg.roomCode || '').toUpperCase());
      if (!room) return;

      if (msg.type === 'addAI') {
        const r = room.addAI(msg.difficulty);
        if (!r.ok && ws.readyState === 1) ws.send(JSON.stringify({ type: 'error', message: r.error }));
      } else if (msg.type === 'removeAI') {
        room.removeLastAI();
      } else if (msg.type === 'startGame') {
        const r = room.startGame(clientId);
        if (!r.ok && ws.readyState === 1) ws.send(JSON.stringify({ type: 'error', message: r.error }));
      } else if (msg.type === 'action') {
        room.handleHumanAction(clientId, msg.action, msg.raiseTo);
      } else if (msg.type === 'nextHand') {
        if (room.handOver && !room.tournamentOver) room.startNewHand();
      } else if (msg.type === 'cashReviveGrant') {
        const r = room.handleCashReviveGrant(clientId, msg.amount);
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'cashReviveResult', ...r }));
      } else if (msg.type === 'leaveRoom') {
        room.handleDisconnect(clientId, true);
        ws.roomCode = null;
      }
    });

    ws.on('close', () => {
      if (ws.roomCode && ws.clientId) {
        const room = rooms.get(ws.roomCode);
        if (room) room.handleDisconnect(ws.clientId, false);
      }
    });
  });

  // Heartbeat & idle room GC (protects 90s grace rooms & keeps memory well under Render 512 MB cap)
  const hbInterval = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { try { ws.terminate(); } catch (_) {} continue; }
      ws.isAlive = false;
      try { ws.ping(); } catch (_) {}
    }
    const now = Date.now();
    for (const [code, r] of rooms.entries()) {
      if (!r.hasConnectedHumans() && !r.hasGraceHumans() && now - r.lastActivityAt > 15 * 60 * 1000) {
        r.clearTimers(true);
        rooms.delete(code);
      }
    }
  }, 30000);
  if (hbInterval.unref) hbInterval.unref();

  return { server, wss, rooms };
}

process.on('uncaughtException', (err) => {
  console.error('[UncaughtException Guard]', err && err.stack ? err.stack : err);
});
process.on('unhandledRejection', (err) => {
  console.error('[UnhandledRejection Guard]', err && err.stack ? err.stack : err);
});

if (require.main === module) {
  const { server } = createAppServer();
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[Pure Hold'em V3] Server listening on http://0.0.0.0:${PORT} (AI V2.5+ 5-Charts Active)`);
  });
}

module.exports = { HoldemRoom, createAppServer, MTT_LEVELS, CASH_DEFAULTS };
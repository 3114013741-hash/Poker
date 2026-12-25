'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocket, WebSocketServer } = require('ws');
const holdemAI = require('./src/ai');
const roster = require('./public/roster');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const AVATARS_DIR = path.join(PUBLIC_DIR, 'avatars');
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
const MTT_BLIND_INTERVAL_MS = 150000; // 2.5 min turbo blind clock (in addition to hand-count escalation)
const SHOWDOWN_HOLD_MS = 6000; // showdown / all-in runout result display
const FOLD_WIN_HOLD_MS = 2400; // everyone folded: snappy next hand
const FOLD_WIN_SHOW_DECIDE_MS = 4000; // fold-winner optional show-cards decision window (4s)
const FOLD_WIN_SHOW_DISPLAY_MS = 3000; // reveal duration after winner chooses to show 1 or 2 cards
const AI_FLASHY_SHOW_PERSONAS = new Set(['neymar', 'donk', 'cr7', 'theshy', 'uzi']);
const DISCONNECT_GRACE_MS = 90000; // 90s iOS Safari background seat preservation
const DISCONNECT_TURN_GRACE_MS = Math.max(250, Number(process.env.HOLDEM_DISCONNECT_TURN_GRACE_MS) || 12000); // 12s quick auto-check/fold on turn
const AI_WATCHDOG_MS = Math.max(1500, Number(process.env.HOLDEM_AI_WATCHDOG_MS) || 7000); // 7s hard AI stall watchdog
const MAX_WS_BUFFERED_BYTES = 512 * 1024; // 512KB per-socket backpressure guard
let globalConnSeq = 1;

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
  if (all.length === 5) return (holdemAI.eval5Ints || holdemAI.eval5)(all[0], all[1], all[2], all[3], all[4]);
  return 0;
}

// HARD INVARIANT: a seat may act in the current hand ONLY if it really holds 2 hole cards dealt this hand.
// (Revived / busted / waiting seats can never call, raise, fold or shove with no cards!)
const VALID_ACTIONS = new Set(['fold', 'check', 'call', 'raise', 'allin']);
function isActionable(p) {
  return !!p && p.inCurrentHand === true && !p.waitNextHand && !p.busted && !p.folded && !p.allIn &&
    !p.eliminated && Array.isArray(p.cards) && p.cards.length === 2;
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
    this.onEmpty = typeof options.onEmpty === 'function' ? options.onEmpty : null;
    this.blindIntervalMs = Math.max(1000, Number(options.blindIntervalMs) || MTT_BLIND_INTERVAL_MS);

    this.started = false;
    this.roomStatus = 'WAITING'; // 'WAITING' | 'PLAYING' | 'TOURNAMENT_FINISHED'
    this.tournamentOver = false;
    this.tournamentCount = 0;
    this.handOver = true;
    this.handNumber = 0;
    this.blindLevelIdx = 0;
    this.nextBlindAt = 0;

    const lv = this.format === 'tournament' ? MTT_LEVELS[0] : CASH_DEFAULTS;
    this.sb = lv.sb;
    this.bb = lv.bb;
    this.ante = lv.ante || 0;
    this.startChips = this.format === 'tournament' ? MTT_START_CHIPS : CASH_DEFAULTS.startChips;

    this.players = []; // seated players (humans + AI)
    this.clients = new Map(); // clientId -> ws
    this.disconnectTimers = new Map(); // clientId -> Timeout (90s grace)
    this.hostId = null; // permanent stable host playerToken (never ephemeral connId / ws)
    this.hostClientId = null; // synced active clientId of current host
    this.stateVersion = 0;
    this.handId = '';
    this.disconnectTurnGraceMs = Math.max(250, Number(options.disconnectTurnGraceMs) || DISCONNECT_TURN_GRACE_MS);
    this.aiWatchdogMs = Math.max(500, Number(options.aiWatchdogMs) || AI_WATCHDOG_MS);

    // Active hand state
    this.phase = 'waiting'; // waiting | preflop | flop | turn | river | rit_vote | showdown
    this.deck = [];
    this.community = [];
    this.burnCount = 0;
    this.allinRunout = null;
    this.ritState = null;
    this.foldWinShow = null;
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
    this.handActionLog = [];
    this.chatHistory = []; // Capped at 60 plain-text messages per room
    this.chatLastSentAt = new Map(); // clientId -> timestamp (800ms throttle)

    this.rangeTracker = new holdemAI.HandRangeTracker();
    this.multiwayBook = new holdemAI.MultiwayRangeBook();

    this.turnTimer = null;
    this.turnDeadline = 0;
    this.turnVersion = 0;
    this.aiThinkingSeatId = -1;
    this.aiTimer = null;
    this.aiWatchdogTimer = null;
    this.nextHandTimer = null;
    this.nextHandAt = 0;
    this.blindTimer = null;
    this.ritTimer = null;
    this.ritAiTimers = [];
  }

  touch() {
    this.lastActivityAt = Date.now();
  }

  stopMttBlindTimer() {
    if (this.blindTimer) { clearTimeout(this.blindTimer); this.blindTimer = null; }
    this.nextBlindAt = 0;
  }

  startMttBlindTimer() {
    this.stopMttBlindTimer();
    if (this.format !== 'tournament' || !this.started || this.tournamentOver) return;
    if (this.blindLevelIdx >= MTT_LEVELS.length - 1) return;
    this.nextBlindAt = Date.now() + this.blindIntervalMs;
    const t = setTimeout(() => {
      this.blindTimer = null;
      if (this.format !== 'tournament' || !this.started || this.tournamentOver) return;
      if (this.blindLevelIdx < MTT_LEVELS.length - 1) {
        this.blindLevelIdx++;
        const lv = MTT_LEVELS[this.blindLevelIdx];
        this.sb = lv.sb;
        this.bb = lv.bb;
        this.ante = lv.ante;
        this.broadcastToast(`⏱️ 涨盲时间到！Level ${lv.level}：${lv.sb}/${lv.bb}${lv.ante ? ' (前注 ' + lv.ante + ')' : ''}`, 'amber');
        this.sendStateToAll();
      }
      this.startMttBlindTimer();
    }, this.blindIntervalMs);
    if (t.unref) t.unref();
    this.blindTimer = t;
  }

  clearTimers(includeDisconnect = false, includeBlind = false) {
    this.turnVersion++;
    this.aiThinkingSeatId = -1;
    if (this.turnTimer) { clearTimeout(this.turnTimer); this.turnTimer = null; }
    if (this.aiTimer) { clearTimeout(this.aiTimer); this.aiTimer = null; }
    if (this.aiWatchdogTimer) { clearTimeout(this.aiWatchdogTimer); this.aiWatchdogTimer = null; }
    if (this.nextHandTimer) { clearTimeout(this.nextHandTimer); this.nextHandTimer = null; }
    if (this.ritTimer) { clearTimeout(this.ritTimer); this.ritTimer = null; }
    if (this.ritAiTimers && this.ritAiTimers.length) {
      for (const t of this.ritAiTimers) clearTimeout(t);
      this.ritAiTimers = [];
    }
    this.turnDeadline = 0;
    if (includeBlind || includeDisconnect) {
      this.stopMttBlindTimer();
    }
    if (includeDisconnect) {
      for (const t of this.disconnectTimers.values()) clearTimeout(t);
      this.disconnectTimers.clear();
    }
  }

  setHostPlayer(p) {
    if (p && !p.isAI) {
      this.hostId = p.playerToken || p.clientId;
      this.hostClientId = p.clientId;
    } else {
      this.hostId = null;
      this.hostClientId = null;
    }
  }

  isHostPlayer(p) {
    if (!p || p.isAI) return false;
    if (this.hostId && p.playerToken) return p.playerToken === this.hostId;
    return !!(this.hostClientId && p.clientId === this.hostClientId);
  }

  isHostClient(clientId) {
    if (!clientId) return false;
    const me = this.players.find(pl => !pl.isAI && pl.clientId === clientId);
    if (!me) return false;
    return this.isHostPlayer(me);
  }

  // Host authority is permanently bound to stable hostId (playerToken), NOT ephemeral connId/ws.
  // A host briefly disconnected within the 90s iOS Safari background grace window KEEPS host authority!
  // Transfer happens ONLY on explicit leave (disconnectedAt === 0 / removed) or after full 90s grace expiry.
  ensureActiveHost(announce = false) {
    const now = Date.now();
    const isOnlineHuman = (pl) => !pl.isAI && !pl.disconnected && this.clients.has(pl.clientId);
    const isInGraceHuman = (pl) => !pl.isAI && pl.disconnected && pl.disconnectedAt > 0 && (now - pl.disconnectedAt) < DISCONNECT_GRACE_MS;

    const curHost = (this.hostId || this.hostClientId)
      ? this.players.find(pl => this.isHostPlayer(pl) && (isOnlineHuman(pl) || isInGraceHuman(pl)))
      : null;
    if (curHost) {
      this.setHostPlayer(curHost);
      return curHost;
    }

    const prevHostId = this.hostId;
    const nextOnline = this.players.find(isOnlineHuman);
    const nextCandidate = nextOnline || this.players.find(isInGraceHuman) || null;
    this.setHostPlayer(nextCandidate);
    if (announce && nextOnline && nextOnline.playerToken !== prevHostId) {
      this.broadcastToast(`👑 房主已自动移交至 ${nextOnline.name}`, 'info');
    }
    return nextCandidate;
  }

  hasConnectedHumans() {
    return this.players.some(p => !p.isAI && !p.disconnected && this.clients.has(p.clientId));
  }

  hasGraceHumans() {
    const now = Date.now();
    return this.players.some(p => !p.isAI && p.disconnected && p.disconnectedAt && (now - p.disconnectedAt) < DISCONNECT_GRACE_MS);
  }

  // Zero-blocking isolated single-client send (checks OPEN + backpressure + isolated try/catch)
  sendTo(ws, payload) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    if (typeof ws.bufferedAmount === 'number' && ws.bufferedAmount > MAX_WS_BUFFERED_BYTES) return false;
    try {
      const raw = typeof payload === 'string' ? payload : JSON.stringify(payload);
      ws.send(raw);
      return true;
    } catch (_) {
      return false;
    }
  }

  broadcast(payload) {
    let raw;
    try { raw = JSON.stringify(payload); } catch (_) { return; }
    for (const [cid, ws] of this.clients.entries()) {
      if (!ws || ws.readyState !== WebSocket.OPEN) continue;
      if (typeof ws.bufferedAmount === 'number' && ws.bufferedAmount > MAX_WS_BUFFERED_BYTES) continue;
      try { ws.send(raw); } catch (_) {}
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

  // Attach new generation connId & cleanly mark any previous socket as superseded (prevents stale close race!)
  bindPlayerSocket(player, ws) {
    const oldWs = this.clients.get(player.clientId);
    if (oldWs && oldWs !== ws) {
      oldWs._superseded = true;
    }
    const nextConnId = (ws && ws.connId) ? ws.connId : (++globalConnSeq);
    if (ws) ws.connId = nextConnId;
    player.connId = nextConnId;
    player.activeConnId = nextConnId;
    this.clients.set(player.clientId, ws);
    return nextConnId;
  }

  // Zero-entry-fee join: humans join completely free with default chips + persistent playerToken + selectedAvatarId!
  addHuman(ws, clientId, rawName, rawToken = '', rawAvatarId = '') {
    this.touch();
    const name = String(rawName || '玩家').trim().slice(0, 14) || '玩家';
    const token = String(rawToken || '').trim() || crypto.randomBytes(12).toString('hex');
    const avatarId = roster.isValidAvatarId(rawAvatarId) ? rawAvatarId : roster.DEFAULT_AVATAR_ID;
    const existing = this.players.find(p => !p.isAI && ((rawToken && p.playerToken === rawToken) || p.clientId === clientId));
    if (existing) {
      this.cancelDisconnectTimer(existing.clientId);
      const prevCid = existing.clientId;
      if (prevCid !== clientId) {
        const prevWs = this.clients.get(prevCid);
        if (prevWs && prevWs !== ws) prevWs._superseded = true;
        this.clients.delete(prevCid);
        existing.clientId = clientId;
      }
      existing.disconnected = false;
      existing.disconnectedAt = 0;
      existing._wasOnlineThisHand = true;
      existing.consecutiveOfflineHands = 0;
      if (!this.started) {
        existing.sittingOut = false;
        existing.waitNextHand = false;
        existing.busted = false;
        existing.folded = false;
      }
      existing.name = name;
      if (roster.isValidAvatarId(rawAvatarId)) existing.avatar = rawAvatarId;
      else if (!roster.isValidAvatarId(existing.avatar)) existing.avatar = roster.DEFAULT_AVATAR_ID;
      const connId = this.bindPlayerSocket(existing, ws);
      if (this.isHostPlayer(existing) || !this.hostId) this.setHostPlayer(existing);
      this.sendStateToAll(existing.clientId);
      if (this.format === 'cash' && existing.needsRevive && existing.chips <= 0) {
        this.sendTo(ws, { type: 'reviveRequired', reason: 'chips_zero', roomCode: this.code });
      }
      return { ok: true, reconnected: true, playerId: existing.id, playerToken: existing.playerToken, avatarId: existing.avatar, connId };
    }

    const isIntermission = this.format === 'tournament' && this.roomStatus === 'TOURNAMENT_FINISHED';
    if (this.started && !isIntermission) {
      return { ok: false, error: '牌局已开始，请新建房间或等待下一局' };
    }
    if (this.players.length >= this.maxSeats) {
      if (isIntermission) {
        // Make room for a real friend joining between MTTs by releasing 1 AI seat if available
        let aiIdx = -1;
        for (let i = this.players.length - 1; i >= 0; i--) {
          if (this.players[i].isAI) { aiIdx = i; break; }
        }
        if (aiIdx >= 0) {
          this.players.splice(aiIdx, 1);
          this.players.forEach((pl, idx) => { pl.id = idx; });
        }
      }
      if (this.players.length >= this.maxSeats) {
        return { ok: false, error: '房间座位已满' };
      }
    }

    // If an AI seat previously held this human's chosen avatar, cleanly swap that AI to a fresh unused legend!
    const collideAI = this.players.find(p => p.isAI && p.avatar === avatarId);
    if (collideAI) {
      const usedAll = this.players.map(p => p.avatar).concat([avatarId]);
      const [swapPick] = roster.pickRandomUniqueAI(usedAll, 1);
      if (swapPick) {
        collideAI.name = swapPick.displayName;
        collideAI.avatar = swapPick.id;
        collideAI.personaId = swapPick.id;
      }
    }

    const seatId = this.players.length;
    const player = {
      id: seatId,
      clientId,
      playerToken: token,
      connId: 0,
      name,
      avatar: avatarId,
      personaId: null,
      isAI: false,
      aiDifficulty: null,
      disconnected: false,
      disconnectedAt: 0,
      sittingOut: false,
      consecutiveOfflineHands: 0,
      _wasOnlineThisHand: true,
      chips: this.startChips,
      cards: [],
      bet: 0,
      totalBet: 0,
      folded: isIntermission,
      allIn: false,
      acted: false,
      eliminated: false,
      busted: false,
      inCurrentHand: false,
      waitNextHand: isIntermission,
      needsRevive: false,
      finishRank: null,
      lastAction: isIntermission ? '等待下一把' : '',
      handCat: '',
      stats: makeFreshStats(),
      handLine: []
    };
    this.players.push(player);
    const connId = this.bindPlayerSocket(player, ws);
    this.ensureActiveHost(false);
    if (!this.hostId) this.setHostPlayer(player);
    if (isIntermission) {
      this.broadcastToast(`🎉 ${name} 已加入房间，将在下一把锦标赛自动入局！`, 'emerald');
    }
    this.sendStateToAll();
    return { ok: true, reconnected: false, playerId: seatId, playerToken: token, avatarId, connId };
  }

  // Seamless reconnect via persistent playerToken (within 90s grace window! Single snapshot, zero replay!)
  rejoinHuman(ws, playerToken, clientId) {
    this.touch();
    const p = this.players.find(pl => !pl.isAI && ((playerToken && pl.playerToken === playerToken) || (clientId && pl.clientId === clientId)));
    if (!p) {
      return { ok: false, reason: 'seat_not_found' };
    }
    this.cancelDisconnectTimer(p.clientId);
    const prevCid = p.clientId;
    if (clientId && prevCid !== clientId) {
      const prevWs = this.clients.get(prevCid);
      if (prevWs && prevWs !== ws) prevWs._superseded = true;
      this.clients.delete(prevCid);
      p.clientId = clientId;
    }
    p.disconnected = false;
    p.disconnectedAt = 0;
    p._wasOnlineThisHand = true;
    p.consecutiveOfflineHands = 0;
    if (!this.started) {
      p.sittingOut = false;
      p.waitNextHand = false;
      p.busted = false;
      p.folded = false;
    }
    const connId = this.bindPlayerSocket(p, ws);
    if (this.isHostPlayer(p) || !this.hostId) this.setHostPlayer(p);

    // If it is currently this player's turn and the 12s offline auto-act timer was pending, restore full turn!
    if (this.started && !this.handOver && this.turnIdx === p.id && !p.sittingOut && isActionable(p)) {
      if (this.aiTimer) { clearTimeout(this.aiTimer); this.aiTimer = null; }
      if (this.aiWatchdogTimer) { clearTimeout(this.aiWatchdogTimer); this.aiWatchdogTimer = null; }
      if (this.turnTimer) { clearTimeout(this.turnTimer); this.turnTimer = null; }
      const restoredHandId = this.handId;
      const restoredTurnVer = ++this.turnVersion;
      this.turnDeadline = Date.now() + 30000;
      this.turnTimer = setTimeout(() => {
        if (!this.handOver && this.handId === restoredHandId && this.turnVersion === restoredTurnVer && this.turnIdx === p.id) {
          const toCall = Math.max(0, this.currentBet - p.bet);
          this.applyAction(p.id, toCall === 0 ? 'check' : 'fold', 0);
        }
      }, 30500);
    }

    const resPayload = {
      ok: true,
      playerId: p.id,
      clientId: p.clientId,
      playerToken: p.playerToken,
      isHost: this.isHostPlayer(p),
      connId,
      stateVersion: this.stateVersion + 1,
      sittingOut: !!p.sittingOut
    };
    this.sendTo(ws, { type: 'rejoinSuccess', roomCode: this.code, ...resPayload });

    // Emit EXACTLY ONE full snapshot (isRejoinSnapshot=true) to the rejoining client (NO backlog replay!)
    this.sendStateToAll(p.clientId);

    if (this.format === 'cash' && p.needsRevive && p.chips <= 0) {
      this.sendTo(ws, { type: 'reviveRequired', reason: 'chips_zero', roomCode: this.code });
    }
    return resPayload;
  }

  // Return from auto Sit-Out ("回到座位") -> participates seamlessly on the next hand!
  handleSitIn(clientId) {
    this.touch();
    const p = this.players.find(pl => !pl.isAI && pl.clientId === clientId);
    if (!p) return { ok: false, error: '未找到座位' };
    p.sittingOut = false;
    p.consecutiveOfflineHands = 0;
    p._wasOnlineThisHand = true;
    p.lastAction = '下局入座';
    this.broadcastToast(`🪑 ${p.name} 已回到座位，下局参与发牌`, 'emerald');
    this.sendStateToAll();
    if (this.started && this.handOver && !this.tournamentOver && this.phase === 'waiting') {
      if (this.nextHandTimer) clearTimeout(this.nextHandTimer);
      this.nextHandTimer = setTimeout(() => {
        if (this.handOver && !this.tournamentOver) this.startNewHand();
      }, 450);
    }
    return { ok: true };
  }

  addAI(difficulty, requesterClientId = null) {
    this.touch();
    if (this.started) return { ok: false, error: '牌局已开始，无法新增人机' };
    if (requesterClientId && !this.isHostClient(requesterClientId)) {
      return { ok: false, error: '仅房主可增减人机' };
    }
    if (this.players.length >= this.maxSeats) return { ok: false, error: '房间座位已满' };
    const diff = ['rookie', 'pro', 'master'].includes(difficulty) ? difficulty : this.aiDifficulty;
    const usedAvatars = this.players.map(p => p.avatar).filter(Boolean);
    const [pick] = roster.pickRandomUniqueAI(usedAvatars, 1);
    const seatId = this.players.length;
    this.players.push({
      id: seatId,
      clientId: `ai_${seatId}_${crypto.randomBytes(3).toString('hex')}`,
      playerToken: '',
      connId: 0,
      name: pick ? pick.displayName : `AI-${seatId + 1}`,
      avatar: pick ? pick.id : roster.DEFAULT_AVATAR_ID,
      personaId: pick ? pick.id : roster.DEFAULT_AVATAR_ID,
      tiltHandsLeft: 0,
      isAI: true,
      aiDifficulty: diff,
      disconnected: false,
      disconnectedAt: 0,
      sittingOut: false,
      consecutiveOfflineHands: 0,
      _wasOnlineThisHand: true,
      chips: this.startChips,
      cards: [],
      bet: 0,
      totalBet: 0,
      folded: false,
      allIn: false,
      acted: false,
      eliminated: false,
      busted: false,
      inCurrentHand: false,
      waitNextHand: false,
      needsRevive: false,
      finishRank: null,
      lastAction: pick ? pick.personaLabel : (diff === 'master' ? 'AI V3.0' : '进阶AI'),
      handCat: '',
      stats: makeFreshStats(),
      handLine: []
    });
    this.sendStateToAll();
    return { ok: true };
  }

  removeLastAI(requesterClientId = null) {
    this.touch();
    if (this.started) return { ok: false, error: '牌局进行中不可移除人机' };
    if (requesterClientId && !this.isHostClient(requesterClientId)) {
      return { ok: false, error: '仅房主可增减人机' };
    }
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

  handleDisconnect(clientId, isExplicitLeave = false, closingConnId = null) {
    const p = this.players.find(pl => !pl.isAI && (pl.clientId === clientId || (closingConnId !== null && pl.connId === closingConnId)));
    if (!p) {
      if (isExplicitLeave) this.clients.delete(clientId);
      return;
    }

    // GENERATION ISOLATION: ignore delayed close/error from an already-superseded old socket!
    if (!isExplicitLeave && closingConnId !== null && p.activeConnId !== closingConnId) {
      return;
    }

    // Only delete socket mapping if it matches this connection (never wipe a newer socket!)
    const curWs = this.clients.get(p.clientId);
    if (!curWs || isExplicitLeave || closingConnId === null || curWs.connId === closingConnId) {
      this.clients.delete(p.clientId);
    }

    // Explicit "Leave Room" button click -> clean immediate removal / host transfer / empty-room reclaim
    if (isExplicitLeave) {
      this.cancelDisconnectTimer(p.clientId);
      if (!this.started || this.roomStatus === 'TOURNAMENT_FINISHED') {
        this.players = this.players.filter(pl => pl.clientId !== p.clientId);
        this.players.forEach((pl, idx) => { pl.id = idx; });
        this.ensureActiveHost(true);
        if (!this.hasConnectedHumans() && !this.hasGraceHumans()) {
          this.clearTimers(true, true);
          if (this.onEmpty) this.onEmpty(this.code);
          return;
        }
        this.sendStateToAll();
        return;
      }
      p.disconnected = true;
      p.disconnectedAt = 0;
      p.sittingOut = true;
      this.ensureActiveHost(true);
      if (!this.hasConnectedHumans() && !this.hasGraceHumans()) {
        this.clearTimers(true, true);
        if (this.onEmpty) this.onEmpty(this.code);
        return;
      }
      if (!this.handOver && this.turnIdx === p.id) {
        this.sendStateToAll();
        const toCall = Math.max(0, this.currentBet - p.bet);
        this.applyAction(p.id, toCall === 0 ? 'check' : 'fold', 0);
        return;
      }
      // Mid-hand explicit leave when it is NOT their turn: fold cleanly so advanceTurnOrStreet never sees an un-folded sittingOut seat!
      if (!this.handOver && !p.folded && !p.allIn) {
        p.folded = true;
        p.acted = true;
        p.inCurrentHand = false;
        p.lastAction = '已离开(弃牌)';
        const aliveLeft = this.players.filter(pl => !pl.eliminated && !pl.folded);
        if (aliveLeft.length <= 1) {
          this.concludeHand();
          return;
        }
      }
      this.sendStateToAll();
      return;
    }

    // Accidental / iOS Safari background disconnect -> PRESERVE seat, hostId, chips & hole cards for 90s!
    // NEVER transfer host on socket drop; only transfer if full 90s grace expires without REJOIN_ROOM.
    p.disconnected = true;
    p.disconnectedAt = Date.now();
    this.touch();

    // If it's currently their turn, give a 12s quick-return buffer before auto Check/Fold so friends NEVER stall!
    const myTurnNow = this.started && !this.handOver && this.turnIdx === p.id;
    if (myTurnNow) {
      if (this.turnTimer) { clearTimeout(this.turnTimer); this.turnTimer = null; }
      if (this.aiTimer) { clearTimeout(this.aiTimer); this.aiTimer = null; }
      if (this.aiWatchdogTimer) { clearTimeout(this.aiWatchdogTimer); this.aiWatchdogTimer = null; }
      const dcHandId = this.handId;
      const dcTurnVer = ++this.turnVersion;
      const turnGrace = this.disconnectTurnGraceMs;
      this.turnDeadline = Date.now() + turnGrace;
      this.aiTimer = setTimeout(() => {
        if (!this.handOver && this.handId === dcHandId && this.turnVersion === dcTurnVer && this.turnIdx === p.id && p.disconnected) {
          const toCall = Math.max(0, this.currentBet - p.bet);
          this.applyAction(p.id, toCall === 0 ? 'check' : 'fold', 0);
        }
      }, turnGrace);
    }

    this.sendStateToAll();

    // Schedule 90s grace expiration (removes waiting/intermission seat, transfers host, and reclaims empty room)
    const trackedCid = p.clientId;
    const trackedToken = p.playerToken;
    const trackedConnId = p.connId;
    this.cancelDisconnectTimer(trackedCid);
    const graceTimer = setTimeout(() => {
      this.disconnectTimers.delete(trackedCid);
      const stillGone = this.players.find(pl => !pl.isAI && pl.playerToken === trackedToken && pl.activeConnId === trackedConnId && pl.disconnected);
      if (!stillGone) return;
      stillGone.disconnectedAt = 0;
      if (!this.started || this.roomStatus === 'TOURNAMENT_FINISHED') {
        this.players = this.players.filter(pl => !(pl.playerToken === trackedToken && pl.activeConnId === trackedConnId));
        this.players.forEach((pl, idx) => { pl.id = idx; });
      }
      this.ensureActiveHost(true);
      if (!this.hasConnectedHumans() && !this.hasGraceHumans()) {
        this.clearTimers(true, true);
        if (this.onEmpty) this.onEmpty(this.code);
        return;
      }
      this.sendStateToAll();
    }, DISCONNECT_GRACE_MS);
    if (graceTimer.unref) graceTimer.unref();
    this.disconnectTimers.set(trackedCid, graceTimer);
  }

  startGame(requesterClientId) {
    this.touch();
    if (this.started) return { ok: false, error: '牌局已开始' };
    this.ensureActiveHost(false);
    if (this.hostId && !this.isHostClient(requesterClientId)) {
      return { ok: false, error: '仅房主可开始牌局' };
    }
    // Auto-fill 1 AI if solo player starts an online room alone
    if (this.players.length < 2) this.addAI(this.aiDifficulty);
    this.started = true;
    this.roomStatus = 'PLAYING';
    this.tournamentOver = false;
    if (this.format === 'tournament') {
      this.tournamentCount = (this.tournamentCount || 0) + 1;
      this.blindLevelIdx = 0;
      this.sb = MTT_LEVELS[0].sb;
      this.bb = MTT_LEVELS[0].bb;
      this.ante = MTT_LEVELS[0].ante;
    }
    this.handNumber = 0;
    this.eliminationOrder = [];
    this.standings = [];
    this.nextHandAt = 0;
    if (this.format === 'tournament') this.startMttBlindTimer();
    this.startNewHand();
    return { ok: true };
  }

  // Host returns the finished MTT room to the Waiting Lobby (same roomCode, players & sockets preserved!)
  returnToWaitingRoom(requesterClientId) {
    this.touch();
    if (this.format !== 'tournament') {
      return { ok: false, error: '仅锦标赛模式支持返回准备大厅' };
    }
    this.ensureActiveHost(false);
    if (this.hostId && !this.isHostClient(requesterClientId)) {
      return { ok: false, error: '仅房主可返回房间准备大厅' };
    }
    if (this.started && !this.tournamentOver && this.roomStatus !== 'TOURNAMENT_FINISHED') {
      return { ok: false, error: '锦标赛仍在进行中' };
    }

    this.clearTimers(false, true);
    // Drop humans who explicitly left during the previous tournament (keep connected & grace humans + AI)
    this.players = this.players.filter(p => p.isAI || (!p.disconnected && this.clients.has(p.clientId)) || p.disconnectedAt > 0);
    this.players.forEach((p, idx) => {
      p.id = idx;
      p.chips = this.startChips;
      p.cards = [];
      p.bet = 0;
      p.currentBet = 0;
      p.totalBet = 0;
      p.folded = false;
      p.allIn = false;
      p.acted = false;
      p.eliminated = false;
      p.busted = false;
      p.inCurrentHand = false;
      p.waitNextHand = false;
      p.needsRevive = false;
      p.sittingOut = false;
      p.consecutiveOfflineHands = 0;
      p.finishRank = null;
      p.handCat = '';
      p.handLine = [];
      p.tiltHandsLeft = 0;
      p.lastAction = p.isAI ? (p.aiDifficulty === 'master' ? 'AI V3.0' : '进阶AI') : '';
      p.stats = makeFreshStats();
    });

    this.started = false;
    this.roomStatus = 'WAITING';
    this.tournamentOver = false;
    this.handOver = true;
    this.phase = 'waiting';
    this.handNumber = 0;
    this.blindLevelIdx = 0;
    this.sb = MTT_LEVELS[0].sb;
    this.bb = MTT_LEVELS[0].bb;
    this.ante = MTT_LEVELS[0].ante;
    this.pot = 0;
    this.currentBet = 0;
    this.minRaise = this.bb;
    this.dealerIdx = -1;
    this.sbIdx = -1;
    this.bbIdx = -1;
    this.turnIdx = -1;
    this.community = [];
    this.burnCount = 0;
    this.allinRunout = null;
    this.ritState = null;
    this.foldWinShow = null;
    this.winnerIds = [];
    this.lastPotWon = 0;
    this.lastActionEvent = null;
    this.nextHandAt = 0;
    this.eliminationOrder = [];
    this.standings = [];
    this.actionLog = [];
    this.handActionLog = [];
    this.rangeTracker.reset();
    this.multiwayBook.reset();

    this.ensureActiveHost(false);
    this.broadcastToast(`🏠 房主已返回准备大厅（房号 ${this.code}），可增减 AI 或邀请好友加入`, 'info');
    this.sendStateToAll();
    return { ok: true };
  }

  // Atomic one-click MTT restart in the SAME room: cancels all timers, restores 10,000 chips & L1 (100/200), deals Hand #1!
  restartTournament(requesterClientId) {
    this.touch();
    if (this.format !== 'tournament') {
      return { ok: false, error: '仅锦标赛模式支持再来一局' };
    }
    this.ensureActiveHost(false);
    if (this.hostId && !this.isHostClient(requesterClientId)) {
      return { ok: false, error: '仅房主可开始下一把锦标赛' };
    }
    if (this.started && !this.tournamentOver && this.roomStatus !== 'TOURNAMENT_FINISHED') {
      return { ok: false, error: '当前锦标赛尚未结束' };
    }

    this.clearTimers(false, true);

    // Keep all online/grace humans and existing AIs; strip explicitly-left humans
    this.players = this.players.filter(p => p.isAI || (!p.disconnected && this.clients.has(p.clientId)) || p.disconnectedAt > 0);
    // Ensure at least 2 players
    if (this.players.length < 2) {
      this.started = false;
      this.addAI(this.aiDifficulty);
    }

    // Refresh AI legends uniquely without colliding with any human's selected avatar
    const humanAvatars = this.players.filter(p => !p.isAI).map(p => p.avatar).filter(Boolean);
    const aiSeats = this.players.filter(p => p.isAI);
    const freshPicks = roster.pickRandomUniqueAI(humanAvatars, aiSeats.length);
    aiSeats.forEach((ai, i) => {
      const pick = freshPicks[i];
      if (pick) {
        ai.name = pick.displayName;
        ai.avatar = pick.id;
        ai.personaId = pick.id;
      }
    });

    // Full clean per-player reset
    this.players.forEach((p, idx) => {
      p.id = idx;
      p.chips = MTT_START_CHIPS;
      p.cards = [];
      p.bet = 0;
      p.currentBet = 0;
      p.totalBet = 0;
      p.folded = false;
      p.allIn = false;
      p.acted = false;
      p.eliminated = false;
      p.busted = false;
      p.inCurrentHand = false;
      p.waitNextHand = false;
      p.needsRevive = false;
      p.sittingOut = false;
      p.consecutiveOfflineHands = 0;
      p._wasOnlineThisHand = p.isAI ? true : !p.disconnected;
      p.finishRank = null;
      p.handCat = '';
      p.handLine = [];
      p.tiltHandsLeft = 0;
      p.lastAction = '';
      p.stats = makeFreshStats();
    });

    // Full clean tournament state reset
    this.started = true;
    this.roomStatus = 'PLAYING';
    this.tournamentOver = false;
    this.tournamentCount = (this.tournamentCount || 0) + 1;
    this.handOver = true;
    this.phase = 'waiting';
    this.handNumber = 0;
    this.blindLevelIdx = 0;
    this.sb = MTT_LEVELS[0].sb;
    this.bb = MTT_LEVELS[0].bb;
    this.ante = MTT_LEVELS[0].ante;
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
    this.community = [];
    this.burnCount = 0;
    this.allinRunout = null;
    this.ritState = null;
    this.foldWinShow = null;
    this.winnerIds = [];
    this.lastPotWon = 0;
    this.lastActionEvent = null;
    this.nextHandAt = 0;
    this.eliminationOrder = [];
    this.standings = [];
    this.actionLog = [];
    this.handActionLog = [];
    this.rangeTracker.reset();
    this.multiwayBook.reset();

    this.ensureActiveHost(false);
    this.startMttBlindTimer();
    this.broadcastToast(`🏆 第 ${this.tournamentCount} 场锦标赛开打！全员满血 10,000 筹码 · 盲注 100/200`, 'emerald');
    this.startNewHand();
    return { ok: true, tournamentCount: this.tournamentCount };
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
    // REVIVE_COMPLETE: credit chips but NEVER put the seat back into the running hand (no cards!) — wait for next deal
    p.busted = false;
    p.inCurrentHand = false;
    p.waitNextHand = true;
    p.folded = true;
    p.allIn = false;
    p.bet = 0;
    p.currentBet = 0;
    p.totalBet = 0;
    p.cards = [];
    p.lastAction = '已复活 · 下一手自动入局';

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
      // Do NOT cut short an active 6s river showdown hold for other players; fast-start only if waiting or timer absent
      const activeShowdownHold = this.nextHandTimer && this.phase === 'showdown' && (this.nextHandAt || 0) > Date.now() + 600;
      if (!activeShowdownHold) {
        if (this.nextHandTimer) clearTimeout(this.nextHandTimer);
        this.nextHandTimer = setTimeout(() => {
          if (this.handOver && !this.tournamentOver) this.startNewHand();
        }, 450);
      }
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

    const activeSeats = this.players.filter(p => !p.eliminated && !p.sittingOut && p.chips > 0);
    if (activeSeats.length < 2) {
      if (this.format === 'tournament' && this.players.filter(p => !p.eliminated && p.chips > 0).length <= 1) {
        this.finishTournament(this.players.find(p => !p.eliminated && p.chips > 0) || null);
      } else {
        this.handOver = true;
        this.phase = 'waiting';
        this.sendStateToAll();
      }
      return;
    }

    this.handNumber++;
    this.handId = `${this.code}_H${this.handNumber}_${Date.now().toString(36)}`;
    this.handOver = false;
    this.phase = 'preflop';
    this.deck = createShuffledDeck();
    this.community = [];
    this.burnCount = 0;
    this.allinRunout = null;
    this.ritState = null;
    this.foldWinShow = null;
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
    this.handActionLog = [];

    for (const p of this.players) {
      p.cards = [];
      p.bet = 0;
      p.totalBet = 0;
      p.folded = p.eliminated || p.sittingOut || p.chips <= 0;
      p.allIn = false;
      p.acted = false;
      p.handCat = '';
      p.handLine = [];
      p._vpipDone = false;
      p._pfrDone = false;
      p._dealtThisHand = !p.folded;
      p.inCurrentHand = !p.folded;
      p.waitNextHand = false;
      p.busted = !!(p.chips <= 0);
      p._wasOnlineThisHand = p.isAI ? true : !p.disconnected;
      if (!p.folded) {
        p.lastAction = '';
        p.stats.hands = (p.stats.hands || 0) + 1;
        holdemAI.onNewHandDecay(p);
      } else if (p.sittingOut) {
        p.lastAction = '暂离观战';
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
      if (p && !p.eliminated && !p.sittingOut && p.chips > 0) return idx;
    }
    return 0;
  }

  nextActingSeat(fromIdx) {
    const n = this.players.length;
    for (let step = 1; step <= n; step++) {
      const idx = (fromIdx + step + n) % n;
      const p = this.players[idx];
      if (isActionable(p) && !p.sittingOut) return idx;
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
    if (!isActionable(p) || p.sittingOut) {
      this.advanceTurnOrStreet();
      return;
    }

    const scheduledHandId = this.handId;
    const scheduledTurnVer = this.turnVersion;

    if (p.isAI) {
      const toCall = Math.max(0, this.currentBet - p.bet);
      const activeOpps = this.players.filter(o => o.id !== p.id && !o.folded && !o.eliminated && !o.sittingOut);
      const facingAllIn = activeOpps.some(o => o.allIn && o.bet >= this.currentBet && toCall > 0);
      let delay = 1200;
      try {
        delay = holdemAI.computeAiThinkDelayMs({
          phase: this.phase,
          toCall,
          pot: this.pot,
          bb: this.bb,
          chips: p.chips,
          activeOpps: activeOpps.length,
          preflopRaiseCount: this.preflopRaiseCount,
          facingAllIn,
          personaId: p.personaId || p.avatar
        });
      } catch (delayErr) {
        console.error('[HoldemAI Delay Error] seat', p.id, delayErr && delayErr.stack ? delayErr.stack : delayErr);
        delay = 1200;
      }
      this.aiThinkingSeatId = p.id;
      this.sendStateToAll();
      this.aiTimer = setTimeout(() => this.runAITurn(p.id, scheduledHandId, scheduledTurnVer), delay);
      // Hard 7s AI Turn Watchdog: guarantees a table can NEVER permanently stall on an AI seat
      this.aiWatchdogTimer = setTimeout(() => {
        if (this.handOver || this.handId !== scheduledHandId || this.turnVersion !== scheduledTurnVer || this.turnIdx !== p.id) return;
        console.error(`[AI Watchdog] Seat ${p.id} (${p.name}) exceeded ${this.aiWatchdogMs}ms without acting; forcing safe check/fold`);
        const safeToCall = Math.max(0, this.currentBet - p.bet);
        const safeFallback = safeToCall === 0 ? 'check' : 'fold';
        if (isActionable(p)) {
          this.applyAction(p.id, safeFallback, 0);
        } else {
          this.advanceTurnOrStreet();
        }
      }, this.aiWatchdogMs);
      if (this.aiWatchdogTimer.unref) this.aiWatchdogTimer.unref();
    } else if (p.disconnected) {
      // Offline human: 12s quick-return buffer, then auto Check/Fold so friends NEVER stall!
      const delay = this.disconnectTurnGraceMs;
      this.turnDeadline = Date.now() + delay;
      this.sendStateToAll();
      this.aiTimer = setTimeout(() => this.runAITurn(p.id, scheduledHandId, scheduledTurnVer), delay);
    } else {
      this.turnDeadline = Date.now() + 30000;
      this.sendStateToAll();
      this.turnTimer = setTimeout(() => {
        if (!this.handOver && this.handId === scheduledHandId && this.turnVersion === scheduledTurnVer && this.turnIdx === p.id) {
          const toCall = Math.max(0, this.currentBet - p.bet);
          this.applyAction(p.id, toCall === 0 ? 'check' : 'fold', 0);
        }
      }, 30500);
    }
  }

  runAITurn(seatId, expectedHandId = null, expectedTurnVer = null) {
    if (expectedHandId !== null && this.handId !== expectedHandId) return;
    if (expectedTurnVer !== null && this.turnVersion !== expectedTurnVer) return;
    if (this.handOver || this.turnIdx !== seatId) return;
    this.aiThinkingSeatId = -1;
    const p = this.players[seatId];
    if (!p || !isActionable(p)) {
      this.advanceTurnOrStreet();
      return;
    }

    const toCall = Math.max(0, this.currentBet - p.bet);
    if (!p.isAI && p.disconnected) {
      this.applyAction(seatId, toCall === 0 ? 'check' : 'fold', 0);
      return;
    }

    const curHand = this.handId;
    const curVer = this.turnVersion;
    let dec = null;
    try {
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
        ? this.players.filter(o => !o.eliminated && !o.folded && o.id !== seatId && o.acted && o.bet >= this.bb).length
        : 0;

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
        villainAllIn: toCall > 0 && activeOpps.some(o => o.allIn && o.bet >= this.currentBet),
        styleMod,
        personaId: p.personaId || (p.isAI ? p.avatar : null),
        tiltLevel: p.tiltHandsLeft || 0,
        limpersInPot,
        primaryOppId: primaryOpp ? primaryOpp.id : null,
        heroId: p.id,
        rangeTracker: this.rangeTracker,
        multiwayBook: this.multiwayBook,
        activeOppIds: activeOpps.map(o => o.id),
        oppActionLine: primaryOpp ? primaryOpp.handLine : [],
        handActionLog: this.handActionLog,
        flopCheckedThrough: !this.flopBetOccurred,
        roundChips: (v) => roundToStep(v, this.bb)
      });
    } catch (err) {
      // Log clearly and immediately fall back to safe check/fold so an AI exception NEVER deadlocks a live room!
      console.error('[HoldemAI Error] Solver failed for bot seat', seatId, p.name, err && err.stack ? err.stack : err);
      const emergencyAct = toCall === 0 ? 'check' : 'fold';
      this.applyAction(seatId, emergencyAct, 0);
      return;
    }

    let act = (dec && typeof dec.action === 'string') ? dec.action.toLowerCase() : (toCall === 0 ? 'check' : 'fold');
    if (!VALID_ACTIONS.has(act)) {
      console.error('[HoldemAI Error] Invalid bot action returned for seat', seatId, act);
      act = toCall === 0 ? 'check' : 'fold';
    }
    if (act === 'fold' && toCall === 0) act = 'check'; // bots never burn a free check
    if ((act === 'raise' || act === 'allin') && this.streetRaiseCount >= 4 && toCall > 0) {
      act = toCall >= p.chips ? 'allin' : 'call';
    }
    const raiseToVal = Number(dec && dec.raiseTo) || 0;
    this.applyAction(seatId, act, Number.isFinite(raiseToVal) ? raiseToVal : 0);

    // Final invariant guard: if turn did not advance for any reason, force safe fallback so table never hangs!
    if (!this.handOver && this.handId === curHand && this.turnVersion === curVer && this.turnIdx === seatId) {
      console.error('[HoldemAI Guard] Turn failed to advance for seat', seatId, act, '; forcing safe fallback');
      const emergencyAct = toCall === 0 ? 'check' : 'fold';
      if (isActionable(p)) this.applyAction(seatId, emergencyAct, 0);
      else this.advanceTurnOrStreet();
    }
  }

  handleHumanAction(clientId, action, raiseTo) {
    this.touch();
    if (this.handOver || this.turnIdx < 0) return;
    const p = this.players[this.turnIdx];
    if (!p || p.isAI || p.clientId !== clientId) return;
    this.applyAction(p.id, action, Number(raiseTo) || 0);
  }

  // PLAYER_ACTION entry: first line validates the hard invariant; reject + resend authoritative snapshot otherwise
  handlePlayerAction(clientId, action, raiseTo) {
    this.touch();
    const me = this.players.find(pl => !pl.isAI && pl.clientId === clientId);
    const act = String(action || '').toLowerCase();
    if (!me || !isActionable(me) || this.handOver || this.turnIdx !== me.id || !VALID_ACTIONS.has(act)) {
      if (me) this.sendTo(this.clients.get(clientId), this.buildStateFor(clientId, true));
      return { ok: false };
    }
    this.applyAction(me.id, act, Number(raiseTo) || 0);
    return { ok: true };
  }

  applyAction(seatId, rawAct, rawRaiseTo = 0) {
    if (this.handOver || this.turnIdx !== seatId) return;
    const p = this.players[seatId];
    if (!isActionable(p) || !VALID_ACTIONS.has(rawAct)) return;

    this.clearTimers();
    const toCall = Math.max(0, this.currentBet - p.bet);
    const potBefore = Math.max(this.bb, this.pot);
    const seatedAlive = this.players.filter(o => !o.eliminated && (o.chips > 0 || o.totalBet > 0)).length;
    const exactPos = holdemAI.computeExactPosition(this.players, this.dealerIdx, seatId);
    const effStackBB = (p.chips + p.bet) / Math.max(1, this.bb);

    // NOTE: an explicit 'fold' is ALWAYS a real fold (even when toCall === 0); it is never rewritten to 'check'.
    let act = rawAct;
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
    } else if (act === 'raise' || act === 'allin') {
      // raise / allin: NEVER let roundToStep round down a maxTotal shove and leave stray chips!
      const maxTotal = p.bet + p.chips;
      const minLegal = Math.min(maxTotal, this.currentBet + Math.max(this.bb, this.minRaise));
      const isFullJam = act === 'allin' || (Number(rawRaiseTo) >= maxTotal && maxTotal > 0);
      const target = isFullJam
        ? maxTotal
        : Math.min(maxTotal, Math.max(minLegal, roundToStep(rawRaiseTo || minLegal, this.bb)));
      const putRequest = isFullJam ? p.chips : Math.max(0, target - p.bet);
      putAmt = this.postChips(p, putRequest, true);
      p.acted = true;
      if (p.chips <= 0) { p.chips = 0; p.allIn = true; }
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

    // Update rolling exploit stats + Bayesian range tracker (isolated so an analytics error can NEVER block turn advancement)
    try {
      const profNow = holdemAI.getBayesianExploitProfile(p, seatedAlive);
      holdemAI.recordRollingAction(p, {
        phase: this.phase, type: act, toCall, pot: potBefore, betAmount: putAmt, bb: this.bb, isAllIn: p.allIn, pfRaiseCount: this.preflopRaiseCount
      });
      if (this.phase === 'flop' && (act === 'raise' || act === 'allin')) this.flopBetOccurred = true;
      if (act !== 'fold') {
        const isRaisePost = toCall > 0 && (act === 'raise' || act === 'allin');
        this.handActionLog.push({
          phase: this.phase,
          seatId: p.id,
          pos: exactPos.pos,
          action: act,
          raiseCount: this.preflopRaiseCount,
          betBB: Number((p.bet / Math.max(1, this.bb)).toFixed(2)),
          betRatio: Number((putAmt / potBefore).toFixed(2)),
          isRaise: isRaisePost,
          commLen: this.community.length
        });
        if (this.handActionLog.length > 48) this.handActionLog.shift();

        if (this.phase === 'preflop') {
          this.rangeTracker.updatePreflopAction(p.id, {
            pos: exactPos.pos, action: act, raiseCount: this.preflopRaiseCount, betBB: p.bet / Math.max(1, this.bb), effStackBB, profile: profNow
          });
          this.multiwayBook.updatePreflop(p.id, { pos: exactPos.pos, action: act, raiseCount: this.preflopRaiseCount, effStackBB });
        } else {
          this.rangeTracker.updatePostflopAction(p.id, {
            community: this.community, action: act, betRatio: putAmt / potBefore, isRaise: isRaisePost, profile: profNow
          });
          this.multiwayBook.updatePostflop(p.id, { action: act, betRatio: putAmt / potBefore, isRaise: isRaisePost });
        }
      }
    } catch (trackErr) {
      console.error('[HoldemAI Tracker Error] seat', seatId, trackErr && trackErr.stack ? trackErr.stack : trackErr);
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

  canOfferRunItTwice(survivors) {
    if (!Array.isArray(survivors) || survivors.length < 2) return false;
    if (this.community.length >= 5) return false;
    // Always support HU (2 survivors); for 3+ way, require simple uniform contribution (no complex multi-side-pot split)
    if (survivors.length === 2) return true;
    const baseBet = survivors[0].totalBet;
    return survivors.every(p => p.totalBet === baseBet);
  }

  pushRoomChat(seatId, senderName, text, opts = {}) {
    const clean = String(text || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 60);
    if (!clean) return null;
    const entry = {
      id: `${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
      seatId: typeof seatId === 'number' ? seatId : -1,
      name: String(senderName || '玩家').slice(0, 14),
      text: clean,
      isAI: !!opts.isAI,
      kind: opts.kind || 'chat', // 'chat' | 'rit'
      ts: Date.now()
    };
    this.chatHistory.push(entry);
    if (this.chatHistory.length > 60) {
      this.chatHistory.splice(0, this.chatHistory.length - 60);
    }
    this.broadcast({ type: 'chat', msg: entry });
    return entry;
  }

  handleChatMessage(clientId, rawText) {
    this.touch();
    const p = this.players.find(x => !x.isAI && x.clientId === clientId);
    if (!p) return { ok: false, error: '未在房间座位中' };
    const now = Date.now();
    const lastTs = this.chatLastSentAt.get(clientId) || 0;
    if (now - lastTs < 800) {
      return { ok: false, error: '发言太快啦，请稍等片刻' };
    }
    const clean = String(rawText || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 60);
    if (!clean) return { ok: false, error: '消息不能为空' };
    this.chatLastSentAt.set(clientId, now);
    const entry = this.pushRoomChat(p.id, p.name, clean, { isAI: false, kind: 'chat' });
    return { ok: true, msg: entry };
  }

  runOutBoardAndConclude() {
    const survivors = this.players.filter(p => !p.eliminated && !p.folded);
    const hasConnectedHuman = survivors.some(p => !p.isAI && !p.disconnected);
    if (hasConnectedHuman && this.canOfferRunItTwice(survivors)) {
      this.initiateRunItTwiceVote(survivors);
      return;
    }
    this.finalizeRunout('once');
  }

  initiateRunItTwiceVote(survivors, voteTimeoutMs = 7000) {
    this.clearTimers();
    this.phase = 'rit_vote';
    this.turnIdx = -1;
    const eligibleSeatIds = survivors.map(p => p.id);
    const votes = {};
    const reasons = {};
    for (const sid of eligibleSeatIds) {
      votes[sid] = null;
      reasons[sid] = '';
    }
    const deadline = Date.now() + voteTimeoutMs;
    this.ritState = {
      active: true,
      handNumber: this.handNumber,
      eligibleSeatIds,
      votes,
      reasons,
      deadline,
      decidedMode: null
    };
    this.sendStateToAll();

    // Schedule AI contenders to decide using decideRunItTwice (staggered 550-1150ms so players see natural reactions)
    const aiContenders = survivors.filter(p => p.isAI);
    const potBB = this.pot / Math.max(1, this.bb);
    aiContenders.forEach((p, idx) => {
      const delay = 550 + idx * 280 + crypto.randomInt(0, 260);
      const t = setTimeout(() => {
        if (!this.ritState || !this.ritState.active || this.ritState.votes[p.id] !== null) return;
        const heroAgreed = eligibleSeatIds.some(sid => {
          const sp = this.players[sid];
          return sp && !sp.isAI && this.ritState.votes[sid] === 'twice';
        });
        const eq = holdemAI.fastMonteCarloEquity(p.cards, this.community, Math.max(1, survivors.length - 1), 260);
        const startChipsEst = Math.max(1, p.chips + p.totalBet);
        const effStackBB = Math.max(1, startChipsEst / Math.max(1, this.bb));
        const res = holdemAI.decideRunItTwice({
          potBB,
          investedRatio: p.totalBet / startChipsEst,
          effStackBB,
          equity: eq,
          isTournament: this.format === 'tournament',
          personaId: p.personaId || p.avatar,
          heroAlreadyAgreed: heroAgreed,
          activeOpps: Math.max(1, survivors.length - 1)
        });
        this.applyRitVoteBySeat(p.id, res.runTwice ? 'twice' : 'once', res.reason, true);
      }, delay);
      this.ritAiTimers.push(t);
    });

    // Timeout defaults unvoted participants to 'once'
    this.ritTimer = setTimeout(() => {
      if (this.ritState && this.ritState.active) {
        for (const sid of this.ritState.eligibleSeatIds) {
          if (this.ritState.votes[sid] === null) this.ritState.votes[sid] = 'once';
        }
        this.finalizeRunout('once');
      }
    }, voteTimeoutMs);
  }

  handleRitVote(clientId, choice) {
    this.touch();
    if (!this.ritState || !this.ritState.active) return { ok: false, error: '当前无需选择跑马次数' };
    const p = this.players.find(x => !x.isAI && x.clientId === clientId);
    if (!p || !this.ritState.eligibleSeatIds.includes(p.id)) return { ok: false, error: '你未参与本手跑马' };
    const normChoice = choice === 'twice' ? 'twice' : 'once';
    this.applyRitVoteBySeat(p.id, normChoice, normChoice === 'twice' ? '我选跑两次！' : '跑一次定胜负', false);
    return { ok: true };
  }

  applyRitVoteBySeat(seatId, choice, reason = '', isAI = false) {
    if (!this.ritState || !this.ritState.active) return;
    if (!this.ritState.eligibleSeatIds.includes(seatId)) return;
    if (this.ritState.votes[seatId] !== null) return;
    const p = this.players[seatId];
    this.ritState.votes[seatId] = choice;
    this.ritState.reasons[seatId] = reason || '';
    if (p && reason) {
      this.pushRoomChat(p.id, p.name, reason, { isAI, kind: 'rit' });
    }

    // Any 'once' immediately resolves to Run Once; unanimous 'twice' immediately resolves to Run It Twice!
    const allVotes = this.ritState.eligibleSeatIds.map(sid => this.ritState.votes[sid]);
    if (allVotes.includes('once')) {
      this.finalizeRunout('once');
      return;
    }
    if (allVotes.every(v => v === 'twice')) {
      this.finalizeRunout('twice');
      return;
    }
    this.sendStateToAll();
  }

  dealOneBoardFromDeck(prefix) {
    const board = prefix.slice();
    const burned = [];
    let streets = 0;
    if (board.length === 0) {
      if (this.deck.length > 3) { burned.push(this.deck.pop()); this.burnCount = (this.burnCount || 0) + 1; }
      board.push(this.deck.pop(), this.deck.pop(), this.deck.pop());
      streets++;
    }
    if (board.length === 3) {
      if (this.deck.length > 1) { burned.push(this.deck.pop()); this.burnCount = (this.burnCount || 0) + 1; }
      board.push(this.deck.pop());
      streets++;
    }
    if (board.length === 4) {
      if (this.deck.length > 1) { burned.push(this.deck.pop()); this.burnCount = (this.burnCount || 0) + 1; }
      board.push(this.deck.pop());
      streets++;
    }
    return { board, burned, streets };
  }

  finalizeRunout(mode = 'once') {
    if (this.ritTimer) { clearTimeout(this.ritTimer); this.ritTimer = null; }
    if (this.ritAiTimers && this.ritAiTimers.length) {
      for (const t of this.ritAiTimers) clearTimeout(t);
      this.ritAiTimers = [];
    }
    const startLen = this.community.length;
    const startBurnCount = this.burnCount || 0;
    const ritMode = (mode === 'twice' && startLen < 5) ? 'twice' : 'once';
    if (this.ritState) {
      this.ritState.active = false;
      this.ritState.decidedMode = ritMode;
    }

    // ZERO-SPOILER SNAPSHOT: freeze every seat's pre-settlement chips & non-eliminated state BEFORE concludeHand mutates them!
    const preRunoutPlayers = {};
    for (const p of this.players) {
      preRunoutPlayers[p.id] = {
        chips: p.chips,
        eliminated: !!p.eliminated,
        busted: !!p.busted,
        needsRevive: !!p.needsRevive,
        finishRank: p.finishRank,
        lastAction: p.allIn ? `全下 ${p.totalBet}` : (p.lastAction || '')
      };
    }

    const prefix = this.community.slice(0, startLen);
    const run1 = this.dealOneBoardFromDeck(prefix);
    this.community = run1.board.slice();

    if (ritMode === 'twice') {
      const run2 = this.dealOneBoardFromDeck(prefix);
      const cardsPerBoard = Math.max(0, 5 - startLen);
      const board1DeadCards = run1.board.slice(startLen).concat(run1.burned);
      // Dynamic duration covering Board 1 + 1350ms Board 1 highlight + Board 2 + 3200ms final settlement sweep
      const durationMs = 650 + (run1.streets * 560 + cardsPerBoard * 1240) + 1350 + (run2.streets * 560 + cardsPerBoard * 1240) + 3200;
      this.allinRunout = {
        active: true,
        ritMode: 'twice',
        handNumber: this.handNumber,
        startLen,
        startBurnCount,
        cardsToDeal: cardsPerBoard * 2,
        streetsToDeal: run1.streets + run2.streets,
        board1: run1.board.slice(),
        board2: run2.board.slice(),
        board1DeadCards,
        board1Winners: [],
        board2Winners: [],
        board1Awards: {},
        board1Pot: 0,
        board2Pot: 0,
        splitResult: '',
        preRunoutPlayers,
        durationMs,
        ts: Date.now()
      };
      this.phase = 'showdown';
      this.concludeHand({ ritMode: 'twice', board1: run1.board, board2: run2.board });
      return;
    }

    const cardsToDeal = Math.max(0, this.community.length - startLen);
    if (cardsToDeal > 0) {
      // Exact timing budget: 650ms opening + 560ms per street (tap+burn) + 1240ms per card (flip+1000ms pause) + 2800ms winner sweep
      const durationMs = 650 + run1.streets * 560 + cardsToDeal * 1240 + 2800;
      this.allinRunout = {
        active: true,
        ritMode: 'once',
        handNumber: this.handNumber,
        startLen,
        startBurnCount,
        cardsToDeal,
        streetsToDeal: run1.streets,
        board1: run1.board.slice(),
        board2: null,
        board1DeadCards: [],
        preRunoutPlayers,
        durationMs,
        ts: Date.now()
      };
    } else {
      this.allinRunout = null;
    }

    this.phase = 'showdown';
    this.concludeHand();
  }

  distributeSidePotForBoard(survivors, board, layerPots, wonBySeat) {
    const scores = new Map();
    for (const p of survivors) {
      const sc = evaluateBestHandScore(p.cards, board);
      scores.set(p.id, sc);
      p.handCat = handCatNameFromScore(sc);
    }
    const boardWinners = new Set();
    let totalAwarded = 0;
    for (const lp of layerPots) {
      const elig = survivors.filter(p => p.totalBet >= lp.cap);
      if (elig.length > 0 && lp.amount > 0) {
        let best = -1;
        for (const p of elig) { const s = scores.get(p.id); if (s > best) best = s; }
        const winners = elig.filter(p => scores.get(p.id) === best);
        const share = Math.floor(lp.amount / winners.length);
        for (const w of winners) {
          w.chips += share;
          wonBySeat.set(w.id, (wonBySeat.get(w.id) || 0) + share);
          boardWinners.add(w.id);
        }
        const rem = lp.amount - share * winners.length;
        if (rem > 0) {
          winners[0].chips += rem;
          wonBySeat.set(winners[0].id, (wonBySeat.get(winners[0].id) || 0) + rem);
          boardWinners.add(winners[0].id);
        }
        totalAwarded += lp.amount;
      }
    }
    return { winners: [...boardWinners], totalAwarded };
  }

  // Build side-pot layers with strict chip conservation:
  // - If a layer has no eligible survivor (e.g. BB free-folded above short all-in caps):
  //   * Single contributor => Uncalled Bet, refund directly back to that sole contributor.
  //   * Multiple folded contributors => Dead money, fold into the highest valid eligible layer.
  buildConservedSidePots(survivors) {
    const layers = [...new Set(this.players.filter(p => p.totalBet > 0).map(p => p.totalBet))].sort((a, b) => a - b);
    let prev = 0;
    const validLayers = [];
    let totalRefunded = 0;
    let accounted = 0;

    for (const cap of layers) {
      let layerPot = 0;
      const contributors = [];
      for (const p of this.players) {
        const contrib = Math.max(0, Math.min(p.totalBet, cap) - prev);
        if (contrib > 0) {
          layerPot += contrib;
          contributors.push(p);
        }
      }
      prev = cap;
      if (layerPot <= 0) continue;
      accounted += layerPot;

      const elig = survivors.filter(p => p.totalBet >= cap);
      if (elig.length > 0) {
        validLayers.push({ cap, amount: layerPot });
      } else if (contributors.length === 1) {
        // Sole uncalled excess bet -> return directly to the sole contributor
        contributors[0].chips += layerPot;
        totalRefunded += layerPot;
      } else if (validLayers.length > 0) {
        // Dead money from multiple folded players -> attach to highest live side pot
        validLayers[validLayers.length - 1].amount += layerPot;
      } else if (survivors.length > 0) {
        const maxSurvCap = Math.max(...survivors.map(p => p.totalBet));
        validLayers.push({ cap: maxSurvCap, amount: layerPot });
      }
    }

    // Guard if pot > accounted (e.g. dead blinds/antes in synthetic setups)
    if (this.pot > accounted) {
      const extra = this.pot - accounted;
      if (validLayers.length > 0) validLayers[0].amount += extra;
      else if (survivors.length > 0) validLayers.push({ cap: Math.min(...survivors.map(p => p.totalBet)), amount: extra });
    }

    return { validLayers, totalRefunded };
  }

  concludeHand(ritOpts = null) {
    this.clearTimers();
    this.handOver = true;
    this.turnIdx = -1;
    this.foldWinShow = null;
    const rawSurvivors = this.players.filter(p => !p.eliminated && !p.folded);
    const dealtSurvivors = rawSurvivors.filter(p => Array.isArray(p.cards) && p.cards.length === 2);
    const survivors = dealtSurvivors.length > 0 ? dealtSurvivors : rawSurvivors;
    this.winnerIds = [];
    this.lastPotWon = this.pot;

    const wonBySeat = new Map();
    let totalRefunded = 0;
    if (survivors.length === 1) {
      survivors[0].chips += this.pot;
      survivors[0].lastAction = `赢池 +${this.pot.toLocaleString()}`;
      this.winnerIds = [survivors[0].id];
      wonBySeat.set(survivors[0].id, this.pot);
    } else if (ritOpts && ritOpts.ritMode === 'twice' && Array.isArray(ritOpts.board1) && Array.isArray(ritOpts.board2)) {
      this.phase = 'showdown';
      const built = this.buildConservedSidePots(survivors);
      totalRefunded = built.totalRefunded;
      const b1Layers = [];
      const b2Layers = [];
      for (const lp of built.validLayers) {
        const p1 = Math.ceil(lp.amount / 2); // Odd chip strictly to Board 1 winner!
        const p2 = lp.amount - p1;
        b1Layers.push({ cap: lp.cap, amount: p1 });
        b2Layers.push({ cap: lp.cap, amount: p2 });
      }

      const b1WonMap = new Map();
      const r1 = this.distributeSidePotForBoard(survivors, ritOpts.board1, b1Layers, b1WonMap);
      for (const [id, amt] of b1WonMap.entries()) {
        wonBySeat.set(id, (wonBySeat.get(id) || 0) + amt);
      }
      const r2 = this.distributeSidePotForBoard(survivors, ritOpts.board2, b2Layers, wonBySeat);

      const sameSingleWinner = r1.winners.length === 1 && r2.winners.length === 1 && r1.winners[0] === r2.winners[0];
      const splitResult = sameSingleWinner ? '双杀全收' : '平分底池（各赢一道）';
      if (this.allinRunout) {
        this.allinRunout.board1Winners = r1.winners;
        this.allinRunout.board2Winners = r2.winners;
        this.allinRunout.board1Awards = Object.fromEntries(b1WonMap.entries());
        this.allinRunout.board1Pot = r1.totalAwarded;
        this.allinRunout.board2Pot = r2.totalAwarded;
        this.allinRunout.splitResult = splitResult;
      }
      for (const [id, amt] of wonBySeat.entries()) {
        if (amt > 0) {
          this.winnerIds.push(id);
          const pl = this.players[id];
          if (pl) pl.lastAction = sameSingleWinner ? `双杀全收 +${amt.toLocaleString()}` : `跑两次赢 +${amt.toLocaleString()}`;
        }
      }
    } else {
      this.phase = 'showdown';
      const built = this.buildConservedSidePots(survivors);
      totalRefunded = built.totalRefunded;
      this.distributeSidePotForBoard(survivors, this.community, built.validLayers, wonBySeat);
      for (const [id, amt] of wonBySeat.entries()) {
        if (amt > 0) {
          this.winnerIds.push(id);
          const pl = this.players[id];
          if (pl) pl.lastAction = `${pl.handCat} 赢 +${amt.toLocaleString()}`;
        }
      }
    }

    // Strict total-pot conservation invariant: distributed + refunded MUST equal this.pot
    let totalDistributed = totalRefunded;
    for (const amt of wonBySeat.values()) totalDistributed += amt;
    if (this.pot > totalDistributed && survivors.length > 0) {
      const leak = this.pot - totalDistributed;
      const fallbackWinner = (this.winnerIds.length > 0 && this.players[this.winnerIds[0]]) ? this.players[this.winnerIds[0]] : survivors[0];
      fallbackWinner.chips += leak;
      wonBySeat.set(fallbackWinner.id, (wonBySeat.get(fallbackWinner.id) || 0) + leak);
      if (!this.winnerIds.includes(fallbackWinner.id)) this.winnerIds.push(fallbackWinner.id);
    }

    // Isolated per-AI-seat mild tilt lifecycle (e.g. Rooney): auto-cooldown each hand, trigger 1-2 hands after big loss / failed catch / forced fold
    for (const p of this.players) {
      if (!p.isAI) continue;
      if (p.tiltHandsLeft > 0) p.tiltHandsLeft = Math.max(0, p.tiltHandsLeft - 1);
      const pCfg = holdemAI.getPersonaConfig(p.personaId || p.avatar);
      if (pCfg && pCfg.tiltProne) {
        const wonAmt = wonBySeat.get(p.id) || 0;
        const invested = p.totalBet || 0;
        const netLoss = invested - wonAmt;
        const bigPotLoss = netLoss >= this.bb * 15;
        const pushedOffPot = p.folded && invested >= this.bb * 12 && this.community.length >= 3;
        const failedCatch = !p.folded && wonAmt === 0 && invested >= this.bb * 10 && this.phase === 'showdown';
        if (bigPotLoss || pushedOffPot || failedCatch) {
          p.tiltHandsLeft = bigPotLoss ? 2 : 1;
        }
      }
    }

    this.lastActionEvent = { kind: 'potWin', winnerIds: this.winnerIds, amount: this.pot, ts: Date.now() };
    this.pot = 0;
    for (const p of this.players) p.bet = 0;

    // Auto Sit-Out tracking: if a human stayed disconnected for 2 consecutive dealt hands, switch them to Sit-Out
    for (const p of this.players) {
      if (!p.isAI && p._dealtThisHand) {
        if (p.disconnected && !p._wasOnlineThisHand) {
          p.consecutiveOfflineHands = (p.consecutiveOfflineHands || 0) + 1;
          if (p.consecutiveOfflineHands >= 2 && !p.sittingOut) {
            p.sittingOut = true;
            p.lastAction = '暂离观战';
            this.broadcastToast(`☕ ${p.name} 连续离线 2 手，已转为暂离观战`, 'info');
          }
        } else if (!p.disconnected) {
          p.consecutiveOfflineHands = 0;
        }
      }
    }

    // Post-hand bust handling — strictly separated for Cash vs Tournament MTT!
    // NOTE: In Cash mode, busted AIs stay at chips === 0 during showdown/runout (so short-stack losers visibly bust to 0)
    // and are cleanly auto-rebought at the start of startNewHand().
    const bustedHumansForRevive = [];
    if (this.format === 'cash') {
      for (const p of this.players) {
        if (p.isAI && p.chips <= 0) {
          p.chips = 0;
          p.busted = true;
          p.needsRevive = false;
          p.lastAction = '筹码归零';
        } else if (!p.isAI && p.chips <= 0) {
          p.chips = 0;
          p.eliminated = true;
          p.needsRevive = true;
          p.lastAction = '筹码归零 · 待复活';
          p.busted = true;
          bustedHumansForRevive.push(p);
        }
      }
    } else {
      // Tournament MTT: standard elimination (NO dice revive!)
      const newlyOut = this.players.filter(p => !p.eliminated && p.chips <= 0);
      const aliveRemaining = this.players.filter(p => !p.eliminated && p.chips > 0).length;
      newlyOut.forEach((p, i) => {
        p.chips = 0;
        p.eliminated = true;
        p.busted = true;
        p.needsRevive = false;
        p.finishRank = aliveRemaining + newlyOut.length - i;
        p.lastAction = `第 ${p.finishRank} 名出局`;
        this.eliminationOrder.push(p);
      });
      const survivorsLeft = this.players.filter(p => !p.eliminated && p.chips > 0);
      if (survivorsLeft.length <= 1) {
        const wentToShowdownFin = survivors.length > 1;
        const runoutMsFin = (this.allinRunout && this.allinRunout.active) ? this.allinRunout.durationMs : 0;
        const finishDelay = wentToShowdownFin ? (runoutMsFin + SHOWDOWN_HOLD_MS) : 1200;
        this.nextHandAt = Date.now() + finishDelay;
        this.sendStateToAll();
        this.nextHandTimer = setTimeout(() => this.finishTournament(survivorsLeft[0] || null), finishDelay);
        return;
      }
    }

    // Optional Winner Show Cards when winning by everyone else folding (non-showdown win!)
    const wentToShowdown = survivors.length > 1;
    let foldWinDelay = FOLD_WIN_HOLD_MS;
    if (!wentToShowdown && survivors.length === 1) {
      const fw = survivors[0];
      const hasTwoCards = Array.isArray(fw.cards) && fw.cards.length === 2;
      if (!fw.isAI && !fw.disconnected && hasTwoCards) {
        this.foldWinShow = {
          active: true,
          winnerId: fw.id,
          winnerClientId: fw.clientId,
          mode: null,
          revealedIndices: [],
          expiresAt: Date.now() + FOLD_WIN_SHOW_DECIDE_MS
        };
        foldWinDelay = FOLD_WIN_SHOW_DECIDE_MS + 200;
      } else if (fw.isAI && hasTwoCards) {
        const showChance = AI_FLASHY_SHOW_PERSONAS.has(fw.personaId || fw.avatar) ? 0.25 : 0.16;
        if (Math.random() < showChance) {
          const rPick = Math.random();
          const mode = rPick < 0.42 ? 'both' : (rPick < 0.71 ? 'left' : 'right');
          const revealedIndices = mode === 'both' ? [0, 1] : (mode === 'left' ? [0] : [1]);
          this.foldWinShow = {
            active: false,
            winnerId: fw.id,
            winnerClientId: null,
            mode,
            revealedIndices,
            expiresAt: 0
          };
          fw.lastAction = mode === 'both' ? '亮出底牌' : '亮出 1 张';
          foldWinDelay = FOLD_WIN_SHOW_DISPLAY_MS;
        }
      }
    }

    // Showdown / all-in runout (incl. RIT): hold the result 6s so everyone can read the cards.
    const runoutMs = (this.allinRunout && this.allinRunout.active) ? this.allinRunout.durationMs : 0;
    const nextDelay = wentToShowdown ? (runoutMs + SHOWDOWN_HOLD_MS) : foldWinDelay;
    const playableHumans = this.players.filter(p => !p.isAI && !p.eliminated && !p.sittingOut && p.chips > 0);
    const activeReadySeats = this.players.filter(p => !p.eliminated && !p.sittingOut && (p.chips > 0 || (this.format === 'cash' && p.isAI)));
    const willAutoNext = (this.format === 'tournament' || playableHumans.length > 0) && activeReadySeats.length >= 2;
    this.nextHandAt = (willAutoNext || wentToShowdown) ? (Date.now() + nextDelay) : 0;

    // Broadcast AFTER nextHandAt & foldWinShow are computed so clients immediately display them
    this.sendStateToAll();

    // Explicitly push reviveRequired event to busted cash players (defer during runout AND river showdown hold)
    for (const p of bustedHumansForRevive) {
      this.sendTo(this.clients.get(p.clientId), {
        type: 'reviveRequired',
        reason: 'chips_zero',
        roomCode: this.code,
        deferForRunout: !!(this.allinRunout && this.allinRunout.active),
        deferShowdownMs: wentToShowdown ? SHOWDOWN_HOLD_MS : 0
      });
    }

    // Schedule next hand automatically only if playable seats exist
    // Dynamically extend wait time when All-in Runout is playing so clients never get cut off mid-river!
    if (willAutoNext) {
      this.nextHandTimer = setTimeout(() => {
        if (this.handOver && !this.tournamentOver) this.startNewHand();
      }, nextDelay);
    }
  }

  // Fold-winner optional Show Cards handler (STRICT sender validation + anti-cheat partial broadcast!)
  handleWinnerShowCards(clientId, rawMode) {
    this.touch();
    if (!this.handOver || this.tournamentOver) {
      return { ok: false, error: '当前不在结算亮牌阶段' };
    }
    const fws = this.foldWinShow;
    if (!fws || !fws.active || fws.mode) {
      return { ok: false, error: '当前不可选择亮牌' };
    }
    const me = this.players.find(pl => !pl.isAI && pl.clientId === clientId);
    if (!me || me.id !== fws.winnerId || fws.winnerClientId !== clientId) {
      return { ok: false, error: '仅本手赢家可选择亮牌' };
    }
    const mode = String(rawMode || '').toLowerCase();
    if (!['both', 'left', 'right', 'muck'].includes(mode)) {
      return { ok: false, error: '无效的亮牌模式' };
    }

    if (this.nextHandTimer) { clearTimeout(this.nextHandTimer); this.nextHandTimer = null; }
    fws.active = false;
    fws.mode = mode;
    fws.expiresAt = 0;

    const playableHumans = this.players.filter(p => !p.isAI && !p.eliminated && !p.sittingOut && p.chips > 0);
    const activeReadySeats = this.players.filter(p => !p.eliminated && !p.sittingOut && (p.chips > 0 || (this.format === 'cash' && p.isAI)));
    const willAutoNext = (this.format === 'tournament' || playableHumans.length > 0) && activeReadySeats.length >= 2;

    if (mode === 'muck') {
      fws.revealedIndices = [];
      const delay = 550;
      this.nextHandAt = willAutoNext ? (Date.now() + delay) : 0;
      this.sendStateToAll();
      if (willAutoNext) {
        this.nextHandTimer = setTimeout(() => {
          if (this.handOver && !this.tournamentOver) this.startNewHand();
        }, delay);
      }
      return { ok: true, mode, revealedIndices: [] };
    }

    fws.revealedIndices = mode === 'both' ? [0, 1] : (mode === 'left' ? [0] : [1]);
    me.lastAction = mode === 'both' ? '亮出底牌' : '亮出 1 张';
    const delay = FOLD_WIN_SHOW_DISPLAY_MS;
    this.nextHandAt = willAutoNext ? (Date.now() + delay) : 0;
    this.sendStateToAll();
    if (willAutoNext) {
      this.nextHandTimer = setTimeout(() => {
        if (this.handOver && !this.tournamentOver) this.startNewHand();
      }, delay);
    }
    return { ok: true, mode, revealedIndices: fws.revealedIndices.slice() };
  }

  finishTournament(champion) {
    this.clearTimers(false, true);
    this.tournamentOver = true;
    this.roomStatus = 'TOURNAMENT_FINISHED';
    this.handOver = true;
    this.nextHandAt = 0;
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
    // Keep room & all sockets alive; ensure a live human holds host privileges so they can start the next tournament
    this.ensureActiveHost(true);
    this.sendStateToAll();
    this.broadcast({
      type: 'tournamentFinished',
      roomCode: this.code,
      roomStatus: this.roomStatus,
      tournamentCount: this.tournamentCount || 1,
      champion: champion ? { id: champion.id, name: champion.name, chips: champion.chips } : null,
      standings: this.standings,
      handNumber: this.handNumber,
      level: MTT_LEVELS[this.blindLevelIdx]
    });
  }

  buildStateFor(clientId, isRejoinSnapshot = false) {
    const me = this.players.find(p => !p.isAI && p.clientId === clientId) || null;
    // Include showdown contenders who just busted on THIS hand (they still hold 2 cards and !folded)
    const showdownContenders = this.players.filter(p => !p.folded && Array.isArray(p.cards) && p.cards.length === 2);
    const isShowdown = (this.phase === 'showdown' || this.phase === 'rit_vote') && showdownContenders.length > 1;
    const lv = this.format === 'tournament' ? MTT_LEVELS[this.blindLevelIdx] : null;
    const aliveCount = this.players.filter(p => !p.eliminated && (p.chips > 0 || p.totalBet > 0)).length;

    return {
      type: 'state',
      roomCode: this.code,
      roomStatus: this.roomStatus,
      tournamentCount: this.tournamentCount || 0,
      stateVersion: this.stateVersion,
      handId: this.handId,
      isRejoinSnapshot: !!isRejoinSnapshot,
      format: this.format,
      started: this.started,
      tournamentOver: this.tournamentOver,
      handOver: this.handOver,
      handNumber: this.handNumber,
      phase: this.phase,
      burnCount: this.burnCount || 0,
      allinRunout: this.allinRunout || null,
      ritState: this.ritState || null,
      foldWinShow: this.foldWinShow ? {
        active: !!this.foldWinShow.active,
        winnerId: this.foldWinShow.winnerId,
        mode: this.foldWinShow.mode || null,
        revealedIndices: Array.isArray(this.foldWinShow.revealedIndices) ? this.foldWinShow.revealedIndices.slice() : [],
        expiresAt: this.foldWinShow.expiresAt || 0,
        canChoose: !!(this.foldWinShow.active && me && me.id === this.foldWinShow.winnerId)
      } : null,
      chatHistory: isRejoinSnapshot ? this.chatHistory.slice(-40) : undefined,
      sb: this.sb,
      bb: this.bb,
      ante: this.ante,
      blindLevel: lv ? lv.level : 0,
      handsToNextBlind: lv ? (MTT_HANDS_PER_LEVEL - (this.handNumber % MTT_HANDS_PER_LEVEL)) : 0,
      nextBlindAt: lv ? (this.nextBlindAt || 0) : 0,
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
      nextHandAt: this.handOver ? (this.nextHandAt || 0) : 0,
      showdownHoldMs: SHOWDOWN_HOLD_MS,
      aiThinkingSeatId: this.aiThinkingSeatId,
      preflopRaiseCount: this.preflopRaiseCount,
      preflopAggressorIdx: this.preflopAggressorIdx,
      flopCheckedThrough: !this.flopBetOccurred,
      handActionLog: this.handActionLog,
      community: this.community,
      winnerIds: this.winnerIds,
      lastPotWon: this.lastPotWon,
      lastActionEvent: this.lastActionEvent,
      standings: this.standings,
      hostId: this.hostId,
      isHost: this.isHostPlayer(me),
      mySeatId: me ? me.id : -1,
      myNeedsRevive: !!(me && this.format === 'cash' && me.needsRevive && me.chips <= 0),
      mySittingOut: !!(me && me.sittingOut),
      players: this.players.map(p => {
        const isSelf = !!(me && p.id === me.id);
        const revealAll = isSelf || (isShowdown && !p.folded && Array.isArray(p.cards) && p.cards.length === 2);
        const fws = (this.foldWinShow && this.foldWinShow.winnerId === p.id && Array.isArray(this.foldWinShow.revealedIndices) && this.foldWinShow.revealedIndices.length > 0)
          ? this.foldWinShow
          : null;
        let outCards = [];
        if (revealAll) {
          outCards = p.cards;
        } else if (fws && Array.isArray(p.cards) && p.cards.length === 2) {
          // Anti-cheat: send ONLY explicitly revealed card index(es); unrevealed card MUST remain { hidden: true }!
          outCards = [
            fws.revealedIndices.includes(0) ? p.cards[0] : { hidden: true },
            fws.revealedIndices.includes(1) ? p.cards[1] : { hidden: true }
          ];
        } else if (p.cards.length) {
          outCards = [{ hidden: true }, { hidden: true }];
        }
        return {
          id: p.id,
          name: p.name,
          avatar: p.avatar,
          personaId: p.personaId || (p.isAI ? p.avatar : null),
          isAI: p.isAI,
          aiDifficulty: p.aiDifficulty,
          disconnected: p.disconnected,
          sittingOut: !!p.sittingOut,
          chips: p.chips,
          bet: p.bet,
          totalBet: p.totalBet,
          folded: p.folded,
          allIn: p.allIn,
          eliminated: p.eliminated,
          needsRevive: p.needsRevive,
          waitNextHand: !!p.waitNextHand,
          inCurrentHand: !!p.inCurrentHand,
          finishRank: p.finishRank,
          lastAction: p.lastAction,
          handCat: revealAll ? p.handCat : '',
          shownCount: fws ? fws.revealedIndices.length : 0,
          cards: outCards
        };
      })
    };
  }

  sendStateToAll(rejoinTargetClientId = null) {
    this.stateVersion++;
    for (const [cid, ws] of this.clients.entries()) {
      if (!ws || ws.readyState !== WebSocket.OPEN) continue;
      if (typeof ws.bufferedAmount === 'number' && ws.bufferedAmount > MAX_WS_BUFFERED_BYTES) continue;
      try {
        const snap = this.buildStateFor(cid, rejoinTargetClientId !== null && cid === rejoinTargetClientId);
        ws.send(JSON.stringify(snap));
      } catch (_) {}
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
    const isCodeOrHtml = ext === '.html' || ext === '.js' || ext === '.css';
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': isCodeOrHtml ? 'no-cache, must-revalidate' : 'public, max-age=300'
    });
    res.end(content);
  });
}

function createAppServer() {
  const soloReplayRangeTracker = new holdemAI.HandRangeTracker();
  const soloReplayMultiwayBook = new holdemAI.MultiwayRangeBook();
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
          if ((!r.started || r.roomStatus === 'TOURNAMENT_FINISHED') && r.players.length < r.maxSeats) {
            list.push({
              code: r.code,
              format: r.format,
              roomStatus: r.roomStatus,
              players: r.players.length,
              maxSeats: r.maxSeats,
              sb: r.sb,
              bb: r.bb
            });
          }
        }
        return sendJson(res, 200, { ok: true, rooms: list });
      }

      // Local PNG hot-swap discovery for public/avatars/<id>.png (zero 404 console spam when not yet added!)
      if (pathname === '/api/avatar-pngs' && req.method === 'GET') {
        let ids = [];
        try {
          if (fs.existsSync(AVATARS_DIR)) {
            ids = fs.readdirSync(AVATARS_DIR)
              .filter(f => /\.png$/i.test(f))
              .map(f => f.replace(/\.png$/i, ''))
              .filter(id => roster.isValidAvatarId(id));
          }
        } catch (_) {}
        return sendJson(res, 200, { ok: true, ids });
      }

      // Solo mode real V2.5+ AI Decision API (with lightweight handActionLog range replay for Online parity)
      if (pathname === '/api/ai-decision' && req.method === 'POST') {
        const d = await readJsonBody(req);
        const bb = Math.max(1, Number(d.bb) || 200);
        const tableSize = Math.max(2, Number(d.tableSize) || 6);
        const phase = d.phase || 'preflop';
        const community = Array.isArray(d.community) ? d.community : [];
        const effStackBB = Number(d.effStackBB) || 100;
        const exProf = d.primaryOppStats
          ? holdemAI.getBayesianExploitProfile({ stats: d.primaryOppStats }, tableSize)
          : (d.exProf || null);

        const heroId = (d.heroId !== undefined && d.heroId !== null) ? d.heroId : null;
        const primaryOppId = (d.primaryOppId !== undefined && d.primaryOppId !== null) ? d.primaryOppId : null;
        const activeOppIds = Array.isArray(d.activeOppIds) ? d.activeOppIds : [];
        const actionLog = Array.isArray(d.handActionLog) ? d.handActionLog : null;

        let rt = null;
        let mwBook = null;
        if (phase !== 'preflop' && actionLog && actionLog.length > 0 && heroId !== null && primaryOppId !== null) {
          soloReplayRangeTracker.reset();
          soloReplayMultiwayBook.reset();
          soloReplayRangeTracker.ensurePlayer(heroId, d.pos || 'BTN');
          soloReplayMultiwayBook.ensureSeat(heroId);
          soloReplayRangeTracker.ensurePlayer(primaryOppId, 'BB');
          soloReplayMultiwayBook.ensureSeat(primaryOppId);
          for (let i = 0; i < activeOppIds.length; i++) {
            soloReplayRangeTracker.ensurePlayer(activeOppIds[i], 'BB');
            soloReplayMultiwayBook.ensureSeat(activeOppIds[i]);
          }
          const maxEv = Math.min(actionLog.length, 48);
          for (let i = 0; i < maxEv; i++) {
            const ev = actionLog[i];
            if (!ev || ev.seatId === undefined || ev.seatId === null || !ev.action || ev.action === 'fold') continue;
            soloReplayRangeTracker.ensurePlayer(ev.seatId, ev.pos || 'BTN');
            soloReplayMultiwayBook.ensureSeat(ev.seatId);
            const evProf = ev.seatId === primaryOppId ? exProf : null;
            if (ev.phase === 'preflop') {
              const rc = Number(ev.raiseCount) || 0;
              const bBB = Number(ev.betBB) || 2.5;
              soloReplayRangeTracker.updatePreflopAction(ev.seatId, {
                pos: ev.pos || 'BTN', action: ev.action, raiseCount: rc, betBB: bBB, effStackBB, profile: evProf
              });
              soloReplayMultiwayBook.updatePreflop(ev.seatId, {
                pos: ev.pos || 'BTN', action: ev.action, raiseCount: rc, effStackBB
              });
            } else if (community.length >= 3) {
              const commLen = Math.min(community.length, Math.max(3, Number(ev.commLen) || 3));
              const subComm = commLen === community.length ? community : community.slice(0, commLen);
              const br = Number(ev.betRatio) || 0.5;
              const isR = !!ev.isRaise;
              soloReplayRangeTracker.updatePostflopAction(ev.seatId, {
                community: subComm, action: ev.action, betRatio: br, isRaise: isR, profile: evProf
              });
              soloReplayMultiwayBook.updatePostflop(ev.seatId, { action: ev.action, betRatio: br, isRaise: isR });
            }
          }
          rt = soloReplayRangeTracker;
          mwBook = soloReplayMultiwayBook;
        }

        const dec = holdemAI.decideHoldemV2({
          phase,
          community,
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
          effStackBB,
          isTournament: !!d.isTournament,
          exProf,
          styleMod: d.styleMod || null,
          personaId: d.personaId || null,
          tiltLevel: Number(d.tiltLevel) || 0,
          limpersInPot: Number(d.limpersInPot) || 0,
          villainAllIn: !!d.facingAllIn,
          heroId,
          primaryOppId,
          rangeTracker: rt,
          multiwayBook: mwBook,
          activeOppIds,
          oppActionLine: Array.isArray(d.oppActionLine) ? d.oppActionLine : [],
          handActionLog: actionLog,
          flopCheckedThrough: !!d.flopCheckedThrough,
          roundChips: (v) => roundToStep(v, bb)
        });
        const suggestedThinkMs = holdemAI.computeAiThinkDelayMs({
          phase,
          toCall: Math.max(0, Number(d.toCall) || 0),
          pot: Math.max(bb, Number(d.pot) || bb),
          bb,
          chips: Math.max(0, Number(d.chips) || 0),
          activeOpps: Math.max(1, Number(d.activeOpps) || 1),
          preflopRaiseCount: Number(d.preflopRaiseCount) || 0,
          facingAllIn: !!d.facingAllIn,
          personaId: d.personaId || null
        });
        return sendJson(res, 200, { ok: true, decision: dec, suggestedThinkMs });
      }

      // Solo AI Run-It-Twice Smart Decision API (< 0.5 ms)
      if (pathname === '/api/rit-decision' && req.method === 'POST') {
        const d = await readJsonBody(req);
        const resObj = holdemAI.decideRunItTwice({
          potBB: Number(d.potBB) || 40,
          investedRatio: Number(d.investedRatio) || 0.5,
          effStackBB: Number(d.effStackBB) || 100,
          equity: Number(d.equity) || 0.5,
          isTournament: !!d.isTournament,
          personaId: d.personaId || null,
          heroAlreadyAgreed: !!d.heroAlreadyAgreed,
          activeOpps: Number(d.activeOpps) || 1
        });
        return sendJson(res, 200, { ok: true, decision: resObj });
      }

      // AI 复盘/教练 5-Dim GTO + Multi-Street Story Evaluation API
      if (pathname === '/api/gto-eval' && req.method === 'POST') {
        const d = await readJsonBody(req);
        const bb = Math.max(1, Number(d.bb) || 200);
        const tableSize = Math.max(2, Number(d.tableSize) || 6);
        const phase = d.phase || 'flop';
        const community = Array.isArray(d.community) ? d.community : [];
        const effStackBB = Number(d.effStackBB) || 100;
        const exProf = d.primaryOppStats
          ? holdemAI.getBayesianExploitProfile({ stats: d.primaryOppStats }, tableSize)
          : (d.exProf || null);

        const heroId = (d.heroId !== undefined && d.heroId !== null) ? d.heroId : null;
        const primaryOppId = (d.primaryOppId !== undefined && d.primaryOppId !== null) ? d.primaryOppId : null;
        const activeOppIds = Array.isArray(d.activeOppIds) ? d.activeOppIds : [];
        const actionLog = Array.isArray(d.handActionLog) ? d.handActionLog : null;

        let rt = null;
        let mwBook = null;
        if (phase !== 'preflop' && actionLog && actionLog.length > 0 && heroId !== null && primaryOppId !== null) {
          soloReplayRangeTracker.reset();
          soloReplayMultiwayBook.reset();
          soloReplayRangeTracker.ensurePlayer(heroId, d.pos || 'BTN');
          soloReplayMultiwayBook.ensureSeat(heroId);
          soloReplayRangeTracker.ensurePlayer(primaryOppId, d.villainPos || 'BB');
          soloReplayMultiwayBook.ensureSeat(primaryOppId);
          for (let i = 0; i < activeOppIds.length; i++) {
            soloReplayRangeTracker.ensurePlayer(activeOppIds[i], 'BB');
            soloReplayMultiwayBook.ensureSeat(activeOppIds[i]);
          }
          const maxEv = Math.min(actionLog.length, 48);
          for (let i = 0; i < maxEv; i++) {
            const ev = actionLog[i];
            if (!ev || ev.seatId === undefined || ev.seatId === null || !ev.action || ev.action === 'fold') continue;
            soloReplayRangeTracker.ensurePlayer(ev.seatId, ev.pos || 'BTN');
            soloReplayMultiwayBook.ensureSeat(ev.seatId);
            const evProf = ev.seatId === primaryOppId ? exProf : null;
            if (ev.phase === 'preflop') {
              const rc = Number(ev.raiseCount) || 0;
              const bBB = Number(ev.betBB) || 2.5;
              soloReplayRangeTracker.updatePreflopAction(ev.seatId, {
                pos: ev.pos || 'BTN', action: ev.action, raiseCount: rc, betBB: bBB, effStackBB, profile: evProf
              });
              soloReplayMultiwayBook.updatePreflop(ev.seatId, {
                pos: ev.pos || 'BTN', action: ev.action, raiseCount: rc, effStackBB
              });
            } else if (community.length >= 3) {
              const commLen = Math.min(community.length, Math.max(3, Number(ev.commLen) || 3));
              const subComm = commLen === community.length ? community : community.slice(0, commLen);
              const br = Number(ev.betRatio) || 0.5;
              const isR = !!ev.isRaise;
              soloReplayRangeTracker.updatePostflopAction(ev.seatId, {
                community: subComm, action: ev.action, betRatio: br, isRaise: isR, profile: evProf
              });
              soloReplayMultiwayBook.updatePostflop(ev.seatId, { action: ev.action, betRatio: br, isRaise: isR });
            }
          }
          rt = soloReplayRangeTracker;
          mwBook = soloReplayMultiwayBook;
        }

        const evalRes = holdemAI.evaluateSpotForReviewV2({
          phase,
          community,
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
          preflopRaiseCount: d.preflopRaiseCount !== undefined ? Number(d.preflopRaiseCount) : undefined,
          limpersInPot: Number(d.limpersInPot) || 0,
          effStackBB,
          isTournament: !!d.isTournament,
          villainAllIn: !!(d.facingAllIn || d.villainAllIn),
          villainPos: d.villainPos || '',
          villainPersonaId: d.villainPersonaId || null,
          exProf,
          heroId,
          primaryOppId,
          rangeTracker: rt,
          multiwayBook: mwBook,
          activeOppIds,
          oppActionLine: Array.isArray(d.oppActionLine) ? d.oppActionLine : [],
          handActionLog: actionLog,
          flopCheckedThrough: !!d.flopCheckedThrough,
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
    ws.connId = ++globalConnSeq;
    ws._superseded = false;
    ws.clientId = null;
    ws.roomCode = null;

    const safeSend = (obj) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (typeof ws.bufferedAmount === 'number' && ws.bufferedAmount > MAX_WS_BUFFERED_BYTES) return;
      try { ws.send(JSON.stringify(obj)); } catch (_) {}
    };

    const handleSocketDrop = () => {
      if (ws._superseded) return;
      if (ws.roomCode && ws.clientId) {
        const room = rooms.get(ws.roomCode);
        if (room) room.handleDisconnect(ws.clientId, false, ws.connId);
      }
    };

    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('error', () => {
      handleSocketDrop();
    });

    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(String(raw || '{}')); } catch (_) { return; }
      if (!msg || typeof msg.type !== 'string') return;

      if (msg.type === 'ping') {
        safeSend({ type: 'pong', ts: Date.now() });
        return;
      }

      const clientId = String(msg.clientId || ws.clientId || crypto.randomBytes(6).toString('hex'));
      ws.clientId = clientId;

      if (msg.type === 'createRoom') {
        const code = generateRoomCode(rooms);
        const room = new HoldemRoom(code, {
          format: msg.format === 'tournament' ? 'tournament' : 'cash',
          maxSeats: Number(msg.maxSeats) || 9,
          aiDifficulty: msg.aiDifficulty || 'master',
          disconnectTurnGraceMs: Number(msg.disconnectTurnGraceMs) || undefined,
          blindIntervalMs: Number(msg.blindIntervalMs) || undefined,
          onEmpty: (emptyCode) => {
            const rm = rooms.get(emptyCode);
            if (rm && !rm.hasConnectedHumans() && !rm.hasGraceHumans()) {
              rm.clearTimers(true, true);
              rooms.delete(emptyCode);
            }
          }
        });
        rooms.set(code, room);
        ws.roomCode = code;
        const res = room.addHuman(ws, clientId, msg.name, msg.playerToken, msg.avatarId || msg.selectedAvatarId);
        safeSend({ type: 'roomJoined', roomCode: code, ...res });
        return;
      }

      if (msg.type === 'joinRoom') {
        const code = String(msg.roomCode || '').trim().toUpperCase();
        const room = rooms.get(code);
        if (!room) {
          safeSend({ type: 'error', message: `未找到房间 ${code}` });
          return;
        }
        ws.roomCode = code;
        const res = room.addHuman(ws, clientId, msg.name, msg.playerToken, msg.avatarId || msg.selectedAvatarId);
        if (!res.ok) {
          safeSend({ type: 'error', message: res.error });
          return;
        }
        safeSend({ type: 'roomJoined', roomCode: code, ...res });
        return;
      }

      if (msg.type === 'REJOIN_ROOM') {
        const code = String(msg.roomCode || '').trim().toUpperCase();
        const room = rooms.get(code);
        if (!room) {
          safeSend({ type: 'rejoinFailed', reason: 'room_expired', roomCode: code });
          return;
        }
        const res = room.rejoinHuman(ws, msg.playerToken, clientId);
        if (!res.ok) {
          safeSend({ type: 'rejoinFailed', reason: res.reason, roomCode: code });
          return;
        }
        ws.roomCode = code;
        ws.clientId = res.clientId;
        return;
      }

      const room = rooms.get(ws.roomCode || String(msg.roomCode || '').toUpperCase());
      if (!room) return;

      if (msg.type === 'addAI') {
        const r = room.addAI(msg.difficulty, clientId);
        if (!r.ok) safeSend({ type: 'error', message: r.error });
      } else if (msg.type === 'removeAI') {
        const r = room.removeLastAI(clientId);
        if (!r.ok) safeSend({ type: 'error', message: r.error });
      } else if (msg.type === 'startGame') {
        const r = room.startGame(clientId);
        if (!r.ok) safeSend({ type: 'error', message: r.error });
      } else if (msg.type === 'RESTART_MTT' || msg.type === 'restartTournament') {
        const r = room.restartTournament(clientId);
        if (!r.ok) safeSend({ type: 'error', message: r.error });
      } else if (msg.type === 'RETURN_TO_WAITING' || msg.type === 'returnToWaiting') {
        const r = room.returnToWaitingRoom(clientId);
        if (!r.ok) safeSend({ type: 'error', message: r.error });
      } else if (msg.type === 'action' || msg.type === 'PLAYER_ACTION') {
        room.handlePlayerAction(clientId, msg.action, msg.raiseTo);
      } else if (msg.type === 'ritVote') {
        const r = room.handleRitVote(clientId, msg.choice);
        if (!r.ok && r.error) safeSend({ type: 'error', message: r.error });
      } else if (msg.type === 'WINNER_SHOW_CARDS' || msg.type === 'winnerShowCards') {
        const r = room.handleWinnerShowCards(clientId, msg.mode);
        if (!r.ok && r.error) safeSend({ type: 'error', message: r.error });
      } else if (msg.type === 'chat') {
        const r = room.handleChatMessage(clientId, msg.text);
        if (!r.ok && r.error) safeSend({ type: 'toast', message: r.error, kind: 'info' });
      } else if (msg.type === 'sitIn') {
        const r = room.handleSitIn(clientId);
        if (!r.ok) safeSend({ type: 'error', message: r.error });
      } else if (msg.type === 'nextHand') {
        if (room.handOver && !room.tournamentOver) room.startNewHand();
      } else if (msg.type === 'cashReviveGrant' || msg.type === 'REVIVE_COMPLETE') {
        const r = room.handleCashReviveGrant(clientId, msg.amount);
        safeSend({ type: 'cashReviveResult', ...r });
      } else if (msg.type === 'leaveRoom' || msg.type === 'LEAVE_ROOM') {
        room.handleDisconnect(clientId, true, ws.connId);
        ws.roomCode = null;
      }
    });

    ws.on('close', () => {
      handleSocketDrop();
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
        r.clearTimers(true, true);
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
    console.log(`[Pure Hold'em V3] Server listening on http://0.0.0.0:${PORT} (AI V3.0 5-Charts Active)`);
  });
}

module.exports = { HoldemRoom, createAppServer, MTT_LEVELS, CASH_DEFAULTS };
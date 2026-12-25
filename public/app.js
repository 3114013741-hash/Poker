(function () {
  'use strict';

  const SUITS = ['♠', '♥', '♦', '♣'];
  const SUIT_CLS = { '♠': 'suit-s', '♥': 'suit-h', '♦': 'suit-d', '♣': 'suit-c' };
  const RANKS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];
  const RANK_TEXT = { 14: 'A', 13: 'K', 12: 'Q', 11: 'J', 10: '10', 9: '9', 8: '8', 7: '7', 6: '6', 5: '5', 4: '4', 3: '3', 2: '2' };
  const AVATAR_COLORS = ['#2563eb', '#0f766e', '#7c3aed', '#b45309', '#be123c', '#334155', '#0369a1', '#4d7c0f', '#9333ea'];
  const AI_NAMES = ['Alex', 'Meshal', 'Elena', 'Marcus', 'Chloe', 'Victor', 'Sofia', 'Leo', 'Nora'];

  const LOGICAL_W = 1280;
  const LOGICAL_H = 680;
  const PING_INTERVAL_MS = 15000;
  const RECONNECT_DELAYS = [300, 1000, 2000, 4000, 4000, 4000, 4000, 4000];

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
  const MTT_START_CHIPS = 10000;
  const MTT_HANDS_PER_LEVEL = 5;
  const CASH_START_CHIPS = 100000;
  const SHOWDOWN_HOLD_MS = 6000;   // showdown / all-in runout result display
  const FOLD_WIN_HOLD_MS = 2400;   // everybody folded: snappy next hand
  // Hard invariant: only a seat that really holds 2 dealt hole cards may act in the current hand
  function soloCanAct(p) {
    return !!p && p.inCurrentHand !== false && !p.waitNextHand && !p.busted && !p.eliminated && !p.folded && !p.allIn &&
      Array.isArray(p.cards) && p.cards.length === 2;
  }

  // ===================== PERSISTENT IDENTITY (clientId + playerToken for 90s Safari Rejoin) =====================
  function readStore(key) {
    try { return sessionStorage.getItem(key) || localStorage.getItem(key) || ''; } catch (_) { return ''; }
  }
  function writeStore(key, val) {
    try { sessionStorage.setItem(key, val); } catch (_) {}
    try { localStorage.setItem(key, val); } catch (_) {}
  }

  let clientId = readStore('holdem_v3_cid');
  if (!clientId) {
    clientId = 'c_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
    writeStore('holdem_v3_cid', clientId);
  }

  let playerToken = readStore('holdem_v3_ptoken');
  if (!playerToken) {
    playerToken = 'pt_' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
    writeStore('holdem_v3_ptoken', playerToken);
  }

  try {
    if (localStorage.getItem('holdem_v3_fourcolor') === '1') {
      document.body.classList.add('four-color-deck');
    }
  } catch (_) {}

  // DOM refs
  const $ = (id) => document.getElementById(id);

  // ===================== PERSISTENT NICKNAME (localStorage.poker_player_nickname) =====================
  const NICK_STORE_KEY = 'poker_player_nickname';
  const DEFAULT_NICK = 'Cary';
  function loadSavedNickname() {
    try { return String(localStorage.getItem(NICK_STORE_KEY) || '').trim().slice(0, 14); } catch (_) { return ''; }
  }
  function saveNickname(v) {
    const n = String(v || '').trim().slice(0, 14);
    if (!n) return '';
    try { localStorage.setItem(NICK_STORE_KEY, n); } catch (_) {}
    return n;
  }
  // Single source of truth for the current player's name; every entry (solo/create/join) persists it immediately.
  function getPlayerNickname() {
    const inp = el && el.playerNameInput;
    const typed = inp ? String(inp.value || '').trim().slice(0, 14) : '';
    return saveNickname(typed) || loadSavedNickname() || DEFAULT_NICK;
  }
  const el = {
    lobbyView: $('lobby-view'),
    lobbyMainCard: $('lobby-main-card'),
    waitingRoomCard: $('waiting-room-card'),
    tableView: $('table-view'),
    landscapeShell: $('table-landscape-shell'),
    lobbyToastSlot: $('lobby-toast-slot'),
    tableToastSlot: $('table-toast-slot'),
    reconnectPill: $('reconnect-pill'),
    soloPausedPill: $('solo-paused-pill'),
    soloResumeBar: $('solo-resume-bar'),
    soloResumeLabel: $('solo-resume-label'),
    btnResumeSavedSolo: $('btn-resume-saved-solo'),
    btnDiscardSavedSolo: $('btn-discard-saved-solo'),
    playerNameInput: $('player-name-input'),
    btnOpenAvatarPicker: $('btn-open-avatar-picker'),
    lobbyAvatarPreview: $('lobby-avatar-preview'),
    lobbyAvatarCaption: $('lobby-avatar-caption'),
    avatarPickerBackdrop: $('avatar-picker-backdrop'),
    btnCloseAvatarPicker: $('btn-close-avatar-picker'),
    avatarPickerTabs: $('avatar-picker-tabs'),
    avatarPickerGrid: $('avatar-picker-grid'),
    soloConfigBar: $('solo-config-bar'),
    onlineConfigBar: $('online-config-bar'),
    soloSeatsSelect: $('solo-seats-select'),
    soloDiffSelect: $('solo-diff-select'),
    onlineSeatsSelect: $('online-seats-select'),
    joinCodeInput: $('join-code-input'),
    waitRoomTitle: $('wait-room-title'),
    waitRoomSub: $('wait-room-sub'),
    waitSeatList: $('wait-seat-list'),
    hudTableInfo: $('hud-table-info'),
    btnOpenChat: $('btn-open-chat'),
    chatUnreadDot: $('chat-unread-dot'),
    tableCanvas: $('table-canvas'),
    dealerPuck: $('dealer-puck'),
    centerPotPill: $('center-pot-pill'),
    allinDramaBanner: $('allin-drama-banner'),
    communityZone: $('community-zone'),
    communityRow2: $('community-row-2'),
    board1Tag: $('board1-tag'),
    board2Tag: $('board2-tag'),
    ritVoteBar: $('rit-vote-bar'),
    ritVoteTimer: $('rit-vote-timer'),
    ritVoteStatuses: $('rit-vote-statuses'),
    btnRitOnce: $('btn-rit-once'),
    btnRitTwice: $('btn-rit-twice'),
    winnerShowBar: $('winner-show-bar'),
    winnerShowTimer: $('winner-show-timer'),
    btnShowBoth: $('btn-show-both'),
    btnShowLeft: $('btn-show-left'),
    btnShowRight: $('btn-show-right'),
    btnShowMuck: $('btn-show-muck'),
    outsPanel: $('outs-panel'),
    outsMiniCard: $('outs-mini-card'),
    outsMiniTop: $('outs-mini-top'),
    outsMiniMain: $('outs-mini-main'),
    outsSub: $('outs-sub'),
    seatsLayer: $('seats-layer'),
    seatBubblesLayer: $('seat-bubbles-layer'),
    heroCardsFan: $('hero-cards-fan'),
    heroAllinEq: $('hero-allin-eq'),
    heroEquityPill: $('hero-equity-pill'),
    heroNameplate: $('hero-nameplate'),
    heroRoleBadge: $('hero-role-badge'),
    heroClock: $('hero-clock'),
    heroClockSec: $('hero-clock-sec'),
    heroNameChips: $('hero-name-chips'),
    heroAvatarBox: $('hero-avatar-box'),
    heroChipHitbox: $('hero-chip-riffle-hitbox'),
    chatPanel: $('chat-panel'),
    btnCloseChat: $('btn-close-chat'),
    chatMessages: $('chat-messages'),
    chatQuickPhrases: $('chat-quick-phrases'),
    chatInputForm: $('chat-input-form'),
    chatInput: $('chat-input'),
    recoveryBanner: $('table-recovery-banner'),
    btnLaunchRevive: $('btn-launch-revive'),
    btnSitIn: $('btn-sit-in'),
    btnNextHand: $('btn-next-hand'),
    raisePopover: $('raise-popover'),
    raiseContextTag: $('raise-context-tag'),
    raisePresetsGrid: $('raise-presets-grid'),
    raiseSlider: $('raise-slider'),
    raiseCustomTrack: $('raise-custom-track'),
    raiseTrackFill: $('raise-track-fill'),
    raiseTrackThumb: $('raise-track-thumb'),
    btnRaiseMinus: $('btn-raise-minus'),
    btnRaisePlus: $('btn-raise-plus'),
    btnCancelRaise: $('btn-cancel-raise'),
    btnConfirmRaise: $('btn-confirm-raise'),
    raiseAmountDisplay: $('raise-amount-display'),
    btnFold: $('btn-fold'),
    btnCall: $('btn-call'),
    btnRaise: $('btn-raise'),
    btnAllin: $('btn-allin'),
    menuBackdrop: $('menu-drawer-backdrop'),
    btnToggleMute: $('btn-toggle-mute'),
    btnToggleFourcolor: $('btn-toggle-fourcolor'),
    menuPauseRow: $('menu-pause-row'),
    btnTogglePause: $('btn-toggle-pause'),
    menuRoomRow: $('menu-room-row'),
    menuRoomCodeLabel: $('menu-room-code-label'),
    menuModeDesc: $('menu-mode-desc'),
    btnMenuRestart: $('btn-menu-restart'),
    reviewBackdrop: $('review-drawer-backdrop'),
    reviewSpotSelect: $('review-spot-select'),
    btnRefreshReview: $('btn-refresh-review'),
    reviewSourceTag: $('review-source-tag'),
    btnTabQuick: $('btn-tab-quick'),
    btnTabDetail: $('btn-tab-detail'),
    reviewPageQuick: $('review-page-quick'),
    reviewPageDetail: $('review-page-detail'),
    mttFinishModal: $('mtt-finish-modal'),
    mttFinishTitle: $('mtt-finish-title'),
    mttFinishSub: $('mtt-finish-sub'),
    mttRoomStatus: $('mtt-room-status'),
    mttStandingsList: $('mtt-standings-list'),
    mttHostActions: $('mtt-host-actions'),
    mttGuestWait: $('mtt-guest-wait'),
    mttOnlineUtil: $('mtt-online-util'),
    mttSoloActions: $('mtt-solo-actions'),
    btnMttReopen: $('btn-mtt-reopen')
  };

  // ===================== NON-STACKING SINGLE-SLOT TOAST (Replaces cleanly & fades in 2.0s) =====================
  let toastFadeTimer = null;
  let toastRemoveTimer = null;

  function showToast(text, tone = 'info', durationMs = 2000) {
    const inTable = !el.tableView.classList.contains('hidden');
    const slot = inTable ? el.tableToastSlot : el.lobbyToastSlot;
    const otherSlot = inTable ? el.lobbyToastSlot : el.tableToastSlot;
    if (otherSlot) otherSlot.innerHTML = '';

    if (toastFadeTimer) { clearTimeout(toastFadeTimer); toastFadeTimer = null; }
    if (toastRemoveTimer) { clearTimeout(toastRemoveTimer); toastRemoveTimer = null; }

    slot.innerHTML = '';
    const div = document.createElement('div');
    div.className = `toast-item ${tone}`;
    div.textContent = text;
    slot.appendChild(div);

    const fadeAt = Math.max(900, durationMs - 250);
    toastFadeTimer = setTimeout(() => {
      div.classList.add('fade-out');
    }, fadeAt);
    toastRemoveTimer = setTimeout(() => {
      if (div.parentElement === slot) div.remove();
    }, fadeAt + 280);
  }

  function showReconnectPill(text, isOk = false) {
    el.reconnectPill.textContent = text;
    el.reconnectPill.classList.toggle('ok', isOk);
    el.reconnectPill.classList.remove('hidden');
  }
  function hideReconnectPill() {
    el.reconnectPill.classList.add('hidden');
  }

  function fmtNum(n) {
    return Math.floor(Number(n) || 0).toLocaleString('en-US');
  }

  function roundToStep(v, bb) {
    const step = bb >= 50 ? 25 : (bb >= 10 ? 5 : 1);
    return Math.max(bb, Math.round(v / step) * step);
  }

  function cardKeyCode(card) {
    if (!card || card.hidden || !window.HoldemOuts || !window.HoldemOuts.normalizeCard) return -1;
    const n = window.HoldemOuts.normalizeCard(card);
    return n ? n.code : -1;
  }

  function cardStrKey(card) {
    if (!card || card.hidden) return '';
    return `${card.rank}${card.suit}`;
  }

  function renderCardHtml(card, isGlow = false) {
    if (!card || card.hidden) return '<div class="pcard-back"></div>';
    const rTxt = RANK_TEXT[card.rank] || String(card.rank);
    const sCls = SUIT_CLS[card.suit] || 'suit-s';
    const glowCls = isGlow ? ' made-glow' : '';
    return `
      <div class="pcard ${sCls}${glowCls}">
        <div class="pcard-corner">
          <span class="pcard-rank">${rTxt}</span>
          <span class="pcard-suit-sm">${card.suit}</span>
        </div>
        <span class="pcard-pip-big">${card.suit}</span>
      </div>
    `;
  }

  // ===================== AUTO-LANDSCAPE ZERO-CLIPPING VIEWPORT SCALER (iOS Safari Safe!) =====================
  let isTableRotated90 = false;
  let currentTableScale = 1;

  function updateTableViewportLayout() {
    if (el.tableView.classList.contains('hidden')) return;
    const vv = window.visualViewport;
    const rawW = vv ? vv.width : window.innerWidth;
    const rawH = vv ? vv.height : window.innerHeight;
    const vw = (Number.isFinite(rawW) && rawW > 0) ? rawW : (window.innerWidth || 390);
    const vh = (Number.isFinite(rawH) && rawH > 0) ? rawH : (window.innerHeight || 844);
    const offsetLeft = (vv && Number.isFinite(vv.offsetLeft)) ? vv.offsetLeft : 0;
    const offsetTop = (vv && Number.isFinite(vv.offsetTop)) ? vv.offsetTop : 0;

    // Pin #table-view strictly to the live visible Safari viewport (below thick address/tab bar!)
    el.tableView.style.left = `${offsetLeft}px`;
    el.tableView.style.top = `${offsetTop}px`;
    el.tableView.style.width = `${vw}px`;
    el.tableView.style.height = `${vh}px`;

    const isPortrait = vh > vw;
    // Portrait phone -> auto-rotate 90deg into standard landscape! Physical landscape -> 0deg!
    const availW = isPortrait ? vh : vw;
    const availH = isPortrait ? vw : vh;
    const scale = Math.max(0.15, Math.min(availW / LOGICAL_W, availH / LOGICAL_H));
    isTableRotated90 = isPortrait;
    currentTableScale = scale;

    el.landscapeShell.style.transform = isPortrait
      ? `translate(-50%, -50%) rotate(90deg) scale(${scale.toFixed(5)})`
      : `translate(-50%, -50%) scale(${scale.toFixed(5)})`;

    if (renderer) {
      renderer.resize();
      if (typeof renderer.ensureRunning === 'function') renderer.ensureRunning();
    }
  }

  window.addEventListener('resize', updateTableViewportLayout);
  window.addEventListener('orientationchange', () => setTimeout(updateTableViewportLayout, 120));
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', updateTableViewportLayout);
    window.visualViewport.addEventListener('scroll', updateTableViewportLayout);
  }

  // ===================== APP STATE =====================
  let selectedLobbyMode = 'solo_cash'; // solo_cash | online_cash | solo_mtt | online_mtt
  let activeTransport = 'solo'; // 'solo' | 'online'
  let activeFormat = 'cash'; // 'cash' | 'tournament'

  // Restore saved nickname on every page load (only fall back to default when nothing saved)
  if (el.playerNameInput) {
    const savedNick = loadSavedNickname();
    if (savedNick) el.playerNameInput.value = savedNick;
    el.playerNameInput.addEventListener('input', () => saveNickname(el.playerNameInput.value));
    el.playerNameInput.addEventListener('change', () => saveNickname(el.playerNameInput.value));
  }

  // ===================== 18-LEGEND SELF-SELECT AVATAR (Persisted in localStorage.selectedAvatarId) =====================
  const AVATAR_STORE_KEY = 'selectedAvatarId';
  let selectedAvatarId = (() => {
    const saved = readStore(AVATAR_STORE_KEY, '');
    if (window.HoldemRoster && window.HoldemRoster.isValidAvatarId(saved)) return saved;
    const fallback = window.HoldemRoster ? window.HoldemRoster.DEFAULT_AVATAR_ID : 'lebron';
    if (saved) writeStore(AVATAR_STORE_KEY, fallback);
    return fallback;
  })();
  let activeAvatarPickerGroup = 'all';

  function refreshLobbyAvatarPreview() {
    const ch = window.HoldemRoster ? window.HoldemRoster.getCharacterById(selectedAvatarId) : null;
    if (el.lobbyAvatarPreview && window.HoldemAvatars) {
      el.lobbyAvatarPreview.innerHTML = window.HoldemAvatars.renderAvatarHtml(selectedAvatarId, { showBadge: false });
    }
    if (el.lobbyAvatarCaption && ch) {
      el.lobbyAvatarCaption.textContent = `${ch.displayName} · 点击换形象`;
    }
  }

  function setSelectedAvatar(avatarId, silent = false) {
    if (!window.HoldemRoster || !window.HoldemRoster.isValidAvatarId(avatarId)) return;
    selectedAvatarId = avatarId;
    writeStore(AVATAR_STORE_KEY, selectedAvatarId);
    refreshLobbyAvatarPreview();
    if (!silent) {
      const ch = window.HoldemRoster.getCharacterById(selectedAvatarId);
      showToast(`已切换形象：${ch.displayName}`, 'emerald', 1500);
    }
  }

  function renderAvatarPickerGrid(groupId = activeAvatarPickerGroup) {
    if (!el.avatarPickerGrid || !window.HoldemRoster || !window.HoldemAvatars) return;
    activeAvatarPickerGroup = groupId || 'all';
    const list = window.HoldemRoster.getByGroup(activeAvatarPickerGroup);
    el.avatarPickerGrid.innerHTML = list.map((ch) => {
      const sel = ch.id === selectedAvatarId ? ' selected' : '';
      return `
        <button type="button" class="av-card${sel}" data-avatar-pick="${ch.id}" aria-pressed="${ch.id === selectedAvatarId}">
          <span class="av-card-pic">${window.HoldemAvatars.renderAvatarHtml(ch.id, { showBadge: true })}</span>
          <span class="av-card-name">${ch.displayName}</span>
          <span class="av-card-tag">${ch.personaLabel}</span>
        </button>
      `;
    }).join('');
    el.avatarPickerGrid.querySelectorAll('.av-card').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pickId = btn.dataset.avatarPick;
        setSelectedAvatar(pickId, false);
        if (el.avatarPickerBackdrop) el.avatarPickerBackdrop.classList.add('hidden');
      });
    });
  }

  function openAvatarPicker() {
    if (!el.avatarPickerBackdrop) return;
    renderAvatarPickerGrid(activeAvatarPickerGroup);
    el.avatarPickerBackdrop.classList.remove('hidden');
  }

  refreshLobbyAvatarPreview();
  if (window.HoldemAvatars && typeof window.HoldemAvatars.initPngHotSwap === 'function') {
    window.HoldemAvatars.initPngHotSwap(() => {
      refreshLobbyAvatarPreview();
      if (el.avatarPickerBackdrop && !el.avatarPickerBackdrop.classList.contains('hidden')) {
        renderAvatarPickerGrid(activeAvatarPickerGroup);
      }
      if (el.heroAvatarBox) el.heroAvatarBox.dataset.avatarId = '';
      const curSt = getCurrentViewState();
      if (curSt && !el.tableView.classList.contains('hidden')) renderTable(curSt);
    });
  }
  let renderer = null;
  let clockInterval = null;
  let lastRenderedEventTs = 0;
  let lastRenderedHandNum = 0;
  let lastRenderedCommLen = 0;
  let cachedEquityKey = '';
  let cachedEquityVal = 50;
  let reviewSnapshots = [];
  let raisePresets = [];

  // Online WS + Seamless Auto-Reconnect State
  let ws = null;
  let onlineRoomCode = '';
  let onlineState = null;
  let intentionalDisconnect = false;
  let reconnectAttempt = 0;
  let reconnectTimer = null;
  let pingTimer = null;
  let reconnectOkHideTimer = null;

  // ===================== UNIFIED PAUSABLE SCHEDULER (Solo Mode Auto-Pause + Manual Pause) =====================
  const SOLO_SNAPSHOT_KEY = 'holdem_v3_solo_snapshot';
  const SOLO_SNAPSHOT_TTL_MS = 30 * 60 * 1000;

  function createPausableScheduler() {
    let nextId = 1;
    let paused = false;
    const entries = new Map();

    function armEntry(entry) {
      entry.startedAt = Date.now();
      entry.timerId = setTimeout(() => {
        entries.delete(entry.id);
        entry.timerId = null;
        try { entry.fn(); } catch (err) { console.error('[SoloScheduler]', err); }
      }, Math.max(0, entry.remaining));
    }

    return {
      schedule(fn, delayMs, tag = 'general') {
        const id = nextId++;
        const entry = { id, fn, remaining: Math.max(0, Number(delayMs) || 0), startedAt: 0, timerId: null, tag };
        entries.set(id, entry);
        if (!paused) armEntry(entry);
        return id;
      },
      cancel(id) {
        const e = entries.get(id);
        if (!e) return;
        if (e.timerId) clearTimeout(e.timerId);
        entries.delete(id);
      },
      cancelTag(tag) {
        for (const [id, e] of entries.entries()) {
          if (e.tag === tag) {
            if (e.timerId) clearTimeout(e.timerId);
            entries.delete(id);
          }
        }
      },
      clearAll() {
        for (const e of entries.values()) {
          if (e.timerId) clearTimeout(e.timerId);
        }
        entries.clear();
      },
      pause() {
        if (paused) return;
        paused = true;
        const now = Date.now();
        for (const e of entries.values()) {
          if (e.timerId) {
            clearTimeout(e.timerId);
            e.timerId = null;
            e.remaining = Math.max(15, e.remaining - (now - e.startedAt));
          }
        }
      },
      resume() {
        if (!paused) return;
        paused = false;
        const list = [...entries.values()];
        for (const e of list) {
          if (entries.has(e.id) && !e.timerId) armEntry(e);
        }
      },
      isPaused() { return paused; },
      pendingCount() { return entries.size; }
    };
  }

  const soloScheduler = createPausableScheduler();
  let soloPaused = false;
  let soloPauseReason = null; // 'background' | 'manual' | null
  let pendingAiDecision = null; // { seatId, turnVer, dec } buffered if fetch returns while paused
  let pendingAiRetry = null;    // { seatId, turnVer } if fetch failed due to iOS backgrounding

  // Shared Online Ceremony / Runout Timers (NOT paused by soloScheduler)
  let onlineFxTimers = [];
  let onlineStreetMaskLen = null;
  let lastRunoutHandNum = -1;
  let deferredOnlineRevive = false;
  let deferredOnlineReviveDelayMs = 0;

  function clearOnlineFxTimers() {
    for (const id of onlineFxTimers) clearTimeout(id);
    onlineFxTimers = [];
    onlineStreetMaskLen = null;
  }

  function scheduleOnlineFx(fn, ms) {
    const id = setTimeout(() => {
      onlineFxTimers = onlineFxTimers.filter(x => x !== id);
      fn();
    }, Math.max(0, ms));
    onlineFxTimers.push(id);
    return id;
  }

  // ===================== SHARED DRAMATIC ALL-IN RUNOUT (SINGLE + RUN IT TWICE) & BEST-5 STATE =====================
  let winningBest5Set = new Set();
  const runoutView = {
    active: false,
    transport: 'solo',
    handNumber: 0,
    ritMode: 'once', // 'once' | 'twice'
    activeBoardNum: 1, // 1 or 2
    startLen: 0,
    visibleComm: [],
    fullComm: [],
    visibleComm2: [],
    fullComm2: [],
    board1DeadCards: [],
    board1WinnerNames: '',
    board2WinnerNames: '',
    board1WonDone: false,
    board2WonDone: false,
    contenders: [],
    equities: {},
    prevEquities: {},
    surgedSeats: new Set(),
    justRevealedSlot: -1,
    riverRevealSlot: -1,
    potDisplay: 0,
    finalOnlineState: null
  };

  function showDramaBanner(text, tone = '') {
    if (!el.allinDramaBanner) return;
    el.allinDramaBanner.textContent = text;
    el.allinDramaBanner.className = `allin-drama-banner${tone ? ' ' + tone : ''}`;
  }

  function hideDramaBanner() {
    if (!el.allinDramaBanner) return;
    el.allinDramaBanner.classList.add('hidden');
  }

  function resetRunoutView() {
    runoutView.active = false;
    runoutView.ritMode = 'once';
    runoutView.activeBoardNum = 1;
    runoutView.startLen = 0;
    runoutView.visibleComm = [];
    runoutView.fullComm = [];
    runoutView.visibleComm2 = [];
    runoutView.fullComm2 = [];
    runoutView.board1DeadCards = [];
    runoutView.board1WinnerNames = '';
    runoutView.board2WinnerNames = '';
    runoutView.board1WonDone = false;
    runoutView.board2WonDone = false;
    runoutView.contenders = [];
    runoutView.equities = {};
    runoutView.prevEquities = {};
    runoutView.surgedSeats = new Set();
    runoutView.justRevealedSlot = -1;
    runoutView.riverRevealSlot = -1;
    runoutView.potDisplay = 0;
    runoutView.preRunoutPlayers = null;
    runoutView.board1Awards = null;
    runoutView.finalOnlineState = null;
    winningBest5Set = new Set();
    hideDramaBanner();
    if (renderer) renderer.setAllInSpotlight(false);
  }

  // Zero-spoiler seat visual projection: while All-in runout is revealing Flop/Turn/River,
  // freeze chips & non-eliminated visual state at pre-settlement values (NEVER grey out losers early!).
  function getEffectiveSeatVisual(p, isRunout) {
    if (!p) return { chips: 0, eliminated: false, busted: false, needsRevive: false, lastAction: '', isVisuallyBusted: false };
    if (isRunout) {
      const pre = (runoutView.preRunoutPlayers && runoutView.preRunoutPlayers[p.id]) || null;
      const isContender = !p.folded && Array.isArray(p.cards) && p.cards.length === 2;
      let chips = pre ? Number(pre.chips) : Number(p.chips);
      if (runoutView.ritMode === 'twice' && runoutView.board1WonDone && runoutView.board1Awards && runoutView.board1Awards[p.id]) {
        chips += Number(runoutView.board1Awards[p.id]) || 0;
      }
      const eliminated = pre ? !!pre.eliminated : (isContender ? false : !!p.eliminated);
      const busted = pre ? !!pre.busted : (isContender ? false : !!p.busted);
      const lastAction = pre ? (pre.lastAction || '') : (p.lastAction || '');
      return {
        chips,
        eliminated,
        busted,
        needsRevive: false,
        lastAction,
        isVisuallyBusted: false
      };
    }
    const isVisuallyBusted = !!(p.eliminated || (p.busted && p.chips <= 0));
    return {
      chips: p.chips,
      eliminated: !!p.eliminated,
      busted: !!p.busted,
      needsRevive: !!p.needsRevive,
      lastAction: p.lastAction || '',
      isVisuallyBusted
    };
  }

  function formatCardShort(c) {
    if (!c || c.hidden) return '';
    return `${RANK_TEXT[c.rank] || String(c.rank)}${c.suit || ''}`;
  }

  // Instant tap feedback & anti-double-tap send lock for online actions (auto-unlocks on server state/error or 2s timeout)
  let pendingOnlineAction = null; // { act, handId, stateVer, timer }
  function clearPendingOnlineAction(shouldRerender = false) {
    if (pendingOnlineAction && pendingOnlineAction.timer) {
      clearTimeout(pendingOnlineAction.timer);
    }
    const had = !!pendingOnlineAction;
    pendingOnlineAction = null;
    if (el.btnFold) el.btnFold.classList.remove('sending');
    if (el.btnCall) el.btnCall.classList.remove('sending');
    if (el.btnRaise) el.btnRaise.classList.remove('sending');
    if (el.btnAllin) el.btnAllin.classList.remove('sending');
    if (shouldRerender && had && activeTransport === 'online' && onlineState) {
      renderTable(onlineState);
    }
  }

  // ===================== RESTORED CHAT SYSTEM & COMIC SEAT SPEECH BUBBLES (100% XSS-SAFE textContent) =====================
  const CHAT_MAX_HISTORY = 60;
  const CHAT_THROTTLE_MS = 800;
  let chatHistoryList = [];
  let chatOpen = false;
  let chatUnreadCount = 0;
  let lastChatSentAt = 0;
  let lastSoloAiChatterAt = 0;
  const activeSeatBubbles = new Map(); // seatId -> { el, timer }

  function clearSeatBubbles() {
    for (const item of activeSeatBubbles.values()) {
      if (item.timer) clearTimeout(item.timer);
      if (item.el && item.el.parentNode) item.el.parentNode.removeChild(item.el);
    }
    activeSeatBubbles.clear();
    if (el.seatBubblesLayer) el.seatBubblesLayer.innerHTML = '';
  }

  function resetChatState() {
    chatHistoryList = [];
    chatUnreadCount = 0;
    clearSeatBubbles();
    if (el.chatUnreadDot) el.chatUnreadDot.classList.add('hidden');
    renderChatMessages();
  }

  function renderChatMessages() {
    if (!el.chatMessages) return;
    el.chatMessages.innerHTML = '';
    if (chatHistoryList.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'chat-empty-hint';
      empty.textContent = '暂无聊天记录，点下方快捷短语打个招呼吧~';
      el.chatMessages.appendChild(empty);
      return;
    }
    const st = getCurrentViewState();
    const mySid = st ? (st.mySeatId >= 0 ? st.mySeatId : 0) : 0;
    const frag = document.createDocumentFragment();
    for (const m of chatHistoryList) {
      const row = document.createElement('div');
      const cls = ['chat-msg-item'];
      if (m.seatId === mySid && !m.isAI) cls.push('self');
      if (m.isAI) cls.push('ai');
      if (m.kind === 'rit') cls.push('rit');
      row.className = cls.join(' ');
      const senderSpan = document.createElement('span');
      senderSpan.className = 'chat-msg-sender';
      senderSpan.textContent = `${m.name}:`;
      const textSpan = document.createElement('span');
      textSpan.className = 'chat-msg-text';
      textSpan.textContent = m.text;
      row.appendChild(senderSpan);
      row.appendChild(textSpan);
      frag.appendChild(row);
    }
    el.chatMessages.appendChild(frag);
    el.chatMessages.scrollTop = el.chatMessages.scrollHeight;
  }

  function showSeatBubble(seatId, text, kind = 'chat') {
    if (!el.seatBubblesLayer || el.tableView.classList.contains('hidden')) return;
    if (activeTransport === 'solo' && soloPaused) return;
    const clean = String(text || '').trim().slice(0, 60);
    if (!clean) return;
    const st = getCurrentViewState();
    if (!st) return;

    const prev = activeSeatBubbles.get(seatId);
    if (prev) {
      if (prev.timer) clearTimeout(prev.timer);
      if (prev.el && prev.el.parentNode) prev.el.parentNode.removeChild(prev.el);
      activeSeatBubbles.delete(seatId);
    }

    const mySid = st.mySeatId >= 0 ? st.mySeatId : 0;
    let xPx = 640;
    let yPx = 500;
    let tailTop = false;

    if (seatId === mySid) {
      xPx = 820;
      yPx = 568;
      tailTop = false;
    } else {
      const slots = mapSeatsToVisualSlots(st);
      const sl = slots.get(seatId);
      if (!sl) return;
      xPx = sl.seatX * LOGICAL_W;
      yPx = sl.seatY * LOGICAL_H;
      if (sl.seatY < 0.30) {
        yPx = Math.min(256, yPx + 76);
        tailTop = true;
      } else {
        yPx = Math.max(76, yPx - 64);
        tailTop = false;
      }
      xPx = Math.max(118, Math.min(1162, xPx));
    }

    const bubble = document.createElement('div');
    bubble.className = `seat-chat-bubble${kind === 'rit' ? ' rit' : ''}${tailTop ? ' tail-top' : ''}`;
    bubble.style.left = `${xPx.toFixed(1)}px`;
    bubble.style.top = `${yPx.toFixed(1)}px`;
    bubble.textContent = clean;
    el.seatBubblesLayer.appendChild(bubble);

    const timer = setTimeout(() => {
      if (bubble.parentNode) bubble.parentNode.removeChild(bubble);
      const cur = activeSeatBubbles.get(seatId);
      if (cur && cur.el === bubble) activeSeatBubbles.delete(seatId);
    }, 3300);
    activeSeatBubbles.set(seatId, { el: bubble, timer });
  }

  function pushChatEntry(entry, showBubble = true) {
    if (!entry || !entry.text) return;
    const clean = String(entry.text).replace(/[\r\n\t]+/g, ' ').trim().slice(0, 60);
    if (!clean) return;
    const norm = {
      seatId: typeof entry.seatId === 'number' ? entry.seatId : -1,
      name: String(entry.name || '玩家').slice(0, 14),
      text: clean,
      isAI: !!entry.isAI,
      kind: entry.kind || 'chat',
      ts: entry.ts || Date.now()
    };
    chatHistoryList.push(norm);
    if (chatHistoryList.length > CHAT_MAX_HISTORY) {
      chatHistoryList.splice(0, chatHistoryList.length - CHAT_MAX_HISTORY);
    }
    renderChatMessages();
    if (!chatOpen && el.chatUnreadDot) {
      chatUnreadCount++;
      el.chatUnreadDot.classList.remove('hidden');
    }
    if (showBubble && norm.seatId >= 0) {
      showSeatBubble(norm.seatId, norm.text, norm.kind);
    }
  }

  function toggleChatPanel(forceOpen = null) {
    const next = forceOpen === null ? !chatOpen : !!forceOpen;
    chatOpen = next;
    if (el.chatPanel) el.chatPanel.classList.toggle('hidden', !chatOpen);
    if (chatOpen) {
      chatUnreadCount = 0;
      if (el.chatUnreadDot) el.chatUnreadDot.classList.add('hidden');
      renderChatMessages();
    }
  }

  const SOLO_AI_LINES = {
    greet: {
      default: ['祝好运！', '放马过来吧~', '这把好好打', '稳住别浪！'],
      aggro: ['别客气，筹码摆好！', '来点大底池刺激下！', '这桌节奏我带定了'],
      calm: ['慢慢打，比的是耐心', '保持冷静，看牌说话', '礼貌开局，祝好运']
    },
    bigWin: {
      default: ['漂亮，收下大池！', '这手读得很准~', '运气和实力都在线！'],
      aggro: ['重炮收池，痛快！', '就喜欢这种大底池！', '全场最靓的仔！'],
      calm: ['稳健拿下这一池', '按牌理打，水到渠成', '承让承让']
    },
    suckout: {
      default: ['哇，河牌发力了！', '这也太戏剧性了！', '德州的魅力啊~'],
      aggro: ['刺激！下次加倍赢回来！', '河牌剧本太狠了！'],
      calm: ['波动难免，下一手继续', '好牌，这手认了']
    }
  };

  function maybeTriggerSoloAiChat(eventType, specificSeatId = -1) {
    if (activeTransport !== 'solo' || !solo.active || soloPaused) return;
    const now = Date.now();
    if (now - lastSoloAiChatterAt < 4500) return;
    const chance = eventType === 'greet' ? 0.65 : (eventType === 'suckout' ? 0.72 : 0.40);
    if (Math.random() > chance) return;
    const candidates = solo.players.filter(p => p.isAI && !p.eliminated && (specificSeatId < 0 || p.id === specificSeatId));
    if (!candidates.length) return;
    const speaker = candidates[Math.floor(Math.random() * candidates.length)];
    const ch = window.HoldemRoster ? window.HoldemRoster.getCharacterById(speaker.personaId || speaker.avatar) : null;
    const isAggro = ch && ['aggro_tempo', 'loose_tricky', 'all_round_cannon'].includes(ch.persona);
    const isCalm = ch && ['balanced', 'tight_value', 'iron_defense', 'finals_choke'].includes(ch.persona);
    const pack = SOLO_AI_LINES[eventType] || SOLO_AI_LINES.greet;
    const pool = (isAggro && pack.aggro) ? pack.aggro : ((isCalm && pack.calm) ? pack.calm : pack.default);
    const line = pool[Math.floor(Math.random() * pool.length)];
    lastSoloAiChatterAt = now;
    soloScheduler.schedule(() => {
      if (!solo.active || soloPaused) return;
      pushChatEntry({ seatId: speaker.id, name: speaker.name, text: line, isAI: true, kind: 'chat' }, true);
    }, 450 + Math.floor(Math.random() * 550), 'ai');
  }

  function sendChatText(rawText) {
    const clean = String(rawText || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 60);
    if (!clean) return;
    const now = Date.now();
    if (now - lastChatSentAt < CHAT_THROTTLE_MS) {
      showToast('发言太快啦，请稍等一下', 'info', 1200);
      return;
    }
    lastChatSentAt = now;
    if (activeTransport === 'online') {
      wsSend({ type: 'chat', text: clean });
    } else if (solo.active) {
      const hero = solo.players[0];
      pushChatEntry({ seatId: 0, name: hero ? hero.name : '我', text: clean, isAI: false, kind: 'chat' }, true);
      maybeTriggerSoloAiChat('greet');
    }
  }

  function applyBest5HighlightForWinners(players, winnerIds, community) {
    winningBest5Set = new Set();
    if (!window.HoldemOuts || !window.HoldemOuts.findMadeHandHighlightCodes || !community || community.length < 3) return;
    const wid = Array.isArray(winnerIds) && winnerIds.length ? winnerIds[0] : -1;
    const wp = (players || []).find(p => p.id === wid);
    if (wp && wp.cards && wp.cards.length === 2 && !wp.cards[0].hidden) {
      const made = window.HoldemOuts.findMadeHandHighlightCodes(wp.cards, community);
      if (made && made.active) {
        winningBest5Set = new Set(made.cardCodes);
      }
    }
  }

  /**
   * High-Drama All-in Runout Sequencer (Used identically for BOTH Solo & Online, Single & Run It Twice!):
   * - Opening 650ms freeze-frame with exposed hole cards, golden spotlight & live starting equities
   * - Per missing street (Flop/Turn/River): Eggplant Dealer Tap (280ms) -> Burn Card (260ms)
   * - Strict 1-by-1 card reveal + 1000ms dramatic pause after EACH card with live equity/OUTS refresh
   * - Run It Twice: reveals Board 1 -> 1300ms Board 1 50% highlight -> expands Board 2 with Board 1 dead-card equity!
   */
  function playAllInRunout({
    transport, handNumber, startLen, startBurnCount, fullComm,
    ritMode = 'once', fullComm2 = null, board1DeadCards = [],
    board1WinnerNames = '', board2WinnerNames = '',
    preRunoutPlayers = null, board1Awards = null,
    contenders, potDisplay, finalOnlineState = null, onComplete
  }) {
    const sched = (fn, ms) => (transport === 'solo'
      ? soloScheduler.schedule(fn, ms, 'runout')
      : scheduleOnlineFx(fn, ms));

    if (transport === 'solo') soloScheduler.cancelTag('runout');
    else clearOnlineFxTimers();

    const isTwice = ritMode === 'twice' && Array.isArray(fullComm2) && fullComm2.length === 5;
    runoutView.active = true;
    runoutView.transport = transport;
    runoutView.handNumber = handNumber;
    runoutView.ritMode = isTwice ? 'twice' : 'once';
    runoutView.activeBoardNum = 1;
    runoutView.startLen = Math.max(0, startLen || 0);
    runoutView.fullComm = (fullComm || []).slice(0, 5);
    runoutView.visibleComm = runoutView.fullComm.slice(0, runoutView.startLen);
    runoutView.fullComm2 = isTwice ? fullComm2.slice(0, 5) : [];
    runoutView.visibleComm2 = isTwice ? fullComm2.slice(0, runoutView.startLen) : [];
    runoutView.board1DeadCards = isTwice ? (board1DeadCards || []).slice() : [];
    runoutView.board1WinnerNames = board1WinnerNames || '';
    runoutView.board2WinnerNames = board2WinnerNames || '';
    runoutView.board1WonDone = false;
    runoutView.board2WonDone = false;
    runoutView.contenders = contenders || [];
    runoutView.prevEquities = {};
    runoutView.equities = window.HoldemOuts
      ? window.HoldemOuts.computeShowdownEquities(runoutView.contenders, runoutView.visibleComm)
      : {};
    runoutView.surgedSeats = new Set();
    runoutView.justRevealedSlot = -1;
    runoutView.riverRevealSlot = -1;
    runoutView.potDisplay = potDisplay || 0;
    runoutView.preRunoutPlayers = preRunoutPlayers || null;
    runoutView.board1Awards = board1Awards || null;
    runoutView.finalOnlineState = finalOnlineState;
    winningBest5Set = new Set();

    if (renderer) {
      renderer.setBurnCount(startBurnCount || 0);
      renderer.setAllInSpotlight(true);
    }
    showDramaBanner(isTwice ? '🔥 ALL-IN 跑两次 · 第一道发牌！' : '🔥 ALL-IN 跑马对决！');
    renderTable(getCurrentViewState());

    const steps = [];
    let burnIdx = Math.max(0, startBurnCount || 0);
    let suckoutHappened = false;

    const enqueueBoardSteps = (boardNum, targetFull, deadCardsForBoard) => {
      for (let slot = runoutView.startLen; slot < targetFull.length; slot++) {
        if (slot === 0 || slot === 3 || slot === 4) {
          const curBurn = Math.min(2, burnIdx++ % 3);
          steps.push({
            delayAfter: 280,
            run: () => { if (renderer) renderer.triggerDealerTap(); }
          });
          steps.push({
            delayAfter: 260,
            run: () => { if (renderer) renderer.triggerBurnCard(curBurn); }
          });
        }

        const cardSlot = slot;
        const isRiver = cardSlot === 4;
        steps.push({
          delayAfter: 1000, // STRICT 1000ms dramatic pause after EVERY single revealed card!
          run: () => {
            runoutView.activeBoardNum = boardNum;
            if (boardNum === 1) {
              runoutView.visibleComm = targetFull.slice(0, cardSlot + 1);
            } else {
              runoutView.visibleComm2 = targetFull.slice(0, cardSlot + 1);
            }
            runoutView.justRevealedSlot = cardSlot;
            runoutView.riverRevealSlot = isRiver ? cardSlot : -1;
            if (renderer) renderer.triggerDealCommunity([cardSlot]);
            if (window.HoldemAudio) window.HoldemAudio.cardRevealFlip(isRiver);

            const activeVis = boardNum === 1 ? runoutView.visibleComm : runoutView.visibleComm2;
            runoutView.prevEquities = { ...runoutView.equities };
            runoutView.equities = window.HoldemOuts
              ? window.HoldemOuts.computeShowdownEquities(runoutView.contenders, activeVis, deadCardsForBoard)
              : {};

            const surged = new Set();
            let bigRiverSuckout = false;
            let bigMidSwing = false;
            for (const [sidStr, info] of Object.entries(runoutView.equities)) {
              const prev = runoutView.prevEquities[sidStr];
              if (prev) {
                const delta = info.pct - prev.pct;
                if (isRiver && prev.pct <= 38 && info.pct >= 99) {
                  surged.add(Number(sidStr));
                  bigRiverSuckout = true;
                  suckoutHappened = true;
                } else if (delta >= 28) {
                  surged.add(Number(sidStr));
                  bigMidSwing = true;
                }
              }
            }
            runoutView.surgedSeats = surged;

            if (bigRiverSuckout) {
              showDramaBanner(isTwice ? `⚡ 第${boardNum === 1 ? '一' : '二'}道河杀逆转！` : '⚡ 河杀逆转！惊天翻盘！', 'suckout');
              if (window.HoldemAudio) window.HoldemAudio.allinSuckout();
            } else if (bigMidSwing) {
              showDramaBanner(isRiver ? '⚡ 河牌反超！' : '🔥 局势逆转！', 'suckout');
              if (window.HoldemAudio) window.HoldemAudio.allinSuckout();
            } else if (isRiver) {
              if (window.HoldemAudio) window.HoldemAudio.riverShowdownSting();
            } else {
              sched(() => {
                if (runoutView.active && window.HoldemAudio) window.HoldemAudio.allinHeartbeat();
              }, 420);
            }

            renderTable(getCurrentViewState());
          }
        });
      }
    };

    enqueueBoardSteps(1, runoutView.fullComm, []);

    if (isTwice) {
      steps.push({
        delayAfter: 1300,
        run: () => {
          runoutView.board1WonDone = true;
          runoutView.activeBoardNum = 2;
          runoutView.prevEquities = {};
          runoutView.equities = window.HoldemOuts
            ? window.HoldemOuts.computeShowdownEquities(runoutView.contenders, runoutView.visibleComm2, runoutView.board1DeadCards)
            : {};
          runoutView.surgedSeats = new Set();
          const b1Text = runoutView.board1WinnerNames
            ? `🏆 第一道：${runoutView.board1WinnerNames} 拿下 50% · 第二道开始！`
            : '🏆 第一道结束 · 开启第二道发牌！';
          showDramaBanner(b1Text, 'winner');
          renderTable(getCurrentViewState());
        }
      });
      enqueueBoardSteps(2, runoutView.fullComm2, runoutView.board1DeadCards);
    }

    let stepIdx = 0;
    const runNextStep = () => {
      if (!runoutView.active) return;
      if (stepIdx >= steps.length) {
        if (isTwice) runoutView.board2WonDone = true;
        if (onComplete) onComplete({ suckoutHappened });
        return;
      }
      const cur = steps[stepIdx++];
      cur.run();
      sched(runNextStep, cur.delayAfter);
    };

    sched(runNextStep, 650);
  }

  // ===================== SOLO HOLD'EM ENGINE (2-9 Players + Backend /api/ai-decision) =====================
  const solo = {
    active: false,
    format: 'cash',
    aiDifficulty: 'master',
    seatCount: 6,
    handNumber: 0,
    blindLevelIdx: 0,
    sb: 100,
    bb: 200,
    ante: 0,
    phase: 'waiting',
    deck: [],
    community: [],
    burnCount: 0,
    pot: 0,
    currentBet: 0,
    minRaise: 200,
    dealerIdx: -1,
    sbIdx: -1,
    bbIdx: -1,
    turnIdx: -1,
    turnVersion: 0,
    ceremonyActive: false,
    preflopRaiseCount: 0,
    streetRaiseCount: 0,
    preflopAggressorIdx: -1,
    lastRaiserIdx: -1,
    flopBetOccurred: false,
    handActionLog: [],
    handOver: true,
    tournamentOver: false,
    winnerIds: [],
    lastPotWon: 0,
    eliminationOrder: [],
    standings: [],
    players: []
  };

  function makeDeck() {
    const d = [];
    for (const s of SUITS) {
      for (const r of RANKS) d.push({ rank: r, suit: s });
    }
    for (let i = d.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = d[i]; d[i] = d[j]; d[j] = tmp;
    }
    return d;
  }

  function makeSoloPlayer(id, name, isAI, startChips, diff, avatarId = null, personaId = null) {
    const fallbackAv = window.HoldemRoster ? window.HoldemRoster.DEFAULT_AVATAR_ID : 'lebron';
    const av = (window.HoldemRoster && window.HoldemRoster.isValidAvatarId(avatarId)) ? avatarId : fallbackAv;
    return {
      id, name, isAI, aiDifficulty: diff, chips: startChips,
      avatar: av, personaId: isAI ? (personaId || av) : null, tiltHandsLeft: 0,
      cards: [], bet: 0, totalBet: 0, folded: false, allIn: false, acted: false,
      eliminated: false, needsRevive: false, finishRank: null, lastAction: '', handCat: '', handLine: [],
      stats: {
        hands: 0, vpip: 0, pfr: 0, pfShoves: 0, postBets: 0, postOverbets: 0,
        postCalls: 0, postFacedBet: 0, postFoldedToBet: 0, facedFlopCbet: 0, foldedToFlopCbet: 0, riverOpp: 0, riverBets: 0
      }
    };
  }

  let soloRitState = null;

  function resetSoloRitState() {
    soloRitState = null;
    soloScheduler.cancelTag('rit');
    if (el.ritVoteBar) el.ritVoteBar.classList.add('hidden');
  }

  let soloCeremonyWatchdog = null;

  function forceUnlockDealingLocks() {
    solo.ceremonyActive = false;
    onlineStreetMaskLen = null;
    if (soloCeremonyWatchdog) {
      clearTimeout(soloCeremonyWatchdog);
      soloCeremonyWatchdog = null;
    }
  }

  function armSoloCeremonyLock(maxMs = 1500) {
    solo.ceremonyActive = true;
    if (soloCeremonyWatchdog) clearTimeout(soloCeremonyWatchdog);
    soloCeremonyWatchdog = setTimeout(() => {
      soloCeremonyWatchdog = null;
      if (solo.ceremonyActive && !runoutView.active && !(soloRitState && soloRitState.active)) {
        solo.ceremonyActive = false;
        if (activeTransport === 'solo' && solo.active) {
          renderTable(buildSoloViewState());
        } else if (activeTransport === 'online' && onlineState) {
          renderTable(onlineState);
        }
      }
    }, Math.max(600, maxMs));
  }

  function clearSoloTimers() {
    soloScheduler.clearAll();
    soloRitState = null;
    solo.aiThinkingSeatId = -1;
    pendingAiDecision = null;
    pendingAiRetry = null;
    forceUnlockDealingLocks();
  }

  // Persist Solo game snapshot to localStorage (30-min TTL) so iOS Safari tab reload recovers cleanly!
  function saveSoloSnapshot() {
    if (!solo.active || activeTransport !== 'solo' || solo.tournamentOver) return;
    try {
      const snap = {
        savedAt: Date.now(),
        format: solo.format,
        aiDifficulty: solo.aiDifficulty,
        seatCount: solo.seatCount,
        handNumber: solo.handNumber,
        blindLevelIdx: solo.blindLevelIdx,
        sb: solo.sb,
        bb: solo.bb,
        ante: solo.ante,
        phase: solo.phase,
        deck: solo.deck,
        community: solo.community,
        burnCount: solo.burnCount,
        pot: solo.pot,
        currentBet: solo.currentBet,
        minRaise: solo.minRaise,
        dealerIdx: solo.dealerIdx,
        sbIdx: solo.sbIdx,
        bbIdx: solo.bbIdx,
        turnIdx: solo.turnIdx,
        preflopRaiseCount: solo.preflopRaiseCount,
        streetRaiseCount: solo.streetRaiseCount,
        preflopAggressorIdx: solo.preflopAggressorIdx,
        lastRaiserIdx: solo.lastRaiserIdx,
        flopBetOccurred: solo.flopBetOccurred,
        handActionLog: solo.handActionLog,
        handOver: solo.handOver,
        winnerIds: solo.winnerIds,
        lastPotWon: solo.lastPotWon,
        eliminationOrder: solo.eliminationOrder.map(p => p.id),
        players: solo.players,
        wasMidRunout: runoutView.active && runoutView.transport === 'solo',
        runoutStartLen: runoutView.active ? runoutView.visibleComm.length : 0,
        runoutFullComm: runoutView.active ? runoutView.fullComm : []
      };
      localStorage.setItem(SOLO_SNAPSHOT_KEY, JSON.stringify(snap));
    } catch (_) {}
  }

  function clearSoloSnapshot() {
    try { localStorage.removeItem(SOLO_SNAPSHOT_KEY); } catch (_) {}
  }

  function loadValidSoloSnapshot() {
    try {
      const raw = localStorage.getItem(SOLO_SNAPSHOT_KEY);
      if (!raw) return null;
      const snap = JSON.parse(raw);
      if (!snap || !snap.savedAt || Date.now() - snap.savedAt > SOLO_SNAPSHOT_TTL_MS) {
        clearSoloSnapshot();
        return null;
      }
      if (!Array.isArray(snap.players) || snap.players.length < 2) return null;
      return snap;
    } catch (_) {
      return null;
    }
  }

  function refreshLobbyResumeBar() {
    if (!el.soloResumeBar) return;
    const snap = loadValidSoloSnapshot();
    if (!snap) {
      el.soloResumeBar.classList.add('hidden');
      return;
    }
    const modeTxt = snap.format === 'tournament' ? `MTT L${(snap.blindLevelIdx || 0) + 1}` : '正常桌';
    const hero = snap.players[0];
    el.soloResumeLabel.textContent = `⚡ 上次单机未完：${modeTxt} · 第${snap.handNumber}手 · 筹码 ${fmtNum(hero ? hero.chips : 0)}`;
    el.soloResumeBar.classList.remove('hidden');
  }

  function syncSoloPauseUI() {
    const isSoloTable = activeTransport === 'solo' && solo.active && !el.tableView.classList.contains('hidden');
    if (el.menuPauseRow) el.menuPauseRow.classList.toggle('hidden', !isSoloTable);
    if (el.btnTogglePause) {
      el.btnTogglePause.textContent = soloPaused ? '已暂停 · 点击继续' : '进行中';
      el.btnTogglePause.classList.toggle('on', !soloPaused);
    }
    if (el.soloPausedPill) {
      el.soloPausedPill.classList.toggle('hidden', !(isSoloTable && soloPaused && soloPauseReason === 'manual'));
    }
  }

  function pauseSoloGame(reason = 'manual') {
    if (activeTransport !== 'solo' || !solo.active) return;
    clearSeatBubbles();
    if (soloPaused && soloPauseReason === 'manual' && reason === 'background') {
      // Keep manual pause sticky even after returning from background
      saveSoloSnapshot();
      if (window.HoldemAudio) window.HoldemAudio.suspend();
      return;
    }
    soloPaused = true;
    soloPauseReason = reason;
    soloScheduler.pause();
    if (window.HoldemAudio) window.HoldemAudio.suspend();
    saveSoloSnapshot();
    syncSoloPauseUI();
    renderTable(buildSoloViewState());
  }

  function resumeSoloGame(showResumeToast = true) {
    if (activeTransport !== 'solo' || !solo.active || !soloPaused) return;
    soloPaused = false;
    soloPauseReason = null;
    if (window.HoldemAudio) window.HoldemAudio.resume();
    if (renderer) renderer.clearMidAirAnimations();
    soloScheduler.resume();
    syncSoloPauseUI();
    renderTable(buildSoloViewState());

    // Flush any buffered in-flight AI decision OR silently retry failed background fetch (turnVersion-guarded!)
    if (pendingAiDecision) {
      const buffered = pendingAiDecision;
      pendingAiDecision = null;
      if (buffered.turnVer === solo.turnVersion && !solo.handOver && solo.turnIdx === buffered.seatId) {
        soloScheduler.schedule(() => {
          if (buffered.turnVer === solo.turnVersion && !solo.handOver && solo.turnIdx === buffered.seatId) {
            soloFinalizeAiDecision(buffered.seatId, buffered.dec);
          }
        }, 120, 'ai');
      }
    } else if (pendingAiRetry) {
      const retry = pendingAiRetry;
      pendingAiRetry = null;
      if (retry.turnVer === solo.turnVersion && !solo.handOver && solo.turnIdx === retry.seatId) {
        soloScheduler.schedule(() => {
          if (retry.turnVer === solo.turnVersion && !solo.handOver && solo.turnIdx === retry.seatId) {
            soloRunAI(retry.seatId, retry.turnVer);
          }
        }, 160, 'ai');
      }
    }

    if (showResumeToast) showToast('▶️ 牌局已继续', 'emerald', 1500);
  }

  function restoreSoloFromSnapshot() {
    const snap = loadValidSoloSnapshot();
    if (!snap) {
      refreshLobbyResumeBar();
      return;
    }
    clearSoloTimers();
    resetRunoutView();
    if (window.HoldemRevive) window.HoldemRevive.closeHard();
    el.mttFinishModal.classList.add('hidden');

    activeTransport = 'solo';
    activeFormat = snap.format === 'tournament' ? 'tournament' : 'cash';
    soloPaused = false;
    soloPauseReason = null;
    if (soloScheduler.isPaused()) soloScheduler.resume();

    solo.active = true;
    solo.format = activeFormat;
    solo.aiDifficulty = snap.aiDifficulty || 'master';
    solo.seatCount = snap.seatCount || snap.players.length;
    solo.handNumber = snap.handNumber || 1;
    solo.blindLevelIdx = snap.blindLevelIdx || 0;
    solo.sb = snap.sb || 100;
    solo.bb = snap.bb || 200;
    solo.ante = snap.ante || 0;
    solo.phase = snap.phase || 'preflop';
    solo.deck = Array.isArray(snap.deck) ? snap.deck : makeDeck();
    solo.community = Array.isArray(snap.community) ? snap.community : [];
    solo.burnCount = snap.burnCount || 0;
    solo.pot = snap.pot || 0;
    solo.currentBet = snap.currentBet || 0;
    solo.minRaise = snap.minRaise || solo.bb;
    solo.dealerIdx = snap.dealerIdx ?? 0;
    solo.sbIdx = snap.sbIdx ?? 0;
    solo.bbIdx = snap.bbIdx ?? 1;
    solo.turnIdx = snap.turnIdx ?? 0;
    solo.turnVersion++;
    solo.ceremonyActive = false;
    solo.preflopRaiseCount = snap.preflopRaiseCount || 0;
    solo.streetRaiseCount = snap.streetRaiseCount || 0;
    solo.preflopAggressorIdx = snap.preflopAggressorIdx ?? -1;
    solo.lastRaiserIdx = snap.lastRaiserIdx ?? -1;
    solo.flopBetOccurred = !!snap.flopBetOccurred;
    solo.handActionLog = Array.isArray(snap.handActionLog) ? snap.handActionLog : [];
    solo.handOver = !!snap.handOver;
    solo.tournamentOver = false;
    solo.winnerIds = snap.winnerIds || [];
    solo.lastPotWon = snap.lastPotWon || 0;
    solo.players = snap.players;
    // Backfill v43+ action-invariant flags on older saved snapshots so soloCanAct never stalls
    for (const sp of solo.players) {
      if (typeof sp.inCurrentHand !== 'boolean') {
        sp.inCurrentHand = !sp.folded && !sp.eliminated && Array.isArray(sp.cards) && sp.cards.length === 2;
      }
      if (typeof sp.waitNextHand !== 'boolean') sp.waitNextHand = false;
      if (typeof sp.busted !== 'boolean') sp.busted = !!(sp.chips <= 0);
    }
    solo.eliminationOrder = (snap.eliminationOrder || []).map(id => solo.players.find(p => p.id === id)).filter(Boolean);
    solo.standings = [];
    reviewSnapshots = [];

    enterTableView();
    if (renderer) renderer.setBurnCount(solo.burnCount);
    syncSoloPauseUI();

    if (snap.wasMidRunout && Array.isArray(snap.runoutFullComm) && snap.runoutFullComm.length === 5) {
      const contenders = solo.players.filter(p => !p.eliminated && !p.folded);
      playAllInRunout({
        transport: 'solo',
        handNumber: solo.handNumber,
        startLen: Math.min(4, snap.runoutStartLen || solo.community.length),
        startBurnCount: solo.burnCount,
        fullComm: snap.runoutFullComm,
        contenders,
        potDisplay: solo.pot,
        onComplete: ({ suckoutHappened }) => {
          solo.community = snap.runoutFullComm.slice();
          solo.phase = 'showdown';
          soloConcludeHand(suckoutHappened);
        }
      });
    } else if (solo.handOver) {
      const hero = solo.players[0];
      renderTable(buildSoloViewState());
      if (solo.format === 'cash' && hero && hero.chips <= 0) {
        openCashReviveFlow();
      } else {
        soloScheduler.schedule(() => {
          if (solo.active && solo.handOver && !solo.tournamentOver) soloStartNewHand();
        }, 1200, 'nextHand');
      }
    } else {
      renderTable(buildSoloViewState());
      soloScheduleTurn();
    }
    showToast('⚡ 已无缝恢复上次单机牌局', 'emerald', 1800);
  }

  function startSoloSession(format, seatCount, diff) {
    clearSoloTimers();
    resetRunoutView();
    resetSoloRitState();
    resetChatState();
    clearSeatBubbles();
    clearSoloSnapshot();
    hideDramaBanner();
    winningBest5Set = new Set();
    if (settleTicker) { clearInterval(settleTicker); settleTicker = null; }
    const settleBox = $('settle-overlay');
    if (settleBox) settleBox.classList.add('hidden');
    soloPaused = false;
    soloPauseReason = null;
    if (soloScheduler.isPaused()) soloScheduler.resume();
    if (window.HoldemRevive) window.HoldemRevive.closeHard();
    hideMttFinishModal();
    if (renderer) {
      renderer.clearBurnPile();
      if (typeof renderer.clearMidAirAnimations === 'function') renderer.clearMidAirAnimations();
      renderer.setAllInSpotlight(false);
    }

    activeTransport = 'solo';
    activeFormat = format;
    solo.active = true;
    solo.format = format;
    solo.aiDifficulty = diff;
    solo.seatCount = Math.max(2, Math.min(9, seatCount));
    solo.handNumber = 0;
    solo.blindLevelIdx = 0;
    solo.sb = format === 'tournament' ? MTT_LEVELS[0].sb : 100;
    solo.bb = format === 'tournament' ? MTT_LEVELS[0].bb : 200;
    solo.ante = format === 'tournament' ? MTT_LEVELS[0].ante : 0;
    solo.dealerIdx = -1;
    solo.burnCount = 0;
    solo.ceremonyActive = false;
    solo.turnVersion++;
    solo.tournamentOver = false;
    solo.handOver = true;
    solo.nextHandAt = 0;
    solo.eliminationOrder = [];
    solo.standings = [];
    reviewSnapshots = [];

    const startChips = format === 'tournament' ? MTT_START_CHIPS : CASH_START_CHIPS;
    const heroName = getPlayerNickname();
    const aiPicks = window.HoldemRoster
      ? window.HoldemRoster.pickRandomUniqueAI([selectedAvatarId], solo.seatCount - 1)
      : [];
    solo.players = [makeSoloPlayer(0, heroName, false, startChips, null, selectedAvatarId, null)];
    for (let i = 1; i < solo.seatCount; i++) {
      const pick = aiPicks[i - 1];
      const aiName = pick ? pick.displayName : AI_NAMES[(i - 1) % AI_NAMES.length];
      const aiAv = pick ? pick.id : null;
      solo.players.push(makeSoloPlayer(i, aiName, true, startChips, diff, aiAv, aiAv));
    }

    enterTableView();
    syncSoloPauseUI();
    soloStartNewHand();
  }

  function soloNextActiveSeat(fromIdx) {
    const n = solo.players.length;
    for (let step = 1; step <= n; step++) {
      const idx = (fromIdx + step + n) % n;
      const p = solo.players[idx];
      if (p && !p.eliminated && p.chips > 0) return idx;
    }
    return 0;
  }

  function soloNextActingSeat(fromIdx) {
    const n = solo.players.length;
    for (let step = 1; step <= n; step++) {
      const idx = (fromIdx + step + n) % n;
      const p = solo.players[idx];
      if (soloCanAct(p)) return idx;
    }
    return -1;
  }

  function soloPost(p, amt, countBet = true) {
    const actual = Math.max(0, Math.min(p.chips, Math.floor(amt)));
    p.chips -= actual;
    if (countBet) p.bet += actual;
    p.totalBet += actual;
    solo.pot += actual;
    if (p.chips === 0) p.allIn = true;
    return actual;
  }

  function soloStartNewHand() {
    clearSoloTimers();
    resetRunoutView();
    resetSoloRitState();
    if (renderer) renderer.clearBurnPile();
    if (!solo.active || solo.tournamentOver) return;

    const hero = solo.players[0];

    if (solo.format === 'cash') {
      for (const p of solo.players) {
        if (p.isAI && p.chips <= 0) {
          p.chips = CASH_START_CHIPS;
          p.eliminated = false;
          p.lastAction = '自动补码';
        }
      }
      if (hero.chips <= 0) {
        hero.eliminated = true;
        hero.needsRevive = true;
        solo.handOver = true;
        solo.phase = 'waiting';
        saveSoloSnapshot();
        renderTable(buildSoloViewState());
        openCashReviveFlow();
        return;
      }
      hero.eliminated = false;
      hero.needsRevive = false;
    } else {
      const alive = solo.players.filter(p => !p.eliminated && p.chips > 0);
      if (hero.eliminated || hero.chips <= 0 || alive.length <= 1) {
        soloFinishMtt(alive[0] || null);
        return;
      }
      const nextLv = Math.min(MTT_LEVELS.length - 1, Math.floor(solo.handNumber / MTT_HANDS_PER_LEVEL));
      if (nextLv > solo.blindLevelIdx) {
        solo.blindLevelIdx = nextLv;
        const lv = MTT_LEVELS[nextLv];
        solo.sb = lv.sb;
        solo.bb = lv.bb;
        solo.ante = lv.ante;
        showToast(`⏱️ 升盲 Level ${lv.level}：${lv.sb}/${lv.bb}`, 'amber');
      }
    }

    const activeSeats = solo.players.filter(p => !p.eliminated && p.chips > 0);
    if (activeSeats.length < 2) {
      if (solo.format === 'tournament') soloFinishMtt(activeSeats[0] || null);
      return;
    }

    solo.handNumber++;
    solo.handOver = false;
    solo.phase = 'preflop';
    solo.deck = makeDeck();
    solo.community = [];
    solo.burnCount = 0;
    solo.ceremonyActive = false;
    solo.turnVersion++;
    solo.pot = 0;
    solo.currentBet = 0;
    solo.minRaise = solo.bb;
    solo.preflopRaiseCount = 0;
    solo.streetRaiseCount = 0;
    solo.preflopAggressorIdx = -1;
    solo.lastRaiserIdx = -1;
    solo.flopBetOccurred = false;
    solo.handActionLog = [];
    solo.winnerIds = [];
    solo.lastPotWon = 0;
    solo.foldWinShow = null;
    cachedEquityKey = '';

    for (const p of solo.players) {
      p.cards = [];
      p.bet = 0;
      p.totalBet = 0;
      p.folded = p.eliminated || p.chips <= 0;
      p.inCurrentHand = !p.folded;
      p.waitNextHand = false;
      p.busted = p.chips <= 0;
      p.allIn = false;
      p.acted = false;
      p.handCat = '';
      p.handLine = [];
      p._vpipDone = false;
      p._pfrDone = false;
      if (!p.folded) {
        p.lastAction = '';
        p.stats.hands++;
        // Roll per-hand preflop shove history (mirrors exploitEngine.onNewHandDecay) for fast shove-maniac detection
        if (!Array.isArray(p.stats.pfShoveHist)) p.stats.pfShoveHist = [];
        if (p.stats._pfHandOpen) {
          p.stats.pfShoveHist.push(p.stats.pfShoveCur ? 1 : 0);
          if (p.stats.pfShoveHist.length > 12) p.stats.pfShoveHist.shift();
        }
        p.stats.pfShoveCur = 0;
        p.stats._pfHandOpen = true;
      }
    }

    solo.dealerIdx = soloNextActiveSeat(solo.dealerIdx);
    const isHU = activeSeats.length === 2;
    solo.sbIdx = isHU ? solo.dealerIdx : soloNextActiveSeat(solo.dealerIdx);
    solo.bbIdx = soloNextActiveSeat(solo.sbIdx);

    if (solo.ante > 0) {
      for (const p of activeSeats) soloPost(p, solo.ante, false);
    }
    const sbP = solo.players[solo.sbIdx];
    const bbP = solo.players[solo.bbIdx];
    soloPost(sbP, solo.sb, true);
    soloPost(bbP, solo.bb, true);
    sbP.lastAction = `小盲 ${sbP.bet}`;
    bbP.lastAction = `大盲 ${bbP.bet}`;
    solo.currentBet = Math.max(sbP.bet, bbP.bet);

    for (const p of activeSeats) {
      p.cards = [solo.deck.pop(), solo.deck.pop()];
    }

    solo.turnIdx = isHU ? solo.sbIdx : soloNextActiveSeat(solo.bbIdx);
    saveSoloSnapshot();
    const viewSt = buildSoloViewState();
    renderTable(viewSt);
    if (renderer) renderer.triggerDealToSeats(activeSeats.map(p => p.id));
    soloScheduleTurn();
  }

  // Exact 2..9 player position labels matching src/ai/index.js (UTG/UTG+1/MP/LJ/HJ/CO/BTN/SB/BB)
  function soloComputePos(seatId) {
    const order = [];
    for (let o = 0; o < solo.players.length; o++) {
      const idx = (solo.dealerIdx + o) % solo.players.length;
      if (!solo.players[idx].eliminated) order.push(idx);
    }
    const n = order.length;
    const posIdx = order.indexOf(seatId);
    let pos = 'BTN';
    if (n === 2) pos = posIdx === 0 ? 'BTN' : 'BB';
    else if (n === 3) pos = ['BTN', 'SB', 'BB'][posIdx] || 'BTN';
    else if (n === 4) pos = ['BTN', 'SB', 'BB', 'CO'][posIdx] || 'CO';
    else if (n === 5) pos = ['BTN', 'SB', 'BB', 'UTG', 'CO'][posIdx] || 'CO';
    else if (n === 6) pos = ['BTN', 'SB', 'BB', 'UTG', 'HJ', 'CO'][posIdx] || 'CO';
    else if (n === 7) pos = ['BTN', 'SB', 'BB', 'UTG', 'MP', 'HJ', 'CO'][posIdx] || 'CO';
    else if (n === 8) pos = ['BTN', 'SB', 'BB', 'UTG', 'UTG+1', 'MP', 'HJ', 'CO'][posIdx] || 'CO';
    else pos = ['BTN', 'SB', 'BB', 'UTG', 'UTG+1', 'MP', 'LJ', 'HJ', 'CO'][posIdx] || 'CO';

    const rankOf = (idx) => { const k = order.indexOf(idx); return k === 0 ? n : k; };
    const myRank = rankOf(seatId);
    let behind = 0;
    let activeAfter = 0;
    for (const idx of order) {
      if (idx === seatId) continue;
      const pl = solo.players[idx];
      if (pl.folded || pl.eliminated) continue;
      if (rankOf(idx) > myRank) {
        activeAfter++;
        if (!pl.allIn) behind++;
      }
    }
    return { pos, isIP: activeAfter === 0, playersBehindToAct: behind };
  }

  const SOLO_SNAPPY_PERSONAS = new Set(['donk', 'cr7', 'theshy', 'uzi', 'r9', 's1mple']);
  const SOLO_THOUGHTFUL_PERSONAS = new Set(['harden', 'faker', 'niko', 'messi', 'maguire', 'zywoo']);

  // Mirror of src/ai/thinkTime.js (ZERO timing tells: purely public board/pot/bet complexity + jitter!)
  function computeSoloThinkDelayMs({ phase, toCall, pot, bb, chips, activeOpps, preflopRaiseCount, facingAllIn, personaId }) {
    const safeBB = Math.max(1, Number(bb) || 200);
    const safePot = Math.max(safeBB, Number(pot) || safeBB);
    const callAmt = Math.max(0, Number(toCall) || 0);
    const stack = Math.max(1, Number(chips) || safeBB * 50);
    const potBB = safePot / safeBB;
    const betRatio = callAmt / Math.max(1, safePot - callAmt);
    const isAllInDecision = !!facingAllIn || (callAmt > 0 && callAmt >= stack * 0.65);

    const u = Math.random();
    const u2 = Math.random();
    const jitter = (u + u2) * 0.5;

    let minMs = 700, maxMs = 1200, tier = 'routine_preflop';
    if (phase === 'preflop') {
      if (isAllInDecision || preflopRaiseCount >= 2 || callAmt >= safeBB * 8) {
        tier = 'critical'; minMs = 1750; maxMs = 2950;
      } else if (preflopRaiseCount >= 1 || callAmt > safeBB * 1.5) {
        tier = 'standard'; minMs = 1100; maxMs = 1880;
      }
    } else {
      const isLate = phase === 'turn' || phase === 'river';
      const isHeavy = callAmt > 0 && (betRatio >= 0.45 || callAmt >= safeBB * 10);
      const isMulti = activeOpps >= 2 && callAmt > 0;
      if (isAllInDecision || isHeavy || (isLate && potBB >= 24) || isMulti) {
        tier = 'critical'; minMs = 1800; maxMs = 3180;
      } else {
        tier = 'standard'; minMs = 1120; maxMs = 1900;
      }
    }
    let delay = minMs + (maxMs - minMs) * jitter;
    if (tier === 'critical' && u > 0.90) delay += 320 + Math.round(u2 * 220);
    if (personaId) {
      if (SOLO_SNAPPY_PERSONAS.has(personaId)) delay *= 0.88;
      else if (SOLO_THOUGHTFUL_PERSONAS.has(personaId)) delay *= (tier === 'critical' ? 1.12 : 1.07);
    }
    return Math.round(Math.max(680, Math.min(3580, delay)));
  }

  function soloScheduleTurn() {
    soloScheduler.cancelTag('ai');
    solo.aiThinkingSeatId = -1;
    pendingAiDecision = null;
    pendingAiRetry = null;
    if (!solo.active || solo.handOver || solo.turnIdx < 0 || solo.ceremonyActive || runoutView.active) return;
    const p = solo.players[solo.turnIdx];
    if (!soloCanAct(p)) {
      soloAdvanceTurnOrStreet();
      return;
    }
    solo.turnVersion++;
    const turnVer = solo.turnVersion;
    if (p.isAI) {
      solo.aiThinkingSeatId = p.id;
      renderTable(buildSoloViewState());
      // Start fast <10ms decision fetch immediately while the humanized thinking halo displays,
      // then apply decision via pause-aware soloScheduler once the humanized think pause elapses!
      soloScheduler.schedule(() => {
        if (turnVer === solo.turnVersion) soloRunAI(p.id, turnVer);
      }, 60, 'ai');
    } else {
      saveSoloSnapshot();
      captureHeroReviewSnapshot(buildSoloViewState());
      renderTable(buildSoloViewState());
    }
  }

  function soloFinalizeAiDecision(seatId, dec) {
    if (!solo.active || solo.handOver || solo.turnIdx !== seatId) return;
    solo.aiThinkingSeatId = -1;
    const p = solo.players[seatId];
    if (!p || p.folded || p.allIn) return;
    const toCall = Math.max(0, solo.currentBet - p.bet);
    const activeOpps = solo.players.filter(o => o.id !== seatId && !o.eliminated && !o.folded);
    // Bots NEVER act on a local/offline guess: without a Solver decision they simply wait and retry.
    if (!dec) { console.error('[Bot] missing Solver decision; waiting for retry'); return; }
    const finalDec = dec;
    let act = finalDec.action || (toCall === 0 ? 'check' : 'fold');
    if (act === 'fold' && toCall === 0) act = 'check'; // bots never burn a free check
    if ((act === 'raise' || act === 'allin') && solo.streetRaiseCount >= 4 && toCall > 0) {
      act = toCall >= p.chips ? 'allin' : 'call';
    }
    soloApplyAction(seatId, act, finalDec.raiseTo || 0);
  }

  async function soloRunAI(seatId, turnVer = solo.turnVersion) {
    if (!solo.active || solo.handOver || solo.turnIdx !== seatId || turnVer !== solo.turnVersion) return;
    if (soloPaused) {
      pendingAiRetry = { seatId, turnVer };
      return;
    }
    const p = solo.players[seatId];
    if (!p || p.folded || p.allIn) return;

    const thinkStartedAt = Date.now();
    const toCall = Math.max(0, solo.currentBet - p.bet);
    const activeOpps = solo.players.filter(o => o.id !== seatId && !o.eliminated && !o.folded);
    const facingAllIn = activeOpps.some(o => o.allIn && o.bet >= solo.currentBet && toCall > 0);
    const seatedAlive = solo.players.filter(o => !o.eliminated && (o.chips > 0 || o.totalBet > 0)).length;
    const posInfo = soloComputePos(seatId);
    const maxOpp = activeOpps.length ? Math.max(...activeOpps.map(o => o.chips + o.bet)) : (p.chips + p.bet);
    const effStackBB = Math.min(p.chips + p.bet, maxOpp) / Math.max(1, solo.bb);
    const primaryOpp = activeOpps.find(o => o.id === solo.lastRaiserIdx) || activeOpps[0] || null;

    const styleMod = p.aiDifficulty === 'rookie'
      ? { openMod: -0.06, bluffMod: -0.08, callMod: 0.06, valMod: -0.04 }
      : (p.aiDifficulty === 'pro' ? { openMod: -0.01, bluffMod: -0.02, callMod: 0.01, valMod: 0 } : null);

    const limpersInPot = solo.phase === 'preflop' && solo.preflopRaiseCount === 0
      ? solo.players.filter(o => !o.eliminated && !o.folded && o.id !== seatId && o.acted && o.bet >= solo.bb).length
      : 0;

    let dec = null;
    let suggestedThinkMs = 0;
    let fetchFailed = false;
    try {
      const resp = await fetch('/api/ai-decision', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phase: solo.phase,
          community: solo.community,
          holeCards: p.cards,
          toCall,
          pot: solo.pot,
          bb: solo.bb,
          chips: p.chips,
          bet: p.bet,
          minRaise: solo.minRaise,
          tableSize: seatedAlive,
          activeOpps: activeOpps.length,
          facingAllIn,
          pos: posInfo.pos,
          isIP: posInfo.isIP,
          playersBehindToAct: posInfo.playersBehindToAct,
          isPFA: solo.preflopAggressorIdx === seatId,
          is3BetPot: solo.preflopRaiseCount >= 2,
          preflopRaiseCount: solo.preflopRaiseCount,
          effStackBB,
          isTournament: solo.format === 'tournament',
          primaryOppStats: p.aiDifficulty === 'rookie' ? null : (primaryOpp ? primaryOpp.stats : null),
          styleMod,
          personaId: p.personaId || (p.isAI ? p.avatar : null),
          tiltLevel: p.tiltHandsLeft || 0,
          limpersInPot,
          heroId: seatId,
          primaryOppId: primaryOpp ? primaryOpp.id : null,
          activeOppIds: activeOpps.map(o => o.id),
          handActionLog: solo.handActionLog,
          oppActionLine: primaryOpp ? primaryOpp.handLine : [],
          flopCheckedThrough: !solo.flopBetOccurred
        })
      });
      if (resp.ok) {
        const data = await resp.json();
        if (data && data.ok && data.decision) {
          dec = data.decision;
          if (Number(data.suggestedThinkMs) > 0) suggestedThinkMs = Number(data.suggestedThinkMs);
        }
      }
    } catch (err) {
      fetchFailed = true;
      console.error('[Bot] Solver fetch error:', err);
    }

    if (!solo.active || solo.handOver || solo.turnIdx !== seatId || turnVer !== solo.turnVersion) return;

    // Solver request failed: log loudly and re-ask the Solver (no offline/weak fallback strategy!)
    if (!dec) {
      console.error('[Bot] /api/ai-decision failed; retrying Solver in 1.5s');
      if (soloPaused) { pendingAiRetry = { seatId, turnVer }; return; }
      soloScheduler.schedule(() => {
        if (solo.active && !solo.handOver && solo.turnIdx === seatId && turnVer === solo.turnVersion) soloRunAI(seatId, turnVer);
      }, 1500, 'ai');
      return;
    }

    // If user switched to background while fetch was in-flight: buffer result (or mark retry) — NEVER act in background!
    if (soloPaused) {
      if (fetchFailed && !dec) pendingAiRetry = { seatId, turnVer };
      else pendingAiDecision = { seatId, turnVer, dec };
      return;
    }

    const targetThinkMs = suggestedThinkMs || computeSoloThinkDelayMs({
      phase: solo.phase,
      toCall,
      pot: solo.pot,
      bb: solo.bb,
      chips: p.chips,
      activeOpps: activeOpps.length,
      preflopRaiseCount: solo.preflopRaiseCount,
      facingAllIn,
      personaId: p.personaId || p.avatar
    });
    const elapsed = Date.now() - thinkStartedAt;
    const remaining = Math.max(120, targetThinkMs - elapsed);

    soloScheduler.schedule(() => {
      if (!solo.active || solo.handOver || solo.turnIdx !== seatId || turnVer !== solo.turnVersion) return;
      soloFinalizeAiDecision(seatId, dec);
    }, remaining, 'ai');
  }

  function soloApplyAction(seatId, rawAct, rawRaiseTo = 0) {
    if (!solo.active || solo.handOver || solo.turnIdx !== seatId) return;
    solo.aiThinkingSeatId = -1;
    const p = solo.players[seatId];
    if (!soloCanAct(p) || !['fold', 'check', 'call', 'raise', 'allin'].includes(rawAct)) return;

    const toCall = Math.max(0, solo.currentBet - p.bet);
    const potBefore = Math.max(solo.bb, solo.pot);
    // An explicit 'fold' is ALWAYS a real fold (never rewritten to 'check', even when toCall === 0)
    let act = rawAct;
    if (act === 'check' && toCall > 0) act = 'call';

    let putAmt = 0;
    if (act === 'fold') {
      p.folded = true;
      p.acted = true;
      p.lastAction = '弃牌';
      if (solo.phase !== 'preflop') {
        p.stats.postFacedBet++;
        p.stats.postFoldedToBet++;
        if (solo.phase === 'flop') { p.stats.facedFlopCbet++; p.stats.foldedToFlopCbet++; }
      }
      if (renderer) renderer.triggerFold(seatId);
    } else if (act === 'check') {
      p.acted = true;
      p.lastAction = '过牌';
      if (solo.phase !== 'preflop') p.handLine.push(`${solo.phase[0].toUpperCase()}:X`);
      if (window.HoldemAudio) window.HoldemAudio.checkTap();
    } else if (act === 'call') {
      putAmt = soloPost(p, toCall, true);
      p.acted = true;
      p.lastAction = p.allIn ? `全下 ${fmtNum(p.bet)}` : `跟注 ${fmtNum(putAmt)}`;
      if (solo.phase === 'preflop' && !p._vpipDone) { p._vpipDone = true; p.stats.vpip++; }
      if (solo.phase !== 'preflop') {
        p.stats.postFacedBet++;
        p.stats.postCalls++;
        p.handLine.push(`${solo.phase[0].toUpperCase()}:C`);
      }
      if (renderer) renderer.triggerBetChips(seatId, putAmt);
      if (window.HoldemAudio) window.HoldemAudio.playBet(putAmt, potBefore, p.allIn);
    } else if (act === 'raise' || act === 'allin') {
      const maxTotal = p.bet + p.chips;
      const minLegal = Math.min(maxTotal, solo.currentBet + Math.max(solo.bb, solo.minRaise));
      const isFullJam = act === 'allin' || (Number(rawRaiseTo) >= maxTotal && maxTotal > 0);
      const target = isFullJam
        ? maxTotal
        : Math.min(maxTotal, Math.max(minLegal, roundToStep(rawRaiseTo || minLegal, solo.bb)));
      const putRequest = isFullJam ? p.chips : Math.max(0, target - p.bet);
      putAmt = soloPost(p, putRequest, true);
      p.acted = true;
      if (p.chips <= 0) { p.chips = 0; p.allIn = true; }
      if (p.allIn) act = 'allin';

      if (solo.phase === 'preflop') {
        if (!p._vpipDone) { p._vpipDone = true; p.stats.vpip++; }
        if (p.bet > solo.currentBet && !p._pfrDone) { p._pfrDone = true; p.stats.pfr++; }
        if (p.allIn) { p.stats.pfShoves++; if (putAmt >= solo.bb * 2.5 && p.bet > solo.currentBet) p.stats.pfShoveCur = 1; }
      } else {
        if (toCall > 0) p.stats.postFacedBet++;
        p.stats.postBets++;
        if (putAmt >= potBefore * 1.15) p.stats.postOverbets++;
        if (solo.phase === 'river') { p.stats.riverOpp++; p.stats.riverBets++; }
        p.handLine.push(putAmt >= potBefore * 0.9 ? `${solo.phase[0].toUpperCase()}:OB` : `${solo.phase[0].toUpperCase()}:B`);
      }

      if (p.bet > solo.currentBet) {
        const delta = p.bet - solo.currentBet;
        if (delta >= solo.minRaise) solo.minRaise = delta;
        solo.currentBet = p.bet;
        solo.lastRaiserIdx = seatId;
        solo.streetRaiseCount++;
        if (solo.phase === 'preflop') {
          solo.preflopRaiseCount++;
          solo.preflopAggressorIdx = seatId;
        }
        for (const o of solo.players) {
          if (o.id !== seatId && !o.folded && !o.allIn && !o.eliminated) o.acted = false;
        }
      }
      p.lastAction = p.allIn ? `全下 ${fmtNum(p.bet)}` : (toCall === 0 ? `下注 ${fmtNum(putAmt)}` : `加注 ${fmtNum(p.bet)}`);
      if (renderer) renderer.triggerBetChips(seatId, putAmt);
      if (window.HoldemAudio) window.HoldemAudio.playBet(putAmt, potBefore, p.allIn);
    }

    if (seatId === 0 && reviewSnapshots.length > 0) {
      const latest = reviewSnapshots[0];
      if (!latest.userAction) latest.userAction = act;
    }
    if (solo.phase === 'flop' && (act === 'raise' || act === 'allin')) solo.flopBetOccurred = true;
    if (act !== 'fold') {
      const actPos = soloComputePos(seatId).pos;
      solo.handActionLog.push({
        seatId,
        phase: solo.phase,
        pos: actPos,
        action: act,
        raiseCount: solo.preflopRaiseCount,
        betBB: Number((p.bet / Math.max(1, solo.bb)).toFixed(2)),
        betRatio: Number((putAmt / potBefore).toFixed(3)),
        isRaise: toCall > 0 && (act === 'raise' || act === 'allin'),
        commLen: solo.community.length
      });
      if (solo.handActionLog.length > 48) solo.handActionLog.shift();
    }

    soloAdvanceTurnOrStreet();
  }

  function soloCanOfferRit(contenders) {
    if (solo.community.length >= 5) return false;
    if (!contenders || contenders.length < 2) return false;
    if (!contenders.some(p => p.id === 0)) return false;
    if (contenders.length === 2) return true;
    const baseBet = contenders[0].totalBet;
    return contenders.every(p => p.totalBet === baseBet);
  }

  function soloLocalFallbackRitDecision(p, myEq, heroChoseTwice) {
    const potBB = solo.pot / Math.max(1, solo.bb);
    let prob = 0.58;
    if (potBB >= 50) prob += 0.16;
    else if (potBB < 20) prob -= 0.18;
    if (myEq >= 0.38 && myEq <= 0.62) prob += 0.10;
    else if (myEq <= 0.28 && solo.format === 'tournament') prob -= 0.14;
    if (heroChoseTwice) prob += 0.10;
    const ch = window.HoldemRoster ? window.HoldemRoster.getCharacterById(p.personaId || p.avatar) : null;
    if (ch && ['aggro_tempo', 'loose_tricky'].includes(ch.persona)) prob -= 0.12;
    else if (ch && ['balanced', 'tight_value', 'iron_defense', 'finals_choke'].includes(ch.persona)) prob += 0.10;
    prob = Math.max(0.08, Math.min(0.95, prob));
    const runTwice = Math.random() < prob;
    return {
      runTwice,
      reason: runTwice ? (potBB >= 40 ? '大底池稳一点，跑两次！' : '行，跑两次降波动！') : '跑一次，一把定胜负！'
    };
  }

  function soloResolveRitVote(chosenMode) {
    if (!soloRitState || !soloRitState.active) return;
    const mode = chosenMode === 'twice' ? 'twice' : 'once';
    soloRitState.active = false;
    soloRitState = null;
    soloScheduler.cancelTag('rit');
    if (el.ritVoteBar) el.ritVoteBar.classList.add('hidden');
    soloStartAllInRunout(mode);
  }

  function soloApplyRitVote(seatId, choice, reason = '') {
    if (!soloRitState || !soloRitState.active) return;
    if (!soloRitState.eligibleSeatIds.includes(seatId)) return;
    if (soloRitState.votes[seatId]) return;
    const norm = choice === 'twice' ? 'twice' : 'once';
    soloRitState.votes[seatId] = norm;
    if (reason) soloRitState.reasons[seatId] = reason;

    const pl = solo.players[seatId];
    if (pl && pl.isAI && reason) {
      pushChatEntry({ seatId: pl.id, name: pl.name, text: reason, isAI: true, kind: 'rit' }, true);
    }
    renderTable(buildSoloViewState());

    if (norm === 'once') {
      soloScheduler.cancelTag('rit');
      soloScheduler.schedule(() => soloResolveRitVote('once'), 260, 'rit');
      return;
    }
    const allAgreed = soloRitState.eligibleSeatIds.every(id => soloRitState.votes[id] === 'twice');
    if (allAgreed) {
      soloScheduler.cancelTag('rit');
      soloScheduler.schedule(() => soloResolveRitVote('twice'), 240, 'rit');
    }
  }

  function soloSubmitRitVote(choice) {
    if (!soloRitState || !soloRitState.active) return;
    const norm = choice === 'twice' ? 'twice' : 'once';
    soloApplyRitVote(0, norm);
  }

  function soloStartRitVote(contenders) {
    solo.ceremonyActive = true;
    solo.phase = 'rit_vote';
    solo.turnIdx = -1;
    solo.turnVersion++;
    soloScheduler.cancelTag('rit');

    const equities = window.HoldemOuts
      ? window.HoldemOuts.computeShowdownEquities(contenders, solo.community)
      : {};
    const eligibleSeatIds = contenders.map(p => p.id);
    const voteHandNum = solo.handNumber;

    soloRitState = {
      active: true,
      handNumber: voteHandNum,
      eligibleSeatIds,
      votes: {},
      reasons: {},
      deadline: Date.now() + 7000,
      contenders,
      equities
    };

    if (renderer) renderer.setAllInSpotlight(true);
    showDramaBanner('🔥 ALL-IN！请选择 跑一次 或 跑两次');
    renderTable(buildSoloViewState());

    // Pause-aware 7s timeout -> default to 'once'
    soloScheduler.schedule(() => {
      if (!soloRitState || !soloRitState.active || soloRitState.handNumber !== voteHandNum) return;
      soloResolveRitVote('once');
    }, 7000, 'rit');

    // Staggered smart AI RIT votes via /api/rit-decision (with fast local fallback)
    const aiContenders = contenders.filter(p => p.isAI);
    const maxBet = Math.max(...contenders.map(p => p.totalBet || 0), solo.bb);
    const effStackBB = maxBet / Math.max(1, solo.bb);
    const potBB = solo.pot / Math.max(1, solo.bb);

    aiContenders.forEach((aiP, idx) => {
      soloScheduler.schedule(async () => {
        if (!soloRitState || !soloRitState.active || soloRitState.handNumber !== voteHandNum) return;
        if (soloRitState.votes[aiP.id]) return;
        const eqObj = equities[aiP.id];
        const myEquity = eqObj ? (eqObj.pct / 100) : 0.5;
        const heroChoseTwice = soloRitState.votes[0] === 'twice';
        let dec = null;
        try {
          const resp = await fetch('/api/rit-decision', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              personaId: aiP.personaId || aiP.avatar,
              potBB,
              effStackBB,
              investedRatio: (aiP.totalBet || 0) / Math.max(1, (aiP.chips || 0) + (aiP.totalBet || 0)),
              equity: myEquity,
              isTournament: solo.format === 'tournament',
              heroAlreadyAgreed: heroChoseTwice,
              activeOpps: Math.max(1, contenders.length - 1)
            })
          });
          if (resp.ok) {
            const data = await resp.json();
            if (data && data.ok && data.decision) dec = data.decision;
          }
        } catch (_) {}
        if (!dec) dec = soloLocalFallbackRitDecision(aiP, myEquity, heroChoseTwice);
        if (!soloRitState || !soloRitState.active || soloRitState.handNumber !== voteHandNum) return;
        soloApplyRitVote(aiP.id, dec.runTwice ? 'twice' : 'once', dec.reason || '');
      }, 650 + idx * 340, 'rit');
    });
  }

  function soloDealOneBoardFromDeck(prefix) {
    const board = prefix.slice();
    const dealtAndBurned = [];
    if (board.length === 0) {
      if (solo.deck.length > 3) { const b = solo.deck.pop(); solo.burnCount++; dealtAndBurned.push(b); }
      const f = [solo.deck.pop(), solo.deck.pop(), solo.deck.pop()];
      board.push(...f);
      dealtAndBurned.push(...f);
    }
    if (board.length === 3) {
      if (solo.deck.length > 1) { const b = solo.deck.pop(); solo.burnCount++; dealtAndBurned.push(b); }
      const t = solo.deck.pop();
      board.push(t);
      dealtAndBurned.push(t);
    }
    if (board.length === 4) {
      if (solo.deck.length > 1) { const b = solo.deck.pop(); solo.burnCount++; dealtAndBurned.push(b); }
      const r = solo.deck.pop();
      board.push(r);
      dealtAndBurned.push(r);
    }
    return { board, dealtAndBurned };
  }

  function soloPickBoardWinnerNames(contenders, board) {
    if (!window.HoldemOuts || !contenders.length || !board || board.length < 5) return '';
    let best = -1;
    let names = [];
    for (const p of contenders) {
      const ev = window.HoldemOuts.evaluateHand(p.cards, board);
      if (ev.score > best) { best = ev.score; names = [p.name]; }
      else if (ev.score === best) names.push(p.name);
    }
    return names.join('/');
  }

  function soloStartAllInRunout(ritMode = null) {
    const contenders = solo.players.filter(p => !p.eliminated && !p.folded);
    if (ritMode === null && soloCanOfferRit(contenders)) {
      soloStartRitVote(contenders);
      return;
    }
    const mode = ritMode === 'twice' ? 'twice' : 'once';

    solo.ceremonyActive = true;
    solo.turnIdx = -1;
    solo.turnVersion++;
    const startLen = solo.community.length;
    const startBurnCount = solo.burnCount || 0;
    const prefix = solo.community.slice();

    // Real deck burn before every missing street, strict non-replacement across Board 1 & Board 2 (max 34 <= 52 cards!)
    const run1 = soloDealOneBoardFromDeck(prefix);
    const fullComm = run1.board;
    let fullComm2 = null;
    let board1DeadCards = [];
    let board1WinnerNames = '';
    let board2WinnerNames = '';

    if (mode === 'twice') {
      board1DeadCards = run1.dealtAndBurned.slice();
      const run2 = soloDealOneBoardFromDeck(prefix);
      fullComm2 = run2.board;
      board1WinnerNames = soloPickBoardWinnerNames(contenders, fullComm);
      board2WinnerNames = soloPickBoardWinnerNames(contenders, fullComm2);
    }

    playAllInRunout({
      transport: 'solo',
      handNumber: solo.handNumber,
      startLen,
      startBurnCount,
      fullComm,
      ritMode: mode,
      fullComm2,
      board1DeadCards,
      board1WinnerNames,
      board2WinnerNames,
      contenders,
      potDisplay: solo.pot,
      onComplete: ({ suckoutHappened }) => {
        solo.community = fullComm.slice();
        solo.phase = 'showdown';
        solo.ceremonyActive = false;
        soloConcludeHand(suckoutHappened, mode === 'twice' ? { ritMode: 'twice', board1: fullComm, board2: fullComm2 } : null);
      }
    });
    saveSoloSnapshot();
  }

  function soloAdvanceTurnOrStreet() {
    const alive = solo.players.filter(p => !p.eliminated && !p.folded);
    if (alive.length <= 1) {
      soloConcludeHand(false);
      return;
    }
    const canAct = alive.filter(p => !p.allIn);
    const streetDone = canAct.length === 0 || canAct.every(p => p.acted && p.bet === solo.currentBet);
    if (streetDone) {
      if (canAct.length <= 1 && solo.phase !== 'river') {
        soloStartAllInRunout();
        return;
      }
      soloAdvanceStreet();
      return;
    }
    const nextIdx = soloNextActingSeat(solo.turnIdx);
    if (nextIdx === -1) {
      soloAdvanceStreet();
      return;
    }
    solo.turnIdx = nextIdx;
    renderTable(buildSoloViewState());
    soloScheduleTurn();
  }

  function soloAdvanceStreet() {
    for (const p of solo.players) {
      p.bet = 0;
      p.acted = false;
      if (!p.folded && !p.eliminated) p.lastAction = '';
    }
    solo.currentBet = 0;
    solo.minRaise = solo.bb;
    solo.streetRaiseCount = 0;
    cachedEquityKey = '';

    let dealSlots = [];
    let nextPhase = '';
    let newCards = [];
    if (solo.phase === 'preflop') {
      nextPhase = 'flop';
      if (solo.deck.length > 3) { solo.deck.pop(); solo.burnCount++; }
      newCards = [solo.deck.pop(), solo.deck.pop(), solo.deck.pop()];
      dealSlots = [0, 1, 2];
    } else if (solo.phase === 'flop') {
      nextPhase = 'turn';
      if (solo.deck.length > 1) { solo.deck.pop(); solo.burnCount++; }
      newCards = [solo.deck.pop()];
      dealSlots = [3];
    } else if (solo.phase === 'turn') {
      nextPhase = 'river';
      if (solo.deck.length > 1) { solo.deck.pop(); solo.burnCount++; }
      newCards = [solo.deck.pop()];
      dealSlots = [4];
    } else {
      soloConcludeHand(false);
      return;
    }

    // Official Snappy Casino Deal Ceremony (~0.52s total): Eggplant Dealer Tap -> Burn Card -> Deal Street!
    const burnSlotIdx = Math.max(0, Math.min(2, solo.burnCount - 1));
    armSoloCeremonyLock(1500);
    solo.turnIdx = -1;
    solo.turnVersion++;
    soloScheduler.cancelTag('ceremony');
    renderTable(buildSoloViewState());

    if (renderer) renderer.triggerDealerTap();

    soloScheduler.schedule(() => {
      if (!solo.active || solo.handOver) { forceUnlockDealingLocks(); return; }
      if (renderer) renderer.triggerBurnCard(burnSlotIdx);
    }, 240, 'ceremony');

    soloScheduler.schedule(() => {
      try {
        if (!solo.active || solo.handOver) return;
        solo.phase = nextPhase;
        solo.community.push(...newCards);
        forceUnlockDealingLocks();
        if (renderer && dealSlots.length) renderer.triggerDealCommunity(dealSlots);

        solo.turnIdx = soloNextActingSeat(solo.dealerIdx);
        if (solo.turnIdx === -1) {
          if (solo.community.length < 5) {
            soloStartAllInRunout();
          } else {
            solo.phase = 'showdown';
            soloConcludeHand(false);
          }
          return;
        }
        saveSoloSnapshot();
        renderTable(buildSoloViewState());
        soloScheduleTurn();
      } finally {
        if (!runoutView.active && !(soloRitState && soloRitState.active)) {
          forceUnlockDealingLocks();
        }
      }
    }, 450, 'ceremony');
  }

  function soloDistributeLayerForBoard(elig, layerPot, scores, wonMap) {
    if (!elig.length || layerPot <= 0) return [];
    let best = -1;
    for (const p of elig) if (scores.get(p.id) > best) best = scores.get(p.id);
    const wsList = elig.filter(p => scores.get(p.id) === best);
    const share = Math.floor(layerPot / wsList.length);
    for (const w of wsList) {
      w.chips += share;
      wonMap.set(w.id, (wonMap.get(w.id) || 0) + share);
    }
    const rem = layerPot - share * wsList.length;
    if (rem > 0) {
      wsList[0].chips += rem;
      wonMap.set(wsList[0].id, (wonMap.get(wsList[0].id) || 0) + rem);
    }
    return wsList.map(w => w.id);
  }

  function soloConcludeHand(fromSuckout = false, ritSettlement = null) {
    clearSoloTimers();
    solo.ceremonyActive = false;
    solo.handOver = true;
    solo.turnIdx = -1;
    solo.turnVersion++;
    const wasAllInRunout = runoutView.active;
    const isRitTwice = !!(ritSettlement && ritSettlement.ritMode === 'twice' && Array.isArray(ritSettlement.board2) && ritSettlement.board2.length === 5);
    const survivors = solo.players.filter(p => !p.eliminated && !p.folded);
    solo.winnerIds = [];
    solo.lastPotWon = solo.pot;

    function soloBuildConservedSidePots(surv) {
      const layers = [...new Set(solo.players.filter(p => p.totalBet > 0).map(p => p.totalBet))].sort((a, b) => a - b);
      let prev = 0;
      const validLayers = [];
      let totalRefunded = 0;
      let accounted = 0;
      for (const cap of layers) {
        let lp = 0;
        const contributors = [];
        for (const p of solo.players) {
          const contrib = Math.max(0, Math.min(p.totalBet, cap) - prev);
          if (contrib > 0) { lp += contrib; contributors.push(p); }
        }
        prev = cap;
        if (lp <= 0) continue;
        accounted += lp;
        const elig = surv.filter(p => p.totalBet >= cap);
        if (elig.length > 0) {
          validLayers.push({ cap, amount: lp, elig });
        } else if (contributors.length === 1) {
          // Sole uncalled excess bet -> return directly to the sole contributor
          contributors[0].chips += lp;
          totalRefunded += lp;
        } else if (validLayers.length > 0) {
          // Dead money from multiple folded players -> attach to highest live side pot
          validLayers[validLayers.length - 1].amount += lp;
        } else if (surv.length > 0) {
          const maxSurvCap = Math.max(...surv.map(p => p.totalBet));
          validLayers.push({ cap: maxSurvCap, amount: lp, elig: surv.filter(p => p.totalBet >= maxSurvCap) });
        }
      }
      if (solo.pot > accounted) {
        const extra = solo.pot - accounted;
        if (validLayers.length > 0) validLayers[0].amount += extra;
        else if (surv.length > 0) validLayers.push({ cap: 0, amount: extra, elig: surv });
      }
      return { validLayers, totalRefunded };
    }

    const wonMap = new Map();
    let soloTotalRefunded = 0;
    if (survivors.length === 1) {
      survivors[0].chips += solo.pot;
      survivors[0].lastAction = `赢 +${fmtNum(solo.pot)}`;
      solo.winnerIds = [survivors[0].id];
      wonMap.set(survivors[0].id, solo.pot);
    } else if (isRitTwice) {
      solo.phase = 'showdown';
      const scores1 = new Map();
      const scores2 = new Map();
      for (const p of survivors) {
        const ev1 = window.HoldemOuts.evaluateHand(p.cards, ritSettlement.board1);
        const ev2 = window.HoldemOuts.evaluateHand(p.cards, ritSettlement.board2);
        scores1.set(p.id, ev1.score);
        scores2.set(p.id, ev2.score);
        p.handCat = `${ev1.catName}/${ev2.catName}`;
      }
      const b1WinSet = new Set();
      const b2WinSet = new Set();
      const built = soloBuildConservedSidePots(survivors);
      soloTotalRefunded = built.totalRefunded;
      for (const lp of built.validLayers) {
        // Strict chip conservation: odd chip goes to Board 1 winner!
        const pot1 = Math.ceil(lp.amount / 2);
        const pot2 = lp.amount - pot1;
        const w1 = soloDistributeLayerForBoard(lp.elig, pot1, scores1, wonMap);
        const w2 = soloDistributeLayerForBoard(lp.elig, pot2, scores2, wonMap);
        w1.forEach(id => b1WinSet.add(id));
        w2.forEach(id => b2WinSet.add(id));
      }
      for (const [id, amt] of wonMap.entries()) {
        if (amt > 0) {
          solo.winnerIds.push(id);
          const pl = solo.players[id];
          pl.lastAction = `赢 +${fmtNum(amt)}`;
        }
      }
      const b1Arr = [...b1WinSet];
      const b2Arr = [...b2WinSet];
      const sameSingleWinner = b1Arr.length === 1 && b2Arr.length === 1 && b1Arr[0] === b2Arr[0];
      if (sameSingleWinner) {
        const wp = solo.players[b1Arr[0]];
        showDramaBanner(`🏆 双杀全收！${wp ? wp.name : ''} 通吃底池 +${fmtNum(solo.lastPotWon)}`, 'winner');
      } else {
        showDramaBanner(`⚖️ 平分底池（各赢一道） · 共 ${fmtNum(solo.lastPotWon)}`, 'winner');
      }
    } else {
      solo.phase = 'showdown';
      const scores = new Map();
      for (const p of survivors) {
        const ev = window.HoldemOuts.evaluateHand(p.cards, solo.community);
        scores.set(p.id, ev.score);
        p.handCat = ev.catName;
      }
      const built = soloBuildConservedSidePots(survivors);
      soloTotalRefunded = built.totalRefunded;
      for (const lp of built.validLayers) {
        soloDistributeLayerForBoard(lp.elig, lp.amount, scores, wonMap);
      }
      for (const [id, amt] of wonMap.entries()) {
        if (amt > 0) {
          solo.winnerIds.push(id);
          const pl = solo.players[id];
          pl.lastAction = `${pl.handCat} +${fmtNum(amt)}`;
        }
      }
      applyBest5HighlightForWinners(solo.players, solo.winnerIds, solo.community);
      if (wasAllInRunout && solo.winnerIds.length > 0) {
        const wp = solo.players[solo.winnerIds[0]];
        if (wp) {
          const msg = fromSuckout
            ? `⚡ 河杀逆转！${wp.name} ${wp.handCat}赢池！`
            : `🏆 ${wp.name} · ${wp.handCat} 赢池 +${fmtNum(solo.lastPotWon)}`;
          showDramaBanner(msg, fromSuckout ? 'suckout' : 'winner');
        }
      }
    }

    // Strict total-pot conservation invariant: distributed + refunded MUST equal solo.pot
    let soloDistributed = soloTotalRefunded;
    for (const amt of wonMap.values()) soloDistributed += amt;
    if (solo.pot > soloDistributed && survivors.length > 0) {
      const leak = solo.pot - soloDistributed;
      const fallbackWinner = (solo.winnerIds.length > 0 && solo.players[solo.winnerIds[0]]) ? solo.players[solo.winnerIds[0]] : survivors[0];
      fallbackWinner.chips += leak;
      wonMap.set(fallbackWinner.id, (wonMap.get(fallbackWinner.id) || 0) + leak);
      if (!solo.winnerIds.includes(fallbackWinner.id)) solo.winnerIds.push(fallbackWinner.id);
    }

    // Isolated per-AI-seat mild tilt lifecycle (only for tiltProne personas)
    for (const p of solo.players) {
      if (!p.isAI) continue;
      if (p.tiltHandsLeft > 0) p.tiltHandsLeft = Math.max(0, p.tiltHandsLeft - 1);
      const ch = window.HoldemRoster ? window.HoldemRoster.getCharacterById(p.personaId || p.avatar) : null;
      if (ch && ch.aiBias && ch.aiBias.tiltProne) {
        const wonAmt = wonMap.get(p.id) || 0;
        const invested = p.totalBet || 0;
        const netLoss = invested - wonAmt;
        const bigPotLoss = netLoss >= solo.bb * 15;
        const pushedOffPot = p.folded && invested >= solo.bb * 12 && solo.community.length >= 3;
        const failedCatch = !p.folded && wonAmt === 0 && invested >= solo.bb * 10 && solo.phase === 'showdown';
        if (bigPotLoss || pushedOffPot || failedCatch) {
          p.tiltHandsLeft = bigPotLoss ? 2 : 1;
        }
      }
    }

    // Occasional lively Solo AI table chatter on big win or river suckout
    if (fromSuckout) {
      maybeTriggerSoloAiChat('suckout');
    } else if (solo.lastPotWon >= solo.bb * 18 && solo.winnerIds.length) {
      const aiWinner = solo.winnerIds.find(id => solo.players[id] && solo.players[id].isAI);
      if (aiWinner !== undefined) maybeTriggerSoloAiChat('bigWin', aiWinner);
    }

    runoutView.active = false;
    if (renderer) renderer.triggerPotSweep(solo.winnerIds, solo.lastPotWon);
    solo.pot = 0;
    for (const p of solo.players) p.bet = 0;

    const soloWentShowdown = survivors.length > 1;
    const hero = solo.players[0];
    solo.foldWinShow = null;
    if (solo.format === 'cash') {
      for (const p of solo.players) {
        if (p.isAI && p.chips <= 0) {
          p.chips = 0;
          p.busted = true;
          p.lastAction = '筹码归零';
        }
      }
      if (hero.chips <= 0) {
        hero.chips = 0;
        hero.eliminated = true;
        hero.needsRevive = true;
        hero.busted = true;
        hero.lastAction = '待复活';
        // Let the player clearly see the river showdown cards, winner hand & gold highlight before popping revive!
        const bustReviveDelayMs = soloWentShowdown ? SHOWDOWN_HOLD_MS : 1200;
        solo.nextHandAt = Date.now() + bustReviveDelayMs;
        saveSoloSnapshot();
        renderTable(buildSoloViewState());
        soloScheduler.schedule(() => {
          if (solo.active && solo.format === 'cash' && hero.chips <= 0) openCashReviveFlow();
        }, bustReviveDelayMs, 'nextHand');
        return;
      }
    } else {
      const newlyOut = solo.players.filter(p => !p.eliminated && p.chips <= 0);
      const aliveRem = solo.players.filter(p => !p.eliminated && p.chips > 0).length;
      newlyOut.forEach((p, idx) => {
        p.chips = 0;
        p.eliminated = true;
        p.busted = true;
        p.finishRank = aliveRem + newlyOut.length - idx;
        p.lastAction = `第${p.finishRank}名`;
        solo.eliminationOrder.push(p);
      });
      const survivorsLeft = solo.players.filter(p => !p.eliminated && p.chips > 0);
      if (hero.eliminated || hero.chips <= 0 || survivorsLeft.length <= 1) {
        const mttFinishDelayMs = soloWentShowdown ? SHOWDOWN_HOLD_MS : 1200;
        solo.nextHandAt = Date.now() + mttFinishDelayMs;
        renderTable(buildSoloViewState());
        soloScheduler.schedule(() => soloFinishMtt(survivorsLeft[0] || null), mttFinishDelayMs, 'nextHand');
        return;
      }
    }

    // Fold-win optional Show Cards (Hero gets 4s chooser; AI occasionally shows 1-2 cards for table personality!)
    let soloFoldHoldMs = FOLD_WIN_HOLD_MS;
    if (!soloWentShowdown && survivors.length === 1) {
      const fw = survivors[0];
      const hasTwo = Array.isArray(fw.cards) && fw.cards.length === 2;
      if (fw.id === 0 && hasTwo) {
        solo.foldWinShow = {
          active: true,
          winnerId: 0,
          mode: null,
          revealedIndices: [],
          expiresAt: Date.now() + 4000
        };
        soloFoldHoldMs = 4200;
      } else if (fw.isAI && hasTwo) {
        const flashy = new Set(['neymar', 'donk', 'cr7', 'theshy', 'uzi']);
        const chance = flashy.has(fw.personaId || fw.avatar) ? 0.26 : 0.16;
        if (Math.random() < chance) {
          const rPick = Math.random();
          const mode = rPick < 0.42 ? 'both' : (rPick < 0.71 ? 'left' : 'right');
          const revealedIndices = mode === 'both' ? [0, 1] : (mode === 'left' ? [0] : [1]);
          solo.foldWinShow = {
            active: false,
            winnerId: fw.id,
            mode,
            revealedIndices,
            expiresAt: 0
          };
          fw.lastAction = mode === 'both' ? '亮出底牌' : '亮出 1 张';
          soloFoldHoldMs = 3000;
        }
      }
    }

    const soloHoldMs = soloWentShowdown ? SHOWDOWN_HOLD_MS : soloFoldHoldMs;
    solo.nextHandAt = Date.now() + soloHoldMs;
    saveSoloSnapshot();
    renderTable(buildSoloViewState());
    soloScheduler.schedule(() => {
      if (solo.active && solo.handOver && !solo.tournamentOver && hero.chips > 0) {
        soloStartNewHand();
      }
    }, soloHoldMs, 'nextHand');
  }

  function soloHandleWinnerShowCards(rawMode) {
    if (!solo.active || !solo.handOver || solo.tournamentOver) return;
    const fws = solo.foldWinShow;
    if (!fws || !fws.active || fws.winnerId !== 0) return;
    const mode = String(rawMode || '').toLowerCase();
    if (!['both', 'left', 'right', 'muck'].includes(mode)) return;

    soloScheduler.cancelTag('nextHand');
    fws.active = false;
    fws.mode = mode;
    fws.expiresAt = 0;
    const hero = solo.players[0];

    if (mode === 'muck') {
      fws.revealedIndices = [];
      const delay = 500;
      solo.nextHandAt = Date.now() + delay;
      renderTable(buildSoloViewState());
      soloScheduler.schedule(() => {
        if (solo.active && solo.handOver && !solo.tournamentOver && hero && hero.chips > 0) soloStartNewHand();
      }, delay, 'nextHand');
      return;
    }

    fws.revealedIndices = mode === 'both' ? [0, 1] : (mode === 'left' ? [0] : [1]);
    if (hero) hero.lastAction = mode === 'both' ? '亮出底牌' : '亮出 1 张';
    const shownTxt = fws.revealedIndices.map(idx => formatCardShort(hero && hero.cards && hero.cards[idx])).filter(Boolean).join(' ');
    showToast(mode === 'both' ? `🃏 已向全桌秀出底牌 ${shownTxt}` : `🃏 已向全桌秀出 1 张牌 ${shownTxt}`, 'emerald', 2400);
    const delay = 3000;
    solo.nextHandAt = Date.now() + delay;
    renderTable(buildSoloViewState());
    soloScheduler.schedule(() => {
      if (solo.active && solo.handOver && !solo.tournamentOver && hero && hero.chips > 0) soloStartNewHand();
    }, delay, 'nextHand');
  }

  function soloFinishMtt() {
    clearSoloTimers();
    resetRunoutView();
    clearSoloSnapshot();
    solo.tournamentOver = true;
    solo.handOver = true;
    const aliveLeft = solo.players.filter(p => !p.eliminated && p.chips > 0).sort((a, b) => b.chips - a.chips);
    const ordered = [...aliveLeft, ...[...solo.eliminationOrder].reverse()];
    solo.standings = ordered.map((p, i) => ({ rank: i + 1, id: p.id, name: p.name, isAI: p.isAI, chips: p.chips }));
    const heroRank = solo.standings.find(s => s.id === 0)?.rank || solo.players.length;
    showMttFinishModal(
      heroRank === 1 ? '🏆 恭喜夺得 MTT 锦标赛冠军！' : `锦标赛结束 · 第 ${heroRank} 名`,
      `共进行 ${solo.handNumber} 手 · 终局盲注 ${solo.sb}/${solo.bb}`,
      solo.standings
    );
  }

  function buildSoloViewState() {
    const isRitVote = !!(soloRitState && soloRitState.active);
    // Include showdown contenders who just busted on THIS hand (still hold 2 cards and !folded)
    const showdownContenders = solo.players.filter(p => !p.folded && Array.isArray(p.cards) && p.cards.length === 2);
    const isShowdown = (solo.phase === 'showdown' || isRitVote || runoutView.active) && showdownContenders.length > 1;
    const lv = solo.format === 'tournament' ? MTT_LEVELS[solo.blindLevelIdx] : null;
    const aliveCount = solo.players.filter(p => !p.eliminated && (p.chips > 0 || p.totalBet > 0)).length;
    const hero = solo.players[0];
    return {
      format: solo.format,
      started: true,
      tournamentOver: solo.tournamentOver,
      handOver: solo.handOver,
      handNumber: solo.handNumber,
      phase: solo.phase,
      burnCount: solo.burnCount || 0,
      sb: solo.sb,
      bb: solo.bb,
      ante: solo.ante,
      blindLevel: lv ? lv.level : 0,
      aliveCount,
      maxSeats: solo.seatCount,
      pot: solo.pot,
      currentBet: solo.currentBet,
      minRaise: solo.minRaise,
      dealerIdx: solo.dealerIdx,
      sbIdx: solo.sbIdx,
      bbIdx: solo.bbIdx,
      turnIdx: solo.turnIdx,
      turnDeadline: 0,
      nextHandAt: solo.handOver ? (solo.nextHandAt || 0) : 0,
      showdownHoldMs: SHOWDOWN_HOLD_MS,
      aiThinkingSeatId: solo.aiThinkingSeatId ?? -1,
      preflopRaiseCount: solo.preflopRaiseCount,
      preflopAggressorIdx: solo.preflopAggressorIdx,
      community: solo.community,
      winnerIds: solo.winnerIds,
      lastPotWon: solo.lastPotWon,
      foldWinShow: solo.foldWinShow ? {
        active: !!solo.foldWinShow.active,
        winnerId: solo.foldWinShow.winnerId,
        mode: solo.foldWinShow.mode || null,
        revealedIndices: (solo.foldWinShow.revealedIndices || []).slice(),
        expiresAt: solo.foldWinShow.expiresAt || 0,
        canChoose: !!(solo.foldWinShow.active && solo.foldWinShow.winnerId === 0)
      } : null,
      ritState: isRitVote ? {
        active: true,
        handNumber: soloRitState.handNumber,
        eligibleSeatIds: soloRitState.eligibleSeatIds.slice(),
        votes: { ...soloRitState.votes },
        reasons: { ...soloRitState.reasons },
        deadline: soloRitState.deadline
      } : null,
      mySeatId: 0,
      myNeedsRevive: !!(solo.format === 'cash' && solo.handOver && hero && hero.needsRevive && hero.chips <= 0),
      players: solo.players.map(p => {
        const revealAll = p.id === 0 || (isShowdown && !p.folded && Array.isArray(p.cards) && p.cards.length === 2);
        const fws = (solo.foldWinShow && solo.foldWinShow.winnerId === p.id && Array.isArray(solo.foldWinShow.revealedIndices) && solo.foldWinShow.revealedIndices.length > 0)
          ? solo.foldWinShow
          : null;
        let outCards = [];
        if (revealAll) {
          outCards = p.cards;
        } else if (fws && Array.isArray(p.cards) && p.cards.length === 2) {
          outCards = [
            fws.revealedIndices.includes(0) ? p.cards[0] : { hidden: true },
            fws.revealedIndices.includes(1) ? p.cards[1] : { hidden: true }
          ];
        } else if (p.cards.length) {
          outCards = [{ hidden: true }, { hidden: true }];
        }
        return {
          ...p,
          shownCount: fws ? fws.revealedIndices.length : 0,
          cards: outCards
        };
      })
    };
  }

  // ===================== CASH REVIVE MISSION (10-Round 3-Dice, Unchanged Core) =====================
  function openCashReviveFlow() {
    if (activeFormat !== 'cash' || !window.HoldemRevive) return;
    window.HoldemRevive.open((grantedChips) => {
      const safeGranted = Math.max(10000, Math.min(100000, Math.round(Number(grantedChips) || 10000)));
      if (activeTransport === 'online') {
        wsSend({ type: 'cashReviveGrant', amount: safeGranted });
        showToast(`🔥 复活成功，发放 +${fmtNum(safeGranted)} 筹码`, 'emerald');
      } else {
        const hero = solo.players[0];
        if (!hero) return;
        hero.chips = safeGranted;
        hero.eliminated = false;
        hero.needsRevive = false;
        // Revived seat holds NO cards: sit out the running hand, auto-join the next deal
        hero.busted = false;
        hero.inCurrentHand = false;
        hero.waitNextHand = true;
        hero.folded = true;
        hero.allIn = false;
        hero.bet = 0;
        hero.currentBet = 0;
        hero.totalBet = 0;
        hero.cards = [];
        hero.lastAction = '已复活 · 下一手自动入局';
        solo.tournamentOver = false;
        saveSoloSnapshot();
        showToast(`🔥 复活成功 +${fmtNum(safeGranted)} 筹码`, 'emerald');
        renderTable(buildSoloViewState());
        soloScheduler.schedule(() => {
          if (solo.active && solo.handOver && hero.chips > 0) soloStartNewHand();
        }, 420, 'nextHand');
      }
    }, () => {
      showToast('点击下方金色按钮可随时继续复活任务', 'amber');
      renderTable(getCurrentViewState());
    });
  }

  // ===================== ONLINE WEBSOCKET + SINGLE-FLIGHT iOS SAFARI RECONNECT =====================
  let reconnectInFlight = false;
  let lastPingSentAt = 0;
  let lastOnlineStateVersion = 0;

  function stopWsHeartbeat() {
    if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
  }

  function startWsHeartbeat() {
    stopWsHeartbeat();
    pingTimer = setInterval(() => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        lastPingSentAt = Date.now();
        try { ws.send(JSON.stringify({ type: 'ping', ts: lastPingSentAt })); } catch (_) {}
      }
    }, PING_INTERVAL_MS);
  }

  function clearReconnectTimer() {
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  }

  // Cleanly detach handlers from any stale/zombie socket BEFORE closing (prevents reconnect storms!)
  function detachAndCloseSocket(sock) {
    if (!sock) return;
    sock.onopen = null;
    sock.onmessage = null;
    sock.onclose = null;
    sock.onerror = null;
    try {
      if (sock.readyState === WebSocket.OPEN || sock.readyState === WebSocket.CONNECTING) {
        sock.close();
      }
    } catch (_) {}
  }

  function openWsSocket(onOpenCallback, forceFresh = false) {
    if (!forceFresh && ws && ws.readyState === WebSocket.OPEN) {
      if (onOpenCallback) onOpenCallback();
      return;
    }
    if (!forceFresh && ws && ws.readyState === WebSocket.CONNECTING) {
      if (onOpenCallback) ws.addEventListener('open', onOpenCallback, { once: true });
      return;
    }

    if (ws) {
      detachAndCloseSocket(ws);
      ws = null;
    }

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const sock = new WebSocket(`${proto}//${location.host}`);
    ws = sock;

    sock.onopen = () => {
      if (ws !== sock) { detachAndCloseSocket(sock); return; }
      startWsHeartbeat();
      if (onOpenCallback) onOpenCallback();
    };

    sock.onmessage = (ev) => {
      if (ws !== sock) return;
      let msg;
      try { msg = JSON.parse(ev.data); } catch (_) { return; }
      handleOnlineMsg(msg);
    };

    sock.onclose = () => {
      if (ws !== sock) return;
      stopWsHeartbeat();
      ws = null;
      reconnectInFlight = false;
      // Seamless single-flight auto-reconnect if inside an active online room/table (NEVER flash full-screen kick!)
      if (!intentionalDisconnect && activeTransport === 'online' && onlineRoomCode) {
        scheduleAutoReconnect(false);
      }
    };

    sock.onerror = () => {
      // onclose handles single-flight backoff cleanly
    };
  }

  // Single-Flight Reconnect Scheduler: shared by visibilitychange, pageshow, online, and ws.onclose!
  function scheduleAutoReconnect(immediate = false) {
    if (intentionalDisconnect || activeTransport !== 'online' || !onlineRoomCode) return;
    if (ws && ws.readyState === WebSocket.OPEN) return;
    // Never create duplicate concurrent sockets or reset an already-running immediate attempt
    if (reconnectInFlight || (ws && ws.readyState === WebSocket.CONNECTING)) return;
    if (reconnectTimer && !immediate) return;

    clearReconnectTimer();

    if (reconnectAttempt >= RECONNECT_DELAYS.length) {
      hideReconnectPill();
      showToast('房间连接已超时，请重新输入房号或新建房间', 'rose');
      return;
    }

    const delay = immediate ? 120 : RECONNECT_DELAYS[Math.min(reconnectAttempt, RECONNECT_DELAYS.length - 1)];
    reconnectAttempt++;
    showReconnectPill('恢复连接中…', false);

    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (intentionalDisconnect || activeTransport !== 'online' || !onlineRoomCode) return;
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
      if (reconnectInFlight) return;
      reconnectInFlight = true;
      openWsSocket(() => {
        wsSend({ type: 'REJOIN_ROOM', roomCode: onlineRoomCode, playerToken });
      }, true);
    }, delay);
  }

  function triggerForegroundReconnectIfNeeded() {
    if (intentionalDisconnect || activeTransport !== 'online' || !onlineRoomCode) return;
    if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
      if (ws) { detachAndCloseSocket(ws); ws = null; }
      reconnectAttempt = 0;
      scheduleAutoReconnect(true);
    } else if (ws.readyState === WebSocket.OPEN) {
      // Throttle ping on rapid visibility/pageshow pairs; confirm live socket without spamming
      const now = Date.now();
      if (now - lastPingSentAt > 900) {
        lastPingSentAt = now;
        try { ws.send(JSON.stringify({ type: 'ping', ts: now })); } catch (_) {
          detachAndCloseSocket(ws);
          ws = null;
          reconnectAttempt = 0;
          scheduleAutoReconnect(true);
        }
      }
    }
  }

  function handleAppBackground() {
    // Pause canvas RAF & suspend audio in background for BOTH Solo & Online (prevents iOS Safari lag & frame burst!)
    clearSeatBubbles();
    if (renderer && typeof renderer.pauseLoop === 'function') renderer.pauseLoop();
    if (window.HoldemAudio && typeof window.HoldemAudio.suspend === 'function') window.HoldemAudio.suspend();
    if (activeTransport === 'solo' && solo.active) {
      pauseSoloGame('background');
    }
  }

  function handleAppForeground() {
    // Drop stale deal/chip animation timers queued while backgrounded; the next full snapshot repaints silently
    if (activeTransport === 'online') clearOnlineFxTimers();
    if (window.HoldemAudio && typeof window.HoldemAudio.resume === 'function') window.HoldemAudio.resume();
    if (renderer && !el.tableView.classList.contains('hidden')) {
      if (typeof renderer.resumeLoop === 'function') renderer.resumeLoop();
      else if (typeof renderer.ensureRunning === 'function') renderer.ensureRunning();
      else if (typeof renderer.start === 'function') renderer.start();
    }
    if (activeTransport === 'solo' && solo.active) {
      if (soloPaused && soloPauseReason === 'background') {
        resumeSoloGame(true);
      }
      return;
    }
    triggerForegroundReconnectIfNeeded();
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') handleAppBackground();
    else if (document.visibilityState === 'visible') handleAppForeground();
  });
  window.addEventListener('pagehide', handleAppBackground);
  window.addEventListener('pageshow', handleAppForeground);
  window.addEventListener('online', triggerForegroundReconnectIfNeeded);

  function wsSend(payload) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ ...payload, clientId, playerToken, roomCode: onlineRoomCode || payload.roomCode }));
      } catch (_) {}
    }
  }

  function handleOnlineMsg(msg) {
    if (msg.type === 'pong') return;
    if (msg.type === 'chat' && msg.msg) {
      pushChatEntry(msg.msg, true);
      return;
    }
    if (msg.type === 'error') {
      clearPendingOnlineAction(true);
      showToast(msg.message || '操作失败', 'rose');
      return;
    }
    if (msg.type === 'toast') {
      showToast(msg.text, msg.tone || 'info');
      return;
    }
    if (msg.type === 'roomJoined') {
      onlineRoomCode = msg.roomCode;
      if (msg.playerToken) {
        playerToken = msg.playerToken;
        writeStore('holdem_v3_ptoken', playerToken);
      }
      reconnectAttempt = 0;
      reconnectInFlight = false;
      lastOnlineStateVersion = 0;
      resetChatState();
      hideReconnectPill();
      showToast(`已进入房间 ${msg.roomCode}`, 'emerald');
      return;
    }
    if (msg.type === 'rejoinSuccess') {
      onlineRoomCode = msg.roomCode;
      if (msg.playerToken) {
        playerToken = msg.playerToken;
        writeStore('holdem_v3_ptoken', playerToken);
      }
      reconnectAttempt = 0;
      reconnectInFlight = false;
      clearReconnectTimer();
      clearOnlineFxTimers();
      forceUnlockDealingLocks();
      resetRunoutView();
      lastOnlineStateVersion = 0; // accept the fresh full-table snapshot that follows
      showReconnectPill('已回到牌桌 ✓', true);
      if (reconnectOkHideTimer) clearTimeout(reconnectOkHideTimer);
      reconnectOkHideTimer = setTimeout(hideReconnectPill, 1800);
      return;
    }
    if (msg.type === 'rejoinFailed') {
      reconnectInFlight = false;
      clearReconnectTimer();
      hideReconnectPill();
      onlineRoomCode = '';
      showToast('原房间已过期或已解散，请重新加入或创建房间', 'rose');
      returnToLobby();
      return;
    }
    if (msg.type === 'reviveRequired') {
      if (activeFormat === 'cash') {
        const showWait = Math.max(0, Number(msg.deferShowdownMs) || 0);
        if (msg.deferForRunout || runoutView.active) {
          deferredOnlineRevive = true;
          deferredOnlineReviveDelayMs = Math.max(SHOWDOWN_HOLD_MS, showWait);
        } else if (showWait > 0) {
          if (!deferredOnlineRevive) {
            deferredOnlineRevive = true;
            deferredOnlineReviveDelayMs = 0;
            scheduleOnlineFx(() => {
              deferredOnlineRevive = false;
              if (activeTransport === 'online' && activeFormat === 'cash' && onlineState && onlineState.myNeedsRevive) {
                openCashReviveFlow();
              }
            }, Math.min(SHOWDOWN_HOLD_MS, showWait));
          }
        } else if (!deferredOnlineRevive) {
          openCashReviveFlow();
        }
      }
      return;
    }
    if (msg.type === 'tournamentFinished') {
      mttModalPeeked = false;
      const stForModal = onlineState ? {
        ...onlineState,
        tournamentOver: true,
        roomStatus: msg.roomStatus || 'TOURNAMENT_FINISHED',
        standings: msg.standings || onlineState.standings || [],
        handNumber: msg.handNumber || onlineState.handNumber,
        sb: (msg.level && msg.level.sb) || onlineState.sb,
        bb: (msg.level && msg.level.bb) || onlineState.bb,
        roomCode: msg.roomCode || onlineRoomCode
      } : {
        format: 'tournament',
        tournamentOver: true,
        roomStatus: 'TOURNAMENT_FINISHED',
        roomCode: msg.roomCode || onlineRoomCode,
        standings: msg.standings || [],
        handNumber: msg.handNumber || 0,
        sb: (msg.level && msg.level.sb) || 100,
        bb: (msg.level && msg.level.bb) || 200,
        isHost: false,
        mySeatId: -1
      };
      syncMttFinishModalForOnlineState(stForModal, true);
      return;
    }
    if (msg.type === 'state') {
      // Ignore stale out-of-order state packets (older stateVersion on same room)
      const nextVer = Number(msg.stateVersion) || 0;
      if (nextVer > 0 && lastOnlineStateVersion > 0 && nextVer < lastOnlineStateVersion && !msg.isRejoinSnapshot) {
        return;
      }
      const jumpedVersion = !!(msg.isRejoinSnapshot || (nextVer > 0 && lastOnlineStateVersion > 0 && (nextVer - lastOnlineStateVersion) > 1));
      if (nextVer > 0) lastOnlineStateVersion = nextVer;

      const prevWasTournamentOver = !!(onlineState && (onlineState.tournamentOver || onlineState.roomStatus === 'TOURNAMENT_FINISHED'));
      onlineState = msg;
      activeTransport = 'online';
      activeFormat = msg.format === 'tournament' ? 'tournament' : 'cash';
      onlineRoomCode = msg.roomCode;
      if (pendingOnlineAction && (
        msg.isRejoinSnapshot ||
        msg.handOver ||
        msg.turnIdx !== msg.mySeatId ||
        (nextVer > 0 && nextVer !== pendingOnlineAction.stateVer) ||
        (msg.handId && msg.handId !== pendingOnlineAction.handId)
      )) {
        clearPendingOnlineAction(false);
      }
      // Online rooms are NEVER gated by solo ceremonyActive; also clear any street mask once betting/hero turn is active!
      solo.ceremonyActive = false;
      const isHeroActiveTurn = msg.mySeatId >= 0 && msg.turnIdx === msg.mySeatId && !msg.handOver;
      const hasLiveAction = (msg.pot || 0) > (msg.sb || 0) + (msg.bb || 0) ||
        (Array.isArray(msg.handActionLog) && msg.handActionLog.length > 0);
      if (isHeroActiveTurn || hasLiveAction || msg.handOver) {
        forceUnlockDealingLocks();
      }

      if (!msg.started) {
        clearOnlineFxTimers();
        forceUnlockDealingLocks();
        resetRunoutView();
        hideMttFinishModal();
        winningBest5Set = new Set();
        hideDramaBanner();
        clearSeatBubbles();
        lastRunoutHandNum = -1;
        lastRenderedHandNum = 0;
        lastRenderedCommLen = 0;
        renderWaitingRoom(msg);
        return;
      }

      if (el.tableView.classList.contains('hidden')) {
        enterTableView();
      }

      // New tournament started in the SAME retained room -> wipe all previous tournament visual residue!
      if (prevWasTournamentOver && !msg.tournamentOver && msg.roomStatus === 'PLAYING') {
        clearOnlineFxTimers();
        forceUnlockDealingLocks();
        resetRunoutView();
        hideMttFinishModal();
        hideDramaBanner();
        clearSeatBubbles();
        winningBest5Set = new Set();
        lastRunoutHandNum = -1;
        lastRenderedHandNum = 0;
        lastRenderedCommLen = 0;
        if (settleTicker) { clearInterval(settleTicker); settleTicker = null; }
        const settleBox = $('settle-overlay');
        if (settleBox) settleBox.classList.add('hidden');
        if (renderer) {
          renderer.clearBurnPile();
          if (typeof renderer.clearMidAirAnimations === 'function') renderer.clearMidAirAnimations();
          renderer.setAllInSpotlight(false);
        }
      }

      // SNAPSHOT DIRECT-REDRAW: on REJOIN_ROOM snapshot or stateVersion jump > 1, wipe queued animations & draw live state instantly (< 0.5s smooth return!)
      if (jumpedVersion) {
        clearOnlineFxTimers();
        forceUnlockDealingLocks();
        resetRunoutView();
        clearSeatBubbles();
        deferredOnlineRevive = false;
        deferredOnlineReviveDelayMs = 0;
        if (Array.isArray(msg.chatHistory)) {
          chatHistoryList = msg.chatHistory.slice(-CHAT_MAX_HISTORY);
          renderChatMessages();
        }
        if (renderer) {
          renderer.clearMidAirAnimations();
          renderer.setBurnCount(msg.burnCount || 0);
          renderer.setAllInSpotlight(false);
        }
        lastRenderedHandNum = msg.handNumber || 0;
        lastRenderedCommLen = Array.isArray(msg.community) ? msg.community.length : 0;
        if (msg.lastActionEvent && msg.lastActionEvent.ts) {
          lastRenderedEventTs = msg.lastActionEvent.ts;
        }
        if (msg.allinRunout && msg.allinRunout.active) {
          lastRunoutHandNum = msg.allinRunout.handNumber;
        }
        renderTable(msg);
        if (msg.format === 'tournament' && (msg.tournamentOver || msg.roomStatus === 'TOURNAMENT_FINISHED')) {
          syncMttFinishModalForOnlineState(msg, false);
        } else {
          hideMttFinishModal();
        }
        if (msg.mySeatId >= 0 && msg.turnIdx === msg.mySeatId && !msg.handOver) {
          captureHeroReviewSnapshot(msg);
        }
        if (msg.myNeedsRevive && activeFormat === 'cash') {
          openCashReviveFlow();
        }
        return;
      }

      // Check if server concluded via All-in Runout (Single or Run It Twice!) -> play full 1-by-1 1000ms drama ceremony!
      const ro = msg.allinRunout;
      if (ro && ro.active && ro.handNumber !== lastRunoutHandNum && Array.isArray(msg.community) && msg.community.length === 5) {
        lastRunoutHandNum = ro.handNumber;
        lastRenderedCommLen = 5;
        if (msg.lastActionEvent) lastRenderedEventTs = msg.lastActionEvent.ts;
        const contenders = (msg.players || []).filter(p => !p.folded && p.cards && p.cards.length === 2 && !p.cards[0].hidden);
        if (contenders.length >= 2) {
          if (msg.myNeedsRevive && activeFormat === 'cash') {
            deferredOnlineRevive = true;
            deferredOnlineReviveDelayMs = Math.max(SHOWDOWN_HOLD_MS, deferredOnlineReviveDelayMs || 0);
          }
          const isTwice = ro.ritMode === 'twice' && Array.isArray(ro.board2) && ro.board2.length === 5;
          const namesFromIds = (ids) => (ids || [])
            .map(id => (msg.players || []).find(p => p.id === id))
            .filter(Boolean)
            .map(p => p.name)
            .join('/');
          playAllInRunout({
            transport: 'online',
            handNumber: ro.handNumber,
            startLen: ro.startLen || 0,
            startBurnCount: ro.startBurnCount || 0,
            fullComm: (ro.board1 && ro.board1.length === 5 ? ro.board1 : msg.community).slice(),
            ritMode: isTwice ? 'twice' : 'once',
            fullComm2: isTwice ? ro.board2.slice() : null,
            board1DeadCards: isTwice ? (ro.board1DeadCards || []) : [],
            board1WinnerNames: isTwice ? namesFromIds(ro.board1Winners) : '',
            board2WinnerNames: isTwice ? namesFromIds(ro.board2Winners) : '',
            preRunoutPlayers: ro.preRunoutPlayers || null,
            board1Awards: isTwice ? (ro.board1Awards || null) : null,
            contenders,
            potDisplay: msg.lastPotWon || msg.pot || 0,
            finalOnlineState: msg,
            onComplete: ({ suckoutHappened }) => {
              const fin = runoutView.finalOnlineState || onlineState;
              runoutView.active = false;
              if (fin) {
                if (!isTwice) applyBest5HighlightForWinners(fin.players, fin.winnerIds, fin.community);
                if (isTwice && fin.allinRunout && fin.allinRunout.splitResult) {
                  showDramaBanner(fin.allinRunout.splitResult, 'winner');
                } else if (fin.winnerIds && fin.winnerIds.length) {
                  const wp = fin.players.find(p => p.id === fin.winnerIds[0]);
                  if (wp) {
                    const bMsg = suckoutHappened
                      ? `⚡ 河杀逆转！${wp.name} ${wp.handCat || ''}赢池！`
                      : `🏆 ${wp.name} · ${wp.handCat || ''} 赢池 +${fmtNum(fin.lastPotWon || 0)}`;
                    showDramaBanner(bMsg, suckoutHappened ? 'suckout' : 'winner');
                  }
                }
                if (renderer) renderer.triggerPotSweep(fin.winnerIds || [], fin.lastPotWon || 0);
                renderTable(fin);
              }
              if (deferredOnlineRevive && activeFormat === 'cash') {
                const holdMs = deferredOnlineReviveDelayMs || SHOWDOWN_HOLD_MS;
                deferredOnlineReviveDelayMs = 0;
                scheduleOnlineFx(() => {
                  deferredOnlineRevive = false;
                  if (activeTransport === 'online' && activeFormat === 'cash' && onlineState && onlineState.myNeedsRevive) {
                    openCashReviveFlow();
                  }
                }, holdMs);
              }
            }
          });
          return;
        }
      }

      // If a brand-new hand arrives while previous runout banner/state existed, clean up immediately
      if (msg.lastActionEvent && msg.lastActionEvent.kind === 'deal' && msg.handNumber !== lastRenderedHandNum) {
        clearOnlineFxTimers();
        resetRunoutView();
        deferredOnlineRevive = false;
        deferredOnlineReviveDelayMs = 0;
        if (renderer) renderer.clearBurnPile();
      }

      triggerOnlineEventFx(msg);
      renderTable(msg);

      // Keep post-tournament standings & host/guest controls synced live (incl. host transfer & new joiners!)
      if (msg.format === 'tournament' && (msg.tournamentOver || msg.roomStatus === 'TOURNAMENT_FINISHED')) {
        syncMttFinishModalForOnlineState(msg, false);
      } else if (!msg.tournamentOver) {
        hideMttFinishModal();
      }

      if (msg.mySeatId >= 0 && msg.turnIdx === msg.mySeatId && !msg.handOver) {
        captureHeroReviewSnapshot(msg);
      }
      if (msg.myNeedsRevive && activeFormat === 'cash' && !runoutView.active && !deferredOnlineRevive) {
        const showRemain = (msg.handOver && msg.phase === 'showdown' && Number(msg.nextHandAt) > Date.now())
          ? Math.min(SHOWDOWN_HOLD_MS, Math.max(1200, Number(msg.nextHandAt) - Date.now()))
          : 0;
        if (showRemain > 0) {
          deferredOnlineRevive = true;
          scheduleOnlineFx(() => {
            deferredOnlineRevive = false;
            if (activeTransport === 'online' && activeFormat === 'cash' && onlineState && onlineState.myNeedsRevive) {
              openCashReviveFlow();
            }
          }, showRemain);
        } else {
          openCashReviveFlow();
        }
      }
    }
  }

  function triggerOnlineEventFx(st) {
    const ev = st.lastActionEvent;
    if (!ev || ev.ts === lastRenderedEventTs) return;
    lastRenderedEventTs = ev.ts;

    if (ev.kind === 'deal' && st.handNumber !== lastRenderedHandNum) {
      lastRenderedHandNum = st.handNumber;
      lastRenderedCommLen = 0;
      winningBest5Set = new Set();
      hideDramaBanner();
      const activeIds = st.players.filter(p => !p.eliminated && !p.folded).map(p => p.id);
      if (renderer) {
        renderer.clearBurnPile();
        renderer.setAllInSpotlight(false);
        renderer.triggerDealToSeats(activeIds);
      }
    } else if (ev.kind === 'flop' || ev.kind === 'turn' || ev.kind === 'river') {
      const prevLen = lastRenderedCommLen;
      const newLen = st.community.length;
      const slots = [];
      for (let i = prevLen; i < newLen; i++) slots.push(i);
      lastRenderedCommLen = newLen;
      if (slots.length > 0) {
        // Official Snappy Casino Deal Ceremony (~0.48s): Tap -> Burn -> Deal Street!
        const burnIdx = Math.max(0, Math.min(2, (ev.burnCount || st.burnCount || 1) - 1));
        onlineStreetMaskLen = prevLen;
        if (renderer) renderer.triggerDealerTap();
        scheduleOnlineFx(() => {
          if (renderer) renderer.triggerBurnCard(burnIdx);
        }, 220);
        scheduleOnlineFx(() => {
          try {
            onlineStreetMaskLen = null;
            if (renderer) renderer.triggerDealCommunity(slots);
            if (onlineState) renderTable(onlineState);
          } finally {
            onlineStreetMaskLen = null;
          }
        }, 430);
        // Hard 1.5s ceiling so street animation mask can never linger if Safari pauses timers
        scheduleOnlineFx(() => {
          if (onlineStreetMaskLen !== null) {
            onlineStreetMaskLen = null;
            if (onlineState) renderTable(onlineState);
          }
        }, 1500);
      }
    } else if (ev.kind === 'fold') {
      if (renderer) renderer.triggerFold(ev.seatId);
    } else if (ev.kind === 'check') {
      if (window.HoldemAudio) window.HoldemAudio.checkTap();
    } else if (ev.kind === 'call' || ev.kind === 'raise' || ev.kind === 'allin') {
      if (renderer && ev.amount > 0) renderer.triggerBetChips(ev.seatId, ev.amount);
      if (window.HoldemAudio) window.HoldemAudio.playBet(ev.amount || 0, st.pot, ev.kind === 'allin');
    } else if (ev.kind === 'potWin') {
      applyBest5HighlightForWinners(st.players, ev.winnerIds || st.winnerIds, st.community);
      if (renderer) renderer.triggerPotSweep(ev.winnerIds || [], ev.amount || st.lastPotWon);
    }
  }

  // Compact 3x3 9-Max Waiting Room
  function renderWaitingRoom(st) {
    el.lobbyView.classList.remove('hidden');
    el.tableView.classList.add('hidden');
    el.lobbyMainCard.classList.add('hidden');
    el.waitingRoomCard.classList.remove('hidden');

    const maxS = Math.max(2, Math.min(9, st.maxSeats || 9));
    el.waitRoomTitle.textContent = `${st.format === 'tournament' ? '🏆 MTT' : '🃏 正常桌'} · 房号 ${st.roomCode}`;
    el.waitRoomSub.textContent = `${st.players.length}/${maxS} 人 · 盲注 ${st.sb}/${st.bb}`;

    const seatsHtml = [];
    for (let i = 0; i < maxS; i++) {
      const p = st.players[i];
      if (p) {
        const sub = p.disconnected ? '重连保座中' : (p.isAI ? (p.aiDifficulty === 'master' ? 'AI V3.0' : 'AI') : '真人');
        const avHtml = window.HoldemAvatars
          ? `<span class="waiting-seat-av">${window.HoldemAvatars.renderAvatarHtml(p.avatar, { showBadge: false })}</span>`
          : (p.isAI ? '🤖' : '🧑');
        seatsHtml.push(`
          <div class="waiting-seat ${p.disconnected ? 'dc' : ''}">
            <span style="display:inline-flex;align-items:center;gap:5px;min-width:0;overflow:hidden;">${avHtml}<span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${p.name}</span></span>
            <span style="font-size:10.5px;color:${p.disconnected ? '#b45309' : '#64748b'};flex-shrink:0;">${sub}</span>
          </div>
        `);
      } else {
        seatsHtml.push(`<div class="waiting-seat empty">空座 #${i + 1}</div>`);
      }
    }
    el.waitSeatList.innerHTML = seatsHtml.join('');
    // All waiting-room host controls share the SINGLE authoritative st.isHost boolean from server
    const isHost = !!st.isHost;
    const btnAddAi = $('btn-wait-add-ai');
    const btnRemAi = $('btn-wait-rem-ai');
    const btnStart = $('btn-wait-start');
    if (btnAddAi) {
      btnAddAi.disabled = !isHost;
      btnAddAi.classList.toggle('hidden', !isHost);
    }
    if (btnRemAi) {
      btnRemAi.disabled = !isHost;
      btnRemAi.classList.toggle('hidden', !isHost);
    }
    if (btnStart) {
      btnStart.disabled = !isHost;
      btnStart.textContent = isHost ? '开始游戏' : '等房主开局';
    }
  }

  // ===================== UNIFIED 9-MAX TABLE RENDERING =====================
  function getCurrentViewState() {
    return activeTransport === 'online' ? onlineState : buildSoloViewState();
  }

  function enterTableView() {
    if (activeTransport === 'online') forceUnlockDealingLocks();
    el.lobbyView.classList.add('hidden');
    el.tableView.classList.remove('hidden');
    el.menuRoomRow.classList.toggle('hidden', activeTransport !== 'online');
    el.btnMenuRestart.classList.toggle('hidden', activeTransport === 'online');
    if (activeTransport === 'online') {
      el.menuRoomCodeLabel.textContent = `房间号：${onlineRoomCode}`;
    }
    el.menuModeDesc.textContent = activeFormat === 'tournament'
      ? '德州锦标赛 MTT（50BB 涨盲 · 联动 20/30/40BB 短码表）'
      : '正常德州（100/200 · 输光触发 10 局三骰子复活任务）';

    if (!renderer) {
      renderer = new window.HoldemTableRenderer(el.tableCanvas);
      renderer.start();
    } else if (typeof renderer.ensureRunning === 'function') {
      renderer.ensureRunning();
    } else if (typeof renderer.resumeLoop === 'function') {
      renderer.resumeLoop();
    } else {
      renderer.start();
    }
    syncSoloPauseUI();
    updateTableViewportLayout();
  }

  function mapSeatsToVisualSlots(st) {
    const players = st.players || [];
    const n = players.length;
    const layout = renderer ? renderer.getLayoutSlots(n) : window.HOLDEM_VISUAL_SLOTS.slice(0, n);
    const mySeatId = st.mySeatId >= 0 ? st.mySeatId : 0;
    const map = new Map();

    const myIdx = Math.max(0, players.findIndex(p => p.id === mySeatId));
    for (let offset = 0; offset < n; offset++) {
      const p = players[(myIdx + offset) % n];
      map.set(p.id, layout[offset] || layout[layout.length - 1]);
    }
    return map;
  }

  function buildSeatEquityBarHtml(eqInfo, isSurged, isHero = false) {
    if (!eqInfo) return '';
    const pct = Math.max(0, Math.min(100, Math.round(eqInfo.pct || 0)));
    const cls = [
      'seat-eq-bar',
      isHero ? 'hero-eq-bar' : '',
      eqInfo.isLeader ? 'leading' : (eqInfo.isDrawingDead ? 'dead' : 'trailing'),
      isSurged ? 'eq-surge' : ''
    ].filter(Boolean).join(' ');
    const outsHtml = eqInfo.outsText ? `<span class="seat-eq-outs">${eqInfo.outsText}</span>` : '';
    return `
      <div class="${cls}">
        <span class="seat-eq-pct">${pct}%</span>
        <div class="seat-eq-track"><div class="seat-eq-fill" style="width:${pct}%;"></div></div>
        ${outsHtml}
      </div>
    `;
  }

  const DEALER_PUCK_BY_SLOT = {
    0: { x: 0.405, y: 0.705 }, // Hero left-felt clear of cards & chips
    1: { x: 0.295, y: 0.675 },
    2: { x: 0.240, y: 0.548 },
    3: { x: 0.280, y: 0.320 },
    4: { x: 0.408, y: 0.245 },
    5: { x: 0.592, y: 0.245 },
    6: { x: 0.720, y: 0.320 },
    7: { x: 0.760, y: 0.548 },
    8: { x: 0.705, y: 0.675 }
  };

  function updateDealerPuck(st, seatToSlot) {
    if (!el.dealerPuck) return;
    if (st.dealerIdx === undefined || st.dealerIdx === null || st.dealerIdx < 0) {
      el.dealerPuck.classList.add('hidden');
      return;
    }
    const sl = seatToSlot.get(st.dealerIdx);
    if (!sl) {
      el.dealerPuck.classList.add('hidden');
      return;
    }
    const pt = DEALER_PUCK_BY_SLOT[sl.id] || { x: sl.chipX, y: sl.chipY };
    el.dealerPuck.classList.remove('hidden');
    el.dealerPuck.classList.toggle('compact-9max', (st.players || []).length >= 7);
    el.dealerPuck.style.left = `${(pt.x * LOGICAL_W).toFixed(1)}px`;
    el.dealerPuck.style.top = `${(pt.y * LOGICAL_H).toFixed(1)}px`;
  }

  let ritVoteClockTimer = null;

  function updateRitVoteUI(st) {
    if (!el.ritVoteBar) return;
    const rit = st && st.ritState && st.ritState.active ? st.ritState : null;
    if (!rit) {
      el.ritVoteBar.classList.add('hidden');
      if (ritVoteClockTimer) { clearInterval(ritVoteClockTimer); ritVoteClockTimer = null; }
      return;
    }
    el.ritVoteBar.classList.remove('hidden');
    const mySid = st.mySeatId >= 0 ? st.mySeatId : 0;
    const eligible = Array.isArray(rit.eligibleSeatIds) ? rit.eligibleSeatIds : [];
    const votes = rit.votes || {};
    const amEligible = eligible.includes(mySid);
    const myVote = votes[mySid] || null;

    if (el.btnRitOnce) {
      el.btnRitOnce.disabled = !amEligible || !!myVote;
      el.btnRitOnce.classList.toggle('selected', myVote === 'once');
    }
    if (el.btnRitTwice) {
      el.btnRitTwice.disabled = !amEligible || !!myVote;
      el.btnRitTwice.classList.toggle('selected', myVote === 'twice');
    }

    if (el.ritVoteStatuses) {
      el.ritVoteStatuses.innerHTML = '';
      for (const sid of eligible) {
        const pl = (st.players || []).find(p => p.id === sid);
        const v = votes[sid];
        const chip = document.createElement('span');
        chip.className = `rit-vote-chip ${v === 'twice' ? 'twice' : (v === 'once' ? 'once' : 'pending')}`;
        const vTxt = v === 'twice' ? '✓ 跑两次' : (v === 'once' ? '✕ 跑一次' : '思考中…');
        chip.textContent = `${pl ? pl.name : '座位' + sid} · ${vTxt}`;
        el.ritVoteStatuses.appendChild(chip);
      }
    }

    const tickSec = () => {
      if (!el.ritVoteTimer) return;
      const rem = Math.max(0, Math.ceil(((rit.deadline || 0) - Date.now()) / 1000));
      el.ritVoteTimer.textContent = `${rem}s`;
    };
    tickSec();
    if (ritVoteClockTimer) clearInterval(ritVoteClockTimer);
    ritVoteClockTimer = setInterval(() => {
      const curSt = getCurrentViewState();
      if (!curSt || !curSt.ritState || !curSt.ritState.active) {
        clearInterval(ritVoteClockTimer);
        ritVoteClockTimer = null;
        return;
      }
      tickSec();
    }, 300);
  }

  function renderTable(st) {
    if (!st) return;

    const isRunout = runoutView.active;
    const isRitVote = !!(st.ritState && st.ritState.active);
    const roSnap = !isRunout && st.allinRunout && st.allinRunout.ritMode === 'twice' && Array.isArray(st.allinRunout.board2) && st.allinRunout.board2.length === 5
      ? st.allinRunout
      : null;
    const isDualBoard = (isRunout && runoutView.ritMode === 'twice') || !!roSnap;

    const effectiveComm = isRunout
      ? runoutView.visibleComm
      : (onlineStreetMaskLen !== null ? (st.community || []).slice(0, onlineStreetMaskLen) : (st.community || []));
    const effectiveComm2 = isRunout && runoutView.ritMode === 'twice'
      ? (runoutView.activeBoardNum === 2 || runoutView.board1WonDone ? runoutView.visibleComm2 : [])
      : (roSnap ? roSnap.board2 : []);
    const dualStartLen = isRunout ? (runoutView.startLen || 0) : (roSnap ? (roSnap.startLen || 0) : 0);

    const displayPot = isRunout ? (runoutView.potDisplay || st.pot || st.lastPotWon || 0) : st.pot;
    const effectiveWinners = isRunout ? [] : (st.winnerIds || []);

    if (st.format === 'tournament') {
      el.hudTableInfo.textContent = `MTT L${st.blindLevel || 1} · ${fmtNum(st.sb)}/${fmtNum(st.bb)} · 剩${st.aliveCount}人`;
    } else {
      el.hudTableInfo.textContent = `德州扑克 · ${fmtNum(st.sb)}/${fmtNum(st.bb)}`;
    }

    el.centerPotPill.textContent = `总底池 ${fmtNum(displayPot)}`;

    if (el.communityZone) el.communityZone.classList.toggle('rit-dual', isDualBoard);
    if (el.communityRow2) el.communityRow2.classList.toggle('hidden', !isDualBoard);
    if (el.board1Tag) {
      el.board1Tag.classList.toggle('hidden', !isDualBoard);
      if (isDualBoard) {
        const b1Won = (isRunout && runoutView.board1WonDone) || !!roSnap;
        const b1Names = isRunout ? runoutView.board1WinnerNames : ((roSnap && roSnap.board1Winners || []).map(id => (st.players.find(x => x.id === id) || {}).name).filter(Boolean).join('/'));
        el.board1Tag.classList.toggle('won', b1Won);
        el.board1Tag.textContent = b1Won && b1Names ? `1道 · ${b1Names}` : '第一道';
      }
    }
    if (el.board2Tag) {
      el.board2Tag.classList.toggle('hidden', !isDualBoard);
      if (isDualBoard) {
        const b2Won = (isRunout && runoutView.board2WonDone) || !!roSnap;
        const b2Names = isRunout ? runoutView.board2WinnerNames : ((roSnap && roSnap.board2Winners || []).map(id => (st.players.find(x => x.id === id) || {}).name).filter(Boolean).join('/'));
        el.board2Tag.classList.toggle('won', b2Won);
        el.board2Tag.textContent = b2Won && b2Names ? `2道 · ${b2Names}` : '第二道';
      }
    }

    const mySeatId = st.mySeatId >= 0 ? st.mySeatId : 0;
    const hero = st.players.find(p => p.id === mySeatId) || st.players[0];

    // Live Made-Hand Golden Glow Sets (Pair+ involving Hero hole cards; Board 1 & Board 2 independent!)
    let board1GlowSet = new Set();
    let board2GlowSet = new Set();
    let heroGlowSet = new Set();
    let winnerHoleGlowSet = new Set();

    const heroHasLiveCards = !!(hero && !hero.folded && !hero.eliminated && hero.cards && hero.cards.length === 2 && !hero.cards[0].hidden);
    const isPostShowdownWinner = !isRunout && st.handOver && effectiveWinners.length > 0;

    if (window.HoldemOuts && window.HoldemOuts.findMadeHandHighlightCodes) {
      if (isPostShowdownWinner && !isDualBoard && (!winningBest5Set || winningBest5Set.size === 0) && effectiveComm && effectiveComm.length >= 3) {
        applyBest5HighlightForWinners(st.players, effectiveWinners, effectiveComm);
      }
      if (isPostShowdownWinner && !isDualBoard && winningBest5Set.size > 0) {
        board1GlowSet = winningBest5Set;
        winnerHoleGlowSet = winningBest5Set;
        if (effectiveWinners.includes(hero ? hero.id : -1)) {
          heroGlowSet = winningBest5Set;
        }
      } else if (heroHasLiveCards) {
        if (effectiveComm && effectiveComm.length >= 3) {
          const m1 = window.HoldemOuts.findMadeHandHighlightCodes(hero.cards, effectiveComm);
          if (m1 && m1.active) {
            board1GlowSet = new Set(m1.cardCodes);
            m1.cardCodes.forEach(k => heroGlowSet.add(k));
          }
        }
        if (isDualBoard && effectiveComm2 && effectiveComm2.length >= 3) {
          const m2 = window.HoldemOuts.findMadeHandHighlightCodes(hero.cards, effectiveComm2);
          if (m2 && m2.active) {
            board2GlowSet = new Set(m2.cardCodes);
            if (!isRunout || runoutView.activeBoardNum === 2) {
              m2.cardCodes.forEach(k => heroGlowSet.add(k));
            }
          }
        }
      }
    }

    for (let i = 0; i < 5; i++) {
      const slotEl = $(`comm-slot-${i}`);
      const card = effectiveComm[i];
      const isGlow1 = !!(card && board1GlowSet.size > 0 && board1GlowSet.has(cardStrKey(card)));
      const nextKey = card ? `${card.rank}${card.suit}${isGlow1 ? '_GL' : ''}` : '';
      const isFresh = slotEl.dataset.rawCard !== (card ? `${card.rank}${card.suit}` : '');
      if (slotEl.dataset.cardKey !== nextKey) {
        slotEl.dataset.cardKey = nextKey;
        slotEl.dataset.rawCard = card ? `${card.rank}${card.suit}` : '';
        slotEl.innerHTML = card ? renderCardHtml(card, isGlow1) : '';
        slotEl.classList.remove('just-revealed', 'river-reveal');
        if (card && isFresh) {
          void slotEl.offsetWidth;
          if (isRunout && i === 4) slotEl.classList.add('river-reveal');
          else slotEl.classList.add('just-revealed');
        }
      }

      const slot2El = $(`comm2-slot-${i}`);
      if (slot2El) {
        const card2 = isDualBoard ? effectiveComm2[i] : null;
        const isGlow2 = !!(card2 && board2GlowSet.size > 0 && board2GlowSet.has(cardStrKey(card2)));
        const raw2 = card2 ? `${card2.rank}${card2.suit}` : '';
        const nextKey2 = card2 ? `${raw2}${isGlow2 ? '_GL' : ''}` : '';
        const isFresh2 = slot2El.dataset.rawCard !== raw2;
        slot2El.classList.toggle('shared-prefix', !!(card2 && i < dualStartLen));
        if (slot2El.dataset.cardKey !== nextKey2) {
          slot2El.dataset.cardKey = nextKey2;
          slot2El.dataset.rawCard = raw2;
          slot2El.innerHTML = card2 ? renderCardHtml(card2, isGlow2) : '';
          slot2El.classList.remove('just-revealed', 'river-reveal');
          if (card2 && isFresh2 && i >= dualStartLen) {
            void slot2El.offsetWidth;
            if (isRunout && i === 4) slot2El.classList.add('river-reveal');
            else slot2El.classList.add('just-revealed');
          }
        }
      }
    }

    // Live equities during RIT vote (so players see exact starting odds before voting!)
    let ritVoteEquities = null;
    if (isRitVote) {
      if (activeTransport === 'solo' && soloRitState && soloRitState.equities) {
        ritVoteEquities = soloRitState.equities;
      } else if (window.HoldemOuts) {
        const revealed = (st.players || []).filter(p => !p.folded && p.cards && p.cards.length === 2 && !p.cards[0].hidden);
        if (revealed.length >= 2) {
          ritVoteEquities = window.HoldemOuts.computeShowdownEquities(revealed, effectiveComm);
        }
      }
    }
    const activeEquities = isRunout ? runoutView.equities : (ritVoteEquities || null);

    const seatToSlot = mapSeatsToVisualSlots(st);
    updateDealerPuck(st, seatToSlot);
    updateRitVoteUI(st);

    // Mask post-settlement chips & elimination on Canvas too so 3D chip stacks NEVER spoil All-in runout early!
    const maskedPlayersForCanvas = isRunout
      ? (st.players || []).map(p => {
          const vis = getEffectiveSeatVisual(p, true);
          return { ...p, chips: vis.chips, eliminated: vis.eliminated, busted: vis.busted };
        })
      : st.players;
    const renderSt = isRunout
      ? { ...st, pot: displayPot, community: effectiveComm, winnerIds: [], players: maskedPlayersForCanvas }
      : st;
    if (renderer) {
      renderer.updateState(renderSt, seatToSlot);
      if (!el.tableView.classList.contains('hidden') && typeof renderer.ensureRunning === 'function') {
        renderer.ensureRunning();
      }
    }

    // Auto-compact styling when >= 7 seats to guarantee zero overlap on 9-Max!
    el.seatsLayer.classList.toggle('compact-9max', st.players.length >= 7);

    const aiThinkingId = (!isRunout && !isRitVote && !st.handOver && !(activeTransport === 'solo' && soloPaused))
      ? (typeof st.aiThinkingSeatId === 'number' ? st.aiThinkingSeatId : -1)
      : -1;
    const oppHtml = [];

    for (const p of st.players) {
      if (p.id === hero.id) continue;
      const sl = seatToSlot.get(p.id);
      if (!sl) continue;
      const vis = getEffectiveSeatVisual(p, isRunout);
      const isTurn = !isRunout && !isRitVote && !st.handOver && st.turnIdx === p.id;
      const isAiThinking = !!(p.isAI && isTurn && aiThinkingId === p.id);
      const isWinner = effectiveWinners.includes(p.id);
      // Prominent high-contrast SB/BB solid capsules (Ivory 3D Dealer puck sits on the felt right beside dealer!)
      const roleHtml = p.id === st.sbIdx
        ? '<span class="role-chip sb">SB 小盲</span>'
        : (p.id === st.bbIdx ? '<span class="role-chip bb">BB 大盲</span>' : '');

      const displayCards = (isRunout && !p.folded && !vis.eliminated)
        ? ((runoutView.contenders.find(c => c.id === p.id) || p).cards || p.cards)
        : p.cards;

      const hasRevealedFace = Array.isArray(displayCards) && displayCards.some(c => c && !c.hidden);
      const isFoldWinReveal = !!(st.foldWinShow && st.foldWinShow.winnerId === p.id && Array.isArray(st.foldWinShow.revealedIndices) && st.foldWinShow.revealedIndices.length > 0);
      const cardsHtml = (displayCards && displayCards.length && !p.folded)
        ? `<div class="seat-mini-cards${hasRevealedFace && (isFoldWinReveal || st.handOver) ? ' has-revealed' : ''}">${displayCards.map(c => {
            const b5 = isWinner && !isRunout && !isDualBoard && !c.hidden && winnerHoleGlowSet.has(cardStrKey(c));
            return `<div class="seat-mini-card">${renderCardHtml(c, b5)}</div>`;
          }).join('')}</div>`
        : '';

      const eqBarHtml = activeEquities && activeEquities[p.id]
        ? buildSeatEquityBarHtml(activeEquities[p.id], isRunout && runoutView.surgedSeats.has(p.id), false)
        : '';

      let actCls = '';
      let actLabel = vis.lastAction || '';
      if ((isRunout || isRitVote) && !p.folded && !vis.eliminated) {
        actCls = 'allin';
        const eqInfo = activeEquities && activeEquities[p.id];
        actLabel = eqInfo && eqInfo.bestCatName ? `ALL-IN · ${eqInfo.bestCatName}` : 'ALL-IN';
      } else if (p.sittingOut) { actCls = 'dc'; actLabel = '暂离观战'; }
      else if (p.disconnected) { actCls = 'dc'; actLabel = '重连中…'; }
      else if (p.waitNextHand) { actCls = 'fold'; actLabel = '已复活 · 下一手自动入局'; }
      else if (p.folded) { actCls = 'fold'; actLabel = actLabel || '弃牌'; }
      else if (isFoldWinReveal) { actCls = 'show'; actLabel = st.foldWinShow.revealedIndices.length >= 2 ? '亮出底牌' : '亮出 1 张'; }
      else if (isWinner) actCls = 'win';
      else if (p.allIn) actCls = 'allin';
      else if (/加注|下注/.test(actLabel)) actCls = 'raise';

      const actBadge = isAiThinking
        ? '<span class="seat-thinking-pill">思考中<span class="think-dots"><i></i><i></i><i></i></span></span>'
        : (actLabel ? `<span class="seat-action-tag ${actCls}">${actLabel}</span>` : '');
      const avId = p.avatar || (window.HoldemRoster ? window.HoldemRoster.DEFAULT_AVATAR_ID : 'lebron');
      const oppAvatarHtml = window.HoldemAvatars
        ? window.HoldemAvatars.renderAvatarHtml(avId, { showBadge: false })
        : `<div class="seat-avatar" style="background:${AVATAR_COLORS[p.id % AVATAR_COLORS.length]};">${p.name.slice(0, 1).toUpperCase()}</div>`;

      oppHtml.push(`
        <div class="seat-node ${p.folded ? 'folded' : ''} ${vis.isVisuallyBusted ? 'eliminated' : ''} ${isTurn ? 'active-turn' : ''} ${isAiThinking ? 'ai-thinking' : ''} ${isWinner ? 'winner' : ''}"
             data-seat-id="${p.id}" data-visually-busted="${vis.isVisuallyBusted ? '1' : '0'}"
             style="left:${(sl.seatX * 100).toFixed(2)}%;top:${(sl.seatY * 100).toFixed(2)}%;">
          <div class="seat-plate">
            ${roleHtml}
            <div class="seat-info">
              <span class="seat-name">${p.name}</span>
              <span class="seat-chips">${fmtNum(vis.chips)}</span>
            </div>
            <div class="seat-avatar-wrap">${oppAvatarHtml}</div>
          </div>
          ${eqBarHtml}
          ${actBadge}
          ${cardsHtml}
        </div>
      `);
    }
    const nextOppHtml = oppHtml.join('');
    if (el.seatsLayer.dataset.lastHtml !== nextOppHtml) {
      el.seatsLayer.dataset.lastHtml = nextOppHtml;
      el.seatsLayer.innerHTML = nextOppHtml;
    }

    if (hero) {
      const heroVis = getEffectiveSeatVisual(hero, isRunout);
      const heroKey = (hero.cards || []).map(c => c.hidden ? 'H' : `${c.rank}${c.suit}${heroGlowSet.has(cardStrKey(c)) ? '_GL' : ''}`).join('_');
      if (el.heroCardsFan.dataset.heroKey !== heroKey) {
        el.heroCardsFan.dataset.heroKey = heroKey;
        el.heroCardsFan.innerHTML = (hero.cards || []).map(c => {
          const isGlow = heroGlowSet.has(cardStrKey(c));
          return `<div class="hero-card-wrap">${renderCardHtml(c, isGlow)}</div>`;
        }).join('');
      }

      el.heroNameChips.textContent = `${hero.name} · ${fmtNum(heroVis.chips)}`;
      if (el.heroAvatarBox) {
        el.heroAvatarBox.classList.toggle('eliminated', heroVis.isVisuallyBusted);
        el.heroAvatarBox.dataset.visuallyBusted = heroVis.isVisuallyBusted ? '1' : '0';
      }
      if (el.heroRoleBadge) {
        if (hero.id === st.sbIdx) {
          el.heroRoleBadge.className = 'hero-role-badge sb';
          el.heroRoleBadge.textContent = 'SB 小盲';
        } else if (hero.id === st.bbIdx) {
          el.heroRoleBadge.className = 'hero-role-badge bb';
          el.heroRoleBadge.textContent = 'BB 大盲';
        } else if (hero.id === st.dealerIdx) {
          el.heroRoleBadge.className = 'hero-role-badge dealer';
          el.heroRoleBadge.textContent = 'D 庄';
        } else {
          el.heroRoleBadge.className = 'hero-role-badge hidden';
          el.heroRoleBadge.textContent = '';
        }
      }
      if (el.heroAvatarBox && window.HoldemAvatars) {
        const heroAvId = (hero.avatar && window.HoldemRoster && window.HoldemRoster.isValidAvatarId(hero.avatar))
          ? hero.avatar
          : selectedAvatarId;
        if (el.heroAvatarBox.dataset.avatarId !== heroAvId) {
          el.heroAvatarBox.dataset.avatarId = heroAvId;
          el.heroAvatarBox.innerHTML = window.HoldemAvatars.renderAvatarHtml(heroAvId, { showBadge: true });
        }
      }
      const isHeroFoldedInHand = !!(hero.folded && !st.handOver);
      if (el.heroCardsFan) el.heroCardsFan.style.opacity = isHeroFoldedInHand ? '0.45' : '1';
      const isSoloDealing = activeTransport === 'solo' && !!solo.ceremonyActive;
      const isHeroTurn = !isRunout && !isRitVote && !isSoloDealing && !(activeTransport === 'solo' && soloPaused) && !st.handOver && st.turnIdx === hero.id && !hero.folded && !hero.allIn && !hero.waitNextHand && Array.isArray(hero.cards) && hero.cards.length === 2;
      el.heroNameplate.classList.toggle('active-turn', isHeroTurn);

      updateTurnClock(st, isHeroTurn);

      // Live Hero All-in Equity Bar during Runout & RIT Vote
      if (el.heroAllinEq) {
        if (activeEquities && activeEquities[hero.id]) {
          const eqInfo = activeEquities[hero.id];
          el.heroAllinEq.className = [
            'seat-eq-bar hero-eq-bar',
            eqInfo.isLeader ? 'leading' : (eqInfo.isDrawingDead ? 'dead' : 'trailing'),
            isRunout && runoutView.surgedSeats.has(hero.id) ? 'eq-surge' : ''
          ].filter(Boolean).join(' ');
          const pct = Math.max(0, Math.min(100, Math.round(eqInfo.pct || 0)));
          const outsHtml = eqInfo.outsText ? `<span class="seat-eq-outs">${eqInfo.outsText}</span>` : '';
          el.heroAllinEq.innerHTML = `<span class="seat-eq-pct">${pct}%</span><div class="seat-eq-track"><div class="seat-eq-fill" style="width:${pct}%;"></div></div>${outsHtml}`;
        } else {
          el.heroAllinEq.classList.add('hidden');
        }
      }

      const activeBoardForOuts = (isRunout && runoutView.ritMode === 'twice' && runoutView.activeBoardNum === 2)
        ? effectiveComm2
        : effectiveComm;
      const outsExtraDead = (isRunout && runoutView.ritMode === 'twice' && runoutView.activeBoardNum === 2)
        ? runoutView.board1DeadCards
        : [];
      if (!hero.folded && hero.cards && hero.cards.length === 2 && !hero.cards[0].hidden && activeBoardForOuts && (activeBoardForOuts.length === 3 || activeBoardForOuts.length === 4)) {
        const outsRes = window.HoldemOuts.calculateOuts(hero.cards, activeBoardForOuts, outsExtraDead);
        if (outsRes && outsRes.active) {
          el.outsPanel.classList.remove('hidden');
          el.outsMiniTop.textContent = outsRes.cardTop;
          el.outsMiniMain.textContent = outsRes.cardMain;
          el.outsMiniCard.classList.toggle('dark', !outsRes.isRed);
          el.outsSub.textContent = outsRes.subBadge;
        } else {
          el.outsPanel.classList.add('hidden');
        }
      } else {
        el.outsPanel.classList.add('hidden');
      }

      if (!hero.folded && hero.cards && hero.cards.length === 2 && !hero.cards[0].hidden) {
        if (activeEquities && activeEquities[hero.id]) {
          const eqInfo = activeEquities[hero.id];
          el.heroEquityPill.classList.remove('hidden');
          const tag = isDualBoard ? (runoutView.activeBoardNum === 2 ? '第二道胜率' : '第一道胜率') : '跑马胜率';
          el.heroEquityPill.textContent = `${eqInfo.bestCatName} · ${tag} ${eqInfo.pct}%`;
        } else {
          const ev = window.HoldemOuts.evaluateHand(hero.cards, effectiveComm || []);
          const oppCnt = Math.max(1, st.players.filter(p => p.id !== hero.id && !p.folded && !p.eliminated).length);
          const eqKey = `${heroKey}|${(effectiveComm || []).map(c => `${c.rank}${c.suit}`).join('')}|${oppCnt}`;
          if (eqKey !== cachedEquityKey) {
            cachedEquityKey = eqKey;
            cachedEquityVal = Math.round(window.HoldemOuts.estimateEquity(hero.cards, effectiveComm || [], oppCnt, 140) * 100);
          }
          el.heroEquityPill.classList.remove('hidden');
          el.heroEquityPill.textContent = `${ev.catName} · 胜率 ${cachedEquityVal}%`;
        }
      } else {
        el.heroEquityPill.classList.add('hidden');
      }

      if (el.heroChipHitbox) {
        if (heroVis.chips > 0 && renderer && typeof renderer.getHeroChipHitboxRect === 'function') {
          const r = renderer.getHeroChipHitboxRect();
          el.heroChipHitbox.style.left = `${r.left}px`;
          el.heroChipHitbox.style.top = `${r.top}px`;
          el.heroChipHitbox.style.width = `${r.width}px`;
          el.heroChipHitbox.style.height = `${r.height}px`;
          el.heroChipHitbox.classList.remove('hidden');
        } else {
          el.heroChipHitbox.classList.add('hidden');
        }
      }

      updateActionBar(st, hero, isHeroTurn);
      updateSettlementUI(st, hero);
      updateWinnerShowUI(st, hero);

      // Auto-sync AI Coach whenever Hero's turn begins or drawer is open and board/bet state changes!
      if (!isRunout && !isRitVote && !st.handOver && hero.cards && hero.cards.length === 2 && !hero.cards[0].hidden) {
        if (isHeroTurn || isReviewDrawerOpen()) {
          captureHeroReviewSnapshot(st, { autoRun: isReviewDrawerOpen() });
        }
      }
    }
  }

  // ===================== SHOWDOWN SETTLEMENT HOLD (winner banner + countdown + gold glow) =====================
  let settleTicker = null;
  let settleSkipBound = false;
  function ensureSettleUI() {
    let box = $('settle-overlay');
    const stageHost = document.querySelector('#table-landscape-shell .table-stage') || el.landscapeShell || el.tableView || document.body;
    if (!box) {
      box = document.createElement('div');
      box.id = 'settle-overlay';
      box.className = 'settle-overlay hidden';
      box.innerHTML = '<div id="settle-winners" class="settle-winners"></div><div class="settle-corner"><span id="settle-countdown"></span><button type="button" id="btn-settle-skip" class="settle-skip hidden">下一手 ›</button></div>';
      stageHost.appendChild(box);
    } else if (stageHost && box.parentElement !== stageHost) {
      stageHost.appendChild(box);
    }
    const skipBtn = $('btn-settle-skip');
    if (skipBtn && !settleSkipBound) {
      settleSkipBound = true;
      skipBtn.addEventListener('click', () => {
        if (activeTransport === 'solo' && solo.active && solo.handOver && !solo.tournamentOver) {
          soloScheduler.cancelTag('nextHand');
          soloStartNewHand();
        }
      });
    }
    return box;
  }
  function buildWinnerLines(st) {
    const ids = Array.isArray(st.winnerIds) ? st.winnerIds : [];
    const isTwice = !!(st.allinRunout && st.allinRunout.ritMode === 'twice');
    const potAmt = Number(st.lastPotWon || st.pot || 0);
    const lines = [];
    for (const id of ids) {
      const wp = st.players.find(p => p.id === id);
      if (!wp) continue;
      let text = '';
      if (isTwice) text = '跑两次获胜';
      else if (window.HoldemOuts && window.HoldemOuts.describeHand && wp.cards && wp.cards.length === 2 && !wp.cards[0].hidden) {
        text = window.HoldemOuts.describeHand(wp.cards, st.community || []);
      } else text = wp.handCat || '';
      const chipTag = (potAmt > 0 && ids.length === 1) ? ` · +${fmtNum(potAmt)}` : '';
      lines.push(`${wp.name} 胜出${text ? ' · ' + text : ''}${chipTag}`);
    }
    if (ids.length > 1 && potAmt > 0 && lines.length > 0) {
      lines[lines.length - 1] += `（平分 ${fmtNum(potAmt)}）`;
    }
    return lines;
  }
  function updateSettlementUI(st) {
    const box = ensureSettleUI();
    const contenders = st.players.filter(p => !p.folded && Array.isArray(p.cards) && p.cards.length === 2);
    const isShowdownResult = !!st.handOver && !st.tournamentOver && st.phase === 'showdown' && contenders.length > 1 &&
      Array.isArray(st.winnerIds) && st.winnerIds.length > 0 && !runoutView.active && Number(st.nextHandAt) > Date.now();
    if (!isShowdownResult) {
      box.classList.add('hidden');
      if (settleTicker) { clearInterval(settleTicker); settleTicker = null; }
      return;
    }
    // Keep golden best-5 glow of the winner alive for the whole hold; hide drama banner so banners never stack
    if (!winningBest5Set || winningBest5Set.size === 0) applyBest5HighlightForWinners(st.players, st.winnerIds, st.community);
    hideDramaBanner();
    box.classList.remove('hidden');
    $('settle-winners').innerHTML = buildWinnerLines(st).map(t => `<div class="settle-line">🏆 ${t}</div>`).join('');
    $('btn-settle-skip').classList.toggle('hidden', activeTransport !== 'solo' || !!st.myNeedsRevive);
    const suffix = st.myNeedsRevive ? 's 后进入复活' : 's 后下一手';
    const tick = () => {
      const left = Math.max(0, Math.ceil((Number(st.nextHandAt) - Date.now()) / 1000));
      $('settle-countdown').textContent = left > 0 ? `${left}${suffix}` : '';
      if (left <= 0) { box.classList.add('hidden'); if (settleTicker) { clearInterval(settleTicker); settleTicker = null; } }
    };
    tick();
    if (settleTicker) clearInterval(settleTicker);
    settleTicker = setInterval(tick, 250);
  }

  function updateTurnClock(st, isHeroTurn) {
    if (clockInterval) { clearInterval(clockInterval); clockInterval = null; }
    if (!isHeroTurn) {
      el.heroClock.classList.add('hidden');
      return;
    }
    el.heroClock.classList.remove('hidden');
    if (st.turnDeadline && st.turnDeadline > Date.now()) {
      const tick = () => {
        const rem = Math.max(0, Math.ceil((st.turnDeadline - Date.now()) / 1000));
        el.heroClockSec.textContent = `${rem}s`;
      };
      tick();
      clockInterval = setInterval(tick, 500);
    } else {
      el.heroClockSec.textContent = '轮到你';
    }
  }

  let raiseUIState = {
    min: 400,
    max: 100000,
    val: 600,
    step: 100,
    bb: 200,
    sb: 100,
    toCall: 0,
    presetsKey: ''
  };

  function setRaiseAmount(rawVal, snapToStep = true) {
    const min = raiseUIState.min;
    const max = raiseUIState.max;
    let v = Number(rawVal);
    if (!Number.isFinite(v)) v = min;
    if (snapToStep && v < max && v > min) {
      const step = Math.max(1, raiseUIState.step || 100);
      v = min + Math.round((v - min) / step) * step;
    }
    v = Math.max(min, Math.min(max, Math.round(v)));
    raiseUIState.val = v;

    if (el.raiseSlider) {
      el.raiseSlider.min = String(min);
      el.raiseSlider.max = String(max);
      el.raiseSlider.step = String(raiseUIState.step);
      el.raiseSlider.value = String(v);
    }

    const frac = max > min ? (v - min) / (max - min) : 1;
    const pct = Math.max(0, Math.min(100, frac * 100));
    if (el.raiseTrackFill) el.raiseTrackFill.style.width = `${pct.toFixed(2)}%`;
    if (el.raiseTrackThumb) el.raiseTrackThumb.style.left = `${pct.toFixed(2)}%`;

    const isAllIn = v >= max;
    const bbVal = v / Math.max(1, raiseUIState.bb);
    const bbStr = bbVal >= 20 ? `${Math.round(bbVal)} BB` : `${Number(bbVal.toFixed(1))} BB`;
    const verb = isAllIn ? '全下' : (raiseUIState.toCall === 0 ? '下注' : '加注至');

    if (el.raiseAmountDisplay) {
      el.raiseAmountDisplay.textContent = `${verb} ${fmtNum(v)} (${bbStr})`;
    }
    if (el.btnConfirmRaise) {
      el.btnConfirmRaise.textContent = isAllIn ? `确认全下 ${fmtNum(v)}` : `确认${raiseUIState.toCall === 0 ? '下注' : '加注'} ${fmtNum(v)}`;
      el.btnConfirmRaise.classList.toggle('allin-confirm', isAllIn);
    }
    if (el.btnRaiseMinus) el.btnRaiseMinus.disabled = v <= min;
    if (el.btnRaisePlus) el.btnRaisePlus.disabled = v >= max;

    if (el.raisePresetsGrid) {
      el.raisePresetsGrid.querySelectorAll('.preset-btn').forEach((btn) => {
        const bv = Number(btn.dataset.val);
        const isPresetAllin = btn.dataset.allin === '1';
        const isPresetMin = btn.dataset.min === '1';
        const match = isPresetAllin
          ? isAllIn
          : (isPresetMin ? (!btn.disabled && v === min && !isAllIn) : (!btn.disabled && bv === v && !isAllIn));
        btn.classList.toggle('selected', match);
      });
    }
  }

  function ensureAwaitPill() {
    let pill = $('await-next-pill');
    if (!pill) {
      pill = document.createElement('div');
      pill.id = 'await-next-pill';
      pill.className = 'await-next-pill hidden';
      pill.textContent = '已复活 · 下一手自动入局';
      const wrap = document.querySelector('.action-bar-wrap') || el.tableView;
      wrap.appendChild(pill);
    }
    return pill;
  }

  let winnerShowTicker = null;
  function updateWinnerShowUI(st, hero) {
    if (!el.winnerShowBar) return;
    const fws = st && st.foldWinShow;
    const canShow = !!(fws && fws.active && fws.canChoose && st.handOver && !st.tournamentOver && !runoutView.active &&
      hero && Array.isArray(hero.cards) && hero.cards.length === 2 && !hero.cards[0].hidden && !hero.cards[1].hidden);
    if (!canShow) {
      el.winnerShowBar.classList.add('hidden');
      if (winnerShowTicker) { clearInterval(winnerShowTicker); winnerShowTicker = null; }
      return;
    }
    el.winnerShowBar.classList.remove('hidden');
    const c0 = hero.cards[0];
    const c1 = hero.cards[1];
    const s0 = formatCardShort(c0);
    const s1 = formatCardShort(c1);
    if (el.btnShowLeft) {
      el.btnShowLeft.textContent = s0 ? `秀 ${s0}` : '秀左牌';
      el.btnShowLeft.classList.toggle('red-suit', c0.suit === '♥' || c0.suit === '♦');
    }
    if (el.btnShowRight) {
      el.btnShowRight.textContent = s1 ? `秀 ${s1}` : '秀右牌';
      el.btnShowRight.classList.toggle('red-suit', c1.suit === '♥' || c1.suit === '♦');
    }
    const tick = () => {
      const rem = Math.max(0, Math.ceil(((fws.expiresAt || 0) - Date.now()) / 1000));
      if (el.winnerShowTimer) el.winnerShowTimer.textContent = `${rem}s`;
      if (rem <= 0) {
        el.winnerShowBar.classList.add('hidden');
        if (winnerShowTicker) { clearInterval(winnerShowTicker); winnerShowTicker = null; }
      }
    };
    tick();
    if (winnerShowTicker) clearInterval(winnerShowTicker);
    winnerShowTicker = setInterval(tick, 250);
  }

  function submitWinnerShowCards(mode) {
    if (window.HoldemAudio) window.HoldemAudio.unlock();
    const cleanMode = String(mode || '').toLowerCase();
    if (!['both', 'left', 'right', 'muck'].includes(cleanMode)) return;
    if (el.winnerShowBar) el.winnerShowBar.classList.add('hidden');
    if (winnerShowTicker) { clearInterval(winnerShowTicker); winnerShowTicker = null; }
    if (activeTransport === 'online') {
      wsSend({ type: 'WINNER_SHOW_CARDS', mode: cleanMode });
    } else {
      soloHandleWinnerShowCards(cleanMode);
    }
  }

  function updateActionBar(st, hero, isHeroTurn) {
    const isRunout = runoutView.active;
    const isRitVote = !!(st.ritState && st.ritState.active);
    const isShowPromptOpen = !!(st.foldWinShow && st.foldWinShow.active && st.foldWinShow.canChoose && st.handOver && !st.tournamentOver);
    const needCashRevive = !isRunout && !isRitVote && st.format === 'cash' && !!st.handOver && !!(st.myNeedsRevive || hero.needsRevive) && hero.chips <= 0;
    const showSitIn = !isRunout && !isRitVote && activeTransport === 'online' && !!(st.mySittingOut || hero.sittingOut) && !needCashRevive && !st.tournamentOver;
    const showNextBtn = !isRunout && !isRitVote && !isShowPromptOpen && st.handOver && !st.tournamentOver && !needCashRevive && !showSitIn;
    el.btnLaunchRevive.classList.toggle('hidden', !needCashRevive);
    if (el.btnSitIn) el.btnSitIn.classList.toggle('hidden', !showSitIn);
    el.btnNextHand.classList.toggle('hidden', !showNextBtn);
    el.recoveryBanner.classList.toggle('hidden', !needCashRevive && !showSitIn && !showNextBtn);

    // Hard-hide the whole action bar for a seat without cards (revived / waiting for next deal)
    const noCards = !!hero.waitNextHand || !(Array.isArray(hero.cards) && hero.cards.length === 2);
    const actionBarEl = $('action-bar');
    if (actionBarEl) actionBarEl.classList.toggle('await-next-hand', !!hero.waitNextHand);
    const awaitPill = ensureAwaitPill();
    awaitPill.classList.toggle('hidden', !hero.waitNextHand);
    if (noCards && hero.waitNextHand) isHeroTurn = false;

    // NEVER rebuild the 4 main button DOM nodes — only update textContent & disabled in-place to eliminate swallowed taps!
    if (!isHeroTurn) {
      el.raisePopover.classList.add('hidden');
      raiseUIState.presetsKey = '';
      el.btnFold.disabled = true;
      el.btnCall.disabled = true;
      el.btnRaise.disabled = true;
      el.btnAllin.disabled = true;
      el.btnFold.textContent = '弃牌';
      el.btnRaise.textContent = '加注';
      el.btnAllin.textContent = '全下';
      const isSoloDealing = activeTransport === 'solo' && !!solo.ceremonyActive;
      el.btnCall.textContent = (activeTransport === 'solo' && soloPaused)
        ? '牌局已暂停'
        : (showSitIn ? '暂离观战中'
          : (isRitVote ? '跑马选择中…'
            : (isRunout ? 'ALL-IN 跑马中…'
              : (isSoloDealing ? '荷官发牌中…'
                : (hero.folded && !st.handOver ? '本手已弃牌' : '等待行动')))));
      return;
    }

    // If an online action is currently in flight, keep immediate sending feedback visible & prevent accidental double-tap
    if (activeTransport === 'online' && pendingOnlineAction) {
      el.btnFold.disabled = true;
      el.btnCall.disabled = true;
      el.btnRaise.disabled = true;
      el.btnAllin.disabled = true;
      return;
    }

    const bbVal = Math.max(1, Number(st.bb) || 200);
    const curBetVal = Math.max(0, Number(st.currentBet) || 0);
    const heroBetVal = Math.max(0, Number(hero.bet) || 0);
    const toCall = Math.max(0, curBetVal - heroBetVal);
    const maxTotal = heroBetVal + Math.max(0, Number(hero.chips) || 0);
    const minRaiseDelta = Math.max(bbVal, Number(st.minRaise) || bbVal);
    // Exact legal minimum bet/raise total: 1 BB when postflop unopened (currentBet === 0); currentBet + max(BB, lastRaiseDelta) otherwise; clamped to maxTotal
    const minRaiseTo = curBetVal === 0
      ? Math.min(maxTotal, bbVal)
      : Math.min(maxTotal, curBetVal + minRaiseDelta);
    const canRaise = hero.chips > toCall && maxTotal > curBetVal;

    el.btnFold.disabled = false;
    el.btnCall.disabled = false;
    el.btnRaise.disabled = !canRaise;
    el.btnAllin.disabled = hero.chips <= 0;

    el.btnFold.textContent = '弃牌';
    el.btnCall.textContent = toCall === 0 ? '过牌' : (toCall >= hero.chips ? `跟注 ${fmtNum(hero.chips)}` : `跟注 ${fmtNum(toCall)}`);
    el.btnRaise.textContent = toCall === 0 ? '下注' : '加注';
    el.btnAllin.textContent = '全下';

    const activeOpps = st.players.filter(o => o.id !== hero.id && !o.folded && !o.eliminated);
    const maxOpp = activeOpps.length ? Math.max(...activeOpps.map(o => o.chips + o.bet)) : maxTotal;
    const effStackBB = Math.min(maxTotal, maxOpp) / bbVal;
    const potAfterCall = Math.max(bbVal, (Number(st.pot) || 0) + toCall);
    const step = Math.max(5, st.sb || Math.floor(bbVal / 2) || 25);

    const clampPreset = (raw, label, isAllIn = false) => {
      if (isAllIn) return { label, val: maxTotal, disabled: false, isAllIn: true, isMin: false };
      const r = roundToStep(raw, bbVal);
      const disabled = r > maxTotal || r < minRaiseTo;
      return { label, val: Math.min(maxTotal, Math.max(minRaiseTo, r)), disabled, isAllIn: false, isMin: false };
    };

    const minPreset = { label: '最小', val: minRaiseTo, disabled: false, isAllIn: false, isMin: true };
    let tagLabel;
    let isThreeCol = false;
    if (st.phase === 'preflop' && st.preflopRaiseCount === 0) {
      tagLabel = effStackBB <= 45 ? `翻前开池 · 短码 ${Math.round(effStackBB)}BB` : '翻前开池';
      isThreeCol = true;
      raisePresets = [
        minPreset,
        clampPreset(bbVal * 2.5, '2.5BB'),
        clampPreset(bbVal * 3.0, '3BB'),
        clampPreset(bbVal * 4.0, '4BB'),
        clampPreset(curBetVal + potAfterCall, '满池'),
        clampPreset(maxTotal, '全下', true)
      ];
    } else if (st.phase === 'preflop') {
      tagLabel = st.preflopRaiseCount >= 2 ? '翻前 4-Bet' : '翻前 3-Bet';
      isThreeCol = true;
      const baseBet = Math.max(bbVal, curBetVal);
      raisePresets = [
        minPreset,
        clampPreset(baseBet * 2.2, '2.2x'),
        clampPreset(baseBet * 3.0, '3x'),
        clampPreset(baseBet * 4.0, '4x'),
        clampPreset(curBetVal + potAfterCall, '满池'),
        clampPreset(maxTotal, '全下', true)
      ];
    } else {
      tagLabel = st.preflopRaiseCount >= 2
        ? `3BP 底池 · ${fmtNum(st.pot)}`
        : (effStackBB <= 45 ? `短码 ${Math.round(effStackBB)}BB · 池 ${fmtNum(st.pot)}` : `底池 ${fmtNum(st.pot)}`);
      isThreeCol = false;
      raisePresets = [
        minPreset,
        clampPreset(curBetVal + potAfterCall * (1 / 3), '1/3 池'),
        clampPreset(curBetVal + potAfterCall * 0.5, '1/2 池'),
        clampPreset(curBetVal + potAfterCall * (2 / 3), '2/3 池'),
        clampPreset(curBetVal + potAfterCall * 0.75, '3/4 池'),
        clampPreset(curBetVal + potAfterCall * 1.0, '满池'),
        clampPreset(curBetVal + potAfterCall * 1.5, '1.5x 池'),
        clampPreset(maxTotal, '全下', true)
      ];
    }

    el.raiseContextTag.textContent = tagLabel;

    const pKey = `${st.handNumber}_${st.phase}_${st.preflopRaiseCount || 0}_${curBetVal}_${toCall}_${minRaiseTo}_${maxTotal}_${st.pot}`;
    const needRebuild = pKey !== raiseUIState.presetsKey;
    raiseUIState.min = minRaiseTo;
    raiseUIState.max = maxTotal;
    raiseUIState.step = step;
    raiseUIState.bb = bbVal;
    raiseUIState.sb = Math.max(1, st.sb || 100);
    raiseUIState.toCall = toCall;

    if (needRebuild && el.raisePresetsGrid) {
      raiseUIState.presetsKey = pKey;
      el.raisePresetsGrid.classList.toggle('cols-3', isThreeCol);
      el.raisePresetsGrid.innerHTML = '';
      for (const pr of raisePresets) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `preset-btn${pr.isAllIn ? ' allin-preset' : ''}${pr.isMin ? ' min-preset' : ''}`;
        b.textContent = pr.label;
        b.dataset.val = String(pr.val);
        b.dataset.allin = pr.isAllIn ? '1' : '0';
        b.dataset.min = pr.isMin ? '1' : '0';
        b.disabled = !!pr.disabled;
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          if (pr.isMin) {
            setRaiseAmount(raiseUIState.min, false);
          } else if (pr.isAllIn) {
            setRaiseAmount(raiseUIState.max, false);
          } else {
            setRaiseAmount(pr.val, true);
          }
        });
        el.raisePresetsGrid.appendChild(b);
      }
      const defPreset = raisePresets.find((p, idx) => idx > 0 && !p.disabled && !p.isAllIn) || raisePresets[0];
      setRaiseAmount(defPreset ? defPreset.val : minRaiseTo, false);
    } else {
      setRaiseAmount(raiseUIState.val, false);
    }
  }

  const HERO_VALID_ACTIONS = new Set(['fold', 'check', 'call', 'raise', 'allin']);
  function submitHeroAction(act, raiseTo = 0) {
    if (window.HoldemAudio) window.HoldemAudio.unlock();
    el.raisePopover.classList.add('hidden');
    const cleanAct = String(act || '').toLowerCase();
    if (!HERO_VALID_ACTIONS.has(cleanAct)) return;
    if (activeTransport === 'online' && pendingOnlineAction) return;
    const st = getCurrentViewState();
    const myId = st && typeof st.mySeatId === 'number' && st.mySeatId >= 0 ? st.mySeatId : 0;
    const hero = st && Array.isArray(st.players) ? st.players.find(p => p.id === myId) : null;
    if (!st || st.handOver || st.turnIdx !== myId || !hero || hero.folded || hero.allIn || hero.waitNextHand || hero.eliminated) return;
    if (!Array.isArray(hero.cards) || hero.cards.length !== 2) return;
    if (!Number.isFinite(hero.chips) || !Number.isFinite(hero.bet)) return;
    const safeRaiseTo = cleanAct === 'raise' ? Math.round(Number(raiseTo) || 0) : 0;
    if (cleanAct === 'raise' && !(safeRaiseTo > 0)) return;
    if (activeTransport === 'online') {
      // Immediate tactile visual feedback + 2s auto-unlock anti-double-tap guard
      const targetBtn = cleanAct === 'fold' ? el.btnFold
        : ((cleanAct === 'check' || cleanAct === 'call') ? el.btnCall
          : (cleanAct === 'raise' ? el.btnRaise : el.btnAllin));
      el.btnFold.disabled = true;
      el.btnCall.disabled = true;
      el.btnRaise.disabled = true;
      el.btnAllin.disabled = true;
      if (targetBtn) {
        targetBtn.classList.add('sending');
        targetBtn.textContent = '发送中…';
      }
      pendingOnlineAction = {
        act: cleanAct,
        handId: st.handId || '',
        stateVer: Number(st.stateVersion) || 0,
        timer: setTimeout(() => clearPendingOnlineAction(true), 2000)
      };
      wsSend({ type: 'action', action: cleanAct, raiseTo: safeRaiseTo });
    } else {
      soloApplyAction(0, cleanAct, safeRaiseTo);
    }
  }

  // ===================== AI 复盘 / GTO 教练（两页切换：极速总结 | 详细分析） =====================
  const POS_TABLES_BY_N = {
    2: ['BTN', 'BB'],
    3: ['BTN', 'SB', 'BB'],
    4: ['BTN', 'SB', 'BB', 'UTG'],
    5: ['BTN', 'SB', 'BB', 'UTG', 'CO'],
    6: ['BTN', 'SB', 'BB', 'UTG', 'HJ', 'CO'],
    7: ['BTN', 'SB', 'BB', 'UTG', 'MP', 'HJ', 'CO'],
    8: ['BTN', 'SB', 'BB', 'UTG', 'UTG+1', 'MP', 'HJ', 'CO'],
    9: ['BTN', 'SB', 'BB', 'UTG', 'UTG+1', 'MP', 'LJ', 'HJ', 'CO']
  };

  function computeSeatPosLabel(players, dealerIdx, seatId) {
    const alive = (players || []).filter(p => !p.eliminated);
    if (!alive.length) return 'BTN';
    let dPos = alive.findIndex(p => p.id === dealerIdx);
    if (dPos < 0) dPos = 0;
    const tPos = alive.findIndex(p => p.id === seatId);
    if (tPos < 0) return 'CO';
    const offset = (tPos - dPos + alive.length) % alive.length;
    const tbl = POS_TABLES_BY_N[Math.min(9, Math.max(2, alive.length))] || POS_TABLES_BY_N[9];
    return tbl[offset] || 'MP';
  }

  function switchReviewTab(tabName) {
    const isDetail = tabName === 'detail';
    if (el.btnTabQuick) {
      el.btnTabQuick.classList.toggle('active', !isDetail);
      el.btnTabQuick.setAttribute('aria-selected', String(!isDetail));
    }
    if (el.btnTabDetail) {
      el.btnTabDetail.classList.toggle('active', isDetail);
      el.btnTabDetail.setAttribute('aria-selected', String(isDetail));
    }
    if (el.reviewPageQuick) el.reviewPageQuick.classList.toggle('hidden', isDetail);
    if (el.reviewPageDetail) el.reviewPageDetail.classList.toggle('hidden', !isDetail);
  }

  let reviewRequestSeq = 0;

  function isReviewDrawerOpen() {
    return !!(el.reviewBackdrop && !el.reviewBackdrop.classList.contains('hidden'));
  }

  function setReviewSourceBadge(mode) {
    if (!el.reviewSourceTag) return;
    if (!mode) {
      el.reviewSourceTag.classList.add('hidden');
      return;
    }
    el.reviewSourceTag.classList.remove('hidden');
    el.reviewSourceTag.textContent = 'Solver 实时';
    el.reviewSourceTag.classList.remove('offline');
  }

  function captureHeroReviewSnapshot(st, opts = {}) {
    if (!st || !Array.isArray(st.players) || !st.players.length) return null;
    const mySeatId = (typeof st.mySeatId === 'number' && st.mySeatId >= 0) ? st.mySeatId : 0;
    const hero = st.players.find(p => p.id === mySeatId) || st.players[0];
    if (!hero || !hero.cards || hero.cards.length < 2 || hero.cards[0].hidden) return null;

    const activeOpps = st.players.filter(o => o.id !== hero.id && !o.folded && !o.eliminated);
    const seatedAlive = st.players.filter(o => !o.eliminated).length;
    const maxOpp = activeOpps.length ? Math.max(...activeOpps.map(o => o.chips + o.bet)) : (hero.chips + hero.bet);
    const effStackBB = Math.min(hero.chips + hero.bet, maxOpp) / Math.max(1, st.bb || 200);

    const heroPos = computeSeatPosLabel(st.players, st.dealerIdx, hero.id);
    const toCall = Math.max(0, (st.currentBet || 0) - (hero.bet || 0));
    let primaryOpp = null;
    if (toCall > 0) {
      primaryOpp = activeOpps.find(o => o.bet === st.currentBet && o.bet > 0)
        || activeOpps.find(o => /加注|下注|全下/.test(o.lastAction || ''))
        || activeOpps[0] || null;
    } else {
      primaryOpp = activeOpps[0] || null;
    }
    const villainPos = primaryOpp ? computeSeatPosLabel(st.players, st.dealerIdx, primaryOpp.id) : '';
    let primaryOppStats = null;
    let oppActionLine = [];
    let handActionLog = [];
    let flopCheckedThrough = false;
    if (activeTransport === 'solo') {
      if (primaryOpp && solo.players[primaryOpp.id]) {
        primaryOppStats = solo.players[primaryOpp.id].stats || null;
        oppActionLine = (solo.players[primaryOpp.id].handLine || []).slice();
      }
      handActionLog = Array.isArray(solo.handActionLog) ? solo.handActionLog.slice() : [];
      flopCheckedThrough = !solo.flopBetOccurred;
    } else {
      handActionLog = Array.isArray(st.handActionLog) ? st.handActionLog.slice() : [];
      flopCheckedThrough = !!st.flopCheckedThrough;
    }

    const comm = Array.isArray(st.community) ? st.community : [];
    const bbVal = st.bb || 200;
    const isPreflopSnap = (st.phase === 'preflop') || comm.length === 0;
    const limpersInPot = (isPreflopSnap && (st.preflopRaiseCount || 0) === 0)
      ? st.players.filter(o => !o.eliminated && !o.folded && o.id !== hero.id && o.id !== st.bbIdx && (o.bet || 0) >= bbVal).length
      : 0;
    const commKey = comm.map(c => `${c.rank}${c.suit}`).join('');
    const heroCardsKey = hero.cards.map(c => `${c.rank}${c.suit}`).join('');
    const spotKey = `${st.handNumber || 0}|${st.phase || 'preflop'}|${commKey}|${heroCardsKey}|${st.pot || 0}|${toCall}|${st.currentBet || 0}|${hero.chips || 0}|${activeOpps.length}|${limpersInPot}|${handActionLog.length}`;

    if (!opts.forceNew && reviewSnapshots.length > 0 && reviewSnapshots[0].spotKey === spotKey) {
      return { snap: reviewSnapshots[0], changed: false };
    }

    const phaseLabel = String(st.phase || 'preflop').toUpperCase();
    const snap = {
      id: `${st.handNumber || 0}_${st.phase || 'preflop'}_${Date.now()}`,
      spotKey,
      label: `第${st.handNumber || 1}手 · ${phaseLabel} (${hero.cards.map(c => (RANK_TEXT[c.rank] || c.rank) + c.suit).join(' ')})`,
      payload: {
        phase: st.phase || (comm.length === 0 ? 'preflop' : (comm.length === 3 ? 'flop' : (comm.length === 4 ? 'turn' : 'river'))),
        community: comm.slice(),
        holeCards: hero.cards.slice(),
        toCall,
        pot: Math.max(bbVal, st.pot || 0),
        bb: bbVal,
        chips: hero.chips || 0,
        bet: hero.bet || 0,
        minRaise: st.minRaise || bbVal,
        tableSize: Math.max(2, seatedAlive),
        activeOpps: Math.max(1, activeOpps.length),
        facingAllIn: toCall > 0 && activeOpps.some(o => o.allIn && o.bet >= (st.currentBet || 0)),
        pos: heroPos,
        villainPos,
        villainPersonaId: primaryOpp ? (primaryOpp.personaId || (primaryOpp.isAI ? primaryOpp.avatar : null)) : null,
        isIP: hero.id === st.dealerIdx || heroPos === 'BTN' || heroPos === 'CO',
        isPFA: st.preflopAggressorIdx === hero.id,
        is3BetPot: (st.preflopRaiseCount || 0) >= 2,
        preflopRaiseCount: st.preflopRaiseCount || 0,
        limpersInPot,
        effStackBB,
        isTournament: st.format === 'tournament',
        heroId: hero.id,
        primaryOppId: primaryOpp ? primaryOpp.id : null,
        activeOppIds: activeOpps.map(o => o.id),
        primaryOppStats,
        oppActionLine,
        handActionLog,
        flopCheckedThrough
      },
      userAction: null
    };
    reviewSnapshots.unshift(snap);
    if (reviewSnapshots.length > 20) reviewSnapshots.pop();
    refreshReviewSelect();
    if (el.reviewSpotSelect) el.reviewSpotSelect.value = '0';

    // If AI Coach panel is ALREADY open when a new Hero turn / street / raise arrives, auto-recalculate immediately!
    if (opts.autoRun !== false && isReviewDrawerOpen()) {
      runGtoReview(0);
    }
    return { snap, changed: true };
  }

  function refreshReviewSelect() {
    if (!el.reviewSpotSelect) return;
    if (!reviewSnapshots.length) {
      el.reviewSpotSelect.innerHTML = '<option value="">暂无节点</option>';
      return;
    }
    el.reviewSpotSelect.innerHTML = reviewSnapshots.map((s, idx) =>
      `<option value="${idx}">${s.label}${s.userAction ? ' [' + s.userAction + ']' : ''}</option>`
    ).join('');
  }

  function renderReviewPages(data) {
    setReviewSourceBadge('online');
    const qs = (data && data.quickSummary) || {};
    const actCls = `act-${qs.actionType || 'check'}`;
    if (el.reviewPageQuick) {
      el.reviewPageQuick.innerHTML = `
        <div class="qs-headline-banner ${actCls}">${qs.headline || '推荐：稳健观察'}</div>
        <div class="qs-list">
          <div class="qs-row"><span class="qs-label">公共牌</span><span class="qs-text">${qs.board || '—'}</span></div>
          <div class="qs-row"><span class="qs-label">我手牌</span><span class="qs-text">${qs.heroHand || '—'}</span></div>
          <div class="qs-row"><span class="qs-label">对手行动</span><span class="qs-text">${qs.villainAction || '—'}</span></div>
          <div class="qs-row"><span class="qs-label">猜他拿啥</span><span class="qs-text">${qs.villainGuess || '—'}</span></div>
          <div class="qs-row highlight"><span class="qs-label">建议行动</span><span class="qs-text">${qs.action || '—'}</span></div>
        </div>
        <button type="button" id="btn-qs-goto-detail" class="qs-goto-detail-btn">看详细 GTO 数据 ›</button>
      `;
      const goBtn = $('btn-qs-goto-detail');
      if (goBtn) goBtn.addEventListener('click', () => switchReviewTab('detail'));
    }

    const r = (data && data.fiveDimReview) || {};
    const mix = (data && data.mix) || { fold: 0, call: 0, raise: 0, allin: 0 };
    const chartDist = data && data.flopChart && data.flopChart.rangeDist ? data.flopChart.rangeDist : null;

    let freqBarHtml = '';
    if (chartDist) {
      const colors = { allin: '#dc2626', b150: '#b91c1c', b125: '#ea580c', b100: '#ea580c', b90: '#d97706', b75: '#d97706', b60: '#f59e0b', b50: '#f59e0b', b33: '#2563eb', b30: '#2563eb', b25: '#2563eb', chk: '#475569' };
      freqBarHtml = `<div class="gto-freq-bar">${Object.entries(chartDist).filter(([, v]) => v > 1).map(([k, v]) =>
        `<div class="gto-seg" style="width:${v}%;background:${colors[k] || '#334155'};">${k} ${Math.round(v)}%</div>`
      ).join('')}</div>`;
    } else {
      freqBarHtml = `<div class="gto-freq-bar">
        ${mix.fold > 0 ? `<div class="gto-seg" style="width:${mix.fold}%;background:#64748b;">弃 ${mix.fold}%</div>` : ''}
        ${mix.call > 0 ? `<div class="gto-seg" style="width:${mix.call}%;background:#16a34a;">跟/过 ${mix.call}%</div>` : ''}
        ${mix.raise > 0 ? `<div class="gto-seg" style="width:${mix.raise}%;background:#d97706;">加注 ${mix.raise}%</div>` : ''}
        ${mix.allin > 0 ? `<div class="gto-seg" style="width:${mix.allin}%;background:#dc2626;">全下 ${mix.allin}%</div>` : ''}
      </div>`;
    }

    if (el.reviewPageDetail) {
      el.reviewPageDetail.innerHTML = `
        <div class="gto-box">
          <div class="gto-box-title">综合结论与理论频率</div>
          <div class="gto-box-text" style="font-weight:800;color:#0f172a;">${r.verdict || ''}</div>
          ${freqBarHtml}
          <div class="gto-box-text">${data.summary || ''}</div>
        </div>
        <div class="gto-box"><div class="gto-box-title">1. 牌面与 Solver 查表</div><div class="gto-box-text">${r.boardAndChart || ''}</div></div>
        <div class="gto-box"><div class="gto-box-title">2. 多人底池平衡</div><div class="gto-box-text">${r.multiwayBalance || ''}</div></div>
        <div class="gto-box"><div class="gto-box-title">3. 诈唬与阻断牌</div><div class="gto-box-text">${r.bluffValueAndBlockers || ''}</div></div>
        <div class="gto-box"><div class="gto-box-title">4. MDF 抓鸡与筹码深度</div><div class="gto-box-text">${r.mdfBluffCatchAndDepth || ''}</div></div>
        <div class="gto-box"><div class="gto-box-title">5. 多街故事与范围归属</div><div class="gto-box-text">${r.storyAndCoherence || ''}</div></div>
        <button type="button" id="btn-qs-back-quick" class="qs-back-quick-btn">‹ 返回极速总结</button>
      `;
      const backBtn = $('btn-qs-back-quick');
      if (backBtn) backBtn.addEventListener('click', () => switchReviewTab('quick'));
    }
  }

  async function runGtoReview(idx = 0, forceLiveCapture = false) {
    if (forceLiveCapture || !reviewSnapshots[idx]) {
      const curSt = getCurrentViewState();
      if (curSt) {
        captureHeroReviewSnapshot(curSt, { autoRun: false, forceNew: forceLiveCapture });
        idx = 0;
      }
    }
    const snap = reviewSnapshots[idx];
    if (!snap) {
      setReviewSourceBadge(null);
      const emptyHtml = '<div class="gto-box"><div class="gto-box-title">等待发牌中</div><div class="gto-box-text">本手发到你的底牌后将自动即时计算，也可随时点击右上角刷新。</div></div>';
      if (el.reviewPageQuick) el.reviewPageQuick.innerHTML = emptyHtml;
      if (el.reviewPageDetail) el.reviewPageDetail.innerHTML = emptyHtml;
      return;
    }

    const reqId = ++reviewRequestSeq;
    if (el.btnRefreshReview) el.btnRefreshReview.classList.add('spinning');

    // Never show stale/offline content: only a light waiting state until the Solver result arrives
    setReviewSourceBadge(null);
    const waitHtml = '<div class="gto-box"><div class="gto-box-title">⏳ Solver 实时计算中…</div><div class="gto-box-text">正在等待服务端 Solver 返回当前牌局的结果。</div></div>';
    if (el.reviewPageQuick) el.reviewPageQuick.innerHTML = waitHtml;
    if (el.reviewPageDetail) el.reviewPageDetail.innerHTML = waitHtml;

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId = setTimeout(() => {
      if (controller) controller.abort();
    }, 20000);

    try {
      const resp = await fetch('/api/gto-eval', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...snap.payload, userAction: snap.userAction }),
        signal: controller ? controller.signal : undefined
      });
      clearTimeout(timeoutId);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      if (!data || !data.ok || !data.quickSummary) throw new Error(data && data.error ? data.error : '评估数据异常');
      // Stale-result guard: request seq + hand/street/action-index spot key must still match the live snapshot
      if (reqId !== reviewRequestSeq || !reviewSnapshots[0] || reviewSnapshots[0].spotKey !== snap.spotKey) return;
      renderReviewPages(data);
    } catch (err) {
      clearTimeout(timeoutId);
      if (reqId !== reviewRequestSeq) return;
      console.warn('[AI Coach] Solver request failed:', err);
      const errHtml = '<div class="gto-box"><div class="gto-box-title">⚠️ 计算超时/失败</div><div class="gto-box-text">点击右上角刷新按钮重试。</div></div>';
      setReviewSourceBadge(null);
      if (el.reviewPageQuick) el.reviewPageQuick.innerHTML = errHtml;
      if (el.reviewPageDetail) el.reviewPageDetail.innerHTML = errHtml;
    } finally {
      if (reqId === reviewRequestSeq && el.btnRefreshReview) {
        el.btnRefreshReview.classList.remove('spinning');
      }
    }
  }

  let mttModalPeeked = false;

  function hideMttFinishModal() {
    mttModalPeeked = false;
    if (el.mttFinishModal) el.mttFinishModal.classList.add('hidden');
    if (el.btnMttReopen) el.btnMttReopen.classList.add('hidden');
  }

  function showMttFinishModal(title, sub, standings, opts = {}) {
    const isOnline = !!opts.isOnline;
    const isHost = !!opts.isHost;
    const roomCode = opts.roomCode || onlineRoomCode || '';
    const forceShow = opts.forceShow !== false;

    el.mttFinishTitle.textContent = title;
    el.mttFinishSub.textContent = sub;
    const medalFor = (rank) => (rank === 1 ? '🥇' : (rank === 2 ? '🥈' : (rank === 3 ? '🥉' : `#${rank}`)));
    el.mttStandingsList.innerHTML = (standings || []).map(s => `
      <div class="standing-row">
        <span>${medalFor(s.rank)} ${s.isAI ? '🤖' : '🧑'} ${s.name}</span>
        <span>${s.chips > 0 ? fmtNum(s.chips) + ' 筹码' : '已淘汰'}</span>
      </div>
    `).join('');

    if (el.mttRoomStatus) {
      el.mttRoomStatus.classList.toggle('hidden', !isOnline);
      if (isOnline) {
        el.mttRoomStatus.textContent = isHost
          ? `🏠 房号 ${roomCode} 已保留 · 你是房主，可直接开下一把或回准备大厅`
          : `🏠 房号 ${roomCode} 已保留 · 可继续聊天吐槽，等待房主开下一把`;
      }
    }
    if (el.mttHostActions) el.mttHostActions.classList.toggle('hidden', !(isOnline && isHost));
    if (el.mttGuestWait) el.mttGuestWait.classList.toggle('hidden', !(isOnline && !isHost));
    if (el.mttOnlineUtil) el.mttOnlineUtil.classList.toggle('hidden', !isOnline);
    if (el.mttSoloActions) el.mttSoloActions.classList.toggle('hidden', isOnline);

    if (isOnline && mttModalPeeked && !forceShow) {
      el.mttFinishModal.classList.add('hidden');
      if (el.btnMttReopen) el.btnMttReopen.classList.remove('hidden');
    } else {
      mttModalPeeked = false;
      el.mttFinishModal.classList.remove('hidden');
      if (el.btnMttReopen) el.btnMttReopen.classList.add('hidden');
    }
  }

  function syncMttFinishModalForOnlineState(st, forceShow = false) {
    if (!st || st.format !== 'tournament') return;
    const standings = Array.isArray(st.standings) ? st.standings : [];
    const meEntry = standings.find(s => s.id === st.mySeatId);
    const meRank = meEntry ? meEntry.rank : null;
    const title = meRank === 1
      ? '🏆 恭喜夺得联机 MTT 冠军！'
      : (meRank ? `联机锦标赛结束 · 第 ${meRank} 名` : '🏆 本场联机锦标赛已结束');
    const sub = `共进行 ${st.handNumber || 0} 手 · 终局盲注 ${st.sb || 100}/${st.bb || 200}`;
    showMttFinishModal(title, sub, standings, {
      isOnline: true,
      isHost: !!st.isHost,
      roomCode: st.roomCode || onlineRoomCode,
      forceShow
    });
  }

  function returnToLobby() {
    if (activeTransport === 'solo' && solo.active && !solo.tournamentOver) {
      saveSoloSnapshot();
    }
    clearSoloTimers();
    clearOnlineFxTimers();
    clearReconnectTimer();
    hideReconnectPill();
    resetRunoutView();
    resetSoloRitState();
    hideDramaBanner();
    clearSeatBubbles();
    winningBest5Set = new Set();
    if (settleTicker) { clearInterval(settleTicker); settleTicker = null; }
    const settleBox = $('settle-overlay');
    if (settleBox) settleBox.classList.add('hidden');
    if (winnerShowTicker) { clearInterval(winnerShowTicker); winnerShowTicker = null; }
    if (el.winnerShowBar) el.winnerShowBar.classList.add('hidden');
    clearPendingOnlineAction(false);
    if (el.seatsLayer) el.seatsLayer.dataset.lastHtml = '';
    if (ritVoteClockTimer) { clearInterval(ritVoteClockTimer); ritVoteClockTimer = null; }
    toggleChatPanel(false);
    resetChatState();
    soloPaused = false;
    soloPauseReason = null;
    if (soloScheduler.isPaused()) soloScheduler.resume();
    if (renderer) renderer.clearBurnPile();
    solo.active = false;
    if (window.HoldemRevive) window.HoldemRevive.closeHard();
    if (activeTransport === 'online') {
      intentionalDisconnect = true;
      reconnectInFlight = false;
      lastOnlineStateVersion = 0;
      if (ws && ws.readyState === WebSocket.OPEN) {
        wsSend({ type: 'leaveRoom' });
      }
      detachAndCloseSocket(ws);
      ws = null;
      onlineRoomCode = '';
      onlineState = null;
    }
    el.menuBackdrop.classList.add('hidden');
    el.reviewBackdrop.classList.add('hidden');
    hideMttFinishModal();
    el.tableView.classList.add('hidden');
    el.lobbyView.classList.remove('hidden');
    el.lobbyMainCard.classList.remove('hidden');
    el.waitingRoomCard.classList.add('hidden');
    syncSoloPauseUI();
    refreshLobbyResumeBar();
  }

  // ===================== EVENT WIRING =====================
  if (el.btnRitOnce) {
    el.btnRitOnce.addEventListener('click', () => {
      if (window.HoldemAudio) window.HoldemAudio.unlock();
      if (activeTransport === 'online') wsSend({ type: 'ritVote', choice: 'once' });
      else soloSubmitRitVote('once');
    });
  }
  if (el.btnRitTwice) {
    el.btnRitTwice.addEventListener('click', () => {
      if (window.HoldemAudio) window.HoldemAudio.unlock();
      if (activeTransport === 'online') wsSend({ type: 'ritVote', choice: 'twice' });
      else soloSubmitRitVote('twice');
    });
  }

  if (el.btnOpenChat) {
    el.btnOpenChat.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleChatPanel();
    });
  }
  if (el.btnCloseChat) {
    el.btnCloseChat.addEventListener('click', () => toggleChatPanel(false));
  }
  if (el.chatQuickPhrases) {
    el.chatQuickPhrases.querySelectorAll('.chat-phrase-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (window.HoldemAudio) window.HoldemAudio.unlock();
        sendChatText(btn.dataset.phrase || btn.textContent || '');
      });
    });
  }
  if (el.chatInputForm) {
    el.chatInputForm.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!el.chatInput) return;
      const val = el.chatInput.value || '';
      if (!val.trim()) return;
      if (window.HoldemAudio) window.HoldemAudio.unlock();
      sendChatText(val);
      el.chatInput.value = '';
    });
  }

  if (el.btnOpenAvatarPicker) {
    el.btnOpenAvatarPicker.addEventListener('click', openAvatarPicker);
  }
  if (el.btnCloseAvatarPicker) {
    el.btnCloseAvatarPicker.addEventListener('click', () => {
      if (el.avatarPickerBackdrop) el.avatarPickerBackdrop.classList.add('hidden');
    });
  }
  if (el.avatarPickerBackdrop) {
    el.avatarPickerBackdrop.addEventListener('click', (e) => {
      if (e.target === el.avatarPickerBackdrop) el.avatarPickerBackdrop.classList.add('hidden');
    });
  }
  if (el.avatarPickerTabs) {
    el.avatarPickerTabs.querySelectorAll('.av-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        el.avatarPickerTabs.querySelectorAll('.av-tab').forEach((t) => t.classList.remove('active'));
        tab.classList.add('active');
        renderAvatarPickerGrid(tab.dataset.group || 'all');
      });
    });
  }

  if (el.btnResumeSavedSolo) {
    el.btnResumeSavedSolo.addEventListener('click', () => {
      if (window.HoldemAudio) window.HoldemAudio.unlock();
      restoreSoloFromSnapshot();
    });
  }
  if (el.btnDiscardSavedSolo) {
    el.btnDiscardSavedSolo.addEventListener('click', () => {
      clearSoloSnapshot();
      refreshLobbyResumeBar();
    });
  }

  document.querySelectorAll('.mode-card').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.mode-card').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      selectedLobbyMode = btn.dataset.mode;
      const isOnline = selectedLobbyMode.startsWith('online_');
      el.soloConfigBar.classList.toggle('hidden', isOnline);
      el.onlineConfigBar.classList.toggle('hidden', !isOnline);
    });
  });

  $('btn-start-solo').addEventListener('click', () => {
    if (window.HoldemAudio) window.HoldemAudio.unlock();
    const fmt = selectedLobbyMode === 'solo_mtt' ? 'tournament' : 'cash';
    startSoloSession(fmt, Number(el.soloSeatsSelect.value) || 6, el.soloDiffSelect.value || 'master');
  });

  $('btn-create-online').addEventListener('click', () => {
    if (window.HoldemAudio) window.HoldemAudio.unlock();
    intentionalDisconnect = false;
    reconnectAttempt = 0;
    const fmt = selectedLobbyMode === 'online_mtt' ? 'tournament' : 'cash';
    const name = getPlayerNickname();
    const maxSeats = Number(el.onlineSeatsSelect.value) || 9;
    openWsSocket(() => {
      wsSend({ type: 'createRoom', format: fmt, maxSeats, aiDifficulty: 'master', name, playerToken, avatarId: selectedAvatarId });
    });
  });

  $('btn-join-online').addEventListener('click', () => {
    if (window.HoldemAudio) window.HoldemAudio.unlock();
    intentionalDisconnect = false;
    reconnectAttempt = 0;
    const code = (el.joinCodeInput.value || '').trim().toUpperCase();
    if (!code) { showToast('请输入房间号', 'amber'); return; }
    const name = getPlayerNickname();
    openWsSocket(() => {
      wsSend({ type: 'joinRoom', roomCode: code, name, playerToken, avatarId: selectedAvatarId });
    });
  });

  $('btn-wait-copy').addEventListener('click', () => {
    if (onlineRoomCode && navigator.clipboard) {
      navigator.clipboard.writeText(onlineRoomCode).catch(() => {});
      showToast(`已复制房号 ${onlineRoomCode}`, 'emerald');
    }
  });
  $('btn-wait-add-ai').addEventListener('click', () => wsSend({ type: 'addAI', difficulty: 'master' }));
  $('btn-wait-rem-ai').addEventListener('click', () => wsSend({ type: 'removeAI' }));
  $('btn-wait-start').addEventListener('click', () => wsSend({ type: 'startGame' }));
  $('btn-wait-leave').addEventListener('click', returnToLobby);

  el.btnFold.addEventListener('click', () => submitHeroAction('fold', 0)); // explicit Fold is ALWAYS a real fold
  el.btnCall.addEventListener('click', () => {
    const st = getCurrentViewState();
    const hero = st && Array.isArray(st.players) ? st.players.find(p => p.id === (st.mySeatId >= 0 ? st.mySeatId : 0)) : null;
    if (!st || !hero || !Number.isFinite(st.currentBet) || !Number.isFinite(hero.bet)) return;
    const toCall = Math.max(0, st.currentBet - hero.bet);
    submitHeroAction(toCall === 0 ? 'check' : 'call', 0);
  });
  el.btnRaise.addEventListener('click', () => {
    const opening = el.raisePopover.classList.contains('hidden');
    el.raisePopover.classList.toggle('hidden');
    if (opening) {
      setRaiseAmount(raiseUIState.val, false);
    }
  });
  el.btnAllin.addEventListener('click', () => submitHeroAction('allin', 0));

  if (el.btnShowBoth) el.btnShowBoth.addEventListener('click', () => submitWinnerShowCards('both'));
  if (el.btnShowLeft) el.btnShowLeft.addEventListener('click', () => submitWinnerShowCards('left'));
  if (el.btnShowRight) el.btnShowRight.addEventListener('click', () => submitWinnerShowCards('right'));
  if (el.btnShowMuck) el.btnShowMuck.addEventListener('click', () => submitWinnerShowCards('muck'));

  // 90°-Rotation-Safe Custom Pointer Slider + -/+ Steppers + Confirm/Cancel
  if (el.raiseCustomTrack) {
    let sliderPointerId = null;
    const applyTrackPointer = (clientX, clientY) => {
      const rect = el.raiseCustomTrack.getBoundingClientRect();
      let frac = 0;
      if (isTableRotated90) {
        // Under CSS rotate(90deg), visual left->right maps to physical top->bottom (clientY)!
        frac = rect.height > 1 ? (clientY - rect.top) / rect.height : 0;
      } else {
        frac = rect.width > 1 ? (clientX - rect.left) / rect.width : 0;
      }
      frac = Math.max(0, Math.min(1, frac));
      const target = raiseUIState.min + frac * (raiseUIState.max - raiseUIState.min);
      setRaiseAmount(target, frac < 0.995);
    };

    const onSliderMove = (e) => {
      if (sliderPointerId !== e.pointerId) return;
      applyTrackPointer(e.clientX, e.clientY);
    };
    const onSliderEnd = (e) => {
      if (sliderPointerId !== e.pointerId) return;
      sliderPointerId = null;
      window.removeEventListener('pointermove', onSliderMove);
      window.removeEventListener('pointerup', onSliderEnd);
      window.removeEventListener('pointercancel', onSliderEnd);
    };

    el.raiseCustomTrack.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      sliderPointerId = e.pointerId;
      applyTrackPointer(e.clientX, e.clientY);
      window.addEventListener('pointermove', onSliderMove, { passive: true });
      window.addEventListener('pointerup', onSliderEnd);
      window.addEventListener('pointercancel', onSliderEnd);
    });
    el.raiseCustomTrack.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
        e.preventDefault();
        setRaiseAmount(raiseUIState.val + raiseUIState.step, true);
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
        e.preventDefault();
        setRaiseAmount(raiseUIState.val - raiseUIState.step, true);
      }
    });
  }

  if (el.btnRaiseMinus) {
    el.btnRaiseMinus.addEventListener('click', () => {
      setRaiseAmount(raiseUIState.val - raiseUIState.step, true);
    });
  }
  if (el.btnRaisePlus) {
    el.btnRaisePlus.addEventListener('click', () => {
      setRaiseAmount(raiseUIState.val + raiseUIState.step, true);
    });
  }
  if (el.btnCancelRaise) {
    el.btnCancelRaise.addEventListener('click', () => {
      el.raisePopover.classList.add('hidden');
    });
  }
  el.raiseSlider.addEventListener('input', () => {
    setRaiseAmount(Number(el.raiseSlider.value), false);
  });
  $('btn-confirm-raise').addEventListener('click', () => {
    const val = Number(raiseUIState.val || (el.raiseSlider && el.raiseSlider.value) || 0);
    const maxVal = Number(raiseUIState.max || 0);
    if (!Number.isFinite(val) || val <= 0 || !Number.isFinite(maxVal) || maxVal <= 0) {
      el.raisePopover.classList.add('hidden');
      return;
    }
    if (val >= maxVal) submitHeroAction('allin', 0);
    else submitHeroAction('raise', val);
  });

  el.btnLaunchRevive.addEventListener('click', () => openCashReviveFlow());
  if (el.btnSitIn) {
    el.btnSitIn.addEventListener('click', () => {
      if (window.HoldemAudio) window.HoldemAudio.unlock();
      wsSend({ type: 'sitIn' });
    });
  }
  el.btnNextHand.addEventListener('click', () => {
    if (activeTransport === 'online') wsSend({ type: 'nextHand' });
    else soloStartNewHand();
  });

  $('btn-open-menu').addEventListener('click', () => {
    syncMenuToggles();
    el.menuBackdrop.classList.remove('hidden');
  });
  $('btn-close-menu').addEventListener('click', () => el.menuBackdrop.classList.add('hidden'));
  el.menuBackdrop.addEventListener('click', (e) => { if (e.target === el.menuBackdrop) el.menuBackdrop.classList.add('hidden'); });

  function syncMenuToggles() {
    const isMuted = window.HoldemAudio ? window.HoldemAudio.isMuted() : false;
    el.btnToggleMute.textContent = isMuted ? '已静音' : '已开启';
    el.btnToggleMute.classList.toggle('on', !isMuted);

    const is4c = document.body.classList.contains('four-color-deck');
    el.btnToggleFourcolor.textContent = is4c ? '已开启' : '已关闭';
    el.btnToggleFourcolor.classList.toggle('on', is4c);

    syncSoloPauseUI();
  }

  el.btnToggleMute.addEventListener('click', () => {
    if (window.HoldemAudio) window.HoldemAudio.toggleMute();
    syncMenuToggles();
  });
  el.btnToggleFourcolor.addEventListener('click', () => {
    const on = document.body.classList.toggle('four-color-deck');
    try { localStorage.setItem('holdem_v3_fourcolor', on ? '1' : '0'); } catch (_) {}
    syncMenuToggles();
  });
  if (el.btnTogglePause) {
    el.btnTogglePause.addEventListener('click', () => {
      if (activeTransport !== 'solo' || !solo.active) return;
      if (soloPaused) {
        resumeSoloGame(true);
        el.menuBackdrop.classList.add('hidden');
      } else {
        pauseSoloGame('manual');
        showToast('⏸️ 单机牌局已暂停', 'amber', 1500);
      }
      syncMenuToggles();
    });
  }
  if (el.soloPausedPill) {
    el.soloPausedPill.addEventListener('click', () => {
      if (activeTransport === 'solo' && solo.active && soloPaused) {
        resumeSoloGame(true);
      }
    });
  }
  $('btn-menu-copy-room').addEventListener('click', () => {
    if (onlineRoomCode && navigator.clipboard) {
      navigator.clipboard.writeText(onlineRoomCode).catch(() => {});
      showToast(`已复制房号 ${onlineRoomCode}`, 'emerald');
    }
  });
  el.btnMenuRestart.addEventListener('click', () => {
    el.menuBackdrop.classList.add('hidden');
    startSoloSession(solo.format, solo.seatCount, solo.aiDifficulty);
  });
  $('btn-menu-leave').addEventListener('click', returnToLobby);

  $('btn-open-review').addEventListener('click', () => {
    const curSt = getCurrentViewState();
    if (curSt) captureHeroReviewSnapshot(curSt, { autoRun: false });
    switchReviewTab('quick');
    el.reviewBackdrop.classList.remove('hidden');
    refreshReviewSelect();
    if (el.reviewSpotSelect && reviewSnapshots.length > 0) el.reviewSpotSelect.value = '0';
    runGtoReview(0);
  });
  if (el.btnTabQuick) el.btnTabQuick.addEventListener('click', () => switchReviewTab('quick'));
  if (el.btnTabDetail) el.btnTabDetail.addEventListener('click', () => switchReviewTab('detail'));
  $('btn-close-review').addEventListener('click', () => el.reviewBackdrop.classList.add('hidden'));
  el.reviewBackdrop.addEventListener('click', (e) => { if (e.target === el.reviewBackdrop) el.reviewBackdrop.classList.add('hidden'); });
  $('btn-refresh-review').addEventListener('click', (e) => {
    e.stopPropagation();
    runGtoReview(0, true);
  });
  el.reviewSpotSelect.addEventListener('change', () => runGtoReview(Number(el.reviewSpotSelect.value) || 0));

  // ===================== PRO 10-CHIP (5 RED + 5 BLACK/GOLD) ZIPPER RIFFLE INTERACTION (Landscape + Auto-Rotated 90deg) =====================
  if (el.heroChipHitbox) {
    let rifflePointerId = null;
    let riffleStartX = 0;
    let riffleStartY = 0;
    let riffleDragged = false;
    let riffleHoldActive = false;
    let riffleHoldDelayTimer = null;
    let riffleHoldLoopTimer = null;
    let lastPointerRiffleAt = 0;

    const clearRiffleTimers = () => {
      if (riffleHoldDelayTimer) { clearTimeout(riffleHoldDelayTimer); riffleHoldDelayTimer = null; }
      if (riffleHoldLoopTimer) { clearInterval(riffleHoldLoopTimer); riffleHoldLoopTimer = null; }
    };

    const detachWindowPointerListeners = () => {
      window.removeEventListener('pointermove', onWindowRiffleMove);
      window.removeEventListener('pointerup', onWindowRiffleUp);
      window.removeEventListener('pointercancel', onWindowRiffleCancel);
    };

    const stopRifflePointer = (shouldFinish) => {
      clearRiffleTimers();
      detachWindowPointerListeners();
      if (shouldFinish && renderer) {
        lastPointerRiffleAt = Date.now();
        if (riffleDragged) {
          renderer.releaseHeroRiffleDrag();
        } else if (!riffleHoldActive) {
          renderer.triggerHeroRiffle();
        }
      } else if (riffleDragged && renderer) {
        lastPointerRiffleAt = Date.now();
        renderer.releaseHeroRiffleDrag();
      }
      rifflePointerId = null;
      riffleDragged = false;
      riffleHoldActive = false;
    };

    function onWindowRiffleMove(e) {
      if (rifflePointerId !== e.pointerId || !renderer) return;
      const scale = Math.max(0.25, currentTableScale || 1);
      // Map physical screen delta into logical 1280x680 table coordinates (handles 90deg auto-rotation seamlessly!)
      const dxScreen = e.clientX - riffleStartX;
      const dyScreen = e.clientY - riffleStartY;
      const ldx = isTableRotated90 ? (dyScreen / scale) : (dxScreen / scale);
      const ldy = isTableRotated90 ? (-dxScreen / scale) : (dyScreen / scale);
      const dist = Math.hypot(ldx, ldy);
      if (dist >= 12) {
        clearRiffleTimers();
        riffleDragged = true;
        const frac = Math.min(1, (dist - 8) / 48);
        renderer.setHeroRiffleDrag(frac);
      }
    }

    function onWindowRiffleUp(e) {
      if (rifflePointerId !== e.pointerId) return;
      stopRifflePointer(true);
    }

    function onWindowRiffleCancel(e) {
      if (rifflePointerId !== e.pointerId) return;
      stopRifflePointer(false);
    }

    el.heroChipHitbox.addEventListener('pointerdown', (e) => {
      if (!renderer) return;
      e.preventDefault();
      e.stopPropagation();
      if (window.HoldemAudio) window.HoldemAudio.unlock();
      clearRiffleTimers();
      detachWindowPointerListeners();
      rifflePointerId = e.pointerId;
      riffleStartX = e.clientX;
      riffleStartY = e.clientY;
      riffleDragged = false;
      riffleHoldActive = false;

      window.addEventListener('pointermove', onWindowRiffleMove, { passive: true });
      window.addEventListener('pointerup', onWindowRiffleUp);
      window.addEventListener('pointercancel', onWindowRiffleCancel);

      // Long-press loop: holding finger/mouse on Hero's 3D chip stack continuously riffles the 5+5 Red/Black tower!
      riffleHoldDelayTimer = setTimeout(() => {
        if (rifflePointerId === null || riffleDragged || !renderer) return;
        riffleHoldActive = true;
        lastPointerRiffleAt = Date.now();
        renderer.triggerHeroRiffle();
        riffleHoldLoopTimer = setInterval(() => {
          if (rifflePointerId === null || riffleDragged || !renderer) {
            clearRiffleTimers();
            return;
          }
          lastPointerRiffleAt = Date.now();
          renderer.triggerHeroRiffle();
        }, 1340);
      }, 450);
    });

    // Clean fallback for synthetic clicks / iOS Safari quick taps if pointerup was skipped
    el.heroChipHitbox.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!renderer) return;
      if (Date.now() - lastPointerRiffleAt < 260) return;
      if (window.HoldemAudio) window.HoldemAudio.unlock();
      lastPointerRiffleAt = Date.now();
      renderer.triggerHeroRiffle();
    });

    el.heroChipHitbox.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && renderer) {
        e.preventDefault();
        if (window.HoldemAudio) window.HoldemAudio.unlock();
        renderer.triggerHeroRiffle();
      }
    });
  }

  $('btn-mtt-replay').addEventListener('click', () => {
    hideMttFinishModal();
    if (activeTransport === 'solo') startSoloSession('tournament', solo.seatCount, solo.aiDifficulty);
    else wsSend({ type: 'RESTART_MTT' });
  });
  $('btn-mtt-lobby').addEventListener('click', returnToLobby);
  if ($('btn-mtt-restart-online')) {
    $('btn-mtt-restart-online').addEventListener('click', () => {
      if (window.HoldemAudio) window.HoldemAudio.unlock();
      wsSend({ type: 'RESTART_MTT' });
    });
  }
  if ($('btn-mtt-to-waiting')) {
    $('btn-mtt-to-waiting').addEventListener('click', () => {
      wsSend({ type: 'RETURN_TO_WAITING' });
    });
  }
  if ($('btn-mtt-chat')) {
    $('btn-mtt-chat').addEventListener('click', () => {
      toggleChatPanel(true);
    });
  }
  if ($('btn-mtt-peek')) {
    $('btn-mtt-peek').addEventListener('click', () => {
      mttModalPeeked = true;
      el.mttFinishModal.classList.add('hidden');
      if (el.btnMttReopen) el.btnMttReopen.classList.remove('hidden');
    });
  }
  if ($('btn-mtt-exit')) {
    $('btn-mtt-exit').addEventListener('click', returnToLobby);
  }
  if (el.btnMttReopen) {
    el.btnMttReopen.addEventListener('click', () => {
      mttModalPeeked = false;
      el.btnMttReopen.classList.add('hidden');
      if (onlineState && onlineState.format === 'tournament' && (onlineState.tournamentOver || onlineState.roomStatus === 'TOURNAMENT_FINISHED')) {
        syncMttFinishModalForOnlineState(onlineState, true);
      } else {
        el.mttFinishModal.classList.remove('hidden');
      }
    });
  }

  // Check for valid (< 30 min) saved solo session on initial page load (iOS Safari tab kill recovery!)
  refreshLobbyResumeBar();
})();

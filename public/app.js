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
    tableCanvas: $('table-canvas'),
    centerPotPill: $('center-pot-pill'),
    allinDramaBanner: $('allin-drama-banner'),
    outsPanel: $('outs-panel'),
    outsMiniCard: $('outs-mini-card'),
    outsMiniTop: $('outs-mini-top'),
    outsMiniMain: $('outs-mini-main'),
    outsSub: $('outs-sub'),
    seatsLayer: $('seats-layer'),
    heroCardsFan: $('hero-cards-fan'),
    heroAllinEq: $('hero-allin-eq'),
    heroEquityPill: $('hero-equity-pill'),
    heroNameplate: $('hero-nameplate'),
    heroClock: $('hero-clock'),
    heroClockSec: $('hero-clock-sec'),
    heroNameChips: $('hero-name-chips'),
    heroAvatarBox: $('hero-avatar-box'),
    heroChipHitbox: $('hero-chip-riffle-hitbox'),
    recoveryBanner: $('table-recovery-banner'),
    btnLaunchRevive: $('btn-launch-revive'),
    btnSitIn: $('btn-sit-in'),
    btnNextHand: $('btn-next-hand'),
    raisePopover: $('raise-popover'),
    raiseContextTag: $('raise-context-tag'),
    raiseSlider: $('raise-slider'),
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
    mttStandingsList: $('mtt-standings-list')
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

  function renderCardHtml(card, isBest5 = false) {
    if (!card || card.hidden) return '<div class="pcard-back"></div>';
    const rTxt = RANK_TEXT[card.rank] || String(card.rank);
    const sCls = SUIT_CLS[card.suit] || 'suit-s';
    const glowCls = isBest5 ? ' best5-glow' : '';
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

  // ===================== SHARED DRAMATIC ALL-IN RUNOUT & BEST-5 STATE =====================
  let winningBest5Set = new Set();
  const runoutView = {
    active: false,
    transport: 'solo',
    handNumber: 0,
    visibleComm: [],
    fullComm: [],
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
    runoutView.visibleComm = [];
    runoutView.fullComm = [];
    runoutView.contenders = [];
    runoutView.equities = {};
    runoutView.prevEquities = {};
    runoutView.surgedSeats = new Set();
    runoutView.justRevealedSlot = -1;
    runoutView.riverRevealSlot = -1;
    runoutView.potDisplay = 0;
    runoutView.finalOnlineState = null;
    winningBest5Set = new Set();
    hideDramaBanner();
    if (renderer) renderer.setAllInSpotlight(false);
  }

  function applyBest5HighlightForWinners(players, winnerIds, community) {
    winningBest5Set = new Set();
    if (!window.HoldemOuts || !window.HoldemOuts.findBest5CardCodes || !community || community.length < 5) return;
    const wid = Array.isArray(winnerIds) && winnerIds.length ? winnerIds[0] : -1;
    const wp = (players || []).find(p => p.id === wid);
    if (wp && wp.cards && wp.cards.length === 2 && !wp.cards[0].hidden) {
      const best5 = window.HoldemOuts.findBest5CardCodes(wp.cards, community);
      winningBest5Set = new Set(best5);
    }
  }

  /**
   * High-Drama All-in Runout Sequencer (Used identically for BOTH Solo & Online!):
   * - Opening 650ms freeze-frame with exposed hole cards, golden spotlight & live starting equities
   * - Per missing street (Flop/Turn/River): Eggplant Dealer Tap (280ms) -> Burn Card (260ms)
   * - Strict 1-by-1 card reveal + 1000ms dramatic pause after EACH card with live equity/OUTS refresh
   * - Detects dramatic equity surges & river suckouts ("河杀逆转！") + winning 5-card glow!
   */
  function playAllInRunout({ transport, handNumber, startLen, startBurnCount, fullComm, contenders, potDisplay, finalOnlineState = null, onComplete }) {
    const sched = (fn, ms) => (transport === 'solo'
      ? soloScheduler.schedule(fn, ms, 'runout')
      : scheduleOnlineFx(fn, ms));

    if (transport === 'solo') soloScheduler.cancelTag('runout');
    else clearOnlineFxTimers();

    runoutView.active = true;
    runoutView.transport = transport;
    runoutView.handNumber = handNumber;
    runoutView.fullComm = (fullComm || []).slice(0, 5);
    runoutView.visibleComm = runoutView.fullComm.slice(0, Math.max(0, startLen));
    runoutView.contenders = contenders || [];
    runoutView.prevEquities = {};
    runoutView.equities = window.HoldemOuts
      ? window.HoldemOuts.computeShowdownEquities(runoutView.contenders, runoutView.visibleComm)
      : {};
    runoutView.surgedSeats = new Set();
    runoutView.justRevealedSlot = -1;
    runoutView.riverRevealSlot = -1;
    runoutView.potDisplay = potDisplay || 0;
    runoutView.finalOnlineState = finalOnlineState;
    winningBest5Set = new Set();

    if (renderer) {
      renderer.setBurnCount(startBurnCount || 0);
      renderer.setAllInSpotlight(true);
    }
    showDramaBanner('🔥 ALL-IN 跑马对决！');
    renderTable(getCurrentViewState());

    // Build exact step queue: [opening 650ms] -> for each card slot: (if new street: tap -> burn) -> reveal 1 card -> 1000ms pause -> finish
    const steps = [];
    let burnIdx = Math.max(0, startBurnCount || 0);
    let suckoutHappened = false;

    for (let slot = Math.max(0, startLen); slot < runoutView.fullComm.length; slot++) {
      if (slot === 0 || slot === 3 || slot === 4) {
        const curBurn = Math.min(2, burnIdx++);
        steps.push({
          delayAfter: 280,
          run: () => {
            if (renderer) renderer.triggerDealerTap();
          }
        });
        steps.push({
          delayAfter: 260,
          run: () => {
            if (renderer) renderer.triggerBurnCard(curBurn);
          }
        });
      }

      const cardSlot = slot;
      const isRiver = cardSlot === 4;
      steps.push({
        delayAfter: 1000, // STRICT 1000ms dramatic pause after EVERY single revealed card!
        run: () => {
          runoutView.visibleComm = runoutView.fullComm.slice(0, cardSlot + 1);
          runoutView.justRevealedSlot = cardSlot;
          runoutView.riverRevealSlot = isRiver ? cardSlot : -1;
          if (renderer) renderer.triggerDealCommunity([cardSlot]);
          if (window.HoldemAudio) window.HoldemAudio.cardRevealFlip(isRiver);

          // Live multi-player equity recalculation & dramatic suckout / surge detection
          runoutView.prevEquities = { ...runoutView.equities };
          runoutView.equities = window.HoldemOuts
            ? window.HoldemOuts.computeShowdownEquities(runoutView.contenders, runoutView.visibleComm)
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
            showDramaBanner('⚡ 河杀逆转！惊天翻盘！', 'suckout');
            if (window.HoldemAudio) window.HoldemAudio.allinSuckout();
          } else if (bigMidSwing) {
            showDramaBanner(isRiver ? '⚡ 河牌反超！' : '🔥 局势逆转！', 'suckout');
            if (window.HoldemAudio) window.HoldemAudio.allinSuckout();
          } else if (isRiver) {
            if (window.HoldemAudio) window.HoldemAudio.riverShowdownSting();
          } else {
            // Restrained subtle low heartbeat pulse mid-pause before the next card
            sched(() => {
              if (runoutView.active && window.HoldemAudio) window.HoldemAudio.allinHeartbeat();
            }, 420);
          }

          renderTable(getCurrentViewState());
        }
      });
    }

    let stepIdx = 0;
    const runNextStep = () => {
      if (!runoutView.active) return;
      if (stepIdx >= steps.length) {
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

  function clearSoloTimers() {
    soloScheduler.clearAll();
    pendingAiDecision = null;
    pendingAiRetry = null;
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
    clearSoloSnapshot();
    soloPaused = false;
    soloPauseReason = null;
    if (soloScheduler.isPaused()) soloScheduler.resume();
    if (window.HoldemRevive) window.HoldemRevive.closeHard();
    el.mttFinishModal.classList.add('hidden');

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
    solo.eliminationOrder = [];
    solo.standings = [];
    reviewSnapshots = [];

    const startChips = format === 'tournament' ? MTT_START_CHIPS : CASH_START_CHIPS;
    const heroName = (el.playerNameInput.value || 'Cary').trim().slice(0, 14) || 'Cary';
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
      if (p && !p.eliminated && !p.folded && !p.allIn) return idx;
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
    cachedEquityKey = '';

    for (const p of solo.players) {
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
        p.stats.hands++;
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

  function soloScheduleTurn() {
    soloScheduler.cancelTag('ai');
    pendingAiDecision = null;
    pendingAiRetry = null;
    if (!solo.active || solo.handOver || solo.turnIdx < 0 || solo.ceremonyActive || runoutView.active) return;
    const p = solo.players[solo.turnIdx];
    if (!p || p.folded || p.allIn || p.eliminated) {
      soloAdvanceTurnOrStreet();
      return;
    }
    solo.turnVersion++;
    const turnVer = solo.turnVersion;
    if (p.isAI) {
      const delay = solo.players.length >= 7 ? (340 + Math.floor(Math.random() * 240)) : (460 + Math.floor(Math.random() * 320));
      soloScheduler.schedule(() => {
        if (turnVer === solo.turnVersion) soloRunAI(p.id, turnVer);
      }, delay, 'ai');
    } else {
      saveSoloSnapshot();
      captureHeroReviewSnapshot(buildSoloViewState());
      renderTable(buildSoloViewState());
    }
  }

  function soloFinalizeAiDecision(seatId, dec) {
    if (!solo.active || solo.handOver || solo.turnIdx !== seatId) return;
    const p = solo.players[seatId];
    if (!p || p.folded || p.allIn) return;
    const toCall = Math.max(0, solo.currentBet - p.bet);
    const activeOpps = solo.players.filter(o => o.id !== seatId && !o.eliminated && !o.folded);
    let finalDec = dec;
    if (!finalDec) {
      const eq = window.HoldemOuts ? window.HoldemOuts.estimateEquity(p.cards, solo.community, activeOpps.length, 90) : 0.5;
      if (toCall === 0) {
        finalDec = eq > 0.62 ? { action: 'raise', raiseTo: p.bet + roundToStep(solo.pot * 0.5, solo.bb) } : { action: 'check', raiseTo: 0 };
      } else {
        const potOdds = toCall / Math.max(1, solo.pot + toCall);
        finalDec = eq >= potOdds ? { action: 'call', raiseTo: 0 } : { action: 'fold', raiseTo: 0 };
      }
    }
    let act = finalDec.action || (toCall === 0 ? 'check' : 'fold');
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

    const toCall = Math.max(0, solo.currentBet - p.bet);
    const activeOpps = solo.players.filter(o => o.id !== seatId && !o.eliminated && !o.folded);
    const seatedAlive = solo.players.filter(o => !o.eliminated && (o.chips > 0 || o.totalBet > 0)).length;
    const posInfo = soloComputePos(seatId);
    const maxOpp = activeOpps.length ? Math.max(...activeOpps.map(o => o.chips + o.bet)) : (p.chips + p.bet);
    const effStackBB = Math.min(p.chips + p.bet, maxOpp) / Math.max(1, solo.bb);
    const primaryOpp = activeOpps.find(o => o.id === solo.lastRaiserIdx) || activeOpps[0] || null;

    const styleMod = p.aiDifficulty === 'rookie'
      ? { openMod: -0.06, bluffMod: -0.08, callMod: 0.06, valMod: -0.04 }
      : (p.aiDifficulty === 'pro' ? { openMod: -0.01, bluffMod: -0.02, callMod: 0.01, valMod: 0 } : null);

    const limpersInPot = solo.phase === 'preflop' && solo.preflopRaiseCount === 0
      ? solo.players.filter(o => !o.eliminated && !o.folded && o.id !== seatId && o.bet >= solo.bb).length
      : 0;

    let dec = null;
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
        if (data && data.ok && data.decision) dec = data.decision;
      }
    } catch (_) {
      fetchFailed = true;
    }

    if (!solo.active || solo.handOver || solo.turnIdx !== seatId || turnVer !== solo.turnVersion) return;

    // If user switched to background while fetch was in-flight: buffer result (or mark retry) — NEVER act in background!
    if (soloPaused) {
      if (fetchFailed && !dec) pendingAiRetry = { seatId, turnVer };
      else pendingAiDecision = { seatId, turnVer, dec };
      return;
    }

    soloFinalizeAiDecision(seatId, dec);
  }

  function soloApplyAction(seatId, rawAct, rawRaiseTo = 0) {
    if (!solo.active || solo.handOver || solo.turnIdx !== seatId) return;
    const p = solo.players[seatId];
    if (!p || p.folded || p.allIn) return;

    const toCall = Math.max(0, solo.currentBet - p.bet);
    const potBefore = Math.max(solo.bb, solo.pot);
    let act = rawAct;
    if (act === 'fold' && toCall === 0) act = 'check';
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
    } else {
      const maxTotal = p.bet + p.chips;
      const minLegal = Math.min(maxTotal, solo.currentBet + Math.max(solo.bb, solo.minRaise));
      const target = act === 'allin'
        ? maxTotal
        : Math.min(maxTotal, Math.max(minLegal, roundToStep(rawRaiseTo || minLegal, solo.bb)));
      putAmt = soloPost(p, target - p.bet, true);
      p.acted = true;
      if (p.allIn) act = 'allin';

      if (solo.phase === 'preflop') {
        if (!p._vpipDone) { p._vpipDone = true; p.stats.vpip++; }
        if (p.bet > solo.currentBet && !p._pfrDone) { p._pfrDone = true; p.stats.pfr++; }
        if (p.allIn) p.stats.pfShoves++;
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

  function soloStartAllInRunout() {
    solo.ceremonyActive = true;
    solo.turnIdx = -1;
    solo.turnVersion++;
    const startLen = solo.community.length;
    const startBurnCount = solo.burnCount || 0;
    const fullComm = solo.community.slice();

    // Real deck burn before every missing street (9-Max: max 18 + 3 + 5 = 26 <= 52 cards!)
    if (fullComm.length === 0) {
      if (solo.deck.length > 3) { solo.deck.pop(); solo.burnCount++; }
      fullComm.push(solo.deck.pop(), solo.deck.pop(), solo.deck.pop());
    }
    if (fullComm.length === 3) {
      if (solo.deck.length > 1) { solo.deck.pop(); solo.burnCount++; }
      fullComm.push(solo.deck.pop());
    }
    if (fullComm.length === 4) {
      if (solo.deck.length > 1) { solo.deck.pop(); solo.burnCount++; }
      fullComm.push(solo.deck.pop());
    }

    const contenders = solo.players.filter(p => !p.eliminated && !p.folded);
    playAllInRunout({
      transport: 'solo',
      handNumber: solo.handNumber,
      startLen,
      startBurnCount,
      fullComm,
      contenders,
      potDisplay: solo.pot,
      onComplete: ({ suckoutHappened }) => {
        solo.community = fullComm.slice();
        solo.phase = 'showdown';
        solo.ceremonyActive = false;
        soloConcludeHand(suckoutHappened);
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
    solo.ceremonyActive = true;
    solo.turnIdx = -1;
    solo.turnVersion++;
    soloScheduler.cancelTag('ceremony');
    renderTable(buildSoloViewState());

    if (renderer) renderer.triggerDealerTap();

    soloScheduler.schedule(() => {
      if (!solo.active || solo.handOver) return;
      if (renderer) renderer.triggerBurnCard(burnSlotIdx);
    }, 240, 'ceremony');

    soloScheduler.schedule(() => {
      if (!solo.active || solo.handOver) return;
      solo.phase = nextPhase;
      solo.community.push(...newCards);
      solo.ceremonyActive = false;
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
    }, 450, 'ceremony');
  }

  function soloConcludeHand(fromSuckout = false) {
    clearSoloTimers();
    solo.ceremonyActive = false;
    solo.handOver = true;
    solo.turnIdx = -1;
    solo.turnVersion++;
    const wasAllInRunout = runoutView.active;
    const survivors = solo.players.filter(p => !p.eliminated && !p.folded);
    solo.winnerIds = [];
    solo.lastPotWon = solo.pot;

    const wonMap = new Map();
    if (survivors.length === 1) {
      survivors[0].chips += solo.pot;
      survivors[0].lastAction = `赢 +${fmtNum(solo.pot)}`;
      solo.winnerIds = [survivors[0].id];
      wonMap.set(survivors[0].id, solo.pot);
    } else {
      solo.phase = 'showdown';
      const scores = new Map();
      for (const p of survivors) {
        const ev = window.HoldemOuts.evaluateHand(p.cards, solo.community);
        scores.set(p.id, ev.score);
        p.handCat = ev.catName;
      }
      const layers = [...new Set(solo.players.filter(p => p.totalBet > 0).map(p => p.totalBet))].sort((a, b) => a - b);
      let prev = 0;
      for (const cap of layers) {
        let lp = 0;
        for (const p of solo.players) lp += Math.max(0, Math.min(p.totalBet, cap) - prev);
        const elig = survivors.filter(p => p.totalBet >= cap);
        if (elig.length > 0 && lp > 0) {
          let best = -1;
          for (const p of elig) if (scores.get(p.id) > best) best = scores.get(p.id);
          const wsList = elig.filter(p => scores.get(p.id) === best);
          const share = Math.floor(lp / wsList.length);
          for (const w of wsList) { w.chips += share; wonMap.set(w.id, (wonMap.get(w.id) || 0) + share); }
          const rem = lp - share * wsList.length;
          if (rem > 0) { wsList[0].chips += rem; wonMap.set(wsList[0].id, (wonMap.get(wsList[0].id) || 0) + rem); }
        }
        prev = cap;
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

    // Isolated per-AI-seat mild tilt lifecycle (e.g. Rooney): auto-cooldown each hand, trigger 1-2 hands after big loss / failed catch / forced fold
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

    runoutView.active = false;
    if (renderer) renderer.triggerPotSweep(solo.winnerIds, solo.lastPotWon);
    solo.pot = 0;
    for (const p of solo.players) p.bet = 0;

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
        hero.lastAction = '待复活';
        saveSoloSnapshot();
        renderTable(buildSoloViewState());
        soloScheduler.schedule(() => {
          if (solo.active && solo.format === 'cash' && hero.chips <= 0) openCashReviveFlow();
        }, wasAllInRunout ? 1300 : 700, 'nextHand');
        return;
      }
    } else {
      const newlyOut = solo.players.filter(p => !p.eliminated && p.chips <= 0);
      const aliveRem = solo.players.filter(p => !p.eliminated && p.chips > 0).length;
      newlyOut.forEach((p, idx) => {
        p.eliminated = true;
        p.finishRank = aliveRem + newlyOut.length - idx;
        p.lastAction = `第${p.finishRank}名`;
        solo.eliminationOrder.push(p);
      });
      const survivorsLeft = solo.players.filter(p => !p.eliminated && p.chips > 0);
      if (hero.eliminated || hero.chips <= 0 || survivorsLeft.length <= 1) {
        renderTable(buildSoloViewState());
        soloScheduler.schedule(() => soloFinishMtt(survivorsLeft[0] || null), wasAllInRunout ? 1600 : 1200, 'nextHand');
        return;
      }
    }

    saveSoloSnapshot();
    renderTable(buildSoloViewState());
    soloScheduler.schedule(() => {
      if (solo.active && solo.handOver && !solo.tournamentOver && hero.chips > 0) {
        soloStartNewHand();
      }
    }, wasAllInRunout ? 3600 : 3200, 'nextHand');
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
    const isShowdown = (solo.phase === 'showdown' || runoutView.active) && solo.players.filter(p => !p.eliminated && !p.folded).length > 1;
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
      preflopRaiseCount: solo.preflopRaiseCount,
      preflopAggressorIdx: solo.preflopAggressorIdx,
      community: solo.community,
      winnerIds: solo.winnerIds,
      lastPotWon: solo.lastPotWon,
      mySeatId: 0,
      myNeedsRevive: !!(solo.format === 'cash' && hero && hero.chips <= 0),
      players: solo.players.map(p => {
        const reveal = p.id === 0 || (isShowdown && !p.folded && !p.eliminated);
        return {
          ...p,
          cards: reveal ? p.cards : (p.cards.length ? [{ hidden: true }, { hidden: true }] : [])
        };
      })
    };
  }

  // ===================== CASH REVIVE MISSION (10-Round 3-Dice, Unchanged Core) =====================
  function openCashReviveFlow() {
    if (activeFormat !== 'cash' || !window.HoldemRevive) return;
    window.HoldemRevive.open((grantedChips) => {
      if (activeTransport === 'online') {
        wsSend({ type: 'cashReviveGrant', amount: grantedChips });
        showToast(`🔥 复活成功，发放 +${fmtNum(grantedChips)} 筹码`, 'emerald');
      } else {
        const hero = solo.players[0];
        if (!hero) return;
        hero.chips = grantedChips;
        hero.eliminated = false;
        hero.needsRevive = false;
        hero.folded = false;
        hero.allIn = false;
        hero.bet = 0;
        hero.totalBet = 0;
        hero.lastAction = `复活 +${fmtNum(grantedChips)}`;
        solo.tournamentOver = false;
        saveSoloSnapshot();
        showToast(`🔥 复活成功 +${fmtNum(grantedChips)} 筹码`, 'emerald');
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
    if (renderer && typeof renderer.pauseLoop === 'function') renderer.pauseLoop();
    if (window.HoldemAudio && typeof window.HoldemAudio.suspend === 'function') window.HoldemAudio.suspend();
    if (activeTransport === 'solo' && solo.active) {
      pauseSoloGame('background');
    }
  }

  function handleAppForeground() {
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
    if (msg.type === 'error') {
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
        if (msg.deferForRunout || runoutView.active) deferredOnlineRevive = true;
        else openCashReviveFlow();
      }
      return;
    }
    if (msg.type === 'tournamentFinished') {
      const meRank = (msg.standings || []).find(s => onlineState && s.id === onlineState.mySeatId)?.rank || '-';
      showMttFinishModal(
        meRank === 1 ? '🏆 恭喜夺得联机 MTT 冠军！' : `联机锦标赛结束 · 第 ${meRank} 名`,
        `共进行 ${msg.handNumber} 手 · 终局盲注 ${msg.level ? msg.level.sb + '/' + msg.level.bb : ''}`,
        msg.standings || []
      );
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

      onlineState = msg;
      activeTransport = 'online';
      activeFormat = msg.format === 'tournament' ? 'tournament' : 'cash';
      onlineRoomCode = msg.roomCode;

      if (!msg.started) {
        clearOnlineFxTimers();
        resetRunoutView();
        renderWaitingRoom(msg);
        return;
      }

      if (el.tableView.classList.contains('hidden')) {
        enterTableView();
      }

      // SNAPSHOT DIRECT-REDRAW: on REJOIN_ROOM snapshot or stateVersion jump > 1, wipe queued animations & draw live state instantly (< 0.5s smooth return!)
      if (jumpedVersion) {
        clearOnlineFxTimers();
        resetRunoutView();
        deferredOnlineRevive = false;
        onlineStreetMaskLen = null;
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
        if (msg.mySeatId >= 0 && msg.turnIdx === msg.mySeatId && !msg.handOver) {
          captureHeroReviewSnapshot(msg);
        }
        if (msg.myNeedsRevive && activeFormat === 'cash') {
          openCashReviveFlow();
        }
        return;
      }

      // Check if server concluded via All-in Runout -> play full 1-by-1 1000ms drama ceremony!
      const ro = msg.allinRunout;
      if (ro && ro.active && ro.handNumber !== lastRunoutHandNum && Array.isArray(msg.community) && msg.community.length === 5) {
        lastRunoutHandNum = ro.handNumber;
        lastRenderedCommLen = 5;
        if (msg.lastActionEvent) lastRenderedEventTs = msg.lastActionEvent.ts;
        const contenders = (msg.players || []).filter(p => !p.folded && p.cards && p.cards.length === 2 && !p.cards[0].hidden);
        if (contenders.length >= 2) {
          if (msg.myNeedsRevive && activeFormat === 'cash') deferredOnlineRevive = true;
          playAllInRunout({
            transport: 'online',
            handNumber: ro.handNumber,
            startLen: ro.startLen || 0,
            startBurnCount: ro.startBurnCount || 0,
            fullComm: msg.community.slice(),
            contenders,
            potDisplay: msg.lastPotWon || msg.pot || 0,
            finalOnlineState: msg,
            onComplete: ({ suckoutHappened }) => {
              const fin = runoutView.finalOnlineState || onlineState;
              runoutView.active = false;
              if (fin) {
                applyBest5HighlightForWinners(fin.players, fin.winnerIds, fin.community);
                if (fin.winnerIds && fin.winnerIds.length) {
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
                deferredOnlineRevive = false;
                scheduleOnlineFx(() => openCashReviveFlow(), 1100);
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
        if (renderer) renderer.clearBurnPile();
      }

      triggerOnlineEventFx(msg);
      renderTable(msg);

      if (msg.mySeatId >= 0 && msg.turnIdx === msg.mySeatId && !msg.handOver) {
        captureHeroReviewSnapshot(msg);
      }
      if (msg.myNeedsRevive && activeFormat === 'cash' && !runoutView.active && !deferredOnlineRevive) {
        openCashReviveFlow();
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
          onlineStreetMaskLen = null;
          if (renderer) renderer.triggerDealCommunity(slots);
          if (onlineState) renderTable(onlineState);
        }, 430);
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
        const sub = p.disconnected ? '重连保座中' : (p.isAI ? (p.aiDifficulty === 'master' ? 'AI V2.5' : 'AI') : '真人');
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
    $('btn-wait-start').disabled = !st.isHost;
    $('btn-wait-start').textContent = st.isHost ? '开始发牌' : '等房主开局';
  }

  // ===================== UNIFIED 9-MAX TABLE RENDERING =====================
  function getCurrentViewState() {
    return activeTransport === 'online' ? onlineState : buildSoloViewState();
  }

  function enterTableView() {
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

  function renderTable(st) {
    if (!st) return;

    const isRunout = runoutView.active;
    const effectiveComm = isRunout
      ? runoutView.visibleComm
      : (onlineStreetMaskLen !== null ? (st.community || []).slice(0, onlineStreetMaskLen) : (st.community || []));
    const displayPot = isRunout ? (runoutView.potDisplay || st.pot || st.lastPotWon || 0) : st.pot;
    const effectiveWinners = isRunout ? [] : (st.winnerIds || []);

    if (st.format === 'tournament') {
      el.hudTableInfo.textContent = `MTT L${st.blindLevel || 1} · ${fmtNum(st.sb)}/${fmtNum(st.bb)} · 剩${st.aliveCount}人`;
    } else {
      el.hudTableInfo.textContent = `德州扑克 · ${fmtNum(st.sb)}/${fmtNum(st.bb)}`;
    }

    el.centerPotPill.textContent = `总底池 ${fmtNum(displayPot)}`;

    for (let i = 0; i < 5; i++) {
      const slotEl = $(`comm-slot-${i}`);
      const card = effectiveComm[i];
      const isBest5 = !isRunout && winningBest5Set.size > 0 && winningBest5Set.has(cardKeyCode(card));
      const nextKey = card ? `${card.rank}${card.suit}${isBest5 ? '_B5' : ''}` : '';
      const isFresh = slotEl.dataset.rawCard !== (card ? `${card.rank}${card.suit}` : '');
      if (slotEl.dataset.cardKey !== nextKey) {
        slotEl.dataset.cardKey = nextKey;
        slotEl.dataset.rawCard = card ? `${card.rank}${card.suit}` : '';
        slotEl.innerHTML = card ? renderCardHtml(card, isBest5) : '';
        slotEl.classList.remove('just-revealed', 'river-reveal');
        if (card && isFresh) {
          void slotEl.offsetWidth;
          if (isRunout && i === 4) slotEl.classList.add('river-reveal');
          else slotEl.classList.add('just-revealed');
        }
      }
    }

    const seatToSlot = mapSeatsToVisualSlots(st);
    const renderSt = isRunout ? { ...st, pot: displayPot, community: effectiveComm, winnerIds: [] } : st;
    if (renderer) {
      renderer.updateState(renderSt, seatToSlot);
      if (!el.tableView.classList.contains('hidden') && typeof renderer.ensureRunning === 'function') {
        renderer.ensureRunning();
      }
    }

    // Auto-compact styling when >= 7 seats to guarantee zero overlap on 9-Max!
    el.seatsLayer.classList.toggle('compact-9max', st.players.length >= 7);

    const mySeatId = st.mySeatId >= 0 ? st.mySeatId : 0;
    const hero = st.players.find(p => p.id === mySeatId) || st.players[0];
    const oppHtml = [];

    for (const p of st.players) {
      if (p.id === hero.id) continue;
      const sl = seatToSlot.get(p.id);
      if (!sl) continue;
      const isTurn = !isRunout && !st.handOver && st.turnIdx === p.id;
      const isWinner = effectiveWinners.includes(p.id);
      const roleHtml = p.id === st.dealerIdx
        ? '<span class="role-chip dealer">D</span>'
        : (p.id === st.sbIdx ? '<span class="role-chip sb">SB</span>' : (p.id === st.bbIdx ? '<span class="role-chip bb">BB</span>' : ''));

      const displayCards = (isRunout && !p.folded && !p.eliminated)
        ? ((runoutView.contenders.find(c => c.id === p.id) || p).cards || p.cards)
        : p.cards;

      const cardsHtml = (displayCards && displayCards.length && !p.folded)
        ? `<div class="seat-mini-cards">${displayCards.map(c => {
            const b5 = isWinner && !isRunout && winningBest5Set.has(cardKeyCode(c));
            return `<div class="seat-mini-card">${renderCardHtml(c, b5)}</div>`;
          }).join('')}</div>`
        : '';

      const eqBarHtml = isRunout && runoutView.equities[p.id]
        ? buildSeatEquityBarHtml(runoutView.equities[p.id], runoutView.surgedSeats.has(p.id), false)
        : '';

      let actCls = '';
      let actLabel = p.lastAction || '';
      if (isRunout && !p.folded && !p.eliminated) {
        actCls = 'allin';
        const eqInfo = runoutView.equities[p.id];
        actLabel = eqInfo && eqInfo.bestCatName ? `ALL-IN · ${eqInfo.bestCatName}` : 'ALL-IN';
      } else if (p.sittingOut) { actCls = 'dc'; actLabel = '暂离观战'; }
      else if (p.disconnected) { actCls = 'dc'; actLabel = '重连中…'; }
      else if (p.folded) { actCls = 'fold'; actLabel = actLabel || '弃牌'; }
      else if (isWinner) actCls = 'win';
      else if (p.allIn) actCls = 'allin';
      else if (/加注|下注/.test(actLabel)) actCls = 'raise';

      const actBadge = actLabel ? `<span class="seat-action-tag ${actCls}">${actLabel}</span>` : '';
      const avId = p.avatar || (window.HoldemRoster ? window.HoldemRoster.DEFAULT_AVATAR_ID : 'lebron');
      const oppAvatarHtml = window.HoldemAvatars
        ? window.HoldemAvatars.renderAvatarHtml(avId, { showBadge: false })
        : `<div class="seat-avatar" style="background:${AVATAR_COLORS[p.id % AVATAR_COLORS.length]};">${p.name.slice(0, 1).toUpperCase()}</div>`;

      oppHtml.push(`
        <div class="seat-node ${p.folded ? 'folded' : ''} ${p.eliminated ? 'eliminated' : ''} ${isTurn ? 'active-turn' : ''} ${isWinner ? 'winner' : ''}"
             style="left:${(sl.seatX * 100).toFixed(2)}%;top:${(sl.seatY * 100).toFixed(2)}%;">
          <div class="seat-plate">
            ${roleHtml}
            <div class="seat-info">
              <span class="seat-name">${p.name}</span>
              <span class="seat-chips">${fmtNum(p.chips)}</span>
            </div>
            <div class="seat-avatar-wrap">${oppAvatarHtml}</div>
          </div>
          ${eqBarHtml}
          ${actBadge}
          ${cardsHtml}
        </div>
      `);
    }
    el.seatsLayer.innerHTML = oppHtml.join('');

    if (hero) {
      const heroIsWinner = effectiveWinners.includes(hero.id);
      const heroKey = (hero.cards || []).map(c => c.hidden ? 'H' : `${c.rank}${c.suit}${heroIsWinner && !isRunout && winningBest5Set.has(cardKeyCode(c)) ? '_B5' : ''}`).join('_');
      if (el.heroCardsFan.dataset.heroKey !== heroKey) {
        el.heroCardsFan.dataset.heroKey = heroKey;
        el.heroCardsFan.innerHTML = (hero.cards || []).map(c => {
          const b5 = heroIsWinner && !isRunout && winningBest5Set.has(cardKeyCode(c));
          return `<div class="hero-card-wrap">${renderCardHtml(c, b5)}</div>`;
        }).join('');
      }

      const heroRole = hero.id === st.dealerIdx ? ' (D)' : (hero.id === st.sbIdx ? ' (SB)' : (hero.id === st.bbIdx ? ' (BB)' : ''));
      el.heroNameChips.textContent = `${hero.name}${heroRole} · ${fmtNum(hero.chips)}`;
      if (el.heroAvatarBox && window.HoldemAvatars) {
        const heroAvId = (hero.avatar && window.HoldemRoster && window.HoldemRoster.isValidAvatarId(hero.avatar))
          ? hero.avatar
          : selectedAvatarId;
        if (el.heroAvatarBox.dataset.avatarId !== heroAvId) {
          el.heroAvatarBox.dataset.avatarId = heroAvId;
          el.heroAvatarBox.innerHTML = window.HoldemAvatars.renderAvatarHtml(heroAvId, { showBadge: true });
        }
      }
      const isHeroTurn = !isRunout && !solo.ceremonyActive && !(activeTransport === 'solo' && soloPaused) && !st.handOver && st.turnIdx === hero.id && !hero.folded && !hero.allIn;
      el.heroNameplate.classList.toggle('active-turn', isHeroTurn);

      updateTurnClock(st, isHeroTurn);

      // Live Hero All-in Equity Bar during Runout
      if (el.heroAllinEq) {
        if (isRunout && runoutView.equities[hero.id]) {
          const eqInfo = runoutView.equities[hero.id];
          el.heroAllinEq.className = [
            'seat-eq-bar hero-eq-bar',
            eqInfo.isLeader ? 'leading' : (eqInfo.isDrawingDead ? 'dead' : 'trailing'),
            runoutView.surgedSeats.has(hero.id) ? 'eq-surge' : ''
          ].filter(Boolean).join(' ');
          const pct = Math.max(0, Math.min(100, Math.round(eqInfo.pct || 0)));
          const outsHtml = eqInfo.outsText ? `<span class="seat-eq-outs">${eqInfo.outsText}</span>` : '';
          el.heroAllinEq.innerHTML = `<span class="seat-eq-pct">${pct}%</span><div class="seat-eq-track"><div class="seat-eq-fill" style="width:${pct}%;"></div></div>${outsHtml}`;
        } else {
          el.heroAllinEq.classList.add('hidden');
        }
      }

      if (!hero.folded && hero.cards && hero.cards.length === 2 && !hero.cards[0].hidden && effectiveComm && (effectiveComm.length === 3 || effectiveComm.length === 4)) {
        const outsRes = window.HoldemOuts.calculateOuts(hero.cards, effectiveComm);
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
        if (isRunout && runoutView.equities[hero.id]) {
          const eqInfo = runoutView.equities[hero.id];
          el.heroEquityPill.classList.remove('hidden');
          el.heroEquityPill.textContent = `${eqInfo.bestCatName} · 跑马胜率 ${eqInfo.pct}%`;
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
        if (hero.chips > 0 && renderer && typeof renderer.getHeroChipHitboxRect === 'function') {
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

      // Auto-sync AI Coach whenever Hero's turn begins or drawer is open and board/bet state changes!
      if (!isRunout && !st.handOver && hero.cards && hero.cards.length === 2 && !hero.cards[0].hidden) {
        if (isHeroTurn || isReviewDrawerOpen()) {
          captureHeroReviewSnapshot(st, { autoRun: isReviewDrawerOpen() });
        }
      }
    }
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

  function updateActionBar(st, hero, isHeroTurn) {
    const isRunout = runoutView.active;
    const needCashRevive = !isRunout && st.format === 'cash' && hero.chips <= 0;
    const showSitIn = !isRunout && activeTransport === 'online' && !!(st.mySittingOut || hero.sittingOut) && !needCashRevive && !st.tournamentOver;
    const showNextBtn = !isRunout && st.handOver && !st.tournamentOver && !needCashRevive && !showSitIn;
    el.btnLaunchRevive.classList.toggle('hidden', !needCashRevive);
    if (el.btnSitIn) el.btnSitIn.classList.toggle('hidden', !showSitIn);
    el.btnNextHand.classList.toggle('hidden', !showNextBtn);
    el.recoveryBanner.classList.toggle('hidden', !needCashRevive && !showSitIn && !showNextBtn);

    if (!isHeroTurn) {
      el.raisePopover.classList.add('hidden');
      el.btnFold.disabled = true;
      el.btnCall.disabled = true;
      el.btnRaise.disabled = true;
      el.btnAllin.disabled = true;
      el.btnCall.textContent = (activeTransport === 'solo' && soloPaused)
        ? '牌局已暂停'
        : (showSitIn ? '暂离观战中' : (isRunout ? 'ALL-IN 跑马中…' : (solo.ceremonyActive ? '荷官发牌中…' : '等待行动')));
      return;
    }

    const toCall = Math.max(0, st.currentBet - hero.bet);
    const maxTotal = hero.bet + hero.chips;
    const minRaiseTo = Math.min(maxTotal, st.currentBet + Math.max(st.bb, st.minRaise));
    const canRaise = hero.chips > toCall && maxTotal > st.currentBet;

    el.btnFold.disabled = false;
    el.btnCall.disabled = false;
    el.btnRaise.disabled = !canRaise;
    el.btnAllin.disabled = hero.chips <= 0;

    el.btnCall.textContent = toCall === 0 ? '过牌' : (toCall >= hero.chips ? `跟注 ${fmtNum(hero.chips)}` : `跟注 ${fmtNum(toCall)}`);
    el.btnRaise.textContent = toCall === 0 ? '下注' : '加注';

    const activeOpps = st.players.filter(o => o.id !== hero.id && !o.folded && !o.eliminated);
    const maxOpp = activeOpps.length ? Math.max(...activeOpps.map(o => o.chips + o.bet)) : maxTotal;
    const effStackBB = Math.min(maxTotal, maxOpp) / Math.max(1, st.bb);
    const is3BP = st.preflopRaiseCount >= 2;
    const isShort = effStackBB <= 45;

    let tagLabel;
    if (st.phase === 'preflop' && st.preflopRaiseCount === 0) {
      tagLabel = isShort ? `短码 (${Math.round(effStackBB)}BB)` : '翻前开池';
      raisePresets = [
        { label: '2.2 BB', val: Math.min(maxTotal, Math.max(minRaiseTo, roundToStep(st.bb * 2.2, st.bb))) },
        { label: '2.5 BB', val: Math.min(maxTotal, Math.max(minRaiseTo, roundToStep(st.bb * 2.5, st.bb))) },
        { label: '3.0 BB', val: Math.min(maxTotal, Math.max(minRaiseTo, roundToStep(st.bb * 3.0, st.bb))) }
      ];
    } else {
      let pcts;
      if (isShort) { pcts = [0.25, 0.50, 1.00]; tagLabel = `短码 ${Math.round(effStackBB)}BB`; }
      else if (is3BP) { pcts = [0.30, 0.60, 0.90]; tagLabel = '3BP 尺码'; }
      else { pcts = [0.33, 0.75, 1.25]; tagLabel = '深码 SRP'; }
      const potAfterCall = Math.max(st.bb, st.pot + toCall);
      raisePresets = pcts.map(f => ({
        label: `${Math.round(f * 100)}%`,
        val: Math.min(maxTotal, Math.max(minRaiseTo, roundToStep(st.currentBet + potAfterCall * f, st.bb)))
      }));
    }

    el.raiseContextTag.textContent = tagLabel;
    document.querySelectorAll('.preset-btn').forEach((btn, i) => {
      if (raisePresets[i]) {
        btn.textContent = raisePresets[i].label;
        btn.dataset.val = String(raisePresets[i].val);
      }
    });

    el.raiseSlider.min = String(minRaiseTo);
    el.raiseSlider.max = String(maxTotal);
    el.raiseSlider.step = String(st.bb >= 50 ? 25 : 5);
    const defaultVal = raisePresets[1] ? raisePresets[1].val : minRaiseTo;
    el.raiseSlider.value = String(defaultVal);
    el.raiseAmountDisplay.textContent = fmtNum(defaultVal);
  }

  function submitHeroAction(act, raiseTo = 0) {
    if (window.HoldemAudio) window.HoldemAudio.unlock();
    el.raisePopover.classList.add('hidden');
    if (activeTransport === 'online') {
      wsSend({ type: 'action', action: act, raiseTo });
    } else {
      soloApplyAction(0, act, raiseTo);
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
    if (mode === 'offline') {
      el.reviewSourceTag.textContent = '离线计算';
      el.reviewSourceTag.classList.add('offline');
    } else {
      el.reviewSourceTag.textContent = 'Solver 实时';
      el.reviewSourceTag.classList.remove('offline');
    }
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
    if (activeTransport === 'solo' && primaryOpp && solo.players[primaryOpp.id]) {
      primaryOppStats = solo.players[primaryOpp.id].stats || null;
      oppActionLine = (solo.players[primaryOpp.id].handLine || []).slice();
    }

    const comm = Array.isArray(st.community) ? st.community : [];
    const commKey = comm.map(c => `${c.rank}${c.suit}`).join('');
    const heroCardsKey = hero.cards.map(c => `${c.rank}${c.suit}`).join('');
    const spotKey = `${st.handNumber || 0}|${st.phase || 'preflop'}|${commKey}|${heroCardsKey}|${st.pot || 0}|${toCall}|${st.currentBet || 0}|${hero.chips || 0}|${activeOpps.length}`;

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
        pot: Math.max(st.bb || 200, st.pot || 0),
        bb: st.bb || 200,
        chips: hero.chips || 0,
        bet: hero.bet || 0,
        minRaise: st.minRaise || st.bb || 200,
        tableSize: Math.max(2, seatedAlive),
        activeOpps: Math.max(1, activeOpps.length),
        pos: heroPos,
        villainPos,
        villainPersonaId: primaryOpp ? (primaryOpp.personaId || (primaryOpp.isAI ? primaryOpp.avatar : null)) : null,
        isIP: hero.id === st.dealerIdx || heroPos === 'BTN' || heroPos === 'CO',
        isPFA: st.preflopAggressorIdx === hero.id,
        is3BetPot: (st.preflopRaiseCount || 0) >= 2,
        preflopRaiseCount: st.preflopRaiseCount || 0,
        effStackBB,
        isTournament: st.format === 'tournament',
        primaryOppStats,
        oppActionLine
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

  // Local plain-Chinese fallback if /api/gto-eval times out or is unreachable (guarantees instant <50ms 5-step summary!)
  function buildLocalFallbackReview(snap) {
    const p = snap.payload || {};
    const comm = p.community || [];
    const hole = p.holeCards || [];
    const toCall = Number(p.toCall) || 0;
    const pot = Math.max(1, Number(p.pot) || 1);
    const bb = Math.max(1, Number(p.bb) || 200);
    const ev = (window.HoldemOuts && hole.length === 2) ? window.HoldemOuts.evaluateHand(hole, comm) : { catName: '高牌', cat: 0 };
    const eqPct = (window.HoldemOuts && hole.length === 2)
      ? Math.round(window.HoldemOuts.estimateEquity(hole, comm, p.activeOpps || 1, 140) * 100)
      : 50;
    const outs = (window.HoldemOuts && hole.length === 2 && (comm.length === 3 || comm.length === 4))
      ? window.HoldemOuts.calculateOuts(hole, comm)
      : null;

    let boardText = '翻前未发公共牌，比拼起手牌力和位置';
    if (comm.length >= 3) {
      const suitCnt = {};
      comm.forEach(c => { suitCnt[c.suit] = (suitCnt[c.suit] || 0) + 1; });
      const maxSuit = Math.max(...Object.values(suitCnt));
      const ranks = comm.map(c => c.rank).sort((a, b) => b - a);
      const hiName = RANK_TEXT[ranks[0]] || ranks[0];
      const paired = new Set(ranks).size < ranks.length;
      if (maxSuit >= 3) boardText = `潮湿 ${hiName} 高同花面，防对手顺花重击`;
      else if (paired) boardText = `公对 ${hiName} 高牌面，范围优势明显`;
      else if (maxSuit === 2) boardText = `带听花 ${hiName} 高牌面，存在听牌威胁`;
      else boardText = `干燥 ${hiName} 高彩虹面，适合清晰控池`;
    }

    const heroHandText = outs && outs.active && ev.cat <= 1
      ? `${outs.subBadge}（胜率 ${eqPct}%），具备听牌反超潜力`
      : `${ev.catName}（胜率 ${eqPct}%），${eqPct >= 62 ? '领先成牌' : (eqPct >= 42 ? '中等摊牌牌力' : '边缘牌力需谨慎')}`;

    const vLabel = p.villainPos ? `${p.villainPos}位` : '对手';
    const betPct = Math.round((toCall / Math.max(1, pot - toCall)) * 100);
    const villainActionText = toCall === 0
      ? '前面无人下注，轮到你掌握主动权'
      : `${vLabel}下注约 ${Math.min(200, Math.max(15, betPct))}% 底池（需跟注 ${fmtNum(toCall)}）`;
    const villainGuessText = toCall === 0
      ? '过牌范围偏中等成手与放弃牌，弱牌居多'
      : (betPct >= 75 ? '重注偏两极：强成手居多，混少量听牌诈唬' : '中小注范围较宽，含中对、听牌与顶对');

    let actionType = 'check';
    let headline = '推荐：过牌控池';
    let actionText = '过牌免费看牌 — 控制底池避免被反加';
    const potOdds = toCall > 0 ? Math.round((toCall / (pot + toCall)) * 100) : 0;
    if (toCall === 0) {
      if (eqPct >= 62) {
        const sz = roundToStep(pot * 0.5, bb);
        actionType = 'raise';
        headline = `推荐：下注 ${fmtNum(sz)}`;
        actionText = `下注约半池 — 牌力领先直接打价值保护`;
      }
    } else if (eqPct >= potOdds + 18 && eqPct >= 68) {
      const rTo = roundToStep((p.bet || 0) + toCall + pot * 0.6, bb);
      actionType = 'raise';
      headline = `推荐：加注至 ${fmtNum(rTo)}`;
      actionText = '强牌反加施压 — 趁领先主动做大底池';
    } else if (eqPct >= potOdds) {
      actionType = 'call';
      headline = `推荐：跟注 ${fmtNum(toCall)}`;
      actionText = `跟注 ${fmtNum(toCall)} — 胜率高于赔率，适合稳健抓鸡`;
    } else {
      actionType = 'fold';
      headline = '推荐：弃牌止损';
      actionText = '果断弃牌 — 胜率不足以支撑跟注赔率';
    }

    return {
      ok: true,
      isLocalFallback: true,
      summary: `本地离线计算：胜率约 ${eqPct}%（底池赔率需求 ${potOdds}%）。`,
      mix: actionType === 'raise' ? { fold: 0, call: 25, raise: 75, allin: 0 }
        : (actionType === 'call' || actionType === 'check' ? { fold: 15, call: 75, raise: 10, allin: 0 } : { fold: 85, call: 15, raise: 0, allin: 0 }),
      quickSummary: {
        actionType,
        headline,
        board: boardText,
        heroHand: heroHandText,
        villainAction: villainActionText,
        villainGuess: villainGuessText,
        action: actionText
      },
      fiveDimReview: {
        verdict: `${headline}（本地离线计算）`,
        boardAndChart: boardText,
        multiwayBalance: `当前活跃对手 ${p.activeOpps || 1} 人，${(p.activeOpps || 1) >= 2 ? '多人池需收紧价值门槛' : '单挑池可按常规平衡频率处理'}。`,
        bluffValueAndBlockers: heroHandText,
        mdfBluffCatchAndDepth: `有效深度约 ${Math.round(p.effStackBB || 100)}BB，面对 ${fmtNum(toCall)} 需防单对过深打光。`
      }
    };
  }

  function renderReviewPages(data) {
    setReviewSourceBadge(data && data.isLocalFallback ? 'offline' : 'online');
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

    // Show crisp compact loading state only if no summary is currently displayed
    if (el.reviewPageQuick && !el.reviewPageQuick.querySelector('.qs-headline-banner')) {
      el.reviewPageQuick.innerHTML = '<div class="gto-box"><div class="gto-box-title">⚡ 实时求解中…</div><div class="gto-box-text">正在结合牌面、手牌与对手尺度生成 3 秒建议…</div></div>';
    }

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId = setTimeout(() => {
      if (controller) controller.abort();
    }, 850);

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
      if (reqId !== reviewRequestSeq) return;
      renderReviewPages(data);
    } catch (_) {
      clearTimeout(timeoutId);
      if (reqId !== reviewRequestSeq) return;
      renderReviewPages(buildLocalFallbackReview(snap));
    } finally {
      if (reqId === reviewRequestSeq && el.btnRefreshReview) {
        el.btnRefreshReview.classList.remove('spinning');
      }
    }
  }

  function showMttFinishModal(title, sub, standings) {
    el.mttFinishTitle.textContent = title;
    el.mttFinishSub.textContent = sub;
    el.mttStandingsList.innerHTML = (standings || []).map(s => `
      <div class="standing-row">
        <span>#${s.rank} ${s.isAI ? '🤖' : '🧑'} ${s.name}</span>
        <span>${s.chips > 0 ? fmtNum(s.chips) + ' 筹码' : '已淘汰'}</span>
      </div>
    `).join('');
    el.mttFinishModal.classList.remove('hidden');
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
    el.mttFinishModal.classList.add('hidden');
    el.tableView.classList.add('hidden');
    el.lobbyView.classList.remove('hidden');
    el.lobbyMainCard.classList.remove('hidden');
    el.waitingRoomCard.classList.add('hidden');
    syncSoloPauseUI();
    refreshLobbyResumeBar();
  }

  // ===================== EVENT WIRING =====================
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
    const name = (el.playerNameInput.value || 'Cary').trim().slice(0, 14) || 'Cary';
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
    const name = (el.playerNameInput.value || 'Cary').trim().slice(0, 14) || 'Cary';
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

  el.btnFold.addEventListener('click', () => submitHeroAction('fold', 0));
  el.btnCall.addEventListener('click', () => {
    const st = getCurrentViewState();
    const hero = st && st.players.find(p => p.id === (st.mySeatId >= 0 ? st.mySeatId : 0));
    const toCall = hero ? Math.max(0, st.currentBet - hero.bet) : 0;
    submitHeroAction(toCall === 0 ? 'check' : 'call', 0);
  });
  el.btnRaise.addEventListener('click', () => {
    el.raisePopover.classList.toggle('hidden');
  });
  el.btnAllin.addEventListener('click', () => submitHeroAction('allin', 0));

  document.querySelectorAll('.preset-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const v = Number(btn.dataset.val) || Number(el.raiseSlider.min);
      el.raiseSlider.value = String(v);
      el.raiseAmountDisplay.textContent = fmtNum(v);
    });
  });
  el.raiseSlider.addEventListener('input', () => {
    el.raiseAmountDisplay.textContent = fmtNum(Number(el.raiseSlider.value));
  });
  $('btn-confirm-raise').addEventListener('click', () => {
    submitHeroAction('raise', Number(el.raiseSlider.value) || 0);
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
    el.mttFinishModal.classList.add('hidden');
    if (activeTransport === 'solo') startSoloSession('tournament', solo.seatCount, solo.aiDifficulty);
    else returnToLobby();
  });
  $('btn-mtt-lobby').addEventListener('click', returnToLobby);

  // Check for valid (< 30 min) saved solo session on initial page load (iOS Safari tab kill recovery!)
  refreshLobbyResumeBar();
})();

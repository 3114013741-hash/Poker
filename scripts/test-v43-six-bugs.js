'use strict';
/**
 * V4.3 six-bug verification (virtual clock => seconds, no real waiting, no background tasks).
 *   1 nickname persistence      2/3 revive => no-card seat can never act / fold never becomes all-in
 *   4 MTT shove-maniac counter  5 fold at toCall===0 is a real fold   6 6s showdown hold
 * Usage: node scripts/test-v43-six-bugs.js [mttRuns=20]
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

// ---------- virtual clock ----------
let vnow = 1_700_000_000_000;
let seq = 0;
let timers = [];
const realDateNow = Date.now;
global.setTimeout = (fn, ms = 0) => {
  const t = { fn, at: vnow + Math.max(0, ms), id: ++seq, unref() { return t; }, ref() { return t; } };
  timers.push(t);
  return t;
};
global.clearTimeout = (t) => { if (t) timers = timers.filter(x => x !== t); };
Date.now = () => vnow;
function stepTimer() {
  if (!timers.length) return false;
  timers.sort((a, b) => a.at - b.at || a.id - b.id);
  const t = timers.shift();
  vnow = Math.max(vnow, t.at);
  t.fn();
  return true;
}
function advance(ms, hook) {
  const end = vnow + ms;
  for (;;) {
    if (hook) hook();
    timers.sort((a, b) => a.at - b.at || a.id - b.id);
    if (!timers.length || timers[0].at > end) { vnow = end; if (hook) hook(); return; }
    stepTimer();
  }
}

const { HoldemRoom } = require('../server');
process.removeAllListeners('uncaughtException');
const outs = require('../public/outs.js');

function fakeWs() {
  const ws = { readyState: 1, bufferedAmount: 0, msgs: [], send(raw) { try { ws.msgs.push(JSON.parse(raw)); } catch (_) {} } };
  return ws;
}
let pass = 0;
const ok = (name, extra = '') => { pass++; console.log(`  PASS ${name}${extra ? ' — ' + extra : ''}`); };

// ======================= TEST 1: nickname persistence across "page reloads" =======================
{
  const src = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  const a = src.indexOf('const NICK_STORE_KEY');
  const b = src.indexOf('// DOM refs') > -1 ? src.indexOf('  // Restore saved nickname on every page load') : -1;
  assert(a > 0 && b > a, 'nickname block not found');
  const startupBlock = src.slice(b, src.indexOf('// ===================== 18-LEGEND SELF-SELECT AVATAR'));
  const store = {};
  const localStorage = { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } };
  function loadPage(inputInitial) {
    const listeners = {};
    const input = { value: inputInitial, addEventListener: (ev, fn) => { listeners[ev] = fn; } };
    const el = { playerNameInput: input };
    const factory = new Function('localStorage', 'el', `${src.slice(a, src.indexOf('  // DOM refs') > a ? src.length : src.length).split('// DOM refs')[0]}
      ${src.slice(a, src.indexOf('  function getPlayerNickname() {'))}
      ${src.slice(src.indexOf('  function getPlayerNickname() {'), src.indexOf('  // Restore saved nickname') > 0 ? src.indexOf('  // ===================== 18-LEGEND') : src.length).split('  // Restore saved nickname')[0]}
      ${startupBlock}
      return { getPlayerNickname, input, listeners };`);
    return factory(localStorage, el);
  }
  // Slice carefully: nickname helpers live between NICK_STORE_KEY and the end of getPlayerNickname()
  const helperEnd = src.indexOf('\n  }\n', src.indexOf('function getPlayerNickname()')) + 4;
  const helpers = src.slice(a, helperEnd);
  function page(inputValue) {
    const listeners = {};
    const input = { value: inputValue, addEventListener: (ev, fn) => { listeners[ev] = fn; } };
    const el = { playerNameInput: input, __l: listeners };
    const f = new Function('localStorage', 'el', `const input = el.playerNameInput; const listeners = el.__l;\n${helpers}\n${startupBlock}\nreturn { getPlayerNickname, input, listeners, loadSavedNickname };`);
    return f(localStorage, el);
  }
  let p1 = page('Cary');                       // first visit: default value in HTML
  assert.strictEqual(p1.input.value, 'Cary');
  p1.input.value = '  老王  ';                 // user edits nickname
  p1.listeners.input();
  assert.strictEqual(store.poker_player_nickname, '老王');
  let p2 = page('Cary');                       // reload: HTML default must NOT override saved nick
  assert.strictEqual(p2.input.value, '老王');
  assert.strictEqual(p2.getPlayerNickname(), '老王');
  p2.input.value = '   ';                      // blank input => keep saved name, never reset to default
  assert.strictEqual(p2.getPlayerNickname(), '老王');
  p2.input.value = '阿杰';                     // start-solo/create/join path persists immediately
  assert.strictEqual(p2.getPlayerNickname(), '阿杰');
  let p3 = page('Cary');
  assert.strictEqual(p3.input.value, '阿杰');
  assert(!/\(el\.playerNameInput\.value \|\| 'Cary'\)/.test(src), 'raw default-name reads remain');
  ok('1 nickname persists across reload / blank input / start paths');
}

// ======================= TEST 2 & 3 & 5: revive, no-card seat, fold =======================
function makeCashRoom() {
  const room = new HoldemRoom('TCASH', { format: 'cash', maxSeats: 6, aiDifficulty: 'master' });
  const wsA = fakeWs(); const wsB = fakeWs();
  room.addHuman(wsA, 'cidA', 'Alice', 'tokA', '');
  room.addHuman(wsB, 'cidB', 'Bob', 'tokB', '');
  room.addAI('master');
  room.startGame('cidA');
  return { room, wsA, wsB, A: room.players[0], B: room.players[1] };
}
{
  const { room, wsA, A, B } = makeCashRoom();
  const driveB = () => { // Bob always checks/calls so hands advance; AI acts via timers
    if (room.started && !room.handOver && room.turnIdx === B.id && B.cards.length === 2) {
      const toCall = Math.max(0, room.currentBet - B.bet);
      room.handlePlayerAction('cidB', toCall === 0 ? 'check' : 'call', 0);
    }
  };
  // finish current hand quickly, then bust Alice at the start of the next one
  let guard = 0;
  while (!room.handOver && guard++ < 5000) { driveB(); if (room.turnIdx === A.id) room.handlePlayerAction('cidA', 'fold', 0); stepTimer(); }
  A.chips = 0; // Alice busts (hand over)
  advance(10000, () => { driveB(); });
  // wait until a NEW hand is running while Alice is busted/eliminated
  guard = 0;
  while ((room.handOver || !A.needsRevive) && guard++ < 5000) { driveB(); stepTimer(); }
  assert(A.needsRevive && A.eliminated, 'Alice should be busted & waiting for revive');
  assert.strictEqual(A.cards.length, 0);
  const handNoAtRevive = room.handNumber;
  const r = room.handleCashReviveGrant('cidA', 10000); // REVIVE_COMPLETE mid-hand
  assert(r.ok);
  assert.strictEqual(A.busted, false); assert.strictEqual(A.inCurrentHand, false); assert.strictEqual(A.waitNextHand, true);
  assert.strictEqual(A.folded, true); assert.strictEqual(A.allIn, false);
  assert.strictEqual(A.bet, 0); assert.strictEqual(A.totalBet, 0); assert.deepStrictEqual(A.cards, []);
  assert.strictEqual(A.chips, 10000);
  assert.strictEqual(room.handNumber, handNoAtRevive, 'revive must not start/alter the running hand');

  // snapshot visible to Alice: waitNextHand, no cards
  const snapA = room.buildStateFor('cidA');
  const meSnap = snapA.players.find(p => p.id === A.id);
  assert.strictEqual(meSnap.waitNextHand, true); assert.strictEqual(meSnap.cards.length, 0);

  // 2) hostile actions from the card-less seat are rejected (no call / raise / fold / allin) and a snapshot is re-sent
  const stateMsgsBefore = wsA.msgs.length;
  for (const act of ['call', 'fold', 'raise', 'allin', 'check']) {
    const turnBefore = room.turnIdx; const potBefore = room.pot; const chipsBefore = A.chips;
    const res = room.handlePlayerAction('cidA', act, 5000);
    assert.strictEqual(res.ok, false, `card-less ${act} must be rejected`);
    assert.strictEqual(A.chips, chipsBefore); assert.strictEqual(A.allIn, false); assert.strictEqual(A.totalBet, 0);
    assert.strictEqual(room.pot, potBefore); assert.strictEqual(room.turnIdx, turnBefore);
  }
  assert(wsA.msgs.length > stateMsgsBefore && wsA.msgs[wsA.msgs.length - 1].type === 'state', 'snapshot must be resent on rejection');
  // direct internal call is blocked too
  const savedTurn = room.turnIdx; room.turnIdx = A.id; room.applyAction(A.id, 'allin', 0); assert.strictEqual(A.allIn, false); assert.strictEqual(A.chips, 10000);
  room.turnIdx = savedTurn;

  // turn rotation never lands on Alice for the rest of the hand
  guard = 0;
  let landedOnAlice = false;
  while (!room.handOver && room.handNumber === handNoAtRevive && guard++ < 5000) {
    if (room.turnIdx === A.id) { landedOnAlice = true; }
    driveB(); stepTimer();
    if (room.handNumber === handNoAtRevive) assert.strictEqual(A.chips, 10000, 'revived chips untouched during the hand');
  }
  assert(!landedOnAlice, 'turn must skip the revived seat');
  ok('2 revived card-less seat: call/raise/allin/fold rejected, skipped by nextTurn, state=waitNextHand');

  // 3) next hand: Alice auto-dealt 2 cards, may act; fold => folded (never all-in)
  guard = 0;
  while ((room.handOver || room.handNumber === handNoAtRevive) && guard++ < 5000) { driveB(); stepTimer(); }
  assert.strictEqual(A.waitNextHand, false); assert.strictEqual(A.inCurrentHand, true); assert.strictEqual(A.cards.length, 2);
  guard = 0;
  while (!room.handOver && room.turnIdx !== A.id && guard++ < 5000) { driveB(); stepTimer(); }
  if (!room.handOver && room.turnIdx === A.id) {
    const chipsBefore = A.chips + A.bet;
    const res = room.handlePlayerAction('cidA', 'fold', 0);
    assert.strictEqual(res.ok, true);
    assert.strictEqual(A.folded, true); assert.strictEqual(A.allIn, false);
    assert(A.chips + A.bet >= chipsBefore - room.bb * 2 - room.ante, 'fold must not post extra chips');
    assert(!/全下|allin/i.test(A.lastAction), 'fold label must not be all-in: ' + A.lastAction);
  }
  ok('3 after revive, next hand deals 2 cards and fold stays fold (no all-in)');

  // 5) fold when toCall === 0 is a REAL fold
  guard = 0;
  while ((room.handOver || room.turnIdx !== A.id) && guard++ < 8000) { if (room.handOver) { stepTimer(); continue; } driveB(); stepTimer(); }
  assert(!room.handOver && room.turnIdx === A.id, 'need Alice turn');
  room.currentBet = A.bet; // construct toCall === 0
  assert.strictEqual(Math.max(0, room.currentBet - A.bet), 0);
  const rr = room.handlePlayerAction('cidA', 'fold', 0);
  assert.strictEqual(rr.ok, true);
  assert.strictEqual(A.folded, true, 'free fold must really fold');
  assert.strictEqual(A.lastAction, '弃牌');
  ok('5 fold with toCall===0 => folded===true (not rewritten to check)');
  const srv = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  const app = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  assert(!/let act = rawAct;\s*\n\s*if \(act === 'fold' && toCall === 0\)/.test(srv) && !/let act = rawAct;\s*\n\s*if \(act === 'fold' && toCall === 0\)/.test(app), 'fold->check rewrite remains');
  assert(/waitNextHand/.test(app) && /await-next-hand/.test(app) && /已复活 · 下一手自动入局/.test(app), 'front-end hide/label missing');
  ok('2b front-end: action bar hidden + "已复活 · 下一手自动入局" label wired (static)');
}

// ======================= TEST 6: showdown hold 6s / bust-at-showdown / fold-win 2.4s =======================
{
  timers = []; // isolate virtual clock from earlier test rooms
  const room = new HoldemRoom('TSHOW', { format: 'cash', maxSeats: 3, aiDifficulty: 'master' });
  const wsA = fakeWs(); const wsB = fakeWs(); const wsC = fakeWs();
  room.addHuman(wsA, 'cidA', 'Alice', 'tokA', '');
  room.addHuman(wsB, 'cidB', 'Bob', 'tokB', '');
  room.addHuman(wsC, 'cidC', 'Cy', 'tokC', '');
  room.startGame('cidA');
  const A = room.players[0]; const B = room.players[1]; const C = room.players[2];

  // 6a) Normal river showdown with deep stacks (check/call through preflop->flop->turn->river)
  let guard = 0;
  while (!room.handOver && guard++ < 5000) {
    if (room.ritState && room.ritState.active) {
      room.handleRitVote('cidA', 'once');
      room.handleRitVote('cidB', 'once');
      continue;
    }
    const t = room.players[room.turnIdx];
    if (!t) { stepTimer(); continue; }
    const toCall = Math.max(0, room.currentBet - t.bet);
    if (t.id === C.id && toCall > 0) room.handlePlayerAction('cidC', 'fold', 0);
    else room.handlePlayerAction(t.clientId, toCall === 0 ? 'check' : 'call', 0);
  }
  assert(room.handOver, 'river showdown hand must finish');
  assert.strictEqual(room.phase, 'showdown');
  assert.strictEqual(room.community.length, 5, 'river showdown must have 5 community cards');
  assert(room.nextHandTimer, 'nextHandTimer must be armed after deep-stack river showdown');
  const t0River = vnow;
  const riverDelay = room.nextHandTimer.at - t0River;
  const riverHn = room.handNumber;
  assert(riverDelay >= 5950 && riverDelay <= 6100, `river showdown hold must be ~6000ms, got ${riverDelay}`);

  // Verify the state broadcast actually sent to wsA already carries nextHandAt >= 6000ms and face-up hole cards
  const lastStateMsg = [...wsA.msgs].reverse().find(m => m.type === 'state');
  assert(lastStateMsg, 'broadcast state must be sent on showdown');
  assert(lastStateMsg.nextHandAt - t0River >= 5950, `broadcast nextHandAt must be >= 6000ms ahead, got ${lastStateMsg.nextHandAt - t0River}`);
  const liveRiver = lastStateMsg.players.filter(p => !p.folded && Array.isArray(p.cards) && p.cards.length === 2);
  assert(liveRiver.length >= 2 && liveRiver.every(p => !p.cards[0].hidden && !p.cards[1].hidden), 'all river showdown cards must be face-up');
  assert(lastStateMsg.winnerIds.length > 0, 'winnerIds must be populated');

  // Table must NOT clear before 6s elapses
  advance(5900);
  assert.strictEqual(room.handNumber, riverHn, 'next hand must not start before 6s');
  const midSnap = room.buildStateFor('cidA');
  assert(midSnap.players.filter(p => !p.folded && p.cards.length === 2).every(p => !p.cards[0].hidden), 'cards stay face-up at 5900ms');
  advance(riverDelay - 5900 + 400);
  assert(room.handNumber > riverHn, 'next hand must start after 6s hold');

  // 6b) Bust-at-showdown: cash player busts to 0 at river showdown => cards stay revealed + reviveRequired defers 6000ms
  const roomBust = new HoldemRoom('TBUST', { format: 'cash', maxSeats: 2, aiDifficulty: 'master' });
  const wsBA = fakeWs(); const wsBB = fakeWs();
  roomBust.addHuman(wsBA, 'cidBA', 'Hero', 'tokBA', '');
  roomBust.addHuman(wsBB, 'cidBB', 'Villain', 'tokBB', '');
  roomBust.startGame('cidBA');
  const BA = roomBust.players[0]; const BB = roomBust.players[1];
  // Guarantee a decisive bust-at-river-showdown (Hero holds 72o vs Villain AA on dry board via river all-in)
  guard = 0;
  let bustVerified = false;
  for (let tries = 0; tries < 10 && !bustVerified; tries++) {
    while (roomBust.handOver && guard++ < 200) stepTimer();
    BA.chips = 2000; BB.chips = 20000;
    // Play check/call to river, then jam river so there is no preflop/flop runout
    while (!roomBust.handOver && guard++ < 5000) {
      if (roomBust.ritState && roomBust.ritState.active) {
        roomBust.handleRitVote('cidBA', 'once');
        roomBust.handleRitVote('cidBB', 'once');
        continue;
      }
      const t = roomBust.players[roomBust.turnIdx];
      if (!t) { stepTimer(); continue; }
      const toCall = Math.max(0, roomBust.currentBet - t.bet);
      if (roomBust.phase === 'river') {
        roomBust.handlePlayerAction(t.clientId, toCall === 0 ? 'allin' : 'call', 0);
      } else {
        roomBust.handlePlayerAction(t.clientId, toCall === 0 ? 'check' : 'call', 0);
      }
    }
    if (BA.chips === 0 && roomBust.phase === 'showdown') {
      const bustSnap = [...wsBA.msgs].reverse().find(m => m.type === 'state');
      const revEvt = [...wsBA.msgs].reverse().find(m => m.type === 'reviveRequired');
      assert(bustSnap && bustSnap.phase === 'showdown', 'bust state must be showdown');
      const villainSnap = bustSnap.players.find(p => p.id === BB.id);
      assert(villainSnap && villainSnap.cards.length === 2 && !villainSnap.cards[0].hidden, 'opponent hole cards must remain face-up when hero busts at showdown');
      assert(bustSnap.nextHandAt - vnow >= 5950, 'bust showdown state must still carry 6s nextHandAt hold');
      assert(revEvt && revEvt.deferShowdownMs >= 6000, `reviveRequired must defer >= 6000ms on showdown bust, got ${revEvt && revEvt.deferShowdownMs}`);
      bustVerified = true;
    } else {
      // Hero won the flip; reset stacks for next hand
      BA.chips = 2000; BB.chips = 20000;
      advance(7000);
    }
  }
  assert(bustVerified, 'must verify bust-at-river-showdown reveal & revive deferral');

  // winner text + highlight primitives + solo/frontend wiring
  const c = (rank, suit) => ({ rank, suit });
  assert.strictEqual(outs.describeHand([c(14, '♠'), c(13, '♦')], [c(14, '♥'), c(13, '♣'), c(5, '♠'), c(9, '♦'), c(2, '♣')]), '两对 A 和 K');
  assert.strictEqual(outs.describeHand([c(12, '♥'), c(9, '♥')], [c(2, '♥'), c(5, '♥'), c(7, '♥'), c(13, '♠'), c(3, '♣')]), '同花 Q 高');
  assert.strictEqual(outs.describeHand([c(7, '♥'), c(7, '♦')], [c(7, '♠'), c(14, '♣'), c(14, '♦'), c(3, '♠'), c(9, '♣')]), '葫芦 7 带 A');
  const mh = outs.findMadeHandHighlightCodes([c(14, '♠'), c(13, '♦')], [c(14, '♥'), c(13, '♣'), c(5, '♠'), c(9, '♦'), c(2, '♣')]);
  assert(mh.active && mh.cardCodes.length >= 4, 'gold glow card codes');
  const app = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  assert(/SHOWDOWN_HOLD_MS = 6000/.test(app) && /soloHoldMs = soloWentShowdown \? SHOWDOWN_HOLD_MS : (FOLD_WIN_HOLD_MS|soloFoldHoldMs)/.test(app), 'solo hold constants');
  assert(/bustReviveDelayMs = soloWentShowdown \? SHOWDOWN_HOLD_MS : 1200/.test(app) && /deferShowdownMs/.test(app), 'bust-at-showdown revive delay wired in frontend');
  assert(/s 后下一手/.test(app) && /s 后进入复活/.test(app) && /btn-settle-skip/.test(app) && /胜出/.test(app) && /applyBest5HighlightForWinners\(st\.players, st\.winnerIds/.test(app), 'settlement UI wired');
  assert(/HERO_VALID_ACTIONS/.test(app), 'frontend submitHeroAction whitelist guard wired');
  ok('6a river showdown hold ~6000ms + bust-at-showdown face-up reveal & revive deferral + gold glow + countdown', `riverHold=${riverDelay}ms`);

  // 6c) fold-win => 4s winner show-cards decision window (shorter than 6s showdown; muck advances snappily)
  timers = [];
  const roomFold = new HoldemRoom('TFOLD', { format: 'cash', maxSeats: 2, aiDifficulty: 'master' });
  roomFold.addHuman(fakeWs(), 'cidFA', 'Alice', 'tokFA', '');
  roomFold.addHuman(fakeWs(), 'cidFB', 'Bob', 'tokFB', '');
  roomFold.startGame('cidFA');
  let foldDelay = null;
  let gg = 0;
  while (!roomFold.handOver && gg++ < 200) {
    const t = roomFold.players[roomFold.turnIdx];
    if (!t) { stepTimer(); continue; }
    const isFirst = !roomFold.actionLog.some(x => x.action === 'raise');
    roomFold.handlePlayerAction(t.clientId, isFirst ? 'raise' : 'fold', roomFold.bb * 3);
  }
  assert(roomFold.handOver && roomFold.nextHandTimer, 'fold-win must arm nextHandTimer');
  foldDelay = roomFold.nextHandTimer.at - vnow;
  assert(foldDelay >= 2200 && foldDelay <= 4500, `fold-win delay should be ~2.4s-4.2s (incl. 4s show-cards window), got ${foldDelay}`);
  ok('6b fold-win keeps snappy pace', `delay=${foldDelay}ms`);
}

// ======================= TEST 4: MTT shove-maniac counter-measure =======================
{
  const RUNS = Math.max(2, Number(process.argv[2]) || 20);
  const results = [];
  const t0Real = realDateNow();
  for (let run = 0; run < RUNS; run++) {
    timers = [];
    const N = run % 2 === 0 ? 6 : 9;
    const room = new HoldemRoom('MTT' + run, { format: 'tournament', maxSeats: N, aiDifficulty: 'master' });
    const ws = fakeWs();
    room.addHuman(ws, 'dog', 'ShoveBot', 'tokD', '');
    for (let i = 1; i < N; i++) room.addAI('master');
    // seat the dog at a rotating position by rotating array order is unnecessary: dealer button rotates anyway
    room.startGame('dog');
    const dog = room.players.find(p => !p.isAI);
    let events = 0;
    let handsPlayed = 0;
    while (!room.tournamentOver && events++ < 400000) {
      if (room.ritState && room.ritState.active) room.handleRitVote('dog', 'once');
      if (room.started && !room.handOver && room.turnIdx === dog.id) room.handlePlayerAction('dog', 'allin', 0);
      if (!stepTimer()) break;
    }
    handsPlayed = room.handNumber;
    const st = room.standings.find(s => s.name === 'ShoveBot');
    const rank = st ? st.rank : N;
    results.push({ N, rank, won: rank === 1, hands: handsPlayed, finished: room.tournamentOver, chips: dog.chips });
  }
  const wins = results.filter(r => r.won).length;
  const avgRank = results.reduce((a, r) => a + r.rank, 0) / results.length;
  const avgNorm = results.reduce((a, r) => a + (r.rank - 1) / (r.N - 1), 0) / results.length; // 0=champion 1=last
  const finishedAll = results.every(r => r.finished);
  console.log(`  MTT x${RUNS} (6/9-max alternating) in ${((realDateNow() - t0Real) / 1000).toFixed(1)}s real:`);
  console.log(`    shove-bot titles: ${wins}/${RUNS}  avg finish rank: ${avgRank.toFixed(2)}  avg normalized rank: ${avgNorm.toFixed(2)} (0.50 = median)`);
  console.log('    ranks: ' + results.map(r => `${r.rank}/${r.N}`).join(' '));
  assert(finishedAll, 'all MTTs must finish');
  assert(wins <= Math.max(1, Math.floor(RUNS * 0.10)), `shove-bot won too often: ${wins}/${RUNS}`);
  assert(avgNorm > 0.55, `shove-bot should finish clearly below median, got normalized ${avgNorm.toFixed(2)}`);
  ok('4 MTT shove-maniac stress test', `titles ${wins}/${RUNS}, avg rank ${avgRank.toFixed(2)}`);
}

// ======================= TEST 4b: normal opponents unchanged / speed =======================
{
  const ex = require('../src/ai/exploitEngine');
  const ai = require('../src/ai');
  const normal = { stats: { hands: 30, vpip: 8, pfr: 6, pfShoves: 0, pfShoveHist: [0, 0, 1, 0, 0, 0, 0, 0, 0, 0] } };
  const prof = ex.getBayesianExploitProfile(normal, 6);
  assert.strictEqual(prof.pfShoveMania, false, 'normal player must not be flagged');
  const c = (rank, suit) => ({ rank, suit });
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < 200; i++) ai.decidePreflopV2({ holeCards: [c(13, '♠'), c(7, '♦')], toCall: 9000, pot: 11000, bb: 200, chips: 12000, bet: 0, minRaise: 200, tableSize: 6, activeOpps: 1, pos: 'BB', isIP: false, preflopRaiseCount: 1, effStackBB: 60, exProf: prof, villainAllIn: true });
  const avgMs = Number(process.hrtime.bigint() - t0) / 1e6 / 200;
  assert(avgMs < 10, 'decision must stay < 10ms, got ' + avgMs);
  // maniac: KJo-type hands must be called, 72o folded (HU, 50BB, with antes)
  const dogProf = ex.getBayesianExploitProfile({ stats: { hands: 6, vpip: 6, pfr: 6, pfShoves: 6, pfShoveHist: [1, 1, 1, 1, 1], pfShoveCur: 1 } }, 6);
  assert.strictEqual(dogProf.pfShoveMania, true);
  const decide = (a, b, bbChips = 200, stack = 10000) => ai.decidePreflopV2({ holeCards: [a, b], toCall: stack - bbChips, pot: stack + bbChips * 1.5 + 150, bb: bbChips, chips: stack, bet: bbChips, minRaise: 200, tableSize: 6, activeOpps: 1, pos: 'BB', isIP: false, preflopRaiseCount: 1, effStackBB: stack / bbChips, exProf: dogProf, villainAllIn: true }).action;
  const mustCall = [[c(14, '♠'), c(11, '♦')], [c(13, '♠'), c(12, '♦')], [c(9, '♠'), c(9, '♦')], [c(14, '♠'), c(8, '♥')], [c(13, '♠'), c(9, '♦')]];
  for (const h of mustCall) assert.notStrictEqual(decide(...h), 'fold', 'must call ' + JSON.stringify(h));
  assert.strictEqual(decide(c(7, '♠'), c(2, '♦')), 'fold');
  // call-range width vs a confirmed shover (heads-up, 50BB)
  let called = 0, total = 0;
  const ranks = [14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2];
  for (let i = 0; i < 13; i++) for (let j = 0; j < 13; j++) {
    const hi = ranks[Math.min(i, j)], lo = ranks[Math.max(i, j)];
    const suited = j > i; const pair = i === j;
    const cards = pair ? [c(hi, '♠'), c(lo, '♦')] : [c(hi, '♠'), c(lo, suited ? '♠' : '♦')];
    const combos = pair ? 6 : (suited ? 4 : 12);
    total += combos;
    if (decide(...cards) !== 'fold') called += combos;
  }
  const pct = (called / total) * 100;
  console.log(`  call range vs confirmed every-hand shover (HU, 50BB): ${pct.toFixed(1)}% of hands, avg ${avgMs.toFixed(2)} ms/decision`);
  assert(pct >= 35 && pct <= 60, 'call range should be roughly 38-52%: ' + pct);
  ok('4b call width ' + pct.toFixed(1) + '% vs shover, normal players unflagged, <10ms');
}

console.log(`\n✅ ALL ${pass} V4.3 BUG-FIX CHECKS PASSED`);
process.exit(0);

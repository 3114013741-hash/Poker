'use strict';

/**
 * Automated 5-Scenario Stress Test: iOS Safari Background-Switch Anti-Crash & Anti-Stall
 * Covers:
 *  1. Normal short disconnect (5s off-turn) -> rejoin with playerToken, intact cards/chips, 0 latency spike on friend
 *  2. Disconnect on own turn -> real 12s quick auto-check/fold advances game without stalling friend + 2-hand auto Sit-Out & sitIn
 *  3. Stale socket race -> new connId wins, delayed close on old socket MUST NOT disconnect/kick active player
 *  4. High-frequency rapid backgrounding (5x disconnect/reconnect in <10s) -> no duplicate seats, no broadcast storm, stable friend latency
 *  5. 9-Max MTT simultaneous 3-human drop + staggered rejoin -> 0 uncaught exceptions, stable RSS memory
 */

const assert = require('assert');
const { WebSocket } = require('ws');
const { createAppServer } = require('../server');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let uncaughtCount = 0;
let unhandledCount = 0;
process.on('uncaughtException', (err) => {
  uncaughtCount++;
  console.error('[UNCAUGHT]', err);
});
process.on('unhandledRejection', (err) => {
  unhandledCount++;
  console.error('[UNHANDLED]', err);
});

class TestClient {
  constructor(url, label) {
    this.url = url;
    this.label = label;
    this.ws = null;
    this.messages = [];
    this.states = [];
    this.stateVersions = [];
    this.rejoinSnapshots = [];
    this.roomCode = '';
    this.playerToken = '';
    this.seatId = -1;
    this.connId = 0;
    this.waiters = [];
    this.pongWaiters = [];
  }

  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      this.ws = ws;
      const onErr = (err) => reject(err);
      ws.once('error', onErr);
      ws.once('open', () => {
        ws.off('error', onErr);
        ws.on('message', (raw) => {
          let msg;
          try { msg = JSON.parse(raw.toString()); } catch (_) { return; }
          msg._recvAt = Date.now();
          this.messages.push(msg);

          if (msg.type === 'pong') {
            const w = this.pongWaiters.shift();
            if (w) w(msg._recvAt);
          }
          if (msg.type === 'roomJoined') {
            this.roomCode = msg.roomCode;
            if (msg.playerToken) this.playerToken = msg.playerToken;
            if (typeof msg.playerId === 'number') this.seatId = msg.playerId;
            if (msg.connId) this.connId = msg.connId;
          }
          if (msg.type === 'rejoinSuccess') {
            this.roomCode = msg.roomCode;
            if (msg.playerToken) this.playerToken = msg.playerToken;
            if (typeof msg.playerId === 'number') this.seatId = msg.playerId;
            if (msg.connId) this.connId = msg.connId;
          }
          if (msg.type === 'state') {
            this.states.push(msg);
            if (typeof msg.stateVersion === 'number') {
              this.stateVersions.push(msg.stateVersion);
            }
            if (msg.isRejoinSnapshot) {
              this.rejoinSnapshots.push(msg);
            }
            if (typeof msg.mySeatId === 'number' && msg.mySeatId >= 0) {
              this.seatId = msg.mySeatId;
            }
          }

          for (let i = this.waiters.length - 1; i >= 0; i--) {
            const wt = this.waiters[i];
            if (wt.pred(msg)) {
              clearTimeout(wt.timer);
              this.waiters.splice(i, 1);
              wt.resolve(msg);
            }
          }
        });
        ws.on('error', () => {});
        resolve(ws);
      });
    });
  }

  send(payload) {
    assert(this.ws && this.ws.readyState === WebSocket.OPEN, `${this.label}: ws not open`);
    this.ws.send(JSON.stringify(payload));
  }

  latestState() {
    return this.states.length ? this.states[this.states.length - 1] : null;
  }

  waitFor(pred, timeoutMs = 8000, desc = 'message') {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.timer === timer);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error(`${this.label}: timeout waiting for ${desc} (${timeoutMs}ms)`));
      }, timeoutMs);
      this.waiters.push({ pred, resolve, timer });
    });
  }

  async pingLatencyMs() {
    const t0 = Date.now();
    const p = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${this.label}: ping timeout`)), 3000);
      this.pongWaiters.push((recvAt) => {
        clearTimeout(timer);
        resolve(Math.max(0, recvAt - t0));
      });
    });
    this.send({ type: 'ping', ts: t0 });
    return p;
  }

  async disconnectAbrupt() {
    const ws = this.ws;
    if (!ws) return;
    if (ws.readyState === WebSocket.CLOSED) return;
    await new Promise((resolve) => {
      ws.once('close', resolve);
      ws.terminate();
    });
  }

  async closeClean() {
    const ws = this.ws;
    if (!ws) return;
    if (ws.readyState === WebSocket.CLOSED) return;
    await new Promise((resolve) => {
      ws.once('close', resolve);
      ws.close();
    });
  }

  async rejoin(roomCode, playerToken) {
    const t0 = Date.now();
    await this.connect();
    const okP = this.waitFor((m) => m.type === 'rejoinSuccess', 5000, 'rejoinSuccess');
    const snapP = this.waitFor((m) => m.type === 'state' && m.isRejoinSnapshot === true, 5000, 'rejoin snapshot');
    this.send({ type: 'REJOIN_ROOM', roomCode, playerToken });
    const [okMsg, snapMsg] = await Promise.all([okP, snapP]);
    return { elapsedMs: Date.now() - t0, okMsg, snapMsg };
  }
}

function getRssMb() {
  return Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1));
}

async function runAll() {
  const { server, wss, rooms } = createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const wsUrl = `ws://127.0.0.1:${port}`;

  const metrics = {
    startRssMb: getRssMb(),
    peakRssMb: getRssMb(),
    endRssMb: 0,
    reconnectLatenciesMs: [],
    friendMaxLatencyMs: 0,
    scenario2AutoActMs: 0,
    scenario4FriendStates: 0
  };

  const trackMem = () => {
    const cur = getRssMb();
    if (cur > metrics.peakRssMb) metrics.peakRssMb = cur;
  };
  const trackFriendLat = (ms) => {
    if (ms > metrics.friendMaxLatencyMs) metrics.friendMaxLatencyMs = ms;
  };

  const allClients = [];
  const makeClient = async (label) => {
    const c = new TestClient(wsUrl, label);
    await c.connect();
    allClients.push(c);
    return c;
  };

  try {
    console.log(`\n🚀 [V3.4 Stress Test] Server listening on ${wsUrl} (Start RSS: ${metrics.startRssMb} MB)\n`);

    // =========================================================================
    // SCENARIO 1: Off-turn 5s disconnect -> Rejoin with playerToken
    // =========================================================================
    console.log('--- Scenario 1: 正常行动中短切 (5s off-turn disconnect & rejoin) ---');
    {
      const c1 = await makeClient('S1-P1');
      const c2 = await makeClient('S1-P2');

      const joined1 = c1.waitFor((m) => m.type === 'roomJoined', 4000, 'roomJoined');
      c1.send({ type: 'createRoom', format: 'cash', maxSeats: 6, name: 'Alice' });
      const j1 = await joined1;

      const joined2 = c2.waitFor((m) => m.type === 'roomJoined', 4000, 'roomJoined');
      c2.send({ type: 'joinRoom', roomCode: j1.roomCode, name: 'Bob' });
      await joined2;

      const startP1 = c1.waitFor((m) => m.type === 'state' && m.started && m.handNumber >= 1, 5000, 'hand 1 P1');
      const startP2 = c2.waitFor((m) => m.type === 'state' && m.started && m.handNumber >= 1, 5000, 'hand 1 P2');
      c1.send({ type: 'startGame' });
      const [st1, st2] = await Promise.all([startP1, startP2]);

      // Pick whoever is NOT currently on turn as Player A (off-turn), friend as Player B (on-turn)
      const playerA = st1.turnIdx === c1.seatId ? c2 : c1;
      const playerB = playerA === c1 ? c2 : c1;
      const stA = playerA === c1 ? st1 : st2;
      const meABefore = stA.players.find((p) => p.id === playerA.seatId);
      const cardsBefore = JSON.stringify(meABefore.cards);
      const chipsBefore = meABefore.chips;
      const savedToken = playerA.playerToken;
      const roomCode = j1.roomCode;

      assert.strictEqual(meABefore.cards.length, 2, 'S1: Player A should have 2 hole cards');

      const dcSeenByB = playerB.waitFor(
        (m) => m.type === 'state' && m.players.some((p) => p.id === playerA.seatId && p.disconnected === true),
        4000,
        'B sees A disconnected'
      );
      await playerA.disconnectAbrupt();
      await dcSeenByB;

      // Stay offline 5 seconds while Player B checks server responsiveness every 1s
      const dropStart = Date.now();
      for (let i = 0; i < 4; i++) {
        await sleep(1150);
        const lat = await playerB.pingLatencyMs();
        trackFriendLat(lat);
        assert(lat < 150, `S1: friend ping latency spike (${lat}ms)`);
      }
      const rem = 5000 - (Date.now() - dropStart);
      if (rem > 0) await sleep(rem);

      // Rejoin Player A
      const snapCountBefore = playerA.rejoinSnapshots.length;
      const stateCountBefore = playerA.states.length;
      const onlineSeenByB = playerB.waitFor(
        (m) => m.type === 'state' && m.players.some((p) => p.id === playerA.seatId && p.disconnected === false),
        4000,
        'B sees A reconnected'
      );
      const rj = await playerA.rejoin(roomCode, savedToken);
      await onlineSeenByB;
      await sleep(150);

      metrics.reconnectLatenciesMs.push(rj.elapsedMs);
      const meAAfter = rj.snapMsg.players.find((p) => p.id === playerA.seatId);
      assert.strictEqual(JSON.stringify(meAAfter.cards), cardsBefore, 'S1: hole cards must remain identical');
      assert.strictEqual(meAAfter.chips, chipsBefore, 'S1: chips must remain identical');
      assert.strictEqual(meAAfter.disconnected, false, 'S1: A must be online after rejoin');
      assert.strictEqual(playerA.rejoinSnapshots.length - snapCountBefore, 1, 'S1: exactly 1 rejoin snapshot');
      assert.strictEqual(playerA.states.length - stateCountBefore, 1, 'S1: zero backlog state replay on rejoin');

      // Player B acts smoothly and broadcast arrives fast
      const tAct = Date.now();
      const afterAct = playerA.waitFor((m) => m.type === 'state' && m.turnIdx === playerA.seatId, 4000, 'turn moves to A');
      playerB.send({ type: 'action', action: 'call', raiseTo: 0 });
      await afterAct;
      const bcastLat = Date.now() - tAct;
      trackFriendLat(bcastLat);
      assert(bcastLat < 200, `S1: post-rejoin action broadcast too slow (${bcastLat}ms)`);

      await c1.closeClean();
      await c2.closeClean();
      if (rooms.has(roomCode)) { rooms.get(roomCode).clearTimers(true); rooms.delete(roomCode); }
      trackMem();
      console.log(`✅ Scenario 1 PASS (reconnect=${rj.elapsedMs}ms, actionBroadcast=${bcastLat}ms, 0 backlog replay)`);
    }

    // =========================================================================
    // SCENARIO 2: Disconnect on OWN turn -> real 12s auto-Check/Fold + 2-hand Sit-Out & Sit-In
    // =========================================================================
    console.log('--- Scenario 2: 轮到自己时切后台 (12s quick grace auto-act + 2-hand Sit-Out) ---');
    {
      const c1 = await makeClient('S2-P1');
      const c2 = await makeClient('S2-P2');

      const j1P = c1.waitFor((m) => m.type === 'roomJoined', 4000);
      c1.send({ type: 'createRoom', format: 'cash', maxSeats: 6, name: 'TurnDropper' });
      const j1 = await j1P;
      const roomCode = j1.roomCode;

      const j2P = c2.waitFor((m) => m.type === 'roomJoined', 4000);
      c2.send({ type: 'joinRoom', roomCode, name: 'FriendWaiter' });
      await j2P;

      const startP1 = c1.waitFor((m) => m.type === 'state' && m.started && m.handNumber === 1, 5000);
      const startP2 = c2.waitFor((m) => m.type === 'state' && m.started && m.handNumber === 1, 5000);
      c1.send({ type: 'startGame' });
      const [st1] = await Promise.all([startP1, startP2]);

      // Select whoever is ON TURN as Player A
      const playerA = st1.turnIdx === c1.seatId ? c1 : c2;
      const playerB = playerA === c1 ? c2 : c1;
      const savedTokenA = playerA.playerToken;

      const tDrop = Date.now();
      const autoActP = playerB.waitFor(
        (m) => m.type === 'state' && (m.handOver === true || m.turnIdx !== playerA.seatId),
        16000,
        '12s offline auto-check/fold'
      );
      await playerA.disconnectAbrupt();
      const autoState = await autoActP;
      const autoElapsed = Date.now() - tDrop;
      metrics.scenario2AutoActMs = autoElapsed;

      assert(autoElapsed >= 11200 && autoElapsed <= 14500, `S2: expected ~12s auto-act, got ${autoElapsed}ms`);
      assert(autoState.handOver === true || autoState.turnIdx === playerB.seatId, 'S2: game must advance smoothly');

      // Now verify 2-consecutive-offline-hands -> auto Sit-Out -> Rejoin -> sitIn!
      // Use room instance to speed up the remaining 2nd/3rd hand grace slightly so test stays crisp
      const room = rooms.get(roomCode);
      room.disconnectTurnGraceMs = 300;
      const plA = room.players.find((p) => p.id === playerA.seatId);
      // Hand 1 had _wasOnlineThisHand = true (A was online at deal time). Deal Hand 2 & Hand 3 while A is offline:
      const waitSitOut = playerB.waitFor(
        (m) => m.type === 'state' && m.players.some((p) => p.id === playerA.seatId && p.sittingOut === true),
        12000,
        '2 consecutive offline hands -> sittingOut'
      );
      if (room.handOver) {
        playerB.send({ type: 'nextHand' });
      }
      // Poll-assist advancing Hand 2 & Hand 3 cleanly as B folds/nextHands so A gets dealt 2 full hands offline
      let safety = 0;
      while (!plA.sittingOut && safety < 25) {
        safety++;
        await sleep(350);
        const cur = playerB.latestState();
        if (!cur) continue;
        if (cur.handOver && !plA.sittingOut) {
          playerB.send({ type: 'nextHand' });
        } else if (!cur.handOver && cur.turnIdx === playerB.seatId) {
          playerB.send({ type: 'action', action: 'call', raiseTo: 0 });
        }
      }
      await waitSitOut;
      assert.strictEqual(plA.sittingOut, true, 'S2: Player A must auto-transition to sittingOut after 2 offline hands');

      // Rejoin Player A -> should see mySittingOut === true -> send sitIn -> mySittingOut becomes false!
      const rj = await playerA.rejoin(roomCode, savedTokenA);
      metrics.reconnectLatenciesMs.push(rj.elapsedMs);
      assert.strictEqual(rj.snapMsg.mySittingOut, true, 'S2: rejoin snapshot must show mySittingOut=true');

      const sitInP = playerA.waitFor((m) => m.type === 'state' && m.mySittingOut === false, 4000, 'sitIn confirmed');
      playerA.send({ type: 'sitIn' });
      const satInSt = await sitInP;
      assert.strictEqual(satInSt.mySittingOut, false, 'S2: sitIn must clear mySittingOut');

      await c1.closeClean();
      await c2.closeClean();
      if (rooms.has(roomCode)) { rooms.get(roomCode).clearTimers(true); rooms.delete(roomCode); }
      trackMem();
      console.log(`✅ Scenario 2 PASS (12s auto-act=${autoElapsed}ms, 2-hand Sit-Out & sitIn verified)`);
    }

    // =========================================================================
    // SCENARIO 3: Stale Socket Close Race (connId generation isolation)
    // =========================================================================
    console.log('--- Scenario 3: 旧连接竞态测试 (Delayed old ws.close MUST NOT kick new ws) ---');
    {
      const c1 = await makeClient('S3-P1-Old');
      const c2 = await makeClient('S3-P2');

      const j1P = c1.waitFor((m) => m.type === 'roomJoined', 4000);
      c1.send({ type: 'createRoom', format: 'cash', maxSeats: 6, name: 'RacePlayer' });
      const j1 = await j1P;
      const roomCode = j1.roomCode;
      const token1 = j1.playerToken;
      const oldConnId = j1.connId;

      const j2P = c2.waitFor((m) => m.type === 'roomJoined', 4000);
      c2.send({ type: 'joinRoom', roomCode, name: 'Watcher' });
      await j2P;

      const startP = c2.waitFor((m) => m.type === 'state' && m.started, 5000);
      c1.send({ type: 'startGame' });
      await startP;

      // DO NOT close c1 yet! Open brand-new socket c1New & REJOIN_ROOM (simulating iOS half-open zombie socket!)
      const c1New = new TestClient(wsUrl, 'S3-P1-New');
      allClients.push(c1New);
      const rj = await c1New.rejoin(roomCode, token1);
      metrics.reconnectLatenciesMs.push(rj.elapsedMs);
      assert(rj.okMsg.connId > oldConnId, `S3: new connId (${rj.okMsg.connId}) must exceed old (${oldConnId})`);

      // Track if Watcher EVER sees RacePlayer marked disconnected after old socket closes!
      let falselyMarkedOffline = false;
      const msgIdxBefore = c2.states.length;

      // Deliberately delay and then close the OLD socket c1
      await sleep(150);
      await c1.disconnectAbrupt();
      await sleep(450);

      for (let i = msgIdxBefore; i < c2.states.length; i++) {
        const p0 = c2.states[i].players.find((p) => p.id === 0);
        if (p0 && p0.disconnected) falselyMarkedOffline = true;
      }

      const room = rooms.get(roomCode);
      const seat0 = room.players.find((p) => p.id === 0);
      assert.strictEqual(falselyMarkedOffline, false, 'S3: stale socket close MUST NOT mark active player disconnected');
      assert.strictEqual(seat0.disconnected, false, 'S3: server player must remain connected');
      assert.strictEqual(seat0.connId, rj.okMsg.connId, 'S3: server connId must remain new generation');
      assert.strictEqual(c1New.ws.readyState, WebSocket.OPEN, 'S3: new socket must remain OPEN');

      // Confirm new socket is fully interactive
      const lat = await c1New.pingLatencyMs();
      assert(lat < 150, `S3: new socket ping failed/slow (${lat}ms)`);

      await c1New.closeClean();
      await c2.closeClean();
      if (rooms.has(roomCode)) { rooms.get(roomCode).clearTimers(true); rooms.delete(roomCode); }
      trackMem();
      console.log(`✅ Scenario 3 PASS (oldConnId=${oldConnId} -> newConnId=${rj.okMsg.connId}, stale close cleanly ignored)`);
    }

    // =========================================================================
    // SCENARIO 4: High-Frequency Rapid Backgrounding (5x drop/rejoin in <10s)
    // =========================================================================
    console.log('--- Scenario 4: 高频反复切后台 (5x disconnect/reconnect within 10s) ---');
    {
      const c1 = await makeClient('S4-Flapper');
      const c2 = await makeClient('S4-Friend');

      const j1P = c1.waitFor((m) => m.type === 'roomJoined', 4000);
      c1.send({ type: 'createRoom', format: 'cash', maxSeats: 6, name: 'WeChatSwitcher' });
      const j1 = await j1P;
      const roomCode = j1.roomCode;
      const token1 = j1.playerToken;

      const j2P = c2.waitFor((m) => m.type === 'roomJoined', 4000);
      c2.send({ type: 'joinRoom', roomCode, name: 'SteadyFriend' });
      await j2P;

      const startP = c2.waitFor((m) => m.type === 'state' && m.started, 5000);
      c1.send({ type: 'startGame' });
      await startP;

      const statesBefore = c2.states.length;
      const versionsStartIdx = c2.stateVersions.length;
      const tStart = Date.now();

      for (let cycle = 1; cycle <= 5; cycle++) {
        await c1.disconnectAbrupt();
        await sleep(180);
        const rj = await c1.rejoin(roomCode, token1);
        metrics.reconnectLatenciesMs.push(rj.elapsedMs);
        assert.strictEqual(rj.snapMsg.players.length, 2, `S4 cycle ${cycle}: no duplicate seats`);
        const pingLat = await c2.pingLatencyMs();
        trackFriendLat(pingLat);
        assert(pingLat < 150, `S4 cycle ${cycle}: friend latency spike ${pingLat}ms`);
        await sleep(220);
      }
      const totalElapsed = Date.now() - tStart;
      assert(totalElapsed < 10000, `S4: 5 cycles took ${totalElapsed}ms (> 10s)`);

      const friendStatesDelta = c2.states.length - statesBefore;
      metrics.scenario4FriendStates = friendStatesDelta;
      // 5 disconnects + 5 rejoins = ~10 state pushes (bounded strictly <= 25, zero broadcast storm)
      assert(friendStatesDelta >= 5 && friendStatesDelta <= 25, `S4: unexpected broadcast volume (${friendStatesDelta})`);

      // Verify strictly monotonic stateVersion on friend socket
      for (let i = Math.max(1, versionsStartIdx); i < c2.stateVersions.length; i++) {
        assert(
          c2.stateVersions[i] > c2.stateVersions[i - 1],
          `S4: non-monotonic stateVersion ${c2.stateVersions[i - 1]} -> ${c2.stateVersions[i]}`
        );
      }

      const room = rooms.get(roomCode);
      assert.strictEqual(room.players.length, 2, 'S4: room must have exactly 2 seats');
      assert.strictEqual(room.clients.size, 2, 'S4: room must hold exactly 2 active sockets');

      await c1.closeClean();
      await c2.closeClean();
      if (rooms.has(roomCode)) { rooms.get(roomCode).clearTimers(true); rooms.delete(roomCode); }
      trackMem();
      console.log(`✅ Scenario 4 PASS (5 cycles in ${totalElapsed}ms, friend received ${friendStatesDelta} states, monotonic stateVersion, 0 dup seats)`);
    }

    // =========================================================================
    // SCENARIO 5: 9-Max Simultaneous 3-Human Disconnect + Staggered Rejoin
    // =========================================================================
    console.log('--- Scenario 5: 9 人满桌切后台 (3 humans simultaneous drop + staggered rejoin) ---');
    {
      const h1 = await makeClient('S5-H1');
      const h2 = await makeClient('S5-H2');
      const h3 = await makeClient('S5-H3');

      const j1P = h1.waitFor((m) => m.type === 'roomJoined', 4000);
      h1.send({ type: 'createRoom', format: 'tournament', maxSeats: 9, name: 'Human1' });
      const j1 = await j1P;
      const roomCode = j1.roomCode;

      const j2P = h2.waitFor((m) => m.type === 'roomJoined', 4000);
      h2.send({ type: 'joinRoom', roomCode, name: 'Human2' });
      await j2P;

      const j3P = h3.waitFor((m) => m.type === 'roomJoined', 4000);
      h3.send({ type: 'joinRoom', roomCode, name: 'Human3' });
      await j3P;

      // Fill remaining 6 seats with AIs -> 9-Max full ring
      const nineSeatsP = h1.waitFor((m) => m.type === 'state' && m.players.length === 9, 4000, '9 seats filled');
      for (let i = 0; i < 6; i++) {
        h1.send({ type: 'addAI', difficulty: 'master' });
        await sleep(20);
      }
      await nineSeatsP;

      const startP = Promise.all([
        h1.waitFor((m) => m.type === 'state' && m.started && m.players.length === 9, 5000),
        h2.waitFor((m) => m.type === 'state' && m.started && m.players.length === 9, 5000),
        h3.waitFor((m) => m.type === 'state' && m.started && m.players.length === 9, 5000)
      ]);
      h1.send({ type: 'startGame' });
      await startP;

      const tokens = [h1.playerToken, h2.playerToken, h3.playerToken];
      const seatsBefore = [h1.seatId, h2.seatId, h3.seatId];

      // Simultaneous drop of all 3 humans!
      await Promise.all([h1.disconnectAbrupt(), h2.disconnectAbrupt(), h3.disconnectAbrupt()]);

      // Staggered rejoin while 6 AIs keep table alive
      await sleep(600);
      const rj1 = await h1.rejoin(roomCode, tokens[0]);
      metrics.reconnectLatenciesMs.push(rj1.elapsedMs);

      await sleep(650);
      const rj2 = await h2.rejoin(roomCode, tokens[1]);
      metrics.reconnectLatenciesMs.push(rj2.elapsedMs);
      const latH1 = await h1.pingLatencyMs();
      trackFriendLat(latH1);

      await sleep(650);
      const rj3 = await h3.rejoin(roomCode, tokens[2]);
      metrics.reconnectLatenciesMs.push(rj3.elapsedMs);
      const latH2 = await h2.pingLatencyMs();
      trackFriendLat(latH2);

      assert.strictEqual(rj1.okMsg.playerId, seatsBefore[0], 'S5: H1 seat preserved');
      assert.strictEqual(rj2.okMsg.playerId, seatsBefore[1], 'S5: H2 seat preserved');
      assert.strictEqual(rj3.okMsg.playerId, seatsBefore[2], 'S5: H3 seat preserved');
      assert.strictEqual(rj3.snapMsg.players.length, 9, 'S5: 9-Max roster intact');

      const onlineHumans = rj3.snapMsg.players.filter((p) => !p.isAI && !p.disconnected);
      assert.strictEqual(onlineHumans.length, 3, 'S5: all 3 humans cleanly back online');

      await h1.closeClean();
      await h2.closeClean();
      await h3.closeClean();
      if (rooms.has(roomCode)) { rooms.get(roomCode).clearTimers(true); rooms.delete(roomCode); }
      trackMem();
      console.log(`✅ Scenario 5 PASS (9-Max MTT 3-human drop/rejoin: ${rj1.elapsedMs}ms / ${rj2.elapsedMs}ms / ${rj3.elapsedMs}ms, 0 exceptions)`);
    }

    metrics.endRssMb = getRssMb();
    assert.strictEqual(uncaughtCount, 0, `Expected 0 uncaughtException, got ${uncaughtCount}`);
    assert.strictEqual(unhandledCount, 0, `Expected 0 unhandledRejection, got ${unhandledCount}`);
    assert(metrics.peakRssMb < 420, `Peak RSS too high: ${metrics.peakRssMb} MB`);

    const avgReconnect = (
      metrics.reconnectLatenciesMs.reduce((a, b) => a + b, 0) /
      Math.max(1, metrics.reconnectLatenciesMs.length)
    ).toFixed(1);
    const maxReconnect = Math.max(...metrics.reconnectLatenciesMs);

    console.log('\n======================================================');
    console.log('🎉 ALL 5 MULTIPLAYER BACKGROUND STRESS TESTS PASSED!');
    console.log(`   • Reconnect latency: avg ${avgReconnect} ms | max ${maxReconnect} ms (${metrics.reconnectLatenciesMs.length} rejoins)`);
    console.log(`   • Friend max latency: ${metrics.friendMaxLatencyMs} ms`);
    console.log(`   • 12s Turn Auto-Act:  ${metrics.scenario2AutoActMs} ms`);
    console.log(`   • Uncaught / Unhandled errors: ${uncaughtCount} / ${unhandledCount}`);
    console.log(`   • Memory RSS: start ${metrics.startRssMb} MB → peak ${metrics.peakRssMb} MB → end ${metrics.endRssMb} MB`);
    console.log('======================================================\n');
  } finally {
    for (const c of allClients) {
      try { if (c.ws && c.ws.readyState === WebSocket.OPEN) c.ws.terminate(); } catch (_) {}
    }
    for (const r of rooms.values()) {
      try { r.clearTimers(true); } catch (_) {}
    }
    rooms.clear();
    try { wss.close(); } catch (_) {}
    await new Promise((resolve) => server.close(resolve));
  }
}

runAll().catch((err) => {
  console.error('❌ STRESS TEST FAILED:', err);
  process.exit(1);
});

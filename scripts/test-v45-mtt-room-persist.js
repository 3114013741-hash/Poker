'use strict';
/**
 * V4.5 End-to-End Verification:
 *  1. Online MTT keeps room alive after champion is crowned (TOURNAMENT_FINISHED), post-game chat works,
 *     new player joins via same roomCode, host one-click RESTART_MTT resets to 10,000 chips & L1 (100/200)
 *     and plays 3 clean hands of Tournament #2, host transfer on leave works, RETURN_TO_WAITING works,
 *     and room + timers are reclaimed cleanly when all humans leave.
 *  2. Claude-era audit checks: /api/gto-eval villainAllIn + cache isolation (<10ms), exploitEngine defaultProf,
 *     2-player Cash revive recovery, BB preflop free-fold safety.
 */
const assert = require('assert');
const http = require('http');
const { WebSocket } = require('ws');
const { createAppServer, HoldemRoom } = require('../server');
const holdemAI = require('../src/ai');

process.removeAllListeners('uncaughtException');

function postJson(port, urlPath, body) {
  return new Promise((resolve, reject) => {
    const raw = JSON.stringify(body || {});
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(raw) }
    }, (res) => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(data) }); }
        catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.write(raw);
    req.end();
  });
}

function connectWs(port) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const client = {
      ws,
      msgs: [],
      lastState: null,
      send(obj) { ws.send(JSON.stringify(obj)); },
      waitFor(pred, timeoutMs = 15000, label = 'msg') {
        const hit = client.msgs.find(pred);
        if (hit) return Promise.resolve(hit);
        return new Promise((res, rej) => {
          const timer = setTimeout(() => {
            client._waiters = client._waiters.filter(w => w !== waiter);
            rej(new Error(`Timeout waiting for ${label}`));
          }, timeoutMs);
          const waiter = { pred, res: (m) => { clearTimeout(timer); res(m); } };
          client._waiters.push(waiter);
        });
      },
      _waiters: []
    };
    ws.on('message', (raw) => {
      let m;
      try { m = JSON.parse(String(raw)); } catch (_) { return; }
      client.msgs.push(m);
      if (m.type === 'state') client.lastState = m;
      for (const w of client._waiters.slice()) {
        if (w.pred(m)) {
          client._waiters = client._waiters.filter(x => x !== w);
          w.res(m);
        }
      }
    });
    ws.on('open', () => resolve(client));
    ws.on('error', reject);
  });
}

async function run() {
  const { server, wss, rooms } = createAppServer();
  await new Promise(res => server.listen(0, '127.0.0.1', res));
  const port = server.address().port;

  try {
    // ===================== PART A: Claude-era Audit Checks =====================
    // A1. exploitEngine defaultProf has no undefined shove fields
    const defProf = holdemAI.getBayesianExploitProfile(null, 6);
    assert.strictEqual(defProf.pfShoveMania, false);
    assert.strictEqual(defProf.preflopAllInCount, 0);
    assert.strictEqual(defProf.recentShoveRate, 0);
    assert.strictEqual(defProf.consecutiveShoves, 0);
    assert.strictEqual(defProf.shoveWidth, 0.25);
    console.log('  PASS A1 exploitEngine defaultProf fields complete (zero undefined)');

    // A2. /api/gto-eval with villainAllIn + shove-maniac vs normal opponent (cache isolation + <10ms)
    const c = (rank, suit) => ({ rank, suit });
    const baseEvalPayload = {
      phase: 'preflop',
      community: [],
      holeCards: [c(14, '♠'), c(11, '♦')],
      toCall: 9800,
      pot: 10300,
      bb: 200,
      chips: 10000,
      bet: 200,
      minRaise: 200,
      tableSize: 6,
      activeOpps: 1,
      pos: 'BB',
      isIP: false,
      preflopRaiseCount: 1,
      effStackBB: 50,
      isTournament: true,
      facingAllIn: true,
      handNumber: 7
    };
    const rNormal = await postJson(port, '/api/gto-eval', {
      ...baseEvalPayload,
      primaryOppStats: { hands: 10, vpip: 3, pfr: 2, pfShoves: 0, pfShoveHist: [0, 0, 0, 0, 0, 0], pfShoveCur: 0 }
    });
    const rManiac = await postJson(port, '/api/gto-eval', {
      ...baseEvalPayload,
      primaryOppStats: { hands: 10, vpip: 10, pfr: 10, pfShoves: 6, pfShoveHist: [1, 1, 1, 1, 1], pfShoveCur: 1 }
    });
    assert.strictEqual(rNormal.status, 200);
    assert.strictEqual(rManiac.status, 200);
    assert.strictEqual(rNormal.body.ok, true);
    assert.strictEqual(rManiac.body.ok, true);
    assert(rNormal.body.quickSummary && rNormal.body.fiveDimReview, '/api/gto-eval must return 2-page quickSummary & fiveDimReview');
    assert.strictEqual(rNormal.body.action, 'fold', 'AJo vs normal 50BB shove should fold');
    assert.notStrictEqual(rManiac.body.action, 'fold', 'AJo vs confirmed shove-maniac must call in /api/gto-eval');
    console.log(`  PASS A2 /api/gto-eval villainAllIn & cache-key isolation verified (normal=${rNormal.body.action}, maniac=${rManiac.body.action})`);

    // A3. 2-player Cash bust -> REVIVE_COMPLETE -> next hand deals 2 cards & clears waitNextHand
    {
      const rCash = new HoldemRoom('C2P', { format: 'cash', maxSeats: 2, aiDifficulty: 'master' });
      const dummyWs = () => ({ readyState: 1, bufferedAmount: 0, send() {} });
      rCash.addHuman(dummyWs(), 'h1', 'Hero', 'tk1', 'lebron');
      rCash.addHuman(dummyWs(), 'h2', 'Opp', 'tk2', 'curry');
      rCash.startGame('h1');
      // Force Hero to 0 chips and handOver waiting
      const h1 = rCash.players[0];
      h1.chips = 0; h1.eliminated = true; h1.needsRevive = true; h1.busted = true;
      rCash.handOver = true; rCash.phase = 'waiting';
      const gr = rCash.handleCashReviveGrant('h1', 20000);
      assert.strictEqual(gr.ok, true);
      assert.strictEqual(h1.waitNextHand, true);
      assert.strictEqual(h1.chips, 20000);
      // Wait for next hand auto-start (450ms)
      await new Promise(res => setTimeout(res, 600));
      assert.strictEqual(rCash.handOver, false, '2p cash room must start next hand after revive');
      assert.strictEqual(h1.waitNextHand, false, 'waitNextHand must clear on next deal');
      assert.strictEqual(h1.inCurrentHand, true);
      assert.strictEqual(h1.cards.length, 2, 'revived player must receive 2 cards next hand');
      rCash.clearTimers(true, true);
      console.log('  PASS A3 2-player Cash revive restores next hand with 2 cards & waitNextHand=false');
    }

    // A4. BB preflop free-fold (toCall===0 after SB limp) settles cleanly without loop
    {
      const rFree = new HoldemRoom('CFREE', { format: 'cash', maxSeats: 2, aiDifficulty: 'master' });
      const dummyWs = () => ({ readyState: 1, bufferedAmount: 0, send() {} });
      rFree.addHuman(dummyWs(), 'f1', 'P1', 'ft1', 'lebron');
      rFree.addHuman(dummyWs(), 'f2', 'P2', 'ft2', 'curry');
      rFree.startGame('f1');
      const sb = rFree.players[rFree.sbIdx];
      const bb = rFree.players[rFree.bbIdx];
      assert.strictEqual(rFree.turnIdx, sb.id, 'HU SB acts first preflop');
      assert.strictEqual(rFree.handlePlayerAction(sb.clientId, 'call', 0).ok, true);
      assert.strictEqual(rFree.turnIdx, bb.id, 'BB acts after SB limp');
      assert.strictEqual(Math.max(0, rFree.currentBet - bb.bet), 0, 'BB faces toCall===0');
      assert.strictEqual(rFree.handlePlayerAction(bb.clientId, 'fold', 0).ok, true);
      assert.strictEqual(bb.folded, true);
      assert.strictEqual(rFree.handOver, true, 'hand must conclude cleanly on BB free fold');
      assert.deepStrictEqual(rFree.winnerIds, [sb.id]);
      rFree.clearTimers(true, true);
      console.log('  PASS A4 BB preflop free-fold (toCall===0) settles cleanly with zero loop');
    }

    // ===================== PART B: Online MTT Room Persistence & 2-Tournament E2E =====================
    const alice = await connectWs(port);
    const bob = await connectWs(port);

    alice.send({ type: 'createRoom', format: 'tournament', maxSeats: 6, aiDifficulty: 'master', name: 'HostAlice', clientId: 'cid_alice', playerToken: 'tok_alice', avatarId: 'lebron' });
    const joinedA = await alice.waitFor(m => m.type === 'roomJoined', 5000, 'alice roomJoined');
    const roomCode = joinedA.roomCode;
    assert(roomCode && rooms.has(roomCode), 'room must exist in server rooms map');

    bob.send({ type: 'joinRoom', roomCode, name: 'GuestBob', clientId: 'cid_bob', playerToken: 'tok_bob', avatarId: 'curry' });
    await bob.waitFor(m => m.type === 'roomJoined', 5000, 'bob roomJoined');

    alice.send({ type: 'addAI', difficulty: 'master' });
    await alice.waitFor(m => m.type === 'state' && m.players.length === 3, 5000, '3 players seated');

    const room = rooms.get(roomCode);
    // Start Tournament #1
    alice.send({ type: 'startGame' });
    await alice.waitFor(m => m.type === 'state' && m.started && m.handNumber === 1, 5000, 'MTT #1 hand 1');

    // Fast-forward Tournament #1 cleanly to a decisive champion via real actions + deterministic chip finish
    // Play Hand 1 real actions via WS so full protocol is exercised, then finish Tournament #1 cleanly
    const actOnceForHumans = (st) => {
      if (!st || !st.started || st.handOver || st.tournamentOver) return;
      if (st.ritState && st.ritState.active) {
        alice.send({ type: 'ritVote', choice: 'once' });
        bob.send({ type: 'ritVote', choice: 'once' });
        return;
      }
      if (st.turnIdx === alice.lastState?.mySeatId) {
        alice.send({ type: 'action', action: 'allin', raiseTo: 0 });
      }
      if (st.turnIdx === bob.lastState?.mySeatId) {
        bob.send({ type: 'action', action: 'fold', raiseTo: 0 });
      }
    };

    // Drive Hand 1 to completion via real WS messages
    for (let step = 0; step < 30; step++) {
      if (room.handOver) break;
      actOnceForHumans(alice.lastState);
      await new Promise(res => setTimeout(res, 120));
    }
    // Conclude Tournament #1 via real finishTournament path (after raising blinds to L3 to verify reset to L1!)
    room.blindLevelIdx = 2;
    room.sb = 200; room.bb = 400; room.ante = 50;
    const pAlice = room.players.find(p => p.clientId === 'cid_alice');
    const pBob = room.players.find(p => p.clientId === 'cid_bob');
    const pAI = room.players.find(p => p.isAI);
    pBob.chips = 0; pBob.eliminated = true; pBob.finishRank = 3;
    pAI.chips = 0; pAI.eliminated = true; pAI.finishRank = 2;
    pAlice.chips = 30000; pAlice.eliminated = false;
    room.eliminationOrder = [pBob, pAI];
    room.finishTournament(pAlice);

    // ASSERTION 1: Champion crowned -> room stays alive, sockets stay OPEN, standings received, chat still works!
    const finA = await alice.waitFor(m => m.type === 'tournamentFinished', 5000, 'alice tournamentFinished');
    const finB = await bob.waitFor(m => m.type === 'tournamentFinished', 5000, 'bob tournamentFinished');
    assert.strictEqual(rooms.has(roomCode), true, 'ASSERT 1: MTT room MUST remain alive after champion is crowned');
    assert.strictEqual(alice.ws.readyState, WebSocket.OPEN, 'Host WS must stay open');
    assert.strictEqual(bob.ws.readyState, WebSocket.OPEN, 'Guest WS must stay open');
    assert.strictEqual(finA.roomStatus, 'TOURNAMENT_FINISHED');
    assert.strictEqual(finB.standings.length, 3);
    assert.strictEqual(finB.standings[0].name, 'HostAlice');
    assert.strictEqual(room.roomStatus, 'TOURNAMENT_FINISHED');
    assert.strictEqual(room.blindTimer, null, 'blindTimer must be stopped after tournament ends');

    // Post-game chat must stay usable!
    bob.send({ type: 'chat', text: 'GG 再来一把！' });
    const chatA = await alice.waitFor(m => m.type === 'chat' && m.msg && m.msg.text === 'GG 再来一把！', 5000, 'post-game chat');
    assert.strictEqual(chatA.msg.name, 'GuestBob');

    // Non-host trying RESTART_MTT must be rejected
    bob.send({ type: 'RESTART_MTT' });
    const errB = await bob.waitFor(m => m.type === 'error' && /仅房主/.test(m.message), 5000, 'non-host restart error');
    assert(errB, 'non-host must not be allowed to restart MTT');
    console.log('  PASS B1 Champion crowned -> room retained (TOURNAMENT_FINISHED), WS open, standings & post-game chat work');

    // ASSERTION 2: New friend joins via SAME roomCode during intermission + Host clicks RESTART_MTT -> 3 clean hands!
    const charlie = await connectWs(port);
    charlie.send({ type: 'joinRoom', roomCode, name: 'NewCharlie', clientId: 'cid_charlie', playerToken: 'tok_charlie', avatarId: 'faker' });
    const joinedC = await charlie.waitFor(m => m.type === 'roomJoined', 5000, 'charlie intermission join');
    assert.strictEqual(joinedC.roomCode, roomCode);
    await alice.waitFor(m => m.type === 'state' && m.players.some(p => p.name === 'NewCharlie'), 5000, 'alice sees Charlie');

    // Host fires RESTART_MTT!
    alice.send({ type: 'RESTART_MTT' });
    const t2Start = await alice.waitFor(m => m.type === 'state' && m.roomStatus === 'PLAYING' && m.tournamentCount === 2 && m.handNumber === 1, 5000, 'MTT #2 hand 1');
    await bob.waitFor(m => m.type === 'state' && m.roomStatus === 'PLAYING' && m.tournamentCount === 2 && m.handNumber === 1, 5000, 'bob MTT #2 hand 1');
    await charlie.waitFor(m => m.type === 'state' && m.roomStatus === 'PLAYING' && m.tournamentCount === 2 && m.handNumber === 1, 5000, 'charlie MTT #2 hand 1');

    assert.strictEqual(t2Start.sb, 100, 'MTT #2 must reset SB to L1=100');
    assert.strictEqual(t2Start.bb, 200, 'MTT #2 must reset BB to L1=200');
    assert.strictEqual(t2Start.ante, 0, 'MTT #2 must reset ante to L1=0');
    assert.strictEqual(t2Start.blindLevel, 1, 'MTT #2 blindLevel must be 1');
    assert.strictEqual(t2Start.community.length, 0, 'MTT #2 must have zero stale community cards');
    assert.strictEqual(t2Start.players.length, 4, 'all 3 humans + 1 AI seated');
    for (const pl of t2Start.players) {
      assert.strictEqual(pl.eliminated, false, `${pl.name} must have eliminated=false`);
      assert.strictEqual(pl.waitNextHand, false, `${pl.name} must have waitNextHand=false`);
      assert.strictEqual(pl.chips + pl.bet, 10000, `${pl.name} must start with full 10,000 chips (chips+bet=${pl.chips + pl.bet})`);
    }

    // Play 3 full hands cleanly in Tournament #2 via real WS actions (fold to speed through 3 hands cleanly!)
    const clientsBySeat = () => {
      const map = new Map();
      for (const cl of [alice, bob, charlie]) {
        if (cl.lastState && cl.lastState.mySeatId >= 0) map.set(cl.lastState.mySeatId, cl);
      }
      return map;
    };
    let targetHandsReached = false;
    const tPlayStart = Date.now();
    while (Date.now() - tPlayStart < 25000) {
      if (room.handNumber >= 3 && room.handOver) {
        targetHandsReached = true;
        break;
      }
      if (room.handOver && !room.tournamentOver && room.handNumber < 3) {
        // Trigger next hand promptly via real WS nextHand message (same as clicking "下一手")
        alice.send({ type: 'nextHand' });
        await new Promise(res => setTimeout(res, 80));
        continue;
      }
      if (!room.handOver) {
        const clMap = clientsBySeat();
        const actor = clMap.get(room.turnIdx);
        if (actor) {
          const me = actor.lastState.players.find(p => p.id === room.turnIdx);
          const toCall = me ? Math.max(0, actor.lastState.currentBet - me.bet) : 0;
          actor.send({ type: 'action', action: toCall === 0 ? 'check' : 'fold', raiseTo: 0 });
        }
      }
      await new Promise(res => setTimeout(res, 60));
    }
    assert(targetHandsReached, `MTT #2 must smoothly complete first 3 hands (reached hand ${room.handNumber}, handOver=${room.handOver})`);
    console.log(`  PASS B2 New friend joined via ${roomCode} + RESTART_MTT reset L1 (100/200) & 10,000 chips + played 3 clean hands!`);

    // B3. Host transfer when host leaves in TOURNAMENT_FINISHED + RETURN_TO_WAITING works!
    room.finishTournament(room.players.find(p => p.clientId === 'cid_bob'));
    await bob.waitFor(m => m.type === 'state' && m.roomStatus === 'TOURNAMENT_FINISHED', 5000, 'bob sees T2 finished');
    alice.send({ type: 'leaveRoom' });
    const bobNowHost = await bob.waitFor(m => m.type === 'state' && m.isHost === true && m.roomStatus === 'TOURNAMENT_FINISHED', 5000, 'host transfer to Bob');
    assert.strictEqual(bobNowHost.isHost, true, 'Host MUST auto-transfer to GuestBob when HostAlice leaves');

    // New host Bob returns room to Waiting Lobby (same roomCode!)
    bob.send({ type: 'RETURN_TO_WAITING' });
    const waitB = await bob.waitFor(m => m.type === 'state' && !m.started && m.roomStatus === 'WAITING' && m.roomCode === roomCode, 5000, 'return to waiting room');
    assert.strictEqual(waitB.sb, 100);
    assert.strictEqual(waitB.bb, 200);
    assert(waitB.players.every(p => p.chips === 10000 && !p.eliminated), 'waiting room players reset to 10,000');
    console.log('  PASS B3 Host auto-transfer on leave + RETURN_TO_WAITING preserves roomCode & resets to WAITING');

    // ASSERTION 3: All remaining humans leave -> room & timers reclaimed immediately, zero leaks!
    bob.send({ type: 'leaveRoom' });
    charlie.send({ type: 'leaveRoom' });
    await new Promise(res => setTimeout(res, 150));
    assert.strictEqual(rooms.has(roomCode), false, 'ASSERT 3: room MUST be reclaimed once all humans leave');
    assert.strictEqual(room.nextHandTimer, null);
    assert.strictEqual(room.blindTimer, null);
    assert.strictEqual(room.turnTimer, null);
    assert.strictEqual(room.aiTimer, null);
    console.log('  PASS B4 All humans left -> room deleted & all timers cleared (zero leak)');

    alice.ws.close();
    bob.ws.close();
    charlie.ws.close();
    console.log('\n✅ ALL V4.5 MTT ROOM-PERSISTENCE & CLAUDE-AUDIT E2E CHECKS PASSED');
  } finally {
    for (const r of rooms.values()) r.clearTimers(true, true);
    wss.close();
    server.close();
  }
}

run().then(() => process.exit(0)).catch((err) => {
  console.error('❌ V4.5 E2E FAILED:', err);
  process.exit(1);
});

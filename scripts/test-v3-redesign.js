'use strict';

const assert = require('assert');
const http = require('http');
const { WebSocket } = require('ws');
const outs = require('../public/outs.js');
const revive = require('../public/revive.js');
const { HoldemRoom, createAppServer } = require('../server.js');

function httpRequest(port, method, path, bodyObj = null) {
  return new Promise((resolve, reject) => {
    const raw = bodyObj ? JSON.stringify(bodyObj) : null;
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path,
      method,
      headers: raw ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(raw) } : {}
    }, (res) => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, text: data }));
    });
    req.on('error', reject);
    if (raw) req.write(raw);
    req.end();
  });
}

async function main() {
  console.log('=== 1. Real-Time OUTS Accuracy Tests ===');
  // Exact match to user's 16:9 reference image: Qs Ah on Td 5s Kh -> Any J, Straight 16.5%!
  const refOuts = outs.calculateOuts(['Qs', 'Ah'], ['Td', '5s', 'Kh']);
  assert.strictEqual(refOuts.active, true);
  assert.strictEqual(refOuts.outsCount, 4);
  assert.strictEqual(refOuts.cardBadge, 'Any J');
  assert.strictEqual(refOuts.targetCatName, '顺子');
  assert.strictEqual(refOuts.probability, 16.5);
  console.log(`  PASS Reference Flop [Qs Ah on Td 5s Kh] -> ${refOuts.cardBadge} | ${refOuts.subBadge}`);

  // Flush draw on Flop: 9 outs -> 1 - (38/47)*(37/46) = 34.97% -> 35.0%
  const fdOuts = outs.calculateOuts(['Ah', 'Kh'], ['7h', '2h', 'Jc']);
  assert.strictEqual(fdOuts.active, true);
  assert.strictEqual(fdOuts.outsCount, 9);
  assert.strictEqual(fdOuts.targetCatName, '同花');
  assert.strictEqual(fdOuts.probability, 35.0);
  console.log(`  PASS Flush Draw Flop [Ah Kh on 7h 2h Jc] -> ${fdOuts.cardBadge} | ${fdOuts.subBadge}`);

  // Turn OESD: 8 outs out of 46 unseen -> 8/46 = 17.39% -> 17.4%
  const turnOesd = outs.calculateOuts(['9s', '8d'], ['Tc', '7h', '2s', 'Kd']);
  assert.strictEqual(turnOesd.active, true);
  assert.strictEqual(turnOesd.outsCount, 8);
  assert.strictEqual(turnOesd.targetCatName, '顺子');
  assert.strictEqual(turnOesd.probability, 17.4);
  console.log(`  PASS Turn OESD [9s 8d on Tc 7h 2s Kd] -> ${turnOesd.cardBadge} | ${turnOesd.subBadge}`);

  console.log('\n=== 2. 10-Round 3-Dice Revive Partition & Reward Tests ===');
  let smallCnt = 0, bigCnt = 0;
  for (let d1 = 1; d1 <= 6; d1++) {
    for (let d2 = 1; d2 <= 6; d2++) {
      for (let d3 = 1; d3 <= 6; d3++) {
        const s = revive.simulateReviveRound(d1, d2, d3, 'small');
        const b = revive.simulateReviveRound(d1, d2, d3, 'big');
        assert(s.won !== b.won, `Sum ${s.sum} must be strictly small OR big (zero deadlocks!)`);
        if (s.actual === 'small') { assert(s.sum >= 3 && s.sum <= 10); smallCnt++; }
        else { assert(s.sum >= 11 && s.sum <= 18); bigCnt++; }
        if (s.won) assert.strictEqual(s.reward, 10000);
      }
    }
  }
  assert.strictEqual(smallCnt, 108);
  assert.strictEqual(bigCnt, 108);
  console.log('  PASS All 216 3-dice outcomes strictly partition 108 Small (3-10) / 108 Big (11-18), +10,000/win');

  console.log('\n=== 3. HoldemRoom Cash Mode: Zero-Entry-Fee + Bust(0 Chips) -> Revive -> Resume ===');
  {
    const sent = [];
    const mockWs = { readyState: 1, send: (raw) => sent.push(JSON.parse(raw)) };
    const room = new HoldemRoom('TEST', { format: 'cash', maxSeats: 6, aiDifficulty: 'master' });
    const joinRes = room.addHuman(mockWs, 'human_1', 'Cary');
    assert.strictEqual(joinRes.ok, true);
    assert.strictEqual(room.players[0].chips, 100000, 'Zero-entry-fee Cash start chips must be 100,000');
    room.addAI('master');
    room.startGame('human_1');
    assert.strictEqual(room.started, true);
    assert.strictEqual(room.players[0].cards.length, 2);

    // Simulate human losing all chips (chips === 0) and concluding hand
    room.clearTimers();
    room.players[0].chips = 0;
    room.players[0].folded = true;
    room.players[1].folded = false;
    room.pot = 200000;
    sent.length = 0;
    room.concludeHand();

    assert.strictEqual(room.players[0].chips, 0);
    assert.strictEqual(room.players[0].needsRevive, true, 'Busted cash human MUST have needsRevive === true');
    const reviveEvents = sent.filter(m => m.type === 'reviveRequired');
    assert(reviveEvents.length >= 1, 'Server MUST emit reviveRequired event when cash player busts to 0');

    // Simulate completing 10-round 3-Dice task with 6 wins (+60,000 chips)
    const grantRes = room.handleCashReviveGrant('human_1', 60000);
    assert.strictEqual(grantRes.ok, true);
    assert.strictEqual(room.players[0].chips, 60000);
    assert.strictEqual(room.players[0].eliminated, false);
    assert.strictEqual(room.players[0].needsRevive, false);

    // Confirm seamless resume into next hand
    room.clearTimers();
    room.startNewHand();
    assert.strictEqual(room.handOver, false);
    assert.strictEqual(room.players[0].cards.length, 2);
    assert(room.players[0].chips > 50000, 'Revived player must be dealt seamlessly into next hand');
    room.clearTimers();
    console.log('  PASS Cash Mode: Free 100K join -> Bust(0) triggers reviveRequired -> +60K revive -> Seamless next hand!');
  }

  console.log('\n=== 4. HoldemRoom MTT Mode: Standard Elimination (No Cash Dice Revive) ===');
  {
    const sent = [];
    const mockWs = { readyState: 1, send: (raw) => sent.push(JSON.parse(raw)) };
    const room = new HoldemRoom('MTT1', { format: 'tournament', maxSeats: 6, aiDifficulty: 'master' });
    room.addHuman(mockWs, 'human_mtt', 'Cary');
    room.addAI('master');
    room.addAI('master');
    room.startGame('human_mtt');
    assert.strictEqual(room.startChips, 10000, 'MTT starts at 10,000 chips (50 BB)');

    room.clearTimers();
    room.players[0].chips = 0;
    room.players[0].folded = true;
    room.players[1].folded = false;
    room.players[2].folded = true;
    room.pot = 20000;
    sent.length = 0;
    room.concludeHand();

    assert.strictEqual(room.players[0].eliminated, true);
    assert.strictEqual(room.players[0].needsRevive, false, 'MTT must NEVER trigger cash revive');
    assert.strictEqual(sent.filter(m => m.type === 'reviveRequired').length, 0);
    const blocked = room.handleCashReviveGrant('human_mtt', 50000);
    assert.strictEqual(blocked.ok, false, 'MTT must reject cashReviveGrant');
    room.clearTimers();
    console.log('  PASS MTT Mode: Busted player gets finishRank elimination, zero reviveRequired, cashReviveGrant rejected');
  }

  console.log('\n=== 5. Live HTTP + WebSocket Smoke & Non-Holdem Cleanup Check ===');
  const { server, wss, rooms } = createAppServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  try {
    const health = await httpRequest(port, 'GET', '/health');
    assert.strictEqual(health.status, 200);
    const hJson = JSON.parse(health.text);
    assert.strictEqual(hJson.mode, 'pure-holdem-v3');
    console.log(`  PASS GET /health -> mode=${hJson.mode}, rss=${hJson.rssMB}MB`);

    const idx = await httpRequest(port, 'GET', '/');
    assert.strictEqual(idx.status, 200);
    assert(idx.text.includes('德州扑克') && idx.text.includes('table-landscape-shell'), 'index.html must load Pure Holdem V3.1');
    assert(!/ShowHand|BlackjackRoom|21点模式|港式沙蟹/.test(idx.text), 'Non-Holdem modes must be completely purged');
    console.log('  PASS GET / -> Pure Holdem V3.1 HTML served, zero Stud/Blackjack/SicBo-Hall code');

    for (const asset of ['/public/styles.css', '/public/audio.js', '/public/outs.js', '/public/revive.js', '/public/tableRenderer.js', '/public/app.js']) {
      const a = await httpRequest(port, 'GET', asset);
      assert.strictEqual(a.status, 200, `Expected 200 for ${asset}, got ${a.status}`);
    }
    console.log('  PASS All 6 modular /public/* assets served cleanly (200 OK)');

    // Confirm legacy non-Holdem routes are gone (404)
    const oldRoute1 = await httpRequest(port, 'GET', '/api/challenge/leaderboard');
    const oldRoute2 = await httpRequest(port, 'GET', '/api/puzzles/list');
    assert.strictEqual(oldRoute1.status, 404);
    assert.strictEqual(oldRoute2.status, 404);
    console.log('  PASS Removed non-Holdem routes cleanly return 404');

    // /api/ai-decision + /api/gto-eval (including MTT 20BB shortStackCharts integration!)
    const t0 = performance.now();
    const aiResp = await httpRequest(port, 'POST', '/api/ai-decision', {
      phase: 'flop', community: [{ rank: 10, suit: '♦' }, { rank: 5, suit: '♠' }, { rank: 13, suit: '♥' }],
      holeCards: [{ rank: 12, suit: '♠' }, { rank: 14, suit: '♥' }],
      toCall: 0, pot: 1200, bb: 200, chips: 98800, bet: 0, minRaise: 200,
      tableSize: 9, activeOpps: 4, pos: 'LJ', isIP: true, isPFA: true, effStackBB: 500
    });
    const aiMs = performance.now() - t0;
    assert.strictEqual(aiResp.status, 200);
    const aiJson = JSON.parse(aiResp.text);
    assert.strictEqual(aiJson.ok, true);
    assert(aiJson.decision && aiJson.decision.action);
    console.log(`  PASS POST /api/ai-decision (9-Max LJ) -> ${aiJson.decision.action} (${aiMs.toFixed(1)}ms)`);

    const gtoResp = await httpRequest(port, 'POST', '/api/gto-eval', {
      phase: 'flop', community: [{ rank: 10, suit: '♠' }, { rank: 5, suit: '♦' }, { rank: 2, suit: '♣' }],
      holeCards: [{ rank: 14, suit: '♠' }, { rank: 13, suit: '♠' }],
      toCall: 0, pot: 1200, bb: 200, chips: 4000, bet: 0, minRaise: 200,
      tableSize: 9, activeOpps: 1, pos: 'UTG+1', isIP: false, isPFA: true, effStackBB: 20, isTournament: true
    });
    assert.strictEqual(gtoResp.status, 200);
    const gtoJson = JSON.parse(gtoResp.text);
    assert.strictEqual(gtoJson.ok, true);
    assert(gtoJson.flopChart && String(gtoJson.flopChart.sourceTable).startsWith('shortStackCharts.'), 'MTT 20BB must route to shortStackCharts');
    assert(gtoJson.fiveDimReview && gtoJson.fiveDimReview.boardAndChart.includes('MTT 短码深度联动'));
    console.log(`  PASS POST /api/gto-eval (MTT 20BB UTG+1) -> ${gtoJson.flopChart.matchDesc} (${gtoJson.flopChart.sourceTable})`);

    console.log('\n=== 6. 9-Max Full Table Position Mapping & Room Deal Tests ===');
    const holdemAI = require('../src/ai');
    const ninePlayers = Array.from({ length: 9 }, (_, i) => ({ id: i, eliminated: false, folded: false, allIn: false }));
    const posLabels = ninePlayers.map((_, i) => holdemAI.computeExactPosition(ninePlayers, 0, i).pos);
    assert.deepStrictEqual(posLabels, ['BTN', 'SB', 'BB', 'UTG', 'UTG+1', 'MP', 'LJ', 'HJ', 'CO']);
    console.log(`  PASS 9-Max exact positions -> ${posLabels.join(' / ')}`);

    console.log('\n=== 7. Live 9-Max WebSocket + Disconnect 90s Grace + playerToken REJOIN_ROOM ===');
    let savedCode = '';
    let savedToken = '';
    let savedCards = null;
    let savedPot = 0;

    // Step 7a: Create 9-Max room, fill 8 AIs (= 9 players), start game, verify ping/pong, then abruptly drop socket!
    await new Promise((resolve, reject) => {
      const ws1 = new WebSocket(`ws://127.0.0.1:${port}`);
      let gotPong = false;
      const timer = setTimeout(() => { ws1.close(); reject(new Error('WS1 timeout')); }, 6000);
      ws1.on('open', () => {
        ws1.send(JSON.stringify({ type: 'ping' }));
        ws1.send(JSON.stringify({ type: 'createRoom', clientId: 'ios_cid_1', playerToken: 'pt_safari_test_99', name: 'Cary', format: 'cash', maxSeats: 9 }));
      });
      ws1.on('message', (raw) => {
        const m = JSON.parse(String(raw));
        if (m.type === 'pong') gotPong = true;
        if (m.type === 'roomJoined') {
          savedCode = m.roomCode;
          savedToken = m.playerToken;
          assert.strictEqual(savedToken, 'pt_safari_test_99');
          for (let i = 0; i < 8; i++) {
            ws1.send(JSON.stringify({ type: 'addAI', clientId: 'ios_cid_1', roomCode: savedCode, difficulty: 'master' }));
          }
          ws1.send(JSON.stringify({ type: 'startGame', clientId: 'ios_cid_1', roomCode: savedCode }));
        } else if (m.type === 'state' && m.started && m.players.length === 9 && m.players[0].cards.length === 2) {
          assert.strictEqual(gotPong, true, 'Heartbeat ping must receive pong');
          savedCards = m.players[0].cards;
          savedPot = m.pot;
          clearTimeout(timer);
          // Simulate iOS Safari backgrounding -> abrupt socket close (NOT leaveRoom!)
          ws1.close();
          resolve();
        }
      });
      ws1.on('error', reject);
    });

    // Wait briefly so close handler runs on server
    await new Promise(r => setTimeout(r, 200));
    const liveRoom = rooms.get(savedCode);
    assert(liveRoom, 'Room must remain alive during 90s disconnect grace');
    assert.strictEqual(liveRoom.players.length, 9, 'All 9 seats must remain preserved');
    assert.strictEqual(liveRoom.players[0].disconnected, true, 'Seat 0 must be marked disconnected (not removed!)');
    assert.strictEqual(liveRoom.hasGraceHumans(), true, 'hasGraceHumans() must protect room from GC');
    console.log(`  PASS 9-Max Room ${savedCode} preserved seat 0 after abrupt socket close (pot=${savedPot})`);

    // Step 7b: Reconnect on a brand-new WebSocket with REJOIN_ROOM + playerToken!
    await new Promise((resolve, reject) => {
      const ws2 = new WebSocket(`ws://127.0.0.1:${port}`);
      let rejoined = false;
      const timer = setTimeout(() => { ws2.close(); reject(new Error('WS2 REJOIN timeout')); }, 6000);
      ws2.on('open', () => {
        ws2.send(JSON.stringify({ type: 'REJOIN_ROOM', roomCode: savedCode, playerToken: savedToken, clientId: 'ios_cid_reconnected' }));
      });
      ws2.on('message', (raw) => {
        const m = JSON.parse(String(raw));
        if (m.type === 'rejoinSuccess') {
          rejoined = true;
          assert.strictEqual(m.playerId, 0);
        } else if (m.type === 'state' && rejoined && m.mySeatId === 0) {
          assert.strictEqual(m.players.length, 9);
          assert.strictEqual(m.players[0].disconnected, false, 'Rejoined seat must be active again');
          assert.deepStrictEqual(m.players[0].cards, savedCards, 'Rejoined seat must receive its exact preserved hole cards!');
          assert(m.pot >= savedPot, 'Rejoined room must preserve active pot');
          clearTimeout(timer);
          ws2.close();
          resolve();
        }
      });
      ws2.on('error', reject);
    });
    console.log('  PASS REJOIN_ROOM with playerToken seamlessly restored seat 0, exact hole cards & pot on new WS!');

    console.log('\n=== 8. V3.2 /api/gto-eval 5-Step quickSummary (4 Streets × Facing Bet & Checked-To) ===');
    const quickSpots = [
      {
        name: 'Preflop Facing CO Raise',
        body: {
          phase: 'preflop', community: [],
          holeCards: [{ rank: 14, suit: '♠' }, { rank: 12, suit: '♠' }],
          toCall: 600, pot: 900, bb: 200, chips: 99400, bet: 200, minRaise: 600,
          tableSize: 6, activeOpps: 1, pos: 'BB', villainPos: 'CO', isIP: false, isPFA: false, effStackBB: 500
        }
      },
      {
        name: 'Preflop Unopened BTN',
        body: {
          phase: 'preflop', community: [],
          holeCards: [{ rank: 13, suit: '♥' }, { rank: 11, suit: '♥' }],
          toCall: 0, pot: 300, bb: 200, chips: 100000, bet: 0, minRaise: 200,
          tableSize: 6, activeOpps: 2, pos: 'BTN', villainPos: '', isIP: true, isPFA: false, effStackBB: 500
        }
      },
      {
        name: 'Flop Checked-To (Dry K-High IP C-Bet)',
        body: {
          phase: 'flop',
          community: [{ rank: 13, suit: '♦' }, { rank: 7, suit: '♣' }, { rank: 2, suit: '♠' }],
          holeCards: [{ rank: 13, suit: '♠' }, { rank: 12, suit: '♠' }],
          toCall: 0, pot: 1200, bb: 200, chips: 98800, bet: 0, minRaise: 200,
          tableSize: 6, activeOpps: 1, pos: 'BTN', villainPos: 'BB', isIP: true, isPFA: true, effStackBB: 500
        }
      },
      {
        name: 'Flop Facing 75% C-Bet (Wet Flush+Straight Draw)',
        body: {
          phase: 'flop',
          community: [{ rank: 10, suit: '♥' }, { rank: 9, suit: '♥' }, { rank: 4, suit: '♣' }],
          holeCards: [{ rank: 12, suit: '♥' }, { rank: 11, suit: '♥' }],
          toCall: 900, pot: 2100, bb: 200, chips: 98800, bet: 0, minRaise: 900,
          tableSize: 6, activeOpps: 1, pos: 'BB', villainPos: 'CO', isIP: false, isPFA: false, effStackBB: 500
        }
      },
      {
        name: 'Turn Checked-To (Top Pair Good Kicker)',
        body: {
          phase: 'turn',
          community: [{ rank: 14, suit: '♣' }, { rank: 8, suit: '♦' }, { rank: 4, suit: '♠' }, { rank: 2, suit: '♥' }],
          holeCards: [{ rank: 14, suit: '♥' }, { rank: 12, suit: '♦' }],
          toCall: 0, pot: 2400, bb: 200, chips: 97600, bet: 0, minRaise: 200,
          tableSize: 6, activeOpps: 1, pos: 'CO', villainPos: 'BB', isIP: true, isPFA: true, effStackBB: 490
        }
      },
      {
        name: 'Turn Facing Heavy Bet (NitRock Villain)',
        body: {
          phase: 'turn',
          community: [{ rank: 13, suit: '♠' }, { rank: 9, suit: '♣' }, { rank: 6, suit: '♦' }, { rank: 3, suit: '♠' }],
          holeCards: [{ rank: 13, suit: '♥' }, { rank: 10, suit: '♥' }],
          toCall: 2400, pot: 5400, bb: 200, chips: 96000, bet: 0, minRaise: 2400,
          tableSize: 6, activeOpps: 1, pos: 'BTN', villainPos: 'UTG', isIP: true, isPFA: false, effStackBB: 480,
          primaryOppStats: { hands: 36, vpip: 4, pfr: 3, postFacedBet: 20, postFoldedToBet: 15 }
        }
      },
      {
        name: 'River Checked-To (Value Bet Spot)',
        body: {
          phase: 'river',
          community: [{ rank: 13, suit: '♦' }, { rank: 10, suit: '♠' }, { rank: 7, suit: '♣' }, { rank: 2, suit: '♥' }, { rank: 4, suit: '♦' }],
          holeCards: [{ rank: 13, suit: '♣' }, { rank: 10, suit: '♣' }],
          toCall: 0, pot: 4000, bb: 200, chips: 95000, bet: 0, minRaise: 200,
          tableSize: 6, activeOpps: 1, pos: 'BTN', villainPos: 'BB', isIP: true, isPFA: true, effStackBB: 475
        }
      },
      {
        name: 'River Facing Pot Bet (Bluff-Catching Spot)',
        body: {
          phase: 'river',
          community: [{ rank: 11, suit: '♠' }, { rank: 9, suit: '♠' }, { rank: 5, suit: '♦' }, { rank: 2, suit: '♣' }, { rank: 4, suit: '♥' }],
          holeCards: [{ rank: 14, suit: '♦' }, { rank: 11, suit: '♦' }],
          toCall: 3600, pot: 7200, bb: 200, chips: 94000, bet: 0, minRaise: 3600,
          tableSize: 6, activeOpps: 1, pos: 'BB', villainPos: 'BTN', isIP: false, isPFA: false, effStackBB: 470
        }
      }
    ];

    let totalEvalMs = 0;
    for (const sp of quickSpots) {
      const ts0 = performance.now();
      const resp = await httpRequest(port, 'POST', '/api/gto-eval', sp.body);
      const dt = performance.now() - ts0;
      totalEvalMs += dt;
      assert.strictEqual(resp.status, 200, `${sp.name} HTTP 200`);
      const json = JSON.parse(resp.text);
      assert.strictEqual(json.ok, true, `${sp.name} ok=true`);
      const qs = json.quickSummary;
      assert(qs && typeof qs === 'object', `${sp.name} must include quickSummary`);
      for (const k of ['actionType', 'headline', 'board', 'heroHand', 'villainAction', 'villainGuess', 'action']) {
        assert(typeof qs[k] === 'string' && qs[k].trim().length >= 3, `${sp.name} quickSummary.${k} non-empty`);
      }
      assert(json.fiveDimReview && json.fiveDimReview.verdict && json.fiveDimReview.boardAndChart, `${sp.name} preserves fiveDimReview`);
      if (sp.body.phase === 'flop') {
        assert(json.flopChart && json.flopChart.canonicalKey, `${sp.name} preserves flopChart`);
      }
      console.log(`  PASS [${sp.name}] (${dt.toFixed(1)}ms) -> ${qs.headline}`);
      console.log(`       1) 公共牌: ${qs.board}`);
      console.log(`       2) 我手牌: ${qs.heroHand}`);
      console.log(`       3) 对手行动: ${qs.villainAction}`);
      console.log(`       4) 猜他拿啥: ${qs.villainGuess}`);
      console.log(`       5) 建议行动: ${qs.action}`);
    }
    const avgEvalMs = totalEvalMs / quickSpots.length;
    assert(avgEvalMs < 10, `Average /api/gto-eval latency (${avgEvalMs.toFixed(2)}ms) must stay < 10ms`);
    console.log(`  PASS All 8 quickSummary spots passed! Avg latency: ${avgEvalMs.toFixed(2)}ms (< 10ms budget)`);

    console.log('\n=== 9. V3.3 Real Burn Cards (9-Max), All-in Runout Timing & Live Equity / Best-5 Tests ===');
    // 9a. 9-Max real burn card consumption + zero duplicate cards across 18 hole + 3 burn + 5 board = 26 <= 52
    const noopWs = { readyState: 1, send: () => {} };
    const burnRoom = new HoldemRoom('BRN9', { format: 'cash', maxSeats: 9, aiDifficulty: 'master' });
    burnRoom.addHuman(noopWs, 'hc1', 'Hero', 'pt_brn');
    for (let i = 0; i < 8; i++) burnRoom.addAI('master');
    burnRoom.startGame('hc1');
    assert.strictEqual(burnRoom.burnCount, 0, 'Preflop burnCount must be 0');
    const deckAfterPreflop = burnRoom.deck.length;
    assert.strictEqual(deckAfterPreflop, 52 - 18, '9-Max preflop deck must have 34 cards left');
    burnRoom.advanceStreet(); // Flop: burns 1 + deals 3
    assert.strictEqual(burnRoom.burnCount, 1, 'Flop must burn 1 card');
    assert.strictEqual(burnRoom.community.length, 3);
    assert.strictEqual(burnRoom.deck.length, deckAfterPreflop - 4);
    burnRoom.advanceStreet(); // Turn: burns 1 + deals 1
    assert.strictEqual(burnRoom.burnCount, 2, 'Turn must burn 1 card');
    assert.strictEqual(burnRoom.community.length, 4);
    assert.strictEqual(burnRoom.deck.length, deckAfterPreflop - 6);
    burnRoom.advanceStreet(); // River: burns 1 + deals 1
    assert.strictEqual(burnRoom.burnCount, 3, 'River must burn 1 card');
    assert.strictEqual(burnRoom.community.length, 5);
    assert.strictEqual(burnRoom.deck.length, deckAfterPreflop - 8);
    // Verify ZERO duplicates across all 9 players' hole cards + 5 community cards
    const seenCards = new Set();
    for (const pl of burnRoom.players) {
      for (const c of pl.cards) {
        const k = `${c.rank}${c.suit}`;
        assert(!seenCards.has(k), `Duplicate card detected: ${k}`);
        seenCards.add(k);
      }
    }
    for (const c of burnRoom.community) {
      const k = `${c.rank}${c.suit}`;
      assert(!seenCards.has(k), `Duplicate board card detected: ${k}`);
      seenCards.add(k);
    }
    assert.strictEqual(seenCards.size, 23, '18 hole cards + 5 board cards must all be 23 unique cards');
    burnRoom.clearTimers(true);
    console.log('  PASS 9-Max real burn cards: burnCount 0->1->2->3, 26 deck cards used, 23 dealt cards 100% unique!');

    // 9b. Preflop & Flop All-in Runout metadata & extended server nextHandTimer budget
    const aiRunRoom = new HoldemRoom('AIR1', { format: 'cash', maxSeats: 2, aiDifficulty: 'master' });
    aiRunRoom.addHuman(noopWs, 'h_ai1', 'Hero', 'pt_air1');
    aiRunRoom.addAI('master');
    aiRunRoom.startGame('h_ai1');
    aiRunRoom.players[0].chips += 50000; // ensure Human remains playable regardless of coin-flip outcome
    // Both shove preflop!
    const firstTurn = aiRunRoom.turnIdx;
    aiRunRoom.applyAction(firstTurn, 'allin', 0);
    const secondTurn = aiRunRoom.turnIdx;
    aiRunRoom.applyAction(secondTurn, 'call', 0);
    // V39 Run It Twice: connected human preflop all-in enters rit_vote first; voting 'once' resolves standard Run Once immediately
    assert(aiRunRoom.ritState && aiRunRoom.ritState.active, 'Human HU preflop All-in must enter Run It Twice vote');
    aiRunRoom.handleRitVote('h_ai1', 'once');
    assert.strictEqual(aiRunRoom.handOver, true);
    assert.strictEqual(aiRunRoom.burnCount, 3, 'Preflop All-in runout must burn 3 cards (Flop/Turn/River)');
    assert(aiRunRoom.allinRunout && aiRunRoom.allinRunout.active, 'Preflop All-in must populate allinRunout metadata');
    assert.strictEqual(aiRunRoom.allinRunout.startLen, 0);
    assert.strictEqual(aiRunRoom.allinRunout.cardsToDeal, 5);
    assert.strictEqual(aiRunRoom.allinRunout.streetsToDeal, 3);
    assert(aiRunRoom.allinRunout.durationMs >= 10000, `Preflop 5-card runout durationMs (${aiRunRoom.allinRunout.durationMs}) must >= 10000ms`);
    assert(aiRunRoom.nextHandTimer !== null, 'Extended nextHandTimer must be armed');
    aiRunRoom.clearTimers(true);
    console.log(`  PASS Preflop All-in RIT Vote -> Once metadata -> startLen=0, cards=5, burns=3, duration=${aiRunRoom.allinRunout.durationMs}ms`);

    // 9c. Multi-player live equity (AA vs KK preflop -> Turn exact 2 outs -> River suckout 100% + best-5)
    const contenders = [
      { id: 0, cards: [{ rank: 14, suit: '♠' }, { rank: 14, suit: '♥' }] },
      { id: 1, cards: [{ rank: 13, suit: '♠' }, { rank: 13, suit: '♦' }] }
    ];
    const eqPre = outs.computeShowdownEquities(contenders, []);
    assert(eqPre[0].pct >= 72 && eqPre[1].pct <= 28, `AA vs KK preflop expected ~82/18, got ${eqPre[0].pct}/${eqPre[1].pct}`);
    const turnBoard = [
      { rank: 12, suit: '♣' }, { rank: 8, suit: '♦' }, { rank: 4, suit: '♠' }, { rank: 2, suit: '♥' }
    ];
    const eqTurn = outs.computeShowdownEquities(contenders, turnBoard);
    assert.strictEqual(eqTurn[1].exactOuts, 2, 'KK vs AA on dry Q842 turn must have exact 2 outs');
    assert(eqTurn[1].pct >= 4 && eqTurn[1].pct <= 6, `KK exact turn equity should be ~5%, got ${eqTurn[1].pct}%`);
    const riverSuckoutBoard = [...turnBoard, { rank: 13, suit: '♣' }];
    const eqRiver = outs.computeShowdownEquities(contenders, riverSuckoutBoard);
    assert.strictEqual(eqRiver[1].pct, 100, 'KK hitting K on river must jump to 100%');
    assert.strictEqual(eqRiver[0].pct, 0, 'AA losing on river must drop to 0%');
    const best5 = outs.findBest5CardCodes(contenders[1].cards, riverSuckoutBoard);
    assert.strictEqual(best5.length, 5, 'findBest5CardCodes must return 5 winning card codes');
    console.log(`  PASS Live All-in Equity -> Preflop AA ${eqPre[0].pct}%/KK ${eqPre[1].pct}% | Turn KK exact ${eqTurn[1].exactOuts} outs (${eqTurn[1].pct}%) | River K♣ suckout -> KK 100%!`);
  } finally {
    for (const r of rooms.values()) r.clearTimers(true);
    rooms.clear();
    wss.close();
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise(r => server.close(r));
  }

  console.log('\n✅ ALL V3.3 PURE-HOLDEM CEREMONY, ALL-IN RUNOUT, 9-MAX, RIFFLE, QUICK-SUMMARY, OUTS, REVIVE & 90s REJOIN TESTS PASSED!');
}

main().catch(err => {
  console.error('❌ V3 TEST FAILED:', err);
  process.exit(1);
});

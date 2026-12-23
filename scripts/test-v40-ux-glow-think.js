'use strict';

/**
 * V40 Automated Verification Suite:
 * 1. Core Made-Hand Golden Highlight (findMadeHandHighlightCodes) across all hand categories,
 *    including A-2-3-4-5 wheel, unconnected board pair/two-pair rejection, playing-the-board rejection,
 *    and exact card counts (2 / 4 / 3 / 5 / 5 / 5 / 4 / 5) with zero irrelevant kickers.
 * 2. Humanized Dynamic AI Thinking Pause (computeAiThinkDelayMs):
 *    - Realistic 3-tier ranges (700-1200ms / 1100-1900ms / 1800-3580ms)
 *    - Zero timing tells (independent of hole cards)
 *    - Subtle 18-legend tempo flavor (donk vs faker/harden)
 *    - Online HoldemRoom aiThinkingSeatId + handId/turnVersion stale-timer cancellation guard
 *    - Underlying AI compute latency still strictly < 10 ms
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const holdemAI = require('../src/ai');
const { HoldemRoom } = require('../server');

// Load public/outs.js identically to browser
const outsSandbox = { window: {}, globalThis: {} };
outsSandbox.window = outsSandbox;
outsSandbox.globalThis = outsSandbox;
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/outs.js'), 'utf8'), outsSandbox);
const HoldemOuts = outsSandbox.HoldemOuts;

const RANK_MAP = { '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9, T: 10, J: 11, Q: 12, K: 13, A: 14 };
const c = (s) => ({ rank: RANK_MAP[s.slice(0, -1)], suit: s.slice(-1) });
const cards = (arr) => arr.map(c);
const sorted = (arr) => [...arr].sort();

try {
  console.log('\n=== 1. Made-Hand Golden Highlight Unit Tests (All Categories + Boundaries) ===');

  // 1a. High Card -> inactive
  {
    const r = HoldemOuts.findMadeHandHighlightCodes(cards(['A♠', 'J♦']), cards(['K♥', '9♣', '4♠']));
    assert.strictEqual(r.active, false);
    assert.strictEqual(r.cardCodes.length, 0);
    console.log('  PASS [High Card] active=false, 0 cards');
  }

  // 1b. Preflop (< 3 board cards) -> inactive
  {
    const r = HoldemOuts.findMadeHandHighlightCodes(cards(['A♠', 'A♦']), []);
    assert.strictEqual(r.active, false);
    assert.strictEqual(r.cardCodes.length, 0);
    console.log('  PASS [Preflop Pocket AA] active=false (waits for flop)');
  }

  // 1c. One Pair: Hero A + Board A -> EXACTLY 2 cards (no kickers!)
  {
    const r = HoldemOuts.findMadeHandHighlightCodes(cards(['A♠', '7♦']), cards(['A♥', 'K♣', '4♠']));
    assert.strictEqual(r.active, true);
    assert.strictEqual(r.cat, 1);
    assert.strictEqual(r.cardCodes.length, 2, `Expected exact 2 cards for pair, got ${r.cardCodes}`);
    assert.deepStrictEqual(sorted(r.cardCodes), sorted(['14♠', '14♥']));
    console.log('  PASS [Hero A + Board A One Pair] exact 2 cards -> [14♠, 14♥]');
  }

  // 1d. Pocket Pair on dry flop -> EXACTLY 2 Hero cards
  {
    const r = HoldemOuts.findMadeHandHighlightCodes(cards(['8♥', '8♦']), cards(['K♠', '7♣', '2♦']));
    assert.strictEqual(r.active, true);
    assert.strictEqual(r.cat, 1);
    assert.deepStrictEqual(sorted(r.cardCodes), sorted(['8♥', '8♦']));
    console.log('  PASS [Pocket Pair 88 on Flop] exact 2 cards -> [8♥, 8♦]');
  }

  // 1e. Unconnected Board Pair -> MUST NOT glow!
  {
    const r = HoldemOuts.findMadeHandHighlightCodes(cards(['A♥', '9♠']), cards(['K♠', 'K♦', '7♣']));
    assert.strictEqual(r.active, false, 'Unconnected board pair must NOT highlight');
    assert.strictEqual(r.cardCodes.length, 0);
    console.log('  PASS [Unconnected Board Pair KK + Hero A9] active=false (zero false glow)');
  }

  // 1f. Two Pair (Hero K9 + Board K942) -> EXACTLY 4 cards
  {
    const r = HoldemOuts.findMadeHandHighlightCodes(cards(['K♥', '9♠']), cards(['K♠', '9♦', '4♣', '2♥']));
    assert.strictEqual(r.active, true);
    assert.strictEqual(r.cat, 2);
    assert.strictEqual(r.cardCodes.length, 4);
    assert.deepStrictEqual(sorted(r.cardCodes), sorted(['13♥', '13♠', '9♠', '9♦']));
    console.log('  PASS [Two Pair K9] exact 4 cards');
  }

  // 1g. Two Pair (Board KK + Hero Pocket 88) -> EXACTLY 4 cards
  {
    const r = HoldemOuts.findMadeHandHighlightCodes(cards(['8♥', '8♦']), cards(['K♠', 'K♦', '7♣']));
    assert.strictEqual(r.active, true);
    assert.strictEqual(r.cat, 2);
    assert.strictEqual(r.cardCodes.length, 4);
    assert.deepStrictEqual(sorted(r.cardCodes), sorted(['13♠', '13♦', '8♥', '8♦']));
    console.log('  PASS [Board Pair KK + Hero 88 Two Pair] exact 4 cards');
  }

  // 1h. Unconnected Board Two Pair (Board KKQQ7 + Hero A3) -> MUST NOT glow!
  {
    const r = HoldemOuts.findMadeHandHighlightCodes(cards(['A♦', '3♣']), cards(['K♠', 'K♦', 'Q♣', 'Q♥', '7♠']));
    assert.strictEqual(r.active, false, 'Unconnected board two-pair must NOT highlight');
    assert.strictEqual(r.cardCodes.length, 0);
    console.log('  PASS [Unconnected Board Two Pair KKQQ7 + Hero A3] active=false');
  }

  // 1i. Trips / Set -> EXACTLY 3 cards
  {
    const r = HoldemOuts.findMadeHandHighlightCodes(cards(['9♥', '9♦']), cards(['9♠', 'K♣', '4♦', '2♣']));
    assert.strictEqual(r.active, true);
    assert.strictEqual(r.cat, 3);
    assert.strictEqual(r.cardCodes.length, 3);
    assert.deepStrictEqual(sorted(r.cardCodes), sorted(['9♥', '9♦', '9♠']));
    console.log('  PASS [Set of 9s] exact 3 cards');
  }

  // 1j. Wheel Straight A-2-3-4-5: Hero 2♠ + Board A♣ 3♥ 4♦ 5♠ -> EXACTLY 5 cards
  {
    const r = HoldemOuts.findMadeHandHighlightCodes(cards(['2♠', '9♦']), cards(['A♣', '3♥', '4♦', '5♠']));
    assert.strictEqual(r.active, true);
    assert.strictEqual(r.cat, 4);
    assert.strictEqual(r.cardCodes.length, 5);
    assert.deepStrictEqual(sorted(r.cardCodes), sorted(['14♣', '2♠', '3♥', '4♦', '5♠']));
    console.log('  PASS [Wheel Straight A-2-3-4-5 (Hero 2♠ + Board A345)] exact 5 cards');
  }

  // 1k. Playing-the-board Wheel (Board A-3-4-5-2 + Hero 2♠ 9♦) -> MUST NOT glow!
  {
    const r = HoldemOuts.findMadeHandHighlightCodes(cards(['2♠', '9♦']), cards(['A♣', '3♥', '4♦', '5♠', '2♦']));
    assert.strictEqual(r.active, false, 'Pure playing-the-board straight must NOT falsely highlight');
    console.log('  PASS [Board-Only Wheel A2345] active=false (playing the board)');
  }

  // 1l. Flush -> EXACTLY 5 cards of flush suit
  {
    const r = HoldemOuts.findMadeHandHighlightCodes(cards(['A♠', '7♦']), cards(['K♠', '9♠', '5♠', '2♠', 'Q♣']));
    assert.strictEqual(r.active, true);
    assert.strictEqual(r.cat, 5);
    assert.strictEqual(r.cardCodes.length, 5);
    assert.deepStrictEqual(sorted(r.cardCodes), sorted(['14♠', '13♠', '9♠', '5♠', '2♠']));
    console.log('  PASS [Ace-High Flush] exact 5 spades');
  }

  // 1m. Full House -> EXACTLY 5 cards (3 trips + 2 pair)
  {
    const r = HoldemOuts.findMadeHandHighlightCodes(cards(['K♥', 'Q♦']), cards(['K♠', 'K♦', 'Q♣', '4♠', '2♥']));
    assert.strictEqual(r.active, true);
    assert.strictEqual(r.cat, 6);
    assert.strictEqual(r.cardCodes.length, 5);
    assert.deepStrictEqual(sorted(r.cardCodes), sorted(['13♥', '13♠', '13♦', '12♦', '12♣']));
    console.log('  PASS [Full House KKKQQ] exact 5 cards');
  }

  // 1n. Quads -> EXACTLY 4 cards (zero kicker!)
  {
    const r = HoldemOuts.findMadeHandHighlightCodes(cards(['7♥', '7♦']), cards(['7♠', '7♣', 'A♦', 'K♠']));
    assert.strictEqual(r.active, true);
    assert.strictEqual(r.cat, 7);
    assert.strictEqual(r.cardCodes.length, 4);
    assert.deepStrictEqual(sorted(r.cardCodes), sorted(['7♥', '7♦', '7♠', '7♣']));
    console.log('  PASS [Quads 7777] exact 4 cards (zero kicker)');
  }

  // 1o. Steel Wheel Straight Flush (A♥ 2♥ 3♥ 4♥ 5♥) -> EXACTLY 5 hearts
  {
    const r = HoldemOuts.findMadeHandHighlightCodes(cards(['2♥', 'K♣']), cards(['A♥', '3♥', '4♥', '5♥', '9♦']));
    assert.strictEqual(r.active, true);
    assert.strictEqual(r.cat, 8);
    assert.strictEqual(r.cardCodes.length, 5);
    assert.deepStrictEqual(sorted(r.cardCodes), sorted(['14♥', '2♥', '3♥', '4♥', '5♥']));
    console.log('  PASS [Steel Wheel Straight Flush A-2-3-4-5 ♥] exact 5 cards');
  }

  console.log('\n=== 2. Humanized AI Thinking Pause & Online Timer Safety ===');
  const fixedRng = () => 0.5;
  const tPreSimple = holdemAI.computeAiThinkDelayMs({ phase: 'preflop', toCall: 200, pot: 300, bb: 200, chips: 20000, preflopRaiseCount: 0, rng: fixedRng });
  const tPreRaise = holdemAI.computeAiThinkDelayMs({ phase: 'preflop', toCall: 600, pot: 900, bb: 200, chips: 20000, preflopRaiseCount: 1, rng: fixedRng });
  const tPostCritical = holdemAI.computeAiThinkDelayMs({ phase: 'river', toCall: 4000, pot: 8000, bb: 200, chips: 16000, activeOpps: 1, rng: fixedRng });
  assert(tPreSimple >= 700 && tPreSimple <= 1200, `Preflop simple out of [700,1200]: ${tPreSimple}`);
  assert(tPreRaise >= 1100 && tPreRaise <= 1900, `Preflop facing raise out of [1100,1900]: ${tPreRaise}`);
  assert(tPostCritical >= 1800 && tPostCritical <= 3200, `River heavy bet out of [1800,3200]: ${tPostCritical}`);

  // Subtle persona tempo flavor (donk faster than faker on identical public state & rng)
  const tDonk = holdemAI.computeAiThinkDelayMs({ phase: 'turn', toCall: 2000, pot: 4000, bb: 200, chips: 16000, personaId: 'donk', rng: fixedRng });
  const tFaker = holdemAI.computeAiThinkDelayMs({ phase: 'turn', toCall: 2000, pot: 4000, bb: 200, chips: 16000, personaId: 'faker', rng: fixedRng });
  assert(tDonk < tFaker, `donk (${tDonk}ms) should be slightly snappier than faker (${tFaker}ms)`);

  // Online HoldemRoom timer isolation & aiThinkingSeatId verification
  const fakeWs = { readyState: 1, send() {}, connId: 1 };
  const room = new HoldemRoom('THK1', { format: 'cash', maxSeats: 6, aiDifficulty: 'master' });
  room.addHuman(fakeWs, 'c0', 'Hero', 't0', 'lebron');
  for (let i = 0; i < 5; i++) room.addAI('master');
  room.started = true;
  room.startNewHand();
  // Force AI turn
  const aiSeat = room.players.find(p => p.isAI);
  room.turnIdx = aiSeat.id;
  room.scheduleCurrentTurn();
  const oldHandId = room.handId;
  const oldVer = room.turnVersion;
  assert.strictEqual(room.aiThinkingSeatId, aiSeat.id, 'Online room must publish aiThinkingSeatId while AI thinks');
  const snap = room.buildStateFor('c0');
  assert.strictEqual(snap.aiThinkingSeatId, aiSeat.id, 'buildStateFor must include aiThinkingSeatId');

  // Clear timers (simulating hand end / reset) and invoke stale runAITurn -> must be strict no-op!
  room.clearTimers(true);
  assert.strictEqual(room.aiThinkingSeatId, -1, 'clearTimers must clear aiThinkingSeatId');
  const potBeforeStale = room.pot;
  room.runAITurn(aiSeat.id, oldHandId, oldVer);
  assert.strictEqual(room.pot, potBeforeStale, 'Stale runAITurn with old turnVersion must be strictly ignored');

  // Verify core AI compute latency stays << 10ms
  const t0 = performance.now();
  for (let i = 0; i < 50; i++) {
    holdemAI.decideHoldemV2({
      phase: 'flop', community: cards(['K♠', '9♥', '4♦']), holeCards: cards(['A♠', 'K♦']),
      toCall: 0, pot: 1200, bb: 200, chips: 20000, bet: 0, minRaise: 200,
      tableSize: 6, activeOpps: 1, pos: 'BTN', isIP: true, isPFA: true, effStackBB: 100, personaId: 'rooney'
    });
  }
  const avgAiMs = (performance.now() - t0) / 50;
  assert(avgAiMs < 10, `Core AI decision must stay < 10ms, got ${avgAiMs.toFixed(2)}ms`);

  console.log(`  PASS Think tiers: Preflop=${tPreSimple}ms | FacingRaise=${tPreRaise}ms | RiverHeavy=${tPostCritical}ms (donk=${tDonk}ms < faker=${tFaker}ms)`);
  console.log(`  PASS Online aiThinkingSeatId + stale timer guard verified | Core AI latency=${avgAiMs.toFixed(2)}ms (< 10ms)`);
  console.log('\n✅ ALL V40 MADE-HAND GLOW & HUMANIZED AI THINKING UNIT TESTS PASSED!\n');
  process.exit(0);
} catch (err) {
  console.error('❌ V40 UNIT TEST FAILED:', err);
  process.exit(1);
}

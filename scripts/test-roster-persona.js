'use strict';

/**
 * Automated Verification: 18-Legend Roster (Basketball 5 / Football 6 / CS2 4 / LoL 3),
 * Beckham Removal & Legacy Fallback, Unique Non-Colliding 9-Max AI Assignment,
 * NiKo (Finals Choke), Maguire (Iron Defense), Rooney (Heavy Cannon + Mild Tilt),
 * Clamps, <10ms Decision Budget & Objective AI Coach
 */

const assert = require('assert');
const roster = require('../public/roster');
const holdemAI = require('../src/ai');
const { HoldemRoom } = require('../server');

const RANK_MAP = { '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9, T: 10, J: 11, Q: 12, K: 13, A: 14 };
const c = (s) => ({ rank: RANK_MAP[s.slice(0, -1)], suit: s.slice(-1) });
const cards = (arr) => arr.map(c);

console.log('\n=== 1. 18-Legend Roster, Group Counts & Beckham Removal ===');
assert.strictEqual(roster.ROSTER.length, 18, 'Must have exactly 18 legends');
assert.strictEqual(roster.getByGroup('basketball').length, 5, 'Basketball must have 5 legends');
assert.strictEqual(roster.getByGroup('football').length, 6, 'Football must have 6 legends');
assert.strictEqual(roster.getByGroup('cs2').length, 4, 'CS2 must have 4 legends');
assert.strictEqual(roster.getByGroup('lol').length, 3, 'LoL must have 3 legends');
assert.strictEqual(roster.isValidAvatarId('beckham'), false, 'beckham must be completely removed');
assert.strictEqual(roster.sanitizeAvatarId('beckham'), roster.DEFAULT_AVATAR_ID, 'beckham must sanitize to default avatar');
assert.strictEqual(roster.getCharacterById('beckham').id, roster.DEFAULT_AVATAR_ID, 'getCharacterById(beckham) must smoothly fallback');

const expectedIds = [
  'jordan', 'lebron', 'curry', 'harden', 'kd',
  'messi', 'cr7', 'neymar', 'r9', 'maguire', 'rooney',
  's1mple', 'zywoo', 'niko', 'donk',
  'faker', 'uzi', 'theshy'
];
for (const id of expectedIds) {
  assert(roster.isValidAvatarId(id), `Missing legend id: ${id}`);
}
assert.strictEqual(roster.getCharacterById('niko').personaLabel, '决赛软脚');
assert.strictEqual(roster.getCharacterById('maguire').displayName, '马奎尔');
assert.strictEqual(roster.getCharacterById('rooney').displayName, '鲁尼');
console.log('  PASS All 18 legends verified (Basketball 5 / Football 6 / CS2 4 / LoL 3), beckham removed & fallback safe');

console.log('\n=== 2. 50x Repeated 9-Max Unique Non-Colliding AI Assignment ===');
const firstSeatSample = new Set();
for (let trial = 0; trial < 50; trial++) {
  const heroPick = expectedIds[trial % expectedIds.length];
  const ai8 = roster.pickRandomUniqueAI([heroPick], 8);
  assert.strictEqual(ai8.length, 8, 'Must assign 8 AI seats for 9-Max');
  const ids = new Set(ai8.map(x => x.id));
  const names = new Set(ai8.map(x => x.displayName));
  assert.strictEqual(ids.size, 8, 'All 8 AI avatars must be strictly unique');
  assert.strictEqual(names.size, 8, 'All 8 AI display names must be strictly unique');
  assert(!ids.has(heroPick), `AI pool must NEVER collide with Hero's chosen avatar (${heroPick})`);
  assert(!ids.has('beckham'), 'beckham must never appear in AI pool');
  firstSeatSample.add(ai8[0].id);
}
assert(firstSeatSample.size >= 6, 'Random shuffle should produce varied AI seats across new games');
console.log(`  PASS 50x 9-Max trials: 0 Hero collisions, 0 duplicate AI seats, ${firstSeatSample.size} distinct first-seat draws`);

console.log('\n=== 3. Online HoldemRoom 9-Max Legacy Fallback, Dedup & Isolated Tilt ===');
const fakeWs = { readyState: 1, send() {}, connId: 1 };
const room = new HoldemRoom('TEST', { format: 'cash', maxSeats: 9, aiDifficulty: 'master' });
const legacyJoin = room.addHuman(fakeWs, 'c_hero', 'Cary', 'tok_1', 'beckham');
assert.strictEqual(legacyJoin.ok, true);
assert.strictEqual(legacyJoin.avatarId, roster.DEFAULT_AVATAR_ID, 'Online room must safely fallback legacy beckham avatar');
assert.strictEqual(room.players[0].name, 'Cary', 'Custom human nickname must remain untouched');

for (let i = 0; i < 8; i++) {
  const r = room.addAI('master');
  assert.strictEqual(r.ok, true);
}
assert.strictEqual(room.players.length, 9);
const roomAvatars = new Set(room.players.map(p => p.avatar));
assert.strictEqual(roomAvatars.size, 9, 'Online 9-Max room (1 human + 8 AI) must have 9 unique avatars');

// Verify isolated per-seat Rooney tilt trigger & 2-hand auto-cooldown in HoldemRoom
const rSeat = room.players[1];
const otherSeat = room.players[2];
rSeat.avatar = 'rooney';
rSeat.personaId = 'rooney';
rSeat.tiltHandsLeft = 0;
otherSeat.avatar = 'lebron';
otherSeat.personaId = 'lebron';
otherSeat.tiltHandsLeft = 0;
room.started = true;
room.phase = 'river';
room.community = cards(['K♠', '9♦', '4♣', '2♥', '7♠']);
room.players.forEach((p, idx) => {
  p.folded = idx > 1;
  p.eliminated = false;
  p.totalBet = idx <= 1 ? 4000 : 0; // 20 BB invested
  p.cards = idx === 0 ? cards(['K♥', 'K♦']) : cards(['A♣', '9♠']);
});
room.pot = 8000;
room.concludeHand();
assert.strictEqual(rSeat.tiltHandsLeft, 2, 'Rooney must enter 2-hand mild tilt after losing 20 BB pot');
assert.strictEqual(otherSeat.tiltHandsLeft, 0, 'Other seats must NEVER be affected by Rooney tilt');
// Next 2 small hands -> auto-cooldown to 0
for (let step = 1; step <= 2; step++) {
  room.players.forEach((p, idx) => { p.folded = idx !== 0; p.totalBet = 200; });
  room.pot = 400;
  room.concludeHand();
  assert.strictEqual(rSeat.tiltHandsLeft, 2 - step, `Rooney tilt must cool down cleanly at step ${step}`);
}
room.clearTimers(true);
console.log('  PASS Online 9-Max room: beckham fallback OK, 9 unique avatars, Rooney tilt=2->1->0 isolated per seat');

console.log('\n=== 4. Clamped 18-Legend Persona Biases, <10ms Speed & Coach Objectivity ===');
const times = [];
for (const ch of roster.ROSTER) {
  const merged = holdemAI.mergePersonaStyleMod(ch.id, null);
  assert(merged.openMod >= -0.10 && merged.openMod <= 0.07, `openMod clamp violated for ${ch.id}`);
  assert(merged.bluffMod >= -0.10 && merged.bluffMod <= 0.08, `bluffMod clamp violated for ${ch.id}`);
  assert(merged.trapBonus >= 0 && merged.trapBonus <= 0.16, `trapBonus clamp violated for ${ch.id}`);
  assert(merged.sizeBias >= 0.92 && merged.sizeBias <= 1.14, `sizeBias clamp violated for ${ch.id}`);

  const t0 = performance.now();
  const dec = holdemAI.decideHoldemV2({
    phase: 'flop',
    community: cards(['K♠', '9♥', '4♣']),
    holeCards: cards(['A♠', 'K♦']),
    toCall: 0, pot: 1200, bb: 200, chips: 99000, bet: 0, minRaise: 200,
    tableSize: 9, activeOpps: 2, pos: 'BTN', isIP: true, isPFA: true, effStackBB: 500,
    personaId: ch.id
  });
  times.push(performance.now() - t0);
  assert(['check', 'raise', 'allin', 'call', 'fold'].includes(dec.action), `Invalid action for ${ch.id}`);
}
const avgMs = times.reduce((a, b) => a + b, 0) / times.length;
const maxMs = Math.max(...times);
assert(avgMs < 10, `Avg persona decision too slow: ${avgMs.toFixed(2)}ms`);

// Verify AI Coach Hero recommendation is 100% objective (unaffected by Hero personaId) while villainGuess reflects NiKo/Maguire/Rooney
const coachBase = holdemAI.evaluateSpotForReviewV2({
  phase: 'river',
  community: cards(['K♠', '9♥', '4♣', '2♦', '7♠']),
  holeCards: cards(['K♦', 'J♣']),
  toCall: 2000, pot: 2000, bb: 200, chips: 18000, bet: 0, minRaise: 2000,
  tableSize: 6, activeOpps: 1, pos: 'BTN', villainPos: 'BB',
  villainPersonaId: 'niko', effStackBB: 100
});
const coachWithHeroPersona = holdemAI.evaluateSpotForReviewV2({
  phase: 'river',
  community: cards(['K♠', '9♥', '4♣', '2♦', '7♠']),
  holeCards: cards(['K♦', 'J♣']),
  toCall: 2000, pot: 2000, bb: 200, chips: 18000, bet: 0, minRaise: 2000,
  tableSize: 6, activeOpps: 1, pos: 'BTN', villainPos: 'BB',
  personaId: 'niko', tiltLevel: 2,
  villainPersonaId: 'niko', effStackBB: 100
});
assert.strictEqual(coachBase.action, coachWithHeroPersona.action, 'AI Coach Hero advice must be unaffected by Hero personaId');
assert(coachBase.quickSummary.villainGuess.includes('NiKo'), `Expected NiKo coach read, got: ${coachBase.quickSummary.villainGuess}`);
const coachMaguire = holdemAI.evaluateSpotForReviewV2({
  phase: 'river', community: cards(['K♠', '9♥', '4♣', '2♦', '7♠']), holeCards: cards(['A♠', '5♦']),
  toCall: 0, pot: 2000, bb: 200, chips: 18000, bet: 0, minRaise: 200,
  tableSize: 6, activeOpps: 1, pos: 'BTN', villainPos: 'BB', villainPersonaId: 'maguire', effStackBB: 100
});
assert(coachMaguire.quickSummary.villainGuess.includes('马奎尔'), `Expected Maguire coach read, got: ${coachMaguire.quickSummary.villainGuess}`);
const coachRooney = holdemAI.evaluateSpotForReviewV2({
  phase: 'turn', community: cards(['K♠', '9♥', '4♣', '2♦']), holeCards: cards(['A♦', 'K♣']),
  toCall: 1800, pot: 2000, bb: 200, chips: 18000, bet: 0, minRaise: 1800,
  tableSize: 6, activeOpps: 1, pos: 'BTN', villainPos: 'BB', villainPersonaId: 'rooney', effStackBB: 100
});
assert(coachRooney.quickSummary.villainGuess.includes('鲁尼'), `Expected Rooney coach read, got: ${coachRooney.quickSummary.villainGuess}`);
console.log(`  PASS All 18 personas clamped & fast (avg ${avgMs.toFixed(2)}ms, max ${maxMs.toFixed(2)}ms << 10ms)`);
console.log(`  PASS Coach reads: NiKo / 马奎尔 / 鲁尼 active & Hero advice 100% objective`);

console.log('\n=== 5. Controlled Trait Tests: NiKo / Maguire / Rooney ===');
// 5A. NiKo vs Balanced on River >=75% pot with marginal 1-pair bluff-catcher vs medium bet & strong Two-Pair
const riverBoard = cards(['K♠', '9♥', '6♣', '2♦', '4♠']);
const bInfoMarginal = holdemAI.analyzeBoardAndHand(cards(['9♦', '8♦']), riverBoard); // middle pair bluff-catcher
const bInfoTwoPair = holdemAI.analyzeBoardAndHand(cards(['K♦', '9♦']), riverBoard); // strong two pair
const smBal = holdemAI.mergePersonaStyleMod('lebron', null);
const smNiko = holdemAI.mergePersonaStyleMod('niko', null);
let balFold = 0, nikoFold = 0, nikoMedCall = 0, nikoTwoPairCall = 0;
for (let i = 0; i < 400; i++) {
  // Villain bet 1800 (90% of 2000 pre-bet pot -> pot is now 3800, potOdds = 1800/5600 = 32.1%)
  const rb = holdemAI.evaluateBluffCatch({
    phase: 'river', betRatio: 0.90, toCall: 1800, pot: 3800, bb: 200, chips: 18000,
    spr: 5, effStackBB: 100, isIP: true, realizedEq: 0.40, boardInfo: bInfoMarginal, usedRangeTracker: true, styleMod: smBal
  });
  const rn = holdemAI.evaluateBluffCatch({
    phase: 'river', betRatio: 0.90, toCall: 1800, pot: 3800, bb: 200, chips: 18000,
    spr: 5, effStackBB: 100, isIP: true, realizedEq: 0.40, boardInfo: bInfoMarginal, usedRangeTracker: true, styleMod: smNiko
  });
  if (!rb.shouldCall) balFold++;
  if (!rn.shouldCall) nikoFold++;
  // Medium 45% bet (900 into 2000 -> pot=2900, potOdds=23.7%): NiKo should NOT choke
  const rMed = holdemAI.evaluateBluffCatch({
    phase: 'river', betRatio: 0.45, toCall: 900, pot: 2900, bb: 200, chips: 18000,
    spr: 6, effStackBB: 100, isIP: true, realizedEq: 0.40, boardInfo: bInfoMarginal, usedRangeTracker: true, styleMod: smNiko
  });
  if (rMed.shouldCall) nikoMedCall++;
  const r2p = holdemAI.evaluateBluffCatch({
    phase: 'river', betRatio: 0.90, toCall: 1800, pot: 3800, bb: 200, chips: 18000,
    spr: 5, effStackBB: 100, isIP: true, realizedEq: 0.84, boardInfo: bInfoTwoPair, usedRangeTracker: true, styleMod: smNiko
  });
  if (r2p.shouldCall) nikoTwoPairCall++;
}
const balFoldPct = (balFold / 400) * 100;
const nikoFoldPct = (nikoFold / 400) * 100;
assert(nikoFoldPct >= balFoldPct + 6 && nikoFoldPct <= balFoldPct + 18, `NiKo marginal river heavy-bet fold (${nikoFoldPct.toFixed(1)}%) must mildly exceed balanced (${balFoldPct.toFixed(1)}%)`);
assert.strictEqual(nikoMedCall, 400, 'NiKo must NOT choke on small/medium bets (<75% pot)');
assert.strictEqual(nikoTwoPairCall, 400, 'NiKo must NEVER fold strong two-pair');
console.log(`  PASS NiKo Finals Choke: Marginal 1P river 90% bet fold ${balFoldPct.toFixed(1)}% -> ${nikoFoldPct.toFixed(1)}% | 45% med bet call: 100% | Strong 2P call: 100%`);

// 5B. Maguire vs Balanced on River pressure with legitimate bluff-catcher vs hopeless pure air
const bInfoAir = holdemAI.analyzeBoardAndHand(cards(['J♦', '5♦']), riverBoard);
const smMag = holdemAI.mergePersonaStyleMod('maguire', null);
let balCall = 0, magCall = 0, magAirCall = 0;
for (let i = 0; i < 400; i++) {
  // Villain bet 1500 (75% of 2000 -> pot=3500, potOdds = 1500/5000 = 30.0%)
  // Close marginal bluff-catcher (realizedEq = 0.255 -> balanced folds, Maguire iron-defense calls ~6%-10%!)
  const rb = holdemAI.evaluateBluffCatch({
    phase: 'river', betRatio: 0.75, toCall: 1500, pot: 3500, bb: 200, chips: 18000,
    spr: 5, effStackBB: 100, isIP: true, realizedEq: 0.255, boardInfo: bInfoMarginal, usedRangeTracker: true, styleMod: smBal
  });
  const rm = holdemAI.evaluateBluffCatch({
    phase: 'river', betRatio: 0.75, toCall: 1500, pot: 3500, bb: 200, chips: 18000,
    spr: 5, effStackBB: 100, isIP: true, realizedEq: 0.255, boardInfo: bInfoMarginal, usedRangeTracker: true, styleMod: smMag
  });
  if (rb.shouldCall) balCall++;
  if (rm.shouldCall) magCall++;
  const rAir = holdemAI.evaluateBluffCatch({
    phase: 'river', betRatio: 0.75, toCall: 1500, pot: 3500, bb: 200, chips: 18000,
    spr: 5, effStackBB: 100, isIP: true, realizedEq: 0.14, boardInfo: bInfoAir, usedRangeTracker: true, styleMod: smMag
  });
  if (rAir.shouldCall) magAirCall++;
}
const balCallPct = (balCall / 400) * 100;
const magCallPct = (magCall / 400) * 100;
assert(magCallPct >= balCallPct + 4 && magCallPct <= balCallPct + 16, `Maguire bluff-catch call (${magCallPct.toFixed(1)}%) must mildly exceed balanced (${balCallPct.toFixed(1)}%)`);
assert.strictEqual(magAirCall, 0, 'Maguire must NEVER call hopeless pure air');
console.log(`  PASS Maguire Iron Defense: Bluff-catcher river 75% call ${balCallPct.toFixed(1)}% -> ${magCallPct.toFixed(1)}% | Pure air call: 0%`);

// 5C. Rooney Heavy Cannon sizing + Mild Tilt vs Cooled-down baseline + 500BB moat check
const flopHeavyCtx = {
  phase: 'flop', community: cards(['K♠', '9♥', '4♦']), holeCards: cards(['K♦', 'Q♦']),
  toCall: 0, pot: 1200, bb: 200, chips: 20000, bet: 0, minRaise: 200,
  tableSize: 6, activeOpps: 1, pos: 'BTN', isIP: true, isPFA: true, effStackBB: 100
};
const decBalFlop = holdemAI.decideHoldemV2({ ...flopHeavyCtx, personaId: 'lebron' });
const decRooFlop = holdemAI.decideHoldemV2({ ...flopHeavyCtx, personaId: 'rooney', tiltLevel: 0 });
const balBigPct = (decBalFlop.flopChart.handDist.b75 || 0) + (decBalFlop.flopChart.handDist.b125 || 0);
const rooBigPct = (decRooFlop.flopChart.handDist.b75 || 0) + (decRooFlop.flopChart.handDist.b125 || 0);
assert(rooBigPct > balBigPct + 4, `Rooney heavy-cannon big-bet share (${rooBigPct.toFixed(1)}%) must exceed balanced (${balBigPct.toFixed(1)}%)`);

const airFlopCtx = {
  phase: 'flop', community: cards(['K♠', '7♥', '2♦']), holeCards: cards(['T♣', '4♦']),
  toCall: 0, pot: 1100, bb: 200, chips: 20000, bet: 0, minRaise: 200,
  tableSize: 6, activeOpps: 1, pos: 'BTN', isIP: true, isPFA: true, effStackBB: 100
};
const decRooCalm = holdemAI.decideHoldemV2({ ...airFlopCtx, personaId: 'rooney', tiltLevel: 0 });
const decRooTilt = holdemAI.decideHoldemV2({ ...airFlopCtx, personaId: 'rooney', tiltLevel: 2 });
const calmBet = 100 - (decRooCalm.flopChart.handDist.chk || 0);
const tiltBet = 100 - (decRooTilt.flopChart.handDist.chk || 0);
assert(tiltBet > calmBet + 2 && tiltBet < calmBet + 12, `Rooney mild tilt bet (${tiltBet.toFixed(1)}%) must modestly exceed calm (${calmBet.toFixed(1)}%)`);

// 500 BB deep-stack moat safety for tilted Rooney
const decRooDeep = holdemAI.decideHoldemV2({
  ...flopHeavyCtx, chips: 100000, effStackBB: 500, personaId: 'rooney', tiltLevel: 2
});
assert.strictEqual(decRooDeep.flopChart.handDist.allin || 0, 0, 'Tilted Rooney at 500BB with single pair must have 0% flop all-in');
console.log(`  PASS Rooney Heavy Cannon: 75%/125% sizing share ${balBigPct.toFixed(1)}% -> ${rooBigPct.toFixed(1)}% | Mild Tilt air C-bet ${calmBet.toFixed(1)}% -> ${tiltBet.toFixed(1)}% | 500BB Moat intact`);

console.log('\n✅ ALL 18-LEGEND ROSTER, DEDUP, TRAIT & OBJECTIVITY TESTS PASSED!\n');

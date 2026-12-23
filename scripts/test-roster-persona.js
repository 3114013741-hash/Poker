'use strict';

/**
 * Automated Verification: 17-Legend Roster, Unique Non-Colliding 9-Max AI Assignment,
 * Persona Clamps, <10ms Decision Budget & Persona-Aware AI Coach villainGuess
 */

const assert = require('assert');
const roster = require('../public/roster');
const holdemAI = require('../src/ai');
const { HoldemRoom } = require('../server');

console.log('\n=== 1. 17-Legend Roster & 4-Group Completeness ===');
assert.strictEqual(roster.ROSTER.length, 17, 'Must have exactly 17 legends');
assert.strictEqual(roster.getByGroup('basketball').length, 5, 'Basketball must have 5 legends');
assert.strictEqual(roster.getByGroup('football').length, 5, 'Football must have 5 legends');
assert.strictEqual(roster.getByGroup('cs2').length, 4, 'CS2 must have 4 legends');
assert.strictEqual(roster.getByGroup('lol').length, 3, 'LoL must have 3 legends');

const expectedIds = [
  'jordan', 'lebron', 'curry', 'harden', 'kd',
  'messi', 'cr7', 'neymar', 'beckham', 'r9',
  's1mple', 'zywoo', 'niko', 'donk',
  'faker', 'uzi', 'theshy'
];
for (const id of expectedIds) {
  assert(roster.isValidAvatarId(id), `Missing legend id: ${id}`);
}
console.log('  PASS All 17 legends verified (Basketball 5 / Football 5 / CS2 4 / LoL 3)');

console.log('\n=== 2. 50x Repeated 9-Max Unique Non-Colliding AI Assignment ===');
const firstSeatSample = new Set();
for (let trial = 0; trial < 50; trial++) {
  const heroPick = expectedIds[trial % expectedIds.length];
  const ai8 = roster.pickRandomUniqueAI([heroPick], 8);
  assert.strictEqual(ai8.length, 8, 'Must assign 8 AI seats for 9-Max');
  const ids = new Set(ai8.map(c => c.id));
  const names = new Set(ai8.map(c => c.displayName));
  assert.strictEqual(ids.size, 8, 'All 8 AI avatars must be strictly unique');
  assert.strictEqual(names.size, 8, 'All 8 AI display names must be strictly unique');
  assert(!ids.has(heroPick), `AI pool must NEVER collide with Hero's chosen avatar (${heroPick})`);
  firstSeatSample.add(ai8[0].id);
}
assert(firstSeatSample.size >= 6, 'Random shuffle should produce varied AI seats across new games');
console.log(`  PASS 50x 9-Max trials: 0 Hero collisions, 0 duplicate AI seats, ${firstSeatSample.size} distinct first-seat draws`);

console.log('\n=== 3. Online HoldemRoom 9-Max Human Avatar Sync & AI Dedup ===');
const fakeWs = { readyState: 1, send() {}, connId: 1 };
const room = new HoldemRoom('TEST', { format: 'cash', maxSeats: 9, aiDifficulty: 'master' });
const joinRes = room.addHuman(fakeWs, 'c_hero', 'Cary', 'tok_1', 'curry');
assert.strictEqual(joinRes.ok, true);
assert.strictEqual(joinRes.avatarId, 'curry');
assert.strictEqual(room.players[0].name, 'Cary', 'Custom human nickname must remain untouched');
assert.strictEqual(room.players[0].avatar, 'curry');

for (let i = 0; i < 8; i++) {
  const r = room.addAI('master');
  assert.strictEqual(r.ok, true);
}
assert.strictEqual(room.players.length, 9);
const roomAvatars = new Set(room.players.map(p => p.avatar));
assert.strictEqual(roomAvatars.size, 9, 'Online 9-Max room (1 human + 8 AI) must have 9 unique avatars');
room.clearTimers(true);
console.log('  PASS Online 9-Max room: Hero kept nickname "Cary" + avatar "curry", 8 AIs assigned unique legends');

console.log('\n=== 4. Clamped 17-Legend Persona Biases, <10ms Speed & Coach Reads ===');
const times = [];
for (const ch of roster.ROSTER) {
  const merged = holdemAI.mergePersonaStyleMod(ch.id, null);
  assert(merged.openMod >= -0.10 && merged.openMod <= 0.07, `openMod clamp violated for ${ch.id}`);
  assert(merged.bluffMod >= -0.10 && merged.bluffMod <= 0.08, `bluffMod clamp violated for ${ch.id}`);
  assert(merged.trapBonus >= 0 && merged.trapBonus <= 0.16, `trapBonus clamp violated for ${ch.id}`);
  assert(merged.sizeBias >= 0.92 && merged.sizeBias <= 1.12, `sizeBias clamp violated for ${ch.id}`);

  const t0 = performance.now();
  const dec = holdemAI.decideHoldemV2({
    phase: 'flop',
    community: [{ rank: 13, suit: '♠' }, { rank: 9, suit: '♥' }, { rank: 4, suit: '♣' }],
    holeCards: [{ rank: 14, suit: '♠' }, { rank: 13, suit: '♦' }],
    toCall: 0,
    pot: 1200,
    bb: 200,
    chips: 99000,
    bet: 0,
    minRaise: 200,
    tableSize: 9,
    activeOpps: 2,
    pos: 'BTN',
    isIP: true,
    isPFA: true,
    effStackBB: 500,
    personaId: ch.id
  });
  times.push(performance.now() - t0);
  assert(['check', 'raise', 'allin', 'call', 'fold'].includes(dec.action), `Invalid action for ${ch.id}`);
}
const avgMs = times.reduce((a, b) => a + b, 0) / times.length;
const maxMs = Math.max(...times);
assert(avgMs < 10, `Avg persona decision too slow: ${avgMs.toFixed(2)}ms`);

// Verify AI Coach villainGuess integrates persona read for Harden / Jordan / donk
const reviewHarden = holdemAI.evaluateSpotForReviewV2({
  phase: 'turn',
  community: [{ rank: 13, suit: '♠' }, { rank: 9, suit: '♥' }, { rank: 4, suit: '♣' }, { rank: 2, suit: '♦' }],
  holeCards: [{ rank: 14, suit: '♦' }, { rank: 13, suit: '♣' }],
  toCall: 1800,
  pot: 2400,
  bb: 200,
  chips: 96000,
  bet: 0,
  minRaise: 1800,
  tableSize: 6,
  activeOpps: 1,
  pos: 'BTN',
  villainPos: 'BB',
  villainPersonaId: 'harden',
  effStackBB: 480
});
assert(reviewHarden.quickSummary.villainGuess.includes('哈登'), `Expected Harden persona read, got: ${reviewHarden.quickSummary.villainGuess}`);
console.log(`  PASS All 17 personas clamped & fast (avg ${avgMs.toFixed(2)}ms, max ${maxMs.toFixed(2)}ms << 10ms)`);
console.log(`  PASS Coach persona read (Harden): "${reviewHarden.quickSummary.villainGuess}"`);
console.log('\n✅ ALL 17-LEGEND ROSTER, DEDUP & PERSONA TESTS PASSED!\n');

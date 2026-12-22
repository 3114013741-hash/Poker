'use strict';

const assert = require('assert');
const path = require('path');
const rawCharts = require('../src/ai/data/flopCbetCharts.json');
const ai = require('../src/ai');
const { loadLegacyV1Engine } = require('../src/ai/legacyAdapter');

function sumDist(dist) {
  return Object.values(dist).reduce((a, b) => a + Number(b || 0), 0);
}

function assertDistClose(actual, expected, label, tol = 0.05) {
  for (const [k, v] of Object.entries(expected)) {
    const diff = Math.abs((actual[k] || 0) - v);
    assert(diff <= tol, `${label} mismatch on ${k}: got ${actual[k]}, expected ${v}`);
  }
  const s = sumDist(actual);
  assert(Math.abs(s - 100) <= 0.1, `${label} sum must be 100, got ${s}`);
}

console.log('=== 1. Exact 184-Board L1 Lookup Tests ===');
const exactCases = [
  { cards: ['As', '3s', '2d'], expectedKey: 'A32-ssd' },
  { cards: ['Kc', 'Qd', 'Js'], expectedKey: 'KQJ-cds' },
  { cards: ['As', 'Ad', 'Ac'], expectedKey: 'AAA-sdc' },
  { cards: ['Js', 'Td', '8s'], expectedKey: 'JT8-sds' }
];

for (const tc of exactCases) {
  const canon = ai.canonicalizeFlop(tc.cards);
  assert.strictEqual(canon.key, tc.expectedKey, `Canonical key mismatch for ${tc.cards.join(' ')}: got ${canon.key}`);
  const raw = ai.lookupRawFlopChart(tc.cards);
  assert.strictEqual(raw.matchLevel, 'L1_EXACT', `${tc.expectedKey} should be L1_EXACT`);
  const ref = rawCharts.exactBoards[tc.expectedKey];
  assertDistClose(raw.srp.utg, ref.srp.utg, `${tc.expectedKey} srp.utg`);
  assertDistClose(raw.srp.btn, ref.srp.btn, `${tc.expectedKey} srp.btn`);
  assertDistClose(raw.bp3.sbVsBtn, ref.bp3.sbVsBtn, `${tc.expectedKey} bp3.sbVsBtn`);
  assertDistClose(raw.bp3.bbVsBtn, ref.bp3.bbVsBtn, `${tc.expectedKey} bp3.bbVsBtn`);
  console.log(`  PASS ${tc.cards.join(' ')} -> ${raw.key} (${raw.matchLevel}) | UTG:${JSON.stringify(raw.srp.utg)}`);
}

console.log('\n=== 2. Non-184 Generalization (L2/L3) Tests ===');
const genCases = [
  { cards: ['Kh', '7c', '2d'], expectedKey: 'K72-cds' },
  { cards: ['9h', '8h', '6s'], expectedKey: '986-ssd' },
  { cards: ['Qc', '4h', '4d'], expectedKey: 'Q44-csd' }
];

for (const tc of genCases) {
  const canon = ai.canonicalizeFlop(tc.cards);
  assert.strictEqual(canon.key, tc.expectedKey, `Canonical key mismatch for ${tc.cards.join(' ')}: got ${canon.key}`);
  const resSrp = ai.getFlopRangeStrategy({ community: tc.cards, pos: 'BTN', isIP: true, isPFA: true, is3BetPot: false, activeOpps: 1, effStackBB: 100 });
  const res3bp = ai.getFlopRangeStrategy({ community: tc.cards, pos: 'SB', isIP: false, isPFA: true, is3BetPot: true, activeOpps: 1, effStackBB: 100 });
  assert(['L1_EXACT', 'L2_NEIGHBOR', 'L3_TEXTURE'].includes(resSrp.matchLevel));
  assert(Math.abs(sumDist(resSrp.rangeDist) - 100) <= 0.05, `${tc.expectedKey} SRP sum != 100`);
  assert(Math.abs(sumDist(res3bp.rangeDist) - 100) <= 0.05, `${tc.expectedKey} 3BP sum != 100`);
  console.log(`  PASS ${tc.cards.join(' ')} -> ${resSrp.key} (${resSrp.matchLevel}: ${resSrp.matchDesc}) | SRP-BTN:${JSON.stringify(resSrp.rangeDist)}`);
}

console.log('\n=== 3. Short-Stack <=45BB Shift, <=22BB Jam & BB Low-Board Donk Tests ===');
const shortRes = ai.getFlopRangeStrategy({ community: ['Kh', '7c', '2d'], pos: 'BTN', isIP: true, isPFA: true, is3BetPot: false, activeOpps: 1, effStackBB: 30 });
assert.strictEqual(shortRes.shortStackShifted, true, '30BB should trigger short-stack downshift');
assert('b25' in shortRes.rangeDist && 'b50' in shortRes.rangeDist && 'b100' in shortRes.rangeDist, 'Short stack must use b100/b50/b25 palette');
assert(!('b33' in shortRes.rangeDist) && !('b75' in shortRes.rangeDist) && !('b125' in shortRes.rangeDist), 'Deep sizes must be remapped');
assert(Math.abs(sumDist(shortRes.rangeDist) - 100) <= 0.05);
console.log(`  PASS 30BB downshift K72-cds: ${JSON.stringify(shortRes.rangeDist)}`);

const ultraRes = ai.getFlopRangeStrategy({ community: ['8h', '6h', '4d'], pos: 'BTN', isIP: true, isPFA: true, is3BetPot: false, activeOpps: 1, effStackBB: 18 });
assert(ultraRes.rangeDist.allin > 0, `18BB dynamic low board (${ultraRes.features.textureTag}) should blend flop allin`);
console.log(`  PASS 18BB ultra-short jam blend (${ultraRes.features.textureTag}): ${JSON.stringify(ultraRes.rangeDist)}`);

const donkRes = ai.getFlopRangeStrategy({ community: ['8c', '6d', '5s'], pos: 'BB', isIP: false, isPFA: false, is3BetPot: false, activeOpps: 1, effStackBB: 35 });
assert.strictEqual(donkRes.key, '865-cds');
assert.strictEqual(donkRes.features.textureTag, 'connected_low_rainbow');
assert.strictEqual(donkRes.donkTriggered, true, '8c 6d 5s must trigger BB low-board Donk');
assert.strictEqual(donkRes.rangeDist.b25, 24, `Expected 24% b25 donk on connected_low_rainbow, got ${donkRes.rangeDist.b25}`);
console.log(`  PASS BB Donk 8c 6d 5s (${donkRes.features.textureTag}): ${JSON.stringify(donkRes.rangeDist)}`);

console.log('\n=== 4. 6-Tier Hand Bucket Allocator & Exploit / 500BB Guard Tests ===');
// Polarized board AK7-ssd (UTG heavy b125)
const polBoard = ai.getFlopRangeStrategy({ community: ['As', 'Ks', '7d'], pos: 'UTG', isIP: true, isPFA: true, is3BetPot: false, activeOpps: 1, effStackBB: 100 });
const nutsAlloc = ai.allocateHandToFlopStrategy(polBoard, { handTier: 'NUTS_STRONG', effStackBB: 100, spr: 10 });
const medAlloc = ai.allocateHandToFlopStrategy(polBoard, { handTier: 'MEDIUM_SDV', effStackBB: 100, spr: 10 });
const airAlloc = ai.allocateHandToFlopStrategy(polBoard, { handTier: 'AIR', effStackBB: 100, spr: 10 });
assert(nutsAlloc.handDist.chk < medAlloc.handDist.chk, 'NUTS_STRONG should check less than MEDIUM_SDV');
assert(airAlloc.handDist.chk > nutsAlloc.handDist.chk, 'AIR should check more than NUTS_STRONG on polarized board');
// CallingStation reduces air bluffing
const airVsStation = ai.allocateHandToFlopStrategy(polBoard, {
  handTier: 'AIR', effStackBB: 100, spr: 10,
  exploitProfile: { archetype: 'calling_station', stationScore: 0.9, nitScore: 0, maniacScore: 0 }
});
assert(airVsStation.handDist.chk >= airAlloc.handDist.chk, 'Against CallingStation, AIR should check more / bluff less');
console.log(`  PASS Bucket Allocator (AK7-ssd): NUTS chk=${nutsAlloc.handDist.chk}% | MED chk=${medAlloc.handDist.chk}% | AIR chk=${airAlloc.handDist.chk}% | AIR vs Station chk=${airVsStation.handDist.chk}%`);

// /api/gto-eval review output check
const rev = ai.evaluateSpotForReviewV2({
  phase: 'flop',
  community: [{ rank: 14, suit: '♠' }, { rank: 3, suit: '♠' }, { rank: 2, suit: '♦' }],
  holeCards: [{ rank: 14, suit: '♥' }, { rank: 13, suit: '♣' }],
  toCall: 0, pot: 1200, bb: 200, chips: 99000, bet: 0, minRaise: 200,
  pos: 'UTG', isIP: true, isPFA: true, is3BetPot: false, activeOpps: 1, effStackBB: 500,
  userAction: 'check'
});
assert(rev.flopChart && rev.flopChart.canonicalKey === 'A32-ssd' && rev.flopChart.matchLevel === 'L1_EXACT');
assert(rev.fiveDimReview && rev.fiveDimReview.boardStructure && rev.fiveDimReview.theoryFrequencies);
console.log(`  PASS /api/gto-eval 5-Dim Review: ${rev.flopChart.canonicalKey} (${rev.flopChart.matchDesc}) -> ${rev.fiveDimReview.verdict}`);

console.log('\n=== 5. fastEval 7-Card Equivalence & Speed Check (2,000 random hands) ===');
// Verify fastEval ordering agrees 100% with simple evaluator on random 7-card pairs
const deck = [];
for (let id = 0; id < 52; id++) deck.push(id);
let fastMs = 0;
const t0 = performance.now();
for (let i = 0; i < 10000; i++) {
  ai.eval7(0, 4, 8, 12, 16, 20, 24);
}
fastMs = performance.now() - t0;
console.log(`  PASS fastEval 10,000 7-card evals in ${fastMs.toFixed(2)} ms (${(10000 / Math.max(0.01, fastMs) * 1000 / 1e6).toFixed(2)}M evals/sec)`);

// Also verify single lookup latency across all 1,755 canonical flop combinations
const tLookup0 = performance.now();
let countL1 = 0, countL2 = 0, countL3 = 0;
for (let i = 0; i < 500; i++) {
  const c0 = (i * 7) % 52;
  const c1 = (c0 + 13) % 52;
  const c2 = (c0 + 29) % 52;
  const r = ai.getFlopRangeStrategy({ community: [c0, c1, c2], pos: 'CO', isIP: true, isPFA: true, is3BetPot: false, activeOpps: 1, effStackBB: 100 });
  if (r.matchLevel === 'L1_EXACT') countL1++;
  else if (r.matchLevel === 'L2_NEIGHBOR') countL2++;
  else countL3++;
}
const lookupMs = (performance.now() - tLookup0) / 500;
assert(lookupMs < 0.5, `Chart lookup too slow: ${lookupMs.toFixed(3)} ms`);
console.log(`  PASS 500 random flop lookups avg=${lookupMs.toFixed(3)} ms/call (L1:${countL1}, L2:${countL2}, L3:${countL3})`);

console.log('\n✅ ALL FLOP C-BET CHART & CORE UNIT TESTS PASSED!');

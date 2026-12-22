'use strict';

const assert = require('assert');
const rawDeep = require('../src/ai/data/flopCbetCharts.json');
const ai = require('../src/ai');

function sumDist(dist) {
  return Object.values(dist).reduce((a, b) => a + Number(b || 0), 0);
}

function assertDistClose(actual, expected, label, tol = 0.05) {
  for (const [k, v] of Object.entries(expected)) {
    const diff = Math.abs((actual[k] || 0) - v);
    assert(diff <= tol, `${label} mismatch on ${k}: got ${actual[k]}, expected ${v}`);
  }
  const s = sumDist(actual);
  assert(Math.abs(s - 100) <= 0.05, `${label} sum must be 100, got ${s}`);
}

console.log('=== 1. Deep 184-Flop Exact L1 Lookup Tests ===');
const exactCases = [
  { cards: ['As', '3s', '2d'], expectedKey: 'A32-ssd' },
  { cards: ['Kc', 'Qd', 'Js'], expectedKey: 'KQJ-cds' },
  { cards: ['As', 'Ad', 'Ac'], expectedKey: 'AAA-sdc' },
  { cards: ['Js', 'Td', '8s'], expectedKey: 'JT8-sds' }
];
for (const tc of exactCases) {
  const canon = ai.canonicalizeFlop(tc.cards);
  assert.strictEqual(canon.key, tc.expectedKey);
  const raw = ai.lookupRawFlopChart(tc.cards);
  assert.strictEqual(raw.matchLevel, 'L1_EXACT');
  const ref = rawDeep.exactBoards[tc.expectedKey];
  assertDistClose(raw.srp.utg, ref.srp.utg, `${tc.expectedKey} srp.utg`);
  assertDistClose(raw.srp.btn, ref.srp.btn, `${tc.expectedKey} srp.btn`);
  assertDistClose(raw.bp3.sbVsBtn, ref.bp3.sbVsBtn, `${tc.expectedKey} bp3.sbVsBtn`);
  assertDistClose(raw.bp3.bbVsBtn, ref.bp3.bbVsBtn, `${tc.expectedKey} bp3.bbVsBtn`);
  console.log(`  PASS ${tc.cards.join(' ')} -> ${raw.key} (${raw.matchLevel})`);
}

console.log('\n=== 2. Non-184 Generalization (L2/L3) Tests ===');
for (const tc of [
  { cards: ['Kh', '7c', '2d'], expectedKey: 'K72-cds' },
  { cards: ['9h', '8h', '6s'], expectedKey: '986-ssd' },
  { cards: ['Qc', '4h', '4d'], expectedKey: 'Q44-csd' }
]) {
  const res = ai.getFlopRangeStrategy({ community: tc.cards, pos: 'BTN', isIP: true, isPFA: true, is3BetPot: false, activeOpps: 1, effStackBB: 100 });
  assert.strictEqual(res.key, tc.expectedKey);
  assert(Math.abs(sumDist(res.rangeDist) - 100) <= 0.05);
  console.log(`  PASS ${tc.cards.join(' ')} -> ${res.key} (${res.matchDesc}) | ${JSON.stringify(res.rangeDist)}`);
}

console.log('\n=== 3. Short-Stack 20/30/40BB Routing, sumTo100 Cleaning & BB Donk ===');
// Verify every single cleaned row in all 3 short-stack sheets sums strictly to 100 (including flaggedVerifyItems!)
for (const [sheetName, sheet] of Object.entries(ai.SHORT_SHEETS)) {
  assert.strictEqual(sheet.list.length, 49, `${sheetName} should have 49 boards`);
  for (const row of sheet.list) {
    for (const [k, v] of Object.entries(row)) {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const s = sumDist(v);
        assert(Math.abs(s - 100) <= 0.05, `${sheetName} #${row.id} ${k} sum=${s}`);
      }
    }
  }
}
console.log('  PASS All 49x3=147 short-stack rows (incl. 20bb #7/#47/#48 & 30bb #29) normalized cleanly to 100.00%');

const r20 = ai.getFlopRangeStrategy({ community: ['Ts', '5d', '2c'], pos: 'UTG', isIP: false, isPFA: true, effStackBB: 20 });
const r30 = ai.getFlopRangeStrategy({ community: ['As', 'Js', '6d'], pos: 'BTN', isIP: true, isPFA: true, effStackBB: 30 });
const r40 = ai.getFlopRangeStrategy({ community: ['9h', '3h', '2c'], pos: 'HJ', isIP: true, isPFA: true, effStackBB: 40 });
assert.strictEqual(r20.sheetName, 'utgVsBtn20bb');
assert.strictEqual(r30.sheetName, 'btnVsBb30bb');
assert.strictEqual(r40.sheetName, 'hjVsBb40bb');
assert('allin' in r20.rangeDist, '20bb sheet must expose allin sizing');
assert(Math.abs(sumDist(r20.rangeDist) - 100) <= 0.05);
assert(Math.abs(sumDist(r30.rangeDist) - 100) <= 0.05);
assert(Math.abs(sumDist(r40.rangeDist) - 100) <= 0.05);
console.log(`  PASS 20BB(${r20.matchDesc}): ${JSON.stringify(r20.rangeDist)}`);
console.log(`  PASS 30BB(${r30.matchDesc}): ${JSON.stringify(r30.rangeDist)}`);
console.log(`  PASS 40BB(${r40.matchDesc}): ${JSON.stringify(r40.rangeDist)}`);

const donk865 = ai.getFlopRangeStrategy({ community: ['8c', '6d', '5s'], pos: 'BB', isIP: false, isPFA: false, effStackBB: 35 });
assert.strictEqual(donk865.donkTriggered, true, '8c 6d 5s must trigger low-board BB Donk');
assert(donk865.rangeDist.b25 >= 12 && donk865.rangeDist.b25 <= 25, `Expected low-freq BB Donk, got ${donk865.rangeDist.b25}%`);
console.log(`  PASS BB Donk 8c 6d 5s @35BB: ${JSON.stringify(donk865.rangeDist)}`);

console.log('\n=== 4. Multiway Balancing Engine Tests ===');
const huFlop = ai.getFlopRangeStrategy({ community: ['Kc', 'Qd', 'Js'], pos: 'BTN', isIP: true, isPFA: true, activeOpps: 1, effStackBB: 100 });
const mw4Flop = ai.getFlopRangeStrategy({ community: ['Kc', 'Qd', 'Js'], pos: 'BTN', isIP: true, isPFA: true, activeOpps: 3, effStackBB: 100 });
const huBetPct = 100 - huFlop.rangeDist.chk;
const mw4BetPct = 100 - mw4Flop.rangeDist.chk;
assert(mw4BetPct < huBetPct * 0.55, `4-player C-bet (${mw4BetPct}%) must be much lower than HU (${huBetPct}%)`);
const mwClose = ai.analyzeMultiwaySpot({ activeOpps: 3, isIP: true, playersBehindToAct: 0, phase: 'flop' });
const mwSand = ai.analyzeMultiwaySpot({ activeOpps: 3, isIP: false, playersBehindToAct: 2, phase: 'flop' });
assert.strictEqual(mwClose.isClosingPosition, true);
assert.strictEqual(mwSand.isSandwiched, true);
assert(mwSand.callReqAdd > mwClose.callReqAdd, 'Sandwich position must tighten call threshold');
console.log(`  PASS HU C-bet=${huBetPct.toFixed(1)}% vs 4-Player C-bet=${mw4BetPct.toFixed(1)}% (scale=${ai.getMultiwayCbetScale(3)}) | Sandwich callReqAdd=+${mwSand.callReqAdd}`);

console.log('\n=== 5. Bluffing Engine Tests (b/(1+2b) & CallingStation Suppression) ===');
assert(Math.abs(ai.theoreticalBluffShare(0.33, 'river') - 0.1988) < 0.01);
assert(Math.abs(ai.theoreticalBluffShare(0.75, 'river') - 0.30) < 0.01);
assert(Math.abs(ai.theoreticalBluffShare(1.25, 'river') - 0.3571) < 0.01);
assert(Math.abs(ai.theoreticalBluffShare(1.50, 'river') - 0.375) < 0.01);
const riverBoardInfo = ai.analyzeBoardAndHand(['As', '5h'], ['Ks', '9s', '4s', '2d', '7c']);
const bluffBalanced = ai.evaluateLeadBluff({ phase: 'river', boardInfo: riverBoardInfo, exploitProfile: { stationScore: 0, nitScore: 0, maniacScore: 0, foldToBetEst: 0.43 } });
const bluffVsNit = ai.evaluateLeadBluff({ phase: 'river', boardInfo: riverBoardInfo, exploitProfile: { stationScore: 0, nitScore: 0.85, maniacScore: 0, foldToBetEst: 0.62 } });
const bluffVsStation = ai.evaluateLeadBluff({ phase: 'river', boardInfo: riverBoardInfo, exploitProfile: { stationScore: 0.85, nitScore: 0, maniacScore: 0, foldToBetEst: 0.25 } });
assert(bluffVsNit.bluffFreq > bluffBalanced.bluffFreq, 'NitRock should receive higher bluff frequency');
assert(bluffVsStation.bluffFreq <= 0.02, `CallingStation river pure air bluff must be ~0%, got ${bluffVsStation.bluffFreq}`);
console.log(`  PASS b/(1+2b): 33%->19.9%, 75%->30.0%, 125%->35.7%, 150%->37.5% | Bal:${(bluffBalanced.bluffFreq*100).toFixed(1)}% Nit:${(bluffVsNit.bluffFreq*100).toFixed(1)}% Station:${(bluffVsStation.bluffFreq*100).toFixed(1)}%`);

console.log('\n=== 6. Bluff-Catching Engine Tests (MDF + Unblocking Missed Draws + 500BB Moat) ===');
assert(Math.abs(ai.computeMDF(0.33).rawMdf - 0.752) < 0.01);
assert(Math.abs(ai.computeMDF(0.75).rawMdf - 0.571) < 0.01);
assert(Math.abs(ai.computeMDF(1.00).rawMdf - 0.500) < 0.01);
assert(Math.abs(ai.computeMDF(1.50).rawMdf - 0.400) < 0.01);
// Missed spade flush draw on river: Ks 9s 4c 2h 7d
const missedFlushRiver = ['Ks', '9s', '4c', '2h', '7d'];
const catchUnblocks = ai.analyzeBoardAndHand(['Qh', 'Qc'], missedFlushRiver); // no spade -> unblocks missed spade bluffs!
const catchBlocks = ai.analyzeBoardAndHand(['Qs', 'Qc'], missedFlushRiver);   // holds Qs -> blocks missed spade bluffs!
const scoreUnblocks = ai.scoreBluffCatcher(catchUnblocks, 'river');
const scoreBlocks = ai.scoreBluffCatcher(catchBlocks, 'river');
assert(scoreUnblocks.adj > scoreBlocks.adj, `Unblocking missed flush (${scoreUnblocks.adj}) must beat blocking (${scoreBlocks.adj})`);
console.log(`  PASS Missed-Flush Unblocker: QQ(no ♠) adj=${scoreUnblocks.adj > 0 ? '+' : ''}${scoreUnblocks.adj} vs QQ(with ♠) adj=${scoreBlocks.adj}`);

// 500BB Deep-Stack Moat vs NitRock Turn Check-Raise with 1 pair
const nitHeavyCatch = ai.evaluateBluffCatch({
  phase: 'turn', betRatio: 1.2, toCall: 14000, pot: 12000, bb: 200, chips: 86000, spr: 7.2, effStackBB: 500,
  isIP: true, facingRaise: true, realizedEq: 0.42,
  boardInfo: ai.analyzeBoardAndHand(['Ah', 'Kd'], ['Ks', '8c', '5d', '2h']),
  exploitProfile: { archetype: 'nit_rock', nitScore: 0.75, maniacScore: 0, stationScore: 0, callShift: 0.07 },
  oppActionLine: ['F:XC', 'T:XR'],
  usedRangeTracker: true
});
assert.strictEqual(nitHeavyCatch.deepOnePairFold, true, '500BB deep one-pair vs NitRock XR must trigger deepOnePairFold moat');
assert.strictEqual(nitHeavyCatch.shouldCall, false, '500BB ordinary top pair should fold vs NitRock giant XR');
console.log(`  PASS 500BB Moat vs NitRock XR: effCallEq=${nitHeavyCatch.effCallEq}, potOdds=${nitHeavyCatch.potOdds}, fold=${!nitHeavyCatch.shouldCall}`);

console.log('\n✅ ALL V2.5 5-TABLE + MULTIWAY + BLUFF + BLUFF-CATCH UNIT TESTS PASSED!');

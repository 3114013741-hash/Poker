'use strict';

const assert = require('assert');
const { performance } = require('perf_hooks');
const ai = require('../src/ai');
const roster = require('../public/roster');

function c(rank, suit) { return { rank, suit }; }

function sampleRate(N, fn) {
  let hits = 0;
  let totalMs = 0;
  for (let i = 0; i < N; i++) {
    const t0 = performance.now();
    const res = fn();
    totalMs += performance.now() - t0;
    if (res) hits++;
  }
  return { pct: (hits / N) * 100, avgMs: totalMs / N };
}

console.log('=== V4.1 Multi-Street Story, Board Ownership & Over-Check Fix Verification ===\n');

// ---------------------------------------------------------------------------
// Scenario 1: Big Open / 3-Bet colliding with 6s 4d 2c low board (Defender XR + Donk + AI Coach)
// ---------------------------------------------------------------------------
console.log('--- 1. Big Open / 3-Bet + 6♠4♦2♣ Low-Board Counter (AI + AI Coach) ---');
const lowBoard = [c(6, '♠'), c(4, '♦'), c(2, '♣')];
const bigOpenLog = [
  { phase: 'preflop', seatId: 1, pos: 'BTN', action: 'raise', raiseCount: 1, betBB: 4.0, betRatio: 2.5, isRaise: true, commLen: 0 },
  { phase: 'preflop', seatId: 0, pos: 'BB', action: 'call', raiseCount: 1, betBB: 4.0, betRatio: 0.7, isRaise: false, commLen: 0 }
];
const bigOpenCbetLog = bigOpenLog.concat([
  { phase: 'flop', seatId: 0, pos: 'BB', action: 'check', raiseCount: 1, betBB: 0, betRatio: 0, isRaise: false, commLen: 3 },
  { phase: 'flop', seatId: 1, pos: 'BTN', action: 'raise', raiseCount: 1, betBB: 4.0, betRatio: 0.50, isRaise: false, commLen: 3 }
]);

// 1a. Defender facing C-bet on 6-4-2: Sets/Two-Pair XR, OESD XR, Backdoor/Gutshot XR
const xrSet = sampleRate(80, () => {
  const d = ai.decideHoldemV2({
    phase: 'flop', community: lowBoard, holeCards: [c(4, '♠'), c(4, '♣')],
    toCall: 800, pot: 2400, bb: 200, chips: 18400, bet: 0, minRaise: 800,
    activeOpps: 1, pos: 'BB', isIP: false, isPFA: false, is3BetPot: false, preflopRaiseCount: 1,
    effStackBB: 96, heroId: 0, primaryOppId: 1, handActionLog: bigOpenCbetLog
  });
  return d.action === 'raise' || d.action === 'allin';
});
const xrOesd = sampleRate(150, () => {
  const d = ai.decideHoldemV2({
    phase: 'flop', community: lowBoard, holeCards: [c(7, '♠'), c(5, '♠')],
    toCall: 800, pot: 2400, bb: 200, chips: 18400, bet: 0, minRaise: 800,
    activeOpps: 1, pos: 'BB', isIP: false, isPFA: false, is3BetPot: false, preflopRaiseCount: 1,
    effStackBB: 96, heroId: 0, primaryOppId: 1, handActionLog: bigOpenCbetLog
  });
  return d.action === 'raise' || d.action === 'allin';
});
const xrBluffGut = sampleRate(200, () => {
  const d = ai.decideHoldemV2({
    phase: 'flop', community: lowBoard, holeCards: [c(14, '♠'), c(5, '♠')],
    toCall: 800, pot: 2400, bb: 200, chips: 18400, bet: 0, minRaise: 800,
    activeOpps: 1, pos: 'BB', isIP: false, isPFA: false, is3BetPot: false, preflopRaiseCount: 1,
    effStackBB: 96, heroId: 0, primaryOppId: 1, handActionLog: bigOpenCbetLog
  });
  return d.action === 'raise' || d.action === 'allin';
});

// 1b. Defender First-to-Act Low-Board Donk Bet (6♥4♥ two pair + 7♠5♠ draw)
const donkTwoPair = sampleRate(150, () => {
  const d = ai.decideHoldemV2({
    phase: 'flop', community: lowBoard, holeCards: [c(6, '♥'), c(4, '♥')],
    toCall: 0, pot: 1600, bb: 200, chips: 19200, bet: 0, minRaise: 200,
    activeOpps: 1, pos: 'BB', isIP: false, isPFA: false, is3BetPot: false, preflopRaiseCount: 1,
    effStackBB: 100, heroId: 0, primaryOppId: 1, handActionLog: bigOpenLog
  });
  return d.action === 'raise' || d.action === 'allin';
});
const donkDraw = sampleRate(150, () => {
  const d = ai.decideHoldemV2({
    phase: 'flop', community: lowBoard, holeCards: [c(7, '♠'), c(5, '♠')],
    toCall: 0, pot: 1600, bb: 200, chips: 19200, bet: 0, minRaise: 200,
    activeOpps: 1, pos: 'BB', isIP: false, isPFA: false, is3BetPot: false, preflopRaiseCount: 1,
    effStackBB: 100, heroId: 0, primaryOppId: 1, handActionLog: bigOpenLog
  });
  return d.action === 'raise' || d.action === 'allin';
});

assert(xrSet.pct >= 80, `Low-board set XR should be >=80%, got ${xrSet.pct.toFixed(1)}%`);
assert(xrOesd.pct >= 18, `Low-board OESD XR should be >=18%, got ${xrOesd.pct.toFixed(1)}%`);
assert(xrBluffGut.pct >= 10, `Low-board A5s gutshot+BDFD XR should be >=10%, got ${xrBluffGut.pct.toFixed(1)}%`);
assert(donkTwoPair.pct >= 45, `Low-board defender two-pair Donk should be >=45%, got ${donkTwoPair.pct.toFixed(1)}%`);
assert(donkDraw.pct >= 30, `Low-board defender OESD Donk should be >=30%, got ${donkDraw.pct.toFixed(1)}%`);

// 1c. AI Coach /api/gto-eval Page 1 & Page 2 on Big Open + 6♠4♦2♣
const coachLowBoard = ai.evaluateSpotForReviewV2({
  phase: 'flop', community: lowBoard, holeCards: [c(4, '♠'), c(4, '♣')],
  toCall: 800, pot: 2400, bb: 200, chips: 18400, bet: 0, minRaise: 800,
  activeOpps: 1, pos: 'BB', villainPos: 'BTN', isIP: false, isPFA: false, is3BetPot: false, preflopRaiseCount: 1,
  effStackBB: 96, heroId: 0, primaryOppId: 1, handActionLog: bigOpenCbetLog
});
assert(coachLowBoard.quickSummary && /AK\/AQ|高牌|落空/.test(coachLowBoard.quickSummary.villainGuess),
  `Coach Page 1 villainGuess should spot AK/AQ whiff on 6-4-2, got: ${coachLowBoard.quickSummary.villainGuess}`);
assert(coachLowBoard.fiveDimReview && coachLowBoard.fiveDimReview.storyAndCoherence && /防守方|暗三/.test(coachLowBoard.fiveDimReview.storyAndCoherence),
  `Coach Page 2 storyAndCoherence must describe defender low-board advantage, got: ${coachLowBoard.fiveDimReview.storyAndCoherence}`);
console.log(`  PASS XR Rates: Set=${xrSet.pct.toFixed(1)}% | OESD(75s)=${xrOesd.pct.toFixed(1)}% | Gutshot+BDFD(A5s)=${xrBluffGut.pct.toFixed(1)}%`);
console.log(`  PASS Donk Rates (6♠4♦2♣): TwoPair(64s)=${donkTwoPair.pct.toFixed(1)}% | OESD(75s)=${donkDraw.pct.toFixed(1)}%`);
console.log(`  PASS Coach Page 1 (${coachLowBoard.quickSummary.headline}):`);
console.log(`       公共牌: ${coachLowBoard.quickSummary.board}`);
console.log(`       我手牌: ${coachLowBoard.quickSummary.heroHand}`);
console.log(`       对手行动: ${coachLowBoard.quickSummary.villainAction}`);
console.log(`       猜他拿啥: ${coachLowBoard.quickSummary.villainGuess}`);
console.log(`       建议行动: ${coachLowBoard.quickSummary.action}`);

// ---------------------------------------------------------------------------
// Scenario 2: Capped PFA Flop Check -> OOP Turn Probe Bet
// ---------------------------------------------------------------------------
console.log('\n--- 2. Capped PFA Flop Check -> OOP Turn Probe Bet ---');
const turnBoardProbe = [c(13, '♠'), c(8, '♣'), c(4, '♦'), c(2, '♣')];
const flopXxLog = [
  { phase: 'preflop', seatId: 1, pos: 'BTN', action: 'raise', raiseCount: 1, betBB: 2.5, betRatio: 1.5, isRaise: true, commLen: 0 },
  { phase: 'preflop', seatId: 0, pos: 'BB', action: 'call', raiseCount: 1, betBB: 2.5, betRatio: 0.5, isRaise: false, commLen: 0 },
  { phase: 'flop', seatId: 0, pos: 'BB', action: 'check', raiseCount: 1, betBB: 0, betRatio: 0, isRaise: false, commLen: 3 },
  { phase: 'flop', seatId: 1, pos: 'BTN', action: 'check', raiseCount: 1, betBB: 0, betRatio: 0, isRaise: false, commLen: 3 }
];
const probeMed = sampleRate(150, () => {
  const d = ai.decideHoldemV2({
    phase: 'turn', community: turnBoardProbe, holeCards: [c(8, '♥'), c(7, '♦')],
    toCall: 0, pot: 1100, bb: 200, chips: 19500, bet: 0, minRaise: 200,
    activeOpps: 1, pos: 'BB', isIP: false, isPFA: false, is3BetPot: false, preflopRaiseCount: 1,
    effStackBB: 97, heroId: 0, primaryOppId: 1, handActionLog: flopXxLog, flopCheckedThrough: true
  });
  return d.action === 'raise' || d.action === 'allin';
});
const probeDraw = sampleRate(150, () => {
  const d = ai.decideHoldemV2({
    phase: 'turn', community: turnBoardProbe, holeCards: [c(6, '♣'), c(5, '♣')],
    toCall: 0, pot: 1100, bb: 200, chips: 19500, bet: 0, minRaise: 200,
    activeOpps: 1, pos: 'BB', isIP: false, isPFA: false, is3BetPot: false, preflopRaiseCount: 1,
    effStackBB: 97, heroId: 0, primaryOppId: 1, handActionLog: flopXxLog, flopCheckedThrough: true
  });
  return d.action === 'raise' || d.action === 'allin';
});
assert(probeMed.pct >= 45, `Turn Probe with middle pair should be >=45%, got ${probeMed.pct.toFixed(1)}%`);
assert(probeDraw.pct >= 55, `Turn Probe with flush draw should be >=55%, got ${probeDraw.pct.toFixed(1)}%`);
console.log(`  PASS Turn Probe Bet after Flop XX: MidPair(87o)=${probeMed.pct.toFixed(1)}% | FlushDraw(65c)=${probeDraw.pct.toFixed(1)}%`);

// ---------------------------------------------------------------------------
// Scenario 3: Flop XX -> IP Delayed C-Bet
// ---------------------------------------------------------------------------
console.log('\n--- 3. Flop XX -> IP Delayed C-Bet ---');
const turnBoardDelay = [c(13, '♠'), c(7, '♥'), c(2, '♦'), c(4, '♣')];
const delayLog = flopXxLog.concat([
  { phase: 'turn', seatId: 0, pos: 'BB', action: 'check', raiseCount: 1, betBB: 0, betRatio: 0, isRaise: false, commLen: 4 }
]);
const delayPair = sampleRate(150, () => {
  const d = ai.decideHoldemV2({
    phase: 'turn', community: turnBoardDelay, holeCards: [c(9, '♣'), c(9, '♦')],
    toCall: 0, pot: 1100, bb: 200, chips: 19500, bet: 0, minRaise: 200,
    activeOpps: 1, pos: 'BTN', isIP: true, isPFA: true, is3BetPot: false, preflopRaiseCount: 1,
    effStackBB: 97, heroId: 1, primaryOppId: 0, handActionLog: delayLog, flopCheckedThrough: true
  });
  return d.action === 'raise' || d.action === 'allin';
});
const delayDraw = sampleRate(150, () => {
  const d = ai.decideHoldemV2({
    phase: 'turn', community: turnBoardDelay, holeCards: [c(6, '♠'), c(5, '♠')],
    toCall: 0, pot: 1100, bb: 200, chips: 19500, bet: 0, minRaise: 200,
    activeOpps: 1, pos: 'BTN', isIP: true, isPFA: true, is3BetPot: false, preflopRaiseCount: 1,
    effStackBB: 97, heroId: 1, primaryOppId: 0, handActionLog: delayLog, flopCheckedThrough: true
  });
  return d.action === 'raise' || d.action === 'allin';
});
assert(delayPair.pct >= 45, `IP Delayed C-Bet with 99 should be >=45%, got ${delayPair.pct.toFixed(1)}%`);
assert(delayDraw.pct >= 55, `IP Delayed C-Bet with OESD should be >=55%, got ${delayDraw.pct.toFixed(1)}%`);
console.log(`  PASS IP Delayed C-Bet after Flop XX: MediumPair(99)=${delayPair.pct.toFixed(1)}% | OESD(65s)=${delayDraw.pct.toFixed(1)}%`);

// ---------------------------------------------------------------------------
// Scenario 4: Credible Story Guard (block incoherent overbet) + Coherent Multi-Street Barrel
// ---------------------------------------------------------------------------
console.log('\n--- 4. Credible Story Guard & Coherent Multi-Street Barrel ---');
const brickRiver = [c(14, '♠'), c(13, '♦'), c(7, '♣'), c(3, '♥'), c(2, '♣')];
const cappedHeroLog = [
  { phase: 'preflop', seatId: 1, pos: 'BTN', action: 'raise', raiseCount: 1, betBB: 3.0, betRatio: 2.0, isRaise: true, commLen: 0 },
  { phase: 'preflop', seatId: 0, pos: 'BB', action: 'call', raiseCount: 1, betBB: 3.0, betRatio: 0.6, isRaise: false, commLen: 0 },
  { phase: 'flop', seatId: 0, pos: 'BB', action: 'check', raiseCount: 1, betBB: 0, betRatio: 0, isRaise: false, commLen: 3 },
  { phase: 'flop', seatId: 1, pos: 'BTN', action: 'raise', raiseCount: 1, betBB: 3.0, betRatio: 0.5, isRaise: false, commLen: 3 },
  { phase: 'flop', seatId: 0, pos: 'BB', action: 'call', raiseCount: 1, betBB: 3.0, betRatio: 0.33, isRaise: false, commLen: 3 },
  { phase: 'turn', seatId: 0, pos: 'BB', action: 'check', raiseCount: 1, betBB: 0, betRatio: 0, isRaise: false, commLen: 4 },
  { phase: 'turn', seatId: 1, pos: 'BTN', action: 'check', raiseCount: 1, betBB: 0, betRatio: 0, isRaise: false, commLen: 4 }
];
const cappedRiverBluff = sampleRate(150, () => {
  const d = ai.decideHoldemV2({
    phase: 'river', community: brickRiver, holeCards: [c(6, '♠'), c(5, '♦')],
    toCall: 0, pot: 2400, bb: 200, chips: 18000, bet: 0, minRaise: 200,
    activeOpps: 1, pos: 'BB', isIP: false, isPFA: false, is3BetPot: false, preflopRaiseCount: 1,
    effStackBB: 90, heroId: 0, primaryOppId: 1, handActionLog: cappedHeroLog
  });
  return d.action === 'raise' || d.action === 'allin';
});
assert(cappedRiverBluff.pct <= 2.0, `Credible Story Guard must block incoherent capped brick-river air bluffs (<=2%), got ${cappedRiverBluff.pct.toFixed(1)}%`);

const coachGuarded = ai.evaluateSpotForReviewV2({
  phase: 'river', community: brickRiver, holeCards: [c(6, '♠'), c(5, '♦')],
  toCall: 0, pot: 2400, bb: 200, chips: 18000, bet: 0, minRaise: 200,
  activeOpps: 1, pos: 'BB', villainPos: 'BTN', isIP: false, isPFA: false, is3BetPot: false, preflopRaiseCount: 1,
  effStackBB: 90, heroId: 0, primaryOppId: 1, handActionLog: cappedHeroLog
});
assert(coachGuarded.storyReport && coachGuarded.storyReport.blockIncoherentOverbetBluff === true,
  'storyReport.blockIncoherentOverbetBluff must be true');
assert(/封顶|讲不通/.test(coachGuarded.quickSummary.action),
  `Coach Page 1 action must explain Credible Story Guard, got: ${coachGuarded.quickSummary.action}`);

// Coherent 2nd Barrel after 3-Bet + Flop C-Bet
const barrelBoard = [c(14, '♠'), c(13, '♦'), c(7, '♠'), c(3, '♥')];
const coherentLog = [
  { phase: 'preflop', seatId: 0, pos: 'SB', action: 'raise', raiseCount: 2, betBB: 10.0, betRatio: 3.0, isRaise: true, commLen: 0 },
  { phase: 'preflop', seatId: 1, pos: 'BTN', action: 'call', raiseCount: 2, betBB: 10.0, betRatio: 0.7, isRaise: false, commLen: 0 },
  { phase: 'flop', seatId: 0, pos: 'SB', action: 'raise', raiseCount: 2, betBB: 7.0, betRatio: 0.35, isRaise: false, commLen: 3 },
  { phase: 'flop', seatId: 1, pos: 'BTN', action: 'call', raiseCount: 2, betBB: 7.0, betRatio: 0.25, isRaise: false, commLen: 3 }
];
const coherentBarrel = sampleRate(150, () => {
  const d = ai.decideHoldemV2({
    phase: 'turn', community: barrelBoard, holeCards: [c(12, '♠'), c(11, '♠')],
    toCall: 0, pot: 6800, bb: 200, chips: 16600, bet: 0, minRaise: 200,
    activeOpps: 1, pos: 'SB', isIP: false, isPFA: true, is3BetPot: true, preflopRaiseCount: 2,
    effStackBB: 83, heroId: 0, primaryOppId: 1, handActionLog: coherentLog
  });
  return d.action === 'raise' || d.action === 'allin';
});
assert(coherentBarrel.pct >= 65, `Coherent 3-Bet + Flop C-Bet Turn 2nd barrel with QJs combo draw should be >=65%, got ${coherentBarrel.pct.toFixed(1)}%`);
console.log(`  PASS Credible Story Guard (capped BB air on A-K-7-3-2): bluff=${cappedRiverBluff.pct.toFixed(1)}% (<=2%!)`);
console.log(`  PASS Coherent 3BP Turn 2nd Barrel (SB QJs): barrel=${coherentBarrel.pct.toFixed(1)}% (>=65%!)`);

// ---------------------------------------------------------------------------
// Scenario 5: Limped Pot Fix + 18-Legend Parity & < 10 ms Latency
// ---------------------------------------------------------------------------
console.log('\n--- 5. Limped Pot Active Lead + 18-Legend Parity & Latency (<10ms) ---');
const limpedLead = sampleRate(150, () => {
  const d = ai.decideHoldemV2({
    phase: 'flop', community: [c(13, '♣'), c(7, '♦'), c(2, '♠')], holeCards: [c(13, '♠'), c(9, '♦')],
    toCall: 0, pot: 600, bb: 200, chips: 19800, bet: 0, minRaise: 200,
    activeOpps: 2, pos: 'BB', isIP: false, isPFA: false, is3BetPot: false, preflopRaiseCount: 0,
    effStackBB: 99, heroId: 0, primaryOppId: 1
  });
  return d.action === 'raise' || d.action === 'allin';
});
assert(limpedLead.pct >= 45, `Limped pot OOP Top Pair should lead >=45% (was ~2%!), got ${limpedLead.pct.toFixed(1)}%`);

const legends = roster.ROSTER || [];
assert.strictEqual(legends.length, 18, `Expected 18 legends, got ${legends.length}`);
let totalLatency = 0;
let calls = 0;
for (const leg of legends) {
  const t0 = performance.now();
  const dec = ai.decideHoldemV2({
    phase: 'turn', community: turnBoardProbe, holeCards: [c(13, '♥'), c(11, '♦')],
    toCall: 0, pot: 1800, bb: 200, chips: 19100, bet: 0, minRaise: 200,
    activeOpps: 1, pos: 'BTN', isIP: true, isPFA: true, is3BetPot: false, preflopRaiseCount: 1,
    effStackBB: 96, heroId: 1, primaryOppId: 0, personaId: leg.id, handActionLog: delayLog, flopCheckedThrough: true
  });
  totalLatency += performance.now() - t0;
  calls++;
  assert(dec && dec.action && dec.storyReport, `Legend ${leg.id} failed to produce valid decision with storyReport`);
}
const avgLegendMs = totalLatency / calls;
assert(avgLegendMs < 10.0, `Average latency ${avgLegendMs.toFixed(2)}ms exceeded 10ms budget`);
console.log(`  PASS Limped Pot OOP Top Pair lead=${limpedLead.pct.toFixed(1)}% (was ~2%!)`);
console.log(`  PASS All 18 Legends OK | Avg postflop latency=${avgLegendMs.toFixed(2)}ms (<10ms budget)`);
console.log('\n✅ ALL 5 V4.1 MULTI-STREET STORY & CHECK-RATE SCENARIO TESTS PASSED!');

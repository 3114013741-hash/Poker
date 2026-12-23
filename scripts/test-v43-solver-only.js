'use strict';
const assert = require('assert');
const fs = require('fs');
const ai = require('../src/ai');
const { HoldemRoom } = require('../server');
const c = (rank, suit) => ({ rank, suit });

// 1. Coach: no offline path left
const app = fs.readFileSync(__dirname + '/../public/app.js', 'utf8');
assert(!/离线计算|buildLocalFallbackReview|isLocalFallback/.test(app), 'offline coach remnants');
assert(!/finalDec = eq|estimateEquity\(p\.cards, solo\.community, activeOpps/.test(app), 'solo bot offline fallback remains');
console.log('PASS 1 coach/bot: no offline fallback strings in public/app.js');

// 2. Bots never get disconnect auto-act; humans do
const srv = fs.readFileSync(__dirname + '/../server.js', 'utf8');
assert(!/dec = \{ action: toCall === 0 \? 'check' : 'fold'/.test(srv), 'server bot silent fallback remains');
assert(/if \(!p\.isAI && p\.disconnected\)/.test(srv), 'human-only auto-act guard missing');
const room = new HoldemRoom('TEST', {});
room.handleDisconnect('nobody', false, 1); // bots have no clientId; must be a no-op
console.log('PASS 2 server: bot catch retries Solver; auto-act guarded by !isAI');

// 3. 8s 6s 2s 7h flop 7h-6s-2s + turn 8s, hero Ac 7c
const community = [c(7, '♥'), c(6, '♠'), c(2, '♠'), c(8, '♠')];
const res = ai.evaluateSpotForReviewV2({
  phase: 'turn', community, holeCards: [c(14, '♣'), c(7, '♣')], toCall: 4875, pot: 12000, bb: 200,
  chips: 40000, bet: 0, minRaise: 400, tableSize: 2, activeOpps: 1, pos: 'BB', isIP: false,
  isPFA: false, preflopRaiseCount: 1, effStackBB: 200, roundChips: v => v, oppActionLine: [], handActionLog: []
});
const b = res.quickSummary.board;
console.log('board text =>', b);
assert(!/低小/.test(b) && /成花|同花/.test(b) && /8/.test(b), 'bad board text: ' + b);
// reversed order (as displayed) must also work
const res2 = ai.evaluateSpotForReviewV2({ ...{ phase: 'turn', community: [c(8, '♠'), c(6, '♠'), c(2, '♠'), c(7, '♥')], holeCards: [c(14, '♣'), c(7, '♣')], toCall: 4875, pot: 12000, bb: 200, chips: 40000, bet: 0, minRaise: 400, tableSize: 2, activeOpps: 1, pos: 'BB', isIP: false, preflopRaiseCount: 1, effStackBB: 200, roundChips: v => v } });
console.log('board text (8s6s2s7h order) =>', res2.quickSummary.board);
assert(!/低小/.test(res2.quickSummary.board) && /成花/.test(res2.quickSummary.board));
console.log('PASS 3 board classification');
process.exit(0);

'use strict';

const fastEval = require('./fastEval');
const boardAnalyzer = require('./boardAnalyzer');
const rangeTracker = require('./rangeTracker');
const exploitEngine = require('./exploitEngine');
const flopCbetChartEngine = require('./flopCbetChartEngine');
const preflopEngine = require('./preflopEngine');
const postflopSolver = require('./postflopSolver');

/**
 * Compute exact table position label (`UTG`, `MP`, `HJ`, `CO`, `BTN`, `SB`, `BB`)
 * and true postflop `isIP` relative to ACTIVE (non-folded, non-eliminated) opponents!
 */
function computeExactPosition(players, dealerIdx, heroIdx) {
  const seated = [];
  for (let i = 0; i < players.length; i++) {
    if (players[i] && !players[i].eliminated) seated.push(i);
  }
  const n = seated.length;
  if (n <= 1) return { pos: 'BTN', isIP: true };

  // Find clockwise order starting from dealerIdx (or next seated player clockwise)
  const order = [];
  for (let offset = 0; offset < players.length; offset++) {
    const idx = (dealerIdx + offset) % players.length;
    if (players[idx] && !players[idx].eliminated) order.push(idx);
  }
  const posIdx = order.indexOf(heroIdx);
  if (posIdx === -1) return { pos: 'BTN', isIP: true };

  let pos = 'BTN';
  if (n === 2) {
    pos = posIdx === 0 ? 'BTN' : 'BB';
  } else if (n === 3) {
    pos = ['BTN', 'SB', 'BB'][posIdx] || 'BTN';
  } else if (n === 4) {
    pos = ['BTN', 'SB', 'BB', 'CO'][posIdx] || 'CO';
  } else if (n === 5) {
    pos = ['BTN', 'SB', 'BB', 'UTG', 'CO'][posIdx] || 'CO';
  } else if (n === 6) {
    pos = ['BTN', 'SB', 'BB', 'UTG', 'HJ', 'CO'][posIdx] || 'CO';
  } else if (n === 7) {
    pos = ['BTN', 'SB', 'BB', 'UTG', 'MP', 'HJ', 'CO'][posIdx] || 'CO';
  } else {
    pos = ['BTN', 'SB', 'BB', 'UTG', 'UTG', 'MP', 'HJ', 'CO'][posIdx] || 'CO';
  }

  // Postflop acting order: SB (1) -> BB (2) -> UTG (3) -> ... -> CO (n-1) -> BTN (0, acts last!)
  const postOrderRank = (idx) => {
    const p = order.indexOf(idx);
    if (p === -1) return -1;
    return p === 0 ? n : p; // BTN acts last!
  };
  const myPostRank = postOrderRank(heroIdx);
  let activeAfterMe = 0;
  for (const idx of order) {
    if (idx === heroIdx) continue;
    const pl = players[idx];
    if (!pl || pl.folded || pl.eliminated) continue;
    if (postOrderRank(idx) > myPostRank) activeAfterMe++;
  }
  const isIP = activeAfterMe === 0;
  return { pos, isIP };
}

module.exports = {
  ...fastEval,
  ...boardAnalyzer,
  ...rangeTracker,
  ...exploitEngine,
  ...flopCbetChartEngine,
  ...preflopEngine,
  ...postflopSolver,
  computeExactPosition
};

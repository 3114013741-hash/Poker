'use strict';

const fastEval = require('./fastEval');
const boardAnalyzer = require('./boardAnalyzer');
const rangeTracker = require('./rangeTracker');
const exploitEngine = require('./exploitEngine');
const flopCbetChartEngine = require('./flopCbetChartEngine');
const multiwayEngine = require('./multiwayEngine');
const bluffEngine = require('./bluffEngine');
const bluffCatchEngine = require('./bluffCatchEngine');
const preflopEngine = require('./preflopEngine');
const postflopSolver = require('./postflopSolver');
const personaEngine = require('./personaEngine');
const runItTwiceEngine = require('./runItTwiceEngine');
const thinkTime = require('./thinkTime');
const storyEngine = require('./storyEngine');
const turnRiverGameTree = require('./turnRiverGameTree');

/**
 * Compute exact table position label (`UTG`, `MP`, `HJ`, `CO`, `BTN`, `SB`, `BB`),
 * true postflop `isIP`, AND exact `playersBehindToAct` (number of active, non-folded,
 * non-all-in players acting after Hero on the current street — distinguishes Closing vs Sandwich!).
 */
function computeExactPosition(players, dealerIdx, heroIdx) {
  const order = [];
  for (let offset = 0; offset < players.length; offset++) {
    const idx = (dealerIdx + offset) % players.length;
    if (players[idx] && !players[idx].eliminated) order.push(idx);
  }
  const n = order.length;
  if (n <= 1) return { pos: 'BTN', isIP: true, playersBehindToAct: 0 };

  const posIdx = order.indexOf(heroIdx);
  if (posIdx === -1) return { pos: 'BTN', isIP: true, playersBehindToAct: 0 };

  let pos = 'BTN';
  if (n === 2) pos = posIdx === 0 ? 'BTN' : 'BB';
  else if (n === 3) pos = ['BTN', 'SB', 'BB'][posIdx] || 'BTN';
  else if (n === 4) pos = ['BTN', 'SB', 'BB', 'CO'][posIdx] || 'CO';
  else if (n === 5) pos = ['BTN', 'SB', 'BB', 'UTG', 'CO'][posIdx] || 'CO';
  else if (n === 6) pos = ['BTN', 'SB', 'BB', 'UTG', 'HJ', 'CO'][posIdx] || 'CO';
  else if (n === 7) pos = ['BTN', 'SB', 'BB', 'UTG', 'MP', 'HJ', 'CO'][posIdx] || 'CO';
  else if (n === 8) pos = ['BTN', 'SB', 'BB', 'UTG', 'UTG+1', 'MP', 'HJ', 'CO'][posIdx] || 'CO';
  else pos = ['BTN', 'SB', 'BB', 'UTG', 'UTG+1', 'MP', 'LJ', 'HJ', 'CO'][posIdx] || 'CO';

  // Postflop acting order: SB (1) -> BB (2) -> UTG (3) -> ... -> CO (n-1) -> BTN (0, acts last!)
  const postOrderRank = (idx) => {
    const p = order.indexOf(idx);
    if (p === -1) return -1;
    return p === 0 ? n : p;
  };
  const myPostRank = postOrderRank(heroIdx);
  let activeAfterMe = 0;
  let unactedBehind = 0;
  for (let k = 0; k < order.length; k++) {
    const idx = order[k];
    if (idx === heroIdx) continue;
    const pl = players[idx];
    if (!pl || pl.folded || pl.eliminated) continue;
    if (postOrderRank(idx) > myPostRank) {
      activeAfterMe++;
      if (!pl.allIn) unactedBehind++;
    }
  }
  return {
    pos,
    isIP: activeAfterMe === 0,
    playersBehindToAct: unactedBehind
  };
}

module.exports = {
  ...fastEval,
  ...boardAnalyzer,
  ...rangeTracker,
  ...exploitEngine,
  ...flopCbetChartEngine,
  ...multiwayEngine,
  ...bluffEngine,
  ...bluffCatchEngine,
  ...preflopEngine,
  ...postflopSolver,
  ...personaEngine,
  ...runItTwiceEngine,
  ...thinkTime,
  ...storyEngine,
  ...turnRiverGameTree,
  computeExactPosition
};

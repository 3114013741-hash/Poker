'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

/**
 * Loads the original Legacy V1 Hold'em AI functions directly from git HEAD (main / pre-V2 server.js)
 * or current server.js in an isolated VM context so our Headless Benchmark compares V2 against
 * the EXACT production Legacy V1 logic (zero drift, zero side effects).
 */
function loadLegacyV1Engine() {
  const { execSync } = require('child_process');
  let src;
  try {
    // Load exact unmodified Legacy V1 directly from backup-pre-ai-v2 tag (pre-V2 server.js)
    src = execSync('git show backup-pre-ai-v2:server.js', {
      cwd: path.resolve(__dirname, '..', '..'),
      maxBuffer: 20 * 1024 * 1024,
      encoding: 'utf8'
    });
  } catch (_) {
    try {
      src = execSync('git show origin/main:server.js', {
        cwd: path.resolve(__dirname, '..', '..'),
        maxBuffer: 20 * 1024 * 1024,
        encoding: 'utf8'
      });
    } catch (__) {
      src = fs.readFileSync(path.resolve(__dirname, '..', '..', 'server.js'), 'utf8');
    }
  }

  // Extract pure AI sections from legacy server.js:
  // 1. Constants & Hand evaluator (SUITS .. ROOM ENGINE)
  const i1 = src.indexOf("const SUITS = ['♠'");
  const i2 = src.indexOf('// ===================== ROOM ENGINE =====================');
  // 2. GTO Flop + MC + Board/Blockers + DecideUnifiedProEV + DynamicExploitProfile
  const i3 = src.indexOf('// ===================== SOLVER-GROUNDED GTO ENGINE');
  const i4 = src.indexOf('class PokerRoom {');
  // 3. V19 Preflop Matrix + V8 CFR solver
  const i5 = src.indexOf('function rankNumToCharV19');
  const i6 = src.indexOf('function initPreflopMatrixV19');

  const bundle = [
    src.slice(i1, i2),
    src.slice(i3, i4),
    'const PREFLOP_RANKS_V19 = ["A","K","Q","J","T","9","8","7","6","5","4","3","2"];',
    'const PREFLOP_POS_V19 = ["UTG","MP","CO","BTN","SB","BB"];',
    'const PREFLOP_STACKS_V19 = [100,50,25,15];',
    'const PREFLOP_SPOTS_V19 = ["RFI","vsOpen","vs3Bet","vs4Bet"];',
    src.slice(i5, i6),
    'const gtoPreflopMatrixV19 = buildPreflopMatrixV19();',
    `function lookupPreflopGtoV19(cards, position, stackBB, spot) {
      const hand = typeof cards === 'string' ? cards : canonicalHandKeyV19(cards);
      if (!hand) return null;
      const pos = PREFLOP_POS_V19.includes(position) ? position : 'BTN';
      const st = stackBB <= 18 ? 15 : (stackBB <= 35 ? 25 : (stackBB <= 70 ? 50 : 100));
      const sp = PREFLOP_SPOTS_V19.includes(spot) ? spot : 'RFI';
      const entry = gtoPreflopMatrixV19[hand + '|' + pos + '|' + st + '|' + sp];
      if (!entry) return null;
      return { hand, pos, stackBucket: st, spot: sp, mix: { fold: entry[0], call: entry[1], raise: entry[2], allin: entry[3] }, sizeBB: entry[4], strengthScore: entry[5] };
    }`,
    `function decideLegacyV1(ctx) {
      const mcEquity = (ctx.phase !== 'preflop' && ctx.community && ctx.community.length >= 3)
        ? computeBackendMonteCarloEquity(ctx.holeCards, ctx.community, ctx.activeOpps || 1, ctx.mcTrials || 200)
        : 0.5;
      const exProf = getDynamicExploitProfile(ctx.primaryOpp || null);
      const fullCtx = { ...ctx, equity: mcEquity, exProf };
      let dec = decideUnifiedProEV(fullCtx);
      // Replicate Legacy V1 preflop V19 matrix override from runAIDecision (L6681-L6726)
      if (!ctx.community || ctx.community.length === 0) {
        const stBB = Math.round(((ctx.chips || 0) + (ctx.bet || 0)) / Math.max(1, ctx.bb || 2));
        const spGuess = (ctx.preflopRaiseCount || 0) >= 2 ? 'vs3Bet' : ((ctx.toCall || 0) > (ctx.bb || 2) ? 'vsOpen' : 'RFI');
        const pfHit = lookupPreflopGtoV19(ctx.holeCards, ctx.pos || 'BTN', stBB, spGuess);
        if (pfHit && pfHit.mix) {
          const f = pfHit.mix;
          const totalW = (ctx.toCall > 0 ? (f.fold || 0) : 0) + (f.call || 0) + (f.raise || 0) + (f.allin || 0);
          if (totalW > 0) {
            let r = Math.random() * totalW;
            let picked = dec.action;
            if (ctx.toCall > 0 && r < (f.fold || 0)) picked = 'fold';
            else if ((r -= (ctx.toCall > 0 ? (f.fold || 0) : 0)) < (f.call || 0)) picked = ctx.toCall === 0 ? 'check' : 'call';
            else if ((r -= (f.call || 0)) < (f.raise || 0)) picked = 'raise';
            else picked = 'allin';
            const maxTotal = (ctx.bet || 0) + (ctx.chips || 0);
            const currentBet = (ctx.bet || 0) + (ctx.toCall || 0);
            const minLegal = currentBet + Math.max(ctx.minRaise || ctx.bb || 2, ctx.bb || 2);
            const fallbackRaise = Math.min(maxTotal, Math.max(minLegal, Math.round(currentBet + (ctx.pot || 2) * 0.66)));
            if (picked === 'raise' && ctx.chips > ctx.toCall + (ctx.minRaise || ctx.bb || 2) * 0.5) {
              dec = { ...dec, action: 'raise', raiseTo: dec.raiseTo > 0 ? dec.raiseTo : fallbackRaise };
            } else if (picked === 'allin' && ctx.chips > 0) {
              dec = { ...dec, action: 'allin', raiseTo: maxTotal };
            } else if (picked === 'fold' && ctx.toCall > 0) {
              dec = { ...dec, action: 'fold', raiseTo: 0 };
            } else {
              dec = { ...dec, action: ctx.toCall === 0 ? 'check' : 'call', raiseTo: 0 };
            }
          }
        }
      }
      return dec;
    }`,
    'module.exports = { decideLegacyV1, computeBackendMonteCarloEquity, getDynamicExploitProfile };'
  ].join('\n');

  const mod = { exports: {} };
  vm.runInNewContext(bundle, {
    module: mod,
    exports: mod.exports,
    crypto,
    Math,
    Set,
    Map,
    Array,
    Object,
    Number,
    String,
    Boolean,
    console
  });
  return mod.exports;
}

module.exports = { loadLegacyV1Engine };

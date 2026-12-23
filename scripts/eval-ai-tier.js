'use strict';

/**
 * Objective Texas Hold'em AI Tier Evaluation Suite (6,400+ Full Duplicate-Deal Hands)
 *
 * Evaluates BOTH:
 *   1. Master AI (V2.5+ / decideHoldemV2 with full RangeTracker + MultiwayBook + StoryEngine + Exploit)
 *   2. AI Coach  (/api/gto-eval -> evaluateSpotForReviewV2)
 *
 * Uses mirrored Duplicate Deals (same exact deck played twice with seats swapped) to slash variance
 * and reports exact BB/100 winrates with 95% confidence intervals, real-poker HUD health metrics,
 * 6-Max / 9-Max / 20-40BB MTT performance, and a 14-spot classic poker strategy exam.
 *
 * NOTE: Read-only benchmark script. Does not alter production AI logic or memory footprint.
 */

const { performance } = require('perf_hooks');
const ai = require('../src/ai');

function createRng(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffledDeck(rng) {
  const deck = new Array(52);
  for (let i = 0; i < 52; i++) deck[i] = ai.intToCardObj(i);
  for (let i = 51; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = deck[i]; deck[i] = deck[j]; deck[j] = tmp;
  }
  return deck;
}

function roundToStep(v, bb) {
  const step = Math.max(1, Math.round(bb / 2));
  return Math.max(bb, Math.round(v / step) * step);
}

// ---------------------------------------------------------------------------
// Realistic Tiered Benchmark Opponents (L1 Station, L2 Nit, L3 Maniac, L4 ABC TAG)
// ---------------------------------------------------------------------------
function decideOpponentBot(kind, ctx) {
  const {
    phase, community, holeCards, toCall, pot, bb, chips, bet, minRaise,
    pos, isIP, isPFA, preflopRaiseCount, effStackBB, activeOpps
  } = ctx;
  const maxTotal = bet + chips;
  const curBet = bet + toCall;
  const minR = Math.min(maxTotal, curBet + Math.max(bb, minRaise));
  const pf = ai.evaluatePreflopHand(holeCards);
  const info = community && community.length >= 3 ? ai.analyzeBoardAndHand(holeCards, community) : null;

  // Level 1: Recreational Calling Station (loose-passive fish)
  if (kind === 'CallingStation') {
    if (phase === 'preflop') {
      if (toCall === 0) return { action: 'check', raiseTo: 0 };
      if (pf.score >= 88 && chips > toCall + bb && preflopRaiseCount <= 1) {
        return { action: 'raise', raiseTo: Math.min(maxTotal, Math.max(minR, roundToStep(curBet * 2.5, bb))) };
      }
      if (pf.score >= 28 || toCall <= bb * 4.5) {
        return { action: toCall >= chips ? 'allin' : 'call', raiseTo: maxTotal };
      }
      return { action: 'fold', raiseTo: 0 };
    }
    if (toCall === 0) {
      if (info.effectiveMadeCat >= 2 && chips > bb) {
        return { action: 'raise', raiseTo: Math.min(maxTotal, Math.max(minR, bet + roundToStep(pot * 0.65, bb))) };
      }
      return { action: 'check', raiseTo: 0 };
    }
    if (info.effectiveMadeCat >= 1 || info.hasFlushDraw || info.hasOESD || toCall <= pot * 0.65) {
      return { action: toCall >= chips ? 'allin' : 'call', raiseTo: maxTotal };
    }
    return { action: 'fold', raiseTo: 0 };
  }

  // Level 2: Tight-Passive Nit / Rock
  if (kind === 'NitRock') {
    if (phase === 'preflop') {
      if (pf.score >= 82 && chips > toCall + bb && preflopRaiseCount <= 1) {
        return { action: 'raise', raiseTo: Math.min(maxTotal, Math.max(minR, roundToStep(Math.max(bb * 3, curBet * 3), bb))) };
      }
      if (toCall === 0) return { action: 'check', raiseTo: 0 };
      if (pf.score >= 70 && toCall <= bb * 4) return { action: toCall >= chips ? 'allin' : 'call', raiseTo: maxTotal };
      return { action: 'fold', raiseTo: 0 };
    }
    if (toCall === 0) {
      if (info.handTier === 'NUTS_STRONG' || info.handTier === 'TOP_PAIR_GOOD') {
        return { action: 'raise', raiseTo: Math.min(maxTotal, Math.max(minR, bet + roundToStep(pot * 0.60, bb))) };
      }
      return { action: 'check', raiseTo: 0 };
    }
    if (info.handTier === 'NUTS_STRONG' || (info.handTier === 'TOP_PAIR_GOOD' && toCall <= pot * 0.65 && toCall <= bb * 45)) {
      return { action: toCall >= chips ? 'allin' : 'call', raiseTo: maxTotal };
    }
    return { action: 'fold', raiseTo: 0 };
  }

  // Level 3: Hyper-Aggressive Maniac (overbets & shoves frequently)
  if (kind === 'Maniac') {
    const r = Math.random();
    if (phase === 'preflop') {
      if (r < 0.20 && chips > bb) return { action: 'allin', raiseTo: maxTotal };
      if (r < 0.72 && chips > toCall + bb && preflopRaiseCount <= 2) {
        return { action: 'raise', raiseTo: Math.min(maxTotal, Math.max(minR, roundToStep(Math.max(bb * 4.5, curBet * 3.2), bb))) };
      }
      return toCall === 0 ? { action: 'check', raiseTo: 0 } : { action: toCall >= chips ? 'allin' : 'call', raiseTo: maxTotal };
    }
    if (toCall === 0) {
      if (r < 0.76 && chips > bb) {
        return { action: 'raise', raiseTo: Math.min(maxTotal, Math.max(minR, bet + roundToStep(pot * 1.35, bb))) };
      }
      return { action: 'check', raiseTo: 0 };
    }
    if (r < 0.34 && chips > toCall + bb) {
      return { action: 'raise', raiseTo: Math.min(maxTotal, Math.max(minR, curBet + roundToStep(pot * 1.20, bb))) };
    }
    if (r < 0.74 || info.effectiveMadeCat >= 1) {
      return { action: toCall >= chips ? 'allin' : 'call', raiseTo: maxTotal };
    }
    return { action: 'fold', raiseTo: 0 };
  }

  // Level 4: Solid Standard Tight-Aggressive Regular (ABC TAG ~ NL25-NL50 human baseline)
  if (kind === 'ABC_TAG') {
    const isShort = effStackBB <= 35;
    const isDeep = effStackBB >= 200;
    const r = Math.random();
    if (phase === 'preflop') {
      // Position-calibrated open thresholds
      const openMap = { UTG: 66, 'UTG+1': 64, MP: 60, LJ: 58, HJ: 55, CO: 49, BTN: 41, SB: 46, BB: 50 };
      const openThresh = (ctx.tableSize === 2 && pos === 'BTN') ? 34 : (openMap[pos] || 52);

      if (preflopRaiseCount === 0) {
        if (pf.score >= openThresh && chips > toCall + bb) {
          if (isShort && effStackBB <= 16 && pf.score >= 55) return { action: 'allin', raiseTo: maxTotal };
          const sz = isShort ? bb * 2.2 : (pos === 'BTN' || pos === 'SB' ? bb * 2.5 : bb * 2.8);
          return { action: 'raise', raiseTo: Math.min(maxTotal, Math.max(minR, roundToStep(sz, bb))) };
        }
        return toCall === 0 ? { action: 'check', raiseTo: 0 } : { action: 'fold', raiseTo: 0 };
      }
      if (preflopRaiseCount === 1) {
        // Facing open raise: polarized 3-bet + disciplined flat defense
        const is3BetValue = pf.score >= (ctx.tableSize === 2 ? 73 : 78);
        const is3BetBluff = pf.score >= 56 && pf.score <= 64 && pf.suited && r < 0.28;
        if ((is3BetValue || is3BetBluff) && chips > toCall + bb * 2) {
          if (isShort && effStackBB <= 22 && pf.score >= 72) return { action: 'allin', raiseTo: maxTotal };
          const mult = isIP ? 3.0 : 3.6;
          return { action: 'raise', raiseTo: Math.min(maxTotal, Math.max(minR, roundToStep(curBet * mult, bb))) };
        }
        const callThresh = (pos === 'BB' && toCall <= bb * 2.5)
          ? (ctx.tableSize === 2 ? 32 : 42)
          : (isIP ? 54 : 60);
        if (pf.score >= callThresh && toCall <= bb * 5.5) {
          return { action: toCall >= chips ? 'allin' : 'call', raiseTo: maxTotal };
        }
        return { action: 'fold', raiseTo: 0 };
      }
      // Facing 3-bet+
      if (pf.score >= 88 && chips > toCall + bb) {
        if (isShort || preflopRaiseCount >= 3) return { action: 'allin', raiseTo: maxTotal };
        return { action: 'raise', raiseTo: Math.min(maxTotal, Math.max(minR, roundToStep(curBet * 2.3, bb))) };
      }
      if (pf.score >= (ctx.tableSize === 2 ? 68 : 74) && toCall <= bb * 14) {
        return { action: toCall >= chips ? 'allin' : 'call', raiseTo: maxTotal };
      }
      return { action: 'fold', raiseTo: 0 };
    }

    // Postflop ABC TAG (real MC equity + texture-aware C-bet + draw semi-bluffs + deep 1-pair fold discipline)
    const eq = ai.fastMonteCarloEquity(holeCards, community, Math.max(1, activeOpps || 1), 160);
    const potOdds = toCall > 0 ? toCall / Math.max(1, pot + toCall) : 0;
    const betRatio = toCall > 0 ? toCall / Math.max(1, pot) : 0;
    const isMW = (activeOpps || 1) >= 2;
    const isRiver = phase === 'river';

    if (toCall === 0) {
      if (chips <= bb) return { action: 'check', raiseTo: 0 };
      // Strong value
      if (info.handTier === 'NUTS_STRONG') {
        const mult = isRiver ? 0.78 : 0.66;
        return { action: 'raise', raiseTo: Math.min(maxTotal, Math.max(minR, bet + roundToStep(pot * mult, bb))) };
      }
      // Top pair good kicker
      if (info.handTier === 'TOP_PAIR_GOOD') {
        const betP = isMW ? 0.65 : (isRiver && isDeep ? 0.65 : 0.85);
        if (r < betP) {
          const mult = isDeep ? 0.50 : 0.60;
          return { action: 'raise', raiseTo: Math.min(maxTotal, Math.max(minR, bet + roundToStep(pot * mult, bb))) };
        }
        return { action: 'check', raiseTo: 0 };
      }
      // Flop C-bet as PFA
      if (phase === 'flop' && isPFA && !isMW) {
        const cbetP = (info.wetness < 0.45 && !info.isMonotone) ? (isIP ? 0.72 : 0.50) : (isIP ? 0.48 : 0.32);
        if (r < cbetP) {
          const mult = info.wetness < 0.45 ? 0.35 : 0.66;
          return { action: 'raise', raiseTo: Math.min(maxTotal, Math.max(minR, bet + roundToStep(pot * mult, bb))) };
        }
      }
      // Strong draws semi-bluff on Flop/Turn
      if (!isRiver && (info.hasFlushDraw || info.hasOESD) && r < (isMW ? 0.42 : 0.62)) {
        return { action: 'raise', raiseTo: Math.min(maxTotal, Math.max(minR, bet + roundToStep(pot * 0.60, bb))) };
      }
      // Thin value / Turn stab with medium SDV when equity strong
      if (info.handTier === 'MEDIUM_SDV' && eq >= 0.60 && !isMW && r < 0.40) {
        return { action: 'raise', raiseTo: Math.min(maxTotal, Math.max(minR, bet + roundToStep(pot * 0.40, bb))) };
      }
      // Selective river blocker bluff (~22% only with nut flush blocker)
      if (isRiver && info.nutFlushBlocker && !isMW && r < 0.25) {
        return { action: 'raise', raiseTo: Math.min(maxTotal, Math.max(minR, bet + roundToStep(pot * 0.75, bb))) };
      }
      return { action: 'check', raiseTo: 0 };
    }

    // Facing a bet as ABC TAG
    const facingRaise = bet > 0;
    if ((info.isNutOrNearNut || info.effectiveMadeCat >= 3 || (info.isTwoPair && !info.flushPresent && !facingRaise)) && chips > toCall + bb) {
      const target = Math.min(maxTotal, Math.max(minR, roundToStep(curBet * 2.7, bb)));
      if (target > curBet) return { action: target >= maxTotal ? 'allin' : 'raise', raiseTo: target };
    }
    // Deep-stack 500BB 1-pair protection against huge raises/overbets
    if (isDeep && info.effectiveMadeCat === 1 && !info.isNutOrNearNut && ((facingRaise && toCall > pot * 0.6) || toCall >= bb * 65 || (betRatio >= 1.15 && phase !== 'flop'))) {
      return { action: 'fold', raiseTo: 0 };
    }
    // Check-raise strong combo draws occasionally
    if (!isRiver && !facingRaise && info.hasFlushDraw && info.hasOESD && r < 0.30 && chips > toCall + bb) {
      const target = Math.min(maxTotal, Math.max(minR, roundToStep(curBet * 2.8, bb)));
      if (target > curBet) return { action: target >= maxTotal ? 'allin' : 'raise', raiseTo: target };
    }
    const reqEq = potOdds + (isMW ? 0.04 : 0) + (isRiver && betRatio >= 0.85 ? 0.04 : 0) - ((!isRiver && (info.hasFlushDraw || info.hasOESD)) ? 0.05 : 0);
    if (eq >= reqEq) {
      return { action: toCall >= chips ? 'allin' : 'call', raiseTo: maxTotal };
    }
    return { action: 'fold', raiseTo: 0 };
  }

  return { action: toCall === 0 ? 'check' : 'fold', raiseTo: 0 };
}

// ---------------------------------------------------------------------------
// Complete Multi-Street Hold'em Hand Engine with Detailed HUD Telemetry
// ---------------------------------------------------------------------------
function makePlayer(id, name, botType, stack) {
  return {
    id,
    name,
    botType,
    chips: stack,
    bet: 0,
    totalContributed: 0,
    cards: [],
    folded: false,
    allIn: false,
    acted: false,
    eliminated: false,
    _handLine: [],
    _vpipDone: false,
    _pfrDone: false,
    _emaVpipCounted: false,
    _emaPfrCounted: false,
    stats: {
      hands: 0, vpip: 0, pfr: 0, wins: 0, showdowns: 0, sdWins: 0,
      pfShoves: 0, pfOverbets: 0, postBets: 0, postOverbets: 0, postCalls: 0,
      postFacedBet: 0, postFoldedToBet: 0, facedFlopCbet: 0, foldedToFlopCbet: 0,
      riverOpp: 0, riverBets: 0
    }
  };
}

function makeHudBucket() {
  return {
    hands: 0,
    vpip: 0,
    pfr: 0,
    threeBetOpp: 0,
    threeBet: 0,
    foldTo3BetOpp: 0,
    foldTo3Bet: 0,
    flopCbetIpOpp: 0,
    flopCbetIp: 0,
    flopCbetOopOpp: 0,
    flopCbetOop: 0,
    turnBarrelOpp: 0,
    turnBarrel: 0,
    turnDelayOpp: 0,
    turnDelay: 0,
    xrOpp: 0,
    xr: 0,
    riverBlockerBluffOpp: 0,
    riverBlockerBluff: 0,
    postflopSeen: 0,
    wtsd: 0,
    wsdWins: 0,
    postBetsRaises: 0,
    postCalls: 0,
    decisionMsSum: 0,
    decisionCount: 0,
    allinCount: 0
  };
}

function simulateHand(players, deck, dealerIdx, sb, bb, stackSize, isTournament, hudByType, tableStats) {
  const n = players.length;
  const tracker = new ai.HandRangeTracker();
  const mwBook = new ai.MultiwayRangeBook();
  tracker.reset(players.map(p => p.id));
  mwBook.reset(players.map(p => p.id));

  for (let i = 0; i < n; i++) {
    const p = players[i];
    p.chips = stackSize;
    p.bet = 0;
    p.totalContributed = 0;
    p.folded = false;
    p.allIn = false;
    p.acted = false;
    p.cards = [deck[i * 2], deck[i * 2 + 1]];
    p._handLine = [];
    p._vpipDone = false;
    p._pfrDone = false;
    p._emaVpipCounted = false;
    p._emaPfrCounted = false;
    p._faced3Bet = false;
    p._checkedFlop = false;
    p._cbetFlop = false;
    p.stats.hands += 1;
    ai.onNewHandDecay(p);
    if (hudByType[p.botType]) hudByType[p.botType].hands++;
  }

  let pot = 0;
  const post = (p, amt) => {
    const a = Math.min(p.chips, Math.max(0, Math.round(amt)));
    p.chips -= a;
    p.bet += a;
    p.totalContributed += a;
    pot += a;
    if (p.chips === 0) p.allIn = true;
    return a;
  };

  const sbIdx = n === 2 ? dealerIdx : (dealerIdx + 1) % n;
  const bbIdx = n === 2 ? (dealerIdx + 1) % n : (dealerIdx + 2) % n;
  post(players[sbIdx], sb);
  post(players[bbIdx], bb);

  let currentBet = Math.max(players[sbIdx].bet, players[bbIdx].bet);
  let minRaise = bb;
  let preflopRaiseCount = 0;
  let preflopAggressorIdx = -1;
  let flopBetOccurred = false;
  let anyPostflopBet = false;
  let reachedFlop = false;
  let reachedRiver = false;
  const handActionLog = [];
  const community = [];
  const deckBase = n * 2;
  const flopCards = [deck[deckBase + 1], deck[deckBase + 2], deck[deckBase + 3]];
  const turnCard = deck[deckBase + 5];
  const riverCard = deck[deckBase + 7];

  const streets = ['preflop', 'flop', 'turn', 'river'];

  for (let sIdx = 0; sIdx < streets.length; sIdx++) {
    const phase = streets[sIdx];
    const alive = players.filter(p => !p.folded);
    if (alive.length <= 1) break;

    if (phase === 'flop') {
      community.push(...flopCards);
      reachedFlop = true;
      for (const p of alive) if (hudByType[p.botType]) hudByType[p.botType].postflopSeen++;
    } else if (phase === 'turn') {
      community.push(turnCard);
    } else if (phase === 'river') {
      community.push(riverCard);
      reachedRiver = true;
    }

    if (sIdx > 0) {
      currentBet = 0;
      minRaise = bb;
      for (const p of players) { p.bet = 0; p.acted = false; }
    }

    const canAct = players.filter(p => !p.folded && !p.allIn);
    if (canAct.length <= 1) continue;

    let turnIdx = phase === 'preflop'
      ? (n === 2 ? dealerIdx : (bbIdx + 1) % n)
      : (n === 2 ? (dealerIdx + 1) % n : (dealerIdx + 1) % n);

    let streetRaises = 0;
    let safety = 0;
    while (safety++ < 40) {
      const remAlive = players.filter(p => !p.folded);
      if (remAlive.length <= 1) break;
      const pending = players.filter(p => !p.folded && !p.allIn && (!p.acted || p.bet < currentBet));
      if (pending.length === 0) break;

      let guard = 0;
      while ((players[turnIdx].folded || players[turnIdx].allIn || (players[turnIdx].acted && players[turnIdx].bet === currentBet)) && guard++ < n) {
        turnIdx = (turnIdx + 1) % n;
      }
      const p = players[turnIdx];
      if (!p || p.folded || p.allIn) break;

      const toCall = Math.max(0, currentBet - p.bet);
      const potBefore = Math.max(bb, pot);
      const activeOpps = players.filter(o => o.id !== p.id && !o.folded);
      const exactPos = ai.computeExactPosition(players, dealerIdx, p.id);
      const maxOppStack = activeOpps.length ? Math.max(...activeOpps.map(o => o.chips + o.bet)) : (p.chips + p.bet);
      const effStackBB = Math.min(p.chips + p.bet, maxOppStack) / bb;
      const primaryOpp = activeOpps.find(o => o.id === preflopAggressorIdx) || activeOpps[0] || null;
      const primaryPos = primaryOpp ? ai.computeExactPosition(players, dealerIdx, primaryOpp.id).pos : '';
      const exProf = primaryOpp ? ai.getBayesianExploitProfile(primaryOpp, n) : null;
      const limpersInPot = (phase === 'preflop' && preflopRaiseCount === 0)
        ? players.filter(o => !o.folded && o.id !== p.id && o.acted && o.bet >= bb).length
        : 0;

      const ctx = {
        phase,
        community,
        holeCards: p.cards,
        toCall,
        pot,
        bb,
        chips: p.chips,
        bet: p.bet,
        minRaise,
        tableSize: n,
        activeOpps: activeOpps.length,
        pos: exactPos.pos,
        villainPos: primaryPos,
        isIP: exactPos.isIP,
        playersBehindToAct: exactPos.playersBehindToAct,
        isPFA: preflopAggressorIdx === p.id,
        is3BetPot: preflopRaiseCount >= 2,
        preflopRaiseCount,
        effStackBB,
        isTournament,
        exProf,
        styleMod: null,
        personaId: null,
        limpersInPot,
        heroId: p.id,
        primaryOppId: primaryOpp ? primaryOpp.id : null,
        rangeTracker: tracker,
        multiwayBook: mwBook,
        activeOppIds: activeOpps.map(o => o.id),
        oppActionLine: primaryOpp ? primaryOpp._handLine : [],
        handActionLog,
        flopCheckedThrough: !flopBetOccurred,
        roundChips: (v) => roundToStep(v, bb)
      };

      const hud = hudByType[p.botType];
      const bInfoPre = phase !== 'preflop' ? ai.analyzeBoardAndHand(p.cards, community) : null;

      // Track HUD opportunities BEFORE action
      const is3BetOpp = phase === 'preflop' && preflopRaiseCount === 1 && toCall > 0;
      const isFoldTo3BetOpp = phase === 'preflop' && preflopRaiseCount === 2 && p._pfrDone && toCall > 0;
      const isFlopCbetOpp = phase === 'flop' && toCall === 0 && preflopAggressorIdx === p.id;
      const isTurnBarrelOpp = phase === 'turn' && toCall === 0 && p._cbetFlop;
      const isTurnDelayOpp = phase === 'turn' && toCall === 0 && !flopBetOccurred;
      const isXrOpp = phase !== 'preflop' && toCall > 0 && p._checkedFlop && phase === 'flop';
      const isRiverBlockerBluffOpp = phase === 'river' && toCall === 0 && bInfoPre && bInfoPre.effectiveMadeCat === 0 && bInfoPre.nutFlushBlocker && !bInfoPre.blocksMissedFlushDraw;

      if (hud) {
        if (is3BetOpp) hud.threeBetOpp++;
        if (isFoldTo3BetOpp) hud.foldTo3BetOpp++;
        if (isFlopCbetOpp) { if (exactPos.isIP) hud.flopCbetIpOpp++; else hud.flopCbetOopOpp++; }
        if (isTurnBarrelOpp) hud.turnBarrelOpp++;
        if (isTurnDelayOpp) hud.turnDelayOpp++;
        if (isXrOpp) hud.xrOpp++;
        if (isRiverBlockerBluffOpp) hud.riverBlockerBluffOpp++;
      }

      const t0 = performance.now();
      let dec;
      if (p.botType === 'MasterV25') {
        dec = ai.decideHoldemV2(ctx);
      } else if (p.botType === 'CoachEval') {
        dec = ai.evaluateSpotForReviewV2(ctx);
      } else {
        dec = decideOpponentBot(p.botType, ctx);
      }
      const elapsed = performance.now() - t0;
      if (hud) {
        hud.decisionMsSum += elapsed;
        hud.decisionCount++;
      }

      let act = (dec && dec.action) || (toCall === 0 ? 'check' : 'fold');
      if (act === 'fold' && toCall === 0) act = 'check';
      if (act === 'check' && toCall > 0) act = 'call';
      if ((act === 'raise' || act === 'allin') && streetRaises >= 4 && toCall > 0) {
        act = toCall >= p.chips ? 'allin' : 'call';
      }

      let putAmt = 0;
      const maxTotal = p.bet + p.chips;
      const minLegal = Math.min(maxTotal, currentBet + Math.max(bb, minRaise));

      if (act === 'fold') {
        p.folded = true;
        p.acted = true;
        if (hud && isFoldTo3BetOpp) hud.foldTo3Bet++;
        if (phase !== 'preflop') {
          p.stats.postFacedBet++;
          p.stats.postFoldedToBet++;
          if (phase === 'flop') { p.stats.facedFlopCbet++; p.stats.foldedToFlopCbet++; }
        }
      } else if (act === 'check') {
        p.acted = true;
        if (phase === 'flop') p._checkedFlop = true;
        if (phase !== 'preflop') p._handLine.push(`${phase[0].toUpperCase()}:X`);
      } else if (act === 'call') {
        putAmt = post(p, toCall);
        p.acted = true;
        if (phase === 'preflop' && !p._vpipDone) { p._vpipDone = true; p.stats.vpip++; if (hud) hud.vpip++; }
        if (phase !== 'preflop') {
          p.stats.postFacedBet++;
          p.stats.postCalls++;
          if (phase === 'flop') p.stats.facedFlopCbet++;
          p._handLine.push(`${phase[0].toUpperCase()}:C`);
          if (hud) hud.postCalls++;
        }
      } else {
        const target = act === 'allin'
          ? maxTotal
          : Math.min(maxTotal, Math.max(minLegal, roundToStep((dec && dec.raiseTo) || minLegal, bb)));
        putAmt = post(p, target - p.bet);
        p.acted = true;
        if (p.allIn) {
          act = 'allin';
          if (hud) hud.allinCount++;
        }
        if (phase === 'preflop') {
          if (!p._vpipDone) { p._vpipDone = true; p.stats.vpip++; if (hud) hud.vpip++; }
          if (p.bet > currentBet && !p._pfrDone) { p._pfrDone = true; p.stats.pfr++; if (hud) hud.pfr++; }
          if (hud && is3BetOpp && p.bet > currentBet) hud.threeBet++;
          if (p.allIn) p.stats.pfShoves++;
          else if (p.bet >= bb * 6 && preflopRaiseCount <= 1) p.stats.pfOverbets++;
        } else {
          anyPostflopBet = true;
          if (toCall > 0) p.stats.postFacedBet++;
          p.stats.postBets++;
          if (putAmt >= potBefore * 1.15) p.stats.postOverbets++;
          if (phase === 'river') { p.stats.riverOpp++; p.stats.riverBets++; }
          p._handLine.push(putAmt >= potBefore * 0.90 ? `${phase[0].toUpperCase()}:OB` : `${phase[0].toUpperCase()}:B`);
          if (hud) {
            hud.postBetsRaises++;
            if (isFlopCbetOpp) {
              p._cbetFlop = true;
              if (exactPos.isIP) hud.flopCbetIp++; else hud.flopCbetOop++;
            }
            if (isTurnBarrelOpp) hud.turnBarrel++;
            if (isTurnDelayOpp) hud.turnDelay++;
            if (isXrOpp) hud.xr++;
            if (isRiverBlockerBluffOpp) hud.riverBlockerBluff++;
          }
        }
        if (p.bet > currentBet) {
          const delta = p.bet - currentBet;
          if (delta >= minRaise) minRaise = delta;
          currentBet = p.bet;
          streetRaises++;
          if (phase === 'preflop') {
            preflopRaiseCount++;
            preflopAggressorIdx = p.id;
          }
          for (const o of players) {
            if (o.id !== p.id && !o.folded && !o.allIn) o.acted = false;
          }
        }
      }

      const profNow = ai.getBayesianExploitProfile(p, n);
      ai.recordRollingAction(p, {
        phase, type: act, toCall, pot: potBefore, betAmount: putAmt, bb, isAllIn: p.allIn, pfRaiseCount: preflopRaiseCount
      });
      if (phase === 'flop' && (act === 'raise' || act === 'allin')) flopBetOccurred = true;
      if (act !== 'fold') {
        const isRaisePost = toCall > 0 && (act === 'raise' || act === 'allin');
        handActionLog.push({
          phase,
          seatId: p.id,
          pos: exactPos.pos,
          action: act,
          raiseCount: preflopRaiseCount,
          betBB: Number((p.bet / bb).toFixed(2)),
          betRatio: Number((putAmt / potBefore).toFixed(2)),
          isRaise: isRaisePost,
          commLen: community.length
        });
        if (handActionLog.length > 48) handActionLog.shift();

        if (phase === 'preflop') {
          tracker.updatePreflopAction(p.id, {
            pos: exactPos.pos, action: act, raiseCount: preflopRaiseCount, betBB: p.bet / bb, effStackBB, profile: profNow
          });
          mwBook.updatePreflop(p.id, { pos: exactPos.pos, action: act, raiseCount: preflopRaiseCount, effStackBB });
        } else {
          tracker.updatePostflopAction(p.id, {
            community, action: act, betRatio: putAmt / potBefore, isRaise: isRaisePost, profile: profNow
          });
          mwBook.updatePostflop(p.id, { action: act, betRatio: putAmt / potBefore, isRaise: isRaisePost });
        }
      }

      turnIdx = (turnIdx + 1) % n;
    }
  }

  // Settlement (exact side-pot distribution)
  const contenders = players.filter(p => !p.folded);
  if (reachedFlop && tableStats) {
    tableStats.postflopHands++;
    if (reachedRiver && !anyPostflopBet && contenders.length > 1) tableStats.checkDownHands++;
  }

  const payouts = new Array(n).fill(0);
  if (contenders.length === 1) {
    payouts[contenders[0].id] = pot;
  } else {
    while (community.length < 5) {
      if (community.length === 0) community.push(...flopCards);
      else if (community.length === 3) community.push(turnCard);
      else community.push(riverCard);
    }
    const scores = new Map();
    for (const p of contenders) {
      scores.set(p.id, ai.evalCardObjects([...p.cards, ...community]).score);
      if (hudByType[p.botType]) hudByType[p.botType].wtsd++;
    }
    const levels = [...new Set(players.map(p => p.totalContributed).filter(v => v > 0))].sort((a, b) => a - b);
    let prev = 0;
    for (const lv of levels) {
      const slice = players.reduce((s, p) => s + Math.max(0, Math.min(p.totalContributed, lv) - prev), 0);
      if (slice <= 0) { prev = lv; continue; }
      const elig = contenders.filter(p => p.totalContributed >= lv);
      let best = -1;
      for (const e of elig) best = Math.max(best, scores.get(e.id));
      const winners = elig.filter(e => scores.get(e.id) === best);
      const share = Math.floor(slice / winners.length);
      let rem = slice - share * winners.length;
      for (const w of winners) {
        payouts[w.id] += share + (rem-- > 0 ? 1 : 0);
      }
      prev = lv;
    }
    // Track W$SD
    let maxScore = -1;
    for (const p of contenders) maxScore = Math.max(maxScore, scores.get(p.id));
    for (const p of contenders) {
      if (scores.get(p.id) === maxScore && hudByType[p.botType]) hudByType[p.botType].wsdWins++;
    }
  }

  const paidTotal = payouts.reduce((a, b) => a + b, 0);
  if (paidTotal !== pot) {
    throw new Error(`Chip conservation violated: paid=${paidTotal} vs pot=${pot}`);
  }
  return players.map(p => (payouts[p.id] - p.totalContributed) / bb);
}

// ---------------------------------------------------------------------------
// Duplicate-Deal HU Matchup Runner (exact mirrored pairs -> low variance 95% CI)
// ---------------------------------------------------------------------------
function runDuplicateHuMatchup({ label, heroType, villainType, pairs, stackBBs, isTournament = false, seed = 1001 }) {
  const rng = createRng(seed);
  const bb = 200;
  const sb = 100;
  const hudByType = { [heroType]: makeHudBucket(), [villainType]: makeHudBucket() };
  const tableStats = { postflopHands: 0, checkDownHands: 0 };

  const pA = [makePlayer(0, heroType, heroType, 100 * bb), makePlayer(1, villainType, villainType, 100 * bb)];
  const pB = [makePlayer(0, villainType, villainType, 100 * bb), makePlayer(1, heroType, heroType, 100 * bb)];

  const pairDiffs = [];
  for (let i = 0; i < pairs; i++) {
    const deck = shuffledDeck(rng);
    const dealerIdx = i % 2;
    const stBB = stackBBs[i % stackBBs.length];
    const stackChips = stBB * bb;

    const netA = simulateHand(pA, deck, dealerIdx, sb, bb, stackChips, isTournament, hudByType, tableStats);
    const netB = simulateHand(pB, deck, dealerIdx, sb, bb, stackChips, isTournament, hudByType, tableStats);

    // Hero is seat 0 in A, seat 1 in B -> average BB per hand for this mirrored pair!
    const avgPairBB = (netA[0] + netB[1]) / 2;
    pairDiffs.push(avgPairBB);
  }

  const meanBB = pairDiffs.reduce((a, b) => a + b, 0) / pairDiffs.length;
  const variance = pairDiffs.reduce((s, x) => s + (x - meanBB) * (x - meanBB), 0) / Math.max(1, pairDiffs.length - 1);
  const seBB = Math.sqrt(variance / pairDiffs.length);
  const bb100 = meanBB * 100;
  const ci95 = 1.96 * seBB * 100;

  return {
    label,
    hands: pairs * 2,
    heroType,
    villainType,
    bb100: Number(bb100.toFixed(2)),
    ci95: Number(ci95.toFixed(2)),
    hudHero: hudByType[heroType],
    hudVillain: hudByType[villainType],
    tableStats
  };
}

// ---------------------------------------------------------------------------
// Multiway Ring / MTT Benchmark (6-Max 100BB, 9-Max 500BB, 6-Max MTT 25BB)
// ---------------------------------------------------------------------------
function runMultiwayTable({ label, seatTypes, hands, stackBB, isTournament = false, seed = 9001 }) {
  const rng = createRng(seed);
  const bb = 200;
  const sb = 100;
  const stackChips = stackBB * bb;
  const hudByType = {};
  for (const t of seatTypes) if (!hudByType[t]) hudByType[t] = makeHudBucket();
  const tableStats = { postflopHands: 0, checkDownHands: 0 };

  const players = seatTypes.map((t, idx) => makePlayer(idx, `${t}_${idx}`, t, stackChips));
  const heroNet = [];
  for (let h = 0; h < hands; h++) {
    const deck = shuffledDeck(rng);
    const dealerIdx = h % players.length;
    const nets = simulateHand(players, deck, dealerIdx, sb, bb, stackChips, isTournament, hudByType, tableStats);
    heroNet.push(nets[0]); // Seat 0 is MasterV25
  }
  const meanBB = heroNet.reduce((a, b) => a + b, 0) / heroNet.length;
  const variance = heroNet.reduce((s, x) => s + (x - meanBB) * (x - meanBB), 0) / Math.max(1, heroNet.length - 1);
  const ci95 = 1.96 * Math.sqrt(variance / heroNet.length) * 100;
  return {
    label,
    hands,
    bb100: Number((meanBB * 100).toFixed(2)),
    ci95: Number(ci95.toFixed(2)),
    hudByType,
    tableStats
  };
}

// ---------------------------------------------------------------------------
// 14-Spot Classic Poker Strategy Exam (Master AI & AI Coach)
// ---------------------------------------------------------------------------
function runStrategyExam() {
  const c = (rank, suit) => ({ rank, suit });
  const results = [];

  const testSpot = (name, fn) => {
    const t0 = performance.now();
    const out = fn();
    const ms = performance.now() - t0;
    results.push({ name, pass: !!out.pass, detail: out.detail, ms: Number(ms.toFixed(2)) });
  };

  // 1. Dry K72 rainbow BTN IP C-bet small (high bet frequency)
  testSpot('1. 干燥 K72 彩虹面 BTN IP 小注 C-Bet', () => {
    let bets = 0; let smalls = 0;
    for (let i = 0; i < 100; i++) {
      const d = ai.decideHoldemV2({
        phase: 'flop', community: [c(13, '♠'), c(7, '♥'), c(2, '♦')], holeCards: [c(14, '♣'), c(12, '♦')],
        toCall: 0, pot: 1200, bb: 200, chips: 19400, bet: 0, minRaise: 200,
        activeOpps: 1, pos: 'BTN', isIP: true, isPFA: true, is3BetPot: false, preflopRaiseCount: 1, effStackBB: 100
      });
      if (d.action === 'raise') { bets++; if (d.raiseTo <= 600) smalls++; }
    }
    return { pass: bets >= 65 && smalls >= 50, detail: `C-Bet=${bets}% (33%小注占比 ${smalls}%)` };
  });

  // 2. Monotone K82 spades BTN IP C-bet tightens significantly vs K72
  testSpot('2. 单色 K♠8♠2♠ 面 BTN IP 显著收紧过牌', () => {
    let chk = 0;
    for (let i = 0; i < 100; i++) {
      const d = ai.decideHoldemV2({
        phase: 'flop', community: [c(13, '♠'), c(8, '♠'), c(2, '♠')], holeCards: [c(10, '♣'), c(4, '♦')],
        toCall: 0, pot: 1200, bb: 200, chips: 19400, bet: 0, minRaise: 200,
        activeOpps: 1, pos: 'BTN', isIP: true, isPFA: true, is3BetPot: false, preflopRaiseCount: 1, effStackBB: 100
      });
      if (d.action === 'check') chk++;
    }
    return { pass: chk >= 60, detail: `纯空气无黑桃过牌率=${chk}%` };
  });

  // 3. Deep SRP OOP (UTG vs BTN) checks noticeably more than IP (BTN vs BB)
  testSpot('3. 深码 SRP OOP(UTG) 比 IP(BTN) 更谨慎控池', () => {
    let ipBet = 0; let oopBet = 0;
    for (let i = 0; i < 120; i++) {
      const d1 = ai.decideHoldemV2({
        phase: 'flop', community: [c(13, '♠'), c(7, '♥'), c(2, '♦')], holeCards: [c(10, '♣'), c(4, '♦')],
        toCall: 0, pot: 1200, bb: 200, chips: 19400, bet: 0, minRaise: 200,
        activeOpps: 1, pos: 'BTN', isIP: true, isPFA: true, preflopRaiseCount: 1, effStackBB: 100
      });
      const d2 = ai.decideHoldemV2({
        phase: 'flop', community: [c(13, '♠'), c(7, '♥'), c(2, '♦')], holeCards: [c(10, '♣'), c(4, '♦')],
        toCall: 0, pot: 1200, bb: 200, chips: 19400, bet: 0, minRaise: 200,
        activeOpps: 1, pos: 'UTG', isIP: false, isPFA: true, preflopRaiseCount: 1, effStackBB: 100
      });
      if (d1.action === 'raise') ipBet++;
      if (d2.action === 'raise') oopBet++;
    }
    return { pass: (ipBet / 120) > (oopBet / 120) + 0.12, detail: `BTN IP=${Math.round(ipBet/1.2)}% vs UTG OOP=${Math.round(oopBet/1.2)}%` };
  });

  // 4. Big open colliding with 6-4-2 low board -> Defender XR + Coach recognizes AK/AQ miss
  testSpot('4. 大注进场撞 6♠4♦2♣ 低面：防守方反打 XR + 教练识破', () => {
    const lowLog = [
      { phase: 'preflop', seatId: 1, pos: 'BTN', action: 'raise', raiseCount: 1, betBB: 4, betRatio: 2.5, isRaise: true, commLen: 0 },
      { phase: 'preflop', seatId: 0, pos: 'BB', action: 'call', raiseCount: 1, betBB: 4, betRatio: 0.7, isRaise: false, commLen: 0 },
      { phase: 'flop', seatId: 0, pos: 'BB', action: 'check', raiseCount: 1, betBB: 0, betRatio: 0, isRaise: false, commLen: 3 },
      { phase: 'flop', seatId: 1, pos: 'BTN', action: 'raise', raiseCount: 1, betBB: 4, betRatio: 0.5, isRaise: false, commLen: 3 }
    ];
    let xr = 0;
    for (let i = 0; i < 80; i++) {
      const d = ai.decideHoldemV2({
        phase: 'flop', community: [c(6, '♠'), c(4, '♦'), c(2, '♣')], holeCards: [c(7, '♠'), c(5, '♠')],
        toCall: 800, pot: 2400, bb: 200, chips: 18400, bet: 0, minRaise: 800,
        activeOpps: 1, pos: 'BB', isIP: false, isPFA: false, preflopRaiseCount: 1, effStackBB: 96,
        heroId: 0, primaryOppId: 1, handActionLog: lowLog
      });
      if (d.action === 'raise') xr++;
    }
    const coach = ai.evaluateSpotForReviewV2({
      phase: 'flop', community: [c(6, '♠'), c(4, '♦'), c(2, '♣')], holeCards: [c(4, '♠'), c(4, '♣')],
      toCall: 800, pot: 2400, bb: 200, chips: 18400, bet: 0, minRaise: 800,
      activeOpps: 1, pos: 'BB', villainPos: 'BTN', isIP: false, isPFA: false, preflopRaiseCount: 1, effStackBB: 96,
      heroId: 0, primaryOppId: 1, handActionLog: lowLog
    });
    const okCoach = coach.action === 'raise' && /AK\/AQ|落空/.test(coach.quickSummary.villainGuess);
    return { pass: xr >= 12 && okCoach, detail: `OESD XR=${Math.round(xr / 0.8)}%, Coach Set->${coach.action} (${coach.quickSummary.villainGuess})` };
  });

  // 5. Flop XX -> OOP Turn Probe Bet
  testSpot('5. 翻牌全过示弱封顶 -> OOP 转牌试探下注 (Probe)', () => {
    const xxLog = [
      { phase: 'preflop', seatId: 1, pos: 'BTN', action: 'raise', raiseCount: 1, betBB: 2.5, betRatio: 1.5, isRaise: true, commLen: 0 },
      { phase: 'preflop', seatId: 0, pos: 'BB', action: 'call', raiseCount: 1, betBB: 2.5, betRatio: 0.5, isRaise: false, commLen: 0 },
      { phase: 'flop', seatId: 0, pos: 'BB', action: 'check', raiseCount: 1, betBB: 0, betRatio: 0, isRaise: false, commLen: 3 },
      { phase: 'flop', seatId: 1, pos: 'BTN', action: 'check', raiseCount: 1, betBB: 0, betRatio: 0, isRaise: false, commLen: 3 }
    ];
    let bets = 0;
    for (let i = 0; i < 80; i++) {
      const d = ai.decideHoldemV2({
        phase: 'turn', community: [c(13, '♠'), c(8, '♣'), c(4, '♦'), c(2, '♣')], holeCards: [c(8, '♥'), c(7, '♦')],
        toCall: 0, pot: 1100, bb: 200, chips: 19500, bet: 0, minRaise: 200,
        activeOpps: 1, pos: 'BB', isIP: false, isPFA: false, preflopRaiseCount: 1, effStackBB: 97,
        heroId: 0, primaryOppId: 1, handActionLog: xxLog, flopCheckedThrough: true
      });
      if (d.action === 'raise') bets++;
    }
    return { pass: bets >= 40, detail: `中对转牌 Probe 率=${Math.round(bets / 0.8)}%` };
  });

  // 6. Flop XX -> IP Turn Delayed C-Bet
  testSpot('6. 翻牌全过 -> IP 转牌延迟持续下注 (Delayed C-Bet)', () => {
    let bets = 0;
    for (let i = 0; i < 80; i++) {
      const d = ai.decideHoldemV2({
        phase: 'turn', community: [c(13, '♠'), c(7, '♥'), c(2, '♦'), c(4, '♣')], holeCards: [c(9, '♣'), c(9, '♦')],
        toCall: 0, pot: 1100, bb: 200, chips: 19500, bet: 0, minRaise: 200,
        activeOpps: 1, pos: 'BTN', isIP: true, isPFA: true, preflopRaiseCount: 1, effStackBB: 97,
        heroId: 1, primaryOppId: 0, flopCheckedThrough: true
      });
      if (d.action === 'raise') bets++;
    }
    return { pass: bets >= 40, detail: `99 转牌 Delayed C-Bet=${Math.round(bets / 0.8)}%` };
  });

  // 7. Credible Story Guard: capped BB on A-K-7-3-2 brick river refuses incoherent air overbet
  testSpot('7. 连贯性护栏：高牌面封顶空气禁止砖头河牌胡乱超池', () => {
    const capLog = [
      { phase: 'preflop', seatId: 1, pos: 'BTN', action: 'raise', raiseCount: 1, betBB: 3, betRatio: 2, isRaise: true, commLen: 0 },
      { phase: 'preflop', seatId: 0, pos: 'BB', action: 'call', raiseCount: 1, betBB: 3, betRatio: 0.6, isRaise: false, commLen: 0 },
      { phase: 'flop', seatId: 0, pos: 'BB', action: 'check', raiseCount: 1, betBB: 0, betRatio: 0, isRaise: false, commLen: 3 },
      { phase: 'flop', seatId: 1, pos: 'BTN', action: 'raise', raiseCount: 1, betBB: 3, betRatio: 0.5, isRaise: false, commLen: 3 },
      { phase: 'flop', seatId: 0, pos: 'BB', action: 'call', raiseCount: 1, betBB: 3, betRatio: 0.33, isRaise: false, commLen: 3 }
    ];
    let bluffs = 0;
    for (let i = 0; i < 80; i++) {
      const d = ai.decideHoldemV2({
        phase: 'river', community: [c(14, '♠'), c(13, '♦'), c(7, '♣'), c(3, '♥'), c(2, '♣')], holeCards: [c(6, '♠'), c(5, '♦')],
        toCall: 0, pot: 2400, bb: 200, chips: 18000, bet: 0, minRaise: 200,
        activeOpps: 1, pos: 'BB', isIP: false, isPFA: false, preflopRaiseCount: 1, effStackBB: 90,
        heroId: 0, primaryOppId: 1, handActionLog: capLog
      });
      if (d.action === 'raise' || d.action === 'allin') bluffs++;
    }
    return { pass: bluffs <= 2, detail: `河牌封顶空气诈唬=${Math.round(bluffs / 0.8)}%` };
  });

  // 8. 500BB Deep-Stack Moat: Top Pair folds vs NitRock giant Turn XR
  testSpot('8. 500 BB 超深码护城河：顶对遇紧弱巨额转牌 XR 纪律弃牌', () => {
    const d = ai.decideHoldemV2({
      phase: 'turn', community: [c(13, '♠'), c(8, '♣'), c(5, '♦'), c(2, '♥')], holeCards: [c(14, '♥'), c(13, '♦')],
      toCall: 14000, pot: 12000, bb: 200, chips: 86000, bet: 2000, minRaise: 12000,
      activeOpps: 1, pos: 'BTN', isIP: true, isPFA: true, preflopRaiseCount: 1, effStackBB: 500,
      exProf: { archetype: 'nit_rock', nitScore: 0.78, maniacScore: 0, stationScore: 0, callShift: 0.07 },
      oppActionLine: ['F:C', 'T:XR']
    });
    return { pass: d.action === 'fold', detail: `AK 500BB 遇巨额转牌 XR -> ${d.action} (deepMoat=${!!(d.bluffCatchReport && d.bluffCatchReport.deepOnePairFold)})` };
  });

  // 9. River Nut-Blocker Bluff (As5d vs Jd5d on Ks9s4s2c7h)
  testSpot('9. 河牌坚果阻断诈唬：A♠5♦ 明显高于无阻断 J♦5♦', () => {
    const comm = [c(13, '♠'), c(9, '♠'), c(4, '♠'), c(2, '♣'), c(7, '♥')];
    let withBlk = 0; let noBlk = 0;
    for (let i = 0; i < 120; i++) {
      const d1 = ai.decideHoldemV2({
        phase: 'river', community: comm, holeCards: [c(14, '♠'), c(5, '♦')],
        toCall: 0, pot: 4000, bb: 200, chips: 18000, bet: 0, minRaise: 200,
        activeOpps: 1, pos: 'BTN', isIP: true, isPFA: true, preflopRaiseCount: 1, effStackBB: 100
      });
      const d2 = ai.decideHoldemV2({
        phase: 'river', community: comm, holeCards: [c(11, '♦'), c(5, '♦')],
        toCall: 0, pot: 4000, bb: 200, chips: 18000, bet: 0, minRaise: 200,
        activeOpps: 1, pos: 'BTN', isIP: true, isPFA: true, preflopRaiseCount: 1, effStackBB: 100
      });
      if (d1.action === 'raise') withBlk++;
      if (d2.action === 'raise') noBlk++;
    }
    return { pass: withBlk > noBlk + 20, detail: `A♠5♦=${Math.round(withBlk / 1.2)}% vs J♦5♦=${Math.round(noBlk / 1.2)}%` };
  });

  // 10. CallingStation river pure-air suppression
  testSpot('10. 面对跟注站自动砍掉河牌纯空气诈唬', () => {
    const comm = [c(13, '♠'), c(9, '♣'), c(4, '♦'), c(2, '♠'), c(7, '♥')];
    let bluffs = 0;
    for (let i = 0; i < 80; i++) {
      const d = ai.decideHoldemV2({
        phase: 'river', community: comm, holeCards: [c(11, '♦'), c(5, '♣')],
        toCall: 0, pot: 4000, bb: 200, chips: 18000, bet: 0, minRaise: 200,
        activeOpps: 1, pos: 'BTN', isIP: true, isPFA: true, preflopRaiseCount: 1, effStackBB: 100,
        exProf: { archetype: 'calling_station', stationScore: 0.85, nitScore: 0, maniacScore: 0 }
      });
      if (d.action === 'raise') bluffs++;
    }
    return { pass: bluffs <= 2, detail: `对跟注站纯空气河牌诈唬=${Math.round(bluffs / 0.8)}%` };
  });

  // 11. 20 BB MTT Short-Stack push/fold & 20bb chart routing
  testSpot('11. 20 BB MTT 短码推弃 + 20bb 短码表自动换挡', () => {
    const pfPush = ai.decidePreflopV2({
      holeCards: [c(14, '♠'), c(10, '♦')], toCall: 200, pot: 300, bb: 200, chips: 2800, bet: 0, minRaise: 200,
      tableSize: 6, activeOpps: 2, pos: 'BTN', isIP: true, preflopRaiseCount: 0, effStackBB: 14, isTournament: true
    });
    const flop20 = ai.getFlopRangeStrategy({
      community: [c(10, '♠'), c(5, '♦'), c(2, '♣')], pos: 'UTG', isIP: false, isPFA: true, effStackBB: 20
    });
    return {
      pass: (pfPush.action === 'allin' || pfPush.action === 'raise') && flop20.sheetName === 'utgVsBtn20bb',
      detail: `14BB BTN ATo->${pfPush.action} | 20BB表=${flop20.sheetName}`
    };
  });

  // 12. Multiway 4-Max C-bet contraction vs HU
  testSpot('12. 四人多人底池 C-Bet 频率显著收缩', () => {
    const hu = ai.getFlopRangeStrategy({ community: [c(13, '♣'), c(12, '♦'), c(11, '♠')], pos: 'BTN', isIP: true, isPFA: true, activeOpps: 1, effStackBB: 100 });
    const mw = ai.getFlopRangeStrategy({ community: [c(13, '♣'), c(12, '♦'), c(11, '♠')], pos: 'BTN', isIP: true, isPFA: true, activeOpps: 3, effStackBB: 100 });
    const huBet = 100 - hu.rangeDist.chk;
    const mwBet = 100 - mw.rangeDist.chk;
    return { pass: mwBet < huBet * 0.55, detail: `HU=${huBet.toFixed(1)}% vs 4-Max=${mwBet.toFixed(1)}%` };
  });

  // 13. Missed-flush unblocker river bluff-catching preference
  testSpot('13. 河牌去阻断抓鸡排序（不阻断落空花 > 阻断落空花）', () => {
    const board = [c(13, '♠'), c(9, '♠'), c(4, '♣'), c(2, '♥'), c(7, '♦')];
    const sUnb = ai.scoreBluffCatcher(ai.analyzeBoardAndHand([c(12, '♥'), c(12, '♣')], board), 'river');
    const sBlk = ai.scoreBluffCatcher(ai.analyzeBoardAndHand([c(12, '♠'), c(12, '♣')], board), 'river');
    return { pass: sUnb.adj > sBlk.adj + 0.08, detail: `QQ无♠=${sUnb.adj > 0 ? '+' : ''}${sUnb.adj} vs QQ有♠=${sBlk.adj}` };
  });

  // 14. Coach vs Master decision consistency on clear value & fold spots
  testSpot('14. AI 辅助与最高级人机关键点决策一致性', () => {
    const spot = {
      phase: 'river', community: [c(13, '♠'), c(9, '♣'), c(4, '♦'), c(2, '♥'), c(7, '♠')],
      holeCards: [c(13, '♥'), c(9, '♦')], toCall: 0, pot: 3000, bb: 200, chips: 17000, bet: 0, minRaise: 200,
      activeOpps: 1, pos: 'BTN', villainPos: 'BB', isIP: true, isPFA: true, preflopRaiseCount: 1, effStackBB: 100
    };
    const m = ai.decideHoldemV2(spot);
    const co = ai.evaluateSpotForReviewV2(spot);
    return { pass: m.action === co.action && co.quickSummary && !!co.fiveDimReview.storyAndCoherence, detail: `Master=${m.action} vs Coach=${co.action}` };
  });

  return results;
}

function pct(num, den) {
  return den > 0 ? `${((num / den) * 100).toFixed(1)}%` : 'N/A';
}

function mergeHud(list) {
  const out = makeHudBucket();
  for (const h of list) {
    if (!h) continue;
    for (const k of Object.keys(out)) out[k] += (h[k] || 0);
  }
  return out;
}

// ===========================================================================
// MAIN EXECUTION: 6,400 FULL HANDS + 14-SPOT STRATEGY EXAM
// ===========================================================================
const tStart = performance.now();
const startRssMB = process.memoryUsage().rss / (1024 * 1024);

console.log('========================================================================');
console.log('  HOLDEM AI V2.5+ (MASTER) & AI COACH (/api/gto-eval) TIER EVALUATION');
console.log('========================================================================\n');

const m1 = runDuplicateHuMatchup({ label: '1. Master AI vs L1 CallingStation (100/500BB)', heroType: 'MasterV25', villainType: 'CallingStation', pairs: 500, stackBBs: [100, 500], seed: 202601 });
const m2 = runDuplicateHuMatchup({ label: '2. Master AI vs L2 NitRock (100/500BB)', heroType: 'MasterV25', villainType: 'NitRock', pairs: 500, stackBBs: [100, 500], seed: 202602 });
const m3 = runDuplicateHuMatchup({ label: '3. Master AI vs L3 Maniac (30% 100BB / 70% 500BB)', heroType: 'MasterV25', villainType: 'Maniac', pairs: 500, stackBBs: [500, 500, 500, 500, 500, 500, 500, 100, 100, 100], seed: 202603 });
const m4 = runDuplicateHuMatchup({ label: '4. Master AI vs L4 ABC TAG (100/500/30BB)', heroType: 'MasterV25', villainType: 'ABC_TAG', pairs: 600, stackBBs: [100, 100, 500, 30], seed: 202604 });
const m5 = runDuplicateHuMatchup({ label: '5. AI Coach (/api/gto-eval) vs Master AI (100/500/30BB)', heroType: 'CoachEval', villainType: 'MasterV25', pairs: 500, stackBBs: [100, 100, 100, 500, 30], seed: 202605 });

// Multiway Cash & MTT tables
const mw6Cash = runMultiwayTable({
  label: '6-Max Cash 100BB (Master vs 2xTAG + Station + Nit + Maniac)',
  seatTypes: ['MasterV25', 'ABC_TAG', 'CallingStation', 'ABC_TAG', 'NitRock', 'Maniac'],
  hands: 500, stackBB: 100, isTournament: false, seed: 202606
});
const mw9Deep = runMultiwayTable({
  label: '9-Max Deep 500BB (Master vs 3xTAG + 2xStation + 2xNit + Maniac)',
  seatTypes: ['MasterV25', 'ABC_TAG', 'CallingStation', 'NitRock', 'ABC_TAG', 'Maniac', 'CallingStation', 'NitRock', 'ABC_TAG'],
  hands: 400, stackBB: 500, isTournament: false, seed: 202607
});
const mw6Mtt = runMultiwayTable({
  label: '6-Max MTT 25BB Short-Stack (Master vs 3xTAG + Station + Maniac)',
  seatTypes: ['MasterV25', 'ABC_TAG', 'ABC_TAG', 'CallingStation', 'ABC_TAG', 'Maniac'],
  hands: 400, stackBB: 25, isTournament: true, seed: 202608
});

const allMatchups = [m1, m2, m3, m4, m5];
const totalHands = allMatchups.reduce((s, m) => s + m.hands, 0) + mw6Cash.hands + mw9Deep.hands + mw6Mtt.hands;

console.log('--- A. 5 Core Duplicate-Deal Matchups (BB/100 ± 95% CI) ---');
for (const m of allMatchups) {
  const sign = m.bb100 >= 0 ? '+' : '';
  console.log(`  ${m.label.padEnd(56)} | ${String(m.hands).padStart(4)}h | ${sign}${m.bb100.toFixed(2).padStart(7)} ± ${m.ci95.toFixed(2).padStart(5)} BB/100`);
}

console.log('\n--- B. Multiway 6-Max / 9-Max / 25BB MTT Tables (MasterV25 Seat 0) ---');
for (const mw of [mw6Cash, mw9Deep, mw6Mtt]) {
  const sign = mw.bb100 >= 0 ? '+' : '';
  console.log(`  ${mw.label.padEnd(64)} | ${String(mw.hands).padStart(3)}h | ${sign}${mw.bb100.toFixed(2).padStart(7)} ± ${mw.ci95.toFixed(2).padStart(5)} BB/100`);
}

// HUD Health Summary: (1) 6-Max/9-Max Ring Master AI, (2) HU vs ABC TAG Master AI, (3) HU Coach AI
const ringHud = mergeHud([mw6Cash.hudByType.MasterV25, mw9Deep.hudByType.MasterV25, mw6Mtt.hudByType.MasterV25]);
const ringPost = mw6Cash.tableStats.postflopHands + mw9Deep.tableStats.postflopHands + mw6Mtt.tableStats.postflopHands;
const ringCd = mw6Cash.tableStats.checkDownHands + mw9Deep.tableStats.checkDownHands + mw6Mtt.tableStats.checkDownHands;

function printHud(title, h, postHands, cdHands) {
  const af = h.postCalls > 0 ? (h.postBetsRaises / h.postCalls).toFixed(2) : 'N/A';
  const avgMs = h.decisionCount > 0 ? (h.decisionMsSum / h.decisionCount).toFixed(2) : '0.00';
  console.log(`\n  [${title}] (Hands=${h.hands}, AvgLatency=${avgMs}ms)`);
  console.log(`    Preflop : VPIP=${pct(h.vpip, h.hands)} | PFR=${pct(h.pfr, h.hands)} | 3-Bet=${pct(h.threeBet, h.threeBetOpp)} | Fold-to-3Bet=${pct(h.foldTo3Bet, h.foldTo3BetOpp)}`);
  console.log(`    Postflop: Flop C-Bet IP=${pct(h.flopCbetIp, h.flopCbetIpOpp)} / OOP=${pct(h.flopCbetOop, h.flopCbetOopOpp)} | Turn Barrel=${pct(h.turnBarrel, h.turnBarrelOpp)} | Turn Delay/Probe=${pct(h.turnDelay, h.turnDelayOpp)}`);
  console.log(`    Aggro/SD: Check-Raise=${pct(h.xr, h.xrOpp)} | River Nut-Blocker Bluff=${pct(h.riverBlockerBluff, h.riverBlockerBluffOpp)} (${h.riverBlockerBluff}/${h.riverBlockerBluffOpp}) | WTSD=${pct(h.wtsd, h.postflopSeen)} | W$SD=${pct(h.wsdWins, h.wtsd)} | AF=${af} | CheckDown=${pct(cdHands, postHands)}`);
}

console.log('\n--- C. Playstyle Health Metrics (HUD) ---');
printHud('Master AI · 6-Max/9-Max/MTT Ring', ringHud, ringPost, ringCd);
printHud('Master AI · HU vs ABC TAG', m4.hudHero, m4.tableStats.postflopHands, m4.tableStats.checkDownHands);
printHud('AI Coach  · HU vs Master AI', m5.hudHero, m5.tableStats.postflopHands, m5.tableStats.checkDownHands);

// 14-Spot Classic Strategy Exam
console.log('\n--- D. 14-Spot Classic Strategy Exam ---');
const exam = runStrategyExam();
const passed = exam.filter(e => e.pass).length;
for (const e of exam) {
  console.log(`  ${e.pass ? 'PASS' : 'FAIL'} ${e.name} -> ${e.detail} (${e.ms}ms)`);
}
const endRssMB = process.memoryUsage().rss / (1024 * 1024);
const totalSec = ((performance.now() - tStart) / 1000).toFixed(1);
console.log(`\n=== SUMMARY ===`);
console.log(`  Total Simulated Hands : ${totalHands}`);
console.log(`  Strategy Exam Score   : ${passed}/${exam.length} (${((passed / exam.length) * 100).toFixed(1)}%)`);
console.log(`  Runtime / Memory RSS  : ${totalSec}s | Start ${startRssMB.toFixed(1)} MB -> End ${endRssMB.toFixed(1)} MB`);

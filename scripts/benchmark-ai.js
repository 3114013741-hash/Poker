'use strict';

const ai = require('../src/ai');
const { loadLegacyV1Engine } = require('../src/ai/legacyAdapter');

/**
 * Headless Texas Hold'em AI Benchmark Suite (Duplicate-Deal Variance Reduction)
 *
 * Compares Hold'em AI V2 (184-Flop Solver Charts + Bayesian Range Tracker + 500BB Guard + Bounded Exploit)
 * against:
 *   - LegacyV1 (exact original main-branch server.js AI)
 *   - CallingStation (loose passive fish)
 *   - NitRock (tight passive rock)
 *   - Maniac (hyper-aggressive overbet/shove spammer)
 *   - SwitchTrap (acts like a maniac for first 10 hands, then switches to pure nutted value!)
 *
 * Tracks BB/100 (with 95% CI), VPIP, PFR, 3-Bet, Flop C-Bet, River Bluff%, Check-Raise%,
 * All-in/100, Postflop decision latency (avg / P95 / P99 ms), and 5,000-hand RSS memory telemetry.
 */

const legacy = loadLegacyV1Engine();

// Deterministic fast PRNG (Mulberry32) so duplicate-deal decks are reproducible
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

// Scripted exploit-test opponents
function decideScriptedBot(kind, ctx, handNum) {
  const { phase, community, holeCards, toCall, pot, bb, chips, bet, minRaise } = ctx;
  const maxTotal = bet + chips;
  const curBet = bet + toCall;
  const minR = Math.min(maxTotal, curBet + Math.max(bb, minRaise));
  const pf = ai.evaluatePreflopHand(holeCards);
  const info = community && community.length >= 3 ? ai.analyzeBoardAndHand(holeCards, community) : null;

  if (kind === 'CallingStation') {
    if (phase === 'preflop') {
      if (toCall === 0) return { action: 'check', raiseTo: 0 };
      if (pf.score >= 88 && chips > toCall + bb) return { action: 'raise', raiseTo: Math.min(maxTotal, Math.max(minR, curBet * 2.5)) };
      if (pf.score >= 30 || toCall <= bb * 4) return { action: toCall >= chips ? 'allin' : 'call', raiseTo: maxTotal };
      return { action: 'fold', raiseTo: 0 };
    }
    if (toCall === 0) {
      if (info.effectiveMadeCat >= 2 && chips > bb) return { action: 'raise', raiseTo: Math.min(maxTotal, Math.max(minR, bet + Math.round(pot * 0.65))) };
      return { action: 'check', raiseTo: 0 };
    }
    if (info.effectiveMadeCat >= 1 || info.hasFlushDraw || info.hasOESD || toCall <= pot * 0.65) {
      return { action: toCall >= chips ? 'allin' : 'call', raiseTo: maxTotal };
    }
    return { action: 'fold', raiseTo: 0 };
  }

  if (kind === 'NitRock') {
    if (phase === 'preflop') {
      if (pf.score >= 82 && chips > toCall + bb) return { action: 'raise', raiseTo: Math.min(maxTotal, Math.max(minR, Math.max(bb * 3, curBet * 3))) };
      if (toCall === 0) return { action: 'check', raiseTo: 0 };
      if (pf.score >= 70 && toCall <= bb * 4) return { action: 'call', raiseTo: 0 };
      return { action: 'fold', raiseTo: 0 };
    }
    if (toCall === 0) {
      if (info.handTier === 'NUTS_STRONG' || info.handTier === 'TOP_PAIR_GOOD') {
        return { action: 'raise', raiseTo: Math.min(maxTotal, Math.max(minR, bet + Math.round(pot * 0.60))) };
      }
      return { action: 'check', raiseTo: 0 };
    }
    if (info.handTier === 'NUTS_STRONG' || (info.handTier === 'TOP_PAIR_GOOD' && toCall <= pot * 0.65)) {
      return { action: toCall >= chips ? 'allin' : 'call', raiseTo: maxTotal };
    }
    return { action: 'fold', raiseTo: 0 };
  }

  if (kind === 'Maniac') {
    const r = Math.random();
    if (phase === 'preflop') {
      if (r < 0.22 && chips > bb) return { action: 'allin', raiseTo: maxTotal };
      if (r < 0.72 && chips > toCall + bb) return { action: 'raise', raiseTo: Math.min(maxTotal, Math.max(minR, Math.round(Math.max(bb * 4.5, curBet * 3.2)))) };
      return toCall === 0 ? { action: 'check', raiseTo: 0 } : { action: toCall >= chips ? 'allin' : 'call', raiseTo: maxTotal };
    }
    if (toCall === 0) {
      if (r < 0.78 && chips > bb) return { action: 'raise', raiseTo: Math.min(maxTotal, Math.max(minR, bet + Math.round(pot * 1.35))) };
      return { action: 'check', raiseTo: 0 };
    }
    if (r < 0.35 && chips > toCall + bb) return { action: 'raise', raiseTo: Math.min(maxTotal, Math.max(minR, curBet + Math.round(pot * 1.25))) };
    if (r < 0.75 || info.effectiveMadeCat >= 1) return { action: toCall >= chips ? 'allin' : 'call', raiseTo: maxTotal };
    return { action: 'fold', raiseTo: 0 };
  }

  // SwitchTrap: first 12 hands of every 40-hand cycle act like a wild maniac, then switch to ultra-nutted value!
  if (kind === 'SwitchTrap') {
    if ((handNum % 40) < 12) return decideScriptedBot('Maniac', ctx, handNum);
    return decideScriptedBot('NitRock', ctx, handNum);
  }

  return { action: toCall === 0 ? 'check' : 'fold', raiseTo: 0 };
}

function createPlayer(id, name, botType, stack) {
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
    stats: { hands: 0, vpip: 0, pfr: 0, wins: 0, showdowns: 0, sdWins: 0 }
  };
}

function simulateSingleHand(players, deck, dealerIdx, sb, bb, stackSize, handNum, metrics, fastLegacyTrials = 80) {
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
    p.stats.hands += 1;
    ai.onNewHandDecay(p);
  }

  const fullBoard = [deck[n * 2], deck[n * 2 + 1], deck[n * 2 + 2], deck[n * 2 + 3], deck[n * 2 + 4]];
  let community = [];
  let pot = 0;

  const post = (p, amt) => {
    const put = Math.min(p.chips, Math.max(0, Math.round(amt)));
    p.chips -= put;
    p.bet += put;
    p.totalContributed += put;
    pot += put;
    if (p.chips <= 0) p.allIn = true;
    return put;
  };

  // HU: dealerIdx is BTN/SB, other is BB. Multiway: dealer+1 is SB, dealer+2 is BB.
  const sbIdx = n === 2 ? dealerIdx : (dealerIdx + 1) % n;
  const bbIdx = n === 2 ? (dealerIdx + 1) % n : (dealerIdx + 2) % n;
  post(players[sbIdx], sb);
  post(players[bbIdx], bb);

  let currentBet = bb;
  let minRaise = bb;
  let preflopRaiseCount = 0;
  let preflopAggressorIdx = -1;
  let lastRaiserIdx = -1;
  let flopBetOccurred = false;
  let hadFlopCbetOpp = false;
  let didFlopCbet = false;
  const streets = ['preflop', 'flop', 'turn', 'river'];

  for (const phase of streets) {
    if (phase === 'flop') community = fullBoard.slice(0, 3);
    else if (phase === 'turn') community = fullBoard.slice(0, 4);
    else if (phase === 'river') community = fullBoard.slice(0, 5);

    if (phase !== 'preflop') {
      for (const p of players) { p.bet = 0; p.acted = false; }
      currentBet = 0;
      minRaise = bb;
      lastRaiserIdx = -1;
    }

    const aliveNotFolded = players.filter(p => !p.folded);
    if (aliveNotFolded.length <= 1) break;
    const canActPlayers = aliveNotFolded.filter(p => !p.allIn);
    if (canActPlayers.length <= 1) continue;

    let turnIdx = phase === 'preflop'
      ? (n === 2 ? sbIdx : (bbIdx + 1) % n)
      : (n === 2 ? bbIdx : sbIdx);

    let safetySteps = 0;
    let streetRaises = 0;
    while (safetySteps++ < 28) {
      const rem = players.filter(p => !p.folded);
      if (rem.length <= 1) break;
      const actable = rem.filter(p => !p.allIn);
      if (actable.length === 0) break;
      if (actable.length === 1 && actable[0].bet >= currentBet && actable[0].acted) break;
      if (actable.every(p => p.acted && p.bet === currentBet)) break;

      let guard = 0;
      while ((players[turnIdx].folded || players[turnIdx].allIn) && guard++ < n) {
        turnIdx = (turnIdx + 1) % n;
      }
      const p = players[turnIdx];
      if (p.folded || p.allIn) break;

      const toCall = Math.max(0, currentBet - p.bet);
      const activeOpps = players.filter(o => o.id !== p.id && !o.folded);
      const primaryOpp = activeOpps.find(o => o.id === lastRaiserIdx) || activeOpps[0];
      const maxOppEff = activeOpps.reduce((m, o) => Math.max(m, o.chips + o.bet), 0);
      const effStackBB = Math.min(p.chips + p.bet, maxOppEff || (p.chips + p.bet)) / bb;
      const { pos, isIP, playersBehindToAct } = ai.computeExactPosition(players, dealerIdx, turnIdx);
      const isPFA = preflopAggressorIdx === turnIdx;
      const roundChips = (v) => Math.max(bb, Math.round(v / 5) * 5);

      const baseCtx = {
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
        pos,
        isIP,
        playersBehindToAct,
        isPFA,
        is3BetPot: preflopRaiseCount >= 2,
        preflopRaiseCount,
        effStackBB,
        myCoversVillain: (p.chips + p.bet) > maxOppEff * 1.05,
        villainCoversMe: maxOppEff > (p.chips + p.bet) * 1.05,
        villainAllIn: !!(primaryOpp && primaryOpp.allIn),
        limpersInPot: phase === 'preflop' && preflopRaiseCount === 0
          ? players.filter(o => o.id !== p.id && !o.folded && o.bet >= bb).length : 0,
        oppActionLine: primaryOpp ? primaryOpp._handLine : [],
        primaryOpp,
        primaryOppId: primaryOpp ? primaryOpp.id : null,
        heroId: p.id,
        rangeTracker: tracker,
        multiwayBook: mwBook,
        activeOppIds: activeOpps.map(o => o.id),
        flopCheckedThrough: !flopBetOccurred,
        roundChips,
        mcTrials: fastLegacyTrials
      };

      const tStart = performance.now();
      let dec;
      if (p.botType === 'V2') {
        const exProf = ai.getBayesianExploitProfile(primaryOpp, players.length);
        dec = ai.decideHoldemV2({ ...baseCtx, exProf });
      } else if (p.botType === 'LegacyV1') {
        dec = legacy.decideLegacyV1(baseCtx);
      } else {
        dec = decideScriptedBot(p.botType, baseCtx, handNum);
      }
      const elapsed = performance.now() - tStart;

      // Cap excessive raises per street to prevent degenerate loops
      let act = dec.action || (toCall === 0 ? 'check' : 'fold');
      let targetTo = dec.raiseTo || 0;
      if ((act === 'raise' || act === 'allin') && streetRaises >= 4 && toCall > 0) {
        act = toCall >= p.chips ? 'allin' : 'call';
      }

      // Record Hero (Seat 0) V2 telemetry (latency & frequencies)
      if (p.botType === 'V2' && p.id === 0) {
        if (phase !== 'preflop') metrics.v2PostLatencies.push(elapsed);
        if (phase === 'preflop') {
          if (pos === 'BTN' && preflopRaiseCount === 0 && !p._mBtnOpp) {
            metrics.v2BtnOpp++;
            p._mBtnOpp = true;
            if (act === 'raise' || act === 'allin') metrics.v2BtnOpen++;
          }
          if (act === 'call' || act === 'raise' || act === 'allin') {
            if (!p._mVpip) { metrics.v2Vpip++; p._mVpip = true; }
          }
          if (act === 'raise' || act === 'allin') {
            if (!p._mPfr) { metrics.v2Pfr++; p._mPfr = true; }
            if (preflopRaiseCount === 1) metrics.v23Bet++;
          }
          if (preflopRaiseCount === 1 && !p._m3BOpp) { metrics.v23BetOpp++; p._m3BOpp = true; }
        } else if (phase === 'flop' && isPFA && toCall === 0 && !hadFlopCbetOpp) {
          hadFlopCbetOpp = true;
          metrics.v2CbetOpp++;
          if (act === 'raise' || act === 'allin') { didFlopCbet = true; metrics.v2Cbet++; }
        } else if (phase === 'river' && toCall === 0 && (act === 'raise' || act === 'allin')) {
          metrics.v2RiverBets++;
          const bi = ai.analyzeBoardAndHand(p.cards, community);
          if (bi.effectiveMadeCat === 0) metrics.v2RiverBluffs++;
        }
        if (phase !== 'preflop' && toCall > 0 && (act === 'raise' || act === 'allin')) {
          metrics.v2PostRaises++;
        }
        if (phase !== 'preflop' && toCall > 0) metrics.v2FacedBetOpp++;
        if (act === 'allin') metrics.v2Allins++;
      } else if (p.botType === 'LegacyV1' && phase !== 'preflop') {
        metrics.legacyPostLatencies.push(elapsed);
      }

      // Apply action to table state + update rangeTracker + EMA stats
      const potBefore = pot;
      let putAmt = 0;
      if (act === 'fold' && toCall > 0) {
        p.folded = true;
        p.acted = true;
        if (phase !== 'preflop') {
          p.stats.postFacedBet = (p.stats.postFacedBet || 0) + 1;
          p.stats.postFoldedToBet = (p.stats.postFoldedToBet || 0) + 1;
          if (phase === 'flop') {
            p.stats.facedFlopCbet = (p.stats.facedFlopCbet || 0) + 1;
            p.stats.foldedToFlopCbet = (p.stats.foldedToFlopCbet || 0) + 1;
          }
        }
      } else if (act === 'check' || (act === 'fold' && toCall === 0)) {
        act = 'check';
        p.acted = true;
        if (phase !== 'preflop') p._handLine.push(`${phase[0].toUpperCase()}:X`);
      } else if (act === 'call') {
        putAmt = post(p, toCall);
        p.acted = true;
        if (phase === 'preflop' && !p._vpipDone) { p._vpipDone = true; p.stats.vpip++; }
        if (phase !== 'preflop') {
          p.stats.postFacedBet = (p.stats.postFacedBet || 0) + 1;
          p.stats.postCalls = (p.stats.postCalls || 0) + 1;
          if (phase === 'flop') p.stats.facedFlopCbet = (p.stats.facedFlopCbet || 0) + 1;
          p._handLine.push(`${phase[0].toUpperCase()}:C`);
        }
      } else {
        // raise or allin
        const maxPossible = p.bet + p.chips;
        const desired = act === 'allin'
          ? maxPossible
          : Math.min(maxPossible, Math.max(targetTo || (currentBet + minRaise), currentBet + minRaise));
        putAmt = post(p, desired - p.bet);
        p.acted = true;
        if (phase === 'preflop') {
          if (!p._vpipDone) { p._vpipDone = true; p.stats.vpip++; }
          if (p.bet > currentBet && !p._pfrDone) { p._pfrDone = true; p.stats.pfr++; }
          if (p.allIn) p.stats.pfShoves = (p.stats.pfShoves || 0) + 1;
          else if (p.bet >= bb * 6 && preflopRaiseCount <= 1) p.stats.pfOverbets = (p.stats.pfOverbets || 0) + 1;
        } else {
          if (toCall > 0) p.stats.postFacedBet = (p.stats.postFacedBet || 0) + 1;
          p.stats.postBets = (p.stats.postBets || 0) + 1;
          if (putAmt >= potBefore * 1.15) p.stats.postOverbets = (p.stats.postOverbets || 0) + 1;
          if (phase === 'river') {
            p.stats.riverOpp = (p.stats.riverOpp || 0) + 1;
            p.stats.riverBets = (p.stats.riverBets || 0) + 1;
          }
          p._handLine.push(putAmt >= potBefore * 0.90 ? `${phase[0].toUpperCase()}:OB` : `${phase[0].toUpperCase()}:B`);
        }
        if (p.bet > currentBet) {
          const delta = p.bet - currentBet;
          if (delta >= minRaise) minRaise = delta;
          currentBet = p.bet;
          lastRaiserIdx = turnIdx;
          streetRaises++;
          if (phase === 'preflop') { preflopRaiseCount++; preflopAggressorIdx = turnIdx; }
          for (const o of players) {
            if (o.id !== p.id && !o.folded && !o.allIn) o.acted = false;
          }
        }
      }

      // Feed rolling EMA stats & Bayesian Range Tracker
      const profNow = ai.getBayesianExploitProfile(p, players.length);
      ai.recordRollingAction(p, {
        phase, type: act, toCall, pot: potBefore, betAmount: putAmt, bb, isAllIn: p.allIn, pfRaiseCount: preflopRaiseCount
      });
      if (phase === 'flop' && (act === 'raise' || act === 'allin')) flopBetOccurred = true;
      if (act !== 'fold') {
        if (phase === 'preflop') {
          tracker.updatePreflopAction(p.id, {
            pos, action: act, raiseCount: preflopRaiseCount, betBB: p.bet / bb, effStackBB, profile: profNow
          });
          mwBook.updatePreflop(p.id, { pos, action: act, raiseCount: preflopRaiseCount, effStackBB });
        } else {
          tracker.updatePostflopAction(p.id, {
            community, action: act, betRatio: putAmt / Math.max(1, potBefore), isRaise: toCall > 0 && (act === 'raise' || act === 'allin'), profile: profNow
          });
          mwBook.updatePostflop(p.id, { action: act, betRatio: putAmt / Math.max(1, potBefore), isRaise: toCall > 0 && (act === 'raise' || act === 'allin') });
        }
      }

      turnIdx = (turnIdx + 1) % n;
    }
  }

  // Reset per-hand metric flags
  for (const p of players) { p._mVpip = false; p._mPfr = false; p._m3BOpp = false; p._mBtnOpp = false; }

  // Settle showdown or fold win
  const survivors = players.filter(p => !p.folded);
  if (survivors.length === 1) {
    survivors[0].chips += pot;
  } else {
    // Evaluate 7-card hands via fastEval (handle side pots properly for HU / multiway)
    const scores = new Map();
    for (const p of survivors) {
      const h0 = ai.cardObjToInt(p.cards[0]);
      const h1 = ai.cardObjToInt(p.cards[1]);
      const b0 = ai.cardObjToInt(fullBoard[0]);
      const b1 = ai.cardObjToInt(fullBoard[1]);
      const b2 = ai.cardObjToInt(fullBoard[2]);
      const b3 = ai.cardObjToInt(fullBoard[3]);
      const b4 = ai.cardObjToInt(fullBoard[4]);
      scores.set(p.id, ai.eval7(h0, h1, b0, b1, b2, b3, b4));
    }
    // Side-pot layers
    const layers = [...new Set(players.filter(p => p.totalContributed > 0).map(p => p.totalContributed))].sort((a, b) => a - b);
    let prev = 0;
    for (const cap of layers) {
      let layerPot = 0;
      for (const p of players) layerPot += Math.max(0, Math.min(p.totalContributed, cap) - prev);
      const elig = survivors.filter(p => p.totalContributed >= cap);
      if (elig.length > 0 && layerPot > 0) {
        let best = -1;
        for (const p of elig) { const s = scores.get(p.id); if (s > best) best = s; }
        const winners = elig.filter(p => scores.get(p.id) === best);
        const share = Math.floor(layerPot / winners.length);
        for (const w of winners) w.chips += share;
        winners[0].chips += layerPot - share * winners.length;
      }
      prev = cap;
    }
  }

  return players.map(p => (p.chips - stackSize) / bb);
}

function percentile(arr, p) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.floor(s.length * p));
  return s[idx];
}

function runMatchup({ title, heroType = 'V2', villainType = 'LegacyV1', stackBB = 500, pairs = 500, seed = 2026, trackRss = false }) {
  const sb = 100;
  const bb = 200;
  const stackSize = stackBB * bb;
  const rng = createRng(seed);

  const p0 = createPlayer(0, heroType, heroType, stackSize);
  const p1 = createPlayer(1, villainType, villainType, stackSize);
  const players = [p0, p1];

  const metrics = {
    v2Vpip: 0, v2Pfr: 0, v23Bet: 0, v23BetOpp: 0,
    v2BtnOpen: 0, v2BtnOpp: 0,
    v2Cbet: 0, v2CbetOpp: 0, v2RiverBets: 0, v2RiverBluffs: 0,
    v2PostRaises: 0, v2FacedBetOpp: 0, v2Allins: 0,
    v2PostLatencies: [], legacyPostLatencies: []
  };

  const pairDeltas = [];
  let totalHands = 0;
  const soakStartRss = trackRss ? process.memoryUsage().rss / 1048576 : 0;
  let soakPeakRss = soakStartRss;

  for (let k = 0; k < pairs; k++) {
    const deck = shuffledDeck(rng);
    // Hand A: Hero=Seat0(BTN), Villain=Seat1(BB)
    const dA = simulateSingleHand(players, deck, 0, sb, bb, stackSize, totalHands++, metrics, 80);
    // Hand B (Duplicate Deal): Swap hole cards (Seat1 gets Seat0's cards & BTN!) so luck cancels out!
    const swappedDeck = deck.slice();
    swappedDeck[0] = deck[2]; swappedDeck[1] = deck[3];
    swappedDeck[2] = deck[0]; swappedDeck[3] = deck[1];
    const dB = simulateSingleHand(players, swappedDeck, 1, sb, bb, stackSize, totalHands++, metrics, 80);

    // Hero net over the 2 duplicate hands
    pairDeltas.push(dA[0] + dB[0]);
    if (trackRss && (k % 125 === 0 || k === pairs - 1)) {
      const curRss = process.memoryUsage().rss / 1048576;
      if (curRss > soakPeakRss) soakPeakRss = curRss;
    }
  }
  const soakEndRss = trackRss ? process.memoryUsage().rss / 1048576 : 0;

  const totalNetBB = pairDeltas.reduce((a, b) => a + b, 0);
  const bbPer100 = (totalNetBB / totalHands) * 100;
  const meanPair = totalNetBB / pairs;
  const variance = pairDeltas.reduce((s, x) => s + Math.pow(x - meanPair, 2), 0) / Math.max(1, pairs - 1);
  const seBB100 = (Math.sqrt(variance * pairs) / totalHands) * 100;
  const ci95 = 1.96 * seBB100;

  const avgMs = metrics.v2PostLatencies.length
    ? metrics.v2PostLatencies.reduce((a, b) => a + b, 0) / metrics.v2PostLatencies.length
    : 0;
  const p95Ms = percentile(metrics.v2PostLatencies, 0.95);
  const p99Ms = percentile(metrics.v2PostLatencies, 0.99);
  const legacyAvgMs = metrics.legacyPostLatencies.length
    ? metrics.legacyPostLatencies.reduce((a, b) => a + b, 0) / metrics.legacyPostLatencies.length
    : 0;

  const res = {
    title,
    stackBB,
    hands: totalHands,
    bbPer100: Number(bbPer100.toFixed(2)),
    ci95: Number(ci95.toFixed(2)),
    vpipPct: Number(((metrics.v2Vpip / totalHands) * 100).toFixed(1)),
    pfrPct: Number(((metrics.v2Pfr / totalHands) * 100).toFixed(1)),
    btnOpenPct: Number(((metrics.v2BtnOpen / Math.max(1, metrics.v2BtnOpp)) * 100).toFixed(1)),
    threeBetPct: Number(((metrics.v23Bet / Math.max(1, metrics.v23BetOpp)) * 100).toFixed(1)),
    flopCbetPct: Number(((metrics.v2Cbet / Math.max(1, metrics.v2CbetOpp)) * 100).toFixed(1)),
    riverBluffPct: Number(((metrics.v2RiverBluffs / Math.max(1, metrics.v2RiverBets)) * 100).toFixed(1)),
    postRaisePct: Number(((metrics.v2PostRaises / Math.max(1, metrics.v2FacedBetOpp)) * 100).toFixed(1)),
    allinPer100: Number(((metrics.v2Allins / totalHands) * 100).toFixed(2)),
    v2AvgMs: Number(avgMs.toFixed(3)),
    v2P95Ms: Number(p95Ms.toFixed(3)),
    v2P99Ms: Number(p99Ms.toFixed(3)),
    legacyAvgMs: Number(legacyAvgMs.toFixed(2)),
    soakStartRss: Number(soakStartRss.toFixed(1)),
    soakPeakRss: Number(soakPeakRss.toFixed(1)),
    soakEndRss: Number(soakEndRss.toFixed(1))
  };

  console.log(
    `[${title}] ${stackBB}BB (${totalHands} hands) => BB/100: ${res.bbPer100 >= 0 ? '+' : ''}${res.bbPer100} (±${res.ci95}) | ` +
    `VPIP:${res.vpipPct}% PFR:${res.pfrPct}% BTNOpen:${res.btnOpenPct}% 3B:${res.threeBetPct}% CBet:${res.flopCbetPct}% RivBluff:${res.riverBluffPct}% AllIn/100:${res.allinPer100} | ` +
    `V2 avg:${res.v2AvgMs}ms P95:${res.v2P95Ms}ms P99:${res.v2P99Ms}ms` +
    (legacyAvgMs > 0 ? ` (LegacyV1 avg:${res.legacyAvgMs}ms)` : '')
  );
  return res;
}

function runMultiwayTableMatchup({ title, seatTypes, stackBB = 500, hands = 1200, seed = 8008 }) {
  const sb = 100;
  const bb = 200;
  const stackSize = stackBB * bb;
  const rng = createRng(seed);
  const players = seatTypes.map((t, i) => createPlayer(i, `${t}_${i}`, t, stackSize));

  const metrics = {
    v2Vpip: 0, v2Pfr: 0, v23Bet: 0, v23BetOpp: 0,
    v2BtnOpen: 0, v2BtnOpp: 0,
    v2Cbet: 0, v2CbetOpp: 0, v2RiverBets: 0, v2RiverBluffs: 0,
    v2PostRaises: 0, v2FacedBetOpp: 0, v2Allins: 0,
    v2PostLatencies: [], legacyPostLatencies: []
  };

  const heroDeltas = [];
  for (let h = 0; h < hands; h++) {
    const deck = shuffledDeck(rng);
    const dealerIdx = h % players.length;
    const d = simulateSingleHand(players, deck, dealerIdx, sb, bb, stackSize, h, metrics, 60);
    heroDeltas.push(d[0]);
  }
  const totalNet = heroDeltas.reduce((a, b) => a + b, 0);
  const bbPer100 = (totalNet / hands) * 100;
  const meanH = totalNet / hands;
  const varH = heroDeltas.reduce((s, x) => s + Math.pow(x - meanH, 2), 0) / Math.max(1, hands - 1);
  const ci95 = 1.96 * (Math.sqrt(varH * hands) / hands) * 100;
  const avgMs = metrics.v2PostLatencies.length ? metrics.v2PostLatencies.reduce((a, b) => a + b, 0) / metrics.v2PostLatencies.length : 0;
  const p95Ms = percentile(metrics.v2PostLatencies, 0.95);
  const p99Ms = percentile(metrics.v2PostLatencies, 0.99);

  console.log(
    `[${title}] ${stackBB}BB (${hands} hands, ${players.length}-max) => Hero(V2) BB/100: ${bbPer100 >= 0 ? '+' : ''}${bbPer100.toFixed(2)} (±${ci95.toFixed(2)}) | ` +
    `VPIP:${((metrics.v2Vpip / hands) * 100).toFixed(1)}% PFR:${((metrics.v2Pfr / hands) * 100).toFixed(1)}% ` +
    `CBet:${((metrics.v2Cbet / Math.max(1, metrics.v2CbetOpp)) * 100).toFixed(1)}% RivBluff:${((metrics.v2RiverBluffs / Math.max(1, metrics.v2RiverBets)) * 100).toFixed(1)}% ` +
    `V2 avg:${avgMs.toFixed(3)}ms P95:${p95Ms.toFixed(3)}ms P99:${p99Ms.toFixed(3)}ms`
  );
}

console.log('=============================================================================');
console.log('  HEADLESS HOLDEM AI V2.5.1 BENCHMARK (5 GTO Charts + Calibrated C-Bet/Steal)');
console.log('=============================================================================');
const rssStart = process.memoryUsage().rss / 1048576;

// 1. Core HU matchups: V2 vs LegacyV1 at 500BB and 100BB (2,000 hands via Duplicate Deal)
runMatchup({ title: 'V2 vs LegacyV1 (500BB HU)', villainType: 'LegacyV1', stackBB: 500, pairs: 500, seed: 1001 });
runMatchup({ title: 'V2 vs LegacyV1 (100BB HU)', villainType: 'LegacyV1', stackBB: 100, pairs: 500, seed: 2002 });

// 2. Archetype exploit & anti-counter-exploit suite (NitRock & SwitchTrap expanded to 5,000h each)
runMatchup({ title: 'V2 vs CallingStation (500BB)', villainType: 'CallingStation', stackBB: 500, pairs: 500, seed: 3003 });
runMatchup({ title: 'V2 vs NitRock (500BB)', villainType: 'NitRock', stackBB: 500, pairs: 2500, seed: 4004 });
runMatchup({ title: 'V2 vs Maniac (500BB)', villainType: 'Maniac', stackBB: 500, pairs: 500, seed: 5005 });
runMatchup({ title: 'V2 vs SwitchTrap (500BB)', villainType: 'SwitchTrap', stackBB: 500, pairs: 2500, seed: 6006 });

// 3. Multiway 4-Max, 6-Max Mixed & 6-Max Regular Balanced Tables
console.log('\n--- Multiway Table Benchmarks (4-Max & 6-Max Mixed + 6-Max Regular Balanced) ---');
runMultiwayTableMatchup({
  title: '4-Max Mixed (V2 vs Station/Nit/Maniac)',
  seatTypes: ['V2', 'CallingStation', 'NitRock', 'Maniac'],
  stackBB: 500, hands: 1200, seed: 8008
});
runMultiwayTableMatchup({
  title: '6-Max Mixed (V2 vs Station/Nit/Maniac/Switch/Station)',
  seatTypes: ['V2', 'CallingStation', 'NitRock', 'Maniac', 'SwitchTrap', 'CallingStation'],
  stackBB: 100, hands: 1200, seed: 9009
});
runMultiwayTableMatchup({
  title: '6-Max Balanced Regular (V2 vs 5x V2)',
  seatTypes: ['V2', 'V2', 'V2', 'V2', 'V2', 'V2'],
  stackBB: 100, hands: 1500, seed: 9505
});

// 4. 5,000-hand continuous memory leak soak test (V2 vs V2 @ 500BB)
console.log('\n--- 5,000-Hand Memory & Latency Soak Test (V2 vs V2 @ 500BB) ---');
const soakRes = runMatchup({ title: 'V2 vs V2 Soak (500BB)', villainType: 'V2', stackBB: 500, pairs: 2500, seed: 7007, trackRss: true });
const mu = process.memoryUsage();
const heapEnd = mu.heapUsed / 1048576;
console.log(
  `[Memory Telemetry] Process Start RSS: ${rssStart.toFixed(1)} MB | ` +
  `5000h Soak Start/Peak/End RSS: ${soakRes.soakStartRss} / ${soakRes.soakPeakRss} / ${soakRes.soakEndRss} MB ` +
  `(HeapUsed: ${heapEnd.toFixed(1)} MB) | Budget: 512 MB`
);


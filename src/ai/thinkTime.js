'use strict';

/**
 * Humanized Dynamic AI Thinking Pause Calculator (Zero Timing Tells!)
 *
 * Computes a realistic casino-style thinking delay in milliseconds based STRICTLY
 * on public table complexity + natural jitter + subtle 18-legend tempo flavor.
 * NEVER inspects hole cards or hand strength so players cannot exploit timing tells.
 *
 * Tiers:
 *  - Preflop simple / unopened limp or routine fold spot: 700 - 1200 ms
 *  - Preflop facing raise/3-bet or routine postflop check/small bet: 1100 - 1900 ms
 *  - Postflop facing medium-heavy bet, turn/river big pot, multiway pressure, or All-in: 1800 - 3200 ms
 *    (with ~10% natural short tank up to ~3550 ms)
 */

const SNAPPY_PERSONAS = new Set(['donk', 'cr7', 'theshy', 'uzi', 'r9', 's1mple']);
const THOUGHTFUL_PERSONAS = new Set(['harden', 'faker', 'niko', 'messi', 'maguire', 'zywoo']);

function computeAiThinkDelayMs({
  phase = 'preflop',
  toCall = 0,
  pot = 300,
  bb = 200,
  chips = 20000,
  activeOpps = 1,
  preflopRaiseCount = 0,
  facingAllIn = false,
  personaId = null,
  rng = Math.random
} = {}) {
  const safeBB = Math.max(1, Number(bb) || 200);
  const safePot = Math.max(safeBB, Number(pot) || safeBB);
  const callAmt = Math.max(0, Number(toCall) || 0);
  const stack = Math.max(1, Number(chips) || safeBB * 50);
  const potBB = safePot / safeBB;
  const betRatio = callAmt / Math.max(1, safePot - callAmt);
  const isAllInDecision = !!facingAllIn || (callAmt > 0 && callAmt >= stack * 0.65);

  const u = typeof rng === 'function' ? rng() : Math.random();
  const u2 = typeof rng === 'function' ? rng() : Math.random();
  // Soft bell-shaped random in [0, 1] so timings feel organic rather than uniform robotic jumps
  const jitter = (u + u2) * 0.5;

  let minMs = 700;
  let maxMs = 1200;
  let tier = 'routine_preflop';

  if (phase === 'preflop') {
    if (isAllInDecision || preflopRaiseCount >= 2 || callAmt >= safeBB * 8) {
      tier = 'critical';
      minMs = 1750;
      maxMs = 2950;
    } else if (preflopRaiseCount >= 1 || callAmt > safeBB * 1.5) {
      tier = 'standard';
      minMs = 1100;
      maxMs = 1880;
    } else {
      tier = 'routine_preflop';
      minMs = 700;
      maxMs = 1200;
    }
  } else {
    const isLateStreet = phase === 'turn' || phase === 'river';
    const isMediumHeavyBet = callAmt > 0 && (betRatio >= 0.45 || callAmt >= safeBB * 10);
    const isBigPot = potBB >= 24;
    const isMultiwayPressure = activeOpps >= 2 && callAmt > 0;

    if (isAllInDecision || isMediumHeavyBet || (isLateStreet && isBigPot) || isMultiwayPressure) {
      tier = 'critical';
      minMs = 1800;
      maxMs = 3180;
    } else {
      tier = 'standard';
      minMs = 1120;
      maxMs = 1900;
    }
  }

  let delay = minMs + (maxMs - minMs) * jitter;

  // Occasional natural short tank (~10% chance in critical spots)
  if (tier === 'critical' && u > 0.90) {
    delay += 320 + Math.round(u2 * 220);
  }

  // Subtle 18-legend tempo personality flavor (never leaks hand strength!)
  if (personaId) {
    if (SNAPPY_PERSONAS.has(personaId)) {
      delay *= 0.88;
    } else if (THOUGHTFUL_PERSONAS.has(personaId)) {
      delay *= (tier === 'critical' ? 1.12 : 1.07);
    }
  }

  return Math.round(Math.max(680, Math.min(3580, delay)));
}

module.exports = {
  computeAiThinkDelayMs,
  SNAPPY_PERSONAS,
  THOUGHTFUL_PERSONAS
};

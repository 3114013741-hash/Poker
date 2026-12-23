'use strict';

/**
 * Lightweight AI "Run It Twice" (跑两次 vs 跑一次) Decision Engine (< 0.1 ms, zero heap bloat)
 *
 * Weighs 5 real poker dimensions:
 * 1. Pot Risk & Effective Stack (primary weight): big/committed pots strongly favor RIT to cut variance;
 *    tiny pots (< 15 BB) prefer Run Once for pace.
 * 2. Equity Shape (Flip vs Crushed): 38%-62% flips love RIT; <=30% short-stack MTT underdogs prefer Run Once to double up.
 * 3. Format (Cash vs MTT): Cash values smooth EV curve & 500BB moat; MTT healthy stacks protect ICM via RIT,
 *    while ultra-short stacks (< 10-12 BB) lean Run Once for a clean double.
 * 4. 18-Legend Persona Tuning: conservative/balanced legends ~70%-85% in big pots;
 *    aggressive legends ~35%-55% in normal pots, rationally rising in huge deep pots.
 * 5. Table Etiquette: when Hero already clicked Run It Twice, Cash AI politely bumps agreement probability
 *    without blindly obeying 100%.
 */

const { getPersonaConfig } = require('./personaEngine');

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

const PERSONA_RIT_BIAS = {
  // Variance-averse / balanced / disciplined (~70%-85% on big pots)
  niko: 0.22,
  lebron: 0.16,
  messi: 0.16,
  zywoo: 0.15,
  faker: 0.16,
  maguire: 0.17,
  kd: 0.14,
  jordan: 0.12,
  harden: 0.11,
  // Thrill-seeking / aggressive (~35%-55% normal, rises rationally in huge deep pots)
  rooney: -0.11,
  curry: -0.10,
  cr7: -0.12,
  r9: -0.12,
  neymar: -0.13,
  uzi: -0.15,
  s1mple: -0.16,
  theshy: -0.17,
  donk: -0.18
};

/**
 * Evaluate whether an AI chooses Run It Twice (`runTwice: true`) or Run Once (`false`).
 * Returns { runTwice, prob, reason, factors }.
 */
function decideRunItTwice({
  potBB = 40,
  investedRatio = 0.5,
  effStackBB = 100,
  equity = 0.5,
  isTournament = false,
  personaId = null,
  heroAlreadyAgreed = false,
  activeOpps = 1,
  rng = Math.random
} = {}) {
  const pBB = Math.max(1, Number(potBB) || 20);
  const invR = clamp(Number(investedRatio) || 0, 0, 1);
  const effBB = Math.max(1, Number(effStackBB) || 50);
  const eq = clamp(Number(equity) || 0.5, 0.01, 0.99);
  const pCfg = getPersonaConfig(personaId);
  const pId = pCfg ? pCfg.id : (personaId || '');

  let prob = 0.40;
  let potAdj = 0;
  let eqAdj = 0;
  let modeAdj = 0;
  let personaAdj = PERSONA_RIT_BIAS[pId] !== undefined ? PERSONA_RIT_BIAS[pId] : 0;
  let etiquetteAdj = 0;

  // 1. Pot Risk & Effective Stack (primary weight)
  if (pBB >= 140 || (pBB >= 100 && effBB >= 80)) {
    potAdj = 0.28; // Huge deep pot -> strong variance reduction even for aggro legends
  } else if (pBB >= 60 && effBB >= 35) {
    potAdj = 0.19; // Big pot -> clear RIT preference
  } else if (pBB >= 35 && effBB >= 22) {
    potAdj = 0.10; // Medium-large pot
  } else if (pBB <= 20 || effBB <= 15) {
    potAdj = -0.22; // Small pot / tiny stack -> prefer Run Once for crisp pace
  } else {
    potAdj = -0.05;
  }
  // Extra modest weight when deep-stacked player has committed >= 60% of a meaningful (>=30BB) stack
  if (effBB >= 30 && invR >= 0.60) potAdj += 0.04;

  // 2. Equity Shape (Flip vs Crushed vs Crushing)
  const isFlip = eq >= 0.38 && eq <= 0.62;
  const isUnderdog = eq <= 0.30;
  const isBigFav = eq >= 0.72;
  if (isFlip) {
    eqAdj = 0.08; // Classic coin-flip -> highest variance reduction benefit
  } else if (isBigFav) {
    eqAdj = 0.05; // Lock EV and protect against 1-card suckouts
  } else if (isUnderdog) {
    eqAdj = isTournament && effBB <= 14 ? -0.12 : 0.03;
  }

  // 3. Mode Difference (Cash vs MTT ICM / Ultra-Short Double-Up)
  if (isTournament) {
    if (effBB <= 12) {
      modeAdj = -0.22; // Ultra-short MTT shove -> needs full double-up rather than chop
    } else if (effBB <= 18) {
      modeAdj = -0.06;
    } else {
      modeAdj = 0.09; // Healthy MTT stack -> ICM survival favors RIT
    }
  } else {
    // Cash game favors smooth EV curve & 500BB deep-stack protection
    modeAdj = effBB >= 180 ? 0.08 : 0.03;
  }

  // 4. Multiway slight caution (still valid when all agree)
  const mwAdj = activeOpps >= 2 ? -0.04 : 0;

  // 5. Table Etiquette when Hero already opted for Run It Twice
  if (heroAlreadyAgreed) {
    etiquetteAdj = isTournament ? (effBB <= 12 ? 0.02 : 0.07) : 0.09;
  }

  prob = clamp(prob + potAdj + eqAdj + modeAdj + personaAdj + mwAdj + etiquetteAdj, 0.06, 0.92);
  prob = Number(prob.toFixed(3));
  const roll = typeof rng === 'function' ? rng() : Math.random();
  const runTwice = roll < prob;

  // Build concise, natural Chinese chat bubble reason
  const reason = buildRitReason({ runTwice, pBB, eq, isFlip, isUnderdog, isTournament, effBB, personaAdj, heroAlreadyAgreed, pId });

  return {
    runTwice,
    prob,
    reason,
    factors: {
      potAdj: Number(potAdj.toFixed(3)),
      eqAdj: Number(eqAdj.toFixed(3)),
      modeAdj: Number(modeAdj.toFixed(3)),
      personaAdj: Number(personaAdj.toFixed(3)),
      etiquetteAdj: Number(etiquetteAdj.toFixed(3))
    }
  };
}

function buildRitReason({ runTwice, pBB, eq, isFlip, isUnderdog, isTournament, effBB, personaAdj, heroAlreadyAgreed, pId }) {
  if (runTwice) {
    if (pId === 'niko') return '大底池稳妥点，跑两次吧';
    if (pBB >= 80) return '超大底池控波动，同意跑两次';
    if (isTournament && effBB >= 20) return '锦标赛保命要紧，跑两次';
    if (isFlip) return '五五开太刺激了，跑两次稳一手';
    if (heroAlreadyAgreed && personaAdj < 0) return '给个面子，陪你跑两次';
    if (eq >= 0.72) return '领先稳拿期望，跑两次';
    return '大底池稳一手，跑两次';
  }
  if (isTournament && effBB <= 12) return '短码搏翻倍，直接跑一次！';
  if (pBB < 15) return '小底池省点节奏，跑一次就行';
  if (isUnderdog && isTournament) return '落后拼一波翻盘，跑一次！';
  if (personaAdj <= -0.14) return '这把就跑一次，干脆利落！';
  if (pId === 'rooney') return '硬碰硬，直接跑一次！';
  return '这把不折腾，跑一次定胜负';
}

module.exports = {
  decideRunItTwice,
  PERSONA_RIT_BIAS
};

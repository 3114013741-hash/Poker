'use strict';

const { fastMonteCarloEquity } = require('./fastEval');
const { analyzeBoardAndHand } = require('./boardAnalyzer');
const { getFlopRangeStrategy, allocateHandToFlopStrategy } = require('./flopCbetChartEngine');
const { analyzeMultiwaySpot } = require('./multiwayEngine');
const { evaluateLeadBluff, evaluateCheckRaiseBluff, scoreBluffCandidate, theoreticalBluffShare } = require('./bluffEngine');
const { evaluateBluffCatch, shouldTrapCheckStrongHand, computeMDF, scoreBluffCatcher } = require('./bluffCatchEngine');
const { decidePreflopV2 } = require('./preflopEngine');
const { getBayesianExploitProfile } = require('./exploitEngine');
const { mergePersonaStyleMod, buildPersonaVillainGuessHint } = require('./personaEngine');
const { analyzeMultiStreetStory } = require('./storyEngine');
const {
  classifyRunoutShift,
  planGeometricSizing,
  computeAnalyticalBluffQuota,
  evaluateRiverThinValue,
  evaluateBlockerWeightedDefense
} = require('./turnRiverGameTree');

/**
 * Hold'em AI V3.0 Unified Postflop Solver & /api/gto-eval Review Engine
 *
 * Orchestrates all 5 GTO charts + 5 advanced strategic engines:
 *   1. flopCbetChartEngine  (184 Deep SRP/3BP + 20/30/40BB Short-Stack 49-Flop + Low-Board Donk + Limped Pot)
 *   2. multiwayEngine       (Per-seat 169-class ranges + 3p/4p/5+p C-bet contraction + Closing vs Sandwich)
 *   3. bluffEngine          (b/(1+2b) balanced bluff share + blocker scoring + Full-Board Flop XR + Probe/Delayed)
 *   4. bluffCatchEngine     (MDF 1/(1+b) + blocker-weighted defense + line-inconsistency + 500BB 1-pair moat)
 *   5. storyEngine + turnRiverGameTree (Multi-street story + 6-class runout shift + geometric sizing + river thin value)
 *
 * Strict performance budget: < 2 ms avg (< 10 ms budget), < 512 MB RAM ceiling.
 */

const REVIEW_CACHE_MAX = 200;
const reviewSpotCache = new Map();

function hashString32(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function createSeededRandom(seed) {
  let a = (seed >>> 0) || 1337;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function serializeCardKey(c) {
  if (c && typeof c === 'object') {
    const r = c.rank !== undefined ? c.rank : (c.value !== undefined ? c.value : '');
    const s = c.suit !== undefined ? c.suit : '';
    return `${r}${s}`;
  }
  return String(c === undefined || c === null ? '' : c);
}

function buildReviewCacheKey(ctx) {
  const hole = Array.isArray(ctx.holeCards) ? ctx.holeCards.map(serializeCardKey).join(',') : '';
  const comm = Array.isArray(ctx.community) ? ctx.community.map(serializeCardKey).join(',') : '';
  const oppLine = Array.isArray(ctx.oppActionLine)
    ? ctx.oppActionLine.map(x => (x && typeof x === 'object' ? `${x.phase || ''}:${x.action || ''}:${x.amount || 0}` : String(x))).join('|')
    : '';
  const logTail = Array.isArray(ctx.handActionLog)
    ? `${ctx.handActionLog.length}:${ctx.handActionLog.slice(-6).map(x => (x && typeof x === 'object' ? `${x.phase || ''}:${x.playerId ?? x.actorId ?? ''}:${x.action || ''}:${x.amount || 0}` : String(x))).join('|')}`
    : '';
  const ex = ctx.exProf || null;
  const exSig = ex
    ? `${ex.archetype || ''}:${ex.tag || ''}:${ex.pfShoveMania ? 1 : 0}:${Math.round((ex.shoveWidth || 0) * 100)}:${Math.round((ex.nitScore || 0) * 100)}:${Math.round((ex.maniacScore || 0) * 100)}:${Math.round((ex.stationScore || 0) * 100)}:${Math.round((ex.light3BetScore || 0) * 100)}`
    : '';
  const st = ctx.primaryOppStats || null;
  const stHist = st && Array.isArray(st.pfShoveHist) ? st.pfShoveHist.slice(-6).join('') : '';
  const stSig = st
    ? `${st.hands || 0}:${st.vpip || 0}:${st.pfr || 0}:${st.threeBet || 0}:${st.pfShoveCur ? 1 : 0}:${stHist}`
    : '';

  return [
    ctx.handNumber ?? ctx.handId ?? '',
    ctx.phase || 'preflop',
    hole,
    comm,
    Number(ctx.toCall) || 0,
    Number(ctx.pot) || 0,
    Number(ctx.bb) || 0,
    Number(ctx.chips) || 0,
    Number(ctx.bet) || 0,
    Number(ctx.minRaise) || 0,
    Number(ctx.tableSize) || 6,
    Number(ctx.activeOpps) || 1,
    ctx.pos || '',
    ctx.isIP ? 1 : 0,
    Number(ctx.playersBehindToAct) || 0,
    ctx.isPFA ? 1 : 0,
    ctx.is3BetPot ? 1 : 0,
    ctx.preflopRaiseCount === undefined ? '' : Number(ctx.preflopRaiseCount),
    Math.round(Number(ctx.effStackBB) || 0),
    Number(ctx.limpersInPot) || 0,
    ctx.flopCheckedThrough ? 1 : 0,
    ctx.villainAllIn ? 1 : 0,
    ctx.isTournament ? 1 : 0,
    ctx.heroId ?? '',
    ctx.primaryOppId ?? '',
    ctx.villainPos || '',
    ctx.villainPersonaId || '',
    ctx.userAction || '',
    ctx.rangeTracker ? 1 : 0,
    oppLine,
    logTail,
    exSig,
    stSig
  ].join('#');
}

function cloneReviewResult(res) {
  return {
    ...res,
    mix: res.mix ? { ...res.mix } : res.mix,
    fiveDimReview: res.fiveDimReview ? { ...res.fiveDimReview } : res.fiveDimReview,
    quickSummary: res.quickSummary ? { ...res.quickSummary } : res.quickSummary
  };
}

function pickDominantPreflopBucket(mix, allowFold) {
  const f = allowFold ? Math.max(0, Number(mix.fold) || 0) : 0;
  const c = Math.max(0, Number(mix.call) || 0);
  const r = Math.max(0, Number(mix.raise) || 0);
  const a = Math.max(0, Number(mix.allin) || 0);
  const total = f + c + r + a;
  if (total <= 0) return null;

  const weights = { fold: f, call: c, raise: r, allin: a };
  const order = allowFold ? ['raise', 'call', 'allin', 'fold'] : ['raise', 'call', 'allin'];
  let bestKey = order[0];
  let bestVal = -1;
  for (const k of order) {
    if (weights[k] > bestVal) {
      bestVal = weights[k];
      bestKey = k;
    }
  }
  if (bestVal <= 0) return null;

  let start = 0;
  if (bestKey === 'call') start = f;
  else if (bestKey === 'raise') start = f + c;
  else if (bestKey === 'allin') start = f + c + r;

  const mid = Math.max(0.0001, Math.min(0.9999, (start + bestVal * 0.5) / total));
  return { bucket: bestKey, mid };
}

function inferFlopMultFromKey(key, fallbackMult) {
  if (!key || key === 'chk') return 0;
  if (key === 'allin') return 99;
  const m = String(key).match(/(\d+(?:\.\d+)?)/);
  if (m) {
    const val = Number(m[1]);
    if (Number.isFinite(val) && val > 0) return val > 5 ? val / 100 : val;
  }
  return fallbackMult || 0;
}

function computeGeometricMult(spr, phase) {
  const streetsLeft = phase === 'flop' ? 3 : (phase === 'turn' ? 2 : 1);
  if (spr <= 0.4 || spr > 42) return 0;
  const g = (Math.pow(1 + 2 * spr, 1 / streetsLeft) - 1) / 2;
  return Math.max(0.35, Math.min(1.50, Number(g.toFixed(2))));
}

function normalizeMix4(fold, call, raise, allin, allowFold) {
  const f = allowFold ? Math.max(0, fold) : 0;
  const c = Math.max(0, call);
  const r = Math.max(0, raise);
  const a = Math.max(0, allin);
  const s = f + c + r + a || 1;
  const nf = Math.round((f / s) * 100);
  const nc = Math.round((c / s) * 100);
  const nr = Math.round((r / s) * 100);
  const na = Math.max(0, 100 - nf - nc - nr);
  // Dominant-action snap: a >=90% action is played purely, so Master AI and AI Coach never
  // disagree by independent sampling of a near-pure (value) spot.
  const top = Math.max(nf, nc, nr, na);
  if (top >= 90) {
    return {
      fold: nf === top ? 100 : 0,
      call: nc === top && nf !== top ? 100 : 0,
      raise: nr === top && nf !== top && nc !== top ? 100 : 0,
      allin: na === top && nf !== top && nc !== top && nr !== top ? 100 : 0
    };
  }
  return { fold: nf, call: nc, raise: nr, allin: na };
}

function decideHoldemV2(ctx) {
  const {
    phase = 'preflop',
    community = [],
    holeCards = [],
    toCall = 0,
    pot = 300,
    bb = 200,
    chips = 100000,
    bet = 0,
    minRaise = 200,
    activeOpps = 1,
    pos = 'BTN',
    isIP = true,
    playersBehindToAct = 0,
    isPFA = false,
    is3BetPot = false,
    preflopRaiseCount = undefined,
    effStackBB = 100,
    exProf = null,
    styleMod = null,
    personaId = null,
    tiltLevel = 0,
    roundChips,
    rangeTracker = null,
    multiwayBook = null,
    activeOppIds = [],
    heroId = null,
    primaryOppId = null,
    oppActionLine = [],
    handActionLog = null,
    flopCheckedThrough = false,
    coachDeterministic = false,
    coachSeed = 0
  } = ctx;

  const mergedStyleMod = personaId ? mergePersonaStyleMod(personaId, styleMod, tiltLevel) : styleMod;

  // ===================== A. PREFLOP =====================
  if (phase === 'preflop' || !Array.isArray(community) || community.length < 3) {
    const pfCtx = mergedStyleMod !== styleMod ? { ...ctx, styleMod: mergedStyleMod } : ctx;
    const pfRes = decidePreflopV2(pfCtx);
    if (!coachDeterministic || !pfRes || !pfRes.mix) return pfRes;

    const _toCallPf = Math.max(0, Number(toCall) || 0);
    const _chipsPf = Math.max(0, Number(chips) || 0);
    const _bbPf = Math.max(1, Number(bb) || 2);
    const _minRaisePf = Number(minRaise) || _bbPf;
    const dom = pickDominantPreflopBucket(pfRes.mix, _toCallPf > 0);
    if (!dom) return pfRes;

    let expectedAct = dom.bucket;
    if (expectedAct === 'raise' && _chipsPf <= _toCallPf + _minRaisePf * 0.5) expectedAct = 'allin';
    if (expectedAct === 'call' && _toCallPf === 0) expectedAct = 'check';
    if (expectedAct === 'call' && _toCallPf >= _chipsPf) expectedAct = 'allin';
    if (expectedAct === 'fold' && _toCallPf === 0) expectedAct = 'check';
    if (pfRes.action === expectedAct) return pfRes;

    const origRandPf = Math.random;
    try {
      Math.random = () => dom.mid;
      return decidePreflopV2(pfCtx);
    } finally {
      Math.random = origRandPf;
    }
  }

  // ===================== B. POSTFLOP SETUP =====================
  const _bb = Math.max(1, bb || 2);
  const _pot = Math.max(_bb, pot || _bb);
  const _toCall = Math.max(0, toCall || 0);
  const maxTotal = (bet || 0) + (chips || 0);
  const currentBet = (bet || 0) + _toCall;
  const minRaiseTotal = Math.min(maxTotal, currentBet + Math.max(_bb, minRaise || _bb));
  const _round = typeof roundChips === 'function' ? roundChips : (v => Math.max(_bb, Math.round(v)));
  const _effBB = Math.max(1, effStackBB || (maxTotal / _bb));
  const spr = (_effBB * _bb) / _pot;
  const betRatio = _toCall / _pot;
  const isDeep = _effBB > 200 || spr > 18;
  const isRiver = phase === 'river';
  const isFlop = phase === 'flop';

  const baseEx = exProf || {
    archetype: 'balanced', tag: '均衡型',
    maniacScore: 0, stationScore: 0, nitScore: 0,
    bluffShift: 0, valShift: 0, callShift: 0, trapFreq: 0.08,
    foldToBetEst: 0.43, foldToCbetEst: 0.45, riverAggEst: 0.30, postOverbetEst: 0.08
  };
  const sm = mergedStyleMod || { bluffMod: 0, callMod: 0, valMod: 0, trapBonus: 0, sizeBias: 1.0 };
  const ex = sm.trapBonus > 0
    ? { ...baseEx, trapFreq: Math.min(0.32, (baseEx.trapFreq || 0.08) + sm.trapBonus) }
    : baseEx;

  const info = analyzeBoardAndHand(holeCards, community);
  const mw = analyzeMultiwaySpot({
    activeOpps: activeOpps || 1,
    isIP,
    playersBehindToAct,
    phase,
    multiwayBook,
    activeOppIds
  });
  const blockerEval = scoreBluffCandidate(info);

  // Compute Bayesian Range Equity + Range/Nut Advantage (seeded & higher precision for Coach to eliminate jitter)
  let eq = 0.5;
  let rangeAdv = 0;
  let nutAdv = 0;
  let usedRangeTracker = false;

  const origRandEq = Math.random;
  if (coachDeterministic) {
    Math.random = createSeededRandom(coachSeed || 1337);
  }
  try {
    if (rangeTracker && primaryOppId !== null && primaryOppId !== undefined) {
      const iters = coachDeterministic ? 480 : 280;
      const rRes = rangeTracker.computeEquityAndAdvantage(heroId, primaryOppId, holeCards, community, activeOpps || 1, iters);
      eq = rRes.equity;
      rangeAdv = rRes.rangeAdv;
      nutAdv = rRes.nutAdv;
      usedRangeTracker = true;
    } else {
      const iters = coachDeterministic ? 800 : 420;
      eq = fastMonteCarloEquity(holeCards, community, activeOpps || 1, iters);
    }
  } finally {
    if (coachDeterministic) Math.random = origRandEq;
  }

  // Synthesize Multi-Street Story, Board Ownership & Credible Story Guard (< 0.05 ms)
  const inferredPfRaiseCount = preflopRaiseCount !== undefined
    ? Number(preflopRaiseCount)
    : (is3BetPot ? 2 : (isPFA ? 1 : 1));
  const story = analyzeMultiStreetStory({
    phase,
    community,
    boardInfo: info,
    toCall: _toCall,
    pot: _pot,
    bb: _bb,
    isIP,
    isPFA,
    is3BetPot,
    preflopRaiseCount: inferredPfRaiseCount,
    flopCheckedThrough,
    handActionLog,
    heroId,
    primaryOppId,
    oppActionLine,
    rangeAdv,
    nutAdv,
    activeOpps: activeOpps || 1
  });

  // V3.0 Analytical 6-Class Turn/River Runout Shift Matrix (< 0.03 ms)
  const runoutShift = !isFlop
    ? classifyRunoutShift({ community, boardInfo: info, isPFA, story, phase })
    : null;
  if (runoutShift) {
    rangeAdv += runoutShift.rangeAdvShift;
    nutAdv += runoutShift.nutAdvShift;
  }

  // Equity Realization (EqR)
  let eqR = 1.0 + (mw.isClosingPosition ? 0.045 : (isIP ? 0.025 : -0.045));
  if (mw.isMultiway) eqR -= Math.min(0.08, (mw.totalInPot - 2) * 0.03);
  if (mw.isSandwiched) eqR -= 0.025;
  if (isDeep && !isRiver) {
    if (info.hasFlushDraw || info.hasOESD || info.handTier === 'NUTS_STRONG') eqR += 0.05;
    else if (info.effectiveMadeCat === 1 && !info.isOverpair) eqR -= 0.07;
  }
  const realizedEq = Math.max(0.02, Math.min(0.98, eq * eqR));

  // ===================== C. FLOP FIRST-TO-ACT: 5-TABLE GTO SOLVER CHART ROUTER =====================
  let flopChartReport = null;
  if (isFlop && _toCall === 0 && chips > _bb) {
    const chartRes = getFlopRangeStrategy({
      community,
      pos,
      isIP,
      isPFA,
      is3BetPot,
      preflopRaiseCount,
      activeOpps: activeOpps || 1,
      effStackBB: _effBB,
      story
    });
    if (chartRes) {
      const allocArgs = {
        handTier: info.handTier,
        boardInfo: info,
        exploitProfile: ex,
        effStackBB: _effBB,
        spr,
        equity: realizedEq,
        rangeAdv,
        activeOpps: activeOpps || 1,
        isSandwiched: mw.isSandwiched,
        blockerBluffScore: blockerEval.score,
        styleMod: sm
      };
      let alloc = allocateHandToFlopStrategy(chartRes, allocArgs);

      if (coachDeterministic && alloc && alloc.bestKey && alloc.pickedKey !== alloc.bestKey && alloc.handDist) {
        const entries = Object.entries(alloc.handDist);
        const totalW = entries.reduce((acc, [, v]) => acc + Math.max(0, Number(v) || 0), 0);
        if (totalW > 0) {
          let cum = 0;
          let targetMid = null;
          for (const [k, v] of entries) {
            const w = Math.max(0, Number(v) || 0);
            if (k === alloc.bestKey && w > 0) {
              targetMid = Math.max(0.0001, Math.min(0.9999, (cum + w * 0.5) / totalW));
              break;
            }
            cum += w;
          }
          if (targetMid !== null) {
            const origRandFlop = Math.random;
            try {
              Math.random = () => targetMid;
              const retryAlloc = allocateHandToFlopStrategy(chartRes, allocArgs);
              if (retryAlloc && retryAlloc.pickedKey === alloc.bestKey) {
                alloc = retryAlloc;
              } else {
                alloc = {
                  ...alloc,
                  pickedKey: alloc.bestKey,
                  pickedMult: inferFlopMultFromKey(alloc.bestKey, alloc.pickedMult)
                };
              }
            } finally {
              Math.random = origRandFlop;
            }
          }
        }
      }

      flopChartReport = {
        canonicalKey: chartRes.key,
        sourceTable: chartRes.sourceTable,
        matchLevel: chartRes.matchLevel,
        matchDesc: chartRes.matchDesc,
        neighbors: chartRes.neighbors,
        spotType: chartRes.spotType,
        textureTag: chartRes.features.textureTag,
        shortStackShifted: chartRes.shortStackShifted,
        stackBand: chartRes.stackBand || 'deep',
        isDonkNode: chartRes.isDonkNode,
        donkTriggered: chartRes.donkTriggered,
        isOopSrpPfa: !!chartRes.isOopSrpPfa,
        regime: alloc.regime,
        handTier: alloc.handTier,
        rangeDist: alloc.rangeDist,
        handDist: alloc.handDist,
        bestKey: alloc.bestKey,
        pickedKey: alloc.pickedKey
      };

      const pickedMult = alloc.pickedMult;
      const chkPct = alloc.handDist.chk || 0;
      const allinPct = alloc.handDist.allin || 0;
      const raisePct = Math.max(0, 100 - chkPct - allinPct);
      const uiMix = normalizeMix4(0, chkPct, raisePct, allinPct, false);
      const rangeMeta = {
        rangeAdv: Number(rangeAdv.toFixed(4)),
        nutAdv: Number(nutAdv.toFixed(4)),
        usedRangeTracker,
        storyReport: story,
        runoutShift
      };

      if (alloc.pickedKey === 'chk' || pickedMult <= 0) {
        return {
          action: 'check',
          raiseTo: 0,
          realizedEq,
          evDiffBB: Number(((realizedEq * _pot) / _bb).toFixed(1)),
          foldEq: 0,
          spr,
          ...rangeMeta,
          mix: uiMix,
          flopChart: flopChartReport,
          boardInfo: info,
          multiwayInfo: mw,
          summary: `[${chartRes.matchDesc}·${mw.posDesc}] ${chartRes.spotType} 持[${info.handLabel}/${info.handTier}]，表策略=${alloc.regime}，执行过牌控池（理论过牌 ${Math.round(alloc.rangeDist.chk || 0)}% · 本手过牌 ${Math.round(chkPct)}%）。`
        };
      }

      if (alloc.pickedKey === 'allin' || pickedMult >= 50) {
        return {
          action: 'allin',
          raiseTo: maxTotal,
          realizedEq,
          evDiffBB: Number(((realizedEq - 0.45) * 4).toFixed(1)),
          foldEq: 0.48,
          spr,
          ...rangeMeta,
          mix: uiMix,
          flopChart: flopChartReport,
          boardInfo: info,
          multiwayInfo: mw,
          summary: `[${chartRes.matchDesc}·短码全下] ${chartRes.spotType} 持[${info.handLabel}]，有效后手 ${Math.round(_effBB)}BB 触发短码翻牌全下。`
        };
      }

      const betSize = Math.min(chips, Math.max(minRaise || _bb, _round(_pot * pickedMult)));
      const raiseTo = Math.min(maxTotal, Math.max(minRaiseTotal, (bet || 0) + betSize));
      const pctLabel = Math.round(pickedMult * 100);
      return {
        action: raiseTo >= maxTotal ? 'allin' : 'raise',
        raiseTo,
        realizedEq,
        evDiffBB: Number(Math.max(0.2, (realizedEq - 0.35) * (_pot / _bb) * 0.45).toFixed(1)),
        foldEq: Math.min(0.65, 0.25 + pickedMult * 0.28),
        spr,
        ...rangeMeta,
        mix: uiMix,
        flopChart: flopChartReport,
        boardInfo: info,
        multiwayInfo: mw,
        summary: `[${chartRes.matchDesc}·${mw.posDesc}] ${chartRes.spotType}${chartRes.isLowBoardCounterDonk ? '·低牌面防守反抢Donk' : (chartRes.donkTriggered ? '·大盲低面Donk' : '')}，持[${info.handLabel}/${info.handTier}] 分配至 ${pctLabel}% 池（${alloc.pickedKey} · 剥削:${ex.tag}）。`
      };
    }
  }

  // Deterministic majority-rule probe for AI Coach (bots keep full mixed GTO sampling!)
  const origRandDec = Math.random;
  if (coachDeterministic) {
    Math.random = () => 0.5;
  }
  try {
    // ===================== D. TURN / RIVER FIRST-TO-ACT (toCall === 0): ANALYTICAL GAME-TREE LAYER =====================
    if (_toCall === 0) {
      if (chips <= _bb) {
        return {
          action: 'check', raiseTo: 0, realizedEq, evDiffBB: Number(((realizedEq * _pot) / _bb).toFixed(1)),
          foldEq: 0, spr, mix: { fold: 0, call: 100, raise: 0, allin: 0 }, boardInfo: info, multiwayInfo: mw, storyReport: story, runoutShift,
          summary: `[V3·${phase}] 筹码不足，过牌摊牌。`
        };
      }

      // 1. Bounded Slow-Play Trap Check (reduced after Flop XX so strong hands don't check-down!)
      const trapDec = shouldTrapCheckStrongHand({ phase, boardInfo: info, exploitProfile: ex, isMultiway: mw.isMultiway });
      const allowTrap = trapDec.trap && !(flopCheckedThrough && Math.random() < 0.70);
      if (allowTrap) {
        return {
          action: 'check', raiseTo: 0, realizedEq, evDiffBB: Number(((realizedEq * _pot) / _bb + 0.6).toFixed(1)),
          foldEq: 0, spr, mix: { fold: 0, call: Math.round(trapDec.prob * 100), raise: Math.round((1 - trapDec.prob) * 100), allin: 0 },
          boardInfo: info, multiwayInfo: mw, storyReport: story, runoutShift,
          summary: `[V3·${phase}·陷阱保护] 对抗【${ex.tag}】，以 ${Math.round(trapDec.prob * 100)}% 混合频率用[${info.handLabel}]过牌慢打设套。`
        };
      }

      // 2. Geometric Value Betting (exact g = ((2*SPR+1)^(1/n)-1)/2 on polarized spots; 500BB 1-pair moat preserved!)
      const geoPlan = planGeometricSizing(spr, phase, {
        isPolarized: info.handTier === 'NUTS_STRONG' && !mw.isMultiway && (nutAdv >= 0.03 || story.coherentBarrelBoost >= 0.10 || (runoutShift && runoutShift.favorsHero) || ex.stationScore >= 0.30),
        isDeep,
        isOnePair: info.effectiveMadeCat === 1,
        isMultiway: mw.isMultiway
      });
      const runoutTighten = (runoutShift && runoutShift.isScaryForOnePair && info.effectiveMadeCat === 1) ? 0.05 : 0;
      const storyDiscount = (story.isProbeSpot || story.isDelayedCbetSpot || story.isLimpedPotLeadSpot || story.isTurnDefenderDonkSpot) ? 0.045 : 0;
      const valThresh = (isRiver ? 0.56 : 0.52) + runoutTighten + mw.valueThreshAdd * 0.55 - storyDiscount - ex.stationScore * 0.08 + (sm.valMod || 0);

      const eligibleValue = info.handTier === 'NUTS_STRONG' ||
        (info.handTier === 'TOP_PAIR_GOOD' && realizedEq >= valThresh && !(mw.isSandwiched && realizedEq < 0.64));

      if (eligibleValue) {
        let chosenMult;
        let v3Tag = '';
        if (spr <= 1.15) {
          chosenMult = spr;
        } else if (info.handTier === 'NUTS_STRONG') {
          chosenMult = geoPlan.mult;
          if (geoPlan.isOverbet && !info.fourFlush && !info.fourStraight && !mw.isMultiway) {
            v3Tag = 'geometric_overbet';
          }
        } else {
          // TOP_PAIR_GOOD: 500BB deep-stack pot control (never overbet 1 pair at high SPR!)
          chosenMult = isDeep
            ? (isRiver ? (realizedEq >= 0.68 ? 0.55 : 0.38) : 0.50)
            : (mw.isMultiway ? 0.48 : (isRiver ? 0.55 : 0.58));
        }

        // Heavy-cannon persona sizing preference (e.g. Rooney): step up strong value sizing toward 75%/100%/125% (never violates 500BB single-pair moat)
        const hcBias = Math.max(0, Math.min(0.45, Number(sm.heavyCannonBias) || 0));
        if (hcBias > 0 && spr > 1.15 && !mw.isMultiway) {
          if (info.handTier === 'NUTS_STRONG') {
            chosenMult = Math.min(1.45, Math.max(0.85, chosenMult * (1 + hcBias * 0.40)));
          } else if (info.handTier === 'TOP_PAIR_GOOD' && !isDeep) {
            chosenMult = Math.min(0.82, chosenMult * (1 + hcBias * 0.35));
          }
        }

        const checkBackProb = (info.handTier === 'TOP_PAIR_GOOD' && (info.fourFlush || info.fourStraight))
          ? 0.38
          : ((info.handTier === 'TOP_PAIR_GOOD' && (mw.isSandwiched || (isDeep && !isIP && isRiver && realizedEq < 0.64))) ? 0.22 : 0.08);
        // Near-pure value spots (<=10% check-back) are played purely so Coach & Master never diverge by sampling noise
        if (checkBackProb > 0.10 && Math.random() < checkBackProb) {
          return {
            action: 'check', raiseTo: 0, realizedEq, evDiffBB: Number(((realizedEq * _pot) / _bb).toFixed(1)),
            foldEq: 0, spr, mix: normalizeMix4(0, Math.round(checkBackProb * 100), Math.round((1 - checkBackProb) * 100), 0, false),
            boardInfo: info, multiwayInfo: mw, storyReport: story, runoutShift,
            summary: `[V3·${phase}·${mw.posDesc}·SPR ${spr.toFixed(1)}] 持[${info.handLabel}] 混合过牌控池。`
          };
        }

        const betSize = Math.min(chips, Math.max(minRaise || _bb, _round(_pot * chosenMult)));
        const raiseTo = Math.min(maxTotal, Math.max(minRaiseTotal, (bet || 0) + betSize));
        const isJam = raiseTo >= maxTotal;
        return {
          action: isJam ? 'allin' : 'raise',
          raiseTo,
          realizedEq,
          evDiffBB: Number(Math.max(0.4, (realizedEq - 0.5) * (betSize / _bb) * 1.1).toFixed(1)),
          foldEq: 0.38,
          spr,
          v3Tag,
          geoPlan,
          mix: normalizeMix4(0, Math.round(checkBackProb * 100), isJam ? 0 : Math.round((1 - checkBackProb) * 100), isJam ? Math.round((1 - checkBackProb) * 100) : 0, false),
          boardInfo: info,
          multiwayInfo: mw,
          storyReport: story,
          runoutShift,
          summary: `[V3·${phase}·${runoutShift ? runoutShift.runoutClassCn : mw.posDesc}·SPR ${spr.toFixed(1)}] 持[${info.handLabel}] 范围胜率 ${Math.round(realizedEq * 100)}%，${v3Tag === 'geometric_overbet' ? geoPlan.label : `价值下注 ${Math.round((betSize / _pot) * 100)}% 池`}（剥削:${ex.tag}）。`
        };
      }

      // 2.3. V3.0 Dedicated River Thin Value Engine (extract 33%-55% from capped opponents!)
      if (isRiver) {
        const thinRiver = evaluateRiverThinValue({
          boardInfo: info,
          story,
          multiwayInfo: mw,
          exploitProfile: ex,
          realizedEq,
          runoutShift,
          isDeep,
          isIP
        });
        if (thinRiver.shouldBet && thinRiver.sizingMult > 0) {
          const betSize = Math.min(chips, Math.max(minRaise || _bb, _round(_pot * thinRiver.sizingMult)));
          const raiseTo = Math.min(maxTotal, Math.max(minRaiseTotal, (bet || 0) + betSize));
          const isJam = raiseTo >= maxTotal;
          return {
            action: isJam ? 'allin' : 'raise',
            raiseTo,
            realizedEq,
            evDiffBB: Number(Math.max(0.3, (realizedEq - 0.48) * (betSize / _bb)).toFixed(1)),
            foldEq: 0.28,
            spr,
            v3Tag: 'river_thin_value',
            mix: normalizeMix4(0, Math.round((1 - thinRiver.prob) * 100), isJam ? 0 : Math.round(thinRiver.prob * 100), isJam ? Math.round(thinRiver.prob * 100) : 0, false),
            boardInfo: info,
            multiwayInfo: mw,
            storyReport: story,
            runoutShift,
            summary: `[V3·河牌薄价值] 持[${info.handLabel}] ${thinRiver.reason}。`
          };
        }
      }

      // 2.5. Turn Thin Value / Probe / Delayed C-Bet / Limped Lead for MEDIUM_SDV
      if (!isRiver && info.handTier === 'MEDIUM_SDV' && !info.fourFlush && !info.fourStraight) {
        const hasNarrativeWindow = story.isProbeSpot || story.isDelayedCbetSpot || story.isLimpedPotLeadSpot || story.isTurnDefenderDonkSpot;
        const thinEqReq = hasNarrativeWindow ? (mw.isMultiway ? 0.35 : 0.43) : (mw.isMultiway ? 0.43 : 0.51);
        if (realizedEq >= thinEqReq && !(mw.isSandwiched && realizedEq < 0.52)) {
          let thinProb = hasNarrativeWindow
            ? (mw.isMultiway ? 0.48 : 0.70)
            : (mw.isMultiway ? 0.32 : 0.50);
          if (ex.stationScore >= 0.30) thinProb += 0.12;
          if (ex.nitScore >= 0.30) thinProb += 0.08;
          if (mw.isSandwiched) thinProb *= 0.72;
          thinProb = Math.max(0.14, Math.min(0.78, thinProb));

          if (Math.random() < thinProb) {
            const thinMult = hasNarrativeWindow ? 0.50 : 0.40;
            const betSize = Math.min(chips, Math.max(minRaise || _bb, _round(_pot * thinMult)));
            const raiseTo = Math.min(maxTotal, Math.max(minRaiseTotal, (bet || 0) + betSize));
            const isJam = raiseTo >= maxTotal;
            const tag = story.isProbeSpot ? '封顶试探薄价值(Probe)'
              : (story.isDelayedCbetSpot ? '延迟持续薄价值(Delayed)'
                : (story.isLimpedPotLeadSpot ? '平跟池保护领打' : '中等成牌薄价值/保护'));
            return {
              action: isJam ? 'allin' : 'raise',
              raiseTo,
              realizedEq,
              evDiffBB: Number(Math.max(0.25, (realizedEq - 0.45) * (betSize / _bb)).toFixed(1)),
              foldEq: 0.32,
              spr,
              mix: normalizeMix4(0, Math.round((1 - thinProb) * 100), isJam ? 0 : Math.round(thinProb * 100), isJam ? Math.round(thinProb * 100) : 0, false),
              boardInfo: info,
              multiwayInfo: mw,
              storyReport: story,
              runoutShift,
              summary: `[V3·${phase}·${tag}] 持[${info.handLabel}] 胜率 ${Math.round(realizedEq * 100)}%，下注 ${Math.round((betSize / _pot) * 100)}% 池拿薄价值并拒绝免费牌。`
            };
          }
        }
      }

      // 3. Dedicated Bluffing Engine (analytical alpha=B/(B+P) + blocker scoring + Probe/Delayed C-Bet + Credible Story Guard)
      const isDelayedCbetSpot = (phase === 'turn' && flopCheckedThrough && (isIP || isPFA)) || story.isDelayedCbetSpot;
      const bluffDec = evaluateLeadBluff({
        phase,
        boardInfo: info,
        exploitProfile: ex,
        multiwayInfo: mw,
        isPFA,
        isDelayedCbetSpot,
        rangeAdv,
        nutAdv,
        spr,
        styleMod: sm,
        story
      });

      if (bluffDec.shouldBluff && bluffDec.sizingMult > 0) {
        const betSize = Math.min(chips, Math.max(minRaise || _bb, _round(_pot * bluffDec.sizingMult)));
        const raiseTo = Math.min(maxTotal, Math.max(minRaiseTotal, (bet || 0) + betSize));
        // Deep-stack sanity: never shove 500BB as a bluff
        if (betSize <= _pot * 1.55) {
          const isGeoOb = bluffDec.sizingMult >= 1.05;
          return {
            action: raiseTo >= maxTotal ? 'allin' : 'raise',
            raiseTo,
            realizedEq,
            evDiffBB: 0.4,
            foldEq: Math.min(0.68, 0.36 + bluffDec.sizingMult * 0.22),
            spr,
            v3Tag: isGeoOb ? 'geometric_overbet' : '',
            mix: normalizeMix4(0, Math.round((1 - bluffDec.bluffFreq) * 100), Math.round(bluffDec.bluffFreq * 100), 0, false),
            boardInfo: info,
            multiwayInfo: mw,
            bluffReport: bluffDec,
            storyReport: story,
            runoutShift,
            summary: `[V3·${phase}·解析极化诈唬] 持[${info.handLabel}] ${bluffDec.reason}，下注 ${Math.round(bluffDec.sizingMult * 100)}% 池。`
          };
        }
      }

      // Default Check (preserve true mixed strategy frequency when bluff candidate chose majority check)
      const fallbackCheckMix = (bluffDec && !bluffDec.storyGuarded && bluffDec.bluffFreq > 0 && bluffDec.bluffFreq <= 0.5 && bluffDec.sizingMult > 0)
        ? normalizeMix4(0, Math.round((1 - bluffDec.bluffFreq) * 100), Math.round(bluffDec.bluffFreq * 100), 0, false)
        : { fold: 0, call: 100, raise: 0, allin: 0 };

      return {
        action: 'check', raiseTo: 0, realizedEq, evDiffBB: Number(((realizedEq * _pot) / _bb).toFixed(1)),
        foldEq: 0, spr, mix: fallbackCheckMix, boardInfo: info, multiwayInfo: mw, storyReport: story, runoutShift,
        bluffReport: bluffDec && bluffDec.storyGuarded ? bluffDec : undefined,
        summary: `[V3·${phase}·${mw.posDesc}·SPR ${spr.toFixed(1)}] 持[${info.handLabel}] ${bluffDec && bluffDec.storyGuarded ? bluffDec.reason : `范围胜率 ${Math.round(realizedEq * 100)}%，过牌控池实现摊牌权益`}。`
      };
    }

    // ===================== E. FACING A BET / RAISE (toCall > 0): BLOCKER-WEIGHTED MDF & FULL-BOARD CHECK-RAISE =====================
    const facingRaise = (bet || 0) > 0;
    const blockerDef = evaluateBlockerWeightedDefense({ boardInfo: info, phase, runoutShift });
    const catchEval = evaluateBluffCatch({
      phase,
      betRatio,
      toCall: _toCall,
      pot: _pot,
      bb: _bb,
      chips,
      spr,
      effStackBB: _effBB,
      isIP,
      facingRaise,
      realizedEq,
      boardInfo: info,
      exploitProfile: ex,
      multiwayInfo: mw,
      oppActionLine,
      usedRangeTracker,
      styleMod: sm,
      story,
      blockerDefAdj: blockerDef.adj
    });

    // Value Raise OR Full-Board OOP Check-Raise (vs small/medium Flop C-bets) OR Balanced Semi-Bluff XR
    const canRaise = chips > _toCall + (minRaise || _bb) * 0.5;
    let wantValueRaise = false;
    let lowBoardValueXr = false;
    let fullBoardSmallCbetXr = false;
    let xrBluffDec = { shouldRaiseBluff: false, freq: 0, reason: '' };

    if (canRaise) {
      if (info.isNutOrNearNut || (info.effectiveMadeCat >= 3 && !info.fourFlush) || (info.isTwoPair && !info.flushPresent && !info.fourStraight && !facingRaise && !mw.isSandwiched)) {
        wantValueRaise = true;
      } else if (story.isLowBoardXrSpot && !facingRaise && !mw.isSandwiched) {
        if (info.isSet || info.isTwoPair || info.isOverpair) {
          wantValueRaise = true;
          lowBoardValueXr = true;
        } else if (info.handTier === 'TOP_PAIR_GOOD' && catchEval.effCallEq >= 0.56 && Math.random() < 0.42) {
          wantValueRaise = true;
          lowBoardValueXr = true;
        }
      } else if (isFlop && !facingRaise && !isIP && !mw.isSandwiched && betRatio <= 0.65) {
        // V3.0 Full-Board Value Check-Raise vs small/medium Flop C-bets (lifts HU Flop XR into 10-16%!)
        const isSmallCbet = betRatio <= 0.48;
        if (info.isSet || info.isTwoPair || info.isOverpair) {
          wantValueRaise = Math.random() < (isSmallCbet ? 0.82 : 0.65);
          fullBoardSmallCbetXr = wantValueRaise;
        } else if (info.handTier === 'TOP_PAIR_GOOD' && catchEval.effCallEq >= 0.60) {
          const dynamicBoard = info.isTwoTone || info.wetness >= 0.45 || info.straightBoard;
          const tpXrProb = isSmallCbet ? (dynamicBoard ? 0.42 : 0.24) : (dynamicBoard ? 0.22 : 0.10);
          if (Math.random() < tpXrProb) {
            wantValueRaise = true;
            fullBoardSmallCbetXr = true;
          }
        }
      } else if (!isDeep && !mw.isMultiway && spr <= 2.4 && info.handTier === 'TOP_PAIR_GOOD' && catchEval.effCallEq >= 0.68) {
        wantValueRaise = true;
      }
      if (!wantValueRaise) {
        xrBluffDec = evaluateCheckRaiseBluff({
          phase,
          boardInfo: info,
          betRatio,
          exploitProfile: ex,
          multiwayInfo: mw,
          facingRaise,
          story,
          isIP
        });
      }
    }

    if (wantValueRaise || xrBluffDec.shouldRaiseBluff) {
      const raiseMult = spr <= 2.0 ? 99 : (isRiver ? 2.5 : (betRatio <= 0.45 ? 3.3 : 2.7));
      const targetTo = raiseMult >= 50
        ? maxTotal
        : Math.min(maxTotal, Math.max(minRaiseTotal, _round(Math.max(currentBet * raiseMult, currentBet + _pot * 0.65))));
      const cappedTo = (isDeep && !info.isNutOrNearNut && targetTo > currentBet + _pot * 2.2)
        ? Math.min(maxTotal, Math.max(minRaiseTotal, _round(currentBet + _pot * 1.45)))
        : targetTo;

      if (cappedTo > currentBet) {
        const isJam = cappedTo >= maxTotal;
        const rMix = wantValueRaise
          ? normalizeMix4(0, 22, isJam ? 0 : 78, isJam ? 78 : 0, true)
          : normalizeMix4(25, 45, isJam ? 0 : 30, isJam ? 30 : 0, true);
        const v3Tag = (fullBoardSmallCbetXr || xrBluffDec.isFullBoardSmallCbetXr) ? 'full_board_xr' : '';
        return {
          action: isJam ? 'allin' : 'raise',
          raiseTo: cappedTo,
          realizedEq: catchEval.effCallEq,
          evDiffBB: Number(Math.max(0.6, (catchEval.effCallEq - catchEval.potOdds) * (_pot / _bb)).toFixed(1)),
          foldEq: xrBluffDec.shouldRaiseBluff ? 0.48 : 0.35,
          spr,
          v3Tag,
          mix: rMix,
          boardInfo: info,
          multiwayInfo: mw,
          bluffCatchReport: catchEval,
          storyReport: story,
          runoutShift,
          summary: `[V3·${phase}·${mw.posDesc}] 持[${info.handLabel}] 面对 ${Math.round(betRatio * 100)}% 池，执行${lowBoardValueXr ? '低小面防守方强牌过牌加注反打' : (fullBoardSmallCbetXr ? '面对小注全牌面价值过牌加注反打' : (wantValueRaise ? '强牌价值反加' : xrBluffDec.reason))}（范围胜率 ${Math.round(catchEval.effCallEq * 100)}%）。`
        };
      }
    }

    if (catchEval.shouldCall) {
      const edge = catchEval.effCallEq - catchEval.potOdds;
      const callMix = edge > 0.10 ? normalizeMix4(5, 90, 5, 0, true) : normalizeMix4(30, 70, 0, 0, true);
      const isAllInCall = _toCall >= chips;
      const blkNote = [catchEval.unblockerNote, blockerDef.note].filter(Boolean).join(' · ');
      return {
        action: isAllInCall ? 'allin' : 'call',
        raiseTo: isAllInCall ? maxTotal : 0,
        realizedEq: catchEval.effCallEq,
        evDiffBB: Number(Math.max(0.1, catchEval.evCall / _bb).toFixed(1)),
        foldEq: 0,
        spr,
        v3Tag: isAllInCall ? 'call_allin' : '',
        mix: callMix,
        boardInfo: info,
        multiwayInfo: mw,
        bluffCatchReport: catchEval,
        storyReport: story,
        runoutShift,
        summary: `[V3·${phase}·抓鸡引擎] 持[${info.handLabel}]${blkNote ? `(${blkNote})` : ''} 面对 ${Math.round(betRatio * 100)}% 池（MDF ${Math.round(catchEval.effMdf * 100)}%），${catchEval.lineTag ? catchEval.lineTag + '，' : ''}实效胜率 ${Math.round(catchEval.effCallEq * 100)}% > 赔率 ${Math.round(catchEval.potOdds * 100)}%，正 EV 跟注。`
      };
    }

    return {
      action: 'fold',
      raiseTo: 0,
      realizedEq: catchEval.effCallEq,
      evDiffBB: 0,
      foldEq: 0,
      spr,
      mix: normalizeMix4(85, 15, 0, 0, true),
      boardInfo: info,
      multiwayInfo: mw,
      bluffCatchReport: catchEval,
      storyReport: story,
      runoutShift,
      summary: `[V3·${phase}·抓鸡引擎] 持[${info.handLabel}] 面对 ${Math.round(betRatio * 100)}% 池（MDF ${Math.round(catchEval.effMdf * 100)}%${catchEval.deepOnePairFold ? ' · 500BB单对护城河' : ''}），实效胜率 ${Math.round(catchEval.effCallEq * 100)}% < 赔率 ${Math.round(catchEval.potOdds * 100)}%，纪律弃牌止损。`
    };
  } finally {
    if (coachDeterministic) Math.random = origRandDec;
  }
}

/**
 * Upgraded /api/gto-eval 5-Dimension Review Evaluator:
 * Deterministic main-line recommendation + same-spot cache (never flips on Refresh!),
 * exposing exact 5-table Solver Chart lookup + plain-Chinese commentary on Multiway balance,
 * Bluff/Value ratio b/(1+2b), Blockers, and MDF Bluff-Catching.
 */
function evaluateSpotForReviewV2(ctx) {
  const cacheKey = buildReviewCacheKey(ctx);
  const cached = reviewSpotCache.get(cacheKey);
  if (cached) {
    reviewSpotCache.delete(cacheKey);
    reviewSpotCache.set(cacheKey, cached);
    return cloneReviewResult(cached);
  }

  const coachSeed = hashString32(cacheKey);
  // AI Coach MUST stay 100% objective V3.0 GTO for Hero — deterministic main line & never tinted by Hero's chosen avatar persona!
  const dec = decideHoldemV2({
    ...ctx,
    personaId: null,
    tiltLevel: 0,
    styleMod: null,
    coachDeterministic: true,
    coachSeed
  });
  const bInfo = dec.boardInfo || analyzeBoardAndHand(ctx.holeCards, ctx.community);
  const mw = dec.multiwayInfo || analyzeMultiwaySpot({
    activeOpps: ctx.activeOpps || 1,
    isIP: !!ctx.isIP,
    playersBehindToAct: ctx.playersBehindToAct || 0,
    phase: ctx.phase || 'flop'
  });

  const story = dec.storyReport || analyzeMultiStreetStory({
    phase: ctx.phase || 'preflop',
    community: ctx.community || [],
    boardInfo: bInfo,
    toCall: Number(ctx.toCall) || 0,
    pot: Math.max(1, Number(ctx.pot) || 1),
    bb: Math.max(1, Number(ctx.bb) || 200),
    isIP: !!ctx.isIP,
    isPFA: !!ctx.isPFA,
    is3BetPot: !!ctx.is3BetPot,
    preflopRaiseCount: ctx.preflopRaiseCount !== undefined ? Number(ctx.preflopRaiseCount) : (ctx.is3BetPot ? 2 : (ctx.isPFA ? 1 : 1)),
    flopCheckedThrough: !!ctx.flopCheckedThrough,
    handActionLog: ctx.handActionLog || null,
    heroId: ctx.heroId,
    primaryOppId: ctx.primaryOppId,
    oppActionLine: ctx.oppActionLine || [],
    rangeAdv: dec.rangeAdv || 0,
    nutAdv: dec.nutAdv || 0,
    activeOpps: ctx.activeOpps || 1
  });

  // Always compute Flop Chart reference on flop/turn/river (using first 3 community cards!) so review displays exact canonical flop key!
  let flopChart = dec.flopChart || null;
  if (!flopChart && Array.isArray(ctx.community) && ctx.community.length >= 3) {
    const raw = getFlopRangeStrategy({
      community: ctx.community.slice(0, 3),
      pos: ctx.pos || (ctx.isIP ? 'BTN' : 'BB'),
      isIP: !!ctx.isIP,
      isPFA: !!ctx.isPFA,
      is3BetPot: !!ctx.is3BetPot,
      preflopRaiseCount: ctx.preflopRaiseCount,
      activeOpps: ctx.activeOpps || 1,
      effStackBB: ctx.effStackBB || 100,
      story
    });
    if (raw) {
      const alloc = allocateHandToFlopStrategy(raw, {
        handTier: bInfo.handTier,
        boardInfo: bInfo,
        exploitProfile: ctx.exProf || null,
        effStackBB: ctx.effStackBB || 100,
        spr: dec.spr || 10,
        equity: dec.realizedEq || 0.5,
        activeOpps: ctx.activeOpps || 1,
        isSandwiched: mw.isSandwiched
      });
      flopChart = {
        canonicalKey: raw.key,
        sourceTable: raw.sourceTable,
        matchLevel: raw.matchLevel,
        matchDesc: raw.matchDesc,
        neighbors: raw.neighbors,
        spotType: raw.spotType,
        textureTag: raw.features.textureTag,
        shortStackShifted: raw.shortStackShifted,
        stackBand: raw.stackBand || 'deep',
        isDonkNode: raw.isDonkNode,
        donkTriggered: raw.donkTriggered,
        regime: alloc.regime,
        handTier: alloc.handTier,
        rangeDist: alloc.rangeDist,
        handDist: alloc.handDist,
        bestKey: alloc.bestKey,
        pickedKey: alloc.bestKey || alloc.pickedKey
      };
    }
  }

  const toCall = Number(ctx.toCall) || 0;
  const pot = Math.max(1, Number(ctx.pot) || 1);
  const betRatio = toCall > 0 ? toCall / pot : (dec.raiseTo > 0 ? Math.max(0.25, (dec.raiseTo - (ctx.bet || 0)) / pot) : 0.66);
  const mdf = computeMDF(betRatio, { isIP: !!ctx.isIP, activeOpps: ctx.activeOpps || 1, isDeep: (ctx.effStackBB || 100) > 200 });
  const theoBluff = theoreticalBluffShare(betRatio, ctx.phase || 'river');
  const blockerScore = scoreBluffCandidate(bInfo);
  const catchScore = scoreBluffCatcher(bInfo, ctx.phase || 'river');

  const userAct = ctx.userAction || null;
  const userMatched = !userAct || userAct === dec.action || (userAct === 'bet' && dec.action === 'raise');

  const effBBVal = Math.round(ctx.effStackBB || 100);
  const isMtt = !!ctx.isTournament;
  const sizingHint = effBBVal <= 45
    ? '短码(≤45BB)推荐尺码 25% / 50% / 100%'
    : (ctx.is3BetPot ? '3BP 底池推荐尺码 30% / 60% / 90%' : '深码 SRP 推荐尺码 33% / 75% / 125%');

  const isPreflop = (ctx.phase === 'preflop') || !Array.isArray(ctx.community) || ctx.community.length < 3;
  const runoutShift = dec.runoutShift || (!isPreflop && Array.isArray(ctx.community) && ctx.community.length >= 4
    ? classifyRunoutShift({ community: ctx.community, boardInfo: bInfo, isPFA: !!ctx.isPFA, story, phase: ctx.phase })
    : null);
  const anaQuota = computeAnalyticalBluffQuota(betRatio, ctx.phase || 'river');
  const storyAndCoherenceText = isPreflop
    ? `翻前阶段：我方形象【${story.heroStoryLabel}】，对手行动线【${story.villainStoryLabel}】，筹码深度 ${effBBVal}BB，按位置与 3-Bet/4-Bet 防守频率构建翻后计划。`
    : `对手故事【${story.villainStoryLabel}${story.villainCapped ? ' · 范围已封顶' : ''}】；牌面归属：${story.boardOwnerCn}${runoutShift ? `；发牌演变【${runoutShift.runoutClassCn}】${runoutShift.note}` : ''}；我方行动线【${story.heroStoryLabel}】— ${story.heroCoherenceCn}。`;

  const fiveDimReview = {
    boardAndChart: flopChart
      ? `牌面同构键 ${flopChart.canonicalKey}（${flopChart.matchDesc} · 来源 ${flopChart.sourceTable}${isMtt && effBBVal <= 45 ? ' · MTT 短码深度联动' : ''}），理论频次：${Object.entries(flopChart.rangeDist).map(([k, v]) => `${k} ${v}%`).join(' / ')}`
      : `${bInfo.textureTag}${bInfo.runoutLabel ? ' · ' + bInfo.runoutLabel : ''}（翻前阶段 · ${sizingHint}）`,
    multiwayBalance: mw.isMultiway
      ? `${mw.posDesc}：多人底池持续下注频率收缩至单挑的 ${Math.round(mw.cbetScale * 100)}%，应剥离纯空气诈唬、抬高价值门槛（仅顶级阻断保留小比例诈唬）${mw.isSandwiched ? '；夹心位严防后位加注' : ''}。`
      : `${mw.posDesc}：单挑底池可完整执行 V3.0 Solver 理论频率与全牌面阻断极化策略（${sizingHint}）。`,
    bluffValueAndBlockers: `当前尺度(${Math.round(betRatio * 100)}%池)解析平衡诈唬占比 ${Math.round(theoBluff * 100)}%（河牌诈唬/价值比 α=${Math.round(anaQuota.alphaBluffToValue * 100)}%${dec.geoPlan ? ` · ${dec.geoPlan.label}` : ''}）；手牌 [${bInfo.handLabel}/${bInfo.handTier}] 阻断分 ${blockerScore.score >= 0 ? '+' : ''}${blockerScore.score.toFixed(2)}${blockerScore.reasons.length ? '（' + blockerScore.reasons.join('、') + '）' : '（无显著价值阻断）'}。`,
    mdfBluffCatchAndDepth: toCall > 0
      ? `面对 ${Math.round(betRatio * 100)}% 池，理论 MDF=${Math.round(mdf.rawMdf * 100)}%（综合位置/人数实效 MDF=${Math.round(mdf.effMdf * 100)}%），所需胜率 ${Math.round(mdf.potOddsReq * 100)}%${catchScore.note ? '；' + catchScore.note : ''}；有效后手 ${effBBVal}BB${effBBVal > 200 ? '（超深码单对严禁无脑打光）' : (effBBVal <= 45 ? '（短码已自动切换 20/30/40BB 策略表）' : '')}。`
      : `有效后手 ${effBBVal}BB · SPR ${(dec.spr || 0).toFixed(1)}${effBBVal <= 45 ? '（已切换短码 20-40BB 表尺度）' : (effBBVal > 200 ? '（500BB 超深码单对注重控池）' : '')} · ${sizingHint}。`,
    storyAndCoherence: storyAndCoherenceText,
    verdict: userAct
      ? (userMatched ? `✅ 你的选择 (${userAct}) 符合 V3.0 GTO 推荐 (${dec.action})` : `⚠️ 你的选择 (${userAct}) 偏离 V3.0 GTO 推荐 (${dec.action})，建议结合牌面频率与阻断牌微调`)
      : `V3.0 推荐：${dec.action}${dec.raiseTo > 0 ? ' → ' + dec.raiseTo : ''}`,
    sizingHint,
    // Backward compatibility aliases
    boardStructure: flopChart ? `${flopChart.canonicalKey} (${flopChart.matchDesc})` : bInfo.textureTag,
    theoryFrequencies: flopChart
      ? Object.entries(flopChart.rangeDist).map(([k, v]) => `${k}:${v}%`).join(' / ')
      : `Fold:${dec.mix.fold}% / Call:${dec.mix.call}% / Raise:${dec.mix.raise}% / AllIn:${dec.mix.allin}%`
  };

  // ===================== PLAIN-CHINESE 5-STEP QUICK SUMMARY (3-Second Read!) =====================
  const bbVal = Math.max(1, Number(ctx.bb) || 200);
  const eqPct = Math.round((dec.realizedEq || 0.5) * 100);
  const ex = ctx.exProf || (ctx.primaryOppStats ? getBayesianExploitProfile({ stats: ctx.primaryOppStats }, ctx.tableSize || 6) : { archetype: 'balanced', nitScore: 0, maniacScore: 0, stationScore: 0 });
  const rankCnMap = { 14: 'A', 13: 'K', 12: 'Q', 11: 'J', 10: '10', 9: '9', 8: '8', 7: '7', 6: '6', 5: '5', 4: '4', 3: '3', 2: '2' };
  const boardHighRank = !isPreflop
    ? Math.max(...ctx.community.map(c => Number(c && c.rank) || 2))
    : 14;
  const hiCardTxt = rankCnMap[boardHighRank] || '高牌';
  const fmtChip = (n) => Math.max(0, Math.round(Number(n) || 0)).toLocaleString('en-US');

  // Detect board suit concentration across flop/turn/river
  let boardMaxSuit = 1;
  if (!isPreflop) {
    const sc = {};
    for (const c of ctx.community) {
      if (c && c.suit) sc[c.suit] = (sc[c.suit] || 0) + 1;
    }
    boardMaxSuit = Math.max(1, ...Object.values(sc));
  }

  // Exact opponent bet size relative to pot BEFORE their bet (pot already includes toCall)
  const potBeforeBet = Math.max(bbVal, pot - toCall);
  const villainBetRatio = toCall > 0 ? (toCall / potBeforeBet) : 0;

  // 1. 公共牌
  const isRiverBoard = !isPreflop && (ctx.phase === 'river' || (Array.isArray(ctx.community) && ctx.community.length >= 5));
  let qsBoard = '';
  if (isPreflop) {
    qsBoard = effBBVal <= 45
      ? `翻牌前短码局，当前有效后手约 ${effBBVal} 大盲`
      : `翻牌前阶段，当前筹码深度约 ${effBBVal} 大盲`;
  } else if (isRiverBoard) {
    // 河牌已发完 5 张牌，不再存在任何听牌威胁，只按已成花/公对/成顺/干燥准确描述
    if (bInfo.fourFlush) {
      qsBoard = `极湿 ${hiCardTxt} 高四同花河牌面，单张成花风险极高`;
    } else if (bInfo.isMonotone || bInfo.flushPresent || boardMaxSuit >= 3) {
      qsBoard = `成花 ${hiCardTxt} 高河牌面，同花威胁很大`;
    } else if (bInfo.pairedBoard) {
      qsBoard = `公对 ${hiCardTxt} 高河牌面，注意防葫芦与三条`;
    } else if (bInfo.straightBoard) {
      qsBoard = `成顺 ${hiCardTxt} 高河牌面，注意防顺子反超`;
    } else {
      qsBoard = `干燥 ${hiCardTxt} 高河牌面，无同花成牌威胁`;
    }
  } else if (story.isLowBoardCounterSpot && boardMaxSuit < 3 && !bInfo.fourFlush) {
    qsBoard = `低小杂色面(${story.flopLabel})，极度利好防守方暗三/两对`;
  } else if (story.isLowBoard && ctx.isPFA && boardMaxSuit < 3 && !bInfo.fourFlush) {
    qsBoard = `低小牌面(${story.flopLabel})，防守方暗三两对覆盖更厚`;
  } else if (story.turnFavorsDefender && boardMaxSuit < 3 && !bInfo.fourFlush) {
    qsBoard = `转牌低张连接/成对，坚果优势向防守方倾斜`;
  } else if (runoutShift && runoutShift.runoutClass === 'scare_ak') {
    qsBoard = `${runoutShift.runoutClassCn}，翻前加注方范围优势大涨`;
  } else if (bInfo.fourFlush) {
    qsBoard = `极湿 ${hiCardTxt} 高四同花面，随时面临同花重击`;
  } else if (bInfo.isMonotone || bInfo.flushPresent || boardMaxSuit >= 3) {
    qsBoard = `湿润 ${hiCardTxt} 高成花面，同花威胁很大`;
  } else if (bInfo.pairedBoard) {
    qsBoard = `公对 ${hiCardTxt} 高牌面，双方都难击中强牌`;
  } else if (bInfo.wetness >= 0.56 || (bInfo.straightBoard && boardMaxSuit >= 2)) {
    qsBoard = `湿润 ${hiCardTxt} 高同花连张面，成顺成花风险高`;
  } else if (bInfo.straightBoard) {
    qsBoard = `连张 ${hiCardTxt} 高顺子面，注意防顺子反超`;
  } else if (bInfo.isTwoTone || boardMaxSuit === 2) {
    qsBoard = `带听花 ${hiCardTxt} 高两色面，存在听牌威胁`;
  } else {
    qsBoard = `干燥 ${hiCardTxt} 高彩虹面，对翻前加注方非常有利`;
  }

  // 2. 我手牌
  let qsHeroHand = '';
  if (isPreflop) {
    const facingAction = toCall > 0 && (ctx.preflopRaiseCount || 0) >= 1;
    if (eqPct >= 66) {
      qsHeroHand = facingAction
        ? `超强起手牌（胜率 ${eqPct}%），面对加注可强势反击`
        : `超强起手牌（胜率 ${eqPct}%），可直接做大底池`;
    } else if (eqPct >= 55) {
      qsHeroHand = facingAction
        ? `中上起手牌（胜率 ${eqPct}%），需结合位置与对手范围决定进退`
        : `中上优质起手（胜率 ${eqPct}%），可主动进池`;
    } else if (eqPct >= 45) {
      qsHeroHand = `边缘投机牌（胜率 ${eqPct}%），看位置与底池赔率`;
    } else {
      qsHeroHand = `偏弱起手牌（胜率 ${eqPct}%），不宜硬拼底池`;
    }
  } else if (bInfo.handTier === 'NUTS_STRONG') {
    qsHeroHand = `${bInfo.handLabel}（胜率 ${eqPct}%），超强价值成牌`;
  } else if (bInfo.handTier === 'TOP_PAIR_GOOD') {
    qsHeroHand = `${bInfo.handLabel}（胜率 ${eqPct}%），稳健成牌可拿价值`;
  } else if (bInfo.handTier === 'STRONG_DRAW') {
    const drawTxt = (bInfo.hasFlushDraw && bInfo.hasOESD)
      ? '两头顺加同花听牌'
      : (bInfo.hasFlushDraw ? '同花强听牌' : '两头顺强听牌');
    qsHeroHand = `${drawTxt}（胜率 ${eqPct}%），强力听牌`;
  } else if (bInfo.handTier === 'MEDIUM_SDV') {
    qsHeroHand = `${bInfo.handLabel}（胜率 ${eqPct}%），中等成牌看节奏`;
  } else if (bInfo.handTier === 'BLOCKER_BLUFF') {
    qsHeroHand = `${bInfo.handLabel}带好阻断（胜率 ${eqPct}%），可伺机偷池`;
  } else {
    qsHeroHand = `${bInfo.handLabel}无强听牌（胜率 ${eqPct}%），缺乏摊牌价值`;
  }

  // 3. 对手行动
  const rawVPos = String(ctx.villainPos || '').trim();
  const posCn = { BTN: '庄位', SB: '小盲', BB: '大盲', UTG: '枪口位', 'UTG+1': '前位', MP: '中位', LJ: '中后位', HJ: '关前位', CO: '关煞位' }[rawVPos] || '对手';
  const limpCnt = Math.max(0, Number(ctx.limpersInPot) || 0);
  const isPreflopLimped = isPreflop && (ctx.preflopRaiseCount || 0) === 0 && (limpCnt > 0 || (toCall > 0 && toCall <= bbVal));
  let qsVillainAction = '';
  if (isPreflopLimped) {
    qsVillainAction = limpCnt > 0
      ? `前面有 ${limpCnt} 名玩家平跟进池，底池已有死钱`
      : '前面已有玩家平跟进池，尚未有人加注';
  } else if (toCall > 0) {
    if (isPreflop) {
      const raiseBB = ((toCall + (Number(ctx.bet) || 0)) / bbVal).toFixed(1).replace(/\.0$/, '');
      qsVillainAction = (ctx.preflopRaiseCount || 0) >= 2
        ? `${posCn}翻前反加至 ${raiseBB} 大盲，强势施压`
        : `${posCn}翻前加注至 ${raiseBB} 大盲，主动开池`;
    } else {
      const pct = Math.max(10, Math.round(villainBetRatio * 100));
      if (villainBetRatio >= 1.10) qsVillainAction = `${posCn}超池重炮 ${pct}% 底池，极度施压`;
      else if (villainBetRatio >= 0.92) qsVillainAction = `${posCn}满池重注（${pct}%底池），强势施压`;
      else if (villainBetRatio >= 0.62) qsVillainAction = `${posCn}重注 ${pct}% 底池，持续施压`;
      else if (villainBetRatio >= 0.35) qsVillainAction = `${posCn}下注 ${pct}% 底池，标准试探`;
      else qsVillainAction = `${posCn}小注 ${pct}% 底池，低成本试探`;
    }
  } else {
    qsVillainAction = isPreflop
      ? '前面无人加注，轮到你决定是否率先开池'
      : (story.isProbeSpot || story.isDelayedCbetSpot
        ? '翻牌圈无人下注示弱，轮到你接管底池'
        : '前面全员过牌，轮到你掌控底池节奏');
  }

  // 4. 猜测手牌（融合多街故事 + 牌面破绽 + 高频轻3-Bet读牌）
  const personaHint = ctx.villainPersonaId
    ? buildPersonaVillainGuessHint(ctx.villainPersonaId, toCall, villainBetRatio, isPreflop)
    : null;
  let qsVillainGuess = '';
  if (isPreflopLimped) {
    qsVillainGuess = personaHint || '平跟范围偏宽且较弱，多为投机连张、中小对子或弱高牌';
  } else if (isPreflop && toCall > 0 && (ctx.preflopRaiseCount || 0) >= 2 && (ex.light3BetScore || 0) >= 0.30) {
    qsVillainGuess = '高频轻 3-Bet 对手，范围很宽、含大量诈唬反加';
  } else if (!isPreflop && story.isLowBoardCounterSpot) {
    qsVillainGuess = story.villainBigPreflop
      ? `翻前大注/3-Bet偏 AK/AQ/高对，此低面大量落空`
      : `翻前开池偏高牌，此低小面大量 AK/AQ 没中`;
  } else if (!isPreflop && story.villainStoryLeak) {
    qsVillainGuess = '前街平跟过牌已封顶，砖头面重炮故事讲不通';
  } else if (!isPreflop && toCall === 0 && story.aggressorStory === 'capped_weak_check') {
    qsVillainGuess = '上街过牌示弱已封顶，多为弱对、高牌或放弃';
  } else if (!isPreflop && toCall > 0 && story.aggressorStory === 'polarized_big_bet' && story.owner === 'villain' && !personaHint) {
    qsVillainGuess = '跨街连枪故事连贯，代表超强成牌或极化听牌';
  } else if (toCall > 0) {
    if (ex.archetype === 'nit_rock' || ex.nitScore >= 0.35) {
      qsVillainGuess = '紧弱型对手重注，强成手居多、诈唬很少';
    } else if (ex.archetype === 'maniac' || ex.maniacScore >= 0.35) {
      qsVillainGuess = '激进型对手爱施压，范围很宽、诈唬偏多';
    } else if (ex.archetype === 'calling_station' || ex.stationScore >= 0.40) {
      qsVillainGuess = '跟注站很少主动重注，一旦加注多为实牌';
    } else if (personaHint) {
      qsVillainGuess = personaHint;
    } else if (isPreflop) {
      qsVillainGuess = (ctx.preflopRaiseCount || 0) >= 2
        ? '高对与大高牌为主，混入少量同花连张反加'
        : '常规开池范围：口袋对、同花高牌与连张为主';
    } else if (villainBetRatio >= 0.65) {
      qsVillainGuess = '偏两极：顶对强牌/暗三为主，混少量听牌诈唬';
    } else {
      qsVillainGuess = '范围较宽：中等对子、强听牌和试探高牌都有';
    }
  } else {
    qsVillainGuess = personaHint || (isPreflop
      ? '对手尚未表态，整体仍为随机起手范围'
      : '对手过牌示弱，多为弱对子、听牌或准备弃牌');
  }

  // 5. 建议行动 + 顶部醒目大徽章 headline (V3.0 plain-Chinese narration!)
  const act = dec.action || (toCall === 0 ? 'check' : 'fold');
  const v3Tag = dec.v3Tag || '';
  const heroChipsVal = Math.max(0, Number(ctx.chips) || 0);
  const isCallingAllIn = toCall > 0 && (toCall >= heroChipsVal || v3Tag === 'call_allin');
  let headline = '';
  let qsAction = '';
  if (act === 'allin') {
    if (isCallingAllIn) {
      const callAllInAmt = fmtChip(Math.min(toCall, heroChipsVal || toCall));
      headline = `推荐：跟注全下 ${callAllInAmt}`;
      const isStrongValCall = (!isPreflop && (bInfo.handTier === 'NUTS_STRONG' || eqPct >= 62)) || (isPreflop && eqPct >= 60);
      qsAction = isStrongValCall
        ? `价值跟注接下全下（${callAllInAmt}） — 牌力与胜率达标，稳健接下对手全下`
        : `跟注全下抓鸡（${callAllInAmt}） — 结合底池赔率与对手范围，接下对手全下`;
    } else {
      const amt = fmtChip((Number(ctx.bet) || 0) + heroChipsVal);
      headline = `推荐：全下 ${amt}`;
      qsAction = effBBVal <= 35
        ? `全下 ${amt} — 短码已达推挤区间，直接打满施压`
        : `全下 ${amt} — 牌力明显领先，直接收割最大价值`;
    }
  } else if (act === 'raise') {
    const toAmt = fmtChip(dec.raiseTo);
    const putAmt = Math.max(0, (dec.raiseTo || 0) - (Number(ctx.bet) || 0));
    const putPct = Math.max(20, Math.min(180, Math.round((putAmt / Math.max(1, pot)) * 100)));
    const isRiverStreet = ctx.phase === 'river';
    if (toCall === 0 && !isPreflop) {
      headline = `推荐：下注 ${toAmt}（${putPct}%底池）`;
      if (v3Tag === 'geometric_overbet') {
        qsAction = `几何超池下注 ${putPct}% 底池 — 按 SPR 规划极化重锤，榨干最大价值`;
      } else if (v3Tag === 'river_thin_value') {
        qsAction = `河牌薄价值下注 ${putPct}% 底池 — 对手范围封顶，榨取中弱对子跟注`;
      } else if (story.isLowBoardDonkSpot) {
        qsAction = `主动领打 ${putPct}% 底池 — 低小面暗三两对占优，直接压榨对手高牌`;
      } else if (story.isTurnDefenderDonkSpot) {
        qsAction = `转牌反抢 ${putPct}% 底池 — 低张补牌利好你范围，主动夺取主权`;
      } else if (story.isProbeSpot) {
        qsAction = `试探下注 ${putPct}% 底池 — 对手翻牌过牌已封顶，顺势施压拿池`;
      } else if (story.isDelayedCbetSpot) {
        qsAction = `延迟下注 ${putPct}% 底池 — 翻牌全员过牌，本街顺势接管底池`;
      } else {
        qsAction = bInfo.handTier === 'NUTS_STRONG' || bInfo.handTier === 'TOP_PAIR_GOOD'
          ? (isRiverStreet
            ? `下注 ${putPct}% 底池 — 河牌强成手直接打价值，榨干跟注`
            : `下注 ${putPct}% 底池 — 稳健拿价值，防对手免费看牌`)
          : (bInfo.handTier === 'STRONG_DRAW'
            ? `下注 ${putPct}% 底池 — 强听牌半诈唬，赢池与成牌双收益`
            : (bInfo.handTier === 'MEDIUM_SDV'
              ? `下注 ${putPct}% 底池 — 中等成牌打薄价值并拒绝免费牌`
              : `下注 ${putPct}% 底池 — 靠牌面与阻断优势小注偷池`));
      }
    } else if (toCall === 0 && isPreflop) {
      headline = (v3Tag === 'iso_raise' || isPreflopLimped) ? `推荐：隔离加注至 ${toAmt}` : `推荐：加注至 ${toAmt}`;
      qsAction = (v3Tag === 'iso_raise' || isPreflopLimped)
        ? (limpCnt > 0
          ? `前面有 ${limpCnt} 名玩家平跟进池，建议主动隔离加注至 ${toAmt} 抢夺主动权`
          : `隔离加注至 ${toAmt} — 惩罚平跟玩家，抢占翻后主动权`)
        : `开池加注至 ${toAmt} — 牌力达标，主动抢夺底池主导权`;
    } else if (isPreflop) {
      headline = v3Tag === 'light_4bet_bluff'
        ? `推荐：轻 4-Bet 至 ${toAmt}`
        : (v3Tag === 'squeeze_3bet' ? `推荐：挤压 3-Bet 至 ${toAmt}` : ((v3Tag === 'iso_raise' || isPreflopLimped) ? `推荐：隔离加注至 ${toAmt}` : `推荐：加注至 ${toAmt}`));
      if (v3Tag === 'light_4bet_bluff') {
        qsAction = `轻 4-Bet 阻断反击至 ${toAmt} — 阻断对手 AA/KK/AK，强势反制轻 3-Bet`;
      } else if (v3Tag === 'squeeze_3bet') {
        qsAction = `3-Bet 挤压至 ${toAmt} — 面对开池与冷跟，主动收割死钱抢主权`;
      } else if (v3Tag === 'iso_raise' || isPreflopLimped) {
        qsAction = limpCnt > 0
          ? `前面有 ${limpCnt} 名玩家平跟进池，建议主动隔离加注至 ${toAmt} 抢夺主动权`
          : `前面有玩家平跟进池，建议主动隔离加注至 ${toAmt} 抢夺主动权`;
      } else {
        qsAction = eqPct >= 62
          ? `反加至 ${toAmt} — 起手牌力领先，主动做大底池抢主权`
          : `反加至 ${toAmt} — 借高牌阻断轻度反击，向开池者施压`;
      }
    } else if (story.isLowBoardXrSpot) {
      headline = `推荐：过牌加注至 ${toAmt}`;
      qsAction = bInfo.handTier === 'NUTS_STRONG' || eqPct >= 62
        ? `反加至 ${toAmt} — 低小面暗三/强牌反打，榨干对手高对并打跑 AK`
        : `过牌加注至 ${toAmt} — 借低面范围优势反击，压榨对手落空 AK/AQ`;
    } else if (v3Tag === 'full_board_xr') {
      headline = `推荐：过牌加注至 ${toAmt}`;
      qsAction = bInfo.handTier === 'NUTS_STRONG' || bInfo.handTier === 'TOP_PAIR_GOOD'
        ? `过牌加注至 ${toAmt} — 面对小注全牌面反打，做大底池保护强成牌`
        : `过牌加注至 ${toAmt} — 面对小注借听牌/后门阻断反打夺回主动权`;
    } else {
      headline = `推荐：加注至 ${toAmt}`;
      qsAction = bInfo.handTier === 'NUTS_STRONG' || eqPct >= 68
        ? (isRiverStreet
          ? `加注至 ${toAmt} — 河牌强成手直接反加，收割对手价值`
          : `加注至 ${toAmt} — 强牌直接做大底池，打掉听牌赔率`)
        : `加注至 ${toAmt} — 借阻断牌与听牌主动反击施压`;
    }
  } else if (act === 'call') {
    const callAmt = fmtChip(toCall);
    headline = `推荐：跟注 ${callAmt}`;
    if (isPreflop) {
      if (v3Tag === 'ip_3bet_defend' || v3Tag === 'oop_3bet_defend') {
        qsAction = `跟注 ${callAmt} — ${ctx.isIP ? '有位置' : '精选'}守住 3-Bet 防守频率，避免被高频反加榨干`;
      } else if (v3Tag === 'pot_odds_overcall' || v3Tag === 'bb_pot_odds_spec_defend' || v3Tag === 'bb_multiway_odds_defend' || v3Tag === 'pot_odds_overlimp') {
        qsAction = `跟注 ${callAmt} — 多人底池赔率合适，投机牌借深码隐含赔率看翻牌`;
      } else if (v3Tag === 'multiway_set_mine' || v3Tag === 'balanced_pair_flat' || v3Tag === 'deep_overlimp_mix') {
        qsAction = `跟注 ${callAmt} — 深码口袋对隐含赔率充足，平跟挖暗三看翻牌`;
      } else if (v3Tag === 'deep_board_coverage_flat' || v3Tag === 'balanced_3bet_flat' || v3Tag === 'balanced_suited_mix' || v3Tag === 'balanced_ip_flat') {
        qsAction = `跟注 ${callAmt} — 深码有位置平衡平跟范围，保护低牌面覆盖不封顶`;
      } else if (v3Tag === 'deep_3bet_odds_call' || v3Tag === 'deep_3bet_implied_call') {
        qsAction = `跟注 ${callAmt} — 面对 3-Bet 赔率与深码隐含赔率达标，留池看翻牌`;
      } else {
        qsAction = `跟注 ${callAmt} — 翻前赔率与位置合适，跟注进池看翻牌`;
      }
    } else {
      qsAction = story.villainStoryLeak
        ? `跟注 ${callAmt} — 对手前街示弱突袭破绽明显，抓鸡抓诈唬`
        : (bInfo.handTier === 'STRONG_DRAW'
          ? `跟注 ${callAmt} — 听牌赔率划算，稳妥看下一张补牌`
          : (effBBVal > 200
            ? `跟注 ${callAmt} — 牌力足够抓鸡，但深码不宜加注打光`
            : `跟注 ${callAmt} — 胜率满足跟注赔率，留池继续对抗`));
    }
  } else if (act === 'check') {
    headline = '推荐：过牌';
    qsAction = story.blockIncoherentOverbetBluff
      ? '过牌放弃 — 前街示弱已封顶，砖头面硬唬大牌讲不通故事'
      : (bInfo.handTier === 'NUTS_STRONG' || eqPct >= 62
        ? '过牌慢打 — 强牌偶尔隐藏牌力，保护过牌范围'
        : (bInfo.handTier === 'MEDIUM_SDV' || bInfo.handTier === 'TOP_PAIR_GOOD'
          ? '过牌控池 — 中等摊牌价值，免费看下张更稳妥'
          : (bInfo.handTier === 'STRONG_DRAW'
            ? '过牌控池 — 强听牌免费看下张补牌，避免被过牌加注打飞权益'
            : '过牌放弃 — 牌力与胜率偏弱，不强行造大底池')));
  } else {
    headline = '推荐：弃牌';
    qsAction = effBBVal > 200 && bInfo.effectiveMadeCat === 1
      ? '果断弃牌 — 对手重压范围极强，超深码单对及时止损'
      : '果断弃牌 — 胜率低于跟注赔率，避免硬跟丢大筹码';
  }

  // Append concise mixed-strategy hint only when genuinely mixed and aligned with headline
  let mixHint = '';
  if (dec.mix) {
    const callLbl = toCall === 0 ? '过牌' : '跟注';
    const raiseLbl = (toCall === 0 && !isPreflop) ? '下注' : '加注';
    const actBucket = act === 'check' ? 'call' : act;
    const mixEntries = [
      { k: 'fold', lbl: '弃牌', v: Number(dec.mix.fold) || 0 },
      { k: 'call', lbl: callLbl, v: Number(dec.mix.call) || 0 },
      { k: 'raise', lbl: raiseLbl, v: Number(dec.mix.raise) || 0 },
      { k: 'allin', lbl: '全下', v: Number(dec.mix.allin) || 0 }
    ].filter(e => e.v > 0).sort((a, b) => b.v - a.v);
    if (mixEntries.length >= 2 && mixEntries[0].k === actBucket && mixEntries[0].v < 85 && mixEntries[1].v >= 18) {
      mixHint = `（主线 ${mixEntries[0].v}%，可混合${mixEntries[1].lbl} ${mixEntries[1].v}%）`;
    }
  }

  const quickSummary = {
    actionType: act,
    headline,
    board: qsBoard,
    heroHand: qsHeroHand,
    villainAction: qsVillainAction,
    villainGuess: qsVillainGuess,
    action: qsAction + mixHint
  };

  const result = {
    ...dec,
    flopChart,
    boardInfo: bInfo,
    multiwayInfo: mw,
    storyReport: story,
    runoutShift,
    fiveDimReview,
    quickSummary
  };

  if (reviewSpotCache.size >= REVIEW_CACHE_MAX) {
    const oldestKey = reviewSpotCache.keys().next().value;
    reviewSpotCache.delete(oldestKey);
  }
  reviewSpotCache.set(cacheKey, result);
  return cloneReviewResult(result);
}

module.exports = {
  decideHoldemV2,
  evaluateSpotForReviewV2,
  computeGeometricMult
};

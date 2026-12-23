'use strict';

/**
 * Lightweight Multi-Street Narrative, Board Ownership & Credible Story Engine (< 0.08 ms)
 *
 * Shared across Online HoldemRoom, Solo /api/ai-decision, and AI Coach /api/gto-eval.
 * Synthesizes the hand's full cross-street action chain + board structure + rangeTracker
 * into three actionable strategic pillars:
 *   1. aggressorStory: what opponent's preflop-to-current line represents & whether capped/leaky
 *   2. boardOwnership: who owns range & nut advantage (high dry board vs <=8-high low board counter!)
 *   3. heroStory:      what Hero's own line credibly represents (Credible Story Guard + Coherent Barrels)
 */

const RANK_LABELS = { 14: 'A', 13: 'K', 12: 'Q', 11: 'J', 10: '10', 9: '9', 8: '8', 7: '7', 6: '6', 5: '5', 4: '4', 3: '3', 2: '2' };

function analyzeMultiStreetStory({
  phase = 'flop',
  community = [],
  boardInfo = null,
  toCall = 0,
  pot = 300,
  bb = 200,
  isIP = true,
  isPFA = false,
  is3BetPot = false,
  preflopRaiseCount = 0,
  flopCheckedThrough = false,
  handActionLog = null,
  heroId = null,
  primaryOppId = null,
  oppActionLine = [],
  rangeAdv = 0,
  nutAdv = 0,
  activeOpps = 1
} = {}) {
  const comm = Array.isArray(community) ? community : [];
  const log = Array.isArray(handActionLog) ? handActionLog : [];
  const oppLine = Array.isArray(oppActionLine) ? oppActionLine : [];
  const isPostflop = phase !== 'preflop' && comm.length >= 3;
  const isLimpedPot = (Number(preflopRaiseCount) || 0) === 0;
  const _pot = Math.max(1, Number(pot) || 1);
  const _toCall = Math.max(0, Number(toCall) || 0);
  const betRatio = _toCall > 0 ? _toCall / Math.max(1, _pot - _toCall) : 0;

  // ---------- 1. Parse Multi-Street Action Chain (Zero Heavy Allocations) ----------
  let villainPreflopBetBB = 0;
  let villainPreflopAction = 'unknown'; // '3bet+' | 'big_open' | 'open' | 'call' | 'limp'
  let villainFlopAct = ''; // 'X' | 'B' | 'OB' | 'XR' | 'C'
  let villainTurnAct = '';
  let villainRiverAct = '';
  let villainBarrels = 0;
  let villainOverbets = 0;
  let villainFlopChecked = false;
  let villainTurnChecked = false;

  let heroPreflopAction = isPFA ? (is3BetPot ? '3bet+' : 'open') : (isLimpedPot ? 'limp' : 'call');
  let heroFlopAct = '';
  let heroTurnAct = '';
  let heroDidXR = false;
  let heroDidLeadAggro = false;
  let heroFlopCheckedOrCalled = false;
  let turnCheckedThrough = false;

  const isVillainEvent = (ev) => {
    if (primaryOppId !== null && primaryOppId !== undefined) return ev.seatId === primaryOppId;
    if (heroId !== null && heroId !== undefined) return ev.seatId !== heroId;
    return false;
  };
  const isHeroEvent = (ev) => heroId !== null && heroId !== undefined && ev.seatId === heroId;

  let turnBetSeen = false;
  for (let i = 0; i < log.length; i++) {
    const ev = log[i];
    if (!ev || !ev.action) continue;
    const ph = ev.phase;
    const act = ev.action;
    const br = Number(ev.betRatio) || 0;
    const bBB = Number(ev.betBB) || 0;
    const isAgg = act === 'raise' || act === 'allin';

    if (ph === 'turn' && isAgg) turnBetSeen = true;

    if (isVillainEvent(ev)) {
      if (ph === 'preflop') {
        if (isAgg) {
          villainPreflopBetBB = Math.max(villainPreflopBetBB, bBB);
          if ((ev.raiseCount || 0) >= 2 || bBB >= 7) villainPreflopAction = '3bet+';
          else if (bBB >= 3.5) villainPreflopAction = 'big_open';
          else villainPreflopAction = 'open';
        } else if (act === 'call' && villainPreflopAction === 'unknown') {
          villainPreflopAction = (ev.raiseCount || 0) === 0 ? 'limp' : 'call';
        }
      } else if (ph === 'flop') {
        if (act === 'check') { villainFlopChecked = true; if (!villainFlopAct) villainFlopAct = 'X'; }
        else if (isAgg) {
          villainBarrels++;
          if (br >= 0.90) villainOverbets++;
          villainFlopAct = ev.isRaise ? 'XR' : (br >= 0.90 ? 'OB' : 'B');
        } else if (act === 'call') villainFlopAct = 'C';
      } else if (ph === 'turn') {
        if (act === 'check') { villainTurnChecked = true; if (!villainTurnAct) villainTurnAct = 'X'; }
        else if (isAgg) {
          villainBarrels++;
          if (br >= 0.90) villainOverbets++;
          villainTurnAct = ev.isRaise ? 'XR' : (br >= 0.90 ? 'OB' : 'B');
        } else if (act === 'call') villainTurnAct = 'C';
      } else if (ph === 'river') {
        if (isAgg) {
          villainBarrels++;
          if (br >= 0.90) villainOverbets++;
          villainRiverAct = ev.isRaise ? 'XR' : (br >= 0.90 ? 'OB' : 'B');
        }
      }
    } else if (isHeroEvent(ev)) {
      if (ph === 'preflop') {
        if (isAgg) heroPreflopAction = (ev.raiseCount || 0) >= 2 ? '3bet+' : 'open';
        else if (act === 'call') heroPreflopAction = (ev.raiseCount || 0) === 0 ? 'limp' : 'call';
      } else if (ph === 'flop') {
        if (act === 'check' || act === 'call') {
          heroFlopCheckedOrCalled = true;
          if (!heroFlopAct) heroFlopAct = act === 'check' ? 'X' : 'C';
        } else if (isAgg) {
          heroDidLeadAggro = true;
          if (ev.isRaise) heroDidXR = true;
          heroFlopAct = ev.isRaise ? 'XR' : 'B';
        }
      } else if (ph === 'turn') {
        if (isAgg) {
          heroDidLeadAggro = true;
          if (ev.isRaise) heroDidXR = true;
          heroTurnAct = ev.isRaise ? 'XR' : 'B';
        } else if (act === 'check' || act === 'call') {
          heroTurnAct = act === 'check' ? 'X' : 'C';
        }
      }
    }
  }

  // Fallback inference from oppActionLine / flags when handActionLog is absent (e.g. stateless /api/gto-eval test)
  if (villainPreflopAction === 'unknown') {
    if (!isPFA && is3BetPot) villainPreflopAction = '3bet+';
    else if (!isPFA && preflopRaiseCount >= 1) villainPreflopAction = 'open';
    else if (isLimpedPot) villainPreflopAction = 'limp';
    else villainPreflopAction = 'call';
  }
  if (!villainFlopAct && oppLine.includes('F:X')) { villainFlopAct = 'X'; villainFlopChecked = true; }
  if (!villainFlopAct && (oppLine.includes('F:B') || oppLine.includes('F:OB'))) { villainFlopAct = oppLine.includes('F:OB') ? 'OB' : 'B'; villainBarrels++; }
  if (!villainTurnAct && oppLine.includes('T:X')) { villainTurnAct = 'X'; villainTurnChecked = true; }
  if (!villainTurnAct && (oppLine.includes('T:B') || oppLine.includes('T:OB'))) { villainTurnAct = oppLine.includes('T:OB') ? 'OB' : 'B'; villainBarrels++; }
  if (flopCheckedThrough) villainFlopChecked = true;
  if (phase === 'river' && !turnBetSeen && (villainTurnChecked || oppLine.includes('T:X'))) turnCheckedThrough = true;

  // ---------- 2. Board Structure & Board Ownership ----------
  const flopRanks = comm.slice(0, 3).map(c => Number(c && c.rank) || 2).sort((a, b) => b - a);
  const allRanks = comm.map(c => Number(c && c.rank) || 2).sort((a, b) => b - a);
  const flopMaxRank = flopRanks.length ? flopRanks[0] : 14;
  const flopMidRank = flopRanks.length >= 2 ? flopRanks[1] : 10;
  const flopMinRank = flopRanks.length >= 3 ? flopRanks[2] : 2;
  const flopBroadways = flopRanks.filter(r => r >= 10).length;
  const flopLabel = flopRanks.length === 3
    ? `${RANK_LABELS[flopRanks[0]]}-${RANK_LABELS[flopRanks[1]]}-${RANK_LABELS[flopRanks[2]]}`
    : '';

  // Full-board dynamics: a turn/river card can turn a dry low flop into a flush-/straight-heavy board.
  // The "low rainbow" story classification must use the FULL board, never the flop alone.
  const _suitCnt = {};
  for (const c of comm) { if (c && c.suit) _suitCnt[c.suit] = (_suitCnt[c.suit] || 0) + 1; }
  const fullBoardMaxSuit = Math.max(0, ...Object.values(_suitCnt));
  const _rankSet = new Set(allRanks); if (_rankSet.has(14)) _rankSet.add(1);
  let fullBoardStraightHeavy = false;
  for (let lo = 1; lo <= 10; lo++) {
    let n = 0; for (let r = lo; r < lo + 5; r++) if (_rankSet.has(r)) n++;
    if (n >= 4) fullBoardStraightHeavy = true;
  }
  const fullBoardMaxRank = allRanks.length ? allRanks[0] : flopMaxRank;
  const boardTurnedDynamic = comm.length >= 4 && (fullBoardMaxSuit >= 3 || fullBoardStraightHeavy || fullBoardMaxRank > 9);
  const isLowBoard = isPostflop && flopMaxRank <= 8 && flopBroadways === 0 && !boardTurnedDynamic;
  const isMidLowBoard = isPostflop && flopMaxRank <= 9 && flopBroadways === 0;
  const isHighDryBoard = isPostflop && flopMaxRank >= 12 && !(boardInfo && (boardInfo.isMonotone || boardInfo.wetness >= 0.55));
  const lastCardRank = comm.length >= 4 ? (Number(comm[comm.length - 1] && comm[comm.length - 1].rank) || 2) : 0;
  const isBrickRunout = comm.length >= 4 && lastCardRank <= 9 && !(boardInfo && (boardInfo.isFlushCompleting || boardInfo.isStraightCompleting || boardInfo.isBoardPairing));
  const turnFavorsDefender = phase === 'turn' && lastCardRank >= 2 && lastCardRank <= 7 &&
    (flopRanks.includes(lastCardRank) || (boardInfo && (boardInfo.isStraightCompleting || boardInfo.straightBoard)));

  const villainIsPreflopAgg = !isPFA && !isLimpedPot && (villainPreflopAction === '3bet+' || villainPreflopAction === 'big_open' || villainPreflopAction === 'open' || preflopRaiseCount >= 1);
  const villainBigPreflop = villainPreflopAction === '3bet+' || villainPreflopAction === 'big_open' || is3BetPot;

  // Classify Aggressor / Villain Story
  let aggressorStory = 'standard_open_range';
  let villainCapped = false;
  let villainStoryLeak = false;
  let villainStoryLabel = '常规进池范围';
  let villainStoryDetail = '';

  if (isLimpedPot && villainBarrels === 0 && _toCall === 0) {
    aggressorStory = 'passive_limp_wide';
    villainCapped = true;
    villainStoryLabel = '平跟宽范围（上限受限）';
    villainStoryDetail = '翻前无人加注，双方范围都很宽且缺少顶级大对';
  } else if (
    (phase === 'river' || phase === 'turn') &&
    _toCall > 0 && betRatio >= 0.92 &&
    (villainPreflopAction === 'call' || villainPreflopAction === 'limp') &&
    villainFlopChecked && isBrickRunout && isHighDryBoard
  ) {
    aggressorStory = 'inconsistent_ambush';
    villainCapped = true;
    villainStoryLeak = true;
    villainStoryLabel = '故事断裂突袭（破绽明显）';
    villainStoryDetail = '对手翻前平跟、翻牌示弱过牌已封顶，砖头面突然重炮/超池故事讲不通';
  } else if ((phase === 'turn' && flopCheckedThrough) || (phase === 'river' && villainTurnChecked && _toCall === 0) || (villainIsPreflopAgg && villainFlopChecked && _toCall === 0)) {
    aggressorStory = 'capped_weak_check';
    villainCapped = true;
    villainStoryLabel = '过牌示弱（范围封顶）';
    villainStoryDetail = '对手上一街放弃主动权过牌示弱，范围封顶大概率缺少暗三与高对';
  } else if (villainBarrels >= 2 || villainOverbets >= 1 || (villainFlopAct === 'XR') || (_toCall > 0 && betRatio >= 0.85 && phase !== 'flop')) {
    aggressorStory = 'polarized_big_bet';
    villainStoryLabel = '连续重注极化（强故事）';
    villainStoryDetail = '对手跨街连续施压，故事高度连贯，代表超强成牌或极化强听牌诈唬';
  } else if (villainIsPreflopAgg && (villainBigPreflop || isLowBoard || isHighDryBoard)) {
    aggressorStory = 'premium_broadway_heavy';
    villainStoryLabel = villainBigPreflop ? '翻前大注/3-Bet（高牌大对偏重）' : '翻前开池范围（高牌偏重）';
    villainStoryDetail = villainBigPreflop
      ? '对手翻前大注/3-Bet强代表 AK/AQ/KQ 与高对'
      : '对手翻前主动开池，范围偏向高牌大对与强同花连张';
  }

  // Classify Board Ownership (Hero vs Villain)
  let boardOwnership = 'neutral_contested';
  let owner = 'neutral'; // 'hero' | 'villain' | 'neutral'
  let boardOwnerCn = '牌面双方均势，注重牌力与位置博弈';

  if (isPostflop) {
    if (isLowBoard && !isLimpedPot) {
      if (villainIsPreflopAgg) {
        boardOwnership = 'defender_nut_advantage';
        owner = 'hero';
        boardOwnerCn = `低杂色小牌面(${flopLabel})显著利好防守方：你覆盖暗三/两对/低顺，对手大量 AK/AQ 落空`;
      } else if (isPFA) {
        boardOwnership = 'defender_nut_advantage';
        owner = 'villain';
        boardOwnerCn = `低小牌面(${flopLabel})防守方坚果覆盖更厚，你的高牌范围需防过牌加注反打`;
      }
    } else if (turnFavorsDefender && !isLimpedPot) {
      boardOwnership = 'defender_turn_shift';
      owner = villainIsPreflopAgg ? 'hero' : (isPFA ? 'villain' : 'neutral');
      boardOwnerCn = villainIsPreflopAgg
        ? '转牌低牌连接/公对显著利好防守方，坚果与范围优势反转到你这边'
        : '转牌低牌对防守方更友好，进攻方连开需更精选牌力与阻断';
    } else if (isHighDryBoard && !isLimpedPot) {
      boardOwnership = 'aggressor_range_advantage';
      owner = isPFA ? 'hero' : (villainIsPreflopAgg ? 'villain' : 'neutral');
      boardOwnerCn = isPFA
        ? `高牌干燥面(${flopLabel})极度利好翻前进攻方，你的高对与顶对范围压制对手`
        : `高牌干燥面(${flopLabel})天然偏向翻前进攻方，防守方范围偏受限`;
    } else if (rangeAdv >= 0.06 || nutAdv >= 0.06) {
      boardOwnership = 'aggressor_range_advantage';
      owner = 'hero';
      boardOwnerCn = '当前牌面范围与坚果优势均偏向你，可积极施压拿价值';
    } else if (rangeAdv <= -0.06 || nutAdv <= -0.06) {
      boardOwnership = 'defender_nut_advantage';
      owner = 'villain';
      boardOwnerCn = '当前牌面结构偏向对手范围，边缘牌需谨慎控池';
    }
  }

  // ---------- 3. Hero's Own Credible Story (Credible Story Guard) ----------
  let heroStory = 'passive_caller';
  let heroStoryLabel = '稳健跟注线';
  let heroCapped = false;
  let blockIncoherentOverbetBluff = false;
  let coherentBarrelBoost = 0;

  if (heroDidXR || (isPFA && (heroFlopAct === 'B' || heroTurnAct === 'B'))) {
    heroStory = 'polarized_aggro';
    heroStoryLabel = heroDidXR ? '过牌加注强极化线' : '翻前加注连续进攻线';
    heroCapped = false;
    coherentBarrelBoost = phase === 'turn' ? 0.14 : (phase === 'river' ? 0.10 : 0);
  } else if (isPFA && !flopCheckedThrough) {
    heroStory = 'uncapped_strong';
    heroStoryLabel = is3BetPot ? '翻前3-Bet无上限强范围' : '翻前开池主导权范围';
    heroCapped = false;
    coherentBarrelBoost = 0.06;
  } else if (
    !isPFA && !isLimpedPot && isHighDryBoard &&
    (heroFlopCheckedOrCalled || phase === 'turn' || phase === 'river') &&
    !heroDidXR && !heroDidLeadAggro
  ) {
    heroStory = 'capped_medium';
    heroStoryLabel = '前街示弱（高牌面范围封顶）';
    heroCapped = true;
    // Credible Story Guard: capped hero on high dry board + brick runout CANNOT credibly overbet air!
    // (Allow normal OOP Turn Probe after PFA checks back flop; strictly guard brick River or post-call brick Turn!)
    const isBrickNoDrawComplete = isBrickRunout || !(boardInfo && (boardInfo.isFlushCompleting || boardInfo.isStraightCompleting));
    const isCappedIncoherentSpot = (phase === 'river' && isBrickNoDrawComplete) ||
      (phase === 'turn' && !flopCheckedThrough && isBrickNoDrawComplete);
    if (isCappedIncoherentSpot) {
      blockIncoherentOverbetBluff = true;
    }
  } else if (isLowBoard && !isPFA) {
    heroStory = 'uncapped_strong';
    heroStoryLabel = '防守方低牌面暗三/两对强覆盖';
    heroCapped = false;
  }

  // ---------- 4. Actionable Tactical Triggers ----------
  const isLowBoardCounterSpot = isPostflop && isLowBoard && villainIsPreflopAgg;
  const isLowBoardDonkSpot = phase === 'flop' && _toCall === 0 && !isIP && isLowBoardCounterSpot;
  const isLowBoardXrSpot = phase === 'flop' && _toCall > 0 && isLowBoardCounterSpot && betRatio <= 0.90;
  const isTurnDefenderDonkSpot = phase === 'turn' && _toCall === 0 && !isIP && turnFavorsDefender && villainIsPreflopAgg;
  const isProbeSpot = (phase === 'turn' && _toCall === 0 && !isPFA && flopCheckedThrough) ||
    (phase === 'river' && _toCall === 0 && !isPFA && turnCheckedThrough);
  const isDelayedCbetSpot = (phase === 'turn' && _toCall === 0 && flopCheckedThrough && (isIP || isPFA)) ||
    (phase === 'river' && _toCall === 0 && turnCheckedThrough && isIP);
  const isLimpedPotLeadSpot = isPostflop && _toCall === 0 && isLimpedPot;

  // Equity adjustment for reading villain's story when facing a bet
  let villainStoryCallAdj = 0;
  if (_toCall > 0 && isPostflop) {
    if (villainStoryLeak) villainStoryCallAdj += 0.075;
    else if (aggressorStory === 'capped_weak_check') villainStoryCallAdj += 0.04;
    else if (isLowBoardCounterSpot && phase === 'flop' && betRatio <= 0.60) villainStoryCallAdj += 0.035; // PFA c-betting wide with AK/AQ on 6-4-2
    else if (aggressorStory === 'polarized_big_bet' && owner === 'villain' && !isLowBoard) villainStoryCallAdj -= 0.045;
  }

  // Human-readable Hero coherence conclusion for Page 2 Detailed GTO Review
  let heroCoherenceCn = '';
  if (blockIncoherentOverbetBluff) {
    heroCoherenceCn = '连贯性护栏触发：你在高牌干燥面前街已示弱封顶，此时用空气重炮硬唬不存在的坚果故事讲不通，应控池过牌或放弃';
  } else if (isLowBoardCounterSpot) {
    heroCoherenceCn = '反制窗口开启：对手大注/开池偏高牌，你在低小牌面天然覆盖暗三与两对，主动领打或过牌加注完全讲得通';
  } else if (isProbeSpot) {
    heroCoherenceCn = '封顶试探窗口：对手翻牌过牌已暴露范围上限，转牌主动 Probe Bet 施压连贯且高收益';
  } else if (isDelayedCbetSpot) {
    heroCoherenceCn = '延迟持续下注窗口：翻牌全员过牌后由你接管底池，薄价值与半诈唬补打一枪合情合理';
  } else if (coherentBarrelBoost >= 0.10) {
    heroCoherenceCn = '强故事延续：前街已建立极化进攻形象，本街顺势连枪施压逻辑严密';
  } else {
    heroCoherenceCn = '行动线连贯自然，按正常范围平衡与底池赔率决策';
  }

  return {
    aggressorStory,
    villainStoryLabel,
    villainStoryDetail,
    villainCapped,
    villainStoryLeak,
    villainBigPreflop,
    villainIsPreflopAgg,
    boardOwnership,
    owner,
    boardOwnerCn,
    flopLabel,
    isLowBoard,
    isMidLowBoard,
    isHighDryBoard,
    isBrickRunout,
    turnFavorsDefender,
    heroStory,
    heroStoryLabel,
    heroCapped,
    heroCoherenceCn,
    blockIncoherentOverbetBluff,
    coherentBarrelBoost,
    isLowBoardCounterSpot,
    isLowBoardDonkSpot,
    isLowBoardXrSpot,
    isTurnDefenderDonkSpot,
    isProbeSpot,
    isDelayedCbetSpot,
    isLimpedPotLeadSpot,
    villainStoryCallAdj,
    isMultiway: (activeOpps || 1) >= 2
  };
}

module.exports = {
  analyzeMultiStreetStory
};

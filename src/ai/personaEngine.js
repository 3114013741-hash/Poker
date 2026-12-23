'use strict';

/**
 * Lightweight Clamped 18-Legend AI Persona Bias Layer (Overlays V2.5+ Engine, < 0.05ms overhead)
 * Strictly clamps all shifts so the 500 BB deep-stack single-pair moat and 5-chart GTO core stay intact.
 */

const roster = require('../../public/roster');

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

const PERSONA_DEFAULTS = {
  balanced: { openMod: 0, bluffMod: 0, callMod: 0, valMod: 0, trapBonus: 0, sizeBias: 1.0, riverPressureFoldBias: 0, bluffCatchBonus: 0, heavyCannonBias: 0, tiltProne: false },
  tight_value: { openMod: -0.02, bluffMod: -0.03, callMod: -0.02, valMod: 0.05, trapBonus: 0.02, sizeBias: 1.05, riverPressureFoldBias: 0, bluffCatchBonus: 0, heavyCannonBias: 0, tiltProne: false },
  finals_choke: { openMod: 0.0, bluffMod: -0.01, callMod: 0.0, valMod: 0.03, trapBonus: 0.01, sizeBias: 1.02, riverPressureFoldBias: 0.10, bluffCatchBonus: 0, heavyCannonBias: 0, tiltProne: false },
  iron_defense: { openMod: -0.01, bluffMod: -0.02, callMod: 0.0, valMod: 0.02, trapBonus: 0.02, sizeBias: 0.98, riverPressureFoldBias: 0, bluffCatchBonus: 0.08, heavyCannonBias: 0, tiltProne: false },
  heavy_cannon_tilt: { openMod: 0.02, bluffMod: 0.02, callMod: 0.0, valMod: 0.02, trapBonus: 0.0, sizeBias: 1.12, riverPressureFoldBias: 0, bluffCatchBonus: 0, heavyCannonBias: 0.35, tiltProne: true },
  trap_slowplay: { openMod: 0.01, bluffMod: 0.02, callMod: 0.03, valMod: 0.02, trapBonus: 0.14, sizeBias: 0.96, riverPressureFoldBias: 0, bluffCatchBonus: 0, heavyCannonBias: 0, tiltProne: false },
  loose_tricky: { openMod: 0.04, bluffMod: 0.05, callMod: 0.01, valMod: 0.01, trapBonus: 0.02, sizeBias: 1.03, riverPressureFoldBias: 0, bluffCatchBonus: 0, heavyCannonBias: 0, tiltProne: false },
  aggro_tempo: { openMod: 0.04, bluffMod: 0.05, callMod: 0.0, valMod: 0.03, trapBonus: 0.0, sizeBias: 1.08, riverPressureFoldBias: 0, bluffCatchBonus: 0, heavyCannonBias: 0, tiltProne: false }
};

function getPersonaConfig(personaId) {
  if (!personaId || !roster.isValidAvatarId(personaId)) return null;
  const ch = roster.getCharacterById(personaId);
  const base = PERSONA_DEFAULTS[ch.persona] || PERSONA_DEFAULTS.balanced;
  const raw = ch.aiBias || base;
  return {
    id: ch.id,
    displayName: ch.displayName,
    persona: ch.persona,
    personaLabel: ch.personaLabel,
    openMod: clamp(Number(raw.openMod) || 0, -0.06, 0.06),
    bluffMod: clamp(Number(raw.bluffMod) || 0, -0.07, 0.07),
    callMod: clamp(Number(raw.callMod) || 0, -0.05, 0.05),
    valMod: clamp(Number(raw.valMod) || 0, -0.05, 0.06),
    trapBonus: clamp(Number(raw.trapBonus) || 0, 0, 0.16),
    sizeBias: clamp(Number(raw.sizeBias) || 1.0, 0.92, 1.14),
    riverPressureFoldBias: clamp(Number(raw.riverPressureFoldBias ?? base.riverPressureFoldBias) || 0, 0, 0.12),
    bluffCatchBonus: clamp(Number(raw.bluffCatchBonus ?? base.bluffCatchBonus) || 0, 0, 0.10),
    heavyCannonBias: clamp(Number(raw.heavyCannonBias ?? base.heavyCannonBias) || 0, 0, 0.45),
    tiltProne: !!(raw.tiltProne ?? base.tiltProne)
  };
}

/**
 * Safely merge difficulty styleMod + character persona bias (+ optional mild tiltLevel) with hard safety clamps.
 * Never violates 500 BB deep-stack moat or produces reckless shoves.
 */
function mergePersonaStyleMod(personaId, baseStyleMod = null, tiltLevel = 0) {
  const p = getPersonaConfig(personaId);
  const b = baseStyleMod || {};
  if (!p && !baseStyleMod) return null;
  const tiltActive = !!(p && p.tiltProne && Number(tiltLevel) > 0);
  // Mild clamped tilt bump (+3%..+7%): slightly wider preflop/aggression/catch-down, auto-cools in 1-2 hands
  const tiltBluffAdd = tiltActive ? 0.045 : 0;
  const tiltCallShift = tiltActive ? -0.032 : 0; // Negative callMod = slightly looser bluff-catch in bluffCatchEngine
  return {
    openMod: clamp((Number(b.openMod) || 0) + (p ? p.openMod : 0), -0.10, 0.07),
    bluffMod: clamp((Number(b.bluffMod) || 0) + (p ? p.bluffMod : 0) + tiltBluffAdd, -0.10, 0.08),
    callMod: clamp((Number(b.callMod) || 0) + (p ? p.callMod : 0) + tiltCallShift, -0.06, 0.08),
    valMod: clamp((Number(b.valMod) || 0) + (p ? p.valMod : 0), -0.06, 0.07),
    trapBonus: clamp((Number(b.trapBonus) || 0) + (p ? p.trapBonus : 0), 0, 0.16),
    sizeBias: clamp(p ? p.sizeBias : (Number(b.sizeBias) || 1.0), 0.92, 1.14),
    riverPressureFoldBias: p ? p.riverPressureFoldBias : 0,
    bluffCatchBonus: p ? p.bluffCatchBonus : 0,
    heavyCannonBias: p ? p.heavyCannonBias : 0,
    tiltProne: p ? p.tiltProne : false,
    tiltActive,
    personaId: p ? p.id : null,
    persona: p ? p.persona : null
  };
}

/**
 * Natural plain-Chinese opponent reading hint for AI Coach "猜他拿啥"
 * when facing one of the 18 legend personas (Hero's own recommendation always stays 100% objective GTO!).
 */
function buildPersonaVillainGuessHint(personaId, toCall, villainBetRatio, isPreflop) {
  const p = getPersonaConfig(personaId);
  if (!p) return null;
  const name = p.displayName;

  if (toCall <= 0) {
    if (p.persona === 'finals_choke') {
      return `${name}前中期扎实，但河牌抗重压偏弱，有阻断牌可考虑重注施压`;
    }
    if (p.persona === 'iron_defense') {
      return `${name}铁血防守爱抓鸡且控池稳重，拿纯空气慎轻易偷池`;
    }
    if (p.persona === 'heavy_cannon_tilt') {
      return `${name}重炮硬朗且输大池后容易微上头，注意捕捉其过火进攻`;
    }
    if (p.persona === 'trap_slowplay') {
      return `${name}爱慢打设陷阱，过牌里仍藏有强牌埋伏`;
    }
    if (p.persona === 'aggro_tempo') {
      return `${name}通常主动施压，过牌多半牌力偏弱或放弃`;
    }
    return null;
  }

  if (p.persona === 'finals_choke') {
    return isPreflop
      ? `${name}翻前纪律严明，开池/反加范围扎实，大高牌与口袋对为主`
      : `${name}偏稳健重价值，但河牌面对反击重压时边缘抓鸡牌容易弃牌`;
  }
  if (p.persona === 'iron_defense') {
    return isPreflop
      ? `${name}风格厚重偏稳健，入池范围扎实、不乱偷鸡`
      : `${name}铁血稳守少盲目超池，主动下注多为扎实成手，抓鸡时也很硬朗`;
  }
  if (p.persona === 'heavy_cannon_tilt') {
    return isPreflop
      ? `${name}重炮硬朗，若刚输大底池可能轻微上头放宽开池与 3-Bet`
      : (villainBetRatio >= 0.72
        ? `${name}偏爱重炮大尺度，此注兼含强价值与极化诈唬，可看阻断抓鸡`
        : `${name}进攻火力足且偶有微上头，结合牌面结构适度防守抓鸡`);
  }
  if (p.persona === 'tight_value') {
    return isPreflop
      ? `${name}偏紧凶，开池/反加范围扎实，大高牌与高对为主`
      : `${name}偏紧凶重价值，此注下顶对强牌与坚果占比极高`;
  }
  if (p.persona === 'trap_slowplay') {
    return villainBetRatio >= 0.65
      ? `${name}擅长慢打诱导，突然重注极可能藏有暗三/两对`
      : `${name}节奏老道，中小注里既有控池成手也混少量诱饵`;
  }
  if (p.persona === 'loose_tricky') {
    return isPreflop
      ? `${name}偏松凶爱偷盲，范围含大量同花连张与隔张高牌`
      : `${name}打法灵动，强听牌与阻断诈唬比例高于常规玩家`;
  }
  if (p.persona === 'aggro_tempo') {
    return isPreflop
      ? `${name}进攻节奏极快，高频率宽范围开池抢夺主权`
      : `${name}习惯提速重压，范围偏宽含不少半诈唬可适度抓鸡`;
  }
  return null;
}

module.exports = {
  getPersonaConfig,
  mergePersonaStyleMod,
  buildPersonaVillainGuessHint
};

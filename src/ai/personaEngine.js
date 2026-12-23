'use strict';

/**
 * Lightweight Clamped 17-Legend AI Persona Bias Layer (Overlays V2.5+ Engine, < 0.05ms overhead)
 * Strictly clamps all shifts so the 500 BB deep-stack single-pair moat and 5-chart GTO core stay intact.
 */

const roster = require('../../public/roster');

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

const PERSONA_DEFAULTS = {
  balanced: { openMod: 0, bluffMod: 0, callMod: 0, valMod: 0, trapBonus: 0, sizeBias: 1.0 },
  tight_value: { openMod: -0.02, bluffMod: -0.03, callMod: -0.02, valMod: 0.05, trapBonus: 0.02, sizeBias: 1.05 },
  trap_slowplay: { openMod: 0.01, bluffMod: 0.02, callMod: 0.03, valMod: 0.02, trapBonus: 0.14, sizeBias: 0.96 },
  loose_tricky: { openMod: 0.04, bluffMod: 0.05, callMod: 0.01, valMod: 0.01, trapBonus: 0.02, sizeBias: 1.03 },
  aggro_tempo: { openMod: 0.04, bluffMod: 0.05, callMod: 0.0, valMod: 0.03, trapBonus: 0.0, sizeBias: 1.08 }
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
    sizeBias: clamp(Number(raw.sizeBias) || 1.0, 0.92, 1.12)
  };
}

/**
 * Safely merge difficulty styleMod + character persona bias with hard safety clamps.
 * Never violates 500 BB deep-stack moat or produces reckless shoves.
 */
function mergePersonaStyleMod(personaId, baseStyleMod = null) {
  const p = getPersonaConfig(personaId);
  const b = baseStyleMod || {};
  if (!p && !baseStyleMod) return null;
  return {
    openMod: clamp((Number(b.openMod) || 0) + (p ? p.openMod : 0), -0.10, 0.07),
    bluffMod: clamp((Number(b.bluffMod) || 0) + (p ? p.bluffMod : 0), -0.10, 0.08),
    callMod: clamp((Number(b.callMod) || 0) + (p ? p.callMod : 0), -0.06, 0.08),
    valMod: clamp((Number(b.valMod) || 0) + (p ? p.valMod : 0), -0.06, 0.07),
    trapBonus: clamp((Number(b.trapBonus) || 0) + (p ? p.trapBonus : 0), 0, 0.16),
    sizeBias: clamp(p ? p.sizeBias : (Number(b.sizeBias) || 1.0), 0.92, 1.12),
    personaId: p ? p.id : null,
    persona: p ? p.persona : null
  };
}

/**
 * Natural plain-Chinese opponent reading hint for AI Coach "猜他拿啥"
 * when facing one of the 17 legend personas.
 */
function buildPersonaVillainGuessHint(personaId, toCall, villainBetRatio, isPreflop) {
  const p = getPersonaConfig(personaId);
  if (!p) return null;
  const name = p.displayName;

  if (toCall <= 0) {
    if (p.persona === 'trap_slowplay') {
      return `${name}爱慢打设陷阱，过牌里仍藏有强牌埋伏`;
    }
    if (p.persona === 'aggro_tempo') {
      return `${name}通常主动施压，过牌多半牌力偏弱或放弃`;
    }
    return null;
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

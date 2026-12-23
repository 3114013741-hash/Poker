(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.HoldemRoster = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_AVATAR_ID = 'lebron';

  const GROUPS = [
    { id: 'all', label: '全部', icon: '★' },
    { id: 'basketball', label: '篮球', icon: '🏀' },
    { id: 'football', label: '足球', icon: '⚽' },
    { id: 'cs2', label: 'CS2', icon: '🎯' },
    { id: 'lol', label: 'LoL', icon: '🏆' }
  ];

  /**
   * 18-Legend Shared Roster (Frontend + Backend Single Source of Truth)
   * Personas:
   *  - balanced:          lebron, messi, zywoo, faker
   *  - tight_value:       jordan, kd
   *  - finals_choke:      niko
   *  - iron_defense:      maguire
   *  - all_round_cannon:  rooney
   *  - trap_slowplay:     harden
   *  - loose_tricky:      curry, neymar, uzi, s1mple
   *  - aggro_tempo:       donk, theshy, cr7, r9
   */
  const ROSTER = [
    // ==================== 篮球 (5) ====================
    {
      id: 'jordan',
      group: 'basketball',
      groupLabel: '篮球',
      displayName: '乔丹',
      jerseyNumber: '23',
      primaryColor: '#ce1141',
      secondaryColor: '#111827',
      accentColor: '#ffffff',
      bgTop: '#7f1d1d',
      bgBot: '#1f2937',
      persona: 'tight_value',
      personaLabel: '紧凶重价值',
      aiBias: { openMod: -0.02, bluffMod: -0.03, callMod: -0.02, valMod: 0.05, trapBonus: 0.03, sizeBias: 1.06 },
      visual: { skin: '#7c4a2d', hair: 'bald', beard: 'none', accessory: 'earring', badge: '🏀' }
    },
    {
      id: 'lebron',
      group: 'basketball',
      groupLabel: '篮球',
      displayName: '詹姆斯',
      jerseyNumber: '23',
      primaryColor: '#fdb927',
      secondaryColor: '#552583',
      accentColor: '#ffffff',
      bgTop: '#581c87',
      bgBot: '#1e1b4b',
      persona: 'balanced',
      personaLabel: '全能均衡',
      aiBias: { openMod: 0.0, bluffMod: 0.0, callMod: 0.0, valMod: 0.01, trapBonus: 0.02, sizeBias: 1.0 },
      visual: { skin: '#7a4928', hair: 'buzz', beard: 'full_neat', accessory: 'headband', badge: '👑' }
    },
    {
      id: 'curry',
      group: 'basketball',
      groupLabel: '篮球',
      displayName: '库里',
      jerseyNumber: '30',
      primaryColor: '#1d428a',
      secondaryColor: '#ffc72c',
      accentColor: '#ffffff',
      bgTop: '#1d4ed8',
      bgBot: '#0f172a',
      persona: 'loose_tricky',
      personaLabel: '松凶灵动',
      aiBias: { openMod: 0.04, bluffMod: 0.05, callMod: 0.01, valMod: 0.01, trapBonus: 0.02, sizeBias: 1.02 },
      visual: { skin: '#c98e63', hair: 'short_curl', beard: 'goatee', accessory: 'none', badge: '🎯' }
    },
    {
      id: 'harden',
      group: 'basketball',
      groupLabel: '篮球',
      displayName: '哈登',
      jerseyNumber: '13',
      primaryColor: '#c8102e',
      secondaryColor: '#ffffff',
      accentColor: '#f8fafc',
      bgTop: '#991b1b',
      bgBot: '#111827',
      persona: 'trap_slowplay',
      personaLabel: '慢打诱导',
      aiBias: { openMod: 0.01, bluffMod: 0.02, callMod: 0.03, valMod: 0.02, trapBonus: 0.14, sizeBias: 0.96 },
      visual: { skin: '#855031', hair: 'mohawk', beard: 'iconic_big', accessory: 'none', badge: '🧔' }
    },
    {
      id: 'kd',
      group: 'basketball',
      groupLabel: '篮球',
      displayName: 'KD',
      jerseyNumber: '35',
      primaryColor: '#18181b',
      secondaryColor: '#f8fafc',
      accentColor: '#f97316',
      bgTop: '#7c2d12',
      bgBot: '#0f172a',
      persona: 'tight_value',
      personaLabel: '精准杀手',
      aiBias: { openMod: -0.02, bluffMod: -0.02, callMod: -0.02, valMod: 0.05, trapBonus: 0.02, sizeBias: 1.04 },
      visual: { skin: '#744528', hair: 'buzz', beard: 'chin_trim', accessory: 'none', badge: '⚔️' }
    },

    // ==================== 足球 (6) ====================
    {
      id: 'messi',
      group: 'football',
      groupLabel: '足球',
      displayName: '梅西',
      jerseyNumber: '10',
      primaryColor: '#38bdf8',
      secondaryColor: '#ffffff',
      accentColor: '#0284c7',
      bgTop: '#0284c7',
      bgBot: '#0f172a',
      persona: 'balanced',
      personaLabel: '大师均衡',
      aiBias: { openMod: 0.0, bluffMod: 0.01, callMod: 0.0, valMod: 0.01, trapBonus: 0.03, sizeBias: 1.0 },
      visual: { skin: '#e8be9e', hair: 'side_brown', beard: 'short_full', accessory: 'stripes', badge: '⭐' }
    },
    {
      id: 'cr7',
      group: 'football',
      groupLabel: '足球',
      displayName: 'C罗',
      jerseyNumber: '7',
      primaryColor: '#991b1b',
      secondaryColor: '#15803d',
      accentColor: '#fde047',
      bgTop: '#991b1b',
      bgBot: '#14532d',
      persona: 'aggro_tempo',
      personaLabel: '强势施压',
      aiBias: { openMod: 0.03, bluffMod: 0.04, callMod: -0.01, valMod: 0.04, trapBonus: 0.0, sizeBias: 1.08 },
      visual: { skin: '#dda682', hair: 'spiky_dark', beard: 'none', accessory: 'captain_armband', badge: '⚡' }
    },
    {
      id: 'neymar',
      group: 'football',
      groupLabel: '足球',
      displayName: '内马尔',
      jerseyNumber: '10',
      primaryColor: '#facc15',
      secondaryColor: '#16a34a',
      accentColor: '#1d4ed8',
      bgTop: '#ca8a04',
      bgBot: '#14532d',
      persona: 'loose_tricky',
      personaLabel: '花式诈唬',
      aiBias: { openMod: 0.05, bluffMod: 0.06, callMod: 0.01, valMod: 0.0, trapBonus: 0.03, sizeBias: 1.03 },
      visual: { skin: '#c89268', hair: 'blonde_fauxhawk', beard: 'chin_trim', accessory: 'headband', badge: '✨' }
    },
    {
      id: 'r9',
      group: 'football',
      groupLabel: '足球',
      displayName: '大罗',
      jerseyNumber: '9',
      primaryColor: '#eab308',
      secondaryColor: '#15803d',
      accentColor: '#ffffff',
      bgTop: '#a16207',
      bgBot: '#064e3b',
      persona: 'aggro_tempo',
      personaLabel: '重炮突击',
      aiBias: { openMod: 0.03, bluffMod: 0.04, callMod: 0.0, valMod: 0.04, trapBonus: 0.0, sizeBias: 1.09 },
      visual: { skin: '#b97f54', hair: 'r9_triangle', beard: 'none', accessory: 'collar', badge: '🔥' }
    },
    {
      id: 'maguire',
      group: 'football',
      groupLabel: '足球',
      displayName: '马奎尔',
      jerseyNumber: '5',
      primaryColor: '#da291c',
      secondaryColor: '#ffffff',
      accentColor: '#fde047',
      bgTop: '#991b1b',
      bgBot: '#1e293b',
      persona: 'iron_defense',
      personaLabel: '铁血防守',
      aiBias: { openMod: -0.01, bluffMod: -0.02, callMod: 0.0, valMod: 0.02, trapBonus: 0.02, sizeBias: 0.98, bluffCatchBonus: 0.08 },
      visual: { skin: '#f0c5a6', hair: 'short_brown_square', beard: 'stubble', accessory: 'captain_armband', faceShape: 'square', expression: 'stoic', badge: '🛡️' }
    },
    {
      id: 'rooney',
      group: 'football',
      groupLabel: '足球',
      displayName: '鲁尼',
      jerseyNumber: '10',
      primaryColor: '#da291c',
      secondaryColor: '#ffffff',
      accentColor: '#f97316',
      bgTop: '#991b1b',
      bgBot: '#0f172a',
      persona: 'all_round_cannon',
      personaLabel: '全能重炮',
      aiBias: { openMod: 0.01, bluffMod: 0.01, callMod: 0.0, valMod: 0.02, trapBonus: 0.01, sizeBias: 1.12, heavyCannonBias: 0.35, tiltProne: false },
      visual: { skin: '#f3c6a8', hair: 'buzz_brown', beard: 'none', accessory: 'collar', faceShape: 'round', expression: 'intense', badge: '🔥' }
    },

    // ==================== CS2 (4) ====================
    {
      id: 's1mple',
      group: 'cs2',
      groupLabel: 'CS2',
      displayName: 's1mple',
      jerseyNumber: '1',
      primaryColor: '#facc15',
      secondaryColor: '#111827',
      accentColor: '#fef08a',
      bgTop: '#a16207',
      bgBot: '#090d16',
      persona: 'loose_tricky',
      personaLabel: '灵动狙神',
      aiBias: { openMod: 0.04, bluffMod: 0.05, callMod: 0.0, valMod: 0.02, trapBonus: 0.02, sizeBias: 1.05 },
      visual: { skin: '#f0c8ac', hair: 'short_brown', beard: 'stubble', accessory: 'glasses_headset', badge: '🎯' }
    },
    {
      id: 'zywoo',
      group: 'cs2',
      groupLabel: 'CS2',
      displayName: 'ZywOo',
      jerseyNumber: '1',
      primaryColor: '#1e3a8a',
      secondaryColor: '#facc15',
      accentColor: '#ffffff',
      bgTop: '#1e40af',
      bgBot: '#0f172a',
      persona: 'balanced',
      personaLabel: '冷静均衡',
      aiBias: { openMod: 0.0, bluffMod: 0.0, callMod: 0.0, valMod: 0.01, trapBonus: 0.02, sizeBias: 1.0 },
      visual: { skin: '#f2cab0', hair: 'short_brown', beard: 'none', accessory: 'headset', badge: '🐝' }
    },
    {
      id: 'niko',
      group: 'cs2',
      groupLabel: 'CS2',
      displayName: 'NiKo',
      jerseyNumber: '7',
      primaryColor: '#dc2626',
      secondaryColor: '#111827',
      accentColor: '#f8fafc',
      bgTop: '#7f1d1d',
      bgBot: '#090d16',
      persona: 'finals_choke',
      personaLabel: '决赛软脚',
      aiBias: { openMod: 0.0, bluffMod: -0.01, callMod: 0.0, valMod: 0.03, trapBonus: 0.01, sizeBias: 1.02, riverPressureFoldBias: 0.10 },
      visual: { skin: '#ecc2a4', hair: 'spiky_dark', beard: 'short_full', accessory: 'headset', expression: 'tense_sweat', badge: '💧' }
    },
    {
      id: 'donk',
      group: 'cs2',
      groupLabel: 'CS2',
      displayName: 'donk',
      jerseyNumber: '1',
      primaryColor: '#111827',
      secondaryColor: '#ef4444',
      accentColor: '#f8fafc',
      bgTop: '#164e63',
      bgBot: '#090d16',
      persona: 'aggro_tempo',
      personaLabel: '极速破点',
      aiBias: { openMod: 0.05, bluffMod: 0.06, callMod: -0.01, valMod: 0.03, trapBonus: 0.0, sizeBias: 1.10 },
      visual: { skin: '#f5d2ba', hair: 'long_parted', beard: 'none', accessory: 'headset', badge: '⚡' }
    },

    // ==================== LoL (3) ====================
    {
      id: 'faker',
      group: 'lol',
      groupLabel: 'LoL',
      displayName: 'Faker',
      jerseyNumber: '1',
      primaryColor: '#e11d48',
      secondaryColor: '#ffffff',
      accentColor: '#fde047',
      bgTop: '#881337',
      bgBot: '#090d16',
      persona: 'balanced',
      personaLabel: '大魔王均衡',
      aiBias: { openMod: 0.0, bluffMod: 0.01, callMod: 0.0, valMod: 0.02, trapBonus: 0.04, sizeBias: 1.0 },
      visual: { skin: '#f5d4bc', hair: 'neat_bangs', beard: 'none', accessory: 'glasses_headset', badge: '🏆' }
    },
    {
      id: 'uzi',
      group: 'lol',
      groupLabel: 'LoL',
      displayName: 'Uzi',
      jerseyNumber: '7',
      primaryColor: '#111827',
      secondaryColor: '#dc2626',
      accentColor: '#fef3c7',
      bgTop: '#78350f',
      bgBot: '#090d16',
      persona: 'loose_tricky',
      personaLabel: '狂小狗压制',
      aiBias: { openMod: 0.04, bluffMod: 0.05, callMod: 0.02, valMod: 0.02, trapBonus: 0.0, sizeBias: 1.04 },
      visual: { skin: '#f4d0b5', hair: 'short_black', beard: 'none', accessory: 'glasses_headset', badge: '🐶' }
    },
    {
      id: 'theshy',
      group: 'lol',
      groupLabel: 'LoL',
      displayName: 'TheShy',
      jerseyNumber: '1',
      primaryColor: '#f8fafc',
      secondaryColor: '#0284c7',
      accentColor: '#38bdf8',
      bgTop: '#334155',
      bgBot: '#090d16',
      persona: 'aggro_tempo',
      personaLabel: '极限对拼',
      aiBias: { openMod: 0.05, bluffMod: 0.06, callMod: 0.01, valMod: 0.03, trapBonus: 0.0, sizeBias: 1.09 },
      visual: { skin: '#f6d8c4', hair: 'long_parted', beard: 'none', accessory: 'glasses_headset', badge: '⚔️' }
    }
  ];

  const BY_ID = new Map(ROSTER.map(c => [c.id, c]));

  function isValidAvatarId(id) {
    return typeof id === 'string' && BY_ID.has(id);
  }

  function sanitizeAvatarId(id) {
    return (typeof id === 'string' && BY_ID.has(id)) ? id : DEFAULT_AVATAR_ID;
  }

  function getCharacterById(id) {
    if (typeof id === 'string' && BY_ID.has(id)) return BY_ID.get(id);
    return BY_ID.get(DEFAULT_AVATAR_ID) || ROSTER[0];
  }

  function getByGroup(groupId) {
    if (!groupId || groupId === 'all') return ROSTER.slice();
    return ROSTER.filter(c => c.group === groupId);
  }

  // Fisher-Yates unique random AI assignment excluding hero / occupied IDs
  function pickRandomUniqueAI(excludeIds = [], count = 1) {
    const excludeSet = new Set(Array.isArray(excludeIds) ? excludeIds.filter(Boolean) : [excludeIds].filter(Boolean));
    let pool = ROSTER.filter(c => !excludeSet.has(c.id));
    if (pool.length < count) {
      // Fallback only if more seats requested than remaining pool (never happens for 9-Max with 18 legends!)
      pool = pool.concat(ROSTER.filter(c => excludeSet.has(c.id)));
    }
    const arr = pool.slice();
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr.slice(0, Math.max(0, count));
  }

  return {
    DEFAULT_AVATAR_ID,
    GROUPS,
    ROSTER,
    isValidAvatarId,
    sanitizeAvatarId,
    getCharacterById,
    getByGroup,
    pickRandomUniqueAI
  };
}));

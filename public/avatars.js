(function (global) {
  'use strict';

  /**
   * 18-Legend 2D Cel-Shaded Cartoon Vector Portrait Renderer (Brawl-Stars / Comic Style)
   *
   * Art Direction:
   *  - Bold dark-charcoal outer ink outlines (#171929) + crisp fine inner linework
   *  - 2-layer cel shading (base skin + curved shadow crescent + chin neck-shadow + warm highlights)
   *  - Expressive anime/comic eyes (sclera + iris + catchlight) & bespoke per-character silhouettes
   *  - 4 Group-themed radial halo backdrops (Basketball amber-gold / Football emerald / CS2 icy-blue / LoL violet-gold)
   *  - Custom crisp vector mini corner badges (zero blurry OS emoji differences)
   *  - Preserves automatic /public/avatars/<id>.png hot-swap priority loading!
   */

  const INK = '#171929';
  const availablePngIds = new Set();
  const svgCache = new Map();
  let pngProbePromise = null;

  function initPngHotSwap(onReady) {
    if (pngProbePromise) return pngProbePromise;
    if (typeof fetch !== 'function') {
      pngProbePromise = Promise.resolve(availablePngIds);
      return pngProbePromise;
    }
    pngProbePromise = fetch('/api/avatar-pngs')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data && Array.isArray(data.ids)) {
          data.ids.forEach((id) => availablePngIds.add(String(id)));
          if (typeof onReady === 'function' && availablePngIds.size > 0) onReady();
        }
        return availablePngIds;
      })
      .catch(() => availablePngIds);
    return pngProbePromise;
  }

  // Group-themed cartoon radial backdrop + subtle decorative halo ring
  const GROUP_HALO = {
    basketball: {
      top: '#ffcb57', mid: '#f97316', bot: '#7c2d12', ring: '#fb923c', inner: '#fef08a',
      deco: '<path d="M8 50 Q50 38 92 50" fill="none" stroke="rgba(255,255,255,0.20)" stroke-width="2.2"/><circle cx="50" cy="50" r="38" fill="none" stroke="rgba(255,245,190,0.24)" stroke-width="1.6" stroke-dasharray="6 5"/>'
    },
    football: {
      top: '#6ee7b7', mid: '#10b981', bot: '#064e3b', ring: '#34d399', inner: '#d1fae5',
      deco: '<circle cx="50" cy="50" r="36" fill="none" stroke="rgba(255,255,255,0.22)" stroke-width="2"/><path d="M50 8 L50 92" stroke="rgba(255,255,255,0.12)" stroke-width="2"/>'
    },
    cs2: {
      top: '#7dd3fc', mid: '#0284c7', bot: '#0c2344', ring: '#38bdf8', inner: '#e0f2fe',
      deco: '<circle cx="50" cy="50" r="37" fill="none" stroke="rgba(186,230,253,0.28)" stroke-width="1.6" stroke-dasharray="10 6"/><path d="M12 50 H22 M78 50 H88 M50 12 V20" stroke="rgba(186,230,253,0.32)" stroke-width="1.8" stroke-linecap="round"/>'
    },
    lol: {
      top: '#e879f9', mid: '#7c3aed', bot: '#2e1065', ring: '#c084fc', inner: '#fde047',
      deco: '<path d="M20 24 L22 19 L24 24 L29 26 L24 28 L22 33 L20 28 L15 26 Z" fill="rgba(254,240,138,0.65)"/><path d="M78 22 L79.5 18.5 L81 22 L84.5 23.5 L81 25 L79.5 28.5 L78 25 L74.5 23.5 Z" fill="rgba(254,240,138,0.55)"/><circle cx="50" cy="50" r="38" fill="none" stroke="rgba(253,224,71,0.24)" stroke-width="1.5"/>'
    }
  };

  // Bespoke 2D Cartoon Character Recipes (18 iconic legends)
  const PROFILES = {
    jordan: {
      skin: '#8b5332', shade: '#66381e', cheek: 'rgba(180,68,42,0.22)',
      face: 'athletic', hair: 'bald_gloss', eyes: 'intense_narrow', brows: 'confident_sharp',
      mouth: 'tongue_smirk', beard: 'none', jersey: 'bball_v', primary: '#ce1141', secondary: '#141724', trim: '#ffffff', num: '23',
      extra: 'gold_earring', badge: 'basketball'
    },
    lebron: {
      skin: '#7e4a2b', shade: '#593018', cheek: 'rgba(160,60,38,0.18)',
      face: 'strong_jaw', hair: 'buzz_dark', eyes: 'regal_calm', brows: 'king_firm',
      mouth: 'king_smile', beard: 'lebron_square', jersey: 'bball_v', primary: '#fdb927', secondary: '#552583', trim: '#ffffff', num: '23',
      extra: 'white_headband', badge: 'crown'
    },
    curry: {
      skin: '#d49a6a', shade: '#b07447', cheek: 'rgba(235,105,85,0.26)',
      face: 'round_youth', hair: 'curly_fluff', eyes: 'bright_happy', brows: 'warm_arch',
      mouth: 'mouthguard_grin', beard: 'light_goatee', jersey: 'bball_v', primary: '#1d428a', secondary: '#ffc72c', trim: '#ffffff', num: '30',
      extra: 'none', badge: 'target'
    },
    harden: {
      skin: '#8c5433', shade: '#65381d', cheek: 'rgba(170,62,38,0.18)',
      face: 'athletic', hair: 'mohawk_fade', eyes: 'cool_half', brows: 'cocky_raise',
      mouth: 'cool_smirk', beard: 'harden_mega', jersey: 'bball_v', primary: '#c8102e', secondary: '#ffffff', trim: '#141724', num: '13',
      extra: 'none', badge: 'beard_star'
    },
    kd: {
      skin: '#79472a', shade: '#552f19', cheek: 'rgba(145,55,35,0.14)',
      face: 'slim_narrow', hair: 'buzz_tight', eyes: 'reaper_cold', brows: 'cold_flat',
      mouth: 'flat_cool', beard: 'kd_chin', jersey: 'bball_v', primary: '#18181b', secondary: '#f8fafc', trim: '#f97316', num: '35',
      extra: 'none', badge: 'scythe'
    },
    messi: {
      skin: '#f0c5a3', shade: '#d49e78', cheek: 'rgba(239,115,105,0.24)',
      face: 'athletic', hair: 'messi_wavy', eyes: 'calm_warm', brows: 'gentle_firm',
      mouth: 'warm_smile', beard: 'messi_beard', jersey: 'football_stripes', primary: '#38bdf8', secondary: '#ffffff', trim: '#0284c7', num: '10',
      extra: 'none', badge: 'star'
    },
    cr7: {
      skin: '#e0a882', shade: '#be815b', cheek: 'rgba(225,100,80,0.20)',
      face: 'chiseled', hair: 'cr7_quiff', eyes: 'confident_sharp', brows: 'cocky_raise',
      mouth: 'cr7_grin', beard: 'none', jersey: 'football_collar', primary: '#991b1b', secondary: '#15803d', trim: '#fde047', num: '7',
      extra: 'captain_armband', badge: 'bolt'
    },
    neymar: {
      skin: '#cf9569', shade: '#a96f44', cheek: 'rgba(235,100,82,0.24)',
      face: 'athletic', hair: 'neymar_ramen', eyes: 'cheeky_wink', brows: 'playful_arch',
      mouth: 'cheeky_grin', beard: 'chin_trim', jersey: 'football_collar', primary: '#facc15', secondary: '#16a34a', trim: '#1d4ed8', num: '10',
      extra: 'neymar_band_stud', badge: 'sparkle'
    },
    r9: {
      skin: '#c3875b', shade: '#9b6239', cheek: 'rgba(220,90,72,0.24)',
      face: 'round_full', hair: 'r9_afu', eyes: 'joyful_big', brows: 'happy_high',
      mouth: 'big_toothy', beard: 'none', jersey: 'football_collar', primary: '#eab308', secondary: '#15803d', trim: '#ffffff', num: '9',
      extra: 'none', badge: 'flame'
    },
    maguire: {
      skin: '#f3c9aa', shade: '#d49f7d', cheek: 'rgba(235,115,100,0.22)',
      face: 'maguire_square', hair: 'maguire_side', eyes: 'stoic_firm', brows: 'thick_straight',
      mouth: 'stoic_line', beard: 'stubble', jersey: 'football_collar', primary: '#da291c', secondary: '#ffffff', trim: '#18181b', num: '5',
      extra: 'captain_armband', badge: 'shield'
    },
    rooney: {
      skin: '#f6cab0', shade: '#d69d7c', cheek: 'rgba(244,105,95,0.28)',
      face: 'rooney_round', hair: 'rooney_crew', eyes: 'fierce_fire', brows: 'angry_determined',
      mouth: 'grit_roar', beard: 'none', jersey: 'football_collar', primary: '#da291c', secondary: '#ffffff', trim: '#f97316', num: '10',
      extra: 'none', badge: 'flame'
    },
    s1mple: {
      skin: '#f3cbb0', shade: '#d4a182', cheek: 'rgba(235,112,102,0.20)',
      face: 'athletic', hair: 's1mple_swept', eyes: 'sniper_sharp', brows: 'confident_sharp',
      mouth: 'confident_smirk', beard: 'stubble', jersey: 'esports_zip', primary: '#facc15', secondary: '#141724', trim: '#fef08a', num: '',
      extra: 'rect_glasses_headset', badge: 'crosshair'
    },
    zywoo: {
      skin: '#f5ceb6', shade: '#d6a487', cheek: 'rgba(240,120,110,0.25)',
      face: 'round_youth', hair: 'zywoo_brown', eyes: 'calm_warm', brows: 'warm_arch',
      mouth: 'warm_smile', beard: 'none', jersey: 'esports_zip', primary: '#1e3a8a', secondary: '#facc15', trim: '#ffffff', num: '',
      extra: 'pro_headset', badge: 'bee'
    },
    niko: {
      skin: '#efc4a8', shade: '#cf9a79', cheek: 'rgba(235,115,105,0.22)',
      face: 'athletic', hair: 'niko_spiky', eyes: 'tense_eyes', brows: 'sheepish_worry',
      mouth: 'tense_wobble', beard: 'niko_beard', jersey: 'esports_zip', primary: '#dc2626', secondary: '#141724', trim: '#f8fafc', num: '',
      extra: 'pro_headset_sweat', badge: 'sweat'
    },
    donk: {
      skin: '#f7d5be', shade: '#dbb094', cheek: 'rgba(242,122,115,0.24)',
      face: 'slim_youth', hair: 'donk_fluffy_bangs', eyes: 'fierce_fire', brows: 'angry_determined',
      mouth: 'intense_smirk', beard: 'none', jersey: 'esports_zip', primary: '#141724', secondary: '#ef4444', trim: '#f8fafc', num: '',
      extra: 'pro_headset', badge: 'bolt'
    },
    faker: {
      skin: '#f6d6be', shade: '#d9ae90', cheek: 'rgba(240,125,120,0.18)',
      face: 'athletic', hair: 'faker_neat', eyes: 'demon_calm', brows: 'king_firm',
      mouth: 'serene_smile', beard: 'none', jersey: 'esports_jacket', primary: '#e11d48', secondary: '#ffffff', trim: '#141724', num: '',
      extra: 'round_glasses', badge: 'trophy'
    },
    uzi: {
      skin: '#f5d2b8', shade: '#d6a686', cheek: 'rgba(245,112,102,0.30)',
      face: 'rooney_round', hair: 'uzi_short', eyes: 'fierce_fire', brows: 'angry_determined',
      mouth: 'uzi_shout', beard: 'none', jersey: 'esports_jacket', primary: '#141724', secondary: '#dc2626', trim: '#fbbf24', num: '',
      extra: 'round_glasses', badge: 'puppy'
    },
    theshy: {
      skin: '#f8dbc7', shade: '#dcb49a', cheek: 'rgba(240,130,125,0.16)',
      face: 'slim_youth', hair: 'theshy_silky', eyes: 'aloof_cool', brows: 'gentle_firm',
      mouth: 'aloof_smile', beard: 'none', jersey: 'esports_jacket', primary: '#f8fafc', secondary: '#0284c7', trim: '#1e293b', num: '',
      extra: 'wire_glasses', badge: 'sword'
    }
  };

  function buildFaceAndNeck(p) {
    // Neck + bold ink + curved under-chin cel shadow
    let out = `
      <path d="M41 61 L41 74 Q50 79 59 74 L59 61 Z" fill="${p.skin}" stroke="${INK}" stroke-width="3" stroke-linejoin="round"/>
      <path d="M42.5 62 Q50 70 57.5 62 L57.5 67 Q50 73 42.5 67 Z" fill="${p.shade}" opacity="0.72"/>
    `;

    // Ears with inner fold line
    const earX = p.face === 'maguire_square' ? 23.5 : (p.face === 'slim_narrow' || p.face === 'slim_youth' ? 28.5 : (p.face === 'rooney_round' || p.face === 'round_full' ? 24.5 : 26.5));
    const earR = 100 - earX;
    out += `
      <ellipse cx="${earX}" cy="49" rx="5.2" ry="6.6" fill="${p.skin}" stroke="${INK}" stroke-width="2.8"/>
      <path d="M${earX - 1.2} 46.8 Q${earX + 1.6} 49 ${earX - 0.6} 51.4" fill="none" stroke="${p.shade}" stroke-width="1.6" stroke-linecap="round"/>
      <ellipse cx="${earR}" cy="49" rx="5.2" ry="6.6" fill="${p.skin}" stroke="${INK}" stroke-width="2.8"/>
      <path d="M${earR + 1.2} 46.8 Q${earR - 1.6} 49 ${earR + 0.6} 51.4" fill="none" stroke="${p.shade}" stroke-width="1.6" stroke-linecap="round"/>
    `;

    // Bespoke cartoon face silhouette + 2-layer cel shade & rim highlight
    let headPath = '';
    let shadePath = '';
    if (p.face === 'maguire_square') {
      // Maguire's legendary square jaw!
      headPath = 'M26 30 C26 20 34 17 50 17 C66 17 74 20 74 30 L74 56 C74 65 66 68 50 68 C34 68 26 65 26 56 Z';
      shadePath = 'M64 21 C71 23 73 28 73 36 L73 55 C73 63 65 67 51 67 C61 64 67 59 67 48 C67 34 66 25 64 21 Z';
    } else if (p.face === 'strong_jaw') {
      headPath = 'M28 32 C28 19 37 16 50 16 C63 16 72 19 72 32 L71 54 C70 64 61 69 50 69 C39 69 30 64 29 54 Z';
      shadePath = 'M62 20 C69 24 71 32 70 53 C69 62 61 67 50 68 C60 64 64 58 64 46 C64 32 64 24 62 20 Z';
    } else if (p.face === 'chiseled') {
      headPath = 'M29 31 C29 19 38 16 50 16 C62 16 71 19 71 31 L69 54 C67 62 58 69 50 69 C42 69 33 62 31 54 Z';
      shadePath = 'M62 21 C68 24 70 32 68 53 C66 61 58 67 50 68 C59 63 63 56 63 45 Z';
    } else if (p.face === 'slim_narrow' || p.face === 'slim_youth') {
      headPath = 'M31 32 C31 19 39 16 50 16 C61 16 69 19 69 32 L68 53 C66 63 58 69 50 69 C42 69 34 63 32 53 Z';
      shadePath = 'M60 20 C66 24 68 32 67 52 C65 61 58 67 50 68 C58 63 61 56 61 45 Z';
    } else if (p.face === 'rooney_round' || p.face === 'round_full') {
      headPath = 'M26 44 C26 24 35 17 50 17 C65 17 74 24 74 44 C74 60 64 69 50 69 C36 69 26 60 26 44 Z';
      shadePath = 'M63 22 C70 27 73 35 73 44 C73 59 63 67 50 68 C60 64 66 56 66 44 C66 34 65 26 63 22 Z';
    } else if (p.face === 'round_youth') {
      headPath = 'M28 44 C28 24 36 17 50 17 C64 17 72 24 72 44 C72 60 62 68 50 68 C38 68 28 60 28 44 Z';
      shadePath = 'M62 22 C69 27 71 35 71 44 C71 58 61 66 50 67 C59 63 64 56 64 44 Z';
    } else {
      // Athletic hero cartoon face
      headPath = 'M28 36 C28 21 37 16 50 16 C63 16 72 21 72 36 C72 56 63 68 50 68 C37 68 28 56 28 36 Z';
      shadePath = 'M62 21 C69 25 71 32 71 38 C71 55 62 66 50 67 C59 63 64 55 64 42 C64 31 64 25 62 21 Z';
    }

    out += `
      <path d="${headPath}" fill="${p.skin}" stroke="${INK}" stroke-width="3.2" stroke-linejoin="round"/>
      <path d="${shadePath}" fill="${p.shade}" opacity="0.45"/>
      <!-- Soft cartoon cheek blush & nose -->
      <ellipse cx="36" cy="53" rx="4.5" ry="2.6" fill="${p.cheek}"/>
      <ellipse cx="64" cy="53" rx="4.5" ry="2.6" fill="${p.cheek}"/>
      <path d="M49.5 47.5 Q47.2 51.8 50.5 52.8" fill="none" stroke="${p.shade}" stroke-width="2.0" stroke-linecap="round"/>
      <ellipse cx="42" cy="30" rx="5.5" ry="2.4" fill="rgba(255,255,255,0.18)" transform="rotate(-14 42 30)"/>
    `;
    return out;
  }

  function buildEyesAndBrows(p) {
    let eyes = '';
    const eyePair = (ly, ry, rx, rIris, lidTopL, lidTopR) => `
      <ellipse cx="40.5" cy="${ly}" rx="${rx}" ry="4.4" fill="#ffffff" stroke="${INK}" stroke-width="2.1"/>
      <circle cx="41.2" cy="${ly + 0.3}" r="${rIris}" fill="${INK}"/>
      <circle cx="42.4" cy="${ly - 1.1}" r="1.25" fill="#ffffff"/>
      ${lidTopL || ''}
      <ellipse cx="59.5" cy="${ry}" rx="${rx}" ry="4.4" fill="#ffffff" stroke="${INK}" stroke-width="2.1"/>
      <circle cx="58.8" cy="${ry + 0.3}" r="${rIris}" fill="${INK}"/>
      <circle cx="60.0" cy="${ry - 1.1}" r="1.25" fill="#ffffff"/>
      ${lidTopR || ''}
    `;

    switch (p.eyes) {
      case 'intense_narrow':
      case 'reaper_cold':
      case 'sniper_sharp':
        eyes = `
          <path d="M35 44.5 Q40.5 42.2 46 44.5 Q40.5 48.2 35 44.5 Z" fill="#ffffff" stroke="${INK}" stroke-width="2.1"/>
          <circle cx="41.2" cy="44.8" r="2.2" fill="${INK}"/><circle cx="42.1" cy="43.8" r="0.95" fill="#ffffff"/>
          <path d="M54 44.5 Q59.5 42.2 65 44.5 Q59.5 48.2 54 44.5 Z" fill="#ffffff" stroke="${INK}" stroke-width="2.1"/>
          <circle cx="58.8" cy="44.8" r="2.2" fill="${INK}"/><circle cx="59.7" cy="43.8" r="0.95" fill="#ffffff"/>
        `;
        break;
      case 'cool_half':
      case 'aloof_cool':
        eyes = eyePair(45, 45, 4.9, 2.3,
          `<path d="M35.2 43.2 L45.8 43.6 L45.8 40.2 L35.2 40.2 Z" fill="${p.skin}"/><line x1="35.2" y1="43.2" x2="45.8" y2="43.6" stroke="${INK}" stroke-width="2.2" stroke-linecap="round"/>`,
          `<path d="M54.2 43.6 L64.8 43.2 L64.8 40.2 L54.2 40.2 Z" fill="${p.skin}"/><line x1="54.2" y1="43.6" x2="64.8" y2="43.2" stroke="${INK}" stroke-width="2.2" stroke-linecap="round"/>`);
        break;
      case 'cheeky_wink':
        // Neymar playful wink!
        eyes = `
          <ellipse cx="40.5" cy="45" rx="4.8" ry="4.5" fill="#ffffff" stroke="${INK}" stroke-width="2.1"/>
          <circle cx="41.3" cy="45.2" r="2.5" fill="${INK}"/><circle cx="42.5" cy="43.9" r="1.2" fill="#ffffff"/>
          <path d="M54.5 45.2 Q59.5 41.2 64.8 45.5" fill="none" stroke="${INK}" stroke-width="2.8" stroke-linecap="round"/>
        `;
        break;
      case 'fierce_fire':
        eyes = `
          <path d="M35.2 43.4 L45.8 45.4 Q40.5 49.2 35.2 45.5 Z" fill="#ffffff" stroke="${INK}" stroke-width="2.1"/>
          <circle cx="41.2" cy="45.4" r="2.2" fill="${INK}"/><circle cx="42.1" cy="44.4" r="1.0" fill="#ffffff"/>
          <path d="M64.8 43.4 L54.2 45.4 Q59.5 49.2 64.8 45.5 Z" fill="#ffffff" stroke="${INK}" stroke-width="2.1"/>
          <circle cx="58.8" cy="45.4" r="2.2" fill="${INK}"/><circle cx="59.7" cy="44.4" r="1.0" fill="#ffffff"/>
        `;
        break;
      case 'tense_eyes':
        eyes = eyePair(45.2, 45.2, 4.6, 2.0, '', '');
        break;
      case 'bright_happy':
      case 'joyful_big':
        eyes = eyePair(44.6, 44.6, 5.1, 2.7, '', '');
        break;
      default:
        eyes = eyePair(44.8, 44.8, 4.8, 2.4, '', '');
    }

    let brows = '';
    switch (p.brows) {
      case 'confident_sharp':
        brows = `<path d="M34 39.2 L45.8 40.6" stroke="${INK}" stroke-width="2.9" stroke-linecap="round"/><path d="M66 39.2 L54.2 40.6" stroke="${INK}" stroke-width="2.9" stroke-linecap="round"/>`;
        break;
      case 'cocky_raise':
        brows = `<path d="M34.2 39.8 Q40 37.5 45.6 39.6" fill="none" stroke="${INK}" stroke-width="2.8" stroke-linecap="round"/><path d="M54.4 39.2 Q59.8 35.2 65.8 38.2" fill="none" stroke="${INK}" stroke-width="2.8" stroke-linecap="round"/>`;
        break;
      case 'angry_determined':
        brows = `<path d="M34 37.8 L46 41.6" stroke="${INK}" stroke-width="3.2" stroke-linecap="round"/><path d="M66 37.8 L54 41.6" stroke="${INK}" stroke-width="3.2" stroke-linecap="round"/>`;
        break;
      case 'sheepish_worry':
        // NiKo cute cartoon slight tension
        brows = `<path d="M34.5 40.6 L45.5 37.6" stroke="${INK}" stroke-width="2.6" stroke-linecap="round"/><path d="M65.5 40.6 L54.5 37.6" stroke="${INK}" stroke-width="2.6" stroke-linecap="round"/>`;
        break;
      case 'thick_straight':
        brows = `<path d="M33.5 39.2 L46.2 39.8" stroke="${INK}" stroke-width="3.6" stroke-linecap="round"/><path d="M53.8 39.8 L66.5 39.2" stroke="${INK}" stroke-width="3.6" stroke-linecap="round"/>`;
        break;
      case 'cold_flat':
        brows = `<path d="M35 40.2 L45.8 40.2" stroke="${INK}" stroke-width="2.8" stroke-linecap="round"/><path d="M54.2 40.2 L65 40.2" stroke="${INK}" stroke-width="2.8" stroke-linecap="round"/>`;
        break;
      case 'happy_high':
        brows = `<path d="M34.5 38.0 Q40.5 34.8 45.8 37.8" fill="none" stroke="${INK}" stroke-width="2.6" stroke-linecap="round"/><path d="M54.2 37.8 Q59.5 34.8 65.5 38.0" fill="none" stroke="${INK}" stroke-width="2.6" stroke-linecap="round"/>`;
        break;
      default:
        brows = `<path d="M34.5 39.4 Q40.5 37.2 45.8 39.4" fill="none" stroke="${INK}" stroke-width="2.6" stroke-linecap="round"/><path d="M54.2 39.4 Q59.5 37.2 65.5 39.4" fill="none" stroke="${INK}" stroke-width="2.6" stroke-linecap="round"/>`;
    }
    return eyes + brows;
  }

  function buildMouth(p) {
    switch (p.mouth) {
      case 'tongue_smirk':
        // Jordan iconic confident smirk + cheeky cartoon tongue-out easter egg!
        return `
          <path d="M41.5 57.5 Q50 61.8 59.5 56.2" fill="none" stroke="${INK}" stroke-width="2.4" stroke-linecap="round"/>
          <path d="M50.5 58.8 C50.5 64.8 57.5 65.2 57.2 57.8 Z" fill="#fb7185" stroke="${INK}" stroke-width="1.9" stroke-linejoin="round"/>
          <line x1="53.8" y1="59.0" x2="54.2" y2="62.2" stroke="#be123c" stroke-width="1.2" stroke-linecap="round"/>
        `;
      case 'mouthguard_grin':
        // Curry sunny grin + unmistakable white mouthguard chewing detail!
        return `
          <path d="M40.5 56.5 Q50 64.2 59.5 56.5 Z" fill="#ffffff" stroke="${INK}" stroke-width="2.2" stroke-linejoin="round"/>
          <rect x="52.5" y="57.2" width="7.2" height="4.2" rx="2" fill="#e0f2fe" stroke="${INK}" stroke-width="1.7" transform="rotate(14 56 59)"/>
        `;
      case 'big_toothy':
        // R9 joyful open toothy laugh!
        return `
          <path d="M39.5 56.2 Q50 66.5 60.5 56.2 Z" fill="#991b1b" stroke="${INK}" stroke-width="2.3" stroke-linejoin="round"/>
          <path d="M41.2 56.6 L58.8 56.6 L57.5 59.8 L42.5 59.8 Z" fill="#ffffff"/>
          <path d="M45 63.0 Q50 61.2 55 63.0" fill="#fb7185"/>
        `;
      case 'uzi_shout':
        // Uzi passionate hype roar!
        return `
          <path d="M41 56.5 Q50 53.8 59 56.5 C59.5 64.5 40.5 64.5 41 56.5 Z" fill="#991b1b" stroke="${INK}" stroke-width="2.3" stroke-linejoin="round"/>
          <path d="M42.8 56.4 Q50 55.2 57.2 56.4 L56.5 58.8 L43.5 58.8 Z" fill="#ffffff"/>
          <ellipse cx="50" cy="61.8" rx="4.2" ry="1.8" fill="#fb7185"/>
        `;
      case 'grit_roar':
        // Rooney fiery grit teeth!
        return `
          <path d="M41.5 57.5 Q50 55.5 58.5 57.5 L57.5 61.5 Q50 62.8 42.5 61.5 Z" fill="#ffffff" stroke="${INK}" stroke-width="2.2" stroke-linejoin="round"/>
          <line x1="42.5" y1="59.4" x2="57.5" y2="59.4" stroke="${INK}" stroke-width="1.2"/>
        `;
      case 'cr7_grin':
      case 'cheeky_grin':
        return `
          <path d="M41 57.2 Q50.5 63.4 59.8 56.4 Q51 59.2 41 57.2 Z" fill="#ffffff" stroke="${INK}" stroke-width="2.1" stroke-linejoin="round"/>
        `;
      case 'tense_wobble':
        // NiKo cute nervous wobbly grin
        return `<path d="M42.5 58.8 Q46 57.2 50 58.8 Q54 60.4 57.5 58.4" fill="none" stroke="${INK}" stroke-width="2.3" stroke-linecap="round"/>`;
      case 'stoic_line':
      case 'flat_cool':
        return `<path d="M43 58.6 L57 58.6" fill="none" stroke="${INK}" stroke-width="2.5" stroke-linecap="round"/>`;
      case 'cool_smirk':
      case 'confident_smirk':
      case 'intense_smirk':
        return `<path d="M42.5 58.6 Q51 60.5 58.5 56.4" fill="none" stroke="${INK}" stroke-width="2.4" stroke-linecap="round"/>`;
      case 'aloof_smile':
      case 'serene_smile':
      case 'king_smile':
        return `<path d="M43 57.8 Q50 61.4 57 57.8" fill="none" stroke="${INK}" stroke-width="2.3" stroke-linecap="round"/>`;
      default:
        return `<path d="M41.8 57.2 Q50 62.6 58.2 57.2" fill="none" stroke="${INK}" stroke-width="2.4" stroke-linecap="round"/>`;
    }
  }

  function buildBeard(p) {
    switch (p.beard) {
      case 'harden_mega':
        // Harden's iconic massive layered cel-shaded beard silhouette!
        return `
          <path d="M27.5 48 C25.5 66 34 78 50 78 C66 78 74.5 66 72.5 48 C68 54 62 56.5 57.5 55.2 C54 54.2 46 54.2 42.5 55.2 C38 56.5 32 54 27.5 48 Z" fill="#18181b" stroke="${INK}" stroke-width="3.0" stroke-linejoin="round"/>
          <path d="M34 65 Q50 72 66 65" fill="none" stroke="#3f3f46" stroke-width="2.0" stroke-linecap="round"/>
          <path d="M42 56.5 Q50 54.2 58 56.5" fill="none" stroke="#18181b" stroke-width="3.2" stroke-linecap="round"/>
        `;
      case 'lebron_square':
        return `
          <path d="M29.5 51 C29.5 64 37 70 50 70 C63 70 70.5 64 70.5 51 C66 56 60 58 56 57.5 C52 57 48 57 44 57.5 C40 58 34 56 29.5 51 Z" fill="#1c1917" stroke="${INK}" stroke-width="2.4" stroke-linejoin="round"/>
          <path d="M36 63.5 Q50 67.5 64 63.5" fill="none" stroke="#3f3f46" stroke-width="1.5" stroke-linecap="round"/>
        `;
      case 'messi_beard':
        return `
          <path d="M30.5 52 C31 63 38 69 50 69 C62 69 69 63 69.5 52 C65 56.5 60 58.2 56 57.8 C52 57.2 48 57.2 44 57.8 C40 58.2 35 56.5 30.5 52 Z" fill="#6b4226" stroke="${INK}" stroke-width="2.0" opacity="0.92"/>
        `;
      case 'niko_beard':
        return `
          <path d="M31 53 C31.5 63.5 39 68.5 50 68.5 C61 68.5 68.5 63.5 69 53 C64.5 57.2 59.5 58.5 50 58.5 C40.5 58.5 35.5 57.2 31 53 Z" fill="#3f2b1d" opacity="0.88"/>
        `;
      case 'light_goatee':
        return `<path d="M43 60.5 Q50 66.5 57 60.5 L55.2 65.2 Q50 68.2 44.8 65.2 Z" fill="#3b2618" opacity="0.85"/>`;
      case 'kd_chin':
      case 'chin_trim':
        return `<path d="M44 63 Q50 67.5 56 63" fill="none" stroke="#1c1917" stroke-width="3.6" stroke-linecap="round"/>`;
      case 'stubble':
        return `<path d="M30 56 C32 64.5 40 67.5 50 67.5 C60 67.5 68 64.5 70 56" fill="none" stroke="rgba(68,46,32,0.34)" stroke-width="4.2" stroke-linecap="round"/>`;
      default:
        return '';
    }
  }

  function buildHair(p) {
    switch (p.hair) {
      case 'bald_gloss':
        // Jordan gleaming iconic dome shine!
        return `
          <path d="M36 25 Q43 19.5 51 21.5" fill="none" stroke="rgba(255,255,255,0.58)" stroke-width="3.4" stroke-linecap="round"/>
          <circle cx="56" cy="22.8" r="1.8" fill="rgba(255,255,255,0.48)"/>
        `;
      case 'buzz_dark':
      case 'buzz_tight':
        return `<path d="M29 36 C29 18 39 14 50 14 C61 14 71 18 71 36 C65 28 35 28 29 36 Z" fill="#18181b" stroke="${INK}" stroke-width="2.6" stroke-linejoin="round"/>`;
      case 'curly_fluff':
        // Curry fluffy dark curls!
        return `
          <path d="M27 40 C24 22 35 12 50 12 C65 12 76 22 73 40 C68 31 60 28 50 29 C40 28 32 31 27 40 Z" fill="#291d16" stroke="${INK}" stroke-width="2.8" stroke-linejoin="round"/>
          <circle cx="35" cy="21" r="5.5" fill="#291d16" stroke="${INK}" stroke-width="2.4"/>
          <circle cx="45" cy="17" r="6.2" fill="#291d16" stroke="${INK}" stroke-width="2.4"/>
          <circle cx="56" cy="17.5" r="6.0" fill="#291d16" stroke="${INK}" stroke-width="2.4"/>
          <circle cx="66" cy="22" r="5.2" fill="#291d16" stroke="${INK}" stroke-width="2.4"/>
          <path d="M40 19 Q49 15.5 59 19" fill="none" stroke="#5c402c" stroke-width="2.0" stroke-linecap="round"/>
        `;
      case 'mohawk_fade':
        return `
          <path d="M38 29 C38 12 43 10 50 10 C57 10 62 12 62 29 Q50 26 38 29 Z" fill="#141418" stroke="${INK}" stroke-width="2.8" stroke-linejoin="round"/>
          <path d="M45 14 L46 23 M54 14 L53 23" stroke="#3f3f46" stroke-width="1.6" stroke-linecap="round"/>
          <path d="M28 40 C28 31 33 27 38 28 L33 39 Z" fill="#27272a" stroke="${INK}" stroke-width="2.0"/>
          <path d="M72 40 C72 31 67 27 62 28 L67 39 Z" fill="#27272a" stroke="${INK}" stroke-width="2.0"/>
        `;
      case 'messi_wavy':
        return `
          <path d="M26 42 C25 19 36 12 51 12 C67 12 75 21 73 41 C68 31 60 27 49 29 C40 31 31 32 26 42 Z" fill="#5b3821" stroke="${INK}" stroke-width="2.8" stroke-linejoin="round"/>
          <path d="M35 23 Q48 16 63 22" fill="none" stroke="#8c5a37" stroke-width="2.4" stroke-linecap="round"/>
          <path d="M32 30 Q43 24 56 26" fill="none" stroke="#7a4c2d" stroke-width="1.8" stroke-linecap="round"/>
        `;
      case 'cr7_quiff':
        // CR7 iconic tall sculpted pompadour quiff!
        return `
          <path d="M28 40 C27 28 31 20 35 16 L41 11 C50 8 63 11 69 19 C74 25 73 34 72 40 C68 31 60 26 50 27 C40 27 33 31 28 40 Z" fill="#1a1817" stroke="${INK}" stroke-width="2.9" stroke-linejoin="round"/>
          <path d="M39 18 Q51 12 64 19" fill="none" stroke="#52525b" stroke-width="2.6" stroke-linecap="round"/>
          <path d="M44 23 Q54 19 63 24" fill="none" stroke="#3f3f46" stroke-width="1.8" stroke-linecap="round"/>
        `;
      case 'neymar_ramen':
        // Neymar blonde-tipped curly noodle hair!
        return `
          <path d="M27 38 C26 24 34 15 50 15 C66 15 74 24 73 38 C68 31 32 31 27 38 Z" fill="#2c1e14" stroke="${INK}" stroke-width="2.6"/>
          <path d="M30 27 C28 16 36 11 43 16 C45 9 56 9 58 16 C65 11 73 17 70 27 C64 22 57 24 51 22 C44 24 37 22 30 27 Z" fill="#facc15" stroke="${INK}" stroke-width="2.6" stroke-linejoin="round"/>
          <path d="M37 18 Q44 13 50 18 Q56 13 64 18" fill="none" stroke="#fef08a" stroke-width="2.0" stroke-linecap="round"/>
        `;
      case 'r9_afu':
        // R9 legendary 2002 half-moon "阿福头" bangs + shiny shaved crown!
        return `
          <path d="M36 22 Q45 17 55 19" fill="none" stroke="rgba(255,255,255,0.45)" stroke-width="3.0" stroke-linecap="round"/>
          <path d="M36.5 31.5 C38 22.5 44 20.5 50 20.5 C56 20.5 62 22.5 63.5 31.5 Q50 29.8 36.5 31.5 Z" fill="#141418" stroke="${INK}" stroke-width="2.6" stroke-linejoin="round"/>
        `;
      case 'maguire_side':
        return `
          <path d="M25 38 C24 19 35 12 51 12 C67 12 76 19 75 38 C70 29 62 26 52 27 C41 26 31 29 25 38 Z" fill="#593821" stroke="${INK}" stroke-width="2.9" stroke-linejoin="round"/>
          <path d="M34 21 Q50 15 66 22" fill="none" stroke="#855635" stroke-width="2.2" stroke-linecap="round"/>
        `;
      case 'rooney_crew':
        return `
          <path d="M27 38 C27 19 37 14 50 14 C63 14 73 19 73 38 C67 30 60 28 50 29 C40 28 33 30 27 38 Z" fill="#6b4428" stroke="${INK}" stroke-width="2.8" stroke-linejoin="round"/>
          <path d="M38 20 Q50 17 62 20" fill="none" stroke="#92603d" stroke-width="2.0" stroke-linecap="round"/>
        `;
      case 's1mple_swept':
        return `
          <path d="M28 40 C27 20 37 13 51 13 C66 13 73 21 72 40 C67 31 59 26 48 28 C39 29 33 32 28 40 Z" fill="#634025" stroke="${INK}" stroke-width="2.7" stroke-linejoin="round"/>
          <path d="M37 21 Q50 16 63 22" fill="none" stroke="#8e5e39" stroke-width="2.2" stroke-linecap="round"/>
        `;
      case 'zywoo_brown':
        return `
          <path d="M27 40 C26 20 37 13 50 13 C63 13 74 20 73 40 C67 30 58 27 50 28 C42 27 33 30 27 40 Z" fill="#6d472b" stroke="${INK}" stroke-width="2.7" stroke-linejoin="round"/>
          <path d="M36 22 Q50 17 64 22" fill="none" stroke="#996843" stroke-width="2.2" stroke-linecap="round"/>
        `;
      case 'niko_spiky':
        return `
          <path d="M28 39 L30 25 L36 16 L43 21 L50 12 L57 20 L64 15 L70 25 L72 39 C66 30 34 30 28 39 Z" fill="#221e1c" stroke="${INK}" stroke-width="2.7" stroke-linejoin="round"/>
          <path d="M40 23 L50 16 L60 23" fill="none" stroke="#52525b" stroke-width="1.8" stroke-linecap="round"/>
        `;
      case 'donk_fluffy_bangs':
        // donk signature fluffy youth bangs covering forehead!
        return `
          <path d="M26 45 C24 20 36 12 50 12 C64 12 76 20 74 45 C71 38 69 34 65 37 L61 32 L54 39 L48 32 L42 39 L36 33 C31 36 29 39 26 45 Z" fill="#2b211c" stroke="${INK}" stroke-width="2.8" stroke-linejoin="round"/>
          <path d="M36 21 Q50 15 64 21" fill="none" stroke="#57443a" stroke-width="2.3" stroke-linecap="round"/>
        `;
      case 'faker_neat':
        return `
          <path d="M26 42 C25 18 37 11 50 11 C64 11 75 18 74 42 C69 32 62 29 55 32 L51 27 L45 33 C38 29 31 32 26 42 Z" fill="#171923" stroke="${INK}" stroke-width="2.9" stroke-linejoin="round"/>
          <path d="M36 20 Q49 14 63 20" fill="none" stroke="#475569" stroke-width="2.2" stroke-linecap="round"/>
        `;
      case 'uzi_short':
        return `
          <path d="M26 40 C26 19 36 13 50 13 C64 13 74 19 74 40 C68 30 60 28 50 29 C40 28 32 30 26 40 Z" fill="#171923" stroke="${INK}" stroke-width="2.9" stroke-linejoin="round"/>
          <path d="M36 21 Q50 16 64 21" fill="none" stroke="#475569" stroke-width="2.1" stroke-linecap="round"/>
        `;
      case 'theshy_silky':
        // TheShy smooth silky parted hair!
        return `
          <path d="M25 48 C23 19 36 11 50 11 C64 11 77 19 75 48 C71 38 66 30 56 30 L50 24 L44 30 C34 30 29 38 25 48 Z" fill="#181b26" stroke="${INK}" stroke-width="2.8" stroke-linejoin="round"/>
          <path d="M34 22 Q44 16 50 22 Q56 16 66 22" fill="none" stroke="#64748b" stroke-width="2.1" stroke-linecap="round"/>
        `;
      default:
        return `<path d="M28 38 C28 18 38 14 50 14 C62 14 72 18 72 38 Z" fill="#18181b" stroke="${INK}" stroke-width="2.8"/>`;
    }
  }

  function buildJersey(p) {
    const isLight = p.primary === '#f8fafc' || p.primary === '#facc15' || p.primary === '#eab308' || p.primary === '#fdb927';
    const numColor = isLight ? '#141724' : '#ffffff';
    const numStroke = isLight ? 'rgba(255,255,255,0.65)' : INK;

    let out = `
      <path d="M12 100 C13 76 26 68 50 68 C74 68 87 76 88 100 Z" fill="${p.primary}" stroke="${INK}" stroke-width="3.4" stroke-linejoin="round"/>
      <!-- Cel shadow on right shoulder -->
      <path d="M68 72 C80 77 86 86 87 100 L72 100 C73 88 71 78 68 72 Z" fill="rgba(0,0,0,0.18)"/>
    `;

    if (p.jersey === 'football_stripes') {
      // Messi sky-blue & white stripes
      out += `
        <rect x="26" y="71" width="9" height="29" fill="#ffffff" opacity="0.94"/>
        <rect x="45.5" y="69" width="9" height="31" fill="#ffffff" opacity="0.94"/>
        <rect x="65" y="71" width="9" height="29" fill="#ffffff" opacity="0.94"/>
        <path d="M36 69 Q50 80 64 69" fill="none" stroke="${INK}" stroke-width="3.2"/>
        <path d="M36 69 Q50 80 64 69" fill="none" stroke="#ffffff" stroke-width="2.0"/>
      `;
    } else if (p.jersey === 'bball_v') {
      out += `
        <path d="M35 69 L50 82 L65 69" fill="none" stroke="${p.secondary}" stroke-width="5.2" stroke-linejoin="round"/>
        <path d="M35 69 L50 82 L65 69" fill="none" stroke="${p.trim}" stroke-width="1.8" stroke-linejoin="round"/>
        <path d="M22 76 L26 100 M78 76 L74 100" stroke="${p.secondary}" stroke-width="3.2" stroke-linecap="round"/>
      `;
    } else if (p.jersey === 'esports_zip' || p.jersey === 'esports_jacket') {
      out += `
        <path d="M36 69 L50 80 L64 69" fill="${p.secondary}" stroke="${INK}" stroke-width="2.4" stroke-linejoin="round"/>
        <line x1="50" y1="80" x2="50" y2="100" stroke="${p.trim}" stroke-width="2.4"/>
        <path d="M22 78 L34 86 M78 78 L66 86" stroke="${p.secondary}" stroke-width="4.2" stroke-linecap="round"/>
      `;
    } else {
      // Football collared jersey
      out += `
        <path d="M36 69 Q50 81 64 69" fill="none" stroke="${p.secondary}" stroke-width="4.8" stroke-linecap="round"/>
        <path d="M36 69 Q50 81 64 69" fill="none" stroke="${INK}" stroke-width="1.8" stroke-linecap="round"/>
      `;
    }

    if (p.num) {
      out += `<text x="50" y="95.5" text-anchor="middle" font-family="system-ui,-apple-system,sans-serif" font-size="16" font-weight="900" fill="${numColor}" stroke="${numStroke}" stroke-width="0.9" paint-order="stroke">${p.num}</text>`;
    }
    return out;
  }

  function buildExtras(p) {
    let out = '';
    if (p.extra === 'white_headband') {
      out += `
        <path d="M28 33 Q50 28.5 72 33 L72 39.2 Q50 35 28 39.2 Z" fill="#ffffff" stroke="${INK}" stroke-width="2.6" stroke-linejoin="round"/>
        <path d="M30 36.2 Q50 32.8 70 36.2" fill="none" stroke="#e2e8f0" stroke-width="1.8"/>
      `;
    }
    if (p.extra === 'gold_earring') {
      out += `<circle cx="25.2" cy="55.2" r="2.6" fill="none" stroke="#fde047" stroke-width="2.0"/>`;
    }
    if (p.extra === 'captain_armband') {
      out += `
        <rect x="16" y="81" width="13" height="6.2" rx="2.2" fill="#facc15" stroke="${INK}" stroke-width="2.0" transform="rotate(-14 22 84)"/>
        <text x="22.5" y="85.8" text-anchor="middle" font-family="system-ui,sans-serif" font-size="5.2" font-weight="900" fill="#141724" transform="rotate(-14 22 84)">C</text>
      `;
    }
    if (p.extra === 'neymar_band_stud') {
      out += `
        <path d="M28 31.5 Q50 27.5 72 31.5 L72 36 Q50 32.5 28 36 Z" fill="#16a34a" stroke="${INK}" stroke-width="2.3"/>
        <circle cx="25.5" cy="54.2" r="2.0" fill="#fde047" stroke="${INK}" stroke-width="1.2"/>
      `;
    }
    if (p.extra === 'pro_headset' || p.extra === 'rect_glasses_headset' || p.extra === 'pro_headset_sweat') {
      // Pro esports over-ear headset + curved boom mic
      out += `
        <path d="M22 47 C22 14 78 14 78 47" fill="none" stroke="${INK}" stroke-width="6.4" stroke-linecap="round"/>
        <path d="M22 47 C22 14 78 14 78 47" fill="none" stroke="#334155" stroke-width="2.8" stroke-linecap="round"/>
        <rect x="17.5" y="39" width="9.2" height="19.5" rx="4.5" fill="#1e293b" stroke="${INK}" stroke-width="2.8"/>
        <rect x="20.2" y="43" width="3.2" height="11.5" rx="1.6" fill="${p.secondary}"/>
        <rect x="73.3" y="39" width="9.2" height="19.5" rx="4.5" fill="#1e293b" stroke="${INK}" stroke-width="2.8"/>
        <rect x="76.6" y="43" width="3.2" height="11.5" rx="1.6" fill="${p.secondary}"/>
        <path d="M22 57 Q31 65 42 62.5" fill="none" stroke="${INK}" stroke-width="3.0" stroke-linecap="round"/>
        <circle cx="43" cy="62.3" r="2.4" fill="#0f172a" stroke="${INK}" stroke-width="1.4"/>
      `;
    }
    if (p.extra === 'rect_glasses_headset') {
      // s1mple crisp thick black-framed rectangular glasses with comic lens gloss
      out += `
        <rect x="32.8" y="40.2" width="15.2" height="9.4" rx="2.6" fill="rgba(224,242,254,0.28)" stroke="${INK}" stroke-width="2.6"/>
        <rect x="52.0" y="40.2" width="15.2" height="9.4" rx="2.6" fill="rgba(224,242,254,0.28)" stroke="${INK}" stroke-width="2.6"/>
        <line x1="48.0" y1="44.2" x2="52.0" y2="44.2" stroke="${INK}" stroke-width="2.5"/>
        <path d="M35 42.2 L38 47.4 M54.2 42.2 L57.2 47.4" stroke="rgba(255,255,255,0.65)" stroke-width="1.4" stroke-linecap="round"/>
      `;
    }
    if (p.extra === 'round_glasses') {
      // Faker & Uzi signature round glasses!
      out += `
        <circle cx="40.5" cy="45.0" r="7.4" fill="rgba(224,242,254,0.24)" stroke="${INK}" stroke-width="2.5"/>
        <circle cx="59.5" cy="45.0" r="7.4" fill="rgba(224,242,254,0.24)" stroke="${INK}" stroke-width="2.5"/>
        <line x1="47.9" y1="44.5" x2="52.1" y2="44.5" stroke="${INK}" stroke-width="2.3"/>
        <path d="M36.5 41.2 L39.2 44.0 M55.5 41.2 L58.2 44.0" stroke="rgba(255,255,255,0.68)" stroke-width="1.5" stroke-linecap="round"/>
      `;
    }
    if (p.extra === 'wire_glasses') {
      // TheShy clean artistic thin-rimmed glasses!
      out += `
        <circle cx="40.5" cy="45.2" r="7.3" fill="rgba(240,249,255,0.20)" stroke="#334155" stroke-width="1.7"/>
        <circle cx="59.5" cy="45.2" r="7.3" fill="rgba(240,249,255,0.20)" stroke="#334155" stroke-width="1.7"/>
        <line x1="47.8" y1="44.8" x2="52.2" y2="44.8" stroke="#334155" stroke-width="1.6"/>
        <path d="M36.8 41.6 L39.2 43.8 M55.8 41.6 L58.2 43.8" stroke="rgba(255,255,255,0.72)" stroke-width="1.4" stroke-linecap="round"/>
      `;
    }
    if (p.extra === 'pro_headset_sweat') {
      // NiKo cute cartoon blue sweat drop on temple!
      out += `
        <path d="M68.5 31.5 C68.5 31.5 73.2 37.2 73.2 40.0 A4.7 4.7 0 0 1 63.8 40.0 C63.8 37.2 68.5 31.5 68.5 31.5 Z" fill="#38bdf8" stroke="${INK}" stroke-width="2.0"/>
        <ellipse cx="67.0" cy="39.5" rx="1.3" ry="2.2" fill="#e0f2fe" transform="rotate(-15 67 39.5)"/>
      `;
    }
    return out;
  }

  // Crisp 2D cartoon vector corner badges (embedded cleanly at bottom-right of avatar!)
  function buildCornerBadgeSvg(kind) {
    let icon = '';
    let bg = '#1e293b';
    switch (kind) {
      case 'crown':
        bg = '#581c87';
        icon = '<path d="M74 86 L76 77 L80 81 L83 75 L86 81 L90 77 L92 86 Z" fill="#facc15" stroke="#171929" stroke-width="1.5" stroke-linejoin="round"/>';
        break;
      case 'scythe':
        bg = '#18181b';
        icon = '<path d="M78 88 L85 75 M85 75 C89 75 91 79 87 82 C88 79 86 77 83 78" fill="#e2e8f0" stroke="#f8fafc" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>';
        break;
      case 'shield':
        bg = '#991b1b';
        icon = '<path d="M77 75 L83 73 L89 75 L89 81 C89 85 83 88 83 88 C83 88 77 85 77 81 Z" fill="#38bdf8" stroke="#171929" stroke-width="1.6" stroke-linejoin="round"/><path d="M83 74.5 V86.5" stroke="#ffffff" stroke-width="1.5"/>';
        break;
      case 'flame':
        bg = '#7c2d12';
        icon = '<path d="M83 73 C86 77 89 79 88 84 C87 87 85 88 83 88 C80 88 78 86 78 83 C78 79 81 77 83 73 Z" fill="#fb923c" stroke="#171929" stroke-width="1.4"/><path d="M83 79 C85 82 85.5 85 83 86.5 C80.5 85 81 82 83 79 Z" fill="#fef08a"/>';
        break;
      case 'crosshair':
        bg = '#0c4a6e';
        icon = '<circle cx="83" cy="81" r="5.5" fill="none" stroke="#facc15" stroke-width="1.8"/><path d="M83 73.5 V78 M83 84 V88.5 M75.5 81 H80 M86 81 H90.5" stroke="#facc15" stroke-width="1.6" stroke-linecap="round"/><circle cx="83" cy="81" r="1.4" fill="#ef4444"/>';
        break;
      case 'sweat':
        bg = '#0c4a6e';
        icon = '<path d="M83 74 C83 74 88 80 88 83 A5 5 0 0 1 78 83 C78 80 83 74 83 74 Z" fill="#38bdf8" stroke="#171929" stroke-width="1.5"/><circle cx="81.5" cy="82.5" r="1.3" fill="#e0f2fe"/>';
        break;
      case 'bolt':
        bg = '#1e1b4b';
        icon = '<path d="M84.5 73 L77.5 82 H82.8 L81.2 89 L88.5 79.5 H83.2 Z" fill="#facc15" stroke="#171929" stroke-width="1.4" stroke-linejoin="round"/>';
        break;
      case 'trophy':
        bg = '#881337';
        icon = '<path d="M78 75 H88 V80 C88 83 86 84.5 83 84.5 C80 84.5 78 83 78 80 Z" fill="#facc15" stroke="#171929" stroke-width="1.4"/><path d="M83 84.5 V87.5 M79.5 87.5 H86.5" stroke="#facc15" stroke-width="1.8" stroke-linecap="round"/>';
        break;
      case 'puppy':
        // Cute cartoon mini dog badge for Uzi!
        bg = '#7f1d1d';
        icon = '<ellipse cx="77.5" cy="80" rx="2.4" ry="4.2" fill="#b45309" stroke="#171929" stroke-width="1.2"/><ellipse cx="88.5" cy="80" rx="2.4" ry="4.2" fill="#b45309" stroke="#171929" stroke-width="1.2"/><circle cx="83" cy="81.2" r="5.4" fill="#fde68a" stroke="#171929" stroke-width="1.4"/><circle cx="81" cy="80.2" r="1.0" fill="#171929"/><circle cx="85" cy="80.2" r="1.0" fill="#171929"/><ellipse cx="83" cy="82.5" rx="1.4" ry="1.0" fill="#171929"/>';
        break;
      case 'sword':
        bg = '#0f172a';
        icon = '<path d="M77 87 L88 74 M78 81 L83 86" stroke="#7dd3fc" stroke-width="2.2" stroke-linecap="round"/><path d="M85 75 L89 74 L88 78" fill="#e0f2fe"/>';
        break;
      case 'target':
        bg = '#1e3a8a';
        icon = '<circle cx="83" cy="81" r="6" fill="#ef4444" stroke="#171929" stroke-width="1.3"/><circle cx="83" cy="81" r="3.6" fill="#ffffff"/><circle cx="83" cy="81" r="1.6" fill="#ef4444"/>';
        break;
      case 'basketball':
        bg = '#7c2d12';
        icon = '<circle cx="83" cy="81" r="6.2" fill="#f97316" stroke="#171929" stroke-width="1.4"/><path d="M77 81 H89 M83 75 V87" stroke="#171929" stroke-width="1.1"/>';
        break;
      case 'bee':
        bg = '#1e3a8a';
        icon = '<ellipse cx="83" cy="81.5" rx="5.5" ry="4.2" fill="#facc15" stroke="#171929" stroke-width="1.3"/><path d="M81 77.6 V85.4 M85 77.6 V85.4" stroke="#171929" stroke-width="1.6"/><ellipse cx="81" cy="76.5" rx="2.5" ry="1.8" fill="#e0f2fe" stroke="#171929" stroke-width="0.9"/>';
        break;
      case 'sparkle':
        bg = '#14532d';
        icon = '<path d="M83 73 L85 79 L91 81 L85 83 L83 89 L81 83 L75 81 L81 79 Z" fill="#fde047" stroke="#171929" stroke-width="1.2" stroke-linejoin="round"/>';
        break;
      case 'beard_star':
        bg = '#991b1b';
        icon = '<path d="M83 74 L85 79 L90 79.5 L86 83 L87.5 88 L83 85 L78.5 88 L80 83 L76 79.5 L81 79 Z" fill="#fef08a" stroke="#171929" stroke-width="1.2" stroke-linejoin="round"/>';
        break;
      default:
        bg = '#0369a1';
        icon = '<path d="M83 74 L85 79 L90 79.5 L86 83 L87.5 88 L83 85 L78.5 88 L80 83 L76 79.5 L81 79 Z" fill="#facc15" stroke="#171929" stroke-width="1.2" stroke-linejoin="round"/>';
    }
    return `
      <g transform="translate(-3,-1)">
        <circle cx="83" cy="81" r="11.4" fill="${bg}" stroke="#ffffff" stroke-width="2.2"/>
        <circle cx="83" cy="81" r="11.4" fill="none" stroke="${INK}" stroke-width="1.3"/>
        ${icon}
      </g>
    `;
  }

  function buildVectorSvg(ch, showBadge) {
    const cacheKey = `${ch.id}_${showBadge ? '1' : '0'}`;
    if (svgCache.has(cacheKey)) return svgCache.get(cacheKey);

    const p = PROFILES[ch.id] || PROFILES.lebron;
    const halo = GROUP_HALO[ch.group] || GROUP_HALO.basketball;
    const uid = `av2d_${ch.id}_${showBadge ? 'b' : 'n'}`;

    const svg = `<svg viewBox="0 0 100 100" class="legend-avatar-svg" aria-hidden="true">
      <defs>
        <radialGradient id="${uid}_bg" cx="38%" cy="28%" r="74%">
          <stop offset="0%" stop-color="${halo.top}"/>
          <stop offset="56%" stop-color="${halo.mid}"/>
          <stop offset="100%" stop-color="${halo.bot}"/>
        </radialGradient>
        <clipPath id="${uid}_clip"><circle cx="50" cy="50" r="46"/></clipPath>
      </defs>
      <g clip-path="url(#${uid}_clip)">
        <circle cx="50" cy="50" r="48" fill="url(#${uid}_bg)"/>
        <!-- Top studio rim highlight -->
        <ellipse cx="50" cy="24" rx="34" ry="18" fill="rgba(255,255,255,0.16)"/>
        ${halo.deco}
        <!-- Jersey & Shoulders -->
        ${buildJersey(p)}
        <!-- Neck, Ears & 2-Layer Cel-Shaded Head -->
        ${buildFaceAndNeck(p)}
        <!-- Beard (behind mouth for Harden/LeBron/Messi so smiles sit crisp!) -->
        ${buildBeard(p)}
        <!-- Expressive Cartoon Eyes, Brows & Signature Mouth -->
        ${buildEyesAndBrows(p)}
        ${buildMouth(p)}
        <!-- Signature Cartoon Hair Silhouette -->
        ${buildHair(p)}
        <!-- Headband / Glasses / Pro Headset / Captain Armband / Sweat Drop -->
        ${buildExtras(p)}
      </g>
      <!-- Outer Cartoon Ink Ring + Group Halo Rim -->
      <circle cx="50" cy="50" r="46.2" fill="none" stroke="${INK}" stroke-width="4.4"/>
      <circle cx="50" cy="50" r="44.2" fill="none" stroke="${halo.ring}" stroke-width="2.6"/>
      <circle cx="50" cy="50" r="42.4" fill="none" stroke="rgba(255,255,255,0.45)" stroke-width="1.1"/>
      ${showBadge ? buildCornerBadgeSvg(p.badge) : ''}
    </svg>`;

    svgCache.set(cacheKey, svg);
    return svg;
  }

  function renderAvatarHtml(avatarId, opts = {}) {
    const roster = global.HoldemRoster;
    const ch = roster ? roster.getCharacterById(avatarId) : null;
    if (!ch) return '';
    const extraCls = opts.className ? ` ${opts.className}` : '';
    const showBadge = opts.showBadge !== false;
    const svgHtml = buildVectorSvg(ch, showBadge);
    const pngHtml = availablePngIds.has(ch.id)
      ? `<img class="legend-avatar-png" src="/public/avatars/${ch.id}.png" alt="${ch.displayName}" loading="lazy" onerror="this.remove()" />`
      : '';
    return `<span class="legend-avatar-frame legend-grp-${ch.group}${extraCls}" data-avatar-id="${ch.id}" style="--av-accent:${ch.primaryColor};">${svgHtml}${pngHtml}</span>`;
  }

  global.HoldemAvatars = {
    initPngHotSwap,
    renderAvatarHtml,
    hasPng: (id) => availablePngIds.has(id)
  };
})(window);

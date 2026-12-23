(function (global) {
  'use strict';

  /**
   * 18-Legend Circular Avatar Renderer (Zero External URLs + Automatic Local PNG Hot-Swap)
   * Checks /api/avatar-pngs once on load; if public/avatars/<id>.png exists, hot-swaps smoothly,
   * otherwise renders crisp high-contrast inline SVG portraits with jersey colors, numbers,
   * face shapes, hairstyles, beards, glasses, armbands, headbands, and esports headsets.
   */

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

  function buildHairSvg(hair) {
    switch (hair) {
      case 'bald':
        return '<ellipse cx="27" cy="21" rx="4.5" ry="2.2" fill="rgba(255,255,255,0.22)" transform="rotate(-18 27 21)"/>';
      case 'buzz':
        return '<path d="M21 26 C21 15 43 15 43 26 C40 21 24 21 21 26 Z" fill="#18181b"/>';
      case 'buzz_brown':
        return '<path d="M20 26.5 C20 15.5 44 15.5 44 26.5 C40.5 21.5 23.5 21.5 20 26.5 Z" fill="#5c3a21"/>';
      case 'short_brown_square':
        return '<path d="M19.5 27 C19.5 14.5 44.5 14.5 44.5 27 C41.5 21 37 19.5 32 20 C27 19.5 22.5 21 19.5 27 Z" fill="#4f331d"/><path d="M23 18.5 Q32 16 41 18.5" fill="none" stroke="#6d472a" stroke-width="1.4" stroke-linecap="round"/>';
      case 'short_curl':
        return '<path d="M20 27 C19 15 45 15 44 27 C41 21 23 21 20 27 Z" fill="#271c15"/><circle cx="24" cy="18" r="3" fill="#271c15"/><circle cx="32" cy="16.5" r="3.2" fill="#271c15"/><circle cx="40" cy="18" r="3" fill="#271c15"/>';
      case 'mohawk':
        return '<path d="M26 21 C26 11 38 11 38 21 L36 23 L28 23 Z" fill="#111111"/><path d="M21 27 C21 21 26 19 26 23 L22 28 Z" fill="#18181b"/><path d="M43 27 C43 21 38 19 38 23 L42 28 Z" fill="#18181b"/>';
      case 'side_brown':
        return '<path d="M20 28 C19 15 45 14 44 28 C41 22 36 20 29 22 C24 23 21 25 20 28 Z" fill="#4a3121"/>';
      case 'spiky_dark':
        return '<path d="M20 27 L21 19 L25 14 L29 18 L33 12 L37 17 L41 14 L44 21 L44 27 C40 22 24 22 20 27 Z" fill="#1c1917"/>';
      case 'blonde_fauxhawk':
        return '<path d="M21 27 C21 19 25 16 27 16 L37 16 C39 16 43 19 43 27 C40 22 24 22 21 27 Z" fill="#271c15"/><path d="M25 20 L28 12 L32 16 L36 11 L39 19 C35 17 29 17 25 20 Z" fill="#facc15"/>';
      case 'r9_triangle':
        return '<path d="M25 22 L39 22 C37 16 27 16 25 22 Z" fill="#141414"/><ellipse cx="32" cy="15.5" rx="5.5" ry="2.2" fill="rgba(255,255,255,0.16)"/>';
      case 'short_brown':
        return '<path d="M20 28 C19 15 45 15 44 28 C41 21 23 21 20 28 Z" fill="#6b4423"/>';
      case 'long_parted':
        return '<path d="M18 33 C17 15 47 15 46 33 C44 25 40 21 33 22 C26 21 21 25 18 33 Z" fill="#18181b"/><path d="M31 17 L32 23" stroke="#52525b" stroke-width="1.2"/>';
      case 'neat_bangs':
        return '<path d="M19 29 C19 14 45 14 45 29 C42 23 37 22 32 23 C27 22 22 23 19 29 Z" fill="#111827"/>';
      case 'short_black':
        return '<path d="M20 27 C20 15 44 15 44 27 C40 21 24 21 20 27 Z" fill="#111827"/>';
      default:
        return '<path d="M20 27 C20 15 44 15 44 27 C40 21 24 21 20 27 Z" fill="#18181b"/>';
    }
  }

  function buildBeardSvg(beard) {
    switch (beard) {
      case 'iconic_big':
        return '<path d="M21 33 C20 44 25 49 32 49 C39 49 44 44 43 33 C40 37 36 38 32 38 C28 38 24 37 21 33 Z" fill="#111111"/><path d="M27 37 Q32 39 37 37" fill="none" stroke="#3f3f46" stroke-width="1.2"/>';
      case 'full_neat':
        return '<path d="M22 34 C22 41 26 44 32 44 C38 44 42 41 42 34 C39 37 36 39 32 39 C28 39 25 37 22 34 Z" fill="#1c1917"/>';
      case 'short_full':
        return '<path d="M23 35 C23 41 27 43 32 43 C37 43 41 41 41 35 C38 38 35 39 32 39 C29 39 26 38 23 35 Z" fill="#4a3121" opacity="0.88"/>';
      case 'goatee':
        return '<path d="M28 38 Q32 43 36 38 L35 42 Q32 44 29 42 Z" fill="#271c15"/>';
      case 'chin_trim':
        return '<path d="M29 40 Q32 43.5 35 40" fill="none" stroke="#1c1917" stroke-width="2.4" stroke-linecap="round"/>';
      case 'stubble':
        return '<path d="M23.5 36 C24.5 41.2 28 43.2 32 43.2 C36 43.2 39.5 41.2 40.5 36" fill="none" stroke="rgba(45,35,28,0.44)" stroke-width="2.6" stroke-linecap="round"/>';
      default:
        return '';
    }
  }

  function buildFaceShapeSvg(faceShape, skin) {
    if (faceShape === 'square') {
      // Maguire: sturdy squared jawline
      return `<rect x="20.2" y="17.2" width="23.6" height="25.8" rx="7.6" fill="${skin}"/>`;
    }
    if (faceShape === 'round') {
      // Rooney: stocky fuller round face
      return `<ellipse cx="32" cy="30.2" rx="12.6" ry="12.8" fill="${skin}"/>`;
    }
    return `<ellipse cx="32" cy="30" rx="11.5" ry="13.2" fill="${skin}"/>`;
  }

  function buildExpressionSvg(expression) {
    if (expression === 'tense_sweat') {
      // NiKo finals pressure: slightly furrowed brows, tense mouth, tiny sweat drop on temple
      return `
        <circle cx="27.4" cy="30.4" r="1.45" fill="#0f172a"/>
        <circle cx="36.6" cy="30.4" r="1.45" fill="#0f172a"/>
        <path d="M24.6 28.0 L29.8 26.8" fill="none" stroke="#18181b" stroke-width="1.35" stroke-linecap="round"/>
        <path d="M39.4 28.0 L34.2 26.8" fill="none" stroke="#18181b" stroke-width="1.35" stroke-linecap="round"/>
        <path d="M28.6 36.8 Q32 35.6 35.4 36.8" fill="none" stroke="#6b3a22" stroke-width="1.45" stroke-linecap="round"/>
        <path d="M40.6 23.8 C40.6 23.8 42.6 26.2 42.6 27.4 A2 2 0 0 1 38.6 27.4 C38.6 26.2 40.6 23.8 40.6 23.8 Z" fill="#38bdf8" stroke="#e0f2fe" stroke-width="0.6"/>
      `;
    }
    if (expression === 'stoic') {
      // Maguire: firm stoic defensive expression
      return `
        <circle cx="27.2" cy="30.2" r="1.5" fill="#0f172a"/>
        <circle cx="36.8" cy="30.2" r="1.5" fill="#0f172a"/>
        <path d="M24.2 27.2 L30.0 27.4" fill="none" stroke="#18181b" stroke-width="1.5" stroke-linecap="round"/>
        <path d="M34.0 27.4 L39.8 27.2" fill="none" stroke="#18181b" stroke-width="1.5" stroke-linecap="round"/>
        <path d="M28.2 36.8 L35.8 36.8" fill="none" stroke="#6b3a22" stroke-width="1.55" stroke-linecap="round"/>
      `;
    }
    if (expression === 'intense') {
      // Rooney: fierce focused brows & intense grit
      return `
        <circle cx="27.2" cy="30.4" r="1.5" fill="#0f172a"/>
        <circle cx="36.8" cy="30.4" r="1.5" fill="#0f172a"/>
        <path d="M24.2 26.6 L30.0 28.2" fill="none" stroke="#18181b" stroke-width="1.55" stroke-linecap="round"/>
        <path d="M39.8 26.6 L34.0 28.2" fill="none" stroke="#18181b" stroke-width="1.55" stroke-linecap="round"/>
        <path d="M28.2 37.2 Q32 36.0 35.8 37.2" fill="none" stroke="#6b3a22" stroke-width="1.6" stroke-linecap="round"/>
      `;
    }
    return `
      <circle cx="27.4" cy="30.4" r="1.45" fill="#0f172a"/>
      <circle cx="36.6" cy="30.4" r="1.45" fill="#0f172a"/>
      <path d="M24.8 27.6 Q27.4 26.6 29.8 27.6" fill="none" stroke="#18181b" stroke-width="1.3" stroke-linecap="round"/>
      <path d="M34.2 27.6 Q36.6 26.6 39.2 27.6" fill="none" stroke="#18181b" stroke-width="1.3" stroke-linecap="round"/>
      <path d="M28.6 36.2 Q32 38.4 35.4 36.2" fill="none" stroke="#6b3a22" stroke-width="1.5" stroke-linecap="round"/>
    `;
  }

  function buildAccessorySvg(acc, ch) {
    let out = '';
    if (acc === 'headband') {
      out += `<rect x="20" y="21.5" width="24" height="3.6" rx="1.5" fill="${ch.primaryColor}" stroke="${ch.secondaryColor}" stroke-width="0.9"/>`;
    }
    if (acc === 'earring') {
      out += '<circle cx="20.2" cy="34.5" r="1.8" fill="none" stroke="#fde047" stroke-width="1.3"/>';
    }
    if (acc === 'captain_armband') {
      out += '<rect x="13.2" y="51.5" width="7.8" height="3.6" rx="1.2" fill="#facc15" stroke="#854d0e" stroke-width="0.7" transform="rotate(-12 17 53)"/>';
    }
    if (acc === 'headset' || acc === 'glasses_headset') {
      out += `<path d="M18 30 C18 14 46 14 46 30" fill="none" stroke="#0f172a" stroke-width="3.2" stroke-linecap="round"/>`;
      out += `<rect x="15.5" y="26" width="5" height="10" rx="2.5" fill="#1e293b" stroke="${ch.secondaryColor}" stroke-width="1.1"/>`;
      out += `<rect x="43.5" y="26" width="5" height="10" rx="2.5" fill="#1e293b" stroke="${ch.secondaryColor}" stroke-width="1.1"/>`;
      out += '<path d="M18 35 Q23 40 28 39" fill="none" stroke="#334155" stroke-width="1.5" stroke-linecap="round"/>';
    }
    if (acc === 'glasses_headset') {
      out += '<rect x="23" y="28" width="7.4" height="5.4" rx="2" fill="rgba(255,255,255,0.22)" stroke="#0f172a" stroke-width="1.4"/>';
      out += '<rect x="33.6" y="28" width="7.4" height="5.4" rx="2" fill="rgba(255,255,255,0.22)" stroke="#0f172a" stroke-width="1.4"/>';
      out += '<line x1="30.4" y1="30.5" x2="33.6" y2="30.5" stroke="#0f172a" stroke-width="1.3"/>';
    }
    return out;
  }

  function buildVectorSvg(ch) {
    if (svgCache.has(ch.id)) return svgCache.get(ch.id);
    const v = ch.visual || {};
    const skin = v.skin || '#e8be9e';
    const uid = `av_${ch.id}`;

    // Jersey stripes (Argentina Messi) or clean collared/sleeveless jersey
    const stripes = v.accessory === 'stripes'
      ? '<rect x="23" y="45" width="4" height="18" fill="#ffffff" opacity="0.92"/><rect x="37" y="45" width="4" height="18" fill="#ffffff" opacity="0.92"/>'
      : '';
    const numColor = (ch.primaryColor === '#f8fafc' || ch.primaryColor === '#e2e8f0' || ch.primaryColor === '#facc15' || ch.primaryColor === '#fdb927' || ch.primaryColor === '#eab308')
      ? '#0f172a'
      : '#ffffff';

    const svg = `<svg viewBox="0 0 64 64" class="legend-avatar-svg" aria-hidden="true">
      <defs>
        <radialGradient id="${uid}_bg" cx="35%" cy="25%" r="78%">
          <stop offset="0%" stop-color="${ch.bgTop}"/>
          <stop offset="100%" stop-color="${ch.bgBot}"/>
        </radialGradient>
        <clipPath id="${uid}_clip"><circle cx="32" cy="32" r="30"/></clipPath>
      </defs>
      <g clip-path="url(#${uid}_clip)">
        <circle cx="32" cy="32" r="31" fill="url(#${uid}_bg)"/>
        <!-- Subtle stadium spotlight -->
        <circle cx="32" cy="24" r="22" fill="rgba(255,255,255,0.08)"/>
        <!-- Shoulders / Jersey -->
        <path d="M10 64 C11 49 20 44 32 44 C44 44 53 49 54 64 Z" fill="${ch.primaryColor}"/>
        ${stripes}
        <path d="M24 44 Q32 51 40 44" fill="none" stroke="${ch.secondaryColor}" stroke-width="2.6"/>
        <!-- Jersey Number -->
        <text x="32" y="60.5" text-anchor="middle" font-family="system-ui,sans-serif" font-size="11.5" font-weight="900" fill="${numColor}" opacity="0.95">${ch.jerseyNumber || ''}</text>
        <!-- Neck -->
        <rect x="28" y="39" width="8" height="7" rx="3" fill="${skin}"/>
        <!-- Ears -->
        <circle cx="20.4" cy="31" r="2.7" fill="${skin}"/>
        <circle cx="43.6" cy="31" r="2.7" fill="${skin}"/>
        <!-- Head -->
        ${buildFaceShapeSvg(v.faceShape, skin)}
        <!-- Eyes, Brows & Expression -->
        ${buildExpressionSvg(v.expression)}
        ${buildBeardSvg(v.beard)}
        ${buildHairSvg(v.hair)}
        ${buildAccessorySvg(v.accessory, ch)}
      </g>
      <circle cx="32" cy="32" r="30.2" fill="none" stroke="${ch.primaryColor}" stroke-width="2.4" opacity="0.92"/>
      <circle cx="32" cy="32" r="28.4" fill="none" stroke="rgba(255,255,255,0.38)" stroke-width="0.9"/>
    </svg>`;

    svgCache.set(ch.id, svg);
    return svg;
  }

  function renderAvatarHtml(avatarId, opts = {}) {
    const roster = global.HoldemRoster;
    const ch = roster ? roster.getCharacterById(avatarId) : null;
    if (!ch) return '';
    const extraCls = opts.className ? ` ${opts.className}` : '';
    const showBadge = opts.showBadge !== false && ch.visual && ch.visual.badge;
    const svgHtml = buildVectorSvg(ch);
    const pngHtml = availablePngIds.has(ch.id)
      ? `<img class="legend-avatar-png" src="/public/avatars/${ch.id}.png" alt="${ch.displayName}" loading="lazy" onerror="this.remove()" />`
      : '';
    const badgeHtml = showBadge
      ? `<span class="legend-avatar-corner" aria-hidden="true">${ch.visual.badge}</span>`
      : '';
    return `<span class="legend-avatar-frame${extraCls}" data-avatar-id="${ch.id}" style="--av-accent:${ch.primaryColor};">${svgHtml}${pngHtml}${badgeHtml}</span>`;
  }

  global.HoldemAvatars = {
    initPngHotSwap,
    renderAvatarHtml,
    hasPng: (id) => availablePngIds.has(id)
  };
})(window);

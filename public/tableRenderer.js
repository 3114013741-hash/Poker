(function (global) {
  'use strict';

  /**
   * High-DPI 2.5D Bright Luxury Poker Table Canvas Renderer
   * Features:
   *  - Bright sunlit ivory/gold wainscoting room + steel-blue diamond-damask carpet
   *  - 2.5D oval lake-blue felt + silver padded leather rail + 6 recessed metallic cupholders
   *  - Exclusive finely-crafted 3D "Eggplant Dealer (茄子荷官)" at top-center with blinking eyes,
   *    active-seat gaze tracking, white dress shirt, black fitted vest, bow tie, and animated dealing hands
   *  - Upgraded glossy 3D extruded casino chip stacks (drawTall3DChip) for EVERY seated player + center pot
   *  - Smooth 60fps physics-eased animations:
   *      1) Arcing card deal flights from Eggplant Dealer hands to seats & community slots
   *      2) Spin-and-shrink fold card flights with translucent motion trail to center muck
   *      3) Betting chip split-and-glide flights from player's personal 3D stack to center pot
   *      4) Winner pot-sweep chip flights from center pot into winner's personal 3D stack
   */

  // 9 balanced symmetric visual slots inside the 1280x680 logical landscape table (safe-area clamped for enlarged avatars!)
  // Slot 0 = Hero bottom-center; Slots 1..8 arc symmetrically around left, top-left, top-right, right (avoiding Eggplant Dealer at x=0.50, y=0.17)
  const VISUAL_SLOTS = [
    { id: 0, seatX: 0.500, seatY: 0.840, chipX: 0.640, chipY: 0.692, cardX: 0.500, cardY: 0.680, align: 'bottom' }, // Hero
    { id: 1, seatX: 0.145, seatY: 0.678, chipX: 0.272, chipY: 0.628, cardX: 0.228, cardY: 0.602, align: 'left' },   // Bottom-Left
    { id: 2, seatX: 0.098, seatY: 0.495, chipX: 0.222, chipY: 0.505, cardX: 0.186, cardY: 0.495, align: 'left' },   // Mid-Left
    { id: 3, seatX: 0.144, seatY: 0.305, chipX: 0.262, chipY: 0.368, cardX: 0.226, cardY: 0.358, align: 'left' },   // Upper-Left
    { id: 4, seatX: 0.298, seatY: 0.172, chipX: 0.362, chipY: 0.292, cardX: 0.326, cardY: 0.285, align: 'top' },    // Top-Left
    { id: 5, seatX: 0.702, seatY: 0.172, chipX: 0.638, chipY: 0.292, cardX: 0.674, cardY: 0.285, align: 'top' },    // Top-Right
    { id: 6, seatX: 0.856, seatY: 0.305, chipX: 0.738, chipY: 0.368, cardX: 0.774, cardY: 0.358, align: 'right' },  // Upper-Right
    { id: 7, seatX: 0.902, seatY: 0.495, chipX: 0.778, chipY: 0.505, cardX: 0.814, cardY: 0.495, align: 'right' },  // Mid-Right
    { id: 8, seatX: 0.855, seatY: 0.678, chipX: 0.728, chipY: 0.628, cardX: 0.772, cardY: 0.602, align: 'right' }   // Bottom-Right
  ];

  const SEAT_COUNT_LAYOUTS = {
    2: [0, 5],
    3: [0, 4, 5],
    4: [0, 1, 4, 8],
    5: [0, 1, 4, 5, 8],
    6: [0, 1, 3, 4, 5, 8],
    7: [0, 1, 2, 4, 5, 7, 8],
    8: [0, 1, 2, 3, 4, 5, 7, 8],
    9: [0, 1, 2, 3, 4, 5, 6, 7, 8]
  };

  // Glossy casino chip palettes (preserved & upgraded from V35.3 drawTall3DChip)
  const CHIP_DENOMS = [
    { val: 50000, label: '50K', top: '#d99b26', topLit: '#fcd34d', side: '#b47812', sideDark: '#784c08', sideLit: '#f5b83d', stripe: '#fffbeb' }, // Gold
    { val: 10000, label: '10K', top: '#262b36', topLit: '#4b5563', side: '#151921', sideDark: '#090b0f', sideLit: '#3c4454', stripe: '#f8fafc' }, // Black
    { val: 5000,  label: '5K',  top: '#7c3aed', topLit: '#a78bfa', side: '#5b21b6', sideDark: '#3b0764', sideLit: '#8b5cf6', stripe: '#f5f3ff' }, // Purple
    { val: 1000,  label: '1K',  top: '#dc2626', topLit: '#f87171', side: '#991b1b', sideDark: '#6b0f12', sideLit: '#ef4444', stripe: '#ffffff' }, // Red
    { val: 500,   label: '500', top: '#2563eb', topLit: '#60a5fa', side: '#1d4ed8', sideDark: '#1e3a8a', sideLit: '#3b82f6', stripe: '#eff6ff' }, // Blue
    { val: 100,   label: '100', top: '#16a34a', topLit: '#4ade80', side: '#15803d', sideDark: '#14532d', sideLit: '#22c55e', stripe: '#f0fdf4' }  // Green
  ];

  // Realistic casino chip breakdown so round stacks (like 100,000) form rich multi-color 3D towers!
  function decomposeChipColumns(amount, maxCols = 4, maxPerCol = 8) {
    let rem = Math.max(0, Math.floor(amount || 0));
    if (rem <= 0) return [];

    // Spread clean round big stacks into realistic casino play denominations (Gold + Black + Red + Green)
    if (rem >= 40000 && maxCols >= 3) {
      const goldCnt = Math.min(maxPerCol, Math.max(2, Math.floor(rem / 35000)));
      const blackCnt = Math.min(maxPerCol, Math.max(3, Math.floor((rem % 35000) / 5000) + 3));
      const redCnt = Math.min(maxPerCol, 4 + (Math.floor(rem / 1000) % 3));
      const cols = [
        { pal: CHIP_DENOMS[3], count: redCnt },   // Red 1K
        { pal: CHIP_DENOMS[1], count: blackCnt }, // Black 10K
        { pal: CHIP_DENOMS[0], count: goldCnt }   // Gold 50K
      ];
      if (maxCols >= 4) cols.push({ pal: CHIP_DENOMS[5], count: Math.min(maxPerCol, 3 + (Math.floor(rem / 200) % 3)) });
      return cols;
    }

    const cols = [];
    for (const d of CHIP_DENOMS) {
      if (cols.length >= maxCols) break;
      const cnt = Math.floor(rem / d.val);
      if (cnt > 0) {
        const visualCnt = Math.min(maxPerCol, Math.max(1, cnt));
        cols.push({ pal: d, count: visualCnt });
        rem -= cnt * d.val;
      }
    }
    if (cols.length === 0 && amount > 0) {
      cols.push({ pal: CHIP_DENOMS[5], count: 1 });
    }
    return cols;
  }

  function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }
  function easeInOutQuad(t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; }

  // Upgraded V35.3 True 3D Extruded Glossy Casino Chip Renderer (with optional tiltRad for Pro Zipper Riffle!)
  function drawTall3DChip(ctx, cx, baseY, zPx, rx, pal, drawShadow, tiltRad = 0) {
    if (!ctx || !pal || !Number.isFinite(cx) || !Number.isFinite(baseY) || !Number.isFinite(rx) || rx <= 0.5) return;
    const safeZ = Number.isFinite(zPx) ? zPx : 0;
    const ry = rx * 0.52;
    const thick = Math.max(3.4, rx * 0.34);
    const botY = baseY - safeZ;
    const topY = botY - thick;

    if (drawShadow) {
      const liftFade = Math.max(0.14, 0.40 - safeZ * 0.008);
      const liftSpread = 1.14 + Math.min(0.32, safeZ * 0.006);
      ctx.save();
      ctx.fillStyle = `rgba(10, 22, 38, ${liftFade.toFixed(2)})`;
      ctx.beginPath();
      ctx.ellipse(cx + 2.2 + safeZ * 0.06, baseY + 2.6, rx * liftSpread, ry * liftSpread, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    ctx.save();
    if (tiltRad && Math.abs(tiltRad) > 0.002) {
      ctx.translate(cx, botY);
      ctx.rotate(tiltRad);
      ctx.translate(-cx, -botY);
    }
    // 3D Cylindrical Side Wall with glossy horizontal specular gradient
    const sideGrad = ctx.createLinearGradient(cx - rx, 0, cx + rx, 0);
    sideGrad.addColorStop(0, pal.sideDark);
    sideGrad.addColorStop(0.28, pal.side);
    sideGrad.addColorStop(0.54, pal.sideLit);
    sideGrad.addColorStop(0.82, pal.side);
    sideGrad.addColorStop(1, pal.sideDark);
    ctx.fillStyle = sideGrad;
    ctx.beginPath();
    ctx.ellipse(cx, botY, rx, ry, 0, 0, Math.PI);
    ctx.lineTo(cx - rx, topY);
    ctx.ellipse(cx, topY, rx, ry, 0, Math.PI, 0, true);
    ctx.closePath();
    ctx.fill();

    // Vertical casino edge stripes wrapped along the front wall
    ctx.fillStyle = pal.stripe;
    const stripeAngles = [0.22, 0.50, 0.78];
    for (const frac of stripeAngles) {
      const a0 = (frac - 0.055) * Math.PI;
      const a1 = (frac + 0.055) * Math.PI;
      ctx.beginPath();
      ctx.ellipse(cx, botY, rx, ry, 0, a0, a1);
      ctx.lineTo(cx + Math.cos(a1) * rx, topY + Math.sin(a1) * ry);
      ctx.ellipse(cx, topY, rx, ry, 0, a1, a0, true);
      ctx.closePath();
      ctx.fill();
    }

    // Crisp rim seam separating stacked chips
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.42)';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.ellipse(cx, botY, rx, ry, 0, 0, Math.PI);
    ctx.stroke();

    // Top glossy 3D face
    const topGrad = ctx.createRadialGradient(cx - rx * 0.25, topY - ry * 0.25, rx * 0.08, cx, topY, rx);
    topGrad.addColorStop(0, pal.topLit);
    topGrad.addColorStop(1, pal.top);
    ctx.fillStyle = topGrad;
    ctx.beginPath();
    ctx.ellipse(cx, topY, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();

    // White dashed casino ring inlay on top face
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.78)';
    ctx.lineWidth = Math.max(1.0, rx * 0.11);
    ctx.setLineDash([rx * 0.34, rx * 0.28]);
    ctx.beginPath();
    ctx.ellipse(cx, topY, rx * 0.72, ry * 0.72, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // Center inlay disc
    ctx.fillStyle = 'rgba(255, 255, 255, 0.24)';
    ctx.beginPath();
    ctx.ellipse(cx, topY, rx * 0.44, ry * 0.44, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  function drawChipCluster(ctx, cx, cy, amount, chipRx, maxCols = 4, maxPerCol = 8) {
    const cols = decomposeChipColumns(amount, maxCols, maxPerCol);
    if (!cols.length) return;
    const step = Math.max(2.9, chipRx * 0.30);
    const spacingX = chipRx * 2.18;
    const totalW = (cols.length - 1) * spacingX;
    const startX = cx - totalW / 2;

    cols.forEach((col, i) => {
      const colX = startX + i * spacingX;
      const colY = cy + (i % 2 === 1 ? chipRx * 0.32 : 0);
      for (let c = 0; c < col.count; c++) {
        drawTall3DChip(ctx, colX, colY, c * step, chipRx, col.pal, c === 0);
      }
    });
  }

  function drawMiniCardBack(ctx, x, y, w, h, rot = 0, alpha = 1) {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(x, y);
    ctx.rotate(rot);
    // Soft shadow
    ctx.fillStyle = 'rgba(15, 23, 42, 0.26)';
    roundRectPath(ctx, -w / 2 + 2, -h / 2 + 3, w, h, 4);
    ctx.fill();

    // White border
    ctx.fillStyle = '#ffffff';
    roundRectPath(ctx, -w / 2, -h / 2, w, h, 4);
    ctx.fill();

    // Classic blue diamond back
    const g = ctx.createLinearGradient(-w / 2, -h / 2, w / 2, h / 2);
    g.addColorStop(0, '#3b6ea5');
    g.addColorStop(1, '#234a74');
    ctx.fillStyle = g;
    roundRectPath(ctx, -w / 2 + 2.5, -h / 2 + 2.5, w - 5, h - 5, 2.5);
    ctx.fill();

    ctx.strokeStyle = 'rgba(219, 234, 254, 0.55)';
    ctx.lineWidth = 1;
    roundRectPath(ctx, -w / 2 + 4.5, -h / 2 + 4.5, w - 9, h - 9, 1.5);
    ctx.stroke();

    ctx.restore();
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }

  // Refined 3D Cute Eggplant Dealer ("茄子荷官") matching the bright 16:9 visual reference
  function drawEggplantDealer(ctx, w, h, nowMs, dealerState) {
    const cx = w * 0.50;
    const baseY = h * 0.215;
    const scale = Math.min(w / 1280, h / 680) * 0.94;
    const breath = Math.sin(nowMs * 0.0024) * 1.6;
    const dealPulse = dealerState.dealUntil > nowMs
      ? Math.sin(((dealerState.dealUntil - nowMs) / 420) * Math.PI)
      : 0;
    const winPulse = dealerState.winUntil > nowMs
      ? Math.sin(((dealerState.winUntil - nowMs) / 900) * Math.PI * 2) * 0.5 + 0.5
      : 0;

    ctx.save();
    ctx.translate(cx, baseY + breath);
    ctx.scale(scale, scale);

    // 1. Leather Dealer Chair Backrest behind Eggplant Dealer
    ctx.save();
    const chairG = ctx.createLinearGradient(-56, -135, 56, -20);
    chairG.addColorStop(0, '#475569');
    chairG.addColorStop(0.5, '#334155');
    chairG.addColorStop(1, '#1e293b');
    ctx.fillStyle = chairG;
    roundRectPath(ctx, -64, -126, 128, 106, 22);
    ctx.fill();
    ctx.strokeStyle = 'rgba(203, 213, 225, 0.35)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();

    // 2. White Dress Shirt Sleeves (left & right arms resting over the table rail)
    let tapDown = 0;
    if (dealerState.tapStartMs && nowMs >= dealerState.tapStartMs && nowMs <= dealerState.tapStartMs + (dealerState.tapDurationMs || 260)) {
      const tp = (nowMs - dealerState.tapStartMs) / (dealerState.tapDurationMs || 260);
      // Two crisp rhythmic felt taps: beat 1 (0..0.46), beat 2 (0.50..0.96)
      if (tp < 0.46) {
        const u = tp / 0.46;
        tapDown = u < 0.45 ? -Math.sin((u / 0.45) * Math.PI) * 14 : Math.sin(((u - 0.45) / 0.55) * Math.PI) * 13;
      } else if (tp >= 0.50 && tp <= 0.96) {
        const u = (tp - 0.50) / 0.46;
        tapDown = u < 0.45 ? -Math.sin((u / 0.45) * Math.PI) * 12 : Math.sin(((u - 0.45) / 0.55) * Math.PI) * 12;
      }
    }
    const leftHandReachX = -82 - dealPulse * 14;
    const leftHandReachY = 30 + dealPulse * 16;
    const rightHandReachX = 48 + dealPulse * 6 + (tapDown > 0 ? 4 : 0);
    const rightHandReachY = 24 + dealPulse * 5 + tapDown;

    ctx.save();
    // Left white sleeve
    const sleeveG = ctx.createLinearGradient(-85, -45, -30, 28);
    sleeveG.addColorStop(0, '#ffffff');
    sleeveG.addColorStop(1, '#cbd5e1');
    ctx.fillStyle = sleeveG;
    ctx.beginPath();
    ctx.moveTo(-48, -42);
    ctx.quadraticCurveTo(-84, -18, leftHandReachX + 10, leftHandReachY - 8);
    ctx.lineTo(leftHandReachX + 28, leftHandReachY + 6);
    ctx.quadraticCurveTo(-56, 8, -36, -6);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(100,116,139,0.35)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Right white sleeve
    const sleeveR = ctx.createLinearGradient(35, -45, 85, 28);
    sleeveR.addColorStop(0, '#f8fafc');
    sleeveR.addColorStop(1, '#cbd5e1');
    ctx.fillStyle = sleeveR;
    ctx.beginPath();
    ctx.moveTo(48, -42);
    ctx.quadraticCurveTo(86, -16, rightHandReachX + 12, rightHandReachY - 4);
    ctx.lineTo(rightHandReachX - 10, rightHandReachY + 10);
    ctx.quadraticCurveTo(56, 6, 36, -6);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // 3. Fitted Black Dealer Vest + Crisp White Shirt Triangle + Bow Tie + Gold Name Badge
    ctx.save();
    // Torso vest body
    const vestG = ctx.createLinearGradient(-52, -52, 52, 24);
    vestG.addColorStop(0, '#333740');
    vestG.addColorStop(0.5, '#1d2027');
    vestG.addColorStop(1, '#111318');
    ctx.fillStyle = vestG;
    ctx.beginPath();
    ctx.moveTo(-48, -44);
    ctx.quadraticCurveTo(-55, -10, -46, 22);
    ctx.quadraticCurveTo(0, 32, 46, 22);
    ctx.quadraticCurveTo(55, -10, 48, -44);
    ctx.closePath();
    ctx.fill();

    // Crisp white shirt V-front & collar
    ctx.fillStyle = '#f8fafc';
    ctx.beginPath();
    ctx.moveTo(-26, -50);
    ctx.lineTo(26, -50);
    ctx.lineTo(0, -4);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // Vest buttons
    ctx.fillStyle = '#475569';
    ctx.beginPath(); ctx.arc(0, 4, 2.4, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(0, 14, 2.4, 0, Math.PI * 2); ctx.fill();

    // Gold Dealer Nameplate on vest right chest
    ctx.fillStyle = '#e2c275';
    roundRectPath(ctx, 14, -18, 22, 10, 2.5);
    ctx.fill();
    ctx.fillStyle = '#422006';
    ctx.fillRect(17, -14, 15, 2.2);

    // Classic Black Bow Tie
    ctx.fillStyle = '#18181b';
    ctx.beginPath();
    ctx.moveTo(0, -34);
    ctx.lineTo(-16, -42);
    ctx.quadraticCurveTo(-20, -34, -16, -26);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(0, -34);
    ctx.lineTo(16, -42);
    ctx.quadraticCurveTo(20, -34, 16, -26);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#3f3f46';
    roundRectPath(ctx, -4.5, -38.5, 9, 9, 3);
    ctx.fill();
    ctx.restore();

    // 4. Glossy 3D Purple Eggplant Head
    ctx.save();
    const headG = ctx.createRadialGradient(-14, -95, 8, 0, -82, 58);
    headG.addColorStop(0, '#a855f7');
    headG.addColorStop(0.45, '#7e22ce');
    headG.addColorStop(0.85, '#581c87');
    headG.addColorStop(1, '#3b0764');
    ctx.fillStyle = headG;
    ctx.beginPath();
    ctx.moveTo(0, -138);
    ctx.bezierCurveTo(32, -138, 44, -104, 38, -68);
    ctx.bezierCurveTo(33, -44, 18, -36, 0, -36);
    ctx.bezierCurveTo(-18, -36, -33, -44, -38, -68);
    ctx.bezierCurveTo(-44, -104, -32, -138, 0, -138);
    ctx.closePath();
    ctx.fill();

    // Glossy eggplant highlight reflection
    ctx.fillStyle = 'rgba(243, 232, 255, 0.24)';
    ctx.beginPath();
    ctx.ellipse(-18, -94, 7, 22, 0.16, 0, Math.PI * 2);
    ctx.fill();

    // Cute Green Leafy Eggplant Calyx & Stem Cap on Top
    const leafG = ctx.createLinearGradient(0, -168, 0, -118);
    leafG.addColorStop(0, '#84cc16');
    leafG.addColorStop(0.65, '#4d7c0f');
    leafG.addColorStop(1, '#365314');
    ctx.fillStyle = leafG;
    // Curled stem
    ctx.beginPath();
    ctx.moveTo(-4, -136);
    ctx.quadraticCurveTo(-2, -162, 14, -166);
    ctx.quadraticCurveTo(18, -160, 8, -152);
    ctx.quadraticCurveTo(4, -146, 6, -135);
    ctx.closePath();
    ctx.fill();
    // 4-petal leafy crown
    const petals = [
      [-32, -116, -24, -136, -6, -134],
      [-14, -112, -12, -136, 2, -134],
      [14, -112, 12, -136, -2, -134],
      [32, -116, 24, -136, 6, -134]
    ];
    for (const [tx, ty, cx1, cy1, bx, by] of petals) {
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.quadraticCurveTo(cx1, cy1, tx, ty);
      ctx.quadraticCurveTo(bx * 0.5, ty - 6, 0, -126);
      ctx.closePath();
      ctx.fill();
    }

    // Expressive Blinking Eyes + Subtle Gaze Tracking toward Active Seat
    const blinkCycle = nowMs % 4200;
    const isBlinking = blinkCycle > 4060;
    const gazeX = Math.max(-2.6, Math.min(2.6, (dealerState.gazeNormX - 0.5) * 6));
    const gazeY = Math.max(-1.8, Math.min(2.2, (dealerState.gazeNormY - 0.35) * 4));

    [-13, 13].forEach((ex) => {
      if (isBlinking) {
        ctx.strokeStyle = '#1e1b4b';
        ctx.lineWidth = 2.6;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(ex - 7, -86);
        ctx.quadraticCurveTo(ex, -82, ex + 7, -86);
        ctx.stroke();
      } else {
        // White sclera
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.ellipse(ex, -87, 8.2, 10.2, 0, 0, Math.PI * 2);
        ctx.fill();
        // Dark pupil
        ctx.fillStyle = '#1e1b4b';
        ctx.beginPath();
        ctx.arc(ex + gazeX, -86 + gazeY, 4.4, 0, Math.PI * 2);
        ctx.fill();
        // Catchlight sparkle
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(ex + gazeX - 1.6, -88 + gazeY, 1.8, 0, Math.PI * 2);
        ctx.fill();
      }
      // Friendly arched eyebrows
      ctx.strokeStyle = '#3b0764';
      ctx.lineWidth = 2.4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(ex - 7, -101);
      ctx.quadraticCurveTo(ex, -105 - winPulse * 2, ex + 7, -101);
      ctx.stroke();
    });

    // Warm cheerful dealer smile
    ctx.strokeStyle = '#2e1065';
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-13, -64);
    ctx.quadraticCurveTo(0, -53 - winPulse * 3, 13, -64);
    ctx.stroke();
    ctx.restore();

    // 5. Purple Eggplant Hands resting on / dealing over the silver rail
    ctx.save();
    const handG = ctx.createRadialGradient(leftHandReachX, leftHandReachY, 3, leftHandReachX, leftHandReachY, 18);
    handG.addColorStop(0, '#a855f7');
    handG.addColorStop(1, '#6b21a8');
    ctx.fillStyle = handG;
    // Left dealing hand
    ctx.beginPath();
    ctx.ellipse(leftHandReachX + 8, leftHandReachY + 2, 15, 10, -0.35, 0, Math.PI * 2);
    ctx.fill();
    // Right resting hand
    const handR = ctx.createRadialGradient(rightHandReachX, rightHandReachY, 3, rightHandReachX, rightHandReachY, 18);
    handR.addColorStop(0, '#a855f7');
    handR.addColorStop(1, '#6b21a8');
    ctx.fillStyle = handR;
    ctx.beginPath();
    ctx.ellipse(rightHandReachX - 2, rightHandReachY + 2, 15, 10, 0.35, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.restore();
  }

  class TableCanvasRenderer {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.width = 1280;
      this.height = 720;
      this.dpr = Math.min(2, global.devicePixelRatio || 1);
      this.state = null;
      this.seatToSlot = new Map();
      this.animations = [];
      this.dealerState = {
        dealUntil: 0,
        winUntil: 0,
        tapStartMs: 0,
        tapDurationMs: 280,
        gazeNormX: 0.5,
        gazeNormY: 0.72
      };
      this.burnPileCount = 0; // 0..3 resting face-down burn cards in dealer muck pile
      this.allinSpotlight = false;
      // Pro 10-Chip (5 Red + 5 Black/Gold) 4-Phase Zipper Riffle state (tap, rapid-tap, hold-repeat & live drag-split!)
      this.riffle = {
        active: false,
        dragging: false,
        dragSplitFrac: 0, // 0..1 controlled live by finger/mouse drag
        startTime: 0,
        duration: 1280,
        startPhaseT: 0, // 0 for full tap riffle, 0.38 when released from manual drag-split!
        interleaved: false, // after zipper finishes, rests as crisp alternating Red/Black striped stack!
        count: 0
      };
      this.rafId = null;
      this.running = false;
      this._staticTableCanvas = null;
      this._staticTableKey = '';
      this._boundLoop = null;
    }

    hasActiveMotion(nowMs) {
      const now = (typeof nowMs === 'number' && Number.isFinite(nowMs)) ? nowMs : performance.now();
      if (this.animations.length > 0) return true;
      if (this.riffle.active || this.riffle.dragging) return true;
      if (this.allinSpotlight) return true;
      if (now < (this.dealerState.dealUntil || 0)) return true;
      if (now < (this.dealerState.winUntil || 0)) return true;
      if (this.dealerState.tapStartMs && (now - this.dealerState.tapStartMs) < ((this.dealerState.tapDurationMs || 280) + 120)) return true;
      return false;
    }

    requestRender() {
      if (!this.running || !this.canvas) return;
      if (this.rafId) return;
      if (typeof requestAnimationFrame === 'function' && this._boundLoop) {
        this.rafId = requestAnimationFrame(this._boundLoop);
      } else {
        try { this.renderFrame(performance.now()); } catch (_) {}
      }
    }

    // Official Casino Dealer Tap on felt + soft luminous ripple (pre-burn ceremony)
    triggerDealerTap() {
      const now = performance.now();
      this.dealerState.tapStartMs = now;
      this.dealerState.tapDurationMs = 280;
      if (global.HoldemAudio && typeof global.HoldemAudio.dealerTap === 'function') {
        global.HoldemAudio.dealerTap();
      }
      // Two gentle luminous felt ripples synced to the 2 knuckle taps
      [60, 175].forEach((dt) => {
        this.animations.push({
          kind: 'tapRipple',
          startAt: now + dt,
          duration: 320,
          x: 0.542,
          y: 0.278
        });
      });
      this.requestRender();
    }

    // Burn 1 face-down card from dealer hand to Muck/Burn Pile (stays stacked up to 3 cards!)
    triggerBurnCard(burnSlotIdx = null) {
      const idx = burnSlotIdx !== null
        ? Math.max(0, Math.min(2, burnSlotIdx))
        : Math.max(0, Math.min(2, this.burnPileCount));
      const now = performance.now();
      this.dealerState.dealUntil = now + 260;
      const toX = 0.584 + idx * 0.0085;
      const toY = 0.286 + idx * 0.007;
      this.animations.push({
        kind: 'burnCard',
        startAt: now,
        duration: 240,
        fromX: 0.455,
        fromY: 0.268,
        toX,
        toY,
        targetCount: idx + 1,
        endRot: 0.16 + idx * 0.09
      });
      if (global.HoldemAudio && typeof global.HoldemAudio.burnCard === 'function') {
        global.HoldemAudio.burnCard(0);
      }
      this.requestRender();
    }

    setBurnCount(n) {
      this.burnPileCount = Math.max(0, Math.min(3, Math.floor(Number(n) || 0)));
      this.requestRender();
    }

    clearBurnPile() {
      this.burnPileCount = 0;
      this.animations = this.animations.filter(a => a.kind !== 'burnCard');
      this.requestRender();
    }

    setAllInSpotlight(active) {
      this.allinSpotlight = !!active;
      this.requestRender();
    }

    // Cleanly settle mid-air flights after iOS background resume so cards/chips don't freeze mid-flight
    clearMidAirAnimations() {
      for (const a of this.animations) {
        if (a.kind === 'burnCard' && a.targetCount > this.burnPileCount) {
          this.burnPileCount = Math.min(3, a.targetCount);
        }
      }
      this.animations = [];
      this.requestRender();
    }

    // Trigger full 4-phase 10-chip (5 Red + 5 Black/Gold) Pro Zipper Riffle on Hero's 3D stack
    triggerHeroRiffle() {
      const now = performance.now();
      this.riffle.dragging = false;
      this.riffle.dragSplitFrac = 0;
      this.riffle.active = true;
      this.riffle.startTime = now;
      this.riffle.duration = 1280;
      this.riffle.startPhaseT = 0;
      this.riffle.count = (this.riffle.count || 0) + 1;
      if (global.HoldemAudio && typeof global.HoldemAudio.chipRiffleFull === 'function') {
        global.HoldemAudio.chipRiffleFull();
      }
      this.requestRender();
    }

    // Interactive drag-split: user slides finger/mouse to pull Left-5 Red & Right-5 Black/Gold apart live!
    setHeroRiffleDrag(frac) {
      const clamped = Math.max(0, Math.min(1, Number(frac) || 0));
      if (!this.riffle.dragging && clamped > 0.10) {
        if (global.HoldemAudio && typeof global.HoldemAudio.chipRiffleSplit === 'function') {
          global.HoldemAudio.chipRiffleSplit();
        }
      }
      this.riffle.dragging = true;
      this.riffle.active = false;
      this.riffle.dragSplitFrac = clamped;
      this.requestRender();
    }

    // Release from drag -> smoothly execute Phase 3 (Zipper Interleave) -> Phase 4 (Square & Slam) with ceramic cascade!
    releaseHeroRiffleDrag() {
      if (!this.riffle.dragging) return;
      const frac = this.riffle.dragSplitFrac;
      this.riffle.dragging = false;
      this.riffle.dragSplitFrac = 0;
      if (frac < 0.14) {
        // Short tap -> trigger full 4-phase riffle
        this.triggerHeroRiffle();
        return;
      }
      const now = performance.now();
      this.riffle.active = true;
      this.riffle.startTime = now;
      this.riffle.duration = 820;
      this.riffle.startPhaseT = 0.38; // jump seamlessly into Zipper Interleave -> Settle Slam!
      this.riffle.count = (this.riffle.count || 0) + 1;
      if (global.HoldemAudio && typeof global.HoldemAudio.chipRiffleInterleave === 'function') {
        global.HoldemAudio.chipRiffleInterleave();
      }
      this.requestRender();
    }

    // Generous thumb-friendly logical 1280x680 hitbox covering Hero's ENTIRE 3D chip cluster (zero overlap with cards or action bar!)
    getHeroChipHitboxRect() {
      const sl = VISUAL_SLOTS[0];
      const cx = this.width * sl.chipX;
      const cy = this.height * sl.chipY;
      return {
        left: Math.round(cx - 72),
        top: Math.round(cy - 86),
        width: 176,
        height: 112
      };
    }

    start() {
      if (this.running) {
        this.requestRender();
        return;
      }
      this.running = true;
      this.resize();
      // Demand-driven RAF loop: ticks at 60fps ONLY while animations/riffle/spotlight are active; 0% CPU when idle!
      this._boundLoop = (ts) => {
        this.rafId = null;
        if (!this.running) return;
        const now = (typeof ts === 'number' && Number.isFinite(ts)) ? ts : performance.now();
        try {
          this.renderFrame(now);
        } catch (err) {
          if (typeof console !== 'undefined' && console.error) {
            console.error('[TableRenderer:loop]', err);
          }
        }
        if (this.running && this.hasActiveMotion(now)) {
          this.rafId = requestAnimationFrame(this._boundLoop);
        }
      };
      // Paint one frame synchronously so Canvas is NEVER transparent even before first RAF tick!
      const initNow = performance.now();
      try {
        this.renderFrame(initNow);
      } catch (err) {
        if (typeof console !== 'undefined' && console.error) {
          console.error('[TableRenderer:firstFrame]', err);
        }
      }
      if (typeof requestAnimationFrame === 'function') {
        this.rafId = requestAnimationFrame(this._boundLoop);
      }
    }

    // Guarantee renderer & backing store are alive (safe to call from enterTableView / renderTable / foreground)
    ensureRunning() {
      if (!this.canvas) return;
      if (this.canvas.width <= 0 || this.canvas.height <= 0 || !this.ctx) {
        this.resize(true);
      }
      if (!this.running) {
        this.rafId = null;
        this.start();
      } else {
        this.requestRender();
      }
    }

    stop() {
      this.running = false;
      if (this.rafId) { cancelAnimationFrame(this.rafId); this.rafId = null; }
    }

    // Freeze RAF while iOS Safari is in background (prevents dropped-frame spikes on foreground return)
    pauseLoop() {
      if (this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      this.running = false;
    }

    resumeLoop() {
      this.clearMidAirAnimations();
      this.ensureRunning();
    }

    resize(force = false) {
      if (!this.canvas) return;
      // Fixed 1280x680 logical design resolution scaled smoothly by CSS transform on #table-landscape-shell
      this.width = 1280;
      this.height = 680;
      const rawDpr = Number(global.devicePixelRatio);
      const safeDpr = (Number.isFinite(rawDpr) && rawDpr > 0) ? rawDpr : 1;
      const ua = (global.navigator && global.navigator.userAgent) ? global.navigator.userAgent : '';
      const isIOS = /iPhone|iPad|iPod/i.test(ua);
      // Strict Canvas pixel budget: cap at 2x desktop, 1.5x on iOS (1920x1020) so WebKit NEVER evicts GPU backing memory!
      const maxDpr = isIOS ? 1.5 : 2;
      this.dpr = Math.max(1, Math.min(maxDpr, safeDpr));
      const targetW = Math.max(640, Math.round(this.width * this.dpr));
      const targetH = Math.max(340, Math.round(this.height * this.dpr));

      // CRITICAL iOS Safari fix: NEVER reassign canvas.width/height when unchanged (reassigning wipes backing store!)
      if (force || this.canvas.width !== targetW || this.canvas.height !== targetH) {
        this.canvas.width = targetW;
        this.canvas.height = targetH;
        this.ctx = this.canvas.getContext('2d');
        this._staticTableKey = '';
        if (this.ctx) {
          try {
            this.renderFrame(performance.now());
          } catch (err) {
            if (typeof console !== 'undefined' && console.error) {
              console.error('[TableRenderer:resizeDraw]', err);
            }
          }
        }
      } else if (!this.ctx) {
        this.ctx = this.canvas.getContext('2d');
      }
    }

    getLayoutSlots(playerCount) {
      const n = Math.max(2, Math.min(9, playerCount || 2));
      return (SEAT_COUNT_LAYOUTS[n] || SEAT_COUNT_LAYOUTS[9]).map(id => VISUAL_SLOTS[id]);
    }

    updateState(state, seatToSlotMap) {
      this.state = state;
      this.seatToSlot = seatToSlotMap || new Map();
      if (state && state.turnIdx >= 0 && this.seatToSlot.has(state.turnIdx)) {
        const sl = this.seatToSlot.get(state.turnIdx);
        this.dealerState.gazeNormX = sl.seatX;
        this.dealerState.gazeNormY = sl.seatY;
      } else {
        this.dealerState.gazeNormX = 0.5;
        this.dealerState.gazeNormY = 0.65;
      }
      this.requestRender();
    }

    // 1. Trigger arcing card deal animation from Eggplant Dealer to active seats
    triggerDealToSeats(seatIds) {
      const now = performance.now();
      this.dealerState.dealUntil = now + Math.max(420, seatIds.length * 140);
      let idx = 0;
      for (let round = 0; round < 2; round++) {
        for (const sid of seatIds) {
          const sl = this.seatToSlot.get(sid);
          if (!sl) continue;
          const delay = idx * 72;
          this.animations.push({
            kind: 'dealCard',
            startAt: now + delay,
            duration: 340,
            fromX: 0.44,
            fromY: 0.27,
            toX: sl.cardX + (round === 1 ? 0.016 : -0.016),
            toY: sl.cardY,
            arcLift: 0.06,
            endRot: round === 1 ? 0.14 : -0.14
          });
          if (global.HoldemAudio) global.HoldemAudio.dealCard(delay / 1000);
          idx++;
        }
      }
      this.requestRender();
    }

    // Trigger community card deal from Eggplant Dealer to flop/turn/river slot(s)
    triggerDealCommunity(slotIndices) {
      const now = performance.now();
      this.dealerState.dealUntil = now + 450;
      const commXs = [0.372, 0.436, 0.500, 0.564, 0.628];
      slotIndices.forEach((slotIdx, i) => {
        const delay = i * 90;
        this.animations.push({
          kind: 'dealCard',
          startAt: now + delay,
          duration: 320,
          fromX: 0.46,
          fromY: 0.27,
          toX: commXs[slotIdx] || 0.50,
          toY: 0.495,
          arcLift: 0.045,
          endRot: 0
        });
        if (global.HoldemAudio) global.HoldemAudio.dealCard(delay / 1000);
      });
      this.requestRender();
    }

    // 2. Trigger spin-and-slide fold card animation from seat toward dealer muck
    triggerFold(seatId) {
      const sl = this.seatToSlot.get(seatId);
      if (!sl) return;
      const now = performance.now();
      if (global.HoldemAudio) global.HoldemAudio.foldCard();
      for (let k = 0; k < 2; k++) {
        this.animations.push({
          kind: 'foldCard',
          startAt: now + k * 45,
          duration: 420,
          fromX: sl.cardX + (k === 1 ? 0.014 : -0.014),
          fromY: sl.cardY,
          toX: 0.47 + k * 0.02,
          toY: 0.36,
          spin: (sl.seatX < 0.5 ? 1 : -1) * (1.2 + k * 0.4)
        });
      }
      this.requestRender();
    }

    // 3. Trigger betting chip flight from player's 3D chip stack into center pot
    triggerBetChips(seatId, amount) {
      const sl = this.seatToSlot.get(seatId);
      if (!sl || amount <= 0) return;
      const now = performance.now();
      const cols = decomposeChipColumns(amount, 3, 2);
      const pals = cols.length ? cols.map(c => c.pal) : [CHIP_DENOMS[3]];
      const count = Math.min(6, Math.max(2, pals.length * 2));
      for (let i = 0; i < count; i++) {
        this.animations.push({
          kind: 'betChip',
          startAt: now + i * 38,
          duration: 360,
          fromX: sl.chipX + (Math.random() - 0.5) * 0.015,
          fromY: sl.chipY,
          toX: 0.50 + (Math.random() - 0.5) * 0.045,
          toY: 0.352 + (Math.random() - 0.5) * 0.015,
          pal: pals[i % pals.length]
        });
      }
      this.requestRender();
    }

    // 4. Trigger pot-sweep animation from center pot into winner(s)' 3D chip stacks
    triggerPotSweep(winnerIds, amount) {
      if (!Array.isArray(winnerIds) || !winnerIds.length) return;
      const now = performance.now();
      this.dealerState.winUntil = now + 1100;
      if (global.HoldemAudio) global.HoldemAudio.potWin();
      const cols = decomposeChipColumns(Math.max(1000, amount || 2000), 4, 2);
      const pals = cols.length ? cols.map(c => c.pal) : [CHIP_DENOMS[0], CHIP_DENOMS[3]];
      winnerIds.forEach((wid) => {
        const sl = this.seatToSlot.get(wid);
        if (!sl) return;
        for (let i = 0; i < 8; i++) {
          this.animations.push({
            kind: 'potChip',
            startAt: now + 80 + i * 36,
            duration: 520,
            fromX: 0.50 + (Math.random() - 0.5) * 0.04,
            fromY: 0.352,
            toX: sl.chipX + (Math.random() - 0.5) * 0.018,
            toY: sl.chipY,
            pal: pals[i % pals.length]
          });
        }
      });
      this.requestRender();
    }

    // Hero's personal 3D chip stacks + Upgraded High-Contrast 10-Chip (5 Red + 5 Black/Gold) Pro Zipper Riffle!
    drawHeroInteractiveChips(ctx, cx, cy, amount, chipRx, nowMs) {
      const cols = decomposeChipColumns(amount, 4, 7);
      if (!cols.length) return;
      const baseSpacingX = chipRx * 2.35;

      // Reserve back/side stacks (Gold / Green) cleanly behind & to the right so they never obscure the riffle stage
      const reserveCols = cols.slice(2);
      const resStep = Math.max(3.1, chipRx * 0.30);
      reserveCols.forEach((col, i) => {
        const rxCol = cx + baseSpacingX * (i + 1.18);
        const ryCol = cy - 6 + (i % 2 === 1 ? 5 : 0);
        for (let c = 0; c < col.count; c++) {
          drawTall3DChip(ctx, rxCol, ryCol, c * resStep, chipRx * 0.96, col.pal, c === 0);
        }
      });

      // High-contrast Dual-Color Pro Riffle Palettes: Left 5 = Crimson Red (White stripes) | Right 5 = Obsidian Black (Gold stripes)
      const leftPal = CHIP_DENOMS[3]; // Crimson Red
      const rightPal = {
        val: 10000,
        label: '10K',
        top: '#1e2430',
        topLit: '#4b5563',
        side: '#11151d',
        sideDark: '#05070b',
        sideLit: '#374151',
        stripe: '#fbbf24' // Bright casino gold edge stripes so Black vs Red interleaving pops unmistakably!
      };

      const rf = this.riffle;
      const riffleCount = 10; // Always 5 Red + 5 Black/Gold for unmistakable casino pro riffle clarity!
      const half = 5;
      const baseX = cx - baseSpacingX * 0.28;
      const baseY = cy + 6;
      const isAnimating = !!(rf.active || rf.dragging);
      const rx = chipRx * (isAnimating ? 1.32 : 1.20);
      const step = Math.max(4.0, rx * 0.29);
      const splitPx = rx * 1.44;

      if (!isAnimating) {
        // Crisp warm golden ring beneath Hero's interactive 10-chip riffle tower (static when idle for 0% idle GPU!)
        ctx.save();
        ctx.strokeStyle = 'rgba(251, 191, 36, 0.56)';
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.ellipse(baseX, baseY + 2, rx * 1.30, rx * 0.52 * 1.30, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();

        // Draw crisp resting 10-chip dual-color tower (alternating Red/Black after a riffle, or 5 Red under 5 Black initially!)
        for (let c = 0; c < riffleCount; c++) {
          const pal = rf.interleaved
            ? (c % 2 === 0 ? leftPal : rightPal)
            : (c < half ? leftPal : rightPal);
          drawTall3DChip(ctx, baseX, baseY, c * step, rx, pal, c === 0, 0);
        }
        return;
      }

      // Warm subtle felt highlight halo beneath the live riffle stage so every zipper tooth stands out clearly
      ctx.save();
      const stageG = ctx.createRadialGradient(baseX, baseY - 12, 8, baseX, baseY - 12, rx * 3.4);
      stageG.addColorStop(0, 'rgba(254, 243, 199, 0.26)');
      stageG.addColorStop(1, 'rgba(254, 243, 199, 0)');
      ctx.fillStyle = stageG;
      ctx.beginPath();
      ctx.ellipse(baseX, baseY - 4, rx * 3.3, rx * 1.75, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Interactive Live Drag-Split Preview: 0..0.65 splits Left-5 Red & Right-5 Black apart; 0.65..1.0 tilts inner edges poised to zipper!
      if (rf.dragging) {
        const d = Math.max(0, Math.min(1, rf.dragSplitFrac));
        const splitU = easeOutCubic(Math.min(1, d / 0.65));
        const poiseU = d > 0.65 ? easeInOutQuad((d - 0.65) / 0.35) : 0;
        const chipsToDraw = [];
        for (let i = 0; i < riffleCount; i++) {
          const isRight = i >= half;
          const k = isRight ? (i - half) : i;
          const pal = isRight ? rightPal : leftPal;
          const curDx = splitPx * splitU * (1 - 0.14 * poiseU);
          const sx = baseX + (isRight ? curDx : -curDx);
          const sy = baseY + (isRight ? 2.4 : -1.2) * splitU * (1 - 0.25 * poiseU);
          const targetZ = k * step + poiseU * 10;
          const sz = i * step * (1 - splitU) + targetZ * splitU + (isRight ? Math.sin(splitU * Math.PI) * 12 * (1 - poiseU) : 0);
          const tilt = (isRight ? -0.21 : 0.21) * poiseU;
          chipsToDraw.push({ sx, sy, sz, pal, tilt, isBottom: k === 0 });
        }
        chipsToDraw.sort((a, b) => (a.sz - b.sz) || (a.sy - b.sy));
        for (const ch of chipsToDraw) {
          drawTall3DChip(ctx, ch.sx, ch.sy, ch.sz, rx, ch.pal, ch.isBottom && ch.sz < 18, ch.tilt);
        }
        return;
      }

      // Full 4-Phase Pro Zipper Riffle Animation (10 Dual-Color Ceramic Chips: 5 Red + 5 Black/Gold)
      const elapsed = Math.max(0, nowMs - rf.startTime);
      const rawFrac = Math.min(1, elapsed / (rf.duration || 1280));
      const t = rf.startPhaseT + rawFrac * (1 - rf.startPhaseT);
      const chipsToDraw = [];

      for (let i = 0; i < riffleCount; i++) {
        const isRight = i >= half;
        const k = isRight ? (i - half) : i;
        const pal = isRight ? rightPal : leftPal;
        let sx = baseX;
        let sy = baseY;
        let sz = i * step;
        let tilt = 0;

        if (t < 0.24) {
          // Phase 1 — 一分二: Top 5 Black/Gold cleanly slide beside Bottom 5 Red into two 5-chip towers
          const u = easeOutCubic(t / 0.24);
          sx = baseX + (isRight ? splitPx : -splitPx) * u;
          sy = baseY + (isRight ? 2.4 : -1.2) * u;
          const targetZ = k * step;
          sz = i * step * (1 - u) + targetZ * u + (isRight ? Math.sin(u * Math.PI) * 16 : 0);
          tilt = isRight ? -0.08 * Math.sin(u * Math.PI) : 0.05 * Math.sin(u * Math.PI);
        } else if (t < 0.40) {
          // Phase 2 — 起角聚拢: Both 5-chip towers lift off felt & visibly tilt inner edges inward poised to cut
          const u = easeInOutQuad((t - 0.24) / 0.16);
          const curDx = splitPx * (1 - 0.16 * u);
          sx = baseX + (isRight ? curDx : -curDx);
          sy = baseY + (isRight ? 2.4 : -1.2) * (1 - 0.35 * u);
          sz = k * step + 10.5 * u;
          tilt = (isRight ? -0.22 : 0.22) * u;
        } else if (t < 0.84) {
          // Phase 3 — 逐枚交替穿插 (Zipper Riffle): Strict L1 -> R1 -> L2 -> R2 -> L3 -> R3 -> L4 -> R4 -> L5 -> R5!
          const startDx = splitPx * 0.84;
          const seqIdx = isRight ? (2 * k + 1) : (2 * k); // 0..9 alternating Red / Black!
          const tStart = 0.40 + seqIdx * 0.032;
          const p = Math.min(1, Math.max(0, (t - tStart) / 0.145));
          const ep = easeInOutQuad(p);
          sx = baseX + (isRight ? startDx : -startDx) * (1 - ep);
          sy = baseY + (isRight ? 1.56 : -0.78) * (1 - ep);
          const zFrom = k * step + 10.5;
          const zTo = seqIdx * step + 11.5;
          const arc = Math.sin(p * Math.PI) * 9.5;
          sz = zFrom * (1 - ep) + zTo * ep + arc;
          tilt = (isRight ? -0.22 : 0.22) * (1 - ep);
        } else {
          // Phase 4 — 压实归位: Interleaved 10-chip Red-Black tower presses firmly down ("啪") onto felt!
          const u = easeOutCubic((t - 0.84) / 0.16);
          const seqIdx = isRight ? (2 * k + 1) : (2 * k);
          const slamBounce = Math.sin(u * Math.PI) * 2.2 * (1 - u);
          sx = baseX;
          sy = baseY;
          sz = seqIdx * step + 11.5 * (1 - u) + slamBounce;
          tilt = 0;
        }
        chipsToDraw.push({ sx, sy, sz, pal, tilt, isBottom: k === 0 });
      }

      chipsToDraw.sort((a, b) => (a.sz - b.sz) || (a.sy - b.sy));
      for (const ch of chipsToDraw) {
        drawTall3DChip(ctx, ch.sx, ch.sy, ch.sz, rx, ch.pal, ch.isBottom && ch.sz < 18, ch.tilt);
      }
      if (rawFrac >= 1) {
        rf.active = false;
        rf.interleaved = true;
      }
    }

    renderFrame(nowMs) {
      if (!this.canvas) return;
      if (!this.ctx) this.ctx = this.canvas.getContext('2d');
      const ctx = this.ctx;
      if (!ctx) return;

      const w = (Number.isFinite(this.width) && this.width > 0) ? this.width : 1280;
      const h = (Number.isFinite(this.height) && this.height > 0) ? this.height : 680;
      const dpr = (Number.isFinite(this.dpr) && this.dpr > 0) ? this.dpr : 1;
      const safeNow = (typeof nowMs === 'number' && Number.isFinite(nowMs)) ? nowMs : performance.now();

      ctx.save();
      if (typeof ctx.setTransform === 'function') {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      } else {
        ctx.scale(dpr, dpr);
      }
      ctx.clearRect(0, 0, w, h);

      // Layer 1: Bright 2.5D Perspective Oval Lake-Blue Table + Silver Leather Rail + Recessed Cupholders
      // Cached to an offscreen canvas in browser so animation frames blit in <0.05ms instead of redrawing 25 gradients!
      ctx.save();
      try {
        const canCache = !this.allinSpotlight && typeof document !== 'undefined' && typeof document.createElement === 'function' && typeof ctx.drawImage === 'function';
        if (canCache) {
          const cacheKey = `${w}x${h}@${dpr}`;
          if (!this._staticTableCanvas || this._staticTableKey !== cacheKey) {
            const off = document.createElement('canvas');
            off.width = Math.round(w * dpr);
            off.height = Math.round(h * dpr);
            const octx = off.getContext('2d');
            if (octx) {
              if (typeof octx.setTransform === 'function') octx.setTransform(dpr, 0, 0, dpr, 0, 0);
              else octx.scale(dpr, dpr);
              this.drawPokerTable(octx, w, h, 0);
              this._staticTableCanvas = off;
              this._staticTableKey = cacheKey;
            }
          }
          if (this._staticTableCanvas && this._staticTableKey === cacheKey) {
            ctx.drawImage(this._staticTableCanvas, 0, 0, w, h);
          } else {
            this.drawPokerTable(ctx, w, h, safeNow);
          }
        } else {
          this.drawPokerTable(ctx, w, h, safeNow);
        }
      } catch (err) {
        if (typeof console !== 'undefined' && console.error) console.error('[TableRenderer:table]', err);
      }
      ctx.restore();

      // Layer 2: Exclusive Top-Center Eggplant Dealer ("茄子荷官") + Resting Burn/Muck Pile
      ctx.save();
      try {
        drawEggplantDealer(ctx, w, h, safeNow, this.dealerState);
        this.drawBurnPile(ctx, w, h);
      } catch (err) {
        if (typeof console !== 'undefined' && console.error) console.error('[TableRenderer:dealer]', err);
      }
      ctx.restore();

      // Layer 3: Center Pot 3D Chip Stacks + All Seated Players' 3D Chip Stacks (incl. Hero 10-Chip Pro Riffle)
      const chipRx = Math.max(8, Math.min(12.5, w * 0.0098));
      ctx.save();
      try {
        const pCount = (this.state && Array.isArray(this.state.players)) ? this.state.players.length : 0;
        const isCompact9 = pCount >= 7;
        if (this.state && Array.isArray(this.state.players)) {
          // Center pot stack right in front of the Eggplant Dealer
          if (this.state.pot > 0) {
            try {
              drawChipCluster(ctx, w * 0.50, h * 0.316, this.state.pot, chipRx * 0.92, 4, 6);
            } catch (err) {
              if (typeof console !== 'undefined' && console.error) console.error('[TableRenderer:potChips]', err);
            }
          }

          // Personal 3D chip stacks in front of EVERY seated player (each seat isolated!)
          for (const p of this.state.players) {
            if (!p || (p.eliminated && p.chips <= 0) || !(p.chips > 0)) continue;
            const sl = this.seatToSlot.get(p.id);
            if (!sl) continue;
            const isHero = sl.id === 0;
            ctx.save();
            try {
              if (isHero) {
                this.drawHeroInteractiveChips(ctx, w * sl.chipX, h * sl.chipY, p.chips, chipRx, safeNow);
              } else {
                const rxUse = isCompact9 ? chipRx * 0.72 : chipRx * 0.85;
                const perColUse = isCompact9 ? 5 : 6;
                drawChipCluster(ctx, w * sl.chipX, h * sl.chipY, p.chips, rxUse, 3, perColUse);
              }
            } catch (err) {
              if (typeof console !== 'undefined' && console.error) console.error('[TableRenderer:seatChips]', p.id, err);
            }
            ctx.restore();
          }
        }
      } catch (err) {
        if (typeof console !== 'undefined' && console.error) console.error('[TableRenderer:chips]', err);
      }
      ctx.restore();

      // Layer 4: Active Physics Animations (Tap Ripple / Burn Card / Deal / Fold / Bet Chips / Pot Sweep)
      ctx.save();
      try {
        this.drawAnimations(ctx, w, h, safeNow, chipRx);
      } catch (err) {
        if (typeof console !== 'undefined' && console.error) console.error('[TableRenderer:animations]', err);
      }
      ctx.restore();

      ctx.restore();
    }

    drawBurnPile(ctx, w, h) {
      if (this.burnPileCount <= 0) return;
      const cardW = Math.max(22, w * 0.025);
      const cardH = cardW * 1.38;
      ctx.save();
      for (let i = 0; i < Math.min(3, this.burnPileCount); i++) {
        const bx = (0.584 + i * 0.0085) * w;
        const by = (0.286 + i * 0.007) * h;
        const rot = 0.16 + i * 0.09;
        // Soft shadow under each burn card
        ctx.save();
        ctx.translate(bx + 2, by + 3);
        ctx.rotate(rot);
        ctx.fillStyle = 'rgba(15, 23, 42, 0.28)';
        roundRectPath(ctx, -cardW / 2, -cardH / 2, cardW, cardH, 3.5);
        ctx.fill();
        ctx.restore();
        drawMiniCardBack(ctx, bx, by, cardW, cardH, rot, 0.96);
      }
      ctx.restore();
    }

    drawPokerTable(ctx, w, h, nowMs = 0) {
      const cx = w * 0.50;
      const cy = h * 0.485;
      const rx = w * 0.378;
      const ry = h * 0.318;

      // Soft ambient table shadow on steel-blue carpet
      ctx.save();
      ctx.fillStyle = 'rgba(12, 26, 42, 0.38)';
      ctx.beginPath();
      ctx.ellipse(cx, cy + ry * 0.14, rx * 1.03, ry * 1.04, 0, 0, Math.PI * 2);
      ctx.fill();

      // Dark underside lip of table (gives 2.5D thickness!)
      ctx.fillStyle = '#1e293b';
      ctx.beginPath();
      ctx.ellipse(cx, cy + h * 0.028, rx * 1.005, ry * 1.01, 0, 0, Math.PI * 2);
      ctx.fill();

      // Thick Silver-Grey Padded Leather Rail (matching bright 16:9 reference)
      const railGrad = ctx.createLinearGradient(cx, cy - ry, cx, cy + ry);
      railGrad.addColorStop(0, '#d5dae2');
      railGrad.addColorStop(0.28, '#bcc3ce');
      railGrad.addColorStop(0.68, '#9fa8b6');
      railGrad.addColorStop(1, '#7c8594');
      ctx.fillStyle = railGrad;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();

      // Subtle glossy highlight along top inner bevel of silver rail
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.65)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(cx, cy - 1, rx * 0.992, ry * 0.985, 0, Math.PI, Math.PI * 2);
      ctx.stroke();

      // Inner rail shadow rim framing the lake-blue felt
      const feltRx = rx * 0.875;
      const feltRy = ry * 0.825;
      ctx.fillStyle = '#243c54';
      ctx.beginPath();
      ctx.ellipse(cx, cy + 2, feltRx + 3, feltRy + 3, 0, 0, Math.PI * 2);
      ctx.fill();

      // Bright Lake-Blue / Steel-Blue Velvet Felt with overhead top-light gradient
      const feltGrad = ctx.createRadialGradient(cx, cy - feltRy * 0.15, feltRx * 0.08, cx, cy, feltRx * 1.05);
      feltGrad.addColorStop(0, '#5a90b8');
      feltGrad.addColorStop(0.55, '#42739a');
      feltGrad.addColorStop(1, '#2f5879');
      ctx.fillStyle = feltGrad;
      ctx.beginPath();
      ctx.ellipse(cx, cy, feltRx, feltRy, 0, 0, Math.PI * 2);
      ctx.fill();

      // Subtle inner felt racetrack betting line (turns into breathing warm gold aura during All-in Runout!)
      if (this.allinSpotlight) {
        const pulse = 0.55 + 0.45 * Math.sin(nowMs * 0.0052);
        // Bright warm center spotlight on the community board (zero dark gloom!)
        const spotG = ctx.createRadialGradient(cx, cy, feltRx * 0.06, cx, cy, feltRx * 0.86);
        spotG.addColorStop(0, `rgba(254, 243, 199, ${(0.16 + 0.06 * pulse).toFixed(3)})`);
        spotG.addColorStop(0.55, 'rgba(251, 191, 36, 0.05)');
        spotG.addColorStop(1, 'rgba(15, 23, 42, 0.12)');
        ctx.fillStyle = spotG;
        ctx.beginPath();
        ctx.ellipse(cx, cy, feltRx, feltRy, 0, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = `rgba(251, 191, 36, ${(0.45 + 0.35 * pulse).toFixed(3)})`;
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.ellipse(cx, cy, feltRx * 0.88, feltRy * 0.83, 0, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        ctx.strokeStyle = 'rgba(226, 240, 252, 0.22)';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.ellipse(cx, cy, feltRx * 0.86, feltRy * 0.81, 0, 0, Math.PI * 2);
        ctx.stroke();
      }

      // 8 Embedded Recessed Metallic Cupholders along the silver rail
      const cupAngles = [-2.58, -1.98, -1.16, -0.56, 0.44, 1.18, 1.96, 2.70];
      const cupR = Math.max(8, Math.min(14, w * 0.011));
      for (const ang of cupAngles) {
        const ux = cx + Math.cos(ang) * (rx * 0.94);
        const uy = cy + Math.sin(ang) * (ry * 0.91);
        // Chrome outer ring
        const rimG = ctx.createLinearGradient(ux - cupR, uy - cupR, ux + cupR, uy + cupR);
        rimG.addColorStop(0, '#f8fafc');
        rimG.addColorStop(0.5, '#94a3b8');
        rimG.addColorStop(1, '#475569');
        ctx.fillStyle = rimG;
        ctx.beginPath();
        ctx.ellipse(ux, uy, cupR, cupR * 0.72, 0, 0, Math.PI * 2);
        ctx.fill();

        // Dark recessed cup interior
        const wellG = ctx.createRadialGradient(ux + 1, uy + 1, 1, ux, uy, cupR * 0.78);
        wellG.addColorStop(0, '#1e293b');
        wellG.addColorStop(0.7, '#334155');
        wellG.addColorStop(1, '#0f172a');
        ctx.fillStyle = wellG;
        ctx.beginPath();
        ctx.ellipse(ux, uy + 0.5, cupR * 0.74, cupR * 0.52, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    drawAnimations(ctx, w, h, nowMs, chipRx) {
      const alive = [];
      for (const anim of this.animations) {
        if (nowMs < anim.startAt) {
          alive.push(anim);
          continue;
        }
        const t = (nowMs - anim.startAt) / anim.duration;
        if (t >= 1) {
          if (anim.kind === 'burnCard' && anim.targetCount > this.burnPileCount) {
            this.burnPileCount = Math.min(3, anim.targetCount);
          }
          continue;
        }
        alive.push(anim);

        if (anim.kind === 'tapRipple') {
          const e = easeOutCubic(t);
          const x = anim.x * w;
          const y = anim.y * h;
          const r = 10 + e * 38;
          const alpha = Math.max(0, (1 - e) * 0.52);
          ctx.save();
          ctx.strokeStyle = `rgba(248, 250, 252, ${alpha.toFixed(3)})`;
          ctx.lineWidth = Math.max(1.2, 2.8 * (1 - e));
          ctx.beginPath();
          ctx.ellipse(x, y, r, r * 0.55, 0, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        } else if (anim.kind === 'burnCard') {
          const e = easeOutCubic(t);
          const x = (anim.fromX + (anim.toX - anim.fromX) * e) * w;
          const arcY = Math.sin(e * Math.PI) * 0.032 * h;
          const y = (anim.fromY + (anim.toY - anim.fromY) * e) * h - arcY;
          const cardW = Math.max(22, w * 0.025);
          const cardH = cardW * 1.38;
          const rot = -0.35 * (1 - e) + anim.endRot * e;
          ctx.save();
          ctx.strokeStyle = `rgba(255, 255, 255, ${(0.28 * (1 - e)).toFixed(2)})`;
          ctx.lineWidth = 2.4;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(anim.fromX * w, anim.fromY * h);
          ctx.quadraticCurveTo((anim.fromX + anim.toX) * 0.5 * w, (anim.fromY + anim.toY) * 0.5 * h - 14, x, y);
          ctx.stroke();
          ctx.restore();
          drawMiniCardBack(ctx, x, y, cardW, cardH, rot, 0.96);
        } else if (anim.kind === 'dealCard') {
          const e = easeOutCubic(t);
          const x = (anim.fromX + (anim.toX - anim.fromX) * e) * w;
          const arcY = Math.sin(e * Math.PI) * anim.arcLift * h;
          const y = (anim.fromY + (anim.toY - anim.fromY) * e) * h - arcY;
          const cardW = Math.max(24, w * 0.032) * (0.65 + 0.35 * e);
          const cardH = cardW * 1.4;
          const rot = (1 - e) * -0.55 + e * (anim.endRot || 0);
          // Subtle motion streak behind dealt card
          ctx.save();
          ctx.strokeStyle = `rgba(255, 255, 255, ${(0.32 * (1 - e)).toFixed(2)})`;
          ctx.lineWidth = cardW * 0.45;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(x - (anim.toX - anim.fromX) * w * 0.08, y - (anim.toY - anim.fromY) * h * 0.08);
          ctx.lineTo(x, y);
          ctx.stroke();
          ctx.restore();
          drawMiniCardBack(ctx, x, y, cardW, cardH, rot, 0.96);
        } else if (anim.kind === 'foldCard') {
          const e = easeInOutQuad(t);
          const x = (anim.fromX + (anim.toX - anim.fromX) * e) * w;
          const y = (anim.fromY + (anim.toY - anim.fromY) * e) * h - Math.sin(e * Math.PI) * h * 0.03;
          const scale = 1 - e * 0.42;
          const cardW = Math.max(24, w * 0.033) * scale;
          const cardH = cardW * 1.4;
          const alpha = Math.max(0, 1 - e * 1.05);
          // Soft white curved fold trail matching reference image!
          ctx.save();
          ctx.strokeStyle = `rgba(255, 255, 255, ${(0.36 * (1 - e)).toFixed(2)})`;
          ctx.lineWidth = Math.max(2, cardW * 0.16);
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(anim.fromX * w, anim.fromY * h);
          ctx.quadraticCurveTo((anim.fromX + anim.toX) * 0.5 * w, (anim.fromY + anim.toY) * 0.5 * h - 18, x, y);
          ctx.stroke();
          ctx.restore();
          drawMiniCardBack(ctx, x, y, cardW, cardH, e * anim.spin, alpha);
        } else if (anim.kind === 'betChip' || anim.kind === 'potChip') {
          const e = easeOutCubic(t);
          const x = (anim.fromX + (anim.toX - anim.fromX) * e) * w;
          const lift = Math.sin(e * Math.PI) * h * (anim.kind === 'potChip' ? 0.055 : 0.032);
          const y = (anim.fromY + (anim.toY - anim.fromY) * e) * h;
          drawTall3DChip(ctx, x, y, lift, chipRx * 0.9, anim.pal, true);
        }
      }
      this.animations = alive;
    }
  }

  global.HoldemTableRenderer = TableCanvasRenderer;
  global.HOLDEM_VISUAL_SLOTS = VISUAL_SLOTS;
  global.HOLDEM_SEAT_LAYOUTS = SEAT_COUNT_LAYOUTS;
})(window);

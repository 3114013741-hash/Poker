'use strict';

/**
 * Automated Canvas Rendering, iOS Safari 90-deg Safety, Non-Destructive Resize,
 * 4-Sublayer Fault Isolation & Anti-Cache Verification Test
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const http = require('http');
const { createAppServer } = require('../server');

const ROOT = path.resolve(__dirname, '..');

function createMockCtx() {
  const stats = {
    ellipseCalls: 0,
    fillCalls: 0,
    strokeCalls: 0,
    clearRectCalls: 0,
    rotateCalls: 0,
    gradientCalls: 0,
    saveDepth: 0,
    nanArgs: []
  };
  const checkArgs = (fnName, args) => {
    for (let i = 0; i < args.length; i++) {
      if (typeof args[i] === 'number' && !Number.isFinite(args[i])) {
        stats.nanArgs.push(`${fnName}[${i}]=${args[i]}`);
      }
    }
  };
  const gradStub = () => ({ addColorStop() {} });
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    globalAlpha: 1,
    save() { stats.saveDepth++; },
    restore() { stats.saveDepth--; },
    scale(a, b) { checkArgs('scale', [a, b]); },
    setTransform(a, b, c, d, e, f) { checkArgs('setTransform', [a, b, c, d, e, f]); },
    translate(x, y) { checkArgs('translate', [x, y]); },
    rotate(r) { checkArgs('rotate', [r]); stats.rotateCalls++; },
    clearRect(x, y, w, h) { checkArgs('clearRect', [x, y, w, h]); stats.clearRectCalls++; },
    fillRect(x, y, w, h) { checkArgs('fillRect', [x, y, w, h]); stats.fillCalls++; },
    beginPath() {},
    closePath() {},
    moveTo(x, y) { checkArgs('moveTo', [x, y]); },
    lineTo(x, y) { checkArgs('lineTo', [x, y]); },
    quadraticCurveTo(a, b, c, d) { checkArgs('quadraticCurveTo', [a, b, c, d]); },
    bezierCurveTo(a, b, c, d, e, f) { checkArgs('bezierCurveTo', [a, b, c, d, e, f]); },
    arcTo(a, b, c, d, r) { checkArgs('arcTo', [a, b, c, d, r]); },
    arc(x, y, r, s, e) { checkArgs('arc', [x, y, r, s, e]); assert(r >= 0, `Negative arc radius: ${r}`); },
    ellipse(x, y, rx, ry, rot, s, e) {
      checkArgs('ellipse', [x, y, rx, ry, rot, s, e]);
      assert(rx >= 0 && ry >= 0, `Negative ellipse radii: ${rx}, ${ry}`);
      stats.ellipseCalls++;
    },
    fill() { stats.fillCalls++; },
    stroke() { stats.strokeCalls++; },
    setLineDash() {},
    createLinearGradient(x0, y0, x1, y1) {
      checkArgs('createLinearGradient', [x0, y0, x1, y1]);
      stats.gradientCalls++;
      return gradStub();
    },
    createRadialGradient(x0, y0, r0, x1, y1, r1) {
      checkArgs('createRadialGradient', [x0, y0, r0, x1, y1, r1]);
      assert(r0 >= 0 && r1 >= 0, `Negative radial gradient radius: ${r0}, ${r1}`);
      stats.gradientCalls++;
      return gradStub();
    }
  };
  return { ctx, stats };
}

function httpGet(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
  });
}

async function run() {
  console.log('\n=== 1. iOS Safari 90° Canvas Renderer & Fault-Isolation Verification ===');
  const code = fs.readFileSync(path.join(ROOT, 'public/tableRenderer.js'), 'utf8');

  let widthAssignCount = 0;
  let heightAssignCount = 0;
  let _cw = 0;
  let _ch = 0;
  const { ctx, stats } = createMockCtx();
  const mockCanvas = {
    get width() { return _cw; },
    set width(v) { widthAssignCount++; _cw = v; },
    get height() { return _ch; },
    set height(v) { heightAssignCount++; _ch = v; },
    getContext(kind) { return kind === '2d' ? ctx : null; }
  };

  let rafSeq = 1;
  const rafQueue = new Map();
  let fakeNow = 1000;
  const consoleErrors = [];

  const sandbox = {
    window: {},
    devicePixelRatio: 3, // Real iPhone 3x Retina
    navigator: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1' },
    performance: { now: () => fakeNow },
    requestAnimationFrame: (fn) => { const id = rafSeq++; rafQueue.set(id, fn); return id; },
    cancelAnimationFrame: (id) => { rafQueue.delete(id); },
    console: {
      error: (...args) => consoleErrors.push(args.join(' ')),
      log: console.log
    },
    Math, Number, Array, Map, Set, Object, Date
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'public/tableRenderer.js' });

  const Renderer = sandbox.window.HoldemTableRenderer;
  const VISUAL_SLOTS = sandbox.window.HOLDEM_VISUAL_SLOTS;
  assert(typeof Renderer === 'function', 'HoldemTableRenderer must export onto window');

  const renderer = new Renderer(mockCanvas);
  renderer.start();

  // Verify iOS DPR cap (1.5x -> 1920x1020) & synchronous first paint
  assert.strictEqual(renderer.dpr, 1.5, 'iOS Safari DPR must be safely capped to 1.5');
  assert.strictEqual(mockCanvas.width, 1920, 'iOS Canvas width must be 1920');
  assert.strictEqual(mockCanvas.height, 1020, 'iOS Canvas height must be 1020');
  assert.strictEqual(widthAssignCount, 1, 'Initial resize sets canvas.width once');
  assert(stats.ellipseCalls >= 10 && stats.fillCalls >= 20, 'First frame must draw table & eggplant dealer immediately');

  // Verify repeated visualViewport resize/scroll calls DO NOT wipe/reallocate Canvas!
  for (let i = 0; i < 10; i++) renderer.resize();
  assert.strictEqual(widthAssignCount, 1, 'Redundant resize() calls must NEVER reassign/wipe canvas.width');
  assert.strictEqual(heightAssignCount, 1, 'Redundant resize() calls must NEVER reassign/wipe canvas.height');

  // Verify pauseLoop -> ensureRunning() recovery (the exact V3.4 blank-canvas bug!)
  renderer.pauseLoop();
  assert.strictEqual(renderer.running, false, 'pauseLoop must pause RAF');
  renderer.ensureRunning();
  assert.strictEqual(renderer.running, true, 'ensureRunning must revive paused RAF loop');
  assert(renderer.rafId !== null, 'ensureRunning must schedule live RAF');

  // Feed full 9-Max table state with pot + 9 players + animations + 4-phase dual-color Pro Zipper Riffle
  const players9 = Array.from({ length: 9 }, (_, id) => ({
    id,
    name: id === 0 ? 'Hero' : `AI-${id}`,
    chips: 100000 - id * 3500,
    eliminated: false
  }));
  const seatMap = new Map(players9.map((p, idx) => [p.id, VISUAL_SLOTS[idx]]));
  renderer.updateState({ pot: 12400, turnIdx: 0, players: players9 }, seatMap);
  renderer.setBurnCount(2);
  renderer.triggerDealerTap();
  renderer.triggerBurnCard(2);
  renderer.triggerDealCommunity([0, 1, 2]);
  renderer.triggerBetChips(0, 2400);
  renderer.triggerHeroRiffle();

  // Step through all 4 riffle phases + drag preview
  for (const dt of [120, 380, 680, 960, 1180, 1400]) {
    fakeNow = 1000 + dt;
    renderer.renderFrame(fakeNow);
  }
  assert.strictEqual(renderer.riffle.interleaved, true, 'Completed Pro Zipper Riffle must set interleaved=true');

  renderer.setHeroRiffleDrag(0.5);
  renderer.renderFrame(fakeNow + 16);
  renderer.setHeroRiffleDrag(0.9);
  renderer.renderFrame(fakeNow + 32);
  renderer.releaseHeroRiffleDrag();
  renderer.renderFrame(fakeNow + 260);

  assert.strictEqual(stats.saveDepth, 0, `Unbalanced ctx.save/restore depth: ${stats.saveDepth}`);
  assert.strictEqual(stats.nanArgs.length, 0, `Found NaN Canvas args: ${stats.nanArgs.slice(0, 5).join(', ')}`);
  assert.strictEqual(consoleErrors.length, 0, `Expected 0 console errors during full 9-Max + Riffle frames, got: ${consoleErrors.join('; ')}`);
  assert(stats.rotateCalls > 0, 'Phase 2/3 zipper riffle must exercise chip tilt rotations');
  console.log(`  PASS 9-Max iPhone 3x (capped 1.5x 1920x1020) rendered cleanly: ${stats.ellipseCalls} ellipses, ${stats.fillCalls} fills, 0 NaN, 0 errors, non-destructive resize verified`);

  // Verify 4-sublayer Fault Isolation: break drawHeroInteractiveChips and assert table/dealer/pot/other seats STILL render!
  const origHeroDraw = renderer.drawHeroInteractiveChips;
  renderer.drawHeroInteractiveChips = () => { throw new Error('Simulated Hero Riffle Fault'); };
  const ellipsesBefore = stats.ellipseCalls;
  const fillsBefore = stats.fillCalls;
  renderer.renderFrame(fakeNow + 400);
  assert(stats.ellipseCalls - ellipsesBefore > 40, 'Even if Hero Riffle throws, table + dealer + pot + 8 opponents MUST still render!');
  assert(stats.fillCalls - fillsBefore > 60, 'Isolated sublayers must keep painting');
  assert.strictEqual(stats.saveDepth, 0, 'save/restore stack must remain balanced even after isolated sublayer error');
  assert(consoleErrors.some(e => e.includes('Simulated Hero Riffle Fault')), 'Isolated error must log to console.error');
  renderer.drawHeroInteractiveChips = origHeroDraw;
  console.log('  PASS 4-Sublayer Fault Isolation verified (injected Hero chip fault did NOT blank table/dealer/other seats)');

  console.log('\n=== 2. Server Anti-Cache & Asset Version Consistency Verification ===');
  const { server, wss, rooms } = createAppServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const htmlRes = await httpGet(`http://127.0.0.1:${port}/`);
    assert.strictEqual(htmlRes.status, 200);
    assert(String(htmlRes.headers['cache-control']).includes('no-cache'), 'index.html must return no-cache');
    assert(/\/public\/styles\.css\?v=[a-zA-Z0-9._-]+/.test(htmlRes.body), 'index.html must version styles.css');
    assert(/\/public\/roster\.js\?v=[a-zA-Z0-9._-]+/.test(htmlRes.body), 'index.html must version roster.js');
    assert(/\/public\/avatars\.js\?v=[a-zA-Z0-9._-]+/.test(htmlRes.body), 'index.html must version avatars.js');
    assert(/\/public\/tableRenderer\.js\?v=[a-zA-Z0-9._-]+/.test(htmlRes.body), 'index.html must version tableRenderer.js');
    assert(/\/public\/app\.js\?v=[a-zA-Z0-9._-]+/.test(htmlRes.body), 'index.html must version app.js');

    for (const asset of ['/public/styles.css', '/public/roster.js', '/public/avatars.js', '/public/tableRenderer.js', '/public/app.js', '/public/audio.js']) {
      const r = await httpGet(`http://127.0.0.1:${port}${asset}?v=check`);
      assert.strictEqual(r.status, 200, `${asset} must return 200`);
      const cc = String(r.headers['cache-control'] || '');
      assert(cc.includes('no-cache') && cc.includes('must-revalidate'), `${asset} Cache-Control must be no-cache, must-revalidate (got: ${cc})`);
    }
    console.log('  PASS index.html + public/*.js + public/*.css all serve Cache-Control: no-cache, must-revalidate & ?v=... version tags');
  } finally {
    for (const r of rooms.values()) r.clearTimers(true);
    rooms.clear();
    wss.close();
    await new Promise((r) => server.close(r));
  }

  console.log('\n✅ ALL CANVAS RENDERING, iOS 90° SAFETY, FAULT ISOLATION & ANTI-CACHE CHECKS PASSED!\n');
}

run().catch((err) => {
  console.error('❌ CANVAS VERIFICATION FAILED:', err);
  process.exit(1);
});

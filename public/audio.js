(function (global) {
  'use strict';

  /**
   * Pure Web Audio API Ceramic Poker Chip & Table Sound Engine (Zero external MP3 bloat).
   * Synthesizes realistic high-frequency ceramic clinks, card flicks, fold slides,
   * felt check taps, dice tumbles, and win chimes.
   */
  const STORAGE_KEY = 'holdem_v3_muted';
  let ctx = null;
  let noiseBuf = null;
  let muted = false;
  let suspendedByBg = false;

  try {
    muted = localStorage.getItem(STORAGE_KEY) === '1';
  } catch (_) {}

  function ensureCtx() {
    if (muted || suspendedByBg) return null;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return null;
    const AC = global.AudioContext || global.webkitAudioContext;
    if (!AC) return null;
    if (!ctx) ctx = new AC();
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    if (!noiseBuf && ctx) {
      const len = Math.floor(ctx.sampleRate * 0.35);
      noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    }
    return ctx;
  }

  // Single authentic ceramic casino chip click (bright glassy multi-modal ring + crisp impulse)
  function playSingleCeramicClick(ac, startTime, gainScale = 1.0, pitchJitter = 1.0) {
    const t = Math.max(ac.currentTime, startTime);

    // 1. Sharp transient impact (ceramic-on-ceramic strike)
    if (noiseBuf) {
      const src = ac.createBufferSource();
      src.buffer = noiseBuf;
      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(5200 * pitchJitter, t);
      bp.Q.setValueAtTime(3.2, t);

      const g = ac.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.22 * gainScale, t + 0.0018);
      g.gain.exponentialRampToValueAtTime(0.0008, t + 0.022);

      src.connect(bp).connect(g).connect(ac.destination);
      src.start(t);
      src.stop(t + 0.028);
    }

    // 2. Three inharmonic high-Q ceramic resonant modes (authentic clay/ceramic "clink")
    const modes = [
      { f: 2920 * pitchJitter, dur: 0.036, amp: 0.11 },
      { f: 4780 * pitchJitter, dur: 0.045, amp: 0.14 },
      { f: 7420 * pitchJitter, dur: 0.032, amp: 0.09 }
    ];
    for (const m of modes) {
      const osc = ac.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(m.f, t);
      osc.frequency.exponentialRampToValueAtTime(m.f * 0.96, t + m.dur);

      const g = ac.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(m.amp * gainScale, t + 0.0015);
      g.gain.exponentialRampToValueAtTime(0.0005, t + m.dur);

      osc.connect(g).connect(ac.destination);
      osc.start(t);
      osc.stop(t + m.dur + 0.005);
    }
  }

  function playFeltSlide(ac, startTime, duration = 0.14, freqFrom = 900, freqTo = 340, gainPeak = 0.10) {
    if (!noiseBuf) return;
    const t = Math.max(ac.currentTime, startTime);
    const src = ac.createBufferSource();
    src.buffer = noiseBuf;
    const flt = ac.createBiquadFilter();
    flt.type = 'bandpass';
    flt.frequency.setValueAtTime(freqFrom, t);
    flt.frequency.exponentialRampToValueAtTime(freqTo, t + duration);
    flt.Q.setValueAtTime(1.4, t);

    const g = ac.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gainPeak, t + duration * 0.25);
    g.gain.exponentialRampToValueAtTime(0.0006, t + duration);

    src.connect(flt).connect(g).connect(ac.destination);
    src.start(t);
    src.stop(t + duration + 0.01);
  }

  const SoundEngine = {
    isMuted() { return muted; },
    setMuted(val) {
      muted = !!val;
      try { localStorage.setItem(STORAGE_KEY, muted ? '1' : '0'); } catch (_) {}
      return muted;
    },
    toggleMute() {
      return this.setMuted(!muted);
    },
    unlock() {
      suspendedByBg = false;
      ensureCtx();
    },
    suspend() {
      suspendedByBg = true;
      if (ctx && ctx.state === 'running') {
        ctx.suspend().catch(() => {});
      }
    },
    resume() {
      suspendedByBg = false;
      if (!muted && ctx && ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
    },

    // Small bet / call: 1-2 crisp ceramic taps
    chipSmall() {
      const ac = ensureCtx();
      if (!ac) return;
      const now = ac.currentTime;
      playSingleCeramicClick(ac, now, 0.85, 0.98 + Math.random() * 0.06);
      playSingleCeramicClick(ac, now + 0.044, 0.62, 1.04 + Math.random() * 0.06);
    },

    // Medium/Large bet: 4-5 stacked ceramic cascade clinks
    chipMedium() {
      const ac = ensureCtx();
      if (!ac) return;
      const now = ac.currentTime;
      playFeltSlide(ac, now, 0.11, 1200, 520, 0.06);
      const offsets = [0.01, 0.048, 0.088, 0.125, 0.168];
      offsets.forEach((dt, idx) => {
        const j = 0.94 + Math.random() * 0.14;
        const amp = 0.72 + (idx === 0 || idx === 3 ? 0.22 : 0);
        playSingleCeramicClick(ac, now + dt, amp, j);
      });
    },

    // All-in stack shove: felt push swoosh + rich rapid ceramic cascade
    chipAllIn() {
      const ac = ensureCtx();
      if (!ac) return;
      const now = ac.currentTime;
      playFeltSlide(ac, now, 0.28, 1100, 380, 0.14);
      for (let i = 0; i < 11; i++) {
        const dt = 0.02 + i * 0.026 + Math.random() * 0.012;
        const amp = Math.max(0.35, 0.95 - i * 0.045);
        playSingleCeramicClick(ac, now + dt, amp, 0.90 + Math.random() * 0.22);
      }
    },

    // Authentic 10-chip Pro Riffle ceramic audio: split tap -> alternating interleave cascade -> settle clink
    chipRiffleSplit() {
      const ac = ensureCtx();
      if (!ac) return;
      const now = ac.currentTime;
      playSingleCeramicClick(ac, now + 0.02, 0.72, 0.94);
      playSingleCeramicClick(ac, now + 0.11, 0.65, 1.06);
    },

    chipRiffleInterleave() {
      const ac = ensureCtx();
      if (!ac) return;
      const now = ac.currentTime;
      // 10-beat crisp alternating ceramic zipper cascade (L1, R1, L2, R2, L3, R3, L4, R4, L5, R5)
      for (let idx = 0; idx < 10; idx++) {
        const dt = 0.04 + idx * 0.042;
        const pitch = 0.90 + (idx % 2 === 0 ? 0.0 : 0.09) + idx * 0.016;
        playSingleCeramicClick(ac, now + dt, 0.84, pitch);
      }
      // Phase 4: crisp downward square-up "啪" ceramic slam settle
      playSingleCeramicClick(ac, now + 0.58, 1.05, 0.82);
      playSingleCeramicClick(ac, now + 0.605, 0.72, 0.96);
    },

    chipRiffleFull() {
      const ac = ensureCtx();
      if (!ac) return;
      const now = ac.currentTime;
      // Phase 1: crisp single split tap as top 5 slide cleanly beside bottom 5
      playFeltSlide(ac, now + 0.02, 0.14, 1600, 720, 0.07);
      playSingleCeramicClick(ac, now + 0.11, 0.78, 0.96);
      playSingleCeramicClick(ac, now + 0.24, 0.68, 1.06);
      // Phase 3: 10-beat rapid alternating Pro Zipper Riffle cascade ("哒-哒-哒-哒-哒")
      for (let idx = 0; idx < 10; idx++) {
        const dt = 0.50 + idx * 0.042;
        const pitch = 0.90 + (idx % 2 === 0 ? 0.0 : 0.09) + idx * 0.016;
        playSingleCeramicClick(ac, now + dt, 0.85, pitch);
      }
      // Phase 4: crisp unified 10-chip tower square-up "啪" settle clink
      playSingleCeramicClick(ac, now + 1.07, 1.06, 0.82);
      playSingleCeramicClick(ac, now + 1.095, 0.74, 0.96);
    },

    // Smart chip sound based on bet amount relative to pot/bb
    playBet(amount, pot, isAllIn) {
      if (isAllIn) return this.chipAllIn();
      const ratio = amount / Math.max(1, pot || 200);
      if (ratio >= 0.45) return this.chipMedium();
      return this.chipSmall();
    },

    // Pot sweep + warm bright victory chime
    potWin() {
      const ac = ensureCtx();
      if (!ac) return;
      const now = ac.currentTime;
      playFeltSlide(ac, now, 0.22, 950, 420, 0.09);
      for (let i = 0; i < 6; i++) {
        playSingleCeramicClick(ac, now + 0.03 + i * 0.038, 0.65, 0.96 + i * 0.025);
      }
      // Gentle bright triad chord
      [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
        const osc = ac.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + 0.06 + i * 0.045);
        const g = ac.createGain();
        g.gain.setValueAtTime(0.0001, now + 0.06 + i * 0.045);
        g.gain.linearRampToValueAtTime(0.07, now + 0.08 + i * 0.045);
        g.gain.exponentialRampToValueAtTime(0.0005, now + 0.45 + i * 0.045);
        osc.connect(g).connect(ac.destination);
        osc.start(now + 0.06 + i * 0.045);
        osc.stop(now + 0.48 + i * 0.045);
      });
    },

    // Crisp card deal flick
    dealCard(delaySec = 0) {
      const ac = ensureCtx();
      if (!ac) return;
      const t = ac.currentTime + delaySec;
      playFeltSlide(ac, t, 0.065, 2800, 1100, 0.11);
    },

    // Official casino Dealer Tap on padded velvet felt before burning (warm muted low thump, NOT sharp!)
    dealerTap() {
      const ac = ensureCtx();
      if (!ac) return;
      const now = ac.currentTime;
      [0, 0.115].forEach((dt, idx) => {
        const t = now + dt;
        const osc = ac.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(idx === 0 ? 148 : 138, t);
        osc.frequency.exponentialRampToValueAtTime(56, t + 0.068);
        const lp = ac.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(280, t);
        const g = ac.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(idx === 0 ? 0.26 : 0.21, t + 0.005);
        g.gain.exponentialRampToValueAtTime(0.0008, t + 0.075);
        osc.connect(lp).connect(g).connect(ac.destination);
        osc.start(t);
        osc.stop(t + 0.082);
        // Subtle soft felt knuckle contact brush
        playFeltSlide(ac, t, 0.035, 650, 260, 0.045);
      });
    },

    // Burn Card slide across felt into dealer muck pile
    burnCard(delaySec = 0) {
      const ac = ensureCtx();
      if (!ac) return;
      const t = ac.currentTime + delaySec;
      playFeltSlide(ac, t, 0.11, 1850, 620, 0.095);
    },

    // All-in runout card flip snap (river adds a clean resonant shimmer)
    cardRevealFlip(isRiver = false) {
      const ac = ensureCtx();
      if (!ac) return;
      const now = ac.currentTime;
      playFeltSlide(ac, now, 0.075, 3200, 1300, 0.13);
      const osc = ac.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(isRiver ? 620 : 440, now);
      osc.frequency.exponentialRampToValueAtTime(isRiver ? 880 : 320, now + (isRiver ? 0.22 : 0.07));
      const g = ac.createGain();
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(isRiver ? 0.09 : 0.055, now + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0006, now + (isRiver ? 0.26 : 0.08));
      osc.connect(g).connect(ac.destination);
      osc.start(now);
      osc.stop(now + (isRiver ? 0.28 : 0.09));
    },

    // Subtle restrained low heartbeat pulse during the 1000ms All-in runout pause
    allinHeartbeat() {
      const ac = ensureCtx();
      if (!ac) return;
      const now = ac.currentTime;
      [0, 0.22].forEach((dt, idx) => {
        const t = now + dt;
        const osc = ac.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(idx === 0 ? 74 : 62, t);
        osc.frequency.exponentialRampToValueAtTime(38, t + 0.13);
        const g = ac.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(idx === 0 ? 0.14 : 0.095, t + 0.014);
        g.gain.exponentialRampToValueAtTime(0.0006, t + 0.15);
        osc.connect(g).connect(ac.destination);
        osc.start(t);
        osc.stop(t + 0.16);
      });
    },

    // Dramatic river showdown reveal chord
    riverShowdownSting() {
      const ac = ensureCtx();
      if (!ac) return;
      const now = ac.currentTime;
      [392.0, 523.25, 659.25].forEach((f, i) => {
        const osc = ac.createOscillator();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(f, now + i * 0.03);
        const g = ac.createGain();
        g.gain.setValueAtTime(0.0001, now + i * 0.03);
        g.gain.linearRampToValueAtTime(0.065, now + 0.025 + i * 0.03);
        g.gain.exponentialRampToValueAtTime(0.0006, now + 0.42 + i * 0.03);
        osc.connect(g).connect(ac.destination);
        osc.start(now + i * 0.03);
        osc.stop(now + 0.45 + i * 0.03);
      });
    },

    // Electric bright suckout / massive equity swing chime!
    allinSuckout() {
      const ac = ensureCtx();
      if (!ac) return;
      const now = ac.currentTime;
      [587.33, 739.99, 880.0, 1174.66].forEach((f, i) => {
        const t = now + i * 0.055;
        const osc = ac.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(f, t);
        const g = ac.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.095, t + 0.012);
        g.gain.exponentialRampToValueAtTime(0.0005, t + 0.36);
        osc.connect(g).connect(ac.destination);
        osc.start(t);
        osc.stop(t + 0.38);
      });
    },

    // Fold card whoosh slide
    foldCard() {
      const ac = ensureCtx();
      if (!ac) return;
      playFeltSlide(ac, ac.currentTime, 0.16, 1300, 320, 0.12);
    },

    // Authentic double-tap on padded poker table for Check
    checkTap() {
      const ac = ensureCtx();
      if (!ac) return;
      const now = ac.currentTime;
      [0, 0.095].forEach((dt) => {
        const t = now + dt;
        const osc = ac.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(190, t);
        osc.frequency.exponentialRampToValueAtTime(72, t + 0.055);
        const g = ac.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.24, t + 0.004);
        g.gain.exponentialRampToValueAtTime(0.0008, t + 0.06);
        osc.connect(g).connect(ac.destination);
        osc.start(t);
        osc.stop(t + 0.065);
      });
    },

    // Dice roll clatter for 10-round 3-Dice revive mission
    diceRoll() {
      const ac = ensureCtx();
      if (!ac) return;
      const now = ac.currentTime;
      for (let i = 0; i < 8; i++) {
        const t = now + i * 0.062 + Math.random() * 0.015;
        const osc = ac.createOscillator();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(980 + Math.random() * 640, t);
        osc.frequency.exponentialRampToValueAtTime(340, t + 0.03);
        const g = ac.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.11 * (1 - i * 0.06), t + 0.003);
        g.gain.exponentialRampToValueAtTime(0.0005, t + 0.032);
        osc.connect(g).connect(ac.destination);
        osc.start(t);
        osc.stop(t + 0.038);
      }
    },

    diceResult(won) {
      const ac = ensureCtx();
      if (!ac) return;
      const now = ac.currentTime;
      const notes = won ? [587.33, 880] : [311.13, 233.08];
      notes.forEach((f, i) => {
        const t = now + i * 0.09;
        const osc = ac.createOscillator();
        osc.type = won ? 'sine' : 'triangle';
        osc.frequency.setValueAtTime(f, t);
        const g = ac.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.11, t + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0005, t + 0.22);
        osc.connect(g).connect(ac.destination);
        osc.start(t);
        osc.stop(t + 0.24);
      });
    }
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = SoundEngine;
  } else {
    global.HoldemAudio = SoundEngine;
  }
})(typeof window !== 'undefined' ? window : globalThis);

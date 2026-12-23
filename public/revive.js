(function (global) {
  'use strict';

  /**
   * Dedicated Normal Cash Hold'em Revive Mission:
   * "复活任务：10 次三骰子猜大小"
   *
   * Rules:
   *  - Triggered ONLY in Normal Cash Hold'em when Hero's chips <= 0 (NEVER in MTT!).
   *  - 10 rounds of 3-Dice Big/Small:
   *      Small = 3..10 | Big = 11..18 (strict partition, zero deadlocks!)
   *  - Each correct guess earns +10,000 revive chips (max 100,000).
   *  - After 10 rounds:
   *      If earned > 0: click "领取筹码并复活" to inject earned chips & resume immediately.
   *      If earned === 0 (extreme edge case): offers "重新挑战 10 局" OR "保底 10,000 立即复活".
   */
  const TOTAL_ROUNDS = 10;
  const REWARD_PER_WIN = 10000;
  const FALLBACK_MIN_CHIPS = 10000;

  const PIP_COORDS = {
    1: [[50, 50]],
    2: [[28, 28], [72, 72]],
    3: [[28, 28], [50, 50], [72, 72]],
    4: [[28, 28], [72, 28], [28, 72], [72, 72]],
    5: [[28, 28], [72, 28], [50, 50], [28, 72], [72, 72]],
    6: [[28, 24], [72, 24], [28, 50], [72, 50], [28, 76], [72, 76]]
  };

  function dieSvg(val) {
    const pips = PIP_COORDS[val] || PIP_COORDS[1];
    const isRed = val === 1 || val === 4;
    const fill = isRed ? '#dc2626' : '#1e293b';
    const r = val === 1 ? 11 : 7.5;
    const dots = pips.map(([cx, cy]) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" />`).join('');
    return `
      <svg viewBox="0 0 100 100" class="revive-die-svg" aria-label="骰子 ${val}">
        <defs>
          <linearGradient id="dieBg_${val}" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#ffffff"/>
            <stop offset="72%" stop-color="#f1f5f9"/>
            <stop offset="100%" stop-color="#cbd5e1"/>
          </linearGradient>
        </defs>
        <rect x="4" y="4" width="92" height="92" rx="18" fill="url(#dieBg_${val})" stroke="#94a3b8" stroke-width="3"/>
        <rect x="10" y="10" width="80" height="80" rx="13" fill="none" stroke="rgba(255,255,255,0.85)" stroke-width="2"/>
        ${dots}
      </svg>
    `;
  }

  class CashReviveController {
    constructor() {
      this.active = false;
      this.rolling = false;
      this.round = 0;
      this.wins = 0;
      this.earned = 0;
      this.history = [];
      this.dice = [3, 4, 5];
      this.onComplete = null;
      this.onDismiss = null;
      this.modalEl = null;
      this.rollTimer = null;
    }

    ensureDom() {
      if (this.modalEl) return this.modalEl;
      const el = document.createElement('div');
      el.id = 'cash-revive-modal';
      el.className = 'modal-backdrop hidden';
      el.innerHTML = `
        <div class="revive-card" role="dialog" aria-modal="true" aria-labelledby="revive-title">
          <div class="revive-head">
            <div>
              <div class="revive-kicker">正常德州专属复活任务</div>
              <h2 id="revive-title" class="revive-title">🎲 10 次三骰子猜大小</h2>
            </div>
            <button type="button" id="revive-minimize-btn" class="revive-close-btn" title="稍后继续">✕</button>
          </div>

          <div class="revive-progress-bar-wrap">
            <div class="revive-progress-meta">
              <span id="revive-progress-text">第 1 / 10 局 · 猜中 0 次</span>
              <span id="revive-earned-text" class="revive-earned-pill">已累计复活筹码：0</span>
            </div>
            <div class="revive-track"><div id="revive-track-fill" class="revive-track-fill" style="width:0%"></div></div>
            <div id="revive-dots" class="revive-dots"></div>
          </div>

          <div class="revive-dice-stage">
            <div id="revive-dice-row" class="revive-dice-row">
              <div class="revive-die" id="revive-die-0">${dieSvg(3)}</div>
              <div class="revive-die" id="revive-die-1">${dieSvg(4)}</div>
              <div class="revive-die" id="revive-die-2">${dieSvg(5)}</div>
            </div>
            <div id="revive-sum-badge" class="revive-sum-badge">规则：3–10 点为【小】，11–18 点为【大】，每猜对 1 局 +10,000 筹码</div>
          </div>

          <div id="revive-guess-actions" class="revive-guess-actions">
            <button type="button" id="revive-btn-small" class="revive-pick-btn small">
              <span class="pick-main">猜 小</span>
              <span class="pick-sub">总点数 3 – 10</span>
            </button>
            <button type="button" id="revive-btn-big" class="revive-pick-btn big">
              <span class="pick-main">猜 大</span>
              <span class="pick-sub">总点数 11 – 18</span>
            </button>
          </div>

          <div id="revive-finish-actions" class="revive-finish-actions hidden">
            <button type="button" id="revive-btn-claim" class="revive-claim-btn">领取筹码并复活</button>
            <button type="button" id="revive-btn-retry" class="revive-retry-btn hidden">重新挑战 10 局</button>
            <button type="button" id="revive-btn-guarantee" class="revive-guarantee-btn hidden">领取保底 10,000 筹码复活</button>
          </div>
        </div>
      `;
      const mount = document.getElementById('revive-modal-mount') || document.body;
      mount.appendChild(el);
      this.modalEl = el;

      el.querySelector('#revive-btn-small').addEventListener('click', () => this.playRound('small'));
      el.querySelector('#revive-btn-big').addEventListener('click', () => this.playRound('big'));
      el.querySelector('#revive-btn-claim').addEventListener('click', () => this.claim(this.earned));
      el.querySelector('#revive-btn-retry').addEventListener('click', () => this.resetMission());
      el.querySelector('#revive-btn-guarantee').addEventListener('click', () => this.claim(FALLBACK_MIN_CHIPS));
      el.querySelector('#revive-minimize-btn').addEventListener('click', () => this.minimize());

      return el;
    }

    open(onComplete, onDismiss) {
      this.ensureDom();
      this.onComplete = onComplete;
      this.onDismiss = onDismiss;
      if (!this.active) {
        this.resetMission();
      }
      this.active = true;
      this.modalEl.classList.remove('hidden');
      this.render();
    }

    minimize() {
      if (this.modalEl) this.modalEl.classList.add('hidden');
      if (typeof this.onDismiss === 'function') this.onDismiss();
    }

    closeHard() {
      if (this.rollTimer) { clearInterval(this.rollTimer); this.rollTimer = null; }
      this.active = false;
      this.rolling = false;
      if (this.modalEl) this.modalEl.classList.add('hidden');
    }

    resetMission() {
      if (this.rollTimer) { clearInterval(this.rollTimer); this.rollTimer = null; }
      this.rolling = false;
      this.round = 0;
      this.wins = 0;
      this.earned = 0;
      this.history = [];
      this.dice = [2, 4, 6];
      this.render('规则：3–10 点为【小】，11–18 点为【大】，每猜对 1 局 +10,000 筹码', 'neutral');
    }

    playRound(guess) {
      if (this.rolling || this.round >= TOTAL_ROUNDS) return;
      this.rolling = true;
      if (global.HoldemAudio) global.HoldemAudio.diceRoll();

      const diceEls = [0, 1, 2].map(i => this.modalEl.querySelector(`#revive-die-${i}`));
      diceEls.forEach(d => d.classList.add('rolling'));
      this.setGuessDisabled(true);

      let ticks = 0;
      this.rollTimer = setInterval(() => {
        ticks++;
        const tmp = [1, 2, 3].map(() => 1 + Math.floor(Math.random() * 6));
        diceEls.forEach((el, idx) => { el.innerHTML = dieSvg(tmp[idx]); });
        if (ticks >= 8) {
          clearInterval(this.rollTimer);
          this.rollTimer = null;
          this.resolveRound(guess, diceEls);
        }
      }, 65);
    }

    resolveRound(guess, diceEls) {
      const d1 = 1 + Math.floor(Math.random() * 6);
      const d2 = 1 + Math.floor(Math.random() * 6);
      const d3 = 1 + Math.floor(Math.random() * 6);
      this.dice = [d1, d2, d3];
      diceEls.forEach((el, idx) => {
        el.classList.remove('rolling');
        el.innerHTML = dieSvg(this.dice[idx]);
      });

      const sum = d1 + d2 + d3;
      const actual = sum <= 10 ? 'small' : 'big';
      const won = guess === actual;

      this.round++;
      if (won) {
        this.wins++;
        this.earned += REWARD_PER_WIN;
      }
      this.history.push({ round: this.round, sum, actual, won });
      this.rolling = false;

      if (global.HoldemAudio) global.HoldemAudio.diceResult(won);

      const actualCn = actual === 'small' ? '小' : '大';
      const msg = won
        ? `🎉 第 ${this.round}/10 局开出 ${d1}+${d2}+${d3} = ${sum} 点（${actualCn}）· 猜中！+10,000 筹码`
        : `💨 第 ${this.round}/10 局开出 ${d1}+${d2}+${d3} = ${sum} 点（${actualCn}）· 未猜中，继续加油`;
      this.render(msg, won ? 'win' : 'miss');
    }

    setGuessDisabled(disabled) {
      if (!this.modalEl) return;
      this.modalEl.querySelector('#revive-btn-small').disabled = disabled;
      this.modalEl.querySelector('#revive-btn-big').disabled = disabled;
    }

    render(statusMsg, statusTone = 'neutral') {
      if (!this.modalEl) return;
      const done = this.round >= TOTAL_ROUNDS;
      const dispRound = Math.min(TOTAL_ROUNDS, this.round + (done ? 0 : 1));
      this.modalEl.querySelector('#revive-progress-text').textContent =
        done ? `已完成 10 / 10 局 · 共猜中 ${this.wins} 次` : `第 ${dispRound} / 10 局 · 已猜中 ${this.wins} 次`;
      this.modalEl.querySelector('#revive-earned-text').textContent =
        `已累计复活筹码：${this.earned.toLocaleString()}`;
      this.modalEl.querySelector('#revive-track-fill').style.width = `${(this.round / TOTAL_ROUNDS) * 100}%`;

      const dotsHtml = Array.from({ length: TOTAL_ROUNDS }, (_, i) => {
        const h = this.history[i];
        if (!h) return `<span class="revive-dot pending">${i + 1}</span>`;
        return `<span class="revive-dot ${h.won ? 'won' : 'miss'}" title="第${h.round}局:${h.sum}点">${h.sum}</span>`;
      }).join('');
      this.modalEl.querySelector('#revive-dots').innerHTML = dotsHtml;

      if (statusMsg) {
        const badge = this.modalEl.querySelector('#revive-sum-badge');
        badge.textContent = statusMsg;
        badge.className = `revive-sum-badge ${statusTone}`;
      }

      const guessBox = this.modalEl.querySelector('#revive-guess-actions');
      const finishBox = this.modalEl.querySelector('#revive-finish-actions');
      const claimBtn = this.modalEl.querySelector('#revive-btn-claim');
      const retryBtn = this.modalEl.querySelector('#revive-btn-retry');
      const guarBtn = this.modalEl.querySelector('#revive-btn-guarantee');

      if (!done) {
        guessBox.classList.remove('hidden');
        finishBox.classList.add('hidden');
        this.setGuessDisabled(this.rolling);
      } else {
        guessBox.classList.add('hidden');
        finishBox.classList.remove('hidden');
        if (this.earned > 0) {
          claimBtn.classList.remove('hidden');
          claimBtn.textContent = `🎉 领取 ${this.earned.toLocaleString()} 筹码并立即复活`;
          retryBtn.classList.add('hidden');
          guarBtn.classList.add('hidden');
        } else {
          // Extreme 0/10 safety net: NEVER dead-end!
          claimBtn.classList.add('hidden');
          retryBtn.classList.remove('hidden');
          guarBtn.classList.remove('hidden');
        }
      }
    }

    claim(amount) {
      const grant = Math.max(FALLBACK_MIN_CHIPS, Math.min(TOTAL_ROUNDS * REWARD_PER_WIN, Math.floor(amount || FALLBACK_MIN_CHIPS)));
      const cb = this.onComplete;
      this.closeHard();
      if (global.HoldemAudio) global.HoldemAudio.potWin();
      if (typeof cb === 'function') cb(grant);
    }
  }

  // Pure logic helper exported for Node unit tests
  function simulateReviveRound(d1, d2, d3, guess) {
    const sum = d1 + d2 + d3;
    const actual = sum <= 10 ? 'small' : 'big';
    const won = guess === actual;
    return { sum, actual, won, reward: won ? REWARD_PER_WIN : 0 };
  }

  const instance = typeof document !== 'undefined' ? new CashReviveController() : null;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { CashReviveController, simulateReviveRound, TOTAL_ROUNDS, REWARD_PER_WIN, FALLBACK_MIN_CHIPS };
  } else {
    global.HoldemRevive = instance;
  }
})(typeof window !== 'undefined' ? window : globalThis);

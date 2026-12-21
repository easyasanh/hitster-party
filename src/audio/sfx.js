// Lightweight Web Audio API sound effects (zero external assets required)

class SoundFX {
  constructor() {
    this.enabled = true;
    this.ctx = null;
  }

  _ensureCtx() {
    if (!this.enabled) return null;
    if (!this.ctx && typeof window !== 'undefined') {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) this.ctx = new AudioCtx();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  setEnabled(val) {
    this.enabled = Boolean(val);
  }

  _tone(freq, startOffset, duration, type = 'sine', volume = 0.16) {
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime + startOffset;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(volume, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  playCorrect() {
    this._tone(523.25, 0, 0.16, 'triangle', 0.18); // C5
    this._tone(659.25, 0.1, 0.18, 'triangle', 0.18); // E5
    this._tone(783.99, 0.2, 0.32, 'triangle', 0.2); // G5
  }

  playToken() {
    this._tone(659.25, 0, 0.12, 'sine', 0.18);
    this._tone(783.99, 0.09, 0.12, 'sine', 0.18);
    this._tone(1046.5, 0.18, 0.14, 'sine', 0.2);
    this._tone(1318.5, 0.28, 0.35, 'sine', 0.2);
  }

  playWrong() {
    this._tone(210, 0, 0.22, 'sawtooth', 0.12);
    this._tone(155, 0.18, 0.36, 'sawtooth', 0.13);
  }

  playStealBuzz() {
    this._tone(880, 0, 0.09, 'square', 0.11);
    this._tone(1174.66, 0.09, 0.22, 'square', 0.12);
  }

  playTick() {
    this._tone(640, 0, 0.06, 'sine', 0.09);
  }

  playWin() {
    const notes = [523.25, 659.25, 783.99, 1046.5, 783.99, 1046.5];
    const times = [0, 0.12, 0.24, 0.36, 0.52, 0.64];
    notes.forEach((n, i) => {
      this._tone(n, times[i], i === notes.length - 1 ? 0.6 : 0.16, 'triangle', 0.2);
    });
  }
}

export const sfx = new SoundFX();

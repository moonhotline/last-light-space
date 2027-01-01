// ZzFX - Zuper Zmall Zound Zynth (MIT License, Frank Force / KilledByAPixel)
// Integrated into LAST LIGHT for zero-asset procedural UI, scan, and warp SFX.

let sharedCtx = null;

function ensureContext() {
  if (typeof window === 'undefined') return null;
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedCtx) sharedCtx = new Ctor();
  if (sharedCtx.state === 'suspended') {
    sharedCtx.resume().catch(() => {});
  }
  return sharedCtx;
}

export function zzfxSamples(
  volume = 1,
  randomness = 0.05,
  frequency = 220,
  attack = 0,
  sustain = 0,
  release = 0.1,
  shape = 0,
  shapeCurve = 1,
  slide = 0,
  deltaSlide = 0,
  pitchJump = 0,
  pitchJumpTime = 0,
  repeatTime = 0,
  noise = 0,
  modulation = 0,
  bitCrush = 0,
  delay = 0,
  sustainVolume = 1,
  decay = 0,
  tremolo = 0,
  sampleRate = 44100,
) {
  const PI2 = Math.PI * 2;
  const sign = (v) => (v > 0 ? 1 : -1);
  let startSlide = (slide *= (500 * PI2) / sampleRate / sampleRate);
  let startFrequency = (frequency *= ((1 + randomness * 2 * Math.random() - randomness) * PI2) / sampleRate);
  const b = [];
  let t = 0;
  let tm = 0;
  let i = 0;
  let j = 1;
  let r = 0;
  let c = 0;
  let s = 0;

  attack = attack * sampleRate + 9;
  decay *= sampleRate;
  sustain *= sampleRate;
  release *= sampleRate;
  delay *= sampleRate;
  deltaSlide *= (500 * PI2) / sampleRate ** 3;
  modulation *= PI2 / sampleRate;
  pitchJump *= PI2 / sampleRate;
  pitchJumpTime *= sampleRate;
  repeatTime = (repeatTime * sampleRate) | 0;

  const length = (attack + decay + sustain + release + delay) | 0;
  for (; i < length; b[i++] = s) {
    if (!(++c % ((bitCrush * 100) | 0))) {
      s = shape
        ? shape > 1
          ? shape > 2
            ? shape > 3
              ? Math.sin((t % PI2) ** 3)
              : Math.max(Math.min(Math.tan(t), 1), -1)
            : 1 - (((((2 * t) / PI2) % 2) + 2) % 2)
          : 1 - 4 * Math.abs(Math.round(t / PI2) - t / PI2)
        : Math.sin(t);
      s =
        (repeatTime ? 1 - tremolo + tremolo * Math.sin((PI2 * i) / repeatTime) : 1) *
        sign(s) *
        Math.abs(s) ** shapeCurve *
        volume *
        0.3 *
        (i < attack
          ? i / attack
          : i < attack + decay
            ? 1 - ((i - attack) / decay) * (1 - sustainVolume)
            : i < attack + decay + sustain
              ? sustainVolume
              : i < length - delay
                ? ((length - i - delay) / release) * sustainVolume
                : 0);
      s = delay
        ? s / 2 + (delay > i ? 0 : (i < length - delay ? 1 : (length - i) / delay) * b[(i - delay) | 0] / 2)
        : s;
    }
    const f = (frequency += slide += deltaSlide) * Math.cos(modulation * tm++);
    t += f - f * noise * (1 - (((Math.sin(i) + 1) * 1e9) % 2));
    if (j && ++j > pitchJumpTime) {
      frequency += pitchJump;
      startFrequency += pitchJump;
      j = 0;
    }
    if (repeatTime && !(++r % repeatTime)) {
      frequency = startFrequency;
      slide = startSlide;
      j = j || 1;
    }
  }
  return new Float32Array(b);
}

export function zzfx(...params) {
  const ctx = ensureContext();
  if (!ctx) return null;
  const samples = zzfxSamples(...params);
  const buffer = ctx.createBuffer(1, samples.length, 44100);
  buffer.getChannelData(0).set(samples);
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(ctx.destination);
  source.start();
  return source;
}

export const ZZFX_PRESETS = Object.freeze({
  uiClick: [0.35, 0.02, 520, 0.005, 0.03, 0.06, 0, 1.1, 4, 0, 120, 0.02],
  shipSwitch: [0.42, 0.02, 340, 0.01, 0.06, 0.14, 1, 1.2, 6, 0, 180, 0.04],
  scanPing: [0.38, 0.01, 880, 0.01, 0.08, 0.22, 0, 0.9, -2, 0, 220, 0.05],
  warpJump: [0.5, 0.03, 180, 0.04, 0.18, 0.36, 0, 1.4, 14, 0.4, 240, 0.12, 0.04, 0.15],
});

export function playZzfxPreset(name) {
  const preset = ZZFX_PRESETS[name];
  if (!preset) return null;
  return zzfx(...preset);
}

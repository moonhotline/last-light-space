/**
 * Last Light - Planetary Dynamic Soundscape, Material Foley & Spatial Reverb Engine.
 *
 * Features:
 * - Procedural stereo pink-noise wind bed, visor raindrop micro-impulses, hearth campfire, and waterfall rush
 * - Six-material physical footstep foley synthesis (snow, ice, rock, timber, water, metal) with jitter
 * - Procedural stereo convolution reverb (ConvolverNode) using a synthetic impulse response
 * - Atmospheric-to-vacuum master low-pass sweep and 4-stem vertical adaptive music bus
 * - Opus-first audio asset resolver with automatic WAV fallback
 * - Fully safe in headless Node, SSR, and muted browser environments
 */

import {
  computeAcousticMix,
  type AcousticEnvironmentState,
  type AcousticMixTargets,
  type SurfaceMaterial,
} from "../shared/audio-acoustics";

let cachedOpusSupport: boolean | null = null;

function detectOpusSupport(): boolean {
  if (cachedOpusSupport !== null) return cachedOpusSupport;
  if (typeof document === "undefined") {
    cachedOpusSupport = false;
    return false;
  }
  try {
    const audio = document.createElement("audio");
    if (!audio || typeof audio.canPlayType !== "function") {
      cachedOpusSupport = false;
      return false;
    }
    const oggOpus = audio.canPlayType("audio/ogg; codecs=opus");
    const rawOpus = audio.canPlayType("audio/opus");
    cachedOpusSupport = oggOpus !== "" || rawOpus !== "";
    return cachedOpusSupport;
  } catch {
    cachedOpusSupport = false;
    return false;
  }
}

/**
 * Resolves a `.wav` audio URL to its compressed `.opus` counterpart when Opus playback
 * is supported by the runtime, falling back gracefully to the original `.wav` path.
 */
export function resolvePreferredAudioUrl(
  wavPath: string,
  forceOpusSupport?: boolean,
): string {
  const supportsOpus =
    forceOpusSupport !== undefined ? forceOpusSupport : detectOpusSupport();
  if (!supportsOpus) return wavPath;
  return wavPath.replace(/\.wav(?=$|[?#])/i, ".opus");
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Synthesizes a stereo exponentially-decaying reverb impulse response with
 * decorrelated early reflections and a diffuse late cavern/lab tail.
 */
export function createSyntheticReverbIR(
  ctx: BaseAudioContext,
  durationSec = 2.1,
  decay = 2.8,
): AudioBuffer {
  const sampleRate = ctx.sampleRate || 44100;
  const length = Math.max(128, Math.floor(sampleRate * durationSec));
  const buffer = ctx.createBuffer(2, length, sampleRate);
  const earlyTapsSec = [0.014, 0.027, 0.043, 0.061, 0.089];

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    const rand = mulberry32(ch === 0 ? 0x51a7c301 : 0x9b3e41f7);
    let lp = 0;
    const damp = 0.34;

    for (let i = 0; i < length; i++) {
      const t = i / length;
      const envelope = Math.pow(1 - t, decay);
      const white = rand() * 2 - 1;
      lp += damp * (white - lp);
      data[i] = lp * envelope * 0.42;
    }

    for (let tapIdx = 0; tapIdx < earlyTapsSec.length; tapIdx++) {
      const offset = Math.floor((earlyTapsSec[tapIdx] + ch * 0.0037) * sampleRate);
      if (offset > 0 && offset < length) {
        const amp = 0.32 / (tapIdx + 1);
        data[offset] += (tapIdx % 2 === 0 ? 1 : -1) * amp;
      }
    }
  }

  return buffer;
}

function createStereoPinkNoiseBuffer(ctx: BaseAudioContext, seconds = 4): AudioBuffer {
  const sampleRate = ctx.sampleRate || 44100;
  const length = Math.max(256, Math.floor(sampleRate * seconds));
  const buffer = ctx.createBuffer(2, length, sampleRate);

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    const rand = mulberry32(ch === 0 ? 0x1337a101 : 0x4242b202);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;

    for (let i = 0; i < length; i++) {
      const white = rand() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.969 * b2 + white * 0.153852;
      b3 = 0.8665 * b3 + white * 0.3104856;
      b4 = 0.55 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.016898;
      const sample = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
      b6 = white * 0.115926;
      data[i] = Math.max(-0.98, Math.min(0.98, sample));
    }

    // Crossfade tail into head for clickless looping
    const fadeLen = Math.min(1024, Math.floor(length / 8));
    for (let i = 0; i < fadeLen; i++) {
      const alpha = i / fadeLen;
      const tailIdx = length - fadeLen + i;
      data[i] = data[i] * alpha + data[tailIdx] * (1 - alpha);
    }
  }

  return buffer;
}

function createMonoWhiteNoiseBuffer(ctx: BaseAudioContext, seconds = 1): AudioBuffer {
  const sampleRate = ctx.sampleRate || 44100;
  const length = Math.max(256, Math.floor(sampleRate * seconds));
  const buffer = ctx.createBuffer(1, length, sampleRate);
  const data = buffer.getChannelData(0);
  const rand = mulberry32(0x7c5192e3);
  for (let i = 0; i < length; i++) {
    data[i] = rand() * 2 - 1;
  }
  return buffer;
}

interface MusicStemRig {
  gain: GainNode;
  oscillators: OscillatorNode[];
  filter: BiquadFilterNode;
}

export class PlanetarySoundscapeEngine {
  private static readonly MUSIC_BUS_TRIM = 0.26;
  private static readonly OPUS_MUSIC_URLS = [
    "/assets/planet-ambient.opus",
    "/assets/planet-awake.opus",
    "/assets/planet-finale.opus",
  ] as const;

  private ctx: AudioContext | null = null;
  private ownsContext = false;
  private initialized = false;
  private disposed = false;
  private duckBoost = 1.0;
  private duckTimer: ReturnType<typeof setTimeout> | null = null;
  private opusMusicSources: AudioBufferSourceNode[] = [];
  private opusMusicGains: GainNode[] = [];
  private opusMusicActive = false;

  // HRTF 3D spatialized emitters & vacuum conduction layer
  private campfirePanner: PannerNode | null = null;
  private waterfallPanner: PannerNode | null = null;
  private beaconPanner: PannerNode | null = null;
  private beaconGain: GainNode | null = null;
  private beaconOsc: OscillatorNode | null = null;
  private shipPanner: PannerNode | null = null;
  private shipHumGain: GainNode | null = null;
  private shipHumOsc: OscillatorNode | null = null;
  private vacuumBreathGain: GainNode | null = null;
  private vacuumHeartAccum = 0;
  private stingersPlayed: string[] = [];
  private activeOneShots = new Set<{ osc: OscillatorNode; gain: GainNode }>();

  private masterGain: GainNode | null = null;
  private vacuumFilter: BiquadFilterNode | null = null;
  private dryBus: GainNode | null = null;
  private wetSend: GainNode | null = null;
  private wetBus: GainNode | null = null;
  private convolver: ConvolverNode | null = null;

  // Environmental bed nodes
  private pinkNoiseBuffer: AudioBuffer | null = null;
  private whiteNoiseBuffer: AudioBuffer | null = null;
  private bedSources: AudioBufferSourceNode[] = [];

  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private windLfo: OscillatorNode | null = null;

  private rainBedGain: GainNode | null = null;
  private campfireBedGain: GainNode | null = null;
  private waterfallGain: GainNode | null = null;

  // Vertical remixing 4-stem adaptive music bus
  private musicBus: GainNode | null = null;
  private musicStems: MusicStemRig[] = [];

  // Procedural transient schedulers
  private rainDropAccum = 0;
  private crackleAccum = 0;
  private lastFootstepTime = -10;
  private stepRng = mulberry32(0x20260419);

  // Mix / user state
  private muted = false;
  private volume = 0.8;
  private lastTargets: AcousticMixTargets | null = null;
  private initPromise: Promise<void> | null = null;

  async init(existingCtx?: AudioContext, destination?: AudioNode): Promise<void> {
    this.disposed = false;
    this.duckBoost = 1.0;
    if (this.initPromise) {
      await this.initPromise;
    }
    if (this.initialized && this.ctx) {
      if (destination && this.masterGain) {
        try {
          this.masterGain.disconnect();
          this.masterGain.connect(destination);
        } catch {
          // Ignore disconnect errors if destination changed
        }
      }
      return;
    }
    this.initPromise = this.initInternal(existingCtx, destination);
    try {
      await this.initPromise;
    } finally {
      this.initPromise = null;
    }
  }

  private async initInternal(existingCtx?: AudioContext, destination?: AudioNode): Promise<void> {

    const audioCtor =
      typeof globalThis !== "undefined"
        ? ((globalThis as unknown as {
            AudioContext?: typeof AudioContext;
            webkitAudioContext?: typeof AudioContext;
          }).AudioContext ??
          (globalThis as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext)
        : undefined;

    if (!existingCtx && !audioCtor) {
      // Headless / SSR environment without Web Audio API
      return;
    }

    try {
      this.ownsContext = !existingCtx;
      this.ctx = existingCtx ?? new audioCtor!();
      if (this.ctx.state === "suspended" && typeof this.ctx.resume === "function") {
        await this.ctx.resume();
      }

      const now = this.ctx.currentTime;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.setValueAtTime(this.effectiveMasterGain(), now);
      this.masterGain.connect(destination ?? this.ctx.destination);

      // Atmospheric / vacuum low-pass master bus for diegetic world acoustics
      this.vacuumFilter = this.ctx.createBiquadFilter();
      this.vacuumFilter.type = "lowpass";
      this.vacuumFilter.frequency.setValueAtTime(18000, now);
      this.vacuumFilter.Q.setValueAtTime(0.707, now);
      this.vacuumFilter.connect(this.masterGain);

      // Spatial dry + procedural stereo convolution reverb bus
      this.dryBus = this.ctx.createGain();
      this.dryBus.gain.setValueAtTime(0.92, now);
      this.dryBus.connect(this.vacuumFilter);

      this.wetSend = this.ctx.createGain();
      this.wetSend.gain.setValueAtTime(1.0, now);

      this.wetBus = this.ctx.createGain();
      this.wetBus.gain.setValueAtTime(0.08, now);

      if (typeof this.ctx.createConvolver === "function") {
        this.convolver = this.ctx.createConvolver();
        this.convolver.buffer = createSyntheticReverbIR(this.ctx, 2.1, 2.8);
        this.wetSend.connect(this.convolver);
        this.convolver.connect(this.wetBus);
      } else {
        this.wetSend.connect(this.wetBus);
      }
      this.wetBus.connect(this.vacuumFilter);

      this.pinkNoiseBuffer = createStereoPinkNoiseBuffer(this.ctx, 4);
      this.whiteNoiseBuffer = createMonoWhiteNoiseBuffer(this.ctx, 1);

      this.setupAmbienceBeds(now);
      this.setupVerticalMusicBus(now);

      this.initialized = true;
    } catch {
      // Gracefully tolerate restricted or partial audio environments
      this.dispose();
    }
  }

  private effectiveMasterGain(): number {
    return this.muted ? 0 : this.volume;
  }

  private setupAmbienceBeds(now: number): void {
    if (!this.ctx || !this.pinkNoiseBuffer || !this.dryBus || !this.wetSend) return;

    // 1. Stereo filtered pink-noise wind bed with subtle LFO modulation
    const windSrc = this.ctx.createBufferSource();
    windSrc.buffer = this.pinkNoiseBuffer;
    windSrc.loop = true;

    this.windFilter = this.ctx.createBiquadFilter();
    this.windFilter.type = "bandpass";
    this.windFilter.frequency.setValueAtTime(420, now);
    this.windFilter.Q.setValueAtTime(1.4, now);

    this.windGain = this.ctx.createGain();
    this.windGain.gain.setValueAtTime(0, now);

    this.windLfo = this.ctx.createOscillator();
    this.windLfo.type = "sine";
    this.windLfo.frequency.setValueAtTime(0.14, now);
    const windLfoGain = this.ctx.createGain();
    windLfoGain.gain.setValueAtTime(48, now);
    this.windLfo.connect(windLfoGain);
    windLfoGain.connect(this.windFilter.frequency);
    this.windLfo.start(now);

    windSrc.connect(this.windFilter);
    this.windFilter.connect(this.windGain);
    this.windGain.connect(this.dryBus);
    this.windGain.connect(this.wetSend);
    windSrc.start(now);
    this.bedSources.push(windSrc);

    // 2. Soft rain bed (high-passed pink noise) paired with visor micro-impulses
    const rainSrc = this.ctx.createBufferSource();
    rainSrc.buffer = this.pinkNoiseBuffer;
    rainSrc.loop = true;

    const rainFilter = this.ctx.createBiquadFilter();
    rainFilter.type = "highpass";
    rainFilter.frequency.setValueAtTime(1600, now);

    this.rainBedGain = this.ctx.createGain();
    this.rainBedGain.gain.setValueAtTime(0, now);

    rainSrc.connect(rainFilter);
    rainFilter.connect(this.rainBedGain);
    this.rainBedGain.connect(this.dryBus);
    rainSrc.start(now);
    this.bedSources.push(rainSrc);

    // 3. Campfire warm hearth rumble bed paired with procedural crackle transients
    const fireSrc = this.ctx.createBufferSource();
    fireSrc.buffer = this.pinkNoiseBuffer;
    fireSrc.loop = true;

    const fireFilter = this.ctx.createBiquadFilter();
    fireFilter.type = "lowpass";
    fireFilter.frequency.setValueAtTime(190, now);
    fireFilter.Q.setValueAtTime(1.1, now);

    this.campfireBedGain = this.ctx.createGain();
    this.campfireBedGain.gain.setValueAtTime(0, now);

    fireSrc.connect(fireFilter);
    fireFilter.connect(this.campfireBedGain);
    this.campfirePanner = this.createHrtfPanner(10, 80, 1.1);
    if (this.campfirePanner) {
      this.campfireBedGain.connect(this.campfirePanner);
      this.campfirePanner.connect(this.dryBus);
      this.campfirePanner.connect(this.wetSend);
    } else {
      this.campfireBedGain.connect(this.dryBus);
      this.campfireBedGain.connect(this.wetSend);
    }
    fireSrc.start(now);
    this.bedSources.push(fireSrc);

    // 4. Waterfall broad rush bed (HRTF-spatialized)
    const fallSrc = this.ctx.createBufferSource();
    fallSrc.buffer = this.pinkNoiseBuffer;
    fallSrc.loop = true;

    const fallFilter = this.ctx.createBiquadFilter();
    fallFilter.type = "bandpass";
    fallFilter.frequency.setValueAtTime(520, now);
    fallFilter.Q.setValueAtTime(0.55, now);

    this.waterfallGain = this.ctx.createGain();
    this.waterfallGain.gain.setValueAtTime(0, now);

    fallSrc.connect(fallFilter);
    fallFilter.connect(this.waterfallGain);
    this.waterfallPanner = this.createHrtfPanner(16, 180, 0.9);
    if (this.waterfallPanner) {
      this.waterfallGain.connect(this.waterfallPanner);
      this.waterfallPanner.connect(this.dryBus);
      this.waterfallPanner.connect(this.wetSend);
    } else {
      this.waterfallGain.connect(this.dryBus);
      this.waterfallGain.connect(this.wetSend);
    }
    fallSrc.start(now);
    this.bedSources.push(fallSrc);

    // 5. Beacon resonant harmonic emitter (HRTF-spatialized)
    this.beaconOsc = this.ctx.createOscillator();
    this.beaconOsc.type = "sine";
    this.beaconOsc.frequency.setValueAtTime(146.83, now); // D3 (D Dorian root)
    this.beaconGain = this.ctx.createGain();
    this.beaconGain.gain.setValueAtTime(0, now);
    this.beaconOsc.connect(this.beaconGain);
    this.beaconPanner = this.createHrtfPanner(14, 160, 1.0);
    if (this.beaconPanner) {
      this.beaconGain.connect(this.beaconPanner);
      this.beaconPanner.connect(this.dryBus);
      this.beaconPanner.connect(this.wetSend);
    } else {
      this.beaconGain.connect(this.dryBus);
    }
    this.beaconOsc.start(now);

    // 6. Active spacecraft low harmonic bed (HRTF-spatialized)
    this.shipHumOsc = this.ctx.createOscillator();
    this.shipHumOsc.type = "triangle";
    this.shipHumOsc.frequency.setValueAtTime(58, now);
    const shipFilter = this.ctx.createBiquadFilter();
    shipFilter.type = "lowpass";
    shipFilter.frequency.setValueAtTime(140, now);
    this.shipHumGain = this.ctx.createGain();
    this.shipHumGain.gain.setValueAtTime(0, now);
    this.shipHumOsc.connect(shipFilter);
    shipFilter.connect(this.shipHumGain);
    this.shipPanner = this.createHrtfPanner(12, 140, 1.0);
    if (this.shipPanner) {
      this.shipHumGain.connect(this.shipPanner);
      this.shipPanner.connect(this.dryBus);
    } else {
      this.shipHumGain.connect(this.dryBus);
    }
    this.shipHumOsc.start(now);

    // 7. Vacuum suit-conducted breath bed (fades in strictly when atmoFactor < 0.25)
    const breathSrc = this.ctx.createBufferSource();
    breathSrc.buffer = this.pinkNoiseBuffer;
    breathSrc.loop = true;
    const breathFilter = this.ctx.createBiquadFilter();
    breathFilter.type = "bandpass";
    breathFilter.frequency.setValueAtTime(240, now);
    breathFilter.Q.setValueAtTime(1.4, now);
    this.vacuumBreathGain = this.ctx.createGain();
    this.vacuumBreathGain.gain.setValueAtTime(0, now);
    breathSrc.connect(breathFilter);
    breathFilter.connect(this.vacuumBreathGain);
    if (this.masterGain) {
      this.vacuumBreathGain.connect(this.masterGain);
    }
    breathSrc.start(now);
    this.bedSources.push(breathSrc);
  }

  private createHrtfPanner(
    refDistance: number,
    maxDistance: number,
    rolloffFactor: number,
  ): PannerNode | null {
    if (!this.ctx || typeof this.ctx.createPanner !== "function") return null;
    try {
      const p = this.ctx.createPanner();
      p.panningModel = "HRTF";
      p.distanceModel = "inverse";
      p.refDistance = refDistance;
      p.maxDistance = maxDistance;
      p.rolloffFactor = rolloffFactor;
      return p;
    } catch {
      return null;
    }
  }

  private static isFiniteVec3(v: { x: number; y: number; z: number }): boolean {
    return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
  }

  private setPannerPosition(
    panner: PannerNode | null,
    pos: { x: number; y: number; z: number },
  ): void {
    if (!panner || !this.ctx || !PlanetarySoundscapeEngine.isFiniteVec3(pos)) return;
    const now = this.ctx.currentTime;
    if (panner.positionX) {
      panner.positionX.setTargetAtTime(pos.x, now, 0.06);
      panner.positionY.setTargetAtTime(pos.y, now, 0.06);
      panner.positionZ.setTargetAtTime(pos.z, now, 0.06);
    } else if (typeof panner.setPosition === "function") {
      panner.setPosition(pos.x, pos.y, pos.z);
    }
  }

  updateSpatialPose(
    listenerPos: { x: number; y: number; z: number },
    forward: { x: number; y: number; z: number },
    up: { x: number; y: number; z: number },
    sources?: {
      campfire?: { x: number; y: number; z: number } | null;
      waterfall?: { x: number; y: number; z: number } | null;
      beacon?: { x: number; y: number; z: number; active?: boolean } | null;
      ship?: { x: number; y: number; z: number; speed?: number } | null;
    },
  ): void {
    if (!this.initialized || !this.ctx || this.disposed) return;
    if (
      !PlanetarySoundscapeEngine.isFiniteVec3(listenerPos) ||
      !PlanetarySoundscapeEngine.isFiniteVec3(forward) ||
      !PlanetarySoundscapeEngine.isFiniteVec3(up)
    ) {
      return;
    }
    const now = this.ctx.currentTime;
    const listener = this.ctx.listener;
    if (listener) {
      if (listener.positionX) {
        listener.positionX.setTargetAtTime(listenerPos.x, now, 0.04);
        listener.positionY.setTargetAtTime(listenerPos.y, now, 0.04);
        listener.positionZ.setTargetAtTime(listenerPos.z, now, 0.04);
        listener.forwardX.setTargetAtTime(forward.x, now, 0.04);
        listener.forwardY.setTargetAtTime(forward.y, now, 0.04);
        listener.forwardZ.setTargetAtTime(forward.z, now, 0.04);
        listener.upX.setTargetAtTime(up.x, now, 0.04);
        listener.upY.setTargetAtTime(up.y, now, 0.04);
        listener.upZ.setTargetAtTime(up.z, now, 0.04);
      } else if (typeof listener.setPosition === "function") {
        listener.setPosition(listenerPos.x, listenerPos.y, listenerPos.z);
        listener.setOrientation(forward.x, forward.y, forward.z, up.x, up.y, up.z);
      }
    }
    if (sources?.campfire) this.setPannerPosition(this.campfirePanner, sources.campfire);
    if (sources?.waterfall) this.setPannerPosition(this.waterfallPanner, sources.waterfall);
    if (sources?.beacon && PlanetarySoundscapeEngine.isFiniteVec3(sources.beacon)) {
      this.setPannerPosition(this.beaconPanner, sources.beacon);
      const dist = Math.hypot(
        listenerPos.x - sources.beacon.x,
        listenerPos.y - sources.beacon.y,
        listenerPos.z - sources.beacon.z,
      );
      if (Number.isFinite(dist)) {
        const gain = sources.beacon.active
          ? Math.max(0, 1 - dist / 140) * 0.09
          : Math.max(0, 1 - dist / 90) * 0.035;
        this.beaconGain?.gain.setTargetAtTime(gain, now, 0.12);
      }
    }
    if (sources?.ship && PlanetarySoundscapeEngine.isFiniteVec3(sources.ship)) {
      this.setPannerPosition(this.shipPanner, sources.ship);
      const rawSpeed = sources.ship.speed ?? 0;
      const safeSpeed = Number.isFinite(rawSpeed) && rawSpeed > 0 ? rawSpeed : 0;
      const speedNorm = Math.min(1, safeSpeed / 120);
      this.shipHumGain?.gain.setTargetAtTime(0.03 + speedNorm * 0.07, now, 0.12);
      this.shipHumOsc?.frequency.setTargetAtTime(52 + speedNorm * 42, now, 0.15);
    }
  }

  private setupVerticalMusicBus(now: number): void {
    if (!this.ctx || !this.masterGain) return;

    this.musicBus = this.ctx.createGain();
    this.musicBus.gain.setValueAtTime(PlanetarySoundscapeEngine.MUSIC_BUS_TRIM, now);
    this.musicBus.connect(this.masterGain);

    // 4 vertical remixing stems: [ambientPad, pulseRhythm, harmonicBass, soaringLead]
    const stemConfigs: {
      freqs: number[];
      type: OscillatorType;
      cutoff: number;
    }[] = [
      { freqs: [130.81, 196.0, 293.66], type: "sine", cutoff: 640 },
      { freqs: [261.63, 392.0], type: "triangle", cutoff: 1200 },
      { freqs: [65.41, 98.0], type: "triangle", cutoff: 260 },
      { freqs: [523.25, 659.25], type: "sine", cutoff: 2800 },
    ];

    this.musicStems = stemConfigs.map((cfg) => {
      const filter = this.ctx!.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(cfg.cutoff, now);

      const gain = this.ctx!.createGain();
      gain.gain.setValueAtTime(0, now);

      const oscillators = cfg.freqs.map((freq, idx) => {
        const osc = this.ctx!.createOscillator();
        osc.type = cfg.type;
        osc.frequency.setValueAtTime(freq + (idx % 2 === 0 ? 0.2 : -0.2), now);
        const partialGain = this.ctx!.createGain();
        partialGain.gain.setValueAtTime(0.18 / cfg.freqs.length, now);
        osc.connect(partialGain);
        partialGain.connect(filter);
        osc.start(now);
        return osc;
      });

      filter.connect(gain);
      gain.connect(this.musicBus!);
      return { gain, oscillators, filter };
    });

    // Load authored Opus stems into the same musicBus (procedural oscillators act as fallback).
    void this.loadOpusMusicStems();
  }

  private async loadOpusMusicStems(): Promise<void> {
    if (
      this.disposed ||
      !this.ctx ||
      !this.musicBus ||
      typeof fetch !== "function" ||
      typeof this.ctx.decodeAudioData !== "function"
    ) {
      return;
    }
    const decoded: AudioBuffer[] = [];
    for (const url of PlanetarySoundscapeEngine.OPUS_MUSIC_URLS) {
      try {
        if (this.disposed || !this.ctx) return;
        const resp = await fetch(url);
        if (!resp.ok || this.disposed || !this.ctx) return;
        const buf = await resp.arrayBuffer();
        if (this.disposed || !this.ctx) return;
        decoded.push(await this.ctx.decodeAudioData(buf));
      } catch {
        return;
      }
    }
    if (this.disposed || !this.ctx || !this.musicBus || decoded.length === 0) return;
    const now = this.ctx.currentTime;
    this.opusMusicSources = [];
    this.opusMusicGains = [];
    decoded.forEach((audioBuffer, idx) => {
      const src = this.ctx!.createBufferSource();
      src.buffer = audioBuffer;
      src.loop = true;
      const g = this.ctx!.createGain();
      g.gain.setValueAtTime(idx === 0 ? 0.52 : 0, now);
      src.connect(g);
      g.connect(this.musicBus!);
      src.start(now);
      this.opusMusicSources.push(src);
      this.opusMusicGains.push(g);
    });
    this.opusMusicActive = true;
    // Fade out procedural fallback oscillators now that authored Opus stems are live.
    for (const stem of this.musicStems) {
      stem.gain.gain.setTargetAtTime(0, now, 0.3);
    }
  }

  /**
   * Updates all procedural soundscape buses smoothly from the current planetary environment.
   * Safe to call every frame in both browser and headless Node environments.
   */
  update(env: AcousticEnvironmentState, dt: number): AcousticMixTargets {
    const targets = computeAcousticMix(env);
    this.lastTargets = targets;

    if (!this.initialized || !this.ctx || this.disposed) {
      return targets;
    }

    const now = this.ctx.currentTime;
    const safeDt = Number.isFinite(dt) ? Math.max(0, Math.min(0.25, dt)) : 0;
    const tau = 0.09;

    this.vacuumFilter?.frequency.setTargetAtTime(targets.vacuumLowpassHz, now, 0.12);

    const windNorm = Math.max(0, Math.min(1, env.windSpeed / 28));
    this.windFilter?.frequency.setTargetAtTime(targets.windCutoffHz, now, tau);
    this.windFilter?.Q.setTargetAtTime(1.1 + windNorm * 2.2, now, tau);
    this.windGain?.gain.setTargetAtTime(targets.windGain, now, tau);

    this.rainBedGain?.gain.setTargetAtTime(targets.rainGain * 0.45, now, tau);
    this.campfireBedGain?.gain.setTargetAtTime(targets.campfireGain * 0.58, now, tau);
    this.waterfallGain?.gain.setTargetAtTime(targets.waterfallGain, now, tau);

    this.dryBus?.gain.setTargetAtTime(1 - targets.reverbWet * 0.42, now, 0.12);
    this.wetBus?.gain.setTargetAtTime(targets.reverbWet, now, 0.12);

    if (this.opusMusicActive) {
      for (let i = 0; i < this.opusMusicGains.length; i++) {
        const idx = Math.min(i, targets.musicLayerGains.length - 1);
        const stemGain = targets.musicLayerGains[idx] * targets.duckingGain * 0.72;
        this.opusMusicGains[i].gain.setTargetAtTime(stemGain, now, 0.25);
      }
    } else {
      for (let i = 0; i < this.musicStems.length; i++) {
        const stemGain = targets.musicLayerGains[i] * targets.duckingGain;
        this.musicStems[i].gain.gain.setTargetAtTime(stemGain, now, 0.22);
      }
    }

    // Procedural vacuum suit-conducted heartbeat (~58 BPM) & breathing when atmoFactor < 0.25
    const vacuumMix = Math.max(0, Math.min(1, (0.25 - env.atmoFactor) / 0.25));
    if (this.vacuumBreathGain) {
      const breathLfo = 0.65 + 0.35 * Math.sin(now * 1.45);
      this.vacuumBreathGain.gain.setTargetAtTime(vacuumMix * 0.045 * breathLfo, now, 0.18);
    }
    if (vacuumMix > 0.08 && safeDt > 0) {
      this.vacuumHeartAccum += safeDt;
      if (this.vacuumHeartAccum >= 1.03) {
        this.vacuumHeartAccum -= 1.03;
        this.spawnVacuumHeartbeat(vacuumMix, now);
      }
    } else {
      this.vacuumHeartAccum = 0;
    }

    // Procedural visor raindrop micro-impulses
    if (targets.rainGain > 0.015 && safeDt > 0) {
      const dropRate = 3 + Math.max(0, Math.min(1, env.rainIntensity)) * 22;
      this.rainDropAccum += safeDt * dropRate;
      const bursts = Math.min(4, Math.floor(this.rainDropAccum));
      this.rainDropAccum -= bursts;
      for (let i = 0; i < bursts; i++) {
        this.spawnRaindropImpulse(targets.rainGain, now + i * 0.014);
      }
    } else {
      this.rainDropAccum = 0;
    }

    // Procedural campfire ember crackle micro-impulses
    if (targets.campfireGain > 0.02 && safeDt > 0) {
      const crackleRate = 2 + targets.campfireGain * 14;
      this.crackleAccum += safeDt * crackleRate;
      const pops = Math.min(3, Math.floor(this.crackleAccum));
      this.crackleAccum -= pops;
      for (let i = 0; i < pops; i++) {
        this.spawnCampfireCrackle(targets.campfireGain, now + i * 0.018);
      }
    } else {
      this.crackleAccum = 0;
    }

    return targets;
  }

  private spawnRaindropImpulse(rainGain: number, startTime: number): void {
    if (!this.ctx || !this.whiteNoiseBuffer || !this.dryBus) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.whiteNoiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(2100 + this.stepRng() * 2600, startTime);
    filter.Q.setValueAtTime(4.5, startTime);

    const g = this.ctx.createGain();
    const peak = Math.max(0.002, rainGain * (0.12 + this.stepRng() * 0.14));
    g.gain.setValueAtTime(0.0001, startTime);
    g.gain.exponentialRampToValueAtTime(peak, startTime + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.028);

    src.connect(filter);
    filter.connect(g);
    g.connect(this.dryBus);

    const offset = this.stepRng() * 0.6;
    src.start(startTime, offset, 0.035);
    src.onended = () => {
      src.disconnect();
      filter.disconnect();
      g.disconnect();
    };
  }

  private spawnCampfireCrackle(campfireGain: number, startTime: number): void {
    if (!this.ctx || !this.whiteNoiseBuffer || !this.dryBus) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.whiteNoiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(2600 + this.stepRng() * 2800, startTime);
    filter.Q.setValueAtTime(3.2, startTime);

    const g = this.ctx.createGain();
    const peak = Math.max(0.002, campfireGain * (0.18 + this.stepRng() * 0.22));
    g.gain.setValueAtTime(0.0001, startTime);
    g.gain.exponentialRampToValueAtTime(peak, startTime + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.018);

    src.connect(filter);
    filter.connect(g);
    g.connect(this.dryBus);

    const offset = this.stepRng() * 0.6;
    src.start(startTime, offset, 0.025);
    src.onended = () => {
      src.disconnect();
      filter.disconnect();
      g.disconnect();
    };
  }

  /**
   * Synthesizes a material-aware footstep transient with organic pitch and gain jitter.
   */
  triggerFootstep(material: SurfaceMaterial, speed = 4.5): void {
    if (!this.initialized || !this.ctx || !this.dryBus || !this.wetSend || this.disposed) {
      return;
    }

    const now = this.ctx.currentTime;
    if (now - this.lastFootstepTime < 0.035) return;
    this.lastFootstepTime = now;

    const speedScale = Math.max(0.35, Math.min(1.25, speed / 6.5));
    const pitchJitter = 0.92 + this.stepRng() * 0.16;
    const gainJitter = 0.88 + this.stepRng() * 0.24;
    const baseGain = 0.28 * speedScale * gainJitter;

    const routeOutput = (node: AudioNode) => {
      node.connect(this.dryBus!);
      node.connect(this.wetSend!);
    };

    const spawnNoiseBurst = (
      startOffset: number,
      duration: number,
      filterType: BiquadFilterType,
      freqStart: number,
      freqEnd: number,
      q: number,
      gain: number,
    ) => {
      if (!this.ctx || !this.whiteNoiseBuffer) return;
      const t0 = now + startOffset;
      const src = this.ctx.createBufferSource();
      src.buffer = this.whiteNoiseBuffer;

      const filter = this.ctx.createBiquadFilter();
      filter.type = filterType;
      filter.frequency.setValueAtTime(freqStart * pitchJitter, t0);
      if (freqEnd !== freqStart) {
        filter.frequency.exponentialRampToValueAtTime(
          Math.max(40, freqEnd * pitchJitter),
          t0 + duration,
        );
      }
      filter.Q.setValueAtTime(q, t0);

      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(Math.max(0.001, gain), t0 + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

      src.connect(filter);
      filter.connect(g);
      routeOutput(g);

      src.start(t0, this.stepRng() * 0.5, duration + 0.02);
      src.onended = () => {
        src.disconnect();
        filter.disconnect();
        g.disconnect();
      };
    };

    const spawnTone = (
      startOffset: number,
      duration: number,
      type: OscillatorType,
      freqStart: number,
      freqEnd: number,
      gain: number,
    ) => {
      if (!this.ctx) return;
      const t0 = now + startOffset;
      const osc = this.ctx.createOscillator();
      osc.type = type;
      osc.frequency.setValueAtTime(freqStart * pitchJitter, t0);
      if (freqEnd !== freqStart) {
        osc.frequency.exponentialRampToValueAtTime(
          Math.max(30, freqEnd * pitchJitter),
          t0 + duration,
        );
      }

      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(Math.max(0.001, gain), t0 + 0.005);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

      osc.connect(g);
      routeOutput(g);

      osc.start(t0);
      osc.stop(t0 + duration + 0.01);
      osc.onended = () => {
        osc.disconnect();
        g.disconnect();
      };
    };

    switch (material) {
      case "snow":
        // Double crunchy bandpass burst + soft muffled boot thump
        spawnNoiseBurst(0, 0.075, "bandpass", 1050, 720, 1.15, baseGain * 0.72);
        spawnNoiseBurst(0.02, 0.06, "bandpass", 1400, 920, 1.3, baseGain * 0.5);
        spawnTone(0, 0.07, "sine", 95, 58, baseGain * 0.35);
        break;

      case "ice":
        // Crisp high-Q crystalline click + brief glassy harmonic ping
        spawnNoiseBurst(0, 0.038, "bandpass", 3900, 2800, 6.2, baseGain * 0.78);
        spawnTone(0, 0.055, "sine", 2950, 2650, baseGain * 0.24);
        break;

      case "rock":
        // Dry gritty impact transient + firm heel tap
        spawnNoiseBurst(0, 0.052, "bandpass", 1900, 1150, 2.0, baseGain * 0.8);
        spawnTone(0, 0.045, "triangle", 190, 92, baseGain * 0.45);
        break;

      case "timber":
        // Hollow resonant plank knock + low-mid wood chamber body
        spawnNoiseBurst(0, 0.055, "bandpass", 310, 240, 4.2, baseGain * 0.65);
        spawnTone(0, 0.09, "triangle", 155, 86, baseGain * 0.7);
        spawnTone(0.008, 0.05, "sine", 510, 430, baseGain * 0.22);
        break;

      case "water":
        // Filtered splash sweep + soft droplet bubble rise
        spawnNoiseBurst(0, 0.14, "bandpass", 720, 2250, 1.8, baseGain * 0.76);
        spawnNoiseBurst(0.045, 0.11, "bandpass", 1900, 880, 1.4, baseGain * 0.45);
        spawnTone(0.015, 0.085, "sine", 210, 390, baseGain * 0.24);
        break;

      case "metal":
        // Ringing inharmonic hull partials + crisp boot clack
        spawnNoiseBurst(0, 0.032, "highpass", 2200, 1800, 1.4, baseGain * 0.55);
        spawnTone(0, 0.19, "sine", 420, 415, baseGain * 0.34);
        spawnTone(0, 0.16, "triangle", 685, 680, baseGain * 0.24);
        spawnTone(0, 0.13, "sine", 1180, 1170, baseGain * 0.18);
        spawnTone(0, 0.095, "sine", 1940, 1920, baseGain * 0.11);
        break;
    }
  }

  setMuted(muted: boolean): void {
    this.muted = Boolean(muted);
    if (!this.ctx || !this.masterGain) return;
    this.masterGain.gain.setTargetAtTime(
      this.effectiveMasterGain(),
      this.ctx.currentTime,
      0.04,
    );
  }

  setVolume(vol: number): void {
    const safe = Number.isFinite(vol) ? Math.max(0, Math.min(1, vol)) : this.volume;
    this.volume = safe;
    if (!this.ctx || !this.masterGain) return;
    this.masterGain.gain.setTargetAtTime(
      this.effectiveMasterGain(),
      this.ctx.currentTime,
      0.04,
    );
  }

  private spawnVacuumHeartbeat(intensity: number, when: number): void {
    if (!this.ctx || !this.masterGain || this.disposed) return;
    // Classic double-pulse ("lub-dub") muffled low-frequency suit conduction
    for (const [delay, freq, peak] of [
      [0, 56, 0.11],
      [0.24, 48, 0.07],
    ] as const) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, when + delay);
      osc.frequency.exponentialRampToValueAtTime(30, when + delay + 0.18);
      g.gain.setValueAtTime(0.0001, when + delay);
      g.gain.linearRampToValueAtTime(peak * intensity, when + delay + 0.018);
      g.gain.exponentialRampToValueAtTime(0.0001, when + delay + 0.2);
      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(when + delay);
      osc.stop(when + delay + 0.22);
      const entry = { osc, gain: g };
      this.activeOneShots.add(entry);
      osc.onended = () => {
        this.activeOneShots.delete(entry);
        try {
          osc.disconnect();
          g.disconnect();
        } catch {
          // Ignore disconnect errors on teardown
        }
      };
    }
  }

  /**
   * Triggers a D-Dorian narrative musical stinger routed through the single musicBus.
   * Returns true if audio was ready and the stinger was actually scheduled.
   */
  playStinger(
    kind: "earthrise" | "atmosphere_break" | "beacon_lit" | "planet_discovered",
  ): boolean {
    if (this.disposed || !this.initialized || !this.ctx || !this.musicBus) return false;
    this.stingersPlayed.push(kind);
    if (this.stingersPlayed.length > 16) this.stingersPlayed.shift();

    const now = this.ctx.currentTime;
    const motifs: Record<typeof kind, Array<{ f: number; t: number; d: number; type: OscillatorType; g: number }>> = {
      earthrise: [
        { f: 293.66, t: 0, d: 2.1, type: "sine", g: 0.24 },
        { f: 440.0, t: 0.22, d: 2.0, type: "sine", g: 0.22 },
        { f: 587.33, t: 0.52, d: 2.4, type: "triangle", g: 0.14 },
      ],
      atmosphere_break: [
        { f: 146.83, t: 0, d: 2.2, type: "triangle", g: 0.28 },
        { f: 73.42, t: 0.05, d: 2.6, type: "sine", g: 0.32 },
        { f: 440.0, t: 0.25, d: 1.6, type: "sine", g: 0.12 },
      ],
      beacon_lit: [
        { f: 293.66, t: 0, d: 0.9, type: "sine", g: 0.2 },
        { f: 349.23, t: 0.14, d: 1.0, type: "sine", g: 0.18 },
        { f: 440.0, t: 0.28, d: 1.2, type: "sine", g: 0.2 },
        { f: 659.25, t: 0.44, d: 1.8, type: "triangle", g: 0.16 },
      ],
      planet_discovered: [
        { f: 329.63, t: 0, d: 1.4, type: "sine", g: 0.18 },
        { f: 493.88, t: 0.28, d: 1.9, type: "sine", g: 0.2 },
      ],
    };

    this.duckMusic(0.32, 1200);
    for (const note of motifs[kind]) {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = note.type;
      osc.frequency.setValueAtTime(note.f, now + note.t);
      gain.gain.setValueAtTime(0.0001, now + note.t);
      gain.gain.linearRampToValueAtTime(note.g, now + note.t + 0.08);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + note.t + note.d);
      osc.connect(gain);
      gain.connect(this.musicBus);
      osc.start(now + note.t);
      osc.stop(now + note.t + note.d + 0.05);
      const entry = { osc, gain };
      this.activeOneShots.add(entry);
      osc.onended = () => {
        this.activeOneShots.delete(entry);
        try {
          osc.disconnect();
          gain.disconnect();
        } catch {
          // Ignore disconnect errors on teardown
        }
      };
    }
    return true;
  }

  getPlayedStingers(): readonly string[] {
    return this.stingersPlayed;
  }

  /**
   * Temporarily duck music stems for high-impact events (collision, beacon, warp).
   */
  duckMusic(intensity = 0.55, durationMs = 1100): void {
    if (this.disposed) return;
    const safeIntensity = Number.isFinite(intensity) ? Math.max(0, Math.min(0.85, intensity)) : 0.5;
    this.duckBoost = Math.min(this.duckBoost, 1 - safeIntensity);
    if (this.duckTimer) clearTimeout(this.duckTimer);
    if (this.ctx && this.musicBus) {
      this.musicBus.gain.setTargetAtTime(
        PlanetarySoundscapeEngine.MUSIC_BUS_TRIM * this.duckBoost,
        this.ctx.currentTime,
        0.04,
      );
    }
    this.duckTimer = setTimeout(() => {
      this.duckTimer = null;
      this.duckBoost = 1.0;
      if (this.ctx && this.musicBus && !this.disposed) {
        this.musicBus.gain.setTargetAtTime(
          PlanetarySoundscapeEngine.MUSIC_BUS_TRIM,
          this.ctx.currentTime,
          0.25,
        );
      }
    }, Math.max(120, durationMs));
  }

  getLastMixTargets(): AcousticMixTargets | null {
    return this.lastTargets;
  }

  isInitialized(): boolean {
    return this.initialized;
  }

  dispose(): void {
    this.disposed = true;
    if (this.duckTimer) {
      clearTimeout(this.duckTimer);
      this.duckTimer = null;
    }
    this.duckBoost = 1.0;
    for (const src of this.bedSources) {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // Ignore already-stopped source errors
      }
    }
    this.bedSources = [];

    if (this.windLfo) {
      try {
        this.windLfo.stop();
        this.windLfo.disconnect();
      } catch {
        // Ignore stop errors
      }
      this.windLfo = null;
    }

    for (const osc of [this.beaconOsc, this.shipHumOsc]) {
      try {
        osc?.stop();
        osc?.disconnect();
      } catch {
        // Ignore stop errors
      }
    }
    for (const node of [
      this.campfirePanner,
      this.waterfallPanner,
      this.beaconPanner,
      this.beaconGain,
      this.shipPanner,
      this.shipHumGain,
      this.vacuumBreathGain,
    ]) {
      try {
        node?.disconnect();
      } catch {
        // Ignore disconnect errors
      }
    }
    this.campfirePanner = null;
    this.waterfallPanner = null;
    this.beaconPanner = null;
    this.beaconGain = null;
    this.beaconOsc = null;
    this.shipPanner = null;
    this.shipHumGain = null;
    this.shipHumOsc = null;
    this.vacuumBreathGain = null;
    this.vacuumHeartAccum = 0;
    this.stingersPlayed = [];
    for (const { osc, gain } of this.activeOneShots) {
      try {
        osc.onended = null;
        osc.stop();
        osc.disconnect();
        gain.disconnect();
      } catch {
        // Ignore already-stopped one-shot errors
      }
    }
    this.activeOneShots.clear();

    for (const src of this.opusMusicSources) {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // Ignore already-stopped source errors
      }
    }
    for (const g of this.opusMusicGains) {
      try {
        g.disconnect();
      } catch {
        // Ignore disconnect errors
      }
    }
    this.opusMusicSources = [];
    this.opusMusicGains = [];
    this.opusMusicActive = false;

    for (const stem of this.musicStems) {
      for (const osc of stem.oscillators) {
        try {
          osc.stop();
          osc.disconnect();
        } catch {
          // Ignore stop errors
        }
      }
      try {
        stem.filter.disconnect();
        stem.gain.disconnect();
      } catch {
        // Ignore disconnect errors
      }
    }
    this.musicStems = [];

    if (this.ownsContext && this.ctx && typeof this.ctx.close === "function") {
      try {
        void this.ctx.close();
      } catch {
        // Ignore close errors
      }
    }

    this.ctx = null;
    this.ownsContext = false;
    this.initialized = false;
    this.masterGain = null;
    this.vacuumFilter = null;
    this.dryBus = null;
    this.wetSend = null;
    this.wetBus = null;
    this.convolver = null;
    this.pinkNoiseBuffer = null;
    this.whiteNoiseBuffer = null;
    this.windFilter = null;
    this.windGain = null;
    this.rainBedGain = null;
    this.campfireBedGain = null;
    this.waterfallGain = null;
    this.musicBus = null;
  }
}

export const planetarySoundscape = new PlanetarySoundscapeEngine();

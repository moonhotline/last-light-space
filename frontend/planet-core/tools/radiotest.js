import assert from 'node:assert/strict';
import { readdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RADIO_TRACKS, ShipRadio, formatRadioTime } from '../src/radio.js';

const ROOT = dirname(fileURLToPath(new URL('../index.html', import.meta.url)));
const AUDIO_DIR = join(ROOT, 'assets', 'audio');

// 1. Asset contract: every RADIO_TRACKS entry resolves to a real Opus file in assets/audio/
const diskFiles = new Set((await readdir(AUDIO_DIR)).filter((f) => f.endsWith('.opus')));
assert.equal(RADIO_TRACKS.length, 4, 'Expected 4 LAST LIGHT radio tracks');

const seenIds = new Set();
for (const track of RADIO_TRACKS) {
  assert.ok(!seenIds.has(track.id), `Duplicate radio track id: ${track.id}`);
  seenIds.add(track.id);
  assert.ok(diskFiles.has(track.file), `Missing radio Opus asset: ${track.file}`);
  const fullPath = join(AUDIO_DIR, track.file);
  const info = await stat(fullPath);
  assert.ok(info.size > 100_000, `Radio Opus file unexpectedly small: ${track.file} (${info.size} B)`);
}

// 3. Time formatter sanity
assert.equal(formatRadioTime(0), '00:00');
assert.equal(formatRadioTime(65.9), '01:05');
assert.equal(formatRadioTime(-4), '00:00');
assert.equal(formatRadioTime(NaN), '00:00');

// 4. ShipRadio engine contract: zero eager load, dual-deck, shuffle/sequential/repeat-one,
//    prev/next history, seek, volume/mute, cabin EQ, ship/pause/hero context, persistence.
const prevAudio = globalThis.Audio;

class FakeAudioElement {
  constructor() {
    this.preload = '';
    this.loop = false;
    this.src = '';
    this.currentTime = 0;
    this.duration = 180;
    this.paused = true;
    this.listeners = new Map();
  }
  load() {}
  play() {
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) {
    this.listeners.get(type)?.delete(fn);
  }
  emit(type) {
    for (const fn of this.listeners.get(type) || []) fn();
  }
}

function makeFakeAudioContext() {
  const makeParam = (initial) => ({
    value: initial,
    cancelScheduledValues() {},
    setValueAtTime(v) { this.value = v; },
    linearRampToValueAtTime(v) { this.value = v; },
    exponentialRampToValueAtTime(v) { this.value = v; },
  });
  return {
    currentTime: 5,
    destination: {},
    createGain() {
      return { gain: makeParam(1), connect(t) { return t; }, disconnect() {} };
    },
    createBiquadFilter() {
      return {
        type: 'lowpass',
        frequency: makeParam(20000),
        Q: makeParam(1),
        gain: makeParam(0),
        connect(t) { return t; },
        disconnect() {},
      };
    },
    createAnalyser() {
      return {
        fftSize: 64,
        frequencyBinCount: 32,
        smoothingTimeConstant: 0.8,
        getByteFrequencyData(buf) { buf.fill(128); },
        connect(t) { return t; },
        disconnect() {},
      };
    },
    createMediaElementSource() {
      return { connect(t) { return t; }, disconnect() {} };
    },
  };
}

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
  };
}

globalThis.Audio = FakeAudioElement;
try {
  let seed = 42;
  const detRandom = () => {
    seed = (seed * 48271) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  const storage = makeMemoryStorage();
  const radio = new ShipRadio({
    random: detRandom,
    storage,
    metaLoader: async (url) => ({ coverUrl: `blob:${url}`, lyrics: 'Test lyric line' }),
  });
  radio.attach(makeFakeAudioContext());

  // Zero eager downloads at boot; radio starts powered off
  assert.equal(radio.powerOn, false);
  assert.equal(radio.isOverridingBgm(), false);
  for (const deck of radio.decks) {
    assert.equal(deck.el.src, '', 'No radio audio should fetch before activation');
  }

  // Powering on activates playback & overrides BGM
  radio.setPower(true);
  assert.equal(radio.powerOn, true);
  assert.equal(radio.playing, true);
  assert.equal(radio.isOverridingBgm(), true);
  assert.ok(radio.getCurrentDeck().el.src.includes(radio.getTrack().file));

  // Shuffle mode covers all tracks without immediate repeats
  radio.setMode('shuffle');
  const seenShuffle = new Set([radio.currentId]);
  for (let i = 0; i < RADIO_TRACKS.length - 1; i++) {
    const prev = radio.currentId;
    radio.getCurrentDeck().el.emit('ended');
    assert.notEqual(radio.currentId, prev, 'Shuffle mode must not repeat back-to-back');
    seenShuffle.add(radio.currentId);
  }
  assert.equal(seenShuffle.size, RADIO_TRACKS.length, `Shuffle bag should visit all ${RADIO_TRACKS.length} tracks before cycling`);

  // Prev restarts current song when > 3.5s elapsed, and goes back in history when <= 3.5s
  const curBeforePrev = radio.currentId;
  radio.seek(24);
  assert.equal(radio.getCurrentTime(), 24);
  radio.prev();
  assert.equal(radio.currentId, curBeforePrev, 'Prev after 3.5s restarts current track');
  assert.equal(radio.getCurrentTime(), 0);
  radio.prev();
  assert.notEqual(radio.currentId, curBeforePrev, 'Prev near start returns to previous track in history');

  // Sequential mode advances in deterministic order and wraps around
  radio.setMode('sequential');
  radio.playTrack(RADIO_TRACKS[RADIO_TRACKS.length - 2].id);
  radio.next();
  assert.equal(radio.currentId, RADIO_TRACKS[RADIO_TRACKS.length - 1].id);
  radio.next();
  assert.equal(radio.currentId, RADIO_TRACKS[0].id);

  // Repeat-one replays the exact same track on ended
  radio.setMode('repeat-one');
  const repeatId = radio.currentId;
  radio.seek(90);
  radio.getCurrentDeck().el.emit('ended');
  assert.equal(radio.currentId, repeatId);
  assert.equal(radio.getCurrentTime(), 0);

  // Acoustic EQ toggles cockpit shaping cleanly
  radio.setAcousticMode('cabin');
  assert.equal(radio.hpFilter.frequency.value, 92);
  assert.equal(radio.lpFilter.frequency.value, 9200);
  radio.setAcousticMode('hifi');
  assert.equal(radio.hpFilter.frequency.value, 20);
  assert.equal(radio.lpFilter.frequency.value, 20000);

  // Stepping outside the ship hands audio back to BGM while preserving powerOn
  radio.setInShip(false);
  assert.equal(radio.isOverridingBgm(), false);
  assert.equal(radio.isAudible(), false);
  assert.equal(radio.powerOn, true);
  radio.setInShip(true);
  assert.equal(radio.isOverridingBgm(), true);
  assert.equal(radio.isAudible(), true);

  // Volume, mute, and preferences persist across instances (powerOn stays false on fresh boot)
  radio.setVolume(0.55);
  radio.setMuted(true);
  assert.ok(radio.masterGain.gain.value <= 0.001);
  radio.setMuted(false);
  assert.ok(radio.masterGain.gain.value > 0.2);
  radio.dispose();

  const restored = new ShipRadio({ storage });
  assert.equal(restored.powerOn, false, 'Fresh boot always starts with radio powered off');
  assert.equal(restored.mode, 'repeat-one');
  assert.equal(restored.acousticMode, 'hifi');
  assert.equal(restored.volume, 0.55);
  assert.equal(restored.currentId, repeatId);
  restored.dispose();
} finally {
  globalThis.Audio = prevAudio;
}
console.log('PASS: radio engine & Opus asset contract');

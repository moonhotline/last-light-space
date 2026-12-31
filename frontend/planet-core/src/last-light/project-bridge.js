// Shared dynamic runtime bridge between LAST LIGHT space-escape (cooperative
// basin & multiplayer) and planet-core (WebGPU continuous universe).

export const BRIDGE_STORAGE_KEY = 'lastlight.bridge.v1';

export const FLEET_SHIPS = Object.freeze({
  light_fighter: Object.freeze({
    id: 'light_fighter',
    callsign: 'PEREGRINE-07',
    labelZh: '游隼-07 轻型探索机',
    labelEn: 'PEREGRINE-07 Light Fighter',
    assetUrl: '/shared-assets/models/fighter/scene.gltf',
    targetLength: 15.5,
    yawOffset: Math.PI,
    groundClearance: 0.72,
    engineOffsets: [
      [-1.55, 1.48, 5.8],
      [1.55, 1.48, 5.8],
    ],
  }),
  intergalactic: Object.freeze({
    id: 'intergalactic',
    callsign: 'VANGUARD-IX',
    labelZh: '星际远航重型母舰',
    labelEn: 'VANGUARD-IX Heavy Starship',
    assetUrl: '/shared-assets/models/intergalactic/scene.gltf',
    targetLength: 21.0,
    yawOffset: Math.PI,
    groundClearance: 1.05,
    engineOffsets: [
      [-2.1, 1.85, 8.2],
      [2.1, 1.85, 8.2],
    ],
  }),
});

export const DEFAULT_SHIP_ID = 'light_fighter';
const DEFAULT_SPACE_URL = 'http://127.0.0.1:5180/';
const DEFAULT_PLANET_URL = 'http://127.0.0.1:8000/';
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function sanitizeBridgeUrl(candidate, fallback) {
  if (!candidate || typeof candidate !== 'string') return fallback;
  try {
    const base = typeof location !== 'undefined' ? location.href : fallback;
    const parsed = new URL(candidate, base);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return fallback;
    const sameOrigin = typeof location !== 'undefined' && parsed.origin === location.origin;
    const isLoopback = LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
    if (!sameOrigin && !isLoopback) return fallback;
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return fallback;
  }
}

function safeStorage() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function normalizeShipId(candidate) {
  return candidate && Object.prototype.hasOwnProperty.call(FLEET_SHIPS, candidate)
    ? candidate
    : DEFAULT_SHIP_ID;
}

export function readBridgeState() {
  const qs = typeof location !== 'undefined'
    ? new URLSearchParams(location.search)
    : new URLSearchParams();
  let stored = {};
  try {
    const raw = safeStorage()?.getItem(BRIDGE_STORAGE_KEY);
    if (raw) stored = JSON.parse(raw) || {};
  } catch {
    stored = {};
  }
  const shipId = normalizeShipId(qs.get('ship') || stored.shipId);
  const cosmosSeed = qs.get('seed') || stored.cosmosSeed || 'LAST-LIGHT-01';
  const spaceEscapeUrl = sanitizeBridgeUrl(qs.get('spaceUrl') || stored.spaceEscapeUrl, DEFAULT_SPACE_URL);
  const planetCoreUrl = sanitizeBridgeUrl(qs.get('planetUrl') || stored.planetCoreUrl, DEFAULT_PLANET_URL);
  return {
    shipId,
    cosmosSeed,
    spaceEscapeUrl,
    planetCoreUrl,
    lastProject: stored.lastProject || 'planet-core',
    updatedAt: stored.updatedAt || Date.now(),
  };
}

export function writeBridgeState(patch = {}) {
  const next = {
    ...readBridgeState(),
    ...patch,
    updatedAt: Date.now(),
  };
  next.shipId = normalizeShipId(next.shipId);
  next.spaceEscapeUrl = sanitizeBridgeUrl(next.spaceEscapeUrl, DEFAULT_SPACE_URL);
  next.planetCoreUrl = sanitizeBridgeUrl(next.planetCoreUrl, DEFAULT_PLANET_URL);
  try {
    safeStorage()?.setItem(BRIDGE_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota / private mode failures.
  }
  return next;
}

export function getActiveShipSpec() {
  const state = readBridgeState();
  return FLEET_SHIPS[state.shipId];
}

export function nextShipId(currentId) {
  const ids = Object.keys(FLEET_SHIPS);
  const idx = ids.indexOf(normalizeShipId(currentId));
  return ids[(idx + 1) % ids.length];
}

export function buildSpaceEscapeJumpUrl(extra = {}) {
  const state = writeBridgeState({ ...extra, lastProject: 'planet-core' });
  const safeBase = sanitizeBridgeUrl(state.spaceEscapeUrl, DEFAULT_SPACE_URL);
  const target = new URL(safeBase);
  target.searchParams.set('ship', state.shipId);
  target.searchParams.set('seed', state.cosmosSeed);
  target.searchParams.set('from', 'planet-core');
  if (typeof location !== 'undefined') {
    const safeSelf = sanitizeBridgeUrl(`${location.origin}${location.pathname}`, DEFAULT_PLANET_URL);
    target.searchParams.set('planetUrl', safeSelf);
  }
  return target.toString();
}

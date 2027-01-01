// Shared dynamic runtime bridge client for LAST LIGHT space-escape.
// Syncs active cosmos seed, fleet ship ID, and two-way jump URLs with
// frontend/planet-core via localStorage ("lastlight.bridge.v1") and URL params.

export const BRIDGE_STORAGE_KEY = "lastlight.bridge.v1";

export type FleetShipId = "light_fighter" | "intergalactic";

export interface UnifiedBridgeState {
  shipId: FleetShipId;
  cosmosSeed: string;
  spaceEscapeUrl: string;
  planetCoreUrl: string;
  lastProject: "space-escape" | "planet-core";
  updatedAt: number;
}

const DEFAULT_SPACE_URL = "http://127.0.0.1:5180/";
const DEFAULT_PLANET_URL = "http://127.0.0.1:8000/";
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

function normalizeShip(value: string | null | undefined): FleetShipId {
  return value === "intergalactic" ? "intergalactic" : "light_fighter";
}

export function sanitizeBridgeUrl(candidate: string | null | undefined, fallback: string): string {
  if (!candidate) return fallback;
  try {
    const base = typeof location !== "undefined" ? location.href : fallback;
    const parsed = new URL(candidate, base);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return fallback;
    const sameOrigin = typeof location !== "undefined" && parsed.origin === location.origin;
    const isLoopback = LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
    if (!sameOrigin && !isLoopback) return fallback;
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return fallback;
  }
}

export function readUnifiedBridge(): UnifiedBridgeState {
  const qs = typeof location !== "undefined"
    ? new URLSearchParams(location.search)
    : new URLSearchParams();
  let stored: Partial<UnifiedBridgeState> = {};
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(BRIDGE_STORAGE_KEY) : null;
    if (raw) stored = JSON.parse(raw) as Partial<UnifiedBridgeState>;
  } catch {
    stored = {};
  }
  return {
    shipId: normalizeShip(qs.get("ship") || stored.shipId),
    cosmosSeed: qs.get("seed") || stored.cosmosSeed || "2026",
    spaceEscapeUrl: sanitizeBridgeUrl(qs.get("spaceUrl") || stored.spaceEscapeUrl, DEFAULT_SPACE_URL),
    planetCoreUrl: sanitizeBridgeUrl(qs.get("planetUrl") || stored.planetCoreUrl, DEFAULT_PLANET_URL),
    lastProject: stored.lastProject === "planet-core" ? "planet-core" : "space-escape",
    updatedAt: stored.updatedAt || Date.now(),
  };
}

export function writeUnifiedBridge(patch: Partial<UnifiedBridgeState>): UnifiedBridgeState {
  const next: UnifiedBridgeState = {
    ...readUnifiedBridge(),
    ...patch,
    updatedAt: Date.now(),
  };
  next.shipId = normalizeShip(next.shipId);
  next.spaceEscapeUrl = sanitizeBridgeUrl(next.spaceEscapeUrl, DEFAULT_SPACE_URL);
  next.planetCoreUrl = sanitizeBridgeUrl(next.planetCoreUrl, DEFAULT_PLANET_URL);
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(BRIDGE_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // Ignore private-mode storage errors.
  }
  return next;
}

export function hydrateBridgeSeed(input: HTMLInputElement | null): void {
  if (!input) return;
  const qs = typeof location !== "undefined" ? new URLSearchParams(location.search) : null;
  const incoming = qs?.get("seed");
  if (incoming && /^\d+$/.test(incoming)) {
    input.value = incoming;
  }
}

export function buildPlanetCoreJumpUrl(seed: number, shipId: FleetShipId = "light_fighter"): string {
  const rawSelf = typeof location !== "undefined" ? `${location.origin}${location.pathname}` : DEFAULT_SPACE_URL;
  const spaceUrl = sanitizeBridgeUrl(rawSelf, DEFAULT_SPACE_URL);
  const state = writeUnifiedBridge({
    shipId,
    cosmosSeed: String(seed),
    spaceEscapeUrl: spaceUrl,
    lastProject: "space-escape",
  });
  const safeBase = sanitizeBridgeUrl(state.planetCoreUrl, DEFAULT_PLANET_URL);
  const target = new URL(safeBase);
  target.searchParams.set("ship", state.shipId);
  target.searchParams.set("seed", state.cosmosSeed);
  target.searchParams.set("spaceUrl", spaceUrl);
  target.searchParams.set("from", "space-escape");
  return target.toString();
}

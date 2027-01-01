// Authored world definition layered over deterministic generation.
// A galaxy owns one generation seed; sparse body tuning keeps curated changes
// explicit without forking the procedural algorithms.

import { ACTIVE_SCALE, projectSystemScale } from './universe-scale.js';
import { LAST_LIGHT_SYSTEM } from './last-light/planets-catalog.js';

export const ACTIVE_GALAXY_ID = 'milky-way';

const HOME_CLOUD_COVERAGE = 0.64;

export const WORLD_CONFIG = Object.freeze({
  worldId: 'deep-space',
  galaxies: Object.freeze({
    'milky-way': Object.freeze({
      id: 'milky-way',
      name: '银河系',
      seed: 'MILKY-038',
      catalogVersion: 3,
      systemCount: 1024,
      morphology: Object.freeze({
        type: 'barred-spiral',
        majorArms: 2,
        minorArms: 2,
        radiusCells: 52,
        homeRegion: 'spur',
      }),
      blackHoleSystem: Object.freeze({
        id: 'black-hole:sagittarius-a',
        name: '人马座 A*',
        systemName: '银河中心引力观测区',
        catalogId: 'MW CORE-001',
        positionCells: Object.freeze([0, 0, 0]),
      }),
      bodyTuning: Object.freeze({
        // Full-scale LAST LIGHT home system generated from celestial.ts via
        // scripts/generate-last-light-catalog.py (180 km - 5,400 km WebGPU worlds).
        '0,0,0': Object.freeze({
          ...LAST_LIGHT_SYSTEM.bodies,
          // Keep the airless moon of planet-1 as an airless cratered companion.
          'planet-1-moon-0': Object.freeze({
            properName: '月卫 · 静海',
            atmosphere: Object.freeze({
              composition: Object.freeze(['He', 'Ne', 'Ar']),
              pressureBar: 3e-15,
              greenhouseK: 0,
              state: '近真空外逸层',
            }),
          }),
        }),
      }),
    }),
  }),
});

export function getGalaxyConfig(id = ACTIVE_GALAXY_ID) {
  return WORLD_CONFIG.galaxies[id] || WORLD_CONFIG.galaxies[ACTIVE_GALAXY_ID];
}

function finiteParam(params, key) {
  if (!params?.has(key)) return null;
  const value = Number(params.get(key));
  return Number.isFinite(value) ? value : null;
}

export function resolveBodyTuning(options) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('Body tuning requires named options');
  const {
    galaxyId = ACTIVE_GALAXY_ID,
    seed,
    systemId,
    bodyId,
    worldLabParams = null,
  } = options;
  const galaxy = getGalaxyConfig(galaxyId);
  const authored = seed === galaxy.seed
    ? galaxy.bodyTuning?.[systemId]?.[bodyId] || null
    : null;
  const tuning = authored ? { ...authored } : {};

  if (worldLabParams) {
    const targetSystem = worldLabParams.get('system') || '0,0,0';
    const targetBody = worldLabParams.get('body') || 'planet-0';
    if (systemId === targetSystem && bodyId === targetBody) {
      const seaLevelOffset = finiteParam(worldLabParams, 'sea');
      const cloudCoverage = finiteParam(worldLabParams, 'clouds');
      if (seaLevelOffset !== null) tuning.seaLevelOffset = Math.max(-6000, Math.min(6000, seaLevelOffset));
      if (cloudCoverage !== null) tuning.cloudCoverage = Math.max(0, Math.min(0.85, cloudCoverage));
    }
  }

  return tuning;
}

// Apply the sparse authored layer to the astronomy dossier itself. Runtime
// bodies, ephemeris frames and the two-level star-map preview must all consume
// the same tuned spec; applying radius/type only inside Planet construction
// made the 900 km home world remain a 286 km body in the system preview.
export function applySystemBodyTuning(spec, resolveTuning, scale = ACTIVE_SCALE) {
  if (!spec || typeof resolveTuning !== 'function') return spec;
  const tuneBody = (body) => {
    const tuning = resolveTuning(body.bodyId) || null;
    if (!tuning) return body;
    const tuned = { ...body, orbit: body.orbit ? { ...body.orbit } : body.orbit };
    if (typeof tuning.properName === 'string') {
      tuned.properName = tuning.properName;
      tuned.name = tuning.properName;
    }
    if (typeof tuning.latinName === 'string') tuned.latinName = tuning.latinName;
    if (typeof tuning.type === 'string') tuned.type = tuning.type;
    if (Number.isFinite(tuning.radiusMeters)) tuned.radius = Math.max(1000, tuning.radiusMeters);
    if (typeof tuning.oceanProfile === 'string') tuned.oceanProfile = tuning.oceanProfile;
    if (typeof tuning.seaWater === 'string') tuned.seaWater = tuning.seaWater;
    if (typeof tuning.oceanClass === 'string') tuned.oceanClass = tuning.oceanClass;
    if (tuning.atmosphere) tuned.atmosphere = { ...tuning.atmosphere };
    if (tuning.clouds) tuned.clouds = { ...tuning.clouds };
    if (tuning.ringSystem) tuned.ringSystem = { ...tuning.ringSystem };
    if (tuned.orbit && Number.isFinite(tuning.orbitRadiusMeters)) {
      const previousRadius = Math.max(1, tuned.orbit.renderRadius || tuning.orbitRadiusMeters);
      tuned.orbit.renderRadius = Math.max(1000, tuning.orbitRadiusMeters);
      if (Number.isFinite(tuned.orbit.periodHours)) {
        tuned.orbit.periodHours *= Math.pow(tuned.orbit.renderRadius / previousRadius, 1.5);
      }
    }
    return tuned;
  };
  const isHome = spec.id === '0,0,0' || spec.systemId === '0,0,0' || spec.latinName === 'Faraday';
  const renamed = isHome
    ? {
        ...spec,
        properName: '余晖',
        latinName: 'Last Light',
        name: LAST_LIGHT_SYSTEM.systemName,
      }
    : spec;
  return projectSystemScale({
    ...renamed,
    bodies: (spec.bodies || []).map(tuneBody),
    compactObjects: (spec.compactObjects || []).map(tuneBody),
  }, scale);
}

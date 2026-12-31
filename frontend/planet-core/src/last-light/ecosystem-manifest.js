// Unified runtime registry for LAST LIGHT integrations inside planet-core:
// exposes ship fleet, cross-project bridge, WFC outpost generator, ZzFX audio,
// PBR reflection telemetry, and 18-library integration status.

import {
  FLEET_SHIPS,
  buildSpaceEscapeJumpUrl,
  getActiveShipSpec,
  nextShipId,
  readBridgeState,
  writeBridgeState,
} from './project-bridge.js';
import { generateWfcOutpost } from './wfc-outpost.js';
import { ZZFX_PRESETS, playZzfxPreset, zzfxSamples } from './zzfx.js';
import { animateWarpTransition } from './ui-motion.js';

export const ECOSYSTEM_INTEGRATION = Object.freeze({
  activeInPlanetCore: [
    'Three.js (0.188.0 WebGPU)',
    'Native WGSL Postprocessing (FSR/SMAA/Bloom/Exposure)',
    'LYGIA-calibrated PBR Fresnel & Reflections (src/last-light/pbr-reflection-boost.js)',
    'Procedural Terrains & Landforms (src/landform/)',
    'Procedural Vegetation & Trees (src/vegetation/)',
    'WGSL Ocean/Cloud/Weather Fluid Fields (src/cloud/, src/webgpu/)',
    'WaveFunctionCollapse Outpost Solver (src/last-light/wfc-outpost.js)',
    'ZzFX Procedural SFX (src/last-light/zzfx.js)',
    'Smooth Camera & Eased UI Motion (src/last-light/ui-motion.js + OrbitControls)',
  ],
  activeInSpaceEscape: [
    'Three.js (0.185.1 WebGL)',
    'Postprocessing (EffectComposer + UnrealBloomPass + DiamondDustBokehPass)',
    'Rapier (@dimforge/rapier3d-compat)',
    'GSAP (UI & Camera Motion)',
  ],
  optionalPhase2Hooks: ['Spark (3DGS)', '00GameDevs VFX', 'nipplejs'],
  excludedCompetingEngines: ['Babylon.js', 'PlayCanvas', 'LittleJS', 'Q1K3'],
});

export function createLastLightApi(getShipPbrSummary = () => null) {
  const initialBridge = readBridgeState();
  const initialOutpost = generateWfcOutpost({ seed: initialBridge.cosmosSeed, width: 5, height: 5 });

  return {
    fleet: FLEET_SHIPS,
    ecosystem: ECOSYSTEM_INTEGRATION,
    getBridgeState: readBridgeState,
    setBridgeState: writeBridgeState,
    getActiveShip: getActiveShipSpec,
    getShipPbrSummary,
    getWfcOutpost: (seed = readBridgeState().cosmosSeed) => generateWfcOutpost({ seed, width: 5, height: 5 }),
    initialOutpost,
    playSfx: playZzfxPreset,
    zzfxPresets: Object.keys(ZZFX_PRESETS),
    testZzfxBuffer: () => zzfxSamples(...ZZFX_PRESETS.uiClick).length,
    switchShip(targetId) {
      const current = readBridgeState().shipId;
      const chosen = targetId || nextShipId(current);
      const saved = writeBridgeState({ shipId: chosen });
      playZzfxPreset('shipSwitch');
      if (typeof location !== 'undefined') {
        const url = new URL(location.href);
        url.searchParams.set('ship', saved.shipId);
        animateWarpTransition(`SWITCHING SHIP // ${FLEET_SHIPS[saved.shipId].callsign}`, () => {
          location.href = url.toString();
        });
      }
      return saved;
    },
    jumpToSpaceEscape() {
      playZzfxPreset('warpJump');
      const targetUrl = buildSpaceEscapeJumpUrl();
      if (typeof location !== 'undefined') {
        animateWarpTransition('JUMPING TO ECHO BASIN // CO-OP', () => {
          location.href = targetUrl;
        });
      }
      return targetUrl;
    },
  };
}

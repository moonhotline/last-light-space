import { weatherMaterials } from "./weathering";
import { AdventureView, type FiringTool } from "./adventure-view";
import { missionObjective } from "../shared/objectives";
import { celestialCockpitPose, celestialFlightFrame } from "../shared/celestial-flight";
import { InterplanetarySystem, computeCelestialAlignment } from "./interplanetary";
import { cosmicAudio } from "./sound-engine";
import { HOME_PLANET_SPHERE } from "../shared/colliders";
import * as THREE from "three";
import { createGltfLoader } from "./gltf-loader";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { DiamondDustBokehPass } from "./diamond-dust-bokeh";
import {
  groundAt,
  hash,
  BEACON_SITES,
  CRYSTALS,
  SCENIC_SITES,
  SPAWN,
  WORLD_SIZE,
  clamp,
  smooth,
  type Vec,
} from "../shared/map";
import { PLAYER_COLORS, type Snapshot, type Player } from "../shared/types";
import type { MovementWorld } from "../shared/physics";
import { PortalView } from "./portal-view";
import { SPAWN_FLEET, SHIP_VFX_SPEED_REF, FIGHTER_POS } from "../shared/adventure-data";
import { GameEventBus, type TitleCameraShotId } from "../shared/event-bus";
import { GAME_CONFIG, type FsrMode } from "../shared/game-config";
import { DynamicIblController } from "./dynamic-ibl";
import { createCinematicLutPass, type CinematicLutHandle } from "./cinematic-lut";
import { Fsr1Upscaler, type FsrStats } from "./fsr1-pass";
import { playerUp, eyePosition, viewOrientation } from "../shared/surface";
import { equipmentModel } from "./equipment-model";
import { detailRifle } from "./equipment-detail";
import type { PortalColor } from "../shared/portals";
import { StardustParallaxStream } from "./stardust-stream";
import {
  BASIC_VERTEX_SHADER,
  buildBasinEnvironment,
  buildCosmicSky,
  buildThermalUpdrafts,
  glowMaterial,
} from "./world-environment";
import { AvatarSystem } from "./avatar-system";
import { PlanetPoiRenderer } from "./planet-poi-renderer";
import { EcologyRenderer } from "./ecology-renderer";
import { PlanetaryWeatherSystem } from "./weather-system";
import {
  DEFAULT_ATMOSPHERE_DIRECTOR_STATE,
  evaluateAtmosphereLighting,
  type AtmosphereDirectorState,
  type EvaluatedAtmosphere,
} from "../shared/atmosphere-director";
import type { WeatherSurfaceUniforms } from "./weather-surface-shader";
import { NightCampLightingSystem } from "./night-camp-lighting";
import { LivingWorldRenderer } from "./living-world-renderer";
import { classifySurfaceMaterial, isInsideAcousticStructure } from "../shared/audio-acoustics";
import { planetarySoundscape } from "./soundscape-engine";
import { ComputeWorkerClient } from "./compute-worker";
import { SOLAR_SYSTEM, celestialCapture, getActiveCosmosSeed } from "../shared/celestial";
import type { PlanetPoiKind } from "../shared/planet-topology";
import {
  createRadialGlowTexture,
  loadGltfWithRetry,
  resolvePilotFlightState,
  type PilotFlightFlags,
} from "./asset-loader";

export type Equipment = "none" | "rifle" | "grapple" | "camera" | "portal";
const COLORS = PLAYER_COLORS.map((c) => c.hex);
const v3 = (v: Vec) => new THREE.Vector3(v.x, v.y, v.z);
const CRYSTAL_FALLBACK = CRYSTALS.map((c) => ({ ...c, readyAt: 0 }));
const SHADOW_WORLD_SPAN = 190;
const SHADOW_TEXEL_SIZE = SHADOW_WORLD_SPAN / 2048;
const _shadowTarget = new THREE.Vector3();
const _sunOffset = new THREE.Vector3();
const _scratchVel = new THREE.Vector3();
const _scratchSkyColor = new THREE.Color();
const _scratchSunDir = new THREE.Vector3(-0.65, 0.45, -0.52).normalize();
const _scratchKeyDir = new THREE.Vector3(-0.65, 0.45, -0.52).normalize();
const _scratchProject = new THREE.Vector3();
const _worldUp = new THREE.Vector3(0, 1, 0);
const _shipTargetPos = new THREE.Vector3();
const _shipPos = new THREE.Vector3();
const _localUp = new THREE.Vector3();
const _shipForward = new THREE.Vector3();
const _idealFocus = new THREE.Vector3();
const _idealCamPos = new THREE.Vector3();
const _idealOffset = new THREE.Vector3();
const _focusOffset = new THREE.Vector3();
const _prevCamOffset = new THREE.Vector3();
const _prevFocusOffset = new THREE.Vector3();
const _camOffset = new THREE.Vector3();
const _camDesired = new THREE.Vector3();
const _camProbe = new THREE.Vector3();
const _titleGoalPos = new THREE.Vector3();
const _titleGoalTarget = new THREE.Vector3();
const _lookAhead = new THREE.Vector3();
const _camForward = new THREE.Vector3();
const _camRight = new THREE.Vector3();
const _camUpVec = new THREE.Vector3();
const MAX_PARTICLES = 240;
const DEFAULT_BLOOM_THRESHOLD = 1.18;
const DEFAULT_BLOOM_RADIUS = 0.52;

interface Particle {
  p: THREE.Vector3;
  v: THREE.Vector3;
  life: number;
  max: number;
  size: number;
  color: THREE.Color;
}

export class GameView {
  scene = new THREE.Scene();
  private portals: PortalView;
  skyScene = new THREE.Scene();
  skyCamera = new THREE.PerspectiveCamera(66, 1, 100, 30000);
  camera = new THREE.PerspectiveCamera(66, 1, 0.1, 30000);
  renderer: THREE.WebGLRenderer;
  composer: EffectComposer;
  bloom: UnrealBloomPass;
  diamondDustBokeh: DiamondDustBokehPass;
  private readonly onResize = () => this.resize();
  private eventUnsubs: Array<() => void> = [];
  private disposed = false;
  private particleCursor = 0;
  private readonly markerRingGeo = new THREE.TorusGeometry(2, 0.06, 8, 48);
  private readonly markerRingMat = glowMaterial(0xffce90, 0.8);
  private readonly markerRayGeo = new THREE.CylinderGeometry(0.045, 0.045, 18, 6);
  private readonly markerRayMat = glowMaterial(0xffce90, 0.6);
  sky = new THREE.Group();
  earth = new THREE.Group();
  moon = new THREE.Group();
  private flightPosition: THREE.Vector3 | null = null;
  private flightShipKind: string | null = null;
  readonly events = new GameEventBus();
  titleCameraShot: TitleCameraShotId = "pad-horizon";
  private titleCamPos = new THREE.Vector3();
  private titleCamTarget = new THREE.Vector3();
  private titleCamInitialized = false;
  sun = new THREE.DirectionalLight(0xffe2b3, 3.1);
  hemiLight = new THREE.HemisphereLight(0x8db4d8, 0x222f3a, 1.8);
  atmosphereState: AtmosphereDirectorState = { ...DEFAULT_ATMOSPHERE_DIRECTOR_STATE };
  lastAtmosphere: EvaluatedAtmosphere = evaluateAtmosphereLighting(DEFAULT_ATMOSPHERE_DIRECTOR_STATE);
  nightCamp!: NightCampLightingSystem;
  livingWorld!: LivingWorldRenderer;
  computeClient = new ComputeWorkerClient();
  private weatherSurfaceUniforms: WeatherSurfaceUniforms | null = null;
  private skySunOrb: THREE.Mesh | null = null;
  private skySunHalo: THREE.Sprite | null = null;
  private compileDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  ready = false;
  externalEvents = false;
  frames = 0;
  thirdPerson = true;
  cameraOverride: { position: THREE.Vector3; lookAt: THREE.Vector3 } | null = null;
  effects = matchMedia("(prefers-reduced-motion: reduce)").matches
    ? 0
    : GAME_CONFIG.camera.defaultEffects;
  listener: THREE.AudioListener | null = null;
  jetGain: GainNode | null = null;
  jetFilter: BiquadFilterNode | null = null;
  private jetSource: AudioBufferSourceNode | null = null;
  astronaut = new THREE.Group();
  astronautAnimations: THREE.AnimationClip[] = [];
  hoverboardAsset: THREE.Group | null = null;
  rifleAsset: THREE.Group | null = null;
  grappleAsset: THREE.Group | null = null;
  cameraAsset: THREE.Group | null = null;
  obeliskAsset: THREE.Group | null = null;
  activeWeapon: Equipment = "none";
  weaponSwitchTime = 0;
  cameraZoom = 1.0;
  fpRifle: THREE.Group | null = null;
  fpGrapple: THREE.Group | null = null;
  fpCamera: THREE.Group | null = null;
  fpPortal: THREE.Group | null = null;
  private readonly portalLights = new Set<THREE.MeshStandardMaterial>();
  private portalColor: PortalColor = "blue";
  private toolPass: RenderPass;
  private readonly toolScene = new THREE.Scene();
  private readonly toolCamera = new THREE.PerspectiveCamera(66, 1, 0.04, 8);
  private readonly grappleMuzzlePosition = new THREE.Vector3();
  toolModel = new THREE.Group();
  private rifleEnvironment: THREE.WebGLRenderTarget | null = null;
  private flash = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: createRadialGlowTexture(),
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    }),
  );
  private firingTool: FiringTool | null = null;
  private flashAge = Infinity;
  private rifleNoise: AudioBuffer | null = null;
  private rifleFill = new THREE.PointLight(0xfff5e8, 0.45, 2, 2);
  interplanetary: InterplanetarySystem;
  stardustStream: StardustParallaxStream;
  flightSpringArm = {
    focus: new THREE.Vector3(),
    position: new THREE.Vector3(),
    roll: 0,
    pitch: 0,
    boostLag: 0,
    initialized: false,
  };
  private homePlanetCloudUniforms: { time: { value: number }; opacity: { value: number } } | null = null;
  private riftUniforms: { time: { value: number } } | null = null;
  private homePlanetLimbUniforms: { intensity: { value: number } } | null = null;
  private homePlanetAtmoUniforms: { intensity: { value: number } } | null = null;
  private skyStarUniforms: { time: { value: number } } | null = null;
  private skyDomeUniforms: {
    spaceFactor: { value: number };
    uSunDir: { value: THREE.Vector3 };
    uZenithColor: { value: THREE.Color };
    uHorizonColor: { value: THREE.Color };
    uNightFactor: { value: number };
  } | null = null;
  private lastShipCollisionId = 0;
  private lastBoosting = false;
  private lastWarpUntil = 0;
  private flightShake = 0;
  trauma = 0;
  hitStopTimer = 0;
  private earthriseStingerPlayed = false;
  private atmoBreakStingerPlayed = false;
  private atmoBreakArmed = false;
  private currentShadowSpan: number = GAME_CONFIG.camera.shadowSpanOnFoot;
  private ibl: DynamicIblController;
  private lutHandle: CinematicLutHandle;
  fsr: Fsr1Upscaler;
  private contactShadowTex: THREE.Texture | null = null;
  private contactShadowMat: THREE.MeshBasicMaterial | null = null;
  private playerContactShadow: THREE.Mesh;
  private shipContactShadow: THREE.Mesh;
  private compiling = false;
  private avatarSystem: AvatarSystem;
  poiRenderer: PlanetPoiRenderer;
  ecologyRenderer: EcologyRenderer;
  weatherSystem: PlanetaryWeatherSystem;
  private poiTemplates = new Map<PlanetPoiKind, THREE.Object3D>();
  private lastDiscoveryCount = 0;

  beacons: THREE.Group[] = [];
  beaconBeams: THREE.Mesh[] = [];
  crystals: THREE.InstancedMesh;
  crystalHalo: THREE.InstancedMesh;
  thermalGroups: THREE.Group[] = [];
  markers = new Map<string, THREE.Group>();
  raycaster = new THREE.Raycaster();
  terrain!: THREE.Mesh;
  particlePoints: THREE.Points;
  particles: Particle[] = Array.from({ length: MAX_PARTICLES }, () => ({
    p: new THREE.Vector3(),
    v: new THREE.Vector3(),
    life: 0,
    max: 1,
    size: 0,
    color: new THREE.Color(),
  }));
  particlePositions = new Float32Array(MAX_PARTICLES * 3);
  particleColors = new Float32Array(MAX_PARTICLES * 3);
  particleSizes = new Float32Array(MAX_PARTICLES);
  lastCollected = 0;
  lastLanding = 0;
  lastDash = 0;
  lastLevel = 0;
  lastY = 0;
  shake = 0;
  jetTimer = 0;
  footTimer = 0;
  lastMe = "";
  cameraObstructed = false;
  cameraRange = 8;
  adventure: AdventureView;
  private dummy = new THREE.Object3D();
  private cinematic: ShaderPass;
  private baseBloomStrength = 0.26;

  get avatars() {
    return this.avatarSystem.avatars;
  }

  get avatarMixers() {
    return this.avatarSystem.mixers;
  }

  constructor(public canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: "high-performance",
      preserveDrawingBuffer: false,
    });
    this.portals = new PortalView(this.scene, this.skyScene, this.renderer);
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.94;
    this.renderer.shadowMap.enabled = true;
    this.scene.fog = new THREE.FogExp2(0x0c141d, 0.00004);
    this.scene.add(this.hemiLight);
    this.sun.position.set(-240, 190, -140);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    Object.assign(this.sun.shadow.camera, {
      left: -95,
      right: 95,
      top: 95,
      bottom: -95,
      near: 1,
      far: 600,
    });
    this.sun.shadow.bias = -0.00025;
    this.sun.shadow.normalBias = 0.22;
    this.scene.add(this.sun, this.sun.target, this.camera);

    this.rifleFill.name = "rifle_point_light";
    this.rifleFill.position.set(-0.3, 0.15, 0.05);
    this.toolModel.add(this.rifleFill);
    this.toolCamera.add(this.toolModel);
    this.toolScene.add(this.toolCamera, new THREE.HemisphereLight(0xd8ebff, 0x41444c, 1.5));
    const toolKey = new THREE.DirectionalLight(0xe6f1ff, 1.6);
    toolKey.position.set(-1, 2, 1);
    this.toolScene.add(toolKey);

    this.stardustStream = new StardustParallaxStream();
    this.scene.add(this.stardustStream.group);
    this.ibl = new DynamicIblController(this.renderer);
    this.fsr = new Fsr1Upscaler(this.renderer);
    this.contactShadowTex = this.createContactShadowTexture();
    this.contactShadowMat = new THREE.MeshBasicMaterial({
      map: this.contactShadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.55,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });
    const csGeo = new THREE.PlaneGeometry(1, 1);
    this.playerContactShadow = new THREE.Mesh(csGeo, this.contactShadowMat);
    this.playerContactShadow.rotation.x = -Math.PI / 2;
    this.playerContactShadow.scale.set(2.4, 2.4, 1);
    this.playerContactShadow.visible = false;
    this.shipContactShadow = new THREE.Mesh(csGeo, this.contactShadowMat);
    this.shipContactShadow.rotation.x = -Math.PI / 2;
    this.shipContactShadow.scale.set(12, 12, 1);
    this.shipContactShadow.visible = false;
    this.scene.add(this.playerContactShadow, this.shipContactShadow);
    this.avatarSystem = new AvatarSystem(this.scene, (p, n, c, s) => this.burst(p, n, c, s));
    this.poiRenderer = new PlanetPoiRenderer(this.scene);
    this.ecologyRenderer = new EcologyRenderer(this.scene);
    this.weatherSystem = new PlanetaryWeatherSystem(this.scene);
    this.nightCamp = new NightCampLightingSystem(this.scene);
    this.livingWorld = new LivingWorldRenderer(this.scene);

    this.buildSky();

    const env = buildBasinEnvironment();
    this.terrain = env.terrain;
    this.riftUniforms = env.riftUniforms;
    this.weatherSurfaceUniforms = env.weatherSurfaceUniforms;
    this.homePlanetCloudUniforms = env.cloudUniforms;
    this.homePlanetLimbUniforms = env.limbUniforms;
    this.homePlanetAtmoUniforms = env.atmoUniforms;
    this.scene.add(this.terrain, env.riftAtmosphere);
    requestAnimationFrame(() => {
      this.scene.add(env.rocks);
      requestAnimationFrame(() => {
        this.scene.add(env.homePlanetGroup);
        void this.compilePipeline();
      });
    });

    const crystalMat = new THREE.MeshStandardMaterial({
      color: 0x95f5ff,
      emissive: 0x4acded,
      emissiveIntensity: 1.3,
      metalness: 0.45,
      roughness: 0.2,
    });
    this.crystals = new THREE.InstancedMesh(
      new THREE.OctahedronGeometry(0.5, 0),
      crystalMat,
      CRYSTALS.length,
    );
    this.crystalHalo = new THREE.InstancedMesh(
      new THREE.OctahedronGeometry(0.8, 0),
      glowMaterial(0x65daff, 0.12),
      CRYSTALS.length,
    );
    this.crystals.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.crystalHalo.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.crystals.frustumCulled = false;
    this.crystalHalo.frustumCulled = false;
    this.scene.add(this.crystals, this.crystalHalo);

    this.thermalGroups = buildThermalUpdrafts(this.scene);

    this.adventure = new AdventureView(
      this.scene,
      (p, n, c, s) => this.burst(p, n, c, s),
      (n, p) => this.sound(n, p),
      (kind, color) => this.muzzleFeedback(kind, color),
    );
    this.interplanetary = new InterplanetarySystem(this.scene, this.camera);
    this.interplanetary.setComputeGenerator(this.computeClient);
    this.interplanetary.setShipReference(this.adventure.ship);

    const pg = new THREE.BufferGeometry();
    pg.setAttribute("position", new THREE.BufferAttribute(this.particlePositions, 3));
    pg.setAttribute("color", new THREE.BufferAttribute(this.particleColors, 3));
    pg.setAttribute("size", new THREE.BufferAttribute(this.particleSizes, 1));
    this.particlePoints = new THREE.Points(
      pg,
      new THREE.ShaderMaterial({
        vertexColors: true,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        vertexShader: `attribute float size; varying vec3 vColor; void main(){vColor=color;vec4 p=modelViewMatrix*vec4(position,1.);gl_Position=projectionMatrix*p;gl_PointSize=clamp(size*420./max(1.,-p.z),0.,85.);}`,
        fragmentShader: `varying vec3 vColor;void main(){float d=length(gl_PointCoord-.5)*2.;if(d>1.)discard;gl_FragColor=vec4(vColor,pow(1.-d,2.));}`,
      }),
    );
    this.particlePoints.frustumCulled = false;
    this.scene.add(this.particlePoints);

    this.renderer.info.autoReset = false;
    const isWebGL2 = Boolean(this.renderer.capabilities?.isWebGL2);
    // Use non-MSAA HalfFloat composer buffers: multisampled (samples: 4) HalfFloat
    // targets + UnrealBloomPass trigger black frames and GL_INVALID_OPERATION on
    // resize under WebGL2/ANGLE-Metal (especially when switching FSR internal sizes).
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.skyScene, this.skyCamera));
    const worldPass = new RenderPass(this.scene, this.camera);
    worldPass.clear = false;
    worldPass.clearDepth = true;
    this.composer.addPass(worldPass);
    // Half-res Shirley concentric-disk optical bokeh (auto-disabled outside diamond_dust views)
    this.diamondDustBokeh = new DiamondDustBokehPass(800, 600);
    this.composer.addPass(this.diamondDustBokeh);
    // First-person props have their own depth buffer and never intersect world geometry.
    this.toolPass = new RenderPass(this.toolScene, this.toolCamera);
    this.toolPass.clear = false;
    this.toolPass.clearDepth = true;
    this.composer.addPass(this.toolPass);
    this.bloom = new UnrealBloomPass(
      new THREE.Vector2(800, 600),
      0.26,
      DEFAULT_BLOOM_RADIUS,
      DEFAULT_BLOOM_THRESHOLD,
    );
    this.composer.addPass(this.bloom);
    // OutputPass runs BEFORE LUT & FSR 1.0 so color grading and EASU/RCAS operate in perceptual LDR space.
    this.composer.addPass(new OutputPass());
    this.lutHandle = createCinematicLutPass(isWebGL2);
    this.cinematic = this.lutHandle.pass;
    this.composer.addPass(this.cinematic);
    this.wireEventFeedback();
    this.resize();
    addEventListener("resize", this.onResize);
  }

  private createContactShadowTexture(): THREE.CanvasTexture | null {
    if (typeof document === "undefined") return null;
    const c = document.createElement("canvas");
    c.width = 64;
    c.height = 64;
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    const g = ctx.createRadialGradient(32, 32, 4, 32, 32, 30);
    g.addColorStop(0, "rgba(6, 10, 16, 0.72)");
    g.addColorStop(0.55, "rgba(6, 10, 16, 0.28)");
    g.addColorStop(1, "rgba(6, 10, 16, 0.0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(c);
    tex.needsUpdate = true;
    return tex;
  }

  addTrauma(amount: number): void {
    if (!Number.isFinite(amount) || amount <= 0) return;
    this.trauma = Math.min(1, this.trauma + amount);
  }

  triggerHitStop(durationSec: number): void {
    if (this.effects <= 0 || !Number.isFinite(durationSec) || durationSec <= 0) return;
    this.hitStopTimer = Math.min(0.12, Math.max(this.hitStopTimer, durationSec));
  }

  consumeHitStop(realDt: number): number {
    const safeDt = Math.max(0, realDt);
    if (this.hitStopTimer <= 0) return safeDt;
    const absorbed = Math.min(this.hitStopTimer, safeDt);
    this.hitStopTimer -= absorbed;
    return Math.max(0, safeDt - absorbed);
  }

  setFsrMode(mode: FsrMode): FsrStats {
    const stats = this.fsr.setMode(mode);
    this.resize();
    return stats;
  }

  getFsrStats(): FsrStats {
    return this.fsr.getStats();
  }

  private presentFrame(dt: number): void {
    if (!this.fsr.active || !this.fsr.inputTarget) {
      this.lutHandle.pass.enabled = true;
      this.composer.renderToScreen = true;
      this.composer.render(dt);
      return;
    }
    // Render 3D + bloom + OutputPass into composer, then run LUT pass directly into
    // a clean non-MSAA UnsignedByte inputTarget so EASU/RCAS sample crisp LDR pixels.
    this.lutHandle.pass.enabled = false;
    this.composer.renderToScreen = false;
    this.composer.render(dt);
    this.lutHandle.pass.enabled = true;
    this.lutHandle.pass.renderToScreen = false;
    this.lutHandle.pass.render(
      this.renderer,
      this.fsr.inputTarget,
      this.composer.readBuffer,
      dt,
      false,
    );
    this.fsr.upscale();
  }

  private lastEventPlayerPos: Vec | null = null;
  private lastEventBodyId: string | null = null;

  private wireEventFeedback() {
    for (const off of this.eventUnsubs) off();
    this.eventUnsubs = [
      this.events.on("crystal:collected", ({ combo }) => {
        this.sound("pickup", 1 + Math.min(combo, 8) * 0.09);
        if (this.lastEventPlayerPos) this.burst(this.lastEventPlayerPos, 18, 0x94eeff, 10);
      }),
      this.events.on("beacon:activated", () => {
        this.sound("beacon");
        this.addTrauma(0.55);
        this.triggerHitStop(GAME_CONFIG.locomotion.hitStopBeaconSec);
        planetarySoundscape.playStinger("beacon_lit");
      }),
      this.events.on("ship:collision", ({ intensity }) => {
        this.addTrauma(0.45 + intensity * 0.5);
        this.triggerHitStop(GAME_CONFIG.locomotion.hitStopCollisionSec);
        planetarySoundscape.duckMusic(Math.min(0.7, 0.3 + intensity * 0.35), 900);
      }),
      this.events.on("ship:boost_ignited", () => {
        this.addTrauma(0.22);
        planetarySoundscape.duckMusic(0.22, 480);
      }),
      this.events.on("ship:warp_transit", () => {
        this.sound("portal-transit");
        this.addTrauma(0.65);
        this.triggerHitStop(GAME_CONFIG.locomotion.hitStopWarpSec);
        planetarySoundscape.duckMusic(0.65, 1300);
      }),
      this.events.on("poi:discovered", () => {
        planetarySoundscape.playStinger("planet_discovered");
        if (this.lastEventPlayerPos) {
          this.interplanetary.triggerScanPulse(this.lastEventPlayerPos, this.lastEventBodyId);
        }
      }),
    ];
  }

  scheduleCompilePipeline(delayMs = 220) {
    if (this.compileDebounceTimer !== null) {
      clearTimeout(this.compileDebounceTimer);
    }
    this.compileDebounceTimer = setTimeout(() => {
      this.compileDebounceTimer = null;
      void this.compilePipeline();
    }, delayMs);
  }

  setAtmosphereState(partial: Partial<AtmosphereDirectorState>): AtmosphereDirectorState {
    this.atmosphereState = { ...this.atmosphereState, ...partial };
    this.lastAtmosphere = evaluateAtmosphereLighting(
      this.atmosphereState,
      this.weatherSystem.lastWeather ?? undefined,
    );
    return { ...this.atmosphereState };
  }

  setTitleCameraShot(shot: TitleCameraShotId) {
    if (this.titleCameraShot === shot) return;
    this.titleCameraShot = shot;
    const labels: Record<TitleCameraShotId, string> = {
      "pad-horizon": "停机坪 · 双星地平线",
      "orbital-gate": "北星门 · 轨道远眺",
      "rift-citadel": "熔岩裂谷 · 地热深渊",
    };
    this.events.emit("camera:shot_changed", { shotId: shot, label: labels[shot] });
  }

  getAtmosphereState(): AtmosphereDirectorState {
    return { ...this.atmosphereState };
  }

  placeTreeAndRerouteRoad(x?: number, z?: number) {
    const mid = this.livingWorld.getRoadMidpoint();
    const tx = x ?? mid.x;
    const tz = z ?? mid.z;
    const sol = this.livingWorld.placeObstacleAndReroute(tx, tz, 2.4, "tree");
    this.sound("mark", 1.15);
    return sol;
  }

  plantFloraColony(x?: number, z?: number) {
    const mid = this.livingWorld.getRoadMidpoint();
    const px = x ?? mid.x + 8;
    const pz = z ?? mid.z - 6;
    const count = this.livingWorld.plantColonyAt(px, pz, "sun_frond");
    this.sound("pickup", 1.25);
    return count;
  }

  async runWasmTerrainBenchmark() {
    const t0 = performance.now();
    const w = 64;
    const h = 64;
    const heights = new Float32Array(w * h);
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        heights[j * w + i] = groundAt((i - w / 2) * 3, (j - h / 2) * 3 + 300);
      }
    }
    const [backend, eroded, patch] = await Promise.all([
      this.computeClient.getBackend(),
      this.computeClient.erodeHeightfield(heights, w, h, 4000, 2026),
      this.computeClient.generateCdlodPatch(32, 0, 300, 180, 0, 2026),
    ]);
    return {
      backend,
      elapsedMs: Number((performance.now() - t0).toFixed(2)),
      erodedVolume: Number(eroded.erodedVolume.toFixed(3)),
      patchVertices: patch.positions.length / 3,
    };
  }

  async compilePipeline() {
    if (this.compiling) return;
    this.compiling = true;
    try {
      await Promise.all([
        this.renderer.compileAsync(this.scene, this.camera),
        this.renderer.compileAsync(this.skyScene, this.skyCamera),
        this.renderer.compileAsync(this.toolScene, this.toolCamera),
      ]);
    } catch {
      /* Fallback if compileAsync is not supported */
    } finally {
      this.compiling = false;
    }
  }

  setWeapon(w: Equipment) {
    if (this.activeWeapon === w) return;
    this.activeWeapon = w;
    this.weaponSwitchTime = 0.25;
    if (w !== "none") this.sound("tool", 1.35);
    if (w === "none") this.avatarSystem.resetUnarmedPose();
  }

  private brightenRifle(root: THREE.Object3D) {
    if (!this.rifleEnvironment) {
      const room = new RoomEnvironment();
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      this.rifleEnvironment = pmrem.fromScene(room, 0.04, 0.1, 100, { size: 64 });
      room.dispose();
      pmrem.dispose();
    }
    root.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      for (const material of Array.isArray(o.material) ? o.material : [o.material]) {
        if (material instanceof THREE.MeshStandardMaterial) {
          material.envMap = this.rifleEnvironment!.texture;
          material.envMapIntensity = 1.0;
          material.needsUpdate = true;
        }
      }
    });
  }

  setPortalColor(color: PortalColor) {
    if (this.portalColor === color) return;
    this.portalColor = color;
    this.updatePortalLights();
  }

  private updatePortalLights() {
    const color = this.portalColor;
    for (const material of this.portalLights) {
      material.color.setHex(color === "blue" ? 0x0b516f : 0x741722);
      material.emissive.setHex(color === "blue" ? 0x139ae9 : 0xff3045);
    }
  }

  private muzzleFeedback(kind: FiringTool, color: number) {
    if (this.thirdPerson || this.activeWeapon !== kind) return;
    const model = kind === "rifle" ? this.fpRifle : this.fpPortal;
    const muzzle = model?.getObjectByName("weapon-muzzle");
    if (!muzzle) return;
    this.firingTool = kind;
    this.flashAge = 0;
    muzzle.add(this.flash);
    this.flash.material.color.setHex(color);

    return this.projectToolPoint(muzzle, new THREE.Vector3());
  }

  private projectToolPoint(point: THREE.Object3D, world: THREE.Vector3) {
    point.getWorldPosition(world);
    const ratio = this.toolCamera.projectionMatrix.elements[5] / this.camera.projectionMatrix.elements[5];
    world.x *= ratio;
    world.y *= ratio;
    return this.camera.localToWorld(world);
  }

  private addMuzzle(model: THREE.Group, x: number, y: number, z: number) {
    const muzzle = new THREE.Object3D();
    muzzle.name = "weapon-muzzle";
    muzzle.position.set(x, y, z).divideScalar(model.scale.x);
    model.add(muzzle);
  }

  private mountFirstPerson(source: THREE.Group, kind: "rifle" | "grapple" | "camera", fitted = false) {
    const size = kind === "rifle" ? 1.12 : kind === "grapple" ? 0.62 : 0.24;
    const model = fitted ? source : equipmentModel(source, size, kind === "camera" ? 0 : Math.PI);
    model.name = `first_person_${kind}`;
    model.userData.asset = kind === "rifle" ? "hmg-379" : kind;
    const pos =
      kind === "camera"
        ? new THREE.Vector3(0.28, -0.14, -0.56)
        : new THREE.Vector3(0.34, -0.22, kind === "rifle" ? -0.85 : -0.68);
    model.position.copy(pos);
    if (kind === "rifle") {
      if (fitted) this.addMuzzle(model, 0.08, 0.094, -0.63);
      else this.addMuzzle(model, 0.078, 0.084, -0.577);
    }
    this.toolModel.add(model);
    if (kind === "grapple") {
      this.addMuzzle(model, 0.012, -0.012, -0.192);
      const light = new THREE.PointLight(0x65e6ff, 0.14, 0.9, 2);
      light.name = "grapple_point_light";
      light.position.set(0, 0.08, 0.2);
      model.add(light);
    }
    model.visible = this.activeWeapon === kind;
    return model;
  }

  buildSky() {
    this.skyScene.add(this.sky);
    const skyResult = buildCosmicSky(this.sky, this.moon, () => this.radialTexture());
    this.skyDomeUniforms = skyResult.skyDomeUniforms;
    this.skyStarUniforms = skyResult.skyStarUniforms;
    this.skySunOrb = skyResult.skySunOrb;
    this.skySunHalo = skyResult.skySunHalo;
  }

  radialTexture(): THREE.Texture | null {
    return createRadialGlowTexture();
  }

  syncSkyCamera() {
    this.sky.position.copy(this.camera.position);
    this.skyCamera.position.copy(this.camera.position);
    this.skyCamera.quaternion.copy(this.camera.quaternion);
    this.skyCamera.fov = this.camera.fov;
    this.skyCamera.aspect = this.camera.aspect;
    this.skyCamera.updateProjectionMatrix();
  }

  atmosphere(parent: THREE.Object3D, r: number, color: number, strength: number) {
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        tint: { value: new THREE.Color(color) },
        strength: { value: strength },
      },
      vertexShader: `varying vec3 n;varying vec3 eye;void main(){vec4 p=modelViewMatrix*vec4(position,1.);eye=-p.xyz;n=normalize(normalMatrix*normal);gl_Position=projectionMatrix*p;}`,
      fragmentShader: `uniform vec3 tint;uniform float strength;varying vec3 n;varying vec3 eye;void main(){float rim=pow(1.-max(0.,dot(normalize(n),normalize(eye))),4.);gl_FragColor=vec4(tint,rim*strength);}`,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    parent.add(new THREE.Mesh(new THREE.SphereGeometry(r * 1.013, 64, 48), mat));
  }

  async load() {
    THREE.DefaultLoadingManager.onError = () => {};
    const loader = createGltfLoader();
    const [
      explorer,
      beacon,
      observatory,
      hoverboardGltf,
      rifleGltf,
      grappleGltf,
      cameraGltf,
      obeliskGltf,
      coreGltf,
    ] = await Promise.all([
      loadGltfWithRetry(loader, "/assets/explorer-v4.glb"),
      loadGltfWithRetry(loader, "/assets/beacon.glb"),
      loadGltfWithRetry(loader, "/assets/observatory.glb"),
      loadGltfWithRetry(loader, "/assets/hoverboard.glb"),
      loadGltfWithRetry(loader, "/assets/kinetic-rifle.glb"),
      loadGltfWithRetry(loader, "/assets/echo-grapple.glb"),
      loadGltfWithRetry(loader, "/assets/survey-camera.glb"),
      loadGltfWithRetry(loader, "/assets/obelisk.glb"),
      loadGltfWithRetry(loader, "/assets/core.glb"),
    ]);

    this.poiTemplates.set("ancient_obelisk", obeliskGltf.scene.clone(true));
    this.poiTemplates.set("ruin_observatory", observatory.scene.clone(true));
    this.poiTemplates.set("survey_beacon", beacon.scene.clone(true));
    this.poiTemplates.set("energy_core", coreGltf.scene.clone(true));

    this.astronaut = explorer.scene;
    this.astronautAnimations = explorer.animations;
    weatherMaterials(this.astronaut);
    this.hoverboardAsset = equipmentModel(hoverboardGltf.scene, 1.3, 0);
    this.rifleAsset = equipmentModel(rifleGltf.scene, 0.95, 0);
    this.brightenRifle(this.rifleAsset);
    this.grappleAsset = equipmentModel(grappleGltf.scene, 0.55, 0);
    // The imported lens faces +Z. Align it with the view camera's -Z axis.
    this.cameraAsset = equipmentModel(cameraGltf.scene, 0.23, Math.PI);
    this.obeliskAsset = obeliskGltf.scene;

    for (const m of [
      this.hoverboardAsset,
      this.rifleAsset,
      this.grappleAsset,
      this.cameraAsset,
      this.obeliskAsset,
    ]) {
      if (m) {
        m.traverse((o) => {
          if (o instanceof THREE.Mesh) {
            o.castShadow = true;
            o.receiveShadow = true;
            o.frustumCulled = false;
          }
        });
        weatherMaterials(m);
      }
    }

    if (this.obeliskAsset) {
      const scenic = new THREE.Group();
      for (const site of SCENIC_SITES) {
        const m = this.obeliskAsset.clone(true);
        m.position.set(site.x, site.y, site.z);
        const s = site.scale * 0.18;
        m.scale.set(s, s, s);
        m.rotation.y = hash(site.x, site.z) * Math.PI * 2;
        scenic.add(m);
      }
      this.scene.add(scenic);
    }

    await this.adventure.load();

    // Background progressive hydration: never block initial launch
    void this.interplanetary.loadAssets(loader).catch((err) => {
      console.warn("Background planetary hydration:", err);
    });

    void loader
      .loadAsync("/assets/portal-gun.glb")
      .then(({ scene }) => {
        const model = equipmentModel(scene, 0.59, 0);
        this.addMuzzle(model, 0, 0.025, -0.309);
        model.name = "first_person_portal";
        model.position.set(0.35, -0.24, -0.69);
        model.rotation.set(-0.095, 0.2, -0.06);
        model.traverse((part) => {
          if (
            part instanceof THREE.Mesh &&
            part.material instanceof THREE.MeshStandardMaterial &&
            part.material.name === "lit"
          ) {
            this.portalLights.add(part.material);
          }
        });
        this.brightenRifle(model);
        this.updatePortalLights();
        this.fpPortal = model;
        model.visible = this.activeWeapon === "portal";
        this.toolModel.add(model);
      })
      .catch((error) => console.warn("Portal gun model:", error));

    void (async () => {
      try {
        const hmgGltf = await loader.loadAsync("/assets/models/hmg-379/scene.gltf");
        if (hmgGltf?.scene) {
          this.interplanetary.downloadedAssets.set("hmg-379", hmgGltf.scene);
          weatherMaterials(hmgGltf.scene);
          this.brightenRifle(hmgGltf.scene);
          this.rifleAsset = hmgGltf.scene;
          this.fpRifle?.removeFromParent();
          const precisionRifle = detailRifle(this.rifleAsset);
          this.brightenRifle(precisionRifle);
          this.fpRifle = this.mountFirstPerson(precisionRifle, "rifle", true);
        }
        const hoverGltf = await loader.loadAsync("/assets/models/hoverboard/scene.gltf");
        if (hoverGltf?.scene) {
          this.interplanetary.downloadedAssets.set("hoverboard", hoverGltf.scene);
          weatherMaterials(hoverGltf.scene);
          this.hoverboardAsset = equipmentModel(hoverGltf.scene, 1.3, 0);
        }
        const dx5Gltf = await loader.loadAsync("/assets/models/dx5-mobility-rifle/scene.gltf");
        if (dx5Gltf?.scene) {
          this.interplanetary.downloadedAssets.set("dx5-mobility-rifle", dx5Gltf.scene);
          weatherMaterials(dx5Gltf.scene);
          this.grappleAsset = equipmentModel(dx5Gltf.scene, 0.55, 0);
          this.fpGrapple?.removeFromParent();
          this.fpGrapple = this.mountFirstPerson(this.grappleAsset, "grapple");
        }
      } catch (err) {
        console.warn("Optional weapon model hydration:", err);
      }
    })();

    if (this.rifleAsset) this.fpRifle = this.mountFirstPerson(this.rifleAsset, "rifle");
    if (this.grappleAsset) this.fpGrapple = this.mountFirstPerson(this.grappleAsset, "grapple");
    if (this.cameraAsset) this.fpCamera = this.mountFirstPerson(this.cameraAsset, "camera");
    this.toolModel.visible = false;

    this.astronaut.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.castShadow = true;
        o.receiveShadow = true;
        o.frustumCulled = false;
      }
    });

    BEACON_SITES.forEach((b, i) => {
      const g = new THREE.Group();
      g.position.copy(v3(b));
      const model = beacon.scene.clone(true);
      model.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.castShadow = true;
          o.receiveShadow = true;
        }
      });
      g.add(model);
      this.scene.add(g);
      this.beacons.push(g);

      const beam = new THREE.Mesh(
        new THREE.CylinderGeometry(0.7, 1.3, 260, 16, 1, true),
        new THREE.ShaderMaterial({
          uniforms: { activation: { value: 0 } },
          transparent: true,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          side: THREE.DoubleSide,
          vertexShader: BASIC_VERTEX_SHADER,
          fragmentShader: `uniform float activation;varying vec2 vUv;void main(){float a=pow(1.-vUv.y,1.8)*(.055+activation*.16);gl_FragColor=vec4(.25,.75,1.,a);}`,
        }),
      );
      beam.position.y = 130;
      g.add(beam);
      this.beaconBeams.push(beam);

      for (let j = 0; j < 3; j++) {
        const r = new THREE.Mesh(
          new THREE.RingGeometry(7 + j * 3, 7.07 + j * 3, 100),
          glowMaterial(0x70d9f1, 0.14),
        );
        r.rotation.x = -Math.PI / 2;
        r.position.y = 0.17;
        g.add(r);
      }

      if (i === 1) {
        const arch = observatory.scene.clone();
        arch.position.set(b.x, b.y, b.z - 28);
        arch.rotation.y = 0;
        arch.traverse((o) => {
          if (o instanceof THREE.Mesh) {
            o.castShadow = true;
            o.receiveShadow = true;
          }
        });
        this.scene.add(arch);
      }
    });

    this.ready = true;
    this.events.emit("world:ready", { seed: getActiveCosmosSeed() });
    this.interplanetary.onModelLoaded = () => this.scheduleCompilePipeline(260);
    void this.compilePipeline();
  }

  async audio(initialVolume?: number) {
    if (this.listener) {
      await this.listener.context.resume();
      if (initialVolume !== undefined) {
        this.listener.setMasterVolume(initialVolume);
        cosmicAudio.setVolume(initialVolume);
        planetarySoundscape.setVolume(initialVolume);
      }
      return;
    }
    this.listener = new THREE.AudioListener();
    this.camera.add(this.listener);
    await this.listener.context.resume();
    const vol = initialVolume !== undefined ? initialVolume : 0.5;
    this.listener.setMasterVolume(vol);
    cosmicAudio.setVolume(vol);
    void cosmicAudio.init(this.listener.context, this.listener.getInput());
    planetarySoundscape.setVolume(vol);
    void planetarySoundscape.init(this.listener.context, this.listener.getInput());

    const ctx = this.listener.context;
    const buffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * 0.4;
    const jet = ctx.createBufferSource();
    jet.buffer = buffer;
    jet.loop = true;
    this.jetFilter = ctx.createBiquadFilter();
    this.jetFilter.type = "lowpass";
    this.jetFilter.frequency.value = 400;
    this.jetGain = ctx.createGain();
    this.jetGain.gain.value = 0;
    jet.connect(this.jetFilter);
    this.jetFilter.connect(this.jetGain);
    this.jetGain.connect(this.listener.getInput());
    jet.start();
    this.jetSource = jet;
    // Music stems and sidechain ducking are owned solely by PlanetarySoundscapeEngine.
  }

  sound(name: string, pitch = 1) {
    if (!this.listener || this.listener.context.state !== "running") return;
    const ctx = this.listener.context;
    const now = ctx.currentTime;
    const gain = ctx.createGain();
    const o = ctx.createOscillator();
    gain.connect(this.listener.getInput());
    o.connect(gain);

    const sounds: Record<string, [number, number, number]> = {
      step: [95, 40, 0.09],
      jump: [150, 390, 0.22],
      dash: [100, 55, 0.26],
      pickup: [520 * pitch, 1040 * pitch, 0.24],
      land: [70, 28, 0.28],
      beacon: [220, 880, 1.7],
      mark: [520, 660, 0.26],
      tool: [760, 110, 0.16],
      rifle: [156, 53, 0.12],
      "portal-open": [310 * pitch, 965 * pitch, 0.23],
      "portal-invalid": [145, 85, 0.115],
      "portal-undo": [670, 230, 0.19],
      "portal-transit": [440, 1220, 0.31],
      grapple: [280, 1100, 0.32],
      shutter: [1600, 380, 0.09],
      trick: [440 * pitch, 880 * pitch, 0.22],
    };
    const [a, b, d] = sounds[name] || sounds.mark;
    o.type =
      name === "land" ||
      name === "dash" ||
      name === "step" ||
      name === "shutter" ||
      name === "rifle" ||
      name === "portal-invalid"
        ? "triangle"
        : "sine";
    o.frequency.setValueAtTime(a, now);
    o.frequency.exponentialRampToValueAtTime(b, now + d);
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(
      name === "beacon" ? 0.19 : name === "step" ? 0.035 : 0.13,
      now + (name === "rifle" ? 0.003 : 0.016),
    );
    gain.gain.exponentialRampToValueAtTime(0.0001, now + d);

    if (name === "rifle") {
      if (!this.rifleNoise) {
        this.rifleNoise = ctx.createBuffer(1, Math.round(ctx.sampleRate * 0.085), ctx.sampleRate);
        const samples = this.rifleNoise.getChannelData(0);
        for (let i = 0; i < samples.length; i++) {
          samples[i] = (Math.random() * 2 - 1) * Math.exp((-6 * i) / samples.length);
        }
      }
      const crack = ctx.createBufferSource();
      crack.buffer = this.rifleNoise;
      crack.connect(gain);
      crack.start(now);
      crack.onended = () => crack.disconnect();
    }
    o.start();
    o.stop(now + d + 0.02);
    o.onended = () => {
      o.disconnect();
      gain.disconnect();
    };
  }

  resize() {
    const w = Math.max(1, innerWidth);
    const h = Math.max(1, innerHeight);
    const pr = Math.max(1, this.renderer.getPixelRatio());
    this.camera.aspect = w / h;
    this.toolCamera.aspect = w / h;
    this.toolCamera.updateProjectionMatrix();
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    const { internalWidth, internalHeight } = this.fsr.updateDimensions(w, h, pr);
    // EffectComposer.setSize multiplies by renderer pixelRatio, so pass CSS-scaled dims
    // so composer buffers match physical fsr.inputTarget 1:1 on HiDPI displays.
    this.composer.setSize(internalWidth / pr, internalHeight / pr);
    this.composer.renderToScreen = !this.fsr.active;
    // Quarter-res bloom relative to physical internal render size cuts fill-rate cost
    this.bloom.setSize(Math.max(1, internalWidth >> 1), Math.max(1, internalHeight >> 1));
  }

  toggleCamera() {
    this.thirdPerson = !this.thirdPerson;
  }

  burst(pos: Vec, count: number, color: number, power = 3) {
    // Fixed ring-buffer particle pool: zero per-particle Vector3/Color/Array allocations.
    for (let i = 0; i < count; i++) {
      const slot = this.particles[this.particleCursor];
      this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;
      const life = 0.35 + Math.random() * 0.55;
      slot.p.set(pos.x, pos.y, pos.z);
      slot.v.set(
        (Math.random() - 0.5) * power,
        Math.random() * power * 0.5,
        (Math.random() - 0.5) * power,
      );
      slot.life = life;
      slot.max = life;
      slot.size = 0.4 + Math.random() * 0.9;
      slot.color.setHex(color);
    }
  }

  resetSessionState() {
    this.lastMe = "";
    this.lastCollected = 0;
    this.lastLanding = 0;
    this.lastDash = 0;
    this.lastLevel = 0;
    this.lastY = 0;
    this.lastShipCollisionId = 0;
    this.lastDiscoveryCount = 0;
    this.lastBoosting = false;
    this.lastWarpUntil = 0;
    this.lastEventPlayerPos = null;
    this.lastEventBodyId = null;
    this.flightPosition = null;
    this.flightShipKind = null;
    this.flightSpringArm.initialized = false;
    this.flightShake = 0;
    this.shake = 0;
    this.trauma = 0;
    this.hitStopTimer = 0;
    this.earthriseStingerPlayed = false;
    this.atmoBreakStingerPlayed = false;
    this.atmoBreakArmed = false;
    _lookAhead.set(0, 0, 0);
  }

  render(
    s: Snapshot | null,
    me: Player | null,
    dt: number,
    t: number,
    playing: boolean,
    physics?: MovementWorld | null,
    pilotFlight?: PilotFlightFlags,
  ) {
    // Compute a single velocity-extrapolated authoritative target shared by both the ship hull
    // and the chase camera so they never drift apart or double-smooth into stutter/ghosting.
    let smoothedShip = s?.adventure.ship;
    if (smoothedShip && me && me.seat >= 0) {
      const kind = smoothedShip.kind ?? "light_fighter";
      const shipSpeed = Math.hypot(smoothedShip.vx ?? 0, smoothedShip.vy ?? 0, smoothedShip.vz ?? 0);
      const snapThreshold = Math.max(600, shipSpeed * dt * 4);
      const targetPos = _shipTargetPos.set(smoothedShip.x, smoothedShip.y, smoothedShip.z);
      if (
        !this.flightPosition ||
        this.flightShipKind !== kind ||
        this.flightPosition.distanceTo(targetPos) > snapThreshold
      ) {
        this.flightPosition = this.flightPosition ?? new THREE.Vector3();
        this.flightPosition.copy(targetPos);
      } else if (!smoothedShip.grounded && Number.isFinite(dt)) {
        // Pure velocity extrapolation toward target with gentle error correction eliminates 30Hz step jitter
        this.flightPosition.x += (smoothedShip.vx ?? 0) * dt;
        this.flightPosition.y += (smoothedShip.vy ?? 0) * dt;
        this.flightPosition.z += (smoothedShip.vz ?? 0) * dt;
        this.flightPosition.lerp(targetPos, 1 - Math.exp(-dt * 24));
      } else {
        this.flightPosition.lerp(targetPos, 1 - Math.exp(-dt * 24));
      }
      this.flightShipKind = kind;
      smoothedShip = {
        ...smoothedShip,
        x: this.flightPosition.x,
        y: this.flightPosition.y,
        z: this.flightPosition.z,
      };
    } else {
      this.flightPosition = null;
      this.flightShipKind = null;
    }

    const renderSnapshot = s && smoothedShip && me && me.seat >= 0
      ? { ...s, adventure: { ...s.adventure, ship: smoothedShip } }
      : s;
    const rotDt = me && me.seat >= 0 ? dt : undefined;
    const posDt = me && me.seat >= 0 ? Infinity : dt;
    this.adventure.update(renderSnapshot, me, dt, t, pilotFlight, posDt, rotDt);
    this.interplanetary.setShipState(smoothedShip || null, posDt, rotDt);
    const cameraShip = smoothedShip;

    this.toolModel.visible = !!me && !this.thirdPerson && me.seat < 0 && this.activeWeapon !== "none";
    this.rifleFill.visible = this.toolModel.visible && this.activeWeapon === "rifle";
    if (me) {
      if (this.weaponSwitchTime > 0) this.weaponSwitchTime -= dt;
      const switchDrop = Math.sin((Math.max(0, this.weaponSwitchTime) / 0.25) * Math.PI) * 0.14;
      this.flashAge += dt;
      const firing = this.activeWeapon === this.firingTool;
      const kick = firing && this.effects ? Math.exp(-this.flashAge / 0.065) : 0;
      const recoilKick = kick * (this.activeWeapon === "rifle" ? 0.082 : 0.039);
      const flashTime = this.activeWeapon === "portal" ? 0.14 : 0.085;
      const flashFade = clamp(1 - this.flashAge / flashTime, 0, 1);
      if (this.flash) {
        this.flash.visible = this.toolModel.visible && firing && flashFade > 0 && this.effects > 0;
        this.flash.material.opacity = flashFade * 0.92;
        this.flash.scale.setScalar(0.24 + (1 - flashFade) * 0.24);
      }
      this.toolModel.position.y =
        -switchDrop + Math.sin(t * 7) * Math.min(0.012, Math.hypot(me.vx, me.vz) * 0.001);
      this.toolModel.position.z = recoilKick;
      this.toolModel.rotation.x = kick * 0.048;

      if (this.fpRifle) this.fpRifle.visible = this.activeWeapon === "rifle";
      if (this.fpGrapple) this.fpGrapple.visible = this.activeWeapon === "grapple";
      if (this.fpCamera) this.fpCamera.visible = this.activeWeapon === "camera";
      if (this.fpPortal) this.fpPortal.visible = this.activeWeapon === "portal";
    }

    const worldTime = s ? s.time : t * 0.4 + 80;
    const level = s?.beacons.filter((b) => b.active).length || 0;

    if (!me) {
      const padY = FIGHTER_POS.y;
      let goalFov = 58;
      if (this.titleCameraShot === "orbital-gate") {
        // High orbital vantage looking through the Ancient North Warp Gate toward Kepler & Saturn
        _titleGoalPos.set(
          -360 + Math.sin(t * 0.14) * 52,
          3680 + Math.cos(t * 0.18) * 24,
          -7540 + Math.sin(t * 0.1) * 35,
        );
        _titleGoalTarget.set(1650, 4180, -9150);
        goalFov = 58;
      } else if (this.titleCameraShot === "rift-citadel") {
        // Elevated overlook directly framing the geothermal lava rift valley (-150, -210..-240)
        // with Voronoi basalt cracks & magma veins beneath the ringed horizon
        const rx = -112 + Math.sin(t * 0.12) * 8;
        const rz = -126 + Math.cos(t * 0.1) * 6;
        const ry = Math.max(132, groundAt(rx, rz) + 46) + Math.cos(t * 0.16) * 2.5;
        _titleGoalPos.set(rx, ry, rz);
        _titleGoalTarget.set(-156, 86, -245);
        goalFov = 54;
      } else {
        // Default interstellar establishing shot: Fighter + Intergalactic Cruiser on launch pad
        // framed beneath North Warp Gate, Kepler rings, Earth, and Saturn in twilight sky
        const px = -12 + Math.sin(t * 0.11) * 2.8;
        const pz = 382 + Math.cos(t * 0.09) * 2.2;
        const py = Math.max(padY + 12, groundAt(px, pz) + 12) + Math.sin(t * 0.16) * 0.6;
        _titleGoalPos.set(px, py, pz);
        _titleGoalTarget.set(18, padY + 52, 120);
        goalFov = 58;
      }

      if (!this.titleCamInitialized || this.titleCamPos.distanceTo(_titleGoalPos) > 900) {
        this.titleCamPos.copy(_titleGoalPos);
        this.titleCamTarget.copy(_titleGoalTarget);
        this.titleCamInitialized = true;
      } else {
        const dampAlpha = 1 - Math.exp(-dt * GAME_CONFIG.camera.titleDampRate);
        this.titleCamPos.lerp(_titleGoalPos, dampAlpha);
        this.titleCamTarget.lerp(_titleGoalTarget, dampAlpha);
      }
      this.camera.up.set(0, 1, 0);
      this.camera.position.copy(this.titleCamPos);
      this.camera.lookAt(this.titleCamTarget);
      this.camera.fov = THREE.MathUtils.damp(this.camera.fov, goalFov, 5, dt);
      this.camera.updateProjectionMatrix();
    } else {
      this.titleCamInitialized = false;
      if (this.lastMe !== me.id || me.crystals < this.lastCollected) {
        this.lastCollected = me.crystals;
        this.lastLanding = me.landingId;
        this.lastLevel = me.level;
        this.lastShipCollisionId = s?.adventure.ship.collisionId ?? 0;
        this.lastDiscoveryCount = s?.discoveries.length ?? 0;
        this.lastBoosting = Boolean(s?.adventure.ship.boosting);
        this.lastWarpUntil = s?.adventure.ship.warpUntil ?? 0;
        this.lastMe = me.id;
      }
      const speed = Math.hypot(me.vx, me.vz);
      if (me.seat >= 0 && s) {
        const ship = cameraShip!;
        const shipSpeed = Math.hypot(ship.vx, ship.vy, ship.vz);
        const speedRatio = clamp(shipSpeed / SHIP_VFX_SPEED_REF, 0, 1.0);
        const isBoostNow = pilotFlight ? pilotFlight.boosting : Boolean(ship.boosting);
        const isBrakeNow = pilotFlight ? pilotFlight.braking : Boolean(ship.braking);
        if (!this.externalEvents) {
          if (isBoostNow && !this.lastBoosting) {
            this.events.emit("ship:boost_ignited", {
              kind: ship.kind ?? "light_fighter",
              speed: Math.hypot(ship.vx ?? 0, ship.vy ?? 0, ship.vz ?? 0),
            });
          }
          const warpUntil = ship.warpUntil ?? 0;
          if (warpUntil > this.lastWarpUntil) {
            this.events.emit("ship:warp_transit", {
              fromGate: "",
              toGate: "",
              kind: ship.kind ?? "light_fighter",
            });
          }
          this.lastWarpUntil = warpUntil;
        }
        this.lastBoosting = isBoostNow;
        const pulseKick = (ship.boostPulse ?? 0) * 5.2 * this.effects;
        const brakeDip = isBrakeNow ? 2.2 * this.effects : 0;
        let fov = 62 + speedRatio * 15 + (isBoostNow ? 3.5 : 0) + pulseKick - brakeDip;
        if (this.activeWeapon === "camera") fov = fov / Math.max(1, this.cameraZoom);
        this.camera.fov = THREE.MathUtils.damp(this.camera.fov, fov, 7.5, dt);
        this.camera.updateProjectionMatrix();
      } else {
        let fov = 66 + clamp(speed / 43) * 8 * this.effects;
        if (this.activeWeapon === "camera") fov = fov / Math.max(1, this.cameraZoom);
        this.camera.fov = THREE.MathUtils.damp(this.camera.fov, fov, 10, dt);
        this.camera.updateProjectionMatrix();
      }

      const target = eyePosition(me);
      const up = playerUp(me);
      const orientation = viewOrientation(me);
      this.lastEventPlayerPos = me;
      this.lastEventBodyId = me.planet ?? null;
      this.camera.up.copy(up);
      this.camera.quaternion.copy(orientation);
      this.cameraObstructed = false;

      if (me.seat >= 0 && s && this.thirdPerson) {
        const ship = cameraShip!;
        const celestialAlign = computeCelestialAlignment(
          ship,
          ship.yaw,
          ship.bank,
          undefined,
          ship.pitch ?? 0,
        );
        if (celestialAlign.captureWeight > 0.05) {
          _localUp.copy(celestialAlign.up);
        } else {
          _localUp.copy(_worldUp);
        }

        const hullModel = this.interplanetary.shipMeshes?.get(ship.kind ?? "light_fighter");
        if (hullModel) {
          _shipPos.copy(hullModel.position);
        } else {
          _shipPos.set(ship.x, ship.y, ship.z);
        }
        _shipForward.copy(celestialFlightFrame(ship, ship.yaw).forward);

        const verticalTrim = clamp((me.pitch ?? 0) * 0.45 + (ship.pitch ?? 0) * 1.1, -0.6, 0.6);
        _idealFocus
          .copy(_shipPos)
          .addScaledVector(_localUp, 1.8 + verticalTrim * 4.5)
          .addScaledVector(_shipForward, 4.5);
        // Frame-rate-independent velocity look-ahead leads the pilot toward travel direction.
        const preShipSpeed = Math.hypot(ship.vx, ship.vy, ship.vz);
        const leadAmt = clamp(preShipSpeed * 0.04, 0, GAME_CONFIG.camera.lookAheadMaxDist);
        _scratchVel.set(ship.vx, ship.vy, ship.vz);
        if (preShipSpeed > 1) _scratchVel.multiplyScalar(leadAmt / preShipSpeed);
        else _scratchVel.set(0, 0, 0);
        _lookAhead.lerp(_scratchVel, 1 - Math.exp(-dt * 6.5));
        _idealFocus.add(_lookAhead);

        const hull = SPAWN_FLEET[ship.kind ?? "light_fighter"];
        const baseDist = Math.max(22, hull.halfLength * 3);
        const baseH = Math.max(6.5, hull.halfWidth * 1.7);
        const shipSpeed = Math.hypot(ship.vx, ship.vy, ship.vz);
        const isBoostNow = pilotFlight ? pilotFlight.boosting : Boolean(ship.boosting);
        const isBrakeNow = pilotFlight ? pilotFlight.braking : Boolean(ship.braking);
        const targetBoostLag =
          (isBoostNow ? 3.4 : 0) + (ship.boostPulse ?? 0) * 4.8 - (isBrakeNow ? 2.4 : 0);
        this.flightSpringArm.boostLag = THREE.MathUtils.damp(
          this.flightSpringArm.boostLag,
          targetBoostLag,
          6.5,
          dt,
        );
        const lagDist = clamp(shipSpeed * 0.09, 0, 8.5) + this.flightSpringArm.boostLag;

        _idealCamPos
          .copy(_shipPos)
          .addScaledVector(_localUp, baseH - verticalTrim * 3.2)
          .addScaledVector(_shipForward, -(baseDist + lagDist));
        const targetRoll = -ship.bank * 0.65;
        const radialVelocity = _scratchVel.set(ship.vx, ship.vy, ship.vz).dot(_localUp);
        const targetPitch =
          clamp(radialVelocity / 28, -0.3, 0.3) * 0.18 + (ship.pitch ?? 0) * 0.18;

        // Lock chase camera directly to the already-smoothed _shipPos + damped local offset
        // so camera and hull never oscillate out-of-phase (eliminates double-damping stutter & ghosting).
        _idealOffset.copy(_idealCamPos).sub(_shipPos);
        _focusOffset.copy(_idealFocus).sub(_shipPos);
        if (
          !this.flightSpringArm.initialized ||
          this.flightSpringArm.position.distanceTo(_idealCamPos) > Math.max(600, shipSpeed * dt * 4)
        ) {
          this.flightSpringArm.focus.copy(_idealFocus);
          this.flightSpringArm.position.copy(_idealCamPos);
          this.flightSpringArm.roll = targetRoll;
          this.flightSpringArm.pitch = targetPitch;
          this.flightSpringArm.initialized = true;
        } else {
          _prevCamOffset.copy(this.flightSpringArm.position).sub(_shipPos);
          _prevFocusOffset.copy(this.flightSpringArm.focus).sub(_shipPos);
          _prevCamOffset.lerp(_idealOffset, 1 - Math.exp(-dt * 12));
          _prevFocusOffset.lerp(_focusOffset, 1 - Math.exp(-dt * 16));
          this.flightSpringArm.position.copy(_shipPos).add(_prevCamOffset);
          this.flightSpringArm.focus.copy(_shipPos).add(_prevFocusOffset);
          this.flightSpringArm.roll = THREE.MathUtils.damp(
            this.flightSpringArm.roll,
            targetRoll,
            8.5,
            dt,
          );
          this.flightSpringArm.pitch = THREE.MathUtils.damp(
            this.flightSpringArm.pitch,
            targetPitch,
            7.5,
            dt,
          );
        }

        this.camera.position.copy(this.flightSpringArm.position);
        this.camera.up.copy(_localUp);
        this.camera.lookAt(this.flightSpringArm.focus);
        this.camera.rotateZ(this.flightSpringArm.roll);
        this.camera.rotateX(this.flightSpringArm.pitch);
      } else {
        this.flightSpringArm.initialized = false;
        if (this.thirdPerson) {
          _camOffset
            .set(0, me.seat >= 0 ? 6 : 0, me.seat >= 0 ? 23 : 8)
            .applyQuaternion(orientation);
          _camDesired.copy(target).add(_camOffset);
          const offsetLen = _camOffset.length();
          let range = offsetLen;
          if (physics) range = Math.min(range, physics.cameraDistance(target, _camDesired));
          for (let f = 0.08; f <= 1; f += 0.035) {
            _camProbe.copy(target).addScaledVector(_camOffset, f);
            if (!me.planet && _camProbe.y < groundAt(_camProbe.x, _camProbe.z) + 0.55) {
              range = Math.min(range, offsetLen * Math.max(0.06, f - 0.04));
              break;
            }
          }
          this.cameraObstructed = range < offsetLen - 0.2;
          this.cameraRange = range;
          this.camera.position.copy(target).addScaledVector(_camOffset, range / offsetLen);
        } else {
          this.cameraRange = 0;
          this.camera.position.copy(target);
          if (me.seat >= 0 && s) {
            const ship = cameraShip!;
            const cockpit = celestialCockpitPose(ship, ship.yaw, me.yaw, me.pitch);
            this.camera.position.copy(cockpit.position);
            this.camera.up.copy(cockpit.up);
            this.camera.quaternion.copy(cockpit.quaternion);
          }
        }
      }

      const isDriving = me.seat >= 0;
      if (s && isDriving) {
        _scratchVel.set(s.adventure.ship.vx, s.adventure.ship.vy, s.adventure.ship.vz);
      } else {
        _scratchVel.set(me.vx, me.vy, me.vz);
      }
      const shipThrust = isDriving ? s?.adventure.ship.thrust || 0 : me.jetting ? 1 : 0;
      this.stardustStream.update(
        this.camera.position,
        this.camera.quaternion,
        _scratchVel,
        shipThrust,
        isDriving,
        dt,
      );

      if (this.cameraOverride) {
        this.camera.position.copy(this.cameraOverride.position);
        this.camera.lookAt(this.cameraOverride.lookAt);
      }

      if (isDriving && s) {
        this.shake = 0;
        const ship = s.adventure.ship;
        const colId = ship.collisionId ?? 0;
        if (colId > this.lastShipCollisionId) {
          this.lastShipCollisionId = colId;
          if (!this.externalEvents) {
            this.events.emit("ship:collision", {
              kind: ship.kind ?? "light_fighter",
              intensity: ship.collisionIntensity ?? 0.5,
            });
          }
        }
        const isBoostNow = pilotFlight ? pilotFlight.boosting : Boolean(ship.boosting);
        const isBrakeNow = pilotFlight ? pilotFlight.braking : Boolean(ship.braking);
        const engineRumble = isBoostNow
          ? 0.22 + (ship.boostPulse ?? 0) * 0.32
          : isBrakeNow
            ? 0.14
            : 0;
        this.flightShake = Math.max(engineRumble, this.flightShake * Math.exp(-dt * GAME_CONFIG.camera.shakeDecayFlight));
      } else {
        this.flightShake = 0;
        this.shake *= Math.exp(-dt * GAME_CONFIG.camera.shakeDecayOnFoot);
      }
      // Real-time decaying Trauma^2 camera shake (stays smooth even during hit-stop).
      this.trauma = Math.max(0, this.trauma - dt * GAME_CONFIG.camera.traumaDecay);
      const traumaPower = this.trauma * this.trauma;
      const combinedShake = Math.max(
        traumaPower,
        isDriving ? this.flightShake * this.flightShake : this.shake * this.shake,
      );

      if (playing && this.effects > 0 && combinedShake > 0.001 && (!isDriving || this.thirdPerson)) {
        const amp = isDriving ? 0.22 : 0.14;
        const nX = Math.sin(t * 47.3) * 0.65 + Math.sin(t * 19.7 + 1.3) * 0.35;
        const nY = Math.sin(t * 41.1 + 0.7) * 0.65 + Math.cos(t * 23.4) * 0.35;
        const nR = Math.sin(t * 33.7 + 2.1);
        this.camera.getWorldDirection(_camForward);
        _camRight.crossVectors(_camForward, up);
        if (_camRight.lengthSq() > 1e-6) _camRight.normalize();
        else _camRight.set(1, 0, 0);
        this.camera.position.addScaledVector(up, nY * combinedShake * this.effects * amp);
        this.camera.position.addScaledVector(_camRight, nX * combinedShake * this.effects * amp * 0.55);
        this.camera.rotateZ(nR * combinedShake * this.effects * (isDriving ? 0.006 : 0.0045));
      }

      if (me.crystals > this.lastCollected) {
        this.lastCollected = me.crystals;
        if (!this.externalEvents) {
          this.events.emit("crystal:collected", {
            playerId: me.id,
            total: me.crystals,
            combo: me.combo,
          });
        }
      }
      if (me.landingId > this.lastLanding) {
        this.sound("land");
        this.burst(
          { x: me.x, y: me.y - 0.6, z: me.z },
          Math.min(32, 8 + Math.round(me.landing)),
          0x9eb8c6,
          3 + me.landing * 0.3,
        );
        if (!isDriving) {
          this.shake = clamp(me.landing / 13);
          this.addTrauma(clamp(me.landing / 14) * 0.85);
          if (me.landing > 10.5) {
            this.triggerHitStop(GAME_CONFIG.locomotion.hitStopLandingSec);
          }
        }
        this.lastLanding = me.landingId;
      }
      if (me.dashTime > 0 && this.lastDash === 0) {
        this.sound("dash");
        if (!isDriving) this.addTrauma(0.28);
      }
      this.lastDash = me.dashTime;
      if (me.vy > 8 && this.lastY <= 0 && !me.jetting) this.sound("jump");
      this.lastY = me.vy;
      if (me.level > this.lastLevel) {
        this.lastLevel = me.level;
        if (!this.externalEvents) {
          this.events.emit("beacon:activated", {
            id: Math.max(0, me.level - 1),
            name: "",
            activeCount: me.level,
          });
        }
      }
      this.jetTimer += dt;
      if (me.jetting && this.jetTimer > 0.045) {
        this.jetTimer = 0;
        this.burst({ x: me.x, y: me.y + 0.35, z: me.z }, 3, 0x5dcfff, 2);
      }
      this.footTimer += dt;
      if (
        playing &&
        me.grounded &&
        speed > 3 &&
        this.footTimer > Math.max(0.22, 0.46 - speed * 0.008)
      ) {
        const waterDepth = this.livingWorld.sampleWaterDepth(me.x, me.z);
        const surfMat = classifySurfaceMaterial(me, {
          inWater: waterDepth > 0.06,
          snowCover: this.lastAtmosphere.snowCover,
        });
        planetarySoundscape.triggerFootstep(surfMat, speed);
        this.sound("step");
        this.footTimer = 0;
      }
      // Dynamic shadow frustum span (150m on foot -> 320m low flight) with texel snapping to kill shimmer.
      const targetSpan =
        me.seat >= 0 ? GAME_CONFIG.camera.shadowSpanFlight : GAME_CONFIG.camera.shadowSpanOnFoot;
      this.currentShadowSpan = THREE.MathUtils.damp(this.currentShadowSpan, targetSpan, 4, dt);
      const halfSpan = this.currentShadowSpan * 0.5;
      if (Math.abs(this.sun.shadow.camera.right - halfSpan) > 0.5) {
        this.sun.shadow.camera.left = -halfSpan;
        this.sun.shadow.camera.right = halfSpan;
        this.sun.shadow.camera.top = halfSpan;
        this.sun.shadow.camera.bottom = -halfSpan;
        this.sun.shadow.camera.updateProjectionMatrix();
      }
      const liveTexelSize = this.currentShadowSpan / 2048;
      const snapX = Math.round(me.x / liveTexelSize) * liveTexelSize;
      const snapY = Math.round(me.y / liveTexelSize) * liveTexelSize;
      const snapZ = Math.round(me.z / liveTexelSize) * liveTexelSize;
      _shadowTarget.set(snapX, snapY, snapZ);
      this.sun.target.position.copy(_shadowTarget);

      // Grounded contact shadows beneath explorer and active ship eliminate floating look.
      if (!me.planet && me.seat < 0) {
        const gY = groundAt(me.x, me.z);
        const hAbove = Math.max(0, me.y - 0.85 - gY);
        this.playerContactShadow.visible = hAbove < 14;
        this.playerContactShadow.position.set(me.x, gY + 0.08, me.z);
        const sScale = 2.2 + Math.min(3.0, hAbove * 0.22);
        this.playerContactShadow.scale.set(sScale, sScale, 1);
      } else {
        this.playerContactShadow.visible = false;
      }
      if (s?.adventure.ship && !me.planet) {
        const sh = s.adventure.ship;
        const sgY = groundAt(sh.x, sh.z);
        const sAbove = Math.max(0, sh.y - sgY);
        this.shipContactShadow.visible = sAbove < 32;
        this.shipContactShadow.position.set(sh.x, sgY + 0.14, sh.z);
        const sc = 11 + Math.min(10, sAbove * 0.28);
        this.shipContactShadow.scale.set(sc, sc, 1);
      } else {
        this.shipContactShadow.visible = false;
      }
    }

    this.camera.updateMatrixWorld();
    if (s && typeof this.interplanetary.syncCosmosSeed === "function") {
      this.interplanetary.syncCosmosSeed(s.seed);
    }
    const interplanetaryFocus = this.cameraOverride
      ? this.cameraOverride.position
      : me || { x: 0, y: 0, z: 0 };
    this.interplanetary.step(dt, interplanetaryFocus);

    const hpC = HOME_PLANET_SPHERE.center;
    const homeRadialDist = Math.hypot(
      this.camera.position.x - hpC.x,
      this.camera.position.y - hpC.y,
      this.camera.position.z - hpC.z,
    );
    if (this.riftUniforms) {
      this.riftUniforms.time.value = t;
    }
    if (this.homePlanetCloudUniforms) {
      this.homePlanetCloudUniforms.time.value = t;
      const camAlt = Math.max(0, homeRadialDist - (HOME_PLANET_SPHERE.radius + 95));
      this.homePlanetCloudUniforms.opacity.value = clamp(camAlt / 520, 0, 0.88);
    }
    if (this.homePlanetLimbUniforms) {
      const limbFade = smooth((homeRadialDist - (HOME_PLANET_SPHERE.radius + 260)) / 540);
      this.homePlanetLimbUniforms.intensity.value = limbFade * 0.92;
    }
    if (this.homePlanetAtmoUniforms) {
      const orbitFade = smooth((homeRadialDist - (HOME_PLANET_SPHERE.atmosphereRadius + 90)) / 420);
      this.homePlanetAtmoUniforms.intensity.value = orbitFade * 0.72;
    }
    if (this.skyDomeUniforms) {
      const altSpace = clamp((this.camera.position.y - 120) / 700, 0, 1);
      this.skyDomeUniforms.spaceFactor.value = altSpace * altSpace * (3 - 2 * altSpace);
    }
    if (this.skyStarUniforms) this.skyStarUniforms.time.value = t;

    if (this.jetGain && this.listener) {
      const ctx = this.listener.context;
      const onFootJet = Boolean(playing && me && me.seat < 0 && me.jetting);
      this.jetGain.gain.setTargetAtTime(onFootJet ? 0.18 : 0, ctx.currentTime, 0.09);
      this.jetFilter?.frequency.setTargetAtTime(
        onFootJet ? 650 + Math.max(0, me!.vy) * 25 : 280,
        ctx.currentTime,
        0.12,
      );
    }

    if (s?.adventure.ship && playing) {
      const ship = s.adventure.ship;
      const speed = Math.hypot(ship.vx ?? 0, ship.vy ?? 0, ship.vz ?? 0);
      const {
        boosting: isBoosting,
        braking: isBraking,
        climbing: isClimbing,
      } = resolvePilotFlightState(ship, pilotFlight);
      const inDeepSpace = (ship.y ?? 0) > 850;
      const piloting = Boolean(me && me.seat >= 0);
      cosmicAudio.updateShipAudio({
        speed,
        altitude: ship.y ?? 0,
        grounded: ship.grounded,
        boosting: isBoosting,
        braking: isBraking,
        climbing: isClimbing ?? (ship.vy ?? 0) > 5,
        repaired: ship.repaired,
        inDeepSpace,
        piloting,
        throttle: ship.throttle,
      });

      let nearestGateDist = Infinity;
      for (const [id, planet] of this.interplanetary.planets) {
        if (id.startsWith("warpgate")) {
          const d = planet.group.position.distanceTo(this.camera.position);
          if (d < nearestGateDist) nearestGateDist = d;
        }
      }
      cosmicAudio.updatePortalProximity(nearestGateDist);
    } else {
      cosmicAudio.pause();
    }

    this.syncSkyCamera();

    for (const [index, b] of this.beacons.entries()) {
      const data = s?.beacons[index];
      const active = data?.active || false;
      const age = active ? Math.max(0, worldTime - data!.activatedAt) : 0;
      const beam = this.beaconBeams[index];
      (beam.material as THREE.ShaderMaterial).uniforms.activation.value = active
        ? smooth(age / 3)
        : 0;
      beam.scale.y = active ? 0.4 + 0.6 * smooth(age / 3) : 0.18;
      beam.position.y = 130 * beam.scale.y;
      b.children.slice(2).forEach((o, j) => {
        (o as THREE.Mesh).scale.setScalar(active ? 1 + Math.sin(age * 2 - j) * 0.08 : 1);
        ((o as THREE.Mesh).material as THREE.MeshBasicMaterial).opacity = active ? 0.55 : 0.09;
      });
    }

    const crystals = s?.crystals || CRYSTAL_FALLBACK;
    crystals.forEach((c, i) => {
      const visible = c.readyAt <= worldTime;
      this.dummy.position.set(c.x, c.y + Math.sin(worldTime * 2 + i) * 0.3, c.z);
      this.dummy.rotation.set(0, worldTime * 0.6 + i, 0.15 * Math.sin(worldTime + i));
      this.dummy.scale.setScalar(visible ? 1 : 0);
      this.dummy.updateMatrix();
      this.crystals.setMatrixAt(i, this.dummy.matrix);
      this.crystalHalo.setMatrixAt(i, this.dummy.matrix);
    });
    this.crystals.instanceMatrix.needsUpdate = true;
    this.crystalHalo.instanceMatrix.needsUpdate = true;

    this.thermalGroups.forEach((g) => {
      g.visible = level >= 2;
      ((g.children[0] as THREE.Points).material as THREE.ShaderMaterial).uniforms.time.value =
        worldTime;
    });

    this.avatarSystem.update({
      snapshot: s,
      me,
      assets: {
        astronaut: this.astronaut,
        animations: this.astronautAnimations,
        hoverboard: this.hoverboardAsset,
        rifle: this.rifleAsset,
        camera: this.cameraAsset,
      },
      activeWeapon: this.activeWeapon,
      thirdPerson: this.thirdPerson,
      cameraRange: this.cameraRange,
      dt,
      t,
      worldTime,
    });
    const viewerPos = me || {
      x: this.camera.position.x,
      y: this.camera.position.y,
      z: this.camera.position.z,
    };
    const activeSeed = s?.seed ?? getActiveCosmosSeed();
    if (this.interplanetary.mineralTemplate && !this.poiTemplates.has("mineral_grove")) {
      this.poiTemplates.set("mineral_grove", this.interplanetary.mineralTemplate);
    }
    this.poiRenderer.update(
      viewerPos,
      me?.planet ?? null,
      activeSeed,
      this.poiTemplates,
      worldTime,
    );
    const explicitBody = me?.planet ? SOLAR_SYSTEM[me.planet] ?? null : null;
    const capturedBody = explicitBody ?? celestialCapture(viewerPos)?.body ?? null;
    const atmoAlt = capturedBody
      ? Math.max(
          0,
          Math.hypot(
            viewerPos.x - capturedBody.position.x,
            viewerPos.y - capturedBody.position.y,
            viewerPos.z - capturedBody.position.z,
          ) - capturedBody.radius,
        )
      : Math.max(
          0,
          Math.hypot(
            viewerPos.x - HOME_PLANET_SPHERE.center.x,
            viewerPos.y - HOME_PLANET_SPHERE.center.y,
            viewerPos.z - HOME_PLANET_SPHERE.center.z,
          ) - HOME_PLANET_SPHERE.radius,
        );
    const atmoLimit = capturedBody
      ? Math.max(120, capturedBody.atmosphereRadius - capturedBody.radius)
      : Math.max(240, HOME_PLANET_SPHERE.atmosphereRadius - HOME_PLANET_SPHERE.radius);
    const atmoFactor = clamp(1 - atmoAlt / atmoLimit, 0, 1);

    // Gate shadow map autoUpdate on local planetary surface altitude (works on all planets, not only home Y)
    if (this.renderer) {
      this.renderer.shadowMap.autoUpdate = atmoAlt < 420;
    }

    // Advance automatic day/night cycle if enabled in the Atmosphere Director
    if (this.atmosphereState.autoCycle) {
      this.atmosphereState.timeOfDay = (this.atmosphereState.timeOfDay + dt * 0.22) % 24;
    }

    let atm: EvaluatedAtmosphere;
    if (!me) {
      // Astronomical twilight ("Last Light / 余晖") on the title screen so starlight,
      // aurora, ringed planets, warp gate, and starships read with cinematic contrast.
      const titleAtmosphere: AtmosphereDirectorState = {
        ...this.atmosphereState,
        timeOfDay: 19.35,
        preset: "aurora",
        fogDensity: 0.42,
      };
      atm = evaluateAtmosphereLighting(titleAtmosphere);
      this.weatherSystem.update(viewerPos, capturedBody, atmoFactor, worldTime, activeSeed, {
        precipIntensity: 0,
        windDirX: 0.85,
        windDirZ: -0.52,
        auroraIntensity: atm.auroraIntensity,
        tintHex: atm.fogColorHex,
      });
    } else if (this.atmosphereState.preset === "auto") {
      const baseWeather = this.weatherSystem.update(
        viewerPos,
        capturedBody,
        atmoFactor,
        worldTime,
        activeSeed,
        null,
      );
      atm = evaluateAtmosphereLighting(this.atmosphereState, baseWeather);
    } else {
      atm = evaluateAtmosphereLighting(this.atmosphereState);
      const precip = Math.max(atm.rainIntensity, atm.snowIntensity);
      const dirAngle = 0.65 + Math.sin(worldTime * 0.08) * 0.25;
      this.weatherSystem.update(viewerPos, capturedBody, atmoFactor, worldTime, activeSeed, {
        precipIntensity: precip,
        windDirX: Math.cos(dirAngle),
        windDirZ: Math.sin(dirAngle),
        auroraIntensity: atm.auroraIntensity,
        tintHex: atm.fogColorHex,
      });
    }
    this.lastAtmosphere = atm;
    // Update global scene.environment via throttled dynamic PMREM IBL (fixes flat/plastic metallic assets).
    this.ibl.update(this.scene, atm, t);

    // Narrative audio stingers: Earthrise reveal and breaking into orbital vacuum (hysteresis latch).
    if (playing && me) {
      if (!this.earthriseStingerPlayed && !me.planet && me.z < 260) {
        if (planetarySoundscape.playStinger("earthrise")) {
          this.earthriseStingerPlayed = true;
        }
      }
      if (atmoFactor >= 0.25) {
        this.atmoBreakArmed = true;
        this.atmoBreakStingerPlayed = false;
      } else if (atmoFactor >= 0.18) {
        this.atmoBreakArmed = true;
      }
      if (
        !this.atmoBreakStingerPlayed &&
        this.atmoBreakArmed &&
        me.seat >= 0 &&
        atmoFactor < 0.15
      ) {
        if (planetarySoundscape.playStinger("atmosphere_break")) {
          this.atmoBreakStingerPlayed = true;
          this.atmoBreakArmed = false;
        }
      }
    }

    // Drive Sun, Hemisphere, Sky Dome, Fog, Exposure & Bloom from unified AtmosphereState.
    // Separate celestial sunDirection (sky/orb) from above-horizon key light direction (moonlight at night).
    _scratchSunDir.set(atm.sunDirection.x, atm.sunDirection.y, atm.sunDirection.z).normalize();
    if (_scratchSunDir.y < 0.22) {
      const moonY = Math.max(0.35, -_scratchSunDir.y * 0.65);
      _scratchKeyDir.set(-_scratchSunDir.x, moonY, -_scratchSunDir.z).normalize();
    } else {
      _scratchKeyDir.copy(_scratchSunDir);
    }
    _sunOffset.copy(_scratchKeyDir).multiplyScalar(320);
    this.sun.position.copy(_shadowTarget).add(_sunOffset);
    this.sun.color.setHex(atm.sunColorHex);
    this.sun.intensity = atm.sunIntensity;
    if (this.hemiLight) {
      this.hemiLight.color.setHex(atm.hemiSkyHex);
      this.hemiLight.groundColor.setHex(atm.hemiGroundHex);
      this.hemiLight.intensity = atm.hemiIntensity;
    }
    if (this.renderer) {
      this.renderer.toneMappingExposure = atm.exposure;
    }
    if (this.bloom) {
      this.baseBloomStrength = atm.bloomStrength;
      this.bloom.strength = atm.bloomStrength;
    }
    if (this.scene.fog instanceof THREE.FogExp2) {
      this.scene.fog.color.setHex(atm.fogColorHex);
      this.scene.fog.density = atm.fogDensity * atmoFactor;
    }
    if (this.skyDomeUniforms) {
      this.skyDomeUniforms.uSunDir.value.copy(_scratchSunDir);
      this.skyDomeUniforms.uZenithColor.value.setHex(atm.skyZenithHex);
      this.skyDomeUniforms.uHorizonColor.value.setHex(atm.skyHorizonHex);
      this.skyDomeUniforms.uNightFactor.value = atm.nightFactor;
    }
    if (this.skySunOrb && this.skySunHalo) {
      this.skySunOrb.position.copy(_scratchSunDir).multiplyScalar(10200);
      this.skySunHalo.position.copy(this.skySunOrb.position);
      const sunVis = clamp(1 - atm.nightFactor * 1.15, 0, 1);
      this.skySunOrb.visible = sunVis > 0.02;
      this.skySunHalo.visible = sunVis > 0.02;
      (this.skySunHalo.material as THREE.SpriteMaterial).opacity = 0.54 * sunVis;
    }

    const windAngle = 0.55 + Math.sin(worldTime * 0.09) * 0.3;
    const windX = Math.cos(windAngle) * atm.windSpeed;
    const windZ = Math.sin(windAngle) * atm.windSpeed;

    // Drive zero-extra-VRAM snow accumulation, rain wetness puddles, and triplanar cliffs
    if (this.weatherSurfaceUniforms) {
      this.weatherSurfaceUniforms.uSnowCover.value = atm.snowCover;
      this.weatherSurfaceUniforms.uWetness.value = atm.surfaceWetness;
      this.weatherSurfaceUniforms.uNightFactor.value = atm.nightFactor;
      this.weatherSurfaceUniforms.uWindTime.value = worldTime;
      this.weatherSurfaceUniforms.uWindVec.value.set(windX, windZ);
      this.weatherSurfaceUniforms.uSunDir.value.copy(_scratchKeyDir);
    }

    // Drive warm 2700K campfires/lanterns (Slice A) & living Houdini valley/bridges/colonies/fauna (Slice B)
    this.nightCamp?.update(viewerPos, atm.nightLampIntensity, { x: windX, z: windZ }, worldTime);
    const campLights = this.nightCamp?.getLightPositions() ?? [];
    _scratchSkyColor.setHex(atm.skyHorizonHex);
    this.livingWorld?.update(dt, worldTime, {
      windX,
      windZ,
      sunDir: _scratchKeyDir,
      skyColor: _scratchSkyColor,
      snowCover: atm.snowCover,
      wetness: atm.surfaceWetness,
      nightLampIntensity: atm.nightLampIntensity,
      lightAttractors: campLights,
    });

    // Drive dynamic environmental soundscape & spatial acoustics (Slice C)
    if (playing) {
      let nearestCampDist = Infinity;
      let nearestCamp: { x: number; y: number; z: number } | null = null;
      for (const lamp of campLights) {
        const d = Math.hypot(viewerPos.x - lamp.x, viewerPos.y - lamp.y, viewerPos.z - lamp.z);
        if (d < nearestCampDist) {
          nearestCampDist = d;
          nearestCamp = lamp;
        }
      }
      let nearestBeaconIdx = -1;
      let nearestBeaconDist = Infinity;
      for (let i = 0; i < BEACON_SITES.length; i++) {
        const b = BEACON_SITES[i];
        const d = Math.hypot(viewerPos.x - b.x, viewerPos.y - b.y, viewerPos.z - b.z);
        if (d < nearestBeaconDist) {
          nearestBeaconDist = d;
          nearestBeaconIdx = i;
        }
      }
      const nearestBeacon = nearestBeaconIdx >= 0 ? BEACON_SITES[nearestBeaconIdx] : null;
      const waterfallDist = Math.hypot(viewerPos.x - 21, viewerPos.z - 299);
      const speedNow = me ? Math.hypot(me.vx, me.vy, me.vz) : 0;
      const insideStructure = isInsideAcousticStructure({
        x: viewerPos.x,
        y: viewerPos.y,
        z: viewerPos.z,
        planet: me?.planet ?? null,
      });
      this.camera.getWorldDirection(_camForward);
      _camUpVec.copy(this.camera.up);
      planetarySoundscape.updateSpatialPose(this.camera.position, _camForward, _camUpVec, {
        campfire: nearestCamp,
        waterfall: { x: 21, y: groundAt(21, 299) + 4, z: 299 },
        beacon: nearestBeacon
          ? {
              x: nearestBeacon.x,
              y: nearestBeacon.y + 4,
              z: nearestBeacon.z,
              active: Boolean(s?.beacons[nearestBeaconIdx]?.active),
            }
          : null,
        ship: s?.adventure.ship
          ? {
              x: s.adventure.ship.x,
              y: s.adventure.ship.y,
              z: s.adventure.ship.z,
              speed: Math.hypot(
                s.adventure.ship.vx ?? 0,
                s.adventure.ship.vy ?? 0,
                s.adventure.ship.vz ?? 0,
              ),
            }
          : null,
      });
      planetarySoundscape.update(
        {
          windSpeed: atm.windSpeed,
          rainIntensity: atm.rainIntensity,
          snowIntensity: atm.snowIntensity,
          nightFactor: atm.nightFactor,
          atmoFactor,
          campfireProximity: clamp(1 - nearestCampDist / 38, 0, 1) * atm.nightLampIntensity,
          waterfallProximity: clamp(1 - waterfallDist / 85, 0, 1),
          speed: speedNow,
          insideStructure,
        },
        dt,
      );
    }

    this.ecologyRenderer.update(
      viewerPos,
      capturedBody?.id ?? me?.planet ?? null,
      activeSeed,
      this.interplanetary.mineralTemplate,
      atmoFactor,
      worldTime,
    );
    const discoveryCount = s?.discoveries.length ?? 0;
    if (discoveryCount > this.lastDiscoveryCount) {
      this.lastDiscoveryCount = discoveryCount;
      if (!this.externalEvents) {
        this.events.emit("poi:discovered", {
          poiId: s?.discoveries[discoveryCount - 1] ?? "",
          name: "",
          planet: capturedBody?.id ?? me?.planet ?? null,
          found: discoveryCount,
          total: discoveryCount,
        });
      }
    }

    for (const [id, g] of this.markers) {
      if (!s?.markers.some((m) => m.owner === id)) {
        this.scene.remove(g);
        this.markers.delete(id);
      }
    }
    for (const m of s?.markers || []) {
      let g = this.markers.get(m.owner);
      if (!g) {
        g = new THREE.Group();
        const ring = new THREE.Mesh(this.markerRingGeo, this.markerRingMat);
        ring.rotation.x = Math.PI / 2;
        g.add(ring);
        const ray = new THREE.Mesh(this.markerRayGeo, this.markerRayMat);
        ray.position.y = 9;
        g.add(ray);
        this.markers.set(m.owner, g);
        this.scene.add(g);
      }
      g.position.set(m.x, m.y, m.z);
      g.children[0].rotation.z = worldTime;
    }

    // True zero-GC fixed-pool particle update
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = this.particles[i];
      if (p.life <= 0) {
        this.particleSizes[i] = 0;
        continue;
      }
      p.life -= dt;
      if (p.life <= 0) {
        p.life = 0;
        this.particleSizes[i] = 0;
        continue;
      }
      p.p.addScaledVector(p.v, dt);
      p.v.y -= dt * 1.5;
      const ratio = p.life / p.max;
      const o = i * 3;
      this.particlePositions[o] = p.p.x;
      this.particlePositions[o + 1] = p.p.y;
      this.particlePositions[o + 2] = p.p.z;
      this.particleColors[o] = p.color.r * ratio;
      this.particleColors[o + 1] = p.color.g * ratio;
      this.particleColors[o + 2] = p.color.b * ratio;
      this.particleSizes[i] = p.size * ratio;
    }
    this.particlePoints.geometry.getAttribute("position").needsUpdate = true;
    this.particlePoints.geometry.getAttribute("color").needsUpdate = true;
    this.particlePoints.geometry.getAttribute("size").needsUpdate = true;

    const activeSpeed = me
      ? me.seat >= 0 && s?.adventure.ship
        ? Math.hypot(s.adventure.ship.vx, s.adventure.ship.vy, s.adventure.ship.vz)
        : Math.hypot(me.vx, me.vy, me.vz)
      : 0;
    if (this.cinematic.uniforms.uSpeedFactor) {
      this.cinematic.uniforms.uSpeedFactor.value = clamp(activeSpeed / 120, 0, 1);
    }
    this.cinematic.uniforms.time.value = t;
    this.renderer.info.reset();
    const muzzle = this.toolModel.visible && this.fpGrapple?.visible
      ? this.fpGrapple.getObjectByName("weapon-muzzle")
      : undefined;
    this.adventure.updateGrappleCables(s, me,
      muzzle && this.projectToolPoint(muzzle, this.grappleMuzzlePosition), dt, t);
    this.portals.update(s?.portals, this.camera, this.skyCamera, this.effects ? t : 0);
    let ddEntry: { group: THREE.Group; body: { radius: number } } | null = null;
    let ddBestDist = Infinity;
    for (const entry of this.interplanetary.planets.values()) {
      if (entry.body.biome !== "diamond_dust") continue;
      const d = this.camera.position.distanceTo(entry.group.position);
      if (d < ddBestDist) {
        ddBestDist = d;
        ddEntry = entry;
      }
    }
    this.diamondDustBokeh.updateForPlanet(
      ddEntry
        ? { center: ddEntry.group.position, radius: ddEntry.body.radius, camera: this.camera }
        : null,
    );
    // Keep bloom razor-clean around diamond_dust (high threshold + tight radius stops low-mip fog wash)
    if (this.diamondDustBokeh.enabled) {
      this.bloom.threshold = 2.1;
      this.bloom.radius = 0.30;
      this.bloom.strength = this.baseBloomStrength * 0.55;
    } else {
      this.bloom.threshold = DEFAULT_BLOOM_THRESHOLD;
      this.bloom.radius = DEFAULT_BLOOM_RADIUS;
      this.bloom.strength = this.baseBloomStrength;
    }
    this.toolPass.enabled = this.toolModel.visible;
    this.presentFrame(dt);
    this.frames++;
    this.canvas.dataset.frames = String(this.frames);
  }
  captureJpegDataUrl(quality = 0.85): string | null {
    try {
      this.presentFrame(0);
      const dataUrl = this.canvas.toDataURL("image/jpeg", quality);
      return dataUrl === "data:," ? null : dataUrl;
    } catch {
      return null;
    }
  }

  takeSnapshot(): string | null {
    const showTool = this.toolPass.enabled;
    try {
      this.toolPass.enabled = false;
      // Render synchronously right before reading back since preserveDrawingBuffer is false
      this.presentFrame(0);
      const photo = this.canvas.toDataURL("image/png");
      if (photo === "data:,") return null;
      this.sound("shutter");
      const flash = document.createElement("div");
      flash.className = "camera-flash";
      document.body.appendChild(flash);
      setTimeout(() => flash.remove(), 450);
      return photo;
    } catch (err) {
      console.error("Camera snapshot error:", err);
      return null;
    } finally {
      this.toolPass.enabled = showTool;
    }
  }
  project(target: Vec) {
    return this.projectPoint({ x: target.x, y: target.y + 9, z: target.z });
  }

  /** Project an exact 3D world position to clamped viewport coordinates without legacy +Y bias. */
  projectPoint(target: Vec) {
    const v = _scratchProject.set(target.x, target.y, target.z).project(this.camera);
    if (v.z > 1) return null;
    return {
      x: clamp((v.x * 0.5 + 0.5) * innerWidth, 35, innerWidth - 35),
      y: clamp((-v.y * 0.5 + 0.5) * innerHeight, 90, innerHeight - 110),
    };
  }

  minimap(canvas: HTMLCanvasElement, s: Snapshot, me: Player) {
    const ctx = canvas.getContext("2d")!;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    const scale = w / (WORLD_SIZE * 1.05);
    const px = (x: number) => w / 2 + x * scale;
    const pz = (z: number) => h / 2 + z * scale;

    ctx.strokeStyle = "#93b8c422";
    ctx.lineWidth = 1;
    for (let r = 25; r < 120; r += 25) {
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.strokeStyle = "#9dd9ec55";
    ctx.setLineDash([2, 5]);
    ctx.beginPath();
    ctx.moveTo(px(SPAWN.x), pz(SPAWN.z));
    for (const b of s.beacons) ctx.lineTo(px(b.x), pz(b.z));
    ctx.stroke();
    ctx.setLineDash([]);

    const dot = (p: Vec, c: string, r: number) => {
      ctx.fillStyle = c;
      ctx.beginPath();
      ctx.arc(px(p.x), pz(p.z), r, 0, Math.PI * 2);
      ctx.fill();
    };
    s.beacons.forEach((b) => dot(b, b.active ? "#b0f5ff" : "#eabf83", 3));
    dot(s.adventure.ship, "#d1e3dc", 5);
    dot(missionObjective(s, me).p, "#ffe1a6", 5);
    s.markers.forEach((m) => dot(m, "#ffc97f", 3));
    s.players.forEach((p) =>
      dot(p, p.id === me.id ? "#ffffff" : `#${COLORS[p.color].toString(16)}`, 3),
    );
    ctx.strokeStyle = "#ffffff";
    ctx.beginPath();
    ctx.moveTo(px(me.x), pz(me.z));
    ctx.lineTo(px(me.x) - Math.sin(me.yaw) * 11, pz(me.z) - Math.cos(me.yaw) * 11);
    ctx.stroke();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    removeEventListener("resize", this.onResize);
    if (this.compileDebounceTimer !== null) {
      clearTimeout(this.compileDebounceTimer);
      this.compileDebounceTimer = null;
    }
    for (const off of this.eventUnsubs) off();
    this.eventUnsubs = [];
    this.events.clear();
    for (const g of this.markers.values()) this.scene.remove(g);
    this.markers.clear();
    this.markerRingGeo.dispose();
    this.markerRingMat.dispose();
    this.markerRayGeo.dispose();
    this.markerRayMat.dispose();
    this.crystals.geometry.dispose();
    (this.crystals.material as THREE.Material).dispose();
    this.crystalHalo.geometry.dispose();
    (this.crystalHalo.material as THREE.Material).dispose();
    this.particlePoints.geometry.dispose();
    (this.particlePoints.material as THREE.Material).dispose();
    this.rifleEnvironment?.dispose();
    this.rifleEnvironment = null;
    this.ibl.dispose(this.scene);
    this.lutHandle.dispose();
    this.fsr.dispose();
    this.playerContactShadow.geometry.dispose();
    this.contactShadowMat?.dispose();
    this.contactShadowMat = null;
    this.contactShadowTex?.dispose();
    this.contactShadowTex = null;
    this.livingWorld.dispose();
    this.weatherSystem.dispose();
    this.nightCamp.dispose();
    this.computeClient.dispose();
    try {
      this.jetSource?.stop();
      this.jetSource?.disconnect();
    } catch {}
    this.jetSource = null;
    try {
      this.jetFilter?.disconnect();
      this.jetGain?.disconnect();
    } catch {}
    this.jetFilter = null;
    this.jetGain = null;
    this.rifleNoise = null;
    this.diamondDustBokeh.dispose();
    this.composer.dispose();
    cosmicAudio.dispose();
    planetarySoundscape.dispose();
    this.renderer.dispose();
  }
}

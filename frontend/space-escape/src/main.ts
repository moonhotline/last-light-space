import "./style.css";
import * as THREE from "three";
import { cosmicAudio } from "./sound-engine";
import { planetarySoundscape } from "./soundscape-engine";
import { setupAtmospherePanel } from "./atmosphere-panel";
import {
  ATMOSPHERE_PRESETS,
  type AtmosphereBookmarkId,
  type AtmosphereDirectorState,
} from "../shared/atmosphere-director";
import { LORE } from "../shared/adventure-data";
import {
  DEFAULT_COSMOS_SEED,
  SOLAR_SYSTEM,
  getActiveCosmosSeed,
  normalizeCosmosSeed,
  syncCosmosSeed,
} from "../shared/celestial";
import {
  connectPartyRoom,
  resolveRoomEndpoint,
  roomCode,
  type MultiplayerRoom,
  type RoomEndpoint,
} from "./party-room";
import {
  createIcons,
  Orbit,
  Volume2,
  VolumeX,
  Menu,
  ArrowUpRight,
  LogIn,
  Rocket,
  LogOut,
  Copy,
  Play,
  Maximize,
  RotateCcw,
  ArrowLeft,
  Diamond,
  Wind,
  MapPin,
  ChevronUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Hand,
  Camera,
  Navigation,
  Zap,
  Download,
  MessageSquare,
  Send,
  Image,
} from "lucide";
import { distance, WORLD_SIZE } from "../shared/map";
import { DT, MAX_PLAYERS, type Input, type Player, type Snapshot } from "../shared/types";
import type { Simulation } from "../shared/simulation";
import type { MovementWorld } from "../shared/physics";
import type { PortalAction } from "../shared/portals";
import type { TitleCameraShotId } from "../shared/event-bus";
import {
  GAME_CONFIG,
  ROOM_PROTOCOL_VERSION,
  USER_SETTINGS_STORAGE_KEY,
  defaultUserSettings,
  isActionActive,
  parseUserSettings,
  type UserSettings,
} from "../shared/game-config";
import { GameView, type Equipment } from "./scene";
import {
  downloadAsset,
  exportHoverboardGlb,
  exportTechRifleGlb,
  exportSurveyCameraGlb,
  exportGrappleLauncherGlb,
} from "./asset-loader";
import { StuntTracker } from "./stunt-tracker";
import { setupFeedbackPanel } from "./feedback-panel";
import { setupChatConsole } from "./chat-console";
import { HudController } from "./hud-controller";
import { playSingularityGenesis } from "./singularity-genesis";
const $ = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;
const text = (id: string, s: string) => {
  const el = $(id);
  if (el && el.textContent !== s) el.textContent = s;
};

const canvas = $<HTMLCanvasElement>("world");
const view = new GameView(canvas);
const keys = new Set<string>();
const pulses = new Set<string>();
const stunts = new StuntTracker();
const hudController = new HudController();

let mode: "practice" | "coop" = "practice";
let sim: Simulation | null = null;
let room: MultiplayerRoom | null = null;
let state: Snapshot | null = null;
let me: Player | null = null;
let predicted: Player | null = null;
let prediction: MovementWorld | null = null;
let lastSpaceTime = 0;
let latestPhoto: string | null = null;
let pending: Input[] = [];
let sequence = 0;
let yaw = 0;
let pitch = 0;
let playerAmmo: number = GAME_CONFIG.weapon.rifleMagSize;
let playerReloadTime = 0;
let virtualFireHeld = false;
let virtualGrappleHeld = false;
let accumulator = 0;
const frameTimer = new THREE.Timer();
frameTimer.connect(document);
let spaceAt = 0;
let simEventUnsub: (() => void) | null = null;
let reconnectTimer: number | null = null;
let reconnectAttempt = 0;
let reconnectToken: string | undefined;
let lastRoomId: string | null = null;
let intentionalLeave = false;
let sessionEpoch = 0;
let settings: UserSettings = defaultUserSettings(
  matchMedia("(prefers-reduced-motion: reduce)").matches,
);
let panel:
  | "landing"
  | "lobby"
  | "paused"
  | "result"
  | "inventory"
  | "archive"
  | "feedback"
  | null = "landing";
let endpoint: RoomEndpoint | null = null;
let muted = false;
let loading = true;
let reconnecting = false;
let lastEvent = 0;
let uiAt = 0;
let toastTimer = 0;
let lastLore = -1;
let correction = { x: 0, y: 0, z: 0 };
let prevShipSnapshot: Snapshot["adventure"]["ship"] | null = null;
const portalActions: PortalAction[] = [];

const lerpNum = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpAngle = (a: number, b: number, t: number) =>
  a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;

function interpolateShipState(
  prev: Snapshot["adventure"]["ship"],
  curr: Snapshot["adventure"]["ship"],
  alpha: number,
): Snapshot["adventure"]["ship"] {
  if (
    prev.kind !== curr.kind ||
    prev.grounded !== curr.grounded ||
    (prev.warpUntil ?? 0) !== (curr.warpUntil ?? 0) ||
    Math.hypot(curr.x - prev.x, curr.y - prev.y, curr.z - prev.z) > 600
  ) {
    return curr;
  }
  const t = Math.max(0, Math.min(1, alpha));
  return {
    ...curr,
    x: lerpNum(prev.x, curr.x, t),
    y: lerpNum(prev.y, curr.y, t),
    z: lerpNum(prev.z, curr.z, t),
    vx: lerpNum(prev.vx, curr.vx, t),
    vy: lerpNum(prev.vy, curr.vy, t),
    vz: lerpNum(prev.vz, curr.vz, t),
    yaw: lerpAngle(prev.yaw, curr.yaw, t),
    pitch: lerpNum(prev.pitch ?? 0, curr.pitch ?? 0, t),
    bank: lerpNum(prev.bank, curr.bank, t),
    throttle: lerpNum(prev.throttle ?? 0, curr.throttle ?? 0, t),
    boostPulse: lerpNum(prev.boostPulse ?? 0, curr.boostPulse ?? 0, t),
  };
}

let SimulationCtor: typeof import("../shared/simulation").Simulation | null = null;
let MovementWorldCtor: typeof import("../shared/physics").MovementWorld | null = null;
let initPhysicsFn: typeof import("../shared/physics").initPhysics | null = null;

const mobile = () => matchMedia("(pointer: coarse)").matches || innerWidth <= 760;

function paintIcons() {
  createIcons({
    icons: {
      Orbit,
      Volume2,
      VolumeX,
      Menu,
      ArrowUpRight,
      LogIn,
      Rocket,
      LogOut,
      Copy,
      Play,
      Maximize,
      RotateCcw,
      ArrowLeft,
      Diamond,
      Wind,
      MapPin,
      ChevronUp,
      ChevronDown,
      ChevronLeft,
      ChevronRight,
      Hand,
      Camera,
      Navigation,
      Zap,
      Download,
      MessageSquare,
      Send,
      Image,
    },
  });
}

function notice(message: string) {
  clearTimeout(toastTimer);
  text("toast", message);
  $("toast").hidden = false;
  toastTimer = window.setTimeout(() => {
    $("toast").hidden = true;
  }, 3800);
}

function show(next: typeof panel) {
  panel = next;
  for (const id of [
    "landing",
    "lobby",
    "paused",
    "result",
    "inventory",
    "archive",
    "feedbackSheet",
  ]) {
    $(id).hidden = (next === "feedback" ? "feedbackSheet" : next) !== id;
  }
  $("overlay").hidden = !next;
  $("hud").hidden = !state || state.phase === "lobby";
  document.body.dataset.paused = String(!!next);
  document.body.dataset.panel = next ?? "";
  keys.clear();
  pulses.clear();
  virtualFireHeld = false;
  virtualGrappleHeld = false;
  spaceAt = 0;
  if (next) {
    accumulator = 0;
    document.exitPointerLock();
  }
}

function persistSettings() {
  try {
    localStorage.setItem(USER_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {}
}

function loadSettings() {
  const fallback = defaultUserSettings(
    matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  try {
    const raw = localStorage.getItem(USER_SETTINGS_STORAGE_KEY);
    if (raw) {
      settings = parseUserSettings(JSON.parse(raw), fallback);
      return;
    }
    const legacyCallsign = localStorage.getItem("last_light_callsign");
    settings = legacyCallsign
      ? { ...fallback, callsign: legacyCallsign.trim().slice(0, 16) || fallback.callsign }
      : fallback;
  } catch {
    settings = fallback;
  }
}

function applyAudioVolume() {
  const vol = muted ? 0 : settings.volume;
  view.listener?.setMasterVolume(vol);
  cosmicAudio.setVolume(vol);
  planetarySoundscape.setVolume(vol);
  planetarySoundscape.setMuted(muted);
}

function unlockAudio() {
  applyAudioVolume();
  const vol = muted ? 0 : settings.volume;
  void view
    .audio(vol)
    .then(() => {
      applyAudioVolume();
    })
    .catch(() => notice("音频暂时不可用"));
}

function lock() {
  if (!mobile()) void canvas.requestPointerLock()?.catch(() => undefined);
}

function chooseMode(next: typeof mode) {
  mode = next;
  $("practiceTab").setAttribute("aria-selected", String(mode === "practice"));
  $("coopTab").setAttribute("aria-selected", String(mode === "coop"));
  $("coopForm").hidden = mode !== "coop";
  const soloSeedForm = $("soloSeedForm");
  if (soloSeedForm) soloSeedForm.hidden = mode !== "practice";
  const launchGenesisBtn = $("launchGenesis");
  if (launchGenesisBtn) launchGenesisBtn.hidden = mode !== "practice";
  text("launch", mode === "practice" ? "降落星球" : "创建房间");
  text(
    "entryStatus",
    mode === "practice"
      ? "你的下一步，通向星辰。"
      : endpoint
        ? "邀请伙伴，一起点亮星图。"
        : "联机频道未接通 · 仍可独自探索",
  );
}

function selectedSoloSeed(): number {
  const input = $("cosmosSeed") as HTMLInputElement | null;
  const inputVal = input ? Number(input.value) : NaN;
  if (Number.isFinite(inputVal) && inputVal > 0) return normalizeCosmosSeed(inputVal);
  const urlSeed = Number(new URLSearchParams(location.search).get("seed"));
  if (Number.isFinite(urlSeed) && urlSeed > 0) return normalizeCosmosSeed(urlSeed);
  return DEFAULT_COSMOS_SEED;
}

const callsign = () => {
  const val = $<HTMLInputElement>("callsign").value.trim().slice(0, 16);
  if (val) {
    settings.callsign = val;
    persistSettings();
  }
  return val || "探索员";
};

function clearReconnectState() {
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  reconnectAttempt = 0;
  reconnecting = false;
  const el = document.getElementById("reconnectStatus");
  if (el) {
    el.hidden = true;
    el.textContent = "";
  }
}

function releaseSession() {
  sessionEpoch++;
  intentionalLeave = true;
  clearReconnectState();
  reconnectToken = undefined;
  lastRoomId = null;
  if (simEventUnsub) {
    simEventUnsub();
    simEventUnsub = null;
  }
  view.externalEvents = false;
  const old = room;
  room = null;
  if (old) void old.leave();
  sim?.dispose();
  sim = null;
  prediction?.dispose();
  prediction = null;
  state = me = predicted = null;
  portalActions.length = 0;
  pending = [];
  virtualFireHeld = false;
  virtualGrappleHeld = false;
  playerAmmo = GAME_CONFIG.weapon.rifleMagSize;
  playerReloadTime = 0;
  sequence = 0;
  yaw = 0;
  pitch = 0;
  accumulator = 0;
  correction = { x: 0, y: 0, z: 0 };
  prevShipSnapshot = null;
  lastEvent = 0;
  lastLore = -1;
  stunts.reset();
  latestPhoto = null;
  const savePhotoBtn = $("savePhoto") as HTMLButtonElement | null;
  if (savePhotoBtn) savePhotoBtn.disabled = true;
  const skateBtn = $("toggleSkate");
  if (skateBtn) skateBtn.textContent = "装备滑板 (Z)";
  hudController.reset();
  view.resetSessionState();
  delete document.body.dataset.phase;
  $("journal").hidden = true;
  document.exitPointerLock();
}

async function loadSimulation() {
  if (!SimulationCtor || !MovementWorldCtor || !initPhysicsFn) {
    const [s, p] = await Promise.all([
      import("../shared/simulation"),
      import("../shared/physics"),
    ]);
    SimulationCtor = s.Simulation;
    MovementWorldCtor = p.MovementWorld;
    initPhysicsFn = p.initPhysics;
  }
  await initPhysicsFn();
}

function openLore(id: number) {
  const clue = LORE[id];
  if (!clue) return;
  text("loreSite", clue.site);
  text("loreTitle", clue.title);
  text("loreText", clue.text);
  text("loreNext", clue.short);
  show("archive");
}

function renderResult() {
  if (!state) return;
  hudController.renderResult(state, me, mode, room?.sessionId, stunts.localTrickScore);
}

function receive(next: Snapshot) {
  syncCosmosSeed(next.seed);
  const previous = state?.phase;
  const previousCompleted = state?.completedAt ?? -1;
  const previousWarp = state?.adventure.ship.warpUntil ?? 0;
  const previousTransit = me?.portalTransit ?? 0;
  state = next;
  me = state.players.find((p) => p.id === (room?.sessionId || "local")) || null;
  if (me) {
    playerAmmo = me.ammo ?? GAME_CONFIG.weapon.rifleMagSize;
    playerReloadTime = me.reloadTime ?? 0;
  }
  if (me && me.seat >= 0 && (next.adventure.ship.warpUntil ?? 0) > previousWarp) {
    yaw = me.yaw;
    pending = [];
    correction = { x: 0, y: 0, z: 0 };
    prevShipSnapshot = null;
  }
  const portaled = !!me && (me.portalTransit ?? 0) > previousTransit;
  if (me && portaled) {
    view.sound("portal-transit");
    portalActions.length = 0;
    yaw = me.yaw;
    pitch = me.pitch;
    pending = [];
    correction = { x: 0, y: 0, z: 0 };
  }
  if (mode === "coop" && me && next.phase !== "lobby") {
    if (!prediction && MovementWorldCtor) {
      prediction = new MovementWorldCtor();
      prediction.add(me.id, me);
    }
    if (prediction) {
      const before = predicted;
      predicted = structuredClone(me);
      prediction.syncDynamicEntities(next.adventure, next.time);
      prediction.reset(me.id, me);
      pending = pending.filter((i) => i.seq > me!.ack);
      for (const i of pending) {
        if (predicted.seat < 0) prediction.move(predicted, i);
        prediction.step();
      }
      if (!portaled && before && previous !== "lobby" && distance(before, predicted) < 3) {
        correction = {
          x: before.x - predicted.x,
          y: Math.abs(before.y - predicted.y) < 1 ? before.y - predicted.y : 0,
          z: before.z - predicted.z,
        };
      }
    }
  }
  if (mode === "coop" && room) {
    text("linkState", `房间 ${room.roomId} · ${next.players.length}/${MAX_PLAYERS} 人`);
  }
  if (reconnecting) {
    clearReconnectState();
    text("pauseTitle", "片刻，仰望星空");
  }
  if (next.phase === "active" && panel === "lobby") {
    show(null);
    lock();
    unlockAudio();
  }
  if (next.phase !== previous) {
    if (next.phase === "lobby") {
      prediction?.dispose();
      prediction = null;
      predicted = null;
      pending = [];
      show("lobby");
    } else if (next.phase === "active") {
      yaw = me?.yaw || 0;
      pitch = 0;
      accumulator = 0;
      show(mode === "coop" && !mobile() ? "paused" : null);
    } else if (next.phase === "won") {
      $("journal").hidden = false;
      show("result");
      renderResult();
    }
  }
  if (next.completedAt > 0 && previousCompleted <= 0 && next.phase !== "won") {
    $("journal").hidden = false;
    show("result");
    renderResult();
  }
  if (next.eventId !== lastEvent) {
    lastEvent = next.eventId;
    if (next.eventId) notice(next.event);
  }
  if (me && me.lore !== lastLore) {
    lastLore = me.lore;
    if (lastLore >= 0 && panel !== "result") openLore(lastLore);
  }
  document.body.dataset.phase = state.phase;
  document.body.dataset.players = String(state.players.length);
}

async function practice(requestedSeed?: number) {
  releaseSession();
  mode = "practice";
  text("entryStatus", "正在准备着陆…");
  $<HTMLButtonElement>("launch").disabled = true;
  const genesisBtn = $("launchGenesis") as HTMLButtonElement | null;
  if (genesisBtn) genesisBtn.disabled = true;
  try {
    await loadSimulation();
    const seed = normalizeCosmosSeed(
      typeof requestedSeed === "number" && Number.isFinite(requestedSeed)
        ? requestedSeed
        : selectedSoloSeed(),
    );
    const seedInput = $("cosmosSeed") as HTMLInputElement | null;
    if (seedInput) seedInput.value = String(seed);
    sim = new SimulationCtor!(seed);
    if (simEventUnsub) simEventUnsub();
    view.externalEvents = true;
    simEventUnsub = sim.events.onAny((env) => {
      view.events.emit(env.type, env.payload as never);
    });
    sim.add("local", callsign());
    sim.start("local");
    receive(sim.snapshot());
    show(null);
    lock();
    unlockAudio();
    text("linkState", `独自探索 · SEED ${seed}`);
  } catch (e) {
    console.error(e);
    text("entryStatus", "着陆失败，请刷新重试");
  } finally {
    $<HTMLButtonElement>("launch").disabled = false;
    if (genesisBtn) genesisBtn.disabled = false;
  }
}

function applySoloCosmosSeed(nextSeed: number): number | null {
  if (!sim || !Number.isFinite(nextSeed) || nextSeed <= 0) return null;
  const clean = sim.setCosmosSeed(nextSeed);
  const seedInput = $("cosmosSeed") as HTMLInputElement | null;
  if (seedInput) seedInput.value = String(clean);
  view.interplanetary.syncCosmosSeed(clean);
  receive(sim.snapshot());
  text("linkState", `独自探索 · SEED ${clean}`);
  return clean;
}

const chatConsole = setupChatConsole({
  canvas,
  getSim: () => sim,
  getRoom: () => room,
  getMe: () => me,
  getSeed: () => state?.seed ?? getActiveCosmosSeed(),
  onSetSeed: applySoloCosmosSeed,
  notice,
  lock,
});

function closeFeedbackPanel() {
  const back = !state ? "landing" : state.phase === "lobby" ? "lobby" : null;
  show(back);
  if (!back) lock();
}

setupFeedbackPanel({
  canvas,
  captureScreenshot: () => view.captureJpegDataUrl(0.85),
  getAuthor: () => me?.name || "探索员",
  isFeedbackOpen: () => panel === "feedback",
  openFeedback: () => show("feedback"),
  closeFeedback: closeFeedbackPanel,
  notice,
});

function wireRoomHandlers(joined: MultiplayerRoom) {
  if (joined.reconnectionToken) {
    reconnectToken = joined.reconnectionToken;
  }
  joined.onMessage("snapshot", receive);
  joined.onMessage("welcome", (data: any) => {
    if (data && data.ok === false) {
      intentionalLeave = true;
      clearReconnectState();
      notice(`协议版本不兼容：服务端 ${data.protocolVersion ?? "unknown"}`);
      return;
    }
    if (!joined.reconnectionToken && typeof data?.reconnectToken === "string" && data.reconnectToken) {
      reconnectToken = data.reconnectToken;
    }
  });
  joined.onMessage("chat", (data: any) => chatConsole.addMessage(data));
  joined.onError(() => notice("通讯异常，正在尝试保持连接"));
  joined.onLeave((info) => {
    if (room !== joined || intentionalLeave || state?.phase === "lobby") return;
    if (info?.code === 1000 || info?.code === 4000 || info?.code === 4001 || info?.code === 4003) {
      reconnecting = true;
      show("paused");
      text("pauseTitle", "通讯已断开");
      const el = document.getElementById("reconnectStatus");
      if (el) {
        el.hidden = false;
        el.textContent = info.code === 4003 ? "会话已过期，请返回主界面重新加入。" : "房间已拒绝连接，请返回主界面重试。";
      }
      return;
    }
    scheduleAutoReconnect();
  });
}

function scheduleAutoReconnect() {
  if (!endpoint || !lastRoomId || intentionalLeave) return;
  if (reconnectAttempt >= GAME_CONFIG.multiplayer.reconnectMaxAttempts) {
    reconnecting = true;
    show("paused");
    text("pauseTitle", "通讯已断开");
    const el = document.getElementById("reconnectStatus");
    if (el) {
      el.hidden = false;
      el.textContent = "多次重连失败，请返回主界面重新加入。";
    }
    return;
  }
  const epoch = sessionEpoch;
  reconnecting = true;
  show("paused");
  text("pauseTitle", "正在恢复通讯");
  const attempt = ++reconnectAttempt;
  const delayMs = Math.min(
    GAME_CONFIG.multiplayer.reconnectMaxDelayMs,
    GAME_CONFIG.multiplayer.reconnectBaseDelayMs * Math.pow(2, attempt - 1),
  );
  const el = document.getElementById("reconnectStatus");
  if (el) {
    el.hidden = false;
    el.textContent = `连接中断，正在尝试第 ${attempt}/${GAME_CONFIG.multiplayer.reconnectMaxAttempts} 次重连…`;
  }
  if (reconnectTimer !== null) clearTimeout(reconnectTimer);
  reconnectTimer = window.setTimeout(async () => {
    reconnectTimer = null;
    if (epoch !== sessionEpoch || !endpoint || !lastRoomId || intentionalLeave) return;
    try {
      const prevSessionId = room?.sessionId;
      const rejoined = await connectPartyRoom(
        endpoint,
        lastRoomId,
        callsign(),
        false,
        reconnectToken,
      );
      if (epoch !== sessionEpoch || intentionalLeave) {
        void rejoined.leave();
        return;
      }
      correction = { x: 0, y: 0, z: 0 };
      if (prevSessionId && rejoined.sessionId !== prevSessionId) {
        pending = [];
      }
      room = rejoined;
      wireRoomHandlers(rejoined);
      rejoined.send("hello", { version: ROOM_PROTOCOL_VERSION });
      rejoined.send("sync");
      clearReconnectState();
      show(null);
      lock();
      notice("已重新连接至房间");
    } catch (err) {
      if (epoch !== sessionEpoch || intentionalLeave) return;
      const msg = err instanceof Error ? err.message.toLowerCase() : "";
      if (msg.includes("expired") || msg.includes("full") || msg.includes("4001") || msg.includes("4003")) {
        reconnecting = true;
        show("paused");
        text("pauseTitle", "通讯已断开");
        const statusEl = document.getElementById("reconnectStatus");
        if (statusEl) {
          statusEl.hidden = false;
          statusEl.textContent = "会话已失效或房间已满，请返回主界面重新加入。";
        }
        return;
      }
      scheduleAutoReconnect();
    }
  }, delayMs);
}

async function connect(create: boolean) {
  if (!endpoint) {
    text("entryStatus", "通讯频道暂未接通");
    return;
  }
  const code = $<HTMLInputElement>("roomCode").value.trim().toUpperCase();
  if (!create && !/^[A-F0-9]{6}$/.test(code)) {
    text("entryStatus", "请输入六位房间编号");
    return;
  }
  sessionEpoch++;
  intentionalLeave = false;
  clearReconnectState();
  $<HTMLButtonElement>("launch").disabled = $<HTMLButtonElement>("join").disabled = true;
  text("entryStatus", "正在建立通讯…");
  unlockAudio();
  try {
    const joined = await connectPartyRoom(
      endpoint,
      create ? roomCode() : code,
      callsign(),
      create,
    );
    room = joined;
    lastRoomId = joined.roomId;
    wireRoomHandlers(joined);
    text("roomLabel", joined.roomId);
    text("linkState", `房间 ${joined.roomId}`);
    joined.send("hello", { version: ROOM_PROTOCOL_VERSION });
    joined.send("sync");
    show("lobby");
    // Prediction is only needed after the expedition starts. Warm it while the
    // crew gathers so a large physics module never blocks room creation.
    void loadSimulation().catch(() => notice("本地预测暂不可用"));
    history.replaceState({}, "", `?room=${joined.roomId}`);
  } catch {
    text("entryStatus", "房间不可用：检查编号或创建新房间");
  } finally {
    $<HTMLButtonElement>("launch").disabled = $<HTMLButtonElement>("join").disabled = false;
  }
}

function command(action: string) {
  if (panel || !state || state.phase === "lobby" || !me) return;
  sim ? sim.action(me.id, action) : room?.send("action", action);
  if (action === "mark") view.sound("mark");
}

const stuntCallbacks = {
  command,
  playSound: (name: string, pitch?: number) => view.sound(name, pitch),
};

function toggleHoverboard() {
  if (panel || !state || state.phase === "lobby" || !me) return;
  stunts.isSkating = !stunts.isSkating;
  view.sound(stunts.isSkating ? "jump" : "dash", 1.2);
  notice(stunts.isSkating ? "反重力滑板已装备 (按 Z 收起)" : "反重力滑板已收起");
  const btn = $("toggleSkate");
  if (btn) btn.textContent = stunts.isSkating ? "收起滑板 (Z)" : "装备滑板 (Z)";
}

function makeInput(): Input {
  const active = !panel && !reconnecting;
  const aboard = (me?.seat ?? -1) >= 0;
  const input: Input = {
    seq: ++sequence,
    portalAction: active ? portalActions.shift() : undefined,
    portalTransit: me?.portalTransit ?? 0,
    warpUntil: state?.adventure.ship.warpUntil ?? 0,
    forward: active
      ? Number(isActionActive(keys, aboard ? "ship_forward" : "move_forward")) -
        Number(isActionActive(keys, aboard ? "ship_back" : "move_back"))
      : 0,
    side: active
      ? Number(isActionActive(keys, aboard ? "ship_right" : "move_right")) -
        Number(isActionActive(keys, aboard ? "ship_left" : "move_left"))
      : 0,
    yaw,
    pitch,
    sprint: active && isActionActive(keys, aboard ? "ship_boost" : "sprint"),
    jump: active && isActionActive(keys, aboard ? "ship_climb" : "jump_jet", pulses),
    jet:
      active &&
      !aboard &&
      isActionActive(keys, "jump_jet", pulses) &&
      performance.now() - spaceAt > GAME_CONFIG.controls.jetHoldDelayMs,
    dash: active && !aboard && isActionActive(keys, "dash", pulses),
    grapple:
      active &&
      !aboard &&
      (isActionActive(keys, "grapple_hold", pulses) ||
        virtualGrappleHeld ||
        (view.activeWeapon === "grapple" && keys.has("Mouse0"))),
    fire:
      active &&
      view.activeWeapon !== "portal" &&
      (keys.has("Mouse0") || virtualFireHeld),
    reload: active && !aboard && isActionActive(keys, "reload", pulses),
    brake: active && isActionActive(keys, "ship_brake"),
    descend: active && aboard && isActionActive(keys, "ship_descend"),
    interact: active && isActionActive(keys, "interact", pulses),
    skate: active && stunts.isSkating,
  };
  pulses.clear();
  if (!active) portalActions.length = 0;
  return input;
}

function step() {
  if (!state || state.phase === "lobby" || !me || reconnecting) return;
  if (!panel) {
    const aboard = me.seat >= 0;
    yaw +=
      (Number(isActionActive(keys, aboard ? "ship_yaw_left" : "look_left")) -
        Number(isActionActive(keys, aboard ? "ship_yaw_right" : "look_right"))) *
      DT *
      GAME_CONFIG.controls.keyTurnRate;
    const arrowPitch = aboard
      ? (Number(isActionActive(keys, "ship_pitch_up")) -
          Number(isActionActive(keys, "ship_pitch_down"))) *
        GAME_CONFIG.controls.keyPitchRate
      : 0;
    const pitchDelta =
      (arrowPitch +
        (!aboard
          ? Number(isActionActive(keys, "look_up")) -
            (isActionActive(keys, "look_down") ? GAME_CONFIG.controls.keyPitchDownRate : 0)
          : 0)) *
      DT;
    const maxPitchLimit = aboard
      ? GAME_CONFIG.controls.pitchLimitAboard
      : GAME_CONFIG.controls.pitchLimitOnFootKey;
    pitch = Math.max(-maxPitchLimit, Math.min(maxPitchLimit, pitch + pitchDelta));
  }
  if (sim) {
    if (panel) return;
    if (state?.adventure.ship) {
      prevShipSnapshot = { ...state.adventure.ship };
    }
    const input = makeInput();
    sim.input(me.id, input);
    sim.tick();
    receive(sim.snapshot());
  } else if (room && predicted && prediction) {
    const i = makeInput();
    room.send("input", i);
    pending.push(i);
    if (pending.length > GAME_CONFIG.multiplayer.maxPendingInputs) {
      pending = [];
      show("paused");
      notice("网络延迟过高，请等待同步");
    }
    if (predicted.seat < 0) prediction.move(predicted, i);
    prediction.step();
  }
  stunts.update(DT, predicted || me, yaw, stuntCallbacks);
}

function inventory() {
  if (!state || state.phase === "lobby" || !me) return;
  if (panel === "inventory") {
    resumeGame();
    return;
  }
  show("inventory");
  hudController.paintInventory(state, me, mode, openLore);
}

function resumeGame() {
  show(null);
  command("close-lore");
  lock();
  unlockAudio();
}

let measured = 0;
let measureSeconds = 0;
let fps = 60;

function frame(now: number) {
  frameTimer.update();
  const elapsed = Math.max(0, frameTimer.getDelta());
  const dt = Math.min(GAME_CONFIG.camera.maxFrameDeltaSec, elapsed);
  if (panel || reconnecting) {
    accumulator = 0;
  } else {
    accumulator += dt;
    while (accumulator >= DT) {
      accumulator -= DT;
      step();
    }
  }
  for (const axis of ["x", "y", "z"] as const) {
    correction[axis] *= Math.exp(-dt * 18);
  }
  const localShipSeated = !!(sim && state && me && me.seat >= 0);
  const canInterpLocalShip = !!(localShipSeated && prevShipSnapshot && !panel);
  const renderAlpha = Math.max(0, Math.min(1, accumulator / DT));
  const interpShip = canInterpLocalShip
    ? interpolateShipState(prevShipSnapshot!, state!.adventure.ship, renderAlpha)
    : null;
  const renderState =
    state && interpShip
      ? { ...state, adventure: { ...state.adventure, ship: interpShip } }
      : state;
  const p = predicted || me;
  const cameraPlayer =
    me && p
      ? {
          ...p,
          x: interpShip ? interpShip.x : p.x + correction.x,
          y: interpShip ? interpShip.y : p.y + correction.y,
          z: interpShip ? interpShip.z : p.z + correction.z,
          yaw,
          pitch,
        }
      : null;
  const isPilot = !!(me && me.seat === 0 && state?.adventure.ship.seats?.[0] === me.id);
  const controlsActive = !panel && !reconnecting;
  const pilotFlight = state?.adventure.ship
    ? isPilot && controlsActive
      ? {
          boosting: isActionActive(keys, "ship_boost") && !isActionActive(keys, "ship_brake"),
          braking: isActionActive(keys, "ship_brake"),
          climbing: isActionActive(keys, "ship_climb") && !isActionActive(keys, "ship_brake"),
          descending:
            isActionActive(keys, "ship_brake") || isActionActive(keys, "ship_descend"),
          forwardThrust:
            !isActionActive(keys, "ship_brake") &&
            (isActionActive(keys, "ship_forward") || isActionActive(keys, "ship_boost")),
        }
      : {
          boosting: Boolean(state.adventure.ship.boosting),
          braking: Boolean(state.adventure.ship.braking),
          climbing: (state.adventure.ship.verticalThrust ?? 0) > 0.1,
          descending: (state.adventure.ship.verticalThrust ?? 0) < -0.1,
          forwardThrust: (state.adventure.ship.forwardThrust ?? 0) > 0.05,
        }
    : undefined;
  view.render(
    renderState,
    state?.phase === "lobby" ? null : cameraPlayer,
    dt,
    now / 1000,
    !panel,
    sim?.physics || prediction,
    pilotFlight,
    localShipSeated,
  );
  measured++;
  measureSeconds += elapsed;
  if (measureSeconds >= 2) {
    fps = measured / measureSeconds;
    measured = 0;
    measureSeconds = 0;
  }
  if (now - uiAt > 90 && state && me) {
    hudController.render({
      state,
      me,
      predicted,
      mode,
      panel,
      roomSessionId: room?.sessionId,
      keys,
      yaw,
      playerAmmo,
      playerReloadTime,
      physics: sim?.physics || prediction,
      view,
      stunts,
      openLore,
    });
    uiAt = now;
  }
  requestAnimationFrame(frame);
}

$("practiceTab").onclick = () => chooseMode("practice");
$("coopTab").onclick = () => chooseMode("coop");
// Event-driven title screen camera director bindings
const shotButtons = Array.from(document.querySelectorAll<HTMLButtonElement>(".shot-btn"));
for (const btn of shotButtons) {
  btn.onclick = () => {
    const shot = btn.dataset.shot as TitleCameraShotId | undefined;
    if (shot) view.setTitleCameraShot(shot);
  };
}
view.events.on("camera:shot_changed", ({ shotId, label }) => {
  for (const btn of shotButtons) {
    const active = btn.dataset.shot === shotId;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  }
  if (panel === "landing") text("entryStatus", label);
});
$("randomizeSeed") &&
  ($("randomizeSeed").onclick = () => {
    const input = $("cosmosSeed") as HTMLInputElement | null;
    if (input) {
      input.value = String(Math.floor(1 + Math.random() * 999999));
    }
  });
$("launch").onclick = () => {
  if (!loading) mode === "practice" ? void practice(selectedSoloSeed()) : void connect(true);
};
$("launchGenesis") &&
  ($("launchGenesis").onclick = async () => {
    if (loading || mode !== "practice") return;
    const seed = selectedSoloSeed();
    const launchBtn = $<HTMLButtonElement>("launch");
    const genesisBtn = $<HTMLButtonElement>("launchGenesis");
    launchBtn.disabled = true;
    genesisBtn.disabled = true;
    try {
      await playSingularityGenesis(seed);
      await practice(seed);
    } finally {
      launchBtn.disabled = false;
      genesisBtn.disabled = false;
    }
  });
$("join").onclick = () => {
  if (!loading) void connect(false);
};
$("begin").onclick = () => {
  room?.send("start");
  lock();
  unlockAudio();
};

function leave() {
  releaseSession();
  show("landing");
  chooseMode(mode);
  history.replaceState({}, "", location.pathname);
  text("linkState", "KEPLER / 07");
}

for (const id of ["leave", "leaveLobby", "home"]) $(id).onclick = leave;
$("again").onclick = () => {
  if (sim) void practice();
  else room?.send("restart");
};
$("journal").onclick = () => {
  show("result");
  renderResult();
};
$("explore").onclick = () => {
  show(null);
  lock();
  unlockAudio();
};
$("copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText(`${location.origin}${location.pathname}?room=${room?.roomId}`);
    notice("邀请链接已复制");
  } catch {
    notice(`房间编号 ${room?.roomId}`);
  }
};
$("pause").onclick = () => {
  if (state && state.phase !== "lobby") show("paused");
};
$("resume").onclick = () => {
  if (!reconnecting) {
    show(null);
    lock();
    unlockAudio();
  }
};
$("fullscreen").onclick = () => {
  if (document.fullscreenElement) void document.exitFullscreen();
  else void document.documentElement.requestFullscreen().catch(() => notice("全屏不可用"));
};
$("sensitivity").oninput = () => {
  settings.sensitivity = Number($<HTMLInputElement>("sensitivity").value);
  persistSettings();
};
$("volume").oninput = () => {
  settings.volume = Number($<HTMLInputElement>("volume").value);
  persistSettings();
  applyAudioVolume();
};
$("effects").oninput = () => {
  settings.effects = Number($<HTMLInputElement>("effects").value);
  view.effects = settings.effects;
  persistSettings();
};
$("sound").onclick = () => {
  muted = !muted;
  settings.muted = muted;
  persistSettings();
  unlockAudio();
  applyAudioVolume();
  const icon = document.createElement("i");
  icon.dataset.lucide = muted ? "volume-x" : "volume-2";
  $("sound").replaceChildren(icon);
  $("sound").setAttribute("aria-label", muted ? "开启声音" : "静音");
  paintIcons();
};

function updateViewfinderVisibility() {
  const vf = document.getElementById("cameraViewfinder");
  if (vf) vf.hidden = view.activeWeapon !== "camera" || view.thirdPerson;
}

function camera() {
  view.toggleCamera();
  updateViewfinderVisibility();
}

$("camera").onclick = camera;
$("recall").onclick = () => {
  show(null);
  command("respawn");
  lock();
};

function keyDown(key: string) {
  if (!keys.has(key) && ["KeyE", "KeyQ", "KeyC", "Space"].includes(key)) {
    pulses.add(key);
  }
  if (key === "Space" && !keys.has(key)) {
    const now = performance.now();
    if (stunts.isSkating && me?.grounded && now - lastSpaceTime < GAME_CONFIG.controls.doubleTapOllieMs) {
      command("ollie");
      view.sound("jet", 1.4);
    }
    lastSpaceTime = now;
    spaceAt = now;
  }
  keys.add(key);
}

function selectWeapon(w: Equipment) {
  if (w === "portal" && (!state?.portals || !me || me.seat >= 0)) return;
  keys.delete("Mouse0");
  view.setWeapon(w);
  const slots: Record<Exclude<Equipment, "none">, string> = {
    rifle: "wepRifle",
    grapple: "wepGrapple",
    camera: "wepCamera",
    portal: "wepPortal",
  };
  for (const [key, id] of Object.entries(slots)) {
    const el = document.getElementById(id);
    if (el) el.classList.toggle("active", key === w);
  }
  $("touchPortal").classList.toggle("active", w === "portal");
  if (w === "camera" || w === "portal") view.thirdPerson = false;
  updateViewfinderVisibility();
}

function togglePortalGun() {
  selectWeapon(view.activeWeapon === "portal" ? "none" : "portal");
}

function usePortalGun(action: PortalAction) {
  if (panel || reconnecting || !state?.portals || !me || me.seat >= 0 || view.activeWeapon !== "portal") {
    return;
  }
  if (portalActions.length < 8) portalActions.push(action);
}

function capturePhoto() {
  selectWeapon("camera");
  // Capture after the world has rendered from the newly selected camera view.
  requestAnimationFrame(() => {
    const photo = view.takeSnapshot();
    if (!photo) {
      notice("拍照失败，请重试");
      return;
    }
    latestPhoto = photo;
    $<HTMLButtonElement>("savePhoto").disabled = false;
    notice("已拍照，可在物品栏保存");
  });
}

addEventListener("keydown", (e) => {
  if ((e.target as HTMLElement)?.matches("input, textarea")) {
    if (e.code === "Escape") {
      (e.target as HTMLElement).blur();
      $("chatForm").hidden = true;
      lock();
    }
    return;
  }
  if (e.code === "Enter" && !panel && state && state.phase !== "lobby") {
    e.preventDefault();
    const chatForm = $("chatForm");
    const chatInput = $<HTMLInputElement>("chatInput");
    if (chatForm.hidden) {
      chatForm.hidden = false;
      chatInput.focus();
      document.exitPointerLock();
    } else {
      chatForm.dispatchEvent(new Event("submit"));
    }
    return;
  }
  if (e.code === "Escape" && panel === "feedback") {
    closeFeedbackPanel();
    return;
  }
  if (e.code === "Escape" && state && state.phase !== "lobby") {
    if (panel === "inventory" || panel === "archive") {
      resumeGame();
      return;
    }
    show("paused");
    return;
  }
  if (e.code === "Tab" && state && state.phase !== "lobby") {
    e.preventDefault();
    inventory();
    return;
  }
  if (panel) return;
  if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) {
    e.preventDefault();
  }
  if (
    (me?.seat ?? -1) >= 0 &&
    e.ctrlKey &&
    ["KeyW", "KeyA", "KeyS", "KeyD", "KeyC"].includes(e.code)
  ) {
    e.preventDefault();
  }
  keyDown(e.code);
  if (e.repeat) return;
  if (e.code === "Digit1") selectWeapon(view.activeWeapon === "rifle" ? "none" : "rifle");
  if (e.code === "Digit2") selectWeapon(view.activeWeapon === "grapple" ? "none" : "grapple");
  if (e.code === "Digit3") selectWeapon(view.activeWeapon === "camera" ? "none" : "camera");
  if (e.code === "KeyF") togglePortalGun();
  if (e.code === "KeyY") command("recall-fighter");
  if (e.code === "Digit0" || e.code === "Backquote") selectWeapon("none");
  if (e.code === "KeyT") command("mark");
  if (e.code === "KeyV") camera();
  if (e.code === "KeyP") capturePhoto();
  if (e.code === "KeyZ") toggleHoverboard();
  if (e.code === "KeyR") {
    command("reload");
  }
  if (e.code === "KeyB") command("respawn");
  if (e.code === "KeyG") command("heal");
  if (e.code === "KeyH") document.body.classList.toggle("hide-hud");
});

addEventListener("keyup", (e) => keys.delete(e.code));
addEventListener("blur", () => {
  keys.clear();
  virtualFireHeld = false;
  virtualGrappleHeld = false;
  if (sim && state?.phase === "active") show("paused");
});
addEventListener(
  "wheel",
  (e) => {
    if (document.pointerLockElement !== canvas || panel) return;
    if (view.activeWeapon === "camera") {
      const delta = e.deltaY > 0 ? -GAME_CONFIG.weapon.cameraZoomStep : GAME_CONFIG.weapon.cameraZoomStep;
      view.cameraZoom = Math.max(
        GAME_CONFIG.weapon.cameraMinZoom,
        Math.min(GAME_CONFIG.weapon.cameraMaxZoom, view.cameraZoom + delta),
      );
      return;
    }
    const weapons: Equipment[] = [
      "none",
      "rifle",
      "grapple",
      "camera",
      ...(state?.portals && me && me.seat < 0 ? ["portal" as const] : []),
    ];
    const idx = weapons.indexOf(view.activeWeapon);
    const nextIdx =
      idx === -1
        ? e.deltaY > 0
          ? 1
          : weapons.length - 1
        : e.deltaY > 0
          ? (idx + 1) % weapons.length
          : (idx - 1 + weapons.length) % weapons.length;
    selectWeapon(weapons[nextIdx]);
  },
  { passive: true },
);

document.addEventListener("mousemove", (e) => {
  if (document.pointerLockElement !== canvas || panel) return;
  const s = settings.sensitivity * GAME_CONFIG.controls.mouseSensitivityScale;
  yaw -= e.movementX * s;
  pitch = Math.max(
    -GAME_CONFIG.controls.pitchLimitThirdPerson,
    Math.min(GAME_CONFIG.controls.pitchLimitThirdPerson, pitch - e.movementY * s),
  );
});
canvas.addEventListener("contextmenu", (e) => {
  if (!panel && view.activeWeapon === "portal") e.preventDefault();
});
canvas.addEventListener("mousedown", (e) => {
  if (panel) return;
  if (view.activeWeapon === "portal" && (e.button === 0 || e.button === 2)) {
    e.preventDefault();
    usePortalGun(e.button === 0 ? "fire" : "undo");
    if (e.button === 0 && !mobile() && document.pointerLockElement !== canvas) lock();
    return;
  }
  if (e.button === 0) {
    if (view.activeWeapon === "none" && !view.thirdPerson) selectWeapon("rifle");
    if (view.activeWeapon === "camera") capturePhoto();
    else keys.add("Mouse0");
    if (!mobile() && document.pointerLockElement !== canvas) lock();
  }
});
addEventListener("mouseup", () => keys.delete("Mouse0"));
document.addEventListener(
  "click",
  (e) => {
    const target = (e.target as HTMLElement)?.closest("button, .wep-slot, [role='tab'], .icon");
    if (target) cosmicAudio.playUIClick();
  },
  { passive: true },
);

function holdKey(el: HTMLElement, key: string) {
  el.onpointerdown = (e) => {
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    keyDown(key);
  };
  el.onpointerup = el.onpointercancel = () => keys.delete(key);
}

document.querySelectorAll<HTMLElement>("[data-move]").forEach((b) =>
  holdKey(
    b,
    (
      {
        forward: "KeyW",
        back: "KeyS",
        left: "KeyA",
        right: "KeyD",
      } as Record<string, string>
    )[b.dataset.move!],
  ),
);
function holdVirtual(el: HTMLElement, onChange: (active: boolean) => void) {
  el.onpointerdown = (e) => {
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    onChange(true);
  };
  el.onpointerup = el.onpointercancel = () => onChange(false);
}

holdKey($("touchInteract"), "KeyE");
holdKey($("touchJet"), "Space");
holdVirtual($("touchDash"), (active) => {
  virtualGrappleHeld = active;
});
$("touchMark").onclick = () => command("mark");
holdVirtual($("touchFire"), (active) => {
  virtualFireHeld = active;
});
holdKey($("touchDown"), "KeyX");
holdKey($("touchBrake"), "ShiftLeft");
$("inventoryButton").onclick = inventory;
$("closeInventory").onclick = resumeGame;
$("closeLore").onclick = resumeGame;
$("heal").onclick = () => {
  if (!me) return;
  sim ? sim.action(me.id, "heal") : room?.send("action", "heal");
};

function switchSpacecraft() {
  notice(
    me && me.seat >= 0
      ? "请先降落离舱，再靠近另一艘飞船按 E 登船"
      : "靠近停机坪上的飞船，按 E 登船并切换舰种",
  );
}

$("snapshot").onclick = capturePhoto;
$("snapPhoto").onclick = capturePhoto;
$("savePhoto").onclick = () => {
  if (latestPhoto) {
    downloadAsset(latestPhoto, `last-light-snapshot-${Date.now()}.png`);
  }
};
$("toggleSkate") && ($("toggleSkate").onclick = toggleHoverboard);
$("btnSwitchShip") && ($("btnSwitchShip").onclick = switchSpacecraft);
$("wepPortal").onclick = togglePortalGun;
$("touchPortal").onclick = togglePortalGun;
$("touchPortalFire").onclick = () => usePortalGun("fire");
$("touchPortalUndo").onclick = () => usePortalGun("undo");
$("touchRecallFighter").onclick = () => command("recall-fighter");
$("wepRifle") &&
  ($("wepRifle").onclick = () => selectWeapon(view.activeWeapon === "rifle" ? "none" : "rifle"));
$("wepGrapple") &&
  ($("wepGrapple").onclick = () =>
    selectWeapon(view.activeWeapon === "grapple" ? "none" : "grapple"));
$("wepCamera") &&
  ($("wepCamera").onclick = () => selectWeapon(view.activeWeapon === "camera" ? "none" : "camera"));

$("downloadBoard") && ($("downloadBoard").onclick = exportHoverboardGlb);
$("downloadRifle") && ($("downloadRifle").onclick = exportTechRifleGlb);
$("downloadCamera") && ($("downloadCamera").onclick = exportSurveyCameraGlb);
$("downloadGrapple") && ($("downloadGrapple").onclick = exportGrappleLauncherGlb);

let touch: { id: number; x: number; y: number } | null = null;
canvas.onpointerdown = (e) => {
  if (e.pointerType !== "mouse" && !panel) {
    touch = { id: e.pointerId, x: e.clientX, y: e.clientY };
    canvas.setPointerCapture(e.pointerId);
  }
};
canvas.onpointermove = (e) => {
  if (touch?.id === e.pointerId) {
    yaw -= (e.clientX - touch.x) * GAME_CONFIG.controls.touchLookScale;
    pitch = Math.max(
      -GAME_CONFIG.controls.pitchLimitThirdPerson,
      Math.min(
        GAME_CONFIG.controls.pitchLimitThirdPerson,
        pitch - (e.clientY - touch.y) * GAME_CONFIG.controls.touchLookScale,
      ),
    );
    touch.x = e.clientX;
    touch.y = e.clientY;
  }
};
canvas.onpointerup = canvas.onpointercancel = () => (touch = null);

const atmospherePanel = setupAtmospherePanel({
  initialState: view.getAtmosphereState(),
  initialCollapsed: true,
  onChange: (next) => {
    view.setAtmosphereState(next);
  },
  onPlaceTree: () => {
    const sol = view.placeTreeAndRerouteRoad();
    notice(`道路已自动绕树重铺 · 桥梁 ${sol.bridgeSpans} 段 · 栈道 ${sol.boardwalkSpans} 段`);
  },
  onPlantColony: () => {
    const total = view.plantFloraColony(me?.x, me?.z);
    notice(`植物群落已自然蔓延 · 当前株数 ${total}`);
  },
  onRunErosion: () => {
    void view
      .runWasmTerrainBenchmark()
      .then((res) => {
        notice(`WASM 算力核 [${res.backend}] 侵蚀与 CDLOD 完成 · ${res.elapsedMs} ms`);
      })
      .catch(() => notice("WASM 算力核推演失败，请重试"));
  },
});

loadSettings();
$<HTMLInputElement>("callsign").value = settings.callsign;
$<HTMLInputElement>("sensitivity").value = String(settings.sensitivity);
$<HTMLInputElement>("volume").value = String(settings.volume);
$<HTMLInputElement>("effects").value = String(settings.effects);
view.effects = settings.effects;
muted = settings.muted;
if (muted) {
  const icon = document.createElement("i");
  icon.dataset.lucide = "volume-x";
  $("sound").replaceChildren(icon);
  $("sound").setAttribute("aria-label", "开启声音");
}

paintIcons();
show("landing");
requestAnimationFrame(frame);

void Promise.all([
  view.load(),
  loadSimulation().catch(() => {}),
  fetch("/connection.json")
    .then((r) => r.json())
    .catch(() => ({ url: "" })),
])
  .then(([, , config]: [unknown, unknown, any]) => {
    endpoint = resolveRoomEndpoint(config, import.meta.env.VITE_ROOM_URL);
    loading = false;
    $<HTMLButtonElement>("launch").disabled = false;
    const genesisBtn = $("launchGenesis") as HTMLButtonElement | null;
    if (genesisBtn) genesisBtn.disabled = false;
    canvas.dataset.ready = "true";
    const urlSeed = Number(new URLSearchParams(location.search).get("seed"));
    const seedInput = $("cosmosSeed") as HTMLInputElement | null;
    if (seedInput && Number.isFinite(urlSeed) && urlSeed > 0) {
      seedInput.value = String(normalizeCosmosSeed(urlSeed));
    }
    $<HTMLInputElement>("callsign").addEventListener("input", (e) => {
      settings.callsign = (e.target as HTMLInputElement).value.trim().slice(0, 16) || "探索员";
      persistSettings();
    });
    const code = new URLSearchParams(location.search).get("room");
    if (code) {
      $<HTMLInputElement>("roomCode").value = code.slice(0, 6).toUpperCase();
      chooseMode("coop");
    } else {
      chooseMode("practice");
    }
  })
  .catch((e) => {
    console.error(e);
    text("entryStatus", "星球加载失败，请刷新重试");
  });

Object.assign(window, {
  __lastLight: {
    command: (cmd: string) => chatConsole.runCommand(cmd),
    sim: () => sim,
    setViewRotation: (y: number, p: number) => {
      yaw = y;
      pitch = p;
    },
    snapshot: () => (state ? structuredClone(state) : null),
    player: () =>
      me
        ? {
            ...me,
            weapon: view.activeWeapon,
            ammo: playerAmmo,
            reloadTime: playerReloadTime,
            hook: me.grapple,
          }
        : null,
    position: () => (predicted ? { ...predicted } : me ? { ...me } : null),
    room: () => room?.roomId,
    endpoint: () => endpoint?.url ?? "",
    view: () => view,
    solarSystem: SOLAR_SYSTEM,
    seed: () => state?.seed ?? getActiveCosmosSeed(),
    setSeed: (nextSeed: number) => applySoloCosmosSeed(nextSeed),
    atmosphere: {
      panel: atmospherePanel,
      getState: () => view.getAtmosphereState(),
      setState: (partial: Partial<AtmosphereDirectorState>) => {
        atmospherePanel.setState(partial, false);
        return view.setAtmosphereState(partial);
      },
      applyPreset: (presetId: AtmosphereBookmarkId) => {
        const bookmark = ATMOSPHERE_PRESETS[presetId];
        if (!bookmark) return view.getAtmosphereState();
        atmospherePanel.setState(bookmark.state, false);
        return view.setAtmosphereState(bookmark.state);
      },
      evaluated: () => view.lastAtmosphere,
    },
    livingWorld: {
      stats: () => view.livingWorld.getStats(),
      placeTreeAndReroute: (x?: number, z?: number) => view.placeTreeAndRerouteRoad(x, z),
      plantColony: (x?: number, z?: number) => view.plantFloraColony(x, z),
    },
    wasmBenchmark: () => view.runWasmTerrainBenchmark(),
    cdlod: {
      stats: () => view.interplanetary.sphericalCdlod.getStats(),
    },
    events: {
      setTitleShot: (shot: TitleCameraShotId) => view.setTitleCameraShot(shot),
      getTitleShot: () => view.titleCameraShot,
      recent: (limit = 20) => ({
        view: view.events.recent(limit),
        sim: sim ? sim.events.recent(limit) : [],
      }),
    },
    rendering: () => ({
      frames: view.frames,
      fps: Math.round(fps),
      calls: view.renderer.info.render.calls,
      triangles: view.renderer.info.render.triangles,
      assets: view.ready,
      audio: view.listener?.context.state,
      camera: view.thirdPerson ? "third" : "first",
      cameraPosition: {
        x: view.camera.position.x,
        y: view.camera.position.y,
        z: view.camera.position.z,
      },
      cameraObstructed: view.cameraObstructed,
      cameraRange: view.cameraRange,
      ownAvatarVisible: me ? view.avatars.get(me.id)?.visible : false,
      worldSize: WORLD_SIZE,
      rigBones: (() => {
        const names: string[] = [];
        view.astronaut.traverse((object) => {
          if ((object as { isBone?: boolean }).isBone) names.push(object.name);
        });
        return names;
      })(),
      joints: (() => {
        const a = me ? view.avatars.get(me.id) : null;
        const leg = a?.getObjectByName("mixamorig:LeftUpLeg") || a?.getObjectByName("LeftUpLeg");
        const shin = a?.getObjectByName("mixamorig:LeftLeg") || a?.getObjectByName("LeftLeg");
        const getRotX = (bone: THREE.Object3D | null | undefined) => {
          if (!bone) return 0;
          const e = new THREE.Euler().setFromQuaternion(bone.quaternion);
          return Math.abs(e.x) > 0.0001 ? e.x : bone.rotation.x;
        };
        return {
          leg_L: getRotX(leg),
          shin_L: getRotX(shin),
        };
      })(),
      equipment: {
        firstPerson: !view.thirdPerson,
        cables: me?.grapple ? 1 : 0,
      },
      earthY: view.earth.position.y,
      moonY: view.moon.position.y,
      thermalCount: view.thermalGroups.filter((g) => g.visible).length,
      downloadedModels: view.interplanetary.downloadedAssets.size,
      assetErrors: [...view.interplanetary.assetErrors],
    }),
  },
});

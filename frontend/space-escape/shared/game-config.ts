/**
 * Data-driven gameplay configuration, canonical input action map, and
 * versioned user settings contract (DOM-free Shared Leaf).
 */

export type FsrMode = "off" | "quality" | "balanced" | "performance";

export const FSR_SCALES: Record<FsrMode, number> = {
  off: 1.0,
  quality: 0.67,
  balanced: 0.59,
  performance: 0.5,
};

export const ROOM_PROTOCOL_VERSION = "0.3.0";

export const GAME_CONFIG = {
  locomotion: {
    coyoteTimeSec: 0.1,
    jumpBufferSec: 0.12,
    variableJumpCutFactor: 0.88,
    hitStopLandingSec: 0.045,
    hitStopCollisionSec: 0.055,
    hitStopBeaconSec: 0.06,
    hitStopWarpSec: 0.05,
  },
  controls: {
    pitchLimitThirdPerson: 1.35,
    pitchLimitOnFootKey: 1.3,
    pitchLimitAboard: 1.18,
    keyTurnRate: 1.5,
    keyPitchRate: 1.4,
    keyPitchDownRate: 3.0,
    mouseSensitivityScale: 0.0022,
    touchLookScale: 0.005,
    jetHoldDelayMs: 220,
    doubleTapOllieMs: 350,
  },
  weapon: {
    rifleMagSize: 24,
    rifleFireIntervalSec: 0.28,
    rifleReloadSec: 2.0,
    cameraMinZoom: 1.0,
    cameraMaxZoom: 4.5,
    cameraZoomStep: 0.2,
  },
  stunts: {
    ollieMinSpeed: 14,
    ollieBoostDelta: 8.5,
    ollieCooldownSec: 0.9,
    ollieScore: 300,
    ollieAirDurationSec: 0.8,
  },
  camera: {
    defaultEffects: 0.55,
    shakeDecayOnFoot: 12,
    shakeDecayFlight: 10,
    traumaDecay: 1.55,
    lookAheadMaxDist: 7.5,
    shadowSpanOnFoot: 150,
    shadowSpanFlight: 320,
    titleDampRate: 3.2,
    maxFrameDeltaSec: 0.1,
  },
  multiplayer: {
    reconnectGraceMs: 25_000,
    reconnectGraceSec: 25,
    reconnectMaxAttempts: 5,
    reconnectBaseDelayMs: 800,
    reconnectMaxDelayMs: 8_000,
    maxPendingInputs: 120,
  },
} as const;

export type BindingMode = "onFoot" | "aboard" | "global";

export interface ActionBinding {
  id: string;
  mode: BindingMode;
  codes: readonly string[];
  label: string;
}

/**
 * Single Source of Truth for keyboard bindings.
 * Every key code may map to at most one action within the same mode, and
 * global bindings must never collide with mode-specific bindings.
 */
export const ACTION_BINDINGS: readonly ActionBinding[] = [
  // Shared movement
  { id: "move_forward", mode: "onFoot", codes: ["KeyW", "ArrowUp"], label: "移动 / 前进" },
  { id: "move_back", mode: "onFoot", codes: ["KeyS", "ArrowDown"], label: "移动 / 后退" },
  { id: "move_left", mode: "onFoot", codes: ["KeyA"], label: "向左平移" },
  { id: "move_right", mode: "onFoot", codes: ["KeyD"], label: "向右平移" },
  { id: "look_left", mode: "onFoot", codes: ["ArrowLeft", "KeyJ"], label: "视角向左" },
  { id: "look_right", mode: "onFoot", codes: ["ArrowRight", "KeyL"], label: "视角向右" },
  { id: "look_up", mode: "onFoot", codes: ["KeyI"], label: "视角抬头" },
  { id: "look_down", mode: "onFoot", codes: ["KeyK"], label: "视角低头" },
  { id: "sprint", mode: "onFoot", codes: ["ShiftLeft", "ShiftRight"], label: "奔跑" },
  { id: "jump_jet", mode: "onFoot", codes: ["Space"], label: "跳跃 / 长按喷射" },
  { id: "dash", mode: "onFoot", codes: ["KeyC"], label: "冲刺" },
  { id: "grapple_hold", mode: "onFoot", codes: ["KeyQ"], label: "发射 / 保持钩索" },
  { id: "reload", mode: "onFoot", codes: ["KeyR"], label: "步枪换弹" },
  { id: "hoverboard", mode: "onFoot", codes: ["KeyZ"], label: "装备 / 收起滑板" },

  // Ship piloting
  { id: "ship_forward", mode: "aboard", codes: ["KeyW"], label: "飞船前推" },
  { id: "ship_back", mode: "aboard", codes: ["KeyS"], label: "飞船倒推" },
  { id: "ship_left", mode: "aboard", codes: ["KeyA"], label: "飞船左移" },
  { id: "ship_right", mode: "aboard", codes: ["KeyD"], label: "飞船右移" },
  { id: "ship_yaw_left", mode: "aboard", codes: ["ArrowLeft", "KeyJ"], label: "飞船左偏航" },
  { id: "ship_yaw_right", mode: "aboard", codes: ["ArrowRight", "KeyL"], label: "飞船右偏航" },
  { id: "ship_pitch_up", mode: "aboard", codes: ["ArrowUp"], label: "飞船抬头" },
  { id: "ship_pitch_down", mode: "aboard", codes: ["ArrowDown"], label: "飞船压头" },
  { id: "ship_climb", mode: "aboard", codes: ["Space"], label: "飞船爬升" },
  { id: "ship_descend", mode: "aboard", codes: ["ControlLeft", "ControlRight", "KeyC"], label: "飞船纯下降" },
  { id: "ship_brake", mode: "aboard", codes: ["KeyX"], label: "飞船刹停下降" },
  { id: "ship_boost", mode: "aboard", codes: ["ShiftLeft", "ShiftRight"], label: "飞船后燃加力" },

  // Global actions across on-foot and flight
  { id: "interact", mode: "global", codes: ["KeyE"], label: "阅读 / 修复 / 登船 / 离舱" },
  { id: "mark", mode: "global", codes: ["KeyT"], label: "标记路线" },
  { id: "camera_toggle", mode: "global", codes: ["KeyV"], label: "切换视角" },
  { id: "photo", mode: "global", codes: ["KeyP"], label: "拍照快照" },
  { id: "inventory", mode: "global", codes: ["Tab"], label: "物品栏 / 记录" },
  { id: "heal", mode: "global", codes: ["KeyG"], label: "修复护盾" },
  { id: "recall_beacon", mode: "global", codes: ["KeyB"], label: "返回最近信标" },
  { id: "recall_fighter", mode: "global", codes: ["KeyY"], label: "召回游隼号" },
  { id: "hide_hud", mode: "global", codes: ["KeyH"], label: "隐藏界面" },
  { id: "weapon_holster", mode: "global", codes: ["Digit0", "Backquote"], label: "收起工具" },
  { id: "weapon_rifle", mode: "global", codes: ["Digit1"], label: "步枪" },
  { id: "weapon_grapple", mode: "global", codes: ["Digit2"], label: "钩索枪" },
  { id: "weapon_camera", mode: "global", codes: ["Digit3"], label: "相机" },
  { id: "weapon_portal", mode: "global", codes: ["KeyF"], label: "传送枪" },
  { id: "chat", mode: "global", codes: ["Enter"], label: "打开聊天" },
  { id: "pause", mode: "global", codes: ["Escape"], label: "暂停 / 返回" },
] as const;

export interface BindingConflict {
  mode: BindingMode;
  code: string;
  actions: [string, string];
}

/**
 * Headless audit checking that no physical key code is bound to two actions
 * in the same mode or collides between `global` and a specific mode.
 */
export function auditActionBindings(
  bindings: readonly ActionBinding[] = ACTION_BINDINGS,
): BindingConflict[] {
  const conflicts: BindingConflict[] = [];
  const checkScope = (scope: "onFoot" | "aboard") => {
    const seen = new Map<string, string>();
    for (const b of bindings) {
      if (b.mode !== scope && b.mode !== "global") continue;
      for (const code of b.codes) {
        const prev = seen.get(code);
        if (prev && prev !== b.id) {
          conflicts.push({ mode: scope, code, actions: [prev, b.id] });
        } else {
          seen.set(code, b.id);
        }
      }
    }
  };
  checkScope("onFoot");
  checkScope("aboard");
  return conflicts;
}

export function bindingCodesFor(actionId: string): readonly string[] {
  const found = ACTION_BINDINGS.find((b) => b.id === actionId);
  return found ? found.codes : [];
}

export function isActionActive(
  keys: ReadonlySet<string>,
  actionId: string,
  pulses?: ReadonlySet<string>,
): boolean {
  const codes = bindingCodesFor(actionId);
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i];
    if (keys.has(code) || pulses?.has(code)) return true;
  }
  return false;
}

export const USER_SETTINGS_VERSION = 1;
export const USER_SETTINGS_STORAGE_KEY = "last_light_settings_v1";

export interface UserSettings {
  version: typeof USER_SETTINGS_VERSION;
  callsign: string;
  sensitivity: number;
  volume: number;
  effects: number;
  muted: boolean;
  fsrMode: FsrMode;
}

export function defaultUserSettings(reducedMotion = false): UserSettings {
  return {
    version: USER_SETTINGS_VERSION,
    callsign: "探索员",
    sensitivity: 1,
    volume: 0.5,
    effects: reducedMotion ? 0 : GAME_CONFIG.camera.defaultEffects,
    muted: false,
    fsrMode: "off",
  };
}

function clampFinite(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

function parseFsrMode(value: unknown, fallback: FsrMode): FsrMode {
  if (value === "off" || value === "quality" || value === "balanced" || value === "performance") {
    return value;
  }
  return fallback;
}

export function parseUserSettings(
  raw: unknown,
  fallback: UserSettings = defaultUserSettings(),
): UserSettings {
  if (!raw || typeof raw !== "object") return { ...fallback };
  const v = raw as Record<string, unknown>;
  const callsignRaw = typeof v.callsign === "string" ? v.callsign.trim().slice(0, 16) : "";
  return {
    version: USER_SETTINGS_VERSION,
    callsign: callsignRaw || fallback.callsign,
    sensitivity: clampFinite(v.sensitivity, 0.5, 2, fallback.sensitivity),
    volume: clampFinite(v.volume, 0, 1, fallback.volume),
    effects: clampFinite(v.effects, 0, 1, fallback.effects),
    muted: typeof v.muted === "boolean" ? v.muted : fallback.muted,
    fsrMode: parseFsrMode(v.fsrMode, fallback.fsrMode),
  };
}

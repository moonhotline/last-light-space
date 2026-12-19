/**
 * Collapsible Top-Right Atmosphere & Weather Director Floating Panel.
 *
 * Built strictly via safe DOM APIs (`document.createElement` / `textContent`),
 * zero HTML string sinks, and zero emoji characters.
 */

import {
  ATMOSPHERE_PRESETS,
  DEFAULT_ATMOSPHERE_DIRECTOR_STATE,
  formatTimeOfDay,
  type AtmosphereBookmarkId,
  type AtmosphereDirectorState,
  type DirectorWeatherPreset,
} from "../shared/atmosphere-director";

export interface AtmospherePanelOptions {
  initialState?: Partial<AtmosphereDirectorState>;
  initialCollapsed?: boolean;
  mount?: HTMLElement;
  onChange: (state: AtmosphereDirectorState) => void;
  onPlaceTree?: () => void;
  onPlantColony?: () => void;
  onRunErosion?: () => void;
}

export interface AtmospherePanelHandle {
  element: HTMLElement;
  getState: () => AtmosphereDirectorState;
  setState: (partial: Partial<AtmosphereDirectorState>, emit?: boolean) => void;
  setCollapsed: (collapsed: boolean) => void;
  dispose: () => void;
}

const WEATHER_PILLS: readonly { id: DirectorWeatherPreset; label: string }[] = [
  { id: "auto", label: "自动" },
  { id: "clear", label: "晴朗" },
  { id: "rain", label: "骤雨" },
  { id: "snow", label: "暴雪" },
  { id: "fog", label: "迷雾" },
  { id: "storm", label: "风暴" },
  { id: "aurora", label: "极光" },
];

const SCENE_PRESET_ORDER: readonly AtmosphereBookmarkId[] = [
  "dawn",
  "sunny_valley",
  "winter_harbor",
  "midnight_campfire",
  "tempest_fog",
];

const STYLE_ELEMENT_ID = "atmosphere-director-styles";

const PANEL_CSS = `
.atmosphere-director-panel {
  position: fixed;
  top: 86px;
  right: 20px;
  z-index: 12;
  width: 262px;
  border-radius: 8px;
  border: 1px solid rgba(165, 190, 195, 0.24);
  background: rgba(11, 23, 33, 0.84);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  box-shadow: 0 12px 32px rgba(4, 10, 16, 0.48);
  color: #e8f0f2;
  font-size: 11px;
  line-height: 1.35;
  user-select: none;
  pointer-events: auto;
}
.atmosphere-director-panel.is-collapsed {
  width: auto;
}
.atmosphere-director-panel .adp-header {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 11px;
  background: transparent;
  color: inherit;
  border: 0;
  border-bottom: 1px solid rgba(165, 190, 195, 0.16);
  text-align: left;
  cursor: pointer;
}
.atmosphere-director-panel.is-collapsed .adp-header {
  border-bottom-color: transparent;
}
.atmosphere-director-panel .adp-title {
  font-size: 10px;
  letter-spacing: 0.1em;
  font-weight: 600;
  color: #c8dce4;
  white-space: nowrap;
}
.atmosphere-director-panel .adp-header-meta {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font: 11px ui-monospace, SFMono-Regular, Menlo, monospace;
  font-variant-numeric: tabular-nums;
  color: #e6c08a;
}
.atmosphere-director-panel .adp-caret {
  font-size: 10px;
  color: #8fa6b2;
}
.atmosphere-director-panel .adp-body {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 10px 11px 11px;
}
.atmosphere-director-panel.is-collapsed .adp-body {
  display: none;
}
.atmosphere-director-panel .adp-section {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.atmosphere-director-panel .adp-section-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10px;
  letter-spacing: 0.08em;
  color: #9cb2be;
  text-transform: uppercase;
}
.atmosphere-director-panel .adp-value {
  font: 10px ui-monospace, SFMono-Regular, Menlo, monospace;
  font-variant-numeric: tabular-nums;
  color: #d6e7ee;
}
.atmosphere-director-panel .adp-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.atmosphere-director-panel .adp-pill {
  padding: 3px 7px;
  border-radius: 4px;
  border: 1px solid rgba(165, 190, 195, 0.2);
  background: rgba(25, 45, 58, 0.56);
  color: #cbd9e0;
  font-size: 11px;
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease, color 120ms ease;
}
.atmosphere-director-panel .adp-pill:hover {
  border-color: rgba(176, 226, 236, 0.48);
  color: #ffffff;
}
.atmosphere-director-panel .adp-pill.is-active {
  border-color: rgba(230, 192, 138, 0.78);
  background: rgba(230, 192, 138, 0.18);
  color: #f6dfb8;
}
.atmosphere-director-panel .adp-range {
  width: 100%;
  margin: 0;
  accent-color: #e6c08a;
  cursor: pointer;
}
.atmosphere-director-panel .adp-check-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.atmosphere-director-panel .adp-check-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: #c2d4dc;
  cursor: pointer;
}
.atmosphere-director-panel .adp-actions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 5px;
  padding-top: 4px;
  border-top: 1px solid rgba(165, 190, 195, 0.14);
}
.atmosphere-director-panel .adp-action-btn {
  padding: 5px 6px;
  border-radius: 4px;
  border: 1px solid rgba(176, 226, 236, 0.28);
  background: rgba(26, 56, 72, 0.64);
  color: #d6eef5;
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
}
.atmosphere-director-panel .adp-action-btn:hover {
  border-color: rgba(176, 226, 236, 0.68);
  background: rgba(34, 72, 92, 0.8);
}
.atmosphere-director-panel .adp-action-btn.is-wide {
  grid-column: 1 / -1;
}
`;

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

function normalizeState(
  base: AtmosphereDirectorState,
  partial?: Partial<AtmosphereDirectorState>,
): AtmosphereDirectorState {
  const merged: AtmosphereDirectorState = {
    ...base,
    ...(partial ?? {}),
  };
  return {
    timeOfDay: clamp(merged.timeOfDay, 0, 24),
    autoCycle: Boolean(merged.autoCycle),
    preset: merged.preset,
    windStrength: clamp(merged.windStrength, 0, 1),
    fogDensity: clamp(merged.fogDensity, 0, 1),
    snowCoverOverride:
      merged.snowCoverOverride === null || merged.snowCoverOverride === undefined
        ? null
        : clamp(merged.snowCoverOverride, 0, 1),
    wetnessOverride:
      merged.wetnessOverride === null || merged.wetnessOverride === undefined
        ? null
        : clamp(merged.wetnessOverride, 0, 1),
  };
}

function ensureStylesInjected(): void {
  if (typeof document === "undefined") return;
  if (document.getElementById(STYLE_ELEMENT_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ELEMENT_ID;
  style.textContent = PANEL_CSS;
  document.head.appendChild(style);
}

/**
 * Mounts the sleek collapsible Atmosphere & Weather Director panel into the DOM.
 */
export function setupAtmospherePanel(options: AtmospherePanelOptions): AtmospherePanelHandle {
  ensureStylesInjected();

  let state = normalizeState(DEFAULT_ATMOSPHERE_DIRECTOR_STATE, options.initialState);
  let activeBookmark: AtmosphereBookmarkId | null = null;
  let collapsed = Boolean(options.initialCollapsed);

  const root = document.createElement("aside");
  root.className = "atmosphere-director-panel";
  root.setAttribute("aria-label", "Atmosphere and Weather Director");

  // Keep pointer/key interactions inside the panel from leaking to game controls
  const stopLeak = (ev: Event) => {
    ev.stopPropagation();
  };
  root.addEventListener("pointerdown", stopLeak);
  root.addEventListener("keydown", stopLeak);

  // Header toggle
  const headerBtn = document.createElement("button");
  headerBtn.type = "button";
  headerBtn.className = "adp-header";
  headerBtn.setAttribute("aria-expanded", String(!collapsed));

  const titleEl = document.createElement("span");
  titleEl.className = "adp-title";
  titleEl.textContent = "ATMOSPHERE / 天气与时间";

  const metaWrap = document.createElement("span");
  metaWrap.className = "adp-header-meta";

  const clockEl = document.createElement("span");
  clockEl.className = "adp-clock";
  clockEl.textContent = formatTimeOfDay(state.timeOfDay);

  const caretEl = document.createElement("span");
  caretEl.className = "adp-caret";
  caretEl.textContent = collapsed ? "+" : "-";

  metaWrap.append(clockEl, caretEl);
  headerBtn.append(titleEl, metaWrap);

  const body = document.createElement("div");
  body.className = "adp-body";

  const presetButtons = new Map<AtmosphereBookmarkId, HTMLButtonElement>();
  const weatherButtons = new Map<DirectorWeatherPreset, HTMLButtonElement>();

  // 1. Scene presets section
  const sceneSection = document.createElement("div");
  sceneSection.className = "adp-section";
  const sceneLabel = document.createElement("div");
  sceneLabel.className = "adp-section-label";
  sceneLabel.textContent = "场景预设";
  const scenePills = document.createElement("div");
  scenePills.className = "adp-pills";

  for (const id of SCENE_PRESET_ORDER) {
    const preset = ATMOSPHERE_PRESETS[id];
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "adp-pill";
    btn.dataset.preset = id;
    btn.textContent = preset.labelZh;
    btn.addEventListener("click", () => {
      activeBookmark = id;
      state = normalizeState(preset.state);
      syncUI();
      options.onChange({ ...state });
    });
    presetButtons.set(id, btn);
    scenePills.appendChild(btn);
  }
  sceneSection.append(sceneLabel, scenePills);

  // 2. Time-of-Day slider & Auto-Cycle checkbox
  const timeSection = document.createElement("div");
  timeSection.className = "adp-section";
  const timeHead = document.createElement("div");
  timeHead.className = "adp-section-label";
  const timeTitle = document.createElement("span");
  timeTitle.textContent = "时间";
  const timeValEl = document.createElement("span");
  timeValEl.className = "adp-value";
  timeHead.append(timeTitle, timeValEl);

  const timeSlider = document.createElement("input");
  timeSlider.type = "range";
  timeSlider.className = "adp-range";
  timeSlider.min = "0";
  timeSlider.max = "24";
  timeSlider.step = "0.1";
  timeSlider.setAttribute("aria-label", "Time of day");
  timeSlider.addEventListener("input", () => {
    activeBookmark = null;
    state.timeOfDay = clamp(Number(timeSlider.value), 0, 24);
    syncUI();
    options.onChange({ ...state });
  });

  const cycleRow = document.createElement("div");
  cycleRow.className = "adp-check-row";
  const cycleLabel = document.createElement("label");
  cycleLabel.className = "adp-check-label";
  const cycleCheck = document.createElement("input");
  cycleCheck.type = "checkbox";
  cycleCheck.addEventListener("change", () => {
    state.autoCycle = cycleCheck.checked;
    syncUI();
    options.onChange({ ...state });
  });
  const cycleText = document.createElement("span");
  cycleText.textContent = "自动昼夜循环";
  cycleLabel.append(cycleCheck, cycleText);
  cycleRow.appendChild(cycleLabel);
  timeSection.append(timeHead, timeSlider, cycleRow);

  // 3. Weather pills
  const weatherSection = document.createElement("div");
  weatherSection.className = "adp-section";
  const weatherLabel = document.createElement("div");
  weatherLabel.className = "adp-section-label";
  weatherLabel.textContent = "天气模式";
  const weatherPills = document.createElement("div");
  weatherPills.className = "adp-pills";

  for (const item of WEATHER_PILLS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "adp-pill";
    btn.dataset.weather = item.id;
    btn.textContent = item.label;
    btn.addEventListener("click", () => {
      activeBookmark = null;
      state.preset = item.id;
      state.snowCoverOverride = null;
      state.wetnessOverride = null;
      syncUI();
      options.onChange({ ...state });
    });
    weatherButtons.set(item.id, btn);
    weatherPills.appendChild(btn);
  }
  weatherSection.append(weatherLabel, weatherPills);

  // 4. Wind Strength slider
  const windSection = document.createElement("div");
  windSection.className = "adp-section";
  const windHead = document.createElement("div");
  windHead.className = "adp-section-label";
  const windTitle = document.createElement("span");
  windTitle.textContent = "风力";
  const windValEl = document.createElement("span");
  windValEl.className = "adp-value";
  windHead.append(windTitle, windValEl);

  const windSlider = document.createElement("input");
  windSlider.type = "range";
  windSlider.className = "adp-range";
  windSlider.min = "0";
  windSlider.max = "1";
  windSlider.step = "0.02";
  windSlider.setAttribute("aria-label", "Wind strength");
  windSlider.addEventListener("input", () => {
    activeBookmark = null;
    state.windStrength = clamp(Number(windSlider.value), 0, 1);
    syncUI();
    options.onChange({ ...state });
  });
  windSection.append(windHead, windSlider);

  // 5. Fog Density slider
  const fogSection = document.createElement("div");
  fogSection.className = "adp-section";
  const fogHead = document.createElement("div");
  fogHead.className = "adp-section-label";
  const fogTitle = document.createElement("span");
  fogTitle.textContent = "雾气浓度";
  const fogValEl = document.createElement("span");
  fogValEl.className = "adp-value";
  fogHead.append(fogTitle, fogValEl);

  const fogSlider = document.createElement("input");
  fogSlider.type = "range";
  fogSlider.className = "adp-range";
  fogSlider.min = "0";
  fogSlider.max = "1";
  fogSlider.step = "0.02";
  fogSlider.setAttribute("aria-label", "Fog density");
  fogSlider.addEventListener("input", () => {
    activeBookmark = null;
    state.fogDensity = clamp(Number(fogSlider.value), 0, 1);
    syncUI();
    options.onChange({ ...state });
  });
  fogSection.append(fogHead, fogSlider);

  // 6. Compact Houdini interactive terrain/ecology action buttons
  const actionsWrap = document.createElement("div");
  actionsWrap.className = "adp-actions";

  const placeTreeBtn = document.createElement("button");
  placeTreeBtn.type = "button";
  placeTreeBtn.className = "adp-action-btn";
  placeTreeBtn.textContent = "放树重铺道路";
  placeTreeBtn.addEventListener("click", () => {
    options.onPlaceTree?.();
  });

  const plantColonyBtn = document.createElement("button");
  plantColonyBtn.type = "button";
  plantColonyBtn.className = "adp-action-btn";
  plantColonyBtn.textContent = "种植群落";
  plantColonyBtn.addEventListener("click", () => {
    options.onPlantColony?.();
  });

  actionsWrap.append(placeTreeBtn, plantColonyBtn);

  if (options.onRunErosion) {
    const erosionBtn = document.createElement("button");
    erosionBtn.type = "button";
    erosionBtn.className = "adp-action-btn is-wide";
    erosionBtn.textContent = "水力侵蚀推演";
    erosionBtn.addEventListener("click", () => {
      options.onRunErosion?.();
    });
    actionsWrap.appendChild(erosionBtn);
  }

  body.append(sceneSection, timeSection, weatherSection, windSection, fogSection, actionsWrap);
  root.append(headerBtn, body);

  const setCollapsed = (next: boolean) => {
    collapsed = Boolean(next);
    root.classList.toggle("is-collapsed", collapsed);
    headerBtn.setAttribute("aria-expanded", String(!collapsed));
    caretEl.textContent = collapsed ? "+" : "-";
  };

  headerBtn.addEventListener("click", () => {
    setCollapsed(!collapsed);
  });

  const syncUI = () => {
    const clockText = formatTimeOfDay(state.timeOfDay);
    clockEl.textContent = clockText;
    timeValEl.textContent = clockText;
    timeSlider.value = state.timeOfDay.toFixed(1);
    cycleCheck.checked = state.autoCycle;

    windSlider.value = state.windStrength.toFixed(2);
    windValEl.textContent = `${Math.round(state.windStrength * 100)}%`;

    fogSlider.value = state.fogDensity.toFixed(2);
    fogValEl.textContent = `${Math.round(state.fogDensity * 100)}%`;

    for (const [id, btn] of presetButtons) {
      btn.classList.toggle("is-active", activeBookmark === id);
    }
    for (const [id, btn] of weatherButtons) {
      btn.classList.toggle("is-active", state.preset === id);
    }
  };

  setCollapsed(collapsed);
  syncUI();

  const mountTarget = options.mount ?? document.body;
  mountTarget.appendChild(root);

  return {
    element: root,
    getState: () => ({ ...state }),
    setState: (partial, emit = false) => {
      activeBookmark = null;
      state = normalizeState(state, partial);
      syncUI();
      if (emit) {
        options.onChange({ ...state });
      }
    },
    setCollapsed,
    dispose: () => {
      root.removeEventListener("pointerdown", stopLeak);
      root.removeEventListener("keydown", stopLeak);
      root.remove();
    },
  };
}

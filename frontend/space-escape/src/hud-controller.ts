import * as THREE from "three";
import { ITEMS, LORE, REPAIR, RESOURCE_SITES, type ItemId } from "../shared/adventure-data";
import { shipBoardingTarget } from "../shared/adventure";
import {
  NPC_BIO_SCAN_RADIUS,
  dispositionLabelZh,
  findNearestScannableNpc,
  npcCenterPoint,
} from "../shared/npc-ecosystem";
import { nicheLabelZh, resolveNpcGenome } from "../shared/npc-genome";
import { sampleAstrophysicsTelemetry } from "../shared/astrophysics";
import { celestialCapture } from "../shared/celestial";
import { celestialFlightFrame } from "../shared/celestial-flight";
import { distance, distance3, sector } from "../shared/map";
import { missionObjective } from "../shared/objectives";
import {
  POI_SCAN_RADIUS,
  findNearestPlanetPoi,
  getPlanetPois,
  planetDiscoveryStats,
} from "../shared/planet-topology";
import type { MovementWorld } from "../shared/physics";
import { nextPortalColor } from "../shared/portals";
import { MAX_PLAYERS, PLAYER_COLORS, type Player, type Snapshot } from "../shared/types";
import type { GameView } from "./scene";
import type { StuntTracker } from "./stunt-tracker";

const $ = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;

const setText = (id: string, value: string) => {
  const el = $(id);
  if (el && el.textContent !== value) el.textContent = value;
};

export const formatClock = (seconds: number) =>
  `${Math.floor(seconds / 60)
    .toString()
    .padStart(2, "0")}:${Math.floor(seconds % 60)
    .toString()
    .padStart(2, "0")}`;

export interface HudRenderContext {
  state: Snapshot;
  me: Player;
  predicted: Player | null;
  mode: "practice" | "coop";
  panel: string | null;
  roomSessionId?: string;
  keys: ReadonlySet<string>;
  yaw: number;
  playerAmmo: number;
  playerReloadTime: number;
  physics: MovementWorld | null;
  view: GameView;
  stunts: StuntTracker;
  openLore: (id: number) => void;
}

export function computeInteractionPrompt(state: Snapshot, me: Player): { label: string; progress: number } {
  const a = state.adventure;
  const ship = a.ship;
  if (me.seat >= 0) {
    return { label: ship.grounded ? "E · 已着陆，可以离舱" : "", progress: 0 };
  }
  const boarding = shipBoardingTarget(me, ship);
  if (boarding) {
    return { label: `E · 登上${boarding.name}`, progress: ship.progress };
  }
  const clue = LORE.find((l) => distance3(me, l) < 8);
  if (clue) return { label: `E · 阅读 ${clue.site}`, progress: 0 };
  const discoveries = state.discoveries ?? [];
  const poiHit = findNearestPlanetPoi(me, me.planet, state.seed, POI_SCAN_RADIUS);
  const poiDiscovered = Boolean(poiHit && discoveries.includes(poiHit.poi.id));
  if (poiHit && !poiDiscovered) {
    return { label: `E · 扫描 ${poiHit.poi.name}`, progress: 0 };
  }
  const bioHit = findNearestScannableNpc(me, state.npcs, NPC_BIO_SCAN_RADIUS);
  const bioGenome = bioHit ? resolveNpcGenome(bioHit.npc, state.seed) : null;
  const bioScanned = Boolean(bioGenome && discoveries.includes(`bio:${bioGenome.taxonId}`));
  if (bioGenome && !bioScanned) {
    return { label: `E · 扫描生物 ${bioGenome.speciesName}`, progress: 0 };
  }
  const node = a.nodes.find((n) => n.readyAt <= state.time && distance3(me, n) < 11);
  if (node) {
    return {
      label: `瞄准并长按左键 / T · ${RESOURCE_SITES[node.id].name}`,
      progress: 1 - node.hp / RESOURCE_SITES[node.id].hp,
    };
  }
  const beacon = state.beacons.find(
    (b) => !b.active && distance(me, b) < 10 && Math.abs(me.y - b.y) < 10,
  );
  if (beacon) {
    return {
      label:
        beacon.id > 0 && !state.beacons[beacon.id - 1].active
          ? "先点亮上一座信标"
          : "长按 E · 与信标共鸣（支线升级）",
      progress: beacon.progress,
    };
  }
  if (poiHit) {
    return { label: `已收录 · ${poiHit.poi.name}`, progress: 1 };
  }
  if (bioGenome) {
    return { label: `已收录物种 · ${bioGenome.speciesName}`, progress: 1 };
  }
  return { label: "", progress: 0 };
}

export class HudController {
  private inventorySignature = "";

  reset(): void {
    this.inventorySignature = "";
  }

  renderCrewList(id: string, players: Player[], hostId: string, me: Player): void {
    $(id).replaceChildren(
      ...players.map((p) => {
        const row = document.createElement(id === "crew" ? "li" : "div");
        const name = document.createElement("b");
        const detail = document.createElement("span");
        name.textContent = p.name;
        name.style.color = PLAYER_COLORS[p.color]?.css || PLAYER_COLORS[0].css;
        detail.textContent =
          id === "crew"
            ? p.id === hostId
              ? "队长"
              : "已就绪"
            : `${Math.round(distance(me, p))} m · 背包 ${p.level + 1}`;
        row.append(name, detail);
        return row;
      }),
    );
  }

  paintInventory(
    state: Snapshot,
    me: Player,
    mode: "practice" | "coop",
    onOpenLore: (id: number) => void,
  ): void {
    const signature = JSON.stringify([
      me.inventory,
      me.health,
      state.adventure.ship.cargo,
      state.adventure.ship.repaired,
      state.adventure.lore,
    ]);
    if (signature === this.inventorySignature) return;
    this.inventorySignature = signature;

    const a = state.adventure;
    const entries = (Object.keys(ITEMS) as ItemId[]).filter((k) => me.inventory[k] > 0);
    $("inventoryGrid").replaceChildren(
      ...Array.from({ length: 12 }, (_, index) => {
        const div = document.createElement("div");
        div.className = "inventory-slot";
        const key = entries[index];
        if (key) {
          const item = ITEMS[key];
          div.style.setProperty("--item-color", item.color);
          div.title = item.description;
          const icon = document.createElement("b");
          const label = document.createElement("span");
          const qty = document.createElement("small");
          icon.textContent = item.label;
          label.textContent = item.name;
          qty.textContent = String(me.inventory[key]);
          div.append(icon, label, qty);
        } else {
          div.classList.add("empty");
          div.textContent = String(index + 1).padStart(2, "0");
        }
        return div;
      }),
    );

    const crew =
      mode === "coop" && state.players.length > 0
        ? ` · 远征队 (${state.players.length}/${MAX_PLAYERS} 人: ` +
          state.players
            .map((p) => (p.id === state.host ? `[队长] ${p.name}` : p.name))
            .join("，") +
          ")"
        : "";
    setText("inventorySubtitle", `${entries.length} / 12 格 · 随身物资${crew}`);

    $("repairRecipe").replaceChildren(
      ...(Object.keys(REPAIR) as ItemId[]).map((k) => {
        const row = document.createElement("div");
        const total = a.ship.cargo[k];
        const needed = REPAIR[k]!;
        row.textContent = `${ITEMS[k].name}   ${Math.min(total, needed)} / ${needed} 已存入 · 携带 ${me.inventory[k]}`;
        row.className = total >= needed ? "supplied" : "";
        return row;
      }),
    );
    setText("repairTitle", a.ship.repaired ? "游隼号 · 已修复" : "游隼号 · 修复清单");

    $("loreList").replaceChildren(
      ...LORE.map((l) => {
        const button = document.createElement("button");
        button.className = "secondary";
        button.disabled = !a.lore.includes(l.id);
        button.textContent = a.lore.includes(l.id) ? l.title : "未发现的记录";
        button.onclick = () => onOpenLore(l.id);
        return button;
      }),
    );

    setText("inventoryHealth", `护盾 ${Math.ceil(me.health)} / 100 · 凝胶 ${me.inventory.medgel}`);
    $<HTMLButtonElement>("heal").disabled = me.health >= 100 || me.inventory.medgel <= 0;
  }

  renderResult(
    state: Snapshot,
    me: Player | null,
    mode: "practice" | "coop",
    roomSessionId: string | undefined,
    localTrickScore: number,
  ): void {
    setText(
      "resultReason",
      "游隼号驶入回声林地。月球缓缓升起，而这片不该存在的森林，仍在呼吸。第一章完成，世界继续开放。",
    );
    const serverTricks = state.players.reduce((n, p) => n + (p.trickScore || 0), 0);
    const myServerTricks = me?.trickScore || 0;
    const totalTricks = serverTricks - myServerTricks + Math.max(myServerTricks, localTrickScore);
    const statRow = (label: string, value: string) => {
      const box = document.createElement("div");
      const strong = document.createElement("b");
      strong.textContent = value;
      box.append(document.createTextNode(label), strong);
      return box;
    };
    $("resultStats").replaceChildren(
      statRow("探索用时", formatClock(state.time)),
      statRow("能源晶体", String(state.players.reduce((n, p) => n + p.crystals, 0))),
      statRow("特技动作分", String(totalTricks)),
    );
    $<HTMLButtonElement>("again").disabled = mode === "coop" && state.host !== roomSessionId;
  }

  render(ctx: HudRenderContext): void {
    const { state, me, predicted, mode, panel, roomSessionId, keys, yaw, playerAmmo, playerReloadTime, physics, view, stunts } = ctx;
    if (panel === "lobby") {
      this.renderCrewList("crew", state.players, state.host, me);
      $<HTMLButtonElement>("begin").disabled = state.host !== roomSessionId;
    }
    const p = predicted || me;
    const ship = state.adventure.ship;
    const target = missionObjective(state, me);

    setText("clock", formatClock(state.time));
    setText("sector", sector(p.z, p.x));
    document.body.classList.toggle("aboard", me.seat >= 0);

    if (panel === "inventory") {
      this.paintInventory(state, me, mode, ctx.openLore);
    }

    const activePos = me.seat >= 0 ? ship : p;
    const activeVel =
      me.seat >= 0
        ? { x: ship.vx, y: ship.vy, z: ship.vz }
        : { x: p.vx, y: p.vy, z: p.vz };
    const tel = sampleAstrophysicsTelemetry(activePos, activeVel);

    setText("speed", Math.round(tel.speed).toString().padStart(2, "0"));
    setText(
      "coords",
      `X ${Math.round(activePos.x)} · Y ${Math.round(activePos.y)} · Z ${Math.round(activePos.z)}`,
    );
    const physEl = document.getElementById("physicsTelemetry");
    if (physEl) {
      const heatSuffix =
        tel.reentryHeat > 0.12 ? ` · 热流 ${Math.round(tel.reentryHeat * 100)}%` : "";
      const activePlanetId = me.planet ?? (tel.bodyId !== "home" && tel.bodyId !== "space" ? tel.bodyId : null);
      const discStats = planetDiscoveryStats(activePlanetId, state.seed, state.discoveries);
      const discSuffix = discStats.total > 0 ? ` · 生态 ${discStats.found}/${discStats.total}` : "";
      const text = `${tel.bodyLabel} · g ${tel.gravity.toFixed(2)} m/s² · h ${Math.round(tel.altitude)} m · v/vₑ ${tel.escapeRatio.toFixed(2)} · ${tel.temperatureK} K${heatSuffix}${discSuffix}`;
      if (physEl.textContent !== text) physEl.textContent = text;
      physEl.classList.toggle("reentry-hot", tel.reentryHeat > 0.25);
    }

    const banner = stunts.activeBanner(performance.now());
    if (banner) {
      setText("combo", banner);
      $("combo").classList.add("visible", "stunt");
    } else {
      $("combo").classList.remove("stunt");
      setText("combo", me.combo >= 2 ? `×${me.combo} 连续收集` : "");
      $("combo").classList.toggle("visible", me.combo >= 2);
    }

    const canEquipPortal = p.seat < 0 && !!state.portals;
    const portalHeld = canEquipPortal && view.activeWeapon === "portal";
    const setHidden = (id: string, hidden: boolean) => {
      const el = document.getElementById(id);
      if (el) el.hidden = hidden;
    };
    setHidden("wepPortal", !canEquipPortal);
    setHidden("touchPortal", !canEquipPortal);
    setHidden("touchPortalFire", !portalHeld);
    setHidden("touchPortalUndo", !portalHeld);
    setHidden("touchFire", portalHeld);
    setHidden("touchRecallFighter", p.seat >= 0);
    if (portalHeld) {
      const color = nextPortalColor(state.portals!, state.lastPortalColor);
      view.setPortalColor(color);
    }

    setText("weaponAmmo", playerReloadTime > 0 ? "换弹中... (R)" : `${playerAmmo} / 24`);
    const anchor = p.seat < 0 ? physics?.aim(p, 85) : null;
    const reticleEl = document.querySelector(".reticle");
    reticleEl?.classList.toggle("grapple-ready", !!anchor);

    const nearbyBody = celestialCapture(me);
    const isOnPlanet = !!nearbyBody && nearbyBody.altitude < 60;
    const boarding = shipBoardingTarget(me, ship);
    let isAimingAtShip = false;
    const boardingPos = boarding?.position ?? ship;
    const targetPos = new THREE.Vector3(boardingPos.x, boardingPos.y, boardingPos.z)
      .addScaledVector(celestialFlightFrame(boardingPos, ship.yaw).up, 1.2);
    const toShip = targetPos.clone().sub(view.camera.position);
    if (toShip.length() > 0.1) {
      toShip.normalize();
      const camDir = new THREE.Vector3();
      view.camera.getWorldDirection(camDir);
      isAimingAtShip = camDir.dot(toShip) > 0.52;
    }
    const boardReady =
      me.seat < 0 && !!boarding && (!boarding.active || ship.grounded || isOnPlanet) && isAimingAtShip;
    reticleEl?.classList.toggle("board-ready", boardReady);

    this.renderCrewList("team", state.players.filter((v) => v.id !== me.id), state.host, me);

    if (target) {
      const isShipTarget =
        target.title.includes("游隼号") ||
        target.title.includes("飞船") ||
        target.title.includes("战舰") ||
        target.title.includes("巡航") ||
        target.title.toLowerCase().includes("cruiser") ||
        target.title.toLowerCase().includes("fighter") ||
        target.title.includes("登舰");
      const point = !isShipTarget ? view.project(target.p) : null;
      setHidden("targetMarker", !point);
      if (point) {
        $("targetMarker").style.left = `${point.x}px`;
        $("targetMarker").style.top = `${point.y}px`;
        setText("targetDistance", `${Math.round(distance(p, target.p))} m`);
      }
    }

    const discoveredSet = new Set(state.discoveries ?? []);
    const poiLabels =
      me.planet && me.seat < 0
        ? getPlanetPois(me.planet, state.seed).flatMap((poi) => {
            const dist = distance3(p, poi);
            if (dist > 260) return [];
            const point = view.projectPoint({
              x: poi.x + poi.nx * 5.5,
              y: poi.y + poi.ny * 5.5,
              z: poi.z + poi.nz * 5.5,
            });
            if (!point) return [];
            const done = discoveredSet.has(poi.id);
            const label = document.createElement("div");
            label.className = `enemy-label ${done ? "poi-tag-done" : "poi-tag-open"}`;
            label.style.left = point.x + "px";
            label.style.top = point.y + "px";
            label.textContent = `${poi.name} · ${Math.round(dist)} m${done ? " · 已收录" : ""}`;
            return [label];
          })
        : [];

    $("enemyLabels").replaceChildren(
      ...poiLabels,
      ...(state.npcs ?? [])
        .filter(
          (npc) =>
            (npc.hp ?? 1) > 0 &&
            npc.state !== "dead" &&
            (npc.planet ?? null) === (me.planet ?? null) &&
            distance3(p, npc) < 75,
        )
        .flatMap((npc) => {
          const point = view.projectPoint(npcCenterPoint(npc, 2.5));
          if (!point) return [];
          const disposition = npc.disposition ?? "indifferent";
          const label = document.createElement("div");
          label.className = `enemy-label npc-tag-${disposition}`;
          label.style.left = point.x + "px";
          label.style.top = point.y + "px";
          const genome = resolveNpcGenome(npc, state.seed);
          const role = nicheLabelZh(genome.niche);
          const hp = npc.hp ?? npc.maxHp ?? 100;
          const maxHp = npc.maxHp ?? 100;
          const hpSuffix = disposition === "hostile" || hp < maxHp ? ` · ${hp}/${maxHp}` : "";
          const alertSuffix = npc.state === "charge" ? " · 锁定，移动闪避" : "";
          const scanSuffix = discoveredSet.has(`bio:${genome.taxonId}`) ? " · 已收录" : "";
          label.textContent = `${genome.speciesName} · ${role}${hpSuffix}${alertSuffix}${scanSuffix}`;
          return [label];
        }),
    );

    const near = computeInteractionPrompt(state, me);
    setHidden("interaction", !near.label);
    setText("interactionText", near.label);
    const prog = document.getElementById("interactionProgress") as HTMLProgressElement | null;
    if (prog) prog.value = near.progress;

    view.minimap($<HTMLCanvasElement>("map"), state, { ...me, ...p });
    document.body.dataset.camera = view.thirdPerson ? "third" : "first";

    if (view.activeWeapon === "camera") {
      const vfZoom = document.getElementById("vfZoomLabel");
      if (vfZoom) {
        const focalMm = Math.round(50 * view.cameraZoom);
        vfZoom.textContent = `${focalMm}mm · ${view.cameraZoom.toFixed(1)}x OPTICAL`;
      }
      const vfHeading = document.getElementById("vfHeading");
      if (vfHeading) {
        let deg = Math.round(((-yaw * 180) / Math.PI) % 360);
        if (deg < 0) deg += 360;
        vfHeading.textContent = `HDG ${deg.toString().padStart(3, "0")}°`;
      }
    }
  }
}

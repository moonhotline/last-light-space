import test from "node:test";
import assert from "node:assert/strict";
import type * as Party from "partykit/server";
import GameRoom from "../../frontend/space-escape/party/index";
import {
  GAME_CONFIG,
  auditActionBindings,
  defaultUserSettings,
  parseUserSettings,
} from "../../frontend/space-escape/shared/game-config";
import { initPhysics } from "../../frontend/space-escape/shared/physics";
import { Simulation } from "../../frontend/space-escape/shared/simulation";
import { RoomSession, ROOM_PROTOCOL_VERSION } from "../../frontend/space-escape/shared/room-session";
import { idleInput } from "../../frontend/space-escape/shared/types";
import { PlanetarySoundscapeEngine } from "../../frontend/space-escape/src/soundscape-engine";
import { GameView } from "../../frontend/space-escape/src/scene";

await initPhysics();

test("regression: action binding map has zero key conflicts within onFoot, aboard, or global scopes", () => {
  const conflicts = auditActionBindings();
  assert.deepEqual(conflicts, [], `unexpected key binding conflicts: ${JSON.stringify(conflicts)}`);
});

test("regression: server rejects client-supplied trick scores and gates ollie by skate, grounded state, and cooldown", (t) => {
  const sim = new Simulation(2026);
  t.after(() => sim.dispose());
  const p = sim.add("explorer");
  sim.start(p.id);

  // Settle on ground without hoverboard.
  for (let i = 0; i < 10; i++) {
    sim.input(p.id, idleInput(i + 1));
    sim.tick();
  }
  assert.equal(p.grounded, true);

  // Spoofed trick scores must be ignored.
  sim.action(p.id, "trick:1000");
  sim.action(p.id, "trick:500");
  assert.equal(p.trickScore ?? 0, 0);

  // Unboarded ollie must be rejected.
  sim.action(p.id, "ollie");
  assert.equal(p.trickScore ?? 0, 0);
  assert.equal(p.grounded, true);

  // Equip hoverboard via authoritative input and execute grounded ollie.
  sim.input(p.id, { ...idleInput(11), skate: true });
  sim.tick();
  assert.equal(p.skate, true);
  sim.action(p.id, "ollie");
  assert.equal(p.trickScore, GAME_CONFIG.stunts.ollieScore);
  assert.equal(p.grounded, false);
  const vyAfterFirst = p.vy;

  // Immediate mid-air spam must be rejected.
  sim.action(p.id, "ollie");
  assert.equal(p.trickScore, GAME_CONFIG.stunts.ollieScore);
  assert.equal(p.vy, vyAfterFirst);
});

test("regression: rifle magazine drains by authoritative fire cooldown, blocks seated fire, and reloads cleanly", (t) => {
  const sim = new Simulation(2026);
  t.after(() => sim.dispose());
  const p = sim.add("shooter");
  sim.start(p.id);

  assert.equal(p.ammo, GAME_CONFIG.weapon.rifleMagSize);

  // Holding fire for 0.4s (12 ticks at 30Hz) must NOT empty a 24-round mag.
  for (let i = 0; i < 12; i++) {
    sim.input(p.id, { ...idleInput(i + 1), fire: true });
    sim.tick();
  }
  assert.ok(
    (p.ammo ?? 0) >= 18 && (p.ammo ?? 0) < GAME_CONFIG.weapon.rifleMagSize,
    `expected authoritative cooldown gating, got ammo=${p.ammo}`,
  );

  // Seated players cannot fire rifle or spend ammo.
  p.seat = 1;
  const ammoWhenSeated = p.ammo;
  sim.input(p.id, { ...idleInput(15), fire: true });
  sim.tick();
  assert.equal(p.ammo, ammoWhenSeated);
  p.seat = -1;

  // Explicit reload refills magazine after rifleReloadSec.
  sim.action(p.id, "reload");
  assert.ok((p.reloadTime ?? 0) > 1.5);
  const ammoDuringReload = p.ammo;
  sim.input(p.id, { ...idleInput(20), fire: true });
  sim.tick();
  assert.equal(p.ammo, ammoDuringReload, "firing must be blocked while reloading");

  for (let i = 0; i < 65; i++) {
    sim.input(p.id, idleInput(21 + i));
    sim.tick();
  }
  assert.equal(p.reloadTime, 0);
  assert.equal(p.ammo, GAME_CONFIG.weapon.rifleMagSize);
});

test("regression: RoomSession rotates CSPRNG reconnect tokens, migrates cooldowns, and tracks diagnostics", (t) => {
  const sent: Array<{ id: string; type: string; data: any }> = [];
  let nowMs = 10_000;
  const session = new RoomSession(
    {
      send: (id, type, data) => sent.push({ id, type, data }),
      broadcast: () => {},
    },
    { seed: 7, now: () => nowMs },
  );
  t.after(() => session.dispose());

  const p = session.join("conn-1", "Pilot", true);
  session.handleMessage("conn-1", "start", undefined);
  session.handleMessage("conn-1", "hello", { version: ROOM_PROTOCOL_VERSION });
  const initialWelcome = sent.find((m) => m.type === "welcome");
  assert.equal(initialWelcome?.data?.ok, true);
  const token1 = initialWelcome?.data?.reconnectToken as string;
  assert.ok(token1.length >= 16 && !token1.startsWith("conn-1-"), "token must be opaque CSPRNG");

  // Trigger action cooldown before disconnect.
  session.handleMessage("conn-1", "action", "mark");
  const eventIdBeforeDrop = session.sim.s.eventId;

  // Inventory and host ownership survive drop + reclaim with rotated token.
  p.inventory.alloy = 5;
  assert.equal(session.reserveReconnect("conn-1", token1, 20_000), true);
  nowMs += 20;
  const reclaimed = session.reclaimReconnect("conn-2", token1);
  assert.ok(reclaimed);
  assert.equal(reclaimed.id, "conn-2");
  assert.equal(reclaimed.inventory.alloy, 5);
  assert.equal(session.sim.s.host, "conn-2");

  // Old token must fail replay; rotated token is emitted in welcome.
  assert.equal(session.reclaimReconnect("conn-3", token1), null);
  const rotatedToken = session.getReconnectToken("conn-2");
  assert.ok(rotatedToken && rotatedToken !== token1);

  // Action cooldown migrated from conn-1 to conn-2 so reconnect cannot bypass rate limit.
  session.handleMessage("conn-2", "action", "mark");
  assert.equal(session.sim.s.eventId, eventIdBeforeDrop);

  // Input diagnostics count valid and invalid inputs.
  session.handleMessage("conn-2", "input", idleInput(1));
  session.handleMessage("conn-2", "input", { seq: -1, forward: NaN });
  const diag = session.getDiagnostics("conn-2");
  assert.equal(diag?.reconnectedCount, 1);
  assert.equal(diag?.receivedInputs, 2);
  assert.equal(diag?.droppedInputs, 1);
});

test("regression: PartyKit room handles close codes, rejects expired tokens with 4003, and ignores transient errors", async () => {
  class FakeConn {
    messages: any[] = [];
    closed?: { code: number; reason: string };
    constructor(readonly id: string) {}
    send(v: string) {
      this.messages.push(JSON.parse(v));
    }
    close(code: number, reason: string) {
      this.closed = { code, reason };
    }
  }
  class FakeRoom {
    id = "RCN001";
    conns = new Map<string, FakeConn>();
    getConnections() {
      return this.conns.values();
    }
    broadcast(v: string) {
      for (const c of this.conns.values()) c.send(v);
    }
  }

  const room = new FakeRoom();
  const server = new GameRoom(room as unknown as Party.Room);
  await server.onStart();

  const c1 = new FakeConn("c1");
  room.conns.set("c1", c1);
  server.onConnect(
    c1 as unknown as Party.Connection,
    { request: new Request("https://local.test/?name=A") } as Party.ConnectionContext,
  );
  server.onMessage(JSON.stringify({ type: "start" }), c1 as unknown as Party.Connection);
  server.onMessage(
    JSON.stringify({ type: "hello", data: { version: ROOM_PROTOCOL_VERSION } }),
    c1 as unknown as Party.Connection,
  );

  // Transient error must NOT evict live player.
  server.onError(c1 as unknown as Party.Connection);
  assert.equal(server.sim.s.players.length, 1);

  // Clean close (1000) evicts immediately even when a reconnect token exists.
  room.conns.delete("c1");
  server.onClose(c1 as unknown as Party.Connection, 1000);
  assert.equal(server.sim.s.players.length, 0);

  // Expired/unknown reconnect token must close with 4003 instead of silently joining fresh.
  const c2 = new FakeConn("c2");
  room.conns.set("c2", c2);
  server.onConnect(
    c2 as unknown as Party.Connection,
    { request: new Request("https://local.test/?name=A&reconnect=bogus-expired") } as Party.ConnectionContext,
  );
  assert.deepEqual(c2.closed, { code: 4003, reason: "reconnect expired" });
  assert.equal(server.sim.s.players.length, 0);

  server.sim.dispose();
});

test("regression: PlanetarySoundscapeEngine.duckMusic ducks relative to trim gain, restores to trim, and clears on dispose", async () => {
  const nodeGains = new Map<number, number[]>();
  const makeParam = (id: number) => ({
    setValueAtTime(val: number) {
      const list = nodeGains.get(id) ?? [];
      list.push(Number(val.toFixed(4)));
      nodeGains.set(id, list);
    },
    setTargetAtTime(val: number) {
      const list = nodeGains.get(id) ?? [];
      list.push(Number(val.toFixed(4)));
      nodeGains.set(id, list);
    },
    exponentialRampToValueAtTime() {},
    linearRampToValueAtTime() {},
  });
  const makeNode = () => ({ connect() {}, disconnect() {} });
  let nextGainId = 0;
  const mockCtx = {
    currentTime: 0,
    sampleRate: 44100,
    state: "running",
    destination: makeNode(),
    createGain() {
      const id = nextGainId++;
      return { ...makeNode(), gain: makeParam(id) };
    },
    createBiquadFilter: () => ({ ...makeNode(), type: "lowpass", frequency: makeParam(-1), Q: makeParam(-1) }),
    createBuffer: (_c: number, len: number) => ({ getChannelData: () => new Float32Array(len) }),
    createBufferSource: () => ({ ...makeNode(), buffer: null, loop: false, start() {}, stop() {} }),
    createOscillator: () => ({ ...makeNode(), type: "sine", frequency: makeParam(-1), start() {}, stop() {} }),
    createConvolver: () => ({ ...makeNode(), buffer: null }),
  };

  const engine = new PlanetarySoundscapeEngine();
  await engine.init(mockCtx as unknown as AudioContext, makeNode() as unknown as AudioNode);

  const musicEntry = [...nodeGains.entries()].find(([, vals]) => vals.includes(0.26));
  assert.ok(musicEntry, "expected musicBus initialized to trim gain 0.26");
  const musicBusId = musicEntry[0];

  // Duck by 0.5 -> trim 0.26 * 0.5 = 0.13 (never jump up to 0.5 or 1.0), then restore to 0.26.
  engine.duckMusic(0.5, 130);
  await new Promise((r) => setTimeout(r, 180));
  const trace = nodeGains.get(musicBusId)!;
  assert.deepEqual(trace, [0.26, 0.13, 0.26]);

  // Dispose stops timers and prevents subsequent duckMusic calls from scheduling work.
  engine.dispose();
  engine.duckMusic(0.5, 120);
  assert.equal(nodeGains.get(musicBusId)!.length, 3);
});

test("regression: versioned user settings clamp invalid values and GameView.resetSessionState clears stale edge counters", () => {
  const fallback = defaultUserSettings(true);
  const parsed = parseUserSettings(
    { version: 1, callsign: "  Commander  ", sensitivity: 99, volume: -3, effects: NaN, muted: true },
    fallback,
  );
  assert.equal(parsed.version, 1);
  assert.equal(parsed.callsign, "Commander");
  assert.equal(parsed.sensitivity, 2);
  assert.equal(parsed.volume, 0);
  assert.equal(parsed.effects, 0);
  assert.equal(parsed.muted, true);

  const fakeView = Object.assign(Object.create(GameView.prototype), {
    lastMe: "p1",
    lastCollected: 4,
    lastLanding: 2,
    lastDash: 1,
    lastLevel: 3,
    lastY: 12,
    lastShipCollisionId: 5,
    lastDiscoveryCount: 6,
    lastBoosting: true,
    lastWarpUntil: 99,
    lastEventPlayerPos: { x: 1, y: 2, z: 3 },
    lastEventBodyId: "mercury",
    flightPosition: null,
    flightShipKind: "light_fighter",
    flightSpringArm: { initialized: true },
    flightShake: 0.8,
    shake: 0.4,
  });
  fakeView.resetSessionState();
  assert.equal(fakeView.lastMe, "");
  assert.equal(fakeView.lastShipCollisionId, 0);
  assert.equal(fakeView.lastDiscoveryCount, 0);
  assert.equal(fakeView.lastBoosting, false);
  assert.equal(fakeView.lastWarpUntil, 0);
  assert.equal(fakeView.lastEventPlayerPos, null);
  assert.equal(fakeView.lastEventBodyId, null);
  assert.equal(fakeView.flightSpringArm.initialized, false);
});

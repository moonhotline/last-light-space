/**
 * Canonical transport-agnostic multiplayer room protocol & lifecycle manager.
 * Single Source of Truth shared by the Colyseus Node server, PartyKit worker,
 * and Cloudflare PartyServer Durable Object.
 */
import { GAME_CONFIG, ROOM_PROTOCOL_VERSION } from "./game-config";
import { Simulation } from "./simulation";
import { MAX_PLAYERS, type Player } from "./types";

export { ROOM_PROTOCOL_VERSION };
export const ROOM_GAME_ID = "last-light";
export const ROOM_CAPACITY = MAX_PLAYERS;
export const ACTION_COOLDOWN_MS = 100;
export const CHAT_COOLDOWN_MS = 400;
export const MAX_CHAT_LENGTH = 150;
export const SNAPSHOT_BROADCAST_STRIDE = 2;

export const ROOM_MESSAGE_TYPES = [
  "hello",
  "input",
  "sync",
  "start",
  "restart",
  "action",
  "chat",
] as const;

export type RoomMessageType = (typeof ROOM_MESSAGE_TYPES)[number];

export interface RoomTransport {
  send(playerId: string, type: string, data: unknown): void;
  broadcast(type: string, data: unknown): void;
  onLock?(): void;
  onUnlock?(): void;
}

export interface RoomHealthPayload {
  ok: true;
  game: typeof ROOM_GAME_ID;
  transport?: string;
  version: typeof ROOM_PROTOCOL_VERSION;
  room?: string;
  capacity: typeof ROOM_CAPACITY;
}

export function roomHealthPayload(options?: {
  transport?: string;
  room?: string;
}): RoomHealthPayload {
  return {
    ok: true,
    game: ROOM_GAME_ID,
    ...(options?.transport ? { transport: options.transport } : {}),
    version: ROOM_PROTOCOL_VERSION,
    ...(options?.room ? { room: options.room } : {}),
    capacity: ROOM_CAPACITY,
  };
}

export interface PlayerDiagnostics {
  receivedInputs: number;
  droppedInputs: number;
  lastAck: number;
  reconnectedCount: number;
}

interface PendingReconnect {
  playerId: string;
  token: string;
  expiresAt: number;
}

function generateReconnectToken(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export class RoomSession {
  sim: Simulation;
  private commands = new Map<string, number>();
  private chatTimes = new Map<string, number>();
  private diagnostics = new Map<string, PlayerDiagnostics>();
  private reconnectTokens = new Map<string, PendingReconnect>();
  private playerTokens = new Map<string, string>();

  constructor(
    private readonly transport: RoomTransport,
    private readonly options: {
      seed?: number;
      snapshotStride?: number;
      now?: () => number;
    } = {},
  ) {
    this.sim = new Simulation(options.seed);
  }

  private now(): number {
    return this.options.now ? this.options.now() : Date.now();
  }

  join(id: string, name?: string, sendInitialToJoiner = false): Player {
    const player = this.sim.add(id, name);
    if (!this.diagnostics.has(id)) {
      this.diagnostics.set(id, {
        receivedInputs: 0,
        droppedInputs: 0,
        lastAck: player.ack,
        reconnectedCount: 0,
      });
    }
    if (sendInitialToJoiner) this.sendSnapshot(id);
    this.broadcastSnapshot();
    return player;
  }

  /**
   * Reserve a disconnected player's state (position, inventory, ship seat) so a
   * brief network drop can reclaim the slot without forfeiting expedition progress.
   */
  reserveReconnect(
    playerId: string,
    token: string,
    ttlMs = GAME_CONFIG.multiplayer.reconnectGraceMs,
  ): boolean {
    if (!token || !this.sim.player(playerId)) return false;
    this.pruneExpiredReconnects();
    this.reconnectTokens.set(token, {
      playerId,
      token,
      expiresAt: this.now() + Math.max(1000, ttlMs),
    });
    this.playerTokens.set(playerId, token);
    return true;
  }

  reclaimReconnect(newConnectionId: string, token: string): Player | null {
    this.pruneExpiredReconnects();
    const record = this.reconnectTokens.get(token);
    if (!record) return null;
    const player = this.sim.player(record.playerId);
    if (!player) {
      this.reconnectTokens.delete(token);
      return null;
    }
    this.reconnectTokens.delete(token);
    const oldId = player.id;
    if (oldId !== newConnectionId) {
      player.id = newConnectionId;
      const ship = this.sim.s.adventure.ship;
      ship.seats = ship.seats.map((seatId) => (seatId === oldId ? newConnectionId : seatId));
      if (this.sim.s.host === oldId) this.sim.s.host = newConnectionId;
      for (const marker of this.sim.s.markers) {
        if (marker.owner === oldId) marker.owner = newConnectionId;
      }
      const oldQueue = this.sim.queues.get(oldId);
      if (oldQueue) {
        this.sim.queues.delete(oldId);
        this.sim.queues.set(newConnectionId, oldQueue);
      }
      const oldLatest = this.sim.latest.get(oldId);
      if (oldLatest) {
        this.sim.latest.delete(oldId);
        this.sim.latest.set(newConnectionId, oldLatest);
      }
      this.sim.physics.remove(oldId);
      this.sim.physics.add(newConnectionId, player);
      this.sim.renamePlayerAuxiliaryState(oldId, newConnectionId);
      const oldDiag = this.diagnostics.get(oldId);
      this.diagnostics.delete(oldId);
      this.diagnostics.set(newConnectionId, {
        receivedInputs: oldDiag?.receivedInputs ?? 0,
        droppedInputs: oldDiag?.droppedInputs ?? 0,
        lastAck: player.ack,
        reconnectedCount: (oldDiag?.reconnectedCount ?? 0) + 1,
      });
      const oldCmd = this.commands.get(oldId);
      if (oldCmd !== undefined) {
        this.commands.delete(oldId);
        this.commands.set(newConnectionId, oldCmd);
      }
      const oldChat = this.chatTimes.get(oldId);
      if (oldChat !== undefined) {
        this.chatTimes.delete(oldId);
        this.chatTimes.set(newConnectionId, oldChat);
      }
      this.playerTokens.delete(oldId);
    } else {
      const diag = this.diagnostics.get(oldId);
      if (diag) diag.reconnectedCount++;
    }
    // Rotate reconnect token on every successful reclaim to prevent replay.
    const rotatedToken = generateReconnectToken();
    this.playerTokens.set(newConnectionId, rotatedToken);
    this.transport.send(newConnectionId, "welcome", {
      ok: true,
      protocolVersion: ROOM_PROTOCOL_VERSION,
      reconnectToken: rotatedToken,
      reconnectGraceMs: GAME_CONFIG.multiplayer.reconnectGraceMs,
    });
    this.sendSnapshot(newConnectionId);
    this.broadcastSnapshot();
    return player;
  }

  pruneExpiredReconnects(): string[] {
    const now = this.now();
    const expired: string[] = [];
    for (const [token, rec] of this.reconnectTokens) {
      if (rec.expiresAt <= now) {
        this.reconnectTokens.delete(token);
        expired.push(rec.playerId);
      }
    }
    return expired;
  }

  getReconnectToken(playerId: string): string | null {
    return this.playerTokens.get(playerId) ?? null;
  }

  getDiagnostics(playerId: string): PlayerDiagnostics | null {
    const d = this.diagnostics.get(playerId);
    return d ? { ...d } : null;
  }

  leave(id: string): boolean {
    if (!this.sim.player(id)) return false;
    this.sim.remove(id);
    this.commands.delete(id);
    this.chatTimes.delete(id);
    this.diagnostics.delete(id);
    const token = this.playerTokens.get(id);
    if (token) {
      this.playerTokens.delete(id);
      this.reconnectTokens.delete(token);
    }
    this.broadcastSnapshot();
    return true;
  }

  handleMessage(senderId: string, type: string | undefined, data: unknown): void {
    switch (type) {
      case "hello":
        this.handleHello(senderId, data);
        return;
      case "input":
        this.handleInput(senderId, data);
        return;
      case "sync":
        this.sendSnapshot(senderId);
        return;
      case "start":
        if (this.sim.start(senderId)) {
          this.transport.onLock?.();
          this.broadcastSnapshot();
        }
        return;
      case "restart":
        this.restart(senderId);
        return;
      case "action":
        this.handleAction(senderId, data);
        return;
      case "chat":
        this.handleChat(senderId, data);
        return;
      default:
        return;
    }
  }

  stepTick(): void {
    this.sim.tick();
    const rawStride = this.options.snapshotStride ?? SNAPSHOT_BROADCAST_STRIDE;
    const stride = Number.isFinite(rawStride)
      ? Math.max(1, Math.floor(rawStride))
      : SNAPSHOT_BROADCAST_STRIDE;
    if (this.sim.s.tick % stride === 0) {
      this.broadcastSnapshot();
    }
  }

  sendSnapshot(playerId: string): void {
    this.transport.send(playerId, "snapshot", this.sim.snapshot());
  }

  broadcastSnapshot(): void {
    this.transport.broadcast("snapshot", this.sim.snapshot());
  }

  dispose(): void {
    this.sim.dispose();
    this.commands.clear();
    this.chatTimes.clear();
    this.diagnostics.clear();
    this.reconnectTokens.clear();
    this.playerTokens.clear();
  }

  private handleHello(senderId: string, data: unknown): void {
    const player = this.sim.player(senderId);
    if (!player) return;
    const clientVersion =
      data && typeof data === "object" && typeof (data as { version?: unknown }).version === "string"
        ? (data as { version: string }).version
        : "";
    const serverMajor = ROOM_PROTOCOL_VERSION.split(".")[0];
    const clientMajor = clientVersion.split(".")[0];
    const compatible = !clientVersion || clientMajor === serverMajor;
    const token = this.playerTokens.get(senderId) ?? generateReconnectToken();
    if (!this.playerTokens.has(senderId)) {
      this.playerTokens.set(senderId, token);
    }
    this.transport.send(senderId, "welcome", {
      ok: compatible,
      protocolVersion: ROOM_PROTOCOL_VERSION,
      reconnectToken: compatible ? token : undefined,
      reconnectGraceMs: GAME_CONFIG.multiplayer.reconnectGraceMs,
    });
  }

  private handleInput(senderId: string, data: unknown): void {
    const player = this.sim.player(senderId);
    const diag = this.diagnostics.get(senderId);
    const prevQueueLen = this.sim.queues.get(senderId)?.length ?? 0;
    this.sim.input(senderId, data);
    const nextQueueLen = this.sim.queues.get(senderId)?.length ?? 0;
    if (diag) {
      diag.receivedInputs++;
      if (nextQueueLen === prevQueueLen) diag.droppedInputs++;
      diag.lastAck = player?.ack ?? diag.lastAck;
    }
  }

  private handleAction(senderId: string, data: unknown): void {
    if (!this.sim.player(senderId)) return;
    // Closing a local reading panel must not consume the gameplay action cooldown.
    if (data === "close-lore") {
      this.sim.action(senderId, data);
      return;
    }
    const now = this.now();
    const last = this.commands.get(senderId);
    if (last !== undefined && now - last < ACTION_COOLDOWN_MS) return;
    this.commands.set(senderId, now);
    this.sim.action(senderId, data);
  }

  private handleChat(senderId: string, data: unknown): void {
    const player = this.sim.player(senderId);
    if (!player) return;
    const rawText =
      typeof data === "string"
        ? data
        : data && typeof data === "object" && "text" in data
          ? (data as { text?: unknown }).text
          : undefined;
    if (typeof rawText !== "string") return;
    const text = rawText
      .replace(/[<>\x00-\x1f]/g, "")
      .trim()
      .slice(0, MAX_CHAT_LENGTH);
    if (!text) return;
    const now = this.now();
    const last = this.chatTimes.get(senderId);
    if (last !== undefined && now - last < CHAT_COOLDOWN_MS) return;
    this.chatTimes.set(senderId, now);
    this.transport.broadcast("chat", {
      id: player.id,
      name: player.name,
      color: player.color,
      text,
      time: now,
    });
  }

  private restart(senderId: string): void {
    if (
      senderId !== this.sim.s.host ||
      (this.sim.s.phase !== "won" && this.sim.s.completedAt <= 0)
    ) {
      return;
    }
    const players = this.sim.s.players.map((player) => ({
      id: player.id,
      name: player.name,
    }));
    const seed = this.sim.s.seed + 1;
    this.sim.dispose();
    this.commands.clear();
    this.chatTimes.clear();
    this.sim = new Simulation(seed);
    for (const player of players) {
      this.sim.add(player.id, player.name);
    }
    this.transport.onUnlock?.();
    this.broadcastSnapshot();
  }
}

import type * as Party from "partykit/server";
import { encodeWireMessage, initPartyPhysics, parseWireMessage } from "./runtime";
import { ROOM_CAPACITY, RoomSession, roomHealthPayload } from "../shared/room-session";
import { GAME_CONFIG } from "../shared/game-config";
import type { Simulation } from "../shared/simulation";
import { DT } from "../shared/types";

export default class GameRoom implements Party.Server {
  session!: RoomSession;
  timer: ReturnType<typeof setInterval> | undefined;
  private reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(readonly room: Party.Room) {}

  get sim(): Simulation {
    return this.session.sim;
  }

  async onStart() {
    await initPartyPhysics();
    this.session = new RoomSession({
      send: (playerId, type, data) => {
        for (const conn of this.room.getConnections()) {
          if (conn.id === playerId) {
            conn.send(encodeWireMessage(type, data));
            break;
          }
        }
      },
      broadcast: (type, data) => this.room.broadcast(encodeWireMessage(type, data)),
    });
  }

  private startLoop() {
    if (this.timer) return;
    this.timer = setInterval(() => this.session.stepTick(), DT * 1000);
  }

  private stopLoop() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  onConnect(connection: Party.Connection, context: Party.ConnectionContext) {
    const params = new URL(context.request.url).searchParams;
    const reconnectToken = params.get("reconnect");
    if (reconnectToken) {
      const reclaimed = this.session.reclaimReconnect(connection.id, reconnectToken);
      if (reclaimed) {
        const pendingTimer = this.reconnectTimers.get(reconnectToken);
        if (pendingTimer) {
          clearTimeout(pendingTimer);
          this.reconnectTimers.delete(reconnectToken);
        }
        this.startLoop();
        return;
      }
      connection.close(4003, "reconnect expired");
      return;
    }
    if ([...this.room.getConnections()].length > ROOM_CAPACITY) {
      connection.close(4001, "room full");
      return;
    }
    const name = params.get("name") || undefined;
    try {
      this.session.join(connection.id, name, true);
    } catch {
      connection.close(4001, "room full");
      return;
    }
    this.startLoop();
  }

  onMessage(raw: string | ArrayBuffer | ArrayBufferView, sender: Party.Connection) {
    const message = parseWireMessage(raw);
    if (!message) return;
    this.session.handleMessage(sender.id, message.type, message.data);
  }

  onClose(connection: Party.Connection, code?: number) {
    const consented = code === 1000 || code === 4000;
    const token = this.session.getReconnectToken(connection.id);
    if (
      !consented &&
      token &&
      this.session.sim.s.phase === "active" &&
      this.session.reserveReconnect(connection.id, token)
    ) {
      const prevTimer = this.reconnectTimers.get(token);
      if (prevTimer) clearTimeout(prevTimer);
      const timer = setTimeout(() => {
        this.reconnectTimers.delete(token);
        const expired = this.session.pruneExpiredReconnects();
        for (const id of expired) {
          this.session.leave(id);
        }
        if (!this.session.sim.s.players.length) this.stopLoop();
      }, GAME_CONFIG.multiplayer.reconnectGraceMs + 50);
      this.reconnectTimers.set(token, timer);
      return;
    }
    if (!this.session.leave(connection.id)) return;
    if (!this.session.sim.s.players.length) this.stopLoop();
  }

  onError(_connection: Party.Connection) {
    // Transient errors may not close the socket; eviction happens strictly in onClose.
  }

  onRequest() {
    return Response.json(
      roomHealthPayload({ transport: "partykit", room: this.room.id }),
    );
  }
}

GameRoom satisfies Party.Worker;

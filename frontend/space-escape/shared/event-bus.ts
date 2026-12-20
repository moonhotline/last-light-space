/**
 * Typed Event-Driven Architecture Core (DOM-free Shared Leaf).
 *
 * Single Source of Truth for simulation, gameplay, camera-director, audio, and UI
 * event routing. Keeps producers and consumers decoupled without snapshot polling.
 */

export type TitleCameraShotId = "pad-horizon" | "orbital-gate" | "rift-citadel";

export interface GameEventMap {
  "world:ready": { seed: number };
  "world:seed_changed": { seed: number; planetCount?: number };
  "phase:changed": { from: string; to: string };
  "camera:shot_changed": { shotId: TitleCameraShotId; label: string };
  "ship:boarded": { playerId: string; kind: string; seat: number };
  "ship:disembarked": { playerId: string; kind: string; planet: string | null };
  "ship:liftoff": { kind: string; altitude: number };
  "ship:touchdown": { kind: string; planet: string | null; impactSpeed: number };
  "ship:boost_ignited": { kind: string; speed: number };
  "ship:warp_transit": { fromGate: string; toGate: string; kind: string };
  "ship:collision": { kind: string; intensity: number };
  "beacon:activated": { id: number; name: string; activeCount: number };
  "poi:discovered": { poiId: string; name: string; planet: string | null; found: number; total: number };
  "crystal:collected": { playerId: string; total: number; combo: number };
  "planet:captured": { bodyId: string; bodyName: string };
  "system:notice": { message: string; eventId: number };
}

export type GameEventType = keyof GameEventMap;

export interface GameEventEnvelope<K extends GameEventType = GameEventType> {
  id: number;
  type: K;
  timestamp: number;
  payload: GameEventMap[K];
}

export type GameEventHandler<K extends GameEventType> = (
  payload: GameEventMap[K],
  envelope: GameEventEnvelope<K>,
) => void;

export type AnyGameEventHandler = (envelope: GameEventEnvelope) => void;

export class GameEventBus {
  private listeners = new Map<GameEventType, Set<GameEventHandler<GameEventType>>>();
  private wildcardListeners = new Set<AnyGameEventHandler>();
  private history: GameEventEnvelope[] = [];
  private nextId = 1;
  private readonly maxHistory: number;

  constructor(maxHistory = 128) {
    this.maxHistory = Math.max(16, maxHistory);
  }

  on<K extends GameEventType>(type: K, handler: GameEventHandler<K>): () => void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    const wrapped = handler as GameEventHandler<GameEventType>;
    set.add(wrapped);
    return () => {
      set?.delete(wrapped);
    };
  }

  once<K extends GameEventType>(type: K, handler: GameEventHandler<K>): () => void {
    const off = this.on(type, (payload, envelope) => {
      off();
      handler(payload, envelope);
    });
    return off;
  }

  off<K extends GameEventType>(type: K, handler: GameEventHandler<K>): void {
    this.listeners.get(type)?.delete(handler as GameEventHandler<GameEventType>);
  }

  onAny(handler: AnyGameEventHandler): () => void {
    this.wildcardListeners.add(handler);
    return () => {
      this.wildcardListeners.delete(handler);
    };
  }

  emit<K extends GameEventType>(type: K, payload: GameEventMap[K]): GameEventEnvelope<K> {
    const envelope: GameEventEnvelope<K> = {
      id: this.nextId++,
      type,
      timestamp: Date.now(),
      payload,
    };
    this.history.push(envelope);
    if (this.history.length > this.maxHistory) {
      this.history.splice(0, this.history.length - this.maxHistory);
    }
    const typedSet = this.listeners.get(type);
    if (typedSet) {
      for (const handler of [...typedSet]) {
        try {
          handler(payload, envelope);
        } catch {
          // Isolate listener failures so one consumer never blocks simulation or peer handlers.
        }
      }
    }
    for (const handler of [...this.wildcardListeners]) {
      try {
        handler(envelope);
      } catch {
        // Isolate wildcard consumer failures.
      }
    }
    return envelope;
  }

  recent(limit = 20): readonly GameEventEnvelope[] {
    if (limit <= 0) return [];
    return this.history.slice(-limit);
  }

  clear(): void {
    this.listeners.clear();
    this.wildcardListeners.clear();
    this.history.length = 0;
  }
}

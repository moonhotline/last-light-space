/**
 * Dedicated Web Worker & Client Bridge for off-main-thread C++20 WASM SIMD Compute.
 *
 * Supports zero-copy transferable Float32Array.buffer returns for:
 *  - erode:           hydraulic heightfield erosion + water-flow accumulation
 *  - cdlod:           multi-octave ridged FBM + Voronoi crater CDLOD terrain patches
 *  - spherical-cdlod: cube-sphere CDLOD terrain nodes with exoplanetRelief parity & anti-crack skirts
 *  - sdf:             SIMD signed distance field against circular obstacles
 *
 * Safe to import from main thread or Node: automatically falls back to in-thread
 * `loadWasmComputeKernel()` when `Worker` is unavailable.
 */

import {
  loadWasmComputeKernel,
  type CdlodPatchResult,
  type ErosionResult,
  type SdfObstacle,
  type SphericalCdlodNodeParams,
  type SphericalCdlodNodeResult,
  type WasmComputeBackend,
  type WasmComputeKernel,
} from "../shared/wasm-compute";

export type ComputeWorkerRequest =
  | {
      id: number;
      job: "erode";
      heights: Float32Array;
      width: number;
      height: number;
      droplets: number;
      seed: number;
    }
  | {
      id: number;
      job: "cdlod";
      gridN: number;
      originX: number;
      originZ: number;
      patchSize: number;
      planetRadius: number;
      seed: number;
    }
  | {
      id: number;
      job: "spherical-cdlod";
      params: SphericalCdlodNodeParams;
    }
  | {
      id: number;
      job: "sdf";
      width: number;
      height: number;
      minX: number;
      minZ: number;
      cellSize: number;
      obstacles: ReadonlyArray<SdfObstacle>;
    }
  | {
      id: number;
      job: "info";
    };

export type ComputeWorkerResponse =
  | {
      id: number;
      ok: true;
      job: "erode";
      backend: WasmComputeBackend;
      heights: Float32Array;
      waterFlow: Float32Array;
      erodedVolume: number;
    }
  | {
      id: number;
      ok: true;
      job: "cdlod";
      backend: WasmComputeBackend;
      positions: Float32Array;
      normals: Float32Array;
    }
  | {
      id: number;
      ok: true;
      job: "spherical-cdlod";
      backend: WasmComputeBackend;
      positions: Float32Array;
      normals: Float32Array;
    }
  | {
      id: number;
      ok: true;
      job: "sdf";
      backend: WasmComputeBackend;
      sdf: Float32Array;
    }
  | {
      id: number;
      ok: true;
      job: "info";
      backend: WasmComputeBackend;
    }
  | {
      id: number;
      ok: false;
      error: string;
    };

interface DedicatedWorkerScopeLike {
  onmessage: ((ev: MessageEvent<ComputeWorkerRequest>) => void) | null;
  postMessage(message: ComputeWorkerResponse, transfer?: Transferable[]): void;
}

const isDedicatedWorkerScope =
  typeof self !== "undefined" &&
  typeof document === "undefined" &&
  typeof (self as unknown as { postMessage?: unknown }).postMessage === "function" &&
  typeof (self as unknown as { importScripts?: unknown }).importScripts === "function";

if (isDedicatedWorkerScope) {
  const workerSelf = self as unknown as DedicatedWorkerScopeLike;
  let kernelPromise: Promise<WasmComputeKernel> | null = null;

  const getKernel = (): Promise<WasmComputeKernel> => {
    if (!kernelPromise) {
      kernelPromise = loadWasmComputeKernel();
    }
    return kernelPromise;
  };

  workerSelf.onmessage = (event: MessageEvent<ComputeWorkerRequest>) => {
    const req = event.data;
    if (!req || typeof req.id !== "number") {
      return;
    }

    void (async () => {
      try {
        const kernel = await getKernel();

        if (req.job === "info") {
          workerSelf.postMessage({
            id: req.id,
            ok: true,
            job: "info",
            backend: kernel.backend,
          });
          return;
        }

        if (req.job === "erode") {
          const result = kernel.erodeHeightfield(
            req.heights,
            req.width,
            req.height,
            req.droplets,
            req.seed,
          );
          workerSelf.postMessage(
            {
              id: req.id,
              ok: true,
              job: "erode",
              backend: kernel.backend,
              heights: result.heights,
              waterFlow: result.waterFlow,
              erodedVolume: result.erodedVolume,
            },
            [result.heights.buffer, result.waterFlow.buffer],
          );
          return;
        }

        if (req.job === "cdlod") {
          const result = kernel.generateCdlodPatch(
            req.gridN,
            req.originX,
            req.originZ,
            req.patchSize,
            req.planetRadius,
            req.seed,
          );
          workerSelf.postMessage(
            {
              id: req.id,
              ok: true,
              job: "cdlod",
              backend: kernel.backend,
              positions: result.positions,
              normals: result.normals,
            },
            [result.positions.buffer, result.normals.buffer],
          );
          return;
        }

        if (req.job === "spherical-cdlod") {
          const result = kernel.generateSphericalCdlodNode(req.params);
          workerSelf.postMessage(
            {
              id: req.id,
              ok: true,
              job: "spherical-cdlod",
              backend: kernel.backend,
              positions: result.positions,
              normals: result.normals,
            },
            [result.positions.buffer, result.normals.buffer],
          );
          return;
        }

        if (req.job === "sdf") {
          const sdf = kernel.computeSdfField(
            req.width,
            req.height,
            req.minX,
            req.minZ,
            req.cellSize,
            req.obstacles,
          );
          workerSelf.postMessage(
            {
              id: req.id,
              ok: true,
              job: "sdf",
              backend: kernel.backend,
              sdf,
            },
            [sdf.buffer],
          );
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        workerSelf.postMessage({
          id: req.id,
          ok: false,
          error: message,
        });
      }
    })();
  };
}

interface PendingJob {
  resolve: (value: ComputeWorkerResponse) => void;
  reject: (reason: Error) => void;
}

export class ComputeWorkerClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingJob>();
  private fallbackKernelPromise: Promise<WasmComputeKernel> | null = null;
  private disposed = false;

  constructor(private readonly wasmBytesForFallback?: Uint8Array | ArrayBuffer) {
    if (typeof Worker !== "undefined") {
      try {
        const worker = new Worker(new URL("./compute-worker.ts", import.meta.url), {
          type: "module",
        });
        worker.onmessage = (event: MessageEvent<ComputeWorkerResponse>) => {
          const res = event.data;
          if (!res || typeof res.id !== "number") {
            return;
          }
          const entry = this.pending.get(res.id);
          if (!entry) {
            return;
          }
          this.pending.delete(res.id);
          if (res.ok) {
            entry.resolve(res);
          } else {
            entry.reject(new Error(res.error));
          }
        };
        const failWorker = (reason: string) => {
          const err = new Error(reason);
          for (const entry of this.pending.values()) {
            entry.reject(err);
          }
          this.pending.clear();
          worker.terminate();
          this.worker = null;
        };
        worker.onerror = (ev: ErrorEvent) => {
          ev.preventDefault?.();
          failWorker(ev.message || "Compute worker runtime failure");
        };
        worker.onmessageerror = () => {
          failWorker("Compute worker message deserialization failure");
        };
        this.worker = worker;
      } catch {
        this.worker = null;
      }
    }
  }

  get usingWorker(): boolean {
    return this.worker !== null;
  }

  private getFallbackKernel(): Promise<WasmComputeKernel> {
    if (!this.fallbackKernelPromise) {
      this.fallbackKernelPromise = loadWasmComputeKernel(this.wasmBytesForFallback);
    }
    return this.fallbackKernelPromise;
  }

  private sendWorkerRequest(
    req: ComputeWorkerRequest,
    transfer?: Transferable[],
  ): Promise<ComputeWorkerResponse> {
    if (this.disposed) {
      return Promise.reject(new Error("ComputeWorkerClient has been disposed"));
    }
    const worker = this.worker;
    if (!worker) {
      return Promise.reject(new Error("Compute worker unavailable"));
    }
    return new Promise<ComputeWorkerResponse>((resolve, reject) => {
      this.pending.set(req.id, { resolve, reject });
      try {
        if (transfer && transfer.length > 0) {
          worker.postMessage(req, transfer);
        } else {
          worker.postMessage(req);
        }
      } catch (err) {
        this.pending.delete(req.id);
        reject(err instanceof Error ? err : new Error("Compute worker postMessage failed"));
      }
    });
  }

  async getBackend(): Promise<WasmComputeBackend> {
    if (this.worker) {
      try {
        const id = this.nextId++;
        const res = await this.sendWorkerRequest({ id, job: "info" });
        if (res.ok && res.job === "info") {
          return res.backend;
        }
      } catch {
        if (this.disposed) throw new Error("ComputeWorkerClient disposed");
      }
    }
    const kernel = await this.getFallbackKernel();
    return kernel.backend;
  }

  async erodeHeightfield(
    heights: Float32Array,
    width: number,
    height: number,
    droplets: number,
    seed: number,
  ): Promise<ErosionResult> {
    if (this.worker) {
      try {
        const id = this.nextId++;
        // Transfer an isolated copy so caller-owned buffers remain intact while avoiding extra serialization.
        const copy = new Float32Array(heights);
        const res = await this.sendWorkerRequest(
          {
            id,
            job: "erode",
            heights: copy,
            width,
            height,
            droplets,
            seed,
          },
          [copy.buffer],
        );
        if (res.ok && res.job === "erode") {
          return {
            heights: res.heights,
            waterFlow: res.waterFlow,
            erodedVolume: res.erodedVolume,
          };
        }
      } catch {
        if (this.disposed) throw new Error("ComputeWorkerClient disposed");
      }
    }
    const kernel = await this.getFallbackKernel();
    return kernel.erodeHeightfield(heights, width, height, droplets, seed);
  }

  async generateCdlodPatch(
    gridN: number,
    originX: number,
    originZ: number,
    patchSize: number,
    planetRadius: number,
    seed: number,
  ): Promise<CdlodPatchResult> {
    if (this.worker) {
      try {
        const id = this.nextId++;
        const res = await this.sendWorkerRequest({
          id,
          job: "cdlod",
          gridN,
          originX,
          originZ,
          patchSize,
          planetRadius,
          seed,
        });
        if (res.ok && res.job === "cdlod") {
          return {
            positions: res.positions,
            normals: res.normals,
          };
        }
      } catch {
        if (this.disposed) throw new Error("ComputeWorkerClient disposed");
      }
    }
    const kernel = await this.getFallbackKernel();
    return kernel.generateCdlodPatch(gridN, originX, originZ, patchSize, planetRadius, seed);
  }

  async generateSphericalCdlodNode(
    params: SphericalCdlodNodeParams,
  ): Promise<SphericalCdlodNodeResult> {
    if (this.worker) {
      try {
        const id = this.nextId++;
        const res = await this.sendWorkerRequest({
          id,
          job: "spherical-cdlod",
          params,
        });
        if (res.ok && res.job === "spherical-cdlod") {
          return {
            positions: res.positions,
            normals: res.normals,
          };
        }
      } catch {
        if (this.disposed) throw new Error("ComputeWorkerClient disposed");
      }
    }
    const kernel = await this.getFallbackKernel();
    return kernel.generateSphericalCdlodNode(params);
  }

  async computeSdfField(
    width: number,
    height: number,
    minX: number,
    minZ: number,
    cellSize: number,
    obstacles: ReadonlyArray<SdfObstacle>,
  ): Promise<Float32Array> {
    if (this.worker) {
      try {
        const id = this.nextId++;
        const res = await this.sendWorkerRequest({
          id,
          job: "sdf",
          width,
          height,
          minX,
          minZ,
          cellSize,
          obstacles,
        });
        if (res.ok && res.job === "sdf") {
          return res.sdf;
        }
      } catch {
        if (this.disposed) throw new Error("ComputeWorkerClient disposed");
      }
    }
    const kernel = await this.getFallbackKernel();
    return kernel.computeSdfField(width, height, minX, minZ, cellSize, obstacles);
  }

  dispose(): void {
    this.disposed = true;
    for (const entry of this.pending.values()) {
      entry.reject(new Error("ComputeWorkerClient disposed"));
    }
    this.pending.clear();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}

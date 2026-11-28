/**
 * Singularity Big Bang Genesis Visualizer (Safe DOM + Canvas2D).
 * Renders the 5-epoch cosmological evolution from a Planck singularity to
 * accreting nebula, protoplanets with Roche rings, radiative cooling, and living biosphere.
 */

import {
  DEFAULT_GENESIS_DURATION_SEC,
  evaluateGenesisProgress,
} from "../shared/cosmos-genesis";
import { BASE_SOLAR_SYSTEM } from "../shared/celestial";
import {
  createSeededRng,
  generateSeededPlanets,
  normalizeCosmosSeed,
} from "../shared/procedural-cosmos";

interface FilamentParticle {
  angle: number;
  orbit: number;
  speed: number;
  size: number;
  hue: number;
  alpha: number;
}

interface ProtoWorldVisual {
  angle: number;
  orbitFrac: number;
  radius: number;
  color: string;
  atmoColor: string;
  hasRings: boolean;
}

function hexToCss(hex: number): string {
  return "#" + (hex >>> 0).toString(16).padStart(6, "0");
}

/**
 * Play the interactive Singularity Genesis sequence for `seed`.
 * Resolves cleanly when evolution completes or when the user skips via button/Space/Escape.
 */
export function playSingularityGenesis(
  seed: number,
  durationSec = DEFAULT_GENESIS_DURATION_SEC,
): Promise<void> {
  const overlay = document.getElementById("genesisOverlay");
  const canvas = document.getElementById("genesisCanvas") as HTMLCanvasElement | null;
  const epochEl = document.getElementById("genesisEpoch");
  const ageEl = document.getElementById("genesisAge");
  const formulaEl = document.getElementById("genesisFormula");
  const seedEl = document.getElementById("genesisSeedLabel");
  const progressEl = document.getElementById("genesisProgress") as HTMLProgressElement | null;
  const skipBtn = document.getElementById("skipGenesis");

  if (!overlay || !canvas) return Promise.resolve();
  const ctx = canvas.getContext("2d");
  if (!ctx) return Promise.resolve();

  const cleanSeed = normalizeCosmosSeed(seed);
  const rng = createSeededRng(cleanSeed ^ 0x51a9c3);

  // Sample the actual planets generated for this seed so the genesis visuals match the cosmos
  const exoplanets = Object.values(
    generateSeededPlanets(cleanSeed, Object.values(BASE_SOLAR_SYSTEM)),
  );
  const worlds: ProtoWorldVisual[] = exoplanets.map((body, idx) => ({
    angle: (idx / Math.max(1, exoplanets.length)) * Math.PI * 2 + rng() * 0.5,
    orbitFrac: 0.17 + (idx / Math.max(1, exoplanets.length)) * 0.31,
    radius: Math.max(4, Math.min(13, body.radius / 62)),
    color: hexToCss(body.color),
    atmoColor: hexToCss(body.atmosphereColor),
    hasRings: Boolean(body.hasRings),
  }));

  const particles: FilamentParticle[] = Array.from({ length: 240 }, () => ({
    angle: rng() * Math.PI * 2,
    orbit: 0.04 + Math.pow(rng(), 0.72) * 0.54,
    speed: (0.28 + rng() * 0.85) * (rng() < 0.15 ? -1 : 1),
    size: 0.9 + rng() * 2.1,
    hue: 192 + rng() * 48,
    alpha: 0.25 + rng() * 0.7,
  }));

  if (seedEl) seedEl.textContent = `COSMOS SEED // ${cleanSeed}`;
  overlay.hidden = false;
  skipBtn?.focus();

  const resize = () => {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.floor(window.innerWidth * dpr));
    canvas.height = Math.max(1, Math.floor(window.innerHeight * dpr));
  };
  resize();

  return new Promise<void>((resolve) => {
    let startMs: number | null = null;
    let rafId = 0;
    let finished = false;

    const finish = () => {
      if (finished) return;
      finished = true;
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", resize);
      window.removeEventListener("keydown", onKeyDown);
      if (skipBtn) skipBtn.onclick = null;
      overlay.hidden = true;
      resolve();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === "Escape" || e.code === "Space" || e.code === "Enter") {
        e.preventDefault();
        finish();
      }
    };

    window.addEventListener("resize", resize);
    window.addEventListener("keydown", onKeyDown);
    if (skipBtn) skipBtn.onclick = finish;

    const tick = (now: number) => {
      if (finished) return;
      if (startMs === null) startMs = now;
      const elapsed = Math.max(0, (now - startMs) / 1000);
      const state = evaluateGenesisProgress(elapsed, durationSec);

      if (epochEl && epochEl.textContent !== state.epochLabel) {
        epochEl.textContent = state.epochLabel;
      }
      if (ageEl) {
        const tempLabel =
          state.temperatureK >= 10000
            ? `${(state.temperatureK / 1000).toFixed(0)}k K`
            : `${state.temperatureK} K`;
        ageEl.textContent = `${state.cosmicAgeText} · T = ${tempLabel}`;
      }
      if (formulaEl && formulaEl.textContent !== state.formulaText) {
        formulaEl.textContent = state.formulaText;
      }
      if (progressEl) progressEl.value = state.progress;

      const w = canvas.width;
      const h = canvas.height;
      const cx = w * 0.5;
      const cy = h * 0.5;
      const maxR = Math.min(w, h) * 0.85;

      // Deep vacuum backdrop with subtle inflationary flash
      ctx.fillStyle = "#030712";
      ctx.fillRect(0, 0, w, h);

      const coreRadius = maxR * (0.04 + state.scaleFactor * 0.24);
      const coreGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, coreRadius * 2.2);
      const flash = Math.max(0, 1 - state.progress * 3.8);
      coreGrad.addColorStop(0, `rgba(255, 255, 255, ${0.95 - state.progress * 0.3})`);
      coreGrad.addColorStop(0.22, `rgba(125, 211, 252, ${0.58 + flash * 0.35})`);
      coreGrad.addColorStop(0.55, `rgba(56, 189, 248, ${0.18 + state.biosphereMaturity * 0.08})`);
      coreGrad.addColorStop(1, "rgba(3, 7, 18, 0)");
      ctx.fillStyle = coreGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, coreRadius * 2.2, 0, Math.PI * 2);
      ctx.fill();

      // Shockwave ring during inflationary singularity
      if (state.progress < 0.55) {
        const waveR = maxR * Math.pow(state.progress / 0.55, 0.7) * 0.72;
        const waveAlpha = Math.max(0, 1 - state.progress / 0.55) * 0.75;
        ctx.strokeStyle = `rgba(186, 230, 253, ${waveAlpha})`;
        ctx.lineWidth = Math.max(1.5, w * 0.0022);
        ctx.beginPath();
        ctx.arc(cx, cy, waveR, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Accreting nebula spiral filaments
      for (const p of particles) {
        const rad = p.orbit * maxR * state.scaleFactor;
        const theta = p.angle + elapsed * p.speed * (1.2 - p.orbit * 0.65);
        const x = cx + Math.cos(theta) * rad;
        const y = cy + Math.sin(theta) * rad * 0.62;
        ctx.fillStyle = `hsla(${p.hue}, 82%, ${72 + flash * 24}%, ${p.alpha * Math.min(1, state.progress * 3.5)})`;
        ctx.beginPath();
        ctx.arc(x, y, p.size * (0.65 + state.scaleFactor * 0.5), 0, Math.PI * 2);
        ctx.fill();
      }

      // Coalescing procedural exoplanets + Roche rings
      if (state.progress > 0.35) {
        const emerge = Math.min(1, (state.progress - 0.35) / 0.45);
        for (const world of worlds) {
          const orbitR = world.orbitFrac * maxR * state.scaleFactor;
          const ang = world.angle + elapsed * 0.34;
          const px = cx + Math.cos(ang) * orbitR;
          const py = cy + Math.sin(ang) * orbitR * 0.62;

          // Subtle orbital path
          ctx.strokeStyle = `rgba(125, 211, 252, ${0.12 * emerge})`;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.ellipse(cx, cy, orbitR, orbitR * 0.62, 0, 0, Math.PI * 2);
          ctx.stroke();

          // Planet disk
          const drawnR = Math.max(2.5, world.radius * (0.35 + 0.65 * emerge) * (w / 1280));
          ctx.fillStyle = state.progress < 0.62 ? "#fb923c" : world.color;
          ctx.beginPath();
          ctx.arc(px, py, drawnR, 0, Math.PI * 2);
          ctx.fill();

          // Atmosphere limb glow on cooling/biosphere epochs
          if (state.biosphereMaturity > 0.05) {
            ctx.strokeStyle = world.atmoColor;
            ctx.globalAlpha = 0.65 * state.biosphereMaturity;
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.arc(px, py, Math.max(3.5, drawnR * 1.25), 0, Math.PI * 2);
            ctx.stroke();
            ctx.globalAlpha = 1;
          }

          // Roche-limit ring band
          if (world.hasRings && state.ringEmergence > 0.05) {
            ctx.strokeStyle = `rgba(203, 213, 225, ${0.55 * state.ringEmergence})`;
            ctx.lineWidth = Math.max(1.2, drawnR * 0.22);
            ctx.beginPath();
            ctx.ellipse(px, py, drawnR * 2.1, drawnR * 0.72, -0.25, 0, Math.PI * 2);
            ctx.stroke();
          }
        }
      }

      if (state.done) {
        finish();
        return;
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
  });
}

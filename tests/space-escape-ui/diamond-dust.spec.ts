import { test, expect } from "@playwright/test";

test("diamond_dust planet renders with linear HDR bloom glints in orbit and near-surface", async ({
  page,
}, testInfo) => {
  test.setTimeout(120000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });

  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#world")).toHaveAttribute("data-ready", "true", { timeout: 30000 });
  await page.locator("#launch").click();
  await expect(page.locator("body")).toHaveAttribute("data-phase", "active");

  // Verify hero planet exists, is procedural diamond_dust, and survives cosmos seed switches.
  const meta = await page.evaluate(() => {
    const api = (window as any).__lastLight;
    const view = api.view();
    const body = api.solarSystem.diamond_dust;
    if (!body) return null;
    const beforeEntry = view.interplanetary.planets.get("diamond_dust");
    const biomeUniform = beforeEntry?.surfaceMesh?.material?.uniforms?.biome?.value;
    view.interplanetary.syncCosmosSeed(4096);
    const after4096 = Boolean(view.interplanetary.planets.get("diamond_dust") && api.solarSystem.diamond_dust);
    view.interplanetary.syncCosmosSeed(2026);
    const afterRestore = Boolean(view.interplanetary.planets.get("diamond_dust") && api.solarSystem.diamond_dust);
    return {
      biome: body.biome,
      radius: body.radius,
      position: body.position,
      biomeUniform,
      after4096,
      afterRestore,
      hasRings: Boolean(body.hasRings),
      hasClouds: Boolean(body.hasClouds),
    };
  });

  expect(meta).not.toBeNull();
  expect(meta!.biome).toBe("diamond_dust");
  expect(meta!.biomeUniform).toBe(11);
  expect(meta!.after4096).toBe(true);
  expect(meta!.afterRestore).toBe(true);
  expect(meta!.hasRings).toBe(false);
  expect(meta!.hasClouds).toBe(false);

  // Use a clean unobstructed orbital viewpoint looking straight at the sunlit side of diamond_dust.
  const sunDir = { x: -0.65, y: 0.35, z: -0.58 };
  const sLen = Math.hypot(sunDir.x, sunDir.y, sunDir.z);
  const sNorm = { x: sunDir.x / sLen, y: sunDir.y / sLen, z: sunDir.z / sLen };

  const placeViewer = async (dir: { x: number; y: number; z: number }, distance: number, hideHud = true) => {
    const camState = await page.evaluate(
      ({ dir, distance, hideHud }) => {
        const api = (window as any).__lastLight;
        const view = api.view();
        const sim = api.sim();
        const p = sim.s.players[0];
        const ship = sim.s.adventure.ship;
        const body = api.solarSystem.diamond_dust;
        const dLen = Math.hypot(dir.x, dir.y, dir.z) || 1;
        const nx = dir.x / dLen;
        const ny = dir.y / dLen;
        const nz = dir.z / dLen;
        const px = body.position.x + nx * distance;
        const py = body.position.y + ny * distance;
        const pz = body.position.z + nz * distance;
        const lookX = body.position.x - px;
        const lookY = body.position.y - py;
        const lookZ = body.position.z - pz;
        const yaw = Math.atan2(-lookX, -lookZ);
        const horiz = Math.hypot(lookX, lookZ) || 1e-5;
        const pitch = Math.atan2(lookY, horiz);

        // Keep ship anchored at orbital viewpoint with first-person camera unobstructed by hull/tools.
        Object.assign(ship, {
          x: px,
          y: py,
          z: pz,
          vx: 0,
          vy: 0,
          vz: 0,
          yaw,
          pitch,
          bank: 0,
          grounded: false,
          repaired: true,
          seats: [p.id, "", "", ""],
        });
        Object.assign(p, { seat: 0, x: px, y: py, z: pz, vx: 0, vy: 0, vz: 0, yaw, pitch, planet: body.id });
        api.setViewRotation(yaw, pitch);
        view.thirdPerson = false;
        view.toolScene.visible = false;
        // Force immediate camera sync before measuring
        view.camera.position.set(px, py, pz);
        view.camera.lookAt(body.position.x, body.position.y, body.position.z);
        view.camera.updateMatrixWorld(true);
        if (hideHud) {
          document.querySelectorAll(".hud, #hud, .crosshair, #crosshair, #toast").forEach((el) => {
            (el as HTMLElement).style.opacity = "0";
          });
        }
        return { px, py, pz, distToPlanet: Math.hypot(px - body.position.x, py - body.position.y, pz - body.position.z) };
      },
      { dir, distance, hideHud },
    );
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))))));
    const afterCam = await page.evaluate(() => {
      const api = (window as any).__lastLight;
      const view = api.view();
      const body = api.solarSystem.diamond_dust;
      const c = view.camera.position;
      return {
        x: Math.round(c.x),
        y: Math.round(c.y),
        z: Math.round(c.z),
        distToPlanet: Math.round(Math.hypot(c.x - body.position.x, c.y - body.position.y, c.z - body.position.z)),
      };
    });
    console.log("camera placed:", JSON.stringify({ requested: Math.round(camState.distToPlanet), actual: afterCam }));
  };

  // Sample true linear HDR buffer for a given worldPass (returns luminance quantiles & NaN count).
  const measureHdr = async () =>
    page.evaluate(() => {
      const api = (window as any).__lastLight;
      const view = api.view();
      const renderer = view.renderer;
      const bloom = view.bloom;
      const w = view.composer.readBuffer.width;
      const h = view.composer.readBuffer.height;
      const target = new view.composer.readBuffer.constructor(w, h, { type: view.composer.readBuffer.texture.type });
      const prev = renderer.getRenderTarget();
      renderer.setRenderTarget(target);
      renderer.clear();
      renderer.render(view.scene, view.camera);
      const crop = 384;
      const half = new Uint16Array(crop * crop * 4);
      renderer.readRenderTargetPixels(
        target,
        Math.floor((w - crop) / 2),
        Math.floor((h - crop) / 2),
        crop,
        crop,
        half,
      );
      renderer.setRenderTarget(prev);
      target.dispose();
      const f16 = (bits: number) => {
        const s = (bits >> 15) & 1;
        const e = (bits >> 10) & 31;
        const f = bits & 1023;
        if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
        if (e === 31) return f ? NaN : (s ? -1 : 1) * Infinity;
        return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
      };
      let maxLum = 0;
      let aboveThreshold = 0;
      let nonFinite = 0;
      let nonBlack = 0;
      const lums: number[] = [];
      for (let i = 0; i < half.length; i += 4) {
        const r = f16(half[i]);
        const g = f16(half[i + 1]);
        const b = f16(half[i + 2]);
        if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
          nonFinite++;
          continue;
        }
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        if (lum > 0.01) nonBlack++;
        if (lum > bloom.threshold) aboveThreshold++;
        if (lum > maxLum) maxLum = lum;
        if ((i & 63) === 0) lums.push(lum);
      }
      lums.sort((a, b) => a - b);
      const q = (p: number) => Number((lums[Math.min(lums.length - 1, Math.floor(lums.length * p))] ?? 0).toFixed(3));
      return {
        maxLum: Number(maxLum.toFixed(3)),
        p50: q(0.5),
        p95: q(0.95),
        p99: q(0.99),
        aboveThreshold,
        nonFinite,
        nonBlack,
        threshold: bloom.threshold,
        bloomEnabled: bloom.enabled,
        bloomStrength: bloom.strength,
        bloomRadius: bloom.radius,
      };
    });

  // 1. Sunlit 3/4 orbital view (full sphere + flowing mineral oil + clearcoat Fresnel + HDR bloom glints)
  const sunlitDir = { x: sNorm.x + 0.42, y: sNorm.y + 0.14, z: sNorm.z + 0.34 };
  await placeViewer(sunlitDir, meta!.radius * 2.55);
  await page.waitForTimeout(300);

  const hdrCheck = await measureHdr();
  console.log("diamond_dust orbit HDR stats:", JSON.stringify(hdrCheck));

  // Strict lockstep synchronous Bloom A/B in the SAME JS turn (identical uTime, zero timer drift)
  const bloomDelta = await page.evaluate(() => {
    const view = (window as any).__lastLight.view();
    const gl = view.renderer.getContext();
    const w = gl.drawingBufferWidth;
    const h = gl.drawingBufferHeight;
    const crop = 384;
    const sx = Math.floor((w - crop) / 2);
    const sy = Math.floor((h - crop) / 2);
    const readPatch = () => {
      const buf = new Uint8Array(crop * crop * 4);
      gl.readPixels(sx, sy, crop, crop, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      return buf;
    };
    const prevBloom = view.bloom.enabled;
    const prevTarget = view.renderer.getRenderTarget();
    view.renderer.setRenderTarget(null);
    view.bloom.enabled = true;
    view.composer.render();
    const withBloom = readPatch();
    view.bloom.enabled = false;
    view.composer.render();
    const withoutBloom = readPatch();
    view.bloom.enabled = prevBloom;
    view.composer.render();
    view.renderer.setRenderTarget(prevTarget);

    let brightened = 0;
    let changed = 0;
    let maxLumBoost = 0;
    let sumBoost = 0;
    for (let i = 0; i < withBloom.length; i += 4) {
      const dr = withBloom[i] - withoutBloom[i];
      const dg = withBloom[i + 1] - withoutBloom[i + 1];
      const db = withBloom[i + 2] - withoutBloom[i + 2];
      const lBoost = 0.2126 * dr + 0.7152 * dg + 0.0722 * db;
      if (Math.abs(dr) + Math.abs(dg) + Math.abs(db) >= 4) changed++;
      if (lBoost >= 2) {
        brightened++;
        sumBoost += lBoost;
      }
      if (lBoost > maxLumBoost) maxLumBoost = lBoost;
    }
    return {
      changed,
      brightened,
      maxLumBoost: Number(maxLumBoost.toFixed(2)),
      avgBoost: brightened > 0 ? Number((sumBoost / brightened).toFixed(2)) : 0,
    };
  });
  console.log("diamond_dust lockstep Bloom A/B:", JSON.stringify(bloomDelta));
  expect(bloomDelta.brightened).toBeGreaterThan(200);
  expect(bloomDelta.maxLumBoost).toBeGreaterThan(8);

  const orbitBufT0 = await page.screenshot({ path: testInfo.outputPath("diamond-dust-orbit.png") });
  await page.evaluate(() => {
    const view = (window as any).__lastLight.view();
    view.bloom.enabled = false;
  });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.screenshot({ path: testInfo.outputPath("diamond-dust-orbit-nobloom.png") });
  await page.evaluate(() => {
    const view = (window as any).__lastLight.view();
    view.bloom.enabled = true;
  });

  // Advance animation time and verify mineral swirl & flake twinkle visibly evolve.
  await page.waitForTimeout(2200);
  const orbitBufT2 = await page.screenshot({ path: testInfo.outputPath("diamond-dust-orbit-t2.png") });
  expect(Buffer.compare(orbitBufT0, orbitBufT2)).not.toBe(0);

  // 2. Crescent / grazing view (checks anisotropy clamp + cool fill glints + clearcoat Fresnel rim)
  const crescentDir = { x: 0.92, y: 0.12, z: -0.37 };
  await placeViewer(crescentDir, meta!.radius * 2.25);
  await page.waitForTimeout(250);
  const crescentHdr = await measureHdr();
  console.log("diamond_dust crescent HDR stats:", JSON.stringify(crescentHdr));
  expect(crescentHdr.nonFinite).toBe(0);
  expect(crescentHdr.nonBlack).toBeGreaterThan(2000);
  await page.screenshot({ path: testInfo.outputPath("diamond-dust-crescent.png") });

  // 3. Close orbital / near-surface view (~14 m above sunlit crust; exercises taps=3 SSAA + CDLOD/patch)
  await page.evaluate(
    ({ sNorm }) => {
      const api = (window as any).__lastLight;
      const view = api.view();
      const sim = api.sim();
      const p = sim.s.players[0];
      const body = api.solarSystem.diamond_dust;
      const upX = sNorm.x * 0.6 + 0.4;
      const upY = sNorm.y * 0.6 + 0.65;
      const upZ = sNorm.z * 0.6 + 0.25;
      const uLen = Math.hypot(upX, upY, upZ) || 1;
      const nx = upX / uLen;
      const ny = upY / uLen;
      const nz = upZ / uLen;
      const dist = body.radius + 14;
      const px = body.position.x + nx * dist;
      const py = body.position.y + ny * dist;
      const pz = body.position.z + nz * dist;
      const tx = -nz;
      const ty = 0;
      const tz = nx;
      const tLen = Math.hypot(tx, ty, tz) || 1;
      const lookX = (tx / tLen) * 0.94 - nx * 0.24;
      const lookY = (ty / tLen) * 0.94 - ny * 0.24;
      const lookZ = (tz / tLen) * 0.94 - nz * 0.24;
      const yaw = Math.atan2(-lookX, -lookZ);
      const horiz = Math.hypot(lookX, lookZ) || 1e-5;
      const pitch = Math.atan2(lookY, horiz);

      Object.assign(p, { seat: -1, x: px, y: py, z: pz, vx: 0, vy: 0, vz: 0, yaw, pitch, planet: body.id });
      api.setViewRotation(yaw, pitch);
      view.thirdPerson = false;
      view.toolScene.visible = false;
    },
    { sNorm },
  );
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))))));
  await page.waitForTimeout(350);
  const nearHdr = await measureHdr();
  console.log("diamond_dust near HDR stats:", JSON.stringify(nearHdr));
  expect(nearHdr.nonFinite).toBe(0);
  expect(nearHdr.nonBlack).toBeGreaterThan(2000);
  await page.screenshot({ path: testInfo.outputPath("diamond-dust-near.png") });
  // Verify optical bokeh pass activates near diamond_dust and changes output synchronously
  const nearBokeh = await page.evaluate(() => {
    const view = (window as any).__lastLight.view();
    const gl = view.renderer.getContext();
    const w = gl.drawingBufferWidth;
    const h = gl.drawingBufferHeight;
    const crop = 256;
    const sx = Math.floor((w - crop) / 2);
    const sy = Math.floor(h * 0.15);
    const read = () => {
      const b = new Uint8Array(crop * crop * 4);
      gl.readPixels(sx, sy, crop, crop, gl.RGBA, gl.UNSIGNED_BYTE, b);
      return b;
    };
    const prev = view.diamondDustBokeh.enabled;
    view.diamondDustBokeh.enabled = true;
    view.composer.render();
    const on = read();
    view.diamondDustBokeh.enabled = false;
    view.composer.render();
    const off = read();
    view.diamondDustBokeh.enabled = prev;
    view.composer.render();
    let changed = 0;
    for (let i = 0; i < on.length; i += 4) {
      if (Math.abs(on[i] - off[i]) + Math.abs(on[i + 1] - off[i + 1]) + Math.abs(on[i + 2] - off[i + 2]) >= 4) changed++;
    }
    return { enabled: prev, changed };
  });
  console.log("diamond_dust near Bokeh A/B:", JSON.stringify(nearBokeh));
  expect(nearBokeh.enabled).toBe(true);
  expect(nearBokeh.changed).toBeGreaterThan(500);

  // 3b. Basin regression: camera placed inside nominal radius (496m < 520m) looking up must never blur sky rays
  const basinCheck = await page.evaluate(() => {
    const api = (window as any).__lastLight;
    const view = api.view();
    const body = api.solarSystem.diamond_dust;
    const prevPos = view.camera.position.clone();
    const prevQuat = view.camera.quaternion.clone();
    view.camera.position.set(body.position.x, body.position.y + 496, body.position.z);
    view.camera.lookAt(body.position.x, body.position.y + 1200, body.position.z);
    view.camera.updateMatrixWorld(true);
    view.diamondDustBokeh.updateForPlanet({ center: view.interplanetary.planets.get("diamond_dust").group.position, radius: body.radius, camera: view.camera });
    const enabledLookingUp = view.diamondDustBokeh.enabled;
    // Also force-render once and verify zero pixels in sky center changed when bokeh is toggled
    const gl = view.renderer.getContext();
    const sx = Math.floor(gl.drawingBufferWidth / 2) - 32;
    const sy = Math.floor(gl.drawingBufferHeight / 2) - 32;
    const read = () => {
      const b = new Uint8Array(64 * 64 * 4);
      gl.readPixels(sx, sy, 64, 64, gl.RGBA, gl.UNSIGNED_BYTE, b);
      return b;
    };
    view.diamondDustBokeh.enabled = true;
    view.composer.render();
    const on = read();
    view.diamondDustBokeh.enabled = false;
    view.composer.render();
    const off = read();
    view.diamondDustBokeh.enabled = enabledLookingUp;
    view.camera.position.copy(prevPos);
    view.camera.quaternion.copy(prevQuat);
    view.camera.updateMatrixWorld(true);
    let skyDiff = 0;
    for (let i = 0; i < on.length; i += 4) {
      if (Math.abs(on[i] - off[i]) + Math.abs(on[i + 1] - off[i + 1]) + Math.abs(on[i + 2] - off[i + 2]) >= 4) skyDiff++;
    }
    return { enabledLookingUp, skyDiff };
  });
  console.log("diamond_dust basin sky guard:", JSON.stringify(basinCheck));
  expect(basinCheck.skyDiff).toBe(0);

  // 4. Regression check: verify existing procedural biomes (volcanic, cryo_ice) render finite linear HDR
  const legacyBiomes = await page.evaluate(() => {
    const api = (window as any).__lastLight;
    const view = api.view();
    const renderer = view.renderer;
    const results: Array<{ biome: string; nonFinite: number; maxLum: number; nonBlack: number }> = [];
    const targets = Object.values(api.solarSystem as Record<string, any>).filter(
      (b) => b.procedural && (b.biome === "volcanic" || b.biome === "cryo_ice"),
    );
    const seen = new Set<string>();
    for (const body of targets) {
      if (seen.has(body.biome)) continue;
      seen.add(body.biome);
      const prevPos = view.camera.position.clone();
      const prevQuat = view.camera.quaternion.clone();
      view.camera.position.set(
        body.position.x + body.radius * 1.9,
        body.position.y + body.radius * 0.9,
        body.position.z + body.radius * 1.8,
      );
      view.camera.lookAt(body.position.x, body.position.y, body.position.z);
      view.camera.updateMatrixWorld(true);
      const rt = new view.composer.readBuffer.constructor(128, 128, { type: view.composer.readBuffer.texture.type });
      const prev = renderer.getRenderTarget();
      const entry = view.interplanetary.planets.get(body.id);
      // Isolate entry.surfaceMesh strictly so background stardust/stars/siblings don't confound the 10.0 shader clamp check
      const prevVis: Array<[any, boolean]> = [];
      for (const ch of view.scene.children) {
        if (ch !== view.interplanetary.systemGroup) {
          prevVis.push([ch, ch.visible]);
          ch.visible = false;
        }
      }
      if (view.interplanetary.systemGroup) {
        for (const ch of view.interplanetary.systemGroup.children) {
          if (ch !== entry?.group) {
            prevVis.push([ch, ch.visible]);
            ch.visible = false;
          }
        }
      }
      if (entry?.group) {
        for (const ch of entry.group.children) {
          if (ch !== entry.surfaceMesh) {
            prevVis.push([ch, ch.visible]);
            ch.visible = false;
          }
        }
      }
      renderer.setRenderTarget(rt);
      renderer.clear();
      renderer.render(view.scene, view.camera);
      for (const [ch, vis] of prevVis) ch.visible = vis;
      const half = new Uint16Array(128 * 128 * 4);
      renderer.readRenderTargetPixels(rt, 0, 0, 128, 128, half);
      renderer.setRenderTarget(prev);
      rt.dispose();
      view.camera.position.copy(prevPos);
      view.camera.quaternion.copy(prevQuat);
      view.camera.updateMatrixWorld(true);
      const f16 = (bits: number) => {
        const s = (bits >> 15) & 1;
        const e = (bits >> 10) & 31;
        const f = bits & 1023;
        if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
        if (e === 31) return f ? NaN : (s ? -1 : 1) * Infinity;
        return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
      };
      let nonFinite = 0;
      let maxLum = 0;
      let maxPx = { x: -1, y: -1, r: 0, g: 0, b: 0 };
      let nonBlack = 0;
      for (let i = 0; i < half.length; i += 4) {
        const r = f16(half[i]);
        const g = f16(half[i + 1]);
        const b = f16(half[i + 2]);
        if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
          nonFinite++;
          continue;
        }
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        if (lum > 0.01) nonBlack++;
        if (lum > maxLum) {
          maxLum = lum;
          const idx = i / 4;
          maxPx = {
            x: idx % 128,
            y: Math.floor(idx / 128),
            r: Number(r.toFixed(3)),
            g: Number(g.toFixed(3)),
            b: Number(b.toFixed(3)),
          };
        }
      }
      results.push({ biome: body.biome, nonFinite, maxLum: Number(maxLum.toFixed(3)), nonBlack, maxPx } as any);
    }
    return results;
  });
  console.log("legacy biome HDR check:", JSON.stringify(legacyBiomes));
  expect(legacyBiomes.length).toBeGreaterThanOrEqual(2);
  for (const r of legacyBiomes) {
    expect(r.nonFinite).toBe(0);
    expect(r.maxLum).toBeLessThanOrEqual(10.5);
  }

  // Confirm HDR glint integrity, dynamic range contrast (dark velvet base vs bright HDR sparks), and zero errors.
  expect(hdrCheck.nonFinite).toBe(0);
  expect(hdrCheck.nonBlack).toBeGreaterThan(2000);
  expect(hdrCheck.maxLum).toBeGreaterThan(hdrCheck.threshold);
  expect(hdrCheck.aboveThreshold).toBeGreaterThan(0);
  expect(hdrCheck.maxLum / Math.max(hdrCheck.p50, 0.01)).toBeGreaterThan(8.0);
  expect(errors).toEqual([]);
});

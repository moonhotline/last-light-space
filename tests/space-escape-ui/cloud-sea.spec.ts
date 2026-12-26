import { test, expect } from "@playwright/test";

test("cloud_sea planet renders seamless 3D domain-warped cloud sea with linear HDR gilded bloom", async ({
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

  // Confirm hero cloud_sea body, biome 10 shader, upper cloud deck, and seed-switch persistence.
  const meta = await page.evaluate(() => {
    const api = (window as any).__lastLight;
    const view = api.view();
    const body = api.solarSystem.cloud_sea;
    if (!body) return null;
    const entry = view.interplanetary.planets.get("cloud_sea");
    const biomeUniform = entry?.surfaceMesh?.material?.uniforms?.biome?.value;
    const hasUpperDeck = Boolean(entry?.cloudMesh);
    const hasRayleigh = Boolean(entry?.rayleighMesh);
    const hasAtmosphere = Boolean(entry?.atmosphereMesh);
    const hasLandmark = Boolean(entry?.group?.getObjectByName("landmark-gilded-eye-storm"));
    view.interplanetary.syncCosmosSeed(4096);
    const e4096 = view.interplanetary.planets.get("cloud_sea");
    const after4096 = Boolean(
      e4096 &&
      api.solarSystem.cloud_sea &&
      e4096.cloudMesh &&
      e4096.group.getObjectByName("landmark-gilded-eye-storm"),
    );
    view.interplanetary.syncCosmosSeed(2026);
    const eRestore = view.interplanetary.planets.get("cloud_sea");
    const afterRestore = Boolean(
      eRestore &&
      api.solarSystem.cloud_sea &&
      eRestore.cloudMesh &&
      eRestore.group.getObjectByName("landmark-gilded-eye-storm"),
    );
    return {
      biome: body.biome,
      radius: body.radius,
      hasClouds: Boolean(body.hasClouds),
      biomeUniform,
      hasUpperDeck,
      hasRayleigh,
      hasAtmosphere,
      hasLandmark,
      after4096,
      afterRestore,
    };
  });

  expect(meta).not.toBeNull();
  expect(meta!.biome).toBe("cloud_sea");
  expect(meta!.biomeUniform).toBe(10);
  expect(meta!.hasClouds).toBe(true);
  expect(meta!.hasUpperDeck).toBe(true);
  expect(meta!.hasRayleigh).toBe(false);
  expect(meta!.hasAtmosphere).toBe(true);
  expect(meta!.hasLandmark).toBe(true);
  expect(meta!.after4096).toBe(true);
  expect(meta!.afterRestore).toBe(true);

  const sunDir = { x: -0.65, y: 0.35, z: -0.58 };
  const sLen = Math.hypot(sunDir.x, sunDir.y, sunDir.z);
  const sNorm = { x: sunDir.x / sLen, y: sunDir.y / sLen, z: sunDir.z / sLen };

  const placeViewer = async (dir: { x: number; y: number; z: number }, distance: number, hideHud = true) => {
    await page.evaluate(
      ({ dir, distance, hideHud }) => {
        const api = (window as any).__lastLight;
        const view = api.view();
        const sim = api.sim();
        const p = sim.s.players[0];
        const ship = sim.s.adventure.ship;
        const body = api.solarSystem.cloud_sea;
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
        view.camera.position.set(px, py, pz);
        view.camera.lookAt(body.position.x, body.position.y, body.position.z);
        view.camera.updateMatrixWorld(true);
        if (hideHud) {
          document.querySelectorAll(".hud, #hud, .crosshair, #crosshair, #toast").forEach((el) => {
            (el as HTMLElement).style.opacity = "0";
          });
        }
      },
      { dir, distance, hideHud },
    );
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))))),
    );
  };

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
      };
    });

  // 1. Sunlit 3/4 orbital view (Emerald Jade & Pearl Cloud Sea + gilded kintsugi contours + upper cirrus deck)
  const sunlitDir = { x: sNorm.x + 0.42, y: sNorm.y + 0.16, z: sNorm.z + 0.34 };
  await placeViewer(sunlitDir, meta!.radius * 2.55);
  await page.waitForTimeout(300);

  const orbitHdr = await measureHdr();
  console.log("cloud_sea orbit HDR stats:", JSON.stringify(orbitHdr));

  // Lockstep synchronous Bloom A/B in the same JS turn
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
    let maxLumBoost = 0;
    for (let i = 0; i < withBloom.length; i += 4) {
      const lBoost =
        0.2126 * (withBloom[i] - withoutBloom[i]) +
        0.7152 * (withBloom[i + 1] - withoutBloom[i + 1]) +
        0.0722 * (withBloom[i + 2] - withoutBloom[i + 2]);
      if (lBoost >= 2) brightened++;
      if (lBoost > maxLumBoost) maxLumBoost = lBoost;
    }
    return { brightened, maxLumBoost: Number(maxLumBoost.toFixed(2)) };
  });
  console.log("cloud_sea lockstep Bloom A/B:", JSON.stringify(bloomDelta));

  const orbitBufT0 = await page.screenshot({ path: testInfo.outputPath("cloud-sea-orbit.png") });
  await page.evaluate(() => {
    const view = (window as any).__lastLight.view();
    view.bloom.enabled = false;
  });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.screenshot({ path: testInfo.outputPath("cloud-sea-orbit-nobloom.png") });
  await page.evaluate(() => {
    const view = (window as any).__lastLight.view();
    view.bloom.enabled = true;
  });

  // Advance animation time and confirm domain-warped clouds & counter-rotating upper deck evolve visibly
  await page.waitForTimeout(2200);
  const orbitBufT2 = await page.screenshot({ path: testInfo.outputPath("cloud-sea-orbit-t2.png") });
  expect(Buffer.compare(orbitBufT0, orbitBufT2)).not.toBe(0);

  // 1b. Pure Obsidian Crimson-Gold palette A/B check (uCloudSeaPaletteMix = 1.0 vs 0.16 Jade)
  const meanCenterRb = async () =>
    page.evaluate(() => {
      const view = (window as any).__lastLight.view();
      const gl = view.renderer.getContext();
      const crop = 256;
      const sx = Math.floor((gl.drawingBufferWidth - crop) / 2);
      const sy = Math.floor((gl.drawingBufferHeight - crop) / 2);
      const buf = new Uint8Array(crop * crop * 4);
      view.composer.render();
      gl.readPixels(sx, sy, crop, crop, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      let r = 0;
      let b = 0;
      const n = crop * crop;
      for (let i = 0; i < buf.length; i += 4) {
        r += buf[i];
        b += buf[i + 2];
      }
      return { r: Number((r / n).toFixed(2)), b: Number((b / n).toFixed(2)) };
    });
  const jadeRb = await meanCenterRb();
  await page.evaluate(() => {
    const entry = (window as any).__lastLight.view().interplanetary.planets.get("cloud_sea");
    entry.surfaceMesh.material.uniforms.uCloudSeaPaletteMix.value = 1.0;
  });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const obsRb = await meanCenterRb();
  console.log("cloud_sea palette R/B shift:", JSON.stringify({ jadeRb, obsRb }));
  expect(obsRb.r - obsRb.b).toBeGreaterThan(jadeRb.r - jadeRb.b + 25);
  await page.screenshot({ path: testInfo.outputPath("cloud-sea-obsidian-gold.png") });
  await page.evaluate(() => {
    const entry = (window as any).__lastLight.view().interplanetary.planets.get("cloud_sea");
    entry.surfaceMesh.material.uniforms.uCloudSeaPaletteMix.value = 0.16;
  });

  // 1c. Direct Gilded Eye landmark view (verifies feathered swirl, zero NaN & live animation)
  const eyeLat = (22 * Math.PI) / 180;
  const eyeLon = (-34 * Math.PI) / 180;
  const eyeDir = {
    x: Math.cos(eyeLat) * Math.sin(eyeLon),
    y: Math.sin(eyeLat),
    z: Math.cos(eyeLat) * Math.cos(eyeLon),
  };
  await placeViewer(eyeDir, meta!.radius * 1.95);
  await page.waitForTimeout(250);
  const eyeHdr = await measureHdr();
  console.log("cloud_sea gilded-eye HDR stats:", JSON.stringify(eyeHdr));
  expect(eyeHdr.nonFinite).toBe(0);
  expect(eyeHdr.nonBlack).toBeGreaterThan(2000);
  const eyeT0 = await page.screenshot({ path: testInfo.outputPath("cloud-sea-eye.png") });
  await page.waitForTimeout(1600);
  const eyeT1 = await page.screenshot();
  expect(Buffer.compare(eyeT0, eyeT1)).not.toBe(0);

  // 2. Crescent / twilight view (backlit silver-gold scattering limb + nebula canyon glow)
  const crescentDir = { x: 0.90, y: 0.14, z: -0.41 };
  await placeViewer(crescentDir, meta!.radius * 2.35);
  await page.waitForTimeout(250);
  const crescentHdr = await measureHdr();
  console.log("cloud_sea crescent HDR stats:", JSON.stringify(crescentHdr));
  expect(crescentHdr.nonFinite).toBe(0);
  expect(crescentHdr.nonBlack).toBeGreaterThan(2000);
  await page.screenshot({ path: testInfo.outputPath("cloud-sea-crescent.png") });

  // 3. Close orbital / near-cloud-deck skim (~78 m above base radius, showing parallax & micro-relief)
  const nearDir = { x: sNorm.x * 0.55 + 0.45, y: sNorm.y * 0.55 + 0.52, z: sNorm.z * 0.55 + 0.28 };
  await page.evaluate(
    ({ nearDir }) => {
      const api = (window as any).__lastLight;
      const view = api.view();
      const sim = api.sim();
      const p = sim.s.players[0];
      const ship = sim.s.adventure.ship;
      const body = api.solarSystem.cloud_sea;
      const dLen = Math.hypot(nearDir.x, nearDir.y, nearDir.z) || 1;
      const nx = nearDir.x / dLen;
      const ny = nearDir.y / dLen;
      const nz = nearDir.z / dLen;
      const dist = body.radius + 78;
      const px = body.position.x + nx * dist;
      const py = body.position.y + ny * dist;
      const pz = body.position.z + nz * dist;
      const tx = -nz;
      const tz = nx;
      const tLen = Math.hypot(tx, tz) || 1;
      const lookX = (tx / tLen) * 0.86 - nx * 0.46;
      const lookY = -ny * 0.46;
      const lookZ = (tz / tLen) * 0.86 - nz * 0.46;
      const yaw = Math.atan2(-lookX, -lookZ);
      const horiz = Math.hypot(lookX, lookZ) || 1e-5;
      const pitch = Math.atan2(lookY, horiz);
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
    },
    { nearDir },
  );
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))))),
  );
  await page.waitForTimeout(300);
  const nearHdr = await measureHdr();
  console.log("cloud_sea near HDR stats:", JSON.stringify(nearHdr));
  expect(nearHdr.nonFinite).toBe(0);
  expect(nearHdr.nonBlack).toBeGreaterThan(2000);
  await page.screenshot({ path: testInfo.outputPath("cloud-sea-near.png") });

  // Assertions: clean linear HDR with golden peaks exceeding UnrealBloomPass threshold
  expect(orbitHdr.nonFinite).toBe(0);
  expect(orbitHdr.nonBlack).toBeGreaterThan(2000);
  expect(orbitHdr.maxLum).toBeGreaterThan(orbitHdr.threshold);
  expect(orbitHdr.aboveThreshold).toBeGreaterThan(0);
  expect(bloomDelta.brightened).toBeGreaterThan(150);
  expect(bloomDelta.maxLumBoost).toBeGreaterThan(6);
  expect(errors).toEqual([]);
});

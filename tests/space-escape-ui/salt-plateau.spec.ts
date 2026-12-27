import { test, expect } from "@playwright/test";

test.use({ video: "off", trace: "off" });

test("salt_plateau planet renders mean-normalized CC0 terrain, wet saline shorelines, and beacon wind ribbons", async ({
  page,
}, testInfo) => {
  test.setTimeout(180000);
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    console.log("PAGEERROR:", error.message);
    errors.push(error.message);
  });
  page.on("console", (message) => {
    if (message.type() === "error" || message.text().includes("THREE.WebGLProgram")) {
      console.log(`CONSOLE[${message.type()}]:`, message.text().slice(0, 600));
    }
    if (message.type() === "error") errors.push(message.text());
  });

  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#world")).toHaveAttribute("data-ready", "true", { timeout: 30000 });
  await page.locator("#launch").click();
  await expect(page.locator("body")).toHaveAttribute("data-phase", "active");

  // Give browser texture loader a moment to hydrate CC0 maps & beacon.glb
  await page.waitForTimeout(600);

  const meta = await page.evaluate(() => {
    const api = (window as any).__lastLight;
    const view = api.view();
    const body = api.solarSystem.salt_plateau;
    if (!body) return null;
    const entry = view.interplanetary.planets.get("salt_plateau");
    const mat = entry?.surfaceMesh?.material;
    const biomeUniform = mat?.uniforms?.biome?.value;
    const groundTex = mat?.uniforms?.uSaltGroundTex?.value;
    const rockTex = mat?.uniforms?.uSaltRockTex?.value;
    const lakeMesh = entry?.group?.getObjectByName("salt_plateau-saline-lakes");
    const passMarker = entry?.group?.getObjectByName("landmark-saline-survey-pass");
    const basinMarker = entry?.group?.getObjectByName("landmark-alkali-basin-north");

    // Pick an actual wet-to-dry shoreline normal directly from baked aDepth attribute
    const depthAttr = lakeMesh?.geometry?.getAttribute("aDepth");
    const posAttr = lakeMesh?.geometry?.getAttribute("position");
    let shoreDir = { x: 0, y: 0.7, z: 0.7 };
    let wetVerts = 0;
    let dryVerts = 0;
    if (depthAttr && posAttr) {
      let bestScore = Infinity;
      for (let i = 0; i < depthAttr.count; i++) {
        const d = depthAttr.getX(i);
        if (d > 0) wetVerts++;
        else dryVerts++;
        if (d > 0.3 && d < 3.5) {
          const px = posAttr.getX(i);
          const py = posAttr.getY(i);
          const pz = posAttr.getZ(i);
          const len = Math.hypot(px, py, pz) || 1;
          const ny = py / len;
          // Prefer sunlit equatorial-mid-latitude shoreline
          const score = Math.abs(ny - 0.35) + Math.abs(px / len + 0.5) * 0.4;
          if (score < bestScore) {
            bestScore = score;
            shoreDir = { x: px / len, y: py / len, z: pz / len };
          }
        }
      }
    }

    // Verify seed-switch persistence
    view.interplanetary.syncCosmosSeed(4096);
    const e4096 = view.interplanetary.planets.get("salt_plateau");
    const after4096 = Boolean(
      e4096 &&
        api.solarSystem.salt_plateau &&
        e4096.group.getObjectByName("salt_plateau-saline-lakes") &&
        e4096.group.getObjectByName("landmark-saline-survey-pass"),
    );
    view.interplanetary.syncCosmosSeed(2026);
    const eRestore = view.interplanetary.planets.get("salt_plateau");
    const afterRestore = Boolean(
      eRestore &&
        api.solarSystem.salt_plateau &&
        eRestore.group.getObjectByName("salt_plateau-saline-lakes") &&
        eRestore.group.getObjectByName("landmark-saline-survey-pass"),
    );

    const hasBeaconGlb = Boolean(
      passMarker?.getObjectByName("survey-beacon-glb-saline-survey-pass"),
    );

    return {
      biome: body.biome,
      radius: body.radius,
      biomeUniform,
      groundW: groundTex?.image?.width ?? 0,
      rockW: rockTex?.image?.width ?? 0,
      hasLakeMesh: Boolean(lakeMesh),
      hasPassMarker: Boolean(passMarker),
      hasBasinMarker: Boolean(basinMarker),
      passChildren: passMarker?.children?.length ?? 0,
      hasBeaconGlb,
      wetVerts,
      dryVerts,
      shoreDir,
      after4096,
      afterRestore,
    };
  });

  console.log("salt_plateau meta:", JSON.stringify(meta));
  expect(meta).not.toBeNull();
  expect(meta!.biome).toBe("salt_plateau");
  expect(meta!.biomeUniform).toBe(12);
  expect(meta!.hasLakeMesh).toBe(true);
  expect(meta!.hasPassMarker).toBe(true);
  expect(meta!.hasBasinMarker).toBe(true);
  expect(meta!.passChildren).toBeGreaterThanOrEqual(3);
  expect(meta!.hasBeaconGlb).toBe(true);
  expect(meta!.wetVerts).toBeGreaterThan(100);
  expect(meta!.dryVerts).toBeGreaterThan(100);
  expect(meta!.groundW).toBeGreaterThanOrEqual(512);
  expect(meta!.rockW).toBeGreaterThanOrEqual(512);
  expect(meta!.after4096).toBe(true);
  expect(meta!.afterRestore).toBe(true);

  const sunDir = { x: -0.65, y: 0.35, z: -0.58 };
  const sLen = Math.hypot(sunDir.x, sunDir.y, sunDir.z);
  const sNorm = { x: sunDir.x / sLen, y: sunDir.y / sLen, z: sunDir.z / sLen };

  const placeViewer = async (
    dir: { x: number; y: number; z: number },
    distance: number,
    lookTargetOffset?: { x: number; y: number; z: number },
    hideHud = true,
  ) => {
    await page.evaluate(
      ({ dir, distance, lookTargetOffset, hideHud }) => {
        const api = (window as any).__lastLight;
        const view = api.view();
        const sim = api.sim();
        const p = sim.s.players[0];
        const ship = sim.s.adventure.ship;
        const body = api.solarSystem.salt_plateau;
        const dLen = Math.hypot(dir.x, dir.y, dir.z) || 1;
        const nx = dir.x / dLen;
        const ny = dir.y / dLen;
        const nz = dir.z / dLen;
        const px = body.position.x + nx * distance;
        const py = body.position.y + ny * distance;
        const pz = body.position.z + nz * distance;
        const tx = body.position.x + (lookTargetOffset?.x ?? 0);
        const ty = body.position.y + (lookTargetOffset?.y ?? 0);
        const tz = body.position.z + (lookTargetOffset?.z ?? 0);
        const lookX = tx - px;
        const lookY = ty - py;
        const lookZ = tz - pz;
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
        Object.assign(p, {
          seat: 0,
          x: px,
          y: py,
          z: pz,
          vx: 0,
          vy: 0,
          vz: 0,
          yaw,
          pitch,
          planet: body.id,
        });
        api.setViewRotation(yaw, pitch);
        view.thirdPerson = false;
        view.toolScene.visible = false;
        view.camera.position.set(px, py, pz);
        view.camera.lookAt(tx, ty, tz);
        view.camera.updateMatrixWorld(true);
        if (hideHud) {
          document.querySelectorAll(".hud, #hud, .crosshair, #crosshair, #toast").forEach((el) => {
            (el as HTMLElement).style.opacity = "0";
          });
        }
      },
      { dir, distance, lookTargetOffset, hideHud },
    );
    await page.evaluate(
      () =>
        new Promise((r) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))),
          ),
        ),
    );
  };

  const measureHdr = async () =>
    page.evaluate(() => {
      const api = (window as any).__lastLight;
      const view = api.view();
      const renderer = view.renderer;
      const w = view.composer.readBuffer.width;
      const h = view.composer.readBuffer.height;
      const target = new view.composer.readBuffer.constructor(w, h, {
        type: view.composer.readBuffer.texture.type,
      });
      const prev = renderer.getRenderTarget();
      renderer.setRenderTarget(target);
      renderer.clear();
      renderer.render(view.scene, view.camera);
      const crop = 192;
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
      let nonFinite = 0;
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
        if (lum > maxLum) maxLum = lum;
      }
      return { maxLum: Number(maxLum.toFixed(3)), nonFinite, nonBlack };
    });

  // 1. Sunlit 3/4 orbital view showing saline lake basins, salt rims, sedimentary cliffs & track corridor
  const sunlitDir = { x: sNorm.x + 0.35, y: sNorm.y + 0.24, z: sNorm.z + 0.32 };
  await placeViewer(sunlitDir, meta!.radius * 2.55);
  await page.waitForTimeout(150);
  const orbitHdr = await measureHdr();
  console.log("salt_plateau orbit HDR:", JSON.stringify(orbitHdr));
  expect(orbitHdr.nonFinite).toBe(0);
  expect(orbitHdr.nonBlack).toBeGreaterThan(2000);
  await page.screenshot({ path: testInfo.outputPath("salt-plateau-orbit.png") });

  // 2. Low-altitude shoreline skim view showing wet sand darkening, alkali white rim & rippled lake
  const sh = meta!.shoreDir;
  const shoreCamDir = { x: sh.x + 0.14, y: sh.y + 0.08, z: sh.z + 0.14 };
  await placeViewer(shoreCamDir, meta!.radius + 115, {
    x: sh.x * meta!.radius,
    y: sh.y * meta!.radius,
    z: sh.z * meta!.radius,
  });
  await page.waitForTimeout(150);
  const shoreHdr = await measureHdr();
  console.log("salt_plateau shoreline HDR:", JSON.stringify(shoreHdr));
  expect(shoreHdr.nonFinite).toBe(0);
  expect(shoreHdr.nonBlack).toBeGreaterThan(2000);
  const shoreT0 = await page.screenshot({ path: testInfo.outputPath("salt-plateau-shore.png"), animations: "disabled" });
  // Advance simulation directly inside a couple rAF ticks instead of stalling on long waitForTimeout
  await page.evaluate(() => {
    const view = (window as any).__lastLight.view();
    view.interplanetary.step(1.2, { x: -3400, y: 2300 + 620, z: 1400, planet: "salt_plateau" });
  });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const shoreT1 = await page.screenshot({ animations: "disabled" });
  expect(Buffer.compare(shoreT0, shoreT1)).not.toBe(0);

  // 3. Sci-fi survey beacon + animated wind-survey ribbons close-up using cameraOverride (ship parked high out of lens)
  const passLat = (24 * Math.PI) / 180;
  const passLon = (-126 * Math.PI) / 180;
  const passDir = {
    x: Math.cos(passLat) * Math.sin(passLon),
    y: Math.sin(passLat),
    z: Math.cos(passLat) * Math.cos(passLon),
  };
  await page.evaluate(
    ({ passDir }) => {
      const api = (window as any).__lastLight;
      const view = api.view();
      const sim = api.sim();
      const p = sim.s.players[0];
      const ship = sim.s.adventure.ship;
      const body = api.solarSystem.salt_plateau;
      const marker = view.interplanetary.planets
        .get("salt_plateau")
        ?.group?.getObjectByName("landmark-saline-survey-pass");
      const mPos = marker
        ? {
            x: body.position.x + marker.position.x,
            y: body.position.y + marker.position.y,
            z: body.position.z + marker.position.z,
          }
        : {
            x: body.position.x + passDir.x * (body.radius + 10),
            y: body.position.y + passDir.y * (body.radius + 10),
            z: body.position.z + passDir.z * (body.radius + 10),
          };
      // Build local tangent frame at the dry shoreline overlook so beacon + ribbons sit centered
      const up = passDir;
      const tx = -up.z;
      const tz = up.x;
      const tLen = Math.hypot(tx, tz) || 1;
      const eX = tx / tLen;
      const eZ = tz / tLen;
      const nX = up.y * eZ;
      const nY = up.z * eX - up.x * eZ;
      const nZ = -up.y * eX;

      const camPos = {
        x: mPos.x + eX * 16 + nX * 24 + up.x * 10.5,
        y: mPos.y + nY * 24 + up.y * 10.5,
        z: mPos.z + eZ * 16 + nZ * 24 + up.z * 10.5,
      };
      const tgtPos = {
        x: mPos.x + up.x * 6.0 + eX * 1.5,
        y: mPos.y + up.y * 6.0,
        z: mPos.z + up.z * 6.0 + eZ * 1.5,
      };

      // Park ship 180m overhead so CDLOD stays active without the hull blocking the close-up lens
      const shipPark = {
        x: mPos.x + up.x * 180,
        y: mPos.y + up.y * 180,
        z: mPos.z + up.z * 180,
      };
      Object.assign(ship, {
        x: shipPark.x,
        y: shipPark.y,
        z: shipPark.z,
        vx: 0,
        vy: 0,
        vz: 0,
        grounded: false,
        repaired: true,
        seats: [p.id, "", "", ""],
      });
      Object.assign(p, {
        seat: 0,
        x: shipPark.x,
        y: shipPark.y,
        z: shipPark.z,
        vx: 0,
        vy: 0,
        vz: 0,
        planet: body.id,
      });
      view.thirdPerson = false;
      view.toolScene.visible = false;
      const V = view.camera.position.constructor;
      view.camera.up.set(up.x, up.y, up.z);
      view.cameraOverride = {
        position: new V(camPos.x, camPos.y, camPos.z),
        lookAt: new V(tgtPos.x, tgtPos.y, tgtPos.z),
      };
      view.camera.position.set(camPos.x, camPos.y, camPos.z);
      view.camera.lookAt(tgtPos.x, tgtPos.y, tgtPos.z);
      view.camera.updateMatrixWorld(true);
      view.interplanetary.step(0.6, { x: camPos.x, y: camPos.y, z: camPos.z, planet: body.id });
    },
    { passDir },
  );
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
  );
  const markerDiag = await page.evaluate(() => {
    const view = (window as any).__lastLight.view();
    const api = (window as any).__lastLight;
    const body = api.solarSystem.salt_plateau;
    const marker = view.interplanetary.planets
      .get("salt_plateau")
      ?.group?.getObjectByName("landmark-saline-survey-pass");
    return {
      camPos: view.camera.position.toArray().map((n: number) => +n.toFixed(2)),
      camUp: view.camera.up.toArray().map((n: number) => +n.toFixed(3)),
      override: view.cameraOverride
        ? {
            pos: view.cameraOverride.position.toArray().map((n: number) => +n.toFixed(2)),
            lookAt: view.cameraOverride.lookAt.toArray().map((n: number) => +n.toFixed(2)),
          }
        : null,
      markerWorld: marker
        ? [
            +(body.position.x + marker.position.x).toFixed(2),
            +(body.position.y + marker.position.y).toFixed(2),
            +(body.position.z + marker.position.z).toFixed(2),
          ]
        : null,
      markerChildren: marker?.children?.map((c: any) => c.name) ?? [],
      cameraNear: view.camera.near,
      cameraFar: view.camera.far,
      shipPos: [api.sim().s.adventure.ship.x, api.sim().s.adventure.ship.y, api.sim().s.adventure.ship.z].map((n: number) => +n.toFixed(2)),
    };
  });
  console.log("markerDiag:", JSON.stringify(markerDiag));
  await page.screenshot({ path: testInfo.outputPath("salt-plateau-survey-marker.png"), animations: "disabled" });
  const markerHdr = await measureHdr();
  console.log("salt_plateau survey-marker HDR:", JSON.stringify(markerHdr));
  expect(markerHdr.nonFinite).toBe(0);
  expect(markerHdr.nonBlack).toBeGreaterThan(1500);
  await page.evaluate(() => {
    const view = (window as any).__lastLight.view();
    view.cameraOverride = null;
  });

  expect(errors).toEqual([]);
});

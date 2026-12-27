import { test, expect } from "@playwright/test";

test.use({ video: "off" });

test("World tech E2E: ecology shade field, road earthworks/beacons, CDLOD morphing, EZ-Tree impostor atlas, and ground-wake sweep", async ({
  page,
}, testInfo) => {
  test.setTimeout(90000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });

  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#world")).toHaveAttribute("data-ready", "true", {
    timeout: 25000,
  });

  await page.locator("#launch").click();
  await expect(page.locator("body")).toHaveAttribute("data-phase", "active");

  await expect
    .poll(() => page.evaluate(() => (window as any).__lastLight.rendering().frames))
    .toBeGreaterThan(8);

  // Wait for lazy EZ-Tree generation + GPU orthographic impostor atlas baking
  await expect
    .poll(() => page.evaluate(() => (window as any).__lastLight.view().treeForest.getStats().initialized), {
      timeout: 25000,
    })
    .toBe(true);

  await page.evaluate(() => (window as any).__lastLight.atmosphere.applyPreset("sunny_valley"));

  // Helper waits for real animation frames and verifies the captured WebGL frame is non-black
  const snap = async (filename: string, preCapture?: () => void) => {
    const startFrames = await page.evaluate(() => (window as any).__lastLight.rendering().frames);
    await expect
      .poll(() => page.evaluate(() => (window as any).__lastLight.rendering().frames), {
        timeout: 15000,
      })
      .toBeGreaterThan(startFrames + 6);

    const meanLum = await page.evaluate((fnStr) => {
      const view = (window as any).__lastLight.view();
      if (fnStr) new Function("view", fnStr)(view);
      view.composer.render(0);
      const gl = view.renderer.getContext() as WebGL2RenderingContext;
      const w = view.renderer.domElement.width;
      const h = view.renderer.domElement.height;
      const buf = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      let sum = 0;
      let count = 0;
      for (let i = 0; i < buf.length; i += 64) {
        sum += buf[i] * 0.299 + buf[i + 1] * 0.587 + buf[i + 2] * 0.114;
        count++;
      }
      return count > 0 ? sum / count : 0;
    }, preCapture ? `(${preCapture.toString()})(view)` : "");
    expect(meanLum, `${filename} must not be black (meanLum=${meanLum.toFixed(2)})`).toBeGreaterThan(8);
    await page.screenshot({ path: testInfo.outputPath(filename) });
  };

  // 1. Living World valley road earthworks, roadside fixtures, corridor keepout & EZ-Tree valley stand
  // Angle looks northwest away from the harsh western sun glare so road flagstones, berm, bridge & pines read crisply
  await page.evaluate(() => {
    const view = (window as any).__lastLight.view();
    const V = view.camera.position.constructor;
    view.cameraOverride = {
      position: new V(18, 22, 326),
      lookAt: new V(0, 14, 294),
    };
  });
  await page.waitForTimeout(450);

  const lwStats = await page.evaluate(() => (window as any).__lastLight.livingWorld.stats());
  expect(lwStats.earthworkCutFillCells).toBeGreaterThan(20);
  expect(lwStats.roadsideFixtures).toBeGreaterThanOrEqual(4);
  expect(lwStats.floraInstances).toBeGreaterThan(0);

  const corridorCheck = await page.evaluate(() => {
    const lw = (window as any).__lastLight.view().livingWorld;
    const mid = lw.getRoadMidpoint();
    const flora = lw.floraInstances ?? [];
    let insideRoad = 0;
    for (const f of flora) {
      if (lw.sampleCorridorClearance(f.x, f.z) < 0) insideRoad++;
    }
    return { midClearance: lw.sampleCorridorClearance(mid.x, mid.z), insideRoad };
  });
  expect(corridorCheck.midClearance).toBeLessThan(0);
  expect(corridorCheck.insideRoad).toBe(0);
  await snap("world-tech-road-valley.png");

  // 2. Echo Grove EZ-Tree branching canopies + crown AO + near shadow centre
  const forestStats = await page.evaluate(() => {
    const view = (window as any).__lastLight.view();
    return view.treeForest.getStats();
  });
  expect(forestStats.initialized).toBe(true);
  expect(forestStats.atlasBakedCount).toBe(2);
  expect(forestStats.totalTrees).toBeGreaterThan(15);

  await page.evaluate(() => {
    const view = (window as any).__lastLight.view();
    const V = view.camera.position.constructor;
    const firstTree = view.treeForest.instances[0];
    view.cameraOverride = {
      position: new V(firstTree.x + 28, firstTree.y + 12, firstTree.z + 28),
      lookAt: new V(firstTree.x, firstTree.y + 6, firstTree.z),
    };
  });
  await page.waitForTimeout(450);
  await snap("world-tech-ez-tree-grove.png");

  // 3. Impostor LOD partitioning when looking back across the valley from > 150 m away
  await page.evaluate(() => {
    const view = (window as any).__lastLight.view();
    const V = view.camera.position.constructor;
    view.cameraOverride = {
      position: new V(220, 95, 420),
      lookAt: new V(0, 16, 300),
    };
  });
  await page.waitForTimeout(350);
  const farForestStats = await page.evaluate(() => (window as any).__lastLight.view().treeForest.getStats());
  expect(farForestStats.impostorTrees).toBeGreaterThan(0);

  // 4. Ground-wake InstancedMesh low-pass debris launch (capture right over the wake zone, same-frame sand wake)
  await page.evaluate(() => {
    const view = (window as any).__lastLight.view();
    const V = view.camera.position.constructor;
    view.cameraOverride = {
      position: new V(14, 20, 322),
      lookAt: new V(2, 13, 298),
    };
  });
  const wakeStats = await page.evaluate(() => {
    const view = (window as any).__lastLight.view();
    const mid = view.livingWorld.getRoadMidpoint();
    view.groundWake.update({
      dt: 0.016,
      time: 1.0,
      focusPos: mid,
      windX: 3.5,
      windZ: 1.2,
      material: "sand",
      active: true,
      sampleGroundY: (x: number, z: number) => view.livingWorld.sampleSurfaceKind(x, z).gradedHeight,
      shipPos: { x: mid.x, y: mid.y + 4, z: mid.z },
      shipVel: { x: 26, y: 0, z: 0 },
      shipAlt: 4,
    });
    return view.groundWake.getStats();
  });
  expect(wakeStats.airborneCount).toBeGreaterThan(10);
  expect(wakeStats.activeMaterial).toBe("sand");
  await snap("world-tech-ground-wake.png", () => {
    // Re-apply sand wake right before the synchronous capture so scene tick doesn't revert palette to snow
    const view = (window as any).__lastLight.view();
    const mid = view.livingWorld.getRoadMidpoint();
    view.groundWake.update({
      dt: 0.016,
      time: 1.2,
      focusPos: mid,
      windX: 3.5,
      windZ: 1.2,
      material: "sand",
      active: true,
      sampleGroundY: (x: number, z: number) => view.livingWorld.sampleSurfaceKind(x, z).gradedHeight,
      shipPos: { x: mid.x, y: mid.y + 4, z: mid.z },
      shipVel: { x: 26, y: 0, z: 0 },
      shipAlt: 4,
    });
  });

  // 5. Spherical CDLOD vertex morph attributes + shader define active during exoplanet dive
  await page.evaluate(() => {
    const ll = (window as any).__lastLight;
    const view = ll.view();
    const V = view.camera.position.constructor;
    const exo = Object.values(ll.solarSystem).find((b: any) => b.procedural) as any;
    view.cameraOverride = {
      position: new V(exo.position.x, exo.position.y + exo.radius + 95, exo.position.z),
      lookAt: new V(exo.position.x + 120, exo.position.y + exo.radius, exo.position.z + 120),
    };
  });
  await expect
    .poll(() => page.evaluate(() => (window as any).__lastLight.cdlod.stats().visibleNodes), {
      timeout: 15000,
    })
    .toBeGreaterThanOrEqual(4);

  const morphInfo = await page.evaluate(() => {
    const view = (window as any).__lastLight.view();
    const group = view.interplanetary.sphericalCdlod.group;
    const visible = group.children.filter((c: any) => c.visible && c.isMesh);
    const first = visible[0];
    return {
      visibleCount: visible.length,
      hasMorphDelta: Boolean(first?.geometry?.getAttribute("aMorphDelta")),
      hasMorphMeta: Boolean(first?.geometry?.getAttribute("aMorphMeta")),
      morphDefine: first?.material?.defines?.USE_CDLOD_MORPH ?? 0,
      stats: view.interplanetary.sphericalCdlod.getStats(),
    };
  });
  expect(morphInfo.visibleCount).toBeGreaterThanOrEqual(4);
  expect(morphInfo.hasMorphDelta).toBe(true);
  expect(morphInfo.hasMorphMeta).toBe(true);
  expect(morphInfo.morphDefine).toBe(1);
  expect(morphInfo.stats.backend).toBe("cpp-wasm");
  await snap("world-tech-cdlod-morph.png");

  expect(errors, `Unexpected console/page errors: ${errors.join("\n")}`).toEqual([]);
});

import { test, expect } from "@playwright/test";

test.use({ video: "off" });

test("Slices A-D E2E: Atmosphere Director, Houdini SDF roads/colonies, Opus audio, and live C++20 WASM kernel", async ({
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
  await expect(page.locator(".atmosphere-director-panel")).toBeVisible();

  // Wait for initial frames to render cleanly
  await expect
    .poll(() => page.evaluate(() => (window as any).__lastLight.rendering().frames))
    .toBeGreaterThan(8);

  // Expand the top-right Atmosphere & Weather Director panel
  await page.locator(".atmosphere-director-panel .adp-header").click();
  await expect(page.locator(".atmosphere-director-panel .adp-body")).toBeVisible();

  // Frame a cinematic wide-angle horizon vista across valley river, bridge, waterfall, campfires & sky
  await page.evaluate(() => {
    const view = (window as any).__lastLight.view();
    const THREE_VEC = view.camera.position.constructor;
    view.cameraOverride = {
      position: new THREE_VEC(-18, 23, 326),
      lookAt: new THREE_VEC(16, 17, 294),
    };
  });

  // 1. Slice A: Sunny Valley preset
  await page.evaluate(() => (window as any).__lastLight.atmosphere.applyPreset("sunny_valley"));
  await page.waitForTimeout(350);
  const sunnyEval = await page.evaluate(() => (window as any).__lastLight.atmosphere.evaluated());
  expect(sunnyEval.nightFactor).toBeLessThan(0.15);
  expect(sunnyEval.sunIntensity).toBeGreaterThan(2.0);
  await page.screenshot({ path: testInfo.outputPath("aaa-sunny-valley.png") });

  // 2. Slice B: Houdini SDF road auto-rerouting + Flora colony propagation
  const beforeStats = await page.evaluate(() => (window as any).__lastLight.livingWorld.stats());
  expect(beforeStats.bridgeSpans).toBeGreaterThanOrEqual(1);
  expect(beforeStats.floraInstances).toBeGreaterThan(0);
  expect(beforeStats.microFaunaCount).toBeGreaterThanOrEqual(32);

  const rerouteSol = await page.evaluate(() =>
    (window as any).__lastLight.livingWorld.placeTreeAndReroute(),
  );
  expect(rerouteSol.reroutedAroundIds.length).toBeGreaterThanOrEqual(1);

  const newFloraTotal = await page.evaluate(() =>
    (window as any).__lastLight.livingWorld.plantColony(6, 304),
  );
  expect(newFloraTotal).toBeGreaterThan(beforeStats.floraInstances);

  // 3. Slice A: Winter Harbor preset (snow accumulation + blizzard)
  await page.evaluate(() => (window as any).__lastLight.atmosphere.applyPreset("winter_harbor"));
  await page.waitForTimeout(350);
  const winterEval = await page.evaluate(() => (window as any).__lastLight.atmosphere.evaluated());
  expect(winterEval.snowCover).toBeGreaterThan(0.6);
  await page.screenshot({ path: testInfo.outputPath("aaa-winter-harbor.png") });

  // 4. Slice A: Midnight Campfire preset (warm 2700K lamps + deep twilight indigo)
  await page.evaluate(() =>
    (window as any).__lastLight.atmosphere.applyPreset("midnight_campfire"),
  );
  await page.waitForTimeout(350);
  const nightEval = await page.evaluate(() => (window as any).__lastLight.atmosphere.evaluated());
  expect(nightEval.nightFactor).toBeGreaterThan(0.8);
  expect(nightEval.nightLampIntensity).toBeGreaterThan(0.8);
  await page.screenshot({ path: testInfo.outputPath("aaa-midnight-campfire.png") });

  // 5. Slice D: Live browser C++20 WASM SIMD compute kernel execution
  const wasmBench = await page.evaluate(() => (window as any).__lastLight.wasmBenchmark());
  expect(wasmBench.backend).toBe("cpp-wasm");
  expect(wasmBench.patchVertices).toBe(33 * 33);
  expect(wasmBench.erodedVolume).toBeGreaterThan(0);

  // 6. Stage 2 (PR #65): Seamless orbit-to-surface spherical quadtree CDLOD driven by world_kernel.wasm
  await page.evaluate(() => {
    const ll = (window as any).__lastLight;
    const view = ll.view();
    const THREE_VEC = view.camera.position.constructor;
    const exo = Object.values(ll.solarSystem).find((b: any) => b.procedural) as any;
    view.cameraOverride = {
      position: new THREE_VEC(exo.position.x, exo.position.y + exo.radius + 950, exo.position.z),
      lookAt: new THREE_VEC(exo.position.x, exo.position.y, exo.position.z),
    };
  });
  await expect
    .poll(() => page.evaluate(() => (window as any).__lastLight.cdlod.stats().active))
    .toBe(true);

  // Dive seamlessly down to 25m above the exoplanet crust and verify max quadtree subdivision
  await page.evaluate(() => {
    const ll = (window as any).__lastLight;
    const view = ll.view();
    const THREE_VEC = view.camera.position.constructor;
    const exo = Object.values(ll.solarSystem).find((b: any) => b.procedural) as any;
    view.cameraOverride = {
      position: new THREE_VEC(exo.position.x, exo.position.y + exo.radius + 25, exo.position.z),
      lookAt: new THREE_VEC(exo.position.x + 80, exo.position.y + exo.radius, exo.position.z + 80),
    };
  });
  await expect
    .poll(() => page.evaluate(() => (window as any).__lastLight.cdlod.stats().maxLevel), {
      timeout: 15000,
    })
    .toBeGreaterThanOrEqual(4);
  const cdlodStats = await page.evaluate(() => (window as any).__lastLight.cdlod.stats());
  expect(cdlodStats.backend).toBe("cpp-wasm");
  expect(cdlodStats.visibleNodes).toBeGreaterThanOrEqual(4);
  expect(cdlodStats.maxLevel).toBeGreaterThanOrEqual(4);

  // Verify snapshot still works with preserveDrawingBuffer: false
  const photo = await page.evaluate(() => (window as any).__lastLight.view().takeSnapshot());
  expect(typeof photo).toBe("string");
  expect(photo.startsWith("data:image/png;base64,")).toBe(true);

  expect(errors, `Unexpected console/page errors: ${errors.join("\n")}`).toEqual([]);
});

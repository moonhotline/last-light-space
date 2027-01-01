// End-to-end hardware WebGPU verification for LAST LIGHT planet-core:
// 1. Boots directly over Ringed Kepler-07 with original Leonxlnx/GSAP UI (#ll-title)
// 2. Verifies upstream #hero-splash/#hero-overlay are suppressed, 0 orbital ports, 0 rover assets, 0 Halcyon assets
// 3. Verifies high-scale LAST LIGHT planets (Kepler-07 ringed, Emerald Nova, Salt Plateau, Diamond Dust, Mars, Venus, Saturn ringed)
// 4. Launches via #ll-launch-btn into live orbital flight with PEREGRINE-07 PBR
// 5. Verifies Ship Radio (KeyN) with original LAST LIGHT Opus tracks & 0 ID3 range fetches
// 6. Lands on Kepler-07 meadow, verifies 6 local 1K KTX2 PBR textures + PMREM reflections, Tab does NOT open wrist map,
//    and #walk-hud has zero wrist-map or rover-call prompts.

import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchTestBrowser } from './test-renderer.js';
import { startServer } from './server.js';

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const OUT_DIR = join(REPO_ROOT, 'test-results', 'planet-core');
await mkdir(OUT_DIR, { recursive: true });

let server;
let browser;

const errors = [];
const failed404s = [];
const id3RangeRequests = [];
const externalAssetRequests = [];
const halcyonAssetRequests = [];
const roverAssetRequests = [];

try {
  const started = await startServer(0);
  server = started.server;
  browser = await launchTestBrowser();
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });

  page.on('pageerror', (err) => errors.push(`pageerror: ${String(err)}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });
  page.on('response', (res) => {
    if (res.status() === 404) failed404s.push(res.url());
  });
  page.on('request', (req) => {
    const url = req.url();
    if (url.includes('dp-assets.eray.top')) externalAssetRequests.push(url);
    if (url.includes('/assets/halcyon/') || url.includes('/assets/props/halcyon/')) halcyonAssetRequests.push(url);
    if (url.includes('/assets/rover/')) roverAssetRequests.push(url);
    const range = req.headers().range || '';
    if (url.includes('/assets/audio/') && range.includes('327679')) {
      id3RangeRequests.push({ url, range });
    }
  });

  const url = `http://127.0.0.1:${started.port}/?quality=balanced&post=1&vclouds=1&farflora=1`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });

  // 0. Frame-0 check: zero black-screen HUD leak during cold WebGPU boot
  const frame0 = await page.evaluate(() => {
    const boot = document.getElementById('ll-boot');
    const hud = document.getElementById('ship-hud-stage');
    const hudStyle = hud ? getComputedStyle(hud) : null;
    return {
      heroActive: document.body.classList.contains('hero-active'),
      bootVisible: Boolean(boot && getComputedStyle(boot).display !== 'none'),
      hudHidden: !hudStyle || hudStyle.visibility === 'hidden' || hudStyle.opacity === '0' || hudStyle.display === 'none',
    };
  });
  assert.equal(frame0.heroActive, true, 'body must have hero-active at frame 0');
  assert.equal(frame0.bootVisible, true, '#ll-boot must be mounted and visible at frame 0');
  assert.equal(frame0.hudHidden, true, '#ship-hud-stage must stay hidden during boot');

  await page.waitForFunction('window.NMS?.booted === true', null, { timeout: 180000 });

  // 1. Original 3-Perspective LAST LIGHT Title UI over live Ringed Kepler-07
  await page.waitForFunction(() => {
    const title = document.querySelector('#ll-title');
    const boot = document.querySelector('#ll-boot');
    return title && !title.classList.contains('is-hidden') && boot?.classList.contains('is-gone');
  }, null, { timeout: 15000 });
  await page.waitForTimeout(900);

  // Exercise the 3 live camera perspectives (01 -> 02 -> 03 -> 01) on Kepler-07
  const camPos01 = await page.evaluate(() => window.NMS?._internals?.nav?.pos?.toArray?.() || []);
  await page.click('.ll-shot-btn[data-shot="terminator-arc"]');
  await page.waitForTimeout(1150);
  const camPos02 = await page.evaluate(() => window.NMS?._internals?.nav?.pos?.toArray?.() || []);
  await page.click('.ll-shot-btn[data-shot="low-orbit"]');
  await page.waitForTimeout(1150);
  const camPos03 = await page.evaluate(() => window.NMS?._internals?.nav?.pos?.toArray?.() || []);
  await page.click('.ll-shot-btn[data-shot="ring-horizon"]');
  await page.waitForTimeout(1150);

  const dist = (a, b) => Math.hypot((a[0] || 0) - (b[0] || 0), (a[1] || 0) - (b[1] || 0), (a[2] || 0) - (b[2] || 0));
  assert.ok(dist(camPos01, camPos02) > 50000, '02 晨昏极光带 must move live WebGPU camera');
  assert.ok(dist(camPos02, camPos03) > 50000, '03 近地低轨俯瞰 must move live WebGPU camera');

  // Exercise GSAP world selector to Saturn and back to Kepler-07
  await page.click('.ll-world-row[data-body-id="planet-6"]');
  await page.waitForTimeout(350);
  const saturnTelemetry = await page.locator('#ll-footer-telemetry').textContent();
  await page.click('.ll-world-row[data-body-id="planet-0"]');
  await page.waitForTimeout(450);

  const titleState = await page.evaluate(() => {
    const system = window.NMS?._internals?.universe?.system;
    while (system && !system.built) system.buildNext();
    const planets = (system?.planets || []).map((p) => ({
      bodyId: p.bodyId,
      properName: p.properName,
      radiusM: Math.round(p.R),
      hasRing: Boolean(p.ring),
    }));
    const legacyHeroDisplay = getComputedStyle(document.querySelector('#hero-overlay')).display;
    const legacySplashDisplay = getComputedStyle(document.querySelector('#hero-splash')).display;
    return {
      title: document.title,
      systemName: system?.name || '',
      wordmark: document.querySelector('#ll-title .ll-wordmark')?.textContent?.trim(),
      shotButtons: [...document.querySelectorAll('.ll-shot-btn')].map((el) => el.dataset.shot),
      worldRows: [...document.querySelectorAll('.ll-world-row')].map((el) => el.dataset.bodyId),
      footerTelemetry: document.querySelector('#ll-footer-telemetry')?.textContent?.trim(),
      shipLabel: document.querySelector('#ll-ship-name')?.textContent?.trim(),
      hasCoopJumpBtn: Boolean(document.querySelector('#ll-coop-btn')),
      creditHref: document.querySelector('#ll-upstream-credit')?.getAttribute('href'),
      creditText: document.querySelector('#ll-upstream-credit')?.textContent?.trim(),
      legacyHeroDisplay,
      legacySplashDisplay,
      portsCount: system?.ports?.length ?? -1,
      hasHomePort: Boolean(system?.homePort),
      planets,
      backend: window.NMS?.stats?.()?.rendererBackend,
      state: window.NMS?.state,
    };
  });
  await page.screenshot({ path: join(OUT_DIR, '01-title-orbit.png') });

  assert.equal(titleState.backend, 'webgpu', `expected webgpu backend, got ${titleState.backend}`);
  assert.equal(titleState.systemName, '余晖星系', `expected home system 余晖星系, got ${titleState.systemName}`);
  assert.equal(titleState.wordmark, 'LAST LIGHT', 'original wordmark must read LAST LIGHT');
  assert.deepEqual(titleState.shotButtons, ['ring-horizon', 'terminator-arc', 'low-orbit'], 'all 3 original title perspectives must be present');
  assert.equal(titleState.legacyHeroDisplay, 'none', 'upstream #hero-overlay must be hidden');
  assert.equal(titleState.legacySplashDisplay, 'none', 'upstream #hero-splash must be hidden');
  assert.equal(titleState.portsCount, 0, 'orbital ports must be excluded');
  assert.equal(titleState.hasHomePort, false, 'homePort must be null');
  assert.equal(titleState.worldRows.length, 7, 'all 7 LAST LIGHT worlds must be listed');
  assert.ok(titleState.footerTelemetry?.includes('KEPLER-07') && titleState.footerTelemetry?.includes('2,500 KM') && titleState.footerTelemetry?.includes('RINGED'), `Kepler telemetry mismatch: ${titleState.footerTelemetry}`);
  assert.ok(saturnTelemetry?.includes('SATURN') && saturnTelemetry?.includes('54,000 KM') && saturnTelemetry?.includes('RINGED'), `Saturn telemetry mismatch: ${saturnTelemetry}`);
  assert.equal(titleState.shipLabel, 'PEREGRINE-07', 'active ship must be LAST LIGHT PEREGRINE-07');
  assert.equal(titleState.hasCoopJumpBtn, true, 'dynamic cross-project jump button must be present');
  assert.equal(titleState.creditHref, 'https://github.com/Eray114514/Deep-Space', 'upstream attribution link required');
  assert.ok(titleState.creditText?.includes('Deep Space'), 'visible Deep Space attribution required');

  const kepler = titleState.planets.find((p) => p.bodyId === 'planet-0');
  const saturn = titleState.planets.find((p) => p.bodyId === 'planet-6');
  assert.equal(kepler?.properName, '开普勒-07', 'planet-0 must be high-scale Kepler-07');
  assert.equal(kepler?.hasRing, true, 'Kepler-07 must render WebGPU planetary rings');
  assert.equal(saturn?.properName, '土星', 'planet-6 must be high-scale Saturn');
  assert.equal(saturn?.hasRing, true, 'Saturn must render WebGPU planetary rings');

  // 2. Launch via #ll-launch-btn -> orbital pull-back -> free flight in space (never hangar)
  const statesSeen = new Set();
  await page.click('#ll-launch-btn');
  await page.waitForFunction(() => !document.body.classList.contains('hero-active'), null, { timeout: 30000 });
  await page.waitForTimeout(1600);

  const flightState = await page.evaluate(() => ({
    state: window.NMS?.state,
    heroActive: document.body.classList.contains('hero-active'),
    titleHidden: document.querySelector('#ll-title')?.classList.contains('is-hidden'),
    alt: window.NMS?.stats?.()?.alt,
    planetChunks: window.NMS?._planet?.(0)?.lod?.countChunks?.() ?? 0,
  }));
  statesSeen.add(flightState.state);
  await page.screenshot({ path: join(OUT_DIR, '02-orbit-flight.png') });

  assert.equal(flightState.state, 'space', `expected space state after orbital pull-back, got ${flightState.state}`);
  assert.equal(flightState.heroActive, false, 'hero-active class must be cleared');
  assert.equal(flightState.titleHidden, true, '#ll-title must be hidden after launch');
  assert.ok(!statesSeen.has('hangar'), 'port-free opening must never enter hangar state');

  // 2b. Verify non-homeworld launch from #ll-title (Saturn planet-6):
  //     must teleport to Saturn outside its outer ring disk and clear ship.introOffset.
  await page.evaluate(() => {
    window.NMS?._internals?.ship?.introOffset?.set(110, -62, 48);
    window.NMS?.lastLightUi?.showTitleAgain?.();
  });
  await page.waitForFunction(() => !document.querySelector('#ll-title')?.classList.contains('is-hidden'), null, { timeout: 5000 });
  await page.click('.ll-world-row[data-body-id="planet-6"]');
  await page.waitForTimeout(200);
  await page.click('#ll-launch-btn');
  await page.waitForFunction(() => !document.body.classList.contains('hero-active'), null, { timeout: 10000 });
  await page.waitForTimeout(500);

  const saturnLaunchState = await page.evaluate(() => {
    const internals = window.NMS?._internals;
    const focus = internals?.spaceCtl?.focus;
    const saturn = internals?.universe?.system?.planets?.find((p) => p.bodyId === 'planet-6');
    const distFromCenter = saturn ? internals.nav.pos.distanceTo(saturn.posUniv) : 0;
    const ratio = saturn ? distFromCenter / saturn.R : 0;
    const introOffsetLen = internals?.ship?.introOffset?.length?.() ?? -1;
    return {
      focusBodyId: focus?.bodyId || null,
      focusName: focus?.properName || null,
      distRatio: Number(ratio.toFixed(3)),
      introOffsetLen,
    };
  });

  assert.equal(saturnLaunchState.focusBodyId, 'planet-6', `expected Saturn planet-6 focus, got ${saturnLaunchState.focusBodyId}`);
  assert.equal(saturnLaunchState.focusName, '土星', `expected 土星 focus, got ${saturnLaunchState.focusName}`);
  assert.equal(saturnLaunchState.introOffsetLen, 0, `ship.introOffset must reset to 0 on non-homeworld launch, got ${saturnLaunchState.introOffsetLen}`);
  assert.ok(saturnLaunchState.distRatio > 2.5, `Saturn launch must clear outer ring (2.42R), got ${saturnLaunchState.distRatio}R`);

  // Return to Kepler-07 orbit for Ship Radio + surface landing checks
  await page.evaluate(() => window.NMS.teleport(0, 0.72));
  await page.waitForTimeout(400);

  // 3. Ship Radio verification in space flight (original LAST LIGHT Opus tracks, zero ID3 fetches)
  await page.keyboard.press('KeyN');
  await page.waitForFunction(() => window.NMS?.radio?.isOpen?.(), null, { timeout: 5000 });
  await page.waitForFunction(() => document.querySelectorAll('#ship-radio-panel .radio-track-row').length === 4, null, { timeout: 5000 });
  await page.click('#ship-radio-panel .radio-track-row[data-track-id="ll-orbit"]');
  await page.waitForFunction(() => window.NMS?.radio?.state?.()?.powerOn && window.NMS?.radio?.state?.()?.currentId === 'll-orbit', null, { timeout: 5000 });
  await page.click('#ship-radio-panel .radio-track-row[data-track-id="ll-planet-awake"]');
  await page.waitForFunction(() => window.NMS?.radio?.state?.()?.currentId === 'll-planet-awake', null, { timeout: 5000 });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);

  const radioState = await page.evaluate(() => ({
    open: window.NMS?.radio?.isOpen?.(),
    pauseHidden: document.getElementById('pause-overlay')?.classList.contains('hidden'),
    currentId: window.NMS?.radio?.state?.()?.currentId,
    bgmOverride: window.NMS?.radio?.bgmState?.()?.externalOverride,
  }));

  assert.equal(radioState.open, false, 'Escape closes radio drawer');
  assert.equal(radioState.pauseHidden, true, 'Escape closing radio does not open pause menu');
  assert.equal(radioState.currentId, 'll-planet-awake', 'active radio track matches selection');
  assert.equal(radioState.bgmOverride, true, 'radio playback overrides scene BGM');
  assert.equal(id3RangeRequests.length, 0, `zero ID3 range fetches on Opus tracks (${id3RangeRequests.length})`);

  // 4. Seamless landing onto procedural Kepler-07 meadow; verify PBR, reflections, and ZERO wrist/rover UI
  await page.evaluate(() => window.NMS.land(0, 0, 'meadow'));
  await page.waitForFunction(() => window.NMS?.state === 'walk', null, { timeout: 30000 });
  await page.waitForFunction(() => {
    const stats = window.NMS?.stats?.();
    const rad = window.NMS?._internals?.sceneRadiance;
    return (stats?.surfaceMaterials?.ready ?? 0) === 6
      && Boolean(rad?.enabled && rad?.spaceEnvironment && rad?.outdoorEnvironment);
  }, null, { timeout: 25000 });
  await page.waitForTimeout(1600);

  // Confirm Tab does NOT activate wrist map on foot
  await page.keyboard.press('Tab');
  await page.waitForTimeout(250);

  const walkState = await page.evaluate(() => {
    const stats = window.NMS?.stats?.();
    const rad = window.NMS?._internals?.sceneRadiance;
    const walkHudText = document.getElementById('walk-hud')?.textContent?.trim() || '';
    return {
      state: window.NMS?.state,
      planetChunks: window.NMS?._planet?.(0)?.lod?.countChunks?.() ?? 0,
      alt: stats?.alt,
      surfaceMaterials: stats?.surfaceMaterials,
      terrainScans: stats?.terrainScans,
      wristUp: document.body.classList.contains('wrist-up'),
      roverPresent: Boolean(window.NMS?.rover),
      walkHudText,
      reflections: {
        enabled: Boolean(rad?.enabled),
        hasSpaceEnv: Boolean(rad?.spaceEnvironment),
        hasOutdoorEnv: Boolean(rad?.outdoorEnvironment),
        envIntensity: rad?.environmentIntensity ?? null,
      },
    };
  });
  await page.waitForTimeout(2000);
  await page.screenshot({ path: join(OUT_DIR, '03-planet-surface.png'), timeout: 60000, animations: 'disabled' });

  assert.equal(walkState.state, 'walk', `expected walk state after landing, got ${walkState.state}`);
  assert.ok(walkState.planetChunks > 0, `expected active terrain chunks on surface, got ${walkState.planetChunks}`);
  assert.equal(walkState.surfaceMaterials?.ready, 6, 'all 6 local 1K KTX2 PBR surface textures must load');
  assert.equal(walkState.reflections.enabled, true, 'SceneRadianceState PBR reflection probes must be enabled');
  assert.equal(walkState.reflections.hasSpaceEnv, true, 'space PMREM reflection environment must be active');
  assert.equal(walkState.reflections.hasOutdoorEnv, true, 'outdoor PMREM reflection environment must be active');
  assert.equal(walkState.wristUp, false, 'wrist map must stay permanently disabled');
  assert.equal(walkState.roverPresent, false, 'rover motorPool must stay permanently disabled');
  assert.ok(!walkState.walkHudText.includes('手环'), `walk HUD must not show wrist map prompt: ${walkState.walkHudText}`);
  assert.ok(!walkState.walkHudText.includes('全地形车'), `walk HUD must not show rover call prompt: ${walkState.walkHudText}`);

  // 5. Verify LAST LIGHT own-ship PBR, WFC outpost solver, ZzFX audio, and cross-project bridge
  const integrationState = await page.evaluate(() => {
    const ll = window.NMS?.lastLight;
    const shipPbr = ll?.getShipPbrSummary?.();
    const outpostA = ll?.getWfcOutpost?.('LAST-LIGHT-TEST');
    const outpostB = ll?.getWfcOutpost?.('LAST-LIGHT-TEST');
    return {
      shipPbr,
      wfcDeterministic: JSON.stringify(outpostA?.cells) === JSON.stringify(outpostB?.cells),
      wfcValid: Boolean(outpostA?.valid && outpostA?.cells?.length === 25),
      wfcCounts: outpostA?.counts,
      zzfxSamples: ll?.testZzfxBuffer?.() ?? 0,
      bridgeState: ll?.getBridgeState?.(),
    };
  });

  assert.equal(integrationState.shipPbr?.callsign, 'PEREGRINE-07', 'ship must be PEREGRINE-07');
  assert.equal(integrationState.shipPbr?.assetUrl, '/shared-assets/models/fighter/scene.gltf', 'ship must load from shared space-escape assets');
  assert.ok(integrationState.shipPbr?.mapsWithAlbedo > 0, 'PEREGRINE-07 must retain PBR albedo maps');
  assert.ok(integrationState.shipPbr?.mapsWithNormal > 0, 'PEREGRINE-07 must retain PBR normal maps');
  assert.ok(integrationState.shipPbr?.mapsWithMR > 0, 'PEREGRINE-07 must retain PBR metallicRoughness maps');
  assert.equal(integrationState.wfcValid, true, 'WFC outpost generator must produce a valid 5x5 grid');
  assert.equal(integrationState.wfcDeterministic, true, 'WFC outpost generator must be seed-deterministic');
  assert.ok(integrationState.zzfxSamples > 1000, 'ZzFX procedural SFX synthesizer must generate valid PCM samples');

  // 6. Zero errors, zero 404s, zero rover/Halcyon/external CDN requests
  assert.deepEqual(roverAssetRequests, [], `rover assets must never be requested: ${roverAssetRequests.join(', ')}`);
  assert.deepEqual(halcyonAssetRequests, [], `author Halcyon ship assets must never be requested: ${halcyonAssetRequests.join(', ')}`);
  assert.deepEqual(externalAssetRequests, [], `unexpected external CDN requests: ${externalAssetRequests.join(', ')}`);
  assert.deepEqual(failed404s, [], `unexpected 404 responses: ${failed404s.join(', ')}`);
  assert.deepEqual(errors, [], `unexpected page/console errors: ${errors.join(' | ')}`);

  const report = {
    titleState,
    saturnTelemetry,
    flightState,
    saturnLaunchState,
    walkState,
    radioState,
    integrationState,
    roverAssetRequests,
    halcyonAssetRequests,
    externalAssetRequests,
    failed404s,
    errors,
  };
  await writeFile(join(OUT_DIR, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log('PASS: planet-core WebGPU orbit-to-surface E2E');
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser?.close();
  server?.close();
}

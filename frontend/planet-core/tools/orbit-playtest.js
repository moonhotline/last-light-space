// End-to-end hardware WebGPU verification for port-free LAST LIGHT planet-core:
// 1. Boots directly over the live procedural home planet (0 orbital ports, 0 404s, 0 console/page errors)
// 2. Verifies LAST LIGHT branding and visible Deep Space / Eray114514 attribution on the title screen
// 3. Clicks Start and verifies orbital pull-back finishes in live space flight (never enters hangar)
// 4. Seamlessly lands on planet 0 and verifies on-foot walk state with active terrain chunks
// 5. Opens Ship Radio (KeyN), plays ll-orbit, switches to ll-planet-awake, closes via Escape with 0 ID3 fetches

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
    const range = req.headers().range || '';
    if (url.includes('/assets/audio/') && range.includes('327679')) {
      id3RangeRequests.push({ url, range });
    }
  });

  const url = `http://127.0.0.1:${started.port}/?quality=balanced&post=1&vclouds=1&farflora=1`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction('window.NMS?.booted === true', null, { timeout: 180000 });

  // 1. Title screen over live procedural home planet (no orbital ports)
  await page.click('#hero-splash');
  await page.waitForFunction(() => {
    const hero = document.querySelector('#hero-overlay');
    const start = document.querySelector('#hero-start-btn');
    return hero && start && !hero.classList.contains('hidden') && !start.disabled;
  }, null, { timeout: 10000 });
  await page.waitForTimeout(800);

  const titleState = await page.evaluate(() => ({
    title: document.title,
    heroSeed: document.querySelector('#hero-seed')?.textContent?.trim(),
    heroShipLabel: document.querySelector('#hero-ship-name')?.textContent?.trim(),
    hasCoopJumpBtn: Boolean(document.querySelector('#hero-coop-btn')),
    repoHref: document.querySelector('#hero-overlay .hero-repo')?.getAttribute('href'),
    repoText: document.querySelector('#hero-overlay .hero-repo')?.textContent?.trim(),
    heroPortHidden: document.querySelector('#hero-dossier .hero-port')?.hidden ?? true,
    portsCount: window.NMS?._internals?.universe?.system?.ports?.length ?? -1,
    hasHomePort: Boolean(window.NMS?._internals?.universe?.system?.homePort),
    backend: window.NMS?.stats?.()?.rendererBackend,
    state: window.NMS?.state,
  }));
  await page.screenshot({ path: join(OUT_DIR, '01-title-orbit.png') });

  assert.equal(titleState.backend, 'webgpu', `expected webgpu backend, got ${titleState.backend}`);
  assert.equal(titleState.portsCount, 0, 'orbital ports must be excluded');
  assert.equal(titleState.hasHomePort, false, 'homePort must be null');
  assert.equal(titleState.heroPortHidden, true, 'orbital port badge must stay hidden');
  assert.equal(titleState.heroSeed, 'LAST LIGHT', 'title universe badge must read LAST LIGHT');
  assert.equal(titleState.heroShipLabel, 'PEREGRINE-07', 'active ship must be LAST LIGHT PEREGRINE-07');
  assert.equal(titleState.hasCoopJumpBtn, true, 'dynamic cross-project jump button must be present');
  assert.equal(titleState.repoHref, 'https://github.com/Eray114514/Deep-Space', 'upstream attribution link required');
  assert.ok(titleState.repoText?.includes('Deep Space'), 'visible Deep Space attribution required');

  // 2. Launch from title -> orbital pull-back -> free flight in space (never hangar)
  const statesSeen = new Set();
  await page.click('#hero-start-btn');
  await page.waitForFunction(() => !document.body.classList.contains('hero-active'), null, { timeout: 30000 });
  await page.waitForTimeout(1600);

  const flightState = await page.evaluate(() => ({
    state: window.NMS?.state,
    heroActive: document.body.classList.contains('hero-active'),
    alt: window.NMS?.stats?.()?.alt,
    planetChunks: window.NMS?._planet?.(0)?.lod?.countChunks?.() ?? 0,
  }));
  statesSeen.add(flightState.state);
  await page.screenshot({ path: join(OUT_DIR, '02-orbit-flight.png') });

  assert.equal(flightState.state, 'space', `expected space state after orbital pull-back, got ${flightState.state}`);
  assert.equal(flightState.heroActive, false, 'hero overlay must be dismissed');
  assert.ok(!statesSeen.has('hangar'), 'port-free opening must never enter hangar state');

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

  // 4. Seamless landing onto procedural planet 0 meadow with PBR textures & reflections
  await page.evaluate(() => window.NMS.land(0, 0, 'meadow'));
  await page.waitForFunction(() => window.NMS?.state === 'walk', null, { timeout: 30000 });
  await page.waitForFunction(() => {
    const stats = window.NMS?.stats?.();
    const rad = window.NMS?._internals?.sceneRadiance;
    return (stats?.surfaceMaterials?.ready ?? 0) === 6
      && Boolean(rad?.enabled && rad?.spaceEnvironment && rad?.outdoorEnvironment);
  }, null, { timeout: 25000 });
  await page.waitForTimeout(1800);

  const walkState = await page.evaluate(() => {
    const stats = window.NMS?.stats?.();
    const rad = window.NMS?._internals?.sceneRadiance;
    return {
      state: window.NMS?.state,
      planetChunks: window.NMS?._planet?.(0)?.lod?.countChunks?.() ?? 0,
      alt: stats?.alt,
      surfaceMaterials: stats?.surfaceMaterials,
      terrainScans: stats?.terrainScans,
      reflections: {
        enabled: Boolean(rad?.enabled),
        hasSpaceEnv: Boolean(rad?.spaceEnvironment),
        hasOutdoorEnv: Boolean(rad?.outdoorEnvironment),
        envIntensity: rad?.environmentIntensity ?? null,
      },
    };
  });
  await page.waitForTimeout(2500);
  await page.screenshot({ path: join(OUT_DIR, '03-planet-surface.png'), timeout: 60000, animations: 'disabled' });

  assert.equal(walkState.state, 'walk', `expected walk state after landing, got ${walkState.state}`);
  assert.ok(walkState.planetChunks > 0, `expected active terrain chunks on surface, got ${walkState.planetChunks}`);
  assert.equal(walkState.surfaceMaterials?.ready, 6, 'all 6 local 1K KTX2 PBR surface textures must load');
  assert.equal(walkState.reflections.enabled, true, 'SceneRadianceState PBR reflection probes must be enabled');
  assert.equal(walkState.reflections.hasSpaceEnv, true, 'space PMREM reflection environment must be active');
  assert.equal(walkState.reflections.hasOutdoorEnv, true, 'outdoor PMREM reflection environment must be active');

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

  // 6. Zero errors, zero 404s, zero author Halcyon requests, and zero external upstream CDN requests
  assert.deepEqual(halcyonAssetRequests, [], `author Halcyon ship assets must never be requested: ${halcyonAssetRequests.join(', ')}`);
  assert.deepEqual(externalAssetRequests, [], `unexpected external CDN requests: ${externalAssetRequests.join(', ')}`);
  assert.deepEqual(failed404s, [], `unexpected 404 responses: ${failed404s.join(', ')}`);
  assert.deepEqual(errors, [], `unexpected page/console errors: ${errors.join(' | ')}`);

  const report = { titleState, flightState, walkState, radioState, integrationState, halcyonAssetRequests, externalAssetRequests, failed404s, errors };
  await writeFile(join(OUT_DIR, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log('PASS: planet-core WebGPU orbit-to-surface E2E');
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser?.close();
  server?.close();
}

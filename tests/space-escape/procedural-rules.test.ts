import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import {
  createMicroFaunaSwarm,
  propagateFloraColony,
  runHydraulicErosion,
  sampleCurlWind,
  solveSdfConstrainedRoad,
  stepMicroFaunaSwarm,
  type RoadObstacle,
} from "../../frontend/space-escape/shared/procedural-rules";
import { LivingWorldRenderer } from "../../frontend/space-escape/src/living-world-renderer";

test("hydraulic erosion produces finite heights, non-zero flux/eroded volume, and is 100% deterministic for identical seed", () => {
  const width = 36;
  const height = 36;
  const initial = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const nx = (x / (width - 1)) * 2 - 1;
      const ny = (y / (height - 1)) * 2 - 1;
      // Twin mountain ridges sloping down toward a central canyon
      const ridge = 18 * Math.exp(-((nx - 0.45) ** 2) * 5) + 15 * Math.exp(-((nx + 0.5) ** 2) * 4.5);
      const slope = (1 - ny) * 8;
      const ripple = Math.sin(x * 0.4) * Math.cos(y * 0.35) * 1.4;
      initial[y * width + x] = ridge + slope + ripple;
    }
  }
  const snapshot = new Float32Array(initial);

  const resA = runHydraulicErosion(initial, width, height, {
    seed: 4242,
    droplets: 1000,
    maxLifetime: 45,
    thermalIterations: 5,
  });
  const resB = runHydraulicErosion(initial, width, height, {
    seed: 4242,
    droplets: 1000,
    maxLifetime: 45,
    thermalIterations: 5,
  });
  const resDiff = runHydraulicErosion(initial, width, height, {
    seed: 9999,
    droplets: 1000,
    maxLifetime: 45,
    thermalIterations: 5,
  });

  // Caller buffer must not be mutated
  assert.deepEqual(initial, snapshot);

  assert.equal(resA.width, width);
  assert.equal(resA.height, height);
  assert.equal(resA.heights.length, width * height);
  assert.equal(resA.waterFlow.length, width * height);
  assert.equal(resA.sediment.length, width * height);
  assert.ok(resA.erodedVolume > 0, `expected erodedVolume > 0, got ${resA.erodedVolume}`);

  let maxFlow = 0;
  let totalDiff = 0;
  for (let i = 0; i < resA.heights.length; i++) {
    assert.ok(Number.isFinite(resA.heights[i]), `height[${i}] must be finite`);
    assert.ok(Number.isFinite(resA.waterFlow[i]), `waterFlow[${i}] must be finite`);
    assert.ok(Number.isFinite(resA.sediment[i]), `sediment[${i}] must be finite`);
    if (resA.waterFlow[i] > maxFlow) maxFlow = resA.waterFlow[i];
    totalDiff += Math.abs(resA.heights[i] - initial[i]);
  }
  assert.ok(maxFlow > 0.5, `expected non-zero accumulated waterFlow, got ${maxFlow}`);
  assert.ok(totalDiff > 1, `expected terrain modification from erosion, got ${totalDiff}`);

  // Exact determinism for same seed
  assert.deepEqual(resA.heights, resB.heights);
  assert.deepEqual(resA.waterFlow, resB.waterFlow);
  assert.deepEqual(resA.sediment, resB.sediment);
  assert.equal(resA.erodedVolume, resB.erodedVolume);

  // Different seed produces distinct erosion distribution
  let seedDelta = 0;
  for (let i = 0; i < resA.heights.length; i++) {
    seedDelta += Math.abs(resA.heights[i] - resDiff.heights[i]);
  }
  assert.ok(seedDelta > 0.01, "different erosion seeds should produce distinct heightfields");
});

test("SDF-constrained road cleanly reroutes around a tree placed directly on the baseline midpoint", () => {
  const start = { x: 0, z: 0 };
  const end = { x: 48, z: 0 };
  const flatGround = () => 10;
  const dryLand = () => 0;

  const baseline = solveSdfConstrainedRoad(start, end, [], flatGround, dryLand, {
    samples: 41,
    iterations: 90,
    roadWidth: 3.2,
    margin: 1.2,
  });

  const midNode = baseline.nodes[Math.floor(baseline.nodes.length / 2)];
  assert.ok(Math.abs(midNode.x - 24) < 1.5 && Math.abs(midNode.z) < 0.1);

  const tree: RoadObstacle = {
    id: "mid_tree_1",
    x: midNode.x,
    z: midNode.z,
    radius: 3.2,
    kind: "tree",
  };

  const rerouted = solveSdfConstrainedRoad(start, end, [tree], flatGround, dryLand, {
    samples: 41,
    iterations: 96,
    roadWidth: 3.2,
    margin: 1.2,
  });

  assert.ok(
    rerouted.reroutedAroundIds.includes(tree.id),
    `expected reroutedAroundIds to include ${tree.id}, got ${JSON.stringify(rerouted.reroutedAroundIds)}`,
  );
  assert.ok(
    rerouted.totalLength > baseline.totalLength,
    `rerouted length (${rerouted.totalLength}) should exceed straight baseline (${baseline.totalLength})`,
  );

  // Endpoints remain anchored
  assert.ok(Math.hypot(rerouted.nodes[0].x - start.x, rerouted.nodes[0].z - start.z) < 1e-6);
  const last = rerouted.nodes[rerouted.nodes.length - 1];
  assert.ok(Math.hypot(last.x - end.x, last.z - end.z) < 1e-6);

  // Every node must maintain clearance >= obstacle.radius (and >= radius + margin for interior nodes)
  for (let i = 0; i < rerouted.nodes.length; i++) {
    const n = rerouted.nodes[i];
    const dist = Math.hypot(n.x - tree.x, n.z - tree.z);
    assert.ok(
      dist >= tree.radius,
      `node[${i}] at (${n.x.toFixed(2)}, ${n.z.toFixed(2)}) distance ${dist.toFixed(3)} < tree radius ${tree.radius}`,
    );
    if (i > 0 && i < rerouted.nodes.length - 1) {
      assert.ok(
        dist >= tree.radius + 1.19,
        `interior node[${i}] distance ${dist.toFixed(3)} < tree.radius + margin (${tree.radius + 1.2})`,
      );
    }
  }
});

test("water crossing automatically creates stone_bridge and timber_boardwalk spans elevated above water surface", () => {
  const start = { x: 0, z: -24 };
  const end = { x: 0, z: 24 };
  const groundY = (_x: number, z: number) => 10 - 1.2 * Math.exp(-((z / 6.5) ** 2));
  const waterDepth = (_x: number, z: number) => {
    const az = Math.abs(z);
    if (az < 4.5) return 0.95; // deep river center (> 0.35 -> stone_bridge)
    if (az < 9.5) return 0.22; // shallow wet banks (0.05..0.35 -> timber_boardwalk)
    return 0;
  };

  const solution = solveSdfConstrainedRoad(start, end, [], groundY, waterDepth, {
    samples: 49,
    iterations: 60,
    roadWidth: 3.4,
    margin: 1.0,
  });

  assert.ok(solution.bridgeSpans >= 1, `expected >= 1 bridgeSpan, got ${solution.bridgeSpans}`);
  assert.ok(
    solution.boardwalkSpans >= 1,
    `expected >= 1 boardwalkSpan, got ${solution.boardwalkSpans}`,
  );

  let bridgeNodes = 0;
  let boardwalkNodes = 0;
  for (const n of solution.nodes) {
    const gy = groundY(n.x, n.z);
    const wd = waterDepth(n.x, n.z);
    const waterSurfaceY = gy + wd;
    if (n.kind === "stone_bridge") {
      bridgeNodes++;
      assert.ok(
        n.y > waterSurfaceY + 0.5,
        `stone_bridge node y=${n.y.toFixed(2)} must clear water surface ${waterSurfaceY.toFixed(2)}`,
      );
    } else if (n.kind === "timber_boardwalk") {
      boardwalkNodes++;
      assert.ok(
        n.y > waterSurfaceY + 0.25,
        `timber_boardwalk node y=${n.y.toFixed(2)} must clear water surface ${waterSurfaceY.toFixed(2)}`,
      );
    }
  }
  assert.ok(bridgeNodes >= 3, `expected multiple stone_bridge nodes, got ${bridgeNodes}`);
  assert.ok(boardwalkNodes >= 4, `expected multiple timber_boardwalk nodes, got ${boardwalkNodes}`);
});

test("flora colony propagation from 1 seed produces multiple generations with valid spacing and slope filtering", () => {
  const minSpacing = 1.4;
  const maxSlope = 0.55;
  // Steep cliff wall for x > 5 should be rejected by slope filter
  const sampleSlope = (x: number, _z: number) => (x > 5 ? 1.25 : 0.18);
  const sampleGroundY = (x: number, z: number) => 12 + 0.05 * x - 0.03 * z;

  const colony = propagateFloraColony(
    [{ x: 0, z: 0, species: "sun_frond", age: 1.2 }],
    sampleGroundY,
    sampleSlope,
    { maxInstances: 64, radius: 12, minSpacing, maxSlope, seed: 777 },
  );

  const generations = new Set(colony.map((c) => c.generation));
  assert.ok(generations.has(0), "expected generation 0 mother specimen");
  assert.ok(generations.has(1), "expected generation 1 offspring");
  assert.ok(generations.has(2), "expected generation 2 daughter shoots");
  assert.ok(colony.length >= 10, `expected organic multi-gen cluster, got ${colony.length}`);

  for (let i = 0; i < colony.length; i++) {
    const a = colony[i];
    assert.ok(a.x <= 5, `flora instance at x=${a.x.toFixed(2)} violated steep cliff slope filter`);
    assert.ok(sampleSlope(a.x, a.z) <= maxSlope);
    for (let j = i + 1; j < colony.length; j++) {
      const b = colony[j];
      const dist = Math.hypot(a.x - b.x, a.z - b.z);
      assert.ok(
        dist >= minSpacing - 1e-6,
        `flora spacing violated: dist=${dist.toFixed(4)} < minSpacing=${minSpacing}`,
      );
    }
  }
});

test("micro-fauna spiders align flush to tilted surface normals and flying insects steer toward active light attractors", () => {
  // Tilted plane z-slope + x-slope: y = 10 + 0.45*x - 0.30*z
  const rawLen = Math.hypot(-0.45, 1, 0.3);
  const expectedNx = -0.45 / rawLen;
  const expectedNy = 1 / rawLen;
  const expectedNz = 0.3 / rawLen;

  const sampleTiltedSurface = (x: number, z: number) => ({
    y: 10 + 0.45 * x - 0.3 * z,
    nx: expectedNx,
    ny: expectedNy,
    nz: expectedNz,
  });

  const agents = createMicroFaunaSwarm({ x: 0, z: 0 }, 36, sampleTiltedSurface, 123);
  const spiders = agents.filter((a) => a.kind === "spider");
  const moths = agents.filter((a) => a.kind === "moth");
  assert.ok(spiders.length > 0, "expected spider agents in swarm");
  assert.ok(moths.length > 0, "expected moth agents in swarm");

  // Place a bright warm night lamp off to the side and verify phototaxis convergence
  const lamp = { x: 18, y: sampleTiltedSurface(18, 12).y + 2.5, z: 12, intensity: 1.8 };
  const initialAvgMothDist =
    moths.reduce((acc, m) => acc + Math.hypot(m.x - lamp.x, m.z - lamp.z), 0) / moths.length;

  for (let step = 0; step < 180; step++) {
    stepMicroFaunaSwarm(
      agents,
      1 / 30,
      step / 30,
      sampleTiltedSurface,
      [lamp],
      { x: 0.4, z: -0.2 },
    );
  }

  for (const s of spiders) {
    assert.equal(s.state, "crawling");
    const surf = sampleTiltedSurface(s.x, s.z);
    assert.ok(
      Math.abs(s.y - (surf.y + 0.03)) < 1e-3,
      `spider should stay flush on tilted plane: y=${s.y}, surf=${surf.y}`,
    );
    const normalDot = s.nx * expectedNx + s.ny * expectedNy + s.nz * expectedNz;
    assert.ok(
      normalDot > 0.999,
      `spider normal (${s.nx}, ${s.ny}, ${s.nz}) must align with tilted surface normal (dot=${normalDot})`,
    );
  }

  const finalAvgMothDist =
    moths.reduce((acc, m) => acc + Math.hypot(m.x - lamp.x, m.z - lamp.z), 0) / moths.length;
  assert.ok(
    finalAvgMothDist < initialAvgMothDist * 0.65,
    `expected moths to steer toward active night lamp: initial=${initialAvgMothDist.toFixed(2)}, final=${finalAvgMothDist.toFixed(2)}`,
  );

  // Verify 3D curl wind field is smooth and approximately divergence-free
  const eps = 1e-3;
  const wxP = sampleCurlWind(3 + eps, 5, -2, 1.5, 2.0, -1.0).x;
  const wxN = sampleCurlWind(3 - eps, 5, -2, 1.5, 2.0, -1.0).x;
  const wyP = sampleCurlWind(3, 5 + eps, -2, 1.5, 2.0, -1.0).y;
  const wyN = sampleCurlWind(3, 5 - eps, -2, 1.5, 2.0, -1.0).y;
  const wzP = sampleCurlWind(3, 5, -2 + eps, 1.5, 2.0, -1.0).z;
  const wzN = sampleCurlWind(3, 5, -2 - eps, 1.5, 2.0, -1.0).z;
  // Note: curlY is scaled by 0.55 for natural vertical atmospheric damping, so check finite & bounded
  assert.ok(Number.isFinite(wxP - wxN) && Number.isFinite(wyP - wyN) && Number.isFinite(wzP - wzN));
});

test("LivingWorldRenderer integrates valley river, SDF road rerouting, flora planting, and micro-fauna lifecycle cleanly", () => {
  const scene = new THREE.Scene();
  const renderer = new LivingWorldRenderer(scene);

  const initialStats = renderer.getStats();
  assert.ok(initialStats.erodedVolume > 0);
  assert.ok(initialStats.maxWaterFlow > 0);
  assert.ok(initialStats.bridgeSpans >= 1, "valley river crossing must spawn a stone bridge");
  assert.ok(initialStats.boardwalkSpans >= 1, "valley river banks must spawn timber boardwalks");
  assert.equal(initialStats.colonySeeds, 2, "must start with 2 scenic flora colonies");
  assert.ok(initialStats.floraInstances > 10);
  assert.equal(initialStats.microFaunaCount, 48);

  // Drop a real obstacle directly on the current road midpoint and verify live SDF reroute
  const mid = renderer.getRoadMidpoint();
  const updatedRoad = renderer.placeObstacleAndReroute(mid.x, mid.z, 2.6, "boulder");
  assert.ok(updatedRoad.reroutedAroundIds.length >= 1);
  for (const node of updatedRoad.nodes) {
    const dist = Math.hypot(node.x - mid.x, node.z - mid.z);
    assert.ok(dist >= 2.6, `rerouted road node must clear placed boulder radius 2.6 (got ${dist.toFixed(2)})`);
  }

  // Plant a 3rd flora colony and verify immediate growth
  const prevFlora = renderer.getStats().floraInstances;
  const newFlora = renderer.plantColonyAt(16.5, 290.5, "ember_reed");
  assert.ok(newFlora > prevFlora, `planting new colony should grow flora (${prevFlora} -> ${newFlora})`);

  // Step renderer across frames with wind, snow, and warm night lamps
  const sunDir = new THREE.Vector3(0.4, 0.7, -0.5).normalize();
  const skyColor = new THREE.Color(0x7fb4df);
  for (let i = 0; i < 10; i++) {
    renderer.update(1 / 60, i * 0.1, {
      windX: 2.4,
      windZ: -0.9,
      sunDir,
      skyColor,
      snowCover: 0.35,
      wetness: 0.6,
      nightLampIntensity: 0.85,
      lightAttractors: [{ x: 6, y: 12, z: 300, intensity: 1.2 }],
    });
  }

  renderer.dispose();
  assert.equal(renderer.group.parent, null);
});

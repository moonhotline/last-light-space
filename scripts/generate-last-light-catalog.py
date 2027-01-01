#!/usr/bin/env python3
"""
Generate and validate the high-scale WebGPU planetary catalog for LAST LIGHT
(frontend/planet-core/worlds/last-light-planets.json) from the canonical world
identities in frontend/space-escape/shared/celestial.ts.

Usage:
  python3 scripts/generate-last-light-catalog.py          # write catalog JSON
  python3 scripts/generate-last-light-catalog.py --check  # verify up to date
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CELESTIAL_TS = ROOT / "frontend" / "space-escape" / "shared" / "celestial.ts"
OUT_JSON = ROOT / "frontend" / "planet-core" / "worlds" / "last-light-planets.json"
OUT_JS = ROOT / "frontend" / "planet-core" / "src" / "last-light" / "planets-catalog.js"


def extract_space_escape_ids(ts_path: Path) -> set[str]:
    text = ts_path.read_text(encoding="utf-8")
    return set(re.findall(r'id:\s*"([a-z0-9_]+)"', text))


def build_catalog(known_ids: set[str]) -> dict:
    # Verify our canonical space-escape bodies exist as source references.
    required = {"kepler", "mercury", "mars", "venus", "saturn", "stylized"}
    missing = sorted(required - known_ids)
    if missing:
        raise RuntimeError(f"Missing expected bodies in celestial.ts: {missing}")

    # Full-scale WebGPU planetary definitions mapped onto home system 0,0,0
    # (radii in meters: 180 km - 5,400 km, replacing space-escape's 320-1350 m spheres).
    bodies = {
        "planet-0": {
            "lastLightId": "kepler",
            "properName": "开普勒-07",
            "latinName": "Kepler-07",
            "subtitle": "星环母星 · 极地与林原",
            "subtitleEn": "Ringed Homeworld · Alpine & Boreal",
            "type": "lush",
            "radiusMeters": 1200000,
            "atmosphereHeightMeters": 126000,
            "cloudCoverage": 0.58,
            "weatherStyle": "temperate-synoptic",
            "alpineSurvey": True,
            "estuarySite": {
                "direction": [-0.289610982091806, -0.15724754005537944, 0.9441391265053849],
                "landward": [-0.9340368342676872, -0.16900839046615412, -0.31466070009334984],
            },
            "cloudLayer": {"minAltitudeMeters": 46000, "maxAltitudeMeters": 84000},
            "clouds": {
                "coverage": 0.58,
                "probability": 0.9,
                "condensates": ["H2O droplets", "H2O ice"],
                "regime": "多层温带锋面与对流云系",
            },
            "ringSystem": {
                "present": True,
                "innerRadiusRatio": 1.52,
                "outerRadiusRatio": 2.28,
                "opticalDepth": 0.72,
                "iceFraction": 0.85,
            },
            "teleportIndex": 0,
        },
        "planet-0-moon-0": {
            "lastLightId": "mercury",
            "properName": "水星 · 卡洛里斯",
            "latinName": "Mercury",
            "subtitle": "近轨熔岩撞击盆地",
            "subtitleEn": "Cratered Caloris Companion",
            "type": "barren",
            "radiusMeters": 320000,
            "orbitRadiusMeters": 4320000,
            "atmosphere": {
                "composition": ["He", "Na", "O2"],
                "pressureBar": 1e-14,
                "greenhouseK": 0,
                "state": "近真空外逸层",
            },
            "teleportIndex": None,
        },
        "planet-1": {
            "lastLightId": "stylized",
            "properName": "绿意新星",
            "latinName": "Emerald Nova",
            "subtitle": "深海群岛与风暴洋",
            "subtitleEn": "Pelagic Ocean & Archipelagos",
            "type": "ocean",
            "radiusMeters": 680000,
            "seaLevelOffset": 210,
            "cloudCoverage": 0.68,
            "oceanProfile": "pelagic-storm",
            "seaWater": "temperate-blue",
            "bathymetryScale": 0.24,
            "atmosphere": {
                "composition": ["N2", "O2", "H2O"],
                "pressureBar": 0.8,
                "greenhouseK": 48,
                "state": "湿润海洋大气",
            },
            "clouds": {
                "coverage": 0.68,
                "probability": 0.92,
                "condensates": ["H2O droplets", "H2O ice"],
                "regime": "广域海洋风暴云系",
            },
            "teleportIndex": 1,
        },
        "planet-2": {
            "lastLightId": "salt-plateau",
            "properName": "盐原星",
            "latinName": "Salt Plateau",
            "subtitle": "高反照盐湖与赤岩荒原",
            "subtitleEn": "High-Albedo Salt Flats & Red Ridges",
            "type": "desert",
            "radiusMeters": 740000,
            "cloudCoverage": 0.14,
            "atmosphere": {
                "composition": ["N2", "CO2", "Ar"],
                "pressureBar": 0.42,
                "greenhouseK": 18,
                "state": "干燥高透明大气",
            },
            "teleportIndex": 2,
        },
        "planet-3": {
            "lastLightId": "diamond-dust",
            "properName": "霜晶星",
            "latinName": "Diamond Dust",
            "subtitle": "极寒冰尘与冰原峡谷",
            "subtitleEn": "Crystalline Ice Plains & Glaciers",
            "type": "ice",
            "radiusMeters": 700000,
            "cloudCoverage": 0.28,
            "atmosphere": {
                "composition": ["N2", "O2", "Ar"],
                "pressureBar": 0.55,
                "greenhouseK": 6,
                "state": "极地冰晶薄雾层",
            },
            "teleportIndex": 3,
        },
        "planet-4": {
            "lastLightId": "mars",
            "properName": "火星",
            "latinName": "Mars",
            "subtitle": "铁锈大峡谷与奥林匹斯山",
            "subtitleEn": "Iron-Oxide Canyons & Shield Volcanoes",
            "type": "desert",
            "radiusMeters": 640000,
            "cloudCoverage": 0.08,
            "atmosphere": {
                "composition": ["CO2", "N2", "Ar"],
                "pressureBar": 0.06,
                "greenhouseK": 4,
                "state": "稀薄二氧化碳沙尘层",
            },
            "teleportIndex": 4,
        },
        "planet-5": {
            "lastLightId": "venus",
            "properName": "金星",
            "latinName": "Venus",
            "subtitle": "浓密硫酸云海与高压温室",
            "subtitleEn": "Dense Golden Cloud Decks",
            "type": "toxic",
            "radiusMeters": 920000,
            "cloudCoverage": 0.84,
            "atmosphere": {
                "composition": ["CO2", "N2", "SO2"],
                "pressureBar": 1.8,
                "greenhouseK": 140,
                "state": "浓密高压温室云层",
            },
            "teleportIndex": 5,
        },
        "planet-6": {
            "lastLightId": "saturn",
            "properName": "土星",
            "latinName": "Saturn",
            "subtitle": "巨型星环气态巨行星",
            "subtitleEn": "Ringed Gas Giant & Storm Belts",
            "type": "gasGiant",
            "radiusMeters": 5400000,
            "ringSystem": {
                "present": True,
                "innerRadiusRatio": 1.38,
                "outerRadiusRatio": 2.42,
                "opticalDepth": 0.88,
                "iceFraction": 0.94,
            },
            "teleportIndex": 6,
        },
    }

    for body_id, spec in bodies.items():
        spec["bodyId"] = body_id

    return {
        "schemaVersion": 1,
        "systemId": "0,0,0",
        "systemName": "余晖星系",
        "systemLatinName": "LAST LIGHT SYSTEM",
        "sourceRef": "frontend/space-escape/shared/celestial.ts",
        "bodies": bodies,
    }


def main() -> int:
    known_ids = extract_space_escape_ids(CELESTIAL_TS)
    catalog = build_catalog(known_ids)
    rendered = json.dumps(catalog, ensure_ascii=False, indent=2) + "\n"
    rendered_js = (
        "// Auto-generated by scripts/generate-last-light-catalog.py. Do not edit by hand.\n"
        f"export const LAST_LIGHT_SYSTEM = Object.freeze({rendered.strip()});\n"
    )

    if "--check" in sys.argv:
        stale = []
        if not OUT_JSON.exists() or OUT_JSON.read_text(encoding="utf-8") != rendered:
            stale.append(str(OUT_JSON.relative_to(ROOT)))
        if not OUT_JS.exists() or OUT_JS.read_text(encoding="utf-8") != rendered_js:
            stale.append(str(OUT_JS.relative_to(ROOT)))
        if stale:
            print(
                f"ERROR: out-of-date LAST LIGHT catalog files: {', '.join(stale)}. Run: python3 scripts/generate-last-light-catalog.py",
                file=sys.stderr,
            )
            return 1
        print(f"last-light-planets catalog OK ({len(catalog['bodies'])} high-scale bodies)")
        return 0

    OUT_JSON.parent.mkdir(parents=True, exist_ok=True)
    OUT_JS.parent.mkdir(parents=True, exist_ok=True)
    OUT_JSON.write_text(rendered, encoding="utf-8")
    OUT_JS.write_text(rendered_js, encoding="utf-8")
    print(f"Wrote {OUT_JSON.relative_to(ROOT)} and {OUT_JS.relative_to(ROOT)} ({len(catalog['bodies'])} high-scale bodies)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

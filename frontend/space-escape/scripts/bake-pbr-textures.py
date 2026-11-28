#!/usr/bin/env python3
"""
Procedural PBR Texture Baker (run via Blender's bundled Python/numpy + bpy):
  /Applications/Blender.app/Contents/MacOS/Blender --background --python frontend/space-escape/scripts/bake-pbr-textures.py

Bakes seamless PBR texture sets (Albedo, Tangent-Space Normal, Roughness, Emissive, Cloud RGBA)
to replace slow main-thread CPU DataTexture generation in browser startup:
  1. Home Planet Globe (2048x1024 equirectangular): ocean/continent albedo, normal, roughness, cyclone clouds
  2. Kepler Basin Terrain & Rock (1024x1024 tileable): sedimentary strata albedo, normal, roughness
  3. Warp Gate Hull Armor (1024x1024 tileable): titanium plating albedo, normal, roughness, cyan conduit emissive
"""
import math
import os
import sys
import numpy as np
import bpy

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
OUT_DIR = os.path.normpath(os.path.join(SCRIPT_DIR, "..", "public", "assets", "textures"))
os.makedirs(OUT_DIR, exist_ok=True)


def save_image(rgba_float: np.ndarray, filename: str, is_color: bool = True, file_format: str = "JPEG", quality: int = 90):
    """Save HxWx4 float32 [0..1] array (top-to-bottom) via Blender Image API."""
    h, w, c = rgba_float.shape
    assert c == 4
    # Blender Image pixels are bottom-to-top
    flipped = np.flipud(np.clip(rgba_float, 0.0, 1.0)).astype(np.float32)
    img = bpy.data.images.new(filename, width=w, height=h, alpha=(file_format == "PNG"), float_buffer=False)
    img.colorspace_settings.name = "sRGB" if is_color else "Non-Color"
    img.pixels.foreach_set(flipped.ravel())
    out_path = os.path.join(OUT_DIR, filename)
    scene = bpy.context.scene
    scene.render.image_settings.file_format = file_format
    scene.render.image_settings.color_mode = "RGBA" if file_format == "PNG" else "RGB"
    scene.render.image_settings.quality = quality
    scene.render.image_settings.compression = 85
    img.save_render(out_path, scene=scene)
    bpy.data.images.remove(img)
    size_kb = os.path.getsize(out_path) / 1024.0
    print(f"BAKED {filename}: {w}x{h} ({size_kb:.1f} KB)")


def hash3(ix, iy, iz, seed=0):
    ux = ix.astype(np.uint32)
    uy = iy.astype(np.uint32)
    uz = iz.astype(np.uint32)
    s = np.uint32(seed & 0xFFFFFFFF)
    n = (
        ux * np.uint32(374761393)
        + uy * np.uint32(668265263)
        + uz * np.uint32(2147483647)
        + s * np.uint32(1274126177)
    )
    n = (n ^ (n >> np.uint32(13))) * np.uint32(1274126177)
    n = n ^ (n >> np.uint32(16))
    return (n.astype(np.float32) / 2147483648.0) - 1.0


def value_noise_3d(x, y, z, seed=0):
    ix = np.floor(x).astype(np.int32)
    iy = np.floor(y).astype(np.int32)
    iz = np.floor(z).astype(np.int32)
    fx = x - ix
    fy = y - iy
    fz = z - iz
    ux = fx * fx * (3.0 - 2.0 * fx)
    uy = fy * fy * (3.0 - 2.0 * fy)
    uz = fz * fz * (3.0 - 2.0 * fz)

    c000 = hash3(ix, iy, iz, seed)
    c100 = hash3(ix + 1, iy, iz, seed)
    c010 = hash3(ix, iy + 1, iz, seed)
    c110 = hash3(ix + 1, iy + 1, iz, seed)
    c001 = hash3(ix, iy, iz + 1, seed)
    c101 = hash3(ix + 1, iy, iz + 1, seed)
    c011 = hash3(ix, iy + 1, iz + 1, seed)
    c111 = hash3(ix + 1, iy + 1, iz + 1, seed)

    c00 = c000 + (c100 - c000) * ux
    c10 = c010 + (c110 - c010) * ux
    c01 = c001 + (c101 - c001) * ux
    c11 = c011 + (c111 - c011) * ux
    c0 = c00 + (c10 - c00) * uy
    c1 = c01 + (c11 - c01) * uy
    return c0 + (c1 - c0) * uz


def fbm_3d(x, y, z, octaves=6, lacunarity=2.05, gain=0.5, seed=0):
    total = np.zeros_like(x, dtype=np.float32)
    amp = 0.5
    freq = 1.0
    norm = 0.0
    for o in range(octaves):
        total += amp * value_noise_3d(x * freq, y * freq, z * freq, seed + o * 97)
        norm += amp
        freq *= lacunarity
        amp *= gain
    return total / norm


def ridged_3d(x, y, z, octaves=5, seed=11):
    total = np.zeros_like(x, dtype=np.float32)
    amp = 0.55
    freq = 1.0
    norm = 0.0
    for o in range(octaves):
        n = 1.0 - np.abs(value_noise_3d(x * freq, y * freq, z * freq, seed + o * 131))
        total += amp * (n * n)
        norm += amp
        freq *= 2.12
        amp *= 0.48
    return total / norm


def height_to_normal(height: np.ndarray, strength: float = 4.0, wrap_x: bool = True, wrap_y: bool = False) -> np.ndarray:
    """Sobel tangent-space normal map (OpenGL +Y up) from HxW heightfield."""
    if wrap_x:
        dx = (np.roll(height, -1, axis=1) - np.roll(height, 1, axis=1)) * 0.5
    else:
        dx = np.gradient(height, axis=1)
    if wrap_y:
        dy = (np.roll(height, -1, axis=0) - np.roll(height, 1, axis=0)) * 0.5
    else:
        dy = np.gradient(height, axis=0)
    nx = -dx * strength
    ny = dy * strength
    nz = np.ones_like(height, dtype=np.float32)
    inv_len = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz + 1e-8)
    rgba = np.ones((height.shape[0], height.shape[1], 4), dtype=np.float32)
    rgba[..., 0] = nx * inv_len * 0.5 + 0.5
    rgba[..., 1] = ny * inv_len * 0.5 + 0.5
    rgba[..., 2] = nz * inv_len * 0.5 + 0.5
    return rgba


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / max(1e-6, (e1 - e0)), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def lerp3(a, b, t):
    return a * (1.0 - t[..., None]) + b * t[..., None]


def bake_home_planet():
    """2048x1024 seamless spherical PBR maps + swirling cyclone clouds for Kepler Home Planet."""
    w, h = 2048, 1024
    lon = np.linspace(0.0, 2.0 * math.pi, w, endpoint=False, dtype=np.float32)
    lat = np.linspace(0.5 * math.pi, -0.5 * math.pi, h, dtype=np.float32)
    lon_g, lat_g = np.meshgrid(lon, lat)
    cos_lat = np.cos(lat_g)
    sx = -np.cos(lon_g) * cos_lat
    sy = np.sin(lat_g)
    sz = np.sin(lon_g) * cos_lat

    # Domain-warped continental elevation (golden coastlines + sapphire oceans + alpine ridges)
    wx = sx + 0.38 * fbm_3d(sx * 2.1 + 3.1, sy * 2.1 - 1.7, sz * 2.1 + 0.8, octaves=4, seed=101)
    wy = sy + 0.38 * fbm_3d(sx * 2.1 - 2.4, sy * 2.1 + 4.2, sz * 2.1 - 1.9, octaves=4, seed=202)
    wz = sz + 0.38 * fbm_3d(sx * 2.1 + 1.3, sy * 2.1 + 2.8, sz * 2.1 + 3.6, octaves=4, seed=303)

    continents = fbm_3d(wx * 2.35, wy * 2.35, wz * 2.35, octaves=6, seed=404) * 0.5 + 0.5
    ridges = ridged_3d(wx * 5.2, wy * 5.2, wz * 5.2, octaves=5, seed=505)
    micro = fbm_3d(sx * 24.0, sy * 24.0, sz * 24.0, octaves=4, seed=606) * 0.5 + 0.5
    moisture = fbm_3d(sx * 3.4 - 5.2, sy * 3.4 + 1.9, sz * 3.4 + 4.1, octaves=4, seed=707) * 0.5 + 0.5

    # Ensure north polar playable basin cap blends cleanly into coastal slate/ice
    north_cap = smoothstep(0.74, 0.94, sy)
    elev = np.clip(continents * 0.78 + ridges * 0.28 - 0.06 + north_cap * 0.14, 0.0, 1.0)

    sea_level = 0.47
    is_land = smoothstep(sea_level - 0.012, sea_level + 0.018, elev)

    # Rich palette inspired by orbital dive & horizon references:
    # deep sapphire ocean -> coastal turquoise -> golden ochre plains -> olive highlands -> slate mountain ridges -> snow
    c_deep_ocean = np.array([0.045, 0.115, 0.215], dtype=np.float32)
    c_mid_ocean = np.array([0.075, 0.205, 0.335], dtype=np.float32)
    c_shelf = np.array([0.135, 0.365, 0.445], dtype=np.float32)

    c_coast_sand = np.array([0.665, 0.535, 0.345], dtype=np.float32)
    c_ochre_mesa = np.array([0.565, 0.415, 0.265], dtype=np.float32)
    c_olive_basin = np.array([0.235, 0.345, 0.295], dtype=np.float32)
    c_slate_ridge = np.array([0.245, 0.315, 0.375], dtype=np.float32)
    c_snow = np.array([0.825, 0.885, 0.925], dtype=np.float32)

    # Ocean shading
    ocean_depth = np.clip(elev / sea_level, 0.0, 1.0)
    ocean_col = lerp3(c_deep_ocean, c_mid_ocean, smoothstep(0.25, 0.88, ocean_depth))
    ocean_col = lerp3(ocean_col, c_shelf, smoothstep(0.84, 0.99, ocean_depth) * 0.85)
    ocean_col *= (0.94 + 0.12 * micro[..., None])

    # Land shading with crisp coastal shelves, warm golden deserts, olive valleys, and alpine mountain belts
    land_h = np.clip((elev - sea_level) / (1.0 - sea_level), 0.0, 1.0)
    biome_col = lerp3(c_ochre_mesa, c_olive_basin, smoothstep(0.32, 0.72, moisture))
    # Bright golden-ochre littoral rim around coastlines (matching reference image 1!)
    coast_band = (1.0 - smoothstep(0.0, 0.14, land_h)) * 0.78
    land_col = lerp3(biome_col, c_coast_sand, coast_band)
    # Mountain chains & tectonic striations
    mountain_mask = smoothstep(0.38, 0.78, land_h + ridges * 0.25)
    land_col = lerp3(land_col, c_slate_ridge, mountain_mask * 0.72)
    # Subtle fine strata & micro-relief contrast
    strata = np.sin(elev * 85.0 + micro * 4.5) * 0.5 + 0.5
    land_col *= (0.82 + 0.28 * micro[..., None] + 0.08 * strata[..., None])

    # Snow caps at high peaks & poles
    polar_ice = smoothstep(0.76, 0.93, np.abs(sy) + (micro - 0.5) * 0.08)
    alpine_snow = smoothstep(0.68, 0.88, land_h + ridges * 0.18)
    land_col = lerp3(land_col, c_snow, np.clip(np.maximum(alpine_snow * 0.88, polar_ice * 0.78), 0.0, 1.0))

    rgb = lerp3(ocean_col, land_col, is_land)
    # Polar sea ice over far-south ocean
    sea_ice = (1.0 - is_land) * smoothstep(0.84, 0.95, np.abs(sy) + (micro - 0.5) * 0.06)
    rgb = lerp3(rgb, c_snow, sea_ice * 0.85)

    albedo = np.ones((h, w, 4), dtype=np.float32)
    albedo[..., :3] = np.clip(rgb, 0.0, 1.0)
    save_image(albedo, "home-planet-albedo.jpg", is_color=True, file_format="JPEG", quality=92)

    # Normal map: smooth ocean, crisp mountain ridges + tectonic fissures on land
    land_height = np.where(elev > sea_level, (elev - sea_level) * 1.4 + ridges * 0.35 + micro * 0.08, 0.0)
    normal_rgba = height_to_normal(land_height.astype(np.float32), strength=14.0, wrap_x=True, wrap_y=False)
    save_image(normal_rgba, "home-planet-normal.jpg", is_color=False, file_format="JPEG", quality=90)

    # Roughness map: glossy sunlit oceans (0.20), semi-matte snow (0.58), rough rocky continents (0.86)
    rough = 0.20 * (1.0 - is_land) + (0.86 - 0.26 * alpine_snow) * is_land + (micro - 0.5) * 0.08
    rough = np.clip(rough, 0.14, 0.96)
    rough_rgba = np.ones((h, w, 4), dtype=np.float32)
    rough_rgba[..., 0] = rough_rgba[..., 1] = rough_rgba[..., 2] = rough
    save_image(rough_rgba, "home-planet-roughness.jpg", is_color=False, file_format="JPEG", quality=88)

    # Swirling multi-band atmospheric cyclone cloud deck (2048x1024 compact grayscale JPEG density map)
    # Strong swirling vortex curls like orbital dive reference with clear coastal eyes
    swirl_angle = fbm_3d(sx * 2.4, sy * 2.4, sz * 2.4, octaves=4, seed=808) * 2.6
    c_cos = np.cos(swirl_angle)
    c_sin = np.sin(swirl_angle)
    cx = sx * c_cos - sz * c_sin
    cz = sx * c_sin + sz * c_cos
    cy = sy * 1.45

    cloud_macro = fbm_3d(cx * 3.1, cy * 3.5, cz * 3.1, octaves=6, seed=909) * 0.5 + 0.5
    cloud_wisps = fbm_3d(cx * 11.0 + 1.4, cy * 12.5, cz * 11.0 - 2.1, octaves=5, seed=1010) * 0.5 + 0.5
    cloud_puffs = ridged_3d(cx * 9.5, cy * 9.5, cz * 9.5, octaves=4, seed=1111)
    cloud_fine = fbm_3d(sx * 32.0, sy * 32.0, sz * 32.0, octaves=3, seed=1151) * 0.5 + 0.5

    density = cloud_macro * 0.54 + cloud_wisps * 0.24 + cloud_puffs * 0.14 + cloud_fine * 0.10
    # Clear polar eye opening over playable basin + open ocean windows showing continents below
    eye_opening = smoothstep(0.10, 0.34, np.hypot(sx, sz))
    cloud_mask = smoothstep(0.49, 0.78, density) * (0.12 + 0.88 * eye_opening)
    # R = cloud density/alpha, G = billowy thickness for self-shadowing, B = fine wispy rim
    clouds = np.ones((h, w, 4), dtype=np.float32)
    clouds[..., 0] = np.clip(cloud_mask, 0.0, 1.0)
    clouds[..., 1] = np.clip(smoothstep(0.45, 0.85, cloud_macro * 0.7 + cloud_puffs * 0.3), 0.0, 1.0)
    clouds[..., 2] = np.clip(cloud_fine, 0.0, 1.0)
    save_image(clouds, "home-planet-clouds.jpg", is_color=False, file_format="JPEG", quality=90)


def periodic_fbm_2d(u, v, freq=4, octaves=5, seed=0):
    """Seamlessly tileable 2D FBM using periodic integer-wrapped 2D value noise."""
    total = np.zeros_like(u, dtype=np.float32)
    amp = 0.5
    norm = 0.0
    for o in range(octaves):
        period = int(freq * (2 ** o))
        px = u * period
        py = v * period
        ix0 = np.floor(px).astype(np.int32) % period
        iy0 = np.floor(py).astype(np.int32) % period
        ix1 = (ix0 + 1) % period
        iy1 = (iy0 + 1) % period
        fx = px - np.floor(px)
        fy = py - np.floor(py)
        ux = fx * fx * (3.0 - 2.0 * fx)
        uy = fy * fy * (3.0 - 2.0 * fy)
        z0 = np.zeros_like(ix0)
        c00 = hash3(ix0, iy0, z0, seed + o * 59)
        c10 = hash3(ix1, iy0, z0, seed + o * 59)
        c01 = hash3(ix0, iy1, z0, seed + o * 59)
        c11 = hash3(ix1, iy1, z0, seed + o * 59)
        n = (c00 + (c10 - c00) * ux) * (1.0 - uy) + (c01 + (c11 - c01) * ux) * uy
        total += amp * n
        norm += amp
        amp *= 0.52
    return total / norm


def bake_basin_terrain():
    """1024x1024 crisp seamless tileable sedimentary basalt rock & fractured regolith PBR maps."""
    n = 1024
    u = np.linspace(0.0, 1.0, n, endpoint=False, dtype=np.float32)
    uu, vv = np.meshgrid(u, u)

    broad = periodic_fbm_2d(uu, vv, freq=6, octaves=4, seed=1201) * 0.5 + 0.5
    cracks = 1.0 - np.abs(periodic_fbm_2d(uu + broad * 0.06, vv - broad * 0.05, freq=14, octaves=4, seed=1301))
    cracks = cracks ** 3
    pebbles = periodic_fbm_2d(uu, vv, freq=48, octaves=3, seed=1401) * 0.5 + 0.5
    micro_grain = periodic_fbm_2d(uu, vv, freq=128, octaves=2, seed=1501) * 0.5 + 0.5
    strata = np.sin((vv * 10.0 + broad * 1.1) * 2.0 * math.pi) * 0.5 + 0.5

    height = np.clip(broad * 0.34 + cracks * 0.28 + pebbles * 0.20 + strata * 0.10 + micro_grain * 0.08, 0.0, 1.0)
    tone = np.clip(0.56 + (height - 0.5) * 0.68, 0.20, 0.96)
    albedo = np.ones((n, n, 4), dtype=np.float32)
    albedo[..., 0] = tone * 0.98
    albedo[..., 1] = tone * 1.00
    albedo[..., 2] = tone * 1.02
    save_image(albedo, "terrain-albedo.jpg", is_color=True, file_format="JPEG", quality=90)

    normal_rgba = height_to_normal(height, strength=9.5, wrap_x=True, wrap_y=True)
    save_image(normal_rgba, "terrain-normal.jpg", is_color=False, file_format="JPEG", quality=88)

    rough = np.clip(0.74 + (1.0 - height) * 0.20 + (micro_grain - 0.5) * 0.12, 0.54, 0.97)
    rough_rgba = np.ones((n, n, 4), dtype=np.float32)
    rough_rgba[..., 0] = rough_rgba[..., 1] = rough_rgba[..., 2] = rough
    save_image(rough_rgba, "terrain-roughness.jpg", is_color=False, file_format="JPEG", quality=86)


def bake_warpgate_armor():
    """1024x1024 seamless titanium megastructure armor plating + recessed cyan energy conduits."""
    n = 1024
    idx = np.arange(n, dtype=np.int32)
    xx, yy = np.meshgrid(idx, idx)
    u = xx.astype(np.float32) / n
    v = yy.astype(np.float32) / n

    gx = xx % 128
    gy = yy % 128
    major_seam = (gx < 4) | (gy < 4)
    bevel = ((gx >= 4) & (gx < 8)) | ((gy >= 4) & (gy < 8)) | (gx >= 124) | (gy >= 124)
    sub_seam = (xx % 32 < 2) | (yy % 64 < 2)

    panel_id = (xx // 128) * 17 + (yy // 128) * 31
    panel_tone = 0.84 + ((panel_id % 7).astype(np.float32) / 7.0) * 0.22
    brushed = periodic_fbm_2d(u, v, freq=16, octaves=3, seed=2101) * 0.08 + 0.96

    height = np.ones((n, n), dtype=np.float32) * 0.72
    height = np.where(bevel, 0.55, height)
    height = np.where(sub_seam, 0.42, height)
    height = np.where(major_seam, 0.12, height)
    height += (brushed - 0.96) * 0.5

    conduit = ((gy >= 60) & (gy <= 66) & ((xx % 32) < 24)) | ((xx % 256 >= 124) & (xx % 256 <= 130))
    height = np.where(conduit, 0.18, height)

    tone = panel_tone * brushed * np.where(major_seam, 0.42, np.where(sub_seam, 0.78, 1.0))
    albedo = np.ones((n, n, 4), dtype=np.float32)
    albedo[..., 0] = np.clip(0.42 * tone, 0.0, 1.0)
    albedo[..., 1] = np.clip(0.50 * tone, 0.0, 1.0)
    albedo[..., 2] = np.clip(0.58 * tone, 0.0, 1.0)
    save_image(albedo, "warpgate-albedo.jpg", is_color=True, file_format="JPEG", quality=90)

    normal_rgba = height_to_normal(height, strength=6.0, wrap_x=True, wrap_y=True)
    save_image(normal_rgba, "warpgate-normal.jpg", is_color=False, file_format="JPEG", quality=88)

    rough = np.where(major_seam, 0.78, np.where(conduit, 0.22, 0.34 + (1.0 - panel_tone) * 0.35))
    rough = np.clip(rough + (brushed - 0.96) * 0.4, 0.18, 0.88)
    rough_rgba = np.ones((n, n, 4), dtype=np.float32)
    rough_rgba[..., 0] = rough_rgba[..., 1] = rough_rgba[..., 2] = rough
    save_image(rough_rgba, "warpgate-roughness.jpg", is_color=False, file_format="JPEG", quality=86)

    emissive = np.zeros((n, n, 4), dtype=np.float32)
    emissive[..., 3] = 1.0
    emissive[..., 0] = np.where(conduit, 0.24, 0.02)
    emissive[..., 1] = np.where(conduit, 0.82, 0.07)
    emissive[..., 2] = np.where(conduit, 1.00, 0.14)
    save_image(emissive, "warpgate-emissive.jpg", is_color=True, file_format="JPEG", quality=90)


if __name__ == "__main__":
    bake_home_planet()
    bake_basin_terrain()
    bake_warpgate_armor()
    print("All PBR texture sets baked successfully.")

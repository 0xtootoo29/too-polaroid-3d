"""Cross-platform 3DGS Web PLY compression & camera calibration core (from Apple SHARP PLYs)."""
from __future__ import annotations

import hashlib
import os
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps
from plyfile import PlyData, PlyElement
from scipy.ndimage import gaussian_filter, map_coordinates
from scipy.spatial import cKDTree
from scipy.special import expit

XYZ = ("x", "y", "z")
NORMALS = ("nx", "ny", "nz")
DC = tuple(f"f_dc_{i}" for i in range(3))
SCALES = tuple(f"scale_{i}" for i in range(3))
ROTATION = tuple(f"rot_{i}" for i in range(4))
WEB_FIELDS = XYZ + NORMALS + DC + ("opacity",) + SCALES + ROTATION
SH_C0 = np.sqrt(1 / (4 * np.pi))
ALPHA_MIN = 0.01
TARGET = 528_000
SAMPLE_THRESHOLD = TARGET
MAX_TANGENT_GROWTH = 2.4
DEFAULT_ZOOM = 1.14
SUBJECT_WINDOWS: dict[str, tuple[float, float, float, float]] = {}

def read_sharp(path):
    ply = PlyData.read(path)
    if ply.text or ply.byte_order != "<":
        raise ValueError(f"Expected SHARP binary little-endian input: {path}")
    metadata = {
        element.name: {
            prop.name: element[prop.name].tolist() for prop in element.properties
        }
        for element in ply.elements if element.name != "vertex"
    }
    intrinsic = np.array(metadata["intrinsic"]["intrinsic"]).reshape(3, 3)
    extrinsic = np.array(metadata["extrinsic"]["extrinsic"]).reshape(4, 4)
    width, height = metadata["image_size"]["image_size"]
    color_index, = metadata["color_space"]["color_space"]
    fx, fy, cx, cy = intrinsic[0, 0], intrinsic[1, 1], intrinsic[0, 2], intrinsic[1, 2]
    if (
        not np.isfinite(intrinsic).all() or min(width, height, fx, fy) <= 0
        or not (0 < cx < width and 0 < cy < height)
        or not np.allclose(intrinsic, [[fx, 0, cx], [0, fy, cy], [0, 0, 1]])
        or not np.array_equal(extrinsic, np.eye(4))
        or color_index not in (0, 1)
    ):
        raise ValueError(f"Unsupported SHARP camera or color metadata: {path}")

    def fov(principal, extent, focal):
        return float(np.degrees(np.arctan(principal / focal) + np.arctan((extent - principal) / focal)))

    camera = {
        "fx": fx, "fy": fy, "cx": cx, "cy": cy, "width": width, "height": height,
        "horizontalFovDeg": fov(cx, width, fx), "verticalFovDeg": fov(cy, height, fy),
        "intrinsicMatrix": intrinsic.tolist(), "worldToCameraMatrix": extrinsic.tolist(),
    }
    return ply["vertex"].data, metadata, camera, ("sRGB", "linearRGB")[color_index]


def columns(vertices, names):
    return np.column_stack([vertices[name] for name in names])


def quantiles(values, levels=(0.05, 0.5, 0.9)):
    return np.quantile(values, levels).tolist()


def project(xyz, camera):
    focal = np.array([camera["fx"], camera["fy"]])
    principal = np.array([camera["cx"], camera["cy"]])
    size = np.array([camera["width"], camera["height"]])
    return (xyz[:, :2] / xyz[:, 2:3] * focal + principal) / size


def isolated_depth_tail(positions, camera):
    log_depth = np.log(positions[:, 2])
    low, low_shoulder, high_shoulder, high = np.quantile(log_depth, [0.001, 0.01, 0.99, 0.999])
    low -= np.clip(2.5 * (low_shoulder - low), 0.06, 0.30)
    high += np.clip(2.5 * (high - high_shoulder), 0.06, 0.30)
    candidates = (log_depth < low) | (log_depth > high)
    isolated = np.zeros(len(positions), dtype=bool)
    if candidates.any():
        band = (log_depth < low + 0.08) | (log_depth > high - 0.08)
        # Keep rare tails that still have local support at approximately the same
        # depth. This preserves coherent far surfaces and removes detached flecks.
        support = np.column_stack((project(positions[band], camera) * 32, log_depth[band] / 0.08))
        k_distance, _ = cKDTree(support).query(support[candidates[band]], k=8, p=np.inf)
        isolated[candidates] = k_distance[:, -1] > 1.0
    return isolated, [float(np.exp(low)), float(np.exp(high))], int(candidates.sum())


def clean(vertices, camera, photo_id):
    positions = columns(vertices, XYZ)
    logits = vertices["opacity"]
    alpha = expit(logits)
    scales = columns(vertices, SCALES)
    rotations = columns(vertices, ROTATION)
    finite = (
        np.isfinite(positions).all(axis=1) & np.isfinite(scales).all(axis=1)
        & np.isfinite(rotations).all(axis=1) & (np.linalg.norm(rotations, axis=1) > 0)
        & np.isfinite(columns(vertices, DC)).all(axis=1) & ~np.isnan(logits)
    )
    visible = finite & (alpha >= ALPHA_MIN)
    positive = visible & (positions[:, 2] > 0)
    if positive.sum() < 100:
        raise ValueError("Too few finite, visible splats with positive depth")
    isolated, limits, candidate_count = isolated_depth_tail(positions[positive], camera)
    keep = positive.copy()
    keep[positive] = ~isolated
    faint = np.zeros(len(positions), dtype=bool)
    if photo_id == "A1":
        # The foreground edge crossing the sleeve at the reel's first yaw
        # peak includes faint splats that still contribute to the EWA pass.
        x, y = project(positions, camera).T
        faint = (finite & (alpha >= .00392) & (alpha < ALPHA_MIN)
                 & (positions[:, 2] >= limits[0]) & (positions[:, 2] <= limits[1])
                 & (x > .24) & (x < .285) & (y > .695) & (y < .74))
    stats = {
        "invalidRemoved": int((~finite).sum()),
        "lowOpacityRemoved": int((finite & ~visible & ~faint).sum()),
        "nonPositiveDepthRemoved": int((visible & ~positive).sum()),
        "extremeDepthRemoved": int((positive & ~keep).sum()),
        "extremeDepthCandidateFenceMeters": limits,
        "extremeDepthCandidates": candidate_count,
        "positiveInfiniteOpacityLogits": int(np.isposinf(logits[keep]).sum()),
    }
    if faint.any():
        stats["protectedFaintSplats"] = int(faint.sum())
    return vertices[keep], positions[keep], alpha[keep], stats, vertices[faint]


def image_features(path, camera, window):
    with Image.open(path) as original:
        exif = original.getexif()
        lens_tags = {37386, 41989}
        calibration = "SHARP_EXIF" if lens_tags & (exif.keys() | exif.get_ifd(34665).keys()) else "SHARP_30MM_EQUIVALENT_FALLBACK"
        image = ImageOps.exif_transpose(original).convert("RGB")
    if image.size != (camera["width"], camera["height"]):
        raise ValueError(f"Image size disagrees with PLY: {path}")
    image.thumbnail((768, 768), Image.Resampling.LANCZOS)
    luminance = np.asarray(image, dtype=np.float32) @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32) / 255
    blurred = gaussian_filter(luminance, 1.0)
    gradient = np.hypot(*np.gradient(blurred))
    y, x = np.ogrid[:gradient.shape[0], :gradient.shape[1]]
    x, y = x / gradient.shape[1], y / gradient.shape[0]
    rim = (x < 0.17) | (x > 0.83) | (y < 0.23)
    left, top, right, bottom = window
    rim &= ~((x >= left) & (x <= right) & (y >= top) & (y <= bottom))
    rim &= (y < 0.65) & (y > 0.025) & (x > 0.025) & (x < 0.975)
    textured_fraction = float(np.mean(gradient[rim] > 0.018))
    brightness = float(np.median(luminance))
    background = {
        "gradientMedian": float(np.median(gradient[rim])),
        "gradientP90": float(np.quantile(gradient[rim], 0.90)),
        "texturedPixelFraction": textured_fraction,
        "imageMedianSrgbLuma": brightness,
        "lowBackgroundTexture": textured_fraction < 0.07,
    }
    return gradient, background, calibration


def scene_metrics(positions, uv, alpha, window, camera):
    in_frame = ((uv >= 0) & (uv <= 1)).all(axis=1)
    x0, y0, x1, y1 = window
    in_window = (uv[:, 0] >= x0) & (uv[:, 0] <= x1) & (uv[:, 1] >= y0) & (uv[:, 1] <= y1)
    # Reject faint occlusion-fill splats in the anchor calculation. Then choose one
    # front opaque depth per 96x96 screen bin so dense splats cannot dominate the median.
    opaque = in_window & (alpha >= 0.5)
    if opaque.sum() < 20:
        raise ValueError("Subject window has too few opaque splats")
    subject_uv = uv[opaque]
    subject_depth = positions[opaque, 2]
    cells = np.minimum((subject_uv * 96).astype(int), 95)
    cell_ids = cells[:, 1] * 96 + cells[:, 0]
    order = np.lexsort((subject_depth, cell_ids))
    _, nearest = np.unique(cell_ids[order], return_index=True)
    front_depth = subject_depth[order[nearest]]
    z = float(np.median(front_depth))
    anchor_uv = [(x0 + x1) / 2, (y0 + y1) / 2]
    u, v = anchor_uv[0] * camera["width"], anchor_uv[1] * camera["height"]
    pivot = [(u - camera["cx"]) * z / camera["fx"], (v - camera["cy"]) * z / camera["fy"], z]
    p05, visible_p50, p90 = quantiles(positions[in_frame & (alpha >= 0.5), 2])
    return pivot, {
        "frontP05": p05, "subjectP50": z, "farP90": p90, "frameP50": visible_p50,
        "subjectOpaqueCount": int(opaque.sum()), "subjectDepthCellCount": len(front_depth),
        "imageSize": [camera["width"],camera["height"]], "subjectWindowUv": list(window), "anchorUv": anchor_uv, "anchorPixel": [u, v],
    }


def camera_motion(positions, uv, alpha, pivot, camera, background, depths, photo_id):
    # First-order pixel drift under a camera orbit (equivalently rotate the scene
    # about its pivot). Estimate adverse border motion on both signed directions.
    border = ((uv >= 0) & (uv <= 1)).all(axis=1) & (alpha >= 0.5)
    sx = border & ((uv[:, 0] < 0.10) | (uv[:, 0] > 0.90))
    sy = border & ((uv[:, 1] < 0.10) | (uv[:, 1] > 0.90))
    x, y, z = positions.T
    dx, dy, dz = positions.T - np.asarray(pivot)[:, None]
    yaw_drift = (dz / z + x * dx / z**2) * camera["fx"] / camera["width"]
    pitch_drift = (-dz / z - y * dy / z**2) * camera["fy"] / camera["height"]
    yaw_rate = float(np.quantile(np.abs(yaw_drift[sx]), 0.85))
    pitch_rate = float(np.quantile(np.abs(pitch_drift[sy]), 0.85))
    near_leverage = depths["subjectP50"] / depths["frontP05"]
    near_factor = float(np.clip(2.7 / near_leverage, 0.62, 1))
    far_subject_factor = float(np.interp(depths["subjectP50"], [3.0, 8.0], [1.0, 0.62]))
    dark_factor = float(np.interp(background["imageMedianSrgbLuma"], [0.15, 0.35], [0.67, 1]))
    texture_factor = 0.82 if background["lowBackgroundTexture"] else 1.0
    scale = max(960 / camera["width"], 1280 / camera["height"]) * DEFAULT_ZOOM
    margins = (1 - np.array([960, 1280]) / (scale * np.array([camera["width"], camera["height"]]))) / 2
    yaw_bound = np.degrees(margins[0] / max(yaw_rate, 1e-6))
    pitch_bound = np.degrees(margins[1] / max(pitch_rate, 1e-6))
    factor = near_factor * dark_factor * texture_factor * far_subject_factor
    yaw = min(8.5, yaw_bound) * factor
    pitch = min(8, pitch_bound) * factor
    # Cover bounds prevent revealing the image rectangle. Interior disocclusions
    # at the glass / ceiling and cafe foreground require tighter tested limits.
    pitch_up = pitch
    if photo_id == "A2":
        pitch = min(pitch, 3.1)
    if photo_id == "B3":
        yaw = min(yaw, 5.4)
    return {
        "maxYawDeg": float(np.floor(yaw * 10) / 10),
        "maxPitchDeg": float(np.floor(pitch * 10) / 10),
        "maxPitchUpDeg": float(np.floor(pitch_up * 10) / 10),
        "coverMarginXY": margins.tolist(), "zoom": DEFAULT_ZOOM,
        "borderReprojectionP85FrameFractionPerRadian": {"yaw": yaw_rate, "pitch": pitch_rate},
        "factors": {
            "foregroundLeverage": near_factor, "farSubject": far_subject_factor,
            "darkImage": dark_factor, "lowTexture": texture_factor,
        },
        "lowBackgroundTexture": background["lowBackgroundTexture"],
        "stageHint": "emphasizeFrameLighting" if background["lowBackgroundTexture"] else "standard",
        "combinedMotion": "Use (yaw/maxYaw)^2 + (pitch/directionalPitchLimit)^2 <= 1.",
        "validation": "Analytic starting envelope. Check disocclusions in the stage renderer.",
    }


# Source-image windows for thin foregrounds and the surfaces revealed behind them.
DETAIL_WINDOWS = {
    "A1": [(0,.34,.53,.88)], "A2": [(0,.64,.87,1)],
    "A3": [(.1,.48,.8,.83)], "B3": [(.40,0,.73,.48),(.64,.53,.82,.96),(.125,.285,.365,.74),(.215,.72,.266,.999)],
}

def sample(positions, uv, alpha, gradient, photo_id, depths):
    if len(positions) <= SAMPLE_THRESHOLD:
        return np.arange(len(positions)), np.ones(len(positions)), np.ones(len(positions)), 1.0
    rng = np.random.default_rng(76971)
    gradient_pixels = (uv * np.asarray(gradient.shape[::-1])).T[::-1]
    edge = np.clip(map_coordinates(gradient, gradient_pixels, order=1, mode="nearest") / 0.07, 0, 1)
    z = positions[:, 2]
    cell_xy = np.clip((uv * 160).astype(int), 0, 159)
    tile = cell_xy[:, 1] * 160 + cell_xy[:, 0]
    near = np.full(160**2, np.inf)
    far = np.zeros(160**2)
    np.minimum.at(near, tile, z)
    np.maximum.at(far, tile, z)
    discontinuity = np.clip((far[tile] / near[tile] - 1) / .09, 0, 1)
    detail = np.zeros(len(z), bool)
    for left, top, right, bottom in [SUBJECT_WINDOWS[photo_id], *DETAIL_WINDOWS.get(photo_id, [])]:
        detail |= (uv[:,0]>=left)&(uv[:,0]<=right)&(uv[:,1]>=top)&(uv[:,1]<=bottom)
    weight = (0.8 + 0.2*alpha) * (1 + edge + discontinuity)
    weight *= np.where(z <= 1.25 * depths["subjectP50"], 2.8, 1.)
    # Splats beyond the cover viewport have little visibility even during orbit.
    # Keep context for rotation, but spend the foreground budget inside that band.
    width, height = depths["imageSize"]
    scale = max(960/width, 1280/height)*DEFAULT_ZOOM
    margin = (1-np.array([960/width,1280/height])/scale)/2
    distance = np.minimum(uv,1-uv) - margin
    visible_band = distance.min(axis=1) > -.055
    weight *= np.where(visible_band,1.,.4)
    weight[detail & visible_band] = 100
    if photo_id == "A2":
        # The near glass / sleeve occupies the lower half. A narrow band of
        # background around the crop still contributes to every extreme pose.
        rim = np.min(np.abs(distance),axis=1)
        weight += 5.5*np.exp(-.5*(rim/.055)**2)*visible_band
    # Calibrate a capped inclusion probability for every splat. Then use systematic
    # sampling in spatial/depth order with random order within cells. This gives an
    # exact count, avoids local holes and provides a per-splat retention estimate.
    low, high = 0.0, 1.0 / float(weight.min())
    for _ in range(34):
        middle = (low + high) / 2
        if np.minimum(1, middle * weight).sum(dtype=np.float64) < TARGET:
            low = middle
        else:
            high = middle
    probability = np.minimum(1, (low + high) / 2 * weight.astype(np.float64))
    cells = np.clip(np.floor(uv * 480), -1, 480).astype(int)
    depth_layer = np.searchsorted(np.quantile(positions[:, 2], [0.2, 0.4, 0.6, 0.8]), positions[:, 2])
    order = np.lexsort((rng.random(len(uv)), depth_layer, cells[:, 0], cells[:, 1]))
    cumulative = np.cumsum(probability[order])
    cumulative[-1] = TARGET
    picked = order[np.searchsorted(cumulative, rng.uniform(0.001, 0.999) + np.arange(TARGET))]
    picked.sort()

    # A factor sqrt(1/p) conserves tangent area in the limit. Taper the log gain
    # near image edges and leave the smallest principal axis unchanged.
    gain = np.minimum(np.log(MAX_TANGENT_GROWTH), -0.5 * np.log(probability[picked]))
    gain *= (1 - edge[picked]) * (1 - discontinuity[picked])
    protected = detail & visible_band
    retention = float(protected[picked].sum()/max(1,protected.sum()))
    return picked, probability[picked], np.exp(gain), retention


def write_web(path, source, growth, color_space, rest):
    fields = WEB_FIELDS[:9] + rest + WEB_FIELDS[9:]
    output = np.zeros(len(source), dtype=[(field, "<f4") for field in fields])
    for field in fields:
        if field in source.dtype.names:
            output[field] = source[field]
    output["opacity"] = np.minimum(output["opacity"], 16.0)
    if color_space == "linearRGB":
        rgb = columns(output, DC) * SH_C0 + 0.5
        srgb = np.where(rgb <= 0.0031308, 12.92 * rgb, 1.055 * np.maximum(rgb, 0) ** (1 / 2.4) - 0.055)
        for i, field in enumerate(DC):
            output[field] = (srgb[:, i] - 0.5) / SH_C0
    scales = columns(output, SCALES)
    thickness_axis = np.argmin(scales, axis=1)
    for axis, field in enumerate(SCALES):
        output[field] += np.where(thickness_axis != axis, np.log(growth), 0).astype(np.float32)

    temporary = path.with_suffix(".ply.tmp")
    PlyData([PlyElement.describe(output, "vertex")], text=False, byte_order="<").write(temporary)
    verified = PlyData.read(temporary)
    payload_size = temporary.stat().st_size
    with temporary.open("rb") as stream:
        while stream.readline() != b"end_header\n":
            if stream.tell() >= payload_size:
                raise ValueError(f"Missing PLY header terminator: {temporary}")
        header_bytes = stream.tell()
    if (
        [item.name for item in verified.elements] != ["vertex"] or verified.text or verified.byte_order != "<"
        or verified["vertex"].data.dtype != output.dtype or verified["vertex"].count != len(output)
        or payload_size != header_bytes + len(output) * output.dtype.itemsize
        or any(not np.isfinite(verified["vertex"][field]).all() for field in fields)
    ):
        raise ValueError(f"Web PLY verification failed: {path}")
    temporary.replace(path)
    return fields, quantiles(np.exp(columns(output, SCALES).max(axis=1)))


def distribution(positions, uv, alpha):
    inside = ((uv >= 0) & (uv <= 1)).all(axis=1)
    tile = np.minimum((uv[inside] * 8).astype(int), 7)
    counts = np.bincount(tile[:, 1] * 8 + tile[:, 0], minlength=64)
    return {
        "depthP05P50P90": quantiles(positions[:, 2]),
        "alphaP05P50P90": quantiles(alpha),
        "inFrameCount": int(inside.sum()),
        "inFrameTileCounts8x8": counts.reshape(8, 8).tolist(),
    }

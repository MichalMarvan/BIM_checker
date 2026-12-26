/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
// 2D helpers for profile outlines: rounded corners, centre lines with a thickness, containment.

// Per 90° corner; below the crease threshold, so that the rounding is shaded smooth.
const CORNER_STEPS = 4;

/**
 * Replaces corners of a polygon by arcs.
 * @param {number[][]} points
 * @param {Object<number, number|null>} radii - index of the corner → radius; missing or 0 = sharp
 */
export function roundCorners(points, radii) {
  const count = points.length;
  return points.flatMap((corner, i) => {
    let radius = radii[i];
    if (!(radius > 0)) {
      return [corner];
    }
    const before = points[(i + count - 1) % count], after = points[(i + 1) % count];
    const u = [before[0] - corner[0], before[1] - corner[1]], v = [after[0] - corner[0], after[1] - corner[1]];
    const lu = Math.hypot(...u), lv = Math.hypot(...v);
    if (!(lu > 0 && lv > 0)) {
      return [corner];
    }
    const half = Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1]) / (lu * lv)))) / 2;
    if (half < 1e-3 || half > Math.PI / 2 - 1e-3) {
      return [corner];
    }
    // Radii that do not fit are reduced, two arcs may share one edge.
    const limit = Math.min(radii[(i + count - 1) % count] > 0 ? lu / 2 : lu, radii[(i + 1) % count] > 0 ? lv / 2 : lv);
    const reach = Math.min(radius / Math.tan(half), limit);
    radius = reach * Math.tan(half);
    const start = [corner[0] + u[0] / lu * reach, corner[1] + u[1] / lu * reach];
    const end = [corner[0] + v[0] / lv * reach, corner[1] + v[1] / lv * reach];
    const toCenter = [u[0] / lu + v[0] / lv, u[1] / lu + v[1] / lv];
    const scale = radius / Math.sin(half) / Math.hypot(...toCenter);
    const center = [corner[0] + toCenter[0] * scale, corner[1] + toCenter[1] * scale];
    const from = Math.atan2(start[1] - center[1], start[0] - center[0]);
    let sweep = Math.atan2(end[1] - center[1], end[0] - center[0]) - from;
    if (sweep > Math.PI) {
      sweep -= Math.PI * 2;
    }
    if (sweep < -Math.PI) {
      sweep += Math.PI * 2;
    }
    return Array.from({ length: CORNER_STEPS + 1 }, (_, k) => {
      const angle = from + sweep * k / CORNER_STEPS;
      return [center[0] + radius * Math.cos(angle), center[1] + radius * Math.sin(angle)];
    });
  });
}

/** Outline of an open polyline with a constant thickness (IfcCenterLineProfileDef). */
export function thickenPolyline(points, thickness) {
  const line = points.filter((p, i) => i === 0 || Math.hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1]) > 1e-9);
  if (line.length < 2 || !(thickness > 0)) {
    return null;
  }
  const normals = line.slice(1).map((p, i) => {
    const d = [p[0] - line[i][0], p[1] - line[i][1]], length = Math.hypot(...d);
    return [-d[1] / length, d[0] / length];
  });
  const side = sign => line.map((p, i) => {
    const a = normals[Math.max(0, i - 1)], b = normals[Math.min(normals.length - 1, i)];
    // Mitre: the sum of the normals scaled so that both offsets are met.
    const factor = sign * thickness / 2 / Math.max(0.1, 1 + a[0] * b[0] + a[1] * b[1]);
    return [p[0] + (a[0] + b[0]) * factor, p[1] + (a[1] + b[1]) * factor];
  });
  return [...side(-1), ...side(1).reverse()];
}

/** True when polygon `inner` lies inside `outer` and their outlines do not meet. */
export function polygonInside(inner, outer) {
  return !outlinesMeet(inner, outer) && pointInside(inner[0], outer);
}

/** True when the polygons have no common area and their outlines do not meet. */
export function polygonsApart(a, b) {
  return !outlinesMeet(a, b) && !pointInside(a[0], b) && !pointInside(b[0], a);
}

function outlinesMeet(a, b) {
  const side = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const size = Math.max(...[...a, ...b].map(p => Math.max(Math.abs(p[0] - a[0][0]), Math.abs(p[1] - a[0][1]))));
  const eps = size * size * 1e-9;
  return a.some((p, i) => {
    const q = a[(i + 1) % a.length];
    return b.some((r, k) => {
      const s = b[(k + 1) % b.length];
      if (Math.max(p[0], q[0]) < Math.min(r[0], s[0]) || Math.max(r[0], s[0]) < Math.min(p[0], q[0])
        || Math.max(p[1], q[1]) < Math.min(r[1], s[1]) || Math.max(r[1], s[1]) < Math.min(p[1], q[1])) {
        return false;
      }
      const rs = [side(p, q, r), side(p, q, s)], pq = [side(r, s, p), side(r, s, q)];
      return !(rs.every(v => v > eps) || rs.every(v => v < -eps) || pq.every(v => v > eps) || pq.every(v => v < -eps));
    });
  });
}

function pointInside([x, y], polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i], [xj, yj] = polygon[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

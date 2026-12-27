/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
// Solids made of a profile carried along a path: revolved, tapered, swept
// along a curve on a surface, and round bars and pipes.
import * as THREE from '../../../vendor/three/three.module.js';
import { splitParams } from '../parser/step-parser.js';
import { parseRef, planeAngleScale } from './step-helpers.js';
import { geometryFromPositionsIndices, resolveProfilePoints } from './mesh-types.js';
import { curve, curvePoints, entity, frame, isGiven, number, params, requireValue, section, vector } from './curves.js';
import { normalAt, parametersOf, surface } from './surfaces.js';

const DISK_SEGMENTS = 16;
const MAX_POINTS = 2000000;

const signedArea = ring => ring.reduce((sum, [x, y], i) => {
  const [p, q] = ring[(i + 1) % ring.length], [ox, oy] = ring[0];
  return sum + (x - ox) * (q - oy) - (p - ox) * (y - oy);
}, 0) / 2;

/** Areas of a profile as rings: the outer one counterclockwise, holes clockwise. */
function areasOf(index, id) {
  const profile = resolveProfilePoints(index, id);
  requireValue(profile, 'Unsupported profile');
  return [profile, ...(profile.more || [])].map(({ outer, holes }) => [outer, ...holes]
    .map(ring => ring.filter((p, i) => Math.hypot(p[0] - ring[(i + 1) % ring.length][0], p[1] - ring[(i + 1) % ring.length][1]) > 1e-9))
    .filter((ring, i) => i === 0 || ring.length >= 3)
    .map((ring, i) => {
      requireValue(ring.length >= 3);
      return signedArea(ring) > 0 === (i === 0) ? ring : [ring[0], ...ring.slice(1).reverse()];
    }));
}

/** Same number of points in both rings, matched by their distance along the outline. */
function matched(a, b) {
  if (a.length === b.length) {
    return [a, b];
  }
  // Both outlines have to begin on the same side.
  const middle = ring => [0, 1].map(k => ring.reduce((sum, p) => sum + p[k], 0) / ring.length);
  const [ca, cb] = [middle(a), middle(b)];
  const toward = [a[0][0] - ca[0], a[0][1] - ca[1]];
  const side = p => ((p[0] - cb[0]) * toward[0] + (p[1] - cb[1]) * toward[1]) / (Math.hypot(p[0] - cb[0], p[1] - cb[1]) || 1);
  const first = b.reduce((best, p, i) => (side(p) > side(b[best]) ? i : best), 0);
  b = [...b.slice(first), ...b.slice(0, first)];
  const stations = ring => {
    const at = [0];
    ring.forEach((p, i) => {
      const q = ring[(i + 1) % ring.length];
      at.push(at[i] + Math.hypot(q[0] - p[0], q[1] - p[1]));
    });
    return at.map(s => s / at[at.length - 1]);
  };
  const [sa, sb] = [stations(a), stations(b)];
  const all = [...sa, ...sb].sort((p, q) => p - q).filter((s, i, list) => s < 1 - 1e-9 && (i === 0 || s - list[i - 1] > 1e-9));
  const sample = (ring, at) => all.map(s => {
    let i = 0;
    while (at[i + 1] < s - 1e-12) {
      i++;
    }
    const p = ring[i], q = ring[(i + 1) % ring.length], t = (s - at[i]) / (at[i + 1] - at[i]);
    return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
  });
  return [sample(a, sa), sample(b, sb)];
}

/**
 * Closed mesh from one area carried through several positions.
 * @param {number[][][]} rings - outline of the area with its holes
 * @param {number} count - number of positions
 * @param {function(number[], number, number, number): THREE.Vector3} place - (point, position, ring, index) → space
 * @param {boolean} closed - the last position is the first one again
 */
function loft(mesh, rings, count, place, closed) {
  const size = rings.reduce((sum, ring) => sum + ring.length, 0), base = mesh.positions.length / 3, from = mesh.indices.length;
  requireValue(base + size * count < MAX_POINTS, 'Tessellation budget exceeded');
  for (let k = 0; k < count; k++) {
    rings.forEach((ring, r) => ring.forEach((p, i) => mesh.positions.push(...place(p, k, r, i).toArray())));
  }
  const at = (k, i) => base + (closed ? k % count : k) * size + i;
  let offset = 0;
  for (const ring of rings) {
    for (let k = 0; k < (closed ? count : count - 1); k++) {
      ring.forEach((_, i) => {
        const a = offset + i, b = offset + (i + 1) % ring.length;
        mesh.indices.push(at(k, a), at(k, b), at(k + 1, b), at(k, a), at(k + 1, b), at(k + 1, a));
      });
    }
    offset += ring.length;
  }
  if (!closed) {
    const [outer, ...holes] = rings.map(ring => ring.map(p => new THREE.Vector2(...p)));
    for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(outer, holes)) {
      mesh.indices.push(at(0, c), at(0, b), at(0, a), at(count - 1, a), at(count - 1, b), at(count - 1, c));
    }
  }
  if (volume(mesh, from) < 0) {
    for (let i = from; i < mesh.indices.length; i += 3) {
      [mesh.indices[i + 1], mesh.indices[i + 2]] = [mesh.indices[i + 2], mesh.indices[i + 1]];
    }
  }
}

function volume({ positions, indices }, from) {
  const at = i => [0, 1, 2].map(k => positions[indices[i] * 3 + k] - positions[indices[from] * 3 + k]);
  let sum = 0;
  for (let i = from; i < indices.length; i += 3) {
    const a = at(i), b = at(i + 1), c = at(i + 2);
    sum += a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  return sum;
}

function finish({ positions, indices }) {
  requireValue(positions.every(Number.isFinite));
  const kept = [];
  for (let i = 0; i < indices.length; i += 3) {
    const corner = k => positions.slice(indices[i + k] * 3, indices[i + k] * 3 + 3);
    const [a, b, c] = [corner(0), corner(1), corner(2)];
    const same = (p, q) => p.every((v, k) => v === q[k]);
    if (!same(a, b) && !same(b, c) && !same(c, a)) {
      kept.push(indices[i], indices[i + 1], indices[i + 2]);
    }
  }
  const g = geometryFromPositionsIndices(positions, kept);
  g?.computeBoundingBox();
  return g;
}

const attempt = build => (entityIndex, expressId) => {
  try {
    const mesh = { positions: [], indices: [] };
    build(entityIndex, expressId, mesh);
    return finish(mesh);
  } catch {
    return null;
  }
};

/** Pairs of areas at both ends of a tapered solid; without the second profile both are the same. */
function endAreas(index, startId, endId) {
  const start = areasOf(index, startId), end = endId ? areasOf(index, endId) : start;
  requireValue(start.length === end.length && start.every((rings, i) => rings.length === end[i].length), 'Profiles do not correspond');
  return start.map((rings, i) => {
    const pairs = rings.map((ring, r) => matched(ring, end[i][r]));
    return { start: pairs.map(p => p[0]), end: pairs.map(p => p[1]) };
  });
}

const between = (p, q, t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];

/** IfcExtrudedAreaSolidTapered (SweptArea, Position, ExtrudedDirection, Depth, EndSweptArea) */
export const taperedExtrusionToGeometry = attempt((index, id, mesh) => {
  const p = params(index, id, 'IFCEXTRUDEDAREASOLIDTAPERED');
  const matrix = frame(index, p[1]), step = vector(index, parseRef(p[2]), 'IFCDIRECTION').normalize().multiplyScalar(number(p[3]));
  requireValue(Math.abs(step.z) > 1e-9);
  for (const { start, end } of endAreas(index, parseRef(p[0]), parseRef(p[4]))) {
    loft(mesh, start, 2, (point, k, r, i) => {
      const [x, y] = k ? end[r][i] : point;
      return new THREE.Vector3(x, y, 0).addScaledVector(step, k).applyMatrix4(matrix);
    }, false);
  }
});

/**
 * IfcRevolvedAreaSolid (SweptArea, Position, Axis, Angle) and the tapered one with EndSweptArea.
 * The place of the axis matters: curved members are turned about an axis far away.
 */
export const revolvedAreaSolidToGeometry = attempt((index, id, mesh) => {
  const e = entity(index, id), p = splitParams(e.params);
  requireValue(e.type === 'IFCREVOLVEDAREASOLID' || e.type === 'IFCREVOLVEDAREASOLIDTAPERED');
  const matrix = frame(index, p[1]), axis = params(index, parseRef(p[2]), 'IFCAXIS1PLACEMENT');
  const origin = vector(index, parseRef(axis[0]));
  const direction = isGiven(axis[1]) ? vector(index, parseRef(axis[1]), 'IFCDIRECTION').normalize() : new THREE.Vector3(0, 0, 1);
  const full = 2 * Math.PI, given = number(p[3]) * planeAngleScale(index);
  const angle = given === 0 ? full : Math.max(-full, Math.min(full, given));
  const closed = Math.abs(Math.abs(angle) - full) < 1e-6 && !isGiven(p[4]);
  const steps = Math.max(2, Math.min(96, Math.ceil(Math.abs(angle) / full * 48)));
  for (const { start, end } of endAreas(index, parseRef(p[0]), parseRef(p[4]))) {
    loft(mesh, start, closed ? steps : steps + 1, (point, k, r, i) => {
      const [x, y] = between(point, end[r][i], k / steps);
      return new THREE.Vector3(x, y, 0).sub(origin).applyAxisAngle(direction, angle * k / steps).add(origin).applyMatrix4(matrix);
    }, closed);
  }
});

/** Directrix as distinct points; trims outside of the curve mean its end. */
function pathPoints(index, id, startParameter, endParameter) {
  let c = curve(index, id);
  requireValue(!c.unbounded || (isGiven(startParameter) && isGiven(endParameter)));
  const own = c.fromParameter || (u => u / c.span);
  const limit = t => (c.unbounded ? t : Math.max(0, Math.min(1, t)));
  const from = isGiven(startParameter) ? limit(own(number(startParameter))) : 0;
  const to = isGiven(endParameter) ? limit(own(number(endParameter))) : 1;
  if (Number.isFinite(from) && Number.isFinite(to) && to - from > 1e-9 && (from > 1e-9 || to < 1 - 1e-9 || c.unbounded)) {
    c = section({ ...c, periodic: false }, from, to);
  }
  const all = curvePoints(c), size = Math.max(...all.map(p => p.distanceTo(all[0])));
  const points = all.filter((p, i) => i === 0 || p.distanceTo(all[i - 1]) > size * 1e-9);
  const closed = points.length > 3 && points[0].distanceTo(points[points.length - 1]) <= size * 1e-6;
  if (closed) {
    points.pop();
  }
  requireValue(points.length >= 2);
  return { points, closed };
}

/**
 * Positions of a profile along a path. Sides stay parallel with the path and
 * meet in the plane halving every corner.
 * @param {function(THREE.Vector3, THREE.Vector3): THREE.Vector3} axisX - (tangent, point) → direction of the profile x
 */
function carry({ points, closed }, axisX) {
  const n = points.length, last = closed ? n : n - 1;
  const tangents = Array.from({ length: last }, (_, i) => points[(i + 1) % n].clone().sub(points[i]).normalize());
  return points.map((point, i) => {
    const before = tangents[i - 1] || (closed ? tangents[last - 1] : tangents[0]), after = tangents[i] || before;
    const middle = before.clone().add(after);
    // A path turning back on itself has no such plane.
    const normal = middle.lengthSq() > 0.02 ? middle.normalize() : before.clone();
    const x = axisX(before, point), y = new THREE.Vector3().crossVectors(before, x);
    return ([a, b]) => {
      const offset = x.clone().multiplyScalar(a).addScaledVector(y, b);
      return offset.addScaledVector(before, -offset.dot(normal) / before.dot(normal)).add(point);
    };
  });
}

/** Rotation-free axes along a path, for round profiles. */
function steadyAxis() {
  let x = null;
  return tangent => {
    x = x ? x.clone() : new THREE.Vector3(...(Math.abs(tangent.z) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
    x.addScaledVector(tangent, -x.dot(tangent));
    if (x.lengthSq() < 1e-12) {
      x.set(tangent.y, tangent.z, tangent.x).addScaledVector(tangent, -(tangent.x * tangent.y + tangent.y * tangent.z + tangent.z * tangent.x));
    }
    return x.normalize();
  };
}

/** Corners of a polyline replaced by arcs. */
function withFillets(points, radius) {
  return points.flatMap((corner, i) => {
    if (i === 0 || i === points.length - 1) {
      return [corner];
    }
    const u = points[i - 1].clone().sub(corner).normalize(), v = points[i + 1].clone().sub(corner).normalize();
    const half = u.angleTo(v) / 2;
    if (half > Math.PI / 2 - 1e-4 || half < 1e-3) {
      return [corner];
    }
    const reach = radius / Math.tan(half), center = corner.clone().addScaledVector(u.clone().add(v).normalize(), radius / Math.sin(half));
    const a = corner.clone().addScaledVector(u, reach).sub(center), b = corner.clone().addScaledVector(v, reach).sub(center);
    const turn = Math.PI - 2 * half, axis = new THREE.Vector3().crossVectors(a, b).normalize(), parts = Math.max(2, Math.ceil(turn / (Math.PI / 16)));
    return Array.from({ length: parts + 1 }, (_, k) => a.clone().applyAxisAngle(axis, turn * k / parts).add(center));
  });
}

/** IfcSweptDiskSolid (Directrix, Radius, InnerRadius, StartParam, EndParam), polygonal with FilletRadius */
export const sweptDiskSolidToGeometry = attempt((index, id, mesh) => {
  const e = entity(index, id), p = splitParams(e.params);
  requireValue(e.type === 'IFCSWEPTDISKSOLID' || e.type === 'IFCSWEPTDISKSOLIDPOLYGONAL');
  const radius = number(p[1]), inner = isGiven(p[2]) ? number(p[2]) : 0;
  requireValue(radius > 0 && inner < radius);
  const path = pathPoints(index, parseRef(p[0]), p[3], p[4]);
  if (isGiven(p[5]) && number(p[5]) > 0 && !path.closed) {
    path.points = withFillets(path.points, number(p[5]));
  }
  const circle = (r, turn) => Array.from({ length: DISK_SEGMENTS }, (_, i) => {
    const angle = turn * i / DISK_SEGMENTS * 2 * Math.PI;
    return [r * Math.cos(angle), r * Math.sin(angle)];
  });
  const positions = carry(path, steadyAxis());
  loft(mesh, [circle(radius, 1), ...(inner > 0 ? [circle(inner, -1)] : [])], positions.length, (point, k) => positions[k](point), path.closed);
});

/**
 * IfcSurfaceCurveSweptAreaSolid (…, ReferenceSurface), IfcFixedReferenceSweptAreaSolid and
 * IfcDirectrixDerivedReferenceSweptAreaSolid (…, FixedReference):
 * (SweptArea, Position, Directrix, StartParam, EndParam, reference)
 */
export const sweptAreaSolidToGeometry = attempt((index, id, mesh) => {
  const e = entity(index, id), p = splitParams(e.params), matrix = frame(index, p[1]);
  const path = pathPoints(index, parseRef(p[2]), p[3], p[4]);
  let reference;
  if (e.type === 'IFCSURFACECURVESWEPTAREASOLID') {
    const s = surface(index, parseRef(p[5]), path.points);
    const tolerance = Math.max(1e-6, new THREE.Box3().setFromPoints(path.points).getSize(new THREE.Vector3()).length() * 1e-2);
    let previous;
    reference = point => {
      previous = parametersOf(s, point, previous, tolerance);
      return normalAt(s, previous);
    };
  } else {
    const fixed = vector(index, parseRef(p[5]), 'IFCDIRECTION').normalize();
    reference = () => fixed.clone();
  }
  const positions = carry(path, (tangent, point) => {
    const x = reference(point);
    x.addScaledVector(tangent, -x.dot(tangent));
    requireValue(x.lengthSq() > 1e-12, 'Reference along the directrix');
    return x.normalize();
  });
  for (const rings of areasOf(index, parseRef(p[0]))) {
    loft(mesh, rings, positions.length, (point, k) => positions[k](point).applyMatrix4(matrix), path.closed);
  }
});

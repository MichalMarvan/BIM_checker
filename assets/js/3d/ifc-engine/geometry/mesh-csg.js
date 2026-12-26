/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
// Boolean operations of two triangle meshes in any shape and position. Used for openings
// (IfcRelVoidsElement) and for boolean results the exact special cases do not cover.
//
// Method: triangles of each mesh are split along the triangles of the other one they touch, every
// piece is then classified as inside, outside or on the surface by the winding number of its
// centroid. Only triangles near the other mesh are touched, the rest is copied. T-junctions the
// splitting leaves are repaired, so results can be cut again.
//
// Everything runs in doubles in a frame centred at the second mesh.

import * as THREE from '../../../vendor/three/three.module.js';
import { buildGeometry, dropSlivers } from './boolean-extra.js';

// Above this many triangle pairs the caller keeps its approximation instead of freezing the page.
const MAX_WORK = 1e8;

// Faces closer than this part of the size of the first mesh count as lying in one plane. Exporters
// round, and a cut a hundredth of a millimetre off a face would otherwise leave slits and skins.
const SNAP = 5e-6;

// Exporters often cut the body themselves and still list the opening. Two samplings of one round
// hole then differ by up to this part of its diameter; that is no material worth cutting.
const SAMPLING = 1e-2;
const ROUND_FROM = 32; // triangles; simpler cutters have no curved faces

const OUTSIDE = 0;
const INSIDE = 1;
const ON_SAME = 2;
const ON_OPPOSITE = 3;

/** Which pieces stay: [of the first mesh, of the second mesh, second one turned inside out]. */
const RULES = {
  DIFFERENCE: { first: [OUTSIDE, ON_OPPOSITE], second: [INSIDE], flip: true },
  UNION: { first: [OUTSIDE, ON_SAME], second: [OUTSIDE], flip: false },
  INTERSECTION: { first: [INSIDE, ON_SAME], second: [INSIDE], flip: false }
};

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/**
 * @param {'DIFFERENCE'|'UNION'|'INTERSECTION'} operator
 * @param {THREE.BufferGeometry} first
 * @param {THREE.BufferGeometry} second
 * @returns {{geometry: THREE.BufferGeometry|null, changed: boolean}|null} null = not solvable
 *   (an operand is not a solid, too much work); geometry null = empty result
 */
export function meshBoolean(operator, first, second) {
  const raw = readPoints(second, null, [0, 0, 0]);
  if (!raw) {
    return null;
  }
  const box = boundsOf(raw);
  const origin = [0, 1, 2].map(k => (box[k] + box[k + 3]) / 2);
  const a = readSolid(first, null, origin);
  const b = readSolid(second, null, origin);
  if (!a || !b || !b.closed || (!a.closed && operator !== 'DIFFERENCE')) {
    return null;
  }
  return combine(operator, a, [b], origin, first);
}

/**
 * Subtracts any number of solids from one mesh. Solids that do not overlap each other are
 * subtracted together, which keeps the number of fragments low.
 * @param {THREE.BufferGeometry} first
 * @param {{geometry: THREE.BufferGeometry, matrix: THREE.Matrix4}[]} cutters - matrix leads from
 *   the frame of the cutter to the frame of the first mesh
 * @returns {{geometry: THREE.BufferGeometry|null, applied: number, failed: number}}
 */
export function subtractAll(first, cutters) {
  let geometry = first;
  let applied = 0;
  let failed = 0;
  const hostPoints = readPoints(first, null, [0, 0, 0]);
  if (!hostPoints) {
    return { geometry, applied, failed: cutters.length };
  }
  const hostBox = boundsOf(hostPoints);
  const origin = [0, 1, 2].map(k => (hostBox[k] + hostBox[k + 3]) / 2);
  const localBox = hostBox.map((v, k) => v - origin[k % 3]);
  const batches = [];
  for (const cutter of cutters) {
    const solid = readSolid(cutter.geometry, cutter.matrix, origin);
    if (!solid) {
      failed++;
      continue;
    }
    if (!overlaps(solid.box, localBox, 0)) {
      continue;
    }
    if (!solid.closed) {
      failed++;
      continue;
    }
    const batch = batches.find(others => !others.some(other => overlaps(other.box, solid.box, diagonal(localBox) * 1e-6)));
    if (batch) {
      batch.push(solid);
    } else {
      batches.push([solid]);
    }
  }
  for (const batch of batches) {
    const result = combine('DIFFERENCE', readSolid(geometry, null, origin), batch, origin, geometry);
    if (!result) {
      failed += batch.length;
    } else if (result.changed) {
      applied += batch.length;
      ({ geometry } = result);
    }
    if (!geometry) {
      break;
    }
  }
  return { geometry, applied, failed };
}

/** @param {object[]} operands - second operand, solids that do not overlap each other */
function combine(operator, a, operands, origin, first) {
  const rule = RULES[operator];
  if (!rule || !a) {
    return null;
  }
  const snap = diagonal(a.box) * SNAP;
  let solids = operands.map(solid => snapToFaces(solid, a, snap));
  if (operator === 'DIFFERENCE' && a.closed) {
    solids = solids.filter(solid => !isAlreadyCut(a, solid, Math.max(snap * 4, samplingError(solid))));
    if (solids.length === 0) {
      return { geometry: first, changed: false };
    }
  }
  // Positions come from Float32 buffers, so the noise scales with the larger mesh.
  const eps = Math.max(...solids.map(solid => diagonal(solid.box) * 1e-6), diagonal(a.box) * 3e-7);
  const count = solids.reduce((sum, solid) => sum + solid.triangles.length, 0);
  const nearCount = a.triangles.filter(triangle => solids.some(solid => overlaps(triangle.box, solid.box, eps))).length;
  if ((nearCount + a.triangles.length) * count > MAX_WORK) {
    return null;
  }
  const kept = [];
  let changed = false;
  const removed = new Map(solids.map(solid => [solid, { volume: 0, area: 0, flux: [0, 0, 0], skin: 0 }]));
  for (const solid of solids) {
    for (const triangle of solid.triangles) {
      triangle.owner = solid;
    }
  }
  const take = (triangles, others, wanted, flip) => {
    for (const triangle of triangles) {
      const touched = others.filter(other => overlaps(triangle.box, other.box, eps));
      if (touched.length === 0) {
        if (wanted.includes(OUTSIDE)) {
          kept.push(triangle.points);
        } else {
          changed = true;
        }
        continue;
      }
      const cutters = touched.flatMap(other => other.triangles.filter(cutter => overlaps(triangle.box, cutter.box, eps)));
      const pieces = split(triangle, cutters, eps);
      const good = pieces.filter(piece => {
        const { side, solid } = classify(piece, triangle.normal, cutters, touched, eps);
        if (side === INSIDE || (side === ON_SAME && !flip)) {
          measure(removed.get(triangle.owner || solid), piece, !!triangle.owner);
        }
        return wanted.includes(side);
      });
      if (good.length !== pieces.length) {
        changed = true;
      }
      for (const polygon of good.length === pieces.length ? [triangle.points] : good) {
        kept.push(flip ? [...polygon].reverse() : polygon);
      }
    }
  };
  take(a.triangles, solids, rule.first, false);
  const fromFirst = kept.length;
  // The walls of a cut need a solid; an open surface is only trimmed.
  if (a.closed) {
    for (const solid of solids) {
      take(solid.triangles, [a], rule.second, rule.flip);
    }
  }
  if (operator === 'DIFFERENCE' && a.closed) {
    const real = solids.filter(solid => {
      const { volume, area, flux, skin } = removed.get(solid);
      if (area === 0) {
        // A part swallowed whole has a closed surface; a lone face is a flaw of the mesh.
        return Math.sqrt(dot(flux, flux)) <= skin * 1e-3;
      }
      return 2 * volume > area * samplingError(solid) * 0.6; // mean of the sampling error
    });
    if (real.length < solids.length) {
      return real.length ? combine(operator, a, real, origin, first) : { geometry: first, changed: false };
    }
  }
  if (operator === 'DIFFERENCE' && kept.length === fromFirst && fromFirst === a.triangles.length) {
    return { geometry: first, changed: false };
  }
  if (kept.length === 0) {
    return { geometry: null, changed: true };
  }
  const geometry = assemble(kept, origin, eps, first);
  return geometry ? { geometry, changed } : null;
}

/**
 * Material of a half space (see resolveHalfSpace) as a closed mesh. It is infinite, so it is made
 * only as large as needed to cover the body it is combined with.
 */
export function halfSpaceGeometry(halfSpace, bodyBox) {
  const { keepPlane } = halfSpace;
  const corners = [];
  for (let i = 0; i < 8; i++) {
    corners.push(new THREE.Vector3(i & 1 ? bodyBox.max.x : bodyBox.min.x, i & 2 ? bodyBox.max.y : bodyBox.min.y, i & 4 ? bodyBox.max.z : bodyBox.min.z));
  }
  const { matrix, polygon } = halfSpace.boundary || squareAround(bodyBox, keepPlane);
  const axis = new THREE.Vector3().setFromMatrixColumn(matrix, 2).normalize();
  const slope = axis.dot(keepPlane.n);
  if (Math.abs(slope) < 1e-6) {
    return null; // the prism runs along the plane
  }
  const base = polygon.map(([x, y]) => new THREE.Vector3(x, y, 0).applyMatrix4(matrix));
  const onPlane = base.map(p => p.clone().addScaledVector(axis, keepPlane.o.clone().sub(p).dot(keepPlane.n) / slope));
  // Removed material lies on the side opposite to keepPlane.n.
  const direction = slope > 0 ? -1 : 1;
  const heights = corners.map(corner => corner.dot(axis) * direction);
  const size = bodyBox.max.distanceTo(bodyBox.min) || 1;
  const top = Math.max(...heights, ...onPlane.map(p => p.dot(axis) * direction)) + size;
  const far = onPlane.map(p => p.clone().addScaledVector(axis, (top - p.dot(axis) * direction) * direction));

  const center = corners[0].clone().add(corners[7]).multiplyScalar(0.5);
  const positions = [...onPlane, ...far].flatMap(p => p.clone().sub(center).toArray());
  const n = polygon.length;
  const index = [];
  for (const [i, j, k] of THREE.ShapeUtils.triangulateShape(polygon.map(p => new THREE.Vector2(p[0], p[1])), [])) {
    index.push(i, k, j, n + i, n + j, n + k);
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    index.push(i, j, n + j, i, n + j, n + i);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float64Array(positions), 3));
  geometry.setIndex(index);
  geometry.userData.localOrigin = center.toArray();
  return geometry;
}

function squareAround(box, { n, o }) {
  const center = box.getCenter(new THREE.Vector3());
  const half = box.getSize(new THREE.Vector3()).length() || 1;
  center.addScaledVector(n, o.clone().sub(center).dot(n));
  const side = new THREE.Vector3(...(Math.abs(n.x) < 0.9 ? [1, 0, 0] : [0, 1, 0])).cross(n).normalize();
  const matrix = new THREE.Matrix4().makeBasis(side, n.clone().cross(side), n).setPosition(center);
  return { matrix, polygon: [[-half, -half], [half, -half], [half, half], [-half, half]] };
}

// ---------------------------------------------------------------- reading

function readPoints(geometry, matrix, origin) {
  const attribute = geometry.getAttribute('position');
  if (!attribute || attribute.count < 3) {
    return null;
  }
  const local = geometry.userData?.localOrigin || [0, 0, 0];
  const array = attribute.array;
  const e = matrix?.elements;
  const points = new Array(attribute.count);
  for (let i = 0; i < points.length; i++) {
    const x = array[i * 3] + local[0], y = array[i * 3 + 1] + local[1], z = array[i * 3 + 2] + local[2];
    const p = e
      ? [e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]]
      : [x, y, z];
    points[i] = sub(p, origin);
    if (!Number.isFinite(points[i][0] + points[i][1] + points[i][2])) {
      return null;
    }
  }
  return points;
}

/** Triangles with outward normals; `closed` tells whether the mesh encloses a volume. */
function readSolid(geometry, matrix, origin) {
  const points = readPoints(geometry, matrix, origin);
  if (!points) {
    return null;
  }
  const index = geometry.index?.array;
  const count = Math.floor((index ? index.length : points.length) / 3);
  const color = geometry.getAttribute('color');
  const triangles = [];
  const areaSum = [0, 0, 0];
  let area = 0;
  let volume = 0;
  for (let t = 0; t < count; t++) {
    const ids = [0, 1, 2].map(k => (index ? index[t * 3 + k] : t * 3 + k));
    const corners = ids.map(i => points[i]);
    const normal = cross(sub(corners[1], corners[0]), sub(corners[2], corners[0]));
    const length = Math.sqrt(dot(normal, normal));
    if (!(length > 0)) {
      continue;
    }
    for (let k = 0; k < 3; k++) {
      areaSum[k] += normal[k];
    }
    area += length;
    volume += dot(corners[0], cross(corners[1], corners[2]));
    if (color) {
      corners.color = [color.getX(ids[0]), color.getY(ids[0]), color.getZ(ids[0])];
    }
    triangles.push({ points: corners, normal: normal.map(v => v / length), box: boundsOf(corners) });
  }
  if (!triangles.length) {
    return null;
  }
  const closed = Math.sqrt(dot(areaSum, areaSum)) < area * 1e-4 && Math.abs(volume) > 0;
  if (closed && volume < 0) {
    for (const triangle of triangles) {
      const { color: own } = triangle.points;
      triangle.points = [...triangle.points].reverse();
      triangle.points.color = own;
      triangle.normal = triangle.normal.map(v => -v);
    }
  }
  return { triangles, closed, box: boundsOf(points) };
}

function boundsOf(points) {
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const p of points) {
    for (let k = 0; k < 3; k++) {
      box[k] = Math.min(box[k], p[k]);
      box[k + 3] = Math.max(box[k + 3], p[k]);
    }
  }
  return box;
}

const diagonal = box => Math.hypot(box[3] - box[0], box[4] - box[1], box[5] - box[2]);

function overlaps(a, b, eps) {
  return a[0] <= b[3] + eps && b[0] <= a[3] + eps
        && a[1] <= b[4] + eps && b[1] <= a[4] + eps
        && a[2] <= b[5] + eps && b[2] <= a[5] + eps;
}

const contains = (box, p) => [0, 1, 2].every(k => p[k] >= box[k] && p[k] <= box[k + 3]);

function samplingError({ triangles, box }) {
  const diameter = [0, 1, 2].map(k => box[k + 3] - box[k]).sort((p, q) => p - q)[1];
  return triangles.length > ROUND_FROM ? diameter * SAMPLING : 0;
}

/** True when a convex cutter made smaller by `margin` contains no material of the body. */
function isAlreadyCut(body, cutter, margin) {
  const faces = [];
  for (const { normal, points } of cutter.triangles) {
    const offset = dot(normal, points[0]);
    if (!faces.some(face => Math.abs(face.offset - offset) < margin * 0.01 && dot(face.normal, normal) > 1 - 1e-9)) {
      faces.push({ normal, offset });
    }
  }
  const corners = cutter.triangles.flatMap(triangle => triangle.points);
  if (corners.length * faces.length > 1e6 || corners.some(p => faces.some(face => dot(face.normal, p) > face.offset + margin * 0.01))) {
    return false; // not convex
  }
  const core = [0, 1, 2].map(k => corners.reduce((sum, p) => sum + p[k], 0) / corners.length);
  if (faces.some(face => dot(face.normal, core) > face.offset - margin)) {
    return false; // thinner than the margin
  }
  for (const { points, box } of body.triangles) {
    if (!overlaps(box, cutter.box, 0)) {
      continue;
    }
    let rest = points;
    for (const face of faces) {
      const distances = rest.map(p => dot(face.normal, p) - face.offset + margin);
      if (distances.every(d => d >= 0)) {
        rest = null;
        break;
      }
      if (distances.some(d => d > 0)) {
        rest = cutPolygon(rest, distances, 0)[1];
      }
    }
    if (rest) {
      return false;
    }
  }
  return !(contains(body.box, core) && isInside(core, body));
}

/** Adds a boundary piece of the common volume; the area counts only the walls of the cut. */
function measure(sum, piece, wall) {
  for (let i = 1; i + 1 < piece.length; i++) {
    sum.volume += dot(piece[0], cross(piece[i], piece[i + 1])) / 6;
    const normal = cross(sub(piece[i], piece[0]), sub(piece[i + 1], piece[0]));
    const area = Math.sqrt(dot(normal, normal)) / 2;
    sum.skin += area;
    sum.area += wall ? area : 0;
    for (let k = 0; k < 3; k++) {
      sum.flux[k] += normal[k] / 2;
    }
  }
}

/** Moves faces of `solid` that nearly coincide with a face of `target` exactly into its plane. */
function snapToFaces(solid, target, tolerance) {
  const planes = new Map();
  const near = target.triangles.filter(face => overlaps(face.box, solid.box, tolerance));
  for (const triangle of solid.triangles) {
    for (const face of near) {
      if (!overlaps(triangle.box, face.box, tolerance) || Math.abs(dot(triangle.normal, face.normal)) < 0.99
                || triangle.points.some(p => Math.abs(dot(face.normal, sub(p, face.points[0]))) > tolerance)) {
        continue;
      }
      for (const p of triangle.points) {
        const known = planes.get(p) || [];
        if (!known.some(plane => Math.abs(dot(plane.normal, face.normal)) > 0.99)) {
          planes.set(p, [...known, face]);
        }
      }
    }
  }
  if (planes.size === 0) {
    return solid;
  }
  const moved = new Map();
  for (const [p, faces] of planes) {
    let q = p;
    // Repeated because the planes of one corner need not be perpendicular.
    for (let round = 0; round < (faces.length > 1 ? 8 : 1); round++) {
      for (const face of faces) {
        const d = dot(face.normal, sub(q, face.points[0]));
        q = q.map((v, k) => v - d * face.normal[k]);
      }
    }
    if (Math.hypot(...sub(q, p)) <= tolerance * 4) {
      moved.set(p, q);
    }
  }
  const triangles = [];
  for (const triangle of solid.triangles) {
    const made = makeTriangle(triangle.points.map(p => moved.get(p) || p), triangle.points.color);
    if (made) {
      triangles.push(made);
    }
  }
  return { ...solid, triangles, box: triangles.reduce((box, t) => box.map((v, k) => (k < 3 ? Math.min : Math.max)(v, t.box[k])), solid.box) };
}

function makeTriangle(corners, color) {
  const normal = cross(sub(corners[1], corners[0]), sub(corners[2], corners[0]));
  const length = Math.sqrt(dot(normal, normal));
  if (!(length > 0)) {
    return null;
  }
  if (color) {
    corners.color = color;
  }
  return { points: corners, normal: normal.map(v => v / length), box: boundsOf(corners) };
}

// ---------------------------------------------------------------- splitting

/** Convex pieces of a triangle, cut along every triangle in `cutters` that touches it. */
function split(triangle, cutters, eps) {
  let pieces = [triangle.points];
  for (const cutter of cutters) {
    const offsets = cutter.points.map(p => dot(triangle.normal, sub(p, triangle.points[0])));
    if (offsets.every(d => d > eps) || offsets.every(d => d < -eps)) {
      continue;
    }
    const next = [];
    if (offsets.every(d => Math.abs(d) <= eps)) {
      for (const piece of pieces) {
        splitCoplanar(piece, cutter, eps, next);
      }
    } else {
      const line = cross(triangle.normal, cutter.normal);
      const span = lineSpan(cutter.points, offsets, line, eps);
      for (const piece of pieces) {
        splitCrossing(piece, cutter, line, span, eps, next);
      }
    }
    pieces = next;
  }
  return pieces;
}

function splitCrossing(piece, cutter, line, span, eps, out) {
  const distances = piece.map(p => dot(cutter.normal, sub(p, cutter.points[0])));
  if (!distances.some(d => d > eps) || !distances.some(d => d < -eps)) {
    out.push(piece);
    return;
  }
  const own = lineSpan(piece, distances, line, eps);
  const slack = eps * Math.sqrt(dot(line, line));
  if (!span || !own || own[0] >= span[1] - slack || span[0] >= own[1] - slack) {
    out.push(piece);
    return;
  }
  out.push(...cutPolygon(piece, distances, eps));
}

/** Cuts the outline of a coplanar triangle into the piece. */
function splitCoplanar(piece, cutter, eps, out) {
  let rest = piece;
  const outside = [];
  for (let k = 0; k < 3; k++) {
    const from = cutter.points[k];
    const edge = sub(cutter.points[(k + 1) % 3], from);
    const outward = cross(edge, cutter.normal);
    const length = Math.sqrt(dot(outward, outward));
    const distances = rest.map(p => dot(outward, sub(p, from)) / length);
    if (distances.every(d => d >= -eps)) {
      out.push(piece); // no overlap, the piece stays whole
      return;
    }
    if (distances.every(d => d <= eps)) {
      continue;
    }
    const [front, back] = cutPolygon(rest, distances, eps);
    outside.push(front);
    rest = back;
  }
  out.push(...outside, rest);
}

/** Interval of a polygon on the line where it meets a plane, null when it does not. */
function lineSpan(points, distances, line, eps) {
  let from = Infinity;
  let to = -Infinity;
  const include = p => {
    const t = dot(line, p);
    from = Math.min(from, t);
    to = Math.max(to, t);
  };
  for (let i = 0; i < points.length; i++) {
    const j = (i + 1) % points.length;
    if (Math.abs(distances[i]) <= eps) {
      include(points[i]);
    } else if ((distances[i] > eps && distances[j] < -eps) || (distances[i] < -eps && distances[j] > eps)) {
      include(lerp(points[i], points[j], distances[i] / (distances[i] - distances[j])));
    }
  }
  return from <= to ? [from, to] : null;
}

/** Splits a convex polygon by a plane into [positive side, negative side]. */
function cutPolygon(points, distances, eps) {
  const front = [];
  const back = [];
  front.color = back.color = points.color;
  for (let i = 0; i < points.length; i++) {
    const j = (i + 1) % points.length;
    const di = distances[i], dj = distances[j];
    if (di >= -eps) {
      front.push(points[i]);
    }
    if (di <= eps) {
      back.push(points[i]);
    }
    if ((di > eps && dj < -eps) || (di < -eps && dj > eps)) {
      // The same edge has to give the same point from both of its triangles.
      const p = di > 0 ? lerp(points[i], points[j], di / (di - dj)) : lerp(points[j], points[i], dj / (dj - di));
      front.push(p);
      back.push(p);
    }
  }
  return [front, back];
}

// ---------------------------------------------------------------- classification

function classify(piece, normal, cutters, solids, eps) {
  const center = [0, 0, 0];
  for (const p of piece) {
    for (let k = 0; k < 3; k++) {
      center[k] += p[k] / piece.length;
    }
  }
  for (const cutter of cutters) {
    const facing = dot(normal, cutter.normal);
    if (Math.abs(facing) > 0.999 && Math.abs(dot(cutter.normal, sub(center, cutter.points[0]))) <= eps * 2
            && insideTriangle(center, cutter, eps)) {
      return { side: facing > 0 ? ON_SAME : ON_OPPOSITE, solid: cutter.owner };
    }
  }
  const solid = solids.find(other => contains(other.box, center) && isInside(center, other));
  return { side: solid ? INSIDE : OUTSIDE, solid };
}

function insideTriangle(p, { points, normal }, eps) {
  for (let k = 0; k < 3; k++) {
    const edge = sub(points[(k + 1) % 3], points[k]);
    const outward = cross(edge, normal);
    if (dot(outward, sub(p, points[k])) > eps * Math.sqrt(dot(outward, outward))) {
      return false;
    }
  }
  return true;
}

/** Counts crossings of a ray where that is reliable, otherwise asks the slower winding number. */
function isInside(p, solid) {
  solid.grid ??= isWatertight(solid.triangles) ? rayGrid(solid) : false;
  const crossings = solid.grid ? countCrossings(p, solid.grid) : null;
  return crossings === null ? windingNumber(p, solid) > 0.5 : crossings % 2 === 1;
}

/** Every edge has to be used the same number of times in both directions. */
function isWatertight(triangles) {
  const ids = new Map();
  const id = p => {
    const key = `${p[0]},${p[1]},${p[2]}`;
    if (!ids.has(key)) {
      ids.set(key, ids.size);
    }
    return ids.get(key);
  };
  const edges = new Map();
  for (const { points } of triangles) {
    const corners = points.map(id);
    for (let k = 0; k < 3; k++) {
      const from = corners[k], to = corners[(k + 1) % 3];
      const key = from < to ? `${from} ${to}` : `${to} ${from}`;
      edges.set(key, (edges.get(key) || 0) + (from < to ? 1 : -1));
    }
  }
  return [...edges.values()].every(balance => balance === 0);
}

/** Triangles sorted into cells of a grid that is seen along the shortest side of the solid. */
function rayGrid({ triangles, box }) {
  const size = [0, 1, 2].map(k => box[k + 3] - box[k]);
  const ray = [0, 1, 2].reduce((best, k) => (size[k] < size[best] ? k : best), 0);
  const u = (ray + 1) % 3, v = (ray + 2) % 3;
  const count = Math.max(1, Math.min(128, Math.ceil(Math.sqrt(triangles.length))));
  const cell = (value, k) => Math.max(0, Math.min(count - 1, Math.floor((value - box[k]) / (size[k] || 1) * count)));
  const cells = new Map();
  for (const triangle of triangles) {
    for (let i = cell(triangle.box[u], u); i <= cell(triangle.box[u + 3], u); i++) {
      for (let j = cell(triangle.box[v], v); j <= cell(triangle.box[v + 3], v); j++) {
        const key = i * count + j;
        if (!cells.has(key)) {
          cells.set(key, []);
        }
        cells.get(key).push(triangle);
      }
    }
  }
  return { ray, u, v, find: p => cells.get(cell(p[u], u) * count + cell(p[v], v)) || [] };
}

/** Number of triangles in front of the point, null when the ray grazes an edge. */
function countCrossings(p, { ray, u, v, find }) {
  let crossings = 0;
  for (const { points: [a, b, c], normal, box } of find(p)) {
    if (box[ray + 3] < p[ray] || p[u] < box[u] || p[u] > box[u + 3] || p[v] < box[v] || p[v] > box[v + 3]) {
      continue;
    }
    const side = (from, to) => (to[u] - from[u]) * (p[v] - from[v]) - (to[v] - from[v]) * (p[u] - from[u]);
    const sides = [side(a, b), side(b, c), side(c, a)];
    const margin = ((box[u + 3] - box[u]) * (box[v + 3] - box[v])) * 1e-9;
    const above = sides.filter(value => value > margin).length;
    const below = sides.filter(value => value < -margin).length;
    if (above > 0 && below > 0) {
      continue;
    }
    if (above + below < 3 || Math.abs(normal[ray]) < 1e-9) {
      return null;
    }
    if (dot(normal, sub(a, p)) / normal[ray] > 0) {
      crossings++;
    }
  }
  return crossings;
}

/** 1 inside, 0 outside; unlike ray casting it has no special cases on edges and corners. */
function windingNumber(p, solid) {
  solid.tree ||= clusterTree(solid.triangles);
  return halfSolidAngle(p, solid.tree) / (2 * Math.PI);
}

const LEAF_SIZE = 8;

/** Triangles grouped by position; a distant group acts as one flat patch (fast winding number). */
function clusterTree(triangles) {
  const patch = [0, 0, 0];
  const center = [0, 0, 0];
  let area = 0;
  const middles = triangles.map(({ points }) => [0, 1, 2].map(k => (points[0][k] + points[1][k] + points[2][k]) / 3));
  triangles.forEach(({ points, normal }, i) => {
    const size = Math.hypot(...cross(sub(points[1], points[0]), sub(points[2], points[0]))) / 2;
    area += size;
    for (let k = 0; k < 3; k++) {
      patch[k] += normal[k] * size;
      center[k] += middles[i][k] * size;
    }
  });
  for (let k = 0; k < 3; k++) {
    center[k] /= area;
  }
  let radius = 0;
  for (const { points } of triangles) {
    for (const p of points) {
      radius = Math.max(radius, Math.hypot(...sub(p, center)));
    }
  }
  const node = { patch, center, radius, triangles, children: null };
  if (triangles.length > LEAF_SIZE) {
    const box = boundsOf(middles);
    const axis = [0, 1, 2].reduce((best, k) => (box[k + 3] - box[k] > box[best + 3] - box[best] ? k : best), 0);
    const order = triangles.map((_, i) => i).sort((i, j) => middles[i][axis] - middles[j][axis]);
    const half = order.length >> 1;
    node.children = [order.slice(0, half), order.slice(half)].map(part => clusterTree(part.map(i => triangles[i])));
  }
  return node;
}

function halfSolidAngle(p, node) {
  const dx = node.center[0] - p[0], dy = node.center[1] - p[1], dz = node.center[2] - p[2];
  const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (distance > node.radius * 3) {
    return (node.patch[0] * dx + node.patch[1] * dy + node.patch[2] * dz) / (2 * distance * distance * distance);
  }
  if (node.children) {
    return halfSolidAngle(p, node.children[0]) + halfSolidAngle(p, node.children[1]);
  }
  let angle = 0;
  for (const { points } of node.triangles) {
    const ax = points[0][0] - p[0], ay = points[0][1] - p[1], az = points[0][2] - p[2];
    const bx = points[1][0] - p[0], by = points[1][1] - p[1], bz = points[1][2] - p[2];
    const cx = points[2][0] - p[0], cy = points[2][1] - p[1], cz = points[2][2] - p[2];
    const la = Math.sqrt(ax * ax + ay * ay + az * az);
    const lb = Math.sqrt(bx * bx + by * by + bz * bz);
    const lc = Math.sqrt(cx * cx + cy * cy + cz * cz);
    const determinant = ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    angle += Math.atan2(determinant, la * lb * lc
            + (ax * bx + ay * by + az * bz) * lc
            + (bx * cx + by * cy + bz * cz) * la
            + (cx * ax + cy * ay + cz * az) * lb);
  }
  return angle;
}

// ---------------------------------------------------------------- output

function assemble(polygons, origin, eps, source) {
  const positions = [];
  const corners = [];
  const colors = source.getAttribute('color') ? [] : null;
  const fallbackColor = polygons.find(polygon => polygon.color)?.color || [1, 1, 1];
  const loops = closeJunctions(polygons, eps);
  for (let i = 0; i < loops.length; i++) {
    const { points, center } = loops[i];
    const start = positions.length / 3;
    for (const p of points) {
      positions.push(p[0], p[1], p[2]);
    }
    const before = corners.length;
    if (center) {
      positions.push(center[0], center[1], center[2]);
      const middle = start + points.length;
      for (let k = 0; k < points.length; k++) {
        corners.push(middle, start + k, start + (k + 1) % points.length);
      }
    } else {
      for (let k = 1; k + 1 < points.length; k++) {
        corners.push(start, start + k, start + k + 1);
      }
    }
    if (colors) {
      const color = polygons[i].color || fallbackColor;
      for (let k = before; k < corners.length; k++) {
        colors.push(...color);
      }
    }
  }
  if (colors) {
    return colouredGeometry(positions, corners, colors, origin);
  }
  return buildGeometry(positions, dropSlivers(positions, corners, eps * 0.01), origin, eps);
}

/** Adds vertices of neighbouring pieces that lie on an edge, so that no cracks open there. */
function closeJunctions(polygons, eps) {
  const vertices = [];
  const seen = new Set();
  for (const polygon of polygons) {
    for (const p of polygon) {
      const key = `${p[0]},${p[1]},${p[2]}`;
      if (!seen.has(key)) {
        seen.add(key);
        vertices.push(p);
      }
    }
  }
  const tolerance = eps * 2;
  const box = boundsOf(vertices);
  const axis = [0, 1, 2].reduce((best, k) => (box[k + 3] - box[k] > box[best + 3] - box[best] ? k : best), 0);
  vertices.sort((a, b) => a[axis] - b[axis]);
  const firstFrom = value => {
    let low = 0;
    let high = vertices.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (vertices[middle][axis] < value) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    return low;
  };
  return polygons.map(polygon => {
    const loop = [];
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i];
      const b = polygon[(i + 1) % polygon.length];
      const edge = sub(b, a);
      const length2 = dot(edge, edge);
      const length = Math.sqrt(length2);
      loop.push(a);
      if (length <= tolerance) {
        continue;
      }
      const end = Math.max(a[axis], b[axis]) + tolerance;
      const between = [];
      for (let v = firstFrom(Math.min(a[axis], b[axis]) - tolerance); v < vertices.length && vertices[v][axis] <= end; v++) {
        const offset = sub(vertices[v], a);
        const t = dot(offset, edge) / length2;
        if (t * length <= tolerance || (1 - t) * length <= tolerance) {
          continue;
        }
        const away = sub(offset, [edge[0] * t, edge[1] * t, edge[2] * t]);
        if (dot(away, away) <= tolerance * tolerance) {
          between.push([t, vertices[v]]);
        }
      }
      between.sort((p, q) => p[0] - q[0]);
      let last = 0;
      for (const [t, p] of between) {
        if ((t - last) * length > tolerance) {
          loop.push(p);
          last = t;
        }
      }
    }
    if (loop.length === polygon.length) {
      return { points: polygon, center: null };
    }
    return { points: loop, center: [0, 1, 2].map(k => polygon.reduce((sum, p) => sum + p[k], 0) / polygon.length) };
  });
}

/** Per-triangle colours need unshared vertices; the faces stay flat. */
function colouredGeometry(positions, corners, colors, origin) {
  const array = new Float32Array(corners.length * 3);
  corners.forEach((vertex, i) => {
    for (let k = 0; k < 3; k++) {
      array[i * 3 + k] = positions[vertex * 3 + k];
    }
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(array, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(colors), 3));
  geometry.computeVertexNormals();
  geometry.userData = { localOrigin: [...origin] };
  geometry.computeBoundingBox();
  return geometry;
}

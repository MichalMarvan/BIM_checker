/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
import * as THREE from '../../../vendor/three/three.module.js';
import { splitParams } from '../parser/step-parser.js';
import { parseRef, parseRefList } from './step-helpers.js';
import { mergeVerticesInPlace, computeCreasedVertexNormals, tryExtrudedDifference2D,
  extrudedAreaSolidToGeometry } from './mesh-types.js';
import { TURN_SEGMENTS as SEGMENTS, closes, curve, curvePoints, entity, frame, number, parameterOf, params, requireValue, section, vector } from './curves.js';
import { surface } from './surfaces.js';
import { trimmedFace } from './trimmed-face.js';

/**
 * Boundary representations, bounded surfaces and CSG primitives as meshes.
 *
 * Faces lie on any IFC surface, also on rational splines and with collapsed
 * sides, and need no explicit seam. Edges are sampled once by their 3D curve
 * (parameter curves only when they are the edge geometry) and both faces use
 * the same points, so a closed shell gives a closed mesh. A face that cannot
 * be built is skipped as a whole and listed in userData.advancedBrep.skippedFaces;
 * its holes are never filled.
 * CSG primitives follow geometry-core; booleans are evaluated in boolean-tree.js.
 * All positions stay double precision until localOrigin has been subtracted.
 */
const MAX_POINTS = 2000000;

/** IfcPcurve = curve in the parameters of a surface. */
function edgeCurve(index, id, z) {
  const e = entity(index, id);
  if (e.type !== 'IFCPCURVE') {
    return curve(index, id, z);
  }
  const [basis, reference] = splitParams(e.params).map(parseRef);
  const s = surface(index, basis), c = curve(index, reference);
  requireValue(!c.unbounded || s.steps.every(step => step === Infinity), 'Unbounded parameter curve');
  const grid = c.unbounded ? c.grid : [...new Set([...c.grid, ...Array.from({ length: SEGMENTS + 1 }, (_, i) => i / SEGMENTS)])].sort((a, b) => a - b);
  const edge = { ...c, grid, inverse: undefined, at: t => {
    const p = c.at(t);
    return s.at(...s.own(p.x, p.y));
  } };
  edge.periodic = closes(edge);
  return edge;
}

function edgePoints(index, id) {
  const cache = index._edgePoints ||= new Map();
  if (!cache.has(id)) {
    // (EdgeStart, EdgeEnd, EdgeGeometry, SameSense)
    const p = params(index, id, 'IFCEDGECURVE');
    const vertex = ref => vector(index, parseRef(params(index, parseRef(ref), 'IFCVERTEXPOINT')[0]));
    const start = vertex(p[0]), end = vertex(p[1]), forward = p[3] !== '.F.';
    const c = edgeCurve(index, parseRef(p[2]), start.z);
    let points = [start, end];
    // A straight edge is given by its vertices.
    if (!c.unbounded && c.grid.length > 2) {
      const a = parameterOf(c, start);
      let b = parameterOf(c, end);
      const size = Math.max(...c.grid.map(t => c.at(t).distanceTo(start))), tolerance = Math.max(1e-6, size * 1e-3);
      requireValue(c.at(a).distanceTo(start) < tolerance && c.at(b).distanceTo(end) < tolerance, 'Edge endpoints off curve');
      if (start.distanceTo(end) <= size * 1e-7) {
        requireValue(c.periodic, 'Closed edge on an open curve');
        b = a + (forward ? 1 : -1);
      } else if (c.periodic) {
        b += forward && b <= a ? 1 : !forward && b >= a ? -1 : 0;
      } else {
        requireValue(forward === b > a, 'Edge sense disagrees with curve');
      }
      points = curvePoints(section(c, a, b));
      points[0] = start;
      points[points.length - 1] = end;
    }
    cache.set(id, points);
  }
  return cache.get(id);
}

/**
 * Points of a loop without the repeated last one; empty for IfcVertexLoop.
 * Straight sides of IfcPolyLoop follow a curved surface.
 */
function loopPoints(index, id) {
  const e = entity(index, id), p = splitParams(e.params);
  const distinct = points => points.filter((q, i) => q.distanceToSquared(points[(i + points.length - 1) % points.length]) > 0);
  if (e.type === 'IFCVERTEXLOOP') {
    return [];
  }
  if (e.type === 'IFCPOLYLOOP') {
    const points = distinct(parseRefList(p[0]).map(ref => vector(index, ref)));
    requireValue(points.length >= 3);
    points.follow = true;
    return points;
  }
  requireValue(e.type === 'IFCEDGELOOP');
  const out = [];
  for (const ref of parseRefList(p[0])) {
    const o = params(index, ref, 'IFCORIENTEDEDGE');
    const points = edgePoints(index, parseRef(o[2])).slice();
    if (o[3] === '.F.') {
      points.reverse();
    }
    requireValue(!out.length || out[out.length - 1].distanceTo(points[0]) < 1e-5, 'Disconnected edge loop');
    out.push(...points.slice(out.length ? 1 : 0));
  }
  requireValue(out.length >= 3 && out[0].distanceTo(out[out.length - 1]) < 1e-5, 'Open edge loop');
  out.pop();
  return distinct(out);
}

function planarSurface(points) {
  const o = points[0], n = areaVector(points);
  requireValue(n.lengthSq() > 0);
  n.normalize();
  const u = points.find(p => p.distanceToSquared(o) > 0).clone().sub(o).normalize(), v = new THREE.Vector3().crossVectors(n, u).normalize();
  return {
    at: (x, y) => o.clone().addScaledVector(u, x).addScaledVector(v, y),
    inverse: p => {
      const q = p.clone().sub(o);
      return [q.dot(u), q.dot(v)];
    },
    periods: [0, 0], steps: [Infinity, Infinity], cuts: [[], []], poles: [], domain: null
  };
}

function areaVector(points) {
  const n = new THREE.Vector3(), o = points[0];
  for (let i = 1; i < points.length - 1; i++) {
    n.add(new THREE.Vector3().crossVectors(points[i].clone().sub(o), points[i + 1].clone().sub(o)));
  }
  return n;
}

function faceMesh(index, id) {
  const e = entity(index, id), p = splitParams(e.params);
  requireValue(['IFCFACE', 'IFCFACESURFACE', 'IFCADVANCEDFACE'].includes(e.type));
  const loops = parseRefList(p[0]).map(ref => {
    const b = entity(index, ref), [loop, orientation] = splitParams(b.params);
    requireValue(b.type === 'IFCFACEBOUND' || b.type === 'IFCFACEOUTERBOUND');
    const points = loopPoints(index, parseRef(loop));
    if (orientation === '.F.') {
      points.reverse();
    }
    return { outer: b.type === 'IFCFACEOUTERBOUND', points };
  }).filter(loop => loop.points.length);
  if (e.type !== 'IFCFACE') {
    return trimmedFace(surface(index, parseRef(p[1]), loops.flatMap(l => l.points)), loops.map(l => l.points), p[2] !== '.F.');
  }
  // A plain face has the plane of its outer bound; without one it is the largest.
  const size = points => areaVector(points).lengthSq();
  const outer = loops.find(l => l.outer) || loops.reduce((a, b) => (size(b.points) > size(a.points) ? b : a));
  return trimmedFace(planarSurface(outer.points), loops.map(l => l.points), true);
}

function geometry(positions, indices, metadata) {
  if (!indices.length || !positions.every(Number.isFinite)) {
    return null;
  }
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  positions.forEach((v, i) => {
    const k = i % 3;
    min[k] = Math.min(min[k], v);
    max[k] = Math.max(max[k], v);
  });
  const origin = min.map((v, k) => v + (max[k] - v) / 2);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions.map((v, i) => v - origin[i % 3]), 3));
  g.setIndex(indices);
  g.userData.localOrigin = origin;
  g.userData.advancedBrep = metadata;
  mergeVerticesInPlace(g, Math.max(1e-9, Math.hypot(...max.map((v, k) => v - min[k])) * 1e-9));
  if (!g.index.count) {
    g.dispose();
    return null;
  }
  computeCreasedVertexNormals(g);
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

/** Six times the volume enclosed by triangles from `from` on; 0 when they leave an open edge. */
function enclosed(positions, indices, from) {
  const corners = new Map(), edges = new Map();
  const at = i => positions.slice(i * 3, i * 3 + 3);
  const corner = i => {
    const key = at(i).join('|');
    return corners.get(key) ?? corners.set(key, corners.size).size - 1;
  };
  const o = at(indices[from] ?? 0);
  let sum = 0;
  for (let i = from; i < indices.length; i += 3) {
    const ids = [0, 1, 2].map(k => corner(indices[i + k]));
    ids.forEach((id, k) => {
      const next = ids[(k + 1) % 3], key = id < next ? `${id}|${next}` : `${next}|${id}`;
      edges.set(key, (edges.get(key) || 0) + 1);
    });
    const [a, b, c] = [0, 1, 2].map(k => at(indices[i + k]).map((v, n) => v - o[n]));
    sum += a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  return [...edges.values()].every(count => count % 2 === 0) ? sum : 0;
}

/** @param {{ faces: number[], inside?: boolean, closed?: boolean }[]} shells - `inside` = void, its faces look into it */
function shellsToGeometry(index, shells) {
  const positions = [], indices = [], skippedFaces = [];
  let sampled = false, faces = 0;
  for (const shell of shells) {
    const from = indices.length, skipped = skippedFaces.length;
    for (const id of shell.faces) {
      try {
        const mesh = faceMesh(index, id), base = positions.length / 3;
        requireValue(base + mesh.positions.length / 3 < MAX_POINTS, 'Geometry tessellation budget exceeded');
        mesh.positions.forEach(v => positions.push(v));
        mesh.indices.forEach(i => indices.push(base + i));
        sampled ||= mesh.indices.length > mesh.positions.length;
        faces++;
      } catch (error) {
        skippedFaces.push({ id, reason: error.message });
      }
    }
    // The direction of a complete closed shell is known whatever its flags say.
    if (shell.closed && skippedFaces.length === skipped && enclosed(positions, indices, from) * (shell.inside ? -1 : 1) < 0) {
      for (let i = from; i < indices.length; i += 3) {
        [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
      }
    }
  }
  return geometry(positions, indices, { faces, sampled, partial: skippedFaces.length > 0, skippedFaces });
}

const shellFaces = (index, id) => {
  const e = entity(index, id);
  requireValue(['IFCCONNECTEDFACESET', 'IFCOPENSHELL', 'IFCCLOSEDSHELL'].includes(e.type));
  return parseRefList(splitParams(e.params)[0]);
};

/** IfcFacetedBrep, IfcAdvancedBrep and both variants with voids. */
export function advancedBrepToGeometry(entityIndex, id) {
  try {
    const p = splitParams(entity(entityIndex, id).params);
    const voids = p[1] ? parseRefList(p[1]) : [];
    return shellsToGeometry(entityIndex, [
      { faces: shellFaces(entityIndex, parseRef(p[0])), closed: true },
      ...voids.map(ref => ({ faces: shellFaces(entityIndex, ref), closed: true, inside: true }))
    ]);
  } catch {
    return null;
  }
}

export function faceBasedSurfaceModelToGeometry(entityIndex, id) {
  try {
    const p = params(entityIndex, id, 'IFCFACEBASEDSURFACEMODEL');
    return shellsToGeometry(entityIndex, parseRefList(p[0]).map(ref => ({ faces: shellFaces(entityIndex, ref) })));
  } catch {
    return null;
  }
}

/** A bounded surface or a face used directly as an item of a representation. */
export function boundedSurfaceToGeometry(entityIndex, id) {
  try {
    const e = entity(entityIndex, id), p = splitParams(e.params);
    let mesh;
    if (e.type === 'IFCFACESURFACE' || e.type === 'IFCADVANCEDFACE') {
      mesh = faceMesh(entityIndex, id);
    } else {
      const s = surface(entityIndex, id), flat = ref => curvePoints(curve(entityIndex, ref)).slice(0, -1);
      let loops = [];
      if (e.type === 'IFCCURVEBOUNDEDPLANE') {
        // (BasisSurface, OuterBoundary, InnerBoundaries), boundaries in the axes of the plane
        loops = [parseRef(p[1]), ...parseRefList(p[2])].map(ref => flat(ref).map(q => s.at(q.x, q.y)));
      } else if (e.type === 'IFCCURVEBOUNDEDSURFACE') {
        loops = parseRefList(p[1]).map(flat);
      } else if (e.type === 'IFCRECTANGULARTRIMMEDSURFACE') {
        // (BasisSurface, U1, V1, U2, V2, Usense, Vsense)
        const [a, b] = [s.own(number(p[1]), number(p[2])), s.own(number(p[3]), number(p[4]))];
        s.domain = [0, 1].map(k => [a[k], b[k] <= a[k] && s.periods[k] ? b[k] + s.periods[k] : b[k]].sort((x, y) => x - y));
        s.poles = [];
      }
      mesh = trimmedFace(s, loops, true);
    }
    return geometry(mesh.positions, mesh.indices, { faces: 1, sampled: true, partial: false, skippedFaces: [] });
  } catch {
    return null;
  }
}

function primitive(index, id, seen) {
  requireValue(!seen.has(id) && seen.size < 32, 'Cyclic/deep CSG tree'); seen.add(id);
  const e = entity(index, id), p = splitParams(e.params);
  if (e.type === 'IFCCSGSOLID') {
    return primitive(index, parseRef(p[0]), seen);
  }
  if (e.type === 'IFCBOOLEANRESULT' || e.type === 'IFCBOOLEANCLIPPINGRESULT') {
    const a = parseRef(p[1]), b = parseRef(p[2]);
    requireValue(['.DIFFERENCE.', '.UNION.', '.INTERSECTION.'].includes(p[0]) && a && b);
    let g = p[0] === '.DIFFERENCE.' ? tryExtrudedDifference2D(index, a, b) : null;
    if (g) {
      g.userData.csg = { exactBooleanDifference: true, method: 'existing-extruded-2D-pattern' };
      g.computeBoundingBox(); return g;
    }
    g = primitive(index, a, seen);
    if (g) {
      g.userData.csg = { ...g.userData.csg, approximate: true, firstOperandOnly: true, operator: p[0], skippedOperand: b };
    }
    return g;
  }
  if (e.type === 'IFCEXTRUDEDAREASOLID') {
    const g = extrudedAreaSolidToGeometry(index, id);
    if (g) {
      g.computeBoundingBox();
    }
    return g;
  }
  const types = ['IFCBLOCK', 'IFCRIGHTCIRCULARCYLINDER', 'IFCSPHERE', 'IFCRIGHTCIRCULARCONE', 'IFCRECTANGULARPYRAMID'];
  requireValue(types.includes(e.type));
  const m = frame(index, p[0]), dimensions = p.slice(1).map(number);
  requireValue(dimensions.every(n => n > 0));
  let g;
  if (e.type === 'IFCBLOCK') {
    requireValue(dimensions.length === 3);
    const [x, y, z] = dimensions; g = new THREE.BoxGeometry(x, y, z); g.translate(x / 2, y / 2, z / 2);
  } else if (e.type === 'IFCRECTANGULARPYRAMID') {
    requireValue(dimensions.length === 3);
    const [x, y, z] = dimensions;
    g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([0,0,0, x,0,0, x,y,0, 0,y,0, x/2,y/2,z], 3));
    g.setIndex([0,2,1, 0,3,2, 0,1,4, 1,2,4, 2,3,4, 3,0,4]);
  } else if (e.type === 'IFCSPHERE') {
    requireValue(dimensions.length === 1); g = new THREE.SphereGeometry(dimensions[0], SEGMENTS, SEGMENTS / 2);
    g.rotateX(Math.PI / 2);
  } else {
    requireValue(dimensions.length === 2);
    const [height, radius] = dimensions;
    g = new THREE.CylinderGeometry(e.type === 'IFCRIGHTCIRCULARCONE' ? 0 : radius, radius, height, SEGMENTS);
    g.rotateX(Math.PI / 2); g.translate(0, 0, height / 2);
  }
  // Rotate small local coordinates only. Placement translation stays a double.
  const origin = new THREE.Vector3().setFromMatrixPosition(m); m.setPosition(0, 0, 0);
  g.applyMatrix4(m); g.userData.localOrigin = origin.toArray();
  g.userData.csg = { primitive: e.type, sampled: !['IFCBLOCK', 'IFCRECTANGULARPYRAMID'].includes(e.type) };
  computeCreasedVertexNormals(g); g.computeBoundingBox(); g.computeBoundingSphere();
  return g;
}
export function csgPrimitiveToGeometry(entityIndex, id) {
  try {
    return primitive(entityIndex, id, new Set());
  } catch {
    return null;
  }
}

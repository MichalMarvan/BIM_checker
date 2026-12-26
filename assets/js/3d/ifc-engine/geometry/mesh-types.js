// IFC geometry primitives → THREE.BufferGeometry.
// Phase 1: IfcTriangulatedFaceSet, IfcFacetedBrep.
// Phase 2 (this file expanded): IfcExtrudedAreaSolid (rectangle / circle /
// arbitrary closed / I-shape profiles), IfcShellBasedSurfaceModel,
// IfcPolygonalFaceSet. MappedItem + BooleanResult handled in geometry-core.

import * as THREE from '../../../vendor/three/three.module.js';
import { splitParams } from '../parser/step-parser.js';
import { roundCorners, thickenPolyline, polygonInside, polygonsApart } from './profile-outline.js';
import { parseRef, parseRefList, parsePointList } from './step-helpers.js';

// -------------------- shared parsers --------------------

function parseIntTripleList(raw) {
  const inner = raw.replace(/^\(/, '').replace(/\)$/, '');
  const matches = inner.match(/\(([^()]+)\)/g);
  if (!matches) return [];
  return matches.map(m => m.slice(1, -1).split(',').map(s => parseInt(s.trim(), 10)));
}

/** Parse list of int N-tuples "((1,3,2),(1,4,3,5),...)" → [[1,3,2],[1,4,3,5],...] */
function parseIntNTupleList(raw) {
  const inner = raw.replace(/^\(/, '').replace(/\)$/, '');
  const matches = inner.match(/\(([^()]+)\)/g);
  if (!matches) return [];
  return matches.map(m => m.slice(1, -1).split(',').map(s => parseInt(s.trim(), 10)));
}

/**
 * Parse IfcIndexedPolyCurve.Segments list — a heterogeneous list of
 * IfcLineIndex / IfcArcIndex select-typed entries.
 *
 * Input STEP format example:
 *   "(IFCLINEINDEX((1,2,3,4)), IFCARCINDEX((4,5,6)), IFCLINEINDEX((6,7,1)))"
 *
 * Returns: [{ type: 'line'|'arc', indices: [..] }, ...]
 *
 * Falls back to treating every group as a line segment when the type tags
 * are absent (older exporters that emit plain tuples).
 */
function parseSegmentList(raw) {
  if (!raw) return [];
  const trimmed = raw.replace(/^\(/, '').replace(/\)$/, '');
  const out = [];
  // Match either IFCLINEINDEX((..)) / IFCARCINDEX((..)) or bare ((..))
  const re = /(IFCLINEINDEX|IFCARCINDEX)?\s*\(\s*\(([^()]+)\)\s*\)/gi;
  let m;
  while ((m = re.exec(trimmed)) !== null) {
    const typeTag = (m[1] || 'IFCLINEINDEX').toUpperCase();
    const type = typeTag === 'IFCARCINDEX' ? 'arc' : 'line';
    const indices = m[2].split(',').map(s => parseInt(s.trim(), 10)).filter(Number.isFinite);
    if (indices.length > 0) out.push({ type, indices });
  }
  return out;
}

/**
 * Tessellate a 3-point arc (start, mid, end) into N sample points (inclusive
 * of start, exclusive of end so consecutive segments don't double-up).
 *
 * Solves circle centre via perpendicular bisectors of chords start→mid and
 * mid→end. Falls back to straight line when the three points are collinear.
 */
function tessellateArc2D(p1, p2, p3) {
  const ax = (p1[0] + p2[0]) / 2, ay = (p1[1] + p2[1]) / 2;
  const bx = (p2[0] + p3[0]) / 2, by = (p2[1] + p3[1]) / 2;
  const d1x = p2[0] - p1[0], d1y = p2[1] - p1[1];
  const d2x = p3[0] - p2[0], d2y = p3[1] - p2[1];
  // Perpendicular directions of the chords
  const det = d1x * d2y - d1y * d2x;
  if (Math.abs(det) < 1e-9) {
    // Collinear → straight line; emit start + mid as fallback (end appended by caller)
    return [[p1[0], p1[1]], [p2[0], p2[1]]];
  }
  // Solve: A + t1 * perp1 = B + t2 * perp2  → centre
  const px1 = -d1y, py1 = d1x; // perp of chord 1
  const px2 = -d2y, py2 = d2x; // perp of chord 2
  // (ax + t1*px1, ay + t1*py1) = (bx + t2*px2, by + t2*py2)
  // → t1*px1 - t2*px2 = bx - ax
  // → t1*py1 - t2*py2 = by - ay
  const denom = px1 * (-py2) - py1 * (-px2);
  if (Math.abs(denom) < 1e-12) return [[p1[0], p1[1]], [p2[0], p2[1]]];
  const t1 = ((bx - ax) * (-py2) - (by - ay) * (-px2)) / denom;
  const cx = ax + t1 * px1;
  const cy = ay + t1 * py1;
  const radius = Math.hypot(p1[0] - cx, p1[1] - cy);
  const a1 = Math.atan2(p1[1] - cy, p1[0] - cx);
  const a2 = Math.atan2(p2[1] - cy, p2[0] - cx);
  const a3 = Math.atan2(p3[1] - cy, p3[0] - cx);
  // Determine sweep direction: pick the direction that passes through p2.
  let delta = a3 - a1;
  // Normalise to (-π, π]
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta <= -Math.PI) delta += Math.PI * 2;
  // Check if p2 lies on the chosen short sweep; if not, take the long sweep.
  const midCheckAngle = a1 + delta / 2;
  let mxDiff = Math.cos(midCheckAngle) - (p2[0] - cx) / radius;
  let myDiff = Math.sin(midCheckAngle) - (p2[1] - cy) / radius;
  if (mxDiff * mxDiff + myDiff * myDiff > 0.01) {
    // Take the complementary sweep
    delta = delta > 0 ? delta - Math.PI * 2 : delta + Math.PI * 2;
  }
  // At least 12 pieces: flat arcs of large radii (roads) are long and need them too.
  const segments = Math.max(12, Math.ceil(Math.abs(delta) / (Math.PI * 2) * 48));
  const out = [];
  for (let i = 0; i < segments; i++) {
    const t = i / segments;
    const a = a1 + delta * t;
    out.push([cx + radius * Math.cos(a), cy + radius * Math.sin(a)]);
  }
  return out;
}

function parseFloatScalar(raw) {
  if (!raw || raw === '$' || raw === '*') return null;
  const n = parseFloat(raw);
  return Number.isFinite(n) ? n : null;
}

/** Resolve IfcCartesianPoint/IfcDirection → [x,y,z] (or [x,y] for 2D). */
function resolveCoords(entityIndex, expressId) {
  const e = entityIndex.byExpressId(expressId);
  if (!e) return null;
  const inner = e.params.replace(/^\(+|\)+$/g, '');
  return inner.split(',').map(s => parseFloat(s.trim()));
}

// -------------------- Face / Shell utilities --------------------

/**
 * Newell's method: stable polygon normal for non-planar / slightly-twisted faces.
 */
function computePolygonNormal(polygon) {
  let nx = 0, ny = 0, nz = 0;
  const n = polygon.length;
  for (let i = 0; i < n; i++) {
    const a = polygon[i], b = polygon[(i + 1) % n];
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-12) return [0, 0, 1];
  return [nx / len, ny / len, nz / len];
}

/**
 * Triangulate a (possibly concave, possibly non-planar) 3D polygon by
 * projecting it onto its own best-fit plane, running THREE.ShapeUtils
 * earcut, and lifting indices back. Returns triangle index list i.e.
 * [i0, j0, k0, i1, j1, k1, ...] into the original polygon array.
 *
 * Triangle-only polygons skip the earcut path (fast path).
 */
function triangulatePolygon3D(polygon) {
  if (polygon.length < 3) return null;
  if (polygon.length === 3) return [0, 1, 2];
  if (polygon.length === 4) {
    // Quad — try the diagonal that keeps both triangles roughly convex.
    // Cheap approximation: just split 0-1-2 and 0-2-3. Works for most rectangular faces.
    return [0, 1, 2, 0, 2, 3];
  }

  const normal = computePolygonNormal(polygon);
  // Build 2D basis (u, v) perpendicular to normal
  const z = new THREE.Vector3(normal[0], normal[1], normal[2]);
  const ref = Math.abs(z.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const u = new THREE.Vector3().crossVectors(z, ref).normalize();
  const v = new THREE.Vector3().crossVectors(z, u);

  const flat = polygon.map(p => new THREE.Vector2(
    u.x * p[0] + u.y * p[1] + u.z * p[2],
    v.x * p[0] + v.y * p[1] + v.z * p[2]
  ));

  // ShapeUtils.triangulateShape expects CCW outer contour. Reverse if CW.
  if (THREE.ShapeUtils.isClockWise(flat)) flat.reverse();
  const tris = THREE.ShapeUtils.triangulateShape(flat, []);
  if (!tris || tris.length === 0) {
    // Fallback to fan if earcut fails (very degenerate input)
    const out = [];
    for (let i = 1; i < polygon.length - 1; i++) out.push(0, i, i + 1);
    return out;
  }

  // If we reversed the polygon during projection, the triangle indices refer
  // to the reversed list. Remap them back to original order.
  if (flat.length === polygon.length && tris.length > 0) {
    // Check if reversal happened: shapeUtils mutates passed array; reversed = polygon[i] ↔ flat[len-1-i]
    // Detect by comparing first projected point in reversed list
    const reversed = (flat[0].x !== (u.x * polygon[0][0] + u.y * polygon[0][1] + u.z * polygon[0][2])
                   || flat[0].y !== (v.x * polygon[0][0] + v.y * polygon[0][1] + v.z * polygon[0][2]));
    if (reversed) {
      const N = polygon.length;
      const out = [];
      for (const t of tris) out.push(N - 1 - t[0], N - 1 - t[1], N - 1 - t[2]);
      return out;
    }
  }

  const out = [];
  for (const t of tris) out.push(t[0], t[1], t[2]);
  return out;
}

/**
 * Push a polygon to the position/index arrays using a proper concave-safe
 * triangulator (Newell + 2D earcut projection). Falls back to fan triangulation
 * if earcut returns nothing.
 */
function pushTriangulatedPolygon(polygon, positions, indices) {
  if (polygon.length < 3) return;
  const tris = triangulatePolygon3D(polygon);
  if (!tris || tris.length === 0) return;
  const baseIndex = positions.length / 3;
  for (const v of polygon) positions.push(v[0], v[1], v[2]);
  for (const i of tris) indices.push(baseIndex + i);
}

/**
 * Triangulate a polygon with one or more holes (voids). Used by
 * IfcIndexedPolygonalFaceWithVoids and IfcFaceBound chains where the same
 * face contains multiple inner loops that subtract from the outer area.
 *
 * outer: array of [x, y, z] points (the outer contour)
 * holes: array of arrays of [x, y, z] points (each inner loop)
 *
 * Projects everything onto the outer polygon's best-fit plane, then calls
 * ShapeUtils.triangulateShape which expects CCW outer + CW holes. Reverses
 * either when needed so the triangulation succeeds regardless of input winding.
 */
function pushTriangulatedPolygonWithHoles(outer, holes, positions, indices) {
  if (outer.length < 3) return;
  if (!holes || holes.length === 0) {
    pushTriangulatedPolygon(outer, positions, indices);
    return;
  }

  const normal = computePolygonNormal(outer);
  const z = new THREE.Vector3(normal[0], normal[1], normal[2]);
  const ref = Math.abs(z.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const u = new THREE.Vector3().crossVectors(z, ref).normalize();
  const v = new THREE.Vector3().crossVectors(z, u);

  const project = (p) => new THREE.Vector2(
    u.x * p[0] + u.y * p[1] + u.z * p[2],
    v.x * p[0] + v.y * p[1] + v.z * p[2]
  );

  // Build outer in CCW order (3D order kept in sync with 2D).
  let outer3D = outer;
  let outer2D = outer.map(project);
  if (THREE.ShapeUtils.isClockWise(outer2D)) {
    outer3D = [...outer].reverse();
    outer2D = [...outer2D].reverse();
  }

  // Build each hole in CW order (opposite to outer).
  const holes3DFlat = [];
  const holes2D = [];
  for (const hole of holes) {
    if (!hole || hole.length < 3) continue;
    let hole3D = hole;
    let hole2D = hole.map(project);
    if (!THREE.ShapeUtils.isClockWise(hole2D)) {
      hole3D = [...hole].reverse();
      hole2D = [...hole2D].reverse();
    }
    holes2D.push(hole2D);
    holes3DFlat.push(...hole3D);
  }

  const tris = THREE.ShapeUtils.triangulateShape(outer2D, holes2D);
  if (!tris || tris.length === 0) {
    // Triangulation failed (e.g., self-intersecting input). Fall back to outer-only.
    pushTriangulatedPolygon(outer, positions, indices);
    return;
  }

  // triangulateShape indices reference a flat list [outer..., hole1..., hole2...].
  const baseIndex = positions.length / 3;
  for (const vert of outer3D) positions.push(vert[0], vert[1], vert[2]);
  for (const vert of holes3DFlat) positions.push(vert[0], vert[1], vert[2]);
  for (const t of tris) indices.push(baseIndex + t[0], baseIndex + t[1], baseIndex + t[2]);
}

/**
 * Walk a IfcClosedShell → push its triangulated face polygons to position/index arrays.
 * Used by FacetedBrep and ShellBasedSurfaceModel.
 *
 * Respects IfcFaceOuterBound / IfcFaceBound Orientation flag (.T. or .F.).
 * When .F., the polygon's winding is reversed so face normals stay consistent
 * after triangulation.
 */
function appendClosedShell(entityIndex, shellId, positions, indices) {
  const shell = entityIndex.byExpressId(shellId);
  if (!shell) return;
  // Both IFCCLOSEDSHELL and IFCOPENSHELL have a list of face refs at index 0
  const shellParts = splitParams(shell.params);
  const faceRefs = parseRefList(shellParts[0]);

  for (const faceRef of faceRefs) {
    const face = entityIndex.byExpressId(faceRef);
    if (!face) continue;
    const faceParts = splitParams(face.params);
    const boundRefs = parseRefList(faceParts[0]);

    for (const boundRef of boundRefs) {
      const bound = entityIndex.byExpressId(boundRef);
      if (!bound) continue;
      const boundParts = splitParams(bound.params);
      const loopRef = parseRef(boundParts[0]);
      // Orientation: .T. (true, default) keeps polygon winding; .F. reverses.
      const orientation = (boundParts[1] || '.T.').trim();
      const loop = entityIndex.byExpressId(loopRef);
      if (!loop || loop.type !== 'IFCPOLYLOOP') continue;
      const loopParts = splitParams(loop.params);
      const pointRefs = parseRefList(loopParts[0]);

      const polygon = [];
      for (const ptRef of pointRefs) {
        const pt = entityIndex.byExpressId(ptRef);
        if (!pt || pt.type !== 'IFCCARTESIANPOINT') continue;
        const inner = pt.params.replace(/^\(/, '').replace(/\)$/, '');
        const coords = inner.split(',').map(s => parseFloat(s.trim()));
        if (coords.length === 3) polygon.push(coords);
      }
      if (orientation === '.F.') polygon.reverse();
      pushTriangulatedPolygon(polygon, positions, indices);
    }
  }
}

function geometryFromPositionsIndices(positions, indices) {
  if (positions.length === 0) return null;
  // Float32 has ~7 significant decimal digits. IFC exports from Civil 3D bake
  // absolute world coordinates (e.g., S-JTSK X≈-751620.99428...) directly into
  // IfcCartesianPoint, so adjacent triangle vertices that should differ by a
  // few microns collapse onto the same Float32 value when the buffer is
  // created, producing degenerate triangles and serrated edges that cannot
  // be recovered downstream.
  // Subtract a per-geometry local origin (here: centroid of the input points
  // in double precision) BEFORE the Float32 conversion. The local origin is
  // stored on geom.userData.localOrigin so addModel can re-apply it via the
  // mesh placement matrix and keep world-space placement unchanged.
  const n = positions.length / 3;
  let cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < n; i++) {
    cx += positions[i * 3];
    cy += positions[i * 3 + 1];
    cz += positions[i * 3 + 2];
  }
  cx /= n; cy /= n; cz /= n;
  const float32 = new Float32Array(positions.length);
  for (let i = 0; i < n; i++) {
    float32[i * 3]     = positions[i * 3]     - cx;
    float32[i * 3 + 1] = positions[i * 3 + 1] - cy;
    float32[i * 3 + 2] = positions[i * 3 + 2] - cz;
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(float32, 3));
  geom.setIndex(new THREE.BufferAttribute(new Uint32Array(indices), 1));
  geom.userData = geom.userData || {};
  geom.userData.localOrigin = [cx, cy, cz];
  mergeVerticesInPlace(geom, 1e-4);
  computeCreasedVertexNormals(geom);
  return geom;
}

/**
 * Apply an IfcAxis2Placement3D matrix to an already-built (Float32) geometry
 * WITHOUT baking its translation into the vertex buffer.
 *
 * Georeferenced exports (Civil 3D / Tekla, S-JTSK) put absolute world
 * coordinates in the swept solid's Position (e.g. -740990, -1048454). At
 * magnitude ~1e6 a Float32 buffer only resolves ~0.06 m, so baking the
 * translation in quantizes small profiles: a 0.45 m circle collapses into an
 * irregular polygon whose facets exceed the 30° crease threshold, and the
 * crease pass then hard-edges every seam — the cylinder renders as a lumpy
 * faceted prism instead of a smooth one.
 *
 * Fix: bake only rotation/scale into the buffer (the geometry is local and
 * small, so Float32 is exact there) and carry the translation as
 * userData.localOrigin, re-applied downstream in doubles by _itemMatrix — the
 * same scheme geometryFromPositionsIndices already uses for tessellated meshes.
 */
function applyPlacementKeepingOrigin(geom, matrix) {
  const translation = new THREE.Vector3();
  const rotation = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  matrix.decompose(translation, rotation, scale);
  geom.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(), rotation, scale));
  geom.userData = geom.userData || {};
  const lo = geom.userData.localOrigin;
  geom.userData.localOrigin = lo
    ? [lo[0] + translation.x, lo[1] + translation.y, lo[2] + translation.z]
    : [translation.x, translation.y, translation.z];
}

/**
 * Merge coincident vertices in-place via a spatial hash (O(n) instead of
 * O(n²)). Polygons in IFC are stored without shared vertices across faces;
 * after triangulation each face contributes its own vertices. Merging makes
 * computeVertexNormals() smooth across former polygon boundaries — curved
 * surfaces (tessellated cylinders, retaining walls, road profiles) stop
 * showing the discrete-panel "wrinkled" look and look properly smooth.
 *
 * Sharp corners (e.g. 90° wall edges) get slightly rounded by this, which
 * is fine for civil/building rendering; the edge-line overlay still picks
 * them out visually.
 *
 * tolerance is in geometry units (metres for these files).
 */
export function mergeVerticesInPlace(geom, tolerance = 1e-4) {
  const posAttr = geom.attributes.position;
  if (!posAttr) return geom;
  const positions = posAttr.array;
  const vertexCount = positions.length / 3;
  if (vertexCount === 0) return geom;

  const scale = 1 / tolerance;
  const newPositions = [];
  const hashToNew = new Map();
  const oldToNew = new Int32Array(vertexCount);

  for (let i = 0; i < vertexCount; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    const hash = `${Math.round(x * scale)}|${Math.round(y * scale)}|${Math.round(z * scale)}`;
    let newIdx = hashToNew.get(hash);
    if (newIdx === undefined) {
      newIdx = newPositions.length / 3;
      newPositions.push(x, y, z);
      hashToNew.set(hash, newIdx);
    }
    oldToNew[i] = newIdx;
  }
  const merged = newPositions.length !== positions.length;

  // Rebuild the index buffer, dropping triangles the weld degenerated.
  // Micro-edges in CAD tessellations (sub-tolerance slivers) collapse two
  // corners onto one index ([v,v,w]); keeping those zero-area faces feeds
  // garbage normals into the crease pass and broke its index rewrite
  // (spike triangles all converging on vertex 0).
  // Also drop triangles with three distinct but collinear corners. Revit /
  // ArchiCAD face sets carry ~1–10 % of such faces straight from the source
  // (collinear IfcIndexedPolygonalFace triples, quads with a point on an
  // edge, n-gons with collinear vertices that earcut slices into slivers).
  // They never rasterize, but each one spawns an extra zero-normal cluster in
  // computeCreasedVertexNormals and can hit its 16-cluster cap. The test is
  // relative (sin²(angle) ≤ 1e-24 — effectively exact zero), so real slivers
  // are kept.
  const oldIndex = geom.index ? geom.index.array : null;
  const triCount = (oldIndex ? oldIndex.length : vertexCount) / 3;
  const kept = [];
  for (let t = 0; t < triCount; t++) {
    const a = oldToNew[oldIndex ? oldIndex[t * 3]     : t * 3];
    const b = oldToNew[oldIndex ? oldIndex[t * 3 + 1] : t * 3 + 1];
    const c = oldToNew[oldIndex ? oldIndex[t * 3 + 2] : t * 3 + 2];
    if (a === b || b === c || a === c) continue;
    const ax = newPositions[a * 3], ay = newPositions[a * 3 + 1], az = newPositions[a * 3 + 2];
    const ux = newPositions[b * 3] - ax, uy = newPositions[b * 3 + 1] - ay, uz = newPositions[b * 3 + 2] - az;
    const vx = newPositions[c * 3] - ax, vy = newPositions[c * 3 + 1] - ay, vz = newPositions[c * 3 + 2] - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const area2 = nx * nx + ny * ny + nz * nz;
    const edges2 = (ux * ux + uy * uy + uz * uz) * (vx * vx + vy * vy + vz * vz);
    if (!(area2 > 1e-24 * edges2)) continue;
    kept.push(a, b, c);
  }
  if (!merged && kept.length === triCount * 3) return geom; // nothing merged, nothing dropped
  const newIndexArray = new Uint32Array(kept);

  geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(newPositions), 3));
  geom.setIndex(new THREE.BufferAttribute(newIndexArray, 1));
  // Existing normal / uv attributes become invalid after vertex merge — drop them.
  geom.deleteAttribute('normal');
  return geom;
}

/**
 * Compute crease-aware vertex normals on an indexed geometry IN PLACE.
 *
 * Why this exists: `computeVertexNormals()` averages face normals across every
 * face incident at a vertex. On Civil3D tessellations the road/deck profile
 * is sampled from a parametric spline, so adjacent "flat" triangles actually
 * have face normals that differ by 0.1°–1°. The smooth average then varies
 * subtly across the surface and, at distance, shows up as visible shading
 * patches ("kocourkov" on flat slabs).
 *
 * The CAD-standard fix: for each vertex, cluster incident faces by normal
 * similarity. Each cluster gets ONE averaged normal. Faces in the same
 * cluster share a vertex (smooth shading on near-coplanar surfaces); faces
 * in different clusters get a duplicated vertex (hard edge at sharp corners).
 *
 * Unlike THREE.BufferGeometryUtils.toCreasedNormals, this preserves the index
 * buffer (only duplicates vertices at actual creases) — important for the 8GB
 * RAM ceiling on large infrastructure models.
 *
 * creaseAngleRad: faces within this angle of an existing cluster join it.
 * 30° (the CAD-standard crease default) keeps flat tessellated surfaces
 * smooth and dense cylinders/arcs (<30° per segment) smooth, while hard-
 * edging real corners INCLUDING 45° chamfers — bridge pillars and channel
 * break lines commonly use 30–50° bevels that a 50° threshold misses.
 */
export function computeCreasedVertexNormals(geom, creaseAngleRad = Math.PI * 30 / 180) {
  const positions = geom.attributes.position?.array;
  const idxAttr = geom.index;
  if (!positions || !idxAttr) {
    geom.computeVertexNormals();
    return;
  }
  const idx = idxAttr.array;
  const numFaces = idx.length / 3;
  const numVerts = positions.length / 3;
  const cosT = Math.cos(creaseAngleRad);

  // 1. Per-face normals (normalized).
  const fnx = new Float32Array(numFaces);
  const fny = new Float32Array(numFaces);
  const fnz = new Float32Array(numFaces);
  for (let f = 0; f < numFaces; f++) {
    const ia = idx[f * 3] * 3, ib = idx[f * 3 + 1] * 3, ic = idx[f * 3 + 2] * 3;
    const ax = positions[ia],     ay = positions[ia + 1], az = positions[ia + 2];
    const ex = positions[ib]     - ax, ey = positions[ib + 1] - ay, ez = positions[ib + 2] - az;
    const gx = positions[ic]     - ax, gy = positions[ic + 1] - ay, gz = positions[ic + 2] - az;
    let nx = ey * gz - ez * gy;
    let ny = ez * gx - ex * gz;
    let nz = ex * gy - ey * gx;
    const len = Math.hypot(nx, ny, nz) || 1;
    fnx[f] = nx / len; fny[f] = ny / len; fnz[f] = nz / len;
  }

  // 2. Vertex → incident faces (CSR layout for cache locality + zero alloc per vertex).
  const faceCount = new Int32Array(numVerts);
  for (let i = 0; i < idx.length; i++) faceCount[idx[i]]++;
  const faceOff = new Int32Array(numVerts + 1);
  for (let v = 0; v < numVerts; v++) faceOff[v + 1] = faceOff[v] + faceCount[v];
  const vertFaces = new Int32Array(idx.length);
  const cursor = new Int32Array(numVerts);
  for (let f = 0; f < numFaces; f++) {
    for (let k = 0; k < 3; k++) {
      const v = idx[f * 3 + k];
      vertFaces[faceOff[v] + cursor[v]++] = f;
    }
  }

  // 3. For each vertex, cluster incident faces by normal similarity.
  //    Emit one new vertex per cluster. Most vertices on smooth surfaces
  //    produce exactly one cluster (no duplication).
  const newPos = [];
  const newNor = [];
  const newIdx = new Uint32Array(idx.length);
  // We rewrite the index buffer below; for each (face, vertex-slot) we need
  // to know which cluster's new-index to use. Track per-face slot remapping.

  // Scratch for clusters of the current vertex (reused).
  const cSumX = new Float64Array(16);
  const cSumY = new Float64Array(16);
  const cSumZ = new Float64Array(16);
  const cCount = new Int32Array(16);
  const cNewIdx = new Int32Array(16);

  for (let v = 0; v < numVerts; v++) {
    const start = faceOff[v];
    const end = faceOff[v + 1];
    if (start === end) continue;
    const px = positions[v * 3], py = positions[v * 3 + 1], pz = positions[v * 3 + 2];

    // Per-face cluster assignment for this vertex.
    let numClusters = 0;
    const faceCluster = new Int32Array(end - start);

    for (let j = start; j < end; j++) {
      const f = vertFaces[j];
      const nx = fnx[f], ny = fny[f], nz = fnz[f];
      let matched = -1;
      for (let c = 0; c < numClusters; c++) {
        // Cluster avg direction (un-normalized sum still works for dot test
        // since members are unit and cluster size is small — we re-normalize
        // when emitting).
        const sx = cSumX[c], sy = cSumY[c], sz = cSumZ[c];
        const slen = Math.hypot(sx, sy, sz) || 1;
        const dot = (sx * nx + sy * ny + sz * nz) / slen;
        if (dot >= cosT) { matched = c; break; }
      }
      if (matched < 0) {
        if (numClusters >= cSumX.length) break; // safety cap (16 distinct face dirs at one vertex is already pathological)
        matched = numClusters++;
        cSumX[matched] = 0; cSumY[matched] = 0; cSumZ[matched] = 0;
        cCount[matched] = 0;
      }
      cSumX[matched] += nx; cSumY[matched] += ny; cSumZ[matched] += nz;
      cCount[matched]++;
      faceCluster[j - start] = matched;
    }

    // Emit one new vertex per cluster.
    for (let c = 0; c < numClusters; c++) {
      const sx = cSumX[c], sy = cSumY[c], sz = cSumZ[c];
      const slen = Math.hypot(sx, sy, sz) || 1;
      cNewIdx[c] = newPos.length / 3;
      newPos.push(px, py, pz);
      newNor.push(sx / slen, sy / slen, sz / slen);
    }

    // Rewrite indices: each face's slot for vertex v gets its cluster's new vertex id.
    for (let j = start; j < end; j++) {
      const f = vertFaces[j];
      const nv = cNewIdx[faceCluster[j - start]];
      // Rewrite EVERY slot of face f that references v — a degenerate face
      // ([v,v,w]) hits v in two slots; a first-match-only chain would leave
      // the second slot at its Uint32Array default (0), silently wiring the
      // triangle to vertex 0 and producing metre-long spike artifacts.
      for (let k = 0; k < 3; k++) {
        if (idx[f * 3 + k] === v) newIdx[f * 3 + k] = nv;
      }
    }
  }

  geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(newPos), 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(newNor), 3));
  geom.setIndex(new THREE.BufferAttribute(newIdx, 1));
}

/**
 * Extract topology-based feature edges from an indexed BufferGeometry.
 *
 * A feature edge is any triangle-mesh edge where:
 *   - it's a boundary edge (used by exactly one face) — outlines the open
 *     border of a surface model (e.g. road TIN edge, terrain cut), or
 *   - two adjacent face normals differ by more than `creaseAngleRad`.
 *
 * Coplanar tessellation seams (a curved road profile sampled into many
 * triangles) sit below the angle threshold and DO NOT produce edges, so the
 * resulting line layer reads as the structural "drawing" of the model —
 * silhouettes, sharp corners, holes — instead of every triangulation seam.
 *
 * Output: Float32Array [x0,y0,z0, x1,y1,z1, ...] where every consecutive
 * pair forms one line segment — directly feeds THREE.BufferGeometry for
 * THREE.LineSegments rendering.
 *
 * Phase 4b. Default angle 30° matches computeCreasedVertexNormals so the
 * two passes share their notion of "sharp": vertices the crease pass
 * duplicated (different normal clusters) align with edges this pass emits.
 * (Was 50°, which silently dropped 45° chamfer corners on pillars and
 * 30–45° break lines in channel beds — verified on D214_SO132001.)
 */
export function extractFeatureEdges(geom, creaseAngleRad = Math.PI * 30 / 180, minLength = 1e-3) {
  const positions = geom.attributes.position?.array;
  const idxAttr = geom.index;
  if (!positions || !idxAttr) return new Float32Array(0);
  const idx = idxAttr.array;
  const numFaces = idx.length / 3;
  const cosT = Math.cos(creaseAngleRad);
  const minLenSq = minLength * minLength;

  // Per-face normals. Degenerate triangles (cross length 0 — repeated indices
  // or collinear vertices after vertex merging) get a sentinel zero normal
  // and are skipped in the edge sweep so they don't emit length-zero segments.
  const fnx = new Float32Array(numFaces);
  const fny = new Float32Array(numFaces);
  const fnz = new Float32Array(numFaces);
  const faceDegenerate = new Uint8Array(numFaces);
  for (let f = 0; f < numFaces; f++) {
    const i0 = idx[f * 3], i1 = idx[f * 3 + 1], i2 = idx[f * 3 + 2];
    if (i0 === i1 || i1 === i2 || i0 === i2) { faceDegenerate[f] = 1; continue; }
    const ia = i0 * 3, ib = i1 * 3, ic = i2 * 3;
    const ax = positions[ia], ay = positions[ia + 1], az = positions[ia + 2];
    const ex = positions[ib] - ax, ey = positions[ib + 1] - ay, ez = positions[ib + 2] - az;
    const gx = positions[ic] - ax, gy = positions[ic + 1] - ay, gz = positions[ic + 2] - az;
    let nx = ey * gz - ez * gy;
    let ny = ez * gx - ex * gz;
    let nz = ex * gy - ey * gx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-12) { faceDegenerate[f] = 1; continue; }
    fnx[f] = nx / len; fny[f] = ny / len; fnz[f] = nz / len;
  }

  // Edge map keyed by sorted vertex pair "a|b" (a<b). Value = first face id;
  // when a second face encounters the same edge, we test the dot of normals
  // and emit if it's below threshold. Boundary edges (only one face) are
  // emitted at the end.
  // Using a regular Map keyed by a packed-pair number for speed: with up to
  // ~2^21 vertices per mesh we can fit two indices in one 53-bit JS number.
  const edgeMap = new Map();   // packedKey → firstFaceId
  const out = [];

  function tryEmit(a, b) {
    const aIdx = a * 3, bIdx = b * 3;
    const dx = positions[aIdx] - positions[bIdx];
    const dy = positions[aIdx + 1] - positions[bIdx + 1];
    const dz = positions[aIdx + 2] - positions[bIdx + 2];
    if (dx * dx + dy * dy + dz * dz < minLenSq) return;  // skip degenerate / tessellation noise
    out.push(
      positions[aIdx], positions[aIdx + 1], positions[aIdx + 2],
      positions[bIdx], positions[bIdx + 1], positions[bIdx + 2]
    );
  }

  function processEdge(va, vb, faceId) {
    const a = va < vb ? va : vb;
    const b = va < vb ? vb : va;
    const key = a * 4194304 + b; // 22-bit shift; fits in safe integer
    const other = edgeMap.get(key);
    if (other === undefined) {
      edgeMap.set(key, faceId);
      return;
    }
    const dot = fnx[other] * fnx[faceId] + fny[other] * fny[faceId] + fnz[other] * fnz[faceId];
    if (dot < cosT) tryEmit(a, b);
    // Mark as "shared with a second face" so the boundary sweep ignores it.
    edgeMap.set(key, -1);
  }

  for (let f = 0; f < numFaces; f++) {
    if (faceDegenerate[f]) continue;
    const i0 = idx[f * 3], i1 = idx[f * 3 + 1], i2 = idx[f * 3 + 2];
    processEdge(i0, i1, f);
    processEdge(i1, i2, f);
    processEdge(i2, i0, f);
  }

  // Boundary edges — open-shell outlines (Civil 3D ShellBasedSurfaceModel
  // road profiles, terrain cuts). Any edge still holding a face id (not -1)
  // was seen by exactly one face.
  for (const [key, firstFace] of edgeMap) {
    if (firstFace === -1) continue;
    const a = Math.floor(key / 4194304);
    const b = key % 4194304;
    tryEmit(a, b);
  }

  return new Float32Array(out);
}

// -------------------- IfcTriangulatedFaceSet --------------------

export function triangulatedFaceSetToGeometry(entityIndex, expressId) {
  const entity = entityIndex.byExpressId(expressId);
  if (!entity || entity.type !== 'IFCTRIANGULATEDFACESET') return null;
  const parts = splitParams(entity.params);
  const coordRef = parseRef(parts[0]);
  if (!coordRef) return null;
  const coordEntity = entityIndex.byExpressId(coordRef);
  if (!coordEntity || coordEntity.type !== 'IFCCARTESIANPOINTLIST3D') return null;
  const coordParts = splitParams(coordEntity.params);
  const points = parsePointList(coordParts[0]);
  if (!parts[3] || parts[3] === '$') return null;
  const triangles = parseIntTripleList(parts[3]);

  // Subtract per-mesh centroid in double precision before Float32 conversion
  // (see geometryFromPositionsIndices for context).
  let cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < points.length; i++) {
    cx += points[i][0]; cy += points[i][1]; cz += points[i][2];
  }
  cx /= points.length; cy /= points.length; cz /= points.length;

  const positionArr = new Float32Array(points.length * 3);
  for (let i = 0; i < points.length; i++) {
    positionArr[i * 3]     = points[i][0] - cx;
    positionArr[i * 3 + 1] = points[i][1] - cy;
    positionArr[i * 3 + 2] = points[i][2] - cz;
  }
  const indexArr = new Uint32Array(triangles.length * 3);
  for (let i = 0; i < triangles.length; i++) {
    indexArr[i * 3]     = triangles[i][0] - 1;
    indexArr[i * 3 + 1] = triangles[i][1] - 1;
    indexArr[i * 3 + 2] = triangles[i][2] - 1;
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positionArr, 3));
  geom.setIndex(new THREE.BufferAttribute(indexArr, 1));
  geom.userData = geom.userData || {};
  geom.userData.localOrigin = [cx, cy, cz];
  mergeVerticesInPlace(geom, 1e-4);
  computeCreasedVertexNormals(geom);
  return geom;
}

// -------------------- IfcFacetedBrep --------------------

export function facetedBrepToGeometry(entityIndex, expressId) {
  const entity = entityIndex.byExpressId(expressId);
  if (!entity || entity.type !== 'IFCFACETEDBREP') return null;
  const parts = splitParams(entity.params);
  const shellRef = parseRef(parts[0]);
  if (!shellRef) return null;
  const positions = [];
  const indices = [];
  appendClosedShell(entityIndex, shellRef, positions, indices);
  return geometryFromPositionsIndices(positions, indices);
}

// -------------------- IfcShellBasedSurfaceModel --------------------

/**
 * IFC: IFCSHELLBASEDSURFACEMODEL(SbsmBoundary)
 *   SbsmBoundary → list of refs to IfcClosedShell or IfcOpenShell
 * Civil 3D's primary export representation — collection of shells.
 */
export function shellBasedSurfaceModelToGeometry(entityIndex, expressId) {
  const entity = entityIndex.byExpressId(expressId);
  if (!entity || entity.type !== 'IFCSHELLBASEDSURFACEMODEL') return null;
  const parts = splitParams(entity.params);
  const shellRefs = parseRefList(parts[0]);
  if (shellRefs.length === 0) return null;
  const positions = [];
  const indices = [];
  for (const shellId of shellRefs) {
    appendClosedShell(entityIndex, shellId, positions, indices);
  }
  return geometryFromPositionsIndices(positions, indices);
}

// -------------------- IfcPolygonalFaceSet --------------------

/**
 * IFC: IFCPOLYGONALFACESET(Coordinates, Closed, Faces, PnIndex)
 *   Coordinates → IfcCartesianPointList3D
 *   Faces → list of IfcIndexedPolygonalFace(CoordIndex) [or WithVoids subtype]
 *   PnIndex → optional remap (ignored)
 * IfcIndexedPolygonalFace.params: ((idx1,idx2,idx3,...))  1-based STEP indices.
 */
export function polygonalFaceSetToGeometry(entityIndex, expressId) {
  const entity = entityIndex.byExpressId(expressId);
  if (!entity || entity.type !== 'IFCPOLYGONALFACESET') return null;
  const parts = splitParams(entity.params);
  const coordRef = parseRef(parts[0]);
  if (!coordRef) return null;
  const coordEntity = entityIndex.byExpressId(coordRef);
  if (!coordEntity || coordEntity.type !== 'IFCCARTESIANPOINTLIST3D') return null;
  const coordParts = splitParams(coordEntity.params);
  const allPoints = parsePointList(coordParts[0]);

  const faceRefs = parseRefList(parts[2]);
  const positions = [];
  const indices = [];

  // Per-face colour from IfcIndexedColourMap — when present, build a vertex
  // colour buffer in parallel so the viewer can render Revit/ArchiCAD's
  // per-face palette instead of a flat material tint.
  const colourMapEntity = findIndexedColourMapForFaceSet(entityIndex, expressId);
  const colourMap = colourMapEntity ? resolveIndexedColourMap(entityIndex, colourMapEntity) : null;
  const vertexColors = colourMap ? [] : null;

  for (let f = 0; f < faceRefs.length; f++) {
    const face = entityIndex.byExpressId(faceRefs[f]);
    if (!face) continue;
    // IfcIndexedPolygonalFace:           (CoordIndex)
    // IfcIndexedPolygonalFaceWithVoids:  (CoordIndex, InnerCoordIndices)
    const faceParts = splitParams(face.params);
    const outerRaw = faceParts[0];
    if (!outerRaw) continue;
    const outerIdx = outerRaw.replace(/^\(/, '').replace(/\)$/, '').split(',').map(s => parseInt(s.trim(), 10));
    const outerPolygon = [];
    for (const i of outerIdx) {
      if (!Number.isFinite(i) || i < 1 || i > allPoints.length) continue;
      outerPolygon.push(allPoints[i - 1]);
    }

    const vertsBefore = positions.length / 3;
    if (face.type === 'IFCINDEXEDPOLYGONALFACEWITHVOIDS' && faceParts[1]) {
      // InnerCoordIndices is a list of index-lists: ((i1, i2, ...), (j1, j2, ...), ...)
      const innerRaw = faceParts[1];
      const innerLists = parseListOfNumberLists(innerRaw, parseInt);
      const holes = [];
      for (const innerIdx of innerLists) {
        const holePolygon = [];
        for (const i of innerIdx) {
          if (!Number.isFinite(i) || i < 1 || i > allPoints.length) continue;
          holePolygon.push(allPoints[i - 1]);
        }
        if (holePolygon.length >= 3) holes.push(holePolygon);
      }
      pushTriangulatedPolygonWithHoles(outerPolygon, holes, positions, indices);
    } else {
      pushTriangulatedPolygon(outerPolygon, positions, indices);
    }
    const vertsAfter = positions.length / 3;

    // Emit one RGB triple per vertex added for this face. Falls back to mid-grey
    // when the colour index is missing/out-of-range to keep buffer length consistent.
    if (vertexColors) {
      const ci = colourMap.indexPerFace[f];
      const rgb = (Number.isFinite(ci) && ci >= 1 && ci <= colourMap.palette.length)
        ? colourMap.palette[ci - 1]
        : [0.5, 0.5, 0.5];
      for (let v = vertsBefore; v < vertsAfter; v++) {
        vertexColors.push(rgb[0] || 0, rgb[1] || 0, rgb[2] || 0);
      }
    }
  }

  const geom = geometryFromPositionsIndices(positions, indices);
  if (geom && vertexColors && vertexColors.length === positions.length) {
    geom.setAttribute('color', new THREE.BufferAttribute(new Float32Array(vertexColors), 3));
  }
  return geom;
}

/**
 * Parse a STEP "list of number lists" like "((1,2,3),(4,5,6))" → [[1,2,3], [4,5,6]].
 * Pass parseFloat to get [[r,g,b], ...] for IfcColourRgbList.ColourList,
 * or parseInt for IfcIndexedPolygonalFaceWithVoids.InnerCoordIndices.
 */
function parseListOfNumberLists(raw, parser = parseInt) {
  if (!raw) return [];
  const trimmed = raw.replace(/^\(/, '').replace(/\)$/, '').trim();
  const out = [];
  let depth = 0;
  let start = -1;
  for (let i = 0; i < trimmed.length; i++) {
    const c = trimmed[i];
    if (c === '(') {
      if (depth === 0) start = i + 1;
      depth++;
    } else if (c === ')') {
      depth--;
      if (depth === 0 && start >= 0) {
        const inner = trimmed.slice(start, i);
        out.push(inner.split(',').map(s => parser(s.trim(), 10)).filter(Number.isFinite));
        start = -1;
      }
    }
  }
  return out;
}

/**
 * Find an IfcIndexedColourMap whose MappedTo references the given tessellated
 * face set. Returns the colour-map entity or null.
 *
 * IfcIndexedColourMap(MappedTo, Opacity, Colours, ColourIndex)
 * — used by Revit/ArchiCAD to attach per-face RGB to IfcPolygonalFaceSet.
 */
function findIndexedColourMapForFaceSet(entityIndex, faceSetId) {
  const candidates = entityIndex.byType ? entityIndex.byType('IFCINDEXEDCOLOURMAP') : [];
  if (!candidates || candidates.length === 0) return null;
  for (const cm of candidates) {
    const parts = splitParams(cm.params);
    const mappedToRef = parseRef(parts[0]);
    if (mappedToRef === faceSetId) return cm;
  }
  return null;
}

/**
 * Resolve an IfcIndexedColourMap to { palette: [[r,g,b],...], indexPerFace: [1,2,1,...] }.
 * Indices are 1-based as stored in STEP. Returns null if any required field is missing.
 */
function resolveIndexedColourMap(entityIndex, colourMapEntity) {
  const parts = splitParams(colourMapEntity.params);
  const coloursRef = parseRef(parts[2]);
  const ciRaw = parts[3];
  if (!coloursRef || !ciRaw) return null;
  const coloursEntity = entityIndex.byExpressId(coloursRef);
  if (!coloursEntity || coloursEntity.type !== 'IFCCOLOURRGBLIST') return null;
  const palette = parseListOfNumberLists(splitParams(coloursEntity.params)[0], parseFloat);
  if (!palette || palette.length === 0) return null;
  const indexPerFace = ciRaw.replace(/^\(/, '').replace(/\)$/, '')
    .split(',').map(s => parseInt(s.trim(), 10)).filter(Number.isFinite);
  if (indexPerFace.length === 0) return null;
  return { palette, indexPerFace };
}

// -------------------- Profile parsing (2D outline) --------------------

const CIRCLE_SEGMENTS = 32;

/**
 * Build a 2D polygon (array of [x, y]) from various IfcProfileDef subtypes.
 * Returns { outer: [[x,y]...], holes: [[[x,y]...], ...] } or null.
 */
function resolveProfilePoints(entityIndex, profileId) {
  const profile = entityIndex.byExpressId(profileId);
  if (!profile) return null;
  const parts = splitParams(profile.params);

  switch (profile.type) {
    case 'IFCROUNDEDRECTANGLEPROFILEDEF':
    case 'IFCRECTANGLEPROFILEDEF': {
      // (ProfileType, ProfileName, Position, XDim, YDim[, RoundingRadius])
      const xDim = parseFloatScalar(parts[3]);
      const yDim = parseFloatScalar(parts[4]);
      if (!xDim || !yDim) return null;
      const hx = xDim / 2, hy = yDim / 2;
      let outer = [[-hx, -hy], [hx, -hy], [hx, hy], [-hx, hy]];
      if (profile.type === 'IFCROUNDEDRECTANGLEPROFILEDEF') {
        outer = roundCorners(outer, Array(4).fill(parseFloatScalar(parts[5])));
      }
      outer = apply2DProfilePosition(entityIndex, parts[2], outer);
      return { outer, holes: [] };
    }
    case 'IFCCIRCLEPROFILEDEF': {
      // (ProfileType, ProfileName, Position, Radius)
      const r = parseFloatScalar(parts[3]);
      if (!r) return null;
      const outer = [];
      for (let i = 0; i < CIRCLE_SEGMENTS; i++) {
        const t = (i / CIRCLE_SEGMENTS) * Math.PI * 2;
        outer.push([Math.cos(t) * r, Math.sin(t) * r]);
      }
      return { outer: apply2DProfilePosition(entityIndex, parts[2], outer), holes: [] };
    }
    case 'IFCCIRCLEHOLLOWPROFILEDEF': {
      // (ProfileType, ProfileName, Position, Radius, WallThickness)
      const r = parseFloatScalar(parts[3]);
      const wt = parseFloatScalar(parts[4]);
      if (!r || !wt) return null;
      const ri = r - wt;
      const outer = [], hole = [];
      for (let i = 0; i < CIRCLE_SEGMENTS; i++) {
        const t = (i / CIRCLE_SEGMENTS) * Math.PI * 2;
        outer.push([Math.cos(t) * r, Math.sin(t) * r]);
        // Hole goes in opposite winding so it subtracts
        hole.push([Math.cos(-t) * ri, Math.sin(-t) * ri]);
      }
      const pos = parts[2];
      return {
        outer: apply2DProfilePosition(entityIndex, pos, outer),
        holes: [apply2DProfilePosition(entityIndex, pos, hole)]
      };
    }
    case 'IFCRECTANGLEHOLLOWPROFILEDEF': {
      // (ProfileType, ProfileName, Position, XDim, YDim, WallThickness, InnerFilletRadius, OuterFilletRadius)
      const xDim = parseFloatScalar(parts[3]);
      const yDim = parseFloatScalar(parts[4]);
      const wt = parseFloatScalar(parts[5]);
      if (!xDim || !yDim || !wt) return null;
      const hx = xDim / 2, hy = yDim / 2;
      const ihx = hx - wt, ihy = hy - wt;
      const outer = [[-hx, -hy], [hx, -hy], [hx, hy], [-hx, hy]];
      const hole = [[-ihx, -ihy], [-ihx, ihy], [ihx, ihy], [ihx, -ihy]]; // reversed winding
      return {
        outer: apply2DProfilePosition(entityIndex, parts[2], roundCorners(outer, Array(4).fill(parseFloatScalar(parts[7])))),
        holes: [apply2DProfilePosition(entityIndex, parts[2], roundCorners(hole, Array(4).fill(parseFloatScalar(parts[6]))))]
      };
    }
    case 'IFCISHAPEPROFILEDEF': {
      // (ProfileType, ProfileName, Position, OverallWidth, OverallDepth, WebThickness, FlangeThickness, ...)
      const bf = parseFloatScalar(parts[3]); // flange width
      const h  = parseFloatScalar(parts[4]); // overall depth
      const tw = parseFloatScalar(parts[5]); // web thickness
      const tf = parseFloatScalar(parts[6]); // flange thickness
      if (!bf || !h || !tw || !tf) return null;
      const hx = bf / 2, hy = h / 2, hw = tw / 2;
      const yi = hy - tf;
      const outer = [
        [-hx, -hy], [hx, -hy], [hx, -yi], [hw, -yi],
        [hw,  yi], [hx,  yi], [hx,  hy], [-hx,  hy],
        [-hx, yi], [-hw, yi], [-hw, -yi], [-hx, -yi]
      ];
      const fillet = parseFloatScalar(parts[7]), edge = parseFloatScalar(parts[8]);
      return { outer: apply2DProfilePosition(entityIndex, parts[2], roundCorners(outer, { 2: edge, 3: fillet, 4: fillet, 5: edge, 8: edge, 9: fillet, 10: fillet, 11: edge })), holes: [] };
    }
    case 'IFCLSHAPEPROFILEDEF': {
      // (ProfileType, ProfileName, Position, Depth, Width, Thickness, ...)
      const h = parseFloatScalar(parts[3]);
      const w = parseFloatScalar(parts[4]) || h;
      const t = parseFloatScalar(parts[5]);
      if (!h || !t) return null;
      // IFC4: střed souřadnic Position = střed obalového obdélníku profilu
      // (svislá stojina vlevo, vodorovná dole).
      const hx = w / 2, hy = h / 2;
      const outer = [
        [-hx, -hy], [hx, -hy], [hx, -hy + t],
        [-hx + t, -hy + t], [-hx + t, hy], [-hx, hy]
      ];
      const fillet = parseFloatScalar(parts[6]), edge = parseFloatScalar(parts[7]);
      return { outer: apply2DProfilePosition(entityIndex, parts[2], roundCorners(outer, { 2: edge, 3: fillet, 4: edge })), holes: [] };
    }
    case 'IFCTSHAPEPROFILEDEF': {
      // (ProfileType, ProfileName, Position, Depth, FlangeWidth, WebThickness, FlangeThickness, ...)
      const h = parseFloatScalar(parts[3]);
      const bf = parseFloatScalar(parts[4]);
      const tw = parseFloatScalar(parts[5]);
      const tf = parseFloatScalar(parts[6]);
      if (!h || !bf || !tw || !tf) return null;
      // IFC4: střed souřadnic Position = střed obalového obdélníku profilu
      // (příruba nahoře v +y, stojina dolů). Ověřeno oraclem web-ifc na
      // beam-parametric-cross-section.ifc (posun o Depth/2 před opravou).
      const hx = bf / 2, hw = tw / 2, hy = h / 2;
      const outer = [
        [-hx, hy - tf], [-hx, hy], [hx, hy], [hx, hy - tf],
        [hw, hy - tf], [hw, -hy], [-hw, -hy], [-hw, hy - tf]
      ];
      const fillet = parseFloatScalar(parts[7]), edge = parseFloatScalar(parts[8]), webEdge = parseFloatScalar(parts[9]);
      return { outer: apply2DProfilePosition(entityIndex, parts[2], roundCorners(outer, { 0: edge, 3: edge, 4: fillet, 5: webEdge, 6: webEdge, 7: fillet })), holes: [] };
    }
    case 'IFCCSHAPEPROFILEDEF': {
      // (ProfileType, ProfileName, Position, Depth, Width, WallThickness, Girth, InternalFilletRadius)
      const h = parseFloatScalar(parts[3]);
      const w = parseFloatScalar(parts[4]);
      const t = parseFloatScalar(parts[5]);
      if (!h || !w || !t) return null;
      const hx = w / 2, hy = h / 2;
      const lip = Math.max(parseFloatScalar(parts[6]) || 0, t);
      const inner = parseFloatScalar(parts[7]);
      const bend = inner > 0 ? inner + t : null;
      // Without lips (girth up to the wall thickness) the flanges simply end.
      const outer = lip > t
        ? roundCorners([
          [-hx, -hy], [hx, -hy], [hx, -hy + lip], [hx - t, -hy + lip], [hx - t, -hy + t], [-hx + t, -hy + t],
          [-hx + t, hy - t], [hx - t, hy - t], [hx - t, hy - lip], [hx, hy - lip], [hx, hy], [-hx, hy]
        ], { 0: bend, 1: bend, 4: inner, 5: inner, 6: inner, 7: inner, 10: bend, 11: bend })
        : roundCorners([
          [-hx, -hy], [hx, -hy], [hx, -hy + t], [-hx + t, -hy + t],
          [-hx + t, hy - t], [hx, hy - t], [hx, hy], [-hx, hy]
        ], { 0: bend, 3: inner, 4: inner, 7: bend });
      return { outer: apply2DProfilePosition(entityIndex, parts[2], outer), holes: [] };
    }
    case 'IFCARBITRARYCLOSEDPROFILEDEF': {
      // (ProfileType, ProfileName, OuterCurve)
      const curveRef = parseRef(parts[2]);
      const outer = resolveCurvePoints2D(entityIndex, curveRef);
      if (!outer || outer.length < 3) return null;
      return { outer, holes: [] };
    }
    case 'IFCARBITRARYPROFILEDEFWITHVOIDS': {
      // (ProfileType, ProfileName, OuterCurve, InnerCurves)
      const curveRef = parseRef(parts[2]);
      const outer = resolveCurvePoints2D(entityIndex, curveRef);
      if (!outer || outer.length < 3) return null;
      const innerRefs = parseRefList(parts[3]);
      const holes = [];
      for (const r of innerRefs) {
        const h = resolveCurvePoints2D(entityIndex, r);
        if (h && h.length >= 3) holes.push(h);
      }
      return { outer, holes };
    }
    case 'IFCUSHAPEPROFILEDEF': {
      // (ProfileType, ProfileName, Position, Depth, FlangeWidth, WebThickness, FlangeThickness, FilletRadius, EdgeRadius, FlangeSlope)
      const h = parseFloatScalar(parts[3]);
      const b = parseFloatScalar(parts[4]);
      const tw = parseFloatScalar(parts[5]);
      const tf = parseFloatScalar(parts[6]);
      if (!h || !b || !tw || !tf) return null;
      const hx = b / 2, hy = h / 2;
      // C/U-channel: flanges open to the right (positive X)
      const outer = [
        [-hx, -hy], [hx, -hy],
        [hx, -hy + tf], [-hx + tw, -hy + tf],
        [-hx + tw, hy - tf], [hx, hy - tf],
        [hx, hy], [-hx, hy]
      ];
      const fillet = parseFloatScalar(parts[7]), edge = parseFloatScalar(parts[8]);
      return { outer: apply2DProfilePosition(entityIndex, parts[2], roundCorners(outer, { 2: edge, 3: fillet, 4: fillet, 5: edge })), holes: [] };
    }
    case 'IFCZSHAPEPROFILEDEF': {
      // (ProfileType, ProfileName, Position, Depth, FlangeWidth, WebThickness, FlangeThickness, FilletRadius, EdgeRadius)
      const h = parseFloatScalar(parts[3]);
      const b = parseFloatScalar(parts[4]);
      const tw = parseFloatScalar(parts[5]);
      const tf = parseFloatScalar(parts[6]);
      if (!h || !b || !tw || !tf) return null;
      const hy = h / 2, hw = tw / 2;
      // Z-profile: top flange to the right, bottom flange to the left
      const outer = [
        [-hw, -hy], [b - hw, -hy],
        [b - hw, -hy + tf], [hw, -hy + tf],
        [hw, hy], [-b + hw, hy],
        [-b + hw, hy - tf], [-hw, hy - tf]
      ];
      const fillet = parseFloatScalar(parts[7]), edge = parseFloatScalar(parts[8]);
      return { outer: apply2DProfilePosition(entityIndex, parts[2], roundCorners(outer, { 2: edge, 3: fillet, 6: edge, 7: fillet })), holes: [] };
    }
    case 'IFCASYMMETRICISHAPEPROFILEDEF': {
      // (ProfileType, ProfileName, Position, BottomFlangeWidth, OverallDepth, WebThickness, BottomFlangeThickness,
      //  BottomFlangeFilletRadius, TopFlangeWidth, TopFlangeThickness, TopFlangeFilletRadius, BottomFlangeEdgeRadius,
      //  BottomFlangeSlope, TopFlangeEdgeRadius, TopFlangeSlope, CentreOfGravityInY)
      const bb = parseFloatScalar(parts[3]); // bottom flange width
      const h  = parseFloatScalar(parts[4]); // depth
      const tw = parseFloatScalar(parts[5]); // web thickness
      const tfb = parseFloatScalar(parts[6]); // bottom flange thickness
      const bt = parseFloatScalar(parts[8]); // top flange width
      const tft = parseFloatScalar(parts[9]); // top flange thickness
      if (!bb || !h || !tw || !tfb || !bt || !tft) return null;
      const hxb = bb / 2, hxt = bt / 2, hy = h / 2, hw = tw / 2;
      const outer = [
        [-hxb, -hy], [hxb, -hy],
        [hxb, -hy + tfb], [hw, -hy + tfb],
        [hw, hy - tft], [hxt, hy - tft],
        [hxt, hy], [-hxt, hy],
        [-hxt, hy - tft], [-hw, hy - tft],
        [-hw, -hy + tfb], [-hxb, -hy + tfb]
      ];
      const bottomFillet = parseFloatScalar(parts[7]), topFillet = parseFloatScalar(parts[10]);
      const bottomEdge = parseFloatScalar(parts[11]), topEdge = parseFloatScalar(parts[13]);
      return { outer: apply2DProfilePosition(entityIndex, parts[2], roundCorners(outer, {
        2: bottomEdge, 3: bottomFillet, 4: topFillet, 5: topEdge, 8: topEdge, 9: topFillet, 10: bottomFillet, 11: bottomEdge
      })), holes: [] };
    }
    case 'IFCELLIPSEPROFILEDEF': {
      // (ProfileType, ProfileName, Position, SemiAxis1, SemiAxis2)
      const a = parseFloatScalar(parts[3]);
      const b = parseFloatScalar(parts[4]);
      if (!a || !b) return null;
      const outer = [];
      for (let i = 0; i < CIRCLE_SEGMENTS; i++) {
        const t = (i / CIRCLE_SEGMENTS) * Math.PI * 2;
        outer.push([Math.cos(t) * a, Math.sin(t) * b]);
      }
      return { outer: apply2DProfilePosition(entityIndex, parts[2], outer), holes: [] };
    }
    case 'IFCTRAPEZIUMPROFILEDEF': {
      // (ProfileType, ProfileName, Position, BottomXDim, TopXDim, YDim, TopXOffset)
      const bx = parseFloatScalar(parts[3]);
      const tx = parseFloatScalar(parts[4]);
      const yDim = parseFloatScalar(parts[5]);
      const offX = parseFloatScalar(parts[6]) || 0;
      if (!bx || !tx || !yDim) return null;
      const hy = yDim / 2;
      // Bottom edge centred on profile origin; top edge offset by TopXOffset.
      const outer = [
        [-bx / 2, -hy], [bx / 2, -hy],
        [offX + tx / 2, hy], [offX - tx / 2, hy]
      ];
      return { outer: apply2DProfilePosition(entityIndex, parts[2], outer), holes: [] };
    }
    case 'IFCDERIVEDPROFILEDEF':
    case 'IFCMIRROREDPROFILEDEF': {
      // (ProfileType, ProfileName, ParentProfile, Operator, Label); mirrored has no operator
      const parent = resolveProfilePoints(entityIndex, parseRef(parts[2]));
      const move = profile.type === 'IFCMIRROREDPROFILEDEF' ? ([x, y]) => [-x, y] : profileOperator(entityIndex, parseRef(parts[3]));
      if (!parent || !move) return null;
      const apply = one => ({ outer: one.outer.map(move), holes: one.holes.map(hole => hole.map(move)) });
      return { ...apply(parent), ...(parent.more && { more: parent.more.map(apply) }) };
    }
    case 'IFCCOMPOSITEPROFILEDEF': {
      // (ProfileType, ProfileName, Profiles, Label); further areas travel in `more`
      const areas = parseRefList(parts[2]).map(id => resolveProfilePoints(entityIndex, id));
      if (areas.length === 0 || areas.some(area => !area)) return null;
      const [first, ...more] = areas.flatMap(({ more: nested = [], ...area }) => [area, ...nested]);
      return { ...first, more };
    }
    case 'IFCCENTERLINEPROFILEDEF': {
      // (ProfileType, ProfileName, Curve, Thickness)
      const line = resolveCurvePoints2D(entityIndex, parseRef(parts[2]));
      const outer = line && thickenPolyline(line, parseFloatScalar(parts[3]));
      return outer && { outer, holes: [] };
    }
    default:
      return null;
  }
}

/** IfcCartesianTransformationOperator2D(nonUniform) as a point mapping, null when invalid. */
function profileOperator(entityIndex, id) {
  const operator = id ? entityIndex.byExpressId(id) : null;
  if (!operator || !operator.type.startsWith('IFCCARTESIANTRANSFORMATIONOPERATOR2D')) return null;
  // (Axis1, Axis2, LocalOrigin, Scale[, Scale2])
  const parts = splitParams(operator.params);
  const unit = ref => {
    const id = parseRef(ref);
    const d = id ? resolveCoords(entityIndex, id) : null;
    const length = d ? Math.hypot(d[0], d[1]) : 0;
    return length > 0 ? [d[0] / length, d[1] / length] : null;
  };
  const second = unit(parts[1]);
  const x = unit(parts[0]) || (second ? [second[1], -second[0]] : [1, 0]);
  let y = [-x[1], x[0]];
  if (second && second[0] * y[0] + second[1] * y[1] < 0) y = [-y[0], -y[1]];
  const origin = resolveCoords(entityIndex, parseRef(parts[2])) || [0, 0];
  const sx = parseFloatScalar(parts[3]) ?? 1;
  const sy = parseFloatScalar(parts[4]) ?? sx;
  return ([a, b]) => [origin[0] + a * sx * x[0] + b * sy * y[0], origin[1] + a * sx * x[1] + b * sy * y[1]];
}

/** Apply IfcAxis2Placement2D (parts ref or '$') to a 2D polygon. */
function apply2DProfilePosition(entityIndex, posRef, polygon) {
  const ref = parseRef(posRef);
  if (!ref) return polygon;
  const pos = entityIndex.byExpressId(ref);
  if (!pos || pos.type !== 'IFCAXIS2PLACEMENT2D') return polygon;
  const posParts = splitParams(pos.params);
  const locId = parseRef(posParts[0]);
  const refDirId = parseRef(posParts[1]);
  const loc = locId ? resolveCoords(entityIndex, locId) : [0, 0];
  const refDir = refDirId ? resolveCoords(entityIndex, refDirId) : [1, 0];
  const cos = refDir[0], sin = refDir[1];
  return polygon.map(([x, y]) => [
    cos * x - sin * y + (loc[0] || 0),
    sin * x + cos * y + (loc[1] || 0)
  ]);
}

/**
 * Plane-angle unit of the project (IfcUnitAssignment → .PLANEANGLEUNIT.) as a
 * factor to radians. Trimmed-curve parameters on IfcCircle / IfcEllipse are
 * expressed in this unit (buildingSMART "curve-parameters-in-degrees" uses
 * IFCCONVERSIONBASEDUNIT DEGREE). Cached on the index; defaults to 1.
 */
function planeAngleScale(entityIndex) {
  if (typeof entityIndex._planeAngleScale === 'number') return entityIndex._planeAngleScale;
  let scale = 1;
  for (const ua of entityIndex.byType('IFCUNITASSIGNMENT')) {
    for (const ref of parseRefList(splitParams(ua.params)[0])) {
      const unit = entityIndex.byExpressId(ref);
      if (!unit || unit.type !== 'IFCCONVERSIONBASEDUNIT') continue;
      // (Dimensions, UnitType, Name, ConversionFactor)
      const uParts = splitParams(unit.params);
      if ((uParts[1] || '').trim() !== '.PLANEANGLEUNIT.') continue;
      const factor = entityIndex.byExpressId(parseRef(uParts[3]));
      if (!factor || factor.type !== 'IFCMEASUREWITHUNIT') continue;
      const m = /\(\s*([-+0-9.eE]+)\s*\)/.exec(splitParams(factor.params)[0] || '');
      const v = m ? parseFloat(m[1]) : NaN;
      if (Number.isFinite(v) && v > 0) scale = v;
    }
  }
  entityIndex._planeAngleScale = scale;
  return scale;
}

/** Parse an IfcTrimmingSelect list "(#12, IFCPARAMETERVALUE(90.))" → { pointId, param }. */
function parseTrimmingSelect(raw) {
  const ptMatch = /#(\d+)/.exec(raw || '');
  const paramMatch = /IFCPARAMETERVALUE\(\s*([-+0-9.eE]+)\s*\)/i.exec(raw || '');
  return {
    pointId: ptMatch ? parseInt(ptMatch[1], 10) : null,
    param: paramMatch ? parseFloat(paramMatch[1]) : null
  };
}

/** Local 2D frame (location + ref direction) of an IfcAxis2Placement2D ref or '$'. */
function placement2DFrame(entityIndex, posRef) {
  const ref = parseRef(posRef);
  const pos = ref ? entityIndex.byExpressId(ref) : null;
  if (!pos || pos.type !== 'IFCAXIS2PLACEMENT2D') return { loc: [0, 0], dir: [1, 0] };
  const posParts = splitParams(pos.params);
  const locId = parseRef(posParts[0]);
  const refDirId = parseRef(posParts[1]);
  const loc = (locId && resolveCoords(entityIndex, locId)) || [0, 0];
  const dir = (refDirId && resolveCoords(entityIndex, refDirId)) || [1, 0];
  const len = Math.hypot(dir[0] || 0, dir[1] || 0) || 1;
  return { loc: [loc[0] || 0, loc[1] || 0], dir: [(dir[0] || 0) / len, (dir[1] || 0) / len] };
}

/**
 * IfcTrimmedCurve over IfcCircle / IfcEllipse / IfcLine → [[x,y],...] from
 * Trim1 to Trim2. SenseAgreement .F. walks the basis curve backwards.
 * Conic trims are angles (project plane-angle unit) or cartesian points —
 * MasterRepresentation picks which one wins when both are given.
 */
function resolveTrimmedCurve2D(entityIndex, parts) {
  // (BasisCurve, Trim1, Trim2, SenseAgreement, MasterRepresentation)
  const basis = entityIndex.byExpressId(parseRef(parts[0]));
  if (!basis) return null;
  const bParts = splitParams(basis.params);
  const trim1 = parseTrimmingSelect(parts[1]);
  const trim2 = parseTrimmingSelect(parts[2]);
  const sense = (parts[3] || '').trim() !== '.F.';
  const preferCartesian = (parts[4] || '').trim() === '.CARTESIAN.';

  if (basis.type === 'IFCLINE') {
    // (Pnt, Dir) — Dir is IfcVector(Orientation, Magnitude); P(t) = Pnt + t·|Dir|·dir
    const pnt = resolveCoords(entityIndex, parseRef(bParts[0]));
    const vec = entityIndex.byExpressId(parseRef(bParts[1]));
    if (!pnt || !vec || vec.type !== 'IFCVECTOR') return null;
    const vParts = splitParams(vec.params);
    const orient = resolveCoords(entityIndex, parseRef(vParts[0]));
    const mag = parseFloatScalar(vParts[1]);
    if (!orient || !Number.isFinite(mag)) return null;
    const at = (trim) => {
      const pt = trim.pointId ? resolveCoords(entityIndex, trim.pointId) : null;
      if (pt && (preferCartesian || trim.param === null)) return [pt[0], pt[1]];
      if (trim.param === null) return null;
      return [pnt[0] + trim.param * mag * orient[0], pnt[1] + trim.param * mag * orient[1]];
    };
    const a = at(trim1), b = at(trim2);
    if (!a || !b) return null;
    return sense ? [a, b] : [b, a];
  }

  if (basis.type !== 'IFCCIRCLE' && basis.type !== 'IFCELLIPSE') return null;
  // IFCCIRCLE(Position, Radius) / IFCELLIPSE(Position, SemiAxis1, SemiAxis2)
  const ra = parseFloatScalar(bParts[1]);
  const rb = basis.type === 'IFCELLIPSE' ? parseFloatScalar(bParts[2]) : ra;
  if (!ra || !rb) return null;
  const frame = placement2DFrame(entityIndex, bParts[0]);
  const angleScale = planeAngleScale(entityIndex);
  const angleOf = (trim) => {
    const pt = trim.pointId ? resolveCoords(entityIndex, trim.pointId) : null;
    if (pt && (preferCartesian || trim.param === null)) {
      // Back into the conic's local frame, then parametric angle.
      const dx = pt[0] - frame.loc[0], dy = pt[1] - frame.loc[1];
      const lx = frame.dir[0] * dx + frame.dir[1] * dy;
      const ly = -frame.dir[1] * dx + frame.dir[0] * dy;
      return Math.atan2(ly / rb, lx / ra);
    }
    return trim.param === null ? null : trim.param * angleScale;
  };
  const t1 = angleOf(trim1), t2 = angleOf(trim2);
  if (t1 === null || t2 === null) return null;
  // Walk the basis curve in its own (counter-clockwise) direction from start
  // to end, then flip the point order when SenseAgreement is .F.
  const start = sense ? t1 : t2;
  const end = sense ? t2 : t1;
  let sweep = end - start;
  while (sweep <= 1e-9) sweep += Math.PI * 2;
  while (sweep > Math.PI * 2 + 1e-9) sweep -= Math.PI * 2;
  const n = Math.max(8, Math.ceil((sweep / (Math.PI * 2)) * CIRCLE_SEGMENTS));
  const local = [];
  for (let i = 0; i <= n; i++) {
    const a = start + (sweep * i) / n;
    local.push([Math.cos(a) * ra, Math.sin(a) * rb]);
  }
  const out = apply2DProfilePosition(entityIndex, bParts[0], local);
  return sense ? out : out.reverse();
}

/** Append `pts` to `out`, skipping a point that duplicates the last emitted one. */
function appendCurvePoints(out, pts, eps) {
  for (const p of pts) {
    const last = out[out.length - 1];
    if (last && Math.abs(last[0] - p[0]) < eps && Math.abs(last[1] - p[1]) < eps) continue;
    out.push([p[0], p[1]]);
  }
}

/**
 * Resolve a 2D curve (IfcPolyline / IfcIndexedPolyCurve / IfcTrimmedCurve /
 * IfcCompositeCurve) to [[x,y],...].
 */
function resolveCurvePoints2D(entityIndex, curveId, depth = 0) {
  if (!curveId || depth > 8) return null;
  const c = entityIndex.byExpressId(curveId);
  if (!c) return null;
  const parts = splitParams(c.params);

  if (c.type === 'IFCTRIMMEDCURVE') return resolveTrimmedCurve2D(entityIndex, parts);

  if (c.type === 'IFCCOMPOSITECURVE') {
    // (Segments, SelfIntersect); segment = IfcCompositeCurveSegment(Transition, SameSense, ParentCurve)
    const out = [];
    for (const segRef of parseRefList(parts[0])) {
      const seg = entityIndex.byExpressId(segRef);
      if (!seg || !seg.type.endsWith('COMPOSITECURVESEGMENT')) return null;
      const segParts = splitParams(seg.params);
      const pts = resolveCurvePoints2D(entityIndex, parseRef(segParts[2]), depth + 1);
      if (!pts || pts.length < 2) return null;
      if ((segParts[1] || '').trim() === '.F.') pts.reverse();
      appendCurvePoints(out, pts, 1e-6);
    }
    if (out.length >= 2) {
      const f = out[0], l = out[out.length - 1];
      if (Math.abs(f[0] - l[0]) < 1e-6 && Math.abs(f[1] - l[1]) < 1e-6) out.pop();
    }
    return out;
  }

  if (c.type === 'IFCPOLYLINE') {
    const ptRefs = parseRefList(parts[0]);
    const out = [];
    for (const r of ptRefs) {
      const p = entityIndex.byExpressId(r);
      if (!p) continue;
      const coords = p.params.replace(/^\(+|\)+$/g, '').split(',').map(s => parseFloat(s.trim()));
      if (coords.length >= 2) out.push([coords[0], coords[1]]);
    }
    // Drop duplicated closing point if present
    if (out.length >= 2) {
      const first = out[0], last = out[out.length - 1];
      if (Math.abs(first[0] - last[0]) < 1e-9 && Math.abs(first[1] - last[1]) < 1e-9) out.pop();
    }
    return out;
  }

  if (c.type === 'IFCINDEXEDPOLYCURVE') {
    // (Points, Segments, SelfIntersect)
    const pointsRef = parseRef(parts[0]);
    if (!pointsRef) return null;
    const ptList = entityIndex.byExpressId(pointsRef);
    if (!ptList || ptList.type !== 'IFCCARTESIANPOINTLIST2D') return null;
    const all = parsePointList(splitParams(ptList.params)[0]);

    // Segments optional: if missing, use points in order
    const segRaw = parts[1];
    if (!segRaw || segRaw === '$' || segRaw === '*') {
      const out = all.map(p => [p[0], p[1]]);
      if (out.length >= 2) {
        const f = out[0], l = out[out.length - 1];
        if (Math.abs(f[0] - l[0]) < 1e-9 && Math.abs(f[1] - l[1]) < 1e-9) out.pop();
      }
      return out;
    }

    // Walk typed segments: IfcLineIndex (straight chain) + IfcArcIndex
    // (3-point arc, tessellated).
    const segs = parseSegmentList(segRaw);
    const out = [];
    let lastEmittedIdx = null;
    for (const seg of segs) {
      const indices = seg.indices.filter(i => i >= 1 && i <= all.length);
      if (indices.length === 0) continue;
      if (seg.type === 'arc' && indices.length === 3) {
        const p1 = all[indices[0] - 1];
        const p2 = all[indices[1] - 1];
        const p3 = all[indices[2] - 1];
        const arcPts = tessellateArc2D([p1[0], p1[1]], [p2[0], p2[1]], [p3[0], p3[1]]);
        if (indices[0] === lastEmittedIdx) arcPts.shift();
        out.push(...arcPts, [p3[0], p3[1]]);
        lastEmittedIdx = indices[2];
      } else {
        // Line segment: each point in turn, skipping duplicates of last emitted
        for (const idx of indices) {
          if (idx === lastEmittedIdx) continue;
          out.push([all[idx - 1][0], all[idx - 1][1]]);
          lastEmittedIdx = idx;
        }
      }
    }
    if (out.length >= 2) {
      const f = out[0], l = out[out.length - 1];
      if (Math.abs(f[0] - l[0]) < 1e-9 && Math.abs(f[1] - l[1]) < 1e-9) out.pop();
    }
    return out;
  }

  return null;
}

// -------------------- IfcExtrudedAreaSolid --------------------

/** Reverses the winding of a non-indexed geometry (after a mirroring transform). */
function flipTriangles(geom) {
  const p = geom.attributes.position.array;
  for (let i = 0; i + 8 < p.length; i += 9) {
    for (let k = 0; k < 3; k++) {
      [p[i + 3 + k], p[i + 6 + k]] = [p[i + 6 + k], p[i + 3 + k]];
    }
  }
}

/** Resolved profile area → THREE.Shape with holes. */
function profileShape({ outer, holes }) {
  const trace = (path, points) => {
    path.moveTo(points[0][0], points[0][1]);
    for (let i = 1; i < points.length; i++) path.lineTo(points[i][0], points[i][1]);
    path.closePath();
    return path;
  };
  const shape = trace(new THREE.Shape(), outer);
  for (const hole of holes) {
    if (hole.length >= 3) shape.holes.push(trace(new THREE.Path(), hole));
  }
  return shape;
}

/**
 * IFC: IFCEXTRUDEDAREASOLID(SweptArea, Position, ExtrudedDirection, Depth)
 *   SweptArea → IfcProfileDef subtype (rectangle, circle, I-shape, arbitrary, ...)
 *   Position → IfcAxis2Placement3D (extrusion local frame)
 *   ExtrudedDirection → IfcDirection (extrusion vector in profile's local frame)
 *   Depth → real (extrusion length along ExtrudedDirection)
 *
 * Most common solid representation across Revit / Tekla / Civil 3D.
 */
export function extrudedAreaSolidToGeometry(entityIndex, expressId) {
  const entity = entityIndex.byExpressId(expressId);
  if (!entity || entity.type !== 'IFCEXTRUDEDAREASOLID') return null;
  const parts = splitParams(entity.params);
  const profileId = parseRef(parts[0]);
  const positionId = parseRef(parts[1]);
  const dirId = parseRef(parts[2]);
  const depth = parseFloatScalar(parts[3]);
  if (!profileId || !depth) return null;

  const profile = resolveProfilePoints(entityIndex, profileId);
  if (!profile || profile.outer.length < 3) return null;

  const shapes = [profile, ...(profile.more || [])].map(profileShape);

  const dir = dirId ? resolveCoords(entityIndex, dirId) : [0, 0, 1];
  const dirVec = new THREE.Vector3(dir[0] || 0, dir[1] || 0, dir[2] || 0);
  if (dirVec.lengthSq() < 1e-12) dirVec.set(0, 0, 1);
  else dirVec.normalize();

  let geom;
  try {
    geom = new THREE.ExtrudeGeometry(shapes, { depth, bevelEnabled: false, curveSegments: 12, steps: 1 });
  } catch (e) {
    // Some profiles (self-intersecting curves, degenerate shapes) make
    // ExtrudeGeometry throw inside earcut. Skip rather than crash the load.
    return null;
  }

  // ExtrudeGeometry extrudes along +Z. The outline stays where it is and only
  // slides along ExtrudedDirection, so this is a shear, never a rotation
  // (which would mirror outlines extruded towards -Z).
  if (dirVec.z < 1 - 1e-12) {
    if (Math.abs(dirVec.z) < 1e-6) return null;
    geom.applyMatrix4(new THREE.Matrix4().set(1, 0, dirVec.x, 0, 0, 1, dirVec.y, 0, 0, 0, dirVec.z, 0, 0, 0, 0, 1));
    if (dirVec.z < 0) flipTriangles(geom);
  }

  // Apply IfcAxis2Placement3D for the solid (Position attribute). Keep any
  // large georeferenced translation out of the Float32 buffer (see
  // applyPlacementKeepingOrigin) so the profile is not quantized into facets.
  if (positionId) {
    const m = placement3DToMatrix(entityIndex, positionId);
    applyPlacementKeepingOrigin(geom, m);
  }

  mergeVerticesInPlace(geom, 1e-4);
  computeCreasedVertexNormals(geom);
  geom.computeBoundingBox();
  return geom;
}

/**
 * Revolve a 2D profile around an axis to produce a solid of revolution.
 *
 * IfcRevolvedAreaSolid attributes:
 *   SweptArea — profile (we reuse resolveProfilePoints)
 *   Position — IfcAxis2Placement3D (local frame)
 *   Axis — IfcAxis1Placement (revolution axis in local frame)
 *   Angle — IfcPlaneAngleMeasure in radians (full revolution = 2π)
 *
 * Implementation note: THREE.LatheGeometry revolves a 2D contour around the Y
 * axis. We rotate the profile so the local revolution axis becomes +Y, lathe
 * it, then rotate back and apply Position.
 */
export function revolvedAreaSolidToGeometry(entityIndex, expressId) {
  const entity = entityIndex.byExpressId(expressId);
  if (!entity || entity.type !== 'IFCREVOLVEDAREASOLID') return null;
  const parts = splitParams(entity.params);
  const profileId = parseRef(parts[0]);
  const positionId = parseRef(parts[1]);
  const axisId = parseRef(parts[2]);
  let angle = parseFloatScalar(parts[3]);
  if (!Number.isFinite(angle) || angle === 0) angle = Math.PI * 2;
  if (!profileId) return null;
  const profile = resolveProfilePoints(entityIndex, profileId);
  if (!profile || profile.more || profile.outer.length < 3) return null;

  // Resolve revolution axis: IfcAxis1Placement(Location, Axis). Both live in
  // the solid's Position frame; per spec the axis lies in the profile plane
  // z=0. The LOCATION matters — Tekla revolves curved roof members about an
  // axis 100+ m away from the profile (huge radius, small angle), so any
  // shortcut that drops the axis position displaces the member by that much.
  let axisOrigin = [0, 0, 0];
  let axisDir = [0, 0, 1];
  if (axisId) {
    const ax = entityIndex.byExpressId(axisId);
    if (ax && ax.type === 'IFCAXIS1PLACEMENT') {
      const axParts = splitParams(ax.params);
      const locId = parseRef(axParts[0]);
      const dirId = parseRef(axParts[1]);
      if (locId) axisOrigin = resolveCoords(entityIndex, locId) || axisOrigin;
      if (dirId) axisDir = resolveCoords(entityIndex, dirId) || axisDir;
    }
  }

  // Negative sweep = positive sweep about the flipped axis.
  if (angle < 0) {
    angle = -angle;
    axisDir = [-(axisDir[0] || 0), -(axisDir[1] || 0), -(axisDir[2] || 0)];
  }
  if (angle > Math.PI * 2) angle = Math.PI * 2;
  const fullTurn = Math.abs(angle - Math.PI * 2) < 1e-6;

  const dir = new THREE.Vector3(axisDir[0] || 0, axisDir[1] || 0, axisDir[2] || 0);
  if (dir.lengthSq() < 1e-12) dir.set(0, 0, 1);
  dir.normalize();
  const origin = new THREE.Vector3(axisOrigin[0] || 0, axisOrigin[1] || 0, axisOrigin[2] || 0);

  // Orient loops so the shared wall-quad code emits consistent winding:
  // outer CCW, holes CW. Also drop a duplicated closing point if present.
  const dedupe = (pts) => {
    if (pts.length > 1) {
      const [fx, fy] = pts[0];
      const [lx, ly] = pts[pts.length - 1];
      if (Math.abs(fx - lx) < 1e-9 && Math.abs(fy - ly) < 1e-9) return pts.slice(0, -1);
    }
    return pts;
  };
  const signedArea = (pts) => {
    let a = 0;
    for (let i = 0; i < pts.length; i++) {
      const [x1, y1] = pts[i];
      const [x2, y2] = pts[(i + 1) % pts.length];
      a += x1 * y2 - x2 * y1;
    }
    return a / 2;
  };
  const orient = (pts, ccw) => {
    const p = dedupe(pts);
    return (signedArea(p) > 0) === ccw ? p : [...p].reverse();
  };
  const outerLoop = orient(profile.outer, true);
  if (outerLoop.length < 3) return null;
  const holeLoops = (profile.holes || []).filter(h => h && h.length >= 3).map(h => orient(h, false));

  // Ring transforms: rotate about the axis line by θ_i, then move to Position.
  // Applied in doubles here; geometryFromPositionsIndices extracts the local
  // origin before the Float32 conversion, which keeps precision even with the
  // 100 m axis offsets.
  const steps = Math.max(2, Math.min(96, Math.ceil((angle / (Math.PI * 2)) * 48)));
  const posM = positionId ? placement3DToMatrix(entityIndex, positionId) : null;
  const ringMats = [];
  for (let i = 0; i <= steps; i++) {
    const m = new THREE.Matrix4().makeTranslation(origin.x, origin.y, origin.z)
      .multiply(new THREE.Matrix4().makeRotationAxis(dir, (angle * i) / steps))
      .multiply(new THREE.Matrix4().makeTranslation(-origin.x, -origin.y, -origin.z));
    if (posM) m.premultiply(posM);
    ringMats.push(m);
  }
  const v = new THREE.Vector3();
  const ringOf = (loop, m) => loop.map(([x, y]) => {
    v.set(x, y, 0).applyMatrix4(m);
    return [v.x, v.y, v.z];
  });

  const positions = [];
  const indices = [];
  for (const loop of [outerLoop, ...holeLoops]) {
    const K = loop.length;
    let prev = ringOf(loop, ringMats[0]);
    for (let i = 1; i <= steps; i++) {
      const cur = ringOf(loop, ringMats[i]);
      const base = positions.length / 3;
      for (const p of prev) positions.push(p[0], p[1], p[2]);
      for (const p of cur) positions.push(p[0], p[1], p[2]);
      for (let j = 0; j < K; j++) {
        const j1 = (j + 1) % K;
        const a0 = base + j, a1 = base + j1;
        const b0 = base + K + j, b1 = base + K + j1;
        indices.push(a0, b0, b1, a0, b1, a1);
      }
      prev = cur;
    }
  }
  // End caps close the sweep for partial revolutions (material is DoubleSide,
  // so cap orientation is forgiving).
  if (!fullTurn) {
    pushTriangulatedPolygonWithHoles(
      ringOf(outerLoop, ringMats[0]), holeLoops.map(h => ringOf(h, ringMats[0])), positions, indices);
    pushTriangulatedPolygonWithHoles(
      ringOf(outerLoop, ringMats[steps]), holeLoops.map(h => ringOf(h, ringMats[steps])), positions, indices);
  }

  const geom = geometryFromPositionsIndices(positions, indices);
  if (!geom) return null;
  geom.computeBoundingBox();
  return geom;
}

/**
 * Sweep a circular cross-section along a 3D directrix curve.
 *
 * IfcSweptDiskSolid(Directrix, Radius, InnerRadius, StartParam, EndParam)
 *   Directrix — IfcCurve subtype, here we support IfcPolyline (3D points)
 *   Radius — outer disk radius
 *   InnerRadius — optional (hollow tube)
 *
 * Used by Tekla / Revit for cables, conduits, handrails, pipework. We build a
 * THREE.TubeGeometry over the directrix points.
 */
export function sweptDiskSolidToGeometry(entityIndex, expressId) {
  const entity = entityIndex.byExpressId(expressId);
  if (!entity || entity.type !== 'IFCSWEPTDISKSOLID') return null;
  const parts = splitParams(entity.params);
  const directrixId = parseRef(parts[0]);
  const radius = parseFloatScalar(parts[1]);
  if (!directrixId || !radius || radius <= 0) return null;

  const directrix = entityIndex.byExpressId(directrixId);
  if (!directrix) return null;
  // Only IfcPolyline supported for now (most common in Tekla cable trays).
  // IfcCompositeCurve / IfcTrimmedCurve fall through and return null.
  const points3D = [];
  if (directrix.type === 'IFCPOLYLINE') {
    const pParts = splitParams(directrix.params);
    const ptRefs = parseRefList(pParts[0]);
    for (const r of ptRefs) {
      const c = resolveCoords(entityIndex, r);
      if (c && c.length >= 3) points3D.push(new THREE.Vector3(c[0], c[1], c[2]));
      else if (c && c.length === 2) points3D.push(new THREE.Vector3(c[0], c[1], 0));
    }
  } else if (directrix.type === 'IFCINDEXEDPOLYCURVE') {
    // 3D variant: IfcCartesianPointList3D referenced from IfcIndexedPolyCurve
    const dParts = splitParams(directrix.params);
    const ptListRef = parseRef(dParts[0]);
    if (ptListRef) {
      const ptList = entityIndex.byExpressId(ptListRef);
      if (ptList && (ptList.type === 'IFCCARTESIANPOINTLIST3D' || ptList.type === 'IFCCARTESIANPOINTLIST2D')) {
        const all = parsePointList(splitParams(ptList.params)[0]);
        for (const p of all) {
          points3D.push(new THREE.Vector3(p[0] || 0, p[1] || 0, p[2] || 0));
        }
      }
    }
  } else {
    return null;
  }
  if (points3D.length < 2) return null;

  // Subtract directrix centroid in double precision before TubeGeometry
  // converts to Float32 internally. Civil 3D alignments / Tekla long cable
  // trays often have IfcPolyline points at absolute world coords; without
  // this step TubeGeometry would snap each tube cross-section onto a coarse
  // Float32 grid and the pipe surface would look faceted / jagged.
  let cx = 0, cy = 0, cz = 0;
  for (const p of points3D) { cx += p.x; cy += p.y; cz += p.z; }
  cx /= points3D.length; cy /= points3D.length; cz /= points3D.length;
  for (const p of points3D) { p.x -= cx; p.y -= cy; p.z -= cz; }

  let geom;
  try {
    const curve = new THREE.CatmullRomCurve3(points3D, false, 'catmullrom', 0.0);
    const tubularSegments = Math.max(points3D.length * 4, 16);
    geom = new THREE.TubeGeometry(curve, tubularSegments, radius, 16, false);
  } catch (e) {
    return null;
  }
  mergeVerticesInPlace(geom, 1e-4);
  computeCreasedVertexNormals(geom);
  geom.computeBoundingBox();
  geom.userData = geom.userData || {};
  geom.userData.localOrigin = [cx, cy, cz];
  return geom;
}

/**
 * 2D-pattern CSG for IfcBooleanResult(.DIFFERENCE., Extruded, Extruded).
 *
 * Covers the dominant Tekla pattern: a plate (rectangle extrusion) minus a
 * bolt-hole (circle extrusion) along the same axis. When both operands extrude
 * along their local Z and second's local Z maps to first's local Z in world
 * space, we can transform second's profile into first's profile coordinate
 * frame, add it as a hole, and re-extrude. The result is a single ExtrudeGeometry
 * with a real opening — no shader-level discard, no external CSG library.
 *
 * Returns BufferGeometry (in the parent product's local frame, like
 * extrudedAreaSolidToGeometry) or null when the pattern doesn't fit.
 */
export function tryExtrudedDifference2D(entityIndex, firstId, secondId) {
  const e1 = entityIndex.byExpressId(firstId);
  const e2 = entityIndex.byExpressId(secondId);
  if (!e1 || !e2) return null;
  if (e1.type !== 'IFCEXTRUDEDAREASOLID' || e2.type !== 'IFCEXTRUDEDAREASOLID') return null;

  const p1 = splitParams(e1.params);
  const p2 = splitParams(e2.params);
  const profile1Id = parseRef(p1[0]);
  const profile2Id = parseRef(p2[0]);
  const pos1Id = parseRef(p1[1]);
  const pos2Id = parseRef(p2[1]);
  const dir1Id = parseRef(p1[2]);
  const dir2Id = parseRef(p2[2]);
  const depth1 = parseFloatScalar(p1[3]);
  const depth2 = parseFloatScalar(p2[3]);
  if (!profile1Id || !profile2Id || !depth1 || !depth2) return null;

  const profile1 = resolveProfilePoints(entityIndex, profile1Id);
  const profile2 = resolveProfilePoints(entityIndex, profile2Id);
  if (!profile1 || !profile2 || profile1.outer.length < 3 || profile2.outer.length < 3) return null;
  if (profile1.more || profile2.more || profile2.holes.length > 0) return null;

  // Direction vectors are in each solid's LOCAL frame; default = +Z.
  const dir1 = dir1Id ? resolveCoords(entityIndex, dir1Id) : [0, 0, 1];
  const dir2 = dir2Id ? resolveCoords(entityIndex, dir2Id) : [0, 0, 1];
  const d1 = new THREE.Vector3(dir1[0] || 0, dir1[1] || 0, dir1[2] || 0);
  const d2 = new THREE.Vector3(dir2[0] || 0, dir2[1] || 0, dir2[2] || 0);
  if (d1.lengthSq() < 1e-12) d1.set(0, 0, 1); else d1.normalize();
  if (d2.lengthSq() < 1e-12) d2.set(0, 0, 1); else d2.normalize();

  // Compute relative matrix: takes points from second's local frame into first's local frame.
  // Identity if either has no position attribute.
  const m1 = pos1Id ? placement3DToMatrix(entityIndex, pos1Id) : new THREE.Matrix4();
  const m2 = pos2Id ? placement3DToMatrix(entityIndex, pos2Id) : new THREE.Matrix4();
  const m1inv = new THREE.Matrix4().copy(m1).invert();
  const rel = new THREE.Matrix4().multiplyMatrices(m1inv, m2);

  // The 2D-Boolean shortcut only works if second's extrusion axis (in first's
  // local frame, after applying `rel`) is the same as first's extrusion axis.
  const d2InFirstFrame = d2.clone().transformDirection(rel);
  if (d2InFirstFrame.dot(d1) < 1 - 1e-9) return null;

  // Translation + rotation in the plane perpendicular to d1. For d1 = +Z this
  // reduces to (tx, ty) translation and a rotation by (cosA, sinA) around Z.
  // We only support that common case; non-Z extrusion axes fall back.
  if (d1.z < 1 - 1e-9 || d2.z < 1 - 1e-9) return null;
  // Only a cutter that goes all the way through is a hole in the outline.
  const bottom = rel.elements[14];
  if (bottom > depth1 * 1e-6 || bottom + depth2 < depth1 * (1 - 1e-6)) return null;

  const tx = rel.elements[12];
  const ty = rel.elements[13];
  const cosA = rel.elements[0];
  const sinA = rel.elements[1];

  // Transform second.outer into first's profile frame, then REVERSE the
  // winding so it acts as a hole inside the THREE.Shape.
  const holePoints = profile2.outer.map(([x, y]) => [
    cosA * x - sinA * y + tx,
    sinA * x + cosA * y + ty
  ]).reverse();

  if (!polygonInside(holePoints, profile1.outer) || !profile1.holes.every(hole => polygonsApart(hole, holePoints))) return null;
  const shape = profileShape({ outer: profile1.outer, holes: [...profile1.holes, holePoints] });

  let geom;
  try {
    geom = new THREE.ExtrudeGeometry(shape, { depth: depth1, bevelEnabled: false, curveSegments: 12, steps: 1 });
  } catch (e) {
    return null;
  }

  // ExtrudeGeometry extrudes along +Z in shape-local coords; d1 is also +Z so no rotation needed.
  // Keep any large georeferenced translation out of the Float32 buffer (see applyPlacementKeepingOrigin).
  if (pos1Id) {
    applyPlacementKeepingOrigin(geom, m1);
  }
  mergeVerticesInPlace(geom, 1e-4);
  computeCreasedVertexNormals(geom);
  geom.computeBoundingBox();
  return geom;
}

/** Local copy of placement3DToMatrix (avoids cyclical import with placement.js). */
function placement3DToMatrix(entityIndex, placementId) {
  const e = entityIndex.byExpressId(placementId);
  if (!e || e.type !== 'IFCAXIS2PLACEMENT3D') return new THREE.Matrix4();
  const parts = splitParams(e.params);
  const locId = parseRef(parts[0]);
  const axisId = parseRef(parts[1]);
  const refDirId = parseRef(parts[2]);
  const location = locId ? resolveCoords(entityIndex, locId) : [0, 0, 0];
  const axisVec = axisId ? resolveCoords(entityIndex, axisId) : [0, 0, 1];
  const refDirVec = refDirId ? resolveCoords(entityIndex, refDirId) : [1, 0, 0];
  const z = new THREE.Vector3(axisVec[0], axisVec[1], axisVec[2]).normalize();
  const xRef = new THREE.Vector3(refDirVec[0], refDirVec[1], refDirVec[2]);
  const x = xRef.clone().sub(z.clone().multiplyScalar(z.dot(xRef))).normalize();
  const y = new THREE.Vector3().crossVectors(z, x);
  const m = new THREE.Matrix4().makeBasis(x, y, z);
  m.setPosition(location[0] || 0, location[1] || 0, location[2] || 0);
  return m;
}

// -------------------- IfcMappedItem helpers (used by geometry-core dispatcher) --------------------

/**
 * Resolve the combined transform for an IFCMAPPEDITEM:
 *   M = (MappingTarget) × inverse(MappingOrigin)
 * Returns { matrix, innerItemRefs } so the caller can recurse into the mapped
 * representation's items.
 */
export function resolveMappedItem(entityIndex, expressId) {
  const item = entityIndex.byExpressId(expressId);
  if (!item || item.type !== 'IFCMAPPEDITEM') return null;
  const parts = splitParams(item.params);
  const sourceRef = parseRef(parts[0]);
  const targetRef = parseRef(parts[1]);
  if (!sourceRef) return null;
  const source = entityIndex.byExpressId(sourceRef);
  if (!source || source.type !== 'IFCREPRESENTATIONMAP') return null;
  const sParts = splitParams(source.params);
  const originId = parseRef(sParts[0]);
  const repId = parseRef(sParts[1]);
  if (!repId) return null;

  const origin = originId ? placement3DToMatrix(entityIndex, originId) : new THREE.Matrix4();
  const target = targetRef ? resolveCartesianTransform(entityIndex, targetRef) : new THREE.Matrix4();

  // Map matrix: target × inverse(origin)
  const matrix = target.clone().multiply(origin.clone().invert());

  const rep = entityIndex.byExpressId(repId);
  if (!rep || rep.type !== 'IFCSHAPEREPRESENTATION') return null;
  const repParts = splitParams(rep.params);
  const innerItemRefs = parseRefList(repParts[3]);
  return { matrix, innerItemRefs };
}

/** IfcCartesianTransformationOperator3D → THREE.Matrix4. */
function resolveCartesianTransform(entityIndex, expressId) {
  const e = entityIndex.byExpressId(expressId);
  if (!e) return new THREE.Matrix4();
  // 3D and 3DnonUniform share leading params: (Axis1, Axis2, LocalOrigin, Scale, Axis3);
  // 3DnonUniform adds (Scale2, Scale3) — per IFC4 Scl2 = NVL(Scale2, Scl), Scl3 = NVL(Scale3, Scl).
  const parts = splitParams(e.params);
  const xRefId = parseRef(parts[0]);
  const yRefId = parseRef(parts[1]);
  const originId = parseRef(parts[2]);
  const scale = parseFloatScalar(parts[3]);
  const zRefId = parseRef(parts[4]);
  const origin = originId ? resolveCoords(entityIndex, originId) : [0, 0, 0];
  const xRef = xRefId ? resolveCoords(entityIndex, xRefId) : null;
  const yRef = yRefId ? resolveCoords(entityIndex, yRefId) : null;
  const zRef = zRefId ? resolveCoords(entityIndex, zRefId) : null;

  // Explicit axes are taken verbatim (a zero component must stay zero, e.g. Axis1 = (0,1,0));
  // defaults apply only when the attribute is absent.
  const x = xRef ? new THREE.Vector3(xRef[0] || 0, xRef[1] || 0, xRef[2] || 0) : new THREE.Vector3(1, 0, 0);
  const y = yRef ? new THREE.Vector3(yRef[0] || 0, yRef[1] || 0, yRef[2] || 0) : new THREE.Vector3(0, 1, 0);
  if (x.lengthSq() === 0) x.set(1, 0, 0);
  if (y.lengthSq() === 0) y.set(0, 1, 0);
  x.normalize();
  y.normalize();
  let z;
  if (zRef) z = new THREE.Vector3(zRef[0] || 0, zRef[1] || 0, zRef[2] || 0);
  else z = new THREE.Vector3().crossVectors(x, y);
  if (z.lengthSq() === 0) z.set(0, 0, 1);
  z.normalize();

  const s = Number.isFinite(scale) && scale > 0 ? scale : 1;
  let s2 = s, s3 = s;
  if (e.type === 'IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM') {
    const scale2 = parseFloatScalar(parts[5]);
    const scale3 = parseFloatScalar(parts[6]);
    if (Number.isFinite(scale2) && scale2 > 0) s2 = scale2;
    if (Number.isFinite(scale3) && scale3 > 0) s3 = scale3;
  }
  const m = new THREE.Matrix4().makeBasis(
    x.multiplyScalar(s),
    y.multiplyScalar(s2),
    z.multiplyScalar(s3)
  );
  m.setPosition(origin[0] || 0, origin[1] || 0, origin[2] || 0);
  return m;
}

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2025 Michal Marvan
//
// Merged-geometry model builder (mesh-merging plan, etapa 1).
//
// One THREE.Mesh per model instead of one per element: all accepted item
// geometries are baked into a single vertex-colored BufferGeometry, with a
// triangle-range table mapping faceIndex → element. Draw calls per model
// drop from ~2× element count to ~1.
//
// Precision: item geometries keep vertices near their own centroid and the
// huge placement translations (S-JTSK ~10^6 m) live in per-item matrices.
// Baking those matrices directly would overflow f32, so vertices are baked
// into a MODEL-ANCHOR frame: anchor = center of all transformed bboxes,
// computed and applied in f64 (Matrix4 math), leaving small f32 values.
// The anchor translation goes on the merged mesh's matrix (JS-side f64),
// exactly the same story as the legacy per-mesh path — and the viewer-page
// federation bake (shift × matrixWorld) keeps working unchanged.

import * as THREE from 'three';
import { extractFeatureEdges } from '../geometry/mesh-types.js';

const _NO_EDGES = new Float32Array(0);

/**
 * @param {Array<{entity, ifcType, item, result, typeColor}>} accepted —
 *        outlier-filtered items from addModel
 * @param {(item, result) => THREE.Matrix4} computeItemMatrix — the legacy
 *        per-item transform (placement × mappedItem × localOrigin)
 * @param {THREE.Material} material — shared vertex-colored material
 * @returns {{ mesh, table, elementInfo, elementsByType }}
 *   table — rows { expressId, ifcType, triStart, triCount, vertStart, vertCount }
 *           sorted by triStart (binary-searchable by faceIndex)
 *   elementInfo — Map<expressId, { ifcType }>
 *   elementsByType — Map<UPPERCASE_TYPE, number[]>
 */
export async function buildMergedModel(accepted, computeItemMatrix, material, maybeYield = null, skipEdges = false, profile = null) {
  // `profile` (optional, see viewer-core _newGeometryProfile) only accumulates
  // bakeMs / edgesMs / finalizeMs — measurement, never a behaviour change.
  // Pass 1 — sizes + per-item matrices + anchor from transformed bboxes (f64)
  const prepared = [];
  let tSeg = profile ? performance.now() : 0;
  let totalVerts = 0;
  let totalTris = 0;
  const bboxMin = [Infinity, Infinity, Infinity];
  const bboxMax = [-Infinity, -Infinity, -Infinity];
  const corner = new THREE.Vector3();

  for (const cand of accepted) {
    if (maybeYield) {
      if (profile) {
        profile.bakeMs += performance.now() - tSeg;
      }
      await maybeYield();
      if (profile) {
        tSeg = performance.now();
      }
    }
    const geom = cand.item.bufferGeometry;
    const pos = geom.getAttribute('position');
    if (!pos || pos.count === 0) continue;
    const matrix = computeItemMatrix(cand.item, cand.result);
    const triCount = geom.index ? geom.index.count / 3 : pos.count / 3;
    prepared.push({ cand, geom, matrix, vertCount: pos.count, triCount });
    totalVerts += pos.count;
    totalTris += triCount;

    if (!geom.boundingBox) geom.computeBoundingBox();
    const bb = geom.boundingBox;
    for (let c = 0; c < 8; c++) {
      corner.set(
        (c & 1) ? bb.max.x : bb.min.x,
        (c & 2) ? bb.max.y : bb.min.y,
        (c & 4) ? bb.max.z : bb.min.z,
      ).applyMatrix4(matrix);
      for (let a = 0; a < 3; a++) {
        const v = corner.getComponent(a);
        if (v < bboxMin[a]) bboxMin[a] = v;
        if (v > bboxMax[a]) bboxMax[a] = v;
      }
    }
  }
  if (prepared.length === 0) return null;

  const anchor = new THREE.Vector3(
    (bboxMin[0] + bboxMax[0]) / 2,
    (bboxMin[1] + bboxMax[1]) / 2,
    (bboxMin[2] + bboxMax[2]) / 2,
  );
  const toAnchor = new THREE.Matrix4().makeTranslation(-anchor.x, -anchor.y, -anchor.z);

  // Pass 2 — bake into the merged buffers
  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);
  const index = new Uint32Array(totalTris * 3);

  const table = [];
  const elementInfo = new Map();
  const elementsByType = new Map();
  const bakeMatrix = new THREE.Matrix4();
  const normalMatrix = new THREE.Matrix3();
  const v = new THREE.Vector3();
  const color = new THREE.Color();
  let vertOfs = 0;
  let triOfs = 0;

  // Topology feature edges merged alongside (etapa 4) — one LineSegments per
  // model instead of one per element. Chunks collected per item, baked into
  // the same anchor frame, concatenated at the end.
  const edgeChunks = [];
  const edgesTable = [];
  let edgeVertOfs = 0;
  // Instanced leaves (IfcMappedItem clones share userData.leafId) have
  // identical local vertex data — extract feature edges once per leaf.
  const edgeCache = new Map();

  for (const { cand, geom, matrix, vertCount, triCount } of prepared) {
    if (maybeYield) {
      if (profile) {
        profile.bakeMs += performance.now() - tSeg;
      }
      await maybeYield();
      if (profile) {
        tSeg = performance.now();
      }
    }
    bakeMatrix.multiplyMatrices(toAnchor, matrix);
    normalMatrix.getNormalMatrix(bakeMatrix);

    const pos = geom.getAttribute('position');
    for (let i = 0; i < vertCount; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(bakeMatrix);
      positions[(vertOfs + i) * 3] = v.x;
      positions[(vertOfs + i) * 3 + 1] = v.y;
      positions[(vertOfs + i) * 3 + 2] = v.z;
    }

    const nor = geom.getAttribute('normal');
    if (nor) {
      for (let i = 0; i < vertCount; i++) {
        v.fromBufferAttribute(nor, i).applyMatrix3(normalMatrix).normalize();
        normals[(vertOfs + i) * 3] = v.x;
        normals[(vertOfs + i) * 3 + 1] = v.y;
        normals[(vertOfs + i) * 3 + 2] = v.z;
      }
    }

    // Per-vertex colors: copy an existing colour-map attribute through,
    // otherwise fill the element's constant colour (styled → type → default).
    const existing = geom.getAttribute('color');
    if (existing) {
      for (let i = 0; i < vertCount; i++) {
        colors[(vertOfs + i) * 3] = existing.getX(i);
        colors[(vertOfs + i) * 3 + 1] = existing.getY(i);
        colors[(vertOfs + i) * 3 + 2] = existing.getZ(i);
      }
    } else {
      color.setHex(cand.item.color ?? cand.typeColor);
      for (let i = 0; i < vertCount; i++) {
        colors[(vertOfs + i) * 3] = color.r;
        colors[(vertOfs + i) * 3 + 1] = color.g;
        colors[(vertOfs + i) * 3 + 2] = color.b;
      }
    }

    if (geom.index) {
      const src = geom.index;
      for (let i = 0; i < src.count; i++) index[triOfs * 3 + i] = src.getX(i) + vertOfs;
    } else {
      for (let i = 0; i < vertCount; i++) index[triOfs * 3 + i] = vertOfs + i;
    }

    // Feature edges of this element, baked into the anchor frame
    let localEdges;
    const tEdge0 = profile ? performance.now() : 0;
    if (profile) {
      profile.bakeMs += tEdge0 - tSeg;
      tSeg = tEdge0;
    }
    if (skipEdges) {
      localEdges = _NO_EDGES;
    } else {
      const leafId = geom.userData?.leafId;
      if (leafId !== undefined && edgeCache.has(leafId)) {
        localEdges = edgeCache.get(leafId);
      } else {
        localEdges = extractFeatureEdges(geom);
        if (leafId !== undefined) edgeCache.set(leafId, localEdges);
      }
    }
    if (localEdges.length > 0) {
      const baked = new Float32Array(localEdges.length);
      for (let i = 0; i < localEdges.length; i += 3) {
        v.set(localEdges[i], localEdges[i + 1], localEdges[i + 2]).applyMatrix4(bakeMatrix);
        baked[i] = v.x;
        baked[i + 1] = v.y;
        baked[i + 2] = v.z;
      }
      edgeChunks.push(baked);
      edgesTable.push({
        expressId: cand.entity.expressId,
        vertStart: edgeVertOfs,
        vertCount: baked.length / 3,
      });
      edgeVertOfs += baked.length / 3;
    }
    if (profile) {
      tSeg = performance.now();
      profile.edgesMs += tSeg - tEdge0;
    }

    const expressId = cand.entity.expressId;
    table.push({
      expressId,
      ifcType: cand.ifcType,
      triStart: triOfs,
      triCount,
      vertStart: vertOfs,
      vertCount,
    });
    if (!elementInfo.has(expressId)) {
      elementInfo.set(expressId, { ifcType: cand.ifcType });
      let list = elementsByType.get(cand.ifcType);
      if (!list) elementsByType.set(cand.ifcType, (list = []));
      list.push(expressId);
    }

    vertOfs += vertCount;
    triOfs += triCount;
  }
  if (profile) {
    const t = performance.now();
    profile.bakeMs += t - tSeg;
    tSeg = t;
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  // Per-element visibility/fade (etapa 3): 0 = fully visible (the WebGL
  // default for meshes that LACK the attribute — keeps the patched normal
  // override material safe on legacy meshes), 1 = hidden. Fractions fade.
  merged.setAttribute('elemHide', new THREE.BufferAttribute(new Float32Array(totalVerts), 1));
  merged.setIndex(new THREE.BufferAttribute(index, 1));
  merged.computeBoundingBox();
  merged.computeBoundingSphere();

  const mesh = new THREE.Mesh(merged, material);
  mesh.applyMatrix4(new THREE.Matrix4().makeTranslation(anchor.x, anchor.y, anchor.z));

  let edgePositions = null;
  if (edgeVertOfs > 0) {
    edgePositions = new Float32Array(edgeVertOfs * 3);
    let ofs = 0;
    for (const chunk of edgeChunks) {
      edgePositions.set(chunk, ofs);
      ofs += chunk.length;
    }
  }

  if (profile) {
    profile.finalizeMs += performance.now() - tSeg;
  }
  return { mesh, table, elementInfo, elementsByType, edgePositions, edgesTable };
}

const rowIndexes = new WeakMap();

/** Rows of one element in a range table; the table is indexed on the first use. */
export function rowsOfElement(table, expressId) {
  let index = rowIndexes.get(table);
  if (!index) {
    index = new Map();
    for (const row of table) {
      if (!index.has(row.expressId)) index.set(row.expressId, []);
      index.get(row.expressId).push(row);
    }
    rowIndexes.set(table, index);
  }
  return index.get(expressId) || [];
}

/** Binary search the range table by raycast faceIndex. */
export function resolveMergedFace(table, faceIndex) {
  if (!Array.isArray(table) || !Number.isInteger(faceIndex)) return null;
  let lo = 0;
  let hi = table.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const row = table[mid];
    if (faceIndex < row.triStart) hi = mid - 1;
    else if (faceIndex >= row.triStart + row.triCount) lo = mid + 1;
    else return row;
  }
  return null;
}

/**
 * Extract one element's triangles from the merged buffer into a standalone
 * BufferGeometry (positions + normals, no colors) — used for the selection /
 * hover highlight overlay. Reads the CURRENT buffer, so it stays correct
 * after the federation bake rewrites vertices. Geometry is in the merged
 * mesh's local frame — attach the overlay as a child of that mesh.
 */
export function extractElementGeometry(mesh, table, expressId) {
  const pos = mesh.geometry.getAttribute('position');
  const nor = mesh.geometry.getAttribute('normal');
  const idx = mesh.geometry.index;
  if (!pos || !idx) return null;

  const rows = rowsOfElement(table, expressId);
  if (rows.length === 0) return null;

  let vertTotal = 0;
  let triTotal = 0;
  for (const r of rows) { vertTotal += r.vertCount; triTotal += r.triCount; }

  const outPos = new Float32Array(vertTotal * 3);
  const outNor = new Float32Array(vertTotal * 3);
  const outIdx = new Uint32Array(triTotal * 3);
  let vOfs = 0;
  let tOfs = 0;
  for (const r of rows) {
    outPos.set(pos.array.subarray(r.vertStart * 3, (r.vertStart + r.vertCount) * 3), vOfs * 3);
    if (nor) outNor.set(nor.array.subarray(r.vertStart * 3, (r.vertStart + r.vertCount) * 3), vOfs * 3);
    for (let i = 0; i < r.triCount * 3; i++) {
      outIdx[tOfs * 3 + i] = idx.getX(r.triStart * 3 + i) - r.vertStart + vOfs;
    }
    vOfs += r.vertCount;
    tOfs += r.triCount;
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  if (nor) geom.setAttribute('normal', new THREE.BufferAttribute(outNor, 3));
  geom.setIndex(new THREE.BufferAttribute(outIdx, 1));
  geom.computeBoundingSphere();
  return geom;
}

/**
 * Element bbox computed from the CURRENT merged buffer (valid even after the
 * federation bake rewrites vertices), in world space.
 */
export function mergedElementBox(mesh, rows) {
  const pos = mesh.geometry.getAttribute('position');
  if (!pos) return null;
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  let found = false;
  mesh.updateMatrixWorld();
  for (const row of rows) {
    for (let i = row.vertStart; i < row.vertStart + row.vertCount; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      box.expandByPoint(v);
    }
    found = true;
  }
  return found ? box : null;
}

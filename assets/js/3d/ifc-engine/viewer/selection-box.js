// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
import * as THREE from 'three';
import { mergedElementBox } from './merged-model.js';

/**
 * World box around the given elements, null when none of them is drawn.
 *
 * @param {Map<string, {meshes: THREE.Mesh[], merged?: boolean, mergedTable?: object[]}>} models
 * @param {Array<{modelId: string, expressId: number}>} items
 */
export function selectionBox(models, items) {
  const box = new THREE.Box3();
  const wanted = new Map();
  for (const { modelId, expressId } of items) {
    if (!wanted.has(modelId)) {
      wanted.set(modelId, new Set());
    }
    wanted.get(modelId).add(Number(expressId));
  }
  for (const [modelId, ids] of wanted) {
    const model = models.get(modelId);
    if (!model) {
      continue;
    }
    if (model.merged && model.meshes[0]) {
      const rows = model.mergedTable.filter(row => ids.has(row.expressId));
      const merged = mergedElementBox(model.meshes[0], rows);
      if (merged) {
        box.union(merged);
      }
      continue;
    }
    for (const mesh of model.meshes) {
      if (ids.has(mesh.userData.expressId)) {
        box.union(new THREE.Box3().setFromObject(mesh));
      }
    }
  }
  return box.isEmpty() ? null : box;
}

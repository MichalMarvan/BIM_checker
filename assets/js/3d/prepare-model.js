/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
// Builds the 3D model of an IFC without showing it, so the 3D viewer finds it ready.
import { cacheHead, cachePut, cacheStats } from './ifc-engine/cache/cache-store.js';
import { isCurrentCache } from './ifc-engine/cache/model-cache.js';

// Short enough for the page to stay smooth while a model is being built.
const SLICE_MS = 12;
// Largest prepared model compared to its IFC seen in practice, with a reserve.
const SIZE_RATIO = 1;

export async function contentHash(bytes) {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export const isModelReady = async hash => Boolean(hash) && isCurrentCache(await cacheHead(hash));

/** True when a model fits into the cache without pushing out others. */
export async function hasRoomFor(fileBytes) {
    const { count, bytes, maxBytes, maxEntries } = await cacheStats();
    return maxBytes !== undefined && count < maxEntries && bytes + fileBytes * SIZE_RATIO <= maxBytes;
}

/**
 * @param {ArrayBuffer} bytes - taken over by the parser, unusable afterwards
 * @returns {Promise<boolean>} false when the file has nothing to draw or the model was not stored
 */
export async function buildModel(bytes, name, hash) {
    const { IfcEngine } = await import('./ifc-engine/index.js');
    const engine = new IfcEngine({ withoutScreen: true, mergedGeometry: true });
    const model = await engine.exportModelCache(await engine.loadIfc(bytes, { name, sliceMs: SLICE_MS }));
    return Boolean(model) && await cachePut(hash, model, { name });
}

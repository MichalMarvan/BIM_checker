// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
// Index for search by meaning: a vector for every different description of an element.
// It is kept in IndexedDB by the content of the file, so it is computed once.

const DB_NAME = 'bim_ai_viewer_rag';
const DB_VERSION = 2;
const STORE = 'indexes';
const KEPT_INDEXES = 20;
const BATCH = 8;
const COMMON = 0.3;
const MAX_PROPERTIES = 5;

function openDb() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => {
            const db = request.result;
            [...db.objectStoreNames].forEach(name => db.deleteObjectStore(name));
            db.createObjectStore(STORE, { keyPath: 'key' });
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

async function inStore(mode, work) {
    const db = await openDb();
    try {
        return await new Promise((resolve, reject) => {
            const transaction = db.transaction(STORE, mode);
            const request = work(transaction.objectStore(STORE));
            transaction.oncomplete = () => resolve(request.result);
            transaction.onerror = () => reject(transaction.error);
        });
    } finally {
        db.close();
    }
}

async function store(record) {
    await inStore('readwrite', all => all.put(record));
    const known = await inStore('readonly', all => all.getAll());
    for (const { key } of known.sort((a, b) => b.savedAt - a.savedAt).slice(KEPT_INDEXES)) {
        await inStore('readwrite', all => all.delete(key));
    }
}

/** @returns {string} what the language model reads about an element */
export function describeElement({ ifcType, name, storey, properties }) {
    const type = ifcType.replace(/^IFC/, '').replace(/STANDARDCASE$/, '').toLowerCase();
    return [type, String(name || '').replace(/:\d+$/, ''), storey, ...properties.map(([key, value]) => `${key}: ${value}`)].filter(Boolean).join(', ');
}

/**
 * Descriptions of elements of one model. Properties are kept only when they contain a word and are
 * not the same for a large part of the model.
 * @param {Array<{ ifcType: string, name: string, storey?: string, properties: Array<[string, string]> }>} elements
 * @returns {string[]}
 */
export function describeElements(elements) {
    const id = property => property.join('\n');
    const counts = new Map();
    elements.forEach(({ properties }) => new Set(properties.map(id)).forEach(key => counts.set(key, (counts.get(key) || 0) + 1)));
    const says = property => /\p{L}{4}/u.test(property[1]) && counts.get(id(property)) <= Math.max(1, elements.length * COMMON);
    return elements.map(element => describeElement({ ...element, properties: element.properties.filter(says).slice(0, MAX_PROPERTIES) }));
}

/**
 * @param {{
 *   key: string|null,                                  // identity of the content, null = do not keep the index
 *   items: Array<{ text: string }>,                    // elements with their descriptions
 *   embed: (texts: string[]) => Promise<Float32Array[]>,
 *   onProgress?: (progress: { stage: 'index', done: number, total: number }) => void,
 * }} options
 * @returns {Promise<{ items: object[], vectors: Map<string, Float32Array> }>} vectors by description
 */
export async function indexElements({ key, items, embed, onProgress }) {
    const saved = key ? await inStore('readonly', all => all.get(key)).catch(() => null) : null;
    const vectors = saved?.vectors || new Map();
    const missing = [...new Set(items.map(item => item.text))].filter(text => !vectors.has(text)).sort((a, b) => a.length - b.length);
    for (let i = 0; i < missing.length; i += BATCH) {
        const texts = missing.slice(i, i + BATCH);
        (await embed(texts)).forEach((vector, j) => vectors.set(texts[j], vector));
        onProgress?.({ stage: 'index', done: Math.min(i + BATCH, missing.length), total: missing.length });
        await new Promise(resolve => { setTimeout(resolve, 0); });
    }
    if (key && missing.length) {
        await store({ key, vectors, savedAt: Date.now() }).catch(error => console.warn('[rag] index was not saved:', error));
    }
    return { items, vectors };
}

/**
 * @param {Float32Array} query
 * @param {Array<{ items: object[], vectors: Map<string, Float32Array> }>} indexes
 * @returns {Array<{ item: object, score: number }>} the most similar first
 */
export function closest(query, indexes, count) {
    return indexes.flatMap(({ items, vectors }) => {
        const scores = new Map([...vectors].map(([text, vector]) => [text, vector.reduce((sum, value, i) => sum + value * query[i], 0)]));
        return items.map(item => ({ item, score: scores.get(item.text) }));
    }).sort((a, b) => b.score - a.score).slice(0, count);
}

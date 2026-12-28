/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
/**
 * Prepared files — IFC files already read for the other pages, so they open at once.
 * Everything here can be made again from the IFC; losing it only costs time.
 *
 * One record per file: { stamp, saved, table: Blob, tableVersion, hash, attempts }.
 * The stamp names one unchanging content, so a changed file never finds an old record.
 * Runs in pages and in workers.
 */
(function (global) {
    'use strict';

    // Raise when readIfcTable (viewer-parser.js) returns something else for the same file.
    const TABLE_VERSION = 2;
    const MAX_RECORDS = 200;
    const STORE = 'files';
    // Hidden part of a property set, see valueKind in viewer-parser.js.
    const VALUE_KINDS = Symbol.for('ifcValueKinds');
    const DATABASE = global.BIMDatabaseRegistry?.get('preparedFiles') || { name: 'bim_checker_prepared', version: 1 };

    let _db = null;

    function open() {
        _db ??= new Promise((resolve, reject) => {
            const request = global.indexedDB.open(DATABASE.name, DATABASE.version);
            request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'stamp' }).createIndex('saved', 'saved');
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => {
                _db = null;
                reject(request.error);
            };
        });
        return _db;
    }

    /** Runs `work(store, done)` in one transaction; `done` keeps the value to return. */
    async function run(mode, work, fallback) {
        try {
            const db = await open();
            return await new Promise((resolve, reject) => {
                let value = fallback;
                const transaction = db.transaction(STORE, mode);
                transaction.oncomplete = () => resolve(value);
                transaction.onabort = transaction.onerror = () => reject(transaction.error);
                work(transaction.objectStore(STORE), result => {
                    value = result;
                });
            });
        } catch (error) {
            console.warn('[prepared-files]', error);
            return fallback;
        }
    }

    const get = stamp => (stamp ? run('readonly', (store, done) => {
        store.get(stamp).onsuccess = event => done(event.target.result || null);
    }, null) : Promise.resolve(null));

    function update(stamp, change) {
        if (!stamp) {
            return Promise.resolve(false);
        }
        return run('readwrite', (store, done) => {
            store.get(stamp).onsuccess = event => {
                store.put({ ...event.target.result, ...change, stamp, saved: Date.now() }).onsuccess = () => done(true);
            };
        }, false);
    }

    /** Drops records of browser files that no longer exist, and the oldest ones over the limit. */
    function prune(fileIds) {
        const alive = new Set(fileIds.map(id => `browser:${id}`));
        return run('readwrite', store => {
            store.index('saved').getAllKeys().onsuccess = event => {
                const kept = event.target.result.filter(stamp => {
                    const gone = stamp.startsWith('browser:') && !alive.has(stamp);
                    if (gone) {
                        store.delete(stamp);
                    }
                    return !gone;
                });
                kept.slice(0, Math.max(0, kept.length - MAX_RECORDS)).forEach(stamp => store.delete(stamp));
            };
        });
    }

    /** Stamp of a stored IFC, null when the file is not in a storage. */
    async function stampOf(fileId) {
        const id = String(fileId ?? '');
        if (id.startsWith('file_')) {
            return `browser:${id}`;
        }
        try {
            return await global.BIMStorage?.backend?.getFileStamp?.('ifc', id) || null;
        } catch {
            return null;
        }
    }

    /**
     * Table data as text. Property sets shared by more elements are written once and stay
     * shared after reading: an edit has to show up at all of them, as in the IFC.
     */
    function packTable({ data, spatialTree }) {
        const sets = [], places = new Map();
        const place = set => {
            if (!places.has(set)) {
                places.set(set, sets.push(set) - 1);
            }
            return places.get(set);
        };
        const items = data.map(item => [item.guid, item.ifcId, item.entity, item.name, item.layer,
            Object.entries(item.propertySets).map(([name, set]) => [name, place(set)])]);
        return JSON.stringify({ items, sets, kinds: sets.map(set => set[VALUE_KINDS] ?? 0), spatialTree });
    }

    function unpackTable(text) {
        const { items, sets, kinds, spatialTree } = JSON.parse(text);
        kinds.forEach((value, at) => value && Object.defineProperty(sets[at], VALUE_KINDS, { value }));
        return {
            data: items.map(([guid, ifcId, entity, name, layer, places]) => ({
                guid, ifcId, entity, name, layer,
                propertySets: Object.fromEntries(places.map(([set, at]) => [set, sets[at]]))
            })),
            spatialTree
        };
    }

    const hasTable = record => Boolean(record?.table) && record.tableVersion === TABLE_VERSION;

    async function getTable(stamp) {
        const record = await get(stamp);
        try {
            return hasTable(record) ? unpackTable(await record.table.text()) : null;
        } catch (error) {
            console.warn('[prepared-files] unreadable table:', error);
            return null;
        }
    }

    const putTable = (stamp, packed) => update(stamp, { table: new Blob([packed]), tableVersion: TABLE_VERSION });

    global.BIMPreparedFiles = Object.freeze({ TABLE_VERSION, stampOf, get, update, prune, packTable, unpackTable, hasTable, getTable, putTable });
})(typeof self !== 'undefined' ? self : window);

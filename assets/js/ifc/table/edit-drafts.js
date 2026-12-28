/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
/**
 * Edits of the IFC table that were not saved into an IFC yet, kept in the browser.
 * One record per file: { key, stamp, fileName, saved, edits } — edits as IfcEditStore.ofFile
 * gives them, stamp = the content they belong to (BIMPreparedFiles.stampOf).
 */
window.IfcEditDrafts = (function() {
    'use strict';

    const MAX_RECORDS = 100;
    const STORE = 'drafts';
    const { name, version } = window.BIMDatabaseRegistry.get('tableDrafts');
    let database = null;

    function open() {
        database ??= new Promise((resolve, reject) => {
            const request = indexedDB.open(name, version);
            request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'key' }).createIndex('saved', 'saved');
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => {
                database = null;
                reject(request.error);
            };
        });
        return database;
    }

    async function run(mode, work) {
        const db = await open();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction(STORE, mode);
            const request = work(transaction.objectStore(STORE));
            transaction.oncomplete = () => resolve(request?.result);
            transaction.onabort = transaction.onerror = () => reject(transaction.error);
        });
    }

    const get = async key => await run('readonly', store => store.get(key)) ?? null;
    const remove = key => run('readwrite', store => store.delete(key));

    function put(record) {
        return run('readwrite', store => {
            store.put({ ...record, saved: Date.now() });
            store.index('saved').getAllKeys().onsuccess = event => {
                const keys = event.target.result;
                keys.slice(0, Math.max(0, keys.length - MAX_RECORDS)).forEach(key => store.delete(key));
            };
        });
    }

    return Object.freeze({ get, put, remove });
})();

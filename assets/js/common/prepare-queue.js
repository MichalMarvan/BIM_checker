/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
/**
 * Prepares the IFC files of the home page for the other pages while the user does something
 * else: first the table data of every file, then the 3D models, one file at a time.
 */
(function () {
    'use strict';

    const MB = 1048576;
    const SCRIPT = document.currentScript.src;
    const START_AFTER_MS = 1200;
    const MAX_ATTEMPTS = 3;
    const MAX_TABLE_BYTES = 300 * MB;
    const memory = navigator.deviceMemory || (window.matchMedia('(pointer: coarse)').matches ? 4 : 8);
    const MAX_MODEL_BYTES = (memory < 8 ? 50 : 200) * MB;

    /** Reads the table data of one file in a worker. */
    function readTable(bytes) {
        return new Promise((resolve, reject) => {
            const worker = new Worker(new URL('../workers/ifc-table.worker.js', SCRIPT));
            const finish = (settle, value) => {
                worker.terminate();
                settle(value);
            };
            worker.onmessage = ({ data }) => (data.error ? finish(reject, new Error(data.error)) : finish(resolve, data.packed));
            worker.onerror = event => finish(reject, new Error(event.message || 'worker failed'));
            const own = bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice();
            worker.postMessage({ content: own }, [own.buffer]);
        });
    }

    async function fileBytes(id) {
        const backend = window.BIMStorage.indexedDBBackend;
        await backend.init();
        const bytes = await backend.getFileBytes('ifc', id);
        if (!bytes?.byteLength) {
            throw new Error('empty file');
        }
        return bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes;
    }

    /**
     * Steps in the order they are done for all files. `done` says whether there is nothing to do,
     * `fits` whether the file may be prepared in advance, `work` returns what to remember.
     */
    const STEPS = [{
        name: 'table',
        done: record => window.BIMPreparedFiles.hasTable(record),
        fits: file => file.size <= MAX_TABLE_BYTES,
        async work(file) {
            await window.BIMPreparedFiles.putTable(`browser:${file.id}`, await readTable(await fileBytes(file.id)));
        }
    }, {
        name: 'model',
        async done(record) {
            return Boolean(record?.hash) && (record.noModel || await (await models()).isModelReady(record.hash));
        },
        fits: async file => file.size <= MAX_MODEL_BYTES && await (await models()).hasRoomFor(file.size),
        async work(file) {
            const { contentHash, isModelReady, buildModel } = await models();
            const bytes = await fileBytes(file.id);
            const hash = await contentHash(bytes);
            const ready = await isModelReady(hash) || await buildModel(bytes, file.name, hash);
            await window.BIMPreparedFiles.update(`browser:${file.id}`, { hash, noModel: !ready });
        }
    }];

    const models = () => import(new URL('../3d/prepare-model.js', SCRIPT));

    let files = [];
    let running = false;
    let timer = 0;
    const states = new Map();

    function show(id, state) {
        states.set(id, state);
        paint();
    }

    /** Writes the state next to the files in the list. */
    function paint() {
        for (const row of document.querySelectorAll('#ifcFileTree .tree-file')) {
            const state = states.get(row.dataset.fileId);
            let label = row.querySelector('.file-prepared');
            if (!state) {
                label?.remove();
                continue;
            }
            if (!label) {
                label = document.createElement('span');
                row.querySelector('.file-size').before(label);
            }
            const texts = {
                waiting: i18n.t('prepare.waiting'),
                working: i18n.t('prepare.working'),
                ready: i18n.t('prepare.ready'),
                later: i18n.t('prepare.later')
            };
            label.className = `file-prepared file-prepared--${state}`;
            label.textContent = texts[state];
        }
    }

    /** One step of one file; true when it is ready afterwards. */
    async function prepare(step, file) {
        const stamp = `browser:${file.id}`;
        const record = await window.BIMPreparedFiles.get(stamp);
        if (await step.done(record)) {
            return true;
        }
        // Counted before the work: a file that brings the page down is left out after a few tries.
        const tries = record?.attempts?.[step.name] || 0;
        if (tries >= MAX_ATTEMPTS || !await step.fits(file)) {
            return false;
        }
        show(file.id, 'working');
        const attempts = { ...record?.attempts, [step.name]: tries + 1 };
        await window.BIMPreparedFiles.update(stamp, { attempts });
        try {
            await step.work(file);
            await window.BIMPreparedFiles.update(stamp, { attempts: { ...attempts, [step.name]: 0 } });
            return true;
        } catch (error) {
            console.warn(`[prepare] ${step.name} of ${file.name} failed:`, error);
            return false;
        }
    }

    async function work() {
        const complete = new Map();
        for (const step of STEPS) {
            const isFirst = step === STEPS[0], isLast = step === STEPS[STEPS.length - 1];
            const finished = new Set();
            // Files come and go meanwhile; a file added later goes through all the steps in the next round.
            const next = () => files.find(({ id }) => !finished.has(id) && (isFirst || complete.has(id)));
            for (let file = next(); file; file = next()) {
                finished.add(file.id);
                const ok = await prepare(step, file) && complete.get(file.id) !== false;
                complete.set(file.id, ok);
                show(file.id, !ok ? 'later' : isLast ? 'ready' : 'waiting');
            }
        }
        await window.BIMPreparedFiles.prune(files.map(file => file.id));
        return files.every(file => complete.has(file.id));
    }

    async function start() {
        if (running) {
            return;
        }
        running = true;
        try {
            await window.BIMStorageBackendRestore?.ready;
            if (window.BIMStorage.backend?.kind === 'localFolder') {
                return;
            }
            // More open tabs take turns; the second one then finds everything done.
            const locked = navigator.locks ? task => navigator.locks.request('bim-prepare-files', task) : task => task();
            while (!await locked(work));
        } catch (error) {
            console.warn('[prepare] stopped:', error);
        } finally {
            running = false;
        }
    }

    /** Called with the stored IFC files whenever their list is drawn. */
    function sync(list) {
        const known = new Set(files.map(file => file.id));
        files = list.map(({ id, name, size }) => ({ id, name, size }));
        const changed = files.length !== known.size || files.some(file => !known.has(file.id));
        paint();
        if (changed) {
            clearTimeout(timer);
            timer = setTimeout(start, START_AFTER_MS);
        }
    }

    window.BIMPrepareQueue = { sync };
})();

/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2025 Michal Marvan */

/**
 * 3D Viewer page bootstrap.
 * Wires the BIM_checker UI shell (storage picker, navbar) to the IFC engine.
 *
 * Engine is loaded LAZILY on first IFC load so a top-level import failure
 * (CDN, missing module, etc.) doesn't break the UI / picker. The user gets
 * a clear status error instead of a silently dead button.
 */

console.log('[3d-viewer] module loaded — v58+ (lazy engine init)');

import { tr as t } from './i18n.js';
import { initToolMenu } from './ui/tool-menu.js';
import { initLeftRail, openRailPanel, refreshRailPanel } from './ui/left-rail.js';
import { initStatePersistence, restoreModelState } from './viewer-state-persistence.js';
import { showIssuePins } from './issues.js';
import { initViewerLink } from './viewer-link-receiver.js';

const state = {
    engine: null,
    enginePromise: null,
    canvas: null,
    loadedModels: new Map(),  // modelId → { name, stats }
    federationAnchor: null    // [x, y, z] world coords of FIRST model's bbox center
    // Subsequent loads shift by the SAME anchor so models
    // keep their real-world relative positions.
};

const IFC_VIEWER_HANDOFF_PREFIX = 'bim-ifc-viewer-handoff';

let _statusHideTimer = null;
function setStatus(msg, kind = 'info') {
    const el = document.getElementById('viewer3dStatus');
    if (!el) {
        return;
    }
    el.textContent = msg;
    el.dataset.kind = kind;
    el.hidden = !msg;
    // Success confirmations are transient — they used to stick around forever
    // (e.g. the green "model loaded" pill). Auto-hide after a moment.
    if (_statusHideTimer) {
        clearTimeout(_statusHideTimer); _statusHideTimer = null;
    }
    if (kind === 'success') {
        _statusHideTimer = setTimeout(() => {
            _statusHideTimer = null;
            if (el.dataset.kind === 'success') {
                el.hidden = true;
            }
        }, 4000);
    }
}

function escapeHtml(s) {
    const d = document.createElement('div');
    d.textContent = String(s ?? '');
    return d.innerHTML;
}

function formatBytes(b) {
    if (!b) {
        return '0 B';
    }
    if (b < 1024) {
        return `${b} B`;
    }
    if (b < 1024 * 1024) {
        return `${(b / 1024).toFixed(1)} KB`;
    }
    return `${(b / (1024 * 1024)).toFixed(1)} MB`;
}

function setupCanvas() {
    const container = document.getElementById('viewerContainer');
    if (!container) {
        throw new Error('viewerContainer not found');
    }
    if (state.canvas) {
        return state.canvas;
    }

    const canvas = document.createElement('canvas');
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', t('viewer3d.canvasLabel'));
    canvas.setAttribute('aria-describedby', 'viewer3dStatus v3dEntityBar');
    canvas.tabIndex = 0;
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    const rect = container.getBoundingClientRect();
    const w = Math.max(1, Math.floor(rect.width));
    const h = Math.max(1, Math.floor(rect.height));
    canvas.width = w;
    canvas.height = h;
    console.log('[3d-viewer] canvas created:', w, '×', h, '(container rect:', rect.width, '×', rect.height, ')');
    container.appendChild(canvas);
    state.canvas = canvas;
    return canvas;
}

/**
 * Lazy-load the IFC engine on first use. Cached promise so subsequent calls
 * reuse the same instance. Any import-time failure (CDN, deep submodule)
 * surfaces here, not at page load, so the UI / picker stays alive.
 */
function getEngine() {
    if (state.enginePromise) {
        return state.enginePromise;
    }
    state.enginePromise = (async () => {
        setStatus(t('viewer3d.initEngine'));
        const mod = await import('./ifc-engine/index.js');
        const canvas = setupCanvas();
        // Merged geometry is the default since etapa 5 (one mesh + one edge
        // set per model). ?merged=0 falls back to the legacy per-element
        // pipeline — kept until color/diff/timeline panels are fully
        // validated against merged mode in the field.
        const mergedGeometry = new URLSearchParams(location.search).get('merged') !== '0';
        console.log(`[3d-viewer] geometry mode: ${mergedGeometry ? 'merged' : 'legacy (per-element)'}`);
        const engine = new mod.IfcEngine({ canvas, mergedGeometry });
        // Switch federation to 'manual' so engine's auto-recompute on every
        // addModel doesn't reset previously-positioned models back to their
        // (huge) S-JTSK world coords. We feed our own offsets via setModelOffset.
        try {
            engine.setFederationMode('manual');
        } catch (e) {
            console.warn('[3d-viewer] setFederationMode failed:', e);
        }

        if (typeof ResizeObserver !== 'undefined') {
            const container = document.getElementById('viewerContainer');
            const ro = new ResizeObserver(() => {
                const r = container.getBoundingClientRect();
                const w = Math.max(1, Math.floor(r.width));
                const h = Math.max(1, Math.floor(r.height));
                if (canvas.width !== w || canvas.height !== h) {
                    canvas.width = w;
                    canvas.height = h;
                    if (typeof engine.resize === 'function') {
                        engine.resize(w, h);
                    }
                }
            });
            ro.observe(container);
        }

        state.engine = engine;
        window.__engine = engine;
        // Auto-persistence měření a řezných rovin per model (obsahový hash).
        // Registruje change-callback s debounce; restore běží po každém loadu.
        try {
            initStatePersistence(engine);
        } catch (e) {
            console.warn('[3d-viewer] initStatePersistence failed:', e);
        }
        wireSelectionInteractions(engine, canvas);
        engine.on?.('selectionChanged', renderEntityBar);
        return engine;
    })().catch(err => {
        state.enginePromise = null;
        console.error('[3D viewer] engine init failed:', err);
        setStatus(`✗ Engine init: ${err.message || err}`, 'error');
        throw err;
    });
    return state.enginePromise;
}

function renderLoadedList() {
    // Loaded models live in the left-rail "Modely" drawer — just refresh it.
    refreshRailPanel();
}

async function readIfcBuffer(fileMeta) {
    const raw = await window.BIMStorage.getFileBytes('ifc', fileMeta.id);
    if (!raw || raw.byteLength === 0 || raw.length === 0) {
        throw new Error('Empty file content');
    }
    if (typeof raw === 'string') {
        return new TextEncoder().encode(raw).buffer;
    }
    if (raw.buffer instanceof ArrayBuffer) {
        return raw.byteLength === raw.buffer.byteLength
            ? raw.buffer
            : raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    }
    return raw;
}

async function hashOf(buffer) {
    const { contentHash } = await import('./prepare-model.js');
    return contentHash(buffer);
}

async function loadIfcFromStorage(fileMeta) {
    console.log('[3d-viewer] loadIfcFromStorage:', fileMeta.name);
    // With a model already on screen, rendering competes with the IndexedDB
    // read + decompression on the main thread (brutal on software-GL, where
    // one frame costs hundreds of ms). Freeze frames for THIS phase only —
    // engine.loadIfc manages its own pause across the parse worker and then
    // deliberately lets frames flow during the yielding geometry build, so
    // the viewport stays orbitable while a big model streams in.
    const preEngine = state.engine;
    let pagePauseActive = false;
    // Only software-GL machines need the freeze (a frame there costs 100s of
    // ms of main-thread CPU that the read/decompress path competes with).
    // On HW-accelerated GPUs frames are cheap — keep the viewport live.
    const needsLoadPause = !!(preEngine && preEngine._viewer && preEngine._viewer._softwareGL);
    if (needsLoadPause && typeof preEngine.pauseRendering === 'function') {
        preEngine.pauseRendering(); pagePauseActive = true;
    }
    const releasePagePause = () => {
        if (pagePauseActive && preEngine && typeof preEngine.resumeRendering === 'function') {
            preEngine.resumeRendering();
        }
        pagePauseActive = false;
    };
    try {
        setStatus(`${t('viewer3d.loading')} ${fileMeta.name}…`);
        // The engine starts while the file is being read.
        const engineReady = getEngine();
        engineReady.catch(() => { /* reported where it is awaited */ });
        // Content hash = key of the model cache and of the saved state (measurements,
        // sections). It is remembered per file, so a cached model opens without reading the IFC.
        const stamp = await window.BIMPreparedFiles.stampOf(fileMeta.id);
        let contentHash = (await window.BIMPreparedFiles.get(stamp))?.hash || null;
        let buffer = null;
        if (!contentHash) {
            buffer = await readIfcBuffer(fileMeta);
            try {
                contentHash = await hashOf(buffer);
                window.BIMPreparedFiles.update(stamp, { hash: contentHash });
            } catch (e) {
                console.warn('[3d-viewer] content hash failed:', e);
            }
        }
        console.log('[3d-viewer] file identified, waiting for the engine…');
        const engine = await engineReady;
        // Camera policy: auto-frame only when the scene was empty when this
        // load started. Batch loads (many IFCs) and adds to an existing scene
        // must NOT touch the view — the user is often orbiting mid-load.
        const hadModels = (typeof engine.getModels === 'function') && engine.getModels().length > 0;
        releasePagePause();

        // ---- .bimcache: second open of the same file skips parse+triangulate ----
        // Key = SHA-256 of the file bytes; version guards live in the cache
        // format itself. ?cache=0 bypasses both read and write.
        const cacheEnabled = new URLSearchParams(location.search).get('cache') !== '0'
            && !!(window.crypto && crypto.subtle) && typeof engine.loadModelFromCache === 'function';
        let modelId = null;
        let fromCache = false;
        let cacheSource = null;
        if (cacheEnabled && contentHash) {
            try {
                const [cacheStore, folderCache] = await Promise.all([
                    import('./ifc-engine/cache/cache-store.js'),
                    import('./ifc-engine/cache/folder-cache.js'),
                ]);
                // Local IndexedDB first (fastest), then the connected folder —
                // that's the portable layer: on another computer IDB is empty
                // but the synced folder has the file. Backfill IDB on a
                // folder hit so the next open is local-fast.
                let cachedBuf = await cacheStore.cacheGet(contentHash);
                cacheSource = cachedBuf ? 'idb' : null;
                if (!cachedBuf) {
                    cachedBuf = await folderCache.folderCacheGet(contentHash);
                    if (cachedBuf) {
                        cacheSource = 'folder';
                        cacheStore.cachePut(contentHash, cachedBuf, { name: fileMeta.name }).catch(() => {});
                    }
                }
                if (cachedBuf) {
                    modelId = await engine.loadModelFromCache(cachedBuf, { name: fileMeta.name });
                    fromCache = !!modelId;
                    if (!modelId) { // stale format/version — drop both copies
                        cacheStore.cacheDelete(contentHash);
                        folderCache.folderCacheDelete(contentHash);
                        cacheSource = null;
                    }
                }
            } catch (e) {
                console.warn('[3d-viewer] cache lookup failed (falling back to full load):', e);
            }
        }

        if (!modelId) {
            buffer ??= await readIfcBuffer(fileMeta);
            console.log('[3d-viewer] engine ready, calling loadIfc…');
            const loadPromise = engine.loadIfc(buffer, { name: fileMeta.name });
            // Release page-side references — the engine frees its own copy
            // after parse; these were pinning file-size bytes till load end.
            buffer = null;
            modelId = await loadPromise;
            // Export BEFORE the federation bake below — the bake rewrites the
            // merged vertex buffer to scene-local coords.
            if (cacheEnabled && contentHash) {
                try {
                    const cacheBuf = await engine.exportModelCache(modelId);
                    if (cacheBuf) {
                        import('./ifc-engine/cache/cache-store.js')
                            .then(cs => cs.cachePut(contentHash, cacheBuf, { name: fileMeta.name }))
                            .then(ok => {
                                if (ok) {
                                    console.log(`[3d-viewer] cached ${fileMeta.name} (${Math.round(cacheBuf.byteLength / 1048576)} MB)`);
                                }
                            })
                            .catch(e => console.warn('[3d-viewer] cache write failed:', e));
                        // Portable mirror in the connected folder (no-op when
                        // no folder / no permission / non-Chromium).
                        import('./ifc-engine/cache/folder-cache.js')
                            .then(fc => fc.folderCachePut(contentHash, cacheBuf))
                            .then(ok => {
                                if (ok) {
                                    console.log(`[3d-viewer] cached ${fileMeta.name} → BIM_checker/cache/ (folder)`);
                                }
                            })
                            .catch(e => console.warn('[3d-viewer] folder cache write failed:', e));
                    }
                } catch (e) {
                    console.warn('[3d-viewer] cache export failed:', e);
                }
            }
        }
        console.log(`[3d-viewer] load resolved, modelId = ${modelId}${fromCache ? ' (from cache)' : ''}`);
        const stats = (typeof engine.getStats === 'function') ? engine.getStats(modelId) : null;
        console.log('[3d-viewer] stats =', stats);

        // Diagnostic: how many meshes were actually built by the geometry pipeline?
        let meshCount = 0;
        try {
            const internal = engine._viewer && engine._viewer._models && engine._viewer._models.get(modelId);
            meshCount = internal && internal.meshes ? internal.meshes.length : 0;
            console.log('[3d-viewer] meshes built:', meshCount, internal);
        } catch (e) {
            console.warn('[3d-viewer] mesh introspection failed:', e);
        }

        state.loadedModels.set(modelId, { name: fileMeta.name, fileId: fileMeta.id, stats });
        renderLoadedList();

        // Log what georef data this IFC actually carries — federation strategy
        // depends on whether the file has IfcMapConversion vs IfcSite refs vs
        // nothing (geometry baked at world coords).
        try {
            const coords = typeof engine.getCoords === 'function' ? engine.getCoords(modelId) : null;
            console.log('[3d-viewer] getCoords:', coords);
        } catch (e) {
            console.warn('[3d-viewer] getCoords failed:', e);
        }

        // Force a resize sync — covers the case where canvas was created
        // before the container had layout dimensions.
        try {
            const c = state.canvas;
            const container = document.getElementById('viewerContainer');
            if (c && container) {
                const r = container.getBoundingClientRect();
                const w = Math.max(1, Math.floor(r.width));
                const h = Math.max(1, Math.floor(r.height));
                console.log('[3d-viewer] post-load resize sync:', w, '×', h);
                if (typeof engine.resize === 'function') {
                    engine.resize(w, h);
                }
            }
        } catch (e) {
            console.warn('[3d-viewer] resize sync failed:', e);
        }

        // Shift this model's group to scene origin so geometry sits near (0,0,0).
        // Civil IFCs (Czech S-JTSK etc.) place vertices at world coords ~10^6 m.
        // WebGL vertex transform precision is f32 — at that magnitude, triangles
        // jitter or vanish. Engine's federation auto-mode leaves the FIRST model
        // at its world origin (expects building IFCs with origin near 0), so we
        // do it ourselves here.
        // Federation + WebGL f32 precision fix:
        // Bake the federation shift directly into each geometry's vertex buffer
        // and reset all mesh / group transforms to identity. Reason: GPU vertex
        // shaders use f32. If mesh.matrixWorld carries translations on order of
        // 10^6 (S-JTSK / large world coords), `modelMatrix × vertex` overflows
        // f32 precision → triangles "wave" + jitter when the camera rotates.
        // By baking the shift into vertices, mesh.matrix stays identity and the
        // buffer values are small (near origin), keeping everything f32-safe.
        //
        // Trade-off: cannot trivially switch federation modes after load
        // (each load bakes once); a reload would be required to re-center.
        try {
            const internal = engine._viewer && engine._viewer._models && engine._viewer._models.get(modelId);
            if (internal && internal.group) {
                internal.group.updateMatrixWorld(true);
                // Compute robust bbox — filters out mesh outliers with garbage
                // coordinates that would otherwise blow the anchor up to km / mm
                // scale and put fitAll's camera so far away that real elements
                // become sub-pixel invisible.
                const robustModule = await import('./ifc-engine/viewer/viewer-core.js');
                const box = robustModule.computeRobustBbox(internal.meshes);
                if (box) {
                    const cx = (box.min.x + box.max.x) / 2;
                    const cy = (box.min.y + box.max.y) / 2;
                    const cz = (box.min.z + box.max.z) / 2;
                    console.log('[3d-viewer] model world bbox center (robust):', cx, cy, cz, 'extent:', box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z);
                    if (!state.federationAnchor) {
                        state.federationAnchor = [cx, cy, cz];
                        // Osy (alignment) + staniční řezy potřebují tentýž posun jako bake
                        if (typeof engine.setFederationAnchor === 'function') {
                            engine.setFederationAnchor(state.federationAnchor);
                        }
                        console.log('[3d-viewer] federation anchor set:', state.federationAnchor);
                    }
                    const [ax, ay, az] = state.federationAnchor;
                    // Remember the vertical shift so tools can recover authored
                    // IFC Z from scene-local Y (DXF elevation export): the bake
                    // subtracts the anchor, and pre-bake three-Y == IFC Z.
                    if (typeof engine.setModelElevationOffset === 'function') {
                        engine.setModelElevationOffset(modelId, ay);
                    }
                    // Get a fresh Matrix4 by cloning an existing one (avoids re-importing three)
                    const shift = internal.group.matrix.clone().identity().makeTranslation(-ax, -ay, -az);

                    // Bake (shift × currentWorldMatrix) into every object's geometry.
                    // After this, each mesh / lineset has identity transform and
                    // its buffer holds scene-local (small) coordinates.
                    const visited = new Set();
                    internal.group.traverse(obj => {
                        if (!obj.geometry) {
                            return;
                        }
                        if (visited.has(obj.geometry.uuid)) {
                            // Two meshes may share a buffer (rare but possible) — skip second pass
                            return;
                        }
                        visited.add(obj.geometry.uuid);
                        const total = shift.clone().multiply(obj.matrixWorld);
                        obj.geometry.applyMatrix4(total);
                        obj.geometry.computeBoundingBox();
                        // Raycasting pre-tests against boundingSphere — a sphere
                        // computed before this bake (e.g. at merged-geometry build,
                        // or lazily by the first rendered frame) points at the old
                        // vertex positions and silently swallows all picks.
                        obj.geometry.computeBoundingSphere();
                        // Some materials rely on vertex normals — recompute after a
                        // potentially rotation-bearing transform was baked in.
                        if (obj.geometry.attributes && obj.geometry.attributes.position && obj.geometry.attributes.normal) {
                            obj.geometry.computeVertexNormals();
                        }
                        obj.matrix.identity();
                        obj.matrixAutoUpdate = true;
                        obj.position.set(0, 0, 0);
                        obj.rotation.set(0, 0, 0);
                        obj.scale.set(1, 1, 1);
                        obj.updateMatrix();
                    });

                    // Group also resets — its IFC→Three rotation and the federation
                    // translation are already baked into the geometries above.
                    internal.group.position.set(0, 0, 0);
                    internal.group.rotation.set(0, 0, 0);
                    internal.group.scale.set(1, 1, 1);
                    internal.group.matrixAutoUpdate = true;
                    internal.group.updateMatrix();
                    internal.group.updateMatrixWorld(true);
                    // The bake moved every vertex to scene-local coords, but the
                    // viewer cached _sceneBbox at addModel time (pre-bake, georef
                    // coords ~10^6 m). Anything reading bbox position (not just
                    // size) would act on a phantom location — recompute now.
                    if (typeof engine._viewer._recomputeSceneBbox === 'function') {
                        engine._viewer._recomputeSceneBbox();
                    }
                    console.log('[3d-viewer] baked', visited.size, 'geometries to scene-local frame');
                }
            }
        } catch (e) {
            console.warn('[3d-viewer] federation bake failed:', e);
        }

        // Persistence: předej hash enginu a obnov uložený stav (měření + řezné
        // roviny) PO federation bake — model-lokální transformace musí sedět na
        // finální matici skupiny. Restore běží ještě před předáním řízení
        // uživateli (load promise se stále awaituje), takže žádný race s klikáním.
        if (contentHash) {
            try {
                if (typeof engine.setModelContentHash === 'function') {
                    engine.setModelContentHash(modelId, contentHash);
                }
                await restoreModelState(engine, modelId, contentHash);
            } catch (e) {
                console.warn('[3d-viewer] state restore failed:', e);
            }
        }

        // IFC 4.3 Alignment-basedView: osy z IfcAlignment se importují
        // automaticky — uživatel čekající na niveletu by je pod ručním
        // tlačítkem v panelu Osy nemusel najít. Dedup řeší engine
        // (loadAlignmentFromIfc vrací existující id).
        try {
            if (typeof engine.findIfcAlignments === 'function' && typeof engine.loadAlignmentFromIfc === 'function') {
                const axes = engine.findIfcAlignments(modelId);
                let ok = 0;
                for (const a of axes) {
                    try {
                        if (engine.loadAlignmentFromIfc(a.modelId, a.expressId)) {
                            ok++;
                        }
                    } catch (err) {
                        console.warn('[3d-viewer] auto-import osy selhal:', a.name, err);
                    }
                }
                if (ok > 0) {
                    console.log(`[3d-viewer] auto-import ${ok} os(y) z IfcAlignment`);
                }
            }
        } catch (e) {
            console.warn('[3d-viewer] auto-import os selhal:', e);
        }

        showIssuePins(engine).catch(e => console.warn('[3d-viewer] pins of issues failed:', e));

        // Frame the camera only for the first model on an empty scene —
        // later loads keep whatever view the user has set. Race-safe for
        // concurrent batch lanes: the page-level flag makes sure exactly one
        // load performs the initial fit; the length===1 arm restores auto-fit
        // after the user cleared the scene and loaded a fresh model.
        const isOnlyModel = (typeof engine.getModels === 'function') && engine.getModels().length === 1;
        if ((!hadModels && !state.initialFitDone) || isOnlyModel) {
            if (typeof engine.fitAll === 'function') {
                try {
                    engine.fitAll(); console.log('[3d-viewer] fitAll done');
                } catch (e) {
                    console.warn('[3d-viewer] fitAll failed:', e);
                }
            }
            state.initialFitDone = true;
        } else {
            console.log('[3d-viewer] fitAll skipped — preserving user view');
        }

        // Diagnostic: log camera position + bounding box after fitAll
        try {
            const v = engine._viewer;
            if (v && v._camera) {
                console.log('[3d-viewer] camera position:', v._camera.position.toArray());
                console.log('[3d-viewer] controls target:', v._controls && v._controls.target ? v._controls.target.toArray() : null);
            }
        } catch (e) { /* ignore */ }

        if (meshCount === 0) {
            const onlyAlignments = engine.findIfcAlignments().some(a => a.modelId === modelId);
            setStatus(onlyAlignments
                ? `✓ ${fileMeta.name} — ${t('viewer3d.status.onlyAlignments')}`
                : `⚠ ${fileMeta.name} — ${t('viewer3d.status.noGeometry')}`, onlyAlignments ? 'success' : 'error');
        } else {
            setStatus(`✓ ${fileMeta.name}${stats ? ` — ${t('viewer3d.status.counts', { entities: stats.entityCount, rendered: stats.geometry?.renderedElementCount ?? meshCount })}` : ''}${fromCache ? (cacheSource === 'folder' ? ` ⚡ cache (${t('viewer3d.status.folder')})` : ' ⚡ cache') : ''}`, 'success');
        }
        // Raycast BVH — after the bake (vertices were rewritten above) and after the model
        // is drawn: it blocks the page for over a second on big models and only speeds up picking.
        setTimeout(() => {
            engine._viewer?.rebuildBVH?.(modelId)?.catch(e => console.warn('[3d-viewer] BVH build failed:', e));
        }, 100);
        return modelId;
    } catch (e) {
        console.error('[3d-viewer] IFC load failed:', e);
        setStatus(`✗ ${e.message || e}`, 'error');
        if (window.ErrorHandler && window.ErrorHandler.error) {
            window.ErrorHandler.error(t('viewer3d.loadFailed') + ': ' + (e.message || e));
        }
        throw e;
    } finally {
        releasePagePause();
    }
}
// Debug/tooling hook (scripts/debug-3d-load.js drives the real load path).
window.__loadIfcFromStorage = loadIfcFromStorage;

// Two files in flight at once: while one model builds geometry on the main
// thread (cooperatively yielding), the other reads from IndexedDB and parses
// in its own worker — classic pipeline overlap. More than 2 mostly adds RAM
// (each in-flight file holds its text + entity buffers) without speeding up
// the single main thread that all geometry builds share.
const CONCURRENT_LOADS = 2;

async function loadSelectedFromPicker() {
    const ids = Array.from(pickerState.selected);
    if (ids.length === 0) {
        return;
    }
    const modal = document.getElementById('viewer3dPickerModal');
    if (modal) {
        modal.classList.remove('show');
    }
    const queue = [...ids];
    const lanes = Array.from({ length: Math.min(CONCURRENT_LOADS, queue.length) }, async () => {
        while (queue.length > 0) {
            const meta = pickerState.files[queue.shift()];
            if (!meta) {
                continue;
            }
            try {
                await loadIfcFromStorage(meta);
            } catch (_) { /* keep going through the batch */ }
        }
    });
    await Promise.all(lanes);
    pickerState.selected.clear();
}

function removeModel(modelId) {
    // Engine's public API is unloadModel; removeModel kept as legacy fallback
    const eng = state.engine;
    const unload = eng && (eng.unloadModel || eng.removeModel);
    if (unload) {
        try {
            unload.call(eng, modelId);
        } catch (e) {
            console.warn('removeModel failed:', e);
        }
    }
    state.loadedModels.delete(modelId);
    if (eng) {
        showIssuePins(eng).catch(e => console.warn('[3d-viewer] pins of issues failed:', e));
    }
    // When the scene is empty, drop the federation anchor so the next loaded
    // model starts a fresh federation at its own origin.
    if (state.loadedModels.size === 0) {
        state.federationAnchor = null;
        if (typeof eng?.setFederationAnchor === 'function') {
            eng.setFederationAnchor(null);
        }
        setStatus(t('viewer3d.empty'));
    }
    renderLoadedList();
}

function getLoadedModelPayloads({ visibleOnly = false } = {}) {
    const engine = state.engine;
    const models = Array.from(state.loadedModels.entries()).map(([modelId, info]) => ({
        modelId,
        fileId: info.fileId || '',
        name: info.name,
    }));
    if (!visibleOnly || !engine || typeof engine.isModelVisible !== 'function') {
        return models;
    }
    const visible = models.filter(m => engine.isModelVisible(m.modelId));
    return visible.length > 0 ? visible : models;
}

function buildHandoffEntity(item) {
    const meta = state.engine?.getEntityMeta?.(item.modelId, item.expressId) || {};
    const model = state.loadedModels.get(item.modelId) || {};
    return {
        modelId: item.modelId,
        expressId: item.expressId,
        ifcId: String(item.expressId),
        guid: meta.guid || item.guid || '',
        ifcType: meta.ifcType || item.ifcType || '',
        name: meta.name || item.name || '',
        fileName: model.name || '',
        fileId: model.fileId || '',
    };
}

function openIfcMultiViewerHandoff(scope, opts = {}) {
    const selected = state.engine?.getSelectedEntities?.() || [];
    const isSelection = scope === 'selection';
    if (isSelection && selected.length === 0) {
        setStatus(t('viewer3d.status.selectFirst'), 'error');
        return;
    }

    const selectedModelIds = new Set(selected.map(s => s.modelId));
    let files;
    if (isSelection) {
        files = getLoadedModelPayloads().filter(m => selectedModelIds.has(m.modelId));
    } else if (scope === 'model' && opts.modelId) {
        files = getLoadedModelPayloads().filter(m => m.modelId === opts.modelId);
    } else {
        files = getLoadedModelPayloads({ visibleOnly: true });
    }

    if (files.length === 0) {
        setStatus(t('viewer3d.status.loadFirst'), 'error');
        return;
    }

    const payload = {
        version: 1,
        source: '3d-viewer',
        mode: isSelection ? (selected.length === 1 ? 'entity' : 'selection') : (files.length === 1 ? 'model' : 'models'),
        files,
        entities: isSelection ? selected.map(buildHandoffEntity) : [],
        createdAt: new Date().toISOString(),
    };
    const key = `${IFC_VIEWER_HANDOFF_PREFIX}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
    sessionStorage.setItem(key, JSON.stringify(payload));
    window.location.assign(`./ifc-viewer-multi-file.html?handoff=${encodeURIComponent(key)}`);
}

// In-memory state for picker tree
const pickerState = {
    folders: {},   // folderId → { id, name, parentId, children: [folderId], files: [fileId] }
    files: {},     // fileId → { id, name, size, folder }
    expanded: new Set(['root']),
    selected: new Set()   // fileIds checked for loading
};

function escAttr(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

/** Build unified {folders, files} from active BIMStorage backend. */
async function buildPickerTree() {
    if (!window.BIMStorage) {
        throw new Error('BIMStorage backend not ready');
    }
    // On a fresh page load the previously-connected folder backend is restored
    // asynchronously (reconnect + scan + setBackend). If we build the tree
    // before that finishes, the active backend is still the empty default
    // IndexedDB one and the panel shows "no files" until a manual Obnovit.
    // Wait for the restore so the first build already sees the real backend.
    try {
        await window.BIMStorageBackendRestore?.ready;
    } catch { /* fall through to whatever backend is active */ }
    // On a fresh page load the backend (and its folder metadata) isn't
    // initialized yet — without this the IndexedDB branch below sees a null
    // ifcStorage and we'd degrade to the flat no-folders fallback.
    await window.BIMStorage.init();
    const backend = window.BIMStorage.backend;
    if (!backend) {
        throw new Error('BIMStorage backend not ready');
    }

    // Folder mode — walk getFolderTree('ifc')
    if (backend.kind === 'localFolder' && typeof backend.getFolderTree === 'function') {
        let tree = backend.getFolderTree('ifc');
        // Folder connected but not scanned yet (tree is null until the first
        // scan) — scan now so we don't fall back to an empty tree.
        if (!tree && backend.root && typeof backend.scan === 'function') {
            await backend.scan();
            tree = backend.getFolderTree('ifc');
        }
        const folders = {};
        const files = {};
        function walk(node, parentId, folderId) {
            folders[folderId] = {
                id: folderId,
                name: node.name || 'root',
                parentId,
                children: node.subfolders.map(sub => sub.path || sub.name),
                files: node.files.map(f => f.path)
            };
            for (const f of node.files) {
                files[f.path] = { id: f.path, name: f.name, size: f.size, folder: folderId };
            }
            for (const sub of node.subfolders) {
                walk(sub, folderId, sub.path || sub.name);
            }
        }
        if (tree) {
            walk(tree, null, 'root');
        }
        return { folders, files };
    }

    // IDB mode — read structure from BIMStorage.ifcStorage
    if (window.BIMStorage.ifcStorage && typeof window.BIMStorage.ifcStorage.loadMetadata === 'function') {
        await window.BIMStorage.ifcStorage.loadMetadata();
        const meta = window.BIMStorage.ifcStorage.metadata;
        if (meta && meta.folders) {
            const folders = {};
            const files = {};
            for (const fId in meta.folders) {
                const f = meta.folders[fId];
                folders[fId] = {
                    id: fId,
                    name: f.name,
                    parentId: f.parent,
                    children: Array.isArray(f.children) ? [...f.children] : [],
                    files: Array.isArray(f.files) ? [...f.files] : []
                };
            }
            // metadata.files only carries metadata after explicit load; fall back to getFiles for raw list
            const list = await window.BIMStorage.getFiles('ifc');
            for (const f of list) {
                files[f.id] = { id: f.id, name: f.name, size: f.size, folder: f.folderId || 'root' };
            }
            return { folders, files };
        }
    }

    // Fallback flat list (no folders) — synthesize a single root folder
    const list = await window.BIMStorage.getFiles('ifc');
    const folders = { root: { id: 'root', name: t('storage.rootFolder') || 'Root', parentId: null, children: [], files: list.map(f => f.id) } };
    const files = {};
    for (const f of list) {
        files[f.id] = { id: f.id, name: f.name, size: f.size, folder: 'root' };
    }
    return { folders, files };
}

function getAllFilesInFolder(folderId) {
    const folder = pickerState.folders[folderId];
    if (!folder) {
        return [];
    }
    let acc = [...folder.files];
    for (const childId of folder.children) {
        acc = acc.concat(getAllFilesInFolder(childId));
    }
    return acc;
}

function renderPickerFolderRecursive(folderId, level) {
    const folder = pickerState.folders[folderId];
    if (!folder) {
        return '';
    }
    const isExpanded = pickerState.expanded.has(folderId);
    const hasChildren = (folder.children && folder.children.length > 0) || (folder.files && folder.files.length > 0);
    const arrow = hasChildren ? (isExpanded ? '▼' : '▶') : '';
    const safeId = escAttr(folderId);
    const allInFolder = getAllFilesInFolder(folderId);
    const count = allInFolder.length;
    const checkedCount = allInFolder.filter(fid => pickerState.selected.has(fid)).length;
    const allChecked = count > 0 && checkedCount === count;
    const someChecked = checkedCount > 0 && checkedCount < count;

    let html = '';
    if (folderId !== 'root') {
        html += `
            <div class="v3d-tree-folder" style="padding-left: ${level * 14}px;">
                <input type="checkbox" class="v3d-folder-check" data-folder-id="${safeId}" ${allChecked ? 'checked' : ''} ${someChecked ? 'data-indeterminate="1"' : ''}>
                <span data-folder-id="${safeId}" class="v3d-folder-toggle">
                    <span class="v3d-tree-arrow">${arrow}</span>
                    <span class="v3d-tree-name">📁 ${escapeHtml(folder.name)}</span>
                    ${count > 0 ? `<span class="v3d-tree-count">(${count})</span>` : ''}
                </span>
            </div>
        `;
    }

    if (isExpanded || folderId === 'root') {
        for (const childId of folder.children) {
            html += renderPickerFolderRecursive(childId, level + (folderId === 'root' ? 0 : 1));
        }
        for (const fileId of folder.files) {
            const file = pickerState.files[fileId];
            if (!file) {
                continue;
            }
            const safeFileId = escAttr(fileId);
            const indent = (folderId === 'root') ? level * 14 : (level + 1) * 14;
            const checked = pickerState.selected.has(fileId) ? 'checked' : '';
            html += `
                <label class="v3d-picker-file" data-file-id="${safeFileId}" style="padding-left: ${indent + 18}px;">
                    <input type="checkbox" class="v3d-picker-check" data-file-id="${safeFileId}" ${checked}>
                    <span class="v3d-picker-file__name">📄 ${escapeHtml(file.name)}</span>
                    <span class="v3d-picker-file__size">${formatBytes(file.size)}</span>
                </label>
            `;
        }
    }
    return html;
}

function refreshPickerSelectionCount() {
    const btn = document.getElementById('v3dPickerConfirm');
    const count = pickerState.selected.size;
    if (btn) {
        btn.disabled = count === 0;
        btn.textContent = count === 0
            ? t('viewer3d.pickerConfirm')
            : `${t('viewer3d.pickerConfirm')} (${count})`;
    }
}

function attachPickerTreeListeners(listEl, modal) {
    // Apply :indeterminate state on partial-folder checkboxes (cannot set via HTML attribute)
    listEl.querySelectorAll('.v3d-folder-check[data-indeterminate="1"]').forEach(input => {
        input.indeterminate = true;
    });

    listEl.querySelectorAll('.v3d-folder-toggle').forEach(el => {
        el.addEventListener('click', (e) => {
            e.stopPropagation();
            const folderId = el.dataset.folderId;
            if (!folderId) {
                return;
            }
            if (pickerState.expanded.has(folderId)) {
                pickerState.expanded.delete(folderId);
            } else {
                pickerState.expanded.add(folderId);
            }
            listEl.innerHTML = renderPickerFolderRecursive('root', 0);
            attachPickerTreeListeners(listEl, modal);
        });
    });

    listEl.querySelectorAll('.v3d-folder-check').forEach(input => {
        input.addEventListener('click', (e) => e.stopPropagation());
        input.addEventListener('change', (e) => {
            e.stopPropagation();
            const folderId = input.dataset.folderId;
            if (!folderId) {
                return;
            }
            const allInFolder = getAllFilesInFolder(folderId);
            const allChecked = allInFolder.length > 0 && allInFolder.every(fid => pickerState.selected.has(fid));
            if (allChecked) {
                allInFolder.forEach(fid => pickerState.selected.delete(fid));
            } else {
                allInFolder.forEach(fid => pickerState.selected.add(fid));
            }
            listEl.innerHTML = renderPickerFolderRecursive('root', 0);
            attachPickerTreeListeners(listEl, modal);
            refreshPickerSelectionCount();
        });
    });
    listEl.querySelectorAll('.v3d-picker-check').forEach(input => {
        input.addEventListener('change', (e) => {
            e.stopPropagation();
            const fileId = input.dataset.fileId;
            if (!fileId) {
                return;
            }
            if (input.checked) {
                pickerState.selected.add(fileId);
            } else {
                pickerState.selected.delete(fileId);
            }
            // Re-render so parent folder checkbox reflects the new aggregate state
            listEl.innerHTML = renderPickerFolderRecursive('root', 0);
            attachPickerTreeListeners(listEl, modal);
            refreshPickerSelectionCount();
        });
    });
    // Click on file row (outside checkbox) toggles too
    listEl.querySelectorAll('.v3d-picker-file').forEach(row => {
        row.addEventListener('click', (e) => {
            if (e.target.tagName === 'INPUT') {
                return;
            }
            const check = row.querySelector('.v3d-picker-check');
            if (check) {
                check.checked = !check.checked;
                check.dispatchEvent(new Event('change'));
            }
        });
    });
}

async function openStoragePicker() {
    const modal = document.getElementById('viewer3dPickerModal');
    const listEl = document.getElementById('viewer3dPickerList');
    if (!modal || !listEl) {
        return;
    }

    listEl.innerHTML = `<p class="storage-empty-message">${escapeHtml(t('viewer3d.pickerLoading'))}</p>`;
    modal.classList.add('show');

    try {
        if (!window.BIMStorage) {
            throw new Error('BIMStorage not initialized');
        }
        if (typeof window.BIMStorage.init === 'function') {
            try {
                await window.BIMStorage.init();
            } catch (_) { /* ignore */ }
        }
        const tree = await buildPickerTree();
        pickerState.folders = tree.folders;
        pickerState.files = tree.files;
        // Auto-expand all top-level so the file tree is visible by default
        for (const fId of Object.keys(tree.folders)) {
            pickerState.expanded.add(fId);
        }

        if (Object.keys(tree.files).length === 0) {
            listEl.innerHTML = `<p class="storage-empty-message" data-i18n="viewer3d.pickerEmpty">${escapeHtml(t('viewer3d.pickerEmpty'))}</p>`;
            refreshPickerSelectionCount();
            return;
        }
        listEl.innerHTML = renderPickerFolderRecursive('root', 0);
        attachPickerTreeListeners(listEl, modal);
        refreshPickerSelectionCount();
    } catch (e) {
        console.error('Picker load failed:', e);
        listEl.innerHTML = `<p class="storage-error-message">${escapeHtml(e.message || String(e))}</p>`;
    }
}

function wireUI() {
    initLeftRail({
        getEngine,
        getEngineIfReady: () => state.engine,
        ctx: {
            getLoadedModels: () => Array.from(state.loadedModels.entries())
                .map(([modelId, info]) => ({ modelId, name: info.name, fileId: info.fileId, stats: info.stats })),
            getEngineIfReady: () => state.engine,
            removeModel,
            openTableForModel: (modelId) => openIfcMultiViewerHandoff('model', { modelId }),
            buildTree: buildPickerTree,
            loadFile: loadIfcFromStorage,
            openStorage: () => openRailPanel('storage'),
        },
    });

    const closeBtn = document.getElementById('viewer3dPickerClose');
    if (closeBtn) {
        closeBtn.addEventListener('click', () => {
            document.getElementById('viewer3dPickerModal').classList.remove('show');
        });
    }

    const cancelBtn = document.getElementById('v3dPickerCancel');
    if (cancelBtn) {
        cancelBtn.addEventListener('click', () => {
            document.getElementById('viewer3dPickerModal').classList.remove('show');
            pickerState.selected.clear();
        });
    }

    const confirmBtn = document.getElementById('v3dPickerConfirm');
    if (confirmBtn) {
        confirmBtn.addEventListener('click', loadSelectedFromPicker);
    }

    const modal = document.getElementById('viewer3dPickerModal');
    if (modal) {
        modal.addEventListener('click', (e) => {
            if (e.target === modal) {
                modal.classList.remove('show');
            }
        });
    }

    // Direct-action toolbar button (not a panel): restore visibility of everything
    const showAllBtn = document.getElementById('v3dShowAllBtn');
    if (showAllBtn) {
        showAllBtn.addEventListener('click', () => {
            state.engine?.showAll();
            setStatus(`✓ ${t('viewer3d.status.allVisible')}`, 'success');
        });
    }

    initToolMenu(document.getElementById('v3dMoreTools'), document.getElementById('v3dToolMenu'));

    document.querySelectorAll('.v3d-tool').forEach(btn => {
        btn.addEventListener('click', async () => {
            const tool = btn.dataset.tool;
            if (!tool) {
                return;
            }  // direct-action buttons (data-action) are wired separately
            try {
                const [{ togglePanel }, panels] = await Promise.all([
                    import('./ui/panel-manager.js'),
                    import('./panels/index.js'),
                ]);
                panels.ensureRegistered();
                if (panels.requiresEngine(tool)) {
                    const engine = await getEngine();
                    await togglePanel(tool, engine, { state, t, setStatus, openPanel: openToolPanel });
                } else {
                    await togglePanel(tool, null, { state, t, setStatus });
                }
            } catch (err) {
                console.error('[3d-viewer] panel toggle failed:', err);
                setStatus(`✗ Panel: ${err.message || err}`, 'error');
            }
        });
    });
}

function renderEntityBar(selected) {
    const bar = document.getElementById('v3dEntityBar');
    if (!bar) {
        return;
    }
    const arr = Array.isArray(selected) ? selected : [];
    if (arr.length === 0) {
        bar.hidden = true;
        return;
    }
    bar.hidden = false;

    const eng = state.engine;
    const first = arr[0];
    const meta = eng?.getEntityMeta?.(first.modelId, first.expressId) || first;
    // Unnamed elements (Name=$ in IFC) promote the IFC type to the title line —
    // a bare "—" title tells the user nothing. The meta row then drops the type.
    const rawName = (meta.name || '').trim();
    const ifcType = meta.ifcType || first.ifcType || '';
    document.getElementById('v3dEntityName').textContent = rawName || ifcType || '—';
    const typeEl = document.getElementById('v3dEntityType');
    const typeSep = document.getElementById('v3dEntityTypeSep');
    typeEl.textContent = ifcType;
    typeEl.hidden = !rawName;
    if (typeSep) {
        typeSep.hidden = !rawName;
    }
    document.getElementById('v3dEntityId').textContent = `#${first.expressId}`;
    const guidEl = document.getElementById('v3dEntityGuid');
    const fullGuid = meta.guid || '';
    guidEl.textContent = fullGuid || '—';
    guidEl.dataset.guid = fullGuid;
    guidEl.disabled = !fullGuid;
    guidEl.title = fullGuid ? t('viewer3d.entity.copyGuid', { guid: fullGuid }) : '';
    guidEl.classList.remove('is-copied');

    const countEl = document.getElementById('v3dEntityCount');
    if (arr.length > 1) {
        countEl.textContent = `+${arr.length - 1}`;
        countEl.hidden = false;
    } else {
        countEl.hidden = true;
    }

    // Sync opacity slider with current first-selected opacity (so reselecting
    // a faded entity doesn't snap to 0 on first slider interaction).
    const slider = document.getElementById('v3dEntityOpacity');
    const valEl = document.getElementById('v3dEntityOpacityVal');
    if (slider && valEl && eng?.getEntityOpacity) {
        const alpha = eng.getEntityOpacity(first.modelId, first.expressId) ?? 1;
        const pct = Math.round((1 - alpha) * 100);
        slider.value = String(pct);
        valEl.textContent = `${pct} %`;
    }
}

function wireEntityBarButtons() {
    const ebHandlers = {
        focus: () => {
            const sel = state.engine?.getSelectedEntities() || [];
            if (sel.length === 0) {
                return;
            }
            state.engine.focusEntities(sel);
        },
        hide: () => {
            const sel = state.engine?.getSelectedEntities() || [];
            if (sel.length === 0) {
                return;
            }
            state.engine.hideEntities(sel.map(s => ({ modelId: s.modelId, expressId: s.expressId })));
            state.engine.clearSelection();
        },
        isolate: () => {
            const sel = state.engine?.getSelectedEntities() || [];
            if (sel.length === 0) {
                return;
            }
            state.engine.isolateEntities(sel.map(s => ({ modelId: s.modelId, expressId: s.expressId })));
        },
        'same-type': () => {
            const sel = state.engine?.getSelectedEntities() || [];
            if (sel.length === 0) {
                return;
            }
            const first = sel[0];
            const ids = state.engine.findSameTypeIds?.(first.modelId, first.expressId) || [];
            if (ids.length === 0) {
                return;
            }
            state.engine.selectEntities(
                ids.map(expressId => ({ modelId: first.modelId, expressId })),
                'replace',
            );
        },
        detail: async () => {
            const sel = state.engine?.getSelectedEntities() || [];
            if (sel.length === 0) {
                return;
            }
            const [{ togglePanel }, panels] = await Promise.all([
                import('./ui/panel-manager.js'),
                import('./panels/index.js'),
            ]);
            panels.ensureRegistered();
            await togglePanel('entity-detail', state.engine, { selection: sel });
        },
        table: () => openIfcMultiViewerHandoff('selection'),
        close: () => state.engine?.clearSelection(),
    };

    document.querySelectorAll('[data-eb-action]').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const fn = ebHandlers[btn.dataset.ebAction];
            if (fn) {
                fn();
            }
        });
    });

    const slider = document.getElementById('v3dEntityOpacity');
    const valEl = document.getElementById('v3dEntityOpacityVal');
    if (slider) {
        slider.addEventListener('input', () => {
            const pct = parseInt(slider.value, 10);
            if (valEl) {
                valEl.textContent = `${pct} %`;
            }
            const sel = state.engine?.getSelectedEntities() || [];
            if (sel.length === 0) {
                return;
            }
            const alpha = 1 - pct / 100;
            state.engine.setEntityOpacity(
                sel.map(s => ({ modelId: s.modelId, expressId: s.expressId })),
                alpha,
            );
        });
    }

    // GUID click-to-copy with a short visual confirmation
    const guidBtn = document.getElementById('v3dEntityGuid');
    if (guidBtn) {
        guidBtn.addEventListener('click', async (e) => {
            e.stopPropagation();
            const guid = guidBtn.dataset.guid;
            if (!guid) {
                return;
            }
            try {
                await navigator.clipboard.writeText(guid);
            } catch (_) {
                // Clipboard API unavailable (non-secure context) — select-fallback
                const tmp = document.createElement('textarea');
                tmp.value = guid;
                document.body.appendChild(tmp);
                tmp.select();
                document.execCommand('copy');
                tmp.remove();
            }
            guidBtn.classList.add('is-copied');
            setTimeout(() => guidBtn.classList.remove('is-copied'), 1400);
        });
    }
}

function wireSelectionInteractions(engine, canvas) {
    let hoverRaf = 0;
    let dragStart = null;     // { x, y, isShift }
    const dragRect = null;      // div element while dragging
    let lastWheel = 0;
    const BOX = document.getElementById('v3dBoxSelect');

    // Open the section ("clip") panel on demand — used when the user clicks a
    // plane handle while the panel is closed. No-op if it is already open
    // (otherwise togglePanel would close it).
    async function openSectionPanel() {
        const { getActiveTool } = await import('./ui/panel-manager.js');
        if (getActiveTool() !== 'clip') {
            await openToolPanel('clip');
        }
    }


    // Wheel zoom moves the camera — don't pay for hover raycasts mid-gesture
    canvas.addEventListener('wheel', () => {
        lastWheel = performance.now();
    }, { passive: true });

    canvas.addEventListener('mousemove', (e) => {
        // Hover preview (throttled to rAF)
        if (hoverRaf) {
            return;
        }
        hoverRaf = requestAnimationFrame(() => {
            hoverRaf = 0;
            // Camera interactions must never pay for a full-scene pick: any
            // held button = orbit/pan drag, recent wheel = zoom in progress.
            if (e.buttons !== 0 || engine.isWalking()) {
                return;
            }
            if (performance.now() - lastWheel < 200) {
                return;
            }
            // Suspend hover during drag-select to avoid flicker
            if (dragStart && (Math.abs(e.clientX - dragStart.x) > 3 || Math.abs(e.clientY - dragStart.y) > 3)) {
                return;
            }
            const hit = engine.pickEntity(e.clientX, e.clientY);
            engine.setHoverEntity(hit ? { modelId: hit.modelId, expressId: hit.expressId } : null);
        });
        // Update drag rectangle if dragging
        if (dragStart && dragStart.isShift) {
            const x = Math.min(dragStart.x, e.clientX);
            const y = Math.min(dragStart.y, e.clientY);
            const w = Math.abs(e.clientX - dragStart.x);
            const h = Math.abs(e.clientY - dragStart.y);
            if (w > 3 || h > 3) {
                BOX.hidden = false;
                BOX.style.left = `${x}px`;
                BOX.style.top = `${y}px`;
                BOX.style.width = `${w}px`;
                BOX.style.height = `${h}px`;
            }
        }
    });

    canvas.addEventListener('mouseleave', () => {
        engine.setHoverEntity(null);
    });

    canvas.addEventListener('mousedown', (e) => {
        if (e.button !== 0 || engine.isWalking()) {
            return;
        }  // left button only
        dragStart = { x: e.clientX, y: e.clientY, isShift: e.shiftKey };
    });

    canvas.addEventListener('mouseup', (e) => {
        if (!dragStart) {
            return;
        }
        const dx = Math.abs(e.clientX - dragStart.x);
        const dy = Math.abs(e.clientY - dragStart.y);
        const wasDrag = (dx > 3 || dy > 3);

        if (wasDrag && dragStart.isShift) {
            // Box select
            const items = engine.pickInBox(dragStart.x, dragStart.y, e.clientX, e.clientY);
            const mode = e.ctrlKey || e.metaKey ? 'add' : 'replace';
            engine.selectEntities(items, mode);
        } else if (!wasDrag) {
            // Clicking a section plane's scissors handle reopens its panel
            // (so you can tweak a plane after closing the panel). Small target
            // → it never hijacks selection of elements behind the plane quad.
            const planeHit = engine.pickSectionPlaneAt?.(e.clientX, e.clientY);
            if (planeHit) {
                openSectionPanel();
                BOX.hidden = true;
                dragStart = null;
                return;
            }
            const issue = engine.pinAt?.(e.clientX, e.clientY);
            if (issue) {
                openToolPanel('issues', { issue });
                BOX.hidden = true;
                dragStart = null;
                return;
            }
            // Click: single pick
            const hit = engine.pickEntity(e.clientX, e.clientY);
            if (!hit) {
                if (!(e.ctrlKey || e.metaKey)) {
                    engine.clearSelection();
                }
            } else {
                const mode = (e.ctrlKey || e.metaKey) ? 'toggle' : 'replace';
                engine.selectEntities([{ modelId: hit.modelId, expressId: hit.expressId }], mode);
            }
        }
        BOX.hidden = true;
        dragStart = null;
    });
}

/** Opens a tool with extra context, e.g. a certain issue; panels get it as ctx.openPanel. */
async function openToolPanel(tool, more = {}) {
    const [{ openPanel }, panels, engine] = await Promise.all([
        import('./ui/panel-manager.js'),
        import('./panels/index.js'),
        getEngine(),
    ]);
    panels.ensureRegistered();
    await openPanel(tool, engine, { state, t, setStatus, openPanel: openToolPanel, ...more });
}

function boot() {
    wireUI();
    wireEntityBarButtons();
    window.addEventListener('languageChanged', () => {
        refreshRailPanel();
        import('./ui/panel-manager.js').then(({ reopenPanel }) => reopenPanel());
        state.canvas?.setAttribute('aria-label', t('viewer3d.canvasLabel'));
        if (state.loadedModels.size === 0) {
            setStatus(t('viewer3d.empty'));
        }
    });
    setStatus(t('viewer3d.empty'));
    // Keep loading discoverable: with an empty scene, open the Storage drawer
    // right away (loading lives there; Models shows only what's loaded).
    if (state.loadedModels.size === 0) {
        openRailPanel('storage');
    }

    // Viewer-link přijímač (akce z validátoru / Multi-File tabulky → skok na prvek).
    // Předáváme getEngine (ne hotovou instanci): engine se zhmotní až s první
    // reálnou akcí, aby čisté otevření stránky nespouštělo render-loop zbytečně
    // (viz lazy-init politika v hlavičce tohoto souboru).
    // Only downloads the engine; it starts with the first model.
    import('./ifc-engine/index.js').catch(() => { /* reported by getEngine */ });
    initViewerLink({
        getEngine,                                // () => Promise<IfcEngine> (cached)
        loadFileByMeta: loadIfcFromStorage,       // (fileMeta) => Promise<modelId>
        getLoadedModels: () => state.loadedModels,
        setStatus,
        onMissingFile: () => openRailPanel('storage'),
    });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
} else {
    boot();
}

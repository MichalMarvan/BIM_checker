/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2025 Michal Marvan */
/* ===========================================
   BIM CHECKER - IFC VIEWER UI
   Files, 3D viewer link
   =========================================== */

// =======================
// FILE HANDLING
// =======================

async function handleFiles(files) {
    const ifcFiles = files.filter(f => /\.ifc$/i.test(f.name));
    if (ifcFiles.length === 0) {
        ErrorHandler.error(i18n.t('validator.error.onlyIfc'));
        return;
    }

    document.getElementById('loading').classList.add('show');
    window.updateProgress(0, `${i18n.t('loading.files')} (0/${ifcFiles.length})`);

    try {
        for (let i = 0; i < ifcFiles.length; i++) {
            const file = ifcFiles[i];
            const content = await window.readFileAsync(file);
            let fileId = `memory:${Date.now()}:${i}:${Math.random().toString(36).slice(2)}`;
            // Persist first so every parsed row carries the real storage identity.
            // Read-only backends keep the stable per-session fallback above.
            if (window.BIMStorage && typeof window.BIMStorage.saveFile === 'function') {
                try {
                    fileId = await window.BIMStorage.saveFile('ifc', {
                        name: file.name,
                        size: file.size,
                        content
                    }, 'root', { allowDuplicate: true });
                } catch (error) {
                    console.warn('[viewer-ui] IFC persistence skipped:', error?.message || error);
                }
            }
            await window.parseIFCAsync(content, file.name, i + 1, ifcFiles.length, fileId);
        }

        document.getElementById('loading').classList.remove('show');
        combineData();
        updateUI();

        // Dispatch event for wizard
        window.dispatchEvent(new CustomEvent('ifc:fileSelected'));
    } catch (error) {
        ErrorHandler.error(`${i18n.t('parser.error.parsingError')}: ${error.message}`);
        document.getElementById('loading').classList.remove('show');
    }
}

function removeFile(index) {
    const file = window.ViewerState.loadedFiles[index];
    if (window.tableEditing().isUnsaved(file)) {
        ErrorHandler.confirm(i18n.t('viewer.edit.closeUnsaved', { file: file.fileName }), () => closeFile(file));
    } else {
        closeFile(file);
    }
}

async function closeFile(file) {
    const state = window.ViewerState;
    const index = state.loadedFiles.indexOf(file);
    await window.deleteIFCContent(file.fileName, file.fileId);

    state.loadedFiles.splice(index, 1);
    const prefix = `${window.viewerFileKey(file.fileName, file.fileId)}|||`;
    for (const key of [...state.selectedEntities]) {
        if (key.startsWith(prefix)) {
            state.selectedEntities.delete(key);
        }
    }
    window.tableEditing().fileClosed(file);
    combineData();
    if (state.loadedFiles.length > 0) {
        updateUI();
    } else {
        updateFileList();
        window.buildTable();
        document.body.classList.remove('has-data', 'show-files');
    }
}

function updateFileList() {
    const state = window.ViewerState;
    const fileList = document.getElementById('fileList');
    fileList.innerHTML = '';

    state.loadedFiles.forEach((file, index) => {
        const card = document.createElement('div');
        card.className = 'file-card';
        card.innerHTML = `
            <div class="file-info">
                <div class="file-name">
                    <span style="display: inline-block; width: 12px; height: 12px; border-radius: 50%; background: ${file.color}; margin-right: 8px;"></span>
                    ${window.escapeHtml(file.fileName)}
                    <span style="color: #6c757d; font-weight: normal; margin-left: 8px;">(${file.entityCount} ${i18n.t('viewer.entities')})</span>
                </div>
            </div>
            <button class="file-remove" onclick="removeFile(${index})">×</button>
        `;
        fileList.appendChild(card);
    });
}

// =======================
// DATA COMBINATION
// =======================

/** Collects property sets of all files; what the table already had keeps its place. */
function combineData() {
    const state = window.ViewerState;
    state.allData.setArrays(state.loadedFiles.map(f => f.data));
    collectPropertySets();
}

// Every name the page has seen in the order it came, so that a name that returns finds its place.
const seenPsets = [];
const seenProperties = new Map();

/** A new name of a property, or of a set when propName is null, will stand next to the old one. */
function nameAfter(psetName, propName, newName) {
    const [seen, name] = propName === null ? [seenPsets, psetName] : [seenProperties.get(psetName), propName];
    if (!seen.includes(newName)) {
        seen.splice(seen.indexOf(name) + 1, 0, newName);
        if (propName === null) {
            seenProperties.set(newName, [...seenProperties.get(psetName)]);
        }
    }
}

function collectPropertySets() {
    const state = window.ViewerState;
    const found = new Map();
    for (const item of state.allData) {
        for (const [psetName, props] of Object.entries(item.propertySets)) {
            if (!found.has(psetName)) {
                found.set(psetName, new Set());
            }
            for (const propName of Object.keys(props)) {
                found.get(psetName).add(propName);
            }
        }
    }

    const place = (seen, present) => {
        const known = new Set(seen);
        seen.push(...[...present].filter(name => !known.has(name)).sort());
        return seen.filter(name => present.has(name));
    };
    state.psetOrder = place(seenPsets, new Set(found.keys()));
    state.propertySetGroups = Object.fromEntries(state.psetOrder.map(psetName => {
        if (!seenProperties.has(psetName)) {
            seenProperties.set(psetName, []);
        }
        return [psetName, place(seenProperties.get(psetName), found.get(psetName))];
    }));
}

// =======================
// UI UPDATE
// =======================

function updateUI() {
    document.body.classList.add('has-data');
    updateFileList();
    window.buildTable();
    window.tableEditing().filesChanged();
}

function handoffRowKey(item) {
    return window.viewerEntityKey(item);
}

function matchesHandoffFilter(item, filter) {
    if (!filter) {
        return true;
    }
    const itemFileKey = window.viewerFileKey(item.fileName, item.fileId);
    if (filter.fileKeys && filter.fileKeys.size > 0 && !filter.fileKeys.has(itemFileKey)) {
        return false;
    }
    if (!filter.fileKeys && filter.fileNames && filter.fileNames.size > 0 && !filter.fileNames.has(item.fileName)) {
        return false;
    }
    if (!filter.hasEntities) {
        return true;
    }
    if (filter.rowKeys && filter.rowKeys.has(handoffRowKey(item))) {
        return true;
    }
    const guidsForFile = filter.guidsByFileKey && filter.guidsByFileKey.get(itemFileKey);
    if (guidsForFile && item.guid && guidsForFile.has(String(item.guid).toLowerCase())) {
        return true;
    }
    const idsForFile = filter.ifcIdsByFileKey
        ? filter.ifcIdsByFileKey.get(itemFileKey)
        : filter.ifcIdsByFile?.get(item.fileName);
    return !!(idsForFile && idsForFile.has(String(item.ifcId)));
}

// Odeslání jednoho řádku do 3D vieweru (živě přes BroadcastChannel, jinak deep link).
function sendRowToViewer(item, anchorEl) {
    if (!window.ViewerLink) {
        return;
    }
    const payload = window.ViewerLink.buildElementPayload({
        source: 'ifc-viewer',
        fileName: item.fileName,
        guid: item.guid,
        fileId: item.fileId
    });
    window.ViewerLink.send(payload).then((result) => {
        showViewerLinkFeedback(anchorEl, result);
    }).catch(err => {
        console.warn('[viewer-ui] ViewerLink.send selhalo:', err);
    });
}

// Odeslání zaškrtnutých řádků do 3D vieweru (dedup dle fileName+guid).
function sendSelectionToViewer(anchorEl) {
    const state = window.ViewerState;
    if (!window.ViewerLink || state.selectedEntities.size === 0) {
        return;
    }
    const seen = Object.create(null);
    const items = [];
    for (const row of state.allData) {
        if (!state.selectedEntities.has(window.viewerEntityKey(row))) {
            continue;
        }
        const key = window.viewerEntityKey(row);
        if (seen[key]) {
            continue;
        }
        seen[key] = true;
        items.push({ fileName: row.fileName, guid: row.guid, fileId: row.fileId });
    }
    if (items.length === 0) {
        return;
    }
    const payload = window.ViewerLink.buildElementsPayload({
        source: 'ifc-viewer',
        items
    });
    window.ViewerLink.send(payload).then((result) => {
        showViewerLinkFeedback(anchorEl, result);
    }).catch(err => {
        console.warn('[viewer-ui] ViewerLink.send selhalo:', err);
    });
}

// Krátká zpětná vazba (~2 s) po odeslání do 3D vieweru.
let viewerLinkFeedbackTimer = null;
function showViewerLinkFeedback(anchorEl, result) {
    const statusEl = document.getElementById('view3dStatus');
    if (!statusEl) {
        return;
    }
    const key = result === 'live'
        ? 'viewer.show3dLive'
        : result === 'blocked' ? 'viewer.show3dBlocked' : 'viewer.show3dOpened';
    statusEl.textContent = i18n.t(key);
    statusEl.classList.add('show');
    if (viewerLinkFeedbackTimer) {
        clearTimeout(viewerLinkFeedbackTimer);
    }
    viewerLinkFeedbackTimer = setTimeout(() => {
        statusEl.textContent = '';
        statusEl.classList.remove('show');
    }, 2000);
}

// Export to window
window.handleFiles = handleFiles;
window.removeFile = removeFile;
window.updateFileList = updateFileList;
window.combineData = combineData;
window.collectPropertySets = collectPropertySets;
window.nameAfter = nameAfter;
window.updateUI = updateUI;
window.handoffRowKey = handoffRowKey;
window.matchesHandoffFilter = matchesHandoffFilter;
window.sendRowToViewer = sendRowToViewer;
window.sendSelectionToViewer = sendSelectionToViewer;

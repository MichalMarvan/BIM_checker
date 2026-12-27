/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2025 Michal Marvan */
/* ===========================================
   BIM CHECKER - IFC VIEWER UI
   Files, names changed by the user, 3D viewer link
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

async function removeFile(index) {
    const state = window.ViewerState;
    const file = state.loadedFiles[index];

    await window.deleteIFCContent(file.fileName, file.fileId);

    state.loadedFiles.splice(index, 1);
    const prefix = `${window.viewerFileKey(file.fileName, file.fileId)}|||`;
    for (const key of [...state.selectedEntities]) {
        if (key.startsWith(prefix)) {
            state.selectedEntities.delete(key);
        }
    }
    for (const key of Object.keys(state.modifications).filter(key => key.startsWith(prefix))) {
        delete state.modifications[key];
    }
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

    const merge = (known, present) => [
        ...known.filter(name => present.has(name)),
        ...[...present].filter(name => !known.includes(name)).sort()
    ];
    state.psetOrder = merge(state.psetOrder, new Set(found.keys()));
    state.propertySetGroups = Object.fromEntries(state.psetOrder.map(psetName =>
        [psetName, merge(state.propertySetGroups[psetName] || [], found.get(psetName))]));
}

// =======================
// UI UPDATE
// =======================

function updateUI() {
    document.body.classList.add('has-data');
    updateFileList();
    window.buildTable();
}

// =======================
// NAMES CHANGED BY THE USER
// =======================

function findPsetRename(psetName) {
    const state = window.ViewerState;
    const newNames = new Set();
    for (const guid in state.modifications) {
        const newName = state.modifications[guid]?.renamedPsets?.[psetName];
        if (newName !== undefined) {
            newNames.add(newName);
        }
    }
    if (newNames.size === 0) {
        return null;
    }
    if (newNames.size === 1) {
        return [...newNames][0];
    }
    return null; // divergent renames — treat as no consistent rename to avoid misleading the user
}

function findPropertyRename(psetName, propName) {
    const state = window.ViewerState;
    const newNames = new Set();
    for (const guid in state.modifications) {
        const newName = state.modifications[guid]?.renamedProperties?.[psetName]?.[propName];
        if (newName !== undefined) {
            newNames.add(newName);
        }
    }
    if (newNames.size === 0) {
        return null;
    }
    if (newNames.size === 1) {
        return [...newNames][0];
    }
    return null;
}

function renderRenameLabel(parent, oldName, newName) {
    if (!newName) {
        parent.textContent = oldName;
        return;
    }
    const oldEl = document.createElement('span');
    oldEl.textContent = oldName;
    oldEl.className = 'rename-old';
    const arrow = document.createElement('span');
    arrow.textContent = ' → ';
    arrow.className = 'rename-arrow';
    const newEl = document.createElement('span');
    newEl.textContent = newName;
    newEl.className = 'rename-new';
    parent.appendChild(oldEl);
    parent.appendChild(arrow);
    parent.appendChild(newEl);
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

// Aktivace/deaktivace toolbar tlačítka podle výběru.
function updateView3dSelectionButton() {
    const btn = document.getElementById('view3dSelectionBtn');
    if (!btn) {
        return;
    }
    const state = window.ViewerState;
    btn.disabled = !state.selectedEntities || state.selectedEntities.size === 0;
}

// =======================
// ENTITY SELECTION
// =======================

/** Bar with actions for the selection and the number of edited elements. */
function updateSelectedCount() {
    const state = window.ViewerState;
    const count = state.selectedEntities.size;
    document.getElementById('selectedCount').textContent = count;
    document.getElementById('editPanel').classList.toggle('active', count > 0);
    const edited = Object.keys(state.modifications).length;
    document.getElementById('exportIfcBtn').disabled = edited === 0;
    document.getElementById('editCount').textContent = edited > 0 ? `(${edited})` : '';
    updateView3dSelectionButton();
}

// Export to window
window.handleFiles = handleFiles;
window.removeFile = removeFile;
window.updateFileList = updateFileList;
window.combineData = combineData;
window.updateUI = updateUI;
window.handoffRowKey = handoffRowKey;
window.matchesHandoffFilter = matchesHandoffFilter;
window.findPsetRename = findPsetRename;
window.findPropertyRename = findPropertyRename;
window.renderRenameLabel = renderRenameLabel;
window.updateSelectedCount = updateSelectedCount;
window.sendRowToViewer = sendRowToViewer;
window.sendSelectionToViewer = sendSelectionToViewer;
window.updateView3dSelectionButton = updateView3dSelectionButton;

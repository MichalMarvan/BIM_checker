/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2025 Michal Marvan */
/* ===========================================
   BIM CHECKER - IFC VIEWER INITIALIZATION
   Event listeners, storage, spatial tree
   =========================================== */

// =======================
// UPLOAD AREA SETUP
// =======================

const viewerUploadArea = document.getElementById('uploadArea');
const viewerFileInput = document.getElementById('fileInput');

viewerUploadArea.addEventListener('click', () => viewerFileInput.click());
viewerUploadArea.addEventListener('dragover', (e) => {
    e.preventDefault();
    viewerUploadArea.style.borderColor = '#764ba2';
});
viewerUploadArea.addEventListener('dragleave', () => {
    viewerUploadArea.style.borderColor = '#667eea';
});
viewerUploadArea.addEventListener('drop', (e) => {
    e.preventDefault();
    viewerUploadArea.style.borderColor = '#667eea';
    if (e.dataTransfer.files.length > 0) {
        window.handleFiles(Array.from(e.dataTransfer.files));
    }
});
viewerFileInput.addEventListener('change', (e) => {
    if (e.target.files.length > 0) {
        window.handleFiles(Array.from(e.target.files));
    }
});

document.getElementById('filesBtn').addEventListener('click', (e) => {
    const open = document.body.classList.toggle('show-files');
    e.currentTarget.setAttribute('aria-expanded', String(open));
});

// =======================
// FILTER LISTENERS
// =======================

document.getElementById('searchInput').addEventListener('input', (e) => {
    const state = window.ViewerState;
    state.searchTerm = e.target.value;

    if (!state.searchTerm.startsWith('🌳')) {
        if (window.selectedSpatialIds) {
            window.selectedSpatialIds = null;
            window.selectedSpatialFileName = null;
            e.target.classList.remove('spatial-filter-active');
            document.querySelectorAll('.tree-node-header').forEach(header => {
                header.classList.remove('active');
            });
        }
    }

    window.applyFiltersAndRender();
});

// =======================
// EXPORT CSV
// =======================

document.getElementById('exportBtn').addEventListener('click', () => {
    const state = window.ViewerState;
    const columns = window.currentColumns || [];
    const rows = [[
        i18n.t('viewer.csv.file'), i18n.t('viewer.csv.guid'), i18n.t('viewer.csv.entity'),
        i18n.t('viewer.csv.name'), i18n.t('viewer.csv.layer'),
        ...columns.map(col => `${col.psetName} ${col.propName}`)
    ]];

    for (const item of state.filteredData) {
        const row = [item.fileName, item.guid, item.entity, item.name, item.layer || '-'];
        for (const col of columns) {
            const val = item.propertySets[col.psetName]?.[col.propName] || '';
            row.push(val);
        }
        rows.push(row);
    }

    IfcTableValues.downloadCsv(rows, 'ifc-multi-export.csv');
});

const view3dSelectionBtn = document.getElementById('view3dSelectionBtn');
if (view3dSelectionBtn) {
    view3dSelectionBtn.addEventListener('click', (e) => {
        window.sendSelectionToViewer(e.currentTarget);
    });
}

// =======================
// STORAGE INTEGRATION
// =======================

let storageDB = null;
const selectedStorageFiles = new Set();
let expandedStorageFolders = new Set(['root']);
let storageMetadata = null;
let storageInitPromise = null;

storageInitPromise = (async function() {
    try {
        storageDB = await initStorageDB();
        await loadStorageMetadata();
        return true;
    } catch (e) {
        return false;
    }
})();

async function loadStorageMetadata() {
    // Folder backend mode: synthesize storageMetadata from BIMStorage folder tree
    if (window.BIMStorage && window.BIMStorage.backend && window.BIMStorage.backend.kind === 'localFolder') {
        const tree = window.BIMStorage.backend.getFolderTree('ifc');
        if (!tree) { storageMetadata = null; return; }
        const folders = {};
        const files = {};
        function walk(node, parentId, folderId) {
            const folder = {
                id: folderId,
                name: node.name || 'root',
                parentId: parentId,
                files: node.files.map(f => f.path),
                children: node.subfolders.map(sub => sub.path || sub.name)
            };
            folders[folderId] = folder;
            for (const f of node.files) {
                files[f.path] = {
                    id: f.path,
                    name: f.name,
                    size: f.size,
                    folder: folderId,
                    uploadDate: null
                };
            }
            for (const sub of node.subfolders) {
                walk(sub, folderId, sub.path || sub.name);
            }
        }
        walk(tree, null, 'root');
        storageMetadata = { folders, files };
        return;
    }

    try {
        const transaction = storageDB.transaction(['storage'], 'readonly');
        const store = transaction.objectStore('storage');
        const request = store.get('ifc_files');

        return new Promise((resolve, reject) => {
            request.onsuccess = () => {
                const fullData = request.result?.value;

                if (!fullData) {
                    storageMetadata = null;
                    resolve();
                    return;
                }

                storageMetadata = {
                    folders: fullData.folders,
                    files: {}
                };

                for (const fileId in fullData.files) {
                    const file = fullData.files[fileId];
                    storageMetadata.files[fileId] = {
                        id: file.id,
                        name: file.name,
                        size: file.size,
                        folder: file.folder,
                        uploadDate: file.uploadDate
                    };
                }
                resolve();
            };

            request.onerror = () => {
                storageMetadata = null;
                reject(request.error);
            };
        });
    } catch (e) {
        storageMetadata = null;
    }
}

document.getElementById('loadFromStorageBtn').addEventListener('click', async () => {
    const btn = document.getElementById('loadFromStorageBtn');
    const originalText = btn.textContent;

    btn.disabled = true;
    btn.textContent = '⏳ ' + i18n.t('viewer.loading');

    try {
        if (storageInitPromise) {
            await storageInitPromise;
        }

        const isFolderMode = window.BIMStorage && window.BIMStorage.backend && window.BIMStorage.backend.kind === 'localFolder';
        if (!isFolderMode && !storageDB) {
            ErrorHandler.error(i18n.t('viewer.storageNotInit'));
            return;
        }

        if (!storageMetadata) {
            await loadStorageMetadata();
        }

        selectedStorageFiles.clear();
        expandedStorageFolders = new Set(['root']);
        renderStorageTree();
        document.getElementById('storagePickerModal').classList.add('active');
    } finally {
        btn.disabled = false;
        btn.textContent = originalText;
    }
});

function closeStoragePickerModal() {
    document.getElementById('storagePickerModal').classList.remove('active');
}

function toggleStorageFolder(folderId) {
    if (expandedStorageFolders.has(folderId)) {
        expandedStorageFolders.delete(folderId);
    } else {
        expandedStorageFolders.add(folderId);
    }
    renderStorageTree();
}

function selectAllFilesInFolder(folderId) {
    if (!storageMetadata) {
        return;
    }

    const folder = storageMetadata.folders[folderId];
    if (!folder) {
        return;
    }

    const allFiles = getAllFilesInFolder(folderId);
    const allSelected = allFiles.every(fileId => selectedStorageFiles.has(fileId));

    if (allSelected) {
        allFiles.forEach(fileId => selectedStorageFiles.delete(fileId));
    } else {
        allFiles.forEach(fileId => selectedStorageFiles.add(fileId));
    }

    renderStorageTree();
}

function getAllFilesInFolder(folderId) {
    if (!storageMetadata) {
        return [];
    }

    const folder = storageMetadata.folders[folderId];
    if (!folder) {
        return [];
    }

    let files = [...folder.files];

    if (folder.children) {
        folder.children.forEach(childId => {
            files = files.concat(getAllFilesInFolder(childId));
        });
    }

    return files;
}

function handleStorageTreeClick(event) {
    const actionEl = event.target.closest('[data-action]');
    if (!actionEl) {
        return;
    }
    // closest() returns the innermost match, so a checkbox click resolves to the
    // checkbox (not its wrapping row) — exactly one action fires per click.
    switch (actionEl.dataset.action) {
        case 'toggle-folder':
            toggleStorageFolder(actionEl.dataset.folderId);
            break;
        case 'select-all-folder':
            event.preventDefault();
            selectAllFilesInFolder(actionEl.dataset.folderId);
            break;
        case 'toggle-file':
            event.preventDefault();
            toggleStorageFileSelection(actionEl.dataset.fileId);
            break;
    }
}

function renderStorageTree() {
    const tree = document.getElementById('storageFileTree');
    if (tree && !tree.dataset.delegated) {
        tree.addEventListener('click', handleStorageTreeClick);
        tree.dataset.delegated = '1';
    }
    try {
        if (!storageMetadata || !storageMetadata.files || Object.keys(storageMetadata.files).length === 0) {
            tree.innerHTML = `<p class="storage-empty-message">${i18n.t('viewer.noIfcInStorage')}</p>`;
            return;
        }

        const html = renderStorageFolderRecursive('root', 0);
        tree.innerHTML = html;
        updateSelectedFilesCount();
    } catch (e) {
        tree.innerHTML = `<p class="storage-error-message">${i18n.t('viewer.storageDisplayError')}</p>`;
    }
}

function renderStorageFolderRecursive(folderId, level) {
    const folder = storageMetadata.folders[folderId];
    if (!folder) {
        return '';
    }

    const isExpanded = expandedStorageFolders.has(folderId);
    const hasChildren = (folder.children && folder.children.length > 0) || (folder.files && folder.files.length > 0);
    const arrow = hasChildren ? (isExpanded ? '▼' : '▶') : '';

    let html = '';

    if (folderId !== 'root') {
        const allFolderFiles = getAllFilesInFolder(folderId);
        const allFolderSelected = allFolderFiles.length > 0 && allFolderFiles.every(fileId => selectedStorageFiles.has(fileId));

        const folderIdAttr = window.escapeHtml(folderId);
        html += `
            <div class="storage-folder-wrapper">
                <div class="storage-folder-header" style="margin-left: ${level * 20}px;">
                    <span data-action="toggle-folder" data-folder-id="${folderIdAttr}" class="storage-folder-arrow">${arrow}</span>
                    <input type="checkbox" ${allFolderSelected ? 'checked' : ''} data-action="select-all-folder" data-folder-id="${folderIdAttr}" class="storage-folder-checkbox" title="${i18n.t('viewer.selectAllInFolder')}">
                    <span data-action="toggle-folder" data-folder-id="${folderIdAttr}" class="storage-folder-name">
                        📁 ${window.escapeHtml(folder.name)}
                        ${allFolderFiles.length > 0 ? `<span class="storage-folder-count">(${allFolderFiles.length} ${i18n.t('viewer.files')})</span>` : ''}
                    </span>
                </div>
        `;
    }

    if (isExpanded) {
        if (folder.children && folder.children.length > 0) {
            const sortedChildren = folder.children
                .map(id => storageMetadata.folders[id])
                .filter(f => f)
                .sort((a, b) => a.name.localeCompare(b.name));

            sortedChildren.forEach(childFolder => {
                html += renderStorageFolderRecursive(childFolder.id, level + 1);
            });
        }

        if (folder.files && folder.files.length > 0) {
            const files = folder.files
                .map(id => storageMetadata.files[id])
                .filter(f => f)
                .sort((a, b) => a.name.localeCompare(b.name));

            files.forEach(file => {
                const isSelected = selectedStorageFiles.has(file.id);
                const sizeKB = (file.size / 1024).toFixed(1);
                const fileIdAttr = window.escapeHtml(file.id);
                html += `
                    <div class="storage-file-item ${isSelected ? 'selected' : ''}"
                         data-action="toggle-file" data-file-id="${fileIdAttr}"
                         style="margin-left: ${(level + 1) * 20}px;">
                        <input type="checkbox" ${isSelected ? 'checked' : ''} data-action="toggle-file" data-file-id="${fileIdAttr}" class="storage-file-checkbox">
                        <span class="storage-file-name">📄 ${window.escapeHtml(file.name)}</span>
                        <span class="storage-file-size">${sizeKB} KB</span>
                    </div>
                `;
            });
        }
    }

    if (folderId !== 'root') {
        html += '</div>';
    }

    return html;
}

function toggleStorageFileSelection(fileId) {
    if (selectedStorageFiles.has(fileId)) {
        selectedStorageFiles.delete(fileId);
    } else {
        selectedStorageFiles.add(fileId);
    }
    renderStorageTree();
}

function updateSelectedFilesCount() {
    document.getElementById('selectedFilesCount').textContent = selectedStorageFiles.size;
}

async function loadSelectedFilesFromStorage() {
    if (selectedStorageFiles.size === 0) {
        ErrorHandler.warning(i18n.t('viewer.selectAtLeastOne'));
        return;
    }

    const files = [...selectedStorageFiles].map(id => storageMetadata?.files?.[id]).filter(Boolean);
    closeStoragePickerModal();
    if (await openIfcFromStorage(files)) {
        selectedStorageFiles.clear();
    }
}

/** Opens stored files in the table, true when all of them were opened. */
async function openIfcFromStorage(files) {
    const loading = document.getElementById('loading');
    loading.classList.add('show');
    window.updateProgress(0, `${i18n.t('viewer.loadingFromStorage')} (0/${files.length})`);
    try {
        await window.BIMStorage.init();
        for (const [i, { id, name }] of files.entries()) {
            await window.openStoredIfc(id, name, i + 1, files.length);
        }
        window.combineData();
        window.updateUI();
        window.dispatchEvent(new CustomEvent('ifc:fileSelected'));
        return true;
    } catch (e) {
        console.warn('Loading from the storage failed:', e);
        ErrorHandler.error(i18n.t('viewer.storageLoadError'));
        return false;
    } finally {
        loading.classList.remove('show');
    }
}

window.closeStoragePickerModal = closeStoragePickerModal;
window.toggleStorageFolder = toggleStorageFolder;
window.selectAllFilesInFolder = selectAllFilesInFolder;
window.toggleStorageFileSelection = toggleStorageFileSelection;
window.loadSelectedFilesFromStorage = loadSelectedFilesFromStorage;
window.openIfcFromStorage = openIfcFromStorage;

// =======================
// SPATIAL TREE
// =======================

let currentTreeFileIndex = 0;
let spatialTreeOpen = false;

function toggleSpatialTree() {
    spatialTreeOpen = !spatialTreeOpen;
    const panel = document.getElementById('spatialTreePanel');
    const overlay = document.getElementById('spatialTreeOverlay');

    if (spatialTreeOpen) {
        panel.classList.add('open');
        overlay.classList.add('visible');
        renderSpatialTree();
    } else {
        panel.classList.remove('open');
        overlay.classList.remove('visible');
    }
}

function closeSpatialTree() {
    if (spatialTreeOpen) {
        toggleSpatialTree();
    }
}

function getEntityIcon(type) {
    const icons = {
        'IFCPROJECT': '🏗️',
        'IFCSITE': '🌍',
        'IFCBUILDING': '🏢',
        'IFCBUILDINGSTOREY': '📐',
        'IFCSPACE': '📦',
        'IFCWALL': '🧱',
        'IFCDOOR': '🚪',
        'IFCWINDOW': '🪟',
        'IFCSLAB': '⬜',
        'IFCBEAM': '━',
        'IFCCOLUMN': '⊥',
        'IFCROOF': '⌂',
        'IFCSTAIR': '🪜',
        'IFCRAILING': '🛤️',
        'IFCFURNISHINGELEMENT': '🪑',
        'IFCMEMBER': '═',
        'IFCPLATE': '▭',
        'IFCCOVERING': '▦',
        'IFCFLOWSEGMENT': '🔧',
        'IFCFLOWTERMINAL': '💧',
        'IFCFLOWFITTING': '🔩',
        'IFCROAD': '🛣️',
        'IFCRAILWAY': '🚂',
        'IFCBRIDGE': '🌉',
        'IFCALIGNMENT': '↗️'
    };
    return icons[type] || '📦';
}

function countChildren(node) {
    if (!node.children || node.children.length === 0) {
        return 0;
    }
    let count = node.children.length;
    for (const child of node.children) {
        count += countChildren(child);
    }
    return count;
}

function renderTreeNode(node, depth = 0) {
    const hasChildren = node.children && node.children.length > 0;
    const childCount = hasChildren ? countChildren(node) : 0;

    const typeName = node.type.replace('IFC', '');
    let displayLabel = typeName;
    if (node.name && node.name !== '-') {
        displayLabel = `${typeName} (${node.name})`;
    }

    let html = `
        <div class="tree-node" data-node-id="${node.id}" data-type="${node.type}">
            <div class="tree-node-header" onclick="handleTreeNodeClick('${node.id}', '${node.type}', event)">
                <span class="tree-node-toggle ${hasChildren ? 'collapsed' : 'leaf'}" onclick="event.stopPropagation(); toggleTreeNode('${node.id}')"></span>
                <span class="tree-node-icon">${getEntityIcon(node.type)}</span>
                <span class="tree-node-label">${window.escapeHtml(displayLabel)}</span>
                ${childCount > 0 ? `<span class="tree-node-count">${childCount}</span>` : ''}
            </div>
    `;

    if (hasChildren) {
        html += `<div class="tree-node-children" id="children-${node.id}">`;
        for (const child of node.children) {
            html += renderTreeNode(child, depth + 1);
        }
        html += '</div>';
    }

    html += '</div>';
    return html;
}

function handleTreeNodeClick(nodeId, nodeType, event) {
    const state = window.ViewerState;

    document.querySelectorAll('.tree-node-header').forEach(header => {
        header.classList.remove('active');
    });

    const nodeDiv = document.querySelector(`[data-node-id="${nodeId}"]`);
    if (nodeDiv) {
        const header = nodeDiv.querySelector('.tree-node-header');
        if (header) {
            header.classList.add('active');
        }
    }

    function getAllChildIds(node) {
        let ids = [node.id];
        if (node.children) {
            node.children.forEach(child => {
                ids = ids.concat(getAllChildIds(child));
            });
        }
        return ids;
    }

    function findNodeById(nodes, targetId) {
        for (const node of nodes) {
            if (node.id === targetId) {
                return node;
            }
            if (node.children) {
                const found = findNodeById(node.children, targetId);
                if (found) {
                    return found;
                }
            }
        }
        return null;
    }

    const currentFile = state.loadedFiles[currentTreeFileIndex];
    if (!currentFile || !currentFile.spatialTree) {
        return;
    }

    const clickedNode = findNodeById(currentFile.spatialTree, nodeId);
    if (!clickedNode) {
        return;
    }

    const allIds = getAllChildIds(clickedNode);

    window.selectedSpatialIds = new Set(allIds);
    window.selectedSpatialFileName = currentFile.fileName;

    const typeName = clickedNode.type.replace('IFC', '');
    let displayName = typeName;
    if (clickedNode.name && clickedNode.name !== '-') {
        displayName = `${typeName} (${clickedNode.name})`;
    }

    const searchInput = document.getElementById('searchInput');
    if (searchInput) {
        searchInput.value = `🌳 ${displayName}`;
        searchInput.classList.add('spatial-filter-active');
    }

    window.applyFiltersAndRender();
}

function toggleTreeNode(nodeId) {
    const childrenDiv = document.getElementById(`children-${nodeId}`);
    const nodeDiv = document.querySelector(`[data-node-id="${nodeId}"]`);

    if (!childrenDiv || !nodeDiv) {
        return;
    }

    const toggle = nodeDiv.querySelector('.tree-node-toggle');
    const isExpanded = childrenDiv.classList.contains('expanded');

    if (isExpanded) {
        childrenDiv.classList.remove('expanded');
        toggle.classList.remove('expanded');
        toggle.classList.add('collapsed');
    } else {
        childrenDiv.classList.add('expanded');
        toggle.classList.remove('collapsed');
        toggle.classList.add('expanded');
    }
}

function renderSpatialTree() {
    const state = window.ViewerState;
    const content = document.getElementById('spatialTreeContent');

    if (state.loadedFiles.length === 0) {
        content.innerHTML = `<div class="spatial-tree-info">${i18n.t('viewer.loadIfcForStructure')}</div>`;
        return;
    }

    const currentFile = state.loadedFiles[currentTreeFileIndex];

    if (!currentFile || !currentFile.spatialTree || currentFile.spatialTree.length === 0) {
        content.innerHTML = `<div class="spatial-tree-info">${i18n.t('viewer.noSpatialStructure')}</div>`;
        return;
    }

    let html = '';
    if (state.loadedFiles.length > 1) {
        html += `
            <div class="tree-file-selector">
                <label>${i18n.t('viewer.fileLabel')} (${state.loadedFiles.length}):</label>
                <select id="treeSpatialFileSelect" onchange="changeSpatialTreeFile(this.value)">
        `;
        state.loadedFiles.forEach((file, index) => {
            const treeSize = file.spatialTree?.length ? countChildren(file.spatialTree[0]) : 0;
            html += `<option value="${index}" ${index === currentTreeFileIndex ? 'selected' : ''}>${window.escapeHtml(file.fileName)} (${treeSize} ${i18n.t('viewer.entities2')})</option>`;
        });
        html += `
                </select>
            </div>
        `;
    } else {
        const treeSize = currentFile.spatialTree?.length ? countChildren(currentFile.spatialTree[0]) : 0;
        html += `
            <div class="tree-file-selector" style="border-bottom: 2px solid #e9ecef; padding-bottom: 10px; margin-bottom: 10px;">
                <label style="font-size: 0.9em; color: #6c757d;">📄 ${window.escapeHtml(currentFile.fileName)}</label>
                <div style="font-size: 0.85em; color: #6c757d; margin-top: 5px;">${treeSize} ${i18n.t('viewer.entitiesInStructure')}</div>
            </div>
        `;
    }

    html += `
        <div style="display: flex; gap: 5px; margin-bottom: 10px;">
            <button class="btn btn-secondary" style="flex: 1; padding: 6px 10px; font-size: 0.85em;" onclick="expandAllTreeNodes()">▼ ${i18n.t('viewer.expandAll')}</button>
            <button class="btn btn-secondary" style="flex: 1; padding: 6px 10px; font-size: 0.85em;" onclick="collapseAllTreeNodes()">▶ ${i18n.t('viewer.collapseAll')}</button>
        </div>
    `;

    for (const rootNode of currentFile.spatialTree) {
        html += renderTreeNode(rootNode);
    }

    content.innerHTML = html;
}

function changeSpatialTreeFile(fileIndex) {
    currentTreeFileIndex = parseInt(fileIndex);
    renderSpatialTree();
}

function expandAllTreeNodes() {
    document.querySelectorAll('.tree-node-children').forEach(div => {
        div.classList.add('expanded');
    });
    document.querySelectorAll('.tree-node-toggle:not(.leaf)').forEach(toggle => {
        toggle.classList.remove('collapsed');
        toggle.classList.add('expanded');
    });
}

function collapseAllTreeNodes() {
    document.querySelectorAll('.tree-node-children').forEach(div => {
        div.classList.remove('expanded');
    });
    document.querySelectorAll('.tree-node-toggle:not(.leaf)').forEach(toggle => {
        toggle.classList.remove('expanded');
        toggle.classList.add('collapsed');
    });
}

window.toggleSpatialTree = toggleSpatialTree;
window.closeSpatialTree = closeSpatialTree;
window.handleTreeNodeClick = handleTreeNodeClick;
window.toggleTreeNode = toggleTreeNode;
window.changeSpatialTreeFile = changeSpatialTreeFile;
window.expandAllTreeNodes = expandAllTreeNodes;
window.collapseAllTreeNodes = collapseAllTreeNodes;

// =======================
// INITIALIZATION
// =======================

function initSpatialTreeListeners() {
    const toggleBtn = document.getElementById('toggleSpatialTreeBtn');
    const closeBtn = document.getElementById('closeSpatialTreeBtn');
    const overlay = document.getElementById('spatialTreeOverlay');
    const panel = document.getElementById('spatialTreePanel');

    if (panel) {
        panel.classList.remove('open');
    }
    if (overlay) {
        overlay.classList.remove('visible');
    }

    spatialTreeOpen = false;

    if (toggleBtn) {
        toggleBtn.addEventListener('click', toggleSpatialTree);
    }
    if (closeBtn) {
        closeBtn.addEventListener('click', closeSpatialTree);
    }
    if (overlay) {
        overlay.addEventListener('click', closeSpatialTree);
    }
}

// Initialize IFC cache
window.initIFCCache().catch(() => {});

// Initialize listeners
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
        initSpatialTreeListeners();
    });
} else {
    initSpatialTreeListeners();
}

// Language change handler
window.addEventListener('languageChanged', () => {
    const state = window.ViewerState;
    if (state.allData.length > 0) {
        window.updateUI();
    }
});

window.addEventListener('beforeunload', (e) => {
    if (window.tableEditing?.()?.hasUnsaved()) {
        e.preventDefault();
    }
});

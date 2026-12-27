/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2025 Michal Marvan */
/* ===========================================
   BIM CHECKER - STORAGE MODULE
   IndexedDB operations for file storage
   =========================================== */

// =======================
// INDEXEDDB WRAPPER
// =======================
const PROJECT_DATABASE = window.BIMDatabaseRegistry?.get('projectStorage')
    || { name: 'bim_checker_storage', version: 1 };

class IndexedDBStorage {
    constructor(dbName) {
        this.dbName = dbName;
        this.db = null;
    }

    async init() {
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(this.dbName, PROJECT_DATABASE.version);

            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
                this.db = request.result;
                resolve();
            };

            request.onupgradeneeded = (event) => {
                const db = event.target.result;
                if (!db.objectStoreNames.contains('storage')) {
                    db.createObjectStore('storage', { keyPath: 'key' });
                }
            };
        });
    }

    async get(key) {
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction(['storage'], 'readonly');
            const store = transaction.objectStore('storage');
            const request = store.get(key);

            request.onsuccess = () => resolve(request.result?.value);
            request.onerror = () => reject(request.error);
        });
    }

    async set(key, value) {
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction(['storage'], 'readwrite');
            const store = transaction.objectStore('storage');
            const request = store.put({ key, value });

            request.onsuccess = () => resolve();
            request.onerror = () => reject(request.error);
        });
    }

    async delete(key) {
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction(['storage'], 'readwrite');
            const store = transaction.objectStore('storage');
            const request = store.delete(key);

            request.onsuccess = () => resolve();
            request.onerror = () => reject(request.error);
        });
    }
}

// =======================
// STORAGE MANAGER
// =======================
class StorageManager {
    constructor(storageKey) {
        this.storageKey = storageKey;
        this.idb = new IndexedDBStorage('bim_checker_storage');
        this.data = null;
        this.metadata = null; // Lightweight cache without file contents
        this.ready = false;
    }

    async init() {
        await this.idb.init();
        await this.loadMetadata(); // Load metadata first (fast!)
        this.ready = true;
    }

    async load() {
        const stored = await this.idb.get(this.storageKey);
        if (stored) {
            this.data = stored;
            // Mirror the repair in loadMetadata so subsequent save() persists
            // a clean structure.
            for (const folderId in this.data.folders) {
                const f = this.data.folders[folderId];
                if (Array.isArray(f.files)) {
                    const seen = new Set();
                    f.files = f.files.filter(id => {
                        if (seen.has(id)) return false;
                        seen.add(id);
                        return !!this.data.files[id];
                    });
                }
            }
        } else {
            this.data = {
                folders: {
                    root: {
                        id: 'root',
                        name: t('storage.rootFolder'),
                        parent: null,
                        children: [],
                        files: [],
                        expanded: true
                    }
                },
                files: {}
            };
        }
    }

    async loadMetadata() {
        const stored = await this.idb.get(this.storageKey);
        if (stored) {
            // Create lightweight copy without file contents
            this.metadata = {
                folders: stored.folders,
                files: {}
            };

            // Repair any past corruption: dedupe folder.files and prune ids that
            // don't exist in stored.files (orphans). Runs once per page load.
            for (const folderId in this.metadata.folders) {
                const f = this.metadata.folders[folderId];
                if (Array.isArray(f.files)) {
                    const seen = new Set();
                    f.files = f.files.filter(id => {
                        if (seen.has(id)) return false;
                        seen.add(id);
                        return !!stored.files[id];
                    });
                }
            }

            // Copy only metadata (no content)
            for (const fileId in stored.files) {
                const file = stored.files[fileId];
                this.metadata.files[fileId] = {
                    id: file.id,
                    name: file.name,
                    size: file.size,
                    folder: file.folder,
                    uploadDate: file.uploadDate
                    // content NOT included!
                };
            }

            // Load expanded states from localStorage (instant!)
            this.loadExpandedStates();
        } else {
            this.metadata = {
                folders: {
                    root: {
                        id: 'root',
                        name: t('storage.rootFolder'),
                        parent: null,
                        children: [],
                        files: [],
                        expanded: true
                    }
                },
                files: {}
            };
        }
    }

    async save() {
        try {
            await this.idb.set(this.storageKey, this.data);
            // Metadata is already updated in-memory by operations (addFile, deleteFile, etc.)
            // No need to reload from IndexedDB - significantly faster!
            return true;
        } catch (e) {
            console.error('Error saving storage:', e);
            ErrorHandler.error(t('msg.storageError'));
            return false;
        }
    }

    // Folder operations
    async createFolder(name, parentId = 'root') {
        // Load full data if not loaded
        if (!this.data) {
            await this.load();
        }

        const id = 'folder_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
        this.data.folders[id] = {
            id,
            name,
            parent: parentId,
            children: [],
            files: [],
            expanded: true  // Auto-expand new folders
        };
        this.data.folders[parentId].children.push(id);

        // Update metadata only if it's a different object than data.folders
        // (they share the same reference when loaded from IndexedDB)
        if (this.metadata.folders !== this.data.folders) {
            this.metadata.folders[id] = { ...this.data.folders[id] };
            this.metadata.folders[parentId].children.push(id);
        }

        // Save to IndexedDB asynchronously without blocking
        await this.save().catch(err => console.error('Failed to save folder:', err));

        return id;  // Return immediately for instant UI update
    }

    async renameFolder(folderId, newName) {
        if (!this.data) {
            await this.load();
        }

        if (this.data.folders[folderId]) {
            // Update both data and metadata synchronously
            this.data.folders[folderId].name = newName;
            if (this.metadata.folders[folderId]) {
                this.metadata.folders[folderId].name = newName;
            }

            // Save asynchronously without blocking
            await this.save().catch(err => console.error('Failed to save rename:', err));
            return true;
        }
        return false;
    }

    async deleteFolder(folderId, skipSave = false) {
        if (folderId === 'root') {
            return false;
        }
        if (!this.data) {
            await this.load();
        }

        const folder = this.data.folders[folderId];
        if (!folder) {
            return false;
        }

        // Delete all files in folder (synchronously update both data and metadata)
        folder.files.forEach(fileId => {
            delete this.data.files[fileId];
            delete this.metadata.files[fileId];
        });

        // Recursively delete child folders (with skipSave to avoid multiple saves)
        folder.children.forEach(childId => this.deleteFolder(childId, true));

        // Remove from parent (synchronously update both data and metadata)
        const parent = this.data.folders[folder.parent];
        if (parent) {
            parent.children = parent.children.filter(id => id !== folderId);
            // Update metadata parent too
            if (this.metadata.folders[folder.parent]) {
                this.metadata.folders[folder.parent].children =
                    this.metadata.folders[folder.parent].children.filter(id => id !== folderId);
            }
        }

        delete this.data.folders[folderId];
        delete this.metadata.folders[folderId];

        // Only save once at the top level (not during recursion)
        if (!skipSave) {
            await this.save().catch(err => console.error('Failed to save delete:', err));
        }

        return true;
    }

    // File operations
    async addFile(file, folderId = 'root') {
        if (!this.data) {
            await this.load();
        }

        // Verify target folder exists
        if (!this.data.folders[folderId]) {
            console.error(`Target folder ${folderId} not found, using root`);
            folderId = 'root';
        }

        const id = 'file_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);

        // Content first: a file that could not be written must not appear in the list.
        await this.idb.set(`${this.storageKey}_file_${id}`, IFCText.storable(await Compression.compress(file.content)));

        // Store metadata only (NO content in data structure!)
        const fileMetadata = {
            id,
            name: file.name,
            size: file.size,
            folder: folderId,
            uploadDate: new Date().toISOString()
        };

        // Update data structure
        this.data.files[id] = fileMetadata;
        if (!this.data.folders[folderId].files.includes(id)) {
            this.data.folders[folderId].files.push(id);
        }

        // Update metadata structure (separate objects from different IDB loads)
        this.metadata.files[id] = { ...fileMetadata };
        if (this.metadata.folders[folderId] && !this.metadata.folders[folderId].files.includes(id)) {
            this.metadata.folders[folderId].files.push(id);
        }

        // Save structure asynchronously without blocking (super fast now - no file content!)
        await this.save().catch(err => console.error('Failed to save file metadata:', err));
        return id;
    }

    async deleteFile(fileId) {
        if (!this.data) {
            await this.load();
        }

        const file = this.data.files[fileId];
        if (!file) {
            return false;
        }

        // Synchronously update both data and metadata
        const folder = this.data.folders[file.folder];
        if (folder) {
            folder.files = folder.files.filter(id => id !== fileId);
            if (this.metadata.folders[file.folder]) {
                this.metadata.folders[file.folder].files = this.metadata.folders[file.folder].files.filter(id => id !== fileId);
            }
        }

        delete this.data.files[fileId];
        delete this.metadata.files[fileId];

        // Delete file content from IndexedDB
        const contentKey = `${this.storageKey}_file_${fileId}`;
        this.idb.delete(contentKey).catch(err =>
            console.error('Failed to delete file content:', err)
        );

        // Save structure asynchronously without blocking
        await this.save().catch(err => console.error('Failed to save file deletion:', err));
        return true;
    }

    async moveFile(fileId, targetFolderId) {
        if (!this.data) {
            await this.load();
        }

        const file = this.data.files[fileId];
        if (!file || !this.data.folders[targetFolderId]) {
            return false;
        }

        // Remove from old folder
        const oldFolder = this.data.folders[file.folder];
        if (oldFolder) {
            oldFolder.files = oldFolder.files.filter(id => id !== fileId);
            // Only update metadata if different reference
            if (this.metadata.folders !== this.data.folders && this.metadata.folders[file.folder]) {
                this.metadata.folders[file.folder].files = this.metadata.folders[file.folder].files.filter(id => id !== fileId);
            }
        }

        // Add to new folder (guard against duplicate ids in case the file is
        // already in the target folder for any reason — race, double-call, prior
        // corrupted state). addFile uses the same pattern.
        file.folder = targetFolderId;
        if (!this.data.folders[targetFolderId].files.includes(fileId)) {
            this.data.folders[targetFolderId].files.push(fileId);
        }
        if (this.metadata.folders !== this.data.folders
            && this.metadata.folders[targetFolderId]
            && !this.metadata.folders[targetFolderId].files.includes(fileId)) {
            this.metadata.folders[targetFolderId].files.push(fileId);
        }
        if (this.metadata.files !== this.data.files && this.metadata.files[fileId]) {
            this.metadata.files[fileId].folder = targetFolderId;
        }

        // Save asynchronously without blocking (instant drag-and-drop feedback)
        await this.save().catch(err => console.error('Failed to save file move:', err));
        return true;
    }

    async toggleFolder(folderId) {
        // Toggle in metadata only (fast - no save to IndexedDB!)
        if (this.metadata.folders[folderId]) {
            this.metadata.folders[folderId].expanded = !this.metadata.folders[folderId].expanded;

            // Save expanded states to localStorage (instant!)
            this.saveExpandedStates();
        }
    }

    saveExpandedStates() {
        // Save only expanded states to localStorage (very fast!)
        const expandedStates = {};
        for (const folderId in this.metadata.folders) {
            expandedStates[folderId] = this.metadata.folders[folderId].expanded;
        }
        localStorage.setItem(`${this.storageKey}_expanded`, JSON.stringify(expandedStates));
    }

    loadExpandedStates() {
        // Load expanded states from localStorage
        try {
            const saved = localStorage.getItem(`${this.storageKey}_expanded`);
            if (saved) {
                const expandedStates = JSON.parse(saved);
                for (const folderId in expandedStates) {
                    if (this.metadata.folders[folderId]) {
                        this.metadata.folders[folderId].expanded = expandedStates[folderId];
                    }
                }
            }
        } catch (e) {
            console.error('Failed to load expanded states:', e);
        }
    }

    async getFileContent(fileId) {
        // Load file content from separate IndexedDB entry, decompress transparently
        const contentKey = `${this.storageKey}_file_${fileId}`;
        const stored = await this.idb.get(contentKey);
        if (stored === null || stored === undefined) return null;
        return await Compression.decompress(stored);
    }

    async getFileBytes(fileId) {
        // Same as getFileContent but never builds a JS string (>512 MiB safe)
        const contentKey = `${this.storageKey}_file_${fileId}`;
        const stored = await this.idb.get(contentKey);
        if (stored === null || stored === undefined) {
            return null;
        }
        return await Compression.decompressToBytes(stored);
    }

    async getFileSource(fileId) {
        return await Compression.decompressToSource(await this.idb.get(`${this.storageKey}_file_${fileId}`));
    }

    async getFileWithContent(fileId) {
        // Get metadata from data structure
        const metadata = this.data?.files[fileId] || this.metadata?.files[fileId];
        if (!metadata) {
            return null;
        }

        // Load content separately
        const content = await this.getFileContent(fileId);

        // Return combined object (like old format, but loaded on-demand)
        return {
            ...metadata,
            content
        };
    }

    getStats() {
        // Use metadata for stats (faster, no file contents needed)
        const fileCount = Object.keys(this.metadata.files).length;
        const totalSize = Object.values(this.metadata.files).reduce((sum, file) => sum + file.size, 0);
        return { fileCount, totalSize };
    }
}

// Initialize storage DB helper for pages that need direct access
async function initStorageDB() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(PROJECT_DATABASE.name, PROJECT_DATABASE.version);

        request.onerror = () => reject(request.error);
        request.onsuccess = () => resolve(request.result);

        request.onupgradeneeded = (event) => {
            const db = event.target.result;
            if (!db.objectStoreNames.contains('storage')) {
                db.createObjectStore('storage', { keyPath: 'key' });
            }
        };
    });
}

// =======================
// STORAGE BACKEND ABSTRACTION
// =======================

class IndexedDBStorageBackend {
    constructor() {
        this.kind = 'indexedDB';
        this._ifcStorage = null;
        this._idsStorage = null;
        this.initialized = false;
    }

    isReadOnly() {
        return false;
    }

    _storageFor(type) {
        return type === 'ifc' ? this._ifcStorage : this._idsStorage;
    }

    async init() {
        if (this.initialized) {
            return true;
        }

        this._ifcStorage = new StorageManager('ifc_files');
        this._idsStorage = new StorageManager('ids_files');

        await this._ifcStorage.init();
        await this._idsStorage.init();

        this.initialized = true;
        return true;
    }

    async saveFile(type, file, folderId = 'root', options = {}) {
        if (!this.initialized) {
            await this.init();
        }

        const storage = this._storageFor(type);

        // Default UI behavior remains overwrite-by-name. Multi-model workflows
        // can explicitly preserve revisions with the same file name.
        if (!options.allowDuplicate) {
            const existingFiles = (await this.getFiles(type)).filter(item => item.name === file.name);
            for (const existingFile of existingFiles) {
                await storage.deleteFile(existingFile.id);
            }
        }

        return await storage.addFile(file, folderId);
    }

    async getFiles(type) {
        if (!this.initialized) {
            await this.init();
        }

        const storage = this._storageFor(type);
        if (!storage.data) {
            await storage.load();
        }

        return Object.values(storage.data.files);
    }

    async getFile(type, name) {
        const files = await this.getFiles(type);
        return files.find(f => f.name === name) || null;
    }

    async getFileByName(type, name) {
        return await this.getFile(type, name);
    }

    async getFileContent(type, fileId) {
        if (!this.initialized) {
            await this.init();
        }

        const storage = this._storageFor(type);
        return await storage.getFileContent(fileId);
    }

    async getFileBytes(type, fileId) {
        if (!this.initialized) {
            await this.init();
        }

        const storage = this._storageFor(type);
        return await storage.getFileBytes(fileId);
    }

    async getFileSource(type, fileId) {
        if (!this.initialized) {
            await this.init();
        }
        return await this._storageFor(type).getFileSource(fileId);
    }

    async getFileWithContent(type, nameOrId) {
        if (!this.initialized) {
            await this.init();
        }

        const storage = this._storageFor(type);

        // If it's a name, find the file ID first
        let fileId = nameOrId;
        if (typeof nameOrId === 'string' && !nameOrId.startsWith('file_')) {
            const file = await this.getFile(type, nameOrId);
            if (!file) {
                return null;
            }
            fileId = file.id;
        }

        return await storage.getFileWithContent(fileId);
    }

    async deleteFile(type, nameOrId) {
        if (!this.initialized) {
            await this.init();
        }

        const storage = this._storageFor(type);

        // If it's a name, find the file ID first
        if (typeof nameOrId === 'string' && !nameOrId.startsWith('file_')) {
            const file = await this.getFile(type, nameOrId);
            if (!file) {
                return false;
            }
            nameOrId = file.id;
        }

        return await storage.deleteFile(nameOrId);
    }

    async clearFiles(type) {
        if (!this.initialized) {
            await this.init();
        }

        const storage = this._storageFor(type);
        if (!storage.data) {
            await storage.load();
        }

        // Delete all files
        const fileIds = Object.keys(storage.data.files);
        for (const fileId of fileIds) {
            await storage.deleteFile(fileId);
        }

        return true;
    }

    getStats(type) {
        if (!this.initialized) {
            return { fileCount: 0, totalSize: 0 };
        }

        const storage = this._storageFor(type);
        return storage.getStats();
    }

    async listFolders(type) {
        if (!this.initialized) {
            await this.init();
        }

        const storage = this._storageFor(type);
        if (!storage.metadata) {
            await storage.loadMetadata();
        }

        return storage.metadata.folders;
    }

    async createFolder(type, name, parentId = 'root') {
        if (!this.initialized) {
            await this.init();
        }

        const storage = this._storageFor(type);
        return await storage.createFolder(name, parentId);
    }

    async renameFolder(type, folderId, newName) {
        if (!this.initialized) {
            await this.init();
        }

        const storage = this._storageFor(type);
        return await storage.renameFolder(folderId, newName);
    }

    async deleteFolder(type, folderId) {
        if (!this.initialized) {
            await this.init();
        }

        const storage = this._storageFor(type);
        return await storage.deleteFolder(folderId);
    }

    async moveFile(type, fileId, targetFolderId) {
        if (!this.initialized) {
            await this.init();
        }

        const storage = this._storageFor(type);
        return await storage.moveFile(fileId, targetFolderId);
    }
}

// Module-level singleton for the IndexedDB backend
const _indexedDBBackend = new IndexedDBStorageBackend();

// Active backend (mutable — can be swapped via setBackend)
let _activeBackend = _indexedDBBackend;

// =======================
// GLOBAL BIMStorage API
// =======================
window.BIMStorage = {
    // Backend slot — read-only reference to active backend
    get backend() {
        return _activeBackend;
    },

    // Always-available reference to the IndexedDB backend
    get indexedDBBackend() {
        return _indexedDBBackend;
    },

    // Legacy direct storage references (backward compat)
    get ifcStorage() {
        return _indexedDBBackend._ifcStorage;
    },

    get idsStorage() {
        return _indexedDBBackend._idsStorage;
    },

    get initialized() {
        return _activeBackend.initialized;
    },

    setBackend(backend) {
        _activeBackend = backend;
        document.dispatchEvent(new CustomEvent('storage:backendChanged', { detail: { backend } }));
    },

    async init() {
        return await _activeBackend.init();
    },

    async saveFile(type, file, folderId = 'root', options = {}) {
        return await _activeBackend.saveFile(type, file, folderId, options);
    },

    // Fire-and-forget persistence for files brought in via drag-drop / file picker.
    // Silently no-ops in read-only backends (e.g., LocalFolder rejects saveFile).
    // Use this whenever a page accepts a file outside the homepage Storage UI so the
    // AI tools and storage cards can find it later.
    persistDropped(type, file, content) {
        if (!_activeBackend) return;
        _activeBackend.saveFile(type, { name: file.name, size: file.size, content }).catch(err => {
            console.warn('[BIMStorage.persistDropped] failed:', type, file.name, err && err.message || err);
        });
    },

    async getFiles(type) {
        return await _activeBackend.getFiles(type);
    },

    async getFile(type, name) {
        return await _activeBackend.getFile(type, name);
    },

    async getFileByName(type, name) {
        return await _activeBackend.getFileByName(type, name);
    },

    async getFileContent(type, fileId) {
        return await _activeBackend.getFileContent(type, fileId);
    },

    /** Raw bytes (Uint8Array|ArrayBuffer) — no string round trip, for huge IFC. */
    async getFileBytes(type, fileId) {
        if (typeof _activeBackend.getFileBytes === 'function') {
            return await _activeBackend.getFileBytes(type, fileId);
        }
        const content = await _activeBackend.getFileContent(type, fileId);
        return typeof content === 'string' ? new TextEncoder().encode(content) : content;
    },

    /** Text, or a Blob when it is too long for a string; both are read by IFCText. */
    async getFileSource(type, fileId) {
        if (typeof _activeBackend.getFileSource === 'function') {
            return await _activeBackend.getFileSource(type, fileId);
        }
        const content = await _activeBackend.getFileContent(type, fileId);
        return typeof content === 'string' ? content : await IFCText.fromBlob(new Blob([content]));
    },

    async getFileWithContent(type, nameOrId) {
        return await _activeBackend.getFileWithContent(type, nameOrId);
    },

    async deleteFile(type, nameOrId) {
        return await _activeBackend.deleteFile(type, nameOrId);
    },

    async clearFiles(type) {
        return await _activeBackend.clearFiles(type);
    },

    getStats(type) {
        return _activeBackend.getStats(type);
    },

    async listFolders(type) {
        return await _activeBackend.listFolders(type);
    },

    async createFolder(type, name, parentId = 'root') {
        return await _activeBackend.createFolder(type, name, parentId);
    },

    async renameFolder(type, folderId, newName) {
        return await _activeBackend.renameFolder(type, folderId, newName);
    },

    async deleteFolder(type, folderId) {
        return await _activeBackend.deleteFolder(type, folderId);
    },

    async moveFile(type, fileId, targetFolderId) {
        return await _activeBackend.moveFile(type, fileId, targetFolderId);
    }
};
window.BIMServices?.register('storage', window.BIMStorage, { local: true, version: 1 });

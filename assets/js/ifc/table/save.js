/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
/** Writes the edits of the table into the IFC they belong to. */
window.IfcTableSave = (function() {
    'use strict';

    // Browsers drop downloads that start at the same moment.
    const BETWEEN_DOWNLOADS = 400;

    function download(content, fileName) {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([content], { type: 'application/ifc' }));
        link.download = `${fileName.replace(/\.[^.]*$/, '')}_modified.ifc`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 60000);
        return link.download;
    }

    /** Back to the connected folder; the user chooses between the same file and a copy. */
    async function toFolder(content, { fileName, fileId }) {
        const path = String(fileId);
        const result = await window.BIMSaveFile.save({
            type: 'ifc', path, name: fileName, content, folderPath: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
        });
        if (result.ok) {
            window.BIMStorageCardFolderStates?.refresh?.();
            return { name: result.finalName ?? result.finalPath ?? fileName };
        }
        return /^user_cancelled/.test(result.reason) ? { cancelled: true } : { error: result.message || result.reason };
    }

    const inFolder = file => window.BIMStorage?.backend?.kind === 'localFolder' && !/^(memory:|file_)/.test(String(file.fileId ?? 'memory:'));

    /**
     * @param {object} file   one of ViewerState.loadedFiles
     * @param {Array} edits   IfcEditStore.ofFile
     * @returns {Promise<{file: object, name?: string, cancelled?: boolean, error?: string, skipped: Array, retyped: Array}>}
     */
    async function saveFile(file, edits) {
        const none = { file, skipped: [], retyped: [] };
        try {
            const original = await window.getIFCContent(file.fileName, file.fileId);
            if (!original) {
                return { ...none, error: i18n.t('viewer.originalNotAvailable') };
            }
            const bytes = IFCText.isBlob(original) ? new Uint8Array(await original.arrayBuffer()) : original;
            const { content, skipped, retyped } = window.IfcExport.applyChanges(bytes, edits);
            const saved = inFolder(file) ? await toFolder(content, file) : { name: download(content, file.fileName) };
            return { file, skipped, retyped, ...saved };
        } catch (error) {
            console.error('[ifc-table] saving failed:', error);
            return { ...none, error: error.message === 'ENDSEC' ? i18n.t('viewer.endSecNotFound') : error.message };
        }
    }

    /** One after another: large files would not fit into memory together. */
    async function saveFiles(files, editsOf) {
        const results = [];
        for (const file of files) {
            if (results.length > 0) {
                await new Promise(resolve => setTimeout(resolve, BETWEEN_DOWNLOADS));
            }
            results.push(await saveFile(file, editsOf(file)));
        }
        return results;
    }

    return Object.freeze({ saveFiles });
})();

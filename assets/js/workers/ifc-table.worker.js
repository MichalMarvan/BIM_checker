/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
/**
 * Reads one IFC for the table away from the page.
 *   incoming: { content: string|Uint8Array|Blob }
 *   reply:    { packed } (BIMPreparedFiles.packTable) or { error }
 */
self.window = self;
self.i18n = { t: key => key };
importScripts('../common/property-set-index.js', '../common/ifc-text.js', '../common/prepared-files.js', '../ifc/viewer-parser.js');

self.onmessage = async event => {
    try {
        self.postMessage({ packed: self.BIMPreparedFiles.packTable(await self.readIfcTable(event.data.content)) });
    } catch (error) {
        self.postMessage({ error: error.message || String(error) });
    }
};

/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2025 Michal Marvan */
/**
 * IFC parser worker. Single message type: PARSE.
 * Delegates to IFCParserCore.parseIFCContent for actual work.
 *
 * Pool dispatcher (WorkerPool) wraps each task in a taskId envelope:
 *   incoming: { taskId, type: 'PARSE', data: { content, fileName, skipGeometry, classes } } (classes: ValidationEngine.selectedClasses)
 *   reply:    { taskId, type: 'PARSE_DONE', data: entities[] }
 *   error:    { taskId, error: 'message' }
 */
importScripts('../common/property-set-index.js');
importScripts('../common/ifc-text.js');
importScripts('../common/ifc-parser-core.js');
importScripts('../common/regex-cache.js');
importScripts('../common/validation-engine.js');

self.onmessage = function(e) {
    const { taskId, type, data } = e.data;
    if (type !== 'PARSE') return;

    try {
        const { content, fileName, skipGeometry, classes } = data;
        const selects = classes ? name => self.ValidationEngine.mayBeSelected(name, classes) : null;
        const entities = self.IFCParserCore.parseIFCContent(content, fileName, { skipGeometry, selects });
        self.postMessage({ taskId, type: 'PARSE_DONE', data: entities });
    } catch (err) {
        self.postMessage({ taskId, error: err.message || String(err) });
    }
};

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
// BCF 2.1 files (zip): issues with viewpoints and pictures.

import { VERSION_FILE, VIEWPOINT_FILE, readTopic, writeTopic } from './bcf.js';

const PICTURE = /^data:image\/(png|jpeg);base64,(.+)$/;
const loadZip = async () => (await import('../vendor/optional/jszip.js')).default;

/** @returns {Promise<Blob>} */
export async function writeBcf(issues) {
    const zip = new (await loadZip())();
    zip.file('bcf.version', VERSION_FILE);
    for (const issue of issues) {
        const [, type, picture] = PICTURE.exec(issue.snapshot || '') || [];
        const snapshotFile = picture ? `snapshot.${type === 'png' ? 'png' : 'jpg'}` : null;
        const { markup, viewpoint } = writeTopic({ ...issue, snapshotFile });
        const folder = zip.folder(issue.guid);
        folder.file('markup.bcf', markup);
        if (viewpoint) {
            folder.file(VIEWPOINT_FILE, viewpoint);
        }
        if (picture) {
            folder.file(snapshotFile, picture, { base64: true });
        }
    }
    return zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
}

/** @returns {Promise<object[]>} issues in the shape writeBcf() takes */
export async function readBcf(file) {
    const zip = await (await loadZip()).loadAsync(file);
    const issues = [];
    for (const name of Object.keys(zip.files).filter(path => path.endsWith('markup.bcf'))) {
        const folder = name.slice(0, -'markup.bcf'.length);
        const views = {};
        for (const path of Object.keys(zip.files)) {
            if (path.startsWith(folder) && path.endsWith('.bcfv')) {
                views[path.slice(folder.length)] = await zip.files[path].async('string');
            }
        }
        const topic = readTopic(await zip.files[name].async('string'), path => views[path] || null);
        if (!topic) {
            continue;
        }
        const { snapshotFile, ...issue } = topic;
        const picture = snapshotFile && zip.files[folder + snapshotFile];
        if (picture && /\.(png|jpe?g)$/i.test(snapshotFile)) {
            issue.snapshot = `data:image/${/png$/i.test(snapshotFile) ? 'png' : 'jpeg'};base64,${await picture.async('base64')}`;
        }
        issues.push(issue);
    }
    return issues;
}

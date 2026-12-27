// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
// Issues: storage in the browser and their numbered pins in the scene.

import { sceneFrame } from './bcf.js';
import { issueDelete, issuePut, issuesAll } from './ifc-engine/state/viewer-state-store.js';

export { issueDelete, issuePut, issuesAll };

export const STATUSES = ['Open', 'In Review', 'Resolved', 'Closed'];
export const STATUS_COLORS = { Open: 0xdc2626, 'In Review': 0xd97706, Resolved: 0x16a34a, Closed: 0x6b7280 };

/** Draws the pins of issues that belong to the loaded models. */
export async function showIssuePins(engine) {
    const issues = await issuesAll();
    const frame = sceneFrame(engine);
    const loaded = new Set(engine.getModels().map(model => model.name));
    engine.clearPins();
    issues.forEach((issue, i) => {
        if (frame && issue.pin && issue.models?.some(name => loaded.has(name))) {
            engine.addPin({ id: issue.guid, label: String(i + 1), color: STATUS_COLORS[issue.status] ?? STATUS_COLORS.Open, point: frame.pointToScene(issue.pin) });
        }
    });
}

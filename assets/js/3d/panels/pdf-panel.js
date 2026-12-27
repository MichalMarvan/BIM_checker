// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
//
// PDF report from the current view, issues, measurements and saved views.

import { tr } from '../i18n.js';
import { issuesAll } from '../issues.js';
import { buildReport } from '../pdf-report.js';
import { viewsAll } from '../ifc-engine/state/viewer-state-store.js';
import { message, scenePicture } from './panel-kit.js';

const PARTS = ['scene', 'models', 'issues', 'measurements', 'views'];
const DECIMALS = 2;

export default class PdfPanel {
    constructor({ engine, host, titleEl }) {
        this.engine = engine;
        this.host = host;
        titleEl.textContent = tr('viewer3d.tool.pdf');
    }

    async mount() {
        this.content = {
            models: this.engine.getModels(),
            issues: await issuesAll(),
            measurements: this.engine.getMeasurements(),
            views: await viewsAll()
        };
        const count = part => this.content[part]?.length;
        this.host.innerHTML = `
            <div class="v3d-panel__field">
                <label>${tr('viewer3d.report.title')}</label>
                <input class="v3d-panel__input" data-role="title" maxlength="120" value="${tr('viewer3d.report.defaultTitle')}">
            </div>
            <div class="v3d-panel__section">
                <h4>${tr('viewer3d.report.content')}</h4>
                ${PARTS.map(part => `
                    <label class="v3d-panel__toggle"><input type="checkbox" data-part="${part}"${count(part) === 0 ? ' disabled' : ' checked'}>
                        ${tr(`viewer3d.report.${part}`)}${count(part) === undefined ? '' : ` (${count(part)})`}</label>`).join('')}
            </div>
            <button type="button" class="v3d-panel__btn v3d-panel__btn--primary v3d-panel__btn--block" data-act="make">⇣ ${tr('viewer3d.report.make')}</button>
            <div data-role="note"></div>`;
        this.host.querySelector('[data-act="make"]').addEventListener('click', event => this._make(event.currentTarget));
    }

    destroy() {}

    async _make(button) {
        const note = this.host.querySelector('[data-role="note"]');
        const title = this.host.querySelector('[data-role="title"]').value.trim() || tr('viewer3d.report.defaultTitle');
        const parts = [...this.host.querySelectorAll('[data-part]:checked')].map(box => box.dataset.part);
        button.disabled = true;
        note.innerHTML = message('ok', tr('viewer3d.report.working'));
        try {
            const sections = [];
            for (const part of parts) {
                sections.push({ heading: tr(`viewer3d.report.${part}`), blocks: await this._blocks(part) });
            }
            (await buildReport(title, sections)).save(`${title.replace(/[\\/:*?"<>|]+/g, '-')}.pdf`);
            note.innerHTML = message('ok', tr('viewer3d.report.done'));
        } catch (error) {
            console.warn('[pdf]', error);
            note.innerHTML = message('err', tr('viewer3d.report.failed', { error: error.message }));
        } finally {
            button.disabled = false;
        }
    }

    async _blocks(part) {
        const { models, issues, measurements, views } = this.content;
        const known = (key, value) => (tr(key) === key ? value : tr(key));
        if (part === 'scene') {
            return [{ image: await scenePicture(this.engine) }];
        }
        if (part === 'models') {
            const drawn = modelId => this.engine.search({ modelId, drawn: true, limit: Number.MAX_SAFE_INTEGER }).length;
            return models.map(model => ({ text: model.name, note: tr('viewer3d.kit.elements', { count: drawn(model.modelId) }) }));
        }
        if (part === 'issues') {
            return issues.map((issue, i) => ({
                text: `${i + 1}. ${issue.title}${issue.description ? `\n${issue.description}` : ''}`,
                note: [
                    [known(`viewer3d.issues.status.${issue.status}`, issue.status), known(`viewer3d.issues.priority.${issue.priority}`, issue.priority), issue.assignee, issue.author].filter(Boolean).join(' · '),
                    ...(issue.comments || []).map(comment => `${comment.author || '–'}: ${comment.text}`)
                ].join('\n'),
                image: issue.snapshot
            }));
        }
        if (part === 'measurements') {
            return measurements.map(({ type, value, unit, label }) => {
                const name = tr(`viewer3d.measure.mode.${type}`);
                const amount = Number.isFinite(value) ? `: ${value.toLocaleString(document.documentElement.lang || undefined, { maximumFractionDigits: DECIMALS })} ${unit || ''}` : '';
                return { text: `${label ? `${label} – ` : ''}${name}${amount}` };
            });
        }
        return views.map(view => ({ text: view.name, image: view.thumbnail }));
    }
}

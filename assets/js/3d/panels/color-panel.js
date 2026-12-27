// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
//
// Colours elements by type, storey or any property. The legend selects the elements of a group.

import { tr } from '../i18n.js';
import { emptyState, escapeHtml, groupBy, message, nextFrame, pick, swatch } from './panel-kit.js';

// The colours stay in the scene after the panel is closed, so the next opening shows the legend again.
let applied = null;

export default class ColorPanel {
    constructor({ engine, host, titleEl }) {
        this.engine = engine;
        this.host = host;
        titleEl.textContent = tr('viewer3d.tool.color');
    }

    async mount() {
        this.host.innerHTML = emptyState('⏳', tr('viewer3d.common.loading'));
        await nextFrame();
        const models = this.engine.getModels();
        if (!models.length) {
            this.host.innerHTML = emptyState('🎨', tr('viewer3d.status.loadFirst'));
            return;
        }
        const psets = groupBy(this.engine.getAvailableProperties(undefined, { drawn: true }), property => property.pset);
        const option = (value, label) => `<option value="${escapeHtml(JSON.stringify(value))}">${escapeHtml(label)}</option>`;
        this.host.innerHTML = `
            <div class="v3d-panel__section">
                <div class="v3d-panel__field">
                    <label>${tr('viewer3d.color.by')}</label>
                    <select class="v3d-panel__select" data-role="prop">
                        <option value="">${tr('viewer3d.color.choose')}</option>
                        ${option({ by: 'type' }, tr('viewer3d.color.type'))}
                        ${option({ by: 'storey' }, tr('viewer3d.color.storey'))}
                        ${models.length > 1 ? option({ by: 'model' }, tr('viewer3d.color.model')) : ''}
                        ${[...psets].map(([pset, properties]) => `<optgroup label="${escapeHtml(pset)}">${properties.map(({ property }) => option({ pset, property }, property)).join('')}</optgroup>`).join('')}
                    </select>
                </div>
                <button type="button" class="v3d-panel__btn v3d-panel__btn--sm" data-act="clear">↺ ${tr('viewer3d.color.restore')}</button>
            </div>
            <div data-role="legend"></div>`;
        this.select = this.host.querySelector('[data-role="prop"]');
        this.select.addEventListener('change', () => this._apply());
        this.host.querySelector('[data-act="clear"]').addEventListener('click', () => {
            this.engine.clearHighlights();
            applied = null;
            this.select.value = '';
            this._legend([]);
        });
        this.host.querySelector('[data-role="legend"]').addEventListener('click', event => {
            const row = event.target.closest('[data-group]');
            if (row) {
                pick(this.engine, this.groups[Number(row.dataset.group)].items);
            }
        });
        if (applied?.engine === this.engine && this.engine.getHighlightedIds().length) {
            this.select.value = applied.choice;
            this._legend(applied.groups);
        }
    }

    destroy() {}

    _apply() {
        if (!this.select.value) {
            return;
        }
        const groups = this.engine.colorBy(JSON.parse(this.select.value));
        applied = { engine: this.engine, choice: this.select.value, groups };
        this._legend(groups);
    }

    _legend(groups) {
        this.groups = groups;
        const number = value => value.toLocaleString(document.documentElement.lang || undefined, { maximumFractionDigits: 2 });
        const label = group => (group.empty ? tr('viewer3d.color.noValue') : group.label ?? `${number(group.from)} – ${number(group.to)}`);
        const onlyEmpty = groups.length === 1 && groups[0].empty;
        this.host.querySelector('[data-role="legend"]').innerHTML = !groups.length ? '' : `
            ${onlyEmpty ? message('warn', tr('viewer3d.color.nobody')) : ''}
            <p class="v3d-panel__hint">${tr('viewer3d.color.legendHint')}</p>
            ${groups.map((group, i) => `
                <button type="button" class="v3d-row" data-group="${i}"${group.items.length ? '' : ' disabled'}>
                    ${swatch(group.color)}
                    <span class="v3d-row__title">${escapeHtml(label(group))}</span>
                    <span class="v3d-row__count">${group.items.length}</span>
                </button>`).join('')}`;
    }
}

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
//
// Export for map applications (3D Tiles): a ZIP with the model and its place on Earth.

import { tr } from '../i18n.js';
import { download, emptyState, escapeHtml, message, nextFrame } from './panel-kit.js';

const FIELDS = [['lat', 6, -90, 90], ['lon', 6, -180, 180], ['h', 2, -500, 9000], ['rotation', 2, -360, 360]];

export default class ThreeTilesPanel {
    constructor({ engine, host, titleEl }) {
        this.engine = engine;
        this.host = host;
        titleEl.textContent = tr('viewer3d.tool.threeTiles');
    }

    async mount() {
        const models = this.engine.getModels();
        if (!models.length) {
            this.host.innerHTML = emptyState('🌍', tr('viewer3d.status.loadFirst'));
            return;
        }
        this.host.innerHTML = `
            <p class="v3d-panel__hint">${tr('viewer3d.tiles.intro')}</p>
            <div class="v3d-panel__section">
                ${models.map(model => `<label class="v3d-panel__toggle"><input type="checkbox" data-model="${escapeHtml(model.modelId)}" checked> ${escapeHtml(model.name)}</label>`).join('')}
            </div>
            <h4>${tr('viewer3d.tiles.place')}</h4>
            <div data-role="source"></div>
            ${FIELDS.map(([name, , min, max]) => `<div class="v3d-panel__field"><label>${tr(`viewer3d.tiles.${name}`)}</label><input class="v3d-panel__input" type="number" step="any" min="${min}" max="${max}" data-role="${name}"></div>`).join('')}
            <p class="v3d-panel__hint">${tr('viewer3d.tiles.height')}</p>
            <button type="button" class="v3d-panel__btn v3d-panel__btn--primary v3d-panel__btn--block" data-act="export">⇣ ${tr('viewer3d.tiles.export')}</button>
            <div data-role="status"></div>`;
        this.host.querySelector('[data-act="export"]').addEventListener('click', () => this._export());
        this.host.addEventListener('change', event => event.target.dataset.model && this._fill());
        await this._fill();
    }

    destroy() {}

    _part(role) {
        return this.host.querySelector(`[data-role="${role}"]`);
    }

    _chosen() {
        return [...this.host.querySelectorAll('[data-model]:checked')].map(input => input.dataset.model);
    }

    async _fill() {
        const chosen = this._chosen();
        const place = chosen.length ? await this.engine.placementOf(chosen) : {};
        if (!this._part('source')) {
            return;
        }
        const known = place.lat !== undefined;
        this._part('source').innerHTML = message(known && place.source !== 'site' ? 'ok' : 'warn', tr(`viewer3d.tiles.source.${!known ? 'none' : place.source === 'site' ? 'site' : 'map'}`));
        for (const [name, digits] of FIELDS) {
            this._part(name).value = known ? Number(place[name].toFixed(digits)) : name === 'lat' || name === 'lon' ? '' : 0;
        }
    }

    async _export() {
        const status = this._part('status');
        const modelIds = this._chosen();
        const inputs = FIELDS.map(([name]) => this._part(name));
        if (!modelIds.length || inputs.some(input => input.value === '' || !input.checkValidity())) {
            status.innerHTML = message('warn', tr(modelIds.length ? 'viewer3d.tiles.fillPlace' : 'viewer3d.tiles.chooseModel'));
            return;
        }
        const button = this.host.querySelector('[data-act="export"]');
        button.disabled = true;
        status.innerHTML = message('ok', tr('viewer3d.tiles.working'));
        await nextFrame();
        try {
            const position = Object.fromEntries(FIELDS.map(([name], i) => [name, Number(inputs[i].value)]));
            const { zipBlob } = await this.engine.exportThreeDTiles({ modelIds, position });
            download(zipBlob, `${this.engine.getModels().find(model => model.modelId === modelIds[0]).name.replace(/\.ifc$/i, '')}-3dtiles.zip`);
            status.innerHTML = message('ok', tr('viewer3d.tiles.done'));
        } catch (error) {
            console.warn('[3d-tiles]', error);
            status.innerHTML = message('err', tr('viewer3d.tiles.failed', { error: error.message }));
        } finally {
            button.disabled = false;
        }
    }
}

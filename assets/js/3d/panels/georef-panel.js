// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
//
// Where the models lie and coordinates of a clicked point.

import { tr } from '../i18n.js';
import { emptyState, escapeHtml, message, pickPoint } from './panel-kit.js';

const number = (value, digits = 3) => Number(value).toLocaleString(document.documentElement.lang || undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });
const mapLink = ({ lat, lon }) => `https://www.openstreetmap.org/?mlat=${lat.toFixed(6)}&mlon=${lon.toFixed(6)}#map=18/${lat.toFixed(6)}/${lon.toFixed(6)}`;

export default class GeorefPanel {
    constructor({ engine, host, titleEl }) {
        this.engine = engine;
        this.host = host;
        titleEl.textContent = tr('viewer3d.tool.georef');
    }

    async mount() {
        const models = this.engine.getModels();
        if (!models.length) {
            this.host.innerHTML = emptyState('🌍', tr('viewer3d.status.loadFirst'));
            return;
        }
        this.host.addEventListener('click', event => this._copy(event));
        const places = await Promise.all(models.map(({ modelId }) => this.engine.placementOf([modelId])));
        this.host.innerHTML = `
            <div class="v3d-panel__section" data-role="point"><p>${tr('viewer3d.georef.click')}</p></div>
            <hr class="v3d-panel__divider">
            ${models.map((model, i) => `
                <div class="v3d-panel__section">
                    <h4>${escapeHtml(model.name)}</h4>
                    ${this._model(places[i], this.engine.getCoords(model.modelId) || {})}
                </div>`).join('')}`;
        this.stopPicking = pickPoint(this.engine, point => point && this._point(point));
    }

    destroy() {
        this.stopPicking?.();
    }

    _model(place, coords) {
        const conversion = place.source === 'map' && coords.mapConversion;
        return `
            ${message(place.source === null || place.source === 'site' ? 'warn' : 'ok', tr(`viewer3d.georef.source.${place.source || 'none'}`))}
            ${place.map ? this._map(place) : ''}
            ${place.lat === undefined ? '' : this._earth(place)}
            ${conversion ? `
                <details><summary>${tr('viewer3d.georef.details')}</summary>
                    ${this._row('Eastings', number(conversion.eastings))}
                    ${this._row('Northings', number(conversion.northings))}
                    ${this._row('OrthogonalHeight', number(conversion.orthogonalHeight || 0))}
                    ${this._row(tr('viewer3d.georef.rotation'), `${number(conversion.rotationDeg || 0, 4)}°`)}
                    ${this._row('Scale', String(conversion.scale))}
                </details>` : ''}`;
    }

    _row(name, value) {
        return `<div class="v3d-panel__kv"><span>${escapeHtml(name)}</span><b>${escapeHtml(value)}</b></div>`;
    }

    _copyRow(name, shown, copied) {
        return `
            <div class="v3d-panel__item">
                <span class="v3d-panel__item-main"><small>${escapeHtml(name)}</small><br><b>${escapeHtml(shown)}</b></span>
                <button type="button" class="v3d-panel__item-btn" data-copy="${escapeHtml(copied)}" title="${tr('viewer3d.georef.copy')}" aria-label="${tr('viewer3d.georef.copy')}">⧉</button>
            </div>`;
    }

    _map({ map, crs }) {
        const system = crs === 'EPSG:5514' ? 'S-JTSK (EPSG:5514)' : crs || tr('viewer3d.georef.unknownSystem');
        return this._copyRow(`${system} · ${tr('viewer3d.georef.enh')}`, map.map(value => number(value)).join(' ; '), map.map(value => value.toFixed(3)).join('; '));
    }

    _earth(place) {
        const text = `${place.lat.toFixed(6)}, ${place.lon.toFixed(6)}`;
        return `${this._copyRow(tr('viewer3d.georef.gps'), text, text)}
            <a class="v3d-panel__btn v3d-panel__btn--sm" href="${mapLink(place)}" target="_blank" rel="noopener noreferrer">🗺 ${tr('viewer3d.georef.openMap')}</a>`;
    }

    async _point(point) {
        const place = await this.engine.locate(point);
        const box = this.host.querySelector('[data-role="point"]');
        if (box) {
            box.innerHTML = `
                <h4>${tr('viewer3d.georef.point')}</h4>
                ${place.source === 'shape' ? '' : this._copyRow(tr('viewer3d.georef.inModel'), place.ifc.map(value => number(value)).join(' ; '), place.ifc.map(value => value.toFixed(3)).join('; '))}
                ${place.map ? this._map(place) : ''}
                ${place.lat === undefined ? '' : this._earth(place)}
                <p class="v3d-panel__hint">${tr('viewer3d.georef.next')}</p>`;
        }
    }

    async _copy(event) {
        const button = event.target.closest('[data-copy]');
        if (button) {
            await navigator.clipboard.writeText(button.dataset.copy);
            button.textContent = '✓';
        }
    }
}

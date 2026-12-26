// Alignment — LandXML import, list, section-at-station.

import { buildMultiSectionDxf } from './dxf-export.js';
import { formatStation } from '../ifc-engine/viewer/station-section-visuals.js';
import { tr } from '../i18n.js';

export default class AlignmentPanel {
    constructor({ engine, host, titleEl }) {
        this.engine = engine;
        this.host = host;
        this.swapXY = true;
        this.busy = false;
        this.msg = null;          // { type: 'ok'|'warn'|'err', text }
        this.warnings = [];       // { key, params } from the last import
        this._suggestSwap = null; // pending swapXY suggestion: { ids, suggested } or null
        this._lastXmlText = null; // raw XML of last LandXML import (for re-import)
        this._batchExporting = false; // guard against concurrent batch DXF export
        this._hidden = new Set(); // alignment ids switched off
        titleEl.textContent = tr('viewer3d.alignment.title');
    }

    mount() {
        this._render();
    }

    _render() {
        const list = this.engine.getAlignments?.() || [];
        this.host.innerHTML = `
      <div class="v3d-panel__section">
        <h4>${tr('viewer3d.alignment.import')}</h4>
        <div class="v3d-panel__row">
          <label class="v3d-panel__btn v3d-panel__btn--sm">
            ⇡ LandXML
            <input type="file" accept=".xml,.landxml" hidden data-act="upload" ${this.busy ? 'disabled' : ''}>
          </label>
          <button class="v3d-panel__btn v3d-panel__btn--sm" data-act="from-ifc" ${this.busy ? 'disabled' : ''}>${tr('viewer3d.alignment.fromIfc')}</button>
        </div>
        <label class="v3d-panel__toggle">
          <input type="checkbox" data-role="swap" ${this.swapXY ? 'checked' : ''}> ${tr('viewer3d.alignment.swap')}
        </label>
        ${this.busy ? `<div class="v3d-panel__progress" data-role="prog"><span></span></div><p class="v3d-panel__hint">${tr('viewer3d.alignment.loading')}</p>` : ''}
      </div>
      ${this.msg ? `<div class="v3d-panel__msg v3d-panel__msg--${this.msg.type}">${escapeHtml(this.msg.text)}</div>` : ''}
      ${this._warningsHtml()}
      <div class="v3d-panel__section">
        <h4>${tr('viewer3d.alignment.list')} (${list.length})</h4>
        ${list.length === 0 ? `
          <div class="v3d-panel__empty">
            <div class="v3d-panel__empty-icon">🛤️</div>
            <p>${tr('viewer3d.alignment.empty')}</p>
          </div>` : list.map(a => `
          <div class="v3d-panel__item">
            <div class="v3d-panel__item-main">
              <div class="v3d-panel__item-title">${escapeHtml(a.name || tr('viewer3d.alignment.unnamed'))}</div>
              <div class="v3d-panel__item-sub">${(a.length || 0).toFixed(0)} m · ${tr('viewer3d.alignment.elements', { n: a.elementCount ?? '?' })} · ${a.hasProfile ? tr('viewer3d.alignment.withProfile') : tr('viewer3d.alignment.withoutProfile')}</div>
            </div>
            <button class="v3d-panel__item-btn" data-act="zoom" data-id="${a.id}" title="${tr('viewer3d.alignment.zoom')}">🔍</button>
            <button class="v3d-panel__item-btn" data-act="vis" data-id="${a.id}" title="${tr('viewer3d.common.toggle')}">${this._hidden.has(a.id) ? '🙈' : '👁'}</button>
            <button class="v3d-panel__item-btn" data-act="section" data-id="${a.id}" title="${tr('viewer3d.alignment.sectionAt')}">✂</button>
            <button class="v3d-panel__item-btn v3d-panel__item-btn--danger" data-act="rm" data-id="${a.id}" title="${tr('viewer3d.common.remove')}">✕</button>
          </div>`).join('')}
        ${list.length > 0 ? `<button class="v3d-panel__btn v3d-panel__btn--sm v3d-panel__btn--danger" data-act="clear">✕ ${tr('viewer3d.common.deleteAll')}</button>` : ''}
      </div>
      <div data-role="section-controls"></div>
    `;

        this.host.querySelector('[data-act="upload"]').addEventListener('change', (e) => this._upload(e.target.files[0]));
        this.host.querySelector('[data-act="from-ifc"]').addEventListener('click', () => this._fromIfc());
        this.host.querySelector('[data-role="swap"]').addEventListener('change', (e) => {
            this.swapXY = e.target.checked;
        });
        this.host.querySelector('[data-act="swap-reimport"]')?.addEventListener('click', () => this._reimportSwapped());
        this.host.querySelector('[data-act="clear"]')?.addEventListener('click', () => {
            if (!confirm(tr('viewer3d.alignment.confirmClear'))) {
                return;
            }
            this.engine.clearAlignments?.();
            this._hidden.clear();
            this.msg = null;
            this.warnings = [];
            this._suggestSwap = null;
            this._render();
        });
        this.host.querySelectorAll('[data-act="zoom"]').forEach(b => b.addEventListener('click', () => this.engine.focusAlignment?.(b.dataset.id)));
        this.host.querySelectorAll('[data-act="vis"]').forEach(b => b.addEventListener('click', () => {
            const id = b.dataset.id;
            const show = this._hidden.has(id);
            this.engine.setAlignmentVisible?.(id, show);
            if (show) {
                this._hidden.delete(id);
            } else {
                this._hidden.add(id);
            }
            b.textContent = show ? '👁' : '🙈';
        }));
        this.host.querySelectorAll('[data-act="rm"]').forEach(b => b.addEventListener('click', () => {
            this.engine.removeAlignment?.(b.dataset.id);
            this._hidden.delete(b.dataset.id);
            this.msg = null;
            this.warnings = [];
            this._suggestSwap = null;
            this._render();
        }));
        this.host.querySelectorAll('[data-act="section"]').forEach(b => b.addEventListener('click', () => this._sectionControls(b.dataset.id)));

        if (this.busy) {
            this._startPulse();
        }
    }

    async _upload(file) {
        if (!file) {
            return;
        }
        if (typeof this.engine.loadAlignment !== 'function') {
            this.msg = { type: 'warn', text: tr('viewer3d.alignment.noImport') };
            this._render();
            return;
        }
        this.busy = true;
        this.msg = null;
        this.warnings = [];
        this._suggestSwap = null;
        this._render();
        let newIds = [];
        try {
            const xml = await file.text();
            this._lastXmlText = xml;
            newIds = this._applyImport(xml, this.swapXY, tr('viewer3d.alignment.imported', { name: file.name }));
        } catch (e) {
            console.error(e);
            this.msg = { type: 'err', text: tr('viewer3d.common.importFailed', { error: errorText(e) }) };
        }
        this._stopPulse();
        this.busy = false;
        this._render();
        if (newIds.length > 0) {
            this.engine.focusAlignment?.(newIds[0]);
        }
    }

    // Shared import path for initial upload and swapXY re-import.
    _applyImport(xml, swapXY, okPrefix) {
        const res = this.engine.loadAlignment(xml, { swapXY });
        const ids = Array.isArray(res) ? res : (res?.ids || []);
        const warnings = Array.isArray(res) ? [] : (res?.warnings || []);
        const meta = Array.isArray(res) ? {} : (res?.meta || {});
        this.warnings = Array.isArray(warnings) ? warnings.slice() : [];
        this.msg = { type: 'ok', text: `✓ ${okPrefix} (${tr('viewer3d.alignment.count', { n: ids.length })}).` };
        if (typeof meta.suggestSwapXY === 'boolean' && meta.suggestSwapXY !== swapXY) {
            this._suggestSwap = { ids: ids.slice(), suggested: meta.suggestSwapXY };
        } else {
            this._suggestSwap = null;
        }
        return ids;
    }

    _reimportSwapped() {
        if (!this._suggestSwap || this._lastXmlText === null || this._lastXmlText === undefined) {
            return;
        }
        const { ids, suggested } = this._suggestSwap;
        const prevSwapXY = this.swapXY;
        for (const id of ids) {
            this.engine.removeAlignment?.(id);
        }
        for (const id of ids) {
            this._hidden.delete(id);
        }
        this.swapXY = suggested;
        this.warnings = [];
        this._suggestSwap = null;
        try {
            this._applyImport(this._lastXmlText, this.swapXY, tr('viewer3d.alignment.reloaded'));
        } catch (e) {
            console.error(e);
            // Rollback: obnovit původní swap a znovu naimportovat odebrané osy.
            this.swapXY = prevSwapXY;
            try {
                this._applyImport(this._lastXmlText, prevSwapXY, tr('viewer3d.alignment.restored'));
            } catch (e2) {
                console.error(e2);
            }
            this.msg = { type: 'err', text: tr('viewer3d.alignment.reloadFailed', { error: errorText(e) }) };
        }
        this._render();
    }

    _fromIfc() {
        const found = this.engine.findIfcAlignments?.() || [];
        if (found.length === 0) {
            this.msg = { type: 'warn', text: tr('viewer3d.alignment.noneInIfc') };
            this._render();
            return;
        }
        let ok = 0, failed = 0;
        let firstId = null;
        for (const a of found) {
            try {
                const id = this.engine.loadAlignmentFromIfc?.(a.modelId, a.expressId);
                if (id) {
                    if (firstId === null) {
                        firstId = id;
                    } ok++;
                } else {
                    failed++;
                }
            } catch (e) {
                console.warn(e); failed++;
            }
        }
        this.msg = failed === 0
            ? { type: 'ok', text: tr('viewer3d.alignment.loadedIfc', { n: ok }) }
            : { type: 'warn', text: tr('viewer3d.alignment.loadedPartly', { n: ok, failed }) };
        this._render();
        if (firstId !== null) {
            this.engine.focusAlignment?.(firstId);
        }
    }

    _sectionControls(alignmentId) {
        const a = (this.engine.getAlignments?.() || []).find(x => x.id === alignmentId);
        if (!a) {
            return;
        }
        const host = this.host.querySelector('[data-role="section-controls"]');
        host.innerHTML = `
      <div class="v3d-panel__section">
        <h4>${tr('viewer3d.alignment.sectionOf')} ${escapeHtml(a.name || tr('viewer3d.alignment.unnamed'))}</h4>
        <div class="v3d-panel__pills" data-role="mode">
          <button class="v3d-pill active" data-v="single">${tr('viewer3d.alignment.single')}</button>
          <button class="v3d-pill" data-v="batch">${tr('viewer3d.alignment.batch')}</button>
        </div>
        <div data-role="tab-single"></div>
        <div data-role="tab-batch" hidden></div>
      </div>
    `;
        this._renderSingleTab(alignmentId, a, host.querySelector('[data-role="tab-single"]'));
        this._renderBatchTab(alignmentId, a, host.querySelector('[data-role="tab-batch"]'));
        host.querySelectorAll('[data-role="mode"] .v3d-pill').forEach(b => b.addEventListener('click', () => {
            host.querySelectorAll('[data-role="mode"] .v3d-pill').forEach(x => x.classList.toggle('active', x === b));
            const single = b.dataset.v === 'single';
            host.querySelector('[data-role="tab-single"]').hidden = !single;
            host.querySelector('[data-role="tab-batch"]').hidden = single;
        }));
    }

    _renderSingleTab(alignmentId, a, tab) {
        tab.innerHTML = `
      <div class="v3d-panel__field">
        <label>${tr('viewer3d.alignment.station')}</label>
        <div class="v3d-panel__row">
          <input class="v3d-panel__input" type="range" min="${a.staStart || 0}" max="${a.staEnd || a.length}" step="0.5" value="${a.staStart || 0}" data-role="sta">
          <input class="v3d-panel__input" data-role="sta-num" type="number" value="${(a.staStart || 0).toFixed(1)}">
        </div>
      </div>
      <div class="v3d-panel__field">
        <label>${tr('viewer3d.alignment.orientation')}</label>
        <div class="v3d-panel__pills" data-role="perp">
          <button class="v3d-pill active" data-v="plan">${tr('viewer3d.alignment.plan')}</button>
          <button class="v3d-pill" data-v="3d">${tr('viewer3d.alignment.perp3d')}</button>
          <button class="v3d-pill" data-v="longitudinal">${tr('viewer3d.alignment.longitudinal')}</button>
        </div>
      </div>
      <button class="v3d-panel__btn v3d-panel__btn--primary v3d-panel__btn--block" data-role="create">✂ ${tr('viewer3d.alignment.create')}</button>
      <div data-role="sec-msg"></div>
    `;
        const sta = tab.querySelector('[data-role="sta"]');
        const num = tab.querySelector('[data-role="sta-num"]');
        sta.addEventListener('input', () => {
            num.value = sta.value;
        });
        num.addEventListener('input', () => {
            sta.value = num.value;
        });
        tab.querySelectorAll('[data-role="perp"] .v3d-pill').forEach(b => b.addEventListener('click', () => {
            tab.querySelectorAll('[data-role="perp"] .v3d-pill').forEach(x => x.classList.toggle('active', x === b));
        }));
        tab.querySelector('[data-role="create"]').addEventListener('click', () => {
            const station = parseFloat(num.value);
            const perp = tab.querySelector('[data-role="perp"] .v3d-pill.active').dataset.v;
            const msgEl = tab.querySelector('[data-role="sec-msg"]');
            try {
                if (!this.engine.createSectionAtStation?.(alignmentId, station, perp)) {
                    throw new Error(tr('viewer3d.alignment.noStation'));
                }
                msgEl.innerHTML = `<div class="v3d-panel__msg v3d-panel__msg--ok">✓ ${tr('viewer3d.alignment.created', { station: station.toFixed(1) })}</div>`;
            } catch (e) {
                msgEl.innerHTML = `<div class="v3d-panel__msg v3d-panel__msg--err">${escapeHtml(tr('viewer3d.alignment.sectionFailed', { error: e.message || String(e) }))}</div>`;
            }
        });
    }

    _renderBatchTab(alignmentId, a, tab) {
        const staStart = Number.isFinite(a.staStart) ? a.staStart : 0;
        const staEnd = Number.isFinite(a.staEnd) ? a.staEnd : (a.length || 0);
        tab.innerHTML = `
      <div class="v3d-panel__row">
        <div class="v3d-panel__field" style="flex:1">
          <label>${tr('viewer3d.alignment.from')}</label>
          <input class="v3d-panel__input" type="number" data-role="od" value="${staStart.toFixed(1)}">
        </div>
        <div class="v3d-panel__field" style="flex:1">
          <label>${tr('viewer3d.alignment.to')}</label>
          <input class="v3d-panel__input" type="number" data-role="do" value="${staEnd.toFixed(1)}">
        </div>
        <div class="v3d-panel__field" style="flex:1">
          <label>${tr('viewer3d.alignment.step')}</label>
          <input class="v3d-panel__input" type="number" min="0" data-role="step" value="25">
        </div>
      </div>
      <div class="v3d-panel__field">
        <label>${tr('viewer3d.alignment.custom')}</label>
        <textarea class="v3d-panel__textarea" data-role="custom" placeholder="${tr('viewer3d.alignment.customHint')}"></textarea>
      </div>
      <div class="v3d-panel__row">
        <div class="v3d-panel__field" style="flex:1">
          <label>${tr('viewer3d.alignment.width')}</label>
          <input class="v3d-panel__input" type="number" min="0" data-role="width" value="40">
        </div>
        <div class="v3d-panel__field" style="flex:1">
          <label>${tr('viewer3d.alignment.height')}</label>
          <input class="v3d-panel__input" type="number" min="0" data-role="height" value="20">
        </div>
      </div>
      <button class="v3d-panel__btn v3d-panel__btn--primary v3d-panel__btn--block" data-role="create-marks">${tr('viewer3d.alignment.createMarks')}</button>
      <div class="v3d-panel__row" style="margin-top:6px">
        <button class="v3d-panel__btn v3d-panel__btn--sm v3d-panel__btn--danger" data-role="clear-marks">✕ ${tr('viewer3d.common.delete')}</button>
        <button class="v3d-panel__btn v3d-panel__btn--sm" data-role="dxf-all">⇣ ${tr('viewer3d.alignment.dxfAll')}</button>
      </div>
      <div data-role="batch-msg"></div>
    `;

        const readNum = (role, fallback) => {
            const v = parseFloat(tab.querySelector(`[data-role="${role}"]`).value);
            return Number.isFinite(v) ? v : fallback;
        };
        const readDims = () => ({
            width: Math.max(0.001, readNum('width', 40)),
            height: Math.max(0.001, readNum('height', 20)),
        });
        const setMsg = (type, text) => {
            tab.querySelector('[data-role="batch-msg"]').innerHTML =
        `<div class="v3d-panel__msg v3d-panel__msg--${type}">${escapeHtml(text)}</div>`;
        };

        // Vygeneruje seznam staničení: vlastní seznam má přednost před rozsahem+krokem.
        const computeStations = () => {
            const start = staStart;
            const end = staEnd;
            const raw = tab.querySelector('[data-role="custom"]').value.trim();
            if (raw) {
                const lo = Math.min(start, end);
                const hi = Math.max(start, end);
                const parsed = raw.split(/[,;\s]+/).map(Number).filter(Number.isFinite);
                let dropped = 0;
                const kept = [];
                for (const s of parsed) {
                    if (s < lo - 1e-6 || s > hi + 1e-6) {
                        dropped++; continue;
                    }
                    kept.push(Math.min(hi, Math.max(lo, s)));
                }
                const uniq = Array.from(new Set(kept.map(v => Math.round(v * 1e6) / 1e6))).sort((x, y) => x - y);
                let note = dropped > 0 ? tr('viewer3d.alignment.dropped', { n: dropped }) : '';
                if (uniq.length === 0) {
                    note = (note ? note + ' ' : '') + tr('viewer3d.alignment.usedStart');
                    return { stations: [lo], note };
                }
                return { stations: uniq, note };
            }
            const od = readNum('od', start);
            const doo = readNum('do', end);
            const step = readNum('step', 25);
            const lo = Math.min(od, doo);
            const hi = Math.max(od, doo);
            if (!(step > 0)) {
                return { stations: [lo], note: tr('viewer3d.alignment.badStep') };
            }
            const out = [];
            const kFrom = Math.ceil(lo / step - 1e-9);
            const kTo = Math.floor(hi / step + 1e-9);
            for (let k = kFrom; k <= kTo; k++) {
                out.push(Math.round(k * step * 1e6) / 1e6);
            }
            if (out.length === 0) {
                return { stations: [lo], note: tr('viewer3d.alignment.usedStart') };
            }
            return { stations: out, note: '' };
        };

        tab.querySelector('[data-role="create-marks"]').addEventListener('click', () => {
            if (this._batchExporting) {
                return;
            }
            const { stations, note } = computeStations();
            const { width, height } = readDims();
            try {
                const items = this.engine.createStationSections?.(alignmentId, { stations, width, height });
                const count = Array.isArray(items) ? items.length : stations.length;
                setMsg('ok', `✓ ${tr('viewer3d.alignment.marksCreated', { n: count })}${note ? ' ' + note : ''}`);
            } catch (e) {
                console.error(e);
                setMsg('err', tr('viewer3d.alignment.marksFailed', { error: e.message || String(e) }));
            }
        });

        tab.querySelector('[data-role="clear-marks"]').addEventListener('click', () => {
            if (this._batchExporting) {
                return;
            }
            this.engine.clearStationSections?.(alignmentId);
            setMsg('ok', tr('viewer3d.alignment.marksDeleted'));
        });

        tab.querySelector('[data-role="dxf-all"]').addEventListener('click', (e) => {
            this._exportBatchDxf(alignmentId, a, tab, e.currentTarget, setMsg);
        });
    }

    async _exportBatchDxf(alignmentId, a, tab, btn, setMsg) {
        if (this._batchExporting) {
            return;
        }
        if (typeof this.engine.computeSectionCurves !== 'function') {
            setMsg('warn', tr('viewer3d.section.noCurves'));
            return;
        }
        const data = this.engine.getStationSections?.(alignmentId);
        if (!data || !Array.isArray(data.items) || data.items.length === 0) {
            setMsg('warn', tr('viewer3d.alignment.marksFirst'));
            return;
        }
        const { width, height } = data;
        const items = data.items;

        this._batchExporting = true;
        btn.disabled = true;
        let empties = 0;
        const sections = [];
        try {
            for (let i = 0; i < items.length; i++) {
                const it = items[i];
                setMsg('ok', tr('viewer3d.alignment.progress', { i: i + 1, n: items.length, station: formatStation(it.station) }));
                let curves = null;
                try {
                    curves = this.engine.computeSectionCurves({
                        point: it.point,
                        normal: it.normal,
                        bounds: { origin: it.point, hAxis: it.hAxis, halfWidth: width / 2, halfHeight: height / 2 },
                    });
                } catch (err) {
                    console.warn('[alignment-panel] section failed at station', it.station, err);
                }
                if (!curves || curves.length === 0) {
                    empties++;
                } else {
                    for (const c of curves) {
                        c._layer = this.engine.getElementLayer?.(c.modelId, c.expressId) || null;
                        c._dz = this.engine.getElevationOffset?.(c.modelId) || 0;
                    }
                    sections.push({ station: it.station, curves, plane: { point: it.point, normal: it.normal } });
                }
                // Nechat UI dýchat mezi iteracemi.
                await new Promise(r => requestAnimationFrame(r));
            }

            if (sections.length === 0) {
                setMsg('warn', tr('viewer3d.alignment.noIntersection', { n: items.length }));
                return;
            }

            const dxf = await buildMultiSectionDxf(sections, { width, height });
            if (!dxf) {
                setMsg('warn', tr('viewer3d.alignment.dxfEmpty'));
                return;
            }
            const step = parseFloat(tab.querySelector('[data-role="step"]').value);
            const stepStr = Number.isFinite(step) && step > 0 ? String(step) : 'ruc';
            const name = sanitizeFilePart(`rezy-${a.name || 'osa'}-${stepStr}m`);
            const blob = new Blob([dxf], { type: 'application/dxf' });
            const link = document.createElement('a');
            link.href = URL.createObjectURL(blob);
            link.download = `${name}.dxf`;
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 1000);
            setMsg('ok', tr('viewer3d.alignment.dxfDone', { n: sections.length, empty: empties }));
        } catch (e) {
            console.error(e);
            setMsg('err', tr('viewer3d.common.dxfFailed', { error: e.message || String(e) }));
        } finally {
            this._batchExporting = false;
            btn.disabled = false;
        }
    }

    _warningsHtml() {
        const lines = this.warnings.map(w => tr(w.key, w.params));
        if (this._suggestSwap) {
            lines.push(tr('viewer3d.alignment.swapHint'));
        }
        if (lines.length === 0) {
            return '';
        }
        const items = lines.map(w => `<div>• ${escapeHtml(String(w))}</div>`).join('');
        const btn = this._suggestSwap
            ? `<button class="v3d-panel__btn v3d-panel__btn--sm" data-act="swap-reimport">${tr(this._suggestSwap.suggested ? 'viewer3d.alignment.reloadSwapped' : 'viewer3d.alignment.reloadStandard')}</button>`
            : '';
        const body = lines.length > 3
            ? `<details><summary>${tr('viewer3d.alignment.warnings')} (${lines.length})</summary>${items}</details>${btn}`
            : `${items}${btn}`;
        return `<div class="v3d-panel__msg v3d-panel__msg--warn">${body}</div>`;
    }

    _startPulse() {
        this._stopPulse();
        const span = this.host.querySelector('[data-role="prog"] span');
        if (!span) {
            return;
        }
        let w = 10, dir = 1;
        span.style.width = w + '%';
        this._pulse = setInterval(() => {
            w += dir * 8;
            if (w >= 90) {
                dir = -1;
            } else if (w <= 10) {
                dir = 1;
            }
            span.style.width = w + '%';
        }, 150);
    }

    _stopPulse() {
        if (this._pulse) {
            clearInterval(this._pulse); this._pulse = null;
        }
    }

    destroy() {
        this._stopPulse();
    }
}

function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Bezpečná část názvu souboru: nepovolené znaky → '_'.
function sanitizeFilePart(s) {
    return String(s).replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '') || 'rezy';
}

// The LandXML parser throws errors with a translation key.
function errorText(e) {
    return e.key ? tr(e.key, e.params) : (e.message || String(e));
}

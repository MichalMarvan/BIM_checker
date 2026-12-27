// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
//
// Walk through the model. A click on a floor is the place to start.

import { tr } from '../i18n.js';
import { emptyState, message, pickPoint } from './panel-kit.js';

const PAD = [['turnLeft', '↺'], ['forward', '▲'], ['turnRight', '↻'], ['left', '◀'], ['back', '▼'], ['right', '▶']];

export default class WalkPanel {
    constructor({ engine, host, titleEl }) {
        this.engine = engine;
        this.host = host;
        this.fly = false;
        titleEl.textContent = tr('viewer3d.tool.walk');
    }

    mount() {
        if (!this.engine.getModels().length) {
            this.host.innerHTML = emptyState('🚶', tr('viewer3d.status.loadFirst'));
            return;
        }
        this.host.addEventListener('click', event => {
            if (event.target.closest('[data-act="again"]')) {
                this.engine.stopWalk();
                this._choose();
            }
        });
        for (const type of ['pointerdown', 'pointerup', 'pointerleave', 'pointercancel']) {
            this.host.addEventListener(type, event => {
                const direction = event.target.closest?.('[data-press]')?.dataset.press;
                if (direction) {
                    this.engine.walkPress(direction, type === 'pointerdown');
                }
            }, true);
        }
        this._choose();
    }

    destroy() {
        this.stopPicking?.();
        this.engine.stopWalk();
    }

    _choose(note = '') {
        this.host.innerHTML = `
            ${emptyState('🚶', tr('viewer3d.walk.choose'))}
            <label class="v3d-panel__toggle"><input type="checkbox" data-role="fly"${this.fly ? ' checked' : ''}> ${tr('viewer3d.walk.fly')}</label>
            ${note}`;
        this.stopPicking?.();
        this.stopPicking = pickPoint(this.engine, point => {
            if (!point) {
                this._choose(message('warn', tr('viewer3d.walk.missed')));
                return;
            }
            this.stopPicking();
            this.stopPicking = null;
            this.fly = this.host.querySelector('[data-role="fly"]').checked;
            this.engine.selectEntities([], 'replace');
            this.engine.startWalk(point, { fly: this.fly });
            this._walking();
        });
    }

    _walking() {
        const keys = [['W A S D', 'move'], ['← →', 'turn'], [tr('viewer3d.walk.mouse'), 'look'], ['Shift', 'run'], ...(this.fly ? [['E / Q', 'height']] : []), ['Esc', 'end']];
        this.host.innerHTML = `
            <div class="v3d-panel__section">
                ${keys.map(([key, meaning]) => `<div class="v3d-panel__kv"><span>${tr(`viewer3d.walk.${meaning}`)}</span><b>${key}</b></div>`).join('')}
            </div>
            <div class="v3d-pad">
                ${[...PAD, ...(this.fly ? [['up', '⤒'], ['down', '⤓']] : [])].map(([direction, icon]) => `<button type="button" class="v3d-panel__btn" data-press="${direction}" aria-label="${tr(`viewer3d.walk.${direction}`)}">${icon}</button>`).join('')}
            </div>
            <button type="button" class="v3d-panel__btn v3d-panel__btn--block" data-act="again">${tr('viewer3d.walk.again')}</button>
            <p class="v3d-panel__hint">${tr('viewer3d.walk.doors')}</p>`;
    }
}

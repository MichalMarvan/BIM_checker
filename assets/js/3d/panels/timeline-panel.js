// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
//
// Construction progress: a slider over the days of a schedule. Not started elements are hidden,
// elements being built are yellow, finished ones have their own colours.

import '../../common/csv.js';
import { tr } from '../i18n.js';
import { getSchedule, listSchedules, saveSchedule } from '../ifc-engine/schedule/schedule-store.js';
import { writeScheduleCsv } from '../ifc-engine/schedule/csv-parser.js';
import { decodeScheduleText } from '../ifc-engine/schedule/decode-text.js';
import { storeyRule } from '../ifc-engine/schedule/timeline-engine.js';
import { download, emptyState, escapeHtml, guidsOf, message, pick } from './panel-kit.js';

const DAY = 86400000;
const TASK_DAYS = 14;
const ROWS = 300;
const PLAY_STEPS = 60;
const PLAY_PAUSE = 250;
const addDays = (day, count) => new Date(Date.parse(day) + count * DAY).toISOString().slice(0, 10);
const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);
const today = () => new Date().toLocaleDateString('sv');
const shown = day => new Date(`${day}T12:00:00`).toLocaleDateString(document.documentElement.lang || undefined);

export default class TimelinePanel {
    constructor({ engine, host, titleEl }) {
        this.engine = engine;
        this.host = host;
        titleEl.textContent = tr('viewer3d.tool.timeline');
    }

    async mount() {
        this.host.addEventListener('click', event => this._click(event));
        this.host.addEventListener('change', event => this._change(event));
        this.host.addEventListener('input', event => {
            if (event.target.dataset.role === 'day') {
                this._stop();
                this._setDay(addDays(this.from, Number(event.target.value)));
            }
        });
        if (!this.engine.getModels().length) {
            this.host.innerHTML = emptyState('📅', tr('viewer3d.status.loadFirst'));
            return;
        }
        const active = this.engine.getTimelineState();
        active.schedule ? this._use(active.schedule, active.date) : await this._offer();
    }

    destroy() {
        this._stop();
    }

    /** Ways to get a schedule. */
    async _offer(note = '') {
        const saved = await listSchedules();
        const inModel = this.engine.findIfcWorkSchedules();
        this.host.innerHTML = `
            ${note}
            <p class="v3d-panel__hint">${tr('viewer3d.progress.intro')}</p>
            ${inModel.map((item, i) => `<button type="button" class="v3d-panel__btn v3d-panel__btn--primary v3d-panel__btn--block v3d-panel__field" data-act="model" data-i="${i}">${escapeHtml(tr('viewer3d.progress.fromModel', { name: item.name }))}</button>`).join('')}
            <button type="button" class="v3d-panel__btn v3d-panel__btn--block v3d-panel__field${inModel.length ? '' : ' v3d-panel__btn--primary'}" data-act="storeys">${tr('viewer3d.progress.byStorey')}</button>
            <button type="button" class="v3d-panel__btn v3d-panel__btn--block" data-act="file">⇡ ${tr('viewer3d.progress.file')}</button>
            <input type="file" data-role="file" accept=".csv,.xml,.xer" hidden>
            <p class="v3d-panel__hint">${tr('viewer3d.progress.fileHint')}</p>
            ${saved.length ? `<h4>${tr('viewer3d.progress.saved')}</h4>${saved.map(schedule => `
                <button type="button" class="v3d-row" data-act="saved" data-id="${escapeHtml(schedule.id)}">
                    <span class="v3d-row__title">${escapeHtml(schedule.name)}</span>
                    <span class="v3d-row__sub">${tr('viewer3d.progress.tasks', { count: schedule.tasks.length })}</span>
                </button>`).join('')}` : ''}`;
    }

    /** One task per storey, from the lowest, two weeks each. */
    _byStorey() {
        const heights = new Map();
        const names = this.engine.storeyNames();
        for (const { modelId } of this.engine.getModels()) {
            const boxes = this.engine.elementBoxes(modelId);
            for (const [expressId, box] of boxes) {
                const name = names.get(`${modelId}|${expressId}`);
                if (name && !(heights.get(name) <= box.min.y)) {
                    heights.set(name, box.min.y);
                }
            }
        }
        const start = today();
        const tasks = [...heights].sort(([, a], [, b]) => a - b).map(([name], i) => ({
            id: String(i + 1),
            name,
            start: addDays(start, i * TASK_DAYS),
            end: addDays(start, (i + 1) * TASK_DAYS - 1),
            elements: [storeyRule(name)]
        }));
        return tasks.length ? { id: `sched_${crypto.randomUUID()}`, name: tr('viewer3d.progress.storeyPlan', { name: this.engine.getModels()[0].name }), createdAt: Date.now(), tasks } : null;
    }

    async _load(file) {
        const text = decodeScheduleText(await file.arrayBuffer());
        const parse = { csv: 'parseScheduleCsv', xml: 'parseMsProjectXml', xer: 'parseP6Xer' }[file.name.split('.').pop().toLowerCase()];
        try {
            await this._start(this.engine[parse](text, { name: file.name }));
        } catch (error) {
            console.warn('[timeline]', error);
            const reason = error.missing ? tr('viewer3d.progress.missing', { columns: error.missing.join(', ') })
                : error.empty ? tr('viewer3d.progress.noRows') : error.message;
            await this._offer(message('err', tr('viewer3d.common.importFailed', { error: reason })));
        }
    }

    async _start(schedule) {
        if (!schedule) {
            await this._offer(message('warn', tr('viewer3d.progress.nothing')));
            return;
        }
        await saveSchedule(schedule);
        this.engine.selectEntities([], 'replace');
        const { from, to } = this._range(schedule);
        const now = today();
        this._use(schedule, now >= from && now <= to ? now : from);
    }

    _range({ tasks }) {
        const starts = tasks.map(task => task.start).sort();
        const ends = tasks.map(task => task.end).sort();
        return { from: starts[0], to: addDays(ends.at(-1), 1) };
    }

    /** Shows the schedule; also after a change of its tasks. */
    _use(schedule, day) {
        this.schedule = schedule;
        Object.assign(this, this._range(schedule));
        this.day = day < this.from ? this.from : day > this.to ? this.to : day;
        this.elements = this.engine.setActiveSchedule(schedule, this.day);
        const assigned = this.elements.some(items => items.length);
        this.host.innerHTML = `
            <div class="v3d-panel__section">
                <b>${escapeHtml(schedule.name)}</b>
                <input type="range" class="v3d-range" data-role="day" min="0" max="${daysBetween(this.from, this.to)}" aria-label="${tr('viewer3d.progress.day')}">
                <div class="v3d-panel__row">
                    <button type="button" class="v3d-panel__btn v3d-panel__btn--primary" data-act="play">▶ ${tr('viewer3d.progress.play')}</button>
                    <b class="v3d-panel__grow" data-role="label"></b>
                </div>
                <p class="v3d-panel__hint">${tr('viewer3d.progress.legend')}</p>
                ${assigned ? '' : message('warn', tr('viewer3d.progress.assignFirst'))}
            </div>
            <div data-role="tasks">
                ${schedule.tasks.slice(0, ROWS).map((task, i) => `
                    <div class="v3d-task" data-task="${i}">
                        <button type="button" class="v3d-row" data-act="select"${this.elements[i].length ? '' : ' disabled'}>
                            <span class="v3d-row__title" title="${escapeHtml(task.name)}">${escapeHtml(task.name)}</span>
                            <span class="v3d-row__count">${this.elements[i].length}</span>
                        </button>
                        <div class="v3d-panel__row">
                            <input type="date" class="v3d-panel__input" data-date="start" value="${escapeHtml(task.start)}" aria-label="${tr('viewer3d.progress.start')}">
                            <input type="date" class="v3d-panel__input" data-date="end" value="${escapeHtml(task.end)}" aria-label="${tr('viewer3d.progress.end')}">
                            <button type="button" class="v3d-panel__item-btn" data-act="assign" title="${tr('viewer3d.progress.assign')}" aria-label="${tr('viewer3d.progress.assign')}">＋</button>
                            <button type="button" class="v3d-panel__item-btn" data-act="unassign" title="${tr('viewer3d.progress.unassign')}" aria-label="${tr('viewer3d.progress.unassign')}"${task.elements.length ? '' : ' disabled'}>−</button>
                        </div>
                    </div>`).join('')}
            </div>
            <div data-role="note"></div>
            <hr class="v3d-panel__divider">
            <div class="v3d-panel__row">
                <button type="button" class="v3d-panel__btn v3d-panel__btn--sm" data-act="csv">⇣ CSV</button>
                <button type="button" class="v3d-panel__btn v3d-panel__btn--sm" data-act="close">${tr('viewer3d.progress.close')}</button>
            </div>`;
        this._setDay(this.day);
    }

    _setDay(day) {
        this.day = day;
        this.engine.setTimelineDate(day);
        this.host.querySelector('[data-role="day"]').value = daysBetween(this.from, day);
        this.host.querySelector('[data-role="label"]').textContent = shown(day);
        this.host.querySelectorAll('[data-task]').forEach(row => {
            const { start, end } = this.schedule.tasks[Number(row.dataset.task)];
            row.classList.toggle('is-active', day >= start && day <= end);
            row.classList.toggle('is-done', day > end);
        });
    }

    _play() {
        if (this.timer) {
            this._stop();
            return;
        }
        if (this.day >= this.to) {
            this._setDay(this.from);
        }
        const step = Math.max(1, Math.round(daysBetween(this.from, this.to) / PLAY_STEPS));
        this.host.querySelector('[data-act="play"]').textContent = `⏸ ${tr('viewer3d.progress.pause')}`;
        this.timer = setInterval(() => {
            const next = addDays(this.day, step);
            this._setDay(next < this.to ? next : this.to);
            if (this.day === this.to) {
                this._stop();
            }
        }, PLAY_PAUSE);
    }

    _stop() {
        clearInterval(this.timer);
        this.timer = null;
        const button = this.host.querySelector('[data-act="play"]');
        if (button) {
            button.textContent = `▶ ${tr('viewer3d.progress.play')}`;
        }
    }

    async _save() {
        await saveSchedule(this.schedule);
        const { scrollTop } = this.host;
        this._use(this.schedule, this.day);
        this.host.scrollTop = scrollTop;
    }

    async _change(event) {
        const { role, date } = event.target.dataset;
        if (role === 'file' && event.target.files[0]) {
            await this._load(event.target.files[0]);
        } else if (date && event.target.value) {
            const task = this.schedule.tasks[Number(event.target.closest('[data-task]').dataset.task)];
            task[date] = event.target.value;
            if (task.start > task.end) {
                task[date === 'start' ? 'end' : 'start'] = event.target.value;
            }
            await this._save();
        }
    }

    async _click(event) {
        const button = event.target.closest('[data-act]');
        const act = button?.dataset.act;
        const index = Number(event.target.closest('[data-task]')?.dataset.task);
        const task = this.schedule?.tasks[index];
        if (act === 'storeys') {
            await this._start(this._byStorey());
        } else if (act === 'file') {
            this.host.querySelector('[data-role="file"]').click();
        } else if (act === 'model') {
            const { modelId, expressId } = this.engine.findIfcWorkSchedules()[Number(button.dataset.i)];
            await this._start(this.engine.parseIfcWorkSchedule(modelId, expressId));
        } else if (act === 'saved') {
            await this._start(await getSchedule(button.dataset.id));
        } else if (act === 'play') {
            this._play();
        } else if (act === 'select') {
            pick(this.engine, this.elements[index]);
        } else if (act === 'assign') {
            const guids = guidsOf(this.engine, this.engine.getSelectedEntities());
            if (!guids.length) {
                this.host.querySelector('[data-role="note"]').innerHTML = message('warn', tr('viewer3d.sets.selectFirst'));
                return;
            }
            task.elements = [...new Set([...task.elements, ...guids])];
            await this._save();
        } else if (act === 'unassign') {
            task.elements = [];
            await this._save();
        } else if (act === 'csv') {
            download(new Blob([writeScheduleCsv(this.schedule)], { type: 'text/csv;charset=utf-8' }), `${tr('viewer3d.progress.fileName')}.csv`);
        } else if (act === 'close') {
            this._stop();
            this.engine.clearTimeline();
            this.schedule = null;
            await this._offer();
        }
    }
}

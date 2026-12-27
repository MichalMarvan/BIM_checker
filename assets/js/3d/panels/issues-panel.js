// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
//
// Issues: a click on the model, a text, done. The view, a picture and the selected elements are kept
// with it. Exchange with other programs is in BCF.

import { tr } from '../i18n.js';
import { cameraToIfc, cameraToScene, sceneFrame } from '../bcf.js';
import { readBcf, writeBcf } from '../bcf-file.js';
import { STATUSES, STATUS_COLORS, issueDelete, issuePut, issuesAll, showIssuePins } from '../issues.js';
import { download, emptyState, escapeHtml, guidsOf, itemsOf, message, pickPoint, recall, remember, scenePicture, swatch } from './panel-kit.js';

const AUTHOR = 'bim_checker_issue_author';
const OLD_STORE = 'bim_checker_issues_v1';
const PRIORITIES = ['Low', 'Normal', 'High', 'Critical'];
const label = (group, value) => {
    const key = `viewer3d.issues.${group}.${value}`;
    const text = tr(key);
    return text === key ? value : text;
};
const date = value => new Date(value).toLocaleString(document.documentElement.lang || undefined, { dateStyle: 'short', timeStyle: 'short' });

export default class IssuesPanel {
    constructor({ engine, host, titleEl, ctx }) {
        this.engine = engine;
        this.host = host;
        this.first = ctx?.issue;
        this.newIssue = ctx?.newIssue;
        titleEl.textContent = tr('viewer3d.tool.issues');
    }

    async mount() {
        this.host.addEventListener('click', event => this._click(event));
        this.host.addEventListener('change', event => {
            if (event.target.dataset.role === 'file' && event.target.files[0]) {
                this._import(event.target.files[0]);
            }
        });
        await this._takeOldIssues();
        if (this.newIssue) {
            await this.create(this.newIssue.point, this.newIssue.title);
        } else {
            await (this.first ? this.open(this.first) : this.list());
        }
    }

    destroy() {
        this._stopPicking();
        this.destroyed = true;
    }

    /** Issues of the previous version were kept in localStorage. */
    async _takeOldIssues() {
        const old = recall(OLD_STORE, []);
        for (const issue of Array.isArray(old) ? old : []) {
            await issuePut({ ...issue, guid: issue.guid || crypto.randomUUID() });
        }
        localStorage.removeItem(OLD_STORE);
    }

    _stopPicking() {
        this.stopPicking?.();
        this.stopPicking = null;
    }

    async list(note = '') {
        this._stopPicking();
        this.issue = null;
        const issues = await issuesAll();
        if (this.destroyed) {
            return;
        }
        this.host.innerHTML = `
            <div class="v3d-panel__section">
                <button type="button" class="v3d-panel__btn v3d-panel__btn--primary v3d-panel__btn--block" data-act="new">＋ ${tr('viewer3d.issues.new')}</button>
            </div>
            ${note}
            ${issues.length ? issues.map((issue, i) => `
                <button type="button" class="v3d-row" data-issue="${escapeHtml(issue.guid)}">
                    ${swatch(STATUS_COLORS[issue.status] ?? STATUS_COLORS.Open)}
                    <span class="v3d-row__title">${i + 1}. ${escapeHtml(issue.title || tr('viewer3d.tree.unnamed'))}</span>
                    <span class="v3d-row__count">${escapeHtml(label('status', issue.status))}</span>
                    <span class="v3d-row__sub">${[label('priority', issue.priority), issue.assignee, issue.comments?.length && `💬 ${issue.comments.length}`].filter(Boolean).map(escapeHtml).join(' · ')}</span>
                </button>`).join('') : emptyState('📍', tr('viewer3d.issues.empty'))}
            <hr class="v3d-panel__divider">
            <div class="v3d-panel__row">
                <button type="button" class="v3d-panel__btn v3d-panel__btn--sm" data-act="export"${issues.length ? '' : ' disabled'}>⇣ ${tr('viewer3d.issues.export')}</button>
                <button type="button" class="v3d-panel__btn v3d-panel__btn--sm" data-act="import">⇡ ${tr('viewer3d.issues.import')}</button>
                <input type="file" data-role="file" accept=".bcf,.bcfzip" hidden>
            </div>
            <p class="v3d-panel__hint">${tr('viewer3d.issues.bcfHint')}</p>`;
    }

    _askForPlace() {
        this.host.innerHTML = `
            ${message('ok', tr('viewer3d.issues.clickModel'))}
            <div class="v3d-panel__row">
                <button type="button" class="v3d-panel__btn" data-act="no-place">${tr('viewer3d.issues.noPlace')}</button>
                <button type="button" class="v3d-panel__btn" data-act="back">${tr('viewer3d.kit.cancel')}</button>
            </div>`;
        this.stopPicking = pickPoint(this.engine, point => {
            if (point) {
                this._stopPicking();
                this.create(point);
            }
        });
    }

    /** @param {[number, number, number]|null} point - place in the scene */
    async create(point, title = '') {
        this._stopPicking();
        const engine = this.engine;
        const guid = crypto.randomUUID();
        const frame = sceneFrame(engine);
        if (point) {
            engine.addPin({ id: guid, label: '+', color: STATUS_COLORS.Open, point });
        }
        this._edit({
            guid,
            title,
            description: '',
            priority: 'Normal',
            status: 'Open',
            assignee: '',
            created: new Date().toISOString(),
            comments: [],
            camera: cameraToIfc(engine, engine.getCameraState()),
            components: guidsOf(engine, engine.getSelectedEntities()),
            models: engine.getModels().map(model => model.name),
            pin: point && frame ? frame.point(point) : null,
            snapshot: await scenePicture(engine)
        }, true);
    }

    async open(guid) {
        this._stopPicking();
        const issue = (await issuesAll()).find(item => item.guid === guid);
        if (!issue || this.destroyed) {
            return;
        }
        const camera = cameraToScene(this.engine, issue.camera);
        if (camera) {
            this.engine.setCameraState(camera);
        }
        this.engine.selectEntities(itemsOf(this.engine, issue.components || []), 'replace');
        this._edit(issue, false);
    }

    _edit(issue, isNew) {
        if (this.destroyed) {
            return;
        }
        this.issue = issue;
        const options = (group, values, current) => [...new Set([...values, current])].map(value =>
            `<option value="${escapeHtml(value)}"${value === current ? ' selected' : ''}>${escapeHtml(label(group, value))}</option>`).join('');
        this.host.innerHTML = `
            <button type="button" class="v3d-panel__btn v3d-panel__btn--sm v3d-panel__field" data-act="back">← ${tr('viewer3d.issues.all')}</button>
            <div data-role="note"></div>
            ${issue.snapshot ? `<img class="v3d-picture" src="${escapeHtml(issue.snapshot)}" alt="">` : ''}
            <div class="v3d-panel__field">
                <label>${tr('viewer3d.issues.title')}</label>
                <input class="v3d-panel__input" data-role="title" maxlength="200" value="${escapeHtml(issue.title)}">
            </div>
            <div class="v3d-panel__field">
                <label>${tr('viewer3d.issues.description')}</label>
                <textarea class="v3d-panel__textarea" data-role="description" rows="3">${escapeHtml(issue.description)}</textarea>
            </div>
            <div class="v3d-panel__row v3d-panel__field">
                <select class="v3d-panel__select" data-role="status" aria-label="${tr('viewer3d.issues.status')}">${options('status', STATUSES, issue.status)}</select>
                <select class="v3d-panel__select" data-role="priority" aria-label="${tr('viewer3d.issues.priority')}">${options('priority', PRIORITIES, issue.priority)}</select>
            </div>
            <div class="v3d-panel__field">
                <label>${tr('viewer3d.issues.assignee')}</label>
                <input class="v3d-panel__input" data-role="assignee" maxlength="100" value="${escapeHtml(issue.assignee)}">
            </div>
            <div class="v3d-panel__field">
                <label>${tr('viewer3d.issues.author')}</label>
                <input class="v3d-panel__input" data-role="author" maxlength="100" value="${escapeHtml(recall(AUTHOR, ''))}">
            </div>
            <div class="v3d-panel__row v3d-panel__field">
                <button type="button" class="v3d-panel__btn v3d-panel__btn--primary v3d-panel__grow" data-act="save">${tr('viewer3d.kit.save')}</button>
                ${isNew ? '' : `<button type="button" class="v3d-panel__btn" data-act="delete">${tr('viewer3d.common.delete')}</button>`}
            </div>
            ${isNew ? '' : `
                <p class="v3d-panel__hint">${escapeHtml([issue.author, date(issue.created)].filter(Boolean).join(' · '))}</p>
                <h4>${tr('viewer3d.issues.comments')}</h4>
                ${(issue.comments || []).map(comment => `
                    <div class="v3d-comment"><b>${escapeHtml(comment.author)}</b> <span class="v3d-panel__hint">${escapeHtml(date(comment.date))}</span><p>${escapeHtml(comment.text)}</p></div>`).join('')}
                <textarea class="v3d-panel__textarea" data-role="comment" rows="2" placeholder="${tr('viewer3d.issues.comment')}" aria-label="${tr('viewer3d.issues.comment')}"></textarea>
                <button type="button" class="v3d-panel__btn v3d-panel__btn--sm" data-act="comment">${tr('viewer3d.issues.addComment')}</button>`}`;
        if (isNew) {
            this._value('title').focus();
        }
    }

    _value(role) {
        return this.host.querySelector(`[data-role="${role}"]`);
    }

    /** The issue with what is written in the form now. */
    _written() {
        const author = this._value('author').value.trim();
        remember(AUTHOR, author);
        const fields = Object.fromEntries(['title', 'description', 'status', 'priority', 'assignee'].map(role => [role, this._value(role).value.trim()]));
        return { ...this.issue, ...fields, author: this.issue.author || author };
    }

    async save() {
        const issue = this._written();
        if (!issue.title) {
            this._value('note').innerHTML = message('warn', tr('viewer3d.issues.titleFirst'));
            this._value('title').focus();
            return;
        }
        await this._store(issue);
        await this.list(message('ok', tr('viewer3d.issues.saved')));
    }

    async addComment() {
        const text = this._value('comment').value.trim();
        if (!text) {
            return;
        }
        const issue = this._written();
        const comment = { guid: crypto.randomUUID(), text, author: recall(AUTHOR, ''), date: new Date().toISOString() };
        const changed = { ...issue, comments: [...(issue.comments || []), comment] };
        await this._store(changed);
        this._edit(changed, false);
    }

    async _store(issue) {
        try {
            await issuePut(issue);
        } catch (error) {
            console.warn('[issues] saving failed:', error);
            this._value('note').innerHTML = message('err', tr('viewer3d.kit.notSaved'));
            throw error;
        }
        await showIssuePins(this.engine);
    }

    async _export() {
        const issues = await issuesAll();
        download(await writeBcf(issues), `${tr('viewer3d.issues.file')}.bcf`);
    }

    async _import(file) {
        try {
            const known = new Map((await issuesAll()).map(issue => [issue.guid, issue]));
            const issues = await readBcf(file);
            for (const issue of issues) {
                const { pin = null, models = this.engine.getModels().map(model => model.name) } = known.get(issue.guid) || {};
                await issuePut({ ...issue, pin, models });
            }
            await showIssuePins(this.engine);
            await this.list(message(issues.length ? 'ok' : 'warn', tr('viewer3d.issues.imported', { count: issues.length })));
        } catch (error) {
            console.warn('[issues] BCF import failed:', error);
            await this.list(message('err', tr('viewer3d.common.importFailed', { error: error.message })));
        }
    }

    async _click(event) {
        const row = event.target.closest('[data-issue]');
        if (row) {
            await this.open(row.dataset.issue);
            return;
        }
        const act = event.target.closest('[data-act]')?.dataset.act;
        if (act === 'new') {
            this._askForPlace();
        } else if (act === 'no-place') {
            await this.create(null);
        } else if (act === 'back') {
            await showIssuePins(this.engine);
            await this.list();
        } else if (act === 'save') {
            await this.save();
        } else if (act === 'comment') {
            await this.addComment();
        } else if (act === 'delete' && confirm(tr('viewer3d.issues.delete', { title: this.issue.title }))) {
            await issueDelete(this.issue.guid);
            await showIssuePins(this.engine);
            await this.list();
        } else if (act === 'export') {
            await this._export();
        } else if (act === 'import') {
            this._value('file').click();
        }
    }
}

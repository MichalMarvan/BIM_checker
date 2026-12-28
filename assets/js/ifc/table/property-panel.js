/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
/**
 * Panel next to the IFC table: property sets of the chosen elements at one place.
 * What is written here is written to all of them.
 */
window.IfcPropertyPanel = (function() {
    'use strict';

    const { isFilled } = window.IfcTableColumns;
    const { compare } = window.IfcTableValues;
    const t = (key, params) => i18n.t(key, params);
    const MAX_LISTED_VALUES = 100;

    /**
     * What the elements have in common.
     * @returns {Array<{psetName: string, properties: Array<{propName: string, values: Map<string, number>, missing: number}>}>}
     *          values = how many elements have it, missing = elements without the property
     */
    function summarize(items) {
        const psets = new Map();
        for (const item of items) {
            for (const [psetName, props] of Object.entries(item.propertySets)) {
                if (!psets.has(psetName)) {
                    psets.set(psetName, new Map());
                }
                const properties = psets.get(psetName);
                for (const [propName, raw] of Object.entries(props)) {
                    if (!properties.has(propName)) {
                        properties.set(propName, { propName, values: new Map(), missing: items.length });
                    }
                    const property = properties.get(propName);
                    const value = String(raw ?? '');
                    property.values.set(value, (property.values.get(value) ?? 0) + 1);
                    property.missing--;
                }
            }
        }
        return [...psets].sort(([a], [b]) => compare(a, b)).map(([psetName, properties]) => ({ psetName, properties: [...properties.values()] }));
    }

    /**
     * @param {HTMLElement} box
     * @param {object} owner
     * @param {Function} owner.make   creates an element
     * @param {Function} owner.popup  opens a menu at an element
     * @param {object} owner.actions  setValue, addProperty, rename, remove: (items, psetName, propName, …) → void
     * @param {(items: object[], psetName: string, propName: string) => string|null} owner.problem  why the edited value is doubtful
     * @param {() => Array<[string, string[]]>} owner.names  sets and properties known from the files
     */
    return class IfcPropertyPanel {
        constructor(box, owner) {
            this.box = box;
            this.owner = owner;
            this.items = [];
            this.find = '';
            this.onlyMissing = false;
            this.closed = new Set();
            this.expanded = new Set();
            this.adding = { open: false, psetName: '', propName: '', value: '' };
        }

        static summarize(items) {
            return summarize(items);
        }

        /** Draws the panel in the next frame; several requests at once make one drawing. */
        show(items) {
            this.items = items;
            this.waiting ??= requestAnimationFrame(() => {
                this.waiting = null;
                this.render();
            });
        }

        render() {
            const { make } = this.owner;
            const focused = this.box.contains(document.activeElement) ? document.activeElement.dataset.key : null;
            const { scrollTop } = this.box;
            if (this.items.length === 0) {
                this.box.replaceChildren(make('p', { className: 'property-panel__hint' }, t('viewer.edit.hint')));
                return;
            }
            const list = make('div', { className: 'property-panel__sets' });
            const draw = () => list.replaceChildren(...summarize(this.items).map(pset => this.pset(pset)).filter(Boolean));
            draw();
            this.box.replaceChildren(
                make('input', {
                    type: 'search', value: this.find, placeholder: t('viewer.table.findColumn'), 'aria-label': t('viewer.table.findColumn'), 'data-key': 'find',
                    oninput: event => {
                        this.find = event.target.value;
                        draw();
                    }
                }),
                make('label', { className: 'property-panel__only' }, make('input', {
                    type: 'checkbox', checked: this.onlyMissing, 'data-key': 'only',
                    onchange: event => {
                        this.onlyMissing = event.target.checked;
                    }
                }), t('viewer.edit.onlyMissing')),
                list,
                this.addForm());
            this.box.scrollTop = scrollTop;
            if (focused) {
                const next = [...this.box.querySelectorAll('[data-key]')].find(node => node.dataset.key === focused);
                next?.focus();
                next?.select?.();
            }
        }

        toggle(set, key) {
            if (!set.delete(key)) {
                set.add(key);
            }
            this.render();
        }

        pset({ psetName, properties }) {
            const { make } = this.owner;
            const text = this.find.trim().toLowerCase();
            const shown = properties.filter(({ propName }) => `${psetName} ${propName}`.toLowerCase().includes(text));
            if (shown.length === 0) {
                return null;
            }
            const open = Boolean(text) || !this.closed.has(psetName);
            const key = `set:${psetName}`;
            return make('section', { className: 'property-panel__set' },
                make('h3', {},
                    make('button', {
                        type: 'button', className: 'property-panel__fold', title: psetName, 'aria-expanded': String(open), 'data-key': key,
                        onclick: () => this.toggle(this.closed, psetName)
                    }, `${open ? '▾' : '▸'} ${psetName}`),
                    this.menu(psetName, null)),
                ...(open ? shown.map(property => this.property(psetName, property)) : []));
        }

        property(psetName, { propName, values, missing }) {
            const { make, actions, problem } = this.owner;
            const { items } = this;
            const id = JSON.stringify([psetName, propName]);
            const same = values.size === 1 && missing === 0;
            const value = same ? values.keys().next().value : '';
            const trouble = problem(items, psetName, propName);
            const input = make('input', {
                type: 'text',
                className: same && !isFilled(value) ? 'is-unfilled' : '',
                defaultValue: value,
                placeholder: same ? t('viewer.table.unfilled') : t('viewer.edit.various', { count: values.size + (missing > 0 ? 1 : 0) }),
                'aria-label': `${psetName} / ${propName}`,
                'data-key': `value:${id}`,
                onkeydown: event => {
                    if (event.key === 'Enter') {
                        event.target.blur();
                        event.target.focus();
                    } else if (event.key === 'Escape') {
                        event.target.value = value;
                    }
                },
                onchange: event => actions.setValue(items, psetName, propName, event.target.value.trim(), this.onlyMissing)
            });
            return make('div', { className: `property-panel__property${trouble ? ' has-problem' : ''}` },
                make('span', { className: 'property-panel__name', title: propName }, propName),
                input,
                !same && make('button', {
                    type: 'button', className: 'property-panel__more', title: t('viewer.edit.showValues'), 'data-key': `more:${id}`,
                    'aria-expanded': String(this.expanded.has(id)), 'aria-label': `${t('viewer.edit.showValues')}: ${propName}`,
                    onclick: () => this.toggle(this.expanded, id)
                }, this.expanded.has(id) ? '▾' : '▸'),
                this.menu(psetName, propName),
                trouble && make('small', { className: 'property-panel__problem' }, trouble),
                !same && this.expanded.has(id) && this.values(psetName, propName, values, missing));
        }

        values(psetName, propName, values, missing) {
            const { make, actions } = this.owner;
            const { items } = this;
            const sorted = [...values].sort(([, a], [, b]) => b - a);
            const rest = sorted.length - MAX_LISTED_VALUES;
            return make('ul', { className: 'property-panel__values' },
                ...sorted.slice(0, MAX_LISTED_VALUES).map(([value, count]) => make('li', {},
                    make('span', { className: isFilled(value) ? '' : 'is-unfilled', title: value }, value || t('viewer.table.empty')),
                    make('small', {}, String(count)),
                    isFilled(value) && make('button', {
                        type: 'button', onclick: () => actions.setValue(items, psetName, propName, value, this.onlyMissing)
                    }, t('viewer.edit.useForAll')))),
                missing > 0 && make('li', {}, make('span', { className: 'is-unfilled' }, t('viewer.edit.notThere')), make('small', {}, String(missing))),
                rest > 0 && make('li', {}, make('small', {}, t('viewer.table.moreValues', { count: rest }))));
        }

        /** Menu of a property, or of a whole set when propName is null. */
        menu(psetName, propName) {
            const { make, popup, actions } = this.owner;
            const { items } = this;
            const name = propName ?? psetName;
            return make('button', {
                type: 'button', className: 'property-panel__menu', 'aria-label': `${t('viewer.edit.menu')}: ${name}`,
                'data-key': `menu:${JSON.stringify([psetName, propName])}`,
                onclick: event => {
                    const input = make('input', { type: 'text', value: name, 'aria-label': t('viewer.edit.newName') });
                    const rename = () => {
                        const newName = input.value.trim();
                        if (newName && newName !== name) {
                            menu.close();
                            actions.rename(items, psetName, propName, newName);
                        }
                    };
                    input.addEventListener('keydown', ({ key }) => key === 'Enter' && rename());
                    const menu = popup(event.currentTarget, name,
                        make('small', {}, t('viewer.edit.forChosen', { count: items.length })),
                        input,
                        make('button', { type: 'button', onclick: rename }, t('viewer.edit.rename')),
                        make('hr'),
                        make('button', {
                            type: 'button', className: 'is-danger', onclick: () => {
                                menu.close();
                                actions.remove(items, psetName, propName);
                            }
                        }, t(propName === null ? 'viewer.edit.deletePset' : 'viewer.edit.deleteProperty')));
                }
            }, '⋯');
        }

        addForm() {
            const { make, actions, names } = this.owner;
            const { items, adding } = this;
            if (!adding.open) {
                return make('button', {
                    type: 'button', className: 'btn btn-secondary property-panel__add', 'data-key': 'add', onclick: () => {
                        adding.open = true;
                        this.render();
                        this.box.querySelector('[data-key="add:psetName"]').focus();
                    }
                }, `+ ${t('viewer.edit.add')}`);
            }
            const known = names();
            const options = list => list.map(value => make('option', { value }));
            const propNames = make('datalist', { id: 'propertyPanelProps' });
            const offerProps = () => propNames.replaceChildren(...options(known.find(([psetName]) => psetName === adding.psetName)?.[1] ?? []));
            offerProps();
            const field = (name, label, list) => make('label', {}, label, make('input', {
                type: 'text', value: adding[name], required: true, 'data-key': `add:${name}`,
                ...(list ? { 'data-list': list } : {}),
                oninput: event => {
                    adding[name] = event.target.value;
                    if (name === 'psetName') {
                        offerProps();
                    }
                }
            }));
            const form = make('form', {
                className: 'property-panel__form',
                onsubmit: event => {
                    event.preventDefault();
                    const [psetName, propName, value] = [adding.psetName, adding.propName, adding.value].map(text => text.trim());
                    if (psetName && propName && value) {
                        Object.assign(adding, { propName: '', value: '' });
                        actions.addProperty(items, psetName, propName, value);
                    }
                }
            },
            field('psetName', t('viewer.edit.pset'), 'propertyPanelPsets'),
            field('propName', t('viewer.edit.property'), 'propertyPanelProps'),
            field('value', t('viewer.edit.value')),
            make('datalist', { id: 'propertyPanelPsets' }, ...options(known.map(([psetName]) => psetName))),
            propNames,
            make('div', { className: 'property-panel__buttons' },
                make('button', { type: 'submit', className: 'btn btn-primary' }, t('viewer.edit.addTo', { count: items.length })),
                make('button', {
                    type: 'button', className: 'btn btn-secondary', onclick: () => {
                        adding.open = false;
                        this.render();
                    }
                }, t('btn.cancel'))));
            form.querySelectorAll('[data-list]').forEach(input => input.setAttribute('list', input.dataset.list));
            return form;
        }
    };
})();

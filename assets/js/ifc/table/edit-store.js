/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
/**
 * The only place where the IFC table is edited. It keeps what changed at every element,
 * can take steps back and forth, and never touches the values read from the file:
 * an edited element gets new property sets made of the original ones and the changes.
 *
 * Changes of one element, as IfcExport.applyChanges reads them; the keys are names from the file:
 * { psetName: { property: value | null (deleted) },
 *   renamedPsets: { old: new }, renamedProperties: { psetName: { old: new } } }
 */
window.IfcEditStore = (function() {
    'use strict';

    const MAX_STEPS = 200;
    const NOTHING = Object.freeze({});

    /** Changes in a form that is easy to edit; prototypes are left out because names come from files. */
    function unpack(changes) {
        const { renamedPsets = NOTHING, renamedProperties = NOTHING, ...values } = changes ?? NOTHING;
        const copy = sets => new Map(Object.entries(sets).map(([name, props]) => [name, new Map(Object.entries(props))]));
        return { values: copy(values), psets: new Map(Object.entries(renamedPsets)), props: copy(renamedProperties) };
    }

    /** Back to a plain object, null when nothing is left. What equals the original is dropped. */
    function pack({ values, psets, props }, original) {
        const result = {};
        for (const [setName, edits] of values) {
            const kept = [...edits].filter(([name, value]) => {
                const before = original[setName]?.[name];
                return before === undefined ? value !== null && value !== '' : value === null || value !== String(before);
            });
            if (kept.length > 0) {
                result[setName] = Object.fromEntries(kept);
            }
        }
        const lives = (setName, name) => {
            const value = result[setName]?.[name];
            return value === undefined ? original[setName]?.[name] !== undefined : value !== null;
        };
        const renamedProperties = [...props].flatMap(([setName, names]) => {
            const kept = [...names].filter(([from, to]) => from !== to && lives(setName, from));
            return kept.length > 0 ? [[setName, Object.fromEntries(kept)]] : [];
        });
        if (renamedProperties.length > 0) {
            result.renamedProperties = Object.fromEntries(renamedProperties);
        }
        const namesOf = setName => Object.keys({ ...original[setName], ...result[setName] });
        const renamedPsets = [...psets].filter(([from, to]) => from !== to && namesOf(from).some(name => lives(from, name)));
        if (renamedPsets.length > 0) {
            result.renamedPsets = Object.fromEntries(renamedPsets);
        }
        return Object.keys(result).length > 0 ? result : null;
    }

    /**
     * Property sets as they will be in the saved file.
     * @returns {object|null} null when two sets or two properties would end with the same name
     */
    function compose(original, changes) {
        if (!changes) {
            return original;
        }
        const { renamedPsets = NOTHING, renamedProperties = NOTHING, ...values } = changes;
        const result = {};
        for (const setName of new Set([...Object.keys(original), ...Object.keys(values)])) {
            const renames = renamedProperties[setName];
            let set = original[setName];
            if (values[setName] || renames) {
                set = {};
                for (const [name, value] of Object.entries({ ...original[setName], ...values[setName] })) {
                    if (value === null) {
                        continue;
                    }
                    const finalName = renames?.[name] ?? name;
                    if (Object.hasOwn(set, finalName)) {
                        return null;
                    }
                    set[finalName] = value;
                }
                if (Object.keys(set).length === 0) {
                    continue;
                }
            }
            const finalName = renamedPsets[setName] ?? setName;
            if (Object.hasOwn(result, finalName)) {
                return null;
            }
            result[finalName] = set;
        }
        return result;
    }

    /**
     * Where a name shown in the table comes from. A new name stands for itself,
     * unless it still belongs to something that was renamed away: null then.
     */
    function origin(shownName, names, renames, lives) {
        const found = names.find(name => (renames.get(name) ?? name) === shownName && lives(name));
        if (found !== undefined) {
            return found;
        }
        return renames.has(shownName) ? null : shownName;
    }

    const sameKeys = (a, b) => {
        const names = Object.keys(a);
        return names.length === Object.keys(b).length && names.every(name => Object.hasOwn(b, name));
    };
    const sameNames = (a, b) => sameKeys(a, b) && Object.keys(a).every(name => a[name] === b[name] || sameKeys(a[name], b[name]));

    return class IfcEditStore {
        /** @param {(item: object) => string} fileKeyOf  identity of the file an element is from */
        constructor(fileKeyOf) {
            // the number of the record, because a GUID may be in a file twice
            this.keyOf = item => `${fileKeyOf(item)}|||${item.ifcId}`;
            this.changes = {};
            this.elements = new Map();
            this.done = [];
            this.undone = [];
            this.listeners = new Set();
        }

        /** listener(items, structure) runs after every change; structure = some set or property came or went. */
        onChange(listener) {
            this.listeners.add(listener);
            return () => this.listeners.delete(listener);
        }

        originalOf(item) {
            return this.elements.get(this.keyOf(item))?.original ?? item.propertySets;
        }

        changesOf(item) {
            return this.changes[this.keyOf(item)] ?? null;
        }

        /**
         * One step of the user. `edit(draft, original, item)` changes the draft of every element;
         * returning false leaves the element out.
         * @returns {{changed: number, refused: number}} refused = a name would be there twice
         */
        run(items, edit) {
            const step = [];
            let refused = 0;
            for (const item of items) {
                const key = this.keyOf(item);
                const original = this.originalOf(item);
                const before = this.changes[key] ?? null;
                const draft = unpack(before);
                if (edit(draft, original, item) === false) {
                    refused++;
                    continue;
                }
                const after = pack(draft, original);
                if (compose(original, after) === null) {
                    refused++;
                } else if (JSON.stringify(after) !== JSON.stringify(before)) {
                    step.push({ item, before, after });
                }
            }
            if (step.length > 0) {
                this.done.push(step);
                if (this.done.length > MAX_STEPS) {
                    this.done.shift();
                }
                this.undone = [];
                this.write(step, 'after');
            }
            return { changed: step.length, refused };
        }

        write(step, side) {
            let structure = false;
            for (const { item, [side]: changes } of step) {
                const key = this.keyOf(item);
                if (!this.elements.has(key)) {
                    this.elements.set(key, { item, original: item.propertySets });
                }
                const { original } = this.elements.get(key);
                if (changes) {
                    this.changes[key] = changes;
                } else {
                    delete this.changes[key];
                }
                const sets = compose(original, changes);
                structure ||= !sameNames(item.propertySets, sets);
                item.propertySets = sets;
            }
            const items = step.map(({ item }) => item);
            this.listeners.forEach(listener => listener(items, structure));
        }

        get canUndo() {
            return this.done.length > 0;
        }

        get canRedo() {
            return this.undone.length > 0;
        }

        undo() {
            const step = this.done.pop();
            if (step) {
                this.undone.push(step);
                this.write(step, 'before');
            }
        }

        redo() {
            const step = this.undone.pop();
            if (step) {
                this.done.push(step);
                this.write(step, 'after');
            }
        }

        // =======================
        // EDITS (names as shown in the table)
        // =======================

        /** Finds or prepares the place of a property; null when its name is taken by a rename. */
        static place(draft, original, psetName, propName) {
            const setNames = [...new Set([...Object.keys(original), ...draft.values.keys()])];
            const livesIn = setName => name => {
                const value = draft.values.get(setName)?.get(name);
                return value === undefined ? original[setName]?.[name] !== undefined : value !== null;
            };
            const propNames = setName => [...new Set([...Object.keys(original[setName] ?? NOTHING), ...(draft.values.get(setName)?.keys() ?? [])])];
            const setName = origin(psetName, setNames, draft.psets,
                name => Object.keys(original[name] ?? NOTHING).length === 0 && !draft.values.has(name) || propNames(name).some(livesIn(name)));
            if (setName === null) {
                return null;
            }
            const names = propNames(setName);
            const lives = livesIn(setName);
            const name = propName === null ? null : origin(propName, names, draft.props.get(setName) ?? new Map(), lives);
            return propName !== null && name === null ? null : {
                setName, name, living: names.filter(lives), exists: name !== null && lives(name),
                write(property, value) {
                    if (!draft.values.has(setName)) {
                        draft.values.set(setName, new Map());
                    }
                    draft.values.get(setName).set(property, value);
                }
            };
        }

        /** @param {(item: object) => boolean} [when]  elements to change, all by default */
        setValue(items, psetName, propName, value, when = () => true) {
            return this.run([...items].filter(when), (draft, original) => {
                const place = IfcEditStore.place(draft, original, psetName, propName);
                place?.write(place.name, value);
                return place !== null;
            });
        }

        deleteProperty(items, psetName, propName) {
            return this.run(items, (draft, original) => {
                const place = IfcEditStore.place(draft, original, psetName, propName);
                if (place?.exists) {
                    place.write(place.name, null);
                }
            });
        }

        deletePset(items, psetName) {
            return this.run(items, (draft, original) => {
                const place = IfcEditStore.place(draft, original, psetName, null);
                place?.living.forEach(name => place.write(name, null));
            });
        }

        renameProperty(items, psetName, propName, newName) {
            return this.run(items.filter(item => item.propertySets[psetName]?.[propName] !== undefined), (draft, original) => {
                const { setName, name } = IfcEditStore.place(draft, original, psetName, propName);
                if (original[setName]?.[name] === undefined) {
                    const added = draft.values.get(setName);
                    if (added.has(newName) || original[setName]?.[newName] !== undefined) {
                        return false;
                    }
                    added.set(newName, added.get(name));
                    added.delete(name);
                    return true;
                }
                if (!draft.props.has(setName)) {
                    draft.props.set(setName, new Map());
                }
                draft.props.get(setName).set(name, newName);
                return true;
            });
        }

        renamePset(items, psetName, newName) {
            return this.run(items.filter(item => item.propertySets[psetName]), (draft, original) => {
                const { setName } = IfcEditStore.place(draft, original, psetName, null);
                if (original[setName] === undefined) {
                    if (draft.values.has(newName) || original[newName]) {
                        return false;
                    }
                    draft.values.set(newName, draft.values.get(setName));
                    draft.values.delete(setName);
                    return true;
                }
                draft.psets.set(setName, newName);
                return true;
            });
        }

        // =======================
        // OVERVIEW
        // =======================

        /**
         * Edit of one cell; the names are as shown in the table.
         * @returns {{psetName: string, propName: string, value: string|null|undefined}|null}
         *          names from the file; value null = deleted, undefined = only renamed
         */
        editOf(item, psetName, propName) {
            const changes = this.changesOf(item);
            if (!changes) {
                return null;
            }
            const { renamedPsets = NOTHING, renamedProperties = NOTHING, ...values } = changes;
            let deleted = null;
            for (const setName of new Set([...Object.keys(values), ...Object.keys(renamedProperties), ...Object.keys(renamedPsets)])) {
                if ((renamedPsets[setName] ?? setName) !== psetName) {
                    continue;
                }
                const renames = renamedProperties[setName] ?? NOTHING;
                for (const [name, value] of Object.entries(values[setName] ?? NOTHING)) {
                    if ((renames[name] ?? name) === propName) {
                        if (value !== null) {
                            return { psetName: setName, propName: name, value };
                        }
                        deleted = { psetName: setName, propName: name, value };
                    }
                }
                const from = Object.keys(renames).find(name => renames[name] === propName);
                if (from !== undefined || renamedPsets[setName] && item.propertySets[psetName]?.[propName] !== undefined) {
                    return { psetName: setName, propName: from ?? propName, value: undefined };
                }
            }
            return deleted;
        }

        /** Properties edited somewhere, [psetName, propName] as shown. */
        editedProperties() {
            const found = new Map();
            const add = (psetName, propName) => found.set(JSON.stringify([psetName, propName]), [psetName, propName]);
            for (const [key, { renamedPsets = NOTHING, renamedProperties = NOTHING, ...values }] of Object.entries(this.changes)) {
                for (const setName of new Set([...Object.keys(values), ...Object.keys(renamedProperties)])) {
                    const renames = renamedProperties[setName] ?? NOTHING;
                    for (const name of new Set([...Object.keys(values[setName] ?? NOTHING), ...Object.keys(renames)])) {
                        add(renamedPsets[setName] ?? setName, renames[name] ?? name);
                    }
                }
                for (const newName of Object.values(renamedPsets)) {
                    Object.keys(this.elements.get(key).item.propertySets[newName]).forEach(name => add(newName, name));
                }
            }
            return [...found.values()];
        }

        /**
         * Changes for the user, the same ones together.
         * @returns {Array<{kind: 'edit'|'add'|'delete'|'renameProperty'|'renamePset', psetName: string, propName: string|null,
         *          before: string|null, after: string|null, items: object[]}>} names are from the file
         */
        list() {
            const groups = new Map();
            const add = (item, kind, psetName, propName, before, after) => {
                const id = JSON.stringify([item.fileId ?? item.fileName, kind, psetName, propName, before, after]);
                if (!groups.has(id)) {
                    groups.set(id, { kind, psetName, propName, before, after, items: [] });
                }
                groups.get(id).items.push(item);
            };
            for (const [key, { renamedPsets = NOTHING, renamedProperties = NOTHING, ...values }] of Object.entries(this.changes)) {
                const { item, original } = this.elements.get(key);
                for (const [psetName, props] of Object.entries(values)) {
                    for (const [propName, after] of Object.entries(props)) {
                        const before = original[psetName]?.[propName] ?? null;
                        const kind = after === null ? 'delete' : before === null ? 'add' : 'edit';
                        add(item, kind, psetName, propName, before, after);
                    }
                }
                for (const [psetName, names] of Object.entries(renamedProperties)) {
                    Object.entries(names).forEach(([from, to]) => add(item, 'renameProperty', psetName, from, from, to));
                }
                Object.entries(renamedPsets).forEach(([from, to]) => add(item, 'renamePset', from, null, from, to));
            }
            return [...groups.values()];
        }

        /** Takes back one line of the overview. */
        revert({ kind, psetName, propName, items }) {
            return this.run(items, draft => {
                if (kind === 'renamePset') {
                    draft.psets.delete(psetName);
                } else {
                    (kind === 'renameProperty' ? draft.props : draft.values).get(psetName)?.delete(propName);
                }
            });
        }

        revertAll() {
            return this.run(Object.keys(this.changes).map(key => this.elements.get(key).item), draft => {
                Object.values(draft).forEach(part => part.clear());
            });
        }

        // =======================
        // FILES
        // =======================

        /** Changes of one file as IfcExport.applyChanges takes them. */
        ofFile(fileKey) {
            const prefix = `${fileKey}|||`;
            return Object.entries(this.changes).filter(([key]) => key.startsWith(prefix)).map(([key, changes]) => {
                const { guid, ifcId } = this.elements.get(key).item;
                return { guid, ifcId, changes };
            });
        }

        /**
         * Work kept from another time, as one step; what was edited since then stays.
         * @param {object[]} items  elements of the file
         * @param {Array<{guid: string, ifcId: string, changes: object}>} saved  from ofFile
         */
        restore(items, saved) {
            const byId = new Map(items.map(item => [item.ifcId, item]));
            const byGuid = new Map(items.map(item => [item.guid, item]));
            const found = new Map();
            let missing = 0;
            for (const { guid, ifcId, changes } of saved) {
                // the records may be numbered differently when the file was exported again
                const item = byId.get(ifcId)?.guid === guid ? byId.get(ifcId) : byGuid.get(guid);
                if (!item) {
                    missing++;
                } else if (!this.changesOf(item)) {
                    found.set(item, changes);
                }
            }
            const result = this.run([...found.keys()], (draft, original, item) => {
                Object.assign(draft, unpack(found.get(item)));
            });
            return { ...result, missing };
        }

        /** Forgets a file that was closed. */
        drop(fileKey) {
            const prefix = `${fileKey}|||`;
            const stays = ({ item }) => !this.keyOf(item).startsWith(prefix);
            for (const key of [...this.elements.keys()].filter(key => key.startsWith(prefix))) {
                this.elements.delete(key);
                delete this.changes[key];
            }
            this.done = this.done.map(step => step.filter(stays)).filter(step => step.length > 0);
            this.undone = this.undone.map(step => step.filter(stays)).filter(step => step.length > 0);
        }
    };
})();

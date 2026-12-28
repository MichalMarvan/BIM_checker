/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
/**
 * IfcExport — writes property edits back into an IFC file.
 *
 * Only the records that really change are rewritten; everything else keeps its original
 * text. Output rules come from ISO 10303-21 (string escaping, REAL literals) and the IFC
 * schema (attribute counts, owner history, GlobalId range).
 */
window.IfcExport = (function() {
    'use strict';

    const { splitParams } = window.ViewerParser;

    // =======================
    // STEP LITERALS
    // =======================

    function encodeString(value) {
        return String(value ?? '')
            .replace(/\\/g, '\\\\')
            .replace(/'/g, "''")
            .replace(/[^\x20-\x7e]+/gu, run => {
                let out = '';
                let wide = null;
                for (const char of run) {
                    const code = char.codePointAt(0);
                    const isWide = code > 0xffff;
                    if (isWide !== wide) {
                        out += (wide === null ? '' : '\\X0\\') + (isWide ? '\\X4\\' : '\\X2\\');
                        wide = isWide;
                    }
                    out += code.toString(16).toUpperCase().padStart(isWide ? 8 : 4, '0');
                }
                return `${out}\\X0\\`;
            });
    }

    const quote = value => `'${encodeString(value)}'`;

    /** Whole-string number → STEP literals, or null. Digits are kept as typed. */
    function parseNumber(value) {
        const text = String(value).trim().replace(/^([+-]?\d+),(\d+)$/, '$1.$2');
        const match = text.match(/^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i);
        if (!match || !(match[2] || match[3])) {
            return null;
        }
        const [, sign, whole, fraction = '', exponent] = match;
        const integral = whole !== '' && exponent === undefined && /^0*$/.test(fraction);
        return {
            number: Number(text),
            real: `${sign}${whole || '0'}.${fraction}${exponent === undefined ? '' : `E${exponent}`}`,
            integer: integral ? sign + whole : null
        };
    }

    function parseLogical(value) {
        const text = String(value).trim().toUpperCase();
        if (['TRUE', 'T', '1'].includes(text)) {
            return 'T';
        }
        if (['FALSE', 'F', '0'].includes(text)) {
            return 'F';
        }
        if (['UNKNOWN', 'U'].includes(text)) {
            return 'U';
        }
        return null;
    }

    /** IfcLabel and IfcIdentifier are limited to 255 characters, IfcText is not. */
    function textValue(type, value) {
        const limited = type === 'IFCLABEL' || type === 'IFCIDENTIFIER';
        return `${limited && value.length > 255 ? 'IFCTEXT' : type}(${quote(value)})`;
    }

    /** Typed literal for a value that has no type yet. */
    function inferValue(value) {
        if (value === '') {
            return '$';
        }
        if (/^(true|false)$/i.test(value)) {
            return `IFCBOOLEAN(.${parseLogical(value)}.)`;
        }
        // "007" or "1.NP" are codes, not numbers.
        if (/^[+-]?(0|[1-9]\d*)(\.\d+)?(e[+-]?\d+)?$/i.test(value)) {
            return `IFCREAL(${parseNumber(value).real})`;
        }
        return textValue('IFCLABEL', value);
    }

    const typeOf = literal => literal?.match(/^IFC\w+/i)?.[0].toUpperCase();

    const isText = type => /^IFC(LABEL|TEXT|IDENTIFIER)$/.test(type);
    const INTEGER_TYPE = /INTEGER|COUNT|TIMESTAMP|DAYIN|MONTHIN/;

    /** The general type to use when a value does not fit the restricted one. */
    function widenType(type, number) {
        if (type === 'IFCNORMALISEDRATIOMEASURE' && (number < 0 || number > 1)) {
            return 'IFCRATIOMEASURE';
        }
        if (type.startsWith('IFCPOSITIVE') && number <= 0) {
            return type.replace('POSITIVE', '');
        }
        if (type.startsWith('IFCNONNEGATIVE') && number < 0) {
            return type.replace('NONNEGATIVE', '');
        }
        return type;
    }

    /** New typed literal that keeps the type of `current` whenever the value allows it. */
    function convertValue(current, value) {
        const match = String(current || '').trim().match(/^(IFC\w+)\s*\(([\s\S]*)\)$/i);
        if (!match) {
            return inferValue(value);
        }
        const type = match[1].toUpperCase();
        const inner = match[2].trim();

        if (inner.startsWith("'")) {
            return textValue(type, value);
        }
        if (value === '') {
            return '$';
        }
        if (/^\.\w+\.$/.test(inner)) {
            const logical = parseLogical(value);
            const fits = logical && (logical !== 'U' || type === 'IFCLOGICAL');
            return fits ? `${type}(.${logical}.)` : inferValue(value);
        }
        const parsed = inner.startsWith('(') ? null : parseNumber(value);
        if (!parsed) {
            return inferValue(value);
        }
        const fitting = widenType(type, parsed.number);
        if (!INTEGER_TYPE.test(fitting)) {
            return `${fitting}(${parsed.real})`;
        }
        return parsed.integer === null ? `IFCREAL(${parsed.real})` : `${fitting}(${parsed.integer})`;
    }

    // 128 random bits in the IFC base64 alphabet: the first character carries only 2 bits.
    function generateGuid() {
        const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$';
        const bytes = crypto.getRandomValues(new Uint8Array(22));
        return Array.from(bytes, (byte, i) => alphabet[byte & (i === 0 ? 3 : 63)]).join('');
    }

    /**
     * What would happen to a value written over a property of the given kind (see valueKind in viewer-parser.js).
     * @returns {'retype'|'refused'|null} null = it fits
     */
    function misfit(kind, value) {
        if (kind === 'complex') {
            return 'refused';
        }
        if (!kind || value === '') {
            return null;
        }
        const fits = Array.isArray(kind)
            ? value.split(/\s*,\s+/).every(item => kind.includes(item))
            : { number: () => parseNumber(value), integer: () => parseNumber(value)?.integer, logical: () => parseLogical(value) }[kind]?.();
        return fits ? null : 'retype';
    }

    // =======================
    // RECORDS
    // =======================

    class StepRecord {
        constructor(id, type, params, start = -1, end = -1) {
            this.id = id;
            this.type = type;
            this.rawParams = params;
            this.start = start;
            this.end = end;
            this.dirty = false;
            this.removed = false;
            this.splitParts = null;
        }
        get parts() {
            return (this.splitParts ??= splitParams(this.rawParams));
        }
        get params() {
            return this.dirty ? this.parts.join(',') : this.rawParams;
        }
        get text() {
            return `#${this.id}=${this.type}(${this.params});`;
        }
        set(index, value) {
            this.parts[index] = value;
            this.dirty = true;
        }
        refs(index) {
            return (this.parts[index] || '').match(/#\d+/g)?.map(ref => ref.slice(1)) || [];
        }
        string(index) {
            return window.ViewerParser.unquoteParam(this.parts[index]);
        }
    }

    const HEAD = /^#(\d+)\s*=\s*([A-Za-z]\w*)\s*\(/;
    const INNER_START = /'(?:[^']|'')*'|(#\d+\s*=)/g;
    const ROOTED = /^\s*'(?:[^']|'')*'\s*,\s*(?:\$|#\d+)\s*,/;
    const RELEVANT = /^IFC(OWNERHISTORY|PROPERTY\w*|QUANTITY\w*|COMPLEXPROPERTY|PHYSICALCOMPLEXQUANTITY|\w*PROPERTIES|\w*RELATIONSHIP)$/;

    /** Calls onRecord(text, start, end) for every `...;` outside strings and comments. */
    function scanRecords(content, onRecord) {
        const stop = /['/;]/g;
        let text = '';
        let segment = 0;
        let start = 0;
        const flush = to => {
            const part = content.slice(segment, to);
            if (text === '') {
                start = segment + (part.length - part.trimStart().length);
            }
            text = text === '' ? part.trimStart() : text + part;
        };
        for (let match = stop.exec(content); match; match = stop.exec(content)) {
            const at = match.index;
            if (match[0] === "'") {
                const close = content.indexOf("'", at + 1);
                stop.lastIndex = close === -1 ? content.length : close + 1;
            } else if (match[0] === '/') {
                if (content[at + 1] !== '*') {
                    continue;
                }
                flush(at);
                const close = content.indexOf('*/', at + 2);
                segment = stop.lastIndex = close === -1 ? content.length : close + 2;
            } else {
                flush(at);
                onRecord(text.trimEnd(), start, at + 1);
                text = '';
                segment = at + 1;
            }
        }
    }

    class IfcModel {
        constructor(content) {
            this.content = content;
            this.isText = typeof content === 'string';
            this.records = new Map();
            this.added = [];
            this.byGuid = new Map();
            this.maxId = 0;
            this.insertAt = -1;
            this.ownerHistory = null;
            this.schema = (this.slice(0, 1048576).match(/FILE_SCHEMA\s*\(\s*\(\s*'([^']*)'/i)?.[1] || '').toUpperCase();
            this.setLinks = new Map();
            this.linksOf = new Map();
            this.propertyUse = new Map();
            this.samples = null;
            // records that may leave the file when all the edits are done
            this.leftOver = [];
            this.retyped = [];
            this.read();
            this.indexSets();
        }

        /** Part of the original; positions in bytes are used for content that is not a string. */
        slice(from, to) {
            return this.isText ? this.content.slice(from, to) : new TextDecoder().decode(this.content.subarray(from, to));
        }

        read() {
            let inData = false;
            const onRecord = (text, start, end) => {
                if (!inData) {
                    inData = /^DATA\s*(\(|$)/i.test(text);
                    return;
                }
                if (/^ENDSEC$/i.test(text)) {
                    inData = false;
                    this.insertAt = start;
                    return;
                }
                this.readRecord(text, start, end);
            };
            if (this.isText) {
                scanRecords(this.content, onRecord);
                return;
            }
            // One character for every byte keeps the positions; names are decoded properly afterwards.
            let offset = 0;
            for (const piece of IFCText.pieces(this.content, 'latin1')) {
                scanRecords(piece, (text, start, end) => {
                    const [from, to] = [offset + start, offset + end];
                    if (/[^\x00-\x7f]/.test(text)) {
                        scanRecords(this.slice(from, to), decoded => onRecord(decoded, from, to));
                    } else {
                        onRecord(IFCText.detach(text), from, to);
                    }
                });
                offset += piece.length;
            }
        }

        lastPosition(text, from, to) {
            if (this.isText) {
                return this.content.lastIndexOf(text, to);
            }
            return from + new TextDecoder('latin1').decode(this.content.subarray(from, to)).lastIndexOf(text);
        }

        readRecord(text, start, end) {
            const head = HEAD.exec(text);
            if (!head) {
                return;
            }
            this.maxId = Math.max(this.maxId, Number(head[1]));
            // A record without `);` swallowed the next one: only the last one is usable.
            if (text.indexOf('=', head[0].length) !== -1) {
                INNER_START.lastIndex = head[0].length;
                for (let m = INNER_START.exec(text); m; m = INNER_START.exec(text)) {
                    if (m[1]) {
                        const inner = text.slice(m.index);
                        this.readRecord(inner, this.lastPosition(m[1], start, end), end);
                        return;
                    }
                }
            }
            if (!text.endsWith(')')) {
                return;
            }
            const [, id, rawType] = head;
            const type = rawType.toUpperCase();
            const params = text.slice(head[0].length, -1);
            const rooted = ROOTED.test(params);
            if (!rooted && !RELEVANT.test(type)) {
                return;
            }

            const record = new StepRecord(id, type, params, start, end);
            this.records.set(id, record);
            if (type === 'IFCOWNERHISTORY') {
                this.ownerHistory ??= `#${id}`;
            }
            if (rooted && isObject(record) && !this.byGuid.has(record.string(0))) {
                this.byGuid.set(record.string(0), record);
            }
        }

        /** Which objects use which set, and how many sets use each property. */
        indexSets() {
            for (const record of this.records.values()) {
                if (record.type === 'IFCRELDEFINESBYPROPERTIES') {
                    for (const setId of record.refs(5)) {
                        for (const objectId of record.refs(4)) {
                            this.link(setId, objectId, record);
                        }
                    }
                } else if (isTypeObject(record)) {
                    for (const setId of record.refs(5)) {
                        this.link(setId, record.id, record);
                    }
                } else if (/^IFC(COMPLEXPROPERTY|PHYSICALCOMPLEXQUANTITY|PROPERTYSET|ELEMENTQUANTITY|\w*PROPERTIES)$/.test(record.type)) {
                    for (const ref of record.rawParams.match(/#\d+/g) || []) {
                        this.use(ref.slice(1), 1);
                    }
                }
            }
        }

        link(setId, objectId, via) {
            if (!this.setLinks.has(setId)) {
                this.setLinks.set(setId, new Map());
            }
            const links = this.setLinks.get(setId);
            if (!links.has(objectId)) {
                links.set(objectId, new Set());
            }
            links.get(objectId).add(via);
            if (!this.linksOf.has(objectId)) {
                this.linksOf.set(objectId, new Set());
            }
            this.linksOf.get(objectId).add(setId);
        }

        unlink(setId, objectId) {
            this.setLinks.get(setId).delete(objectId);
            this.linksOf.get(objectId).delete(setId);
        }

        use(propertyId, delta) {
            this.propertyUse.set(propertyId, (this.propertyUse.get(propertyId) || 0) + delta);
        }

        add(type, parts) {
            const record = new StepRecord(String(++this.maxId), type, '');
            record.splitParts = parts;
            record.dirty = true;
            this.records.set(record.id, record);
            this.added.push(record);
            return record;
        }

        ownerOf(record) {
            return /^#\d+$/.test(record.parts[1]) ? record.parts[1] : this.ownerHistory || '$';
        }

        /** Sets of an object by name; the last one first, because that one is displayed. */
        setsOf(objectId, name) {
            return [...(this.linksOf.get(objectId) || [])]
                .map(id => this.records.get(id))
                .filter(record => record && isSet(record) && record.string(2) === name)
                .reverse();
        }

        propertiesOf(set) {
            return set.refs(listIndex(set)).map(id => this.records.get(id)).filter(Boolean);
        }

        findProperty(set, name) {
            return this.propertiesOf(set).find(property => property.string(0) === name) || null;
        }

        /** Value of the same property elsewhere in the file: a new one should get the same type. */
        sampleOf(setName, name) {
            if (!this.samples) {
                this.samples = new Map();
                for (const set of this.records.values()) {
                    if (set.type !== 'IFCPROPERTYSET') {
                        continue;
                    }
                    for (const property of this.propertiesOf(set)) {
                        const id = JSON.stringify([set.string(2), property.string(0)]);
                        const parts = property.start >= 0 ? splitParams(property.rawParams) : [];
                        if (/^IFCPROPERTY(SINGLE|ENUMERATED)VALUE$/.test(property.type) && (parts[2] || '$') !== '$' && !this.samples.has(id)) {
                            this.samples.set(id, { type: parts[2].startsWith('(') ? 'IFCPROPERTYENUMERATEDVALUE' : 'IFCPROPERTYSINGLEVALUE', parts });
                        }
                    }
                }
            }
            return this.samples.get(JSON.stringify([setName, name])) || null;
        }

        /** Takes records out of the file unless something that stays still points to them. */
        remove(ids) {
            const candidates = new Set(ids.filter(id => this.records.has(id)));
            const keep = record => {
                for (const ref of record.params.match(/#\d+/g) || []) {
                    const id = ref.slice(1);
                    if (candidates.delete(id)) {
                        keep(this.records.get(id));
                    }
                }
            };
            const staying = [...this.records.values()].filter(record => !candidates.has(record.id));
            staying.filter(record => !record.removed && !/^IFC(PROPERTYSINGLEVALUE|QUANTITY\w+|OWNERHISTORY)$/.test(record.type)).forEach(keep);
            for (const id of candidates) {
                const record = this.records.get(id);
                record.removed = record.dirty = true;
            }
        }

        display(property) {
            if (property.type.startsWith('IFCQUANTITY')) {
                return property.parts[3];
            }
            return window.ViewerParser.parseProperty(property, this.records)?.value ?? '';
        }

        /** Edited file: a string from a string, otherwise a Blob. */
        write() {
            const eol = /\r\n/.test(this.slice(0, 2000)) ? '\r\n' : '\n';
            const original = (from, to) => (this.isText ? this.content.slice(from, to) : this.content.subarray(from, to));
            const join = parts => (this.isText ? parts.join('') : new Blob(parts));
            const changed = [...this.records.values()].filter(r => r.dirty && r.start >= 0).sort((a, b) => a.start - b.start);
            const added = this.added.filter(record => !record.removed);
            if (changed.length === 0 && added.length === 0) {
                return join([this.content]);
            }
            if (added.length > 0 && this.insertAt === -1) {
                throw new Error('ENDSEC');
            }

            const pieces = [];
            let position = 0;
            for (const record of changed) {
                pieces.push(original(position, record.start));
                position = record.end;
                if (record.removed) {
                    position += this.slice(position, position + 2).match(/^\r?\n/)?.[0].length ?? 0;
                } else {
                    pieces.push(record.text);
                }
            }
            if (added.length > 0) {
                const before = this.slice(Math.max(position, this.insertAt - 200), this.insertAt);
                pieces.push(original(position, this.insertAt), /\n\s*$/.test(before) ? '' : eol, ...added.map(record => record.text + eol));
                position = this.insertAt;
            }
            pieces.push(original(position));
            return join(pieces);
        }
    }

    const isSet = record => record.type === 'IFCPROPERTYSET' || record.type === 'IFCELEMENTQUANTITY';
    const isTypeObject = record => /^IFC((?!REL)\w*TYPE|TYPEOBJECT|TYPEPRODUCT|DOORSTYLE|WINDOWSTYLE)$/.test(record.type) && record.parts.length >= 6;
    /** Objects that can carry property sets, as opposed to relations, sets, materials, persons... */
    const isObject = record => record.parts.length >= 5
        && !/^IFC(REL|PROPERTY|QUANTITY|MATERIAL|PERSON|ELEMENTQUANTITY|\w*PROPERTIES$)/.test(record.type);
    const listIndex = set => set.type === 'IFCELEMENTQUANTITY' ? 5 : 4;
    const refList = ids => `(${ids.map(id => `#${id}`).join(',')})`;

    // =======================
    // PROPERTIES AND QUANTITIES
    // =======================

    function quantityType(name) {
        if (/area/i.test(name)) {
            return 'IFCQUANTITYAREA';
        }
        if (/volume/i.test(name)) {
            return 'IFCQUANTITYVOLUME';
        }
        if (/weight|mass/i.test(name)) {
            return 'IFCQUANTITYWEIGHT';
        }
        if (/count|number/i.test(name)) {
            return 'IFCQUANTITYCOUNT';
        }
        if (/time|duration/i.test(name)) {
            return 'IFCQUANTITYTIME';
        }
        return 'IFCQUANTITYLENGTH';
    }

    function quantityLiteral(type, value) {
        const parsed = parseNumber(value);
        return type === 'IFCQUANTITYCOUNT' && parsed.integer !== null ? parsed.integer : parsed.real;
    }

    function addProperty(model, inQuantitySet, setName, name, value) {
        if (!inQuantitySet) {
            const sample = model.sampleOf(setName, name);
            const list = sample?.type === 'IFCPROPERTYENUMERATEDVALUE' ? convertList(model, sample, value) : null;
            if (list) {
                return model.add(sample.type, [quote(name), '$', list, sample.parts[3] ?? '$']);
            }
            const literal = convertValue(sample?.parts[2], value);
            const sameType = sample && typeOf(literal) === typeOf(sample.parts[2]);
            return model.add('IFCPROPERTYSINGLEVALUE', [quote(name), '$', literal, sameType ? sample.parts[3] ?? '$' : '$']);
        }
        const type = quantityType(name);
        const parts = [quote(name), '$', '$', quantityLiteral(type, value)];
        if (!model.schema.startsWith('IFC2X')) {
            parts.push('$');
        }
        return model.add(type, parts);
    }

    /** @returns {string|null} type of the value in the file */
    const valueType = property => (property.type === 'IFCPROPERTYSINGLEVALUE' ? typeOf(property.parts[2]) ?? null : property.type);

    function setValue(model, property, value) {
        if (property.type.startsWith('IFCQUANTITY')) {
            property.set(3, quantityLiteral(property.type, value));
            return;
        }
        if (property.type === 'IFCPROPERTYSINGLEVALUE') {
            const next = convertValue(property.parts[2], value);
            property.set(2, next);
            if (/^IFC(LABEL|TEXT|BOOLEAN)\(/.test(next)) {
                property.set(3, '$');
            }
            return;
        }
        if (property.type === 'IFCPROPERTYENUMERATEDVALUE' || property.type === 'IFCPROPERTYLISTVALUE') {
            const list = convertList(model, property, value);
            if (list) {
                property.set(2, list);
                return;
            }
        }
        // The edited text no longer fits the property kind: keep the value, as a single one.
        const [name, description] = property.parts;
        property.type = 'IFCPROPERTYSINGLEVALUE';
        property.splitParts = [name, description, inferValue(value), '$'];
        property.dirty = true;
    }

    function convertList(model, property, value) {
        const current = splitParams((property.parts[2] || '').replace(/^\(|\)$/g, ''));
        if (value === '' || !typeOf(current[0])) {
            return null;
        }
        const items = value.split(/\s*,\s+/).map(item => convertValue(current[0], item));
        if (items.some(item => typeOf(item) !== typeOf(current[0]))) {
            return null;
        }
        const enumeration = property.type === 'IFCPROPERTYENUMERATEDVALUE' && model.records.get(property.refs(3)[0]);
        if (enumeration) {
            const allowed = splitParams(enumeration.parts[1].replace(/^\(|\)$/g, ''));
            if (!items.every(item => allowed.includes(item))) {
                return null;
            }
        }
        return `(${items.join(',')})`;
    }

    // =======================
    // PLANNING
    // =======================

    /** @returns {string|null} why the value cannot be written there */
    function refusal(property, inQuantitySet, value) {
        if (inQuantitySet && !parseNumber(value)) {
            return 'not-a-number';
        }
        if (property && /^IFC(COMPLEXPROPERTY|PHYSICALCOMPLEXQUANTITY)$/.test(property.type)) {
            return 'complex-property';
        }
        return null;
    }

    /** Edits delete everything the set has. */
    const isEmptied = (model, set, edits = {}) => model.propertiesOf(set).every(property => edits[property.string(0)] === null);

    const isQuantitySetName = name => /^Qto_/.test(name) || name === 'BaseQuantities';

    /**
     * Turns the edits of one object into changes of its existing sets (plan) and new sets (created).
     */
    function planObject(model, object, changes, plan, created, skip) {
        const { renamedPsets = {}, renamedProperties = {}, ...edits } = changes;
        const names = new Set([...Object.keys(edits), ...Object.keys(renamedPsets), ...Object.keys(renamedProperties)]);

        for (const setName of names) {
            const sets = model.setsOf(object.id, setName);
            const fresh = {};
            const changeOf = set => {
                if (!plan.has(set)) {
                    plan.set(set, new Map());
                }
                const byObject = plan.get(set);
                if (!byObject.has(object)) {
                    byObject.set(object, { name: null, values: {}, renames: {}, added: {}, removed: [] });
                }
                return byObject.get(object);
            };
            const holder = name => sets.find(set => model.findProperty(set, name));

            for (const [name, rawValue] of Object.entries(edits[setName] || {})) {
                if (rawValue === null) {
                    // every set of that name, otherwise an older value would appear instead
                    const holders = sets.filter(set => model.findProperty(set, name));
                    holders.forEach(set => changeOf(set).removed.push(name));
                    if (holders.length === 0) {
                        skip(object, setName, name, 'not-found');
                    }
                    continue;
                }
                const value = String(rawValue ?? '');
                const set = holder(name) || sets[0];
                const property = set ? model.findProperty(set, name) : null;
                if (property ? model.display(property) === value : value === '') {
                    continue;
                }
                const inQuantitySet = set ? set.type === 'IFCELEMENTQUANTITY' : false;
                const reason = refusal(property, inQuantitySet, value);
                if (reason) {
                    skip(object, setName, name, reason);
                } else if (property) {
                    changeOf(set).values[name] = value;
                } else if (set) {
                    changeOf(set).added[name] = value;
                } else {
                    fresh[name] = value;
                }
            }

            for (const [from, to] of Object.entries(renamedProperties[setName] || {})) {
                const set = holder(from);
                const change = set ? changeOf(set) : null;
                const added = sets.map(s => plan.get(s)?.get(object)?.added).find(a => a?.[from] !== undefined) || fresh;
                const taken = (holder(to) && edits[setName]?.[to] !== null) || added[to] !== undefined || (change && Object.values(change.renames).includes(to));
                if (!set && added[from] === undefined) {
                    skip(object, setName, from, 'not-found');
                } else if (taken) {
                    skip(object, setName, from, 'name-exists');
                } else if (set) {
                    change.renames[from] = to;
                } else {
                    added[to] = added[from];
                    delete added[from];
                }
            }

            let finalName = setName;
            if (renamedPsets[setName] !== undefined) {
                if (model.setsOf(object.id, renamedPsets[setName]).some(set => !isEmptied(model, set, edits[renamedPsets[setName]]))) {
                    skip(object, setName, null, 'name-exists');
                } else if (sets.length === 0 && Object.keys(fresh).length === 0) {
                    skip(object, setName, null, 'not-found');
                } else {
                    finalName = renamedPsets[setName];
                    for (const set of sets) {
                        changeOf(set).name = finalName;
                    }
                }
            }
            if (Object.keys(fresh).length > 0) {
                created.push({ object, name: finalName, properties: fresh });
            }
        }
    }

    // =======================
    // APPLYING
    // =======================

    /** Gives `objects` their own copy of a set that other objects use too. */
    function detachSet(model, set, objects) {
        const copy = model.add(set.type, [...set.parts]);
        copy.set(0, `'${generateGuid()}'`);
        for (const id of set.refs(listIndex(set))) {
            model.use(id, 1);
        }

        const ids = new Set(objects.map(object => object.id));
        const carriers = new Set(objects.flatMap(object => [...model.setLinks.get(set.id).get(object.id)]));
        const retarget = text => text.replace(new RegExp(`#${set.id}\\b`), `#${copy.id}`);
        for (const carrier of carriers) {
            const related = carrier.type === 'IFCRELDEFINESBYPROPERTIES' ? carrier.refs(4) : [];
            const staying = related.filter(id => !ids.has(id));
            if (staying.length === 0) {
                carrier.set(5, retarget(carrier.parts[5]));
                for (const object of objects) {
                    model.link(copy.id, object.id, carrier);
                }
                continue;
            }
            const leaving = related.filter(id => ids.has(id));
            carrier.set(4, refList(staying));
            const parts = [...carrier.parts];
            parts[0] = `'${generateGuid()}'`;
            parts[4] = refList(leaving);
            parts[5] = retarget(parts[5]);
            const relation = model.add(carrier.type, parts);
            for (const id of leaving) {
                for (const setId of carrier.refs(5)) {
                    if (setId === set.id) {
                        continue;
                    }
                    model.setLinks.get(setId)?.get(id)?.delete(carrier);
                    model.link(setId, id, relation);
                }
                model.link(copy.id, id, relation);
            }
        }
        for (const object of objects) {
            model.unlink(set.id, object.id);
        }
        return copy;
    }

    /** Takes a set away from `objects`; a set nobody uses leaves the file with its properties. */
    function removeSet(model, set, objects) {
        const ids = new Set(objects.map(object => object.id));
        const own = new RegExp(`#${set.id}(?!\\d)`);
        const withoutSet = text => (own.test(text) ? refList(text.match(/#\d+/g).map(ref => ref.slice(1)).filter(id => id !== set.id)) : text);
        const carriers = new Set(objects.flatMap(object => [...model.setLinks.get(set.id).get(object.id)]));
        const unused = [];
        for (const carrier of carriers) {
            if (carrier.type !== 'IFCRELDEFINESBYPROPERTIES') {
                const rest = withoutSet(carrier.parts[5]);
                carrier.set(5, rest === '()' ? '$' : rest);
                continue;
            }
            const others = carrier.refs(5).filter(id => id !== set.id);
            const staying = carrier.refs(4).filter(id => !ids.has(id));
            if (staying.length > 0 && others.length > 0) {
                // the objects that leave keep the other sets of the relation
                const relation = model.add(carrier.type, [...carrier.parts]);
                relation.set(0, `'${generateGuid()}'`);
                relation.set(4, refList(carrier.refs(4).filter(id => ids.has(id))));
                relation.set(5, relation.parts[5].replace(/\([^()]*\)/, refList(others)));
                for (const id of relation.refs(4)) {
                    for (const other of others) {
                        model.setLinks.get(other)?.get(id)?.delete(carrier);
                        model.link(other, id, relation);
                    }
                }
                carrier.set(4, refList(staying));
            } else if (staying.length > 0) {
                carrier.set(4, refList(staying));
            } else if (others.length > 0) {
                carrier.set(5, carrier.parts[5].replace(/\([^()]*\)/, refList(others)));
            } else {
                unused.push(carrier.id);
            }
        }
        for (const object of objects) {
            model.unlink(set.id, object.id);
        }
        if (model.setLinks.get(set.id).size === 0) {
            unused.push(set.id);
            for (const id of set.refs(listIndex(set))) {
                model.use(id, -1);
                model.leftOver.push(id);
            }
        }
        model.leftOver.push(...unused);
    }

    function removeProperties(model, set, names) {
        const index = listIndex(set);
        const gone = new Set(model.propertiesOf(set).filter(property => names.includes(property.string(0))).map(property => property.id));
        set.set(index, refList(set.refs(index).filter(id => !gone.has(id))));
        for (const id of gone) {
            model.use(id, -1);
            model.leftOver.push(id);
        }
    }

    /** Property of `set` that is safe to change: a copy when another set uses the same one. */
    function ownProperty(model, set, name) {
        const property = model.findProperty(set, name);
        if (model.propertyUse.get(property.id) <= 1) {
            return property;
        }
        const copy = model.add(property.type, [...property.parts]);
        const index = listIndex(set);
        set.set(index, refList(set.refs(index).map(id => id === property.id ? copy.id : id)));
        model.use(property.id, -1);
        model.use(copy.id, 1);
        return copy;
    }

    function changeSet(model, set, change, objects) {
        if (change.removed.length > 0) {
            removeProperties(model, set, change.removed);
        }
        for (const name of new Set([...Object.keys(change.values), ...Object.keys(change.renames)])) {
            const property = ownProperty(model, set, name);
            if (change.values[name] !== undefined) {
                const before = valueType(property);
                setValue(model, property, change.values[name]);
                const after = valueType(property);
                if (before !== null && after !== null && before !== after && !(isText(before) && isText(after))) {
                    model.retyped.push(...objects.map(object => ({ guid: object.string(0), pset: set.string(2), property: name, from: before, to: after })));
                }
            }
            if (change.renames[name] !== undefined) {
                property.set(0, quote(change.renames[name]));
            }
        }
        const added = Object.entries(change.added)
            .map(([name, value]) => addProperty(model, set.type === 'IFCELEMENTQUANTITY', set.string(2), name, value).id);
        if (added.length > 0) {
            for (const id of added) {
                model.use(id, 1);
            }
            set.set(listIndex(set), refList([...set.refs(listIndex(set)), ...added]));
        }
        if (change.name !== null) {
            set.set(2, quote(change.name));
        }
    }

    const isEmptyChange = change => change.name === null
        && [change.values, change.renames, change.added, change.removed].every(part => Object.keys(part).length === 0);

    function applyPlan(model, plan) {
        for (const [set, byObject] of plan) {
            const groups = new Map();
            for (const [object, change] of byObject) {
                if (isEmptyChange(change)) {
                    continue;
                }
                const key = JSON.stringify([change.name, ...[change.values, change.renames, change.added].map(part => Object.entries(part).sort()), [...change.removed].sort()]);
                if (!groups.has(key)) {
                    groups.set(key, { change, objects: [] });
                }
                groups.get(key).objects.push(object);
            }
            for (const { change, objects } of groups.values()) {
                const leaves = model.propertiesOf(set).some(property => !change.removed.includes(property.string(0)));
                if (change.removed.length > 0 && !leaves && Object.keys(change.added).length === 0) {
                    removeSet(model, set, objects);
                    continue;
                }
                const sharedWithOthers = model.setLinks.get(set.id).size > objects.length;
                changeSet(model, sharedWithOthers ? detachSet(model, set, objects) : set, change, objects);
            }
        }
    }

    function createSet(model, { object, name, properties }) {
        const entries = Object.entries(properties);
        const asQuantities = isQuantitySetName(name) && entries.every(([, value]) => parseNumber(value));
        const list = refList(entries.map(([key, value]) => addProperty(model, asQuantities, name, key, value).id));
        const owner = model.ownerOf(object);
        const root = [`'${generateGuid()}'`, owner, quote(name), '$'];
        const set = asQuantities
            ? model.add('IFCELEMENTQUANTITY', [...root, '$', list])
            : model.add('IFCPROPERTYSET', [...root, list]);
        if (isTypeObject(object)) {
            object.set(5, refList([...object.refs(5), set.id]));
        } else {
            model.add('IFCRELDEFINESBYPROPERTIES', [`'${generateGuid()}'`, owner, '$', '$', `(#${object.id})`, `#${set.id}`]);
        }
    }

    /**
     * @param {string} content - IFC file text
     * @param {Array<{guid: string, ifcId?: string, changes: object}>} edits - `changes` has the shape
     *        { psetName: { property: value | null to delete }, renamedPsets: { old: new }, renamedProperties: { psetName: { old: new } } },
     *        always keyed by the original names
     * @returns {{content: string, skipped: Array<{guid: string, pset: string|null, property: string|null, reason: string}>,
     *          retyped: Array<{guid: string, pset: string, property: string, from: string, to: string}>}} retyped = the value did not fit the type it had
     */
    function applyChanges(content, edits) {
        const model = new IfcModel(content);
        const plan = new Map();
        const created = [];
        const skipped = [];

        for (const { guid, ifcId, changes } of edits) {
            const exact = model.records.get(String(ifcId));
            const object = exact && isObject(exact) && exact.string(0) === guid ? exact : model.byGuid.get(guid);
            if (!object) {
                skipped.push({ guid, pset: null, property: null, reason: 'not-found' });
                continue;
            }
            planObject(model, object, changes, plan, created, (_object, pset, property, reason) => {
                skipped.push({ guid, pset, property, reason });
            });
        }

        applyPlan(model, plan);
        for (const set of created) {
            createSet(model, set);
        }
        if (model.leftOver.length > 0) {
            model.remove(model.leftOver);
        }
        return { content: model.write(), skipped, retyped: model.retyped };
    }

    return Object.freeze({ applyChanges, misfit, encodeString, generateGuid });
})();

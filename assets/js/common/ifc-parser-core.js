/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2025 Michal Marvan */
/**
 * IFCParserCore — synchronous IFC STEP parser for IDS validation.
 *
 * Besides the legacy fields consumed by the UI, each returned entity carries
 * the raw STEP parameters and normalized IDS data (properties, relations,
 * classifications and materials). This keeps semantic validation identical in
 * the main thread and workers and avoids reparsing the IFC for every IDS facet.
 */
(function(global) {
    'use strict';

    const RELATION_TYPES = new Set([
        'IFCRELAGGREGATES',
        'IFCRELASSIGNSTOGROUP',
        'IFCRELCONTAINEDINSPATIALSTRUCTURE',
        'IFCRELNESTS',
        'IFCRELVOIDSELEMENT',
        'IFCRELFILLSELEMENT'
    ]);

    const PREFIX_FACTORS = {
        EXA: 1e18, PETA: 1e15, TERA: 1e12, GIGA: 1e9, MEGA: 1e6, KILO: 1e3,
        HECTO: 1e2, DECA: 1e1, DECI: 1e-1, CENTI: 1e-2, MILLI: 1e-3,
        MICRO: 1e-6, NANO: 1e-9, PICO: 1e-12, FEMTO: 1e-15, ATTO: 1e-18
    };

    const QUANTITY_TYPES = {
        IFCQUANTITYLENGTH: 'IFCLENGTHMEASURE',
        IFCQUANTITYAREA: 'IFCAREAMEASURE',
        IFCQUANTITYVOLUME: 'IFCVOLUMEMEASURE',
        IFCQUANTITYCOUNT: 'IFCCOUNTMEASURE',
        IFCQUANTITYWEIGHT: 'IFCMASSMEASURE',
        IFCQUANTITYTIME: 'IFCTIMEMEASURE',
        IFCQUANTITYNUMBER: 'IFCNUMBERMEASURE'
    };

    function extractGUID(params) {
        const match = params.match(/'([^']+)'/);
        return match ? decodeIFCString(match[1]) : null;
    }

    function extractName(params) {
        const parts = splitParams(params);
        return unquoteParam(parts[2]);
    }

    function decodeIFCString(str) {
        if (!str || !str.includes('\\')) return str;
        const units = (hex, size, toText) => {
            let out = '';
            for (let i = 0; i < hex.length; i += size) out += toText(parseInt(hex.slice(i, i + size), 16));
            return out;
        };
        // Single pass: `\\` is one backslash, so what follows it must not be read as a directive.
        return str.replace(/\\\\|\\S\\([\s\S])|\\[Xx]\\([0-9A-Fa-f]{2})|\\[Xx]2\\([0-9A-Fa-f]+)\\[Xx]0\\|\\[Xx]4\\([0-9A-Fa-f]+)\\[Xx]0\\/g,
            (match, shifted, byte, utf16, utf32) => {
                if (shifted !== undefined) return String.fromCharCode(shifted.charCodeAt(0) + 128);
                if (byte !== undefined) return String.fromCharCode(parseInt(byte, 16));
                if (utf16 !== undefined) return units(utf16, 4, code => String.fromCharCode(code));
                if (utf32 !== undefined) return units(utf32, 8, code => code <= 0x10ffff ? String.fromCodePoint(code) : '\uFFFD');
                return '\\';
            });
    }

    // Shodné s splitParams v assets/js/3d/ifc-engine/parser/step-parser.js (ES modul,
    // nelze ho sem importovat — tento soubor běží jako klasický skript i v importScripts).
    // Prázdné položky se zachovávají ("a,,b" → ["a","","b"]), prázdný vstup dává [].
    // Paritu hlídá tests/test-suites/ifc-parser-parity.test.js.
    function splitParams(params) {
        const parts = [];
        if (!params || params.trim() === '') {
            return parts;
        }
        let current = '';
        let depth = 0;
        let inString = false;
        for (let i = 0; i < params.length; i++) {
            const char = params[i];
            if (char === "'") {
                if (inString && params[i + 1] === "'") {
                    current += "''";
                    i++;
                    continue;
                }
                inString = !inString;
            }
            if (!inString) {
                if (char === '(') depth++;
                else if (char === ')') depth--;
                else if (char === ',' && depth === 0) {
                    parts.push(current.trim());
                    current = '';
                    continue;
                }
            }
            current += char;
        }
        parts.push(current.trim());
        return parts;
    }

    function unquoteParam(raw) {
        if (!raw || raw === '$' || raw === '*') return null;
        const match = String(raw).trim().match(/^'(.*)'$/s);
        return match ? decodeIFCString(match[1].replace(/''/g, "'")) : null;
    }

    function unwrapEnum(raw) {
        const match = String(raw || '').trim().match(/^\.(.+)\.$/);
        return match ? match[1] : null;
    }

    function referenceId(raw) {
        const match = String(raw || '').trim().match(/^#(\d+)$/);
        return match ? match[1] : null;
    }

    function referenceIds(raw) {
        return (String(raw || '').match(/#(\d+)/g) || []).map(ref => ref.substring(1));
    }

    function parsePrimitive(raw) {
        const value = String(raw || '').trim();
        if (!value || value === '$' || value === '*') return null;
        const stringValue = unquoteParam(value);
        if (stringValue !== null) return stringValue;
        if (value === '.T.') return true;
        if (value === '.F.') return false;
        if (value === '.U.') return null;
        const enumValue = unwrapEnum(value);
        if (enumValue !== null) return enumValue;
        // Lenient STEP tokenizers treat stray control characters as insignificant
        // between tokens; some exporters emit them inside real literals, e.g.
        // IFCREAL(\x16\x160.000001). Strip them before the numeric test so such
        // values parse as numbers rather than falling through as raw strings.
        const numeric = value.replace(/[\x00-\x1f\x7f]/g, '');
        if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(numeric)) return Number(numeric);
        return value;
    }

    function parseTypedValue(raw, units, explicitUnitId) {
        const text = String(raw || '').trim();
        if (!text || text === '$' || text === '*') {
            return { value: null, rawValue: null, dataType: null, kind: text === '*' ? 'derived' : 'null' };
        }
        const wrapped = text.match(/^([A-Z][A-Z0-9_]*)\s*\(([\s\S]*)\)$/i);
        const dataType = wrapped ? wrapped[1].toUpperCase() : null;
        const inner = wrapped ? wrapped[2].trim() : text;
        const rawValue = parsePrimitive(inner);
        let value = rawValue;
        if (typeof rawValue === 'number' && units) {
            const unit = explicitUnitId
                ? units.byId.get(explicitUnitId)
                : units.byType.get(unitTypeForDataType(dataType));
            value = toDefaultUnit(rawValue, unit);
        }
        return {
            value,
            rawValue,
            dataType,
            kind: referenceId(inner) ? 'reference' : (Array.isArray(value) ? 'list' : typeof value)
        };
    }

    function parseTypedList(raw, units, explicitUnitId) {
        const trimmed = String(raw || '').trim();
        if (!trimmed.startsWith('(') || !trimmed.endsWith(')')) return [];
        return splitParams(trimmed.slice(1, -1)).map(value => parseTypedValue(value, units, explicitUnitId));
    }

    // The unit enumerations (IfcUnitEnum, IfcDerivedUnitEnum) are named after the measures;
    // these are the only measures that share or rename a unit.
    const UNIT_EXCEPTIONS = {
        POSITIVELENGTH: 'LENGTHUNIT',
        NONNEGATIVELENGTH: 'LENGTHUNIT',
        POSITIVEPLANEANGLE: 'PLANEANGLEUNIT',
        THERMALCONDUCTIVITY: 'THERMALCONDUCTANCEUNIT',
        SECTIONALAREAINTEGRAL: 'SECTIONAREAINTEGRALUNIT'
    };

    function unitTypeForDataType(dataType) {
        const measure = String(dataType || '').toUpperCase().match(/^IFC(\w+)MEASURE$/)?.[1];
        return measure ? UNIT_EXCEPTIONS[measure] || `${measure}UNIT` : null;
    }

    /** Value in the IDS default (SI) unit; `unit` is {scale, offset} or undefined. */
    function toDefaultUnit(value, unit) {
        return unit ? value * unit.scale + unit.offset : value;
    }

    // Rozdělení DATA sekce na záznamy — stejná sémantika jako parseStepText v
    // assets/js/3d/ifc-engine/parser/step-parser.js: záznam končí prvním `;` mimo
    // řetězec ('' = escapovaný apostrof) a mimo /* komentář */; komentáře se
    // z textu záznamu vyříznou; víceřádkový záznam se spojí bez mezer; záznam
    // nezačínající `#` se ignoruje; ENDSEC ukončuje sekci.
    const DATA_SECTION_RE = /\bDATA\s*;/;
    const ENTITY_RECORD_RE = /^#(\d+)\s*=\s*([A-Za-z][A-Za-z0-9_]*)\s*\(([\s\S]*)\)$/;
    const INNER_ENTITY_START_RE = /'(?:[^']|'')*'|(#\d+\s*=)/g;

    function skipString(text, openAt) {
        let j = openAt + 1;
        for (;;) {
            j = text.indexOf("'", j);
            if (j === -1) {
                return text.length;
            }
            if (text.charCodeAt(j + 1) === 39) {
                j += 2;
                continue;
            }
            return j + 1;
        }
    }

    function forEachRecord(content, onRecord) {
        const pieces = typeof content === 'string' || !content ? [content || ''] : global.IFCText.pieces(content);
        let state = 'header';
        for (const piece of pieces) {
            state = scanPiece(piece, state, onRecord);
            if (state === 'end') {
                return;
            }
        }
    }

    /** Records of one piece of the file; returns where the piece ends: 'header', 'data' or 'end'. */
    function scanPiece(text, state, onRecord) {
        const dataMatch = state === 'header' ? DATA_SECTION_RE.exec(text) : null;
        if (state === 'header' && !dataMatch) {
            return 'header';
        }
        const scanRe = /['/;]/g;
        let segStart = dataMatch ? dataMatch.index + dataMatch[0].length : 0;
        let recordText = '';
        scanRe.lastIndex = segStart;
        for (let m = scanRe.exec(text); m !== null; m = scanRe.exec(text)) {
            const at = m.index;
            const c = text.charCodeAt(at);
            if (c === 39 /* ' */) {
                scanRe.lastIndex = skipString(text, at);
            } else if (c === 47 /* / */) {
                if (text.charCodeAt(at + 1) !== 42 /* * */) {
                    continue;
                }
                const end = text.indexOf('*/', at + 2);
                recordText += text.slice(segStart, at);
                segStart = end === -1 ? text.length : end + 2;
                scanRe.lastIndex = segStart;
            } else {
                let rec = (recordText + text.slice(segStart, at)).trim();
                recordText = '';
                segStart = at + 1;
                if (rec === '' || rec.charCodeAt(0) !== 35 /* # */) {
                    if (/^ENDSEC$/i.test(rec)) {
                        return 'end';
                    }
                    continue;
                }
                if (rec.indexOf('\n') !== -1) {
                    rec = rec.replace(/\s*\r?\n\s*/g, '');
                }
                onRecord(rec);
            }
        }
        return 'data';
    }

    // Záznam, který spolkl následující entitu (chybí `);`): hlavu zahodit, zbytek zpracovat.
    function splitSwallowedRecords(rec, onRecord) {
        if (rec.indexOf('=', 1) !== -1) {
            INNER_ENTITY_START_RE.lastIndex = 1;
            for (let s = INNER_ENTITY_START_RE.exec(rec); s !== null; s = INNER_ENTITY_START_RE.exec(rec)) {
                if (s[1] !== undefined) {
                    splitSwallowedRecords(rec.slice(s.index), onRecord);
                    return;
                }
            }
        }
        onRecord(rec);
    }

    function collectStatements(content) {
        const statements = [];
        forEachRecord(content, rec => statements.push(rec + ';'));
        return statements;
    }

    // Shape and appearance only: IDS cannot attach properties, materials, classifications
    // or relations to them. Profiles are not here, they have properties of their own.
    const GEOMETRY_TYPES = new Set(`
        CARTESIANPOINT CARTESIANPOINTLIST2D CARTESIANPOINTLIST3D DIRECTION VECTOR LOCALPLACEMENT
        AXIS1PLACEMENT AXIS2PLACEMENT2D AXIS2PLACEMENT3D CARTESIANTRANSFORMATIONOPERATOR3D
        POLYLOOP EDGELOOP VERTEXLOOP ORIENTEDEDGE EDGE EDGECURVE VERTEXPOINT
        FACE FACESURFACE ADVANCEDFACE FACEBOUND FACEOUTERBOUND CLOSEDSHELL OPENSHELL CONNECTEDFACESET
        FACETEDBREP FACETEDBREPWITHVOIDS ADVANCEDBREP ADVANCEDBREPWITHVOIDS FACEBASEDSURFACEMODEL SHELLBASEDSURFACEMODEL
        TRIANGULATEDFACESET TRIANGULATEDIRREGULARNETWORK POLYGONALFACESET INDEXEDPOLYGONALFACE INDEXEDPOLYGONALFACEWITHVOIDS
        EXTRUDEDAREASOLID EXTRUDEDAREASOLIDTAPERED REVOLVEDAREASOLID REVOLVEDAREASOLIDTAPERED
        SWEPTDISKSOLID SWEPTDISKSOLIDPOLYGONAL FIXEDREFERENCESWEPTAREASOLID SURFACECURVESWEPTAREASOLID
        BOOLEANRESULT BOOLEANCLIPPINGRESULT HALFSPACESOLID POLYGONALBOUNDEDHALFSPACE BOXEDHALFSPACE CSGSOLID BLOCK BOUNDINGBOX
        LINE CIRCLE ELLIPSE POLYLINE INDEXEDPOLYCURVE TRIMMEDCURVE COMPOSITECURVE COMPOSITECURVESEGMENT CURVESEGMENT
        BSPLINECURVEWITHKNOTS RATIONALBSPLINECURVEWITHKNOTS PCURVE SURFACECURVE SEAMCURVE
        PLANE CYLINDRICALSURFACE SPHERICALSURFACE TOROIDALSURFACE BSPLINESURFACEWITHKNOTS RATIONALBSPLINESURFACEWITHKNOTS
        SURFACEOFLINEAREXTRUSION SURFACEOFREVOLUTION CURVEBOUNDEDPLANE CURVEBOUNDEDSURFACE RECTANGULARTRIMMEDSURFACE
        GEOMETRICSET GEOMETRICCURVESET MAPPEDITEM REPRESENTATIONMAP SHAPEREPRESENTATION PRODUCTDEFINITIONSHAPE
        STYLEDITEM STYLEDREPRESENTATION PRESENTATIONSTYLEASSIGNMENT COLOURRGB COLOURRGBLIST INDEXEDCOLOURMAP
        SURFACESTYLE SURFACESTYLESHADING SURFACESTYLERENDERING CURVESTYLE FILLAREASTYLE TEXTUREVERTEXLIST INDEXEDTRIANGLETEXTUREMAP
    `.trim().split(/\s+/).map(name => `IFC${name}`));

    function forEachEntity(content, onEntity) {
        forEachRecord(content, raw => splitSwallowedRecords(raw, rec => {
            const match = ENTITY_RECORD_RE.exec(rec);
            if (match) {
                onEntity(match[1], match[2].toUpperCase(), match[3]);
            }
        }));
    }

    function buildEntityMap(content, skipGeometry = false) {
        const map = new Map();
        const own = typeof content === 'string' ? text => text : global.IFCText.detach;
        forEachEntity(content, (id, type, params) => {
            if (skipGeometry && GEOMETRY_TYPES.has(type)) {
                map.delete(id);
                return;
            }
            map.set(own(id), { id: own(id), type, params: own(params) });
        });
        return map;
    }

    /** Number of entities of every type, without building them. */
    function countTypes(content) {
        const ids = new Map();
        forEachEntity(content, (id, type) => ids.set(Number(id), type));
        const counts = new Map();
        for (const type of ids.values()) {
            counts.set(type, (counts.get(type) || 0) + 1);
        }
        return counts;
    }

    // 1e-3 ** 2 is 0.0000010000000000000002; decimal factors are exact in 15 digits.
    function cleanFactor(factor) {
        return Number(factor.toPrecision(15));
    }

    function buildUnits(entityMap) {
        const byId = new Map();
        const resolving = new Set();

        function resolve(id) {
            if (!id) return null;
            if (byId.has(id)) return byId.get(id);
            if (resolving.has(id)) return null;
            resolving.add(id);
            const entity = entityMap.get(id);
            let unit = null;
            if (entity?.type === 'IFCSIUNIT') {
                const parts = splitParams(entity.params);
                const unitType = unwrapEnum(parts[1]);
                const siName = unwrapEnum(parts[3]) || '';
                const prefix = PREFIX_FACTORS[unwrapEnum(parts[2])] || 1;
                const exponent = siName.startsWith('SQUARE_') ? 2 : (siName.startsWith('CUBIC_') ? 3 : 1);
                // The IDS default unit of mass is the kilogram, the SI name in IFC is GRAM.
                const base = siName === 'GRAM' ? 1e-3 : 1;
                unit = {
                    unitType,
                    scale: cleanFactor(Math.pow(prefix, exponent) * base),
                    offset: siName === 'DEGREE_CELSIUS' ? 273.15 : 0
                };
            } else if (entity?.type === 'IFCCONVERSIONBASEDUNIT' || entity?.type === 'IFCCONVERSIONBASEDUNITWITHOFFSET') {
                const parts = splitParams(entity.params);
                const unitType = unwrapEnum(parts[1]);
                const factorEntity = entityMap.get(referenceId(parts[3]));
                const factorParts = factorEntity ? splitParams(factorEntity.params) : [];
                const factorValue = parseTypedValue(factorParts[0]);
                const baseUnit = resolve(referenceId(factorParts[1]));
                const scale = Number(factorValue.value) * (baseUnit?.scale || 1);
                // IfcConversionBasedUnitWithOffset: unit = base / factor + offset.
                const ownOffset = entity.type === 'IFCCONVERSIONBASEDUNITWITHOFFSET' ? Number(parts[4]) || 0 : 0;
                unit = { unitType, scale, offset: (baseUnit?.offset || 0) - ownOffset * scale };
            } else if (entity?.type === 'IFCDERIVEDUNIT') {
                const parts = splitParams(entity.params);
                let scale = 1;
                for (const elementId of referenceIds(parts[0])) {
                    const element = entityMap.get(elementId);
                    const elementParts = element ? splitParams(element.params) : [];
                    const baseUnit = resolve(referenceId(elementParts[0]));
                    const exponent = Number(elementParts[1]);
                    if (baseUnit && Number.isFinite(exponent)) scale *= Math.pow(baseUnit.scale, exponent);
                }
                unit = { unitType: unwrapEnum(parts[1]), scale: cleanFactor(scale), offset: 0 };
            }
            resolving.delete(id);
            if (unit) byId.set(id, unit);
            return unit;
        }

        for (const [id, entity] of entityMap) {
            if (entity.type.includes('UNIT')) resolve(id);
        }
        const byType = new Map();
        for (const entity of entityMap.values()) {
            if (entity.type !== 'IFCUNITASSIGNMENT') continue;
            for (const id of referenceIds(splitParams(entity.params)[0])) {
                const unit = resolve(id);
                if (unit?.unitType) byType.set(unit.unitType, unit);
            }
        }
        return { byId, byType };
    }

    function formatReferenceValue(entityMap, raw) {
        const id = referenceId(raw);
        if (!id) return '';
        const entity = entityMap.get(id);
        if (!entity) return `#${id}`;
        const label = splitParams(entity.params).map(unquoteParam).find(Boolean);
        return label ? `${label} (#${id})` : `${entity.type} #${id}`;
    }

    function parsePropertyDetail(propEntity, entityMap, units) {
        if (!propEntity) return null;
        const parts = splitParams(propEntity.params);
        const name = unquoteParam(parts[0]);
        if (!name) return null;
        let values = [];
        let supported = true;
        let explicitUnitId = null;
        let bounds = null;

        switch (propEntity.type) {
            case 'IFCPROPERTYSINGLEVALUE':
                explicitUnitId = referenceId(parts[3]);
                values = [parseTypedValue(parts[2], units, explicitUnitId)];
                break;
            case 'IFCPROPERTYENUMERATEDVALUE':
                explicitUnitId = referenceId(splitParams(entityMap.get(referenceId(parts[3]))?.params)[2]);
                values = parseTypedList(parts[2], units, explicitUnitId);
                break;
            case 'IFCPROPERTYLISTVALUE':
                values = parseTypedList(parts[2], units, referenceId(parts[3]));
                break;
            case 'IFCPROPERTYBOUNDEDVALUE':
                explicitUnitId = referenceId(parts[4]);
                bounds = {
                    upper: parseTypedValue(parts[2], units, explicitUnitId),
                    lower: parseTypedValue(parts[3], units, explicitUnitId),
                    setPoint: parseTypedValue(parts[5], units, explicitUnitId)
                };
                values = [bounds.upper, bounds.lower, bounds.setPoint].filter(item => item.kind !== 'null');
                break;
            case 'IFCPROPERTYTABLEVALUE':
                values = parseTypedList(parts[2], units, referenceId(parts[5]))
                    .concat(parseTypedList(parts[3], units, referenceId(parts[6])));
                break;
            case 'IFCPROPERTYREFERENCEVALUE':
            case 'IFCCOMPLEXPROPERTY':
                supported = false;
                values = [];
                break;
            default:
                return null;
        }
        return {
            name,
            values,
            dataType: values.find(value => value?.dataType)?.dataType || null,
            propertyType: propEntity.type,
            bounds,
            supported
        };
    }

    function legacyPropertyValue(detail, entityMap, propEntity) {
        if (!detail) return '';
        if (detail.propertyType === 'IFCPROPERTYREFERENCEVALUE') {
            const parts = splitParams(propEntity.params);
            return [unquoteParam(parts[2]), formatReferenceValue(entityMap, parts[3])].filter(Boolean).join(': ');
        }
        if (detail.propertyType === 'IFCCOMPLEXPROPERTY') {
            const parts = splitParams(propEntity.params);
            return referenceIds(parts[3]).map(id => {
                const child = entityMap.get(id);
                const parsed = child ? parseProperty(child, entityMap) : null;
                return parsed ? `${parsed.name}: ${parsed.value}` : null;
            }).filter(Boolean).join('; ');
        }
        if (detail.propertyType === 'IFCPROPERTYBOUNDEDVALUE') {
            const parts = splitParams(propEntity.params);
            const displayRaw = raw => {
                const wrapped = String(raw || '').match(/^[A-Z][A-Z0-9_]*\((.*)\)$/i);
                return wrapped ? wrapped[1] : String(raw || '');
            };
            return [
                parts[3] && parts[3] !== '$' ? `min ${displayRaw(parts[3])}` : null,
                parts[2] && parts[2] !== '$' ? `max ${displayRaw(parts[2])}` : null,
                parts[5] && parts[5] !== '$' ? `set ${displayRaw(parts[5])}` : null
            ].filter(Boolean).join(', ');
        }
        const display = detail.values.map(item => {
            if (item.value === true) return 'TRUE';
            if (item.value === false) return 'FALSE';
            return item.value === null || item.value === undefined ? '' : String(item.value);
        });
        return display.length <= 1 ? (display[0] || '') : display.join(', ');
    }

    function parseProperty(propEntity, entityMap) {
        if (typeof propEntity === 'string') {
            propEntity = { type: 'IFCPROPERTYSINGLEVALUE', params: propEntity };
        }
        const detail = parsePropertyDetail(propEntity, entityMap || new Map(), null);
        if (!detail) return null;
        if (detail.propertyType === 'IFCCOMPLEXPROPERTY') {
            const parts = splitParams(propEntity.params);
            const children = referenceIds(parts[3]).map(id => {
                const child = entityMap?.get(id);
                const parsed = child ? parseProperty(child, entityMap) : null;
                return parsed ? `${parsed.name}: ${parsed.value}` : null;
            }).filter(Boolean);
            return { name: detail.name, value: children.join('; ') };
        }
        return { name: detail.name, value: legacyPropertyValue(detail, entityMap || new Map(), propEntity) };
    }

    function parsePropertySetDefinition(entity, entityMap, units) {
        const parts = splitParams(entity.params);
        if (entity.type === 'IFCPROPERTYSET') {
            const name = unquoteParam(parts[2]) || 'Unknown';
            const details = referenceIds(parts[4]).map(id => {
                const propEntity = entityMap.get(id);
                const detail = parsePropertyDetail(propEntity, entityMap, units);
                return detail ? { ...detail, legacyValue: legacyPropertyValue(detail, entityMap, propEntity) } : null;
            }).filter(Boolean);
            return { id: entity.id, type: entity.type, name, details, params: entity.params };
        }
        if (entity.type === 'IFCELEMENTQUANTITY') {
            const name = unquoteParam(parts[2]) || 'Unknown';
            const details = referenceIds(parts[5]).map(id => {
                const quantity = entityMap.get(id);
                if (!quantity || !QUANTITY_TYPES[quantity.type]) return null;
                const quantityParts = splitParams(quantity.params);
                const dataType = QUANTITY_TYPES[quantity.type];
                const raw = quantityParts[3];
                const explicitUnitId = referenceId(quantityParts[2]);
                const value = parseTypedValue(`${dataType}(${raw})`, units, explicitUnitId);
                return {
                    name: unquoteParam(quantityParts[0]),
                    values: [value],
                    dataType,
                    propertyType: quantity.type,
                    supported: true
                };
            }).filter(detail => detail?.name);
            return { id: entity.id, type: entity.type, name, details, params: entity.params };
        }
        // Predefined property sets are resolved against EXPRESS attribute
        // metadata by ValidationEngine, where the IFC schema is available.
        return { id: entity.id, type: entity.type, name: unquoteParam(parts[2]) || entity.type, details: [], params: entity.params, predefined: true };
    }

    function parsePropertySet(params, entityMap) {
        const entity = { id: '', type: 'IFCPROPERTYSET', params };
        const definition = parsePropertySetDefinition(entity, entityMap, null);
        const properties = {};
        for (const detail of definition.details) {
            const propEntity = Array.from(entityMap.values()).find(candidate => parsePropertyDetail(candidate, entityMap, null)?.name === detail.name);
            properties[detail.name] = propEntity ? legacyPropertyValue(detail, entityMap, propEntity) : (detail.values[0]?.value ?? '');
        }
        return { name: definition.name, properties };
    }

    function parseRelDefines(params) {
        const parts = splitParams(params);
        return {
            relatedObjects: referenceIds(parts[4]),
            relatingPropertyDefinition: referenceId(parts[5])
        };
    }

    function buildRelations(entityMap) {
        const direct = new Map();
        function add(partId, type, wholeId) {
            if (!partId || !wholeId) return;
            if (!direct.has(partId)) direct.set(partId, []);
            direct.get(partId).push({ type, targetId: wholeId });
        }
        for (const relation of entityMap.values()) {
            if (!RELATION_TYPES.has(relation.type)) continue;
            const parts = splitParams(relation.params);
            if (relation.type === 'IFCRELASSIGNSTOGROUP') {
                for (const id of referenceIds(parts[4])) add(id, relation.type, referenceId(parts[6]));
            } else if (relation.type === 'IFCRELVOIDSELEMENT' || relation.type === 'IFCRELFILLSELEMENT') {
                add(referenceId(parts[5]), relation.type, referenceId(parts[4]));
            } else if (relation.type === 'IFCRELAGGREGATES' || relation.type === 'IFCRELNESTS') {
                for (const id of referenceIds(parts[5])) add(id, relation.type, referenceId(parts[4]));
            } else {
                for (const id of referenceIds(parts[4])) add(id, relation.type, referenceId(parts[5]));
            }
        }
        return direct;
    }

    function relationAncestors(id, direct, entityMap) {
        const results = [];
        const modes = Array.from(RELATION_TYPES).concat(['*']);
        for (const mode of modes) {
            const queue = [id];
            const visited = new Set([id]);
            while (queue.length) {
                const current = queue.shift();
                for (const relation of direct.get(current) || []) {
                    if (mode !== '*' && relation.type !== mode) continue;
                    if (visited.has(relation.targetId)) continue;
                    visited.add(relation.targetId);
                    queue.push(relation.targetId);
                    const target = entityMap.get(relation.targetId);
                    if (!target) continue;
                    results.push({
                        mode,
                        type: relation.type,
                        target: entitySnapshot(target)
                    });
                }
            }
        }
        return results;
    }

    function entitySnapshot(entity) {
        const parts = splitParams(entity.params);
        return {
            id: entity.id,
            guid: extractGUID(entity.params) || `#${entity.id}`,
            entity: entity.type,
            name: entityName(entity),
            params: entity.params,
            attributes: {
                GlobalId: unquoteParam(parts[0]),
                Name: unquoteParam(parts[2]),
                Description: unquoteParam(parts[3]),
                ObjectType: unquoteParam(parts[4]),
                Tag: unquoteParam(parts[7])
            }
        };
    }

    function entityName(entity) {
        const parts = splitParams(entity.params);
        if (entity.type === 'IFCMATERIAL') return unquoteParam(parts[0]) || '-';
        return unquoteParam(parts[2]) || unquoteParam(parts[0]) || '-';
    }

    function resolveClassification(id, entityMap, seen) {
        if (!id || seen.has(id)) return null;
        seen.add(id);
        const entity = entityMap.get(id);
        if (!entity) return null;
        const parts = splitParams(entity.params);
        if (entity.type === 'IFCCLASSIFICATION') {
            return { system: unquoteParam(parts[3]), values: [], sourceId: id };
        }
        if (entity.type !== 'IFCCLASSIFICATIONREFERENCE') return null;
        const parent = resolveClassification(referenceId(parts[3]), entityMap, seen) || { system: null, values: [] };
        const value = unquoteParam(parts[1]);
        return { system: parent.system, values: value ? [value].concat(parent.values) : parent.values, sourceId: id };
    }

    function buildClassificationIndex(entityMap) {
        const direct = new Map();
        function add(objectId, classificationId) {
            const resolved = resolveClassification(classificationId, entityMap, new Set());
            if (!resolved) return;
            if (!direct.has(objectId)) direct.set(objectId, []);
            direct.get(objectId).push(resolved);
        }
        for (const relation of entityMap.values()) {
            const parts = splitParams(relation.params);
            if (relation.type === 'IFCRELASSOCIATESCLASSIFICATION') {
                const classificationId = referenceId(parts[5]);
                for (const objectId of referenceIds(parts[4])) add(objectId, classificationId);
            } else if (relation.type === 'IFCEXTERNALREFERENCERELATIONSHIP') {
                const classificationId = referenceId(parts[2]);
                for (const objectId of referenceIds(parts[3])) add(objectId, classificationId);
            }
        }
        return direct;
    }

    function materialValues(id, entityMap, seen) {
        if (!id || seen.has(id)) return [];
        seen.add(id);
        const entity = entityMap.get(id);
        if (!entity) return [];
        const parts = splitParams(entity.params);
        let values = [];
        const add = value => { if (value !== null && value !== undefined && value !== '') values.push(value); };
        switch (entity.type) {
            case 'IFCMATERIAL':
                add(unquoteParam(parts[0])); add(unquoteParam(parts[2])); break;
            case 'IFCMATERIALLIST':
                for (const ref of referenceIds(parts[0])) values.push(...materialValues(ref, entityMap, seen));
                break;
            case 'IFCMATERIALLAYER':
                add(unquoteParam(parts[3])); add(unquoteParam(parts[5]));
                values.push(...materialValues(referenceId(parts[0]), entityMap, seen));
                break;
            case 'IFCMATERIALLAYERSET':
                add(unquoteParam(parts[1]));
                for (const ref of referenceIds(parts[0])) values.push(...materialValues(ref, entityMap, seen));
                break;
            case 'IFCMATERIALLAYERSETUSAGE':
            case 'IFCMATERIALPROFILESETUSAGE':
            case 'IFCMATERIALPROFILESETUSAGETAPERING':
                values.push(...materialValues(referenceId(parts[0]), entityMap, seen));
                break;
            case 'IFCMATERIALCONSTITUENT':
                add(unquoteParam(parts[0])); add(unquoteParam(parts[4]));
                values.push(...materialValues(referenceId(parts[2]), entityMap, seen));
                break;
            case 'IFCMATERIALCONSTITUENTSET':
                add(unquoteParam(parts[0]));
                for (const ref of referenceIds(parts[2])) values.push(...materialValues(ref, entityMap, seen));
                break;
            case 'IFCMATERIALPROFILE':
                add(unquoteParam(parts[0])); add(unquoteParam(parts[5]));
                values.push(...materialValues(referenceId(parts[2]), entityMap, seen));
                break;
            case 'IFCMATERIALPROFILESET':
                add(unquoteParam(parts[0]));
                for (const ref of referenceIds(parts[2])) values.push(...materialValues(ref, entityMap, seen));
                break;
            default:
                add(entityName(entity));
        }
        return Array.from(new Set(values));
    }

    function buildMaterialIndex(entityMap) {
        const direct = new Map();
        for (const relation of entityMap.values()) {
            if (relation.type !== 'IFCRELASSOCIATESMATERIAL') continue;
            const parts = splitParams(relation.params);
            const materialId = referenceId(parts[5]);
            const values = materialValues(materialId, entityMap, new Set());
            for (const objectId of referenceIds(parts[4])) {
                const known = direct.get(objectId);
                direct.set(objectId, {
                    present: Boolean(materialId) || Boolean(known?.present),
                    values: Array.from(new Set((known?.values || []).concat(values)))
                });
            }
        }
        return direct;
    }

    // Properties of materials and profiles hang on their own entity, not on a relation:
    // IFC4 (Name, Description, Properties, Material), IFC2X3 (Material, Properties, Description, Name).
    function buildResourceProperties(entityMap, units) {
        const byResource = new Map();
        for (const entity of entityMap.values()) {
            const isExtended = entity.type === 'IFCEXTENDEDMATERIALPROPERTIES';
            if (!isExtended && entity.type !== 'IFCMATERIALPROPERTIES' && entity.type !== 'IFCPROFILEPROPERTIES') continue;
            const parts = splitParams(entity.params);
            const [name, properties, resource] = isExtended ? [parts[3], parts[1], parts[0]] : [parts[0], parts[2], parts[3]];
            const resourceId = referenceId(resource);
            if (!resourceId || !String(properties || '').startsWith('(')) continue;
            const definition = parsePropertySetDefinition(
                { id: entity.id, type: 'IFCPROPERTYSET', params: `$,$,${name},$,${properties}` }, entityMap, units);
            if (!byResource.has(resourceId)) byResource.set(resourceId, []);
            byResource.get(resourceId).push(definition);
        }
        return byResource;
    }

    function mergeClassifications(own, inherited) {
        if (!inherited.length) return own.slice();
        const ownSystems = new Set(own.map(item => item.system).filter(Boolean));
        return own.concat(inherited.filter(item => !item.system || !ownSystems.has(item.system)));
    }

    function mergeDefinitions(typeDefinitions, ownDefinitions) {
        const all = typeDefinitions.concat(ownDefinitions);
        const byKey = new Map();
        for (const definition of all) {
            if (definition.predefined) {
                byKey.set(`predefined:${definition.type}`, definition);
                continue;
            }
            for (const detail of definition.details) {
                byKey.set(`${definition.name}\u0000${detail.name}`, { ...detail, setName: definition.name });
            }
        }
        const details = Array.from(byKey.values()).filter(item => item.setName);
        const predefined = Array.from(byKey.values()).filter(item => item.predefined);
        return { details, predefined };
    }

    const SCHEMA_RE = /FILE_SCHEMA\s*\(\s*\(\s*'([^']+)'\s*\)\s*\)/i;
    function detectSchema(content) {
        if (!content || typeof content !== 'string') return 'UNKNOWN';
        const match = content.match(SCHEMA_RE);
        return match ? match[1].toUpperCase() : 'UNKNOWN';
    }

    /**
     * @param {string|ArrayBuffer|Uint8Array|Blob} content - a Blob only in a worker
     * @param {{ skipGeometry?: boolean, selects?: (entityClass: string) => boolean }} [options]
     *   skipGeometry - leave out GEOMETRY_TYPES, see ValidationEngine.needsGeometry
     *   selects - return only entities of these classes; the first one is always returned, so that
     *             a file without any of them differs from an empty file
     */
    function parseIFCContent(content, fileName, { skipGeometry = false, selects = null } = {}) {
        if (typeof content !== 'string' && !(content instanceof ArrayBuffer || ArrayBuffer.isView(content) || global.IFCText?.isBlob(content))) {
            throw new TypeError('IFC content must be a string, bytes or a Blob');
        }
        const entityMap = buildEntityMap(content, skipGeometry);
        const units = buildUnits(entityMap);
        const propertyDefinitions = new Map();
        const relDefinesMap = new Map();
        const typeByObject = new Map();

        for (const [id, entity] of entityMap) {
            if (entity.type === 'IFCPROPERTYSET' || entity.type === 'IFCELEMENTQUANTITY') {
                propertyDefinitions.set(id, parsePropertySetDefinition(entity, entityMap, units));
            } else if (entity.type === 'IFCRELDEFINESBYPROPERTIES') {
                relDefinesMap.set(id, parseRelDefines(entity.params));
                const definitionId = referenceId(splitParams(entity.params)[5]);
                if (definitionId && !propertyDefinitions.has(definitionId)) {
                    const definition = entityMap.get(definitionId);
                    if (definition) propertyDefinitions.set(definitionId, parsePropertySetDefinition(definition, entityMap, units));
                }
            } else if (entity.type === 'IFCRELDEFINESBYTYPE') {
                const parts = splitParams(entity.params);
                const typeId = referenceId(parts[5]);
                for (const objectId of referenceIds(parts[4])) typeByObject.set(objectId, typeId);
            }
        }

        const propertySetIndex = global.PropertySetIndex.build(relDefinesMap);
        const relationIndex = buildRelations(entityMap);
        const classificationIndex = buildClassificationIndex(entityMap);
        const materialIndex = buildMaterialIndex(entityMap);
        const resourceDefinitions = buildResourceProperties(entityMap, units);
        const unitFactors = Object.fromEntries(units.byType);

        function definitionsForObject(id) {
            return global.PropertySetIndex.getPropertySetIds(propertySetIndex, id)
                .map(definitionId => propertyDefinitions.get(definitionId))
                .filter(Boolean);
        }

        function definitionsForType(typeId) {
            if (!typeId) return [];
            const typeEntity = entityMap.get(typeId);
            const direct = definitionsForObject(typeId);
            const embeddedIds = typeEntity ? referenceIds(splitParams(typeEntity.params)[5]) : [];
            for (const definitionId of embeddedIds) {
                if (!propertyDefinitions.has(definitionId)) {
                    const definition = entityMap.get(definitionId);
                    if (definition) propertyDefinitions.set(definitionId, parsePropertySetDefinition(definition, entityMap, units));
                }
            }
            return direct.concat(embeddedIds.map(id => propertyDefinitions.get(id)).filter(Boolean));
        }

        function embeddedDefinitionsForObject(id) {
            const object = entityMap.get(id);
            if (!object) return [];
            return referenceIds(splitParams(object.params)[5]).map(definitionId => {
                if (!propertyDefinitions.has(definitionId)) {
                    const definition = entityMap.get(definitionId);
                    if (definition && (
                        definition.type === 'IFCPROPERTYSET'
                        || definition.type === 'IFCELEMENTQUANTITY'
                        || definition.type.startsWith('PSET_')
                    )) {
                        propertyDefinitions.set(definitionId, parsePropertySetDefinition(definition, entityMap, units));
                    }
                }
                return propertyDefinitions.get(definitionId);
            }).filter(Boolean);
        }

        const entities = [];
        const selection = new Map();
        const isSelected = type => {
            if (selects && !selection.has(type)) selection.set(type, selects(type));
            return !selects || selection.get(type);
        };
        for (const [id, entity] of entityMap) {
            if (!entity.type.startsWith('IFC')) continue;
            if (entities.length > 0 && !isSelected(entity.type)) continue;

            const typeId = typeByObject.get(id) || null;
            const ownDefinitions = definitionsForObject(id)
                .concat(embeddedDefinitionsForObject(id), resourceDefinitions.get(id) || []);
            const merged = mergeDefinitions(definitionsForType(typeId), ownDefinitions);
            const propertySets = {};
            for (const detail of merged.details) {
                if (!propertySets[detail.setName]) propertySets[detail.setName] = {};
                if (detail.legacyValue !== undefined) {
                    propertySets[detail.setName][detail.name] = detail.legacyValue;
                } else {
                    const display = detail.values.map(item => item.value === true ? 'TRUE' : (item.value === false ? 'FALSE' : item.value));
                    propertySets[detail.setName][detail.name] = display.length <= 1 ? (display[0] ?? '') : display.join(', ');
                }
            }

            const typeClassifications = typeId ? (classificationIndex.get(typeId) || []) : [];
            const ownClassifications = classificationIndex.get(id) || [];
            const ownMaterial = materialIndex.get(id);
            const typeMaterial = typeId ? materialIndex.get(typeId) : null;
            const material = ownMaterial || typeMaterial || { present: false, values: [] };
            const snapshot = entitySnapshot(entity);

            entities.push({
                ...snapshot,
                fileName,
                params: entity.params,
                propertySets,
                properties: merged.details,
                predefinedPropertySets: merged.predefined,
                unitFactors,
                relations: relationAncestors(id, relationIndex, entityMap),
                classifications: mergeClassifications(ownClassifications, typeClassifications),
                materials: material.values,
                hasMaterial: material.present,
                typeId,
                typeEntity: typeId && entityMap.get(typeId) ? entitySnapshot(entityMap.get(typeId)) : null
            });
        }
        return entities;
    }

    global.IFCParserCore = {
        parseIFCContent,
        detectSchema,
        countTypes,
        GEOMETRY_TYPES,
        _extractGUID: extractGUID,
        _extractName: extractName,
        _decodeIFCString: decodeIFCString,
        _splitParams: splitParams,
        _parsePropertySet: parsePropertySet,
        _parseProperty: parseProperty,
        _parseRelDefines: parseRelDefines,
        _parseTypedValue: parseTypedValue,
        _unitTypeForDataType: unitTypeForDataType,
        _toDefaultUnit: toDefaultUnit,
        _collectStatements: collectStatements,
        _buildEntityMap: buildEntityMap
    };
})(typeof self !== 'undefined' ? self : window);

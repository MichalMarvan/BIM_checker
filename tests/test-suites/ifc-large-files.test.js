/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
describe('IFC files too long for a string', () => {
    const IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('a; b /* not a comment'),'2;1');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCOWNERHISTORY($,$,$,$,$,$,$,0);
/* comment with ; and ' inside */
#10=IFCWALL('0000000000000000000001',#1,'Zeď; it''s /* here */ příčka',$,$,#20,#30,'T;1',$);
#20=IFCLOCALPLACEMENT($,#21);
#21=IFCAXIS2PLACEMENT3D(#22,$,$);
#22=IFCCARTESIANPOINT((0.,
  0.,0.));
#30=IFCPRODUCTDEFINITIONSHAPE($,$,());
#40=IFCPROPERTYSET('0000000000000000000002',#1,'Pset_WallCommon',$,(#41));
#41=IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('Nový žluťoučký'),$);
#42=IFCRELDEFINESBYPROPERTIES('0000000000000000000003',#1,$,$,(#10),#40);
#43=IFCWALL('0000000000000000000004',#1,'Broken'
#44=IFCSLAB('0000000000000000000005',#1,'Deska',$,$,$,$,$,$);
ENDSEC;
END-ISO-10303-21;
`;
    const bytes = new TextEncoder().encode(IFC);
    const plain = value => JSON.stringify(value);

    it('pieces end between records wherever the file is cut', () => {
        for (let size = 1; size < 90; size++) {
            const pieces = [...IFCText.pieces(bytes, 'utf-8', size)];
            expect(pieces.join('')).toBe(IFC);
            pieces.slice(0, -1).forEach(piece => expect(piece === '' || piece.endsWith(';')).toBe(true));
        }
    });

    it('reads a Blob the same way as bytes', async () => {
        const pieces = [];
        for await (const piece of IFCText.read(new Blob([bytes]), 50)) {
            pieces.push(piece);
        }
        expect(plain(pieces)).toBe(plain([...IFCText.pieces(bytes, 'utf-8', 50)]));
    });

    it('both parsers give the same result from bytes as from a string', async () => {
        expect(plain(IFCParserCore.parseIFCContent(bytes, 'a.ifc'))).toBe(plain(IFCParserCore.parseIFCContent(IFC, 'a.ifc')));
        const load = async content => {
            const { loadedFiles, fileColors } = window.ViewerState;
            Object.assign(window.ViewerState, { loadedFiles: [], fileColors: ['#667eea'] });
            const { updateFileList } = window;
            window.updateFileList = () => {};
            try {
                await window.parseIFCAsync(content, 'a.ifc', 1, 1, 'id');
                return window.ViewerState.loadedFiles[0];
            } finally {
                Object.assign(window.ViewerState, { loadedFiles, fileColors });
                window.updateFileList = updateFileList;
            }
        };
        const file = await load(new Blob([bytes]));
        expect(plain(file)).toBe(plain(await load(IFC)));
        expect(file.data.find(row => row.entity === 'IFCWALL').propertySets.Pset_WallCommon.Status).toBe('Nový žluťoučký');
    });

    it('worker parses a Blob', async () => {
        const worker = new Worker('../assets/js/workers/ifc-parser.worker.js');
        try {
            const reply = await new Promise((resolve, reject) => {
                worker.onmessage = event => resolve(event.data);
                worker.onerror = event => reject(new Error(event.message));
                worker.postMessage({ taskId: 1, type: 'PARSE', data: { content: new Blob([bytes]), fileName: 'a.ifc' } });
            });
            expect(plain(reply.data)).toBe(plain(IFCParserCore.parseIFCContent(IFC, 'a.ifc')));
        } finally {
            worker.terminate();
        }
    });

    it('leaving out geometry changes nothing else', () => {
        const all = IFCParserCore.parseIFCContent(IFC, 'a.ifc');
        const without = IFCParserCore.parseIFCContent(IFC, 'a.ifc', { skipGeometry: true });
        expect(plain(without)).toBe(plain(all.filter(entity => !IFCParserCore.GEOMETRY_TYPES.has(entity.entity))));
        expect(without.length < all.length).toBe(true);
    });

    it('geometry is kept when a specification may select it', () => {
        const entity = name => ({ type: 'entity', name });
        const simple = value => ({ type: 'simple', value });
        const pattern = value => ({ type: 'restriction', base: 'xs:string', facets: [{ type: 'pattern', value }] });
        const property = { type: 'property', propertySet: simple('Pset_WallCommon'), baseName: simple('Status') };
        const needs = (...applicability) => ValidationEngine.needsGeometry([{ applicability, requirements: [] }]);
        expect(needs(entity(simple('IFCWALL')))).toBe(false);
        expect(needs(entity(pattern('IFCWALL.*')))).toBe(false);
        expect(needs(property)).toBe(false);
        expect(needs(entity(simple('IFCCARTESIANPOINT')))).toBe(true);
        expect(needs(entity(pattern('IFC.*')))).toBe(true);
        expect(needs({ type: 'attribute', name: simple('Name') })).toBe(true);
        expect(needs()).toBe(true);
    });

    it('entities no specification can select may be left out without changing the results', async () => {
        const simple = value => ({ type: 'simple', value });
        const entity = name => ({ type: 'entity', name });
        const status = { type: 'property', propertySet: simple('Pset_WallCommon'), baseName: simple('Status') };
        const spec = (...applicability) => ({ name: 'S', ifcVersion: 'IFC4', applicability, requirements: [status], minOccurs: '0', maxOccurs: 'unbounded' });
        const wall = spec(entity(simple('IFCWALL')));
        const listed = spec(entity({ type: 'enumeration', values: ['IFCSLAB', 'IFCBEAM'] }));
        const pattern = spec(entity({ type: 'restriction', base: 'xs:string', facets: [{ type: 'pattern', value: 'IFC(WALL|SLAB)' }] }));
        const missing = { ...spec(entity(simple('IFCDOOR'))), minOccurs: '1' };
        const anything = spec(status);
        const all = IFCParserCore.parseIFCContent(IFC, 'a.ifc');
        for (const specs of [[wall], [listed], [pattern], [missing], [wall, listed, missing], [wall, anything]]) {
            const classes = ValidationEngine.selectedClasses(specs);
            expect(classes === null).toBe(specs.includes(anything));
            const selects = classes ? name => ValidationEngine.mayBeSelected(name, classes) : null;
            const some = IFCParserCore.parseIFCContent(IFC, 'a.ifc', { selects });
            expect(some.length > 0 && (classes === null || some.length < all.length)).toBe(true);
            for (const one of specs) {
                expect(plain(await ValidationEngine.validateBatch(some, one))).toBe(plain(await ValidationEngine.validateBatch(all, one)));
            }
        }
        // In IFC2X3 a sensor is a general element with a sensor type.
        expect(ValidationEngine.mayBeSelected('IFCDISTRIBUTIONCONTROLELEMENT', [simple('IFCSENSOR')])).toBe(true);
        expect(ValidationEngine.mayBeSelected('IFCWALL', [simple('IFCSENSOR')])).toBe(false);
    });

    it('counts types without building entities', () => {
        const counts = IFCParserCore.countTypes(bytes);
        expect(counts.get('IFCSLAB')).toBe(1);
        expect(counts.get('IFCWALL')).toBe(1);
        expect(counts.get('IFCCARTESIANPOINT')).toBe(1);
    });

    it('edits of a file in bytes are the same as in a string', async () => {
        const edits = [{ guid: '0000000000000000000001', ifcId: '10', changes: { Pset_WallCommon: { Status: 'Hotovo – ž' }, Pset_New: { Číslo: '5' } } }];
        const steady = text => text.replace(/'[0-9A-Za-z_$]{22}'/g, match => (match.startsWith("'00000") ? match : "'guid'"));
        const text = window.IfcExport.applyChanges(IFC, edits);
        const blob = window.IfcExport.applyChanges(bytes, edits);
        expect(blob.content instanceof Blob).toBe(true);
        expect(steady(await blob.content.text())).toBe(steady(text.content));
        expect(text.content.includes('Nový')).toBe(false);
        expect(text.content.includes('Zeď')).toBe(true);
        expect(await window.IfcExport.applyChanges(bytes, []).content.text()).toBe(IFC);
    });

    it('stored file comes back as text or as a Blob according to its length', async () => {
        const packed = await Compression.compress(IFC);
        expect(await Compression.decompressToSource(packed)).toBe(IFC);
        expect(await Compression.decompressToSource(bytes)).toBe(IFC);
        for (const stored of [packed, bytes, bytes.buffer]) {
            const source = await Compression.decompressToSource(stored, 100);
            expect(source instanceof Blob).toBe(true);
            expect(await source.text()).toBe(IFC);
        }
    });

    it('content over 127 MB is really written to the storage', async () => {
        const noise = new Uint8Array(140e6);
        for (let i = 0; i < noise.length; i += 65536) {
            crypto.getRandomValues(noise.subarray(i, i + 65536));
        }
        const { cachePut, cacheGet, cacheDelete } = await import('../../assets/js/3d/ifc-engine/cache/cache-store.js');
        await BIMStorage.init();
        const store = BIMStorage.backend._storageFor('ifc');
        try {
            await store.idb.set('large-test', IFCText.storable(noise));
            expect((await Compression.decompressToBytes(await store.idb.get('large-test'))).length).toBe(noise.length);
            expect(await cachePut('large-test', noise.buffer)).toBe(true);
            expect((await cacheGet('large-test')).byteLength).toBe(noise.length);
        } finally {
            await store.idb.delete('large-test');
            await cacheDelete('large-test');
        }
    });

    it('header is read from the beginning of a Blob', async () => {
        expect(IFCParserCore.detectSchema(await IFCText.head(new Blob([bytes])))).toBe('IFC4');
    });
});

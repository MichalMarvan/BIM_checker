/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
describe('IFC files prepared for the other pages', () => {
    const IFC = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Most',$,$,$,$,$,$);
#2=IFCSITE('0000000000000000000002',$,'Areál',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#3=IFCRELAGGREGATES('0000000000000000000003',$,$,$,#1,(#2));
#10=IFCWALL('0000000000000000000010',$,'Zeď',$,$,$,#30,$,$);
#11=IFCSLAB('0000000000000000000011',$,$,$,$,$,$,$,$);
#12=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000012',$,$,$,(#10,#11),#2);
#30=IFCPRODUCTDEFINITIONSHAPE($,$,(#31));
#31=IFCSHAPEREPRESENTATION($,'Body','Brep',());
#32=IFCPRESENTATIONLAYERASSIGNMENT('S-WALL',$,(#31),$);
#40=IFCPROPERTYSET('0000000000000000000040',$,'Pset_Common',$,(#41,#42));
#41=IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('Nov\\X2\\00FD\\X0\\'),$);
#42=IFCPROPERTYSINGLEVALUE('LoadBearing',$,IFCBOOLEAN(.T.),$);
#43=IFCRELDEFINESBYPROPERTIES('0000000000000000000043',$,$,$,(#10,#11),#40);
ENDSEC;
END-ISO-10303-21;
`;
    const files = window.BIMPreparedFiles;
    const plain = value => JSON.stringify(value);
    const newId = () => `file_test_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    // The runner replaces validateIFCContent's i18n; the parser itself is the real one.
    const read = () => window.readIfcTable(IFC);

    async function openWith(replacements, work) {
        const original = {};
        const state = window.ViewerState;
        const { loadedFiles, fileColors } = state;
        Object.assign(state, { loadedFiles: [], fileColors: ['#667eea'] });
        for (const [name, value] of Object.entries({ updateFileList() {}, updateProgress() {}, keepOriginal: async () => {}, ...replacements })) {
            original[name] = window[name];
            window[name] = value;
        }
        try {
            return await work(state);
        } finally {
            Object.assign(window, original);
            Object.assign(state, { loadedFiles, fileColors });
        }
    }

    it('table data are the same after packing and reading back', async () => {
        const table = await read();
        const back = files.unpackTable(files.packTable(table));
        expect(plain(back)).toBe(plain({ data: table.data, spatialTree: table.spatialTree }));
        const wall = back.data.find(item => item.entity === 'IFCWALL');
        expect(wall.propertySets.Pset_Common.Status).toBe('Nový');
        expect(wall.layer).toBe('S-WALL');
    });

    it('a property set shared by two elements stays shared', async () => {
        const { data } = files.unpackTable(files.packTable(await read()));
        const [wall, slab] = ['IFCWALL', 'IFCSLAB'].map(type => data.find(item => item.entity === type));
        wall.propertySets.Pset_Common.Status = 'Changed';
        expect(slab.propertySets.Pset_Common.Status).toBe('Changed');
    });

    it('a changed output of the parser needs a higher TABLE_VERSION', async () => {
        const text = files.packTable(await read());
        let print = 0;
        for (const char of text) {
            print = (print * 31 + char.codePointAt(0)) >>> 0;
        }
        // When this fails: raise TABLE_VERSION in prepared-files.js and write the new pair here.
        expect(`${files.TABLE_VERSION}:${print}`).toBe('2:3528838699');
    });

    it('remembers what values the properties accept, and it survives packing', async () => {
        const src = IFC.replace('(#41,#42)', '(#41,#42,#44,#45,#46)').replace('ENDSEC;\nEND', `#44=IFCPROPERTYSINGLEVALUE('Volume',$,IFCVOLUMEMEASURE(1.5),$);
#45=IFCPROPERTYSINGLEVALUE('Count',$,IFCINTEGER(3),$);
#46=IFCPROPERTYENUMERATEDVALUE('Phase',$,(IFCLABEL('NEW')),#47);
#47=IFCPROPERTYENUMERATION('PEnum',(IFCLABEL('NEW'),IFCLABEL('OLD')),$);
ENDSEC;\nEND`);
        const table = await window.readIfcTable(src);
        const kinds = ({ data }) => plain(data.find(item => item.entity === 'IFCWALL').propertySets.Pset_Common[Symbol.for('ifcValueKinds')]);
        expect(kinds(table)).toBe(plain({ LoadBearing: 'logical', Volume: 'number', Count: 'integer', Phase: ['NEW', 'OLD'] }));
        expect(kinds(files.unpackTable(files.packTable(table)))).toBe(kinds(table));
    });

    it('the worker reads the same data', async () => {
        const worker = new Worker('../assets/js/workers/ifc-table.worker.js');
        try {
            const reply = await new Promise((resolve, reject) => {
                worker.onmessage = event => resolve(event.data);
                worker.onerror = event => reject(new Error(event.message));
                worker.postMessage({ content: new TextEncoder().encode(IFC) });
            });
            expect(reply.packed).toBe(files.packTable(await read()));
        } finally {
            worker.terminate();
        }
    });

    it('stores, returns and removes data with the file', async () => {
        const id = newId(), stamp = await files.stampOf(id);
        expect(await files.getTable(stamp)).toBe(null);
        await files.putTable(stamp, files.packTable(await read()));
        expect((await files.getTable(stamp)).data.length).toBe((await read()).data.length);
        await files.update(stamp, { hash: 'abc' });
        expect(files.hasTable(await files.get(stamp))).toBe(true);
        await files.prune([id]);
        expect((await files.get(stamp)).hash).toBe('abc');
        await files.prune([]);
        expect(await files.get(stamp)).toBe(null);
    });

    it('data of another version are not used', async () => {
        const stamp = `browser:${newId()}`;
        await files.update(stamp, { table: new Blob(['{}']), tableVersion: files.TABLE_VERSION - 1 });
        expect(await files.getTable(stamp)).toBe(null);
        await files.prune([]);
    });

    it('a file outside a storage has no stamp', async () => {
        expect(await files.stampOf('memory:1:0:x')).toBe(null);
        expect(await files.stampOf(null)).toBe(null);
        expect(await files.update(null, { hash: 'x' })).toBe(false);
    });

    it('the second opening does not read the IFC and gives the same rows', async () => {
        const id = newId();
        let reads = 0;
        const storage = window.BIMStorage;
        const fake = Object.create(storage, { getFileSource: { value: async () => {
            reads++;
            return IFC;
        } } });
        const open = () => openWith({ BIMStorage: fake }, async state => {
            await window.openStoredIfc(id, 'a.ifc', 1, 1);
            return state.loadedFiles[0];
        });
        const first = await open();
        for (let i = 0; i < 50 && !await files.getTable(`browser:${id}`); i++) {
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        const second = await open();
        expect(reads).toBe(1);
        expect(plain(second)).toBe(plain(first));
        expect(second.data[0].fileId).toBe(id);
        await files.prune([]);
    });

    it('a model is built without a screen', async () => {
        const { IfcEngine } = await import('../../assets/js/3d/ifc-engine/index.js');
        const { deserializeModelCache, isCurrentCache } = await import('../../assets/js/3d/ifc-engine/cache/model-cache.js');
        const text = await (await fetch('fixtures/handoff-wall.ifc')).text();
        const build = async options => {
            const engine = new IfcEngine({ mergedGeometry: true, ...options });
            const model = deserializeModelCache(await engine.exportModelCache(await engine.loadIfc(text, { name: 'a.ifc' })));
            delete model.meta.modelId;
            return model;
        };
        const prepared = await build({ withoutScreen: true });
        expect(prepared.position.length > 0).toBe(true);
        expect(isCurrentCache(new ArrayBuffer(16))).toBe(false);
        if (!document.createElement('canvas').getContext('webgl2')) {
            console.warn('prepared-files: no WebGL here, comparison with the 3D viewer skipped');
            return;
        }
        const canvas = Object.assign(document.createElement('canvas'), { width: 16, height: 16 });
        expect(plain(prepared)).toBe(plain(await build({ canvas })));
    });
});

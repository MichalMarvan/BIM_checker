/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
// Tools of the 3D viewer: searching, model tree, colours, display.

describe('3D viewer tools: finding and showing elements', () => {
    const IFC = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Projekt',$,$,$,$,$,$);
#2=IFCBUILDING('0000000000000000000002',$,$,$,$,$,$,$,.ELEMENT.,$,$,$);
#3=IFCBUILDINGSTOREY('0000000000000000000003',$,'1NP',$,$,$,$,$,.ELEMENT.,0.);
#4=IFCWALL('0000000000000000000004',$,'St\\X2\\011B\\X0\\na nosn\\X2\\00E1\\X0\\',$,$,$,$,$,$);
#5=IFCWALL('0000000000000000000005',$,'P\\X2\\0159\\X0\\\\X2\\00ED\\X0\\\\X2\\010D\\X0\\ka',$,$,$,$,$,$);
#6=IFCSLAB('0000000000000000000006',$,'Deska',$,$,$,$,$,$);
#10=IFCRELAGGREGATES('0000000000000000000010',$,$,$,#1,(#2));
#11=IFCRELAGGREGATES('0000000000000000000011',$,$,$,#2,(#3));
#12=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000012',$,$,$,(#4,#5,#6),#3);
#20=IFCPROPERTYSINGLEVALUE('LoadBearing',$,IFCLABEL('Ano'),$);
#21=IFCPROPERTYSET('0000000000000000000021',$,'Pset_WallCommon',$,(#20));
#22=IFCRELDEFINESBYPROPERTIES('0000000000000000000022',$,$,$,(#4),#21);
ENDSEC;
END-ISO-10303-21;`;
    const engineWith = async (text = IFC) => {
        const { IfcEngine } = await import('../../assets/js/3d/ifc-engine/index.js');
        const engine = new IfcEngine({});
        const modelId = await engine.loadIfc(text, { name: 'dum.ifc' });
        return { engine, modelId };
    };
    const names = list => list.map(item => item.expressId).sort().join();

    it('search ignores accents and letter case', async () => {
        const { engine } = await engineWith();
        expect(names(engine.search({ text: 'stena' }))).toBe('4');
        expect(names(engine.search({ text: 'PŘÍČKA' }))).toBe('5');
        expect(names(engine.search({ text: 'ifcslab' }))).toBe('6');
    });

    it('search by a property value works without naming the property set', async () => {
        const { engine } = await engineWith();
        expect(names(engine.search({ psetFilters: [{ property: 'loadbearing', op: 'contains', value: 'ano' }] }))).toBe('4');
    });

    it('search can leave out what is not drawn', async () => {
        const { engine, modelId } = await engineWith();
        engine._viewer = { hasElement: (id, expressId) => id === modelId && expressId === 6 };
        expect(names(engine.search({ drawn: true }))).toBe('6');
    });

    describe('groups for colouring', () => {
        let groupByValue;
        const entries = values => values.map((value, i) => ({ item: { modelId: 'm', expressId: i }, value }));
        beforeEach(async () => {
            ({ groupByValue } = await import('../../assets/js/3d/ifc-engine/viewer/value-groups.js'));
        });

        it('one group per text value, elements without a value last', () => {
            const groups = groupByValue(entries(['b', '', 'a', 'b', null]));
            expect(groups.map(g => `${g.label}:${g.items.length}`).join()).toBe('a:1,b:2,:2');
            expect(groups[2].empty).toBe(true);
        });

        it('never repeats a colour', () => {
            const groups = groupByValue(entries(Array.from({ length: 60 }, (_, i) => `hodnota ${i}`)));
            expect(new Set(groups.map(g => g.color)).size).toBe(60);
        });

        it('many different numbers become ranges', () => {
            const groups = groupByValue(entries(Array.from({ length: 101 }, (_, i) => i / 10)));
            expect(groups.length).toBe(8);
            expect(groups.reduce((sum, g) => sum + g.items.length, 0)).toBe(101);
            expect([groups[0].from, groups[7].to].join()).toBe('0,10');
        });

        it('a few different numbers stay as they are, in order', () => {
            expect(groupByValue(entries([10, 2, 10])).map(g => g.label).join()).toBe('2,10');
        });
    });

    describe('panels', () => {
        const mount = async (file, engine, ctx) => {
            const Panel = (await import(`../../assets/js/3d/panels/${file}.js`)).default;
            const host = document.createElement('div');
            const panel = new Panel({ engine, host, titleEl: document.createElement('h3'), ctx, close() {} });
            await panel.mount();
            return { panel, host };
        };
        const fake = (engine, extra = {}) => {
            const calls = [];
            const record = name => (...args) => { calls.push([name, ...args]); };
            engine._viewer = { hasElement: (id, expressId) => expressId >= 4, getSelectedEntities: () => [], ...extra };
            for (const name of ['selectEntities', 'focusEntities', 'hideEntities', 'showEntities', 'isolateEntities', 'clearHighlights', 'highlight']) {
                engine[name] = record(name);
            }
            engine.getHiddenEntityIds = () => [];
            return calls;
        };
        const ids = call => call[1].map(item => item.expressId).sort().join();

        it('search: a row selects and focuses, the button selects everything found', async () => {
            const { engine } = await engineWith();
            const calls = fake(engine);
            const { panel, host } = await mount('search-panel', engine);
            host.querySelector('[data-role="text"]').value = 'ifcwall';
            panel.run();
            expect(host.querySelectorAll('[data-item]').length).toBe(2);
            host.querySelector('[data-item]').click();
            expect(calls.map(c => c[0]).join()).toBe('selectEntities,focusEntities');
            host.querySelector('[data-act="select-all"]').click();
            expect(ids(calls[2])).toBe('4,5');
        });

        it('search: the type list offers only types present in the model', async () => {
            const { engine } = await engineWith();
            fake(engine);
            const { host } = await mount('search-panel', engine);
            const options = Array.from(host.querySelectorAll('[data-role="type"] option'), o => o.value).filter(Boolean);
            expect(options.join()).toBe('IFCSLAB,IFCWALL');
        });

        it('tree: a storey selects its elements, the eye hides them', async () => {
            const { engine } = await engineWith();
            const calls = fake(engine);
            const { host } = await mount('spatial-panel', engine);
            const storey = Array.from(host.querySelectorAll('.v3d-tree-node')).find(n => n.textContent.includes('1NP'));
            storey.querySelector('[data-act="select"]').click();
            expect(calls[0][0]).toBe('selectEntities');
            expect(ids(calls[0])).toBe('4,5,6');
            storey.querySelector('[data-act="eye"]').click();
            expect(calls[1][0]).toBe('hideEntities');
            expect(ids(calls[1])).toBe('4,5,6');
        });

        it('colour: choosing a property colours at once and the legend selects a group', async () => {
            const { engine } = await engineWith();
            const calls = fake(engine);
            const { host } = await mount('color-panel', engine);
            const select = host.querySelector('[data-role="prop"]');
            select.value = Array.from(select.options).find(o => o.textContent.includes('LoadBearing')).value;
            select.dispatchEvent(new Event('change'));
            expect(calls.some(c => c[0] === 'highlight' && c[1].length === 3)).toBe(true);
            const rows = host.querySelectorAll('[data-group]');
            expect(rows.length).toBe(2);
            rows[0].click();
            const selected = calls.filter(c => c[0] === 'selectEntities');
            expect(selected.length).toBe(1);
            expect(ids(selected[0])).toBe('4');
        });
    });
});

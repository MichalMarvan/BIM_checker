/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
// Tools of the 3D viewer that keep or pass on information: sets, table, issues, PDF, links.

describe('3D viewer tools: keeping and passing on', () => {
    const WALL = '0000000000000000000004';
    const SLAB = '0000000000000000000006';
    const DOOR = '0000000000000000000007';
    const ELEMENTS = [
        { expressId: 4, guid: WALL, name: 'Stěna 10', ifcType: 'IFCWALL', length: '10' },
        { expressId: 6, guid: SLAB, name: 'Deska', ifcType: 'IFCSLAB', length: '2.5' },
        { expressId: 7, guid: DOOR, name: 'Stěna 2', ifcType: 'IFCDOOR', length: null }
    ];
    const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

    /** Scene axes and anchor as after federation: ifc = [x + 100, -(z + 300), y + 200]. */
    const makeEngine = (modelId = 'm1', shift = 0) => {
        const calls = [];
        const items = ELEMENTS.map(e => ({ ...e, modelId }));
        const find = id => items.find(e => e.expressId === id);
        const engine = {
            calls,
            selected: [],
            hidden: [],
            planes: [],
            pins: [],
            camera: { position: [1, 2, 3], target: [1, 2, 13], up: [0, 1, 0], projection: 'perspective', fov: 50 },
            mode: 'solid',
            getModels: () => [{ modelId, name: 'dum.ifc' }],
            isModelVisible: () => true,
            search: () => items.map(({ expressId, guid, name, ifcType }) => ({ modelId, expressId, guid, name, ifcType })),
            getAvailableProperties: () => [{ pset: 'Qto', property: 'Length', count: 2 }],
            getPropertyValue: (id, expressId) => find(expressId).length,
            getEntityMeta: (id, expressId) => find(expressId),
            resolveGuids: (id, guids) => new Map(guids.filter(g => items.some(e => e.guid === g)).map(g => [g, items.find(e => e.guid === g).expressId])),
            getSelectedEntities: () => engine.selected,
            getHiddenEntityIds: () => engine.hidden,
            worldToIfcCoords: (id, p) => [p[0] + 100 + shift, -(p[2] + 300), p[1] + 200],
            getCameraState: () => engine.camera,
            setCameraState: state => { engine.camera = state; },
            getDisplayMode: () => engine.mode,
            setDisplayMode: mode => { engine.mode = mode; },
            getSectionPlanes: () => engine.planes,
            clearSectionPlanes: () => { engine.planes = []; },
            addSectionPlane: (point, normal) => engine.planes.push({ point, normal, offset: 0, visible: true }),
            selectEntities: list => { calls.push(['select', list.map(i => i.expressId).join()]); engine.selected = list; },
            focusEntities: () => {},
            hideEntities: list => { engine.hidden = list; },
            isolateEntities: list => { engine.hidden = items.filter(e => !list.some(i => i.expressId === e.expressId)); },
            showAll: () => { engine.hidden = []; },
            clearPins: () => { engine.pins = []; },
            addPin: pin => engine.pins.push(pin),
            on: () => {},
            off: () => {}
        };
        return engine;
    };
    const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 1e-3);
    const mount = async (file, engine, ctx = {}) => {
        const Panel = (await import(`../../assets/js/3d/panels/${file}.js`)).default;
        const host = document.createElement('div');
        const panel = new Panel({ engine, host, titleEl: document.createElement('h3'), ctx, close() {} });
        await panel.mount();
        return { panel, host };
    };
    const type = (host, role, value, event = 'input') => {
        const input = host.querySelector(`[data-role="${role}"]`);
        input.value = value;
        input.dispatchEvent(new Event(event, { bubbles: true }));
    };

    describe('sets', () => {
        const KEY = 'bim_checker_selection_sets_v2';
        beforeEach(() => localStorage.removeItem(KEY));
        afterEach(() => localStorage.removeItem(KEY));

        it('a saved selection works after the model gets another id', async () => {
            const first = makeEngine('m1');
            first.selected = [{ modelId: 'm1', expressId: 4 }, { modelId: 'm1', expressId: 6 }];
            const { host } = await mount('selection-sets-panel', first);
            type(host, 'name', 'Hrubá stavba');
            host.querySelector('[data-act="save"]').click();

            const second = makeEngine('m2');
            const again = await mount('selection-sets-panel', second);
            again.host.querySelector('[data-act="select"]').click();
            expect(second.selected.map(i => `${i.modelId}|${i.expressId}`).join()).toBe('m2|4,m2|6');
        });

        it('without a selection nothing is saved', async () => {
            const { host } = await mount('selection-sets-panel', makeEngine());
            expect(host.querySelector('[data-act="save"]').disabled).toBe(true);
        });
    });

    describe('table', () => {
        const KEY = 'bim_checker_table_columns_v2';
        beforeEach(() => localStorage.setItem(KEY, JSON.stringify([{ attribute: 'name' }, { pset: 'Qto', property: 'Length' }])));
        afterEach(() => localStorage.removeItem(KEY));
        const column = (host, i) => Array.from(host.querySelectorAll('tbody tr'), row => row.children[i].textContent.trim()).join('|');

        it('filters without accents, sorts numbers as numbers and adds them up', async () => {
            const { host } = await mount('schedule-panel', makeEngine());
            expect(host.querySelectorAll('tbody tr').length).toBe(3);
            expect(host.querySelector('tfoot').textContent.replace(/\s/g, '').replace(',', '.')).toContain('12.5');
            host.querySelectorAll('[data-sort]')[1].click();
            expect(column(host, 1)).toBe('2.5|10|');
            type(host, 'filter', 'stena');
            expect(column(host, 0)).toBe('Stěna 10|Stěna 2');
        });

        it('a row selects its element and "only selected" narrows the table', async () => {
            const engine = makeEngine();
            const { host } = await mount('schedule-panel', engine);
            host.querySelectorAll('tbody tr')[1].click();
            expect(engine.selected[0].expressId).toBe(6);
            const only = host.querySelector('[data-role="selected"]');
            only.checked = true;
            only.dispatchEvent(new Event('change'));
            expect(column(host, 0)).toBe('Deska');
        });

        it('the export has a GUID for every row', async () => {
            const { tr } = await import('../../assets/js/3d/i18n.js');
            const { panel } = await mount('schedule-panel', makeEngine());
            const rows = panel.exportRows();
            expect(rows[0].join()).toBe(`GUID,${tr('viewer3d.table.name')},Length`);
            expect(rows[1].join()).toBe(`${WALL},Stěna 10,10`);
        });
    });

    describe('issues', () => {
        let store, file;
        beforeEach(async () => {
            store = await import('../../assets/js/3d/issues.js');
            file = await import('../../assets/js/3d/bcf-file.js');
            for (const issue of await store.issuesAll()) await store.issueDelete(issue.guid);
        });
        afterEach(async () => {
            for (const issue of await store.issuesAll()) await store.issueDelete(issue.guid);
        });
        const issue = {
            guid: '0f8fad5b-d9cb-469f-a165-70867728950e', title: 'Chybí dveře', description: '', priority: 'High', status: 'Open', assignee: '', author: 'Já',
            created: '2026-12-26T10:00:00.000Z', comments: [{ guid: '7c9e6679-7425-40de-944b-e07fc1f90ae7', text: 'Ano', author: 'Já', date: '2026-12-26T11:00:00.000Z' }],
            components: [WALL], models: ['dum.ifc'], pin: [101, -300, 200], snapshot: PNG
        };

        it('a new issue remembers the picture, the view, the selection and the place', async () => {
            const engine = makeEngine();
            engine.selected = [{ modelId: 'm1', expressId: 4 }];
            engine.takeScreenshot = async () => (await fetch(PNG)).blob();
            const { panel, host } = await mount('issues-panel', engine);
            await panel.create([1, 0, 0]);
            type(host, 'title', 'Chybí dveře');
            await panel.save();
            const [saved] = await store.issuesAll();
            expect(saved.title).toBe('Chybí dveře');
            expect(saved.components).toEqual([WALL]);
            expect(near(saved.pin, [101, -300, 200])).toBe(true);
            expect(saved.snapshot.startsWith('data:image/png')).toBe(true);
            expect(near(saved.camera.position, [101, -303, 202])).toBe(true);
        });

        it('pins are drawn in the scene of the current session', async () => {
            await store.issuePut(issue);
            const engine = makeEngine('m9', 50);
            await store.showIssuePins(engine);
            expect(engine.pins.length).toBe(1);
            expect(near(engine.pins[0].point, [-49, 0, 0])).toBe(true);
        });

        it('a comment is added with the name of its author', async () => {
            await store.issuePut(issue);
            const { panel, host } = await mount('issues-panel', makeEngine());
            await panel.open(issue.guid);
            type(host, 'author', 'Michal');
            type(host, 'comment', 'Doplněno');
            await panel.addComment();
            const [saved] = await store.issuesAll();
            expect(saved.comments.map(c => `${c.author}: ${c.text}`).join()).toBe('Já: Ano,Michal: Doplněno');
        });

        it('BCF keeps the picture and the comments', async () => {
            const [read] = await file.readBcf(await file.writeBcf([issue]));
            for (const key of ['guid', 'title', 'priority', 'status', 'author', 'created', 'components', 'comments', 'snapshot']) expect(read[key]).toEqual(issue[key]);
        });
    });

    describe('link to a view', () => {
        let share;
        beforeEach(async () => {
            share = await import('../../assets/js/3d/shared-view.js');
        });

        it('opens the same view in another session', async () => {
            const sender = makeEngine('m1');
            sender.selected = [{ modelId: 'm1', expressId: 4 }];
            sender.hidden = [{ modelId: 'm1', expressId: 6 }];
            sender.mode = 'xray';
            sender.planes = [{ point: [0, 0, 0], normal: [1, 0, 0], offset: 2, visible: true }];
            const { url } = await share.linkToView(sender, 'https://example.org/pages/3d-viewer.html?a=1#x');
            expect(url.startsWith('https://example.org/pages/3d-viewer.html#v=')).toBe(true);

            const view = await share.readLink(new URL(url).hash);
            expect(view.models).toEqual(['dum.ifc']);
            const receiver = makeEngine('m7', 50);
            share.applyView(receiver, view);
            expect(receiver.selected.map(i => i.expressId).join()).toBe('4');
            expect(receiver.hidden.map(i => i.expressId).join()).toBe('6');
            expect(receiver.mode).toBe('xray');
            expect(near(receiver.planes[0].point, [-48, 0, 0])).toBe(true);
            expect(near(receiver.camera.position, [-49, 2, 3])).toBe(true);
            expect(near(receiver.camera.target, [-49, 2, 13])).toBe(true);
        });

        it('a damaged link is not a view', async () => {
            expect(await share.readLink('#v=abc')).toBe(null);
            expect(await share.readLink('#other')).toBe(null);
        });

        it('a link that would be too long leaves the hidden elements out and says so', async () => {
            const engine = makeEngine();
            const many = Array.from({ length: 2000 }, (_, i) => ({ modelId: 'm1', expressId: i }));
            engine.search = () => [...many, ...many.map(e => ({ ...e, expressId: e.expressId + 2000 })), { modelId: 'm1', expressId: 9999 }];
            const random = seed => Math.abs(Math.sin(seed) * 1e4) % 1;
            engine.getEntityMeta = (id, expressId) => ({ guid: Array.from({ length: 22 }, (_, i) => Math.floor(random(expressId * 22 + i) * 36).toString(36)).join('') });
            engine.hidden = many;
            const { url, simplified } = await share.linkToView(engine, 'https://example.org/');
            expect(simplified).toBe(true);
            expect(url.length < 8000).toBe(true);
        });
    });

    describe('PDF report', () => {
        it('embeds a font with Czech letters and continues on further pages', async () => {
            const { buildReport } = await import('../../assets/js/3d/pdf-report.js');
            const doc = await buildReport('Příliš žluťoučký kůň', [
                { heading: 'Připomínky', blocks: Array.from({ length: 80 }, (_, i) => ({ text: `Řádek ${i} ěščřžýáíéúůťďň` })).concat({ image: PNG }) }
            ]);
            expect(doc.getNumberOfPages() > 1).toBe(true);
            const text = doc.output();
            expect(text.includes('/ToUnicode')).toBe(true);
            expect(text.includes('DejaVu')).toBe(true);
        });
    });
});

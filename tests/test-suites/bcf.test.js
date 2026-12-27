/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
// BCF 2.1 topics: element order and required elements follow markup.xsd and visinfo.xsd.

describe('BCF 2.1', () => {
    let bcf;
    const GUID = '0f8fad5b-d9cb-469f-a165-70867728950e';
    const WALL = '2O2Fr$t4X7Zf8NOew3FLOH';
    const parse = xml => new DOMParser().parseFromString(xml, 'text/xml');
    const names = element => Array.from(element.children, child => child.localName);
    const issue = {
        guid: GUID, title: 'A & B <x>', description: 'popis "1"', priority: 'High', status: 'In "Review" & <co>', assignee: 'a@b.cz',
        created: '2026-12-26T10:00:00.000Z',
        comments: [{ guid: '7c9e6679-7425-40de-944b-e07fc1f90ae7', text: 'první & druhý', author: 'X', date: '2026-12-26T11:00:00.000Z' }],
        camera: { position: [1, 2, 3], direction: [0, 1, 0], up: [0, 0, 1], projection: 'perspective', fov: 50, distance: 4 },
        components: [WALL]
    };
    // Scene axes and anchor as after federation: ifc = [x + 100, -(z + 300), y + 200].
    const engine = {
        getModels: () => [{ modelId: 'm' }],
        worldToIfcCoords: (id, p) => [p[0] + 100, -(p[2] + 300), p[1] + 200]
    };
    const near = (actual, expected) => actual.every((value, i) => Math.abs(value - expected[i]) < 1e-9);

    beforeEach(async () => {
        bcf = await import('../../assets/js/3d/bcf.js');
    });

    it('writes the topic in schema order with the required elements', () => {
        const doc = parse(bcf.writeTopic(issue).markup);
        const topic = doc.querySelector('Topic');
        expect(names(topic)).toEqual(['Title', 'Priority', 'CreationDate', 'CreationAuthor', 'AssignedTo', 'Description']);
        expect(names(doc.documentElement)).toEqual(['Topic', 'Comment', 'Viewpoints']);
        expect(names(doc.querySelector('Markup > Comment'))).toEqual(['Date', 'Author', 'Comment', 'Viewpoint']);
        expect(topic.getAttribute('Guid')).toBe(GUID);
        expect(topic.getAttribute('TopicStatus')).toBe(issue.status);
    });

    it('leaves empty optional elements out and fills required ones', () => {
        const doc = parse(bcf.writeTopic({ guid: GUID, title: 'T', status: 'Open' }).markup);
        expect(names(doc.querySelector('Topic'))).toEqual(['Title', 'CreationDate', 'CreationAuthor']);
        expect(isNaN(Date.parse(doc.querySelector('CreationDate').textContent))).toBe(false);
        expect(doc.querySelector('Viewpoints')).toBe(null);
    });

    it('drops characters XML cannot hold', () => {
        const text = parse(bcf.writeTopic({ guid: GUID, title: 'a\u0001b', status: 'Open' }).markup).querySelector('Title').textContent;
        expect(text).toBe('ab');
    });

    it('writes a viewpoint with the selected components', () => {
        const doc = parse(bcf.writeTopic(issue).viewpoint);
        expect(names(doc.documentElement)).toEqual(['Components', 'PerspectiveCamera']);
        expect(names(doc.querySelector('Components'))).toEqual(['Selection', 'Visibility']);
        expect(doc.querySelector('Component').getAttribute('IfcGuid')).toBe(WALL);
        expect(names(doc.querySelector('PerspectiveCamera'))).toEqual(['CameraViewPoint', 'CameraDirection', 'CameraUpVector', 'FieldOfView']);
    });

    it('keeps the field of view within the limits of the schema', () => {
        const wide = parse(bcf.writeTopic({ ...issue, camera: { ...issue.camera, fov: 75 } }).viewpoint);
        expect(wide.querySelector('FieldOfView').textContent).toBe('60');
    });

    it('reads back what it wrote', () => {
        const { markup, viewpoint } = bcf.writeTopic(issue);
        const read = bcf.readTopic(markup, name => (name === bcf.VIEWPOINT_FILE ? viewpoint : null));
        for (const key of ['guid', 'title', 'description', 'priority', 'status', 'assignee', 'created', 'components']) expect(read[key]).toEqual(issue[key]);
        expect(read.comments).toEqual(issue.comments);
        expect(read.camera.position).toEqual([1, 2, 3]);
        expect(read.camera.direction).toEqual([0, 1, 0]);
    });

    it('does not mistake the description of a document for the topic one', () => {
        const xml = `<Markup><Topic Guid="${GUID}"><Title>T</Title><CreationDate>2026-01-01T00:00:00Z</CreationDate><CreationAuthor>A</CreationAuthor><DocumentReference><Description>doc</Description></DocumentReference></Topic></Markup>`;
        expect(bcf.readTopic(xml, () => null).description).toBe('');
    });

    it('converts the camera to IFC coordinates and back', () => {
        const state = { position: [1, 2, 3], target: [1, 2, -7], up: [0, 1, 0], projection: 'orthographic', viewHeight: 12 };
        const camera = bcf.cameraToIfc(engine, state);
        expect(near(camera.position, [101, -303, 202])).toBe(true);
        expect(near(camera.direction, [0, 1, 0])).toBe(true);
        expect(near(camera.up, [0, 0, 1])).toBe(true);
        const back = bcf.cameraToScene(engine, camera);
        expect(near(back.position, state.position) && near(back.target, state.target) && near(back.up, state.up)).toBe(true);
        expect(back.viewHeight).toBe(12);
    });

    it('has no camera without a model', () => {
        expect(bcf.cameraToIfc({ getModels: () => [] }, { position: [0, 0, 0], target: [0, 0, 1], up: [0, 1, 0] })).toBe(null);
    });

    it('panel takes over issues of the previous version and import updates the same topic', async () => {
        const key = 'bim_checker_issues_v1';
        const before = localStorage.getItem(key);
        const store = await import('../../assets/js/3d/issues.js');
        const { readBcf, writeBcf } = await import('../../assets/js/3d/bcf-file.js');
        const { default: IssuesPanel } = await import('../../assets/js/3d/panels/issues-panel.js');
        const clean = async () => {
            for (const { guid } of await store.issuesAll()) await store.issueDelete(guid);
        };
        try {
            await clean();
            localStorage.setItem(key, JSON.stringify([{ title: 'T', status: 'Open', priority: 'Low', created: issue.created, comments: [] }]));
            const panel = new IssuesPanel({ engine: { ...engine, clearPins() {} }, host: document.createElement('div'), titleEl: document.createElement('div') });
            await panel.mount();
            const [{ guid }] = await store.issuesAll();
            expect(/^[0-9a-f-]{36}$/.test(guid)).toBe(true);
            expect(localStorage.getItem(key)).toBe(null);
            await store.issuePut({ ...(await store.issuesAll())[0], pin: [1, 2, 3], models: ['a.ifc'] });
            const file = await writeBcf((await store.issuesAll()).map(item => ({ ...item, title: 'Nový' })));
            expect((await readBcf(file)).length).toBe(1);
            await panel._import(file);
            const list = await store.issuesAll();
            expect(list.map(item => `${item.guid} ${item.title} ${item.pin}`).join()).toBe(`${guid} Nový 1,2,3`);
        } finally {
            await clean();
            if (before === null) localStorage.removeItem(key);
            else localStorage.setItem(key, before);
        }
    });
});

describe('bSDD proxy', () => {
    async function call(target) {
        const { onRequest } = await import('../../functions/api/bsdd-proxy.js');
        const original = window.fetch;
        const calls = [];
        window.fetch = (url, options) => {
            calls.push({ url: String(url), options });
            return Promise.resolve(new Response('{}', { status: 200 }));
        };
        try {
            const response = await onRequest({ request: new Request(`https://app.example/api/bsdd-proxy?url=${encodeURIComponent(target)}`) });
            return { status: response.status, calls };
        } finally {
            window.fetch = original;
        }
    }

    it('forwards bSDD requests', async () => {
        const { status, calls } = await call('https://api.bsdd.buildingsmart.org/api/Dictionary/v1');
        expect(status).toBe(200);
        expect(calls[0].options.headers['User-Agent']).toBe('BIMChecker/1.0');
    });

    for (const target of ['https://api.bsdd.buildingsmart.org.evil.example/x', 'https://api.bsdd.buildingsmart.org@evil.example/x', 'http://api.bsdd.buildingsmart.org/x', 'nonsense']) {
        it(`refuses ${target}`, async () => {
            const { status, calls } = await call(target);
            expect(status).toBe(403);
            expect(calls.length).toBe(0);
        });
    }
});

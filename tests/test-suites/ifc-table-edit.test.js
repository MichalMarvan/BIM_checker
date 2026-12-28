// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan

describe('IFC table: editing and sorting', () => {
    let cell, saved;

    beforeEach(() => {
        saved = [];
        cell = document.createElement('div');
        cell.textContent = 'Nový';
        document.body.appendChild(cell);
    });

    afterEach(() => cell.remove());

    const type = (value, key) => {
        const input = window.IfcCellEditor(cell, 'Pset / Status', { save: text => saved.push(text), close() {} });
        input.value = value;
        input.dispatchEvent(new KeyboardEvent('keydown', { key }));
        // The browser fires blur when a focused input leaves the page; a background tab may not.
        input.dispatchEvent(new Event('blur'));
    };

    it('Escape really leaves the old value', () => {
        type('omyl', 'Escape');
        expect(cell.textContent).toBe('Nový');
        expect(saved.length).toBe(0);
    });

    it('Enter saves the new value once and the cell can be opened again', () => {
        type(' Stávající ', 'Enter');
        expect(cell.textContent).toBe('Stávající');
        type('omyl', 'Escape');
        type('Stávající', 'Enter');
        expect(cell.textContent).toBe('Stávající');
        expect(saved.join('|')).toBe('Stávající');
    });

    it('the panel sees what the elements have in common', () => {
        const items = [{ A: { P: 'x', Q: '1' } }, { A: { P: 'x' }, B: { R: '' } }, { A: { P: 'y' } }].map(propertySets => ({ propertySets }));
        const found = IfcPropertyPanel.summarize(items).flatMap(({ psetName, properties }) =>
            properties.map(({ propName, values, missing }) => `${psetName}.${propName} ${JSON.stringify([...values])} ${missing}`));
        expect(found.join('\n')).toBe('A.P [["x",2],["y",1]] 0\nA.Q [["1",1]] 2\nB.R [["",1]] 2');
    });

    it('keeps unfinished work until it is saved', async () => {
        const key = `id:test-${Date.now()}`;
        const edits = [{ guid: 'A', ifcId: '10', changes: { S: { P: null } } }];
        await IfcEditDrafts.put({ key, stamp: 's1', fileName: 'a.ifc', edits });
        const draft = await IfcEditDrafts.get(key);
        expect(JSON.stringify([draft.stamp, draft.edits])).toBe(JSON.stringify(['s1', edits]));
        await IfcEditDrafts.remove(key);
        expect(await IfcEditDrafts.get(key)).toBe(null);
    });

    it('numbers are sorted as numbers, names naturally, empty cells stay last', () => {
        const sort = (values, direction) => values.sort((a, b) => IfcTableValues.compare(a, b, direction)).join('|');
        expect(sort(['100', '25', '', '1,5', '-3'], 'asc')).toBe('-3|1,5|25|100|');
        expect(sort(['100', '25', '', '1,5', '-3'], 'desc')).toBe('100|25|1,5|-3|');
        expect(sort(['SO 10', 'SO 2', 'Čep', 'Dřík', 'Cihla'], 'asc')).toBe('Cihla|Čep|Dřík|SO 2|SO 10');
        expect(sort(['beton', '7', undefined], 'asc')).toBe('7|beton|');
    });

    it('knows which files have edits that were not saved', () => {
        const files = [{ fileName: 'a.ifc', fileId: 'a' }, { fileName: 'b.ifc', fileId: 'b' }];
        const edits = { 'id:a|||guid:1': { Pset: { Status: 'x' } } };
        const unsaved = () => IfcTableValues.unsavedFiles(files, edits).map(file => file.fileName).join();
        expect(unsaved()).toBe('a.ifc');
        IfcTableValues.markSaved(files[0], edits);
        expect(unsaved()).toBe('');
        edits['id:a|||guid:1'].Pset.Status = 'y';
        edits['id:b|||guid:2'] = { Pset: { Status: 'z' } };
        expect(unsaved()).toBe('a.ifc,b.ifc');
    });
});

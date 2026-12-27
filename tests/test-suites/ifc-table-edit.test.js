// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan

describe('IFC table: editing and sorting', () => {
    let saved, item, cell;
    const NAMES = ['ViewerState', 'findViewerEntityByKey', 'updateSelectedCount'];

    beforeEach(() => {
        saved = NAMES.map(name => window[name]);
        item = { guid: 'g1', fileName: 'a.ifc', fileId: 'f', propertySets: { Pset: { Status: 'Nový' } } };
        window.ViewerState = { editMode: true, editingCell: null, modifications: {}, allData: [item] };
        window.findViewerEntityByKey = () => item;
        window.updateSelectedCount = () => {};
        cell = document.createElement('td');
        cell.textContent = 'Nový';
        document.body.appendChild(cell);
    });

    afterEach(() => {
        cell.remove();
        NAMES.forEach((name, i) => { window[name] = saved[i]; });
    });

    const type = (value, key) => {
        window.makeEditable(cell, 'k', 'Pset', 'Status');
        const input = cell.querySelector('input');
        input.value = value;
        input.dispatchEvent(new KeyboardEvent('keydown', { key }));
        // The browser fires blur when a focused input leaves the page; a background tab may not.
        input.dispatchEvent(new Event('blur'));
    };

    it('Escape really leaves the old value', () => {
        type('omyl', 'Escape');
        expect(cell.textContent).toBe('Nový');
        expect(JSON.stringify(window.ViewerState.modifications)).toBe('{}');
        expect(item.propertySets.Pset.Status).toBe('Nový');
    });

    it('Enter saves the new value and the cell can be opened again', () => {
        type('Stávající', 'Enter');
        expect(cell.textContent).toBe('Stávající');
        expect(window.ViewerState.modifications.k.Pset.Status).toBe('Stávající');
        type('omyl', 'Escape');
        expect(cell.textContent).toBe('Stávající');
        expect(window.ViewerState.modifications.k.Pset.Status).toBe('Stávající');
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

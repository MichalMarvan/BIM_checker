/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
describe('IFC table: edits', () => {
    const plain = value => JSON.stringify(value);
    let shared, a, b, store, calls;

    beforeEach(() => {
        shared = { Status: 'Nový', Trida: 'C30' };
        a = { ifcId: '10', guid: 'A', fileId: 'f', propertySets: { S1: shared } };
        b = { ifcId: '11', guid: 'B', fileId: 'f', propertySets: { S1: shared, S2: { Kod: '7' } } };
        store = new window.IfcEditStore(item => item.fileId);
        calls = [];
        store.onChange((items, structure) => calls.push([items.length, structure]));
    });

    it('changes only the chosen element although the set is shared, and never the values read from the file', () => {
        store.setValue([a], 'S1', 'Status', 'Bourá se');
        expect(a.propertySets.S1.Status).toBe('Bourá se');
        expect(a.propertySets.S1.Trida).toBe('C30');
        expect(b.propertySets.S1.Status).toBe('Nový');
        expect(shared.Status).toBe('Nový');
        expect(plain(store.changes)).toBe(plain({ 'f|||10': { S1: { Status: 'Bourá se' } } }));
        expect(plain(calls)).toBe('[[1,false]]');
    });

    it('takes steps back and forth', () => {
        store.setValue([a, b], 'S1', 'Status', 'x');
        store.setValue([a], 'S1', 'Status', 'y');
        store.undo();
        expect(a.propertySets.S1.Status + b.propertySets.S1.Status).toBe('xx');
        store.undo();
        expect(a.propertySets.S1 === shared).toBe(true);
        expect(store.canUndo).toBe(false);
        expect(plain(store.changes)).toBe('{}');
        store.redo();
        store.redo();
        expect(a.propertySets.S1.Status + b.propertySets.S1.Status).toBe('yx');
        store.undo();
        store.setValue([b], 'S1', 'Status', 'z');
        expect(store.canRedo).toBe(false);
    });

    it('returning the original value is no change', () => {
        store.setValue([a], 'S1', 'Status', 'x');
        store.setValue([a], 'S1', 'Status', 'Nový');
        expect(plain(store.changes)).toBe('{}');
        expect(store.setValue([a], 'S1', 'Status', 'Nový').changed).toBe(0);
        expect(store.setValue([a], 'S1', 'Jiné', '').changed).toBe(0);
    });

    it('fills only the elements that pass the condition', () => {
        const result = store.setValue([a, b], 'S2', 'Kod', '9', item => !item.propertySets.S2);
        expect(result.changed).toBe(1);
        expect(a.propertySets.S2.Kod + b.propertySets.S2.Kod).toBe('97');
        expect(plain(calls)).toBe('[[1,true]]');
    });

    it('deletes a property and a whole set, and an added one without a trace', () => {
        store.deleteProperty([a, b], 'S1', 'Status');
        expect(plain(a.propertySets)).toBe(plain({ S1: { Trida: 'C30' } }));
        expect(store.changes['f|||10'].S1.Status).toBe(null);
        store.deletePset([b], 'S1');
        expect(plain(b.propertySets)).toBe(plain({ S2: { Kod: '7' } }));
        store.setValue([b], 'S2', 'Novinka', '1');
        store.deleteProperty([b], 'S2', 'Novinka');
        expect('S2' in store.changes['f|||11']).toBe(false);
        store.setValue([b], 'S1', 'Status', 'zpět');
        expect(plain(b.propertySets.S1)).toBe(plain({ Status: 'zpět' }));
    });

    it('renames, and later edits find the renamed property under its new name', () => {
        store.renameProperty([a], 'S1', 'Status', 'Stav');
        store.renamePset([a], 'S1', 'Sada');
        expect(plain(a.propertySets)).toBe(plain({ Sada: { Stav: 'Nový', Trida: 'C30' } }));
        store.setValue([a], 'Sada', 'Stav', 'x');
        store.setValue([a], 'Sada', 'Další', 'y');
        expect(plain(store.changes['f|||10'])).toBe(plain({
            S1: { Status: 'x', Další: 'y' }, renamedProperties: { S1: { Status: 'Stav' } }, renamedPsets: { S1: 'Sada' }
        }));
        expect(plain(store.editOf(a, 'Sada', 'Stav'))).toBe(plain({ psetName: 'S1', propName: 'Status', value: 'x' }));
        expect(store.editOf(a, 'Sada', 'Trida').value).toBe(undefined);
        expect(store.editOf(b, 'S1', 'Status')).toBe(null);
        store.renameProperty([a], 'Sada', 'Stav', 'Status');
        store.renamePset([a], 'Sada', 'S1');
        expect(plain(store.changes['f|||10'])).toBe(plain({ S1: { Status: 'x', Další: 'y' } }));
    });

    it('an added property is renamed as if it was added under the new name', () => {
        store.setValue([a], 'Nová', 'Alfa', '1');
        store.renameProperty([a], 'Nová', 'Alfa', 'Beta');
        store.renamePset([a], 'Nová', 'Novější');
        expect(plain(store.changes['f|||10'])).toBe(plain({ Novější: { Beta: '1' } }));
    });

    it('refuses a name that is taken, but not one of a deleted property', () => {
        expect(store.renameProperty([a], 'S1', 'Status', 'Trida').refused).toBe(1);
        expect(store.renamePset([a, b], 'S1', 'S2').refused).toBe(1);
        expect(plain(Object.keys(a.propertySets))).toBe('["S2"]');
        expect(plain(Object.keys(b.propertySets))).toBe('["S1","S2"]');
        store.deleteProperty([b], 'S1', 'Trida');
        expect(store.renameProperty([b], 'S1', 'Status', 'Trida').changed).toBe(1);
        expect(plain(b.propertySets.S1)).toBe(plain({ Trida: 'Nový' }));
        // "Status" is still the name in the file, so it cannot be given to something new
        expect(store.setValue([b], 'S1', 'Status', 'x').refused).toBe(1);
    });

    it('lists the same changes together and takes one line back', () => {
        store.setValue([a, b], 'S1', 'Status', 'x');
        store.deleteProperty([b], 'S2', 'Kod');
        store.setValue([a], 'S3', 'P', '1');
        store.renameProperty([a], 'S1', 'Trida', 'Beton');
        const lines = store.list().map(line => `${line.kind} ${line.psetName}.${line.propName} ${line.before}>${line.after} ${line.items.length}`).sort();
        expect(plain(lines)).toBe(plain(['add S3.P null>1 1', 'delete S2.Kod 7>null 1', 'edit S1.Status Nový>x 2', 'renameProperty S1.Trida Trida>Beton 1']));
        store.revert(store.list().find(line => line.kind === 'edit'));
        expect(a.propertySets.S1.Status).toBe('Nový');
        store.undo();
        expect(a.propertySets.S1.Status).toBe('x');
        store.revertAll();
        expect(plain(store.changes)).toBe('{}');
        expect(plain(b.propertySets)).toBe(plain({ S1: shared, S2: { Kod: '7' } }));
    });

    it('elements with the same GUID are edited apart', () => {
        b.guid = 'A';
        store.setValue([b], 'S1', 'Status', 'x');
        expect(a.propertySets.S1.Status).toBe('Nový');
        expect(plain(store.ofFile('f'))).toBe(plain([{ guid: 'A', ifcId: '11', changes: { S1: { Status: 'x' } } }]));
    });

    it('goes on with work from another time, also when the records were numbered again', () => {
        store.setValue([a, b], 'S1', 'Status', 'x');
        store.setValue([b], 'S2', 'Kod', '8');
        const saved = JSON.parse(plain(store.ofFile('f')));
        saved.push({ guid: 'gone', ifcId: '99', changes: { S1: { Status: 'x' } } });
        const again = [
            { ifcId: '21', guid: 'B', fileId: 'g', propertySets: { S1: { Status: 'Nový' }, S2: { Kod: '7' } } },
            { ifcId: '10', guid: 'A', fileId: 'g', propertySets: { S1: { Status: 'Nový' } } }
        ];
        store.setValue([again[1]], 'S1', 'Status', 'moje');
        const result = store.restore(again, saved);
        expect(plain(result)).toBe(plain({ changed: 1, refused: 0, missing: 1 }));
        expect(again[0].propertySets.S1.Status + again[0].propertySets.S2.Kod).toBe('x8');
        expect(again[1].propertySets.S1.Status).toBe('moje');
    });

    it('forgets a closed file, its steps too', () => {
        const other = { ifcId: '10', guid: 'A', fileId: 'g', propertySets: { S1: shared } };
        store.setValue([a, other], 'S1', 'Status', 'x');
        store.setValue([a], 'S1', 'Status', 'y');
        store.drop('f');
        expect(plain(Object.keys(store.changes))).toBe('["g|||10"]');
        store.undo();
        expect(store.canUndo).toBe(false);
        expect(other.propertySets.S1.Status).toBe('Nový');
    });
});

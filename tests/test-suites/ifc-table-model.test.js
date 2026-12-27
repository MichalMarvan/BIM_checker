// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan

describe('IFC table: columns and rows', () => {
    const C = () => window.IfcTableColumns;
    const R = () => window.IfcTableRows;
    const guid = n => `2nvrQLQWDBLACLkbl6BM${String(n).padStart(2, '0')}`;
    const element = (n, name, props, entity = 'IFCWALL') =>
        ({ guid: guid(n), ifcId: String(n), entity, name, layer: 'L1', fileName: 'a.ifc', fileId: 'a', propertySets: props ? { P: props } : {} });
    const items = [
        element(1, 'Pilota 10', { Status: 'Nový', Material: 'beton', Volume: '100' }),
        element(2, 'Pilota 2', { Status: 'Nový', Material: 'Nevyplněno', Volume: '25' }),
        element(3, 'Římsa', { Status: 'Nový', Material: 'ocel C30' }),
        element(4, 'Most', null, 'IFCBUILDING')
    ];
    const ids = ['P|||Status', 'P|||Material', 'P|||Volume'];
    const view = options => R().build({ items, kind: 'all', ids, ...options });
    const names = options => view(options).items.map(item => item.name).join('|');

    it('counts placeholders as not filled and finds values shared by everybody', () => {
        const info = C().describe(items, ids);
        expect(info.get('P|||Status').common).toBe('Nový');
        expect(info.get('P|||Material').common).toBe(null);
        expect(info.get('P|||Material').filled).toBe(2);
        expect(info.get('P|||Volume').filled).toBe(2);
        expect(info.get('P|||Volume').total).toBe(3);
        expect(C().describe(items.slice(0, 1), ids).get('P|||Status').common).toBe(null);
    });

    it('a building, a layer or a person does not hide what the elements have in common', () => {
        const site = { ...element(8, 'Stavba', { Volume: '7' }, 'IFCSITE') };
        const layer = { ...element(9, 'DS', null, 'IFCPRESENTATIONLAYERASSIGNMENT'), guid: 'DS' };
        const info = C().describe([...items, site, layer], [...ids, '__entity__']);
        expect(info.get('P|||Status').common).toBe('Nový');
        expect(info.get('__entity__').common).toBe('IFCWALL');
        const own = C().describe([...items, element(8, 'Stavba', { Address: 'Praha' }, 'IFCSITE')], ['P|||Address']).get('P|||Address');
        expect(own.common).toBe(null);
        expect(own.filled).toBe(1);
    });

    it('an element without any property counts as not filled', () => {
        const info = C().describe([...items, element(10, 'Holá stěna', null)], ids).get('P|||Status');
        expect(info.total).toBe(4);
        expect(info.common).toBe(null);
    });

    it('one element never folds, a property missing everywhere does', () => {
        expect(C().describe(items, ['P|||Unknown']).get('P|||Unknown').common).toBe('');
    });

    it('shows elements only, without layers, people and types', () => {
        const others = [
            { ...element(5, 'x'), guid: 'DS_SFDI_potrubí', entity: 'IFCPRESENTATIONLAYERASSIGNMENT' },
            { ...element(6, 'x'), guid: 'Novák', entity: 'IFCPERSON' },
            element(7, 'x', null, 'IFCWALLTYPE')
        ];
        expect(R().build({ items: [...items, ...others], kind: 'elements', ids }).items.length).toBe(4);
        expect(R().build({ items: [...items, ...others], kind: 'all', ids }).items.length).toBe(7);
    });

    it('search takes words, columns and regular expressions', () => {
        expect(names({ search: 'pilota beton' })).toBe('Pilota 10');
        expect(names({ search: 'ocel C30' })).toBe('Římsa');
        expect(names({ search: 'Material nevypl' })).toBe('Pilota 2');
        expect(names({ search: 'P.Volume 25' })).toBe('Pilota 2');
        expect(names({ search: '/^Pilota \\d$/g' })).toBe('Pilota 2');
        expect(names({ search: 'Name /^ř/i' })).toBe('Římsa');
        let message = '';
        try { view({ search: '/(/' }); } catch (error) { message = error.message; }
        expect(message.length > 0).toBe(true);
    });

    it('filters of columns add up', () => {
        const filters = entries => ({ filters: new Map(entries) });
        expect(names(filters([['P|||Material', { values: new Set(['beton', 'Nevyplněno']) }]]))).toBe('Pilota 10|Pilota 2');
        expect(names(filters([['P|||Material', { unfilled: true }]]))).toBe('Pilota 2|Most');
        expect(names(filters([['P|||Volume', { min: 20, max: 50 }]]))).toBe('Pilota 2');
        expect(names(filters([['P|||Material', { unfilled: true }], ['__entity__', { values: new Set(['IFCWALL']) }]]))).toBe('Pilota 2');
        expect(names({ onlyUnfilled: true })).toBe('Pilota 2|Římsa|Most');
    });

    it('sorts naturally in both directions', () => {
        expect(names({ sort: { id: '__name__', direction: 'asc' } })).toBe('Most|Pilota 2|Pilota 10|Římsa');
        expect(names({ sort: { id: 'P|||Volume', direction: 'desc' } })).toBe('Pilota 10|Pilota 2|Římsa|Most');
    });

    it('groups keep the order of rows, put the unfilled last and can be collapsed', () => {
        const rows = view({ groupBy: 'P|||Material', collapsed: new Set(['beton']) }).rows;
        expect(rows.map(row => row.group ? `[${row.label}:${row.items.length}]` : row.item.name).join(' '))
            .toBe('[beton:1] [ocel C30:1] Římsa [:2] Pilota 2 Most');
    });

    it('layout keeps order, hides, pins and puts new columns at the end', () => {
        const layout = { ...C().emptyLayout(), order: ['P|||Volume', 'P|||Status'], hidden: ['P|||Status'], pinned: ['P|||Material'] };
        expect(C().arrange(ids, layout).join()).toBe('P|||Material,P|||Volume');
        expect(C().arrange(ids, C().emptyLayout()).join()).toBe(ids.join());
    });

    it('grid draws only what is visible and keeps the pinned part', () => {
        const box = document.createElement('div');
        box.style.cssText = 'position:fixed;left:0;top:0;width:600px;height:400px;overflow:auto';
        document.body.appendChild(box);
        try {
            const many = Array.from({ length: 50000 }, (_, i) => ({ item: { n: i } }));
            const columns = Array.from({ length: 60 }, (_, i) => ({ id: String(i), width: 120, pinned: i === 0 }));
            const grid = new window.IfcTableGrid(box, {
                header: column => document.createTextNode(column.id),
                cell: (row, column, cell) => { cell.textContent = `${row.item.n}/${column.id}`; }
            });
            grid.setData(many, columns);
            const cells = () => [...box.querySelectorAll('[role="gridcell"]')].map(cell => cell.textContent);
            expect(cells().length < 400).toBe(true);
            expect(cells().includes('0/0')).toBe(true);
            box.scrollTop = 40000 * 32;
            box.scrollLeft = 30 * 120;
            grid.draw();
            expect(cells().includes('40000/0')).toBe(true);
            expect(cells().includes('40000/31')).toBe(true);
            expect(cells().includes('0/0')).toBe(false);
            const kept = [...box.querySelectorAll('[role="gridcell"]')].find(cell => cell.textContent === '40000/31');
            box.scrollLeft += 240;
            grid.draw();
            expect(kept.isConnected).toBe(true);
            expect(cells().filter(text => text === '40000/31').length).toBe(1);
            grid.setActive(49999, 59);
            expect(cells().includes('49999/59')).toBe(true);
            expect(box.getAttribute('aria-rowcount')).toBe('50001');
        } finally {
            box.remove();
        }
    });
});

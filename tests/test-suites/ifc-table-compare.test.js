// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan

describe('IFC table: comparing files', () => {
    const X = () => window.IfcTableCompare;
    const item = (kind, props) => ({ entity: 'IFCWALL', name: '-', layer: '-', guid: 'g', propertySets: { P: { Kind: kind, ...props } } });
    const files = [
        [item('pilota', { Beton: 'C30', Vyztuz: 'B500B' }), item('pilota', { Beton: 'C30' }), item('římsa', { Beton: 'C25' }), item('', {})],
        [item('pilota', { Beton: 'C 30/37', Vyztuz: 'Nevyplněno' }), item('obrubník', {})],
        [item('římsa', { Beton: 'C25' })]
    ];
    const ids = ['P|||Kind', 'P|||Beton', 'P|||Vyztuz', 'P|||Nic'];
    const compare = () => X().compare(files, 'P|||Kind', ids);
    const property = (kind, id) => compare().kinds.find(entry => entry.value === kind).properties.find(entry => entry.id === id);

    it('offers only columns whose values appear in more files', () => {
        const offered = X().candidates(files, ids);
        expect(offered.map(entry => `${entry.id}:${entry.shared}`).join()).toBe('P|||Kind:2,P|||Beton:1');
    });

    it('tells how far each file fills a property of the same kind', () => {
        const cells = property('pilota', 'P|||Vyztuz').files;
        expect(cells.map(cell => `${cell.filled}/${cell.total}`).join()).toBe('1/2,0/1,0/0');
        expect(property('pilota', 'P|||Vyztuz').level).toBe('missing');
    });

    it('different values are not a difference, a property nobody fills is not either', () => {
        const beton = property('pilota', 'P|||Beton');
        expect(beton.level).toBe(null);
        expect(beton.files[1].values.get('C 30/37')).toBe(1);
        expect(property('pilota', 'P|||Nic').level).toBe(null);
    });

    it('a property filled only at some elements is a partial difference', () => {
        const partial = X().compare([[item('a', { Beton: 'x' }), item('a', {})], [item('a', { Beton: 'y' })]], 'P|||Kind', ids);
        expect(partial.kinds[0].properties.find(entry => entry.id === 'P|||Beton').level).toBe('partial');
    });

    it('kinds of a single file and elements without a kind stand apart', () => {
        const result = compare();
        expect(result.kinds.map(kind => kind.value).join()).toBe('pilota,římsa');
        expect(result.alone.map(kind => `${kind.value}:${kind.counts.join('/')}`).join()).toBe('obrubník:0/1/0');
        expect(result.unnamed.join('/')).toBe('1/0/0');
        expect(result.kinds[0].properties.some(entry => entry.id === 'P|||Kind')).toBe(false);
    });
});

/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
// IDS editor: opening a facet and saving it must not lose or change anything,
// and names taken from bSDD have to be the ones IFC files contain.

describe('IDS editor', () => {
    const modals = window.idsEditorModals;
    const NS = 'xmlns="http://standards.buildingsmart.org/IDS" xmlns:xs="http://www.w3.org/2001/XMLSchema"';

    function idsWith(facet, section = 'requirements') {
        const wall = '<entity><name><simpleValue>IFCWALL</simpleValue></name></entity>';
        const applicability = section === 'applicability' ? facet : wall;
        const requirements = section === 'requirements' ? `<requirements>${facet}</requirements>` : '';
        return `<ids ${NS}><info><title>t</title></info><specifications><specification name="s" ifcVersion="IFC4">
<applicability minOccurs="0" maxOccurs="unbounded">${applicability}</applicability>${requirements}</specification></specifications></ids>`;
    }

    function facetFrom(xml, section = 'requirements') {
        return window.idsEditorCoreUnderTest.convertFacets(IDSParser.parse(idsWith(xml, section)).specifications[0][section])[0];
    }

    const FORMS = {
        entity: 'EntityForm', property: 'PropertyForm', attribute: 'AttributeForm',
        classification: 'ClassificationForm', material: 'MaterialForm', partOf: 'PartOfForm'
    };

    function withForm(facet, action, section = 'requirements') {
        const original = window.BsddApi.getDictionaries;
        const originalAlert = window.alert;
        window.alert = message => {
            throw new Error(message);
        };
        window.BsddApi.getDictionaries = () => Promise.resolve([]);
        try {
            modals.currentSection = section;
            modals.currentIfcVersion = 'IFC4';
            modals.currentFacetType = facet.type;
            modals[`show${FORMS[facet.type]}`](facet);
            return action();
        } finally {
            window.BsddApi.getDictionaries = original;
            window.alert = originalAlert;
            modals.closeModal();
        }
    }

    function save(facet) {
        let saved = null;
        withForm(facet, () => {
            modals.currentCallback = data => {
                saved = data;
            };
            modals.saveFacet();
        });
        return saved;
    }

    const xmlOf = facet => new IDSXMLGenerator().generateFacetString(facet, '', true);
    const simple = (name, value) => `<${name}><simpleValue>${value}</simpleValue></${name}>`;
    const restricted = (name, base, facets) => `<${name}><xs:restriction base="${base}">${facets}</xs:restriction></${name}>`;
    const property = (value, attributes = 'dataType="IFCLABEL"') =>
        `<property ${attributes} cardinality="optional">${simple('propertySet', 'S')}${simple('baseName', 'P')}${value}</property>`;

    describe('open and save keeps', () => {
        const samples = {
            'a measure data type': property(simple('value', '0.25'), 'dataType="IFCTHERMALTRANSMITTANCEMEASURE"'),
            'a data type the lists do not know': property('', 'dataType="IFCSOMETHINGNEW"'),
            'a property without a value': property(''),
            'a pattern': property(restricted('value', 'xs:string', '<xs:pattern value="DT[0-9]{2}"/>')),
            'several patterns': property(restricted('value', 'xs:string', '<xs:pattern value="A.*"/><xs:pattern value="B.*"/>')),
            'an enumeration of numbers': property(restricted('value', 'xs:double', '<xs:enumeration value="1"/><xs:enumeration value="2"/>'), 'dataType="IFCREAL"'),
            'an exclusive range': property(restricted('value', 'xs:double', '<xs:minExclusive value="0"/><xs:maxExclusive value="5"/>'), 'dataType="IFCREAL"'),
            'a zero bound': property(restricted('value', 'xs:double', '<xs:minInclusive value="0"/>'), 'dataType="IFCREAL"'),
            'a length': property(restricted('value', 'xs:string', '<xs:minLength value="1"/><xs:maxLength value="5"/>')),
            'documentation': property(restricted('value', 'xs:string', '<xs:annotation><xs:documentation>All</xs:documentation></xs:annotation><xs:enumeration value="A"><xs:annotation><xs:documentation>Doc A</xs:documentation></xs:annotation></xs:enumeration>')),
            'a property set pattern': `<property cardinality="required">${restricted('propertySet', 'xs:string', '<xs:pattern value="Pset_.*"/>')}${restricted('baseName', 'xs:string', '<xs:enumeration value="A"/><xs:enumeration value="B"/>')}</property>`,
            'an attribute': `<attribute cardinality="required">${simple('name', 'Name')}${restricted('value', 'xs:string', '<xs:enumeration value="A"/><xs:enumeration value="B"/>')}</attribute>`,
            'an attribute name pattern': `<attribute cardinality="required">${restricted('name', 'xs:string', '<xs:pattern value=".*Name"/>')}</attribute>`,
            'a classification': `<classification uri="https://example.org/x" cardinality="required">${restricted('value', 'xs:string', '<xs:pattern value="Ss_.*"/>')}${simple('system', 'Uniclass')}</classification>`,
            'a material': `<material cardinality="required">${restricted('value', 'xs:string', '<xs:enumeration value="A"/><xs:enumeration value="B"/>')}</material>`,
            'a simple material': `<material cardinality="required">${simple('value', 'Beton')}</material>`,
            'any material': '<material cardinality="required"></material>',
            'an entity enumeration': `<entity>${restricted('name', 'xs:string', '<xs:enumeration value="IFCWALL"/><xs:enumeration value="IFCSLAB"/>')}${simple('predefinedType', 'X')}</entity>`,
            'a partOf': `<partOf relation="IFCRELNESTS" cardinality="required"><entity>${restricted('name', 'xs:string', '<xs:pattern value="IFC.*"/>')}</entity></partOf>`
        };
        for (const [label, xml] of Object.entries(samples)) {
            it(label, () => {
                const facet = facetFrom(xml);
                expect(xmlOf(save(facet))).toBe(xmlOf(facet));
            });
        }
    });

    describe('editing', () => {
        it('an empty value field means any value', () => {
            const saved = withForm({ type: 'property', propertySet: 'S', baseName: 'P' }, () => modals.getPropertyData());
            expect(saved.value === undefined).toBe(true);
        });

        it('offers exclusive bounds', () => {
            const facet = facetFrom(property(restricted('value', 'xs:double', '<xs:minExclusive value="0"/>'), 'dataType="IFCREAL"'));
            const saved = withForm(facet, () => {
                document.getElementById('boundsMin').value = '2';
                document.getElementById('boundsMax').value = '7';
                return modals.getPropertyData();
            });
            const xml = xmlOf(saved);
            expect(xml.includes('<xs:minExclusive value="2"/>')).toBe(true);
            expect(xml.includes('<xs:maxInclusive value="7"/>')).toBe(true);
            expect(xml.includes('base="xs:double"')).toBe(true);
        });

        it('uses the restriction base the data type requires', () => {
            const saved = withForm({ type: 'property', propertySet: 'S', baseName: 'P', dataType: 'IFCREAL', value: { type: 'enumeration', values: ['1'] } }, () => {
                document.querySelector('.enum-value').value = '2';
                return modals.getPropertyData();
            });
            expect(xmlOf(saved).includes('<xs:restriction base="xs:double">')).toBe(true);
        });

        it('keeps the documentation of the values that stay', () => {
            const facet = facetFrom(property(restricted('value', 'xs:string', '<xs:enumeration value="A"><xs:annotation><xs:documentation>Doc A</xs:documentation></xs:annotation></xs:enumeration><xs:enumeration value="B"/>')));
            const xml = withForm(facet, () => {
                document.querySelectorAll('.enum-value')[1].value = 'C';
                return xmlOf(modals.getPropertyData());
            });
            expect(xml.includes('Doc A')).toBe(true);
            expect(xml.includes('value="C"')).toBe(true);
        });

        it('a changed name that was an enumeration stays an enumeration', () => {
            const facet = facetFrom(`<entity>${restricted('name', 'xs:string', '<xs:enumeration value="IFCWALL"/><xs:enumeration value="IFCSLAB"/>')}</entity>`);
            const xml = withForm(facet, () => {
                document.getElementById('entityName').value = 'IFCWALL, IFCDOOR';
                return xmlOf(modals.getEntityData());
            });
            expect(xml.includes('<xs:enumeration value="IFCDOOR"/>')).toBe(true);
        });

        it('offers every data type of the IFC version', () => {
            const options = withForm({ type: 'property' }, () => Array.from(document.getElementById('propertyDataType').options, option => option.value));
            for (const type of ['IFCLABEL', 'IFCLENGTHMEASURE', 'IFCIDENTIFIER', 'IFCLOGICAL', 'IFCDATE']) expect(options.includes(type)).toBe(true);
            expect(options.includes('IFCALIGNMENTTYPEENUM')).toBe(false);
        });
    });

    describe('bSDD', () => {
        const classProperty = {
            name: 'Acoustic Rating', propertyCode: 'AcousticRating', propertySet: 'Pset_WallCommon', dataType: 'String', ifcDataType: 'IfcText',
            uri: 'https://example.org/class/IfcWall/prop/Pset_WallCommon/AcousticRating', propertyUri: 'https://example.org/prop/AcousticRating'
        };

        async function withApi(responses, action) {
            const original = window.BsddApi._fetchCached;
            window.BsddApi._fetchCached = path => {
                const key = Object.keys(responses).find(part => path.includes(part));
                return Promise.resolve(key ? responses[key] : {});
            };
            try {
                return await action();
            } finally {
                window.BsddApi._fetchCached = original;
            }
        }

        it('class properties carry the IFC code, data type and property URI', async () => {
            const [property_] = await withApi({ '/api/Class/v1': { classProperties: [classProperty] } }, () => window.BsddApi.getClassProperties('x'));
            expect(property_.code).toBe('AcousticRating');
            expect(property_.ifcDataType).toBe('IFCTEXT');
            expect(property_.uri).toBe('https://example.org/prop/AcousticRating');
        });

        it('property search returns properties, not classes', async () => {
            const found = await withApi({ 'TypeFilter=Property': { properties: [{ name: 'Fire Rating', code: 'FireRating', uri: 'u', dictionaryUri: 'd' }], dictionaries: [{ uri: 'd', name: 'Dict' }] } },
                () => window.BsddApi.searchProperties('fire'));
            expect(found[0].value).toBe('FireRating');
            expect(found[0].dictionaryName).toBe('Dict');
        });

        it('picking a property fills its code, set, data type and URI', () => {
            const saved = withForm({ type: 'property' }, () => {
                modals.applyBsddProperty({ value: 'AcousticRating', propertySet: 'Pset_WallCommon', ifcDataType: 'IFCTEXT', uri: 'https://example.org/prop/AcousticRating' });
                document.getElementById('propertyBaseName').value = 'AcousticRating';
                return modals.getPropertyData();
            });
            expect(saved.propertySet.value).toBe('Pset_WallCommon');
            expect(saved.dataType).toBe('IFCTEXT');
            expect(saved.uri).toBe('https://example.org/prop/AcousticRating');
        });

        it('a class offers its property sets, never its own name', async () => {
            const items = await withApi({
                '/api/Class/v1': { classProperties: [classProperty, { ...classProperty, propertySet: 'Qto_WallBaseQuantities' }] },
                '/api/TextSearch': { classes: [{ name: 'Wall', code: 'IfcWall', uri: 'x', dictionaryUri: 'd' }] }
            }, async () => {
                const found = await modals.searchPropertySets('wall', '', ['Pset_WallCommon', 'Pset_SlabCommon']);
                expect(found[0].name).toBe('Pset_WallCommon');
                const wall = found.find(item => item.name === 'Wall');
                return wall.expand();
            });
            expect(items.map(item => item.name)).toEqual(['Pset_WallCommon', 'Qto_WallBaseQuantities']);
        });

        it('a class fills the classification with the system name and the class code', async () => {
            const saved = await withForm({ type: 'classification' }, async () => {
                window.BsddApi.getDictionaries = () => Promise.resolve([{ uri: 'd', name: 'Uniclass 2015', version: '1' }]);
                await modals.applyBsddClass({ name: 'Wall', code: 'Ss_25', uri: 'u', dictionaryUri: 'd', dictionaryName: 'x/uniclass' });
                return modals.getClassificationData();
            });
            expect(saved.system.value).toBe('Uniclass 2015');
            expect(saved.value.value).toBe('Ss_25');
            expect(saved.uri).toBe('u');
        });

        it('a typed material name is saved', () => {
            const saved = withForm({ type: 'material' }, () => {
                document.getElementById('restrictionValue').value = 'Beton';
                return modals.getMaterialData();
            });
            expect(saved.value.value).toBe('Beton');
        });
    });

    describe('official names', () => {
        it('property sets match the published templates', () => {
            expect(window.getPropertySetsForVersion('IFC2X3').length).toBe(317);
            expect(window.getPropertySetsForVersion('IFC4').length).toBe(513);
            expect(window.getPropertySetsForVersion('IFC4X3_ADD2').length).toBe(760);
            expect(window.getPropertySetsForVersion('IFC4X3_ADD2').includes('Pset_WallCommon')).toBe(true);
        });
        it('every offered entity exists in some IFC version', async () => {
            const known = new Set();
            for (const version of ['IFC2X3', 'IFC4', 'IFC4X3_ADD2']) {
                const data = await fetch(`../assets/data/ifc-hierarchy-${version}.json`).then(response => response.json());
                Object.keys(data.classes).forEach(name => known.add(name));
            }
            expect(window.IFC_ENTITY_TYPES.filter(name => !known.has(name))).toEqual([]);
        });
    });
});

describe('IDS round trip', () => {
    const NS = 'xmlns="http://standards.buildingsmart.org/IDS" xmlns:xs="http://www.w3.org/2001/XMLSchema"';

    it('keeps annotations and significant whitespace', () => {
        const restriction = '<xs:restriction base="xs:string"><xs:annotation><xs:documentation xml:lang="cs">Popis &amp; víc</xs:documentation></xs:annotation>'
            + '<xs:enumeration value="A"><xs:annotation><xs:documentation>Doc A</xs:documentation></xs:annotation></xs:enumeration></xs:restriction>';
        const source = `<ids ${NS}><info><title> t </title></info><specifications><specification name="s" ifcVersion="IFC4"><applicability>
<attribute><name><simpleValue>Name</simpleValue></name><value><simpleValue> x </simpleValue></value></attribute><material><value>${restriction}</value></material></applicability></specification></specifications></ids>`;
        const parsed = IDSParser.parse(source);
        const generated = new IDSXMLGenerator().generateIDS({ ...parsed.info, specifications: parsed.specifications });
        const again = IDSParser.parse(generated);
        expect(again.specifications).toEqual(parsed.specifications);
        expect(again.info.title).toBe(' t ');
        const doc = new DOMParser().parseFromString(generated, 'text/xml');
        const docs = Array.from(doc.getElementsByTagNameNS('http://www.w3.org/2001/XMLSchema', 'documentation'), node => node.textContent);
        expect(docs).toEqual(['Popis & víc', 'Doc A']);
        expect(parsed.specifications[0].applicability[1].value.type).toBe('enumeration');
        expect(parsed.specifications[0].applicability[0].value.value).toBe(' x ');
    });
});

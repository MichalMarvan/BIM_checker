/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
// Spatial structure: IFC 4.3 facilities, elements inside assemblies and spatial elements with their own shape.
describe('IFC spatial structure', () => {
    let extractSpatialHierarchy, collectAllElementIds, detectProductTypes, HIDDEN_PRODUCT_TYPES, parseStepText, EntityIndex;
    beforeEach(async () => {
        const engine = '../../assets/js/3d/ifc-engine/';
        ({ extractSpatialHierarchy, collectAllElementIds } = await import(engine + 'properties/spatial.js'));
        ({ detectProductTypes } = await import(engine + 'parser/product-detect.js'));
        ({ HIDDEN_PRODUCT_TYPES } = await import(engine + 'constants.js'));
        ({ parseStepText } = await import(engine + 'parser/step-parser.js'));
        ({ EntityIndex } = await import(engine + 'parser/entity-index.js'));
    });
    const index = data => new EntityIndex(parseStepText(`ISO-10303-21; HEADER; FILE_SCHEMA(('IFC4X3_ADD2')); ENDSEC; DATA; ${data} ENDSEC; END-ISO-10303-21;`).entities);
    const shape = '#90=IFCPRODUCTDEFINITIONSHAPE($,$,(#91)); #91=IFCSHAPEREPRESENTATION($,\'Body\',\'Tessellation\',(#92));';

    it('follows facilities and their parts', () => {
        const tree = extractSpatialHierarchy(index(`
#1=IFCPROJECT('p',$,'P',$,$,$,$,$,$);
#2=IFCSITE('s',$,'S',$,$,$,$,$,$,$,$,$,$,$);
#3=IFCBRIDGE('b',$,'Most',$,$,$,$,$,.ELEMENT.,$);
#4=IFCBRIDGEPART('bp',$,'Spodní stavba',$,$,$,$,$,.ELEMENT.,.VERTICAL.,.SUBSTRUCTURE.);
#5=IFCFACILITYPARTCOMMON('fp',$,'Část',$,$,$,$,$,.ELEMENT.,.LATERAL.,.SEGMENT.);
#6=IFCPIER('w',$,'Pilíř',$,$,$,$,$,$);
#10=IFCRELAGGREGATES('a',$,$,$,#1,(#2));
#11=IFCRELAGGREGATES('b',$,$,$,#2,(#3));
#12=IFCRELAGGREGATES('c',$,$,$,#3,(#4));
#13=IFCRELAGGREGATES('d',$,$,$,#4,(#5));
#14=IFCRELCONTAINEDINSPATIALSTRUCTURE('e',$,$,$,(#6),#5);`));
        const part = tree.children[0].children[0].children[0].children[0];
        expect(part.type).toBe('IFCFACILITYPARTCOMMON');
        expect(part.elements[0].name).toBe('Pilíř');
    });

    it('lists the parts of an assembly with the assembly', () => {
        const tree = extractSpatialHierarchy(index(`
#1=IFCPROJECT('p',$,'P',$,$,$,$,$,$);
#2=IFCBUILDINGSTOREY('s',$,'1NP',$,$,$,$,$,$,$);
#3=IFCELEMENTASSEMBLY('a',$,'Nosník',$,$,$,$,$,$,$);
#4=IFCPLATE('p1',$,'Plech',$,$,$,$,$,$);
#5=IFCMECHANICALFASTENER('m',$,'Šroub',$,$,$,$,$,$,$,$);
#10=IFCRELAGGREGATES('x',$,$,$,#1,(#2));
#11=IFCRELAGGREGATES('y',$,$,$,#3,(#4,#5));
#12=IFCRELCONTAINEDINSPATIALSTRUCTURE('z',$,$,$,(#3),#2);`));
        expect(collectAllElementIds(tree).sort().join()).toBe('3,4,5');
    });

    it('survives a structure that aggregates itself', () => {
        const tree = extractSpatialHierarchy(index(`
#1=IFCPROJECT('p',$,'P',$,$,$,$,$,$);
#2=IFCSITE('s',$,'S',$,$,$,$,$,$,$,$,$,$,$);
#10=IFCRELAGGREGATES('x',$,$,$,#1,(#2));
#11=IFCRELAGGREGATES('y',$,$,$,#2,(#2));`));
        expect(tree.children[0].children.length).toBe(0);
    });

    it('draws terrain stored in a site', () => {
        const site = (id, representation) => `#${id}=IFCSITE('s${id}',$,'S',$,$,$,${representation},$,$,$,$,$,$,$);`;
        // The site with a shape comes last, after more sites without one than a type sample covers.
        const types = detectProductTypes(index(`${site(2, '$')} ${site(3, '$')} ${site(4, '$')} ${site(5, '#90')} ${shape}`));
        expect(types.has('IFCSITE')).toBe(true);
        expect(detectProductTypes(index(site(2, '$'))).has('IFCSITE')).toBe(false);
    });

    it('does not draw zones over the construction', () => {
        expect(HIDDEN_PRODUCT_TYPES.has('IFCSPATIALZONE')).toBe(true);
        expect(HIDDEN_PRODUCT_TYPES.has('IFCEXTERNALSPATIALELEMENT')).toBe(true);
    });
});

describe('Viewer framing', () => {
    let THREE, selectionBox, alignmentToScene;
    beforeEach(async () => {
        THREE = await import('../../assets/js/vendor/three/three.module.js');
        ({ selectionBox } = await import('../../assets/js/3d/ifc-engine/viewer/selection-box.js'));
        ({ alignmentToScene } = await import('../../assets/js/3d/ifc-engine/viewer/points-bbox.js'));
    });
    const cube = (expressId, x) => {
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
        mesh.position.set(x, 0, 0);
        mesh.userData = { expressId };
        mesh.updateMatrixWorld();
        return mesh;
    };

    it('frames every selected element and every piece of it', () => {
        const models = new Map([['a', { meshes: [cube(1, 0), cube(1, 5), cube(9, 100)] }], ['b', { meshes: [cube(1, -10)] }]]);
        const box = selectionBox(models, [{ modelId: 'a', expressId: 1 }, { modelId: 'b', expressId: 1 }, { modelId: 'gone', expressId: 1 }]);
        expect([box.min.x, box.max.x].join()).toBe('-10.5,5.5');
        expect(selectionBox(models, [{ modelId: 'a', expressId: 77 }])).toBe(null);
    });

    it('frames an element of a merged model', () => {
        const mesh = new THREE.Mesh(new THREE.BufferGeometry());
        mesh.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 1, 1, 50, 50, 50]), 3));
        const models = new Map([['a', { merged: true, meshes: [mesh], mergedTable: [{ expressId: 3, vertStart: 0, vertCount: 2 }, { expressId: 4, vertStart: 2, vertCount: 1 }] }]]);
        expect(selectionBox(models, [{ modelId: 'a', expressId: 3 }]).max.x).toBe(1);
    });

    it('puts alignment points where the scene draws them', () => {
        expect(alignmentToScene([10, 20, 30], [1, 2, 3]).join()).toBe('9,28,-23');
        expect(alignmentToScene([10, 20, 30]).join()).toBe('10,30,-20');
    });
});

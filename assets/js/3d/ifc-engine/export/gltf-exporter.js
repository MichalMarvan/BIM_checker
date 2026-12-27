// GLB of whole models for 3D Tiles. The scene has Y up like glTF; viewers of 3D Tiles turn it to Z up.

import * as THREE from 'three';

let _GLTFExporterClass = null;
async function _loadExporter() {
    if (_GLTFExporterClass) {
        return _GLTFExporterClass;
    }
    const mod = await import('three/examples/jsm/exporters/GLTFExporter.js');
    _GLTFExporterClass = mod.GLTFExporter;
    return _GLTFExporterClass;
}

/**
 * Export an array of THREE.Object3D (from exportableMesh()) as a single
 * GLB binary.
 *
 * @param {THREE.Object3D[]} objects
 * @param {{ binary?: boolean, embedImages?: boolean, onlyVisible?: boolean }} opts
 * @returns {Promise<ArrayBuffer>} binary GLB
 */
export async function exportObjectsToGlb(objects, opts = {}) {
    if (!Array.isArray(objects) || objects.length === 0) {
        throw new Error('exportObjectsToGlb: at least one object required');
    }
    const Exporter = await _loadExporter();
    const exporter = new Exporter();
    return new Promise((resolve, reject) => {
        exporter.parse(
            objects,
            (gltf) => {
                // With binary:true, gltf is an ArrayBuffer
                if (gltf instanceof ArrayBuffer) {
                    resolve(gltf);
                } else {
                    reject(new Error('GLTFExporter did not return ArrayBuffer (binary mode expected)'));
                }
            },
            (err) => reject(err),
            {
                binary: true,
                embedImages: opts.embedImages !== false,
                onlyVisible: opts.onlyVisible !== false,
                includeCustomExtensions: true,
            },
        );
    });
}

/**
 * Plain copy of a mesh of the viewer: no edges, selection colours or attributes of its shaders.
 * @param {THREE.Mesh} mesh
 * @param {Float32Array} [colors] - original colours when the mesh is recoloured now
 */
export function exportableMesh(mesh, colors) {
    mesh.updateWorldMatrix(true, false);
    const geometry = new THREE.BufferGeometry();
    for (const name of ['position', 'normal']) {
        if (mesh.geometry.getAttribute(name)) {
            geometry.setAttribute(name, mesh.geometry.getAttribute(name));
        }
    }
    const color = mesh.geometry.getAttribute('color');
    if (color) {
        geometry.setAttribute('color', colors ? new THREE.BufferAttribute(colors, color.itemSize) : color);
    }
    geometry.setIndex(mesh.geometry.index);
    const own = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const material = new THREE.MeshStandardMaterial({ color: color ? 0xffffff : own.color, vertexColors: Boolean(color), side: THREE.DoubleSide, metalness: 0, roughness: 0.8 });
    const copy = new THREE.Mesh(geometry, material);
    copy.applyMatrix4(mesh.matrixWorld);
    return copy;
}

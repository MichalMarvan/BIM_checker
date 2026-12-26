// Phase 6.8.2 — Alignment scene visualization.
//
// One THREE.Group per loaded alignment. Renders:
//   - polyline (yellow line) along sampled points
//   - station tick markers every TICK_INTERVAL meters (small cones)
//   - optional active-station marker (highlighted sphere)
//
// LandXML alignment lives in IFC world coords (X=East, Y=North, Z=Elevation).
// The IFC viewer rotates the model group -π/2 around X to convert IFC Z-up to
// Three.js Y-up. We do the SAME for alignments so they coexist in the same
// world space as the loaded models.

import * as THREE from 'three';
import { pointAtStation, stationRange } from '../alignment/discretize.js';

const ALIGNMENT_COLOR = 0xfbbf24;          // amber
const ACTIVE_COLOR = 0xef4444;
const TICK_COLOR = 0xfbbf24;
const TICK_INTERVAL = 100;                  // station marker every 100m

export class AlignmentVisuals {
  constructor(viewerCore) {
    this._viewer = viewerCore;
    this._byId = new Map();   // alignmentId → { group, sampled, polylineMesh, ticks, activeMarker }
  }

  /** Add or replace an alignment in the scene. */
  add(alignmentId, sampled) {
    this.remove(alignmentId);
    const group = new THREE.Group();
    // Match IFC group rotation so alignment shares world space with model
    group.rotation.x = -Math.PI / 2;
    // Federation bake posouvá geometrii modelů o −anchor do scene-local framu
    // (viewer-page.js) — osa musí dostat stejný posun, jinak leží na surových
    // IFC souřadnicích stovky metrů od modelu.
    const a = this._viewer._federationAnchor;
    if (a) group.position.set(-a[0], -a[1], -a[2]);
    group.userData = { alignmentId };

    // Polyline
    const positions = new Float32Array(sampled.points.length * 3);
    for (let i = 0; i < sampled.points.length; i++) {
      positions[i * 3] = sampled.points[i][0];
      positions[i * 3 + 1] = sampled.points[i][1];
      positions[i * 3 + 2] = sampled.points[i][2];
    }
    const lineGeom = new THREE.BufferGeometry();
    lineGeom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const lineMat = new THREE.LineBasicMaterial({
      color: ALIGNMENT_COLOR,
      linewidth: 2,
      depthTest: false,
      transparent: true,
      opacity: 0.9,
    });
    const line = new THREE.Line(lineGeom, lineMat);
    line.renderOrder = 105;
    line.userData = { alignmentDisposable: true };
    group.add(line);

    // Station ticks
    const ticks = [];
    const tickGeom = new THREE.SphereGeometry(0.3, 8, 6);
    const tickMat = new THREE.MeshBasicMaterial({ color: TICK_COLOR, depthTest: false });
    const { min: startSta, max: endSta } = stationRange(sampled);
    let nextTick = Math.ceil(startSta / TICK_INTERVAL) * TICK_INTERVAL;
    for (; nextTick <= endSta; nextTick += TICK_INTERVAL) {
      const pt = pointAtStation(sampled, nextTick);
      if (!pt) continue;
      const m = new THREE.Mesh(tickGeom, tickMat);
      m.position.set(pt.point[0], pt.point[1], pt.point[2]);
      m.renderOrder = 106;
      m.userData = { tickStation: nextTick, alignmentDisposable: false };
      group.add(m);
      ticks.push(m);
    }

    // Active station marker (initially hidden)
    const activeMat = new THREE.MeshBasicMaterial({ color: ACTIVE_COLOR, depthTest: false });
    const active = new THREE.Mesh(new THREE.SphereGeometry(0.5, 12, 8), activeMat);
    active.visible = false;
    active.renderOrder = 107;
    active.userData = { alignmentDisposable: true };
    group.add(active);

    this._viewer._scene.add(group);
    this._byId.set(alignmentId, { group, sampled, line, ticks, activeMarker: active });
  }

  /** Přepolohuje všechny osy podle aktuální kotvy (po jejím nastavení/zrušení). */
  applyAnchor() {
    const a = this._viewer._federationAnchor;
    for (const { group } of this._byId.values()) {
      if (a) group.position.set(-a[0], -a[1], -a[2]);
      else group.position.set(0, 0, 0);
      group.updateMatrixWorld(true);
    }
  }

  setActiveStation(alignmentId, station) {
    const entry = this._byId.get(alignmentId);
    if (!entry) return;
    if (station === null || station === undefined) {
      entry.activeMarker.visible = false;
      return;
    }
    const pt = pointAtStation(entry.sampled, station);
    if (!pt) {
      entry.activeMarker.visible = false;
      return;
    }
    entry.activeMarker.position.set(pt.point[0], pt.point[1], pt.point[2]);
    entry.activeMarker.visible = true;
  }

  setVisible(alignmentId, visible) {
    const entry = this._byId.get(alignmentId);
    if (entry) entry.group.visible = !!visible;
  }

  remove(alignmentId) {
    const entry = this._byId.get(alignmentId);
    if (!entry) return;
    entry.group.traverse(o => {
      if (o.geometry && o.userData?.alignmentDisposable) o.geometry.dispose();
      if (o.material && o.userData?.alignmentDisposable) o.material.dispose();
    });
    this._viewer._scene.remove(entry.group);
    this._byId.delete(alignmentId);
  }

  clear() {
    for (const id of [...this._byId.keys()]) this.remove(id);
  }
}

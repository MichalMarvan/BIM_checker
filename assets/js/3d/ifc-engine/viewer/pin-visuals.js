// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
// Numbered pins of issues: always facing the viewer, the same size at any distance.

import * as THREE from 'three';

const SIZE_PX = 30;
const TEXTURE_PX = 96;

function drawPin(color, label) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = TEXTURE_PX;
  const ctx = canvas.getContext('2d');
  const center = TEXTURE_PX / 2;
  ctx.beginPath();
  ctx.arc(center, center, center - 5, 0, 2 * Math.PI);
  ctx.fillStyle = `#${color.toString(16).padStart(6, '0')}`;
  ctx.fill();
  ctx.lineWidth = 7;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.font = `bold ${label.length > 2 ? 34 : 46}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, center, center + 2);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export class PinVisuals {
  constructor(scene) {
    this._scene = scene;
    this._group = new THREE.Group();
    this._group.name = 'PinVisuals';
    scene.add(this._group);
  }

  addPin({ id, point, color, label }) {
    this.removePin(id);
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
      map: drawPin(color, label), depthTest: false, depthWrite: false, toneMapped: false,
    }));
    sprite.position.set(...point);
    sprite.renderOrder = 110;
    sprite.userData.pinId = id;
    sprite.raycast = () => {};       // elements behind a pin stay clickable, pins use pinAt()
    this._group.add(sprite);
  }

  removePin(id) {
    const sprite = this._group.children.find(child => child.userData.pinId === id);
    if (!sprite) return;
    sprite.material.map.dispose();
    sprite.material.dispose();
    this._group.remove(sprite);
  }

  clear() {
    for (const { userData } of [...this._group.children]) this.removePin(userData.pinId);
  }

  updateScale(camera, canvas) {
    const height = canvas.clientHeight || canvas.height || 1;
    for (const sprite of this._group.children) {
      const viewHeight = camera.isOrthographicCamera
        ? (camera.top - camera.bottom) / camera.zoom
        : 2 * Math.tan(camera.fov * Math.PI / 360) * camera.position.distanceTo(sprite.position);
      sprite.scale.setScalar(SIZE_PX * viewHeight / height);
    }
  }

  /** @returns {string|null} id of the nearest pin under client coordinates */
  pinAt(camera, canvas, clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    let best = null;
    for (const sprite of this._group.children) {
      const p = sprite.position.clone().project(camera);
      const away = Math.hypot(rect.left + (p.x + 1) / 2 * rect.width - clientX, rect.top + (1 - p.y) / 2 * rect.height - clientY);
      if (Math.abs(p.z) <= 1 && away <= SIZE_PX / 2 && (!best || p.z < best.z)) best = { z: p.z, id: sprite.userData.pinId };
    }
    return best && best.id;
  }
}

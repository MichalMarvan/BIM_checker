// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
// Walking through the model: eyes at the height of a person, solid floors and walls, doors can be
// walked through. With `fly` nothing is solid and the height is free.

import * as THREE from 'three';
import { resolveMergedFace } from './merged-model.js';
import { isClippedOut, isPickable } from './selection.js';

const EYE_HEIGHT = 1.7;
const STEP = 0.6;
const BODY = 0.35;
const WALK_SPEED = 3;
const RUN_SPEED = 7;
const TURN_SPEED = 1.6;
const CLIMB_SPEED = 3;
const FALL_SPEED = 9;
const DEPTH = 200;
const VIEW_ANGLE = 70;
const LOOK_SPEED = 0.004;
const MAX_FRAME = 0.1;
const UP = new THREE.Vector3(0, 1, 0);
const DOWN = new THREE.Vector3(0, -1, 0);
const PASSABLE = new Set(['IFCDOOR', 'IFCSPACE', 'IFCOPENINGELEMENT', 'IFCANNOTATION', 'IFCGRID', 'IFCVIRTUALELEMENT']);
const KEYS = {
    KeyW: 'forward', ArrowUp: 'forward', KeyS: 'back', ArrowDown: 'back', KeyA: 'left', KeyD: 'right',
    ArrowLeft: 'turnLeft', ArrowRight: 'turnRight', KeyE: 'up', KeyQ: 'down', ShiftLeft: 'run', ShiftRight: 'run'
};

export class WalkMode {
    constructor(viewer) {
        this._viewer = viewer;
        this._active = false;
        this._pressed = new Set();
        this._raycaster = new THREE.Raycaster();
        this._listeners = [
            [window, 'keydown', event => this._key(event, true)],
            [window, 'keyup', event => this._key(event, false)],
            [window, 'blur', () => this._pressed.clear()],
            [viewer._canvas, 'pointerdown', event => {
                this._look = event.button === 0 ? [event.clientX, event.clientY] : null;
            }],
            [window, 'pointermove', event => this._drag(event)],
            [window, 'pointerup', () => {
                this._look = null;
            }]
        ];
    }

    isActive() {
        return this._active;
    }

    /** @param {[number, number, number]} point - place on a floor in the scene */
    start(point, { fly = false } = {}) {
        const viewer = this._viewer;
        this._fly = fly;
        if (!this._active) {
            viewer.setProjection('perspective');
            const ahead = new THREE.Vector3().subVectors(viewer._controls.target, viewer._camera.position);
            this._yaw = Math.atan2(-ahead.x, -ahead.z);
            this._viewAngle = viewer._camera.fov;
            viewer._camera.fov = VIEW_ANGLE;
            viewer._camera.updateProjectionMatrix();
            viewer._controls.enabled = false;
            this._listeners.forEach(([target, type, listener]) => target.addEventListener(type, listener));
        }
        this._active = true;
        this._pitch = 0;
        this._last = null;
        viewer._camera.position.set(point[0], point[1] + EYE_HEIGHT, point[2]);
        this._turnCamera();
    }

    stop() {
        if (!this._active) {
            return;
        }
        this._active = false;
        this._pressed.clear();
        this._look = null;
        this._listeners.forEach(([target, type, listener]) => target.removeEventListener(type, listener));
        const { _camera: camera, _controls: controls } = this._viewer;
        camera.fov = this._viewAngle;
        camera.updateProjectionMatrix();
        controls.enabled = true;
        controls.update();
    }

    /** Buttons on the screen: 'forward' | 'back' | 'left' | 'right' | 'turnLeft' | 'turnRight' | 'up' | 'down' | 'run' */
    press(direction, down) {
        if (down) {
            this._pressed.add(direction);
        } else {
            this._pressed.delete(direction);
        }
    }

    /** Called for every frame. */
    tick() {
        const now = performance.now();
        if (this._last !== null) {
            this.step(Math.min((now - this._last) / 1000, MAX_FRAME));
        }
        this._last = now;
    }

    step(seconds) {
        const camera = this._viewer._camera;
        const axis = (plus, minus) => Number(this._pressed.has(plus)) - Number(this._pressed.has(minus));
        const speed = this._pressed.has('run') ? RUN_SPEED : WALK_SPEED;
        this._yaw += axis('turnLeft', 'turnRight') * TURN_SPEED * seconds;
        const ahead = new THREE.Vector3(-Math.sin(this._yaw), 0, -Math.cos(this._yaw));
        const right = new THREE.Vector3().crossVectors(ahead, UP);
        const move = ahead.multiplyScalar(axis('forward', 'back')).addScaledVector(right, axis('right', 'left'));
        if (move.lengthSq() > 0) {
            this._move(move.normalize().multiplyScalar(speed * seconds));
        }
        if (this._fly) {
            camera.position.y += axis('up', 'down') * speed * seconds;
        } else {
            this._followFloor(seconds);
        }
        this._turnCamera();
    }

    _move(move) {
        const { position } = this._viewer._camera;
        const wall = this._fly ? null : this._wallAhead(move);
        if (!wall) {
            position.add(move);
            return;
        }
        // Slide along the wall unless something else is in the way.
        const along = move.clone().addScaledVector(wall, -move.dot(wall));
        if (along.lengthSq() > 1e-8 && !this._wallAhead(along)) {
            position.add(along);
        }
    }

    /** @returns {THREE.Vector3|null} horizontal normal of a wall closer than the body needs */
    _wallAhead(move) {
        const direction = move.clone().normalize();
        for (const height of [STEP + 0.05, EYE_HEIGHT]) {
            const from = this._viewer._camera.position.clone();
            from.y += height - EYE_HEIGHT;
            const hit = this._firstHit(from, direction, BODY + move.length());
            if (hit) {
                const normal = hit.face.normal.clone().transformDirection(hit.object.matrixWorld).setY(0);
                return normal.lengthSq() > 1e-6 ? normal.normalize() : direction;
            }
        }
        return null;
    }

    _followFloor(seconds) {
        const { position } = this._viewer._camera;
        const from = position.clone();
        from.y += STEP - EYE_HEIGHT;
        const floor = this._firstHit(from, DOWN, DEPTH);
        if (floor) {
            const rise = floor.point.y + EYE_HEIGHT - position.y;
            position.y += Math.max(-FALL_SPEED * seconds, Math.min(CLIMB_SPEED * seconds, rise));
        }
    }

    _firstHit(from, direction, far) {
        const raycaster = this._raycaster;
        raycaster.set(from, direction);
        raycaster.far = far;
        const planes = this._viewer._activeSectionPlanes();
        const meshes = [...this._viewer._models.values()].flatMap(model => model.meshes.filter(isPickable));
        return raycaster.intersectObjects(meshes, false).find(hit => !isClippedOut(hit.point, planes) && !this._isPassable(hit));
    }

    _isPassable({ object, faceIndex }) {
        const { merged, mergedTable, modelId, ifcType } = object.userData;
        if (!merged) {
            return PASSABLE.has(ifcType);
        }
        const row = resolveMergedFace(mergedTable, faceIndex);
        const hidden = object.geometry.getAttribute('elemHide');
        return !row || hidden?.array[row.vertStart] > 0.98
            || PASSABLE.has(this._viewer._models.get(modelId)?.elementInfo?.get(row.expressId)?.ifcType);
    }

    _turnCamera() {
        const { _camera: camera, _controls: controls } = this._viewer;
        const flat = Math.cos(this._pitch);
        const ahead = new THREE.Vector3(-Math.sin(this._yaw) * flat, Math.sin(this._pitch), -Math.cos(this._yaw) * flat);
        // Turning around the point ahead continues from here when the walk ends.
        controls.target.copy(camera.position).add(ahead);
        camera.lookAt(controls.target);
    }

    _key(event, down) {
        const direction = KEYS[event.code];
        if (!direction || event.ctrlKey || event.metaKey || event.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName) && event.target.type !== 'checkbox') {
            return;
        }
        event.preventDefault();
        this.press(direction, down);
    }

    _drag(event) {
        if (!this._look) {
            return;
        }
        this._yaw += (event.clientX - this._look[0]) * LOOK_SPEED;
        this._pitch = Math.max(-1.4, Math.min(1.4, this._pitch + (event.clientY - this._look[1]) * LOOK_SPEED));
        this._look = [event.clientX, event.clientY];
    }
}

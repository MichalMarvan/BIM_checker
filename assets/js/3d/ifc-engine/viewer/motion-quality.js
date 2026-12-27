/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */

// Decides what to leave out while the camera moves so that the movement stays
// smooth. A still picture always has the full quality, and a graphics card that
// keeps up never loses anything: quality goes down one step at a time, only
// after measured frames were too slow.

const SLOW_FRAME_MS = 21;            // below ~48 FPS a step down is worth it
const VERY_SLOW_FRAME_MS = 30;       // resolution below the display's own is visible
const FRAMES_MEASURED = 10;
const MEASURED_MS = 150;             // slow frames need fewer of them
const FRAMES_SKIPPED = 1;            // the first one after a change also pays for the change
const LONGEST_FRAME_MS = 1000;       // longer = the page slept
const STILL_AFTER_MS = 200;

export class MotionQuality {
  /** @param {number} pixelRatio  drawing-buffer pixels per CSS pixel */
  constructor(pixelRatio = 1) {
    this._steps = [
      { ssao: true, scale: 1 },
      { ssao: false, scale: 1 },
      ...(pixelRatio > 1 ? [{ ssao: false, scale: 1 / pixelRatio }] : []),
      { ssao: false, scale: 0.7 / pixelRatio },
    ];
    this.reset();
  }

  /** Forget what was measured — the scene is different now. */
  reset() {
    this._step = 0;
    this._lastMove = -Infinity;
    this._lastFrame = null;
    this._restartMeasuring();
  }

  _restartMeasuring() {
    this._frames = -FRAMES_SKIPPED;
    this._sum = 0;
  }

  /**
   * Call once per frame, before drawing it.
   * @param {number} now     time in ms
   * @param {boolean} moved  the camera differs from the previous frame
   * @returns {{ssao: boolean, scale: number}} how to draw this frame
   */
  frame(now, moved) {
    const wasMoving = this._lastFrame !== null && this._lastFrame - this._lastMove < STILL_AFTER_MS;
    const interval = now - this._lastFrame;
    if (moved && wasMoving && interval <= LONGEST_FRAME_MS) this._measure(interval);
    else if (moved && !wasMoving) this._restartMeasuring();
    if (moved) this._lastMove = now;
    this._lastFrame = now;
    return this._steps[now - this._lastMove < STILL_AFTER_MS ? this._step : 0];
  }

  _measure(interval) {
    if (this._step === this._steps.length - 1) return;
    if (++this._frames <= 0) return;
    this._sum += interval;
    if (this._frames < FRAMES_MEASURED && this._sum < MEASURED_MS) return;
    const lastStepNext = this._step === this._steps.length - 2;
    if (this._sum / this._frames > (lastStepNext ? VERY_SLOW_FRAME_MS : SLOW_FRAME_MS)) this._step++;
    this._restartMeasuring();
  }
}

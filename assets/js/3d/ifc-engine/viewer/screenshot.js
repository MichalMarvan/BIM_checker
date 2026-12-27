// Picture of the scene (canvas → Blob), with measurement labels and an optional caption.

import * as THREE from 'three';

/**
 * @param {{ scale?: 1|2|4, format?: string, quality?: number, caption?: string[] }} opts
 * @returns {Promise<Blob>}
 */
export async function captureCanvas(viewer, opts = {}) {
    const canvas = renderToCanvas(viewer, [1, 2, 4].includes(opts.scale) ? opts.scale : 1);
    drawLabels(viewer, canvas);
    drawCaption(canvas, (opts.caption || []).filter(Boolean));
    return new Promise((resolve, reject) => {
        canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('toBlob returned null'))), opts.format || 'image/png', opts.quality ?? 0.95);
    });
}

/** Renders once at a multiple of the current size; pixels are copied before the next frame clears them. */
function renderToCanvas(viewer, scale) {
    const { _renderer: renderer, _camera: camera, _scene: scene, _pipeline: pipeline } = viewer;
    const size = renderer.getSize(new THREE.Vector2());
    const pixelRatio = renderer.getPixelRatio();
    const resize = (ratio, factor) => {
        renderer.setPixelRatio(ratio);
        renderer.setSize(size.x * factor, size.y * factor, false);
        const buffer = renderer.getDrawingBufferSize(new THREE.Vector2());
        pipeline?.resize(buffer.x, buffer.y);
    };
    try {
        if (scale !== 1) {
            resize(1, scale);
        }
        viewer._setDrawingQuality?.();
        (pipeline || renderer).render(scene, camera);
        const copy = document.createElement('canvas');
        copy.width = renderer.domElement.width;
        copy.height = renderer.domElement.height;
        copy.getContext('2d').drawImage(renderer.domElement, 0, 0);
        return copy;
    } finally {
        if (scale !== 1) {
            resize(pixelRatio, 1);
        }
    }
}

/** Labels of measurements are HTML over the canvas, so they have to be drawn separately. */
function drawLabels(viewer, canvas) {
    const area = viewer._canvas.getBoundingClientRect();
    const scale = canvas.width / area.width;
    const ctx = canvas.getContext('2d');
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    for (const label of viewer._canvas.parentElement?.querySelectorAll('.measure-label') || []) {
        const box = label.getBoundingClientRect();
        const lines = label.innerText.split('\n').filter(Boolean);
        if (!box.width || !lines.length || getComputedStyle(label).visibility === 'hidden') {
            continue;
        }
        const [x, y, width, height] = [box.left - area.left, box.top - area.top, box.width, box.height].map(value => value * scale);
        const line = height / (lines.length + 0.4);
        ctx.fillStyle = 'rgba(15,23,42,0.85)';
        roundRect(ctx, x, y, width, height, 4 * scale);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.font = `600 ${line * 0.72}px sans-serif`;
        lines.forEach((text, i) => ctx.fillText(text, x + width / 2, y + line * (i + 0.7), width * 0.96));
    }
}

function drawCaption(canvas, lines) {
    if (!lines.length) {
        return;
    }
    const ctx = canvas.getContext('2d');
    const size = Math.max(11, Math.round(canvas.width * 0.014));
    const padding = size * 0.8;
    ctx.font = `${size}px sans-serif`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    const width = Math.min(canvas.width - 2 * padding, Math.max(...lines.map(line => ctx.measureText(line).width)) + 2 * padding);
    const height = lines.length * size * 1.35 + 1.5 * padding;
    const top = canvas.height - height - padding;
    ctx.fillStyle = 'rgba(15,23,42,0.78)';
    roundRect(ctx, padding, top, width, height, size / 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    lines.forEach((line, i) => ctx.fillText(line, 2 * padding, top + padding * 0.8 + i * size * 1.35, width - 2 * padding));
}

function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
}

let _html2canvasPromise = null;
function loadHtml2Canvas() {
    if (!_html2canvasPromise) {
        _html2canvasPromise = import('../../../vendor/optional/html2canvas.js').then(m => m.default || m);
    }
    return _html2canvasPromise;
}

export async function captureViewport(element, opts = {}) {
    const html2canvas = await loadHtml2Canvas();
    const scale = opts.scale && [1, 2, 4].includes(opts.scale) ? opts.scale : 1;
    const canvas = await html2canvas(element, {
        backgroundColor: opts.backgroundColor ?? null,
        scale,
        useCORS: true,
        logging: false,
    });
    const format = opts.format || 'image/png';
    const quality = opts.quality ?? 0.95;
    return new Promise((resolve, reject) => {
        canvas.toBlob(b => b ? resolve(b) : reject(new Error('toBlob returned null')), format, quality);
    });
}

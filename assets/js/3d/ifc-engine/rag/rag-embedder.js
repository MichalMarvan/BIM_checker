// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
// Language model for search by meaning (transformers.js). Everything is computed in the browser; only
// the model itself is downloaded from Hugging Face, once, and the browser keeps it.

export const MODEL_NAME = 'Xenova/paraphrase-multilingual-MiniLM-L12-v2';

let pipelinePromise = null;

async function loadPipeline(onProgress) {
    const { pipeline, env } = await import('../../../vendor/optional/transformers.web.min.js');
    const vendor = new URL('../../../vendor/optional/', import.meta.url);
    const isSafari = /^((?!chrome|android).)*safari/i.test(navigator.userAgent || '');
    const variant = isSafari ? '' : 'asyncify.';
    env.backends.onnx.wasm.wasmPaths = {
        mjs: new URL(`ort-wasm-simd-threaded.${variant}mjs`, vendor).href,
        wasm: new URL(`ort-wasm-simd-threaded.${variant}wasm`, vendor).href
    };
    env.allowLocalModels = false;
    env.allowRemoteModels = true;
    const files = new Map();
    return pipeline('feature-extraction', MODEL_NAME, {
        dtype: 'q8',
        progress_callback({ status, file, loaded, total }) {
            if (status === 'progress' && total) {
                files.set(file, [loaded, total]);
                const sum = i => [...files.values()].reduce((all, sizes) => all + sizes[i], 0);
                onProgress?.({ stage: 'model', done: sum(0), total: sum(1) });
            }
        }
    });
}

/**
 * @param {string[]} texts
 * @param {(progress: { stage: 'model', done: number, total: number }) => void} [onProgress] - download of the model
 * @returns {Promise<Float32Array[]>} vectors of length 1, close for texts with a similar meaning
 */
export async function embedTexts(texts, onProgress) {
    pipelinePromise ||= loadPipeline(onProgress).catch(error => {
        pipelinePromise = null;
        throw error;
    });
    const pipe = await pipelinePromise;
    const { data, dims } = await pipe(texts, { pooling: 'mean', normalize: true });
    const size = dims.at(-1);
    return texts.map((_, i) => Float32Array.from(data.subarray(i * size, (i + 1) * size)));
}

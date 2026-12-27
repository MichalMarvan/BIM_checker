// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan

describe('3D viewer: drawing quality while the camera moves', () => {
    let MotionQuality, PostPipeline, THREE;

    beforeEach(async () => {
        ({ MotionQuality } = await import('../../assets/js/3d/ifc-engine/viewer/motion-quality.js'));
        ({ PostPipeline } = await import('../../assets/js/3d/ifc-engine/viewer/post/pipeline.js'));
        THREE = await import('three');
    });

    const FULL = JSON.stringify({ ssao: true, scale: 1 });
    /** Moves the camera for `count` frames; frameMs says how long a frame takes at the given quality. */
    const move = (quality, clock, count, frameMs) => {
        let state = quality.frame(clock.now, true);
        for (let i = 0; i < count; i++) {
            clock.now += frameMs(state);
            state = quality.frame(clock.now, true);
        }
        return state;
    };

    it('a fast card keeps everything', () => {
        expect(JSON.stringify(move(new MotionQuality(2), { now: 0 }, 200, () => 16.7))).toBe(FULL);
    });

    it('a slower card gives up shading only, and gets it back when the camera stops', () => {
        const quality = new MotionQuality(1);
        const clock = { now: 0 };
        const state = move(quality, clock, 100, s => (s.ssao ? 33 : 16.7));
        expect(state.ssao).toBe(false);
        expect(state.scale).toBe(1);
        expect(quality.frame(clock.now + 50, false).ssao).toBe(false);
        expect(JSON.stringify(quality.frame(clock.now + 400, false))).toBe(FULL);
        expect(quality.frame(clock.now + 420, true).ssao).toBe(false);
    });

    it('a display with double resolution is drawn in single when shading is not enough', () => {
        const state = move(new MotionQuality(2), { now: 0 }, 100, s => (s.ssao ? 90 : s.scale === 1 ? 39 : 16.7));
        expect(state.ssao).toBe(false);
        expect(state.scale).toBe(0.5);
    });

    it('resolution below that of the display is left for really slow cards', () => {
        expect(move(new MotionQuality(1), { now: 0 }, 100, () => 25).scale).toBe(1);
        expect(move(new MotionQuality(1), { now: 0 }, 100, () => 60).scale < 1).toBe(true);
    });

    it('a very slow card does not wait seconds for help', () => {
        const clock = { now: 0 };
        const cost = s => (s.ssao ? 180 : s.scale === 1 ? 120 : 30);
        const quality = new MotionQuality(2);
        let state = quality.frame(0, true);
        while (state.scale === 1 && clock.now < 5000) {
            clock.now += cost(state);
            state = quality.frame(clock.now, true);
        }
        expect(clock.now < 1000).toBe(true);
    });

    it('a pause of the page and another model do not count against the card', () => {
        const quality = new MotionQuality(1);
        const clock = { now: 0 };
        expect(JSON.stringify(move(quality, clock, 5, () => 5000))).toBe(FULL);
        expect(move(quality, clock, 50, () => 33).ssao).toBe(false);
        quality.reset();
        expect(JSON.stringify(move(quality, clock, 50, () => 16.7))).toBe(FULL);
    });

    describe('pipeline', () => {
        const fakeRenderer = () => ({
            targets: [], target: null, setRenderTarget(t) { this.target = t; },
            render() { this.targets.push(this.target?.texture.name ?? 'canvas'); },
            getClearColor() {}, getClearAlpha: () => 1, setClearColor() {}, clear() {}
        });
        const draw = passes => {
            const renderer = fakeRenderer();
            const pipeline = new PostPipeline(renderer, 200, 100);
            passes.forEach(pass => pipeline.addPass({ needsNormals: true, render: (r, input) => input, ...pass }));
            pipeline.render(new THREE.Scene(), new THREE.PerspectiveCamera());
            return renderer.targets;
        };

        it('draws the model the second time only for a pass that runs', () => {
            expect(draw([{}]).includes('PostPipeline.normal')).toBe(true);
            expect(draw([{ enabled: false }, { suspended: true }]).includes('PostPipeline.normal')).toBe(false);
        });

        it('a suspended pass does not run', () => {
            let ran = 0;
            draw([{ suspended: true, render: () => { ran++; } }]);
            expect(ran).toBe(0);
        });

        it('render scale survives a change of the window size', () => {
            const pipeline = new PostPipeline(fakeRenderer(), 200, 100);
            pipeline.setRenderScale(0.5);
            expect(pipeline.getSize()).toEqual({ width: 100, height: 50 });
            pipeline.resize(400, 300);
            expect(pipeline.getSize()).toEqual({ width: 200, height: 150 });
            pipeline.setRenderScale(1);
            expect(pipeline.getSize()).toEqual({ width: 400, height: 300 });
        });
    });
});

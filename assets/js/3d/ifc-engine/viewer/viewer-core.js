// Three.js scene + camera + render loop + InstancedMesh management.
// Phase 1: scene/camera/lights/renderer + addModel (per-entity Mesh) + removeModel.

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { PostPipeline } from './post/pipeline.js';
import { EdgesPass } from './post/edges-pass.js';
import { SSAOPass } from './post/ssao-pass.js';
import { MotionQuality } from './motion-quality.js';
import { buildEntityGeometry } from '../geometry/geometry-core.js';
import { buildGeometryParallel, canBuildInWorkers, GEOMETRY_WORKERS_MIN_PRODUCTS } from './geometry-worker-pool.js';
import { detectProductTypes } from '../parser/product-detect.js';
import { extractFeatureEdges } from '../geometry/mesh-types.js';
import { HIDDEN_PRODUCT_TYPES } from '../constants.js';
import { selectAt, isPickable, isClippedOut } from './selection.js';
import { rowsOfElement, buildMergedModel, extractElementGeometry, resolveMergedFace } from './merged-model.js';
import { alignmentToScene, bboxFromPoints } from './points-bbox.js';
import { selectionBox } from './selection-box.js';
import { worldToIfcFrame } from '../coords/federation.js';

/**
 * BVH acceleration for raycasting (three-mesh-bvh). Loaded lazily and
 * gracefully — when the CDN module is unavailable the viewer keeps three's
 * default linear raycast. acceleratedRaycast only engages on geometries
 * that carry a boundsTree, so legacy meshes are unaffected either way.
 */
let _bvhModulePromise = null;
function _loadBVH() {
  if (!_bvhModulePromise) {
    _bvhModulePromise = import('three-mesh-bvh').then((mod) => {
      THREE.BufferGeometry.prototype.computeBoundsTree = mod.computeBoundsTree;
      THREE.BufferGeometry.prototype.disposeBoundsTree = mod.disposeBoundsTree;
      THREE.Mesh.prototype.raycast = mod.acceleratedRaycast;
      return true;
    }).catch((e) => {
      console.warn('[viewer] three-mesh-bvh unavailable — raycasts stay linear:', e.message);
      return false;
    });
  }
  return _bvhModulePromise;
}

/** Never-pickable scene objects opt out of raycasting entirely. */
const _noRaycast = () => {};
const _EMPTY_EDGES = new Float32Array(0);

/**
 * 'workers' | 'main' for this addModel. `requested` = addModel opts.geometry
 * ('workers' | 'main' | 'auto'), overridable by globalThis.__IFC_GEOMETRY_MODE;
 * 'auto' (default) uses the workers whenever canBuildInWorkers says so and
 * the model has at least GEOMETRY_WORKERS_MIN_PRODUCTS products; an explicit
 * 'workers' skips the size threshold (diagnostics, parity runs).
 */
function _resolveGeometryMode(requested, entityIndex, productCount) {
  const r = globalThis.__IFC_GEOMETRY_MODE || requested || 'auto';
  if (r === 'main') {
    return 'main';
  }
  if (r !== 'workers' && productCount < GEOMETRY_WORKERS_MIN_PRODUCTS) {
    return 'main';
  }
  return canBuildInWorkers(entityIndex) ? 'workers' : 'main';
}

/**
 * Opt-in geometry-build profile (addModel `opts.profile` or the global flag
 * `globalThis.__IFC_GEOMETRY_PROFILE`). Pure measurement: it never changes
 * the built geometry, so GEOMETRY_PIPELINE_VERSION is untouched. Yield time
 * (setTimeout breaths of maybeYield) is accounted separately so the phase
 * numbers are CPU-on-main-thread, not wall-clock.
 */
function _newGeometryProfile() {
  return {
    buildMs: 0,      // (a) buildEntityGeometry + bbox of its items, all products
    outlierMs: 0,    // (b) median / cap filter
    bakeMs: 0,       // (c) merged buffer bake (pass 1 + vertex/normal/color/index copy)
    edgesMs: 0,      // (d) extractFeatureEdges + edge bake
    finalizeMs: 0,   // (e) BufferGeometry/Mesh creation, edge concat, scene insert
    yieldMs: 0,      // cooperative yields (wall-clock, not CPU)
    totalMs: 0,      // wall-clock of addModel
    products: [],    // { expressId, ifcType, ms, items } per product with geometry
  };
}

/** Percentiles, top-10 share and phase table — the numbers the worker decision needs. */
export function summarizeGeometryProfile(p) {
  const ms = p.products.map(x => x.ms).sort((a, b) => a - b);
  const n = ms.length;
  const pct = q => (n ? ms[Math.min(n - 1, Math.floor(q * n))] : 0);
  const sum = ms.reduce((s, x) => s + x, 0);
  const topN = k => ms.slice(Math.max(0, n - k)).reduce((s, x) => s + x, 0);
  const top = [...p.products].sort((a, b) => b.ms - a.ms).slice(0, 10)
    .map(x => ({ expressId: x.expressId, ifcType: x.ifcType, ms: +x.ms.toFixed(1), items: x.items }));
  const otherMs = p.totalMs - p.yieldMs - p.buildMs - p.outlierMs - p.bakeMs - p.edgesMs - p.finalizeMs;
  return {
    totalMs: +p.totalMs.toFixed(0),
    yieldMs: +p.yieldMs.toFixed(0),
    phases: {
      buildMs: +p.buildMs.toFixed(0),
      outlierMs: +p.outlierMs.toFixed(0),
      bakeMs: +p.bakeMs.toFixed(0),
      edgesMs: +p.edgesMs.toFixed(0),
      finalizeMs: +p.finalizeMs.toFixed(0),
      otherMs: +otherMs.toFixed(0),
    },
    productCount: n,
    productMs: { sum: +sum.toFixed(0), mean: +(n ? sum / n : 0).toFixed(2), p50: +pct(0.5).toFixed(2), p90: +pct(0.9).toFixed(2), p99: +pct(0.99).toFixed(2), max: +(n ? ms[n - 1] : 0).toFixed(1) },
    top10ShareOfBuild: +(sum ? topN(10) / sum : 0).toFixed(3),
    top100ShareOfBuild: +(sum ? topN(100) / sum : 0).toFixed(3),
    top10: top,
  };
}

/**
 * Inject the per-element hide/fade attribute into a built-in material's
 * shader (merged models — etapa 3/4). Works for mesh and line materials,
 * both compile from ShaderLib chunks containing the replaced includes.
 */
function _patchElemHide(material, cacheKey) {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float elemHide;\nvarying float vElemHide;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvElemHide = elemHide;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vElemHide;')
      .replace('#include <color_fragment>',
        '#include <color_fragment>\nif (vElemHide > 0.995) discard;\ndiffuseColor.a *= (1.0 - vElemHide);');
  };
  material.customProgramCacheKey = () => cacheKey;
}
import { getViewSpec } from './camera-presets.js';
import { animateCameraTo } from './camera-animation.js';
import { SectionVisuals } from './section-visuals.js';
import { MeasureVisuals } from './measure-visuals.js';
import { PinVisuals } from './pin-visuals.js';
import { WalkMode } from './walk-mode.js';
import { captureCanvas, captureViewport } from './screenshot.js';
import { detectClashes as _detectClashes } from './clash-detector.js';
import { computeSectionCurves as _computeSectionCurves } from './section-curves.js';
import { BasemapVisuals, getProviders as _getProviders } from './basemap.js';
import { TerrainVisuals } from './terrain.js';
import { AlignmentVisuals } from './alignment-visuals.js';
import { StationSectionVisuals } from './station-section-visuals.js';
import { parseLandXmlAlignments } from '../alignment/landxml-parser.js';
import { sampleAlignment, pointAtStation, stationRange } from '../alignment/discretize.js';
import { distance, angle, polygonArea } from './measure-math.js';
import { MeasureRegistry } from './measure-registry.js';
import { transformPointByMatrix } from '../state/local-transform.js';

// Per-frame scratch (no allocations in render loop).
const _clipSize = new THREE.Vector3();

// Per-IFC-type material colors. Common BIM convention: walls light gray,
// columns dark blue, beams brown, doors amber, windows light blue, roof red, etc.
// Unknown types fall back to neutral gray.
const IFC_TYPE_COLORS = {
  IFCWALL:                0xd1d5db,  // light gray
  IFCWALLSTANDARDCASE:    0xd1d5db,
  IFCSLAB:                0xb0b0b0,  // concrete gray
  IFCCOLUMN:              0x4b5563,  // slate
  IFCBEAM:                0x92400e,  // dark brown
  IFCMEMBER:              0x92400e,  // structural member (brown)
  IFCDOOR:                0xd97706,  // amber/wood
  IFCWINDOW:              0x93c5fd,  // light blue
  IFCROOF:                0xb91c1c,  // dark red
  IFCSTAIR:               0xf59e0b,  // orange
  IFCSTAIRFLIGHT:         0xf59e0b,
  IFCRAILING:             0x6b7280,  // mid gray
  IFCFURNISHINGELEMENT:   0xa78bfa,  // purple
  IFCBUILDINGELEMENTPROXY: 0x94a3b8, // slate
  IFCCURTAINWALL:         0x60a5fa,  // sky blue
  IFCPLATE:               0xcbd5e1,  // light slate
  IFCCOVERING:            0xe5e7eb,  // pale gray
  IFCRAMP:                0xf59e0b,
  IFCRAMPFLIGHT:          0xf59e0b,
};
const DEFAULT_COLOR = 0x9ca3af;

// Bigger selections are only tinted; an outline and a ghost of every element would be too slow.
const DETAILED_SELECTION = 300;

/** Plain white surface, so that only the edges make the drawing. Undone by paper = false. */
function setPaperLook(material, paper) {
  const before = material.userData.beforePaper;
  if (paper && !before) {
    material.userData.beforePaper = { color: material.color.getHex(), vertexColors: material.vertexColors };
    material.color.setHex(0xffffff);
    material.vertexColors = false;
    material.emissive?.setHex(0xffffff);
  } else if (!paper && before) {
    material.color.setHex(before.color);
    material.vertexColors = before.vertexColors;
    material.emissive?.setHex(0x000000);
    delete material.userData.beforePaper;
  }
}

const DEFAULT_MATERIAL = new THREE.MeshStandardMaterial({
  color: DEFAULT_COLOR,
  side: THREE.DoubleSide,
  metalness: 0.0,         // BIM elements aren't metallic — kill PBR specular spots
  roughness: 0.92,        // very matte, eliminates per-mesh shiny hot-spots
  flatShading: false,
  // Push fill polygons back a hair in the depth buffer so the coplanar
  // feature-edge LineSegments win the depth test. Without this, edge lines
  // sit at exactly the surface depth and ~half their fragments z-fail,
  // leaving broken/dotted outlines (Trimble-style edges need solid lines).
  // (2,4) instead of the minimal (1,1): line rasterization interpolates
  // depth differently than fill rasterization, so on large scenes (channel
  // beds ~100 m across) a 1-quantum offset still loses ~half the line
  // fragments at distance. Verified on D214_SO132001.
  polygonOffset: true,
  polygonOffsetFactor: 2,
  polygonOffsetUnits: 4,
});

// EdgesGeometry threshold for the lazy snap-edge data + selection overlays.
// 45° hides tessellation seams from triangulated civil/IFC geometry while
// keeping real corner edges. Bulk-of-scene edges come from screen-space
// EdgesPass which works in pixels regardless of triangulation.
const EDGE_THRESHOLD_DEG = 45;
const EDGE_COLOR = 0x111111;
const EDGE_MAX_OPACITY = 0.95;

// Render layer carrying solid model geometry. The auxiliary normal pass
// (feeds SSAO + screen-space edges) renders ONLY this layer, so section-plane
// visuals, the scissors handle, ghosts and other overlays never enter the
// normal buffer — a section quad slicing through geometry would otherwise
// z-fight there and spray black edge/AO speckle all over the model.
const NORMAL_PASS_LAYER = 1;

// Feature-edge overlay (Trimble-style element outlines) — distance fade.
// 1px lines accumulate when the whole model fits the viewport: at fitAll
// distance the render reads "more black than colour". Fade the overlay by
// the camDist / scene-diagonal ratio: full strength below FADE_START,
// gone above FADE_END (fitAll ratio is typically ~1.3).
const FEATURE_EDGE_OPACITY = 0.85;
const FEATURE_EDGE_FADE_START = 0.35;
const FEATURE_EDGE_FADE_END = 0.9;
// Surface of the model / square of its diagonal. Below this the model is a line thinner than
// a pixel when it fits the view (kerbs, cables, road markings) and only its outlines are visible.
const SLENDER_COVERAGE = 0.02;
const SLENDER_SAMPLES = 200000;

/** @param {THREE.BufferGeometry} geometry indexed triangles of a whole model */
export function isSlender(geometry) {
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const diagonal = geometry.boundingBox.min.distanceTo(geometry.boundingBox.max);
  const { position } = geometry.attributes;
  const { index } = geometry;
  const step = 3 * Math.ceil(index.count / 3 / SLENDER_SAMPLES);
  const triangle = new THREE.Triangle();
  let area = 0;
  for (let i = 0; i < index.count; i += step) {
    triangle.setFromAttributeAndIndices(position, index.getX(i), index.getX(i + 1), index.getX(i + 2));
    area += triangle.getArea();
  }
  return area * step / 3 < SLENDER_COVERAGE * diagonal * diagonal;
}

// A body of a road or a railway has kilometres; longer than this are only broken coordinates.
const MAX_LENGTH_METRES = 100000;

/**
 * Longest extent that is still taken as a real element, in the units of `extents`.
 * @param {number[]} extents
 * @param {number} [lengthScale] metres in one unit
 */
export function longestAccepted(extents, lengthScale = 1) {
  const sorted = extents.filter(Number.isFinite).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] || 0;
  return Math.max(median * 100, MAX_LENGTH_METRES / Math.max(lengthScale, 1e-6));
}

/**
 * Compute a Box3 over the supplied meshes' WORLD bboxes, robust to a small
 * number of mesh outliers with corrupt / garbage coordinates.
 *
 * Two-stage filter:
 *   1. Drop meshes longer than longestAccepted() (corrupt coordinates).
 *   2. Drop centres outside the 2.5%/97.5% per-axis percentile, unless the mesh
 *      reaches into the box of the others (a long road body has its centre anywhere).
 *
 * Returns null when no mesh survives.
 */
export function computeRobustBbox(meshes) {
  const entries = [];
  const extents = [];
  for (const mesh of meshes) {
    if (!mesh || !mesh.geometry) continue;
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    const local = mesh.geometry.boundingBox;
    if (!local || local.isEmpty()) continue;
    const wb = local.clone().applyMatrix4(mesh.matrixWorld);
    if (wb.isEmpty()) continue;
    const cx = (wb.min.x + wb.max.x) / 2;
    const cy = (wb.min.y + wb.max.y) / 2;
    const cz = (wb.min.z + wb.max.z) / 2;
    const ex = Math.max(wb.max.x - wb.min.x, wb.max.y - wb.min.y, wb.max.z - wb.min.z);
    entries.push({ wb, cx, cy, cz, ex });
    extents.push(ex);
  }
  if (entries.length === 0) return null;

  const extentCap = longestAccepted(extents);
  const sized = entries.filter(e => e.ex <= extentCap);
  if (sized.length === 0) return null;

  const filterByPercentile = (values, lo, hi) => {
    const sorted = values.slice().sort((a, b) => a - b);
    return [sorted[Math.floor(sorted.length * lo)], sorted[Math.floor(sorted.length * hi)]];
  };
  const [xLo, xHi] = filterByPercentile(sized.map(e => e.cx), 0.025, 0.975);
  const [yLo, yHi] = filterByPercentile(sized.map(e => e.cy), 0.025, 0.975);
  const [zLo, zHi] = filterByPercentile(sized.map(e => e.cz), 0.025, 0.975);
  const keep = sized.filter(e =>
    e.cx >= xLo && e.cx <= xHi &&
    e.cy >= yLo && e.cy <= yHi &&
    e.cz >= zLo && e.cz <= zHi
  );
  if (keep.length === 0) return null;

  const core = new THREE.Box3();
  for (const e of keep) core.union(e.wb);
  const box = core.clone();
  for (const e of sized) if (e.wb.intersectsBox(core)) box.union(e.wb);
  return box;
}

// Lets the browser handle events and draw. Timers of a hidden tab fire once a second,
// which would stretch a 15 s build to many minutes; messages are not slowed down.
const breathe = () => new Promise(resolve => {
  if (!document.hidden) {
    setTimeout(resolve, 0);
    return;
  }
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => {
    port1.close();
    resolve();
  };
  port2.postMessage(null);
});

export class ViewerCore {
  /**
   * Viewer that only builds models (addModel, exportModelCache) and never draws:
   * no canvas, no WebGL. Used to prepare models away from the 3D page.
   */
  static withoutScreen(opts = {}) {
    const viewer = Object.create(ViewerCore.prototype);
    return Object.assign(viewer, {
      _mergedGeometry: !!opts.mergedGeometry,
      _geometryWorkerUrl: opts.geometryWorkerUrl || null,
      _geometryIdleTimeoutMs: opts.geometryIdleTimeoutMs || undefined,
      _lastGeometryBuild: null,
      _scene: new THREE.Scene(),
      _models: new Map(),
      _listeners: new Map(),
      _sceneBbox: null,
      _section: { active: false, planes: [] },
      _displayMode: 'solid',
      _featureEdgesVisible: true,
      _motionQuality: { reset() {} },
    });
  }

  /**
   * @param {HTMLCanvasElement} canvas — target canvas; renderer will write here
   */
  constructor(canvas, opts = {}) {
    this._canvas = canvas;
    // Mesh-merging etapa 1 (docs/superpowers/specs/2026-06-11-3d-mesh-merging-plan.md):
    // one vertex-colored mesh per model + faceIndex→element table.
    this._mergedGeometry = !!opts.mergedGeometry;
    // Geometry workers (viewer/geometry-worker-pool.js): optional overrides
    // for tests/diagnostics; null = module-relative default worker URL.
    this._geometryWorkerUrl = opts.geometryWorkerUrl || null;
    this._geometryIdleTimeoutMs = opts.geometryIdleTimeoutMs || undefined;
    this._lastGeometryBuild = null;
    this._scene = new THREE.Scene();
    this._scene.background = new THREE.Color(0xf5f6f8);  // light gray — Trimble/Navisworks/Revit BIM convention

    const aspect = canvas.width / canvas.height || 1;
    this._camera = new THREE.PerspectiveCamera(50, aspect, 0.1, 100000);
    this._camera.position.set(10, 10, 10);
    this._camera.lookAt(0, 0, 0);

    // Note: `antialias: false` on the canvas because the canvas-bound default
    // framebuffer is only used for the final blit pass (a fullscreen triangle
    // covering every pixel — no MSAA-needing edges). Scene-geometry MSAA
    // happens inside PostPipeline's sceneRT via `samples: 4` (WebGL2
    // multisample renderbuffer + implicit resolve). This way the same MSAA
    // budget applies whether we render direct or through post passes.
    this._renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      preserveDrawingBuffer: false,
    });
    this._renderer.localClippingEnabled = true;
    // Software rasterizers (SwiftShader / llvmpipe / Mesa soft / MS Basic
    // Render — GPU-blocklisted or driverless laptops) spend hundreds of ms
    // per frame at full resolution with SSAO. Detect and downshift: 1:1
    // pixel ratio here, SSAO disabled below. HW-accelerated machines keep
    // the full pipeline.
    this._softwareGL = false;
    try {
      const gl = this._renderer.getContext();
      const dbgInfo = gl.getExtension('WEBGL_debug_renderer_info');
      const glName = dbgInfo ? gl.getParameter(dbgInfo.UNMASKED_RENDERER_WEBGL) : '';
      this._softwareGL = /swiftshader|llvmpipe|softpipe|软件|software|basic render/i.test(String(glName));
      if (this._softwareGL) {
        console.warn(`[viewer] software WebGL detected (${glName}) — pixelRatio 1, SSAO off`);
      }
    } catch (e) { /* detection is best-effort */ }
    this._renderer.setPixelRatio(this._softwareGL ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    this._renderer.setSize(canvas.width, canvas.height, false);

    // Post-processing pipeline. Fáze B: transparent wrapper. Fáze D: edges
    // pass registered below — replaces the per-mesh EdgesGeometry overlay
    // (which only caught >45° creases, missed silhouettes on tessellated
    // curves, and cost double geometry memory per mesh).
    const _pipelineSize = this._renderer.getDrawingBufferSize(new THREE.Vector2());
    this._pipeline = new PostPipeline(this._renderer, _pipelineSize.x, _pipelineSize.y);
    // Normal pass renders only model geometry (see NORMAL_PASS_LAYER).
    this._pipeline.setNormalPassLayer(NORMAL_PASS_LAYER);
    // Pass order matters: SSAO darkens scene first, edges draw over the
    // already-AO-modulated colour. The other way round would draw edges
    // and then multiply them down with AO, washing them out.
    this._ssaoPass = new SSAOPass(this._pipeline, this._camera);
    if (this._softwareGL) this._ssaoPass.enabled = false;
    this._pipeline.addPass(this._ssaoPass);
    this._edgesPass = new EdgesPass(this._pipeline, this._camera);
    this._pipeline.addPass(this._edgesPass);
    this._motionQuality = new MotionQuality(this._renderer.getPixelRatio());
    // Keep tone mapping linear so per-IFC-type and IfcStyledItem colors
    // render at their authored saturation. ACES Filmic compresses highlights
    // and desaturates — looks great for cinematic content but turns BIM
    // category colors pastel, which the team uses as visual identifiers.
    this._renderer.toneMapping = THREE.NoToneMapping;
    this._renderer.toneMappingExposure = 1.0;

    // Image-based lighting: a procedural RoomEnvironment baked into a PMREM
    // texture. Assigning to scene.environment gives every MeshStandardMaterial
    // soft IBL reflections, so small TIN surface bumps and inconsistent face
    // normals no longer cause stark "kocourkov" patches — the surface samples
    // light from all directions instead of one harsh sun. Generated once;
    // disposed in dispose().
    try {
      const pmremGenerator = new THREE.PMREMGenerator(this._renderer);
      const roomEnv = new RoomEnvironment();
      // Soft IBL contribution — fills shadow side and adds subtle "skylight"
      // ambient. With directionals carrying most of the saturation,
      // intensity 0.35 is enough to lift the shadow areas without flattening.
      this._scene.environment = pmremGenerator.fromScene(roomEnv, 0.15).texture;
      this._scene.environmentIntensity = 0.35;
      roomEnv.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) o.material.dispose();
      });
      pmremGenerator.dispose();
    } catch (e) {
      console.warn('[viewer-core] PMREM env init failed (falling back to lights only):', e);
    }

    this._controls = new OrbitControls(this._camera, canvas);
    // CAD/Revit-style precise navigation: no inertia, 1:1 pointer→camera
    // mapping. Damping made the view drift after releasing the mouse,
    // which felt like lag during quick check-and-move workflows.
    this._controls.enableDamping = false;
    this._controls.rotateSpeed = 0.85;
    this._controls.zoomSpeed = 1.15;
    this._controls.panSpeed = 0.9;
    this._controls.zoomToCursor = true;
    // Touch: 1-finger rotate, 2-finger pinch-zoom + pan
    this._controls.touches = {
      ONE: THREE.TOUCH.ROTATE,
      TWO: THREE.TOUCH.DOLLY_PAN,
    };
    // Prevent browser touch gestures (scroll, pinch-zoom page) from interfering
    canvas.style.touchAction = 'none';

    // Trimble-Connect / Navisworks-style strong directional shading: cylinders
    // read as cylinders, decks have clear light/shadow sides, edges crisp.
    // Triangle-teeth artefacts on tightly-tessellated trims are tackled in
    // mesh-types.js via tighter vertex merging — keeping the directionals
    // gives much more important shape definition than the loss costs us.
    const hemi = new THREE.HemisphereLight(0xf0f3f7, 0xa89e92, 0.45);
    this._scene.add(hemi);
    const keyLight = new THREE.DirectionalLight(0xffffff, 0.9);
    keyLight.position.set(120, 220, 80);
    this._scene.add(keyLight);
    const fillLight = new THREE.DirectionalLight(0xffffff, 0.35);
    fillLight.position.set(-150, 80, -100);
    this._scene.add(fillLight);

    // Models registry (Task 7 fills these)
    this._models = new Map();  // modelId → { group, meshes }

    // Cached union bbox of all loaded models — used by _updateCameraClipPlanes
    // to compute scene-diagonal-relative near/far each frame. Recomputed on
    // add/remove model (mesh count rarely changes, so the per-frame cost is
    // just bbox.getSize + a few comparisons). null = no models loaded.
    this._sceneBbox = null;

    this._highlights = new Map();   // mesh → original color hex (AI-tool highlight)
    this._listeners = new Map();    // eventName → Set<callback>

    // Persistent UI selection (separate from AI-tool highlight). Click-to-select,
    // multi-select with Ctrl, box-select with Shift+drag. Hover is a transient
    // single-mesh marker shown while the cursor is over an element.
    this._selected = new Map();     // 'modelId:expressId' → { mesh, origColor } | { mesh:null, ifcType, overlay }
    this._hoveredKey = null;        // 'modelId:expressId' | null
    this._hoverOrigColor = null;    // mesh.material.color hex before hover
    this._hoveredMesh = null;
    this._hoveredOverlay = null;    // merged-model hover highlight group

    this._section = {
      active: false, type: null, planes: [],
      min: null, max: null, axis: null, position: null, keepPositive: false,
    };
    this._sectionVisuals = null;
    this._measureVisuals = null;
    // Registr měření jako objektů engine — persistence a uložené pohledy k němu
    // mají přístup. Po každé mutaci dorovná visuals a vyšle změnu stavu.
    this._stateChangeCb = null;
    this._measureRegistry = new MeasureRegistry({
      onChange: () => { this._syncMeasureVisuals(); this._emitStateChange(); },
    });
    // Set idček měření, která už jsou v MeasureVisuals (reconcile stav).
    this._syncedMeasureIds = new Set();
    this._pinVisuals = null;
    this._walkMode = null;
    // Phase 6.15 — basemap (lazy)
    this._basemap = null;
    this._terrain = null;
    // Phase 6.8.2 — alignment registry
    this._alignmentVisuals = null;
    this._alignmentIdCounter = 0;
    this._alignments = new Map(); // id → { meta, sampled }
    // Staniční řezy — jen vizuální markery (rámeček + staničení), bez ořezu.
    this._stationSectionVisuals = null;
    this._stationSections = new Map(); // alignmentId → { width, height, items:[{station,point,normal,hAxis}] }

    // Multi-plane section state — list of arbitrary planes added via face-pick.
    // Each entry: { id, point: [x,y,z], normal: [x,y,z], offset, visible, plane: THREE.Plane }
    this._sectionPlanesList = [];
    this._sectionIdCounter = 0;

    // Edge outlines visibility toggle (true by default).
    this._edgesVisible = true;

    // Topology feature edges (Trimble-style element outlines) — ON by
    // default: boundary + sharp-crease line layer drawn over the solid
    // fill. Was OFF while weld-degenerated triangles spammed false edges;
    // that root cause is fixed in mergeVerticesInPlace.
    this._featureEdgesVisible = true;

    // Display mode: 'solid' (default) | 'xray' | 'hidden-line' | 'wireframe' | 'transparent'.
    // Phase 6 audit fix: per-entity opacity is now tracked separately from
    // mode opacity, so setDisplayMode no longer wipes user overrides.
    this._displayMode = 'solid';
    // Map<mesh, alpha> — explicit per-entity opacity overrides set via
    // setEntityOpacity. Composed with display mode in _applyDisplayMode (the
    // smaller of the two wins, so user overrides only ever make things MORE
    // transparent than the mode default).
    this._entityOpacity = new Map();

    // Click handler — emits 'entityClicked' on hit, 'selectionCleared' on miss.
    // Drag-vs-click discrimination so OrbitControls drag doesn't trigger select.
    let _downPos = null;
    canvas.addEventListener('pointerdown', (e) => {
      _downPos = { x: e.clientX, y: e.clientY };
    });
    canvas.addEventListener('click', (event) => {
      if (this.isWalking()) return;
      if (_downPos) {
        const dx = event.clientX - _downPos.x;
        const dy = event.clientY - _downPos.y;
        _downPos = null;
        if (dx * dx + dy * dy > 25) return;  // 5px threshold²
      }
      const hit = this.selectAt(event.clientX, event.clientY);
      if (hit) this._emit('entityClicked', hit);
      else this._emit('selectionCleared');
    });

    // Dblclick handler — fokus kamery + emits 'entityDoubleClicked' (Spec sekce 6)
    canvas.addEventListener('dblclick', (event) => {
      if (this.isWalking()) return;
      const hit = this.selectAt(event.clientX, event.clientY);
      if (hit) {
        this.focusEntity(hit.modelId, hit.expressId);
        this._emit('entityDoubleClicked', hit);
      }
    });

    // Render loop
    this._raf = null;
    this._startRenderLoop();
  }

  /**
   * Suspend the RAF render loop (ref-counted). While an IFC parses in the
   * worker, rendering the already-loaded scene competes for the same CPU
   * cores — on software-GL (SwiftShader) this starves the parser to a
   * crawl (measured 15 s → 220 s+ for a second model on a Pi).
   */
  pauseRendering() {
    this._renderPauseDepth = (this._renderPauseDepth || 0) + 1;
    if (this._raf) {
      cancelAnimationFrame(this._raf);
      this._raf = null;
    }
  }

  resumeRendering() {
    this._renderPauseDepth = Math.max(0, (this._renderPauseDepth || 0) - 1);
    if (this._renderPauseDepth === 0 && !this._raf) this._startRenderLoop();
  }

  _startRenderLoop() {
    if ((this._renderPauseDepth || 0) > 0) return;
    const render = () => {
      if (this._walkMode && this._walkMode.isActive()) this._walkMode.tick();
      else this._controls.update();
      // Adapt camera near/far to scene size + current zoom. Cheap (one bbox
      // read + distanceTo); only re-uploads the projection matrix on drift
      // >5%. Keeps far/near ratio low enough for stable SSAO + edge depth.
      this._updateCameraClipPlanes();
      this._updateFeatureEdgesFade();
      if (this._measureVisuals) this._measureVisuals.updateLabels();
      if (this._pinVisuals) this._pinVisuals.updateScale(this._camera, this._canvas);
      // Screen-constant velikost rukojetí řezných rovin (levné, guard na null).
      this._sectionVisuals?.updateHandleScale(this._camera, this._canvas.clientHeight);
      // Screen-constant velikost markerů měření (levné, guard na null).
      this._measureVisuals?.updateScreenScale(this._camera, this._canvas.clientHeight);
      this._setDrawingQuality(this._motionQuality.frame(performance.now(), this._cameraMoved()));
      this._pipeline.render(this._scene, this._camera);
      this._raf = requestAnimationFrame(render);
    };
    render();
  }

  /** Does the camera look elsewhere than when this was last asked? */
  _cameraMoved() {
    this._camera.updateMatrixWorld();
    const view = [...this._camera.matrixWorld.elements, ...this._camera.projectionMatrix.elements];
    const last = this._lastView;
    this._lastView = view;
    return !last || view.some((x, i) => Math.abs(x - last[i]) > 1e-7 * Math.max(1, Math.abs(x)));
  }

  /** What the picture may leave out — see MotionQuality; without arguments nothing. */
  _setDrawingQuality({ ssao = true, scale = 1 } = {}) {
    this._ssaoPass.suspended = !ssao;
    this._pipeline.setRenderScale(scale);
  }

  /**
   * Lazy-build the per-mesh EdgesGeometry (BufferGeometry of line segments)
   * used by snap modes and by selection-highlight overlays. Cached on
   * `mesh.userData.edgeGeom`; created with a 45° threshold to skip
   * tessellation noise while keeping real corner edges.
   */
  _lazyEdgeGeometry(mesh) {
    if (mesh.userData?.edgeGeom) return mesh.userData.edgeGeom;
    if (!mesh.geometry) return null;
    // Merged model = one geometry for ALL elements — EdgesGeometry over it
    // would take seconds and megabytes. Edge snapping there comes with the
    // merged-edges etapa; until then snap falls back to vertices/faces.
    if (mesh.userData?.merged) return null;
    const eg = new THREE.EdgesGeometry(mesh.geometry, EDGE_THRESHOLD_DEG);
    mesh.userData = mesh.userData || {};
    mesh.userData.edgeGeom = eg;
    return eg;
  }

  /**
   * Create a LineSegments overlay for the supplied mesh (lazy — only built
   * when something visible needs it, e.g. selection highlight). Adds it as
   * a sibling of the mesh inside the same innerGroup so it inherits the
   * model's rotation/scale automatically. Returns the LineSegments.
   */
  _ensureSelectionEdgesFor(mesh) {
    if (mesh.userData?.edges) return mesh.userData.edges;
    const eg = this._lazyEdgeGeometry(mesh);
    if (!eg) return null;
    const edges = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({
      color: EDGE_COLOR,
      transparent: true,
      opacity: EDGE_MAX_OPACITY,
      depthTest: true,
    }));
    edges.raycast = _noRaycast;
    // Mesh has already been applyMatrix4'd in addModel; copy that transform
    // so the overlay sits on the same world placement.
    edges.applyMatrix4(mesh.matrix);
    edges.userData = { isEdgeOutline: true, parentExpressId: mesh.userData?.expressId };
    mesh.userData.edges = edges;
    mesh.parent?.add(edges);
    return edges;
  }

  _disposeSelectionEdgesFor(mesh) {
    const edges = mesh.userData?.edges;
    if (!edges) return;
    edges.parent?.remove(edges);
    if (edges.material) edges.material.dispose();
    // Note: edges.geometry === mesh.userData.edgeGeom is shared with the
    // lazy snap cache — only dispose the LineSegments wrapper's references,
    // not the underlying BufferGeometry (snap may still need it).
    mesh.userData.edges = null;
  }

  /**
   * Add a parsed model to the scene as 1 Mesh per IFC product entity.
   * @param {string} modelId
   * @param {EntityIndex} entityIndex
   * @param {{ lengthScale?: number }} [opts] — lengthScale = IFC global length
   *        unit to metres (e.g., 0.001 for MILLIMETRE). Applied via group.scale
   *        so the entire model ends up in metres regardless of IFC declaration.
   */
  async addModel(modelId, entityIndex, opts = {}) {
    if (this._models.has(modelId)) {
      this.removeModel(modelId);
    }
    const lengthScale = (opts && typeof opts.lengthScale === 'number' && opts.lengthScale > 0) ? opts.lengthScale : 1;

    // Cooperative yielding: geometry build used to run synchronously and
    // block the main thread for the whole model (minutes on big files) — the
    // viewport was dead, no orbit/pan, browser showed "page unresponsive".
    // Give the event loop a breath every ~33 ms so the render loop draws a
    // frame and OrbitControls stay live while the model builds.
    const profile = (opts && opts.profile) || globalThis.__IFC_GEOMETRY_PROFILE ? _newGeometryProfile() : null;
    const tAdd0 = performance.now();
    let _lastYield = tAdd0;
    // opts.sliceMs: shorter slices for a build in the background of another page.
    const sliceMs = (opts && opts.sliceMs) || 33;
    const maybeYield = async () => {
      if (performance.now() - _lastYield < sliceMs) return;
      const y0 = performance.now();
      await breathe();
      _lastYield = performance.now();
      if (profile) {
        profile.yieldMs += _lastYield - y0;
      }
    };

    // Merged mode never mutates leaf geometry (it copies vertices into one
    // big baked buffer), so IfcMappedItem instances can share the cached
    // original instead of cloning it — geometry-core reads this flag. The
    // legacy path keeps clones: its meshes reference leaf geometry directly
    // and the federation bake would corrupt shared buffers.
    entityIndex._shareLeafGeometry = !!this._mergedGeometry;

    const group = new THREE.Group();
    group.userData = { modelId };
    // IFC files are Z-up by convention; Three.js scene uses Y-up. Rotate the
    // model group -90° around X so IFC's +Z (up) maps to Three.js's +Y (up).
    // This keeps OrbitControls + view-cube + presets working with their default
    // Y-up assumptions without per-system overrides.
    group.rotation.x = -Math.PI / 2;
    if (lengthScale !== 1) group.scale.setScalar(lengthScale);

    // Inner group sits inside the rotation/scale group. We use it to host a
    // baseline-centering offset (see end of addModel) so the public `group`
    // remains free for federation to overwrite m.group.position without
    // wiping the centering.
    const innerGroup = new THREE.Group();
    group.add(innerGroup);

    // Two-pass: first build all candidate items so we can compute the median
    // bbox extent, then drop outliers (parser garbage that would otherwise
    // occlude the real geometry as a giant invisible occluder).
    // Phase 4b — Trimble-style topology feature edges. We attach a per-mesh
    // LineSegments child to each mesh. Why per-mesh (not one merged per
    // model): merging requires pre-baking world coords into the LineSegments
    // vertex buffer. At Civil 3D / S-JTSK magnitudes (~10^6 m) that overflows
    // f32 precision (the buffer is Float32Array). Per-mesh attached children
    // inherit mesh.matrix automatically, so the f32 buffer stays in mesh-local
    // (small) and the huge translation lives in the JS-side f64 matrix — same
    // precision story as the meshes themselves. Trade-off is +1 draw call per
    // mesh; one shared LineBasicMaterial keeps the per-element memory tiny.
    const featureEdgesList = [];
    const featureEdgesMaterial = new THREE.LineBasicMaterial({
      // Trimble-Connect-style element outlines: thin, dark, near-opaque.
      // The earlier 0x333333/0.35 "sketch" tuning compensated for false
      // edges emitted by weld-degenerated triangles (since fixed in
      // mergeVerticesInPlace) — with topology clean, full-strength lines
      // read as crisp element borders without tinting the fill colours
      // (fills are pushed back via polygonOffset on DEFAULT_MATERIAL).
      // Opacity is driven per-frame by _updateFeatureEdgesFade (zoom fade).
      color: 0x2a2a2e,
      transparent: true,
      opacity: FEATURE_EDGE_OPACITY,
      depthTest: true,
      depthWrite: false,
    });

    const candidates = [];
    const productTypes = detectProductTypes(entityIndex);
    const geometryStats = {
      productCount: 0,
      renderedElementCount: 0,
      elementsWithoutGeometry: 0,
      unsupportedRepresentationTypes: [],
      fallbackGeometryCount: 0,
      exactBooleanDifferenceCount: 0,
      recursionLimitCount: 0,
      invalidReferenceCount: 0,
      outlierItemCount: 0,
      geometryWarningCount: 0,
    };
    const unsupportedTypes = new Set();
    // Products in build order — one slot each. The slot order is what fixes
    // the merged buffer / table / .bimcache layout, whichever thread builds.
    const products = [];
    for (const ifcType of productTypes) {
      // Openings are subtracted volumes, spaces are room air — rendering
      // either as solids hides the actual construction (see constants.js).
      if (HIDDEN_PRODUCT_TYPES.has(ifcType)) continue;
      const entities = entityIndex.byType(ifcType);
      geometryStats.productCount += entities.length;
      const typeColor = IFC_TYPE_COLORS[ifcType] ?? DEFAULT_COLOR;
      for (const entity of entities) {
        products.push({ entity, ifcType, typeColor });
      }
    }

    // Geometry workers (SharedArrayBuffer index, cross-origin isolated page):
    // every slot the workers deliver is used as-is, every other slot is built
    // here — the main-thread path is the complete fallback, not a degraded one.
    // Nothing about the mode goes into geometryStats (they end up in the
    // .bimcache meta, which must not depend on how the geometry was built).
    const geometryBuild = { mode: 'main', workers: 0, delivered: 0, fallback: 0, error: null };
    let parallel = null;
    const mode = _resolveGeometryMode(opts.geometry, entityIndex, products.length);
    if (mode === 'workers' && products.length > 0) {
      const tw0 = performance.now();
      parallel = await buildGeometryParallel(entityIndex, products.map(p => p.entity.expressId), {
        shareLeafGeometry: !!this._mergedGeometry,
        workerUrl: this._geometryWorkerUrl,
        idleTimeoutMs: this._geometryIdleTimeoutMs,
      });
      geometryBuild.mode = 'workers';
      geometryBuild.workers = parallel.workersUsed;
      geometryBuild.delivered = parallel.delivered;
      geometryBuild.fallback = parallel.missing;
      geometryBuild.error = parallel.error;
      geometryBuild.parallelMs = performance.now() - tw0;
      if (parallel.error) {
        console.warn(`[viewer] addModel: geometry workers fell back to the main thread for ${parallel.missing} of ${products.length} products — ${parallel.error}`);
      }
      if (profile) {
        profile.buildMs += geometryBuild.parallelMs;
      }
    } else if (opts.geometry === 'workers') {
      geometryBuild.error = 'requested workers, but the parallel path is unavailable here (not cross-origin isolated or index not shared)';
      console.warn(`[viewer] addModel: ${geometryBuild.error}`);
    }

    for (let slot = 0; slot < products.length; slot++) {
      const { entity, ifcType, typeColor } = products[slot];
      await maybeYield();
      const tp0 = profile ? performance.now() : 0;
      let result;
      let ms = 0;
      if (parallel && parallel.results[slot] !== undefined) {
        result = parallel.results[slot];
        ms = parallel.timings[slot];
      } else {
        result = buildEntityGeometry(entityIndex, entity.expressId);
        ms = profile ? performance.now() - tp0 : 0;
        if (profile && parallel) {
          profile.buildMs += ms;
        }
      }
      if (!result || result.items.length === 0) {
        if (profile && !parallel) {
          profile.buildMs += ms;
        }
        geometryStats.elementsWithoutGeometry += 1;
        if (result?.diagnostics) {
          for (const type of result.diagnostics.unsupportedRepresentationTypes) unsupportedTypes.add(type);
          geometryStats.fallbackGeometryCount += result.diagnostics.fallbackGeometryCount;
          geometryStats.exactBooleanDifferenceCount += result.diagnostics.exactBooleanDifferenceCount;
          geometryStats.recursionLimitCount += result.diagnostics.recursionLimitCount;
          geometryStats.invalidReferenceCount += result.diagnostics.invalidReferenceCount;
        }
        continue;
      }
      if (result.diagnostics) {
        for (const type of result.diagnostics.unsupportedRepresentationTypes) unsupportedTypes.add(type);
        geometryStats.fallbackGeometryCount += result.diagnostics.fallbackGeometryCount;
        geometryStats.exactBooleanDifferenceCount += result.diagnostics.exactBooleanDifferenceCount;
        geometryStats.recursionLimitCount += result.diagnostics.recursionLimitCount;
        geometryStats.invalidReferenceCount += result.diagnostics.invalidReferenceCount;
      }
      for (const item of result.items) {
        if (!item.bufferGeometry.boundingBox) item.bufferGeometry.computeBoundingBox();
        const bb = item.bufferGeometry.boundingBox;
        const ext = bb ? Math.max(bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z) : 0;
        candidates.push({ entity, ifcType, item, result, typeColor, ext });
      }
      if (profile) {
        if (!parallel) {
          ms = performance.now() - tp0;
          profile.buildMs += ms;
        }
        profile.products.push({ expressId: entity.expressId, ifcType, ms, items: result.items.length });
      }
    }
    this._lastGeometryBuild = geometryBuild;
    if (geometryBuild.mode === 'workers') {
      console.log(`[viewer] addModel: geometry via ${geometryBuild.workers} workers — ${geometryBuild.delivered} products delivered, ${geometryBuild.fallback} built on main, ${geometryBuild.parallelMs.toFixed(0)} ms parallel phase`);
    }
    const tOut0 = profile ? performance.now() : 0;
    const cap = longestAccepted(candidates.map(c => c.ext), lengthScale);
    const accepted = candidates.filter(c => !(c.ext > cap));
    const skipped = candidates.length - accepted.length;
    geometryStats.outlierItemCount = skipped;
    geometryStats.renderedElementCount = new Set(accepted.map(c => c.entity.expressId)).size;
    geometryStats.unsupportedRepresentationTypes = [...unsupportedTypes].sort();
    geometryStats.geometryWarningCount = geometryStats.unsupportedRepresentationTypes.length
      + geometryStats.fallbackGeometryCount
      + geometryStats.recursionLimitCount
      + geometryStats.invalidReferenceCount
      + geometryStats.outlierItemCount;
    if (profile) {
      profile.outlierMs += performance.now() - tOut0;
    }
    if (skipped > 0) {
      console.warn(`[viewer] addModel: skipped ${skipped} outlier mesh items (extent > ${cap.toFixed(0)})`);
    }
    const finishProfile = () => {
      const rec = this._models.get(modelId);
      if (rec) {
        rec.geometryBuild = geometryBuild;
      }
      if (!profile) {
        return;
      }
      profile.totalMs = performance.now() - tAdd0;
      if (rec) {
        rec.geometryProfile = profile;
      }
      const s = summarizeGeometryProfile(profile);
      console.log(`[viewer] geometry profile ${modelId} (ms): build=${s.phases.buildMs} outlier=${s.phases.outlierMs} bake=${s.phases.bakeMs} edges=${s.phases.edgesMs} finalize=${s.phases.finalizeMs} other=${s.phases.otherMs} yield=${s.yieldMs} total=${s.totalMs} | products=${s.productCount} p50=${s.productMs.p50} p90=${s.productMs.p90} p99=${s.productMs.p99} max=${s.productMs.max} top10=${(s.top10ShareOfBuild * 100).toFixed(1)}% of build`);
    };
    // Above the item cap the whole feature-edge pass is skipped (both paths):
    // on 50k+ item files it costs minutes + hundreds of MB and the lines are
    // sub-pixel noise anyway.
    const skipFeatureEdges = accepted.length > 20000;
    if (skipFeatureEdges) {
      console.warn(`[viewer] addModel: ${accepted.length} items — skipping feature edges`);
    }
    // Merged path (etapa 1): single vertex-colored mesh + faceIndex→element
    // table. No per-element feature edges yet (merged edges = etapa 4).
    if (this._mergedGeometry) {
      const material = this._makeMergedMaterial();
      const built = await buildMergedModel(accepted, (item, result) => this._itemMatrix(item, result), material, maybeYield, skipFeatureEdges, profile);
      if (!built) {
        // Zero-geometry model (e.g. an IFC with no shape representations):
        // register an empty record anyway so per-model ops (visibility,
        // remove, bbox) behave the same as in the legacy path.
        this._scene.add(group);
        this._models.set(modelId, {
          group, innerGroup,
          meshes: [],
          merged: true,
          mergedTable: [],
          mergedEdgesTable: [],
          elementInfo: new Map(),
          elementsByType: new Map(),
          featureEdges: [],
          featureEdgesMaterial: null,
          geometryStats,
        });
        this._recomputeSceneBbox();
        finishProfile();
        return;
      }
      if (built) {
        const tf0 = profile ? performance.now() : 0;
        this._finishMergedModel(modelId, built, group, innerGroup, geometryStats);
        if (profile) {
          profile.finalizeMs += performance.now() - tf0;
        }
      }
      finishProfile();
      return;
    }

    const meshes = [];

    // Instanced leaves (IfcMappedItem) carry userData.leafId — their cloned
    // geometry is identical, so feature edges are extracted once per leaf.
    const edgeCache = new Map();

    for (const { entity, ifcType, item, result, typeColor } of accepted) {
      await maybeYield();
      const tm0 = profile ? performance.now() : 0;
      // The original two-loop entity iteration is now flattened above; render
      // a single mesh + edges per accepted item below.
      {
        {
          // Clone material per mesh so highlight can mutate color without
          // affecting other meshes (Phase 2 selection prep).
          // Color priority: per-vertex `color` attribute (IfcIndexedColourMap)
          // → IfcStyledItem (item.color) → IFC_TYPE_COLORS → DEFAULT_COLOR.
          const material = DEFAULT_MATERIAL.clone();
          const hasVertexColors = item.bufferGeometry?.getAttribute?.('color');
          if (hasVertexColors) {
            material.vertexColors = true;
            // Vertex colors multiply with material.color; keep it white so the
            // palette values pass through unchanged.
            material.color.setHex(0xffffff);
          } else {
            const color = item.color ?? typeColor;
            material.color.setHex(color);
          }
          if (this._section.active && this._section.planes.length > 0) {
            material.clippingPlanes = this._section.planes;
            material.clipShadows = true;
          }
          const combinedMatrix = this._itemMatrix(item, result);
          const mesh = new THREE.Mesh(item.bufferGeometry, material);
          mesh.layers.enable(NORMAL_PASS_LAYER);  // include in the normal pass
          mesh.applyMatrix4(combinedMatrix);
          mesh.userData = { modelId, ifcType, expressId: entity.expressId };
          innerGroup.add(mesh);
          meshes.push(mesh);

          // Topology-based feature edges (Phase 4b). Buffer stays in mesh-
          // local frame; the LineSegments is parented to `mesh` so it picks
          // up mesh.matrix automatically without re-baking huge translations
          // into a Float32Array (which would lose ~10 cm of accuracy at
          // S-JTSK magnitudes and visibly drift off the mesh surface).
          let localEdges;
          const te0 = profile ? performance.now() : 0;
          if (profile) {
            profile.bakeMs += te0 - tm0;
          }
          if (skipFeatureEdges) {
            localEdges = _EMPTY_EDGES;
          } else {
            const leafId = item.bufferGeometry?.userData?.leafId;
            if (leafId !== undefined && edgeCache.has(leafId)) {
              localEdges = edgeCache.get(leafId);
            } else {
              localEdges = extractFeatureEdges(item.bufferGeometry);
              if (leafId !== undefined) edgeCache.set(leafId, localEdges);
            }
          }
          if (localEdges.length > 0) {
            const edgeGeom = new THREE.BufferGeometry();
            edgeGeom.setAttribute('position', new THREE.BufferAttribute(localEdges, 3));
            const edgeLines = new THREE.LineSegments(edgeGeom, featureEdgesMaterial);
            edgeLines.userData = { isFeatureEdges: true, expressId: entity.expressId };
            edgeLines.raycast = _noRaycast;
            // Follows the engine-wide toggle (default ON — Trimble-style
            // element outlines); setFeatureEdgesVisible flips the whole
            // layer and the state survives subsequent loads.
            edgeLines.visible = this._featureEdgesVisible === true;
            mesh.add(edgeLines);
            featureEdgesList.push(edgeLines);
          }
          if (profile) {
            profile.edgesMs += performance.now() - te0;
          }

          // Edge outlines now live in the screen-space EdgesPass — no per-mesh
          // LineSegments overlay. Selection highlight + snap helpers lazily
          // build per-mesh EdgesGeometry on first use (see
          // _ensureSelectionEdgesFor / _lazyEdgeGeometry below) so we don't
          // pay the memory cost up front for elements the user never touches.
        }
      }
    }

    // Float32 precision is handled at the parser level: every geometry
    // builder in mesh-types.js subtracts a per-mesh centroid in double
    // precision before Float32Array conversion, and viewer-core folds that
    // centroid into mesh.matrix above. Vertex buffers stay small (extent of
    // a single mesh), so triangles with vertices differing by a few microns
    // survive intact even when the original IFC coords are at S-JTSK
    // magnitude ~750000.
    // We keep innerGroup as a structural layer; federation writes to
    // m.group.position freely without touching meshes.

    const tf0 = profile ? performance.now() : 0;
    this._scene.add(group);
    this._models.set(modelId, {
      group, innerGroup, meshes,
      featureEdges: featureEdgesList,
      featureEdgesMaterial,
      geometryStats,
    });
    if (this._displayMode !== 'solid') this._applyDisplayMode();
    this._recomputeSceneBbox();
    if (profile) {
      profile.finalizeMs += performance.now() - tf0;
    }
    finishProfile();
  }

  /** Vertex-colored merged-model material with elemHide + section planes. */
  _makeMergedMaterial() {
    const material = DEFAULT_MATERIAL.clone();
    material.vertexColors = true;
    material.color.setHex(0xffffff);
    // Per-element hide/fade via the elemHide attribute (etapa 3):
    // hidden elements discard (works on the opaque path), fractional
    // values multiply alpha (blending enabled by _applyDisplayMode when
    // any fade is active).
    _patchElemHide(material, 'merged-elem-hide');
    if (this._section.active && this._section.planes.length > 0) {
      material.clippingPlanes = this._section.planes;
      material.clipShadows = true;
    }
    return material;
  }

  /**
   * Shared tail of the merged pipeline: attach the built mesh + edges to the
   * scene graph and register the model record. Called by addModel (fresh
   * build) and addModelFromCache (deserialized .bimcache).
   */
  _finishMergedModel(modelId, built, group, innerGroup, geometryStats = null) {
    built.mesh.userData = { modelId, merged: true, mergedTable: built.table };
    built.mesh.layers.enable(NORMAL_PASS_LAYER);  // include in the normal pass
    innerGroup.add(built.mesh);

    // Merged topology feature edges — one LineSegments per model (etapa 4)
    const mergedFeatureEdges = [];
    let mergedEdgeMaterial = null;
    if (built.edgePositions) {
      const edgeGeom = new THREE.BufferGeometry();
      edgeGeom.setAttribute('position', new THREE.BufferAttribute(built.edgePositions, 3));
      edgeGeom.setAttribute('elemHide',
        new THREE.BufferAttribute(new Float32Array(built.edgePositions.length / 3), 1));
      mergedEdgeMaterial = new THREE.LineBasicMaterial({
        color: 0x2a2a2e,
        transparent: true,
        opacity: FEATURE_EDGE_OPACITY,
        depthTest: true,
        depthWrite: false,
      });
      _patchElemHide(mergedEdgeMaterial, 'merged-edge-hide');
      const edgeLines = new THREE.LineSegments(edgeGeom, mergedEdgeMaterial);
      edgeLines.userData = { isFeatureEdges: true, merged: true };
      // Edges are never pick targets, but Line.raycast would test every
      // segment (measured: 53 % of the whole hover-pick cost) — opt out.
      edgeLines.raycast = _noRaycast;
      edgeLines.visible = this._featureEdgesVisible === true;
      built.mesh.add(edgeLines);
      mergedFeatureEdges.push(edgeLines);
    }

    this._scene.add(group);
    this._models.set(modelId, {
      group, innerGroup,
      meshes: [built.mesh],
      merged: true,
      mergedTable: built.table,
      mergedEdgesTable: built.edgesTable,
      elementInfo: built.elementInfo,
      elementsByType: built.elementsByType,
      featureEdges: mergedFeatureEdges,
      featureEdgesMaterial: mergedEdgeMaterial,
      geometryStats,
    });
    if (this._displayMode !== 'solid') this._applyDisplayMode();
    this._recomputeSceneBbox();
    console.log(`[viewer] merged model ${modelId}: 1 mesh + ${mergedFeatureEdges.length} edge set (${built.table.length} ranges, ${built.elementInfo.size} elements)`);
  }

  /**
   * Reconstruct a merged model from a deserialized .bimcache payload —
   * geometry buffers go straight into BufferAttributes, no parsing, no
   * triangulation. Mirrors addModel's group setup exactly (Z-up rotation,
   * lengthScale, innerGroup), so downstream code (federation bake, BVH,
   * selection, panels) can't tell the difference.
   */
  addModelFromCache(modelId, payload, opts = {}) {
    if (this._models.has(modelId)) this.removeModel(modelId);
    const lengthScale = (opts && typeof opts.lengthScale === 'number' && opts.lengthScale > 0) ? opts.lengthScale : 1;

    const group = new THREE.Group();
    group.userData = { modelId };
    group.rotation.x = -Math.PI / 2;
    if (lengthScale !== 1) group.scale.setScalar(lengthScale);
    const innerGroup = new THREE.Group();
    group.add(innerGroup);

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(payload.position, 3));
    if (payload.normal) geom.setAttribute('normal', new THREE.BufferAttribute(payload.normal, 3));
    if (payload.color) geom.setAttribute('color', new THREE.BufferAttribute(payload.color, 3));
    geom.setAttribute('elemHide', new THREE.BufferAttribute(new Float32Array(payload.position.length / 3), 1));
    if (payload.index) geom.setIndex(new THREE.BufferAttribute(payload.index, 1));
    geom.computeBoundingBox();
    geom.computeBoundingSphere();

    const mesh = new THREE.Mesh(geom, this._makeMergedMaterial());
    const a = payload.anchor || [0, 0, 0];
    mesh.applyMatrix4(new THREE.Matrix4().makeTranslation(a[0], a[1], a[2]));

    const built = {
      mesh,
      table: payload.table || [],
      elementInfo: new Map((payload.elementInfo || []).map(([id, ifcType]) => [id, { ifcType }])),
      elementsByType: new Map(Object.entries(payload.elementsByType || {})),
      edgePositions: (payload.edgePositions && payload.edgePositions.length > 0) ? payload.edgePositions : null,
      edgesTable: payload.edgesTable || [],
    };
    this._finishMergedModel(modelId, built, group, innerGroup, payload.meta?.geometry || null);
  }

  /**
   * Highlight overlay for one element of a merged model (etapa 2):
   * geometry extracted from the merged buffer, attached as a child of the
   * merged mesh (inherits its transform). Consists of a depth-tested solid
   * tint, optionally an x-ray ghost pass (depthTest:false — the highlight
   * stays readable through occluding construction) and an outline that also
   * shows through. No shared materials are recolored, so there is no
   * orig-color bookkeeping to get wrong.
   */
  _buildMergedOverlay(m, expressId, colorHex, { ghost = false, edgeColor = null } = {}) {
    const baseMesh = m.meshes[0];
    if (!baseMesh) return null;
    const geom = extractElementGeometry(baseMesh, m.mergedTable, expressId);
    if (!geom) return null;
    const grp = new THREE.Group();
    grp.userData.isMergedOverlay = true;

    // Overlays mirror the highlighted element's surface — raycasting them
    // would double the pick cost for zero benefit (raycast opted out below).
    const solid = new THREE.Mesh(geom, new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      side: THREE.DoubleSide,
    }));
    grp.add(solid);

    if (ghost) {
      const gm = new THREE.Mesh(geom, new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 0.25,
        depthTest: false,
        depthWrite: false,
        side: THREE.DoubleSide,
      }));
      gm.renderOrder = 998;
      grp.add(gm);
    }

    if (edgeColor !== null) {
      const eg = new THREE.EdgesGeometry(geom, EDGE_THRESHOLD_DEG);
      const lines = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({
        color: edgeColor,
        transparent: true,
        opacity: 0.95,
        depthTest: false,
        depthWrite: false,
      }));
      lines.renderOrder = 999;
      grp.add(lines);
    }

    grp.traverse(o => { if (o !== grp) o.raycast = _noRaycast; });
    baseMesh.add(grp);
    return grp;
  }

  _removeMergedOverlay(grp) {
    if (!grp) return;
    if (grp.parent) grp.parent.remove(grp);
    const geoms = new Set();
    grp.traverse(o => {
      if (o.geometry) geoms.add(o.geometry);
      if (o.material) o.material.dispose();
    });
    for (const g of geoms) g.dispose();
  }

  /**
   * Compose the full per-item transform without baking anything into the
   * vertex buffer. Three pieces in order: entity placement (result.matrix)
   * × IfcMappedItem chain (item.parentMatrix from expandItems) × per-mesh
   * centroid translation (localOrigin from the parser). Keeping all three
   * out of the float32 buffer preserves precision for Civil 3D / Tekla
   * files with absolute S-JTSK coords or huge mapped-item offsets.
   */
  _itemMatrix(item, result) {
    const combinedMatrix = result.matrix.clone();
    if (item.parentMatrix) combinedMatrix.multiply(item.parentMatrix);
    const lo = item.bufferGeometry?.userData?.localOrigin;
    if (lo && (lo[0] || lo[1] || lo[2])) {
      combinedMatrix.multiply(new THREE.Matrix4().makeTranslation(lo[0], lo[1], lo[2]));
    }
    return combinedMatrix;
  }

  /**
   * Toggle the per-mesh topology feature-edge LineSegments. Each leaf mesh
   * gets one attached child during addModel; this flips visibility on all
   * of them. Hidden = silhouette/depth pass only (cleaner sketch look);
   * visible = silhouette + structural drawing lines (Trimble-style).
   */
  setFeatureEdgesVisible(visible) {
    this._featureEdgesVisible = !!visible;
    for (const m of this._models.values()) {
      if (m.featureEdges) {
        for (const lines of m.featureEdges) lines.visible = this._featureEdgesVisible;
      }
    }
  }

  /**
   * Remove a model from the scene + dispose its geometries and materials.
   */
  removeModel(modelId) {
    const m = this._models.get(modelId);
    if (!m) return;
    // Drop selection / hover records (and their merged overlays) pointing at
    // this model before the group leaves the scene.
    for (const [key, rec] of [...this._selected]) {
      if (key.startsWith(modelId + ':')) {
        if (rec.overlay) this._removeMergedOverlay(rec.overlay);
        this._selected.delete(key);
      }
    }
    if (this._hoveredKey && this._hoveredKey.startsWith(modelId + ':')) {
      this._removeMergedOverlay(this._hoveredOverlay);
      this._hoveredOverlay = null;
      this._hoveredKey = null;
      this._hoveredMesh = null;
      this._hoverOrigColor = null;
    }
    this._scene.remove(m.group);
    for (const mesh of m.meshes) {
      // Drop opacity tracking for removed meshes (Map keeps references alive)
      if (this._entityOpacity) this._entityOpacity.delete(mesh);
      if (mesh.geometry.boundsTree) mesh.geometry.boundsTree = null;
      mesh.geometry.dispose();
      mesh.material.dispose();
      // Lazy snap-edge BufferGeometry — may have been built on first snap
      // query or selection. Selection LineSegments (if still attached) get
      // disposed by the group.traverse() below.
      if (mesh.userData?.edgeGeom) mesh.userData.edgeGeom.dispose();
    }
    // Dispose any lingering selection-edge LineSegments (a selected mesh
    // gets one attached; on removeModel we may bypass the deselect path).
    m.group.traverse(obj => {
      if (!obj.userData?.isEdgeOutline) return;
      // edges.geometry is shared with mesh.userData.edgeGeom (already
      // disposed above); only drop the material here.
      if (obj.material) obj.material.dispose();
    });
    // Phase 4b — feature-edge LineSegments (per-mesh children). The shared
    // material is disposed once at the model level; per-line geometries each
    // own their position buffer and must be disposed individually.
    if (m.featureEdges) {
      for (const lines of m.featureEdges) {
        if (lines.geometry) lines.geometry.dispose();
      }
    }
    if (m.featureEdgesMaterial) m.featureEdgesMaterial.dispose();
    this._models.delete(modelId);
    this._recomputeSceneBbox();
  }

  /**
   * Recompute the union bbox cache of all loaded models. Cheap (one pass over
   * meshes), but only worth running when the model set changes — addModel /
   * removeModel call this; the render loop just reads the cached bbox.
   */
  _recomputeSceneBbox() {
    const allMeshes = [];
    for (const { meshes } of this._models.values()) {
      for (const mesh of meshes) allMeshes.push(mesh);
    }
    // computeRobustBbox reads mesh.matrixWorld; addModel only sets mesh.matrix
    // (via applyMatrix4) — matrixWorld stays stale until the next render. Force
    // a fresh traversal so a bbox recompute right after addModel sees current
    // transforms instead of identity-matrix garbage for the just-added meshes.
    this._scene.updateMatrixWorld(true);
    this._sceneBbox = allMeshes.length > 0 ? computeRobustBbox(allMeshes) : null;
    this._motionQuality.reset();
  }

  /**
   * Set camera near/far based on scene size + current camera-to-target distance.
   *
   * Why: the constructor defaults (0.1, 100000) give a far/near ratio of 1e6.
   * Perspective z-buffer is nonlinear → at that ratio, depth precision in the
   * far half of the frustum drops to a couple of bits, causing:
   *   - SSAO acne (depth-compare can't resolve adjacent samples reliably)
   *   - Inconsistent screen-space edge thresholds (depth-Laplacian fires
   *     differently at different camera distances)
   *
   * After centering / federation, model coords are scene-local (small), so we
   * can derive a tight frustum from scene.diag and camDist. Target ratio ~1e4.
   *
   * Called every frame after controls.update() — cost is bbox.getSize +
   * distanceTo + 2 comparisons; updateProjectionMatrix only fires when the
   * values drifted by >5%, so we don't thrash MVP recomputes.
   */
  _updateCameraClipPlanes() {
    if (!this._sceneBbox || this._sceneBbox.isEmpty()) return;
    const size = this._sceneBbox.getSize(_clipSize);
    const diag = size.length();
    if (!Number.isFinite(diag) || diag <= 0) return;

    const camDist = this._camera.position.distanceTo(this._controls.target);

    let near, far;
    if (this._camera.isPerspectiveCamera) {
      // Perspective depth precision is proportional to `near` and falls off
      // with distance² — a fixed small near (0.01) gives ~4 mm resolvable
      // depth at 25 m, which makes mm-thick coplanar IFC layers (waterproofing
      // on deck slabs, pavement courses) z-fight into stripe moiré. Scale
      // near with camera distance: camDist/100 resolves ~0.2 mm at any zoom
      // while never clipping closer than 1% of the orbit distance. diag/5000
      // and the 0.01 floor keep tiny models and extreme close-ups sane.
      near = Math.max(diag / 5000, camDist / 100, 0.01);
      // far = camDist + 2× diag gives margin even when zoomed inside the model.
      far = camDist + diag * 2.0;
    } else if (this._camera.isOrthographicCamera) {
      // Ortho z is linear → big range is fine for precision, just pick a
      // window centered around the target that covers the scene from any angle.
      near = -diag * 5;
      far = camDist + diag * 5;
    } else {
      return;
    }

    // Only update when drift >5% on either bound — avoids re-uploading the
    // projection matrix every frame for camera moves that don't change framing.
    const nearChanged = Math.abs(this._camera.near - near) / Math.max(Math.abs(near), 1e-3) > 0.05;
    const farChanged = Math.abs(this._camera.far - far) / Math.max(Math.abs(far), 1) > 0.05;
    if (nearChanged || farChanged) {
      this._camera.near = near;
      this._camera.far = far;
      this._camera.updateProjectionMatrix();
    }
  }

  /**
   * Zoom-dependent fade of the feature-edge overlay. Called every frame from
   * the render loop (cost: one getSize + distanceTo + a few material writes).
   *
   * Close up (camDist < FADE_START × diag) the outlines render at full
   * strength; once the camera backs out far enough that the whole model
   * fills the view (ratio ≥ FADE_END) they disappear entirely — at that
   * range the 1px lines would otherwise merge into a black silhouette and
   * drown the element colours. material.visible doubles as a draw-call
   * skip so a fully faded overlay costs nothing. Slender models keep them.
   */
  _updateFeatureEdgesFade() {
    if (this._featureEdgesVisible !== true) return;
    if (!this._sceneBbox || this._sceneBbox.isEmpty()) return;
    const diag = this._sceneBbox.getSize(_clipSize).length();
    if (!Number.isFinite(diag) || diag <= 0) return;
    const ratio = this._camera.position.distanceTo(this._controls.target) / diag;
    const t = Math.min(1, Math.max(0,
      (ratio - FEATURE_EDGE_FADE_START) / (FEATURE_EDGE_FADE_END - FEATURE_EDGE_FADE_START)));
    const opacity = FEATURE_EDGE_OPACITY * (1 - t);
    for (const m of this._models.values()) {
      if (!m.featureEdgesMaterial) continue;
      if (m.merged) m.slender ??= isSlender(m.meshes[0].geometry);
      const shown = m.slender ? FEATURE_EDGE_OPACITY : opacity;
      m.featureEdgesMaterial.opacity = shown;
      m.featureEdgesMaterial.visible = shown > 0.02;
    }
    this._updateEdgesLod();
  }

  /**
   * Per-model edge LOD — with many models loaded, per-mesh outline
   * LineSegments dominate the draw-call count (~2× meshes). Keep edges only
   * for the models the camera actually sees up close: models are ranked by
   * projected screen coverage (bounding-sphere radius / camera distance) and
   * edge linesets stay visible until a global budget is exhausted.
   * Throttled — ranking every frame would cost more than it saves.
   */
  _updateEdgesLod() {
    const now = performance.now();
    if (now - (this._edgesLodLast || 0) < 500) return;
    this._edgesLodLast = now;

    const MAX_EDGE_LINESETS = 1200;
    let totalLinesets = 0;
    for (const m of this._models.values()) totalLinesets += (m.featureEdges || []).length;
    if (totalLinesets <= MAX_EDGE_LINESETS) {
      // Under budget — make sure nothing stays hidden from an earlier pass
      for (const m of this._models.values()) {
        if (m._edgesLodHidden) {
          for (const line of m.featureEdges) line.visible = true;
          m._edgesLodHidden = false;
        }
      }
      return;
    }

    const camPos = this._camera.position;
    const scored = [];
    for (const [id, m] of this._models) {
      if (!m.featureEdges || m.featureEdges.length === 0) continue;
      if (!m._edgeLodSphere) {
        const box = computeRobustBbox(m.meshes);
        if (!box) continue;
        m._edgeLodSphere = box.getBoundingSphere(new THREE.Sphere());
      }
      const dist = Math.max(camPos.distanceTo(m._edgeLodSphere.center), 0.001);
      scored.push({ id, m, score: m._edgeLodSphere.radius / dist });
    }
    scored.sort((a, b) => b.score - a.score);

    let budget = MAX_EDGE_LINESETS;
    for (const { m } of scored) {
      const wantVisible = m.featureEdges.length <= budget;
      if (wantVisible) budget -= m.featureEdges.length;
      const hidden = !wantVisible;
      if (m._edgesLodHidden !== hidden) {
        for (const line of m.featureEdges) line.visible = !hidden;
        m._edgesLodHidden = hidden;
      }
    }
  }

  /**
   * Fit camera to encompass all loaded models.
   * Computes union bbox across model meshes, positions camera at distance to see entire scene.
   */
  fitAll() {
    const allMeshes = [];
    for (const { meshes } of this._models.values()) {
      for (const mesh of meshes) allMeshes.push(mesh);
    }
    const box = computeRobustBbox(allMeshes);
    if (!box) return;

    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z);
    const distance = this._fitDistance(maxDim, 1.5);

    const direction = new THREE.Vector3(1, 1, 1).normalize();
    this._camera.position.copy(center).add(direction.multiplyScalar(distance));
    this._camera.lookAt(center);
    this._controls.target.copy(center);
    this._controls.update();

    // Scale SSAO radius to scene size — 1.5% of the bounding-sphere radius
    // is the sweet spot for BIM/civil models: small enough to stay inside
    // surface details (cavities, contact zones) but large enough to be
    // visible at sensible zoom levels.
    if (this._ssaoPass) {
      const sphere = box.getBoundingSphere(new THREE.Sphere());
      this._ssaoPass.setRadius(Math.max(0.05, sphere.radius * 0.015));
    }
  }

  /**
   * Fit camera to a single model's bbox. Keeps the current view direction
   * (same contract as focusEntity) — only re-targets and dollies.
   */
  fitModel(modelId) {
    const m = this._models.get(modelId);
    if (!m) return;
    const box = computeRobustBbox(m.meshes);
    if (!box) return;
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 0.001);
    const distance = this._fitDistance(maxDim, 1.5);
    let direction = this._camera.position.clone().sub(this._controls.target);
    if (direction.lengthSq() < 1e-12) direction.set(1, 1, 1);
    direction.normalize();
    this._camera.position.copy(center).add(direction.multiplyScalar(distance));
    this._camera.lookAt(center);
    this._controls.target.copy(center);
    this._controls.update();
  }

  /**
   * Přiblíží kameru na osu (alignment) — zaměří bbox jejích bodů. Drží
   * současný směr pohledu (stejný kontrakt jako fitModel), pouze re-targetuje
   * a najede na vzdálenost. Prázdná/neznámá osa → bez efektu.
   */
  focusAlignment(alignmentId) {
    const anchor = this._anchorOrZero();
    const box = bboxFromPoints(this.getAlignmentPolyline(alignmentId).map(p => alignmentToScene(p, anchor)));
    if (!box) return;
    const center = new THREE.Vector3(box.center[0], box.center[1], box.center[2]);
    // Rovná/krátká osa má maxDim blízko 0 — podlaha zabrání nulové vzdálenosti.
    const maxDim = Math.max(box.maxDim, 0.001);
    const distance = this._fitDistance(maxDim, 1.5);
    let direction = this._camera.position.clone().sub(this._controls.target);
    if (direction.lengthSq() < 1e-12) direction.set(1, 1, 1);
    direction.normalize();
    this._camera.position.copy(center).add(direction.multiplyScalar(distance));
    this._camera.lookAt(center);
    this._controls.target.copy(center);
    this._controls.update();
  }

  /**
   * Zoom camera toward/away from controls.target by factor.
   * factor > 1 → closer (distance / factor); factor < 1 → farther.
   */
  zoomBy(factor) {
    if (!Number.isFinite(factor) || factor <= 0) return;
    if (this._camera.isOrthographicCamera) {
      // Ortho zoom is via camera.zoom; position has no effect on projection.
      this._camera.zoom *= factor;
      this._camera.updateProjectionMatrix();
      this._controls.update();
      return;
    }
    const target = this._controls.target;
    const offset = this._camera.position.clone().sub(target);
    offset.divideScalar(factor);
    this._camera.position.copy(target).add(offset);
    this._controls.update();
  }

  /**
   * Compute camera distance + adjust ortho frustum so that an object of
   * `maxDim` size fits the view. Pure helper used by fitAll + focusEntity.
   * Padding > 1 leaves margin around the bbox.
   */
  _fitDistance(maxDim, padding = 1.5) {
    if (this._camera.isOrthographicCamera) {
      // Set ortho frustum to bbox + padding; reset zoom so the framing is exact.
      const aspect = this._canvas.width / this._canvas.height || 1;
      const halfH = (maxDim / 2) * padding;
      const halfW = halfH * aspect;
      this._camera.left = -halfW;
      this._camera.right = halfW;
      this._camera.top = halfH;
      this._camera.bottom = -halfH;
      this._camera.zoom = 1;
      this._camera.updateProjectionMatrix();
      // Distance doesn't affect projection in ortho but keep camera comfortably
      // outside near plane and within far plane.
      return Math.max(maxDim * 3, 1);
    }
    // PerspectiveCamera: distance derived from FOV.
    const fov = this._camera.fov * (Math.PI / 180);
    return (maxDim / 2) / Math.tan(fov / 2) * padding;
  }

  /**
   * Animate camera to a predefined view direction.
   * @param {string} spec — one of 26 view names from camera-presets.js
   * @param {{ animate?: boolean, duration?: number }} opts
   */
  setViewDirection(spec, opts = {}) {
    const viewSpec = getViewSpec(spec);
    if (!viewSpec) return;
    const target = this._controls.target;
    const distance = this._camera.position.distanceTo(target);
    const targetPos = target.clone().add(viewSpec.dir.clone().multiplyScalar(distance));
    const targetUp = viewSpec.up.clone();
    const duration = opts.animate === false ? 0 : (opts.duration ?? 400);
    return animateCameraTo(this._camera, this._controls, targetPos, targetUp, duration);
  }

  /**
   * Swap camera projection. Preserves position, target, up, and framing.
   */
  setProjection(type) {
    if (type !== 'perspective' && type !== 'orthographic') return;
    const isPerspective = this._camera.isPerspectiveCamera;
    const isOrthographic = this._camera.isOrthographicCamera;
    if (type === 'perspective' && isPerspective) return;
    if (type === 'orthographic' && isOrthographic) return;

    const target = this._controls.target.clone();
    const position = this._camera.position.clone();
    const up = this._camera.up.clone();
    const aspect = this._canvas.width / this._canvas.height || 1;
    const distance = position.distanceTo(target);

    if (type === 'orthographic') {
      const fov = (this._camera.fov || 50) * Math.PI / 180;
      const height = 2 * Math.tan(fov / 2) * distance;
      const width = height * aspect;
      // Ortho near MUST be negative (or very small) so geometry "behind" camera
      // along the view direction stays visible during orbit. Unlike perspective,
      // ortho is parallel projection — distance from camera doesn't affect
      // visibility, only near/far frustum bounds. Wide range here gives
      // ~0.012 unit depth precision over 200km range — fine for BIM models.
      this._camera = new THREE.OrthographicCamera(
        -width / 2, width / 2, height / 2, -height / 2, -100000, 100000
      );
    } else {
      this._camera = new THREE.PerspectiveCamera(50, aspect, 0.1, 100000);
    }
    this._camera.position.copy(position);
    this._camera.up.copy(up);
    this._camera.lookAt(target);

    // Re-bind controls to new camera (OrbitControls captures camera reference).
    this._controls.dispose();
    this._controls = new OrbitControls(this._camera, this._canvas);
    this._controls.target.copy(target);
    this._controls.enableDamping = false;
    this._controls.rotateSpeed = 0.85;
    this._controls.zoomSpeed = 1.15;
    this._controls.panSpeed = 0.9;
    this._controls.zoomToCursor = true;
    this._controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    this._controls.update();

    // MeasureVisuals stores a camera reference at construction; update it so
    // HTML overlay labels project through the new (active) camera.
    if (this._measureVisuals) this._measureVisuals._camera = this._camera;
    // The new camera was constructed with the legacy hard-coded (0.1, 100000)
    // bounds. Pull them in immediately so the first post-switch frame already
    // has the dynamic near/far instead of waiting one render-loop tick.
    this._updateCameraClipPlanes();
  }

  /**
   * Returns normalized direction vector from controls.target toward camera.
   * Used by view cube widget to sync its rotation with main camera.
   */
  getCameraOrientation() {
    return this._camera.position.clone().sub(this._controls.target).normalize();
  }

  /**
   * Hit test at client coords; returns SelectionHit or null.
   */
  selectAt(clientX, clientY) {
    return selectAt(this._scene, this._camera, this._canvas, clientX, clientY, this._activeSectionPlanes());
  }

  /** Visible section clip planes as THREE.Plane[], or null when none active. */
  _activeSectionPlanes() {
    const list = this._sectionPlanesList;
    if (!list || list.length === 0) return null;
    const out = [];
    for (const e of list) { if (e.visible && e.plane) out.push(e.plane); }
    return out.length ? out : null;
  }

  /**
   * Phase 6 audit fix — public hit-test for app code that previously reached
   * into _viewer.selectAt(). Returns plain objects (no THREE types).
   * @returns {{modelId, expressId, ifcType, point: [number,number,number]} | null}
   */
  pickEntity(clientX, clientY) {
    const hit = this.selectAt(clientX, clientY);
    if (!hit) return null;
    return {
      modelId: hit.modelId,
      expressId: hit.expressId,
      ifcType: hit.ifcType,
      point: [hit.point.x, hit.point.y, hit.point.z],
    };
  }

  /**
   * Like pickEntity but also returns face normal (for section pick mode).
   * @returns {{modelId, expressId, ifcType, point:[x,y,z], normal:[x,y,z]|null} | null}
   */
  pickFace(clientX, clientY) {
    const hit = this.selectAt(clientX, clientY);
    if (!hit) return null;
    return {
      modelId: hit.modelId,
      expressId: hit.expressId,
      ifcType: hit.ifcType,
      point: [hit.point.x, hit.point.y, hit.point.z],
      normal: hit.normal ? [hit.normal.x, hit.normal.y, hit.normal.z] : null,
    };
  }

  /**
   * Nearest feature edge under the cursor → world-space { point, tangent }.
   * Used by the section tool's perpendicular-cut modes. Reuses the model's
   * feature-edge segments (merged: the hovered element's edge ranges;
   * legacy: the mesh's lazy EdgesGeometry).
   */
  pickEdgeAt(clientX, clientY, opts = {}) {
    const thresholdPx = opts.thresholdPx ?? 16;
    const hits = this._raycastFull(clientX, clientY);
    if (hits.length === 0) return null;
    const { hit, mesh } = hits[0];
    const rect = this._canvas.getBoundingClientRect();
    const w = rect.width, h = rect.height;
    const camera = this._camera;
    const projectToScreen = (p) => {
      const proj = p.clone().project(camera);
      return { x: (proj.x * 0.5 + 0.5) * w + rect.left, y: (-proj.y * 0.5 + 0.5) * h + rect.top };
    };

    // Collect candidate edge segments (same source logic as snapAt)
    const ud = mesh.userData || {};
    const sources = [];   // { attr, start, count, matrix }
    if (ud.merged && ud.mergedTable) {
      const row = resolveMergedFace(ud.mergedTable, hit.faceIndex);
      const m = this._models.get(ud.modelId);
      const lines = m && m.featureEdges && m.featureEdges[0];
      if (row && lines && m.mergedEdgesTable) {
        lines.updateMatrixWorld();
        const eAttr = lines.geometry.attributes.position;
        for (const r of m.mergedEdgesTable) {
          if (r.expressId === row.expressId) {
            sources.push({ attr: eAttr, start: r.vertStart, count: r.vertCount, matrix: lines.matrixWorld });
          }
        }
      }
    } else {
      const edgeGeom = this._lazyEdgeGeometry(mesh);
      if (edgeGeom && edgeGeom.attributes.position) {
        mesh.updateMatrixWorld();
        sources.push({ attr: edgeGeom.attributes.position, start: 0, count: edgeGeom.attributes.position.count, matrix: mesh.matrixWorld });
      }
    }
    if (sources.length === 0) return null;

    const a = new THREE.Vector3(), b = new THREE.Vector3(), closest = new THREE.Vector3();
    const ndcX = ((clientX - rect.left) / w) * 2 - 1;
    const ndcY = -((clientY - rect.top) / h) * 2 + 1;
    const ray = new THREE.Raycaster();
    ray.setFromCamera({ x: ndcX, y: ndcY }, camera);
    let best = null;
    for (const src of sources) {
      for (let i = src.start; i + 1 < src.start + src.count; i += 2) {
        a.fromBufferAttribute(src.attr, i).applyMatrix4(src.matrix);
        b.fromBufferAttribute(src.attr, i + 1).applyMatrix4(src.matrix);
        ray.ray.distanceSqToSegment(a, b, null, closest);
        const s = projectToScreen(closest);
        const dx = s.x - clientX, dy = s.y - clientY;
        const d2 = dx * dx + dy * dy;
        if (d2 < thresholdPx * thresholdPx && (!best || d2 < best.d2)) {
          const dir = b.clone().sub(a).normalize();
          best = {
            d2,
            point: [closest.x, closest.y, closest.z],
            tangent: [dir.x, dir.y, dir.z],
            // Koncové body vítězného segmentu — a/b se přepisují, uložit hodnoty.
            a: [a.x, a.y, a.z],
            b: [b.x, b.y, b.z],
          };
        }
      }
    }
    return best ? { point: best.point, tangent: best.tangent, a: best.a, b: best.b } : null;
  }

  /** Resize renderer + camera frustum/aspect to match container. */
  resize(w, h) {
    if (!w || !h) return;
    this._renderer.setSize(w, h, false);
    // Pipeline RTs are sized in drawing-buffer pixels (pixelRatio applied),
    // not CSS pixels — fetch the post-setSize buffer size from the renderer.
    const buf = this._renderer.getDrawingBufferSize(new THREE.Vector2());
    if (this._pipeline) this._pipeline.resize(buf.x, buf.y);
    if (this._camera.isPerspectiveCamera) {
      this._camera.aspect = w / h;
      this._camera.updateProjectionMatrix();
    } else if (this._camera.isOrthographicCamera) {
      const aspect = w / h;
      const halfH = (this._camera.top - this._camera.bottom) / 2;
      const halfW = halfH * aspect;
      this._camera.left = -halfW;
      this._camera.right = halfW;
      this._camera.updateProjectionMatrix();
    }
  }

  /** @returns {'perspective'|'orthographic'} */
  getProjection() {
    return this._camera.isOrthographicCamera ? 'orthographic' : 'perspective';
  }

  /**
   * Full raycast — returns array of { hit (raw THREE intersect), mesh }.
   * Used by section pick mode to access hit.face for triangle traversal.
   */
  _raycastFull(clientX, clientY) {
    const rect = this._canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -(((clientY - rect.top) / rect.height) * 2 - 1),
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, this._camera);
    const hits = raycaster.intersectObjects(this._scene.children, true);
    const clipPlanes = this._activeSectionPlanes();
    const out = [];
    for (const hit of hits) {
      const mesh = hit.object;
      if (!mesh.isMesh) continue;
      if (!isPickable(mesh)) continue;
      const ud = mesh.userData;
      if (!ud || !ud.modelId) continue;
      // Section-clipped geometry is invisible — don't let it swallow the pick.
      if (isClippedOut(hit.point, clipPlanes)) continue;
      if (ud.merged && ud.mergedTable) {
        // Skip triangles of hidden merged elements (same rule as selectAt)
        const row = resolveMergedFace(ud.mergedTable, hit.faceIndex);
        if (!row) continue;
        const hide = mesh.geometry.getAttribute('elemHide');
        if (hide && hide.array[row.vertStart] > 0.98) continue;
      }
      out.push({ hit, mesh });
      break;  // first model mesh only
    }
    return out;
  }

  /**
   * Highlight a list of entities by changing their mesh.material.color.
   * Stores original colors in _highlights so clearHighlights can restore.
   *
   * @param {Array<{ modelId, expressId, color? }>} items
   * @param {number|string} [defaultColor=0xfacc15] — used if item.color absent
   */
  highlight(items, defaultColor = 0xfacc15) {
    if (!Array.isArray(items)) return;
    const tint = new THREE.Color();
    for (const item of items) {
      const m = this._models.get(item.modelId);
      if (m && m.merged) {
        // Merged model: write the tint into the per-vertex color attribute
        // ranges of this element; the base colors are snapshotted once so
        // clearHighlights can restore them.
        const colorAttr = m.meshes[0] && m.meshes[0].geometry.getAttribute('color');
        if (!colorAttr) continue;
        if (!m._baseColors) m._baseColors = colorAttr.array.slice();
        if (!m._highlightedIds) m._highlightedIds = new Map();
        tint.set(item.color ?? defaultColor);
        const expressId = Number(item.expressId);
        for (const row of rowsOfElement(m.mergedTable, expressId)) {
          for (let i = row.vertStart; i < row.vertStart + row.vertCount; i++) {
            colorAttr.array[i * 3] = tint.r;
            colorAttr.array[i * 3 + 1] = tint.g;
            colorAttr.array[i * 3 + 2] = tint.b;
          }
        }
        colorAttr.needsUpdate = true;
        m._highlightedIds.set(expressId, tint.getHex());
        continue;
      }
      const mesh = this._findMesh(item.modelId, item.expressId);
      if (!mesh) continue;
      // Save original (only on first highlight; nested highlights keep first save)
      if (!this._highlights.has(mesh)) {
        this._highlights.set(mesh, mesh.material.color.getHex());
      }
      const color = item.color ?? defaultColor;
      mesh.material.color.set(color);
    }
    if (this._displayMode !== 'solid') this._applyDisplayMode();
  }

  /** Restore all highlighted meshes to their original colors. */
  clearHighlights() {
    for (const [mesh, hex] of this._highlights) {
      mesh.material.color.setHex(hex);
    }
    this._highlights.clear();
    for (const m of this._models.values()) {
      if (m.merged && m._highlightedIds && m._highlightedIds.size > 0 && m._baseColors) {
        const colorAttr = m.meshes[0].geometry.getAttribute('color');
        colorAttr.array.set(m._baseColors);
        colorAttr.needsUpdate = true;
        m._highlightedIds.clear();
      }
    }
    if (this._displayMode !== 'solid') this._applyDisplayMode();
  }

  // -------------------- Persistent UI selection + hover --------------------

  /**
   * @param {Array<{modelId, expressId}>} items
   * @param {'replace'|'add'|'remove'|'toggle'} [mode='replace']
   */
  selectEntities(items, mode = 'replace') {
    const SELECT_COLOR = 0xff8c00;       // orange overlay
    const SELECT_EDGE_COLOR = 0xff4500;  // brighter outline
    const arr = Array.isArray(items) ? items : [];

    const _deselect = (rec) => {
      if (!rec.mesh) {
        this._removeMergedOverlay(rec.overlay);
        return;
      }
      rec.mesh.material.color.setHex(rec.origColor);
      // Dispose the lazy selection-edge overlay. Edge highlight on selected
      // items is per-mesh LineSegments (so we get a sharp coloured outline);
      // everything else relies on screen-space EdgesPass.
      this._disposeSelectionEdgesFor(rec.mesh);
    };

    if (mode === 'replace') {
      for (const rec of this._selected.values()) _deselect(rec);
      this._selected.clear();
    }

    for (const it of arr) {
      const key = it.modelId + ':' + it.expressId;
      if (mode === 'remove') {
        const rec = this._selected.get(key);
        if (rec) {
          _deselect(rec);
          this._selected.delete(key);
        }
        continue;
      }
      if (mode === 'toggle' && this._selected.has(key)) {
        _deselect(this._selected.get(key));
        this._selected.delete(key);
        continue;
      }
      if (this._selected.has(key)) continue;  // already selected, skip add
      const mesh = this._findMesh(it.modelId, it.expressId);
      if (!mesh) {
        // Merged model: highlight via overlay extract — orange tint + x-ray
        // ghost + outline (both visible through occluding elements).
        const m = this._models.get(it.modelId);
        const info = m && m.merged && m.elementInfo ? m.elementInfo.get(Number(it.expressId)) : null;
        if (!info) continue;
        // Selection replaces the hover overlay on the same element
        if (this._hoveredKey === key && this._hoveredOverlay) {
          this._removeMergedOverlay(this._hoveredOverlay);
          this._hoveredOverlay = null;
        }
        const overlay = this._buildMergedOverlay(m, Number(it.expressId), SELECT_COLOR,
          arr.length > DETAILED_SELECTION ? {} : { ghost: true, edgeColor: SELECT_EDGE_COLOR });
        this._selected.set(key, { mesh: null, ifcType: info.ifcType, overlay });
        continue;
      }
      // The clicked mesh is usually hover-tinted at click time — its material
      // shows the hover blue, not the real colour. Capture the original stored
      // by setHoverEntity, otherwise deselect would restore the hover tint.
      let origColor = mesh.material.color.getHex();
      if (this._hoveredMesh === mesh && this._hoverOrigColor !== null) {
        origColor = this._hoverOrigColor;
        this._hoveredMesh = null;
        this._hoverOrigColor = null;
      }
      const rec = {
        mesh,
        origColor,
      };
      this._selected.set(key, rec);
      mesh.material.color.setHex(SELECT_COLOR);
      const edges = this._ensureSelectionEdgesFor(mesh);
      if (edges) edges.material.color.setHex(SELECT_EDGE_COLOR);
    }
    this._emit('selectionChanged', this.getSelectedEntities());
  }

  clearSelection() {
    this.selectEntities([], 'replace');
  }

  getSelectedEntities() {
    const out = [];
    for (const [key, rec] of this._selected) {
      const [modelId, expressId] = key.split(':');
      out.push({
        modelId,
        expressId: parseInt(expressId, 10),
        ifcType: (rec.mesh ? rec.mesh.userData?.ifcType : rec.ifcType) || null,
      });
    }
    return out;
  }

  isSelected(modelId, expressId) {
    return this._selected.has(modelId + ':' + expressId);
  }

  /**
   * Set / clear the hover marker. Pass null to clear. One mesh at a time.
   */
  setHoverEntity(item) {
    const HOVER_COLOR = 0x60a5fa;  // light blue overlay
    const newKey = item ? item.modelId + ':' + item.expressId : null;
    if (newKey === this._hoveredKey) return;
    // Restore previously hovered mesh, unless it's selected (selection wins)
    if (this._hoveredMesh && this._hoverOrigColor !== null && !this._selected.has(this._hoveredKey)) {
      this._hoveredMesh.material.color.setHex(this._hoverOrigColor);
    }
    if (this._hoveredOverlay) {
      this._removeMergedOverlay(this._hoveredOverlay);
      this._hoveredOverlay = null;
    }
    this._hoveredKey = null;
    this._hoveredMesh = null;
    this._hoverOrigColor = null;
    if (!newKey) return;
    // Don't override selection visuals
    if (this._selected.has(newKey)) {
      this._hoveredKey = newKey;
      return;
    }
    const mesh = this._findMesh(item.modelId, item.expressId);
    if (!mesh) {
      // Merged model — hover tint via overlay (no ghost/outline, keeps it calm)
      const m = this._models.get(item.modelId);
      if (m && m.merged) {
        const overlay = this._buildMergedOverlay(m, Number(item.expressId), HOVER_COLOR);
        if (overlay) {
          this._hoveredKey = newKey;
          this._hoveredOverlay = overlay;
        }
      }
      return;
    }
    this._hoveredKey = newKey;
    this._hoveredMesh = mesh;
    this._hoverOrigColor = mesh.material.color.getHex();
    mesh.material.color.setHex(HOVER_COLOR);
  }

  /**
   * Frustum/box pick: returns entities whose bounding-box center projects
   * inside the screen-space rectangle defined by two client points.
   * Center-only test (no extent crossing) — fast and good enough for
   * typical BIM building elements.
   */
  pickInBox(clientX1, clientY1, clientX2, clientY2) {
    const rect = this._canvas.getBoundingClientRect();
    const xMin = Math.min(clientX1, clientX2);
    const xMax = Math.max(clientX1, clientX2);
    const yMin = Math.min(clientY1, clientY2);
    const yMax = Math.max(clientY1, clientY2);
    const ndcMinX = (xMin - rect.left) / rect.width * 2 - 1;
    const ndcMaxX = (xMax - rect.left) / rect.width * 2 - 1;
    const ndcMinY = -((yMax - rect.top) / rect.height * 2 - 1);
    const ndcMaxY = -((yMin - rect.top) / rect.height * 2 - 1);

    const tmp = new THREE.Vector3();
    const out = [];
    for (const [mId, m] of this._models) {
      if (m.merged) {
        // Element-table path: project cached per-element bbox centers
        if (!m.group.visible) continue;
        const centers = this._mergedElementCenters(m);
        for (const [expressId, center] of centers) {
          const a = m.elementAlpha ? (m.elementAlpha.get(expressId) ?? 1) : 1;
          if (a <= 0.02) continue;  // hidden/faded-out → not box-selectable
          tmp.copy(center).project(this._camera);
          if (tmp.z < -1 || tmp.z > 1) continue;
          if (tmp.x < ndcMinX || tmp.x > ndcMaxX) continue;
          if (tmp.y < ndcMinY || tmp.y > ndcMaxY) continue;
          out.push({ modelId: mId, expressId });
        }
        continue;
      }
      const meshes = m.meshes;
      for (const mesh of meshes) {
        if (!isPickable(mesh)) continue;  // hidden/faded-out elements are not box-selectable
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        mesh.updateMatrixWorld();
        mesh.geometry.boundingBox.getCenter(tmp);
        tmp.applyMatrix4(mesh.matrixWorld);
        tmp.project(this._camera);
        if (tmp.z < -1 || tmp.z > 1) continue;
        if (tmp.x < ndcMinX || tmp.x > ndcMaxX) continue;
        if (tmp.y < ndcMinY || tmp.y > ndcMaxY) continue;
        out.push({ modelId: mesh.userData.modelId, expressId: mesh.userData.expressId });
      }
    }
    return out;
  }

  // -------------------- Visibility / opacity --------------------

  /**
   * Write one merged element's hide value (1-alpha) into the elemHide
   * attribute ranges and track it in m.elementAlpha for queries/UI.
   */
  _setMergedElementAlpha(m, expressId, alpha) {
    const mesh = m.meshes[0];
    const attr = mesh && mesh.geometry.getAttribute('elemHide');
    if (!attr) return;
    const a = Math.max(0, Math.min(1, alpha));
    const hide = 1 - a;
    for (const row of rowsOfElement(m.mergedTable, expressId)) {
      attr.array.fill(hide, row.vertStart, row.vertStart + row.vertCount);
    }
    attr.needsUpdate = true;
    const edgeAttr = this._mergedEdgeAttr(m);
    if (edgeAttr) {
      for (const row of rowsOfElement(m.mergedEdgesTable, expressId)) {
        edgeAttr.array.fill(hide, row.vertStart, row.vertStart + row.vertCount);
      }
      edgeAttr.needsUpdate = true;
    }
    if (!m.elementAlpha) m.elementAlpha = new Map();
    if (a >= 1) m.elementAlpha.delete(expressId);
    else m.elementAlpha.set(expressId, a);
  }

  _mergedEdgeAttr(m) {
    const lines = m.featureEdges && m.featureEdges[0];
    return (lines && m.mergedEdgesTable) ? lines.geometry.getAttribute('elemHide') : null;
  }

  /**
   * (Re)build the raycast BVH for a merged model. Must run AFTER the
   * federation bake (vertices are rewritten in place — a tree built earlier
   * would index stale positions). No-ops gracefully when three-mesh-bvh
   * could not be loaded or the model has no geometry.
   *
   * CRITICAL: indirect:true. The default build REORDERS geometry.index in
   * place for memory locality — that desyncs raycast faceIndex from the
   * mergedTable triStart ranges, so picks resolve to the WRONG element
   * (clicks "land elsewhere"). Indirect mode leaves the index buffer intact
   * and keeps its sort in a side buffer, so faceIndex stays in original
   * order and resolveMergedFace() maps correctly.
   */
  async rebuildBVH(modelId) {
    const m = this._models.get(modelId);
    if (!m || !m.merged || !m.meshes[0]) return;
    const ok = await _loadBVH();
    if (!ok) return;
    const geom = m.meshes[0].geometry;
    const t0 = performance.now();
    geom.boundsTree = null;
    geom.computeBoundsTree({ indirect: true });
    console.log(`[viewer] BVH built for ${modelId} in ${(performance.now() - t0).toFixed(0)} ms (${(geom.index.count / 3) | 0} tris)`);
  }

  /**
   * Lazy per-element world-space bbox centers for a merged model (one pass
   * over the vertex buffer). Cache keyed on the position attribute version —
   * the federation bake rewrites vertices and bumps it.
   */
  _mergedElementCenters(m) {
    const mesh = m.meshes[0];
    const pos = mesh && mesh.geometry.getAttribute('position');
    if (!pos) return new Map();
    if (m._elemCenters && m._elemCentersVersion === pos.version) return m._elemCenters;
    const acc = new Map();  // expressId → [minx,miny,minz,maxx,maxy,maxz]
    for (const row of m.mergedTable) {
      let a = acc.get(row.expressId);
      if (!a) acc.set(row.expressId, a = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
      const end = row.vertStart + row.vertCount;
      for (let i = row.vertStart; i < end; i++) {
        const x = pos.getX(i);
        const y = pos.getY(i);
        const z = pos.getZ(i);
        if (x < a[0]) a[0] = x;
        if (y < a[1]) a[1] = y;
        if (z < a[2]) a[2] = z;
        if (x > a[3]) a[3] = x;
        if (y > a[4]) a[4] = y;
        if (z > a[5]) a[5] = z;
      }
    }
    mesh.updateMatrixWorld();
    const centers = new Map();
    const boxes = new Map();
    const v = new THREE.Vector3();
    for (const [expressId, a] of acc) {
      v.set((a[0] + a[3]) / 2, (a[1] + a[4]) / 2, (a[2] + a[5]) / 2).applyMatrix4(mesh.matrixWorld);
      centers.set(expressId, v.clone());
      // World-space element box (8 corners through matrixWorld)
      const box = new THREE.Box3();
      for (let c = 0; c < 8; c++) {
        v.set(
          (c & 1) ? a[3] : a[0],
          (c & 2) ? a[4] : a[1],
          (c & 4) ? a[5] : a[2],
        ).applyMatrix4(mesh.matrixWorld);
        box.expandByPoint(v);
      }
      boxes.set(expressId, box);
    }
    m._elemCenters = centers;
    m._elemBoxes = boxes;
    m._elemCentersVersion = pos.version;
    return centers;
  }

  /** Per-element world bboxes for a merged model (same cache as centers). */
  _mergedElementBoxes(m) {
    this._mergedElementCenters(m);
    return m._elemBoxes || new Map();
  }

  /** @returns {Map<number, THREE.Box3>} boxes of the drawn elements by expressId */
  elementBoxes(modelId) {
    const m = this._models.get(modelId);
    if (!m) return new Map();
    if (m.merged) return this._mergedElementBoxes(m);
    const boxes = new Map();
    for (const mesh of m.meshes) {
      const { expressId } = mesh.userData;
      boxes.set(expressId, (boxes.get(expressId) || new THREE.Box3()).expandByObject(mesh));
    }
    return boxes;
  }

  /** Any fractional fade active → the merged material needs blending. */
  _mergedNeedsBlend(m) {
    if (!m.elementAlpha) return false;
    for (const a of m.elementAlpha.values()) {
      if (a > 0.005 && a < 0.995) return true;
    }
    return false;
  }

  /** Set mesh.visible=false for all meshes matching given items. */
  hideEntities(items) {
    if (!Array.isArray(items)) return;
    let mergedTouched = false;
    for (const it of items) {
      const m = this._models.get(it.modelId);
      if (m && m.merged) {
        this._setMergedElementAlpha(m, Number(it.expressId), 0);
        mergedTouched = true;
        continue;
      }
      const mesh = this._findMesh(it.modelId, it.expressId);
      if (mesh) mesh.visible = false;
    }
    if (mergedTouched) this._applyDisplayMode();
  }

  /** Make given entities fully visible again. */
  showEntities(items) {
    this.setEntityOpacity(items, 1);
    for (const it of items) {
      const mesh = this._findMesh(it.modelId, it.expressId);
      if (mesh && !this._models.get(it.modelId).merged) mesh.visible = true;
    }
  }

  /** Does the element have a shape in the scene (even if hidden now)? */
  hasElement(modelId, expressId) {
    const m = this._models.get(modelId);
    return Boolean(m?.merged ? m.elementInfo?.has(Number(expressId)) : m && this._findMesh(modelId, expressId));
  }

  /** Hide everything except the given entities (isolate mode). */
  isolateEntities(items) {
    if (!Array.isArray(items)) return;
    const keep = new Set(items.map(it => `${it.modelId}|${it.expressId}`));
    let mergedTouched = false;
    for (const [modelId, m] of this._models) {
      if (m.merged) {
        const attr = m.meshes[0] && m.meshes[0].geometry.getAttribute('elemHide');
        if (!attr) continue;
        attr.array.fill(1);
        const edgeAttr = this._mergedEdgeAttr(m);
        if (edgeAttr) edgeAttr.array.fill(1);
        m.elementAlpha = new Map();
        for (const row of m.mergedTable) {
          if (keep.has(`${modelId}|${row.expressId}`)) {
            attr.array.fill(0, row.vertStart, row.vertStart + row.vertCount);
            m.elementAlpha.delete(row.expressId);
          } else {
            m.elementAlpha.set(row.expressId, 0);
          }
        }
        if (edgeAttr) {
          for (const row of m.mergedEdgesTable) {
            if (keep.has(`${modelId}|${row.expressId}`)) {
              edgeAttr.array.fill(0, row.vertStart, row.vertStart + row.vertCount);
            }
          }
          edgeAttr.needsUpdate = true;
        }
        attr.needsUpdate = true;
        mergedTouched = true;
        continue;
      }
      for (const mesh of m.meshes) {
        const key = `${mesh.userData.modelId}|${mesh.userData.expressId}`;
        mesh.visible = keep.has(key);
      }
    }
    if (mergedTouched) this._applyDisplayMode();
  }

  /** Restore visibility of all meshes (undo hide/isolate). */
  showAll() {
    let mergedTouched = false;
    for (const m of this._models.values()) {
      if (m.merged) {
        const attr = m.meshes[0] && m.meshes[0].geometry.getAttribute('elemHide');
        if (attr) {
          attr.array.fill(0);
          attr.needsUpdate = true;
        }
        const edgeAttr = this._mergedEdgeAttr(m);
        if (edgeAttr) {
          edgeAttr.array.fill(0);
          edgeAttr.needsUpdate = true;
        }
        if (m.elementAlpha) m.elementAlpha.clear();
        mergedTouched = true;
      }
      for (const mesh of m.meshes) mesh.visible = true;
    }
    if (mergedTouched) this._applyDisplayMode();
  }

  /** Toggle a whole model on/off via its group — raycast respects it too. */
  setModelVisible(modelId, visible) {
    const m = this._models.get(modelId);
    if (m && m.group) m.group.visible = !!visible;
  }

  isModelVisible(modelId) {
    const m = this._models.get(modelId);
    return m && m.group ? m.group.visible !== false : true;
  }

  /**
   * Set per-entity opacity (alpha 0-1). 1 = fully opaque, 0 = invisible.
   * Sets material.transparent + opacity. Edge outlines stay opaque.
   */
  setEntityOpacity(items, alpha) {
    if (!Array.isArray(items)) return;
    const a = Math.max(0, Math.min(1, alpha));
    for (const it of items) {
      const m = this._models.get(it.modelId);
      if (m && m.merged) {
        this._setMergedElementAlpha(m, Number(it.expressId), a);
        continue;
      }
      const mesh = this._findMesh(it.modelId, it.expressId);
      if (!mesh) continue;
      // Track in the override map (alpha=1 = no override)
      if (a < 1) this._entityOpacity.set(mesh, a);
      else this._entityOpacity.delete(mesh);
    }
    // Re-apply mode so opacity composes correctly with current display mode
    this._applyDisplayMode();
  }

  /** Get current opacity of an entity (1 if no override). */
  getEntityOpacity(modelId, expressId) {
    const m = this._models.get(modelId);
    if (m && m.merged) {
      return (m.elementAlpha && m.elementAlpha.get(Number(expressId))) ?? 1;
    }
    const mesh = this._findMesh(modelId, expressId);
    if (!mesh) return 1;
    return this._entityOpacity.get(mesh) ?? 1;
  }

  /**
   * Find all expressIds in a model that share the same IFC type as given
   * entity. Works over the viewer's meshes (= pickable geometric elements);
   * the entity index lives on the engine, not here — calling getEntityMeta
   * on the viewer crashed the "same type" toolbar button.
   */
  findSameTypeIds(modelId, expressId) {
    const m = this._models.get(modelId);
    if (!m) return [];
    if (m.merged) {
      const info = m.elementInfo ? m.elementInfo.get(Number(expressId)) : null;
      if (!info) return [];
      return [...(m.elementsByType.get(info.ifcType) || [])];
    }
    const mesh = this._findMesh(modelId, expressId);
    const type = mesh && mesh.userData ? mesh.userData.ifcType : null;
    if (!type) return [];
    const seen = new Set();
    for (const me of m.meshes) {
      const ud = me.userData || {};
      if (ud.ifcType === type && ud.expressId !== undefined) seen.add(ud.expressId);
    }
    return [...seen];
  }

  // -------------------- Display modes (Phase 6.2.1) --------------------

  /**
   * Set global display mode. Composes with per-entity opacity overrides
   * (the more-transparent value wins) — switching to xray/transparent will
   * NOT erase user opacity settings; switching back to solid restores them.
   * @param {'solid'|'xray'|'hidden-line'|'wireframe'|'transparent'} mode
   */
  setDisplayMode(mode) {
    const valid = ['solid', 'xray', 'hidden-line', 'wireframe', 'transparent'];
    if (!valid.includes(mode)) throw new Error(`Invalid display mode: ${mode}`);
    this._displayMode = mode;
    this._applyDisplayMode();
  }

  getDisplayMode() { return this._displayMode; }

  _applyDisplayMode() {
    const mode = this._displayMode;
    const highlightedMeshes = this._highlights;  // Map<mesh, originalHex>

    for (const m of this._models.values()) {
      const { meshes, group } = m;
      // Fractional element fades on a merged model force blending even when
      // the display mode itself is fully opaque.
      const mergedBlend = m.merged ? this._mergedNeedsBlend(m) : false;
      for (const mesh of meshes) {
        const isHighlighted = highlightedMeshes.has(mesh);
        const mat = mesh.material;

        // Compute mode-driven opacity baseline
        let modeAlpha = 1;
        let modeWireframe = false;
        let paper = false;
        if (mode === 'xray') {
          if (!isHighlighted) modeAlpha = 0.15;
        } else if (mode === 'hidden-line') {
          paper = true;
        } else if (mode === 'wireframe') {
          modeWireframe = true;
        } else if (mode === 'transparent') {
          modeAlpha = 0.5;
        }

        // Compose with per-entity opacity override (more transparent wins)
        const overrideAlpha = this._entityOpacity.get(mesh);
        const finalAlpha = overrideAlpha !== null && overrideAlpha !== undefined
          ? Math.min(modeAlpha, overrideAlpha)
          : modeAlpha;

        mat.wireframe = modeWireframe;
        setPaperLook(mat, paper);
        mat.transparent = finalAlpha < 1 || mergedBlend;
        mat.opacity = finalAlpha;
        // mergedBlend alone keeps depthWrite on — fade applies per element in
        // the shader while fully-opaque elements still occlude correctly.
        mat.depthWrite = finalAlpha >= 1;
        mat.needsUpdate = true;
      }
      // Screen-space EdgesPass: force on for hidden-line (it's the only thing
      // visible in that mode), off for wireframe (mesh wireframe already
      // shows every edge), else honour the user toggle.
      const edgesShouldShow =
        mode === 'hidden-line' ? true :
        mode === 'wireframe' ? false :
        this._edgesVisible;
      if (this._edgesPass) this._edgesPass.enabled = edgesShouldShow;
      // Selection-overlay LineSegments stay visible in all modes — they mark
      // explicit user picks. No need to traverse + toggle; the lazy ones
      // already default to visible when created.
    }
  }

  /**
   * Set 6-plane axis-aligned section box. Models clip to KEEP everything INSIDE the box.
   */
  setSectionBox(min, max) {
    if (!Array.isArray(min) || !Array.isArray(max) || min.length !== 3 || max.length !== 3) {
      throw new Error('setSectionBox: min and max must be 3-element arrays');
    }
    const planes = [
      new THREE.Plane(new THREE.Vector3(1, 0, 0), -min[0]),
      new THREE.Plane(new THREE.Vector3(-1, 0, 0), max[0]),
      new THREE.Plane(new THREE.Vector3(0, 1, 0), -min[1]),
      new THREE.Plane(new THREE.Vector3(0, -1, 0), max[1]),
      new THREE.Plane(new THREE.Vector3(0, 0, 1), -min[2]),
      new THREE.Plane(new THREE.Vector3(0, 0, -1), max[2]),
    ];
    this._section = {
      active: true, type: 'box', planes,
      min: [...min], max: [...max],
      axis: null, position: null, keepPositive: false,
    };
    this._applyPlanesToAllMeshes(planes);
    this._ensureVisuals();
    this._sectionVisuals.showBox(min, max);
  }

  /**
   * Set single-axis section plane.
   */
  setSectionPlane(axis, position, keepPositive = false) {
    if (axis !== 'x' && axis !== 'y' && axis !== 'z') {
      throw new Error("setSectionPlane: axis must be 'x', 'y', or 'z'");
    }
    if (!Number.isFinite(position)) {
      throw new Error('setSectionPlane: position must be finite number');
    }
    const normalDir = keepPositive ? 1 : -1;
    const normalVec = axis === 'x' ? new THREE.Vector3(normalDir, 0, 0)
                    : axis === 'y' ? new THREE.Vector3(0, normalDir, 0)
                    :                new THREE.Vector3(0, 0, normalDir);
    const constant = keepPositive ? -position : position;
    const planes = [new THREE.Plane(normalVec, constant)];
    this._section = {
      active: true, type: 'plane', planes,
      min: null, max: null,
      axis, position, keepPositive,
    };
    this._applyPlanesToAllMeshes(planes);
    this._ensureVisuals();
    this._sectionVisuals.showPlane(axis, position, keepPositive);
  }

  /**
   * Set arbitrary section plane from world-space point + normal vector.
   * Cuts model on the side opposite to the normal (keeps the half-space the
   * normal points away from). Used for "section by face click" UX where user
   * picks a face and the plane snaps to it.
   *
   * @param {[number,number,number]|THREE.Vector3} point — point on the plane (world coords)
   * @param {[number,number,number]|THREE.Vector3} normal — plane normal (world coords, unit vector)
   */
  setSectionPlaneByNormal(point, normal) {
    const p = Array.isArray(point) ? new THREE.Vector3(...point) : point.clone();
    const n = Array.isArray(normal) ? new THREE.Vector3(...normal) : normal.clone();
    if (!Number.isFinite(p.x) || !Number.isFinite(n.x) || n.length() === 0) {
      throw new Error('setSectionPlaneByNormal: point + normal must be valid Vector3');
    }
    n.normalize();
    // Plane equation: n · X + constant = 0; for plane passing through p, constant = -n·p.
    const constant = -n.dot(p);
    const planes = [new THREE.Plane(n, constant)];
    this._section = {
      active: true, type: 'plane-arbitrary', planes,
      min: null, max: null,
      axis: null, position: null, keepPositive: false,
      point: [p.x, p.y, p.z], normal: [n.x, n.y, n.z],
    };
    this._applyPlanesToAllMeshes(planes);
    this._ensureVisuals();
    this._sectionVisuals.showArbitraryPlane(p, n);
  }

  /** Disable all clipping. */
  clearSection() {
    this._section = {
      active: false, type: null, planes: [],
      min: null, max: null, axis: null, position: null, keepPositive: false,
    };
    this._applyPlanesToAllMeshes([]);
    if (this._sectionVisuals) this._sectionVisuals.hide();
  }

  /** Returns deep copy of section state. */
  getSectionState() {
    return {
      active: this._section.active,
      type: this._section.type,
      min: this._section.min ? [...this._section.min] : null,
      max: this._section.max ? [...this._section.max] : null,
      axis: this._section.axis,
      position: this._section.position,
      keepPositive: this._section.keepPositive,
    };
  }

  // -------------------- Multi-plane section API --------------------

  /**
   * Add a section plane defined by world point + normal (e.g. picked from face).
   * Returns the plane id for later updates/removal. Multiple planes accumulate
   * (clipping is the intersection of all visible plane half-spaces).
   * @returns {string} id
   */
  addSectionPlane(point, normal) {
    const p = Array.isArray(point) ? point.slice() : [point.x, point.y, point.z];
    const n = Array.isArray(normal) ? normal.slice() : [normal.x, normal.y, normal.z];
    const id = `sp_${++this._sectionIdCounter}`;
    const entry = {
      id, number: this._sectionIdCounter, name: null,
      point: p, normal: n, offset: 0, visible: true,
      plane: this._buildPlane(p, n, 0),
    };
    this._sectionPlanesList.push(entry);
    this._refreshSectionPlanes();
    this._emitStateChange();
    return id;
  }

  /** Update an existing plane's offset / visibility / name / flip. */
  updateSectionPlane(id, opts = {}) {
    const e = this._sectionPlanesList.find(p => p.id === id);
    if (!e) return;
    if (Number.isFinite(opts.offset)) e.offset = opts.offset;
    if (typeof opts.visible === 'boolean') e.visible = opts.visible;
    if (typeof opts.name === 'string') e.name = opts.name;
    if (opts.flip === true) {
      // Flip reverses which half-space is kept, but the plane must stay put.
      // The offset is measured along the normal (plane sits at point+n*offset);
      // negating the normal alone would move the plane by 2*offset to the
      // other side. Negate the offset too so the geometry stays in place and
      // only the cut direction reverses.
      e.normal = [-e.normal[0], -e.normal[1], -e.normal[2]];
      e.offset = -e.offset;
    }
    e.plane = this._buildPlane(e.point, e.normal, e.offset);
    this._refreshSectionPlanes();
    this._emitStateChange();
  }

  /** Remove a single plane by id. */
  removeSectionPlane(id) {
    this._sectionPlanesList = this._sectionPlanesList.filter(p => p.id !== id);
    this._refreshSectionPlanes();
    this._emitStateChange();
  }

  /** Remove all multi-plane sections. */
  clearSectionPlanes() {
    this._sectionPlanesList = [];
    this._refreshSectionPlanes();
    this._emitStateChange();
  }

  /** Returns shallow copy of plane list (no THREE.Plane refs leaked). */
  getSectionPlanes() {
    return this._sectionPlanesList.map(p => ({
      id: p.id, number: p.number, name: p.name, point: [...p.point], normal: [...p.normal],
      offset: p.offset, visible: p.visible,
    }));
  }

  /** Enable/disable orbit controls (section drag suspends them). */
  setOrbitEnabled(on) { if (this._controls) this._controls.enabled = !!on; }

  /**
   * Raycast the invisible handle pickers under the cursor. The big plane quad is
   * intentionally not a pick target (it would hijack orbit across its whole
   * span) — drag and click-to-reopen both grab the centre handle picker.
   *
   * SOUŘADNICE (kontrakt): parametry jsou CLIENT (viewport) souřadnice —
   * `clientX`/`clientY` z pointer eventu. Metoda si odečítá rect canvasu SAMA.
   * Volající proto NESMÍ rect předodečítat. (Pozn.: section-panel.js dnes
   * canvas-relativní souřadnice předodečítá — opraví Task 11; zde neřešíme.)
   * @returns {{ id }|null} the plane whose handle was hit
   */
  pickSectionPlaneAt(clientX, clientY) {
    const vis = this._sectionVisuals;
    if (!vis || !vis._group || !vis._group.visible) return null;
    const pickers = vis.getHandlePickers();
    if (!pickers.length) return null;
    const rect = this._canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this._camera);
    const hits = ray.intersectObjects(pickers, false);
    return hits.length ? { id: hits[0].object.userData.sectionPlaneId } : null;
  }

  /**
   * Internal: build a THREE.Raycaster from CLIENT (viewport) coordinates.
   * Odečítá rect canvasu sám (viz kontrakt pickSectionPlaneAt).
   */
  _rayFromClient(clientX, clientY) {
    const rect = this._canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this._camera);
    return ray;
  }

  /**
   * Zahájit delta-tažení řezné roviny (id) od bodu uchopení pod kurzorem.
   *
   * Tažná rovina OBSAHUJE normálu n roviny a je „hranou ke kameře", takže pohyb
   * kurzoru se čistě promítá do posunu podél n:
   *  - `eyeDir = camera.getWorldDirection()` (směr pohledu),
   *  - `inPlane = eyeDir × n` (vodorovný směr v rovině; při ‖ degeneraci
   *    fallback `camera.up × n`),
   *  - `dragPlaneNormal = n × inPlane` normalizované.
   * Rovina prochází AKTUÁLNÍ pozicí rukojeti (point + n·offset), ne origin bodem.
   * Raycast → grabPoint; uloží `{ id, grabPoint, startOffset, plane }`.
   *
   * SOUŘADNICE: CLIENT (viewport) — viz kontrakt pickSectionPlaneAt.
   * @returns {boolean} true když se podařilo sestavit tažení
   */
  beginSectionPlaneDrag(id, clientX, clientY) {
    const e = this._sectionPlanesList.find(p => p.id === id);
    if (!e) return false;
    const n = new THREE.Vector3(...e.normal).normalize();
    // Pozice rukojeti = bod roviny posunutý o offset podél normály.
    const handlePos = new THREE.Vector3(...e.point)
      .add(n.clone().multiplyScalar(e.offset || 0));

    const eyeDir = this._camera.getWorldDirection(new THREE.Vector3());
    let inPlane = eyeDir.clone().cross(n);
    if (inPlane.length() < 1e-6) {
      inPlane = this._camera.up.clone().cross(n);
    }
    const dragPlaneNormal = n.clone().cross(inPlane).normalize();
    if (dragPlaneNormal.length() < 1e-6) return false;
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(dragPlaneNormal, handlePos);

    const ray = this._rayFromClient(clientX, clientY);
    const grabPoint = new THREE.Vector3();
    if (!ray.ray.intersectPlane(plane, grabPoint)) return false;

    this._sectionDrag = { id, grabPoint, startOffset: e.offset || 0, plane };
    return true;
  }

  /** Ukončit delta-tažení řezné roviny (úklid stavu). */
  endSectionPlaneDrag() {
    this._sectionDrag = null;
  }

  /**
   * Posunout řeznou rovinu (id) tažením pod kurzor — delta od bodu uchopení.
   *
   * Pokud běží `beginSectionPlaneDrag` pro totéž id: raycast na uloženou tažnou
   * rovinu → `along = (hit − grabPoint)·n` → `offset = clamp(startOffset + along,
   * −500, 500)`. Ray ‖ rovině (intersectPlane vrátí null) → vrátit aktuální
   * offset beze změny.
   *
   * ZPĚTNÁ KOMPATIBILITA: bez předchozího begin zavolá begin interně a pokračuje.
   *
   * SOUŘADNICE: CLIENT (viewport) — viz kontrakt pickSectionPlaneAt.
   * @returns {number|null} aplikovaný (clampnutý) offset, nebo null když plane neexistuje
   */
  dragSectionPlaneTo(id, clientX, clientY) {
    const e = this._sectionPlanesList.find(p => p.id === id);
    if (!e) return null;
    // Bez aktivního begin (nebo pro jiné id) — sestav tažení interně.
    if (!this._sectionDrag || this._sectionDrag.id !== id) {
      if (!this.beginSectionPlaneDrag(id, clientX, clientY)) return e.offset;
    }
    const drag = this._sectionDrag;
    const n = new THREE.Vector3(...e.normal).normalize();
    const ray = this._rayFromClient(clientX, clientY);
    const hit = new THREE.Vector3();
    if (!ray.ray.intersectPlane(drag.plane, hit)) return e.offset;  // ray ∥ rovině
    const along = hit.clone().sub(drag.grabPoint).dot(n);
    let s = drag.startOffset + along;
    s = Math.max(-500, Math.min(500, s));
    e.offset = s;
    e.plane = this._buildPlane(e.point, e.normal, e.offset);
    this._refreshSectionPlanes();
    return s;
  }

  /** Zvýraznit rukojeť řezné roviny (nebo null = zrušit hover). Deleguje na visuals. */
  setSectionHandleHover(planeId) {
    if (this._sectionVisuals) this._sectionVisuals.setHandleHover(planeId);
  }

  /** Internal: build THREE.Plane from point + normal + offset along normal. */
  _buildPlane(point, normal, offset) {
    const n = new THREE.Vector3(...normal).normalize();
    const p = new THREE.Vector3(...point).add(n.clone().multiplyScalar(offset));
    return new THREE.Plane(n, -n.dot(p));
  }

  /** Internal: collect all visible planes + apply to mesh materials + visuals. */
  _refreshSectionPlanes() {
    const visible = this._sectionPlanesList.filter(p => p.visible);
    const planes = visible.map(e => e.plane);
    this._applyPlanesToAllMeshes(planes);
    if (planes.length > 0) {
      this._ensureVisuals();
      this._sectionVisuals.showMultiPlanes(visible, this._computeSceneVisualSize());
    } else if (this._sectionVisuals) {
      this._sectionVisuals.hide();
    }
  }

  /** Fixed visual size for section-plane preview rectangles.
   *  Tuned for typical BIM scale (10–50 m models). User-configurable later. */
  _computeSceneVisualSize() {
    return 25;  // 25 × 25 m
  }

  /**
   * Highlight the actual hovered face during pick-face mode by collecting
   * coplanar triangles from the hit mesh. point + normal in WORLD coords.
   * Caller passes the SelectionHit so we have mesh ref via raycaster face.
   */
  showSectionGhostFromHit(hit, mesh) {
    this._ensureVisuals();
    if (!hit || !mesh || !mesh.geometry) {
      this._sectionVisuals.hideGhost();
      this._sectionVisuals.hideFacePickCursor();
      return;
    }
    const triangles = this._collectCoplanarTriangles(mesh, hit);
    if (triangles.length === 0) {
      this._sectionVisuals.hideGhost();
      this._sectionVisuals.hideFacePickCursor();
      return;
    }
    this._sectionVisuals.showFaceHighlight(triangles);
    // Face-pick kurzor: kroužek + kolmá šipka v bodě hitu. World normála se
    // počítá stejně jako v selection.js — transformDirection maticí meshe.
    if (hit.face && hit.face.normal) {
      mesh.updateMatrixWorld();
      const worldNormal = hit.face.normal.clone()
        .transformDirection(mesh.matrixWorld)
        .normalize();
      this._sectionVisuals.showFacePickCursor(hit.point.clone(), worldNormal);
    } else {
      this._sectionVisuals.hideFacePickCursor();
    }
  }

  hideSectionGhost() {
    if (this._sectionVisuals) {
      this._sectionVisuals.hideGhost();
      this._sectionVisuals.hideFacePickCursor();
    }
  }

  /**
   * Find triangles in mesh that lie on the same plane as the hit triangle.
   * Returns array of [Vector3, Vector3, Vector3] world-space triangles.
   */
  _collectCoplanarTriangles(mesh, hit) {
    const geom = mesh.geometry;
    const positionAttr = geom.attributes.position;
    if (!positionAttr) return [];
    const indexAttr = geom.index;
    const triCount = indexAttr ? indexAttr.count / 3 : positionAttr.count / 3;
    if (!hit.face || !hit.face.normal) return [];

    // For merged models, restrict the coplanar scan to the hovered element's
    // triangle range. Scanning every triangle (120k+ on a single bridge) costs
    // ~50 ms per hover (the preview lags badly and feels like it won't snap)
    // and bleeds the highlight across coplanar triangles of unrelated elements.
    // The element's range from the merge table is small and exact.
    let triStart = 0, triEnd = triCount;
    const mud = mesh.userData;
    if (mud && mud.merged && mud.mergedTable && hit.faceIndex !== null && hit.faceIndex !== undefined) {
      const row = resolveMergedFace(mud.mergedTable, hit.faceIndex);
      if (row) { triStart = row.triStart; triEnd = row.triStart + row.triCount; }
    }

    mesh.updateMatrixWorld();
    const matrix = mesh.matrixWorld;

    // Reference plane: hit.point + hit.face normal (world space, already in hit)
    const refNormal = hit.face.normal.clone().transformDirection(matrix).normalize();
    const refPoint = hit.point.clone();
    const NORMAL_EPS = 0.01;   // dot product threshold (cos ~ 8°)
    const PLANE_EPS_RATIO = 0.001; // plane distance tolerance, fraction of bbox diag

    // Compute bbox diag to scale plane epsilon so it works for both 1m and 100m models
    geom.computeBoundingBox();
    const bb = geom.boundingBox;
    const diag = bb ? Math.hypot(bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z) : 1;
    const planeEps = Math.max(0.001, diag * PLANE_EPS_RATIO);

    const triangles = [];
    const va = new THREE.Vector3(), vb = new THREE.Vector3(), vc = new THREE.Vector3();
    const triNormal = new THREE.Vector3();
    const e1 = new THREE.Vector3(), e2 = new THREE.Vector3();

    for (let t = triStart; t < triEnd; t++) {
      let ia, ib, ic;
      if (indexAttr) {
        ia = indexAttr.getX(t * 3);
        ib = indexAttr.getX(t * 3 + 1);
        ic = indexAttr.getX(t * 3 + 2);
      } else {
        ia = t * 3; ib = t * 3 + 1; ic = t * 3 + 2;
      }
      va.fromBufferAttribute(positionAttr, ia).applyMatrix4(matrix);
      vb.fromBufferAttribute(positionAttr, ib).applyMatrix4(matrix);
      vc.fromBufferAttribute(positionAttr, ic).applyMatrix4(matrix);

      e1.subVectors(vb, va);
      e2.subVectors(vc, va);
      triNormal.crossVectors(e1, e2);
      if (triNormal.lengthSq() < 1e-12) continue;
      triNormal.normalize();

      // Same orientation (allow either direction)?
      const dot = Math.abs(triNormal.dot(refNormal));
      if (dot < 1 - NORMAL_EPS) continue;

      // On same plane? Distance from refPoint along refNormal.
      const dist = Math.abs(refNormal.dot(va.clone().sub(refPoint)));
      if (dist > planeEps) continue;

      triangles.push([va.clone(), vb.clone(), vc.clone()]);
    }
    return triangles;
  }

  // -------------------- Edge outlines --------------------

  /** Toggle the screen-space edges pass on/off. */
  setEdgesVisible(visible) {
    this._edgesVisible = !!visible;
    if (this._edgesPass) this._edgesPass.enabled = this._edgesVisible;
    // Selection-overlay LineSegments (the orange highlight on selected items)
    // stay visible regardless — they're per-mesh and the user explicitly
    // selected them.
  }

  /** Returns current edge visibility. */
  getEdgesVisible() {
    return this._edgesVisible;
  }

  _applyPlanesToAllMeshes(planes) {
    for (const model of this._models.values()) {
      for (const mesh of model.meshes) {
        mesh.material.clippingPlanes = planes;
        mesh.material.clipShadows = planes.length > 0;
        mesh.material.needsUpdate = true;
        // Legacy per-mesh edge outline (lazy) — clip it with the same planes.
        const eo = mesh.userData?.edges;
        if (eo && eo.material) this._setLineClip(eo.material, planes);
      }
      // Feature-edge outlines (Trimble-style topology lines) are separate
      // LineSegments — without clipping they keep floating where the solid
      // has been cut away. Clip them by the same planes so the edges of the
      // removed half disappear with the fill.
      for (const edges of model.featureEdges || []) {
        if (edges && edges.material) this._setLineClip(edges.material, planes);
      }
    }
    // The screen-space edges/SSAO passes render an auxiliary normal buffer.
    // It must clip with the same planes, otherwise removed geometry's normals
    // survive and the edges pass ghosts faint outlines onto what's behind.
    if (this._pipeline && typeof this._pipeline.setClipPlanes === 'function') {
      this._pipeline.setClipPlanes(planes);
    }
  }

  /** Apply clipping planes to a line material, recompiling only on count change. */
  _setLineClip(material, planes) {
    const prev = material.clippingPlanes ? material.clippingPlanes.length : 0;
    material.clippingPlanes = planes;
    if (prev !== planes.length) material.needsUpdate = true;  // (de)activate clip path
  }

  _ensureVisuals() {
    if (!this._sectionVisuals) {
      this._sectionVisuals = new SectionVisuals(this._scene);
    }
  }

  /** Raycast at client coords; returns world-space [x,y,z] of first mesh hit, or null. */
  raycastPoint(clientX, clientY) {
    const hit = selectAt(this._scene, this._camera, this._canvas, clientX, clientY);
    if (!hit || !hit.point) return null;
    return [hit.point.x, hit.point.y, hit.point.z];
  }

  /** Pure math — Euclidean distance. */
  measureDistance(p1, p2) { return distance(p1, p2); }

  /** Pure math — angle at vertex p2 in degrees. */
  measureAngle(p1, p2, p3) { return angle(p1, p2, p3); }

  /** Pure math — polygon area via best-fit plane projection. */
  measureArea(points) { return polygonArea(points); }

  /** Lazy-init MeasureVisuals; returns instance. */
  getMeasureVisuals() {
    if (!this._measureVisuals) {
      this._measureVisuals = new MeasureVisuals(this._scene, this._canvas, this._camera);
    }
    return this._measureVisuals;
  }

  /** Show measure snap-point hover preview at world point. */
  showMeasureSnapPreview(point, type) {
    this.getMeasureVisuals().showSnapPreview(point, type);
  }
  hideMeasureSnapPreview() {
    if (this._measureVisuals) this._measureVisuals.hideSnapPreview();
  }

  /**
   * Přidá měření do registru (engine ho drží jako objekt). Vrací id `ms_<n>`.
   * @param {{ type:'distance'|'edge'|'angle'|'area'|'point', points:number[][], label?:string, modelId?:string }} spec
   * @returns {string}
   */
  addMeasurement(spec) {
    // B1 „Fallback první načtený model": bez modelId by orchestrátor perzistence
    // měření zahodil, proto ho zde doplníme prvním načteným modelem (defense-in-depth).
    if (spec && (spec.modelId === null || spec.modelId === undefined)) {
      spec = { ...spec, modelId: this._models.keys().next().value ?? null };
    }
    // Bod: IFC model-lokální souřadnice se počítají jednou zde — popisek,
    // seznam v panelu i export pak čtou stejnou hodnotu stabilní vůči federaci.
    if (spec && spec.type === 'point' && Array.isArray(spec.points) && spec.points[0]) {
      const local = this.worldToIfcCoords(spec.modelId, spec.points[0]);
      spec = { ...spec, coords: local || [...spec.points[0]] };
    }
    return this._measureRegistry.add(spec);
  }

  /** Vrátí seznam měření (kopie). */
  getMeasurements() { return this._measureRegistry.list(); }

  /** Odebere měření dle id. */
  removeMeasurement(id) { this._measureRegistry.remove(id); }

  /** Odebere všechna měření. */
  clearMeasurements() { this._measureRegistry.clear(); }

  /** Nastaví viditelnost měření. */
  setMeasurementVisible(id, visible) { this._measureRegistry.setVisible(id, visible); }

  /** Aktualizuje měnitelné vlastnosti měření (label). */
  updateMeasurement(id, patch) { this._measureRegistry.update(id, patch); }

  /**
   * Dorovná MeasureVisuals podle registru: přidá chybějící, odebere smazaná,
   * nastaví viditelnost. Volá se z onChange registru.
   */
  _syncMeasureVisuals() {
    const visuals = this.getMeasureVisuals();
    const items = this._measureRegistry.list();
    const currentIds = new Set(items.map(m => m.id));

    // Odeber z visuals ta, která už v registru nejsou.
    for (const id of [...this._syncedMeasureIds]) {
      if (!currentIds.has(id)) {
        visuals.removeMeasurement(id);
        this._syncedMeasureIds.delete(id);
      }
    }

    // Přidej chybějící a nastav viditelnost všech.
    for (const m of items) {
      if (!this._syncedMeasureIds.has(m.id)) {
        visuals.addMeasurement(m.id, m.type, m.points, m.value, m.coords);
        this._syncedMeasureIds.add(m.id);
      }
      visuals.setMeasurementVisible(m.id, m.visible);
    }
  }

  /** No-op-safe emise změny stavu (callback dodá pozdější task). */
  _emitStateChange() { this._stateChangeCb?.(); }

  /**
   * Převod světového bodu do model-lokálních souřadnic modelu (inverze
   * matrixWorld jeho skupiny). Model-lokální souřadnice jsou stabilní vůči
   * re-federaci — když se model přesune (změna group.position / georef),
   * uložený bod ho následuje. Persistence měření to používá k uložení bodů
   * tak, aby přežily opětovnou federaci.
   *
   * @param {string} modelId
   * @param {[number,number,number]} worldPoint
   * @returns {[number,number,number]|null}
   */
  worldToModelLocal(modelId, worldPoint) {
    const m = this._models.get(modelId);
    if (!m || !m.group) return null;
    // matrixWorld může být zastaralá (addModel/federace mění matrix, ale
    // matrixWorld se aktualizuje až při renderu) — vynuť čerstvý průchod.
    m.group.updateMatrixWorld(true);
    const inv = m.group.matrixWorld.clone().invert();
    return transformPointByMatrix(worldPoint, inv.elements);
  }

  /**
   * Světový bod → IFC souřadnice modelu (metry, rám IFC souboru).
   * Po viewer-page bake (world = Rot(−π/2)·ifc − anchor) jsou grupy identity
   * a worldToModelLocal vrací scene-local hodnoty — skutečné IFC souřadnice
   * dává inverze bake s kotvou. Bez kotvy (nebakovaný režim) padá na
   * worldToModelLocal (grupa nese rotaci/scale/posun sama).
   * @param {string} modelId
   * @param {[number,number,number]} worldPoint
   * @returns {[number,number,number]|null}
   */
  worldToIfcCoords(modelId, worldPoint) {
    const viaAnchor = worldToIfcFrame(worldPoint, this._federationAnchor);
    if (viaAnchor) return viaAnchor;
    return this.worldToModelLocal(modelId, worldPoint);
  }

  /**
   * Převod model-lokálního bodu zpět do světových souřadnic (aplikace
   * matrixWorld skupiny modelu).
   *
   * @param {string} modelId
   * @param {[number,number,number]} localPoint
   * @returns {[number,number,number]|null}
   */
  modelLocalToWorld(modelId, localPoint) {
    const m = this._models.get(modelId);
    if (!m || !m.group) return null;
    m.group.updateMatrixWorld(true);
    return transformPointByMatrix(localPoint, m.group.matrixWorld.elements);
  }

  /**
   * Směrová varianta (normály / osy) — pouze rotace, bez translace, výsledek
   * normalizován. Použije se pro uložení normál řezných rovin model-lokálně.
   *
   * @param {string} modelId
   * @param {[number,number,number]} worldDir
   * @returns {[number,number,number]|null}
   */
  worldToModelLocalDir(modelId, worldDir) {
    const m = this._models.get(modelId);
    if (!m || !m.group) return null;
    m.group.updateMatrixWorld(true);
    const q = m.group.getWorldQuaternion(new THREE.Quaternion()).invert();
    const v = new THREE.Vector3(worldDir[0], worldDir[1], worldDir[2]).applyQuaternion(q);
    if (v.lengthSq() > 0) v.normalize();
    return [v.x, v.y, v.z];
  }

  /**
   * Model-lokální směr → světový (jen rotace, normalizováno).
   *
   * @param {string} modelId
   * @param {[number,number,number]} localDir
   * @returns {[number,number,number]|null}
   */
  modelLocalToWorldDir(modelId, localDir) {
    const m = this._models.get(modelId);
    if (!m || !m.group) return null;
    m.group.updateMatrixWorld(true);
    const q = m.group.getWorldQuaternion(new THREE.Quaternion());
    const v = new THREE.Vector3(localDir[0], localDir[1], localDir[2]).applyQuaternion(q);
    if (v.lengthSq() > 0) v.normalize();
    return [v.x, v.y, v.z];
  }

  /**
   * Ulož obsahový hash modelu (identifikace verze geometrie/parsingu) do
   * metadat záznamu modelu. Persistence ho páruje s uloženými měřeními.
   */
  setModelContentHash(modelId, hash) {
    const m = this._models.get(modelId);
    if (m) m.contentHash = hash;
  }

  /** @returns {string|null} obsahový hash modelu, nebo null. */
  getModelContentHash(modelId) {
    const m = this._models.get(modelId);
    return (m && typeof m.contentHash === 'string') ? m.contentHash : null;
  }

  /**
   * Find the nearest vertex (in screen space) of the hovered mesh within
   * `thresholdPx` of the cursor. Returns world-space [x,y,z] or null.
   * Used for snap-to-vertex during measure.
   */
  snapToVertex(clientX, clientY, thresholdPx = 18) {
    const hits = this._raycastFull(clientX, clientY);
    if (hits.length === 0) return null;
    const { mesh } = hits[0];
    const geom = mesh.geometry;
    const positionAttr = geom.attributes.position;
    if (!positionAttr) return null;

    mesh.updateMatrixWorld();
    const matrix = mesh.matrixWorld;
    const rect = this._canvas.getBoundingClientRect();
    const w = rect.width, h = rect.height;
    const camera = this._camera;
    const v = new THREE.Vector3();
    let bestDist2 = thresholdPx * thresholdPx;
    let bestPoint = null;

    for (let i = 0; i < positionAttr.count; i++) {
      v.fromBufferAttribute(positionAttr, i).applyMatrix4(matrix);
      const proj = v.clone().project(camera);
      const sx = (proj.x * 0.5 + 0.5) * w + rect.left;
      const sy = (-proj.y * 0.5 + 0.5) * h + rect.top;
      const dx = sx - clientX;
      const dy = sy - clientY;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestDist2) {
        bestDist2 = d2;
        bestPoint = [v.x, v.y, v.z];
      }
    }
    return bestPoint;
  }

  /**
   * Phase 6.6.1 — Multi-type snap (vertex / midpoint / center / edge /
   * perpendicular / intersection). Returns null if no snap within threshold.
   *
   * @param {number} clientX
   * @param {number} clientY
   * @param {{
   *   enabled?: Array<'vertex'|'midpoint'|'center'|'edge'|'perpendicular'|'intersection'>,
   *   thresholdPx?: number,
   *   lastPoint?: [number, number, number],   // for perpendicular
   * }} opts
   * @returns {{ point: [number, number, number], type: string, distancePx: number } | null}
   */
  snapAt(clientX, clientY, opts = {}) {
    const enabled = new Set(opts.enabled || ['vertex', 'midpoint', 'center', 'edge']);
    const thresholdPx = opts.thresholdPx ?? 18;
    const hits = this._raycastFull(clientX, clientY);
    if (hits.length === 0) return null;
    const { hit, mesh } = hits[0];

    mesh.updateMatrixWorld();
    const matrix = mesh.matrixWorld;
    const rect = this._canvas.getBoundingClientRect();
    const w = rect.width, h = rect.height;
    const camera = this._camera;

    const projectToScreen = (p) => {
      const proj = p.clone().project(camera);
      return {
        x: (proj.x * 0.5 + 0.5) * w + rect.left,
        y: (-proj.y * 0.5 + 0.5) * h + rect.top,
      };
    };
    const screenDist2 = (p) => {
      const s = projectToScreen(p);
      const dx = s.x - clientX, dy = s.y - clientY;
      return dx * dx + dy * dy;
    };

    // Priority order — earlier types win ties
    const PRIORITY = ['vertex', 'intersection', 'midpoint', 'center', 'perpendicular', 'edge'];
    const candidates = []; // { point, type, dist2 }

    // Snap candidate sources. Merged models snap against the ELEMENT under
    // the cursor only — projecting the whole merged buffer (10^5–10^6
    // points) per mouse move would freeze measuring, and per-element ranges
    // are exactly what the user aims at. Legacy meshes keep whole-mesh
    // iteration (they ARE one element).
    const ud = mesh.userData || {};
    let vertexRanges = [];   // { attr, start, count, matrix }
    let segmentSources = []; // { attr, start, count, matrix } — consecutive point pairs
    if (ud.merged && ud.mergedTable) {
      const row = resolveMergedFace(ud.mergedTable, hit.faceIndex);
      const m = this._models.get(ud.modelId);
      if (row && m) {
        const posAttr = mesh.geometry.attributes.position;
        if (posAttr) {
          vertexRanges = m.mergedTable
            .filter(r => r.expressId === row.expressId)
            .map(r => ({ attr: posAttr, start: r.vertStart, count: r.vertCount, matrix }));
        }
        const lines = m.featureEdges && m.featureEdges[0];
        if (lines && m.mergedEdgesTable) {
          lines.updateMatrixWorld();
          const eAttr = lines.geometry.attributes.position;
          segmentSources = m.mergedEdgesTable
            .filter(r => r.expressId === row.expressId)
            .map(r => ({ attr: eAttr, start: r.vertStart, count: r.vertCount, matrix: lines.matrixWorld }));
        }
      }
    } else {
      const posAttr = mesh.geometry.attributes.position;
      if (posAttr) vertexRanges = [{ attr: posAttr, start: 0, count: posAttr.count, matrix }];
      // Lazy-build EdgesGeometry on demand (snap may be the first consumer
      // for a given mesh). The buffer is mesh-local — apply matrixWorld.
      const edgeGeom = this._lazyEdgeGeometry(mesh);
      if (edgeGeom && edgeGeom.attributes?.position) {
        segmentSources = [{
          attr: edgeGeom.attributes.position,
          start: 0,
          count: edgeGeom.attributes.position.count,
          matrix,
        }];
      }
    }

    // Vertex candidates
    if (enabled.has('vertex')) {
      const v = new THREE.Vector3();
      for (const range of vertexRanges) {
        for (let i = range.start; i < range.start + range.count; i++) {
          v.fromBufferAttribute(range.attr, i).applyMatrix4(range.matrix);
          const d2 = screenDist2(v);
          if (d2 < thresholdPx * thresholdPx) {
            candidates.push({ point: [v.x, v.y, v.z], type: 'vertex', dist2: d2 });
          }
        }
      }
    }

    // Edge / midpoint / perpendicular / nearest-on-edge candidates
    if (segmentSources.length > 0) {
      const a = new THREE.Vector3();
      const b = new THREE.Vector3();

      // For perpendicular: precompute lastPoint as Vector3
      const lp = opts.lastPoint ? new THREE.Vector3(...opts.lastPoint) : null;

      // Collect screen-space segments for intersection check (only if needed)
      const segs = (enabled.has('intersection')) ? [] : null;

      for (const src of segmentSources) {
      for (let i = src.start; i + 1 < src.start + src.count; i += 2) {
        a.fromBufferAttribute(src.attr, i).applyMatrix4(src.matrix);
        b.fromBufferAttribute(src.attr, i + 1).applyMatrix4(src.matrix);

        if (enabled.has('midpoint')) {
          const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
          const d2 = screenDist2(mid);
          if (d2 < thresholdPx * thresholdPx) {
            candidates.push({ point: [mid.x, mid.y, mid.z], type: 'midpoint', dist2: d2 });
          }
        }

        if (enabled.has('edge')) {
          // Closest point on segment to the cursor in 3D using ray.distanceToSegment
          const ndcX = ((clientX - rect.left) / w) * 2 - 1;
          const ndcY = -((clientY - rect.top) / h) * 2 + 1;
          const ray = new THREE.Raycaster();
          ray.setFromCamera({ x: ndcX, y: ndcY }, camera);
          const closest = new THREE.Vector3();
          ray.ray.distanceSqToSegment(a, b, null, closest);
          const d2 = screenDist2(closest);
          if (d2 < thresholdPx * thresholdPx) {
            candidates.push({ point: [closest.x, closest.y, closest.z], type: 'edge', dist2: d2 });
          }
        }

        if (enabled.has('perpendicular') && lp) {
          // Foot of perpendicular from lp onto segment ab
          const ab = new THREE.Vector3().subVectors(b, a);
          const t = Math.max(0, Math.min(1, new THREE.Vector3().subVectors(lp, a).dot(ab) / ab.lengthSq()));
          const foot = new THREE.Vector3().copy(ab).multiplyScalar(t).add(a);
          const d2 = screenDist2(foot);
          if (d2 < thresholdPx * thresholdPx) {
            candidates.push({ point: [foot.x, foot.y, foot.z], type: 'perpendicular', dist2: d2 });
          }
        }

        if (segs) {
          const sa = projectToScreen(a);
          const sb = projectToScreen(b);
          segs.push({ a3: a.clone(), b3: b.clone(), sa, sb });
        }
      }
      }

      // Intersection: only segments whose screen extent passes near the cursor
      if (segs && segs.length > 1) {
        const near = segs.filter(s => {
          const cx = (s.sa.x + s.sb.x) * 0.5;
          const cy = (s.sa.y + s.sb.y) * 0.5;
          const dx = cx - clientX, dy = cy - clientY;
          return dx * dx + dy * dy < (thresholdPx * 4) * (thresholdPx * 4);
        });
        for (let i = 0; i < near.length; i++) {
          for (let j = i + 1; j < near.length; j++) {
            const isect = _intersectSegmentsScreen(near[i].sa, near[i].sb, near[j].sa, near[j].sb);
            if (!isect) continue;
            const dx = isect.x - clientX, dy = isect.y - clientY;
            const d2 = dx * dx + dy * dy;
            if (d2 >= thresholdPx * thresholdPx) continue;
            // Lift screen-intersection back into 3D using midpoint between two
            // segments' closest 3D points (approximation — works for actual
            // intersections, ~ok for near-misses).
            const mid3 = _segmentSegmentClosestMidpoint(near[i].a3, near[i].b3, near[j].a3, near[j].b3);
            if (!mid3) continue;
            candidates.push({ point: [mid3.x, mid3.y, mid3.z], type: 'intersection', dist2: d2 });
          }
        }
      }
    }

    // Center candidate: centroid of coplanar triangles around the hit
    if (enabled.has('center')) {
      const tris = this._collectCoplanarTriangles(mesh, hit);
      if (tris.length > 0) {
        let cx = 0, cy = 0, cz = 0, n = 0;
        for (const [a, b, c] of tris) {
          cx += (a.x + b.x + c.x);
          cy += (a.y + b.y + c.y);
          cz += (a.z + b.z + c.z);
          n += 3;
        }
        if (n > 0) {
          const center = new THREE.Vector3(cx / n, cy / n, cz / n);
          const d2 = screenDist2(center);
          if (d2 < thresholdPx * thresholdPx) {
            candidates.push({ point: [center.x, center.y, center.z], type: 'center', dist2: d2 });
          }
        }
      }
    }

    if (candidates.length === 0) return null;

    // Pick by priority first, then closest within type
    candidates.sort((a, b) => {
      const pa = PRIORITY.indexOf(a.type);
      const pb = PRIORITY.indexOf(b.type);
      if (pa !== pb) return pa - pb;
      return a.dist2 - b.dist2;
    });
    const best = candidates[0];
    return { point: best.point, type: best.type, distancePx: Math.sqrt(best.dist2) };
  }

  /**
   * Compute total area of a face hit at client coords — collects coplanar
   * triangles from the mesh and sums triangle areas.
   * Returns { area, triangles } or null if no hit.
   */
  measureFaceAreaAtClient(clientX, clientY) {
    const hits = this._raycastFull(clientX, clientY);
    if (hits.length === 0) return null;
    const { hit, mesh } = hits[0];
    const triangles = this._collectCoplanarTriangles(mesh, hit);
    if (triangles.length === 0) return null;
    let area = 0;
    const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), cross = new THREE.Vector3();
    for (const [a, b, c] of triangles) {
      e1.subVectors(b, a);
      e2.subVectors(c, a);
      cross.crossVectors(e1, e2);
      area += cross.length() * 0.5;
    }
    return { area, triangles };
  }

  /**
   * Event emitter API.
   * @param {string} event
   * @param {Function} callback
   */
  on(event, callback) {
    let set = this._listeners.get(event);
    if (!set) {
      set = new Set();
      this._listeners.set(event, set);
    }
    set.add(callback);
  }

  /** Remove a listener. */
  off(event, callback) {
    const set = this._listeners.get(event);
    if (set) set.delete(callback);
  }

  /** Internal: dispatch event to all listeners. */
  _emit(event, payload) {
    const set = this._listeners.get(event);
    if (!set) return;
    for (const cb of set) {
      try { cb(payload); } catch (err) { console.error(`listener for ${event} threw:`, err); }
    }
  }

  /** Internal: find a mesh by (modelId, expressId). Returns null if missing. */
  _findMesh(modelId, expressId) {
    const m = this._models.get(modelId);
    if (!m) return null;
    return m.meshes.find(mesh => mesh.userData.expressId === expressId) || null;
  }

  /**
   * Move camera to fit a single entity's bbox in view.
   * No animation — snaps. (Smoothing in Phase 6+.)
   *
   * @param {string} modelId
   * @param {number} expressId
   */
  focusEntity(modelId, expressId) {
    this.focusEntities([{ modelId, expressId }]);
  }

  /** Aim the camera at all given elements together. */
  focusEntities(items) {
    const box = selectionBox(this._models, items);
    if (!box) return;

    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 0.001);  // guard against zero-size
    const distance = this._fitDistance(maxDim, 2.0);  // 2× padding (more space around target)

    // Keep the user's current viewing direction — only re-target and dolly so
    // the entity fills the view. Snapping to a fixed diagonal disorients
    // whoever is inspecting the model from a deliberate angle.
    let direction = this._camera.position.clone().sub(this._controls.target);
    if (direction.lengthSq() < 1e-12) direction.set(1, 1, 1);
    direction.normalize();
    this._camera.position.copy(center).add(direction.multiplyScalar(distance));
    this._camera.lookAt(center);
    this._controls.target.copy(center);
    this._controls.update();
  }

  /**
   * Apply a translation offset to a model's THREE.Group.
   * Used by federation logic to align/separate models in scene.
   *
   * @param {string} modelId
   * @param {[number, number, number]} offset
   */
  applyFederationOffset(modelId, offset) {
    const m = this._models.get(modelId);
    if (!m) return;
    m.group.position.set(offset[0], offset[1], offset[2]);
  }

  // -------------------- Screenshot (Phase 6.5.2) --------------------

  takeScreenshot(opts) {
    return captureCanvas(this, opts || {});
  }

  /** Phase 6.7 — clash detection. */
  detectClashes(opts) {
    return _detectClashes(this, opts);
  }

  // -------------------- Alignments (Phase 6.8.2) --------------------

  _ensureAlignmentVisuals() {
    if (!this._alignmentVisuals) this._alignmentVisuals = new AlignmentVisuals(this);
  }

  /**
   * Federation anchor (viewer-page bake): modely jsou po bake v scene-local
   * framu (world = Rot(-π/2)·ifc − anchor). Osy a staniční nástroje musí
   * aplikovat tentýž posun, jinak leží na surových IFC souřadnicích mimo model.
   * @param {[number,number,number]|null} anchor — world souřadnice kotvy, null = bez posunu
   */
  setFederationAnchor(anchor) {
    this._federationAnchor = (Array.isArray(anchor) && anchor.length === 3) ? [...anchor] : null;
    if (this._alignmentVisuals) this._alignmentVisuals.applyAnchor();
  }

  /** [ax, ay, az] kotvy nebo nuly. */
  _anchorOrZero() {
    return this._federationAnchor || [0, 0, 0];
  }

  /**
   * Load LandXML text → { ids, warnings, meta }.
   * `ids` je pole id os (jedno na každý <Alignment>); `warnings` a `meta`
   * pochází z parseru (Task 2).
   * @param {string} xmlText
   * @param {{ swapXY?: boolean, chordTol?: number }} [opts]
   * @returns {{ ids: string[], warnings: string[], meta: object }}
   */
  loadAlignment(xmlText, opts = {}) {
    const parsed = parseLandXmlAlignments(xmlText, opts);
    this._ensureAlignmentVisuals();
    const ids = [];
    for (const a of parsed.alignments) {
      const id = `align_${++this._alignmentIdCounter}`;
      const sampled = sampleAlignment(a, opts);
      this._alignments.set(id, { meta: a, sampled });
      this._alignmentVisuals.add(id, sampled);
      ids.push(id);
    }
    return { ids, warnings: parsed.warnings, meta: parsed.meta };
  }

  /**
   * Posune osu o [dx,dy,dz] v alignment framu (IFC souřadnice) a překreslí
   * vizuály. Používá engine při usazování LandXML v mapových souřadnicích
   * do lokálního framu georeferencovaného modelu.
   */
  shiftAlignment(alignmentId, delta) {
    const a = this._alignments.get(alignmentId);
    if (!a || !Array.isArray(delta)) return false;
    const [dx, dy, dz] = delta;
    for (const p of a.sampled.points) { p[0] += dx; p[1] += dy; p[2] += dz; }
    this._ensureAlignmentVisuals();
    this._alignmentVisuals.add(alignmentId, a.sampled);
    return true;
  }

  /** @returns {Array<{id, name, length, staStart, staEnd, elementCount, hasProfile}>} */
  getAlignments() {
    const out = [];
    for (const [id, a] of this._alignments) {
      const { min, max } = stationRange(a.sampled);
      out.push({
        id,
        name: a.meta.name,
        length: a.meta.length,
        staStart: min,
        staEnd: max,
        elementCount: a.meta.elements.length,
        hasProfile: !!a.meta.verticalProfile,
      });
    }
    return out;
  }

  /** Returns full polyline points for an alignment (IFC axes, Z-up; see alignmentToScene). */
  getAlignmentPolyline(alignmentId) {
    const a = this._alignments.get(alignmentId);
    return a ? a.sampled.points.map(p => [...p]) : [];
  }

  /**
   * Phase 6.11 — Add a pre-parsed IFC alignment to the registry.
   * Engine layer parses the IFC entities (it has entityIndex) and passes
   * the parsed alignment object here.
   */
  addParsedAlignment(parsedAlignment, opts = {}) {
    if (!parsedAlignment || (!parsedAlignment.elements?.length && !parsedAlignment.presampled?.points?.length)) return null;
    const sampled = sampleAlignment(parsedAlignment, opts);
    this._ensureAlignmentVisuals();
    const id = `align_ifc_${++this._alignmentIdCounter}`;
    this._alignments.set(id, { meta: parsedAlignment, sampled });
    this._alignmentVisuals.add(id, sampled);
    return id;
  }

  // -------------------- Basemap (Phase 6.15) --------------------

  _ensureBasemap() {
    if (!this._basemap) this._basemap = new BasemapVisuals(this);
    return this._basemap;
  }

  async showBasemap(opts) {
    const bm = this._ensureBasemap();
    return bm.show(opts);
  }

  setBasemapOpacity(opacity) {
    if (this._basemap) this._basemap.setOpacity(opacity);
  }

  setBasemapVisible(visible) {
    if (this._basemap) this._basemap.setVisible(visible);
  }

  clearBasemap() {
    if (this._basemap) this._basemap.clear();
  }

  getBasemapState() {
    return this._basemap ? this._basemap.getState() : { provider: null, opacity: 0, tileCount: 0, visible: false };
  }

  static getBasemapProviders() {
    return _getProviders();
  }

  // -------------------- Terrain (Phase 6.15.2) --------------------

  _ensureTerrain() {
    if (!this._terrain) this._terrain = new TerrainVisuals(this);
    return this._terrain;
  }

  showTerrain(terrainData, opts) {
    const t = this._ensureTerrain();
    t.show(terrainData, opts);
  }

  setTerrainOpacity(opacity) { if (this._terrain) this._terrain.setOpacity(opacity); }
  setTerrainWireframe(show) { if (this._terrain) this._terrain.setWireframe(show); }
  setTerrainVisible(visible) { if (this._terrain) this._terrain.setVisible(visible); }
  clearTerrain() { if (this._terrain) this._terrain.clear(); }

  getTerrainData() { return this._terrain ? this._terrain.getTerrainData() : null; }
  getTerrainState() { return this._terrain ? this._terrain.getState() : { visible: false }; }

  /**
   * Phase 6.8.4 — Create a free-form alignment from a list of clicked world
   * points. Useful when the user wants to take sections along an arbitrary
   * curve (e.g. existing utility line, drainage path) without LandXML.
   *
   * @param {Array<[x,y,z]>} worldPoints — clicked points in Three.js world coords
   * @param {{
   *   name?: string,
   *   interpolation?: 'linear'|'catmull-rom',
   * }} opts
   * @returns {string|null} alignment id, null on failure
   */
  createFreeCurveFromPoints(worldPoints, opts = {}) {
    if (!Array.isArray(worldPoints) || worldPoints.length < 2) return null;

    // World (Three.js Y-up) → alignment frame (IFC Z-up): p_align = R⁻¹·(p + anchor)
    // → (x, y, z) → (x+ax, -(z+az), y+ay). Alignment-visuals pak aplikuje
    // rotaci -π/2 + posun o -anchor → zpět na world. Stations zachované.
    const [ax, ay, az] = this._anchorOrZero();
    const alignFrame = worldPoints.map(p => [p[0] + ax, -(p[2] + az), p[1] + ay]);

    const interpolation = opts.interpolation || 'linear';
    let positions;
    if (interpolation === 'catmull-rom' && alignFrame.length >= 4) {
      const v3s = alignFrame.map(p => new THREE.Vector3(p[0], p[1], p[2]));
      const curve = new THREE.CatmullRomCurve3(v3s, false, 'catmullrom', 0.5);
      const N = 50 * (alignFrame.length - 1);
      const pts = curve.getPoints(N);
      positions = pts.map(p => [p.x, p.y, p.z]);
    } else {
      // Linear: keep input points as-is
      positions = alignFrame.map(p => [...p]);
    }

    // Compute stations + tangents
    const stations = [0];
    for (let i = 1; i < positions.length; i++) {
      stations.push(stations[i - 1] + Math.hypot(
        positions[i][0] - positions[i - 1][0],
        positions[i][1] - positions[i - 1][1],
        positions[i][2] - positions[i - 1][2],
      ));
    }
    const tangents = [];
    for (let i = 0; i < positions.length; i++) {
      let dx, dy, dz;
      if (i === 0) {
        dx = positions[1][0] - positions[0][0];
        dy = positions[1][1] - positions[0][1];
        dz = positions[1][2] - positions[0][2];
      } else if (i === positions.length - 1) {
        dx = positions[i][0] - positions[i - 1][0];
        dy = positions[i][1] - positions[i - 1][1];
        dz = positions[i][2] - positions[i - 1][2];
      } else {
        dx = (positions[i + 1][0] - positions[i - 1][0]) / 2;
        dy = (positions[i + 1][1] - positions[i - 1][1]) / 2;
        dz = (positions[i + 1][2] - positions[i - 1][2]) / 2;
      }
      const len = Math.hypot(dx, dy, dz) || 1;
      tangents.push([dx / len, dy / len, dz / len]);
    }

    const sampled = { points: positions, stations, tangents, elementIndex: positions.map(() => 0) };
    const length = stations[stations.length - 1] || 0;
    const meta = {
      name: opts.name || `Volná křivka ${this._alignmentIdCounter + 1}`,
      length,
      staStart: 0,
      elements: [{
        type: 'free',
        interpolation,
        controlPoints: alignFrame,
        startStation: 0,
        endStation: length,
        length,
      }],
    };

    this._ensureAlignmentVisuals();
    const id = `align_free_${++this._alignmentIdCounter}`;
    this._alignments.set(id, { meta, sampled });
    this._alignmentVisuals.add(id, sampled);
    return id;
  }

  /**
   * Create a section plane perpendicular to an alignment at a given station.
   *
   * @param {string} alignmentId
   * @param {number} station — linear distance along alignment
   * @param {'plan'|'3d'|'longitudinal'} perpType
   *   plan         — vertical plane perpendicular to horizontal projection
   *                  of tangent (classic cross-section, ⟂ k půdorysu)
   *   3d           — true 3D perpendicular (includes vertical slope)
   *   longitudinal — vertical plane CONTAINING the alignment (podélný řez)
   * @returns {string|null} section plane id, or null if alignment/station bad
   */
  createSectionAtStation(alignmentId, station, perpType = 'plan') {
    const a = this._alignments.get(alignmentId);
    if (!a) return null;
    const sp = pointAtStation(a.sampled, station);
    if (!sp) return null;

    // Alignment frame (X=East, Y=North, Z=Elev) → world frame after the
    // -π/2 X rotation applied by alignment-visuals (matches IFC model group)
    // + federation anchor (bake): alignment (x, y, z) → world (x, z, -y) − anchor
    const worldPoint = alignmentToScene(sp.point, this._anchorOrZero());
    const worldTangent = alignmentToScene(sp.tangent);

    let normal;
    if (perpType === '3d') {
      const len = Math.hypot(worldTangent[0], worldTangent[1], worldTangent[2]);
      normal = len > 1e-9 ? worldTangent.map(c => c / len) : [1, 0, 0];
    } else if (perpType === 'longitudinal') {
      // Plane contains tangent + world up; normal = cross(tangent, up).
      // up = (0, 1, 0). cross(t, up) = (-t.z, 0, t.x) but we want a horizontal
      // perpendicular to tangent — verified for east-going alignment yields
      // (0, 0, 1) → which is alignment-north direction in world.
      const [a, _b, c] = worldTangent;
      const len = Math.hypot(c, a);
      normal = len > 1e-9 ? [-c / len, 0, a / len] : [0, 0, 1];
    } else {
      // 'plan' — horizontal projection of tangent (drop world Y component)
      const [a, _b, c] = worldTangent;
      const len = Math.hypot(a, c);
      normal = len > 1e-9 ? [a / len, 0, c / len] : [1, 0, 0];
    }

    return this.addSectionPlane(worldPoint, normal);
  }

  _ensureStationSectionVisuals() {
    if (!this._stationSectionVisuals) {
      this._stationSectionVisuals = new StationSectionVisuals(this._scene);
    }
  }

  /**
   * Vytvoří (nahradí) staniční řezy dané osy — JEN vizuální markery, žádné
   * ořezové roviny. Pro každé staničení spočítá world point/normal/hAxis podle
   * 'plan' matematiky z createSectionAtStation (svislá rovina kolmá na půdorysnou
   * tečnu). Vrací pole items, nebo null, když osa není známá.
   *
   * @param {string} alignmentId
   * @param {{ stations:number[], width:number, height:number }} opts
   * @returns {Array<{station:number, point:number[], normal:number[], hAxis:number[]}>|null}
   */
  createStationSections(alignmentId, { stations, width, height } = {}) {
    const a = this._alignments.get(alignmentId);
    if (!a) return null;
    const items = [];
    const anchor = this._anchorOrZero();
    for (const station of stations || []) {
      const sp = pointAtStation(a.sampled, station);
      if (!sp) continue;
      // alignment (x, y, z) → world (x, z, -y) − anchor — shodně s createSectionAtStation
      const worldPoint = alignmentToScene(sp.point, anchor);
      const worldTangent = alignmentToScene(sp.tangent);
      // 'plan' normála: půdorysná projekce tečny (zahození world Y)
      const [ta, _tb, tc] = worldTangent;
      const len = Math.hypot(ta, tc);
      const normal = len > 1e-9 ? [ta / len, 0, tc / len] : [1, 0, 0];
      // hAxis = up × n = [n[2], 0, -n[0]] — vodorovná osa v rovině řezu (jednotková)
      const hAxis = [normal[2], 0, -normal[0]];
      items.push({ station, point: worldPoint, normal, hAxis });
    }
    this._stationSections.set(alignmentId, { width, height, items });
    this._ensureStationSectionVisuals();
    this._stationSectionVisuals.set(alignmentId, items, { width, height });
    return items;
  }

  /** Vrací { width, height, items } pro danou osu, nebo null. Items jsou obranně zkopírované. */
  getStationSections(alignmentId) {
    const entry = this._stationSections.get(alignmentId);
    if (!entry) return null;
    return {
      width: entry.width,
      height: entry.height,
      items: entry.items.map(it => ({
        station: it.station,
        point: [...it.point],
        normal: [...it.normal],
        hAxis: [...it.hAxis],
      })),
    };
  }

  /** Smaže staniční řezy dané osy; bez argumentu smaže všechny. */
  clearStationSections(alignmentId) {
    if (alignmentId === undefined || alignmentId === null) {
      this._stationSections.clear();
      if (this._stationSectionVisuals) this._stationSectionVisuals.clear();
      return;
    }
    this._stationSections.delete(alignmentId);
    if (this._stationSectionVisuals) this._stationSectionVisuals.remove(alignmentId);
  }

  setStationSectionsVisible(alignmentId, visible) {
    if (this._stationSectionVisuals) this._stationSectionVisuals.setVisible(alignmentId, visible);
  }

  /** Returns {point, tangent} at a given station, or null if alignment unknown. */
  getAlignmentPointAtStation(alignmentId, station) {
    const a = this._alignments.get(alignmentId);
    if (!a) return null;
    const pt = pointAtStation(a.sampled, station);
    if (!pt) return null;
    if (this._alignmentVisuals) this._alignmentVisuals.setActiveStation(alignmentId, station);
    return pt;
  }

  setAlignmentVisible(alignmentId, visible) {
    if (this._alignmentVisuals) this._alignmentVisuals.setVisible(alignmentId, visible);
  }

  removeAlignment(alignmentId) {
    this._alignments.delete(alignmentId);
    if (this._alignmentVisuals) this._alignmentVisuals.remove(alignmentId);
    this.clearStationSections(alignmentId);
  }

  clearAlignments() {
    this._alignments.clear();
    if (this._alignmentVisuals) this._alignmentVisuals.clear();
    this.clearStationSections();
  }

  /**
   * Phase 6.8.1 — Compute section curves for a plane (by id or full spec).
   * Returns per-entity loops that can be exported to DXF.
   */
  computeSectionCurves(planeIdOrSpec) {
    let spec;
    if (typeof planeIdOrSpec === 'string') {
      const e = this._sectionPlanesList.find(p => p.id === planeIdOrSpec);
      if (!e) return [];
      spec = { plane: e.plane };
    } else {
      spec = planeIdOrSpec;
    }
    return _computeSectionCurves(this, spec);
  }

  takeViewportScreenshot(opts) {
    const container = this._canvas.parentElement || this._canvas;
    return captureViewport(container, opts || {});
  }

  // -------------------- Walk mode (Phase 6.5.1) --------------------

  startWalk(point, opts) {
    if (!this._walkMode) this._walkMode = new WalkMode(this);
    this._walkMode.start(point, opts);
  }

  walkPress(direction, down) {
    this._walkMode?.press(direction, down);
  }

  stopWalk() {
    if (this._walkMode) this._walkMode.stop();
  }

  isWalking() {
    return !!this._walkMode?.isActive();
  }

  // -------------------- Pins of issues --------------------

  /** @param {{ id: string, point: [number,number,number], color: number, label: string }} pin */
  addPin(pin) {
    if (!this._pinVisuals) this._pinVisuals = new PinVisuals(this._scene);
    this._pinVisuals.addPin(pin);
  }

  clearPins() {
    this._pinVisuals?.clear();
  }

  pinAt(clientX, clientY) {
    return this._pinVisuals?.pinAt(this._camera, this._canvas, clientX, clientY) ?? null;
  }

  // -------------------- Computed quantities (Phase 6.3.2) --------------------

  /**
   * Compute geometric quantities (volume, surfaceArea, bbox dims, triangleCount)
   * from an entity's mesh geometry. Aggregates across all meshes if entity has
   * multiple representations.
   *
   * Volume uses signed-tetrahedron formula — only correct for closed manifold
   * meshes. Open meshes give an approximate / signed result.
   *
   * @param {string} modelId
   * @param {number} expressId
   * @returns {{volume, surfaceArea, bboxWidth, bboxHeight, bboxDepth, triangleCount} | null}
   */
  computeMeshQuantities(modelId, expressId) {
    const m = this._models.get(modelId);
    if (!m) return null;
    const meshes = m.meshes.filter(mesh =>
      mesh.userData.modelId === modelId && mesh.userData.expressId === expressId);
    if (meshes.length === 0) return null;

    let volume = 0;
    let surfaceArea = 0;
    let triangleCount = 0;
    const bbox = new THREE.Box3();

    for (const mesh of meshes) {
      const geom = mesh.geometry;
      if (!geom) continue;
      const pos = geom.attributes.position;
      if (!pos) continue;
      const idx = geom.index;
      const triCount = idx ? idx.count / 3 : pos.count / 3;
      triangleCount += triCount;

      // Bbox in world coords (mesh has matrixWorld from group rotation + transforms)
      mesh.updateMatrixWorld(true);
      const meshBox = new THREE.Box3().setFromBufferAttribute(pos);
      meshBox.applyMatrix4(mesh.matrixWorld);
      bbox.union(meshBox);

      // Volume + surface area in LOCAL coords (model units, pre-rotation).
      // Group rotation is rigid (no scale), so volume/area are preserved.
      const a = new THREE.Vector3();
      const b = new THREE.Vector3();
      const c = new THREE.Vector3();
      const ab = new THREE.Vector3();
      const ac = new THREE.Vector3();
      const cross = new THREE.Vector3();

      for (let t = 0; t < triCount; t++) {
        const i0 = idx ? idx.getX(t * 3)     : t * 3;
        const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
        const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
        a.fromBufferAttribute(pos, i0);
        b.fromBufferAttribute(pos, i1);
        c.fromBufferAttribute(pos, i2);
        // Volume: signed tetra (origin, a, b, c) = (a · (b × c)) / 6
        ab.copy(b).sub(a);
        ac.copy(c).sub(a);
        cross.crossVectors(ab, ac);
        surfaceArea += cross.length() * 0.5;
        // Signed tetra vol from origin: a · (b × c) / 6
        // Use position vectors directly for signed volume sum.
        const v = a.x * (b.y * c.z - b.z * c.y)
                + a.y * (b.z * c.x - b.x * c.z)
                + a.z * (b.x * c.y - b.y * c.x);
        volume += v;
      }
    }
    volume = Math.abs(volume) / 6;

    return {
      volume,
      surfaceArea,
      bboxWidth: bbox.isEmpty() ? 0 : bbox.max.x - bbox.min.x,
      bboxHeight: bbox.isEmpty() ? 0 : bbox.max.y - bbox.min.y,
      bboxDepth: bbox.isEmpty() ? 0 : bbox.max.z - bbox.min.z,
      triangleCount,
    };
  }

  // -------------------- State snapshot (Phase 6.1.4 viewpoints) --------------------

  getCameraState() {
    const pos = this._camera.position;
    const tgt = this._controls.target;
    const up = this._camera.up;
    const state = {
      position: [pos.x, pos.y, pos.z],
      target: [tgt.x, tgt.y, tgt.z],
      up: [up.x, up.y, up.z],
      projection: this._camera.isOrthographicCamera ? 'orthographic' : 'perspective',
    };
    if (this._camera.isPerspectiveCamera) state.fov = this._camera.fov;
    if (this._camera.isOrthographicCamera) {
      state.zoom = this._camera.zoom;
      state.viewHeight = (this._camera.top - this._camera.bottom) / this._camera.zoom;
    }
    return state;
  }

  setCameraState(state) {
    if (!state) return;
    if (state.projection === 'orthographic' && this._camera.isPerspectiveCamera) {
      this.setProjection('orthographic');
    } else if (state.projection === 'perspective' && this._camera.isOrthographicCamera) {
      this.setProjection('perspective');
    }
    if (Array.isArray(state.position)) this._camera.position.set(...state.position);
    if (Array.isArray(state.up)) this._camera.up.set(...state.up);
    if (Array.isArray(state.target)) this._controls.target.set(...state.target);
    if (this._camera.isOrthographicCamera && state.viewHeight > 0) {
      this._camera.zoom = (this._camera.top - this._camera.bottom) / state.viewHeight;
    } else if (this._camera.isOrthographicCamera && typeof state.zoom === 'number') {
      this._camera.zoom = state.zoom;
    }
    this._camera.updateProjectionMatrix();
    this._controls.update();
  }

  /** @returns {Array<{modelId, expressId}>} entities currently hidden. */
  getHiddenEntityIds() {
    const out = [];
    for (const [modelId, m] of this._models) {
      if (m.merged) {
        if (m.elementAlpha) {
          for (const [expressId, a] of m.elementAlpha) {
            if (a <= 0.02) out.push({ modelId, expressId });
          }
        }
        continue;
      }
      for (const mesh of m.meshes) {
        if (mesh.visible === false) {
          out.push({ modelId: mesh.userData.modelId, expressId: mesh.userData.expressId });
        }
      }
    }
    return out;
  }

  /**
   * @returns {Array<{modelId, expressId, alpha}>} entities with explicit
   * per-entity opacity overrides (NOT mode-driven opacity).
   */
  getOpacityEntries() {
    const out = [];
    for (const [mesh, alpha] of this._entityOpacity) {
      out.push({
        modelId: mesh.userData.modelId,
        expressId: mesh.userData.expressId,
        alpha,
      });
    }
    for (const [modelId, m] of this._models) {
      if (!m.merged || !m.elementAlpha) continue;
      for (const [expressId, alpha] of m.elementAlpha) {
        if (alpha > 0.02 && alpha < 1) out.push({ modelId, expressId, alpha });
      }
    }
    return out;
  }

  /** @returns {Array<{modelId, expressId, color}>} currently highlighted entities. */
  getHighlightedIds() {
    const out = [];
    for (const mesh of this._highlights.keys()) {
      out.push({
        modelId: mesh.userData.modelId,
        expressId: mesh.userData.expressId,
        color: mesh.material.color.getHex(),
      });
    }
    for (const [modelId, m] of this._models) {
      if (!m.merged || !m._highlightedIds) continue;
      for (const [expressId, color] of m._highlightedIds) {
        out.push({ modelId, expressId, color });
      }
    }
    return out;
  }

  /** Cleanup — stop render loop, dispose renderer + all model geometries. */
  dispose() {
    if (this._raf) cancelAnimationFrame(this._raf);
    for (const modelId of [...this._models.keys()]) {
      this.removeModel(modelId);
    }
    this._controls.dispose();
    // PostPipeline.dispose() disposes registered passes too (including EdgesPass).
    if (this._pipeline) this._pipeline.dispose();
    this._renderer.dispose();
  }
}

// ---- Phase 6.6.1 snap helpers ----

/** Returns 2D intersection point of segments (sa→sb) and (sa2→sb2) or null. */
function _intersectSegmentsScreen(sa, sb, sa2, sb2) {
  const d1x = sb.x - sa.x, d1y = sb.y - sa.y;
  const d2x = sb2.x - sa2.x, d2y = sb2.y - sa2.y;
  const denom = d1x * d2y - d1y * d2x;
  if (Math.abs(denom) < 1e-6) return null;
  const dx = sa2.x - sa.x, dy = sa2.y - sa.y;
  const t = (dx * d2y - dy * d2x) / denom;
  const u = (dx * d1y - dy * d1x) / denom;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { x: sa.x + d1x * t, y: sa.y + d1y * t };
}

/** Midpoint of the closest pair of points on two 3D segments. */
function _segmentSegmentClosestMidpoint(a1, b1, a2, b2) {
  const d1 = b1.clone().sub(a1);
  const d2 = b2.clone().sub(a2);
  const r = a1.clone().sub(a2);
  const a = d1.dot(d1);
  const e = d2.dot(d2);
  const f = d2.dot(r);
  let s, t;
  if (a < 1e-9 && e < 1e-9) { s = 0; t = 0; }
  else if (a < 1e-9) { s = 0; t = Math.max(0, Math.min(1, f / e)); }
  else {
    const c = d1.dot(r);
    if (e < 1e-9) { t = 0; s = Math.max(0, Math.min(1, -c / a)); }
    else {
      const b = d1.dot(d2);
      const denom = a * e - b * b;
      if (Math.abs(denom) < 1e-9) s = 0;
      else s = Math.max(0, Math.min(1, (b * f - c * e) / denom));
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = Math.max(0, Math.min(1, -c / a)); }
      else if (t > 1) { t = 1; s = Math.max(0, Math.min(1, (b - c) / a)); }
    }
  }
  const p1 = d1.multiplyScalar(s).add(a1);
  const p2 = d2.multiplyScalar(t).add(a2);
  return p1.add(p2).multiplyScalar(0.5);
}

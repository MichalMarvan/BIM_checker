// IFC Engine — public API facade.
// Phase 0: parser-only. No 3D rendering, no events, no selection.
// Add: events + viewer in Phase 1.

import { EntityIndex } from './parser/entity-index.js';
import { buildLayerIndex } from './parser/presentation-layers.js';
import { ViewerCore } from './viewer/viewer-core.js';
import { splitParams } from './parser/step-parser.js';
import { StepByteIndex, isSharedView, sharedMemoryAvailable } from './parser/byte-lexer.js';
import { readInputBytes } from './parser/input-bytes.js';
import { parseRefList } from './geometry/step-helpers.js';
import { extractPropertiesFor } from './properties/psets.js';
import { extractRelatedData } from './properties/related-data.js';
import { extractSpatialHierarchy, collectAllElementIds } from './properties/spatial.js';
import { extractIfcQuantities } from './properties/quantities.js';
import { extractCoords } from './coords/geo-coords.js';
import { computeOffsets, mapToLocalShift, MAP_SHIFT_MAX_RESIDUAL_M } from './coords/federation.js';
import { reprojectPoint, parseEpsgCode, toLatLon } from './coords/crs-reproject.js';
import { findIfcAlignments as _findIfcAlignments, parseIfcAlignment } from './alignment/ifc-alignment-parser.js';
import { computeDiff as _computeDiff } from './diff/diff-engine.js';
import { indexModel, searchChunks, dropModelCache } from './rag/rag-index.js';
import { embed as _embed, onLoadProgress as _onRagLoadProgress } from './rag/rag-embedder.js';
import { parseScheduleCsv } from './schedule/csv-parser.js';
import { parseMsProjectXml } from './schedule/msproject-xml-parser.js';
import { parseP6Xer } from './schedule/p6-xer-parser.js';
import { findIfcWorkSchedules as _findIfcWorkSchedules, parseIfcWorkSchedule } from './schedule/ifc-workschedule-parser.js';
import { computeEntityStatusMap, resolveRuleLinks, STATUS_COLORS } from './schedule/timeline-engine.js';
import { parseLandXmlSurfaces } from './terrain/landxml-surface-parser.js';
import { parseGeoTiff } from './terrain/geotiff-parser.js';
import { findTerrainEntities, extractTerrainFromIfc } from './terrain/ifc-geographic-element-parser.js';
import { SPATIAL_CONTAINER_TYPES } from './constants.js';
import { extractEntityName, extractEntityGuid } from './parser/entity-name.js';
import { buildStyleIndex } from './geometry/styled-items.js';
import { extractLengthScale, buildContextScaleMap } from './parser/units.js';
import { detectProductTypes } from './parser/product-detect.js';
import { serializeModelCache, deserializeModelCache } from './cache/model-cache.js';
import { resolveGuidsInIndex } from './parser/guid-resolve.js';

// Parser worker watchdog: fail only after this long WITHOUT any message
// (heartbeat or result) from the worker — see _parseInWorker.
const PARSE_IDLE_TIMEOUT_MS = 60000;

export { sharedMemoryAvailable, readInputBytes };

let _modelCounter = 0;
function generateModelId() {
  return `m_${Date.now().toString(36)}_${(++_modelCounter).toString(36)}`;
}

// Unit resolution (global + per-context for merged files) lives in
// parser/units.js; product-type discovery in parser/product-detect.js.

export class IfcEngine {
  /**
   * @param {{ workerUrl?: string }} options
   *   workerUrl — path to parser.worker.js (default: relative to engine)
   */
  constructor(options = {}) {
    this._workerUrl = options.workerUrl || new URL('./workers/parser.worker.js', import.meta.url).href;
    this._models = new Map();   // Map<modelId, { meta, index }>
    this._viewer = options.canvas
      ? new ViewerCore(options.canvas, {
        mergedGeometry: !!options.mergedGeometry,
        geometryWorkerUrl: options.geometryWorkerUrl,
        geometryIdleTimeoutMs: options.geometryIdleTimeoutMs,
      })
      : null;
    // Callback změny stavu vieweru (měření + řezné roviny). Pokud viewer ještě
    // neexistuje, drž ho zde a nasaď při jeho vzniku (viz onViewerStateChange).
    this._pendingStateChangeCb = null;
    if (this._viewer && this._pendingStateChangeCb) {
      this._viewer._stateChangeCb = this._pendingStateChangeCb;
    }
    this._coordsCache = new Map();        // modelId → CoordsData
    this._federationMode = 'auto';
    this._manualOffsets = new Map();      // modelId → [x,y,z]
    // Phase 6.9.2 — real-world coords (apply MapConversion)
    this._realWorldEnabled = false;
    this._falseOrigin = null;             // [E, N, H] in IFC frame
    // Phase 6.10 — base CRS for cross-CRS federation
    this._baseCRS = null;                 // 'EPSG:5514' etc; null = no reprojection
  }

  /**
   * Parse and store an IFC file.
   *
   * Bytes are never decoded into one JS string: the worker indexes them with
   * the byte lexer and the engine reads entities lazily off the buffer, so
   * files above V8's 512 MiB string cap load too. An ArrayBuffer (or a view
   * covering its whole buffer) is TRANSFERRED to the worker and comes back
   * detached for the caller; a partial view or a Blob is copied first. A
   * string input (legacy callers, tests) is UTF-8 encoded and takes the same
   * route.
   *
   * @param {ArrayBuffer | Uint8Array | Blob | string} input — file bytes or text
   * @param {{ name: string }} options
   * @returns {Promise<string>} modelId
   */
  async loadIfc(input, options) {
    if (!options || !options.name) {
      throw new Error('loadIfc: options.name is required');
    }
    // Rendering the existing scene competes with the parse worker for CPU
    // cores — but only brutally so on software-GL (measured 15 s → 220 s+ on
    // a Pi). Freeze frames for the parse phase ONLY, and only on software-GL;
    // HW-accelerated machines keep rendering so the viewport never stutters.
    // The geometry build that follows runs on the main thread with
    // cooperative yields (addModel), so frames must flow there: that's what
    // keeps the viewport orbitable while a big model streams in.
    let parsePauseActive = false;
    if (this._viewer && this._viewer._softwareGL && typeof this._viewer.pauseRendering === 'function') {
      this._viewer.pauseRendering();
      parsePauseActive = true;
    }
    const releaseParsePause = () => {
      if (parsePauseActive && this._viewer && typeof this._viewer.resumeRendering === 'function') {
        this._viewer.resumeRendering();
      }
      parsePauseActive = false;
    };
    try {
      const t0 = performance.now();
      // Cross-origin isolated page: bytes (and the index columns the parser
      // worker builds over them) go into SharedArrayBuffers so the geometry
      // workers can read the same index. Otherwise the plain transfer path.
      const shared = options.sharedMemory === undefined ? sharedMemoryAvailable() : !!options.sharedMemory && sharedMemoryAvailable();
      let bytes = await readInputBytes(input, shared);
      input = null;
      const t1 = performance.now();

      const byteIndex = await this._parseInWorker(bytes);
      bytes = null;
      const { schema, viewDefinitions } = byteIndex;
      const t2 = performance.now();
      releaseParsePause();
      // The file bytes stay referenced by the index until compact() copies
      // the surviving entities out and releases them (see EntityIndex).
      const index = new EntityIndex(byteIndex);
      // Build style index once per model: maps geometry item expressId → hex color
      // from IfcStyledItem chain. Geometry-core reads this via index._styleIndex
      // when assembling per-item results.
      index._styleIndex = buildStyleIndex(index);
      // Extract length unit prefix factor from IfcUnitAssignment. Some Czech
      // S-JTSK models declare MILLIMETRE as the global LENGTHUNIT; without this
      // scale the geometry is 1000× too big and fitAll's camera ends up so far
      // away that real elements become sub-pixel invisible.
      const lengthScale = extractLengthScale(index);
      index._lengthScale = lengthScale;
      // Merged files (Xbim concatenations) can mix mm and m sources; the map
      // lets geometry-core correct each representation context individually.
      index._ctxScaleMap = buildContextScaleMap(index);
      if (index._ctxScaleMap) {
        console.warn(`[ifc-engine] mixed length units detected — per-context scaling active (${index._ctxScaleMap.size} contexts)`);
      }
      // Product-type discovery walks representations — warm before compact().
      detectProductTypes(index);
      const t3 = performance.now();

      const modelId = generateModelId();
      const stats = index.stats();
      const meta = {
        modelId,
        name: options.name,
        schema,
        viewDefinitions: viewDefinitions || [],
        entityCount: stats.entityCount,
        typeCount: stats.typeCount,
        lengthScale,
      };
      this._models.set(modelId, { meta, index });
      if (this._viewer) {
        // options.profile → opt-in geometry-build timing (viewer-core
        // summarizeGeometryProfile); stored on the viewer model record only.
        // options.geometry → 'workers' | 'main' | 'auto' (viewer-core addModel).
        await this._viewer.addModel(modelId, index, { lengthScale, profile: !!options.profile, geometry: options.geometry });
        const geometryStats = this._viewer._models.get(modelId)?.geometryStats;
        if (geometryStats) meta.geometry = { ...geometryStats };
        this._viewer._emit('modelLoaded', { modelId, stats: { ...meta } });
      }
      const t4 = performance.now();
      this._recomputeFederation();
      // Warm caches that read geometry entities, then drop those entities —
      // they are dead weight once meshes exist (80–90 % of the index).
      this.getCoords(modelId);
      // Element → CAD layer ("hladina"). Built before compaction, which
      // drops the shape-representation entities this lookup walks.
      const rec = this._models.get(modelId);
      if (rec) rec.layerIndex = buildLayerIndex(index);
      const dropped = index.compact();
      // Leaf-geometry cache (mapped-item instancing) is only useful while
      // meshes are being built — free the typed arrays now.
      index._leafGeomCache = null;
      console.log(`[ifc-engine] loadIfc timings (ms): prep=${(t1 - t0).toFixed(0)} parse=${(t2 - t1).toFixed(0)} index=${(t3 - t2).toFixed(0)} geometry=${(t4 - t3).toFixed(0)} total=${(performance.now() - t0).toFixed(0)} | compacted ${dropped} geometry entities (${index.stats().entityCount} kept)`);
      return modelId;
    } finally {
      releaseParsePause();
    }
  }

  /**
   * Search entities. All filters are AND-combined.
   *
   * @param {{
   *   modelId?: string,
   *   type?: string,
   *   text?: string,                 // fulltext over Name + GUID + IFC type (case-insensitive)
   *   psetFilters?: Array<{
   *     pset?: string,               // optional Pset name filter (e.g. 'Pset_WallCommon'); undefined = any
   *     property: string,            // property name (case-insensitive)
   *     op: 'eq'|'ne'|'contains'|'gt'|'lt'|'gte'|'lte'|'exists'|'notExists',
   *     value?: string|number|boolean
   *   }>,
   *   limit?: number,                // hard cap on results (default 5000)
   * }} query
   * @returns {Array<{ modelId, expressId, ifcType, name, guid, matchedField? }>}
   */
  search(query = {}) {
    const out = [];
    const targetModels = query.modelId
      ? [this._models.get(query.modelId)].filter(Boolean)
      : [...this._models.values()];

    const text = (query.text || '').trim().toLowerCase();
    const psetFilters = Array.isArray(query.psetFilters) ? query.psetFilters : [];
    const limit = Number.isFinite(query.limit) ? query.limit : 5000;

    for (const { meta, index } of targetModels) {
      let candidates;
      if (query.type) {
        candidates = index.byType(query.type);
      } else {
        candidates = [];
        for (const t of index.types()) {
          if (detectProductTypes(index).has(t) || SPATIAL_CONTAINER_TYPES.has(t)) candidates.push(...index.byType(t));
        }
      }

      for (const e of candidates) {
        const name = extractEntityName(e.params) || '';
        const guid = extractEntityGuid(e.params) || '';
        const ifcType = e.type;

        let matchedField;
        if (text) {
          if (name.toLowerCase().includes(text)) matchedField = 'name';
          else if (guid.toLowerCase().includes(text)) matchedField = 'guid';
          else if (ifcType.toLowerCase().includes(text)) matchedField = 'type';
          else continue;
        }

        if (psetFilters.length > 0) {
          const props = this.getProperties(meta.modelId, e.expressId);
          if (!props) continue;
          let allPass = true;
          for (const f of psetFilters) {
            if (!_matchPsetFilter(props, f)) { allPass = false; break; }
          }
          if (!allPass) continue;
          if (!matchedField) matchedField = 'pset';
        }

        out.push({ modelId: meta.modelId, expressId: e.expressId, ifcType, name, guid, matchedField });
        if (out.length >= limit) return out;
      }
    }
    return out;
  }

  /**
   * Přeloží IFC GlobalId na expressId v rámci jednoho modelu.
   * Používá se pro deep-linky do vieweru (výběr / zvýraznění z výsledků
   * validace nebo řádků tabulky). Neznámý model → prázdná Map;
   * nenalezené GUIDy se do mapy nezanesou.
   *
   * @param {string} modelId
   * @param {Iterable<string>} guids — hledané IFC GlobalId
   * @returns {Map<string, number>} Map<guid, expressId>
   */
  resolveGuids(modelId, guids) {
    const rec = this._models.get(modelId);
    if (!rec) return new Map();
    return resolveGuidsInIndex(rec.index, guids);
  }

  /** @returns {ModelMeta[]} */
  getModels() {
    return [...this._models.values()].map(({ meta }) => ({ ...meta }));
  }

  /**
   * @param {string} modelId
   * @returns {ModelMeta | null}
   */
  getStats(modelId) {
    if (modelId === null || modelId === undefined) {
      // Federation summary — typeCount is the union of types across all models.
      let entityCount = 0;
      const allTypes = new Set();
      for (const { meta, index } of this._models.values()) {
        entityCount += meta.entityCount;
        for (const t of index.types()) allTypes.add(t);
      }
      return { modelCount: this._models.size, entityCount, typeCount: allTypes.size };
    }
    const m = this._models.get(modelId);
    return m ? { ...m.meta } : null;
  }

  /** @param {string} modelId */
  unloadModel(modelId) {
    if (this._viewer) this._viewer.removeModel(modelId);
    this._models.delete(modelId);
    if (this._propsCache) this._propsCache.delete(modelId);
    if (this._spatialCache) this._spatialCache.delete(modelId);
    if (this._availablePropsCache) this._availablePropsCache.clear();  // cache holds aggregate keys
    if (this._qtyCache) {
      for (const k of [...this._qtyCache.keys()]) {
        if (k.startsWith(`${modelId}|`)) this._qtyCache.delete(k);
      }
    }
    // Phase 6.13: drop RAG in-memory chunks; IDB cache stays for next time
    if (this._ragChunks) this._ragChunks.delete(modelId);
    this._coordsCache.delete(modelId);
    this._manualOffsets.delete(modelId);
    if (this._relatedDataCache) this._relatedDataCache.delete(modelId);
    this._recomputeFederation();
  }

  /**
   * Fit camera to all loaded models. No-op in parser-only mode (no canvas).
   */
  fitAll() {
    if (this._viewer) this._viewer.fitAll();
  }

  /** Přiblíží kameru na osu (alignment). No-op bez canvasu. */
  focusAlignment(alignmentId) {
    if (this._viewer) this._viewer.focusAlignment(alignmentId);
  }

  /** Zoom camera toward/away from target. No-op without canvas. */
  zoomBy(factor) {
    if (this._viewer) this._viewer.zoomBy(factor);
  }

  /** Animate camera to a predefined view. No-op without canvas. */
  setViewDirection(spec, opts) {
    if (this._viewer) return this._viewer.setViewDirection(spec, opts);
  }

  /** Swap camera projection type. No-op without canvas. */
  setProjection(type) {
    if (this._viewer) this._viewer.setProjection(type);
  }

  /** Get current camera orientation. Returns null without canvas. */
  getCameraOrientation() {
    return this._viewer ? this._viewer.getCameraOrientation() : null;
  }

  // Phase 6.1.4: viewpoint state snapshot
  getCameraState() { return this._viewer ? this._viewer.getCameraState() : null; }
  setCameraState(s) { if (this._viewer) this._viewer.setCameraState(s); }
  getHiddenEntityIds() { return this._viewer ? this._viewer.getHiddenEntityIds() : []; }
  getOpacityEntries() { return this._viewer ? this._viewer.getOpacityEntries() : []; }
  getHighlightedIds() { return this._viewer ? this._viewer.getHighlightedIds() : []; }

  /** Set section box. No-op without canvas. */
  setSectionBox(min, max) {
    if (this._viewer) this._viewer.setSectionBox(min, max);
  }

  /** Set single-axis section plane. No-op without canvas. */
  setSectionPlane(axis, position, keepPositive) {
    if (this._viewer) this._viewer.setSectionPlane(axis, position, keepPositive);
  }

  /** Set arbitrary section plane from world point + normal. No-op without canvas. */
  setSectionPlaneByNormal(point, normal) {
    if (this._viewer) this._viewer.setSectionPlaneByNormal(point, normal);
  }

  /** Multi-plane: add plane → returns id. */
  addSectionPlane(point, normal) {
    if (!this._viewer) return null;
    return this._viewer.addSectionPlane(point, normal);
  }
  updateSectionPlane(id, opts) {
    if (this._viewer) this._viewer.updateSectionPlane(id, opts);
  }
  removeSectionPlane(id) {
    if (this._viewer) this._viewer.removeSectionPlane(id);
  }
  clearSectionPlanes() {
    if (this._viewer) this._viewer.clearSectionPlanes();
  }
  getSectionPlanes() {
    return this._viewer ? this._viewer.getSectionPlanes() : [];
  }

  // Task 8 — model-lokální transformace, obsahový hash, hook změny stavu.
  // Persistence (další task) ukládá body měření model-lokálně, aby přežily
  // re-federaci; hash páruje uložený stav s verzí geometrie modelu.
  worldToModelLocal(modelId, point) {
    return this._viewer ? this._viewer.worldToModelLocal(modelId, point) : null;
  }
  /** Světový bod → IFC souřadnice modelu (viz viewer-core.worldToIfcCoords). */
  worldToIfcCoords(modelId, point) {
    return this._viewer ? this._viewer.worldToIfcCoords(modelId, point) : null;
  }
  modelLocalToWorld(modelId, point) {
    return this._viewer ? this._viewer.modelLocalToWorld(modelId, point) : null;
  }
  worldToModelLocalDir(modelId, dir) {
    return this._viewer ? this._viewer.worldToModelLocalDir(modelId, dir) : null;
  }
  modelLocalToWorldDir(modelId, dir) {
    return this._viewer ? this._viewer.modelLocalToWorldDir(modelId, dir) : null;
  }
  setModelContentHash(modelId, hash) {
    if (this._viewer) this._viewer.setModelContentHash(modelId, hash);
  }
  getModelContentHash(modelId) {
    return this._viewer ? this._viewer.getModelContentHash(modelId) : null;
  }

  /**
   * Registruj callback, který se volá po každé mutaci stavu vieweru
   * (měření i řezné roviny). Když viewer ještě neexistuje, callback se
   * zapamatuje a nasadí se, jakmile viewer vznikne.
   */
  onViewerStateChange(cb) {
    this._pendingStateChangeCb = cb;
    if (this._viewer) this._viewer._stateChangeCb = cb;
  }
  // Phase 6.2.1: display modes
  setDisplayMode(mode) { if (this._viewer) this._viewer.setDisplayMode(mode); }
  getDisplayMode() { return this._viewer ? this._viewer.getDisplayMode() : 'solid'; }

  // Phase 6.4.1: pins (3D markup)
  addPin(spec) { return this._viewer ? this._viewer.addPin(spec) : null; }
  updatePin(id, opts) { if (this._viewer) this._viewer.updatePin(id, opts); }
  removePin(id) { if (this._viewer) this._viewer.removePin(id); }
  clearPins() { if (this._viewer) this._viewer.clearPins(); }
  getPins() { return this._viewer ? this._viewer.getPins() : []; }

  // Phase 6.5.1: walk mode (FPS first-person navigation)
  startWalk(opts) { if (this._viewer) this._viewer.startWalk(opts); }
  stopWalk() { if (this._viewer) this._viewer.stopWalk(); }
  isWalking() { return this._viewer ? this._viewer.isWalking() : false; }

  // Phase 6.5.2: screenshots
  takeScreenshot(opts) { return this._viewer ? this._viewer.takeScreenshot(opts) : null; }
  takeViewportScreenshot(opts) { return this._viewer ? this._viewer.takeViewportScreenshot(opts) : null; }

  // Phase 6.7: clash detection
  detectClashes(opts) { return this._viewer ? this._viewer.detectClashes(opts) : Promise.resolve({ clashes: [], stats: {} }); }

  // Phase 6.8.1: section curves (geometric, for DXF export)
  computeSectionCurves(planeIdOrSpec) {
    return this._viewer ? this._viewer.computeSectionCurves(planeIdOrSpec) : [];
  }

  // Phase 6.8.2: alignments (LandXML)
  // Vrací { ids, warnings, meta } (propaguje návrat vieweru beze změny).
  loadAlignment(xmlText, opts = {}) {
    if (!this._viewer) return { ids: [], warnings: [], meta: {} };
    let result = this._viewer.loadAlignment(xmlText, opts);
    let settled = this._settleAlignmentsToModelFrame(result.ids);
    // Když osy neleží u žádného načteného modelu a parser doporučuje opačné
    // čtení souřadnic (N,E vs E,N), zkus to automaticky — default „prohodit
    // X/Y" nesedí na standardní LandXML a uživatel by osu vůbec neviděl.
    if (!settled.anyNear && this._models.size > 0
        && typeof result.meta?.suggestSwapXY === 'boolean'
        && result.meta.suggestSwapXY !== !!opts.swapXY) {
      const retry = this._viewer.loadAlignment(xmlText, { ...opts, swapXY: result.meta.suggestSwapXY });
      const settled2 = this._settleAlignmentsToModelFrame(retry.ids);
      if (settled2.anyNear) {
        for (const id of result.ids || []) this._viewer.removeAlignment(id);
        retry.warnings = [...(retry.warnings || []),
          { key: retry.meta.suggestSwapXY ? 'viewer3d.landxml.autoSwapped' : 'viewer3d.landxml.autoStandard' }];
        retry.meta.autoSwappedXY = true;
        console.log('[ifc-engine] LandXML: automaticky použito opačné čtení X/Y (osy jinak neležely u modelu)');
        return retry;
      }
      for (const id of retry.ids || []) this._viewer.removeAlignment(id);
    }
    return result;
  }

  /**
   * LandXML bývá v mapových souřadnicích (S-JTSK), model může mít geometrii
   * lokálně + MapConversion — osy posune inverzí konverze do framu modelu
   * (rozhoduje mapToLocalShift). Vrací { anyNear } — zda aspoň jedna osa
   * skončila v dosahu některého modelu.
   */
  _settleAlignmentsToModelFrame(ids) {
    let anyNear = false;
    for (const aid of ids || []) {
      const entry = this._viewer._alignments.get(aid);
      const pts = entry?.sampled?.points;
      if (!pts || pts.length === 0) continue;
      // KOPIE, ne reference — shiftAlignment mutuje sampled.points in-place
      // a přičtení posunu k živé referenci by ho započítalo dvakrát.
      const mid = pts[Math.floor(pts.length / 2)];
      let axisCenter = [mid[0], mid[1], mid[2]];
      for (const modelId of this._models.keys()) {
        const c = this.getCoords(modelId);
        if (!c?.bboxCenter) continue;
        const shift = mapToLocalShift(axisCenter, c.bboxCenter, c.mapConversion);
        if (shift) {
          this._viewer.shiftAlignment(aid, shift);
          axisCenter = [axisCenter[0] + shift[0], axisCenter[1] + shift[1], axisCenter[2] + shift[2]];
          console.log(`[ifc-engine] osa ${aid} posunuta do lokálního framu modelu ${modelId} (inverze MapConversion)`);
        }
        const d = Math.hypot(axisCenter[0] - c.bboxCenter[0], axisCenter[1] - c.bboxCenter[1]);
        if (d <= MAP_SHIFT_MAX_RESIDUAL_M) { anyNear = true; break; }
      }
    }
    return { anyNear };
  }
  getAlignments() {
    return this._viewer ? this._viewer.getAlignments() : [];
  }
  getAlignmentPolyline(id) {
    return this._viewer ? this._viewer.getAlignmentPolyline(id) : [];
  }
  getAlignmentPointAtStation(id, station) {
    return this._viewer ? this._viewer.getAlignmentPointAtStation(id, station) : null;
  }
  /** Phase 6.8.3 — create section plane perpendicular to alignment at station. */
  createSectionAtStation(id, station, perpType) {
    return this._viewer ? this._viewer.createSectionAtStation(id, station, perpType) : null;
  }
  /** Staniční řezy — vytvoří vizuální markery (rámeček + staničení), bez ořezu. */
  createStationSections(id, opts) {
    return this._viewer ? this._viewer.createStationSections(id, opts) : null;
  }
  getStationSections(id) {
    return this._viewer ? this._viewer.getStationSections(id) : null;
  }
  clearStationSections(id) {
    if (this._viewer) this._viewer.clearStationSections(id);
  }
  setStationSectionsVisible(id, visible) {
    if (this._viewer) this._viewer.setStationSectionsVisible(id, visible);
  }
  /** Phase 6.8.4 — create alignment from clicked world points (linear / catmull-rom). */
  createFreeCurveFromPoints(worldPoints, opts) {
    return this._viewer ? this._viewer.createFreeCurveFromPoints(worldPoints, opts) : null;
  }
  /** Phase 6.11 — list IfcAlignment entities across loaded models. */
  findIfcAlignments(modelIdFilter) {
    const out = [];
    for (const [modelId, m] of this._models) {
      if (modelIdFilter && modelIdFilter !== modelId) continue;
      const found = _findIfcAlignments(m.index);
      for (const a of found) out.push({ modelId, ...a });
    }
    return out;
  }
  /** Phase 6.11 — load an IfcAlignment by (modelId, expressId) into alignment registry.
   *  Dedup: opakovaný import téže osy (auto-import + ruční klik v panelu)
   *  vrací existující id místo duplicitní polylinie. */
  loadAlignmentFromIfc(modelId, expressId, opts) {
    const m = this._models.get(modelId);
    if (!m || !this._viewer) return null;
    if (!m._ifcAxes) m._ifcAxes = new Map();
    const existing = m._ifcAxes.get(expressId);
    if (existing && this._viewer._alignments?.has(existing)) return existing;
    const parsed = parseIfcAlignment(m.index, expressId);
    const id = this._viewer.addParsedAlignment(parsed, opts);
    if (id) m._ifcAxes.set(expressId, id);
    return id;
  }

  /**
   * Phase 6.12.1 — Compare two loaded models entity-by-entity.
   * Returns { added, removed, modified, moved, unchanged_count, stats }.
   * Each entity ref includes modelId so the UI can highlight in scene.
   */
  computeDiff(modelV1Id, modelV2Id, opts = {}) {
    const v1 = this._models.get(modelV1Id);
    const v2 = this._models.get(modelV2Id);
    if (!v1 || !v2) {
      return { added: [], removed: [], modified: [], moved: [], unchanged_count: 0, stats: { error: 'model not found' } };
    }
    const diff = _computeDiff(v1.index, v2.index, opts);
    // Decorate refs with modelId so UI/highlight knows which scene group to color
    const decorate = (entries, modelId, prop = null) => entries.forEach(e => {
      if (prop) {
        if (e[prop]) e[prop].modelId = modelId;
      } else {
        e.modelId = modelId;
      }
    });
    decorate(diff.removed, modelV1Id);
    decorate(diff.added, modelV2Id);
    diff.modified.forEach(e => { e.v1.modelId = modelV1Id; e.v2.modelId = modelV2Id; });
    diff.moved.forEach(e => { e.v1.modelId = modelV1Id; e.v2.modelId = modelV2Id; });
    return diff;
  }

  // -------------------- RAG (Phase 6.13.1) --------------------

  /**
   * Build (or load from cache) the multi-level RAG index for a model.
   * @param {string} modelId
   * @param {(stage: string, n: number, total: number) => void} progressCb
   * @returns {Promise<Array<Chunk>>}
   */
  async indexModelForRag(modelId, progressCb) {
    const m = this._models.get(modelId);
    if (!m) return [];
    if (!this._ragChunks) this._ragChunks = new Map();  // modelId → chunks
    const chunks = await indexModel(modelId, m, progressCb);
    this._ragChunks.set(modelId, chunks);
    return chunks;
  }

  /**
   * Semantic search over indexed chunks. Auto-indexes if not yet built.
   *
   * @param {string} query — natural language question
   * @param {{
   *   modelId?: string,                    // limit to one model
   *   level?: 'entity'|'storey'|'model',  // filter chunk level
   *   k?: number,                          // top-k results (default 10)
   *   autoIndex?: boolean,                 // build index if missing (default true)
   * }} opts
   * @returns {Promise<Array<{chunk, score}>>}
   */
  async semanticSearch(query, opts = {}) {
    if (!query || typeof query !== 'string') return [];
    if (!this._ragChunks) this._ragChunks = new Map();
    // Auto-index models that don't have chunks yet
    const targetIds = opts.modelId ? [opts.modelId] : [...this._models.keys()];
    if (opts.autoIndex !== false) {
      for (const id of targetIds) {
        if (!this._ragChunks.has(id)) {
          await this.indexModelForRag(id);
        }
      }
    }
    // Aggregate chunks across requested models
    let allChunks = [];
    for (const id of targetIds) {
      const c = this._ragChunks.get(id);
      if (c) allChunks = allChunks.concat(c);
    }
    if (allChunks.length === 0) return [];
    const queryVec = await _embed(query);
    return searchChunks(queryVec, allChunks, { k: opts.k || 10, level: opts.level });
  }

  /** Subscribe to RAG model load progress events. */
  onRagLoadProgress(cb) { return _onRagLoadProgress(cb); }

  // -------------------- Basemap (Phase 6.15) --------------------

  /** List available basemap tile providers. */
  getBasemapProviders() {
    if (!this._viewer) return [];
    return this._viewer.constructor.getBasemapProviders();
  }

  /**
   * Show basemap centered on a model's location. Requires the model to have
   * IfcMapConversion + recognizable IfcProjectedCRS.Name (e.g. EPSG:5514).
   *
   * @param {{
   *   provider?: string,           // 'osm'|'humanitarian'|'topo'|'bing_aerial'
   *   modelId?: string,            // default: first georef'd model
   *   opacity?: number,
   *   zoom?: number,               // default 17
   *   gridSize?: number,           // default 5 (NxN tiles)
   *   yPlane?: number,
   * }} opts
   */
  async showBasemap(opts = {}) {
    if (!this._viewer) return;
    let modelId = opts.modelId;
    if (!modelId) {
      for (const id of this._models.keys()) {
        const c = this.getCoords(id);
        if (c?.mapConversion && c?.projectedCRS?.name) { modelId = id; break; }
      }
    }
    if (!modelId) { console.warn('showBasemap: no georeferenced model loaded'); return; }
    const coords = this.getCoords(modelId);
    if (!coords?.mapConversion || !coords?.projectedCRS?.name) {
      console.warn('showBasemap: model lacks IfcMapConversion or IfcProjectedCRS');
      return;
    }
    const mc = coords.mapConversion;
    const modelCrs = parseEpsgCode(coords.projectedCRS.name);
    if (!modelCrs) {
      console.warn(`showBasemap: cannot parse EPSG from ${coords.projectedCRS.name}`);
      return;
    }
    const ll = await toLatLon([mc.eastings, mc.northings], modelCrs);
    if (!ll) { console.warn('showBasemap: reprojection failed'); return; }
    const fo = this._falseOrigin || [mc.eastings, mc.northings, mc.orthogonalHeight];
    // Phase 6.15.2: if a terrain is loaded and projection is desired,
    // pass terrainData (already in alignment frame) so basemap projects tiles
    // onto TIN via clipping.
    let terrain = null;
    if (opts.projectOnTerrain !== false) {
      terrain = this._viewer.getTerrainData?.();
    }
    return this._viewer.showBasemap({
      provider: opts.provider || 'osm',
      centerLatLon: ll,
      centerCrsXY: [mc.eastings, mc.northings],
      modelCrs,
      falseOrigin: fo,
      zoom: opts.zoom || 17,
      gridSize: opts.gridSize || 5,
      opacity: opts.opacity ?? 1,
      yPlane: opts.yPlane ?? 0,
      reprojectFn: reprojectPoint,
      terrain,
    });
  }

  setBasemapOpacity(opacity) { if (this._viewer) this._viewer.setBasemapOpacity(opacity); }
  setBasemapVisible(visible) { if (this._viewer) this._viewer.setBasemapVisible(visible); }
  clearBasemap() { if (this._viewer) this._viewer.clearBasemap(); }
  getBasemapState() {
    return this._viewer ? this._viewer.getBasemapState() : { visible: false };
  }

  // -------------------- Terrain (Phase 6.15.2) --------------------

  /** Parse LandXML XML text → array of terrain surfaces. */
  parseLandXmlSurfaces(xmlText) {
    return parseLandXmlSurfaces(xmlText);
  }

  /** Parse GeoTIFF ArrayBuffer → TerrainData. */
  async parseGeoTiff(arrayBuffer, opts = {}) {
    return parseGeoTiff(arrayBuffer, opts);
  }

  /** Find IfcGeographicElement (and IfcSite fallback) candidates across all models. */
  findTerrainEntities(modelId = null) {
    const out = [];
    const targets = modelId ? [[modelId, this._models.get(modelId)]] : [...this._models.entries()];
    for (const [id, model] of targets) {
      if (!model?.index) continue;
      const candidates = findTerrainEntities(model.index);
      for (const c of candidates) out.push({ ...c, modelId: id });
    }
    return out;
  }

  /** Extract TerrainData from IfcGeographicElement / IfcSite. */
  extractTerrainFromIfc(modelId, expressId) {
    const model = this._models.get(modelId);
    if (!model?.index) return null;
    return extractTerrainFromIfc(model.index, expressId);
  }

  /**
   * Show terrain in the scene.
   * @param {TerrainData} terrainData
   * @param {{ opacity?: number, color?: number, useFalseOrigin?: boolean }} opts
   */
  setTerrain(terrainData, opts = {}) {
    if (!this._viewer || !terrainData) return;
    const useFo = opts.useFalseOrigin !== false;
    const fo = useFo ? (this._falseOrigin || [0, 0, 0]) : [0, 0, 0];
    this._viewer.showTerrain(terrainData, { ...opts, falseOrigin: fo });
  }

  setTerrainOpacity(opacity) { if (this._viewer) this._viewer.setTerrainOpacity(opacity); }
  setTerrainWireframe(show) { if (this._viewer) this._viewer.setTerrainWireframe(show); }
  setTerrainVisible(visible) { if (this._viewer) this._viewer.setTerrainVisible(visible); }
  clearTerrain() { if (this._viewer) this._viewer.clearTerrain(); }
  getTerrainState() {
    return this._viewer ? this._viewer.getTerrainState() : { visible: false };
  }

  // -------------------- 3D Tiles export (Phase 6.16) --------------------

  /**
   * Export loaded models as a 3D Tiles 1.1 bundle (tileset.json + model.glb)
   * placed at the model's georef location in WGS84 ECEF.
   *
   * Requires at least one model with IfcMapConversion + recognizable
   * IfcProjectedCRS so we can compute the lat/lon center for the ECEF root
   * transform.
   *
   * @param {{
   *   modelIds?: string[],         // default: all loaded models
   *   centerLatLon?: {lat, lon, h}, // override georef center
   *   tilesetVersion?: string,
   * }} opts
   * @returns {Promise<{ zipBlob: Blob, tilesetJson: object, info: object }>}
   */
  async exportThreeDTiles(opts = {}) {
    if (!this._viewer) throw new Error('Viewer not initialized');
    const modelIds = opts.modelIds && opts.modelIds.length
      ? opts.modelIds
      : [...this._models.keys()];
    if (modelIds.length === 0) throw new Error('Žádný model k exportu');

    // Determine georef center
    let center = opts.centerLatLon;
    if (!center) {
      for (const id of modelIds) {
        const c = this.getCoords(id);
        if (c?.mapConversion && c?.projectedCRS?.name) {
          const epsg = parseEpsgCode(c.projectedCRS.name);
          if (epsg) {
            const ll = await toLatLon([c.mapConversion.eastings, c.mapConversion.northings], epsg);
            if (ll) {
              center = { lat: ll.lat, lon: ll.lon, h: c.mapConversion.orthogonalHeight ?? 0 };
              break;
            }
          }
        }
      }
    }
    if (!center) {
      throw new Error('Žádný model nemá georef (IfcMapConversion + EPSG). Specifikuj centerLatLon ručně.');
    }

    // Collect viewer groups for those models
    const groups = [];
    for (const id of modelIds) {
      const m = this._viewer._models.get(id);
      if (m?.group) groups.push(m.group);
    }
    if (groups.length === 0) throw new Error('Modely nejsou v scéně');

    // Lazy-load helpers + build
    const { exportObjectsToGlb, computeWorldBbox } = await import('./export/gltf-exporter.js');
    const { buildTileset } = await import('./export/tileset-builder.js');
    const { buildTilesetZip } = await import('./export/zip-builder.js');

    const glb = await exportObjectsToGlb(groups, { binary: true });
    const bboxLocal = computeWorldBbox(groups);
    const tilesetJson = buildTileset({
      modelLatLonHeight: center,
      bboxLocal,
      tilesetVersion: opts.tilesetVersion,
    });
    const zipBlob = await buildTilesetZip({ tilesetJson, glb });

    return {
      zipBlob,
      tilesetJson,
      info: {
        modelCount: modelIds.length,
        glbSize: glb.byteLength,
        zipSize: zipBlob.size,
        center,
        bbox: bboxLocal,
      },
    };
  }

  /** Drop RAG cache for a model (e.g. on unload). */
  async dropRagCache(modelId) {
    if (this._ragChunks) this._ragChunks.delete(modelId);
    await dropModelCache(modelId);
  }

  // -------------------- 4D timeline (Phase 6.14.1) --------------------

  /** Parse CSV text → schedule object (no save). Caller persists separately. */
  parseScheduleCsv(csvText, opts) {
    return parseScheduleCsv(csvText, opts);
  }

  /** Phase 6.14.3 — Parse MS Project XML export → schedule. */
  parseMsProjectXml(xmlText, opts) {
    return parseMsProjectXml(xmlText, opts);
  }

  /** Phase 6.14.3 — Parse Primavera P6 XER text → schedule. */
  parseP6Xer(xerText, opts) {
    return parseP6Xer(xerText, opts);
  }

  /** Phase 6.14.3 — List IfcWorkSchedule entities across loaded models. */
  findIfcWorkSchedules(modelIdFilter) {
    const out = [];
    for (const [modelId, m] of this._models) {
      if (modelIdFilter && modelIdFilter !== modelId) continue;
      const found = _findIfcWorkSchedules(m.index);
      for (const a of found) out.push({ modelId, ...a });
    }
    return out;
  }

  /** Phase 6.14.3 — Parse a specific IfcWorkSchedule into a Schedule object. */
  parseIfcWorkSchedule(modelId, expressId) {
    const m = this._models.get(modelId);
    if (!m) return null;
    return parseIfcWorkSchedule(m.index, expressId);
  }

  /**
   * Phase 6.14.3 — AI auto-suggest entity links for a task using RAG semantic
   * search. Searches by task name (and optional description). Returns top-k
   * matches; caller decides whether to auto-apply.
   *
   * @param {Task} task
   * @param {{ k?: number, modelId?: string }} opts
   * @returns {Promise<Array<{modelId, expressId, score, ifcType, name}>>}
   */
  async aiSuggestTaskLinks(task, opts = {}) {
    if (!task?.name) return [];
    const k = opts.k || 5;
    const results = await this.semanticSearch(task.name, {
      modelId: opts.modelId,
      level: 'entity',
      k,
    });
    return results
      .filter(r => r.chunk.refExpressId !== null && r.chunk.refExpressId !== undefined)
      .map(r => ({
        modelId: r.chunk.modelId,
        expressId: r.chunk.refExpressId,
        score: r.score,
        ifcType: r.chunk.ifcType,
        name: r.chunk.name,
      }));
  }

  /**
   * Set the active schedule + apply status colors at given date.
   * @param {Schedule} schedule
   * @param {string} dateStr — YYYY-MM-DD
   */
  setActiveSchedule(schedule, dateStr) {
    this._activeSchedule = schedule;
    this._timelineDate = dateStr;
    this._applyTimelineColors();
  }

  setTimelineDate(dateStr) {
    this._timelineDate = dateStr;
    this._applyTimelineColors();
  }

  getTimelineState() {
    return {
      schedule: this._activeSchedule || null,
      date: this._timelineDate || null,
    };
  }

  /** Compute status of a single entity at current timeline date. */
  getEntityTimelineStatus(modelId, expressId) {
    if (!this._activeSchedule || !this._timelineDate) return null;
    const map = computeEntityStatusMap(this._activeSchedule, this._timelineDate);
    return map.get(`${modelId}|${expressId}`) || 'not-started';
  }

  /**
   * Resolve rule-based links on a task (e.g. "all IfcWall on storey 2") into
   * concrete entityLinks via engine.search. Caller persists the updated task.
   */
  resolveTaskRuleLinks(task) {
    return resolveRuleLinks(task, this);
  }

  clearTimeline() {
    this._activeSchedule = null;
    this._timelineDate = null;
    if (this._viewer) this._viewer.clearHighlights();
  }

  _applyTimelineColors() {
    if (!this._viewer || !this._activeSchedule || !this._timelineDate) return;
    const map = computeEntityStatusMap(this._activeSchedule, this._timelineDate);
    if (map.size === 0) return;
    const items = [];
    for (const [key, status] of map) {
      const [modelId, expressIdStr] = key.split('|');
      const expressId = parseInt(expressIdStr, 10);
      if (!Number.isFinite(expressId)) continue;
      items.push({ modelId, expressId, color: STATUS_COLORS[status] });
    }
    this._viewer.clearHighlights();
    this._viewer.highlight(items);
  }
  setAlignmentVisible(id, visible) {
    if (this._viewer) this._viewer.setAlignmentVisible(id, visible);
  }
  removeAlignment(id) {
    if (this._viewer) this._viewer.removeAlignment(id);
  }
  clearAlignments() {
    if (this._viewer) this._viewer.clearAlignments();
  }

  // Phase 6 audit fix: facade methods to replace 4 _viewer leak sites in app/.
  pickEntity(x, y) { return this._viewer ? this._viewer.pickEntity(x, y) : null; }
  pickFace(x, y) { return this._viewer ? this._viewer.pickFace(x, y) : null; }
  pickEdgeAt(x, y, opts) { return this._viewer ? this._viewer.pickEdgeAt(x, y, opts) : null; }
  setOrbitEnabled(on) { if (this._viewer) this._viewer.setOrbitEnabled(on); }
  pickSectionPlaneAt(x, y) { return this._viewer ? this._viewer.pickSectionPlaneAt(x, y) : null; }
  beginSectionPlaneDrag(id, x, y) { return this._viewer ? this._viewer.beginSectionPlaneDrag(id, x, y) : false; }
  dragSectionPlaneTo(id, x, y) { return this._viewer ? this._viewer.dragSectionPlaneTo(id, x, y) : null; }
  endSectionPlaneDrag() { if (this._viewer) this._viewer.endSectionPlaneDrag(); }
  setSectionHandleHover(planeId) { if (this._viewer) this._viewer.setSectionHandleHover(planeId); }
  resize(w, h) { if (this._viewer) this._viewer.resize(w, h); }
  getProjection() { return this._viewer ? this._viewer.getProjection() : 'perspective'; }

  // Persistent UI selection (click / Ctrl+click / Shift+drag) — distinct
  // from AI-tool highlight. Selected entities render with an orange overlay
  // + outline; the bottom entity bar reflects getSelectedEntities().
  selectEntities(items, mode) { if (this._viewer) this._viewer.selectEntities(items, mode); }
  clearSelection() { if (this._viewer) this._viewer.clearSelection(); }
  getSelectedEntities() { return this._viewer ? this._viewer.getSelectedEntities() : []; }
  isSelected(mid, eid) { return this._viewer ? this._viewer.isSelected(mid, eid) : false; }
  setHoverEntity(item) { if (this._viewer) this._viewer.setHoverEntity(item); }
  pickInBox(x1, y1, x2, y2) { return this._viewer ? this._viewer.pickInBox(x1, y1, x2, y2) : []; }

  /**
   * Phase 6.2.2 — Color all entities by a property value. Colors come from
   * a fixed categorical palette. Empty/missing values get gray.
   *
   * @param {{ pset?: string, property: string, modelId?: string }} opts
   * @returns {{
   *   valueToColor: Record<string, number>,   // hex per unique value
   *   valueToCount: Record<string, number>,   // entity count per value
   *   matchedTotal: number,
   *   unmatchedTotal: number,
   * }}
   */
  colorByProperty(opts) {
    if (!opts?.property) throw new Error('colorByProperty: property is required');
    if (!this._viewer) return { valueToColor: {}, valueToCount: {}, matchedTotal: 0, unmatchedTotal: 0 };

    const psetFilter = opts.pset ? String(opts.pset).toLowerCase() : null;
    const propLower = String(opts.property).toLowerCase();
    const targetModels = opts.modelId
      ? [this._models.get(opts.modelId)].filter(Boolean)
      : [...this._models.values()];

    // Walk entities, extract value
    const itemsByValue = new Map();
    let unmatchedTotal = 0;
    for (const { meta } of targetModels) {
      const hits = this.search({ modelId: meta.modelId });
      for (const h of hits) {
        const props = this.getProperties(meta.modelId, h.expressId);
        if (!props) { unmatchedTotal++; continue; }
        const value = _findPropertyValue(props, psetFilter, propLower);
        const key = value === null || value === undefined ? '' : String(value);
        let arr = itemsByValue.get(key);
        if (!arr) { arr = []; itemsByValue.set(key, arr); }
        arr.push({ modelId: meta.modelId, expressId: h.expressId });
      }
    }

    // Sort values for stable palette assignment (numeric values numerically, else alpha)
    const allValues = [...itemsByValue.keys()];
    const numericKeys = allValues.filter(k => k !== '' && !Number.isNaN(Number(k)));
    const stringKeys = allValues.filter(k => k !== '' && Number.isNaN(Number(k)));
    numericKeys.sort((a, b) => Number(a) - Number(b));
    stringKeys.sort();
    const orderedKeys = [...stringKeys, ...numericKeys];
    if (allValues.includes('')) orderedKeys.push('');  // empty bucket last

    const valueToColor = {};
    const valueToCount = {};
    const items = [];
    let matchedTotal = 0;
    for (let i = 0; i < orderedKeys.length; i++) {
      const k = orderedKeys[i];
      const color = k === '' ? UNKNOWN_COLOR : COLOR_PALETTE[i % COLOR_PALETTE.length];
      valueToColor[k] = color;
      const arr = itemsByValue.get(k);
      valueToCount[k] = arr.length;
      for (const it of arr) {
        items.push({ ...it, color });
        matchedTotal++;
      }
    }

    this._viewer.clearHighlights();
    this._viewer.highlight(items);
    return { valueToColor, valueToCount, matchedTotal, unmatchedTotal };
  }

  /** Restore original colors. Alias for clearHighlights for clarity. */
  clearColorByProperty() {
    if (this._viewer) this._viewer.clearHighlights();
  }

  /**
   * Phase 6.3.1 — Walk all entities, enumerate unique Pset.Property paths.
   * Cached per (modelId), invalidated on unloadModel.
   *
   * @param {string} [modelId] — optional model scope
   * @returns {Array<{ pset, property, sampleValue, count }>}
   */
  getAvailableProperties(modelId) {
    if (!this._availablePropsCache) this._availablePropsCache = new Map();
    const cacheKey = modelId || '__all__';
    if (this._availablePropsCache.has(cacheKey)) return this._availablePropsCache.get(cacheKey);

    const targetModels = modelId
      ? [this._models.get(modelId)].filter(Boolean)
      : [...this._models.values()];

    // path "Pset|Property" → { pset, property, sampleValue, count }
    const paths = new Map();
    for (const { meta } of targetModels) {
      const hits = this.search({ modelId: meta.modelId });
      for (const h of hits) {
        const props = this.getProperties(meta.modelId, h.expressId);
        if (!props) continue;
        for (const pset of props.propertySets) {
          for (const p of pset.properties) {
            const key = `${pset.name}|${p.name}`;
            let entry = paths.get(key);
            if (!entry) {
              entry = { pset: pset.name, property: p.name, sampleValue: p.value, count: 0 };
              paths.set(key, entry);
            }
            entry.count++;
          }
        }
      }
    }
    const out = [...paths.values()].sort((a, b) =>
      a.pset.localeCompare(b.pset) || a.property.localeCompare(b.property)
    );
    this._availablePropsCache.set(cacheKey, out);
    return out;
  }

  /**
   * Phase 6.3.2 — Quantities for an entity.
   * Returns merged IFC element quantities + computed mesh quantities (if viewer).
   *
   * @param {string} modelId
   * @param {number} expressId
   * @returns {{
   *   ifc: Array<{name, kind, value}>,
   *   computed: {volume, surfaceArea, bboxWidth, bboxHeight, bboxDepth, triangleCount} | null,
   * }}
   */
  getQuantities(modelId, expressId) {
    const m = this._models.get(modelId);
    if (!m) return { ifc: [], computed: null };
    if (!this._qtyCache) this._qtyCache = new Map();
    const key = `${modelId}|${expressId}`;
    if (this._qtyCache.has(key)) return this._qtyCache.get(key);

    const ifc = extractIfcQuantities(m.index, expressId);
    const computed = this._viewer ? this._viewer.computeMeshQuantities(modelId, expressId) : null;
    const result = { ifc, computed };
    this._qtyCache.set(key, result);
    return result;
  }

  /**
   * Discover unique IFC quantity names across all loaded models.
   * @param {string} [modelId]
   * @returns {Array<{name, kind, count, sampleValue}>}
   */
  getAvailableQuantities(modelId) {
    const targetModels = modelId
      ? [this._models.get(modelId)].filter(Boolean)
      : [...this._models.values()];
    const map = new Map();
    for (const { meta } of targetModels) {
      for (const h of this.search({ modelId: meta.modelId })) {
        const q = extractIfcQuantities(this._models.get(meta.modelId).index, h.expressId);
        for (const item of q) {
          const key = item.name;
          let entry = map.get(key);
          if (!entry) {
            entry = { name: item.name, kind: item.kind, count: 0, sampleValue: item.value };
            map.set(key, entry);
          }
          entry.count++;
        }
      }
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Resolve a single Pset.Property value for an entity. Returns null if missing.
   * @param {string} modelId
   * @param {number} expressId
   * @param {string} pset
   * @param {string} property
   * @returns {*}
   */
  getPropertyValue(modelId, expressId, pset, property) {
    const props = this.getProperties(modelId, expressId);
    if (!props) return null;
    const psetLower = pset ? pset.toLowerCase() : null;
    const propLower = property.toLowerCase();
    for (const ps of props.propertySets) {
      if (psetLower && ps.name.toLowerCase() !== psetLower) continue;
      for (const p of ps.properties) {
        if (p.name.toLowerCase() === propLower) return p.value;
      }
    }
    return null;
  }

  setEdgesVisible(visible) {
    if (this._viewer) this._viewer.setEdgesVisible(visible);
  }
  getEdgesVisible() {
    return this._viewer ? this._viewer.getEdgesVisible() : false;
  }
  /** Phase 4b — toggle per-model topology feature-edge LineSegments overlay. */
  setFeatureEdgesVisible(visible) {
    if (this._viewer) this._viewer.setFeatureEdgesVisible(visible);
  }
  /** Highlight actual hovered face during pick mode (find coplanar triangles). */
  showSectionGhostFromClient(clientX, clientY) {
    if (!this._viewer) return false;
    // Internal raycast that returns hit + mesh
    const hits = this._viewer._raycastFull(clientX, clientY);
    const first = hits[0];
    if (!first) {
      this._viewer.hideSectionGhost();
      return false;
    }
    this._viewer.showSectionGhostFromHit(first.hit, first.mesh);
    return true;
  }
  hideSectionGhost() {
    if (this._viewer) this._viewer.hideSectionGhost();
  }

  /** Clear section. No-op without canvas. */
  clearSection() {
    if (this._viewer) this._viewer.clearSection();
  }

  /** Get current section state. */
  getSectionState() {
    if (!this._viewer) {
      return { active: false, type: null, min: null, max: null, axis: null, position: null, keepPositive: false };
    }
    return this._viewer.getSectionState();
  }

  /**
   * Get spatial hierarchy tree for a model (cached).
   * Returns null for models without IfcProject.
   *
   * @param {string} modelId
   * @returns {SpatialNode | null}
   */
  getSpatialHierarchy(modelId) {
    const m = this._models.get(modelId);
    if (!m) return null;
    if (!this._spatialCache) this._spatialCache = new Map();
    if (this._spatialCache.has(modelId)) return this._spatialCache.get(modelId);
    const tree = extractSpatialHierarchy(m.index);
    this._spatialCache.set(modelId, tree);
    return tree;
  }

  /**
   * Collect all leaf element expressIds under a spatial node.
   * @param {SpatialNode} node
   * @returns {number[]}
   */
  collectElementsInSpatial(node) {
    return collectAllElementIds(node);
  }

  /**
   * Extract IFC PropertySets + attributes for one entity.
   * Result is cached per (modelId, expressId).
   *
   * @param {string} modelId
   * @param {number} expressId
   * @returns {ExtractedProperties | null}
   */
  getProperties(modelId, expressId) {
    const m = this._models.get(modelId);
    if (!m) return null;
    if (!this._propsCache) this._propsCache = new Map();
    let modelCache = this._propsCache.get(modelId);
    if (!modelCache) {
      modelCache = new Map();
      this._propsCache.set(modelId, modelCache);
    }
    if (modelCache.has(expressId)) return modelCache.get(expressId);
    const props = extractPropertiesFor(m.index, expressId);
    modelCache.set(expressId, props);
    return props;
  }

  /**
   * Extract type-level PSet data, material associations, and classifications.
   * Kept separate from getProperties() so occurrence PSet editing remains clear.
   *
   * @param {string} modelId
   * @param {number} expressId
   * @returns {{typePropertySets: Array, materials: Array, classifications: Array} | null}
   */
  getRelatedData(modelId, expressId) {
    const m = this._models.get(modelId);
    if (!m) return null;
    if (!this._relatedDataCache) this._relatedDataCache = new Map();
    let modelCache = this._relatedDataCache.get(modelId);
    if (!modelCache) {
      modelCache = new Map();
      this._relatedDataCache.set(modelId, modelCache);
    }
    if (modelCache.has(expressId)) return modelCache.get(expressId);
    const related = extractRelatedData(m.index, expressId);
    modelCache.set(expressId, related);
    return related;
  }

  /**
   * Highlight a list of entities. No-op without canvas.
   * @param {Array<{ modelId, expressId, color? }>} items
   * @param {number|string} [defaultColor]
   */
  highlight(items, defaultColor) {
    if (this._viewer) this._viewer.highlight(items, defaultColor);
  }

  /** Clear all highlights. No-op without canvas. */
  clearHighlights() {
    if (this._viewer) this._viewer.clearHighlights();
  }

  // Visibility / opacity (entity context bar)
  hideEntities(items) { if (this._viewer) this._viewer.hideEntities(items); }
  isolateEntities(items) { if (this._viewer) this._viewer.isolateEntities(items); }
  showAll() { if (this._viewer) this._viewer.showAll(); }
  setModelVisible(modelId, visible) { if (this._viewer) this._viewer.setModelVisible(modelId, visible); }
  isModelVisible(modelId) { return this._viewer ? this._viewer.isModelVisible(modelId) : true; }
  fitModel(modelId) { if (this._viewer) this._viewer.fitModel(modelId); }
  pauseRendering() { if (this._viewer && typeof this._viewer.pauseRendering === 'function') this._viewer.pauseRendering(); }
  resumeRendering() { if (this._viewer && typeof this._viewer.resumeRendering === 'function') this._viewer.resumeRendering(); }
  setEntityOpacity(items, alpha) { if (this._viewer) this._viewer.setEntityOpacity(items, alpha); }
  getEntityOpacity(modelId, expressId) {
    return this._viewer ? this._viewer.getEntityOpacity(modelId, expressId) : 1;
  }
  findSameTypeIds(modelId, expressId) {
    return this._viewer ? this._viewer.findSameTypeIds(modelId, expressId) : [];
  }

  /** Move camera to fit one entity. No-op without canvas. */
  focusEntity(modelId, expressId) {
    if (this._viewer) this._viewer.focusEntity(modelId, expressId);
  }

  /** Aim the camera at several elements together: [{ modelId, expressId }]. */
  focusEntities(items) {
    if (this._viewer) this._viewer.focusEntities(items);
  }

  /** Subscribe to viewer events. No-op without canvas. */
  on(event, callback) {
    if (this._viewer) this._viewer.on(event, callback);
  }

  /** Unsubscribe from viewer events. */
  off(event, callback) {
    if (this._viewer) this._viewer.off(event, callback);
  }

  /**
   * Get extracted geo-coords for a model (cached).
   * @param {string} modelId
   * @returns {CoordsData | null}
   */
  getCoords(modelId) {
    const m = this._models.get(modelId);
    if (!m) return null;
    if (this._coordsCache.has(modelId)) return this._coordsCache.get(modelId);
    const coords = extractCoords(m.index);
    this._coordsCache.set(modelId, coords);
    return coords;
  }

  /**
   * Serialize a loaded merged-mode model into a .bimcache ArrayBuffer.
   *
   * MUST be called right after loadIfc resolves and BEFORE any federation
   * bake — the bake rewrites the merged vertex buffer to scene-local coords
   * and resets the mesh matrix, which would poison the cache.
   *
   * @returns {Promise<ArrayBuffer|null>} null when the model isn't cacheable
   *   (legacy per-mesh mode, zero geometry, unknown id).
   */
  async exportModelCache(modelId) {
    const rec = this._models.get(modelId);
    const vm = this._viewer?._models?.get(modelId);
    if (!rec || !vm || !vm.merged || !vm.meshes || vm.meshes.length !== 1) return null;
    const mesh = vm.meshes[0];
    const geom = mesh.geometry;
    const pos = geom.getAttribute('position');
    if (!pos || pos.count === 0) return null;

    const entities = [];
    for (const [id, e] of rec.index._byId) entities.push([id, e.type, e.params]);
    const elementInfo = [];
    for (const [id, info] of vm.elementInfo) elementInfo.push([id, info.ifcType]);
    const elementsByType = {};
    for (const [t, ids] of vm.elementsByType) elementsByType[t] = ids;
    const edgeGeom = vm.featureEdges && vm.featureEdges[0] ? vm.featureEdges[0].geometry : null;
    const me = mesh.matrix.elements;

    return serializeModelCache({
      meta: { ...rec.meta },
      lengthScale: rec.meta.lengthScale,
      productTypes: [...(rec.index._productTypes || [])],
      anchor: [me[12], me[13], me[14]],
      position: pos.array,
      normal: geom.getAttribute('normal')?.array || null,
      color: geom.getAttribute('color')?.array || null,
      index: geom.index ? geom.index.array : null,
      table: vm.mergedTable || [],
      elementInfo,
      elementsByType,
      edgePositions: edgeGeom ? edgeGeom.getAttribute('position').array : null,
      edgesTable: vm.mergedEdgesTable || [],
      entities,
      layerIndex: rec.layerIndex ? [...rec.layerIndex.entries()] : [],
      coords: this._coordsCache.get(modelId) || null,
    });
  }

  /**
   * Register a model from a .bimcache buffer — skips parse + triangulation
   * entirely. Returns null on format/version mismatch (caller falls back to
   * the normal loadIfc path and regenerates the cache).
   *
   * @param {ArrayBuffer} cacheBuffer
   * @param {{ name?: string }} options
   * @returns {Promise<string|null>} modelId
   */
  async loadModelFromCache(cacheBuffer, options = {}) {
    const t0 = performance.now();
    const payload = deserializeModelCache(cacheBuffer);
    if (!payload || !payload.position) return null;

    const entityMap = new Map(payload.entities.map(([id, type, params]) => [id, { expressId: id, type, params }]));
    const index = new EntityIndex(entityMap);
    index._lengthScale = payload.lengthScale;
    index._productTypes = new Set(payload.productTypes || []);

    const modelId = generateModelId();
    const meta = { ...payload.meta, modelId, name: options.name || payload.meta.name };
    this._models.set(modelId, { meta, index });
    const rec = this._models.get(modelId);
    rec.layerIndex = new Map(payload.layerIndex || []);
    if (payload.coords) this._coordsCache.set(modelId, payload.coords);

    if (this._viewer) {
      this._viewer.addModelFromCache(modelId, payload, { lengthScale: payload.lengthScale });
      this._viewer._emit('modelLoaded', { modelId, stats: { ...meta } });
    }
    this._recomputeFederation();
    console.log(`[ifc-engine] loadModelFromCache: ${meta.name} in ${(performance.now() - t0).toFixed(0)} ms (${payload.position.length / 3} verts, ${meta.entityCount} entities kept)`);
    return modelId;
  }

  /**
   * Set federation mode: 'auto' (align bbox centers), 'real-coords' (respect IFC world),
   * or 'manual' (use setModelOffset).
   * @param {'auto' | 'real-coords' | 'manual'} mode
   */
  setFederationMode(mode) {
    if (mode !== 'auto' && mode !== 'real-coords' && mode !== 'manual') {
      throw new Error(`Invalid federation mode: ${mode}`);
    }
    this._federationMode = mode;
    this._recomputeFederation();
  }

  /**
   * Set explicit offset for a model (used in 'manual' mode).
   * @param {string} modelId
   * @param {[number, number, number]} offset
   */
  setModelOffset(modelId, offset) {
    this._manualOffsets.set(modelId, [offset[0], offset[1], offset[2]]);
    if (this._federationMode === 'manual') this._recomputeFederation();
  }

  /**
   * Get current world position of a model's THREE.Group.
   * Useful for inspecting federation state. No-op without canvas.
   *
   * @param {string} modelId
   * @returns {[number, number, number] | null}
   */
  getModelPosition(modelId) {
    if (!this._viewer) return null;
    const m = this._viewer._models.get(modelId);
    if (!m) return null;
    return m.group.position.toArray();
  }

  /**
   * Get metadata for a single entity. Replaces private _models.get(modelId).index.byExpressId
   * access in app vrstva and tool-executor.
   *
   * @param {string} modelId
   * @param {number} expressId
   * @returns {{ modelId, expressId, ifcType, name, guid } | null}
   */
  /** CAD layer ("hladina") of an element, or null. */
  getElementLayer(modelId, expressId) {
    const m = this._models.get(modelId);
    return (m && m.layerIndex) ? (m.layerIndex.get(Number(expressId)) || null) : null;
  }

  /** Absolute elevation offset to add to scene-local Y → authored IFC Z. */
  setModelElevationOffset(modelId, dz) {
    const m = this._models.get(modelId);
    if (m) m.elevationOffset = dz;
  }

  /**
   * Federation anchor z viewer-page bake — osy a staniční nástroje ho musí
   * znát, jinak leží na surových IFC souřadnicích mimo bake-nuté modely.
   * @param {[number,number,number]|null} anchor
   */
  setFederationAnchor(anchor) {
    if (this._viewer) this._viewer.setFederationAnchor(anchor);
  }

  getElevationOffset(modelId) {
    const m = this._models.get(modelId);
    return (m && Number.isFinite(m.elevationOffset)) ? m.elevationOffset : 0;
  }

  getEntityMeta(modelId, expressId) {
    const m = this._models.get(modelId);
    if (!m) return null;
    const entity = m.index.byExpressId(expressId);
    if (!entity) return null;
    return {
      modelId,
      expressId,
      ifcType: entity.type,
      name: extractEntityName(entity.params),
      guid: extractEntityGuid(entity.params),
    };
  }

  /**
   * Get type-bucketed entity counts for a model — used by tree UI for hierarchy.
   * Only returns IFC product types with geometry (excludes spatial containers
   * IfcSite/IfcBuilding/IfcBuildingStorey/IfcSpace, geometry primitives,
   * relationships, properties). For spatial hierarchy use a separate API in Phase 5.2+.
   *
   * @param {string} modelId
   * @returns {{ [ifcType]: { count: number, expressIds: number[] } }}
   */
  getEntityTypes(modelId) {
    const m = this._models.get(modelId);
    if (!m) return {};
    const out = {};
    const productTypes = detectProductTypes(m.index);
    for (const t of m.index.types()) {
      if (!productTypes.has(t)) continue;
      const entities = m.index.byType(t);
      out[t] = {
        count: entities.length,
        expressIds: entities.map(e => e.expressId),
      };
    }
    return out;
  }

  /** Internal: compute + apply federation offsets per current mode. */
  _recomputeFederation() {
    if (!this._viewer) return;
    // If real-world coords mode is on, re-apply georef transforms instead
    if (this._realWorldEnabled) {
      this._applyRealWorldCoords();
      return;
    }
    // Federation offsets feed group.position which lives in scene metres
    // (after group.scale = lengthScale is applied to children). Pick a centre
    // for each model in scene metres:
    //   1. First try the viewer's actual mesh world bboxes — this is robust
    //      to Civil 3D files that bake absolute coords into geometry and
    //      leave the IfcLocalPlacement chain at identity (extractCoords would
    //      return (0,0,0) for those, which collapsed federation to identity).
    //   2. Fall back to extractCoords' placement-based bboxCenter (× scale).
    const modelsCoords = new Map();
    for (const modelId of this._models.keys()) {
      const ls = this._models.get(modelId)?.meta?.lengthScale || 1;
      let centre = null;
      const vm = this._viewer._models?.get(modelId);
      if (vm && vm.meshes && vm.meshes.length > 0) {
        // Temporarily reset group to identity so mesh.matrixWorld reflects
        // only the geometry's intrinsic frame; restore after measuring.
        const g = vm.group;
        const savedPos = g.position.clone();
        g.position.set(0, 0, 0);
        g.updateMatrixWorld(true);
        let minX = Infinity, minY = Infinity, minZ = Infinity;
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        let any = false;
        for (const mesh of vm.meshes) {
          if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
          const b = mesh.geometry.boundingBox;
          if (!b || b.isEmpty()) continue;
          const wb = b.clone().applyMatrix4(mesh.matrixWorld);
          if (wb.isEmpty()) continue;
          if (wb.min.x < minX) minX = wb.min.x;
          if (wb.min.y < minY) minY = wb.min.y;
          if (wb.min.z < minZ) minZ = wb.min.z;
          if (wb.max.x > maxX) maxX = wb.max.x;
          if (wb.max.y > maxY) maxY = wb.max.y;
          if (wb.max.z > maxZ) maxZ = wb.max.z;
          any = true;
        }
        g.position.copy(savedPos);
        g.updateMatrixWorld(true);
        if (any) {
          centre = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
        }
      }
      if (!centre) {
        const raw = this.getCoords(modelId) || { bboxCenter: null };
        if (raw.bboxCenter) {
          centre = [raw.bboxCenter[0] * ls, raw.bboxCenter[1] * ls, raw.bboxCenter[2] * ls];
        }
      }
      modelsCoords.set(modelId, { bboxCenter: centre });
    }
    const offsets = computeOffsets(modelsCoords, this._federationMode, this._manualOffsets);
    for (const [modelId, offset] of offsets) {
      // offset is already in scene metres; group.position lives in metres too.
      this._viewer.applyFederationOffset(modelId, offset);
    }
  }

  /**
   * Phase 6.9.2 — Toggle real-world coords mode.
   *
   * When enabled, each model with IfcMapConversion is positioned via that
   * transform (with optional false origin subtraction for WebGL precision).
   * Models without MapConversion stay at origin.
   *
   * When disabled, federation offsets per current mode are reapplied.
   *
   * @param {boolean} enabled
   * @param {{ falseOrigin?: 'auto' | [number,number,number] | null }} [opts]
   */
  setRealWorldCoords(enabled, opts = {}) {
    this._realWorldEnabled = !!enabled;
    if (enabled) {
      let fo;
      if (Array.isArray(opts.falseOrigin)) fo = opts.falseOrigin;
      else if (opts.falseOrigin === null) fo = null;
      else fo = this._computeAutoFalseOrigin();  // default: auto
      this._falseOrigin = fo;
      this._applyRealWorldCoords();
    } else {
      this._falseOrigin = null;
      // Reset all groups + recompute regular federation
      for (const modelId of this._models.keys()) {
        if (this._viewer) this._viewer.resetGroupTransform(modelId);
      }
      this._recomputeFederation();
    }
    if (this._viewer) this._viewer.fitAll();
  }

  /** @returns {{enabled: boolean, falseOrigin: [number,number,number]|null}} */
  getRealWorldCoords() {
    return { enabled: !!this._realWorldEnabled, falseOrigin: this._falseOrigin };
  }

  _applyRealWorldCoords() {
    if (!this._viewer) return;
    for (const modelId of this._models.keys()) {
      const c = this.getCoords(modelId);
      if (c?.mapConversion) {
        this._viewer.applyGeorefTransform(modelId, c.mapConversion, this._falseOrigin);
      } else {
        // Models without MapConversion stay at default transform (origin)
        this._viewer.resetGroupTransform(modelId);
      }
    }
  }

  /**
   * Phase 6.10 — Re-apply with cross-CRS reprojection. For each model:
   *   - if model's CRS == baseCRS: identity (use mapConversion as-is)
   *   - if different CRS: reproject (eastings, northings) to base CRS
   *   - apply resulting effective MapConversion + false origin
   *
   * Async because reprojection may need to fetch CRS def from epsg.io
   * on first use of an unknown EPSG code.
   */
  async _applyRealWorldCoordsCrossCRS() {
    if (!this._viewer || !this._baseCRS) {
      this._applyRealWorldCoords();
      return;
    }
    for (const modelId of this._models.keys()) {
      const c = this.getCoords(modelId);
      if (!c?.mapConversion) {
        this._viewer.resetGroupTransform(modelId);
        continue;
      }
      const modelCRS = parseEpsgCode(c.projectedCRS?.name);
      let effectiveMc = c.mapConversion;
      if (modelCRS && modelCRS !== this._baseCRS) {
        // Reproject the MapConversion translation to base CRS
        const reprojected = await reprojectPoint(
          [c.mapConversion.eastings, c.mapConversion.northings, c.mapConversion.orthogonalHeight],
          modelCRS,
          this._baseCRS,
        );
        if (reprojected) {
          effectiveMc = {
            ...c.mapConversion,
            eastings: reprojected[0],
            northings: reprojected[1],
            orthogonalHeight: reprojected[2],
          };
        }
      }
      this._viewer.applyGeorefTransform(modelId, effectiveMc, this._falseOrigin);
    }
  }

  /**
   * Set the base CRS for federation. When real-world coords mode is on,
   * each model's MapConversion offsets are reprojected to this CRS before
   * placement. Setting null disables reprojection (each model uses its
   * own CRS literally).
   * @param {string|null} epsg — 'EPSG:5514' etc. or null
   */
  async setBaseCRS(epsg) {
    this._baseCRS = epsg ? parseEpsgCode(epsg) : null;
    if (this._realWorldEnabled) {
      await this._applyRealWorldCoordsCrossCRS();
    }
  }

  getBaseCRS() {
    return this._baseCRS;
  }

  /** Auto-detect base CRS from first model's IfcProjectedCRS.Name. */
  detectBaseCRS() {
    for (const modelId of this._models.keys()) {
      const c = this.getCoords(modelId);
      const code = parseEpsgCode(c?.projectedCRS?.name);
      if (code) return code;
    }
    return null;
  }

  /**
   * Reproject any [E, N, H] in a source CRS to the base CRS (or arbitrary
   * target CRS if specified). Convenience for app/AI tools.
   */
  async reprojectPoint(point, fromCRS, toCRS) {
    return reprojectPoint(point, fromCRS, toCRS || this._baseCRS);
  }

  /**
   * Convert point in given CRS to WGS84 lat/lon.
   * @param {[E,N,H?]} point
   * @param {string} fromCRS
   * @returns {Promise<{lat, lon}|null>}
   */
  async pointToLatLon(point, fromCRS) {
    return toLatLon(point, fromCRS);
  }

  /** Returns first MapConversion's E/N/H as auto false-origin, or [0,0,0]. */
  _computeAutoFalseOrigin() {
    for (const modelId of this._models.keys()) {
      const c = this.getCoords(modelId);
      if (c?.mapConversion) {
        const mc = c.mapConversion;
        return [mc.eastings || 0, mc.northings || 0, mc.orthogonalHeight || 0];
      }
    }
    return [0, 0, 0];
  }

  /** Raycast at client coords; returns [x,y,z] or null. No-op without canvas. */
  raycastPoint(clientX, clientY) {
    if (!this._viewer) return null;
    return this._viewer.raycastPoint(clientX, clientY);
  }

  /** Distance between two 3D points. */
  measureDistance(p1, p2) {
    if (!this._viewer) return 0;
    return this._viewer.measureDistance(p1, p2);
  }

  /** Angle at vertex p2 in degrees. */
  measureAngle(p1, p2, p3) {
    if (!this._viewer) return 0;
    return this._viewer.measureAngle(p1, p2, p3);
  }

  /** Polygon area. */
  measureArea(points) {
    if (!this._viewer) return 0;
    return this._viewer.measureArea(points);
  }

  /** Lazy MeasureVisuals access. */
  getMeasureVisuals() {
    if (!this._viewer) return null;
    return this._viewer.getMeasureVisuals();
  }
  showMeasureSnapPreview(point, type) {
    if (this._viewer) this._viewer.showMeasureSnapPreview(point, type);
  }
  hideMeasureSnapPreview() {
    if (this._viewer) this._viewer.hideMeasureSnapPreview();
  }
  snapToVertex(clientX, clientY, thresholdPx) {
    return this._viewer ? this._viewer.snapToVertex(clientX, clientY, thresholdPx) : null;
  }
  /** Phase 6.6.1: multi-type snap */
  snapAt(clientX, clientY, opts) {
    return this._viewer ? this._viewer.snapAt(clientX, clientY, opts) : null;
  }
  measureFaceAreaAtClient(clientX, clientY) {
    return this._viewer ? this._viewer.measureFaceAreaAtClient(clientX, clientY) : null;
  }

  /** Přidá měření do registru engine; vrací id `ms_<n>`. */
  addMeasurement(spec) {
    return this._viewer ? this._viewer.addMeasurement(spec) : null;
  }
  /** Seznam měření (kopie). */
  getMeasurements() {
    return this._viewer ? this._viewer.getMeasurements() : [];
  }
  /** Odebere měření dle id. */
  removeMeasurement(id) {
    if (this._viewer) this._viewer.removeMeasurement(id);
  }
  /** Odebere všechna měření. */
  clearMeasurements() {
    if (this._viewer) this._viewer.clearMeasurements();
  }
  /** Nastaví viditelnost měření. */
  setMeasurementVisible(id, visible) {
    if (this._viewer) this._viewer.setMeasurementVisible(id, visible);
  }
  /** Aktualizuje měnitelné vlastnosti měření (label). */
  updateMeasurement(id, patch) {
    if (this._viewer) this._viewer.updateMeasurement(id, patch);
  }

  /** Cleanup all state. */
  dispose() {
    if (this._viewer) this._viewer.dispose();
    this._models.clear();
    this._propsCache = null;
    this._relatedDataCache = null;
    this._coordsCache.clear();
    this._manualOffsets.clear();
  }

  // --- private ---

  /**
   * Index the file bytes in the parser worker. The buffer is transferred
   * there and back (zero copy); the result is a StepByteIndex.
   *
   * Watchdog: instead of a fixed 60 s budget (a 1 GB file legitimately lexes
   * for longer on a slow machine) the worker must show signs of life — a
   * progress heartbeat every ~8 MiB of input, i.e. every ~0.1 s on the main
   * thread of a laptop — and the timer restarts on each message. It only
   * fires after PARSE_IDLE_TIMEOUT_MS without any message, which covers
   * worker start-up, the final lookup/transfer phase and GC pauses with a
   * wide margin, and still catches a crashed or wedged worker.
   *
   * @param {Uint8Array} bytes — view over the whole buffer to transfer
   * @returns {Promise<StepByteIndex>}
   */
  _parseInWorker(bytes) {
    return new Promise((resolve, reject) => {
      const worker = new Worker(this._workerUrl, { type: 'module' });
      let timer = null;
      let lastProgress = -1;
      const stop = () => {
        clearTimeout(timer);
        timer = null;
        worker.terminate();
      };
      const arm = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          stop();
          const at = lastProgress < 0 ? 'before the first progress message' : `at ${(lastProgress / 1048576).toFixed(0)} MB`;
          reject(new Error(`parser worker produced no progress for ${PARSE_IDLE_TIMEOUT_MS / 1000}s (${at})`));
        }, PARSE_IDLE_TIMEOUT_MS);
      };

      worker.onmessage = (e) => {
        const msg = e.data;
        if (msg && msg.progress) {
          lastProgress = msg.done;
          arm();
          return;
        }
        stop();
        if (msg && msg.ok) {
          try {
            resolve(StepByteIndex.fromTransferable(msg.bytes, msg.fields));
          } catch (err) {
            reject(err);
          }
        } else {
          reject(new Error(msg?.error || 'worker returned not-ok'));
        }
      };
      worker.onerror = (e) => {
        stop();
        reject(new Error(e.message || 'worker error'));
      };
      arm();
      // A SharedArrayBuffer is shared with the worker, never transferred.
      if (isSharedView(bytes)) {
        worker.postMessage({ cmd: 'parse', bytes: bytes.buffer });
      } else {
        worker.postMessage({ cmd: 'parse', bytes: bytes.buffer }, [bytes.buffer]);
      }
    });
  }


}

// Phase 6.2.2 — categorical color palette for color-by-property.
// 15 distinct hues, picked for visual separation and reasonable contrast on
// the dark scene background. Empty values fall back to UNKNOWN_COLOR (gray).
const COLOR_PALETTE = [
  0xef4444, 0x3b82f6, 0x10b981, 0xf59e0b, 0x8b5cf6,
  0xec4899, 0x06b6d4, 0x84cc16, 0xf97316, 0x6366f1,
  0xa855f7, 0x14b8a6, 0xeab308, 0x22c55e, 0xd946ef,
];
const UNKNOWN_COLOR = 0x6b7280;

function _findPropertyValue(props, psetFilter, propLower) {
  for (const pset of props.propertySets) {
    if (psetFilter && pset.name.toLowerCase() !== psetFilter) continue;
    for (const p of pset.properties) {
      if (p.name.toLowerCase() === propLower) return p.value;
    }
  }
  return null;
}

function _matchPsetFilter(props, filter) {
  const propName = String(filter.property || '').toLowerCase();
  const psetFilter = filter.pset ? String(filter.pset).toLowerCase() : null;
  for (const pset of props.propertySets) {
    if (psetFilter && pset.name.toLowerCase() !== psetFilter) continue;
    for (const p of pset.properties) {
      if (p.name.toLowerCase() !== propName) continue;
      return _matchOp(p.value, filter.op, filter.value);
    }
  }
  return filter.op === 'notExists';
}

function _matchOp(actual, op, expected) {
  if (op === 'exists') return actual !== null && actual !== undefined;
  if (op === 'notExists') return actual === null || actual === undefined;
  if (actual === null || actual === undefined) return false;
  if (op === 'eq') return String(actual) === String(expected);
  if (op === 'ne') return String(actual) !== String(expected);
  if (op === 'contains') return String(actual).toLowerCase().includes(String(expected).toLowerCase());
  const a = Number(actual), b = Number(expected);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  if (op === 'gt') return a > b;
  if (op === 'lt') return a < b;
  if (op === 'gte') return a >= b;
  if (op === 'lte') return a <= b;
  return false;
}

// Re-export AI tool integration surface — BIM_checker imports from here.
export { TOOL_DEFINITIONS } from './ai-tools/tool-defs.js';
export { createExecutor } from './ai-tools/tool-executor.js';

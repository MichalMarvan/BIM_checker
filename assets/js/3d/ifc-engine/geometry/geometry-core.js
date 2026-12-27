// Walks IFC Representation tree → dispatches geometry items by type → assembles
// per-entity result with world matrix.
//
// Dispatched geometry types (Phase 2):
//   - IFCTRIANGULATEDFACESET (Revit, IFC4 face sets)
//   - IFCFACETEDBREP (Tekla)
//   - IFCSHELLBASEDSURFACEMODEL (Civil 3D)
//   - IFCPOLYGONALFACESET (modern n-gon face set)
//   - IFCEXTRUDEDAREASOLID (Revit + Tekla — extruded profiles)
//
// Container types unwrapped during traversal:
//   - IFCMAPPEDITEM (instance reference with transform)
//   - IFCBOOLEANRESULT / IFCBOOLEANCLIPPINGRESULT (CSG — Phase 2 stub:
//     uses FirstOperand only, ignores SecondOperand subtraction)

import * as THREE from '../../../vendor/three/three.module.js';
import { splitParams } from '../parser/step-parser.js';
import { resolvePlacement } from './placement.js';
import {
  triangulatedFaceSetToGeometry,
  facetedBrepToGeometry,
  shellBasedSurfaceModelToGeometry,
  polygonalFaceSetToGeometry,
  extrudedAreaSolidToGeometry,
  resolveMappedItem,
} from './mesh-types.js';
import { revolvedAreaSolidToGeometry, sweptAreaSolidToGeometry, sweptDiskSolidToGeometry, taperedExtrusionToGeometry } from './lofted-solids.js';
import { sectionedSolidHorizontalToGeometry } from './sectioned-solid.js';
import { booleanRoot, cutOpenings, evaluateBoolean, openingsOf } from './boolean-tree.js';
import { fixedReferenceSweptAreaSolidToGeometry, triangulatedIrregularNetworkToGeometry } from './swept-extra.js';
import { advancedBrepToGeometry, boundedSurfaceToGeometry, faceBasedSurfaceModelToGeometry, csgPrimitiveToGeometry } from './advanced-brep.js';
import { parseRef, parseRefList } from './step-helpers.js';

/**
 * Build BufferGeometry for a single leaf geometry entity (no container types).
 *
 * `useCache` — set on the IfcMappedItem path: Revit/Tekla exports instance the
 * same IfcRepresentationMap thousands of times (furniture, fixtures, bolts),
 * and re-triangulating + re-welding the source per instance dominated load
 * time on large files. The first build is stored on the index and returned
 * as-is; later hits return a clone (own typed arrays, so downstream matrix
 * bakes can't corrupt siblings). index.js drops the cache after compact().
 *
 * @returns {THREE.BufferGeometry | null}
 */
function buildLeafGeometry(entityIndex, itemExpressId, useCache = false, build = buildLeafGeometryUncached) {
  if (useCache) {
    let cache = entityIndex._leafGeomCache;
    if (!cache) cache = entityIndex._leafGeomCache = new Map();
    if (cache.has(itemExpressId)) {
      const cached = cache.get(itemExpressId);
      if (!cached) return null;
      // Merged pipeline only reads leaf buffers (bakes copies), so instances
      // can share one geometry. The legacy per-mesh path bakes matrices INTO
      // the buffers later — there every instance needs its own copy.
      return entityIndex._shareLeafGeometry ? cached : cached.clone();
    }
    const geom = build(entityIndex, itemExpressId);
    if (geom) geom.userData.leafId = itemExpressId;
    cache.set(itemExpressId, geom);
    return geom;
  }
  return build(entityIndex, itemExpressId);
}

function buildLeafGeometryUncached(entityIndex, itemExpressId) {
  const entity = entityIndex.byExpressId(itemExpressId);
  if (!entity) return null;
  switch (entity.type) {
    case 'IFCTRIANGULATEDFACESET':
      return triangulatedFaceSetToGeometry(entityIndex, itemExpressId);
    case 'IFCFACETEDBREP':
      return facetedBrepToGeometry(entityIndex, itemExpressId);
    case 'IFCSHELLBASEDSURFACEMODEL':
      return shellBasedSurfaceModelToGeometry(entityIndex, itemExpressId);
    case 'IFCPOLYGONALFACESET':
      return polygonalFaceSetToGeometry(entityIndex, itemExpressId);
    case 'IFCEXTRUDEDAREASOLID':
      return extrudedAreaSolidToGeometry(entityIndex, itemExpressId);
    case 'IFCEXTRUDEDAREASOLIDTAPERED':
      return taperedExtrusionToGeometry(entityIndex, itemExpressId);
    case 'IFCREVOLVEDAREASOLID':
    case 'IFCREVOLVEDAREASOLIDTAPERED':
      return revolvedAreaSolidToGeometry(entityIndex, itemExpressId);
    case 'IFCSWEPTDISKSOLID':
    case 'IFCSWEPTDISKSOLIDPOLYGONAL':
      return sweptDiskSolidToGeometry(entityIndex, itemExpressId);
    case 'IFCSECTIONEDSOLIDHORIZONTAL':
      return sectionedSolidHorizontalToGeometry(entityIndex, itemExpressId);
    case 'IFCFIXEDREFERENCESWEPTAREASOLID':
      return fixedReferenceSweptAreaSolidToGeometry(entityIndex, itemExpressId) || sweptAreaSolidToGeometry(entityIndex, itemExpressId);
    case 'IFCSURFACECURVESWEPTAREASOLID':
    case 'IFCDIRECTRIXDERIVEDREFERENCESWEPTAREASOLID':
      return sweptAreaSolidToGeometry(entityIndex, itemExpressId);
    case 'IFCTRIANGULATEDIRREGULARNETWORK':
      return triangulatedIrregularNetworkToGeometry(entityIndex, itemExpressId);
    case 'IFCFACETEDBREPWITHVOIDS':
    case 'IFCADVANCEDBREPWITHVOIDS':
    case 'IFCADVANCEDBREP':
      return advancedBrepToGeometry(entityIndex, itemExpressId);
    case 'IFCFACEBASEDSURFACEMODEL':
      return faceBasedSurfaceModelToGeometry(entityIndex, itemExpressId);
    case 'IFCCURVEBOUNDEDPLANE':
    case 'IFCCURVEBOUNDEDSURFACE':
    case 'IFCRECTANGULARTRIMMEDSURFACE':
    case 'IFCBSPLINESURFACEWITHKNOTS':
    case 'IFCRATIONALBSPLINESURFACEWITHKNOTS':
    case 'IFCFACESURFACE':
    case 'IFCADVANCEDFACE':
      return boundedSurfaceToGeometry(entityIndex, itemExpressId);
    case 'IFCCSGSOLID':
      return booleanRoot(entityIndex, itemExpressId)
        ? evaluateBoolean(entityIndex, itemExpressId, buildLeafGeometryUncached)?.geometry || null
        : csgPrimitiveToGeometry(entityIndex, itemExpressId);
    case 'IFCBLOCK':
    case 'IFCRIGHTCIRCULARCYLINDER':
    case 'IFCSPHERE':
    case 'IFCRIGHTCIRCULARCONE':
    case 'IFCRECTANGULARPYRAMID':
      return csgPrimitiveToGeometry(entityIndex, itemExpressId);
    default:
      return null;
  }
}

/**
 * Resolve the "FirstOperand" of a Boolean result entity to a leaf id.
 * Recursively unwraps nested booleans. Last resort for operands no boolean
 * path can evaluate: the body is visible, only not cut.
 */
function unwrapBooleanFirstOperand(entityIndex, expressId, visited = new Set()) {
  if (visited.has(expressId)) return null;
  visited.add(expressId);
  const e = entityIndex.byExpressId(expressId);
  if (!e) return null;
  const root = booleanRoot(entityIndex, expressId);
  if (!root) return expressId;
  const parts = splitParams(entityIndex.byExpressId(root).params);
  // (Operator, FirstOperand, SecondOperand)
  const firstId = parseRef(parts[1]);
  if (!firstId) return null;
  return unwrapBooleanFirstOperand(entityIndex, firstId, visited);
}

/**
 * Walk an Items list, expanding IFCMAPPEDITEM and IFCBOOLEANRESULT containers,
 * and push every leaf geometry to `out` with its accumulated local matrix.
 *
 * @param {EntityIndex} entityIndex
 * @param {number[]} itemRefs
 * @param {THREE.Matrix4} parentMatrix — pre-composed transforms from outer maps
 * @param {Array<{bufferGeometry, bbox, color}>} out
 * @param {number} depth — recursion guard
 */
function expandItems(entityIndex, itemRefs, parentMatrix, out, diagnostics, depth = 0, inMapped = false) {
  if (depth > 8) {
    diagnostics.recursionLimitCount += 1;
    return;
  }
  for (const itemRef of itemRefs) {
    const item = entityIndex.byExpressId(itemRef);
    if (!item) {
      diagnostics.invalidReferenceCount += 1;
      continue;
    }

    // IFCMAPPEDITEM → recurse into mapped representation with combined matrix
    if (item.type === 'IFCMAPPEDITEM') {
      const resolved = resolveMappedItem(entityIndex, itemRef);
      if (!resolved) {
        // A MappingSource that points at a non-existent entity (buildingSMART
        // gherkin fixtures: IFCMAPPEDITEM(#2198,...) with no #2198) is a broken
        // file, not an unsupported representation type.
        const sourceRef = parseRef(splitParams(item.params)[0]);
        if (sourceRef && !entityIndex.byExpressId(sourceRef)) diagnostics.invalidReferenceCount += 1;
        else diagnostics.unsupportedRepresentationTypes.add(item.type);
        continue;
      }
      const childMatrix = parentMatrix.clone().multiply(resolved.matrix);
      expandItems(entityIndex, resolved.innerItemRefs, childMatrix, out, diagnostics, depth + 1, true);
      continue;
    }

    if (booleanRoot(entityIndex, itemRef)) {
      let empty = false;
      const csgGeom = buildLeafGeometry(entityIndex, itemRef, inMapped, () => {
        const result = evaluateBoolean(entityIndex, itemRef, buildLeafGeometryUncached);
        empty = !!result && !result.geometry;
        return result?.geometry || null;
      });
      if (empty) continue;
      if (csgGeom) {
        diagnostics.exactBooleanDifferenceCount += 1;
        csgGeom.computeBoundingBox();
        // parentMatrix travels with the item instead of being baked into the
        // vertex buffer, which keeps Float32 positions small even when the
        // map places the shape at absolute world coordinates.
        out.push({
          bufferGeometry: csgGeom,
          bbox: csgGeom.boundingBox,
          color: entityIndex._styleIndex?.get(itemRef),
          parentMatrix: parentMatrix.equals(_IDENTITY) ? null : parentMatrix.clone(),
        });
        continue;
      }
      const leafId = unwrapBooleanFirstOperand(entityIndex, itemRef);
      if (!leafId) {
        diagnostics.unsupportedRepresentationTypes.add(item.type);
        continue;
      }
      // Keeping FirstOperand makes the element visible but only approximate;
      // surface that fact to callers instead of hiding it.
      diagnostics.fallbackGeometryCount += 1;
      expandItems(entityIndex, [leafId], parentMatrix, out, diagnostics, depth + 1, inMapped);
      continue;
    }

    // Leaf geometry — cache/instance when reached through an IfcMappedItem
    const geom = buildLeafGeometry(entityIndex, itemRef, inMapped);
    if (!geom) {
      diagnostics.unsupportedRepresentationTypes.add(item.type);
      continue;
    }
    geom.computeBoundingBox();
    const color = entityIndex._styleIndex?.get(itemRef);
    out.push({
      bufferGeometry: geom,
      bbox: geom.boundingBox,
      color,
      parentMatrix: parentMatrix.equals(_IDENTITY) ? null : parentMatrix.clone(),
    });
  }
}

const _IDENTITY = new THREE.Matrix4();

/**
 * Build geometry for a single IFC product entity (IfcMember, IfcWall, IfcSlab, etc.).
 *
 * Returns null only if the entity has no Representation. If Representation
 * exists but yields no items (unsupported geometry types), returns
 * { matrix, items: [] }.
 *
 * IfcProduct attribute order: GlobalId(0), OwnerHistory(1), Name(2), Description(3),
 *                              ObjectType(4), ObjectPlacement(5), Representation(6), Tag(7), ...
 *
 * @param {EntityIndex} entityIndex
 * @param {number} productExpressId
 * @returns {{ matrix: THREE.Matrix4, items: Array<{ bufferGeometry, bbox, color }>, diagnostics: object } | null}
 */
export function buildEntityGeometry(entityIndex, productExpressId) {
  const built = buildUncutGeometry(entityIndex, productExpressId);
  if (built?.items.length) {
    const openings = openingsOf(entityIndex, productExpressId)
      .map(id => buildUncutGeometry(entityIndex, id, true))
      .filter(Boolean);
    if (openings.length) cutOpenings(built, openings);
  }
  return built;
}

/** `asOpening` skips 'Reference' bodies: those are already cut out of the element. */
function buildUncutGeometry(entityIndex, productExpressId, asOpening = false) {
  const entity = entityIndex.byExpressId(productExpressId);
  if (!entity) return null;

  const parts = splitParams(entity.params);
  const placementId = parseRef(parts[5]);
  const representationId = parseRef(parts[6]);
  if (!representationId) return null;

  const repShape = entityIndex.byExpressId(representationId);
  if (!repShape || repShape.type !== 'IFCPRODUCTDEFINITIONSHAPE') return null;
  const repShapeParts = splitParams(repShape.params);
  // IFCPRODUCTDEFINITIONSHAPE(Name, Description, Representations) — Representations at index 2
  const shapeRepRefs = parseRefList(repShapeParts[2]);

  const items = [];
  const diagnostics = {
    unsupportedRepresentationTypes: new Set(),
    fallbackGeometryCount: 0,
    exactBooleanDifferenceCount: 0,
    recursionLimitCount: 0,
    invalidReferenceCount: 0,
  };
  let ctxScale = null;
  for (const shapeRepRef of shapeRepRefs) {
    const shapeRep = entityIndex.byExpressId(shapeRepRef);
    if (!shapeRep || shapeRep.type !== 'IFCSHAPEREPRESENTATION') continue;
    // IFCSHAPEREPRESENTATION(ContextOfItems, RepresentationIdentifier, RepresentationType, Items)
    const sParts = splitParams(shapeRep.params);
    // Filter to body-like representations to avoid loading IfcBoundingBox /
    // 'Axis' / 'FootPrint' alongside Body — those bloat the scene with lines.
    const repIdRaw = sParts[1] || '';
    const repTypeRaw = sParts[2] || '';
    if (/'Axis'|'FootPrint'|'Box'|'Annotation'|'Profile'/.test(repIdRaw)) continue;
    if (/'BoundingBox'|'Curve2D'|'Point'/.test(repTypeRaw)) continue;
    if (asOpening && repIdRaw.includes("'Reference'")) continue;
    // Mixed-unit merged files: remember which context this product draws in
    // (first body rep wins — a product's reps share their source context).
    if (ctxScale === null && entityIndex._ctxScaleMap) {
      const ctxRef = parseRef(sParts[0]);
      const s = ctxRef !== null ? entityIndex._ctxScaleMap.get(ctxRef) : undefined;
      if (typeof s === 'number') ctxScale = s;
    }
    const itemRefs = parseRefList(sParts[3]);
    expandItems(entityIndex, itemRefs, new THREE.Matrix4(), items, diagnostics);
  }

  const matrix = placementId ? resolvePlacement(entityIndex, placementId) : new THREE.Matrix4();
  // Per-context unit correction (merged mm+m files): the viewer applies the
  // global lengthScale to the whole model group, so a product whose context
  // was authored in different units gets the outermost ratio here. Placement
  // translation and geometry are both in source units — one uniform scale on
  // the assembled matrix converts the entire product.
  if (ctxScale !== null) {
    const globalScale = entityIndex._lengthScale || 1;
    if (globalScale > 0 && Math.abs(ctxScale - globalScale) / globalScale > 1e-9) {
      matrix.premultiply(new THREE.Matrix4().makeScale(
        ctxScale / globalScale, ctxScale / globalScale, ctxScale / globalScale));
    }
  }
  return { matrix, items, diagnostics };
}

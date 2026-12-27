// Phase 6.14.3 — Extract IFC4 IfcWorkSchedule from a loaded model.
//
// IFC schema:
//   IfcWorkSchedule (subtype of IfcWorkControl, IfcControl)
//     IsNestedBy → IfcTask (via IfcRelNests, OR
//                IfcRelAssignsToControl with RelatingControl = workSchedule)
//   IfcTask
//     TaskTime: optional IfcTaskTime with ScheduleStart, ScheduleFinish
//     IsNestedBy → child IfcTask (subtasks)

import { splitParams } from '../parser/step-parser.js';
import { parseRef, parseRefList } from '../geometry/step-helpers.js';
import { extractEntityGuid, extractEntityName } from '../parser/entity-name.js';
import { generateScheduleId } from './schedule-store.js';

function unquoteString(raw) {
  if (!raw || raw === '$' || raw === '*') return null;
  const m = raw.match(/^'(.*)'$/s);
  return m ? m[1] : null;
}

function isoFromIfcDateTime(raw) {
  // IFC date strings: '2026-01-15T08:00:00' typically. Slice to YYYY-MM-DD.
  const s = unquoteString(raw);
  if (!s) return null;
  return s.slice(0, 10);
}

/**
 * Build reverse IfcRelNests index for IFC schedule traversal.
 */
function buildNestsIndex(entityIndex) {
  const map = new Map();
  for (const rel of entityIndex.byType('IfcRelNests')) {
    const parts = splitParams(rel.params);
    const parent = parseRef(parts[4]);
    const children = parseRefList(parts[5]);
    if (parent === null || parent === undefined) continue;
    let arr = map.get(parent);
    if (!arr) { arr = []; map.set(parent, arr); }
    arr.push(...children);
  }
  return map;
}

/** Build IfcRelAssignsToControl reverse index: control → assigned objects. */
function buildAssignsToControlIndex(entityIndex) {
  const map = new Map();
  for (const rel of entityIndex.byType('IfcRelAssignsToControl')) {
    const parts = splitParams(rel.params);
    // RelatedObjects (parts[4]), RelatingControl (parts[6])
    const relatedObjs = parseRefList(parts[4]);
    const control = parseRef(parts[6]);
    if (control === null || control === undefined) continue;
    let arr = map.get(control);
    if (!arr) { arr = []; map.set(control, arr); }
    arr.push(...relatedObjs);
  }
  return map;
}

/**
 * GUIDs of the elements of tasks: results of a task (IfcRelAssignsToProduct, the element is the relating
 * side) and what it works with (IfcRelAssignsToProcess, the task is the relating side).
 */
function buildElementsIndex(entityIndex) {
  const map = new Map();
  const put = (taskId, elementId) => {
    const element = entityIndex.byExpressId(elementId);
    const guid = element && extractEntityGuid(element.params);
    if (guid) map.set(taskId, [...(map.get(taskId) || []), guid]);
  };
  for (const [type, taskIsRelated] of [['IfcRelAssignsToProduct', true], ['IfcRelAssignsToProcess', false]]) {
    for (const rel of entityIndex.byType(type)) {
      const parts = splitParams(rel.params);
      const relating = parseRef(parts[6]);
      for (const related of parseRefList(parts[4])) put(...(taskIsRelated ? [related, relating] : [relating, related]));
    }
  }
  return map;
}

/** Get TaskTime entity referenced from an IfcTask. */
function getTaskTime(entityIndex, taskExpressId) {
  const task = entityIndex.byExpressId(taskExpressId);
  if (!task) return null;
  // IfcTask params (IFC4): GlobalId, OwnerHistory, Name, Description, ObjectType, Identification,
  //   LongDescription, Status, WorkMethod, IsMilestone, Priority, TaskTime, PredefinedType
  const parts = splitParams(task.params);
  const taskTimeRef = parseRef(parts[11]);
  if (!taskTimeRef) return null;
  const taskTime = entityIndex.byExpressId(taskTimeRef);
  if (!taskTime || !taskTime.type.startsWith('IFCTASKTIME')) return null;
  return taskTime;
}

function getTaskDates(entityIndex, taskExpressId) {
  const taskTime = getTaskTime(entityIndex, taskExpressId);
  if (!taskTime) return { start: null, end: null };
  const parts = splitParams(taskTime.params);
  // IfcTaskTime params (subset, IFC4):
  //   Name, DataOrigin, UserDefinedDataOrigin, DurationType, ScheduleDuration,
  //   ScheduleStart, ScheduleFinish, ScheduleContour, ...
  return {
    start: isoFromIfcDateTime(parts[5]),
    end: isoFromIfcDateTime(parts[6]),
  };
}

/** List IfcWorkSchedule entities in an entityIndex. */
export function findIfcWorkSchedules(entityIndex) {
  return entityIndex.byType('IfcWorkSchedule').map(e => ({
    expressId: e.expressId,
    name: extractEntityName(e.params) || `WorkSchedule #${e.expressId}`,
  }));
}

/**
 * Parse a specific IfcWorkSchedule into the Schedule shape used by the
 * timeline panel. Tasks are walked through IfcRelAssignsToControl + IfcRelNests.
 *
 * @param {EntityIndex} entityIndex
 * @param {number} workScheduleExpressId
 * @returns {Schedule | null}
 */
export function parseIfcWorkSchedule(entityIndex, workScheduleExpressId) {
  const ws = entityIndex.byExpressId(workScheduleExpressId);
  if (!ws || ws.type !== 'IFCWORKSCHEDULE') return null;
  const name = extractEntityName(ws.params) || 'IfcWorkSchedule';

  const nests = buildNestsIndex(entityIndex);
  const assigns = buildAssignsToControlIndex(entityIndex);
  const elements = buildElementsIndex(entityIndex);

  // Top-level tasks come via either IfcRelAssignsToControl OR IfcRelNests
  // from the IfcWorkSchedule.
  const topTasks = [
    ...(assigns.get(workScheduleExpressId) || []),
    ...(nests.get(workScheduleExpressId) || []),
  ];

  const visited = new Set();
  const tasks = [];
  let projectStart = null, projectEnd = null;

  function walkTask(taskId, parentTaskId) {
    if (visited.has(taskId)) return;
    visited.add(taskId);
    const task = entityIndex.byExpressId(taskId);
    if (!task || task.type !== 'IFCTASK') return;
    const taskName = extractEntityName(task.params) || `Task #${taskId}`;
    const { start, end } = getTaskDates(entityIndex, taskId);
    if (start && end) {
      tasks.push({
        id: String(taskId),
        name: taskName,
        parentId: parentTaskId ? String(parentTaskId) : null,
        start, end,
        elements: elements.get(taskId) || [],
      });
      if (!projectStart || start < projectStart) projectStart = start;
      if (!projectEnd || end > projectEnd) projectEnd = end;
    }
    // Recurse into nested tasks
    for (const childId of nests.get(taskId) || []) {
      walkTask(childId, taskId);
    }
  }

  for (const tId of topTasks) walkTask(tId, null);

  if (tasks.length === 0) return null;

  return {
    id: generateScheduleId(),
    name,
    createdAt: Date.now(),
    projectStart,
    projectEnd,
    tasks,
  };
}

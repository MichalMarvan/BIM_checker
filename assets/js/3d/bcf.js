/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
// BCF 2.1 topics (buildingSMART markup.xsd and visinfo.xsd): writing, reading and camera conversion.
// Cameras are kept in IFC coordinates (metres, Z up), so they do not depend on where the scene
// of the current session has its origin.

export const VERSION_FILE = '<?xml version="1.0" encoding="UTF-8"?>\n<Version VersionId="2.1"><DetailedVersion>2.1</DetailedVersion></Version>';
export const VIEWPOINT_FILE = 'viewpoint.bcfv';

const DEFAULT_AUTHOR = 'BIM Checker';
const DEFAULT_DISTANCE = 10;
const IFC_GUID = /^[0-9A-Za-z_$]{22}$/;

const NOT_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g;

const escape = value => String(value ?? '').replace(NOT_XML, '').replace(/[&<>"]/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'
})[char]);
const element = (name, value) => `<${name}>${escape(value)}</${name}>`;
const optional = (name, value) => (value ? element(name, value) : '');
const vector = (name, [x, y, z]) => `<${name}><X>${x}</X><Y>${y}</Y><Z>${z}</Z></${name}>`;

function dateTime(value) {
    const date = new Date(value || Date.now());
    return (Number.isNaN(date.getTime()) ? new Date() : date).toISOString();
}

/**
 * @param {object} issue - guid, title, description, priority, status, assignee, author, created,
 *   comments [{guid, text, author, date}], camera (see cameraToIfc), components [IfcGloballyUniqueId],
 *   snapshotFile name of a picture in the topic folder
 * @returns {{markup: string, viewpoint: string|null}} contents of markup.bcf and VIEWPOINT_FILE
 */
export function writeTopic(issue) {
    const components = (issue.components || []).filter(guid => IFC_GUID.test(guid));
    const viewpointGuid = issue.camera || components.length || issue.snapshotFile ? issue.viewpointGuid || crypto.randomUUID() : null;
    const comments = (issue.comments || []).map(comment => `<Comment Guid="${escape(comment.guid || crypto.randomUUID())}">`
        + element('Date', dateTime(comment.date || issue.created))
        + element('Author', comment.author || DEFAULT_AUTHOR)
        + element('Comment', comment.text)
        + (viewpointGuid ? `<Viewpoint Guid="${viewpointGuid}"/>` : '')
        + '</Comment>');

    const markup = '<?xml version="1.0" encoding="UTF-8"?>\n<Markup>'
        + `<Topic Guid="${escape(issue.guid)}" TopicType="Issue" TopicStatus="${escape(issue.status || 'Open')}">`
        + element('Title', issue.title)
        + optional('Priority', issue.priority)
        + element('CreationDate', dateTime(issue.created))
        + element('CreationAuthor', issue.author || DEFAULT_AUTHOR)
        + optional('AssignedTo', issue.assignee)
        + optional('Description', issue.description)
        + `</Topic>${comments.join('')}`
        + (viewpointGuid ? `<Viewpoints Guid="${viewpointGuid}">${element('Viewpoint', VIEWPOINT_FILE)}${optional('Snapshot', issue.snapshotFile)}</Viewpoints>` : '')
        + '</Markup>';
    return { markup, viewpoint: viewpointGuid ? writeViewpoint(viewpointGuid, issue.camera, components) : null };
}

function writeViewpoint(guid, camera, components) {
    const selection = components.length
        ? `<Components><Selection>${components.map(id => `<Component IfcGuid="${id}"/>`).join('')}</Selection><Visibility DefaultVisibility="true"/></Components>`
        : '';
    return `<?xml version="1.0" encoding="UTF-8"?>\n<VisualizationInfo Guid="${guid}">${selection}${camera ? writeCamera(camera) : ''}</VisualizationInfo>`;
}

function writeCamera(camera) {
    const pose = vector('CameraViewPoint', camera.position) + vector('CameraDirection', camera.direction) + vector('CameraUpVector', camera.up);
    if (camera.projection === 'orthographic') {
        return `<OrthogonalCamera>${pose}${element('ViewToWorldScale', camera.viewHeight || camera.distance || DEFAULT_DISTANCE)}</OrthogonalCamera>`;
    }
    // The schema of BCF 2.1 allows 45 to 60 degrees only.
    return `<PerspectiveCamera>${pose}${element('FieldOfView', Math.min(60, Math.max(45, camera.fov || 50)))}</PerspectiveCamera>`;
}

const childText = (parent, name) => Array.from(parent?.children || []).find(child => child.localName === name)?.textContent || '';

/**
 * @param {string} markup - contents of markup.bcf
 * @param {(name: string) => string|null} readFile - other files of the topic folder
 * @returns {object|null} issue in the shape writeTopic() takes, null when there is no topic
 */
export function readTopic(markup, readFile) {
    const doc = new DOMParser().parseFromString(markup, 'text/xml');
    const topic = doc.querySelector('Topic');
    if (!topic) {
        return null;
    }
    const issue = {
        guid: topic.getAttribute('Guid') || crypto.randomUUID(),
        title: childText(topic, 'Title') || 'BCF',
        description: childText(topic, 'Description'),
        priority: childText(topic, 'Priority') || 'Normal',
        status: topic.getAttribute('TopicStatus') || 'Open',
        assignee: childText(topic, 'AssignedTo'),
        author: childText(topic, 'CreationAuthor'),
        created: childText(topic, 'CreationDate') || new Date().toISOString(),
        comments: Array.from(doc.documentElement.children).filter(child => child.localName === 'Comment').map(comment => ({
            guid: comment.getAttribute('Guid'),
            text: childText(comment, 'Comment'),
            author: childText(comment, 'Author'),
            date: childText(comment, 'Date')
        }))
    };
    const reference = Array.from(doc.documentElement.children).find(child => child.localName === 'Viewpoints');
    const snapshotFile = childText(reference, 'Snapshot');
    if (snapshotFile) {
        issue.snapshotFile = snapshotFile;
    }
    const viewpoint = reference && readFile(childText(reference, 'Viewpoint') || VIEWPOINT_FILE);
    if (viewpoint) {
        Object.assign(issue, { viewpointGuid: reference.getAttribute('Guid') }, readViewpoint(viewpoint));
    }
    return issue;
}

function readViewpoint(xml) {
    const doc = new DOMParser().parseFromString(xml, 'text/xml');
    const components = Array.from(doc.querySelectorAll('Selection > Component'), node => node.getAttribute('IfcGuid')).filter(Boolean);
    const node = doc.querySelector('PerspectiveCamera, OrthogonalCamera');
    if (!node) {
        return { components };
    }
    const read = name => {
        const point = Array.from(node.children).find(child => child.localName === name);
        return ['X', 'Y', 'Z'].map(axis => Number(childText(point, axis)));
    };
    const camera = { position: read('CameraViewPoint'), direction: read('CameraDirection'), up: read('CameraUpVector') };
    if (node.localName === 'OrthogonalCamera') {
        Object.assign(camera, { projection: 'orthographic', viewHeight: Number(childText(node, 'ViewToWorldScale')) });
    } else {
        Object.assign(camera, { projection: 'perspective', fov: Number(childText(node, 'FieldOfView')) });
    }
    return { components, camera };
}

const subtract = (a, b) => a.map((value, i) => value - b[i]);
const add = (a, b, factor = 1) => a.map((value, i) => value + b[i] * factor);
const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);
const normalize = a => a.map(value => value / (Math.sqrt(dot(a, a)) || 1));

/** Scene to IFC transformation of the loaded models as origin and axes; null without a model. */
export function sceneFrame(engine) {
    const modelId = engine.getModels?.()[0]?.modelId;
    const toIfc = point => (modelId === undefined ? null : engine.worldToIfcCoords?.(modelId, point));
    const origin = toIfc([0, 0, 0]);
    if (!origin) {
        return null;
    }
    const axes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map(axis => normalize(subtract(toIfc(axis), origin)));
    return {
        point: toIfc,
        directionToIfc: v => axes.reduce((sum, axis, i) => add(sum, axis, v[i]), [0, 0, 0]),
        directionToScene: v => axes.map(axis => dot(axis, v)),
        pointToScene: p => axes.map(axis => dot(axis, subtract(p, origin)))
    };
}

/** engine.getCameraState() in IFC coordinates, null when no model gives them a meaning. */
export function cameraToIfc(engine, state) {
    const frame = state && sceneFrame(engine);
    if (!frame) {
        return null;
    }
    const view = subtract(state.target, state.position);
    return {
        position: frame.point(state.position),
        direction: normalize(frame.directionToIfc(view)),
        up: normalize(frame.directionToIfc(state.up)),
        projection: state.projection || 'perspective',
        distance: Math.sqrt(dot(view, view)) || DEFAULT_DISTANCE,
        ...(state.fov ? { fov: state.fov } : {}),
        ...(state.viewHeight ? { viewHeight: state.viewHeight } : {})
    };
}

/** Reverse of cameraToIfc(), for engine.setCameraState(). */
export function cameraToScene(engine, camera) {
    const frame = camera && sceneFrame(engine);
    if (!frame) {
        return null;
    }
    const position = frame.pointToScene(camera.position);
    return {
        position,
        target: add(position, frame.directionToScene(camera.direction), camera.distance || camera.viewHeight || DEFAULT_DISTANCE),
        up: frame.directionToScene(camera.up),
        projection: camera.projection,
        ...(camera.viewHeight ? { viewHeight: camera.viewHeight } : {})
    };
}

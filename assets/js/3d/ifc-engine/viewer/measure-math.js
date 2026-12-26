// Pure math for measure tool. No Three.js dependency — operates on plain [x,y,z] arrays.

/** Euclidean distance between two 3D points. */
export function distance(p1, p2) {
  const dx = p2[0] - p1[0];
  const dy = p2[1] - p1[1];
  const dz = p2[2] - p1[2];
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/**
 * Angle at vertex p2 between rays (p2→p1) and (p2→p3).
 * Returns degrees in [0, 180].
 */
export function angle(p1, p2, p3) {
  const v1 = [p1[0] - p2[0], p1[1] - p2[1], p1[2] - p2[2]];
  const v2 = [p3[0] - p2[0], p3[1] - p2[1], p3[2] - p2[2]];
  const dot = v1[0] * v2[0] + v1[1] * v2[1] + v1[2] * v2[2];
  const m1 = Math.hypot(v1[0], v1[1], v1[2]);
  const m2 = Math.hypot(v2[0], v2[1], v2[2]);
  if (m1 === 0 || m2 === 0) return 0;
  const cos = Math.min(1, Math.max(-1, dot / (m1 * m2)));
  return Math.acos(cos) * 180 / Math.PI;
}

/** Area of a 3D polygon: half the length of its area vector (Newell). */
export function polygonArea(points) {
  if (!Array.isArray(points) || points.length < 3) return 0;
  const [ox, oy, oz] = points[0];
  let x = 0, y = 0, z = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const ax = points[i][0] - ox, ay = points[i][1] - oy, az = points[i][2] - oz;
    const bx = points[i + 1][0] - ox, by = points[i + 1][1] - oy, bz = points[i + 1][2] - oz;
    x += ay * bz - az * by;
    y += az * bx - ax * bz;
    z += ax * by - ay * bx;
  }
  return Math.hypot(x, y, z) / 2;
}

import * as THREE from "three";
import { getEntityAsset, type ClearanceStatus, type SceneObjectData, type Vec3 } from "../../../lib/workTypes";

/** Approximate physical bounding dimensions [widthX, depthZ, heightY] in meters for warehouse assets. */
export const ASSET_FOOTPRINTS: Record<string, [number, number, number]> = {
  rack: [1.14, 0.86, 2.75],
  conveyor: [0.92, 2.95, 1.05],
  station: [1.18, 1.05, 1.85],
  charger: [0.85, 0.85, 1.45],
  pallet: [1.18, 0.96, 0.35],
  goods: [0.82, 0.82, 0.78],
  tote: [0.52, 0.42, 0.36],
  bag: [0.46, 0.46, 0.48],
  truck: [2.35, 5.4, 3.05],
  robot: [0.68, 0.56, 0.48],
  robot_arm: [0.85, 0.85, 1.5],
  robot_transfer: [1.3, 2.6, 2.3],
  humanoid: [0.55, 0.45, 1.75],
  drone: [0.65, 0.65, 0.35],
};

/** Assets that do not block ground navigation or camera collision (warehouse shell interior is open, tracks are flat decals). */
const NON_BLOCKING_ASSETS = new Set(["warehouse", "track"]);

export interface ObstacleBox3D {
  id: string;
  label: string;
  asset: string | null;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  cx: number;
  cz: number;
  halfW: number;
  halfD: number;
}

export interface OccupancyCostmap {
  cellSize: number;
  cols: number;
  rows: number;
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
  robotRadius: number;
  inflationRadius: number;
  /** 0 = free, 1..252 = soft cost, 253 = inscribed, 254 = lethal inflated, 255 = raw obstacle */
  costs: Uint8Array;
  /** Exact Euclidean distance (meters) from cell center to nearest raw occupied obstacle cell. */
  distances: Float32Array;
  /** 3D bounding boxes for camera collision & exact clearance queries. */
  obstacles: ObstacleBox3D[];
}

const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _eu = new THREE.Euler();

export function getAssetFootprint(asset: string | null): [number, number, number] {
  if (!asset) return [0.9, 0.9, 1.2];
  return ASSET_FOOTPRINTS[asset] ?? [0.95, 0.95, 1.4];
}

/** Extracts world-space axis-aligned obstacle boxes (with yaw-rotated XZ footprint projection) for all static/ground obstacles. */
export function buildObstacleBoxes(
  objects: SceneObjectData[],
  worlds: Map<string, THREE.Matrix4>,
): ObstacleBox3D[] {
  const boxes: ObstacleBox3D[] = [];
  for (const o of objects) {
    if (o.kind !== "obstacle") continue;
    const asset = getEntityAsset(o);
    if (!asset || NON_BLOCKING_ASSETS.has(asset)) continue;
    const wm = worlds.get(o.id);
    if (!wm) continue;

    wm.decompose(_p, _q, _s);
    _eu.setFromQuaternion(_q, "YXZ");
    const yaw = _eu.y;
    const scale = Math.max(0.1, (_s.x + _s.y + _s.z) / 3);
    const [rawW, rawD, rawH] = getAssetFootprint(asset);
    const w = rawW * scale;
    const d = rawD * scale;
    const h = rawH * scale;

    // Ground obstacles above y=1.35 (e.g. upper rack totes) don't block floor AMRs,
    // and totes sitting inside a rack share the rack footprint anyway.
    if (asset === "tote" && _p.y > 0.25) continue;

    const c = Math.abs(Math.cos(yaw));
    const s = Math.abs(Math.sin(yaw));
    const halfW = (w * c + d * s) * 0.5;
    const halfD = (w * s + d * c) * 0.5;

    boxes.push({
      id: o.id,
      label: o.label,
      asset,
      minX: _p.x - halfW,
      maxX: _p.x + halfW,
      minY: _p.y,
      maxY: _p.y + h,
      minZ: _p.z - halfD,
      maxZ: _p.z + halfD,
      cx: _p.x,
      cz: _p.z,
      halfW,
      halfD,
    });
  }
  return boxes;
}

export function buildOccupancyCostmap(
  objects: SceneObjectData[],
  worlds: Map<string, THREE.Matrix4>,
  opts?: { cellSize?: number; robotRadius?: number; inflationRadius?: number },
): OccupancyCostmap {
  const cellSize = opts?.cellSize ?? 0.25;
  const robotRadius = opts?.robotRadius ?? 0.42;
  const inflationRadius = opts?.inflationRadius ?? 0.95;

  const obstacles = buildObstacleBoxes(objects, worlds);

  let minX = -12.5;
  let maxX = 12.5;
  let minZ = -11.5;
  let maxZ = 11.5;

  for (const b of obstacles) {
    // Exclude far dock trucks beyond main yard from forcing a huge grid unless needed
    if (b.asset === "truck" && Math.abs(b.cz) > 15) continue;
    minX = Math.min(minX, b.minX - 1.5);
    maxX = Math.max(maxX, b.maxX + 1.5);
    minZ = Math.min(minZ, b.minZ - 1.5);
    maxZ = Math.max(maxZ, b.maxZ + 1.5);
  }

  // Clamp grid to sane dimensions for real-time builds
  minX = Math.max(-45, Math.floor(minX / cellSize) * cellSize);
  maxX = Math.min(45, Math.ceil(maxX / cellSize) * cellSize);
  minZ = Math.max(-45, Math.floor(minZ / cellSize) * cellSize);
  maxZ = Math.min(45, Math.ceil(maxZ / cellSize) * cellSize);

  const cols = Math.max(8, Math.ceil((maxX - minX) / cellSize));
  const rows = Math.max(8, Math.ceil((maxZ - minZ) / cellSize));
  const total = cols * rows;

  const costs = new Uint8Array(total);
  const distances = new Float32Array(total);
  distances.fill(99.0);

  // Mark raw occupied obstacle cells (255)
  for (const b of obstacles) {
    if (b.minY > 1.35) continue;
    const c0 = Math.max(0, Math.floor((b.minX - minX) / cellSize));
    const c1 = Math.min(cols - 1, Math.floor((b.maxX - minX) / cellSize));
    const r0 = Math.max(0, Math.floor((b.minZ - minZ) / cellSize));
    const r1 = Math.min(rows - 1, Math.floor((b.maxZ - minZ) / cellSize));
    for (let r = r0; r <= r1; r++) {
      const rowOff = r * cols;
      for (let c = c0; c <= c1; c++) {
        costs[rowOff + c] = 255;
        distances[rowOff + c] = 0;
      }
    }
  }

  // Multi-source BFS / Dijkstra-like chamfer distance transform in meters
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  for (let i = 0; i < total; i++) {
    if (costs[i] === 255) {
      queue[tail++] = i;
    }
  }

  // 8-neighbor two-pass chamfer distance transform (fast, deterministic, zero allocations per pixel)
  const ortho = cellSize;
  const diag = cellSize * Math.SQRT2;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      if (distances[idx] === 0) continue;
      let d = distances[idx];
      if (c > 0) d = Math.min(d, distances[idx - 1] + ortho);
      if (r > 0) {
        d = Math.min(d, distances[idx - cols] + ortho);
        if (c > 0) d = Math.min(d, distances[idx - cols - 1] + diag);
        if (c < cols - 1) d = Math.min(d, distances[idx - cols + 1] + diag);
      }
      distances[idx] = d;
    }
  }
  for (let r = rows - 1; r >= 0; r--) {
    for (let c = cols - 1; c >= 0; c--) {
      const idx = r * cols + c;
      if (distances[idx] === 0) continue;
      let d = distances[idx];
      if (c < cols - 1) d = Math.min(d, distances[idx + 1] + ortho);
      if (r < rows - 1) {
        d = Math.min(d, distances[idx + cols] + ortho);
        if (c > 0) d = Math.min(d, distances[idx + cols - 1] + diag);
        if (c < cols - 1) d = Math.min(d, distances[idx + cols + 1] + diag);
      }
      distances[idx] = d;
    }
  }
  void head;
  void queue;

  // Populate Nav2-style inflation costs
  const softSpan = Math.max(0.1, inflationRadius - robotRadius);
  for (let i = 0; i < total; i++) {
    if (costs[i] === 255) continue;
    const d = distances[i];
    if (d <= robotRadius) {
      costs[i] = 254;
    } else if (d <= inflationRadius) {
      const t = 1 - (d - robotRadius) / softSpan;
      costs[i] = Math.max(1, Math.min(252, Math.round(t * t * 220)));
    }
  }

  return {
    cellSize,
    cols,
    rows,
    minX,
    minZ,
    maxX,
    maxZ,
    robotRadius,
    inflationRadius,
    costs,
    distances,
    obstacles,
  };
}

export function worldToGrid(map: OccupancyCostmap, x: number, z: number): [number, number] {
  const c = Math.max(0, Math.min(map.cols - 1, Math.floor((x - map.minX) / map.cellSize)));
  const r = Math.max(0, Math.min(map.rows - 1, Math.floor((z - map.minZ) / map.cellSize)));
  return [c, r];
}

export function gridToWorld(map: OccupancyCostmap, c: number, r: number): [number, number] {
  return [
    map.minX + (c + 0.5) * map.cellSize,
    map.minZ + (r + 0.5) * map.cellSize,
  ];
}

export function isCellBlocked(map: OccupancyCostmap, c: number, r: number): boolean {
  if (c < 0 || r < 0 || c >= map.cols || r >= map.rows) return true;
  return map.costs[r * map.cols + c] >= 254;
}

export function isWorldPointFree(map: OccupancyCostmap, x: number, z: number): boolean {
  const [c, r] = worldToGrid(map, x, z);
  return !isCellBlocked(map, c, r);
}

/** Exact Euclidean distance in meters from world point (x, z) to nearest ground obstacle AABB (negative = inside obstacle). */
export function clearanceAtWorldPoint(map: OccupancyCostmap, x: number, z: number): number {
  let minD = Infinity;
  for (let i = 0; i < map.obstacles.length; i++) {
    const b = map.obstacles[i];
    if (b.minY > 1.35) continue;
    const dx = Math.max(b.minX - x, 0, x - b.maxX);
    const dz = Math.max(b.minZ - z, 0, z - b.maxZ);
    if (dx === 0 && dz === 0) {
      // Inside obstacle AABB — negative penetration distance
      const pen = Math.min(x - b.minX, b.maxX - x, z - b.minZ, b.maxZ - z);
      minD = Math.min(minD, -pen);
    } else {
      minD = Math.min(minD, Math.hypot(dx, dz));
    }
  }
  return minD;
}

/** Evaluates turning-radius clearance along a 3D measurement segment [a, b]. */
export function evaluateSegmentClearance(
  map: OccupancyCostmap | null,
  a: Vec3,
  b: Vec3,
  turningRadius: number,
): { minClearance: number; status: ClearanceStatus; tightestPt: Vec3 } {
  const mid: Vec3 = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, (a[2] + b[2]) * 0.5];
  if (!map || map.obstacles.length === 0) {
    const segLen = Math.hypot(b[0] - a[0], b[2] - a[2]);
    const margin = segLen - turningRadius * 2;
    return {
      minClearance: Number(margin.toFixed(2)),
      status: margin < 0 ? "collision" : margin < 0.3 ? "tight" : "pass",
      tightestPt: mid,
    };
  }

  const len = Math.hypot(b[0] - a[0], b[2] - a[2]);
  const steps = Math.max(5, Math.min(32, Math.ceil(len / 0.25)));
  let bestClearance = Infinity;
  let tightestPt: Vec3 = mid;

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const px = a[0] + (b[0] - a[0]) * t;
    const py = a[1] + (b[1] - a[1]) * t;
    const pz = a[2] + (b[2] - a[2]) * t;
    const margin = clearanceAtWorldPoint(map, px, pz) - turningRadius;
    if (margin < bestClearance) {
      bestClearance = margin;
      tightestPt = [px, py, pz];
    }
  }

  // Also check if the measured span itself is narrower than 2 * turningRadius (e.g. rack-to-rack aisle width check)
  if (len > 0.25) {
    const spanMargin = (len - turningRadius * 2) * 0.5;
    if (spanMargin < bestClearance) {
      bestClearance = spanMargin;
      tightestPt = mid;
    }
  }

  const rounded = Number(bestClearance.toFixed(2));
  const status: ClearanceStatus = rounded < 0 ? "collision" : rounded < 0.25 ? "tight" : "pass";
  return { minClearance: rounded, status, tightestPt };
}

function findNearestFreeCell(map: OccupancyCostmap, c0: number, r0: number, maxRad = 8): [number, number] | null {
  if (!isCellBlocked(map, c0, r0)) return [c0, r0];
  for (let rad = 1; rad <= maxRad; rad++) {
    let best: [number, number] | null = null;
    let bestCost = Infinity;
    for (let dr = -rad; dr <= rad; dr++) {
      for (let dc = -rad; dc <= rad; dc++) {
        if (Math.abs(dc) !== rad && Math.abs(dr) !== rad) continue;
        const c = c0 + dc;
        const r = r0 + dr;
        if (isCellBlocked(map, c, r)) continue;
        const score = dc * dc + dr * dr + map.costs[r * map.cols + c] * 0.01;
        if (score < bestCost) {
          bestCost = score;
          best = [c, r];
        }
      }
    }
    if (best) return best;
  }
  return null;
}

function hasLineOfSight(map: OccupancyCostmap, c0: number, r0: number, c1: number, r1: number): boolean {
  const dc = c1 - c0;
  const dr = r1 - r0;
  const steps = Math.max(Math.abs(dc), Math.abs(dr)) * 2;
  if (steps === 0) return true;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const c = Math.round(c0 + dc * t);
    const r = Math.round(r0 + dr * t);
    if (isCellBlocked(map, c, r)) return false;
  }
  return true;
}

const DIRS: [number, number, number][] = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, Math.SQRT2],
  [1, -1, Math.SQRT2],
  [-1, 1, Math.SQRT2],
  [-1, -1, Math.SQRT2],
];

/** Fast 8-connected A* planner with soft cost penalty and string-pulling LOS smoothing. */
export function findPathAStar(
  map: OccupancyCostmap,
  startXZ: [number, number],
  goalXZ: [number, number],
): { x: number; z: number }[] {
  const rawStart = worldToGrid(map, startXZ[0], startXZ[1]);
  const rawGoal = worldToGrid(map, goalXZ[0], goalXZ[1]);

  const start = findNearestFreeCell(map, rawStart[0], rawStart[1], 8);
  const goal = findNearestFreeCell(map, rawGoal[0], rawGoal[1], 10);
  if (!start || !goal) {
    return [{ x: goalXZ[0], z: goalXZ[1] }];
  }

  // Fast direct LOS check: if completely clear and low cost, return direct segment
  if (hasLineOfSight(map, start[0], start[1], goal[0], goal[1])) {
    return [{ x: goalXZ[0], z: goalXZ[1] }];
  }

  const total = map.cols * map.rows;
  const startIdx = start[1] * map.cols + start[0];
  const goalIdx = goal[1] * map.cols + goal[0];

  const gScore = new Float32Array(total);
  gScore.fill(Infinity);
  const parent = new Int32Array(total);
  parent.fill(-1);
  const closed = new Uint8Array(total);

  // Binary min-heap storing cell indices
  const heap = new Int32Array(total);
  const fScore = new Float32Array(total);
  let heapLen = 0;

  const push = (idx: number, f: number) => {
    fScore[idx] = f;
    let i = heapLen++;
    heap[i] = idx;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (fScore[heap[p]] <= fScore[heap[i]]) break;
      const tmp = heap[p];
      heap[p] = heap[i];
      heap[i] = tmp;
      i = p;
    }
  };

  const pop = (): number => {
    const top = heap[0];
    const last = heap[--heapLen];
    if (heapLen > 0) {
      heap[0] = last;
      let i = 0;
      while (true) {
        const l = i * 2 + 1;
        const r = l + 1;
        let smallest = i;
        if (l < heapLen && fScore[heap[l]] < fScore[heap[smallest]]) smallest = l;
        if (r < heapLen && fScore[heap[r]] < fScore[heap[smallest]]) smallest = r;
        if (smallest === i) break;
        const tmp = heap[i];
        heap[i] = heap[smallest];
        heap[smallest] = tmp;
        i = smallest;
      }
    }
    return top;
  };

  const octile = (c: number, r: number) => {
    const dx = Math.abs(goal[0] - c);
    const dz = Math.abs(goal[1] - r);
    return Math.max(dx, dz) + (Math.SQRT2 - 1) * Math.min(dx, dz);
  };

  gScore[startIdx] = 0;
  push(startIdx, octile(start[0], start[1]));

  let found = false;
  let expansions = 0;
  const maxExpansions = Math.min(total, 12000);

  while (heapLen > 0 && expansions < maxExpansions) {
    const cur = pop();
    if (cur === goalIdx) {
      found = true;
      break;
    }
    if (closed[cur]) continue;
    closed[cur] = 1;
    expansions++;

    const cc = cur % map.cols;
    const cr = (cur / map.cols) | 0;
    const curG = gScore[cur];

    for (let k = 0; k < DIRS.length; k++) {
      const [dc, dr, stepLen] = DIRS[k];
      const nc = cc + dc;
      const nr = cr + dr;
      if (nc < 0 || nr < 0 || nc >= map.cols || nr >= map.rows) continue;
      const nIdx = nr * map.cols + nc;
      if (closed[nIdx]) continue;
      const cellCost = map.costs[nIdx];
      if (cellCost >= 254) continue;
      // Prevent corner cutting across two diagonal obstacles
      if (dc !== 0 && dr !== 0) {
        if (isCellBlocked(map, cc + dc, cr) || isCellBlocked(map, cc, cr + dr)) continue;
      }
      const penalty = 1 + (cellCost / 255) * 4.5;
      const ng = curG + stepLen * penalty;
      if (ng < gScore[nIdx]) {
        gScore[nIdx] = ng;
        parent[nIdx] = cur;
        push(nIdx, ng + octile(nc, nr));
      }
    }
  }

  if (!found) {
    return [{ x: goalXZ[0], z: goalXZ[1] }];
  }

  // Reconstruct grid path
  const cells: [number, number][] = [];
  let trace = goalIdx;
  while (trace !== -1 && trace !== startIdx) {
    cells.push([trace % map.cols, (trace / map.cols) | 0]);
    trace = parent[trace];
  }
  cells.push(start);
  cells.reverse();

  // String-pulling LOS smoothing
  const smoothed: [number, number][] = [cells[0]];
  let anchor = 0;
  while (anchor < cells.length - 1) {
    let farthest = anchor + 1;
    for (let probe = cells.length - 1; probe > anchor + 1; probe--) {
      if (hasLineOfSight(map, cells[anchor][0], cells[anchor][1], cells[probe][0], cells[probe][1])) {
        farthest = probe;
        break;
      }
    }
    smoothed.push(cells[farthest]);
    anchor = farthest;
  }

  // Convert intermediate waypoints to world coords and snap final target to exact goalXZ
  const out: { x: number; z: number }[] = [];
  for (let i = 1; i < smoothed.length; i++) {
    if (i === smoothed.length - 1) {
      out.push({ x: goalXZ[0], z: goalXZ[1] });
    } else {
      const [wx, wz] = gridToWorld(map, smoothed[i][0], smoothed[i][1]);
      out.push({ x: wx, z: wz });
    }
  }
  return out.length > 0 ? out : [{ x: goalXZ[0], z: goalXZ[1] }];
}

/** Creates an RGBA CanvasTexture visualizing the 2D occupancy costmap for the 3D viewport floor overlay. */
export function buildCostmapCanvasTexture(map: OccupancyCostmap): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = map.cols;
  canvas.height = map.rows;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(map.cols, map.rows);
  const data = img.data;

  for (let r = 0; r < map.rows; r++) {
    for (let c = 0; c < map.cols; c++) {
      const cost = map.costs[r * map.cols + c];
      const px = (r * map.cols + c) * 4;
      if (cost === 0) {
        data[px] = 16;
        data[px + 1] = 185;
        data[px + 2] = 129;
        data[px + 3] = 14;
      } else if (cost === 255) {
        data[px] = 239;
        data[px + 1] = 68;
        data[px + 2] = 68;
        data[px + 3] = 175;
      } else if (cost === 254) {
        data[px] = 249;
        data[px + 1] = 115;
        data[px + 2] = 22;
        data[px + 3] = 115;
      } else {
        const t = cost / 253;
        data[px] = Math.round(34 + t * 210);
        data[px + 1] = Math.round(211 - t * 50);
        data[px + 2] = Math.round(238 - t * 200);
        data[px + 3] = Math.round(26 + t * 74);
      }
    }
  }

  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.flipY = false;
  tex.needsUpdate = true;
  return tex;
}

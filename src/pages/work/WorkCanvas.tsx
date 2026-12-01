import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { GizmoHelper, GizmoViewcube, OrbitControls, TransformControls } from "@react-three/drei";
import * as THREE from "three";
import { childrenIndex, descendantsOf } from "../../lib/sceneMath";
import {
  getEntityAsset,
  type AuthorToolMode,
  type CameraMode,
  type CameraPreset,
  type CanvasBridge,
  type FlyToTarget,
  type JointDef,
  type MeasurementSegment,
  type PerfStats,
  type SceneObjectData,
  type TwinOverlayPrefs,
  type Vec3,
  type ViewPrefs,
  type WorkspaceMode,
  type ZoneDef,
} from "../../lib/workTypes";
import { BASE_ORTHO_SPAN, BASE_PERSP_FOV, cameraLodParams, computeLodTier } from "./lodCompute";
import { getAssetFootprint } from "./navigation/costmap";
import type { Runtime } from "./runtime";
import StaticBatches, { type LiveDrag, type PerfCounters } from "./StaticBatches";
import { DynNode, StaticProxy, type NodeCtx, type VisEntry } from "./SceneNodes";
import {
  FloorAreaDrawOverlay,
  RosLidarOverlay,
  RosNavGoalOverlay,
  StudioEnvironment,
  TwinCameraController,
  TwinOverlays,
} from "./TwinOverlays";
import {
  CameraCollisionGuard,
  FloorDoubleClickFlyTo,
  Measure3DOverlay,
  MultiSelectHighlights,
  SnapGuidesOverlay,
  type SnapGuideLine,
} from "./EngineeringToolsOverlays";
import type { TwinEngine } from "./twinEngine";
import type { RosBridgeClient } from "./rosBridge";
import { useTheme } from "../../contexts/ThemeContext";
import { resolveCanvasBackdrop } from "./canvasBackdrop";

/** Keeps a canvas failure from blanking the whole page: shows the error and a retry button instead. */
class CanvasErrorBoundary extends React.Component<
  { children: React.ReactNode; onError?: (msg: string) => void },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) {
    console.error("[WorkCanvas] render error:", error);
    this.props.onError?.(`error: ${error.message}`);
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div style={{
        position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center",
        justifyContent: "center", gap: 12, padding: 24, textAlign: "center", color: "#e8e6f5", background: "#07060f",
      }}>
        <strong>The 3D view failed to render.</strong>
        <code style={{ maxWidth: 560, opacity: 0.8, whiteSpace: "pre-wrap" }}>{this.state.error.message}</code>
        <button
          onClick={() => this.setState({ error: null })}
          style={{ padding: "6px 14px", borderRadius: 6, border: "1px solid #8b6ff5", background: "transparent", color: "#e8e6f5", cursor: "pointer" }}
        >
          Retry
        </button>
      </div>
    );
  }
}

const ViewGrid = React.memo(function ViewGrid({
  fineCenter,
  fineGrid,
  fineOpacity,
  coarseCenter,
  coarseGrid,
  coarseOpacity,
}: {
  fineCenter: number;
  fineGrid: number;
  fineOpacity: number;
  coarseCenter: number;
  coarseGrid: number;
  coarseOpacity: number;
}) {
  const grids = useMemo(() => {
    const fine = new THREE.GridHelper(80, 160, fineCenter, fineGrid);
    const coarse = new THREE.GridHelper(80, 16, coarseCenter, coarseGrid);
    coarse.position.y = 0.002;
    for (const g of [fine, coarse]) {
      const m = g.material as THREE.LineBasicMaterial;
      m.transparent = true;
      m.depthWrite = false;
      m.opacity = g === fine ? fineOpacity : coarseOpacity;
    }
    return [fine, coarse];
  }, [fineCenter, fineGrid, fineOpacity, coarseCenter, coarseGrid, coarseOpacity]);

  useEffect(() => {
    return () => {
      for (const g of grids) {
        g.geometry.dispose();
        (g.material as THREE.Material).dispose();
      }
    };
  }, [grids]);

  return <>{grids.map((g, i) => <primitive key={i} object={g} />)}</>;
});

/** Lets DOM code ask "where on the floor is this screen point?" and run screen-space box selection. */
function Bridge({
  bridgeRef,
  objects,
  worlds,
}: {
  bridgeRef: React.MutableRefObject<CanvasBridge | null>;
  objects: SceneObjectData[];
  worlds: Map<string, THREE.Matrix4>;
}) {
  const camera = useThree((s) => s.camera);
  const gl = useThree((s) => s.gl);
  const objectsRef = useRef(objects);
  const worldsRef = useRef(worlds);
  objectsRef.current = objects;
  worldsRef.current = worlds;

  useEffect(() => {
    const ray = new THREE.Raycaster();
    const floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const hit = new THREE.Vector3();
    const proj = new THREE.Vector3();

    const toFloor = (cx: number, cy: number): Vec3 | null => {
      const r = gl.domElement.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1), camera);
      return ray.ray.intersectPlane(floor, hit) ? [hit.x, 0, hit.z] : null;
    };

    const projectBoxSelect = (rect: { left: number; top: number; right: number; bottom: number }): string[] => {
      const r = gl.domElement.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return [];
      const minNdcX = ((rect.left - r.left) / r.width) * 2 - 1;
      const maxNdcX = ((rect.right - r.left) / r.width) * 2 - 1;
      const maxNdcY = -((rect.top - r.top) / r.height) * 2 + 1;
      const minNdcY = -((rect.bottom - r.top) / r.height) * 2 + 1;

      camera.updateMatrixWorld();
      const hits: string[] = [];
      for (const o of objectsRef.current) {
        if (o.kind === "group") continue;
        const asset = getEntityAsset(o);
        if (asset === "warehouse" || asset === "track") continue;
        const wm = worldsRef.current.get(o.id);
        if (!wm) continue;
        proj.setFromMatrixPosition(wm);
        proj.y += o.kind === "light" ? 0 : 0.35;
        proj.project(camera);
        if (proj.z >= -1 && proj.z <= 1 && proj.x >= minNdcX && proj.x <= maxNdcX && proj.y >= minNdcY && proj.y <= maxNdcY) {
          hits.push(o.id);
        }
      }
      return hits;
    };

    bridgeRef.current = {
      screenToFloor: toFloor,
      centerOnFloor: () => {
        const r = gl.domElement.getBoundingClientRect();
        return toFloor(r.left + r.width / 2, r.top + r.height / 2);
      },
      projectBoxSelect,
    };
    return () => { bridgeRef.current = null; };
  }, [camera, gl, bridgeRef]);

  return null;
}

/** Orbit around the selected object; with nothing selected, go back to the default pivot. */
function FocusController({ selectedId, enabled, getObject, vis, home }: {
  selectedId: string | null;
  enabled: boolean;
  getObject: () => THREE.Object3D | null;
  vis: React.MutableRefObject<Map<string, VisEntry>>;
  home: THREE.Vector3;
}) {
  const controls = useThree((s) => s.controls) as unknown as { target: THREE.Vector3; update: () => void } | null;
  const goal = useRef<THREE.Vector3 | null>(null);
  const pending = useRef(true);
  const tmpCenter = useMemo(() => new THREE.Vector3(), []);

  useEffect(() => { pending.current = true; goal.current = null; }, [selectedId, enabled]);

  useFrame((_, dt) => {
    if (!controls) return;
    if (pending.current) {
      if (!selectedId || !enabled) { goal.current = home.clone(); pending.current = false; }
      else {
        const entry = vis.current.get(selectedId);
        if (entry) {
          entry.group.updateWorldMatrix(true, false);
          tmpCenter.copy(entry.center).applyMatrix4(entry.group.matrixWorld);
          goal.current = tmpCenter.clone();
          pending.current = false;
        } else {
          const obj = getObject();
          if (obj) {
            obj.updateWorldMatrix(true, false);
            goal.current = obj.getWorldPosition(new THREE.Vector3());
            pending.current = false;
          }
        }
      }
    }
    if (goal.current) {
      controls.target.lerp(goal.current, 1 - Math.exp(-dt * 9));
      if (controls.target.distanceTo(goal.current) < 0.005) { controls.target.copy(goal.current); goal.current = null; }
      controls.update();
    }
  });
  return null;
}

/** Distance culling + calculated multi-tier LOD swap for dynamic (non-instanced) models. */
function DynamicVisibility({ vis, prefs, selectedId }: {
  vis: React.MutableRefObject<Map<string, VisEntry>>; prefs: ViewPrefs; selectedId: string | null;
}) {
  const tmp = useMemo(() => ({ cam: new THREE.Vector3(), c: new THREE.Vector3() }), []);
  const n = useRef(0);
  useFrame(({ camera }) => {
    if (++n.current % 3) return;
    tmp.cam.setFromMatrixPosition(camera.matrixWorld);
    for (const e of vis.current.values()) {
      const wm = e.group.matrixWorld;
      tmp.c.copy(e.center).applyMatrix4(wm);
      const r = e.radius * wm.getMaxScaleOnAxis();
      const d = tmp.c.distanceTo(tmp.cam);
      const { effDistance, fovDeg } = cameraLodParams(camera, d);
      const tier = prefs.lod && e.id !== selectedId ? computeLodTier(effDistance, r, prefs.lodDistance, fovDeg) : 0;
      e.content.visible = !(prefs.distanceCull && effDistance - r > prefs.cullDistance);
      e.detail.visible = tier === 0;
      e.lod1.visible = tier === 1;
      e.lod2.visible = tier === 2;
    }
  });
  return null;
}

/**
 * Maintains persistent Perspective and Orthographic camera instances in R3F and performs
 * lossless framing conversion (zoom <-> distance) on projection switch without remounting the canvas.
 */
function CameraRig({ cameraMode }: { cameraMode: CameraMode }) {
  const camera = useThree((s) => s.camera);
  const set = useThree((s) => s.set);
  const size = useThree((s) => s.size);
  const controls = useThree((s) => s.controls) as unknown as {
    object: THREE.Camera;
    target: THREE.Vector3;
    update: () => void;
  } | null;

  const perspRef = useRef<THREE.PerspectiveCamera | null>(null);
  const orthoRef = useRef<THREE.OrthographicCamera | null>(null);
  const activeModeRef = useRef<CameraMode>("perspective");

  if (!perspRef.current && !(camera as THREE.OrthographicCamera).isOrthographicCamera) {
    perspRef.current = camera as THREE.PerspectiveCamera;
  }
  if (!orthoRef.current) {
    const aspect = size.width / Math.max(1, size.height);
    const halfH = BASE_ORTHO_SPAN / 2;
    const ortho = new THREE.OrthographicCamera(-halfH * aspect, halfH * aspect, halfH, -halfH, 0.05, 400);
    ortho.position.set(14.5, 11.5, 17.5);
    ortho.lookAt(HOME);
    orthoRef.current = ortho;
  }

  useLayoutEffect(() => {
    const aspect = size.width / Math.max(1, size.height);
    const halfH = BASE_ORTHO_SPAN / 2;
    const ortho = orthoRef.current;
    if (ortho) {
      ortho.left = -halfH * aspect;
      ortho.right = halfH * aspect;
      ortho.top = halfH;
      ortho.bottom = -halfH;
      ortho.updateProjectionMatrix();
    }
    const persp = perspRef.current;
    if (persp) {
      persp.aspect = aspect;
      persp.updateProjectionMatrix();
    }
  }, [size.width, size.height]);

  useLayoutEffect(() => {
    if (controls && controls.object !== camera) {
      controls.object = camera;
      controls.update();
    }
  }, [controls, camera]);

  useLayoutEffect(() => {
    const persp = perspRef.current;
    const ortho = orthoRef.current;
    if (!persp || !ortho || activeModeRef.current === cameraMode) return;

    const target = controls ? controls.target : HOME;
    const halfFovRad = THREE.MathUtils.degToRad(persp.fov || BASE_PERSP_FOV) / 2;
    const tanHalfFov = Math.tan(halfFovRad);

    if (cameraMode === "orthographic") {
      const dir = persp.position.clone().sub(target);
      const dist = Math.max(0.5, dir.length());
      if (dir.lengthSq() < 1e-6) dir.set(14.5, 10.5, 15.3);
      dir.normalize();
      const visH = 2 * dist * tanHalfFov;
      ortho.zoom = THREE.MathUtils.clamp(BASE_ORTHO_SPAN / Math.max(0.1, visH), 0.15, 25);
      ortho.position.copy(target).addScaledVector(dir, Math.max(dist, 32));
      ortho.up.copy(persp.up);
      ortho.lookAt(target);
      ortho.updateProjectionMatrix();
      ortho.updateMatrixWorld();

      activeModeRef.current = "orthographic";
      set({ camera: ortho });
      if (controls) {
        controls.object = ortho;
        controls.update();
      }
    } else {
      const dir = ortho.position.clone().sub(target);
      if (dir.lengthSq() < 1e-6) dir.set(14.5, 10.5, 15.3);
      dir.normalize();
      const visH = BASE_ORTHO_SPAN / Math.max(0.01, ortho.zoom);
      const newDist = THREE.MathUtils.clamp(visH / (2 * tanHalfFov), 1.5, 80);
      persp.position.copy(target).addScaledVector(dir, newDist);
      persp.up.copy(ortho.up);
      persp.lookAt(target);
      persp.updateProjectionMatrix();
      persp.updateMatrixWorld();

      activeModeRef.current = "perspective";
      set({ camera: persp });
      if (controls) {
        controls.object = persp;
        controls.update();
      }
    }
  }, [cameraMode, controls, set]);

  return null;
}

function RuntimeDriver({
  runtime,
  twinEngine,
  rosClient,
  rosDriveScene,
  objects,
  worlds,
  playing,
  paused,
  timeScale,
}: {
  runtime: Runtime;
  twinEngine: TwinEngine;
  rosClient: RosBridgeClient;
  rosDriveScene: boolean;
  objects: SceneObjectData[];
  worlds: Map<string, THREE.Matrix4>;
  playing: boolean;
  paused: boolean;
  timeScale: number;
}) {
  const needsSyncRef = useRef(true);
  useEffect(() => {
    needsSyncRef.current = true;
  }, [objects, worlds, playing, paused]);

  useFrame((_, dt) => {
    const rosConnected = rosClient.getStatus() === "connected";
    const streamConnected = twinEngine.getStreamStatus() === "connected";
    if (!playing && !rosConnected && !streamConnected && !needsSyncRef.current) {
      return;
    }
    needsSyncRef.current = false;
    const clamped = Math.min(dt, 0.05) * timeScale;
    if (playing && !paused) runtime.tick(clamped);
    runtime.applyRosState(rosClient, clamped, rosDriveScene);
    twinEngine.tick(clamped, runtime, objects, worlds, playing, paused, rosClient, rosDriveScene);
  });
  return null;
}

function StatsProbe({ perf, vis, onStats }: {
  perf: React.MutableRefObject<PerfCounters>; vis: React.MutableRefObject<Map<string, VisEntry>>; onStats: (s: PerfStats) => void;
}) {
  const gl = useThree((s) => s.gl) as unknown as {
    info?: {
      render?: { calls: number; triangles: number };
      memory?: { geometries: number; textures: number };
    };
  };
  const frames = useRef(0);
  const lastSample = useRef<number | null>(null);

  useFrame(() => {
    frames.current += 1;
    const now = performance.now();
    if (lastSample.current === null) {
      lastSample.current = now;
      return;
    }
    const elapsedMs = now - lastSample.current;
    if (elapsedMs < 500) return;

    const frameCount = frames.current;
    frames.current = 0;
    lastSample.current = now;

    const fps = Math.round((frameCount * 1000) / Math.max(1, elapsedMs));
    const frameMs = Number((elapsedMs / Math.max(1, frameCount)).toFixed(1));

    let instNear = 0, instMid = 0, instFar = 0, instCulled = 0, instTotal = 0;
    for (const v of Object.values(perf.current)) {
      instNear += v.near;
      instMid += v.mid;
      instFar += v.far;
      instCulled += v.culled;
      instTotal += v.total;
    }

    const perfMem = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
    const heapMb = perfMem?.usedJSHeapSize ? Math.round(perfMem.usedJSHeapSize / (1024 * 1024)) : undefined;

    onStats({
      fps,
      frameMs,
      calls: gl.info?.render?.calls ?? 0,
      triangles: gl.info?.render?.triangles ?? 0,
      instNear,
      instMid,
      instFar,
      instCulled,
      instTotal,
      dynamic: vis.current.size,
      geometries: gl.info?.memory?.geometries ?? 0,
      textures: gl.info?.memory?.textures ?? 0,
      heapMb,
    });
  });
  return null;
}

export interface WorkCanvasProps {
  objects: SceneObjectData[];
  worlds: Map<string, THREE.Matrix4>;
  staticIds: Set<string>;
  forced: Set<string>;
  assetUrls: Record<string, string>;
  selectedId: string | null;
  selectedIds: string[];
  onSelect: (id: string | null, additive?: boolean) => void;
  onTransformEnd: (id: string, world: THREE.Matrix4) => void;
  onBatchTransformEnd: (updates: { id: string; world: THREE.Matrix4 }[]) => void;
  mode: "translate" | "rotate";
  snap: boolean;
  rackSnap: boolean;
  activeTool: AuthorToolMode;
  turningRadius: number;
  measurements: MeasurementSegment[];
  onAddMeasurement: (seg: MeasurementSegment) => void;
  flyToTarget: FlyToTarget | null;
  onFlyTo: (pos: Vec3, radius?: number) => void;
  prefs: ViewPrefs;
  runtime: Runtime;
  twinEngine: TwinEngine;
  rosClient: RosBridgeClient;
  rosDriveScene: boolean;
  rosShowLidar: boolean;
  rosGoalPick: boolean;
  rosActiveGoal: [number, number] | null;
  rosSelectedRobot: string;
  onPickRosGoal: (x: number, z: number) => void;
  workspaceMode: WorkspaceMode;
  zones: ZoneDef[];
  selectedZoneId: string | null;
  interactiveZones: boolean;
  showAreasInAuthor: boolean;
  drawingArea: boolean;
  onSelectZone: (zoneId: string) => void;
  onFinishDrawArea: (x: [number, number], z: [number, number]) => void;
  overlays: TwinOverlayPrefs;
  cameraPreset: CameraPreset;
  cameraPresetSeq: number;
  playing: boolean;
  paused: boolean;
  timeScale: number;
  epoch: number;
  bridgeRef: React.MutableRefObject<CanvasBridge | null>;
  onJointDefs: (asset: string, defs: JointDef[]) => void;
  onStats: (s: PerfStats) => void;
  onBackend: (label: string) => void;
}

const HOME_ARR: [number, number, number] = [0.0, 1.0, 2.2];
const HOME = new THREE.Vector3(...HOME_ARR);

export default function WorkCanvas(p: WorkCanvasProps) {
  return (
    <CanvasErrorBoundary onError={p.onBackend}>
      <WorkCanvasInner {...p} />
    </CanvasErrorBoundary>
  );
}

function WorkCanvasInner(p: WorkCanvasProps) {
  const { objects, worlds, staticIds, forced, prefs, selectedId, selectedIds, onBackend } = p;
  const groups = useRef(new Map<string, THREE.Object3D>());
  const selectedRef = useRef<string | null>(selectedId);
  const gizmoBusy = useRef(false);
  const [selGroup, setSelGroup] = useState<THREE.Object3D | null>(null);
  const vis = useRef(new Map<string, VisEntry>());
  const perf = useRef<PerfCounters>({});
  const live = useRef<LiveDrag | null>(null);
  const dirty = useRef(0);
  const [snapGuides, setSnapGuides] = useState<SnapGuideLine[]>([]);

  // Multi-selection centroid pivot
  const multiPivotRef = useRef<THREE.Group | null>(null);
  const [multiPivotObj, setMultiPivotObj] = useState<THREE.Object3D | null>(null);
  const multiInitialRef = useRef<{
    pivotInv: THREE.Matrix4;
    roots: { id: string; origWorld: THREE.Matrix4; isStatic: boolean }[];
    staticDescIds: Set<string>;
  } | null>(null);

  useEffect(() => { onBackend("WebGL2"); }, [onBackend]);

  const register = useCallback((id: string, node: THREE.Object3D | null) => {
    if (node) groups.current.set(id, node); else groups.current.delete(id);
    if (id === selectedRef.current) setSelGroup(node);
  }, []);

  useEffect(() => {
    selectedRef.current = selectedId;
    setSelGroup(selectedId ? groups.current.get(selectedId) ?? null : null);
  }, [selectedId]);

  // --- Route dynamic objects (non-static, runtime-forced, or manually transparent) to DynNode
  const byId = useMemo(() => new Map(objects.map((o) => [o.id, o])), [objects]);
  const children = useMemo(() => childrenIndex(objects), [objects]);
  const dyn = useMemo(() => {
    const s = new Set<string>();
    for (const o of objects) {
      const op = o.components.renderer?.opacity;
      const hasCustomOpacity = op !== undefined && op < 0.99;
      if (!staticIds.has(o.id) || forced.has(o.id) || hasCustomOpacity) s.add(o.id);
    }
    return s;
  }, [objects, staticIds, forced]);
  const roots = useMemo(() => objects.filter((o) => dyn.has(o.id) && !(o.parentId && dyn.has(o.parentId))), [objects, dyn]);
  const statics = useMemo(
    () =>
      objects.filter((o) => {
        const op = o.components.renderer?.opacity;
        return staticIds.has(o.id) && !(op !== undefined && op < 0.99);
      }),
    [objects, staticIds],
  );

  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const byIdRef = useRef(byId);
  byIdRef.current = byId;
  const activeToolRef = useRef(p.activeTool);
  activeToolRef.current = p.activeTool;
  const onFlyToRef = useRef(p.onFlyTo);
  onFlyToRef.current = p.onFlyTo;

  const handleDoubleClickItem = useCallback((id: string, point: Vec3) => {
    if (activeToolRef.current !== "select") return;
    const obj = byIdRef.current.get(id);
    const asset = obj ? getEntityAsset(obj) : null;
    const [w, d, h] = getAssetFootprint(asset);
    const radius = asset === "warehouse" ? 4.5 : Math.max(w, d, h) * 0.65;
    onFlyToRef.current(point, radius);
  }, []);

  const ctx: NodeCtx = useMemo(() => ({
    byId,
    children,
    dyn,
    worlds,
    assetUrls: p.assetUrls,
    selectedId,
    selectedIds: selectedIdSet,
    onSelect: p.onSelect,
    onDoubleClickItem: handleDoubleClickItem,
    register,
    runtime: p.runtime,
    prefs,
    epoch: p.epoch,
    vis,
    onJointDefs: p.onJointDefs,
  }), [byId, children, dyn, worlds, p.assetUrls, selectedId, selectedIdSet, p.onSelect, handleDoubleClickItem, register, p.runtime, prefs, p.epoch, p.onJointDefs]);

  const isMulti = selectedIds.length > 1;
  const sel = !isMulti && selectedId ? byId.get(selectedId) ?? null : null;
  const selIsStatic = !!sel && staticIds.has(sel.id) && !dyn.has(sel.id);

  // Root-most selected items & centroid for multi-selection transform
  const multiInfo = useMemo(() => {
    if (selectedIds.length < 2) return null;
    const rootIds = selectedIds.filter((id) => {
      let cur = byId.get(id)?.parentId ?? null;
      let guard = 0;
      while (cur && guard++ < 64) {
        if (selectedIdSet.has(cur)) return false;
        cur = byId.get(cur)?.parentId ?? null;
      }
      return true;
    });
    if (rootIds.length < 2) return null;
    const v = new THREE.Vector3();
    let sx = 0, sy = 0, sz = 0, n = 0;
    for (const id of rootIds) {
      const wm = worlds.get(id);
      if (!wm) continue;
      v.setFromMatrixPosition(wm);
      sx += v.x;
      sy += v.y;
      sz += v.z;
      n++;
    }
    if (n === 0) return null;
    return {
      key: rootIds.join(","),
      rootIds,
      centroid: [sx / n, sy / n, sz / n] as Vec3,
    };
  }, [selectedIds, selectedIdSet, byId, worlds]);

  const setMultiPivotRef = useCallback((n: THREE.Group | null) => {
    multiPivotRef.current = n;
    setMultiPivotObj(n);
  }, []);

  useEffect(() => {
    if (multiPivotRef.current && multiInfo) {
      multiPivotRef.current.position.set(...multiInfo.centroid);
      multiPivotRef.current.rotation.set(0, 0, 0);
      multiPivotRef.current.scale.set(1, 1, 1);
      multiPivotRef.current.updateMatrixWorld(true);
    }
  }, [multiInfo]);

  // --- batches: culling / LOD settings
  const cfg = useMemo(() => ({
    frustum: prefs.frustumCull,
    cullDist: prefs.distanceCull ? prefs.cullDistance : Infinity,
    lodDist: prefs.lod ? prefs.lodDistance : Infinity,
  }), [prefs.frustumCull, prefs.distanceCull, prefs.cullDistance, prefs.lod, prefs.lodDistance]);

  const oldInv = useMemo(
    () => (sel && selIsStatic && worlds.get(sel.id) ? worlds.get(sel.id)!.clone().invert() : null), [sel, selIsStatic, worlds]);
  const subtree = useMemo(() => (sel && selIsStatic ? descendantsOf(objects, sel.id) : null), [sel, selIsStatic, objects]);

  // Precompute neighbor snap targets for Rack-to-Rack magnetic snapping
  const snapNeighbors = useMemo(() => {
    if (!sel || !p.rackSnap || p.mode !== "translate") return null;
    const selAsset = getEntityAsset(sel);
    const [sw, sd] = getAssetFootprint(selAsset);
    const ignored = subtree ?? new Set([sel.id]);
    const list: { x: number; z: number; halfW: number; halfD: number; asset: string | null }[] = [];
    const v = new THREE.Vector3();
    for (const o of objects) {
      if (ignored.has(o.id) || o.kind !== "obstacle") continue;
      const asset = getEntityAsset(o);
      if (!asset || asset === "warehouse" || asset === "track" || asset === "tote") continue;
      const wm = worlds.get(o.id);
      if (!wm) continue;
      v.setFromMatrixPosition(wm);
      const [w, d] = getAssetFootprint(asset);
      list.push({ x: v.x, z: v.z, halfW: w * 0.5, halfD: d * 0.5, asset });
    }
    return { selHalfW: sw * 0.5, selHalfD: sd * 0.5, selAsset, list };
  }, [sel, subtree, p.rackSnap, p.mode, objects, worlds]);

  const { themeId } = useTheme();
  const backdrop = useMemo(
    () => resolveCanvasBackdrop(prefs.canvasBg, themeId),
    [prefs.canvasBg, themeId],
  );

  const tmpPos = useMemo(() => new THREE.Vector3(), []);
  const tmpMat = useMemo(() => new THREE.Matrix4(), []);
  const tmpInv = useMemo(() => new THREE.Matrix4(), []);
  const tmpLocal = useMemo(() => new THREE.Matrix4(), []);

  return (
    <div className="work-canvas-fill" style={{ background: backdrop.bg }}>
      <Canvas
        shadows
        dpr={[1, 1.5]}
        camera={{ position: [14.5, 11.5, 17.5], fov: 42, near: 0.05, far: 300 }}
        gl={{ antialias: true, powerPreference: "high-performance", toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1.05 }}
        onCreated={({ gl }) => {
          const context = gl.getContext();
          const label =
            typeof WebGL2RenderingContext !== "undefined" && context instanceof WebGL2RenderingContext
              ? "WebGL2"
              : "WebGL1";
          onBackend(label);
          gl.domElement.addEventListener("webglcontextlost", (e) => {
            e.preventDefault();
            onBackend("error: context lost");
          });
          gl.domElement.addEventListener("webglcontextrestored", () => {
            onBackend(label);
          });
        }}
        onPointerMissed={() => {
          if (!gizmoBusy.current && p.activeTool === "select") p.onSelect(null);
        }}
      >
        <color attach="background" args={[backdrop.bg]} />
        <StudioEnvironment
          fogColor={backdrop.fogColor}
          fogDensity={backdrop.fogDensity}
          envIntensity={backdrop.envIntensity}
        />
        {prefs.defaultLight ? (
          <>
            <ambientLight intensity={backdrop.ambientIntensity} color={backdrop.ambientColor} />
            <hemisphereLight args={[backdrop.hemiSky, backdrop.hemiGround, backdrop.hemiIntensity]} />
            <directionalLight
              position={[10, 16, 10]} intensity={1.15} castShadow={prefs.shadows}
              shadow-mapSize={[1024, 1024]} shadow-bias={-0.0005}
              shadow-camera-left={-16} shadow-camera-right={16} shadow-camera-top={16} shadow-camera-bottom={-16}
            />
          </>
        ) : (
          <ambientLight intensity={0.04} />
        )}

        <ViewGrid
          fineCenter={backdrop.fineCenter}
          fineGrid={backdrop.fineGrid}
          fineOpacity={backdrop.fineOpacity}
          coarseCenter={backdrop.coarseCenter}
          coarseGrid={backdrop.coarseGrid}
          coarseOpacity={backdrop.coarseOpacity}
        />
        {prefs.showGizmos && p.workspaceMode === "author" && <axesHelper args={[1.2]} />}

        <StaticBatches
          statics={statics}
          worlds={worlds}
          assetUrls={p.assetUrls}
          hidden={forced}
          cfg={cfg}
          live={live}
          dirty={dirty}
          perf={perf}
          onSelect={p.onSelect}
          onDoubleClickItem={handleDoubleClickItem}
        />

        {roots.map((o) => <DynNode key={`${o.id}:${p.epoch}`} id={o.id} root ctx={ctx} />)}

        <TwinOverlays
          workspaceMode={p.workspaceMode}
          objects={objects}
          worlds={worlds}
          zones={p.zones}
          selectedId={selectedId}
          selectedZoneId={p.selectedZoneId}
          interactiveZones={p.interactiveZones}
          showAreasInAuthor={p.showAreasInAuthor}
          onSelectZone={p.onSelectZone}
          overlays={p.overlays}
          runtime={p.runtime}
          costmap={p.runtime.costmap}
        />

        <MultiSelectHighlights
          selectedIds={selectedIds}
          primaryId={isMulti ? null : selectedId}
          byId={byId}
          worlds={worlds}
          showGizmos={prefs.showGizmos && p.workspaceMode === "author" && !p.playing}
        />

        <SnapGuidesOverlay guides={snapGuides} />

        <Measure3DOverlay
          active={p.workspaceMode === "author" && !p.playing && p.activeTool === "measure"}
          turningRadius={p.turningRadius}
          measurements={p.measurements}
          costmap={p.runtime.costmap}
          objects={objects}
          worlds={worlds}
          onAddMeasurement={p.onAddMeasurement}
        />

        <FloorDoubleClickFlyTo
          enabled={p.activeTool === "select" && !p.rosGoalPick && !p.drawingArea}
          onFlyTo={p.onFlyTo}
        />

        <FloorAreaDrawOverlay
          active={p.drawingArea}
          snap={p.snap}
          onComplete={p.onFinishDrawArea}
        />

        <RosLidarOverlay
          rosClient={p.rosClient}
          runtime={p.runtime}
          enabled={p.rosShowLidar && p.rosDriveScene}
          selectedRobot={p.rosSelectedRobot}
        />

        <RosNavGoalOverlay
          active={p.rosGoalPick}
          activeGoal={p.rosActiveGoal}
          onPickGoal={p.onPickRosGoal}
        />

        {sel && selIsStatic && worlds.get(sel.id) && (
          <StaticProxy
            o={sel}
            world={worlds.get(sel.id)!}
            url={sel.components.renderer?.asset ? p.assetUrls[sel.components.renderer.asset] : undefined}
            register={register}
            showGizmos={prefs.showGizmos}
          />
        )}

        {/* Single-object TransformControls with Rack-to-Rack magnetic snapping */}
        {selGroup && sel && !isMulti && !p.playing && p.workspaceMode === "author" && p.activeTool === "select" && (
          <TransformControls
            key={sel.id}
            object={selGroup}
            mode={p.mode}
            space={prefs.space}
            size={0.9}
            translationSnap={p.snap ? 0.1 : null}
            rotationSnap={p.snap ? THREE.MathUtils.degToRad(15) : null}
            onMouseDown={() => { gizmoBusy.current = true; }}
            onObjectChange={() => {
              if (snapNeighbors && p.mode === "translate") {
                selGroup.updateWorldMatrix(true, false);
                tmpPos.setFromMatrixPosition(selGroup.matrixWorld);
                const threshold = 0.24;
                let bestDx = threshold;
                let snapX: number | null = null;
                let guideX: SnapGuideLine | null = null;

                let bestDz = threshold;
                let snapZ: number | null = null;
                let guideZ: SnapGuideLine | null = null;

                const isRack = snapNeighbors.selAsset === "rack";
                for (const n of snapNeighbors.list) {
                  // Align X centers when reasonably near in Z
                  if (Math.abs(tmpPos.z - n.z) < 9) {
                    const dx = Math.abs(tmpPos.x - n.x);
                    if (dx < bestDx) {
                      bestDx = dx;
                      snapX = n.x;
                      guideX = { points: [[n.x, 0.04, Math.min(tmpPos.z, n.z) - 0.8], [n.x, 0.04, Math.max(tmpPos.z, n.z) + 0.8]] };
                    }
                  }
                  // Flush bay X snap for adjacent racks along same row
                  if (isRack && n.asset === "rack" && Math.abs(tmpPos.z - n.z) < 0.8) {
                    const pitch = 1.25;
                    for (const cand of [n.x + pitch, n.x - pitch]) {
                      const dx = Math.abs(tmpPos.x - cand);
                      if (dx < bestDx) {
                        bestDx = dx;
                        snapX = cand;
                        guideX = { points: [[cand, 0.04, n.z - 0.8], [cand, 0.04, n.z + 0.8]] };
                      }
                    }
                  }

                  // Align Z centers when near in X
                  if (Math.abs(tmpPos.x - n.x) < 9) {
                    const dz = Math.abs(tmpPos.z - n.z);
                    if (dz < bestDz) {
                      bestDz = dz;
                      snapZ = n.z;
                      guideZ = { points: [[Math.min(tmpPos.x, n.x) - 0.8, 0.04, n.z], [Math.max(tmpPos.x, n.x) + 0.8, 0.04, n.z]] };
                    }
                  }
                  // Standard back-to-back or aisle pitch Z snap for racks
                  if (isRack && n.asset === "rack" && Math.abs(tmpPos.x - n.x) < 2.6) {
                    const b2b = snapNeighbors.selHalfD + n.halfD + 0.08;
                    const aisle = snapNeighbors.selHalfD + n.halfD + 2.2;
                    for (const cand of [n.z + b2b, n.z - b2b, n.z + aisle, n.z - aisle]) {
                      const dz = Math.abs(tmpPos.z - cand);
                      if (dz < bestDz) {
                        bestDz = dz;
                        snapZ = cand;
                        guideZ = { points: [[Math.min(tmpPos.x, n.x) - 1.0, 0.04, cand], [Math.max(tmpPos.x, n.x) + 1.0, 0.04, cand]] };
                      }
                    }
                  }
                }

                if (snapX !== null || snapZ !== null) {
                  const targetX = snapX ?? tmpPos.x;
                  const targetZ = snapZ ?? tmpPos.z;
                  if (selGroup.parent && selGroup.parent.parent) {
                    tmpPos.set(targetX, tmpPos.y, targetZ);
                    selGroup.parent.worldToLocal(tmpPos);
                    selGroup.position.x = tmpPos.x;
                    selGroup.position.z = tmpPos.z;
                  } else {
                    selGroup.position.x = targetX;
                    selGroup.position.z = targetZ;
                  }
                }
                const nextGuides: SnapGuideLine[] = [];
                if (guideX) nextGuides.push(guideX);
                if (guideZ) nextGuides.push(guideZ);
                setSnapGuides(nextGuides);
              }

              if (!selIsStatic || !oldInv || !subtree) return;
              selGroup.updateWorldMatrix(true, false);
              live.current = { ids: subtree, delta: new THREE.Matrix4().multiplyMatrices(selGroup.matrixWorld, oldInv) };
              dirty.current++;
            }}
            onMouseUp={() => {
              selGroup.updateWorldMatrix(true, false);
              p.onTransformEnd(sel.id, selGroup.matrixWorld.clone());
              live.current = null;
              dirty.current++;
              setSnapGuides([]);
              setTimeout(() => { gizmoBusy.current = false; }, 60);
            }}
          />
        )}

        {/* Multi-object centroid TransformControls */}
        {multiInfo && (
          <group ref={setMultiPivotRef} position={multiInfo.centroid} />
        )}
        {multiInfo && multiPivotObj && !p.playing && p.workspaceMode === "author" && p.activeTool === "select" && (
          <TransformControls
            key={`multi-${multiInfo.key}`}
            object={multiPivotObj}
            mode={p.mode}
            space="world"
            size={1.0}
            translationSnap={p.snap ? 0.1 : null}
            rotationSnap={p.snap ? THREE.MathUtils.degToRad(15) : null}
            onMouseDown={() => {
              gizmoBusy.current = true;
              multiPivotObj.updateWorldMatrix(true, false);
              const pivotInv = multiPivotObj.matrixWorld.clone().invert();
              const rootList: { id: string; origWorld: THREE.Matrix4; isStatic: boolean }[] = [];
              const staticDescIds = new Set<string>();
              for (const rid of multiInfo.rootIds) {
                const wm = worlds.get(rid);
                if (!wm) continue;
                const isStat = staticIds.has(rid) && !dyn.has(rid);
                rootList.push({ id: rid, origWorld: wm.clone(), isStatic: isStat });
                if (isStat) {
                  for (const d of descendantsOf(objects, rid)) staticDescIds.add(d);
                }
              }
              multiInitialRef.current = { pivotInv, roots: rootList, staticDescIds };
            }}
            onObjectChange={() => {
              const init = multiInitialRef.current;
              if (!init) return;
              multiPivotObj.updateWorldMatrix(true, false);
              const delta = new THREE.Matrix4().multiplyMatrices(multiPivotObj.matrixWorld, init.pivotInv);
              if (init.staticDescIds.size > 0) {
                live.current = { ids: init.staticDescIds, delta };
                dirty.current++;
              }
              for (const r of init.roots) {
                if (r.isStatic) continue;
                const node = groups.current.get(r.id);
                if (!node) continue;
                tmpMat.multiplyMatrices(delta, r.origWorld);
                if (node.parent) {
                  node.parent.updateWorldMatrix(true, false);
                  tmpInv.copy(node.parent.matrixWorld).invert();
                  tmpLocal.multiplyMatrices(tmpInv, tmpMat);
                  tmpLocal.decompose(node.position, node.quaternion, node.scale);
                } else {
                  tmpMat.decompose(node.position, node.quaternion, node.scale);
                }
              }
            }}
            onMouseUp={() => {
              const init = multiInitialRef.current;
              if (init) {
                multiPivotObj.updateWorldMatrix(true, false);
                const delta = new THREE.Matrix4().multiplyMatrices(multiPivotObj.matrixWorld, init.pivotInv);
                const updates = init.roots.map((r) => ({
                  id: r.id,
                  world: new THREE.Matrix4().multiplyMatrices(delta, r.origWorld),
                }));
                p.onBatchTransformEnd(updates);
              }
              multiInitialRef.current = null;
              live.current = null;
              dirty.current++;
              setTimeout(() => { gizmoBusy.current = false; }, 60);
            }}
          />
        )}

        <OrbitControls
          makeDefault
          enabled={p.activeTool !== "box_select"}
          enableDamping
          target={HOME_ARR}
          minDistance={1.2}
          maxDistance={80}
          minZoom={0.15}
          maxZoom={25}
          maxPolarAngle={Math.PI / 2 - 0.02}
        />
        <CameraRig cameraMode={prefs.cameraMode} />
        <FocusController
          selectedId={isMulti ? null : selectedId}
          enabled={prefs.focusSelection && !(p.workspaceMode === "twin" && p.overlays.followSelected)}
          getObject={() => selGroup}
          vis={vis}
          home={HOME}
        />
        <TwinCameraController
          preset={p.cameraPreset}
          presetSeq={p.cameraPresetSeq}
          flyToTarget={p.flyToTarget}
          followId={selectedId}
          followEnabled={p.workspaceMode === "twin" && p.overlays.followSelected}
          runtime={p.runtime}
          worlds={worlds}
        />
        <CameraCollisionGuard costmap={p.runtime.costmap} />

        {prefs.showGizmos && (
          <GizmoHelper alignment="bottom-right" margin={[84, 84]}>
            <GizmoViewcube
              color={backdrop.cubeColor}
              strokeColor={backdrop.cubeStroke}
              textColor={backdrop.cubeText}
              hoverColor={backdrop.cubeHover}
              opacity={0.95}
            />
          </GizmoHelper>
        )}

        <DynamicVisibility vis={vis} prefs={prefs} selectedId={selectedId} />
        <RuntimeDriver
          runtime={p.runtime}
          twinEngine={p.twinEngine}
          rosClient={p.rosClient}
          rosDriveScene={p.rosDriveScene}
          objects={objects}
          worlds={worlds}
          playing={p.playing}
          paused={p.paused}
          timeScale={p.timeScale}
        />
        <StatsProbe perf={perf} vis={vis} onStats={p.onStats} />
        <Bridge bridgeRef={p.bridgeRef} objects={objects} worlds={worlds} />
      </Canvas>
    </div>
  );
}
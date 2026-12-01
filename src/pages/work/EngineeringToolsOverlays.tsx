import React, { useEffect, useMemo, useRef, useState } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { Html, Line } from "@react-three/drei";
import * as THREE from "three";
import {
  getEntityAsset,
  type AuthorToolMode,
  type CanvasBridge,
  type ClearanceStatus,
  type MeasurementSegment,
  type SceneObjectData,
  type Vec3,
} from "../../lib/workTypes";
import {
  evaluateSegmentClearance,
  getAssetFootprint,
  type OccupancyCostmap,
} from "./navigation/costmap";

const STATUS_HEX: Record<ClearanceStatus, string> = {
  pass: "#10b981",
  tight: "#f59e0b",
  collision: "#ef4444",
};

const _camPos = new THREE.Vector3();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();

/** Keeps Perspective camera above the warehouse floor and prevents flying straight through racks/walls. */
export function CameraCollisionGuard({
  costmap,
  enabled = true,
}: {
  costmap: OccupancyCostmap | null;
  enabled?: boolean;
}) {
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls) as unknown as {
    target: THREE.Vector3;
    update: () => void;
  } | null;

  useFrame(() => {
    if (!enabled) return;
    if ((camera as THREE.OrthographicCamera).isOrthographicCamera) return;

    let moved = false;
    if (camera.position.y < 0.45) {
      camera.position.y = 0.45;
      moved = true;
    }

    if (costmap && costmap.obstacles.length > 0 && camera.position.y < 4.5) {
      const r = 0.42;
      _camPos.copy(camera.position);
      for (let i = 0; i < costmap.obstacles.length; i++) {
        const b = costmap.obstacles[i];
        if (b.maxY < 0.35) continue;
        if (
          _camPos.x > b.minX - r &&
          _camPos.x < b.maxX + r &&
          _camPos.y > b.minY - r &&
          _camPos.y < b.maxY + r &&
          _camPos.z > b.minZ - r &&
          _camPos.z < b.maxZ + r
        ) {
          const penMinX = _camPos.x - (b.minX - r);
          const penMaxX = b.maxX + r - _camPos.x;
          const penMinZ = _camPos.z - (b.minZ - r);
          const penMaxZ = b.maxZ + r - _camPos.z;
          const penMaxY = b.maxY + r - _camPos.y;
          const minPen = Math.min(penMinX, penMaxX, penMinZ, penMaxZ, penMaxY);
          if (minPen === penMinX) _camPos.x = b.minX - r;
          else if (minPen === penMaxX) _camPos.x = b.maxX + r;
          else if (minPen === penMinZ) _camPos.z = b.minZ - r;
          else if (minPen === penMaxZ) _camPos.z = b.maxZ + r;
          else _camPos.y = b.maxY + r;
          moved = true;
        }
      }
      if (moved) {
        camera.position.copy(_camPos);
      }
    }

    if (moved && controls) {
      controls.update();
    }
  });

  return null;
}

/** Shared cyan wireframe highlight boxes for multi-selected static/group/light objects. */
export function MultiSelectHighlights({
  selectedIds,
  primaryId,
  byId,
  worlds,
  showGizmos,
}: {
  selectedIds: string[];
  primaryId: string | null;
  byId: Map<string, SceneObjectData>;
  worlds: Map<string, THREE.Matrix4>;
  showGizmos: boolean;
}) {
  const edgeGeo = useMemo(() => new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)), []);
  const mat = useMemo(() => new THREE.LineBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.92 }), []);

  useEffect(
    () => () => {
      edgeGeo.dispose();
      mat.dispose();
    },
    [edgeGeo, mat],
  );

  const items = useMemo(() => {
    if (!showGizmos || selectedIds.length === 0) return [];
    const out: {
      id: string;
      pos: Vec3;
      quat: [number, number, number, number];
      boxScale: Vec3;
      centerY: number;
    }[] = [];
    for (const id of selectedIds) {
      // Single-selected primary static/dynamic already gets its exact Box3Helper
      if (selectedIds.length === 1 && id === primaryId) continue;
      const o = byId.get(id);
      const wm = worlds.get(id);
      if (!o || !wm) continue;
      wm.decompose(_p, _q, _s);
      const asset = getEntityAsset(o);
      const [w, d, h] = asset ? getAssetFootprint(asset) : [0.85, 0.85, 0.85];
      const sc = Math.max(0.1, (_s.x + _s.y + _s.z) / 3);
      out.push({
        id,
        pos: [_p.x, _p.y, _p.z],
        quat: [_q.x, _q.y, _q.z, _q.w],
        boxScale: [w * sc, h * sc, d * sc],
        centerY: o.kind === "group" || o.kind === "light" ? 0 : (h * sc) * 0.5,
      });
    }
    return out;
  }, [selectedIds, primaryId, byId, worlds, showGizmos]);

  return (
    <>
      {items.map((it) => (
        <group key={it.id} position={it.pos} quaternion={it.quat}>
          <lineSegments
            geometry={edgeGeo}
            material={mat}
            position={[0, it.centerY, 0]}
            scale={it.boxScale}
          />
        </group>
      ))}
    </>
  );
}

export interface SnapGuideLine {
  points: [Vec3, Vec3];
  color?: string;
}

/** Cyan alignment guides rendered during magnetic Rack-to-Rack drag snapping. */
export function SnapGuidesOverlay({ guides }: { guides: SnapGuideLine[] }) {
  if (!guides.length) return null;
  return (
    <>
      {guides.map((g, idx) => (
        <Line
          key={idx}
          points={g.points}
          color={g.color ?? "#22d3ee"}
          lineWidth={1.8}
          dashed
          dashSize={0.3}
          gapSize={0.18}
          transparent
          opacity={0.9}
        />
      ))}
    </>
  );
}

/** 3D Distance & AMR Turning-Radius Clearance Measurement Tool. */
export function Measure3DOverlay({
  active,
  turningRadius,
  measurements,
  costmap,
  objects,
  worlds,
  onAddMeasurement,
}: {
  active: boolean;
  turningRadius: number;
  measurements: MeasurementSegment[];
  costmap: OccupancyCostmap | null;
  objects: SceneObjectData[];
  worlds: Map<string, THREE.Matrix4>;
  onAddMeasurement: (seg: MeasurementSegment) => void;
}) {
  const [startPt, setStartPt] = useState<Vec3 | null>(null);
  const [hoverPt, setHoverPt] = useState<Vec3 | null>(null);

  useEffect(() => {
    if (!active) {
      setStartPt(null);
      setHoverPt(null);
    }
  }, [active]);

  const entityCenters = useMemo(() => {
    const pts: [number, number][] = [];
    const v = new THREE.Vector3();
    for (const o of objects) {
      if (o.kind !== "obstacle" && o.kind !== "robot") continue;
      const asset = getEntityAsset(o);
      if (asset === "warehouse" || asset === "track") continue;
      const wm = worlds.get(o.id);
      if (!wm) continue;
      v.setFromMatrixPosition(wm);
      pts.push([v.x, v.z]);
    }
    return pts;
  }, [objects, worlds]);

  const snapPoint = (x: number, y: number, z: number): Vec3 => {
    let bestX = Math.round(x * 10) / 10;
    let bestZ = Math.round(z * 10) / 10;
    let bestD = 0.36;
    for (let i = 0; i < entityCenters.length; i++) {
      const [ex, ez] = entityCenters[i];
      const d = Math.hypot(ex - x, ez - z);
      if (d < bestD) {
        bestD = d;
        bestX = Number(ex.toFixed(2));
        bestZ = Number(ez.toFixed(2));
      }
    }
    return [bestX, Math.max(0, Number(y.toFixed(2))), bestZ];
  };

  const livePreview = useMemo(() => {
    if (!active || !startPt || !hoverPt) return null;
    const dx = Math.abs(hoverPt[0] - startPt[0]);
    const dy = Math.abs(hoverPt[1] - startPt[1]);
    const dz = Math.abs(hoverPt[2] - startPt[2]);
    const dist3d = Math.hypot(dx, dy, dz);
    const distXZ = Math.hypot(dx, dz);
    const check = evaluateSegmentClearance(costmap, startPt, hoverPt, turningRadius);
    return {
      a: startPt,
      b: hoverPt,
      dx,
      dy,
      dz,
      dist3d,
      distXZ,
      ...check,
    };
  }, [active, startPt, hoverPt, costmap, turningRadius]);

  return (
    <group>
      {active && (
        <mesh
          position={[0, 0.005, 0]}
          rotation={[-Math.PI / 2, 0, 0]}
          onPointerMove={(e) => {
            e.stopPropagation();
            setHoverPt(snapPoint(e.point.x, 0, e.point.z));
          }}
          onClick={(e) => {
            if (e.delta > 4) return;
            e.stopPropagation();
            const pt = snapPoint(e.point.x, 0, e.point.z);
            if (!startPt) {
              setStartPt(pt);
              setHoverPt(pt);
            } else {
              const dx = Math.abs(pt[0] - startPt[0]);
              const dy = Math.abs(pt[1] - startPt[1]);
              const dz = Math.abs(pt[2] - startPt[2]);
              const dist3d = Math.hypot(dx, dy, dz);
              if (dist3d < 0.05) return;
              const distXZ = Math.hypot(dx, dz);
              const check = evaluateSegmentClearance(costmap, startPt, pt, turningRadius);
              onAddMeasurement({
                id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                a: startPt,
                b: pt,
                dist3d: Number(dist3d.toFixed(2)),
                distXZ: Number(distXZ.toFixed(2)),
                dx: Number(dx.toFixed(2)),
                dy: Number(dy.toFixed(2)),
                dz: Number(dz.toFixed(2)),
                turningRadius,
                minClearance: check.minClearance,
                status: check.status,
                tightestPt: check.tightestPt,
              });
              setStartPt(null);
            }
          }}
        >
          <planeGeometry args={[160, 160]} />
          <meshBasicMaterial transparent opacity={0} depthWrite={false} />
        </mesh>
      )}

      {/* Hover cursor ring */}
      {active && hoverPt && (
        <mesh position={[hoverPt[0], 0.025, hoverPt[2]]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[0.1, 0.18, 24]} />
          <meshBasicMaterial color="#22d3ee" transparent opacity={0.9} depthWrite={false} side={THREE.DoubleSide} />
        </mesh>
      )}

      {/* Live preview line + turning-radius sweep ring */}
      {livePreview && livePreview.dist3d > 0.05 && (
        <MeasurementVisual
          a={livePreview.a}
          b={livePreview.b}
          dist3d={livePreview.dist3d}
          dx={livePreview.dx}
          dz={livePreview.dz}
          turningRadius={turningRadius}
          minClearance={livePreview.minClearance}
          status={livePreview.status}
          tightestPt={livePreview.tightestPt}
          dashed
        />
      )}

      {/* Committed measurements */}
      {measurements.map((m) => (
        <MeasurementVisual
          key={m.id}
          a={m.a}
          b={m.b}
          dist3d={m.dist3d}
          dx={m.dx}
          dz={m.dz}
          turningRadius={m.turningRadius}
          minClearance={m.minClearance}
          status={m.status}
          tightestPt={m.tightestPt}
        />
      ))}
    </group>
  );
}

function MeasurementVisual({
  a,
  b,
  dist3d,
  dx,
  dz,
  turningRadius,
  minClearance,
  status,
  tightestPt,
  dashed,
}: {
  a: Vec3;
  b: Vec3;
  dist3d: number;
  dx: number;
  dz: number;
  turningRadius: number;
  minClearance: number;
  status: ClearanceStatus;
  tightestPt: Vec3;
  dashed?: boolean;
}) {
  const color = STATUS_HEX[status];
  const mid: Vec3 = [(a[0] + b[0]) * 0.5, Math.max(a[1], b[1]) + 0.18, (a[2] + b[2]) * 0.5];
  const pts: Vec3[] = [
    [a[0], a[1] + 0.04, a[2]],
    [b[0], b[1] + 0.04, b[2]],
  ];

  return (
    <group>
      <Line
        points={pts}
        color={color}
        lineWidth={2.5}
        dashed={Boolean(dashed)}
        dashSize={0.25}
        gapSize={0.14}
      />
      <mesh position={[a[0], a[1] + 0.05, a[2]]}>
        <sphereGeometry args={[0.07, 14, 10]} />
        <meshBasicMaterial color={color} />
      </mesh>
      <mesh position={[b[0], b[1] + 0.05, b[2]]}>
        <sphereGeometry args={[0.07, 14, 10]} />
        <meshBasicMaterial color={color} />
      </mesh>

      {/* Turning-radius sweep ring at tightest point along segment */}
      <mesh position={[tightestPt[0], 0.022, tightestPt[2]]} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[Math.max(0.05, turningRadius - 0.045), turningRadius, 40]} />
        <meshBasicMaterial color={color} transparent opacity={0.78} depthWrite={false} side={THREE.DoubleSide} />
      </mesh>

      <Html center position={mid} style={{ pointerEvents: "none" }}>
        <div className={`work-measure-badge status-${status}`}>
          <b>{dist3d.toFixed(2)}m</b>
          <span>
            ΔX {dx.toFixed(1)} · ΔZ {dz.toFixed(1)} · {status.toUpperCase()} {minClearance >= 0 ? "+" : ""}
            {minClearance.toFixed(2)}m
          </span>
        </div>
      </Html>
    </group>
  );
}

/** Passive floor double-click fly-to plane when Select tool is active. */
export function FloorDoubleClickFlyTo({
  enabled,
  onFlyTo,
}: {
  enabled: boolean;
  onFlyTo: (pos: Vec3, radius?: number) => void;
}) {
  if (!enabled) return null;
  return (
    <mesh
      position={[0, 0.002, 0]}
      rotation={[-Math.PI / 2, 0, 0]}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onFlyTo([e.point.x, 0, e.point.z], 2.2);
      }}
    >
      <planeGeometry args={[160, 160]} />
      <meshBasicMaterial transparent opacity={0} depthWrite={false} />
    </mesh>
  );
}

/** DOM marquee overlay for screen-space Box Select in Author mode. */
export function BoxSelectHtmlOverlay({
  enabled,
  activeTool,
  bridgeRef,
  onSelectIds,
}: {
  enabled: boolean;
  activeTool: AuthorToolMode;
  bridgeRef: React.MutableRefObject<CanvasBridge | null>;
  onSelectIds: (ids: string[]) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    active: boolean;
    pointerId: number;
  } | null>(null);

  useEffect(() => {
    if (!enabled) setBox(null);
  }, [enabled]);

  if (!enabled) return null;

  const isDirectTool = activeTool === "box_select";

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (!isDirectTool && !e.shiftKey) return;
    const el = hostRef.current;
    if (!el) return;
    e.stopPropagation();
    el.setPointerCapture(e.pointerId);
    const r = el.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    dragRef.current = { startX: x, startY: y, active: true, pointerId: e.pointerId };
    setBox({ left: x, top: y, width: 0, height: 0 });
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    const el = hostRef.current;
    if (!d?.active || !el) return;
    const r = el.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    setBox({
      left: Math.min(d.startX, x),
      top: Math.min(d.startY, y),
      width: Math.abs(x - d.startX),
      height: Math.abs(y - d.startY),
    });
  };

  const finish = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    const el = hostRef.current;
    if (!d?.active || !el) return;
    try {
      if (el.hasPointerCapture(d.pointerId)) el.releasePointerCapture(d.pointerId);
    } catch {
      /* ignore */
    }
    const r = el.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    const left = Math.min(d.startX, x);
    const right = Math.max(d.startX, x);
    const top = Math.min(d.startY, y);
    const bottom = Math.max(d.startY, y);
    dragRef.current = null;
    setBox(null);

    if (right - left > 6 || bottom - top > 6) {
      const hits = bridgeRef.current?.projectBoxSelect?.({
        left: r.left + left,
        top: r.top + top,
        right: r.left + right,
        bottom: r.top + bottom,
      });
      if (hits) onSelectIds(hits);
    }
  };

  return (
    <div
      ref={hostRef}
      className={`work-marquee-host${isDirectTool ? " is-active-tool" : ""}`}
      style={{ pointerEvents: isDirectTool ? "auto" : "none" }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={finish}
    >
      {box && (
        <div
          className="work-marquee-box"
          style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
        />
      )}
    </div>
  );
}

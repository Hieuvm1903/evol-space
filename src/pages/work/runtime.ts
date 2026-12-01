import * as THREE from "three";
import {
  getEntityAsset,
  getEntityScript,
  type AvoidanceState,
  type EntityKind,
  type SceneObjectData,
  type Vec3,
} from "../../lib/workTypes";
import { World } from "./ecs";
import { buildOccupancyCostmap, findPathAStar, type OccupancyCostmap } from "./navigation/costmap";
import { applyJoint, type JointRig } from "./rig";
import type { RosBridgeClient } from "./rosBridge";
import { parseScript, type Instr } from "./script";

// ---------------------------------------------------------------------------
// Components. An entity has only the ones that apply to it:
//   mover    - can drive (scripted robots)             lift     - has a prismatic lift joint
//   script   - program + interpreter state             carrying / carriedBy - pick & place link
//   belt     - acts as a conveyor                      movable  - can be picked / carried by a belt
//   ctl      - the runtime (not the editor) owns its transform now
// ---------------------------------------------------------------------------
export interface Entity {
  id: string;
  kind: EntityKind;
  label: string;
  asset: string | null;
  pos: THREE.Vector3;           // world position
  yaw: number;                  // radians about +Y (forward is +X)
  scale: number;
  node?: THREE.Object3D;        // render node (dynamic objects only)
  rig?: JointRig[];
  staticSource?: boolean;       // still lives inside an instanced batch
  promoted?: boolean;           // was static, now rendered as its own node
  movable?: true;
  ctl?: true;
  faulted?: boolean;
  rosDriven?: boolean;
  speedScale?: number;
  targetY?: number;
  gaitPhase?: number;
  jointTargets?: Map<string, number>;
  navPath?: { x: number; z: number }[];
  navIdx?: number;
  avoidanceState?: AvoidanceState;
  yieldingTo?: string | null;
  blockedSec?: number;
  speedMult?: number;
  steerBias?: number;
  mover?: { speed: number; turnRate: number; goal: { x: number; z: number } | null; faceYaw: number | null };
  lift?: { value: number; target: number; min: number; max: number; speed: number };
  script?: { program: Instr[]; pc: number; loops: { start: number; remaining: number }[]; timer: number; active: boolean; done: boolean };
  carrying?: Entity;
  carriedBy?: Entity;
  belt?: { speed: number; length: number; width: number; top: number };
}

const REACH = 1.8;       // m, horizontal pick/place reach
const PLACE_REACH = 2.6;
const V_TOL = 0.35;      // m, vertical tolerance when picking
const CARRY_H = 0.156;   // m, platform top above the robot origin
const WHEEL_R = 0.05;
const TRACK = 0.25;      // m, wheel offset from the centreline
const TAU = Math.PI * 2;
const wrap = (a: number) => { a = ((a + Math.PI) % TAU + TAU) % TAU - Math.PI; return a; };
const MOTION_OPS = new Set(["goto", "face", "turn", "lift", "pick", "place", "alt", "joint"]);

const _m = new THREE.Matrix4();
const _inv = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _eu = new THREE.Euler();

export class Runtime {
  world = new World<Entity>();
  byId = new Map<string, Entity>();
  nodes = new Map<string, { group: THREE.Object3D; rig: JointRig[] }>();
  costmap: OccupancyCostmap | null = null;
  logs: string[] = [];
  logVersion = 0;
  running = false;
  time = 0;
  pickups = 0;
  deliveries = 0;
  onPromote?: (id: string) => void;
  private lastLog = new Map<string, number>();

  rebuildCostmap(objects: SceneObjectData[], worlds: Map<string, THREE.Matrix4>) {
    this.costmap = buildOccupancyCostmap(objects, worlds);
  }

  getPlannedPathThree(id: string): Vec3[] | undefined {
    const e = this.byId.get(id);
    if (!e?.navPath || e.navPath.length === 0) return undefined;
    const startIdx = Math.max(0, e.navIdx ?? 0);
    if (startIdx >= e.navPath.length) return undefined;
    const pts: Vec3[] = [[e.pos.x, 0.05, e.pos.z]];
    for (let i = startIdx; i < e.navPath.length; i++) {
      pts.push([e.navPath[i].x, 0.05, e.navPath[i].z]);
    }
    return pts;
  }

  // ------------------------------------------------------------------ lifecycle
  start(
    objects: SceneObjectData[], worlds: Map<string, THREE.Matrix4>, staticIds: Set<string>,
    onPromote?: (id: string) => void,
  ) {
    this.stop();
    this.onPromote = onPromote;
    this.running = true;
    this.time = 0;
    this.pickups = 0;
    this.deliveries = 0;
    this.logs = [];
    this.logVersion++;
    this.rebuildCostmap(objects, worlds);
    for (const o of objects) {
      if (o.kind !== "robot" && o.kind !== "obstacle") continue;
      const w = worlds.get(o.id);
      if (!w) continue;
      w.decompose(_p, _q, _s);
      const asset = getEntityAsset(o);
      const e: Entity = {
        id: o.id, kind: o.kind, label: o.label, asset, pos: _p.clone(),
        yaw: _eu.setFromQuaternion(_q, "YXZ").y, scale: _s.x,
        speedScale: 1,
        targetY: _p.y,
        gaitPhase: 0,
        avoidanceState: "clear",
        yieldingTo: null,
        blockedSec: 0,
        speedMult: 1,
        steerBias: 0,
      };
      const isStatic = staticIds.has(o.id);
      if (isStatic) e.staticSource = true;
      this.world.add(e);
      if (!isStatic) this.flag(e, "movable");
      this.byId.set(o.id, e);
      const n = this.nodes.get(o.id);
      if (n && !isStatic) { e.node = n.group; e.rig = n.rig; }

      const scriptText = getEntityScript(o);
      if (scriptText?.trim()) {
        const { program, errors } = parseScript(scriptText);
        if (errors.length) {
          for (const er of errors) this.log(`${o.label} line ${er.line}: ${er.message}`);
          continue;
        }
        if (isStatic && program.some((i) => MOTION_OPS.has(i.op))) {
          this.log(`${o.label} is static, so it can't move — untick Static to animate it`);
        }
        this.world.set(e, "mover", { speed: 1, turnRate: 2.5, goal: null, faceYaw: null });
        this.world.set(e, "script", { program, pc: 0, loops: [], timer: 0, active: false, done: false });
        if (!isStatic) this.flag(e, "ctl");
      }
    }
    for (const e of this.world.entities()) this.setupJoints(e);
  }

  stop() {
    this.running = false;
    this.world.clear();
    this.byId.clear();
  }

  setEntityControl(id: string, patch: { faulted?: boolean; speedScale?: number }) {
    const e = this.byId.get(id);
    if (!e) return;
    if (patch.faulted !== undefined) e.faulted = patch.faulted;
    if (patch.speedScale !== undefined) e.speedScale = patch.speedScale;
  }

  /** Drives named status tower lamps (tower_green, tower_amber, tower_red) or charger LEDs on live nodes. */
  setStatusLamp(id: string, status: "nominal" | "warning" | "fault" | "offline") {
    const node = this.nodes.get(id)?.group;
    if (!node) return;
    node.traverse((child) => {
      const m = child as THREE.Mesh;
      if (!m.isMesh || !m.material) return;
      const mat = Array.isArray(m.material) ? m.material[0] : m.material;
      const std = mat as THREE.MeshStandardMaterial;
      if (!std || !("emissiveIntensity" in std)) return;
      if (child.name === "tower_green") {
        std.emissiveIntensity = status === "nominal" ? 2.4 : 0.15;
      } else if (child.name === "tower_amber") {
        std.emissiveIntensity = status === "warning" ? 2.8 : 0.15;
      } else if (child.name === "tower_red") {
        std.emissiveIntensity = status === "fault" ? 3.2 : 0.15;
      }
    });
  }

  /** Called by the renderer whenever a dynamic object's node (re)mounts. */
  attach(id: string, group: THREE.Object3D, rig: JointRig[]) {
    this.nodes.set(id, { group, rig });
    const e = this.byId.get(id);
    if (e) { e.node = group; e.rig = rig; this.setupJoints(e); }
  }
  detach(id: string, group?: THREE.Object3D) {
    const n = this.nodes.get(id);
    if (n && (!group || n.group === group)) this.nodes.delete(id);
    const e = this.byId.get(id);
    if (e && (!group || e.node === group)) { e.node = undefined; e.rig = undefined; }
  }

  private setupJoints(e: Entity) {
    if (!e.rig || e.lift || !e.mover) return;
    const lift = e.rig.find((r) => r.def.name === "lift_slide" || (r.def.type === "prismatic" && Math.abs(r.axis.y) > 0.5));
    if (lift && e.asset === "robot") {
      this.world.set(e, "lift", { value: 0, target: 0, min: lift.def.lower, max: lift.def.upper, speed: 0.15 });
    }
  }

  log(msg: string) {
    const last = this.lastLog.get(msg);
    if (last !== undefined && this.time - last < 3) return;
    this.lastLog.set(msg, this.time);
    this.logs.push(`[${this.time.toFixed(1)}s] ${msg}`);
    if (this.logs.length > 80) this.logs.shift();
    this.logVersion++;
  }

  // ------------------------------------------------------------------ tick
  tick(dt: number) {
    if (!this.running || dt <= 0) return;
    this.time += dt;
    for (const e of this.world.with("script", "mover")) {
      if (!e.script!.done && !e.faulted && !e.rosDriven) this.step(e, dt * (e.speedScale ?? 1));
    }
    this.avoidance(dt);
    this.motion(dt);
    this.lifts(dt);
    this.jointMotors(dt);
    this.carry();
    this.belts(dt);
    this.sync();
  }

  /** Applies live ROS2 /tf, /odom, and /joint_states onto matching scene entities. */
  applyRosState(ros: RosBridgeClient, dt: number, enabled = true) {
    if (!this.running) return;
    if (!enabled || ros.getStatus() !== "connected") {
      for (const e of this.world.entities()) {
        if (e.rosDriven) e.rosDriven = false;
      }
      return;
    }

    const now = Date.now();
    const alpha = Math.min(1, dt * 16);

    for (const e of this.world.entities()) {
      if (e.kind !== "robot") continue;
      const pose = ros.poses.get(e.label);
      const jState = ros.jointStates.get(e.label);
      const hasPose = Boolean(pose && now - pose.updatedAt < 5000);
      const hasJoints = Boolean(jState && now - jState.updatedAt < 5000);

      if (!hasPose && !hasJoints) {
        if (e.rosDriven) e.rosDriven = false;
        continue;
      }

      e.rosDriven = true;
      this.flag(e, "ctl");
      this.flag(e, "movable");
      if (e.staticSource && !e.promoted) {
        e.promoted = true;
        this.onPromote?.(e.id);
      }

      if (hasPose && pose) {
        const prevX = e.pos.x;
        const prevZ = e.pos.z;
        const prevYaw = e.yaw;

        e.pos.x += (pose.pos[0] - e.pos.x) * alpha;
        e.pos.y += (pose.pos[1] - e.pos.y) * alpha;
        e.pos.z += (pose.pos[2] - e.pos.z) * alpha;
        const yawDiff = wrap(pose.yaw - e.yaw);
        e.yaw = wrap(e.yaw + yawDiff * alpha);

        const dist = Math.hypot(e.pos.x - prevX, e.pos.z - prevZ);
        const dyaw = wrap(e.yaw - prevYaw);

        if (e.rig) {
          if (dist > 1e-4 || Math.abs(dyaw) > 1e-4) {
            const wr = e.asset === "truck" ? 0.5 : WHEEL_R;
            for (const r of e.rig) {
              if (!r.def.name.startsWith("wheel")) continue;
              const v = dist + dyaw * TRACK * r.side;
              applyJoint(r, r.value + (v / wr) * r.spinSign);
            }
          }
          if (e.asset === "drone" && e.pos.y > 0.15) {
            for (const r of e.rig) {
              if (r.def.name.startsWith("rotor_")) {
                applyJoint(r, r.value + 28 * dt);
              }
            }
          }
        }
      }

      if (hasJoints && jState && e.rig) {
        for (const r of e.rig) {
          const val = jState.joints[r.def.name];
          if (typeof val === "number" && Number.isFinite(val)) {
            applyJoint(r, val);
          }
        }
      }
    }

    this.sync();
  }

  // ------------------------------------------------------------------ script interpreter
  private find(label: string, from: Entity): Entity | null {
    const key = label.toLowerCase();
    let best: Entity | null = null, bd = Infinity;
    for (const e of this.world.entities()) {
      if (e === from) continue;
      if (e.label.toLowerCase() !== key && e.asset?.toLowerCase() !== key) continue;
      const d = e.pos.distanceToSquared(from.pos);
      if (d < bd) { bd = d; best = e; }
    }
    return best;
  }

  private step(e: Entity, dt: number) {
    const s = e.script!, m = e.mover!;
    for (let guard = 0; guard < 32; guard++) {
      const ins = s.program[s.pc];
      if (!ins) { s.done = true; return; }
      switch (ins.op) {
        case "speed": m.speed = ins.value; s.pc++; break;
        case "alt": {
          e.targetY = ins.value;
          s.pc++;
          break;
        }
        case "joint": {
          const r = e.rig?.find((x) => x.def.name === ins.name);
          if (!r) { s.pc++; break; }
          if (!e.jointTargets) e.jointTargets = new Map();
          const clamped = r.def.type === "continuous" ? ins.value : Math.min(r.def.upper, Math.max(r.def.lower, ins.value));
          if (!s.active) {
            e.jointTargets.set(ins.name, clamped);
            s.active = true;
          }
          if (Math.abs(r.value - clamped) < 0.02) {
            s.active = false;
            s.pc++;
            break;
          }
          return;
        }
        case "loop": s.loops.push({ start: s.pc, remaining: ins.count }); s.pc++; break;
        case "end": {
          const top = s.loops[s.loops.length - 1];
          if (!top) { s.pc++; break; }
          top.remaining--;
          if (top.remaining > 0) s.pc = top.start + 1; else { s.loops.pop(); s.pc++; }
          break;
        }
        case "halt": s.done = true; return;
        case "belt":
          this.world.set(e, "belt", { speed: ins.speed, length: ins.length, width: ins.width, top: ins.top });
          s.pc++; break;
        case "wait":
          if (!s.active) { s.timer = ins.seconds; s.active = true; }
          s.timer -= dt;
          if (s.timer <= 0) { s.active = false; s.pc++; break; }
          return;
        case "goto": {
          if (!s.active) {
            let x = ins.x, z = ins.z;
            if (ins.label) {
              const t = this.find(ins.label, e);
              if (!t) { this.log(`${e.label}: goto '${ins.label}' — no such object`); s.pc++; break; }
              x = t.pos.x + ins.dx; z = t.pos.z + ins.dz;
            }
            const useCostmap = this.costmap && (e.asset === "robot" || e.asset === "humanoid");
            const path = useCostmap
              ? findPathAStar(this.costmap!, [e.pos.x, e.pos.z], [x, z])
              : [{ x, z }];
            e.navPath = path;
            e.navIdx = 0;
            m.goal = path[0] ? { x: path[0].x, z: path[0].z } : { x, z };
            s.active = true;
          }
          if (m.goal === null) {
            if (e.navPath && e.navIdx !== undefined && e.navIdx + 1 < e.navPath.length) {
              e.navIdx += 1;
              const nextWp = e.navPath[e.navIdx];
              m.goal = { x: nextWp.x, z: nextWp.z };
              return;
            }
            e.navPath = undefined;
            e.navIdx = undefined;
            s.active = false;
            s.pc++;
            break;
          }
          return;
        }
        case "face": {
          if (!s.active) {
            const t = this.find(ins.label, e);
            if (!t) { this.log(`${e.label}: face '${ins.label}' — no such object`); s.pc++; break; }
            m.faceYaw = Math.atan2(-(t.pos.z - e.pos.z), t.pos.x - e.pos.x); s.active = true;
          }
          if (m.faceYaw === null) { s.active = false; s.pc++; break; }
          return;
        }
        case "turn":
          if (!s.active) { m.faceYaw = wrap(e.yaw + (ins.deg * Math.PI) / 180); s.active = true; }
          if (m.faceYaw === null) { s.active = false; s.pc++; break; }
          return;
        case "lift": {
          if (!e.lift) { this.log(`${e.label}: no lift joint — 'lift' ignored`); s.pc++; break; }
          if (!s.active) { e.lift.target = Math.min(e.lift.max, Math.max(e.lift.min, ins.value)); s.active = true; }
          if (Math.abs(e.lift.value - e.lift.target) < 1e-3) { s.active = false; s.pc++; break; }
          return;
        }
        case "pick": {
          s.pc++;
          if (e.carrying) { this.log(`${e.label}: already carrying something`); break; }
          const it = this.findItem(e, ins.query);
          if (!it) { this.log(`${e.label}: pick '${ins.query}' — nothing in reach (check position and lift height)`); break; }
          this.grab(e, it);
          break;
        }
        case "place": {
          s.pc++;
          const it = e.carrying;
          if (!it) { this.log(`${e.label}: place with nothing carried`); break; }
          const t = this.find(ins.label, e);
          if (!t) { this.log(`${e.label}: place '${ins.label}' — no such object`); break; }
          if (Math.hypot(t.pos.x - e.pos.x, t.pos.z - e.pos.z) > PLACE_REACH) {
            this.log(`${e.label}: '${ins.label}' is out of reach for place`); break;
          }
          it.pos.set(t.pos.x + ins.dx, t.pos.y + ins.dy, t.pos.z + ins.dz);
          this.release(e, it);
          break;
        }
      }
    }
  }

  private findItem(carrier: Entity, query: string): Entity | null {
    const key = query.toLowerCase();
    const platformY = carrier.pos.y + CARRY_H * carrier.scale + (carrier.lift?.value ?? 0);
    let best: Entity | null = null, bd = Infinity;
    for (const it of this.world.entities()) {
      if (it === carrier || it.mover || it.carriedBy) continue;
      if (it.label.toLowerCase() !== key && it.asset?.toLowerCase() !== key) continue;
      const d = Math.hypot(it.pos.x - carrier.pos.x, it.pos.z - carrier.pos.z);
      if (d > REACH || Math.abs(it.pos.y - platformY) > V_TOL) continue;
      if (d < bd) { bd = d; best = it; }
    }
    return best;
  }

  private grab(carrier: Entity, it: Entity) {
    this.world.set(carrier, "carrying", it);
    this.world.set(it, "carriedBy", carrier);
    this.flag(it, "ctl");
    this.flag(it, "movable");
    this.pickups++;
    if (it.staticSource && !it.promoted) {
      it.promoted = true;
      this.onPromote?.(it.id);
    }
  }

  private flag(e: Entity, key: "ctl" | "movable") {
    if (!e[key]) this.world.set(e, key, true);
  }

  private release(carrier: Entity, it: Entity) {
    this.world.unset(carrier, "carrying");
    this.world.unset(it, "carriedBy");
    this.deliveries++;
  }

  // ------------------------------------------------------------------ systems
  /** Pairwise forward-cone proximity yielding & deadlock tracking for ground mobile fleet. */
  private avoidance(dt: number) {
    const mobile: Entity[] = [];
    for (const e of this.world.entities()) {
      if (e.kind !== "robot" || e.staticSource) continue;
      if (e.asset !== "robot" && e.asset !== "humanoid") continue;
      e.avoidanceState = "clear";
      e.yieldingTo = null;
      e.speedMult = 1;
      e.steerBias = 0;
      mobile.push(e);
    }

    for (let i = 0; i < mobile.length; i++) {
      const a = mobile[i];
      if (a.faulted || a.rosDriven || !a.mover?.goal) {
        a.blockedSec = 0;
        continue;
      }

      const fwdX = Math.cos(a.yaw);
      const fwdZ = -Math.sin(a.yaw);

      for (let j = 0; j < mobile.length; j++) {
        if (i === j) continue;
        const b = mobile[j];
        const dx = b.pos.x - a.pos.x;
        const dz = b.pos.z - a.pos.z;
        const d = Math.hypot(dx, dz);
        if (d > 1.85 || d < 1e-4) continue;

        const dirX = dx / d;
        const dirZ = dz / d;
        const forwardDot = fwdX * dirX + fwdZ * dirZ;
        if (forwardDot < 0.25) continue;

        // Deterministic priority: stationary/faulted gets yielded around, carrying wins, then alphabetical label
        const bMoving = Boolean(b.mover?.goal && !b.faulted);
        const aYields =
          !bMoving ||
          (Boolean(b.carrying) && !a.carrying) ||
          (Boolean(b.carrying) === Boolean(a.carrying) && a.label.localeCompare(b.label) > 0);

        if (!aYields && d > 1.05) continue;

        if (d < 0.95) {
          a.speedMult = 0;
          a.avoidanceState = "blocked";
          a.yieldingTo = b.label;
        } else {
          a.speedMult = Math.min(a.speedMult ?? 1, 0.35);
          if (a.avoidanceState !== "blocked") {
            a.avoidanceState = "yielding";
            a.yieldingTo = b.label;
          }
          // Gentle right-hand lateral passing bias
          const crossY = fwdX * dirZ - fwdZ * dirX;
          a.steerBias = crossY >= 0 ? -0.45 : 0.45;
        }
      }

      if (a.avoidanceState === "blocked") {
        a.blockedSec = (a.blockedSec ?? 0) + dt;
        if (a.blockedSec > 3.5) {
          this.log(`${a.label}: yielding to ${a.yieldingTo ?? "traffic"} (${a.blockedSec.toFixed(1)}s)`);
        }
      } else {
        a.blockedSec = 0;
      }
    }
  }

  private motion(dt: number) {
    for (const e of this.world.with("mover")) {
      if (e.faulted || e.rosDriven) continue;
      const m = e.mover!;
      const scale = (e.speedScale ?? 1) * (e.speedMult ?? 1);
      const turnScale = e.speedScale ?? 1;
      let dist = 0, dyaw = 0;

      // Altitude climbing for aerial drones
      if (e.targetY !== undefined && Math.abs(e.pos.y - e.targetY) > 0.01) {
        const yStep = 1.6 * turnScale * dt;
        const diff = e.targetY - e.pos.y;
        e.pos.y += Math.abs(diff) <= yStep ? diff : Math.sign(diff) * yStep;
      }

      if (m.faceYaw !== null) {
        const err = wrap(m.faceYaw - e.yaw), step = m.turnRate * turnScale * dt;
        if (Math.abs(err) <= step) { e.yaw = m.faceYaw; dyaw = err; m.faceYaw = null; }
        else { dyaw = Math.sign(err) * step; e.yaw += dyaw; }
      } else if (m.goal) {
        const dx = m.goal.x - e.pos.x, dz = m.goal.z - e.pos.z, d = Math.hypot(dx, dz);
        const reachTol = e.navPath && e.navIdx !== undefined && e.navIdx < e.navPath.length - 1 ? 0.18 : 0.05;
        if (d < reachTol) m.goal = null;
        else {
          const desiredYaw = wrap(Math.atan2(-dz, dx) + (e.steerBias ?? 0));
          const err = wrap(desiredYaw - e.yaw);
          dyaw = Math.max(-m.turnRate * turnScale * dt, Math.min(m.turnRate * turnScale * dt, err));
          e.yaw += dyaw;
          if (Math.abs(wrap(desiredYaw - e.yaw)) < 0.55 && scale > 0.01) {
            dist = Math.min(m.speed * scale * dt, d);
            e.pos.x += Math.cos(e.yaw) * dist;
            e.pos.z -= Math.sin(e.yaw) * dist;
          }
        }
      }

      if (e.rig) {
        // Wheels (AMRs and Trucks)
        if (dist || dyaw) {
          const wr = e.asset === "truck" ? 0.5 : WHEEL_R;
          for (const r of e.rig) {
            if (!r.def.name.startsWith("wheel")) continue;
            const v = dist + dyaw * TRACK * r.side;
            applyJoint(r, r.value + (v / wr) * r.spinSign);
          }
        }
        // Drone rotors spin continuously whenever airborne
        if (e.asset === "drone" && e.pos.y > 0.15) {
          for (const r of e.rig) {
            if (r.def.name.startsWith("rotor_")) {
              applyJoint(r, r.value + 28 * scale * dt);
            }
          }
        }
        // Humanoid walking gait when moving
        if (e.asset === "humanoid") {
          e.gaitPhase = (e.gaitPhase ?? 0) + (dist > 0 ? dist * 4.5 : 0);
          const swing = dist > 0 ? Math.sin(e.gaitPhase) * 0.42 : 0;
          for (const r of e.rig) {
            if (r.def.name === "knee_l_pitch") applyJoint(r, swing);
            else if (r.def.name === "knee_r_pitch") applyJoint(r, -swing);
            else if (r.def.name === "elbow_l_pitch") applyJoint(r, -swing * 0.7 - 0.25);
            else if (r.def.name === "elbow_r_pitch") applyJoint(r, swing * 0.7 - 0.25);
          }
        }
      }
    }
  }

  private lifts(dt: number) {
    for (const e of this.world.with("lift")) {
      if (e.faulted) continue;
      const l = e.lift!;
      const diff = l.target - l.value, step = l.speed * (e.speedScale ?? 1) * dt;
      if (Math.abs(diff) <= step) l.value = l.target; else l.value += Math.sign(diff) * step;
      const r = e.rig?.find((x) => x.def.name === "lift_slide" || x.def.type === "prismatic");
      if (r) applyJoint(r, l.value);
    }
  }

  private jointMotors(dt: number) {
    for (const e of this.world.with("mover")) {
      if (e.faulted || !e.jointTargets || !e.rig) continue;
      const scale = e.speedScale ?? 1;
      for (const [name, target] of e.jointTargets.entries()) {
        const r = e.rig.find((x) => x.def.name === name);
        if (!r) continue;
        const speed = r.def.type === "prismatic" ? 0.9 * scale : 1.8 * scale;
        const diff = target - r.value;
        const step = speed * dt;
        const next = Math.abs(diff) <= step ? target : r.value + Math.sign(diff) * step;
        applyJoint(r, next);
      }
    }
  }

  private carry() {
    for (const e of this.world.with("carrying")) {
      const it = e.carrying!;
      it.pos.set(e.pos.x, e.pos.y + CARRY_H * e.scale + (e.lift?.value ?? 0), e.pos.z);
      it.yaw = e.yaw;
    }
  }

  private belts(dt: number) {
    const belts = this.world.with("belt");
    if (!belts.length) return;
    for (const b of belts) {
      if (b.faulted) continue;
      const cfg = b.belt!;
      const dx = Math.cos(b.yaw), dz = -Math.sin(b.yaw);
      const top = b.pos.y + cfg.top;
      const onBelt: { it: Entity; along: number; across: number }[] = [];
      for (const it of this.world.with("movable")) {
        if (it === b || it.mover || it.carriedBy) continue;
        const rx = it.pos.x - b.pos.x, rz = it.pos.z - b.pos.z;
        const along = rx * dx + rz * dz, across = rx * -dz + rz * dx;
        if (Math.abs(across) > cfg.width / 2 || Math.abs(along) > cfg.length / 2 || Math.abs(it.pos.y - top) > 0.2) continue;
        onBelt.push({ it, along, across });
      }
      onBelt.sort((a, c) => c.along - a.along);
      let limit = cfg.length / 2 - 0.3;
      const spd = cfg.speed * (b.speedScale ?? 1);
      for (const e of onBelt) {
        const along = Math.max(e.along, Math.min(e.along + spd * dt, limit));
        limit = along - 0.58;
        e.it.pos.set(b.pos.x + dx * along - dz * e.across, top, b.pos.z + dz * along + dx * e.across);
        this.flag(e.it, "ctl");
      }
    }
  }

  /** Writes runtime-owned transforms to the render nodes (world -> the node's local space). */
  private sync() {
    for (const e of this.world.with("ctl")) {
      const n = e.node;
      if (!n?.parent) continue;
      _q.setFromAxisAngle(_up, e.yaw);
      _m.compose(e.pos, _q, _s.setScalar(e.scale));
      n.parent.updateWorldMatrix(true, false);
      _inv.copy(n.parent.matrixWorld).invert();
      _m.premultiply(_inv).decompose(n.position, n.quaternion, n.scale);
    }
  }

  /** Restores poses from a replay snapshot frame into live render nodes. */
  applyReplayPoses(poses: Record<string, { pos: [number, number, number]; yaw: number; lift: number }>) {
    for (const [id, pose] of Object.entries(poses)) {
      const n = this.nodes.get(id);
      if (!n?.group.parent) continue;
      _p.set(pose.pos[0], pose.pos[1], pose.pos[2]);
      _q.setFromAxisAngle(_up, pose.yaw);
      _m.compose(_p, _q, _s.setScalar(1));
      n.group.parent.updateWorldMatrix(true, false);
      _inv.copy(n.group.parent.matrixWorld).invert();
      _m.premultiply(_inv).decompose(n.group.position, n.group.quaternion, n.group.scale);
      const lift = n.rig.find((r) => r.def.name === "lift_slide" || r.def.type === "prismatic");
      if (lift) applyJoint(lift, pose.lift);
    }
  }

  get entityCount() { return this.world.size; }
}

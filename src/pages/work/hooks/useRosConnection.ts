import { useCallback, useEffect, useRef, useState } from "react";
import type * as THREE from "three";
import { notify } from "../../../lib/notify";
import { computeWorlds, effectiveStatic } from "../../../lib/sceneMath";
import type {
  AssetTelemetry,
  FacilityKpis,
  FaultKind,
  ModelSetRow,
  ReplayFrame,
  RosConnectionMode,
  SceneObjectData,
  TwinAlert,
  TwinScenario,
  ZoneDef,
} from "../../../lib/workTypes";
import { defaultRosWsUrl, normalizeRosWsUrl, RosBridgeClient } from "../rosBridge";
import { Runtime } from "../runtime";
import { useWorkStore } from "../stores/useWorkStore";
import { TwinEngine } from "../twinEngine";

export function useRosConnection() {
  const runtimeRef = useRef<Runtime | null>(null);
  if (!runtimeRef.current) runtimeRef.current = new Runtime();
  const runtime = runtimeRef.current;

  const twinRef = useRef<TwinEngine | null>(null);
  if (!twinRef.current) twinRef.current = new TwinEngine();
  const twinEngine = twinRef.current;

  const rosRef = useRef<RosBridgeClient | null>(null);
  if (!rosRef.current) rosRef.current = new RosBridgeClient();
  const rosClient = rosRef.current;

  const [kpis, setKpis] = useState<FacilityKpis>(() => twinEngine.getKpis());
  const [fleet, setFleet] = useState<AssetTelemetry[]>([]);
  const [allTelemetry, setAllTelemetry] = useState<AssetTelemetry[]>([]);
  const [alerts, setAlerts] = useState<TwinAlert[]>([]);
  const [replayFrames, setReplayFrames] = useState<ReplayFrame[]>([]);
  const [replayIndex, setReplayIndex] = useState<number | null>(null);
  const [scenario, setScenario] = useState<TwinScenario>("nominal");

  // Initialize default ROS WS URL once
  useEffect(() => {
    const store = useWorkStore.getState();
    if (!store.rosUrl) {
      store.setRosUrl(defaultRosWsUrl());
    }
  }, []);

  // Keep occupancy costmap updated in Author mode whenever objects change
  const objects = useWorkStore((s) => s.objects);
  const playing = useWorkStore((s) => s.playing);
  useEffect(() => {
    if (objects.length === 0) {
      runtime.costmap = null;
      return;
    }
    const timer = setTimeout(() => {
      runtime.rebuildCostmap(objects, computeWorlds(objects));
    }, 80);
    return () => clearTimeout(timer);
  }, [objects, runtime]);

  // 4Hz HUD telemetry snapshot polling
  useEffect(() => {
    const t = setInterval(() => {
      const store = useWorkStore.getState();
      setKpis(twinEngine.getKpis());
      setFleet(twinEngine.getFleetList());
      setAllTelemetry(twinEngine.getAllTelemetry());
      setAlerts(twinEngine.getAlerts());
      setReplayFrames([...twinEngine.getReplayFrames()]);
      setScenario(twinEngine.getScenario());
      store.setStreamStatus(twinEngine.getStreamStatus());
      store.setRosStatus(rosClient.getStatus());
      store.setRosGraphSnapshot(
        [...rosClient.nodes],
        Array.from(rosClient.topics.values()),
        [...rosClient.logs],
      );
      if (store.playing) {
        store.setLogs([...runtime.logs]);
      }
    }, 250);
    return () => clearInterval(t);
  }, [runtime, twinEngine, rosClient]);

  const disconnectStreams = useCallback(() => {
    twinEngine.disconnectStream();
    rosClient.disconnect();
  }, [twinEngine, rosClient]);

  const startSimulation = useCallback(
    (objs: SceneObjectData[], setRef: ModelSetRow | null, zonesSnap?: ZoneDef[]) => {
      const store = useWorkStore.getState();
      const w = computeWorlds(objs);
      const st = effectiveStatic(objs, store.prefs.instancing);
      runtime.start(objs, w, st, (id) =>
        store.setForced((cur) => (cur.has(id) ? cur : new Set(cur).add(id))),
      );
      store.setForced(new Set());
      setReplayIndex(null);
      store.bumpEpoch();
      store.setPlaying(true);
      store.setPaused(false);
      if (setRef) {
        store.setSavedKey(JSON.stringify([setRef.version, objs, zonesSnap ?? store.zones]));
      }
    },
    [runtime],
  );

  const play = useCallback(
    (worlds: Map<string, THREE.Matrix4>, staticIds: Set<string>) => {
      const store = useWorkStore.getState();
      if (store.playing) return;
      runtime.start(store.objects, worlds, staticIds, (id) =>
        store.setForced((cur) => (cur.has(id) ? cur : new Set(cur).add(id))),
      );
      store.setForced(new Set());
      setReplayIndex(null);
      store.bumpEpoch();
      store.setPlaying(true);
      store.setPaused(false);
      if (store.workspaceMode === "author") store.updateUi({ log: true });
    },
    [runtime],
  );

  const stop = useCallback(() => {
    const store = useWorkStore.getState();
    if (!store.playing) return;
    runtime.stop();
    twinEngine.reset();
    if (rosClient.getStatus() === "connected") {
      store.setRosActiveGoal(null);
      rosClient.resetWorld().catch(() => {});
    }
    store.setPlaying(false);
    store.setPaused(false);
    setReplayIndex(null);
    setScenario("nominal");
    store.setForced(new Set());
    store.bumpEpoch();
  }, [runtime, twinEngine, rosClient]);

  const handleReplaySeek = useCallback(
    (idx: number | null) => {
      const store = useWorkStore.getState();
      if (idx === null) {
        setReplayIndex(null);
        store.setPaused(false);
        return;
      }
      const frames = twinEngine.getReplayFrames();
      const frame = frames[idx];
      if (!frame) return;
      setReplayIndex(idx);
      store.setPaused(true);
      runtime.applyReplayPoses(frame.entities);
    },
    [twinEngine, runtime],
  );

  const handleScenario = useCallback(
    (s: TwinScenario, worlds: Map<string, THREE.Matrix4>, staticIds: Set<string>) => {
      const store = useWorkStore.getState();
      if (!store.playing && store.objects.some((o) => Boolean(o.kind === "robot" && o.components.robot?.script?.trim()))) {
        play(worlds, staticIds);
      }
      twinEngine.applyScenario(s, runtime);
      setScenario(s);
      setAlerts(twinEngine.getAlerts());
      setFleet(twinEngine.getFleetList());
    },
    [play, twinEngine, runtime],
  );

  const handleInjectFault = useCallback(
    (id: string, kind: FaultKind) => {
      const store = useWorkStore.getState();
      twinEngine.injectFault(id, kind, runtime);
      if (rosClient.getStatus() === "connected" && store.rosDriveScene) {
        const obj = store.objects.find((o) => o.id === id);
        if (obj) {
          const mapped = kind === "overheat" || kind === "battery" ? kind : "jam";
          rosClient.sendFault(obj.label, mapped).catch(() => {});
        }
      }
      setAlerts(twinEngine.getAlerts());
      setFleet(twinEngine.getFleetList());
      setAllTelemetry(twinEngine.getAllTelemetry());
    },
    [twinEngine, runtime, rosClient],
  );

  const handleClearFault = useCallback(
    (id: string) => {
      const store = useWorkStore.getState();
      twinEngine.clearFault(id, runtime);
      if (rosClient.getStatus() === "connected" && store.rosDriveScene) {
        const obj = store.objects.find((o) => o.id === id);
        if (obj) rosClient.sendFault(obj.label, "clear").catch(() => {});
      }
      setAlerts(twinEngine.getAlerts());
      setFleet(twinEngine.getFleetList());
      setAllTelemetry(twinEngine.getAllTelemetry());
    },
    [twinEngine, runtime, rosClient],
  );

  const handleSpeedScale = useCallback(
    (id: string, scale: number) => {
      twinEngine.setSpeedScale(id, scale, runtime);
      setAllTelemetry(twinEngine.getAllTelemetry());
    },
    [twinEngine, runtime],
  );

  const handleRosModeChange = useCallback((m: RosConnectionMode) => {
    const store = useWorkStore.getState();
    store.setRosMode(m);
    store.setRosUrl(m === "builtin" ? defaultRosWsUrl() : "ws://localhost:9090");
  }, []);

  const handleRosConnect = useCallback(
    (activeSet: ModelSetRow | null) => {
      const store = useWorkStore.getState();
      const rawUrl = store.rosMode === "builtin" ? defaultRosWsUrl() : store.rosUrl;
      const targetUrl = store.rosMode === "builtin" ? rawUrl : normalizeRosWsUrl(rawUrl);
      if (!targetUrl) {
        notify.error("ROS 2 URL required", "Enter a WebSocket URL (e.g. wss://xxxx.ngrok-free.app)");
        return;
      }
      store.setRosUrl(targetUrl);
      if (!store.playing && store.objects.length > 0) {
        startSimulation(store.objects, activeSet);
      }
      rosClient.connect(targetUrl, (s, detail) => {
        useWorkStore.getState().setRosStatus(s);
        if (s === "connected") {
          notify.success(
            "ROS 2 bridge connected",
            store.rosMode === "builtin" ? "Virtual ROS 2 stack running on /ws/ros" : targetUrl,
          );
        } else if (s === "error") {
          notify.error("ROS 2 connection error", detail ?? "Could not reach rosbridge WebSocket");
        }
      });
    },
    [rosClient, startSimulation],
  );

  const handleConnectStream = useCallback(
    (rawUrl: string, activeSet: ModelSetRow | null) => {
      const store = useWorkStore.getState();
      const target = normalizeRosWsUrl(rawUrl);
      if (!target) {
        notify.error("WebSocket URL required", "Enter a WebSocket URL (e.g. ws://localhost:8765/twin)");
        return;
      }
      store.setStreamUrl(target);
      if (!store.playing && store.objects.length > 0) {
        startSimulation(store.objects, activeSet);
      }
      twinEngine.connectStream(target, (s, detail) => {
        useWorkStore.getState().setStreamStatus(s);
        if (s === "connected") {
          notify.success("JSON telemetry stream connected", target);
        } else if (s === "error") {
          notify.error("WebSocket stream error", detail ?? "Could not connect to JSON telemetry stream");
        }
      });
    },
    [twinEngine, startSimulation],
  );

  const handleRosDisconnect = useCallback(() => {
    const store = useWorkStore.getState();
    rosClient.disconnect();
    store.setRosStatus("disconnected");
    store.setRosGoalPick(false);
    store.setRosTeleopKeys(false);
    store.setRosActiveGoal(null);
  }, [rosClient]);

  const handlePickRosGoal = useCallback(
    (x: number, z: number) => {
      const store = useWorkStore.getState();
      rosClient.publishGoalPose(store.rosSelectedRobot, x, z);
      store.setRosActiveGoal([x, z]);
      store.setRosGoalPick(false);
      notify.info(`Sent NavGoal to ${store.rosSelectedRobot}`, `ROS map (${x.toFixed(1)}, ${(-z).toFixed(1)})`);
    },
    [rosClient],
  );

  const rosTeleopKeys = useWorkStore((s) => s.rosTeleopKeys);
  const rosStatus = useWorkStore((s) => s.rosStatus);
  const rosSelectedRobot = useWorkStore((s) => s.rosSelectedRobot);

  useEffect(() => {
    if (!rosTeleopKeys || rosStatus !== "connected") return;
    const held = new Set<string>();
    const onDown = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, textarea, [contenteditable='true'], .ant-select")) return;
      const k = e.key.toLowerCase();
      if (["w", "a", "s", "d", "q", "e", "r", "f"].includes(k)) {
        e.preventDefault();
        held.add(k);
      }
    };
    const onUp = (e: KeyboardEvent) => {
      held.delete(e.key.toLowerCase());
    };
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    let wasZero = true;
    const timer = setInterval(() => {
      const vx = (held.has("w") ? 1.2 : 0) + (held.has("s") ? -1.0 : 0);
      const wz = (held.has("a") || held.has("q") ? 1.5 : 0) + (held.has("d") || held.has("e") ? -1.5 : 0);
      const vz = (held.has("r") ? 1.0 : 0) + (held.has("f") ? -1.0 : 0);
      const isZero = vx === 0 && wz === 0 && vz === 0;
      if (!isZero || !wasZero) {
        rosClient.publishTwist(rosSelectedRobot, [vx, 0, vz], wz);
        wasZero = isZero;
      }
    }, 100);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      clearInterval(timer);
    };
  }, [rosTeleopKeys, rosStatus, rosSelectedRobot, rosClient]);

  // Trigger costmap rebuild once when playback stops in case user inspects costmap right away
  useEffect(() => {
    if (!playing && objects.length > 0 && !runtime.costmap) {
      runtime.rebuildCostmap(objects, computeWorlds(objects));
    }
  }, [playing, objects, runtime]);

  return {
    runtime,
    twinEngine,
    rosClient,
    kpis,
    fleet,
    allTelemetry,
    alerts,
    setAlerts,
    replayFrames,
    replayIndex,
    scenario,
    disconnectStreams,
    startSimulation,
    play,
    stop,
    handleReplaySeek,
    handleScenario,
    handleInjectFault,
    handleClearFault,
    handleSpeedScale,
    handleRosModeChange,
    handleRosConnect,
    handleConnectStream,
    handleRosDisconnect,
    handlePickRosGoal,
  };
}

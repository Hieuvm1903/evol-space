import { create } from "zustand";
import type {
  AssetTelemetry,
  AuthorToolMode,
  CameraPreset,
  FacilityKpis,
  FlyToTarget,
  MeasurementSegment,
  PerfStats,
  ReplayFrame,
  RosConnectionMode,
  RosLogEntry,
  RosTopicInfo,
  SceneObjectData,
  SceneSummary,
  StreamStatus,
  TwinAlert,
  TwinOverlayPrefs,
  TwinScenario,
  Vec3,
  ViewPrefs,
  WorkspaceMode,
  ZoneDef,
} from "../../../lib/workTypes";
import { DEFAULT_ZONES } from "../TwinOverlays";

export const LAST_SCENE_KEY = "evol_work_last_scene";
export const PREFS_KEY = "evol_work_prefs";
export const UI_KEY = "evol_work_ui";
export const OVERLAYS_KEY = "evol_work_twin_overlays";
export const AI_BLUEPRINTS_KEY = "evol_work_ai_blueprints";

export const DEFAULT_PREFS: ViewPrefs = {
  instancing: true,
  frustumCull: true,
  distanceCull: true,
  cullDistance: 70,
  lod: true,
  lodDistance: 16,
  showGizmos: true,
  defaultLight: true,
  shadows: true,
  space: "world",
  cameraMode: "perspective",
  canvasBg: "auto",
  focusSelection: true,
  forceWebGL: false,
};

export const DEFAULT_UI = {
  all: true,
  side: true,
  toolbar: true,
  inspector: true,
  log: true,
  telemetry: true,
  telemetryExpanded: true,
};

export type WorkUiPrefs = typeof DEFAULT_UI;

export const DEFAULT_OVERLAYS: TwinOverlayPrefs = {
  statusHalos: true,
  pathTrails: true,
  zoneHeatmap: true,
  floatingLabels: false,
  followSelected: false,
  costmap: false,
  plannedPaths: true,
  safetyFootprints: true,
};

export function loadJson<T extends object>(key: string, def: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? { ...def, ...JSON.parse(raw) } : def;
  } catch {
    return def;
  }
}

export function saveJson(key: string, v: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* ignore */
  }
}

function defaultZonesCopy(): ZoneDef[] {
  return DEFAULT_ZONES.map((z) => ({
    ...z,
    x: [...z.x] as [number, number],
    z: [...z.z] as [number, number],
  }));
}

let lastCoalesce: { key: string; t: number } | null = null;

export interface WorkStoreState {
  // Workspace & sidebar
  workspaceMode: WorkspaceMode;
  sidebarTab: string;

  // Scene document + undo/redo
  objects: SceneObjectData[];
  past: SceneObjectData[][];
  future: SceneObjectData[][];
  sceneId: number | null;
  sceneName: string;
  savedKey: string;
  saving: boolean;
  scenes: SceneSummary[];

  // Selection (single + multi)
  selectedId: string | null;
  selectedIds: string[];

  // Authoring & engineering tools
  mode: "translate" | "rotate";
  snap: boolean;
  rackSnap: boolean;
  activeTool: AuthorToolMode;
  turningRadius: number;
  measurements: MeasurementSegment[];
  autoAisleOpen: boolean;
  flyToTarget: FlyToTarget | null;

  // View & UI prefs
  prefs: ViewPrefs;
  ui: WorkUiPrefs;
  overlays: TwinOverlayPrefs;
  cameraPreset: CameraPreset;
  cameraPresetSeq: number;

  // Floor zones
  zones: ZoneDef[];
  selectedZoneId: string | null;
  drawingArea: boolean;
  showAreasInAuthor: boolean;

  // Stats & renderer
  stats: PerfStats | null;
  backend: string;

  // Simulation playback
  playing: boolean;
  paused: boolean;
  timeScale: number;
  forced: Set<string>;
  epoch: number;
  logs: string[];

  // Digital Twin live telemetry & replay
  kpis: FacilityKpis;
  fleet: AssetTelemetry[];
  allTelemetry: AssetTelemetry[];
  alerts: TwinAlert[];
  replayFrames: ReplayFrame[];
  replayIndex: number | null;
  scenario: TwinScenario;

  // ROS 2 & WebSocket UI controls
  streamStatus: StreamStatus;
  streamUrl: string;
  rosMode: RosConnectionMode;
  rosUrl: string;
  rosStatus: StreamStatus;
  rosDriveScene: boolean;
  rosShowLidar: boolean;
  rosGoalPick: boolean;
  rosActiveGoal: [number, number] | null;
  rosTeleopKeys: boolean;
  rosSelectedRobot: string;
  rosNodes: string[];
  rosTopics: RosTopicInfo[];
  rosLogs: RosLogEntry[];

  // Actions
  setWorkspaceMode: (mode: WorkspaceMode) => void;
  setSidebarTab: (tab: string) => void;

  setObjects: (
    updater: SceneObjectData[] | ((cur: SceneObjectData[]) => SceneObjectData[]),
    coalesceKey?: string,
  ) => void;
  undo: () => void;
  redo: () => void;
  resetObjects: (objs: SceneObjectData[]) => void;

  setSceneId: (id: number | null) => void;
  setSceneName: (name: string) => void;
  setSavedKey: (key: string) => void;
  setSaving: (saving: boolean) => void;
  setScenes: (scenes: SceneSummary[]) => void;

  selectSingle: (id: string | null) => void;
  toggleSelect: (id: string) => void;
  setSelection: (ids: string[]) => void;
  clearSelection: () => void;

  setMode: (mode: "translate" | "rotate") => void;
  setSnap: (snap: boolean) => void;
  setRackSnap: (rackSnap: boolean) => void;
  setActiveTool: (tool: AuthorToolMode) => void;
  setTurningRadius: (radius: number) => void;
  addMeasurement: (seg: MeasurementSegment) => void;
  clearMeasurements: () => void;
  setAutoAisleOpen: (open: boolean) => void;
  triggerFlyTo: (pos: Vec3, radius?: number) => void;

  updatePrefs: (patch: Partial<ViewPrefs>) => void;
  updateUi: (patch: Partial<WorkUiPrefs>) => void;
  updateOverlays: (patch: Partial<TwinOverlayPrefs>) => void;
  setCameraPreset: (preset: CameraPreset) => void;
  bumpCameraPresetSeq: () => void;

  setZones: (updater: ZoneDef[] | ((cur: ZoneDef[]) => ZoneDef[])) => void;
  setSelectedZoneId: (id: string | null) => void;
  setDrawingArea: (drawing: boolean) => void;
  setShowAreasInAuthor: (show: boolean) => void;

  setStats: (stats: PerfStats | null) => void;
  setBackend: (backend: string) => void;

  setPlaying: (playing: boolean) => void;
  setPaused: (paused: boolean) => void;
  setTimeScale: (scale: number) => void;
  setForced: (updater: Set<string> | ((cur: Set<string>) => Set<string>)) => void;
  bumpEpoch: () => void;
  setLogs: (logs: string[]) => void;

  setReplayIndex: (idx: number | null) => void;
  setScenario: (s: TwinScenario) => void;
  setAlerts: (alerts: TwinAlert[]) => void;
  setFleet: (fleet: AssetTelemetry[]) => void;
  setAllTelemetry: (all: AssetTelemetry[]) => void;
  setKpis: (kpis: FacilityKpis) => void;
  setReplayFrames: (frames: ReplayFrame[]) => void;

  setStreamStatus: (s: StreamStatus) => void;
  setStreamUrl: (url: string) => void;
  setRosMode: (m: RosConnectionMode) => void;
  setRosUrl: (url: string) => void;
  setRosStatus: (s: StreamStatus) => void;
  setRosDriveScene: (v: boolean) => void;
  setRosShowLidar: (v: boolean) => void;
  setRosGoalPick: (v: boolean | ((cur: boolean) => boolean)) => void;
  setRosActiveGoal: (g: [number, number] | null) => void;
  setRosTeleopKeys: (v: boolean) => void;
  setRosSelectedRobot: (id: string) => void;
  setRosGraphSnapshot: (nodes: string[], topics: RosTopicInfo[], logs: RosLogEntry[]) => void;
}

export const useWorkStore = create<WorkStoreState>((set) => ({
  workspaceMode: "twin",
  sidebarTab: "twin",

  objects: [],
  past: [],
  future: [],
  sceneId: null,
  sceneName: "Warehouse Twin",
  savedKey: "",
  saving: false,
  scenes: [],

  selectedId: null,
  selectedIds: [],

  mode: "translate",
  snap: true,
  rackSnap: true,
  activeTool: "select",
  turningRadius: 0.75,
  measurements: [],
  autoAisleOpen: false,
  flyToTarget: null,

  prefs: loadJson(PREFS_KEY, DEFAULT_PREFS),
  ui: loadJson(UI_KEY, DEFAULT_UI),
  overlays: loadJson(OVERLAYS_KEY, DEFAULT_OVERLAYS),
  cameraPreset: "overview",
  cameraPresetSeq: 0,

  zones: defaultZonesCopy(),
  selectedZoneId: null,
  drawingArea: false,
  showAreasInAuthor: true,

  stats: null,
  backend: "",

  playing: false,
  paused: false,
  timeScale: 1,
  forced: new Set(),
  epoch: 0,
  logs: [],

  kpis: {
    throughputPerHr: 0,
    activeRobots: 0,
    totalRobots: 0,
    avgUtilizationPct: 0,
    avgCycleSec: 0,
    totalPowerKw: 0,
    activeAlerts: 0,
    uptimeSec: 0,
    totalPickups: 0,
    totalDeliveries: 0,
  },
  fleet: [],
  allTelemetry: [],
  alerts: [],
  replayFrames: [],
  replayIndex: null,
  scenario: "nominal",

  streamStatus: "disconnected",
  streamUrl: "ws://localhost:8765/twin",
  rosMode: "builtin",
  rosUrl: "",
  rosStatus: "disconnected",
  rosDriveScene: true,
  rosShowLidar: true,
  rosGoalPick: false,
  rosActiveGoal: null,
  rosTeleopKeys: false,
  rosSelectedRobot: "AMR-1",
  rosNodes: [],
  rosTopics: [],
  rosLogs: [],

  setWorkspaceMode: (workspaceMode) => set({ workspaceMode }),
  setSidebarTab: (sidebarTab) => set({ sidebarTab }),

  setObjects: (updater, coalesceKey) =>
    set((s) => {
      const next = typeof updater === "function" ? updater(s.objects) : updater;
      if (next === s.objects) return s;
      const now = Date.now();
      const coalesce = !!coalesceKey && lastCoalesce?.key === coalesceKey && now - lastCoalesce.t < 800;
      lastCoalesce = coalesceKey ? { key: coalesceKey, t: now } : null;
      return {
        objects: next,
        past: coalesce ? s.past : [...s.past.slice(-49), s.objects],
        future: [],
      };
    }),

  undo: () =>
    set((s) => {
      if (!s.past.length) return s;
      lastCoalesce = null;
      const prev = s.past[s.past.length - 1];
      return {
        objects: prev,
        past: s.past.slice(0, -1),
        future: [s.objects, ...s.future],
      };
    }),

  redo: () =>
    set((s) => {
      if (!s.future.length) return s;
      lastCoalesce = null;
      const next = s.future[0];
      return {
        objects: next,
        past: [...s.past, s.objects],
        future: s.future.slice(1),
      };
    }),

  resetObjects: (objects) => {
    lastCoalesce = null;
    set({ objects, past: [], future: [] });
  },

  setSceneId: (sceneId) => set({ sceneId }),
  setSceneName: (sceneName) => set({ sceneName }),
  setSavedKey: (savedKey) => set({ savedKey }),
  setSaving: (saving) => set({ saving }),
  setScenes: (scenes) => set({ scenes }),

  selectSingle: (id) =>
    set({
      selectedId: id,
      selectedIds: id ? [id] : [],
    }),

  toggleSelect: (id) =>
    set((s) => {
      const exists = s.selectedIds.includes(id);
      const next = exists ? s.selectedIds.filter((x) => x !== id) : [...s.selectedIds, id];
      return {
        selectedIds: next,
        selectedId: next.length > 0 ? next[next.length - 1] : null,
      };
    }),

  setSelection: (ids) =>
    set(() => {
      const unique = Array.from(new Set(ids));
      return {
        selectedIds: unique,
        selectedId: unique.length > 0 ? unique[unique.length - 1] : null,
      };
    }),

  clearSelection: () => set({ selectedId: null, selectedIds: [] }),

  setMode: (mode) => set({ mode }),
  setSnap: (snap) => set({ snap }),
  setRackSnap: (rackSnap) => set({ rackSnap }),
  setActiveTool: (activeTool) => set({ activeTool }),
  setTurningRadius: (turningRadius) => set({ turningRadius: Math.max(0.2, Math.min(3.5, turningRadius)) }),
  addMeasurement: (seg) => set((s) => ({ measurements: [...s.measurements.slice(-15), seg] })),
  clearMeasurements: () => set({ measurements: [] }),
  setAutoAisleOpen: (autoAisleOpen) => set({ autoAisleOpen }),
  triggerFlyTo: (pos, radius = 1.6) =>
    set((s) => ({
      flyToTarget: {
        pos,
        radius,
        seq: (s.flyToTarget?.seq ?? 0) + 1,
      },
    })),

  updatePrefs: (patch) =>
    set((s) => {
      const next = { ...s.prefs, ...patch };
      saveJson(PREFS_KEY, next);
      return { prefs: next };
    }),

  updateUi: (patch) =>
    set((s) => {
      const next = { ...s.ui, ...patch };
      saveJson(UI_KEY, next);
      return { ui: next };
    }),

  updateOverlays: (patch) =>
    set((s) => {
      const next = { ...s.overlays, ...patch };
      saveJson(OVERLAYS_KEY, next);
      return { overlays: next };
    }),

  setCameraPreset: (cameraPreset) => set({ cameraPreset }),
  bumpCameraPresetSeq: () => set((s) => ({ cameraPresetSeq: s.cameraPresetSeq + 1 })),

  setZones: (updater) =>
    set((s) => ({
      zones: typeof updater === "function" ? updater(s.zones) : updater,
    })),
  setSelectedZoneId: (selectedZoneId) => set({ selectedZoneId }),
  setDrawingArea: (drawingArea) => set({ drawingArea }),
  setShowAreasInAuthor: (showAreasInAuthor) => set({ showAreasInAuthor }),

  setStats: (stats) => set({ stats }),
  setBackend: (backend) => set({ backend }),

  setPlaying: (playing) => set({ playing }),
  setPaused: (paused) => set({ paused }),
  setTimeScale: (timeScale) => set({ timeScale }),
  setForced: (updater) =>
    set((s) => ({
      forced: typeof updater === "function" ? updater(s.forced) : updater,
    })),
  bumpEpoch: () => set((s) => ({ epoch: s.epoch + 1 })),
  setLogs: (logs) => set({ logs }),

  setReplayIndex: (replayIndex) => set({ replayIndex }),
  setScenario: (scenario) => set({ scenario }),
  setAlerts: (alerts) => set({ alerts }),
  setFleet: (fleet) => set({ fleet }),
  setAllTelemetry: (allTelemetry) => set({ allTelemetry }),
  setKpis: (kpis) => set({ kpis }),
  setReplayFrames: (replayFrames) => set({ replayFrames }),

  setStreamStatus: (streamStatus) => set({ streamStatus }),
  setStreamUrl: (streamUrl) => set({ streamUrl }),
  setRosMode: (rosMode) => set({ rosMode }),
  setRosUrl: (rosUrl) => set({ rosUrl }),
  setRosStatus: (rosStatus) => set({ rosStatus }),
  setRosDriveScene: (rosDriveScene) => set({ rosDriveScene }),
  setRosShowLidar: (rosShowLidar) => set({ rosShowLidar }),
  setRosGoalPick: (v) =>
    set((s) => ({ rosGoalPick: typeof v === "function" ? v(s.rosGoalPick) : v })),
  setRosActiveGoal: (rosActiveGoal) => set({ rosActiveGoal }),
  setRosTeleopKeys: (rosTeleopKeys) => set({ rosTeleopKeys }),
  setRosSelectedRobot: (rosSelectedRobot) => set({ rosSelectedRobot }),
  setRosGraphSnapshot: (rosNodes, rosTopics, rosLogs) => set({ rosNodes, rosTopics, rosLogs }),
}));

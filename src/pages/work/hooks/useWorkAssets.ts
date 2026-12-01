import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useGLTF } from "@react-three/drei";
import * as THREE from "three";
import { useConfirm } from "../../../components/ConfirmDialog";
import { useAuth } from "../../../contexts/AuthContext";
import { fetchLayout, fileUrl, getModelSet, listModelSets, meshAssets } from "../../../lib/modelsService";
import { notify } from "../../../lib/notify";
import {
  cloneSubtree,
  computeWorlds,
  DEFAULT_LIGHT,
  descendantsOf,
  effectiveStatic,
  newId,
  normalizeObject,
  removeSubtree,
  reparent,
  toLocalData,
} from "../../../lib/sceneMath";
import { deleteScene, getScene, listScenes, saveScene } from "../../../lib/scenesService";
import {
  getEntityAsset,
  isRobotAsset,
  type AiGenerateOptions,
  type AiModelBlueprint,
  type AutoAisleParams,
  type CanvasBridge,
  type JointDef,
  type LightType,
  type ModelSetRow,
  type SceneObjectData,
  type SceneSummary,
  type Vec3,
  type ZoneDef,
} from "../../../lib/workTypes";
import {
  assembleAndExportGlb,
  downloadBuiltAiAsset,
  requestAiModelBlueprint,
  type BuiltAiAsset,
} from "../aiModelBuilder";
import { extractZones, layoutToObjects } from "../layoutImport";
import { AI_BLUEPRINTS_KEY, LAST_SCENE_KEY, saveJson, useWorkStore } from "../stores/useWorkStore";
import { DEFAULT_ZONES } from "../TwinOverlays";
import {
  downloadUploadedAsset,
  loadUploadedModelFile,
  type UploadedModelAsset,
} from "../uploadedModelLoader";

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String((e as { message?: unknown })?.message ?? e));
const snap01 = (n: number) => Math.round(n * 10) / 10;

interface UseWorkAssetsOpts {
  startSimulation: (objs: SceneObjectData[], setRef: ModelSetRow | null, zonesSnap?: ZoneDef[]) => void;
  stopSimulation: () => void;
  disconnectStreams: () => void;
}

export function useWorkAssets({ startSimulation, stopSimulation, disconnectStreams }: UseWorkAssetsOpts) {
  const { user, isAdmin } = useAuth();
  const confirmDialog = useConfirm();

  const [sets, setSets] = useState<ModelSetRow[]>([]);
  const [activeSetId, setActiveSetId] = useState<number | null>(null);
  const [loadingSets, setLoadingSets] = useState(true);
  const [jointDefs, setJointDefs] = useState<Record<string, JointDef[]>>({});

  const [aiAssets, setAiAssets] = useState<Record<string, BuiltAiAsset>>({});
  const aiAssetsRef = useRef<Record<string, BuiltAiAsset>>({});
  const [aiGenerating, setAiGenerating] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  const [uploadedAssets, setUploadedAssets] = useState<Record<string, UploadedModelAsset>>({});
  const uploadedAssetsRef = useRef<Record<string, UploadedModelAsset>>({});
  const [uploadingModels, setUploadingModels] = useState(false);

  const bridgeRef = useRef<CanvasBridge | null>(null);
  const restoredRef = useRef(false);
  const savedSnapRef = useRef<{ version: string | null; objects: SceneObjectData[]; zones: ZoneDef[] } | null>(null);

  const objects = useWorkStore((s) => s.objects);
  const zones = useWorkStore((s) => s.zones);
  const sceneId = useWorkStore((s) => s.sceneId);
  const savedKey = useWorkStore((s) => s.savedKey);
  const prefs = useWorkStore((s) => s.prefs);
  const workspaceMode = useWorkStore((s) => s.workspaceMode);

  useEffect(() => {
    aiAssetsRef.current = aiAssets;
  }, [aiAssets]);

  useEffect(() => {
    uploadedAssetsRef.current = uploadedAssets;
  }, [uploadedAssets]);

  const persistAiBlueprints = useCallback((map: Record<string, BuiltAiAsset>) => {
    const bps: Record<string, AiModelBlueprint> = {};
    for (const [id, item] of Object.entries(map)) bps[id] = item.blueprint;
    saveJson(AI_BLUEPRINTS_KEY, bps);
  }, []);

  const worlds = useMemo(() => computeWorlds(objects), [objects]);
  const staticIds = useMemo(() => effectiveStatic(objects, prefs.instancing), [objects, prefs.instancing]);
  const byId = useMemo(() => new Map(objects.map((o) => [o.id, o])), [objects]);
  const latestSet = useMemo(() => [...sets].sort((a, b) => b.created_at.localeCompare(a.created_at))[0] ?? null, [sets]);
  const activeSet = useMemo(() => sets.find((s) => s.id === activeSetId) ?? null, [sets, activeSetId]);
  const assets = useMemo(() => meshAssets(activeSet), [activeSet]);

  const assetUrls = useMemo(() => {
    const urls: Record<string, string> = activeSet
      ? Object.fromEntries(assets.map((a) => [a, fileUrl(activeSet, a)]))
      : {};
    for (const [id, item] of Object.entries(aiAssets)) urls[id] = item.url;
    for (const [id, item] of Object.entries(uploadedAssets)) urls[id] = item.url;
    return urls;
  }, [assets, activeSet, aiAssets, uploadedAssets]);

  const aiAssetList = useMemo(
    () => Object.values(aiAssets).sort((a, b) => b.blueprint.createdAt.localeCompare(a.blueprint.createdAt)),
    [aiAssets],
  );
  const uploadedAssetList = useMemo(
    () => Object.values(uploadedAssets).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [uploadedAssets],
  );

  const missing = useMemo(
    () =>
      objects.filter((o) => Boolean(o.components.renderer) && (!o.components.renderer?.asset || !assetUrls[o.components.renderer.asset]))
        .length,
    [objects, assetUrls],
  );
  const dirty = useMemo(() => {
    const snap = savedSnapRef.current;
    const ver = activeSet?.version ?? null;
    if (snap && snap.version === ver && snap.objects === objects && snap.zones === zones) {
      return false;
    }
    if (sceneId !== null) return true;
    return objects.length > 0 && savedKey !== "";
  }, [activeSet?.version, objects, zones, sceneId, savedKey]);

  // Initial model sets + deferred cached AI GLBs
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const rows = await listModelSets();
        if (!cancelled) {
          setSets(rows);
          if (rows[0]) setActiveSetId(rows[0].id);
        }
      } catch (e) {
        if (!cancelled) notify.error("Couldn't load model sets", errMsg(e));
      }
      if (!cancelled) setLoadingSets(false);
    })();

    const rebuildCachedAi = async () => {
      if (cancelled) return;
      try {
        const raw = localStorage.getItem(AI_BLUEPRINTS_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw) as Record<string, AiModelBlueprint>;
        const entries = Object.values(parsed ?? {});
        if (!entries.length) return;
        const builtEntries = await Promise.all(
          entries.map(async (bp) => [bp.id, await assembleAndExportGlb(bp)] as const),
        );
        if (cancelled) {
          for (const [, built] of builtEntries) URL.revokeObjectURL(built.url);
          return;
        }
        setAiAssets((cur) => ({ ...Object.fromEntries(builtEntries), ...cur }));
      } catch {
        /* ignore corrupt cache */
      }
    };

    const ric = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
    let idleHandle: number | null = null;
    let timerHandle: number | null = null;
    if (ric) {
      idleHandle = ric(() => { void rebuildCachedAi(); }, { timeout: 1200 });
    } else {
      timerHandle = window.setTimeout(() => { void rebuildCachedAi(); }, 350);
    }

    return () => {
      cancelled = true;
      if (idleHandle !== null) {
        (window as Window & { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback?.(idleHandle);
      }
      if (timerHandle !== null) clearTimeout(timerHandle);
      disconnectStreams();
      for (const item of Object.values(aiAssetsRef.current)) {
        useGLTF.clear(item.url);
        URL.revokeObjectURL(item.url);
      }
      for (const item of Object.values(uploadedAssetsRef.current)) {
        useGLTF.clear(item.url);
        URL.revokeObjectURL(item.url);
      }
    };
  }, [disconnectStreams]);

  const refreshScenes = useCallback(async () => {
    if (!user) {
      useWorkStore.getState().setScenes([]);
      return;
    }
    try {
      useWorkStore.getState().setScenes(await listScenes(user.id));
    } catch (e) {
      notify.error("Couldn't load scenes", errMsg(e));
    }
  }, [user]);

  useEffect(() => {
    refreshScenes();
  }, [refreshScenes]);

  useEffect(() => {
    if (!dirty || workspaceMode === "twin") return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty, workspaceMode]);

  const onJointDefs = useCallback((asset: string, defs: JointDef[]) => {
    setJointDefs((cur) => (cur[asset] ? cur : { ...cur, [asset]: defs }));
  }, []);

  const discardOk = useCallback(async () => {
    return (
      !dirty ||
      confirmDialog({
        title: "Discard unsaved changes?",
        description: "The current scene has changes that haven't been saved.",
        confirmText: "Discard",
        danger: true,
      })
    );
  }, [dirty, confirmDialog]);

  const openScene = useCallback(
    async (id: number, skipConfirm = false) => {
      if (!skipConfirm && !(await discardOk())) return;
      const store = useWorkStore.getState();
      try {
        const row = await getScene(id);
        const objs = (row.data?.objects ?? []).map(normalizeObject);

        const savedBlueprints = row.data?.aiBlueprints;
        if (savedBlueprints && typeof savedBlueprints === "object") {
          const toBuild = Object.values(savedBlueprints).filter((bp) => !aiAssetsRef.current[bp.id]);
          if (toBuild.length > 0) {
            const rebuilt = await Promise.all(
              toBuild.map(async (bp) => [bp.id, await assembleAndExportGlb(bp)] as const),
            );
            setAiAssets((cur) => {
              const next = { ...cur, ...Object.fromEntries(rebuilt) };
              persistAiBlueprints(next);
              return next;
            });
          }
        }

        let set = sets.find((s) => s.name === row.model_set_name && s.version === row.model_set_version) ?? null;
        if (!set && row.model_set_name && row.model_set_version) {
          set = await getModelSet(row.model_set_name, row.model_set_version);
          if (set) setSets((cur) => [...cur, set!]);
        }
        if (!set) {
          set = latestSet;
          notify.info("Saved model version not found", "Opened with the latest models instead.");
        }
        if (set) setActiveSetId(set.id);
        if (store.playing) stopSimulation();
        const loadedZones = Array.isArray(row.data?.zones)
          ? row.data.zones
          : DEFAULT_ZONES.map((z) => ({ ...z, x: [...z.x] as [number, number], z: [...z.z] as [number, number] }));
        store.resetObjects(objs);
        store.setZones(loadedZones);
        store.setSelectedZoneId(null);
        store.setDrawingArea(false);
        store.setSceneId(row.id);
        store.setSceneName(row.name);
        savedSnapRef.current = { version: set?.version ?? null, objects: objs, zones: loadedZones };
        store.setSavedKey(`${row.id}:${set?.version ?? ""}`);
        store.clearSelection();
        store.clearMeasurements();
        saveJson(LAST_SCENE_KEY, row.id);
      } catch (e) {
        notify.error("Couldn't open scene", errMsg(e));
      }
    },
    [discardOk, sets, latestSet, persistAiBlueprints, stopSimulation],
  );

  // Auto-restore last scene or bootstrap built-in Digital Twin demo layout
  useEffect(() => {
    if (restoredRef.current || loadingSets || !activeSet) return;
    restoredRef.current = true;
    (async () => {
      if (user) {
        try {
          const id = localStorage.getItem(LAST_SCENE_KEY);
          if (id) {
            await openScene(Number(id), true);
            return;
          }
        } catch {
          /* fall back to demo layout */
        }
      }
      if (activeSet.files.layout) {
        const layout = await fetchLayout(activeSet);
        if (layout) {
          const out = layoutToObjects(layout, meshAssets(activeSet));
          const extracted = extractZones(layout);
          const nextZones =
            extracted.length > 0
              ? extracted
              : DEFAULT_ZONES.map((z) => ({ ...z, x: [...z.x] as [number, number], z: [...z.z] as [number, number] }));
          const store = useWorkStore.getState();
          store.setZones(nextZones);
          store.resetObjects(out);
          store.setSceneName("sand3d Warehouse Twin");
          savedSnapRef.current = { version: activeSet.version, objects: out, zones: nextZones };
          startSimulation(out, activeSet, nextZones);
        }
      }
    })();
  }, [loadingSets, activeSet, user, openScene, startSimulation]);

  const newScene = useCallback(async () => {
    if (!(await discardOk())) return;
    const store = useWorkStore.getState();
    if (store.playing) stopSimulation();
    store.resetObjects([]);
    store.setZones([]);
    store.setSelectedZoneId(null);
    store.setDrawingArea(false);
    store.setSceneId(null);
    store.setSceneName("Untitled scene");
    savedSnapRef.current = null;
    store.setSavedKey("");
    store.clearSelection();
    store.clearMeasurements();
    try {
      localStorage.removeItem(LAST_SCENE_KEY);
    } catch {
      /* ignore */
    }
  }, [discardOk, stopSimulation]);

  const save = useCallback(
    async (asNew: boolean) => {
      if (!user) {
        notify.info("Log in to save scenes");
        return;
      }
      if (!activeSet) return;
      const store = useWorkStore.getState();
      store.setSaving(true);
      try {
        const snapObjects = store.objects;
        const snapZones = store.zones;
        const aiBlueprints: Record<string, AiModelBlueprint> = {};
        for (const o of snapObjects) {
          const asset = getEntityAsset(o);
          if (asset && aiAssets[asset]) aiBlueprints[asset] = aiAssets[asset].blueprint;
        }
        const row = await saveScene({
          id: asNew ? null : store.sceneId,
          userId: user.id,
          name: store.sceneName.trim() || "Untitled scene",
          set: activeSet,
          doc: {
            version: 3,
            objects: snapObjects,
            zones: snapZones,
            ...(Object.keys(aiBlueprints).length > 0 ? { aiBlueprints } : {}),
          },
        });
        store.setSceneId(row.id);
        store.setSceneName(row.name);
        savedSnapRef.current = { version: activeSet.version, objects: snapObjects, zones: snapZones };
        store.setSavedKey(`${row.id}:${activeSet.version}`);
        saveJson(LAST_SCENE_KEY, row.id);
        notify.updated(`"${row.name}" saved.`);
        refreshScenes();
      } catch (e) {
        notify.error("Couldn't save scene", errMsg(e));
      }
      useWorkStore.getState().setSaving(false);
    },
    [user, activeSet, aiAssets, refreshScenes],
  );

  const removeScene = useCallback(
    async (s: SceneSummary) => {
      if (
        !(await confirmDialog({
          title: `Delete "${s.name}"?`,
          description: "This can't be undone.",
          confirmText: "Delete",
          danger: true,
        }))
      ) {
        return;
      }
      try {
        await deleteScene(s.id);
        notify.deleted(`"${s.name}" removed.`);
        const store = useWorkStore.getState();
        if (s.id === store.sceneId) {
          store.setSceneId(null);
          try {
            localStorage.removeItem(LAST_SCENE_KEY);
          } catch {
            /* ignore */
          }
        }
        refreshScenes();
      } catch (e) {
        notify.error("Couldn't delete scene", errMsg(e));
      }
    },
    [confirmDialog, refreshScenes],
  );

  // ---------------------------------------------------------------- object ops
  const floorPoint = useCallback((at?: Vec3 | null): Vec3 => {
    const snap = useWorkStore.getState().snap;
    const b = at ?? bridgeRef.current?.centerOnFloor() ?? [0, 0, 0];
    return snap ? [snap01(b[0]), 0, snap01(b[2])] : [b[0], 0, b[2]];
  }, []);

  const labelFor = useCallback(
    (base: string) => {
      const objs = useWorkStore.getState().objects;
      const nice =
        aiAssets[base]?.blueprint.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "_")
          .replace(/^_+|_+$/g, "") || base;
      return `${nice}-${objs.filter((o) => o.label.startsWith(`${nice}-`)).length + 1}`;
    },
    [aiAssets],
  );

  const addEntity = useCallback((obj: SceneObjectData) => {
    const store = useWorkStore.getState();
    store.setObjects((cur) => [...cur, obj]);
    store.selectSingle(obj.id);
  }, []);

  const addModel = useCallback(
    (asset: string, at?: Vec3 | null) => {
      const robot = isRobotAsset(asset);
      addEntity({
        id: newId(),
        kind: robot ? "robot" : "obstacle",
        label: labelFor(asset),
        parentId: null,
        transform: { position: floorPoint(at), rotation: [0, 0, 0], scale: 1 },
        components: {
          renderer: { asset, static: false, joints: {} },
          ...(robot ? { robot: { script: "" } } : {}),
        },
      });
    },
    [addEntity, floorPoint, labelFor],
  );

  const addGroup = useCallback(() => {
    addEntity({
      id: newId(),
      kind: "group",
      label: labelFor("group"),
      parentId: null,
      transform: { position: floorPoint(), rotation: [0, 0, 0], scale: 1 },
      components: {},
    });
  }, [addEntity, floorPoint, labelFor]);

  const addLight = useCallback(
    (type: LightType) => {
      const p = floorPoint();
      addEntity({
        id: newId(),
        kind: "light",
        label: labelFor(`${type}-light`),
        parentId: null,
        transform: { position: [p[0], 3, p[2]], rotation: [0, 0, 0], scale: 1 },
        components: {
          light: { ...DEFAULT_LIGHT, type, intensity: type === "directional" ? 2 : 12, distance: type === "directional" ? 0 : 12 },
        },
      });
    },
    [addEntity, floorPoint, labelFor],
  );

  const updateObject = useCallback((id: string, patch: Partial<SceneObjectData>, key?: string) => {
    useWorkStore.getState().setObjects((cur) => cur.map((o) => (o.id === id ? { ...o, ...patch } : o)), key);
  }, []);

  const deleteObject = useCallback((id: string) => {
    const store = useWorkStore.getState();
    const gone = descendantsOf(store.objects, id);
    const remaining = store.selectedIds.filter((s) => !gone.has(s));
    store.setSelection(remaining);
    store.setObjects((cur) => removeSubtree(cur, id));
  }, []);

  const deleteSelection = useCallback(() => {
    const store = useWorkStore.getState();
    const ids = store.selectedIds.length > 0 ? store.selectedIds : store.selectedId ? [store.selectedId] : [];
    if (!ids.length) return;
    const gone = new Set<string>();
    for (const id of ids) {
      for (const d of descendantsOf(store.objects, id)) gone.add(d);
    }
    store.clearSelection();
    store.setObjects((cur) => cur.filter((o) => !gone.has(o.id)));
  }, []);

  const duplicateSelected = useCallback(() => {
    const store = useWorkStore.getState();
    const ids = store.selectedIds.length > 0 ? store.selectedIds : store.selectedId ? [store.selectedId] : [];
    if (!ids.length) return;
    const selectedSet = new Set(ids);
    const curMap = new Map(store.objects.map((o) => [o.id, o]));
    // Filter to root-most selected items so duplicating a parent + child doesn't double-clone
    const rootSelected = ids.filter((id) => {
      let p = curMap.get(id)?.parentId ?? null;
      let guard = 0;
      while (p && guard++ < 64) {
        if (selectedSet.has(p)) return false;
        p = curMap.get(p)?.parentId ?? null;
      }
      return true;
    });

    const allCopies: SceneObjectData[] = [];
    const newRoots: string[] = [];
    for (const rid of rootSelected) {
      const { copies, rootId } = cloneSubtree(store.objects, rid, [1.2, 0, 0]);
      allCopies.push(...copies);
      newRoots.push(rootId);
    }
    if (!allCopies.length) return;
    store.setObjects((cur) => [...cur, ...allCopies]);
    store.setSelection(newRoots);
  }, []);

  const groupSelection = useCallback(() => {
    const store = useWorkStore.getState();
    const ids = store.selectedIds.length > 1 ? store.selectedIds : [];
    if (ids.length < 2) return;
    const curObjects = store.objects;
    const curWorlds = computeWorlds(curObjects);
    const idSet = new Set(ids);
    const byIdCur = new Map(curObjects.map((o) => [o.id, o]));
    const roots = ids.filter((id) => {
      let p = byIdCur.get(id)?.parentId ?? null;
      let guard = 0;
      while (p && guard++ < 64) {
        if (idSet.has(p)) return false;
        p = byIdCur.get(p)?.parentId ?? null;
      }
      return true;
    });
    if (roots.length < 2) return;

    const p = new THREE.Vector3();
    let sx = 0;
    let sz = 0;
    let count = 0;
    for (const id of roots) {
      const wm = curWorlds.get(id);
      if (!wm) continue;
      p.setFromMatrixPosition(wm);
      sx += p.x;
      sz += p.z;
      count++;
    }
    const cx = count ? Number((sx / count).toFixed(2)) : 0;
    const cz = count ? Number((sz / count).toFixed(2)) : 0;
    const groupId = newId();
    const groupObj: SceneObjectData = {
      id: groupId,
      kind: "group",
      label: labelFor("group"),
      parentId: null,
      transform: { position: [cx, 0, cz], rotation: [0, 0, 0], scale: 1 },
      components: {},
    };
    const nextObjects = [...curObjects, groupObj];
    const nextWorlds = computeWorlds(nextObjects);
    let result = nextObjects;
    for (const rid of roots) {
      result = reparent(result, rid, groupId, nextWorlds);
    }
    store.setObjects(result);
    store.selectSingle(groupId);
    notify.added(`Grouped ${roots.length} objects into "${groupObj.label}".`);
  }, [labelFor]);

  const reparentObject = useCallback((id: string, parentId: string | null) => {
    useWorkStore.getState().setObjects((cur) => reparent(cur, id, parentId, computeWorlds(cur)));
  }, []);

  const setStaticSubtree = useCallback((id: string, value: boolean) => {
    useWorkStore.getState().setObjects((cur) => {
      const ids = descendantsOf(cur, id);
      return cur.map((o) =>
        ids.has(o.id) && o.components.renderer
          ? { ...o, components: { ...o.components, renderer: { ...o.components.renderer, static: value } } }
          : o,
      );
    });
  }, []);

  const onTransformEnd = useCallback((id: string, world: THREE.Matrix4) => {
    useWorkStore.getState().setObjects((cur) => {
      const curWorlds = computeWorlds(cur);
      const o = cur.find((x) => x.id === id);
      if (!o) return cur;
      const tf = toLocalData(world, o.parentId ? curWorlds.get(o.parentId) : undefined);
      return cur.map((x) => (x.id === id ? { ...x, transform: tf } : x));
    });
  }, []);

  const onBatchTransformEnd = useCallback((updates: { id: string; world: THREE.Matrix4 }[]) => {
    if (!updates.length) return;
    useWorkStore.getState().setObjects((cur) => {
      const curWorlds = computeWorlds(cur);
      const map = new Map(updates.map((u) => [u.id, u.world]));
      return cur.map((x) => {
        const w = map.get(x.id);
        if (!w) return x;
        const tf = toLocalData(w, x.parentId ? curWorlds.get(x.parentId) : undefined);
        return { ...x, transform: tf };
      });
    });
  }, []);

  const generateAutoAisle = useCallback(
    (params: AutoAisleParams) => {
      const store = useWorkStore.getState();
      const hasRack = assets.includes("rack");
      const hasTote = params.populateTotes && assets.includes("tote");
      if (!hasRack) {
        notify.error("Rack model missing", "Current model set does not contain a 'rack' asset.");
        return;
      }

      const rackDepth = 0.86;
      const flueGap = 0.08;
      const existingGrids = store.objects.filter((o) => o.label.startsWith("AisleGrid-")).length;
      const gridGroup: SceneObjectData = {
        id: newId(),
        kind: "group",
        label: `AisleGrid-${existingGrids + 1}`,
        parentId: null,
        transform: {
          position: [Number(params.originX.toFixed(2)), 0, Number(params.originZ.toFixed(2))],
          rotation: [0, 0, 0],
          scale: 1,
        },
        components: {},
      };

      const created: SceneObjectData[] = [gridGroup];
      let zCursor = 0;
      const existingRacks = store.objects.filter((o) => getEntityAsset(o) === "rack").length;
      let rackCounter = existingRacks + 1;
      let toteCounter = store.objects.filter((o) => getEntityAsset(o) === "tote").length + 1;

      for (let r = 0; r < params.rows; r++) {
        if (r > 0) {
          if (params.doubleDeep && r % 2 === 1) {
            zCursor += rackDepth + flueGap;
          } else {
            zCursor += params.aisleWidth + rackDepth;
          }
        }

        const rowGroup: SceneObjectData = {
          id: newId(),
          kind: "group",
          label: `AutoRow-${existingGrids + 1}-${r + 1}`,
          parentId: gridGroup.id,
          transform: { position: [0, 0, Number(zCursor.toFixed(2))], rotation: [0, 0, 0], scale: 1 },
          components: {},
        };
        created.push(rowGroup);

        const midBay = Math.floor(params.baysPerRow / 2);
        for (let b = 0; b < params.baysPerRow; b++) {
          const crossShift = params.crossAisleGap > 0 && params.baysPerRow >= 4 && b >= midBay ? params.crossAisleGap : 0;
          const xPos = Number((b * params.bayPitch + crossShift).toFixed(2));
          const rackId = newId();
          const rackObj: SceneObjectData = {
            id: rackId,
            kind: "obstacle",
            label: `AR-${rackCounter++}`,
            parentId: rowGroup.id,
            transform: { position: [xPos, 0, 0], rotation: [0, 0, 0], scale: 1 },
            components: {
              renderer: { asset: "rack", static: true, joints: {} },
            },
          };
          created.push(rackObj);

          if (hasTote) {
            for (const levelY of [0.35, 1.15]) {
              for (const dx of [-0.28, 0.28]) {
                created.push({
                  id: newId(),
                  kind: "obstacle",
                  label: `AT-${toteCounter++}`,
                  parentId: rackId,
                  transform: { position: [dx, levelY, 0], rotation: [0, 0, 0], scale: 1 },
                  components: {
                    renderer: { asset: "tote", static: true, joints: {} },
                  },
                });
              }
            }
          }
        }
      }

      const spanX = Math.max(2, (params.baysPerRow - 1) * params.bayPitch + (params.crossAisleGap || 0));
      const spanZ = Math.max(2, zCursor);
      store.setObjects((cur) => [...cur, ...created]);
      store.selectSingle(gridGroup.id);
      store.setAutoAisleOpen(false);
      store.triggerFlyTo(
        [params.originX + spanX * 0.5, 0.8, params.originZ + spanZ * 0.5],
        Math.max(spanX, spanZ) * 0.55 + 1.5,
      );
      notify.added(`Generated ${params.rows} rows × ${params.baysPerRow} bays (${created.length} entities).`);
    },
    [assets],
  );

  const importLayout = useCallback(async () => {
    if (!activeSet) return;
    const store = useWorkStore.getState();
    if (
      store.objects.length &&
      !(await confirmDialog({
        title: "Replace the scene with the warehouse layout?",
        description: "You can undo this with Ctrl+Z.",
        confirmText: "Replace",
      }))
    ) {
      return;
    }
    try {
      const layout = await fetchLayout(activeSet);
      if (!layout) {
        notify.error("This model set has no layout.json");
        return;
      }
      if (store.playing) stopSimulation();
      const out = layoutToObjects(layout, assets);
      const extracted = extractZones(layout);
      const nextZones =
        extracted.length > 0
          ? extracted
          : DEFAULT_ZONES.map((z) => ({ ...z, x: [...z.x] as [number, number], z: [...z.z] as [number, number] }));
      store.setZones(nextZones);
      store.setSelectedZoneId(null);
      store.setDrawingArea(false);
      store.setObjects(out);
      store.clearSelection();
      notify.added(`Imported ${out.length} objects.`);
      if (store.workspaceMode === "twin") {
        startSimulation(out, activeSet, nextZones);
      }
    } catch (e) {
      notify.error("Couldn't import layout", errMsg(e));
    }
  }, [activeSet, assets, confirmDialog, startSimulation, stopSimulation]);

  // ---------------------------------------------------------------- AI & Upload models
  const handleGenerateAiModel = useCallback(
    async (options: AiGenerateOptions) => {
      if (!isAdmin) {
        const msg = "Only users with role = admin can generate AI 3D models.";
        setAiError(msg);
        notify.error("Permission denied", msg);
        return false;
      }
      setAiGenerating(true);
      setAiError(null);
      try {
        const blueprint = await requestAiModelBlueprint(options);
        const built = await assembleAndExportGlb(blueprint);
        setAiAssets((cur) => {
          const next = { ...cur, [blueprint.id]: built };
          persistAiBlueprints(next);
          return next;
        });
        const jointNote = built.jointCount > 0 ? `, ${built.jointCount} joints` : "";
        notify.added(`Generated "${built.blueprint.name}" (${built.partCount} parts${jointNote}).`);
        if (options.autoPlace) {
          addEntity({
            id: newId(),
            kind: "obstacle",
            label: labelFor(blueprint.id),
            parentId: null,
            transform: { position: floorPoint(), rotation: [0, 0, 0], scale: 1 },
            components: { renderer: { asset: blueprint.id, static: false, joints: {} } },
          });
        }
        return true;
      } catch (e) {
        const msg = errMsg(e);
        setAiError(msg);
        notify.error("AI 3D generation failed", msg);
        return false;
      } finally {
        setAiGenerating(false);
      }
    },
    [isAdmin, persistAiBlueprints, addEntity, labelFor, floorPoint],
  );

  const handleDownloadAiAsset = useCallback(
    (assetId: string) => {
      const item = aiAssets[assetId];
      if (item) downloadBuiltAiAsset(item);
    },
    [aiAssets],
  );

  const handleDeleteAiAsset = useCallback(
    async (assetId: string) => {
      const item = aiAssets[assetId];
      if (!item) return;
      const store = useWorkStore.getState();
      const usedInScene = store.objects.some((o) => getEntityAsset(o) === assetId);
      if (
        usedInScene &&
        !(await confirmDialog({
          title: `Remove "${item.blueprint.name}"?`,
          description: "Instances of this AI model in the current scene will also be removed.",
          confirmText: "Remove",
          danger: true,
        }))
      ) {
        return;
      }
      if (usedInScene) {
        const removed = new Set(store.objects.filter((o) => getEntityAsset(o) === assetId).map((o) => o.id));
        store.setObjects((cur) => cur.filter((o) => getEntityAsset(o) !== assetId));
        store.setSelection(store.selectedIds.filter((s) => !removed.has(s)));
      }
      setAiAssets((cur) => {
        const next = { ...cur };
        delete next[assetId];
        persistAiBlueprints(next);
        return next;
      });
      useGLTF.clear(item.url);
      URL.revokeObjectURL(item.url);
      notify.deleted(`Removed "${item.blueprint.name}".`);
    },
    [aiAssets, confirmDialog, persistAiBlueprints],
  );

  const handleUploadModelFiles = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files);
      if (!list.length) return;
      setUploadingModels(true);
      try {
        const loaded: UploadedModelAsset[] = [];
        for (const file of list) {
          try {
            loaded.push(await loadUploadedModelFile(file));
          } catch (e) {
            notify.error(`Could not load "${file.name}"`, errMsg(e));
          }
        }
        if (!loaded.length) return;
        setUploadedAssets((cur) => {
          const next = { ...cur };
          for (const item of loaded) next[item.id] = item;
          return next;
        });
        if (!useWorkStore.getState().playing) {
          for (const item of loaded) {
            const nice =
              item.name
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, "_")
                .replace(/^_+|_+$/g, "") || item.id;
            const curObjs = useWorkStore.getState().objects;
            const label = `${nice}-${curObjs.filter((o) => o.label.startsWith(`${nice}-`)).length + 1}`;
            addEntity({
              id: newId(),
              kind: "obstacle",
              label,
              parentId: null,
              transform: { position: floorPoint(), rotation: [0, 0, 0], scale: 1 },
              components: { renderer: { asset: item.id, static: false, joints: {} } },
            });
          }
        }
        notify.added(
          loaded.length === 1
            ? `Uploaded "${loaded[0].name}" (${loaded[0].format.toUpperCase()}).`
            : `Uploaded ${loaded.length} 3D models.`,
        );
      } finally {
        setUploadingModels(false);
      }
    },
    [addEntity, floorPoint],
  );

  const handleDownloadUploadedAsset = useCallback(
    (assetId: string) => {
      const item = uploadedAssets[assetId];
      if (item) downloadUploadedAsset(item);
    },
    [uploadedAssets],
  );

  const handleDeleteUploadedAsset = useCallback(
    async (assetId: string) => {
      const item = uploadedAssets[assetId];
      if (!item) return;
      const store = useWorkStore.getState();
      const usedInScene = store.objects.some((o) => getEntityAsset(o) === assetId);
      if (
        usedInScene &&
        !(await confirmDialog({
          title: `Remove "${item.name}"?`,
          description: "Instances of this uploaded model in the current scene will also be removed.",
          confirmText: "Remove",
          danger: true,
        }))
      ) {
        return;
      }
      if (usedInScene) {
        const removed = new Set(store.objects.filter((o) => getEntityAsset(o) === assetId).map((o) => o.id));
        store.setObjects((cur) => cur.filter((o) => getEntityAsset(o) !== assetId));
        store.setSelection(store.selectedIds.filter((s) => !removed.has(s)));
      }
      setUploadedAssets((cur) => {
        const next = { ...cur };
        delete next[assetId];
        return next;
      });
      useGLTF.clear(item.url);
      URL.revokeObjectURL(item.url);
      notify.deleted(`Removed "${item.name}".`);
    },
    [uploadedAssets, confirmDialog],
  );

  // ---------------------------------------------------------------- Area / Zone ops
  const handleAddZone = useCallback(() => {
    const store = useWorkStore.getState();
    const center = floorPoint();
    const id = `area_${newId().slice(0, 6)}`;
    const idx = store.zones.length + 1;
    const nextZone: ZoneDef = {
      id,
      name: `Area ${idx}`,
      kind: "staging",
      x: [Number((center[0] - 2).toFixed(2)), Number((center[0] + 2).toFixed(2))],
      z: [Number((center[2] - 1.5).toFixed(2)), Number((center[2] + 1.5).toFixed(2))],
      color: "#8b6ff5",
    };
    store.setZones((cur) => [...cur, nextZone]);
    store.setSelectedZoneId(id);
    store.setShowAreasInAuthor(true);
    store.setDrawingArea(false);
    notify.added(`Added "${nextZone.name}".`);
  }, [floorPoint]);

  const handleFinishDrawArea = useCallback((x: [number, number], z: [number, number]) => {
    const store = useWorkStore.getState();
    const id = `area_${newId().slice(0, 6)}`;
    const idx = store.zones.length + 1;
    const nextZone: ZoneDef = {
      id,
      name: `Area ${idx}`,
      kind: "staging",
      x,
      z,
      color: "#22d3ee",
    };
    store.setZones((cur) => [...cur, nextZone]);
    store.setSelectedZoneId(id);
    store.setShowAreasInAuthor(true);
    store.setDrawingArea(false);
    notify.added(`Created "${nextZone.name}".`);
  }, []);

  const handleUpdateZone = useCallback((id: string, patch: Partial<ZoneDef>) => {
    useWorkStore.getState().setZones((cur) => cur.map((z) => (z.id === id ? { ...z, ...patch } : z)));
  }, []);

  const handleDeleteZone = useCallback((id: string) => {
    const store = useWorkStore.getState();
    const target = store.zones.find((z) => z.id === id);
    store.setZones((cur) => cur.filter((z) => z.id !== id));
    if (store.selectedZoneId === id) store.setSelectedZoneId(null);
    if (target) notify.deleted(`Removed "${target.name || target.id}".`);
  }, []);

  const handleResetZones = useCallback(async () => {
    let nextZones = DEFAULT_ZONES.map((z) => ({
      ...z,
      x: [...z.x] as [number, number],
      z: [...z.z] as [number, number],
    }));
    if (activeSet?.files.layout) {
      try {
        const layout = await fetchLayout(activeSet);
        const extracted = extractZones(layout);
        if (extracted.length > 0) nextZones = extracted;
      } catch {
        /* fallback */
      }
    }
    const store = useWorkStore.getState();
    store.setZones(nextZones);
    store.setSelectedZoneId(null);
    store.setDrawingArea(false);
    notify.updated("Restored default floor areas.");
  }, [activeSet]);

  return {
    sets,
    activeSetId,
    setActiveSetId,
    loadingSets,
    activeSet,
    latestSet,
    assets,
    assetUrls,
    worlds,
    staticIds,
    byId,
    missing,
    dirty,
    jointDefs,
    onJointDefs,
    bridgeRef,
    aiAssetList,
    aiGenerating,
    aiError,
    uploadedAssetList,
    uploadingModels,
    openScene,
    newScene,
    save,
    removeScene,
    importLayout,
    addModel,
    addGroup,
    addLight,
    updateObject,
    deleteObject,
    deleteSelection,
    duplicateSelected,
    groupSelection,
    reparentObject,
    setStaticSubtree,
    onTransformEnd,
    onBatchTransformEnd,
    generateAutoAisle,
    handleGenerateAiModel,
    handleDownloadAiAsset,
    handleDeleteAiAsset,
    handleUploadModelFiles,
    handleDownloadUploadedAsset,
    handleDeleteUploadedAsset,
    handleAddZone,
    handleFinishDrawArea,
    handleUpdateZone,
    handleDeleteZone,
    handleResetZones,
  };
}

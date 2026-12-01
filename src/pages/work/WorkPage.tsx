import React, { useCallback, useEffect, useMemo } from "react";
import { Briefcase, ChevronsDown, ChevronsUp, Eye, EyeOff, Gauge } from "lucide-react";
import { useAuth } from "../../contexts/AuthContext";
import { useTheme } from "../../contexts/ThemeContext";
import { PanelEdgeToggle } from "../../components/PanelEdgeToggle";
import HelpTip from "../../components/HelpTip";
import { notify } from "../../lib/notify";
import { getEntityAsset, getEntityScript, type CameraPreset, type WorkspaceMode } from "../../lib/workTypes";
import AutoAisleModal from "./AutoAisleModal";
import { resolveCanvasBackdrop } from "./canvasBackdrop";
import { BoxSelectHtmlOverlay } from "./EngineeringToolsOverlays";
import { useRosConnection } from "./hooks/useRosConnection";
import { useWorkAssets } from "./hooks/useWorkAssets";
import { useWorkStore } from "./stores/useWorkStore";
import TelemetryHud from "./TelemetryHud";
import { TwinControlsBar } from "./TwinHud";
import TwinInspectorPanel from "./TwinInspectorPanel";
import WorkCanvas from "./WorkCanvas";
import WorkInspector from "./WorkInspector";
import WorkSidebar, { DRAG_MIME } from "./WorkSidebar";
import WorkTopToolbar from "./WorkTopToolbar";
import "./WorkPage.css";

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String((e as { message?: unknown })?.message ?? e));

export function WorkPage() {
  const { user, isAdmin } = useAuth();
  const { themeId } = useTheme();

  const workspaceMode = useWorkStore((s) => s.workspaceMode);
  const setWorkspaceMode = useWorkStore((s) => s.setWorkspaceMode);
  const sidebarTab = useWorkStore((s) => s.sidebarTab);
  const setSidebarTab = useWorkStore((s) => s.setSidebarTab);

  const objects = useWorkStore((s) => s.objects);
  const scenes = useWorkStore((s) => s.scenes);
  const sceneId = useWorkStore((s) => s.sceneId);
  const selectedId = useWorkStore((s) => s.selectedId);
  const selectedIds = useWorkStore((s) => s.selectedIds);
  const selectSingle = useWorkStore((s) => s.selectSingle);
  const toggleSelect = useWorkStore((s) => s.toggleSelect);
  const setSelection = useWorkStore((s) => s.setSelection);
  const clearSelection = useWorkStore((s) => s.clearSelection);

  const mode = useWorkStore((s) => s.mode);
  const snap = useWorkStore((s) => s.snap);
  const rackSnap = useWorkStore((s) => s.rackSnap);
  const activeTool = useWorkStore((s) => s.activeTool);
  const setActiveTool = useWorkStore((s) => s.setActiveTool);
  const turningRadius = useWorkStore((s) => s.turningRadius);
  const measurements = useWorkStore((s) => s.measurements);
  const addMeasurement = useWorkStore((s) => s.addMeasurement);
  const autoAisleOpen = useWorkStore((s) => s.autoAisleOpen);
  const setAutoAisleOpen = useWorkStore((s) => s.setAutoAisleOpen);
  const flyToTarget = useWorkStore((s) => s.flyToTarget);
  const triggerFlyTo = useWorkStore((s) => s.triggerFlyTo);

  const prefs = useWorkStore((s) => s.prefs);
  const updatePrefs = useWorkStore((s) => s.updatePrefs);
  const ui = useWorkStore((s) => s.ui);
  const updateUi = useWorkStore((s) => s.updateUi);
  const overlays = useWorkStore((s) => s.overlays);
  const updateOverlays = useWorkStore((s) => s.updateOverlays);
  const cameraPreset = useWorkStore((s) => s.cameraPreset);
  const setCameraPreset = useWorkStore((s) => s.setCameraPreset);
  const cameraPresetSeq = useWorkStore((s) => s.cameraPresetSeq);
  const bumpCameraPresetSeq = useWorkStore((s) => s.bumpCameraPresetSeq);

  const zones = useWorkStore((s) => s.zones);
  const selectedZoneId = useWorkStore((s) => s.selectedZoneId);
  const setSelectedZoneId = useWorkStore((s) => s.setSelectedZoneId);
  const drawingArea = useWorkStore((s) => s.drawingArea);
  const setDrawingArea = useWorkStore((s) => s.setDrawingArea);
  const showAreasInAuthor = useWorkStore((s) => s.showAreasInAuthor);
  const setShowAreasInAuthor = useWorkStore((s) => s.setShowAreasInAuthor);

  const setStats = useWorkStore((s) => s.setStats);
  const setBackend = useWorkStore((s) => s.setBackend);

  const playing = useWorkStore((s) => s.playing);
  const timeScale = useWorkStore((s) => s.timeScale);
  const forced = useWorkStore((s) => s.forced);
  const epoch = useWorkStore((s) => s.epoch);

  const rosDriveScene = useWorkStore((s) => s.rosDriveScene);
  const rosShowLidar = useWorkStore((s) => s.rosShowLidar);
  const rosGoalPick = useWorkStore((s) => s.rosGoalPick);
  const setRosGoalPick = useWorkStore((s) => s.setRosGoalPick);
  const rosActiveGoal = useWorkStore((s) => s.rosActiveGoal);
  const setRosActiveGoal = useWorkStore((s) => s.setRosActiveGoal);
  const rosSelectedRobot = useWorkStore((s) => s.rosSelectedRobot);

  const ros = useRosConnection();
  const assetsHook = useWorkAssets({
    startSimulation: ros.startSimulation,
    stopSimulation: ros.stop,
    disconnectStreams: ros.disconnectStreams,
  });

  const selected = selectedId ? assetsHook.byId.get(selectedId) ?? null : null;

  const handleSelect = useCallback(
    (id: string | null, additive = false) => {
      if (id === null) {
        clearSelection();
        return;
      }
      if (additive) toggleSelect(id);
      else selectSingle(id);
    },
    [clearSelection, toggleSelect, selectSingle],
  );

  const handleModeChange = useCallback(
    (next: WorkspaceMode) => {
      const store = useWorkStore.getState();
      setWorkspaceMode(next);
      if (next === "twin") {
        setSidebarTab("twin");
        setActiveTool("select");
        if (!store.playing && store.objects.some((o) => Boolean(getEntityScript(o)?.trim()))) {
          ros.play(assetsHook.worlds, assetsHook.staticIds);
        }
      } else {
        ros.handleReplaySeek(null);
        updateOverlays({ followSelected: false });
        setSidebarTab(store.sidebarTab === "twin" ? "models" : store.sidebarTab);
      }
    },
    [setWorkspaceMode, setSidebarTab, setActiveTool, ros, assetsHook.worlds, assetsHook.staticIds, updateOverlays],
  );

  const handleCameraPreset = useCallback(
    (preset: CameraPreset) => {
      updateOverlays({ followSelected: false });
      setCameraPreset(preset);
      bumpCameraPresetSeq();
    },
    [updateOverlays, setCameraPreset, bumpCameraPresetSeq],
  );

  const handlePauseToggle = useCallback(() => {
    const store = useWorkStore.getState();
    if (store.replayIndex !== null) {
      ros.handleReplaySeek(null);
    } else {
      const nextPaused = !store.paused;
      store.setPaused(nextPaused);
      if (ros.rosClient.getStatus() === "connected") {
        ros.rosClient.setPaused(nextPaused).catch(() => {});
      }
    }
  }, [ros]);

  const handleAlertClick = useCallback(() => {
    updateUi({ side: true });
    setSidebarTab("twin");
  }, [updateUi, setSidebarTab]);

  // Drag & drop from model palette
  const onDrop = (e: React.DragEvent) => {
    const asset = e.dataTransfer.getData(DRAG_MIME);
    if (!asset) return;
    e.preventDefault();
    assetsHook.addModel(asset, assetsHook.bridgeRef.current?.screenToFloor(e.clientX, e.clientY));
  };

  // Global keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, textarea, [contenteditable='true'], .ant-select")) return;
      const store = useWorkStore.getState();
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();

      if (!mod && k === "h") {
        store.updateUi({ all: !store.ui.all });
        return;
      }
      if (!mod && k === "v") {
        store.updatePrefs({ cameraMode: store.prefs.cameraMode === "perspective" ? "orthographic" : "perspective" });
        return;
      }
      if (k === "escape") {
        if (store.drawingArea || store.rosGoalPick) {
          store.setDrawingArea(false);
          store.setRosGoalPick(false);
          return;
        }
        if (store.activeTool !== "select") {
          store.setActiveTool("select");
          return;
        }
        store.clearSelection();
        return;
      }
      if (store.playing || store.workspaceMode === "twin") return;

      if (mod && k === "z") {
        e.preventDefault();
        if (e.shiftKey) store.redo();
        else store.undo();
      } else if (mod && k === "y") {
        e.preventDefault();
        store.redo();
      } else if (mod && k === "s") {
        e.preventDefault();
        assetsHook.save(false);
      } else if (mod && k === "d") {
        e.preventDefault();
        assetsHook.duplicateSelected();
      } else if (mod && k === "g") {
        e.preventDefault();
        assetsHook.groupSelection();
      } else if (!mod && k === "w") {
        store.setMode("translate");
      } else if (!mod && k === "e") {
        store.setMode("rotate");
      } else if (!mod && k === "g") {
        store.setSnap(!store.snap);
      } else if (!mod && k === "r") {
        store.setRackSnap(!store.rackSnap);
      } else if (!mod && k === "b") {
        store.setActiveTool(store.activeTool === "box_select" ? "select" : "box_select");
      } else if (!mod && k === "m") {
        store.setActiveTool(store.activeTool === "measure" ? "select" : "measure");
      } else if ((k === "delete" || k === "backspace") && (store.selectedIds.length > 0 || store.selectedId)) {
        e.preventDefault();
        assetsHook.deleteSelection();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [assetsHook]);

  const paused = useWorkStore((s) => s.paused);
  const showUi = ui.all;
  const backdrop = useMemo(() => resolveCanvasBackdrop(prefs.canvasBg, themeId), [prefs.canvasBg, themeId]);

  return (
    <div className="page work-page-shell">
      <div className="work-heading">
        <h2 style={{ gap: 8 }}>
          <Briefcase size={20} style={{ color: "#8b6ff5" }} />
          <span>Work · {workspaceMode === "twin" ? "sand3d Digital Twin" : "Scene Author"}</span>
          <HelpTip
            size="md"
            content={
              workspaceMode === "twin"
                ? "Live warehouse telemetry, costmap navigation, fault injection & 60s replay · Double-click object to fly · V camera projection · H hide panels"
                : "W move · E rotate · B box-select · M 3D measure · R rack-snap · Double-click fly-to · Ctrl+G group · Ctrl+Z undo · Del delete · H hide panels"
            }
          />
        </h2>
      </div>

      <div className={`work-layout${!showUi || !ui.side ? " side-collapsed" : ""}`}>
        {showUi && (
          <div className={`work-side-wrap${ui.side ? "" : " collapsed"}`}>
            {ui.side && (
              <aside className="work-side evol-glass-card">
                <WorkSidebar
                  sets={assetsHook.sets}
                  activeSet={assetsHook.activeSet}
                  latestSet={assetsHook.latestSet}
                  assets={assetsHook.assets}
                  hasLayout={!!assetsHook.activeSet?.files.layout}
                  onSelectSet={assetsHook.setActiveSetId}
                  onAddAsset={(a) => assetsHook.addModel(a)}
                  onImportLayout={assetsHook.importLayout}
                  onAddGroup={assetsHook.addGroup}
                  onAddLight={assetsHook.addLight}
                  isAdmin={isAdmin}
                  aiAssets={assetsHook.aiAssetList}
                  aiGenerating={assetsHook.aiGenerating}
                  aiError={assetsHook.aiError}
                  onGenerateAiModel={assetsHook.handleGenerateAiModel}
                  onDownloadAiAsset={assetsHook.handleDownloadAiAsset}
                  onDeleteAiAsset={assetsHook.handleDeleteAiAsset}
                  uploadedAssets={assetsHook.uploadedAssetList}
                  uploadingModels={assetsHook.uploadingModels}
                  onUploadModelFiles={assetsHook.handleUploadModelFiles}
                  onDownloadUploadedAsset={assetsHook.handleDownloadUploadedAsset}
                  onDeleteUploadedAsset={assetsHook.handleDeleteUploadedAsset}
                  loggedIn={!!user}
                  scenes={scenes}
                  currentSceneId={sceneId}
                  onNewScene={assetsHook.newScene}
                  onOpenScene={(id) => assetsHook.openScene(id)}
                  onDeleteScene={assetsHook.removeScene}
                  objects={objects}
                  selectedId={selectedId}
                  selectedIds={selectedIds}
                  staticIds={assetsHook.staticIds}
                  onSelectObject={handleSelect}
                  onDeleteObject={assetsHook.deleteObject}
                  onReparent={assetsHook.reparentObject}
                  prefs={prefs}
                  onPrefs={updatePrefs}
                  workspaceMode={workspaceMode}
                  activeTab={sidebarTab}
                  onTabChange={(k) => {
                    setSidebarTab(k);
                    if (k !== "areas") setDrawingArea(false);
                  }}
                  onScenario={(s) => ros.handleScenario(s, assetsHook.worlds, assetsHook.staticIds)}
                  onAcknowledgeAlert={(id) => {
                    ros.twinEngine.acknowledgeAlert(id);
                    useWorkStore.getState().setAlerts(ros.twinEngine.getAlerts());
                  }}
                  onClearAlerts={() => {
                    ros.twinEngine.clearAcknowledgedAlerts();
                    useWorkStore.getState().setAlerts(ros.twinEngine.getAlerts());
                  }}
                  onConnectStream={(u) => ros.handleConnectStream(u, assetsHook.activeSet)}
                  onDisconnectStream={() => {
                    ros.twinEngine.disconnectStream();
                    useWorkStore.getState().setStreamStatus("disconnected");
                  }}
                  zones={zones}
                  selectedZoneId={selectedZoneId}
                  drawingArea={drawingArea}
                  showAreasInAuthor={showAreasInAuthor}
                  onSelectZone={setSelectedZoneId}
                  onAddZone={assetsHook.handleAddZone}
                  onToggleDrawArea={() => setDrawingArea(!drawingArea)}
                  onToggleShowAreasInAuthor={setShowAreasInAuthor}
                  onUpdateZone={assetsHook.handleUpdateZone}
                  onDeleteZone={assetsHook.handleDeleteZone}
                  onResetZones={assetsHook.handleResetZones}
                  onRosModeChange={ros.handleRosModeChange}
                  onRosConnect={() => ros.handleRosConnect(assetsHook.activeSet)}
                  onRosDisconnect={ros.handleRosDisconnect}
                  onRosPublishTwist={(id, lin, wz) => ros.rosClient.publishTwist(id, lin, wz)}
                  onRosSendGoal={(id, x, z) => {
                    ros.rosClient.publishGoalPose(id, x, z);
                    setRosActiveGoal([x, z]);
                    notify.info(`Sent NavGoal to ${id}`, `ROS map (${x.toFixed(1)}, ${(-z).toFixed(1)})`);
                  }}
                  onRosResumePatrol={(id) => {
                    setRosActiveGoal(null);
                    ros.rosClient.resumePatrol(id).catch((e) => notify.error("ROS service failed", errMsg(e)));
                  }}
                  onRosArmPreset={(preset) => {
                    ros.rosClient.setArmPreset(preset).catch((e) => notify.error("ROS service failed", errMsg(e)));
                  }}
                  onRosArmJointCmd={(joints) => ros.rosClient.publishJointCmd("ARM-1", joints)}
                  onRosRefreshGraph={() => ros.rosClient.refreshGraph()}
                />
              </aside>
            )}
            <PanelEdgeToggle
              collapsed={!ui.side}
              onToggle={() => updateUi({ side: !ui.side })}
              side="left"
              label={ui.side ? "Collapse panel" : "Expand panel"}
              className="work-side-edge"
            />
          </div>
        )}

        <div
          className="work-stage"
          style={{ background: backdrop.bg }}
          onDragOver={(e) => {
            if (workspaceMode === "author" && e.dataTransfer.types.includes(DRAG_MIME)) e.preventDefault();
          }}
          onDrop={workspaceMode === "author" ? onDrop : undefined}
        >
          <WorkCanvas
            objects={objects}
            worlds={assetsHook.worlds}
            staticIds={assetsHook.staticIds}
            forced={forced}
            assetUrls={assetsHook.assetUrls}
            selectedId={selectedId}
            selectedIds={selectedIds}
            onSelect={handleSelect}
            onTransformEnd={assetsHook.onTransformEnd}
            onBatchTransformEnd={assetsHook.onBatchTransformEnd}
            mode={mode}
            snap={snap}
            rackSnap={rackSnap}
            activeTool={activeTool}
            turningRadius={turningRadius}
            measurements={measurements}
            onAddMeasurement={addMeasurement}
            flyToTarget={flyToTarget}
            onFlyTo={triggerFlyTo}
            prefs={prefs}
            runtime={ros.runtime}
            twinEngine={ros.twinEngine}
            rosClient={ros.rosClient}
            rosDriveScene={rosDriveScene}
            rosShowLidar={rosShowLidar}
            rosGoalPick={rosGoalPick}
            rosActiveGoal={rosActiveGoal}
            rosSelectedRobot={rosSelectedRobot}
            onPickRosGoal={ros.handlePickRosGoal}
            workspaceMode={workspaceMode}
            zones={zones}
            selectedZoneId={selectedZoneId}
            interactiveZones={sidebarTab === "areas"}
            showAreasInAuthor={showAreasInAuthor || sidebarTab === "areas"}
            drawingArea={drawingArea}
            onSelectZone={(id) => {
              setSelectedZoneId(id);
              setSidebarTab("areas");
              updateUi({ side: true });
            }}
            onFinishDrawArea={assetsHook.handleFinishDrawArea}
            overlays={overlays}
            cameraPreset={cameraPreset}
            cameraPresetSeq={cameraPresetSeq}
            playing={playing}
            paused={paused}
            timeScale={timeScale}
            epoch={epoch}
            bridgeRef={assetsHook.bridgeRef}
            onJointDefs={assetsHook.onJointDefs}
            onStats={setStats}
            onBackend={setBackend}
          />

          <BoxSelectHtmlOverlay
            enabled={workspaceMode === "author" && !playing}
            activeTool={activeTool}
            bridgeRef={assetsHook.bridgeRef}
            onSelectIds={(ids) => {
              setSelection(ids);
              setActiveTool("select");
            }}
          />

          {showUi && (
            <div className="work-top-hud">
              <WorkTopToolbar
                activeSet={assetsHook.activeSet}
                dirty={assetsHook.dirty}
                userLoggedIn={!!user}
                onModeChange={handleModeChange}
                onSave={assetsHook.save}
                onPlay={() => ros.play(assetsHook.worlds, assetsHook.staticIds)}
                onStop={ros.stop}
                onPauseToggle={handlePauseToggle}
                onAlertClick={handleAlertClick}
                onGroupSelection={assetsHook.groupSelection}
                onDuplicateSelection={assetsHook.duplicateSelected}
                onDeleteSelection={assetsHook.deleteSelection}
                onClearSelection={clearSelection}
              />

              {ui.telemetry && (
                <TelemetryHud
                  expanded={ui.telemetryExpanded}
                  onToggleExpanded={() => updateUi({ telemetryExpanded: !ui.telemetryExpanded })}
                  onClose={() => updateUi({ telemetry: false })}
                />
              )}
            </div>
          )}

          {showUi && assetsHook.missing > 0 && (
            <div className="work-warning evol-glass-card">
              {assetsHook.missing} model{assetsHook.missing === 1 ? "" : "s"} aren&apos;t in this model set, so they&apos;re hidden.
            </div>
          )}

          {showUi && selected && selectedIds.length <= 1 && workspaceMode === "author" && !playing && (
            <WorkInspector
              object={selected}
              objects={objects}
              joints={(() => {
                const a = getEntityAsset(selected);
                return a ? assetsHook.jointDefs[a] ?? [] : [];
              })()}
              assetUrls={assetsHook.assetUrls}
              collapsed={!ui.inspector}
              onToggleCollapsed={() => updateUi({ inspector: !ui.inspector })}
              onChange={(patch, key) => assetsHook.updateObject(selected.id, patch, key)}
              onReparent={(pid) => assetsHook.reparentObject(selected.id, pid)}
              onStaticSubtree={(v) => assetsHook.setStaticSubtree(selected.id, v)}
              onDuplicate={assetsHook.duplicateSelected}
              onDelete={() => assetsHook.deleteObject(selected.id)}
            />
          )}

          {showUi && selected && workspaceMode === "twin" && (
            <TwinInspectorConnected
              object={selected}
              collapsed={!ui.inspector}
              onToggleCollapsed={() => updateUi({ inspector: !ui.inspector })}
              onOpacityChange={(op) => {
                if (!selected.components.renderer) return;
                assetsHook.updateObject(
                  selected.id,
                  { components: { ...selected.components, renderer: { ...selected.components.renderer, opacity: op } } },
                  `opacity:${selected.id}`,
                );
              }}
              onSpeedScale={(scale) => ros.handleSpeedScale(selected.id, scale)}
              onInjectFault={(kind) => ros.handleInjectFault(selected.id, kind)}
              onClearFault={() => ros.handleClearFault(selected.id)}
              onSwitchToAuthor={() => {
                if (playing) ros.stop();
                handleModeChange("author");
              }}
              onCloseSelection={clearSelection}
            />
          )}

          {showUi && workspaceMode === "twin" && (
            <TwinControlsBar
              cameraPreset={cameraPreset}
              onCameraPreset={handleCameraPreset}
              overlays={overlays}
              onOverlays={updateOverlays}
              hasSelection={!!selected}
              onReplaySeek={ros.handleReplaySeek}
            />
          )}

          {showUi && workspaceMode === "author" && (
            <SimulationLogConnected
              playing={playing}
              entityCount={ros.runtime.entityCount}
              collapsed={!ui.log}
              onToggle={() => updateUi({ log: !ui.log })}
            />
          )}

          <div className="work-stage-toggles">
            {showUi && (
              <button
                type="button"
                className={`work-ui-toggle${ui.telemetry ? " active" : ""}`}
                onClick={() => updateUi({ telemetry: !ui.telemetry })}
                title={ui.telemetry ? "Hide telemetry HUD" : "Show telemetry HUD (FPS, calls, memory)"}
              >
                <Gauge size={14} />
              </button>
            )}
            <button
              type="button"
              className="work-ui-toggle"
              onClick={() => updateUi({ all: !ui.all })}
              title="Show / hide all panels (H)"
            >
              {showUi ? <EyeOff size={14} /> : <Eye size={14} />}
            </button>
          </div>

          {!assetsHook.loadingSets && assetsHook.sets.length === 0 && (
            <div
              className="work-empty-hint"
              style={{ color: backdrop.isLight ? "#4b486b" : "#9c97b8" }}
            >
              No model sets yet — run the GitHub Action in your models repo first.
            </div>
          )}
        </div>
      </div>

      <AutoAisleModal
        open={autoAisleOpen}
        defaultTurningRadius={turningRadius}
        hasToteAsset={assetsHook.assets.includes("tote")}
        onCancel={() => setAutoAisleOpen(false)}
        onGenerate={assetsHook.generateAutoAisle}
      />
    </div>
  );
}

function TwinInspectorConnected({
  object,
  ...rest
}: Omit<React.ComponentProps<typeof TwinInspectorPanel>, "telemetry">) {
  const telemetry = useWorkStore((s) => s.allTelemetry.find((t) => t.id === object.id));
  return <TwinInspectorPanel object={object} telemetry={telemetry} {...rest} />;
}

const SimulationLogConnected = React.memo(function SimulationLogConnected({
  playing,
  entityCount,
  collapsed,
  onToggle,
}: {
  playing: boolean;
  entityCount: number;
  collapsed: boolean;
  onToggle: () => void;
}) {
  const logs = useWorkStore((s) => s.logs);
  if (!playing && logs.length === 0) return null;
  return (
    <div className={`work-log evol-glass-card${collapsed ? " collapsed" : ""}`}>
      <div className="work-log-head" onClick={onToggle}>
        <span>Simulation log {playing ? `· ${entityCount} entities` : ""}</span>
        {collapsed ? <ChevronsUp size={13} /> : <ChevronsDown size={13} />}
      </div>
      {!collapsed && (
        <div className="work-log-body">
          {logs.length === 0 ? (
            <div className="work-hint">No warnings. Scripts are running.</div>
          ) : (
            logs.slice(-12).map((l, i) => <div key={i}>{l}</div>)
          )}
        </div>
      )}
    </div>
  );
});

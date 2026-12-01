import React from "react";
import { Button, Input, InputNumber, Segmented, Select, Switch, Tag, Tooltip } from "antd";
import {
  Activity,
  Box,
  BoxSelect,
  ChevronsDown,
  ChevronsUp,
  Copy,
  Eye,
  FolderPlus,
  Grid,
  Magnet,
  Map as MapIcon,
  MousePointer2,
  Move,
  Pause,
  Play,
  Redo2,
  RotateCw,
  Ruler,
  Save,
  SaveAll,
  Square,
  Trash2,
  Undo2,
  Wrench,
  X,
} from "lucide-react";
import type {
  AuthorToolMode,
  CameraMode,
  FacilityKpis,
  ModelSetRow,
  ReplayFrame,
  StreamStatus,
  WorkspaceMode,
} from "../../lib/workTypes";
import { TwinKpiStrip } from "./TwinHud";
import { useWorkStore } from "./stores/useWorkStore";

interface Props {
  activeSet: ModelSetRow | null;
  dirty: boolean;
  userLoggedIn: boolean;
  activeKpis: FacilityKpis;
  replayIndex: number | null;
  replayFrames: ReplayFrame[];
  onModeChange: (next: WorkspaceMode) => void;
  onSave: (asNew: boolean) => void;
  onPlay: () => void;
  onStop: () => void;
  onPauseToggle: () => void;
  onAlertClick: () => void;
  onGroupSelection: () => void;
  onDuplicateSelection: () => void;
  onDeleteSelection: () => void;
  onClearSelection: () => void;
}

export default function WorkTopToolbar({
  activeSet,
  dirty,
  userLoggedIn,
  activeKpis,
  replayIndex,
  replayFrames,
  onModeChange,
  onSave,
  onPlay,
  onStop,
  onPauseToggle,
  onAlertClick,
  onGroupSelection,
  onDuplicateSelection,
  onDeleteSelection,
  onClearSelection,
}: Props) {
  const workspaceMode = useWorkStore((s) => s.workspaceMode);
  const ui = useWorkStore((s) => s.ui);
  const updateUi = useWorkStore((s) => s.updateUi);
  const prefs = useWorkStore((s) => s.prefs);
  const updatePrefs = useWorkStore((s) => s.updatePrefs);
  const overlays = useWorkStore((s) => s.overlays);
  const updateOverlays = useWorkStore((s) => s.updateOverlays);

  const sceneName = useWorkStore((s) => s.sceneName);
  const setSceneName = useWorkStore((s) => s.setSceneName);
  const saving = useWorkStore((s) => s.saving);

  const mode = useWorkStore((s) => s.mode);
  const setMode = useWorkStore((s) => s.setMode);
  const snap = useWorkStore((s) => s.snap);
  const setSnap = useWorkStore((s) => s.setSnap);
  const rackSnap = useWorkStore((s) => s.rackSnap);
  const setRackSnap = useWorkStore((s) => s.setRackSnap);

  const activeTool = useWorkStore((s) => s.activeTool);
  const setActiveTool = useWorkStore((s) => s.setActiveTool);
  const turningRadius = useWorkStore((s) => s.turningRadius);
  const setTurningRadius = useWorkStore((s) => s.setTurningRadius);
  const measurements = useWorkStore((s) => s.measurements);
  const clearMeasurements = useWorkStore((s) => s.clearMeasurements);
  const setAutoAisleOpen = useWorkStore((s) => s.setAutoAisleOpen);

  const selectedIds = useWorkStore((s) => s.selectedIds);
  const canUndo = useWorkStore((s) => s.past.length > 0);
  const canRedo = useWorkStore((s) => s.future.length > 0);
  const undo = useWorkStore((s) => s.undo);
  const redo = useWorkStore((s) => s.redo);

  const playing = useWorkStore((s) => s.playing);
  const paused = useWorkStore((s) => s.paused);
  const timeScale = useWorkStore((s) => s.timeScale);
  const setTimeScale = useWorkStore((s) => s.setTimeScale);
  const streamStatus = useWorkStore((s) => s.streamStatus);
  const rosStatus: StreamStatus = useWorkStore((s) => s.rosStatus);

  const playControls = (
    <>
      {!playing ? (
        <Tooltip title="Start live facility simulation">
          <Button size="small" type="primary" className="btn-glow" icon={<Play size={13} />} onClick={onPlay}>
            Play
          </Button>
        </Tooltip>
      ) : (
        <>
          <Button
            size="small"
            icon={paused ? <Play size={13} /> : <Pause size={13} />}
            onClick={onPauseToggle}
            title={paused ? "Resume simulation" : "Pause simulation"}
          />
          <Button size="small" danger icon={<Square size={13} />} onClick={onStop} title="Reset facility simulation" />
          <Select
            size="small"
            value={timeScale}
            onChange={setTimeScale}
            style={{ width: 66 }}
            options={[0.5, 1, 2, 4].map((v) => ({ value: v, label: `${v}×` }))}
          />
        </>
      )}
    </>
  );

  return (
    <>
      <div className="work-top-hud-row">
        <div className={`work-toolbar evol-glass-card${ui.toolbar ? "" : " compact"}`}>
          <Segmented
            size="small"
            value={workspaceMode}
            onChange={(v) => onModeChange(v as WorkspaceMode)}
            options={[
              {
                value: "twin",
                label: (
                  <span className="work-mode-pill">
                    <Activity size={12} /> Twin
                  </span>
                ),
              },
              {
                value: "author",
                label: (
                  <span className="work-mode-pill">
                    <Wrench size={12} /> Author
                  </span>
                ),
              },
            ]}
          />

          {ui.toolbar && (
            <>
              <span className="work-toolbar-sep" />
              <Tooltip title="Camera projection (V)">
                <Segmented
                  size="small"
                  value={prefs.cameraMode}
                  onChange={(v) => updatePrefs({ cameraMode: v as CameraMode })}
                  options={[
                    {
                      value: "perspective",
                      label: (
                        <span className="work-mode-pill">
                          <Eye size={12} /> Perspective
                        </span>
                      ),
                    },
                    {
                      value: "orthographic",
                      label: (
                        <span className="work-mode-pill">
                          <Box size={12} /> Orthogonal
                        </span>
                      ),
                    },
                  ]}
                />
              </Tooltip>
              <span className="work-toolbar-sep" />
              <Input
                size="small"
                className="work-scene-name"
                value={sceneName}
                onChange={(e) => setSceneName(e.target.value)}
                placeholder="Scene name"
              />
              {workspaceMode === "author" && (
                <>
                  {dirty && (
                    <Tag color="gold" style={{ marginRight: 0 }}>
                      unsaved
                    </Tag>
                  )}
                  <Tooltip title={userLoggedIn ? "Save (Ctrl+S)" : "Log in to save"}>
                    <Button
                      size="small"
                      type="primary"
                      className="btn-glow"
                      icon={<Save size={13} />}
                      loading={saving}
                      disabled={!userLoggedIn || !activeSet || playing}
                      onClick={() => onSave(false)}
                    >
                      Save
                    </Button>
                  </Tooltip>
                  <Tooltip title="Save as a new scene">
                    <Button
                      size="small"
                      icon={<SaveAll size={13} />}
                      disabled={!userLoggedIn || !activeSet || playing}
                      onClick={() => onSave(true)}
                    />
                  </Tooltip>
                  <span className="work-toolbar-sep" />
                  <Segmented
                    size="small"
                    value={mode}
                    onChange={(v) => setMode(v as "translate" | "rotate")}
                    options={[
                      {
                        value: "translate",
                        label: (
                          <span title="Move (W)">
                            <Move size={13} style={{ verticalAlign: -2 }} />
                          </span>
                        ),
                      },
                      {
                        value: "rotate",
                        label: (
                          <span title="Rotate (E)">
                            <RotateCw size={13} style={{ verticalAlign: -2 }} />
                          </span>
                        ),
                      },
                    ]}
                  />
                  <Tooltip title="Grid Snap: 0.1 m / 15° (G)">
                    <span className="work-snap">
                      <Magnet size={13} />
                      <Switch size="small" checked={snap} onChange={setSnap} />
                    </span>
                  </Tooltip>
                  <span className="work-toolbar-sep" />
                  <Button
                    size="small"
                    icon={<Undo2 size={13} />}
                    disabled={!canUndo || playing}
                    onClick={undo}
                    title="Undo (Ctrl+Z)"
                  />
                  <Button
                    size="small"
                    icon={<Redo2 size={13} />}
                    disabled={!canRedo || playing}
                    onClick={redo}
                    title="Redo (Ctrl+Y)"
                  />
                  <span className="work-toolbar-sep" />
                </>
              )}
            </>
          )}
          {playControls}
          <Button
            size="small"
            type="text"
            onClick={() => updateUi({ toolbar: !ui.toolbar })}
            title={ui.toolbar ? "Collapse toolbar" : "Expand toolbar"}
            icon={ui.toolbar ? <ChevronsUp size={14} /> : <ChevronsDown size={14} />}
          />
        </div>

        {workspaceMode === "twin" && (
          <TwinKpiStrip
            kpis={activeKpis}
            playing={playing}
            paused={paused}
            replayIndex={replayIndex}
            replayTimeSec={replayIndex !== null ? replayFrames[replayIndex]?.timeSec ?? 0 : null}
            streamStatus={streamStatus}
            rosStatus={rosStatus}
            onAlertClick={onAlertClick}
          />
        )}
      </div>

      {ui.toolbar && workspaceMode === "author" && !playing && (
        <div className="work-eng-strip evol-glass-card">
          <Segmented
            size="small"
            value={activeTool}
            onChange={(v) => setActiveTool(v as AuthorToolMode)}
            options={[
              {
                value: "select",
                label: (
                  <span className="work-mode-pill" title="Select / Transform (or Shift+Drag for Box Select)">
                    <MousePointer2 size={12} /> Select
                  </span>
                ),
              },
              {
                value: "box_select",
                label: (
                  <span className="work-mode-pill" title="Box / Marquee Multi-Select (B)">
                    <BoxSelect size={12} /> Box
                  </span>
                ),
              },
              {
                value: "measure",
                label: (
                  <span className="work-mode-pill" title="3D Distance & Turning-Radius Clearance Tool (M)">
                    <Ruler size={12} /> Measure
                  </span>
                ),
              },
            ]}
          />

          <span className="work-toolbar-sep" />

          <Tooltip title="Magnetic Rack-to-Rack & Row Alignment Snapping (R)">
            <button
              type="button"
              className={`twin-dock-btn${rackSnap ? " active" : ""}`}
              onClick={() => setRackSnap(!rackSnap)}
            >
              <Magnet size={12} /> Rack Snap
            </button>
          </Tooltip>

          <Tooltip title="Generate parameterized rack rows, aisles & totes">
            <button
              type="button"
              className="twin-dock-btn"
              onClick={() => setAutoAisleOpen(true)}
            >
              <Grid size={12} /> Auto-Aisle
            </button>
          </Tooltip>

          <Tooltip title="Preview 2D navigation costmap & obstacle inflation">
            <button
              type="button"
              className={`twin-dock-btn${overlays.costmap ? " active" : ""}`}
              onClick={() => updateOverlays({ costmap: !overlays.costmap })}
            >
              <MapIcon size={12} /> Costmap
            </button>
          </Tooltip>

          {(activeTool === "measure" || measurements.length > 0) && (
            <>
              <span className="work-toolbar-sep" />
              <span className="work-eng-label" title="AMR turning radius for clearance checks">
                Turn R
              </span>
              <InputNumber
                size="small"
                min={0.2}
                max={3.0}
                step={0.05}
                value={turningRadius}
                onChange={(v) => setTurningRadius(v ?? 0.75)}
                style={{ width: 64 }}
              />
              {measurements.length > 0 && (
                <Button size="small" onClick={clearMeasurements} title="Clear all 3D measurements">
                  Clear ({measurements.length})
                </Button>
              )}
            </>
          )}

          {selectedIds.length > 1 && (
            <>
              <span className="work-toolbar-sep" />
              <span className="work-eng-count">{selectedIds.length} selected</span>
              <Tooltip title="Group selected into centroid parent (Ctrl+G)">
                <Button size="small" icon={<FolderPlus size={12} />} onClick={onGroupSelection}>
                  Group
                </Button>
              </Tooltip>
              <Tooltip title="Duplicate selected (Ctrl+D)">
                <Button size="small" icon={<Copy size={12} />} onClick={onDuplicateSelection} />
              </Tooltip>
              <Tooltip title="Delete selected (Del)">
                <Button size="small" danger icon={<Trash2 size={12} />} onClick={onDeleteSelection} />
              </Tooltip>
              <Tooltip title="Clear selection (Esc)">
                <Button size="small" type="text" icon={<X size={12} />} onClick={onClearSelection} />
              </Tooltip>
            </>
          )}
        </div>
      )}
    </>
  );
}

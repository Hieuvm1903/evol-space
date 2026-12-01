import React, { useEffect, useMemo, useRef, useState } from "react";
import { Button, Dropdown, Empty, Input, Segmented, Select, Slider, Switch, Tabs, Tag, Tooltip } from "antd";
import {
  Activity, AlertCircle, ArrowLeftRight, BatteryCharging, Bot, Box, Boxes, Building2, ChevronDown, ChevronRight, Container, Cpu,
  Download, FilePlus, Folder, FolderOpen, FolderPlus, FolderTree, Layers, Lightbulb, Lock, LogIn, Monitor, Package, Plane, Plus, Radio, Route,
  Search, ShoppingBag, SlidersHorizontal, Sparkles, Trash2, Truck, UploadCloud, User, Zap,
} from "lucide-react";
import { childrenIndex } from "../../lib/sceneMath";
import type { BuiltAiAsset } from "./aiModelBuilder";
import type { UploadedModelAsset } from "./uploadedModelLoader";
import {
  getEntityAsset,
  getEntityScript,
  isRobotAsset,
  type AiGenerateOptions,
  type CanvasBgMode,
  type LightType,
  type ModelSetRow,
  type RosConnectionMode,
  type SceneObjectData,
  type SceneSummary,
  type TwinScenario,
  type Vec3,
  type ViewPrefs,
  type WorkspaceMode,
  type ZoneDef,
} from "../../lib/workTypes";
import AiDetailModal from "./AiDetailModal";
import AreasSidebarTab from "./AreasSidebarTab";
import RosSidebarTab from "./RosSidebarTab";
import TwinSidebarTab from "./TwinSidebarTab";
import HelpTip from "../../components/HelpTip";
import { CANVAS_BG_OPTIONS } from "./canvasBackdrop";
import { useWorkStore } from "./stores/useWorkStore";

export const DRAG_MIME = "application/x-work-asset";
const NODE_MIME = "application/x-work-node";

const assetIcon = (asset: string | null, size = 18) => {
  switch (asset) {
    case "warehouse": return <Building2 size={size} />;
    case "rack": return <Boxes size={size} />;
    case "tote": return <Package size={size} />;
    case "robot": return <Bot size={size} />;
    case "conveyor": return <Container size={size} />;
    case "station": return <Monitor size={size} />;
    case "charger": return <BatteryCharging size={size} />;
    case "pallet": return <Layers size={size} />;
    case "goods": return <Box size={size} />;
    case "bag": return <ShoppingBag size={size} />;
    case "track": return <Route size={size} />;
    case "robot_arm": return <Cpu size={size} />;
    case "robot_transfer": return <ArrowLeftRight size={size} />;
    case "humanoid": return <User size={size} />;
    case "drone": return <Plane size={size} />;
    case "truck": return <Truck size={size} />;
    default: return asset?.startsWith("ai_") ? <Sparkles size={size} /> : <Box size={size} />;
  }
};

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });

interface Props {
  // models
  sets: ModelSetRow[]; activeSet: ModelSetRow | null; latestSet: ModelSetRow | null; assets: string[]; hasLayout: boolean;
  onSelectSet: (id: number) => void; onAddAsset: (asset: string) => void; onImportLayout: () => void;
  onAddGroup: () => void; onAddLight: (t: LightType) => void;
  // AI 3D generator (admin-only)
  isAdmin: boolean;
  aiAssets: BuiltAiAsset[];
  aiGenerating: boolean;
  aiError: string | null;
  onGenerateAiModel: (options: AiGenerateOptions) => Promise<boolean>;
  onDownloadAiAsset: (assetId: string) => void;
  onDeleteAiAsset: (assetId: string) => void;
  // Uploaded 3D models
  uploadedAssets: UploadedModelAsset[];
  uploadingModels: boolean;
  onUploadModelFiles: (files: FileList | File[]) => Promise<void>;
  onDownloadUploadedAsset: (assetId: string) => void;
  onDeleteUploadedAsset: (assetId: string) => void;
  // scenes
  loggedIn: boolean; scenes: SceneSummary[]; currentSceneId: number | null;
  onNewScene: () => void; onOpenScene: (id: number) => void; onDeleteScene: (s: SceneSummary) => void;
  // hierarchy
  objects: SceneObjectData[]; selectedId: string | null; selectedIds?: string[]; staticIds: Set<string>;
  onSelectObject: (id: string, additive?: boolean) => void; onDeleteObject: (id: string) => void;
  onReparent: (id: string, parentId: string | null) => void;
  // view
  prefs: ViewPrefs; onPrefs: (patch: Partial<ViewPrefs>) => void;
  // digital twin
  workspaceMode: WorkspaceMode;
  activeTab: string;
  onTabChange: (key: string) => void;
  onScenario: (s: TwinScenario) => void;
  onAcknowledgeAlert: (alertId: string) => void;
  onClearAlerts: () => void;
  onConnectStream: (url: string) => void;
  onDisconnectStream: () => void;
  // areas / zones
  zones: ZoneDef[];
  selectedZoneId: string | null;
  drawingArea: boolean;
  showAreasInAuthor: boolean;
  onSelectZone: (id: string | null) => void;
  onAddZone: () => void;
  onToggleDrawArea: () => void;
  onToggleShowAreasInAuthor: (v: boolean) => void;
  onUpdateZone: (id: string, patch: Partial<ZoneDef>) => void;
  onDeleteZone: (id: string) => void;
  onResetZones: () => void;
  // ROS 2
  onRosModeChange: (m: RosConnectionMode) => void;
  onRosConnect: () => void;
  onRosDisconnect: () => void;
  onRosPublishTwist: (robotId: string, linear: Vec3, angularZ: number) => void;
  onRosSendGoal: (robotId: string, x: number, z: number) => void;
  onRosResumePatrol: (robotId?: string) => void;
  onRosArmPreset: (preset: "home" | "pick" | "place" | "auto") => void;
  onRosArmJointCmd: (joints: Record<string, number>) => void;
  onRosRefreshGraph: () => void;
}

const renderTabIcon = (title: string, icon: React.ReactNode, badgeCount?: number) => (
  <Tooltip title={title} placement="bottom" mouseEnterDelay={0.15}>
    <span className="work-side-tab-icon" aria-label={title}>
      {icon}
      {badgeCount !== undefined && badgeCount > 0 && (
        <span className="work-side-tab-badge">{badgeCount > 99 ? "99+" : badgeCount}</span>
      )}
    </span>
  </Tooltip>
);

const TwinTabBadge = React.memo(function TwinTabBadge() {
  const alerts = useWorkStore((s) => s.alerts);
  const unackAlerts = useMemo(() => alerts.filter((a) => !a.acknowledged).length, [alerts]);
  return renderTabIcon(
    unackAlerts > 0 ? `Digital Twin (${unackAlerts} alert${unackAlerts === 1 ? "" : "s"})` : "Digital Twin",
    <Activity size={16} />,
    unackAlerts,
  );
});

const RosTabBadge = React.memo(function RosTabBadge() {
  const rosStatus = useWorkStore((s) => s.rosStatus);
  const streamStatus = useWorkStore((s) => s.streamStatus);
  const nodeCount = useWorkStore((s) => s.rosNodes.length);
  const rosOrWsConnected = rosStatus === "connected" || streamStatus === "connected";
  return renderTabIcon(
    rosOrWsConnected ? "ROS 2 & WebSocket (Connected)" : "ROS 2 & WebSocket Connections",
    <Radio size={16} />,
    rosOrWsConnected ? (rosStatus === "connected" ? nodeCount || 1 : 1) : undefined,
  );
});

const TwinTabConnected = React.memo(function TwinTabConnected({
  selectedId,
  onSelectObject,
  onScenario,
  onAcknowledgeAlert,
  onClearAlerts,
}: {
  selectedId: string | null;
  onSelectObject: (id: string, additive?: boolean) => void;
  onScenario: (s: TwinScenario) => void;
  onAcknowledgeAlert: (alertId: string) => void;
  onClearAlerts: () => void;
}) {
  const fleet = useWorkStore((s) => s.fleet);
  const scenario = useWorkStore((s) => s.scenario);
  const alerts = useWorkStore((s) => s.alerts);
  return (
    <TwinSidebarTab
      fleet={fleet}
      selectedId={selectedId}
      scenario={scenario}
      alerts={alerts}
      onSelectAsset={onSelectObject}
      onScenario={onScenario}
      onAcknowledgeAlert={onAcknowledgeAlert}
      onClearAlerts={onClearAlerts}
    />
  );
});

const RosTabConnected = React.memo(function RosTabConnected({
  onRosModeChange,
  onRosConnect,
  onRosDisconnect,
  onConnectStream,
  onDisconnectStream,
  onRosPublishTwist,
  onRosSendGoal,
  onRosResumePatrol,
  onRosArmPreset,
  onRosArmJointCmd,
  onRosRefreshGraph,
}: {
  onRosModeChange: (m: RosConnectionMode) => void;
  onRosConnect: () => void;
  onRosDisconnect: () => void;
  onConnectStream: (url: string) => void;
  onDisconnectStream: () => void;
  onRosPublishTwist: (robotId: string, linear: Vec3, angularZ: number) => void;
  onRosSendGoal: (robotId: string, x: number, z: number) => void;
  onRosResumePatrol: (robotId?: string) => void;
  onRosArmPreset: (preset: "home" | "pick" | "place" | "auto") => void;
  onRosArmJointCmd: (joints: Record<string, number>) => void;
  onRosRefreshGraph: () => void;
}) {
  const rosStatus = useWorkStore((s) => s.rosStatus);
  const rosMode = useWorkStore((s) => s.rosMode);
  const rosUrl = useWorkStore((s) => s.rosUrl);
  const setRosUrl = useWorkStore((s) => s.setRosUrl);
  const streamStatus = useWorkStore((s) => s.streamStatus);
  const streamUrl = useWorkStore((s) => s.streamUrl);
  const setStreamUrl = useWorkStore((s) => s.setStreamUrl);
  const rosDriveScene = useWorkStore((s) => s.rosDriveScene);
  const setRosDriveScene = useWorkStore((s) => s.setRosDriveScene);
  const rosShowLidar = useWorkStore((s) => s.rosShowLidar);
  const setRosShowLidar = useWorkStore((s) => s.setRosShowLidar);
  const rosGoalPick = useWorkStore((s) => s.rosGoalPick);
  const setRosGoalPick = useWorkStore((s) => s.setRosGoalPick);
  const rosTeleopKeys = useWorkStore((s) => s.rosTeleopKeys);
  const setRosTeleopKeys = useWorkStore((s) => s.setRosTeleopKeys);
  const rosSelectedRobot = useWorkStore((s) => s.rosSelectedRobot);
  const setRosSelectedRobot = useWorkStore((s) => s.setRosSelectedRobot);
  const rosNodes = useWorkStore((s) => s.rosNodes);
  const rosTopics = useWorkStore((s) => s.rosTopics);
  const rosLogs = useWorkStore((s) => s.rosLogs);

  return (
    <RosSidebarTab
      status={rosStatus}
      mode={rosMode}
      url={rosUrl}
      streamStatus={streamStatus}
      streamUrl={streamUrl}
      driveScene={rosDriveScene}
      showLidar={rosShowLidar}
      goalPickActive={rosGoalPick}
      teleopKeys={rosTeleopKeys}
      selectedRobot={rosSelectedRobot}
      nodes={rosNodes}
      topics={rosTopics}
      logs={rosLogs}
      onModeChange={onRosModeChange}
      onUrlChange={setRosUrl}
      onConnect={onRosConnect}
      onDisconnect={onRosDisconnect}
      onStreamUrlChange={setStreamUrl}
      onConnectStream={onConnectStream}
      onDisconnectStream={onDisconnectStream}
      onToggleDriveScene={setRosDriveScene}
      onToggleShowLidar={setRosShowLidar}
      onToggleGoalPick={() => setRosGoalPick((g) => !g)}
      onToggleTeleopKeys={setRosTeleopKeys}
      onSelectRobot={setRosSelectedRobot}
      onPublishTwist={onRosPublishTwist}
      onSendGoal={onRosSendGoal}
      onResumePatrol={onRosResumePatrol}
      onArmPreset={onRosArmPreset}
      onArmJointCmd={onRosArmJointCmd}
      onRefreshGraph={onRosRefreshGraph}
    />
  );
});

export default React.memo(function WorkSidebar(p: Props) {
  const twinItem = {
    key: "twin",
    label: <TwinTabBadge />,
    children: (
      <TwinTabConnected
        selectedId={p.selectedId}
        onSelectObject={p.onSelectObject}
        onScenario={p.onScenario}
        onAcknowledgeAlert={p.onAcknowledgeAlert}
        onClearAlerts={p.onClearAlerts}
      />
    ),
  };

  const areasItem = {
    key: "areas",
    label: renderTabIcon(
      `Floor Areas (${p.zones.length})`,
      <Layers size={16} />,
    ),
    children: (
      <AreasSidebarTab
        zones={p.zones}
        selectedZoneId={p.selectedZoneId}
        drawingArea={p.drawingArea}
        showAreasInAuthor={p.showAreasInAuthor}
        workspaceMode={p.workspaceMode}
        onSelectZone={p.onSelectZone}
        onAddZone={p.onAddZone}
        onToggleDrawArea={p.onToggleDrawArea}
        onToggleShowAreasInAuthor={p.onToggleShowAreasInAuthor}
        onUpdateZone={p.onUpdateZone}
        onDeleteZone={p.onDeleteZone}
        onResetZones={p.onResetZones}
      />
    ),
  };

  const rosItem = {
    key: "ros",
    label: <RosTabBadge />,
    children: (
      <RosTabConnected
        onRosModeChange={p.onRosModeChange}
        onRosConnect={p.onRosConnect}
        onRosDisconnect={p.onRosDisconnect}
        onConnectStream={p.onConnectStream}
        onDisconnectStream={p.onDisconnectStream}
        onRosPublishTwist={p.onRosPublishTwist}
        onRosSendGoal={p.onRosSendGoal}
        onRosResumePatrol={p.onRosResumePatrol}
        onRosArmPreset={p.onRosArmPreset}
        onRosArmJointCmd={p.onRosArmJointCmd}
        onRosRefreshGraph={p.onRosRefreshGraph}
      />
    ),
  };

  const authorItems = [
    { key: "models", label: renderTabIcon("Models & AI 3D Generator", <Boxes size={16} />), children: <ModelsTab {...p} /> },
    areasItem,
    { key: "tree", label: renderTabIcon("Scene Hierarchy", <FolderTree size={16} />), children: <HierarchyTab {...p} /> },
    { key: "scenes", label: renderTabIcon("Saved Scenes", <FolderOpen size={16} />), children: <ScenesTab {...p} /> },
    { key: "view", label: renderTabIcon("View & Renderer", <SlidersHorizontal size={16} />), children: <ViewTab prefs={p.prefs} onPrefs={p.onPrefs} /> },
  ];

  const items = p.workspaceMode === "twin" ? [twinItem, rosItem, ...authorItems] : [...authorItems, twinItem, rosItem];

  return (
    <Tabs
      className="work-side-tabs"
      destroyInactiveTabPane
      activeKey={p.activeTab}
      onChange={p.onTabChange}
      items={items}
    />
  );
});

// ------------------------------------------------------------------ models
function ModelsTab(p: Props) {
  const isLatest = !!p.activeSet && !!p.latestSet && p.activeSet.id === p.latestSet.id;
  const [aiPrompt, setAiPrompt] = useState("");
  const [detailOpen, setDetailOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [uploadDragOver, setUploadDragOver] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement>(null);

  const handleQuickGenerate = async () => {
    const clean = aiPrompt.trim();
    if (!clean || p.aiGenerating || !p.isAdmin) return;
    await p.onGenerateAiModel({
      prompt: clean,
      targetHeight: 1.5,
      autoPlace: true,
    });
  };

  const q = search.trim().toLowerCase();
  const filteredAi = useMemo(
    () =>
      q
        ? p.aiAssets.filter(
            (a) =>
              a.blueprint.name.toLowerCase().includes(q) ||
              a.blueprint.description.toLowerCase().includes(q) ||
              a.blueprint.id.toLowerCase().includes(q),
          )
        : p.aiAssets,
    [p.aiAssets, q],
  );
  const filteredUploaded = useMemo(
    () =>
      q
        ? p.uploadedAssets.filter(
            (u) =>
              u.name.toLowerCase().includes(q) ||
              u.format.toLowerCase().includes(q) ||
              u.id.toLowerCase().includes(q),
          )
        : p.uploadedAssets,
    [p.uploadedAssets, q],
  );
  const filteredSetAssets = useMemo(
    () => (q ? p.assets.filter((a) => a.toLowerCase().includes(q)) : p.assets),
    [p.assets, q],
  );

  return (
    <div className="work-side-body">
      {p.isAdmin ? (
        <div className="work-ai-box">
          <div className="work-ai-head">
            <span className="work-ai-title">
              <Sparkles size={13} />
              AI 3D Generator
            </span>
            <Tooltip title="Open detail mode (reference image, specs & articulated joints)">
              <Button
                size="small"
                type="text"
                icon={<SlidersHorizontal size={12} />}
                onClick={() => setDetailOpen(true)}
                disabled={p.aiGenerating}
                style={{ fontSize: "0.72rem", padding: "0 6px", height: 22 }}
              >
                Detail
              </Button>
            </Tooltip>
          </div>

          <Input.TextArea
            value={aiPrompt}
            onChange={(e) => setAiPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey || !e.shiftKey)) {
                e.preventDefault();
                handleQuickGenerate();
              }
            }}
            placeholder="Describe a 3D model..."
            autoSize={{ minRows: 2, maxRows: 3 }}
            maxLength={600}
            disabled={p.aiGenerating}
          />

          <Button
            size="small"
            type="primary"
            block
            className="btn-glow"
            icon={<Sparkles size={12} />}
            loading={p.aiGenerating}
            disabled={!aiPrompt.trim()}
            onClick={handleQuickGenerate}
          >
            Generate
          </Button>

          {p.aiError && (
            <div className="work-ai-error">
              <AlertCircle size={13} style={{ flexShrink: 0, marginTop: 1 }} />
              <span>{p.aiError}</span>
            </div>
          )}

          <AiDetailModal
            open={detailOpen}
            isAdmin={p.isAdmin}
            prompt={aiPrompt}
            generating={p.aiGenerating}
            error={p.aiError}
            onPromptChange={setAiPrompt}
            onClose={() => setDetailOpen(false)}
            onGenerate={p.onGenerateAiModel}
          />
        </div>
      ) : (
        <div className="work-ai-locked">
          <Lock size={13} style={{ flexShrink: 0 }} />
          <span>AI model generation is restricted to users with <b>role = admin</b>.</span>
        </div>
      )}

      <div style={{ marginTop: 12 }}>
        <Input
          allowClear
          size="small"
          prefix={<Search size={13} style={{ color: "var(--evol-muted)" }} />}
          placeholder="Search models..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      <label
        className={`work-upload-drop${uploadDragOver ? " dragover" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setUploadDragOver(true);
        }}
        onDragLeave={() => setUploadDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setUploadDragOver(false);
          if (e.dataTransfer.files?.length) p.onUploadModelFiles(e.dataTransfer.files);
        }}
      >
        <UploadCloud size={15} />
        <div className="work-upload-copy">
          <span>{p.uploadingModels ? "Importing 3D file..." : "Upload 3D file to create model"}</span>
          <em>.glb · .gltf · .obj · .stl</em>
        </div>
        <input
          ref={uploadInputRef}
          type="file"
          accept=".glb,.gltf,.obj,.stl"
          multiple
          disabled={p.uploadingModels}
          style={{ display: "none" }}
          onChange={(e) => {
            if (e.target.files?.length) p.onUploadModelFiles(e.target.files);
            e.target.value = "";
          }}
        />
      </label>

      {filteredUploaded.length > 0 && (
        <>
          <div className="work-field-label" style={{ marginTop: 12 }}>
            Uploaded Models ({filteredUploaded.length})
          </div>
          <div className="work-asset-grid">
            {filteredUploaded.map((item) => (
              <div
                key={item.id}
                className="work-asset-card work-upload-asset-card cursor-target"
                draggable
                title={`${item.name} (${item.format.toUpperCase()})`}
                onDragStart={(e) => {
                  e.dataTransfer.setData(DRAG_MIME, item.id);
                  e.dataTransfer.effectAllowed = "copy";
                }}
              >
                <span className="work-asset-icon work-upload-asset-icon">
                  <Box size={17} />
                </span>
                <span className="work-asset-name work-ai-asset-name">{item.name}</span>
                <span className="work-ai-asset-meta">
                  {item.format.toUpperCase()} · {item.partCount}p
                  {item.jointCount > 0 ? ` · ${item.jointCount}j` : ""}
                </span>
                <Tooltip title="Add to scene">
                  <button
                    type="button"
                    className="work-asset-add"
                    onClick={() => p.onAddAsset(item.id)}
                  >
                    <Plus size={14} />
                  </button>
                </Tooltip>
                <Tooltip title="Download .glb">
                  <button
                    type="button"
                    className="work-ai-mini-btn work-ai-dl"
                    onClick={() => p.onDownloadUploadedAsset(item.id)}
                  >
                    <Download size={11} />
                  </button>
                </Tooltip>
                <Tooltip title="Remove uploaded model">
                  <button
                    type="button"
                    className="work-ai-mini-btn work-ai-del"
                    onClick={() => p.onDeleteUploadedAsset(item.id)}
                  >
                    <Trash2 size={11} />
                  </button>
                </Tooltip>
              </div>
            ))}
          </div>
        </>
      )}

      {filteredAi.length > 0 && (
        <>
          <div className="work-field-label" style={{ marginTop: 12 }}>
            AI Models ({filteredAi.length})
          </div>
          <div className="work-asset-grid">
            {filteredAi.map((item) => (
              <div
                key={item.blueprint.id}
                className="work-asset-card work-ai-asset-card cursor-target"
                draggable
                title={item.blueprint.description}
                onDragStart={(e) => {
                  e.dataTransfer.setData(DRAG_MIME, item.blueprint.id);
                  e.dataTransfer.effectAllowed = "copy";
                }}
              >
                <span className="work-asset-icon work-ai-asset-icon">
                  <Sparkles size={17} />
                </span>
                <span className="work-asset-name work-ai-asset-name">{item.blueprint.name}</span>
                <span className="work-ai-asset-meta">
                  {item.partCount}p
                  {item.jointCount > 0 ? ` · ${item.jointCount}j` : ""} · {item.bounds[1]}m
                </span>
                <Tooltip title="Add to scene">
                  <button
                    type="button"
                    className="work-asset-add"
                    onClick={() => p.onAddAsset(item.blueprint.id)}
                  >
                    <Plus size={14} />
                  </button>
                </Tooltip>
                <Tooltip title="Download .glb">
                  <button
                    type="button"
                    className="work-ai-mini-btn work-ai-dl"
                    onClick={() => p.onDownloadAiAsset(item.blueprint.id)}
                  >
                    <Download size={11} />
                  </button>
                </Tooltip>
                <Tooltip title="Remove from palette">
                  <button
                    type="button"
                    className="work-ai-mini-btn work-ai-del"
                    onClick={() => p.onDeleteAiAsset(item.blueprint.id)}
                  >
                    <Trash2 size={11} />
                  </button>
                </Tooltip>
              </div>
            ))}
          </div>
        </>
      )}

      <div className="work-field-label" style={{ marginTop: 14 }}>Model set (from Supabase)</div>
      <Select
        style={{ width: "100%" }} value={p.activeSet?.id} onChange={p.onSelectSet} placeholder="No model sets found"
        options={p.sets.map((s) => ({ value: s.id, label: `${s.name} · ${s.version} · ${when(s.created_at)}` }))}
      />
      {p.activeSet && (
        <div className="work-set-meta">
          {isLatest ? <Tag color="cyan">latest</Tag> : (
            <Button size="small" type="link" onClick={() => p.latestSet && p.onSelectSet(p.latestSet.id)}>Update to latest</Button>
          )}
          <span>
            {q ? `${filteredSetAssets.length} / ${p.assets.length} models` : `${p.assets.length} models`}
          </span>
        </div>
      )}

      <div className="work-field-label" style={{ marginTop: 14, display: "flex", alignItems: "center", gap: 6 }}>
        <span>Models</span>
        <HelpTip content="Drag onto the scene, or click +." />
      </div>
      <div className="work-asset-grid">
        {filteredSetAssets.map((a) => (
          <div key={a} className="work-asset-card cursor-target" draggable
            onDragStart={(e) => { e.dataTransfer.setData(DRAG_MIME, a); e.dataTransfer.effectAllowed = "copy"; }}>
            <span className="work-asset-icon">{assetIcon(a)}</span>
            <span className="work-asset-name">{a}</span>
            <span className="work-ai-asset-meta">{isRobotAsset(a) ? "Robot" : "Obstacle"}</span>
            <Tooltip title="Add to scene">
              <button type="button" className="work-asset-add" onClick={() => p.onAddAsset(a)}><Plus size={14} /></button>
            </Tooltip>
          </div>
        ))}
        {filteredSetAssets.length === 0 && (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={q ? `No models match "${search.trim()}"` : "Nothing published yet"}
          />
        )}
      </div>

      <div className="work-field-label" style={{ marginTop: 14, display: "flex", alignItems: "center", gap: 6 }}>
        <span>Other objects</span>
        <HelpTip
          content={
            <>
              Tip: Turn off <b>View → Editor lighting</b> to preview your own lights and shadows cleanly.
            </>
          }
        />
      </div>
      <div className="work-btn-row">
        <Button size="small" icon={<FolderPlus size={13} />} onClick={p.onAddGroup}>Group</Button>
        <Dropdown
          trigger={["click"]}
          menu={{
            items: [
              { key: "point", label: "Point light (360° bulb)" },
              { key: "spot", label: "Spot light (aimed cone)" },
              { key: "directional", label: "Directional light (sun beam)" },
            ],
            onClick: ({ key }) => p.onAddLight(key as LightType),
          }}
        >
          <Button size="small" icon={<Lightbulb size={13} />}>Light ▾</Button>
        </Dropdown>
      </div>

      {p.hasLayout && (
        <Button block icon={<Download size={14} />} onClick={p.onImportLayout} style={{ marginTop: 14 }}>
          Import warehouse layout
        </Button>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ hierarchy
function HierarchyTab(p: Props) {
  const idx = useMemo(() => childrenIndex(p.objects), [p.objects]);
  const byId = useMemo(() => new Map(p.objects.map((o) => [o.id, o])), [p.objects]);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [dropId, setDropId] = useState<string | "root" | null>(null);
  const [search, setSearch] = useState("");
  const dragId = useRef<string | null>(null);

  const q = search.trim().toLowerCase();
  const { matchedIds, visibleIds } = useMemo(() => {
    const matched = new Set<string>();
    const visible = new Set<string>();
    if (!q) return { matchedIds: matched, visibleIds: visible };

    for (const o of p.objects) {
      const asset = getEntityAsset(o);
      const hasScript = Boolean(getEntityScript(o)?.trim());
      const hit =
        o.label.toLowerCase().includes(q) ||
        (asset && asset.toLowerCase().includes(q)) ||
        o.kind.toLowerCase().includes(q) ||
        (o.components.light?.type && o.components.light.type.toLowerCase().includes(q)) ||
        (hasScript && "script".includes(q));
      if (!hit) continue;
      matched.add(o.id);
      visible.add(o.id);
      for (let cur = o.parentId, guard = 0; cur && guard < 64; guard++) {
        visible.add(cur);
        cur = byId.get(cur)?.parentId ?? null;
      }
    }
    return { matchedIds: matched, visibleIds: visible };
  }, [p.objects, byId, q]);

  // keep the selected object visible: expand its ancestors
  useEffect(() => {
    if (!p.selectedId) return;
    const ids: string[] = [];
    for (let o = byId.get(p.selectedId); o?.parentId && ids.length < 64; o = byId.get(o.parentId)) ids.push(o.parentId);
    if (ids.length) setOpen((cur) => (ids.every((i) => cur.has(i)) ? cur : new Set([...cur, ...ids])));
  }, [p.selectedId, byId]);

  const toggle = (id: string) => setOpen((cur) => { const n = new Set(cur); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const drop = (target: string | null) => {
    const id = dragId.current;
    dragId.current = null;
    setDropId(null);
    if (id && id !== target) p.onReparent(id, target);
  };

  const row = (id: string, depth: number): React.ReactNode => {
    if (q && !visibleIds.has(id)) return null;
    const o = byId.get(id);
    if (!o) return null;
    const asset = getEntityAsset(o);
    const hasScript = Boolean(getEntityScript(o)?.trim());
    const allKids = idx.get(id) ?? [];
    const kids = q ? allKids.filter((k) => visibleIds.has(k)) : allKids;
    const expanded = q ? kids.length > 0 : open.has(id);
    const isStatic = p.staticIds.has(id);
    const isMatch = q ? matchedIds.has(id) : false;
    const isMultiSelected = id !== p.selectedId && Boolean(p.selectedIds?.includes(id));
    return (
      <React.Fragment key={id}>
        <div
          className={`work-tree-row${id === p.selectedId ? " active" : isMultiSelected ? " multi-active" : ""}${dropId === id ? " drop" : ""}${isMatch ? " match" : ""}`}
          style={{ paddingLeft: 6 + depth * 14 }}
          draggable
          onClick={(e) => p.onSelectObject(id, e.shiftKey)}
          onDragStart={(e) => { dragId.current = id; e.dataTransfer.setData(NODE_MIME, id); e.dataTransfer.effectAllowed = "move"; }}
          onDragOver={(e) => { if (e.dataTransfer.types.includes(NODE_MIME)) { e.preventDefault(); setDropId(id); } }}
          onDragLeave={() => setDropId((d) => (d === id ? null : d))}
          onDrop={(e) => { e.preventDefault(); e.stopPropagation(); drop(id); }}
        >
          <button type="button" className="work-tree-chev" style={{ visibility: kids.length ? "visible" : "hidden" }}
            onClick={(e) => { e.stopPropagation(); toggle(id); }}>
            {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </button>
          <span className="work-tree-icon">
            {o.kind === "group" ? <Folder size={13} /> : o.kind === "light" ? <Lightbulb size={13} /> : assetIcon(asset, 13)}
          </span>
          <span className="work-tree-label">{o.label}</span>
          {kids.length > 0 && <span className="work-tree-count">{kids.length}</span>}
          {hasScript && <Tooltip title="Robot script"><Zap size={11} className="work-tree-badge" /></Tooltip>}
          {isStatic && <Tooltip title="Static (instanced)"><span className="work-tree-s">S</span></Tooltip>}
          <button type="button" className="work-row-btn" title="Delete (with children)"
            onClick={(e) => { e.stopPropagation(); p.onDeleteObject(id); }}><Trash2 size={12} /></button>
        </div>
        {expanded && kids.map((k) => row(k, depth + 1))}
      </React.Fragment>
    );
  };

  const roots = idx.get(null) ?? [];
  return (
    <div className="work-side-body">
      <div style={{ marginBottom: 8 }}>
        <Input
          allowClear
          size="small"
          prefix={<Search size={13} style={{ color: "var(--evol-muted)" }} />}
          placeholder="Search hierarchy (name, asset, light)..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      <div
        className={`work-tree-root${dropId === "root" ? " drop" : ""}`}
        style={{ display: "flex", alignItems: "center", gap: 6 }}
        onDragOver={(e) => { if (e.dataTransfer.types.includes(NODE_MIME)) { e.preventDefault(); setDropId("root"); } }}
        onDragLeave={() => setDropId((d) => (d === "root" ? null : d))}
        onDrop={(e) => { e.preventDefault(); drop(null); }}
      >
        <span>
          {q
            ? `${matchedIds.size} match${matchedIds.size === 1 ? "" : "es"} of ${p.objects.length} objects`
            : `${p.objects.length} objects`}
        </span>
        {!q && (
          <HelpTip content="Drag a row onto another to make it a child, or here to unparent." />
        )}
      </div>
      {p.objects.length === 0 && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Scene is empty" />}
      {p.objects.length > 0 && q && matchedIds.size === 0 && (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={`No objects match "${search.trim()}"`} />
      )}
      {roots.map((r) => row(r, 0))}
    </div>
  );
}

// ------------------------------------------------------------------ scenes
function ScenesTab(p: Props) {
  return (
    <div className="work-side-body">
      {!p.loggedIn ? (
        <div className="work-login-hint"><LogIn size={16} /> Log in to save and open scenes.</div>
      ) : (
        <>
          <Button block icon={<FilePlus size={14} />} onClick={p.onNewScene}>New scene</Button>
          <div className="work-list">
            {p.scenes.length === 0 && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No saved scenes" />}
            {p.scenes.map((s) => (
              <div key={s.id} className={`work-list-row${s.id === p.currentSceneId ? " active" : ""}`} onClick={() => p.onOpenScene(s.id)}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="work-list-title">{s.name}</div>
                  <div className="work-list-sub">{when(s.updated_at)}{s.model_set_version ? ` · v ${s.model_set_version}` : ""}</div>
                </div>
                <button type="button" className="work-row-btn" title="Delete scene"
                  onClick={(e) => { e.stopPropagation(); p.onDeleteScene(s); }}><Trash2 size={13} /></button>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ view / performance
const ViewTab = React.memo(function ViewTab({
  prefs,
  onPrefs,
}: {
  prefs: ViewPrefs;
  onPrefs: (patch: Partial<ViewPrefs>) => void;
}) {
  const stats = useWorkStore((s) => s.stats);
  const backend = useWorkStore((s) => s.backend);
  const [webgpuStatus, setWebgpuStatus] = useState<string>("checking…");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const nav = navigator as Navigator & { gpu?: { requestAdapter?: () => Promise<unknown | null> } };
      if (!nav.gpu?.requestAdapter) {
        if (!cancelled) setWebgpuStatus("Not supported");
        return;
      }
      try {
        const adapter = await nav.gpu.requestAdapter();
        if (!cancelled) setWebgpuStatus(adapter ? "Available" : "No adapter");
      } catch {
        if (!cancelled) setWebgpuStatus("Unavailable");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const sw = (label: string, key: keyof ViewPrefs, hint?: string) => (
    <div className="work-pref-row" title={hint}>
      <span>{label}</span>
      <Switch size="small" checked={prefs[key] as boolean} onChange={(v) => onPrefs({ [key]: v } as Partial<ViewPrefs>)} />
    </div>
  );
  return (
    <div className="work-side-body">
      <div className="work-field-label" style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <span>Renderer</span>
        <HelpTip content="3D viewport uses WebGL2 so PBR, shadows, and GLSL shaders run across all browsers even when WebGPU is unavailable." />
      </div>
      <div className="work-pref-row">
        <span>Active backend</span>
        <Tag color={backend.startsWith("error") ? "red" : backend ? "green" : "gold"} style={{ marginRight: 0 }}>
          {backend || "starting…"}
        </Tag>
      </div>
      <div className="work-pref-row">
        <span>Browser WebGPU</span>
        <Tag color={webgpuStatus === "Available" ? "cyan" : "default"} style={{ marginRight: 0 }}>
          {webgpuStatus}
        </Tag>
      </div>

      <div className="work-field-label" style={{ marginTop: 12 }}>Performance</div>
      {sw("Instance static objects", "instancing", "Static objects share a few draw calls via InstancedMesh")}
      {sw("Frustum culling", "frustumCull")}
      {sw("Distance culling", "distanceCull")}
      {prefs.distanceCull && (
        <div className="work-pref-slider">
          <span>{prefs.cullDistance} m</span>
          <Slider min={10} max={200} value={prefs.cullDistance} onChange={(v) => onPrefs({ cullDistance: v })} />
        </div>
      )}
      {sw("Level of detail", "lod", "Calculates mid/coarse GLTF meshes by perspective distance")}
      {prefs.lod && (
        <div className="work-pref-slider">
          <span>{prefs.lodDistance} m</span>
          <Slider min={3} max={60} value={prefs.lodDistance} onChange={(v) => onPrefs({ lodDistance: v })} />
        </div>
      )}
      {sw("Shadows", "shadows")}

      <div className="work-field-label" style={{ marginTop: 12 }}>Viewport</div>
      <div className="work-pref-row">
        <span>Canvas background</span>
        <Select
          size="small"
          value={prefs.canvasBg ?? "auto"}
          onChange={(v) => onPrefs({ canvasBg: v as CanvasBgMode })}
          popupMatchSelectWidth={false}
          style={{ width: 120 }}
          options={CANVAS_BG_OPTIONS.map((opt) => ({
            value: opt.value,
            label: (
              <span className="work-bg-opt">
                <span className="work-bg-dot" style={{ background: opt.dot }} />
                {opt.label}
              </span>
            ),
          }))}
        />
      </div>
      {sw("Show gizmos", "showGizmos", "View cube, light icons, group axes, selection box")}
      {sw("Editor lighting", "defaultLight", "Turn off to see only the lights you added")}
      {sw("Orbit around selection", "focusSelection")}
      <div className="work-pref-row">
        <span>Gizmo space</span>
        <Segmented size="small" value={prefs.space} onChange={(v) => onPrefs({ space: v as "world" | "local" })}
          options={[{ value: "world", label: "World" }, { value: "local", label: "Local" }]} />
      </div>

      <div className="work-field-label" style={{ marginTop: 12 }}>Live stats</div>
      {stats ? (
        <div className="work-stats">
          <span>FPS / Frame</span><b>{stats.fps} fps · {stats.frameMs.toFixed(1)} ms</b>
          <span>Draw calls</span><b>{stats.calls}</b>
          <span>Triangles</span><b>{stats.triangles.toLocaleString()}</b>
          <span>Instances</span><b>{stats.instTotal}</b>
          <span>· LOD 0 (full)</span><b>{stats.instNear}</b>
          <span>· LOD 1 (calc mid)</span><b>{stats.instMid}</b>
          <span>· LOD 2 (calc far)</span><b>{stats.instFar}</b>
          <span>· culled</span><b>{stats.instCulled}</b>
          <span>Dynamic nodes</span><b>{stats.dynamic}</b>
          <span>Geo / Textures</span><b>{stats.geometries} / {stats.textures}</b>
          {stats.heapMb !== undefined && <><span>JS Heap</span><b>{stats.heapMb} MB</b></>}
        </div>
      ) : <div className="work-list-sub">Waiting for the first frames…</div>}
    </div>
  );
});

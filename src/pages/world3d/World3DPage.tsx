import React, {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  Camera,
  ChevronDown,
  ChevronUp,
  Compass,
  Hammer,
  KeyRound,
  LogIn,
  Map as MapIcon,
  Music2,
  Orbit,
  RotateCcw,
  Sparkles,
  Terminal,
  UserRound,
  type LucideIcon,
} from "lucide-react";
import { useAuth } from "../../contexts/AuthContext";
import HelpTip from "../../components/HelpTip";
import ThemeSwitcher from "../../components/ThemeSwitcher";
import {
  buildWorldNodes,
  CAMERA_PRESETS,
  type CameraPreset,
  type WorldCamPresetState,
  type WorldNodeId,
  type WorldRouteNode,
  type WorldWarpState,
} from "./worldTypes";
import "./World3DPage.css";

const World3DViewport = lazy(() => import("./World3DViewport"));

const NODE_ICONS: Record<WorldNodeId, LucideIcon> = {
  home: Sparkles,
  music: Music2,
  map: MapIcon,
  photobooth: Camera,
  work: Hammer,
  ascii: Terminal,
  blank: KeyRound,
  profile: UserRound,
};

function World3DLoadingFallback() {
  return (
    <div
      className="world3d-suspense-fallback"
      role="status"
      aria-label="Loading 3D Space"
    >
      <div className="world3d-suspense-emblem" aria-hidden="true">
        <Orbit size={26} />
      </div>
      <div className="world3d-suspense-title">Loading 3D Space</div>
      <div className="world3d-suspense-subtitle">
        Streaming WebGL scene and procedural monuments — quick-route dock is ready below.
      </div>
    </div>
  );
}

export function World3DPage() {
  const { user } = useAuth();
  const navigate = useNavigate();

  const labelRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const [dockOpen, setDockOpen] = useState(true);
  const [preset, setPreset] = useState<CameraPreset>("overview");
  const [autoOrbit, setAutoOrbit] = useState(false);
  const [hoveredId, setHoveredId] = useState<WorldNodeId | null>(null);
  const [contextError, setContextError] = useState<string | null>(null);

  const nodes = useMemo(
    () => buildWorldNodes(Boolean(user), user?.username),
    [user],
  );

  // Refs for WebGL loop synchronization without tearing down the renderer
  const hoveredIdRef = useRef<WorldNodeId | null>(null);
  const autoOrbitRef = useRef<boolean>(autoOrbit);
  const navigateRef = useRef(navigate);
  const nodesRef = useRef<WorldRouteNode[]>(nodes);
  const viewportReadyRef = useRef<boolean>(false);
  const warpRef = useRef<WorldWarpState>({
    active: false,
    path: "/",
    timer: 0,
    targetPos: [0, 0, 0],
    targetLook: [0, 0, 0],
  });
  const camPresetRef = useRef<WorldCamPresetState>({
    active: false,
    pos: [...CAMERA_PRESETS.overview.pos],
    target: [...CAMERA_PRESETS.overview.target],
  });

  useEffect(() => {
    autoOrbitRef.current = autoOrbit;
  }, [autoOrbit]);

  useEffect(() => {
    navigateRef.current = navigate;
  }, [navigate]);

  useEffect(() => {
    nodesRef.current = nodes;
  }, [nodes]);

  const triggerTravel = useCallback(
    (node: WorldRouteNode) => {
      if (!viewportReadyRef.current) {
        navigate(node.path);
        return;
      }
      if (warpRef.current.active) return;
      const [nx, , nz] = node.position;
      const len = Math.hypot(nx, nz);
      const dirX = len > 0.1 ? nx / len : 0;
      const dirZ = len > 0.1 ? nz / len : 1;

      warpRef.current.active = true;
      warpRef.current.path = node.path;
      warpRef.current.timer = 0;
      warpRef.current.targetLook = [nx, 1.5, nz];
      warpRef.current.targetPos = [nx + dirX * 3.6, 3.0, nz + dirZ * 3.6];
    },
    [navigate],
  );

  const applyPreset = useCallback((next: CameraPreset) => {
    setPreset(next);
    const cfg = CAMERA_PRESETS[next];
    camPresetRef.current.pos = [...cfg.pos];
    camPresetRef.current.target = [...cfg.target];
    camPresetRef.current.active = true;
  }, []);

  const focusNodeInView = useCallback((node: WorldRouteNode | null) => {
    hoveredIdRef.current = node ? node.id : null;
    setHoveredId(node ? node.id : null);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest("input, textarea, select")) return;
      if (e.key.toLowerCase() === "h") {
        setDockOpen((v) => !v);
      } else if (e.key === "Enter" && hoveredIdRef.current) {
        const target = nodesRef.current.find((n) => n.id === hoveredIdRef.current);
        if (target) triggerTravel(target);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [triggerTravel]);

  const hoveredNode = useMemo(
    () => nodes.find((n) => n.id === hoveredId) ?? null,
    [nodes, hoveredId],
  );

  return (
    <div className="world3d-page">
      <Suspense fallback={<World3DLoadingFallback />}>
        <World3DViewport
          labelRefs={labelRefs}
          hoveredIdRef={hoveredIdRef}
          autoOrbitRef={autoOrbitRef}
          navigateRef={navigateRef}
          nodesRef={nodesRef}
          warpRef={warpRef}
          camPresetRef={camPresetRef}
          viewportReadyRef={viewportReadyRef}
          onHoverChange={setHoveredId}
          onTravel={triggerTravel}
          onContextError={setContextError}
        />
      </Suspense>

      {/* Projected semantic DOM labels anchored above each 3D destination monument */}
      <div className="world3d-labels-layer">
        {nodes.map((node) => {
          const Icon =
            node.id === "profile" && !user ? LogIn : NODE_ICONS[node.id];
          const isHovered = hoveredId === node.id;
          return (
            <button
              key={node.id}
              ref={(el) => {
                labelRefs.current[node.id] = el;
              }}
              type="button"
              className={`world3d-node-label${isHovered ? " is-hovered" : ""}`}
              style={{ "--node-accent": node.accentHex } as React.CSSProperties}
              onMouseEnter={() => focusNodeInView(node)}
              onMouseLeave={() => focusNodeInView(null)}
              onClick={() => triggerTravel(node)}
              title={`${node.label} (${node.path}) — ${node.subtitle}`}
            >
              <span className="world3d-node-title-row">
                <Icon size={13} style={{ color: node.accentHex }} />
                <span>{node.label}</span>
              </span>
              <span className="world3d-node-route">{node.path}</span>
            </button>
          );
        })}
      </div>

      {contextError && (
        <div className="world3d-fallback-banner">
          <strong>3D Navigation Paused</strong>
          <span>{contextError}</span>
          <div style={{ display: "flex", gap: 10 }}>
            <button
              type="button"
              className="world3d-action-btn"
              onClick={() => window.location.reload()}
            >
              <RotateCcw size={14} />
              Reload Viewport
            </button>
            <button
              type="button"
              className="world3d-action-btn"
              onClick={() => navigate("/")}
            >
              <ArrowLeft size={14} />
              Open Home
            </button>
          </div>
        </div>
      )}

      {/* Top HUD (replaces traditional NavBar on /3d) */}
      <div className="world3d-top-hud">
        <div className="world3d-title-strip">
          <span className="world3d-brand-title">EVOL Space · 3D Hub</span>
          <HelpTip content="Click any 3D monument or path marker to open page · Drag to orbit · WASD to roam" />
        </div>

        <div className="world3d-top-actions">
          <ThemeSwitcher compact />
          <button
            type="button"
            className="world3d-action-btn"
            onClick={() => navigate("/")}
            title="Return to standard 2D Home & NavBar"
          >
            <ArrowLeft size={14} />
            Exit 3D
          </button>
        </div>
      </div>

      {/* Collapsible Bottom Control & Quick-Route Dock */}
      <div className={`world3d-dock-wrap${dockOpen ? "" : " collapsed"}`}>
        <button
          type="button"
          className="world3d-dock-toggle"
          onClick={() => setDockOpen((v) => !v)}
          title="Toggle HUD (H)"
        >
          {dockOpen ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
          {dockOpen ? "Hide Controls" : "Show Controls"}
        </button>

        <div className="world3d-dock">
          <div className="world3d-dock-row">
            <button
              type="button"
              className={`world3d-dock-btn${preset === "overview" ? " is-active" : ""}`}
              onClick={() => applyPreset("overview")}
            >
              <Compass size={13} />
              Overview
            </button>
            <button
              type="button"
              className={`world3d-dock-btn${preset === "close" ? " is-active" : ""}`}
              onClick={() => applyPreset("close")}
            >
              Center Dais
            </button>
            <button
              type="button"
              className={`world3d-dock-btn${preset === "aerial" ? " is-active" : ""}`}
              onClick={() => applyPreset("aerial")}
            >
              Aerial Map
            </button>

            <span className="world3d-hud-sep" />

            <button
              type="button"
              className={`world3d-dock-btn${autoOrbit ? " is-active" : ""}`}
              onClick={() => setAutoOrbit((v) => !v)}
            >
              <Orbit size={13} />
              Auto Orbit
            </button>

            <span className="world3d-target-readout">
              {hoveredNode ? (
                <>
                  Target: <strong>{hoveredNode.label}</strong> ({hoveredNode.path}) ·{" "}
                  {hoveredNode.subtitle}
                </>
              ) : (
                <HelpTip placement="top" content="Hover or click a monument to travel" />
              )}
            </span>
          </div>

          <div className="world3d-dock-row world3d-routes-row">
            {nodes.map((node) => {
              const Icon =
                node.id === "profile" && !user ? LogIn : NODE_ICONS[node.id];
              return (
                <button
                  key={node.id}
                  type="button"
                  className={`world3d-dock-btn${hoveredId === node.id ? " is-active" : ""}`}
                  style={{ "--btn-accent": node.accentHex } as React.CSSProperties}
                  onMouseEnter={() => focusNodeInView(node)}
                  onMouseLeave={() => focusNodeInView(null)}
                  onClick={() => triggerTravel(node)}
                >
                  <Icon size={13} style={{ color: node.accentHex }} />
                  {node.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

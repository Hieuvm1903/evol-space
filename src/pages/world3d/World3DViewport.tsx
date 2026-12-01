import React, { useEffect, useRef } from "react";
import * as THREE from "three";
import type { OrbitControls as OrbitControlsType } from "three/examples/jsm/controls/OrbitControls.js";
import type { MonumentHandle } from "./worldModels";
import type { ProceduralTexturePair } from "./worldTextures";
import {
  CAMERA_PRESETS,
  type WorldCamPresetState,
  type WorldNodeId,
  type WorldRouteNode,
  type WorldWarpState,
} from "./worldTypes";

export interface World3DViewportProps {
  labelRefs: React.MutableRefObject<Record<string, HTMLButtonElement | null>>;
  hoveredIdRef: React.MutableRefObject<WorldNodeId | null>;
  autoOrbitRef: React.MutableRefObject<boolean>;
  navigateRef: React.MutableRefObject<(path: string) => void>;
  nodesRef: React.MutableRefObject<WorldRouteNode[]>;
  warpRef: React.MutableRefObject<WorldWarpState>;
  camPresetRef: React.MutableRefObject<WorldCamPresetState>;
  viewportReadyRef: React.MutableRefObject<boolean>;
  onHoverChange: (id: WorldNodeId | null) => void;
  onTravel: (node: WorldRouteNode) => void;
  onContextError: (err: string | null) => void;
}

function detectSoftwareWebGL(): boolean {
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2");
    if (!gl) return true;
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) ?? "");
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

// Zero-GC pre-allocated temporaries
const _projVec = new THREE.Vector3();
const _moveForward = new THREE.Vector3();
const _moveRight = new THREE.Vector3();
const _upAxis = new THREE.Vector3(0, 1, 0);
const _tmpMat4 = new THREE.Matrix4();
const _tmpQuat = new THREE.Quaternion();
const _tmpEuler = new THREE.Euler();
const _tmpPos = new THREE.Vector3();
const _tmpScale = new THREE.Vector3();
const _tmpColor = new THREE.Color();

export default function World3DViewport({
  labelRefs,
  hoveredIdRef,
  autoOrbitRef,
  navigateRef,
  nodesRef,
  warpRef,
  camPresetRef,
  viewportReadyRef,
  onHoverChange,
  onTravel,
  onContextError,
}: World3DViewportProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);

  const onHoverChangeRef = useRef(onHoverChange);
  const onTravelRef = useRef(onTravel);
  const onContextErrorRef = useRef(onContextError);

  useEffect(() => {
    onHoverChangeRef.current = onHoverChange;
  }, [onHoverChange]);

  useEffect(() => {
    onTravelRef.current = onTravel;
  }, [onTravel]);

  useEffect(() => {
    onContextErrorRef.current = onContextError;
  }, [onContextError]);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    const isSoftwareGl = detectSoftwareWebGL();
    const dpr = isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2);

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        powerPreference: "high-performance",
      });
    } catch (err) {
      viewportReadyRef.current = false;
      onContextErrorRef.current(
        err instanceof Error ? err.message : "WebGL2 context unavailable",
      );
      return;
    }

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.setPixelRatio(dpr);
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.style.display = "block";
    mount.appendChild(renderer.domElement);

    const onContextLost = (e: Event) => {
      e.preventDefault();
      viewportReadyRef.current = false;
      onContextErrorRef.current("WebGL context lost — reload viewport to restore 3D scene.");
    };
    const onContextRestored = () => {
      viewportReadyRef.current = true;
      onContextErrorRef.current(null);
    };
    renderer.domElement.addEventListener("webglcontextlost", onContextLost);
    renderer.domElement.addEventListener("webglcontextrestored", onContextRestored);

    const initW = Math.max(1, mount.clientWidth);
    const initH = Math.max(1, mount.clientHeight);
    renderer.setSize(initW, initH, false);

    const maxAnisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());

    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#05040d");
    scene.fog = new THREE.FogExp2("#05040d", 0.0155);

    const camera = new THREE.PerspectiveCamera(48, initW / initH, 0.1, 180);
    camera.position.set(...CAMERA_PRESETS.overview.pos);
    camera.lookAt(...CAMERA_PRESETS.overview.target);

    // Warm/Cool 3-Point Studio & Horizon Lighting Rig (<= 3 shadow casters)
    const hemi = new THREE.HemisphereLight("#7dd3fc", "#1e1b4b", 0.95);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight("#fff3dc", 2.15);
    keyLight.position.set(14, 22, 16);
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.left = -20;
    keyLight.shadow.camera.right = 20;
    keyLight.shadow.camera.top = 20;
    keyLight.shadow.camera.bottom = -20;
    keyLight.shadow.camera.near = 1;
    keyLight.shadow.camera.far = 55;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight("#22d3ee", 1.35);
    rimLight.position.set(-14, 9, -16);
    scene.add(rimLight);

    // Extended cosmic terrain floor (textures attached once dynamic loader resolves)
    const floorMaterial = new THREE.MeshStandardMaterial({
      color: "#110f24",
      roughness: 0.68,
      metalness: 0.28,
    });
    const plazaFloor = new THREE.Mesh(
      new THREE.CircleGeometry(64, 72),
      floorMaterial,
    );
    plazaFloor.rotation.x = -Math.PI / 2;
    plazaFloor.receiveShadow = true;
    scene.add(plazaFloor);

    // Subtle concentric ring inlay on the plaza deck (>= 0.02 Y offset + polygonOffset)
    const outerWayRing = new THREE.Mesh(
      new THREE.RingGeometry(11.05, 11.35, 96),
      new THREE.MeshStandardMaterial({
        color: "#6366f1",
        emissive: "#4f46e5",
        emissiveIntensity: 0.45,
        roughness: 0.4,
        metalness: 0.5,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
    );
    outerWayRing.rotation.x = -Math.PI / 2;
    outerWayRing.position.y = 0.02;
    scene.add(outerWayRing);

    // Instanced cosmic perimeter monolith spires (natural boundary instead of rectangular walls)
    const spireCount = 48;
    const spireGeom = new THREE.ConeGeometry(0.85, 4.4, 5);
    spireGeom.translate(0, 2.2, 0);
    const spireMat = new THREE.MeshStandardMaterial({
      color: "#cbd5e1",
      roughness: 0.86,
      metalness: 0.16,
      flatShading: true,
    });
    const spires = new THREE.InstancedMesh(spireGeom, spireMat, spireCount);
    spires.castShadow = !isSoftwareGl;
    spires.receiveShadow = true;
    for (let i = 0; i < spireCount; i++) {
      const ang = (i / spireCount) * Math.PI * 2 + (i % 3) * 0.04;
      const dist = 21 + (i % 5) * 3.4;
      const jitter = 0.85 + ((i * 37) % 30) / 100; // ±15% natural scale variation
      _tmpPos.set(Math.cos(ang) * dist, 0, Math.sin(ang) * dist);
      _tmpEuler.set(0, ang * 1.7, 0);
      _tmpQuat.setFromEuler(_tmpEuler);
      _tmpScale.set(jitter, jitter * (0.7 + (i % 4) * 0.35), jitter);
      _tmpMat4.compose(_tmpPos, _tmpQuat, _tmpScale);
      spires.setMatrixAt(i, _tmpMat4);
      _tmpColor.setHSL(0.68 + (i % 6) * 0.025, 0.35, 0.16 + (i % 4) * 0.035);
      spires.setColorAt(i, _tmpColor);
    }
    spires.instanceMatrix.needsUpdate = true;
    if (spires.instanceColor) spires.instanceColor.needsUpdate = true;
    spires.computeBoundingSphere();
    scene.add(spires);

    // Instanced distant cosmic starfield
    const starCount = 220;
    const starGeom = new THREE.OctahedronGeometry(0.16, 0);
    const starMat = new THREE.MeshBasicMaterial({ color: "#ffffff" });
    const stars = new THREE.InstancedMesh(starGeom, starMat, starCount);
    for (let i = 0; i < starCount; i++) {
      const theta = ((i * 137.508) % 360) * (Math.PI / 180);
      const r = 28 + (i % 17) * 2.2;
      const y = 4 + ((i * 29) % 28);
      const s = 0.65 + (i % 5) * 0.32;
      _tmpMat4.makeScale(s, s, s);
      _tmpMat4.setPosition(Math.cos(theta) * r, y, Math.sin(theta) * r);
      stars.setMatrixAt(i, _tmpMat4);
      _tmpColor.setHSL(0.54 + (i % 7) * 0.05, 0.85, 0.78);
      stars.setColorAt(i, _tmpColor);
    }
    stars.instanceMatrix.needsUpdate = true;
    if (stars.instanceColor) stars.instanceColor.needsUpdate = true;
    stars.computeBoundingSphere();
    scene.add(stars);

    let disposed = false;
    let controls: OrbitControlsType | null = null;
    let envRT: THREE.WebGLRenderTarget | null = null;
    let floorTex: ProceduralTexturePair | null = null;
    let vinylTex: THREE.CanvasTexture | null = null;
    let globeTex: THREE.CanvasTexture | null = null;
    let screenTex: THREE.CanvasTexture | null = null;
    let contactTex: THREE.CanvasTexture | null = null;

    const monuments: MonumentHandle[] = [];
    const hitProxies: THREE.Mesh[] = [];
    const hoverWeights = new Map<WorldNodeId, number>();

    const onControlsStart = () => {
      camPresetRef.current.active = false;
    };

    // Dynamically import heavy 3D loaders, controls, studio IBL, textures, and monument builders
    void Promise.all([
      import("three/examples/jsm/controls/OrbitControls.js"),
      import("three/examples/jsm/environments/RoomEnvironment.js"),
      import("three/examples/jsm/lights/RectAreaLightUniformsLib.js"),
      import("./worldTextures"),
      import("./worldModels"),
    ])
      .then(
        ([
          { OrbitControls },
          { RoomEnvironment },
          { RectAreaLightUniformsLib },
          texturesMod,
          modelsMod,
        ]) => {
          if (disposed) return;

          // Studio PMREM reflection environment
          try {
            const pmrem = new THREE.PMREMGenerator(renderer);
            envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
            scene.environment = envRT.texture;
            pmrem.dispose();
          } catch {
            /* fallback to hemisphere + key lighting */
          }

          if (!isSoftwareGl) {
            RectAreaLightUniformsLib.init();
            const softbox = new THREE.RectAreaLight("#a5f3fc", 3.6, 5.5, 3.0);
            softbox.position.set(0, 7.5, 4.0);
            softbox.lookAt(0, 1.5, 0);
            scene.add(softbox);
          }

          // Procedural zero-404 textures
          floorTex = texturesMod.createPlazaFloorTextures(maxAnisotropy);
          vinylTex = texturesMod.createVinylTexture(maxAnisotropy);
          globeTex = texturesMod.createGlobeTexture(maxAnisotropy);
          screenTex = texturesMod.createAsciiScreenTexture(maxAnisotropy);
          contactTex = texturesMod.createRadialContactShadowTexture();

          floorMaterial.color.set("#ffffff");
          floorMaterial.map = floorTex.map;
          floorMaterial.bumpMap = floorTex.bumpMap;
          floorMaterial.bumpScale = 0.05;
          floorMaterial.needsUpdate = true;

          // Build all 8 destination monuments & their illuminated radial paths
          for (const node of nodesRef.current) {
            const m = modelsMod.createMonument(
              node,
              { vinylTex, globeTex, screenTex, contactTex },
              isSoftwareGl,
            );
            scene.add(m.root);
            if (m.pathHandle) {
              scene.add(m.pathHandle.group);
            }
            monuments.push(m);
            hitProxies.push(m.hitProxy);
            hoverWeights.set(node.id, 0);
          }

          // OrbitControls
          controls = new OrbitControls(camera, renderer.domElement);
          controls.enableDamping = !isSoftwareGl;
          controls.dampingFactor = 0.07;
          controls.enablePan = true;
          controls.minDistance = 6.5;
          controls.maxDistance = 36;
          controls.maxPolarAngle = Math.PI / 2 - 0.06;
          controls.target.set(...CAMERA_PRESETS.overview.target);
          controls.autoRotate = false;
          controls.autoRotateSpeed = 0.55;
          controls.update();
          controls.addEventListener("start", onControlsStart);

          if (!isSoftwareGl) {
            try {
              renderer.compile(scene, camera);
            } catch (err) {
              onContextErrorRef.current(
                err instanceof Error ? err.message : "Failed to compile 3D scene",
              );
            }
          }
        },
      )
      .catch((err) => {
        if (disposed) return;
        onContextErrorRef.current(
          err instanceof Error ? err.message : "Failed to load 3D geometry assets",
        );
      });

    // Raycasting (restricted to layer 1 simplified proxy hitboxes)
    const raycaster = new THREE.Raycaster();
    raycaster.layers.set(1);
    const pointerNDC = new THREE.Vector2();
    let lastRaycastMs = 0;
    let pointerDownPos: { x: number; y: number } | null = null;
    const pressedKeys = new Set<string>();

    const updateNDC = (clientX: number, clientY: number) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointerNDC.x = ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
      pointerNDC.y = -(((clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1);
    };

    const pickMonument = (): WorldNodeId | null => {
      if (hitProxies.length === 0) return null;
      raycaster.setFromCamera(pointerNDC, camera);
      const hits = raycaster.intersectObjects(hitProxies, false);
      if (hits.length > 0) {
        return (hits[0].object.userData.nodeId as WorldNodeId) ?? null;
      }
      return null;
    };

    const onPointerMove = (e: PointerEvent) => {
      const now = performance.now();
      if (now - lastRaycastMs < 28) return;
      lastRaycastMs = now;

      updateNDC(e.clientX, e.clientY);
      const picked = pickMonument();
      renderer.domElement.style.cursor = picked ? "pointer" : "grab";
      if (picked !== hoveredIdRef.current) {
        hoveredIdRef.current = picked;
        onHoverChangeRef.current(picked);
      }
    };

    const onPointerDown = (e: PointerEvent) => {
      pointerDownPos = { x: e.clientX, y: e.clientY };
      if (!hoveredIdRef.current) {
        renderer.domElement.style.cursor = "grabbing";
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!pointerDownPos) return;
      const dist = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
      pointerDownPos = null;
      if (dist < 7) {
        updateNDC(e.clientX, e.clientY);
        const picked = pickMonument();
        if (picked) {
          const target = nodesRef.current.find((n) => n.id === picked);
          if (target) onTravelRef.current(target);
        }
      }
      renderer.domElement.style.cursor = hoveredIdRef.current ? "pointer" : "grab";
    };

    const onKeyDownLoop = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest("input, textarea, select")) return;
      pressedKeys.add(e.key.toLowerCase());
    };
    const onKeyUpLoop = (e: KeyboardEvent) => {
      pressedKeys.delete(e.key.toLowerCase());
    };

    renderer.domElement.addEventListener("pointermove", onPointerMove);
    renderer.domElement.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("keydown", onKeyDownLoop);
    window.addEventListener("keyup", onKeyUpLoop);

    let viewW = initW;
    let viewH = initH;
    const handleResize = () => {
      const w = Math.max(1, mount.clientWidth);
      const h = Math.max(1, mount.clientHeight);
      viewW = w;
      viewH = h;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    };
    const ro = new ResizeObserver(handleResize);
    ro.observe(mount);
    handleResize();

    const clock = new THREE.Clock();
    let frameId = 0;
    viewportReadyRef.current = true;

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      if (typeof gl.fenceSync !== "function") {
        frameId = window.setTimeout(cb, 80);
        return;
      }
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    const tick = () => {
      if (disposed) return;

      const rawDt = clock.getDelta();
      const dt = Math.min(Math.max(rawDt, 0.001), 0.05);
      const timeSec = clock.elapsedTime;

      const warp = warpRef.current;
      const camPreset = camPresetRef.current;

      // Warp glide transition when a destination monument is clicked
      if (warp.active) {
        warp.timer += dt;
        camera.position.x = THREE.MathUtils.damp(
          camera.position.x,
          warp.targetPos[0],
          9.5,
          dt,
        );
        camera.position.y = THREE.MathUtils.damp(
          camera.position.y,
          warp.targetPos[1],
          9.5,
          dt,
        );
        camera.position.z = THREE.MathUtils.damp(
          camera.position.z,
          warp.targetPos[2],
          9.5,
          dt,
        );
        if (controls) {
          controls.target.x = THREE.MathUtils.damp(
            controls.target.x,
            warp.targetLook[0],
            9.5,
            dt,
          );
          controls.target.y = THREE.MathUtils.damp(
            controls.target.y,
            warp.targetLook[1],
            9.5,
            dt,
          );
          controls.target.z = THREE.MathUtils.damp(
            controls.target.z,
            warp.targetLook[2],
            9.5,
            dt,
          );
        }

        if (warp.timer >= 0.28) {
          const dest = warp.path;
          warp.active = false;
          navigateRef.current(dest);
          return;
        }
      } else if (controls) {
        // Optional WASD / Arrow roaming across the plaza ground plane
        let moveZ = 0;
        let moveX = 0;
        if (pressedKeys.has("w") || pressedKeys.has("arrowup")) moveZ += 1;
        if (pressedKeys.has("s") || pressedKeys.has("arrowdown")) moveZ -= 1;
        if (pressedKeys.has("a") || pressedKeys.has("arrowleft")) moveX -= 1;
        if (pressedKeys.has("d") || pressedKeys.has("arrowright")) moveX += 1;

        if (moveX !== 0 || moveZ !== 0) {
          camPreset.active = false;
          camera.getWorldDirection(_moveForward);
          _moveForward.y = 0;
          if (_moveForward.lengthSq() > 0.0001) _moveForward.normalize();
          _moveRight.crossVectors(_moveForward, _upAxis).normalize();

          const walkSpeed = 10.5 * dt;
          const dx = (_moveForward.x * moveZ + _moveRight.x * moveX) * walkSpeed;
          const dz = (_moveForward.z * moveZ + _moveRight.z * moveX) * walkSpeed;

          const nextTx = THREE.MathUtils.clamp(controls.target.x + dx, -15, 15);
          const nextTz = THREE.MathUtils.clamp(controls.target.z + dz, -15, 15);
          const actualDx = nextTx - controls.target.x;
          const actualDz = nextTz - controls.target.z;

          controls.target.x += actualDx;
          controls.target.z += actualDz;
          camera.position.x += actualDx;
          camera.position.z += actualDz;
        }

        // Smooth camera preset transition
        if (camPreset.active) {
          camera.position.x = THREE.MathUtils.damp(
            camera.position.x,
            camPreset.pos[0],
            6.5,
            dt,
          );
          camera.position.y = THREE.MathUtils.damp(
            camera.position.y,
            camPreset.pos[1],
            6.5,
            dt,
          );
          camera.position.z = THREE.MathUtils.damp(
            camera.position.z,
            camPreset.pos[2],
            6.5,
            dt,
          );
          controls.target.x = THREE.MathUtils.damp(
            controls.target.x,
            camPreset.target[0],
            6.5,
            dt,
          );
          controls.target.y = THREE.MathUtils.damp(
            controls.target.y,
            camPreset.target[1],
            6.5,
            dt,
          );
          controls.target.z = THREE.MathUtils.damp(
            controls.target.z,
            camPreset.target[2],
            6.5,
            dt,
          );

          const dxp = camera.position.x - camPreset.pos[0];
          const dyp = camera.position.y - camPreset.pos[1];
          const dzp = camera.position.z - camPreset.pos[2];
          const dxt = controls.target.x - camPreset.target[0];
          const dyt = controls.target.y - camPreset.target[1];
          const dzt = controls.target.z - camPreset.target[2];
          if (
            dxp * dxp + dyp * dyp + dzp * dzp < 0.0025 &&
            dxt * dxt + dyt * dyt + dzt * dzt < 0.0025
          ) {
            camPreset.active = false;
          }
        }
      }

      if (controls) {
        controls.autoRotate =
          !isSoftwareGl && autoOrbitRef.current && !hoveredIdRef.current;
        controls.update();
      }

      // Update monuments & project floating DOM labels directly via transform (zero React re-render)
      const activeHover = hoveredIdRef.current;
      for (let i = 0; i < monuments.length; i++) {
        const m = monuments[i];
        const targetWeight = activeHover === m.node.id ? 1 : 0;
        const curWeight = hoverWeights.get(m.node.id) ?? 0;
        const nextWeight = THREE.MathUtils.damp(curWeight, targetWeight, 8.5, dt);
        hoverWeights.set(m.node.id, nextWeight);
        m.update(timeSec, dt, nextWeight);

        const el = labelRefs.current[m.node.id];
        if (el) {
          _projVec.copy(m.labelAnchorLocal).applyMatrix4(m.root.matrixWorld);
          _projVec.project(camera);
          if (_projVec.z > 1 || _projVec.z < -1) {
            el.style.opacity = "0";
            el.style.pointerEvents = "none";
          } else {
            const sx = ((_projVec.x + 1) * 0.5) * viewW;
            const sy = ((-_projVec.y + 1) * 0.5) * viewH;
            el.style.opacity = "1";
            el.style.pointerEvents = "auto";
            el.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -100%)`;
          }
        }
      }

      renderer.render(scene, camera);

      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    };

    tick();

    return () => {
      disposed = true;
      viewportReadyRef.current = false;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      ro.disconnect();
      controls?.removeEventListener("start", onControlsStart);
      renderer.domElement.removeEventListener("pointermove", onPointerMove);
      renderer.domElement.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("keydown", onKeyDownLoop);
      window.removeEventListener("keyup", onKeyUpLoop);
      renderer.domElement.removeEventListener("webglcontextlost", onContextLost);
      renderer.domElement.removeEventListener("webglcontextrestored", onContextRestored);

      controls?.dispose();
      floorTex?.map.dispose();
      floorTex?.bumpMap.dispose();
      vinylTex?.dispose();
      globeTex?.dispose();
      screenTex?.dispose();
      contactTex?.dispose();
      envRT?.dispose();

      for (const id of Object.keys(labelRefs.current)) {
        const el = labelRefs.current[id];
        if (el) {
          el.style.opacity = "0";
          el.style.pointerEvents = "none";
        }
      }

      scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        if (mesh.material) {
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const mat of mats) mat.dispose();
        }
      });

      renderer.dispose();
      if (renderer.domElement.parentNode === mount) {
        mount.removeChild(renderer.domElement);
      }
    };
  }, [
    autoOrbitRef,
    camPresetRef,
    hoveredIdRef,
    labelRefs,
    navigateRef,
    nodesRef,
    viewportReadyRef,
    warpRef,
  ]);

  return <div ref={mountRef} className="world3d-canvas-mount" />;
}

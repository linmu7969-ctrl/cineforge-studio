import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import Icon from '../components/Icon.jsx';
import { createPoseSampler } from './animation.mjs';
import { applyCameraGesture, createMotionRecording, mergeRecording } from './motion.mjs';
import { bakeCameraPath, validateCameraPath } from './camera-path.mjs';
import { createCameraPathControls } from './camera-path-controls.mjs';
import { createKeyboardControls } from './keyboard-controls.mjs';
import CameraPathPanel from './CameraPathPanel.jsx';

function objectTransform(object, role, fallbackLens) {
  return {
    position: object.position.toArray(),
    quaternion: object.quaternion.toArray(),
    scale: object.scale.toArray(),
    ...(role === 'camera'
      ? { lens: object.userData.workbenchLens ?? fallbackLens }
      : {}),
  };
}

function NumericInput({
  value,
  label,
  onCommit,
  min = -Infinity,
  max = Infinity,
}) {
  const [draft, setDraft] = useState('');
  const editing = useRef(false);
  const changed = useRef(false);
  useEffect(() => {
    if (!editing.current)
      setDraft(value === undefined ? '' : String(Number(value.toFixed(4))));
  }, [value]);
  const finish = () => {
    editing.current = false;
    if (!changed.current) return;
    changed.current = false;
    const next = Number(draft);
    if (!draft.trim() || !Number.isFinite(next) || next < min || next > max) {
      setDraft(String(value ?? ''));
      return;
    }
    if (Math.abs(next - value) > 1e-7) onCommit(next);
  };
  return (
    <input
      type="text"
      inputMode="decimal"
      aria-label={label}
      value={draft}
      onFocus={() => {
        editing.current = true;
        changed.current = false;
      }}
      onChange={(event) => {
        changed.current = true;
        setDraft(event.target.value);
      }}
      onBlur={finish}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
      }}
    />
  );
}

function labelFor(object, index) {
  if (object.role === 'camera') return '拍摄相机';
  return object.role === 'actor' ? `人物 ${index + 1}` : `道具 ${index + 1}`;
}

export default function WhiteboxViewport({
  shot,
  box,
  busy,
  saving = false,
  onCreate,
  onTransform,
  onTracks,
  onCapture,
  onAdd,
  onAdopt,
  onError,
}) {
  const canvasRef = useRef(null);
  const hostRef = useRef(null);
  const rigRef = useRef(null);
  const stateRef = useRef({});
  const [mode, setMode] = useState('camera');
  const [selectedName, setSelectedName] = useState('');
  const [tool, setTool] = useState('translate');
  const [frame, setFrame] = useState(1);
  const [playing, setPlaying] = useState(false);
  const [gesture, setGesture] = useState('pan');
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(10);
  const [recordingDraft, setRecordingDraft] = useState(null);
  const recordingRef = useRef(null);
  const finishRecordingRef = useRef(null);
  const [pathDraft, setPathDraft] = useState(null);
  const [pathDrawing, setPathDrawing] = useState(false);
  const [pathPreviewing, setPathPreviewing] = useState(false);
  const [pathPreviewActive, setPathPreviewActive] = useState(false);
  const [pathDirty, setPathDirty] = useState(false);
  const [pathError, setPathError] = useState('');
  const [pathUndoCount, setPathUndoCount] = useState(0);
  const pathOriginalRef = useRef(null);
  const pathUndoRef = useRef([]);
  const pathKeysRef = useRef(null);
  const pathClockRef = useRef(null);
  const pathHandlersRef = useRef({});
  const [interpolation, setInterpolation] = useState('smooth');
  const [transform, setTransform] = useState(null);
  const [viewportError, setViewportError] = useState('');
  const [modelReady, setModelReady] = useState(false);
  const [modelUpdating, setModelUpdating] = useState(false);
  const editingLocked = busy || !modelReady;
  const frameRef = useRef(frame);
  const saveTimer = useRef(null);
  frameRef.current = frame;
  const objects = box?.snapshot?.objects || [];
  const cameraInfo = objects.find((item) => item.role === 'camera');
  const selectedInfo =
    objects.find((item) => item.name === selectedName) || cameraInfo;
  stateRef.current = {
    box,
    mode,
    tool,
    selectedName,
    frame,
    busy,
    saving,
    editingLocked,
    interpolation,
    gesture,
    recordingDraft,
    pathDraft,
    pathDrawing,
    pathPreviewing,
    pathPreviewActive,
    onTransform,
    onTracks,
    onError,
  };

  useEffect(() => {
    if (!box) return;
    if (
      !selectedName ||
      !objects.some((object) => object.name === selectedName)
    )
      setSelectedName(cameraInfo?.name || '');
  }, [box?.revision, selectedName]);

  useEffect(() => {
    const host = hostRef.current,
      canvas = canvasRef.current;
    if (!box || box.shotId !== shot.id || !host || !canvas) return undefined;
    let disposed = false,
      frameHandle = 0,
      pointer = null,
      wheelTimer = null,
      gltfRoot = null,
      loadSerial = 0,
      loadingRevision = null,
      modelLoading = false,
      lastRenderTime = performance.now(),
      displayTime = 0;
    setViewportError('');
    setModelReady(false);
    setPlaying(false);
    setFrame(box.snapshot.frameStart);
    setRecording(false);
    setRecordingDraft(null);
    setPathDraft(null);
    setPathPreviewing(false);
    setPathPreviewActive(false);
    pathOriginalRef.current = null;
    pathKeysRef.current = null;
    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        alpha: false,
      });
    } catch {
      setViewportError('当前浏览器无法启动 3D 视图，请检查图形加速后重试。');
      return undefined;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x171b20, 1);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x171b20);
    scene.add(new THREE.HemisphereLight(0xf3f2ed, 0x58616c, 2));
    const light = new THREE.DirectionalLight(0xffffff, 1.8);
    light.position.set(5, 10, 5);
    scene.add(light);
    const grid = new THREE.GridHelper(20, 20, 0x515963, 0x343b43);
    grid.position.y = -0.01;
    scene.add(grid);
    const editorCamera = new THREE.PerspectiveCamera(42, 1, 0.01, 500);
    editorCamera.position.set(7, 6, 10);
    const overheadCamera = new THREE.OrthographicCamera(-8, 8, 8, -8, 0.01, 2000);
    overheadCamera.up.set(0, 0, -1);
    overheadCamera.position.set(0, 100, 0);
    overheadCamera.lookAt(0, 0, 0);
    let overheadSpan = 8;
    const pathOrbit = new OrbitControls(overheadCamera, canvas);
    pathOrbit.enableRotate = false;
    pathOrbit.enableDamping = true;
    pathOrbit.enabled = false;
    pathOrbit.mouseButtons.LEFT = undefined;
    pathOrbit.mouseButtons.RIGHT = THREE.MOUSE.PAN;
    pathOrbit.mouseButtons.MIDDLE = THREE.MOUSE.DOLLY;
    pathOrbit.minZoom = 0.1;
    pathOrbit.maxZoom = 20;
    const pathControls = createCameraPathControls({
      canvas, scene, camera: overheadCamera,
      onBegin: () => pathHandlersRef.current.begin?.(),
      onChange: (points) => pathHandlersRef.current.points?.(points),
    });
    const pathOverlay = scene.getObjectByName('camera-path-overlay');
    const orbit = new OrbitControls(editorCamera, canvas);
    orbit.target.set(0, 0.9, 0);
    orbit.enableDamping = true;
    orbit.enabled = false;
    orbit.update();
    const control = new TransformControls(editorCamera, canvas);
    const controlHelper = control.getHelper();
    scene.add(controlHelper);
    control.enabled = false;
    controlHelper.visible = false;
    let shotCamera,
      helper,
      mixer,
      objectMap = new Map(),
      hasMoved = false;
    const syncDisplay = (force = false) => {
      const now = performance.now();
      if (!force && now - displayTime < 65) return;
      displayTime = now;
      const current = stateRef.current;
      const name = current.selectedName || cameraInfo?.name;
      const info = current.box?.snapshot.objects.find(
        (item) => item.name === name,
      );
      const object = objectMap.get(name);
      if (object && info)
        setTransform(objectTransform(object, info.role, info.lens));
    };
    const commit = async (name) => {
      const current = stateRef.current;
      const info = current.box?.snapshot.objects.find(
        (item) => item.name === name,
      );
      const object = objectMap.get(name);
      if (!info || !object || current.editingLocked || current.saving || modelLoading || recordingRef.current) return;
      const value = objectTransform(object, info.role, info.lens);
      const existing = current.box.snapshot.tracks || {};
      const track = existing[name] || [];
      try {
        if (track.length) {
          const next = [
            ...track.filter((key) => key.frame !== current.frame),
            {
              frame: current.frame,
              interpolation: current.interpolation,
              transform: value,
            },
          ].sort((a, b) => a.frame - b.frame);
          await current.onTracks({ ...existing, [name]: next });
        } else await current.onTransform(name, value, (next) => confirmTransform(next, name));
      } catch (error) {
        current.onError(error);
      }
    };
    const scheduleCommit = (name) => {
      if (recordingRef.current) return;
      clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => { saveTimer.current = null; commit(name); }, 600);
    };
    const keyboard = createKeyboardControls({
      canvas, getCamera: () => shotCamera,
      isEnabled: () => stateRef.current.mode === 'camera' && !stateRef.current.editingLocked &&
        !stateRef.current.saving && !stateRef.current.recordingDraft && !modelLoading && !canvas.closest('[inert]'),
      onChange: () => { clearTimeout(saveTimer.current); saveTimer.current = null; setPlaying(false); syncDisplay(); },
      onStop: (camera) => { syncDisplay(true); scheduleCommit(camera.name); },
    });
    const transformStart = (event) => {
      orbit.enabled = stateRef.current.mode === 'overview' && !event.value;
    };
    const transformChanged = () => {
      hasMoved = true;
      syncDisplay();
    };
    const transformUp = () => {
      if (hasMoved && control.object) {
        hasMoved = false;
        scheduleCommit(control.object.name);
      }
    };
    control.addEventListener('dragging-changed', transformStart);
    control.addEventListener('objectChange', transformChanged);
    control.addEventListener('mouseUp', transformUp);

    const resize = () => {
      const width = Math.max(1, host.clientWidth),
        height = Math.max(1, host.clientHeight);
      renderer.setSize(width, height, false);
      editorCamera.aspect = width / height;
      editorCamera.updateProjectionMatrix();
      overheadCamera.left = -overheadSpan * width / height;
      overheadCamera.right = overheadSpan * width / height;
      overheadCamera.top = overheadSpan;
      overheadCamera.bottom = -overheadSpan;
      overheadCamera.updateProjectionMatrix();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();
    const animate = () => {
      if (disposed) return;
      frameHandle = requestAnimationFrame(animate);
      const now = performance.now();
      keyboard.update((now - lastRenderTime) / 1000);
      lastRenderTime = now;
      const width = host.clientWidth,
        height = host.clientHeight;
      if (!width || !height) return;
      orbit.update();
      pathOrbit.update();
      renderer.setScissorTest(false);
      renderer.setViewport(0, 0, width, height);
      renderer.clear();
      if (!shotCamera) {
        renderer.render(scene, editorCamera);
        return;
      }
      const take = recordingRef.current;
      if (take) {
        const elapsed = performance.now() - take.startedAt;
        const object = objectMap.get(take.objectName);
        const nextFrame = take.recorder.sample(elapsed, objectTransform(object, take.role, take.lens));
        if (elapsed - take.displayTime >= 100) {
          take.displayTime = elapsed;
          setFrame(nextFrame);
        }
        if (elapsed >= take.durationMs) finishRecordingRef.current?.(false);
      }
      const currentMode = stateRef.current.mode;
      if (currentMode === 'path' && stateRef.current.pathPreviewActive && pathKeysRef.current?.length) {
        const keys = pathKeysRef.current, first = keys[0].frame, last = keys.at(-1).frame;
        let at = Math.max(first, Math.min(last, stateRef.current.frame));
        if (stateRef.current.pathPreviewing && pathClockRef.current) {
          const elapsed = (now - pathClockRef.current.startedAt) / 1000;
          at = Math.min(last, first + elapsed * stateRef.current.box.snapshot.fps);
          if (now - pathClockRef.current.displayTime > 80) {
            pathClockRef.current.displayTime = now;
            setFrame(Math.round(at));
          }
          if (at === last) { setPathPreviewing(false); setFrame(last); }
        }
        rigRef.current?.samplePose((at - stateRef.current.box.snapshot.frameStart) / stateRef.current.box.snapshot.fps);
        const index = Math.max(0, Math.min(keys.length - 1, Math.floor(at - first)));
        const a = keys[index].transform, b = keys[Math.min(index + 1, keys.length - 1)].transform;
        const alpha = Math.max(0, Math.min(1, at - first - index));
        shotCamera.position.fromArray(a.position).lerp(new THREE.Vector3().fromArray(b.position), alpha);
        shotCamera.quaternion.fromArray(a.quaternion).slerp(new THREE.Quaternion().fromArray(b.quaternion), alpha);
        shotCamera.updateMatrixWorld(true);
      }
      const [a, b] = stateRef.current.box.snapshot.aspect;
      const aspect = a / b;
      shotCamera.aspect = aspect;
      shotCamera.updateProjectionMatrix();
      if (currentMode === 'camera') {
        if (pathOverlay) pathOverlay.visible = false;
        if (helper) helper.visible = false;
        controlHelper.visible = false;
        const h = Math.min(height - 26, (width - 26) / aspect),
          w = h * aspect;
        const x = (width - w) / 2,
          y = (height - h) / 2;
        renderer.setViewport(x, y, w, h);
        renderer.setScissor(x, y, w, h);
        renderer.setScissorTest(true);
        renderer.render(scene, shotCamera);
        renderer.setScissorTest(false);
      } else {
        if (helper) {
          helper.visible = true;
          helper.update();
        }
        controlHelper.visible = currentMode === 'overview';
        renderer.render(scene, currentMode === 'path' ? overheadCamera : editorCamera);
        const h = currentMode === 'path'
          ? Math.min(160, height * 0.3, width * 0.42 / aspect)
          : Math.min(190, height * 0.35),
          w = h * aspect,
          x = width - w - 14,
          y = height - h - 14;
        if (helper) helper.visible = false;
        controlHelper.visible = false;
        renderer.clearDepth();
        renderer.setViewport(x, y, w, h);
        renderer.setScissor(x, y, w, h);
        renderer.setScissorTest(true);
        const overlayVisible = pathOverlay?.visible;
        if (pathOverlay) pathOverlay.visible = false;
        renderer.render(scene, shotCamera);
        if (pathOverlay) pathOverlay.visible = overlayVisible;
        renderer.setScissorTest(false);
      }
    };
    animate();

    const disposeModel = (root) => root?.traverse((object) => {
      if (object.isMesh) {
        object.geometry?.dispose();
        object.material?.dispose?.();
      }
    });
    const confirmTransform = (nextBox, name) => {
      if (disposed || modelLoading || nextBox.shotId !== shot.id || nextBox.revision !== loadingRevision + 1) return;
      const object = objectMap.get(name);
      const info = nextBox.snapshot.objects.find((item) => item.name === name);
      if (!object || !info) return;
      if (!nextBox.snapshot.tracks?.[name]?.length) {
        object.position.fromArray(info.position);
        object.quaternion.fromArray(info.quaternion);
        object.scale.fromArray(info.scale);
      }
      if (info.role === 'camera') {
        const previous = object.userData.workbenchLens ?? info.lens;
        object.fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(object.fov) / 2) * previous / info.lens));
        object.userData.workbenchLens = info.lens;
        object.updateProjectionMatrix();
      }
      object.updateMatrixWorld(true);
      loadingRevision = nextBox.revision;
      syncDisplay(true);
    };
    const loadModel = (nextBox) => {
      if (loadingRevision === nextBox.revision) return;
      const refreshPath = stateRef.current.mode === 'path';
      const localSave = stateRef.current.saving;
      if (refreshPath) {
        setPathPreviewing(false); setPathPreviewActive(false);
        pathClockRef.current = null; pathKeysRef.current = null;
      }
      loadingRevision = nextBox.revision;
      modelLoading = true;
      pointer = null;
      clearTimeout(saveTimer.current);
      clearTimeout(wheelTimer);
      control.enabled = false;
      setModelUpdating(true);
      if (recordingRef.current) {
        finishRecordingRef.current?.(true);
        stateRef.current.onError(new Error('白膜版本已变化，本次录制已取消，请重新录制。'));
      }
      const serial = ++loadSerial;
      new GLTFLoader().load(
      `/api/shots/${shot.id}/whitebox/model?revision=${nextBox.revision}`,
      (gltf) => {
        if (disposed || serial !== loadSerial) {
          disposeModel(gltf.scene);
          return;
        }
        const previousRoot = gltfRoot;
        if (previousRoot) scene.remove(previousRoot);
        mixer?.stopAllAction();
        if (helper) {
          scene.remove(helper);
          helper.dispose();
        }
        gltfRoot = gltf.scene;
        scene.add(gltfRoot);
        objectMap = new Map();
        for (const info of nextBox.snapshot.objects) {
          const object = gltfRoot.getObjectByName(info.name);
          if (object) objectMap.set(info.name, object);
        }
        shotCamera = objectMap.get(nextBox.snapshot.camera);
        if (!shotCamera?.isPerspectiveCamera) {
          setViewportError('白膜中未找到可用的拍摄相机。');
          return;
        }
        shotCamera.userData.workbenchLens = nextBox.snapshot.objects.find((item) => item.role === 'camera').lens;
        gltfRoot.traverse((object) => {
          if (!object.isMesh) return;
          let parent = object,
            role;
          while (parent && !role) {
            role = nextBox.snapshot.objects.find(
              (entry) => entry.name === parent.name,
            )?.role;
            parent = parent.parent;
          }
          const color =
            role === 'actor' ? 0xc8aa8b : role === 'prop' ? 0x73889a : 0x929a9d;
          object.material = new THREE.MeshStandardMaterial({
            color,
            roughness: 0.88,
            metalness: 0.02,
          });
        });
        helper = new THREE.CameraHelper(shotCamera);
        helper.material.color?.set(0xe5ad75);
        scene.add(helper);
        mixer = new THREE.AnimationMixer(gltfRoot);
        // Blender GLB keeps absolute frame / fps timestamps.
        const samplePose = createPoseSampler(mixer, gltf.animations, nextBox.snapshot.frameStart / nextBox.snapshot.fps);
        rigRef.current = {
          scene,
          renderer,
          editorCamera,
          overheadCamera,
          pathOrbit,
          fitPath: (draft) => {
            const bounds = new THREE.Box3().setFromObject(gltfRoot);
            for (const [x, z] of draft.points) bounds.expandByPoint(new THREE.Vector3(x, draft.height, z));
            const center = bounds.getCenter(new THREE.Vector3());
            const size = bounds.getSize(new THREE.Vector3());
            const aspect = host.clientWidth / Math.max(1, host.clientHeight);
            overheadSpan = Math.max(4, size.z * 0.65, size.x / aspect * 0.65);
            overheadCamera.position.set(center.x, Math.max(100, draft.height + 100), center.z);
            overheadCamera.zoom = 1;
            pathOrbit.target.set(center.x, 0, center.z);
            overheadCamera.lookAt(pathOrbit.target);
            pathOrbit.update(); resize();
          },
          shotCamera,
          objectMap,
          orbit,
          control,
          mixer,
          samplePose,
          syncDisplay,
          commit,
          confirmTransform,
          loadModel,
          pathControls,
          keyboard,
        };
        const current = stateRef.current;
        const targetName = current.selectedName || nextBox.snapshot.camera;
        if (objectMap.get(targetName))
          control.attach(objectMap.get(targetName));
        control.setMode(current.tool || 'translate');
        control.enabled = false;
        orbit.enabled = current.mode === 'overview';
        samplePose(
          (current.frame - nextBox.snapshot.frameStart) / nextBox.snapshot.fps,
        );
        if (refreshPath) {
          pathOriginalRef.current = { pose: objectTransform(shotCamera, 'camera', shotCamera.userData.workbenchLens), frame: current.frame };
          if (!localSave) {
            setPathDirty(true);
            setPathError('场景已更新，轨道草稿已保留，请重新预览后保存');
          }
        }
        syncDisplay(true);
        disposeModel(previousRoot);
        setViewportError('');
        modelLoading = false;
        setModelUpdating(false);
        setModelReady(true);
      },
      undefined,
      (error) => {
        if (!disposed && serial === loadSerial) {
          loadingRevision = null;
          modelLoading = false;
          setModelUpdating(false);
          setModelReady(false);
          setViewportError(`白膜加载失败：${error.message}`);
        }
      },
    );
    };
    rigRef.current = { loadModel };
    loadModel(box);

    const down = (event) => {
      if (
        stateRef.current.mode !== 'camera' ||
        stateRef.current.editingLocked || modelLoading ||
        stateRef.current.recordingDraft ||
        !shotCamera ||
        ![0, 1, 2].includes(event.button)
      )
        return;
      event.preventDefault();
      setPlaying(false);
      clearTimeout(saveTimer.current);
      canvas.focus();
      canvas.setPointerCapture(event.pointerId);
      pointer = {
        x: event.clientX,
        y: event.clientY,
        button: event.button,
        changed: false,
      };
    };
    const move = (event) => {
      if (!pointer || !shotCamera) return;
      if (stateRef.current.editingLocked || modelLoading || stateRef.current.recordingDraft) {
        pointer = null;
        return;
      }
      const dx = event.clientX - pointer.x,
        dy = event.clientY - pointer.y;
      pointer.x = event.clientX;
      pointer.y = event.clientY;
      if (!dx && !dy) return;
      pointer.changed = true;
      applyCameraGesture(shotCamera, { dx, dy, gesture: pointer.button === 2 ? 'rotate' : pointer.button === 1 ? 'pan' : stateRef.current.gesture });
      syncDisplay();
    };
    const up = () => {
      if (pointer?.changed && shotCamera) {
        syncDisplay(true);
        scheduleCommit(shotCamera.name);
      }
      pointer = null;
    };
    const wheel = (event) => {
      if (
        stateRef.current.mode !== 'camera' ||
        stateRef.current.editingLocked || modelLoading ||
        stateRef.current.recordingDraft ||
        !shotCamera
      )
        return;
      event.preventDefault();
      setPlaying(false);
      clearTimeout(saveTimer.current);
      shotCamera.translateZ(event.deltaY * 0.005);
      shotCamera.updateMatrixWorld();
      syncDisplay();
      clearTimeout(wheelTimer);
      wheelTimer = setTimeout(() => {
        syncDisplay(true);
        scheduleCommit(shotCamera.name);
      }, 120);
    };
    const context = (event) => {
      if (stateRef.current.mode === 'camera' || stateRef.current.mode === 'path') event.preventDefault();
    };
    const pick = (event) => {
      if (recordingRef.current || stateRef.current.mode !== 'overview' || control.dragging || !gltfRoot)
        return;
      const rect = canvas.getBoundingClientRect();
      const mouse = new THREE.Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
      );
      const ray = new THREE.Raycaster();
      ray.setFromCamera(mouse, editorCamera);
      for (const hit of ray.intersectObject(gltfRoot, true)) {
        let obj = hit.object;
        while (obj && !objectMap.has(obj.name)) obj = obj.parent;
        if (obj && objectMap.has(obj.name)) {
          setSelectedName(obj.name);
          break;
        }
      }
    };
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('wheel', wheel, { passive: false });
    canvas.addEventListener('contextmenu', context);
    canvas.addEventListener('click', pick);
    return () => {
      disposed = true;
      cancelAnimationFrame(frameHandle);
      clearTimeout(wheelTimer);
      clearTimeout(saveTimer.current);
      recordingRef.current = null;
      keyboard.dispose();
      pathControls.dispose();
      pathOrbit.dispose();
      observer.disconnect();
      orbit.dispose();
      control.dispose();
      renderer.dispose();
      rigRef.current = null;
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('pointercancel', up);
      canvas.removeEventListener('wheel', wheel);
      canvas.removeEventListener('contextmenu', context);
      canvas.removeEventListener('click', pick);
      disposeModel(gltfRoot);
    };
  }, [shot.id, box?.shotId]);

  useEffect(() => {
    const rig = rigRef.current;
    if (!rig?.pathControls) return;
    rig.pathControls.setState({ enabled: mode === 'path' && !editingLocked && !modelUpdating && !saving,
      draft: pathDraft, drawing: pathDrawing && !pathPreviewing });
  }, [mode, pathDraft, pathDrawing, pathPreviewing, editingLocked, modelUpdating, saving, modelReady]);

  useEffect(() => {
    if (box?.shotId === shot.id) rigRef.current?.loadModel(box);
  }, [box?.shotId, box?.revision]);

  useEffect(() => {
    const rig = rigRef.current;
    if (!rig?.control) return;
    const object = rig.objectMap.get(selectedName || cameraInfo?.name);
    if (object) rig.control.attach(object);
    rig.control.setMode(tool);
    rig.control.enabled = mode === 'overview' && !editingLocked && !modelUpdating && !recordingDraft;
    rig.orbit.enabled = mode === 'overview';
    rig.pathOrbit.enabled = mode === 'path' && !modelUpdating && !saving;
    rig.syncDisplay();
  }, [mode, selectedName, tool, modelReady, editingLocked, modelUpdating, saving, recordingDraft]);

  useEffect(() => {
    const rig = rigRef.current;
    if (!rig?.samplePose || !box || recordingRef.current || mode === 'path') return;
    rig.samplePose((frame - box.snapshot.frameStart) / box.snapshot.fps);
    rig.syncDisplay();
  }, [frame, modelReady, mode]);

  useEffect(() => {
    if (!playing || !box) return undefined;
    const startTime = performance.now(),
      startFrame = frameRef.current;
    let handle;
    const tick = (now) => {
      const length = box.snapshot.frameEnd - box.snapshot.frameStart + 1;
      setFrame(
        box.snapshot.frameStart +
          ((startFrame -
            box.snapshot.frameStart +
            Math.floor(((now - startTime) / 1000) * box.snapshot.fps)) %
            length),
      );
      handle = requestAnimationFrame(tick);
    };
    handle = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(handle);
  }, [playing, box?.revision]);

  const setNumeric = (kind, index, raw) => {
    if (!transform || !rigRef.current || !selectedInfo || raw === '') return;
    const value = Number(raw);
    if (!Number.isFinite(value)) return;
    const object = rigRef.current.objectMap.get(selectedInfo.name);
    if (!object) return;
    if (kind === 'position') object.position.setComponent(index, value);
    if (kind === 'scale' && value > 0) object.scale.setComponent(index, value);
    object.updateMatrixWorld();
    setTransform(objectTransform(object, selectedInfo.role, selectedInfo.lens));
  };
  const saveNumeric = () => {
    if (selectedInfo) rigRef.current?.commit(selectedInfo.name);
  };
  const saveLens = async (lens) => {
    const camera = rigRef.current?.shotCamera;
    if (!selectedInfo || !camera || selectedInfo.role !== 'camera') return;
    const previous = camera.userData.workbenchLens ?? selectedInfo.lens;
    camera.fov = THREE.MathUtils.radToDeg(
      2 *
        Math.atan(
          (Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * previous) /
            lens,
        ),
    );
    camera.userData.workbenchLens = lens;
    camera.updateProjectionMatrix();
    const value = objectTransform(camera, 'camera', lens);
    setTransform(value);
    try {
      await onTransform(selectedInfo.name, value, (next) => rigRef.current?.confirmTransform(next, selectedInfo.name));
    } catch (error) {
      onError(error);
    }
  };
  const addKeyframe = async () => {
    if (!selectedInfo || !rigRef.current) return;
    const obj = rigRef.current.objectMap.get(selectedInfo.name);
    if (!obj) return;
    const value = objectTransform(obj, selectedInfo.role, selectedInfo.lens);
    const tracks = box.snapshot.tracks || {},
      existing = tracks[selectedInfo.name] || [];
    const next = existing.length
      ? [
          ...existing.filter((key) => key.frame !== frame),
          { frame, interpolation, transform: value },
        ]
      : [
          { frame: box.snapshot.frameStart, interpolation, transform: value },
          {
            frame: Math.min(
              box.snapshot.frameEnd,
              box.snapshot.frameStart + 48,
            ),
            interpolation,
            transform: value,
          },
        ];
    try {
      await onTracks({
        ...tracks,
        [selectedInfo.name]: next.sort((a, b) => a.frame - b.frame),
      });
      if (!existing.length)
        setFrame(Math.min(box.snapshot.frameEnd, box.snapshot.frameStart + 48));
    } catch (error) {
      onError(error);
    }
  };
  const removeKeyframe = async () => {
    if (!selectedInfo) return;
    const tracks = box.snapshot.tracks || {},
      next = (tracks[selectedInfo.name] || []).filter(
        (key) => key.frame !== frame,
      );
    try {
      await onTracks({ ...tracks, [selectedInfo.name]: next });
    } catch (error) {
      onError(error);
    }
  };
  const changeSelection = (name) => {
    setPlaying(false);
    setSelectedName(name);
    setMode(name === cameraInfo?.name ? 'camera' : 'overview');
  };
  const saveRecording = async (draft) => {
    if (draft.revision !== box.revision) {
      onError(new Error('白膜版本已变化，录制尚未保存；请放弃本段后重新录制。'));
      return;
    }
    try {
      await onTracks(mergeRecording(box.snapshot.tracks || {}, draft.objectName, draft.keys));
      setRecordingDraft(null);
      setFrame(draft.startFrame);
    } catch (error) {
      onError(error);
    }
  };
  const finishRecording = (cancel = false) => {
    const take = recordingRef.current;
    if (!take) return;
    recordingRef.current = null;
    setRecording(false);
    const object = rigRef.current?.objectMap.get(take.objectName);
    if (cancel) {
      if (object) {
        object.position.fromArray(take.initialTransform.position);
        object.quaternion.fromArray(take.initialTransform.quaternion);
        object.scale.fromArray(take.initialTransform.scale);
        object.updateMatrixWorld();
        rigRef.current.syncDisplay(true);
      }
      setFrame(take.startFrame);
      return;
    }
    if (object) take.recorder.sample(Math.min(performance.now() - take.startedAt, take.durationMs), objectTransform(object, take.role, take.lens));
    const draft = { revision: take.revision, objectName: take.objectName, startFrame: take.startFrame, keys: take.recorder.keys };
    setRecordingDraft(draft);
    saveRecording(draft);
  };
  finishRecordingRef.current = finishRecording;
  const restorePathPose = () => {
    const rig = rigRef.current, original = pathOriginalRef.current;
    if (!rig?.shotCamera || !original) return;
    rig.samplePose((original.frame - box.snapshot.frameStart) / box.snapshot.fps);
    rig.shotCamera.position.fromArray(original.pose.position);
    rig.shotCamera.quaternion.fromArray(original.pose.quaternion);
    rig.shotCamera.scale.fromArray(original.pose.scale);
    rig.shotCamera.updateMatrixWorld(true);
    rig.syncDisplay(true);
  };
  const stopPathPreview = () => {
    pathClockRef.current = null;
    setPathPreviewing(false); setPathPreviewActive(false);
    if (pathOriginalRef.current) setFrame(pathOriginalRef.current.frame);
    restorePathPose();
  };
  const rememberPath = () => {
    if (!pathDraft) return;
    pathUndoRef.current.push(structuredClone(pathDraft));
    if (pathUndoRef.current.length > 30) pathUndoRef.current.shift();
    setPathUndoCount(pathUndoRef.current.length);
  };
  const changePath = (changes, remember = true) => {
    stopPathPreview();
    if (remember) rememberPath();
    pathKeysRef.current = null; setPathError(''); setPathDirty(true);
    setPathDraft({ ...pathDraft, ...changes });
  };
  pathHandlersRef.current = {
    begin: () => { stopPathPreview(); rememberPath(); },
    points: (points) => { changePath({ points }, false); setPathDrawing(false); },
  };
  const enterPath = async () => {
    const rig = rigRef.current;
    if (!rig?.shotCamera || editingLocked || saving || recording) return;
    rig.keyboard.stop();
    if (saveTimer.current) {
      clearTimeout(saveTimer.current); saveTimer.current = null;
      await rig.commit(rig.shotCamera.name);
    }
    setPlaying(false);
    const pose = objectTransform(rig.shotCamera, 'camera', cameraInfo.lens);
    pathOriginalRef.current = { pose, frame };
    const direction = rig.shotCamera.getWorldDirection(new THREE.Vector3());
    const target = rig.shotCamera.getWorldPosition(new THREE.Vector3()).addScaledVector(direction, 4);
    const stored = stateRef.current.box.cameraPath;
    const draft = stored ? structuredClone(stored) : { version: 1, points: [[pose.position[0], pose.position[2]]],
      height: pose.position[1], durationSeconds: 10, startFrame: frame, orientation: 'fixed',
      quaternion: [...pose.quaternion], target: target.toArray() };
    pathUndoRef.current = []; setPathUndoCount(0); pathKeysRef.current = null;
    setPathDraft(draft); setPathDrawing(!stored); setPathDirty(!stored); setPathError('');
    setPathPreviewing(false); setPathPreviewActive(false);
    setSelectedName(cameraInfo.name); setMode('path'); rig.fitPath(draft);
  };
  const exitPath = (nextMode = 'camera') => {
    if (mode === 'path') stopPathPreview();
    setMode(nextMode);
    if (nextMode === 'camera') setSelectedName(cameraInfo?.name || '');
  };
  const targetPosition = (name) => {
    const object = rigRef.current?.objectMap.get(name);
    if (!object) throw new Error('拍摄目标不存在，请重新选择目标点');
    const bounds = new THREE.Box3().setFromObject(object);
    return (bounds.isEmpty() ? object.getWorldPosition(new THREE.Vector3()) : bounds.getCenter(new THREE.Vector3())).toArray();
  };
  const pathKeys = () => {
    if (pathKeysRef.current) return pathKeysRef.current;
    const path = validateCameraPath(pathDraft), rig = rigRef.current;
    try {
      const targetAtFrame = path.targetName ? (at) => {
        rig.samplePose((at - box.snapshot.frameStart) / box.snapshot.fps);
        return targetPosition(path.targetName);
      } : undefined;
      const keys = bakeCameraPath(path, { fps: box.snapshot.fps, scale: pathOriginalRef.current.pose.scale,
        lens: rig.shotCamera.userData.workbenchLens ?? cameraInfo.lens, targetAtFrame });
      pathKeysRef.current = keys;
      return keys;
    } finally { restorePathPose(); }
  };
  const previewPath = (fromFrame) => {
    try {
      const keys = pathKeys(); setPathDrawing(false); setPathError('');
      const start = keys[0].frame;
      const at = Number.isFinite(fromFrame) ? Math.max(start, Math.min(keys.at(-1).frame, fromFrame)) : start;
      setFrame(at); setPathPreviewActive(true); setPathPreviewing(true);
      pathClockRef.current = { startedAt: performance.now() - (at - start) * 1000 / box.snapshot.fps, displayTime: 0 };
    } catch (error) { setPathError(error.message); }
  };
  const scrubPath = (at) => {
    try {
      pathKeys(); pathClockRef.current = null; setPathPreviewing(false);
      setPathPreviewActive(true); setFrame(at); setPathError('');
    }
    catch (error) { setPathError(error.message); }
  };
  const savePath = async () => {
    try {
      if (!Object.hasOwn(box, 'cameraPath')) throw new Error('请先重启工作台服务，以启用可编辑轨道保存');
      const path = validateCameraPath(pathDraft), keys = pathKeys();
      let existing = box.snapshot.tracks || {};
      if (box.cameraPath) {
        const oldEnd = box.cameraPath.startFrame + Math.round(box.cameraPath.durationSeconds * box.snapshot.fps);
        existing = { ...existing, [cameraInfo.name]: (existing[cameraInfo.name] || []).filter((key) =>
          key.frame < box.cameraPath.startFrame || key.frame > oldEnd) };
      }
      const tracks = mergeRecording(existing, cameraInfo.name, keys);
      if (tracks[cameraInfo.name].length > 1000) throw new Error('合并后超过 1000 个关键帧，请缩短轨道或清理旧关键帧');
      const overlap = (box.snapshot.tracks?.[cameraInfo.name] || []).some((key) => key.frame >= keys[0].frame && key.frame <= keys.at(-1).frame);
      if (overlap && !window.confirm('保存将替换相机在这段时间内的关键帧，其他时段和其他对象会保留。继续保存？')) return;
      stopPathPreview(); setFrame(path.startFrame);
      const next = await onTracks(tracks, path);
      setPathDraft(structuredClone(next.cameraPath || path)); setPathDirty(false); setPathError('');
      pathOriginalRef.current = { pose: structuredClone(keys[0].transform), frame: path.startFrame };
      pathKeysRef.current = null;
    } catch (error) { setPathError(error.message); }
  };
  const startRecording = () => {
    const object = rigRef.current?.objectMap.get(selectedInfo?.name);
    if (!object || editingLocked || modelUpdating || saving || recordingDraft) return;
    const end = frame + Math.round(recordSeconds * box.snapshot.fps);
    const existing = box.snapshot.tracks?.[selectedInfo.name] || [];
    if (end > 100000 || existing.filter((key) => key.frame < frame || key.frame > end).length + end - frame + 1 > 1000) {
      onError(new Error('录制后的轨迹会超过可保存范围，请缩短录制时长或清理该对象的旧关键帧。'));
      return;
    }
    if (existing.some((key) => key.frame >= frame && key.frame <= end) &&
        !window.confirm('录制将替换当前对象在这一时间段内的关键帧。其他时间段和其他对象会保留。开始录制？')) return;
    clearTimeout(saveTimer.current);
    setPlaying(false);
    const initialTransform = objectTransform(object, selectedInfo.role, selectedInfo.lens);
    const recorder = createMotionRecording({ fps: box.snapshot.fps, startFrame: frame, durationSeconds: recordSeconds });
    recorder.sample(0, initialTransform);
    recordingRef.current = { recorder, revision: box.revision, startedAt: performance.now(), startFrame: frame,
      durationMs: recordSeconds * 1000, displayTime: 0, objectName: selectedInfo.name, role: selectedInfo.role,
      lens: selectedInfo.lens, initialTransform };
    setRecording(true);
  };
  const addObject = async (role) => {
    const old = new Set(objects.map((object) => object.name));
    try {
      const result = await onAdd(role);
      const added = result?.snapshot.objects.find(
        (object) => object.role === role && !old.has(object.name),
      );
      if (added) changeSelection(added.name);
    } catch (error) {
      onError(error);
    }
  };

  if (!box)
    return (
      <div className="whitebox-empty">
        <div className="whitebox-empty-art">
          <Icon name="cube" size={38} />
          <span className="art-axis art-axis-x" />
          <span className="art-axis art-axis-y" />
        </div>
        <div className="eyebrow">VIRTUAL SET</div>
        <h2>搭建你的虚拟片场</h2>
        <p>创建可调整的白膜，用拍摄相机确定构图，再放置人物和道具。</p>
        <button className="button primary" onClick={onCreate} disabled={busy}>
          <Icon name="plus" size={16} />
          创建白膜场景
        </button>
        <span className="quiet">白膜是构图参考，不会替你确认空景</span>
      </div>
    );

  const track = box.snapshot.tracks?.[selectedInfo?.name] || [];
  const hasTracks = Object.values(box.snapshot.tracks || {}).some(
    (keys) => keys.length > 0,
  );
  let pathValid = false;
  try { if (pathDraft) { validateCameraPath(pathDraft); pathValid = true; } } catch { /* An unfinished stroke is not a valid path yet. */ }
  const timelineStart = mode === 'path' && pathDraft ? pathDraft.startFrame : box.snapshot.frameStart;
  const timelineEnd = mode === 'path' && pathDraft ? pathDraft.startFrame + Math.round(pathDraft.durationSeconds * box.snapshot.fps) : box.snapshot.frameEnd;
  let actorIndex = 0,
    propIndex = 0;
  return (
    <div className="whitebox-layout" inert={modelUpdating}>
      <div className="whitebox-toolbar">
        <div className="toolbar-group">
          <button
            className={`tool-button ${mode === 'camera' ? 'active' : ''}`}
            disabled={recording}
            onClick={() => {
              exitPath('camera');
            }}
          >
            <Icon name="camera" size={15} />
            相机视角
          </button>
          <button
            className={`tool-button ${mode === 'overview' ? 'active' : ''}`}
            disabled={recording}
            onClick={() => exitPath('overview')}
          >
            <Icon name="cube" size={15} />
            场景总览
          </button>
          <button className={`tool-button ${mode === 'path' ? 'active' : ''}`} disabled={recording || editingLocked || saving}
            onClick={() => { if (mode !== 'path') enterPath().catch(onError); }}>画轨道</button>
          {mode === 'camera' && (
            <select className="camera-gesture" aria-label="相机左键操作" value={gesture} onChange={(event) => setGesture(event.target.value)}>
              <option value="pan">左键平移</option>
              <option value="rotate">左键转向</option>
              <option value="dolly">左键推拉</option>
            </select>
          )}
        </div>
        <div className="toolbar-spacer" />
        <span className="sync-label">
          <span className={`state-dot ${busy || saving || modelUpdating ? '' : 'state-ok'}`} />
          {busy || saving ? '正在同步' : modelUpdating ? '正在更新白膜预览…' : `白膜 v${box.revision}`}
        </span>
        <button
          className="icon-button small"
          title="采用 Blender 中的外部修改"
          aria-label="采用 Blender 中的外部修改"
          onClick={onAdopt}
          disabled={editingLocked || recording}
        >
          <Icon name="refresh" size={15} />
        </button>
      </div>
      <div className="whitebox-main">
        <div className="whitebox-screen" ref={hostRef}>
          <canvas ref={canvasRef} tabIndex="0" aria-label="白膜三维视图" />
          {mode === 'camera' && (
            <>
              <div
                className="frame-outline"
                style={{
                  aspectRatio: `${box.snapshot.aspect[0]} / ${box.snapshot.aspect[1]}`,
                  '--frame-aspect':
                    box.snapshot.aspect[0] / box.snapshot.aspect[1],
                }}
              />
              <div className="view-badge">
                <span className="red-dot" /> CAMERA VIEW{' '}
                <span>{shot.aspect}</span>
              </div>
            </>
          )}
          {(mode === 'overview' || mode === 'path') && <div className="preview-label">拍摄画面</div>}
          {!modelReady && !viewportError && (
            <div className="viewport-loading">正在载入白膜…</div>
          )}
          {viewportError && (
            <div className="viewport-error" role="alert">
              {viewportError}
            </div>
          )}
          <div className="viewport-hint">
            {mode === 'camera'
              ? `WASD 前后/左右移动 · 左键${gesture === 'pan' ? '平移' : gesture === 'rotate' ? '转向' : '推拉'} · 右键转向 · 滚轮推拉`
              : mode === 'path' ? '左键画线 / 拖控制点 · 右键平移俯视图 · 滚轮缩放'
              : '左键旋转总览 · 右键平移总览 · 拖坐标轴移动对象'}
          </div>
        </div>
        {mode === 'path' ? <CameraPathPanel draft={pathDraft} targets={objects.filter((object) => object.role !== 'camera')}
          onChange={changePath} onTarget={(name) => {
            try { changePath({ targetName: name || undefined, ...(name ? { target: targetPosition(name) } : {}) }); }
            catch (error) { setPathError(error.message); }
          }} drawing={pathDrawing} previewing={pathPreviewing} previewActive={pathPreviewActive} valid={pathValid} error={pathError} dirty={pathDirty}
          locked={editingLocked || modelUpdating || saving} onRedraw={() => { changePath({ points: [pathDraft.points[0]] }); setPathDrawing(true); }}
          canUndo={pathUndoCount > 0} onUndo={() => {
            const previous = pathUndoRef.current.pop(); if (!previous) return;
            stopPathPreview(); pathKeysRef.current = null; setPathDraft(previous); setPathDrawing(previous.points.length < 2);
            setPathUndoCount(pathUndoRef.current.length); setPathDirty(true); setPathError('');
          }} onPreview={previewPath} onStop={stopPathPreview} onSave={savePath} onExit={() => exitPath()} /> : <div className="scene-controls">
          <div className="control-heading">
            <span>场景对象</span>
            <span>{objects.length}</span>
          </div>
          <div className="object-list">
            {objects.map((object) => {
              const n =
                object.role === 'actor'
                  ? actorIndex++
                  : object.role === 'prop'
                    ? propIndex++
                    : 0;
              return (
                <button
                  key={object.name}
                  className={`object-row ${selectedInfo?.name === object.name ? 'selected' : ''}`}
                  disabled={recording}
                  onClick={() => changeSelection(object.name)}
                >
                  <Icon
                    name={
                      object.role === 'camera'
                        ? 'camera'
                        : object.role === 'actor'
                          ? 'person'
                          : 'cube'
                    }
                    size={15}
                  />
                  <span>{labelFor(object, n)}</span>
                  <span className="object-indicator" />
                </button>
              );
            })}
          </div>
          <div className="add-object-row">
            <button onClick={() => addObject('actor')} disabled={editingLocked || recording}>
              <Icon name="plus" size={13} />
              人物
            </button>
            <button onClick={() => addObject('prop')} disabled={editingLocked || recording}>
              <Icon name="plus" size={13} />
              道具
            </button>
          </div>
          <div className="control-divider" />
          <div className="control-heading">
            <span>
              {selectedInfo?.role === 'camera' ? '相机参数' : '对象参数'}
            </span>
          </div>
          {mode === 'overview' && (
            <div className="transform-modes">
              {[
                ['translate', '移动'],
                ['rotate', '旋转'],
                ['scale', '缩放'],
              ].map(([id, label]) => (
                <button
                  key={id}
                  className={tool === id ? 'active' : ''}
                  onClick={() => setTool(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          <label className="field-label">位置</label>
          <fieldset className="recording-parameters" disabled={editingLocked || recording || Boolean(recordingDraft)}>
          <div className="vector-row">
            {['X', 'Y', 'Z'].map((axis, i) => (
              <label key={`${selectedInfo?.name}-${axis}`}>
                <span>{axis}</span>
                <NumericInput
                  label={`位置 ${axis}`}
                  value={transform?.position[i]}
                  onCommit={(value) => {
                    setNumeric('position', i, value);
                    saveNumeric();
                  }}
                />
              </label>
            ))}
          </div>
          {selectedInfo?.role === 'camera' && (
            <label className="lens-field">
              <span>焦距（全段）</span>
              <span>
                <NumericInput
                  label="全段焦距"
                  min={1}
                  max={1000}
                  value={transform?.lens}
                  onCommit={saveLens}
                />
                <small>mm</small>
              </span>
            </label>
          )}
          </fieldset>
          <div className="control-divider" />
          <div className="control-heading">
            <span>生成参考</span>
          </div>
          <p className="control-help">
            在当前帧导出白膜构图，作为后续生图参考。
          </p>
          <button
            className="button secondary full"
            onClick={() => onCapture(frame, false)}
            disabled={editingLocked || recording || Boolean(recordingDraft)}
          >
            导出空景参考
          </button>
          <button
            className="button ghost full"
            onClick={() => onCapture(frame, true)}
            disabled={editingLocked || recording || Boolean(recordingDraft)}
          >
            导出人物站位参考
          </button>
        </div>}
      </div>
      <div className="timeline">
        <div className="timeline-top">
          <div>
            <span className="eyebrow">CAMERA MOTION</span>
            <strong>运镜时间线</strong>
          </div>
          {mode !== 'path' && <div className="timeline-actions">
            <select
              aria-label="关键帧插值"
              disabled={recording}
              value={interpolation}
              onChange={(event) => setInterpolation(event.target.value)}
            >
              <option value="smooth">平滑</option>
              <option value="linear">匀速</option>
              <option value="hold">停顿</option>
            </select>
            <button
              className="button secondary compact"
              onClick={addKeyframe}
              disabled={editingLocked || recording || Boolean(recordingDraft)}
            >
              <Icon name="plus" size={14} />
              {track.length ? '记录关键帧' : '创建运镜'}
            </button>
            <button
              className="button ghost compact"
              onClick={removeKeyframe}
              disabled={editingLocked || recording || Boolean(recordingDraft) || !track.some((key) => key.frame === frame)}
            >
              删除当前关键帧
            </button>
          </div>}
        </div>
        {mode !== 'path' && <div className="motion-recording-controls">
          <select aria-label="录制时长" value={recordSeconds} disabled={recording || editingLocked} onChange={(event) => setRecordSeconds(Number(event.target.value))}>
            <option value={5}>5 秒</option>
            <option value={10}>10 秒</option>
            <option value={15}>15 秒</option>
          </select>
          {recording ? (
            <>
              <button className="button primary compact" onClick={() => finishRecording(false)}>停止并保存</button>
              <button className="button ghost compact" onClick={() => finishRecording(true)}>取消录制</button>
              <span role="status">正在录制 · {((frame - (recordingRef.current?.startFrame ?? frame)) / box.snapshot.fps).toFixed(1)} / {recordSeconds} 秒</span>
            </>
          ) : recordingDraft ? (
            <>
              <button className="button secondary compact" disabled={editingLocked} onClick={() => saveRecording(recordingDraft)}>保存录制</button>
              <button className="button ghost compact" disabled={editingLocked} onClick={() => { setRecordingDraft(null); setFrame(recordingDraft.startFrame); }}>放弃本段</button>
              <span role="status">{busy || saving ? '正在保存运镜…' : '录制尚未保存，可重试保存。'}</span>
            </>
          ) : (
            <>
              <button className="button primary compact" disabled={editingLocked} onClick={startRecording}>开始录制{selectedInfo?.role === 'camera' ? '运镜' : '对象移动'}</button>
              <span>从第 {frame} 帧开始；按实际动作记录，结束后保存并可回放。</span>
            </>
          )}
        </div>}
        <div className="timeline-track">
          <button
            className="play-button"
            aria-label={mode === 'path' ? pathPreviewing ? '暂停轨道预览' : '播放轨道预览' : playing ? '暂停运镜' : '播放运镜'}
            onClick={() => {
              if (mode !== 'path') setPlaying(!playing);
              else if (pathPreviewing) { pathClockRef.current = null; setPathPreviewing(false); }
              else previewPath(pathPreviewActive && frame < timelineEnd ? frame : undefined);
            }}
            disabled={(mode === 'path' ? !pathValid : !hasTracks) || editingLocked || recording || Boolean(recordingDraft)}
          >
            {<Icon name={(mode === 'path' ? pathPreviewing : playing) ? 'pause' : 'play'} size={15} />}
          </button>
          <span className="frame-count">{String(frame).padStart(3, '0')}</span>
          <div className="slider-wrap">
            <input
              aria-label="时间帧"
              disabled={recording || editingLocked || Boolean(recordingDraft)}
              type="range"
              min={timelineStart}
              max={timelineEnd}
              value={frame}
              onChange={(event) => {
                setPlaying(false);
                if (mode === 'path') scrubPath(Number(event.target.value));
                else setFrame(Number(event.target.value));
              }}
            />
            <div className="keyframe-lane">
              {(mode === 'path' ? [] : track).map((key) => (
                <span
                  key={key.frame}
                  className="keyframe-mark"
                  style={{
                    left: `${((key.frame - box.snapshot.frameStart) / (box.snapshot.frameEnd - box.snapshot.frameStart)) * 100}%`,
                  }}
                  title={`第 ${key.frame} 帧`}
                />
              ))}
            </div>
          </div>
          <span className="frame-total">
            {timelineEnd} 帧 · {box.snapshot.fps} fps
          </span>
        </div>
        <div className="timeline-foot">
          {mode === 'path' ? '轨道草稿 · 拖动时间线检查构图，点击“保存轨道”后应用' : track.length
            ? `${labelFor(selectedInfo, 0)} · ${track.length} 个关键帧`
            : '先调整机位，再创建运镜；可选择人物或道具记录它们的移动。'}
        </div>
      </div>
    </div>
  );
}

import * as THREE from 'three';
import { pageOrbit } from './orbit.js';
import { SparkRenderer, SplatMesh } from '@sparkjsdev/spark';
import { loadSomaMesh } from './soma-mesh.js';

// Serialized transforms are ROW major and act on COLUMN vectors.
export function matrixFromRows(rows) {
  return new THREE.Matrix4().set(...rows.flat());
}

const OPTICAL_FROM_GL = new THREE.Matrix4().makeScale(1, -1, -1);
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const COLORS = { body: 0xffa347, camera: 0xf276d8, path: 0x55d5e4 };

function cylinderMatrix(from, to, radius, result = new THREE.Matrix4()) {
  const a = new THREE.Vector3().fromArray(from);
  const b = new THREE.Vector3().fromArray(to);
  const delta = b.clone().sub(a);
  const length = delta.length();
  const orientation = length > 1e-9
    ? new THREE.Quaternion().setFromUnitVectors(Y_AXIS, delta.multiplyScalar(1 / length))
    : new THREE.Quaternion();
  return result.compose(a.add(b).multiplyScalar(0.5), orientation,
    new THREE.Vector3(radius, Math.max(length, 1e-8), radius));
}

/**
 * Browser-only, perspective orbit inspection of the original Gaussian scene.
 * The exact calibrated fisheye replay lives in the separate saved-frame panel.
 * Raw world joints and camera transforms are never blended or re-anchored.
 */
export async function createReplayScene(container, { segments, skeleton, onProgress = () => {}, presentation = 'original' }) {
  if (!segments?.length || !skeleton?.parents?.length) {
    throw new Error('The replay needs world poses and the SOMA skeleton.');
  }
  const human = await loadSomaMesh();
  let bodyMode = 'mesh';
  let bodyVisible = true;
  let disposed = false;
  let inViewport = true;
  let splats;
  let spark;
  let selectedFrame = { segment: 0, localFrame: 0 };
  let renderedFrames = 0;
  let updating = false;
  let renderError = null;
  let sceneDirty = true;
  let frameDirty = true;
  let poseInitialized = false;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x101820);
  scene.add(human.mesh);
  const fillLight = new THREE.HemisphereLight(0xfff5e8, 0x536174, 1.7);
  scene.add(fillLight);
  const keyLight = new THREE.DirectionalLight(0xffffff, 2.0);
  keyLight.position.set(4, 7, 4);
  scene.add(keyLight);
  const rimLight = new THREE.DirectionalLight(0xdbeeff, 0);
  rimLight.position.set(-3, 4, -2);
  scene.add(rimLight);
  const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.domElement.className = 'scene-canvas';
  renderer.domElement.style.cssText = 'display:block;width:100%;height:100%;';
  renderer.domElement.setAttribute('aria-label', '3D scene and human motion');
  renderer.domElement.setAttribute('role', 'img');
  container.appendChild(renderer.domElement);

  const camera = new THREE.PerspectiveCamera(65, 1, 0.03, 100);
  camera.up.set(0, 1, 0);
  const controls = pageOrbit(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = 0.25;
  controls.maxDistance = 22;
  controls.maxPolarAngle = Math.PI * 0.94;
  controls.zoomSpeed = 0.8;

  // Aim at the full walk+sit root mean from inside the original room.
  const defaultTarget = new THREE.Vector3();
  let rootCount = 0;
  segments.forEach((segment) => segment.joints_scene.forEach((joints) => {
    defaultTarget.add(new THREE.Vector3().fromArray(joints[skeleton.root_index ?? 0]));
    rootCount += 1;
  }));
  defaultTarget.divideScalar(rootCount);
  defaultTarget.y = 0.95;
  const defaultPosition = defaultTarget.clone().add(new THREE.Vector3(2.6, 0.65, -0.4));
  const refinedTarget = defaultTarget.clone();
  refinedTarget.y = 1.02;
  const refinedPosition = refinedTarget.clone().add(new THREE.Vector3(2.65, 0.65, -0.25));

  const cylinder = new THREE.CylinderGeometry(1, 1, 1, 7, 1);
  const sphere = new THREE.SphereGeometry(1, 8, 6);
  const material = (color) => new THREE.MeshBasicMaterial({ color, depthTest: true, depthWrite: true });
  const bodyMaterial = material(COLORS.body);
  const cameraMaterial = material(COLORS.camera);
  const pathMaterial = material(COLORS.path);
  const body = new THREE.Group();
  const boneEdges = skeleton.parents.flatMap((parent, child) => parent < 0 ? [] : [[parent, child]]);
  const bones = new THREE.InstancedMesh(cylinder, bodyMaterial, boneEdges.length);
  const joints = new THREE.InstancedMesh(sphere, bodyMaterial, skeleton.parents.length);
  bones.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  joints.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  bones.frustumCulled = false;
  joints.frustumCulled = false;
  body.add(bones, joints);
  bones.renderOrder = 2;
  joints.renderOrder = 2;
  body.visible = false;
  scene.add(body);

  // A sensor glyph and forward arrow, deliberately not a pinhole FOV frustum.
  // The glyph uses GL local axes; the saved optical-to-GL basis is applied once.
  const cameraGlyph = new THREE.Group();
  cameraGlyph.matrixAutoUpdate = false;
  const sensor = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.055, 0.035), cameraMaterial);
  const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.035, 12), cameraMaterial);
  lens.rotation.x = Math.PI / 2;
  lens.position.z = -0.03;
  const forward = new THREE.Mesh(cylinder, cameraMaterial);
  forward.matrixAutoUpdate = false;
  forward.matrix.copy(cylinderMatrix([0, 0, -0.045], [0, 0, -0.33], 0.004));
  const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.023, 0.065, 8), cameraMaterial);
  arrow.rotation.x = -Math.PI / 2;
  arrow.position.z = -0.34;
  cameraGlyph.add(sensor, lens, forward, arrow);
  scene.add(cameraGlyph);

  const cameraPositions = [];
  const frameToPathCount = [];
  segments.forEach((segment, segmentIndex) => {
    frameToPathCount[segmentIndex] = [];
    segment.camera_to_world_optical.forEach((pose, frameIndex) => {
      // Adjacent segments retain their shared endpoint; keep only one path vertex.
      if (segmentIndex === 0 || frameIndex > 0) {
        cameraPositions.push([pose[0][3], pose[1][3], pose[2][3]]);
      }
      frameToPathCount[segmentIndex][frameIndex] = Math.max(0, cameraPositions.length - 1);
    });
  });
  const path = new THREE.InstancedMesh(cylinder, pathMaterial, Math.max(1, cameraPositions.length - 1));
  path.frustumCulled = false;
  for (let i = 1; i < cameraPositions.length; i += 1) {
    path.setMatrixAt(i - 1, cylinderMatrix(cameraPositions[i - 1], cameraPositions[i], 0.006));
  }
  path.instanceMatrix.needsUpdate = true;
  path.count = 0;
  scene.add(path);

  const resize = () => {
    if (disposed) return;
    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    sceneDirty = true;
    frameDirty = true;
  };
  const setView = (position, target) => {
    // Flush the previous drag's damping before setting an exact observer pose.
    const damping = controls.enableDamping;
    controls.enableDamping = false;
    controls.update();
    camera.position.fromArray(position);
    controls.target.fromArray(target);
    camera.lookAt(controls.target);
    controls.update();
    controls.enableDamping = damping;
    frameDirty = true;
  };
  const resetView = () => {
    const refined = presentation !== 'original';
    setView((refined ? refinedPosition : defaultPosition).toArray(), (refined ? refinedTarget : defaultTarget).toArray());
    controls.saveState();
  };
  const setPresentation = (value) => {
    presentation = ['refined', 'showcase'].includes(value) ? value : 'original';
    const refined = presentation !== 'original';
    const showcase = presentation === 'showcase';
    human.mesh.material.color.setHex(showcase ? 0x4f8fd9 : refined ? 0xadc9d1 : 0xd7c8b5);
    human.mesh.material.roughness = refined ? 0.68 : 0.9;
    fillLight.color.setHex(refined ? 0xf4f7ff : 0xfff5e8);
    fillLight.groundColor.setHex(refined ? 0x526171 : 0x536174);
    fillLight.intensity = refined ? 1.3 : 1.7;
    keyLight.intensity = refined ? 2.4 : 2.0;
    rimLight.intensity = refined ? 1.2 : 0;
    bodyMaterial.color.setHex(showcase ? 0x9cc8ff : refined ? 0xf2b66c : COLORS.body);
    cameraMaterial.color.setHex(showcase ? 0x7d6cf2 : refined ? 0xb99af5 : COLORS.camera);
    pathMaterial.color.setHex(showcase ? 0x5fd3bd : refined ? 0x7ebac7 : COLORS.path);
    // Only the display glyph is scaled; its saved camera transform stays exact.
    sensor.scale.setScalar(refined ? 0.8 : 1);
    lens.scale.setScalar(refined ? 0.8 : 1);
    arrow.scale.setScalar(refined ? 0.8 : 1);
    forward.matrix.copy(cylinderMatrix([0, 0, -0.045], [0, 0, -0.33], refined ? 0.003 : 0.004));
    for (let i = 1; i < cameraPositions.length; i += 1) {
      path.setMatrixAt(i - 1, cylinderMatrix(cameraPositions[i - 1], cameraPositions[i], refined ? 0.0045 : 0.006));
    }
    path.instanceMatrix.needsUpdate = true;
    frameDirty = true;
  };
  const setFrame = (segmentIndex, localFrame) => {
    const segment = segments[segmentIndex];
    if (!segment || !Number.isInteger(localFrame) || !segment.joints_scene[localFrame]) {
      throw new RangeError(`Replay frame outside the bundle: ${segmentIndex}/${localFrame}`);
    }
    if (poseInitialized && selectedFrame.segment === segmentIndex && selectedFrame.localFrame === localFrame) return;
    const points = segment.joints_scene[localFrame];
    human.setPose(segment.joint_poses_scene[localFrame]);
    boneEdges.forEach(([parent, child], index) => {
      bones.setMatrixAt(index, cylinderMatrix(points[parent], points[child], 0.009));
    });
    const transform = new THREE.Matrix4();
    points.forEach((point, index) => {
      transform.makeScale(0.016, 0.016, 0.016);
      transform.setPosition(...point);
      joints.setMatrixAt(index, transform);
    });
    bones.instanceMatrix.needsUpdate = true;
    joints.instanceMatrix.needsUpdate = true;
    cameraGlyph.matrix.copy(matrixFromRows(segment.camera_to_world_optical[localFrame]))
      .multiply(OPTICAL_FROM_GL);
    cameraGlyph.matrixWorldNeedsUpdate = true;
    path.count = frameToPathCount[segmentIndex][localFrame];
    selectedFrame = { segment: segmentIndex, localFrame };
    poseInitialized = true;
    frameDirty = true;
  };
  const visibilityTargets = { body, skeleton: body, camera: cameraGlyph, path, trajectory: path };
  const updateBodyVisibility = () => {
    human.mesh.visible = bodyVisible && bodyMode !== 'skeleton';
    body.visible = bodyVisible && bodyMode !== 'mesh';
    // Both overlays bones through the body surface. The opaque human still
    // supplies depth for GS compositing. All original joint coordinates remain.
    bodyMaterial.depthTest = bodyMode !== 'both';
    frameDirty = true;
  };
  const setBodyMode = (mode) => {
    if (!['mesh', 'skeleton', 'both'].includes(mode)) throw new Error(`Unknown body mode: ${mode}`);
    bodyMode = mode;
    updateBodyVisibility();
  };
  const setVisibility = (kind, visible) => {
    if (kind === 'body' || kind === 'skeleton') {
      bodyVisible = Boolean(visible);
      updateBodyVisibility();
      return;
    }
    const target = kind === 'scene' ? splats : visibilityTargets[kind];
    if (!target || target.visible === Boolean(visible)) return;
    target.visible = Boolean(visible);
    frameDirty = true;
    if (kind === 'scene') sceneDirty = true;
  };
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(container);
  const intersectionObserver = new IntersectionObserver(([entry]) => {
    inViewport = entry.isIntersecting;
    if (inViewport) frameDirty = true;
  });
  intersectionObserver.observe(container);
  const visibilityChanged = () => { if (!document.hidden) frameDirty = true; };
  document.addEventListener('visibilitychange', visibilityChanged);
  const contextLost = (event) => {
    event.preventDefault();
    renderer.setAnimationLoop(null);
    renderError = '3D graphics context was lost.';
    onProgress({ phase: 'error', message: '3D graphics context was lost. Reload to restore the scene.' });
  };
  renderer.domElement.addEventListener('webglcontextlost', contextLost);

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    renderer.setAnimationLoop(null);
    resizeObserver.disconnect();
    intersectionObserver.disconnect();
    document.removeEventListener('visibilitychange', visibilityChanged);
    renderer.domElement.removeEventListener('webglcontextlost', contextLost);
    controls.dispose();
    const geometries = new Set();
    const materials = new Set();
    [body, cameraGlyph, path, human.mesh].forEach((object) => object.traverse((child) => {
      if (child.geometry) geometries.add(child.geometry);
      if (child.material) materials.add(child.material);
    }));
    geometries.forEach((geometry) => geometry.dispose());
    materials.forEach((m) => m.dispose());
    splats?.dispose();
    spark?.dispose();
    renderer.dispose();
    renderer.domElement.remove();
  };

  try {
    resize();
    setPresentation(presentation);
    resetView();
    setFrame(0, 0);
    // Opaque body geometry writes depth first. Spark's transparent splats then
    // blend against that depth, so foreground scene splats occlude the body.
    spark = new SparkRenderer({ renderer, autoUpdate: false, depthTest: true, depthWrite: false });
    scene.add(spark);
    onProgress({ phase: 'loading', loaded: 0, total: 18901088, progress: 0 });
    splats = new SplatMesh({
      url: new URL("../assets/room.splat", import.meta.url).href,
      raycastable: false,
      onProgress: (event) => onProgress({
        phase: event.loaded === event.total ? 'decoding' : 'loading',
        loaded: event.loaded,
        total: event.total || 18901088,
        progress: event.loaded / (event.total || 18901088),
      }),
    });
    // Source coordinates already match the body and camera. Identity is essential.
    splats.matrixAutoUpdate = false;
    splats.matrix.identity();
    scene.add(splats);
    await splats.initialized;
    await spark.update({ scene, camera });
    renderer.render(scene, camera);
    renderedFrames += 1;
    sceneDirty = false;
    frameDirty = false;
    const preparedPosition = camera.position.clone();
    const preparedRotation = camera.quaternion.clone();
    const reportRenderError = (error) => {
      if (disposed) return;
      renderError = error.message || String(error);
      renderer.setAnimationLoop(null);
      onProgress({ phase: 'error', message: renderError });
    };
    // Own the async update so failures can reach the UI, and serialize GPU work.
    renderer.setAnimationLoop(() => {
      if (disposed || !inViewport || document.hidden || updating || renderError) return;
      controls.update();
      const observerChanged = preparedPosition.distanceToSquared(camera.position) > 1e-10
        || 1 - Math.abs(preparedRotation.dot(camera.quaternion)) > 1e-12;
      if (!sceneDirty && !observerChanged) {
        if (!frameDirty) return;
        // The Gaussians are static. Body playback alone needs no splat re-sort.
        try {
          renderer.render(scene, camera);
          renderedFrames += 1;
          frameDirty = false;
        } catch (error) { reportRenderError(error); }
        return;
      }
      sceneDirty = false;
      preparedPosition.copy(camera.position);
      preparedRotation.copy(camera.quaternion);
      updating = true;
      spark.update({ scene, camera }).then(() => {
        if (!disposed) {
          renderer.render(scene, camera);
          renderedFrames += 1;
          frameDirty = false;
        }
      }).catch(reportRenderError).finally(() => { updating = false; });
    });
    onProgress({ phase: 'ready', progress: 1, splats: splats.numSplats });
    const getState = () => ({
      ...selectedFrame,
      renderedFrames,
      numSplats: splats.numSplats,
      cameraPosition: camera.position.toArray(),
      orbitTarget: controls.target.toArray(),
      cameraGlyphMatrix: cameraGlyph.matrix.toArray(),
      pathSegments: path.count,
      sceneMatrix: splats.matrix.toArray(),
      error: renderError,
      bodyMode,
      bodyVisible,
      presentation,
      displayColors: { human: human.mesh.material.color.getHex(), camera: cameraMaterial.color.getHex(), path: pathMaterial.color.getHex() },
      layerVisibility: { body: bodyVisible, camera: cameraGlyph.visible, path: path.visible, scene: splats.visible },
      skeletonVisible: body.visible,
      soma: human.getState(),
      inViewport, updating, frameDirty, sceneDirty,
    });
    const projectHeadCamera = () => {
      const point = new THREE.Vector3().setFromMatrixPosition(cameraGlyph.matrix).project(camera);
      return { x: (point.x + 1) / 2, y: (1 - point.y) / 2,
        visible: point.z >= -1 && point.z <= 1 && Math.abs(point.x) <= 1 && Math.abs(point.y) <= 1 };
    };
    return { setFrame, setView, resetView, setVisibility, setBodyMode, setPresentation, resize, dispose, getState, projectHeadCamera, canvas: renderer.domElement };
  } catch (error) {
    dispose();
    throw error;
  }
}

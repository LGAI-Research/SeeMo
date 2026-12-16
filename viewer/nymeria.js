import * as THREE from 'three';
import { pageOrbit } from './orbit.js';
import { loadSomaMesh } from './soma-mesh.js';

const frames = 97;
const fps = 20;
const joints = [0,1,2,3,4,5,6,10,11,12,13,16,17,18,19,22,23,24,25,26,27,28,29];
const byId = id => document.getElementById(id);
const player = byId('recording');
const slider = byId('motion-frame');
const play = byId('motion-play');
const hint = byId('motion-hint');

async function resource(file) {
  const response = await fetch('assets/nymeria/' + file);
  if (!response.ok) throw new Error(file + ' failed to load');
  return response;
}

async function readFloats(file, expected) {
  const values = new Float32Array(await (await resource(file)).arrayBuffer());
  if (expected && values.length !== expected) throw new Error('Wrong length for ' + file);
  return values;
}

function poseAt(buffer, frame) {
  const pose = [];
  joints.forEach((index, joint) => {
    const start = (frame * joints.length + joint) * 16;
    pose[index] = [0,4,8,12].map(offset => buffer.subarray(start + offset, start + offset + 4));
  });
  return pose;
}

function pointCloud(values) {
  const data = new THREE.InterleavedBuffer(values, 6);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.InterleavedBufferAttribute(data, 3, 0));
  geometry.setAttribute('color', new THREE.InterleavedBufferAttribute(data, 3, 3));
  // Fade points between the viewer and the subject when orbiting through walls.
  const material = new THREE.PointsMaterial({
    vertexColors: true, size: 0.024, transparent: true, opacity: 0.72, depthWrite: false
  });
  const focus = {value: 0};
  material.onBeforeCompile = shader => {
    shader.uniforms.focus = focus;
    shader.vertexShader = 'uniform float focus;\n' + shader.vertexShader.replace(
      'gl_PointSize = size;',
      'gl_PointSize = size * smoothstep(0.45*focus, 0.95*focus, -mvPosition.z);'
    );
  };
  const cloud = new THREE.Points(geometry, material);
  cloud.onBeforeRender = (_, scene, camera) => { focus.value = camera.position.distanceTo(cloud.userData.target); };
  return cloud;
}

function cameraDisplay() {
  const group = new THREE.Group();
  group.matrixAutoUpdate = false;
  const surface = document.createElement('canvas');
  surface.width = surface.height = 640;
  const context = surface.getContext('2d');
  const texture = new THREE.CanvasTexture(surface);
  texture.colorSpace = THREE.SRGBColorSpace;
  const half = 0.24;
  const depth = 0.52;
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(half * 2, half * 2),
    new THREE.MeshBasicMaterial({map: texture, side: THREE.DoubleSide}));
  // The saved optical basis has +Y down and +Z forward.
  plane.rotation.x = Math.PI;
  plane.position.z = depth;
  group.add(plane);
  const rays = [];
  const corners = [[-half,-half], [half,-half], [half,half], [-half,half]];
  corners.forEach(([x,y], i) => {
    rays.push(0,0,0, x,y,depth, x,y,depth, ...corners[(i+1)%4],depth);
  });
  const lines = new THREE.BufferGeometry();
  lines.setAttribute('position', new THREE.Float32BufferAttribute(rays, 3));
  group.add(new THREE.LineSegments(lines, new THREE.LineBasicMaterial({color: 0x138378})));
  function updateImage() {
    if (player.readyState < 2) return;
    context.drawImage(player, 0, 0, surface.width, surface.height);
    texture.needsUpdate = true;
  }
  return {group, updateImage};
}

// Draw the recorded joints through the surface so close matches stay legible.
// Both inputs already share a world frame. Never align one body to the other.
function referenceSkeleton(parents) {
  const group = new THREE.Group();
  const material = new THREE.MeshBasicMaterial({
    color: 0xf67419, depthTest: false, depthWrite: false, transparent: true
  });
  const nodes = new THREE.InstancedMesh(new THREE.SphereGeometry(.023, 10, 8), material, joints.length);
  const links = new THREE.InstancedMesh(new THREE.CylinderGeometry(.012, .012, 1, 8), material, joints.length - 1);
  for (const obj of [links, nodes]) {
    obj.frustumCulled = false;
    obj.renderOrder = 3;
    group.add(obj);
  }
  const up = new THREE.Vector3(0, 1, 0);
  const transform = new THREE.Object3D();
  const delta = new THREE.Vector3();
  const points = joints.map(() => new THREE.Vector3());
  function update(poses, frame) {
    joints.forEach((id, i) => {
      const k = (frame * joints.length + i) * 16;
      const p = points[i].set(poses[k+3], poses[k+7], poses[k+11]);
      nodes.setMatrixAt(i, transform.matrix.makeTranslation(p.x,p.y,p.z));
      if (!i) return;
      const parent = points[joints.indexOf(parents[id])];
      delta.subVectors(p, parent);
      transform.position.lerpVectors(parent, p, .5);
      transform.scale.set(1, delta.length(), 1);
      transform.quaternion.setFromUnitVectors(up, delta.normalize());
      transform.updateMatrix();
      links.setMatrixAt(i - 1, transform.matrix);
    });
    links.instanceMatrix.needsUpdate = nodes.instanceMatrix.needsUpdate = true;
  }
  return {group, update};
}

const views = {
  kitchen: [[-.65,1.05,.84], [-2.45,2.18,-2.25]],
  boxing: [[.1,1.04,.16], [-2.75,1.98,-1.78]],
  hall: [[-.25,1.04,.72], [-2.95,2.20,-2.10]],
  office: [[-.1,1.08,.28], [-3.15,1.96,-1.3]],
  living: [[.05,1,.76], [-3.1,2.10,-1.2]],
  cards: [[-.12,.72,.18], [-2.55,1.62,-.83]],
  laundry: [[.0,1.00,.22], [-3.1,2.15,-1.54]],
  raises: [[.1,1.05,.06], [-1.42,1.84,-3.53]],
  handoff: [[.12,1.03,-.32], [-4.64,2.54,1.04]],
  drink: [[-.14,.97,.18], [2.64,1.67,-1.48]],
  faucet: [[-.06,.99,.18], [-2.88,2.18,-1.48]],
  exercise: [[-.12,1.02,-.13], [2.8,2.21,-2.12]]
};

async function setup() {
  const container = byId('motion-scene');
  const [human, skeleton] = await Promise.all([
    loadSomaMesh(), fetch('assets/skeleton.json').then(res => res.json())
  ]);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xffffff);
  const renderer = new THREE.WebGLRenderer({antialias:true});

  container.append(renderer.domElement);
  const observer = new THREE.PerspectiveCamera(42, 1, 0.02, 60);
  const orbit = pageOrbit(observer, renderer.domElement);
  orbit.minDistance = 0.45;
  orbit.maxDistance = 10;
  const key = new THREE.DirectionalLight(0xfff5e8, 2.3);
  key.position.set(-2, 5, -3);
  const grid = new THREE.GridHelper(8, 32, 0xd3d8e4, 0xeff1f6);
  const display = cameraDisplay();
  // Composite the body and screen after the scan, so foreground wall points
  // never obscure the pose while orbiting outside the captured room.
  human.mesh.material.transparent = true;
  human.mesh.renderOrder = 1;
  display.group.children.forEach(part => {
    part.material.transparent = true;
    part.renderOrder = 2;
  });
  const gt = referenceSkeleton(skeleton.parents);
  scene.add(grid, human.mesh, gt.group, display.group, new THREE.HemisphereLight(0xffffff, 0x8494a5, 1.65), key);
  const render = () => renderer.render(scene, observer);
  const resize = new ResizeObserver(() => {
    const {clientWidth,clientHeight} = container;
    if (!clientWidth || !clientHeight) return;
    // Supersample standard screens while bounding GPU use on high-DPI displays.
    const ratio = Math.min(Math.max(1.5, devicePixelRatio), 2.5,
      Math.sqrt(4800000 / (clientWidth * clientHeight)));
    renderer.setSize(Math.round(clientWidth*ratio), Math.round(clientHeight*ratio), false);
    observer.aspect = clientWidth / clientHeight;
    // Keep the full body in view on narrow phones in expanded mode.
    observer.fov = 2 * THREE.MathUtils.radToDeg(Math.atan(Math.tan(THREE.MathUtils.degToRad(21)) * Math.max(1, .94 / observer.aspect)));
    observer.updateProjectionMatrix();
    render();
  });
  resize.observe(container);
  orbit.addEventListener('change', render);
  byId('motion-reset').onclick = () => orbit.reset();

  const choices = [...document.querySelectorAll('[data-scene]')];
  const selector = byId('scene-select');
  const loading = byId('scene-loading');
  const pickers = [...choices, selector, byId('scene-prev'), byId('scene-next')];
  const controls = [...choices, selector, ...document.querySelectorAll('#interactive button:not(#expand), #motion-frame')];
  choices.forEach((el, index) => {
    selector.add(new Option((index + 1) + ' / ' + choices.length + ' · ' + el.textContent, el.dataset.scene));
  });
  const modes = document.querySelectorAll('.pose-picker button');
  let cloud, cameras, predicted, reference, videoURL;
  let frame = 0, mode = 'overlay', ready = false;
  human.mesh.visible = gt.group.visible = display.group.visible = false;
  function draw(index) {
    if (!ready) return;
    frame = Math.min(frames - 1, Math.floor(index + 0.0001));
    human.setPose(poseAt(mode === 'reference' ? reference : predicted, frame));
    human.mesh.material.color.setHex(mode === 'reference' ? 0xff9b34 : 0x3078ed);
    gt.group.visible = mode === 'overlay';
    if (gt.group.visible) gt.update(reference, frame);
    display.group.matrix.fromArray(cameras, frame * 16).transpose();
    display.group.matrixWorldNeedsUpdate = true;
    display.updateImage();
    slider.value = frame;
    byId('motion-time').value = (frame / fps).toFixed(2) + ' s';
    render();
  }
  modes.forEach(button => button.onclick = () => {
    mode = button.id;
    modes.forEach(el => el.setAttribute('aria-pressed', el === button));
    draw(frame);
  });
  byId('motion-cloud').onclick = event => {
    cloud.visible = !cloud.visible;
    event.currentTarget.setAttribute('aria-pressed', cloud.visible);
    render();
  };
  function sync() {
    if (player.paused) return;
    const next = Math.min(frames - 1, Math.floor(player.currentTime * fps + 0.0001));
    if (next !== frame) draw(next);
    requestAnimationFrame(sync);
  }
  if (player.requestVideoFrameCallback) {
    const present = (_, metadata) => {
      draw(metadata.mediaTime * fps);
      player.requestVideoFrameCallback(present);
    };
    player.requestVideoFrameCallback(present);
  }
  play.onclick = async () => {
    if (!player.paused) return player.pause();
    if (frame === frames - 1) player.currentTime = 0;
    await player.play();
  };
  slider.oninput = () => {
    player.pause();
    player.currentTime = Number(slider.value) / fps;
  };
  player.onseeked = () => draw(player.currentTime * fps);
  player.onplay = () => {
    play.textContent = 'Pause';
    if (!player.requestVideoFrameCallback) sync();
  };
  player.onpause = () => { play.textContent = 'Play'; draw(player.currentTime * fps); };

  async function load(name) {
    const prefix = name === 'kitchen' ? '' : name + '/';
    const size = frames * joints.length * 16;
    ready = false;
    player.pause();
    selector.value = name;
    loading.textContent = 'Loading ' + choices[selector.selectedIndex].textContent + '…';
    loading.hidden = false;
    controls.forEach(el => el.disabled = true);
    hint.textContent = 'Loading recording and scan…';
    try {
      const [xyzrgb, poses, ours, truth, video] = await Promise.all([
        readFloats(prefix + 'points.bin?v=3'), readFloats(prefix + 'camera.bin', frames * 16),
        readFloats(prefix + 'ours.bin', size), readFloats(prefix + 'GT.bin', size),
        resource(prefix + (prefix ? 'video.mp4' : 'kitchen.mp4')).then(r => r.blob())
      ]);
      if (!xyzrgb.length || xyzrgb.length % 6) throw new Error('Invalid cloud');
      if (videoURL) URL.revokeObjectURL(videoURL);
      videoURL = URL.createObjectURL(video);
      await new Promise((resolve, reject) => {
        player.onloadeddata = resolve;
        player.onerror = () => reject(new Error('Video decoding failed'));
        player.src = videoURL;
        player.load();
      });
      if (cloud) {
        scene.remove(cloud);
        cloud.geometry.dispose();
        cloud.material.dispose();
      }
      cloud = pointCloud(xyzrgb);
      cloud.visible = byId('motion-cloud').getAttribute('aria-pressed') === 'true';
      cloud.userData.target = orbit.target;
      scene.add(cloud);
      cameras = poses;
      predicted = ours;
      reference = truth;
      orbit.target.fromArray(views[name][0]);
      observer.position.fromArray(views[name][1]);
      orbit.update();
      orbit.saveState();
      choices.forEach(el => el.setAttribute('aria-pressed', el.dataset.scene === name));
      human.mesh.visible = display.group.visible = ready = true;
      draw(0);
      controls.forEach(el => el.disabled = false);
      hint.textContent = 'Drag sideways to orbit. Pinch or hold Shift and scroll to zoom.';
    } catch (error) {
      console.error(error);
      hint.textContent = 'This recording could not load. Select a scene to retry.';
      pickers.forEach(el => el.disabled = false);
    } finally {
      loading.hidden = true;
    }
  }
  choices.forEach(el => el.onclick = () => load(el.dataset.scene));
  selector.onchange = () => load(selector.value);
  const move = step => load(choices[(selector.selectedIndex + choices.length + step) % choices.length].dataset.scene);
  byId('scene-prev').onclick = () => move(-1);
  byId('scene-next').onclick = () => move(1);
  const requested = new URLSearchParams(location.search).get('scene');
  await load(choices.some(el => el.dataset.scene === requested) ? requested : 'kitchen');
}

const lazy = new IntersectionObserver(entries => {
  if (!entries[0].isIntersecting) return;
  lazy.disconnect();
  setup().catch(error => {
    console.error(error);
    hint.textContent = 'The interactive scene needs WebGL 2. You can still play the recording.';
    player.src = 'assets/nymeria/kitchen.mp4';
    player.controls = true;
  });
}, {rootMargin: '240px'});
lazy.observe(byId('reconstruction'));

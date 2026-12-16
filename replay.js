const byId = id => document.getElementById(id);
const video = byId('video');
const play = byId('play');
const seek = byId('seek');
const status = byId('status');
const load = byId('load');
const feeds = [...document.querySelectorAll('#feeds canvas')].map(canvas => canvas.getContext('2d'));
const fps = 20;
const stageLength = 97;
// The 3D room needs assets/room.splat, which is not distributed with this page.
const HAS_ROOM = false;
let scene;
let pending;
let lastFrame = -1;

function draw() {
  if (video.readyState < 2) return;
  const index = Math.min(Number(seek.max), Math.floor(video.currentTime * fps + 0.0001));
  if (index === lastFrame) return;
  lastFrame = index;
  const stage = Math.floor(index / stageLength);
  const width = video.videoWidth / 2;
  feeds.forEach((context, i) => {
    context.drawImage(video, i * width, 0, width, video.videoHeight, 0, 0, 256, 256);
  });
  scene?.setFrame(stage, index % stageLength);
  seek.value = index;
  byId('time').value = (index / fps).toFixed(2) + ' s';
  byId('walk').setAttribute('aria-pressed', stage === 0);
  byId('sit').setAttribute('aria-pressed', stage === 1);
}

function tick() {
  draw();
  if (!video.paused) requestAnimationFrame(tick);
}

function jump(frame) {
  video.pause();
  video.currentTime = frame / fps;
}

function showFallback() {
  scene?.dispose();
  scene = null;
  byId('options').hidden = true;
  load.hidden = true;
  status.textContent = '3D is unavailable. Use Play to compare the two camera views or watch the recorded walk.';
  byId('fallback').hidden = false;
}

async function readJSON(name) {
  const response = await fetch('assets/' + name + '.json');
  if (!response.ok) throw new Error('Missing ' + name);
  return response.json();
}

async function startScene() {
  load.disabled = true;
  load.textContent = 'Loading room…';
  try {
    const [{createReplayScene}, segments, skeleton] = await Promise.all([
      import('./viewer/scene.js?v=2'), readJSON('poses'), readJSON('skeleton')
    ]);
    scene = await createReplayScene(byId('scene'), {
      segments, skeleton, presentation: 'showcase',
      onProgress({phase, progress}) {
        if (phase === 'loading') load.textContent = 'Loading ' + Math.round(progress * 100) + '%';
        if (phase === 'decoding') load.textContent = 'Preparing scene…';
        if (phase === 'error') showFallback();
      }
    });
    load.hidden = true;
    byId('options').hidden = false;
    status.textContent = 'Drag sideways to orbit. Pinch or hold Shift and scroll to zoom. The mint line traces the head camera.';
    lastFrame = -1;
    draw();
    return true;
  } catch (error) {
    console.error(error);
    showFallback();
    return false;
  }
}

function openScene() {
  if (!HAS_ROOM) return Promise.resolve(false);
  pending ??= startScene();
  return pending;
}

if (!HAS_ROOM) {
  load.hidden = true;
  byId('fallback').hidden = false;
}
load.onclick = openScene;
byId('reset').onclick = () => scene.resetView();
byId('mode').onclick = event => {
  const enabled = event.target.getAttribute('aria-pressed') !== 'true';
  scene.setBodyMode(enabled ? 'skeleton' : 'mesh');
  event.target.setAttribute('aria-pressed', enabled);
};

play.onclick = async () => {
  if (!video.paused) return video.pause();
  play.disabled = true;
  await openScene();
  if (video.ended || Number(seek.value) === Number(seek.max)) video.currentTime = 0;
  try {
    await video.play();
  } catch {
    status.textContent = 'Press Play to start the replay.';
  } finally {
    play.disabled = false;
  }
};
byId('walk').onclick = () => { jump(0); openScene(); };
byId('sit').onclick = () => { jump(stageLength); openScene(); };
seek.oninput = () => { jump(Number(seek.value)); openScene(); };
video.onplay = () => { play.textContent = 'Pause'; tick(); };
video.onpause = () => { play.textContent = 'Play'; draw(); };
video.onseeked = draw;
video.onerror = () => {
  status.textContent = 'The camera views could not load. Watch the recorded walk instead.';
  byId('fallback').hidden = false;
};
function ready() {
  for (const button of [play, seek, byId('walk'), byId('sit')]) button.disabled = false;
  draw();
}
video.onloadeddata = ready;

byId('copy').onclick = async event => {
  const citation = byId('citation');
  try {
    await navigator.clipboard.writeText(citation.textContent);
    event.target.textContent = 'Copied';
  } catch {
    window.getSelection().selectAllChildren(citation);
    event.target.textContent = 'Text selected';
  }
};

// Keep the small paired video locally seekable on hosts without HTTP ranges.
async function prepareVideo() {
  try {
    const response = await fetch('assets/views.mp4');
    if (!response.ok) throw new Error('Video request failed');
    video.src = URL.createObjectURL(await response.blob());
    video.load();
  } catch {
    video.onerror();
  }
}
prepareVideo();

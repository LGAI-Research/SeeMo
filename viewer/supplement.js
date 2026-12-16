const group = (prefix, titles, start = 1) =>
  titles.map((title, i) => ['supplement/' + prefix + '-' + (start + i), title]);

const collections = {
  poses: group('reconstruction', ['Slice pizza', 'Prepare peppers', 'Arm circles',
    'Check a phone', 'Measure an object', 'Pour coffee', 'Pick up a towel'], 4),
  baselines: group('reconstruction', ['Hallway', 'Boxing', 'Kitchen']),
  generation: [
    ['nymeria/m2v01', 'Pour coffee'], ['nymeria/m2v04', 'Fold a towel'],
    ['nymeria/m2v13', 'Move a chair'], ['nymeria/m2v14', 'Slice a tomato'],
    ...group('generation', ['Doorway', 'Closet', 'Hallway', 'Living room', 'Window', 'Whiteboard'])
  ],
  rollout: group('rollout', ['Walk and stretch', 'Living room', 'Walk and wave', 'Lounge'])
};

// Keep the labels and playback controls in the enlarged view, including on iOS.
let closeView;
function expandable(panel, button) {
  function close() {
    panel.classList.remove('expanded');
    document.body.classList.remove('view-open');
    button.setAttribute('aria-pressed', 'false');
    button.title = button.getAttribute('aria-label');
    button.focus({preventScroll:true});
    closeView = undefined;
  }
  button.onclick = () => {
    if (panel.classList.contains('expanded')) return close();
    closeView?.();
    closeView = close;
    panel.classList.add('expanded');
    document.body.classList.add('view-open');
    button.setAttribute('aria-pressed','true');
    button.title = 'Exit expanded view (Esc)';
  };
}
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') closeView?.();
});
expandable(document.getElementById('interactive'), document.getElementById('expand'));

const narrow = matchMedia('(max-width: 600px)');
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
for (const reel of document.querySelectorAll('[data-reel]')) {
  const el = selector => reel.querySelector(selector);
  const video = el('video');
  const toggle = el('.toggle');
  const seek = el('input');
  const clips = collections[reel.dataset.reel];
  const responsive = reel.matches('.poses, .baselines');
  let current = 0, paused = false;
  const play = () => video.play().catch(() => {}); // Autoplay can be denied.
  function select(index, start = true) {
    current = (index + clips.length) % clips.length;
    const [base, title] = clips[current];
    el('output').textContent = title + '  ·  ' + (current + 1) + ' / ' + clips.length;
    video.setAttribute('aria-label', reel.getAttribute('aria-label') + ' — ' + title);
    const file = 'assets/' + base + (responsive && narrow.matches ? '-portrait' : '');
    video.poster = file + '.jpg?v=4';
    video.src = file + '.mp4?v=4';
    seek.value = 0;
    el('.clock').textContent = '0:00';
    if (start) { paused = false; play(); }
  }
  function state() {
    toggle.textContent = video.paused ? 'Play' : 'Pause';
    toggle.setAttribute('aria-label', toggle.textContent);
  }
  video.onplay = video.onpause = state;
  video.ontimeupdate = () => {
    if (!video.duration) return;
    seek.value = video.currentTime / video.duration * 1000;
    const seconds = Math.floor(video.currentTime);
    el('.clock').textContent = Math.floor(seconds/60) + ':' + String(seconds%60).padStart(2, '0');
  };
  video.onerror = () => { el('output').textContent = 'Clip unavailable. Choose another example.'; };
  toggle.onclick = video.onclick = () => {
    paused = !video.paused;
    if (paused) video.pause();
    else play();
  };
  seek.oninput = () => {
    if (video.duration) video.currentTime = video.duration * seek.value / 1000;
  };
  el('.prev').onclick = () => select(current - 1);
  el('.next').onclick = () => select(current + 1);
  expandable(reel, el('.enlarge'));
  video.controls = false;
  el('.transport').hidden = false;
  select(0, false);
  if (responsive) narrow.addEventListener('change', () => {
    const time = video.currentTime;
    select(current, !video.paused);
    if (time) video.currentTime = time;
  });
  new IntersectionObserver(([entry]) => {
    if (entry.intersectionRatio < .18) video.pause();
    else if (!paused && !reduce.matches) play();
  }, {threshold: .18}).observe(video);
}

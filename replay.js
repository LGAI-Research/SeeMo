const byId = id => document.getElementById(id);
const recording = byId('flow-recording');
const samples = [...document.querySelectorAll('.flow-samples button')];

samples.forEach((button, index) => {
  button.onclick = () => {
    if (button.getAttribute('aria-pressed') === 'true') return;
    samples.forEach(item => item.setAttribute('aria-pressed', String(item === button)));
    const base = 'assets/supplement/rollout-' + (index + 1);
    recording.setAttribute('aria-label', button.textContent);
    recording.poster = base + '.jpg?v=4';
    recording.src = base + '.mp4?v=4';
    recording.play().catch(() => {}); // Playback can be denied.
  };
});
new IntersectionObserver(([entry]) => {
  if (!entry.isIntersecting) recording.pause();
}).observe(recording);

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

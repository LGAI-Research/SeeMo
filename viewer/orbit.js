import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export function pageOrbit(camera, canvas) {
  const controls = new OrbitControls(camera, canvas);
  canvas.style.touchAction = 'pan-y';
  // Leave the browser's default scroll intact before OrbitControls handles the wheel.
  canvas.addEventListener('wheel', event => {
    if (!event.shiftKey) event.stopImmediatePropagation();
  }, {capture: true, passive: true});
  return controls;
}

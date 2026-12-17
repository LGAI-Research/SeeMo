import * as THREE from 'three';
import { SomaSkin, readSkinArrays } from './soma-skin.js';

export async function loadSomaMesh() {
  const [description, binary] = await Promise.all([
    fetch(new URL('../assets/soma/skin.json', import.meta.url)), fetch(new URL('../assets/soma/skin.bin', import.meta.url)),
  ]);
  if (!description.ok || !binary.ok) throw new Error('SOMA assets are missing. Run python3 scripts/prepare_soma.py.');
  const manifest = await description.json();
  const arrays = readSkinArrays(manifest, await binary.arrayBuffer());
  const skin = new SomaSkin(manifest, arrays);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(skin.positions, 3).setUsage(THREE.DynamicDrawUsage));
  geometry.setIndex(new THREE.BufferAttribute(arrays.faces, 1));
  const material = new THREE.MeshStandardMaterial({
    color: 0xd7c8b5, roughness: 0.9, metalness: 0, depthTest: true, depthWrite: true,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'SOMA standard human surface';
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false; // World-space vertices: identity object transform.
  let updates = 0;
  let elapsedMs = 0;
  const setPose = (savedWorldPoses) => {
    const start = performance.now();
    skin.expand(savedWorldPoses);
    skin.deform();
    geometry.attributes.position.needsUpdate = true;
    geometry.computeVertexNormals();
    updates++;
    elapsedMs = performance.now() - start;
  };
  const getState = () => ({
    vertices: manifest.vertices, triangles: manifest.triangles, controlledJoints: 23,
    influences: manifest.influences_per_vertex, updates, lastUpdateMs: elapsedMs,
    visible: mesh.visible, sourceRevision: manifest.source_revision,
  });
  return { mesh, setPose, getState };
}

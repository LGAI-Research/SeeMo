// Row-major matrices multiplying column vectors, in the saved world frame.
const DTYPES = { '<f4': Float32Array, '<f8': Float64Array, '<u2': Uint16Array, '|u1': Uint8Array };

export function readSkinArrays(manifest, buffer) {
  if (buffer.byteLength !== manifest.byte_length) throw new Error('SOMA skin byte length mismatch');
  const arrays = {};
  for (const [name, spec] of Object.entries(manifest.arrays)) {
    const Type = DTYPES[spec.dtype];
    if (!Type) throw new Error(`Unsupported SOMA array type: ${spec.dtype}`);
    arrays[name] = new Type(buffer, spec.offset, spec.count);
  }
  return arrays;
}

export class SomaSkin {
  constructor(manifest, arrays) {
    this.manifest = manifest;
    this.arrays = arrays;
    this.world = new Float64Array(manifest.joints * 16);
    this.positions = new Float32Array(manifest.vertices * 3);
    this.weights = new Float64Array(arrays.weights.length);
    this.bindLocalPoints = new Float64Array(arrays.indices.length * 3);
    const influences = manifest.influences_per_vertex;
    for (let v = 0; v < manifest.vertices; v++) {
      let sum = 0;
      for (let k = 0; k < influences; k++) sum += arrays.weights[v * influences + k];
      if (!(sum > 0)) throw new Error(`SOMA vertex ${v} has no skin influence`);
      const x = arrays.vertices[v * 3], y = arrays.vertices[v * 3 + 1], z = arrays.vertices[v * 3 + 2];
      for (let k = 0; k < influences; k++) {
        const slot = v * influences + k, m = arrays.indices[slot] * 16;
        if (m >= arrays.inverseBind.length || arrays.weights[slot] < 0) throw new Error('Invalid SOMA skin influence');
        this.weights[slot] = arrays.weights[slot] / sum;
        for (let axis = 0; axis < 3; axis++) {
          const row = m + axis * 4;
          this.bindLocalPoints[slot * 3 + axis] = arrays.inverseBind[row] * x + arrays.inverseBind[row + 1] * y
            + arrays.inverseBind[row + 2] * z + arrays.inverseBind[row + 3];
        }
      }
    }
  }

  expand(savedWorldPoses) {
    const { parents, replay_joint_indices: controls, joints } = this.manifest;
    const local = this.arrays.defaultLocal;
    for (let joint = 0; joint < joints; joint++) {
      const out = joint * 16, controlled = controls[joint];
      if (controlled >= 0) {
        // Preserve the predicted translation and rotation; never substitute FK.
        for (let row = 0; row < 4; row++) for (let col = 0; col < 4; col++) {
          this.world[out + row * 4 + col] = savedWorldPoses[controlled][row][col];
        }
      } else {
        const parent = parents[joint] * 16;
        if (parent < 0) throw new Error('Uncontrolled SOMA root');
        for (let row = 0; row < 4; row++) for (let col = 0; col < 4; col++) {
          let value = 0;
          for (let k = 0; k < 4; k++) value += this.world[parent + row * 4 + k] * local[out + k * 4 + col];
          this.world[out + row * 4 + col] = value;
        }
      }
    }
    return this.world;
  }

  deform(world = this.world) {
    const influences = this.manifest.influences_per_vertex;
    const points = this.bindLocalPoints, indices = this.arrays.indices;
    for (let v = 0; v < this.manifest.vertices; v++) {
      let px = 0, py = 0, pz = 0;
      for (let k = 0; k < influences; k++) {
        const slot = v * influences + k, w = this.weights[slot];
        if (w === 0) continue;
        const b = indices[slot] * 16, p = slot * 3;
        const x = points[p], y = points[p + 1], z = points[p + 2];
        px += w * (world[b] * x + world[b + 1] * y + world[b + 2] * z + world[b + 3]);
        py += w * (world[b + 4] * x + world[b + 5] * y + world[b + 6] * z + world[b + 7]);
        pz += w * (world[b + 8] * x + world[b + 9] * y + world[b + 10] * z + world[b + 11]);
      }
      this.positions[v * 3] = px;
      this.positions[v * 3 + 1] = py;
      this.positions[v * 3 + 2] = pz;
    }
    return this.positions;
  }
}

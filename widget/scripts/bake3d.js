'use strict';
// 3D models into sprites (beta). The keyboard cannot draw a 3D model, so a glTF model (.glb, or .gltf with its data
// inside) is drawn here, on this PC, from a fixed view: its own animation played through, or turned around once. The
// frames become an ordinary sprite sheet, which is then imported like any other sprite. Only the drawn pixels leave this
// script; the model file itself is never sent anywhere or kept.
// Reads: meshes (triangles), node transforms, skins, node animations (linear, step and cubic), base colour and emissive
// colours and textures, alpha masks and blending, double-sided materials. Not read: Draco or meshopt compressed meshes,
// morph targets, files that keep their data in separate .bin or picture files.

const B3D_LIMIT = 50 * 1024 * 1024;
const B3D_MAX_FRAMES = 64;

function b3dParse(buffer) {
  const u8 = new Uint8Array(buffer);
  let json; let bin = null;
  if (u8.length >= 12 && u8[0] === 0x67 && u8[1] === 0x6c && u8[2] === 0x54 && u8[3] === 0x46) {
    const dv = new DataView(buffer);
    if (dv.getUint32(4, true) !== 2) throw new Error('This is an older glTF 1 model. Save it again as glTF 2 (.glb).');
    let at = 12;
    while (at + 8 <= u8.length) {
      const len = dv.getUint32(at, true); const type = dv.getUint32(at + 4, true);
      if (at + 8 + len > u8.length) throw new Error('This model file is damaged.');
      if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(u8.subarray(at + 8, at + 8 + len)));
      else if (type === 0x004e4942 && !bin) bin = u8.subarray(at + 8, at + 8 + len);
      at += 8 + ((len + 3) & ~3);
    }
  } else {
    try { json = JSON.parse(new TextDecoder().decode(u8)); } catch (e) { throw new Error('This is not a glTF model. Choose a .glb file.'); }
  }
  if (!json || !json.asset) throw new Error('This is not a glTF model. Choose a .glb file.');
  const used = [...(json.extensionsRequired || [])];
  if (used.includes('KHR_draco_mesh_compression') || used.includes('EXT_meshopt_compression')) throw new Error('This model is compressed (Draco or meshopt), which cannot be read here. Export it again without compression.');
  const buffers = (json.buffers || []).map((b, i) => {
    if (b.uri == null) { if (i === 0 && bin) return bin; throw new Error('This model file is damaged.'); }
    const m = /^data:[^,]*;base64,(.*)$/.exec(b.uri);
    if (!m) throw new Error('This model keeps its data in a separate file. Export it as a single .glb file.');
    const s = atob(m[1]); const out = new Uint8Array(s.length);
    for (let k = 0; k < s.length; k++) out[k] = s.charCodeAt(k);
    return out;
  });
  return { json, buffers };
}

const B3D_SIZES = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
const B3D_TYPES = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const B3D_NORM = { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 };

// An accessor as a flat Float32Array (or Uint32Array for indices).
function b3dRead(g, index, asIndex) {
  const a = g.json.accessors[index];
  if (!a) throw new Error('This model file is damaged.');
  const n = B3D_SIZES[a.type]; const T = B3D_TYPES[a.componentType];
  if (!n || !T) throw new Error('This model file is damaged.');
  const out = asIndex ? new Uint32Array(a.count * n) : new Float32Array(a.count * n);
  if (a.bufferView != null) {
    const v = g.json.bufferViews[a.bufferView]; const buf = g.buffers[v.buffer];
    const base = buf.byteOffset + (v.byteOffset || 0) + (a.byteOffset || 0);
    const size = T.BYTES_PER_ELEMENT; const stride = v.byteStride || n * size;
    if ((v.byteOffset || 0) + (a.byteOffset || 0) + stride * (a.count - 1) + n * size > buf.length) throw new Error('This model file is damaged.');
    const dv = new DataView(buf.buffer);
    const get = { 5120: 'getInt8', 5121: 'getUint8', 5122: 'getInt16', 5123: 'getUint16', 5125: 'getUint32', 5126: 'getFloat32' }[a.componentType];
    const scale = a.normalized && B3D_NORM[a.componentType] ? 1 / B3D_NORM[a.componentType] : 1;
    for (let i = 0; i < a.count; i++) {
      for (let c = 0; c < n; c++) {
        let x = dv[get](base + i * stride + c * size, true) * scale;
        if (scale !== 1 && x < -1) x = -1;
        out[i * n + c] = x;
      }
    }
  }
  if (a.sparse) throw new Error('This model uses sparse data, which cannot be read here.');
  return out;
}

// ---------- Small matrix and quaternion maths (column-major, as glTF) ----------

function b3dIdent() { const m = new Float32Array(16); m[0] = m[5] = m[10] = m[15] = 1; return m; }
function b3dMul(a, b) {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return o;
}
function b3dTrs(t, q, s) {
  const [x, y, z, w] = q; const m = new Float32Array(16);
  m[0] = (1 - 2 * (y * y + z * z)) * s[0]; m[1] = 2 * (x * y + z * w) * s[0]; m[2] = 2 * (x * z - y * w) * s[0];
  m[4] = 2 * (x * y - z * w) * s[1]; m[5] = (1 - 2 * (x * x + z * z)) * s[1]; m[6] = 2 * (y * z + x * w) * s[1];
  m[8] = 2 * (x * z + y * w) * s[2]; m[9] = 2 * (y * z - x * w) * s[2]; m[10] = (1 - 2 * (x * x + y * y)) * s[2];
  m[12] = t[0]; m[13] = t[1]; m[14] = t[2]; m[15] = 1;
  return m;
}
function b3dPoint(m, x, y, z) { return [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]]; }
function b3dSlerp(a, b, t) {
  let [bx, by, bz, bw] = b; let d = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (d < 0) { d = -d; bx = -bx; by = -by; bz = -bz; bw = -bw; }
  let k0 = 1 - t; let k1 = t;
  if (d < 0.9995) { const th = Math.acos(d); const s = Math.sin(th); k0 = Math.sin((1 - t) * th) / s; k1 = Math.sin(t * th) / s; }
  const o = [a[0] * k0 + bx * k1, a[1] * k0 + by * k1, a[2] * k0 + bz * k1, a[3] * k0 + bw * k1];
  const l = Math.hypot(...o) || 1;
  return o.map((v) => v / l);
}
function b3dLookAt(eye, target, up) {
  const f = [target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]]; const fl = Math.hypot(...f); f[0] /= fl; f[1] /= fl; f[2] /= fl;
  let r = [f[1] * up[2] - f[2] * up[1], f[2] * up[0] - f[0] * up[2], f[0] * up[1] - f[1] * up[0]]; const rl = Math.hypot(...r) || 1; r = r.map((v) => v / rl);
  const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const m = b3dIdent();
  m[0] = r[0]; m[4] = r[1]; m[8] = r[2]; m[1] = u[0]; m[5] = u[1]; m[9] = u[2]; m[2] = -f[0]; m[6] = -f[1]; m[10] = -f[2];
  m[12] = -(r[0] * eye[0] + r[1] * eye[1] + r[2] * eye[2]); m[13] = -(u[0] * eye[0] + u[1] * eye[1] + u[2] * eye[2]); m[14] = f[0] * eye[0] + f[1] * eye[1] + f[2] * eye[2];
  return m;
}

// ---------- The model ----------

async function b3dLoad(buffer) {
  const g = b3dParse(buffer);
  const J = g.json;
  // Pictures, decoded once.
  const images = await Promise.all((J.images || []).map(async (im) => {
    try {
      let blob;
      if (im.bufferView != null) { const v = J.bufferViews[im.bufferView]; const b = g.buffers[v.buffer]; blob = new Blob([b.subarray(v.byteOffset || 0, (v.byteOffset || 0) + v.byteLength)], { type: im.mimeType || 'image/png' }); }
      else if (/^data:/.test(im.uri || '')) blob = await (await fetch(im.uri)).blob();
      else return null;
      return await createImageBitmap(blob);
    } catch (e) { return null; }
  }));
  const texImage = (info) => { if (!info || J.textures == null) return null; const t = J.textures[info.index]; if (!t) return null; const src = t.source != null ? t.source : (t.extensions && (t.extensions.EXT_texture_webp || t.extensions.KHR_texture_basisu || {}).source); return src != null ? images[src] || null : null; };
  const materials = (J.materials || []).map((m) => {
    const pbr = m.pbrMetallicRoughness || {}; const sg = (m.extensions || {}).KHR_materials_pbrSpecularGlossiness;
    return {
      color: (sg ? sg.diffuseFactor : pbr.baseColorFactor) || [1, 1, 1, 1],
      colorTex: texImage(sg ? sg.diffuseTexture : pbr.baseColorTexture),
      emissive: m.emissiveFactor || [0, 0, 0], emissiveTex: texImage(m.emissiveTexture),
      rough: sg ? 1 - (sg.glossinessFactor == null ? 1 : sg.glossinessFactor) : pbr.roughnessFactor == null ? 1 : pbr.roughnessFactor,
      metal: sg ? 0 : pbr.metallicFactor == null ? 1 : pbr.metallicFactor,
      alpha: m.alphaMode || 'OPAQUE', cutoff: m.alphaCutoff == null ? 0.5 : m.alphaCutoff, twoSided: !!m.doubleSided,
    };
  });
  const plain = { color: [0.8, 0.8, 0.8, 1], colorTex: null, emissive: [0, 0, 0], emissiveTex: null, rough: 0.7, metal: 0, alpha: 'OPAQUE', cutoff: 0.5, twoSided: true };
  const meshes = (J.meshes || []).map((mesh) => mesh.primitives.filter((p) => (p.mode == null || p.mode === 4) && p.attributes && p.attributes.POSITION != null).map((p) => {
    const pos = b3dRead(g, p.attributes.POSITION);
    const count = pos.length / 3;
    const idx = p.indices != null ? b3dRead(g, p.indices, true) : Uint32Array.from({ length: count }, (_, i) => i);
    const prim = { pos, idx, count, nrm: p.attributes.NORMAL != null ? b3dRead(g, p.attributes.NORMAL) : null,
      uv: p.attributes.TEXCOORD_0 != null ? b3dRead(g, p.attributes.TEXCOORD_0) : null,
      joints: p.attributes.JOINTS_0 != null ? b3dRead(g, p.attributes.JOINTS_0, true) : null,
      weights: p.attributes.WEIGHTS_0 != null ? b3dRead(g, p.attributes.WEIGHTS_0) : null,
      vcolor: p.attributes.COLOR_0 != null ? b3dRead(g, p.attributes.COLOR_0) : null, vcolorSize: p.attributes.COLOR_0 != null ? B3D_SIZES[J.accessors[p.attributes.COLOR_0].type] : 0,
      material: p.material != null && materials[p.material] ? materials[p.material] : plain };
    if (!prim.nrm) prim.nrm = b3dFlatNormals(pos, idx);
    return prim;
  }));
  const tris = meshes.reduce((s, m) => s + m.reduce((t, p) => t + p.idx.length / 3, 0), 0);
  if (!tris) throw new Error('This model has no surfaces to draw.');
  if (tris > 1500000) throw new Error('This model has ' + Math.round(tris / 1000) + ' thousand triangles: up to 1,500 thousand can be drawn here.');
  const skins = (J.skins || []).map((s) => ({ joints: s.joints, ibm: s.inverseBindMatrices != null ? b3dRead(g, s.inverseBindMatrices) : null }));
  const animations = (J.animations || []).map((an, i) => {
    const channels = an.channels.filter((c) => c.target && c.target.node != null && ['translation', 'rotation', 'scale'].includes(c.target.path)).map((c) => {
      const s = an.samplers[c.sampler];
      return { node: c.target.node, path: c.target.path, times: b3dRead(g, s.input), values: b3dRead(g, s.output), mode: s.interpolation || 'LINEAR' };
    });
    const end = channels.reduce((m, c) => Math.max(m, c.times[c.times.length - 1] || 0), 0);
    const start = channels.reduce((m, c) => Math.min(m, c.times[0] || 0), end);
    return { name: an.name || 'Animation ' + (i + 1), channels, start, end };
  }).filter((a) => a.channels.length && a.end > a.start);
  const scene = J.scenes ? J.scenes[J.scene || 0] : null;
  const roots = scene ? scene.nodes : (J.nodes || []).map((_, i) => i).filter((i) => !(J.nodes || []).some((n) => (n.children || []).includes(i)));
  return { J, meshes, skins, animations, roots, tris };
}

function b3dFlatNormals(pos, idx) {
  const n = new Float32Array(pos.length);
  for (let i = 0; i + 2 < idx.length; i += 3) {
    const a = idx[i] * 3; const b = idx[i + 1] * 3; const c = idx[i + 2] * 3;
    const ux = pos[b] - pos[a]; const uy = pos[b + 1] - pos[a + 1]; const uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a]; const vy = pos[c + 1] - pos[a + 1]; const vz = pos[c + 2] - pos[a + 2];
    const x = uy * vz - uz * vy; const y = uz * vx - ux * vz; const z = ux * vy - uy * vx;
    for (const k of [a, b, c]) { n[k] += x; n[k + 1] += y; n[k + 2] += z; }
  }
  return n;
}

// Every node's world matrix at a time in an animation (or at rest).
function b3dPose(model, anim, time) {
  const J = model.J; const nodes = J.nodes || [];
  const local = nodes.map((n) => ({ t: n.translation ? [...n.translation] : [0, 0, 0], r: n.rotation ? [...n.rotation] : [0, 0, 0, 1], s: n.scale ? [...n.scale] : [1, 1, 1], m: n.matrix || null }));
  if (anim) for (const c of anim.channels) {
    const L = local[c.node]; if (!L) continue;
    const n = c.path === 'rotation' ? 4 : 3; const ts = c.times; const cubic = c.mode === 'CUBICSPLINE';
    const value = (k) => { const at = (cubic ? k * 3 + 1 : k) * n; return Array.from(c.values.subarray(at, at + n)); };
    let v;
    if (time <= ts[0]) v = value(0);
    else if (time >= ts[ts.length - 1]) v = value(ts.length - 1);
    else {
      let k = 0; while (k < ts.length - 2 && ts[k + 1] <= time) k++;
      const f = (time - ts[k]) / Math.max(1e-6, ts[k + 1] - ts[k]);
      if (c.mode === 'STEP') v = value(k);
      else if (n === 4) v = b3dSlerp(value(k), value(k + 1), f);
      else { const a = value(k); const b = value(k + 1); v = a.map((x, i) => x + (b[i] - x) * f); }
    }
    L.m = null;
    if (c.path === 'translation') L.t = v; else if (c.path === 'rotation') L.r = v; else L.s = v;
  }
  const world = new Array(nodes.length).fill(null);
  const walk = (i, parent) => {
    if (i == null || !nodes[i] || world[i]) return;
    const L = local[i];
    world[i] = b3dMul(parent, L.m ? Float32Array.from(L.m) : b3dTrs(L.t, L.r, L.s));
    for (const c of nodes[i].children || []) walk(c, world[i]);
  };
  for (const r of model.roots) walk(r, b3dIdent());
  return world;
}

// The triangles to draw at one pose: positions and normals in world space (skinned where the mesh has a skin).
function b3dGeometry(model, world) {
  const out = [];
  (model.J.nodes || []).forEach((node, i) => {
    if (node.mesh == null || !world[i] || !model.meshes[node.mesh]) return;
    const skin = node.skin != null ? model.skins[node.skin] : null;
    let jm = null;
    if (skin) jm = skin.joints.map((j, k) => (world[j] ? (skin.ibm ? b3dMul(world[j], skin.ibm.subarray(k * 16, k * 16 + 16)) : world[j]) : b3dIdent()));
    const sk = new Float32Array(16);
    for (const p of model.meshes[node.mesh]) {
      const pos = new Float32Array(p.pos.length); const nrm = new Float32Array(p.pos.length);
      const one = world[i];
      for (let v = 0; v < p.count; v++) {
        const x = p.pos[v * 3]; const y = p.pos[v * 3 + 1]; const z = p.pos[v * 3 + 2];
        const nx = p.nrm[v * 3]; const ny = p.nrm[v * 3 + 1]; const nz = p.nrm[v * 3 + 2];
        let m = one;
        if (jm && p.joints && p.weights) {
          m = sk; m.fill(0); let total = 0;
          for (let k = 0; k < 4; k++) {
            const w = p.weights[v * 4 + k]; if (!w) continue;
            const j = jm[p.joints[v * 4 + k]]; if (!j) continue;
            total += w; for (let e = 0; e < 16; e++) m[e] += j[e] * w;
          }
          if (!total) m = one;
        }
        pos[v * 3] = m[0] * x + m[4] * y + m[8] * z + m[12]; pos[v * 3 + 1] = m[1] * x + m[5] * y + m[9] * z + m[13]; pos[v * 3 + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
        nrm[v * 3] = m[0] * nx + m[4] * ny + m[8] * nz; nrm[v * 3 + 1] = m[1] * nx + m[5] * ny + m[9] * nz; nrm[v * 3 + 2] = m[2] * nx + m[6] * ny + m[10] * nz;
      }
      out.push({ prim: p, pos, nrm });
    }
  });
  return out;
}

// ---------- Drawing ----------

const B3D_VS = `#version 300 es
in vec3 aPos; in vec3 aNrm; in vec2 aUv; in vec4 aCol;
uniform mat4 uView; uniform mat4 uProj; uniform mat4 uModel;
out vec3 vNrm; out vec2 vUv; out vec4 vCol;
void main() { vec4 w = uModel * vec4(aPos, 1.0); vNrm = mat3(uModel) * aNrm; vUv = aUv; vCol = aCol; gl_Position = uProj * (uView * w); }`;
const B3D_FS = `#version 300 es
precision highp float;
in vec3 vNrm; in vec2 vUv; in vec4 vCol;
uniform vec4 uColor; uniform vec3 uEmissive; uniform float uRough; uniform float uMetal; uniform float uCutoff; uniform int uMode;
uniform bool uHasTex; uniform bool uHasEmTex; uniform sampler2D uTex; uniform sampler2D uEmTex; uniform vec3 uKey; uniform vec3 uCamFwd;
out vec4 oColor;
vec3 lin(vec3 c) { return pow(c, vec3(2.2)); }
void main() {
  vec4 base = uColor * vCol; if (uHasTex) { vec4 t = texture(uTex, vUv); base *= vec4(lin(t.rgb), t.a); }
  if (uMode == 1 && base.a < uCutoff) discard;
  vec3 n = normalize(vNrm); if (!gl_FrontFacing) n = -n;
  vec3 v = -uCamFwd; vec3 h = normalize(uKey + v);
  float ndl = max(dot(n, uKey), 0.0);
  vec3 sky = vec3(0.62, 0.68, 0.78); vec3 ground = vec3(0.30, 0.27, 0.24);
  vec3 ambient = mix(ground, sky, n.y * 0.5 + 0.5) * 0.55;
  vec3 diffuse = base.rgb * (1.0 - uMetal * 0.8);
  float shine = mix(96.0, 6.0, uRough); float spec = pow(max(dot(n, h), 0.0), shine) * (1.0 - uRough) * 0.6;
  vec3 specColor = mix(vec3(0.04), base.rgb, uMetal);
  float rim = pow(1.0 - max(dot(n, v), 0.0), 3.0) * 0.18;
  vec3 c = diffuse * (ambient + ndl * vec3(1.0, 0.97, 0.92) * 1.05) + specColor * spec * 4.0 * ndl + rim * sky * base.rgb;
  vec3 e = uEmissive; if (uHasEmTex) e *= lin(texture(uEmTex, vUv).rgb);
  c += e;
  oColor = vec4(pow(clamp(c, 0.0, 1.0), vec3(1.0 / 2.2)), uMode == 2 ? base.a : 1.0);
}`;

// Draws the model and returns { sheet (a PNG data URI), cols, rows, frames, fps, width, height }.
// opts: { view: 'top'|'side'|'three'|'front', mode: 'animation'|'turn', animation: index, fps, frames (for turn) }
async function bake3dSheet(model, opts) {
  const view = opts.view || 'three'; const mode = opts.mode || 'animation';
  const anim = opts.animation != null && opts.animation >= 0 ? model.animations[opts.animation] || null : null;
  let fps = Math.max(1, Math.min(30, opts.fps || 12));
  let frames;
  if (mode === 'turn') frames = Math.max(8, Math.min(B3D_MAX_FRAMES, opts.frames || 24));
  else if (anim) {
    const length = anim.end - anim.start;
    frames = Math.round(length * fps);
    if (frames > B3D_MAX_FRAMES) { frames = B3D_MAX_FRAMES; fps = Math.max(1, Math.round(frames / length * 100) / 100); }
    frames = Math.max(1, frames);
  } else frames = 1;
  // The poses, and where everything is in them.
  // Each frame's pose is worked out again when needed, so a big model's frames are never all held at once.
  const pose = (f) => b3dGeometry(model, b3dPose(model, anim, anim ? anim.start + (mode === 'turn' ? (f / frames) * (anim.end - anim.start) : Math.min(anim.end, f / fps)) : 0));
  const lo = [Infinity, Infinity, Infinity]; const hi = [-Infinity, -Infinity, -Infinity];
  for (const p of pose(0)) for (let i = 0; i < p.pos.length; i += 3) for (let k = 0; k < 3; k++) { const x = p.pos[i + k]; if (x < lo[k]) lo[k] = x; if (x > hi[k]) hi[k] = x; }
  const center = lo.map((x, k) => (x + hi[k]) / 2);
  const radius = Math.max(1e-6, Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2);
  // The view. Models face +Z in glTF: from above and from the side the model faces right, as the keyboard expects.
  const d = radius * 4; const c = center;
  const views = {
    top: [[c[0], c[1] + d, c[2]], [1, 0, 0]],
    side: [[c[0] - d, c[1], c[2]], [0, 1, 0]],
    front: [[c[0], c[1], c[2] + d], [0, 1, 0]],
    three: [[c[0] - d * 0.75, c[1] + d * 0.45, c[2] + d * 0.5], [0, 1, 0]],
  };
  const [eye, up] = views[view] || views.three;
  const viewM = b3dLookAt(eye, c, up);
  const turnM = (f) => {
    if (mode !== 'turn') return b3dIdent();
    const a = (f / frames) * Math.PI * 2; const ca = Math.cos(a); const sa = Math.sin(a);
    const r = b3dIdent(); r[0] = ca; r[2] = -sa; r[8] = sa; r[10] = ca;
    const t1 = b3dIdent(); t1[12] = c[0]; t1[13] = c[1]; t1[14] = c[2];
    const t2 = b3dIdent(); t2[12] = -c[0]; t2[13] = -c[1]; t2[14] = -c[2];
    return b3dMul(t1, b3dMul(r, t2));
  };
  // The frame: just around everything the model does, seen from this view.
  let x0 = Infinity; let x1 = -Infinity; let y0 = Infinity; let y1 = -Infinity; let z0 = Infinity; let z1 = -Infinity;
  for (let f = 0; f < frames; f++) {
    const m = b3dMul(viewM, turnM(f));
    for (const p of pose(f)) for (let i = 0; i < p.pos.length; i += 3) {
      const [x, y, z] = b3dPoint(m, p.pos[i], p.pos[i + 1], p.pos[i + 2]);
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z;
    }
    if (f % 8 === 7) await new Promise((res) => setTimeout(res, 0));
  }
  const pad = Math.max(x1 - x0, y1 - y0) * 0.04;
  x0 -= pad; x1 += pad; y0 -= pad; y1 += pad; z0 -= pad + 1e-4; z1 += pad + 1e-4;
  // The app keeps sprite sheets to 2048 pixels, 8 frames a row: so up to 256 pixels a frame when it moves, 512 when still.
  const perRow = Math.min(frames, 8); const rows = Math.ceil(frames / perRow);
  const size = Math.max(64, Math.min(512, Math.floor(2048 / perRow), Math.floor(2048 / rows)));
  const aspect = (x1 - x0) / Math.max(1e-6, y1 - y0);
  const fw = aspect >= 1 ? size : Math.max(8, Math.round(size * aspect)); const fh = aspect >= 1 ? Math.max(8, Math.round(size / aspect)) : size;
  const proj = b3dIdent();
  proj[0] = 2 / (x1 - x0); proj[5] = 2 / (y1 - y0); proj[10] = -2 / (z1 - z0);
  proj[12] = -(x1 + x0) / (x1 - x0); proj[13] = -(y1 + y0) / (y1 - y0); proj[14] = (z1 + z0) / (z1 - z0);

  // Drawn at twice the size, then halved, for smooth edges.
  const canvas = document.createElement('canvas'); canvas.width = fw * 2; canvas.height = fh * 2;
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: false, antialias: true, preserveDrawingBuffer: true });
  if (!gl) throw new Error('This PC\'s graphics could not be used to draw the model here.');
  const shader = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('Drawing failed: ' + gl.getShaderInfoLog(s)); return s; };
  const prog = gl.createProgram(); gl.attachShader(prog, shader(gl.VERTEX_SHADER, B3D_VS)); gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, B3D_FS)); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('Drawing failed: ' + gl.getProgramInfoLog(prog));
  gl.useProgram(prog);
  const U = (n) => gl.getUniformLocation(prog, n); const A = (n) => gl.getAttribLocation(prog, n);
  const textures = new Map();
  const tex = (img) => {
    if (!textures.has(img)) {
      const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img); gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
      textures.set(img, t);
    }
    return textures.get(img);
  };
  const buf = () => gl.createBuffer();
  const bPos = buf(); const bNrm = buf(); const bUv = buf(); const bCol = buf(); const bIdx = buf();
  const attr = (b, loc, data, n) => { if (loc < 0) return; gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, n, gl.FLOAT, false, 0, 0); };
  // The light comes from the upper left of the view, a little in front.
  const inv = (m, v) => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[4] * v[0] + m[5] * v[1] + m[6] * v[2], m[8] * v[0] + m[9] * v[1] + m[10] * v[2]];
  const keyV = [-0.55, 0.65, 0.52]; const kl = Math.hypot(...keyV);
  const key = inv(viewM, keyV.map((x) => x / kl)); const fwd = inv(viewM, [0, 0, -1]);
  gl.uniform3fv(U('uKey'), key); gl.uniform3fv(U('uCamFwd'), fwd);
  gl.uniformMatrix4fv(U('uView'), false, viewM); gl.uniformMatrix4fv(U('uProj'), false, proj);
  gl.uniform1i(U('uTex'), 0); gl.uniform1i(U('uEmTex'), 1);
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);

  const sheet = document.createElement('canvas'); sheet.width = fw * perRow; sheet.height = fh * rows;
  const ctx = sheet.getContext('2d'); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  for (let f = 0; f < frames; f++) {
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.uniformMatrix4fv(U('uModel'), false, turnM(f));
    // Solid surfaces first, then see-through ones.
    const order = pose(f).sort((a, b) => (a.prim.material.alpha === 'BLEND') - (b.prim.material.alpha === 'BLEND'));
    for (const { prim, pos, nrm } of order) {
      const m = prim.material;
      attr(bPos, A('aPos'), pos, 3); attr(bNrm, A('aNrm'), nrm, 3);
      if (prim.uv) attr(bUv, A('aUv'), prim.uv, 2); else if (A('aUv') >= 0) { gl.disableVertexAttribArray(A('aUv')); gl.vertexAttrib2f(A('aUv'), 0, 0); }
      if (prim.vcolor) attr(bCol, A('aCol'), prim.vcolor.length === prim.count * 4 ? prim.vcolor : b3dRgba(prim.vcolor), 4); else if (A('aCol') >= 0) { gl.disableVertexAttribArray(A('aCol')); gl.vertexAttrib4f(A('aCol'), 1, 1, 1, 1); }
      const color = [m.color[0], m.color[1], m.color[2], m.color[3] == null ? 1 : m.color[3]];
      gl.uniform4fv(U('uColor'), color); gl.uniform3fv(U('uEmissive'), m.emissive);
      gl.uniform1f(U('uRough'), m.rough); gl.uniform1f(U('uMetal'), m.metal); gl.uniform1f(U('uCutoff'), m.cutoff);
      gl.uniform1i(U('uMode'), m.alpha === 'MASK' ? 1 : m.alpha === 'BLEND' ? 2 : 0);
      gl.uniform1i(U('uHasTex'), m.colorTex ? 1 : 0); gl.uniform1i(U('uHasEmTex'), m.emissiveTex ? 1 : 0);
      if (m.colorTex) { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex(m.colorTex)); }
      if (m.emissiveTex) { gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, tex(m.emissiveTex)); }
      if (m.twoSided) gl.disable(gl.CULL_FACE); else { gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK); }
      if (m.alpha === 'BLEND') { gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); }
      else { gl.disable(gl.BLEND); gl.depthMask(true); }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, bIdx); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, prim.idx, gl.DYNAMIC_DRAW);
      gl.drawElements(gl.TRIANGLES, prim.idx.length, gl.UNSIGNED_INT, 0);
    }
    gl.depthMask(true);
    ctx.drawImage(canvas, 0, 0, canvas.width, canvas.height, (f % perRow) * fw, Math.floor(f / perRow) * fh, fw, fh);
    if (f % 4 === 3) await new Promise((r) => setTimeout(r, 0)); // let the panel breathe
  }
  const lose = gl.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext();
  return { sheet: sheet.toDataURL('image/png'), cols: perRow, rows, frames, fps: frames > 1 ? fps : 0, width: fw, height: fh };
}

function b3dRgba(rgb) { const n = rgb.length / 3; const o = new Float32Array(n * 4); for (let i = 0; i < n; i++) { o[i * 4] = rgb[i * 3]; o[i * 4 + 1] = rgb[i * 3 + 1]; o[i * 4 + 2] = rgb[i * 3 + 2]; o[i * 4 + 3] = 1; } return o; }

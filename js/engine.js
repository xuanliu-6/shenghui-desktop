// 盛惠 · WebGL2 粒子引擎
// 3 万颗粒子一次 draw call 画完；每个粒子的位置、颜色、大小全部在顶点着色器里算出来。

const VERT = `#version 300 es
precision highp float;
precision highp int;

uniform mat4 uProj;
uniform mat4 uView;
uniform float uTime;
uniform float uDpr;
uniform float uMorph;
uniform float uHomeMode;
uniform float uHomeLevel;
uniform float uPulse;
uniform float uAudio;
uniform float uPerLayer;
uniform vec4 uState;
uniform float uWA[8];
uniform float uWB[8];
uniform float uBands[64];
uniform vec3 uAccent;
uniform vec3 uAccent2;
uniform vec3 uLightColor;
uniform float uLightPower;

out vec3 vColor;
out float vAlpha;

const float PI = 3.14159265359;
const float TAU = 6.28318530718;

uvec3 pcg3d(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}

vec4 rnd4(uint i) {
  uvec3 h = pcg3d(uvec3(i, i * 2654435761u + 9u, i * 40503u + 17u));
  vec3 xyz = vec3(h) * (1.0 / 4294967295.0);
  float w = float(pcg3d(h + uvec3(91u, 173u, 311u)).x) * (1.0 / 4294967295.0);
  return vec4(xyz, w);
}

float h11(vec4 s, float salt) {
  return fract(sin(dot(s + vec4(salt), vec4(12.9898, 78.233, 37.719, 45.164))) * 43758.5453);
}

vec3 rotX(vec3 p, float a) {
  float c = cos(a), s = sin(a);
  return vec3(p.x, p.y * c - p.z * s, p.y * s + p.z * c);
}
vec3 rotY(vec3 p, float a) {
  float c = cos(a), s = sin(a);
  return vec3(p.x * c + p.z * s, p.y, -p.x * s + p.z * c);
}
vec3 rotZ(vec3 p, float a) {
  float c = cos(a), s = sin(a);
  return vec3(p.x * c - p.y * s, p.x * s + p.y * c, p.z);
}

// ---------------- 形态 0：三层嵌套星轨 ----------------
vec3 orbShape(vec4 s, float layer) {
  float baseR = layer < 0.5 ? 0.80 : (layer < 1.5 ? 1.66 : 2.52);
  float rad = baseR * (0.70 + 0.55 * s.y);

  float speed = 0.52 - layer * 0.10;
  float ang = s.x * TAU + uTime * speed * (1.0 + uState.y * 1.8 + uState.z * 0.55);
  float shrink = 1.0 - uState.y * 0.24 + uState.z * 0.10 + uState.w * uAudio * 0.06;

  vec3 p = vec3(cos(ang), 0.0, sin(ang)) * rad * shrink;
  p.y += (s.w - 0.5) * (0.13 + 0.12 * s.z) * baseR;

  float tiltX = layer < 0.5 ? 1.00 : (layer < 1.5 ? 0.28 : -0.60);
  float tiltZ = layer < 0.5 ? 0.12 : (layer < 1.5 ? 0.52 : -0.70);
  p = rotX(p, tiltX + (s.w - 0.5) * 0.20);
  p = rotZ(p, tiltZ + (s.z - 0.5) * 0.16);

  if (s.z > 0.965) p *= 0.10 + s.y * 0.44;
  return p;
}

// ---------------- 形态 1：天气星球 + 倾斜光环 ----------------
vec3 weatherShape(vec4 s, float layer) {
  if (s.z < 0.62) {
    float phi = acos(clamp(1.0 - 2.0 * s.x, -1.0, 1.0));
    float theta = TAU * s.y * 7.0 + uTime * 0.06;
    float R = 1.42 * (1.0 + 0.015 * sin(uTime * 0.9));
    return vec3(sin(phi) * cos(theta), cos(phi), sin(phi) * sin(theta)) * R;
  }
  float rr = 1.92 + s.w * 1.08;
  float a = s.y * TAU + uTime * 0.16 * (1.0 + s.w);
  vec3 p = vec3(cos(a) * rr, (s.x - 0.5) * 0.14, sin(a) * rr);
  p = rotX(p, 0.60);
  p = rotZ(p, 0.26);
  return p;
}

// ---------------- 形态 2：莫比乌斯环 ----------------
vec3 mobiusShape(vec4 s, float layer) {
  float u = s.x * TAU;
  float v = (s.y - 0.5) * 2.0;
  float R = 1.92;
  float w = 0.80;
  float c = cos(u * 0.5);
  vec3 p = vec3((R + v * w * c) * cos(u), (R + v * w * c) * sin(u), v * w * sin(u * 0.5));
  p += vec3(s.z - 0.5, s.w - 0.5, s.z - s.w) * 0.055;
  p = rotY(p, uTime * 0.34);
  p = rotX(p, 0.52 + 0.07 * sin(uTime * 0.5));
  return p;
}

// ---------------- 形态 3：检索卡片面板 ----------------
vec3 cardShape(vec4 s, float layer) {
  float aw = 3.02, ah = 1.82, r = 0.36;
  float u = s.x * 2.0 - 1.0;
  float v = s.y * 2.0 - 1.0;
  float x = clamp(u * aw, -aw + r, aw - r);
  float y = clamp(v * ah, -ah + r, ah - r);
  vec2 d = vec2(u * aw, v * ah) - vec2(x, y);
  float dl = length(d);
  if (dl > r) d *= r / max(dl, 1e-4);
  vec2 P = vec2(x, y) + d;

  vec3 p = vec3(P.x, P.y, 0.08 * sin(P.x * 3.0 + uTime * 1.2) * cos(P.y * 2.0 - uTime * 0.8));

  if (s.z > 0.84) {
    float lineY = (fract(s.w * 5.0) - 0.5) * 2.0 * ah * 0.9;
    p = vec3((s.x - 0.5) * 2.0 * aw, lineY + sin(uTime * 3.0 + s.x * 12.0) * 0.03, 0.14);
  } else if (s.z < 0.10) {
    float t = s.w * 4.0;
    if (t < 1.0) p = vec3(mix(-aw, aw, s.x), ah, 0.05);
    else if (t < 2.0) p = vec3(aw, mix(ah, -ah, s.x), 0.05);
    else if (t < 3.0) p = vec3(mix(aw, -aw, s.x), -ah, 0.05);
    else p = vec3(-aw, mix(-ah, ah, s.x), 0.05);
  }
  return p;
}

// ---------------- 形态 4：四大智能家居 ----------------
vec3 homeShape(vec4 s, float layer) {
  int mode = int(uHomeMode + 0.5);
  float a = s.y * TAU;

  if (mode == 0) {
    // 台灯：灯罩锥面 + 灯柱 + 下泄光锥 + 底座
    float kind = s.x;
    if (kind < 0.30) {
      float t = fract(s.y * 7.0);
      float sr = 0.26 + t * 0.95;
      return vec3(cos(a) * sr, 1.55 - t * 0.50, sin(a) * sr);
    }
    if (kind < 0.38) {
      float y = -1.15 + fract(s.z) * 2.35;
      return vec3((s.y - 0.5) * 0.07, y, (s.w - 0.5) * 0.07);
    }
    if (kind < 0.86) {
      float k = fract(s.w + uTime * 0.22);
      float spread = (0.35 + k * 1.15) * (0.55 + 0.85 * uLightPower);
      float drop = k * (1.55 + 1.05 * uLightPower);
      return vec3((s.z - 0.5) * 2.0 * spread, 1.35 - drop, (s.y - 0.5) * 2.0 * spread);
    }
    float rr = 0.95 + (s.y - 0.5) * 0.14;
    return vec3(cos(a) * rr, -1.28, sin(a) * rr);
  }

  if (mode == 1) {
    // 空调：12 条机身棱 + 三股冷气波纹
    float kind = s.x;
    if (kind < 0.42) {
      vec3 ext = vec3(1.55, 0.36, 0.40);
      float axis = floor(h11(s, 3.0) * 3.0);
      vec3 q = vec3(h11(s, 4.0), h11(s, 5.0), h11(s, 6.0));
      vec3 corner = sign(q - 0.5) * ext;
      float along = h11(s, 7.0) * 2.0 - 1.0;
      if (axis < 1.0) corner.x = along * ext.x;
      else if (axis < 2.0) corner.y = along * ext.y;
      else corner.z = along * ext.z;
      return corner + vec3(0.0, 0.65, 0.0);
    }
    float stream = floor(h11(s, 8.0) * 3.0);
    float k = fract(h11(s, 9.0) + uTime * 0.26);
    float lane = (h11(s, 10.0) - 0.5) * 0.22 + sin(k * 4.5 + stream * 2.1) * 0.18;
    return vec3(lane * 2.2, 0.20 - k * 2.70, 0.45 + k * 0.50);
  }

  if (mode == 2) {
    // 窗帘：14 道褶裥 + 顶部轨道，开合由 uHomeLevel 控制
    float open = mix(0.35, 1.0, uHomeLevel);
    float strip = floor(h11(s, 11.0) * 14.0);
    float x = ((strip + 0.5) / 14.0 - 0.5) * 3.2 * open + (h11(s, 12.0) - 0.5) * 0.12;
    float y = (s.x - 0.5) * 2.15;
    float fold = sin(strip * 0.85 + uTime * 0.55) * 0.55;
    if (s.w > 0.965) return vec3((s.x - 0.5) * 3.2, 1.18, 0.0);
    return vec3(x, y, fold + (h11(s, 13.0) - 0.5) * 0.08);
  }

  // 音响：环形音箱 + 扩散声波 + 支架
  if (s.z > 0.74) {
    float ring = floor(s.w * 3.0) + 1.0;
    float rr = 1.28 + ring * 0.42 + 0.10 * sin(uTime * 2.0 + ring);
    vec3 p = vec3(cos(a) * rr, sin(a) * rr, (s.x - 0.5) * 0.10);
    return rotX(p, 0.95 + 0.10 * sin(uTime * 0.6));
  }
  if (s.z < 0.10) {
    float y = -1.35 + fract(s.y) * 1.0;
    return vec3((s.x - 0.5) * 0.10, y, 0.05);
  }
  float b = s.x * TAU;
  vec3 p = vec3((0.92 + 0.30 * cos(b)) * cos(a), 0.30 * sin(b), (0.92 + 0.30 * cos(b)) * sin(a));
  return rotX(p, 0.95) * 1.2;
}

// ---------------- 形态 5：星尘黑胶 + 64 段音波 ----------------
vec3 vinylShape(vec4 s, float layer) {
  float radial = sqrt(s.x);
  float r = floor(radial * 26.0) / 26.0 * 2.26;
  float a = s.y * TAU + uTime * 0.30;
  vec3 p = vec3(cos(a) * r, sin(a) * r, (s.z - 0.5) * 0.04);
  if (s.z < 0.06) p = vec3(cos(a) * r * 0.5, sin(a) * r * 0.5, 0.02);
  if (s.w > 0.84) {
    int bi = int(mod(floor(s.y * 64.0), 64.0));
    float amp = uBands[bi];
    float ba = (float(bi) + 0.5) / 64.0 * TAU;
    float rr = 2.32 + s.z * (0.10 + amp * 1.35);
    p = vec3(cos(ba) * rr, sin(ba) * rr, (s.w - 0.84) * 0.4);
  }
  p = rotX(p, -0.40 + 0.04 * sin(uTime * 0.4));
  return p;
}

void main() {
  uint id = uint(gl_VertexID);
  vec4 s = rnd4(id + 1u);
  float layer = floor(float(gl_VertexID) / uPerLayer);

  vec3 orb = vec3(0.0);
  vec3 wth = vec3(0.0);
  vec3 mob = vec3(0.0);
  vec3 crd = vec3(0.0);
  vec3 hom = vec3(0.0);
  vec3 vnl = vec3(0.0);
  // 只算权重非零的形态：稳态下每颗粒子只跑一套几何，不再每帧把六套都算一遍
  // （其中黑胶那套还要做 uBands 动态下标取音波幅度，代价最高）
  if (uWA[0] + uWB[0] > 1e-4) orb = orbShape(s, layer);
  if (uWA[1] + uWB[1] > 1e-4) wth = weatherShape(s, layer);
  if (uWA[2] + uWB[2] > 1e-4) mob = mobiusShape(s, layer);
  if (uWA[3] + uWB[3] > 1e-4) crd = cardShape(s, layer);
  if (uWA[4] + uWB[4] > 1e-4) hom = homeShape(s, layer);
  if (uWA[5] + uWB[5] > 1e-4) vnl = vinylShape(s, layer);

  vec3 posA = orb * uWA[0] + wth * uWA[1] + mob * uWA[2] + crd * uWA[3] + hom * uWA[4] + vnl * uWA[5];
  vec3 posB = orb * uWB[0] + wth * uWB[1] + mob * uWB[2] + crd * uWB[3] + hom * uWB[4] + vnl * uWB[5];

  float stagger = clamp(uMorph * 1.62 - s.w * 0.62, 0.0, 1.0);
  stagger = stagger * stagger * (3.0 - 2.0 * stagger);
  vec3 pos = mix(posA, posB, stagger);

  pos *= 1.0 + 0.018 * sin(uTime * 1.35 + s.x * 2.0);
  float dl = length(pos) + 0.0001;
  pos += normalize(pos) * sin(dl * 5.5 - uTime * 9.0) * 0.055 * uState.y * (0.35 + uAudio);
  float turb = sin(pos.x * 2.1 + uTime * 2.3) * cos(pos.y * 1.7 - uTime * 1.9) * sin(pos.z * 1.9 + uTime * 1.3);
  pos += normalize(pos + 0.001) * turb * 0.14 * uState.z;
  pos *= 1.0 + uAudio * 0.10 * uState.w;
  pos.y += uAudio * 0.05 * sin(uTime * 7.0 + s.z * 12.0) * uState.w;
  pos += normalize(pos + 0.001) * uPulse * 0.35 * sin(dl * 4.0 - uTime * 5.0);

  vec4 viewPos = uView * vec4(pos, 1.0);
  gl_Position = uProj * viewPos;

  float dist = max(0.6, -viewPos.z);
  gl_PointSize = clamp((1.35 + 2.7 * s.w) * uDpr * (9.0 / dist), 1.0, 30.0 * uDpr);

  vec3 col = mix(uAccent, uAccent2, clamp(layer * 0.42 + s.y * 0.16, 0.0, 1.0));
  col = mix(col, vec3(1.0, 0.97, 0.92), pow(s.z, 4.0) * 0.45);
  col = mix(col, vec3(0.30, 0.96, 1.00), uState.y * 0.52);
  col = mix(col, vec3(0.70, 0.52, 1.00), uState.z * 0.50);
  col = mix(col, vec3(1.00, 0.78, 0.44), uState.w * (0.20 + 0.65 * uAudio));
  col = mix(col, vec3(0.52, 0.88, 1.00), uWB[5] * 0.30);
  col = mix(col, vec3(1.0, 0.66, 0.22), step(0.84, s.w) * uWB[5] * 0.9);

  // 台灯光锥：亮度与光色直接改粒子的颜色，关灯后只留一点点余晖
  float lampW = mix(uWA[4], uWB[4], stagger);
  float lampMode = 1.0 - step(0.5, uHomeMode);
  float coneMask = lampMode * lampW * step(0.38, s.x) * (1.0 - step(0.86, s.x));
  col = mix(col, uLightColor, coneMask * (0.35 + 0.55 * uLightPower));

  float fog = clamp(1.35 - dist * 0.055, 0.38, 1.0);
  vColor = col * (0.85 + 0.9 * pow(s.w, 2.0));
  vAlpha = (0.22 + 0.78 * pow(s.w, 1.5)) * fog * (0.90 + 0.45 * uState.w * uAudio);
  vAlpha *= mix(1.0, 0.5, step(0.84, s.w) * uWB[5]);
  vAlpha *= 1.0 + coneMask * (0.15 + 0.75 * uLightPower);
}`;

const FRAG = `#version 300 es
precision highp float;

in vec3 vColor;
in float vAlpha;
out vec4 fragColor;

void main() {
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  float d2 = dot(c, c);
  if (d2 > 1.0) discard;
  float d = sqrt(d2);
  float core = pow(max(0.0, 1.0 - d), 1.5);
  float glow = pow(max(0.0, 1.0 - d), 3.6);
  vec3 col = vColor * (0.42 * core + 0.78 * glow) * vAlpha;
  fragColor = vec4(col, 1.0);
}`;

function perspective(out, fovy, aspect, near, far) {
  const f = 1.0 / Math.tan(fovy / 2);
  const nf = 1 / (near - far);
  out[0] = f / aspect; out[1] = 0; out[2] = 0; out[3] = 0;
  out[4] = 0; out[5] = f; out[6] = 0; out[7] = 0;
  out[8] = 0; out[9] = 0; out[10] = (far + near) * nf; out[11] = -1;
  out[12] = 0; out[13] = 0; out[14] = 2 * far * near * nf; out[15] = 0;
  return out;
}

function lookAt(out, eye, center, up) {
  let z0 = eye[0] - center[0], z1 = eye[1] - center[1], z2 = eye[2] - center[2];
  let len = Math.hypot(z0, z1, z2) || 1;
  z0 /= len; z1 /= len; z2 /= len;

  let x0 = up[1] * z2 - up[2] * z1;
  let x1 = up[2] * z0 - up[0] * z2;
  let x2 = up[0] * z1 - up[1] * z0;
  len = Math.hypot(x0, x1, x2);
  if (!len) { x0 = 1; x1 = 0; x2 = 0; } else { x0 /= len; x1 /= len; x2 /= len; }

  const y0 = z1 * x2 - z2 * x1;
  const y1 = z2 * x0 - z0 * x2;
  const y2 = z0 * x1 - z1 * x0;

  out[0] = x0; out[1] = y0; out[2] = z0; out[3] = 0;
  out[4] = x1; out[5] = y1; out[6] = z1; out[7] = 0;
  out[8] = x2; out[9] = y2; out[10] = z2; out[11] = 0;
  out[12] = -(x0 * eye[0] + x1 * eye[1] + x2 * eye[2]);
  out[13] = -(y0 * eye[0] + y1 * eye[1] + y2 * eye[2]);
  out[14] = -(z0 * eye[0] + z1 * eye[1] + z2 * eye[2]);
  out[15] = 1;
  return out;
}

export class ParticleEngine {
  constructor(canvas, count = 30000) {
    this.canvas = canvas;
    this.count = count;
    this.perLayer = count / 3;
    this.pixelScale = 1;

    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      premultipliedAlpha: false,
    });
    if (!gl) throw new Error('当前浏览器不支持 WebGL2');
    this.gl = gl;

    this.proj = new Float32Array(16);
    this.view = new Float32Array(16);
    this.bands = new Float32Array(64);
    this.state = new Float32Array([1, 0, 0, 0]);
    this.wa = new Float32Array(8);
    this.wb = new Float32Array(8);
    this.pulse = 0;
    this.pointer = { x: 0, y: 0 };

    this.program = this.createProgram(VERT, FRAG);
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    gl.bindVertexArray(null);

    this.uniforms = {};
    const names = ['uProj', 'uView', 'uTime', 'uDpr', 'uMorph', 'uHomeMode', 'uHomeLevel',
      'uPulse', 'uAudio', 'uPerLayer', 'uState', 'uWA', 'uWB', 'uBands', 'uAccent', 'uAccent2',
      'uLightColor', 'uLightPower'];
    for (const name of names) this.uniforms[name] = gl.getUniformLocation(this.program, name);

    this.accent = [0.42, 0.86, 1.0];
    this.accent2 = [0.72, 0.58, 1.0];
    this.lightColor = [1.0, 0.92, 0.78];
    this.lightPower = 0.8;

    this.resize();
  }

  createProgram(vsSource, fsSource) {
    const gl = this.gl;
    const compile = (type, src) => {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, src);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        throw new Error('着色器编译失败: ' + gl.getShaderInfoLog(shader));
      }
      return shader;
    };
    const program = gl.createProgram();
    const vs = compile(gl.VERTEX_SHADER, vsSource);
    const fs = compile(gl.FRAGMENT_SHADER, fsSource);
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error('着色器链接失败: ' + gl.getProgramInfoLog(program));
    }
    return program;
  }

  resize() {
    const gl = this.gl;
    // 粒子是发光柔边点，给它单独降一档渲染分辨率几乎看不出差别，却能大幅减少填充开销
    const dpr = Math.min((window.devicePixelRatio || 1) * this.pixelScale * 0.85, 1.5);
    const w = Math.max(1, Math.floor(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    this.dpr = dpr;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    gl.viewport(0, 0, w, h);
    this.width = w;
    this.height = h;
  }

  camera(state, time) {
    const listen = state[1], think = state[2], speak = state[3];
    const dist = 6.9 - 0.85 * listen + 0.95 * think - 0.35 * speak;
    const angle = 0.17 * Math.sin(time * 0.07) + this.pointer.x * 0.38;
    const height = 0.85 + this.pointer.y * 0.75 + 0.22 * Math.sin(time * 0.11);
    return [Math.sin(angle) * dist, height, Math.cos(angle) * dist];
  }

  render(frame) {
    const gl = this.gl;
    const t = frame.time;
    gl.viewport(0, 0, this.width, this.height);
    gl.clearColor(0.008, 0.014, 0.028, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    const eye = this.camera(frame.state, t);
    lookAt(this.view, eye, [0, 0, 0], [0, 1, 0]);
    perspective(this.proj, (42 * Math.PI) / 180, this.width / this.height, 0.1, 100);

    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);

    const u = this.uniforms;
    gl.uniformMatrix4fv(u.uProj, false, this.proj);
    gl.uniformMatrix4fv(u.uView, false, this.view);
    gl.uniform1f(u.uTime, t);
    gl.uniform1f(u.uDpr, this.dpr);
    gl.uniform1f(u.uMorph, frame.morph);
    gl.uniform1f(u.uHomeMode, frame.homeMode);
    gl.uniform1f(u.uHomeLevel, frame.homeLevel);
    gl.uniform1f(u.uPulse, this.pulse);
    gl.uniform1f(u.uAudio, frame.audio);
    gl.uniform1f(u.uPerLayer, this.perLayer);
    gl.uniform4fv(u.uState, frame.state);
    gl.uniform1fv(u.uWA, frame.wa);
    gl.uniform1fv(u.uWB, frame.wb);
    // 64 段音波只有黑胶形态用得上，其它形态不必每帧上传
    if (frame.wa[5] + frame.wb[5] > 1e-3) gl.uniform1fv(u.uBands, this.bands);
    gl.uniform3fv(u.uAccent, this.accent);
    gl.uniform3fv(u.uAccent2, this.accent2);
    gl.uniform3fv(u.uLightColor, frame.lightColor || this.lightColor);
    gl.uniform1f(u.uLightPower, typeof frame.lightPower === 'number' ? frame.lightPower : this.lightPower);

    gl.drawArrays(gl.POINTS, 0, this.count);
    gl.bindVertexArray(null);
  }

  setBands(bands) {
    this.bands = bands;
  }

  /** 运行时改实际绘制的粒子数（着色器按 gl_VertexID 生成，改数量不需要重建缓冲）。 */
  setCount(count) {
    const n = Math.max(3, Math.round(count / 3) * 3);  // 三层均分
    this.count = n;
    this.perLayer = n / 3;
  }

  kickPulse() {
    this.pulse = 1;
  }

  updatePulse(dt) {
    this.pulse = Math.max(0, this.pulse - dt * 1.6);
  }
}

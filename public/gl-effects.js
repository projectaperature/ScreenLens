// Ultra-lightweight native 32-bit RGBA WebGL2 shaders for ScreenLens.
// Zero video decoding, zero YUV 4:2:0 desaturation, zero CPU frame math.

const QUAD_VS = `#version 300 es
layout(location = 0) in vec2 aPos;
layout(location = 1) in vec2 aUv;
out vec2 vUv;
void main() {
  vUv = aUv;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

// Calm, vivid, full-gamut analytical SDF optical prism ribbons with soft
// saturation-preserving tone curve (keeps amber/cyan/violet lush without
// blowing out to harsh pure white behind the buttons).
const PRISM_FS = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform float uTime;
uniform float uEnergy;
uniform float uPulse;
uniform vec2 uResolution;

const float PI = 3.14159265359;

float ribbonBand(float u, float v, float freq, float speed, float phase, float yBias, float baseThick, float amp) {
  float env = pow(max(0.0, sin(u * PI)), 1.35);
  float arch = (sin(u * PI) * 0.085) - 0.015;
  float w1 = sin(u * PI * freq + uTime * speed + phase);
  float w2 = sin(u * PI * (freq * 1.45) - uTime * (speed * 0.85) + phase * 1.5);
  float vib = uEnergy > 0.005
    ? sin(u * PI * 3.0 + uTime * 7.5 + uPulse + phase) * (0.06 * uEnergy)
    : 0.0;

  float center = 0.56 + yBias - arch + ((w1 * 0.78 + w2 * 0.22) * amp + vib) * env;
  float dist = abs(v - center);

  float thick = max(0.004, baseThick * env * (0.86 + 0.14 * sin(u * PI * 1.8 - uTime * speed + phase)));
  float core = exp(-pow(dist / thick, 2.0));
  float bloom = exp(-dist / (thick * 3.0)) * 0.42;

  float hFade = smoothstep(0.0, 0.18, u) * smoothstep(1.0, 0.82, u);
  return (core + bloom) * hFade;
}

void main() {
  float u = vUv.x;
  // v = 0 at top edge, 1 at bottom edge
  float v = 1.0 - vUv.y;

  float e = clamp(uEnergy, 0.0, 1.0);
  float amp = 0.085 + e * 0.125;
  float thickScale = 1.0 + e * 0.28;

  // Vivid full-gamut RGB palette + subdued warm-ivory core
  float bAmber  = ribbonBand(u, v, 1.25,  1.15, 0.25, -0.04, 0.044 * thickScale, amp);
  float bCyan   = ribbonBand(u, v, 1.50, -1.05, 1.80,  0.04, 0.044 * thickScale, amp);
  float bViolet = ribbonBand(u, v, 1.75,  0.95, 3.40,  0.015, 0.036 * thickScale, amp);
  float bCore   = ribbonBand(u, v, 1.15, -1.25, 0.95,  0.00, 0.019 * thickScale, amp * 0.92);

  // Subtle chromatic offset for real optical dispersion
  float bAmberShift  = ribbonBand(u + 0.006, v, 1.25,  1.15, 0.25, -0.04, 0.044 * thickScale, amp);
  float bCyanShift   = ribbonBand(u - 0.006, v, 1.50, -1.05, 1.80,  0.04, 0.044 * thickScale, amp);

  vec3 cAmber  = vec3(1.00, 0.54, 0.08) * (bAmber * 0.72 + bAmberShift * 0.28);
  vec3 cCyan   = vec3(0.05, 0.70, 1.00) * (bCyan  * 0.72 + bCyanShift  * 0.28);
  vec3 cViolet = vec3(0.76, 0.26, 1.00) * bViolet;
  vec3 cCore   = vec3(0.88, 0.80, 0.68) * bCore * 0.42;

  vec3 col = cAmber * (0.95 + e * 0.18)
           + cCyan  * (0.98 + e * 0.18)
           + cViolet * (0.86 + e * 0.18)
           + cCore;

  // Gentle vertical edge feather so glow never clips against crown bounds
  float vFade = smoothstep(0.0, 0.14, v) * smoothstep(1.0, 0.84, v);
  col *= vFade;

  // Saturation-preserving highlight rolloff (prevents harsh white blowout)
  float maxC = max(col.r, max(col.g, col.b));
  if (maxC > 0.0001) {
    float toneScale = maxC / (1.0 + maxC * 0.48);
    // Keep slightly richer saturation at high energy
    vec3 chroma = col / maxC;
    col = mix(col * (toneScale / maxC), chroma * min(0.95, toneScale * 1.16), 0.28);
  }

  float alpha = clamp(max(col.r, max(col.g, col.b)) * 1.18, 0.0, 1.0);
  fragColor = vec4(col * alpha, alpha);
}
`;

// Authentic per-pixel WebGL2 macOS Genie S-curve funnel warp shader
// (ported directly from our verified Remotion genie-warp.ts effect).
const GENIE_FS = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uSource;
uniform vec2 uResolution;
uniform float uProgress;
uniform float uNeckWidth;
uniform float uWaistBend;
uniform float uOpacity;

const float PI = 3.14159265359;

void main() {
  float p = clamp(uProgress, 0.0, 1.0);
  if (p <= 0.0001) {
    fragColor = texture(uSource, vUv) * uOpacity;
    return;
  }

  // yTop = 0.0 at top bezel edge, 1.0 at bottom of canvas
  float yTop = 1.0 - vUv.y;

  float pinch = smoothstep(0.0, 0.54, p);
  float slide = smoothstep(0.14, 1.0, p);
  float reach = max(0.025, 1.0 - slide * 0.96);
  float yNorm = yTop / reach;

  float botMask = 1.0 - smoothstep(reach - 1.5 / max(uResolution.y, 1.0), reach + 0.5 / max(uResolution.y, 1.0), yTop);
  float srcYTop = mix(yNorm, mix(slide * 0.68, 1.0, yNorm), pinch);

  float topW = mix(1.0, uNeckWidth, smoothstep(0.0, 0.52, p));
  float botW = mix(1.0, uNeckWidth * 1.6, smoothstep(0.36, 1.0, p));
  float yClamped = clamp(yNorm, 0.0, 1.0);
  float sCurve = 0.5 - 0.5 * cos(PI * yClamped);
  float waist = 1.0 - sin(PI * yClamped) * sin(PI * p) * uWaistBend;
  float scaleX = max(0.005, mix(topW, botW, sCurve) * waist);
  float srcX = 0.5 + (vUv.x - 0.5) / scaleX;

  vec2 srcUv = vec2(srcX, 1.0 - srcYTop);
  vec2 edgeDist = min(srcUv, 1.0 - srcUv) * uResolution;
  vec2 coverage = clamp(edgeDist + 0.5, 0.0, 1.0);

  fragColor = texture(uSource, srcUv) * coverage.x * coverage.y * botMask * uOpacity;
}
`;

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function createProgram(gl, vsSrc, fsSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  return program;
}

function createQuadVao(gl) {
  const vao = gl.createVertexArray();
  const vbo = gl.createBuffer();
  if (!vao || !vbo) return null;
  gl.bindVertexArray(vao);
  const quad = new Float32Array([
    -1, -1, 0, 0,
     1, -1, 1, 0,
    -1,  1, 0, 1,
     1,  1, 1, 1,
  ]);
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
  gl.bindVertexArray(null);
  return { vao, vbo };
}

function getGl2(canvas) {
  if (!canvas) return null;
  try {
    return canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'low-power',
    });
  } catch {
    return null;
  }
}

export function createPrismRenderer(canvas) {
  const gl = getGl2(canvas);
  if (!gl) {
    // Graceful minimal 2D fallback if WebGL2 is unavailable
    const ctx = canvas?.getContext('2d');
    if (!ctx) return null;
    let cw = 0;
    let ch = 0;
    return {
      isWebGL2: false,
      resize(logicalW, logicalH) {
        const w = Math.max(1, Math.round(logicalW));
        const h = Math.max(1, Math.round(logicalH));
        if (w === cw && h === ch) return;
        cw = w;
        ch = h;
        canvas.width = w;
        canvas.height = h;
      },
      render(timeSec, energy) {
        if (!cw || !ch) return;
        ctx.clearRect(0, 0, cw, ch);
        const grad = ctx.createLinearGradient(0, 0, cw, 0);
        grad.addColorStop(0, 'rgba(255,140,20,0)');
        grad.addColorStop(0.3, `rgba(255,146,24,${(0.6 + energy * 0.25).toFixed(2)})`);
        grad.addColorStop(0.55, `rgba(14,180,255,${(0.65 + energy * 0.25).toFixed(2)})`);
        grad.addColorStop(0.8, `rgba(194,68,255,${(0.5 + energy * 0.25).toFixed(2)})`);
        grad.addColorStop(1, 'rgba(194,68,255,0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        const mid = ch * 0.52 + Math.sin(timeSec * 1.4) * 2.5;
        ctx.ellipse(cw * 0.5, mid, cw * 0.44, 4 + energy * 3.5, 0, 0, Math.PI * 2);
        ctx.fill();
      },
      destroy() {},
    };
  }

  const onContextLost = (e) => { e.preventDefault(); };
  canvas.addEventListener('webglcontextlost', onContextLost);

  const program = createProgram(gl, QUAD_VS, PRISM_FS);
  const quad = program ? createQuadVao(gl) : null;
  if (!program || !quad) return null;

  const uTime = gl.getUniformLocation(program, 'uTime');
  const uEnergy = gl.getUniformLocation(program, 'uEnergy');
  const uPulse = gl.getUniformLocation(program, 'uPulse');
  const uResolution = gl.getUniformLocation(program, 'uResolution');

  let curW = 0;
  let curH = 0;

  return {
    isWebGL2: true,
    resize(logicalW, logicalH) {
      const dpr = Math.min(1.5, window.devicePixelRatio || 1);
      const pw = Math.max(1, Math.round(logicalW * dpr));
      const ph = Math.max(1, Math.round(logicalH * dpr));
      if (pw === curW && ph === curH) return;
      curW = pw;
      curH = ph;
      canvas.width = pw;
      canvas.height = ph;
      gl.viewport(0, 0, pw, ph);
    },
    render(timeSec, energy, pulsePhase = 0) {
      if (!curW || !curH || gl.isContextLost()) return;
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(program);
      if (uTime) gl.uniform1f(uTime, timeSec);
      if (uEnergy) gl.uniform1f(uEnergy, energy);
      if (uPulse) gl.uniform1f(uPulse, pulsePhase);
      if (uResolution) gl.uniform2f(uResolution, curW, curH);
      gl.bindVertexArray(quad.vao);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindVertexArray(null);
    },
    destroy() {
      canvas.removeEventListener('webglcontextlost', onContextLost);
      gl.deleteBuffer(quad.vbo);
      gl.deleteVertexArray(quad.vao);
      gl.deleteProgram(program);
    },
  };
}

// Draws the exact 2x compact ScreenLens dome (224x78 -> 448x156 centered inside 640x240)
// once into an offscreen 2D canvas, uploads to GPU, then wipes the 2D canvas.
function buildDomeTextureCanvas() {
  const W = 640;
  const H = 240;
  const off = document.createElement('canvas');
  off.width = W;
  off.height = H;
  const ctx = off.getContext('2d');
  if (!ctx) return null;

  const domeW = 448;
  const domeH = 156;
  const dx = (W - domeW) / 2; // 96
  const r = 52; // 26px @ 2x
  const f = 28; // 14px @ 2x concave bezel fillet

  // Left concave bezel fillet
  ctx.fillStyle = 'rgba(0, 0, 0, 0.94)';
  ctx.beginPath();
  ctx.moveTo(dx - f + 2, 0);
  ctx.lineTo(dx + 2, 0);
  ctx.lineTo(dx + 2, f);
  ctx.arc(dx - f + 2, f, f, 0, -Math.PI / 2, true);
  ctx.closePath();
  ctx.fill();

  // Right concave bezel fillet
  ctx.beginPath();
  ctx.moveTo(dx + domeW + f - 2, 0);
  ctx.lineTo(dx + domeW - 2, 0);
  ctx.lineTo(dx + domeW - 2, f);
  ctx.arc(dx + domeW + f - 2, f, f, Math.PI, -Math.PI / 2, false);
  ctx.closePath();
  ctx.fill();

  // Dome rounded-bottom path
  const traceDome = () => {
    ctx.beginPath();
    ctx.moveTo(dx, 0);
    ctx.lineTo(dx + domeW, 0);
    ctx.lineTo(dx + domeW, domeH - r);
    ctx.arcTo(dx + domeW, domeH, dx + domeW - r, domeH, r);
    ctx.lineTo(dx + r, domeH);
    ctx.arcTo(dx, domeH, dx, domeH - r, r);
    ctx.closePath();
  };

  // Fill obsidian-to-half-transparent glass gradient
  ctx.save();
  traceDome();
  ctx.clip();

  const bg = ctx.createLinearGradient(0, 0, 0, domeH);
  bg.addColorStop(0.0, 'rgba(0, 0, 0, 0.94)');
  bg.addColorStop(0.28, 'rgba(3, 5, 9, 0.86)');
  bg.addColorStop(0.58, 'rgba(8, 10, 16, 0.56)');
  bg.addColorStop(1.0, 'rgba(14, 17, 24, 0.44)');
  ctx.fillStyle = bg;
  ctx.fillRect(dx, 0, domeW, domeH);

  // Vivid amber / cyan / violet prism glow inside crown (matches GLSL shader)
  ctx.globalCompositeOperation = 'lighter';

  const drawGlowArc = (cx, cy, rx, ry, color) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(rx, ry);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    g.addColorStop(0, color);
    g.addColorStop(0.45, color.replace(/[\d.]+\)$/, '0.32)'));
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  drawGlowArc(dx + domeW * 0.36, 36, 155, 19, 'rgba(255, 146, 24, 0.72)');
  drawGlowArc(dx + domeW * 0.60, 40, 160, 19, 'rgba(16, 182, 255, 0.74)');
  drawGlowArc(dx + domeW * 0.50, 38, 130, 15, 'rgba(194, 68, 255, 0.52)');
  drawGlowArc(dx + domeW * 0.49, 36, 100, 9, 'rgba(226, 206, 175, 0.34)');

  ctx.globalCompositeOperation = 'source-over';

  // Curved optical rim highlight
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.34)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.ellipse(dx + domeW * 0.5, 58, domeW * 0.36, 14, 0, Math.PI * 1.08, Math.PI * 1.92);
  ctx.stroke();

  // Bottom liquid sheen
  const sheen = ctx.createRadialGradient(
    dx + domeW * 0.5, domeH, 4,
    dx + domeW * 0.5, domeH, domeW * 0.36
  );
  sheen.addColorStop(0, 'rgba(255, 255, 255, 0.24)');
  sheen.addColorStop(0.55, 'rgba(110, 195, 255, 0.08)');
  sheen.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = sheen;
  ctx.fillRect(dx, domeH - 36, domeW, 36);

  ctx.restore();

  // Crisp 1px @ 2x outer glass border (skip top edge)
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(dx + domeW, 0);
  ctx.lineTo(dx + domeW, domeH - r);
  ctx.arcTo(dx + domeW, domeH, dx + domeW - r, domeH, r);
  ctx.lineTo(dx + r, domeH);
  ctx.arcTo(dx, domeH, dx, domeH - r, r);
  ctx.lineTo(dx, 0);
  ctx.stroke();

  return off;
}

export function createGenieRenderer(canvas) {
  const gl = getGl2(canvas);
  if (!gl) return null;

  const onContextLost = (e) => { e.preventDefault(); };
  canvas.addEventListener('webglcontextlost', onContextLost);

  const program = createProgram(gl, QUAD_VS, GENIE_FS);
  const quad = program ? createQuadVao(gl) : null;
  if (!program || !quad) return null;

  const W = 640;
  const H = 240;
  canvas.width = W;
  canvas.height = H;
  gl.viewport(0, 0, W, H);

  const texture = gl.createTexture();
  const off = buildDomeTextureCanvas();
  if (!texture || !off) return null;

  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, off);
  gl.bindTexture(gl.TEXTURE_2D, null);

  // Immediately release offscreen 2D canvas memory
  off.width = 0;
  off.height = 0;

  const uSource = gl.getUniformLocation(program, 'uSource');
  const uResolution = gl.getUniformLocation(program, 'uResolution');
  const uProgress = gl.getUniformLocation(program, 'uProgress');
  const uNeckWidth = gl.getUniformLocation(program, 'uNeckWidth');
  const uWaistBend = gl.getUniformLocation(program, 'uWaistBend');
  const uOpacity = gl.getUniformLocation(program, 'uOpacity');

  return {
    isReady: true,
    render(progress, opacity = 1) {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(program);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      if (uSource) gl.uniform1i(uSource, 0);
      if (uResolution) gl.uniform2f(uResolution, W, H);
      if (uProgress) gl.uniform1f(uProgress, progress);
      if (uNeckWidth) gl.uniform1f(uNeckWidth, 0.10);
      if (uWaistBend) gl.uniform1f(uWaistBend, 0.12);
      if (uOpacity) gl.uniform1f(uOpacity, opacity);
      gl.bindVertexArray(quad.vao);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindVertexArray(null);
      gl.bindTexture(gl.TEXTURE_2D, null);
    },
    clear() {
      if (gl.isContextLost()) return;
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    },
    destroy() {
      canvas.removeEventListener('webglcontextlost', onContextLost);
      gl.deleteTexture(texture);
      gl.deleteBuffer(quad.vbo);
      gl.deleteVertexArray(quad.vao);
      gl.deleteProgram(program);
    },
  };
}

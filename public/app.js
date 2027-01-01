'use strict';
const $ = id => document.getElementById(id);
const canvas = $('canvas'), ctx = canvas.getContext('2d');
const TRACKS = [['text', 'Titles'], ['overlay', 'Overlay'], ['video', 'Video'], ['audio', 'Music']];
const DRAW_ORDER = ['video', 'overlay', 'text'];

let project = { ratio: '16:9', clips: [], media: {} };
let selected = null, time = 0, playing = false, last = 0, pps = 50;
const past = [], future = [];
const players = new Map(); // clip id -> media element

const uid = () => Math.random().toString(36).slice(2, 10);
const total = () => project.clips.reduce((m, c) => Math.max(m, c.start + c.duration), 0);
const sel = () => project.clips.find(c => c.id === selected);
const fmt = t => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
const active = c => time >= c.start && time < c.start + c.duration;

function toast(msg) {
  const el = $('toast');
  el.textContent = msg; el.style.display = 'block';
  clearTimeout(toast.t); toast.t = setTimeout(() => (el.style.display = 'none'), 3000);
}

const NOT_RUNNING = 'Start the app with start.bat (or "npm start") and open the address shown in the black window. Do not use Live Server and do not open index.html directly.';

// Checks that this page really comes from the CutStudio server.
async function checkServer() {
  try {
    const res = await fetch('/api/health');
    if (res.status === 401) return true; // server is there and wants the access key
    const d = await res.json().catch(() => null);
    return !!(d && d.app === 'cutstudio');
  } catch { return false; }
}

let accessKeyPromise = null;
async function api(url, options = {}) {
  const res = await fetch(url, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && data.error === 'Wrong access key') {
      if (!accessKeyPromise) accessKeyPromise = (async () => {
        const key = prompt('Enter the access key');
        if (!key) return false;
        const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) });
        if (!r.ok) { const e = await r.json().catch(() => ({})); toast(e.error || 'Wrong access key'); return false; }
        return true;
      })().finally(() => { accessKeyPromise = null; });
      const ok = await accessKeyPromise;
      if (ok) return api(url, options);
    }
    throw new Error(data.error || `Request failed (code ${res.status}). ${NOT_RUNNING}`);
  }
  return data;
}

// ---------- History ----------
const snapshot = () => JSON.stringify({ ratio: project.ratio, bg: project.bg || '#000000', clips: project.clips });
function commit() { past.push(snapshot()); if (past.length > 100) past.shift(); future.length = 0; }
function travel(from, to) {
  if (!from.length) return;
  to.push(snapshot());
  try { Object.assign(project, JSON.parse(from.pop())); }
  catch { toast('Could not undo/redo this step.'); return; }
  refresh();
}

// ---------- Clips ----------
function addClip(track, extra) {
  commit();
  const end = project.clips.filter(c => c.track === track).reduce((m, c) => Math.max(m, c.start + c.duration), 0);
  const clip = {
    id: uid(), track, start: track === 'video' ? end : time, duration: 5, offset: 0, speed: 1, volume: 1,
    fadeIn: 0, fadeOut: 0, ...FX.FILTERS.Original, scale: 1, x: 0, y: 0, opacity: 1, effect: 'none', anim: 'none', animOut: 'none', trans: 'none', transDur: 0.6, ...extra
  };
  project.clips.push(clip);
  selected = clip.id;
  refresh();
}

function addMedia(m, track) {
  track = track || (m.kind === 'audio' ? 'audio' : 'video');
  const extra = { mediaId: m.id, duration: Math.max(0.1, m.duration) };
  if (track === 'overlay') extra.scale = 0.4;
  addClip(track, extra);
}

function split() {
  const c = sel();
  if (!c || time <= c.start + 0.1 || time >= c.start + c.duration - 0.1) return toast('Select a clip and move the red line inside it');
  commit();
  const first = time - c.start;
  const second = { ...c, id: uid(), keys: (c.keys || []).map(k => ({ ...k, t: k.t - first })), start: time, duration: c.duration - first, offset: c.offset + first * c.speed, fadeIn: 0, anim: 'none', trans: 'none' };
  c.duration = first; c.fadeOut = 0; c.animOut = 'none';
  project.clips.push(second);
  selected = second.id;
  refresh();
}

function duplicate() {
  const c = sel();
  if (!c) return;
  commit();
  const copy = { ...c, id: uid(), start: c.start + c.duration };
  project.clips.push(copy);
  selected = copy.id;
  refresh();
}

function remove() {
  if (!sel()) return;
  commit();
  project.clips = project.clips.filter(c => c.id !== selected);
  selected = null;
  refresh();
}

// ---------- Preview ----------
function mediaUrl(id) { return '/media/' + encodeURIComponent(String(id || '')); }

function player(c) {
  const m = project.media[c.mediaId];
  if (!m) return null;
  let el = players.get(c.id);
  if (!el) {
    if (m.kind === 'image') {
      el = new Image(); el.onload = draw;
      el.onerror = () => { players.delete(c.id); toast('A photo could not be loaded.'); };
    } else {
      el = document.createElement(m.kind === 'audio' ? 'audio' : 'video');
      el.preload = 'auto'; el.playsInline = true; el.crossOrigin = 'anonymous';
      el.addEventListener('seeked', draw); el.addEventListener('loadeddata', draw);
      el.addEventListener('error', () => { players.delete(c.id); toast('A media file could not be loaded.'); });
    }
    el.src = mediaUrl(m.preview || c.mediaId);
    players.set(c.id, el);
  }
  return el;
}

function syncPlayers() {
  const info = FX.layout(project.clips);
  const shown = c => time >= c.start && time < c.start + c.duration + (info[c.id]?.hold || 0);
  for (const c of project.clips) {
    if (c.track === 'text') continue;
    const el = player(c);
    if (!el || el.tagName === 'IMG') continue;
    const m = project.media[c.mediaId];
    if (!m) continue;
    if (!shown(c)) { if (!el.paused) el.pause(); continue; }
    const want = Math.min((c.offset || 0) + (time - c.start) * (c.speed || 1), (m.duration || 1e9) - 0.04);
    const past = time >= c.start + c.duration; // only held under a transition
    el.playbackRate = c.speed || 1;
    el.volume = past ? 0 : Math.min(1, Math.max(0, (c.volume ?? 1) * soundAlpha(c)));
    if (Number.isFinite(want) && Math.abs(el.currentTime - want) > (playing ? 0.3 : 0.02)) el.currentTime = Math.max(0, want);
    if (playing && el.paused && !el.ended) el.play().catch(() => {});
    if (!playing && !el.paused) el.pause();
  }
  for (const [id, el] of players)
    if (el.pause && !project.clips.some(c => c.id === id)) { try { el.pause(); el.removeAttribute('src'); el.load?.(); } catch {} players.delete(id); }
}

function soundAlpha(c) {
  const t = time - c.start;
  let a = 1;
  if (c.fadeIn) a = Math.min(a, t / c.fadeIn);
  if (c.fadeOut) a = Math.min(a, (c.duration - t) / c.fadeOut);
  return Math.max(0, Math.min(1, a));
}

// ----- Colour and effects on the graphics card (works on phones too) -----
const glc = document.createElement('canvas');
const gl = glc.getContext('webgl', { premultipliedAlpha: false, preserveDrawingBuffer: true });
let program = null;
function setupGL() {
  const shader = (type, src) => { const sh = gl.createShader(type); gl.shaderSource(sh, src); gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) console.error(gl.getShaderInfoLog(sh)); return sh; };
  program = gl.createProgram();
  gl.attachShader(program, shader(gl.VERTEX_SHADER, 'attribute vec2 p;varying vec2 uv;void main(){uv=vec2(p.x+1.,1.-p.y)/2.;gl_Position=vec4(p,0,1);}'));
  gl.attachShader(program, shader(gl.FRAGMENT_SHADER, `precision highp float;varying vec2 uv;uniform sampler2D img;
    uniform vec3 gain,mixColor,keyColor;uniform mat3 m;uniform float contrast,lift,mixAmt,fx,seed,shadows,highlights,keyOn,similarity;uniform vec2 size;
    vec2 uvOf(vec3 c){return vec2(dot(c,vec3(-.1687,-.3313,.5)),dot(c,vec3(.5,-.4187,-.0813)));}
    float rnd(vec2 c){return fract(sin(dot(c,vec2(12.9898,78.233))+seed)*43758.5453);}
    void main(){vec2 p=uv;float s=min(size.x,size.y);
      if(fx==5.)p.x=p.x>.5?1.-p.x:p.x;
      if(fx==4.){float k=max(2.,floor(s/60.+.5));p=(floor(p*size/k)+.5)*k/size;}
      vec4 t=texture2D(img,p);vec3 c=t.rgb;
      if(fx==1.){c=vec3(0);for(int i=-4;i<=4;i++)for(int j=-4;j<=4;j++)c+=texture2D(img,p+vec2(i,j)*s*.004/size).rgb;c/=81.;}
      if(fx==9.){c=vec3(0);for(int i=-4;i<=4;i++)for(int j=-4;j<=4;j++)c+=texture2D(img,p+vec2(i,j)*.008).rgb;c/=81.;}
      if(keyOn>.5){float d=length(uvOf(c)-uvOf(keyColor))/1.41421;t.a*=clamp((d-similarity)/.08,0.,1.);}
      if(fx==8.){vec2 o2=vec2(s*.006/size.x,0);c.r=texture2D(img,p-o2).r;c.b=texture2D(img,p+o2).b;}
      if(fx==3.){vec2 o=vec2(s*.01/size.x,0);c.r=texture2D(img,p-o).r;c.b=texture2D(img,p+o).b;}
      c=clamp(c*gain,0.,1.);c=clamp((c-.5)*contrast+.5,0.,1.);c=c*(1.-lift)+lift;c=clamp(c+.9*shadows*c*(1.-c)*(1.-c)+.9*highlights*c*c*(1.-c),0.,1.);c=clamp(m*c,0.,1.);
      if(fx==6.)c=1.-c;
      if(fx==10.)c=min(floor(c*255./64.)*85./255.,1.);
      if(fx==11.)c=mix(c,1.-c,step(.5,c));
      if(fx==7.)c=clamp(mat3(.393,.349,.272,.769,.686,.534,.189,.168,.131)*c,0.,1.);
      if(fx==2.||fx==8.)c+=(rnd(floor(uv*size))-.5)*.14;
      gl_FragColor=vec4(mix(c,mixColor,mixAmt),t.a);}`));
  gl.linkProgram(program); gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const [k, v] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR]])
    gl.texParameteri(gl.TEXTURE_2D, k, v);
}
const FXNUM = { blur: 1, grain: 2, glitch: 3, pixel: 4, mirror: 5, invert: 6, sepia: 7, vhs: 8, blurbg: 9, posterize: 10, solarize: 11 };

function processed(el, c, w, h, mixColor, mixAmt) {
  if (!gl) return el;
  if (!program) setupGL();
  w = Math.max(2, Math.round(w)); h = Math.max(2, Math.round(h));
  if (glc.width !== w || glc.height !== h) { glc.width = w; glc.height = h; }
  gl.viewport(0, 0, w, h);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, el);
  const g = FX.grade(c), u = n => gl.getUniformLocation(program, n), m = g.matrix;
  gl.uniform3fv(u('gain'), g.gain); gl.uniform1f(u('contrast'), g.contrast); gl.uniform1f(u('lift'), g.lift);
  gl.uniformMatrix3fv(u('m'), false, [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]]);
  gl.uniform1f(u('fx'), FXNUM[c.effect] || 0); gl.uniform1f(u('seed'), time % 10);
  gl.uniform2f(u('size'), w, h); gl.uniform3fv(u('mixColor'), mixColor); gl.uniform1f(u('mixAmt'), mixAmt);
  gl.uniform1f(u('shadows'), g.shadows); gl.uniform1f(u('highlights'), g.highlights);
  const hex = c.chromaColor || '#00ff00';
  gl.uniform1f(u('keyOn'), c.chroma ? 1 : 0); gl.uniform1f(u('similarity'), c.similarity ?? 0.18);
  gl.uniform3fv(u('keyColor'), [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255));
  gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  return glc;
}

const solve = (expr, t) => expr ? new Function('t', 'const {sin,cos,abs,min,max,PI}=Math;return ' + expr)(t) : null;

// ----- Text design -----
const TEXT_STYLES = {
  Classic: { color: '#ffffff', stroke: '#000000', strokeW: 0.14 },
  'Bold Yellow': { color: '#ffe135', stroke: '#111111', strokeW: 0.22 },
  Neon: { color: '#ffffff', glow: '#00e5ff' }, 'Pink Glow': { color: '#fff0f8', glow: '#ff2d95' },
  'Black Box': { color: '#ffffff', box: '#000000cc' }, 'White Box': { color: '#111111', box: '#ffffff' },
  Sunset: { color: '#ffb347', color2: '#ff3d77', stroke: '#ffffff', strokeW: 0.1 },
  Ocean: { color: '#7df9ff', color2: '#2a6bff', stroke: '#04123a', strokeW: 0.16 },
  Shadow: { color: '#ffffff', shadow: '#000000' }, Sticker: { color: '#ffffff' },
  'Red Box': { color: '#ffffff', box: '#e11d48' }, 'Yellow Box': { color: '#111111', box: '#ffd60a' },
  Fire: { color: '#fff200', color2: '#ff3d00', glow: '#ff6a00' }, Ice: { color: '#ffffff', color2: '#7ec8ff', stroke: '#0b3d91', strokeW: 0.14 },
  Gold: { color: '#fff3b0', color2: '#c58a00', stroke: '#3a2600', strokeW: 0.12 }, 'Green Glow': { color: '#eaffea', glow: '#22ff66' },
  Comic: { color: '#ffffff', stroke: '#111111', strokeW: 0.2, depth: '#2563eb' }, Outline: { color: '#00000000', stroke: '#ffffff', strokeW: 0.08 },
  Candy: { color: '#ff9ad5', color2: '#8a7dff', stroke: '#ffffff', strokeW: 0.14 }, Minimal: { color: '#f5f5f5' }, '3D Pop': { color: '#ffffff', depth: '#e63946' }
};
const FONTS = { 'system-ui, sans-serif': 'Modern', 'Impact, Haettenschweiler, sans-serif': 'Impact', 'Georgia, serif': 'Elegant',
  '"Courier New", monospace': 'Typewriter', '"Comic Sans MS", "Comic Neue", cursive': 'Comic', 'Tahoma, "Noto Nastaliq Urdu", sans-serif': 'Urdu / Arabic' };

function paintText(g, c, W, H) {
  const style = TEXT_STYLES[c.style] || TEXT_STYLES.Classic;
  const size = (c.size || 0.09) * Math.min(W, H);
  g.font = `800 ${size}px ${c.font || 'system-ui, sans-serif'}`;
  g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
  if ('letterSpacing' in g) g.letterSpacing = `${(c.spacing || 0) * size}px`;
  const lines = [];
  for (const para of String(c.text).split('\n')) {
    let line = '';
    for (const word of para.split(' ')) {
      const next = line ? line + ' ' + word : word;
      if (line && g.measureText(next).width > W * 0.9) { lines.push(line); line = word; }
      else line = next;
    }
    lines.push(line);
  }
  lines.forEach((line, i) => {
    const y = H / 2 + (i - (lines.length - 1) / 2) * size * 1.3;
    const width = g.measureText(line).width;
    g.save();
    if (style.box) { g.fillStyle = style.box; g.fillRect(W / 2 - width / 2 - size * 0.3, y - size * 0.65, width + size * 0.6, size * 1.3); }
    let fill = c.color || style.color;
    if (style.color2 && !c.color) {
      fill = g.createLinearGradient(0, y - size / 2, 0, y + size / 2);
      fill.addColorStop(0, style.color); fill.addColorStop(1, style.color2);
    }
    if (style.depth) { g.fillStyle = style.depth; for (let d = Math.ceil(size * 0.1); d > 0; d--) g.fillText(line, W / 2 + d, y + d); }
    if (style.glow) { g.shadowColor = style.glow; g.shadowBlur = size * 0.45; g.fillStyle = style.glow; g.fillText(line, W / 2, y); g.fillText(line, W / 2, y); }
    if (style.shadow) { g.shadowColor = style.shadow; g.shadowBlur = size * 0.15; g.shadowOffsetX = g.shadowOffsetY = size * 0.08; }
    if (style.stroke) { g.strokeStyle = style.stroke; g.lineWidth = size * style.strokeW; g.strokeText(line, W / 2, y); }
    g.fillStyle = fill; g.fillText(line, W / 2, y);
    g.restore();
  });
}

function effectImage(type, W, H) {
  const cacheKey = `${type} ${W} ${H}`;
  if (overlayCache[cacheKey]) return overlayCache[cacheKey];
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  overlayCache[cacheKey] = cv;
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const unit = Math.min(W, H);
  if (type === 'snow') { g.fillStyle = '#fffd'; for (let i = 0; i < 160; i++) { g.beginPath(); g.arc(random() * W, random() * H, unit * (0.002 + random() * 0.006), 0, 7); g.fill(); } }
  else if (type === 'rain') { g.strokeStyle = '#cfe6ffaa'; g.lineWidth = unit * 0.002; for (let i = 0; i < 220; i++) { const x = random() * W, y = random() * H * 0.9; g.beginPath(); g.moveTo(x, y); g.lineTo(x - unit * 0.01, y + unit * 0.06); g.stroke(); } }
  else if (type === 'hearts') { g.textAlign = 'center'; g.textBaseline = 'middle'; for (let i = 0; i < 24; i++) { g.font = `${unit * (0.025 + random() * 0.035)}px sans-serif`; g.fillText('❤️', random() * W, H * 0.05 + random() * H * 0.9); } }
  else if (type === 'confetti') { const colours = ['#ff4d6d', '#ffd60a', '#22d3c5', '#4d7cff', '#b14dff']; for (let i = 0; i < 140; i++) { g.save(); g.translate(random() * W, random() * H); g.rotate(random() * 6); g.fillStyle = colours[i % 5]; g.fillRect(0, 0, unit * 0.014, unit * 0.007); g.restore(); } }
  else if (type === 'stars') { g.fillStyle = '#fff6b0'; g.textAlign = 'center'; for (let i = 0; i < 60; i++) { g.font = `${unit * (0.012 + random() * 0.03)}px sans-serif`; g.fillText('✦', random() * W, H * 0.04 + random() * H * 0.92); } }
  else if (type === 'bars') { g.fillStyle = '#000'; g.fillRect(0, 0, W, H * 0.11); g.fillRect(0, H * 0.89, W, H * 0.11 + 1); }
  else {
    const grad = g.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.3, W / 2, H / 2, Math.hypot(W, H) / 2);
    grad.addColorStop(0, '#0000'); grad.addColorStop(1, '#000d');
    g.fillStyle = grad; g.fillRect(0, 0, W, H);
  }
  return cv;
}
const textLayer = document.createElement('canvas'), cropper = document.createElement('canvas');
const overlayCache = {};

function draw() {
  const [rw, rh] = project.ratio.split(':').map(Number);
  const unit = 720 / Math.min(rw, rh);
  const W = Math.round(rw * unit), H = Math.round(rh * unit);
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  ctx.fillStyle = project.bg || '#000'; ctx.fillRect(0, 0, W, H);
  const info = FX.layout(project.clips);
  const list = project.clips.filter(c => c.track !== 'audio' && time >= c.start && time < c.start + c.duration + info[c.id].hold)
    .sort((a, b) => DRAW_ORDER.indexOf(a.track) - DRAW_ORDER.indexOf(b.track) || a.start - b.start);
  for (const c of list) {
    const t = time - c.start, extra = info[c.id], move = FX.motion(c, extra.in, 't');
    let alpha = c.track === 'text' ? 1 : c.opacity ?? 1;
    if (move.fadeIn) alpha *= Math.max(0, Math.min(1, t / move.fadeIn));
    if (move.fadeOut) alpha *= Math.max(0, Math.min(1, (c.duration - t) / move.fadeOut));
    let source, w, h;
    if (c.track === 'text') {
      textLayer.width = W; textLayer.height = H;
      paintText(textLayer.getContext('2d'), c, W, H);
      source = textLayer; w = W; h = H;
    } else {
      const el = player(c);
      let pic = el, sw = el && (el.videoWidth || el.naturalWidth), sh = el && (el.videoHeight || el.naturalHeight);
      if (!sw || (el.tagName === 'VIDEO' && el.readyState < 2)) continue;
      if (c.bgBlur && c.track === 'video') {
        const cover = Math.max(W / sw, H / sh);
        const blurred = processed(el, { ...FX.FILTERS.Original, effect: 'blurbg' }, W / 4, H / 4 * 1, [0, 0, 0], 0);
        ctx.drawImage(blurred, (W - sw * cover) / 2, (H - sh * cover) / 2, sw * cover, sh * cover);
      }
      const [l, r, tp, bt] = [c.cropL || 0, c.cropR || 0, c.cropT || 0, c.cropB || 0];
      if (l || r || tp || bt) {
        const cw = Math.round(sw * (1 - l - r)), ch = Math.round(sh * (1 - tp - bt));
        cropper.width = cw; cropper.height = ch;
        cropper.getContext('2d').drawImage(el, sw * l, sh * tp, cw, ch, 0, 0, cw, ch);
        pic = cropper; sw = cw; sh = ch;
      }
      const k = Math.min(W / sw, H / sh) * c.scale;
      w = sw * k; h = sh * k;
      let mixColor = [0, 0, 0], mixAmt = 0;
      const tint = (type, amount) => { mixColor = type === 'white' ? [1, 1, 1] : [0, 0, 0]; mixAmt = Math.max(mixAmt, Math.min(1, Math.max(0, amount))); };
      if (extra.in && (extra.in.type === 'black' || extra.in.type === 'white')) tint(extra.in.type, 1 - t / extra.in.d);
      if (extra.out && t > c.duration - extra.out.d) tint(extra.out.type, (t - c.duration + extra.out.d) / extra.out.d);
      source = processed(pic, c, w, h, mixColor, c.effect === 'strobe' && t % 0.5 < 0.1 ? (mixColor = [1, 1, 1], 0.6) : mixAmt);
    }
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(W / 2 + (c.x + (solve(move.x, t) || 0)) * W, H / 2 + (c.y + (solve(move.y, t) || 0)) * H);
    if (move.z) { const z = solve(move.z, t); ctx.scale(z, z); }
    if (move.rot) ctx.rotate(solve(move.rot, t));
    if (move.wipe && t < move.wipe.d) {
      const p = t / move.wipe.d, type = move.wipe.type;
      ctx.beginPath();
      if (type === 'wipe-right') ctx.rect(-w / 2, -h / 2, w * p, h);
      else if (type === 'wipe-left') ctx.rect(w / 2 - w * p, -h / 2, w * p, h);
      else if (type === 'wipe-down') ctx.rect(-w / 2, -h / 2, w, h * p);
      else if (type === 'split') ctx.rect(-w / 2 * p, -h / 2, w * p, h);
      else if (type === 'wipe-up') ctx.rect(-w / 2, h / 2 - h * p, w, h * p);
      else if (type === 'split-v') ctx.rect(-w / 2, -h / 2 * p, w, h * p);
      else if (type === 'box') ctx.rect(-w / 2 * p, -h / 2 * p, w * p, h * p);
      else if (type === 'diamond') { ctx.moveTo(0, -h * p); ctx.lineTo(w * p, 0); ctx.lineTo(0, h * p); ctx.lineTo(-w * p, 0); }
      else ctx.arc(0, 0, Math.hypot(w, h) / 2 * p, 0, Math.PI * 2);
      ctx.clip();
    }
    if (c.circle && c.track !== 'text') { ctx.beginPath(); ctx.arc(0, 0, Math.min(w, h) / 2, 0, Math.PI * 2); ctx.clip(); }
    if (c.track !== 'text') ctx.scale(c.flip ? -1 : 1, c.flipV ? -1 : 1);
    ctx.drawImage(source, -w / 2, -h / 2, w, h);
    ctx.restore();
    if (c.track !== 'text' && (c.effect === 'vignette' || c.effect === 'bars')) ctx.drawImage(effectImage(c.effect, W, H), 0, 0);
    const falling = { snow: 0.12, rain: 1.4, hearts: 0.18, confetti: 0.3, stars: 0.06 }[c.effect];
    if (falling && c.track !== 'text') {
      const img = effectImage(c.effect, W, H), y = (t * falling * H) % H;
      ctx.drawImage(img, 0, y); ctx.drawImage(img, 0, y - H);
    }
  }
  $('time').textContent = `${fmt(time)} / ${fmt(total())}`;
  const head = $('head');
  if (head) head.style.left = `${64 + time * pps}px`;
}

function seek(t) { time = Math.max(0, Math.min(t, total())); syncPlayers(); draw(); }
function setPlaying(on) {
  if (on && !total()) return;
  if (on && time >= total() - 0.05) time = 0;
  playing = on; last = performance.now();
  $('play').textContent = on ? '⏸' : '▶';
  syncPlayers();
  if (on) requestAnimationFrame(tick);
}
function tick(now) {
  if (!playing) return;
  time += Math.max(0, now - last) / 1000; last = now;
  if (time >= total()) { time = total(); setPlaying(false); }
  else { syncPlayers(); requestAnimationFrame(tick); }
  draw();
}

// ---------- Timeline ----------
function drag(e, onMove, onEnd) {
  const x0 = e.clientX;
  const move = ev => onMove(ev.clientX - x0, ev);
  const up = () => {
    removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up);
    if (onEnd) onEnd();
  };
  addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
}

function clipLabel(c) {
  return c.track === 'text' ? c.text : project.media[c.mediaId]?.name || 'Missing file';
}

function placeClip(el, c) {
  el.style.left = c.start * pps + 'px';
  el.style.width = Math.max(8, c.duration * pps) + 'px';
}

function renderTimeline() {
  const tl = $('timeline');
  const length = Math.max(total() + 10, 30);
  tl.innerHTML = '';
  tl.style.width = 64 + length * pps + 'px';

  const ruler = document.createElement('div');
  ruler.className = 'ruler';
  const step = pps < 25 ? 10 : pps < 60 ? 5 : 1;
  for (let s = 0; s < length; s += step) {
    const t = document.createElement('div');
    t.className = 'tick'; t.style.left = s * pps + 'px'; t.textContent = s + 's';
    ruler.append(t);
  }
  ruler.onpointerdown = e => {
    setPlaying(false);
    const at = ev => seek((ev.clientX - ruler.getBoundingClientRect().left) / pps);
    at(e); drag(e, (_, ev) => at(ev));
  };
  tl.append(ruler);

  for (const [key, title] of TRACKS) {
    const row = document.createElement('div');
    row.className = 'track';
    const label = document.createElement('div');
    label.className = 'label'; label.textContent = title;
    row.append(label);
    const lane = document.createElement('div');
    lane.style.cssText = 'position:absolute;left:0;top:0;bottom:0;right:0';
    row.append(lane);
    for (const c of project.clips.filter(c => c.track === key)) {
      const el = document.createElement('div');
      el.className = `clip ${key}${c.id === selected ? ' sel' : ''}`;
      el.textContent = clipLabel(c);
      placeClip(el, c);
      for (const side of ['l', 'r']) {
        const h = document.createElement('i');
        h.className = 'handle ' + side;
        h.onpointerdown = e => { e.stopPropagation(); trim(e, c, el, side); };
        el.append(h);
      }
      el.onpointerdown = e => move(e, c, el);
      lane.append(el);
      const joined = (key === 'video' || key === 'overlay') && project.clips.some(p => p !== c && p.track === key && Math.abs(p.start + p.duration - c.start) < 0.05);
      if (joined) {
        const cut = document.createElement('button');
        cut.className = 'cut' + (c.trans !== 'none' ? ' on' : '');
        cut.textContent = c.trans !== 'none' ? '⧓' : '+';
        cut.title = 'Transition';
        cut.style.left = c.start * pps + 'px';
        cut.onclick = () => { selected = c.id; seek(c.start); renderTimeline(); renderProps(); showTab('transitions'); };
        lane.append(cut);
      }
    }
    tl.append(row);
  }
  const head = document.createElement('div');
  head.id = 'head';
  tl.append(head);
}

function select(c, el) {
  selected = c.id;
  if (tab !== 'media') setTimeout(renderCards);
  document.querySelectorAll('.clip').forEach(n => n.classList.remove('sel'));
  el.classList.add('sel');
  renderProps();
}

function move(e, c, el) {
  select(c, el);
  const start = c.start; let changed = false;
  drag(e, dx => {
    if (!changed && Math.abs(dx) < 4) return;
    if (!changed) { commit(); changed = true; }
    let next = Math.max(0, start + dx / pps);
    // Snap to the edges of other clips.
    for (const o of project.clips.filter(o => o.id !== c.id)) {
      for (const edge of [o.start, o.start + o.duration]) {
        if (Math.abs(next - edge) * pps < 8) next = edge;
        if (Math.abs(next + c.duration - edge) * pps < 8) next = Math.max(0, edge - c.duration);
      }
    }
    c.start = next; placeClip(el, c); seek(time);
  }, () => changed && refresh());
}

function trim(e, c, el, side) {
  select(c, el);
  const was = { ...c }, m = project.media[c.mediaId];
  const limited = m && m.kind !== 'image';
  commit();
  drag(e, dx => {
    let d = dx / pps;
    if (side === 'l') {
      d = Math.max(-was.start, limited ? -was.offset / was.speed : -was.start, Math.min(d, was.duration - 0.2));
      c.start = was.start + d; c.duration = was.duration - d;
      if (limited) c.offset = was.offset + d * was.speed;
    } else {
      const max = limited ? (m.duration - was.offset) / was.speed : 7200;
      c.duration = Math.max(0.2, Math.min(max, was.duration + d));
    }
    placeClip(el, c); seek(time);
  }, refresh);
}

// ---------- Properties panel ----------
function renderProps() {
  const box = $('props'), c = sel();
  box.innerHTML = '';
  if (!c) { box.innerHTML = '<p class="hint">Select a clip on the timeline to edit it.</p>'; return; }
  const m = project.media[c.mediaId];
  const title = text => { const h = document.createElement('h4'); h.textContent = text; box.append(h); };

  const field = (label, el, parse) => {
    const wrap = document.createElement('label');
    wrap.append(label, el);
    let dirty = false;
    el.addEventListener('input', () => {
      if (!dirty) { commit(); dirty = true; }
      parse(el.type === 'checkbox' ? el.checked : el.value); draw(); syncPlayers();
    });
    el.addEventListener('change', () => { dirty = false; renderTimeline(); draw(); });
    box.append(wrap);
    return el;
  };
  const range = (label, key, min, max, step, fallback = 0) => {
    const el = document.createElement('input');
    Object.assign(el, { type: 'range', min, max, step });
    el.value = c[key] ?? fallback;
    field(label, el, v => (c[key] = Number(v)));
  };
  const choice = (label, value, options, apply) => {
    const el = document.createElement('select');
    for (const [v, t] of Object.entries(options)) el.add(new Option(t, v));
    el.value = value;
    field(label, el, apply);
  };
  const check = (label, key) => {
    const el = document.createElement('input');
    el.type = 'checkbox'; el.checked = !!c[key];
    field(label, el, v => (c[key] = v));
  };

  if (c.track === 'text') {
    title('Text');
    const t = document.createElement('textarea');
    t.value = c.text; t.rows = 2; t.dir = 'auto';
    field('Words (emoji work too)', t, v => (c.text = v));
    choice('Design', c.style || 'Classic', Object.fromEntries(Object.keys(TEXT_STYLES).map(k => [k, k])), v => { c.style = v; c.color = ''; });
    choice('Font', c.font || Object.keys(FONTS)[0], FONTS, v => (c.font = v));
    const col = document.createElement('input');
    const st = TEXT_STYLES[c.style || 'Classic'] || TEXT_STYLES.Classic;
    col.type = 'color'; col.value = c.color || st.color;
    field('Own colour', col, v => (c.color = v));
    range('Text size', 'size', 0.04, 0.4, 0.005);
    range('Letter spacing', 'spacing', 0, 0.4, 0.01);
    choice('Loop animation', c.effect || 'none', { none: 'None', pulse: 'Pulse', float: 'Float', swing: 'Swing', shake: 'Shake' }, v => (c.effect = v));
  }
  if (c.track !== 'audio') {
    title('Animation');
    choice('In', c.anim || 'none', FX.ANIM_IN, v => (c.anim = v));
    choice('Out', c.animOut || 'none', FX.ANIM_OUT, v => (c.animOut = v));
    range('Position left / right', 'x', -0.5, 0.5, 0.01);
    range('Position up / down', 'y', -0.5, 0.5, 0.01);
    range('Rotate (degrees)', 'rotate', -180, 180, 1);
    keyframeEditor(box, c);
  }
  if (c.track === 'video' || c.track === 'overlay') {
    title('Colour grading');
    range('Brightness', 'brightness', 0.3, 1.7, 0.05, 1);
    range('Contrast', 'contrast', 0.3, 1.7, 0.05, 1);
    range('Saturation', 'saturation', 0, 2, 0.05, 1);
    range('Temperature (cool / warm)', 'temp', -1, 1, 0.05);
    range('Tint (green / pink)', 'tint', -1, 1, 0.05);
    range('Hue', 'hue', -180, 180, 2);
    range('Matte fade', 'fade', 0, 0.3, 0.01);
    range('Exposure', 'exposure', -1, 1, 0.05);
    range('Highlights', 'highlights', -1, 1, 0.05);
    range('Shadows', 'shadows', -1, 1, 0.05);
    title('Clip');
    range('Size', 'scale', 0.1, 3, 0.05, 1);
    range('Opacity', 'opacity', 0, 1, 0.05, 1);
    check('Mirror (flip horizontally)', 'flip');
    check('Flip vertically', 'flipV');
    check('Circle mask', 'circle');
    if (c.track === 'video') check('Blurred background', 'bgBlur');
    range('Crop left', 'cropL', 0, 0.45, 0.01); range('Crop right', 'cropR', 0, 0.45, 0.01);
    range('Crop top', 'cropT', 0, 0.45, 0.01); range('Crop bottom', 'cropB', 0, 0.45, 0.01);
    check('Green screen (chroma key)', 'chroma');
    const key = document.createElement('input');
    key.type = 'color'; key.value = c.chromaColor || '#00ff00';
    field('Colour to remove', key, v => (c.chromaColor = v));
    range('Removal strength', 'similarity', 0.02, 0.5, 0.01, 0.18);
    check('✨ Enhance (clean + sharpen, seen in export)', 'enhance');
  }
  range('Fade in (seconds)', 'fadeIn', 0, 3, 0.1);
  range('Fade out (seconds)', 'fadeOut', 0, 3, 0.1);
  if (m) {
    const same = Object.values(project.media).filter(o => (o.kind === 'audio') === (m.kind === 'audio'));
    choice('Replace media', c.mediaId, Object.fromEntries(same.map(o => [o.id, o.name])), v => {
      players.delete(c.id); c.mediaId = v; c.offset = 0;
      const next = project.media[v];
      if (next.kind !== 'image') c.duration = Math.min(c.duration, next.duration / c.speed);
    });
  }
  if (m && m.kind !== 'image') {
    range('Volume', 'volume', 0, 2, 0.05, 1);
    const mute = document.createElement('button');
    mute.textContent = c.volume ? '🔇 Mute' : '🔊 Unmute';
    mute.onclick = () => { commit(); c.volume = c.volume ? 0 : 1; renderProps(); syncPlayers(); };
    box.append(mute);
    title('Speed curve');
    const curves = document.createElement('div');
    curves.className = 'presets';
    for (const [name, speeds] of Object.entries(CURVES)) {
      const b = document.createElement('button');
      b.textContent = name; b.onclick = () => speedCurve(c, speeds);
      curves.append(b);
    }
    box.append(curves);
    choice('Speed', String(c.speed), Object.fromEntries([0.25, 0.5, 1, 1.5, 2, 4].map(v => [String(v), v + '×'])), v => {
      const used = c.duration * c.speed;
      c.speed = Number(v); c.duration = used / c.speed;
    });
  }
}

// ---------- Extra tools ----------
const STICKERS = ['😀', '😂', '😍', '😎', '😭', '🔥', '❤️', '💯', '👍', '👏', '🙏', '⭐', '✨', '🎉', '➡️', '⬅️', '⬆️', '⬇️', '🥳', '🤔', '😴', '🤩', '💪', '👀', '🌙', '☀️', '🌈', '🌹', '🌸', '🍔', '🍕', '☕', '🚗', '✈️', '🏆', '💰', '🛒', '📱', '💻', '📷', '🎬', '⚽', '🕌', '🤲', '⭕', '🟥', '🔺', '✅', '❌', '❗', '❓', '🔔', '📢', '🆕', '🎓', '📚', '💡', '🎮', '🕹️', '🎵', '📍', '💗'];
const CURVES = { Montage: [1, 2, 0.5, 2, 1], Hero: [2, 1, 0.5, 1, 2], Bullet: [3, 1, 0.3, 1, 3], 'Flash in': [4, 2, 1, 1, 1], 'Flash out': [1, 1, 1, 2, 4] };
const TOOL_NAMES = { freeze: '⏸️ Freeze frame', reverse: '🔄 Reverse', stabilize: '🧊 Stabilize', smooth: '🌊 Smooth slow', extract: '✂️ Extract audio',
  denoise: '🧹 Reduce noise', clearvoice: '🔊 Clear voice', deep: 'Deep voice', high: 'High voice', robot: '🤖 Robot', echo: 'Echo', radio: '📻 Radio', bass: 'Bass boost', treble: 'Treble' };

function keyframeEditor(box, c) {
  const h = document.createElement('h4'); h.textContent = '◇ Keyframes'; box.append(h);
  const at = Math.round(Math.max(0, Math.min(c.duration, time - c.start)) * 100) / 100;
  const add = document.createElement('button');
  add.textContent = '◇ Add keyframe at red line';
  add.onclick = () => {
    commit();
    const now = Math.round(Math.max(0, Math.min(c.duration, time - c.start)) * 100) / 100;
    const keys = (c.keys || []).filter(k => Math.abs(k.t - now) > 0.05);
    const last = [...keys].reverse().find(k => k.t < now) || { x: 0, y: 0, s: 1, r: 0 };
    c.keys = [...keys, { ...last, t: now }].sort((a, b) => a.t - b.t);
    renderProps(); draw();
  };
  box.append(add);
  (c.keys || []).forEach((k, i) => {
    const d = document.createElement('details');
    d.open = Math.abs(k.t - at) < 0.05;
    const s = document.createElement('summary'); s.textContent = `Keyframe at ${k.t.toFixed(1)} s`; d.append(s);
    for (const [label, prop, min, max, step] of [['Move left / right', 'x', -0.6, 0.6, 0.01], ['Move up / down', 'y', -0.6, 0.6, 0.01], ['Zoom', 's', 0.2, 3, 0.05], ['Turn', 'r', -360, 360, 5]]) {
      const wrap = document.createElement('label'), el = document.createElement('input');
      Object.assign(el, { type: 'range', min, max, step }); el.value = k[prop];
      let dirty = false;
      el.oninput = () => { if (!dirty) { commit(); dirty = true; } c.keys[i][prop] = Number(el.value); seek(c.start + Math.min(k.t, c.duration - 0.01)); };
      el.onchange = () => (dirty = false);
      wrap.append(label, el); d.append(wrap);
    }
    const del = document.createElement('button');
    del.textContent = 'Remove keyframe';
    del.onclick = () => { commit(); c.keys.splice(i, 1); renderProps(); draw(); };
    d.append(del); box.append(d);
  });
}

function speedCurve(c, speeds) {
  const used = c.duration * c.speed, piece = used / speeds.length;
  if (piece < 0.3) return toast('This clip is too short for a speed curve');
  commit();
  let start = c.start;
  const parts = speeds.map((speed, i) => {
    const part = { ...c, id: uid(), keys: [], start, speed, offset: c.offset + i * piece, duration: piece / speed,
      trans: i ? 'none' : c.trans, anim: i ? 'none' : c.anim, animOut: i === speeds.length - 1 ? c.animOut : 'none',
      fadeIn: i ? 0 : c.fadeIn, fadeOut: i === speeds.length - 1 ? c.fadeOut : 0 };
    start += part.duration;
    return part;
  });
  const shift = start - (c.start + c.duration);
  project.clips.forEach(o => { if (o !== c && o.track === c.track && o.start >= c.start + c.duration - 0.05) o.start = Math.max(0, o.start + shift); });
  project.clips.splice(project.clips.indexOf(c), 1, ...parts);
  selected = parts[0].id;
  refresh();
}

let busy = false;
async function runTool(tool) {
  const c = sel(), m = c && project.media[c.mediaId];
  if (!m) return toast('First select a clip on the timeline');
  if (busy) return toast('Please wait, a tool is still working');
  busy = true;
  const at = c.offset + Math.max(0, Math.min(time - c.start, c.duration - 0.05)) * c.speed;
  try {
    const { id } = await api('/api/process', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mediaId: c.mediaId, tool, time: at }) });
    let job;
    do {
      await new Promise(r => setTimeout(r, 600));
      job = await api('/api/export/' + id);
      toast(`Working… ${Math.round(job.progress * 100)}%`);
    } while (job.status === 'running');
    if (job.status === 'error' || !job.media) throw new Error('This tool did not work on this clip');
    const made = job.media;
    project.media[made.id] = made;
    renderBin();
    if (!project.clips.includes(c)) return toast('Done. The new file is in Media.');
    commit();
    if (tool === 'freeze') {
      const length = 2, inside = time > c.start + 0.1 && time < c.start + c.duration - 0.1;
      const cutAt = inside ? time : c.start + c.duration;
      project.clips.forEach(o => { if (o.track === c.track && o !== c && o.start >= c.start + c.duration - 0.05) o.start += length; });
      if (inside) {
        const first = time - c.start;
        project.clips.push({ ...c, id: uid(), keys: [], start: cutAt + length, duration: c.duration - first, offset: c.offset + first * c.speed, trans: 'none', anim: 'none', fadeIn: 0 });
        c.duration = first; c.fadeOut = 0; c.animOut = 'none';
      }
      project.clips.push({ ...c, id: uid(), keys: [], mediaId: made.id, start: cutAt, duration: length, offset: 0, speed: 1, trans: 'none', anim: 'none', animOut: 'none' });
    } else if (tool === 'extract') {
      c.volume = 0;
      project.clips.push({ ...c, id: uid(), keys: [], track: 'audio', mediaId: made.id, volume: 1 });
    } else {
      players.delete(c.id);
      if (tool === 'reverse') c.offset = Math.max(0, m.duration - c.offset - c.duration * c.speed);
      if (tool === 'smooth') { c.offset *= 2; c.duration *= 2; }
      // A sound tool used on a video keeps the picture and plays the new sound on the Music track.
      if (made.kind === 'audio' && m.kind === 'video') { c.volume = 0; project.clips.push({ ...c, id: uid(), keys: [], track: 'audio', mediaId: made.id, volume: 1 }); }
      else c.mediaId = made.id;
    }
    refresh(); toast('Done');
  } catch (e) { toast(e.message); }
  finally { busy = false; }
}

async function soundEffect(name) {
  try {
    const m = await api('/api/sfx/' + name, { method: 'POST' });
    project.media[m.id] = m; renderBin(); addMedia(m, 'audio');
    toast('Sound added at the red line');
  } catch (e) { toast(e.message); }
}

let recorder = null;
async function voiceover() {
  if (recorder) return recorder.stop();
  if (!navigator.mediaDevices?.getUserMedia) return toast('Recording works only on the laptop at http://localhost');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const parts = [], from = time;
    recorder = new MediaRecorder(stream);
    recorder.ondataavailable = e => parts.push(e.data);
    recorder.onstop = async () => {
      stream.getTracks().forEach(t => t.stop());
      const type = recorder.mimeType.includes('mp4') ? 'm4a' : 'webm';
      recorder = null; renderCards();
      try {
        const m = await upload(new File(parts, `voiceover.${type}`));
        project.media[m.id] = m; renderBin(); time = from; addMedia(m, 'audio'); toast('Voiceover added');
      } catch (e) { toast(e.message); }
    };
    recorder.start(); renderCards(); toast('Recording… tap Stop when finished');
  } catch { toast('Microphone permission was not given'); }
}

function loopMusic() {
  const c = sel();
  if (!c || c.track !== 'audio') return toast('First select a music clip');
  const end = Math.max(0, ...project.clips.filter(o => o.track !== 'audio').map(o => o.start + o.duration));
  if (end <= c.start + c.duration) return toast('The music already covers the video');
  commit();
  for (let at = c.start + c.duration; at < end - 0.1 && project.clips.length < 200; at += c.duration)
    project.clips.push({ ...c, id: uid(), start: at, duration: Math.min(c.duration, end - at) });
  refresh();
}

function importSrt(text) {
  const seconds = s => s.trim().replace(',', '.').split(':').reduce((total, part) => total * 60 + Number(part), 0);
  const items = [];
  for (const block of text.replace(/\r/g, '').split(/\n\s*\n/)) {
    const lines = block.split('\n'), i = lines.findIndex(l => l.includes('-->'));
    if (i < 0) continue;
    const [from, to] = lines[i].split('-->').map(seconds);
    const words = lines.slice(i + 1).join('\n').replace(/<[^>]*>/g, '').trim();
    if (words && to > from) items.push({ from, to, words });
  }
  if (!items.length) return toast('No subtitles found in this file');
  commit();
  for (const s of items.slice(0, 200 - project.clips.length))
    project.clips.push({ id: uid(), track: 'text', text: s.words, style: 'Black Box', color: '', size: 0.05, spacing: 0, y: 0.35, x: 0, start: s.from, duration: s.to - s.from,
      offset: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, scale: 1, opacity: 1, effect: 'none', anim: 'none', animOut: 'none', trans: 'none' });
  refresh(); toast(`Added ${items.length} subtitles`);
}

let clipboard = null;
function copyClip() { const c = sel(); if (c) { clipboard = { ...c }; toast('Copied'); } }
function pasteClip() {
  if (!clipboard) return toast('Nothing copied yet');
  commit();
  const clip = { ...clipboard, id: uid(), start: time, keys: (clipboard.keys || []).map(k => ({ ...k })) };
  project.clips.push(clip); selected = clip.id; refresh();
}
function newProject() {
  if (project.clips.length && !confirm('Start a new project? Unsaved changes will be lost.')) return;
  players.forEach(el => el.pause && el.pause()); players.clear();
  project = { ratio: '16:9', clips: [], media: project.media };
  selected = null; time = 0; past.length = future.length = 0; $('name').value = 'My video';
  refresh();
}

// ---------- Templates: one tap styles the whole video ----------
const TEMPLATES = {
  'Travel Vlog': { ratio: '16:9', filter: 'Summer', trans: 'slide-left', title: ['My Journey', 'Bold Yellow', 'slide-up'] },
  'Reels Trend': { ratio: '9:16', filter: 'Pop', trans: 'zoom', title: ['Watch this 🔥', 'Comic', 'pop'] },
  Wedding: { ratio: '16:9', filter: 'Wedding', trans: 'dissolve', effect: 'hearts', title: ['Our Wedding', 'Gold', 'fade'] },
  Birthday: { ratio: '9:16', filter: 'Vivid', trans: 'box', effect: 'confetti', title: ['Happy Birthday 🎉', 'Candy', 'bounce'] },
  Cinematic: { ratio: '21:9', filter: 'Teal Orange', trans: 'black', effect: 'bars', title: ['THE STORY', 'Minimal', 'zoom-out'] },
  'Product Ad': { ratio: '1:1', filter: 'Sharp', trans: 'wipe-right', title: ['New Arrival', 'Red Box', 'slide-left'] },
  'YouTube Intro': { ratio: '16:9', filter: 'Vivid', trans: 'spin', title: ['Welcome to my channel', 'Neon', 'zoom-in'] },
  Islamic: { ratio: '9:16', filter: 'Golden', trans: 'dissolve', effect: 'stars', title: ['بِسْمِ اللَّهِ', 'Gold', 'fade'] },
  Gaming: { ratio: '16:9', filter: 'Night', trans: 'split', effect: 'glitch', title: ['GAME ON', 'Green Glow', 'pop'] },
  Retro: { ratio: '4:3', filter: 'Retro', trans: 'white', effect: 'vhs', title: ['Memories', 'Sunset', 'reveal'] },
  Motivation: { ratio: '9:16', filter: 'Noir', trans: 'black', title: ['Never give up', 'Outline', 'zoom-in'] },
  News: { ratio: '16:9', filter: 'Original', trans: 'wipe-left', title: ['BREAKING NEWS', 'Red Box', 'slide-right'] }
};
function applyTemplate(name) {
  const t = TEMPLATES[name];
  const videos = project.clips.filter(c => c.track === 'video').sort((a, b) => a.start - b.start);
  if (!videos.length) return toast('First add your videos or photos to the timeline');
  commit();
  project.ratio = t.ratio;
  videos.forEach((c, i) => Object.assign(c, FX.FILTERS[t.filter], { filter: t.filter, effect: t.effect || 'none', trans: i ? t.trans : 'none', transDur: 0.6 }));
  project.clips = project.clips.filter(c => !c.fromTemplate);
  const [text, style, anim] = t.title;
  project.clips.push({ ...videos[0], id: uid(), fromTemplate: true, track: 'text', text, style, color: '', size: 0.1, spacing: 0, x: 0, y: 0.28, start: videos[0].start,
    duration: Math.min(3, total()), effect: 'none', anim, animOut: 'fade', trans: 'none', filter: '', keys: [] });
  selected = null; refresh(); toast(`${name} template added. You can edit everything.`);
}

const BACKGROUNDS = { Ocean: ['#0f2027', '#2c5364'], Sunset: ['#ff512f', '#dd2476'], Forest: ['#134e5e', '#71b280'], Purple: ['#41295a', '#8e54e9'],
  Gold: ['#3a2a00', '#f2c94c'], Night: ['#000000', '#1a237e'], Pink: ['#ff9a9e', '#fecfef'], Studio: ['#e6e9f0', '#aab2c0'], Black: ['#000000', '#000000'], White: ['#ffffff', '#ffffff'] };
async function addBackground(name) {
  const [w, h] = project.ratio.split(':').map(Number), unit = 1080 / Math.min(w, h);
  const cv = document.createElement('canvas');
  cv.width = Math.round(w * unit); cv.height = Math.round(h * unit);
  const g = cv.getContext('2d'), grad = g.createLinearGradient(0, 0, cv.width, cv.height);
  BACKGROUNDS[name].forEach((colour, i) => grad.addColorStop(i, colour));
  g.fillStyle = grad; g.fillRect(0, 0, cv.width, cv.height);
  try {
    const blob = await new Promise(r => cv.toBlob(r, 'image/png'));
    const m = await upload(new File([blob], `${name} background.png`));
    project.media[m.id] = m; renderBin(); addMedia(m);
  } catch (e) { toast(e.message); }
}

async function autoCaptions() {
  const c = sel(), m = c && project.media[c.mediaId];
  if (!m || !m.hasAudio) return toast('First select a video or voice clip that has sound');
  if (busy) return toast('Please wait, a tool is still working');
  busy = true; setProgress(0.2);
  try {
    const { id } = await api('/api/captions', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mediaId: c.mediaId, offset: c.offset, duration: c.duration * c.speed, language: $('lang').value, quality: $('capQuality').value }) });
    let job, misses = 0;
    do {
      await new Promise(r => setTimeout(r, 1000));
      try { job = await api('/api/export/' + id); misses = 0; } catch (e) { if (++misses > 5) throw e; continue; }
      setProgress(job.progress || 0.2);
      toast(job.stage || 'Making captions…'); clearTimeout(toast.t);
    } while (!job || job.status === 'running');
    setProgress(0);
    if (job.status === 'error') throw new Error(job.error);
    if (!job.captions || !job.captions.length) return toast('No speech was found');
    const stamp = s => `${Math.floor(s / 3600)}:${Math.floor(s / 60) % 60}:${(s % 60).toFixed(3)}`;
    importSrt(job.captions.map(x => `${stamp(c.start + x.from / c.speed)} --> ${stamp(c.start + Math.min(c.duration, x.to / c.speed))}\n${x.words}`).join('\n\n'));
  } catch (e) { toast(e.message); }
  finally { busy = false; setProgress(0); }
}

async function textToSpeech() {
  const c = sel();
  const text = prompt('Words to speak:', c && c.track === 'text' ? c.text : '');
  if (!text) return;
  try {
    toast('Making voice…');
    const m = await api('/api/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
    project.media[m.id] = m; renderBin(); addMedia(m, 'audio'); toast('Voice added at the red line');
  } catch (e) { toast(e.message); }
}

// ---------- Tool tabs ----------
let tab = 'media';
function showTab(name) {
  tab = name;
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
  $('media').hidden = name !== 'media';
  $('cards').hidden = name === 'media';
  if (name !== 'media') renderCards();
  $('cards').scrollTop = 0;
}

function renderCards() {
  const box = $('cards');
  box.innerHTML = '';
  const card = (label, on, click, preview) => {
    const b = document.createElement('button');
    b.className = 'card' + (on ? ' on' : '');
    if (preview) { const i = document.createElement('i'); i.style.cssText = preview; b.append(i); }
    b.append(label);
    b.onclick = click;
    box.append(b);
  };
  const c = sel();
  const visual = c && (c.track === 'video' || c.track === 'overlay');
  const change = values => {
    if (!visual) return toast('First select a video or photo clip on the timeline');
    commit(); Object.assign(c, values); refresh();
  };
  if (tab === 'templates') {
    for (const name of Object.keys(TEMPLATES)) card(name, false, () => applyTemplate(name));
  } else if (tab === 'backgrounds') {
    for (const [name, [a, b]] of Object.entries(BACKGROUNDS)) card(name, false, () => addBackground(name), `background:linear-gradient(135deg,${a},${b})`);
  } else if (tab === 'captions') {
    const pick = (id, options) => {
      let el = $(id);
      if (!el) { el = document.createElement('select'); el.id = id; for (const [v, t] of options) el.add(new Option(t, v)); el.value = localStorage.getItem(id) || options[0][0]; el.onchange = () => localStorage.setItem(id, el.value); }
      box.append(el);
    };
    pick('lang', [['', 'Language: auto (English only)'], ['urdu', 'Urdu'], ['english', 'English'], ['hindi', 'Hindi'], ['arabic', 'Arabic'], ['punjabi', 'Punjabi'], ['pashto', 'Pashto'], ['spanish', 'Spanish'], ['french', 'French']]);
    pick('capQuality', [['fast', 'Fast'], ['better', 'Better (slower)']]);
    card('📝 Auto captions', false, autoCaptions);
    card('⌨️ Import .srt', false, () => $('srt').click());
    card('🗣️ Text to speech', false, textToSpeech);
  } else if (tab === 'stickers') {
    for (const s of STICKERS) card(s, false, () => addClip('text', { text: s, style: 'Sticker', color: '', size: 0.2, duration: 3, anim: 'pop' }));
  } else if (tab === 'audio') {
    card(recorder ? '⏹ Stop recording' : '🎙️ Voiceover', !!recorder, voiceover);
    card('🔁 Loop music', false, loopMusic);
    for (const name of ['whoosh', 'pop', 'click', 'boom', 'riser', 'beep', 'notification', 'heartbeat']) card('🎧 ' + name, false, () => soundEffect(name));
  } else if (tab === 'tools') {
    for (const [key, name] of Object.entries(TOOL_NAMES)) card(name, false, () => runTool(key));
  } else if (tab === 'text') {
    card('⌨️ Import subtitles (.srt)', false, () => $('srt').click());
    for (const [name, st] of Object.entries(TEXT_STYLES).filter(([n]) => n !== 'Sticker')) {
      const css = `background:${st.box || '#111'};color:${st.color};text-shadow:0 0 6px ${st.glow || st.stroke || st.depth || '#000'}`;
      const b = document.createElement('button');
      b.className = 'card'; b.textContent = name; b.style.cssText = css;
      b.onclick = () => addClip('text', { text: 'Your title', style: name, color: '', size: 0.09, duration: 3, anim: 'pop', animOut: 'fade' });
      box.append(b);
    }
  } else if (tab === 'filters') {
    for (const [name, f] of Object.entries(FX.FILTERS))
      card(name, visual && c.filter === name, () => change({ ...f, filter: name }),
        `filter:brightness(${f.brightness}) contrast(${f.contrast}) saturate(${f.saturation}) sepia(${Math.max(0, f.temp)}) hue-rotate(${f.temp < 0 ? -f.temp * 40 : f.hue}deg)`);
  } else if (tab === 'effects') {
    for (const [key, name] of Object.entries(FX.EFFECTS)) card(name, visual && c.effect === key, () => change({ effect: key }));
  } else if (tab === 'transitions') {
    for (const [key, name] of Object.entries(FX.TRANSITIONS)) card(name, visual && c.trans === key, () => {
      if (!visual) return toast('Tap the + button between two clips first');
      change({ trans: key });
      const d = FX.layout(project.clips)[c.id];
      if (key !== 'none' && !d.in) toast('Put this clip directly after another clip to see the transition');
      else { seek(Math.max(0, c.start - 0.5)); setPlaying(true); }
    });
    card('Use on all cuts', false, () => {
      if (!visual || c.trans === 'none') return toast('Choose a transition first');
      commit();
      project.clips.filter(o => o.track === c.track && o !== c).forEach(o => Object.assign(o, { trans: c.trans, transDur: c.transDur }));
      refresh(); toast('Added to every cut');
    });
    for (const d of [0.3, 0.6, 1]) card(d + ' s', visual && c.transDur === d, () => change({ transDur: d }));
  }
}

function refresh() {
  if (!sel()) selected = null;
  $('ratio').value = project.ratio;
  $('bg').value = project.bg || '#000000';
  time = Math.min(time, total());
  renderTimeline(); renderProps(); syncPlayers(); draw();
  if (tab !== 'media') renderCards();
}

// ---------- Library ----------
function renderBin() {
  const bin = $('bin');
  const list = Object.values(project.media);
  if (!list.length) return;
  bin.innerHTML = '';
  for (const m of list) {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:4px;margin-bottom:6px';
    const add = document.createElement('button');
    add.className = 'item'; add.style.cssText = 'flex:1;min-width:0';
    const a = document.createElement('span'), b = document.createElement('span');
    a.textContent = m.name; b.textContent = m.kind === 'image' ? 'photo' : fmt(m.duration);
    add.append(a, b);
    add.onclick = () => addMedia(m);
    row.append(add);
    if (m.kind !== 'audio') {
      const over = document.createElement('button');
      over.textContent = '⧉'; over.title = 'Add as overlay (picture in picture)';
      over.onclick = () => addMedia(m, 'overlay');
      row.append(over);
    }
    if (m.kind === 'video') {
      const up = document.createElement('button');
      up.textContent = '✨ HD'; up.title = 'Enhance this video to HD, 4K or 8K';
      up.style.whiteSpace = 'nowrap';
      up.onclick = () => openEnhance(m);
      row.append(up);
    }
    bin.append(row);
  }
}

// Upload with a percentage, because videos can be large.
function upload(file) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest(), body = new FormData();
    body.append('file', file);
    xhr.open('POST', '/api/media');
    const show = text => { toast(text); clearTimeout(toast.t); };
    xhr.upload.onprogress = e => show(`Uploading ${file.name}: ${Math.round(e.loaded / e.total * 100)}%`);
    xhr.upload.onload = () => show(`Preparing ${file.name}… please wait`);
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch {}
      xhr.status === 200 ? resolve(data) : reject(new Error(data.error || `Upload failed (code ${xhr.status}).`));
    };
    xhr.onerror = () => reject(new Error('Cannot reach the server. Is "npm start" still running?'));
    xhr.send(body);
  });
}

$('file').onchange = async e => {
  const files = [...e.target.files];
  e.target.value = '';
  if (!await checkServer()) return alert('The CutStudio server is not running here.\n\n' + NOT_RUNNING);
  for (const file of files) {
    try {
      await api('/api/projects'); // asks for the access key first, if one is needed
      const m = await upload(file);
      project.media[m.id] = m;
      renderBin();
      toast('Imported ' + m.name);
    } catch (err) { alert(`${file.name}: ${err.message}`); toast(''); $('toast').style.display = 'none'; }
  }
};

// ---------- Save / open ----------
$('save').onclick = async () => {
  try {
    await api('/api/projects/' + encodeURIComponent($('name').value), {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(project)
    });
    toast('Project saved');
  } catch (e) { toast(e.message); }
};
$('open').onclick = async () => {
  try {
    const names = await api('/api/projects');
    if (!names.length) return toast('No saved projects yet');
    const name = prompt('Type a project name:\n' + names.join('\n'), names[0]);
    if (!name) return;
    const data = await api('/api/projects/' + encodeURIComponent(name));
    if (!data || !Array.isArray(data.clips) || typeof data.media !== 'object' || !data.media) throw new Error('This project file is damaged.');
    project = { ratio: data.ratio || '16:9', bg: /^#[0-9a-f]{6}$/i.test(data.bg || '') ? data.bg : '#000000', clips: data.clips, media: data.media };
    $('name').value = name;
    past.length = future.length = 0;
    for (const el of players.values()) { try { el.pause?.(); el.removeAttribute('src'); el.load?.(); } catch {} }
    players.clear();
    selected = null; time = 0;
    renderBin(); refresh();
  } catch (e) { toast(e.message); }
};

// ---------- Export ----------
let enhancing = null; // the video being enhanced, or null for a timeline export
function openDialog(media) {
  setPlaying(false);
  enhancing = media;
  $('dlgTitle').textContent = media ? `Enhance: ${media.name}` : 'Export video';
  $('fpsRow').hidden = !!media;
  $('rateRow').hidden = !!media;
  $('formatRow').hidden = !!media;
  $('codecRow').hidden = !!media;
  $('duckRow').hidden = !!media;
  $('noiseRow').hidden = !media;
  $('sharpen').checked = !!media;
  $('go').textContent = media ? 'Enhance video' : 'Start export';
  if (!$('go').disabled) $('status').textContent = '';
  $('dlg').showModal();
}
const openEnhance = media => openDialog(media);
$('exportBtn').onclick = () => openDialog(null);
$('close').onclick = () => $('dlg').close();
$('go').onclick = async () => {
  const quality = enhancing && $('quality').value === 'auto' ? '2160' : $('quality').value;
  const [rw, rh] = project.ratio.split(':').map(Number);
  // Draw titles at the final size so they stay sharp.
  const biggest = Math.max(0, ...project.clips.filter(c => c.track === 'video' || c.track === 'overlay')
    .map(c => project.media[c.mediaId]).filter(Boolean).map(m => Math.min(m.width, m.height)));
  const short = Number(quality) || [720, 1080, 1440, 2160, 4320].find(v => v >= biggest) || (biggest ? 4320 : 1080);
  const unit = short / Math.min(rw, rh);
  const textImages = {}, effectImages = {};
  for (const type of ['vignette', 'bars', 'snow', 'rain', 'hearts', 'confetti', 'stars'])
    if (project.clips.some(c => c.effect === type))
      effectImages[type] = effectImage(type, Math.round(rw * unit / 2) * 2, Math.round(rh * unit / 2) * 2).toDataURL('image/png');
  for (const c of project.clips.filter(c => c.track === 'text')) {
    const cv = document.createElement('canvas');
    cv.width = Math.round(rw * unit / 2) * 2; cv.height = Math.round(rh * unit / 2) * 2;
    paintText(cv.getContext('2d'), c, cv.width, cv.height);
    textImages[c.id] = cv.toDataURL('image/png');
  }
  const bar = $('bar'), status = $('status');
  $('go').disabled = true; bar.hidden = false; bar.value = 0; status.textContent = 'Starting…';
  try {
    const sharpen = $('sharpen').checked;
    const fileName = enhancing ? enhancing.name.replace(/\.[^.]+$/, '') + ' enhanced' : $('name').value || 'video';
    const { id } = await api(enhancing ? '/api/enhance' : '/api/export', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(enhancing
        ? { mediaId: enhancing.id, quality, sharpen, denoise: $('denoise').checked }
        : { project, textImages, effectImages, quality, fps: $('fps').value, bitrate: $('bitrate').value, duck: $('duck').checked, format: $('format').value, codec: $('codec').value, sharpen })
    });
    for (;;) {
      await new Promise(r => setTimeout(r, 700));
      const job = await api('/api/export/' + id);
      bar.value = job.progress;
      if (job.status === 'error') throw new Error(job.error);
      if (job.status === 'done') {
        const a = document.createElement('a');
        a.href = job.url; a.download = fileName + job.url.slice(job.url.lastIndexOf('.'));
        a.textContent = job.url.endsWith('.mp3') ? 'Download audio' : job.width ? `Download ${job.width}×${job.height} video` : 'Download enhanced video';
        status.replaceChildren(a);
        if (job.media) {
          project.media[job.media.id] = job.media;
          renderBin();
          status.append(' — also added to your Media list.');
        }
        break;
      }
      status.textContent = `Rendering ${Math.round(job.progress * 100)}%`;
    }
  } catch (e) { status.textContent = e.message; }
  $('go').disabled = false; bar.hidden = true;
};

// ---------- Controls ----------
$('play').onclick = () => setPlaying(!playing);
$('split').onclick = split;
$('dup').onclick = duplicate;
$('del').onclick = remove;
$('undo').onclick = () => travel(past, future);
$('newBtn').onclick = newProject;
$('paste').onclick = pasteClip;
$('bg').onchange = e => { commit(); project.bg = e.target.value; draw(); };
$('srt').onchange = async e => { const f = e.target.files[0]; if (f) importSrt(await f.text()); e.target.value = ''; };
$('redo').onclick = () => travel(future, past);
$('addText').onclick = () => addClip('text', { text: 'Your title', style: 'Classic', color: '', size: 0.09, duration: 3, anim: 'slide-up' });
document.querySelectorAll('#tabs button').forEach(b => (b.onclick = () => showTab(b.dataset.tab)));
$('ratio').onchange = e => { commit(); project.ratio = e.target.value; draw(); };
$('zoom').oninput = e => { pps = Number(e.target.value); renderTimeline(); draw(); };
addEventListener('keydown', e => {
  if (e.target.matches('input,textarea,select') || $('dlg').open) return;
  if (e.code === 'Space') { e.preventDefault(); setPlaying(!playing); }
  else if ((e.ctrlKey || e.metaKey) && e.key === 'b') { e.preventDefault(); split(); }
  else if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); $('save').click(); }
  else if ((e.ctrlKey || e.metaKey) && e.key === 'c') copyClip();
  else if ((e.ctrlKey || e.metaKey) && e.key === 'v') pasteClip();
  else if (e.key === 's') split();
  else if (e.key === 'Delete' || e.key === 'Backspace') remove();
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? travel(future, past) : travel(past, future); }
  else if (e.key === 'ArrowLeft') seek(time - 1 / 30);
  else if (e.key === 'ArrowRight') seek(time + 1 / 30);
});
refresh();
// Opened with Live Server by mistake? Jump to the real CutStudio server if it is running.
async function findServer() {
  if (await checkServer()) return;
  if (['localhost', '127.0.0.1', ''].includes(location.hostname)) {
    for (let port = 3000; port <= 3005; port++) {
      try {
        const res = await fetch(`http://localhost:${port}/api/health`);
        if ((await res.json()).app === 'cutstudio') return location.replace(`http://localhost:${port}`);
      } catch {}
    }
  }
  alert('CutStudio is not started yet.\n\nIn VS Code: open Terminal > New Terminal, then type:\nnpm install\nnpm start\n\nThen open http://localhost:3000 (not Live Server).');
}
findServer();

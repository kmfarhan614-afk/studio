require('dotenv').config();
const express = require('express');
const multer = require('multer');
const { spawn, execFile, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { Readable } = require('stream');
const FX = require('./public/shared.js');

const safeRm = target => { try { fs.rmSync(target, { recursive: true, force: true }); } catch {} };

// Use the computer's own FFmpeg if it has one, otherwise the copy that "npm install" downloaded.
function tool(envName, pkg, name) {
  if (process.env[envName]) return process.env[envName];
  try { execFileSync(name, ['-version'], { stdio: 'ignore' }); return name; } catch {}
  try {
    const found = require(pkg);
    return typeof found === 'string' ? found : found.path;
  } catch { return name; }
}
const FFMPEG = tool('FFMPEG_PATH', 'ffmpeg-static', 'ffmpeg');
const FFPROBE = tool('FFPROBE_PATH', 'ffprobe-static', 'ffprobe');
let version = 0;
try {
  const found = /version n?(\d+)/i.exec(execFileSync(FFMPEG, ['-version']).toString());
  version = found ? Number(found[1]) : 0;
} catch { console.error('FFmpeg was not found. Set FFMPEG_PATH or run "npm install" again with the internet on.'); process.exit(1); }
try { execFileSync(FFPROBE, ['-version'], { stdio: 'ignore' }); }
catch { console.error('FFprobe was not found. Set FFPROBE_PATH or install FFmpeg.'); process.exit(1); }
if (version && version < 5) console.warn('FFmpeg ' + version + ' is old; some effects (e.g. pixel) need 5.1 or newer.');

const CLOUD = Boolean(process.env.RENDER || process.env.RAILWAY_ENVIRONMENT || process.env.DOCKER || process.env.PORT);
const PORT = process.env.PORT === undefined ? 3000 : Number(process.env.PORT);
if (!Number.isInteger(PORT) || PORT < 0 || PORT > 65535) { console.error('Invalid PORT: ' + process.env.PORT); process.exit(1); }
const bindable = h => ['127.0.0.1', 'localhost', '0.0.0.0', '::'].includes(h) || /^(\d{1,3}\.){3}\d{1,3}$/.test(h);
let HOST = process.env.BIND_HOST || process.env.HOST || (CLOUD ? '0.0.0.0' : '127.0.0.1');
if (!bindable(HOST)) {
  console.warn('Ignoring non-bindable HOST="' + HOST + '"; set BIND_HOST to override.');
  HOST = CLOUD ? '0.0.0.0' : '127.0.0.1';
}
const KEY = process.env.ACCESS_KEY || '';
if (HOST !== '127.0.0.1' && HOST !== 'localhost' && !KEY) {
  console.error('Set ACCESS_KEY (a password) before opening the app to your network.');
  process.exit(1);
}

const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
const DIRS = Object.fromEntries(['media', 'exports', 'projects', 'tmp'].map(n => [n, path.join(DATA, n)]));
Object.values(DIRS).forEach(d => fs.mkdirSync(d, { recursive: true }));
for (const f of fs.readdirSync(DIRS.tmp)) safeRm(path.join(DIRS.tmp, f));

process.on('unhandledRejection', e => console.error('Unhandled rejection:', e));
process.on('uncaughtException', e => console.error('Uncaught exception:', e));

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '60mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/health', (req, res) => { res.set('Access-Control-Allow-Origin', '*'); res.json({ app: 'cutstudio', version: 6 }); });

const hash = s => crypto.createHash('sha256').update(String(s)).digest();
const secureCookie = req => req.secure || process.env.NODE_ENV === 'production';

const loginFails = new Map();
app.post('/api/login', (req, res) => {
  if (!KEY) return res.status(400).json({ error: 'This server has no access key set.' });
  const now = Date.now(), hits = (loginFails.get(req.ip) || []).filter(t => now - t < 60000);
  if (hits.length >= 10) return res.status(429).json({ error: 'Too many login attempts. Wait a minute and try again.' });
  const given = typeof req.body?.key === 'string' ? req.body.key : '';
  if (!crypto.timingSafeEqual(hash(given), hash(KEY))) {
    hits.push(now); loginFails.set(req.ip, hits);
    return res.status(401).json({ error: 'Wrong access key' });
  }
  loginFails.delete(req.ip);
  res.cookie('key', KEY, { httpOnly: true, sameSite: 'strict', secure: secureCookie(req), path: '/', maxAge: 30 * 24 * 60 * 60 * 1000 });
  res.json({ ok: true });
});

// Password check for every API and media request.
const authFails = new Map();
app.use(['/api', '/media', '/exports'], (req, res, next) => {
  if (!KEY) return next();
  const cookie = /(?:^|;\s*)key=([^;]*)/.exec(req.headers.cookie || '');
  let fromCookie = '';
  if (cookie) { try { fromCookie = decodeURIComponent(cookie[1]); } catch { fromCookie = cookie[1]; } }
  const given = req.headers['x-key'] || fromCookie || '';
  if (crypto.timingSafeEqual(hash(given), hash(KEY))) { authFails.delete(req.ip); return next(); }
  const now = Date.now(), hits = (authFails.get(req.ip) || []).filter(t => now - t < 60000);
  hits.push(now);
  authFails.set(req.ip, hits);
  if (hits.length > 15) return res.status(429).json({ error: 'Too many attempts. Wait a minute and try again.' });
  res.status(401).json({ error: 'Wrong access key' });
});


// ---------- Media ----------
const upload = multer({ dest: DIRS.tmp, limits: { fileSize: 8 * 1024 ** 3 } });
// Only real media containers. Playlist formats are refused because they can point at other files.
const FORMATS = new Set(['mov', 'matroska', 'avi', 'asf', 'flv', 'live_flv', 'mpeg', 'mpegts', 'mpegvideo', 'm4v', 'h264', 'hevc', 'dv', 'mxf', 'rm', 'ogg', 'gif', 'mp3', 'wav', 'aac', 'flac', 'amr', 'aiff', 'ac3', 'caf',
  'image2', 'png_pipe', 'jpeg_pipe', 'webp_pipe', 'bmp_pipe', 'tiff_pipe']);
const IMAGE = /^(image2|png_pipe|jpeg_pipe|webp_pipe|bmp_pipe|tiff_pipe)$/;

function probe(file) {
  return new Promise((resolve, reject) => {
    execFile(FFPROBE, ['-v', 'error', '-protocol_whitelist', 'file', '-show_format', '-show_streams', '-of', 'json', file],
      { maxBuffer: 10e6, timeout: 120000 }, (err, out) => {
        if (err) return reject(err);
        try { resolve(JSON.parse(out)); } catch (e) { reject(e); }
      });
  });
}

function convert(input, output, options, inputOptions = []) {
  return new Promise((resolve, reject) => {
    execFile(FFMPEG, ['-y', '-nostdin', '-v', 'error', '-protocol_whitelist', 'file', ...inputOptions, '-i', input, ...options, output],
      { maxBuffer: 2e6, timeout: 1800000 }, (err, _, stderr) => err ? reject(new Error(String(stderr).slice(-1500))) : resolve());
  });
}

const cleanError = s => String(s || '').replace(/[A-Za-z]:\\[^\s"']+/g, '').replace(/\/[\w.-]+\/[\w.-]+\//g, '').slice(0, 300);

const rate = r => { const [n, d] = String(r).split('/').map(Number); return n && d ? n / d : 0; };

async function importFile(file, originalName) {
  const made = [];
  try {
    let info;
    try { info = await probe(file); }
    catch (e) { throw new Error(e.code === 'ENOENT' || /FFprobe|ENOENT/i.test(e.message)
      ? 'The media tool (FFprobe) is missing on the server.'
      : 'This file is damaged or is not a video, photo or music file.'); }
    const format = info.format.format_name.split(',')[0];
    if (!FORMATS.has(format)) throw new Error('This file type is not supported.');
    const image = IMAGE.test(format);
    const v = info.streams.find(s => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
    const a = info.streams.find(s => s.codec_type === 'audio');
    const kind = image ? 'image' : v ? 'video' : a ? 'audio' : null;
    if (!kind) throw new Error('No picture or sound found in this file.');

    const uuid = crypto.randomUUID();
    const given = path.extname(originalName).toLowerCase();
    let id = uuid + (/^\.[a-z0-9]{2,5}$/.test(given) ? given : '.bin');
    const original = path.join(DIRS.media, id);
    fs.renameSync(file, original);
    made.push(original);

    // Browsers cannot play many formats, so make a light copy for the preview.
    // Export and Enhance still use the original file.
    let preview = id;
    if (image) {
      if (!['png_pipe', 'jpeg_pipe', 'webp_pipe', 'image2'].includes(format) || !/\.(png|jpe?g|webp)$/.test(id)) {
        id = preview = uuid + '-image.png';
        made.push(path.join(DIRS.media, id));
        await convert(original, path.join(DIRS.media, id), ['-frames:v', '1']);
      }
    } else if (kind === 'video') {
      const playable = /mp4/.test(format) && v.codec_name === 'h264' && (!a || a.codec_name === 'aac');
      if (!playable) {
        preview = uuid + '-preview.mp4';
        made.push(path.join(DIRS.media, preview));
        await convert(original, path.join(DIRS.media, preview), ['-map', '0:V:0', '-map', '0:a:0?',
          '-vf', "scale=w='if(gt(iw,ih),-2,min(720,iw))':h='if(gt(iw,ih),min(720,ih),-2)',scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1,format=yuv420p",
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '24', '-g', '30', '-c:a', 'aac', '-ac', '2', '-ar', '48000', '-movflags', '+faststart']);
      }
    } else {
      preview = uuid + '-preview.m4a';
      made.push(path.join(DIRS.media, preview));
      await convert(original, path.join(DIRS.media, preview), ['-vn', '-c:a', 'aac', '-ac', '2', '-ar', '48000', '-movflags', '+faststart']);
    }

    let duration = 5;
    if (!image) duration = Number((await probe(path.join(DIRS.media, preview))).format.duration) || 0;
    const meta = {
      id, preview, kind, name: originalName.slice(0, 120),
      duration, fps: v ? rate(v.avg_frame_rate || v.r_frame_rate) : 0, width: v ? v.width : 0, height: v ? v.height : 0, hasAudio: !!a
    };
    fs.writeFileSync(path.join(DIRS.media, id + '.json'), JSON.stringify(meta));
    return meta;
  } catch (e) {
    console.error(e.message);
    [file, ...made].forEach(safeRm);
    const known = /^(This|No|The media tool) /.test(e.message);
    throw new Error(known ? e.message : 'Could not process this file: ' + cleanError(e.message));
  }
}


app.post('/api/media', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file received' });
  try { res.json(await importFile(req.file.path, Buffer.from(req.file.originalname, 'latin1').toString('utf8'))); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

app.use('/media', express.static(DIRS.media));
app.use('/exports', express.static(DIRS.exports));

// ---------- Projects ----------
const projectFile = name => {
  const raw = String(name || '').trim().slice(0, 120);
  const safe = raw.replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 60);
  if (!safe) return null;
  const final = safe === raw ? safe : `${safe}-${crypto.createHash('sha1').update(raw).digest('hex').slice(0, 6)}`;
  return path.join(DIRS.projects, final + '.json');
};
app.get('/api/projects', (req, res) =>
  res.json(fs.readdirSync(DIRS.projects).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5))));
app.get('/api/projects/:name', (req, res) => {
  const f = projectFile(req.params.name);
  if (!f || !fs.existsSync(f)) return res.status(404).json({ error: 'Not found' });
  try { res.json(JSON.parse(fs.readFileSync(f, 'utf8'))); }
  catch { res.status(500).json({ error: 'This saved project is damaged and cannot be opened.' }); }
});
app.put('/api/projects/:name', (req, res) => {
  const f = projectFile(req.params.name);
  if (!f) return res.status(400).json({ error: 'Bad name' });
  if (!req.is('application/json') || !req.body || !Array.isArray(req.body.clips) || !req.body.media || typeof req.body.media !== 'object') {
    return res.status(400).json({ error: 'Invalid project data' });
  }
  const tmp = f + '.tmp';
  try { fs.writeFileSync(tmp, JSON.stringify(req.body)); fs.renameSync(tmp, f); }
  catch (e) { safeRm(tmp); return res.status(500).json({ error: 'Could not save project: ' + cleanError(e.message) }); }
  res.json({ ok: true });
});
app.delete('/api/projects/:name', (req, res) => {
  const f = projectFile(req.params.name);
  if (!f || !fs.existsSync(f)) return res.status(404).json({ error: 'Not found' });
  safeRm(f);
  res.json({ ok: true });
});
app.delete('/api/media/:id', (req, res) => {
  let meta;
  try { meta = loadMedia(req.params.id); } catch (e) { return res.status(400).json({ error: e.message }); }
  const base = path.join(DIRS.media, req.params.id);
  const preview = meta && meta.preview && meta.preview !== req.params.id ? path.join(DIRS.media, path.basename(String(meta.preview))) : null;
  safeRm(base); safeRm(base + '.json'); if (preview) safeRm(preview);
  res.json({ ok: true });
});

// ---------- Export ----------
const num = (v, min, max, def) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
};
const f3 = n => n.toFixed(3);

function loadMedia(id) {
  if (!/^[0-9a-f-]{36}(-image)?\.[a-z0-9]{2,5}$/.test(String(id))) throw new Error('Bad media id');
  const file = path.join(DIRS.media, id), sidecar = file + '.json';
  if (!fs.existsSync(file) || !fs.existsSync(sidecar)) throw new Error('A media file is missing. Import it again.');
  try { return { ...JSON.parse(fs.readFileSync(sidecar, 'utf8')), file }; }
  catch { throw new Error('A media file is damaged. Import it again.'); }
}

// The same colour maths as the preview shader (see public/shared.js).
function colorFilters(c) {
  const { gain, contrast, lift, matrix, shadows, highlights } = FX.grade(c);
  const out = [];
  if (gain.some(g => g !== 1) || contrast !== 1 || lift) {
    const e = g => `'clip(((clip((val*${f3(g)}-127.5*${f3(g)})+127.5*${f3(g)},0,255)-127.5)*${f3(contrast)}+127.5)*${f3(1 - lift)}+255*${f3(lift)},0,255)'`;
    out.push(`lutrgb=r=${e(gain[0])}:g=${e(gain[1])}:b=${e(gain[2])}`);
  }
  if (shadows || highlights) {
    const n = '(val/255)';
    const e = `'clip(255*(${n}+${f3(0.9 * shadows)}*${n}*pow(1-${n},2)+${f3(0.9 * highlights)}*pow(${n},2)*(1-${n})),0,255)'`;
    out.push(`lutrgb=r=${e}:g=${e}:b=${e}`);
  }
  const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  if (matrix.some((m, i) => Math.abs(m - identity[i]) > 0.001)) {
    const keys = ['rr', 'rg', 'rb', 'gr', 'gg', 'gb', 'br', 'bg', 'bb'];
    out.push('colorchannelmixer=' + keys.map((k, i) => `${k}=${f3(matrix[i])}`).join(':'));
  }
  return out;
}

function effectFilters(c, W, H) {
  const short = Math.min(W, H);
  switch (c.effect) {
    case 'blur': return [`gblur=sigma=${f3(short * 0.008)}`];
    case 'grain': return ['format=gbrap', 'noise=c0s=18:c0f=t+u:c1s=18:c1f=t+u:c2s=18:c2f=t+u', 'format=rgba'];
    case 'glitch': { const k = Math.min(255, Math.round(short * 0.01)); return [`rgbashift=rh=${k}:bh=-${k}:edge=smear`, 'format=rgba']; }
    case 'pixel': { const k = Math.max(2, Math.round(short / 60)); return [`pixelize=w=${k}:h=${k}`, 'format=rgba']; }
    case 'invert': return ['lutrgb=r=negval:g=negval:b=negval'];
    case 'sepia': return ['colorchannelmixer=rr=.393:rg=.769:rb=.189:gr=.349:gg=.686:gb=.168:br=.272:bg=.534:bb=.131'];
    case 'vhs': { const k = Math.min(255, Math.round(short * 0.006)); return [`rgbashift=rh=${k}:bh=-${k}:edge=smear`, 'format=gbrap', 'noise=c0s=14:c0f=t+u:c1s=14:c1f=t+u:c2s=14:c2f=t+u', 'format=rgba']; }
    case 'strobe': return ["lutrgb=r='min(255,val+150)':g='min(255,val+150)':b='min(255,val+150)':enable='lt(mod(t,0.5),0.1)'"];
    case 'posterize': return ["lutrgb=r='min(255,floor(val/64)*85)':g='min(255,floor(val/64)*85)':b='min(255,floor(val/64)*85)'"];
    case 'solarize': return ["lutrgb=r='if(gt(val,127),255-val,val)':g='if(gt(val,127),255-val,val)':b='if(gt(val,127),255-val,val)'"];
    default: return [];
  }
}

// atempo works best in 0.5..2 steps, so chain it.
function tempo(speed) {
  const out = [];
  while (speed > 2) { out.push('atempo=2'); speed /= 2; }
  while (speed < 0.5) { out.push('atempo=0.5'); speed *= 2; }
  out.push(`atempo=${f3(speed)}`);
  return out;
}

const SIZES = { '480': 480, '720': 720, '1080': 1080, '1440': 1440, '2160': 2160, '4320': 4320 };
const RATIOS = { '16:9': [16, 9], '9:16': [9, 16], '1:1': [1, 1], '4:5': [4, 5], '4:3': [4, 3], '3:2': [3, 2], '21:9': [21, 9], '3:4': [3, 4], '2:1': [2, 1], '2.35:1': [47, 20] };

function buildArgs(body, work, outFile) {
  const p = body.project || {};
  const clips = Array.isArray(p.clips) ? p.clips.slice(0, 200) : [];
  if (!clips.length) throw new Error('The timeline is empty');
  const TRACKS = new Set(['video', 'overlay', 'text', 'audio']);
  for (const c of clips) {
    if (!c || !TRACKS.has(c.track)) throw new Error('The project contains an invalid clip. Remove it and try again.');
    if (c.trans && c.trans !== 'none' && !(c.trans in FX.TRANSITIONS)) c.trans = 'none';
  }
  const used = clips.filter(c => c.track === 'video' || c.track === 'overlay').map(c => {
    const m = loadMedia(c.mediaId);
    if (m.kind !== 'video' && m.kind !== 'image') throw new Error('A picture clip is not a video or photo. Replace it and try again.');
    return m;
  });
  // "auto": never go below the biggest source video or photo.
  const biggest = Math.max(0, ...used.map(m => Math.min(m.width, m.height)));
  const short = SIZES[body.quality] || Object.values(SIZES).find(v => v >= biggest) || (biggest ? 4320 : 1080);
  const [rw, rh] = RATIOS[p.ratio] || RATIOS['16:9'];
  const unit = short / Math.min(rw, rh);
  const even = n => Math.round(n / 2) * 2;
  let W = even(rw * unit), H = even(rh * unit);
  if (Math.max(W, H) > 7680) { const k = 7680 / Math.max(W, H); W = even(W * k); H = even(H * k); }
  const fps = [24, 25, 30, 50, 60, 120].includes(Number(body.fps)) ? Number(body.fps)
    : Math.round(Math.min(60, Math.max(0, ...used.map(m => m.fps || 0)))) || 30;
  const crf = { best: 15, high: 18, small: 23 }[body.bitrate] || 15;

  const items = clips.map(c => {
    const start = num(c.start, 0, 7200, 0), dur = num(c.duration, 0.1, 7200, 1);
    return { c, start, dur, end: start + dur };
  });
  const total = Math.max(...items.map(i => i.end));
  if (total > 7200) throw new Error('Video is longer than 2 hours');

  const args = ['-y', '-nostdin', '-hide_banner', '-loglevel', 'error', '-progress', 'pipe:1'];
  const bg = /^#[0-9a-f]{6}$/i.test(p.bg) ? '0x' + p.bg.slice(1) : 'black';
  const graph = [`color=c=${bg}:s=${W}x${H}:r=${fps}:d=${f3(total)},format=rgba[base0]`];
  const audio = [], music = [];
  let input = 0, layer = 0;
  const info = FX.layout(items.map(i => i.c));
  // Lower tracks first so upper tracks are drawn on top.
  const order = { video: 0, overlay: 1, text: 2, audio: 3 };
  items.sort((a, b) => order[a.c.track] - order[b.c.track] || a.start - b.start);

  const png = (dataUrl, name) => {
    const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
    if (!m) return null;
    const file = path.join(work, name);
    fs.writeFileSync(file, Buffer.from(m[1], 'base64'));
    return file;
  };
  const stillInput = (file, dur) => {
    args.push('-loop', '1', '-framerate', String(fps), '-t', f3(dur), '-protocol_whitelist', 'file', '-i', file);
    return input++;
  };

  for (const { c, start, dur, end } of items) {
    const extra = info[c.id];
    const len = dur + extra.hold; // the clip stays a little longer under the next transition
    let media = null, speed = 1, offset = 0, n;
    if (c.track === 'text') {
      const file = png((body.textImages || {})[c.id], `text${input}.png`);
      if (!file) continue;
      n = stillInput(file, len);
    } else {
      media = loadMedia(c.mediaId);
      speed = media.kind === 'image' ? 1 : num(c.speed, 0.25, 4, 1);
      offset = media.kind === 'image' ? 0 : num(c.offset, 0, 36000, 0);
      if (media.kind === 'image') args.push('-loop', '1', '-framerate', String(fps), '-t', f3(len));
      else args.push('-ss', f3(offset), '-t', f3(len * speed));
      args.push('-protocol_whitelist', 'file', '-i', media.file);
      n = input++;
    }

    if (c.track !== 'audio') {
      const move = FX.motion({ ...c, duration: dur }, extra.in, 't');
      let source = `[${n}:v]`;
      const during = `enable='between(t,${f3(start)},${f3(start + len - 0.001)})'`;
      if (c.bgBlur && c.track === 'video') {
        graph.push(`[${n}:v]split[fg${n}][bg${n}]`);
        source = `[fg${n}]`;
        const back = [`setpts=(PTS-STARTPTS)/${f3(speed)}`, `fps=${fps}`, `tpad=stop_mode=clone:stop_duration=${f3(len)}`, `trim=duration=${f3(len)}`,
          `scale=${W}:${H}:force_original_aspect_ratio=increase`, `crop=${W}:${H}`, 'setsar=1', `gblur=sigma=${f3(Math.min(W, H) * 0.03)}`, 'format=rgba', `setpts=PTS+${f3(start)}/TB`];
        graph.push(`[bg${n}]${back.join(',')}[back${n}]`, `[base${layer}][back${n}]overlay=eof_action=pass:${during}[base${layer + 1}]`);
        layer++;
      }
      const fl = [`setpts=(PTS-STARTPTS)/${f3(speed)}`, `fps=${fps}`,
        `tpad=stop_mode=clone:stop_duration=${f3(len)}`, `trim=duration=${f3(len)}`];
      if (c.track === 'text') {
        fl.push(`scale=${W}:${H}`, 'format=rgba');
      } else {
        const scale = num(c.scale, 0.1, 3, 1);
        const [l, r, t, b] = ['cropL', 'cropR', 'cropT', 'cropB'].map(k => num(c[k], 0, 0.45, 0));
        if (l || r || t || b) fl.push(`crop=iw*${f3(1 - l - r)}:ih*${f3(1 - t - b)}:iw*${f3(l)}:ih*${f3(t)}`);
        fl.push(`scale=${even(W * scale)}:${even(H * scale)}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos`, 'setsar=1');
        if (c.enhance) fl.push('hqdn3d=1.5:1.5:6:6', 'unsharp=5:5:0.7:5:5:0');
        else if (body.sharpen) fl.push('unsharp=5:5:0.6:5:5:0');
        const key = c.chroma && /^#[0-9a-f]{6}$/i.test(c.chromaColor || '#00ff00') ? (c.chromaColor || '#00ff00').slice(1) : null;
        if (key) fl.push('format=yuva444p', `chromakey=0x${key}:${f3(num(c.similarity, 0.01, 0.6, 0.18))}:0.08`);
        fl.push('format=rgba');
        if (c.flip) fl.push('hflip');
        if (c.flipV) fl.push('vflip');
        if (c.effect === 'mirror') {
          graph.push(`${source}${fl.join(',')},split[ml${n}][mr${n}]`);
          graph.push(`[ml${n}]crop=trunc(iw/2):ih:0:0[mL${n}]`, `[mr${n}]crop=trunc(iw/2):ih:0:0,hflip[mR${n}]`);
          fl.length = 0;
        }
        fl.push(...colorFilters(c), ...effectFilters(c, W, H));
        const opacity = num(c.opacity, 0, 1, 1);
        fl.push('format=rgba');
        if (opacity < 1) fl.push(`colorchannelmixer=aa=${f3(opacity)}`);
        if (c.circle) fl.push("geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*lte(hypot(X-W/2,Y-H/2),min(W,H)/2)'", 'format=rgba');
      }
      if (extra.in && (extra.in.type === 'black' || extra.in.type === 'white')) fl.push(`fade=t=in:st=0:d=${f3(extra.in.d)}:color=${extra.in.type}`);
      if (extra.out) fl.push(`fade=t=out:st=${f3(dur - extra.out.d)}:d=${f3(extra.out.d)}:color=${extra.out.type}`);
      if (move.fadeIn) fl.push(`fade=t=in:st=0:d=${f3(move.fadeIn)}:alpha=1`);
      if (move.fadeOut) fl.push(`fade=t=out:st=${f3(dur - move.fadeOut)}:d=${f3(move.fadeOut)}:alpha=1`);
      if (move.wipe) {
        const p = `min(1,T/${f3(move.wipe.d)})`;
        const mask = { 'wipe-right': `lte(X,W*${p})`, 'wipe-left': `gte(X,W*(1-${p}))`, 'wipe-down': `lte(Y,H*${p})`,
          circle: `lte(hypot(X-W/2,Y-H/2),hypot(W/2,H/2)*${p})`, split: `lte(abs(X-W/2),W/2*${p})`,
          diamond: `lte(abs(X-W/2)/W+abs(Y-H/2)/H,${p})`,
          'wipe-up': `gte(Y,H*(1-${p}))`, 'split-v': `lte(abs(Y-H/2),H/2*${p})`, box: `lte(abs(X-W/2),W/2*${p})*lte(abs(Y-H/2),H/2*${p})` }[move.wipe.type];
        fl.push(`geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*${mask}':enable='lt(t,${f3(move.wipe.d)})'`, 'format=rgba');
      }
      if (move.rot) fl.push(`rotate=a='${move.rot}':ow='ceil(hypot(iw,ih)/2)*2':oh=ow:c=black@0`);
      if (move.z) fl.push(`scale=w='max(2,iw*(${move.z}))':h='max(2,ih*(${move.z}))':eval=frame`);
      fl.push(`setpts=PTS+${f3(start)}/TB`);
      const from = c.track !== 'text' && c.effect === 'mirror' ? `[mL${n}][mR${n}]hstack,` : source;
      graph.push(`${from}${fl.join(',')}[v${n}]`);

      const at = FX.motion({ ...c, duration: dur }, extra.in, `(t-${f3(start)})`);
      let x = `(W-w)/2+${f3(num(c.x, -1, 1, 0))}*W`;
      let y = `(H-h)/2+${f3(num(c.y, -1, 1, 0))}*H`;
      if (at.x) x += `+W*(${at.x})`;
      if (at.y) y += `+H*(${at.y})`;
      graph.push(`[base${layer}][v${n}]overlay=x='${x}':y='${y}':eof_action=pass:${during}[base${layer + 1}]`);
      layer++;

      // Vignette, bars, snow, rain and hearts are a picture drawn on top of the clip.
      const falling = { snow: 0.12, rain: 1.4, hearts: 0.18, confetti: 0.3, stars: 0.06 }[c.effect];
      const file = falling || c.effect === 'vignette' || c.effect === 'bars' ? png((body.effectImages || {})[c.effect], `${c.effect}${input}.png`) : null;
      if (file && c.track !== 'text') {
        const m = stillInput(file, len);
        const prep = `[${m}:v]scale=${W}:${H},format=rgba,setpts=PTS-STARTPTS+${f3(start)}/TB`;
        if (falling) {
          const y = `mod((t-${f3(start)})*${f3(falling)}*H,H)`;
          graph.push(`${prep},split[p${m}][q${m}]`, `[base${layer}][p${m}]overlay=y='${y}':eof_action=pass:${during}[base${layer + 1}]`,
            `[base${layer + 1}][q${m}]overlay=y='${y}-H':eof_action=pass:${during}[base${layer + 2}]`);
          layer += 2;
        } else {
          graph.push(`${prep}[v${m}]`, `[base${layer}][v${m}]overlay=eof_action=pass:${during}[base${layer + 1}]`);
          layer++;
        }
      }
    }

    const fadeIn = num(c.fadeIn, 0, dur / 2, 0), fadeOut = num(c.fadeOut, 0, dur / 2, 0);
    if (media && media.hasAudio && media.kind !== 'image') {
      const volume = num(c.volume, 0, 2, 1);
      if (volume === 0) continue;
      const fl = ['asetpts=PTS-STARTPTS', ...tempo(speed), `atrim=0:${f3(dur)}`, 'aresample=48000', 'aformat=channel_layouts=stereo', `volume=${f3(volume)}`];
      if (fadeIn) fl.push(`afade=t=in:st=0:d=${f3(fadeIn)}`);
      if (fadeOut) fl.push(`afade=t=out:st=${f3(dur - fadeOut)}:d=${f3(fadeOut)}`);
      fl.push(`adelay=${Math.round(start * 1000)}:all=1`);
      graph.push(`[${n}:a]${fl.join(',')}[a${n}]`);
      (c.track === 'audio' ? music : audio).push(`[a${n}]`);
    }
  }

  graph.push(`[base${layer}]format=yuv420p[vout]`);
  graph.push(`anullsrc=r=48000:cl=stereo,atrim=0:${f3(total)}[silence]`);
  if (body.duck && audio.length && music.length) {
    // Music gets quieter while the video (or voice on it) has sound.
    graph.push(`${audio.join('')}amix=inputs=${audio.length}:normalize=0:dropout_transition=0,apad,atrim=0:${f3(total)},asplit[speech][key]`);
    graph.push(`${music.join('')}amix=inputs=${music.length}:normalize=0:dropout_transition=0,apad,atrim=0:${f3(total)}[bed]`);
    graph.push('[bed][key]sidechaincompress=threshold=0.03:ratio=8:attack=20:release=400[ducked]');
    audio.length = 0;
    audio.push('[speech]', '[ducked]');
  } else audio.push(...music);
  graph.push(`[silence]${audio.join('')}amix=inputs=${audio.length + 1}:duration=first:normalize=0,alimiter=limit=0.95[aout]`);

  const soundOnly = body.format === 'mp3';
  // For MP3, leave the picture out completely.
  if (soundOnly) graph.splice(0, graph.length, ...graph.filter(line => /^(\[\d+:a\]|\[a\d+\]|\[speech\]|\[bed\]|anullsrc|\[silence\])/.test(line)));
  const script = path.join(work, 'graph.txt');
  fs.writeFileSync(script, graph.join(';\n'));
  args.push(version >= 7 ? '-/filter_complex' : '-filter_complex_script', script);
  if (soundOnly) args.push('-map', '[aout]', '-c:a', 'libmp3lame', '-b:a', '320k');
  else {
    const hevc = body.codec === 'h265';
    args.push('-map', '[vout]', '-map', '[aout]', '-c:v', hevc ? 'libx265' : 'libx264', '-preset', 'medium',
      '-crf', String(hevc ? crf + 4 : crf), ...(hevc ? ['-tag:v', 'hvc1'] : []), '-c:a', 'aac', '-b:a', '320k', '-movflags', '+faststart');
  }
  args.push('-t', f3(total), outFile);
  return { args, total, W, H };
}

const jobs = new Map();
let running = false;

app.post('/api/export', (req, res) => {
  if (running) return res.status(429).json({ error: 'Another export is running. Please wait.' });
  const id = crypto.randomUUID();
  const work = path.join(DIRS.tmp, id);
  fs.mkdirSync(work);
  const ext = ['mov', 'mp3'].includes(req.body.format) ? req.body.format : 'mp4';
  const out = path.join(DIRS.exports, `${id}.${ext}`);
  let built;
  try { built = buildArgs(req.body, work, out); }
  catch (e) {
    safeRm(work);
    return res.status(400).json({ error: e.message });
  }
  startJob(res, id, built, out, work, 'Export failed.');
});

// Turn one video into HD / 4K with noise clean-up and sharpening.
app.post('/api/enhance', (req, res) => {
  if (running) return res.status(429).json({ error: 'Another export is running. Please wait.' });
  let media;
  try { media = loadMedia(req.body.mediaId); } catch (e) { return res.status(400).json({ error: e.message }); }
  if (media.kind !== 'video') return res.status(400).json({ error: 'Choose a video' });
  if (media.duration > 600) return res.status(400).json({ error: 'Enhance works on clips up to 10 minutes. Cut a shorter clip first.' });
  const id = crypto.randomUUID();
  const out = path.join(DIRS.exports, id + '.mp4');
  const short = SIZES[req.body.quality] || 1080;
  const fl = [];
  if (req.body.denoise) fl.push('hqdn3d=1.5:1.5:6:6');
  // Short side becomes the chosen size; the long side is capped at 3840.
  fl.push(`scale=w='trunc(iw*sar*min(${short}/min(iw*sar\\,ih)\\,3840/max(iw*sar\\,ih))/2)*2':h='trunc(ih*min(${short}/min(iw*sar\\,ih)\\,3840/max(iw*sar\\,ih))/2)*2':flags=lanczos`, 'setsar=1');
  if (req.body.sharpen) fl.push('unsharp=5:5:0.7:5:5:0');
  fl.push('format=yuv420p');
  const args = ['-y', '-nostdin', '-hide_banner', '-loglevel', 'error', '-progress', 'pipe:1',
    '-protocol_whitelist', 'file', '-i', media.file, '-map', '0:V:0', '-map', '0:a:0?', '-vf', fl.join(','),
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out];
  const name = media.name.replace(/\.[^.]+$/, '') + ' enhanced.mp4';
  startJob(res, id, { args, total: media.duration || 1, after: async job => {
    const copy = path.join(DIRS.tmp, id + '.mp4');
    try { fs.copyFileSync(out, copy); job.media = await importFile(copy, name); }
    finally { safeRm(copy); }
  } }, out, null, 'Enhance failed.');
});

// One-tap tools. Each makes a NEW file in the library; the original is never changed.
const voice = f => ({ audio: f, audioOnly: true });
const TOOLS = {
  reverse: { video: 'reverse', audio: 'areverse', limit: 8, label: 'reversed' },
  stabilize: { video: 'deshake=rx=32:ry=32:edge=mirror', label: 'stabilized' },
  smooth: { video: 'scale=w=min(iw\\,1920):h=-2,setpts=2*PTS,minterpolate=fps=60:mi_mode=mci', audio: 'atempo=0.5', limit: 10, label: 'smooth slow', stretch: 2 },
  extract: { audioOnly: true, label: 'sound' },
  denoise: { ...voice('afftdn=nf=-25'), label: 'less noise' },
  clearvoice: { ...voice('highpass=f=80,afftdn=nf=-25,acompressor=threshold=0.1:ratio=3,loudnorm=I=-16:TP=-1.5'), label: 'clear voice' },
  deep: { ...voice('asetrate=38400,aresample=48000,atempo=1.25'), label: 'deep voice' },
  high: { ...voice('asetrate=60000,aresample=48000,atempo=0.8'), label: 'high voice' },
  robot: { ...voice("afftfilt=real='hypot(re,im)*sin(0)':imag='hypot(re,im)*cos(0)':win_size=512:overlap=0.75"), label: 'robot' },
  echo: { ...voice('aecho=0.8:0.9:220:0.4'), label: 'echo' },
  radio: { ...voice('highpass=f=300,lowpass=f=3000,acompressor=ratio=6'), label: 'radio' },
  bass: { ...voice('bass=g=8,alimiter'), label: 'bass boost' },
  treble: { ...voice('treble=g=6,alimiter'), label: 'bright' }
};

app.post('/api/process', (req, res) => {
  if (running) return res.status(429).json({ error: 'Another job is running. Please wait.' });
  let media;
  try { media = loadMedia(req.body.mediaId); } catch (e) { return res.status(400).json({ error: e.message }); }
  const freeze = req.body.tool === 'freeze';
  const t = Object.prototype.hasOwnProperty.call(TOOLS, req.body.tool) ? TOOLS[req.body.tool] : null;
  if (!t && !freeze) return res.status(400).json({ error: 'Unknown tool' });
  if (media.kind === 'image' || (freeze && media.kind !== 'video')) return res.status(400).json({ error: 'Choose a video clip' });
  const isVideo = media.kind === 'video' && !freeze && !t.audioOnly;
  if (t && !media.hasAudio) return res.status(400).json({ error: 'This clip has no sound' });
  if (t && !isVideo && !t.audio && !t.audioOnly) return res.status(400).json({ error: 'This tool needs a video' });
  if (t && t.limit && media.duration > t.limit) return res.status(400).json({ error: `This tool works on clips up to ${t.limit} seconds. Cut a shorter file first.` });

  const id = crypto.randomUUID();
  const ext = freeze ? 'png' : isVideo ? 'mp4' : 'm4a';
  const out = path.join(DIRS.exports, `${id}.${ext}`);
  const args = ['-y', '-nostdin', '-hide_banner', '-loglevel', 'error', '-progress', 'pipe:1'];
  if (freeze) args.push('-ss', f3(num(req.body.time, 0, Math.max(0, media.duration - 0.05), 0)));
  args.push('-protocol_whitelist', 'file', '-i', media.file);
  if (freeze) args.push('-frames:v', '1');
  else if (isVideo) {
    args.push('-map', '0:V:0', '-map', '0:a:0?');
    args.push('-vf', [t.video, 'scale=trunc(iw/2)*2:trunc(ih/2)*2', 'format=yuv420p'].filter(Boolean).join(','));
    if (media.hasAudio && t.audio) args.push('-af', t.audio);
    args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '15', '-c:a', 'aac', '-b:a', '320k');
  } else {
    args.push('-vn', ...(t.audio ? ['-af', t.audio] : []), '-ar', '48000', '-c:a', 'aac', '-b:a', '320k');
  }
  args.push(out);
  const name = `${media.name.replace(/\.[^.]+$/, '')} ${freeze ? 'freeze' : t.label}.${ext}`;
  startJob(res, id, { args, total: (media.duration || 1) * ((t && t.stretch) || 1), after: keep(id, out, name) }, out, null, 'Tool failed.');
});

const SOUNDS = {
  whoosh: "anoisesrc=d=0.8:c=pink:a=0.8,afade=t=in:d=0.45,afade=t=out:st=0.45:d=0.35,highpass=f=300",
  pop: "sine=f=520:d=0.12,afade=t=out:d=0.12,volume=4",
  click: "anoisesrc=d=0.04:a=0.8,highpass=f=2000,afade=t=out:d=0.04",
  boom: "sine=f=55:d=1.5,afade=t=out:d=1.5,volume=6,alimiter",
  riser: "aevalsrc='0.4*sin(2*PI*(200+250*t)*t)':d=2,afade=t=in:d=1.8",
  beep: "sine=f=1000:d=0.3,volume=3",
  notification: "aevalsrc='0.5*sin(2*PI*if(lt(t,0.15),880,1320)*t)':d=0.45,afade=t=out:st=0.25:d=0.2",
  heartbeat: "aevalsrc='sin(2*PI*60*t)*(exp(-25*mod(t,1))+0.7*exp(-25*mod(t+0.75,1)))':d=3"
};
app.post('/api/sfx/:name', async (req, res) => {
  if (!Object.prototype.hasOwnProperty.call(SOUNDS, req.params.name)) return res.status(404).json({ error: 'Not found' });
  const file = path.join(DIRS.tmp, crypto.randomUUID() + '.wav');
  try {
    await new Promise((ok, no) => execFile(FFMPEG, ['-y', '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', SOUNDS[req.params.name], '-ar', '48000', file], e => e ? no(e) : ok()));
    res.json(await importFile(file, req.params.name + '.wav'));
  } catch (e) { console.error(e.message); safeRm(file); res.status(500).json({ error: 'Could not make this sound' }); }
});

// ---------- Auto captions (free speech model that runs on this computer) ----------
const MODELS = { fast: 'Xenova/whisper-base', better: 'Xenova/whisper-small' };
const LANGUAGES = ['english', 'urdu', 'hindi', 'arabic', 'punjabi', 'pashto', 'spanish', 'french'];
const speech = {};
async function transcriber(name) {
  if (!speech[name]) {
    const lib = await import('@huggingface/transformers');
    if (lib.env) lib.env.cacheDir = path.join(DATA, 'models');
    speech[name] = await lib.pipeline('automatic-speech-recognition', name, { dtype: 'q8' });
  }
  return speech[name];
}

let captionRunning = false;
app.post('/api/captions', (req, res) => {
  if (captionRunning) return res.status(429).json({ error: 'Captions are already being made. Please wait.' });
  let media;
  try { media = loadMedia(req.body.mediaId); } catch (e) { return res.status(400).json({ error: e.message }); }
  if (!media.hasAudio) return res.status(400).json({ error: 'This clip has no sound' });
  const start = num(req.body.offset, 0, 36000, 0), length = num(req.body.duration, 0.5, 900, 60);
  const model = MODELS[req.body.quality] || MODELS.fast;
  const language = LANGUAGES.includes(req.body.language) ? req.body.language : null;
  const id = crypto.randomUUID(), raw = path.join(DIRS.tmp, id + '.f32');
  const job = { status: 'running', progress: 0.05, stage: 'Preparing audio…' };
  jobs.set(id, job);
  captionRunning = true;
  res.json({ id });
  (async () => {
    try {
      await convert(media.file, raw, ['-t', f3(length), '-vn', '-ac', '1', '-ar', '16000', '-f', 'f32le'], ['-ss', f3(start)]);
      const bytes = fs.readFileSync(raw);
      const samples = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length - bytes.length % 4));
      job.progress = 0.2; job.stage = 'Loading speech model (first use downloads it)…';
      const run = await transcriber(model);
      job.progress = 0.5; job.stage = 'Listening to your clip…';
      const out = await run(samples, { return_timestamps: true, chunk_length_s: 30, stride_length_s: 5, task: 'transcribe', ...(language ? { language } : {}) });
      let prev = 0;
      job.captions = (out.chunks || []).map(c => {
        const from = Math.max(prev, c.timestamp?.[0] ?? prev);
        const to = Math.min(length, Math.max(from + 0.2, c.timestamp?.[1] ?? Math.min(length, from + 4)));
        prev = to;
        return { from, to, words: String(c.text).trim() };
      }).filter(c => c.words);
      Object.assign(job, { status: 'done', progress: 1, stage: 'Done' });
    } catch (e) {
      console.error(e);
      const missing = /Cannot find (package|module)/.test(e.message);
      Object.assign(job, { status: 'error', error: missing ? 'The caption tool is not installed. Run "npm install" again.'
        : 'Auto captions failed: ' + cleanError(e.message) });
    } finally { captionRunning = false; safeRm(raw); }
  })().catch(e => { console.error('Captions job error:', e); captionRunning = false; safeRm(raw); });
});

// ---------- Text to speech (uses the voices already in Windows, Mac or Linux) ----------
function speak(textFile, out) {
  const run = (cmd, args) => new Promise((ok, no) => execFile(cmd, args, { timeout: 60000 }, e => e ? no(e) : ok()));
  if (process.platform === 'darwin') return run('say', ['-f', textFile, '-o', out]);
  if (process.platform === 'win32') {
    const q = s => s.replace(/'/g, "''");
    const script = `Add-Type -AssemblyName System.Speech; $v = New-Object System.Speech.Synthesis.SpeechSynthesizer; $v.SetOutputToWaveFile('${q(out)}'); $v.Speak([IO.File]::ReadAllText('${q(textFile)}', [Text.Encoding]::UTF8)); $v.Dispose()`;
    return run('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')]);
  }
  return run('espeak-ng', ['-f', textFile, '-w', out]);
}
app.post('/api/tts', async (req, res) => {
  const text = String(req.body.text || '').trim();
  if (!text) return res.status(400).json({ error: 'Type some words first' });
  if (text.length > 1000) return res.status(400).json({ error: 'Text is too long. Keep it under 1000 characters.' });
  const base = path.join(DIRS.tmp, crypto.randomUUID());
  const out = base + (process.platform === 'darwin' ? '.aiff' : '.wav');
  try {
    fs.writeFileSync(base + '.txt', text);
    await speak(base + '.txt', out);
    res.json(await importFile(out, 'speech' + path.extname(out)));
  } catch (e) {
    console.error(e.message);
    const hint = process.platform === 'linux' ? 'Install espeak-ng on the server (apt-get install espeak-ng).' : 'Check that a system voice is available.';
    res.status(500).json({ error: 'No voice could be used on this server. ' + hint });
  } finally { safeRm(base + '.txt'); safeRm(out); }
});

// Put a finished file into the media library.
function keep(id, out, name) {
  return async job => {
    const copy = path.join(DIRS.tmp, id + path.extname(out));
    try { fs.copyFileSync(out, copy); job.media = await importFile(copy, name); }
    finally { safeRm(copy); }
  };
}

const activeJobs = new Map();
function startJob(res, id, built, out, work, label = 'Export failed.') {
  running = true;
  const job = { status: 'running', progress: 0, width: built.W, height: built.H };
  jobs.set(id, job);
  const ff = spawn(FFMPEG, built.args);
  activeJobs.set(id, ff);
  let log = '';
  ff.stderr.on('data', d => { log = (log + d).slice(-3000); });
  ff.stdout.on('data', d => {
    const m = [...String(d).matchAll(/out_time_us=(\d+)/g)].pop();
    if (m) job.progress = Math.min(0.99, m[1] / 1e6 / built.total);
  });
  let ended = false;
  const timer = setTimeout(() => { try { ff.kill('SIGKILL'); } catch {} }, 60 * 60 * 1000);
  const finish = async ok => {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    activeJobs.delete(id);
    try {
      if (ok && built.after) {
        try { await built.after(job); }
        catch (e) { console.error(e); ok = false; log = e.message; }
      }
      if (work) safeRm(work);
      if (ok) Object.assign(job, { status: 'done', progress: 1, url: `/exports/${path.basename(out)}` });
      else {
        console.error(log);
        safeRm(out);
        const detail = log.split('\n').map(l => l.trim()).filter(l => l && !/[A-Za-z]:\\|\//.test(l)).pop();
        Object.assign(job, { status: 'error', error: label + (detail ? ' ' + detail.slice(0, 180) : '') });
      }
    } finally {
      running = false;
      setTimeout(() => { if (jobs.get(id) === job && job.status !== 'running') jobs.delete(id); }, 30 * 60 * 1000).unref();
    }
  };
  ff.on('error', e => { log += e.message; finish(false); });
  ff.on('close', code => finish(code === 0));
  res.json({ id });
}

app.get('/api/export/:id', (req, res) => {
  const job = jobs.get(req.params.id);
  job ? res.json(job) : res.status(404).json({ error: 'Not found' });
});
app.post('/api/export/:id/cancel', (req, res) => {
  const ff = activeJobs.get(req.params.id);
  if (!ff) return res.status(404).json({ error: 'Not found' });
  try { ff.kill('SIGKILL'); } catch {}
  res.json({ ok: true });
});

require('./ai-editor/server')(app, { loadMedia, importFile, FFMPEG, DIRS });
// Always answer with a readable reason, never an empty failure.
app.use((err, req, res, next) => {
  console.error(err);
  const reasons = { ENOSPC: 'The disk is full. Free some space and try again.', EPERM: 'The server could not write this file. Move DATA_DIR to a writable folder.',
    EACCES: 'No permission to write in this folder. Check DATA_DIR permissions.', ENOENT: 'The data folder is missing. Restart the app.',
    LIMIT_FILE_SIZE: 'This file is bigger than 8 GB.' };
  const status = err.code === 'LIMIT_FILE_SIZE' || err.type === 'entity.too.large' ? 413 : (err.status || err.statusCode || 500);
  const message = status < 500 ? (reasons[err.code] || err.message) : (reasons[err.code] || 'Server error. Please try again.');
  res.status(status).json({ error: message });
});

function start() {
  const server = app.listen(PORT, HOST);
  server.requestTimeout = 60 * 60 * 1000; // large uploads from phones can be slow
  server.once('error', e => {
    console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is already in use. Close the other CutStudio instance (or set PORT) and try again.` : e.message);
    process.exit(1);
  });
  server.once('listening', () => {
    const url = `http://localhost:${PORT}`;
    console.log(`CutStudio is running: ${url}`);
    if (HOST === '0.0.0.0') {
      Object.values(os.networkInterfaces()).flat()
        .filter(i => i.family === 'IPv4' && !i.internal)
        .forEach(i => console.log(`On your phone or tablet (same Wi-Fi): http://${i.address}:${PORT}`));
    }
    if (process.env.OPEN_BROWSER && process.platform === 'win32') execFile('cmd', ['/c', 'start', '', url]);
  });
}
start();

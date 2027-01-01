// AI Editor: sends sampled frames + audio + your prompt to Gemini and returns an edit plan.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { execFile } = require('child_process');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { fal } = require('@fal-ai/client');
const FX = require('../public/shared.js');
const BASE = process.env.GEMINI_BASE || 'https://generativelanguage.googleapis.com/v1beta/models/';
const safeRm = p => { try { fs.rmSync(p, { recursive: true, force: true }); } catch {} };
class InputError extends Error {}
const MAX_DOWNLOAD = 500 * 1024 * 1024;
const FAL_TIMEOUT = Number(process.env.FAL_TIMEOUT_MS) || 600000;
// Paid API calls allowed per visitor per hour. This slows abuse; it does NOT replace login.
const HOURLY_LIMIT = Number(process.env.AI_HOURLY_LIMIT) || 20;
const hits = new Map();
const limited = (req, res) => {
  const now = Date.now(), who = req.ip || 'unknown';
  for (const [k, v] of hits) if (now - v.start > 3600000) hits.delete(k);
  const h = hits.get(who) || { start: now, n: 0 };
  hits.set(who, h);
  if (++h.n <= HOURLY_LIMIT) return false;
  res.status(429).json({ error: 'Hourly AI limit reached. Please try again later.' });
  return true;
};

module.exports = (app, { loadMedia, importFile, FFMPEG, DIRS }) => {
  app.get('/ai-editor/client.js', (req, res) => res.sendFile(path.join(__dirname, 'client.js')));
  const ff = args => new Promise((ok, no) => execFile(FFMPEG, ['-y', '-nostdin', '-v', 'error', '-protocol_whitelist', 'file', ...args],
    { timeout: 180000, maxBuffer: 1e6 }, e => e ? no(e) : ok()));

  const config = () => {
    let c = {};
    try { c = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8')); } catch {}
    return { ...c,
      geminiKey: process.env.GEMINI_API_KEY || c.geminiKey || '',
      pexelsKey: process.env.PEXELS_API_KEY || c.pexelsKey || '',
      falKey: process.env.FAL_KEY || c.falKey || '' };
  };

  async function download(url, dest) {
    const r = await fetch(url, { signal: AbortSignal.timeout(120000) });
    if (!r.ok || !r.body) throw new Error('Download failed (' + r.status + ')');
    let size = 0;
    const cap = new Transform({ transform(chunk, enc, done) {
      size += chunk.length;
      done(size > MAX_DOWNLOAD ? new Error('Downloaded file is too large.') : null, chunk);
    } });
    await pipeline(Readable.fromWeb(r.body), cap, fs.createWriteStream(dest));
  }

  async function gemini(cfg, body) {
    const models = [...new Set([cfg.model, 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite'].filter(Boolean))];
    let last = 'Gemini did not return a usable answer.';
    for (const m of models) {
      try {
        const r = await fetch(`${BASE}${m}:generateContent`, { method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': cfg.geminiKey },
          body: JSON.stringify(body), signal: AbortSignal.timeout(120000) });
        const data = await r.json().catch(() => ({}));
        if (!r.ok) {
          console.error('[gemini]', m, r.status, data.error?.message || '');
          last = `Gemini error ${r.status}`;
          if (r.status === 401 || r.status === 403) break; // bad key: other models will fail too
          continue;
        }
        const txt = (data.candidates?.[0]?.content?.parts || []).map(p => p.thought ? '' : p.text || '').join('').trim();
        if (!txt) {
          console.error('[gemini]', m, 'empty/blocked:', data.promptFeedback?.blockReason || data.candidates?.[0]?.finishReason || '');
          last = 'Gemini returned an empty or blocked reply.';
          continue;
        }
        return txt;
      } catch (e) { console.error('[gemini]', m, e.message); last = 'Gemini request failed: ' + e.message; }
    }
    throw new Error(last);
  }

  async function stockVideo(cfg, query, orientation) {
    const r = await fetch(`https://api.pexels.com/videos/search?per_page=1&orientation=${orientation}&query=${encodeURIComponent(query)}`,
      { headers: { Authorization: cfg.pexelsKey }, signal: AbortSignal.timeout(30000) });
    if (!r.ok) return null;
    const clip = (await r.json().catch(() => ({}))).videos?.[0];
    const pick = (clip?.video_files || []).filter(f => f.file_type === 'video/mp4' && Math.min(f.width, f.height) <= 1080).sort((a, b) => b.width - a.width)[0];
    if (!pick) return null;
    const tmp = path.join(DIRS.tmp, crypto.randomUUID() + '.mp4');
    try {
      await download(pick.link, tmp);
      const m = await importFile(tmp, `stock ${query}.mp4`);
      const safe = u => /^https:\/\/(www\.)?pexels\.com\//.test(String(u || '')) ? String(u) : '';
      const url = safe(clip?.url), authorUrl = safe(clip?.user?.url);
      if (url && authorUrl) m.credit = { url, authorUrl, author: String(clip?.user?.name || '').slice(0, 120) };
      return m;
    } finally { safeRm(tmp); }
  }

  const RATIOS = ['auto', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16'];
  const DURATIONS = ['auto', ...Array.from({ length: 12 }, (_, i) => String(i + 4))];
  const RESOLUTIONS = ['480p', '720p'];
  const seedanceInput = body => {
    const prompt = String(body.prompt || '').trim();
    const duration = String(body.duration ?? '5');
    const resolution = String(body.resolution ?? '720p');
    const aspect_ratio = String(body.aspect_ratio ?? '16:9');
    if (prompt.length < 3) throw new InputError('Enter a prompt of at least 3 characters.');
    if (!RESOLUTIONS.includes(resolution)) throw new InputError('Resolution must be 480p or 720p.');
    if (!DURATIONS.includes(duration)) throw new InputError('Duration must be auto or between 4 and 15 seconds.');
    if (!RATIOS.includes(aspect_ratio)) throw new InputError('Unsupported aspect ratio.');
    return { prompt: prompt.slice(0, 1000), duration, resolution, aspect_ratio, generate_audio: body.generate_audio !== false };
  };
  async function callSeedance(cfg, body) {
    if (!cfg.falKey) throw new InputError('Put your fal.ai key in ai-editor/config.json or FAL_KEY');
    fal.config({ credentials: cfg.falKey });
    const job = fal.subscribe(cfg.falModel || 'bytedance/seedance-2.0/text-to-video', {
      input: seedanceInput(body),
      logs: true,
      onQueueUpdate(update) {
        if (update.status === 'IN_PROGRESS') for (const log of update.logs || []) console.log('[fal]', log.message);
      }
    });
    // Never stay "busy" forever. Note: fal.ai may still finish (and bill) a job that timed out here.
    let timer;
    const timeout = new Promise((ok, no) => { timer = setTimeout(() => no(new Error('fal.ai timed out')), FAL_TIMEOUT); });
    try { return await Promise.race([job, timeout]); }
    finally { clearTimeout(timer); }
  }
  async function saveVideo(url, name) {
    const tmp = path.join(DIRS.tmp, crypto.randomUUID() + '.mp4');
    try { await download(url, tmp); return await importFile(tmp, name); }
    finally { safeRm(tmp); }
  }
  async function generateVideo(cfg, prompt, ratio, opts = {}) {
    const r = RATIOS.includes(ratio) ? ratio : (ratio === '4:5' ? '3:4' : '16:9');
    const result = await callSeedance(cfg, { prompt, aspect_ratio: r,
      duration: opts.duration, resolution: opts.resolution, generate_audio: opts.audio });
    const video = result?.data?.video;
    if (!video?.url) throw new Error('fal.ai completed without returning a video URL.');
    return saveVideo(video.url, `AI b-roll ${String(prompt || '').slice(0, 60)}.mp4`);
  }

  let genBusy = false;
  app.post('/api/seedance/generate', async (req, res) => {
    if (genBusy) return res.status(429).json({ error: 'Video generation is already running. Please wait.' });
    if (limited(req, res)) return;
    genBusy = true;
    try {
      const cfg = config();
      const result = await callSeedance(cfg, req.body || {});
      const video = result?.data?.video;
      if (!video?.url) return res.status(502).json({ error: 'fal.ai completed without returning a video URL.' });
      const media = await saveVideo(video.url, video.file_name || 'seedance-video.mp4');
      res.json({ videoUrl: video.url, contentType: video.content_type || 'video/mp4',
        fileName: video.file_name || 'seedance-video.mp4', seed: result.data.seed ?? null,
        requestId: result.requestId ?? null, media });
    } catch (e) {
      console.error('Seedance generation failed:', e.message);
      res.status(e instanceof InputError ? 400 : 502).json({ error: e instanceof InputError ? e.message
        : 'Video generation failed. Check your fal.ai key and account balance, then try again.' });
    } finally { genBusy = false; }
  });

  let busy = false;
  app.post('/api/ai/plan', async (req, res) => {
    if (busy) return res.status(429).json({ error: 'The AI is already editing. Please wait.' });
    if (limited(req, res)) return;
    const body = req.body || {};
    const work = path.join(DIRS.tmp, crypto.randomUUID());
    busy = true;
    try {
      const cfg = config();
      if (!cfg.geminiKey) throw new InputError('Put your free Gemini key in ai-editor/config.json or GEMINI_API_KEY');
      let media;
      try { media = loadMedia(body.mediaId); }
      catch (e) { console.error('loadMedia:', e.message); throw new InputError('Video not found. Please import it again.'); }
      if (media.kind !== 'video') throw new InputError('Choose a video');
      if (media.duration > 900) throw new InputError('Use a video of 15 minutes or less');
      const prompt = String(body.prompt || '').slice(0, 3000);
      fs.mkdirSync(work, { recursive: true });
      const step = Math.max(2, media.duration / 30);
      await ff(['-i', media.file, '-vf', `fps=1/${step.toFixed(3)},scale=384:-2`, '-q:v', '6', path.join(work, 'f%03d.jpg')]);
      const parts = [];
      fs.readdirSync(work).filter(f => f.endsWith('.jpg')).sort().forEach((f, i) => parts.push(
        { text: `Frame at about ${(i * step).toFixed(1)}s:` },
        { inline_data: { mime_type: 'image/jpeg', data: fs.readFileSync(path.join(work, f)).toString('base64') } }));
      if (media.hasAudio) {
        const mp3 = path.join(work, 'a.mp3');
        await ff(['-i', media.file, '-vn', '-ac', '1', '-ar', '16000', '-b:a', '32k', mp3]);
        parts.push({ text: 'Audio of the footage:' }, { inline_data: { mime_type: 'audio/mp3', data: fs.readFileSync(mp3).toString('base64') } });
      }

      let research = '';
      if (body.search) research = await gemini(cfg, { tools: [{ google_search: {} }],
        contents: [{ parts: [{ text: `Search the web. In under 150 words, give current video editing style advice for: ${prompt}` }] }] }).catch(() => '');

      parts.push({ text: `You are a professional video editor. Footage length: ${media.duration.toFixed(2)}s.
User request (may be Urdu, Roman Urdu or English): ${prompt}
${research ? 'Style research: ' + research : ''}
Reply with JSON only. All times are seconds in the ORIGINAL footage.
{"ratio":"16:9|9:16|1:1|4:5","summary":"what you did, in the user's language",
"keep":[{"from":0,"to":5,"transition":"none","effect":"none","filter":"Original"}],
"titles":[{"from":0,"to":3,"text":"","style":"Bold Yellow"}],
"captions":[{"from":0,"to":2,"text":""}],
"broll":[{"from":4,"to":7,"query":"English stock video search words","prompt":"Detailed English visual description for generating this clip"}]}
Rules: "keep" is in playing order without overlaps; leave out mistakes, long pauses, repeats and useless parts; never cut mid-word.
Use transitions and effects sparingly. ${body.captions ? 'Write captions for all kept speech in the spoken language, at most 6 words each.' : 'captions must be [].'}
${body.stock && cfg.pexelsKey || body.gen && cfg.falKey ? 'Add at most 3 b-roll items where they help. Give both "query" and "prompt" for each.' : 'broll must be [].'}
transition: ${Object.keys(FX.TRANSITIONS).join(', ')}
effect: ${Object.keys(FX.EFFECTS).join(', ')}
filter: ${Object.keys(FX.FILTERS).join(', ')}
style: Classic, Bold Yellow, Neon, Black Box, Red Box, Gold, Minimal, 3D Pop` });

      const text = await gemini(cfg, { contents: [{ parts }], generationConfig: { responseMimeType: 'application/json' } });
      let plan;
      try { plan = JSON.parse(text.replace(/^```(json)?|```$/g, '').trim()); } catch { throw new Error('The AI reply was not readable. Try again.'); }
      if (!plan || typeof plan !== 'object' || !Array.isArray(plan.keep)) throw new Error('The AI reply had no edit plan. Try again.');
      const broll = [];
      const wanted = (Array.isArray(plan.broll) ? plan.broll : []).filter(b => b && (b.query || b.prompt)).slice(0, 3);
      const orientation = ['9:16', '4:5'].includes(plan.ratio) ? 'portrait' : plan.ratio === '1:1' ? 'square' : 'landscape';
      for (const b of wanted) {
        let m = null;
        if (body.gen && cfg.falKey) {
          m = await generateVideo(cfg, b.prompt || b.query, plan.ratio,
            { duration: body.genDuration, resolution: body.genResolution, audio: body.genAudio }).catch(e => { console.error(e.message); return null; });
        }
        if (!m && body.stock && cfg.pexelsKey) {
          m = await stockVideo(cfg, String(b.query || b.prompt).slice(0, 80), orientation).catch(e => { console.error('[pexels]', e.message); return null; });
        }
        if (m) broll.push({ ...b, media: m });
      }
      res.json({ ...plan, broll });
    } catch (e) {
      console.error('AI plan failed:', e.message);
      res.status(e instanceof InputError ? 400 : 502).json({ error: e instanceof InputError ? e.message
        : 'The AI could not complete this request. Check your Gemini key and try again.' });
    } finally { busy = false; safeRm(work); }
  });
};

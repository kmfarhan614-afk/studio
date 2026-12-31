// AI Editor: sends sampled frames + audio + your prompt to Gemini and returns an edit plan.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { execFile } = require('child_process');
const { fal } = require('@fal-ai/client');
const FX = require('../public/shared.js');
const BASE = process.env.GEMINI_BASE || 'https://generativelanguage.googleapis.com/v1beta/models/';

module.exports = (app, { loadMedia, importFile, FFMPEG, DIRS }) => {
  app.get('/ai-editor/client.js', (req, res) => res.sendFile(path.join(__dirname, 'client.js')));
  const ff = args => new Promise((ok, no) => execFile(FFMPEG, ['-y', '-nostdin', '-v', 'error', ...args], e => e ? no(e) : ok()));

  async function gemini(cfg, body) {
    const models = [cfg.model, 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite'].filter(Boolean);
    let error;
    for (const m of models) {
      const r = await fetch(`${BASE}${m}:generateContent`, { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': cfg.geminiKey }, body: JSON.stringify(body) });
      const data = await r.json().catch(() => ({}));
      if (r.ok) return (data.candidates?.[0]?.content?.parts || []).map(p => p.thought ? '' : p.text || '').join('');
      error = data.error?.message || `Gemini error ${r.status}`;
      if (![404, 429, 500, 503].includes(r.status)) break;
    }
    throw new Error(error);
  }

  async function stockVideo(cfg, query, portrait) {
    const r = await fetch(`https://api.pexels.com/videos/search?per_page=1&orientation=${portrait ? 'portrait' : 'landscape'}&query=${encodeURIComponent(query)}`,
      { headers: { Authorization: cfg.pexelsKey } });
    if (!r.ok) return null;
    const clip = (await r.json().catch(() => ({}))).videos?.[0];
    const pick = (clip?.video_files || []).filter(f => f.file_type === 'video/mp4' && Math.min(f.width, f.height) <= 1080).sort((a, b) => b.width - a.width)[0];
    if (!pick) return null;
    const tmp = path.join(DIRS.tmp, crypto.randomUUID() + '.mp4');
    fs.writeFileSync(tmp, Buffer.from(await (await fetch(pick.link)).arrayBuffer()));
    const m = await importFile(tmp, `stock ${query}.mp4`);
    const safe = u => /^https:\/\/(www\.)?pexels\.com\//.test(String(u || '')) ? String(u) : '';
    const url = safe(clip?.url), authorUrl = safe(clip?.user?.url);
    if (url && authorUrl) m.credit = { url, authorUrl, author: String(clip?.user?.name || '').slice(0, 120) };
    return m;
  }

  const RATIOS = ['auto', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16'];
  const DURATIONS = ['auto', ...Array.from({ length: 12 }, (_, i) => String(i + 4))];
  const RESOLUTIONS = ['480p', '720p'];
  const seedanceInput = body => {
    const prompt = String(body.prompt || '').trim();
    const duration = String(body.duration ?? '5');
    const resolution = String(body.resolution ?? '720p');
    const aspect_ratio = String(body.aspect_ratio ?? '16:9');
    if (prompt.length < 3) throw new Error('Enter a prompt of at least 3 characters.');
    if (!RESOLUTIONS.includes(resolution)) throw new Error('Resolution must be 480p or 720p.');
    if (!DURATIONS.includes(duration)) throw new Error('Duration must be auto or between 4 and 15 seconds.');
    if (!RATIOS.includes(aspect_ratio)) throw new Error('Unsupported aspect ratio.');
    return { prompt: prompt.slice(0, 1000), duration, resolution, aspect_ratio, generate_audio: body.generate_audio !== false };
  };
  async function callSeedance(cfg, body) {
    const credentials = cfg.falKey || process.env.FAL_KEY;
    if (!credentials) throw new Error('Put your fal.ai key in ai-editor/config.json as falKey');
    fal.config({ credentials });
    return fal.subscribe(cfg.falModel || 'bytedance/seedance-2.0/text-to-video', {
      input: seedanceInput(body),
      logs: true,
      onQueueUpdate(update) {
        if (update.status === 'IN_PROGRESS') for (const log of update.logs || []) console.log('[fal]', log.message);
      }
    });
  }
  async function saveVideo(url, name) {
    const tmp = path.join(DIRS.tmp, crypto.randomUUID() + '.mp4');
    fs.writeFileSync(tmp, Buffer.from(await (await fetch(url)).arrayBuffer()));
    return importFile(tmp, name);
  }
  async function generateVideo(cfg, prompt, ratio, opts = {}) {
    const r = RATIOS.includes(ratio) ? ratio : (ratio === '4:5' ? '3:4' : '16:9');
    const result = await callSeedance(cfg, { prompt, aspect_ratio: r,
      duration: opts.duration, resolution: opts.resolution, generate_audio: opts.audio });
    const video = result?.data?.video;
    if (!video?.url) throw new Error('fal.ai completed without returning a video URL.');
    return saveVideo(video.url, `AI b-roll ${String(prompt || '').slice(0, 60)}.mp4`);
  }

  app.post('/api/seedance/generate', async (req, res) => {
    let cfg = {};
    try { cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8')); } catch {}
    try {
      const result = await callSeedance(cfg, req.body || {});
      const video = result?.data?.video;
      if (!video?.url) return res.status(502).json({ error: 'fal.ai completed without returning a video URL.' });
      const media = await saveVideo(video.url, video.file_name || 'seedance-video.mp4');
      res.json({ videoUrl: video.url, contentType: video.content_type || 'video/mp4',
        fileName: video.file_name || 'seedance-video.mp4', seed: result.data.seed ?? null,
        requestId: result.requestId ?? null, media });
    } catch (e) {
      console.error('Seedance generation failed:', e.message);
      res.status(/fal\.ai key/.test(e.message) ? 503 : 500).json({ error: e.message || 'Video generation failed. Check server logs and fal.ai account status.' });
    }
  });

  let busy = false;
  app.post('/api/ai/plan', async (req, res) => {
    if (busy) return res.status(429).json({ error: 'The AI is already editing. Please wait.' });
    const work = path.join(DIRS.tmp, crypto.randomUUID());
    busy = true;
    try {
      let cfg = {};
      try { cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8')); } catch {}
      if (!cfg.geminiKey) throw new Error('Put your free Gemini key in ai-editor/config.json');
      const media = loadMedia(req.body.mediaId);
      if (media.kind !== 'video') throw new Error('Choose a video');
      if (media.duration > 900) throw new Error('Use a video of 15 minutes or less');
      const prompt = String(req.body.prompt || '').slice(0, 3000);
      fs.mkdirSync(work);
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
      if (req.body.search) research = await gemini(cfg, { tools: [{ google_search: {} }],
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
Use transitions and effects sparingly. ${req.body.captions ? 'Write captions for all kept speech in the spoken language, at most 6 words each.' : 'captions must be [].'}
${req.body.stock && cfg.pexelsKey || req.body.gen && (cfg.falKey || process.env.FAL_KEY) ? 'Add at most 3 b-roll items where they help. Give both "query" and "prompt" for each.' : 'broll must be [].'}
transition: ${Object.keys(FX.TRANSITIONS).join(', ')}
effect: ${Object.keys(FX.EFFECTS).join(', ')}
filter: ${Object.keys(FX.FILTERS).join(', ')}
style: Classic, Bold Yellow, Neon, Black Box, Red Box, Gold, Minimal, 3D Pop` });

      const text = await gemini(cfg, { contents: [{ parts }], generationConfig: { responseMimeType: 'application/json' } });
      let plan;
      try { plan = JSON.parse(text.replace(/^```(json)?|```$/g, '').trim()); } catch { throw new Error('The AI reply was not readable. Try again.'); }
      const broll = [];
      for (const b of (plan.broll || []).slice(0, 3)) {
        const portrait = plan.ratio === '9:16';
        let m = null;
        if (req.body.gen && (cfg.falKey || process.env.FAL_KEY)) {
          m = await generateVideo(cfg, b.prompt || b.query, plan.ratio,
            { duration: req.body.genDuration, resolution: req.body.genResolution, audio: req.body.genAudio }).catch(e => { console.error(e.message); return null; });
        }
        if (!m && req.body.stock && cfg.pexelsKey) {
          m = await stockVideo(cfg, String(b.query).slice(0, 80), portrait).catch(() => null);
        }
        if (m) broll.push({ ...b, media: m });
      }
      res.json({ ...plan, broll });
    } catch (e) {
      console.error(e.message);
      res.status(400).json({ error: e.message });
    } finally { busy = false; fs.rmSync(work, { recursive: true, force: true }); }
  });
};

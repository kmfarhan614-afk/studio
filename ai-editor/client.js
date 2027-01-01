// AI Editor panel. Uses CutStudio's own project, so every AI edit can be undone and changed by hand.
'use strict';
(() => {
  const n = (v, a, b) => Math.min(b, Math.max(a, Number(v) || 0));
  const btn = document.createElement('button');
  btn.textContent = '🤖 AI Edit'; btn.className = 'primary';
  document.querySelector('header').append(btn);
  const box = document.createElement('dialog');
  box.innerHTML = `<h3>AI Editor</h3>
    <label>Video <select id="aiMedia"></select></label>
    <label>What should I make?<textarea id="aiPrompt" rows="5" style="width:100%" placeholder="Fast TikTok reel: remove pauses, add a title and captions"></textarea></label>
    <label class="row"><input id="aiCaptions" type="checkbox" checked> Captions</label>
    <label class="row"><input id="aiGen" type="checkbox"> Generate AI b-roll clips (fal.ai key)</label>
    <div id="aiGenOpts" hidden style="display:flex;flex-direction:column;gap:6px;padding-left:20px">
      <label class="row">Duration <select id="aiGenDuration"><option value="5" selected>5 seconds</option><option value="8">8 seconds</option><option value="10">10 seconds</option><option value="15">15 seconds</option><option value="auto">Auto</option></select></label>
      <label class="row">Resolution <select id="aiGenRes"><option value="720p" selected>720p</option><option value="480p">480p</option></select></label>
      <label class="row"><input id="aiGenAudio" type="checkbox" checked> Synchronized audio</label>
    </div>
    <label class="row"><input id="aiStock" type="checkbox"> Add stock clips from the internet (Pexels key)</label>
    <label class="row"><input id="aiSearch" type="checkbox"> Search the web for style ideas (may need a paid key)</label>
    <p id="aiStatus"></p>
    <div id="aiCredits" class="hint">
      <a href="https://www.pexels.com" target="_blank" rel="noopener">Photos provided by Pexels</a>
      <img src="https://images.pexels.com/lib/api/pexels-white.png" alt="Pexels" height="14">
    </div>
    <div class="row"><button id="aiGo" class="primary">Edit my video</button><button id="aiClose">Close</button></div>`;
  document.body.append(box);

  btn.onclick = () => {
    const videos = Object.values(project.media).filter(m => m.kind === 'video' && !m.name.startsWith('stock ') && !m.name.startsWith('AI b-roll '));
    if (!videos.length) return toast('Import a video first');
    $('aiMedia').replaceChildren(...videos.map(m => new Option(m.name, m.id)));
    box.showModal();
  };
  $('aiClose').onclick = () => box.close();
  $('aiGen').onchange = () => { $('aiGenOpts').hidden = !$('aiGen').checked; };

  function showCredit(credit) {
    const valid = u => /^https:\/\/(www\.)?pexels\.com\//.test(String(u || ''));
    if (!credit || !valid(credit.url) || !valid(credit.authorUrl)) return;
    if ($('aiCredits').querySelector(`[data-credit="${CSS.escape(credit.url)}"]`)) return;
    const p = document.createElement('p');
    p.dataset.credit = credit.url;
    const link = (href, text) => { const a = document.createElement('a'); a.href = href; a.target = '_blank'; a.rel = 'noopener'; a.textContent = text; return a; };
    p.append('This ', link(credit.url, 'Video'), ' was taken by ', link(credit.authorUrl, credit.author || 'Pexels creator'), ' on Pexels');
    $('aiCredits').append(p);
  }

  function apply(plan, m) {
    let t = 0;
    const keep = [];
    for (const k of plan.keep || []) {
      const from = n(k.from, 0, m.duration), to = n(k.to, 0, m.duration);
      if (to - from >= 0.2) { keep.push({ ...k, from, to, at: t }); t += to - from; }
    }
    if (!keep.length) throw new Error('The AI did not choose any part to keep. Try a clearer prompt.');
    commit();
    project.ratio = ['16:9', '9:16', '1:1', '4:5'].includes(plan.ratio) ? plan.ratio : project.ratio;
    project.clips = project.clips.filter(c => c.track === 'audio'); // your music stays
    const add = (track, extra) => project.clips.push({ id: uid(), track, offset: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0,
      ...FX.FILTERS.Original, scale: 1, x: 0, y: 0, opacity: 1, effect: 'none', anim: 'none', animOut: 'none', trans: 'none', transDur: 0.4, ...extra });
    for (const k of keep) add('video', { mediaId: m.id, start: k.at, offset: k.from, duration: k.to - k.from, enhance: true,
      ...(FX.FILTERS[k.filter] || {}), effect: FX.EFFECTS[k.effect] ? k.effect : 'none', trans: FX.TRANSITIONS[k.transition] ? k.transition : 'none' });
    // Turn a time range in the original footage into ranges on the new timeline.
    const place = (item, fn) => {
      for (const k of keep) {
        const a = Math.max(k.from, Number(item.from)), b = Math.min(k.to, Number(item.to));
        if (b - a >= 0.2) fn(k.at + a - k.from, b - a);
      }
    };
    for (const s of plan.titles || []) place(s, (start, duration) => add('text', { start, duration, text: String(s.text), style: TEXT_STYLES[s.style] ? s.style : 'Classic', color: '', size: 0.08, y: -0.3, anim: 'pop', animOut: 'fade' }));
    for (const s of (plan.captions || []).slice(0, 180)) place(s, (start, duration) => add('text', { start, duration, text: String(s.text), style: 'Black Box', color: '', size: 0.05, y: 0.35 }));
    for (const b of plan.broll || []) {
      project.media[b.media.id] = b.media;
      showCredit(b.media.credit);
      place(b, (start, duration) => add('overlay', { start, duration: Math.min(duration, b.media.duration), mediaId: b.media.id, volume: 0 }));
    }
    time = 0; selected = null;
    renderBin(); refresh();
  }

  $('aiGo').onclick = async () => {
    const prompt = $('aiPrompt').value.trim();
    if (!prompt) return toast('Describe the video you want');
    $('aiGo').disabled = true;
    $('aiStatus').textContent = $('aiGen').checked ? 'Watching, listening, generating b-roll and editing… this can take several minutes.'
      : 'Watching, listening and editing… this can take a few minutes.';
    try {
      const m = project.media[$('aiMedia').value];
      const plan = await api('/api/ai/plan', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mediaId: m.id, prompt, captions: $('aiCaptions').checked, gen: $('aiGen').checked,
          genDuration: $('aiGenDuration').value, genResolution: $('aiGenRes').value, genAudio: $('aiGenAudio').checked,
          stock: $('aiStock').checked, search: $('aiSearch').checked }) });
      apply(plan, m);
      $('aiStatus').textContent = (plan.summary || 'Done.') + ' Press Close, check it, then Export. Undo brings back the old timeline.';
    } catch (e) { $('aiStatus').textContent = e.message; }
    $('aiGo').disabled = false;
  };
})();

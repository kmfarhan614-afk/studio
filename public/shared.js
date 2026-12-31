// One list of looks and motions, used by BOTH the preview (browser) and the export (server).
(function (root) {
  const look = (brightness, contrast, saturation, temp = 0, tint = 0, hue = 0, fade = 0) =>
    ({ brightness, contrast, saturation, temp, tint, hue, fade });
  const FILTERS = {
    Original: look(1, 1, 1), Vivid: look(1.05, 1.15, 1.4), Pop: look(1.08, 1.25, 1.55),
    Cinema: look(0.95, 1.22, 0.85, -0.1), 'Teal Night': look(0.9, 1.2, 1.05, -0.35, -0.05),
    'Warm Sun': look(1.05, 1.05, 1.15, 0.35), 'Golden': look(1.08, 1.1, 1.2, 0.55, 0.05),
    Cool: look(1, 1.05, 1, -0.4), Soft: look(1.1, 0.88, 0.95, 0.05, 0, 0, 0.05),
    Retro: look(1.02, 0.9, 0.75, 0.25, 0, 0, 0.12), Matte: look(1, 0.9, 0.9, 0, 0, 0, 0.14),
    Rose: look(1.06, 1, 1.05, 0.1, 0.3), Forest: look(0.96, 1.12, 1.05, -0.05, -0.3),
    Dream: look(1.14, 0.9, 1.15, 0, 0.15, -8, 0.08), 'B&W': look(1, 1.1, 0), Noir: look(0.9, 1.5, 0), Mono: look(1.05, 0.95, 0), Night: look(0.78, 1.18, 0.8, -0.5),
    Nature: look(1.03, 1.08, 1.25, 0, -0.2), Food: look(1.08, 1.12, 1.35, 0.25), Portrait: look(1.1, 0.95, 1.05, 0.18, 0.1),
    Aesthetic: look(1.1, 0.92, 0.85, 0.1, 0.18, 0, 0.1), Vintage: look(0.98, 0.92, 0.55, 0.4, 0, 0, 0.14),
    'Teal Orange': look(1, 1.25, 1.25, 0.2, -0.15, -6), Sunset: look(1.04, 1.1, 1.3, 0.65, 0.25), Winter: look(1.1, 1, 0.7, -0.55),
    Summer: look(1.1, 1.08, 1.3, 0.2), Wedding: look(1.14, 0.94, 0.95, 0.12, 0.08, 0, 0.04), Street: look(0.95, 1.3, 0.8, -0.05),
    'Deep Green': look(0.92, 1.18, 0.9, -0.1, -0.4), Lavender: look(1.05, 0.98, 0.95, -0.2, 0.35), Fade: look(1.06, 0.85, 0.85, 0, 0, 0, 0.18),
    Sharp: look(1, 1.35, 1.1)
  };
  const EFFECTS = { none: 'None', blur: 'Blur', grain: 'Film grain', glitch: 'RGB glitch', pixel: 'Pixelate',
    mirror: 'Mirror', invert: 'Invert', vignette: 'Vignette', bars: 'Cinema bars', shake: 'Shake', pulse: 'Beat pulse', kenburns: 'Slow zoom', float: 'Float', swing: 'Swing', sepia: 'Sepia', vhs: 'VHS', strobe: 'Strobe flash', snow: 'Snow', rain: 'Rain', hearts: 'Hearts', confetti: 'Confetti', stars: 'Stars', posterize: 'Poster', solarize: 'Solarize', earthquake: 'Earthquake', heartbeat: 'Heartbeat zoom' };
  const TRANSITIONS = { none: 'None', dissolve: 'Dissolve', black: 'Fade black', white: 'White flash',
    'slide-left': 'Slide left', 'slide-right': 'Slide right', 'slide-up': 'Slide up', 'slide-down': 'Slide down',
    zoom: 'Zoom', spin: 'Spin', 'wipe-right': 'Wipe right', 'wipe-left': 'Wipe left', 'wipe-down': 'Wipe down', circle: 'Circle', 'zoom-out': 'Zoom out', split: 'Split open', diamond: 'Diamond', 'wipe-up': 'Wipe up', 'split-v': 'Split up-down', box: 'Box open', diagonal: 'Diagonal slide', drop: 'Bounce drop', swirl: 'Swirl', roll: 'Roll in' };
  const ANIM_IN = { none: 'None', fade: 'Fade', 'slide-up': 'Slide up', 'slide-down': 'Slide down', 'slide-left': 'From right',
    'slide-right': 'From left', 'zoom-in': 'Zoom in', 'zoom-out': 'Zoom out', pop: 'Pop', bounce: 'Bounce', spin: 'Spin', reveal: 'Reveal' };
  const ANIM_OUT = { none: 'None', fade: 'Fade', 'slide-down': 'Slide down', 'slide-left': 'Slide left', 'zoom-out': 'Shrink', 'zoom-in': 'Zoom away', spin: 'Spin' };
  const ANIM_TIME = 0.6;

  const clamp = (v, a, b, d) => (Number.isFinite(Number(v)) ? Math.min(b, Math.max(a, Number(v))) : d);

  function grade(c) {
    const b = clamp(c.brightness, 0, 2, 1) * Math.pow(2, clamp(c.exposure, -1, 1, 0)), t = clamp(c.temp, -1, 1, 0), g = clamp(c.tint, -1, 1, 0);
    const s = clamp(c.saturation, 0, 2, 1), h = clamp(c.hue, -180, 180, 0) * Math.PI / 180;
    const sat = [.213 + .787 * s, .715 - .715 * s, .072 - .072 * s, .213 - .213 * s, .715 + .285 * s, .072 - .072 * s, .213 - .213 * s, .715 - .715 * s, .072 + .928 * s];
    const k = Math.cos(h), n = Math.sin(h);
    const rot = [.213 + .787 * k - .213 * n, .715 - .715 * k - .715 * n, .072 - .072 * k + .928 * n,
      .213 - .213 * k + .143 * n, .715 + .285 * k + .140 * n, .072 - .072 * k - .283 * n,
      .213 - .213 * k - .787 * n, .715 - .715 * k + .715 * n, .072 + .928 * k + .072 * n];
    const matrix = [];
    for (let r = 0; r < 3; r++) for (let q = 0; q < 3; q++)
      matrix.push(clamp(rot[r * 3] * sat[q] + rot[r * 3 + 1] * sat[3 + q] + rot[r * 3 + 2] * sat[6 + q], -2, 2, 0));
    return { gain: [b * (1 + 0.18 * t + 0.07 * g), b * (1 - 0.14 * g), b * (1 - 0.18 * t + 0.07 * g)],
      contrast: clamp(c.contrast, 0, 2, 1), lift: clamp(c.fade, 0, 0.4, 0), matrix,
      shadows: clamp(c.shadows, -1, 1, 0), highlights: clamp(c.highlights, -1, 1, 0) };
  }

  // Adds "hold" / "colorOut" to the clip that comes before a transition.
  function layout(clips) {
    const info = {};
    for (const c of clips) info[c.id] = { hold: 0, out: null, in: null };
    for (const c of clips) {
      if (!c.trans || c.trans === 'none' || (c.track !== 'video' && c.track !== 'overlay')) continue;
      const prev = clips.find(p => p !== c && p.track === c.track && Math.abs(p.start + p.duration - c.start) < 0.05);
      if (!prev) continue;
      const d = Math.min(clamp(c.transDur, 0.2, 2, 0.6), c.duration, prev.duration);
      if (c.trans === 'black' || c.trans === 'white') {
        info[c.id].in = { type: c.trans, d: d / 2 };
        info[prev.id].out = { type: c.trans, d: d / 2 };
      } else {
        info[c.id].in = { type: c.trans, d };
        info[prev.id].hold = d;
      }
    }
    return info;
  }

  // Motion as maths text in the time variable v (seconds from the clip start).
  // FFmpeg reads it directly and the browser evaluates the same text.
  function motion(c, trans, v) {
    const D = clamp(c.duration, 0.1, 7200, 1).toFixed(3);
    const a = Math.min(ANIM_TIME, c.duration / 2).toFixed(3);
    const rest = d => `max(0,1-(${v})/${d})`;          // 1 -> 0 at the start
    const leave = `max(0,((${v})-(${D}-${a}))/${a})`;  // 0 -> 1 at the end
    const z = [], x = [], y = [], rot = [];
    const turn = clamp(c.rotate, -180, 180, 0);
    if (turn) rot.push(`${(turn * Math.PI / 180).toFixed(5)}`);
    // Keyframes: straight lines between the points the user saved.
    const keys = (Array.isArray(c.keys) ? c.keys : []).slice(0, 20)
      .map(k => ({ t: clamp(k.t, -7200, 7200, 0), x: clamp(k.x, -1, 1, 0), y: clamp(k.y, -1, 1, 0), s: clamp(k.s, 0.1, 4, 1), r: clamp(k.r, -360, 360, 0) }))
      .sort((p, q) => p.t - q.t);
    if (keys.length) {
      const line = (prop, factor = 1) => keys.slice(1).reduce((out, k, i) => {
        const change = (k[prop] - keys[i][prop]) * factor;
        return change ? `${out}+(${change.toFixed(5)})*min(1,max(0,((${v})-(${keys[i].t.toFixed(3)}))/${Math.max(0.01, k.t - keys[i].t).toFixed(3)}))` : out;
      }, `(${(keys[0][prop] * factor).toFixed(5)})`);
      x.push(line('x')); y.push(line('y')); z.push(`(${line('s')})`); rot.push(line('r', Math.PI / 180));
    }
    let fadeIn = clamp(c.fadeIn, 0, c.duration / 2, 0), fadeOut = clamp(c.fadeOut, 0, c.duration / 2, 0), wipe = null;

    const r = rest(a);
    switch (c.anim) {
      case 'fade': fadeIn = Math.max(fadeIn, +a); break;
      case 'slide-up': y.push(`0.25*${r}`); break;
      case 'slide-down': y.push(`-0.25*${r}`); break;
      case 'slide-left': x.push(`0.6*${r}`); break;
      case 'slide-right': x.push(`-0.6*${r}`); break;
      case 'zoom-in': z.push(`(1-0.7*${r})`); break;
      case 'zoom-out': z.push(`(1+0.8*${r})`); break;
      case 'pop': z.push(`max(0.05,1-${r}+0.3*sin(PI*(1-${r})))`); break;
      case 'bounce': y.push(`-0.25*${r}*abs(cos(3*PI*${r}))`); break;
      case 'spin': rot.push(`2*PI*${r}`); z.push(`(1-0.6*${r})`); break;
      case 'reveal': wipe = { type: 'wipe-right', d: Math.min(1.2, c.duration) }; break;
    }
    switch (c.animOut) {
      case 'fade': fadeOut = Math.max(fadeOut, +a); break;
      case 'slide-down': y.push(`0.6*${leave}`); break;
      case 'slide-left': x.push(`-0.8*${leave}`); break;
      case 'zoom-out': z.push(`max(0.05,1-${leave})`); break;
      case 'zoom-in': z.push(`(1+${leave})`); fadeOut = Math.max(fadeOut, +a); break;
      case 'spin': rot.push(`2*PI*${leave}`); z.push(`max(0.05,1-0.8*${leave})`); break;
    }
    switch (c.effect) {
      case 'kenburns': z.push(`(1+0.18*(${v})/${D})`); break;
      case 'pulse': z.push(`(1+0.06*abs(sin(6*(${v}))))`); break;
      case 'shake': x.push(`0.012*sin(47*(${v}))`); y.push(`0.012*sin(31*(${v}))`); z.push('1.03'); break;
      case 'float': y.push(`0.02*sin(3*(${v}))`); break;
      case 'earthquake': x.push(`0.03*sin(61*(${v}))`); y.push(`0.025*sin(43*(${v}))`); z.push('1.08'); break;
      case 'heartbeat': z.push(`(1+0.12*max(0,sin(8*(${v})))*max(0,sin(2*(${v}))))`); break;
      case 'swing': rot.push(`0.12*sin(3*(${v}))`); break;
    }
    if (trans) {
      const d = trans.d.toFixed(3), q = rest(d);
      if (trans.type === 'dissolve') fadeIn = Math.max(fadeIn, trans.d);
      if (trans.type === 'slide-left') x.push(`${q}`);
      if (trans.type === 'slide-right') x.push(`-${q}`);
      if (trans.type === 'slide-up') y.push(`${q}`);
      if (trans.type === 'slide-down') y.push(`-${q}`);
      if (trans.type === 'zoom') { z.push(`(1-0.6*${q})`); fadeIn = Math.max(fadeIn, trans.d); }
      if (trans.type === 'spin') { rot.push(`PI*${q}`); z.push(`(1-0.6*${q})`); fadeIn = Math.max(fadeIn, trans.d); }
      if (trans.type === 'zoom-out') { z.push(`(1+0.8*${q})`); fadeIn = Math.max(fadeIn, trans.d); }
      if (trans.type === 'diagonal') { x.push(`${q}`); y.push(`${q}`); }
      if (trans.type === 'drop') y.push(`-${q}*abs(cos(2.5*PI*${q}))`);
      if (trans.type === 'swirl') { rot.push(`-2*PI*${q}`); z.push(`max(0.05,1-${q})`); fadeIn = Math.max(fadeIn, trans.d); }
      if (trans.type === 'roll') { x.push(`-${q}`); rot.push(`-PI*${q}`); }
      if (/^(wipe|circle|split|diamond|box)/.test(trans.type)) wipe = trans;
    }
    return { z: z.join('*'), x: x.join('+'), y: y.join('+'), rot: rot.join('+'), fadeIn, fadeOut, wipe };
  }

  const api = { FILTERS, EFFECTS, TRANSITIONS, ANIM_IN, ANIM_OUT, grade, layout, motion };
  if (typeof module !== 'undefined') module.exports = api; else root.FX = api;
})(this);

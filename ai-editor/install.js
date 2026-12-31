// Connects the AI Editor to CutStudio. Safe to run twice. Keeps .backup copies.
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
function patch(file, marker, before, line) {
  const f = path.join(root, file);
  const s = fs.readFileSync(f, 'utf8');
  if (s.includes(marker)) return console.log(file + ': already connected');
  if (!s.includes(before)) throw new Error(file + ' is different from expected; nothing changed in it.');
  fs.copyFileSync(f, f + '.backup');
  fs.writeFileSync(f, s.replace(before, () => line + '\n' + before));
  console.log(file + ': connected');
}
patch('server.js', "require('./ai-editor/server')", '// Always answer with a readable reason',
  "require('./ai-editor/server')(app, { loadMedia, importFile, FFMPEG, DIRS });");
patch('public/index.html', '/ai-editor/client.js', '</body>', '<script src="/ai-editor/client.js"></script>');
const cfg = path.join(__dirname, 'config.json');
if (!fs.existsSync(cfg)) fs.writeFileSync(cfg, JSON.stringify({ geminiKey: '', pexelsKey: '', model: '' }, null, 2));
console.log('Done. Now put your Gemini key in ai-editor/config.json and start CutStudio.');

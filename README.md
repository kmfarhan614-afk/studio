# CutStudio - video editor (desktop + tablet + phone)

## Run it on your laptop
1. Install **Node.js** (LTS): https://nodejs.org
2. Unzip this folder.
3. **Windows:** double-click `start.bat`. **Mac / Linux:** open a terminal in the folder and run
   ```
   npm install
   npm start
   ```
   The first time needs internet: it downloads FFmpeg by itself.
4. Open http://localhost:3000

## Use it on your phone or tablet (same Wi-Fi as the laptop)
Choose your own long password.

Windows PowerShell:
```
$env:HOST="0.0.0.0"; $env:ACCESS_KEY="your-password"; npm start
```
Mac / Linux:
```
HOST=0.0.0.0 ACCESS_KEY=your-password npm start
```
Open the address shown in the terminal on your phone or tablet. The layout reshapes itself for each screen size (canvas, tabs, properties, timeline and dialogs). The laptop must stay on: it does the video processing.
Use this only on your home Wi-Fi, not public Wi-Fi. Do not put it on the internet as it is.

## Tools
Import video / music / photos, trim (drag clip edges), split, move, copy, delete, undo / redo,
picture-in-picture overlay, titles with motion, fade in / out, colour presets and sliders,
speed, volume, 16:9 / 9:16 / 1:1 / 4:5, save / open project, export 720p to 8K.

Keyboard: Space = play, S = split, Delete, Ctrl+Z, arrows = one frame.

## Video formats
MP4, MOV (including iPhone HEVC), MKV, AVI, WMV, WEBM, FLV, 3GP, MPG, TS and GIF, in low or high quality.
After upload the app makes a light preview copy, so large files take a little time.
Damaged or copy-protected files will not work.

## Enhance to HD / 4K / 8K
Import a video, press **HD** next to it, choose the size and download the result.
It enlarges, reduces noise and sharpens. It is not AI and cannot create detail that was never recorded.

See FEATURES.md for the full tool list.

## Good to know
- On Linux, install FFmpeg with `sudo apt install ffmpeg` (the downloaded copy can fail on .ts files).
- Use a new folder for this version and import your videos again.
- 4K or 8K export does not add real detail to low-quality footage.
- On iPhone / Safari the colour filters may not show in the preview; they are applied in the export.
- Your files are stored in the `data` folder.

## Files
- `server.js` - backend (uploads, projects, FFmpeg export)
- `public/` - front end (index.html, style.css, app.js)

## If you see "Request failed" or "server is not running"
1. Close every old CutStudio window.
2. Unzip fully (right-click > Extract All). Do not run from inside the zip.
3. Double-click `start.bat` and keep the black window open.
4. Use the browser page it opens. Do not use VS Code "Live Server" or open `index.html`.

## Editing tools
- **Transitions:** split a video (or put two clips side by side), press **+** on the cut, choose a transition.
- **Filters / Effects:** select a clip, open the tab, tap one. **Colour grading** sliders are on the right.
- **Text:** open the Text tab for designs; choose animation, font and colour on the right.
- **Quality:** leave export on **Auto** and **Best**. Export always reads your original files; the preview is a light copy.

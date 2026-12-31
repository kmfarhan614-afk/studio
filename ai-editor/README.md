# AI Editor for CutStudio

## Setup (once)
1. Copy the `ai-editor` folder into your CutStudio `studio` folder (next to `server.js`).
2. Double-click `ai-editor/install.bat` (Mac/Linux: `node ai-editor/install.js`).
3. Get a free key at https://aistudio.google.com/apikey and paste it in `ai-editor/config.json` as `geminiKey`.
4. Optional, for stock clips: free key from https://www.pexels.com/api/ as `pexelsKey`.
5. Optional, for AI-generated b-roll: key from https://fal.ai/dashboard/keys as `falKey` (uses `bytedance/seedance-2.0/text-to-video`, change `falModel` to use another model). Choose duration (4–15s or auto), resolution (480p/720p) and synchronized audio in the AI Editor. `POST /api/seedance/generate` is also available with `{ prompt, duration, resolution, aspect_ratio, generate_audio }`.
6. Start CutStudio, import a video, press **AI Edit**.

## Example prompts
- "Make a 45 second 9:16 TikTok from this, remove pauses and mistakes, big title, captions."
- "Is video se ek professional course intro banao, faltu hissay hata do, cinematic look."

## Limits
- Needs internet. Your audio and sampled frames are sent to Google; do not use private footage.
  The free tier has daily limits.
- Videos up to 15 minutes. The AI sees about 30 still frames, so fast visual moments can be missed.
- AI cut points and captions can be slightly off. Check before exporting; Undo works.
- "Enhance" reduces noise and sharpens. Export at 1080p for HD. It cannot invent lost detail.
- No AI background removal. For a green screen, use CutStudio's own green screen control.
- Keep config.json private (do not upload it to GitHub).

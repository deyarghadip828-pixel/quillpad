# QuillPad

A distraction-free stylus writing and note-taking web app with **smart hardware + heuristic palm rejection**, pressure & tilt sensitivity, multiple notebooks/pages, paper templates, offline support (PWA), and vector/image export.

## Features

- **Multi-Layer Palm Rejection (`Palm Guard`)**
  - **Smart Auto mode**: Lets you draw with touch/mouse until a stylus is detected (hover or tip down), then automatically locks single-finger/palm touch out while keeping **2-finger pinch zoom & pan** and **2-finger tap undo / 3-finger tap redo**.
  - **Pen Only mode**: Strict palm rejection — rest your wrist and forearm freely on the screen.
  - **Touch + Pen mode**: Allows finger drawing while still blocking simultaneous palm touches during pen strokes.
  - **Hover-proximity shield & lift cooldown**: Rejects resting palms that touch down right before or linger right after a pen stroke.
  - **Retroactive stray-touch rollback**: If a palm hits the glass milliseconds before the stylus tip, that stray touch mark is automatically cancelled.
  - **Broad-contact heuristic & calibration**: Adjustable palm size threshold, lift cooldown, live pressure/tilt/contact readout, and optional palm-rejection ripple feedback.
  - **Hardware eraser & barrel button support**: Flip your stylus or hold the side button to erase instantly.
- **Natural Ink Engine**: Dual-canvas high-DPI rendering with `getCoalescedEvents()` smoothing for **Pen**, **Fountain Pen** (oblique nib angle), **Pencil** (graphite grain + tilt), **Highlighter** (single-pass blend with no double-darkened overlaps), and **Eraser** (Whole Stroke or Precision).
- **Notebooks & Paper**: Multiple notebooks and pages auto-saved to IndexedDB (with `localStorage` fallback). Templates: Blank, Ruled, Wide Ruled, Grid, Dot Grid, Cornell Notes. Themes: Crisp White, Warm Cream, Soft Sage, Midnight Slate (automatically renders black ink as light chalk on dark paper).
- **Export & Backup**: PNG (2× crisp or transparent), SVG vector, Print/PDF, and `.quillpad.json` notebook backup/import.
- **Offline PWA**: Install to home screen on iPad, Android tablets, or desktop browsers.

## Run Locally

```bash
npm start
```

Open `http://localhost:3000`.

## Deploy

### Option 1: Railway (zero config)
This project includes a tiny zero-dependency Node static server (`server.js`) that listens on `process.env.PORT` with a `/health` endpoint.

```bash
railway up
```

### Option 2: Static Hosts (Vercel, Netlify, Cloudflare Pages, GitHub Pages)
Because the frontend uses plain HTML, CSS, and ES modules with no build step, you can deploy the directory directly as a static site (set output/publish directory to `.`).

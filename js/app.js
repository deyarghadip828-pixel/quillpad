/**
 * QuillPad Application Controller
 * Connects the Palm Rejection Engine, dual-canvas vector renderer,
 * IndexedDB storage, zoom/pan gestures, notebooks/pages UI, and exports.
 */

import { PalmRejectionEngine } from './palm-rejection.js';
import {
  drawAllStrokes,
  drawPaperBackground,
  drawStroke,
  hitTestStrokes,
  PAPER_SIZES,
  PAPER_THEMES,
} from './renderer.js';
import {
  createDefaultNotebook,
  createDefaultPage,
  createId,
  loadWorkspace,
  saveWorkspace,
} from './storage.js';
import {
  exportNotebookJSON,
  exportPagePNG,
  exportPageSVG,
  printPage,
} from './export.js';

const INK_COLORS = [
  { hex: '#1a202c', label: 'Ink Black' },
  { hex: '#1d4ed8', label: 'Fountain Blue' },
  { hex: '#0f766e', label: 'Pine Teal' },
  { hex: '#b91c1c', label: 'Crimson' },
  { hex: '#d97706', label: 'Amber' },
];

const HIGHLIGHTER_COLORS = [
  { hex: '#fde047', label: 'Sun Yellow' },
  { hex: '#86efac', label: 'Mint' },
  { hex: '#93c5fd', label: 'Sky Blue' },
  { hex: '#f9a8d4', label: 'Rose' },
  { hex: '#fdba74', label: 'Peach' },
];

const MODE_HINTS = {
  auto: 'Draws with touch until a stylus is detected, then automatically blocks single-finger/palm marks while keeping 2-finger pinch zoom.',
  'pen-only': 'Strict palm rejection: only your stylus nib writes on the page. Rest your whole hand and wrist freely on the screen.',
  all: 'Allows finger, mouse, and stylus drawing. Simultaneous palm contacts while the pen is touching the glass are still blocked.',
};

// ===== DOM refs =====
const el = (id) => document.getElementById(id);
const appEl = el('app');
const stage = el('stage');
const sheet = el('sheet');
const bgCanvas = el('bgCanvas');
const inkCanvas = el('inkCanvas');
const activeCanvas = el('activeCanvas');
const ghostLayer = el('ghostLayer');
const cursorRing = el('cursorRing');
const themeColorMeta = el('themeColorMeta');

const bgCtx = bgCanvas.getContext('2d');
const inkCtx = inkCanvas.getContext('2d');
const activeCtx = activeCanvas.getContext('2d', { desynchronized: false });

// ===== Application State =====
const state = {
  notebooks: [],
  activeNotebookId: null,
  activePageIndex: 0,
  tool: 'pen',
  color: '#1a202c',
  highlighterColor: '#fde047',
  size: 3.2,
  highlighterSize: 5.5,
  eraserSize: 6.5,
  eraserMode: 'stroke', // 'stroke' | 'precision'
  tempPan: false,
  undoStack: [], // per-page snapshot stacks keyed by pageId in memory
  redoStack: [],
  historyByPage: new Map(), // pageId -> { undo: [], redo: [] }
  zoom: 1,
  panX: 0,
  panY: 0,
  activeStroke: null,
  activeStrokePointerId: null,
  activeStrokeEraserOverride: false,
  panDrag: null,
  pinchState: null,
  strokeEraserDirty: false,
  strokeEraserSnapshot: null,
  saveTimer: null,
};

// ===== Palm Rejection Engine =====
const palmEngine = new PalmRejectionEngine({
  mode: 'auto',
  palmThresholdPx: 32,
  cooldownMs: 420,
  onChange: updatePalmUI,
  onPalmRejected: handlePalmGhost,
});

// ===== Helpers =====
function getActiveNotebook() {
  return state.notebooks.find((n) => n.id === state.activeNotebookId) || state.notebooks[0];
}

function getActivePage() {
  const nb = getActiveNotebook();
  if (!nb) return null;
  const idx = Math.max(0, Math.min(nb.pages.length - 1, state.activePageIndex));
  state.activePageIndex = idx;
  return nb.pages[idx];
}

function getPageSize(page) {
  return PAPER_SIZES[page?.sizeKey] || PAPER_SIZES.portrait;
}

function getPageHistory(pageId) {
  if (!state.historyByPage.has(pageId)) {
    state.historyByPage.set(pageId, { undo: [], redo: [] });
  }
  return state.historyByPage.get(pageId);
}

function cloneStrokes(strokes) {
  return JSON.parse(JSON.stringify(strokes));
}

function pushUndo(page, snapshotOverride = null) {
  const hist = getPageHistory(page.id);
  const snap = snapshotOverride || cloneStrokes(page.strokes);
  hist.undo.push(snap);
  if (hist.undo.length > 60) hist.undo.shift();
  hist.redo.length = 0;
  updateUndoRedoButtons();
}

let toastTimer = null;
function showToast(msg, duration = 1800) {
  const t = el('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), duration);
}

function scheduleSave() {
  el('saveStatus').textContent = 'Saving…';
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(async () => {
    const nb = getActiveNotebook();
    if (nb) nb.updatedAt = Date.now();
    await saveWorkspace({
      version: 1,
      notebooks: state.notebooks,
      activeNotebookId: state.activeNotebookId,
      activePageIndex: state.activePageIndex,
      prefs: {
        tool: state.tool,
        color: state.color,
        highlighterColor: state.highlighterColor,
        size: state.size,
        eraserMode: state.eraserMode,
        palmMode: palmEngine.mode,
        palmThresholdPx: palmEngine.palmThresholdPx,
        cooldownMs: palmEngine.cooldownMs,
        allowPinchGestures: palmEngine.allowPinchGestures,
        allowTapUndoRedo: palmEngine.allowTapUndoRedo,
        allowMouseInPenOnly: palmEngine.allowMouseInPenOnly,
        showPalmGhosts: palmEngine.showPalmGhosts,
      },
    });
    el('saveStatus').textContent = 'Saved locally';
  }, 260);
}

// ===== Canvas Sizing & Rendering =====
function syncCanvasResolution(page) {
  const size = getPageSize(page);
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  const pixelW = Math.round(size.width * dpr);
  const pixelH = Math.round(size.height * dpr);

  sheet.style.width = `${size.width}px`;
  sheet.style.height = `${size.height}px`;

  [bgCanvas, inkCanvas, activeCanvas].forEach((c) => {
    if (c.width !== pixelW || c.height !== pixelH) {
      c.width = pixelW;
      c.height = pixelH;
    }
  });

  bgCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  inkCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  activeCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function applyTransform() {
  sheet.style.transform = `translate3d(${state.panX}px, ${state.panY}px, 0) scale(${state.zoom})`;
  el('zoomFitBtn').textContent = `${Math.round(state.zoom * 100)}%`;
}

function fitPageToViewport() {
  const page = getActivePage();
  if (!page) return;
  const size = getPageSize(page);
  const vw = stage.clientWidth;
  const vh = stage.clientHeight;
  const topPad = 74;
  const bottomPad = 94;
  const sidePad = 28;
  const availW = Math.max(200, vw - sidePad * 2);
  const availH = Math.max(200, vh - topPad - bottomPad);

  const zoom = Math.min(availW / size.width, availH / size.height, 1.35);
  state.zoom = Math.max(0.25, zoom);
  state.panX = (vw - size.width * state.zoom) / 2;
  state.panY = topPad + (availH - size.height * state.zoom) / 2;
  applyTransform();
}

function renderPaperAndInk() {
  const page = getActivePage();
  if (!page) return;
  const size = getPageSize(page);
  const theme = PAPER_THEMES[page.theme] || PAPER_THEMES.light;

  appEl.dataset.theme = theme.isDark ? 'dark' : 'light';
  themeColorMeta.setAttribute('content', theme.desk);
  sheet.style.background = theme.bg;

  syncCanvasResolution(page);
  drawPaperBackground(bgCtx, size, page.template, page.theme);

  inkCtx.clearRect(0, 0, size.width, size.height);
  drawAllStrokes(inkCtx, page.strokes, page.theme);
  activeCtx.clearRect(0, 0, size.width, size.height);
  updatePageUI();
}

function redrawActiveStroke() {
  const page = getActivePage();
  if (!page) return;
  const size = getPageSize(page);
  activeCtx.clearRect(0, 0, size.width, size.height);
  if (state.activeStroke) {
    drawStroke(activeCtx, state.activeStroke, page.theme);
  }
}

function clientToWorld(clientX, clientY) {
  const rect = stage.getBoundingClientRect();
  return {
    x: (clientX - rect.left - state.panX) / state.zoom,
    y: (clientY - rect.top - state.panY) / state.zoom,
  };
}

function zoomAtPoint(newZoom, clientX, clientY) {
  const clamped = Math.max(0.25, Math.min(4.0, newZoom));
  const rect = stage.getBoundingClientRect();
  const sx = clientX - rect.left;
  const sy = clientY - rect.top;
  const wx = (sx - state.panX) / state.zoom;
  const wy = (sy - state.panY) / state.zoom;
  state.zoom = clamped;
  state.panX = sx - wx * state.zoom;
  state.panY = sy - wy * state.zoom;
  applyTransform();
}

// ===== Palm Ghost Ripple =====
let pulseTimer = null;
function handlePalmGhost(info) {
  const pill = el('palmBtn');
  pill.classList.add('pulse');
  clearTimeout(pulseTimer);
  pulseTimer = setTimeout(() => pill.classList.remove('pulse'), 190);

  if (!palmEngine.showPalmGhosts) return;
  const ring = document.createElement('div');
  ring.className = 'palm-ghost';
  const d = Math.max(44, Math.min(110, Math.max(info.width, info.height) * 1.4));
  ring.style.width = `${d}px`;
  ring.style.height = `${d}px`;
  ring.style.left = `${info.clientX}px`;
  ring.style.top = `${info.clientY}px`;
  ghostLayer.appendChild(ring);
  setTimeout(() => ring.remove(), 680);
}

// ===== Undo / Redo =====
function performUndo() {
  const page = getActivePage();
  if (!page) return;
  const hist = getPageHistory(page.id);
  if (hist.undo.length === 0) return;
  hist.redo.push(cloneStrokes(page.strokes));
  page.strokes = hist.undo.pop();
  renderPaperAndInk();
  updateUndoRedoButtons();
  scheduleSave();
  showToast('Undone', 900);
}

function performRedo() {
  const page = getActivePage();
  if (!page) return;
  const hist = getPageHistory(page.id);
  if (hist.redo.length === 0) return;
  hist.undo.push(cloneStrokes(page.strokes));
  page.strokes = hist.redo.pop();
  renderPaperAndInk();
  updateUndoRedoButtons();
  scheduleSave();
  showToast('Redone', 900);
}

function updateUndoRedoButtons() {
  const page = getActivePage();
  const hist = page ? getPageHistory(page.id) : { undo: [], redo: [] };
  el('undoBtn').disabled = hist.undo.length === 0;
  el('redoBtn').disabled = hist.redo.length === 0;
}

// ===== Cancel a Stray Stroke (Retroactive Palm Rejection) =====
function cancelActiveStroke(pointerId) {
  if (state.activeStroke && (pointerId == null || state.activeStrokePointerId === pointerId)) {
    state.activeStroke = null;
    state.activeStrokePointerId = null;
    state.activeStrokeEraserOverride = false;
    const page = getActivePage();
    if (page) {
      const size = getPageSize(page);
      activeCtx.clearRect(0, 0, size.width, size.height);
    }
  }
  if (state.strokeEraserDirty && state.strokeEraserSnapshot) {
    const page = getActivePage();
    if (page) {
      page.strokes = state.strokeEraserSnapshot;
      renderPaperAndInk();
    }
    state.strokeEraserDirty = false;
    state.strokeEraserSnapshot = null;
  }
}

// ===== Pointer Event Pipeline =====
function getCurrentToolSize(tool) {
  if (tool === 'highlighter') return state.highlighterSize;
  if (tool === 'eraser') return state.eraserSize;
  return state.size;
}

function getCurrentToolColor(tool) {
  return tool === 'highlighter' ? state.highlighterColor : state.color;
}

function extractSamples(e) {
  const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : null;
  const list = events && events.length > 0 ? events : [e];
  return list.map((ev) => {
    const pt = clientToWorld(ev.clientX, ev.clientY);
    return {
      x: pt.x,
      y: pt.y,
      p: typeof ev.pressure === 'number' ? ev.pressure : 0.5,
      t: ev.timeStamp || performance.now(),
      tx: ev.tiltX || 0,
      ty: ev.tiltY || 0,
    };
  });
}

function startPinchFromTouches() {
  const touches = palmEngine.getActiveTouches();
  if (touches.length < 2) return;
  const a = touches[0];
  const b = touches[1];
  const midX = (a.x + b.x) / 2;
  const midY = (a.y + b.y) / 2;
  const dist = Math.max(10, Math.hypot(b.x - a.x, b.y - a.y));
  state.pinchState = {
    startDist: dist,
    startZoom: state.zoom,
    startMidX: midX,
    startMidY: midY,
    startPanX: state.panX,
    startPanY: state.panY,
  };
}

function updateCursorRing(e, isEraser = false) {
  if (e.pointerType === 'touch') {
    cursorRing.style.opacity = '0';
    return;
  }
  const activeTool = isEraser ? 'eraser' : state.tool;
  if (activeTool === 'pan' || state.tempPan) {
    cursorRing.style.opacity = '0';
    return;
  }
  const base = getCurrentToolSize(activeTool);
  const mult = activeTool === 'eraser' ? 4.4 : activeTool === 'highlighter' ? 4.2 : 1.1;
  const d = Math.max(6, Math.min(110, base * mult * state.zoom));
  cursorRing.style.width = `${d}px`;
  cursorRing.style.height = `${d}px`;
  cursorRing.style.left = `${e.clientX}px`;
  cursorRing.style.top = `${e.clientY}px`;
  cursorRing.style.opacity = activeTool === 'eraser' ? '0.9' : '0.5';
}

stage.addEventListener('pointerdown', (e) => {
  // Ignore UI buttons/popovers
  if (e.target !== activeCanvas && e.target !== stage && e.target !== sheet) return;
  closeAllPopovers();

  // Pan tool or middle-mouse drag
  if (state.tool === 'pan' || state.tempPan || e.button === 1) {
    const decision = palmEngine.classifyDown(e);
    if (decision.action === 'gesture') {
      startPinchFromTouches();
      return;
    }
    if (decision.action === 'reject' && e.button !== 1) return;
    state.panDrag = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startPanX: state.panX,
      startPanY: state.panY,
    };
    stage.classList.add('dragging');
    try {
      stage.setPointerCapture(e.pointerId);
    } catch {}
    return;
  }

  const decision = palmEngine.classifyDown(e);
  updatePalmTelemetryUI();

  if (decision.cancelActivePointerId != null) {
    cancelActiveStroke(decision.cancelActivePointerId);
  }

  if (decision.action === 'gesture') {
    startPinchFromTouches();
    return;
  }

  if (decision.action !== 'draw') {
    return;
  }

  const page = getActivePage();
  if (!page) return;

  try {
    activeCanvas.setPointerCapture(e.pointerId);
  } catch {}

  const effectiveTool = decision.eraserOverride ? 'eraser' : state.tool;
  state.activeStrokePointerId = e.pointerId;
  state.activeStrokeEraserOverride = !!decision.eraserOverride;

  if (effectiveTool === 'eraser' && state.eraserMode === 'stroke') {
    state.strokeEraserDirty = false;
    state.strokeEraserSnapshot = cloneStrokes(page.strokes);
    const pt = clientToWorld(e.clientX, e.clientY);
    const hit = hitTestStrokes(page.strokes, pt.x, pt.y, state.eraserSize * 2.2);
    if (hit !== -1) {
      page.strokes.splice(hit, 1);
      state.strokeEraserDirty = true;
      renderPaperAndInk();
    }
    return;
  }

  const samples = extractSamples(e);
  state.activeStroke = {
    id: createId('st'),
    tool: effectiveTool,
    color: getCurrentToolColor(effectiveTool),
    size: getCurrentToolSize(effectiveTool),
    points: samples,
  };
  redrawActiveStroke();
});

stage.addEventListener('pointermove', (e) => {
  // Always observe hover for stylus proximity palm shield
  if (e.buttons === 0 && !state.panDrag) {
    palmEngine.observeHover(e);
    updateCursorRing(e, palmEngine.isStylusEraser(e));
    updatePalmTelemetryUI();
    return;
  }

  // Handle Pan tool drag
  if (state.panDrag && state.panDrag.pointerId === e.pointerId) {
    state.panX = state.panDrag.startPanX + (e.clientX - state.panDrag.startX);
    state.panY = state.panDrag.startPanY + (e.clientY - state.panDrag.startY);
    applyTransform();
    return;
  }

  const moveInfo = palmEngine.trackMove(e);
  updatePalmTelemetryUI();

  if (moveInfo?.promoteToPalm) {
    cancelActiveStroke(moveInfo.cancelPointerId);
    return;
  }

  // Handle 2-finger pinch zoom & pan
  if (palmEngine.gestureActive && state.pinchState) {
    const touches = palmEngine.getActiveTouches();
    if (touches.length >= 2) {
      const a = touches[0];
      const b = touches[1];
      const midX = (a.x + b.x) / 2;
      const midY = (a.y + b.y) / 2;
      const dist = Math.max(10, Math.hypot(b.x - a.x, b.y - a.y));
      const rect = stage.getBoundingClientRect();

      const scaleFactor = dist / state.pinchState.startDist;
      const newZoom = Math.max(0.25, Math.min(4.0, state.pinchState.startZoom * scaleFactor));

      const startWorldX = (state.pinchState.startMidX - rect.left - state.pinchState.startPanX) / state.pinchState.startZoom;
      const startWorldY = (state.pinchState.startMidY - rect.top - state.pinchState.startPanY) / state.pinchState.startZoom;

      state.zoom = newZoom;
      state.panX = (midX - rect.left) - startWorldX * newZoom;
      state.panY = (midY - rect.top) - startWorldY * newZoom;
      applyTransform();
    }
    return;
  }

  if (state.activeStrokePointerId !== e.pointerId) return;

  const page = getActivePage();
  if (!page) return;
  const effectiveTool = state.activeStrokeEraserOverride ? 'eraser' : state.tool;
  updateCursorRing(e, state.activeStrokeEraserOverride);

  if (effectiveTool === 'eraser' && state.eraserMode === 'stroke') {
    const samples = extractSamples(e);
    let erasedAny = false;
    for (const s of samples) {
      const hit = hitTestStrokes(page.strokes, s.x, s.y, state.eraserSize * 2.2);
      if (hit !== -1) {
        page.strokes.splice(hit, 1);
        erasedAny = true;
      }
    }
    if (erasedAny) {
      state.strokeEraserDirty = true;
      renderPaperAndInk();
    }
    return;
  }

  if (!state.activeStroke) return;
  const samples = extractSamples(e);
  for (const pt of samples) {
    const last = state.activeStroke.points[state.activeStroke.points.length - 1];
    if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 0.4) {
      state.activeStroke.points.push(pt);
    }
  }
  redrawActiveStroke();
});

function finishPointer(e) {
  const { tapGesture } = palmEngine.handleUp(e);

  if (state.panDrag && state.panDrag.pointerId === e.pointerId) {
    state.panDrag = null;
    stage.classList.remove('dragging');
  }

  if (palmEngine.getActiveTouches().length < 2) {
    state.pinchState = null;
  }

  if (tapGesture === 'undo') {
    performUndo();
  } else if (tapGesture === 'redo') {
    performRedo();
  }

  if (state.activeStrokePointerId !== e.pointerId) return;

  const page = getActivePage();
  const effectiveTool = state.activeStrokeEraserOverride ? 'eraser' : state.tool;

  if (page && effectiveTool === 'eraser' && state.eraserMode === 'stroke') {
    if (state.strokeEraserDirty && state.strokeEraserSnapshot) {
      pushUndo(page, state.strokeEraserSnapshot);
      scheduleSave();
    }
    state.strokeEraserDirty = false;
    state.strokeEraserSnapshot = null;
    state.activeStrokePointerId = null;
    state.activeStrokeEraserOverride = false;
    return;
  }

  if (page && state.activeStroke && state.activeStroke.points.length > 0) {
    pushUndo(page);
    page.strokes.push(state.activeStroke);
    const size = getPageSize(page);
    drawStroke(inkCtx, state.activeStroke, page.theme);
    activeCtx.clearRect(0, 0, size.width, size.height);
    scheduleSave();
  }

  state.activeStroke = null;
  state.activeStrokePointerId = null;
  state.activeStrokeEraserOverride = false;
}

stage.addEventListener('pointerup', finishPointer);
stage.addEventListener('pointercancel', (e) => {
  cancelActiveStroke(e.pointerId);
  finishPointer(e);
});
stage.addEventListener('pointerleave', () => {
  cursorRing.style.opacity = '0';
});

// Prevent context menu & iOS Safari page-zoom gestures inside canvas
stage.addEventListener('contextmenu', (e) => e.preventDefault());
['gesturestart', 'gesturechange', 'gestureend'].forEach((evt) => {
  document.addEventListener(evt, (e) => e.preventDefault(), { passive: false });
});

// Wheel zoom (Ctrl/Cmd + wheel or pinch on trackpad) & smooth scroll pan
stage.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const factor = Math.exp(-e.deltaY * 0.008);
      zoomAtPoint(state.zoom * factor, e.clientX, e.clientY);
    } else {
      state.panX -= e.deltaX;
      state.panY -= e.deltaY;
      applyTransform();
    }
  },
  { passive: false }
);

// ===== UI Synchronization =====
function renderColorPalette() {
  const palette = el('colorPalette');
  const list = state.tool === 'highlighter' ? HIGHLIGHTER_COLORS : INK_COLORS;
  const current = getCurrentToolColor(state.tool);

  palette.innerHTML = '';
  list.forEach((c) => {
    const btn = document.createElement('button');
    btn.className = `swatch${current.toLowerCase() === c.hex.toLowerCase() ? ' active' : ''}`;
    btn.style.background = c.hex;
    btn.title = c.label;
    btn.setAttribute('aria-label', c.label);
    btn.addEventListener('click', () => {
      if (state.tool === 'highlighter') state.highlighterColor = c.hex;
      else state.color = c.hex;
      renderColorPalette();
      updateSizePreview();
      scheduleSave();
    });
    palette.appendChild(btn);
  });

  const customLabel = document.createElement('label');
  customLabel.className = 'swatch-custom';
  customLabel.title = 'Custom color';
  const picker = document.createElement('input');
  picker.type = 'color';
  picker.value = current;
  picker.addEventListener('input', (ev) => {
    if (state.tool === 'highlighter') state.highlighterColor = ev.target.value;
    else state.color = ev.target.value;
    renderColorPalette();
    updateSizePreview();
    scheduleSave();
  });
  customLabel.appendChild(picker);
  palette.appendChild(customLabel);
}

function updateSizePreview() {
  const dot = el('sizePreviewDot');
  const sz = getCurrentToolSize(state.tool);
  const px = Math.max(5, Math.min(22, sz * (state.tool === 'highlighter' ? 2.4 : 1.7)));
  dot.style.width = `${px}px`;
  dot.style.height = `${px}px`;
  dot.style.background = state.tool === 'eraser' ? 'transparent' : getCurrentToolColor(state.tool);
  dot.style.border = state.tool === 'eraser' ? '2px solid var(--text)' : 'none';

  el('strokeSizeInput').value = sz;
  el('strokeSizeVal').textContent = `${Number(sz).toFixed(1)} px`;
  el('eraserModeWrap').classList.toggle('hidden', state.tool !== 'eraser');

  document.querySelectorAll('.size-dot-btn').forEach((btn) => {
    const val = Number(btn.dataset.sizePreset);
    btn.classList.toggle('active', Math.abs(val - sz) < 0.6);
  });
  document.querySelectorAll('[data-eraser-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.eraserMode === state.eraserMode);
  });
}

function selectTool(tool) {
  state.tool = tool;
  document.querySelectorAll('.tool-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tool === tool);
  });
  stage.classList.toggle('panning', tool === 'pan' || state.tempPan);
  renderColorPalette();
  updateSizePreview();
  scheduleSave();
}

function updatePageUI() {
  const nb = getActiveNotebook();
  const page = getActivePage();
  if (!nb || !page) return;
  el('notebookTitleInput').value = nb.title;
  el('pageIndicator').textContent = `${state.activePageIndex + 1} / ${nb.pages.length}`;
  el('prevPageBtn').disabled = state.activePageIndex <= 0;
  el('nextPageBtn').disabled = state.activePageIndex >= nb.pages.length - 1;
  updateUndoRedoButtons();

  document.querySelectorAll('[data-template]').forEach((b) => {
    b.classList.toggle('active', b.dataset.template === page.template);
  });
  document.querySelectorAll('[data-theme-choice]').forEach((b) => {
    b.classList.toggle('active', b.dataset.themeChoice === page.theme);
  });
  document.querySelectorAll('[data-size]').forEach((b) => {
    b.classList.toggle('active', b.dataset.size === (page.sizeKey || 'portrait'));
  });
}

function updatePalmUI(status = palmEngine.getStatus()) {
  const pill = el('palmBtn');
  pill.classList.remove('mode-auto', 'mode-pen-only', 'mode-all');
  pill.classList.add(`mode-${status.mode}`);
  el('palmLabel').textContent = status.label;

  const countEl = el('palmCount');
  countEl.textContent = status.rejectedCount;
  countEl.classList.toggle('hidden', status.rejectedCount === 0);

  document.querySelectorAll('[data-palm-mode]').forEach((b) => {
    b.classList.toggle('active', b.dataset.palmMode === status.mode);
  });
  el('palmModeHint').textContent = MODE_HINTS[status.mode] || '';
  el('palmThreshold').value = status.palmThresholdPx;
  el('palmThresholdVal').textContent = `${status.palmThresholdPx} px`;
  el('cooldownMs').value = status.cooldownMs;
  el('cooldownMsVal').textContent = `${status.cooldownMs} ms`;
  el('togglePinch').checked = status.allowPinchGestures;
  el('toggleTapUndo').checked = status.allowTapUndoRedo;
  el('toggleAllowMouse').checked = status.allowMouseInPenOnly;
  el('toggleGhosts').checked = status.showPalmGhosts;
  updatePalmTelemetryUI();
}

function updatePalmTelemetryUI() {
  const t = palmEngine.telemetry;
  el('telType').textContent = t.eraserTip ? 'pen (eraser)' : t.pointerType;
  const pct = Math.round(Math.max(0, Math.min(1, t.pressure)) * 100);
  el('telPressure').textContent = `${pct}%`;
  el('telPressureBar').style.width = `${pct}%`;
  el('telTilt').textContent = `${t.tiltX}°, ${t.tiltY}°`;
  el('telSize').textContent = `${t.width}×${t.height}`;
  el('telRejected').textContent = `Blocked palms: ${palmEngine.rejectedCount}`;
}

// ===== Popover & Drawer Management =====
const POPOVERS = ['palmPopover', 'paperPopover', 'exportPopover', 'sizePopover'];

function closeAllPopovers() {
  POPOVERS.forEach((id) => el(id).classList.add('hidden'));
  ['palmBtn', 'paperBtn', 'exportBtn', 'sizeBtn'].forEach((id) => {
    el(id).setAttribute('aria-expanded', 'false');
  });
}

function togglePopover(popoverId, triggerId) {
  const pop = el(popoverId);
  const wasOpen = !pop.classList.contains('hidden');
  closeAllPopovers();
  if (!wasOpen) {
    pop.classList.remove('hidden');
    el(triggerId).setAttribute('aria-expanded', 'true');
    if (popoverId === 'palmPopover') updatePalmUI();
  }
}

function openDrawer() {
  closeAllPopovers();
  renderDrawerContents();
  el('drawer').classList.remove('hidden');
  el('drawerBackdrop').classList.remove('hidden');
}

function closeDrawer() {
  el('drawer').classList.add('hidden');
  el('drawerBackdrop').classList.add('hidden');
}

function renderPageThumbnail(canvas, page) {
  const size = getPageSize(page);
  const tw = 160;
  const th = Math.round((tw * size.height) / size.width);
  canvas.width = tw;
  canvas.height = th;
  const ctx = canvas.getContext('2d');
  ctx.scale(tw / size.width, th / size.height);
  drawPaperBackground(ctx, size, page.template, page.theme);

  const ink = document.createElement('canvas');
  ink.width = tw;
  ink.height = th;
  const ictx = ink.getContext('2d');
  ictx.scale(tw / size.width, th / size.height);
  drawAllStrokes(ictx, page.strokes, page.theme);
  ctx.drawImage(ink, 0, 0, size.width, size.height);
}

function renderDrawerContents() {
  const nbList = el('notebookList');
  nbList.innerHTML = '';
  state.notebooks.forEach((nb) => {
    const item = document.createElement('div');
    item.className = `nb-item${nb.id === state.activeNotebookId ? ' active' : ''}`;
    const info = document.createElement('div');
    info.className = 'nb-item-info';
    info.innerHTML = `<strong></strong><span>${nb.pages.length} page${nb.pages.length === 1 ? '' : 's'}</span>`;
    info.querySelector('strong').textContent = nb.title;
    item.appendChild(info);

    if (state.notebooks.length > 1) {
      const del = document.createElement('button');
      del.className = 'del-mini';
      del.textContent = '×';
      del.title = 'Delete notebook';
      del.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (!confirm(`Delete "${nb.title}"?`)) return;
        state.notebooks = state.notebooks.filter((x) => x.id !== nb.id);
        if (state.activeNotebookId === nb.id) {
          state.activeNotebookId = state.notebooks[0].id;
          state.activePageIndex = 0;
        }
        renderPaperAndInk();
        fitPageToViewport();
        renderDrawerContents();
        scheduleSave();
      });
      item.appendChild(del);
    }

    item.addEventListener('click', () => {
      state.activeNotebookId = nb.id;
      state.activePageIndex = 0;
      renderPaperAndInk();
      fitPageToViewport();
      renderDrawerContents();
      scheduleSave();
    });
    nbList.appendChild(item);
  });

  const nb = getActiveNotebook();
  const pageList = el('pageList');
  pageList.innerHTML = '';
  if (!nb) return;
  nb.pages.forEach((pg, idx) => {
    const card = document.createElement('div');
    card.className = `page-thumb-card${idx === state.activePageIndex ? ' active' : ''}`;
    const c = document.createElement('canvas');
    renderPageThumbnail(c, pg);
    card.appendChild(c);

    const meta = document.createElement('div');
    meta.className = 'page-thumb-meta';
    meta.innerHTML = `<span>Page ${idx + 1}</span>`;
    if (nb.pages.length > 1) {
      const del = document.createElement('button');
      del.className = 'del-mini';
      del.textContent = '×';
      del.title = 'Delete page';
      del.addEventListener('click', (ev) => {
        ev.stopPropagation();
        nb.pages.splice(idx, 1);
        state.activePageIndex = Math.min(state.activePageIndex, nb.pages.length - 1);
        renderPaperAndInk();
        fitPageToViewport();
        renderDrawerContents();
        scheduleSave();
      });
      meta.appendChild(del);
    }
    card.appendChild(meta);
    card.addEventListener('click', () => {
      state.activePageIndex = idx;
      renderPaperAndInk();
      fitPageToViewport();
      renderDrawerContents();
      closeDrawer();
      scheduleSave();
    });
    pageList.appendChild(card);
  });
}

// ===== Bind UI Controls =====
function bindControls() {
  // Tools
  document.querySelectorAll('.tool-btn').forEach((btn) => {
    btn.addEventListener('click', () => selectTool(btn.dataset.tool));
  });

  // Top bar actions
  el('undoBtn').addEventListener('click', performUndo);
  el('redoBtn').addEventListener('click', performRedo);
  el('drawerBtn').addEventListener('click', openDrawer);
  el('closeDrawerBtn').addEventListener('click', closeDrawer);
  el('drawerBackdrop').addEventListener('click', closeDrawer);

  el('notebookTitleInput').addEventListener('input', (e) => {
    const nb = getActiveNotebook();
    if (!nb) return;
    nb.title = e.target.value.trim() || 'Untitled';
    scheduleSave();
  });

  el('prevPageBtn').addEventListener('click', () => {
    if (state.activePageIndex > 0) {
      state.activePageIndex -= 1;
      renderPaperAndInk();
      fitPageToViewport();
      scheduleSave();
    }
  });

  el('nextPageBtn').addEventListener('click', () => {
    const nb = getActiveNotebook();
    if (nb && state.activePageIndex < nb.pages.length - 1) {
      state.activePageIndex += 1;
      renderPaperAndInk();
      fitPageToViewport();
      scheduleSave();
    }
  });

  const addNewPage = () => {
    const nb = getActiveNotebook();
    const cur = getActivePage();
    if (!nb) return;
    const newPage = createDefaultPage(
      cur?.template || 'ruled',
      cur?.theme || 'light',
      cur?.sizeKey || 'portrait'
    );
    nb.pages.push(newPage);
    state.activePageIndex = nb.pages.length - 1;
    renderPaperAndInk();
    fitPageToViewport();
    scheduleSave();
    showToast(`Page ${nb.pages.length} added`, 1200);
  };

  el('addPageBtn').addEventListener('click', addNewPage);
  el('drawerAddPageBtn').addEventListener('click', () => {
    addNewPage();
    renderDrawerContents();
  });

  el('dupPageBtn').addEventListener('click', () => {
    const nb = getActiveNotebook();
    const cur = getActivePage();
    if (!nb || !cur) return;
    const copy = {
      ...cur,
      id: createId('pg'),
      strokes: cloneStrokes(cur.strokes),
      createdAt: Date.now(),
    };
    nb.pages.splice(state.activePageIndex + 1, 0, copy);
    state.activePageIndex += 1;
    renderPaperAndInk();
    renderDrawerContents();
    scheduleSave();
    showToast('Page duplicated', 1200);
  });

  el('newNotebookBtn').addEventListener('click', () => {
    const nb = createDefaultNotebook(`Notebook ${state.notebooks.length + 1}`);
    state.notebooks.unshift(nb);
    state.activeNotebookId = nb.id;
    state.activePageIndex = 0;
    renderPaperAndInk();
    fitPageToViewport();
    renderDrawerContents();
    scheduleSave();
  });

  // Popover toggles
  el('palmBtn').addEventListener('click', () => togglePopover('palmPopover', 'palmBtn'));
  el('paperBtn').addEventListener('click', () => togglePopover('paperPopover', 'paperBtn'));
  el('exportBtn').addEventListener('click', () => togglePopover('exportPopover', 'exportBtn'));
  el('sizeBtn').addEventListener('click', () => togglePopover('sizePopover', 'sizeBtn'));
  document.querySelectorAll('.close-popover').forEach((btn) => {
    btn.addEventListener('click', closeAllPopovers);
  });

  // Palm rejection controls
  document.querySelectorAll('[data-palm-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      palmEngine.updateConfig({ mode: btn.dataset.palmMode });
      scheduleSave();
      showToast(`Palm Guard: ${palmEngine.getStatus().label}`, 1200);
    });
  });

  el('palmThreshold').addEventListener('input', (e) => {
    palmEngine.updateConfig({ palmThresholdPx: Number(e.target.value) });
    scheduleSave();
  });

  el('cooldownMs').addEventListener('input', (e) => {
    palmEngine.updateConfig({ cooldownMs: Number(e.target.value) });
    scheduleSave();
  });

  el('togglePinch').addEventListener('change', (e) => {
    palmEngine.updateConfig({ allowPinchGestures: e.target.checked });
    scheduleSave();
  });
  el('toggleTapUndo').addEventListener('change', (e) => {
    palmEngine.updateConfig({ allowTapUndoRedo: e.target.checked });
    scheduleSave();
  });
  el('toggleAllowMouse').addEventListener('change', (e) => {
    palmEngine.updateConfig({ allowMouseInPenOnly: e.target.checked });
    scheduleSave();
  });
  el('toggleGhosts').addEventListener('change', (e) => {
    palmEngine.updateConfig({ showPalmGhosts: e.target.checked });
    scheduleSave();
  });
  el('resetStylusBtn').addEventListener('click', () => {
    palmEngine.resetStylusDetection();
    palmEngine.resetRejectedCount();
    showToast('Stylus lock & counter reset', 1200);
  });

  // Paper template, theme & size
  document.querySelectorAll('[data-template]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const page = getActivePage();
      if (!page) return;
      page.template = btn.dataset.template;
      renderPaperAndInk();
      scheduleSave();
    });
  });

  document.querySelectorAll('[data-theme-choice]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const page = getActivePage();
      if (!page) return;
      page.theme = btn.dataset.themeChoice;
      renderPaperAndInk();
      scheduleSave();
    });
  });

  document.querySelectorAll('[data-size]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const page = getActivePage();
      if (!page) return;
      page.sizeKey = btn.dataset.size;
      renderPaperAndInk();
      fitPageToViewport();
      scheduleSave();
    });
  });

  // Brush size & eraser mode
  const setSize = (val) => {
    if (state.tool === 'highlighter') state.highlighterSize = val;
    else if (state.tool === 'eraser') state.eraserSize = val;
    else state.size = val;
    updateSizePreview();
    scheduleSave();
  };

  el('strokeSizeInput').addEventListener('input', (e) => setSize(Number(e.target.value)));
  document.querySelectorAll('.size-dot-btn').forEach((btn) => {
    btn.addEventListener('click', () => setSize(Number(btn.dataset.sizePreset)));
  });
  document.querySelectorAll('[data-eraser-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.eraserMode = btn.dataset.eraserMode;
      updateSizePreview();
      scheduleSave();
    });
  });

  // Clear page (safely undoable)
  el('clearPageBtn').addEventListener('click', () => {
    const page = getActivePage();
    if (!page || page.strokes.length === 0) return;
    pushUndo(page);
    page.strokes = [];
    renderPaperAndInk();
    scheduleSave();
    showToast('Page cleared — tap Undo to restore', 1900);
  });

  // Export & Backup
  el('exportPngBtn').addEventListener('click', () => {
    const nb = getActiveNotebook();
    const page = getActivePage();
    if (nb && page) exportPagePNG(page, nb.title, state.activePageIndex, { includeBackground: true });
    closeAllPopovers();
    showToast('Exported PNG', 1200);
  });

  el('exportPngClearBtn').addEventListener('click', () => {
    const nb = getActiveNotebook();
    const page = getActivePage();
    if (nb && page) exportPagePNG(page, nb.title, state.activePageIndex, { includeBackground: false });
    closeAllPopovers();
    showToast('Exported transparent PNG', 1200);
  });

  el('exportSvgBtn').addEventListener('click', () => {
    const nb = getActiveNotebook();
    const page = getActivePage();
    if (nb && page) exportPageSVG(page, nb.title, state.activePageIndex);
    closeAllPopovers();
    showToast('Exported SVG', 1200);
  });

  el('printBtn').addEventListener('click', () => {
    const nb = getActiveNotebook();
    const page = getActivePage();
    if (nb && page) printPage(page, nb.title);
    closeAllPopovers();
  });

  el('exportJsonBtn').addEventListener('click', () => {
    const nb = getActiveNotebook();
    if (nb) exportNotebookJSON(nb);
    closeAllPopovers();
    showToast('Backup downloaded', 1200);
  });

  el('importJsonInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (!parsed || !Array.isArray(parsed.pages) || parsed.pages.length === 0) {
        throw new Error('Invalid notebook file');
      }
      parsed.id = createId('nb');
      parsed.title = parsed.title ? `${parsed.title} (Imported)` : 'Imported Notebook';
      state.notebooks.unshift(parsed);
      state.activeNotebookId = parsed.id;
      state.activePageIndex = 0;
      renderPaperAndInk();
      fitPageToViewport();
      scheduleSave();
      closeAllPopovers();
      showToast('Notebook imported!', 1600);
    } catch {
      showToast('Could not read notebook JSON', 2200);
    }
    e.target.value = '';
  });

  // Zoom controls
  el('zoomOutBtn').addEventListener('click', () => {
    zoomAtPoint(state.zoom * 0.82, stage.clientWidth / 2, stage.clientHeight / 2);
  });
  el('zoomInBtn').addEventListener('click', () => {
    zoomAtPoint(state.zoom * 1.22, stage.clientWidth / 2, stage.clientHeight / 2);
  });
  el('zoomFitBtn').addEventListener('click', fitPageToViewport);

  // Fullscreen
  el('fullscreenBtn').addEventListener('click', () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) performRedo();
      else performUndo();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      performRedo();
      return;
    }

    const k = e.key.toLowerCase();
    if (k === 'p') selectTool('pen');
    else if (k === 'f') selectTool('fountain');
    else if (k === 'c') selectTool('pencil');
    else if (k === 'h') selectTool('highlighter');
    else if (k === 'e') selectTool('eraser');
    else if (k === ' ') {
      e.preventDefault();
      if (!state.tempPan) {
        state.tempPan = true;
        stage.classList.add('panning');
      }
    } else if (k === 'escape') {
      closeAllPopovers();
      closeDrawer();
    }
  });

  window.addEventListener('keyup', (e) => {
    if (e.key === ' ' && state.tempPan) {
      state.tempPan = false;
      stage.classList.toggle('panning', state.tool === 'pan');
    }
  });

  window.addEventListener('resize', () => {
    fitPageToViewport();
  });
}

// ===== Bootstrap =====
async function init() {
  const saved = await loadWorkspace();
  if (saved && Array.isArray(saved.notebooks) && saved.notebooks.length > 0) {
    state.notebooks = saved.notebooks;
    state.activeNotebookId = saved.activeNotebookId || saved.notebooks[0].id;
    state.activePageIndex = saved.activePageIndex || 0;
    const prefs = saved.prefs || {};
    if (prefs.tool) state.tool = prefs.tool;
    if (prefs.color) state.color = prefs.color;
    if (prefs.highlighterColor) state.highlighterColor = prefs.highlighterColor;
    if (prefs.size) state.size = prefs.size;
    if (prefs.eraserMode) state.eraserMode = prefs.eraserMode;
    palmEngine.updateConfig({
      mode: prefs.palmMode || 'auto',
      palmThresholdPx: prefs.palmThresholdPx || 32,
      cooldownMs: prefs.cooldownMs || 420,
      allowPinchGestures: prefs.allowPinchGestures !== false,
      allowTapUndoRedo: prefs.allowTapUndoRedo !== false,
      allowMouseInPenOnly: prefs.allowMouseInPenOnly !== false,
      showPalmGhosts: prefs.showPalmGhosts !== false,
    });
  } else {
    const nb = createDefaultNotebook('Quick Notes');
    state.notebooks = [nb];
    state.activeNotebookId = nb.id;
    state.activePageIndex = 0;
  }

  bindControls();
  selectTool(state.tool);
  renderPaperAndInk();
  fitPageToViewport();
  updatePalmUI();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
}

init();

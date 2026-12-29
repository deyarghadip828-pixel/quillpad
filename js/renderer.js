/**
 * QuillPad Ink & Paper Rendering Engine
 *
 * Dual-canvas vector renderer for crisp high-DPI handwriting at any zoom level.
 * Supports:
 * - Pressure + velocity + tilt aware variable-width strokes
 * - Pen (fineliner/ballpoint), Fountain (calligraphy nib angle), Pencil (graphite), Highlighter, Eraser
 * - Continuous single-pass highlighter rendering (no double-darkened overlap joints)
 * - Paper themes (Light, Cream, Sage, Dark Slate) with automatic dark-ink inversion on Dark Slate
 * - Paper templates (Blank, Ruled, Wide Ruled, Grid, Dot Grid, Cornell Notes)
 */

export const PAPER_SIZES = {
  portrait: { label: 'A4 Portrait', width: 1240, height: 1754 },
  landscape: { label: 'Landscape', width: 1680, height: 1050 },
  wide: { label: 'Wide Sheet', width: 1920, height: 1280 },
};

export const PAPER_THEMES = {
  light: {
    label: 'Crisp White',
    bg: '#ffffff',
    line: 'rgba(100, 128, 168, 0.24)',
    margin: 'rgba(225, 95, 105, 0.42)',
    dot: 'rgba(100, 116, 139, 0.34)',
    desk: '#e9e6e0',
    isDark: false,
    inkFallback: '#1a202c',
  },
  cream: {
    label: 'Warm Cream',
    bg: '#fbf5e6',
    line: 'rgba(160, 130, 88, 0.26)',
    margin: 'rgba(205, 95, 78, 0.36)',
    dot: 'rgba(140, 116, 82, 0.38)',
    desk: '#e2d9c8',
    isDark: false,
    inkFallback: '#272017',
  },
  sage: {
    label: 'Soft Sage',
    bg: '#eff5f0',
    line: 'rgba(72, 112, 88, 0.22)',
    margin: 'rgba(195, 102, 92, 0.34)',
    dot: 'rgba(72, 112, 88, 0.34)',
    desk: '#dce5dd',
    isDark: false,
    inkFallback: '#1c2b22',
  },
  dark: {
    label: 'Midnight Slate',
    bg: '#181d26',
    line: 'rgba(148, 163, 184, 0.16)',
    margin: 'rgba(248, 113, 113, 0.32)',
    dot: 'rgba(148, 163, 184, 0.28)',
    desk: '#0f131a',
    isDark: true,
    inkFallback: '#eef2f7',
  },
};

const DARK_INK_VALUES = new Set(['#1a202c', '#111827', '#000000', '#1e2430', '#1e293b']);

/**
 * Automatically adapt default black/charcoal ink to crisp chalk on Dark Slate paper
 * without mutating saved stroke data.
 */
export function resolveStrokeColor(color, themeKey) {
  const theme = PAPER_THEMES[themeKey] || PAPER_THEMES.light;
  if (theme.isDark && DARK_INK_VALUES.has((color || '').toLowerCase())) {
    return theme.inkFallback;
  }
  return color;
}

/**
 * Draw paper background and ruling template onto a canvas context in world coordinates.
 */
export function drawPaperBackground(ctx, pageSize, template, themeKey) {
  const theme = PAPER_THEMES[themeKey] || PAPER_THEMES.light;
  const { width: w, height: h } = pageSize;

  ctx.save();
  ctx.fillStyle = theme.bg;
  ctx.fillRect(0, 0, w, h);

  if (template === 'ruled' || template === 'wide-ruled') {
    const gap = template === 'wide-ruled' ? 58 : 42;
    const topMargin = template === 'wide-ruled' ? 128 : 112;
    ctx.strokeStyle = theme.line;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let y = topMargin; y < h - 56; y += gap) {
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    ctx.stroke();

    // Vertical left margin rule
    ctx.strokeStyle = theme.margin;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(116, 0);
    ctx.lineTo(116, h);
    ctx.stroke();
  } else if (template === 'grid') {
    const step = 40;
    ctx.strokeStyle = theme.line;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (let x = step; x < w; x += step) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
    }
    for (let y = step; y < h; y += step) {
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    ctx.stroke();
  } else if (template === 'dots') {
    const step = 40;
    ctx.fillStyle = theme.dot;
    for (let y = step; y < h - 20; y += step) {
      for (let x = step; x < w - 20; x += step) {
        ctx.beginPath();
        ctx.arc(x, y, 2.1, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else if (template === 'cornell') {
    const cueX = Math.round(w * 0.28);
    const headerY = 126;
    const summaryY = h - 220;
    const gap = 42;

    // Horizontal note lines between header and summary
    ctx.strokeStyle = theme.line;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    for (let y = headerY + gap; y < summaryY; y += gap) {
      ctx.moveTo(cueX, y);
      ctx.lineTo(w - 40, y);
    }
    ctx.stroke();

    // Structural Cornell dividers
    ctx.strokeStyle = theme.margin;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(40, headerY);
    ctx.lineTo(w - 40, headerY);
    ctx.moveTo(cueX, headerY);
    ctx.lineTo(cueX, summaryY);
    ctx.moveTo(40, summaryY);
    ctx.lineTo(w - 40, summaryY);
    ctx.stroke();

    // Subtle section labels
    ctx.fillStyle = theme.dot;
    ctx.font = '600 18px system-ui, -apple-system, sans-serif';
    ctx.fillText('TITLE / DATE', 52, headerY - 22);
    ctx.fillText('CUES / QUESTIONS', 52, headerY + 34);
    ctx.fillText('SUMMARY', 52, summaryY + 34);
  }

  ctx.restore();
}

/**
 * Compute effective stroke width for a point using pressure + velocity fallback + tool style.
 */
function pointWidth(tool, baseSize, p, prev, curr) {
  let pressure = typeof p === 'number' ? p : 0.5;
  // Detect constant/non-pressure devices (mouse or passive touch often reports 0 or 0.5)
  const hasRealPressure = pressure > 0.01 && Math.abs(pressure - 0.5) > 0.008;

  if (!hasRealPressure && prev && curr) {
    const dt = Math.max(4, (curr.t || 0) - (prev.t || 0));
    const dist = Math.hypot(curr.x - prev.x, curr.y - prev.y);
    const speed = dist / dt; // px/ms
    // Faster strokes are slightly thinner for natural handwriting feel
    const velPressure = Math.max(0.28, Math.min(0.88, 0.78 - speed * 0.19));
    pressure = velPressure;
  }

  if (tool === 'fountain') {
    let nibFactor = 1;
    if (prev && curr) {
      const angle = Math.atan2(curr.y - prev.y, curr.x - prev.x);
      // Classic 42-degree oblique fountain pen nib
      const nibAngle = -Math.PI / 4.2;
      nibFactor = 0.55 + 0.65 * Math.abs(Math.sin(angle - nibAngle));
    }
    return Math.max(1, baseSize * (0.28 + pressure * 1.45) * nibFactor);
  }

  if (tool === 'pencil') {
    const tilt = curr ? Math.hypot(curr.tx || 0, curr.ty || 0) : 0;
    const tiltBoost = 1 + Math.min(tilt, 60) / 95;
    return Math.max(1, baseSize * (0.45 + pressure * 0.75) * tiltBoost);
  }

  if (tool === 'highlighter') {
    return baseSize * 4.2;
  }

  if (tool === 'eraser') {
    return baseSize * 4.4;
  }

  // Standard ballpoint / fineliner pen
  return Math.max(0.9, baseSize * (0.62 + pressure * 0.76));
}

/**
 * Render a single stroke onto a 2D context (in world coordinates).
 */
export function drawStroke(ctx, stroke, themeKey = 'light') {
  const pts = stroke.points;
  if (!pts || pts.length === 0) return;

  const theme = PAPER_THEMES[themeKey] || PAPER_THEMES.light;
  const tool = stroke.tool || 'pen';
  const color = resolveStrokeColor(stroke.color || '#1a202c', themeKey);
  const baseSize = Number(stroke.size) || 3;

  ctx.save();

  // Precision pixel eraser uses destination-out on the ink layer
  if (tool === 'eraser') {
    ctx.globalCompositeOperation = 'destination-out';
    ctx.strokeStyle = 'rgba(0,0,0,1)';
    ctx.fillStyle = 'rgba(0,0,0,1)';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const width = baseSize * 4.4;
    if (pts.length === 1) {
      ctx.beginPath();
      ctx.arc(pts[0].x, pts[0].y, width / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length - 1; i++) {
        const mx = (pts[i].x + pts[i + 1].x) / 2;
        const my = (pts[i].y + pts[i + 1].y) / 2;
        ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
      }
      ctx.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y);
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  // Highlighter: single continuous Path2D stroke so overlapping bends never double-darken
  if (tool === 'highlighter') {
    ctx.globalCompositeOperation = theme.isDark ? 'screen' : 'multiply';
    ctx.globalAlpha = theme.isDark ? 0.36 : 0.42;
    ctx.strokeStyle = stroke.color || '#fde047';
    ctx.fillStyle = stroke.color || '#fde047';
    ctx.lineWidth = baseSize * 4.2;
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';

    if (pts.length === 1) {
      const r = (baseSize * 4.2) / 2;
      ctx.fillRect(pts[0].x - r * 0.45, pts[0].y - r, r * 0.9, r * 2);
    } else {
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length - 1; i++) {
        const mx = (pts[i].x + pts[i + 1].x) / 2;
        const my = (pts[i].y + pts[i + 1].y) / 2;
        ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
      }
      ctx.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y);
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  // Single dot tap
  if (pts.length === 1) {
    const p0 = pts[0];
    const r = pointWidth(tool, baseSize, p0.p, null, p0) / 2;
    ctx.fillStyle = color;
    ctx.globalAlpha = tool === 'pencil' ? Math.max(0.32, Math.min(0.85, (p0.p || 0.5) + 0.18)) : 1;
    ctx.beginPath();
    ctx.arc(p0.x, p0.y, Math.max(0.6, r), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  // Variable-width smooth curve segments
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = color;

  if (tool === 'pencil') {
    // Graphite core pass + subtle soft grain offset pass
    let smoothW = pointWidth(tool, baseSize, pts[0].p, null, pts[0]);
    for (let i = 1; i < pts.length; i++) {
      const prev = pts[i - 1];
      const curr = pts[i];
      const next = pts[i + 1];
      const targetW = pointWidth(tool, baseSize, curr.p, prev, curr);
      smoothW = smoothW * 0.45 + targetW * 0.55;
      const pressure = typeof curr.p === 'number' ? curr.p : 0.5;
      const alpha = Math.max(0.24, Math.min(0.82, 0.28 + pressure * 0.52));

      const x0 = i === 1 ? prev.x : (pts[i - 2].x + prev.x) / 2;
      const y0 = i === 1 ? prev.y : (pts[i - 2].y + prev.y) / 2;
      const x1 = next ? (curr.x + next.x) / 2 : curr.x;
      const y1 = next ? (curr.y + next.y) / 2 : curr.y;

      ctx.globalAlpha = alpha;
      ctx.lineWidth = smoothW;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.quadraticCurveTo(prev.x, prev.y, x1, y1);
      ctx.stroke();

      // Subtle second graphite grain pass
      ctx.globalAlpha = alpha * 0.34;
      ctx.lineWidth = Math.max(0.7, smoothW * 0.6);
      ctx.beginPath();
      ctx.moveTo(x0 + 0.65, y0 - 0.55);
      ctx.quadraticCurveTo(prev.x - 0.45, prev.y + 0.55, x1 + 0.45, y1 + 0.35);
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  // Pen & Fountain smooth variable-width stroke
  let smoothW = pointWidth(tool, baseSize, pts[0].p, null, pts[0]);
  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1];
    const curr = pts[i];
    const next = pts[i + 1];

    const targetW = pointWidth(tool, baseSize, curr.p, prev, curr);
    smoothW = smoothW * 0.38 + targetW * 0.62;

    const x0 = i === 1 ? prev.x : (pts[i - 2].x + prev.x) / 2;
    const y0 = i === 1 ? prev.y : (pts[i - 2].y + prev.y) / 2;
    const x1 = next ? (curr.x + next.x) / 2 : curr.x;
    const y1 = next ? (curr.y + next.y) / 2 : curr.y;

    ctx.lineWidth = smoothW;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo(prev.x, prev.y, x1, y1);
    ctx.stroke();
  }

  ctx.restore();
}

/**
 * Render an array of strokes in order (highlighters render nicely below regular ink
 * only within contiguous groups or naturally in order with multiply blending).
 */
export function drawAllStrokes(ctx, strokes, themeKey = 'light') {
  for (let i = 0; i < strokes.length; i++) {
    drawStroke(ctx, strokes[i], themeKey);
  }
}

/**
 * Fast point-to-segment distance for Stroke Eraser hit-testing.
 */
function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/**
 * Returns the index of a stroke hit by the eraser point (in world coords), or -1.
 */
export function hitTestStrokes(strokes, wx, wy, radius = 14) {
  for (let i = strokes.length - 1; i >= 0; i--) {
    const s = strokes[i];
    if (!s || s.tool === 'eraser' || !s.points || s.points.length === 0) continue;
    const pad = s.tool === 'highlighter' ? s.size * 2.2 : Math.max(6, s.size * 0.8);
    const thresh = radius + pad;
    const pts = s.points;
    if (pts.length === 1) {
      if (Math.hypot(wx - pts[0].x, wy - pts[0].y) <= thresh) return i;
      continue;
    }
    for (let j = 1; j < pts.length; j++) {
      if (distToSegment(wx, wy, pts[j - 1].x, pts[j - 1].y, pts[j].x, pts[j].y) <= thresh) {
        return i;
      }
    }
  }
  return -1;
}

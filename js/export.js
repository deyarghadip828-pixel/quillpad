/**
 * QuillPad Export Utilities
 * PNG (with or without paper), SVG vector, JSON backup/restore, and Print/PDF.
 */

import { drawAllStrokes, drawPaperBackground, PAPER_SIZES, PAPER_THEMES, resolveStrokeColor } from './renderer.js';

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function slugify(str) {
  return (str || 'quillpad-note')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'quillpad-note';
}

export function exportPagePNG(page, notebookTitle, pageIndex, { includeBackground = true, scale = 2 } = {}) {
  const size = PAPER_SIZES[page.sizeKey] || PAPER_SIZES.portrait;
  const out = document.createElement('canvas');
  out.width = size.width * scale;
  out.height = size.height * scale;
  const ctx = out.getContext('2d');
  ctx.scale(scale, scale);

  if (includeBackground) {
    drawPaperBackground(ctx, size, page.template, page.theme);
  }

  // Render ink onto a separate offscreen canvas so precision eraser strokes don't erase paper
  const ink = document.createElement('canvas');
  ink.width = size.width * scale;
  ink.height = size.height * scale;
  const inkCtx = ink.getContext('2d');
  inkCtx.scale(scale, scale);
  drawAllStrokes(inkCtx, page.strokes, page.theme);

  ctx.drawImage(ink, 0, 0, size.width, size.height);

  out.toBlob((blob) => {
    if (!blob) return;
    const suffix = includeBackground ? '' : '-transparent';
    triggerDownload(blob, `${slugify(notebookTitle)}-p${pageIndex + 1}${suffix}.png`);
  }, 'image/png');
}

function buildSmoothSvgPath(pts) {
  if (!pts.length) return '';
  if (pts.length === 1) {
    const p = pts[0];
    return `M ${p.x.toFixed(1)} ${p.y.toFixed(1)} L ${(p.x + 0.1).toFixed(1)} ${p.y.toFixed(1)}`;
  }
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i].x + pts[i + 1].x) / 2;
    const my = (pts[i].y + pts[i + 1].y) / 2;
    d += ` Q ${pts[i].x.toFixed(1)} ${pts[i].y.toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)}`;
  }
  const last = pts[pts.length - 1];
  d += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
  return d;
}

export function exportPageSVG(page, notebookTitle, pageIndex) {
  const size = PAPER_SIZES[page.sizeKey] || PAPER_SIZES.portrait;
  const theme = PAPER_THEMES[page.theme] || PAPER_THEMES.light;

  const paths = page.strokes
    .filter((s) => s.tool !== 'eraser' && s.points?.length)
    .map((s) => {
      const color = resolveStrokeColor(s.color, page.theme);
      const isHL = s.tool === 'highlighter';
      const sw = isHL ? s.size * 4.2 : s.tool === 'fountain' ? s.size * 1.15 : s.size;
      const opacity = isHL ? 0.38 : s.tool === 'pencil' ? 0.68 : 1;
      const cap = isHL ? 'butt' : 'round';
      return `  <path d="${buildSmoothSvgPath(s.points)}" fill="none" stroke="${color}" stroke-width="${sw.toFixed(2)}" stroke-linecap="${cap}" stroke-linejoin="round" stroke-opacity="${opacity}" />`;
    })
    .join('\n');

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size.width} ${size.height}" width="${size.width}" height="${size.height}">
  <rect width="100%" height="100%" fill="${theme.bg}" />
${paths}
</svg>`;

  const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  triggerDownload(blob, `${slugify(notebookTitle)}-p${pageIndex + 1}.svg`);
}

export function exportNotebookJSON(notebook) {
  const blob = new Blob([JSON.stringify(notebook, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  triggerDownload(blob, `${slugify(notebook.title)}.quillpad.json`);
}

export function printPage(page, notebookTitle) {
  const size = PAPER_SIZES[page.sizeKey] || PAPER_SIZES.portrait;
  const scale = 2;
  const out = document.createElement('canvas');
  out.width = size.width * scale;
  out.height = size.height * scale;
  const ctx = out.getContext('2d');
  ctx.scale(scale, scale);
  drawPaperBackground(ctx, size, page.template, page.theme);

  const ink = document.createElement('canvas');
  ink.width = size.width * scale;
  ink.height = size.height * scale;
  const inkCtx = ink.getContext('2d');
  inkCtx.scale(scale, scale);
  drawAllStrokes(inkCtx, page.strokes, page.theme);
  ctx.drawImage(ink, 0, 0, size.width, size.height);

  const dataUrl = out.toDataURL('image/png');
  const win = window.open('', '_blank', 'width=900,height=1100');
  if (!win) return;
  win.document.write(`<!DOCTYPE html><html><head><title>${notebookTitle}</title>
    <style>body{margin:0;display:flex;justify-content:center;background:#fff}img{max-width:100%;height:auto}@media print{img{width:100%}}</style>
    </head><body><img src="${dataUrl}" onload="window.print();setTimeout(()=>window.close(),200)" /></body></html>`);
  win.document.close();
}

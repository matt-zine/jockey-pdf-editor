// Jockey: Multiply. Select one or more annotations, press Ctrl+M, and say
// which way the copies go, how far apart and how many. Distances are real
// distances at the page's scale; without a scale they are distances on paper.
import { state, getActiveDocument, imageCache } from '../core/state.js';
import { generateImageId } from '../utils/helpers.js';
import { updateStatusMessage } from '../ui/chrome/status-bar.js';
import { showProperties, showMultiSelectionProperties } from '../ui/panels/properties-panel.js';
import { redrawAnnotations, redrawContinuous } from './rendering.js';
import { recordAdd, recordBulkAdd } from '../core/undo-manager.js';
import { applyMoveRigid } from './transforms.js';
import { cloneAnnotationsInPlace } from './paste-in-place.js';
import { findMeasureScale } from './measurement.js';
import { isAlleenLezen } from '../pdf/wachtwoord-pdf.js';

const METERS = { in: 0.0254, ft: 0.3048, 'ft-in': 0.3048, 'in-frac': 0.0254, yd: 0.9144, mi: 1609.344, mm: 0.001, cm: 0.01, m: 1, km: 1000 };
const UNITS = [['in', 'in'], ['ft', 'ft'], ['ft-in', 'ft\' in"'], ['in-frac', 'in"'], ['yd', 'yd'], ['mi', 'mi'], ['mm', 'mm'], ['cm', 'cm'], ['m', 'm'], ['km', 'km']];
const DIRS = { Right: [1, 0], Left: [-1, 0], Up: [0, -1], Down: [0, 1] };
const PAPER_POINT = 0.0254 / 72;

function number(text) {
  // "6", "6.5", "1/2", "6 1/2", "6-1/2"
  const t = text.trim();
  if (!t) return 0;
  const m = t.match(/^(?:(\d+(?:\.\d+)?)(?:[\s-]+(?=\d+\/)|$))?(?:(\d+)\/(\d+))?$/);
  if (m && (m[1] || m[2])) return (m[1] ? Number(m[1]) : 0) + (m[2] ? Number(m[2]) / Number(m[3]) : 0);
  return Number(t);
}

export function parseDistance(text, unit) {
  let t = String(text).trim().replace(/[’′]/g, "'").replace(/[”″]/g, '"');
  const feet = t.match(/^([^']*)'[\s-]*(.*)$/);
  if (feet) return number(feet[1]) * 0.3048 + number(feet[2].replace(/"/g, '')) * 0.0254;
  if (t.endsWith('"')) return number(t.slice(0, -1)) * 0.0254;
  return number(t) * METERS[unit];
}

function pointsPerMeter(scale) {
  if (!scale) return 1 / PAPER_POINT;
  const m = { "'": 0.3048, '"': 0.0254, feet: 0.3048, inch: 0.0254 }[scale.unit] || METERS[scale.unit];
  return m ? scale.pixelsPerUnit / m : 1 / PAPER_POINT;
}

function scaleLabel(scale) {
  if (!scale) return 'Not set (distance on paper)';
  const ratio = 1 / (pointsPerMeter(scale) * PAPER_POINT);
  if (['ft', 'in', 'ft-in', "'", '"', 'feet', 'inch', 'yd'].includes(scale.unit)) {
    const perFoot = 12 / ratio, n = Math.round(perFoot * 64);
    if (n > 0 && Math.abs(perFoot * 64 - n) < 0.05) {
      let d = 64, a = n;
      while (d > 1 && a % 2 === 0) { a /= 2; d /= 2; }
      const whole = Math.floor(a / d), rest = a % d;
      const inches = d === 1 ? String(a) : (whole ? whole + ' ' : '') + rest + '/' + d;
      return `${inches}" = 1'-0"`;
    }
  }
  return `1:${Math.round(ratio * 10) / 10}`;
}

function redraw() {
  if (getActiveDocument()?.viewMode === 'continuous') redrawContinuous();
  else redrawAnnotations();
}

function copiesOf(sources, dx, dy, count) {
  const out = [];
  for (let i = 1; i <= count; i++) {
    const clones = cloneAnnotationsInPlace(sources, sources[0].page);
    clones.forEach((c, j) => {
      c.id += i + '-' + j;
      applyMoveRigid(c, dx * i, dy * i);
      if (c.type === 'image' || c.type === 'signature') {
        const id = generateImageId();
        const img = imageCache.get(sources[j].imageId);
        if (img) imageCache.set(id, img);
        c.imageId = id;
      }
    });
    out.push(...clones);
  }
  return out;
}

let openDialog = null;

export function showMultiply() {
  const doc = getActiveDocument();
  if (openDialog || !doc?.pdfDoc || isAlleenLezen(doc)) return;
  const selected = doc.selectedAnnotations?.length ? [...doc.selectedAnnotations]
    : doc.selectedAnnotation ? [doc.selectedAnnotation] : [];
  const sources = selected.filter((a) => a && !a.locked && a.page === selected[0].page);
  if (!sources.length) { updateStatusMessage('Click a markup first, then press Ctrl+M'); return; }

  const at = sources[0];
  const scale = findMeasureScale(at.page, at.x ?? at.startX, at.y ?? at.startY);
  let last = {};
  try { last = JSON.parse(localStorage.getItem('jockey.multiply') || '{}'); } catch {}

  const back = document.createElement('div');
  back.className = 'jk-multiply-back';
  back.innerHTML = `
    <style>
      .jk-multiply-back{position:fixed;inset:0;z-index:100000}
      .jk-multiply{position:absolute;right:48px;top:42%;width:306px;background:#2b2b2e;border:1px solid #111;border-radius:4px;box-shadow:0 10px 30px rgba(0,0,0,.45);color:#f4f4f5;font:13px system-ui,Segoe UI,sans-serif}
      .jk-multiply header{display:flex;align-items:center;justify-content:space-between;padding:4px 4px 4px 10px;background:#111;cursor:move;user-select:none}
      .jk-multiply header button{background:none;border:0;color:#f4f4f5;font-size:18px;line-height:1;padding:2px 8px;cursor:pointer}
      .jk-multiply .b{display:grid;grid-template-columns:72px minmax(0,1fr);gap:11px 10px;align-items:center;padding:20px 24px 6px}
      .jk-multiply label{text-align:right}
      .jk-multiply input,.jk-multiply select{height:26px;box-sizing:border-box;min-width:0;width:100%;max-width:100%;margin:0;background:#3a3a3e;border:1px solid #6b6b72;border-radius:3px;color:#f4f4f5;padding:0 7px;font:inherit}
      .jk-multiply input:focus,.jk-multiply select:focus{outline:none;border-color:#2563eb}
      .jk-multiply .d{display:flex;gap:10px;min-width:0}.jk-multiply .d input{flex:1}.jk-multiply .d select{width:88px;flex:none}
      .jk-multiply .e{grid-column:2;color:#f87171;font-size:12px}
      .jk-multiply .e:empty{display:none}
      .jk-multiply footer{display:flex;align-items:center;gap:10px;padding:18px 24px 20px}
      .jk-multiply footer label{display:flex;align-items:center;gap:7px;margin-right:auto}
      .jk-multiply footer input{height:auto;width:auto;accent-color:#2563eb}
      .jk-multiply footer button{height:26px;min-width:60px;border-radius:3px;border:1px solid #6b6b72;background:#3a3a3e;color:#f4f4f5;font:inherit;cursor:pointer}
      .jk-multiply footer button.ok{background:#2563eb;border-color:#2563eb}
    </style>
    <form class="jk-multiply" role="dialog" aria-label="Multiply">
      <header><span>Multiply</span><button type="button" data-x aria-label="Close">×</button></header>
      <div class="b">
        <label>Direction:</label><select name="dir">${Object.keys(DIRS).map((d) => `<option>${d}</option>`).join('')}</select>
        <label>Distance:</label><div class="d"><input name="dist" autocomplete="off"><select name="unit">${UNITS.map(([v, l]) => `<option value="${v}">${l.replace(/"/g, '&quot;')}</option>`).join('')}</select></div>
        <label>Copies:</label><input name="copies" type="number" min="1" max="500" step="1">
        <label>Scale:</label><span data-scale></span>
        <span class="e" data-error></span>
      </div>
      <footer>
        <label><input type="checkbox" name="preview"> Preview</label>
        <button class="ok" type="submit">OK</button>
        <button type="button" data-cancel>Cancel</button>
      </footer>
    </form>`;
  const form = back.querySelector('form');
  const f = form.elements;
  f.dir.value = last.dir in DIRS ? last.dir : 'Right';
  f.unit.value = last.unit in METERS ? last.unit : 'ft-in';
  f.dist.value = last.dist || "1'-0\"";
  f.copies.value = last.copies || 1;
  f.preview.checked = last.preview !== false;
  form.querySelector('[data-scale]').textContent = scaleLabel(scale);
  const error = form.querySelector('[data-error]');

  let ghosts = [];
  const clearGhosts = () => {
    if (!ghosts.length) return;
    const ids = new Set(ghosts.map((g) => g.id));
    for (let i = doc.annotations.length - 1; i >= 0; i--) if (ids.has(doc.annotations[i].id)) doc.annotations.splice(i, 1);
    ghosts = [];
  };
  const read = () => {
    const meters = parseDistance(f.dist.value, f.unit.value);
    const count = Number(f.copies.value);
    if (!Number.isFinite(meters) || meters <= 0) return { bad: 'Type a distance, like 10\'-6"' };
    if (!Number.isInteger(count) || count < 1 || count > 500) return { bad: 'Copies is a number from 1 to 500' };
    const step = meters * pointsPerMeter(scale);
    const [x, y] = DIRS[f.dir.value];
    return { dx: x * step, dy: y * step, count };
  };
  const preview = () => {
    clearGhosts();
    error.textContent = '';
    const v = read();
    if (!v.bad && f.preview.checked) {
      ghosts = copiesOf(sources, v.dx, v.dy, v.count);
      for (const g of ghosts) g.opacity = (g.opacity ?? 1) * 0.45;
      doc.annotations.push(...ghosts);
    }
    redraw();
  };
  const close = () => {
    clearGhosts();
    window.removeEventListener('keydown', keys, true);
    back.remove();
    openDialog = null;
    redraw();
  };
  const ok = () => {
    const v = read();
    if (v.bad) { error.textContent = v.bad; return; }
    try { localStorage.setItem('jockey.multiply', JSON.stringify({ dir: f.dir.value, unit: f.unit.value, dist: f.dist.value, copies: v.count, preview: f.preview.checked })); } catch {}
    close();
    const made = copiesOf(sources, v.dx, v.dy, v.count);
    doc.annotations.push(...made);
    if (made.length === 1) recordAdd(made[0], { copy: true }); else recordBulkAdd(made);
    const all = [...sources, ...made];
    doc.selectedAnnotations = all;
    doc.selectedAnnotation = all[0];
    if (all.length === 1) showProperties(all[0]); else showMultiSelectionProperties();
    redraw();
    updateStatusMessage(`${made.length} ${made.length === 1 ? 'copy' : 'copies'} made`);
  };
  // while the dialog is up, keys are for it and not for the drawing
  const keys = (e) => {
    e.stopImmediatePropagation();
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'Enter' && !e.target.closest?.('button')) { e.preventDefault(); ok(); }
    else if ((e.ctrlKey || e.metaKey) && ['s', 'p', 'm'].includes(e.key.toLowerCase())) e.preventDefault();
  };
  window.addEventListener('keydown', keys, true);
  form.addEventListener('input', preview);
  form.addEventListener('change', preview);
  form.addEventListener('submit', (e) => { e.preventDefault(); ok(); });
  form.querySelector('[data-x]').onclick = close;
  form.querySelector('[data-cancel]').onclick = close;
  form.querySelector('header').addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    const r = form.getBoundingClientRect(), ox = e.clientX - r.left, oy = e.clientY - r.top;
    const move = (m) => { form.style.right = 'auto'; form.style.left = m.clientX - ox + 'px'; form.style.top = m.clientY - oy + 'px'; };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });
  document.body.appendChild(back);
  openDialog = back;
  f.dist.focus();
  f.dist.select();
  preview();
}

if (typeof window !== 'undefined') {
  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'm') return;
    if (e.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    showMultiply();
  }, true);
}

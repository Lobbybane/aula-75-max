// Crop editor for the 128 × 128 screen. The whole picture is drawn dimmed, with the part that
// will show on the keyboard drawn bright inside a frame labelled with the screen size.
// In 'fill' mode the crop always fills the screen; in 'fit' mode the picture can be zoomed out
// until all of it shows, with the background colour around it.
//
// Crop maths, in screen pixels: the picture is drawn at scale s (screen px per picture px) with
// its top-left corner at (ox, oy) relative to the screen's top-left corner.

import { WIDTH, HEIGHT } from './screen.js?v=2026.12.25-1';

export const MAX_ZOOM = 4;
const VIEW = 0.62; // share of the editor's width the screen frame takes up

export class Cropper {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{onChange?: () => void}} [opts]
   */
  constructor(canvas, { onChange } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onChange = onChange ?? (() => {});
    this.w = 0;
    this.h = 0;
    this.zoom = 1;
    this.ox = 0;
    this.oy = 0;
    this.frame = null; // { source, release } currently drawn
    this.drag = null;
    this.mode = 'fill'; // or 'fit'
    this.look = { filter: 'none', background: '#000000', smooth: true };

    new ResizeObserver(() => this.resize()).observe(canvas);
    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointermove', (e) => this.move(e));
    canvas.addEventListener('pointerup', (e) => this.up(e));
    canvas.addEventListener('pointercancel', (e) => this.up(e));
    canvas.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
    canvas.addEventListener('keydown', (e) => this.key(e));
  }

  /** Scale at zoom 1: the smallest that still fills the screen. */
  get cover() { return Math.max(WIDTH / this.w, HEIGHT / this.h); }
  get scale() { return this.cover * this.zoom; }
  /** Smallest zoom allowed: 1 when filling; small enough to show the whole picture when fitting. */
  get minZoom() { return this.mode === 'fit' ? Math.min(WIDTH / this.w, HEIGHT / this.h) / this.cover : 1; }

  /** The crop, for drawing a frame onto a 128 × 128 canvas. */
  get crop() { return { s: this.scale, ox: this.ox, oy: this.oy }; }

  /** Zoom and position, to save with a GIF and put back later with restore(). */
  get state() { return { zoom: this.zoom, ox: this.ox, oy: this.oy }; }

  /** Put back a saved state (after setMedia() for the same picture and turn). */
  restore({ zoom, ox, oy }) {
    if (!this.w || ![zoom, ox, oy].every(Number.isFinite)) return;
    this.zoom = Math.min(MAX_ZOOM, Math.max(this.minZoom, zoom));
    this.ox = ox;
    this.oy = oy;
    this.changed();
  }

  /** Start on a new picture (or a new rotation): centred, filling the screen or showing all of it. */
  setMedia(width, height) {
    this.w = width;
    this.h = height;
    this.zoom = this.minZoom;
    this.ox = (WIDTH - width * this.scale) / 2;
    this.oy = (HEIGHT - height * this.scale) / 2;
    this.changed();
  }

  /** 'fill' crops to fill the screen; 'fit' allows zooming out to show the whole picture. */
  setMode(mode) {
    this.mode = mode;
    if (!this.w) return;
    if (mode === 'fit') this.setMedia(this.w, this.h);
    else this.setZoom(Math.max(1, this.zoom));
  }

  /** How the picture looks inside the screen box: CSS filter, background colour, smoothing. */
  setLook(look) {
    this.look = { ...this.look, ...look };
    this.draw();
  }

  /** Show another frame; the previous one is released. */
  setFrame(frame) {
    const old = this.frame;
    this.frame = frame;
    if (old && old !== frame) old.release();
    this.draw();
  }

  clear() {
    this.setFrame(null);
    this.w = this.h = 0;
    this.draw();
  }

  /** Zoom to `z` (1–MAX_ZOOM), keeping the screen point (px, py) still; default: the centre. */
  setZoom(z, px = WIDTH / 2, py = HEIGHT / 2) {
    if (!this.w) return;
    const s0 = this.scale;
    this.zoom = Math.min(MAX_ZOOM, Math.max(this.minZoom, z));
    const s1 = this.scale;
    this.ox = px - ((px - this.ox) * s1) / s0;
    this.oy = py - ((py - this.oy) * s1) / s0;
    this.changed();
  }

  center() {
    if (!this.w) return;
    this.ox = (WIDTH - this.w * this.scale) / 2;
    this.oy = (HEIGHT - this.h * this.scale) / 2;
    this.changed();
  }

  pan(dx, dy) {
    this.ox += dx;
    this.oy += dy;
    this.changed();
  }

  changed() {
    // Keep the screen covered; a picture smaller than the screen in one direction is centred.
    const s = this.scale;
    const fit = (o, size, screen) => (size <= screen ? (screen - size) / 2 : Math.min(0, Math.max(screen - size, o)));
    this.ox = fit(this.ox, this.w * s, WIDTH);
    this.oy = fit(this.oy, this.h * s, HEIGHT);
    this.draw();
    this.onChange();
  }

  // ------------------------------------------------------------- drawing

  resize() {
    const r = this.canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(r.width * dpr);
    this.canvas.height = Math.round(r.height * dpr);
    this.draw();
  }

  /** Editor pixels per screen pixel, and where the screen frame sits. */
  layout() {
    const { width, height } = this.canvas;
    const k = Math.min((width * VIEW) / WIDTH, (height * VIEW) / HEIGHT);
    return { k, x0: (width - WIDTH * k) / 2, y0: (height - HEIGHT * k) / 2 };
  }

  draw() {
    const { ctx, canvas } = this;
    const { k, x0, y0 } = this.layout();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const fw = WIDTH * k, fh = HEIGHT * k;

    if (this.frame && this.w) {
      const s = this.scale * k;
      const ix = x0 + this.ox * k, iy = y0 + this.oy * k;
      ctx.imageSmoothingEnabled = this.look.smooth;
      ctx.imageSmoothingQuality = 'high';
      ctx.globalAlpha = 0.3;
      ctx.drawImage(this.frame.source, ix, iy, this.w * s, this.h * s);
      ctx.globalAlpha = 1;
      ctx.save();
      ctx.beginPath();
      ctx.rect(x0, y0, fw, fh);
      ctx.clip();
      ctx.fillStyle = this.look.background;
      ctx.fillRect(x0, y0, fw, fh);
      ctx.filter = this.look.filter;
      ctx.drawImage(this.frame.source, ix, iy, this.w * s, this.h * s);
      ctx.filter = 'none';
      ctx.restore();
    } else {
      ctx.fillStyle = 'rgb(127 127 127 / .12)';
      ctx.fillRect(x0, y0, fw, fh);
    }

    // Frame and size label
    const dpr = window.devicePixelRatio || 1;
    ctx.lineWidth = 2 * dpr;
    ctx.strokeStyle = '#8f92ff';
    ctx.strokeRect(x0 - ctx.lineWidth / 2, y0 - ctx.lineWidth / 2, fw + ctx.lineWidth, fh + ctx.lineWidth);
    const label = `Keyboard screen · ${WIDTH} × ${HEIGHT}`;
    ctx.font = `600 ${12 * dpr}px system-ui, sans-serif`;
    const pad = 6 * dpr;
    const tw = ctx.measureText(label).width + pad * 2;
    const th = 20 * dpr;
    ctx.fillStyle = '#8f92ff';
    ctx.fillRect(x0 - ctx.lineWidth, y0 - th - ctx.lineWidth, tw, th);
    ctx.fillStyle = '#0e0f1a';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x0 - ctx.lineWidth + pad, y0 - th / 2 - ctx.lineWidth);
  }

  // ------------------------------------------------------------- input

  toScreen(e) {
    const r = this.canvas.getBoundingClientRect();
    const dpr = this.canvas.width / r.width;
    const { k, x0, y0 } = this.layout();
    return { x: ((e.clientX - r.left) * dpr - x0) / k, y: ((e.clientY - r.top) * dpr - y0) / k };
  }

  down(e) {
    if (!this.w || e.button !== 0) return;
    e.preventDefault(); // no text selection while dragging
    this.canvas.focus({ preventScroll: true });
    this.canvas.setPointerCapture(e.pointerId);
    this.drag = { id: e.pointerId, ...this.toScreen(e) };
    this.canvas.dataset.dragging = '';
  }

  move(e) {
    if (!this.drag || e.pointerId !== this.drag.id) return;
    const p = this.toScreen(e);
    this.pan(p.x - this.drag.x, p.y - this.drag.y);
    this.drag.x = p.x;
    this.drag.y = p.y;
  }

  up(e) {
    if (!this.drag || e.pointerId !== this.drag.id) return;
    this.drag = null;
    delete this.canvas.dataset.dragging;
  }

  wheel(e) {
    if (!this.w) return;
    e.preventDefault();
    const p = this.toScreen(e);
    this.setZoom(this.zoom * Math.exp(-e.deltaY * 0.0015), p.x, p.y);
  }

  key(e) {
    if (!this.w) return;
    const step = e.shiftKey ? 20 : 4;
    const moves = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    if (moves[e.key]) this.pan(...moves[e.key]);
    else if (e.key === '+' || e.key === '=') this.setZoom(this.zoom * 1.1);
    else if (e.key === '-' || e.key === '_') this.setZoom(this.zoom / 1.1);
    else if (e.key === '0') this.setMedia(this.w, this.h);
    else return;
    e.preventDefault();
  }
}

/**
 * Draw one frame onto a 128 × 128 context with the given crop.
 * @param {{filter?: string, background?: string, smooth?: boolean}} [look]
 */
export function drawCropped(ctx, source, { s, ox, oy }, w, h, look = {}) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.filter = 'none';
  ctx.fillStyle = look.background ?? '#000';
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.imageSmoothingEnabled = look.smooth ?? true;
  ctx.imageSmoothingQuality = 'high';
  ctx.filter = look.filter ?? 'none';
  ctx.drawImage(source, ox, oy, w * s, h * s);
  ctx.filter = 'none';
}

/** Size of a w × h picture after turning it by `rotate` degrees (a multiple of 90). */
export const turnedSize = (w, h, rotate) => (rotate % 180 ? [h, w] : [w, h]);

/**
 * Draw `source` (w × h) into `canvas`, turned clockwise by `rotate` degrees and mirrored as asked.
 * The canvas is resized to fit. Returns the canvas.
 */
export function orientInto(canvas, source, w, h, { rotate = 0, flipH = false, flipV = false }) {
  const [cw, ch] = turnedSize(w, h, rotate);
  if (canvas.width !== cw) canvas.width = cw;
  if (canvas.height !== ch) canvas.height = ch;
  const c = canvas.getContext('2d');
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.clearRect(0, 0, cw, ch);
  c.translate(cw / 2, ch / 2);
  c.scale(flipH ? -1 : 1, flipV ? -1 : 1);
  c.rotate((rotate * Math.PI) / 180);
  c.drawImage(source, -w / 2, -h / 2, w, h);
  return canvas;
}

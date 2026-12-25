// The Screen page (#/screen): choose a GIF, crop it to 128 × 128, adjust its look and timing,
// upload. The page can be used without a keyboard to prepare a GIF; uploading needs a keyboard
// whose identity checks passed.
//
// Every option here only changes the pixels and frame times that are prepared in the browser.
// The upload itself (protocol.js uploadScreen) and its checks are the same whatever is chosen.

import { log } from './log.js?v=2026.12.25-1';
import { openMedia, MediaError, timingTest } from './media.js?v=2026.12.25-1';
import { Cropper, drawCropped, orientInto, turnedSize, MAX_ZOOM } from './cropper.js?v=2026.12.25-1';
import {
  WIDTH, HEIGHT, MAX_FRAMES, MIN_MS, MAX_MS, PAGE_SIZE, pagesFor, pickFrames, sequence, shownMs, quantize, dither, buildBuffer,
  framesFromBuffer, repeatPlan,
} from './screen.js?v=2026.12.25-1';
import { addSent, listGifs, getBuffer, getSource, deleteGif } from './gif-history.js?v=2026.12.25-1';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
/** Rough guess before the first upload measures it: about 145 ms per 4096-byte page. */
const GUESS_MS_PER_PAGE = 145;
const SPEEDS = [0.25, 1 / 3, 0.5, 2 / 3, 0.75, 1, 1.25, 1.5, 2, 3, 4];
const SPEED_TEXT = ['¼×', '⅓×', '½×', '⅔×', '¾×', '1× (as in the GIF)', '1¼×', '1½×', '2×', '3×', '4×'];

const LOOK_DEFAULTS = { rotate: 0, flipH: false, flipV: false, fit: 'fill', background: '#000000', brightness: 100, contrast: 100, saturation: 100, sharp: false, dither: false };
const TIMING_DEFAULTS = { direction: 'forward', timing: 'gif', speed: 5, fixedMs: 100, trim: 'spread', stamp: false };

let ctx; // { context(), setBusy(on, what), onUploaded(result), onHistory(list, currentId) } from app.js
let media = null;
let source = null; // how the loaded picture can be opened again: {kind: 'file', blob, name} | {kind: 'timing-test'} | {kind: 'sent'}
let cropper;
let opts = { ...LOOK_DEFAULTS, ...TIMING_DEFAULTS, from: 0, to: 0 };
let selection = []; // [{ index, ms }] source frames that will be sent, with their time
let copies = []; // how many times each frame in `selection` is sent (see repeatPlan)
let playToken = 0;
let playing = !reducedMotion.matches;
let uploading = false;
let measuredMsPerPage = 0;
let history = []; // remembered GIFs (gif-history.js), most recently sent first
const CURRENT_KEY = 'f75max.screenId'; // the remembered GIF last sent to the keyboard

const work = document.createElement('canvas'); // 128 × 128 scratch canvas
work.width = WIDTH;
work.height = HEIGHT;
const workCtx = work.getContext('2d', { willReadFrequently: true });
const turned = document.createElement('canvas'); // the current frame, turned and mirrored

export function initScreenView(hooks) {
  ctx = hooks;
  cropper = new Cropper($('#crop-canvas'), { onChange: onCropChange });

  const input = $('#file-input');
  input.addEventListener('change', () => { if (input.files[0]) loadFile(input.files[0]); input.value = ''; });
  const drop = $('#drop');
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.dataset.over = ''; });
  drop.addEventListener('dragleave', () => { delete drop.dataset.over; });
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    delete drop.dataset.over;
    const file = e.dataTransfer.files[0];
    if (file) loadFile(file);
  });
  setupHistory();
  $('#btn-timing-test').addEventListener('click', () => loadFile({ name: 'Timing test' }, timingTest()));

  // Crop
  $('#zoom').max = String(MAX_ZOOM);
  $('#zoom').addEventListener('input', (e) => cropper.setZoom(Number(e.target.value)));
  $('#btn-center').addEventListener('click', () => cropper.center());
  $('#btn-play').addEventListener('click', () => { playing = !playing; restartPlayback(); });
  $('#btn-rotate-left').addEventListener('click', () => setOrientation({ rotate: (opts.rotate + 270) % 360 }));
  $('#btn-rotate-right').addEventListener('click', () => setOrientation({ rotate: (opts.rotate + 90) % 360 }));
  $('#btn-flip-h').addEventListener('click', () => setOrientation({ flipH: !opts.flipH }));
  $('#btn-flip-v').addEventListener('click', () => setOrientation({ flipV: !opts.flipV }));
  for (const r of $$('input[name="fit"]')) r.addEventListener('change', () => { opts.fit = r.value; cropper.setMode(opts.fit); syncControls(); });
  $('#background').addEventListener('input', (e) => { opts.background = e.target.value; applyLook(); });

  // Look
  for (const id of ['brightness', 'contrast', 'saturation']) {
    $(`#${id}`).addEventListener('input', (e) => { opts[id] = Number(e.target.value); applyLook(); });
  }
  $('#sharp').addEventListener('change', (e) => { opts.sharp = e.target.checked; applyLook(); });
  $('#dither').addEventListener('change', (e) => { opts.dither = e.target.checked; applyLook(); });
  $('#btn-reset-look').addEventListener('click', resetLook);

  // Frames and timing
  $('#from').addEventListener('input', (e) => { opts.from = Number(e.target.value) - 1; if (opts.to < opts.from) opts.to = opts.from; recompute(); });
  $('#to').addEventListener('input', (e) => { opts.to = Number(e.target.value) - 1; if (opts.from > opts.to) opts.from = opts.to; recompute(); });
  for (const name of ['direction', 'timing', 'trim']) {
    for (const r of $$(`input[name="${name}"]`)) r.addEventListener('change', () => { opts[name] = r.value; recompute(); });
  }
  $('#speed').addEventListener('input', (e) => { opts.speed = Number(e.target.value); recompute(); });
  $('#fixed-ms').addEventListener('input', (e) => { opts.fixedMs = Number(e.target.value); recompute(); });
  $('#stamp').addEventListener('change', (e) => { opts.stamp = e.target.checked; renderPreview(); });
  $('#btn-reset-timing').addEventListener('click', () => {
    Object.assign(opts, TIMING_DEFAULTS, { from: 0, to: media ? media.durations.length - 1 : 0 });
    recompute();
  });

  $('#btn-upload').addEventListener('click', upload);
  window.addEventListener('beforeunload', (e) => { if (uploading) e.preventDefault(); });
  syncControls();
  update();
}

/** Load the remembered GIFs. */
export async function loadHistory() {
  await refreshHistory();
}

/** Called by app.js whenever the keyboard's state changes. */
export function update() {
  if (!ctx) return;
  const c = ctx.context();
  const btn = $('#btn-upload');
  const reason = !media ? 'Choose a GIF first.' : uploading ? '' : c.reason;
  btn.disabled = uploading || !media || !c.ready;
  btn.hidden = uploading;
  $('#upload-blocked').textContent = reason;
  $('#upload-blocked').hidden = !reason;
  for (const el of $$('#view-screen input, #view-screen select, #view-screen .step button:not(#btn-upload):not(#btn-play)')) el.disabled = uploading;
  $('#drop').toggleAttribute('data-disabled', uploading);
  updateHistoryControls();
}

// ------------------------------------------------------------------ loading

/**
 * Load a file, or (with `made`) a picture made by the page: the timing test, or a saved GIF as it
 * was sent. `restore` puts back the settings a saved GIF was sent with: {opts, crop, editing}.
 */
async function loadFile(file, made = null, restore = null) {
  if (uploading) return;
  $('#edit-note').hidden = true;
  stopPlayback();
  cropper.clear();
  media?.close();
  media = null;
  $('#screen-work').hidden = true;
  setStatus('');
  const status = $('#file-status');
  status.textContent = `Reading ${file.name}…`;
  update();
  try {
    media = made ?? await openMedia(file, (done, total) => {
      if (total > 1 && (done % 10 === 0 || done === total)) status.textContent = `Reading ${file.name}… frame ${done} of ${total}`;
    });
  } catch (err) {
    status.textContent = err instanceof MediaError ? err.message : `This file couldn’t be opened: ${err.message}`;
    log('WARN', `screen: could not open "${file.name}": ${err.message}`);
    update();
    return;
  }
  const n = media.durations.length;
  status.textContent = '';
  $('#file-name').textContent = file.name;
  $('#file-meta').textContent = made?.type === 'test' ? `${n} numbered frames, ${media.durations[0]} ms each`
    : made?.type === 'sent' ? `${WIDTH} × ${HEIGHT} · ${n === 1 ? 'still picture' : `${n} frames`}, as it was sent`
    : `${media.width} × ${media.height} pixels · ${n === 1 ? 'still picture' : `${n} frames`}`;
  $('#timing-test-help').hidden = made?.type !== 'test';
  source = made?.type === 'test' ? { kind: 'timing-test', name: file.name }
    : made?.type === 'sent' ? { kind: 'sent', name: file.name }
    : { kind: 'file', blob: file, name: file.name };
  log('INFO', `screen: opened "${file.name}" (${media.type}, ${media.width}×${media.height}, ${n} frame(s), ${(sum(media.durations) / 1000).toFixed(2)} s)`);
  $('#screen-work').hidden = false;
  // A new picture starts upright, uncropped and with all its frames; look and speed choices stay.
  Object.assign(opts, { rotate: 0, flipH: false, flipV: false, from: 0, to: n - 1 });
  if (restore?.opts) {
    Object.assign(opts, restore.opts);
    opts.from = Math.min(Math.max(0, opts.from), n - 1);
    opts.to = Math.min(Math.max(opts.from, opts.to), n - 1);
  }
  cropper.setMode(opts.fit);
  cropper.setMedia(...turnedSize(media.width, media.height, opts.rotate));
  if (restore?.crop) cropper.restore(restore.crop);
  applyLook(false);
  recompute();
  update();
  if (restore?.editing) {
    $('#edit-note').hidden = false;
    $('#edit-note').textContent = made?.type === 'sent'
      ? `Editing “${restore.editing}” as it was sent. Its original file wasn’t kept, so the crop starts from the 128 × 128 picture. Upload to send the changed version; the earlier one stays in Your GIFs.`
      : `Editing “${restore.editing}” with the settings it was sent with. Upload to send the changed version; the earlier one stays in Your GIFs.`;
  }
}

/** Open a GIF from Your GIFs in the editor, with the original file and settings when they were kept. */
export async function editSaved(id) {
  if (uploading) return;
  const entry = history.find((e) => e.id === id) ?? (await listGifs().catch(() => [])).find((e) => e.id === id);
  if (!entry) return;
  setHistoryStatus('');
  const src = await getSource(id).catch(() => undefined);
  const restore = { opts: src?.opts, crop: src?.crop, editing: entry.name };
  log('INFO', `screen: editing saved GIF "${entry.name}" (${src?.kind ?? 'no original kept'})`);
  if (src?.kind === 'file' && src.blob instanceof Blob) {
    await loadFile(new File([src.blob], src.name, { type: src.blob.type }), null, restore);
  } else if (src?.kind === 'timing-test') {
    await loadFile({ name: src.name || 'Timing test' }, timingTest(), restore);
  } else {
    const buffer = await getBuffer(id).catch(() => undefined);
    if (!buffer) {
      setHistoryStatus('bad', 'This GIF’s data is missing from the browser, so it can’t be opened.');
      return;
    }
    // Its frames already have their crop, look and timing, so start from neutral settings (1×).
    await loadFile({ name: entry.name }, sentMedia(entry.name, framesFromBuffer(buffer)), { ...restore, opts: { ...LOOK_DEFAULTS, ...TIMING_DEFAULTS } });
  }
  if (media) {
    $('#h-crop').scrollIntoView({ block: 'start', behavior: reducedMotion.matches ? 'instant' : 'smooth' });
    $('#h-crop').focus({ preventScroll: true });
  }
}

/** A saved GIF's sent frames as a picture the editor can open. */
function sentMedia(name, frames) {
  const canvases = frames.map((f) => {
    const c = document.createElement('canvas');
    c.width = WIDTH;
    c.height = HEIGHT;
    c.getContext('2d').putImageData(f.image, 0, 0);
    return c;
  });
  return {
    name, type: 'sent', width: WIDTH, height: HEIGHT, durations: frames.map((f) => f.ms),
    async frame(i) { return { source: canvases[i], release() {} }; },
    close() {},
  };
}

// ------------------------------------------------------------------ look

/** The canvas filter for brightness, contrast and colour. */
const filterText = () => (opts.brightness === 100 && opts.contrast === 100 && opts.saturation === 100 ? 'none'
  : `brightness(${opts.brightness}%) contrast(${opts.contrast}%) saturate(${opts.saturation}%)`);
const look = () => ({ filter: filterText(), background: opts.background, smooth: !opts.sharp });

function applyLook(redraw = true) {
  cropper.setLook(look());
  syncControls();
  if (redraw) renderPreview();
}

function setOrientation(change) {
  Object.assign(opts, change);
  if (!media) return syncControls();
  const [w, h] = turnedSize(media.width, media.height, opts.rotate);
  cropper.setMedia(w, h);
  syncControls();
  restartPlayback();
}

function resetLook() {
  Object.assign(opts, LOOK_DEFAULTS);
  cropper.setMode(opts.fit);
  if (media) setOrientation({});
  applyLook();
}

/** Put every control in step with `opts`. */
function syncControls() {
  const pressed = (id, on) => $(id).setAttribute('aria-pressed', String(on));
  pressed('#btn-flip-h', opts.flipH);
  pressed('#btn-flip-v', opts.flipV);
  for (const name of ['fit', 'direction', 'timing', 'trim']) {
    for (const r of $$(`input[name="${name}"]`)) r.checked = r.value === opts[name];
  }
  $('#bg-row').hidden = opts.fit !== 'fit';
  $('#background').value = opts.background;
  for (const id of ['brightness', 'contrast', 'saturation']) setSlider(id, opts[id], `${opts[id]}%`);
  $('#sharp').checked = opts.sharp;
  $('#dither').checked = opts.dither;
  $('#stamp').checked = opts.stamp;
  setSlider('speed', opts.speed, SPEED_TEXT[opts.speed]);
  setSlider('fixed-ms', opts.fixedMs, `${opts.fixedMs} ms · ${(1000 / opts.fixedMs).toFixed(opts.fixedMs > 100 ? 1 : 0)} frames a second`, 'fixed-out');
  $('#speed-row').hidden = opts.timing !== 'gif';
  $('#fixed-row').hidden = opts.timing !== 'fixed';
  if (media) {
    const n = media.durations.length;
    for (const [id, v] of [['from', opts.from], ['to', opts.to]]) {
      $(`#${id}`).max = String(n);
      setSlider(id, v + 1, `frame ${v + 1} of ${n}`, `${id}-out`, String(v + 1));
    }
  }
  $('#zoom').min = String(cropper.minZoom);
  $('#zoom').value = String(cropper.zoom);
}

/** Set a slider, its visible value and the value read out by screen readers. */
function setSlider(id, value, spoken, outId = `${id}-out`, shown = spoken) {
  const input = $(`#${id}`);
  input.value = String(value);
  input.setAttribute('aria-valuetext', spoken);
  $(`#${outId}`).textContent = shown;
}

// ------------------------------------------------------------------ frames and timing

function recompute() {
  if (!media) return syncControls();
  const n = media.durations.length;
  const still = n === 1;
  const seq = sequence(media.durations, { from: opts.from, to: opts.to, direction: opts.direction });
  const picked = pickFrames(seq.map((f) => f.ms), opts.trim);
  const speed = SPEEDS[opts.speed];
  selection = picked.map((f) => ({ index: seq[f.index].src, ms: opts.timing === 'fixed' ? opts.fixedMs : f.ms / speed }));

  copies = still ? [1] : repeatPlan(selection.map((f) => f.ms));
  const sent = sum(copies);
  const loop = sum(selection.map((f, i) => shownMs(f.ms / copies[i]) * copies[i])); // as sent, copies included
  const pages = pagesFor(sent);
  const facts = [
    ['Frames', still ? 'One still picture'
      : seq.length > MAX_FRAMES ? `${selection.length} of ${seq.length} (the keyboard’s limit is ${MAX_FRAMES})`
      : seq.length === n ? String(n) : `${seq.length} (of ${n} in the file)`],
  ];
  if (!still) facts.push(['One loop', `${(loop / 1000).toFixed(1)} seconds`]);
  if (!still && sent > selection.length) facts.push(['Sent as', `${sent} frames (frames longer than ${MAX_MS / 1000} s are sent more than once)`]);
  facts.push(['To send', `${fmt(pages)} blocks (${(pages * PAGE_SIZE / 1048576).toFixed(1)} MB)`]);
  kv($('#gif-facts'), facts);

  $('#anim-controls').hidden = still;
  $('#btn-play').hidden = still;
  $('#trim').hidden = still || seq.length <= MAX_FRAMES;
  $('#trim-count').textContent = String(seq.length);

  const notes = [];
  if (!still && selection.some((f) => f.ms < MIN_MS)) notes.push(`Some frames are quicker than the keyboard’s shortest frame time (${MIN_MS} ms), so they’ll play a little slower.`);
  if (!still && selection.some((f, i) => f.ms / copies[i] > MAX_MS + 1)) notes.push(`Some frames are longer than the keyboard can show them (it holds at most ${MAX_FRAMES} frames of ${MAX_MS / 1000} s), so they’ll be shorter.`);
  $('#timing-note').textContent = notes.join(' ');

  const minutes = (pages * (measuredMsPerPage || GUESS_MS_PER_PAGE)) / 60000;
  $('#upload-summary').textContent = `Sends ${fmt(pages)} blocks to the keyboard. ${minutes < 1 ? 'Takes under a minute' : `Takes about ${Math.ceil(minutes)} minute${Math.ceil(minutes) > 1 ? 's' : ''}`}${measuredMsPerPage ? '' : ' (estimate)'}; keep the cable plugged in until it finishes.`;
  syncControls();
  restartPlayback();
}

// ------------------------------------------------------------------ frames and preview

/** Decode frame `index` and turn/mirror it as chosen, into `canvas`. */
async function preparedFrame(index, canvas) {
  const f = await media.frame(index);
  orientInto(canvas, f.source, media.width, media.height, opts);
  f.release();
  return canvas;
}

/** The final 128 × 128 pixels for a prepared frame, as the keyboard gets them (before RGB565). */
function finalPixels(source, mark = null) {
  drawCropped(workCtx, source, cropper.crop, cropper.w, cropper.h, look());
  if (opts.stamp && mark) drawStamp(workCtx, mark);
  const img = workCtx.getImageData(0, 0, WIDTH, HEIGHT);
  if (opts.dither) dither(img.data);
  return img;
}

/**
 * A test aid: print the frame number and how long the keyboard should show it in the corner, so
 * you can watch whether the keyboard shows every frame, and for how long.
 */
function drawStamp(g, { n, total, ms }) {
  const big = `${n}/${total}`;
  const small = `${(ms / 1000).toFixed(2)} s`;
  g.save();
  g.font = 'bold 17px system-ui, sans-serif';
  const w = Math.max(g.measureText(big).width, 38) + 8;
  g.fillStyle = '#000';
  g.fillRect(0, 0, w, 35);
  g.fillStyle = '#fff';
  g.textBaseline = 'top';
  g.fillText(big, 4, 2);
  g.font = 'bold 11px system-ui, sans-serif';
  g.fillStyle = '#ffd54a';
  g.fillText(small, 4, 21);
  g.restore();
}

/** How long the keyboard shows chosen frame `k`, all its copies together. */
const heldMs = (k) => shownMs(selection[k].ms / copies[k]) * copies[k];

let previewMark = null; // which frame the preview is showing, for the frame numbers

function stopPlayback() {
  playToken++;
}

function restartPlayback() {
  stopPlayback();
  $('#btn-play').textContent = playing ? 'Pause' : 'Play';
  $('#btn-play').setAttribute('aria-pressed', String(!playing));
  if (!media || uploading) return;
  play(playToken);
}

async function play(token) {
  let k = 0;
  do {
    const f = selection[k];
    if (!f) return;
    try {
      await preparedFrame(f.index, turned);
    } catch (err) {
      // Loading another picture closes this one's decoder, which cancels a frame being decoded.
      if (token !== playToken) return;
      log('WARN', `screen: preview frame ${f.index + 1} couldn’t be drawn: ${err.message}`);
      return;
    }
    if (token !== playToken) return;
    cropper.setFrame({ source: turned, release() {} });
    previewMark = { n: k + 1, total: selection.length, ms: heldMs(k) };
    renderPreview();
    if (!playing || selection.length === 1) return;
    await sleep(heldMs(k));
    k = (k + 1) % selection.length;
  } while (token === playToken);
}

function onCropChange() {
  $('#zoom').min = String(cropper.minZoom);
  $('#zoom').value = String(cropper.zoom);
  renderPreview();
}

/** The preview shows exactly the 128 × 128 pixels, in the 16-bit colour the screen uses. */
function renderPreview() {
  if (!cropper.frame || !media) return;
  const img = finalPixels(cropper.frame.source, previewMark);
  quantize(img.data);
  $('#preview-canvas').getContext('2d').putImageData(img, 0, 0);
}

// ------------------------------------------------------------------ upload

async function upload() {
  const c = ctx.context();
  if (!media || uploading || !c.ready) return;
  const total = sum(copies);
  const pages = pagesFor(total);
  if (!(await confirmUpload(total, pages))) {
    log('INFO', 'screen: upload cancelled at the confirmation');
    return;
  }
  uploading = true;
  stopPlayback();
  ctx.setBusy(true, 'upload');
  update();
  setStatus('');
  const bar = $('#upload-bar');
  const label = $('#upload-label');
  $('#upload-progress').hidden = false;
  bar.value = 0;

  const name = $('#file-name').textContent;
  const scratch = document.createElement('canvas');
  try {
    // 1. Draw every chosen frame at 128 × 128 with the crop and look.
    const frames = [];
    for (let i = 0; i < selection.length; i++) {
      label.textContent = `Preparing frame ${i + 1} of ${selection.length}…`;
      const mark = { n: i + 1, total: selection.length, ms: heldMs(i) };
      const img = finalPixels(await preparedFrame(selection[i].index, scratch), mark);
      // Each copy keeps its share of the time, so together they last as long as chosen.
      const r = copies[i] || 1;
      const rgba = img.data.slice();
      for (let c = 0; c < r; c++) frames.push({ rgba, ms: selection[i].ms / r });
      bar.value = (i + 1) / selection.length * 0.05;
    }
    const buffer = buildBuffer(frames);
    const cr = cropper.crop;
    log('INFO', `screen: built ${frames.length} frame(s) from "${name}", ${buffer.length / PAGE_SIZE} pages; crop scale ${cr.s.toFixed(3)} at (${cr.ox.toFixed(1)}, ${cr.oy.toFixed(1)}); options ${describeOptions()}`);

    // 2. Send it.
    const made = source?.kind === 'file' || source?.kind === 'timing-test'
      ? { ...source, opts: { ...opts }, crop: cropper.state } : null; // to edit it again later
    const kept = await sendBuffer(buffer, name, bar, label, 0.05, made);
    setStatus('ok', `Uploaded. The keyboard now saves it: its screen shows a progress bar, then your GIF plays. If it doesn’t appear, press Fn and the knob together, then turn the knob until your picture shows. Press Fn and the knob again to get the volume back.${kept ? ' It’s also in Your GIFs at the top of this page, to switch back to later.' : ''}`);
  } catch (err) {
    log('ERROR', `screen upload failed: ${err.message}`);
    setStatus('bad', failureText(err), true);
  } finally {
    uploading = false;
    $('#upload-progress').hidden = true;
    ctx.setBusy(false);
    recompute();
    update();
  }
}

const failureText = (err) => `${err.busy ? 'The keyboard said it was busy. Wait a few seconds and try again. ' : ''}The upload didn’t finish (${err.message}). Nothing else on the keyboard was changed. If the screen looks wrong or the keyboard stops responding, unplug it, plug it back in, and upload again.`;

/**
 * Send a built buffer (uploadScreen checks it first), then remember it in Your GIFs and tell the
 * home page. Returns whether the browser kept a copy. Throws if the upload fails.
 */
async function sendBuffer(buffer, name, bar, label, base, made = null) {
  const live = ctx.context();
  if (!live.ready) throw new Error(live.reason || 'the keyboard is no longer ready');
  const t0 = performance.now();
  const result = await live.kb.uploadScreen(live.lcd, buffer, (sent, total) => {
    bar.value = base + (sent / total) * (1 - base);
    const rate = (performance.now() - t0) / sent;
    const left = Math.max(0, Math.round(((total - sent) * rate) / 1000));
    label.textContent = `Uploading… ${fmt(sent)} of ${fmt(total)} blocks · ${left > 59 ? `about ${Math.ceil(left / 60)} min` : `${left} s`} left`;
  });
  measuredMsPerPage = (performance.now() - t0) / result.pages;
  log('INFO', `screen: upload took ${((performance.now() - t0) / 1000).toFixed(1)} s (${measuredMsPerPage.toFixed(0)} ms per page)`);

  const sentAt = Date.now();
  let id = null;
  try {
    id = (await addSent({ name, buffer, sentAt, source: made })).id;
    setCurrent(id);
  } catch (err) {
    log('WARN', `screen: couldn’t keep a copy in this browser (${err.message}); the upload itself worked`);
  }
  ctx.onUploaded({ id, name, sentAt, frames: framesFromBuffer(buffer) });
  await refreshHistory();
  return !!id;
}

// ------------------------------------------------------------------ Your GIFs

function currentId() {
  try { return localStorage.getItem(CURRENT_KEY); } catch { return null; }
}
function setCurrent(id) {
  try { localStorage.setItem(CURRENT_KEY, id); } catch { /* storage blocked */ }
}

async function refreshHistory() {
  try {
    history = await listGifs();
  } catch (err) {
    log('WARN', `screen: couldn’t read Your GIFs: ${err.message}`);
    history = [];
  }
  renderHistory();
  ctx.onHistory(history, currentId());
}

let previewToken = 0;
let previewItem = null;

function renderHistory() {
  stopItemPreview();
  const cur = currentId();
  $('#history-card').hidden = !history.length;
  $('#history-list').replaceChildren(...history.map((e) => {
    const li = document.createElement('li');
    li.className = 'gif-item';
    li.dataset.id = e.id;
    const thumb = document.createElement('canvas');
    thumb.width = WIDTH;
    thumb.height = HEIGHT;
    thumb.className = 'gif-thumb';
    thumb.setAttribute('aria-hidden', 'true');
    thumb.dataset.act = 'edit';
    thumb.title = 'Edit this GIF';
    thumb.getContext('2d').putImageData(e.thumb, 0, 0);
    const info = document.createElement('div');
    info.className = 'gif-info';
    const name = document.createElement('strong');
    name.textContent = e.name;
    const meta = document.createElement('span');
    meta.className = 'hint';
    meta.textContent = `${e.frames === 1 ? 'Still picture' : `${e.frames} frames · ${(e.ms / 1000).toFixed(1)} s`} · sent ${when(e.sentAt)}`;
    info.append(name, meta);
    if (e.id === cur) {
      const tag = document.createElement('span');
      tag.className = 'tag on-keyboard';
      tag.textContent = 'On the keyboard';
      info.append(tag);
    }
    const actions = document.createElement('div');
    actions.className = 'gif-actions';
    const send = document.createElement('button');
    send.type = 'button';
    if (e.id !== cur) send.className = 'primary';
    send.dataset.act = 'send';
    send.textContent = e.id === cur ? 'Send again' : 'Send to keyboard';
    send.setAttribute('aria-label', `${send.textContent}: ${e.name}`);
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'ghost';
    del.dataset.act = 'delete';
    del.textContent = 'Delete';
    del.setAttribute('aria-label', `Delete ${e.name} from this browser`);
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.dataset.act = 'edit';
    edit.textContent = 'Edit';
    edit.setAttribute('aria-label', `Edit ${e.name}: crop, speed and look`);
    actions.append(send, edit, del);
    li.append(thumb, info, actions);
    return li;
  }));
  const bytes = history.reduce((n, e) => n + e.bytes, 0);
  $('#history-usage').textContent = history.length
    ? `${history.length} GIF${history.length === 1 ? '' : 's'} · ${(bytes / 1048576).toFixed(1)} MB kept in this browser. Clearing this site’s data in the browser removes them.`
    : '';
  updateHistoryControls();
}

function updateHistoryControls() {
  if (!ctx) return;
  const c = ctx.context();
  for (const b of $$('#history-list button[data-act="send"]')) b.disabled = uploading || !c.ready;
  for (const b of $$('#history-list button[data-act="delete"], #history-list button[data-act="edit"]')) b.disabled = uploading;
  const reason = uploading ? '' : c.reason;
  $('#history-blocked').textContent = reason;
  $('#history-blocked').hidden = !reason || !history.length;
}

function when(t) {
  const d = new Date(t);
  return d.toDateString() === new Date().toDateString()
    ? `today at ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
    : `on ${d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}`;
}

function setupHistory() {
  const list = $('#history-list');
  list.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || b.disabled) return;
    const id = b.closest('li').dataset.id;
    if (b.dataset.act === 'edit') editSaved(id);
    else if (b.dataset.act === 'send') sendSaved(id);
    else if (b.dataset.act === 'delete') removeSaved(b, id);
  });
  // Play a GIF while it's pointed at or focused (not when the system asks for reduced motion).
  list.addEventListener('pointerover', (e) => { const li = e.target.closest('li'); if (li) startItemPreview(li); });
  list.addEventListener('pointerleave', stopItemPreview);
  list.addEventListener('focusin', (e) => { const li = e.target.closest('li'); if (li) startItemPreview(li); });
  list.addEventListener('focusout', (e) => { if (!list.contains(e.relatedTarget)) stopItemPreview(); });
}

async function startItemPreview(li) {
  if (previewItem === li || reducedMotion.matches || uploading) return;
  stopItemPreview();
  previewItem = li;
  const token = ++previewToken;
  const buffer = await getBuffer(li.dataset.id).catch(() => undefined);
  if (!buffer || buffer[0] < 2 || token !== previewToken) return;
  const frames = framesFromBuffer(buffer);
  const g = li.querySelector('canvas').getContext('2d');
  for (let i = 0; token === previewToken; i = (i + 1) % frames.length) {
    g.putImageData(frames[i].image, 0, 0);
    await sleep(frames[i].ms);
  }
}

function stopItemPreview() {
  previewToken++;
  if (previewItem?.isConnected) {
    const e = history.find((x) => x.id === previewItem.dataset.id);
    if (e) previewItem.querySelector('canvas').getContext('2d').putImageData(e.thumb, 0, 0);
  }
  previewItem = null;
}

function setHistoryStatus(kind, text = '', details = false) {
  const el = $('#history-status');
  el.className = kind ? `notice ${kind}` : '';
  el.replaceChildren(text);
  if (details) {
    const a = document.createElement('a');
    a.href = '#/details';
    a.textContent = 'See the log';
    el.append(' ', a);
  }
}

async function sendSaved(id) {
  const c = ctx.context();
  const entry = history.find((e) => e.id === id);
  if (!entry || uploading || !c.ready) return;
  setHistoryStatus('');
  const buffer = await getBuffer(id).catch(() => undefined);
  if (!buffer) {
    setHistoryStatus('bad', 'This GIF’s data is missing from the browser, so it can’t be sent. Delete it and upload the file again.');
    return;
  }
  if (!(await confirmUpload(buffer[0], buffer.length / PAGE_SIZE))) {
    log('INFO', 'screen: sending a saved GIF cancelled at the confirmation');
    return;
  }
  uploading = true;
  stopItemPreview();
  stopPlayback();
  ctx.setBusy(true, 'upload');
  update();
  const bar = $('#history-bar');
  const label = $('#history-label');
  bar.value = 0;
  label.textContent = 'Starting…';
  $('#history-progress').hidden = false;
  log('INFO', `screen: sending saved GIF "${entry.name}" (${buffer[0]} frame(s), ${buffer.length / PAGE_SIZE} pages)`);
  try {
    await sendBuffer(buffer, entry.name, bar, label, 0);
    setHistoryStatus('ok', `Sent “${entry.name}”. The keyboard now saves it: its screen shows a progress bar, then it plays.`);
  } catch (err) {
    log('ERROR', `screen upload failed: ${err.message}`);
    setHistoryStatus('bad', failureText(err), true);
  } finally {
    uploading = false;
    $('#history-progress').hidden = true;
    ctx.setBusy(false);
    recompute();
    update();
  }
}

async function removeSaved(button, id) {
  if (uploading) return;
  // Two clicks, so one slip doesn't lose a GIF: the first asks, the second deletes.
  if (!('armed' in button.dataset)) {
    button.dataset.armed = '';
    button.textContent = 'Click again to delete';
    setTimeout(() => {
      if (button.isConnected) { delete button.dataset.armed; button.textContent = 'Delete'; }
    }, 5000);
    return;
  }
  const entry = history.find((e) => e.id === id);
  try {
    await deleteGif(id);
    log('INFO', `screen: deleted saved GIF "${entry?.name}" from this browser`);
    setHistoryStatus('');
  } catch (err) {
    setHistoryStatus('bad', `It couldn’t be deleted: ${err.message}`);
  }
  await refreshHistory();
  if (!$('#history-card').hidden) $('#h-history').focus(); // the button that had focus is gone
}

/** One line for the log, so a pasted log says how the picture was prepared. */
function describeOptions() {
  const o = opts;
  return [
    `frames ${o.from + 1}-${o.to + 1}`, o.direction, o.timing === 'fixed' ? `${o.fixedMs} ms each` : `speed ${SPEEDS[o.speed].toFixed(2)}x`,
    `trim ${o.trim}`, `turn ${o.rotate}`, o.flipH && 'mirror', o.flipV && 'flip', o.fit, o.fit === 'fit' && `bg ${o.background}`,
    `filter ${filterText()}`, o.sharp && 'sharp', o.dither && 'dither', o.stamp && 'frame numbers',
    copies.some((c) => c > 1) && `repeats ${copies.join('/')}`,
  ].filter(Boolean).join(', ');
}

/** Ask before replacing the screen picture. Resolves true only for the Upload button. */
function confirmUpload(frames, pages) {
  const dialog = $('#confirm-upload');
  $('#confirm-text').textContent = `This sends ${frames === 1 ? 'your picture' : `${frames} frames`} (${fmt(pages)} blocks) to the keyboard and replaces what its screen shows now. The factory animation can’t be saved first, so this page can’t put it back.`;
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => {
      const ok = dialog.returnValue === 'upload';
      dialog.returnValue = '';
      resolve(ok);
    }, { once: true });
  });
}

function setStatus(kind, text = '', details = false) {
  const el = $('#upload-status');
  el.className = kind ? `notice ${kind}` : ''; // stays in the page so screen readers hear each change
  el.replaceChildren(text);
  if (details) {
    const a = document.createElement('a');
    a.href = '#/details';
    a.textContent = 'See the log';
    el.append(' ', a);
  }
}

// ------------------------------------------------------------------ helpers

const sum = (a) => a.reduce((x, y) => x + y, 0);
const fmt = (n) => n.toLocaleString('en');

function kv(dl, rows) {
  dl.replaceChildren();
  for (const [k, v] of rows) {
    const dt = document.createElement('dt');
    dt.textContent = k;
    const dd = document.createElement('dd');
    dd.textContent = v;
    dl.append(dt, dd);
  }
}

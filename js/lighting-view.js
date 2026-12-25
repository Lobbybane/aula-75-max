// Lighting page (#/lighting): pick one of the keyboard's built-in effects, its colour, brightness,
// speed and direction, preview it, and apply it. Applying sends one lighting packet
// (F75Max.setLighting) and then reads the lighting back to check the keyboard stored it.

import { log, hex } from './log.js?v=2026.12.25-1';
import { OP } from './protocol.js?v=2026.12.25-1';
import { parseLighting } from './parse.js?v=2026.12.25-1';
import { renderKeyboard } from './keyboard.js?v=2026.12.25-1';
import { paintEffect } from './light-preview.js?v=2026.12.25-1';
import {
  EFFECT_INFO, GROUPS, FACTORY, MAX_LEVEL, buildLightPacket, sameLightPacket, settingFrom, sameSetting,
} from './lighting.js?v=2026.12.25-1';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

const PRESETS = [
  ['White', [255, 255, 255]], ['Red', [255, 0, 0]], ['Orange', [255, 110, 0]], ['Yellow', [255, 208, 0]],
  ['Green', [0, 255, 60]], ['Cyan', [0, 229, 255]], ['Blue', [0, 80, 255]], ['Purple', [140, 40, 255]], ['Pink', [255, 60, 172]],
];
const SPEED_WORDS = ['slowest', 'slow', 'medium-slow', 'medium', 'fast', 'fastest'];

let hooks = null;
let cfg = { ...FACTORY }; // what the controls show
let stored = null; // what the keyboard holds (from the last read), or null when unknown
let loadedFrom; // the lighting read the controls were last filled from
let edited = false;
let applying = false;
let visible = false;
let playing = !matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * @param {{context: () => object, setBusy: (on: boolean, what?: string) => void,
 *   onApplied: (section: object, ok: boolean, problem?: string) => void}} h
 */
export function initLightingView(h) {
  hooks = h;
  buildEffectList();
  buildPresets();
  renderKeyboard($('#kb-light'), () => ({}), { screenLabel: '' });

  $('#effect-list').addEventListener('change', (e) => {
    if (e.target.name === 'effect') change({ mode: Number(e.target.value) });
  });
  for (const r of $$('input[name="light-colours"]')) r.addEventListener('change', () => change({ rainbow: r.value === 'rainbow' }));
  $('#light-color').addEventListener('input', (e) => change({ color: fromHex(e.target.value), rainbow: false }));
  $('#light-brightness').addEventListener('input', (e) => change({ brightness: Number(e.target.value) }));
  $('#light-speed').addEventListener('input', (e) => change({ speed: Number(e.target.value) }));
  for (const r of $$('input[name="light-direction"]')) r.addEventListener('change', () => change({ direction: Number(r.value) }));
  $('#btn-light-undo').addEventListener('click', () => { cfg = stored ? { ...stored } : { ...FACTORY }; edited = false; clearStatus(); update(); });
  $('#btn-light-factory').addEventListener('click', () => change({ ...FACTORY }));
  $('#btn-apply-light').addEventListener('click', apply);
  $('#btn-light-play').addEventListener('click', () => { playing = !playing; update(); loop(); });
  update();
}

/** Called when the Lighting page is shown or hidden, to run the preview only while it is visible. */
export function setLightingVisible(v) {
  visible = v;
  if (v) loop();
}

function change(part) {
  cfg = { ...cfg, ...part };
  edited = true;
  clearStatus();
  update();
}

// ------------------------------------------------------------------ controls

function buildEffectList() {
  const box = $('#effect-list');
  for (const [group, title] of GROUPS) {
    const fs = document.createElement('fieldset');
    fs.className = 'effect-grid';
    const legend = document.createElement('legend');
    legend.textContent = title;
    fs.append(legend);
    for (const e of EFFECT_INFO.filter((x) => x.group === group)) {
      const label = document.createElement('label');
      const input = Object.assign(document.createElement('input'), { type: 'radio', name: 'effect', value: String(e.id) });
      const name = document.createElement('strong');
      name.textContent = e.name;
      const about = document.createElement('span');
      about.className = 'hint';
      about.textContent = e.about;
      label.append(input, name, about);
      fs.append(label);
    }
    box.append(fs);
  }
}

function buildPresets() {
  const box = $('#light-presets');
  for (const [name, rgb] of PRESETS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'preset';
    b.style.setProperty('--c', `rgb(${rgb.join(' ')})`);
    b.setAttribute('aria-label', name);
    b.title = name;
    b.dataset.rgb = rgb.join(',');
    b.addEventListener('click', () => change({ color: rgb.slice(), rainbow: false }));
    box.append(b);
  }
}

/** Refresh the page from the app state and the current choices. */
export function update() {
  if (!hooks) return;
  const ctx = hooks.context();
  const L = ctx.lighting;
  stored = L && !L.factory && L.mode < EFFECT_INFO.length ? settingFrom(L) : null;
  if (L !== loadedFrom) {
    loadedFrom = L;
    if (!edited) cfg = settingFrom(L);
  }

  const info = EFFECT_INFO[cfg.mode];
  for (const r of $$('input[name="effect"]')) r.checked = Number(r.value) === cfg.mode;
  for (const r of $$('input[name="light-colours"]')) r.checked = (r.value === 'rainbow') === cfg.rainbow;
  for (const r of $$('input[name="light-direction"]')) r.checked = Number(r.value) === cfg.direction;
  $('#light-color').value = toHex(cfg.color);
  for (const b of $$('#light-presets .preset')) {
    b.setAttribute('aria-pressed', String(!cfg.rainbow && b.dataset.rgb === cfg.color.join(',')));
  }
  setSlider('light-brightness', cfg.brightness, `level ${cfg.brightness} of ${MAX_LEVEL}`);
  setSlider('light-speed', cfg.speed, `level ${cfg.speed} of ${MAX_LEVEL}, ${SPEED_WORDS[cfg.speed]}`, `${cfg.speed} of ${MAX_LEVEL}`);

  const off = cfg.mode === 0;
  $('#light-colour').hidden = off;
  $('#light-adjust').hidden = off;
  $('#colour-row').hidden = cfg.rainbow;
  $('#light-speed-row').hidden = !info.speed;
  $('#light-direction-row').hidden = !info.direction;
  $('#colour-note').textContent = cfg.mode === 6 || cfg.mode === 8
    ? `${info.name} may use its own colours whatever you pick here.` : '';

  // Summary and buttons
  const isStored = stored && sameSetting(cfg, stored);
  $('#light-choice').textContent = describe(cfg);
  $('#light-state').textContent = isStored ? 'This is what the keyboard has now.'
    : stored || L?.mode === 0 ? 'Not applied yet.'
    : 'Not applied yet. The keyboard hasn’t reported saved lighting.';
  const reason = applying ? '' : ctx.reason;
  $('#btn-apply-light').disabled = !ctx.ready || applying;
  $('#btn-apply-light').textContent = applying ? 'Applying…' : 'Apply to keyboard';
  $('#btn-light-undo').hidden = !edited;
  $('#btn-light-factory').disabled = applying || sameSetting(cfg, FACTORY);
  $('#light-blocked').textContent = reason;
  for (const elm of $$('#view-lighting input')) elm.disabled = applying;
  $('#btn-light-play').textContent = playing ? 'Pause' : 'Play';
  $('#btn-light-play').hidden = off || cfg.mode === 1 || cfg.mode === 6;
  if (!playing || off) drawPreview(1.3);
}

function setSlider(id, value, spoken, shown = `${value} of ${MAX_LEVEL}`) {
  const input = $(`#${id}`);
  input.value = String(value);
  input.setAttribute('aria-valuetext', spoken);
  $(`#${id}-out`).textContent = shown;
}

export function describe(c) {
  const info = EFFECT_INFO[c.mode];
  if (c.mode === 0) return 'Backlight off.';
  const colour = c.rainbow ? 'rainbow colours' : `#${toHex(c.color).slice(1).toUpperCase()}`;
  const parts = [`brightness ${c.brightness} of ${MAX_LEVEL}`];
  if (info.speed) parts.push(`speed ${c.speed} of ${MAX_LEVEL}`);
  if (info.direction) parts.push(c.direction ? 'reversed' : 'normal direction');
  return `${info.name} in ${colour}, ${parts.join(', ')}.`;
}

// ------------------------------------------------------------------ apply

async function apply() {
  const ctx = hooks.context();
  if (!ctx.ready || applying) return;
  const want = { ...cfg };
  const packet = buildLightPacket(want);
  applying = true;
  hooks.setBusy(true, 'lighting');
  setStatus('busy', 'Applying…');
  log('INFO', `lighting: applying ${describe(want)}`);
  let section = null;
  try {
    await ctx.kb.setLighting(packet);
    // Read it back: the keyboard should now hold exactly what was sent.
    const raw = await ctx.kb.readBack(OP.READ_LIGHT, 1);
    section = { ...parseLighting(raw), raw };
    const same = sameLightPacket(packet, raw);
    const problem = section.problems.length ? `the lighting read back after the change doesn’t match the docs (${section.problems.join('; ')})`
      : !same ? `the keyboard stored ${hex(raw.subarray(0, 16))}, but ${hex(packet.subarray(0, 16))} was sent`
      : '';
    applying = false;
    if (problem) {
      log('ERROR', `lighting: ${problem}.`);
      hooks.onApplied(section, false, problem);
      setStatus('bad', 'The keyboard reports different lighting from what was sent. Apply it again; if it keeps happening, send me the log from Technical details.');
    } else {
      log('INFO', 'lighting: read back, and the keyboard holds exactly what was sent');
      edited = false;
      hooks.onApplied(section, true);
      setStatus('ok', `Done. ${describe(want)}`);
    }
  } catch (err) {
    applying = false;
    log('ERROR', `lighting: ${err.message}`);
    hooks.setBusy(false);
    if (err.accepted) {
      setStatus('warn', `The keyboard accepted the lighting, but this page couldn’t read it back to check (${err.message}). If the page says Not connected, click Connect again.`);
      return;
    }
    setStatus(err.busy ? 'warn' : 'bad', err.busy
      ? 'The keyboard said it was busy. Wait a few seconds and try again.'
      : `That didn’t work: ${err.message}. If the keyboard stops responding, unplug it and plug it back in.`);
    return;
  }
  hooks.setBusy(false);
}

function setStatus(kind, text) {
  const box = $('#light-status');
  box.className = kind === 'busy' ? 'hint' : `notice ${kind}`;
  box.textContent = text;
}

function clearStatus() {
  const box = $('#light-status');
  box.className = '';
  box.textContent = '';
}

// ------------------------------------------------------------------ preview
// A rough idea of each effect (light-preview.js), drawn on the keyboard picture.

let frame = 0;
let started = 0;
let lastDraw = 0;

function loop() {
  cancelAnimationFrame(frame);
  if (!visible || !playing) return;
  started ||= performance.now();
  const tick = (now) => {
    if (!visible || !playing) return;
    if (now - lastDraw > 33) {
      lastDraw = now;
      drawPreview((now - started) / 1000);
    }
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
}

function drawPreview(seconds) {
  paintEffect($('#kb-light'), cfg, seconds);
}

const toHex = (rgb) => '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');
const fromHex = (s) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));

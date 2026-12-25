// Keys and macros page (#/keys): change what a key does on the normal layer or with Fn held, and
// write macros. Each layer and the macros are saved separately, and read back after saving to
// check them.

import { log } from './log.js?v=2026.12.25-1';
import { OP } from './protocol.js?v=2026.12.25-1';
import { parseRemap, parseMacros, hidName } from './parse.js?v=2026.12.25-1';
import { KEYS, KEY_BY_INDEX, keyName } from './layout.js?v=2026.12.25-1';
import { renderKeyboard } from './keyboard.js?v=2026.12.25-1';
import {
  TARGETS, MEDIA, MODIFIERS, isLocked, MAX_LOOPS, actionsFromTable, buildRemapTable, describeAction, sameAction,
} from './remap.js?v=2026.12.25-1';
import {
  MAX_MACROS, MIN_DELAY, MAX_DELAY, SIZE_LIMIT, AREA_LEN, compile, untypeable, macrosFromArea, buildMacroBuffer, macroSize, summarize,
} from './macros.js?v=2026.12.25-1';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const STEPS_STORE = 'f75max.macroSteps';
const LEFT_MODS = MODIFIERS.slice(0, 4);

let hooks = null;
let layer = 'normal';
let selected = null;
const SECTION = { normal: 'remap', fn: 'remapFn' }; // each layer's section in the read results
const READ_OP = { normal: OP.READ_REMAP, fn: OP.READ_REMAP_FN };
const saved = { normal: new Map(), fn: new Map() };
const draft = { normal: new Map(), fn: new Map() };
const kept = { normal: null, fn: null }; // each layer's table as read from the keyboard
let loadedMacros;
let savedMacros = []; // [{index, events, steps?}] as on the keyboard
let draftMacros = [];
let editing = null; // {index, steps}
let saving = false;

export function initKeysView(h) {
  hooks = h;
  renderKeyboard($('#kb-keys'), () => ({}), { buttons: true, screenLabel: '' });
  $('#kb-keys').addEventListener('click', (e) => {
    const b = e.target.closest('.kb-key');
    if (b) select(Number(b.dataset.index));
  });
  for (const r of $$('input[name="layer"]')) r.addEventListener('change', () => { layer = r.value; selected = null; status('#keys-status'); update(); });
  buildPickers();

  for (const r of $$('input[name="action"]')) r.addEventListener('change', () => setType(r.value));
  $('#act-hid').addEventListener('change', readKeyAction);
  for (const c of $$('#act-mods input')) c.addEventListener('change', readKeyAction);
  $('#act-media-sel').addEventListener('change', () => setAction({ type: 'media', usage: Number($('#act-media-sel').value) }));
  $('#act-macro-sel').addEventListener('change', readMacroAction);
  $('#act-loops').addEventListener('change', readMacroAction);
  $('#remap-list').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-index]');
    if (b) { draft[layer].delete(Number(b.dataset.index)); changed(); }
  });
  $('#btn-save-keys').addEventListener('click', saveKeys);
  $('#btn-keys-undo').addEventListener('click', () => { draft[layer] = new Map(saved[layer]); changed(); });
  $('#btn-keys-clear').addEventListener('click', () => { draft[layer] = new Map(); changed(); });

  $('#btn-macro-new').addEventListener('click', newMacro);
  $('#macro-list').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const index = Number(b.dataset.index);
    if (b.dataset.act === 'edit') editMacro(index);
    else deleteMacro(index);
  });
  $('#step-add').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-add]');
    if (!b) return;
    editing.steps.push({ text: { type: 'text', text: '' }, keys: { type: 'keys', mods: 0x01, hid: 0x06 }, wait: { type: 'wait', ms: 100 } }[b.dataset.add]);
    renderSteps();
    $(`#step-list li:last-child :is(input, select)`)?.focus();
  });
  $('#step-list').addEventListener('input', readSteps);
  $('#step-list').addEventListener('change', readSteps);
  $('#step-list').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-remove]');
    if (!b) return;
    editing.steps.splice(Number(b.dataset.remove), 1);
    renderSteps();
  });
  $('#btn-macro-keep').addEventListener('click', keepMacro);
  $('#btn-macro-cancel').addEventListener('click', () => { editing = null; update(); });
  $('#btn-save-macros').addEventListener('click', saveMacros);
  $('#btn-macros-undo').addEventListener('click', () => { draftMacros = cloneMacros(savedMacros); editing = null; status('#macros-status'); update(); });
  update();
}

// ------------------------------------------------------------------ state from the keyboard

export function update() {
  if (!hooks) return;
  const ctx = hooks.context();
  for (const which of ['normal', 'fn']) {
    const raw = ctx.sections[SECTION[which]]?.raw ?? null;
    if (raw === kept[which]) continue;
    const keep = sameMap(draft[which], saved[which]);
    kept[which] = raw;
    saved[which] = actionsFromTable(raw);
    if (keep) draft[which] = new Map(saved[which]);
  }
  const macros = ctx.sections.macros;
  if (macros?.raw !== loadedMacros) {
    const keep = sameMacros(draftMacros, savedMacros);
    loadedMacros = macros?.raw;
    const steps = loadSteps();
    savedMacros = macrosFromArea(macros?.raw).map((m) => ({ ...m, steps: steps[signature(m.events)] ?? null }));
    if (keep) draftMacros = cloneMacros(savedMacros);
  }
  render(ctx);
}

function changed() {
  status('#keys-status');
  update();
}

// ------------------------------------------------------------------ keys

function select(index) {
  selected = index;
  update();
}

function buildPickers() {
  const hid = $('#act-hid');
  for (const [group, list] of TARGETS) {
    const og = document.createElement('optgroup');
    og.label = group;
    for (const [u, name] of list) og.append(new Option(name, String(u)));
    hid.append(og);
  }
  const mods = document.createElement('optgroup');
  mods.label = 'Modifier keys';
  for (const [bit, name] of MODIFIERS) mods.append(new Option(name, `mod:${bit}`));
  hid.append(mods);
  for (const [u, name] of MEDIA) $('#act-media-sel').append(new Option(name, String(u)));
  const box = $('#act-mods');
  for (const [bit, name] of LEFT_MODS) {
    const label = document.createElement('label');
    const input = Object.assign(document.createElement('input'), { type: 'checkbox', value: String(bit) });
    label.append(input, ` ${name}`);
    box.append(label);
  }
}

function setType(type) {
  const k = KEY_BY_INDEX.get(selected);
  if (type === 'default') setAction({ type: 'default' });
  else if (type === 'key') setAction({ type: 'key', mods: 0, hid: TARGETS.some(([, l]) => l.some(([u]) => u === k.hid)) ? k.hid : 0x04 });
  else if (type === 'media') setAction({ type: 'media', usage: MEDIA[0][0] });
  else if (type === 'macro' && savedMacros.length) setAction({ type: 'macro', macro: savedMacros[0].index, loops: 1 });
  else update();
}

function readKeyAction() {
  const v = $('#act-hid').value;
  let mods = $$('#act-mods input').filter((c) => c.checked).reduce((n, c) => n | Number(c.value), 0);
  let hid = 0;
  if (v.startsWith('mod:')) mods |= Number(v.slice(4));
  else hid = Number(v);
  setAction({ type: 'key', mods, hid });
}

function readMacroAction() {
  const loops = Math.min(MAX_LOOPS, Math.max(1, Math.round(Number($('#act-loops').value) || 1)));
  setAction({ type: 'macro', macro: Number($('#act-macro-sel').value), loops });
}

function setAction(a) {
  if (selected == null || isLocked(layer, selected)) return;
  if (a.type === 'default') draft[layer].delete(selected);
  else draft[layer].set(selected, a);
  changed();
}

// ------------------------------------------------------------------ rendering

function render(ctx) {
  const map = draft[layer];
  const reason = saving ? '' : ctx.reason;

  // Keyboard
  for (const b of $$('#kb-keys .kb-key')) {
    const i = Number(b.dataset.index);
    const k = KEY_BY_INDEX.get(i);
    const a = map.get(i);
    const unsaved = !sameAction(a ?? { type: 'default' }, saved[layer].get(i) ?? { type: 'default' });
    if (a) { b.dataset.lit = ''; b.style.setProperty('--key-rgb', a.type === 'kept' ? '200 150 40' : '110 115 255'); } else delete b.dataset.lit;
    b.toggleAttribute('data-unsaved', unsaved);
    b.setAttribute('aria-pressed', String(i === selected));
    b.setAttribute('aria-label', `${keyName(k)}: ${a ? describeAction(a) : 'normal'}${unsaved ? ', not saved' : ''}`);
    b.title = `${keyName(k)}${a ? ` → ${describeAction(a)}` : ''}`;
    b.disabled = !!saving;
  }
  for (const r of $$('input[name="layer"]')) { r.checked = r.value === layer; r.disabled = !!saving; }

  // Editor for the selected key
  const k = KEY_BY_INDEX.get(selected);
  const locked = k && isLocked(layer, selected);
  $('#h-key').textContent = k ? `${keyName(k)}${layer === 'fn' ? ' with Fn held' : ''}` : 'Choose a key';
  $('#key-hint').hidden = !!k;
  $('#key-locked').hidden = !locked;
  if (locked) $('#key-locked').textContent = selected === 96 ? 'Fn can’t be changed here: it’s how you reach the Fn layer.' : 'The keyboard ignores changes to Backspace with Fn held, so it can’t be changed.';
  $('#key-edit').hidden = !k || locked;
  if (k && !locked) {
    const a = map.get(selected) ?? { type: 'default' };
    for (const r of $$('input[name="action"]')) {
      r.checked = r.value === a.type;
      r.disabled = !!saving || (r.value === 'macro' && !savedMacros.length && a.type !== 'macro');
    }
    $('#act-kept').hidden = a.type !== 'kept';
    $('#act-kept').textContent = a.type === 'kept' ? `This key was set up elsewhere (${describeAction(a)}). Pick something above to replace it.` : '';
    $('#act-key').hidden = a.type !== 'key';
    $('#act-media').hidden = a.type !== 'media';
    $('#act-macro').hidden = a.type !== 'macro';
    $('#macro-none').hidden = !!savedMacros.length;
    if (a.type === 'key') {
      const low = a.hid ? 0 : a.mods & -a.mods;
      $('#act-hid').value = a.hid ? String(a.hid) : `mod:${low}`;
      for (const c of $$('#act-mods input')) c.checked = !!(a.mods & ~low & Number(c.value));
    }
    if (a.type === 'media') $('#act-media-sel').value = String(a.usage);
    const sel = $('#act-macro-sel');
    sel.replaceChildren(...savedMacros.map((m) => new Option(`Macro ${m.index + 1}: ${summarize(m.events, hidName)}`, String(m.index))));
    if (a.type === 'macro') {
      if (!savedMacros.some((m) => m.index === a.macro)) sel.append(new Option(`Macro ${a.macro + 1} (not on the keyboard)`, String(a.macro)));
      sel.value = String(a.macro);
      $('#act-loops').value = String(a.loops);
    }
    for (const el of $$('#key-edit select, #key-edit input:not([name="action"])')) el.disabled = !!saving;
  }

  // Changes on this layer
  const list = $('#remap-list');
  const entries = KEYS.filter((key) => map.has(key.index));
  list.replaceChildren(...entries.map((key) => {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = keyName(key);
    const arrow = document.createElement('span');
    arrow.className = 'muted';
    arrow.textContent = '→';
    const what = document.createElement('strong');
    what.textContent = describeAction(map.get(key.index));
    const reset = Object.assign(document.createElement('button'), { type: 'button', className: 'ghost', textContent: 'Reset' });
    reset.dataset.index = String(key.index);
    reset.setAttribute('aria-label', `Reset ${keyName(key)}`);
    reset.disabled = !!saving;
    li.append(name, arrow, what, reset);
    return li;
  }));
  $('#remap-empty').hidden = entries.length > 0;
  $('#remap-empty').textContent = 'No keys changed on this layer.';
  const dirty = !sameMap(map, saved[layer]);
  const known = !!ctx.sections[SECTION[layer]];
  $('#keys-state').textContent = dirty ? 'Not saved yet.' : '';
  $('#btn-save-keys').disabled = !ctx.ready || !!saving || !dirty || !known;
  $('#btn-save-keys').textContent = saving === 'keys' ? 'Saving…' : `Save ${layer === 'fn' ? 'Fn-layer keys' : 'keys'}`;
  $('#btn-keys-undo').hidden = !dirty;
  $('#btn-keys-undo').disabled = !!saving;
  $('#btn-keys-clear').disabled = !!saving || !map.size;
  $('#keys-blocked').textContent = reason || (!known && ctx.connected ? 'Key changes unlock once the keyboard’s keys have been read.' : '');

  // Macros
  const ml = $('#macro-list');
  ml.replaceChildren(...[...draftMacros].sort((a, b) => a.index - b.index).map((m) => {
    const li = document.createElement('li');
    const name = document.createElement('strong');
    name.textContent = `Macro ${m.index + 1}`;
    const what = document.createElement('span');
    what.textContent = summarize(m.events, hidName);
    const onKeyboard = savedMacros.find((s) => s.index === m.index);
    const tag = document.createElement('span');
    tag.className = 'muted';
    tag.textContent = onKeyboard && sameEvents(onKeyboard.events, m.events) ? '' : 'not saved';
    li.append(name, what, tag);
    if (m.steps) li.append(actionButton('edit', m.index, `Edit macro ${m.index + 1}`, 'Edit'));
    li.append(actionButton('delete', m.index, `Delete macro ${m.index + 1}`, 'Delete'));
    return li;
  }));
  $('#macro-empty').hidden = draftMacros.length > 0 || !!editing;
  $('#macro-editor').hidden = !editing;
  if (editing) $('#macro-title').textContent = `Macro ${editing.index + 1}`;
  $('#btn-macro-new').hidden = !!editing;
  $('#btn-macro-new').disabled = !!saving || draftMacros.length >= MAX_MACROS || !ctx.sections.macros;
  const buf = buildMacroBuffer(draftMacros);
  const size = macroSize(draftMacros);
  $('#macro-size').textContent = `Space used: ${Math.round((size / SIZE_LIMIT) * 100)}%${buf.length > AREA_LEN || size > SIZE_LIMIT ? ' — too much; make a macro shorter or delete one' : ''}`;
  const macroDirty = !sameMacros(draftMacros, savedMacros);
  $('#macros-state').textContent = macroDirty ? 'Not saved yet.' : '';
  $('#btn-save-macros').disabled = !ctx.ready || !!saving || !macroDirty || !!editing || !ctx.sections.macros || buf.length > AREA_LEN || size > SIZE_LIMIT;
  $('#btn-save-macros').textContent = saving === 'macros' ? 'Saving…' : 'Save macros';
  $('#btn-macros-undo').hidden = !macroDirty;
  $('#macros-blocked').textContent = reason || (!ctx.sections.macros && ctx.connected ? 'Macros unlock once the keyboard’s macros have been read.' : editing ? 'Keep or cancel the macro you’re editing first.' : '');
  for (const el of $$('#macro-editor :is(input, select, button)')) el.disabled = !!saving;
}

function actionButton(act, index, label, text) {
  const b = Object.assign(document.createElement('button'), { type: 'button', className: 'ghost', textContent: text });
  b.dataset.act = act;
  b.dataset.index = String(index);
  b.setAttribute('aria-label', label);
  b.disabled = !!saving;
  return b;
}

// ------------------------------------------------------------------ saving keys

async function saveKeys() {
  const ctx = hooks.context();
  if (!ctx.ready || saving) return;
  const which = layer;
  const map = new Map(draft[which]);
  const missing = [...map.values()].filter((a) => a.type === 'macro' && !savedMacros.some((m) => m.index === a.macro));
  if (missing.length) {
    status('#keys-status', 'warn', `Save macro ${missing[0].macro + 1} to the keyboard first, then save the keys.`);
    return;
  }
  const table = buildRemapTable(map);
  saving = 'keys';
  hooks.setBusy(true, 'keys');
  status('#keys-status', 'busy', 'Saving…');
  log('INFO', `keys: saving the ${which === 'fn' ? 'Fn' : 'normal'} layer: ${[...map].map(([i, a]) => `${keyName(KEY_BY_INDEX.get(i))} → ${describeAction(a)}`).join('; ') || 'every key back to normal'}`);
  try {
    await ctx.kb.setRemap(which, table, kept[which]);
    const raw = await ctx.kb.readBack(READ_OP[which], 9);
    const section = { ...parseRemap(raw), raw };
    const same = table.every((b, i) => b === raw[i]);
    const problem = section.problems.length ? `the keys read back after saving don’t match the docs (${section.problems.join('; ')})`
      : !same ? 'the keyboard stored a different key table from the one sent' : '';
    saving = false;
    if (problem) {
      log('ERROR', `keys: ${problem}.`);
      hooks.onWritten(SECTION[which], section, false, problem);
      status('#keys-status', 'bad', 'The keyboard reports different keys from the ones sent. Save again; if it keeps happening, send me the log from Technical details.');
    } else {
      log('INFO', 'keys: read back, and the keyboard holds exactly what was sent');
      hooks.onWritten(SECTION[which], section, true);
      status('#keys-status', 'ok', which === 'fn' ? 'Saved. Hold Fn and press the key to try it.' : 'Saved. Try the keys now.');
    }
  } catch (err) {
    saving = false;
    failed('#keys-status', 'keys', err);
    return;
  }
  hooks.setBusy(false);
}

// ------------------------------------------------------------------ macros

function newMacro() {
  const used = new Set(draftMacros.map((m) => m.index));
  let index = 0;
  while (used.has(index)) index++;
  if (index >= MAX_MACROS) return;
  editing = { index, steps: [{ type: 'text', text: '' }] };
  status('#macros-status');
  update();
  renderSteps();
  $('#step-list input')?.focus();
}

function editMacro(index) {
  const m = draftMacros.find((x) => x.index === index);
  if (!m?.steps) return;
  editing = { index, steps: m.steps.map((s) => ({ ...s })) };
  status('#macros-status');
  update();
  renderSteps();
}

function deleteMacro(index) {
  const uses = [];
  for (const which of ['normal', 'fn']) {
    for (const map of [draft[which], saved[which]]) {
      for (const [i, a] of map) {
        if (a.type === 'macro' && a.macro === index) uses.push(`${keyName(KEY_BY_INDEX.get(i))}${which === 'fn' ? ' (with Fn)' : ''}`);
      }
    }
  }
  if (uses.length) {
    status('#macros-status', 'warn', `Macro ${index + 1} is on ${[...new Set(uses)].join(', ')}. Change ${uses.length > 1 ? 'those keys' : 'that key'} and save, then delete the macro.`);
    return;
  }
  draftMacros = draftMacros.filter((m) => m.index !== index);
  if (editing?.index === index) editing = null;
  status('#macros-status');
  update();
}

function renderSteps() {
  const list = $('#step-list');
  list.replaceChildren(...editing.steps.map((s, i) => {
    const li = document.createElement('li');
    li.className = 'step-row';
    const label = document.createElement('span');
    label.className = 'step-kind';
    if (s.type === 'text') {
      label.textContent = 'Type';
      const input = Object.assign(document.createElement('input'), { type: 'text', value: s.text, maxLength: 200, placeholder: 'Text to type' });
      input.dataset.i = String(i);
      input.dataset.field = 'text';
      input.setAttribute('aria-label', `Step ${i + 1}: text to type`);
      li.append(label, input);
    } else if (s.type === 'keys') {
      label.textContent = 'Press';
      const mods = document.createElement('span');
      mods.className = 'mods';
      for (const [bit, name] of LEFT_MODS) {
        const l = document.createElement('label');
        const c = Object.assign(document.createElement('input'), { type: 'checkbox', checked: !!(s.mods & bit) });
        c.dataset.i = String(i);
        c.dataset.field = 'mod';
        c.value = String(bit);
        l.append(c, ` ${name}`);
        mods.append(l);
      }
      const sel = document.createElement('select');
      sel.dataset.i = String(i);
      sel.dataset.field = 'hid';
      sel.setAttribute('aria-label', `Step ${i + 1}: key`);
      sel.append(new Option('(modifiers only)', '0'));
      for (const [group, items] of TARGETS) {
        const og = document.createElement('optgroup');
        og.label = group;
        for (const [u, name] of items) og.append(new Option(name, String(u)));
        sel.append(og);
      }
      sel.value = String(s.hid);
      li.append(label, mods, sel);
    } else {
      label.textContent = 'Pause';
      const input = Object.assign(document.createElement('input'), { type: 'number', min: String(MIN_DELAY), max: String(MAX_DELAY), step: '10', value: String(s.ms) });
      input.dataset.i = String(i);
      input.dataset.field = 'ms';
      input.setAttribute('aria-label', `Step ${i + 1}: pause in milliseconds`);
      const unit = document.createElement('span');
      unit.className = 'muted';
      unit.textContent = 'ms';
      li.append(label, input, unit);
    }
    const rm = Object.assign(document.createElement('button'), { type: 'button', className: 'ghost', textContent: 'Remove' });
    rm.dataset.remove = String(i);
    rm.setAttribute('aria-label', `Remove step ${i + 1}`);
    li.append(rm);
    return li;
  }));
  checkSteps();
}

function readSteps(e) {
  const el = e.target;
  const i = Number(el.dataset.i);
  const s = editing?.steps[i];
  if (!s) return;
  if (el.dataset.field === 'text') s.text = el.value;
  else if (el.dataset.field === 'ms') s.ms = Number(el.value) || MIN_DELAY;
  else if (el.dataset.field === 'hid') s.hid = Number(el.value);
  else if (el.dataset.field === 'mod') s.mods = el.checked ? s.mods | Number(el.value) : s.mods & ~Number(el.value);
  checkSteps();
}

/** Problems with the macro being edited, shown under it; empty when it can be kept. */
function checkSteps() {
  const problems = [];
  const steps = editing.steps;
  if (!steps.some((s) => s.type !== 'wait' && (s.type === 'keys' ? s.mods || s.hid : s.text))) problems.push('Add some text to type or keys to press.');
  if (steps[0]?.type === 'wait') problems.push('A macro can’t start with a pause.');
  for (const s of steps) {
    if (s.type === 'text') {
      const bad = untypeable(s.text);
      if (bad.length) problems.push(`These can’t be typed by the keyboard: ${bad.map((c) => (c === ' ' ? 'space' : c)).join(' ')}. Use English letters, numbers and symbols.`);
    }
    if (s.type === 'keys' && !s.mods && !s.hid) problems.push('A “Press” step needs a key or a modifier.');
    if (s.type === 'wait' && !(s.ms >= MIN_DELAY && s.ms <= MAX_DELAY)) problems.push(`Pauses can be ${MIN_DELAY}–${MAX_DELAY} ms.`);
  }
  $('#macro-error').textContent = [...new Set(problems)].join(' ');
  $('#btn-macro-keep').disabled = problems.length > 0;
  return problems;
}

function keepMacro() {
  if (checkSteps().length) return;
  const steps = editing.steps.filter((s) => !(s.type === 'text' && !s.text));
  let events;
  try {
    events = compile(steps);
  } catch (err) {
    $('#macro-error').textContent = err.message;
    return;
  }
  draftMacros = [...draftMacros.filter((m) => m.index !== editing.index), { index: editing.index, events, steps }];
  editing = null;
  update();
  $('#btn-save-macros').focus();
}

async function saveMacros() {
  const ctx = hooks.context();
  if (!ctx.ready || saving || editing) return;
  const want = cloneMacros(draftMacros);
  const buffer = buildMacroBuffer(want);
  saving = 'macros';
  hooks.setBusy(true, 'macros');
  status('#macros-status', 'busy', 'Saving…');
  log('INFO', `macros: saving ${want.length} macro(s): ${want.map((m) => `macro ${m.index + 1} = ${summarize(m.events, hidName)}`).join('; ') || 'none (clears every macro)'}`);
  try {
    await ctx.kb.setMacros(buffer);
    const raw = await ctx.kb.readBack(OP.READ_MACRO, 48);
    const section = { ...parseMacros(raw), raw };
    const same = buffer.every((b, i) => b === raw[i]);
    saving = false;
    const steps = loadSteps();
    for (const m of want) if (m.steps) steps[signature(m.events)] = m.steps;
    storeSteps(steps);
    if (!same) {
      const problem = 'the keyboard stored different macros from the ones sent';
      log('ERROR', `macros: ${problem}.`);
      hooks.onWritten('macros', section, false, problem);
      status('#macros-status', 'bad', 'The keyboard reports different macros from the ones sent. Save again; if it keeps happening, send me the log from Technical details.');
    } else {
      log('INFO', 'macros: read back, and the keyboard holds exactly what was sent');
      hooks.onWritten('macros', section, true);
      status('#macros-status', 'ok', 'Saved. Give a macro to a key above to use it.');
    }
  } catch (err) {
    saving = false;
    failed('#macros-status', 'macros', err);
    return;
  }
  hooks.setBusy(false);
}

// ------------------------------------------------------------------ helpers

function failed(box, what, err) {
  log('ERROR', `${what}: ${err.message}`);
  hooks.setBusy(false);
  if (err.accepted) {
    status(box, 'warn', `The keyboard accepted the change, but this page couldn’t read it back to check (${err.message}). Try it out. If the page says Not connected, click Connect again.`);
    return;
  }
  status(box, err.busy ? 'warn' : 'bad', err.busy
    ? 'The keyboard said it was busy. Wait a few seconds and try again.'
    : `That didn’t work: ${err.message}. If the keyboard stops responding, unplug it and plug it back in.`);
}

function status(sel, kind = '', text = '') {
  const box = $(sel);
  box.className = !kind ? '' : kind === 'busy' ? 'hint' : `notice ${kind}`;
  box.textContent = text;
}

const signature = (events) => events.map((e) => e.join('.')).join(',');
const sameEvents = (a, b) => signature(a) === signature(b);
const cloneMacros = (list) => list.map((m) => ({ index: m.index, events: m.events.map((e) => [...e]), steps: m.steps ? m.steps.map((s) => ({ ...s })) : null }));
function sameMacros(a, b) {
  if (a.length !== b.length) return false;
  return a.every((m) => b.some((n) => n.index === m.index && sameEvents(n.events, m.events)));
}
function sameMap(a, b) {
  if (a.size !== b.size) return false;
  for (const [i, x] of a) if (!b.has(i) || !sameAction(x, b.get(i))) return false;
  return true;
}

function loadSteps() {
  try { return JSON.parse(localStorage.getItem(STEPS_STORE) ?? '{}'); } catch { return {}; }
}
function storeSteps(steps) {
  try { localStorage.setItem(STEPS_STORE, JSON.stringify(steps)); } catch { /* not remembered */ }
}

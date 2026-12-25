// Keyboard settings page (#/settings): the screen clock, and the function settings (sleep, key
// response, Win / Alt+Tab / Alt+F4 locks). Settings are read back after saving to check them.

import { log, hex } from './log.js?v=2026.12.25-1';
import { OP } from './protocol.js?v=2026.12.25-1';
import { parseSettings } from './parse.js?v=2026.12.25-1';
import { SLEEP, buildSettingsPacket, buildClockPacket, sameSettings } from './settings.js?v=2026.12.25-1';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

const RESPONSE_WORDS = ['', 'fastest', 'fast', 'medium', 'slow', 'slowest'];
const DEFAULTS = { sleep: 2, response: 2, blockWin: false, blockAltTab: false, blockAltF4: false, fnSwitch: false };

let hooks = null;
let cfg = { ...DEFAULTS };
let loadedFrom;
let edited = false;
let saving = false;
let visible = false;
let clockTimer = 0;

export function initSettingsView(h) {
  hooks = h;
  for (const r of $$('input[name="sleep"]')) r.addEventListener('change', () => change({ sleep: Number(r.value) }));
  $('#response').addEventListener('input', (e) => change({ response: Number(e.target.value) }));
  for (const [id, key] of [['lock-win', 'blockWin'], ['lock-alt-tab', 'blockAltTab'], ['lock-alt-f4', 'blockAltF4']]) {
    $(`#${id}`).addEventListener('change', (e) => change({ [key]: e.target.checked }));
  }
  $('#btn-settings-undo').addEventListener('click', () => { edited = false; loadedFrom = undefined; status('#settings-status'); update(); });
  $('#btn-save-settings').addEventListener('click', save);
  $('#btn-clock').addEventListener('click', setClock);
  update();
}

export function setSettingsVisible(v) {
  visible = v;
  clearInterval(clockTimer);
  if (v) {
    tick();
    clockTimer = setInterval(tick, 1000);
  }
}

function tick() {
  $('#clock-now').textContent = new Date().toLocaleString(undefined, { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
}

function change(part) {
  cfg = { ...cfg, ...part };
  edited = true;
  status('#settings-status');
  update();
}

export function update() {
  if (!hooks) return;
  const ctx = hooks.context();
  const S = ctx.sections.settings?.value;
  if (S !== loadedFrom) {
    loadedFrom = S;
    if (!edited) cfg = S ? { ...DEFAULTS, ...pick(S) } : { ...DEFAULTS };
  }
  for (const r of $$('input[name="sleep"]')) r.checked = Number(r.value) === cfg.sleep;
  const input = $('#response');
  input.value = String(cfg.response);
  input.setAttribute('aria-valuetext', `level ${cfg.response} of 5, ${RESPONSE_WORDS[cfg.response]}`);
  $('#response-out').textContent = `${cfg.response} · ${RESPONSE_WORDS[cfg.response]}`;
  $('#lock-win').checked = cfg.blockWin;
  $('#lock-alt-tab').checked = cfg.blockAltTab;
  $('#lock-alt-f4').checked = cfg.blockAltF4;

  const isStored = S && !S.factory && sameSettings(cfg, S);
  $('#settings-state').textContent = !S ? '' : isStored ? 'This is what the keyboard has now.' : 'Not saved yet.';
  const reason = saving ? '' : ctx.reason;
  $('#btn-save-settings').disabled = !ctx.ready || saving;
  $('#btn-save-settings').textContent = saving === 'settings' ? 'Saving…' : 'Save settings';
  $('#btn-settings-undo').hidden = !edited;
  $('#settings-blocked').textContent = reason;
  $('#btn-clock').disabled = !ctx.ready || saving;
  $('#btn-clock').textContent = saving === 'clock' ? 'Setting…' : 'Set the clock';
  $('#clock-blocked').textContent = reason;
  for (const el of $$('#view-settings input')) el.disabled = !!saving;
}

const pick = (S) => ({ sleep: S.sleep, response: S.response, blockWin: S.blockWin, blockAltTab: S.blockAltTab, blockAltF4: S.blockAltF4, fnSwitch: S.fnSwitch });

function describe(c) {
  const locks = [c.blockWin && 'Windows key', c.blockAltTab && 'Alt+Tab', c.blockAltF4 && 'Alt+F4'].filter(Boolean);
  return `sleep ${SLEEP[c.sleep].toLowerCase()}, key response ${c.response}, ${locks.length ? `locked: ${locks.join(', ')}` : 'nothing locked'}`;
}

async function save() {
  const ctx = hooks.context();
  if (!ctx.ready || saving) return;
  const want = { ...cfg };
  const packet = buildSettingsPacket(want);
  saving = 'settings';
  hooks.setBusy(true, 'settings');
  status('#settings-status', 'busy', 'Saving…');
  log('INFO', `settings: saving ${describe(want)}`);
  try {
    await ctx.kb.setSettings(packet);
    const raw = await ctx.kb.readBack(OP.READ_SETTINGS, 1);
    const section = { ...parseSettings(raw), raw };
    const same = packet.every((b, i) => b === raw[i]);
    const problem = section.problems.length ? `the settings read back after saving don’t match the docs (${section.problems.join('; ')})`
      : !same ? `the keyboard stored ${hex(raw.subarray(0, 9))} … ${hex(raw.subarray(62))}, but ${hex(packet.subarray(0, 9))} … ${hex(packet.subarray(62))} was sent`
      : '';
    saving = false;
    if (problem) {
      log('ERROR', `settings: ${problem}.`);
      hooks.onWritten('settings', section, false, problem);
      status('#settings-status', 'bad', 'The keyboard reports different settings from the ones sent. Save again; if it keeps happening, send me the log from Technical details.');
    } else {
      log('INFO', 'settings: read back, and the keyboard holds exactly what was sent');
      edited = false;
      hooks.onWritten('settings', section, true);
      status('#settings-status', 'ok', `Saved: ${describe(want)}.`);
    }
  } catch (err) {
    saving = false;
    failed('#settings-status', 'settings', err);
    return;
  }
  hooks.setBusy(false);
}

async function setClock() {
  const ctx = hooks.context();
  if (!ctx.ready || saving) return;
  const now = new Date();
  const packet = buildClockPacket(now);
  saving = 'clock';
  hooks.setBusy(true, 'clock');
  status('#clock-status', 'busy', 'Setting the clock…');
  log('INFO', `clock: setting the screen clock to ${now.toString()}`);
  try {
    const echo = await ctx.kb.setClock(packet);
    // The keyboard echoes the time packet instead of an ACK on the NOVA75 (nova75: clock.rs).
    if (echo && !packet.subarray(0, 11).every((b, i) => b === echo[i])) {
      log('WARN', `clock: the reply ${hex(echo.subarray(0, 11))} isn’t an echo of the packet ${hex(packet.subarray(0, 11))}`);
    }
    saving = false;
    status('#clock-status', 'ok', `Done. The keyboard’s clock is set to ${now.toLocaleTimeString(undefined, { hourCycle: 'h23' })}. The keyboard’s screen switches to the clock. To see your GIF again, press Fn and the knob together, then turn the knob until it shows. Press Fn and the knob again to get the volume back.`);
  } catch (err) {
    saving = false;
    failed('#clock-status', 'clock', err);
    return;
  }
  hooks.setBusy(false);
}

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

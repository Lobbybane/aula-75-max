// F75 Max Configurator. Home view: the keyboard and plain-language cards. Screen view (#/screen):
// GIF upload. Lighting (#/lighting): built-in effects. Keys (#/keys): remaps and macros. Settings
// (#/settings): function settings and the screen clock. Details (#/details): safety checks, raw
// readings and the packet log. Nothing is written unless the identity checks passed.

import { initLog, log, logText, clearLog, hex16 } from './log.js?v=2026.12.25-1';
import { describe, logDescription, openVendorInterfaces, collectionText, roleOf, ROLE_LABEL } from './hid.js?v=2026.12.25-1';
import { EXPECTED, evaluate } from './identity.js?v=2026.12.25-1';
import { F75Max } from './protocol.js?v=2026.12.25-1';
import { readAll, buildBackup, SECTIONS } from './reads.js?v=2026.12.25-1';
import { renderKeyboard } from './keyboard.js?v=2026.12.25-1';
import { getBuffer } from './gif-history.js?v=2026.12.25-1';
import { framesFromBuffer, WIDTH, HEIGHT } from './screen.js?v=2026.12.25-1';
import { KEY_BY_INDEX, keyName } from './layout.js?v=2026.12.25-1';
import { USER_LIGHT } from './parse.js?v=2026.12.25-1';
import { initScreenView, update as updateScreenView, loadHistory, editSaved } from './screen-view.js?v=2026.12.25-1';
import { initLightingView, update as updateLightingView, setLightingVisible } from './lighting-view.js?v=2026.12.25-1';
import { initKeysView, update as updateKeysView } from './keys-view.js?v=2026.12.25-1';
import { initSettingsView, update as updateSettingsView, setSettingsVisible } from './settings-view.js?v=2026.12.25-1';

/** Release version: stamped by tools/release.sh into every file URL, and shown in the footer. */
const RELEASE = '2026.12.25-1';

const $ = (sel) => document.querySelector(sel);

const state = {
  devices: [], // HIDDevice objects of the keyboard being shown
  verdict: 'none',
  kb: null, // protocol wrapper on the configuration interface, when the identity checks pass
  busy: false,
  readShare: 0, // how much of the reading is done, 0–1
  busyWhat: '', // 'read', 'upload', 'lighting', 'keys', 'macros', 'settings' or 'clock'
  reads: null, // last readAll() result
  lastGood: null, // last readAll() result that passed, kept on screen if a later read fails
  screen: null, // { id, name, frames: [{ image, ms }], sentAt }: the saved GIF last sent from this browser
  gifCount: 0, // GIFs kept in Your GIFs
  infos: [],
  identity: { checks: [], reasons: [] },
};

// ------------------------------------------------------------------ startup

initLog($('#log-list'), $('#log-count'));
log('INFO', 'page loaded (reads settings; writes only when you save a change)');

/** What the status chip and the home caption say while the page is busy. */
const BUSY_TEXT = {
  read: 'Reading settings…', upload: 'Uploading to the screen…', lighting: 'Changing the lighting…',
  keys: 'Saving keys…', macros: 'Saving macros…', settings: 'Saving settings…', clock: 'Setting the clock…',
};

const busyText = () => (BUSY_TEXT[state.busyWhat] ?? BUSY_TEXT.read)
  + (state.busyWhat === 'read' && state.readShare ? ` ${Math.round(state.readShare * 100)}%` : '');

const unsupported = !('hid' in navigator) ? 'This browser can’t talk to USB keyboards. Open this page in Chrome or Edge on a computer.'
  : !window.isSecureContext ? 'This page must be opened over https:// (or http://localhost) to reach the keyboard.'
  : null;

// ------------------------------------------------------------------ views

const VIEWS = {
  home: 'F75 Max Configurator',
  screen: 'Screen · F75 Max Configurator',
  lighting: 'Lighting · F75 Max Configurator',
  keys: 'Keys and macros · F75 Max Configurator',
  settings: 'Keyboard settings · F75 Max Configurator',
  details: 'Technical details · F75 Max Configurator',
};

function route() {
  const view = Object.keys(VIEWS).find((v) => v !== 'home' && location.hash.startsWith(`#/${v}`)) ?? 'home';
  for (const v of Object.keys(VIEWS)) $(`#view-${v}`).hidden = v !== view;
  setLightingVisible(view === 'lighting');
  setSettingsVisible(view === 'settings');
  homeVisible = view === 'home';
  runHomeMotion();
  $('#link-details').hidden = view === 'details';
  document.title = VIEWS[view];
  window.scrollTo(0, 0);
}

// ------------------------------------------------------------------ connection

async function connect() {
  log('INFO', `opening the browser's device chooser (filter: vendor ${hex16(EXPECTED.vendorId)})`);
  let picked;
  try {
    picked = await navigator.hid.requestDevice({ filters: [{ vendorId: EXPECTED.vendorId }] });
  } catch (err) {
    log('ERROR', `requestDevice failed: ${err.name}: ${err.message}`);
    return;
  }
  if (!picked.length) {
    log('WARN', 'chooser closed without picking a device');
    return;
  }
  log('INFO', `browser granted ${picked.length} interface(s)`);
  await refresh('connect', picked[0]);
}

let refreshTimer = 0;
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => refresh('usb event'), 400);
}

/** Load the authorised devices, pick one keyboard and show it. */
async function refresh(why, prefer) {
  const all = (await navigator.hid.getDevices()).filter((d) => d.vendorId === EXPECTED.vendorId);
  const groups = new Map();
  for (const d of all) {
    const key = `${d.vendorId}:${d.productId}:${d.productName}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(d);
  }
  let chosen = [];
  if (prefer) {
    chosen = groups.get(`${prefer.vendorId}:${prefer.productId}:${prefer.productName}`) ?? [prefer];
  } else if (groups.size) {
    chosen = [...groups.values()].find((g) => /f75[\s-]*max/i.test(g[0].productName ?? '')) ?? [...groups.values()][0];
  }
  if (groups.size > 1) {
    log('WARN', `${groups.size} different Sonix devices are authorised in this browser; showing "${chosen[0].productName}".`);
  }
  if (why === 'startup' && chosen.length) log('INFO', 'found a previously authorised device');
  await show(chosen);
}

async function show(devs) {
  const same = devs.length === state.devices.length && devs.every((d) => state.devices.includes(d));
  state.devices = devs;
  if (!same) {
    state.kb = null;
    state.reads = null;
    state.lastGood = null;
  }
  state.infos = devs.map(describe);
  state.identity = evaluate(state.infos);
  state.verdict = state.identity.verdict;

  if (devs.length) {
    log('INFO', `device: "${devs[0].productName}" VID ${hex16(devs[0].vendorId)} PID ${hex16(devs[0].productId)}, ${devs.length} interface(s) visible`);
    logDescription(devs);
    for (const c of state.identity.checks) {
      log(c.status === 'fail' ? 'WARN' : 'INFO', `check ${c.status.toUpperCase()}: ${c.label}: expected ${c.expected}; got ${c.actual}`);
    }
  }

  let readNow = false;
  if (state.verdict === 'match') {
    log('INFO', 'verdict: MATCHES the documented wired F75 Max');
    const failed = await openVendorInterfaces(devs);
    if (failed.length) {
      state.verdict = 'open-failed';
      state.identity.reasons = failed.map((f) => `${ROLE_LABEL[f.role]}: ${f.error.name}: ${f.error.message}`);
      log('ERROR', 'could not open the vendor interfaces');
    } else if (!state.kb) {
      state.kb = new F75Max(devs.find((d) => roleOf(describe(d).collections) === 'config'));
      readNow = true;
    }
  } else {
    state.kb = null;
    if (state.verdict !== 'none') {
      log('ERROR', `verdict: ${state.verdict.toUpperCase()}. Stopped: nothing will be read or written.`);
      for (const r of state.identity.reasons) log('ERROR', '  ' + r);
    }
  }
  renderAll();
  if (readNow) readSettings();
}

async function forget() {
  const devs = state.devices;
  for (const d of devs) {
    try {
      if (d.opened) await d.close();
      await d.forget();
    } catch (err) {
      log('ERROR', `forget failed: ${err.name}: ${err.message}`);
    }
  }
  log('INFO', `removed this browser's permission for ${devs.length} interface(s)`);
  await refresh('forget');
}

// ------------------------------------------------------------------ reading

async function readSettings() {
  if (!state.kb || state.busy) return;
  state.busy = true;
  state.busyWhat = 'read';
  state.readShare = 0;
  renderAll();
  log('INFO', 'reading all settings (read-only commands only)');
  try {
    state.reads = await readAll(state.kb, (done, total) => {
      state.readShare = done / total;
      renderStatus();
      if (state.busy) $('#stage-caption').textContent = busyText();
    });
  } catch (err) {
    state.reads = { ok: false, identityBad: false, sections: {}, problems: [err.message], warnings: [], readAt: new Date(), error: err };
    log('ERROR', `read failed: ${err.message}`);
  }
  state.busy = false;
  state.busyWhat = '';
  if (state.reads.ok) {
    state.lastGood = state.reads;
    log('INFO', `read complete: every reply checks out${state.reads.warnings.length ? ` (${state.reads.warnings.length} note(s))` : ''}`);
  }
  renderAll();
}

function downloadBackup() {
  if (!state.reads) return;
  const backup = buildBackup(state.devices[0], state.reads);
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
  const t = state.reads.readAt.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  download(blob, `f75max-backup-${t}.json`);
  log('INFO', `backup saved: ${Object.keys(backup.sections).length} section(s)`);
  $('#backup-hint').textContent = 'Saved to your Downloads folder.';
}

// ------------------------------------------------------------------ rendering: shared

function renderAll() {
  renderStatus();
  renderHome();
  renderDetails();
  updateScreenView();
  updateLightingView();
  updateKeysView();
  updateSettingsView();
}

// ------------------------------------------------------------------ screen upload hooks

/**
 * Why the last read rules out writing, or ''. A read that failed part way doesn't: the identity
 * checks passed, and every write is acknowledged step by step. Keys and macros still need their own
 * section, because saving replaces all of it.
 */
function readBlock() {
  if (state.reads?.identityBad) return 'The keyboard didn’t identify itself as expected, so changes are locked.';
  if (state.reads?.error?.busy) return 'The keyboard said it was busy. Go back to the keyboard and click Read again.';
  return '';
}

/** The sections read from the keyboard that match the documented format. */
function usableSections() {
  const from = state.reads ?? state.lastGood;
  return Object.fromEntries(Object.entries({ ...state.lastGood?.sections, ...from?.sections }).filter(([, s]) => !s.problems.length));
}

/** What the Screen page may do right now, and why not. */
function screenContext() {
  const connected = state.devices.length > 0;
  const lcd = state.devices.find((d) => roleOf(describe(d).collections) === 'lcd');
  const reason = !connected ? 'Connect the keyboard to upload.'
    : state.verdict !== 'match' ? 'This keyboard didn’t pass the safety checks, so uploading is locked.'
    : state.busy && state.busyWhat === 'read' ? 'Wait for the keyboard to finish reading its settings.'
    : state.busy ? ''
    : !state.reads ? 'Waiting for the keyboard’s settings to be read.'
    : readBlock() ? readBlock()
    : !lcd?.opened ? 'The keyboard’s screen connection isn’t open. Unplug the keyboard, plug it back in, and reconnect.'
    : '';
  // During an upload the page itself is busy; the Screen page guards against starting a second one.
  return { connected, ready: !reason && !!state.kb && (!state.busy || state.busyWhat === 'upload'), reason, kb: state.kb, lcd };
}

/** What the Lighting, Keys and Settings pages may do right now, and what the keyboard holds. */
function changeContext() {
  const connected = state.devices.length > 0;
  const reason = !connected ? 'Connect the keyboard to make changes.'
    : state.verdict !== 'match' ? 'This keyboard didn’t pass the safety checks, so changes are locked.'
    : state.busy && state.busyWhat === 'read' ? 'Wait for the keyboard to finish reading its settings.'
    : state.busy && state.busyWhat === 'upload' ? 'Wait for the screen upload to finish.'
    : state.busy ? ''
    : !state.reads ? 'Waiting for the keyboard’s settings to be read.'
    : readBlock() ? readBlock()
    : '';
  const sections = usableSections();
  return { connected, ready: !reason && !!state.kb && !state.busy, reason, kb: state.kb, sections, lighting: sections.lighting?.value };
}

/** After a change: show what the keyboard read back, and note it if it didn't match. */
function onWritten(key, section, ok, problem) {
  for (const r of new Set([state.reads, state.lastGood])) {
    if (r?.sections) r.sections[key] = section;
  }
  if (!ok && state.reads) {
    state.reads = { ...state.reads, ok: false, problems: [...state.reads.problems, `${key}: ${problem}`], error: new Error(problem) };
  }
}

function setBusy(on, what = '') {
  state.busy = on;
  state.busyWhat = on ? what : '';
  renderAll();
}

function onUploaded(result) {
  state.screen = result;
  screenAt = 0;
  renderAll();
}

/** Your GIFs changed (loaded, sent, deleted): show the one last sent, if it's still kept. */
async function onHistory(list, currentId) {
  state.gifCount = list.length;
  const cur = list.find((e) => e.id === currentId);
  if (!cur) state.screen = null;
  else if (state.screen?.id === cur.id) state.screen = { ...state.screen, name: cur.name, sentAt: cur.sentAt };
  else {
    const buffer = await getBuffer(cur.id).catch(() => undefined);
    state.screen = buffer ? { id: cur.id, name: cur.name, sentAt: cur.sentAt, frames: framesFromBuffer(buffer) } : null;
    screenAt = 0;
  }
  renderAll();
}

// ------------------------------------------------------------------ home keyboard: screen picture
// The home keyboard is drawn unlit: the keyboard doesn't report lighting changed with Fn shortcuts,
// so showing the saved effect would often be wrong. Its screen plays the last picture sent from this
// browser. The Pause button stops it; it starts paused if the system asks for reduced motion.
// Nothing runs while another page is shown.

const kbScreen = document.createElement('canvas');
kbScreen.width = WIDTH;
kbScreen.height = HEIGHT;
kbScreen.className = 'kb-screen-img';
kbScreen.setAttribute('aria-hidden', 'true');
// The picture on the keyboard's screen opens that GIF in the editor.
const kbScreenButton = document.createElement('button');
kbScreenButton.type = 'button';
kbScreenButton.className = 'kb-screen-btn';
kbScreenButton.append(kbScreen);
kbScreenButton.addEventListener('click', () => {
  const id = state.screen?.id;
  location.hash = '#/screen';
  if (id) editSaved(id);
});
let homeVisible = true;
let homePlaying = !matchMedia('(prefers-reduced-motion: reduce)').matches;
let screenTimer = 0;
let screenAt = 0; // frame index on the keyboard picture's screen

const homeMoves = () => (state.screen?.frames.length ?? 0) > 1;

function runHomeMotion() {
  clearTimeout(screenTimer);
  const run = homeVisible && homePlaying;
  const frames = state.screen?.frames ?? [];
  if (!frames.length) return;
  screenAt %= frames.length;
  const step = () => {
    kbScreen.getContext('2d').putImageData(frames[screenAt].image, 0, 0);
    if (!run || frames.length === 1) return;
    screenTimer = setTimeout(() => { screenAt = (screenAt + 1) % frames.length; step(); }, frames[screenAt].ms);
  };
  step();
}

function sentWhen(t) {
  if (!t) return 'earlier';
  const d = new Date(t);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay ? `today at ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
    : `on ${d.toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' })}`;
}

function renderStatus() {
  const connected = state.devices.length > 0;
  const [st, text] = !connected ? ['idle', 'Not connected']
    : state.verdict !== 'match' ? ['bad', 'Needs attention']
    : state.busy ? ['busy', busyText()]
    : state.reads && !state.reads.ok ? ['bad', 'Needs attention']
    : ['ok', 'Connected'];
  $('#status').dataset.state = st;
  $('#status-text').textContent = text;
  $('#btn-connect').hidden = connected;
}

// ------------------------------------------------------------------ rendering: home

function renderHome() {
  const connected = state.devices.length > 0;
  const match = state.verdict === 'match';
  // If a later read fails, keep showing what the last one that passed said.
  const s = usableSections();
  const L = s.lighting?.value;

  // Keyboard picture: unlit keys, and on its screen the last picture sent from this browser.
  if (state.screen) {
    const label = state.screen.id ? `Edit “${state.screen.name}”: crop, speed and look` : `Screen: “${state.screen.name}”. Open the Screen page`;
    kbScreenButton.setAttribute('aria-label', label);
    kbScreenButton.title = state.screen.id ? 'Click to edit this GIF' : 'Open the Screen page';
  }
  renderKeyboard($('#kb-main'), () => ({}), { screen: state.screen ? kbScreenButton : null });
  $('#btn-home-play').hidden = !homeMoves();
  $('#btn-home-play').textContent = homePlaying ? 'Pause GIF' : 'Play GIF';
  runHomeMotion();

  // Caption and buttons
  const caption = $('#stage-caption');
  const notice = $('#home-notice');
  notice.hidden = true;
  $('#btn-connect-stage').hidden = connected || !!unsupported;
  $('#connect-note').hidden = connected || !!unsupported;
  $('#btn-refresh').hidden = !(connected && match && state.kb) || state.busy;

  if (unsupported) caption.textContent = unsupported;
  else if (!connected) caption.innerHTML = 'Plug in your keyboard with a USB cable, then click <strong>Connect keyboard</strong>.';
  else if (!match) {
    caption.textContent = state.devices[0]?.productName ?? 'Unknown device';
    showNotice(notice, state.verdict === 'open-failed' ? 'warn' : 'bad', {
      variant: 'This looks like an F75 Max, but not the version this tool knows. Nothing was read or changed.',
      mismatch: 'This device isn’t an AULA F75 Max, so nothing was read or changed.',
      bootloader: 'The keyboard is in firmware-update mode. Unplug it, plug it back in, and connect again.',
      'open-failed': 'The keyboard is busy. Close the official AULA software and any other tab using it, then reconnect.',
    }[state.verdict]);
  } else if (state.busy) {
    caption.textContent = state.busyWhat === 'upload' ? 'Uploading your GIF to the screen…' : busyText();
  }
  else if (!state.reads) caption.textContent = 'Connected.';
  else if (!state.reads.ok) {
    caption.textContent = 'Connected.';
    showNotice(notice, 'warn', state.reads.error?.busy
      ? 'The keyboard said it was busy and didn’t answer. Wait a few seconds, then click Read again.'
      : state.reads.identityBad ? 'The keyboard didn’t identify itself as expected, so nothing will be changed.'
      : 'Some settings couldn’t be read. What couldn’t be read isn’t shown; keys and macros stay locked until they can be. Click Read again to retry.');
  } else caption.textContent = state.screen?.id ? 'Connected. Click the screen to edit its GIF.' : 'Connected.';

  // Screen card
  const sc = state.screen;
  $('#screen-summary').textContent = sc
    ? `On the keyboard: “${sc.name}” (${sc.frames.length === 1 ? 'still picture' : `${sc.frames.length} frames`}), sent from this browser ${sentWhen(sc.sentAt)}. The keyboard can’t report its screen, so if you changed it another way, this may be out of date.`
    : 'Put your own GIF on the keyboard’s 128 × 128 screen. Crop it to fit, then upload it over USB.';
  const others = state.gifCount - (sc ? 1 : 0);
  $('#link-gif-history').hidden = others < 1;
  $('#link-gif-history').textContent = `Switch GIF (${others} saved)`;

  // Lighting card
  kv($('#light-summary'), L ? lightingFacts(L) : [['Effect', muted(connected ? (state.busy ? 'Reading…' : '—') : 'Connect to see')]]);

  // Keys card
  const waiting = muted(connected ? (state.busy ? 'Reading…' : '—') : 'Connect to see');
  const keyFacts = [];
  for (const [sec, label] of [[s.remap, 'Changed keys'], [s.remapFn, 'With Fn held']]) {
    if (sec) keyFacts.push([label, sec.value.remaps.length ? String(sec.value.remaps.length) : 'None']);
  }
  if (s.macros) keyFacts.push(['Macros', s.macros.value.macros.length ? String(s.macros.value.macros.length) : 'None']);
  kv($('#keys-summary'), keyFacts.length ? keyFacts : [['Keys', waiting]]);

  // Settings card
  const set = s.settings?.value;
  const facts = [];
  if (set) {
    const locks = [set.blockWin && 'Windows key', set.blockAltTab && 'Alt+Tab', set.blockAltF4 && 'Alt+F4'].filter(Boolean);
    facts.push(['Sleep after', set.sleepText], ['Key response', `Level ${set.response} of 5`], ['Locked', locks.length ? locks.join(', ') : 'Nothing']);
  }
  if (s.info) facts.push(['Firmware', s.info.value.versionText]);
  kv($('#settings-summary'), facts.length ? facts : [['Settings', waiting]]);

  // Backup card
  const canBackup = !state.busy && state.reads && Object.keys(state.reads.sections).length > 0;
  $('#btn-backup').disabled = !canBackup;
  if (!canBackup) $('#backup-hint').textContent = connected ? '' : 'Connect the keyboard first.';
}

function showNotice(el, kind, text) {
  el.hidden = false;
  el.className = `notice ${kind}`;
  el.replaceChildren(text + ' ');
  const a = document.createElement('a');
  a.href = '#/details';
  a.textContent = 'See technical details';
  el.append(a);
}

function lightingFacts(L) {
  if (L.mode === 0 && L.factory) return [['Effect', 'Factory setting']];
  const rows = [['Effect', L.mode === USER_LIGHT ? 'Per-key colours' : L.modeText]];
  if (L.mode === 0) return rows;
  if (L.mode !== USER_LIGHT) rows.push(['Colour', L.rainbow ? 'Rainbow' : colorNode(L.color)]);
  rows.push(['Brightness', levelNode(L.brightness)]);
  if (L.mode !== USER_LIGHT) rows.push(['Speed', levelNode(L.speed)]);
  return rows;
}

// ------------------------------------------------------------------ rendering: details

const VERDICT = {
  none: ['', 'Not connected.'],
  match: ['ok', 'Matches the documented F75 Max (wired). All identity and interface checks passed.'],
  variant: ['warn', 'Stopped: this is named like an F75 Max, but its USB interfaces differ. Nothing will be read or written.'],
  mismatch: ['bad', 'Stopped: this device is not an F75 Max. Nothing will be read or written.'],
  bootloader: ['bad', 'Stopped: the keyboard is in firmware-update (ISP) mode. This tool will not talk to it.'],
  'open-failed': ['bad', 'The device matches, but the browser could not open its vendor interfaces. Close the official AULA driver and other tabs using the keyboard.'],
};

function renderDetails() {
  const [cls, text] = VERDICT[state.verdict];
  const v = $('#verdict');
  v.className = `notice ${cls}`;
  v.replaceChildren(text);
  if (state.identity.reasons.length && state.verdict !== 'match') v.append(list(state.identity.reasons));
  $('#btn-forget').hidden = !state.devices.length;

  const rows = $('#identity-rows');
  rows.replaceChildren();
  if (!state.identity.checks.length) {
    const td = rows.insertRow().insertCell();
    td.colSpan = 4;
    td.className = 'muted';
    td.textContent = 'No device yet.';
  }
  for (const c of state.identity.checks) {
    const tr = rows.insertRow();
    tr.insertCell().textContent = c.label;
    tr.insertCell().textContent = c.expected;
    tr.insertCell().textContent = c.actual;
    const td = tr.insertCell();
    td.className = 'result';
    td.dataset.status = c.status;
    td.textContent = { pass: '✓ pass', fail: '✗ fail', info: 'info' }[c.status];
  }

  const ifaces = $('#iface-list');
  ifaces.replaceChildren();
  if (!state.infos.length) ifaces.append(el('p', 'No device yet.', 'muted'));
  const order = { config: 0, lcd: 1, other: 2 };
  state.infos.map((info, i) => ({ info, dev: state.devices[i] }))
    .sort((a, b) => order[a.info.role] - order[b.info.role])
    .forEach(({ info, dev }) => {
      const box = el('div', null, 'iface');
      const head = el('div', null, 'iface-head');
      head.append(el('strong', ROLE_LABEL[info.role]), el('span', dev.opened ? 'open' : 'not opened', `tag ${dev.opened ? 'ok' : ''}`));
      const ul = document.createElement('ul');
      if (!info.collections.length) ul.append(el('li', 'no collections visible (hidden by the browser)'));
      for (const c of info.collections) ul.append(el('li', collectionText(c)));
      box.append(head, ul);
      ifaces.append(box);
    });

  // Read checks, per section
  const rc = $('#read-checks');
  rc.replaceChildren();
  if (!state.reads) rc.append(el('p', state.busy ? 'Reading…' : 'Nothing read yet.', 'muted'));
  else {
    const r = state.reads;
    const head = r.ok ? 'Every reply matches the documented format.'
      : r.error?.busy ? 'Stopped: the keyboard kept answering “busy”. Click Read again.'
      : 'Something couldn’t be read, or didn’t match the documented format. See below.';
    rc.append(el('div', head, `notice ${r.ok ? 'ok' : r.error?.busy ? 'warn' : 'bad'}`));
    const rowsData = SECTIONS.map((sec) => {
      const got = r.sections[sec.key];
      const status = !got ? 'not read' : got.problems.length ? '✗ ' + got.problems.join('; ') : got.warnings.length ? '✓ ' + got.warnings.join('; ') : '✓ as documented';
      return [sec.label, status];
    });
    rc.append(table(['Section', 'Result'], rowsData));
    if (r.error) rc.append(el('p', `Error: ${r.error.message}. If the keyboard stops responding, unplug it and plug it back in.`, 'hint'));
  }

  // Remaps and macros
  const s = state.reads?.sections ?? {};
  const remapEl = $('#remap-list');
  remapEl.replaceChildren();
  const allRemaps = [...(s.remap?.value.remaps ?? []), ...(s.remapFn?.value.remaps ?? []).map((m) => ({ ...m, fn: true }))];
  if (!s.remap && !s.remapFn) remapEl.append(el('p', 'Remaps not read.', 'muted'));
  else if (!allRemaps.length) remapEl.append(el('p', 'No keys are remapped.'));
  else {
    remapEl.append(table(['Key', 'Sends', 'Raw'], allRemaps.map((m) => [
      (m.fn ? 'Fn + ' : '') + (KEY_BY_INDEX.has(m.index) ? keyName(KEY_BY_INDEX.get(m.index)) : `slot ${m.index} (not a key on this board)`), m.text, { text: m.slot, cls: 'mono' },
    ])));
  }
  const macroEl = $('#macro-list');
  macroEl.replaceChildren();
  if (s.macros) {
    const ms = s.macros.value.macros;
    macroEl.append(ms.length
      ? table(['Macro', 'Events', 'Key presses'], ms.map((m) => [`Macro ${m.number}`, String(m.events.length), String(m.events.filter((e) => e.kind === 'key down' || e.kind === 'mouse down').length)]))
      : el('p', 'No macros stored.'));
  }
}

// ------------------------------------------------------------------ small DOM helpers

function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

function list(items) {
  const ul = document.createElement('ul');
  for (const t of items) ul.append(el('li', t));
  return ul;
}

function kv(dl, rows) {
  dl.replaceChildren();
  for (const [k, v] of rows) {
    const dd = document.createElement('dd');
    v instanceof Node ? dd.append(v) : (dd.textContent = v);
    dl.append(el('dt', k), dd);
  }
}

function table(head, rows) {
  const wrap = el('div', null, 'table-wrap');
  const t = el('table', null, 'plain');
  const tr = t.createTHead().insertRow();
  for (const h of head) { const th = el('th', h); th.scope = 'col'; tr.append(th); }
  const body = t.createTBody();
  for (const r of rows) {
    const row = body.insertRow();
    for (const c of r) {
      const td = row.insertCell();
      if (typeof c === 'object') { td.textContent = c.text; td.className = c.cls; } else td.textContent = c;
    }
  }
  wrap.append(t);
  return wrap;
}

const hexColor = (rgb) => rgb.map((x) => x.toString(16).padStart(2, '0')).join('').toUpperCase();
const muted = (t) => el('span', t, 'muted');

function colorNode(rgb) {
  const span = document.createElement('span');
  const sw = el('span', null, 'swatch');
  sw.style.background = `rgb(${rgb.join(' ')})`;
  span.append(sw, '#' + hexColor(rgb));
  return span;
}

function levelNode(v, max = 5) {
  const span = document.createElement('span');
  const bars = el('span', null, 'level');
  bars.setAttribute('aria-hidden', 'true');
  for (let i = 1; i <= max; i++) bars.append(el('i', null, i <= v ? 'on' : ''));
  span.append(bars, `${v} of ${max}`);
  return span;
}

// ------------------------------------------------------------------ log tools

function setupCopy() {
  const button = $('#btn-copy-log');
  const run = () => copyLog(button);
  if ('command' in HTMLButtonElement.prototype) {
    // Invoker command; `command` events don't bubble, so listen in the capture phase.
    document.addEventListener('command', (e) => { if (e.command === '--copy-log') run(); }, true);
  } else {
    button.addEventListener('click', run);
  }
}

let copyTimer = 0;
async function copyLog(button) {
  const tip = button.nextElementSibling;
  let ok = true;
  try {
    await navigator.clipboard.writeText(logText());
  } catch {
    ok = false;
  }
  clearTimeout(copyTimer);
  tip.textContent = '';
  requestAnimationFrame(() => { tip.textContent = ok ? 'Copied' : 'Copy failed. Use Save .txt'; });
  copyTimer = setTimeout(() => { tip.textContent = ''; }, 2000);
}

function saveLog() {
  const t = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  download(new Blob([logText()], { type: 'text/plain' }), `f75max-log-${t}.txt`);
}

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ------------------------------------------------------------------ light / dark theme
// Two states, as the toggle shows them: follow the system (nothing stored), or the opposite of the
// system (stored). The inline script in index.html applies a stored choice before the page draws.

const THEME_KEY = 'f75max.colorScheme';

function setupTheme() {
  const meta = document.querySelector('meta[name="color-scheme"]');
  const systemDark = matchMedia('(prefers-color-scheme: dark)');
  const shown = () => (meta.content === 'dark' || (meta.content !== 'light' && systemDark.matches) ? 'dark' : 'light');
  $('#btn-theme').addEventListener('click', () => {
    const target = shown() === 'dark' ? 'light' : 'dark';
    const system = systemDark.matches ? 'dark' : 'light';
    try {
      if (target === system) localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, target);
    } catch { /* storage blocked: still switch for this visit */ }
    meta.content = target === system ? 'light dark' : target;
  });
  window.addEventListener('storage', (e) => {
    if (e.key === THEME_KEY) meta.content = e.newValue ?? 'light dark';
  });
}

// ------------------------------------------------------------------ start (last, so every helper above is defined)

function start() {
  $('#release').textContent = `Version ${RELEASE}`;
  log('INFO', `release ${RELEASE}`);
  window.addEventListener('hashchange', route);
  route();

  if (unsupported) {
    $('#unsupported').hidden = false;
    $('#unsupported').textContent = unsupported;
    for (const b of [$('#btn-connect'), $('#btn-connect-stage')]) b.disabled = true;
    log('ERROR', unsupported);
  } else {
    navigator.hid.addEventListener('connect', (e) => {
      if (e.device.vendorId !== EXPECTED.vendorId) return;
      log('EVENT', `USB connect: "${e.device.productName}" ${hex16(e.device.vendorId)}:${hex16(e.device.productId)}`);
      scheduleRefresh();
    });
    navigator.hid.addEventListener('disconnect', (e) => {
      if (e.device.vendorId !== EXPECTED.vendorId) return;
      log('EVENT', `USB disconnect: "${e.device.productName}" ${hex16(e.device.vendorId)}:${hex16(e.device.productId)}`);
      scheduleRefresh();
    });
    refresh('startup');
  }

  $('#btn-connect').addEventListener('click', connect);
  $('#btn-connect-stage').addEventListener('click', connect);
  $('#btn-refresh').addEventListener('click', readSettings);
  $('#btn-forget').addEventListener('click', forget);
  $('#btn-backup').addEventListener('click', downloadBackup);
  $('#btn-save-log').addEventListener('click', saveLog);
  $('#btn-clear-log').addEventListener('click', () => { clearLog(); log('INFO', 'log cleared'); });
  setupCopy();
  setupTheme();
  $('#btn-home-play').addEventListener('click', () => {
    homePlaying = !homePlaying;
    renderAll();
  });
  initScreenView({ context: screenContext, setBusy, onUploaded, onHistory });
  loadHistory();
  initLightingView({ context: changeContext, setBusy, onApplied: (section, ok, problem) => onWritten('lighting', section, ok, problem) });
  initKeysView({ context: changeContext, setBusy, onWritten });
  initSettingsView({ context: changeContext, setBusy, onWritten });
  renderAll();
}

start();

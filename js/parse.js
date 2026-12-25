// Decoders for the F75 Max's read-back data, with checks against the documented formats.
// Formats from codila125/nova75 (MIT): docs/PROTOCOL.md, docs/FIRMWARE.md and crates/nova75/src,
// with the F75 Max's differences (see README).
// Every parser returns { value, problems, warnings }: `problems` mean the reply doesn't match the
// docs (that section can't be used); `warnings` are oddities that don't affect safety.

import { hex } from './log.js?v=2026.12.25-1';

export const EFFECTS = [
  'Off', 'Static', 'Light on press', 'Dark on press', 'Glittering', 'Falling', 'Colourful', 'Breath',
  'Spectrum', 'Outward', 'Scrolling', 'Rolling', 'Rotating', 'Explode', 'Launch', 'Ripples',
  'Flowing', 'Pulsating', 'Tilt', 'Shuttle',
];
export const USER_LIGHT = 0x80; // per-key "user light" mode

export const SLEEP = ['Never', '1 minute', '5 minutes', '30 minutes'];

const TABLE_LEN = 576; // remap and per-key tables
const isTrailer = (d, at) => d[at] === 0xaa && d[at + 1] === 0x55;
const flag = (b) => b === 0 || b === 1;
/** Flash that was never written reads back as all FF. */
export const isBlank = (d) => d.every((b) => b === 0xff);
const BLANK_NOTE = 'never saved (blank memory)';

// Data the official driver saves ends in an AA 55 trailer. A keyboard that has never been set up
// with the driver still holds its factory data, which has no trailer (00 00). That one pattern is
// accepted, with a note; the values themselves are still checked. Any other trailer is a problem.
const FACTORY_NOTE = 'factory data (never saved by the official driver): no AA 55 trailer';
function checkTrailer(d, at, what, problems, warnings) {
  if (isTrailer(d, at)) return 'saved';
  if (d[at] === 0 && d[at + 1] === 0) {
    warnings.push(FACTORY_NOTE);
    return 'factory';
  }
  problems.push(`${what} trailer is ${hex(d.subarray(at, at + 2))}, expected aa 55`);
  return 'bad';
}

// ---------------------------------------------------------------- device info (04 05)

const KNOWN_VERSIONS = new Set([0x0110, 0x0111]);

export function parseInfo(d) {
  const problems = [];
  const u16 = (at) => d[at] | (d[at + 1] << 8);
  const value = { vid: u16(4), pid: u16(6), version: u16(8) };
  value.versionText = `${value.version >> 8}.${(value.version & 0xff).toString(16).padStart(2, '0')}`; // BCD: 0x0111 is 1.11
  if (value.vid !== 0x0c45) problems.push(`device info VID is 0x${value.vid.toString(16)}, expected 0x0c45`);
  if (value.pid !== 0x800a) problems.push(`device info PID is 0x${value.pid.toString(16)}, expected 0x800a`);
  const warnings = [];
  if (!KNOWN_VERSIONS.has(value.version)) warnings.push(`firmware ${value.versionText}; reading was only confirmed on 1.10 and 1.11`);
  return { value, problems, warnings };
}

// ---------------------------------------------------------------- function settings (04 16)

export function parseSettings(p) {
  const problems = [];
  const warnings = [];
  const trailer = checkTrailer(p, 62, 'settings', problems, warnings);
  // Saved settings start 00 01; factory data starts 00 00. Only accept 00 00 together with no trailer.
  const headerOk = p[0] === 0x00 && (p[1] === 0x01 || (p[1] === 0x00 && trailer === 'factory'));
  if (!headerOk) problems.push(`settings bytes 0–1 are ${hex(p.subarray(0, 2))}, expected 00 01`);
  if (p[6] > 3) problems.push(`unknown sleep code ${p[6]}`);
  if (p[8] < 1 || p[8] > 5) problems.push(`key response level ${p[8]} is outside 1–5`);
  for (const [i, name] of [[2, 'Win lock'], [3, 'Alt+F4 lock'], [4, 'Alt+Tab lock'], [5, 'Fn switch']]) {
    if (!flag(p[i])) problems.push(`${name} byte is ${p[i]}, expected 0 or 1`);
  }
  const value = {
    sleep: p[6],
    sleepText: SLEEP[p[6]] ?? `unknown (${p[6]})`,
    response: p[8],
    blockWin: p[2] === 1,
    blockAltF4: p[3] === 1,
    blockAltTab: p[4] === 1,
    fnSwitch: p[5] === 1,
    factory: trailer === 'factory',
  };
  return { value, problems, warnings };
}

// ---------------------------------------------------------------- lighting effect (04 12)

export function parseLighting(p) {
  const problems = [];
  const warnings = [];
  if (isBlank(p)) {
    return { value: { mode: 0, modeText: EFFECTS[0], color: [0, 0, 0], rainbow: false, brightness: 0, speed: 0, direction: 0, factory: true }, problems, warnings: [BLANK_NOTE] };
  }
  const mode = p[0];
  if (!(mode < EFFECTS.length || mode === USER_LIGHT)) problems.push(`unknown effect id 0x${mode.toString(16)}`);
  const trailer = checkTrailer(p, 14, 'lighting', problems, warnings);
  if (mode !== 0) {
    if (p[9] > 5) problems.push(`brightness ${p[9]} is outside 0–5`);
    if (mode !== USER_LIGHT) {
      if (p[10] > 5) problems.push(`speed ${p[10]} is outside 0–5`);
      if (!flag(p[11])) problems.push(`direction ${p[11]} is not 0 or 1`);
      if (!flag(p[8])) problems.push(`rainbow flag ${p[8]} is not 0 or 1`);
    }
  }
  const value = {
    mode,
    modeText: mode === USER_LIGHT ? 'Per-key colours (user light)' : EFFECTS[mode] ?? `unknown (${mode})`,
    color: [p[1], p[2], p[3]],
    rainbow: p[8] === 1,
    brightness: p[9],
    speed: p[10],
    direction: p[11],
    factory: trailer === 'factory',
  };
  return { value, problems, warnings };
}

// ---------------------------------------------------------------- per-key colours (04 22)

export function parsePerKey(d) {
  const problems = [];
  const warnings = [];
  if (isBlank(d)) return { value: { colors: new Map() }, problems, warnings: [BLANK_NOTE] };
  checkTrailer(d, TABLE_LEN - 2, 'per-key table', problems, warnings);
  const colors = new Map();
  let odd = 0;
  for (let i = 1; i < TABLE_LEN / 4 - 1; i++) {
    const [idx, r, g, b] = d.subarray(i * 4, i * 4 + 4);
    if (idx === i) colors.set(i, [r, g, b]);
    else if (idx !== 0) odd++;
  }
  // Slots that don't carry their own index are ignored by the firmware's format; nova75 treats
  // them as unset. Many would suggest a different layout, so flag that.
  if (odd > 8) problems.push(`${odd} per-key slots hold an unexpected index`);
  if (odd && odd <= 8) warnings.push(`${odd} per-key slot(s) hold an unexpected index (ignored)`);
  return { value: { colors }, problems, warnings };
}

// ---------------------------------------------------------------- key remaps (04 10 normal layer, 04 26 Fn layer)

const MODS = ['L-Ctrl', 'L-Shift', 'L-Alt', 'L-Win', 'R-Ctrl', 'R-Shift', 'R-Alt', 'R-Win'];
const MEDIA = { 0xcd: 'Play/Pause', 0xb7: 'Stop', 0xb6: 'Previous track', 0xb5: 'Next track', 0xe9: 'Volume up', 0xea: 'Volume down', 0xe2: 'Mute', 0x6f: 'Brightness up', 0x70: 'Brightness down' };
const SPECIAL = { '01 01': 'Num Lock', '01 02': 'Caps Lock', '01 04': 'Scroll Lock', '03 01': 'Calculator', '03 ff': 'Lock PC' };

const NAMED_HID = {
  0x28: 'Enter', 0x29: 'Esc', 0x2a: 'Backspace', 0x2b: 'Tab', 0x2c: 'Space', 0x2d: '-', 0x2e: '=', 0x2f: '[',
  0x30: ']', 0x31: '\\', 0x33: ';', 0x34: "'", 0x35: '`', 0x36: ',', 0x37: '.', 0x38: '/', 0x39: 'Caps Lock',
  0x46: 'Print Screen', 0x47: 'Scroll Lock', 0x48: 'Pause', 0x49: 'Insert', 0x4a: 'Home', 0x4b: 'Page Up',
  0x4c: 'Delete', 0x4d: 'End', 0x4e: 'Page Down', 0x4f: '→', 0x50: '←', 0x51: '↓', 0x52: '↑', 0x65: 'Menu',
};

export function hidName(u) {
  if (u >= 0x04 && u <= 0x1d) return String.fromCharCode(65 + u - 0x04);
  if (u >= 0x1e && u <= 0x26) return String(u - 0x1d);
  if (u === 0x27) return '0';
  if (u >= 0x3a && u <= 0x45) return `F${u - 0x39}`;
  return NAMED_HID[u] ?? `HID 0x${u.toString(16).padStart(2, '0')}`;
}

function describeSlot(s) {
  switch (s[0]) {
    case 0x01: return SPECIAL[hex([s[1], s[2]])] ? `${SPECIAL[hex([s[1], s[2]])]}` : null;
    case 0x02: {
      const mods = MODS.filter((_, i) => s[1] & (1 << i));
      const parts = s[2] ? [...mods, hidName(s[2])] : mods;
      return parts.length ? parts.join(' + ') : null;
    }
    case 0x03: return MEDIA[s[1]] ? `Media: ${MEDIA[s[1]]}` : null;
    case 0x05: return `Profile switch (${hex(s)})`;
    case 0x06: return `Run macro ${s[1] + 1} (${['once', `${s[3]}×`, 'on / off', 'while held'][s[2]] ?? hex(s)})`;
    case 0x07: return `Mouse function (${hex(s)})`;
    default: return null;
  }
}

export function parseRemap(d) {
  const problems = [];
  const warnings = [];
  if (isBlank(d)) return { value: { remaps: [] }, problems, warnings: [BLANK_NOTE] };
  checkTrailer(d, TABLE_LEN - 2, 'remap table', problems, warnings);
  const remaps = [];
  for (let i = 0; i < TABLE_LEN / 4 - 1; i++) {
    const s = d.subarray(i * 4, i * 4 + 4);
    if (s[0] === 0) continue;
    const text = describeSlot(s);
    remaps.push({ index: i, slot: hex(s), text: text ?? 'Something this page doesn’t know' });
    if (!text) warnings.push(`remap slot ${i} has an unknown value ${hex(s)}; it is kept as it is`);
  }
  return { value: { remaps }, problems, warnings };
}

// ---------------------------------------------------------------- macros (04 14)

const MACRO_SLOTS = 100;
const HEADER_LEN = MACRO_SLOTS * 4;
const EVENT_KIND = { 0xb0: 'key down', 0x30: 'key up', 0x90: 'mouse down', 0x10: 'mouse up', 0x50: 'delay' };

export function parseMacros(d) {
  // Macro problems don't block other features: they are reported as warnings only.
  const warnings = [];
  const macros = [];
  for (let i = 0; i < MACRO_SLOTS; i++) {
    const s = d.subarray(i * 4, i * 4 + 4);
    if (s.every((b) => b === 0xff) || s.every((b) => b === 0)) continue;
    const start = s[0] | (s[1] << 8);
    if (start < HEADER_LEN || start + 8 > d.length) {
      warnings.push(`macro ${i + 1} points outside the macro area (offset ${start})`);
      continue;
    }
    const count = d[start] | (d[start + 1] << 8);
    if (start + 8 + count * 4 > d.length) {
      warnings.push(`macro ${i + 1} claims ${count} events, more than fit`);
      continue;
    }
    const events = [];
    let unknown = 0;
    for (let e = 0; e < count; e++) {
      const at = start + 8 + e * 4;
      const kind = EVENT_KIND[d[at + 3]];
      if (!kind) unknown++;
      events.push({ delay: d[at] | (d[at + 1] << 8), code: d[at + 2], kind: kind ?? `0x${d[at + 3].toString(16)}` });
    }
    if (unknown) warnings.push(`macro ${i + 1} has ${unknown} event(s) of unknown type`);
    macros.push({ number: i + 1, events });
  }
  return { value: { macros }, problems: [], warnings };
}

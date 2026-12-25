// Macros (04 19 → 04 15), from codila125/nova75 (MIT), crates/nova75/src/macros.rs and
// docs/PROTOCOL.md. The same format works on the F75 Max.
//
// Upload replaces every stored macro. Buffer: 100 header slots of 4 bytes (u16 LE offset of the
// macro's block, 00 00; FF FF FF FF = empty), then per macro a u16 LE event count, 6 zero bytes and
// 4-byte events [delay lo, delay hi, code, flag] (B0 key down, 30 key up, 50 delay; 90/10 mouse
// down/up). Zero padding, then AA 55, to a whole number of 64-byte packets.
//
// Every key event must be followed by a delay of at least 10 ms: without it the keyboard holds the
// first key down for ever. compile() always adds it, as the official driver does.

export const MACRO_BEGIN_OP = 0x19;
export const MACRO_OP = 0x15;
export const MAX_MACROS = 100;
export const MIN_DELAY = 10;
export const MAX_DELAY = 10000;
const SIZE_LIMIT = 2700; // (macros + events) * 8 may not exceed this
const HEADER_LEN = MAX_MACROS * 4;
/** The read-back area (04 14, 48 packets). The page only writes what it can read back to check. */
export const AREA_LEN = 48 * 64;
const DOWN = 0xb0;
const UP = 0x30;
const DELAY = 0x50;
const MOUSE = new Set([0x90, 0x10]);

// ------------------------------------------------------------------ typing text (US layout)

const SHIFTED = { '!': '1', '@': '2', '#': '3', '$': '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0',
  _: '-', '+': '=', '{': '[', '}': ']', '|': '\\', ':': ';', '"': "'", '~': '`', '<': ',', '>': '.', '?': '/' };
const PLAIN = { ' ': 0x2c, '\n': 0x28, '\t': 0x2b, '-': 0x2d, '=': 0x2e, '[': 0x2f, ']': 0x30, '\\': 0x31,
  ';': 0x33, "'": 0x34, '`': 0x35, ',': 0x36, '.': 0x37, '/': 0x38, '0': 0x27 };

/** [hid, shift] for a character, or null when it can't be typed on a US layout. */
export function charKey(ch) {
  if (/^[a-z]$/.test(ch)) return [0x04 + ch.charCodeAt(0) - 97, false];
  if (/^[A-Z]$/.test(ch)) return [0x04 + ch.charCodeAt(0) - 65, true];
  if (/^[1-9]$/.test(ch)) return [0x1e + Number(ch) - 1, false];
  if (ch in PLAIN) return [PLAIN[ch], false];
  if (ch in SHIFTED) return [charKey(SHIFTED[ch])[0], true];
  return null;
}

export const untypeable = (text) => [...new Set([...text].filter((ch) => !charKey(ch)))];

// ------------------------------------------------------------------ steps → events

const ev = (flag, code = 0, ms = 0) => [ms & 0xff, ms >> 8, code, flag];
const modHids = (mods) => [0, 1, 2, 3, 4, 5, 6, 7].filter((i) => mods & (1 << i)).map((i) => 0xe0 + i);

/**
 * Steps → events. Steps: {type: 'text', text}, {type: 'keys', mods, hid} (modifiers and a key,
 * pressed together) or {type: 'wait', ms} (makes the pause after the previous key longer).
 * Every key event is followed by a delay of at least 10 ms.
 */
export function compile(steps) {
  const keyed = []; // [event, delay after it]
  for (const s of steps) {
    if (s.type === 'text') {
      for (const ch of s.text) {
        const k = charKey(ch);
        if (!k) throw new Error(`can’t type “${ch}”`);
        const [hid, shift] = k;
        if (shift) keyed.push([ev(DOWN, 0xe1), MIN_DELAY]);
        keyed.push([ev(DOWN, hid), MIN_DELAY], [ev(UP, hid), MIN_DELAY]);
        if (shift) keyed.push([ev(UP, 0xe1), MIN_DELAY]);
      }
    } else if (s.type === 'keys') {
      const codes = [...modHids(s.mods), ...(s.hid ? [s.hid] : [])];
      if (!codes.length) throw new Error('a key step needs a key');
      for (const c of codes) keyed.push([ev(DOWN, c), MIN_DELAY]);
      for (const c of codes.reverse()) keyed.push([ev(UP, c), MIN_DELAY]);
    } else if (s.type === 'wait') {
      if (!keyed.length) throw new Error('a macro can’t start with a pause');
      keyed[keyed.length - 1][1] = Math.min(MAX_DELAY, Math.max(MIN_DELAY, Math.round(s.ms)));
    }
  }
  return keyed.flatMap(([e, ms]) => [e, ev(DELAY, 0, ms)]);
}

// ------------------------------------------------------------------ buffer

/** Macros as stored: [{index, events: [[4 bytes], …]}, …] from the read-back area. */
export function macrosFromArea(area) {
  const out = [];
  if (!area) return out;
  for (let i = 0; i < MAX_MACROS; i++) {
    const s = area.subarray(i * 4, i * 4 + 4);
    if (s.every((b) => b === 0xff) || s.every((b) => b === 0)) continue;
    const start = s[0] | (s[1] << 8);
    if (start < HEADER_LEN || start + 8 > area.length) continue;
    const count = area[start] | (area[start + 1] << 8);
    if (start + 8 + count * 4 > area.length) continue;
    const events = [];
    for (let e = 0; e < count; e++) events.push(Array.from(area.subarray(start + 8 + e * 4, start + 12 + e * 4)));
    out.push({ index: i, events });
  }
  return out;
}

/** The upload buffer for [{index, events}]. */
export function buildMacroBuffer(macros) {
  const bytes = new Array(HEADER_LEN).fill(0xff);
  for (const m of [...macros].sort((a, b) => a.index - b.index)) {
    if (!m.events.length) continue;
    const at = bytes.length;
    bytes.splice(m.index * 4, 4, at & 0xff, at >> 8, 0, 0);
    bytes.push(m.events.length & 0xff, m.events.length >> 8, 0, 0, 0, 0, 0, 0);
    for (const e of m.events) bytes.push(...e);
  }
  const pad = (64 - ((bytes.length + 2) % 64)) % 64;
  for (let i = 0; i < pad; i++) bytes.push(0);
  bytes.push(0xaa, 0x55);
  return Uint8Array.from(bytes);
}

/** Size in the firmware's units, for "x of 2700". */
export const macroSize = (macros) => {
  const used = macros.filter((m) => m.events.length);
  const slots = used.length ? Math.max(...used.map((m) => m.index)) + 1 : 0;
  return (slots + used.reduce((n, m) => n + m.events.length, 0)) * 8;
};
export { SIZE_LIMIT };

/** Everything wrong with a macro buffer; empty when it is safe to send. */
export function checkMacroBuffer(buf) {
  if (!(buf instanceof Uint8Array) || buf.length % 64 || buf.length < HEADER_LEN + 2) return ['the macro buffer must be whole 64-byte packets'];
  const problems = [];
  if (buf.length > AREA_LEN) problems.push(`the macros take ${buf.length} bytes; this page only sends up to ${AREA_LEN} so it can read them back`);
  if (buf[buf.length - 2] !== 0xaa || buf[buf.length - 1] !== 0x55) problems.push('the trailer must be AA 55');
  const macros = [];
  let end = HEADER_LEN;
  for (let i = 0; i < MAX_MACROS; i++) {
    const s = buf.subarray(i * 4, i * 4 + 4);
    if (s.every((b) => b === 0xff)) continue;
    const start = s[0] | (s[1] << 8);
    if (s[2] || s[3] || start !== end) { problems.push(`macro ${i + 1}: its header slot doesn’t point at the next block`); break; }
    const count = buf[start] | (buf[start + 1] << 8);
    if (!count || buf.subarray(start + 2, start + 8).some((b) => b)) { problems.push(`macro ${i + 1}: bad block header`); break; }
    end = start + 8 + count * 4;
    if (end > buf.length - 2) { problems.push(`macro ${i + 1} runs past the end of the buffer`); break; }
    const events = [];
    for (let e = 0; e < count; e++) events.push(buf.subarray(start + 8 + e * 4, start + 12 + e * 4));
    events.forEach((e, k) => {
      const flag = e[3];
      if (flag === DOWN || flag === UP || MOUSE.has(flag)) {
        const next = events[k + 1];
        if (!next || next[3] !== DELAY || (next[0] | (next[1] << 8)) < MIN_DELAY) {
          problems.push(`macro ${i + 1}, event ${k + 1}: a key or mouse event must be followed by a pause of at least ${MIN_DELAY} ms`);
        }
      } else if (flag !== DELAY) {
        problems.push(`macro ${i + 1}, event ${k + 1}: unknown event type 0x${flag.toString(16)}`);
      }
    });
    macros.push({ index: i, events });
  }
  if (buf.subarray(end, buf.length - 2).some((b) => b)) problems.push('the padding before the trailer must be zero');
  if (macroSize(macros) > SIZE_LIMIT) problems.push(`the macros are too large for the keyboard (${macroSize(macros)} of ${SIZE_LIMIT})`);
  return [...new Set(problems)];
}

// ------------------------------------------------------------------ words

const MOD_NAMES = ['Ctrl', 'Shift', 'Alt', 'Win', 'Right Ctrl', 'Right Shift', 'Right Alt', 'Right Win'];

/** A short readable summary of events, e.g. “types hello”, for lists. */
export function summarize(events, hidName) {
  let text = '';
  let shift = false;
  const parts = [];
  const flush = () => { if (text) parts.push(`“${text}”`); text = ''; };
  for (const e of events) {
    const [lo, hi, code, flag] = e;
    if (flag === DOWN && code === 0xe1) { shift = true; continue; }
    if (flag === UP && code === 0xe1) { shift = false; continue; }
    if (flag === DOWN) {
      const ch = Object.entries({ ...Object.fromEntries('abcdefghijklmnopqrstuvwxyz'.split('').map((c, i) => [c, 0x04 + i])) })
        .find(([, h]) => h === code)?.[0];
      if (ch) text += shift ? ch.toUpperCase() : ch;
      else if (code === 0x2c) text += ' ';
      else if (code >= 0xe0 && code <= 0xe7) { flush(); parts.push(MOD_NAMES[code - 0xe0]); }
      else { flush(); parts.push(hidName(code)); }
    } else if (flag === DELAY && (lo | (hi << 8)) > MIN_DELAY) {
      flush();
      parts.push(`pause ${lo | (hi << 8)} ms`);
    }
  }
  flush();
  return parts.join(', ') || 'empty';
}

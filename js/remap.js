// Key remapping (04 11 normal layer, 04 27 Fn layer), from codila125/nova75 (MIT),
// crates/nova75/src/remap.rs and docs/PROTOCOL.md. The same table works on the F75 Max.
//
// The table is 576 bytes: 144 four-byte slots at key_index * 4, then AA 55 at 574.
// Each send replaces the whole layer; an all-zero slot means "the key's normal job".
// This page only writes the slot types nova75 implements and tested:
//   02 mods hid 00   a key, optionally with modifiers (a bare modifier is 02 <bit> 00 00)
//   03 usage 00 00   a media key
//   06 macro 00 01   run stored macro (0-99) once; 06 macro 01 n runs it n times (the F75 Max's
//                    order: macro, mode, count; the NOVA75's differs)
// Slots of other types are only kept if the keyboard already held them.

import { KEYS, KEY_BY_INDEX, keyName } from './layout.js?v=2026.12.25-1';
import { hidName, isBlank } from './parse.js?v=2026.12.25-1';

export const TABLE_LEN = 576;
export const REMAP_OP = { normal: 0x11, fn: 0x27 };
/** Keys this page won't remap: Fn reaches the Fn layer, so changing it could lock the layer away. */
export const LOCKED = new Set([96]);
/** The firmware ignores changes to Backspace on the Fn layer. */
export const FN_LOCKED = new Set([96, 103]);
export const isLocked = (layer, index) => (layer === 'fn' ? FN_LOCKED : LOCKED).has(index);
export const MAX_LOOPS = 9;

export const MODIFIERS = [
  [0x01, 'Ctrl'], [0x02, 'Shift'], [0x04, 'Alt'], [0x08, 'Win'],
  [0x10, 'Right Ctrl'], [0x20, 'Right Shift'], [0x40, 'Right Alt'], [0x80, 'Right Win'],
];
const MOD_BITS = MODIFIERS.reduce((n, [b]) => n | b, 0);

export const MEDIA = [
  [0xcd, 'Play / pause'], [0xb7, 'Stop'], [0xb6, 'Previous track'], [0xb5, 'Next track'],
  [0xe9, 'Volume up'], [0xea, 'Volume down'], [0xe2, 'Mute'],
  [0x6f, 'Brightness up'], [0x70, 'Brightness down'],
];
const MEDIA_USAGES = new Set(MEDIA.map(([u]) => u));

const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

/** Keys a key can be changed to, grouped for a picker. Each entry: [hid, name]. */
export const TARGETS = [
  ['Letters', range(0x04, 0x1d).map((u) => [u, hidName(u)])],
  ['Numbers', range(0x1e, 0x27).map((u) => [u, hidName(u)])],
  ['Function keys', [...range(0x3a, 0x45).map((u) => [u, hidName(u)]), ...range(0x68, 0x73).map((u) => [u, `F${u - 0x5b}`])]],
  ['Editing', [0x28, 0x29, 0x2a, 0x2b, 0x2c, 0x39, 0x49, 0x4c].map((u) => [u, hidName(u)])],
  ['Navigation', [0x4a, 0x4d, 0x4b, 0x4e, 0x52, 0x51, 0x50, 0x4f].map((u) => [u, ({ 0x52: 'Up', 0x51: 'Down', 0x50: 'Left', 0x4f: 'Right' })[u] ?? hidName(u)])],
  ['Symbols', [0x2d, 0x2e, 0x2f, 0x30, 0x31, 0x33, 0x34, 0x35, 0x36, 0x37, 0x38].map((u) => [u, hidName(u)])],
  ['System', [0x46, 0x47, 0x48, 0x65].map((u) => [u, hidName(u)])],
];
const TARGET_HIDS = new Set(TARGETS.flatMap(([, list]) => list.map(([u]) => u)));
const TARGET_NAME = new Map(TARGETS.flatMap(([, list]) => list));

/** A key's job. `{type: 'default'}`, `{type: 'key', mods, hid}`, `{type: 'media', usage}`,
 *  `{type: 'macro', macro, loops}` or `{type: 'kept', bytes}` (an unknown slot read from the keyboard). */
export function slotFor(a) {
  switch (a.type) {
    case 'key': return [0x02, a.mods, a.hid, 0];
    case 'media': return [0x03, a.usage, 0, 0];
    case 'macro': return a.loops > 1 ? [0x06, a.macro, 0x01, a.loops] : [0x06, a.macro, 0x00, 0x01];
    case 'kept': return Array.from(a.bytes);
    default: return [0, 0, 0, 0];
  }
}

export function actionFromSlot(s) {
  if (s[0] === 0) return { type: 'default' };
  if (s[0] === 0x02 && s[3] === 0 && (s[2] || s[1])) return { type: 'key', mods: s[1], hid: s[2] };
  if (s[0] === 0x03 && MEDIA_USAGES.has(s[1]) && !s[2] && !s[3]) return { type: 'media', usage: s[1] };
  if (s[0] === 0x06 && s[1] < 100 && s[2] === 0x00 && s[3] === 1) return { type: 'macro', macro: s[1], loops: 1 };
  if (s[0] === 0x06 && s[1] < 100 && s[2] === 0x01 && s[3] > 1) return { type: 'macro', macro: s[1], loops: s[3] };
  return { type: 'kept', bytes: Array.from(s) };
}

/** {key index: action} from a remap table read from the keyboard; defaults left out. */
export function actionsFromTable(t) {
  const map = new Map();
  if (!t || isBlank(t)) return map;
  for (const k of KEYS) {
    const a = actionFromSlot(t.subarray(k.index * 4, k.index * 4 + 4));
    if (a.type !== 'default') map.set(k.index, a);
  }
  return map;
}

export function buildRemapTable(map) {
  const t = new Uint8Array(TABLE_LEN);
  for (const [index, a] of map) {
    if (a.type !== 'default') t.set(slotFor(a), index * 4);
  }
  t[TABLE_LEN - 2] = 0xaa;
  t[TABLE_LEN - 1] = 0x55;
  return t;
}

/**
 * Everything wrong with a remap table; empty when it is safe to send. Slots must be on a real key
 * (not a locked one) and of a type this page writes, unless they are exactly what the keyboard already held
 * (`kept`, that layer's table read back from the keyboard).
 */
export function checkRemapTable(t, kept = null, layer = 'normal') {
  if (!(t instanceof Uint8Array) || t.length !== TABLE_LEN) return [`the remap table must be ${TABLE_LEN} bytes`];
  const problems = [];
  if (t[TABLE_LEN - 2] !== 0xaa || t[TABLE_LEN - 1] !== 0x55) problems.push('the trailer must be AA 55');
  for (let i = 0; i < TABLE_LEN / 4 - 1; i++) {
    const s = t.subarray(i * 4, i * 4 + 4);
    if (s.every((b) => b === 0)) continue;
    if (kept && s.every((b, j) => b === kept[i * 4 + j])) continue;
    const where = KEY_BY_INDEX.has(i) ? keyName(KEY_BY_INDEX.get(i)) : `slot ${i}`;
    if (!KEY_BY_INDEX.has(i)) { problems.push(`${where} is not a key on this keyboard`); continue; }
    if (isLocked(layer, i)) { problems.push(`${where} can’t be remapped`); continue; }
    const a = actionFromSlot(s);
    if (a.type === 'key') {
      if (a.mods & ~MOD_BITS) problems.push(`${where}: unknown modifier bits`);
      if (a.hid && !TARGET_HIDS.has(a.hid)) problems.push(`${where}: key code 0x${a.hid.toString(16)} isn’t one this page offers`);
    } else if (a.type === 'macro') {
      if (a.loops > MAX_LOOPS) problems.push(`${where}: ${a.loops} repeats is more than ${MAX_LOOPS}`);
    } else if (a.type !== 'media') {
      problems.push(`${where}: slot ${Array.from(s, (b) => b.toString(16).padStart(2, '0')).join(' ')} is a type this page doesn’t write`);
    }
  }
  return problems;
}

/** Plain words for an action. */
export function describeAction(a) {
  switch (a.type) {
    case 'key': {
      const mods = MODIFIERS.filter(([b]) => a.mods & b).map(([, n]) => n);
      const key = a.hid ? TARGET_NAME.get(a.hid) ?? hidName(a.hid) : null;
      return [...mods, key].filter(Boolean).join(' + ');
    }
    case 'media': return MEDIA.find(([u]) => u === a.usage)?.[1] ?? 'Media key';
    case 'macro': return `Macro ${a.macro + 1}${a.loops > 1 ? ` × ${a.loops}` : ''}`;
    case 'kept': return `Set elsewhere (${a.bytes.map((b) => b.toString(16).padStart(2, '0')).join(' ')})`;
    default: return 'Normal';
  }
}

export const sameAction = (a, b) => slotFor(a).every((x, i) => x === slotFor(b)[i]);

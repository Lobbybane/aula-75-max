// Read everything the keyboard can report, check it against the docs, and build a backup file.
// Read-only: only begin (04 18), apply (04 02) and the read commands are sent.

import { log, hex } from './log.js?v=2026.12.25-1';
import { OP } from './protocol.js?v=2026.12.25-1';
import { parseInfo, parseSettings, parseLighting, parsePerKey, parseRemap, parseMacros } from './parse.js?v=2026.12.25-1';

/** In order: identity first, so a wrong answer stops everything after it. */
export const SECTIONS = [
  { key: 'info', label: 'Device info', op: OP.READ_INFO, packets: 2, parse: parseInfo },
  { key: 'settings', label: 'Function settings', op: OP.READ_SETTINGS, packets: 1, parse: parseSettings },
  { key: 'lighting', label: 'Lighting effect', op: OP.READ_LIGHT, packets: 1, parse: parseLighting },
  { key: 'perkey', label: 'Per-key colours', op: OP.READ_PERKEY, packets: 9, parse: parsePerKey },
  { key: 'remap', label: 'Key remaps (normal layer)', op: OP.READ_REMAP, packets: 9, parse: parseRemap },
  { key: 'remapFn', label: 'Key remaps (Fn layer)', op: OP.READ_REMAP_FN, packets: 9, parse: parseRemap },
  { key: 'macros', label: 'Macros', op: OP.READ_MACRO, packets: 48, parse: parseMacros },
];

/**
 * @param {import('./protocol.js').F75Max} kb
 * @param {(done: number, total: number, label: string) => void} onProgress
 * `identityBad` means the keyboard says it is something else: nothing may be written then.
 * @returns {Promise<{ok: boolean, identityBad: boolean, sections: object, problems: string[], warnings: string[], error?: Error}>}
 */
export async function readAll(kb, onProgress) {
  const result = { ok: false, identityBad: false, sections: {}, problems: [], warnings: [], readAt: new Date() };
  const totalPackets = SECTIONS.reduce((n, s) => n + s.packets, 0);
  let done = 0;
  for (const s of SECTIONS) {
    onProgress(done, totalPackets, s.label);
    let data;
    try {
      let n = 0;
      data = await kb.read(s.op, s.packets, () => onProgress(done + Math.min(++n, s.packets), totalPackets, s.label));
    } catch (err) {
      result.error = err;
      result.problems.push(`${s.label}: ${err.message}`);
      log('ERROR', `${s.label} read failed: ${err.message}. Stopped; no further commands sent.`);
      return result;
    }
    const parsed = s.parse(data);
    result.sections[s.key] = { ...parsed, raw: data };
    for (const p of parsed.problems) result.problems.push(`${s.label}: ${p}`);
    for (const w of parsed.warnings) result.warnings.push(`${s.label}: ${w}`);
    for (const p of parsed.problems) log('ERROR', `${s.label}: ${p}`);
    for (const w of parsed.warnings) log('WARN', `${s.label}: ${w}`);
    if (!parsed.problems.length) log('INFO', `${s.label}: reply matches the documented format`);
    done += s.packets;
    if (s.key === 'info' && parsed.problems.length) {
      result.identityBad = true;
      log('ERROR', `${s.label} isn’t an F75 Max’s. Stopped; no further commands sent.`);
      return result;
    }
  }
  onProgress(totalPackets, totalPackets, 'done');
  result.ok = !result.problems.length;
  return result;
}

/** Plain JSON backup of every raw read, one hex line per 64-byte packet, plus decoded values. */
export function buildBackup(device, result) {
  const sections = {};
  for (const s of SECTIONS) {
    const sec = result.sections[s.key];
    if (!sec) continue;
    const packets = [];
    for (let i = 0; i < sec.raw.length; i += 64) packets.push(hex(sec.raw.subarray(i, i + 64)));
    sections[s.key] = {
      label: s.label,
      readCommand: hex([0x04, s.op]),
      packets,
      decoded: toJson(sec.value),
      problems: sec.problems,
      warnings: sec.warnings,
    };
  }
  return {
    format: 'f75max-configurator-backup',
    formatVersion: 1,
    createdAt: result.readAt.toISOString(),
    createdBy: 'aula-75-max configurator',
    device: {
      productName: device.productName,
      vendorId: '0x' + device.vendorId.toString(16).padStart(4, '0'),
      productId: '0x' + device.productId.toString(16).padStart(4, '0'),
      firmware: result.sections.info?.value.versionText ?? null,
    },
    notIncluded: [
      'Screen image or animation: the keyboard has no command to read it back',
    ],
    sections,
  };
}

function toJson(v) {
  return JSON.parse(JSON.stringify(v, (_, x) => (x instanceof Map ? Object.fromEntries(x) : x)));
}

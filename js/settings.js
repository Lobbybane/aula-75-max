// Function settings (04 17) and the screen clock (04 28), from codila125/nova75 (MIT),
// crates/nova75/src/settings.rs and clock.rs, and docs/PROTOCOL.md. On the F75 Max the Win and
// Alt+Tab locks are the other way round (mohin7/aula-f75max, w33ble/aula-f75-max-control).
//
// Settings packet: 0-1 00 01 | 2 block Win | 3 block Alt+F4 | 4 block Alt+Tab | 5 Fn switch
//                  | 6 sleep (0 never, 1 = 1 min, 2 = 5 min, 3 = 30 min) | 8 key response 1-5 | 62-63 AA 55
// Clock packet:    0 00 | 1 profile 01 | 2 5A | 3 year-2000 | 4 month | 5 day | 6 hour | 7 minute
//                  | 8 second | 9 00 | 10 weekday (0 = Sunday) | 62-63 AA 55

import { SLEEP } from './parse.js?v=2026.12.25-1';

export const SETTINGS_OP = 0x17;
export const CLOCK_OP = 0x28;
export { SLEEP };

const flag = (b) => b === 0 || b === 1;

/** The settings packet. `s` is parseSettings()'s value (or the same shape). */
export function buildSettingsPacket(s) {
  const p = new Uint8Array(64);
  p[1] = 0x01;
  p[2] = s.blockWin ? 1 : 0;
  p[3] = s.blockAltF4 ? 1 : 0;
  p[4] = s.blockAltTab ? 1 : 0;
  p[5] = s.fnSwitch ? 1 : 0;
  p[6] = s.sleep;
  p[8] = s.response;
  p[62] = 0xaa;
  p[63] = 0x55;
  return p;
}

/** Everything wrong with a settings packet; empty when it is safe to send. */
export function checkSettingsPacket(p) {
  if (!(p instanceof Uint8Array) || p.length !== 64) return ['the settings packet must be 64 bytes'];
  const problems = [];
  if (p[0] !== 0 || p[1] !== 1) problems.push('bytes 0–1 must be 00 01');
  for (const i of [2, 3, 4, 5]) if (!flag(p[i])) problems.push(`byte ${i} must be 0 or 1`);
  if (p[6] > 3) problems.push(`sleep code ${p[6]} is not 0–3`);
  if (p[7] !== 0) problems.push('byte 7 must be zero');
  if (p[8] < 1 || p[8] > 5) problems.push(`key response ${p[8]} is outside 1–5`);
  if (p.subarray(9, 62).some((b) => b)) problems.push('bytes 9–61 must be zero');
  if (p[62] !== 0xaa || p[63] !== 0x55) problems.push('the trailer must be AA 55');
  return problems;
}

/** The clock packet for a local date and time. */
export function buildClockPacket(d = new Date()) {
  const p = new Uint8Array(64);
  p[1] = 0x01;
  p[2] = 0x5a;
  p[3] = d.getFullYear() - 2000;
  p[4] = d.getMonth() + 1;
  p[5] = d.getDate();
  p[6] = d.getHours();
  p[7] = d.getMinutes();
  p[8] = d.getSeconds();
  p[10] = d.getDay();
  p[62] = 0xaa;
  p[63] = 0x55;
  return p;
}

/** Everything wrong with a clock packet; empty when it is safe to send. */
export function checkClockPacket(p) {
  if (!(p instanceof Uint8Array) || p.length !== 64) return ['the clock packet must be 64 bytes'];
  const problems = [];
  const ranges = [[3, 0, 255, 'year'], [4, 1, 12, 'month'], [5, 1, 31, 'day'], [6, 0, 23, 'hour'], [7, 0, 59, 'minute'], [8, 0, 59, 'second'], [10, 0, 6, 'weekday']];
  if (p[0] !== 0 || p[1] !== 1 || p[2] !== 0x5a || p[9] !== 0) problems.push('bytes 0–2 must be 00 01 5A and byte 9 zero');
  for (const [i, lo, hi, name] of ranges) if (p[i] < lo || p[i] > hi) problems.push(`${name} ${p[i]} is outside ${lo}–${hi}`);
  if (p.subarray(11, 62).some((b) => b)) problems.push('bytes 11–61 must be zero');
  if (p[62] !== 0xaa || p[63] !== 0x55) problems.push('the trailer must be AA 55');
  return problems;
}

/** Same settings? (compares the bytes that would be sent) */
export const sameSettings = (a, b) => buildSettingsPacket(a).every((x, i) => x === buildSettingsPacket(b)[i]);

// The F75 Max's built-in backlight effects (04 13), from codila125/nova75 (MIT),
// crates/nova75/src/light.rs and docs/PROTOCOL.md. The same packet works on the F75 Max (several projects).
//
// Data packet: 0 effect | 1-3 R G B | 8 rainbow | 9 brightness | 10 speed | 11 direction | 14-15 AA 55.
// Only effects 0–19 are sent; per-key mode (0x80) and real-time lighting are not part of this tool.

import { EFFECTS } from './parse.js?v=2026.12.25-1';

export const LIGHT_OP = 0x13;
export const FINALIZE_OP = 0xf0;
export const MAX_LEVEL = 5;

/**
 * The effects, in firmware order (id = index), with a friendly name and what the controls do.
 * `group`: steady, moving or typing (reacts to key presses). `speed` and `direction` say whether
 * those settings are shown; the keyboard stores them either way.
 */
export const EFFECT_INFO = [
  { id: 0, name: 'Off', group: 'off', about: 'Backlight off.', speed: false, direction: false, colour: false },
  { id: 1, name: 'Static', group: 'steady', about: 'One steady colour.', speed: false, direction: false, colour: true },
  { id: 2, name: 'Light on press', group: 'typing', about: 'Keys light up when you press them.', speed: true, direction: false, colour: true },
  { id: 3, name: 'Dark on press', group: 'typing', about: 'Keys go dark when you press them.', speed: true, direction: false, colour: true },
  { id: 4, name: 'Glittering', group: 'moving', about: 'Random keys sparkle.', speed: true, direction: false, colour: true },
  { id: 5, name: 'Falling', group: 'moving', about: 'Lights drift across the keys.', speed: true, direction: false, colour: true },
  { id: 6, name: 'Colourful', group: 'steady', about: 'Steady multicolour.', speed: false, direction: false, colour: true },
  { id: 7, name: 'Breath', group: 'steady', about: 'Slowly fades in and out.', speed: true, direction: false, colour: true },
  { id: 8, name: 'Spectrum', group: 'moving', about: 'The whole board cycles through colours.', speed: true, direction: false, colour: true },
  { id: 9, name: 'Outward', group: 'moving', about: 'Waves spread out from the centre.', speed: true, direction: true, colour: true },
  { id: 10, name: 'Scrolling', group: 'moving', about: 'Bands scroll across the board.', speed: true, direction: true, colour: true },
  { id: 11, name: 'Rolling', group: 'moving', about: 'A rolling rainbow wave. The factory effect.', speed: true, direction: true, colour: true },
  { id: 12, name: 'Rotating', group: 'moving', about: 'Colours turn around the board.', speed: true, direction: true, colour: true },
  { id: 13, name: 'Explode', group: 'typing', about: 'Bursts out from each key you press.', speed: true, direction: false, colour: true },
  { id: 14, name: 'Launch', group: 'typing', about: 'Shoots up from each key you press.', speed: true, direction: false, colour: true },
  { id: 15, name: 'Ripples', group: 'typing', about: 'Ripples spread from each key you press.', speed: true, direction: false, colour: true },
  { id: 16, name: 'Flowing', group: 'moving', about: 'Colours flow across the board.', speed: true, direction: true, colour: true },
  { id: 17, name: 'Pulsating', group: 'moving', about: 'Pulses brighter and dimmer.', speed: true, direction: false, colour: true },
  { id: 18, name: 'Tilt', group: 'moving', about: 'A tilted wave sweeps across.', speed: true, direction: true, colour: true },
  { id: 19, name: 'Shuttle', group: 'moving', about: 'A band moves back and forth.', speed: true, direction: true, colour: true },
];
if (EFFECT_INFO.length !== EFFECTS.length) throw new Error('lighting: effect list out of step with parse.js');

export const GROUPS = [
  ['steady', 'Steady'],
  ['moving', 'Moving'],
  ['typing', 'Reacts to typing'],
  ['off', 'Lights off'],
];

/** The factory look (nova75's EffectConfig::default): rainbow Rolling, brightness 5, speed 3. */
export const FACTORY = Object.freeze({ mode: 11, color: [255, 255, 255], rainbow: true, brightness: 5, speed: 3, direction: 0 });

const inLevel = (v) => Number.isInteger(v) && v >= 0 && v <= MAX_LEVEL;

/** The 64-byte data packet for a setting. Parameters are zero for Off, as in nova75. */
export function buildLightPacket(cfg) {
  const p = new Uint8Array(64);
  p[0] = cfg.mode;
  if (cfg.mode !== 0) {
    p.set(cfg.color, 1);
    p[8] = cfg.rainbow ? 1 : 0;
    p[9] = cfg.brightness;
    p[10] = cfg.speed;
    p[11] = cfg.direction;
  }
  p[14] = 0xaa;
  p[15] = 0x55;
  return p;
}

/** Everything wrong with a lighting data packet; empty when it is safe to send. */
export function checkLightPacket(p) {
  const problems = [];
  if (!(p instanceof Uint8Array) || p.length !== 64) return ['the lighting packet must be 64 bytes'];
  if (!(p[0] < EFFECT_INFO.length)) problems.push(`effect id ${p[0]} is not one of the built-in effects 0–19`);
  if (p[8] > 1) problems.push(`rainbow flag ${p[8]} is not 0 or 1`);
  if (!inLevel(p[9])) problems.push(`brightness ${p[9]} is outside 0–5`);
  if (!inLevel(p[10])) problems.push(`speed ${p[10]} is outside 0–5`);
  if (p[11] > 1) problems.push(`direction ${p[11]} is not 0 or 1`);
  if (p.subarray(4, 8).some((b) => b) || p[12] || p[13]) problems.push('reserved bytes 4–7 and 12–13 must be zero');
  if (p[14] !== 0xaa || p[15] !== 0x55) problems.push('the trailer must be AA 55');
  if (p.subarray(16).some((b) => b)) problems.push('bytes 16–63 must be zero');
  if (p[0] === 0 && p.subarray(1, 14).some((b) => b)) problems.push('Off must carry no settings');
  return problems;
}

/** Does the stored packet (read back with 04 12) hold what was sent? Compares bytes 0–15. */
export function sameLightPacket(sent, stored) {
  return sent.subarray(0, 16).every((b, i) => b === stored[i]);
}

/** A setting from parseLighting()'s value, or the factory look when there is nothing usable. */
export function settingFrom(L) {
  if (!L || L.factory || !(L.mode < EFFECT_INFO.length)) return { ...FACTORY };
  if (L.mode === 0) return { ...FACTORY, mode: 0 };
  return {
    mode: L.mode,
    color: L.color.slice(),
    rainbow: L.rainbow,
    brightness: Math.min(MAX_LEVEL, L.brightness),
    speed: Math.min(MAX_LEVEL, L.speed),
    direction: L.direction ? 1 : 0,
  };
}

export const sameSetting = (a, b) => sameLightPacket(buildLightPacket(a), buildLightPacket(b));

// A rough, simulated idea of each built-in lighting effect, drawn on a keyboard picture from
// keyboard.js. Shared by the Lighting page and the home page. The keyboard draws its own version;
// effects that react to typing are shown with a made-up key press about once a second.

import { repaintKeyboard } from './keyboard.js?v=2026.12.25-1';
import { MAX_LEVEL } from './lighting.js?v=2026.12.25-1';

const STILL = new Set([0, 1, 6]); // off, static, rainbow wheel: nothing moves

/** Whether an effect changes over time (and so needs a running preview and a pause button). */
export function isAnimated(mode) {
  return mode < 20 && !STILL.has(mode);
}

/**
 * Paint `el`'s keyboard as effect `c` ({mode, rainbow, color, brightness, speed, direction}) looks
 * `seconds` after it started.
 */
export function paintEffect(el, c, seconds) {
  const t = seconds * (0.35 + c.speed * 0.25) * (c.direction ? -1 : 1);
  const tp = seconds * (0.35 + c.speed * 0.25); // for effects without a direction
  const press = pressAt(tp);
  const glow = c.mode === 0 ? 0 : 0.12 + (c.brightness / MAX_LEVEL) * 0.88;
  repaintKeyboard(el, (k) => {
    const out = pattern(c.mode, k, t, tp, press);
    if (!out) return undefined;
    const [hue, v] = out;
    const forceRainbow = c.mode === 6 || c.mode === 8;
    const rgb = c.rainbow || forceRainbow ? hueRgb(hue) : c.color;
    return rgb.map((x) => x * Math.max(0, Math.min(1, v)));
  }, glow);
}

const wave = (p) => 0.5 + 0.5 * Math.cos(2 * Math.PI * p);
const hash = (a, b) => {
  let h = (a * 374761393 + b * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

/** A simulated key press every 0.9 s (scaled by speed), for the effects that react to typing. */
function pressAt(t) {
  const slot = Math.floor(t / 0.9);
  return { x: 0.1 + hash(slot, 7) * 0.75, y: 0.25 + hash(slot, 11) * 0.7, age: t - slot * 0.9 };
}

/** [hue 0–1, intensity 0–1] for a key, or null when unlit. x and y run 0–1 across the board. */
function pattern(mode, k, t, tp, press) {
  const { x, y } = k;
  const dx = (x - press.x) * 15;
  const dy = (y - press.y) * 5;
  const d = Math.hypot(dx, dy);
  const near = d < 0.6;
  switch (mode) {
    case 0: return null;
    case 1: return [x, 1];
    case 2: return near ? [x, Math.max(0, 1 - press.age / 0.8)] : null;
    case 3: return [x, near ? Math.min(1, press.age / 0.8) : 1];
    case 4: { // glittering: keys fade in and out at random, never faster than about 2 a second
      const slot = Math.floor(tp * 1.5 + hash(k.index, 3));
      const on = hash(k.index, slot) < 0.3;
      return [hash(k.index, slot + 1), on ? 0.15 + 0.85 * Math.sin(Math.PI * ((tp * 1.5 + hash(k.index, 3)) % 1)) : 0.1];
    }
    case 5: return [x + hash(k.index, 5) * 0.3, 0.2 + 0.8 * wave(tp * 0.4 + hash(k.index, 9))];
    case 6: return [x, 1];
    case 7: return [x, 0.08 + 0.92 * wave(tp * 0.35)];
    case 8: return [tp * 0.12, 1];
    case 9: { const p = Math.hypot((x - 0.5) * 3, (y - 0.5)) - t * 0.4; return [p, 0.25 + 0.75 * wave(p * 2)]; }
    case 10: { const p = x - t * 0.3; return [p, 0.15 + 0.85 * wave(p * 2)]; }
    case 11: return [x - t * 0.3, 1];
    case 12: return [Math.atan2((y - 0.5) * 0.4, x - 0.5) / (2 * Math.PI) - t * 0.25, 1];
    case 13: case 15: { // explode / ripples: a ring growing from the pressed key
      const r = press.age * 9;
      const ring = Math.exp(-(((d - r) / (mode === 13 ? 1.2 : 0.7)) ** 2)) * Math.max(0, 1 - press.age / 0.9);
      return ring > 0.05 || near ? [x, near ? 1 : ring] : null;
    }
    case 14: { // launch: shoots up the pressed key's column
      const col = Math.abs(dx) < 0.7;
      const rise = (press.y - y) * 5;
      const v = col && rise >= 0 ? Math.max(0, 1 - Math.abs(rise - press.age * 7) / 1.2) : 0;
      return v > 0.05 || near ? [x, near ? 1 : v] : null;
    }
    case 16: return [(x + y) * 0.6 - t * 0.3, 1];
    case 17: return [x, 0.2 + 0.8 * wave(tp * 0.7)];
    case 18: { const p = x * 0.8 - y * 0.4 - t * 0.35; return [p, 0.2 + 0.8 * wave(p * 1.5)]; }
    case 19: { const pos = 0.5 + 0.5 * Math.sin(t * 1.2); return [x, 0.05 + Math.exp(-(((x - pos) / 0.12) ** 2))]; }
    default: return [x, 1];
  }
}

export function hueRgb(h) {
  const hue = ((h % 1) + 1) % 1 * 360;
  const f = (n) => {
    const k = (n + hue / 60) % 6;
    return 255 * (1 - Math.max(0, Math.min(k, 4 - k, 1)));
  };
  return [f(5), f(3), f(1)];
}


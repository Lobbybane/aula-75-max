// Draws the F75 Max. Key centres come from the official driver's layout (via nova75), on a grid
// 16 key-units wide; the square screen and the knob sit in the top-right corner, right of F12.

import { KEYS, KEY_BY_INDEX } from './layout.js?v=2026.12.25-1';

const BOARD_W = 16;
const ROW_TOP = [0, 1.25, 2.25, 3.25, 4.25, 5.25];
const BOARD_H = 6.25;
const SCREEN = { left: 13.92, top: 0, w: 1.1, h: 1.1 }; // 128 × 128 is square
const KNOB = { left: 15.12, top: 0.12, w: 0.86, h: 0.86 };

const pct = (v, of) => `${(v / of) * 100}%`;

// Keycap legends: shifted symbol over the base one, and short names for the nav keys.
const CAP = {
  '~`': '~\n`', '_-': '_\n-', '+=': '+\n=', '{[': '{\n[', '}}': '}\n]', '|\\': '|\n\\', ':;': ':\n;', '"\'': '"\n\'',
  ',<': '<\n,', '.>': '>\n.', '/?': '?\n/', 'page up': 'PgUp', 'page down': 'PgDn', 'del': 'Del', 'end': 'End',
  'CapsLock': 'Caps Lock', 'Backspace': 'Backspace',
};
function capText(label) {
  if (CAP[label]) return CAP[label];
  if (/^[!@#$%^&*()]\d$/.test(label)) return `${label[0]}\n${label[1]}`;
  return label.replace(/_[LR]$/, '');
}

/**
 * @param {HTMLElement} el container
 * @param {(key) => ({color?: number[], title?: string})} paint per-key colour; no colour = unlit
 * @param {{brightness?: number, screenLabel?: string, screen?: Node, buttons?: boolean}} [opts] brightness
 *   0–1 scales the glow; `screen` is shown on the screen in place of the label; `buttons` makes each
 *   key a button (for pages where you pick a key)
 */
export function renderKeyboard(el, paint, opts = {}) {
  const board = document.createElement('div');
  board.className = 'kb';
  board.style.setProperty('--glow', String(opts.brightness ?? 1));
  const plate = document.createElement('div');
  plate.className = 'kb-plate';
  plate.style.aspectRatio = `${BOARD_W} / ${BOARD_H}`;

  for (const k of KEYS) {
    const look = paint(k) ?? {};
    const key = document.createElement(opts.buttons ? 'button' : 'div');
    if (opts.buttons) key.type = 'button';
    key.className = 'kb-key';
    key.dataset.index = String(k.index);
    const left = k.x * 15 + 0.5 - k.w / 2;
    Object.assign(key.style, {
      left: pct(left, BOARD_W), top: pct(ROW_TOP[k.row], BOARD_H),
      width: pct(k.w, BOARD_W), height: pct(1, BOARD_H),
    });
    const cap = document.createElement('span');
    cap.textContent = capText(k.label);
    key.append(cap);
    light(key, look.color);
    key.title = look.title ?? k.label;
    plate.append(key);
  }

  const screen = document.createElement('div');
  screen.className = 'kb-screen';
  Object.assign(screen.style, {
    left: pct(SCREEN.left, BOARD_W), top: pct(SCREEN.top, BOARD_H),
    width: pct(SCREEN.w, BOARD_W), height: pct(SCREEN.h, BOARD_H),
  });
  const label = document.createElement('span');
  if (opts.screen) label.append(opts.screen);
  else label.textContent = opts.screenLabel ?? 'Screen';
  screen.append(label);
  plate.append(screen);

  const knob = document.createElement('div');
  knob.className = 'kb-knob';
  knob.setAttribute('aria-hidden', 'true');
  Object.assign(knob.style, {
    left: pct(KNOB.left, BOARD_W), top: pct(KNOB.top, BOARD_H),
    width: pct(KNOB.w, BOARD_W), height: pct(KNOB.h, BOARD_H),
  });
  plate.append(knob);

  board.append(plate);
  el.replaceChildren(board);
}

function light(key, color) {
  if (color && color.some((c) => c > 0)) {
    key.style.setProperty('--key-rgb', color.map(Math.round).join(' '));
    key.dataset.lit = '';
  } else {
    delete key.dataset.lit;
  }
}

/**
 * Recolour a keyboard drawn by renderKeyboard() without rebuilding it (for animated previews).
 * @param {HTMLElement} el the same container
 * @param {(key) => number[] | undefined} colorOf per-key colour; nothing = unlit
 */
export function repaintKeyboard(el, colorOf, brightness = 1) {
  const board = el.querySelector('.kb');
  if (!board) return;
  board.style.setProperty('--glow', String(brightness));
  for (const node of board.querySelectorAll('.kb-key')) {
    light(node, colorOf(KEY_BY_INDEX.get(Number(node.dataset.index))));
  }
}

/** Rainbow colour for a key, by its position from left to right. */
export function rainbowAt(x) {
  const h = x * 300;
  const f = (n) => {
    const k = (n + h / 60) % 6;
    return Math.round(255 * (1 - Math.max(0, Math.min(k, 4 - k, 1))));
  };
  return [f(5), f(3), f(1)];
}

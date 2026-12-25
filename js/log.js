// Packet and event log. Kept in memory as plain records so it can be copied or saved as text.
//
// Kinds: TX (sent to the keyboard), RX (received), INFO, EVENT (USB connect/disconnect), WARN, ERROR.

const entries = [];
let listEl = null;
let countEl = null;

export const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' ');
export const hex16 = (n) => '0x' + n.toString(16).toUpperCase().padStart(4, '0');

export function initLog(list, count) {
  listEl = list;
  countEl = count;
}

function stamp(d) {
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

/**
 * Add a log entry.
 * @param {'TX'|'RX'|'INFO'|'EVENT'|'WARN'|'ERROR'} kind
 * @param {string} msg
 * @param {{iface?: string, bytes?: ArrayLike<number>}} [opts]
 */
export function log(kind, msg, { iface, bytes } = {}) {
  const e = { time: new Date(), kind, iface, msg, bytes: bytes ? Uint8Array.from(bytes) : null };
  entries.push(e);
  if (kind === 'ERROR') console.error(msg);
  render(e);
}

// New entries are drawn once per animation frame, so a long upload (one line per page) stays smooth.
let queued = [];
let scheduled = false;
function render(e) {
  if (!listEl) return;
  queued.push(e);
  if (!scheduled) {
    scheduled = true;
    requestAnimationFrame(flush);
  }
}

function flush() {
  scheduled = false;
  const batch = queued;
  queued = [];
  const nearBottom = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight < 40;
  const frag = document.createDocumentFragment();
  for (const e of batch) {
    const li = document.createElement('li');
    li.dataset.kind = e.kind;
    const t = document.createElement('span');
    t.className = 't';
    t.textContent = stamp(e.time) + ' ';
    const k = document.createElement('span');
    k.className = 'k';
    k.textContent = e.kind;
    li.append(t, k, ' ', (e.iface ? `[${e.iface}] ` : '') + e.msg);
    if (e.bytes) {
      const b = document.createElement('span');
      b.className = 'b';
      b.textContent = hex(e.bytes);
      li.append(b);
    }
    frag.append(li);
  }
  listEl.append(frag);
  if (nearBottom) listEl.scrollTop = listEl.scrollHeight;
  countEl.textContent = `${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}`;
}

function format(e) {
  const head = `${stamp(e.time)} ${e.kind.padEnd(5)} ${e.iface ? `[${e.iface}] ` : ''}${e.msg}`;
  return e.bytes ? `${head}\n      ${hex(e.bytes)}` : head;
}

export function logText() {
  const header = [
    `F75 Max Configurator log, saved ${new Date().toISOString()}`,
    `Page: ${location.origin}${location.pathname}`,
    `Browser: ${navigator.userAgent}`,
    '',
  ];
  return header.concat(entries.map(format)).join('\n');
}

export function clearLog() {
  entries.length = 0;
  queued = [];
  if (listEl) listEl.replaceChildren();
  if (countEl) countEl.textContent = '0 entries';
}

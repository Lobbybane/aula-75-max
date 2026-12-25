// WebHID helpers: summarise what the browser exposes for each interface of the keyboard.
// Nothing in this file sends data to the device.

import { log, hex16 } from './log.js?v=2026.12.25-1';
import { EXPECTED } from './identity.js?v=2026.12.25-1';

/** Size in bytes of one report, from its descriptor items (excludes the report-ID byte). */
export const reportBytes = (report) =>
  (report.items ?? []).reduce((n, it) => n + it.reportSize * it.reportCount, 0) / 8;

const summariseReports = (list) => (list ?? []).map((r) => ({ id: r.reportId, bytes: reportBytes(r) }));

function flatten(collections, depth = 0, out = []) {
  for (const c of collections ?? []) {
    out.push({
      depth,
      usagePage: c.usagePage,
      usage: c.usage,
      type: c.type,
      input: summariseReports(c.inputReports),
      output: summariseReports(c.outputReports),
      feature: summariseReports(c.featureReports),
    });
    flatten(c.children, depth + 1, out);
  }
  return out;
}

/** Plain-object summary of one HIDDevice (one USB interface, as the browser presents it). */
export function describe(dev) {
  const collections = flatten(dev.collections);
  return {
    productName: dev.productName,
    vendorId: dev.vendorId,
    productId: dev.productId,
    opened: dev.opened,
    collections,
    role: roleOf(collections),
  };
}

/** Which documented interface this is, judged by its vendor usage page. */
export function roleOf(collections) {
  const pages = new Set(collections.map((c) => c.usagePage));
  if (pages.has(EXPECTED.config.usagePage)) return 'config';
  if (pages.has(EXPECTED.lcd.usagePage)) return 'lcd';
  return 'other';
}

export const ROLE_LABEL = {
  config: 'Configuration (interface 3)',
  lcd: 'Screen data (interface 2)',
  other: 'Standard HID (keyboard / media / mouse)',
};
export const ROLE_TAG = { config: 'cfg', lcd: 'lcd', other: 'std' };

export function reportsText(list) {
  return list.length ? list.map((r) => `id ${r.id}: ${r.bytes} B`).join(', ') : 'none';
}

export function collectionText(c) {
  const parts = [
    `${'  '.repeat(c.depth)}page ${hex16(c.usagePage)} usage ${hex16(c.usage)}`,
    `in: ${reportsText(c.input)}`,
    `out: ${reportsText(c.output)}`,
    `feature: ${reportsText(c.feature)}`,
  ];
  return parts.join(' · ');
}

/** Write a full description of every interface to the log, so a pasted log carries it. */
export function logDescription(devs) {
  for (const d of devs) {
    const info = describe(d);
    log('INFO', `interface: "${info.productName}" ${hex16(info.vendorId)}:${hex16(info.productId)} role=${info.role} opened=${info.opened}`, { iface: ROLE_TAG[info.role] });
    if (!info.collections.length) log('INFO', '  (no collections visible to the browser)', { iface: ROLE_TAG[info.role] });
    for (const c of info.collections) log('INFO', '  ' + collectionText(c), { iface: ROLE_TAG[info.role] });
  }
}

/**
 * Open the vendor interfaces so their input reports can be logged.
 * Opening sends nothing to the keyboard. Returns the list of devices that failed to open.
 */
export async function openVendorInterfaces(devs) {
  const failed = [];
  for (const d of devs) {
    const role = roleOf(flatten(d.collections));
    if (role === 'other') continue;
    const tag = ROLE_TAG[role];
    if (!d.opened) {
      try {
        await d.open();
        log('INFO', 'opened interface (nothing sent)', { iface: tag });
      } catch (err) {
        failed.push({ device: d, role, error: err });
        log('ERROR', `could not open interface: ${err.name}: ${err.message}`, { iface: tag });
        continue;
      }
    }
    if (!listening.has(d)) {
      listening.add(d);
      d.addEventListener('inputreport', (e) => {
        if (muted.has(d)) return; // a screen upload logs its own replies
        const bytes = new Uint8Array(e.data.buffer, e.data.byteOffset, e.data.byteLength);
        log('RX', `input report id ${e.reportId} (${bytes.length} B)`, { iface: tag, bytes });
      });
    }
  }
  return failed;
}

const listening = new WeakSet();
const muted = new WeakSet();

/** Stop the general input-report log for `dev` until the returned function is called. */
export function muteInput(dev) {
  muted.add(dev);
  return () => muted.delete(dev);
}

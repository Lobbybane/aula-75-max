// What a wired AULA F75 Max looks like (from several F75 Max projects, see README), and the checks
// that compare a connected device against it. If anything here fails, the app stops:
// nothing is read or written.

export const EXPECTED = {
  vendorId: 0x0c45, // Sonix / Microdia
  productId: 0x800a, // shared by several Sonix-based AULA boards (the NOVA75 too), so the name matters too
  // Chrome shows the USB product string ("AULA F75Max") on Windows and macOS. On Linux it
  // shows manufacturer + product ("SONiX AULA F75Max").
  productName: /^(sonix )?aula[ -]?f75[ -]?max$/i,
  productText: 'AULA F75Max',
  // ISP / bootloader mode used by the firmware updater. Never talk to it.
  bootloaderPids: [0x7140, 0x7141],
  config: { usagePage: 0xff13, input: 64, output: 64, feature: 64 },
  lcd: { usagePage: 0xff68, input: 64, output: 4096 },
};

const h = (n) => '0x' + n.toString(16).toUpperCase().padStart(4, '0');

function reportOk(list, bytes) {
  return list.length === 1 && list[0].id === 0 && list[0].bytes === bytes;
}
const reportStr = (list) => (list.length ? list.map((r) => `id ${r.id}, ${r.bytes} B`).join(' + ') : 'none');

function vendorCollection(info, page) {
  return info.collections.find((c) => c.usagePage === page);
}

/**
 * Compare interface descriptions (from hid.describe) with the documented F75 Max.
 * @returns {{verdict: 'none'|'match'|'variant'|'mismatch'|'bootloader', checks: Array, reasons: string[]}}
 */
export function evaluate(infos) {
  if (!infos.length) return { verdict: 'none', checks: [], reasons: [] };

  const checks = [];
  const add = (label, expected, actual, status) => checks.push({ label, expected, actual, status });
  const first = infos[0];

  // Every interface the browser returned must be the same physical product.
  const ids = new Set(infos.map((i) => `${i.vendorId}:${i.productId}:${i.productName}`));
  add('Single device selected', '1 device', `${ids.size} distinct`, ids.size === 1 ? 'pass' : 'fail');

  add('Vendor ID', h(EXPECTED.vendorId), h(first.vendorId), first.vendorId === EXPECTED.vendorId ? 'pass' : 'fail');

  const isBoot = first.vendorId === EXPECTED.vendorId && EXPECTED.bootloaderPids.includes(first.productId);
  add('Product ID', h(EXPECTED.productId), h(first.productId) + (isBoot ? ' (bootloader / ISP mode)' : ''),
    first.productId === EXPECTED.productId ? 'pass' : 'fail');

  const nameExact = EXPECTED.productName.test((first.productName ?? '').trim());
  const nameClose = /f75[\s-]*max/i.test(first.productName ?? '');
  add('Product name', EXPECTED.productText, JSON.stringify(first.productName ?? ''),
    nameExact ? 'pass' : 'fail');

  const cfgs = infos.filter((i) => i.role === 'config');
  const lcds = infos.filter((i) => i.role === 'lcd');

  // Configuration interface: the one every command goes through.
  if (cfgs.length === 1) {
    const c = vendorCollection(cfgs[0], EXPECTED.config.usagePage);
    const ok = reportOk(c.feature, EXPECTED.config.feature) && reportOk(c.input, EXPECTED.config.input)
      && reportOk(c.output, EXPECTED.config.output);
    add(`Config interface (page ${h(EXPECTED.config.usagePage)})`,
      `feature id 0, 64 B · in id 0, 64 B · out id 0, 64 B`,
      `feature ${reportStr(c.feature)} · in ${reportStr(c.input)} · out ${reportStr(c.output)}`,
      ok ? 'pass' : 'fail');
  } else {
    add(`Config interface (page ${h(EXPECTED.config.usagePage)})`, 'exactly 1', `${cfgs.length} found`, 'fail');
  }

  // Screen interface: screen uploads go through it.
  if (lcds.length === 1) {
    const c = vendorCollection(lcds[0], EXPECTED.lcd.usagePage);
    const ok = reportOk(c.input, EXPECTED.lcd.input) && reportOk(c.output, EXPECTED.lcd.output) && c.feature.length === 0;
    add(`Screen interface (page ${h(EXPECTED.lcd.usagePage)})`,
      'in id 0, 64 B · out id 0, 4096 B · no feature',
      `in ${reportStr(c.input)} · out ${reportStr(c.output)} · feature ${reportStr(c.feature)}`,
      ok ? 'pass' : 'fail');
  } else {
    add(`Screen interface (page ${h(EXPECTED.lcd.usagePage)})`, 'exactly 1', `${lcds.length} found`, 'fail');
  }

  add('Other interfaces (keyboard, media, mouse)', 'partly hidden by the browser',
    `${infos.filter((i) => i.role === 'other').length} visible`, 'info');

  const reasons = checks.filter((c) => c.status === 'fail').map((c) => `${c.label}: expected ${c.expected}, got ${c.actual}`);

  let verdict;
  if (isBoot) verdict = 'bootloader';
  else if (!reasons.length) verdict = 'match';
  else if (nameClose) verdict = 'variant'; // named like an F75 Max, but its interfaces differ
  else verdict = 'mismatch';

  return { verdict, checks, reasons };
}

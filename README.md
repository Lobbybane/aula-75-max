# F75 Max Configurator (unofficial)

A browser-based configurator for the **AULA F75 Max** keyboard over WebHID: the
F75 Max version of the [NOVA75 Configurator](https://github.com/Lobbybane/aula-nova-).
Plain HTML, CSS and JavaScript, with no build step and no dependencies.

> Unofficial. Not affiliated with or endorsed by AULA. Use at your own risk.

**Status:** built from what other projects confirmed on real F75 Max keyboards, and
tested against a simulated keyboard. This page itself hasn't been confirmed on a
real F75 Max yet.

## What it does

- **Screen:** put your own GIF or picture on the 128 × 128 screen. Crop, turn,
  adjust the look and the speed; up to 255 frames. Everything you send is kept in
  this browser under **Your GIFs**, to switch back to or edit.
- **Lighting:** the built-in effects, with colour, brightness, speed and direction.
- **Keys and macros:** change any key, on its own or with Fn held, and make macros.
- **Keyboard settings:** screen clock, sleep timer, key response, key locks.
- **Backup:** save what the keyboard reports as a `.json` file (not the screen
  picture, which can't be read back).

Firmware flashing will never be part of this tool.

## Use it

After turning on GitHub Pages (below), open
**https://lobbybane.github.io/aula-75-max/** in Chrome, Edge, Brave or Opera on a
computer. Plug the keyboard in **by cable**, close the official AULA software,
click **Connect keyboard** and pick *AULA F75Max*. Reading the settings takes about
10 seconds.

The browser asks again each time the keyboard is plugged in, because it has no
serial number to be remembered by.

### Turning on GitHub Pages (once)

In the repository, open *Settings → Pages*. Set *Source* to **Deploy from a
branch**, choose branch `main` and folder `/ (root)`, and save. The site appears a
minute or two later.

### Running it locally

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000. (Opening `index.html` as a file doesn't work.)

### Linux: permissions

```bash
echo 'KERNEL=="hidraw*", ATTRS{idVendor}=="0c45", ATTRS{idProduct}=="800a", MODE="0660", TAG+="uaccess"' | sudo tee /etc/udev/rules.d/70-aula-f75max.rules
```

```bash
sudo udevadm control --reload-rules && sudo udevadm trigger
```

Then unplug the keyboard, plug it back in and reload the page.

## Good to know

- **Your GIF isn't showing?** Press Fn and the knob together, then turn the knob
  until the picture shows. Press Fn and the knob again to get the volume back.
  Setting the clock switches the screen to the clock.
- Uploading takes about 1.2 seconds a frame, so 255 frames take about 5 minutes.
- The **key locks** (Windows key, Alt+Tab, Alt+F4) are ignored by at least one
  F75 Max firmware.
- Running a macro **more than once** per press hasn't been confirmed.
- The keyboard ignores changes to **Backspace with Fn held**, so that is locked.
  Fn itself is locked too.
- The key right of Space is drawn as **Right Alt**. One project reports Right Ctrl
  with the same key number; it can be remapped either way.
- Reading was confirmed on firmware 1.11, whose code is the same as 1.10 apart
  from the right Alt key. If yours can't be read, the screen, lighting and settings
  still work, but keys and macros stay locked: saving them replaces everything
  stored, so the page has to know what is there.

## Differences from the NOVA75

Both keyboards share a USB ID (`0C45:800A`) and most of the protocol, so the page
checks the product name and refuses anything that isn't an F75 Max.

| | NOVA75 | F75 Max |
|---|---|---|
| Screen | 240 × 135, 107 frames | 128 × 128, 255 frames |
| Frame time byte | 20 ms steps, not followed | 2 ms steps, followed |
| Settings bytes 2 and 4 | Alt+Tab, Win lock | Win, Alt+Tab lock |
| Macro on a key | `06 macro times 00` | `06 macro mode count` |
| Fn layer | not read | read with `04 26` |
| Right of Space | Fn, Ctrl | Alt, Fn |

## Safety rules built in

- Nothing is sent unless the USB IDs, product name and both vendor interfaces
  match. A keyboard in firmware-update mode is never opened.
- The protocol layer only lets through the listed read commands, and each write
  only from its own code, with its data checked byte by byte first.
- Each read is checked against the keyboard's own byte sum, and retried more
  slowly if it doesn't fit. Lighting, settings, keys and macros are read back
  after saving and compared.
- The firmware stores any packet that arrives during an unfinished write, even a
  command. If something fails part way, the page sends nothing for 5 seconds so
  the keyboard drops the write.
- A screen upload is refused unless its size fits its frame count (at most 255
  frames, 2,041 blocks), because more would overwrite other data. Each block waits
  for the keyboard's reply; the upload stops if one doesn't come.
- `04 38` (firmware) and `04 AB` are never sent.

If something goes wrong, open **Technical details**, copy the log and share it. It
holds every packet and your browser's user-agent string.

## Releasing

Browsers may keep files for 10 minutes. Before each merge, stamp a new version so
every file loads fresh (it is shown in the page footer):

```bash
tools/release.sh 2026.12.25-2
```

## Credits

Protocol: [codila125/nova75](https://github.com/codila125/nova75) (MIT), building on
[parsiya/f108-pro](https://github.com/parsiya/f108-pro) (MIT), and the F75 Max
projects listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Keep that file
if you redistribute this app: the MIT notice requires it.

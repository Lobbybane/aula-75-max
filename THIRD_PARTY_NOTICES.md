# Third-party notices

## codila125/nova75

https://github.com/codila125/nova75

This app is adapted from the NOVA75 Configurator. The protocol constants, interface
layout and command sequences used by this app come from nova75's `docs/PROTOCOL.md`,
`docs/DEVICE.md` and `docs/FIRMWARE.md`. The read and write sequences are
ported from its Rust crate (`crates/nova75/src`) to JavaScript, including the
screen upload and image format from `lcd.rs` and the built-in lighting effects from `light.rs`, the function settings and
clock from `settings.rs` and `clock.rs`, key remapping from `remap.rs` and the
macro format from `macros.rs`. The key layout
in `js/layout.js` is converted from its `crates/nova75/data/layout.json`.

MIT License

Copyright (c) 2026 nova75 contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## parsiya/f108-pro

https://github.com/parsiya/f108-pro (MIT)

nova75's protocol notes say that most of the protocol was first
reverse-engineered for the AULA F108 Pro by this project. No code from it is
included here directly. It is credited because the nova75 material this app
uses builds on it.

## hachoangde13/open-aula

https://github.com/hachoangde13/open-aula

This app was used only as a reference for the general approach: a static
WebHID app, a packet log, and asking the user to authorise all interfaces. The
repository has no license file, so **no code from it is copied here**.

## F75 Max projects

These were used for facts about the F75 Max (sizes, byte meanings, key numbers,
timings and what was seen on real keyboards). **No code from them is copied here.**

- https://github.com/tarikkemalyanik/aula-f75-max-screen-designer (GPL-3.0): the
  read commands and the byte-sum check, confirmed on firmware 1.11
- https://github.com/beyonddreadful/aula-f75-max-omarchy: Right Alt's number, settings
- https://github.com/w33ble/aula-f75-max-control: macros on keys, screen, key tables
- https://github.com/mohin7/aula-f75max: settings bytes, protocol notes
- https://github.com/VitalyArt/aula-f75-max-driver (MIT): layout, screen
- https://github.com/rexdotsh/aula-f75-max-screen, https://github.com/antik79/aula-f75-max-web,
  https://github.com/thibaultmiclo/aula-driver: screen format, macros

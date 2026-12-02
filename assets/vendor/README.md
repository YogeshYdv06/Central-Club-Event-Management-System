# Vendored assets

## `qrcode-generator.js`

- **Package:** [`qrcode-generator`](https://www.npmjs.com/package/qrcode-generator) **2.0.4** (`dist/qrcode.js`)
- **Author:** Kazuhiko Arase — <http://www.d-project.com/>
- **License:** MIT (copyright header retained in the file)
- **Used by:** `events.js` → the admin *Check-in QR* modal on the Events page

It is committed here instead of being loaded from a CDN because the previous
CDN URL (`cdn.jsdelivr.net/npm/qrcode@1.5.3/build/qrcode.min.js`) does not
exist in the published npm package, so it 404'd and the modal silently fell
back to plain text. A local copy also keeps the venue check-in QR working with
no internet at the venue (the service worker pre-caches it).

To upgrade:

```bash
npm pack qrcode-generator@<version>
tar -xzf qrcode-generator-<version>.tgz
cp package/dist/qrcode.js assets/vendor/qrcode-generator.js
```

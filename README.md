# Photo Import

Plug in your camera, click what the event was, and your photos are copied into dated, named folders such as `Basketball 12-11-26`, with `RAW` and `JPEG` subfolders.

## Install (Windows)

Download the latest `Photo-Import-Setup-x.y.z.exe` from [Releases](../../releases) and run it.

## How it works

- `src/main.js`: the app. Watches for cameras and memory cards, builds the import plan, keeps settings and history in the app's folder on this computer.
- `helper/`: small Windows program that talks to cameras over USB (Windows Portable Devices / MTP).
- `src/importer.js`: copies files, checks every copy's size, makes the optional backup copy, skips files already imported.
- `src/lib/`: folder naming, date formats, splitting a card into events, reading the date taken from photos.
- `ui/`: the screens.

GitHub Actions builds the camera helper and the Windows installer on every push to `main` and publishes it as a release.

## Develop

```
npm install
npm test
npm start
```

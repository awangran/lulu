# lulu · Beijing walk explorer

A tiny, installable iPhone app (a PWA) that draws a **soft pink trail of everywhere
you've walked** in Beijing on an OpenStreetMap, and tracks a **per-district
exploration %** like a game. Single user, no accounts, all open source.

![icon](icons/icon-192.png)

## What it does

- **Live GPS trail.** A soft pink breadcrumb line traces your exact path as you walk.
- **City-explorer game.** Your movement is split into ~50 m cells and tallied per
  district (Chaoyang, Haidian, Nankai…). See explored km² and a completion % each.
- **Multiple cities.** Beijing + Tianjin ship offline; tap **+ Add** to download any
  other Chinese city's districts (cached on-device after first fetch). Your trail
  records everywhere; stats group by the active city.
- **Fog of war.** Optional overlay that mists over districts you haven't explored and
  clears them as you walk through.
- **Saved pins.** Tap 📍 to drop and name a place; revisit or delete it later.
- **Cute, crisp map.** Soft pastel CARTO basemap at retina @2x, with Cute / Minimal /
  Dark styles. Lighter on data than full OSM tiles.
- **Works offline.** App shell precached; map tiles cached as you view them, so walked
  areas load with no signal.
- **China-correct.** In mainland China the iPhone reports GPS in the shifted GCJ-02
  system; lulu converts it (and the district data) to true WGS-84 so the line lands on
  the real streets, not ~500 m away. Toggle in Settings.
- **Battery/data conscious:** batched redraws, cached tiles, no wasteful animations.
  Keeps the screen awake while walking. Everything stays on your device.

## Open-source pieces

- [Leaflet](https://leafletjs.com/) (BSD-2) — map rendering, bundled in `vendor/`.
- [OpenStreetMap](https://www.openstreetmap.org/) (ODbL) — map data.
- [CARTO basemaps](https://carto.com/basemaps/) — pastel raster tiles (OSM-based).
- District boundaries from Aliyun DataV GeoAtlas, converted GCJ-02 → WGS-84.
- No build step, no framework, no tracking, no API keys.

## Publish to GitHub Pages

```sh
# one-time, from this folder:
git init && git add -A && git commit -m "lulu: Beijing walk explorer"
gh repo create lulu --public --source=. --push
gh api -X POST repos/awangran/lulu/pages -f build_type=legacy \
  -f 'source[branch]=main' -f 'source[path]=/'
```

Your app will be live at **https://awangran.github.io/lulu/** within a minute or two.

## Install on your iPhone

1. Open **https://awangran.github.io/lulu/** in **Safari** (must be Safari, not Chrome).
2. Tap the **Share** button → **Add to Home Screen** → **Add**.
3. Launch "lulu" from your home screen — it runs full-screen like a real app.
4. Tap **▶ Walk**, allow location ("While Using"), and start walking.

> **Note:** an iOS web app only records GPS while it's **open and on screen**
> (iOS doesn't allow background GPS for web apps). lulu keeps the screen awake
> while tracking. Walk with the app open and you're set.

## Regenerating data / icons (optional)

```sh
node tools/build-districts.mjs 110000 120000   # rebuild bundled city district files
node tools/build-districts.mjs 310000          # add another city to data/cities/ (adcode)
node tools/make-icons.mjs                       # regenerate app icons
```
Bundled cities live in `data/cities/<adcode>.json`. Cities added via **+ Add** in the
app are fetched from DataV and cached in your browser, no rebuild needed.

## Run locally

```sh
python3 -m http.server 8137   # then open http://localhost:8137
```
(GPS needs HTTPS in the browser; `localhost` is exempt, so local testing works.)

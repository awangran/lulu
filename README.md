# lulu · Beijing walk explorer

A tiny, installable iPhone app (a PWA) that draws a **soft pink trail of everywhere
you've walked** in Beijing on an OpenStreetMap, and tracks a **per-district
exploration %** like a game. Single user, no accounts, all open source.

![icon](icons/icon-192.png)

## What it does

- **Live GPS trail.** A pink breadcrumb line traces your exact path as you walk.
- **City-explorer game.** Your movement is split into ~50 m cells and tallied per
  Beijing district (Chaoyang, Haidian, Dongcheng…). See explored km² and a
  completion % for each.
- **Works offline.** The app shell is precached; map tiles are cached as you view
  them, so areas you've walked load with no signal and use little data.
- **Beijing-correct.** In mainland China the iPhone reports GPS in the GCJ-02
  ("shifted") system. lulu converts it to true WGS-84 so the line lands on the
  real streets instead of ~500 m away. Toggle in Settings.
- **Keeps the screen awake** while walking (best effort), saves progress on your
  phone (IndexedDB). Nothing leaves your device.

## Open-source pieces

- [Leaflet](https://leafletjs.com/) (BSD-2) — map rendering, bundled in `vendor/`.
- [OpenStreetMap](https://www.openstreetmap.org/) (ODbL) — map tiles + data.
- District boundaries from Aliyun DataV GeoAtlas, converted GCJ-02 → WGS-84.
- No build step, no framework, no tracking, no keys.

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
node tools/build-districts.mjs   # rebuild WGS-84 district file (needs the raw DataV json)
node tools/make-icons.mjs        # regenerate app icons
```

## Run locally

```sh
python3 -m http.server 8137   # then open http://localhost:8137
```
(GPS needs HTTPS in the browser; `localhost` is exempt, so local testing works.)

// Fetches city district boundaries from Aliyun DataV GeoAtlas (GCJ-02) and
// converts them to WGS-84 so they line up with the map + converted GPS.
// Usage:  node tools/build-districts.mjs [adcode ...]   (default: Beijing+Tianjin)
import fs from "node:fs";

const A = 6378245.0, EE = 0.00669342162296594323;
const tlat = (x, y) => {
  let r = -100 + 2*x + 3*y + 0.2*y*y + 0.1*x*y + 0.2*Math.sqrt(Math.abs(x));
  r += (20*Math.sin(6*x*Math.PI) + 20*Math.sin(2*x*Math.PI)) * 2/3;
  r += (20*Math.sin(y*Math.PI) + 40*Math.sin(y/3*Math.PI)) * 2/3;
  r += (160*Math.sin(y/12*Math.PI) + 320*Math.sin(y*Math.PI/30)) * 2/3;
  return r;
};
const tlng = (x, y) => {
  let r = 300 + x + 2*y + 0.1*x*x + 0.1*x*y + 0.1*Math.sqrt(Math.abs(x));
  r += (20*Math.sin(6*x*Math.PI) + 20*Math.sin(2*x*Math.PI)) * 2/3;
  r += (20*Math.sin(x*Math.PI) + 40*Math.sin(x/3*Math.PI)) * 2/3;
  r += (150*Math.sin(x/12*Math.PI) + 300*Math.sin(x/30*Math.PI)) * 2/3;
  return r;
};
function wgs2gcj(lng, lat) {
  let dlat = tlat(lng - 105, lat - 35), dlng = tlng(lng - 105, lat - 35);
  const rl = lat / 180 * Math.PI;
  let m = Math.sin(rl); m = 1 - EE*m*m;
  const sm = Math.sqrt(m);
  dlat = (dlat * 180) / ((A * (1 - EE)) / (m * sm) * Math.PI);
  dlng = (dlng * 180) / (A / sm * Math.cos(rl) * Math.PI);
  return [lng + dlng, lat + dlat];
}
function gcj2wgs(lng, lat) {
  const [glng, glat] = wgs2gcj(lng, lat);
  return [+(lng*2 - glng).toFixed(6), +(lat*2 - glat).toFixed(6)];
}

const EN = {
  // Beijing
  "东城区":"Dongcheng","西城区":"Xicheng","朝阳区":"Chaoyang","丰台区":"Fengtai",
  "石景山区":"Shijingshan","海淀区":"Haidian","门头沟区":"Mentougou","房山区":"Fangshan",
  "通州区":"Tongzhou","顺义区":"Shunyi","昌平区":"Changping","大兴区":"Daxing",
  "怀柔区":"Huairou","平谷区":"Pinggu","密云区":"Miyun","延庆区":"Yanqing",
  // Tianjin
  "和平区":"Heping","河东区":"Hedong","河西区":"Hexi","南开区":"Nankai",
  "河北区":"Hebei","红桥区":"Hongqiao","东丽区":"Dongli","西青区":"Xiqing",
  "津南区":"Jinnan","北辰区":"Beichen","武清区":"Wuqing","宝坻区":"Baodi",
  "滨海新区":"Binhai","宁河区":"Ninghe","静海区":"Jinghai","蓟州区":"Jizhou",
};

const convert = (c) => (typeof c[0] === "number") ? gcj2wgs(c[0], c[1]) : c.map(convert);

const adcodes = process.argv.slice(2);
if (!adcodes.length) adcodes.push("110000", "120000");
fs.mkdirSync("data/cities", { recursive: true });

for (const adcode of adcodes) {
  const raw = await fetch(`https://geo.datav.aliyun.com/areas_v3/bound/${adcode}_full.json`)
    .then((r) => r.json());
  const out = {
    type: "FeatureCollection",
    crs: "WGS-84 (converted from GCJ-02)",
    features: raw.features.map((f) => ({
      type: "Feature",
      properties: { name: f.properties.name, name_en: EN[f.properties.name] || f.properties.name },
      geometry: { type: f.geometry.type, coordinates: convert(f.geometry.coordinates) },
    })),
  };
  const path = `data/cities/${adcode}.json`;
  fs.writeFileSync(path, JSON.stringify(out));
  console.log(`Wrote ${path} — ${out.features.length} districts, ${(fs.statSync(path).size/1024).toFixed(0)} KB`);
}

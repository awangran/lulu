// GCJ-02 <-> WGS-84 conversion.
// In mainland China, the iPhone's GPS returns GCJ-02 ("Mars") coordinates,
// but OpenStreetMap uses true WGS-84. Without this, your dot/trail would be
// drawn ~500m away from the real streets. We convert GPS -> WGS-84 for display.
(function (global) {
  const A = 6378245.0, EE = 0.00669342162296594323;

  const outOfChina = (lng, lat) =>
    !(lng > 72.004 && lng < 137.8347 && lat > 0.8293 && lat < 55.8271);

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

  function wgs84ToGcj02(lng, lat) {
    if (outOfChina(lng, lat)) return [lng, lat];
    let dlat = tlat(lng - 105, lat - 35), dlng = tlng(lng - 105, lat - 35);
    const rl = lat / 180 * Math.PI;
    let m = Math.sin(rl); m = 1 - EE*m*m;
    const sm = Math.sqrt(m);
    dlat = (dlat * 180) / ((A * (1 - EE)) / (m * sm) * Math.PI);
    dlng = (dlng * 180) / (A / sm * Math.cos(rl) * Math.PI);
    return [lng + dlng, lat + dlat];
  }

  // Reverse transform (GPS GCJ-02 -> WGS-84), accurate to ~1m.
  function gcj02ToWgs84(lng, lat) {
    if (outOfChina(lng, lat)) return [lng, lat];
    const [glng, glat] = wgs84ToGcj02(lng, lat);
    return [lng * 2 - glng, lat * 2 - glat];
  }

  global.GCJ = { wgs84ToGcj02, gcj02ToWgs84, outOfChina };
})(window);

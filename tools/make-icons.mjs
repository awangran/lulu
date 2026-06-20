// Generates the app icons (no design tools needed) as raw PNGs.
// A soft-pink tile with a white winding "trail" and a location dot.
// Run:  node tools/make-icons.mjs
import fs from "node:fs";
import zlib from "node:zlib";

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1));
  }
  return ~c >>> 0;
}
function chunk(type, data) {
  const t = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
}
function png(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit, RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([sig, chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

// distance from point p to segment a-b
function distSeg(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, L = dx*dx + dy*dy;
  let t = L ? ((px-ax)*dx + (py-ay)*dy) / L : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax+t*dx), py - (ay+t*dy));
}

function draw(N, maskable) {
  const buf = Buffer.alloc(N * N * 4);
  const pad = maskable ? N * 0.12 : N * 0.0; // safe-zone for maskable
  const inner = N - 2 * pad;
  const r = maskable ? N : inner * 0.24;     // corner radius (full circle bg if maskable)
  // winding trail control points (relative to inner box)
  const P = [[0.22,0.78],[0.40,0.55],[0.34,0.34],[0.56,0.30],[0.66,0.52],[0.80,0.40]];
  const dot = [0.80, 0.40];
  const set = (x, y, R, G, B, A) => {
    const i = (y * N + x) * 4;
    const a = A / 255;
    buf[i]   = Math.round(R*a + buf[i]*(1-a));
    buf[i+1] = Math.round(G*a + buf[i+1]*(1-a));
    buf[i+2] = Math.round(B*a + buf[i+2]*(1-a));
    buf[i+3] = Math.max(buf[i+3], Math.round(A));
  };
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    // background tile (rounded rect or circle), pink gradient
    const lx = x - pad, ly = y - pad;
    let inBg;
    if (maskable) {
      inBg = Math.hypot(x - N/2, y - N/2) <= N/2; // full-bleed circle
    } else {
      const qx = Math.max(r - lx, lx - (inner - r), 0);
      const qy = Math.max(r - ly, ly - (inner - r), 0);
      inBg = lx >= 0 && ly >= 0 && lx < inner && ly < inner && Math.hypot(qx, qy) <= r;
    }
    if (!inBg) continue;
    const g = y / N;
    set(x, y, Math.round(255 - 0*g), Math.round(140 - 30*g), Math.round(190 - 20*g), 255);
  }
  // draw trail (white) + dot, in inner coordinates
  const W = inner * 0.085, edge = inner * 0.03;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const ux = (x - pad) / inner, uy = (y - pad) / inner;
    if (ux < 0 || ux > 1 || uy < 0 || uy > 1) continue;
    let dmin = 1e9;
    for (let i = 0; i < P.length - 1; i++)
      dmin = Math.min(dmin, distSeg(ux*inner, uy*inner,
        P[i][0]*inner, P[i][1]*inner, P[i+1][0]*inner, P[i+1][1]*inner));
    if (dmin <= W/2) set(x, y, 255, 255, 255, 255);
    else if (dmin <= W/2 + edge) set(x, y, 255, 255, 255, 255 * (1 - (dmin - W/2)/edge));
    // location dot
    const dd = Math.hypot(ux - dot[0], uy - dot[1]) * inner;
    if (dd <= inner*0.075) set(x, y, 255, 255, 255, 255);
    if (dd <= inner*0.045) set(x, y, 255, 46, 139, 255);
  }
  return png(N, N, buf);
}

fs.mkdirSync("icons", { recursive: true });
fs.writeFileSync("icons/icon-180.png", draw(180, false));
fs.writeFileSync("icons/icon-192.png", draw(192, false));
fs.writeFileSync("icons/icon-512.png", draw(512, false));
fs.writeFileSync("icons/icon-512-maskable.png", draw(512, true));
console.log("Icons written to icons/");

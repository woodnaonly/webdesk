#!/usr/bin/env node
/**
 * Pure Node.js PNG icon generator for WebDesk Chrome Extension.
 * Zero external / native dependencies — uses raw RGBA supersampled rendering + zlib PNG encoding.
 * Generates macOS-style blue-to-violet glass squircle icons at 16, 32, 48, and 128 px.
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const OUTPUT_DIR = path.resolve(__dirname, '../public/icons');
const SIZES = [16, 32, 48, 128];

// ============================================================================
// Minimal Standard PNG Encoder (RGBA 8-bit, built-in zlib.crc32 + deflate)
// ============================================================================

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);

  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(zlib.crc32(crcInput) >>> 0, 0);

  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter type: None
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ============================================================================
// Signed Distance Field & Compositing Helpers
// ============================================================================

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Signed distance for a macOS squircle (superellipse |x/a|^p + |y/a|^p <= 1).
 * Returns negative inside, positive outside, roughly in normalized [-1, 1] units.
 */
function sdSquircle(x, y, halfSize, power = 4.5) {
  const nx = Math.abs(x) / halfSize;
  const ny = Math.abs(y) / halfSize;
  const norm = Math.pow(Math.pow(nx, power) + Math.pow(ny, power), 1 / power);
  return (norm - 1) * halfSize;
}

/**
 * Signed distance to an axis-aligned rounded rectangle centered at (cx, cy).
 */
function sdRoundRect(x, y, cx, cy, halfW, halfH, radius) {
  const px = Math.abs(x - cx) - (halfW - radius);
  const py = Math.abs(y - cy) - (halfH - radius);
  const outside = Math.hypot(Math.max(px, 0), Math.max(py, 0));
  const inside = Math.min(Math.max(px, py), 0);
  return outside + inside - radius;
}

/**
 * Alpha-over blend of foreground [r, g, b, a] onto destination [r, g, b, a] (all 0..1).
 */
function blendOver(dst, src) {
  const sa = clamp(src[3], 0, 1);
  if (sa <= 0) return dst;
  const da = clamp(dst[3], 0, 1);
  const outA = sa + da * (1 - sa);
  if (outA <= 0) return [0, 0, 0, 0];
  return [
    (src[0] * sa + dst[0] * da * (1 - sa)) / outA,
    (src[1] * sa + dst[1] * da * (1 - sa)) / outA,
    (src[2] * sa + dst[2] * da * (1 - sa)) / outA,
    outA,
  ];
}

// ============================================================================
// WebDesk Icon Shader (Normalized coordinates u, v in [-1, 1])
// ============================================================================

function sampleIconPixel(u, v, size) {
  const aa = 1.6 / size; // smooth anti-alias transition in normalized coords
  const squircleHalf = size <= 16 ? 0.92 : 0.88;
  const dOuter = sdSquircle(u, v, squircleHalf, 4.6);

  let color = [0, 0, 0, 0];

  // Subtle soft drop shadow below the squircle (only for >= 32px so 16px stays crisp)
  if (size >= 32) {
    const dShadow = sdSquircle(u, v - 0.045, squircleHalf * 0.985, 4.6);
    const shadowAlpha = (1 - smoothstep(-0.02, 0.14, dShadow)) * 0.24;
    if (shadowAlpha > 0.001) {
      color = blendOver(color, [0.06, 0.09, 0.24, shadowAlpha]);
    }
  }

  // Main macOS blue-to-violet gradient glass squircle
  const bodyMask = 1 - smoothstep(-aa, aa, dOuter);
  if (bodyMask > 0.001) {
    // Diagonal gradient: bright sky-blue (top-left) -> royal indigo -> vivid violet (bottom-right)
    const diag = clamp((u + v + 1.85) / 3.7, 0, 1);
    const cTopLeft = [0.15, 0.62, 1.0]; // #269EFF
    const cMid = [0.29, 0.37, 0.96]; // #4A5EF5
    const cBotRight = [0.56, 0.27, 0.95]; // #8F45F2

    let r;
    let g;
    let b;
    if (diag < 0.52) {
      const t = diag / 0.52;
      r = lerp(cTopLeft[0], cMid[0], t);
      g = lerp(cTopLeft[1], cMid[1], t);
      b = lerp(cTopLeft[2], cMid[2], t);
    } else {
      const t = (diag - 0.52) / 0.48;
      r = lerp(cMid[0], cBotRight[0], t);
      g = lerp(cMid[1], cBotRight[1], t);
      b = lerp(cMid[2], cBotRight[2], t);
    }

    // Top-left cyan glow + bottom-right magenta luminance for glass depth
    const glowTL = Math.exp(-((u + 0.55) ** 2 + (v + 0.62) ** 2) * 2.1) * 0.24;
    const glowBR = Math.exp(-((u - 0.58) ** 2 + (v - 0.55) ** 2) * 2.3) * 0.16;
    r = clamp(r + glowTL * 0.55 + glowBR * 0.85, 0, 1);
    g = clamp(g + glowTL * 0.88 + glowBR * 0.25, 0, 1);
    b = clamp(b + glowTL * 1.0 + glowBR * 0.95, 0, 1);

    // Top specular glass highlight band
    const sheen = smoothstep(0.25, -0.88, v) * 0.15;
    r = clamp(r + sheen, 0, 1);
    g = clamp(g + sheen, 0, 1);
    b = clamp(b + sheen, 0, 1);

    // Subtle crisp inner glass rim
    const rimThickness = size <= 16 ? 0.08 : 0.045;
    const rimMask =
      smoothstep(-rimThickness - aa, -rimThickness + aa, dOuter) *
      (1 - smoothstep(-aa, aa, dOuter));
    const rimStrength = rimMask * (v < 0 ? 0.34 : 0.16);
    r = clamp(lerp(r, 1, rimStrength), 0, 1);
    g = clamp(lerp(g, 1, rimStrength), 0, 1);
    b = clamp(lerp(b, 1, rimStrength), 0, 1);

    color = blendOver(color, [r, g, b, bodyMask]);

    // Inner WebDesk Cloud Desktop Bento Grid + Dock Pill Glyph
    // Designed for crisp legibility at 16px and refined glass layering at 128px
    const isTiny = size <= 16;

    // 1. Top-left wide widget tile (2x1)
    const dTile1 = sdRoundRect(
      u,
      v,
      -0.17,
      -0.31,
      isTiny ? 0.34 : 0.33,
      isTiny ? 0.18 : 0.17,
      isTiny ? 0.08 : 0.095,
    );
    const mTile1 = (1 - smoothstep(-aa, aa, dTile1)) * bodyMask;
    if (mTile1 > 0.001) {
      color = blendOver(color, [1, 1, 1, 0.96 * mTile1]);
    }

    // 2. Top-right square app tile (1x1)
    const dTile2 = sdRoundRect(
      u,
      v,
      0.38,
      -0.31,
      isTiny ? 0.16 : 0.155,
      isTiny ? 0.18 : 0.17,
      isTiny ? 0.08 : 0.095,
    );
    const mTile2 = (1 - smoothstep(-aa, aa, dTile2)) * bodyMask;
    if (mTile2 > 0.001) {
      color = blendOver(color, [0.85, 0.94, 1.0, 0.78 * mTile2]);
    }

    // 3. Bottom-left square app tile (1x1)
    const dTile3 = sdRoundRect(
      u,
      v,
      -0.345,
      0.13,
      isTiny ? 0.165 : 0.155,
      isTiny ? 0.175 : 0.165,
      isTiny ? 0.08 : 0.095,
    );
    const mTile3 = (1 - smoothstep(-aa, aa, dTile3)) * bodyMask;
    if (mTile3 > 0.001) {
      color = blendOver(color, [0.88, 0.93, 1.0, 0.78 * mTile3]);
    }

    // 4. Bottom-right wide widget tile (2x1)
    const dTile4 = sdRoundRect(
      u,
      v,
      0.205,
      0.13,
      isTiny ? 0.335 : 0.33,
      isTiny ? 0.175 : 0.165,
      isTiny ? 0.08 : 0.095,
    );
    const mTile4 = (1 - smoothstep(-aa, aa, dTile4)) * bodyMask;
    if (mTile4 > 0.001) {
      color = blendOver(color, [1, 1, 1, 0.94 * mTile4]);
    }

    // 5. macOS Glass Dock pill at bottom
    const dDock = sdRoundRect(
      u,
      v,
      0.0,
      0.525,
      isTiny ? 0.44 : 0.43,
      isTiny ? 0.085 : 0.078,
      isTiny ? 0.075 : 0.075,
    );
    const mDock = (1 - smoothstep(-aa, aa, dDock)) * bodyMask;
    if (mDock > 0.001) {
      color = blendOver(color, [1, 1, 1, 0.56 * mDock]);
    }

    // Subtle colored indicator dots inside the Dock pill for >= 48px
    if (size >= 48) {
      const dockDots = [
        { cx: -0.22, rgb: [1.0, 1.0, 1.0] },
        { cx: -0.073, rgb: [0.76, 0.95, 1.0] },
        { cx: 0.073, rgb: [0.95, 0.88, 1.0] },
        { cx: 0.22, rgb: [1.0, 1.0, 1.0] },
      ];
      for (const dot of dockDots) {
        const dDot = Math.hypot(u - dot.cx, v - 0.525) - 0.042;
        const mDot = (1 - smoothstep(-aa, aa, dDot)) * bodyMask;
        if (mDot > 0.001) {
          color = blendOver(color, [dot.rgb[0], dot.rgb[1], dot.rgb[2], 0.92 * mDot]);
        }
      }
    }
  }

  return color;
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const ss = size <= 32 ? 4 : 3; // supersampling grid per pixel
  const invTotal = 1 / (ss * ss);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;

      for (let sy = 0; sy < ss; sy += 1) {
        for (let sx = 0; sx < ss; sx += 1) {
          const px = x + (sx + 0.5) / ss;
          const py = y + (sy + 0.5) / ss;
          const u = (px / size) * 2 - 1;
          const v = (py / size) * 2 - 1;
          const [r, g, b, a] = sampleIconPixel(u, v, size);
          // Premultiply before averaging to prevent dark fringing
          accR += r * a;
          accG += g * a;
          accB += b * a;
          accA += a;
        }
      }

      const avgA = accA * invTotal;
      const outR = avgA > 1e-5 ? (accR * invTotal) / avgA : 0;
      const outG = avgA > 1e-5 ? (accG * invTotal) / avgA : 0;
      const outB = avgA > 1e-5 ? (accB * invTotal) / avgA : 0;

      const idx = (y * size + x) * 4;
      rgba[idx] = Math.round(clamp(outR, 0, 1) * 255);
      rgba[idx + 1] = Math.round(clamp(outG, 0, 1) * 255);
      rgba[idx + 2] = Math.round(clamp(outB, 0, 1) * 255);
      rgba[idx + 3] = Math.round(clamp(avgA, 0, 1) * 255);
    }
  }

  return encodePng(size, size, rgba);
}

function allTargetIconsExist() {
  return SIZES.every((size) => {
    const filePath = path.join(OUTPUT_DIR, `icon-${size}.png`);
    try {
      const stat = fs.statSync(filePath);
      return stat.isFile() && stat.size > 0;
    } catch {
      return false;
    }
  });
}

function main() {
  const forceRegenerate = process.argv.slice(2).includes('--force');
  if (!forceRegenerate && allTargetIconsExist()) {
    console.log(
      `[generate-icons] Skipped — all target icons (${SIZES.map((s) => `icon-${s}.png`).join(', ')}) already exist (pass --force to regenerate).`,
    );
    return;
  }

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  for (const size of SIZES) {
    const pngBuffer = renderIcon(size);
    const filePath = path.join(OUTPUT_DIR, `icon-${size}.png`);
    fs.writeFileSync(filePath, pngBuffer);
    console.log(`Generated ${path.relative(process.cwd(), filePath)} (${size}x${size}, ${pngBuffer.length} bytes)`);
  }
}

main();

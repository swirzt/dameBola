import zlib from "node:zlib";

// Precompute CRC32 table for valid PNG encoding
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([lenBuf, combined, crcBuf]);
}

function encodePngRgba(width: number, height: number, pixels: Uint8Array): Buffer {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter type None
    raw.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function blendPixel(
  pixels: Uint8Array,
  width: number,
  x: number,
  y: number,
  r: number,
  g: number,
  b: number,
  a: number
): void {
  if (x < 0 || y < 0 || x >= width || y >= width) return;
  const idx = (y * width + x) * 4;
  const alpha = Math.max(0, Math.min(1, a));
  const inv = 1 - alpha;
  const dstA = pixels[idx + 3] / 255;
  const outA = alpha + dstA * inv;
  if (outA <= 0) return;

  pixels[idx] = Math.round((r * alpha + pixels[idx] * dstA * inv) / outA);
  pixels[idx + 1] = Math.round((g * alpha + pixels[idx + 1] * dstA * inv) / outA);
  pixels[idx + 2] = Math.round((b * alpha + pixels[idx + 2] * dstA * inv) / outA);
  pixels[idx + 3] = Math.round(outA * 255);
}

/**
 * Generates a crisp rounded-square DameBola icon PNG buffer.
 * - Normal mode: sleek slate/indigo rounded square with a pulsing white/coral dot
 * - Alert mode: bright red square with crisp white exclamation pulse
 */
export function generateIconPng(size: number, hasUnreadAlert: boolean): Buffer {
  const pixels = new Uint8Array(size * size * 4);
  const pad = size * 0.08;
  const radius = size * 0.24;
  const minC = pad;
  const maxC = size - pad;

  const bg = hasUnreadAlert
    ? { r: 239, g: 43, b: 43 } // bright red
    : { r: 30, g: 41, b: 59 }; // slate-800

  const accent = hasUnreadAlert
    ? { r: 255, g: 255, b: 255 }
    : { r: 244, g: 63, b: 94 }; // rose-500

  const cx = size / 2;
  const cy = size / 2;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const px = x + 0.5;
      const py = y + 0.5;

      // Signed distance to rounded rectangle
      const rx = Math.max(minC + radius - px, 0, px - (maxC - radius));
      const ry = Math.max(minC + radius - py, 0, py - (maxC - radius));
      const distRect = Math.hypot(rx, ry) - radius;

      if (distRect <= 0.75) {
        const cov = Math.max(0, Math.min(1, 0.75 - distRect));
        blendPixel(pixels, size, x, y, bg.r, bg.g, bg.b, cov);
      }

      // Outer subtle ring when normal
      if (!hasUnreadAlert) {
        const distCenter = Math.hypot(px - cx, py - cy);
        const outerRingR = size * 0.30;
        const ringWidth = Math.max(1.2, size * 0.055);
        const ringDist = Math.abs(distCenter - outerRingR) - ringWidth / 2;
        if (ringDist <= 0.75) {
          const cov = Math.max(0, Math.min(1, 0.75 - ringDist)) * 0.35;
          blendPixel(pixels, size, x, y, 255, 255, 255, cov);
        }
      }

      // Center dot / square pulse
      const distCenter = Math.hypot(px - cx, py - cy);
      const dotR = hasUnreadAlert ? size * 0.22 : size * 0.19;
      const dotDist = distCenter - dotR;
      if (dotDist <= 0.75) {
        const cov = Math.max(0, Math.min(1, 0.75 - dotDist));
        blendPixel(pixels, size, x, y, accent.r, accent.g, accent.b, cov);
      }
    }
  }

  return encodePngRgba(size, size, pixels);
}

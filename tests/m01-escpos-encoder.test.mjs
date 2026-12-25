import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      !/\.[a-z0-9]+$/i.test(specifier) &&
      context.parentURL?.startsWith('file:')
    ) {
      const base = resolve(dirname(fileURLToPath(context.parentURL)), specifier);
      for (const ext of ['.ts', '.tsx', '.js', '.mjs']) {
        if (existsSync(base + ext)) {
          return nextResolve(pathToFileURL(base + ext).href, context);
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const {
  ESC_INIT,
  ESC_PARTIAL_CUT,
  ESC_CASH_DRAWER_KICK,
  MAX_RASTER_BAND_HEIGHT,
  encodeFeedLines,
  encodeRasterBand,
  encodeEscPosRasterJob,
} = await import('../frontend/hisabiq-ui/src/printing/escpos.ts');

const {
  DEFAULT_MONO_THRESHOLD,
  rgbaToMonoBitmap,
} = await import('../frontend/hisabiq-ui/src/printing/receiptRaster.ts');

test('ESC/POS constants & 8x2 bitmap exact byte-level encoding (init, GS v 0, feed, cut, drawer kick)', () => {
  assert.deepEqual([...ESC_INIT], [0x1b, 0x40]);
  assert.deepEqual([...ESC_PARTIAL_CUT], [0x1d, 0x56, 0x42, 0x00]);
  assert.deepEqual([...ESC_CASH_DRAWER_KICK], [0x1b, 0x70, 0x00, 0x19, 0xfa]);
  assert.deepEqual([...encodeFeedLines(4)], [0x1b, 0x64, 0x04]);

  // 8x2 bitmap: row 0 = 10101010 (0xAA), row 1 = 01010101 (0x55)
  const bitmap = {
    width: 8,
    height: 2,
    widthBytes: 1,
    data: Uint8Array.from([0xaa, 0x55]),
  };

  const band = encodeRasterBand(1, 2, bitmap.data);
  assert.deepEqual([...band], [0x1d, 0x76, 0x30, 0x00, 0x01, 0x00, 0x02, 0x00, 0xaa, 0x55]);

  const job = encodeEscPosRasterJob(bitmap, {
    feedLines: 3,
    cut: true,
    kickCashDrawer: true,
  });

  assert.deepEqual(
    [...job],
    [
      0x1b, 0x40, // ESC @ init
      0x1d, 0x76, 0x30, 0x00, 0x01, 0x00, 0x02, 0x00, 0xaa, 0x55, // GS v 0 (8x2)
      0x1b, 0x64, 0x03, // ESC d 3
      0x1d, 0x56, 0x42, 0x00, // GS V 66 0 (partial cut)
      0x1b, 0x70, 0x00, 0x19, 0xfa, // ESC p 0 25 250 (drawer kick)
    ],
  );
});

test('ESC/POS encoder slices >255-row bitmaps into <=255-row GS v 0 bands accurately', () => {
  assert.equal(MAX_RASTER_BAND_HEIGHT, 255);
  // 520 rows x 48 bytes/row (384px 58mm width) => 255 + 255 + 10 rows
  const widthBytes = 48;
  const height = 520;
  const data = new Uint8Array(widthBytes * height);
  data.fill(0x81);

  const job = encodeEscPosRasterJob(
    { width: 384, height, widthBytes, data },
    { feedLines: 0, cut: false, kickCashDrawer: false },
  );

  // Expected size: 2 (ESC @) + 3 * 8 (headers) + 48 * 520 (data)
  assert.equal(job.length, 2 + 24 + widthBytes * height);
  assert.deepEqual([...job.subarray(0, 2)], [0x1b, 0x40]);

  // Band 1 header at offset 2: xL=48, xH=0, yL=255, yH=0
  const b1 = 2;
  assert.deepEqual([...job.subarray(b1, b1 + 8)], [0x1d, 0x76, 0x30, 0x00, 48, 0, 255, 0]);

  // Band 2 header at offset 2 + 8 + 48*255: yL=255, yH=0
  const b2 = b1 + 8 + widthBytes * 255;
  assert.deepEqual([...job.subarray(b2, b2 + 8)], [0x1d, 0x76, 0x30, 0x00, 48, 0, 255, 0]);

  // Band 3 header at offset b2 + 8 + 48*255: yL=10, yH=0
  const b3 = b2 + 8 + widthBytes * 255;
  assert.deepEqual([...job.subarray(b3, b3 + 8)], [0x1d, 0x76, 0x30, 0x00, 48, 0, 10, 0]);
});

test('rgbaToMonoBitmap packs RGBA pixels into 1-bit MSB-first monochrome using threshold 160', () => {
  assert.equal(DEFAULT_MONO_THRESHOLD, 160);
  // 8x1 row: alternating black (0,0,0,255) and white (255,255,255,255) => 0b10101010 = 0xAA
  const rgba = new Uint8ClampedArray(8 * 1 * 4);
  for (let x = 0; x < 8; x++) {
    const dark = x % 2 === 0;
    const v = dark ? 20 : 240;
    rgba[x * 4] = v;
    rgba[x * 4 + 1] = v;
    rgba[x * 4 + 2] = v;
    rgba[x * 4 + 3] = 255;
  }
  const mono = rgbaToMonoBitmap(rgba, 8, 1);
  assert.equal(mono.width, 8);
  assert.equal(mono.height, 1);
  assert.equal(mono.widthBytes, 1);
  assert.deepEqual([...mono.data], [0xaa]);
});

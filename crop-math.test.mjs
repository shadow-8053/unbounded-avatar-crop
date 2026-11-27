import test from 'node:test';
import assert from 'node:assert/strict';

import {
    AVATAR_UPLOAD_PATHS,
    classifyCropBounds,
    computeCropDrawParams,
    computeFitFullCrop,
    extractInterceptInfo,
    parseAspectRatio,
} from './crop-math.js';

test('parseAspectRatio handles presets, original, free, and unknown keys', () => {
    assert.ok(Number.isNaN(parseAspectRatio('free', 1920, 1080)));
    assert.equal(parseAspectRatio('original', 1920, 1080), 1920 / 1080);
    assert.ok(Number.isNaN(parseAspectRatio('original', 0, 0)));
    assert.equal(parseAspectRatio('2:3', 100, 100), 2 / 3);
    assert.equal(parseAspectRatio('1:1', 100, 100), 1);
    assert.equal(parseAspectRatio('3:4', 100, 100), 3 / 4);
    assert.equal(parseAspectRatio('4:3', 100, 100), 4 / 3);
    assert.equal(parseAspectRatio('16:9', 100, 100), 16 / 9);
    assert.equal(parseAspectRatio('9:16', 100, 100), 9 / 16);
    assert.ok(Number.isNaN(parseAspectRatio('nonexistent', 100, 100)));
});

test('classifyCropBounds clamps sub-pixel jitter in-bounds and flags out-of-bounds', () => {
    // Floating-point overshoot within epsilon should be treated as in-bounds and clamped
    const jitter = classifyCropBounds({ x: -1e-13, y: -0.2, width: 1000.2, height: 800.1 }, 1000, 800);
    assert.equal(jitter.outOfBounds, false);
    assert.deepEqual(jitter.clamped, { x: 0, y: 0, width: 1000, height: 800 });

    // Strictly in-bounds sub-crop
    const sub = classifyCropBounds({ x: 100, y: 50, width: 400, height: 300 }, 1000, 800);
    assert.equal(sub.outOfBounds, false);
    assert.deepEqual(sub.clamped, { x: 100, y: 50, width: 400, height: 300 });

    // Out of bounds on left, top, right, bottom
    for (const crop of [
        { x: -10, y: 0, width: 500, height: 500 },
        { x: 0, y: -10, width: 500, height: 500 },
        { x: 600, y: 0, width: 500, height: 500 },
        { x: 0, y: 400, width: 500, height: 500 },
    ]) {
        const res = classifyCropBounds(crop, 1000, 800);
        assert.equal(res.outOfBounds, true);
    }
});

test('computeFitFullCrop expands crop box to fit full image in target ratio', () => {
    // Wide 1600x900 into 2:3 -> width stays 1600, height expands to 2400 centered vertically
    const wide = computeFitFullCrop(1600, 900, 2 / 3);
    assert.equal(wide.x, 0);
    assert.equal(wide.width, 1600);
    assert.equal(wide.height, 2400);
    assert.equal(wide.y, -750);

    // Tall 800x1600 into 16:9 -> height stays 1600, width expands to 2844.44 centered horizontally
    const tall = computeFitFullCrop(800, 1600, 16 / 9);
    assert.equal(tall.y, 0);
    assert.equal(tall.height, 1600);
    assert.ok(Math.abs(tall.width - 1600 * (16 / 9)) < 1e-6);
    assert.ok(Math.abs(tall.x - -(tall.width - 800) / 2) < 1e-6);

    // Square 1000x1000 into 1:1 -> exact fit
    const sq = computeFitFullCrop(1000, 1000, 1);
    assert.deepEqual(sq, { x: 0, y: 0, width: 1000, height: 1000 });

    // Free / NaN -> full image
    const free = computeFitFullCrop(1200, 800, NaN);
    assert.deepEqual(free, { x: 0, y: 0, width: 1200, height: 800 });
});

test('computeCropDrawParams handles full dims, out-of-bounds offset, resize cap, and maxDimension', () => {
    // Out-of-bounds crop at full dimensions
    const oob = computeCropDrawParams({ x: 0, y: -750, width: 1600, height: 2400 }, 1600, 900);
    assert.equal(oob.outWidth, 1600);
    assert.equal(oob.outHeight, 2400);
    assert.equal(oob.drawX, 0);
    assert.equal(oob.drawY, 750);
    assert.equal(oob.drawWidth, 1600);
    assert.equal(oob.drawHeight, 900);
    assert.equal(oob.wasDownscaled, false);
    assert.ok(oob.blurW >= oob.outWidth && oob.blurH >= oob.outHeight);

    // Sub-crop in-bounds
    const sub = computeCropDrawParams({ x: 200, y: 100, width: 800, height: 600 }, 1600, 900);
    assert.equal(sub.drawX, -200);
    assert.equal(sub.drawY, -100);
    assert.equal(sub.outWidth, 800);
    assert.equal(sub.outHeight, 600);

    // 512x768 resize cap when enabled
    const capped = computeCropDrawParams(
        { x: 0, y: 0, width: 1024, height: 1536 },
        1024,
        1536,
        { maxFitWidth: 512, maxFitHeight: 768 },
    );
    assert.equal(capped.outWidth, 512);
    assert.equal(capped.outHeight, 768);
    assert.equal(capped.wasDownscaled, true);

    // Browser-safe maxDimension guard
    const huge = computeCropDrawParams({ x: 0, y: 0, width: 16384, height: 8192 }, 16384, 8192);
    assert.equal(huge.outWidth, 8192);
    assert.equal(huge.outHeight, 4096);
    assert.equal(huge.wasDownscaled, true);
});

test('extractInterceptInfo matches all avatar upload paths and strips crop safely', () => {
    for (const pathname of AVATAR_UPLOAD_PATHS) {
        const q = encodeURIComponent(JSON.stringify({ x: -10, y: 0, width: 500, height: 500, _ubCropId: 'id_123' }));
        const info = extractInterceptInfo(`${pathname}?foo=bar&crop=${q}`);
        assert.deepEqual(info, { cropId: 'id_123', cleanedUrl: `${pathname}?foo=bar` });
    }

    // Without _ubCropId -> null (let SillyTavern handle normally)
    const normalQ = encodeURIComponent(JSON.stringify({ x: 0, y: 0, width: 500, height: 500 }));
    assert.equal(extractInterceptInfo(`/api/avatars/upload?crop=${normalQ}`), null);

    // Non-avatar endpoint -> null
    const taggedQ = encodeURIComponent(JSON.stringify({ _ubCropId: 'id_123' }));
    assert.equal(extractInterceptInfo(`/api/other/route?crop=${taggedQ}`), null);

    // Invalid JSON -> null
    assert.equal(extractInterceptInfo('/api/avatars/upload?crop=%7Bbad'), null);
});

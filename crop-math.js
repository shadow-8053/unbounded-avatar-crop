export const ASPECT_RATIOS = Object.freeze({
    free: NaN,
    original: null,
    '2:3': 2 / 3,
    '1:1': 1,
    '3:4': 3 / 4,
    '4:3': 4 / 3,
    '9:16': 9 / 16,
    '16:9': 16 / 9,
});

export const AVATAR_UPLOAD_PATHS = new Set([
    '/api/avatars/upload',
    '/api/characters/create',
    '/api/characters/edit',
    '/api/characters/edit-avatar',
]);

/**
 * Resolve an aspect ratio key into a numeric ratio or NaN (free).
 * @param {string} key
 * @param {number} naturalWidth
 * @param {number} naturalHeight
 * @returns {number}
 */
export function parseAspectRatio(key, naturalWidth, naturalHeight) {
    if (key === 'free') {
        return NaN;
    }
    if (key === 'original') {
        return naturalWidth > 0 && naturalHeight > 0 ? naturalWidth / naturalHeight : NaN;
    }
    if (Object.prototype.hasOwnProperty.call(ASPECT_RATIOS, key)) {
        const val = ASPECT_RATIOS[key];
        return typeof val === 'number' ? val : NaN;
    }
    return NaN;
}

/**
 * Determine whether a crop box extends outside the source image and clamp coordinates.
 * In-bounds crops are clamped to valid integer pixel bounds so server-side Jimp does not throw
 * on sub-pixel floating point overshoots (e.g. -1e-13).
 * @param {{ x: number, y: number, width: number, height: number }} crop
 * @param {number} naturalWidth
 * @param {number} naturalHeight
 * @param {number} [epsilon=0.5]
 * @returns {{ outOfBounds: boolean, clamped: { x: number, y: number, width: number, height: number } }}
 */
export function classifyCropBounds(crop, naturalWidth, naturalHeight, epsilon = 0.5) {
    const natW = Math.max(1, Math.round(naturalWidth));
    const natH = Math.max(1, Math.round(naturalHeight));

    const inBounds =
        crop.x >= -epsilon &&
        crop.y >= -epsilon &&
        crop.x + crop.width <= natW + epsilon &&
        crop.y + crop.height <= natH + epsilon;

    if (!inBounds) {
        return {
            outOfBounds: true,
            clamped: {
                x: Math.round(crop.x),
                y: Math.round(crop.y),
                width: Math.max(1, Math.round(crop.width)),
                height: Math.max(1, Math.round(crop.height)),
            },
        };
    }

    const x = Math.min(Math.max(0, Math.round(crop.x)), Math.max(0, natW - 1));
    const y = Math.min(Math.max(0, Math.round(crop.y)), Math.max(0, natH - 1));
    const width = Math.min(Math.max(1, Math.round(crop.width)), Math.max(1, natW - x));
    const height = Math.min(Math.max(1, Math.round(crop.height)), Math.max(1, natH - y));

    return {
        outOfBounds: false,
        clamped: { x, y, width, height },
    };
}

/**
 * Compute a centered crop box that fits the entire image into the given aspect ratio
 * by expanding outward beyond the image edges as needed.
 * @param {number} naturalWidth
 * @param {number} naturalHeight
 * @param {number} aspectRatio
 * @returns {{ x: number, y: number, width: number, height: number }}
 */
export function computeFitFullCrop(naturalWidth, naturalHeight, aspectRatio) {
    if (!Number.isFinite(aspectRatio) || aspectRatio <= 0) {
        return { x: 0, y: 0, width: naturalWidth, height: naturalHeight };
    }

    const imgRatio = naturalWidth / naturalHeight;
    if (imgRatio > aspectRatio) {
        const width = naturalWidth;
        const height = naturalWidth / aspectRatio;
        return {
            x: 0,
            y: -(height - naturalHeight) / 2 + 0,
            width,
            height,
        };
    }

    const height = naturalHeight;
    const width = naturalHeight * aspectRatio;
    return {
        x: -(width - naturalWidth) / 2 + 0,
        y: 0,
        width,
        height,
    };
}

/**
 * Compute output canvas dimensions, source image draw coordinates, and blurred-cover
 * background coordinates for rendering both in-bounds and out-of-bounds crops.
 * @param {{ x: number, y: number, width: number, height: number }} crop
 * @param {number} naturalWidth
 * @param {number} naturalHeight
 * @param {{ maxDimension?: number, maxFitWidth?: number|null, maxFitHeight?: number|null }} [options]
 * @returns {{
 *   outWidth: number,
 *   outHeight: number,
 *   scale: number,
 *   drawX: number,
 *   drawY: number,
 *   drawWidth: number,
 *   drawHeight: number,
 *   blurX: number,
 *   blurY: number,
 *   blurW: number,
 *   blurH: number,
 *   wasDownscaled: boolean
 * }}
 */
export function computeCropDrawParams(
    crop,
    naturalWidth,
    naturalHeight,
    { maxDimension = 8192, maxFitWidth = null, maxFitHeight = null } = {},
) {
    const rawW = Math.max(1, Math.round(crop.width));
    const rawH = Math.max(1, Math.round(crop.height));

    let scale = 1;
    if (maxFitWidth && maxFitHeight && (rawW > maxFitWidth || rawH > maxFitHeight)) {
        scale = Math.min(maxFitWidth / rawW, maxFitHeight / rawH);
    }
    scale = Math.min(scale, maxDimension / rawW, maxDimension / rawH, 1);

    const outWidth = Math.max(1, Math.round(rawW * scale));
    const outHeight = Math.max(1, Math.round(rawH * scale));

    const drawX = Math.round(-crop.x * scale) + 0;
    const drawY = Math.round(-crop.y * scale) + 0;
    const drawWidth = Math.round(naturalWidth * scale);
    const drawHeight = Math.round(naturalHeight * scale);

    const blurCoverScale = Math.max(outWidth / naturalWidth, outHeight / naturalHeight) * 1.12;
    const blurW = Math.round(naturalWidth * blurCoverScale);
    const blurH = Math.round(naturalHeight * blurCoverScale);
    const blurX = Math.round((outWidth - blurW) / 2);
    const blurY = Math.round((outHeight - blurH) / 2);

    return {
        outWidth,
        outHeight,
        scale,
        drawX,
        drawY,
        drawWidth,
        drawHeight,
        blurX,
        blurY,
        blurW,
        blurH,
        wasDownscaled: scale < 1,
    };
}

/**
 * Check whether a fetch URL targets a SillyTavern avatar upload endpoint with a tagged
 * out-of-bounds crop, and return the crop ID plus a cleaned URL with `?crop=` stripped.
 * @param {string} urlString
 * @param {string} [baseOrigin='http://localhost']
 * @returns {{ cropId: string, cleanedUrl: string } | null}
 */
export function extractInterceptInfo(urlString, baseOrigin = 'http://localhost') {
    if (typeof urlString !== 'string' || !urlString) {
        return null;
    }

    let parsed;
    try {
        parsed = new URL(urlString, baseOrigin);
    } catch {
        return null;
    }

    if (!AVATAR_UPLOAD_PATHS.has(parsed.pathname) || !parsed.searchParams.has('crop')) {
        return null;
    }

    let cropObj;
    try {
        cropObj = JSON.parse(parsed.searchParams.get('crop') || '');
    } catch {
        return null;
    }

    if (typeof cropObj?._ubCropId !== 'string' || cropObj._ubCropId.length === 0) {
        return null;
    }

    parsed.searchParams.delete('crop');
    const isAbsolute = /^https?:\/\//i.test(urlString);
    const cleanedUrl = isAbsolute
        ? parsed.href
        : `${parsed.pathname}${parsed.search}${parsed.hash}`;

    return {
        cropId: cropObj._ubCropId,
        cleanedUrl,
    };
}

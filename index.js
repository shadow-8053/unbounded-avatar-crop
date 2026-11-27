import {
    classifyCropBounds,
    computeCropDrawParams,
    computeFitFullCrop,
    extractInterceptInfo,
    parseAspectRatio,
} from './crop-math.js';

const EXTENSION_NAME = 'unbounded-avatar-crop';
const DEFAULT_SETTINGS = {
    enabled: true,
    defaultAspectRatio: 'free',
    keepFullDimensions: true,
    allowOutOfBounds: true,
    fillMode: 'transparent',
    fillColor: '#000000',
};

const RATIO_BUTTONS = [
    { key: 'free', label: 'Free' },
    { key: 'original', label: 'Original' },
    { key: '2:3', label: '2:3' },
    { key: '1:1', label: '1:1' },
    { key: '3:4', label: '3:4' },
    { key: '4:3', label: '4:3' },
    { key: '16:9', label: '16:9' },
    { key: '9:16', label: '9:16' },
];

const MAX_PENDING_CROPS = 5;
const pendingCrops = new Map();

function getSettings() {
    const ctx = globalThis.SillyTavern?.getContext?.();
    if (!ctx) {
        return { ...DEFAULT_SETTINGS };
    }
    ctx.extensionSettings[EXTENSION_NAME] = ctx.extensionSettings[EXTENSION_NAME] || {};
    const store = ctx.extensionSettings[EXTENSION_NAME];
    for (const [key, val] of Object.entries(DEFAULT_SETTINGS)) {
        if (store[key] === undefined) {
            store[key] = val;
        }
    }
    return store;
}

function saveSettings() {
    globalThis.SillyTavern?.getContext?.()?.saveSettingsDebounced?.();
}

function rememberPendingCrop(cropId, blobPromise) {
    if (pendingCrops.size >= MAX_PENDING_CROPS) {
        const oldestKey = pendingCrops.keys().next().value;
        if (oldestKey !== undefined) {
            pendingCrops.delete(oldestKey);
        }
    }
    pendingCrops.set(cropId, blobPromise);
}

function canvasToPngBlob(canvas) {
    return new Promise((resolve, reject) => {
        canvas.toBlob((blob) => {
            if (blob) {
                resolve(blob);
            } else {
                reject(new Error('Failed to encode cropped canvas to PNG'));
            }
        }, 'image/png');
    });
}

function fitCanvasToBox(cropper, boxWidth, boxHeight, targetCenterX, targetCenterY) {
    const container = cropper.getContainerData();
    if (!container || container.width <= 0 || container.height <= 0 || boxWidth <= 0 || boxHeight <= 0) {
        return;
    }

    const imageData = cropper.getImageData();
    const natW = imageData?.naturalWidth || 0;
    const natH = imageData?.naturalHeight || 0;
    if (natW <= 0 || natH <= 0) {
        return;
    }

    const scale = Math.min((container.width * 0.85) / boxWidth, (container.height * 0.85) / boxHeight);
    const canvasWidth = natW * scale;
    const canvasHeight = natH * scale;
    const left = container.width / 2 - targetCenterX * scale;
    const top = container.height / 2 - targetCenterY * scale;

    cropper.setCanvasData({ left, top, width: canvasWidth, height: canvasHeight });
}

function renderUnboundedCanvas(imgEl, session) {
    const natW = imgEl?.naturalWidth || session.naturalWidth || 1;
    const natH = imgEl?.naturalHeight || session.naturalHeight || 1;
    const crop = session.rawCrop || { x: 0, y: 0, width: natW, height: natH };

    const params = computeCropDrawParams(crop, natW, natH, {
        maxDimension: 8192,
        maxFitWidth: session.keepFullDimensions ? null : 512,
        maxFitHeight: session.keepFullDimensions ? null : 768,
    });

    const canvas = document.createElement('canvas');
    canvas.width = params.outWidth;
    canvas.height = params.outHeight;
    const ctx = canvas.getContext('2d');

    if (session.fillMode === 'solid') {
        ctx.fillStyle = session.fillColor || '#000000';
        ctx.fillRect(0, 0, params.outWidth, params.outHeight);
    } else if (session.fillMode === 'blur') {
        ctx.save();
        ctx.filter = 'blur(24px)';
        ctx.drawImage(imgEl, params.blurX, params.blurY, params.blurW, params.blurH);
        ctx.restore();
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(imgEl, params.drawX, params.drawY, params.drawWidth, params.drawHeight);

    return canvas;
}

function buildToolbar($wrap, imgEl, cropper, session, lastDetailRef) {
    $wrap.find('.uac-toolbar').remove();

    const $toolbar = $('<div class="uac-toolbar"></div>');
    const $row1 = $('<div class="uac-toolbar-row"></div>');
    const $row2 = $('<div class="uac-toolbar-row"></div>');

    const ratioButtons = new Map();
    for (const { key, label } of RATIO_BUTTONS) {
        const $btn = $('<button type="button" class="uac-btn"></button>')
            .text(label)
            .on('click', () => {
                session.ratioKey = key;
                const natW = imgEl.naturalWidth || session.naturalWidth;
                const natH = imgEl.naturalHeight || session.naturalHeight;
                cropper.setAspectRatio(parseAspectRatio(key, natW, natH));
                updateActiveRatio();
            });
        ratioButtons.set(key, $btn);
        $row1.append($btn);
    }

    function updateActiveRatio() {
        for (const [key, $btn] of ratioButtons.entries()) {
            $btn.toggleClass('uac-active', key === session.ratioKey);
        }
    }

    const $fullBtn = $('<button type="button" class="uac-btn" title="Select 100% of the image without cropping"></button>')
        .text('Full Image')
        .on('click', () => {
            const natW = imgEl.naturalWidth || session.naturalWidth;
            const natH = imgEl.naturalHeight || session.naturalHeight;
            if (natW <= 0 || natH <= 0) return;
            session.ratioKey = 'free';
            updateActiveRatio();
            cropper.setAspectRatio(NaN);
            fitCanvasToBox(cropper, natW, natH, natW / 2, natH / 2);
            cropper.setData({ x: 0, y: 0, width: natW, height: natH });
        });

    const $fitFullBtn = $('<button type="button" class="uac-btn" title="Fit the entire image inside the active aspect ratio using padding"></button>')
        .text('Fit Full')
        .on('click', () => {
            const natW = imgEl.naturalWidth || session.naturalWidth;
            const natH = imgEl.naturalHeight || session.naturalHeight;
            if (natW <= 0 || natH <= 0) return;

            let ratio = parseAspectRatio(session.ratioKey, natW, natH);
            if (!Number.isFinite(ratio) || ratio <= 0) {
                session.ratioKey = '2:3';
                ratio = parseAspectRatio('2:3', natW, natH);
                updateActiveRatio();
            }

            cropper.setAspectRatio(ratio);
            const fitCrop = computeFitFullCrop(natW, natH, ratio);
            fitCanvasToBox(
                cropper,
                fitCrop.width,
                fitCrop.height,
                fitCrop.x + fitCrop.width / 2,
                fitCrop.y + fitCrop.height / 2,
            );
            cropper.setData(fitCrop);
        });

    const $zoomOutBtn = $('<button type="button" class="uac-btn" title="Zoom out"></button>')
        .text('−')
        .on('click', () => cropper.zoom(-0.15));

    const $zoomInBtn = $('<button type="button" class="uac-btn" title="Zoom in"></button>')
        .text('+')
        .on('click', () => cropper.zoom(0.15));

    const $centerBtn = $('<button type="button" class="uac-btn" title="Fit current selection in view"></button>')
        .text('Center')
        .on('click', () => {
            const data = cropper.getData();
            if (!data || data.width <= 0 || data.height <= 0) return;
            fitCanvasToBox(cropper, data.width, data.height, data.x + data.width / 2, data.y + data.height / 2);
        });

    $row1.append(
        $('<span class="uac-sep"></span>'),
        $fullBtn,
        $fitFullBtn,
        $('<span class="uac-sep"></span>'),
        $zoomOutBtn,
        $zoomInBtn,
        $centerBtn,
    );

    const $keepFullCheck = $('<input type="checkbox" />')
        .prop('checked', session.keepFullDimensions)
        .on('change', function () {
            session.keepFullDimensions = Boolean($(this).prop('checked'));
            if (lastDetailRef.current) {
                lastDetailRef.current.want_resize = !session.keepFullDimensions;
            }
            updateDimsReadout();
        });

    const $keepFullLabel = $('<label class="uac-inline-check"></label>')
        .append($keepFullCheck, $('<span>Keep full dims</span>'));

    const $fillSelect = $('<select class="uac-select"></select>')
        .append(
            '<option value="transparent">Transparent</option>',
            '<option value="solid">Solid color</option>',
            '<option value="blur">Blurred image</option>',
        )
        .val(session.fillMode)
        .on('change', function () {
            session.fillMode = String($(this).val());
            $colorInput.toggle(session.fillMode === 'solid');
        });

    const $colorInput = $('<input type="color" class="uac-color-input" title="Padding fill color" />')
        .val(session.fillColor)
        .toggle(session.fillMode === 'solid')
        .on('input', function () {
            session.fillColor = String($(this).val());
        });

    const $fillWrap = $('<label class="uac-inline-select"></label>')
        .append($('<span>Padding:</span>'), $fillSelect, $colorInput);

    const $dimsReadout = $('<span class="uac-dims-readout"></span>');

    $row2.append($keepFullLabel, $('<span class="uac-sep"></span>'), $fillWrap, $dimsReadout);
    $toolbar.append($row1, $row2);
    $wrap.prepend($toolbar);

    function updateDimsReadout() {
        const natW = imgEl.naturalWidth || session.naturalWidth || 0;
        const natH = imgEl.naturalHeight || session.naturalHeight || 0;
        const crop = session.rawCrop || { x: 0, y: 0, width: natW, height: natH };
        const params = computeCropDrawParams(crop, Math.max(1, natW), Math.max(1, natH), {
            maxDimension: 8192,
            maxFitWidth: session.keepFullDimensions ? null : 512,
            maxFitHeight: session.keepFullDimensions ? null : 768,
        });

        let text = `Output: ${params.outWidth} × ${params.outHeight} px`;
        if (natW > 0 && natH > 0) {
            text += ` · Original: ${natW} × ${natH}`;
        }

        $dimsReadout.empty().text(text);
        if (session.outOfBounds) {
            $dimsReadout.append($('<span class="uac-oob-badge">Beyond borders</span>'));
        }
        $wrap.toggleClass('uac-out-of-bounds', Boolean(session.outOfBounds));
    }

    updateActiveRatio();
    updateDimsReadout();

    return { updateDimsReadout, updateActiveRatio };
}

function installCropperHook() {
    const $ = globalThis.jQuery;
    if (!$?.fn?.cropper || $.fn.cropper.__uacWrapped) {
        return;
    }

    const origCropper = $.fn.cropper;

    const wrappedCropper = function (options, ...rest) {
        const settings = getSettings();
        const isInit =
            settings.enabled &&
            options &&
            typeof options === 'object' &&
            !Array.isArray(options) &&
            this.hasClass('popup-crop-image');

        if (!isInit) {
            return origCropper.apply(this, [options, ...rest]);
        }

        const $img = this.first();
        const imgEl = $img.get(0);
        const $wrap = $img.closest('.popup-crop-wrap');

        const session = {
            id: `uac_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            rawCrop: null,
            outOfBounds: false,
            keepFullDimensions: Boolean(settings.keepFullDimensions),
            fillMode: settings.fillMode || 'transparent',
            fillColor: settings.fillColor || '#000000',
            ratioKey: settings.defaultAspectRatio || 'free',
            naturalWidth: 0,
            naturalHeight: 0,
        };

        const lastDetailRef = { current: null };
        let toolbarApi = null;

        const origCrop = options.crop;
        const origReady = options.ready;

        const patchedOptions = {
            ...options,
            viewMode: settings.allowOutOfBounds ? 0 : 2,
            autoCropArea: 1,
            aspectRatio:
                session.ratioKey === 'free' || session.ratioKey === 'original'
                    ? NaN
                    : parseAspectRatio(session.ratioKey, 1, 1),
            ready(event) {
                origReady?.call(this, event);
                const cropper = $img.data('cropper');
                const natW = imgEl?.naturalWidth || 0;
                const natH = imgEl?.naturalHeight || 0;
                session.naturalWidth = natW;
                session.naturalHeight = natH;

                if (cropper && natW > 0 && natH > 0) {
                    if (session.ratioKey === 'original') {
                        cropper.setAspectRatio(natW / natH);
                    }
                    if (session.ratioKey === 'free' || session.ratioKey === 'original') {
                        fitCanvasToBox(cropper, natW, natH, natW / 2, natH / 2);
                        cropper.setData({ x: 0, y: 0, width: natW, height: natH });
                    }
                }
                toolbarApi?.updateDimsReadout();
            },
            crop(event) {
                origCrop?.call(this, event);
                if (!event?.detail || !imgEl) {
                    return;
                }

                lastDetailRef.current = event.detail;
                const natW = imgEl.naturalWidth || session.naturalWidth;
                const natH = imgEl.naturalHeight || session.naturalHeight;
                if (natW <= 0 || natH <= 0) {
                    return;
                }

                session.naturalWidth = natW;
                session.naturalHeight = natH;
                session.rawCrop = {
                    x: event.detail.x,
                    y: event.detail.y,
                    width: event.detail.width,
                    height: event.detail.height,
                };

                const { outOfBounds, clamped } = classifyCropBounds(session.rawCrop, natW, natH);
                session.outOfBounds = outOfBounds;
                event.detail.want_resize = !session.keepFullDimensions;

                if (outOfBounds) {
                    event.detail._ubCropId = session.id;
                } else {
                    delete event.detail._ubCropId;
                    event.detail.x = clamped.x;
                    event.detail.y = clamped.y;
                    event.detail.width = clamped.width;
                    event.detail.height = clamped.height;
                }

                toolbarApi?.updateDimsReadout();
            },
        };

        const result = origCropper.call(this, patchedOptions, ...rest);
        const cropper = $img.data('cropper');

        if (cropper && $wrap.length) {
            toolbarApi = buildToolbar($wrap, imgEl, cropper, session, lastDetailRef);

            cropper.getCroppedCanvas = () => {
                const canvas = renderUnboundedCanvas(imgEl, session);

                if (session.outOfBounds) {
                    rememberPendingCrop(session.id, canvasToPngBlob(canvas));

                    if (session.fillMode === 'transparent') {
                        const origToDataURL = canvas.toDataURL.bind(canvas);
                        canvas.toDataURL = (_type, ...args) => origToDataURL('image/png', ...args);
                    }
                }

                return canvas;
            };
        }

        return result;
    };

    Object.assign(wrappedCropper, origCropper);
    wrappedCropper.__uacWrapped = true;
    $.fn.cropper = wrappedCropper;
}

function installFetchInterceptor() {
    if (typeof globalThis.fetch !== 'function' || globalThis.fetch.__uacWrapped) {
        return;
    }

    const origFetch = globalThis.fetch.bind(globalThis);

    // shortcut: intercepts FormData fetch uploads to ST avatar endpoints; update AVATAR_UPLOAD_PATHS if ST adds new crop endpoints.
    const wrappedFetch = async function (input, init) {
        const urlStr =
            typeof input === 'string'
                ? input
                : input instanceof URL
                    ? input.href
                    : input?.url;

        const info = extractInterceptInfo(urlStr, globalThis.location?.origin || 'http://localhost');

        if (info && pendingCrops.has(info.cropId) && init?.body instanceof FormData) {
            try {
                const blob = await pendingCrops.get(info.cropId);
                init.body.set('avatar', new File([blob], 'avatar.png', { type: 'image/png' }));
                return origFetch(info.cleanedUrl, init);
            } finally {
                pendingCrops.delete(info.cropId);
            }
        }

        return origFetch(input, init);
    };

    wrappedFetch.__uacWrapped = true;
    globalThis.fetch = wrappedFetch;
}

async function mountSettings() {
    const $ = globalThis.jQuery;
    if (!$) return;

    const settingsUrl = new URL('./settings.html', import.meta.url).href;
    const html = await $.get(settingsUrl);
    const $target = $('#extensions_settings2').length ? $('#extensions_settings2') : $('#extensions_settings');
    $target.append(html);

    const settings = getSettings();

    $('#uac_enabled')
        .prop('checked', Boolean(settings.enabled))
        .on('change', function () {
            settings.enabled = Boolean($(this).prop('checked'));
            saveSettings();
        });

    $('#uac_default_ratio')
        .val(settings.defaultAspectRatio)
        .on('change', function () {
            settings.defaultAspectRatio = String($(this).val());
            saveSettings();
        });

    $('#uac_keep_full_dims')
        .prop('checked', Boolean(settings.keepFullDimensions))
        .on('change', function () {
            settings.keepFullDimensions = Boolean($(this).prop('checked'));
            saveSettings();
        });

    $('#uac_allow_out_of_bounds')
        .prop('checked', Boolean(settings.allowOutOfBounds))
        .on('change', function () {
            settings.allowOutOfBounds = Boolean($(this).prop('checked'));
            saveSettings();
        });

    const syncFillColorVisibility = () => {
        $('#uac_fill_color').prop('disabled', settings.fillMode !== 'solid');
    };

    $('#uac_fill_mode')
        .val(settings.fillMode)
        .on('change', function () {
            settings.fillMode = String($(this).val());
            syncFillColorVisibility();
            saveSettings();
        });

    $('#uac_fill_color')
        .val(settings.fillColor)
        .on('input', function () {
            settings.fillColor = String($(this).val());
            saveSettings();
        });

    syncFillColorVisibility();
}

globalThis.jQuery?.(async () => {
    try {
        installCropperHook();
        installFetchInterceptor();
        await mountSettings();
        console.log(`[${EXTENSION_NAME}] Loaded`);
    } catch (error) {
        console.error(`[${EXTENSION_NAME}] Failed to initialize:`, error);
    }
});

const crypto = require('crypto');

let electronNativeImage = null;
try {
  electronNativeImage = require('electron').nativeImage;
} catch {
  // Allows running unit tests in plain Node.js without Electron
}

/**
 * Computes luminance statistics over a sampled grid of BGRA/RGBA pixels.
 * Distinguishes flat black/blank frames from naturally dark UI content (e.g. dark IDEs).
 */
function analyzeBitmapPixels(bitmap, width, height) {
  if (!bitmap || width <= 0 || height <= 0 || bitmap.length < width * height * 4) {
    return { valid: false, reason: 'CORRUPTED_BITMAP', meanLuminance: 0, stdDev: 0 };
  }

  const stepX = Math.max(1, Math.floor(width / 64));
  const stepY = Math.max(1, Math.floor(height / 64));
  let sum = 0;
  let sumSq = 0;
  let count = 0;

  for (let y = 0; y < height; y += stepY) {
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x += stepX) {
      const idx = rowOffset + x * 4;
      // Electron toBitmap() returns BGRA on Windows; luminance weights are symmetric enough for R/B check
      const b = bitmap[idx];
      const g = bitmap[idx + 1];
      const r = bitmap[idx + 2];
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      sum += lum;
      sumSq += lum * lum;
      count++;
    }
  }

  const mean = count > 0 ? sum / count : 0;
  const variance = count > 0 ? Math.max(0, sumSq / count - mean * mean) : 0;
  const stdDev = Math.sqrt(variance);

  const isBlackFrame = mean < 3.0 && stdDev < 1.2;
  const isBlankFrame = !isBlackFrame && stdDev < 1.2;

  return {
    valid: !isBlackFrame && !isBlankFrame,
    isBlackFrame,
    isBlankFrame,
    reason: isBlackFrame ? 'BLACK_FRAME' : isBlankFrame ? 'BLANK_FRAME' : 'OK',
    meanLuminance: Number(mean.toFixed(2)),
    stdDev: Number(stdDev.toFixed(2)),
  };
}

/**
 * Validates a captured screenshot (dataUrl, Buffer, or pre-decoded { width, height, bitmap }).
 */
function validateScreenshot(input, opts = {}) {
  const { minWidth = 64, minHeight = 64, previousHash = null } = opts;

  let width = 0;
  let height = 0;
  let bitmap = null;
  let rawBytes = null;

  try {
    if (input && typeof input === 'object' && !Buffer.isBuffer(input) && input.bitmap) {
      width = input.width;
      height = input.height;
      bitmap = input.bitmap;
      rawBytes = bitmap;
    } else if (typeof input === 'string') {
      if (!input.startsWith('data:image/')) {
        return { valid: false, reason: 'INVALID_DATA_URL', width: 0, height: 0 };
      }
      if (!electronNativeImage) {
        return { valid: false, reason: 'NO_IMAGE_DECODER', width: 0, height: 0 };
      }
      const img = electronNativeImage.createFromDataURL(input);
      const b64 = input.split(',')[1] || '';
      rawBytes = Buffer.from(b64, 'base64');
      if (!img || img.isEmpty()) {
        return { valid: false, reason: 'CORRUPTED_IMAGE', width: 0, height: 0 };
      }
      ({ width, height } = img.getSize());
      bitmap = img.toBitmap();
    } else if (Buffer.isBuffer(input)) {
      if (!electronNativeImage) {
        return { valid: false, reason: 'NO_IMAGE_DECODER', width: 0, height: 0 };
      }
      rawBytes = input;
      const img = electronNativeImage.createFromBuffer(input);
      if (!img || img.isEmpty()) {
        return { valid: false, reason: 'CORRUPTED_IMAGE', width: 0, height: 0 };
      }
      ({ width, height } = img.getSize());
      bitmap = img.toBitmap();
    } else {
      return { valid: false, reason: 'INVALID_INPUT', width: 0, height: 0 };
    }
  } catch (err) {
    return { valid: false, reason: 'DECODE_ERROR', error: err.message, width: 0, height: 0 };
  }

  if (width < minWidth || height < minHeight) {
    return {
      valid: false,
      reason: 'RESOLUTION_TOO_LOW',
      width,
      height,
    };
  }

  const pixelStats = analyzeBitmapPixels(bitmap, width, height);
  const frameHash = crypto.createHash('sha256').update(rawBytes || bitmap).digest('hex').slice(0, 16);
  const isDuplicateFrame = Boolean(previousHash && previousHash === frameHash);

  return {
    valid: pixelStats.valid,
    reason: pixelStats.reason,
    width,
    height,
    meanLuminance: pixelStats.meanLuminance,
    stdDev: pixelStats.stdDev,
    isBlackFrame: pixelStats.isBlackFrame,
    isBlankFrame: pixelStats.isBlankFrame,
    isDuplicateFrame,
    frameHash,
    byteSize: rawBytes ? rawBytes.length : 0,
  };
}

/**
 * Ensures screenshot payload fits AI API size limits and uses valid image/jpeg encoding.
 */
function prepareAiImagePayload(dataUrl, opts = {}) {
  const { maxBytes = 2_400_000, maxWidth = 1920 } = opts;
  if (!dataUrl || typeof dataUrl !== 'string') return null;

  const b64 = dataUrl.split(',')[1] || '';
  if (!b64) return null;

  const buf = Buffer.from(b64, 'base64');
  if (!electronNativeImage) {
    return { base64: b64, mimeType: 'image/jpeg', byteSize: buf.length, resized: false };
  }

  let img = electronNativeImage.createFromBuffer(buf);
  if (img.isEmpty()) return null;

  let { width, height } = img.getSize();
  let resized = false;

  if (width > maxWidth) {
    const newHeight = Math.max(1, Math.round((height * maxWidth) / width));
    img = img.resize({ width: maxWidth, height: newHeight, quality: 'good' });
    ({ width, height } = img.getSize());
    resized = true;
  }

  let outBuf = img.toJPEG(82);
  let quality = 70;
  while (outBuf.length > maxBytes && quality >= 40) {
    outBuf = img.toJPEG(quality);
    resized = true;
    quality -= 15;
  }

  return {
    base64: outBuf.toString('base64'),
    mimeType: 'image/jpeg',
    width,
    height,
    byteSize: outBuf.length,
    resized,
  };
}

module.exports = {
  analyzeBitmapPixels,
  validateScreenshot,
  prepareAiImagePayload,
};

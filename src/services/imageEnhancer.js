const sharp = require('sharp');

/**
 * Kırpma (crop) parametrelerini görsel sınırlarına göre doğrular.
 * @param {Object} crop - { left, top, width, height }
 * @param {Object} dimensions - { width: number, height: number }
 * @returns {{ left: number, top: number, width: number, height: number }}
 */
function validateCropOptions(crop, dimensions) {
  if (!crop || typeof crop !== 'object') {
    throw new Error('Kırpma parametreleri (crop) bir nesne olmalıdır.');
  }

  const isPercent = crop.unit === 'percent';
  const rawLeft = Number(crop.left);
  const rawTop = Number(crop.top);
  const rawWidth = Number(crop.width);
  const rawHeight = Number(crop.height);

  if (
    !Number.isFinite(rawLeft) ||
    !Number.isFinite(rawTop) ||
    !Number.isFinite(rawWidth) ||
    !Number.isFinite(rawHeight)
  ) {
    throw new Error('Kırpma parametreleri (left, top, width, height) geçerli sayılar olmalıdır.');
  }

  if (rawWidth <= 0 || rawHeight <= 0) {
    throw new Error('Kırpma genişliği ve yüksekliği sıfırdan büyük olmalıdır.');
  }

  if (rawLeft < 0 || rawTop < 0) {
    throw new Error('Kırpma başlangıç koordinatları negatif olamaz.');
  }

  const { width: imgW, height: imgH } = dimensions || {};
  if (!imgW || !imgH) {
    throw new Error('Görsel boyutları doğrulanamadı.');
  }

  if (isPercent) {
    if (rawLeft + rawWidth > 100.001 || rawTop + rawHeight > 100.001) {
      throw new Error(
        `Kırpma alanı görsel sınırlarını aşıyor: yüzde sınırı (%100x%100), istenen alan (%${rawWidth}x%${rawHeight} @ sol:%${rawLeft}, üst:%${rawTop}).`
      );
    }
    const left = Math.min(imgW - 1, Math.max(0, Math.round((rawLeft / 100) * imgW)));
    const top = Math.min(imgH - 1, Math.max(0, Math.round((rawTop / 100) * imgH)));
    const width = Math.max(1, Math.min(imgW - left, Math.round((rawWidth / 100) * imgW)));
    const height = Math.max(1, Math.min(imgH - top, Math.round((rawHeight / 100) * imgH)));
    return { left, top, width, height };
  }

  const left = Math.round(rawLeft);
  const top = Math.round(rawTop);
  const width = Math.round(rawWidth);
  const height = Math.round(rawHeight);

  if (width <= 0 || height <= 0) {
    throw new Error('Kırpma genişliği ve yüksekliği sıfırdan büyük olmalıdır.');
  }

  if (left + width > imgW || top + height > imgH) {
    throw new Error(
      `Kırpma alanı görsel sınırlarını aşıyor: görsel boyutu (${imgW}x${imgH}), istenen alan (${width}x${height} @ sol:${left}, üst:${top}).`
    );
  }

  return { left, top, width, height };
}

/**
 * Yatay izdüşüm profili varyansı (horizontal projection profile variance) ile
 * sınav kağıdı görselinin eğim açısını (skew angle) hesaplar.
 * @param {Buffer} imageBuffer - Görsel tamponu
 * @param {Object} [options={}] - { maxAngle, coarseStep, fineStep }
 * @returns {Promise<number>} - Düzeltme açısı (derece cinsinden)
 */
async function estimateSkewAngle(imageBuffer, options = {}) {
  if (!imageBuffer || !Buffer.isBuffer(imageBuffer) || imageBuffer.length === 0) {
    throw new Error('Geçersiz veya boş görsel verisi (imageBuffer).');
  }

  const maxAngle = typeof options.maxAngle === 'number' ? Math.min(45, Math.abs(options.maxAngle)) : 10;
  const coarseStep = typeof options.coarseStep === 'number' ? options.coarseStep : 1.0;
  const fineStep = typeof options.fineStep === 'number' ? options.fineStep : 0.2;

  // Hızlı hesaplama için görseli küçük gri tonlamalı küçük resme indirge
  const thumbnail = await sharp(imageBuffer)
    .resize({ width: 300, height: 400, fit: 'inside' })
    .grayscale()
    .normalize()
    .png()
    .toBuffer();

  async function getVarianceForAngle(angle) {
    const rotated = await sharp(thumbnail)
      .rotate(angle, { background: '#ffffff' })
      .raw()
      .toBuffer({ resolveWithObject: true });

    const w = rotated.info.width;
    const h = rotated.info.height;
    const data = rotated.data;

    const marginY = Math.floor(h * 0.1);
    const marginX = Math.floor(w * 0.1);
    const startY = marginY;
    const endY = h - marginY;
    const startX = marginX;
    const endX = w - marginX;
    const activeHeight = endY - startY;

    if (activeHeight <= 0 || endX <= startX) return 0;

    const rowSums = new Float64Array(activeHeight);
    let totalDark = 0;

    for (let y = startY; y < endY; y++) {
      let darkCount = 0;
      const rowOffset = y * w;
      for (let x = startX; x < endX; x++) {
        if (data[rowOffset + x] < 140) {
          darkCount++;
        }
      }
      const idx = y - startY;
      rowSums[idx] = darkCount;
      totalDark += darkCount;
    }

    if (totalDark === 0) return 0;

    const mean = totalDark / activeHeight;
    let variance = 0;
    for (let i = 0; i < activeHeight; i++) {
      const diff = rowSums[i] - mean;
      variance += diff * diff;
    }
    return variance / activeHeight;
  }

  let bestAngle = 0;
  let maxVariance = -1;

  for (let a = -maxAngle; a <= maxAngle; a += coarseStep) {
    const v = await getVarianceForAngle(a);
    if (v > maxVariance) {
      maxVariance = v;
      bestAngle = a;
    }
  }

  const fineMin = Math.max(-maxAngle, bestAngle - coarseStep);
  const fineMax = Math.min(maxAngle, bestAngle + coarseStep);

  for (let a = fineMin; a <= fineMax; a += fineStep) {
    const v = await getVarianceForAngle(a);
    if (v > maxVariance) {
      maxVariance = v;
      bestAngle = a;
    }
  }

  const zeroVariance = await getVarianceForAngle(0);
  if (Math.abs(bestAngle) <= 0.5 || (maxVariance - zeroVariance) / (zeroVariance || 1) < 0.05) {
    return 0;
  }

  return Math.round(bestAngle * 10) / 10;
}

/**
 * Sınav kağıdı görseli üzerinde döndürme, eğim düzeltme, kırpma, kontrast/aydınlatma
 * ve binarizasyon iyileştirmelerini uygular.
 * @param {Buffer} imageBuffer - Görsel tamponu
 * @param {Object} [options={}] - İyileştirme ayarları
 * @returns {Promise<{ enhancedBuffer: Buffer, metadata: { width: number, height: number, format: string, appliedOperations: string[] } }>}
 */
async function enhanceExamImage(imageBuffer, options = {}) {
  if (!imageBuffer || !Buffer.isBuffer(imageBuffer) || imageBuffer.length === 0) {
    throw new Error('Geçersiz veya boş görsel verisi (imageBuffer).');
  }

  let metadata;
  try {
    metadata = await sharp(imageBuffer).metadata();
  } catch (err) {
    throw new Error(`Görsel dosyası okunamadı veya format desteklenmiyor: ${err.message}`);
  }

  if (!metadata || !metadata.width || !metadata.height) {
    throw new Error('Görsel boyutları okunamadı veya sıfır.');
  }

  const appliedOperations = [];
  let currentBuffer = imageBuffer;
  let currentWidth = metadata.width;
  let currentHeight = metadata.height;

  // 1. Auto-Deskew & Rotation
  let totalAngle = 0;
  if (options.autoDeskew) {
    const deskewAngle = await estimateSkewAngle(currentBuffer);
    if (Math.abs(deskewAngle) > 0) {
      totalAngle += deskewAngle;
      appliedOperations.push(`autoDeskew(${deskewAngle}°)`);
    }
  }

  if (typeof options.rotateAngle === 'number' && !Number.isNaN(options.rotateAngle) && options.rotateAngle !== 0) {
    totalAngle += options.rotateAngle;
    appliedOperations.push(`rotate(${options.rotateAngle}°)`);
  }

  // Açıyı [0, 360) aralığına normalize et
  const normalizedAngle = ((totalAngle % 360) + 360) % 360;

  if (normalizedAngle !== 0) {
    const rotated = await sharp(currentBuffer)
      .rotate(normalizedAngle, { background: options.background || '#ffffff' })
      .toBuffer({ resolveWithObject: true });
    currentBuffer = rotated.data;
    currentWidth = rotated.info.width;
    currentHeight = rotated.info.height;
  }

  let pipeline = sharp(currentBuffer);

  // 2. Kırpma (Crop)
  if (options.crop) {
    const validatedCrop = validateCropOptions(options.crop, { width: currentWidth, height: currentHeight });
    pipeline = pipeline.extract(validatedCrop);
    appliedOperations.push(`crop(${validatedCrop.width}x${validatedCrop.height})`);
    currentWidth = validatedCrop.width;
    currentHeight = validatedCrop.height;
  }

  // 3. Kenar Boşluklarını Kırpma (Trim)
  if (options.trim) {
    pipeline = pipeline.trim();
    appliedOperations.push('trim');
  }

  // 4. Parlaklık (Brightness)
  if (typeof options.brightness === 'number' && !Number.isNaN(options.brightness) && options.brightness !== 1.0) {
    pipeline = pipeline.modulate({ brightness: Math.max(0.1, options.brightness) });
    appliedOperations.push(`brightness(${options.brightness})`);
  }

  // 5. Kontrast (Contrast)
  if (typeof options.contrast === 'number' && !Number.isNaN(options.contrast) && options.contrast !== 1.0) {
    const c = Math.max(0.1, options.contrast);
    // Doğrusal kontrast esnetme: y = c * (x - 128) + 128 = c * x + 128 * (1 - c)
    pipeline = pipeline.linear(c, 128 * (1 - c));
    appliedOperations.push(`contrast(${options.contrast})`);
  }

  // 6. CLAHE (Contrast Limited Adaptive Histogram Equalization)
  if (options.clahe) {
    const claheOpts = typeof options.clahe === 'object' && options.clahe !== null ? options.clahe : {};
    const width = Number(claheOpts.width) || 3;
    const height = Number(claheOpts.height) || 3;
    const maxSlope = Number(claheOpts.maxSlope) || 3;
    pipeline = pipeline.clahe({ width, height, maxSlope });
    appliedOperations.push(`clahe(${width}x${height}, slope:${maxSlope})`);
  }

  // 7. Normalizasyon (Histogram esnetme)
  if (options.normalize) {
    pipeline = pipeline.normalize();
    appliedOperations.push('normalize');
  }

  // 8. Gri Tonlama (Grayscale)
  if (options.grayscale) {
    pipeline = pipeline.grayscale();
    appliedOperations.push('grayscale');
  }

  // 9. Binarizasyon / Eşikleme (Binarize / Threshold)
  if (options.binarize) {
    const threshVal = typeof options.binarize === 'number' ? options.binarize : 128;
    pipeline = pipeline.grayscale().threshold(threshVal);
    appliedOperations.push(`binarize(${threshVal})`);
  }

  // 10. Çıktı Formatı ve Kalitesi
  const outFormat = (options.format || 'jpeg').toLowerCase();
  if (outFormat === 'png') {
    pipeline = pipeline.png({ compressionLevel: 6 });
  } else {
    pipeline = pipeline.jpeg({ quality: options.quality || 90 });
  }

  const { data: enhancedBuffer, info } = await pipeline.toBuffer({ resolveWithObject: true });

  return {
    enhancedBuffer,
    metadata: {
      width: info.width,
      height: info.height,
      format: info.format,
      appliedOperations
    }
  };
}

/**
 * Önizleme için hafif Data URL ve boyut bilgisi üretir.
 * @param {Buffer} imageBuffer - Görsel tamponu
 * @param {Object} [options={}] - İyileştirme ayarları + önizleme boyut sınırları
 * @returns {Promise<{ dataUrl: string, width: number, height: number, format: string, appliedOperations: string[] }>}
 */
async function previewEnhancement(imageBuffer, options = {}) {
  const enhanced = await enhanceExamImage(imageBuffer, options);
  const maxWidth = options.previewMaxWidth || 800;
  const maxHeight = options.previewMaxHeight || 800;

  let previewPipeline = sharp(enhanced.enhancedBuffer);
  if (enhanced.metadata.width > maxWidth || enhanced.metadata.height > maxHeight) {
    previewPipeline = previewPipeline.resize({
      width: maxWidth,
      height: maxHeight,
      fit: 'inside',
      withoutEnlargement: true
    });
  }

  const previewResult = await previewPipeline.jpeg({ quality: 80 }).toBuffer({ resolveWithObject: true });
  const dataUrl = `data:image/jpeg;base64,${previewResult.data.toString('base64')}`;

  return {
    dataUrl,
    width: previewResult.info.width,
    height: previewResult.info.height,
    format: previewResult.info.format,
    appliedOperations: enhanced.metadata.appliedOperations
  };
}

module.exports = {
  validateCropOptions,
  estimateSkewAngle,
  enhanceExamImage,
  previewEnhancement
};

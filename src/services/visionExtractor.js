const path = require('path');
const sharp = require('sharp');
const Tesseract = require('tesseract.js');
const { normalizeFileName } = require('./documentParser');
const { enhanceExamImage } = require('./imageEnhancer');

const SUPPORTED_IMAGE_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.svg', '.bmp', '.gif'
]);

const SUPPORTED_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/svg+xml',
  'image/bmp',
  'image/gif'
]);

// Düşük donanımlı bilgisayarlarda bellek şişmesini ve CPU donmasını önlemek için Sharp sınırlandırması
try {
  sharp.cache({ memory: 32, files: 0, items: 50 });
  sharp.concurrency(2);
} catch (_) {
  // ignore
}

let sharedOcrWorkerPromise = null;
let ocrQueue = Promise.resolve();

function runQueuedOcr(taskFn) {
  const next = ocrQueue.then(taskFn, taskFn);
  ocrQueue = next.catch(() => {});
  return next;
}

async function getOcrWorker() {
  if (!sharedOcrWorkerPromise) {
    sharedOcrWorkerPromise = (async () => {
      const rootDir = path.resolve(__dirname, '..', '..');
      try {
        const worker = await Tesseract.createWorker(['tur', 'eng'], 1, {
          cachePath: rootDir
        });
        return worker;
      } catch (_) {
        const worker = await Tesseract.createWorker('eng', 1, {
          cachePath: rootDir
        });
        return worker;
      }
    })();
  }
  return sharedOcrWorkerPromise;
}

async function terminateOcrWorker() {
  if (sharedOcrWorkerPromise) {
    try {
      const worker = await sharedOcrWorkerPromise;
      await worker.terminate();
    } catch (_) {
      // ignore
    }
    sharedOcrWorkerPromise = null;
  }
}

/**
 * Görsel dosyasının geçerliliğini doğrular
 */
function validateExamImageFile(file, label = 'Sınav Kağıdı Görseli') {
  if (!file || !file.buffer) {
    throw new Error(`${label} yüklenmedi veya geçersiz.`);
  }
  if (file.buffer.length === 0) {
    throw new Error(`${label} dosyası boş.`);
  }

  const fileName = normalizeFileName(file.originalname || 'sinav.png');
  const ext = path.extname(fileName).toLowerCase();
  const mime = (file.mimetype || '').toLowerCase();

  if (!SUPPORTED_IMAGE_EXTENSIONS.has(ext) && !SUPPORTED_IMAGE_MIMES.has(mime)) {
    throw new Error(
      `${label} için desteklenmeyen dosya formatı (${fileName}). Lütfen PNG, JPG, JPEG veya WEBP formatında fotoğraf yükleyiniz.`
    );
  }

  return { fileName, ext, mime };
}

/**
 * SVG içeriğinden metin düğümlerini çıkarır
 */
function extractSvgText(buffer) {
  const str = buffer.toString('utf8');
  if (!str.includes('<svg')) return '';

  const lines = [];
  const textRegex = /<text(?:\s+[^>]*)?>([\s\S]*?)<\/text>/gi;
  let match;
  while ((match = textRegex.exec(str)) !== null) {
    const inner = match[1]
      .replace(/<tspan(?:\s+[^>]*)?>/gi, ' ')
      .replace(/<\/tspan>/gi, ' ')
      .replace(/<[^>]+>/g, '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/\s+/g, ' ')
      .trim();
    if (inner) lines.push(inner);
  }
  return lines.join('\n').trim();
}

/**
 * PNG tEXt dilimlerinden gömülü metin varsa çıkarır
 */
function extractPngTextChunks(buffer) {
  try {
    if (buffer.length < 8 || buffer.readUInt32BE(0) !== 0x89504e47) return '';
    let offset = 8;
    const chunks = [];
    while (offset + 8 <= buffer.length) {
      const length = buffer.readUInt32BE(offset);
      const type = buffer.slice(offset + 4, offset + 8).toString('ascii');
      const dataStart = offset + 8;
      const dataEnd = dataStart + length;
      if (dataEnd > buffer.length) break;

      if (type === 'tEXt' || type === 'iTXt') {
        const raw = buffer.slice(dataStart, dataEnd).toString('utf8');
        const parts = raw.split('\u0000').filter(Boolean);
        const value = parts.length > 1 ? parts.slice(1).join(' ') : parts[0];
        if (value && value.length > 5 && !/^(Software|Source|Author|Copyright)$/i.test(parts[0])) {
          chunks.push(value.trim());
        }
      }
      offset = dataEnd + 4; // CRC atla
    }
    return chunks.join('\n').trim();
  } catch (_) {
    return '';
  }
}

/**
 * Yatay vs dikey projeksiyon varyansına bakarak görselin 90°/270° yan yatık olup olmadığını hızlıca ölçer.
 */
async function isLikelySidewaysImage(buffer) {
  try {
    const thumb = await sharp(buffer)
      .rotate()
      .resize({ width: 260, height: 260, fit: 'inside' })
      .grayscale()
      .normalize()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const { width: w, height: h } = thumb.info || {};
    const data = thumb.data;
    if (!data || w < 16 || h < 16) return false;

    const rowSums = new Float64Array(h);
    const colSums = new Float64Array(w);
    let total = 0;

    for (let y = 0; y < h; y++) {
      const off = y * w;
      for (let x = 0; x < w; x++) {
        if (data[off + x] < 140) {
          rowSums[y]++;
          colSums[x]++;
          total++;
        }
      }
    }
    if (total === 0) return false;

    const rowMean = total / h;
    let rowVar = 0;
    for (let y = 0; y < h; y++) {
      const d = rowSums[y] - rowMean;
      rowVar += d * d;
    }
    rowVar /= h;

    const colMean = total / w;
    let colVar = 0;
    for (let x = 0; x < w; x++) {
      const d = colSums[x] - colMean;
      colVar += d * d;
    }
    colVar /= w;

    return colVar > rowVar * 1.6;
  } catch (_) {
    return false;
  }
}

/**
 * Tek bir sınav kağıdı görselinden (Ön Yüz veya Arka Yüz) OCR ile metin çıkarır
 * @param {Object} file - Görsel nesnesi ({ buffer, originalname, mimetype })
 * @param {string} [pageSide='Ön Yüz'] - Sayfa yüzü
 * @param {Object} [options={}] - İyileştirme ayarları
 */
async function extractTextFromExamImage(file, pageSide = 'Ön Yüz', options = {}) {
  const { fileName, ext, mime } = validateExamImageFile(file, `Sınav Kağıdı - ${pageSide}`);

  // 1. SVG ise doğrudan metin düğümlerini kontrol et
  if (ext === '.svg' || mime === 'image/svg+xml' || file.buffer.slice(0, 200).toString('utf8').includes('<svg')) {
    const svgText = extractSvgText(file.buffer);
    if (svgText) {
      return {
        pageSide,
        fileName,
        rawText: svgText,
        method: 'svg-text',
        enhancement: null
      };
    }
  }

  // 2. PNG metin katmanı kontrolü
  const pngEmbeddedText = extractPngTextChunks(file.buffer);
  if (pngEmbeddedText && pngEmbeddedText.length >= 10) {
    return {
      pageSide,
      fileName,
      rawText: pngEmbeddedText,
      method: 'png-text-chunk',
      enhancement: null
    };
  }

  // 3. İsteğe bağlı Görüntü İyileştirme (Image Enhancement)
  let activeBuffer = file.buffer;
  let enhancementMeta = null;

  const shouldEnhance = Boolean(
    options && (
      options.enhancement ||
      options.autoEnhance ||
      options.rotateAngle !== undefined ||
      options.brightness !== undefined ||
      options.contrast !== undefined ||
      options.clahe ||
      options.crop ||
      options.autoDeskew ||
      options.normalize ||
      options.trim ||
      options.grayscale ||
      options.binarize
    )
  );

  let preRotateAngle = null;
  if (shouldEnhance && options.rotateAngle === undefined && (await isLikelySidewaysImage(activeBuffer))) {
    try {
      const worker = await getOcrWorker();
      const buf270 = await sharp(activeBuffer).rotate(270).grayscale().normalize().png({ compressionLevel: 6 }).toBuffer();
      const res270 = await runQueuedOcr(() => worker.recognize(buf270));
      const conf270 = res270?.data?.confidence || 0;
      const text270 = (res270?.data?.text || '').trim();

      preRotateAngle = 270;
      if (conf270 < 72 || text270.length < 15) {
        const buf90 = await sharp(activeBuffer).rotate(90).grayscale().normalize().png({ compressionLevel: 6 }).toBuffer();
        const res90 = await runQueuedOcr(() => worker.recognize(buf90));
        const conf90 = res90?.data?.confidence || 0;
        const text90 = (res90?.data?.text || '').trim();
        if (conf90 > conf270 || (text90.length > text270.length && conf90 >= conf270 - 5)) {
          preRotateAngle = 90;
        }
      }
      activeBuffer = await sharp(activeBuffer).rotate(preRotateAngle).png().toBuffer();
    } catch (_) {
      preRotateAngle = null;
    }
  }

  if (shouldEnhance) {
    try {
      const enhanceOpts = options.enhancement || (options.autoEnhance ? { autoDeskew: true, normalize: true } : options);
      const enhanced = await enhanceExamImage(activeBuffer, enhanceOpts);
      activeBuffer = enhanced.enhancedBuffer;
      enhancementMeta = enhanced.metadata;
      if (preRotateAngle && enhancementMeta && Array.isArray(enhancementMeta.appliedOperations)) {
        enhancementMeta.appliedOperations.unshift(`autoRotate(${preRotateAngle}°)`);
      }
    } catch (err) {
      // İyileştirme hatasında ham tampon ile devam et (kesintisiz çalışma)
      enhancementMeta = { error: err.message, appliedOperations: ['error-fallback'] };
    }
  }

  // 4. Görsel boyutunu kontrol et; çok küçük sentetik test görsellerinde (örn: 1x1 px) OCR süresini koru
  let imageMeta = null;
  let processedBuffer = activeBuffer;
  try {
    const img = sharp(activeBuffer);
    imageMeta = await img.metadata();

    if (imageMeta && imageMeta.width && imageMeta.height) {
      if (imageMeta.width <= 8 && imageMeta.height <= 8) {
        return {
          pageSide,
          fileName,
          rawText: '',
          method: 'tiny-image-skip',
          width: imageMeta.width,
          height: imageMeta.height,
          enhancement: enhancementMeta
        };
      }

      // EXIF yönlendirmesini düzelt (önceden döndürülmediyse), gri tonlama ve normalizasyon uygula
      let pipeline = sharp(activeBuffer);
      if (!enhancementMeta || !enhancementMeta.appliedOperations?.some((op) => op.startsWith('rotate') || op.startsWith('autoDeskew'))) {
        pipeline = pipeline.rotate();
      }
      pipeline = pipeline.grayscale().normalize();

      if (imageMeta.width < 600) {
        pipeline = pipeline.resize({ width: Math.min(1200, imageMeta.width * 2), withoutEnlargement: false });
      } else if (imageMeta.width > 2000 || imageMeta.height > 2800) {
        // Yüksek çözünürlüklü kamera fotoğraflarını (örn: 4000x3000 veya dikey A4) OCR öncesi optimize et
        pipeline = pipeline.resize({
          width: 2000,
          height: 2800,
          fit: 'inside',
          withoutEnlargement: true
        });
      }
      processedBuffer = await pipeline.png({ compressionLevel: 6 }).toBuffer();
    }
  } catch (_) {
    // Görsel sharp ile işlenemezse ham tamponu kullan
  }

  // 5. Tesseract OCR ile metin çıkarımı (kuyruklu, güvenli ve düşük güvende uyarlanabilir ikinci geçişli)
  try {
    const worker = await getOcrWorker();
    const firstPass = await runQueuedOcr(() => worker.recognize(processedBuffer));
    const firstData = firstPass?.data || {};
    let bestText = (firstData.text || '')
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+/g, ' ')
      .trim();
    let bestConf = typeof firstData.confidence === 'number' ? firstData.confidence : null;
    let method = 'tesseract-ocr';

    const scoreOcrText = (txt, conf) => {
      const kw = /\b(?:soru|cevap|yanıt|yanit|puan|nedir|nasıl|nasil)\b/i.test(txt) ? 25 : 0;
      const words = txt.split(/\s+/).filter((w) => w.replace(/[^a-zA-ZçğıöşüÇĞİÖŞÜ0-9]/g, '').length >= 3).length;
      return (conf || 0) + kw + Math.min(40, words * 2);
    };

    // Düşük kontrast / gölgeli / silik kurşun kalem fotoğraflarında uyarlanabilir CLAHE + keskinleştirme ile 2. geçiş
    const needsAdaptiveRetry =
      imageMeta &&
      imageMeta.width >= 100 &&
      imageMeta.height >= 100 &&
      ((bestConf !== null && bestConf < 62) || bestText.length < 20);

    if (needsAdaptiveRetry) {
      try {
        const adaptiveBuffer = await sharp(processedBuffer)
          .clahe({ width: 4, height: 4, maxSlope: 3 })
          .sharpen()
          .normalize()
          .png({ compressionLevel: 6 })
          .toBuffer();

        const secondPass = await runQueuedOcr(() => worker.recognize(adaptiveBuffer));
        const secondData = secondPass?.data || {};
        const secondText = (secondData.text || '')
          .replace(/\r\n/g, '\n')
          .replace(/[ \t]+/g, ' ')
          .trim();
        const secondConf = typeof secondData.confidence === 'number' ? secondData.confidence : null;

        if (scoreOcrText(secondText, secondConf) > scoreOcrText(bestText, bestConf) + 4) {
          bestText = secondText;
          bestConf = secondConf;
          method = 'tesseract-ocr-adaptive';
        }
      } catch (_) {
        // İlk geçiş çıktısıyla devam et
      }
    }

    return {
      pageSide,
      fileName,
      rawText: bestText,
      method,
      confidence: bestConf,
      enhancement: enhancementMeta
    };
  } catch (_) {
    return {
      pageSide,
      fileName,
      rawText: '',
      method: 'ocr-fallback',
      enhancement: enhancementMeta
    };
  }
}

/**
 * Ön ve Arka Yüz sınav kağıdı içeriklerini görüntü iyileştirme desteğiyle birlikte ayrıştırır
 * @param {Object|Array} files - { frontImage, backImage } veya [frontImage, backImage]
 * @param {Object} [options={}] - İyileştirme ayarları
 */
async function extractExamContent(files, options = {}) {
  const frontImage = files && (files.frontImage || (Array.isArray(files) ? files[0] : files));
  const backImage = files && (files.backImage || (Array.isArray(files) ? files[1] : null));

  if (!frontImage || !frontImage.buffer) {
    throw new Error('Lütfen Sınav Kağıdı - Ön Yüz fotoğrafını yükleyiniz.');
  }

  const frontScan = await extractTextFromExamImage(frontImage, 'Ön Yüz', options);
  const scannedPages = [
    {
      pageSide: 'Ön Yüz',
      fileName: frontScan.fileName,
      hasText: Boolean(frontScan.rawText),
      enhanced: Boolean(frontScan.enhancement?.appliedOperations?.length),
      enhancement: frontScan.enhancement
    }
  ];

  let backScan = null;
  if (backImage && backImage.buffer && backImage.buffer.length > 0) {
    backScan = await extractTextFromExamImage(backImage, 'Arka Yüz', options);
    scannedPages.push({
      pageSide: 'Arka Yüz',
      fileName: backScan.fileName,
      hasText: Boolean(backScan.rawText),
      enhanced: Boolean(backScan.enhancement?.appliedOperations?.length),
      enhancement: backScan.enhancement
    });
  }

  const frontQuestions = parseQuestionsFromOcrText(frontScan.rawText, 'Ön Yüz', 1);
  const nextNumber =
    frontQuestions.length > 0
      ? Math.max(...frontQuestions.map((q) => q.questionNumber)) + 1
      : 1;
  const backQuestions = backScan
    ? parseQuestionsFromOcrText(backScan.rawText, 'Arka Yüz', nextNumber)
    : [];

  const questions = [...frontQuestions, ...backQuestions];
  const ocrPreviewText = [
    frontScan.rawText ? `[Ön Yüz]:\n${frontScan.rawText}` : '',
    backScan && backScan.rawText ? `[Arka Yüz]:\n${backScan.rawText}` : ''
  ]
    .filter(Boolean)
    .join('\n\n');

  return {
    frontScan,
    backScan,
    scannedPages,
    questions,
    ocrPreviewText,
    enhancement: {
      applied: Boolean(
        (frontScan.enhancement?.appliedOperations && frontScan.enhancement.appliedOperations.length > 0) ||
        (backScan?.enhancement?.appliedOperations && backScan.enhancement.appliedOperations.length > 0)
      ),
      front: frontScan.enhancement,
      back: backScan?.enhancement || null
    }
  };
}

const QUESTION_PROMPT_REGEX =
  /\b(?:nedir|nelerdir|hangisidir|hangileridir|hangi|nasıl|nasil|nasıldır|nasildir|neden|niçin|nicin|niçindir|nicindir|kimdir|kim\s+tarafından|kim\s+tarafindan|ne\s+zaman|nerede|kaç|kac|açıklayınız|aciklayiniz|açıklayın|aciklayin|yazınız|yaziniz|yazın|yazin|tanımlayınız|tanimlayiniz|tanımlayın|tanimlayin|belirtiniz|belirtin|tartışınız|tartisiniz|karşılaştırınız|karsilastiriniz|kıyaslayınız|kiyaslayiniz|değerlendiriniz|degerlendiriniz|yorumlayınız|yorumlayiniz|özetleyiniz|ozetleyiniz|inceleyiniz|irdeleyiniz|hesaplayınız|hesaplayiniz|bulunuz|örneklendiriniz|orneklendiriniz|ifade\s+ediniz|örnek\s+veriniz|ornek\s+veriniz|gösteriniz|gosteriniz|sıralayınız|siralayiniz)\b/i;

const QUESTION_IMPERATIVE_END_REGEX =
  /\b(?:nedir|nelerdir|hangisidir|hangileridir|kimdir|nasıldır|nasildir|niçindir|nicindir|açıklayınız|aciklayiniz|açıklayın|aciklayin|yazınız|yaziniz|yazın|yazin|tanımlayınız|tanimlayiniz|tanımlayın|tanimlayin|belirtiniz|belirtin|tartışınız|tartisiniz|karşılaştırınız|karsilastiriniz|kıyaslayınız|kiyaslayiniz|değerlendiriniz|degerlendiriniz|yorumlayınız|yorumlayiniz|özetleyiniz|ozetleyiniz|inceleyiniz|irdeleyiniz|hesaplayınız|hesaplayiniz|bulunuz|örneklendiriniz|orneklendiriniz|ediniz|veriniz|gösteriniz|gosteriniz|sıralayınız|siralayiniz)\s*[.:!?]?/i;

const EXAM_HEADER_METADATA_REGEX =
  /\b(?:üniversitesi|universitesi|fakültesi|fakultesi|enstitüsü|enstitusu|yüksekokulu|yuksekokulu|bölümü|bolumu|vize\s+sınavı|vize\s+sinavi|final\s+sınavı|final\s+sinavi|ara\s+sınav|ara\s+sinav|bütünleme|butunleme|sınav\s+kağıdı|sinav\s+kagidi|ad\s*soyad|adı\s*soyadı|adi\s*soyadi|öğrenci\s*no|ogrenci\s*no|okul\s*no|numara\s*:|tarih\s*:|süre\s*:|sure\s*:|başarılar\s+dileriz|basarilar\s+dileriz)\b/i;

function isExamHeaderOrMetadataLine(line = '') {
  if (!line) return false;
  if (/\?/.test(line)) return false;
  if (extractPointValue(line).maxPoints !== null) return false;
  if (QUESTION_PROMPT_REGEX.test(line)) return false;
  return EXAM_HEADER_METADATA_REGEX.test(line);
}

/**
 * Türkçe sınav kağıtlarında sık görülen Tesseract OCR karakter hatalarını muhafazakâr biçimde onarır.
 * (Örn: "S0ru 1", "(2O Puan)", "(20 Puam)", "Cevap;", satır sonu tire bölünmeleri)
 */
function repairOcrTextArtifacts(rawText = '') {
  if (!rawText) return '';
  return String(rawText)
    .replace(/\r\n/g, '\n')
    .replace(/\u00A0/g, ' ')
    .replace(/\u00AD/g, '')
    .replace(/ﬁ/g, 'fi')
    .replace(/ﬂ/g, 'fl')
    // Satır sonu tirelemesiyle bölünmüş Türkçe kelimeleri birleştir
    .replace(/([a-zA-ZçğıöşüÇĞİÖŞÜ]{3,})-\n([a-zçğıöşü]{2,})/g, '$1$2')
    // Satır başında OCR bozulmuş "Soru" başlıkları: "S0ru 1", "5oru 1", "Sorı 1"
    .replace(/(^|\n)\s*[S5][0oO]r[uıi]\s*(\d{1,2})\b/gi, '$1Soru $2')
    // Puan parantezlerinde rakam/harf karışıklığı: (2O Puan) -> (20 Puan), [l5 Puan] -> [15 Puan]
    .replace(
      /([(\[])\s*([0-9OoIl]{1,3})\s*(p[uıv]a[nm]|pts?|p\.?)\s*([)\]])/gi,
      (_m, open, numPart, unit, close) => {
        const fixedNum = numPart.replace(/[Oo]/g, '0').replace(/[Il]/g, '1');
        const fixedUnit = /^p[uıv]a[nm]$/i.test(unit) ? 'Puan' : unit;
        return `${open}${fixedNum} ${fixedUnit}${close}`;
      }
    )
    // Satır başında "Cevap;" -> "Cevap:"
    .replace(/(^|\n)\s*(cevap|yanıt|yanit|öğrenci\s*cevabı|ogrenci\s*cevabi)\s*;/gi, '$1$2:');
}

/**
 * Bir soru satırından puan değerini (Örn: "20 Puan", "(25 Puan)", "[30p]", "(20 p.)", "Puan: 15") ayıklar
 */
function extractPointValue(text = '') {
  const repaired = repairOcrTextArtifacts(text);

  // Desen 1: (20 Puan), (20 p.), [20 Puan], 20 Puan, 20 puanlık, 20 pts, (30p), [30p], 30p (bitişik)
  const regex1 =
    /(?:\(\s*(\d{1,3})\s*(?:puan(?:lık|lik|dır|dir)?|pts?|p)\.?\s*\)|\[\s*(\d{1,3})\s*(?:puan(?:lık|lik|dır|dir)?|pts?|p)\.?\s*\]|(?:\b|-|–|:)\s*(\d{1,3})\s*(?:puan(?:lık|lik|dır|dir)?|pts)\b\.?|(?:\b|-|–|:)\s*(\d{1,3})p\b\.?)/i;
  const match1 = repaired.match(regex1);
  if (match1) {
    const rawNum = match1[1] || match1[2] || match1[3] || match1[4];
    const val = parseInt(rawNum, 10);
    if (val > 0 && val <= 200) {
      return {
        maxPoints: val,
        maxPointsLabel: `${val} Puan`,
        matchText: match1[0],
        matchIndex: match1.index,
        cleanedText: repaired.replace(match1[0], ' ').replace(/\s+/g, ' ').trim()
      };
    }
  }

  // Desen 2: Puan: 20, Puanı: 25, Değer: 20 puan
  const regex2 = /(?:\(|\[)?\s*\b(?:puan(?:ı|i)?|değer(?:i)?|deger(?:i)?)\s*[:=-]\s*(\d{1,3})\s*(?:puan|pts?|p\.?)?\b\s*(?:\)|\])?/i;
  const match2 = repaired.match(regex2);
  if (match2) {
    const val = parseInt(match2[1], 10);
    if (val > 0 && val <= 200) {
      return {
        maxPoints: val,
        maxPointsLabel: `${val} Puan`,
        matchText: match2[0],
        matchIndex: match2.index,
        cleanedText: repaired.replace(match2[0], ' ').replace(/\s+/g, ' ').trim()
      };
    }
  }

  return {
    maxPoints: null,
    maxPointsLabel: null,
    matchText: null,
    matchIndex: -1,
    cleanedText: repaired.trim()
  };
}

/**
 * Bir satırın soru cümlesi veya soru devamı olup olmadığını kontrol eder
 */
function isQuestionLineCandidate(line = '') {
  if (!line) return false;
  if (/\?/.test(line)) return true;
  if (QUESTION_PROMPT_REGEX.test(line)) return true;
  if (extractPointValue(line).maxPoints !== null) return true;
  return false;
}

/**
 * Tek bir soru bloğunu "basılı soru", "puan değeri" ve "öğrenci cevabı" olarak ayrıştırır
 */
function splitQuestionAndAnswerBlock(rawBlockText, defaultQuestionNumber, pageSide) {
  const rawLines = rawBlockText
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (rawLines.length === 0) return null;

  // Soru numarası başlığını temizle: "Soru 1:", "1. Soru:", "1)", "1.", "S-1:"
  let firstLine = rawLines[0];
  let detectedNumber = defaultQuestionNumber;

  const qHeaderMatch = firstLine.match(
    /^(?:soru\s*[-.]?\s*(\d{1,2})|(\d{1,2})\s*[.)\-]?\s*soru|s\s*[-.]?\s*(\d{1,2})|(\d{1,2})\s*[.)\-:])\s*[:.\-)]?\s*/i
  );
  if (qHeaderMatch) {
    detectedNumber =
      parseInt(
        qHeaderMatch[1] || qHeaderMatch[2] || qHeaderMatch[3] || qHeaderMatch[4],
        10
      ) || defaultQuestionNumber;
    firstLine = firstLine.slice(qHeaderMatch[0].length).trim();
  }

  // Eğer ilk satır sadece "(40 Puan)" gibi bir puan etiketi veya boş kaldıysa sonraki satırla birleştir
  const lines = [firstLine, ...rawLines.slice(1)].filter((l) => l.length > 0);
  if (lines.length >= 2) {
    const firstCleaned = extractPointValue(lines[0]).cleanedText.replace(/^[:\-.)\s]+/, '').trim();
    if (firstCleaned.length < 3) {
      lines[1] = `${lines[0]} ${lines[1]}`.trim();
      lines.shift();
    }
  }

  const normalizedBlock = lines.join('\n').trim();

  // Puan bilgisini ilk satırlarda veya tüm blokta ara
  let maxPoints = null;
  let maxPointsLabel = null;

  const firstTwoLines = lines.slice(0, 2).join(' ');
  const pointInfoHeader = extractPointValue(firstTwoLines);
  if (pointInfoHeader.maxPoints !== null) {
    maxPoints = pointInfoHeader.maxPoints;
    maxPointsLabel = pointInfoHeader.maxPointsLabel;
  } else {
    const pointInfoAll = extractPointValue(normalizedBlock);
    if (pointInfoAll.maxPoints !== null) {
      maxPoints = pointInfoAll.maxPoints;
      maxPointsLabel = pointInfoAll.maxPointsLabel;
    }
  }

  // "Cevap:", "Yanıt:", "Öğrenci Cevabı:" gibi açık bir ayırıcı var mı? (Satır başında veya satır içi)
  const explicitAnswerRegex =
    /(?:^|\n)\s*(?:öğrenci\s*cevabı|ogrenci\s*cevabi|cevap\s*\d*|yanıt\s*\d*|yanit\s*\d*|c\s*\d*)\s*[:\-]\s*/i;
  const inlineAnswerRegex =
    /\s+(?:öğrenci\s*cevabı|ogrenci\s*cevabi|cevap|yanıt|yanit)\s*[:\-]\s*/i;
  const answerMarkerMatch =
    normalizedBlock.match(explicitAnswerRegex) || normalizedBlock.match(inlineAnswerRegex);

  let questionPart = '';
  let answerPart = '';

  if (answerMarkerMatch) {
    const splitIdx = answerMarkerMatch.index;
    questionPart = normalizedBlock.slice(0, splitIdx).trim();
    answerPart = normalizedBlock.slice(splitIdx + answerMarkerMatch[0].length).trim();
  } else {
    const blockLines = normalizedBlock
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);

    if (blockLines.length >= 2) {
      // İlk satır(lar) soru, kalan satırlar öğrenci cevabı
      let qEndLineIdx = 0;
      for (let i = 0; i < blockLines.length; i++) {
        const lineHasEndSignal =
          /\?/.test(blockLines[i]) ||
          QUESTION_IMPERATIVE_END_REGEX.test(blockLines[i]) ||
          (extractPointValue(blockLines[i]).maxPoints !== null &&
            extractPointValue(blockLines[i]).cleanedText.replace(/^[:\-.)\s]+/, '').length >= 3);

        if (lineHasEndSignal) {
          qEndLineIdx = i;
          // Sonraki satır da açıkça sorunun devamıysa (örn: "Detaylı açıklayınız. (40 Puan)") ilerlemeye devam et
          const nextLine = blockLines[i + 1];
          const nextIsQuestionContinuation =
            nextLine &&
            (/\?/.test(nextLine) ||
              extractPointValue(nextLine).maxPoints !== null ||
              QUESTION_IMPERATIVE_END_REGEX.test(nextLine));
          if (!nextIsQuestionContinuation) {
            break;
          }
        }
      }
      questionPart = blockLines.slice(0, qEndLineIdx + 1).join(' ');
      answerPart = blockLines.slice(qEndLineIdx + 1).join(' ');
    } else {
      // Tek satır içindeyse:
      // 1) Soru işareti (?) varsa ve sonrasında cevap metni geliyorsa
      const qMarkIdx = normalizedBlock.indexOf('?');
      if (qMarkIdx !== -1 && qMarkIdx < normalizedBlock.length - 2) {
        let splitPos = qMarkIdx + 1;
        const afterQ = normalizedBlock.slice(splitPos);
        const leadingPt = afterQ.match(/^\s*(?:\(\s*\d{1,3}\s*(?:puan|pts?|p)\s*\)|\[\s*\d{1,3}\s*(?:puan|pts?|p)\s*\])/i);
        if (leadingPt) {
          splitPos += leadingPt[0].length;
        }
        questionPart = normalizedBlock.slice(0, splitPos).trim();
        answerPart = normalizedBlock.slice(splitPos).trim();
      } else {
        // 2) Ortada "(40 Puan)" gibi bir puan etiketi soru ile cevabı ayırıyorsa
        const ptInfo = extractPointValue(normalizedBlock);
        const ptEndIdx =
          ptInfo.matchIndex > 3 && ptInfo.matchText
            ? ptInfo.matchIndex + ptInfo.matchText.length
            : -1;

        if (ptEndIdx !== -1 && ptEndIdx < normalizedBlock.length - 2) {
          questionPart = normalizedBlock.slice(0, ptEndIdx).trim();
          answerPart = normalizedBlock.slice(ptEndIdx).trim();
        } else {
          // 3) Emir kipi ("açıklayınız.", "yazınız.", "tanımlayınız.") sonrası cevap geliyorsa
          const impMatch = normalizedBlock.match(QUESTION_IMPERATIVE_END_REGEX);
          if (
            impMatch &&
            impMatch.index !== undefined &&
            impMatch.index + impMatch[0].length < normalizedBlock.length - 2
          ) {
            const splitPos = impMatch.index + impMatch[0].length;
            questionPart = normalizedBlock.slice(0, splitPos).trim();
            answerPart = normalizedBlock.slice(splitPos).trim();
          } else {
            questionPart = normalizedBlock;
            answerPart = '';
          }
        }
      }
    }
  }

  // Soru metninin içindeki puan etiketini temizle
  const cleanedQ = extractPointValue(questionPart)
    .cleanedText.replace(/^[:\-.)\s]+/, '')
    .trim();

  // Cevap metninin sadece başında kalmış puan veya "Cevap:" etiketi varsa temizle
  const cleanedA = answerPart
    .replace(/^(?:\(\s*\d{1,3}\s*(?:puan|pts?|p)\s*\)|\[\s*\d{1,3}\s*(?:puan|pts?|p)\s*\])\s*/i, '')
    .replace(/^(?:cevap|yanıt|yanit)\s*[:\-]?\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleanedQ && !cleanedA) return null;

  return {
    questionNumber: detectedNumber,
    pageSide,
    questionText: cleanedQ || 'Sınav Sorusu',
    maxPoints: maxPoints !== null ? maxPoints : 20,
    maxPointsLabel: maxPointsLabel || '20 Puan',
    hasExplicitPoints: maxPoints !== null,
    studentAnswer: cleanedA
  };
}

/**
 * Bir sayfadan (Ön Yüz veya Arka Yüz) okunan ham OCR metnini soru listesine dönüştürür
 */
function parseQuestionsFromOcrText(ocrText = '', pageSide = 'Ön Yüz', startNumber = 1) {
  const cleaned = repairOcrTextArtifacts(ocrText || '').trim();
  if (!cleaned) return [];

  const lines = cleaned
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const explicitSoruHeaderPattern =
    /^\s*(?:soru\s*[-.]?\s*\d{1,2}|\d{1,2}\s*[.)\-]?\s*soru|s\s*[-.]?\s*\d{1,2})(?:\s|[:.)\-]|$)/i;
  const numberedHeaderPattern = /^\s*(\d{1,2})\s*[.)\-:](?:\s|$)/;
  const answerStartPattern =
    /^\s*(?:öğrenci\s*cevabı|ogrenci\s*cevabi|cevap\s*\d*|yanıt\s*\d*|yanit\s*\d*|c\s*\d*)\s*[:\-]/i;

  const hasAnyExplicitSoruHeader = lines.some((l) => explicitSoruHeaderPattern.test(l));
  const hasAnyNumberedQuestionHeader = lines.some(
    (l, idx) =>
      numberedHeaderPattern.test(l) &&
      (isQuestionLineCandidate(l) ||
        answerStartPattern.test(lines[idx + 1] || '') ||
        isQuestionLineCandidate(lines[idx + 1] || ''))
  );

  // Sınav kağıdının en üstündeki üniversite/bölüm/ad-soyad/numara gibi başlık satırlarını ayıkla
  let startIdx = 0;
  while (startIdx < lines.length) {
    const line = lines[startIdx];
    const nextLine = lines[startIdx + 1] || '';
    if (explicitSoruHeaderPattern.test(line)) break;
    if (
      numberedHeaderPattern.test(line) &&
      (isQuestionLineCandidate(line) ||
        answerStartPattern.test(nextLine) ||
        isQuestionLineCandidate(nextLine))
    ) {
      break;
    }
    if (isExamHeaderOrMetadataLine(line)) {
      startIdx++;
      continue;
    }
    if ((hasAnyExplicitSoruHeader || hasAnyNumberedQuestionHeader) && !isQuestionLineCandidate(line)) {
      startIdx++;
      continue;
    }
    break;
  }

  const blocks = [];
  let currentLines = [];
  let currentHasAnswerContent = false;

  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i];
    const nextLine = lines[i + 1] || '';

    const isExplicitSoru = explicitSoruHeaderPattern.test(line);
    const isNumbered = numberedHeaderPattern.test(line);
    const isAnswerLine = answerStartPattern.test(line);

    let shouldStartNewBlock = false;

    if (currentLines.length > 0) {
      if (isExplicitSoru) {
        shouldStartNewBlock = true;
      } else if (isNumbered) {
        // Öğrencinin cevabı içindeki "1) Glikoz", "2) Oksijen" gibi maddeleri yeni soru sanma;
        // ancak 2 satıra yayılmış numaralı soruları ("2) Merkez bankası...\nve önemini açıklayınız.") tanı
        const nextLineContinuesQuestion =
          Boolean(nextLine) &&
          !explicitSoruHeaderPattern.test(nextLine) &&
          !numberedHeaderPattern.test(nextLine) &&
          isQuestionLineCandidate(nextLine);
        const lineLooksLikeQuestion =
          isQuestionLineCandidate(line) ||
          nextLineContinuesQuestion ||
          answerStartPattern.test(nextLine);

        if (hasAnyExplicitSoruHeader || currentHasAnswerContent) {
          shouldStartNewBlock = lineLooksLikeQuestion;
        } else {
          shouldStartNewBlock = true;
        }
      } else if (
        currentHasAnswerContent &&
        extractPointValue(line).maxPoints !== null &&
        (/\?/.test(line) || QUESTION_PROMPT_REGEX.test(line) || answerStartPattern.test(nextLine))
      ) {
        // Numarasız ama "(50 Puan)" ve soru ifadesi taşıyan yeni soru satırı
        shouldStartNewBlock = true;
      }
    }

    if (shouldStartNewBlock) {
      blocks.push(currentLines.join('\n'));
      currentLines = [line];
      currentHasAnswerContent = isAnswerLine;
    } else {
      currentLines.push(line);
      if (isAnswerLine) {
        currentHasAnswerContent = true;
      } else if (currentLines.length >= 2 && !isQuestionLineCandidate(line)) {
        currentHasAnswerContent = true;
      }
    }
  }

  if (currentLines.length > 0) {
    blocks.push(currentLines.join('\n'));
  }

  const parsedQuestions = [];
  let qCounter = startNumber;

  for (const block of blocks) {
    const parsed = splitQuestionAndAnswerBlock(block, qCounter, pageSide);
    if (parsed) {
      parsedQuestions.push(parsed);
      qCounter = parsed.questionNumber + 1;
    }
  }

  return parsedQuestions;
}

module.exports = {
  validateExamImageFile,
  extractTextFromExamImage,
  extractExamContent,
  repairOcrTextArtifacts,
  extractPointValue,
  parseQuestionsFromOcrText,
  terminateOcrWorker
};

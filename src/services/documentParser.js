const path = require('path');
const zlib = require('zlib');
const mammoth = require('mammoth');
const { PDFParse } = require('pdf-parse');

const SUPPORTED_EXTENSIONS = new Set(['.pdf', '.docx', '.txt']);
const SUPPORTED_MIMES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain'
]);

/**
 * Dosya adını UTF-8 olarak normalize eder (Multer Latin1 -> UTF8 düzeltmesi)
 */
function normalizeFileName(originalname = 'kaynak.txt') {
  try {
    if (/[\u0080-\u00ff]/.test(originalname)) {
      const decoded = Buffer.from(originalname, 'latin1').toString('utf8');
      if (!decoded.includes('\uFFFD')) {
        return decoded;
      }
    }
  } catch (_) {
    // ignore
  }
  return originalname;
}

/**
 * Yardımcı: Minimal veya özel oluşturulmuş PDF'lerden metin akışlarını (Tj / TJ) çözümler
 */
function extractFallbackPdfText(buffer) {
  const rawLatin1 = buffer.toString('latin1');
  const collected = [];

  const extractOperators = (content) => {
    // (...) Tj veya (...) '
    const tjRegex = /\((?:\\.|[^\\()])*\)\s*(?:Tj|')/g;
    let match;
    while ((match = tjRegex.exec(content)) !== null) {
      const inner = match[0].replace(/\)\s*(?:Tj|')$/, '').slice(1);
      collected.push(unescapePdfString(inner));
    }

    // [...] TJ
    const tjArrRegex = /\[((?:\\.|[^[\]])*)\]\s*TJ/g;
    while ((match = tjArrRegex.exec(content)) !== null) {
      const arrContent = match[1];
      const strRegex = /\((?:\\.|[^\\()])*\)/g;
      let strMatch;
      const parts = [];
      while ((strMatch = strRegex.exec(arrContent)) !== null) {
        parts.push(unescapePdfString(strMatch[0].slice(1, -1)));
      }
      if (parts.length > 0) {
        collected.push(parts.join(''));
      }
    }
  };

  // Sıkıştırılmamış akışları tara
  extractOperators(rawLatin1);

  // FlateDecode stream bloklarını açmayı dene
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let streamMatch;
  while ((streamMatch = streamRegex.exec(rawLatin1)) !== null) {
    try {
      const streamBytes = Buffer.from(streamMatch[1], 'latin1');
      const inflated = zlib.inflateSync(streamBytes).toString('latin1');
      extractOperators(inflated);
    } catch (_) {
      // Sıkıştırılmamış veya farklı filtreli akış
    }
  }

  return collected.join('\n').trim();
}

function unescapePdfString(str) {
  const unescaped = str
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\')
    .replace(/\\([0-7]{1,3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)));

  if (/[\u0080-\u00ff]/.test(unescaped)) {
    try {
      const utf8Decoded = Buffer.from(unescaped, 'latin1').toString('utf8');
      if (!utf8Decoded.includes('\uFFFD')) {
        return utf8Decoded;
      }
    } catch (_) {
      // ignore
    }
  }
  return unescaped;
}

/**
 * Yardımcı: Minimal ZIP/DOCX içerisinden word/document.xml okuyarak metin çıkarır
 */
function extractFallbackDocxText(buffer) {
  try {
    let offset = 0;
    while (offset + 30 <= buffer.length) {
      const sig = buffer.readUInt32LE(offset);
      if (sig !== 0x04034b50) {
        offset++;
        continue;
      }
      const compression = buffer.readUInt16LE(offset + 8);
      const compressedSize = buffer.readUInt32LE(offset + 18);
      const fileNameLength = buffer.readUInt16LE(offset + 26);
      const extraFieldLength = buffer.readUInt16LE(offset + 28);
      const fileName = buffer.slice(offset + 30, offset + 30 + fileNameLength).toString('utf8');
      const dataStart = offset + 30 + fileNameLength + extraFieldLength;
      const dataEnd = dataStart + compressedSize;

      if (fileName === 'word/document.xml' && dataEnd <= buffer.length) {
        const rawData = buffer.slice(dataStart, dataEnd);
        const xmlBuffer = compression === 8 ? zlib.inflateRawSync(rawData) : rawData;
        const xml = xmlBuffer.toString('utf8');
        const paragraphs = xml
          .split(/<\/w:p>/i)
          .map((p) => {
            const texts = [];
            const tRegex = /<w:t(?:\s+[^>]*)?>([\s\S]*?)<\/w:t>/gi;
            let m;
            while ((m = tRegex.exec(p)) !== null) {
              texts.push(
                m[1]
                  .replace(/&amp;/g, '&')
                  .replace(/&lt;/g, '<')
                  .replace(/&gt;/g, '>')
                  .replace(/&quot;/g, '"')
                  .replace(/&apos;/g, "'")
              );
            }
            return texts.join('');
          })
          .filter((p) => p.trim().length > 0);
        return paragraphs.join('\n\n').trim();
      }
      offset = dataEnd > offset ? dataEnd : offset + 1;
    }
  } catch (_) {
    // ignore fallback error
  }
  return '';
}

/**
 * Tekil bir ders kaynağı dosyasından (PDF, DOCX, TXT) metin çıkarır
 */
async function parseCourseDocument(file) {
  if (!file || !file.buffer) {
    throw new Error('Geçersiz ders kaynağı dosyası.');
  }

  const fileName = normalizeFileName(file.originalname || 'kaynak');
  const ext = path.extname(fileName).toLowerCase();
  const mime = (file.mimetype || '').toLowerCase();

  const isSupportedExt = SUPPORTED_EXTENSIONS.has(ext);
  const isSupportedMime = SUPPORTED_MIMES.has(mime);

  if (!isSupportedExt && !isSupportedMime) {
    throw new Error(
      `Desteklenmeyen dosya formatı (${fileName}). Lütfen sadece PDF, DOCX veya TXT dosyası yükleyiniz.`
    );
  }

  if (file.buffer.length === 0) {
    throw new Error(`Yüklenen ders kaynağı dosyası (${fileName}) boş.`);
  }

  let extractedText = '';
  let detectedType = ext.replace('.', '').toUpperCase();

  if (ext === '.txt' || (!ext && mime === 'text/plain')) {
    detectedType = 'TXT';
    if (file.buffer[0] === 0xff && file.buffer[1] === 0xfe) {
      extractedText = file.buffer.slice(2).toString('utf16le');
    } else {
      extractedText = file.buffer.toString('utf8').replace(/^\uFEFF/, '');
    }
  } else if (
    ext === '.docx' ||
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    detectedType = 'DOCX';
    try {
      const result = await mammoth.extractRawText({ buffer: file.buffer });
      extractedText = (result && result.value ? result.value : '').trim();
    } catch (_) {
      extractedText = '';
    }
    if (!extractedText) {
      extractedText = extractFallbackDocxText(file.buffer);
    }
  } else if (ext === '.pdf' || mime === 'application/pdf') {
    detectedType = 'PDF';
    let parser = null;
    try {
      parser = new PDFParse({ data: new Uint8Array(file.buffer) });
      const result = await parser.getText();
      const rawPdfText = result && result.text ? result.text : '';
      extractedText = rawPdfText
        .replace(/^--\s*\d+\s+of\s+\d+\s*--$/gim, '')
        .trim();
    } catch (_) {
      extractedText = '';
    } finally {
      if (parser && typeof parser.destroy === 'function') {
        try {
          await parser.destroy();
        } catch (_) {
          // ignore
        }
      }
    }

    if (!extractedText || /[ÃÄÅ][\u0080-\u024f\u2010-\u2122]/.test(extractedText)) {
      const fallbackPdfText = extractFallbackPdfText(file.buffer);
      if (fallbackPdfText) {
        extractedText = fallbackPdfText;
      }
    }
  }

  const cleanedText = (extractedText || '')
    .replace(/\r\n/g, '\n')
    .replace(/\u0000/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/\u00AD/g, '')
    .replace(/ﬁ/g, 'fi')
    .replace(/ﬂ/g, 'fl')
    .replace(/ﬀ/g, 'ff')
    .replace(/ﬃ/g, 'ffi')
    .replace(/ﬄ/g, 'ffl')
    // PDF satır sonu tirelemelerini birleştir (örn: "kloro-\nplast" -> "kloroplast")
    .replace(/([a-zA-ZçğıöşüÇĞİÖŞÜ]{3,})-\n([a-zçğıöşü]{2,})/g, '$1$2')
    .trim();

  if (!cleanedText) {
    throw new Error(
      `Ders kaynağı dosyasından (${fileName}) okunabilir metin çıkarılamadı. Dosyanın metin içerdiğinden emin olunuz.`
    );
  }

  return {
    fileName,
    fileType: detectedType,
    sizeBytes: file.buffer.length,
    text: cleanedText
  };
}

/**
 * Birden fazla ders kaynağı dosyasını ayrıştırır ve birleştirilmiş RAG doküman listesi döner
 */
async function parseAllCourseDocuments(files = []) {
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error('Lütfen en az bir ders kaynağı dosyası (PDF, DOCX veya TXT) yükleyiniz.');
  }

  const parsedDocs = [];
  for (const file of files) {
    const doc = await parseCourseDocument(file);
    parsedDocs.push(doc);
  }

  return parsedDocs;
}

module.exports = {
  parseCourseDocument,
  parseAllCourseDocuments,
  normalizeFileName,
  SUPPORTED_EXTENSIONS
};

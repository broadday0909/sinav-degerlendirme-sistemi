const path = require('path');
const sharp = require('sharp');
const JSZip = require('jszip');
const { parseAllCourseDocuments } = require('./documentParser');
const { buildRagIndex } = require('./ragEngine');
const { evaluateExamSubmission } = require('./evaluationService');

const SUPPORTED_ZIP_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp']);

/**
 * OCR metninden veya dosya adından öğrenci numarası ve ad-soyad bilgilerini ayıklar.
 *
 * @param {string} ocrText - Kağıdın ön yüzünden okunan ham OCR metni
 * @param {string} fileName - Kağıt görselinin dosya adı
 * @returns {{ studentNumber: string, studentName: string }}
 */
function extractStudentInfoFromOcr(ocrText = '', fileName = '') {
  let studentNumber = null;
  let studentName = null;

  const headerText = String(ocrText || '').slice(0, 3000);

  // 1. OCR metninden Öğrenci Numarası arama
  const numPatterns = [
    /(?:(?:öğrenci|ogrenci|öğr\.?|ogr\.?|okul)\s*(?:no|numara(?:sı|si)?))\s*[:.\-=]?\s*([0-9A-Za-z_-]{3,20})/i,
    /(?<!(?:soru|question)\s*)\b(?:no|numara|id)\s*[:=\-]\s*([0-9A-Za-z_-]{3,20})/i
  ];

  for (const pat of numPatterns) {
    const match = headerText.match(pat);
    if (match && match[1]) {
      const candidate = match[1].trim();
      if (/\d/.test(candidate)) {
        studentNumber = candidate;
        break;
      }
    }
  }

  // 2. OCR metninden Öğrenci Adı Soyadı arama
  const namePatterns = [
    /(?:ad(?:ı|i)?\s*(?:ve\s*)?soyad(?:ı|i)?|isim\s*(?:ve\s*)?soyisim|\bad\s*soyad\b)\s*[:.\-=]?\s*([^\n\r]+)/i,
    /\b(?:ad(?:ı|i)?|isim)\s*[:.\-=]\s*([^\n\r]+)/i
  ];

  for (const pat of namePatterns) {
    const match = headerText.match(pat);
    if (match && match[1]) {
      let rawName = match[1].trim();

      // Aynı satırda ad soyaddan sonra gelen diğer başlık veya soru alanlarını kes
      rawName = rawName
        .replace(/\s{2,}.*$/, '')
        .replace(
          /\s+(?:(?:öğrenci|ogrenci|okul|öğr|ogr)(?:\s*(?:no|numara(?:sı|si)?))?|no|numara|tarih|süre|sure|imza|şube|sube|bölüm|bolum|soru|not)\s*[:.\-=].*$/i,
          ''
        )
        .replace(/\s+(?:soru\s*\d|\d+\s*[.)\-]|puan).*$/i, '')
        .replace(/[:\-.,;]+$/, '')
        .trim();

      if (rawName.length >= 2 && !/^\d+$/.test(rawName)) {
        studentName = rawName;
        break;
      }
    }
  }

  // 3. Eksik alanlar için dosya adından çıkarma (Fallback)
  if ((!studentNumber || !studentName) && fileName) {
    let base = path.parse(fileName).name;
    base = base.replace(/[_\-](?:on|ön|arka|front|back|[12])$/i, '');

    if (!studentNumber) {
      const numMatch =
        base.match(/^(\d{4,12})[_\-\s]+/) ||
        base.match(/[_\-\s]+(\d{4,12})$/) ||
        base.match(/\b(\d{4,12})\b/);
      if (numMatch) {
        studentNumber = numMatch[1];
        base = base.replace(numMatch[0], ' ').trim();
      }
    }

    if (!studentName) {
      const noiseKeywords =
        /^(?:vize|final|sinav|sinavi|kagit|kagidi|paper|quiz|odev|butunleme|arasinav|ara_sinav|test|midterm)$/i;
      if (studentNumber) {
        base = base.replace(new RegExp('\\b' + studentNumber + '\\b', 'g'), ' ');
      }
      const parts = base
        .split(/[_\-\s.]+/)
        .map((p) => p.trim())
        .filter((p) => p.length > 0 && !noiseKeywords.test(p) && !/^\d+$/.test(p));

      if (parts.length > 0) {
        studentName = parts
          .map((w) => w.charAt(0).toLocaleUpperCase('tr-TR') + w.slice(1))
          .join(' ');
      }
    }
  }

  // 4. Nihai varsayılan değerler
  if (!studentNumber) {
    const base = fileName ? path.parse(fileName).name : 'NO_ID';
    studentNumber = base || 'Bilinmiyor';
  }
  if (!studentName) {
    const base = fileName ? path.parse(fileName).name : 'Bilinmeyen Öğrenci';
    studentName = base || 'Bilinmeyen Öğrenci';
  }

  return { studentNumber, studentName };
}

/**
 * RFC 4180 uyumlu CSV hücre kaçışı uygular.
 * Sadece `;`, `"`, `\n` veya `\r` içeren alanları tırnak içine alır ve içteki `"` karakterlerini `""` yapar.
 */
function escapeCsvValue(val) {
  if (val === null || val === undefined) return '';
  const str = String(val);
  if (str.includes(';') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Sınıf not listesini UTF-8 BOM ve noktalı virgül (;) ayırıcılı RFC 4180 CSV metnine dönüştürür.
 *
 * @param {Object} gradeList - ClassGradeList veya SQLite geçmiş kayıt objesi
 * @returns {string} UTF-8 BOM CSV metni
 */
function exportGradeListToCsv(gradeList = {}) {
  const target = gradeList && gradeList.gradeList ? gradeList.gradeList : (gradeList || {});
  const students = Array.isArray(target.students) ? target.students : [];

  // Dinamik soru numaralarını tespit et ve sırala
  const qNumSet = new Set();
  for (const s of students) {
    const qs = Array.isArray(s.questions)
      ? s.questions
      : (Array.isArray(s.questionResults) ? s.questionResults : []);
    for (const q of qs) {
      if (q && q.questionNumber != null && Number.isFinite(Number(q.questionNumber))) {
        qNumSet.add(Number(q.questionNumber));
      }
    }
  }
  const sortedQNums = Array.from(qNumSet).sort((a, b) => a - b);

  const headerCols = [
    'Öğrenci No',
    'Ad Soyad',
    ...sortedQNums.map((n) => `Soru ${n}`),
    'Toplam Puan'
  ];

  const rows = [headerCols.map(escapeCsvValue).join(';')];

  for (const s of students) {
    const qMap = new Map();
    const qs = Array.isArray(s.questions)
      ? s.questions
      : (Array.isArray(s.questionResults) ? s.questionResults : []);
    for (const q of qs) {
      if (q && q.questionNumber != null) {
        const pts = Number.isFinite(q.awardedPoints)
          ? q.awardedPoints
          : (Number.isFinite(q.score) ? q.score : 0);
        qMap.set(Number(q.questionNumber), pts);
      }
    }

    const sNo = s.studentNumber != null ? String(s.studentNumber) : '';
    const sName = s.studentName != null ? String(s.studentName) : '';
    const totalPts = Number.isFinite(s.awardedPoints)
      ? s.awardedPoints
      : (Number.isFinite(s.totalAwardedPoints)
        ? s.totalAwardedPoints
        : (Number.isFinite(s.totalScore) ? s.totalScore : 0));

    const rowCols = [
      escapeCsvValue(sNo),
      escapeCsvValue(sName),
      ...sortedQNums.map((n) => escapeCsvValue(qMap.has(n) ? qMap.get(n) : 0)),
      escapeCsvValue(totalPts)
    ];

    rows.push(rowCols.join(';'));
  }

  return '\uFEFF' + rows.join('\r\n');
}

/**
 * ZIP tamponunu bellekte açarak sınav kağıdı görsellerini ayıklar ve ön/arka yüzleri eşleştirir.
 *
 * @param {Buffer} zipBuffer - Yüklenen ZIP dosyasının tamponu
 * @returns {Promise<Array<{ fileName: string, frontImageBuffer: Buffer, backImageBuffer?: Buffer }>>}
 */
async function unpackZipArchive(zipBuffer) {
  if (!zipBuffer || !Buffer.isBuffer(zipBuffer) || zipBuffer.length === 0) {
    throw new Error('Geçersiz veya boş ZIP arşivi.');
  }

  const zip = await JSZip.loadAsync(zipBuffer);
  const extracted = [];

  for (const relPath of Object.keys(zip.files)) {
    const fileObj = zip.files[relPath];
    if (fileObj.dir) continue;

    const baseName = path.basename(relPath);
    // macOS çöp dosyalarını ve gizli dosyaları yoksay
    if (
      baseName.startsWith('.') ||
      relPath.startsWith('__MACOSX/') ||
      relPath.includes('/__MACOSX/')
    ) {
      continue;
    }

    const ext = path.extname(baseName).toLowerCase();
    if (!SUPPORTED_ZIP_IMAGE_EXTS.has(ext)) {
      continue;
    }

    const buf = await fileObj.async('nodebuffer');
    if (!buf || buf.length === 0) continue;

    extracted.push({ relPath, baseName, ext, buffer: buf });
  }

  if (extracted.length === 0) {
    throw new Error('ZIP arşivi içinde desteklenen sınav kağıdı görseli bulunamadı.');
  }

  // Ön ve arka yüz tanıma şablonları
  const explicitSidePatterns = [
    { type: 'front', regex: /^(.*?)[_\-\s.](?:on|ön|on_?yuz|ön_?yüz|front|page_?1|sayfa_?1|p_?1)$/i },
    { type: 'back', regex: /^(.*?)[_\-\s.](?:arka|arka_?yuz|arka_?yüz|back|page_?2|sayfa_?2|p_?2)$/i },
    { type: 'front', regex: /^(?:on|ön|on_?yuz|ön_?yüz|front|page_?1|sayfa_?1|p_?1)$/i },
    { type: 'back', regex: /^(?:arka|arka_?yuz|arka_?yüz|back|page_?2|sayfa_?2|p_?2)$/i }
  ];

  // Birden fazla numaralı dosya serisi varsa (örn: student_1, student_2, student_3) _1/_2 ön-arka olarak birleştirilmez
  const numberedSeriesKeys = new Set();
  const numberedFolderDirs = new Set();
  for (const item of extracted) {
    const norm = item.relPath.replace(/\\/g, '/');
    const dir = path.dirname(norm);
    const stem = path.basename(item.baseName, item.ext);
    const prefNumMatch = stem.match(/^(.*?)[_\-\s](\d+)$/);
    if (prefNumMatch && Number(prefNumMatch[2]) >= 3) {
      const key = dir !== '.' ? `${dir}/${prefNumMatch[1].toLowerCase()}` : prefNumMatch[1].toLowerCase();
      numberedSeriesKeys.add(key);
    } else {
      const bareNumMatch = stem.match(/^(\d+)$/);
      if (bareNumMatch && Number(bareNumMatch[1]) >= 3 && dir && dir !== '.') {
        numberedFolderDirs.add(dir);
      }
    }
  }

  const parsed = extracted.map((item) => {
    const norm = item.relPath.replace(/\\/g, '/');
    const dir = path.dirname(norm);
    const stem = path.basename(item.baseName, item.ext);

    for (const p of explicitSidePatterns) {
      const match = stem.match(p.regex);
      if (match) {
        if (match[1]) {
          return {
            groupKey: dir !== '.' ? `${dir}/${match[1]}` : match[1],
            side: p.type,
            item
          };
        } else if (dir && dir !== '.') {
          return {
            groupKey: dir,
            side: p.type,
            item
          };
        }
      }
    }

    const numMatch = stem.match(/^(.*?)[_\-\s](1|2)$/);
    if (numMatch && numMatch[1]) {
      const seriesKey = dir !== '.' ? `${dir}/${numMatch[1].toLowerCase()}` : numMatch[1].toLowerCase();
      if (!numberedSeriesKeys.has(seriesKey)) {
        return {
          groupKey: dir !== '.' ? `${dir}/${numMatch[1]}` : numMatch[1],
          side: numMatch[2] === '1' ? 'front' : 'back',
          item
        };
      }
    }

    const bareNum = stem.match(/^(1|2)$/);
    if (bareNum && dir && dir !== '.' && !numberedFolderDirs.has(dir)) {
      return {
        groupKey: dir,
        side: bareNum[1] === '1' ? 'front' : 'back',
        item
      };
    }

    return {
      groupKey: dir !== '.' ? `${dir}/${stem}` : stem,
      side: 'single',
      item
    };
  });

  const groups = new Map();
  for (const p of parsed) {
    if (!groups.has(p.groupKey)) {
      groups.set(p.groupKey, []);
    }
    groups.get(p.groupKey).push(p);
  }

  const papers = [];
  for (const [, items] of groups.entries()) {
    if (items.length === 1) {
      papers.push({
        fileName: items[0].item.baseName,
        frontImageBuffer: items[0].item.buffer
      });
    } else {
      const frontItem = items.find((i) => i.side === 'front') || items[0];
      const backItem =
        items.find((i) => i.side === 'back' && i !== frontItem) ||
        items.find((i) => i !== frontItem);

      papers.push({
        fileName: frontItem.item.baseName,
        frontImageBuffer: frontItem.item.buffer,
        ...(backItem ? { backImageBuffer: backItem.item.buffer } : {})
      });
    }
  }

  return papers;
}

/**
 * Toplu Sınav Kağıdı Değerlendirme Servisi (Batch Mode)
 *
 * @param {Object} params
 * @param {Array} params.courseFiles - Ders kaynakları (PDF, DOCX, TXT)
 * @param {Array} params.papers - Sınav kağıdı görselleri [{ fileName, frontImageBuffer, backImageBuffer }]
 * @param {Buffer|Array<Buffer>} [params.zipBuffer] - Sınav kağıtlarını içeren ZIP arşivi
 * @param {Array<Buffer>} [params.zipBuffers] - Birden fazla ZIP arşivi
 * @param {Object} [params.options] - İyileştirme ve yapılandırma seçenekleri
 * @returns {Promise<Object>} ClassGradeList
 */
async function evaluateBatchSubmissions({ courseFiles, papers = [], zipBuffer = null, zipBuffers = null, options = {} }) {
  // 1. ZIP arşivi/arşivleri varsa bellekte aç ve kağıt listesine ekle
  let allPapers = Array.isArray(papers) ? [...papers] : [];
  const rawZipList = [];
  if (Array.isArray(zipBuffers) && zipBuffers.length > 0) {
    rawZipList.push(...zipBuffers);
  } else if (Array.isArray(zipBuffer)) {
    rawZipList.push(...zipBuffer);
  } else if (zipBuffer) {
    rawZipList.push(zipBuffer);
  }

  for (const z of rawZipList) {
    if (!z) continue;
    const zipBuf = Buffer.isBuffer(z) ? z : Buffer.from(z, 'base64');
    const unpacked = await unpackZipArchive(zipBuf);
    allPapers = [...allPapers, ...unpacked];
  }

  // 2. Girdi doğrulaması (boş kağıt kontrolü)
  if (!allPapers || allPapers.length === 0) {
    throw new Error('Değerlendirilecek en az bir sınav kağıdı yüklenmelidir (boş kağıt listesi).');
  }

  // 3. Ders kaynaklarını bir kez ayrıştır ve RAG indeksini bir kez oluştur
  if (!Array.isArray(courseFiles) || courseFiles.length === 0) {
    throw new Error('Lütfen en az bir ders kaynağı dosyası (PDF, DOCX veya TXT) yükleyiniz.');
  }

  const parsedDocs = await parseAllCourseDocuments(courseFiles);
  for (const doc of parsedDocs) {
    if (doc && doc.text) {
      doc.text = doc.text.replace(/\n{2,}(?=(?:cevap|yanıt|yanit|answer)\s*:)/gi, '\n');
    }
  }
  const ragIndex = buildRagIndex(parsedDocs);

  // 4. Her kağıdı sırayla değerlendir
  const students = [];

  for (let i = 0; i < allPapers.length; i++) {
    const paper = allPapers[i];
    const fileName = paper.fileName || paper.originalname || `paper_${i + 1}.png`;

    try {
      const frontBuffer =
        paper.frontImageBuffer ||
        paper.buffer ||
        (paper.frontImage && paper.frontImage.buffer);

      if (!frontBuffer || !Buffer.isBuffer(frontBuffer) || frontBuffer.length === 0) {
        throw new Error('Sınav kağıdı ön yüz görseli bulunamadı veya boş.');
      }

      // Hasarlı veya geçersiz görsel kontrolü (Sharp ile doğrulama)
      await sharp(frontBuffer).metadata();

      const backBuffer = paper.backImageBuffer || (paper.backImage && paper.backImage.buffer);
      if (backBuffer && Buffer.isBuffer(backBuffer) && backBuffer.length > 0) {
        await sharp(backBuffer).metadata();
      }

      const frontImage = {
        fieldname: 'frontImage',
        originalname: fileName,
        buffer: frontBuffer,
        mimetype: paper.mimetype || 'image/png'
      };

      const backImage =
        backBuffer && Buffer.isBuffer(backBuffer) && backBuffer.length > 0
          ? {
              fieldname: 'backImage',
              originalname: `back_${fileName}`,
              buffer: backBuffer,
              mimetype: paper.backMimetype || 'image/png'
            }
          : null;

      // Tekil değerlendirme motorunu ortak RAG indeksi ile çağır
      const evalResult = await evaluateExamSubmission({
        courseFiles,
        frontImage,
        backImage,
        options: {
          ...options,
          parsedDocs,
          ragIndex
        }
      });

      const ocrText = evalResult.rawOcrText || evalResult.scannedPages?.[0]?.rawText || '';
      const studentInfo = extractStudentInfoFromOcr(ocrText, fileName);

      const questionResults = (evalResult.questions || []).map((q, qIdx) => ({
        questionNumber: q.questionNumber || qIdx + 1,
        pageSide: q.pageSide || 'Ön Yüz',
        questionText: q.questionText,
        awardedPoints: q.awardedPoints,
        score: q.awardedPoints,
        maxPoints: q.maxPoints,
        maxScore: q.maxPoints,
        feedback: q.evaluationReasoning || q.feedback || '',
        reasoning: q.evaluationReasoning || q.reasoning || '',
        needsReview: Boolean(q.needsReview),
        sourceStatus: q.sourceStatus || 'grounded',
        evaluationMode: q.evaluationMode || evalResult.evaluationMode || 'strict',
        missingConcepts: q.missingConcepts || [],
        sourceReference: q.sourceReference || ''
      }));

      const totalAwarded = evalResult.totalAwardedPoints;
      const totalMax = evalResult.totalMaxPoints;
      const percentage = totalMax > 0 ? Number(((totalAwarded / totalMax) * 100).toFixed(1)) : 0.0;

      students.push({
        studentNumber: studentInfo.studentNumber,
        studentName: studentInfo.studentName,
        fileName,
        awardedPoints: totalAwarded,
        totalAwardedPoints: totalAwarded,
        totalScore: totalAwarded,
        maxPoints: totalMax,
        totalMaxPoints: totalMax,
        percentage,
        questions: questionResults,
        questionResults,
        scannedPages: evalResult.scannedPages || []
      });
    } catch (err) {
      // Bozuk veya okunamayan kağıtlara karşı dayanıklılık (batch çökmez, 0 puan verilir)
      const fallbackInfo = extractStudentInfoFromOcr('', fileName);
      students.push({
        studentNumber: fallbackInfo.studentNumber,
        studentName: fallbackInfo.studentName,
        fileName,
        awardedPoints: 0,
        totalAwardedPoints: 0,
        totalScore: 0,
        maxPoints: 100,
        totalMaxPoints: 100,
        percentage: 0.0,
        questions: [
          {
            questionNumber: 1,
            pageSide: 'Ön Yüz',
            questionText: 'Hasarlı veya okunamayan sınav kağıdı görseli',
            awardedPoints: 0,
            score: 0,
            maxPoints: 100,
            maxScore: 100,
            feedback: 'Dosya hasarlı veya geçersiz görsel formatında olduğundan değerlendirilemedi.',
            reasoning: 'Dosya hasarlı veya geçersiz görsel formatında olduğundan değerlendirilemedi.',
            missingConcepts: []
          }
        ],
        questionResults: [
          {
            questionNumber: 1,
            pageSide: 'Ön Yüz',
            questionText: 'Hasarlı veya okunamayan sınav kağıdı görseli',
            awardedPoints: 0,
            score: 0,
            maxPoints: 100,
            maxScore: 100,
            feedback: 'Dosya hasarlı veya geçersiz görsel formatında olduğundan değerlendirilemedi.',
            reasoning: 'Dosya hasarlı veya geçersiz görsel formatında olduğundan değerlendirilemedi.',
            missingConcepts: []
          }
        ],
        scannedPages: [
          {
            pageSide: 'Ön Yüz',
            fileName,
            hasText: false,
            error: err.message
          }
        ],
        error: err.message
      });
    }
  }

  // 5. Sınıf istatistiklerini hesapla
  const studentCount = students.length;
  let classAverage = 0.0;
  let maxScore = 0;
  let minScore = 0;

  if (studentCount > 0) {
    const scores = students.map((s) => s.awardedPoints);
    const sum = scores.reduce((acc, pts) => acc + pts, 0);
    classAverage = Number((sum / studentCount).toFixed(1));
    maxScore = Math.max(...scores);
    minScore = Math.min(...scores);
  }

  const examTitle =
    options.examTitle ||
    options.title ||
    (parsedDocs[0]
      ? parsedDocs[0].fileName.replace(/\.[^/.]+$/, '').replace(/[_-]+/g, ' ').trim()
      : 'Sınav Değerlendirmesi');

  const classGradeList = {
    examTitle,
    title: examTitle,
    evaluationMode: String(options.evaluationMode || '').toLowerCase() === 'hybrid' ? 'hybrid' : 'strict',
    studentCount,
    totalStudents: studentCount,
    student_count: studentCount,
    classAverage,
    class_average: classAverage,
    maxScore,
    max_score: maxScore,
    minScore,
    min_score: minScore,
    students,
    courseMaterials: parsedDocs.map((d) => ({
      fileName: d.fileName,
      fileType: d.fileType,
      sizeBytes: d.sizeBytes
    }))
  };

  // İsteğe bağlı geçmiş kaydı
  if (options.persistHistory === true || options.saveHistory === true) {
    let historyStorage = null;
    try {
      historyStorage = require('./historyStorage');
    } catch (_) {
      try {
        historyStorage = require('./historyStore');
      } catch (_) {}
    }

    if (historyStorage && typeof historyStorage.saveExamEvaluation === 'function') {
      try {
        const examId = await historyStorage.saveExamEvaluation({
          title: classGradeList.examTitle,
          courseMaterials: classGradeList.courseMaterials,
          gradeList: classGradeList
        });
        classGradeList.id = examId;
        classGradeList.examId = examId;
      } catch (_) {}
    }
  }

  return classGradeList;
}

module.exports = {
  evaluateBatchSubmissions,
  extractStudentInfoFromOcr,
  exportGradeListToCsv,
  unpackZipArchive
};

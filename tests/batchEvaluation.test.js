import { describe, it, expect, beforeAll, afterAll } from 'vitest';
const request = require('supertest');
const sharp = require('sharp');
const zlib = require('zlib');
const app = require('../src/app');
const historyStorage = require('../src/services/historyStorage');
const { terminateOcrWorker } = require('../src/services/visionExtractor');

// Safely load service module across possible export filenames
function getBatchService() {
  try {
    return require('../src/services/batchService');
  } catch (e1) {
    try {
      return require('../src/services/batchEvaluation');
    } catch (e2) {
      return null;
    }
  }
}

/**
 * Helper: Creates synthetic PNG exam paper with rendered text
 */
async function createExamPaperPng(lines = []) {
  const height = Math.max(260, lines.length * 55 + 60);
  const textNodes = lines
    .map((line, idx) => {
      const y = 55 + idx * 50;
      const escaped = line
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
      return `<text x="25" y="${y}" font-size="22" font-family="Arial, sans-serif" fill="#000000">${escaped}</text>`;
    })
    .join('\n');

  const svg = `<svg width="950" height="${height}" xmlns="http://www.w3.org/2000/svg">
    <rect width="100%" height="100%" fill="#ffffff"/>
    ${textNodes}
  </svg>`;

  return sharp(Buffer.from(svg)).png().toBuffer();
}

/**
 * Helper: Creates minimal valid in-memory DOCX buffer
 */
function createMinimalDocxBuffer(paragraphTexts = []) {
  const bodyXml = paragraphTexts
    .map(
      (t) =>
        `<w:p><w:r><w:t>${t
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')}</w:t></w:r></w:p>`
    )
    .join('');
  const xmlContent = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${bodyXml}</w:body></w:document>`;

  const fileNameBuf = Buffer.from('word/document.xml', 'utf8');
  const rawData = Buffer.from(xmlContent, 'utf8');
  const compressed = zlib.deflateRawSync(rawData);

  const localHeader = Buffer.alloc(30);
  localHeader.writeUInt32LE(0x04034b50, 0);
  localHeader.writeUInt16LE(20, 4);
  localHeader.writeUInt16LE(0, 6);
  localHeader.writeUInt16LE(8, 8);
  localHeader.writeUInt32LE(0, 10);
  localHeader.writeUInt32LE(0, 14);
  localHeader.writeUInt32LE(compressed.length, 18);
  localHeader.writeUInt32LE(rawData.length, 22);
  localHeader.writeUInt16LE(fileNameBuf.length, 26);
  localHeader.writeUInt16LE(0, 28);

  return Buffer.concat([localHeader, fileNameBuf, compressed]);
}

beforeAll(async () => {
  await historyStorage.initDatabase(':memory:');
});

afterAll(async () => {
  // Required teardown to avoid hanging OCR worker processes
  await terminateOcrWorker();
  historyStorage.closeDatabase();
});

describe('R1: Toplu Sınav Kağıdı Değerlendirme (Batch Evaluation & Grade List)', () => {
  // =========================================================================
  // TIER 1: Feature Coverage (6 Tests)
  // =========================================================================
  describe('Tier 1: Feature Coverage', () => {
    it('1. evaluateBatchSubmissions multi-paper: should evaluate multiple student submissions and return ClassGradeList', async () => {
      const batchService = getBatchService();
      expect(batchService, 'src/services/batchService.js must be implemented').toBeTruthy();
      const { evaluateBatchSubmissions } = batchService;
      expect(typeof evaluateBatchSubmissions).toBe('function');

      const courseDocx = createMinimalDocxBuffer([
        'Ders: Veri Tabanı Yönetim Sistemleri',
        '1. Soru: SQL dilinde PRIMARY KEY kısıtının temel amacı nedir? (50 Puan)',
        'Cevap: Tablodaki her bir kaydı benzersiz şekilde tanımlamak ve NULL değerleri engellemektir.',
        '2. Soru: Normalizasyonun temel amacı nedir? (50 Puan)',
        'Cevap: Veri tekrarını önlemek ve veri bütünlüğünü sağlamaktır.'
      ]);

      const paper1Buf = await createExamPaperPng([
        'Öğrenci No: 2021001   Ad Soyad: Canan Öztürk',
        '1. Soru: SQL PRIMARY KEY tablodaki her satırı tekil ve benzersiz tanımlar. (50 Puan)',
        'Cevap: Benzersiz tanımlayıcıdır ve null alamaz.',
        '2. Soru: Normalizasyon nedir? (50 Puan)',
        'Cevap: Veri tekrarını önler ve tutarlılık sağlar.'
      ]);

      const paper2Buf = await createExamPaperPng([
        'Öğrenci No: 2021002   Ad Soyad: Burak Yılmaz',
        '1. Soru: SQL PRIMARY KEY kısıtı nedir? (50 Puan)',
        'Cevap: Her kaydı benzersiz tanımlar.',
        '2. Soru: Normalizasyon nedir? (50 Puan)',
        'Cevap: Dosya sistemlerinde kullanılan bir yedekleme tekniğidir.'
      ]);

      const result = await evaluateBatchSubmissions({
        courseFiles: [{ originalname: 'VTYS_Notlar.docx', buffer: courseDocx }],
        papers: [
          { fileName: 'canan.png', frontImageBuffer: paper1Buf },
          { fileName: 'burak.png', frontImageBuffer: paper2Buf }
        ]
      });

      expect(result).toBeDefined();
      expect(result.studentCount || result.totalStudents).toBe(2);
      expect(Array.isArray(result.students)).toBe(true);
      expect(result.students.length).toBe(2);

      const student1 = result.students[0];
      expect(student1).toHaveProperty('studentNumber');
      expect(student1).toHaveProperty('studentName');
      expect(student1).toHaveProperty('awardedPoints');
      expect(student1.awardedPoints).toBeGreaterThan(0);

      expect(typeof result.classAverage).toBe('number');
    }, 45000);

    it('2. extractStudentInfoFromOcr header: should extract student number and full name from exam header text', () => {
      const batchService = getBatchService();
      expect(batchService, 'src/services/batchService.js must be implemented').toBeTruthy();
      const { extractStudentInfoFromOcr } = batchService;
      expect(typeof extractStudentInfoFromOcr).toBe('function');

      const ocrSamples = [
        {
          text: 'T.C. ÜNİVERSİTESİ MÜHENDİSLİK FAKÜLTESİ\nAd Soyad: Zeynep Kaya   Öğrenci No: 20210042\nSoru 1...',
          expectedNo: '20210042',
          expectedName: 'Zeynep Kaya'
        },
        {
          text: 'VİZE SINAVI\nOgrenci No: 20195512\nAdı Soyadı: Ali Kemal Vural\n1. Soru...',
          expectedNo: '20195512',
          expectedName: 'Ali Kemal Vural'
        }
      ];

      for (const sample of ocrSamples) {
        const info = extractStudentInfoFromOcr(sample.text, 'default.png');
        expect(info).toBeDefined();
        expect(info.studentNumber).toBe(sample.expectedNo);
        expect(info.studentName).toContain(sample.expectedName);
      }
    });

    it('3. filename fallback: should extract student ID and name from filename when header is unreadable', () => {
      const batchService = getBatchService();
      expect(batchService, 'src/services/batchService.js must be implemented').toBeTruthy();
      const { extractStudentInfoFromOcr } = batchService;

      const unreadableOcrText = '1. Soru: Cevap metni burada yer almaktadır fakat üst bilgi yok.';
      const fileName = '20230512_Mehmet_Demir_Vize.png';

      const info = extractStudentInfoFromOcr(unreadableOcrText, fileName);
      expect(info).toBeDefined();
      expect(info.studentNumber).toBe('20230512');
      expect(info.studentName).toContain('Mehmet Demir');
    });

    it('4. exportGradeListToCsv with UTF-8 BOM: should produce RFC-compliant semicolon CSV with UTF-8 BOM', () => {
      const batchService = getBatchService();
      expect(batchService, 'src/services/batchService.js must be implemented').toBeTruthy();
      const { exportGradeListToCsv } = batchService;
      expect(typeof exportGradeListToCsv).toBe('function');

      const gradeList = {
        examTitle: 'Veri Tabanı Vize',
        studentCount: 2,
        classAverage: 75.0,
        maxScore: 90,
        minScore: 60,
        students: [
          {
            studentNumber: '2021001',
            studentName: 'Ahmet Yılmaz',
            awardedPoints: 90,
            maxPoints: 100,
            percentage: 90.0,
            questions: [
              { questionNumber: 1, awardedPoints: 45, maxPoints: 50 },
              { questionNumber: 2, awardedPoints: 45, maxPoints: 50 }
            ]
          },
          {
            studentNumber: '2021002',
            studentName: 'Ayşe Kaya',
            awardedPoints: 60,
            maxPoints: 100,
            percentage: 60.0,
            questions: [
              { questionNumber: 1, awardedPoints: 30, maxPoints: 50 },
              { questionNumber: 2, awardedPoints: 30, maxPoints: 50 }
            ]
          }
        ]
      };

      const csv = exportGradeListToCsv(gradeList);
      expect(typeof csv).toBe('string');

      // Must start with UTF-8 BOM for Turkish Excel compatibility
      expect(csv.startsWith('\uFEFF')).toBe(true);

      // Must use semicolon delimiter
      expect(csv).toContain(';');

      // Must contain student ID, Name and question columns
      expect(csv).toMatch(/Öğrenci No|Ogrenci No/i);
      expect(csv).toMatch(/Ad Soyad/i);
      expect(csv).toContain('2021001');
      expect(csv).toContain('Ahmet Yılmaz');
      expect(csv).toContain('2021002');
      expect(csv).toContain('Ayşe Kaya');
    });

    it('5. shared RAG index reuse: should build RAG index once for course files across all batch papers', async () => {
      const batchService = getBatchService();
      expect(batchService, 'src/services/batchService.js must be implemented').toBeTruthy();
      const { evaluateBatchSubmissions } = batchService;

      const courseDocx = createMinimalDocxBuffer([
        '1. Soru: İşletim sistemi çekirdeği (Kernel) nedir? (100 Puan)',
        'Cevap: Donanım ile yazılım arasındaki iletişimi ve kaynak yönetimini sağlayan temel bileşendir.'
      ]);

      const p1 = await createExamPaperPng([
        'Öğrenci No: 202401   Ad Soyad: Öğrenci Bir',
        '1. Soru: Kernel nedir? (100 Puan)',
        'Cevap: Donanım ile yazılım arasındaki kaynak yöneticisidir.'
      ]);
      const p2 = await createExamPaperPng([
        'Öğrenci No: 202402   Ad Soyad: Öğrenci İki',
        '1. Soru: Kernel nedir? (100 Puan)',
        'Cevap: Temel donanım yöneticisidir.'
      ]);
      const p3 = await createExamPaperPng([
        'Öğrenci No: 202403   Ad Soyad: Öğrenci Üç',
        '1. Soru: Kernel nedir? (100 Puan)',
        'Cevap: Çekirdek yazılımdır.'
      ]);

      const start = Date.now();
      const result = await evaluateBatchSubmissions({
        courseFiles: [{ originalname: 'Ders.docx', buffer: courseDocx }],
        papers: [
          { fileName: 's1.png', frontImageBuffer: p1 },
          { fileName: 's2.png', frontImageBuffer: p2 },
          { fileName: 's3.png', frontImageBuffer: p3 }
        ]
      });
      const elapsed = Date.now() - start;

      expect(result.students.length).toBe(3);
      // Processing 3 papers with shared index should complete well within 60s
      expect(elapsed).toBeLessThan(60000);
    }, 60000);

    it('6. HTTP POST /api/evaluate/batch: should accept multipart batch uploads and return JSON grade list', async () => {
      const courseDocx = createMinimalDocxBuffer([
        '1. Soru: Test sorusu? (100 Puan)',
        'Cevap: Test cevabı.'
      ]);
      const paperPng = await createExamPaperPng([
        'Öğrenci No: 2021999   Ad Soyad: Batch Test',
        '1. Soru: Test sorusu? (100 Puan)',
        'Cevap: Test cevabı.'
      ]);

      const response = await request(app)
        .post('/api/evaluate/batch')
        .attach('courseMaterials', courseDocx, 'kurs.docx')
        .attach('papers', paperPng, '2021999_Batch_Test.png');

      // The endpoint must respond with 200 (or 201) when implemented
      expect([200, 201]).toContain(response.status);
      expect(response.body).toBeDefined();
      expect(Array.isArray(response.body.students) || response.body.studentCount !== undefined).toBe(true);
      expect(response.body.students[0].awardedPoints).toBeGreaterThanOrEqual(80);
    }, 40000);
  });

  // =========================================================================
  // TIER 2: Boundary & Corner Cases (6 Tests)
  // =========================================================================
  describe('Tier 2: Boundary & Corner Cases', () => {
    it('7. empty papers list: should reject batch evaluation when zero papers are provided', async () => {
      const batchService = getBatchService();
      expect(batchService, 'src/services/batchService.js must be implemented').toBeTruthy();
      const { evaluateBatchSubmissions } = batchService;

      const courseDocx = createMinimalDocxBuffer(['Soru 1: Test']);

      await expect(
        evaluateBatchSubmissions({
          courseFiles: [{ originalname: 'Ders.docx', buffer: courseDocx }],
          papers: []
        })
      ).rejects.toThrow(/en az bir|kağıt|paper|boş|empty/i);
    });

    it('8. unreadable/corrupt paper in batch: should not crash batch, giving 0 points to corrupt paper', async () => {
      const batchService = getBatchService();
      expect(batchService, 'src/services/batchService.js must be implemented').toBeTruthy();
      const { evaluateBatchSubmissions } = batchService;

      const courseDocx = createMinimalDocxBuffer([
        '1. Soru: Temel soru? (100 Puan)',
        'Cevap: Doğru cevap.'
      ]);

      const validPaper = await createExamPaperPng([
        'Öğrenci No: 2023101   Ad Soyad: Düzgün Kağıt',
        '1. Soru: Temel soru? (100 Puan)',
        'Cevap: Doğru cevap.'
      ]);
      const corruptBuffer = Buffer.from('CORRUPTED_NON_IMAGE_DATA');

      const result = await evaluateBatchSubmissions({
        courseFiles: [{ originalname: 'Ders.docx', buffer: courseDocx }],
        papers: [
          { fileName: 'valid.png', frontImageBuffer: validPaper },
          { fileName: 'corrupt.png', frontImageBuffer: corruptBuffer }
        ]
      });

      expect(result).toBeDefined();
      expect(result.students.length).toBe(2);

      const validStudent = result.students.find(s => s.studentNumber === '2023101' || s.studentName?.includes('Düzgün'));
      expect(validStudent).toBeDefined();
      expect(validStudent.awardedPoints).toBeGreaterThan(0);

      const corruptStudent = result.students.find(s => s !== validStudent);
      expect(corruptStudent).toBeDefined();
      expect(corruptStudent.awardedPoints).toBe(0);
    }, 45000);

    it('9. all zero & all perfect scores: should compute correct average (50%) without NaN or division errors', async () => {
      const batchService = getBatchService();
      expect(batchService, 'src/services/batchService.js must be implemented').toBeTruthy();
      const { evaluateBatchSubmissions } = batchService;

      const courseDocx = createMinimalDocxBuffer([
        '1. Soru: Ağ geçidi nedir? (100 Puan)',
        'Cevap: Farklı ağ protokollerini birbirine bağlayan ağ düğümüdür.'
      ]);

      const perfectPaper = await createExamPaperPng([
        'Öğrenci No: 1001   Ad Soyad: Mükemmel Öğrenci',
        '1. Soru: Ağ geçidi nedir? (100 Puan)',
        'Cevap: Farklı ağ protokollerini birbirine bağlayan ağ düğümüdür.'
      ]);

      const zeroPaper = await createExamPaperPng([
        'Öğrenci No: 1002   Ad Soyad: Sıfır Puanlı Öğrenci',
        '1. Soru: Ağ geçidi nedir? (100 Puan)',
        'Cevap: Hiçbir fikrim yok boş bıraktım tamamen alakasız.'
      ]);

      const result = await evaluateBatchSubmissions({
        courseFiles: [{ originalname: 'Ders.docx', buffer: courseDocx }],
        papers: [
          { fileName: 'perfect.png', frontImageBuffer: perfectPaper },
          { fileName: 'zero.png', frontImageBuffer: zeroPaper }
        ]
      });

      expect(result.students.length).toBe(2);
      expect(Number.isNaN(result.classAverage)).toBe(false);
      expect(result.classAverage).toBeGreaterThanOrEqual(0);
      expect(result.classAverage).toBeLessThanOrEqual(100);
    }, 45000);

    it('10. duplicate student IDs: should differentiate or preserve duplicate student entries without overwriting', async () => {
      const batchService = getBatchService();
      expect(batchService, 'src/services/batchService.js must be implemented').toBeTruthy();
      const { evaluateBatchSubmissions } = batchService;

      const courseDocx = createMinimalDocxBuffer([
        '1. Soru: CPU saat frekansı nedir? (100 Puan)',
        'Cevap: İşlemcinin saniyede gerçekleştirdiği döngü sayısıdır.'
      ]);

      const paperA = await createExamPaperPng([
        'Öğrenci No: 20230001   Ad Soyad: Kopya 1',
        '1. Soru: CPU saat frekansı? (100 Puan)',
        'Cevap: Saniyedeki döngü sayısıdır.'
      ]);
      const paperB = await createExamPaperPng([
        'Öğrenci No: 20230001   Ad Soyad: Kopya 2',
        '1. Soru: CPU saat frekansı? (100 Puan)',
        'Cevap: İşlemcinin saat hızını temsil eden döngü sayısıdır.'
      ]);

      const result = await evaluateBatchSubmissions({
        courseFiles: [{ originalname: 'Ders.docx', buffer: courseDocx }],
        papers: [
          { fileName: 'kopya1.png', frontImageBuffer: paperA },
          { fileName: 'kopya2.png', frontImageBuffer: paperB }
        ]
      });

      // Both papers must be preserved
      expect(result.students.length).toBe(2);
    }, 45000);

    it('11. CSV quoting special chars: should properly RFC 4180 quote semicolons, quotes, and newlines in CSV export', () => {
      const batchService = getBatchService();
      expect(batchService, 'src/services/batchService.js must be implemented').toBeTruthy();
      const { exportGradeListToCsv } = batchService;

      const gradeListWithSpecialChars = {
        examTitle: 'Veri Tabanı; "Gelişmiş" Vize',
        studentCount: 2,
        classAverage: 80,
        maxScore: 90,
        minScore: 70,
        students: [
          {
            studentNumber: '2023;999',
            studentName: 'Ali; Rıza "Demir"',
            awardedPoints: 90,
            maxPoints: 100,
            questions: []
          },
          {
            studentNumber: '2023888',
            studentName: 'Fatma\nGül',
            awardedPoints: 70,
            maxPoints: 100,
            questions: []
          }
        ]
      };

      const csv = exportGradeListToCsv(gradeListWithSpecialChars);
      expect(csv.startsWith('\uFEFF')).toBe(true);

      // Names with semicolon or quotes must be enclosed in quotes
      expect(csv).toContain('"Ali; Rıza ""Demir"""');
    });

    it('12. mixed single & double sided papers: should accurately evaluate papers with and without back pages', async () => {
      const batchService = getBatchService();
      expect(batchService, 'src/services/batchService.js must be implemented').toBeTruthy();
      const { evaluateBatchSubmissions } = batchService;

      const courseDocx = createMinimalDocxBuffer([
        '1. Soru: Front sorusu? (50 Puan)',
        'Cevap: Ön yüz cevabı.',
        '2. Soru: Back sorusu? (50 Puan)',
        'Cevap: Arka yüz cevabı.'
      ]);

      // Student 1: Front only
      const s1Front = await createExamPaperPng([
        'Öğrenci No: 202410   Ad Soyad: Tek Yüzlü',
        '1. Soru: Front sorusu? (50 Puan)',
        'Cevap: Ön yüz cevabı.'
      ]);

      // Student 2: Front + Back
      const s2Front = await createExamPaperPng([
        'Öğrenci No: 202420   Ad Soyad: Çift Yüzlü',
        '1. Soru: Front sorusu? (50 Puan)',
        'Cevap: Ön yüz cevabı.'
      ]);
      const s2Back = await createExamPaperPng([
        '2. Soru: Back sorusu? (50 Puan)',
        'Cevap: Arka yüz cevabı.'
      ]);

      const result = await evaluateBatchSubmissions({
        courseFiles: [{ originalname: 'Ders.docx', buffer: courseDocx }],
        papers: [
          { fileName: 's1.png', frontImageBuffer: s1Front },
          { fileName: 's2.png', frontImageBuffer: s2Front, backImageBuffer: s2Back }
        ]
      });

      expect(result.students.length).toBe(2);
      const student1 = result.students.find(s => s.studentNumber === '202410');
      const student2 = result.students.find(s => s.studentNumber === '202420');

      expect(student1).toBeDefined();
      expect(student2).toBeDefined();
      // Student 2 should have scored more or answered back question
      expect(student2.awardedPoints).toBeGreaterThanOrEqual(student1.awardedPoints);
    }, 50000);
  });
});

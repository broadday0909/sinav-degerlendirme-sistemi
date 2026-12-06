import { describe, it, expect, afterAll, beforeEach } from 'vitest';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const zlib = require('zlib');
const request = require('supertest');
const sharp = require('sharp');
const { JSDOM } = require('jsdom');

const app = require('../src/app');
const { terminateOcrWorker } = require('../src/services/visionExtractor');
const { evaluateExamSubmission } = require('../src/services/evaluationService');
const { getSystemPrompt, setCustomPrompt } = require('../src/prompts/evaluationPrompt');

// Dynamically load service modules under test (adhering to PROJECT.md contracts)
let imageEnhancer;
try {
  imageEnhancer = require('../src/services/imageEnhancer');
} catch (e) {
  imageEnhancer = null;
}

let historyStorage;
try {
  historyStorage = require('../src/services/historyStorage');
} catch (e) {
  historyStorage = null;
}

let batchService;
try {
  batchService = require('../src/services/batchService');
} catch (e) {
  batchService = null;
}

let analyticsService;
try {
  analyticsService = require('../src/services/analyticsService');
} catch (e) {
  analyticsService = null;
}

let chartGenerator;
try {
  chartGenerator = require('../src/services/chartGenerator');
} catch (e) {
  chartGenerator = null;
}

// ---------------------------------------------------------------------------
// In-Memory Test Fixture Generators (Zero-Disk Dependency)
// ---------------------------------------------------------------------------

/**
 * Creates an in-memory PNG exam paper buffer with black text on white background
 */
async function createExamPaperPng(lines = [], width = 950) {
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

  const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
    <rect width="100%" height="100%" fill="#ffffff"/>
    ${textNodes}
  </svg>`;

  return sharp(Buffer.from(svg)).png().toBuffer();
}

/**
 * Creates a valid minimal OpenXML DOCX archive buffer in memory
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

/**
 * Creates a valid minimal PDF-1.4 binary buffer in memory
 */
function createMinimalPdfBuffer(textContent) {
  const escaped = textContent.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const stream = `BT /F1 12 Tf 50 700 Td (${escaped}) Tj ET`;
  const pdf = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >> endobj
4 0 obj << /Length ${stream.length} >>
stream
${stream}
endstream
endobj
trailer << /Root 1 0 R >>
%%EOF`;
  return Buffer.from(pdf, 'latin1');
}

// ---------------------------------------------------------------------------
// Clean Teardown
// ---------------------------------------------------------------------------
const tempDbFiles = [];

afterAll(async () => {
  await terminateOcrWorker();

  // Clean up any temp SQLite database files created during tests
  for (const filePath of tempDbFiles) {
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch (e) {
      // Ignore if locked on Windows
    }
  }
});

describe('E2E Test Suite: Cross-Feature Interactions & Workflows (tests/e2eSuite.test.js)', () => {

  // =========================================================================
  // Tier 3: Cross-Feature Pairwise Combinations (10 tests)
  // =========================================================================

  describe('Tier 3: Cross-Feature Pairwise Combinations (P1 - P10)', () => {

    it('P1: test_p1_image_enhancement_to_batch_evaluation: rotated and low-contrast papers enhanced before batch grading', async () => {
      expect(imageEnhancer, 'src/services/imageEnhancer.js must be implemented').not.toBeNull();
      expect(batchService, 'src/services/batchService.js must be implemented').not.toBeNull();

      // Course notes on Data Structures
      const courseDoc = {
        fieldname: 'courseMaterials',
        originalname: 'veri_yapilari.docx',
        buffer: createMinimalDocxBuffer([
          'Veri Yapıları Dersi',
          'Soru 1: İkili Arama Ağacı (BST) arama karmaşıklığı ortalama durumda O(log n), en kötü durumda O(n) dir.'
        ])
      };

      // Paper 1: Clean upright paper
      const paper1Buffer = await createExamPaperPng([
        'Ogrenci No: 2023001  Ad Soyad: Caner Erkin',
        'Soru 1: BST arama karmaşıklığı ortalama O(log n) olur.'
      ]);

      // Paper 2: Rotated 90 degrees with lowered contrast
      const uprightPaper2 = await createExamPaperPng([
        'Ogrenci No: 2023002  Ad Soyad: Arda Guler',
        'Soru 1: En kotu durumda O(n) olur.'
      ]);
      const degradedPaper2 = await sharp(uprightPaper2)
        .rotate(90)
        .modulate({ brightness: 0.8 })
        .png()
        .toBuffer();

      const batchResult = await batchService.evaluateBatchSubmissions({
        courseFiles: [courseDoc],
        papers: [
          { fileName: 'paper1.png', frontImageBuffer: paper1Buffer },
          { fileName: 'paper2.png', frontImageBuffer: degradedPaper2 }
        ],
        options: { autoEnhance: true }
      });

      expect(batchResult).toBeDefined();
      expect(batchResult.studentCount).toBe(2);
      expect(Array.isArray(batchResult.students)).toBe(true);

      // Both students must be identified and graded (not failing due to rotation)
      const student1 = batchResult.students.find(s => s.studentNumber === '2023001');
      const student2 = batchResult.students.find(s => s.studentNumber === '2023002');
      expect(student1).toBeDefined();
      expect(student2).toBeDefined();
      expect(student1.totalAwardedPoints).toBeGreaterThan(0);
      expect(student2.totalAwardedPoints).toBeGreaterThan(0);
    }, 25000);

    it('P2: test_p2_batch_evaluation_to_history_persistence: batch results correctly persist and reload from SQLite history', async () => {
      expect(batchService, 'src/services/batchService.js must be implemented').not.toBeNull();
      expect(historyStorage, 'src/services/historyStorage.js must be implemented').not.toBeNull();

      // Use an in-memory SQLite database for clean test isolation
      if (typeof historyStorage.initDatabase === 'function') {
        await historyStorage.initDatabase(':memory:');
      }

      const mockGradeList = {
        examTitle: 'Yazılım Mühendisliği Vize',
        studentCount: 3,
        classAverage: 78.3,
        maxScore: 95,
        minScore: 60,
        students: [
          {
            studentNumber: '2021001',
            studentName: 'Ahmet Yılmaz',
            totalAwardedPoints: 95,
            totalMaxPoints: 100,
            questionResults: [
              { questionNumber: 1, awardedPoints: 45, maxPoints: 50, reasoning: 'Mükemmel açıklama' },
              { questionNumber: 2, awardedPoints: 50, maxPoints: 50, reasoning: 'Tam puan' }
            ]
          },
          {
            studentNumber: '2021002',
            studentName: 'Merve Kaya',
            totalAwardedPoints: 80,
            totalMaxPoints: 100,
            questionResults: [
              { questionNumber: 1, awardedPoints: 40, maxPoints: 50, reasoning: 'İyi' },
              { questionNumber: 2, awardedPoints: 40, maxPoints: 50, reasoning: 'Eksik kavram' }
            ]
          },
          {
            studentNumber: '2021003',
            studentName: 'Ozan Demir',
            totalAwardedPoints: 60,
            totalMaxPoints: 100,
            questionResults: [
              { questionNumber: 1, awardedPoints: 30, maxPoints: 50, reasoning: 'Kısmi' },
              { questionNumber: 2, awardedPoints: 30, maxPoints: 50, reasoning: 'Kısmi' }
            ]
          }
        ]
      };

      const examId = await historyStorage.saveExamEvaluation({
        title: 'Yazılım Mühendisliği Vize',
        gradeList: mockGradeList
      });

      expect(examId).toBeDefined();

      const details = await historyStorage.getExamDetails(examId);
      expect(details).toBeDefined();
      expect(details.title || details.examTitle).toBe('Yazılım Mühendisliği Vize');
      expect(details.studentCount).toBe(3);
      expect(details.students.length).toBe(3);

      const s1 = details.students.find(s => s.studentNumber === '2021001');
      expect(s1).toBeDefined();
      expect(s1.studentName).toBe('Ahmet Yılmaz');
      expect(s1.totalAwardedPoints).toBe(95);
      expect(s1.questionResults.length).toBe(2);
    });

    it('P3: test_p3_history_reload_to_analytics_generation: reloaded history data directly feeds into analytics & charts', async () => {
      expect(historyStorage, 'src/services/historyStorage.js must be implemented').not.toBeNull();
      expect(analyticsService, 'src/services/analyticsService.js must be implemented').not.toBeNull();
      expect(chartGenerator, 'src/services/chartGenerator.js must be implemented').not.toBeNull();

      if (typeof historyStorage.initDatabase === 'function') {
        await historyStorage.initDatabase(':memory:');
      }

      const sampleExam = {
        title: 'Fizik I',
        gradeList: {
          examTitle: 'Fizik I',
          studentCount: 2,
          students: [
            {
              studentNumber: '101',
              studentName: 'Öğrenci 1',
              totalAwardedPoints: 50,
              totalMaxPoints: 100,
              questionResults: [
                { questionNumber: 1, awardedPoints: 50, maxPoints: 50, missingConcepts: [] },
                { questionNumber: 2, awardedPoints: 0, maxPoints: 50, missingConcepts: ['Sürtünme Kuvveti'] }
              ]
            },
            {
              studentNumber: '102',
              studentName: 'Öğrenci 2',
              totalAwardedPoints: 60,
              totalMaxPoints: 100,
              questionResults: [
                { questionNumber: 1, awardedPoints: 40, maxPoints: 50, missingConcepts: [] },
                { questionNumber: 2, awardedPoints: 20, maxPoints: 50, missingConcepts: ['Sürtünme Kuvveti'] }
              ]
            }
          ]
        }
      };

      const examId = await historyStorage.saveExamEvaluation(sampleExam);
      const reloadedExam = await historyStorage.getExamDetails(examId);

      // Compute analytics on reloaded record
      const analytics = analyticsService.computeExamAnalytics(reloadedExam);
      expect(analytics).toBeDefined();
      expect(analytics.studentCount).toBe(2);

      // Q1 avg = 45 / 50 (90%), Q2 avg = 10 / 50 (20%)
      const q1 = analytics.questionStats.find(q => String(q.questionNumber) === '1');
      const q2 = analytics.questionStats.find(q => String(q.questionNumber) === '2');
      expect(q1.successRate).toBeCloseTo(90, 1);
      expect(q2.successRate).toBeCloseTo(20, 1);

      // SVG charts must generate cleanly
      const successSvg = chartGenerator.generateQuestionSuccessChartSvg(analytics.questionStats);
      expect(successSvg.startsWith('<svg')).toBe(true);

      const conceptsSvg = chartGenerator.generateMissingConceptsChartSvg(analytics.missingConcepts);
      expect(conceptsSvg.startsWith('<svg')).toBe(true);
      expect(conceptsSvg).toContain('Sürtünme Kuvveti');
    });

    it('P4: test_p4_single_vs_batch_grading_parity: identical paper evaluated in single vs batch mode yields identical points', async () => {
      expect(batchService, 'src/services/batchService.js must be implemented').not.toBeNull();

      const courseDoc = {
        fieldname: 'courseMaterials',
        originalname: 'os_notes.docx',
        buffer: createMinimalDocxBuffer([
          'İşletim Sistemleri',
          'Soru 1: FCFS (First Come First Served) algoritması adildir ancak konvoy etkisine (convoy effect) yol açabilir.'
        ])
      };

      const paperLines = [
        'Ogrenci No: 2024099  Ad Soyad: Ece Vural',
        'Soru 1: FCFS ilk gelen ilk hizmet alir kuralidir ve konvoy etkisine sebep olabilir.'
      ];
      const targetPaper = await createExamPaperPng(paperLines);

      // 1. Single evaluation
      const singleResult = await evaluateExamSubmission({
        courseFiles: [courseDoc],
        frontImage: {
          fieldname: 'frontImage',
          originalname: 'paper_target.png',
          buffer: targetPaper
        }
      });

      // 2. Batch evaluation alongside dummy papers
      const otherPaper = await createExamPaperPng(['Ogrenci No: 2024100', 'Soru 1: Bilmiyorum.']);
      const batchResult = await batchService.evaluateBatchSubmissions({
        courseFiles: [courseDoc],
        papers: [
          { fileName: 'target.png', frontImageBuffer: targetPaper },
          { fileName: 'other.png', frontImageBuffer: otherPaper }
        ]
      });

      const studentInBatch = batchResult.students.find(s => s.studentNumber === '2024099' || s.fileName === 'target.png');
      expect(studentInBatch).toBeDefined();

      // Points and question count parity
      expect(studentInBatch.totalAwardedPoints).toBe(singleResult.totalAwardedPoints);
      expect(studentInBatch.totalMaxPoints).toBe(singleResult.totalMaxPoints);
      expect(studentInBatch.questionResults.length).toBe(singleResult.questions.length);
    }, 25000);

    it('P5: test_p5_history_reload_to_csv_export: reloaded history record produces valid semicolon-separated UTF-8 BOM CSV', async () => {
      expect(historyStorage, 'src/services/historyStorage.js must be implemented').not.toBeNull();
      expect(batchService, 'src/services/batchService.js must be implemented').not.toBeNull();

      if (typeof historyStorage.initDatabase === 'function') {
        await historyStorage.initDatabase(':memory:');
      }

      const examData = {
        title: 'Kimya Final',
        gradeList: {
          examTitle: 'Kimya Final',
          studentCount: 2,
          classAverage: 85,
          students: [
            {
              studentNumber: '2023501',
              studentName: 'Mehmet Öz',
              totalAwardedPoints: 90,
              totalMaxPoints: 100,
              questionResults: [
                { questionNumber: 1, awardedPoints: 45, maxPoints: 50 },
                { questionNumber: 2, awardedPoints: 45, maxPoints: 50 }
              ]
            },
            {
              studentNumber: '2023502',
              studentName: 'Selin Şen',
              totalAwardedPoints: 80,
              totalMaxPoints: 100,
              questionResults: [
                { questionNumber: 1, awardedPoints: 40, maxPoints: 50 },
                { questionNumber: 2, awardedPoints: 40, maxPoints: 50 }
              ]
            }
          ]
        }
      };

      const examId = await historyStorage.saveExamEvaluation(examData);
      const reloaded = await historyStorage.getExamDetails(examId);

      const csv = batchService.exportGradeListToCsv(reloaded);

      expect(typeof csv).toBe('string');
      // Starts with UTF-8 BOM (\uFEFF)
      expect(csv.charCodeAt(0)).toBe(0xFEFF);

      // Semicolon delimited header
      expect(csv).toContain('Öğrenci No;Ad Soyad');
      expect(csv).toContain('2023501;Mehmet Öz');
      expect(csv).toContain('2023502;Selin Şen');
    });

    it('P6: test_p6_mixed_enhancement_in_batch: handles mix of clean, rotated, and dark papers in one batch without failure', async () => {
      expect(imageEnhancer, 'src/services/imageEnhancer.js must be implemented').not.toBeNull();
      expect(batchService, 'src/services/batchService.js must be implemented').not.toBeNull();

      const courseDoc = {
        fieldname: 'courseMaterials',
        originalname: 'course.txt',
        buffer: Buffer.from('Soru 1: Algoritma sonlu adimda sonlanan mantik dizisidir.', 'utf8')
      };

      // 1. Clean paper
      const paperClean = await createExamPaperPng([
        'Ogrenci No: 2024001  Ad Soyad: Temiz Kagıt',
        'Soru 1: Algoritma sonlu adimlardan olusan cozum yoludur.'
      ]);

      // 2. 180-degree upside-down paper
      const paper180 = await sharp(await createExamPaperPng([
        'Ogrenci No: 2024002  Ad Soyad: Ters Kagıt',
        'Soru 1: Sonlu adimlardan olusur.'
      ])).rotate(180).png().toBuffer();

      // 3. 90-degree rotated dark paper
      const paper90Dark = await sharp(await createExamPaperPng([
        'Ogrenci No: 2024003  Ad Soyad: Koyu Kagıt',
        'Soru 1: Mantik dizisidir.'
      ])).rotate(90).modulate({ brightness: 0.7 }).png().toBuffer();

      const batchResult = await batchService.evaluateBatchSubmissions({
        courseFiles: [courseDoc],
        papers: [
          { fileName: 'clean.png', frontImageBuffer: paperClean },
          { fileName: 'upside_down.png', frontImageBuffer: paper180 },
          { fileName: 'dark_rot.png', frontImageBuffer: paper90Dark }
        ],
        options: { autoEnhance: true }
      });

      expect(batchResult.studentCount).toBe(3);
      expect(batchResult.students.length).toBe(3);
      for (const s of batchResult.students) {
        expect(s.totalAwardedPoints).toBeDefined();
        expect(s.totalMaxPoints).toBeGreaterThan(0);
      }
    }, 30000);

    it('P7: test_p7_cascading_deletion_and_analytics_cleanup: deleting exam clears database records and returns 404 on analytics', async () => {
      expect(historyStorage, 'src/services/historyStorage.js must be implemented').not.toBeNull();

      if (typeof historyStorage.initDatabase === 'function') {
        await historyStorage.initDatabase(':memory:');
      }

      const seedExam = {
        title: 'Geçici Sınav',
        gradeList: {
          examTitle: 'Geçici Sınav',
          studentCount: 1,
          students: [
            {
              studentNumber: 'TEMP01',
              studentName: 'Silinecek Öğrenci',
              totalAwardedPoints: 50,
              totalMaxPoints: 100,
              questionResults: [{ questionNumber: 1, awardedPoints: 50, maxPoints: 100 }]
            }
          ]
        }
      };

      const examId = await historyStorage.saveExamEvaluation(seedExam);
      expect(examId).toBeDefined();

      // Verify deletion
      const deleteSuccess = await historyStorage.deleteExamRecord(examId);
      expect(deleteSuccess === true || deleteSuccess?.status === 'deleted').toBe(true);

      // Fetching deleted exam returns null or false
      const recheck = await historyStorage.getExamDetails(examId);
      expect(recheck).toBeNull();

      // API endpoint returns 404
      const res = await request(app).get(`/api/analysis/${examId}`);
      expect(res.status).toBe(404);
    });

    it('P8: test_p8_custom_system_prompt_propagation_to_batch: updated system prompt rules apply across all batch evaluations', async () => {
      expect(batchService, 'src/services/batchService.js must be implemented').not.toBeNull();

      const defaultPrompt = getSystemPrompt();
      const customRule = 'Tüm değerlendirmelerde katı akademik RAG kuralı uygulayınız.';
      setCustomPrompt(customRule);

      expect(getSystemPrompt()).toBe(customRule);

      const courseDoc = {
        fieldname: 'courseMaterials',
        originalname: 'notlar.docx',
        buffer: createMinimalDocxBuffer(['Soru 1: Veritabanı ACID prensiplerine uyar.'])
      };
      const paperBuffer = await createExamPaperPng([
        'Ogrenci No: 2024777',
        'Soru 1: ACID prensipleri vardir.'
      ]);

      const batchResult = await batchService.evaluateBatchSubmissions({
        courseFiles: [courseDoc],
        papers: [{ fileName: 'test.png', frontImageBuffer: paperBuffer }]
      });

      expect(batchResult.students.length).toBe(1);

      // Teardown: Restore default prompt
      setCustomPrompt(defaultPrompt);
    }, 25000);

    it('P9: test_p9_multi_exam_history_isolation: distinct exams maintain separate metrics and zero cross-contamination', async () => {
      expect(historyStorage, 'src/services/historyStorage.js must be implemented').not.toBeNull();
      expect(analyticsService, 'src/services/analyticsService.js must be implemented').not.toBeNull();

      if (typeof historyStorage.initDatabase === 'function') {
        await historyStorage.initDatabase(':memory:');
      }

      const examA = {
        title: 'Ders A - Matematik',
        gradeList: {
          examTitle: 'Ders A - Matematik',
          studentCount: 2,
          students: [
            { studentNumber: 'A1', totalAwardedPoints: 100, totalMaxPoints: 100, questionResults: [{ questionNumber: 1, awardedPoints: 100, maxPoints: 100 }] },
            { studentNumber: 'A2', totalAwardedPoints: 100, totalMaxPoints: 100, questionResults: [{ questionNumber: 1, awardedPoints: 100, maxPoints: 100 }] }
          ]
        }
      };

      const examB = {
        title: 'Ders B - Tarih',
        gradeList: {
          examTitle: 'Ders B - Tarih',
          studentCount: 3,
          students: [
            { studentNumber: 'B1', totalAwardedPoints: 40, totalMaxPoints: 100, questionResults: [{ questionNumber: 1, awardedPoints: 40, maxPoints: 100 }] },
            { studentNumber: 'B2', totalAwardedPoints: 50, totalMaxPoints: 100, questionResults: [{ questionNumber: 1, awardedPoints: 50, maxPoints: 100 }] },
            { studentNumber: 'B3', totalAwardedPoints: 60, totalMaxPoints: 100, questionResults: [{ questionNumber: 1, awardedPoints: 60, maxPoints: 100 }] }
          ]
        }
      };

      const idA = await historyStorage.saveExamEvaluation(examA);
      const idB = await historyStorage.saveExamEvaluation(examB);

      const recA = await historyStorage.getExamDetails(idA);
      const recB = await historyStorage.getExamDetails(idB);

      const analA = analyticsService.computeExamAnalytics(recA);
      const analB = analyticsService.computeExamAnalytics(recB);

      expect(analA.studentCount).toBe(2);
      expect(analA.questionStats[0].successRate).toBe(100);

      expect(analB.studentCount).toBe(3);
      expect(analB.questionStats[0].successRate).toBe(50); // (40+50+60)/3 = 50%
    });

    it('P10: test_p10_concurrent_batch_and_history_operations: SQLite handles concurrent read and write transactions safely', async () => {
      expect(historyStorage, 'src/services/historyStorage.js must be implemented').not.toBeNull();

      if (typeof historyStorage.initDatabase === 'function') {
        await historyStorage.initDatabase(':memory:');
      }

      // Execute 8 concurrent read and write operations
      const promises = [];
      for (let i = 1; i <= 8; i++) {
        promises.push(
          historyStorage.saveExamEvaluation({
            title: `Eşzamanlı Sınav ${i}`,
            gradeList: {
              examTitle: `Eşzamanlı Sınav ${i}`,
              studentCount: 1,
              students: [{ studentNumber: `C${i}`, totalAwardedPoints: i * 10, totalMaxPoints: 100 }]
            }
          })
        );
      }

      const results = await Promise.all(promises);
      expect(results.length).toBe(8);

      const pastExams = await historyStorage.listPastExams();
      expect(pastExams.length).toBeGreaterThanOrEqual(8);
    });

  });

  // =========================================================================
  // Tier 4: Real-World Application Scenarios (5 Workflows)
  // =========================================================================

  describe('Tier 4: Real-World Application Workflows (Scenarios 1 - 5)', () => {

    it('Scenario 1: Full Class Batch Evaluation: 5 student papers, auto ID/name extraction, Grade List, CSV export', async () => {
      expect(batchService, 'src/services/batchService.js must be implemented').not.toBeNull();

      const courseMaterials = [
        {
          fieldname: 'courseMaterials',
          originalname: 'isletim_sistemleri.docx',
          buffer: createMinimalDocxBuffer([
            'İşletim Sistemleri Dersi',
            'Soru 1: Deadlock (Kilitlenme) şartları karşılıklı dışlama, tut ve bekle, devredilemezlik ve dairesel beklemedir.',
            'Soru 2: Sanal bellek sayfalandırma (paging) ile fiziksel bellekten daha büyük adres uzayı sağlar.',
            'Soru 3: UDP bağlantısız ve güvenilmez, TCP ise bağlantı yönelimli ve güvenilirdir.'
          ])
        }
      ];

      const papers = [
        {
          fileName: '2023001_Ali_Yilmaz.png',
          frontImageBuffer: await createExamPaperPng([
            'Ogrenci No: 2023001   Ad Soyad: Ali Yilmaz',
            'Soru 1: Deadlock sartlari karsilikli dislama tut ve bekle devredilemezlik dairesel bekleme.',
            'Soru 2: Sanal bellek sayfalandirma ile fizikselden genis adres uzayi saglar.',
            'Soru 3: UDP baglantisizdir TCP guvenilirdir baglanti yonelimlidir.'
          ])
        },
        {
          fileName: '2023002_Ayse_Kaya.png',
          frontImageBuffer: await createExamPaperPng([
            'Ogrenci No: 2023002   Ad Soyad: Ayse Kaya',
            'Soru 1: Kilitlenme karsilikli dislama ve dairesel bekleme ile olur.',
            'Soru 2: Sanal bellek sayfalandirma paging yapisi kullanir.',
            'Soru 3: UDP paket gonderir ama guvenli degildir.'
          ])
        },
        {
          fileName: '2023003_Mehmet_Can.png',
          frontImageBuffer: await createExamPaperPng([
            'Ogrenci No: 2023003   Ad Soyad: Mehmet Can',
            'Soru 1: Deadlock tut ve bekle kuralidir.',
            'Soru 2: Sanal bellek bilmedigim konu.',
            'Soru 3: Hatirlamiyorum.'
          ])
        },
        {
          fileName: '2023004_Zeynep_Demir.png',
          frontImageBuffer: await createExamPaperPng([
            'Ogrenci No: 2023004   Ad Soyad: Zeynep Demir',
            'Soru 1: Kilitlenme nedir bilmiyorum.',
            'Soru 2: Yanitsiz.',
            'Soru 3: Yanitsiz.'
          ])
        },
        {
          fileName: '2023005_Fatma_Celik.png',
          frontImageBuffer: await createExamPaperPng([
            'Ogrenci No: 2023005   Ad Soyad: Fatma Celik',
            'Soru 1: -',
            'Soru 2: -',
            'Soru 3: -'
          ])
        }
      ];

      const gradeList = await batchService.evaluateBatchSubmissions({
        courseFiles: courseMaterials,
        papers
      });

      expect(gradeList.studentCount).toBe(5);
      expect(gradeList.students.length).toBe(5);

      // Verify student metadata extraction
      const expectedIds = ['2023001', '2023002', '2023003', '2023004', '2023005'];
      for (const id of expectedIds) {
        const student = gradeList.students.find(s => s.studentNumber === id);
        expect(student).toBeDefined();
      }

      // Verify CSV export
      const csv = batchService.exportGradeListToCsv(gradeList);
      expect(csv.charCodeAt(0)).toBe(0xFEFF);
      expect(csv).toContain('Öğrenci No;Ad Soyad;Soru 1;Soru 2;Soru 3;Toplam Puan');
      expect(csv).toContain('2023001;Ali Yilmaz');
      expect(csv).toContain('2023005;Fatma Celik');
    }, 45000);

    it('Scenario 2: Degraded Exam Paper Ingestion: Phone capture, rotated 90°, low contrast recovered and graded', async () => {
      expect(imageEnhancer, 'src/services/imageEnhancer.js must be implemented').not.toBeNull();

      const courseDoc = {
        fieldname: 'courseMaterials',
        originalname: 'biyoloji.txt',
        buffer: Buffer.from(
          'Fotosentez bitkilerde kloroplast organelinde gerçekleşir. Süreçte ışık enerjisi ile glikoz ve oksijen üretilir.',
          'utf8'
        )
      };

      // Raw upright image with explicit Soru and Cevap lines
      const uprightBuffer = await createExamPaperPng([
        'Soru 1 (100 Puan): Fotosentez nerede gerceklesir ve ne uretilir?',
        'Cevap: Fotosentez kloroplast organelinde gerceklesir ve glikoz oksijen uretilir.'
      ]);

      // Degrade image: 90° rotation, low brightness, low contrast
      const degradedBuffer = await sharp(uprightBuffer)
        .rotate(90)
        .modulate({ brightness: 0.6 })
        .linear(0.7, -(128 * 0.7) + 128)
        .png()
        .toBuffer();

      // Enhance image: rotate back 270° (or -90°), normalize and apply contrast
      const enhancementResult = await imageEnhancer.enhanceExamImage(degradedBuffer, {
        rotateAngle: 270,
        contrast: 1.4,
        brightness: 1.3,
        clahe: true,
        format: 'png'
      });

      expect(enhancementResult).toBeDefined();
      expect(enhancementResult.enhancedBuffer).toBeDefined();

      // Evaluate enhanced image
      const result = await evaluateExamSubmission({
        courseFiles: [courseDoc],
        frontImage: {
          fieldname: 'frontImage',
          originalname: 'enhanced_paper.png',
          buffer: enhancementResult.enhancedBuffer
        }
      });

      expect(result.questions.length).toBeGreaterThan(0);
      expect(result.totalAwardedPoints).toBeGreaterThan(0);
    }, 25000);

    it('Scenario 3: Persistent History & Restart Verification: Save to temp SQLite file, restart, verify 100% data fidelity', async () => {
      expect(historyStorage, 'src/services/historyStorage.js must be implemented').not.toBeNull();

      // Create an isolated temporary SQLite database file
      const tempDbPath = path.join(os.tmpdir(), `test_restart_${crypto.randomUUID()}.db`);
      tempDbFiles.push(tempDbPath);

      // 1. Session 1: Initialize database and save exam
      await historyStorage.initDatabase(tempDbPath);

      const originalGradeList = {
        examTitle: 'Algoritmalar ve Veri Yapıları',
        studentCount: 2,
        classAverage: 82.5,
        students: [
          {
            studentNumber: '1901001',
            studentName: 'Kemal Sunal',
            totalAwardedPoints: 85,
            totalMaxPoints: 100,
            questionResults: [
              { questionNumber: 1, awardedPoints: 40, maxPoints: 50, reasoning: 'Çok iyi' },
              { questionNumber: 2, awardedPoints: 45, maxPoints: 50, reasoning: 'Tam çözüm' }
            ]
          },
          {
            studentNumber: '1901002',
            studentName: 'Şener Şen',
            totalAwardedPoints: 80,
            totalMaxPoints: 100,
            questionResults: [
              { questionNumber: 1, awardedPoints: 40, maxPoints: 50, reasoning: 'İyi' },
              { questionNumber: 2, awardedPoints: 40, maxPoints: 50, reasoning: 'Küçük hata' }
            ]
          }
        ]
      };

      const savedExamId = await historyStorage.saveExamEvaluation({
        title: 'Algoritmalar ve Veri Yapıları',
        gradeList: originalGradeList
      });
      expect(savedExamId).toBeDefined();

      // 2. Simulate Application Restart: Re-initialize connection to the same disk file
      await historyStorage.initDatabase(tempDbPath);

      // Verify exam list
      const pastExams = await historyStorage.listPastExams();
      const targetExam = pastExams.find(e => String(e.id) === String(savedExamId));
      expect(targetExam).toBeDefined();
      expect(targetExam.title).toBe('Algoritmalar ve Veri Yapıları');
      expect(targetExam.studentCount).toBe(2);

      // Verify exam details
      const reloadedDetails = await historyStorage.getExamDetails(savedExamId);
      expect(reloadedDetails).toBeDefined();
      expect(reloadedDetails.students.length).toBe(2);

      const s1 = reloadedDetails.students.find(s => s.studentNumber === '1901001');
      expect(s1.studentName).toBe('Kemal Sunal');
      expect(s1.totalAwardedPoints).toBe(85);
      expect(s1.questionResults[1].reasoning).toBe('Tam çözüm');
    });

    it('Scenario 4: Pedagogical Analytics & Diagnostic Charts: Mixed mastery, Q2 concept deficiency flagged in SVG charts', async () => {
      expect(analyticsService, 'src/services/analyticsService.js must be implemented').not.toBeNull();
      expect(chartGenerator, 'src/services/chartGenerator.js must be implemented').not.toBeNull();

      // Class where Question 1 has high mastery, Question 2 has severe misconceptions
      const biologyExam = {
        examTitle: 'Biyoloji Genel Sınavı',
        studentCount: 6,
        students: [
          {
            studentNumber: 'B01',
            questionResults: [
              { questionNumber: 1, awardedPoints: 20, maxPoints: 20, missingConcepts: [] },
              { questionNumber: 2, awardedPoints: 0, maxPoints: 20, missingConcepts: ['Mitokondri', 'ATP Sentezi'] }
            ]
          },
          {
            studentNumber: 'B02',
            questionResults: [
              { questionNumber: 1, awardedPoints: 19, maxPoints: 20, missingConcepts: [] },
              { questionNumber: 2, awardedPoints: 5, maxPoints: 20, missingConcepts: ['Mitokondri'] }
            ]
          },
          {
            studentNumber: 'B03',
            questionResults: [
              { questionNumber: 1, awardedPoints: 20, maxPoints: 20, missingConcepts: [] },
              { questionNumber: 2, awardedPoints: 4, maxPoints: 20, missingConcepts: ['Mitokondri', 'Oksijenli Solunum'] }
            ]
          },
          {
            studentNumber: 'B04',
            questionResults: [
              { questionNumber: 1, awardedPoints: 18, maxPoints: 20, missingConcepts: [] },
              { questionNumber: 2, awardedPoints: 0, maxPoints: 20, missingConcepts: ['ATP Sentezi'] }
            ]
          },
          {
            studentNumber: 'B05',
            questionResults: [
              { questionNumber: 1, awardedPoints: 20, maxPoints: 20, missingConcepts: [] },
              { questionNumber: 2, awardedPoints: 5, maxPoints: 20, missingConcepts: ['Mitokondri'] }
            ]
          },
          {
            studentNumber: 'B06',
            questionResults: [
              { questionNumber: 1, awardedPoints: 20, maxPoints: 20, missingConcepts: [] },
              { questionNumber: 2, awardedPoints: 10, maxPoints: 20, missingConcepts: ['Mitokondri'] }
            ]
          }
        ]
      };

      const analysis = analyticsService.computeExamAnalytics(biologyExam);

      // Q1 success rate must be high (~97.5%)
      const q1 = analysis.questionStats.find(q => String(q.questionNumber) === '1');
      expect(q1.successRate).toBeGreaterThan(90);

      // Q2 success rate must be low (around 20%)
      const q2 = analysis.questionStats.find(q => String(q.questionNumber) === '2');
      expect(q2.successRate).toBeLessThan(35);

      // Mitokondri must be top missing concept with 5 occurrences
      expect(analysis.missingConcepts[0].concept || analysis.missingConcepts[0].name).toMatch(/Mitokondri/i);

      // SVG Question Success chart validation
      const successSvg = chartGenerator.generateQuestionSuccessChartSvg(analysis.questionStats);
      expect(successSvg).toContain('Soru 1');
      expect(successSvg).toContain('Soru 2');

      // SVG Missing Concepts chart validation
      const missingSvg = chartGenerator.generateMissingConceptsChartSvg(analysis.missingConcepts);
      expect(missingSvg).toContain('Mitokondri');
      expect(missingSvg).toContain('ATP Sentezi');
    });

    it('Scenario 5: Complete End-to-End Multimodal Lifecycle: All features combined + DOM 3-input invariant verified', async () => {
      // Step 1: Invariant check on public/index.html
      const htmlPath = path.join(__dirname, '..', 'public', 'index.html');
      expect(fs.existsSync(htmlPath)).toBe(true);

      const htmlContent = fs.readFileSync(htmlPath, 'utf8');
      const dom = new JSDOM(htmlContent);
      const document = dom.window.document;

      // Invariant: strictly 3 inputs, 0 textareas, 0 selects, 1 form
      const inputs = document.querySelectorAll('input');
      const textareas = document.querySelectorAll('textarea');
      const selects = document.querySelectorAll('select');
      const forms = document.querySelectorAll('form');

      expect(inputs.length).toBe(3);
      expect(textareas.length).toBe(0);
      expect(selects.length).toBe(0);
      expect(forms.length).toBe(1);

      // Step 2: Multi-step end-to-end evaluation flow
      expect(imageEnhancer, 'src/services/imageEnhancer.js must be implemented').not.toBeNull();
      expect(batchService, 'src/services/batchService.js must be implemented').not.toBeNull();
      expect(historyStorage, 'src/services/historyStorage.js must be implemented').not.toBeNull();
      expect(analyticsService, 'src/services/analyticsService.js must be implemented').not.toBeNull();
      expect(chartGenerator, 'src/services/chartGenerator.js must be implemented').not.toBeNull();

      if (typeof historyStorage.initDatabase === 'function') {
        await historyStorage.initDatabase(':memory:');
      }

      // 1. Course Notes
      const courseFiles = [
        {
          fieldname: 'courseMaterials',
          originalname: 'final_notes.docx',
          buffer: createMinimalDocxBuffer([
            'Sınav Konuları',
            'Soru 1: HTTP 200 durum kodu basarili istek anlamina gelir.',
            'Soru 2: REST mimarisi durumsuzdur (stateless).'
          ])
        }
      ];

      // 2. Student Papers
      const paper1 = await createExamPaperPng([
        'Ogrenci No: 2024001   Ad Soyad: Kerem Akturkoglu',
        'Soru 1: HTTP 200 basarilidir.',
        'Soru 2: REST mimarisi durumsuzdur.'
      ]);

      const rawPaper2 = await createExamPaperPng([
        'Ogrenci No: 2024002   Ad Soyad: Baris Yilmaz',
        'Soru 1: HTTP 200 OK dir.',
        'Soru 2: REST hakkinda fikrim yok.'
      ]);
      const paper2Rotated = await sharp(rawPaper2).rotate(90).png().toBuffer();

      // 3. Batch Evaluation with auto-enhancement
      const gradeList = await batchService.evaluateBatchSubmissions({
        courseFiles,
        papers: [
          { fileName: 'paper1.png', frontImageBuffer: paper1 },
          { fileName: 'paper2.png', frontImageBuffer: paper2Rotated }
        ],
        options: { autoEnhance: true }
      });

      expect(gradeList.studentCount).toBe(2);

      // 4. History Persistence
      const examId = await historyStorage.saveExamEvaluation({
        title: 'Web Teknolojileri Final',
        gradeList
      });
      expect(examId).toBeDefined();

      // 5. Analytics Calculation
      const analytics = analyticsService.computeExamAnalytics(gradeList);
      expect(analytics.questionStats.length).toBe(2);

      // 6. SVG Chart Generation
      const chartSvg = chartGenerator.generateQuestionSuccessChartSvg(analytics.questionStats);
      expect(chartSvg.startsWith('<svg')).toBe(true);

      // 7. CSV Export
      const csv = batchService.exportGradeListToCsv(gradeList);
      expect(csv.charCodeAt(0)).toBe(0xFEFF);

      // 8. History Reload
      const reloaded = await historyStorage.getExamDetails(examId);
      expect(reloaded).toBeDefined();
      expect(reloaded.students.length).toBe(2);
    }, 45000);

  });

});

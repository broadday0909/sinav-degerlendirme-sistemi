import { describe, it, expect, afterAll } from 'vitest';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const request = require('supertest');
const sharp = require('sharp');
const { JSDOM } = require('jsdom');

const app = require('../src/app');
const historyStorage = require('../src/services/historyStorage');
const analyticsService = require('../src/services/analyticsService');
const batchService = require('../src/services/batchService');
const imageEnhancer = require('../src/services/imageEnhancer');
const { terminateOcrWorker } = require('../src/services/visionExtractor');
const JSZip = require('jszip');

const tempDbFiles = [];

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

afterAll(async () => {
  await terminateOcrWorker();
  historyStorage.closeDatabase();
  for (const f of tempDbFiles) {
    try {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    } catch (_) {}
  }
});

describe('M5 UI Integration & Full-Stack Pipeline (tests/uiIntegration.test.js)', () => {
  it('1. JSDOM: Tüm mod sekmeleri (Tekli, Toplu, Geçmiş, Analiz) arasında geçişte 3-input kısıtı korunur', async () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

    const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost:3000/' });
    const { window } = dom;
    const { document } = window;

    window.fetch = async (url) => {
      if (String(url).startsWith('/api/history')) {
        return {
          ok: true,
          json: async () => [
            {
              id: 'exam-1',
              title: 'Veri Yapıları Vize',
              createdAt: '2026-05-01T10:00:00.000Z',
              studentCount: 2,
              classAverage: 75,
              maxScore: 90,
              minScore: 60
            }
          ]
        };
      }
      if (String(url).startsWith('/api/analysis/')) {
        return {
          ok: true,
          json: async () => ({
            examId: 'exam-1',
            examTitle: 'Veri Yapıları Vize',
            studentCount: 2,
            classAverage: 75,
            classAveragePercentage: 75,
            maxPossibleScore: 100,
            minStudentScore: 60,
            maxStudentScore: 90,
            summaryText: 'Test analiz özeti',
            questionStats: [
              { questionNumber: 1, averageScore: 35, maxPoints: 50, successRate: 70, minScore: 20, maxScore: 50 }
            ],
            missingConcepts: [{ concept: 'AVL Rotasyonu', count: 2 }],
            gradeDistribution: [
              { label: '0-49', count: 0 },
              { label: '50-69', count: 1 },
              { label: '70-84', count: 0 },
              { label: '85-100', count: 1 }
            ],
            charts: {
              questionSuccessSvg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect x="0" y="0" width="10" height="10"/></svg>',
              missingConceptsSvg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect x="0" y="0" width="20" height="10"/></svg>'
            }
          })
        };
      }
      return { ok: true, json: async () => ({}) };
    };

    window.eval(appJs);

    // Başlangıç (Tekli)
    expect(document.querySelectorAll('input').length).toBe(3);
    expect(document.querySelectorAll('textarea').length).toBe(0);
    expect(document.querySelectorAll('select').length).toBe(0);
    expect(document.querySelectorAll('form').length).toBe(1);

    // Toplu Moda geç
    document.getElementById('tab-batch-btn').click();
    expect(document.getElementById('front-image-input').hasAttribute('multiple')).toBe(true);
    expect(document.getElementById('batch-options-container').hidden).toBe(false);
    expect(document.getElementById('single-back-container').hidden).toBe(true);

    // Geçmiş Moduna geç
    document.getElementById('tab-history-btn').click();
    await new Promise((r) => setTimeout(r, 30));
    expect(document.getElementById('history-section').hidden).toBe(false);
    expect(document.querySelectorAll('#history-table-body tr').length).toBe(1);

    // Analiz Moduna geç
    document.getElementById('tab-analytics-btn').click();
    await new Promise((r) => setTimeout(r, 30));
    expect(document.getElementById('analytics-section').hidden).toBe(false);
    expect(document.getElementById('question-success-svg-container').querySelector('svg')).not.toBeNull();
    expect(document.getElementById('missing-concepts-svg-container').querySelector('svg')).not.toBeNull();
    expect(document.querySelectorAll('#analytics-question-tbody tr').length).toBe(1);

    // Tekrar Tekli Moda dön
    document.getElementById('tab-single-btn').click();
    expect(document.getElementById('front-image-input').hasAttribute('multiple')).toBe(false);
    expect(document.getElementById('single-back-container').hidden).toBe(false);

    // DOM Invariant hala birebir korunuyor
    expect(document.querySelectorAll('input').length).toBe(3);
    expect(document.querySelectorAll('textarea').length).toBe(0);
    expect(document.querySelectorAll('select').length).toBe(0);
    expect(document.querySelectorAll('form').length).toBe(1);
  });

  it('2. JSDOM: Görüntü iyileştirme stüdyosu kontrolleri önizleme endpointine doğru parametreleri gönderir', async () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

    const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost:3000/' });
    const { window } = dom;
    const { document } = window;

    let capturedUrl = null;
    let capturedBody = null;
    window.fetch = async (url, init) => {
      capturedUrl = url;
      capturedBody = init && init.body;
      return {
        ok: true,
        json: async () => ({
          success: true,
          previewUrl: 'data:image/jpeg;base64,ZmFrZQ==',
          metadata: { width: 400, height: 300, appliedOperations: ['rotate(90°)', 'clahe(3x3, slope:3)'] }
        })
      };
    };

    window.eval(appJs);

    const frontInput = document.getElementById('front-image-input');
    Object.defineProperty(frontInput, 'files', {
      value: [new window.File(['img'], 'on.png', { type: 'image/png' })]
    });
    frontInput.dispatchEvent(new window.Event('change'));

    expect(document.getElementById('front-preview-box').hidden).toBe(false);

    document.getElementById('front-enhance-toggle-btn').click();
    expect(document.getElementById('front-enhance-panel').hidden).toBe(false);

    // +90° döndür, CLAHE aç, parlaklık artır
    document.querySelector('[data-side="front"][data-action="rot-right"]').click();
    document.getElementById('front-clahe-btn').click();
    document.querySelector('[data-side="front"][data-action="bright-up"]').click();

    expect(document.getElementById('front-angle-val').textContent).toBe('90°');
    expect(document.getElementById('front-brightness-val').textContent).toBe('1.1');

    document.getElementById('front-preview-enhance-btn').click();
    await new Promise((r) => setTimeout(r, 30));

    expect(capturedUrl).toBe('/api/image/enhance?preview=true');
    expect(capturedBody).toBeTruthy();
    const parsedOpts = JSON.parse(capturedBody.get('options'));
    expect(parsedOpts.rotateAngle).toBe(90);
    expect(parsedOpts.clahe).toBe(true);
    expect(parsedOpts.brightness).toBe(1.1);
    expect(document.getElementById('front-preview-img').src).toContain('data:image/jpeg;base64');
    expect(document.getElementById('front-enhance-status').textContent).toContain('rotate(90°)');

    // Sıfırla butonu
    document.getElementById('front-reset-enhance-btn').click();
    expect(document.getElementById('front-angle-val').textContent).toBe('0°');
    expect(document.getElementById('front-brightness-val').textContent).toBe('1.0');
  });

  it('3. JSDOM: Toplu Değerlendirme modu Sınıf Not Listesini ve öğrenci detay çekmecesini render eder', async () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

    const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost:3000/' });
    const { window } = dom;
    const { document } = window;

    let capturedUrl = null;
    let capturedForm = null;
    window.fetch = async (url, init) => {
      capturedUrl = url;
      capturedForm = init && init.body;
      return {
        ok: true,
        json: async () => ({
          id: 'batch-123',
          examId: 'batch-123',
          examTitle: 'Algoritmalar Vize',
          studentCount: 2,
          classAverage: 75,
          maxScore: 90,
          minScore: 60,
          students: [
            {
              studentNumber: '2024001',
              studentName: 'Ali Yılmaz',
              totalAwardedPoints: 90,
              totalMaxPoints: 100,
              questionResults: [
                { questionNumber: 1, awardedPoints: 90, maxPoints: 100, reasoning: 'Tam', missingConcepts: [] }
              ]
            },
            {
              studentNumber: '2024002',
              studentName: 'Ayşe Demir',
              totalAwardedPoints: 60,
              totalMaxPoints: 100,
              questionResults: [
                { questionNumber: 1, awardedPoints: 60, maxPoints: 100, reasoning: 'Kısmi', missingConcepts: ['karmaşıklık'] }
              ]
            }
          ]
        })
      };
    };

    window.eval(appJs);
    document.getElementById('tab-batch-btn').click();

    const courseInput = document.getElementById('course-materials-input');
    const frontInput = document.getElementById('front-image-input');
    Object.defineProperty(courseInput, 'files', {
      value: [new window.File(['notlar'], 'ders.txt', { type: 'text/plain' })]
    });
    Object.defineProperty(frontInput, 'files', {
      value: [
        new window.File(['img1'], 'p1.png', { type: 'image/png' }),
        new window.File(['img2'], 'p2.png', { type: 'image/png' })
      ]
    });
    courseInput.dispatchEvent(new window.Event('change'));
    frontInput.dispatchEvent(new window.Event('change'));

    document.getElementById('evaluation-form').dispatchEvent(new window.Event('submit', { cancelable: true }));

    await new Promise((r) => setTimeout(r, 40));

    expect(capturedUrl).toBe('/api/evaluate/batch');
    expect(document.getElementById('batch-results-section').hidden).toBe(false);
    expect(document.getElementById('batch-class-avg').textContent).toBe('75');
    expect(document.querySelectorAll('#batch-grade-tbody tr').length).toBe(2);

    // İkinci öğrencinin detay çekmecesini aç
    document.querySelectorAll('#batch-grade-tbody [data-student-idx]')[1].click();
    expect(document.getElementById('batch-student-detail').hidden).toBe(false);
    expect(document.getElementById('batch-student-detail-body').textContent).toContain('karmaşıklık');
  });

  it('4. Real RAG -> Analytics: Kısmi cevaplardan missingConcepts otomatik çıkarılır ve analiz raporuna yansır', async () => {
    const courseFiles = [
      {
        fieldname: 'courseMaterials',
        originalname: 'biyoloji.txt',
        buffer: Buffer.from(
          'Soru 1: Fotosentez bitkilerde kloroplast organelinde gerçekleşir ve ışık enerjisi ile glikoz ve oksijen üretilir.',
          'utf8'
        )
      }
    ];
    const p1 = await createExamPaperPng([
      'Ogrenci No: 2024101  Ad Soyad: Tam Ogrenci',
      'Soru 1: Fotosentez bitkilerde kloroplast organelinde isik enerjisi ile glikoz ve oksijen uretilir.'
    ]);
    const p2 = await createExamPaperPng([
      'Ogrenci No: 2024102  Ad Soyad: Eksik Ogrenci',
      'Soru 1: Fotosentez bitkilerde yapilir.'
    ]);

    const gradeList = await batchService.evaluateBatchSubmissions({
      courseFiles,
      papers: [
        { fileName: 'p1.png', frontImageBuffer: p1 },
        { fileName: 'p2.png', frontImageBuffer: p2 }
      ]
    });

    const analytics = analyticsService.computeExamAnalytics(gradeList);
    expect(analytics.studentCount).toBe(2);
    expect(analytics.missingConcepts.length).toBeGreaterThan(0);
    const missingNames = analytics.missingConcepts.map((m) => m.concept).join(' ');
    expect(missingNames).toMatch(/kloroplast|glikoz|oksijen/i);
  }, 25000);

  it('5. Full HTTP Lifecycle: POST /api/evaluate/batch -> GET /api/history -> GET /api/analysis/:id -> GET /api/history/:id/csv -> DELETE /api/history/:id', async () => {
    const tempDbPath = path.join(os.tmpdir(), `ui_e2e_${crypto.randomUUID()}.db`);
    tempDbFiles.push(tempDbPath);
    await historyStorage.initDatabase(tempDbPath);

    const courseTxt = Buffer.from('Soru 1: HTTP 200 kodu başarılı yanıtı ifade eder.', 'utf8');
    const paperPng = await createExamPaperPng([
      'Ogrenci No: 2025001  Ad Soyad: Deniz Arslan',
      'Soru 1: HTTP 200 basarili yanit kodudur.'
    ]);

    const batchRes = await request(app)
      .post('/api/evaluate/batch')
      .field('title', 'Ağ Programlama Quiz')
      .attach('courseMaterials', courseTxt, 'ag_notlari.txt')
      .attach('papers', paperPng, 'deniz.png');

    expect(batchRes.status).toBe(200);
    expect(batchRes.body.examId).toBeDefined();
    const examId = batchRes.body.examId;

    const histRes = await request(app).get('/api/history');
    expect(histRes.status).toBe(200);
    expect(histRes.body.some((e) => e.id === examId)).toBe(true);

    const analysisRes = await request(app).get(`/api/analysis/${examId}`);
    expect(analysisRes.status).toBe(200);
    expect(analysisRes.body.charts.questionSuccessSvg).toContain('<svg');
    expect(analysisRes.body.charts.missingConceptsSvg).toContain('<svg');

    const csvRes = await request(app).get(`/api/history/${examId}/csv`);
    expect(csvRes.status).toBe(200);
    expect(csvRes.text).toContain('2025001;Deniz Arslan');

    const delRes = await request(app).delete(`/api/history/${examId}`);
    expect(delRes.status).toBe(200);

    const afterDelAnalysis = await request(app).get(`/api/analysis/${examId}`);
    expect(afterDelAnalysis.status).toBe(404);
  }, 25000);

  it('6. Percent Crop Presets: works when naturalWidth===0 in JSDOM and crops real images after arbitrary rotation', async () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

    const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost:3000/' });
    const { window } = dom;
    const { document } = window;

    let capturedCropPayload = null;
    window.fetch = async (url, init) => {
      if (String(url).includes('/api/image/enhance')) {
        const optsRaw = init.body.get('options');
        const parsedOpts = optsRaw ? JSON.parse(optsRaw) : {};
        capturedCropPayload =
          init.body.get('crop') ||
          (parsedOpts && parsedOpts.crop ? JSON.stringify(parsedOpts.crop) : null);
        return {
          ok: true,
          json: async () => ({
            success: true,
            previewUrl: 'data:image/jpeg;base64,ZmFrZQ==',
            metadata: { width: 400, height: 200, appliedOperations: ['rotate(5°)', 'crop'] }
          })
        };
      }
      return { ok: true, json: async () => ({}) };
    };

    window.eval(appJs);

    const frontInput = document.getElementById('front-image-input');
    Object.defineProperty(frontInput, 'files', {
      value: [new window.File(['img'], 'on.png', { type: 'image/png' })],
      configurable: true
    });
    frontInput.dispatchEvent(new window.Event('change'));

    // JSDOM sets naturalWidth === 0; percent crop preset must still be sent
    document.querySelector('[data-side="front"][data-crop="top50"]').click();
    document.querySelector('[data-side="front"][data-action="rot-p5"]').click();
    document.getElementById('front-preview-enhance-btn').click();
    await new Promise((r) => setTimeout(r, 20));

    expect(capturedCropPayload).toBeTruthy();
    const parsedCrop = JSON.parse(capturedCropPayload);
    expect(parsedCrop).toEqual({ unit: 'percent', left: 0, top: 0, width: 100, height: 50 });

    // Backend sharp crop with percent unit + arbitrary 5° rotation must succeed without boundary error
    const imgBuf = await createExamPaperPng(['Soru 1: Kırpma Testi', 'Cevap: Deneme']);
    const enhanced = await imageEnhancer.enhanceExamImage(imgBuf, {
      rotateAngle: 5,
      crop: parsedCrop
    });
    expect(enhanced.metadata.width).toBeGreaterThan(900);
    expect(enhanced.metadata.height).toBeGreaterThan(100);
    expect(enhanced.metadata.appliedOperations.some((op) => op.startsWith('crop('))).toBe(true);
  });

  it('7. Batch Multi-ZIP & Sequential Numbered Files: evaluates all uploaded ZIP archives and separates _1/_2/_3 students', async () => {
    await historyStorage.initDatabase(':memory:');

    const p1 = await createExamPaperPng(['Ogrenci No: 301  Ad Soyad: Ali Ak', 'Soru 1: TCP baglanti kurar.']);
    const p2 = await createExamPaperPng(['Ogrenci No: 302  Ad Soyad: Veli Gok', 'Soru 1: TCP baglanti kurar.']);
    const p3 = await createExamPaperPng(['Ogrenci No: 303  Ad Soyad: Ayse Yil', 'Soru 1: TCP baglanti kurar.']);

    const zipA = new JSZip();
    zipA.file('student_1.png', p1);
    zipA.file('student_2.png', p2);
    zipA.file('student_3.png', p3);
    const zipABuf = await zipA.generateAsync({ type: 'nodebuffer' });

    const unpacked = await batchService.unpackZipArchive(zipABuf);
    expect(unpacked.length).toBe(3);

    const zip1 = new JSZip();
    zip1.file('301_Ali.png', p1);
    const zip1Buf = await zip1.generateAsync({ type: 'nodebuffer' });

    const zip2 = new JSZip();
    zip2.file('302_Veli.png', p2);
    const zip2Buf = await zip2.generateAsync({ type: 'nodebuffer' });

    const courseTxt = Buffer.from('Soru 1: TCP protokolü güvenilir bağlantı kurar.', 'utf8');
    const res = await request(app)
      .post('/api/evaluate/batch')
      .field('title', 'Çoklu ZIP Testi')
      .attach('courseMaterials', courseTxt, 'ag.txt')
      .attach('zip', zip1Buf, 'sinif_a.zip')
      .attach('zip', zip2Buf, 'sinif_b.zip');

    expect(res.status).toBe(200);
    expect(res.body.studentCount).toBe(2);
    const numbers = res.body.students.map((s) => s.studentNumber).sort();
    expect(numbers).toEqual(['301', '302']);
  }, 45000);

  it('8. Back-page Orientation Recovery & Top-level Normalize/Trim: recovers 90deg rotated backImage via /api/evaluate', async () => {
    const courseTxt = Buffer.from(
      '1. Soru: RAM nedir? (50 Puan)\nCevap: Geçici çalışma belleğidir.\n2. Soru: CPU nedir? (50 Puan)\nCevap: Merkezi işlem birimidir.',
      'utf8'
    );
    const frontPng = await createExamPaperPng([
      '1. Soru: RAM nedir? (50 Puan)',
      'Cevap: Gecici calisma bellegidir.'
    ]);
    const backUpright = await createExamPaperPng([
      '2. Soru: CPU nedir? (50 Puan)',
      'Cevap: Merkezi islem birimidir.'
    ]);
    const backRotated = await sharp(backUpright).rotate(90).png().toBuffer();

    const res = await request(app)
      .post('/api/evaluate')
      .field('autoEnhance', 'true')
      .attach('courseMaterials', courseTxt, 'donanim.txt')
      .attach('frontImage', frontPng, 'front.png')
      .attach('backImage', backRotated, 'back_rotated.png');

    expect(res.status).toBe(200);
    expect(res.body.questions.length).toBe(2);
    expect(res.body.questions[1].pageSide).toBe('Arka Yüz');
    expect(res.body.questions[1].awardedPoints).toBeGreaterThan(0);
  }, 45000);

  it('9. History String QuestionNumber & UI Error Visibility / Cross-Mode Isolation / Analytics Pill Sync', async () => {
    await historyStorage.initDatabase(':memory:');
    const savedId = await historyStorage.saveExamEvaluation({
      title: 'String QNum Test',
      courseMaterials: ['test.txt'],
      gradeList: {
        studentCount: 1,
        students: [
          {
            studentNumber: '9001',
            studentName: 'Test Öğrenci',
            awardedPoints: 80,
            maxPoints: 100,
            questionResults: [
              { questionNumber: '2', awardedPoints: 40, maxPoints: 50 },
              { questionNumber: '5', awardedPoints: 40, maxPoints: 50 }
            ]
          }
        ]
      }
    });
    const details = await historyStorage.getExamDetails(savedId);
    expect(details.students[0].questionResults.map((q) => q.questionNumber)).toEqual([2, 5]);

    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
    const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost:3000/' });
    const { window } = dom;
    const { document } = window;

    let batchFetchCalled = false;
    window.fetch = async (url) => {
      if (url === '/api/history') {
        return {
          ok: true,
          json: async () => [{ id: savedId, title: 'String QNum Test', studentCount: 1, classAverage: 80, maxScore: 80, minScore: 80 }]
        };
      }
      if (url === `/api/analysis/${savedId}`) {
        return {
          ok: true,
          json: async () => ({
            examTitle: 'String QNum Test',
            studentCount: 1,
            averagePercentage: 80,
            classAverage: 80,
            minScore: 80,
            maxScore: 80,
            summaryText: 'Özet',
            gradeDistribution: { '75-100': 1 },
            questionStats: [{ questionNumber: 2, averageScore: 40, maxPoints: 50, successRate: 80, minScore: 40, maxScore: 40 }],
            charts: {
              questionSuccessSvg: '<svg viewBox="0 0 100 50"><rect width="50" height="20"/></svg>',
              missingConceptsSvg: '<svg viewBox="0 0 100 50"><rect width="10" height="10"/></svg>'
            }
          })
        };
      }
      if (url === '/api/evaluate/batch') {
        batchFetchCalled = true;
      }
      return { ok: false, json: async () => ({ error: 'Hata oluştu' }) };
    };

    window.eval(appJs);

    // 1. Cross-mode isolation: upload single frontImage, switch to batch, submit without adding batch files
    const courseInput = document.getElementById('course-materials-input');
    const frontInput = document.getElementById('front-image-input');
    Object.defineProperty(courseInput, 'files', {
      value: [new window.File(['ders'], 'ders.txt', { type: 'text/plain' })],
      configurable: true
    });
    courseInput.dispatchEvent(new window.Event('change'));
    Object.defineProperty(frontInput, 'files', {
      value: [new window.File(['img'], 'single_front.png', { type: 'image/png' })],
      configurable: true
    });
    frontInput.dispatchEvent(new window.Event('change'));

    document.getElementById('tab-batch-btn').click();
    document.getElementById('evaluation-form').dispatchEvent(new window.Event('submit', { cancelable: true }));
    await new Promise((r) => setTimeout(r, 20));
    expect(batchFetchCalled).toBe(false);
    expect(document.getElementById('error-banner').hidden).toBe(false);

    // 2. #error-banner is outside #evaluation-form so errors remain visible in History/Analytics modes
    const errorBanner = document.getElementById('error-banner');
    expect(document.getElementById('evaluation-form').contains(errorBanner)).toBe(false);

    // 3. Analytics tab highlights active pill accurately without race
    document.getElementById('tab-analytics-btn').click();
    await new Promise((r) => setTimeout(r, 30));
    const pill = document.querySelector(`.exam-pill-btn[data-exam-id="${savedId}"]`);
    expect(pill).not.toBeNull();
    expect(pill.classList.contains('is-active')).toBe(true);
    expect(document.getElementById('analytics-content').hidden).toBe(false);
  });

  it('10. Edge Cases: empty analytics cleanup after deleting last exam, single-history button re-enable on delete, collapse enhance panel on clear, and safe POST /api/evaluate without multipart body', async () => {
    // Backend: POST /api/evaluate with non-multipart/non-JSON body should return clean validation error, not TypeError
    const emptyBodyRes = await request(app)
      .post('/api/evaluate')
      .set('Content-Type', 'text/plain')
      .send('raw-body');
    expect(emptyBodyRes.status).toBe(400);
    expect(emptyBodyRes.body.error).toMatch(/ders kaynağı/i);

    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
    const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost:3000/' });
    const { window } = dom;
    const { document } = window;

    let savedExams = [];
    window.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u === '/api/evaluate') {
        return {
          ok: true,
          json: async () => ({
            summary: 'Özet',
            totalAwardedPoints: 80,
            totalMaxPoints: 100,
            courseMaterials: [{ fileName: 'ders.txt', fileType: 'TXT' }],
            scannedPages: [{ pageSide: 'Ön Yüz', fileName: 'on.png' }],
            questions: [
              {
                questionNumber: 1,
                pageSide: 'Ön Yüz',
                questionText: 'Soru 1?',
                maxPoints: 100,
                studentAnswer: 'Cevap',
                awardedPoints: 80,
                sourceReference: 'ders.txt',
                evaluationReasoning: 'İyi'
              }
            ]
          })
        };
      }
      if (u === '/api/history' && init.method === 'POST') {
        const id = 'single-saved-1';
        savedExams = [{ id, title: 'ders', studentCount: 1, classAverage: 80, maxScore: 80, minScore: 80 }];
        return { ok: true, json: async () => ({ success: true, examId: id }) };
      }
      if (u === '/api/history' && (!init.method || init.method === 'GET')) {
        return { ok: true, json: async () => savedExams };
      }
      if (u === '/api/analysis/single-saved-1') {
        return {
          ok: true,
          json: async () => ({
            examTitle: 'ders',
            studentCount: 1,
            classAverage: 80,
            classAveragePercentage: 80,
            maxPossibleScore: 100,
            minStudentScore: 80,
            maxStudentScore: 80,
            summaryText: 'Özet',
            questionStats: [{ questionNumber: 1, averageScore: 80, maxPoints: 100, successRate: 80, minScore: 80, maxScore: 80 }],
            gradeDistribution: [{ label: '70-84', count: 1 }],
            charts: {
              questionSuccessSvg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><rect width="20" height="20"/></svg>',
              missingConceptsSvg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><rect width="10" height="10"/></svg>'
            }
          })
        };
      }
      if (u === '/api/history/single-saved-1' && init.method === 'DELETE') {
        savedExams = [];
        return { ok: true, json: async () => ({ success: true }) };
      }
      return { ok: true, json: async () => ({}) };
    };

    window.eval(appJs);

    const courseInput = document.getElementById('course-materials-input');
    const frontInput = document.getElementById('front-image-input');
    Object.defineProperty(courseInput, 'files', {
      value: [new window.File(['ders'], 'ders.txt', { type: 'text/plain' })],
      configurable: true
    });
    courseInput.dispatchEvent(new window.Event('change'));
    Object.defineProperty(frontInput, 'files', {
      value: [new window.File(['img'], 'on.png', { type: 'image/png' })],
      configurable: true
    });
    frontInput.dispatchEvent(new window.Event('change'));

    // Open enhance panel, then clear front image -> panel should collapse
    document.getElementById('front-enhance-toggle-btn').click();
    expect(document.getElementById('front-enhance-panel').hidden).toBe(false);
    document.getElementById('clear-front-btn').click();
    expect(document.getElementById('front-enhance-panel').hidden).toBe(true);

    // Re-attach front image, evaluate single paper, save to history
    Object.defineProperty(frontInput, 'files', {
      value: [new window.File(['img'], 'on.png', { type: 'image/png' })],
      configurable: true
    });
    frontInput.dispatchEvent(new window.Event('change'));
    document.getElementById('evaluation-form').dispatchEvent(new window.Event('submit', { cancelable: true }));
    await new Promise((r) => setTimeout(r, 25));

    const saveBtn = document.getElementById('save-single-history-btn');
    saveBtn.click();
    await new Promise((r) => setTimeout(r, 25));
    expect(saveBtn.disabled).toBe(true);
    expect(saveBtn.textContent).toBe('Kaydedildi ✓');

    // View Analytics (non-empty) -> download buttons visible
    document.getElementById('tab-analytics-btn').click();
    await new Promise((r) => setTimeout(r, 25));
    expect(document.getElementById('analytics-content').hidden).toBe(false);
    expect(document.getElementById('download-success-svg-btn').hidden).toBe(false);
    expect(document.getElementById('download-concepts-svg-btn').hidden).toBe(false);

    // Go to History and delete the exam (2 clicks for confirmation)
    document.getElementById('tab-history-btn').click();
    await new Promise((r) => setTimeout(r, 25));
    const delBtn = document.querySelector('[data-hist-del="single-saved-1"]');
    delBtn.click();
    delBtn.click();
    await new Promise((r) => setTimeout(r, 30));

    // Save button in Single mode must be re-enabled after deleting that record
    expect(saveBtn.disabled).toBe(false);
    expect(saveBtn.textContent).toBe('Geçmişe Kaydet');

    // Switching to Analytics after deleting last exam resets title, hides download buttons & content
    document.getElementById('tab-analytics-btn').click();
    await new Promise((r) => setTimeout(r, 25));
    expect(document.getElementById('analytics-content').hidden).toBe(true);
    expect(document.getElementById('download-success-svg-btn').hidden).toBe(true);
    expect(document.getElementById('download-concepts-svg-btn').hidden).toBe(true);
    expect(document.getElementById('analytics-title').textContent).toBe('Soru Bazlı Analiz ve Başarı Grafikleri');
  });

  it('11. Hybrid Evaluation Mode: handles missing/unverified/partial-outside sources with needsReview & preserves UI invariants', async () => {
    const ragEngine = require('../src/services/ragEngine');
    const ragIndex = ragEngine.buildRagIndex([
      {
        fileName: 'ag_notlari.txt',
        text: 'TCP baglanti tabanli guvenilir iletim saglar. Uc yollu el sikisma ile oturum baslatir ve paket sirasini garanti eder.'
      }
    ]);

    // Case 1: Topic missing in sources -> strict=0, hybrid>0 with needsReview
    const strictMissing = ragEngine.evaluateQuestionWithStrictRag({
      questionNumber: 1,
      questionText: 'Kuantum dolaniklik prensibini aciklayiniz?',
      maxPoints: 20,
      studentAnswer: 'Iki parcacik arasindaki durumlar mesafeden bagimsiz olarak birbirine baglidir ve olcum aninda eslesir.',
      ragIndex,
      evaluationMode: 'strict'
    });
    expect(strictMissing.awardedPoints).toBe(0);
    expect(strictMissing.needsReview).toBe(false);

    const hybridMissing = ragEngine.evaluateQuestionWithStrictRag({
      questionNumber: 1,
      questionText: 'Kuantum dolaniklik prensibini aciklayiniz?',
      maxPoints: 20,
      studentAnswer: 'Iki parcacik arasindaki durumlar mesafeden bagimsiz olarak birbirine baglidir ve olcum aninda eslesir.',
      ragIndex,
      evaluationMode: 'hybrid'
    });
    expect(hybridMissing.awardedPoints).toBeGreaterThan(0);
    expect(hybridMissing.needsReview).toBe(true);
    expect(hybridMissing.sourceStatus).toBe('missing_in_sources');

    // Blank answer in hybrid mode still gets 0
    const hybridBlank = ragEngine.evaluateQuestionWithStrictRag({
      questionNumber: 1,
      questionText: 'Kuantum dolaniklik prensibini aciklayiniz?',
      maxPoints: 20,
      studentAnswer: '',
      ragIndex,
      evaluationMode: 'hybrid'
    });
    expect(hybridBlank.awardedPoints).toBe(0);

    // Case 2: Topic in sources, completely different wording -> strict=0, hybrid>0 with needsReview
    const hybridUnverified = ragEngine.evaluateQuestionWithStrictRag({
      questionNumber: 2,
      questionText: 'TCP nedir?',
      maxPoints: 20,
      studentAnswer: 'Ag dugumleri arasinda karsilikli teyit mekanizmasiyla bilgi aktarimini koordine eden haberlesme kuralidir.',
      ragIndex,
      evaluationMode: 'hybrid'
    });
    expect(hybridUnverified.awardedPoints).toBeGreaterThan(0);
    expect(hybridUnverified.needsReview).toBe(true);
    expect(hybridUnverified.sourceStatus).toBe('unverified_in_sources');

    // Contradiction in hybrid mode is still penalized
    const hybridContradiction = ragEngine.evaluateQuestionWithStrictRag({
      questionNumber: 2,
      questionText: 'TCP nedir?',
      maxPoints: 20,
      studentAnswer: 'TCP guvenilir iletim saglamaz ve baglanti baslatmaz.',
      ragIndex,
      evaluationMode: 'hybrid'
    });
    expect(hybridContradiction.awardedPoints).toBeLessThanOrEqual(4);

    // Case 3: Partial source match + external terms -> hybrid adds bounded bonus
    const strictPartial = ragEngine.evaluateQuestionWithStrictRag({
      questionNumber: 3,
      questionText: 'TCP nasil calisir?',
      maxPoints: 20,
      studentAnswer: 'TCP baglanti kurar ayrica akis kontrolu ve tikaniklik yonetimi mekanizmalarini kullanir.',
      ragIndex,
      evaluationMode: 'strict'
    });
    const hybridPartial = ragEngine.evaluateQuestionWithStrictRag({
      questionNumber: 3,
      questionText: 'TCP nasil calisir?',
      maxPoints: 20,
      studentAnswer: 'TCP baglanti kurar ayrica akis kontrolu ve tikaniklik yonetimi mekanizmalarini kullanir.',
      ragIndex,
      evaluationMode: 'hybrid'
    });
    expect(hybridPartial.awardedPoints).toBeGreaterThanOrEqual(strictPartial.awardedPoints);
    expect(hybridPartial.needsReview).toBe(true);
    expect(hybridPartial.sourceStatus).toBe('partial_outside_sources');

    // HTTP POST /api/evaluate with evaluationMode=hybrid
    const outOfSourcePng = await createExamPaperPng([
      'Soru 1 (20 Puan): Blokzincir konsensus mekanizmasi nedir?',
      'Cevap: Dagitik defter aginda dugumlerin islem gecmisi uzerinde anlasmasini saglar.'
    ]);
    const res = await request(app)
      .post('/api/evaluate')
      .field('evaluationMode', 'hybrid')
      .attach('courseMaterials', Buffer.from('TCP baglanti tabanli protokoldur.', 'utf8'), 'ag.txt')
      .attach('frontImage', outOfSourcePng, 'sinav.png');
    expect(res.status).toBe(200);
    expect(res.body.evaluationMode).toBe('hybrid');
    expect(res.body.needsReviewCount).toBeGreaterThanOrEqual(1);
    expect(res.body.totalAwardedPoints).toBeGreaterThan(0);

    // JSDOM UI: toggle to hybrid, submit, render review badge, verify DOM invariant
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
    const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost:3000/' });
    const { window } = dom;
    const { document } = window;

    expect(document.querySelectorAll('input').length).toBe(3);
    expect(document.querySelectorAll('textarea').length).toBe(0);
    expect(document.querySelectorAll('select').length).toBe(0);

    let capturedEvalMode = null;
    window.fetch = async (url, init) => {
      if (String(url).includes('/api/evaluate')) {
        capturedEvalMode = init.body.get('evaluationMode');
        return {
          ok: true,
          json: async () => ({
            evaluationMode: 'hybrid',
            needsReviewCount: 1,
            summary: 'Hibrit Mod değerlendirmesi tamamlandı.',
            totalAwardedPoints: 12,
            totalMaxPoints: 20,
            courseMaterials: [{ fileName: 'ag.txt', fileType: 'TXT', sizeBytes: 100 }],
            scannedPages: [{ pageSide: 'Ön Yüz', fileName: 'on.png', hasText: true }],
            questions: [
              {
                questionNumber: 1,
                pageSide: 'Ön Yüz',
                questionText: 'Blokzincir nedir?',
                maxPoints: 20,
                maxPointsLabel: '20 Puan',
                studentAnswer: 'Dağıtık defter yapısıdır.',
                awardedPoints: 12,
                needsReview: true,
                sourceStatus: 'missing_in_sources',
                sourceReference: 'Ders kaynağında bulunamadı — Hibrit Mod',
                evaluationReasoning: 'Geçici öneri puanı verildi.'
              }
            ]
          })
        };
      }
      return { ok: true, json: async () => ({}) };
    };

    window.eval(appJs);
    document.getElementById('eval-mode-hybrid-btn').click();
    expect(document.getElementById('eval-mode-hybrid-btn').getAttribute('aria-pressed')).toBe('true');

    const courseInput = document.getElementById('course-materials-input');
    const frontInput = document.getElementById('front-image-input');
    Object.defineProperty(courseInput, 'files', {
      value: [new window.File(['kaynak'], 'ag.txt', { type: 'text/plain' })],
      configurable: true
    });
    courseInput.dispatchEvent(new window.Event('change'));
    Object.defineProperty(frontInput, 'files', {
      value: [new window.File(['img'], 'on.png', { type: 'image/png' })],
      configurable: true
    });
    frontInput.dispatchEvent(new window.Event('change'));

    document.getElementById('evaluation-form').dispatchEvent(new window.Event('submit', { cancelable: true }));
    await new Promise((r) => setTimeout(r, 25));

    expect(capturedEvalMode).toBe('hybrid');
    expect(document.querySelectorAll('.review-needed-badge').length).toBe(1);
    expect(document.querySelector('.review-needed-badge').textContent).toContain('İnceleme Gerekli');
  }, 25000);
});

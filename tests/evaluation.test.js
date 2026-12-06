import { describe, it, expect, afterAll } from 'vitest';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const request = require('supertest');
const sharp = require('sharp');
const { JSDOM } = require('jsdom');

const app = require('../src/app');
const { terminateOcrWorker, extractPointValue } = require('../src/services/visionExtractor');
const {
  buildGuiLaunchCandidates,
  openLightweightGuiWindow,
  startServerWithPortFallback
} = require('../src/guiLauncher');
const {
  EXE_FILE_NAME,
  resolveDesktopDir,
  createAppIconBuffer,
  verifyPeExecutable,
  buildDesktopExe
} = require('../src/exeBuilder');
const { execFileSync } = require('child_process');
const http = require('http');
const os = require('os');

/**
 * Yardımcı: Gerçek bir PNG sınav kağıdı görseli üretir (Sharp + SVG rasterizasyonu)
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
 * Yardımcı: Geçerli bir minimal DOCX (ZIP + word/document.xml) tamponu oluşturur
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
 * Yardımcı: Geçerli bir minimal PDF tamponu oluşturur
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

afterAll(async () => {
  await terminateOcrWorker();
});

describe('1. Minimalist Arayüz ve 3 Girdi Alanı Kısıtı (DOM + Frontend JS Kontrolleri)', () => {
  it('HTML sayfasında SADECE 3 adet <input> bulunmalı, ekstra form veya metin kutusu olmamalıdır', () => {
    const htmlPath = path.join(__dirname, '..', 'public', 'index.html');
    const html = fs.readFileSync(htmlPath, 'utf8');
    const dom = new JSDOM(html);
    const { document } = dom.window;

    const allInputs = document.querySelectorAll('input');
    const allTextareas = document.querySelectorAll('textarea');
    const allSelects = document.querySelectorAll('select');
    const allForms = document.querySelectorAll('form');

    expect(allInputs.length).toBe(3);
    expect(allTextareas.length).toBe(0);
    expect(allSelects.length).toBe(0);
    expect(allForms.length).toBe(1);

    // 1. Girdi: Ders Kaynakları (PDF, DOCX, TXT)
    const courseInput = document.getElementById('course-materials-input');
    expect(courseInput).not.toBeNull();
    expect(courseInput.getAttribute('type')).toBe('file');
    expect(courseInput.hasAttribute('multiple')).toBe(true);
    expect(courseInput.hasAttribute('required')).toBe(true);
    expect(courseInput.getAttribute('accept')).toContain('.pdf');
    expect(courseInput.getAttribute('accept')).toContain('.docx');
    expect(courseInput.getAttribute('accept')).toContain('.txt');

    // 2. Girdi: Sınav Kağıdı - Ön Yüz (Zorunlu)
    const frontInput = document.getElementById('front-image-input');
    expect(frontInput).not.toBeNull();
    expect(frontInput.getAttribute('type')).toBe('file');
    expect(frontInput.hasAttribute('required')).toBe(true);

    // 3. Girdi: Sınav Kağıdı - Arka Yüz (Opsiyonel)
    const backInput = document.getElementById('back-image-input');
    expect(backInput).not.toBeNull();
    expect(backInput.getAttribute('type')).toBe('file');
    expect(backInput.hasAttribute('required')).toBe(false);
  });

  it('Frontend JS (app.js) çalıştıktan ve sonuç tablosu render edildikten sonra da DOM kısıtları korunmalıdır', async () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

    const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost:3000/' });
    const { window } = dom;
    const { document } = window;

    // Mock fetch
    window.fetch = async () => ({
      ok: true,
      json: async () => ({
        summary: 'Test özeti',
        totalAwardedPoints: 85,
        totalMaxPoints: 100,
        courseMaterials: [{ fileName: 'ders.pdf', fileType: 'PDF' }],
        scannedPages: [{ pageSide: 'Ön Yüz', fileName: 'on.png' }],
        questions: [
          {
            questionNumber: 1,
            pageSide: 'Ön Yüz',
            questionText: 'Soru 1 metni?',
            maxPoints: 100,
            maxPointsLabel: '100 Puan',
            studentAnswer: 'Öğrenci cevabı',
            awardedPoints: 85,
            sourceReference: 'ders.pdf',
            evaluationReasoning: 'Ders kaynağına uygun.'
          }
        ]
      })
    });

    window.eval(appJs);

    // Sahte dosya nesneleri ata ve formu gönder
    const courseInput = document.getElementById('course-materials-input');
    const frontInput = document.getElementById('front-image-input');
    Object.defineProperty(courseInput, 'files', {
      value: [new window.File(['içerik'], 'ders.txt', { type: 'text/plain' })]
    });
    Object.defineProperty(frontInput, 'files', {
      value: [new window.File(['img'], 'on.png', { type: 'image/png' })]
    });

    courseInput.dispatchEvent(new window.Event('change'));
    frontInput.dispatchEvent(new window.Event('change'));

    const form = document.getElementById('evaluation-form');
    form.dispatchEvent(new window.Event('submit', { cancelable: true }));

    await new Promise((r) => setTimeout(r, 50));

    expect(document.querySelectorAll('input').length).toBe(3);
    expect(document.querySelectorAll('textarea').length).toBe(0);
    expect(document.querySelectorAll('select').length).toBe(0);
    expect(document.getElementById('results-section').hidden).toBe(false);
    expect(document.getElementById('total-awarded-points').textContent).toBe('85');
    expect(document.getElementById('total-max-points').textContent).toBe('100');
    expect(document.querySelectorAll('#score-table-body tr').length).toBe(1);
  });
});

describe('2. Vision + RAG Değerlendirme Akışı (Ön Yüz ve Opsiyonel Arka Yüz)', () => {
  it('Sadece Ön Yüz fotoğrafı ve TXT ders kaynağı ile soruları, puanları ve cevapları tespit edip değerlendirmelidir', async () => {
    const courseNotes = `
BİYOLOJİ DERS NOTLARI - HÜCRE VE ENERJİ

Fotosentez bitkilerde kloroplast organelinde gerçekleşir. Fotosentez sürecinde ışık enerjisi, karbondioksit ve su kullanılarak glikoz ve oksijen üretilir.

Mitokondri hücrede oksijenli solunumun gerçekleştiği organeldir. Temel görevi hücre için gerekli olan ATP enerjisini üretmektir.
    `.trim();

    const frontPng = await createExamPaperPng([
      'Soru 1 (40 Puan): Fotosentez hangi organelde gerceklesir ve ne uretilir?',
      'Cevap: Fotosentez kloroplast organelinde isik enerjisi ile glikoz ve oksijen uretir.',
      'Soru 2 (60 Puan): Mitokondrinin hucredeki temel gorevi nedir?',
      'Cevap: Oksijenli solunum yaparak hucre icin ATP enerjisi uretmektir.'
    ]);

    const res = await request(app)
      .post('/api/evaluate')
      .attach('courseMaterials', Buffer.from(courseNotes, 'utf8'), 'biyoloji_notlari.txt')
      .attach('frontImage', frontPng, 'sinav_on_yuz.png');

    expect(res.status).toBe(200);
    expect(res.body.questions).toHaveLength(2);
    expect(res.body.totalMaxPoints).toBe(100);
    expect(res.body.questions[0].maxPoints).toBe(40);
    expect(res.body.questions[0].maxPointsLabel).toBe('40 Puan');
    expect(res.body.questions[0].pageSide).toBe('Ön Yüz');
    expect(res.body.questions[1].maxPoints).toBe(60);
    expect(res.body.questions[1].maxPointsLabel).toBe('60 Puan');
    expect(res.body.totalAwardedPoints).toBeGreaterThanOrEqual(80);
    expect(res.body.scannedPages).toHaveLength(1);
  }, 25000);

  it('Ön Yüz + Arka Yüz fotoğrafları ve çoklu ders kaynakları (PDF + DOCX + TXT) ile tam değerlendirme yapmalıdır', async () => {
    const txtNote = Buffer.from(
      'Osmanlı Devleti 1299 yılında Söğüt ve Domaniç çevresinde Osman Gazi tarafından kurulmuştur.',
      'utf8'
    );
    const docxNote = createMinimalDocxBuffer([
      'İstanbul 1453 yılında Fatih Sultan Mehmet önderliğinde fethedilmiştir ve Orta Çağ sona ermiştir.'
    ]);
    const pdfNote = createMinimalPdfBuffer(
      'Tanzimat Fermani 1839 yilinda Gulhane Parkinda okunarak ilan edilmistir.'
    );

    const frontPng = await createExamPaperPng([
      'Soru 1 (30 Puan): Osmanli Devleti ne zaman ve kim tarafindan kurulmustur?',
      'Cevap: 1299 yilinda Sogut cevresinde Osman Gazi tarafindan kurulmustur.',
      'Soru 2 (35 Puan): Istanbul hangi yilda ve kim tarafindan fethedilmistir?',
      'Cevap: 1453 yilinda Fatih Sultan Mehmet tarafindan fethedilmistir.'
    ]);

    const backPng = await createExamPaperPng([
      'Soru 3 (35 Puan): Tanzimat Fermani hangi yilda ve nerede ilan edilmistir?',
      'Cevap: 1839 yilinda Gulhane Parkinda ilan edilmistir.'
    ]);

    const res = await request(app)
      .post('/api/evaluate')
      .attach('courseMaterials', txtNote, 'kurulus.txt')
      .attach('courseMaterials', docxNote, 'fetih.docx')
      .attach('courseMaterials', pdfNote, 'tanzimat.pdf')
      .attach('frontImage', frontPng, 'on_yuz.png')
      .attach('backImage', backPng, 'arka_yuz.png');

    expect(res.status).toBe(200);
    expect(res.body.courseMaterials).toHaveLength(3);
    expect(res.body.scannedPages).toHaveLength(2);
    expect(res.body.questions).toHaveLength(3);
    expect(res.body.totalMaxPoints).toBe(100);
    expect(res.body.questions[2].pageSide).toBe('Arka Yüz');
    expect(res.body.questions[2].maxPoints).toBe(35);
    expect(res.body.totalAwardedPoints).toBeGreaterThanOrEqual(80);
  }, 25000);

  it('SADECE yüklenen ders kaynaklarına bağlı kalmalı; ders kaynağında olmayan konulara 0 puan vermelidir (Strict RAG)', async () => {
    const courseNotes =
      'Veritabanı sistemlerinde SQL sorgu dili kullanılarak tablolardan veri çekilir. SELECT komutu veri sorgulamak için kullanılır.';

    const frontPng = await createExamPaperPng([
      'Soru 1 (50 Puan): SQL dilinde veri sorgulamak icin hangi komut kullanilir?',
      'Cevap: Tablolardan veri sorgulamak ve cekmek icin SELECT komutu kullanilir.',
      'Soru 2 (50 Puan): Kuantum bilgisayarlarinda superpozisyon ilkesi nedir?',
      'Cevap: Kubitlerin ayni anda hem sifir hem bir durumunda bulunabilmesidir.'
    ]);

    const res = await request(app)
      .post('/api/evaluate')
      .attach('courseMaterials', Buffer.from(courseNotes, 'utf8'), 'veritabani.txt')
      .attach('frontImage', frontPng, 'sinav.png');

    expect(res.status).toBe(200);
    expect(res.body.questions).toHaveLength(2);
    expect(res.body.questions[0].awardedPoints).toBeGreaterThanOrEqual(40);
    expect(res.body.questions[1].awardedPoints).toBe(0);
    expect(res.body.questions[1].evaluationReasoning).toMatch(/ders kaynaklarında yer almamaktadır/i);
  }, 25000);

  it('Öğrenci ders kaynağıyla çelişen (olumsuz/zıt) cevap verdiğinde puanı düşürmeli ve boş cevaplara 0 puan vermelidir', async () => {
    const courseNotes =
      'Fotosentez bitkilerde kloroplast organelinde gerçekleşir ve glikoz üretilir.';

    const frontPng = await createExamPaperPng([
      'Soru 1 (50 Puan): Fotosentez hangi organelde gerceklesir?',
      'Cevap: Fotosentez kloroplast organelinde gerceklesmez.',
      'Soru 2 (50 Puan): Fotosentez sonucunda ne uretilir?',
      'Cevap: Bos'
    ]);

    const res = await request(app)
      .post('/api/evaluate')
      .attach('courseMaterials', Buffer.from(courseNotes, 'utf8'), 'not.txt')
      .attach('frontImage', frontPng, 'sinav.png');

    expect(res.status).toBe(200);
    expect(res.body.questions).toHaveLength(2);
    expect(res.body.questions[0].awardedPoints).toBeLessThanOrEqual(10);
    expect(res.body.questions[0].evaluationReasoning).toMatch(/çelişmektedir/i);
    expect(res.body.questions[1].awardedPoints).toBe(0);
  }, 25000);
});

describe('3. Hata Durumları ve Sınır Değer Testleri (Edge Cases)', () => {
  it('Farklı puan yazım biçimlerini ([25 Puan], 30p, Puan: 15) doğru ayrıştırmalıdır', () => {
    expect(extractPointValue('Soru 1 [25 Puan]: Açıklayınız.').maxPoints).toBe(25);
    expect(extractPointValue('Soru 2 (30p): Tanımlayınız.').maxPoints).toBe(30);
    expect(extractPointValue('Soru 3 - Puan: 15 - Nedir?').maxPoints).toBe(15);
  });

  it('Ders kaynağı yüklenmediğinde 400 hatası döndürmelidir', async () => {
    const frontPng = await createExamPaperPng(['Soru 1 (20 Puan): Test?']);
    const res = await request(app)
      .post('/api/evaluate')
      .attach('frontImage', frontPng, 'on.png');

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/ders kaynağı/i);
  });

  it('Boş (0 byte) ders kaynağı yüklendiğinde 400 hatası döndürmelidir', async () => {
    const frontPng = await createExamPaperPng(['Soru 1 (20 Puan): Test?']);
    const res = await request(app)
      .post('/api/evaluate')
      .attach('courseMaterials', Buffer.alloc(0), 'bos.txt')
      .attach('frontImage', frontPng, 'on.png');

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/boş/i);
  });

  it('Ön yüz fotoğrafı yüklenmediğinde 400 hatası döndürmelidir', async () => {
    const res = await request(app)
      .post('/api/evaluate')
      .attach('courseMaterials', Buffer.from('Ders notu içeriği', 'utf8'), 'not.txt');

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Ön Yüz/i);
  });

  it('Desteklenmeyen dosya formatı yüklendiğinde 400 hatası döndürmelidir', async () => {
    const frontPng = await createExamPaperPng(['Soru 1 (20 Puan): Test?']);
    const res = await request(app)
      .post('/api/evaluate')
      .attach('courseMaterials', Buffer.from('echo test', 'utf8'), 'zararli.exe')
      .attach('frontImage', frontPng, 'on.png');

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Desteklenmeyen dosya formatı/i);
  });

  it('3 girdi alanı dışında beklenmeyen bir alan gönderildiğinde 400 hatası döndürmelidir', async () => {
    const frontPng = await createExamPaperPng(['Soru 1 (20 Puan): Test?']);
    const res = await request(app)
      .post('/api/evaluate')
      .attach('courseMaterials', Buffer.from('Ders içeriği', 'utf8'), 'not.txt')
      .attach('frontImage', frontPng, 'on.png')
      .attach('extraField', Buffer.from('ekstra', 'utf8'), 'extra.txt');

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Geçersiz girdi alanı/i);
  });

  it('1x1 piksellik boş görsel yüklendiğinde çökmeden 0 puanlı tablo döndürmelidir', async () => {
    const tinyPng = await sharp({
      create: { width: 1, height: 1, channels: 3, background: { r: 255, g: 255, b: 255 } }
    })
      .png()
      .toBuffer();

    const res = await request(app)
      .post('/api/evaluate')
      .attach('courseMaterials', Buffer.from('Ders kaynağı metni burada yer alır.', 'utf8'), 'not.txt')
      .attach('frontImage', tinyPng, 'tiny.png');

    expect(res.status).toBe(200);
    expect(res.body.questions).toHaveLength(1);
    expect(res.body.totalAwardedPoints).toBe(0);
  });

  it('Yapay zeka sistem promptu /api/prompt üzerinden okunabilmeli ve güncellenebilmelidir', async () => {
    const getRes = await request(app).get('/api/prompt');
    expect(getRes.status).toBe(200);
    expect(getRes.body.systemPrompt).toContain('SADECE');

    const custom = 'Yeni özel akademik değerlendirme promptu';
    const putRes = await request(app)
      .put('/api/prompt')
      .send({ systemPrompt: custom });
    expect(putRes.status).toBe(200);
    expect(putRes.body.systemPrompt).toBe(custom);

    await request(app).put('/api/prompt').send({ systemPrompt: '' });
  });
});

describe('4. Hafif Modern GUI, Bellek Yönetimi ve Taşınabilir Masaüstü Başlatıcı Testleri', () => {
  it('Modern GUI tema değiştirme (Açık/Koyu), hazırlık rozetleri, bellek sızıntısı önleme (revokeObjectURL) ve KPI göstergelerini eksiksiz çalıştırmalıdır', async () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

    const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost:3000/' });
    const { window } = dom;
    const { document } = window;

    const createdUrls = [];
    const revokedUrls = [];
    window.URL.createObjectURL = () => {
      const u = `blob:mock-${createdUrls.length + 1}`;
      createdUrls.push(u);
      return u;
    };
    window.URL.revokeObjectURL = (u) => {
      revokedUrls.push(u);
    };

    window.fetch = async () => ({
      ok: true,
      json: async () => ({
        summary: 'Hafif GUI Test Özeti',
        totalAwardedPoints: 90,
        totalMaxPoints: 100,
        evaluationTimeMs: 42,
        courseMaterials: [{ fileName: 'notlar.txt', fileType: 'TXT' }],
        scannedPages: [
          { pageSide: 'Ön Yüz', fileName: 'on.png' },
          { pageSide: 'Arka Yüz', fileName: 'arka.png' }
        ],
        questions: [
          {
            questionNumber: 1,
            pageSide: 'Ön Yüz',
            questionText: 'Soru 1?',
            maxPoints: 50,
            maxPointsLabel: '50 Puan',
            studentAnswer: 'Cevap 1',
            awardedPoints: 45,
            sourceReference: 'notlar.txt',
            evaluationReasoning: 'Uygun'
          },
          {
            questionNumber: 2,
            pageSide: 'Arka Yüz',
            questionText: 'Soru 2?',
            maxPoints: 50,
            maxPointsLabel: '50 Puan',
            studentAnswer: 'Cevap 2',
            awardedPoints: 45,
            sourceReference: 'notlar.txt',
            evaluationReasoning: 'Uygun'
          }
        ]
      })
    });

    window.eval(appJs);

    // Tema değiştirme kontrolü (ekstra input olmadan)
    const themeBtn = document.getElementById('theme-toggle-btn');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    themeBtn.click();
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    themeBtn.click();
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');

    // Ön yüz görseli 2 kez değiştirildiğinde ve kaldırıldığında eski Blob URL bellekten temizlenmeli
    const frontInput = document.getElementById('front-image-input');
    Object.defineProperty(frontInput, 'files', {
      configurable: true,
      value: [new window.File(['img1'], 'on1.png', { type: 'image/png' })]
    });
    frontInput.dispatchEvent(new window.Event('change'));
    expect(createdUrls.length).toBe(1);

    Object.defineProperty(frontInput, 'files', {
      configurable: true,
      value: [new window.File(['img2'], 'on2.png', { type: 'image/png' })]
    });
    frontInput.dispatchEvent(new window.Event('change'));
    expect(createdUrls.length).toBe(2);
    expect(revokedUrls).toContain('blob:mock-1');

    // Ders kaynağı yükle ve hazırlık durumunu doğrula
    const courseInput = document.getElementById('course-materials-input');
    Object.defineProperty(courseInput, 'files', {
      configurable: true,
      value: [new window.File(['ders metni'], 'notlar.txt', { type: 'text/plain' })]
    });
    courseInput.dispatchEvent(new window.Event('change'));

    expect(document.getElementById('readiness-indicator').classList.contains('is-ready')).toBe(true);
    expect(document.getElementById('course-status-badge').textContent).toContain('Hazır');
    expect(document.getElementById('front-status-badge').textContent).toBe('Hazır');

    // Formu gönder ve KPI kartlarını doğrula
    const form = document.getElementById('evaluation-form');
    form.dispatchEvent(new window.Event('submit', { cancelable: true }));
    await new Promise((r) => setTimeout(r, 50));

    expect(document.getElementById('score-percentage').textContent).toBe('%90');
    expect(document.getElementById('evaluated-question-count').textContent).toBe('2 Soru');
    expect(document.getElementById('evaluated-pages-label').textContent).toBe('Ön Yüz + Arka Yüz');
    expect(document.getElementById('evaluation-duration').textContent).toBe('42 ms');
    expect(document.querySelectorAll('input').length).toBe(3);

    // Temizle butonu sonrası bellek temizliği
    document.getElementById('reset-btn').click();
    expect(revokedUrls).toContain('blob:mock-2');
    expect(document.getElementById('results-section').hidden).toBe(true);
  });

  it('İstemci tarafında mükerrer ders dosyalarını tekilleştirmeli, geçersiz uzantıyı anında reddetmeli ve devam eden işlemi iptal edebilmelidir (AbortController)', async () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

    const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost:3000/' });
    const { window } = dom;
    const { document } = window;

    window.fetch = (_url, opts) =>
      new Promise((_resolve, reject) => {
        if (opts && opts.signal) {
          opts.signal.addEventListener('abort', () => {
            const abortErr = new Error('Aborted');
            abortErr.name = 'AbortError';
            reject(abortErr);
          });
        }
      });

    window.eval(appJs);

    // 1. Geçersiz uzantılı görsel seçildiğinde hata bandı gösterilmeli
    const frontInput = document.getElementById('front-image-input');
    Object.defineProperty(frontInput, 'files', {
      configurable: true,
      value: [new window.File(['bad'], 'zararli.exe', { type: 'application/x-msdownload' })]
    });
    frontInput.dispatchEvent(new window.Event('change'));
    expect(document.getElementById('error-banner').hidden).toBe(false);
    expect(document.getElementById('error-banner').textContent).toMatch(/Desteklenmeyen görsel formatı/i);

    // 2. Sürükle-bırak ile aynı ders kaynağı iki kez bırakıldığında tekilleştirilmeli
    const courseDropzone = document.getElementById('course-dropzone');
    const dupFile = new window.File(['notlar'], 'ders1.txt', { type: 'text/plain' });
    const dropEvt1 = new window.Event('drop', { bubbles: true, cancelable: true });
    dropEvt1.dataTransfer = { files: [dupFile] };
    courseDropzone.dispatchEvent(dropEvt1);

    const dropEvt2 = new window.Event('drop', { bubbles: true, cancelable: true });
    dropEvt2.dataTransfer = { files: [dupFile] };
    courseDropzone.dispatchEvent(dropEvt2);

    expect(document.querySelectorAll('#course-file-list li').length).toBe(1);

    // 3. Geçerli ön yüz yükle, değerlendirmeyi başlat ve İptal Et butonuna tıkla
    Object.defineProperty(frontInput, 'files', {
      configurable: true,
      value: [new window.File(['img'], 'on.png', { type: 'image/png' })]
    });
    frontInput.dispatchEvent(new window.Event('change'));

    const form = document.getElementById('evaluation-form');
    form.dispatchEvent(new window.Event('submit', { cancelable: true }));

    expect(document.getElementById('loading-section').hidden).toBe(false);
    document.getElementById('cancel-evaluate-btn').click();

    await new Promise((r) => setTimeout(r, 30));
    expect(document.getElementById('loading-section').hidden).toBe(true);
    expect(document.getElementById('evaluate-btn').disabled).toBe(false);
    expect(document.getElementById('error-banner').textContent).toMatch(/iptal edildi/i);
  });

  it('Taşınabilir masaüstü başlatıcı (guiLauncher) tüm işletim sistemleri için hafif uygulama penceresi komutları üretmeli ve port çakışmasını otomatik çözmelidir', async () => {
    const winCandidates = buildGuiLaunchCandidates('http://localhost:3000', 'win32');
    expect(winCandidates.length).toBeGreaterThanOrEqual(2);
    expect(winCandidates.some((c) => c.args.some((a) => a.includes('--app=http://localhost:3000')))).toBe(true);
    expect(winCandidates.some((c) => c.args.some((a) => a.startsWith('--user-data-dir=')))).toBe(true);
    expect(winCandidates.every((c) => !c.args.includes('--disable-extensions'))).toBe(true);
    // app-window adayları cmd.exe /c start ile sarmalanmamalıdır (aksi halde ENOENT yutulur ve varsayılan tarayıcıya düşmez)
    const appWindowCandidates = winCandidates.filter((c) => c.mode === 'app-window');
    expect(appWindowCandidates.every((c) => c.command !== 'cmd.exe')).toBe(true);
    expect(winCandidates.some((c) => c.mode === 'default-browser' && c.command === 'cmd.exe')).toBe(true);

    const macCandidates = buildGuiLaunchCandidates('http://localhost:3000', 'darwin');
    expect(macCandidates.some((c) => c.command === 'open')).toBe(true);

    const linuxCandidates = buildGuiLaunchCandidates('http://localhost:3000', 'linux');
    expect(linuxCandidates.some((c) => c.command === 'xdg-open')).toBe(true);

    const dry = await openLightweightGuiWindow('http://localhost:3000', { dryRun: true, platform: 'win32' });
    expect(dry.dryRun).toBe(true);
    expect(dry.url).toBe('http://localhost:3000');

    // Port çakışması (EADDRINUSE) durumunda otomatik boş porta geçiş testi
    const first = await startServerWithPortFallback(app, 0, '127.0.0.1');
    try {
      const busyPort = first.port;
      const second = await startServerWithPortFallback(app, busyPort, '127.0.0.1');
      try {
        expect(second.port).not.toBe(busyPort);
        expect(second.port).toBeGreaterThan(0);
      } finally {
        second.server.close();
      }
    } finally {
      first.server.close();
    }
  });

  it('Dosya seçici (change) ile ardışık ders kaynağı ekleme, geçersiz dosya gönderimini engelleme ve işlem sırasında Temizle (reset) davranışı hatasız çalışmalıdır', async () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

    const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost:3000/' });
    const { window } = dom;
    const { document } = window;

    let fetchCallCount = 0;
    window.fetch = (_url, opts) => {
      fetchCallCount++;
      return new Promise((_resolve, reject) => {
        if (opts && opts.signal) {
          opts.signal.addEventListener('abort', () => {
            const abortErr = new Error('Aborted');
            abortErr.name = 'AbortError';
            reject(abortErr);
          });
        }
      });
    };

    window.eval(appJs);

    const courseInput = document.getElementById('course-materials-input');
    const frontInput = document.getElementById('front-image-input');
    const form = document.getElementById('evaluation-form');

    // 1. Geçersiz ders kaynağı seçildiğinde ve ardından form gönderildiğinde sunucuya istek atılmamalı
    Object.defineProperty(courseInput, 'files', {
      configurable: true,
      value: [new window.File(['bad'], 'zararli.exe', { type: 'application/octet-stream' })]
    });
    courseInput.dispatchEvent(new window.Event('change'));
    expect(document.getElementById('error-banner').hidden).toBe(false);

    Object.defineProperty(frontInput, 'files', {
      configurable: true,
      value: [new window.File(['img'], 'on.png', { type: 'image/png' })]
    });
    frontInput.dispatchEvent(new window.Event('change'));

    form.dispatchEvent(new window.Event('submit', { cancelable: true }));
    expect(fetchCallCount).toBe(0);
    expect(document.getElementById('error-banner').hidden).toBe(false);

    // 2. Dosya seçici ile iki ayrı seferde seçilen farklı ders kaynakları birleştirilmeli (silinmemeli)
    Object.defineProperty(courseInput, 'files', {
      configurable: true,
      value: [new window.File(['not 1'], 'hafta1.txt', { type: 'text/plain' })]
    });
    courseInput.dispatchEvent(new window.Event('change'));

    Object.defineProperty(courseInput, 'files', {
      configurable: true,
      value: [new window.File(['not 2'], 'hafta2.txt', { type: 'text/plain' })]
    });
    courseInput.dispatchEvent(new window.Event('change'));

    expect(document.querySelectorAll('#course-file-list li').length).toBe(2);

    // 3. Değerlendirme devam ederken Temizle (reset-btn) tıklandığında iptal hata bandı gösterilmemeli
    form.dispatchEvent(new window.Event('submit', { cancelable: true }));
    expect(fetchCallCount).toBe(1);
    expect(document.getElementById('loading-section').hidden).toBe(false);

    document.getElementById('reset-btn').click();
    await new Promise((r) => setTimeout(r, 30));

    expect(document.getElementById('loading-section').hidden).toBe(true);
    expect(document.getElementById('error-banner').hidden).toBe(true);
    expect(document.querySelectorAll('input').length).toBe(3);
  });

  it('Yüksek çözünürlüklü (>2000px) sınav kağıdı görselleri ölçekleme hattından geçerken OCR doğruluğunu korumalıdır', async () => {
    const courseNotes =
      'Termodinamiğin birinci yasası enerjinin korunumu yasasıdır. Enerji yoktan var edilemez ve vardan yok edilemez, yalnızca bir biçimden başka bir biçime dönüşür.';

    const svg = `<svg width="2400" height="1200" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="#ffffff"/>
      <text x="60" y="140" font-size="52" font-family="Arial, sans-serif" fill="#000000">Soru 1 (100 Puan): Termodinamigin birinci yasasi nedir?</text>
      <text x="60" y="260" font-size="52" font-family="Arial, sans-serif" fill="#000000">Cevap: Enerjinin korunumu yasasidir, enerji yoktan var edilemez.</text>
    </svg>`;
    const highResPng = await sharp(Buffer.from(svg)).png().toBuffer();

    const res = await request(app)
      .post('/api/evaluate')
      .attach('courseMaterials', Buffer.from(courseNotes, 'utf8'), 'fizik_notlari.txt')
      .attach('frontImage', highResPng, 'yuksek_cozunurluk_on.png');

    expect(res.status).toBe(200);
    expect(res.body.questions).toHaveLength(1);
    expect(res.body.questions[0].maxPoints).toBe(100);
    expect(res.body.questions[0].awardedPoints).toBeGreaterThanOrEqual(70);
  }, 25000);
});

describe('5. Rastgele Sınav Soruları, Çoklu Ders Kaynakları ve Gerçekçi Sınav Kağıdı Senaryoları (Uçtan Uca Doğrulama)', () => {
  it('Bilgisayar Mühendisliği sınavında (TXT + DOCX + PDF kaynaklar, Ön Yüz PNG + Arka Yüz JPEG) tam doğru, kısmi doğru, çelişkili, kaynak dışı ve boş cevapları doğru puanlamalıdır', async () => {
    const osTxt = Buffer.from(
      `İŞLETİM SİSTEMLERİ DERS NOTLARI
Deadlock (kilitlenme), iki veya daha fazla işlemin birbirinin tuttuğu kaynağı beklemesi nedeniyle hiçbir işlemin ilerleyemediği durumdur.

Sanal bellek (virtual memory), fiziksel RAM belleğin yetersiz kaldığı durumlarda disk alanının geçici bellek gibi kullanılarak sayfalama (paging) yöntemiyle büyük programların çalıştırılmasını sağlar.`,
      'utf8'
    );

    const networkDocx = createMinimalDocxBuffer([
      'BİLGİSAYAR AĞLARI DERS NOTLARI',
      'TCP protokolü bağlantı yönelimli, sıralı ve güvenilir veri iletimi sağlar. UDP protokolü ise bağlantısız çalışır ve paketlerin teslim garantisi sağlar.'
    ]);

    const dbPdf = createMinimalPdfBuffer(
      'VERITABANI SISTEMLERI: B-Tree indeks yapisi veritabaninda arama sorgularini logaritmik zamanda hizlandirir.'
    );

    const frontPng = await createExamPaperPng([
      'Soru 1 (20 Puan): Isletim sistemlerinde deadlock (kilitlenme) nedir?',
      'Cevap: Iki veya daha fazla islemin birbirinin tuttugu kaynagi beklemesi sonucu hicbir islemin ilerleyememesidir.',
      'Soru 2 (20 Puan): Sanal bellek (virtual memory) nedir ve nasil calisir?',
      'Cevap: Fiziksel RAM yetersiz kaldiginda disk alaninin kullanilmasidir.',
      'Soru 3 (20 Puan): UDP protokolunde paketlerin teslim garantisi nasildir?',
      'Cevap: UDP protokolunde paketlerin teslim garantisi saglanmamaktadir.'
    ]);

    const backSvg = `<svg width="950" height="320" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="#ffffff"/>
      <text x="25" y="55" font-size="22" font-family="Arial, sans-serif" fill="#000000">Soru 4 (20 Puan): Blokzincir sistemlerinde Proof of Work temel gorevi nedir?</text>
      <text x="25" y="105" font-size="22" font-family="Arial, sans-serif" fill="#000000">Cevap: Kriptografik bulmacalarla blok zinciri guvenligini ve madenciligi dogrulamaktir.</text>
      <text x="25" y="165" font-size="22" font-family="Arial, sans-serif" fill="#000000">Soru 5 (20 Puan): Veritabaninda B-Tree indeks yapisi ne ise yarar?</text>
      <text x="25" y="215" font-size="22" font-family="Arial, sans-serif" fill="#000000">Cevap: Bos</text>
    </svg>`;
    const backJpeg = await sharp(Buffer.from(backSvg)).jpeg({ quality: 92 }).toBuffer();

    const res = await request(app)
      .post('/api/evaluate')
      .attach('courseMaterials', osTxt, 'isletim_sistemleri.txt')
      .attach('courseMaterials', networkDocx, 'bilgisayar_aglari.docx')
      .attach('courseMaterials', dbPdf, 'veritabani.pdf')
      .attach('frontImage', frontPng, 'on_yuz.png')
      .attach('backImage', backJpeg, 'arka_yuz.jpg');

    expect(res.status).toBe(200);
    expect(res.body.courseMaterials).toHaveLength(3);
    expect(res.body.scannedPages).toHaveLength(2);
    expect(res.body.questions).toHaveLength(5);
    expect(res.body.totalMaxPoints).toBe(100);

    const [q1, q2, q3, q4, q5] = res.body.questions;

    // Q1: Tam doğru cevap -> yüksek/tam puan
    expect(q1.pageSide).toBe('Ön Yüz');
    expect(q1.maxPoints).toBe(20);
    expect(q1.awardedPoints).toBeGreaterThanOrEqual(16);

    // Q2: Kısmi doğru cevap (sayfalama/paging ve büyük programlar eksik) -> ara puan (0 < puan < 20)
    expect(q2.maxPoints).toBe(20);
    expect(q2.awardedPoints).toBeGreaterThan(0);
    expect(q2.awardedPoints).toBeLessThan(20);
    expect(q2.evaluationReasoning).toMatch(/eksik|kısmi/i);

    // Q3: Ders kaynağıyla çelişen cevap (kaynakta "teslim garantisi sağlar" derken öğrenci "sağlanmamaktadır" diyor)
    expect(q3.maxPoints).toBe(20);
    expect(q3.awardedPoints).toBeLessThanOrEqual(4);
    expect(q3.evaluationReasoning).toMatch(/çelişmektedir/i);

    // Q4: Kaynak dışı konu (Blokzincir / Proof of Work kaynaklarda yok, "sistem/temel/görev" kelimeleri yanıltmamalı) -> 0 Puan
    expect(q4.pageSide).toBe('Arka Yüz');
    expect(q4.maxPoints).toBe(20);
    expect(q4.awardedPoints).toBe(0);
    expect(q4.evaluationReasoning).toMatch(/ders kaynaklarında yer almamaktadır/i);

    // Q5: Boş bırakılan soru -> 0 Puan
    expect(q5.pageSide).toBe('Arka Yüz');
    expect(q5.maxPoints).toBe(20);
    expect(q5.awardedPoints).toBe(0);
  }, 30000);

  it('"Cevap:" etiketi olmayan sınav kağıdında farklı soru başlıklarını (1. Soru, 2), S-3), başka sorunun cevabını yazma durumunu ve çok satırlı boş soruları doğru ayrıştırmalıdır', async () => {
    const hukukVeIktisatNotlari = Buffer.from(
      `ANAYASA HUKUKU VE MAKROEKONOMİ DERS NOTLARI
Kuvvetler ayrılığı ilkesi, devlet erklerinin yasama, yürütme ve yargı organları arasında paylaştırılması ve birbirini denetlemesidir.

Enflasyon, fiyatlar genel düzeyinin sürekli ve hissedilir biçimde artması ve paranın satın alma gücünün düşmesidir.

Merkez bankası bağımsızlığı, fiyat istikrarını sağlamak amacıyla para politikası araçlarının siyasi baskıdan uzak kullanılmasıdır.`,
      'utf8'
    );

    const examPng = await createExamPaperPng([
      '1. Soru [30 Puan]: Kuvvetler ayriligi ilkesi nedir?',
      'Devlet erklerinin yasama, yurutme ve yargi organlari arasinda paylastirilip denetlenmesidir.',
      '2) [35p] Enflasyon nedir aciklayiniz.',
      'Devlet erklerinin yasama yurutme ve yargi organlari arasinda paylastirilmasidir.',
      'S-3 (35 Puan): Merkez bankasi bagimsizliginin temel amacini',
      've para politikasi acisindan onemini aciklayiniz.'
    ]);

    const res = await request(app)
      .post('/api/evaluate')
      .attach('courseMaterials', hukukVeIktisatNotlari, 'hukuk_iktisat.txt')
      .attach('frontImage', examPng, 'sinav_kagidi.png');

    expect(res.status).toBe(200);
    expect(res.body.questions).toHaveLength(3);
    expect(res.body.totalMaxPoints).toBe(100);

    const [q1, q2, q3] = res.body.questions;

    // 1. Soru: "Cevap:" etiketi olmadan doğrudan alt satıra yazılmış doğru yanıt
    expect(q1.questionNumber).toBe(1);
    expect(q1.maxPoints).toBe(30);
    expect(q1.awardedPoints).toBeGreaterThanOrEqual(24);

    // 2. Soru: Öğrenci Enflasyon sorusuna 1. sorunun (yasama/yürütme/yargı) cevabını yazmış -> 0 Puan almalı!
    expect(q2.questionNumber).toBe(2);
    expect(q2.maxPoints).toBe(35);
    expect(q2.awardedPoints).toBe(0);

    // 3. Soru: İki satırlı soru metni ve öğrenci cevabı boş bırakmış -> 2. soru satırı cevap sanılmamalı, 0 Puan almalı!
    expect(q3.questionNumber).toBe(3);
    expect(q3.maxPoints).toBe(35);
    expect(q3.studentAnswer).toBe('(Cevap boş bırakılmış)');
    expect(q3.awardedPoints).toBe(0);
  }, 25000);

  it('Puan değeri yazılmamış sınav kağıdında (Ön Yüz PNG + Arka Yüz WebP) 100 puanı otomatik dağıtmalı, Türkçe karakterli PDF kaynağını çözmeli ve gerçek yanıtı arayüz tablosunda hatasız göstermelidir', async () => {
    const turkishPdf = Buffer.from(
      `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >> endobj
4 0 obj << /Length 160 >>
stream
BT /F1 12 Tf 50 700 Td (Yapay sinir ağlarında geri yayılım algoritması türev zincir kuralıyla ağırlıkları güncelleyerek hata fonksiyonunu minimize eder.) Tj ET
endstream
endobj
trailer << /Root 1 0 R >>
%%EOF`,
      'utf8'
    );

    const mlDocx = createMinimalDocxBuffer([
      'Aşırı öğrenme (overfitting), modelin eğitim verisini ezberleyerek yeni test verilerinde genelleme başarısının düşmesidir. Düzenlileştirme (regularization) ve dropout ile önlenir.'
    ]);

    const frontPng = await createExamPaperPng([
      'Soru 1: Yapay sinir aglarinda geri yayilim algoritmasi nasil calisir?',
      'Cevap: Turev zincir kuraliyla agirliklari guncelleyerek hata fonksiyonunu minimize eder.',
      'Soru 2: Asiri ogrenme (overfitting) nedir ve nasil onlenir?',
      'Cevap: Modelin egitim verisini ezberleyip genelleme basarisinin dusmesidir, regularization ve dropout ile onlenir.'
    ]);

    const backSvg = `<svg width="950" height="240" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="#ffffff"/>
      <text x="25" y="65" font-size="22" font-family="Arial, sans-serif" fill="#000000">Soru 3: Genetik algoritmalarda caprazlama ve mutasyon operatorleri ne ise yarar?</text>
      <text x="25" y="125" font-size="22" font-family="Arial, sans-serif" fill="#000000">Cevap: Popülasyon çeşitliliğini artırarak yerel minimumdan kaçmayı sağlar.</text>
    </svg>`;
    const backWebp = await sharp(Buffer.from(backSvg)).webp({ quality: 90 }).toBuffer();

    const apiRes = await request(app)
      .post('/api/evaluate')
      .attach('courseMaterials', turkishPdf, 'derin_ogrenme.pdf')
      .attach('courseMaterials', mlDocx, 'makine_ogrenmesi.docx')
      .attach('frontImage', frontPng, 'on_yuz.png')
      .attach('backImage', backWebp, 'arka_yuz.webp');

    expect(apiRes.status).toBe(200);
    expect(apiRes.body.questions).toHaveLength(3);
    // Açık puan yazılmadığında 100 puan 34 + 33 + 33 olarak dağıtılmalı
    expect(apiRes.body.totalMaxPoints).toBe(100);
    expect(apiRes.body.questions[0].maxPoints).toBe(34);
    expect(apiRes.body.questions[1].maxPoints).toBe(33);
    expect(apiRes.body.questions[2].maxPoints).toBe(33);

    // Soru 1 (PDF kaynağından) ve Soru 2 (DOCX kaynağından) yüksek puan almalı, Soru 3 (kaynak dışı) 0 puan almalı
    expect(apiRes.body.questions[0].awardedPoints).toBeGreaterThanOrEqual(27);
    expect(apiRes.body.questions[1].awardedPoints).toBeGreaterThanOrEqual(26);
    expect(apiRes.body.questions[2].awardedPoints).toBe(0);

    // Gerçek backend çıktısını Frontend DOM üzerinde uçtan uca render et ve doğrula
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
    const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost:3000/' });
    const { window } = dom;
    const { document } = window;

    window.fetch = async () => ({
      ok: true,
      json: async () => apiRes.body
    });

    window.eval(appJs);

    const courseInput = document.getElementById('course-materials-input');
    const frontInput = document.getElementById('front-image-input');
    Object.defineProperty(courseInput, 'files', {
      configurable: true,
      value: [new window.File(['pdf'], 'derin_ogrenme.pdf', { type: 'application/pdf' })]
    });
    Object.defineProperty(frontInput, 'files', {
      configurable: true,
      value: [new window.File(['png'], 'on_yuz.png', { type: 'image/png' })]
    });
    courseInput.dispatchEvent(new window.Event('change'));
    frontInput.dispatchEvent(new window.Event('change'));

    document.getElementById('evaluation-form').dispatchEvent(new window.Event('submit', { cancelable: true }));
    await new Promise((r) => setTimeout(r, 40));

    expect(document.getElementById('results-section').hidden).toBe(false);
    expect(document.getElementById('total-max-points').textContent).toBe('100');
    expect(document.getElementById('total-awarded-points').textContent).toBe(
      String(apiRes.body.totalAwardedPoints)
    );
    expect(document.querySelectorAll('#score-table-body tr').length).toBe(3);
    expect(document.querySelectorAll('input').length).toBe(3);
  }, 30000);

  it('Üniversite/Bölüm/Öğrenci Ad-Soyad başlığı bulunan gerçekçi sınav kağıdında üst başlığı soru sanmamalı, iki satırlı numaralı soruları (2) ...) bölmeli ve 4 harfli kök benzerliği olan kaynak dışı soruları (Bağışıklık vs Bağımsızlık) 0 puanla reddetmelidir', async () => {
    const veriYapilariVeIktisatTxt = Buffer.from(
      `VERİ YAPILARI VE MAKROEKONOMİ DERS NOTLARI
Yığın (Stack) veri yapısı son giren ilk çıkar (LIFO) ilkesine göre çalışan doğrusal bir veri yapısıdır.

Merkez bankası bağımsızlığı, fiyat istikrarını sağlamak amacıyla para politikası araçlarının siyasi baskıdan uzak kullanılmasıdır.`,
      'utf8'
    );

    const frontPng = await createExamPaperPng([
      'ANKARA UNIVERSITESI MUHENDISLIK FAKULTESI',
      'BIL201 VERI YAPILARI VE EKONOMI VIZE SINAVI',
      'Ad Soyad: Ahmet Yilmaz   Ogrenci No: 20231045',
      '1) (35 Puan) Yigin (Stack) veri yapisi hangi ilkeye gore calisir?',
      'Son giren ilk cikar (LIFO) ilkesine gore calisan dogrusal bir veri yapisidir.',
      '2) Merkez bankasi bagimsizliginin temel amacini',
      've para politikasi acisindan onemini aciklayiniz. (35 Puan)',
      'Fiyat istikrarini saglamak amaciyla para politikasi araclarinin siyasi baskidan uzak kullanilmasidir.',
      '3) (30 Puan) Bagisiklik sisteminin temel gorevi nedir?',
      'Vucudu mikroplara ve enfeksiyonlara karsi korumaktir.'
    ]);

    const res = await request(app)
      .post('/api/evaluate')
      .attach('courseMaterials', veriYapilariVeIktisatTxt, 'ders_notlari.txt')
      .attach('frontImage', frontPng, 'antetli_sinav_kagidi.png');

    expect(res.status).toBe(200);
    // Üstteki 3 antet satırı soru olarak algılanmamalı, tam olarak 3 soru çıkmalı
    expect(res.body.questions).toHaveLength(3);
    expect(res.body.totalMaxPoints).toBe(100);

    const [q1, q2, q3] = res.body.questions;

    // 1. Soru: Yığın (Stack) -> tam/yüksek puan, cevabına 2. sorunun ilk satırı karışmamalı
    expect(q1.questionNumber).toBe(1);
    expect(q1.maxPoints).toBe(35);
    expect(q1.studentAnswer).not.toMatch(/Merkez bankasi/i);
    expect(q1.awardedPoints).toBeGreaterThanOrEqual(28);

    // 2. Soru: İki satırlı numaralı soru ("2) Merkez bankasi...\nve para politikasi...") tam birleşmeli ve yüksek puan almalı
    expect(q2.questionNumber).toBe(2);
    expect(q2.maxPoints).toBe(35);
    expect(q2.questionText).toMatch(/Merkez bankasi/i);
    expect(q2.awardedPoints).toBeGreaterThanOrEqual(28);

    // 3. Soru: "Bağışıklık sistemi" ("bağımsızlık" ile ilk 4 harfi "bagi" aynı olsa bile) kaynak dışı olarak tespit edilip 0 puan almalı
    expect(q3.questionNumber).toBe(3);
    expect(q3.maxPoints).toBe(30);
    expect(q3.awardedPoints).toBe(0);
    expect(q3.evaluationReasoning).toMatch(/ders kaynaklarında yer almamaktadır/i);
  }, 30000);

  it('Çok konulu tek paragraf içeren ders notlarında, yokluk eki (-sız/-siz -> bulunmaz) dönüşümlerinde ve olumlu/olumsuz tümce içeren referanslarda yanlış çelişki (false contradiction) üretmemelidir', async () => {
    const bioAndPhysicsDocx = createMinimalDocxBuffer([
      'Ribozom tüm canlı hücrelerde bulunan zarsız bir organeldir ve aminoasitleri peptit bağlarıyla birleştirerek protein sentezini gerçekleştirir. Endoplazmik retikulum hücre içi madde taşınmasını sağlar ve granüllü ile granülsüz olmak üzere ikiye ayrılır. Lizozom ise hücre içi sindirim enzimlerini taşır ve yaşlanmış organelleri parçalar.',
      'Termodinamiğin birinci yasası enerjinin korunumu yasasıdır. Enerji yoktan var edilemez ve vardan yok edilemez, yalnızca bir biçimden başka bir biçime dönüşür.'
    ]);

    const frontPng = await createExamPaperPng([
      'Soru 1 (50 Puan): Ribozom organelinin ozellikleri ve temel gorevi nedir?',
      'Cevap: Ribozomda zar bulunmaz, tum canli hucrelerde aminoasitleri',
      'peptit baglariyla birlestirerek protein sentezini gerceklestirir.',
      'Soru 2 (50 Puan): Termodinamigin birinci yasasi nedir aciklayiniz.',
      'Cevap: Enerjinin korunumu yasasidir, enerji yalnizca bir bicimden baska bir bicime donusur.'
    ]);

    const res = await request(app)
      .post('/api/evaluate')
      .attach('courseMaterials', bioAndPhysicsDocx, 'biyofizik.docx')
      .attach('frontImage', frontPng, 'biyofizik_sinav.png');

    expect(res.status).toBe(200);
    expect(res.body.questions).toHaveLength(2);
    expect(res.body.totalMaxPoints).toBe(100);

    const [q1, q2] = res.body.questions;

    // Soru 1: "zarsız" -> "zar bulunmaz" çelişki sayılmamalı ve aynı paragraftaki Lizozom/ER kavramları yüzünden puan kırılmamalı
    expect(q1.awardedPoints).toBe(50);
    expect(q1.evaluationReasoning).not.toMatch(/çelişmektedir/i);
    expect(q1.evaluationReasoning).not.toMatch(/lizozom/i);

    // Soru 2: Referansta "yoktan var edilemez" geçmesine rağmen öğrencinin olumlu cümlesi ("enerjinin korunumu yasasıdır, bir biçimden başka bir biçime dönüşür") çelişki sayılmamalı
    expect(q2.awardedPoints).toBeGreaterThanOrEqual(40);
    expect(q2.evaluationReasoning).not.toMatch(/çelişmektedir/i);
  }, 30000);
});

describe('6. Masaüstü .EXE Derleyici, İkon ve Arka Plan Sunucu Yaşam Döngüsü Testleri', () => {
  it('Programı gerçek bir Windows PE (.exe) olarak derleyip kullanıcının Masaüstüne (Desktop) ve proje dizinine yerleştirmelidir', () => {
    const iconBuf = createAppIconBuffer();
    expect(iconBuf.length).toBe(4286);
    expect(iconBuf.readUInt16LE(0)).toBe(0);
    expect(iconBuf.readUInt16LE(2)).toBe(1); // Icon type = 1
    expect(iconBuf.readUInt16LE(4)).toBe(1); // 1 image

    const buildResult = buildDesktopExe();
    expect(buildResult.ok).toBe(true);
    expect(buildResult.exeName).toBe(EXE_FILE_NAME);
    expect(buildResult.desktopDir).toBe(resolveDesktopDir());
    expect(fs.existsSync(buildResult.desktopExePath)).toBe(true);
    expect(fs.existsSync(buildResult.projectExePath)).toBe(true);
    expect(verifyPeExecutable(buildResult.desktopExePath)).toBe(true);
    expect(verifyPeExecutable(buildResult.projectExePath)).toBe(true);
    expect(buildResult.sizeBytes).toBeGreaterThan(4096);

    // Masaüstündeki .exe başka bir çalışma dizininden (os.tmpdir) çağrıldığında proje kökünü bulmalıdır
    const dryRunOut = execFileSync(buildResult.desktopExePath, ['--dry-run'], {
      cwd: os.tmpdir(),
      encoding: 'utf8',
      windowsHide: true
    }).trim();
    const dryRunJson = JSON.parse(dryRunOut);
    expect(dryRunJson.ok).toBe(true);
    expect(dryRunJson.mode).toBe('dry-run');
    expect(fs.existsSync(dryRunJson.serverJs)).toBe(true);
    expect(fs.existsSync(dryRunJson.nodeExe)).toBe(true);
  });

  it('Masaüstündeki .exe çalıştırıldığında arka planda sunucuyu başlatmalı, ikinci tıklamada mevcut sunucuyu yeniden kullanmalı ve --stop ile temizce kapanmalıdır', async () => {
    const desktopExe = path.join(resolveDesktopDir(), EXE_FILE_NAME);
    expect(fs.existsSync(desktopExe)).toBe(true);

    // Önce varsa eski test sunucusunu temizle
    try {
      execFileSync(desktopExe, ['--stop'], { encoding: 'utf8', windowsHide: true });
    } catch (_) {
      // ignore
    }

    const testPort = 43891;
    let startedPid = 0;

    try {
      // 1. İlk çalıştırma: yeni sunucu başlatmalı
      const launch1Raw = execFileSync(
        desktopExe,
        ['--force-launch', '--no-browser', `--port=${testPort}`],
        { cwd: os.tmpdir(), encoding: 'utf8', windowsHide: true }
      ).trim();
      const launch1 = JSON.parse(launch1Raw);
      expect(launch1.ok).toBe(true);
      expect(launch1.mode).toBe('started-new-server');
      expect(launch1.port).toBe(testPort);
      expect(launch1.pid).toBeGreaterThan(0);
      startedPid = launch1.pid;

      // Arka plandaki gerçek sunucuya HTTP isteği atarak doğrula
      const healthRes = await fetch(`http://127.0.0.1:${testPort}/api/health`);
      expect(healthRes.status).toBe(200);
      const healthBody = await healthRes.json();
      expect(healthBody.status).toBe('ok');
      expect(healthBody.service).toBe('vision-rag-exam-evaluator');

      // 2. İkinci çalıştırma: aynı portta çalışan sunucuyu tespit edip mükerrer süreç açmamalı
      const launch2Raw = execFileSync(
        desktopExe,
        ['--force-launch', '--no-browser', `--port=${testPort}`],
        { cwd: os.tmpdir(), encoding: 'utf8', windowsHide: true }
      ).trim();
      const launch2 = JSON.parse(launch2Raw);
      expect(launch2.ok).toBe(true);
      expect(launch2.mode).toBe('reused-existing-server');
      expect(launch2.port).toBe(testPort);

      // 3. Geçersiz --app-root verildiğinde hata JSON'u döndürüp 1 koduyla çıkmalı
      let failedAsExpected = false;
      try {
        execFileSync(
          desktopExe,
          ['--dry-run', '--no-browser', '--app-root=C:\\olmayan_dizin_xyz_123'],
          { encoding: 'utf8', windowsHide: true, stdio: 'pipe' }
        );
      } catch (err) {
        failedAsExpected = true;
        expect(err.status).toBe(1);
        expect(String(err.stderr || '')).toContain('server.js');
        expect(String(err.stderr || '')).toContain('olmayan_dizin_xyz_123');
      }
      expect(failedAsExpected).toBe(true);
    } finally {
      // 4. Sunucuyu --stop ile kapat
      try {
        const stopRaw = execFileSync(desktopExe, ['--stop'], {
          encoding: 'utf8',
          windowsHide: true
        }).trim();
        const stopJson = JSON.parse(stopRaw);
        expect(stopJson.ok).toBe(true);
      } catch (_) {
        // ignore
      }
      if (startedPid > 0) {
        try {
          process.kill(startedPid);
        } catch (_) {
          // already stopped
        }
      }
    }
  }, 20000);

  it('Hedef port başka bir uygulama tarafından doluyken ve temp dizininde eski PID kaydı varken .exe otomatik yedek porta geçmeli ve ikinci tıklamada yedek portu yeniden kullanmalıdır', async () => {
    const desktopExe = path.join(resolveDesktopDir(), EXE_FILE_NAME);
    expect(fs.existsSync(desktopExe)).toBe(true);

    // Önce varsa çalışan sunucuyu durdur
    try {
      execFileSync(desktopExe, ['--stop'], { encoding: 'utf8', windowsHide: true });
    } catch (_) {
      // ignore
    }

    // Yabancı (değerlendirici olmayan) bir HTTP sunucusu başlatarak portu meşgul et
    const foreignServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', service: 'foreign-non-evaluator-service' }));
    });

    const occupiedPort = await new Promise((resolve, reject) => {
      foreignServer.once('error', reject);
      foreignServer.listen({ port: 0, host: '127.0.0.1', exclusive: true }, () => {
        resolve(foreignServer.address().port);
      });
    });

    // Temp dizinine farklı bir PID'e ait eski (stale) runtime kaydı yaz
    const runtimePath = path.join(os.tmpdir(), 'tubitak1001-sinav-runtime.json');
    fs.writeFileSync(
      runtimePath,
      JSON.stringify({
        pid: 999999,
        port: occupiedPort,
        preferredPort: occupiedPort,
        url: `http://localhost:${occupiedPort}`,
        startedAt: Date.now() - 60000
      }),
      'utf8'
    );

    let fallbackPid = 0;

    try {
      // 1. İlk çalıştırma: occupiedPort yabancı servise ait olduğu için yeni sunucu yedek porta geçmeli
      const launch1Raw = execFileSync(
        desktopExe,
        ['--force-launch', '--no-browser', `--port=${occupiedPort}`],
        { cwd: os.tmpdir(), encoding: 'utf8', windowsHide: true }
      ).trim();
      const launch1 = JSON.parse(launch1Raw);
      expect(launch1.ok).toBe(true);
      expect(launch1.mode).toBe('started-new-server');
      expect(launch1.port).toBeGreaterThan(0);
      expect(launch1.port).not.toBe(occupiedPort);
      expect(launch1.pid).toBeGreaterThan(0);
      fallbackPid = launch1.pid;

      // Yedek porttaki gerçek değerlendirici sunucusunun sağlığını doğrula
      const healthRes = await fetch(`http://127.0.0.1:${launch1.port}/api/health`);
      expect(healthRes.status).toBe(200);
      const healthBody = await healthRes.json();
      expect(healthBody.service).toBe('vision-rag-exam-evaluator');

      // 2. İkinci çalıştırma: occupiedPort hâlâ yabancı serviste olmasına rağmen yedek porttaki sunucuyu yeniden kullanmalı
      const launch2Raw = execFileSync(
        desktopExe,
        ['--force-launch', '--no-browser', `--port=${occupiedPort}`],
        { cwd: os.tmpdir(), encoding: 'utf8', windowsHide: true }
      ).trim();
      const launch2 = JSON.parse(launch2Raw);
      expect(launch2.ok).toBe(true);
      expect(launch2.mode).toBe('reused-existing-server');
      expect(launch2.port).toBe(launch1.port);

      // 3. Farklı bir açık port (--port=43899) istendiğinde temp'teki eski sağlıklı sunucu portunu yanlışlıkla döndürmemeli
      const explicitOtherPort = 43899;
      const launch3Raw = execFileSync(
        desktopExe,
        ['--force-launch', '--no-browser', `--port=${explicitOtherPort}`],
        { cwd: os.tmpdir(), encoding: 'utf8', windowsHide: true }
      ).trim();
      const launch3 = JSON.parse(launch3Raw);
      try {
        expect(launch3.ok).toBe(true);
        expect(launch3.mode).toBe('started-new-server');
        expect(launch3.port).toBe(explicitOtherPort);
        expect(launch3.pid).not.toBe(fallbackPid);
      } finally {
        if (launch3.pid > 0) {
          try {
            process.kill(launch3.pid);
          } catch (_) {
            // ignore
          }
        }
      }
    } finally {
      try {
        execFileSync(desktopExe, ['--stop'], { encoding: 'utf8', windowsHide: true });
      } catch (_) {
        // ignore
      }
      if (fallbackPid > 0) {
        try {
          process.kill(fallbackPid);
        } catch (_) {
          // already stopped
        }
      }
      await new Promise((resolve) => foreignServer.close(() => resolve()));
    }
  }, 25000);
});

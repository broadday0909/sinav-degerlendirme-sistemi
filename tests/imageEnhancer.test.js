import { describe, it, expect, afterAll } from 'vitest';
const request = require('supertest');
const sharp = require('sharp');
const app = require('../src/app');
const {
  enhanceExamImage,
  previewEnhancement,
  estimateSkewAngle,
  validateCropOptions
} = require('../src/services/imageEnhancer');
const {
  extractTextFromExamImage,
  extractExamContent,
  terminateOcrWorker
} = require('../src/services/visionExtractor');

/**
 * Yardımcı: Belirtilen genişlik, yükseklik ve metin satırları ile test görseli üretir.
 */
async function createTestImage(width = 400, height = 300, lines = ['Test Sınav Kağıdı']) {
  const textElements = lines
    .map((line, idx) => {
      const y = 40 + idx * 35;
      return `<text x="20" y="${y}" font-family="sans-serif" font-size="20" fill="black">${line}</text>`;
    })
    .join('\n');

  const svg = `
    <svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="#ffffff"/>
      ${textElements}
    </svg>
  `;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

/**
 * Yardımcı: Eğim tespiti için belirgin yatay metin çizgileri olan sınav kağıdı görseli üretir.
 */
async function createSkewTestImage(skewAngle = 0) {
  const lines = [
    '<rect x="30" y="30" width="340" height="15" fill="#000000"/>',
    '<rect x="30" y="60" width="280" height="15" fill="#000000"/>',
    '<rect x="30" y="90" width="320" height="15" fill="#000000"/>',
    '<rect x="30" y="120" width="350" height="15" fill="#000000"/>',
    '<rect x="30" y="150" width="260" height="15" fill="#000000"/>',
    '<rect x="30" y="180" width="310" height="15" fill="#000000"/>',
    '<rect x="30" y="210" width="330" height="15" fill="#000000"/>',
    '<rect x="30" y="240" width="290" height="15" fill="#000000"/>'
  ];

  const svg = `
    <svg width="400" height="300" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="#ffffff"/>
      ${lines.join('\n')}
    </svg>
  `;

  let pipeline = sharp(Buffer.from(svg));
  if (skewAngle !== 0) {
    pipeline = pipeline.rotate(skewAngle, { background: '#ffffff' });
  }
  return pipeline.png().toBuffer();
}

afterAll(async () => {
  await terminateOcrWorker();
});

describe('1. imageEnhancer Birim Testleri (Sharp Çekirdek İşlemleri)', () => {
  it('90, 180 ve 270 derece ortogonal döndürme işlemlerini boyutları transpoze ederek hatasız uygulamalıdır', async () => {
    const original = await createTestImage(400, 250);

    // 90 derece döndürme: 400x250 -> 250x400
    const res90 = await enhanceExamImage(original, { rotateAngle: 90 });
    expect(res90.metadata.width).toBe(250);
    expect(res90.metadata.height).toBe(400);
    expect(res90.metadata.appliedOperations).toContain('rotate(90°)');

    // 180 derece döndürme: 400x250 -> 400x250
    const res180 = await enhanceExamImage(original, { rotateAngle: 180 });
    expect(res180.metadata.width).toBe(400);
    expect(res180.metadata.height).toBe(250);
    expect(res180.metadata.appliedOperations).toContain('rotate(180°)');

    // 270 derece döndürme: 400x250 -> 250x400
    const res270 = await enhanceExamImage(original, { rotateAngle: 270 });
    expect(res270.metadata.width).toBe(250);
    expect(res270.metadata.height).toBe(400);
    expect(res270.metadata.appliedOperations).toContain('rotate(270°)');
  });

  it('Serbest açılı (örn. 15°) döndürmede tuvali genişletip beyaz (#ffffff) arka plan ile doldurmalıdır', async () => {
    const original = await createTestImage(300, 200);
    const res15 = await enhanceExamImage(original, { rotateAngle: 15, background: '#ffffff' });

    // Tuval genişlemelidir
    expect(res15.metadata.width).toBeGreaterThan(300);
    expect(res15.metadata.height).toBeGreaterThan(200);
    expect(res15.metadata.appliedOperations).toContain('rotate(15°)');

    // Köşe pikselleri beyaz olmalıdır
    const raw = await sharp(res15.enhancedBuffer).raw().toBuffer({ resolveWithObject: true });
    const { width, channels } = raw.info;
    const cornerR = raw.data[0];
    const cornerG = raw.data[1];
    const cornerB = raw.data[2];
    expect(cornerR).toBeGreaterThanOrEqual(250);
    expect(cornerG).toBeGreaterThanOrEqual(250);
    expect(cornerB).toBeGreaterThanOrEqual(250);
  });

  it('Geçerli koordinatlarla kırpma (crop) işlemini doğru boyutlarda gerçekleştirmelidir', async () => {
    const original = await createTestImage(500, 400);
    const cropOpts = { left: 50, top: 40, width: 300, height: 200 };

    const cropped = await enhanceExamImage(original, { crop: cropOpts });
    expect(cropped.metadata.width).toBe(300);
    expect(cropped.metadata.height).toBe(200);
    expect(cropped.metadata.appliedOperations).toContain('crop(300x200)');
  });

  it('Döndürme sonrası kırpma yapıldığında yeni boyutlar üzerinden kırpmalıdır', async () => {
    // Orijinal 400x200 -> 90 derece döndürülünce 200x400 olur
    const original = await createTestImage(400, 200);
    const result = await enhanceExamImage(original, {
      rotateAngle: 90,
      crop: { left: 10, top: 10, width: 150, height: 250 }
    });

    expect(result.metadata.width).toBe(150);
    expect(result.metadata.height).toBe(250);
    expect(result.metadata.appliedOperations).toContain('rotate(90°)');
    expect(result.metadata.appliedOperations).toContain('crop(150x250)');
  });

  it('Kırpma parametreleri geçersiz veya sınır dışı olduğunda açıklayıcı Türkçe hata fırlatmalıdır', async () => {
    const original = await createTestImage(300, 200);

    // Görsel sınırlarını aşan kırpma
    await expect(
      enhanceExamImage(original, { crop: { left: 250, top: 0, width: 100, height: 50 } })
    ).rejects.toThrow(/Kırpma alanı görsel sınırlarını aşıyor/);

    // Negatif koordinatlar
    await expect(
      enhanceExamImage(original, { crop: { left: -10, top: 10, width: 50, height: 50 } })
    ).rejects.toThrow(/Kırpma başlangıç koordinatları negatif olamaz/);

    // Sıfır veya negatif boyutlar
    await expect(
      enhanceExamImage(original, { crop: { left: 10, top: 10, width: 0, height: 50 } })
    ).rejects.toThrow(/Kırpma genişliği ve yüksekliği sıfırdan büyük olmalıdır/);

    // Nesne olmayan kırpma parametresi
    await expect(
      enhanceExamImage(original, { crop: 'invalid-crop' })
    ).rejects.toThrow(/Kırpma parametreleri \(crop\) bir nesne olmalıdır/);
  });

  it('validateCropOptions doğrudan çağrıldığında parametreleri doğrulamalıdır', () => {
    const valid = validateCropOptions({ left: '10', top: '20', width: '100', height: '150' }, { width: 200, height: 300 });
    expect(valid).toEqual({ left: 10, top: 20, width: 100, height: 150 });

    expect(() => validateCropOptions(null, { width: 100, height: 100 })).toThrow();
    expect(() => validateCropOptions({ left: 'abc', top: 0, width: 10, height: 10 }, { width: 100, height: 100 })).toThrow();
  });

  it('Parlaklık, kontrast ve normalize işlemlerini piksel değerlerine uygulamalıdır', async () => {
    const original = await createTestImage(200, 200, ['Kontrast Testi']);
    const enhanced = await enhanceExamImage(original, {
      brightness: 1.2,
      contrast: 1.3,
      normalize: true
    });

    expect(enhanced.metadata.appliedOperations).toContain('brightness(1.2)');
    expect(enhanced.metadata.appliedOperations).toContain('contrast(1.3)');
    expect(enhanced.metadata.appliedOperations).toContain('normalize');
    expect(enhanced.enhancedBuffer.length).toBeGreaterThan(0);
  });

  it('CLAHE (Contrast Limited Adaptive Histogram Equalization) varsayılan ve özel parametrelerle uygulanabilmelidir', async () => {
    const original = await createTestImage(200, 200, ['CLAHE Testi']);

    // Varsayılan CLAHE (clahe: true)
    const resDefault = await enhanceExamImage(original, { clahe: true });
    expect(resDefault.metadata.appliedOperations.some((op) => op.startsWith('clahe'))).toBe(true);

    // Özel CLAHE parametreleri
    const resCustom = await enhanceExamImage(original, {
      clahe: { width: 4, height: 4, maxSlope: 4 }
    });
    expect(resCustom.metadata.appliedOperations).toContain('clahe(4x4, slope:4)');
  });

  it('Kenar boşluklarını kırpma (trim) işlemi beyaz kenarları başarıyla temizlemelidir', async () => {
    // 300x300 beyaz alan içinde ortada 100x100 siyah kutu (kenarlarda 100px beyaz boşluk)
    const svg = `
      <svg width="300" height="300" xmlns="http://www.w3.org/2000/svg">
        <rect width="100%" height="100%" fill="#ffffff"/>
        <rect x="100" y="100" width="100" height="100" fill="#000000"/>
      </svg>
    `;
    const borderedBuf = await sharp(Buffer.from(svg)).png().toBuffer();

    const trimmed = await enhanceExamImage(borderedBuf, { trim: true });
    expect(trimmed.metadata.width).toBeLessThanOrEqual(105);
    expect(trimmed.metadata.height).toBeLessThanOrEqual(105);
    expect(trimmed.metadata.appliedOperations).toContain('trim');
  });

  it('Görseli gri tonlama ve siyah-beyaz binarize eşiklemeden geçirmelidir', async () => {
    const original = await createTestImage(200, 200, ['Binarize Testi']);
    const binarized = await enhanceExamImage(original, { binarize: 128, format: 'png' });

    expect(binarized.metadata.appliedOperations).toContain('binarize(128)');

    // Binarize edilmiş görselde pikseller 0 veya 255 olmalıdır
    const raw = await sharp(binarized.enhancedBuffer).raw().toBuffer();
    const uniqueValues = new Set();
    for (let i = 0; i < Math.min(raw.length, 1000); i++) {
      uniqueValues.add(raw[i]);
    }
    // Sadece 0 ve 255 (veya tek renk) olmalı
    for (const v of uniqueValues) {
      expect([0, 255]).toContain(v);
    }
  });

  it('Eğimli taranmış sınav kağıdında autoDeskew ile eğim açısını tespit edip düzeltmelidir', async () => {
    // +4 derece eğilmiş sınav kağıdı görseli
    const skewedImage = await createSkewTestImage(4);

    // estimateSkewAngle doğrudan çağrısı
    const detectedAngle = await estimateSkewAngle(skewedImage);
    // 4 derece eğilmiş görseli düzeltmek için -4 civarında açı tespit etmeli
    expect(detectedAngle).toBeLessThanOrEqual(-2);
    expect(detectedAngle).toBeGreaterThanOrEqual(-6);

    // enhanceExamImage ile autoDeskew
    const enhanced = await enhanceExamImage(skewedImage, { autoDeskew: true });
    expect(enhanced.metadata.appliedOperations.some((op) => op.startsWith('autoDeskew'))).toBe(true);
  });

  it('Düz ve eğimsiz kağıtta ölü bölge (deadband) nedeniyle gereksiz autoDeskew uygulamamalıdır', async () => {
    const uprightImage = await createSkewTestImage(0);
    const angle = await estimateSkewAngle(uprightImage);
    expect(angle).toBe(0);

    const res = await enhanceExamImage(uprightImage, { autoDeskew: true });
    // 0 derece olduğunda rotate uygulanmaz
    expect(res.metadata.appliedOperations.some((op) => op.startsWith('autoDeskew'))).toBe(false);
  });

  it('Boş (0 byte), null, tanımsız veya bozuk görsel tamponlarında açıklayıcı hata fırlatmalıdır', async () => {
    await expect(enhanceExamImage(null)).rejects.toThrow(/Geçersiz veya boş görsel verisi/);
    await expect(enhanceExamImage(undefined)).rejects.toThrow(/Geçersiz veya boş görsel verisi/);
    await expect(enhanceExamImage(Buffer.alloc(0))).rejects.toThrow(/Geçersiz veya boş görsel verisi/);
    await expect(enhanceExamImage(Buffer.from('bu bir fotograf degil'))).rejects.toThrow(
      /Görsel dosyası okunamadı veya format desteklenmiyor/
    );
  });

  it('PNG ve JPEG çıktı formatlarını desteklemeli ve doğru formatı üretmelidir', async () => {
    const original = await createTestImage(200, 200);

    const pngRes = await enhanceExamImage(original, { format: 'png' });
    expect(pngRes.metadata.format).toBe('png');

    const jpegRes = await enhanceExamImage(original, { format: 'jpeg' });
    expect(jpegRes.metadata.format).toBe('jpeg');
  });
});

describe('2. Önizleme Üretimi (previewEnhancement)', () => {
  it('Hafif Data URL (Base64) formatında önizleme üretmeli ve boyut sınırlarına uymalıdır', async () => {
    const largeOriginal = await createTestImage(1200, 900, ['Büyük Görsel Önizleme']);
    const preview = await previewEnhancement(largeOriginal, {
      rotateAngle: 90,
      previewMaxWidth: 600,
      previewMaxHeight: 600
    });

    expect(preview.dataUrl).toMatch(/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+/);
    expect(preview.width).toBeLessThanOrEqual(600);
    expect(preview.height).toBeLessThanOrEqual(600);
    expect(preview.appliedOperations).toContain('rotate(90°)');
    expect(preview.format).toBe('jpeg');
  });
});

describe('3. POST /api/image/enhance API Uç Noktası Testleri', () => {
  it('image form-data alanıyla yüklenen görseli döndürüp ikili tampon ve başlıklarla döndürmelidir', async () => {
    const sample = await createTestImage(300, 200);

    const res = await request(app)
      .post('/api/image/enhance')
      .attach('image', sample, 'sinav.png')
      .field('rotateAngle', '90');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('image/jpeg');
    expect(res.headers['x-image-width']).toBe('200');
    expect(res.headers['x-image-height']).toBe('300');
    expect(JSON.parse(res.headers['x-applied-operations'])).toContain('rotate(90°)');
    expect(res.body).toBeInstanceOf(Buffer);
  });

  it('file alan adıyla yüklenen görseli kırpıp ikili tampon olarak döndürmelidir', async () => {
    const sample = await createTestImage(400, 300);

    const res = await request(app)
      .post('/api/image/enhance')
      .attach('file', sample, 'sinav.png')
      .field('crop', JSON.stringify({ left: 20, top: 20, width: 160, height: 120 }))
      .field('format', 'png');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('image/png');
    expect(res.headers['x-image-width']).toBe('160');
    expect(res.headers['x-image-height']).toBe('120');
  });

  it('options parametresini JSON metni olarak ayrıştırmalı ve geliştirmeleri uygulamalıdır', async () => {
    const sample = await createTestImage(300, 200);

    const res = await request(app)
      .post('/api/image/enhance')
      .attach('image', sample, 'sinav.png')
      .field(
        'options',
        JSON.stringify({
          rotateAngle: 180,
          brightness: 1.1,
          normalize: true
        })
      );

    expect(res.status).toBe(200);
    const ops = JSON.parse(res.headers['x-applied-operations']);
    expect(ops).toContain('rotate(180°)');
    expect(ops).toContain('brightness(1.1)');
    expect(ops).toContain('normalize');
  });

  it('preview=true parametresi ile JSON formatında Data URL önizlemesi döndürmelidir', async () => {
    const sample = await createTestImage(300, 200);

    const res = await request(app)
      .post('/api/image/enhance?preview=true')
      .attach('image', sample, 'sinav.png')
      .field('rotateAngle', '90');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.previewUrl).toMatch(/^data:image\/jpeg;base64,/);
    expect(res.body.metadata.width).toBe(200);
    expect(res.body.metadata.height).toBe(300);
    expect(res.body.metadata.appliedOperations).toContain('rotate(90°)');
  });

  it('Accept: application/json başlığı ile Base64 kodlu JSON yanıtı döndürmelidir', async () => {
    const sample = await createTestImage(300, 200);

    const res = await request(app)
      .post('/api/image/enhance')
      .set('Accept', 'application/json')
      .attach('image', sample, 'sinav.png')
      .field('normalize', 'true');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.enhancedImage).toMatch(/^data:image\/jpeg;base64,/);
    expect(res.body.metadata.appliedOperations).toContain('normalize');
  });

  it('JSON gövdesinde base64 görüntü verisi gönderildiğinde de başarılı olmalıdır', async () => {
    const sample = await createTestImage(200, 150);
    const base64Data = `data:image/png;base64,${sample.toString('base64')}`;

    const res = await request(app)
      .post('/api/image/enhance')
      .send({
        image: base64Data,
        rotateAngle: 90,
        responseType: 'json'
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.metadata.width).toBe(150);
    expect(res.body.metadata.height).toBe(200);
  });

  it('Görsel yüklenmediğinde veya 0 byte dosya gönderildiğinde 400 hatası döndürmelidir', async () => {
    const resNoFile = await request(app)
      .post('/api/image/enhance')
      .field('rotateAngle', '90');

    expect(resNoFile.status).toBe(400);
    expect(resNoFile.body.error).toMatch(/Görüntü dosyası yüklenmedi/);

    const resEmptyFile = await request(app)
      .post('/api/image/enhance')
      .attach('image', Buffer.alloc(0), 'empty.png');

    expect(resEmptyFile.status).toBe(400);
    expect(resEmptyFile.body.error).toMatch(/Görüntü dosyası yüklenmedi/);
  });

  it('Geçersiz kırpma sınırları veya bozuk dosya gönderildiğinde 400 hatası döndürmelidir', async () => {
    const sample = await createTestImage(200, 200);

    const resInvalidCrop = await request(app)
      .post('/api/image/enhance')
      .attach('image', sample, 'sinav.png')
      .field('crop', JSON.stringify({ left: 100, top: 100, width: 200, height: 200 }));

    expect(resInvalidCrop.status).toBe(400);
    expect(resInvalidCrop.body.error).toMatch(/Kırpma alanı görsel sınırlarını aşıyor/);

    const resCorrupt = await request(app)
      .post('/api/image/enhance')
      .attach('image', Buffer.from('bozuk fotograf icerigi'), 'corrupt.jpg');

    expect(resCorrupt.status).toBe(400);
    expect(resCorrupt.body.error).toMatch(/Görsel dosyası okunamadı veya format desteklenmiyor/);
  });
});

describe('4. OCR Entegrasyonu ve Okunabilirlik Doğrulaması', () => {
  it('extractTextFromExamImage çağrısında isteğe bağlı iyileştirme uygulandığında metadata döndürmelidir', async () => {
    const sample = await createTestImage(300, 200, ['Biyoloji Sınav Sorusu']);
    const fileObj = {
      buffer: sample,
      originalname: 'sinav.png',
      mimetype: 'image/png'
    };

    // İyileştirme olmadan
    const resUnenhanced = await extractTextFromExamImage(fileObj, 'Ön Yüz');
    expect(resUnenhanced.enhancement).toBeNull();

    // İyileştirme ile (rotate 180 + normalize)
    const resEnhanced = await extractTextFromExamImage(fileObj, 'Ön Yüz', {
      rotateAngle: 180,
      normalize: true
    });
    expect(resEnhanced.enhancement).not.toBeNull();
    expect(resEnhanced.enhancement.appliedOperations).toContain('rotate(180°)');
    expect(resEnhanced.enhancement.appliedOperations).toContain('normalize');
  });

  it('extractExamContent ile hem Ön Yüz hem Arka Yüz birleşik olarak iyileştirilip ayrıştırılabilmelidir', async () => {
    const front = await createTestImage(500, 300, [
      '1. Soru (50 Puan): Hucre zari nedir?',
      'Cevap: Hucreyi dis ortamdan ayiran secici gecirgen yapidir.'
    ]);
    const back = await createTestImage(500, 300, [
      '2. Soru (50 Puan): Ribozom gorevi nedir?',
      'Cevap: Protein sentezi yapmaktir.'
    ]);

    const result = await extractExamContent(
      {
        frontImage: { buffer: front, originalname: 'on.png', mimetype: 'image/png' },
        backImage: { buffer: back, originalname: 'arka.png', mimetype: 'image/png' }
      },
      { autoEnhance: true }
    );

    expect(result.scannedPages).toHaveLength(2);
    expect(result.scannedPages[0].pageSide).toBe('Ön Yüz');
    expect(result.scannedPages[1].pageSide).toBe('Arka Yüz');
    expect(result.questions).toHaveLength(2);
    expect(result.enhancement.applied).toBe(true);
  });

  it('POST /api/evaluate uç noktasında autoEnhance parametresi gönderildiğinde değerlendirme sonucuna enhancement meta verisi eklenmelidir', async () => {
    const courseNote = 'Fotosentez bitkilerde kloroplast organelinde gerceklesir.';
    const examImage = await createTestImage(600, 250, [
      '1. Soru (100 Puan): Fotosentez nerede gerceklesir?',
      'Cevap: Kloroplast organelinde gerceklesir.'
    ]);

    const res = await request(app)
      .post('/api/evaluate')
      .attach('courseMaterials', Buffer.from(courseNote, 'utf8'), 'ders.txt')
      .attach('frontImage', examImage, 'on_yuz.png')
      .field('autoEnhance', 'true');

    expect(res.status).toBe(200);
    expect(res.body.enhancement).toBeDefined();
    expect(res.body.enhancement.applied).toBe(true);
    expect(res.body.scannedPages[0].enhanced).toBe(true);
  }, 25000);

  it('Yan duran (90° döndürülmüş) sınav kağıdı düzeltildiğinde OCR metin tanıma başarısı artmalıdır', async () => {
    // Okunabilir metin satırları
    const lines = [
      '1. Soru (100 Puan): Isletim sisteminde deadlock nedir?',
      'Cevap: Sureclerin karsilikli olarak birbirini beklemesidir.'
    ];

    // Düz görseli oluştur
    const uprightBuf = await createTestImage(700, 250, lines);

    // 90 derece saat yönünde çevrilmiş (yan duran) görsel
    const rotated90Buf = await sharp(uprightBuf).rotate(90).png().toBuffer();

    const tiltedFile = {
      buffer: rotated90Buf,
      originalname: 'yan_duran_sinav.png',
      mimetype: 'image/png'
    };

    // İyileştirme olmadan OCR: yan durduğu için tesseract Türkçe/İngilizce satırları düzgün okuyamaz (kelimeleri tanıyamaz)
    const unenhancedResult = await extractTextFromExamImage(tiltedFile, 'Ön Yüz');

    // 270° döndürerek (veya -90°) düzeltilmiş görsel ile OCR
    const enhancedResult = await extractTextFromExamImage(tiltedFile, 'Ön Yüz', {
      rotateAngle: 270
    });

    // Yan duran görselde anahtar kelimeler ("deadlock", "sureclerin") tanınamaz
    expect(unenhancedResult.rawText.toLowerCase()).not.toMatch(/deadlock/i);

    // Düzeltilmiş görselde metin "deadlock" ve "surec" kelimelerini başarıyla yakalamalıdır
    expect(enhancedResult.rawText.toLowerCase()).toMatch(/deadlock/i);
    expect(enhancedResult.rawText.toLowerCase()).toMatch(/surec/i);
    if (enhancedResult.confidence !== null && unenhancedResult.confidence !== null) {
      expect(enhancedResult.confidence).toBeGreaterThanOrEqual(unenhancedResult.confidence);
    }
  }, 35000);

  it('extractTextFromExamImage tek başına normalize veya trim seçeneği verildiğinde de iyileştirme hattını çalıştırmalıdır', async () => {
    const sample = await createTestImage(320, 180, ['Normalize Trim Test']);
    const fileObj = {
      buffer: sample,
      originalname: 'norm_trim.png',
      mimetype: 'image/png'
    };

    const normRes = await extractTextFromExamImage(fileObj, 'Ön Yüz', { normalize: true });
    expect(normRes.enhancement).not.toBeNull();
    expect(normRes.enhancement.appliedOperations).toContain('normalize');

    const trimRes = await extractTextFromExamImage(fileObj, 'Ön Yüz', { trim: true });
    expect(trimRes.enhancement).not.toBeNull();
    expect(trimRes.enhancement.appliedOperations).toContain('trim');
  });
});

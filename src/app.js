const path = require('path');
const express = require('express');
const multer = require('multer');
const { evaluateExamSubmission } = require('./services/evaluationService');
const { enhanceExamImage, previewEnhancement } = require('./services/imageEnhancer');
const { getSystemPrompt, setCustomPrompt } = require('./prompts/evaluationPrompt');

const app = express();

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 25 * 1024 * 1024, // 25 MB
    files: 20
  }
});

const COURSE_FIELD_NAMES = new Set([
  'courseMaterials',
  'courseFiles',
  'dersKaynaklari',
  'resources'
]);
const FRONT_IMAGE_FIELD_NAMES = new Set([
  'frontImage',
  'onYuz',
  'front'
]);
const BACK_IMAGE_FIELD_NAMES = new Set([
  'backImage',
  'arkaYuz',
  'back'
]);

app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'vision-rag-exam-evaluator'
  });
});

app.get('/api/prompt', (_req, res) => {
  res.json({
    systemPrompt: getSystemPrompt()
  });
});

app.put('/api/prompt', (req, res) => {
  const { systemPrompt } = req.body || {};
  const updated = setCustomPrompt(systemPrompt);
  res.json({
    status: 'updated',
    systemPrompt: updated
  });
});

/**
 * İstek gövdesinden ve sorgu parametrelerinden görüntü iyileştirme ayarlarını normalize eder.
 */
function parseEnhanceOptions(req) {
  let options = {};

  if (req.body && req.body.options) {
    if (typeof req.body.options === 'string') {
      try {
        options = JSON.parse(req.body.options);
      } catch (_) {
        options = {};
      }
    } else if (typeof req.body.options === 'object') {
      options = { ...req.body.options };
    }
  }

  const source = { ...req.query, ...req.body, ...options };

  // rotateAngle
  if (source.rotateAngle !== undefined && source.rotateAngle !== '') {
    const angle = Number(source.rotateAngle);
    if (!Number.isNaN(angle)) options.rotateAngle = angle;
  }

  // autoDeskew
  if (source.autoDeskew !== undefined) {
    options.autoDeskew = source.autoDeskew === true || source.autoDeskew === 'true' || source.autoDeskew === '1';
  }

  // brightness & contrast
  if (source.brightness !== undefined && source.brightness !== '') {
    const b = Number(source.brightness);
    if (!Number.isNaN(b)) options.brightness = b;
  }
  if (source.contrast !== undefined && source.contrast !== '') {
    const c = Number(source.contrast);
    if (!Number.isNaN(c)) options.contrast = c;
  }

  // normalize & binarize
  if (source.normalize !== undefined) {
    options.normalize = source.normalize === true || source.normalize === 'true' || source.normalize === '1';
  }
  if (source.binarize !== undefined) {
    if (source.binarize === true || source.binarize === 'true' || source.binarize === '1') {
      options.binarize = true;
    } else if (source.binarize === false || source.binarize === 'false' || source.binarize === '0') {
      options.binarize = false;
    } else {
      const num = Number(source.binarize);
      options.binarize = !Number.isNaN(num) ? num : true;
    }
  }

  // clahe
  if (source.clahe !== undefined) {
    if (typeof source.clahe === 'string') {
      if (source.clahe === 'true' || source.clahe === '1') {
        options.clahe = true;
      } else if (source.clahe === 'false' || source.clahe === '0') {
        options.clahe = false;
      } else {
        try {
          options.clahe = JSON.parse(source.clahe);
        } catch (_) {
          options.clahe = true;
        }
      }
    } else {
      options.clahe = source.clahe;
    }
  }

  // trim
  if (source.trim !== undefined) {
    options.trim = source.trim === true || source.trim === 'true' || source.trim === '1';
  }

  // crop
  if (source.crop !== undefined) {
    if (typeof source.crop === 'string') {
      try {
        options.crop = JSON.parse(source.crop);
      } catch (_) {}
    } else if (typeof source.crop === 'object') {
      options.crop = source.crop;
    }
  } else if (
    source.cropLeft !== undefined ||
    source.cropTop !== undefined ||
    source.cropWidth !== undefined ||
    source.cropHeight !== undefined
  ) {
    options.crop = {
      left: parseInt(source.cropLeft || 0, 10),
      top: parseInt(source.cropTop || 0, 10),
      width: parseInt(source.cropWidth || 0, 10),
      height: parseInt(source.cropHeight || 0, 10)
    };
  }

  const isPreview =
    source.preview === true ||
    source.preview === 'true' ||
    source.preview === '1' ||
    req.query.preview === 'true';

  if (source.format && typeof source.format === 'string') {
    options.format = source.format.toLowerCase();
  }

  const responseType = source.responseType || (source.json === 'true' ? 'json' : null);

  return { options, isPreview, responseType };
}

// POST /api/image/enhance — Görsel iyileştirme ve önizleme uç noktası
app.post('/api/image/enhance', (req, res, next) => {
  upload.any()(req, res, async (uploadErr) => {
    if (uploadErr) {
      return res.status(400).json({
        error: `Dosya yükleme hatası: ${uploadErr.message}`
      });
    }

    try {
      let imageBuffer = null;
      const files = Array.isArray(req.files) ? req.files : [];
      const imageFile = files.find((f) => f.fieldname === 'image' || f.fieldname === 'file') || files[0];

      if (imageFile && imageFile.buffer && imageFile.buffer.length > 0) {
        imageBuffer = imageFile.buffer;
      } else if (req.body && (req.body.image || req.body.file || req.body.imageData)) {
        const raw = req.body.image || req.body.file || req.body.imageData;
        if (typeof raw === 'string') {
          const base64Data = raw.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
          imageBuffer = Buffer.from(base64Data, 'base64');
        } else if (Buffer.isBuffer(raw)) {
          imageBuffer = raw;
        }
      }

      if (!imageBuffer || imageBuffer.length === 0) {
        return res.status(400).json({
          error: 'Görüntü dosyası yüklenmedi (image veya file alanı gereklidir).'
        });
      }

      const { options, isPreview, responseType } = parseEnhanceOptions(req);

      if (isPreview) {
        const previewResult = await previewEnhancement(imageBuffer, options);
        return res.json({
          success: true,
          previewUrl: previewResult.dataUrl,
          metadata: {
            width: previewResult.width,
            height: previewResult.height,
            format: previewResult.format,
            appliedOperations: previewResult.appliedOperations || []
          }
        });
      }

      const result = await enhanceExamImage(imageBuffer, options);

      const acceptsJson = req.accepts('json') && !req.accepts('image/*');
      if (responseType === 'json' || acceptsJson || req.query.json === 'true') {
        return res.json({
          success: true,
          enhancedImage: `data:image/${result.metadata.format};base64,${result.enhancedBuffer.toString('base64')}`,
          metadata: result.metadata
        });
      }

      res.setHeader('Content-Type', `image/${result.metadata.format}`);
      res.setHeader('X-Image-Width', String(result.metadata.width));
      res.setHeader('X-Image-Height', String(result.metadata.height));
      res.setHeader('X-Applied-Operations', JSON.stringify(result.metadata.appliedOperations));
      return res.send(result.enhancedBuffer);
    } catch (err) {
      return res.status(400).json({
        error: err.message || 'Görüntü iyileştirme sırasında bir hata oluştu.'
      });
    }
  });
});

const ENHANCE_FIELD_KEYS = [
  'rotateAngle',
  'brightness',
  'contrast',
  'clahe',
  'crop',
  'autoDeskew',
  'normalize',
  'binarize',
  'trim'
];

/**
 * Tekli ve toplu değerlendirme isteklerindeki iyileştirme ve kaynak modu seçeneklerini ayıklar.
 */
function extractEvaluationRequestOptions(req) {
  const body = req.body || {};
  const query = req.query || {};

  const isAutoEnhance = Boolean(
    body.autoEnhance === 'true' ||
      body.autoEnhance === true ||
      body.autoEnhance === '1' ||
      query.autoEnhance === 'true' ||
      query.autoEnhance === '1'
  );

  let enhancement = null;
  if (body.enhancement) {
    try {
      enhancement = typeof body.enhancement === 'string' ? JSON.parse(body.enhancement) : body.enhancement;
    } catch (_) {}
  } else if (isAutoEnhance) {
    enhancement = { autoDeskew: true, normalize: true };
  } else if (ENHANCE_FIELD_KEYS.some((key) => body[key] !== undefined)) {
    const { options: parsedOpts } = parseEnhanceOptions(req);
    if (Object.keys(parsedOpts).length > 0) {
      enhancement = parsedOpts;
    }
  }

  const rawMode = body.evaluationMode || query.evaluationMode || '';
  const evaluationMode = String(rawMode).trim().toLowerCase() === 'hybrid' ? 'hybrid' : 'strict';

  return {
    autoEnhance: isAutoEnhance,
    enhancement,
    evaluationMode
  };
}

function sendCsvAttachment(res, csvContent, fileName = 'sinif_not_listesi.csv') {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  return res.status(200).send(csvContent);
}

app.post('/api/evaluate', (req, res, next) => {
  upload.any()(req, res, async (uploadErr) => {
    if (uploadErr) {
      return res.status(400).json({
        error: `Dosya yükleme hatası: ${uploadErr.message}`
      });
    }

    try {
      const files = Array.isArray(req.files) ? req.files : [];
      const courseFiles = [];
      let frontImage = null;
      let backImage = null;

      for (const file of files) {
        if (COURSE_FIELD_NAMES.has(file.fieldname)) {
          courseFiles.push(file);
        } else if (FRONT_IMAGE_FIELD_NAMES.has(file.fieldname)) {
          frontImage = file;
        } else if (BACK_IMAGE_FIELD_NAMES.has(file.fieldname)) {
          backImage = file;
        } else {
          return res.status(400).json({
            error: `Geçersiz girdi alanı: "${file.fieldname}". Sistem sadece 3 girdi alanını kabul eder (courseMaterials, frontImage, backImage).`
          });
        }
      }

      const evalOptions = extractEvaluationRequestOptions(req);
      const result = await evaluateExamSubmission({
        courseFiles,
        frontImage,
        backImage,
        options: evalOptions
      });

      return res.json(result);
    } catch (err) {
      return next(err);
    }
  });
});

// =========================================================================
// Milestone 3 (R1): Toplu Sınav Kağıdı Değerlendirme (Batch Evaluation)
// =========================================================================

const uploadBatch = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 50 * 1024 * 1024, // 50 MB
    files: 250
  }
});

let _batchService = null;
function getBatchService() {
  if (_batchService) return _batchService;
  try {
    _batchService = require('./services/batchService');
  } catch (_) {
    try {
      _batchService = require('./services/batchEvaluation');
    } catch (_) {
      _batchService = null;
    }
  }
  return _batchService;
}

app.post('/api/evaluate/batch', (req, res, next) => {
  uploadBatch.any()(req, res, async (uploadErr) => {
    if (uploadErr) {
      return res.status(400).json({
        error: `Dosya yükleme hatası: ${uploadErr.message}`
      });
    }

    try {
      const batchService = getBatchService();
      if (!batchService || typeof batchService.evaluateBatchSubmissions !== 'function') {
        return res.status(500).json({ error: 'Toplu değerlendirme servisi kullanılamıyor.' });
      }

      const files = Array.isArray(req.files) ? req.files : [];
      const courseFiles = [];
      const papers = [];
      const zipBuffers = [];

      for (const file of files) {
        const field = (file.fieldname || '').toLowerCase();
        const ext = path.extname(file.originalname || '').toLowerCase();

        if (
          COURSE_FIELD_NAMES.has(file.fieldname) ||
          field.includes('course') ||
          field.includes('ders') ||
          field.includes('kaynak') ||
          field.includes('resource') ||
          ext === '.docx' ||
          ext === '.pdf' ||
          ext === '.txt'
        ) {
          courseFiles.push(file);
        } else if (field.includes('zip') || field.includes('archive') || ext === '.zip') {
          if (file.buffer) {
            zipBuffers.push(file.buffer);
          }
        } else {
          papers.push({
            fileName: file.originalname,
            frontImageBuffer: file.buffer,
            mimetype: file.mimetype
          });
        }
      }

      // JSON / Base64 desteği
      if (req.body) {
        if (Array.isArray(req.body.courseFiles)) {
          for (const cf of req.body.courseFiles) {
            if (cf.buffer) {
              courseFiles.push(cf);
            } else if (cf.base64) {
              courseFiles.push({
                originalname: cf.originalname || cf.fileName || 'course.docx',
                buffer: Buffer.from(cf.base64, 'base64')
              });
            }
          }
        }
        if (Array.isArray(req.body.papers)) {
          for (const p of req.body.papers) {
            const fBuf =
              p.frontImageBuffer ||
              (p.frontImageBase64 ? Buffer.from(p.frontImageBase64, 'base64') : null) ||
              (p.base64 ? Buffer.from(p.base64, 'base64') : null);
            const bBuf =
              p.backImageBuffer ||
              (p.backImageBase64 ? Buffer.from(p.backImageBase64, 'base64') : null);
            if (fBuf) {
              papers.push({
                fileName: p.fileName || p.originalname || 'paper.png',
                frontImageBuffer: fBuf,
                backImageBuffer: bBuf
              });
            }
          }
        }
        if (req.body.zipBuffer) {
          zipBuffers.push(
            Buffer.isBuffer(req.body.zipBuffer)
              ? req.body.zipBuffer
              : Buffer.from(req.body.zipBuffer, 'base64')
          );
        }
        if (Array.isArray(req.body.zipBuffers)) {
          for (const zb of req.body.zipBuffers) {
            if (!zb) continue;
            zipBuffers.push(Buffer.isBuffer(zb) ? zb : Buffer.from(zb, 'base64'));
          }
        }
      }

      const evalOptions = extractEvaluationRequestOptions(req);
      const batchTitle = (req.body && (req.body.title || req.body.examTitle)) || req.query.title;
      const batchOptions = {
        ...evalOptions,
        title: batchTitle,
        examTitle: batchTitle
      };

      if (papers.length === 0 && zipBuffers.length === 0) {
        return res.status(400).json({
          error: 'Değerlendirilecek en az bir sınav kağıdı yüklenmelidir (boş kağıt listesi).'
        });
      }

      const result = await batchService.evaluateBatchSubmissions({
        courseFiles,
        papers,
        zipBuffer: zipBuffers[0] || null,
        zipBuffers,
        options: batchOptions
      });

      // Otomatik SQLite geçmiş kaydı
      const storage = getHistoryStorage();
      if (storage && typeof storage.saveExamEvaluation === 'function') {
        try {
          const examId = await storage.saveExamEvaluation({
            title: result.examTitle,
            courseMaterials: result.courseMaterials,
            gradeList: result
          });
          result.id = examId;
          result.examId = examId;
        } catch (_) {}
      }

      // ?format=csv sorgu parametresi kontrolü
      if (req.query.format === 'csv' || req.headers.accept === 'text/csv') {
        return sendCsvAttachment(res, batchService.exportGradeListToCsv(result));
      }

      return res.status(200).json(result);
    } catch (err) {
      return next(err);
    }
  });
});

// =========================================================================
// Milestone 2 (R3): Değerlendirme Geçmişi (Evaluation History & Persistence)
// =========================================================================

let _historyStorage = null;
function getHistoryStorage() {
  if (_historyStorage) return _historyStorage;
  try {
    _historyStorage = require('./services/historyStorage');
  } catch (_) {
    try {
      _historyStorage = require('./services/historyStore');
    } catch (_) {
      _historyStorage = null;
    }
  }
  return _historyStorage;
}

/**
 * GET /api/history — Kaydedilmiş geçmiş sınav değerlendirmelerini listeler
 */
app.get('/api/history', async (req, res, next) => {
  try {
    const storage = getHistoryStorage();
    if (!storage || typeof storage.listPastExams !== 'function') {
      return res.status(500).json({ error: 'Değerlendirme geçmişi servisi kullanılamıyor.' });
    }
    const exams = await storage.listPastExams({
      q: req.query && typeof req.query.q === 'string' ? req.query.q : '',
      sort: req.query && typeof req.query.sort === 'string' ? req.query.sort : 'newest'
    });
    return res.json(exams);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/history/:id — Belirtilen sınavın tüm detaylarını döner
 */
app.get('/api/history/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    const storage = getHistoryStorage();
    if (!storage || typeof storage.getExamDetails !== 'function') {
      return res.status(500).json({ error: 'Değerlendirme geçmişi servisi kullanılamıyor.' });
    }
    const exam = await storage.getExamDetails(id);
    if (!exam || exam.found === false) {
      return res.status(404).json({
        error: 'Sınav kaydı bulunamadı.',
        found: false
      });
    }
    return res.json(exam);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/history/:id/csv — Kaydedilmiş sınavı UTF-8 BOM CSV (Sınıf Not Listesi) olarak indirir
 */
app.get('/api/history/:id/csv', async (req, res, next) => {
  try {
    const { id } = req.params;
    const storage = getHistoryStorage();
    const batchService = getBatchService();
    if (!storage || typeof storage.getExamDetails !== 'function') {
      return res.status(500).json({ error: 'Değerlendirme geçmişi servisi kullanılamıyor.' });
    }
    if (!batchService || typeof batchService.exportGradeListToCsv !== 'function') {
      return res.status(500).json({ error: 'CSV dışa aktarma servisi kullanılamıyor.' });
    }
    const exam = await storage.getExamDetails(id);
    if (!exam || exam.found === false) {
      return res.status(404).json({
        error: 'Sınav kaydı bulunamadı.',
        found: false
      });
    }
    return sendCsvAttachment(res, batchService.exportGradeListToCsv(exam));
  } catch (err) {
    return next(err);
  }
});

/**
 * DELETE /api/history/:id — Sınav kaydını ve bağlı tüm verileri kalıcı olarak siler
 */
app.delete('/api/history/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    const storage = getHistoryStorage();
    if (!storage || typeof storage.deleteExamRecord !== 'function') {
      return res.status(500).json({ error: 'Değerlendirme geçmişi servisi kullanılamıyor.' });
    }
    const result = await storage.deleteExamRecord(id);
    if (!result || result.found === false || result.deleted === false) {
      return res.status(404).json({
        error: 'Silinecek sınav kaydı bulunamadı.',
        success: false,
        found: false
      });
    }
    return res.json({
      success: true,
      message: 'Sınav kaydı ve ilişkili tüm alt değerlendirmeler başarıyla silindi.',
      id
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * PATCH /api/history/:examId/evaluations/:evaluationId/questions/:questionNumber
 * Öğretmenin manuel puan düzeltmesi ve yorum eklemesi (otomatik yeniden hesaplama ile)
 */
app.patch('/api/history/:examId/evaluations/:evaluationId/questions/:questionNumber', async (req, res, next) => {
  try {
    const { examId, evaluationId, questionNumber } = req.params;
    const storage = getHistoryStorage();
    if (!storage || typeof storage.updateQuestionEvaluationOverride !== 'function') {
      return res.status(500).json({ error: 'Değerlendirme geçmişi servisi kullanılamıyor.' });
    }
    const body = req.body || {};
    const updated = await storage.updateQuestionEvaluationOverride({
      examId,
      evaluationId,
      questionNumber: Number(questionNumber),
      awardedPoints: body.awardedPoints,
      teacherNote: body.teacherNote
    });
    if (!updated) {
      return res.status(404).json({ error: 'Güncellenecek soru değerlendirmesi bulunamadı.', found: false });
    }
    return res.json({ success: true, ...updated });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/history — Sınav değerlendirme kaydı oluşturma
 */
app.post('/api/history', async (req, res, next) => {
  try {
    const storage = getHistoryStorage();
    if (!storage || typeof storage.saveExamEvaluation !== 'function') {
      return res.status(500).json({ error: 'Değerlendirme geçmişi servisi kullanılamıyor.' });
    }
    const examId = await storage.saveExamEvaluation(req.body || {});
    return res.status(201).json({ success: true, examId });
  } catch (err) {
    return next(err);
  }
});

// =========================================================================
// Milestone 4 (R4): Soru Bazlı Analiz ve SVG Grafikler (Analytics & Charts)
// =========================================================================

let _analyticsService = null;
function getAnalyticsService() {
  if (_analyticsService) return _analyticsService;
  try {
    _analyticsService = require('./services/analyticsService');
  } catch (_) {
    _analyticsService = null;
  }
  return _analyticsService;
}

let _chartGenerator = null;
function getChartGenerator() {
  if (_chartGenerator) return _chartGenerator;
  try {
    _chartGenerator = require('./services/chartGenerator');
  } catch (_) {
    _chartGenerator = null;
  }
  return _chartGenerator;
}

function buildAnalysisPayload(examOrGradeList, examId = null) {
  const analyticsService = getAnalyticsService();
  const chartGenerator = getChartGenerator();
  if (!analyticsService || typeof analyticsService.computeExamAnalytics !== 'function') {
    throw new Error('Analiz servisi kullanılamıyor.');
  }

  const analytics = analyticsService.computeExamAnalytics(examOrGradeList);
  const charts = {};
  if (chartGenerator) {
    if (typeof chartGenerator.generateQuestionSuccessChartSvg === 'function') {
      charts.questionSuccessSvg = chartGenerator.generateQuestionSuccessChartSvg(analytics.questionStats);
    }
    if (typeof chartGenerator.generateMissingConceptsChartSvg === 'function') {
      charts.missingConceptsSvg = chartGenerator.generateMissingConceptsChartSvg(analytics.missingConcepts);
    }
  }

  return {
    ...(examId ? { examId } : {}),
    ...analytics,
    charts
  };
}

/**
 * GET /api/analysis/:examId — Kayıtlı sınav için soru bazlı analiz raporu ve SVG grafikler döner
 */
app.get('/api/analysis/:examId', async (req, res, next) => {
  try {
    const { examId } = req.params;
    const storage = getHistoryStorage();
    if (!storage || typeof storage.getExamDetails !== 'function') {
      return res.status(500).json({ error: 'Değerlendirme geçmişi servisi kullanılamıyor.' });
    }

    const exam = await storage.getExamDetails(examId);
    if (!exam || exam.found === false) {
      return res.status(404).json({
        error: 'Analiz edilecek sınav kaydı bulunamadı.',
        found: false
      });
    }

    const payload = buildAnalysisPayload(exam, examId);
    return res.json(payload);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/analysis — Gönderilen sınıf not listesi veya sınav verisinden anlık analiz ve SVG grafikleri üretir
 */
app.post('/api/analysis', (req, res, next) => {
  try {
    const body = req.body || {};
    const source = body.gradeList || body;
    const payload = buildAnalysisPayload(source, body.examId || null);
    return res.json(payload);
  } catch (err) {
    return next(err);
  }
});

// Genel hata yakalayıcı
app.use((err, _req, res, _next) => {
  const message = err && err.message ? err.message : 'Değerlendirme sırasında beklenmeyen bir hata oluştu.';
  res.status(400).json({
    error: message
  });
});

module.exports = app;

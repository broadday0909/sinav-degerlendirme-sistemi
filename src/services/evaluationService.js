const sharp = require('sharp');
const { parseAllCourseDocuments } = require('./documentParser');
const {
  buildRagIndex,
  retrieveRelevantChunks,
  checkQuestionSourceGrounding,
  evaluateQuestionWithStrictRag,
  questionClassifier
} = require('./ragEngine');
const {
  validateExamImageFile,
  extractTextFromExamImage,
  parseQuestionsFromOcrText
} = require('./visionExtractor');
const { enhanceExamImage } = require('./imageEnhancer');
const {
  getSystemPrompt,
  buildEvaluationUserPrompt,
  normalizeEvaluationMode
} = require('../prompts/evaluationPrompt');

let lastFailedApiKey = null;

async function fetchJsonWithTimeoutRetry(url, fetchOpts, timeoutMs = 25000, maxRetries = 1) {
  let attempt = 0;
  while (attempt <= maxRetries) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, { ...fetchOpts, signal: controller.signal });
      clearTimeout(timeout);
      if (
        !response.ok &&
        attempt < maxRetries &&
        (response.status === 429 || response.status >= 500)
      ) {
        attempt++;
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }
      return response;
    } catch (err) {
      clearTimeout(timeout);
      if (attempt < maxRetries) {
        attempt++;
        await new Promise((r) => setTimeout(r, 300));
        continue;
      }
      throw err;
    }
  }
  return null;
}

/**
 * Gemini veya OpenAI Vision API'si yapılandırılmışsa ve geçerliyse çağırır;
 * aksi halde null döner ve yerel Vision + RAG motoruna devreder.
 */
async function tryRemoteVisionLlm({
  frontImage,
  backImage,
  ragContextText,
  sourceFiles,
  ocrPreviewText,
  evaluationMode = 'strict'
}) {
  const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
  const openaiKey = (process.env.OPENAI_API_KEY || '').trim();
  const configuredTimeout = Number(process.env.VISION_LLM_TIMEOUT_MS);
  const timeoutMs =
    Number.isFinite(configuredTimeout) && configuredTimeout >= 2000 ? configuredTimeout : 25000;

  const systemPrompt = getSystemPrompt(evaluationMode);
  const userPrompt = buildEvaluationUserPrompt({
    ragContextText,
    sourceFiles,
    hasBackImage: Boolean(backImage),
    ocrPreviewText,
    evaluationMode
  });

  // 1. OpenAI Vision (GPT-4o / GPT-4o-mini) kontrolü
  if (openaiKey && openaiKey !== lastFailedApiKey) {
    try {
      const contentParts = [{ type: 'text', text: userPrompt }];
      contentParts.push({
        type: 'image_url',
        image_url: {
          url: `data:${frontImage.mimetype || 'image/png'};base64,${frontImage.buffer.toString('base64')}`
        }
      });
      if (backImage && backImage.buffer) {
        contentParts.push({
          type: 'image_url',
          image_url: {
            url: `data:${backImage.mimetype || 'image/png'};base64,${backImage.buffer.toString('base64')}`
          }
        });
      }

      const response = await fetchJsonWithTimeoutRetry(
        'https://api.openai.com/v1/chat/completions',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${openaiKey}`
          },
          body: JSON.stringify({
            model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
            response_format: { type: 'json_object' },
            temperature: 0.1,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: contentParts }
            ]
          })
        },
        timeoutMs
      );

      if (response && response.ok) {
        const data = await response.json();
        const rawJson = data?.choices?.[0]?.message?.content;
        if (rawJson) {
          return JSON.parse(rawJson);
        }
      } else if (response && (response.status === 401 || response.status === 403)) {
        lastFailedApiKey = openaiKey;
      }
    } catch (_) {
      // Yerel Vision + RAG motoruna geç
    }
  }

  // 2. Google Gemini Vision kontrolü
  if (geminiKey && geminiKey !== lastFailedApiKey) {
    try {
      const parts = [{ text: `${systemPrompt}\n\n${userPrompt}` }];
      parts.push({
        inlineData: {
          mimeType: frontImage.mimetype || 'image/png',
          data: frontImage.buffer.toString('base64')
        }
      });
      if (backImage && backImage.buffer) {
        parts.push({
          inlineData: {
            mimeType: backImage.mimetype || 'image/png',
            data: backImage.buffer.toString('base64')
          }
        });
      }

      const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(
        geminiKey
      )}`;

      const response = await fetchJsonWithTimeoutRetry(
        url,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts }],
            generationConfig: {
              temperature: 0.1,
              responseMimeType: 'application/json'
            }
          })
        },
        timeoutMs
      );

      if (response && response.ok) {
        const data = await response.json();
        const textOut = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (textOut) {
          const cleanJson = textOut.replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim();
          return JSON.parse(cleanJson);
        }
      } else if (response && (response.status === 401 || response.status === 403)) {
        lastFailedApiKey = geminiKey;
      }
    } catch (_) {
      // Yerel Vision + RAG motoruna geç
    }
  }

  return null;
}

/**
 * Uzak Vision LLM çıktısını yüklenen RAG indeksine karşı denetler (Halüsinasyon ve Katı RAG Koruması).
 * - Boş cevaplara puan verilmesini engeller.
 * - Katı (Strict) RAG modunda yüklenen ders kaynaklarında HİÇ yer almayan sorulara LLM'in genel bilgisiyle puan vermesini engeller.
 * - Soru tipi, eksik kavramlar ve kaynak dosya referanslarını doğrular / zenginleştirir.
 */
function verifyAndGroundLlmResult(normalizedResult, ragIndex, parsedDocs = [], evaluationMode = 'strict') {
  if (!normalizedResult || !Array.isArray(normalizedResult.questions) || !ragIndex) {
    return normalizedResult;
  }

  const mode = normalizeEvaluationMode(evaluationMode);
  const validFileNames = (parsedDocs || []).map((d) => d.fileName).filter(Boolean);

  const auditedQuestions = normalizedResult.questions.map((q) => {
    const updated = { ...q };

    // 1. Soru tipini doldur (LLM boş bıraktıysa)
    if (!updated.questionType || !updated.questionTypeLabel) {
      const detected = questionClassifier.detectQuestionType(updated.questionText, {
        questionType: updated.questionType,
        questionNumber: updated.questionNumber
      });
      updated.questionType = detected.type;
      updated.questionTypeLabel = detected.typeLabel;
    }

    // 2. Boş cevap koruması
    const ansTrim = String(updated.studentAnswer || '').trim();
    const isBlank =
      !ansTrim ||
      /^(?:\(cevap boş bırakılmış\)|boş|bos|yok|-+|\.+|cevap\s*yok)$/i.test(ansTrim);
    if (isBlank && updated.awardedPoints > 0) {
      updated.awardedPoints = 0;
      updated.evaluationReasoning = `${updated.evaluationReasoning} [RAG Denetimi: Boş bırakılan cevap 0 puan olarak düzeltildi.]`.trim();
    }

    // 3. Katı (Strict) RAG kaynak bağlılığı halüsinasyon denetimi
    const grounding = checkQuestionSourceGrounding(updated.questionText, ragIndex);
    if (grounding.isMissingInSources) {
      updated.sourceStatus = 'missing_in_sources';
      if (mode === 'strict' && updated.awardedPoints > 0) {
        updated.awardedPoints = 0;
        updated.sourceReference = 'Yüklenen ders kaynaklarında bu konuya ait bilgi bulunamadı.';
        updated.evaluationReasoning =
          'Bu sorunun konusu yüklenen ders kaynaklarında yer almamaktadır. Sadece yüklenen ders kaynaklarına bağlı değerlendirme (RAG) denetimi gereği kaynak dışı bilgilere puan verilmemiştir.';
      } else if (mode === 'hybrid') {
        updated.needsReview = true;
      }
    } else if (
      validFileNames.length > 0 &&
      updated.sourceReference &&
      !validFileNames.some((fn) => updated.sourceReference.includes(fn))
    ) {
      // LLM uydurma bir dosya adı yazdıysa gerçek kaynak dosya adıyla ilişkilendir
      const topChunkFile = grounding.retrievedByQuestion[0]?.chunk?.fileName || validFileNames[0];
      updated.sourceReference = `${topChunkFile} — ${updated.sourceReference}`;
    }

    return updated;
  });

  const totalMaxPoints = auditedQuestions.reduce((sum, q) => sum + q.maxPoints, 0);
  const totalAwardedPoints = auditedQuestions.reduce((sum, q) => sum + q.awardedPoints, 0);
  const needsReviewCount = auditedQuestions.filter((q) => q.needsReview).length;

  return {
    ...normalizedResult,
    questions: auditedQuestions,
    totalAwardedPoints,
    totalMaxPoints,
    needsReviewCount
  };
}

/**
 * LLM veya yerel motor çıktısını normalize eder ve puan toplamlarını doğrular
 */
function normalizeEvaluationResult(rawResult, parsedDocs, scannedPages, evaluationMode = 'strict') {
  const mode = normalizeEvaluationMode(evaluationMode);
  const questions = Array.isArray(rawResult.questions)
    ? rawResult.questions.map((q, idx) => {
        const maxPoints = Math.max(1, Number(q.maxPoints) || 20);
        const awardedPoints = Math.max(0, Math.min(maxPoints, Math.round(Number(q.awardedPoints) || 0)));
        const item = {
          questionNumber: Number(q.questionNumber) || idx + 1,
          pageSide: q.pageSide || 'Ön Yüz',
          questionText: String(q.questionText || `Soru ${idx + 1}`).trim(),
          maxPoints,
          maxPointsLabel: String(q.maxPointsLabel || `${maxPoints} Puan`).trim(),
          studentAnswer: String(q.studentAnswer || '(Cevap boş bırakılmış)').trim(),
          awardedPoints,
          needsReview: Boolean(q.needsReview),
          sourceStatus: q.sourceStatus || 'grounded',
          evaluationMode: q.evaluationMode || mode,
          missingConcepts: Array.isArray(q.missingConcepts) ? q.missingConcepts : [],
          sourceReference: String(
            q.sourceReference || parsedDocs.map((d) => d.fileName).join(', ')
          ).trim(),
          evaluationReasoning: String(
            q.evaluationReasoning || 'Yüklenen ders kaynaklarına göre değerlendirilmiştir.'
          ).trim()
        };
        if (q.questionType) item.questionType = q.questionType;
        if (q.questionTypeLabel) item.questionTypeLabel = q.questionTypeLabel;
        if (Array.isArray(q.conceptWeights)) item.conceptWeights = q.conceptWeights;
        if (typeof q.weightedConceptRecall === 'number') {
          item.weightedConceptRecall = q.weightedConceptRecall;
        }
        if (typeof q.gradingConfidence === 'number') {
          item.gradingConfidence = q.gradingConfidence;
        }
        if (q.diagnostics && typeof q.diagnostics === 'object') {
          item.diagnostics = q.diagnostics;
        }
        return item;
      })
    : [];

  const totalMaxPoints = questions.reduce((sum, q) => sum + q.maxPoints, 0);
  const totalAwardedPoints = questions.reduce((sum, q) => sum + q.awardedPoints, 0);
  const reviewCount = questions.filter((q) => q.needsReview).length;

  return {
    evaluationMode: mode,
    needsReviewCount: reviewCount,
    summary:
      rawResult.summary ||
      (mode === 'hybrid'
        ? `Sınav kağıdı (${scannedPages.map((p) => p.pageSide).join(' + ')}) taranarak toplam ${
            questions.length
          } soru Hibrit Mod (Ders Kaynakları + Genel Akademik Öneri) ile değerlendirilmiştir.${
            reviewCount > 0 ? ` ${reviewCount} soru için akademisyen incelemesi önerilir.` : ''
          }`
        : `Sınav kağıdı (${scannedPages.map((p) => p.pageSide).join(' + ')}) taranarak toplam ${
            questions.length
          } soru tespit edilmiş ve sadece yüklenen ${
            parsedDocs.length
          } ders kaynağına (RAG) bağlı kalınarak değerlendirilmiştir.`),
    totalAwardedPoints,
    totalMaxPoints,
    questions,
    courseMaterials: parsedDocs.map((d) => ({
      fileName: d.fileName,
      fileType: d.fileType,
      sizeBytes: d.sizeBytes
    })),
    scannedPages
  };
}

/**
 * Ana Değerlendirme Servisi (Vision + RAG)
 */
async function evaluateExamSubmission({ courseFiles, frontImage, backImage, options = {} }) {
  const startedAt = Date.now();
  const evaluationMode = normalizeEvaluationMode(options && options.evaluationMode);

  let parsedDocs = options.parsedDocs;
  let ragIndex = options.ragIndex;

  // 1. Girdi doğrulamaları
  if (!parsedDocs || !ragIndex) {
    if (!Array.isArray(courseFiles) || courseFiles.length === 0) {
      throw new Error('Lütfen en az bir ders kaynağı dosyası (PDF, DOCX veya TXT) yükleyiniz.');
    }
    parsedDocs = await parseAllCourseDocuments(courseFiles);
    for (const doc of parsedDocs) {
      if (doc && doc.text) {
        doc.text = doc.text.replace(/\n{2,}(?=(?:cevap|yanıt|yanit|answer)\s*:)/gi, '\n');
      }
    }
    ragIndex = buildRagIndex(parsedDocs);
  }

  if (!frontImage || !frontImage.buffer) {
    throw new Error('Lütfen Sınav Kağıdı - Ön Yüz fotoğrafını yükleyiniz.');
  }

  validateExamImageFile(frontImage, 'Sınav Kağıdı - Ön Yüz');
  if (backImage && backImage.buffer && backImage.buffer.length > 0) {
    validateExamImageFile(backImage, 'Sınav Kağıdı - Arka Yüz');
  }

  // 1.1 Görüntü İyileştirme (Image Enhancement - İsteğe Bağlı)
  const enhanceOpts = options && (
    options.enhancement ||
    (options.autoEnhance ? { autoDeskew: true, normalize: true } : (
      (options.rotateAngle !== undefined || options.brightness !== undefined || options.contrast !== undefined || options.clahe || options.crop || options.autoDeskew || options.binarize || options.normalize || options.trim) ? options : null
    ))
  );
  const hasPerSideEnhance = Boolean(enhanceOpts && typeof enhanceOpts === 'object' && (enhanceOpts.front || enhanceOpts.back));
  const frontEnhanceOpts = hasPerSideEnhance ? (enhanceOpts.front || null) : enhanceOpts;
  const backEnhanceOpts = hasPerSideEnhance ? (enhanceOpts.back || null) : enhanceOpts;

  let activeFrontImage = frontImage;
  let activeBackImage = backImage;
  let frontEnhanceMeta = null;
  let backEnhanceMeta = null;

  if (frontEnhanceOpts) {
    try {
      const frontRes = await enhanceExamImage(frontImage.buffer, frontEnhanceOpts);
      activeFrontImage = {
        ...frontImage,
        buffer: frontRes.enhancedBuffer,
        mimetype: `image/${frontRes.metadata.format}`
      };
      frontEnhanceMeta = frontRes.metadata;
    } catch (err) {
      frontEnhanceMeta = { error: err.message, appliedOperations: ['error-fallback'] };
    }
  }

  if (backEnhanceOpts && backImage && backImage.buffer && backImage.buffer.length > 0) {
    try {
      const backRes = await enhanceExamImage(backImage.buffer, backEnhanceOpts);
      activeBackImage = {
        ...backImage,
        buffer: backRes.enhancedBuffer,
        mimetype: `image/${backRes.metadata.format}`
      };
      backEnhanceMeta = backRes.metadata;
    } catch (err) {
      backEnhanceMeta = { error: err.message, appliedOperations: ['error-fallback'] };
    }
  }

  // 3. Ön Yüz ve (varsa) Arka Yüz görsellerini OCR ile tara
  let frontScan = await extractTextFromExamImage(activeFrontImage, 'Ön Yüz');
  const scannedPages = [
    {
      pageSide: 'Ön Yüz',
      fileName: frontScan.fileName,
      hasText: Boolean(frontScan.rawText),
      rawText: frontScan.rawText,
      enhanced: Boolean(frontEnhanceMeta && frontEnhanceMeta.appliedOperations && frontEnhanceMeta.appliedOperations.length > 0),
      enhancement: frontEnhanceMeta
    }
  ];

  let backScan = null;
  if (activeBackImage && activeBackImage.buffer && activeBackImage.buffer.length > 0) {
    backScan = await extractTextFromExamImage(activeBackImage, 'Arka Yüz');
    scannedPages.push({
      pageSide: 'Arka Yüz',
      fileName: backScan.fileName,
      hasText: Boolean(backScan.rawText),
      rawText: backScan.rawText,
      enhanced: Boolean(backEnhanceMeta && backEnhanceMeta.appliedOperations && backEnhanceMeta.appliedOperations.length > 0),
      enhancement: backEnhanceMeta
    });
  }

  // 4. Ön ve Arka yüzden basılı soruları, puanları ve öğrenci cevaplarını tespit et
  let frontQuestions = parseQuestionsFromOcrText(frontScan.rawText, 'Ön Yüz', 1);

  const scoreOcrCandidate = (scan, qs) => {
    const raw = (scan && scan.rawText) || '';
    const conf = scan && typeof scan.confidence === 'number' ? scan.confidence : 0;
    const hasExamKeywords = /\b(?:soru|question|cevap|yanıt|yanit|puan|öğrenci|ogrenci)\b/i.test(raw);
    const meaningfulWords = raw
      .split(/\s+/)
      .filter((w) => w.replace(/[^a-zA-ZçğıöşüÇĞİÖŞÜ0-9]/g, '').length >= 3).length;
    return (
      qs.length * 45 +
      (hasExamKeywords ? 120 : 0) +
      conf +
      Math.min(100, meaningfulWords * 5)
    );
  };

  const recoverSideOrientation = async ({
    sourceImage,
    currentScan,
    currentQuestions,
    pageSideLabel,
    startQuestionNum,
    scannedPageIdx,
    enabled
  }) => {
    if (!enabled || !sourceImage || !currentScan) {
      return { scan: currentScan, questions: currentQuestions, activeImage: null };
    }
    const needsCheck =
      currentQuestions.length === 0 ||
      (typeof currentScan.confidence === 'number' && currentScan.confidence < 65) ||
      !/\b(?:soru|question|cevap|yanıt|yanit)\b/i.test(currentScan.rawText || '');

    if (!needsCheck) {
      return { scan: currentScan, questions: currentQuestions, activeImage: null };
    }

    let bestScore = scoreOcrCandidate(currentScan, currentQuestions);
    let bestScan = currentScan;
    let bestQuestions = currentQuestions;
    let bestActiveImage = null;

    for (const rotAngle of [270, 90, 180]) {
      try {
        const rotBuffer = await sharp(sourceImage.buffer).rotate(rotAngle).normalize().png().toBuffer();
        const testScan = await extractTextFromExamImage(
          {
            ...sourceImage,
            buffer: rotBuffer
          },
          pageSideLabel
        );
        const testQuestions = parseQuestionsFromOcrText(testScan.rawText, pageSideLabel, startQuestionNum);
        const candidateScore = scoreOcrCandidate(testScan, testQuestions);
        if (candidateScore > bestScore + 15) {
          bestScore = candidateScore;
          bestActiveImage = { ...sourceImage, buffer: rotBuffer };
          bestScan = testScan;
          bestQuestions = testQuestions;
          if (scannedPages[scannedPageIdx]) {
            scannedPages[scannedPageIdx].rawText = testScan.rawText;
            scannedPages[scannedPageIdx].hasText = Boolean(testScan.rawText);
          }
        }
      } catch (_) {}
    }

    return { scan: bestScan, questions: bestQuestions, activeImage: bestActiveImage };
  };

  // autoEnhance/autoDeskew aktifse ve metin/soru zayıfsa olası 90°/180°/270° dönmeleri dene (ön ve arka yüz)
  const frontRecovery = await recoverSideOrientation({
    sourceImage: frontImage,
    currentScan: frontScan,
    currentQuestions: frontQuestions,
    pageSideLabel: 'Ön Yüz',
    startQuestionNum: 1,
    scannedPageIdx: 0,
    enabled: Boolean(options.autoEnhance || (frontEnhanceOpts && frontEnhanceOpts.autoDeskew))
  });
  frontScan = frontRecovery.scan;
  frontQuestions = frontRecovery.questions;
  if (frontRecovery.activeImage) {
    activeFrontImage = frontRecovery.activeImage;
  }

  const nextNumber =
    frontQuestions.length > 0
      ? Math.max(...frontQuestions.map((q) => q.questionNumber)) + 1
      : 1;
  let backQuestions = backScan
    ? parseQuestionsFromOcrText(backScan.rawText, 'Arka Yüz', nextNumber)
    : [];

  if (backScan && backImage && backImage.buffer && backImage.buffer.length > 0) {
    const backRecovery = await recoverSideOrientation({
      sourceImage: backImage,
      currentScan: backScan,
      currentQuestions: backQuestions,
      pageSideLabel: 'Arka Yüz',
      startQuestionNum: nextNumber,
      scannedPageIdx: 1,
      enabled: Boolean(options.autoEnhance || (backEnhanceOpts && backEnhanceOpts.autoDeskew))
    });
    backScan = backRecovery.scan;
    backQuestions = backRecovery.questions;
    if (backRecovery.activeImage) {
      activeBackImage = backRecovery.activeImage;
    }
  }

  const allDetectedQuestions = [...frontQuestions, ...backQuestions];

  // Eğer hiçbir soruda açık puan yazmıyorsa 100 puanı sorulara dengeli dağıt
  const anyExplicitPoints = allDetectedQuestions.some((q) => q.hasExplicitPoints);
  if (!anyExplicitPoints && allDetectedQuestions.length > 0) {
    const basePts = Math.floor(100 / allDetectedQuestions.length);
    let remainder = 100 - basePts * allDetectedQuestions.length;
    for (const q of allDetectedQuestions) {
      const pts = basePts + (remainder > 0 ? 1 : 0);
      if (remainder > 0) remainder--;
      q.maxPoints = pts;
      q.maxPointsLabel = `${pts} Puan`;
    }
  }

  // 5. RAG bağlamını hazırla (önce soru odaklı parçalar, sonra soru+cevap destek parçaları)
  const ragContextChunks = [];
  if (allDetectedQuestions.length > 0) {
    const seenChunkIds = new Set();
    for (const q of allDetectedQuestions) {
      const qChunks = retrieveRelevantChunks(q.questionText, ragIndex, 3);
      const combinedChunks = retrieveRelevantChunks(`${q.questionText} ${q.studentAnswer}`, ragIndex, 2);
      for (const item of [...qChunks, ...combinedChunks]) {
        if (!seenChunkIds.has(item.chunk.id)) {
          seenChunkIds.add(item.chunk.id);
          ragContextChunks.push(`[Kaynak: ${item.chunk.fileName} | ${item.chunk.id}]\n${item.chunk.text}`);
        }
      }
    }
  }

  if (ragContextChunks.length === 0) {
    for (const chunk of ragIndex.chunks.slice(0, 6)) {
      ragContextChunks.push(`[Kaynak: ${chunk.fileName} | ${chunk.id}]\n${chunk.text}`);
    }
  }

  const ragContextText = ragContextChunks.join('\n\n---\n\n');
  const ocrPreviewText = [
    frontScan.rawText ? `[Ön Yüz]:\n${frontScan.rawText}` : '',
    backScan && backScan.rawText ? `[Arka Yüz]:\n${backScan.rawText}` : ''
  ]
    .filter(Boolean)
    .join('\n\n');

  // 6. Uzak Vision LLM aktifse dene ve Strict RAG halüsinasyon denetiminden geçir
  const llmResult = await tryRemoteVisionLlm({
    frontImage: activeFrontImage,
    backImage: activeBackImage,
    ragContextText,
    sourceFiles: parsedDocs.map((d) => d.fileName),
    ocrPreviewText,
    evaluationMode
  });

  const enhancementSummary = {
    applied: Boolean(
      (frontEnhanceMeta?.appliedOperations && frontEnhanceMeta.appliedOperations.length > 0) ||
      (backEnhanceMeta?.appliedOperations && backEnhanceMeta.appliedOperations.length > 0)
    ),
    front: frontEnhanceMeta,
    back: backEnhanceMeta
  };

  if (llmResult && Array.isArray(llmResult.questions) && llmResult.questions.length > 0) {
    const normalizedRaw = normalizeEvaluationResult(llmResult, parsedDocs, scannedPages, evaluationMode);
    const verified = verifyAndGroundLlmResult(normalizedRaw, ragIndex, parsedDocs, evaluationMode);
    verified.evaluationTimeMs = Math.max(1, Date.now() - startedAt);
    verified.enhancement = enhancementSummary;
    return verified;
  }

  // 7. Yerel Vision + Strict/Hibrit RAG Değerlendirme Motoru
  let evaluatedQuestions = [];

  if (allDetectedQuestions.length > 0) {
    evaluatedQuestions = allDetectedQuestions.map((q, idx) => {
      let qText = q.questionText;
      let sAns = q.studentAnswer;

      if (
        (!sAns || sAns.trim() === '') &&
        qText &&
        !/[?]|(?:\b(?:nedir|nelerdir|aciklayiniz|açıklayınız|belirtiniz|hangisidir|yaziniz|yazınız|tanimlayiniz|tanımlayınız)\b)/i.test(qText)
      ) {
        sAns = qText;
        qText = `Soru ${q.questionNumber || idx + 1}`;
      }

      return evaluateQuestionWithStrictRag({
        questionNumber: q.questionNumber || idx + 1,
        pageSide: q.pageSide,
        questionText: qText,
        maxPoints: q.maxPoints,
        maxPointsLabel: q.maxPointsLabel,
        studentAnswer: sAns,
        ragIndex,
        evaluationMode
      });
    });
  } else {
    // Görsel üzerinde okunabilir metin bulunamadıysa (örn: boş kağıt veya 1x1 sentetik test görseli)
    const primaryDoc = parsedDocs[0];
    const sampleSentence =
      ragIndex.sentences[0]?.text || primaryDoc.text.slice(0, 160);
    evaluatedQuestions = [
      {
        questionNumber: 1,
        pageSide: 'Ön Yüz',
        questionText: 'Sınav görselinde okunabilir basılı soru metni tespit edilemedi.',
        maxPoints: 100,
        maxPointsLabel: '100 Puan',
        studentAnswer: '(Görsel üzerinde okunabilir el yazısı/cevap metni bulunamadı)',
        awardedPoints: 0,
        sourceReference: `${primaryDoc.fileName}: "${sampleSentence}"`,
        evaluationReasoning:
          'Yüklenen sınav kağıdı görselinde okunabilir soru veya öğrenci cevabı tespit edilemediğinden ders kaynaklarına göre puan verilememiştir.'
      }
    ];
  }

  const normalized = normalizeEvaluationResult(
    { questions: evaluatedQuestions },
    parsedDocs,
    scannedPages,
    evaluationMode
  );
  normalized.evaluationTimeMs = Math.max(1, Date.now() - startedAt);
  normalized.enhancement = enhancementSummary;
  normalized.rawOcrText = frontScan.rawText || '';
  normalized.frontRawText = frontScan.rawText || '';
  return normalized;
}

module.exports = {
  evaluateExamSubmission,
  evaluateSingleExamPaper: evaluateExamSubmission,
  normalizeEvaluationResult,
  verifyAndGroundLlmResult
};

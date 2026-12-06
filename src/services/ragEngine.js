/**
 * RAG (Retrieval-Augmented Generation) Motoru
 *
 * Yüklenen ders kaynaklarını (PDF, DOCX, TXT) parçalara (chunk) ayırır,
 * Türkçe kök/ek duyarlı BM25 + TF-IDF + karakter n-gram indekslemesi yapar
 * ve öğrenci cevaplarını SADECE yüklenen ders kaynaklarına göre değerlendirir.
 */

const thesaurusService = require('./thesaurusService');
const semanticMatcher = require('./semanticMatcher');
const questionClassifier = require('./questionClassifier');

const TURKISH_STOPWORDS = new Set([
  've', 'veya', 'ile', 'bir', 'bu', 'su', 'o', 'da', 'de', 'ki', 'mi', 'mu', 'mı', 'mü',
  'icin', 'için', 'gibi', 'kadar', 'gore', 'göre', 'olan', 'olarak', 'ise', 'ama', 'fakat',
  'ancak', 'cok', 'çok', 'daha', 'en', 'her', 'hic', 'hiç', 'ne', 'nedir', 'nelerdir', 'neler',
  'nasil', 'nasıl', 'nasildir', 'nasıldır', 'neden', 'niye', 'nicin', 'niçin', 'nicindir', 'niçindir',
  'hangi', 'hangisidir', 'hangileridir', 'hangileri', 'kim', 'kimdir', 'kimlerdir', 'nerede',
  'kac', 'kaç', 'kactir', 'kaçtır',
  'aciklayiniz', 'açıklayınız', 'aciklayin', 'açıklayın', 'yaziniz', 'yazınız', 'yazin',
  'belirtiniz', 'belirtin', 'tanimlayiniz', 'tanımlayınız', 'tartışınız', 'tartisiniz',
  'karsilastiriniz', 'karşılaştırınız', 'kiyaslayiniz', 'kıyaslayınız',
  'ozetleyiniz', 'özetleyiniz', 'degerlendiriniz', 'değerlendiriniz', 'yorumlayiniz', 'yorumlayınız',
  'siralayiniz', 'sıralayınız', 'bulunuz', 'hesaplayiniz', 'hesaplayınız',
  'ornek', 'örnek', 'veriniz', 'verin', 'soru', 'cevap', 'yanit', 'yanıt', 'puan',
  'uzerinde', 'üzerinde', 'arasinda', 'arasında', 'tarafindan', 'tarafından', 'ilgili',
  'ait', 'vardir', 'vardır', 'olur', 'olanlar', 'buna', 'bunun', 'bunlar', 'şekilde', 'sekilde'
]);

const NEGATION_MARKERS = [
  'degil', 'değil', 'degildir', 'değildir', 'degildi', 'değildi',
  'yok', 'yoktur', 'yoktu', 'olmaz', 'olmuyor', 'olmadi', 'olmamistir',
  'yapmaz', 'yapilmaz', 'yapmiyor', 'yapmadi',
  'etmez', 'etmiyor', 'etmedi', 'edilmez', 'edilmiyor', 'edilmedi',
  'gerceklesmez', 'gerçekleşmez', 'gerceklesmiyor', 'gerceklesmedi', 'gerceklesmemektedir',
  'gerceklesmemistir', 'bulunmaz', 'bulunmuyor', 'bulunmadi', 'bulunmamaktadir',
  'icermemektedir', 'içermez', 'icermez', 'icermiyor', 'icermedi',
  'uretilmez', 'uretilmiyor', 'uretilmedi', 'uretilmemektedir',
  'saglamaz', 'saglamiyor', 'saglamadi', 'saglanmaz', 'saglanmiyor', 'saglanmadi', 'saglanmamaktadir',
  'asla', 'hicbir'
];

const GENERIC_QUESTION_STEMS = new Set([
  'temel', 'gorev', 'ozellik', 'sistem', 'yapi', 'surec', 'olay', 'kavram', 'ilke',
  'model', 'yontem', 'kull', 'kullan', 'kullanil', 'gercekles', 'olus', 'uret',
  'uretil', 'bulun', 'sagla', 'yapil', 'edil', 'denir', 'adlandir', 'onem', 'fark',
  'etki', 'sonuc', 'amac', 'faktor', 'unsur', 'asama', 'cesit', 'tur', 'bilg',
  'islem', 'alan', 'durum', 'kisim', 'bolum', 'tanim', 'neden', 'sebep', 'mekanizma',
  'zaman', 'yil', 'yer', 'ifade', 'goster', 'belirt', 'acikla', 'calis', 'karsilastir',
  'benzer', 'arasind', 'hakkind', 'uzerin'
]);

const { foldTurkish, stemTurkishWord } = thesaurusService;
const { tokensMatch, isNumericToken } = semanticMatcher;

function isGenericQuestionStem(stem) {
  if (!stem) return false;
  if (isNumericToken(stem)) return false;
  if (GENERIC_QUESTION_STEMS.has(stem)) return true;
  for (const g of GENERIC_QUESTION_STEMS) {
    if (tokensMatch(stem, g)) return true;
  }
  return false;
}

/**
 * Metni anlamlı Türkçe token ve kök listesine dönüştürür
 */
function tokenizeTurkish(text = '', { removeStopwords = true, expandMwe = false } = {}) {
  const folded = foldTurkish(text);
  const rawTokens = folded.split(/[^a-z0-9]+/).filter((t) => t.length >= 2 || /^\d$/.test(t));

  const tokens = [];
  for (const token of rawTokens) {
    if (removeStopwords && TURKISH_STOPWORDS.has(token)) continue;
    const stem = isNumericToken(token) ? token : stemTurkishWord(token);
    if (removeStopwords && TURKISH_STOPWORDS.has(stem)) continue;
    if (stem.length >= 2 || isNumericToken(stem)) {
      tokens.push(stem);
    }
  }

  if (expandMwe && thesaurusService?.MWE_REGISTRY) {
    for (const [mweKey, mweVal] of thesaurusService.MWE_REGISTRY) {
      const k = foldTurkish(mweKey).trim();
      const v = foldTurkish(mweVal).trim();
      const regexK = new RegExp(`(?:^|[^a-z0-9])${thesaurusService.escapeRegex(k)}(?:$|[^a-z0-9])`, 'i');
      if (regexK.test(folded)) {
        const expRaw = v.split(/[^a-z0-9]+/).filter((t) => t.length >= 2);
        for (const er of expRaw) {
          if (removeStopwords && TURKISH_STOPWORDS.has(er)) continue;
          const s = stemTurkishWord(er);
          if (s.length >= 2 && !tokens.includes(s)) {
            tokens.push(s);
          }
        }
      }
      const regexV = new RegExp(`(?:^|[^a-z0-9])${thesaurusService.escapeRegex(v)}(?:$|[^a-z0-9])`, 'i');
      if (regexV.test(folded)) {
        const expRaw = k.split(/[^a-z0-9]+/).filter((t) => t.length >= 2);
        for (const er of expRaw) {
          if (removeStopwords && TURKISH_STOPWORDS.has(er)) continue;
          const s = stemTurkishWord(er);
          if (s.length >= 2 && !tokens.includes(s)) {
            tokens.push(s);
          }
        }
      }
    }
  }

  return tokens;
}

/**
 * Karakter 3-gram kümesi üretir (bulanık eşleşme ve OCR toleransı için)
 */
function buildCharTrigrams(text = '') {
  const clean = foldTurkish(text).replace(/[^a-z0-9]+/g, ' ').trim();
  const grams = new Set();
  if (clean.length < 3) {
    if (clean) grams.add(clean);
    return grams;
  }
  for (let i = 0; i <= clean.length - 3; i++) {
    grams.add(clean.slice(i, i + 3));
  }
  return grams;
}

function jaccardSetSimilarity(setA, setB) {
  if (!setA.size || !setB.size) return 0;
  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) intersection++;
  }
  return intersection / (setA.size + setB.size - intersection);
}

/**
 * Ders kaynaklarını anlamlı RAG parçalarına (chunks) böler ve BM25 indeksi oluşturur
 */
function buildRagIndex(parsedDocs = []) {
  const chunks = [];
  const allSentences = [];

  for (const doc of parsedDocs) {
    // Çift satır sonu ile ayrılmış paragrafları çıkar; eğer tek blok varsa ve satırlar nokta ile biten
    // bağımsız paragraf satırlarıysa onları da ayrı paragraf olarak ayrıştır, cümle ortası PDF satır kırılmalarını ise birleştir.
    const normalizeWrappedLines = (block) => {
      const lines = block
        .split(/\n+/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length <= 1) return block.trim();
      const merged = [lines[0]];
      for (let i = 1; i < lines.length; i++) {
        const prev = merged[merged.length - 1];
        const curr = lines[i];
        const prevEndsSentence = /[.!?:;]$/.test(prev);
        const prevLooksLikeHeading =
          prev.length < 65 && prev === prev.toLocaleUpperCase('tr-TR') && !/[.!?]$/.test(prev);
        if (!prevEndsSentence && !prevLooksLikeHeading) {
          merged[merged.length - 1] = `${prev} ${curr}`;
        } else {
          merged.push(curr);
        }
      }
      return merged.join('\n');
    };

    const rawBlocks = doc.text
      .split(/\n{2,}/)
      .map((p) => normalizeWrappedLines(p))
      .filter(Boolean);

    const rawParagraphs = [];
    for (const block of rawBlocks) {
      const subLines = block
        .split(/\n+/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (rawBlocks.length <= 2 && subLines.length >= 2) {
        for (const sl of subLines) {
          rawParagraphs.push(sl);
        }
      } else {
        rawParagraphs.push(block);
      }
    }

    // Paragrafları ~450 karakterlik örtüşmeli parçalara böl
    let buffer = [];
    let bufferLen = 0;
    let chunkCounter = 1;
    let paraCounter = 1;

    const flushChunk = (textBlock, paraItems = []) => {
      const cleaned = textBlock.trim();
      if (!cleaned) return;
      const stripPointLabels = (txt = '') =>
        String(txt)
          .replace(/\(\s*\d{1,3}\s*(?:puan|pts?|p)\s*\)/gi, ' ')
          .replace(/\[\s*\d{1,3}\s*(?:puan|pts?|p)\s*\]/gi, ' ');
      const tokens = tokenizeTurkish(stripPointLabels(cleaned));
      const tokenFreq = new Map();
      for (const t of tokens) {
        tokenFreq.set(t, (tokenFreq.get(t) || 0) + 1);
      }

      const chunkObj = {
        id: `${doc.fileName}#Bölüm-${chunkCounter++}`,
        fileName: doc.fileName,
        fileType: doc.fileType,
        text: cleaned,
        tokens,
        tokenSet: new Set(tokens),
        tokenFreq,
        trigrams: buildCharTrigrams(cleaned)
      };
      chunks.push(chunkObj);

      // Paragraf ve cümle bazlı indeksleme
      const paragraphsToIndex =
        paraItems.length > 0
          ? paraItems
          : [{ id: `${doc.fileName}#P-${paraCounter++}`, text: cleaned }];

      for (const pItem of paragraphsToIndex) {
        const sents = stripPointLabels(pItem.text)
          .split(/(?<=[.!?])\s+|\n+/)
          .map((s) => s.trim())
          .filter((s) => s.length >= 8);

        for (let sIdx = 0; sIdx < sents.length; sIdx++) {
          const sent = sents[sIdx];
          const sentTokens = tokenizeTurkish(sent);
          if (sentTokens.length > 0) {
            allSentences.push({
              fileName: doc.fileName,
              chunkId: chunkObj.id,
              paragraphId: pItem.id,
              sentIndex: sIdx,
              text: sent,
              tokens: sentTokens,
              tokenSet: new Set(sentTokens),
              trigrams: buildCharTrigrams(sent)
            });
          }
        }
      }
    };

    let currentParaItems = [];
    for (const para of rawParagraphs) {
      const pObj = { id: `${doc.fileName}#P-${paraCounter++}`, text: para };
      if (bufferLen + para.length > 550 && buffer.length > 0) {
        flushChunk(buffer.join('\n\n'), currentParaItems);
        // Son cümleyi örtüşme (overlap) olarak tut
        const lastPara = buffer[buffer.length - 1];
        const lastSentences = lastPara.split(/(?<=[.!?])\s+/);
        const overlap = lastSentences.length > 1 ? lastSentences.slice(-1)[0] : '';
        buffer = overlap ? [overlap, para] : [para];
        currentParaItems = [pObj];
        bufferLen = buffer.join('\n\n').length;
      } else {
        buffer.push(para);
        currentParaItems.push(pObj);
        bufferLen += para.length;
      }
    }
    if (buffer.length > 0) {
      flushChunk(buffer.join('\n\n'), currentParaItems);
    }
  }

  // BM25 belge frekansı (DF) ve ortalama uzunluk hesabı
  const docFreq = new Map();
  let totalTokens = 0;

  for (const chunk of chunks) {
    totalTokens += chunk.tokens.length;
    for (const uniqueToken of chunk.tokenSet) {
      docFreq.set(uniqueToken, (docFreq.get(uniqueToken) || 0) + 1);
    }
  }

  const avgChunkLen = chunks.length > 0 ? totalTokens / chunks.length : 1;

  return {
    documents: parsedDocs,
    chunks,
    sentences: allSentences,
    docFreq,
    avgChunkLen,
    totalChunks: chunks.length
  };
}

/**
 * Verilen sorgu için BM25 + Eş Anlamlı/MWE + Bigram Yakınlık + N-gram hibrit skoruyla
 * en alakalı ders kaynağı parçalarını getirir
 */
function retrieveRelevantChunks(queryText, ragIndex, topK = 4) {
  if (!ragIndex || !Array.isArray(ragIndex.chunks) || ragIndex.chunks.length === 0) {
    return [];
  }

  const baseQueryTokens = tokenizeTurkish(queryText, { expandMwe: false });
  const expandedQueryTokens = tokenizeTurkish(queryText, { expandMwe: true });
  const baseSet = new Set(baseQueryTokens);
  const mweOnlyTokens = expandedQueryTokens.filter((t) => !baseSet.has(t));

  const queryEntries = [
    ...baseQueryTokens.map((t) => ({ token: t, weight: 1.0 })),
    ...mweOnlyTokens.map((t) => ({ token: t, weight: 0.85 }))
  ];
  const queryTrigrams = buildCharTrigrams(queryText);
  const k1 = 1.5;
  const b = 0.75;
  const N = ragIndex.chunks.length;

  const scored = ragIndex.chunks.map((chunk) => {
    let bm25 = 0;
    const matchedTerms = [];

    for (const { token: qToken, weight: qWeight } of queryEntries) {
      let tf = chunk.tokenFreq.get(qToken) || 0;

      // Kısmi kök/önek veya eş anlamlı eşleşmesi (Türkçe çekim ekleri ve eş anlamlı terimler için)
      if (tf === 0 && qToken.length >= 2) {
        for (const [cToken, count] of chunk.tokenFreq.entries()) {
          if (tokensMatch(cToken, qToken)) {
            tf += count * 0.75;
          } else if (thesaurusService.areSynonyms(cToken, qToken)) {
            tf += count * 0.8;
          }
        }
      }

      if (tf > 0) {
        matchedTerms.push(qToken);
        const df = ragIndex.docFreq.get(qToken) || 1;
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
        const normTf =
          (tf * (k1 + 1)) /
          (tf + k1 * (1 - b + b * (chunk.tokens.length / (ragIndex.avgChunkLen || 1))));
        bm25 += idf * normTf * qWeight;
      }
    }

    // Ardışık sorgu terimlerinin aynı dar pencerede (<= 5 token) birlikte geçme bonusu (Bigram/Proximity)
    let proximityHits = 0;
    const pairCount = Math.max(0, baseQueryTokens.length - 1);
    if (pairCount > 0 && chunk.tokens.length >= 2) {
      for (let i = 0; i < pairCount; i++) {
        const tA = baseQueryTokens[i];
        const tB = baseQueryTokens[i + 1];
        if (tA === tB) continue;
        let pairMatched = false;
        for (let ci = 0; ci < chunk.tokens.length && !pairMatched; ci++) {
          const ct = chunk.tokens[ci];
          if (tokensMatch(ct, tA) || thesaurusService.areSynonyms(ct, tA)) {
            const winStart = Math.max(0, ci - 4);
            const winEnd = Math.min(chunk.tokens.length - 1, ci + 4);
            for (let cj = winStart; cj <= winEnd; cj++) {
              if (cj === ci) continue;
              const nt = chunk.tokens[cj];
              if (tokensMatch(nt, tB) || thesaurusService.areSynonyms(nt, tB)) {
                pairMatched = true;
                break;
              }
            }
          }
        }
        if (pairMatched) proximityHits++;
      }
    }
    const proximityBoost = pairCount > 0 ? (proximityHits / pairCount) * 0.55 : 0;

    const trigramSim = jaccardSetSimilarity(queryTrigrams, chunk.trigrams);
    const combinedScore = bm25 + proximityBoost + trigramSim * 2.5;

    return {
      chunk,
      score: combinedScore,
      bm25,
      proximityBoost,
      trigramSim,
      matchedTerms: Array.from(new Set(matchedTerms))
    };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.filter((item) => item.score > 0.08).slice(0, topK);
}

/**
 * Cümlede açık olumsuzluk eki veya kelimesi olup olmadığını kontrol eder
 * (-mez/-maz, -miyor/-muyor, -medi/-madi, -meyecek/-mayacak, -memis/-mamis, -memektedir/-mamaktadir vb.)
 */
function extractExplicitNegationWords(text = '') {
  const folded = foldTurkish(text);
  const words = folded.split(/[^a-z0-9]+/).filter(Boolean);
  return words.filter(
    (w) => NEGATION_MARKERS.includes(w) || thesaurusService.isNegativeVerbToken(w)
  );
}

function hasNegation(text = '') {
  return extractExplicitNegationWords(text).length > 0;
}

/**
 * Cümlede yokluk eki (-sız/-siz/-suz/-süz) veya örtük olumsuzluk (-emez/-amaz/-emedi/-ememe vb.) olup olmadığını kontrol eder
 */
function hasImplicitOrPrivativeNegation(text = '') {
  const folded = foldTurkish(text);
  const words = folded.split(/[^a-z0-9]+/).filter(Boolean);
  for (const w of words) {
    if (
      w.length >= 5 &&
      (thesaurusService.isPrivativeToken(w) ||
        w.includes('emedig') ||
        w.includes('amadig') ||
        w.includes('ememe') ||
        w.includes('amama') ||
        w.includes('emeyece') ||
        w.includes('amayaca') ||
        w.includes('ilmez') ||
        w.includes('ilmaz') ||
        w.includes('ulmez') ||
        w.includes('ulmaz'))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Olumsuz çekimli bir Türkçe fiilin olumlu kökünü yakalar
 * (örn: "sağlanmamaktadır" -> "sagla", "sağlamıyor" -> "sagla", "gerçekleşmedi" -> "gercekles", "artmaz" -> "art")
 */
function extractNegatedVerbStem(negWord = '') {
  const w = foldTurkish(negWord).replace(/[^a-z0-9]/g, '');
  if (!w) return '';
  if (
    /^(?:degil|degildir|degildi|yok|yoktur|yoktu|asla|hicbir|olmaz|olmuyor|olmadi|olmamistir|etmez|etmiyor|etmedi)$/.test(w)
  ) {
    return '';
  }
  const stripped = w
    .replace(
      /(?:mamaktadir|memektedir|mamistir|memistir|mayacaktir|meyecektir|mayacak|meyecek|miyorlar|muyorlar|miyordu|muyordu|miyor|muyor|madilar|mediler|madi|medi|mamis|memis|mazlar|mezler|mazdir|mezdir|mez|maz)$/,
      ''
    )
    .replace(/(?:il|ul|in|un|n)$/, '');
  return stripped.length >= 3 ? stripped : '';
}

/**
 * Metni anlamsal tümcelere (clauses) böler; tümce düzeyinde olumsuzluk, zıtlık ve varlık-nitelik bağlamasını sağlar.
 */
function splitIntoClauses(text = '') {
  return String(text || '')
    .split(/(?:[.;!?\n]+|,(?!\d)|\b(?:ancak|fakat|oysa|lakin|buna\s+karşın|buna\s+karsin|öte\s+yandan|ote\s+yandan|diğer\s+yandan|diger\s+yandan)\b)/i)
    .map((c) => c.trim())
    .filter((c) => c.length >= 3);
}

/**
 * Metinden liste numaraları ("1)", "2.") hariç anlamlı sayısal/tarihsel olguları çıkarır.
 */
function extractNumericFacts(text = '') {
  const cleaned = String(text || '')
    // Liste başlıklarını ve puan etiketlerini temizle
    .replace(/(?:^|\n|\s)\d{1,2}\s*[.)]\s+/g, ' ')
    .replace(/\(\s*\d{1,3}\s*(?:puan|pts?|p\.?)\s*\)/gi, ' ')
    .replace(/\[\s*\d{1,3}\s*(?:puan|pts?|p\.?)\s*\]/gi, ' ');

  const facts = [];
  const regex = /(?:%\s*(\d+(?:[.,]\d+)?)|(\d+(?:[.,]\d+)?)\s*%|\b(\d{1,5}(?:[.,]\d+)?)\b)/g;
  let m;
  while ((m = regex.exec(cleaned)) !== null) {
    const isPercent = Boolean(m[1] || m[2]);
    const rawNum = (m[1] || m[2] || m[3] || '').replace(',', '.');
    const numericVal = Number(rawNum);
    if (!Number.isFinite(numericVal)) continue;
    const isYear = !isPercent && /^\d{4}$/.test(rawNum) && numericVal >= 1000 && numericVal <= 2100;
    const category = isPercent ? 'percent' : isYear ? 'year' : 'number';
    facts.push({
      raw: isPercent ? `${rawNum}%` : rawNum,
      normalized: rawNum,
      value: numericVal,
      category
    });
  }
  return facts;
}

/**
 * Referans ve öğrenci cevabındaki sayısal/tarihsel olguları doğrular (örn: 1299 vs 1453, 46 vs 23).
 */
function verifyNumericFacts(referenceText, studentAnswer, questionText) {
  const qNums = new Set(extractNumericFacts(questionText).map((f) => f.normalized));
  const refFacts = extractNumericFacts(referenceText).filter((f) => !qNums.has(f.normalized));
  if (refFacts.length === 0) {
    return { hasNumericMismatch: false, expectedNumbers: [], conflictingNumbers: [] };
  }

  const ansFacts = extractNumericFacts(studentAnswer).filter((f) => !qNums.has(f.normalized));
  if (ansFacts.length === 0) {
    return { hasNumericMismatch: false, expectedNumbers: refFacts.map((f) => f.raw), conflictingNumbers: [] };
  }

  const ansNormSet = new Set(ansFacts.map((f) => f.normalized));
  const refNormSet = new Set(refFacts.map((f) => f.normalized));

  const missingRefFacts = refFacts.filter((rf) => !ansNormSet.has(rf.normalized));
  const extraAnsFacts = ansFacts.filter((af) => !refNormSet.has(af.normalized));

  const conflictingPairs = [];
  for (const rf of missingRefFacts) {
    for (const af of extraAnsFacts) {
      if (rf.category === af.category) {
        conflictingPairs.push({ expected: rf.raw, given: af.raw, category: rf.category });
        break;
      }
    }
  }

  return {
    hasNumericMismatch: conflictingPairs.length > 0,
    expectedNumbers: missingRefFacts.map((f) => f.raw),
    conflictingNumbers: conflictingPairs
  };
}

/**
 * Karşılaştırma ve çoklu varlık sorularında varlık-nitelik takasını (Entity-Attribute Swap) tespit eder.
 * Örn: Kaynakta "TCP güvenilir, UDP bağlantısız" iken öğrencinin "UDP güvenilir, TCP bağlantısız" yazması.
 */
function detectEntityAttributeSwap(referenceText, studentAnswer, specificQuestionTokens = [], questionType = 'explanation') {
  // Yalnızca en az 2 belirgin varlık adayı varsa çalıştır
  const entityCandidates = Array.from(new Set(specificQuestionTokens)).filter(
    (t) => t.length >= 2 && !isGenericQuestionStem(t) && !isNumericToken(t)
  );
  if (entityCandidates.length < 2) {
    return { hasEntitySwap: false, swappedPairs: [] };
  }

  // Referansta ayrı tümcelerde/bağlamlarda geçen varlıkları belirle
  const refClauses = splitIntoClauses(referenceText);
  const ansClauses = splitIntoClauses(studentAnswer);
  if (refClauses.length < 2 || ansClauses.length < 1) {
    return { hasEntitySwap: false, swappedPairs: [] };
  }

  // Türkçe "ise" ile ayrılan tümceleri de varlık bazlı alt-tümcelere böl ("TCP ... UDP ise ..." -> 2 alt tümce)
  const expandSubClauses = (clauses) => {
    const out = [];
    for (const c of clauses) {
      const tokens = tokenizeTurkish(c, { removeStopwords: false });
      // Hangi entity adayları bu tümcede hangi indekslerde geçiyor?
      const hits = [];
      for (let i = 0; i < tokens.length; i++) {
        for (const ent of entityCandidates) {
          if (tokensMatch(tokens[i], ent)) {
            hits.push({ ent, idx: i });
            break;
          }
        }
      }
      const distinctEnts = Array.from(new Set(hits.map((h) => h.ent)));
      if (distinctEnts.length >= 2) {
        // Tümce içinde birden fazla varlık varsa, her varlık başlangıcından bir sonraki varlığa kadar dilimle
        const splitPoints = [];
        let lastEnt = null;
        for (const h of hits) {
          if (h.ent !== lastEnt) {
            splitPoints.push(h);
            lastEnt = h.ent;
          }
        }
        for (let sp = 0; sp < splitPoints.length; sp++) {
          const start = splitPoints[sp].idx;
          const end = sp + 1 < splitPoints.length ? splitPoints[sp + 1].idx : tokens.length;
          const sliceToks = tokens.slice(start, end).filter((t) => !TURKISH_STOPWORDS.has(t));
          if (sliceToks.length >= 2) {
            out.push({ entity: splitPoints[sp].ent, tokens: sliceToks });
          }
        }
      } else if (distinctEnts.length === 1) {
        const cleanToks = tokens.filter((t) => !TURKISH_STOPWORDS.has(t));
        out.push({ entity: distinctEnts[0], tokens: cleanToks });
      }
    }
    return out;
  };

  const refBound = expandSubClauses(refClauses);
  const ansBound = expandSubClauses(ansClauses);

  // Her varlığın referanstaki nitelik kümesini çıkar
  const refAttrMap = new Map();
  for (const item of refBound) {
    if (!refAttrMap.has(item.entity)) refAttrMap.set(item.entity, new Set());
    for (const tok of item.tokens) {
      if (entityCandidates.some((e) => tokensMatch(tok, e))) continue;
      if (isGenericQuestionStem(tok)) continue;
      refAttrMap.get(item.entity).add(tok);
    }
  }

  const activeEntities = Array.from(refAttrMap.keys()).filter((e) => refAttrMap.get(e).size > 0);
  if (activeEntities.length < 2) {
    return { hasEntitySwap: false, swappedPairs: [] };
  }

  // Sadece tek bir varlığa özgü (exclusive) ayırt edici nitelikleri bul
  const exclusiveAttrs = new Map();
  for (const ent of activeEntities) {
    const excl = new Set();
    for (const attr of refAttrMap.get(ent)) {
      const inOther = activeEntities.some(
        (otherEnt) =>
          otherEnt !== ent &&
          Array.from(refAttrMap.get(otherEnt)).some(
            (oa) => tokensMatch(oa, attr) || thesaurusService.areSynonyms(oa, attr)
          )
      );
      if (!inOther) excl.add(attr);
    }
    exclusiveAttrs.set(ent, excl);
  }

  let alignedCount = 0;
  let swappedCount = 0;
  const swappedPairs = [];

  for (const ansItem of ansBound) {
    if (!exclusiveAttrs.has(ansItem.entity)) continue;
    const ownExcl = exclusiveAttrs.get(ansItem.entity);

    for (const tok of ansItem.tokens) {
      if (entityCandidates.some((e) => tokensMatch(tok, e))) continue;
      if (isGenericQuestionStem(tok)) continue;

      const matchesOwn = Array.from(ownExcl).some(
        (oa) => semanticMatcher.matchSemanticTokens(tok, oa).matched
      );
      if (matchesOwn) {
        alignedCount++;
        continue;
      }

      for (const otherEnt of activeEntities) {
        if (otherEnt === ansItem.entity) continue;
        const otherExcl = exclusiveAttrs.get(otherEnt);
        const matchesOther = Array.from(otherExcl).some(
          (oa) => semanticMatcher.matchSemanticTokens(tok, oa).matched
        );
        if (matchesOther) {
          swappedCount++;
          swappedPairs.push({ studentEntity: ansItem.entity, expectedEntity: otherEnt, attribute: tok });
          break;
        }
      }
    }
  }

  const isComparisonLike = questionType === 'comparison' || activeEntities.length >= 2;
  const hasEntitySwap =
    isComparisonLike &&
    ((swappedCount >= 2 && swappedCount > alignedCount) || (swappedCount >= 1 && alignedCount === 0));

  return { hasEntitySwap, swappedPairs };
}

/**
 * Bir sorunun yüklenen ders kaynaklarında (RAG indeksinde) gerçekten yer alıp almadığını doğrular.
 * Hem yerel motor hem de uzak Vision LLM sonrası Strict RAG denetimi tarafından kullanılır.
 */
function checkQuestionSourceGrounding(questionText = '', ragIndex) {
  const cleanQuestion = String(questionText || '').trim();
  const questionTokens = tokenizeTurkish(cleanQuestion, { expandMwe: false });
  const expandedQuestionTokens = tokenizeTurkish(cleanQuestion, { expandMwe: true });
  const specificQuestionTokens = questionTokens.filter((qt) => !isGenericQuestionStem(qt));
  const effectiveSpecificTokens =
    specificQuestionTokens.length > 0 ? specificQuestionTokens : questionTokens;

  const retrievedByQuestion = retrieveRelevantChunks(cleanQuestion, ragIndex, 3);

  const tokenExistsInCorpus = (tok) => {
    for (const chunk of ragIndex.chunks || []) {
      for (const ct of chunk.tokenSet) {
        if (tokensMatch(ct, tok) || thesaurusService.areSynonyms(ct, tok)) {
          return true;
        }
      }
    }
    return false;
  };

  // Benzersiz soru token'larını say (çoklu chunk'larda aynı kelimenin tekrar sayılmasını engelle!)
  const uniqueQTokens = Array.from(new Set(questionTokens));
  const uniqueSpecificTokens = Array.from(new Set(effectiveSpecificTokens));

  let questionTermHits = 0;
  for (const qt of uniqueQTokens) {
    if (tokenExistsInCorpus(qt)) {
      questionTermHits++;
    }
  }

  let specificTermHits = 0;
  for (const sqt of uniqueSpecificTokens) {
    if (tokenExistsInCorpus(sqt)) {
      specificTermHits++;
    }
  }

  // Eğer soruda MWE/kısaltma varsa (örn: "CPU nedir?" -> "merkezi islem birimi"), MWE genişlemesi üzerinden de kontrol et
  let mweGrounded = false;
  const mweOnly = expandedQuestionTokens.filter((t) => !uniqueQTokens.includes(t) && !isGenericQuestionStem(t));
  if (mweOnly.length > 0) {
    const mweHits = mweOnly.filter((mt) => tokenExistsInCorpus(mt)).length;
    if (mweHits >= Math.ceil(mweOnly.length * 0.6)) {
      mweGrounded = true;
    }
  }

  const specificCoverageInSources =
    uniqueSpecificTokens.length > 0 ? specificTermHits / uniqueSpecificTokens.length : 0;

  const isMissingInSources =
    !mweGrounded &&
    (retrievedByQuestion.length === 0 ||
      (uniqueQTokens.length > 0 && questionTermHits === 0) ||
      (uniqueSpecificTokens.length > 0 && specificTermHits === 0) ||
      (uniqueSpecificTokens.length >= 2 && specificCoverageInSources < 0.45));

  return {
    isMissingInSources,
    questionTokens,
    expandedQuestionTokens,
    effectiveSpecificTokens: uniqueSpecificTokens,
    questionTermHits,
    specificTermHits,
    specificCoverageInSources,
    retrievedByQuestion
  };
}

/**
 * Hibrit modda (kaynakta bilgi eksik veya ifade farklı olduğunda) öğrencinin
 * cevabının içerik yoğunluğuna göre muhafazakâr bir geçici öneri oranı hesaplar.
 */
function computeHybridProvisionalRatio(cleanAnswer, answerTokens, questionTokens) {
  const isBlank =
    !cleanAnswer ||
    /^(boş|bos|yok|-+|\.+|cevap\s*yok)$/i.test(cleanAnswer) ||
    answerTokens.length === 0;
  if (isBlank) return 0;

  const substantive = answerTokens.filter(
    (at) => !questionTokens.some((qt) => tokensMatch(qt, at))
  );
  // Öğrenci yalnızca sorunun kelimelerini tekrarlamışsa geçici puan verme!
  if (substantive.length === 0) return 0;

  const count = substantive.length;
  if (count < 2 || cleanAnswer.trim().length < 8) return 0.25;
  if (count < 6) return 0.45;
  if (count < 12) return 0.6;
  return 0.7;
}

function evaluateQuestionWithStrictRag({
  questionNumber,
  pageSide = 'Ön Yüz',
  questionText,
  maxPoints = 20,
  maxPointsLabel = null,
  studentAnswer = '',
  ragIndex,
  evaluationMode = 'strict',
  questionType = null,
  questionTypes = null,
  options = {}
}) {
  const mode = String(evaluationMode || '').trim().toLowerCase() === 'hybrid' ? 'hybrid' : 'strict';
  const cleanQuestion = (questionText || '').trim();
  const cleanAnswer = (studentAnswer || '').trim();
  const numericMax = Number.isFinite(Number(maxPoints)) && Number(maxPoints) > 0 ? Number(maxPoints) : 20;

  const questionTypeInfo = questionClassifier.detectQuestionType(cleanQuestion, {
    questionType: questionType || options?.questionType,
    questionTypes: questionTypes || options?.questionTypes,
    questionNumber
  });

  const questionTokens = tokenizeTurkish(cleanQuestion, { expandMwe: false });
  const answerTokens = tokenizeTurkish(cleanAnswer, { expandMwe: true });

  // Soruya ait ilgili ders kaynağı parçalarını ve kaynak bağlılığını doğrula
  const grounding = checkQuestionSourceGrounding(cleanQuestion, ragIndex);
  const retrievedByQuestion = grounding.retrievedByQuestion;
  const effectiveSpecificTokens = grounding.effectiveSpecificTokens;
  const expandedQuestionTokens = grounding.expandedQuestionTokens;

  // Durum 1: Sorunun konusu yüklenen ders kaynaklarında HİÇ yer almıyorsa
  if (grounding.isMissingInSources) {
    if (mode === 'hybrid') {
      const provisionalRatio = computeHybridProvisionalRatio(cleanAnswer, answerTokens, questionTokens);
      if (provisionalRatio > 0) {
        const provisionalPoints = Math.max(1, Math.min(numericMax, Math.round(numericMax * provisionalRatio)));
        return {
          questionNumber,
          pageSide,
          questionText: cleanQuestion,
          questionType: questionTypeInfo.type,
          questionTypeLabel: questionTypeInfo.typeLabel,
          conceptWeights: [],
          maxPoints: numericMax,
          maxPointsLabel: maxPointsLabel || `${numericMax} Puan`,
          studentAnswer: cleanAnswer,
          awardedPoints: provisionalPoints,
          needsReview: true,
          sourceStatus: 'missing_in_sources',
          evaluationMode: 'hybrid',
          gradingConfidence: 0.45,
          sourceReference: 'Ders kaynağında bulunamadı — Hibrit Mod (Genel Akademik Öneri)',
          missingConcepts: [],
          evaluationReasoning:
            'Bu sorunun konusu yüklenen ders kaynaklarında yer almamaktadır. Hibrit Mod aktif olduğu için öğrencinin yazdığı içerik genel akademik yanıt yoğunluğuna göre ön değerlendirmeye alınarak geçici öneri puanı verilmiştir; akademisyen incelemesi önerilir.'
        };
      }
      return {
        questionNumber,
        pageSide,
        questionText: cleanQuestion,
        questionType: questionTypeInfo.type,
        questionTypeLabel: questionTypeInfo.typeLabel,
        conceptWeights: [],
        maxPoints: numericMax,
        maxPointsLabel: maxPointsLabel || `${numericMax} Puan`,
        studentAnswer: cleanAnswer || '(Cevap boş bırakılmış)',
        awardedPoints: 0,
        needsReview: true,
        sourceStatus: 'missing_in_sources',
        evaluationMode: 'hybrid',
        gradingConfidence: 0.85,
        sourceReference: 'Ders kaynağında bulunamadı — Hibrit Mod (Cevap Boş)',
        missingConcepts: [],
        evaluationReasoning:
          'Bu sorunun konusu yüklenen ders kaynaklarında yer almamakta ve öğrenci cevabı boş bırakılmıştır.'
      };
    }

    return {
      questionNumber,
      pageSide,
      questionText: cleanQuestion,
      questionType: questionTypeInfo.type,
      questionTypeLabel: questionTypeInfo.typeLabel,
      conceptWeights: [],
      maxPoints: numericMax,
      maxPointsLabel: maxPointsLabel || `${numericMax} Puan`,
      studentAnswer: cleanAnswer || '(Cevap boş bırakılmış)',
      awardedPoints: 0,
      needsReview: false,
      sourceStatus: 'missing_in_sources',
      evaluationMode: 'strict',
      gradingConfidence: 0.95,
      sourceReference: 'Yüklenen ders kaynaklarında bu konuya ait bilgi bulunamadı.',
      missingConcepts: [],
      evaluationReasoning:
        'Bu sorunun konusu yüklenen ders kaynaklarında yer almamaktadır. Sadece yüklenen ders kaynaklarına bağlı değerlendirme (RAG) ilkesi gereği kaynak dışı bilgilere puan verilmemiştir.'
    };
  }

  // En alakalı cümleleri ders kaynaklarından seç (Eş anlamlı, MWE ve çoklu varlık kapsamı destekli)
  const qTokenSet = new Set(questionTokens);
  const expandedQSet = new Set(expandedQuestionTokens);
  const specificQSet = new Set(effectiveSpecificTokens);
  const aTokenSet = new Set(answerTokens);

  const tokenMatchesQueryTerm = (st, qt) => tokensMatch(st, qt) || thesaurusService.areSynonyms(st, qt);

  const preScoredSentences = ragIndex.sentences.map((sent) => {
    const coveredSpecific = new Set();
    let specificQOverlap = 0;
    for (const sqt of specificQSet) {
      for (const st of sent.tokenSet) {
        if (tokenMatchesQueryTerm(st, sqt)) {
          specificQOverlap++;
          coveredSpecific.add(sqt);
          break;
        }
      }
    }

    let qOverlap = 0;
    for (const qt of expandedQSet) {
      for (const st of sent.tokenSet) {
        if (tokenMatchesQueryTerm(st, qt)) {
          qOverlap++;
          break;
        }
      }
    }

    let aOverlap = 0;
    for (const at of aTokenSet) {
      const isQWord = Array.from(qTokenSet).some((qt) => tokensMatch(qt, at));
      if (isQWord) continue;
      for (const st of sent.tokenSet) {
        if (tokensMatch(at, st) || thesaurusService.areSynonyms(at, st)) {
          aOverlap++;
          break;
        }
      }
    }

    const trigramScore = jaccardSetSimilarity(buildCharTrigrams(cleanQuestion), sent.trigrams);
    const questionRelevance = specificQOverlap * 5 + qOverlap * 1.8 + trigramScore;

    return {
      ...sent,
      coveredSpecific,
      specificQOverlap,
      qOverlap,
      aOverlap,
      trigramScore,
      questionRelevance
    };
  });

  // Soruya en çok uyan ana paragrafı tespit et
  const sortedByQuestion = [...preScoredSentences].sort(
    (a, b) => b.questionRelevance - a.questionRelevance
  );
  const topParagraphId = sortedByQuestion[0]?.paragraphId || null;
  const maxSpecificOverlap = sortedByQuestion[0]?.specificQOverlap || 0;

  const allScoredSentences = preScoredSentences
    .map((sent) => {
      const inTopParagraph = Boolean(topParagraphId && sent.paragraphId === topParagraphId);
      const answerTieBreaker =
        sent.specificQOverlap > 0 || (inTopParagraph && sent.qOverlap > 0)
          ? sent.aOverlap * 0.5
          : 0;

      return {
        ...sent,
        inTopParagraph,
        relevance:
          sent.questionRelevance +
          answerTieBreaker +
          (inTopParagraph ? 2.5 : 0)
      };
    })
    .sort((a, b) => b.relevance - a.relevance);

  const scoredSentences = allScoredSentences.filter(
    (s) =>
      (s.inTopParagraph && (s.specificQOverlap > 0 || s.qOverlap > 0 || s.aOverlap > 0)) ||
      (maxSpecificOverlap > 0 && s.specificQOverlap >= maxSpecificOverlap)
  );

  const ANAPHORIC_START_REGEX =
    /^(?:bu\s+(?:süreç|surec|organel|yapı|yapi|yöntem|yontem|durum|ilke|kavram|sistem|olay|neden|sayede|şekilde|sekilde|yüzden|yuzden|protokol|algoritma|yasa)|bunun\s+|bunlar|böylece|boylece|dolayısıyla|dolayisiyla|ayrıca|ayrica|aynı\s+zamanda|ayni\s+zamanda|temel\s+(?:görevi|gorevi|amacı|amaci|işlevi|islevi)|örneğin|ornegin|diğer\s+yandan|diger\s+yandan)/i;

  let bestSentences = [];
  if (scoredSentences.length > 0) {
    const topSent = scoredSentences[0];
    const topScore = topSent.relevance;
    const topNonQConcepts = topSent.tokens.filter(
      (tok) => !isGenericQuestionStem(tok) && !Array.from(qTokenSet).some((qt) => tokensMatch(qt, tok))
    );

    const selected = [topSent];
    const selectedTexts = new Set([topSent.text]);
    const coveredSpecificUnion = new Set(topSent.coveredSpecific || []);
    const maxSentences = questionTypeInfo.type === 'comparison' ? 4 : 3;

    // 1. Çoklu varlık / Karşılaştırma kapsama çeşitliliği:
    // topSent tarafından kapsanmayan spesifik soru terimleri varsa (örn: TCP paragraf 1'de, UDP paragraf 2'de) onları kapsayan en iyi cümleyi ekle!
    if (specificQSet.size >= 2 && coveredSpecificUnion.size < specificQSet.size) {
      const uncovered = Array.from(specificQSet).filter((t) => !coveredSpecificUnion.has(t));
      for (const uncTerm of uncovered) {
        if (selected.length >= maxSentences) break;
        const candidate = allScoredSentences.find(
          (s) =>
            !selectedTexts.has(s.text) &&
            s.coveredSpecific &&
            s.coveredSpecific.has(uncTerm) &&
            s.questionRelevance > 0
        );
        if (candidate) {
          selected.push(candidate);
          selectedTexts.add(candidate.text);
          for (const ct of candidate.coveredSpecific) coveredSpecificUnion.add(ct);
        }
      }
    }

    // 2. Aynı paragraftaki anaforsel devam cümlesi (örn: "Bu süreçte...", "Temel görevi...")
    if (selected.length < maxSentences && typeof topSent.sentIndex === 'number') {
      const nextFollowUp = allScoredSentences.find(
        (s) =>
          !selectedTexts.has(s.text) &&
          s.paragraphId === topSent.paragraphId &&
          s.sentIndex === topSent.sentIndex + 1 &&
          ANAPHORIC_START_REGEX.test(s.text)
      );
      if (nextFollowUp) {
        selected.push(nextFollowUp);
        selectedTexts.add(nextFollowUp.text);
      }
    }

    // 3. Kalan en alakalı destek cümleleri
    for (let idx = 1; idx < scoredSentences.length && selected.length < maxSentences; idx++) {
      const s = scoredSentences[idx];
      if (selectedTexts.has(s.text)) continue;

      let novelAOverlap = 0;
      for (const at of aTokenSet) {
        const isQWord = Array.from(qTokenSet).some((qt) => tokensMatch(qt, at));
        if (isQWord) continue;
        const inSelected = selected.some((sel) => sel.tokens.some((tt) => tokensMatch(tt, at)));
        if (inSelected) continue;
        if (s.tokens.some((st) => tokensMatch(st, at) || thesaurusService.areSynonyms(st, at))) {
          novelAOverlap++;
        }
      }

      if (
        topNonQConcepts.length >= 3 &&
        s.specificQOverlap < maxSpecificOverlap &&
        novelAOverlap === 0
      ) {
        continue;
      }
      if (
        s.relevance >= topScore * 0.6 ||
        (s.inTopParagraph && (novelAOverlap >= 1 || s.specificQOverlap >= maxSpecificOverlap))
      ) {
        selected.push(s);
        selectedTexts.add(s.text);
      }
    }

    bestSentences = selected;
  } else {
    bestSentences = retrievedByQuestion.slice(0, 1).map((r) => ({
      fileName: r.chunk.fileName,
      chunkId: r.chunk.id,
      text: r.chunk.text,
      tokens: r.chunk.tokens,
      tokenSet: r.chunk.tokenSet
    }));
  }

  const primarySourceFile = bestSentences[0]?.fileName || retrievedByQuestion[0].chunk.fileName;
  const referenceExcerpt = bestSentences.map((s) => s.text).join(' ');
  const sourceReference = `${primarySourceFile}: "${referenceExcerpt.slice(0, 220)}${
    referenceExcerpt.length > 220 ? '...' : ''
  }"`;

  // Durum 2: Öğrenci cevabı boş bırakmışsa
  const isBlankAnswer =
    !cleanAnswer ||
    /^(boş|bos|yok|-+|\.+|cevap\s*yok)$/i.test(cleanAnswer) ||
    answerTokens.length === 0;

  if (isBlankAnswer) {
    const blankSpecific = [];
    const blankExpected = [];
    for (const sent of bestSentences) {
      for (const tok of sent.tokens) {
        const isQ = Array.from(qTokenSet).some((qt) => tokensMatch(qt, tok));
        if (!isQ) {
          blankExpected.push(tok);
          if (!isGenericQuestionStem(tok)) {
            blankSpecific.push(tok);
          }
        }
      }
    }
    const blankMissing = Array.from(
      new Set(blankSpecific.length > 0 ? blankSpecific : blankExpected)
    ).slice(0, 6);

    return {
      questionNumber,
      pageSide,
      questionText: cleanQuestion,
      questionType: questionTypeInfo.type,
      questionTypeLabel: questionTypeInfo.typeLabel,
      conceptWeights: [],
      maxPoints: numericMax,
      maxPointsLabel: maxPointsLabel || `${numericMax} Puan`,
      studentAnswer: '(Cevap boş bırakılmış)',
      awardedPoints: 0,
      gradingConfidence: 0.98,
      sourceReference,
      missingConcepts: blankMissing,
      evaluationReasoning: `Öğrenci bu soruyu yanıtsız bırakmıştır. Ders kaynağına (${primarySourceFile}) göre beklenen bilgi: "${referenceExcerpt.slice(
        0,
        180
      )}"`
    };
  }

  // Durum 3: Öğrencinin cevabını ders kaynağındaki hedef kavramlarla karşılaştır
  const specificExpectedTokens = [];
  const expectedConceptTokens = [];
  const allRefTokens = [];
  for (const sent of bestSentences) {
    for (const tok of sent.tokens) {
      allRefTokens.push(tok);
      const isQuestionEcho = Array.from(qTokenSet).some((qt) => tokensMatch(qt, tok));
      if (!isQuestionEcho) {
        expectedConceptTokens.push(tok);
        if (!isGenericQuestionStem(tok)) {
          specificExpectedTokens.push(tok);
        }
      }
    }
  }

  const targetConcepts = Array.from(
    new Set(
      specificExpectedTokens.length > 0
        ? specificExpectedTokens
        : expectedConceptTokens.length > 0
        ? expectedConceptTokens
        : allRefTokens
    )
  );

  const conceptWeightsMap = questionClassifier.computeConceptWeights(
    targetConcepts,
    questionTypeInfo,
    bestSentences,
    ragIndex
  );

  // Olumsuzluk analizini önceden çıkar (yokluk eki parafrazı ve olumsuzlanmış zıt anlam eşdeğerliği için)
  const primaryChunkText = retrievedByQuestion[0]?.chunk?.text || referenceExcerpt;
  const refNegWords = extractExplicitNegationWords(referenceExcerpt);
  const ansNegWords = extractExplicitNegationWords(cleanAnswer);
  const refNegated = refNegWords.length > 0;
  const ansNegated = ansNegWords.length > 0;
  const refHasImplicitNeg = hasImplicitOrPrivativeNegation(referenceExcerpt);
  const chunkFolded = foldTurkish(primaryChunkText);

  const ansNegationSupportedByChunk =
    ansNegWords.length > 0 &&
    ansNegWords.every((nw) => chunkFolded.includes(nw));

  // Referans metinde "-sız/-siz/-suz/-süz" (örn: "zarsız") geçen kavramı öğrenci "<kök> bulunmaz / yoktur / değildir / içermez" diye ifade etmiş mi?
  const refRawWords = foldTurkish(referenceExcerpt).split(/[^a-z0-9]+/).filter(Boolean);
  const privativeStemsInRef = refRawWords
    .filter((rw) => rw.length >= 5 && (rw.endsWith('siz') || rw.endsWith('suz') || rw.endsWith('sizdir') || rw.endsWith('suzdur')))
    .map((rw) => rw.replace(/(?:sizdir|suzdur|siz|suz)$/, ''))
    .filter((s) => s.length >= 3);
  const privativeNegMarkerRegex =
    /^(?:bulunmaz|bulunmuyor|bulunmadi|bulunmamaktadir|yok|yoktur|yoktu|degil|degildir|degildi|icermez|icermiyor|icermedi|icermemektedir|tutmaz|tutmuyor|olmaz|olmuyor)$/;
  const ansParaphrasesPrivative =
    privativeStemsInRef.length > 0 &&
    privativeStemsInRef.some((ps) => answerTokens.some((at) => at === ps || tokensMatch(at, ps))) &&
    ansNegWords.length > 0 &&
    ansNegWords.every((nw) => privativeNegMarkerRegex.test(nw));

  // Olumsuzlanmış zıt anlamlı eşdeğerliği: örn. kaynakta "düşer/azalır" varken öğrenci "artmaz/yükselmez/artmıyor" yazdıysa
  const supportingNegatedAntonymWords = new Set();
  const negatedAntonymCreditTargets = new Set();
  for (const nw of ansNegWords) {
    const vStem = extractNegatedVerbStem(nw);
    if (!vStem) continue;
    const stemOfVStem = stemTurkishWord(vStem);
    for (const concept of targetConcepts) {
      if (
        thesaurusService.areAntonyms(vStem, concept) ||
        (stemOfVStem.length >= 3 && thesaurusService.areAntonyms(stemOfVStem, concept)) ||
        thesaurusService.areAntonyms(nw.replace(/(?:mez|maz|miyor|muyor|medi|madi|memektedir|mamaktadir)$/, ''), concept)
      ) {
        supportingNegatedAntonymWords.add(nw);
        negatedAntonymCreditTargets.add(concept);
      }
    }
  }

  // Öğrenci cevabındaki hangi kavramlar ders kaynağındaki hedef kavramlarla eşleşiyor?
  const matchedConcepts = [];
  const missingConcepts = [];
  const matchedConceptsMap = new Map();
  const conceptWeightsList = [];

  for (const concept of targetConcepts) {
    const wInfo = conceptWeightsMap.get(concept) || { weight: 1.0, role: 'secondary' };
    let matchRes = semanticMatcher.findConceptMatchInTokens(concept, answerTokens);

    // Yokluk eki parafrazı (örn: kaynak "zarsız", öğrenci "zar bulunmaz") kavram eşleşmesi olarak kabul edilir
    if (!matchRes.matched && ansParaphrasesPrivative && thesaurusService.isPrivativeToken(concept)) {
      const privBase = concept.replace(/(?:sizdir|suzdur|siz|suz)$/, '');
      if (privBase.length >= 3 && answerTokens.some((at) => at === privBase || tokensMatch(at, privBase))) {
        matchRes = {
          matched: true,
          stage: 'synonym',
          confidence: 0.94,
          matchedToken: `${privBase}+neg`
        };
      }
    }

    // Olumsuzlanmış zıt anlamlı eşdeğerliği (örn: kaynak "düşer", öğrenci "yükselmez / artmaz")
    if (!matchRes.matched && negatedAntonymCreditTargets.has(concept)) {
      matchRes = {
        matched: true,
        stage: 'synonym',
        confidence: 0.9,
        matchedToken: 'negated_antonym'
      };
    }

    conceptWeightsList.push({
      concept,
      weight: wInfo.weight,
      role: wInfo.role,
      matched: matchRes.matched,
      stage: matchRes.stage
    });

    if (matchRes.matched) {
      matchedConcepts.push(concept);
      matchedConceptsMap.set(concept, matchRes);
    } else {
      missingConcepts.push(concept);
    }
  }

  // missingConcepts listesini kavram önem ağırlığına göre büyükten küçüğe sırala
  missingConcepts.sort((a, b) => {
    const wA = conceptWeightsMap.get(a)?.weight || 1.0;
    const wB = conceptWeightsMap.get(b)?.weight || 1.0;
    return wB - wA;
  });

  // Öğrencinin cevabındaki kelimelerin ne kadarı genel olarak ders kaynaklarında doğrulandı?
  let verifiedAnswerTokens = 0;
  const unverifiedTokens = [];
  for (const at of answerTokens) {
    const inQuestion = Array.from(qTokenSet).some((qt) => tokensMatch(qt, at));
    if (inQuestion) {
      verifiedAnswerTokens += 0.5;
      continue;
    }

    const inRef =
      bestSentences.some((s) =>
        s.tokens.some((rt) => semanticMatcher.matchSemanticTokens(at, rt).matched)
      ) ||
      (ansParaphrasesPrivative && privativeStemsInRef.some((ps) => at === ps || tokensMatch(at, ps))) ||
      supportingNegatedAntonymWords.has(at);

    if (inRef) {
      verifiedAnswerTokens += 1;
    } else if (!isGenericQuestionStem(at)) {
      unverifiedTokens.push(at);
    } else {
      verifiedAnswerTokens += 0.5;
    }
  }

  const weightedMetrics = questionClassifier.computeWeightedRecall(
    targetConcepts,
    matchedConceptsMap,
    conceptWeightsMap
  );
  const fullTargetRecall = weightedMetrics.fullWeightedRecall;
  const conceptRecall = weightedMetrics.weightedRecall;
  const answerPrecision =
    answerTokens.length > 0 ? Math.min(1, verifiedAnswerTokens / answerTokens.length) : 0;
  const trigramSimilarity = jaccardSetSimilarity(
    buildCharTrigrams(cleanAnswer),
    buildCharTrigrams(referenceExcerpt)
  );

  // Etkin olumsuz kelimeler (yokluk parafrazı ve destekleyici olumsuzlanmış zıt anlamlılar hariç)
  const effectiveAnsNegWords = ansNegWords.filter((nw) => !supportingNegatedAntonymWords.has(nw));
  const hasEffectiveAnsNeg = effectiveAnsNegWords.length > 0;

  // Öğrencinin olumsuzladığı fiil kökü referans metinde olumlu olarak geçiyor mu? (Örn: "sağlar" vs "sağlanmamaktadır" / "sağlamıyor")
  const ansNegatesPositiveRefVerb =
    !ansParaphrasesPrivative &&
    effectiveAnsNegWords.some((nw) => {
      const vStem = extractNegatedVerbStem(nw);
      if (!vStem) return false;
      const stemOfVStem = stemTurkishWord(vStem);
      const matchedInRefTokens = bestSentences.some((s) =>
        s.tokens.some(
          (rt) =>
            (tokensMatch(rt, vStem) || (stemOfVStem.length >= 3 && tokensMatch(rt, stemOfVStem))) &&
            !refNegWords.some((rnw) => rnw.startsWith(vStem))
        )
      );
      const matchedInRefRawWords = refRawWords.some(
        (rw) => rw.startsWith(vStem) && !refNegWords.includes(rw)
      );
      return matchedInRefTokens || matchedInRefRawWords;
    });

  let hasContradiction = false;
  let contradictionType = null;

  if (
    hasEffectiveAnsNeg &&
    !ansParaphrasesPrivative &&
    (matchedConcepts.length > 0 || verifiedAnswerTokens > 0) &&
    !ansNegationSupportedByChunk
  ) {
    if ((!refNegated && !refHasImplicitNeg) || ansNegatesPositiveRefVerb) {
      hasContradiction = true;
      contradictionType = 'negation_polarity';
    }
  } else if (!ansNegated && refNegated && matchedConcepts.length > 0) {
    // Referans metinde olumsuzlanan bir fiili öğrenci açıkça olumlu olarak iddia ediyorsa (örn: "bulunmaz" -> "bulunur")
    const studentAffirmsNegatedRefVerb = refNegWords.some((rnw) => {
      const vStem = extractNegatedVerbStem(rnw);
      if (!vStem) return false;
      return answerTokens.some((at) => tokensMatch(at, vStem));
    });
    if (studentAffirmsNegatedRefVerb && matchedConcepts.length <= 2) {
      hasContradiction = true;
      contradictionType = 'negation_polarity';
    }
  }

  // Tümce düzeyinde zıt anlamlı kelime çelişkisi kontrolü:
  // (Bir tümcedeki olumsuzluk diğer tümcedeki zıt anlamlı çelişkiyi gizlemez!)
  if (!hasContradiction && (matchedConcepts.length > 0 || verifiedAnswerTokens > 0)) {
    const refTokensToCheck = Array.from(
      new Set([...targetConcepts, ...expectedConceptTokens])
    );
    const answerClauses = splitIntoClauses(cleanAnswer);
    const clausesToScan = answerClauses.length > 0 ? answerClauses : [cleanAnswer];

    const studentAssertsAntonym = clausesToScan.some((clause) => {
      const clauseNegs = extractExplicitNegationWords(clause);
      const clauseTokens = tokenizeTurkish(clause, { expandMwe: true });
      const clauseFoldedWords = foldTurkish(clause).split(/[^a-z0-9]+/).filter(Boolean);

      return refTokensToCheck.some((refTok) => {
        return clauseTokens.some((at) => {
          if (!thesaurusService.areAntonyms(refTok, at)) return false;

          // Bu tümcede at kavramı doğrudan olumsuzlanmışsa (örn: "artmaz", "artış olmaz") zıtlık değil uyumdur
          const isNegatedInClause =
            clauseNegs.some((cn) => {
              const vs = extractNegatedVerbStem(cn);
              return vs && (tokensMatch(vs, at) || thesaurusService.areSynonyms(vs, at));
            }) ||
            (clauseNegs.some((cn) => /^(?:degil|degildir|yok|yoktur|olmaz|olmuyor|olmadi)$/.test(cn)) &&
              clauseFoldedWords.length <= 5);
          if (isNegatedInClause) return false;

          // Referans hedef kavramları zaten bu terimi veya eş anlamlısını içeriyorsa (örn. her iki kutup karşılaştırılıyorsa) çelişki sayılmaz
          const atInTargetRef = refTokensToCheck.some(
            (rt) => tokensMatch(rt, at) || thesaurusService.areSynonyms(rt, at)
          );
          if (atInTargetRef) return false;

          // Öğrenci aynı cevapta referanstaki kavramı veya eş anlamlısını zaten olumlu olarak belirttiyse
          const studentHasRefTok = answerTokens.some(
            (otherAt) => tokensMatch(otherAt, refTok) || thesaurusService.areSynonyms(otherAt, refTok)
          );
          if (studentHasRefTok) return false;

          return true;
        });
      });
    });

    if (studentAssertsAntonym) {
      hasContradiction = true;
      contradictionType = 'antonym_contradiction';
    }
  }

  // Varlık-Nitelik Takası (Entity-Attribute Swap) Kontrolü (örn: TCP <-> UDP özellikleri yer değiştirmişse)
  const swapAnalysis = detectEntityAttributeSwap(
    referenceExcerpt,
    cleanAnswer,
    effectiveSpecificTokens,
    questionTypeInfo.type
  );
  if (!hasContradiction && swapAnalysis.hasEntitySwap) {
    hasContradiction = true;
    contradictionType = 'entity_attribute_swap';
  }

  // Sayısal / Tarihsel Olgu Doğrulaması (örn: kaynak 1299 derken öğrenci 1453 yazdıysa)
  const numericAudit = verifyNumericFacts(referenceExcerpt, cleanAnswer, cleanQuestion);
  const isNumericFocusedQuestion =
    /\b(?:hangi\s+y[ıi]l(?:da)?|ka[çc](?:t[ıi]r)?|ne\s+zaman|y[ıi]l[ıi]nda|port\w*|oran\w*|y[üu]zde\w*)\b/i.test(
      cleanQuestion
    );

  // Kalibre edilmiş puanlama formülü: kısa genel kelimelerle precision suistimalini önle
  const precisionGate = Math.min(1, conceptRecall * 1.6);
  let rawRatio = conceptRecall * 0.65 + answerPrecision * 0.25 * precisionGate + trigramSimilarity * 0.2;
  let hybridNeedsReview = false;
  let sourceStatus = 'grounded';

  if (hasContradiction) {
    rawRatio = matchedConcepts.length === 0 && verifiedAnswerTokens === 0 ? 0 : Math.min(rawRatio * 0.2, 0.2);
  } else if (matchedConcepts.length === 0) {
    if (mode === 'hybrid') {
      const provisional = computeHybridProvisionalRatio(cleanAnswer, answerTokens, questionTokens);
      if (provisional > 0) {
        rawRatio = Math.min(0.55, provisional);
        hybridNeedsReview = true;
        sourceStatus = 'unverified_in_sources';
      } else {
        rawRatio = 0;
      }
    } else {
      rawRatio = 0;
    }
  } else if (
    !numericAudit.hasNumericMismatch &&
    conceptRecall >= 0.7 &&
    fullTargetRecall >= 0.55 &&
    answerPrecision >= 0.65
  ) {
    // Anahtar kavramların çoğu doğru ifade edilmişse tam puana yaklaştır
    rawRatio = Math.min(1, rawRatio + 0.28);
  } else if (matchedConcepts.length > 0 && fullTargetRecall < 0.55) {
    // Kısmi cevaplarda tam puana sıçramayı engelle, orantılı kısmi puan ver
    rawRatio = Math.min(rawRatio, 0.75);
  }

  // Sayısal / tarihsel uyuşmazlık cezası (örn: yanlış kuruluş yılı, yanlış kromozom/port sayısı)
  if (!hasContradiction && numericAudit.hasNumericMismatch) {
    const numericCap = isNumericFocusedQuestion ? 0.25 : 0.5;
    rawRatio = Math.min(rawRatio * 0.55, numericCap);
  }

  if (
    mode === 'hybrid' &&
    !hasContradiction &&
    !numericAudit.hasNumericMismatch &&
    matchedConcepts.length > 0 &&
    unverifiedTokens.length >= 2 &&
    rawRatio < 0.95
  ) {
    const hybridBonus = Math.min(0.2, unverifiedTokens.length * 0.05);
    rawRatio = Math.min(1, rawRatio + hybridBonus);
    hybridNeedsReview = true;
    sourceStatus = 'partial_outside_sources';
  }

  rawRatio = Math.max(0, Math.min(1, rawRatio));

  let awardedPoints = Math.round(numericMax * rawRatio);
  if (rawRatio >= 0.82 && !hybridNeedsReview && !numericAudit.hasNumericMismatch) {
    awardedPoints = numericMax;
  } else if (rawRatio <= 0.08 && !hybridNeedsReview) {
    awardedPoints = 0;
  } else if (hybridNeedsReview && rawRatio > 0 && awardedPoints === 0 && numericMax >= 1) {
    awardedPoints = 1;
  }

  // Gerekçe oluşturma
  let evaluationReasoning = '';
  if (hasContradiction && contradictionType === 'entity_attribute_swap') {
    const swapDesc = swapAnalysis.swappedPairs
      .slice(0, 3)
      .map((p) => `"${p.attribute}" (${p.expectedEntity} yerine ${p.studentEntity})`)
      .join(', ');
    evaluationReasoning = `Öğrencinin cevabı ders kaynağındaki (${primarySourceFile}) bilgiyle çelişmektedir (karşılaştırılan kavramların özellikleri ters/çapraz eşleştirilmiştir: ${swapDesc}). Ders kaynağındaki doğru ifade: "${referenceExcerpt.slice(
      0,
      160
    )}".`;
  } else if (hasContradiction) {
    evaluationReasoning = `Öğrencinin cevabı ders kaynağındaki (${primarySourceFile}) bilgiyle çelişmektedir (olumlu/olumsuz yargı veya zıt anlam farkı). Ders kaynağındaki doğru ifade: "${referenceExcerpt.slice(
      0,
      160
    )}".`;
  } else if (numericAudit.hasNumericMismatch) {
    const numDesc = numericAudit.conflictingNumbers
      .slice(0, 3)
      .map((c) => `kaynakta "${c.expected}" iken cevapta "${c.given}"`)
      .join(', ');
    evaluationReasoning = `Öğrencinin cevabında ders kaynağındaki (${primarySourceFile}) sayısal/tarihsel olguyla uyuşmazlık tespit edilmiştir (${numDesc}). Bu nedenle puan kırılmıştır.`;
  } else if (sourceStatus === 'unverified_in_sources') {
    evaluationReasoning = `Öğrencinin cevabı ders kaynağındaki (${primarySourceFile}) kelimelerle doğrudan örtüşmemektedir; ancak Hibrit Mod aktif olduğundan farklı ifade / eş anlam olasılığına karşı geçici öneri puanı verilmiştir (akademisyen incelemesi önerilir).`;
  } else if (awardedPoints === numericMax) {
    evaluationReasoning = `Öğrencinin cevabı, yüklenen ders kaynağındaki (${primarySourceFile}) temel kavramlarla (${matchedConcepts
      .slice(0, 5)
      .join(', ')}) tam uyumludur. Tam puan (${numericMax}/${numericMax}) verilmiştir.`;
  } else if (awardedPoints > 0) {
    const matchedStr = matchedConcepts.slice(0, 4).join(', ') || 'temel ifadeler';
    const missingStr = missingConcepts.slice(0, 4).join(', ');
    evaluationReasoning = `Öğrencinin cevabı ders kaynağındaki (${primarySourceFile}) bazı anahtar kavramları (${matchedStr}) içermektedir ancak ${
      missingStr ? `kaynakta geçen (${missingStr}) unsurları eksik bırakılmıştır` : 'kapsam kısmi kalmıştır'
    }.`;
    if (unverifiedTokens.length > 0) {
      evaluationReasoning +=
        sourceStatus === 'partial_outside_sources'
          ? ' Hibrit Mod aktif olduğu için kaynak dışındaki ek ifadeler için de geçici öneri katkısı eklenmiştir (inceleme önerilir).'
          : ' Yüklenen ders kaynaklarında yer almayan ifadeler puanlamaya dahil edilmemiştir.';
    }
  } else {
    evaluationReasoning = `Öğrencinin cevabı, yüklenen ders kaynağındaki (${primarySourceFile}) referans bilgilerle örtüşmemektedir. Sadece ders kaynaklarına bağlı değerlendirme (RAG) kuralı gereği puan verilememiştir.`;
  }

  // Değerlendirme güven skoru (0..1)
  const matchedConfAvg =
    matchedConceptsMap.size > 0
      ? Array.from(matchedConceptsMap.values()).reduce((sum, m) => sum + (m.confidence || 1), 0) /
        matchedConceptsMap.size
      : 0.9;
  const gradingConfidence = Math.round(
    Math.max(
      0.35,
      Math.min(
        0.99,
        (hybridNeedsReview ? 0.55 : matchedConfAvg * 0.92) +
          (hasContradiction || numericAudit.hasNumericMismatch ? 0.04 : 0)
      )
    ) * 100
  ) / 100;

  return {
    questionNumber,
    pageSide,
    questionText: cleanQuestion,
    questionType: questionTypeInfo.type,
    questionTypeLabel: questionTypeInfo.typeLabel,
    conceptWeights: conceptWeightsList,
    weightedConceptRecall: Math.round(conceptRecall * 1000) / 1000,
    gradingConfidence,
    diagnostics: {
      contradictionType,
      hasNumericMismatch: numericAudit.hasNumericMismatch,
      conflictingNumbers: numericAudit.conflictingNumbers,
      hasEntitySwap: swapAnalysis.hasEntitySwap
    },
    maxPoints: numericMax,
    maxPointsLabel: maxPointsLabel || `${numericMax} Puan`,
    studentAnswer: cleanAnswer,
    awardedPoints,
    needsReview: hybridNeedsReview,
    sourceStatus,
    evaluationMode: mode,
    sourceReference,
    missingConcepts: awardedPoints >= numericMax ? [] : missingConcepts.slice(0, 6),
    evaluationReasoning
  };
}

module.exports = {
  foldTurkish,
  stemTurkishWord,
  tokenizeTurkish,
  buildRagIndex,
  retrieveRelevantChunks,
  checkQuestionSourceGrounding,
  extractExplicitNegationWords,
  extractNumericFacts,
  verifyNumericFacts,
  detectEntityAttributeSwap,
  evaluateQuestionWithStrictRag,
  thesaurusService,
  semanticMatcher,
  questionClassifier
};

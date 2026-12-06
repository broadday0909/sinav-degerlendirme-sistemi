/**
 * 4-Stage Semantic & Morphological Token Matcher for Turkish
 * Stages: 1. Exact -> 2. Stem/Morphology -> 3. Synonym -> 4. Bounded Damerau-Levenshtein
 * Safeguards: Minimum token length >= 5, first-char guard, max edit dist 1-2, antonym protection, false-friend protection.
 */

const thesaurusService = require('./thesaurusService');

function foldTurkish(text = '') {
  return thesaurusService.foldTurkish(text);
}

function stemTurkishWord(word) {
  return thesaurusService.stemTurkishWord(word);
}

/**
 * Damerau-Levenshtein Edit Distance (with adjacent transpositions)
 */
function damerauLevenshtein(source, target, maxDistance = Infinity) {
  if (source === target) return 0;
  const sLen = source.length;
  const tLen = target.length;
  if (sLen === 0) return tLen;
  if (tLen === 0) return sLen;
  if (Math.abs(sLen - tLen) > maxDistance) return maxDistance + 1;

  const d = [];
  for (let i = 0; i <= sLen; i++) {
    d[i] = new Array(tLen + 1);
    d[i][0] = i;
  }
  for (let j = 0; j <= tLen; j++) {
    d[0][j] = j;
  }

  for (let i = 1; i <= sLen; i++) {
    let rowMin = Infinity;
    for (let j = 1; j <= tLen; j++) {
      const cost = source[i - 1] === target[j - 1] ? 0 : 1;
      d[i][j] = Math.min(
        d[i - 1][j] + 1,       // deletion
        d[i][j - 1] + 1,       // insertion
        d[i - 1][j - 1] + cost // substitution
      );
      // transposition
      if (i > 1 && j > 1 && source[i - 1] === target[j - 2] && source[i - 2] === target[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
      if (d[i][j] < rowMin) rowMin = d[i][j];
    }
    if (rowMin > maxDistance) return maxDistance + 1;
  }

  return d[sLen][tLen];
}

/**
 * Sayısal token kontrolü (örn: 1299, 46, 80, 2024)
 * Sayılar kesinlikle önek veya fuzzy ile farklı sayılarla eşleştirilemez!
 */
function isNumericToken(tok = '') {
  return /^\d+(?:[.,]\d+)?%?$/.test(tok);
}

/**
 * OCR kaynaklı tipik harf/rakam karışıklıklarını (örn: klorop1ast -> kloroplast, alg0ritma -> algoritma)
 * yalnızca uzun kelimelerdeki (>5 harf) bulanık eşleşme aşamasında normalize eder.
 */
function normalizeOcrConfusions(word = '') {
  if (!word || isNumericToken(word)) return word;
  return word
    .replace(/0/g, 'o')
    .replace(/1/g, 'l')
    .replace(/rn/g, 'm')
    .replace(/vv/g, 'w');
}

/**
 * Türkçe kök ve biçimbilimsel ön ek / yumuşama eşleşmesi
 */
function tokensMatch(tokA, tokB) {
  if (!tokA || !tokB) return false;
  if (tokA === tokB) return true;

  // Sayısal tokenlar yalnızca birebir eşitlikte eşleşir (1299 != 12990, 145 != 1453)
  if (isNumericToken(tokA) || isNumericToken(tokB)) return false;

  // Biri kelime içinde OCR rakamı (örn: klorop1ast) içerirken diğeri içermiyorsa Stage 2 yerine Stage 4 OCR kurtarmasına bırak
  if (/\d/.test(tokA) !== /\d/.test(tokB)) return false;

  // Yokluk (-siz/-suz) ve olumsuz fiil kutupluluk koruması:
  // "baglanti" != "baglantisiz", "gerceklesir" != "gerceklesmez"
  if (thesaurusService.isPrivativeToken(tokA) !== thesaurusService.isPrivativeToken(tokB)) {
    return false;
  }
  if (thesaurusService.isNegativeVerbToken(tokA) !== thesaurusService.isNegativeVerbToken(tokB)) {
    return false;
  }

  const shortTok = tokA.length <= tokB.length ? tokA : tokB;
  const longTok = tokA.length <= tokB.length ? tokB : tokA;

  if (shortTok.length === 3 && longTok.length === 4 && longTok.startsWith(shortTok)) {
    return true;
  }
  if (shortTok.length < 4) return false;

  // Kısa kök tamamen uzun kökün öneki ise (örn: kloroplast -> kloroplastta, mitokondr -> mitokondri)
  // 4 harfli köklerin (para, veri, sana) uzun alakasız kelimelerle eşleşmesini engelle
  if (longTok.startsWith(shortTok)) {
    const diffLen = longTok.length - shortTok.length;
    // 1 harfli eklerde: sessiz harften sonra tek bir sessiz harf (örn: basın -> basınç) Türkçe çekim eki olamaz
    if (diffLen === 1) {
      const extraChar = longTok[shortTok.length];
      const isVowelEnding = /[aeıiuüoö]$/.test(shortTok);
      const isValidSingleSuffix = isVowelEnding
        ? /[aeıiuüoömnkr]/.test(extraChar)
        : /[aeıiuüoö]/.test(extraChar);
      if (!isValidSingleSuffix) {
        return false;
      }
    }
    const maxLenDiff = shortTok.length === 4 ? 2 : 5;
    return diffLen <= maxLenDiff;
  }

  // Ortak önek uzunluğunu hesapla
  let commonPrefixLen = 0;
  while (
    commonPrefixLen < shortTok.length &&
    shortTok[commonPrefixLen] === longTok[commonPrefixLen]
  ) {
    commonPrefixLen++;
  }

  // Uzun çekimli Türkçe kelimeler (örn: gerceklesir <-> gerceklestigi, paylastirilip <-> paylastirilmasi)
  if (commonPrefixLen >= 6) {
    return true;
  }

  // 5-6 harfli köklerde sondaki ünsüz yumuşaması / ünlü düşmesi (örn: belleg <-> bellek, kaynag <-> kaynak)
  if (
    commonPrefixLen >= 5 &&
    shortTok.length <= 6 &&
    commonPrefixLen >= shortTok.length - 1 &&
    longTok.length - shortTok.length <= 3
  ) {
    const tailA = shortTok[commonPrefixLen] || '';
    const tailB = longTok[commonPrefixLen] || '';
    const morphAlternation = /^[pbtdkgcçiuüıae]$/;
    if (tailA.length > 0 && tailB.length > 0 && morphAlternation.test(tailA) && morphAlternation.test(tailB)) {
      return true;
    }
  }

  return false;
}

/**
 * 4-Aşamalı Anlamsal Token Eşleştirici
 * @param {string} tokenA
 * @param {string} tokenB
 * @param {Object} options
 * @returns {{ matched: boolean, stage: 'exact'|'stem'|'synonym'|'fuzzy'|'none'|'antonym_blocked', confidence: number, similarity?: number }}
 */
function matchSemanticTokens(tokenA, tokenB, options = {}) {
  if (!tokenA || !tokenB) {
    return { matched: false, stage: 'none', confidence: 0 };
  }

  const tokA = foldTurkish(tokenA).trim();
  const tokB = foldTurkish(tokenB).trim();

  // Whitespace guard: Her iki tokenın da trim sonrası dolu olması zorunludur
  if (!tokA || !tokB) {
    return { matched: false, stage: 'none', confidence: 0 };
  }

  // Stage 1: Exact Match
  if (tokA === tokB) {
    return { matched: true, stage: 'exact', confidence: 1.0 };
  }

  // Sayısal tokenlar yalnızca birebir eşitlikte eşleşir (1299 != 1453)
  if (isNumericToken(tokA) || isNumericToken(tokB)) {
    return { matched: false, stage: 'none', confidence: 0 };
  }

  // Zıt anlamlılık koruması: Zıt kelimeler asla eşleştirilmez
  if (thesaurusService.areAntonyms(tokA, tokB)) {
    return { matched: false, stage: 'antonym_blocked', confidence: 0 };
  }

  // Yokluk (-siz/-suz) ve olumsuz fiil kutupluluk koruması
  const privMismatch =
    thesaurusService.isPrivativeToken(tokA) !== thesaurusService.isPrivativeToken(tokB);
  const negMismatch =
    thesaurusService.isNegativeVerbToken(tokA) !== thesaurusService.isNegativeVerbToken(tokB);

  // Stage 2: Turkish Stem / Morphology Match
  const stemA = stemTurkishWord(tokA);
  const stemB = stemTurkishWord(tokB);
  if (!privMismatch && !negMismatch && (stemA === stemB || tokensMatch(tokA, tokB) || tokensMatch(stemA, stemB))) {
    return { matched: true, stage: 'stem', confidence: 0.98 };
  }

  // Stage 3: Synonym Match
  if (thesaurusService.areSynonyms(tokA, tokB) || thesaurusService.areSynonyms(stemA, stemB)) {
    return { matched: true, stage: 'synonym', confidence: 0.92 };
  }

  // Stage 4: Bounded Damerau-Levenshtein Fuzzy Match (Typo / OCR Error Recovery)
  if (options.allowFuzzy !== false && !privMismatch && !negMismatch) {
    const minLen = Math.min(tokA.length, tokB.length);
    const maxLen = Math.max(tokA.length, tokB.length);

    // Safeguard 1: Kısa tokenlarda (<= 4 harf) fuzzy eşleşme kesinlikle yasak
    if (minLen <= 4) {
      return { matched: false, stage: 'none', confidence: 0 };
    }

    // Safeguard 2: İlk harf eşleşme zorunluluğu
    if (tokA[0] !== tokB[0]) {
      return { matched: false, stage: 'none', confidence: 0 };
    }

    // Safeguard 3: Maksimum uzunluk farkı en fazla 2 olabilir
    if (maxLen - minLen > 2) {
      return { matched: false, stage: 'none', confidence: 0 };
    }

    // Safeguard 4: Uzunluk aralığına göre sıkı edit distance ve benzerlik eşikleri
    const maxAllowedDist = minLen <= 7 ? 1 : 2;
    const dist = damerauLevenshtein(tokA, tokB, maxAllowedDist);

    if (dist <= maxAllowedDist) {
      const sim = 1 - dist / maxLen;
      const minSimThreshold = minLen <= 7 ? 0.86 : 0.82;
      if (sim >= minSimThreshold) {
        return { matched: true, stage: 'fuzzy', confidence: 0.85, similarity: sim };
      }
    }

    // OCR karakter karışıklığı kurtarma (örn: klorop1ast <-> kloroplast, alg0ritma <-> algoritma, rn <-> m)
    if (minLen >= 6) {
      const ocrA = normalizeOcrConfusions(tokA);
      const ocrB = normalizeOcrConfusions(tokB);
      if (ocrA !== tokA || ocrB !== tokB) {
        if (ocrA === ocrB || tokensMatch(ocrA, ocrB)) {
          return { matched: true, stage: 'fuzzy', confidence: 0.88, similarity: 0.95 };
        }
        const ocrDist = damerauLevenshtein(ocrA, ocrB, 1);
        if (ocrDist <= 1 && 1 - ocrDist / Math.max(ocrA.length, ocrB.length) >= 0.85) {
          return { matched: true, stage: 'fuzzy', confidence: 0.85, similarity: 1 - ocrDist / Math.max(ocrA.length, ocrB.length) };
        }
      }
    }

    // Kökler üzerinde de kontrollü fuzzy denemesi (örn: algortim vs algoritm)
    const minStemLen = Math.min(stemA.length, stemB.length);
    const maxStemLen = Math.max(stemA.length, stemB.length);
    if (minStemLen >= 5 && stemA[0] === stemB[0] && maxStemLen - minStemLen <= 2) {
      const maxStemDist = minStemLen <= 7 ? 1 : 2;
      const stemDist = damerauLevenshtein(stemA, stemB, maxStemDist);
      if (stemDist <= maxStemDist) {
        const stemSim = 1 - stemDist / maxStemLen;
        const minStemThreshold = minStemLen <= 7 ? 0.86 : 0.82;
        if (stemSim >= minStemThreshold) {
          return { matched: true, stage: 'fuzzy', confidence: 0.85, similarity: stemSim };
        }
      }
    }
  }

  return { matched: false, stage: 'none', confidence: 0 };
}

/**
 * Hedef kavram kökünü öğrencinin cevap token'ları arasında arar
 * @param {string} conceptStem
 * @param {Array<string>} answerTokens
 * @param {Object} options
 * @returns {{ matched: boolean, stage: string, confidence: number, matchedToken: string|null, similarity?: number }}
 */
function findConceptMatchInTokens(conceptStem, answerTokens = [], options = {}) {
  if (!conceptStem || !Array.isArray(answerTokens) || answerTokens.length === 0) {
    return { matched: false, stage: 'none', confidence: 0, matchedToken: null };
  }

  let bestMatch = null;

  for (const at of answerTokens) {
    const res = matchSemanticTokens(at, conceptStem, options);
    if (res.matched) {
      if (!bestMatch || res.confidence > bestMatch.confidence) {
        bestMatch = {
          matched: true,
          stage: res.stage,
          confidence: res.confidence,
          matchedToken: at,
          similarity: res.similarity
        };
        // Eğer tam veya kök eşleşmesi bulunduysa daha fazla aramaya gerek yok
        if (res.confidence >= 0.98) break;
      }
    }
  }

  if (bestMatch) {
    return bestMatch;
  }

  return { matched: false, stage: 'none', confidence: 0, matchedToken: null };
}

module.exports = {
  damerauLevenshtein,
  isNumericToken,
  normalizeOcrConfusions,
  tokensMatch,
  matchSemanticTokens,
  findConceptMatchInTokens
};

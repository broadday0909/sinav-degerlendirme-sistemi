/**
 * Pedagogical Question Type Classifier & Concept Importance Weighting
 * Supports: Definition (Tanım), Comparison (Karşılaştırma), Cause-Effect (Neden-Sonuç), Explanation (Açıklama)
 * Hierarchical precedence: Explicit parameter > Comparison > Cause-Effect > Definition > Fallback Explanation
 */

const thesaurusService = require('./thesaurusService');

const QUESTION_TYPES = {
  DEFINITION: 'definition',
  COMPARISON: 'comparison',
  CAUSE_EFFECT: 'cause_effect',
  EXPLANATION: 'explanation'
};

const QUESTION_TYPE_LABELS = {
  definition: 'Tanım',
  comparison: 'Karşılaştırma',
  cause_effect: 'Neden-Sonuç',
  explanation: 'Açıklama'
};

// Bilinen üst kavram (genus) kökleri
const GENUS_STEMS = new Set([
  'organel', 'yapi', 'protokol', 'durum', 'algoritm', 'surec', 'sistem',
  'model', 'ilke', 'prensip', 'birim', 'yordam', 'arac', 'kavram', 'metot',
  'cihaz', 'aygit', 'tabaka', 'katman', 'dizi', 'liste', 'ag', 'dugum'
]);

// Karşılaştırma / zıtlık boyutları
const CONTRAST_STEMS = new Set([
  'guvenil', 'guven', 'guvensiz', 'guvenilmez', 'sirali', 'sirasiz', 'hizli', 'yavas',
  'baglanti', 'baglantili', 'baglantisiz', 'paket', 'akis', 'gecikm', 'kayip', 'boyut', 'fark',
  'gecici', 'kalici', 'dogrusal', 'durumlu', 'durumsuz', 'senkron', 'asenkron', 'merkezi', 'dagitik',
  'oksijenli', 'oksijensiz', 'granullu', 'granulsuz'
]);

// Neden / Tetikleyici kökler
const CAUSE_STEMS = new Set([
  'isik', 'enerji', 'ram', 'yetersiz', 'artis', 'yuksek', 'tetik', 'neden',
  'sebep', 'kaynak', 'eksik', 'hata', 'sicaklik', 'basinc'
]);

// Sonuç / Çıktı kökler
const EFFECT_STEMS = new Set([
  'uretim', 'sentez', 'glikoz', 'oksijen', 'istikrar', 'dusur', 'artir',
  'minimize', 'sonuc', 'netice', 'hasila', 'cikti', 'urun', 'onlem', 'cozum'
]);

// Mekanizma / Süreç kökler
const MECHANISM_STEMS = new Set([
  'zincir', 'kural', 'guncel', 'sayfalama', 'kataliz', 'ilet', 'aktar',
  'islem', 'dongu', 'faktor', 'donusum', 'tepkime', 'reaksiyon'
]);

// Tanım ve genel sorularda yardımcı / niteleyici kökler (ikincil ağırlık)
const AUXILIARY_STEMS = new Set([
  'iki', 'uc', 'dort', 'bes', 'fazl', 'daha', 'birbir', 'biri', 'birkac',
  'bazi', 'tum', 'butun', 'her', 'herhangi', 'kendi', 'neden', 'oturu',
  'dolayi', 'suret', 'taraf', 'hal', 'gibi', 'birlikte', 'ayni', 'farkli',
  'yalnizc', 'yalniz', 'bask', 'bicim', 'sekil', 'edilemez', 'edilir'
]);

function normalizeOverrideType(rawType) {
  if (!rawType) return null;
  const s = thesaurusService.foldTurkish(String(rawType)).trim().toLowerCase();
  if (s === 'tanim' || s === 'definition') return QUESTION_TYPES.DEFINITION;
  if (s === 'karsilastirma' || s === 'comparison') return QUESTION_TYPES.COMPARISON;
  if (s === 'neden_sonuc' || s === 'neden-sonuc' || s === 'nedensonuc' || s === 'cause_effect' || s === 'cause-effect') {
    return QUESTION_TYPES.CAUSE_EFFECT;
  }
  if (s === 'aciklama' || s === 'explanation' || s === 'general') return QUESTION_TYPES.EXPLANATION;
  return null;
}

/**
 * Soru metnini analiz ederek pedagojik soru tipini tespit eder.
 * @param {string} questionText
 * @param {Object} options
 * @returns {{ type: string, typeLabel: string, confidence: number, isExplicit: boolean }}
 */
function detectQuestionType(questionText = '', options = {}) {
  // 1. Kullanıcı / Rubrik Parametresi (Explicit Override) Kontrolü
  const overrideRaw =
    options?.questionType ||
    (options?.questionTypes && options.questionNumber != null
      ? options.questionTypes[options.questionNumber] || options.questionTypes[String(options.questionNumber)]
      : null);

  const normalizedOverride = normalizeOverrideType(overrideRaw);
  if (normalizedOverride) {
    return {
      type: normalizedOverride,
      typeLabel: QUESTION_TYPE_LABELS[normalizedOverride],
      confidence: 1.0,
      isExplicit: true
    };
  }

  const q = String(questionText || '').trim();

  // 2. Öncelik 1: Karşılaştırma (Comparison)
  // "farkı nedir?" gibi ifadeler hem "fark" hem "nedir" içerir; karşılaştırma önceliklidir!
  const isComparison =
    /\b(?:karşılaştır(?:ınız|ın|arak|ıp|ma|ması|masını)?|karsilastir(?:iniz|in|arak|ip|ma|masi|masini)?|kıyasla(?:yınız|yın|yarak|yıp|ma|ması|masını)?|kiyasla(?:yiniz|yin|yarak|yip|ma|masi|masini)?|mukayese(?:si|sini)?)\b/i.test(q) ||
    /\b(?:fark(?:ı|i|lar|ları|lari)?\s+(?:nelerdir|nedir)|arasındaki\s+fark|arasindaki\s+fark|farkı\s+nedir|farki\s+nedir|farkları\s+nedir|farklari\s+nedir)\b/i.test(q) ||
    /\b(?:benzerlik(?:leri)?\s+ve\s+fark(?:ları|lari)?)\b/i.test(q) ||
    /\b(?:üstünlük|ustunluk|avantaj|dezavantaj(?:ları|lari)?)\b/i.test(q) ||
    /\b(?:ile|ve)\s+.+\s+(?:arasındaki|arasindaki)\b/i.test(q);

  if (isComparison) {
    return {
      type: QUESTION_TYPES.COMPARISON,
      typeLabel: QUESTION_TYPE_LABELS.comparison,
      confidence: 0.95,
      isExplicit: false
    };
  }

  // 3. Öncelik 2: Neden-Sonuç (Cause-Effect)
  const isCauseEffect =
    /\b(?:neden(?:dir|i|ini|leri|lerini)?(?:\s+(?:nelerdir|nedir|belirtiniz|aciklayiniz|açıklayınız|yaziniz|yazınız))?|nedeni\s+nedir|sebe[bp](?:i|ini|leri|lerini)?(?:\s+(?:nelerdir|nedir|belirtiniz|aciklayiniz|açıklayınız|yaziniz|yazınız))?|sebebi\s+nedir|niçin|nicin|niye|neden\s+olur|neden\s+kaynaklanır|neden\s+kaynaklanir)\b/i.test(q) ||
    /\b(?:nasıl\s+(?:çalışır|calisir|gerçekleşir|gerceklesir|oluşur|olusur|işler|isler)|mekanizması\s+nedir|mekanizmasi\s+nedir)\b/i.test(q) ||
    /\b(?:sonuç(?:ları|u)?\s+nelerdir|sonuc(?:lari|u)?\s+nelerdir|etki(?:si|leri)?\s+nedir|neye\s+yol\s+açar|neye\s+yol\s+acar|nasıl\s+sonuçlanır|nasil\s+sonuclanir|nasıl\s+önlenir|nasil\s+onlenir|temel\s+amacı\s+nedir|temel\s+amaci\s+nedir|temel\s+görevi\s+nedir|temel\s+gorevi\s+nedir|ne\s+işe\s+yarar|ne\s+ise\s+yarar|ne\s+üretilir|ne\s+uretilir)\b/i.test(q);

  if (isCauseEffect) {
    return {
      type: QUESTION_TYPES.CAUSE_EFFECT,
      typeLabel: QUESTION_TYPE_LABELS.cause_effect,
      confidence: 0.92,
      isExplicit: false
    };
  }

  // 4. Öncelik 3: Tanım (Definition)
  const isDefinition =
    /\b(?:nedir|nelerdir)\b/i.test(q) ||
    /\b(?:tanımlayınız|tanimlayiniz|tanımlayın|tanimlayin|tanımı\s+nedir|tanimi\s+nedir)\b/i.test(q) ||
    /\b(?:ne\s+demektir|ne\s+anlama\s+gelir|olarak\s+tanımlanır|olarak\s+tanimlanir|olarak\s+adlandırılır|olarak\s+adlandirilir)\b/i.test(q);

  if (isDefinition) {
    return {
      type: QUESTION_TYPES.DEFINITION,
      typeLabel: QUESTION_TYPE_LABELS.definition,
      confidence: 0.90,
      isExplicit: false
    };
  }

  // 5. Öncelik 4 / Fallback: Açıklama / Genel (Explanation)
  return {
    type: QUESTION_TYPES.EXPLANATION,
    typeLabel: QUESTION_TYPE_LABELS.explanation,
    confidence: 0.80,
    isExplicit: false
  };
}

/**
 * Referans cümlelerin Türkçe sözdiziminden kavram rolleri (neden, sonuç, karşıtlık) çıkarır.
 */
function inferSyntacticRoles(referenceSentences = []) {
  const roleHints = new Map();
  const causeCueRegex = /^(?:nedeniyl|yuzunden|dolayi|sayesind|kaynaklan|tetikl|nedeni|sebebi)/;
  const effectCueRegex = /^(?:sonucund|dolayisiyl|boylec|uret|olustur|sagl|yol|art|azal|dus|yuksel|onl|minim|engel)/;
  const contrastCueRegex = /^(?:ise|oysa|karsin|aksin|farkli|ancak|fakat|tersin)/;

  for (const sent of referenceSentences) {
    const toks = Array.isArray(sent?.tokens) ? sent.tokens : [];
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (causeCueRegex.test(t)) {
        for (let j = Math.max(0, i - 3); j < i; j++) {
          if (!roleHints.has(toks[j])) roleHints.set(toks[j], 'cause');
        }
      }
      if (effectCueRegex.test(t)) {
        for (let j = Math.max(0, i - 2); j <= Math.min(toks.length - 1, i + 2); j++) {
          if (j !== i && !roleHints.has(toks[j])) roleHints.set(toks[j], 'effect');
        }
      }
      if (contrastCueRegex.test(t)) {
        for (let j = Math.max(0, i - 2); j <= Math.min(toks.length - 1, i + 3); j++) {
          if (j !== i) roleHints.set(toks[j], 'contrast_dimension');
        }
      }
    }
  }
  return roleHints;
}

/**
 * Hedef kavramların pedagojik soru tipine, sözdizimsel rolüne ve bilgi-teorik IDF değerine göre önem ağırlıklarını hesaplar.
 * @param {Array<string>} targetConcepts
 * @param {Object} questionTypeInfo
 * @param {Array<Object>} referenceSentences
 * @param {Object} ragIndex
 * @returns {Map<string, { weight: number, role: string }>}
 */
function computeConceptWeights(targetConcepts = [], questionTypeInfo, referenceSentences = [], ragIndex = null) {
  const type = questionTypeInfo?.type || QUESTION_TYPES.EXPLANATION;
  const weightsMap = new Map();

  const numChunks = ragIndex?.chunks?.length || 1;
  const docFreq = ragIndex?.docFreq || null;
  const syntacticRoles = inferSyntacticRoles(referenceSentences);

  for (const concept of targetConcepts) {
    const cStem = thesaurusService.stemTurkishWord(concept);
    const isNumeric = /^\d+(?:[.,]\d+)?%?$/.test(cStem);
    const syntaxHint = syntacticRoles.get(concept) || syntacticRoles.get(cStem) || null;
    let baseWeight = 1.0;
    let role = 'secondary';

    if (isNumeric) {
      // Tarih, yıl, port numarası, kromozom sayısı, oran gibi sayısal olgular kritik ağırlık taşır
      baseWeight = 2.4;
      role = 'numeric_fact';
    } else {
      switch (type) {
        case QUESTION_TYPES.DEFINITION:
          if (AUXILIARY_STEMS.has(cStem)) {
            baseWeight = 1.0;
            role = 'secondary';
          } else if (GENUS_STEMS.has(cStem)) {
            baseWeight = 1.3;
            role = 'genus';
          } else {
            // Tanımın ayırıcı özelliği (differentia)
            baseWeight = 2.4;
            role = 'differentia';
          }
          break;

        case QUESTION_TYPES.COMPARISON:
          if (CONTRAST_STEMS.has(cStem) || CONTRAST_STEMS.has(concept) || syntaxHint === 'contrast_dimension') {
            baseWeight = 2.2;
            role = 'contrast_dimension';
          } else if (AUXILIARY_STEMS.has(cStem)) {
            baseWeight = 1.0;
            role = 'secondary';
          } else {
            // Karşılaştırılan varlıklar ve kritik terimler
            baseWeight = 2.0;
            role = 'entity';
          }
          break;

        case QUESTION_TYPES.CAUSE_EFFECT:
          if (EFFECT_STEMS.has(cStem) || syntaxHint === 'effect') {
            baseWeight = 2.3;
            role = 'effect';
          } else if (CAUSE_STEMS.has(cStem) || syntaxHint === 'cause') {
            baseWeight = 2.0;
            role = 'cause';
          } else if (MECHANISM_STEMS.has(cStem)) {
            baseWeight = 1.8;
            role = 'mechanism';
          } else if (AUXILIARY_STEMS.has(cStem)) {
            baseWeight = 1.0;
            role = 'secondary';
          } else {
            baseWeight = 1.3;
            role = 'secondary';
          }
          break;

        case QUESTION_TYPES.EXPLANATION:
        default:
          baseWeight = AUXILIARY_STEMS.has(cStem) ? 1.0 : 1.5;
          role = AUXILIARY_STEMS.has(cStem) ? 'secondary' : 'core';
          break;
      }
    }

    // Bilgi-Teorik IDF Düzeltmesi (Information-Theoretic Modulation)
    let idfFactor = 1.0;
    if (docFreq && docFreq.has(cStem)) {
      const df = docFreq.get(cStem) || 1;
      const idf = Math.log(1 + (numChunks - df + 0.5) / (df + 0.5));
      idfFactor = 0.85 + 0.3 * Math.min(1.0, Math.max(0, idf) / 2.0);
    }

    let finalWeight = Math.round(baseWeight * idfFactor * 10) / 10;
    finalWeight = Math.max(1.0, Math.min(2.5, finalWeight));

    weightsMap.set(concept, {
      weight: finalWeight,
      role
    });
  }

  return weightsMap;
}

/**
 * Ağırlıklı kavram kapsam oranını (weighted recall) hesaplar.
 * @param {Array<string>} targetConcepts
 * @param {Map<string, Object>|Array<string>} matchedConceptsMap
 * @param {Map<string, { weight: number, role: string }>} conceptWeights
 * @returns {{ weightedRecall: number, fullWeightedRecall: number, totalWeight: number, matchedWeight: number }}
 */
function computeWeightedRecall(targetConcepts = [], matchedConceptsMap, conceptWeights) {
  if (!Array.isArray(targetConcepts) || targetConcepts.length === 0) {
    return { weightedRecall: 0, fullWeightedRecall: 0, totalWeight: 0, matchedWeight: 0 };
  }

  let totalWeight = 0;
  let matchedWeight = 0;

  const isMatchedMap = matchedConceptsMap instanceof Map;
  const isMatchedArray = Array.isArray(matchedConceptsMap);

  for (const concept of targetConcepts) {
    const weightInfo = conceptWeights?.get(concept) || { weight: 1.0, role: 'secondary' };
    const w = weightInfo.weight || 1.0;
    totalWeight += w;

    let matched = false;
    let confidence = 1.0;

    if (isMatchedMap) {
      if (matchedConceptsMap.has(concept)) {
        matched = true;
        confidence = matchedConceptsMap.get(concept)?.confidence || 1.0;
      }
    } else if (isMatchedArray) {
      if (matchedConceptsMap.includes(concept)) {
        matched = true;
        confidence = 1.0;
      }
    }

    if (matched) {
      matchedWeight += w * confidence;
    }
  }

  const expectedWeight = Math.max(1, totalWeight * 0.75);
  const weightedRecall = totalWeight > 0 ? Math.min(1, matchedWeight / expectedWeight) : 0;
  const fullWeightedRecall = totalWeight > 0 ? matchedWeight / totalWeight : 0;

  return {
    weightedRecall: Math.round(weightedRecall * 1000) / 1000,
    fullWeightedRecall: Math.round(fullWeightedRecall * 1000) / 1000,
    totalWeight: Math.round(totalWeight * 100) / 100,
    matchedWeight: Math.round(matchedWeight * 100) / 100
  };
}

module.exports = {
  QUESTION_TYPES,
  QUESTION_TYPE_LABELS,
  detectQuestionType,
  computeConceptWeights,
  computeWeightedRecall
};

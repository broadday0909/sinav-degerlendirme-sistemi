import { describe, it, expect } from 'vitest';
const ragEngine = require('../src/services/ragEngine');
const thesaurusService = require('../src/services/thesaurusService');
const semanticMatcher = require('../src/services/semanticMatcher');
const questionClassifier = require('../src/services/questionClassifier');

describe('Milestone 1: Local Semantic & Question-Type Evaluation Engine', () => {

  // =========================================================================
  // 1. Thesaurus & Synset Service Tests
  // =========================================================================
  describe('1. Thesaurus & Synset Service Tests', () => {
    it('akademik ve teknik alanlardaki eş anlamlı kelimeleri doğru tespit etmelidir', () => {
      // Genel Akademik
      expect(thesaurusService.areSynonyms('neden', 'sebep')).toBe(true);
      expect(thesaurusService.areSynonyms('sonuç', 'netice')).toBe(true);
      expect(thesaurusService.areSynonyms('amaç', 'hedef')).toBe(true);
      expect(thesaurusService.areSynonyms('yöntem', 'metot')).toBe(true);
      expect(thesaurusService.areSynonyms('görev', 'işlev')).toBe(true);
      expect(thesaurusService.areSynonyms('hızlandırmak', 'katalizlemek')).toBe(true);
      expect(thesaurusService.areSynonyms('saklamak', 'depolamak')).toBe(true);

      // Bilgisayar Bilimleri
      expect(thesaurusService.areSynonyms('bellek', 'hafıza')).toBe(true);
      expect(thesaurusService.areSynonyms('islemci', 'cpu')).toBe(true);
      expect(thesaurusService.areSynonyms('yığın', 'stack')).toBe(true);
      expect(thesaurusService.areSynonyms('kuyruk', 'queue')).toBe(true);
      expect(thesaurusService.areSynonyms('hata', 'kusur')).toBe(true);
      expect(thesaurusService.areSynonyms('veri', 'data')).toBe(true);
      expect(thesaurusService.areSynonyms('kilitlenme', 'deadlock')).toBe(true);

      // Biyoloji & Kimya
      expect(thesaurusService.areSynonyms('üretim', 'sentez')).toBe(true);
      expect(thesaurusService.areSynonyms('bağışıklık', 'immunite')).toBe(true);
      expect(thesaurusService.areSynonyms('parçalama', 'yıkım')).toBe(true);
      expect(thesaurusService.areSynonyms('hücre', 'göze')).toBe(true);
      expect(thesaurusService.areSynonyms('çekirdek', 'nükleus')).toBe(true);
      expect(thesaurusService.areSynonyms('tepkime', 'reaksiyon')).toBe(true);

      // Ekonomi & Hukuk
      expect(thesaurusService.areSynonyms('denge', 'istikrar')).toBe(true);
      expect(thesaurusService.areSynonyms('yasa', 'kanun')).toBe(true);
      expect(thesaurusService.areSynonyms('yargı', 'mahkeme')).toBe(true);
    });

    it('zıt anlamlı (antonym) kelimeleri doğru tespit etmeli ve asla eş anlamlı saymamalıdır', () => {
      expect(thesaurusService.areAntonyms('artar', 'azalır')).toBe(true);
      expect(thesaurusService.areAntonyms('yükselir', 'düşer')).toBe(true);
      expect(thesaurusService.areAntonyms('yapım', 'yıkım')).toBe(true);
      expect(thesaurusService.areAntonyms('üretim', 'tüketim')).toBe(true);
      expect(thesaurusService.areAntonyms('anabolizma', 'katabolizma')).toBe(true);
      expect(thesaurusService.areAntonyms('güvenilir', 'güvensiz')).toBe(true);
      expect(thesaurusService.areAntonyms('iç', 'dış')).toBe(true);

      // Zıt anlamlı kelimeler eş anlamlı olamaz
      expect(thesaurusService.areSynonyms('artar', 'azalır')).toBe(false);
      expect(thesaurusService.areSynonyms('yükselir', 'düşer')).toBe(false);
      expect(thesaurusService.areSynonyms('yapım', 'yıkım')).toBe(false);
      expect(thesaurusService.areSynonyms('üretim', 'tüketim')).toBe(false);
    });

    it('çok kelimeli ifadeleri (MWE) ve kısaltmaları (acronym) çözümlemelidir', () => {
      expect(thesaurusService.resolveAcronymOrMwe('lifo')).toBe('son giren ilk cikar');
      expect(thesaurusService.resolveAcronymOrMwe('fifo')).toBe('ilk giren ilk cikar');
      expect(thesaurusService.resolveAcronymOrMwe('ysa')).toBe('yapay sinir aglari');
      expect(thesaurusService.resolveAcronymOrMwe('fiyat istikrari')).toBe('fiyat dengesi');
      expect(thesaurusService.areSynonyms('lifo', 'son giren ilk cikar')).toBe(true);

      // TCP MWE & Acronym Desteği (Challenger 1 Remediation)
      expect(thesaurusService.resolveAcronymOrMwe('TCP')).toBe('iletim kontrol protokolu');
      expect(thesaurusService.areSynonyms('TCP', 'iletim kontrol protokolü')).toBe(true);
      expect(thesaurusService.areSynonyms('TCP', 'transmission control protocol')).toBe(true);
    });
  });

  // =========================================================================
  // 2. 4-Stage Semantic Matcher & Fuzzy Guardrails
  // =========================================================================
  describe('2. 4-Stage Semantic Matcher & Fuzzy Guardrails', () => {
    it('Aşama 1 (Exact Match): Birebir aynı tokenları 1.0 güvenle eşleştirmelidir', () => {
      const res = semanticMatcher.matchSemanticTokens('kloroplast', 'kloroplast');
      expect(res.matched).toBe(true);
      expect(res.stage).toBe('exact');
      expect(res.confidence).toBe(1.0);
    });

    it('Aşama 2 (Stem/Morphology Match): Türkçe çekim ekli türevleri 0.98 güvenle eşleştirmelidir', () => {
      const res = semanticMatcher.matchSemanticTokens('organellerinden', 'organel');
      expect(res.matched).toBe(true);
      expect(res.stage).toBe('stem');
      expect(res.confidence).toBe(0.98);
    });

    it('Aşama 3 (Synonym Match): Eş anlamlı kelimeleri 0.92 güvenle eşleştirmelidir', () => {
      const res = semanticMatcher.matchSemanticTokens('hafızasında', 'bellek');
      expect(res.matched).toBe(true);
      expect(res.stage).toBe('synonym');
      expect(res.confidence).toBe(0.92);
    });

    it('Aşama 4 (Bounded Fuzzy): OCR ve el yazısı harf yer değiştirmelerini kontrollü eşleştirmelidir', () => {
      // algortima -> algoritma (ti <-> it harf yer değiştirmesi)
      const res = semanticMatcher.matchSemanticTokens('algortima', 'algoritma');
      expect(res.matched).toBe(true);
      expect(res.stage).toBe('fuzzy');
      expect(res.confidence).toBe(0.85);
      expect(res.similarity).toBeGreaterThanOrEqual(0.82);
    });

    it('Fuzzy Guardrail 1: 4 harf ve daha kısa kelimelerde fuzzy eşleştirme kesinlikle engellenmelidir', () => {
      // zar vs zor, pil vs dil, gen vs gün eşleşmemelidir
      expect(semanticMatcher.matchSemanticTokens('zar', 'zor').matched).toBe(false);
      expect(semanticMatcher.matchSemanticTokens('pil', 'dil').matched).toBe(false);
      expect(semanticMatcher.matchSemanticTokens('gen', 'gun').matched).toBe(false);
    });

    it('Fuzzy Guardrail 2: İlk harfi farklı olan kelimeler fuzzy eşleşmeye alınmamalıdır', () => {
      // İlk harf farklıysa OCR hatası kabul edilmez
      expect(semanticMatcher.matchSemanticTokens('fonksiyon', 'tonsiyon').matched).toBe(false);
    });

    it('Fuzzy Guardrail 3 (False-Friend Rejection): Bağışıklık ile Bağımsızlık asla eşleşmemelidir', () => {
      const res = semanticMatcher.matchSemanticTokens('bagisiklik', 'bagimsizlik');
      expect(res.matched).toBe(false);
      expect(res.stage).toBe('none');
    });

    it('Antonym Guard: Zıt anlamlı kelimeler stage="antonym_blocked" ile anında reddedilmelidir', () => {
      const res = semanticMatcher.matchSemanticTokens('artar', 'azalir');
      expect(res.matched).toBe(false);
      expect(res.stage).toBe('antonym_blocked');
      expect(res.confidence).toBe(0);
    });

    it('Fuzzy Guardrail 4: 5-7 harfli farklı kökler ve ünsüz değişim sınır durumları eşleşmemelidir (Challenger 1 Remediation)', () => {
      // basınç (fizik) vs basın (medya) - boşluk alternasyonu engellenmelidir
      expect(semanticMatcher.matchSemanticTokens('basınç', 'basın').matched).toBe(false);

      // denetim (audit) vs deneyim (experience) - 7 harfli farklı kelimeler
      expect(semanticMatcher.matchSemanticTokens('denetim', 'deneyim').matched).toBe(false);

      // toplum vs toplam - 6 harfli farklı kelimeler
      expect(semanticMatcher.matchSemanticTokens('toplum', 'toplam').matched).toBe(false);

      // Sadece boşluk içeren tokenlar eşleşmemelidir
      expect(semanticMatcher.matchSemanticTokens('   ', '   ').matched).toBe(false);
      expect(semanticMatcher.matchSemanticTokens('', '   ').matched).toBe(false);
    });

    it('findConceptMatchInTokens: Hedef kavramı öğrencinin cevap token dizisi içinde bulmalıdır', () => {
      const answerTokens = ['hafizasinda', 'saklanan', 'veriler', 'gecicidir'];
      const match = semanticMatcher.findConceptMatchInTokens('bellek', answerTokens);
      expect(match.matched).toBe(true);
      expect(match.stage).toBe('synonym');
      expect(match.matchedToken).toBe('hafizasinda');
    });
  });

  // =========================================================================
  // 3. Question Type Classifier & Pedagogical Hierarchy
  // =========================================================================
  describe('3. Question Type Classifier & Pedagogical Hierarchy', () => {
    it('Tanım (Definition) soru tipini başarıyla tespit etmelidir', () => {
      const q1 = questionClassifier.detectQuestionType('Deadlock (kilitlenme) nedir?');
      expect(q1.type).toBe('definition');
      expect(q1.typeLabel).toBe('Tanım');

      const q2 = questionClassifier.detectQuestionType('Kloroplast organelini tanımlayınız.');
      expect(q2.type).toBe('definition');
      expect(q2.typeLabel).toBe('Tanım');

      const q3 = questionClassifier.detectQuestionType('LIFO ilkesi ne anlama gelir?');
      expect(q3.type).toBe('definition');
      expect(q3.typeLabel).toBe('Tanım');
    });

    it('Karşılaştırma (Comparison) soru tipini başarıyla tespit etmelidir', () => {
      const q1 = questionClassifier.detectQuestionType('TCP ve UDP protokollerini karşılaştırınız.');
      expect(q1.type).toBe('comparison');
      expect(q1.typeLabel).toBe('Karşılaştırma');

      const q2 = questionClassifier.detectQuestionType('Granüllü ve granülsüz endoplazmik retikulum arasındaki farklar nelerdir?');
      expect(q2.type).toBe('comparison');
      expect(q2.typeLabel).toBe('Karşılaştırma');
    });

    it('Öncelik Kuralı: "farkı nedir?" gibi iç içe ifadelerde Karşılaştırma, Tanım tipine baskın gelmelidir', () => {
      // Hem "farkı" hem "nedir" içerir; karşılaştırma önceliklidir
      const q = questionClassifier.detectQuestionType('TCP ile UDP arasındaki temel fark nedir?');
      expect(q.type).toBe('comparison');
      expect(q.typeLabel).toBe('Karşılaştırma');
    });

    it('Neden-Sonuç (Cause-Effect) soru tipini başarıyla tespit etmelidir', () => {
      const q1 = questionClassifier.detectQuestionType('Fotosentez sürecinde ne üretilir ve nasıl gerçekleşir?');
      expect(q1.type).toBe('cause_effect');
      expect(q1.typeLabel).toBe('Neden-Sonuç');

      const q2 = questionClassifier.detectQuestionType('Aşırı öğrenme (overfitting) neden kaynaklanır ve nasıl önlenir?');
      expect(q2.type).toBe('cause_effect');
      expect(q2.typeLabel).toBe('Neden-Sonuç');

      const q3 = questionClassifier.detectQuestionType('Merkez bankası bağımsızlığının temel amacı nedir?');
      expect(q3.type).toBe('cause_effect');
      expect(q3.typeLabel).toBe('Neden-Sonuç');
    });

    it('Açıklama / Genel (Explanation) soru tipini fallback olarak tespit etmelidir', () => {
      const q = questionClassifier.detectQuestionType('İşletim sistemlerinde süreç yönetimini açıklayınız.');
      expect(q.type).toBe('explanation');
      expect(q.typeLabel).toBe('Açıklama');
    });

    it('Açık Parametre (Explicit Override) metin ipuçlarını geçersiz kılarak öncelik almalıdır', () => {
      // Metin "nedir" dese de açık parametre comparison ise Karşılaştırma olmalıdır
      const q = questionClassifier.detectQuestionType('Bellek nedir?', { questionType: 'karsilastirma' });
      expect(q.type).toBe('comparison');
      expect(q.typeLabel).toBe('Karşılaştırma');
      expect(q.isExplicit).toBe(true);
      expect(q.confidence).toBe(1.0);
    });

    it('Morfolojik ve Girişik Soru Kalıpları Öncelik Sıralaması (Challenger 2 Remediation)', () => {
      // Karşılaştırarak (-arak zarf fiil eki) -> Comparison
      const q1 = questionClassifier.detectQuestionType("Açıklayınız: X ile Y'yi karşılaştırarak nedenini belirtiniz");
      expect(q1.type).toBe('comparison');
      expect(q1.typeLabel).toBe('Karşılaştırma');

      // "X ile Y'nin karşılaştırmasını yapınız" (-masını isim fiil eki) -> Comparison
      const q2 = questionClassifier.detectQuestionType("X ile Y'nin karşılaştırmasını yapınız");
      expect(q2.type).toBe('comparison');
      expect(q2.typeLabel).toBe('Karşılaştırma');

      // "X'in nedeni nedir?" (nedeni nedir kalıbı) -> Cause-Effect
      const q3 = questionClassifier.detectQuestionType("X'in nedeni nedir?");
      expect(q3.type).toBe('cause_effect');
      expect(q3.typeLabel).toBe('Neden-Sonuç');

      // "X'in nedenlerini / sebeplerini açıklayınız" (çekimli neden/sebep) -> Cause-Effect
      const q4 = questionClassifier.detectQuestionType("X'in nedenlerini açıklayınız");
      expect(q4.type).toBe('cause_effect');
      expect(q4.typeLabel).toBe('Neden-Sonuç');

      const q5 = questionClassifier.detectQuestionType("X'in sebeplerini açıklayınız");
      expect(q5.type).toBe('cause_effect');
      expect(q5.typeLabel).toBe('Neden-Sonuç');
    });
  });

  // =========================================================================
  // 4. Concept Role Classification & Weighting
  // =========================================================================
  describe('4. Concept Role Classification & Weighting', () => {
    it('Tanım sorularında ayırıcı özelliklere (differentia) üst kavramdan (genus) daha yüksek ağırlık vermelidir', () => {
      const targetConcepts = ['durum', 'ilerleyeme', 'bekle', 'kaynak'];
      const qTypeInfo = { type: 'definition', typeLabel: 'Tanım' };
      const weights = questionClassifier.computeConceptWeights(targetConcepts, qTypeInfo);

      const genusWeight = weights.get('durum').weight;
      const diffWeight = weights.get('ilerleyeme').weight;

      expect(weights.get('durum').role).toBe('genus');
      expect(weights.get('ilerleyeme').role).toBe('differentia');
      expect(diffWeight).toBeGreaterThan(genusWeight);
      expect(diffWeight).toBeGreaterThanOrEqual(2.0);
    });

    it('Karşılaştırma sorularında karşılaştırma boyutlarına yüksek ağırlık vermelidir', () => {
      const targetConcepts = ['guvenil', 'hizli', 'protokol'];
      const qTypeInfo = { type: 'comparison', typeLabel: 'Karşılaştırma' };
      const weights = questionClassifier.computeConceptWeights(targetConcepts, qTypeInfo);

      expect(weights.get('guvenil').weight).toBeGreaterThanOrEqual(2.0);
      expect(weights.get('hizli').weight).toBeGreaterThanOrEqual(2.0);
    });

    it('computeWeightedRecall: Ağırlıklı kavram kapsamını doğru hesaplamalıdır', () => {
      const targetConcepts = ['durum', 'kilitlenme'];
      const weights = new Map([
        ['durum', { weight: 1.0, role: 'genus' }],
        ['kilitlenme', { weight: 2.0, role: 'differentia' }]
      ]);
      // Sadece kilitlenme eşleşmiş (ağırlık: 2.0 / 3.0)
      const matched = new Map([['kilitlenme', { confidence: 1.0 }]]);
      const metrics = questionClassifier.computeWeightedRecall(targetConcepts, matched, weights);

      expect(metrics.totalWeight).toBe(3.0);
      expect(metrics.matchedWeight).toBe(2.0);
      expect(metrics.fullWeightedRecall).toBeCloseTo(0.667, 2);
    });
  });

  // =========================================================================
  // 5. End-to-End Local Semantic Evaluation in Strict & Hybrid RAG
  // =========================================================================
  describe('5. End-to-End Local Semantic Evaluation in Strict & Hybrid RAG', () => {
    const csCourseDoc = [
      {
        fileName: 'bilgisayar_mimarisi.txt',
        text: 'Bilgisayarda bellek, program komutlarını ve verileri geçici olarak saklar. Hata tespiti için parite biti kullanılır. Geri yayılım algoritması ağırlıkları günceller.'
      }
    ];

    it('Eş Anlamlı Kelime Tanıma (Strict RAG): Öğrenci "hafıza", "kusur", "muhafaza" yazdığında tam puan almalıdır', () => {
      const ragIndex = ragEngine.buildRagIndex(csCourseDoc);
      const res = ragEngine.evaluateQuestionWithStrictRag({
        questionNumber: 1,
        questionText: 'Bilgisayarda bellek ne işe yarar ve hata tespiti nasıl yapılır?',
        maxPoints: 20,
        studentAnswer: 'Hafızada yönergeler ve veriler muhafaza edilir. Kusur belirleme amacıyla parite biti kullanılır.',
        ragIndex,
        evaluationMode: 'strict'
      });

      expect(res.awardedPoints).toBeGreaterThanOrEqual(18);
      expect(res.missingConcepts).toEqual([]);
      expect(res.questionType).toBe('cause_effect');
      expect(res.questionTypeLabel).toBe('Neden-Sonuç');
      expect(res.conceptWeights.length).toBeGreaterThan(0);
    });

    it('OCR / Yazım Varyasyonu Toleransı (Fuzzy Match): 1 harf yer değiştirmesi olan kelimeler kabul edilmelidir', () => {
      const ragIndex = ragEngine.buildRagIndex(csCourseDoc);
      const res = ragEngine.evaluateQuestionWithStrictRag({
        questionNumber: 2,
        questionText: 'Geri yayılım algoritması ne yapar?',
        maxPoints: 20,
        // "algortimasi" -> algoritma (ti <-> it transpozisyonu)
        studentAnswer: 'Geri yayilim algortimasi agirliklari gunceller.',
        ragIndex,
        evaluationMode: 'strict'
      });

      expect(res.awardedPoints).toBe(20);
      expect(res.missingConcepts).toEqual([]);
    });

    it('Kavram Ağırlıklandırma Farkı: Sadece üst kavramı yazan ile asıl ayırıcı özelliği yazan öğrencinin puan farkı doğrulanmalıdır', () => {
      const deadlockDoc = [
        {
          fileName: 'isletim_sistemleri.txt',
          text: 'Deadlock, iki veya daha fazla sürecin birbirinin kaynaklarını beklemesi nedeniyle sistemin ilerleyememesi durumudur.'
        }
      ];
      const ragIndex = ragEngine.buildRagIndex(deadlockDoc);

      // Öğrenci A: Sadece üst kavramı yazmış ("bir durumdur")
      const resA = ragEngine.evaluateQuestionWithStrictRag({
        questionNumber: 1,
        questionText: 'Deadlock nedir?',
        maxPoints: 20,
        studentAnswer: 'İşletim sisteminde ortaya çıkan genel bir durumdur.',
        ragIndex,
        evaluationMode: 'strict'
      });

      // Öğrenci B: Asıl ayırıcı özelliği (differentia) yazmış ("kaynak bekleme ve ilerleyememe")
      const resB = ragEngine.evaluateQuestionWithStrictRag({
        questionNumber: 1,
        questionText: 'Deadlock nedir?',
        maxPoints: 20,
        studentAnswer: 'Süreçlerin kaynakları beklemesi nedeniyle ilerleyememesidir.',
        ragIndex,
        evaluationMode: 'strict'
      });

      expect(resB.awardedPoints).toBeGreaterThan(resA.awardedPoints);
      expect(resB.awardedPoints).toBeGreaterThanOrEqual(16);
      expect(resA.awardedPoints).toBeLessThanOrEqual(8);
      // Eksik kavramların en başında en yüksek ağırlıklı eksik yer almalı
      expect(resA.missingConcepts.length).toBeGreaterThan(0);
    });

    it('Zıt Anlamlı Çelişki Reddi: Ders kaynağındaki fiilin zıttını yazan öğrenciye çelişki cezası verilmelidir', () => {
      const econDoc = [
        {
          fileName: 'iktisat.txt',
          text: 'Enflasyon yükseldiğinde paranın satın alma gücü düşer.'
        }
      ];
      const ragIndex = ragEngine.buildRagIndex(econDoc);

      // Yanlış Yön (Zıt anlamlı): "artar" iddia edilmiş
      const resContradiction = ragEngine.evaluateQuestionWithStrictRag({
        questionNumber: 1,
        questionText: 'Enflasyon yükseldiğinde paranın satın alma gücü ne olur?',
        maxPoints: 20,
        studentAnswer: 'Enflasyon yükseldiğinde paranın satın alma gücü artar.',
        ragIndex,
        evaluationMode: 'strict'
      });

      expect(resContradiction.awardedPoints).toBeLessThanOrEqual(4);
      expect(resContradiction.evaluationReasoning).toMatch(/çelişmektedir/i);

      // Doğru Yön (Eş anlamlı): "arttığında" ve "azalır"
      const resSynonym = ragEngine.evaluateQuestionWithStrictRag({
        questionNumber: 1,
        questionText: 'Enflasyon yükseldiğinde paranın satın alma gücü ne olur?',
        maxPoints: 20,
        studentAnswer: 'Enflasyon arttığında paranın satın alma gücü azalır.',
        ragIndex,
        evaluationMode: 'strict'
      });

      expect(resSynonym.awardedPoints).toBeGreaterThanOrEqual(18);
    });

    it('Katı (Strict) ve Hibrit (Hybrid) Mod Uyumluluğu Korunmalıdır', () => {
      const biologyDoc = [
        {
          fileName: 'biyoloji.txt',
          text: 'Kloroplast organeli fotosentez ile glikoz ve oksijen üretir.'
        }
      ];
      const ragIndex = ragEngine.buildRagIndex(biologyDoc);

      // Kaynak dışı soru: Kuantum dolanıklık
      const strictOutOfSource = ragEngine.evaluateQuestionWithStrictRag({
        questionNumber: 1,
        questionText: 'Kuantum dolanıklık nedir?',
        maxPoints: 20,
        studentAnswer: 'İki parçacığın durumlarının birbirine bağlı olmasıdır.',
        ragIndex,
        evaluationMode: 'strict'
      });
      expect(strictOutOfSource.awardedPoints).toBe(0);
      expect(strictOutOfSource.needsReview).toBe(false);
      expect(strictOutOfSource.sourceStatus).toBe('missing_in_sources');

      const hybridOutOfSource = ragEngine.evaluateQuestionWithStrictRag({
        questionNumber: 1,
        questionText: 'Kuantum dolanıklık nedir?',
        maxPoints: 20,
        studentAnswer: 'İki parçacığın durumlarının birbirine bağlı olmasıdır.',
        ragIndex,
        evaluationMode: 'hybrid'
      });
      expect(hybridOutOfSource.awardedPoints).toBeGreaterThan(0);
      expect(hybridOutOfSource.needsReview).toBe(true);
      expect(hybridOutOfSource.sourceStatus).toBe('missing_in_sources');
    });

    it('MWE / Kısaltma Tanıma: LIFO kısaltması ile "son giren ilk çıkar" eşleştirilmelidir', () => {
      const dataStructDoc = [
        {
          fileName: 'veri_yapilari.txt',
          text: 'Yığın veri yapısı son giren ilk çıkar prensibiyle çalışır.'
        }
      ];
      const ragIndex = ragEngine.buildRagIndex(dataStructDoc);

      const res = ragEngine.evaluateQuestionWithStrictRag({
        questionNumber: 1,
        questionText: 'Yığın veri yapısı hangi prensiple çalışır?',
        maxPoints: 20,
        studentAnswer: 'Yığın LIFO prensibine dayalı olarak çalışır.',
        ragIndex,
        evaluationMode: 'strict'
      });

      expect(res.awardedPoints).toBeGreaterThanOrEqual(16);
      expect(res.sourceStatus).toBe('grounded');
    });

    it('Kapsamlı Zıt Anlamlı Çelişki: Tersine çevrilmiş fotosentez cevabı (yıkım ve tüketim) çelişki cezası almalıdır (Challenger 1 Remediation)', () => {
      const bioDoc = [
        {
          fileName: 'biyoloji.txt',
          text: 'Fotosentez kloroplast organelinde gerçekleşen bir yapım reaksiyonudur ve glikoz üretimi sağlar.'
        }
      ];
      const ragIndex = ragEngine.buildRagIndex(bioDoc);

      const question = 'Fotosentez hangi yapıda gerçekleşir ve ne tür bir reaksiyondur?';
      const invertedAnswer = 'Fotosentez kloroplastta gerçekleşen yıkım ve katabolizma sürecidir ve glikoz tüketimi sağlar.';

      const res = ragEngine.evaluateQuestionWithStrictRag({
        questionNumber: 1,
        questionText: question,
        studentAnswer: invertedAnswer,
        maxPoints: 20,
        ragIndex,
        evaluationMode: 'strict'
      });

      // Zıt anlamlı çelişki cezası: en fazla %20 puan alabilir (<= 4 puan / 20)
      expect(res.awardedPoints).toBeLessThanOrEqual(4);
      expect(res.evaluationReasoning).toMatch(/çelişmektedir/i);
    });
  });
});

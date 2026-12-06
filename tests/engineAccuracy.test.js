import { describe, it, expect } from 'vitest';
const ragEngine = require('../src/services/ragEngine');
const thesaurusService = require('../src/services/thesaurusService');
const semanticMatcher = require('../src/services/semanticMatcher');
const visionExtractor = require('../src/services/visionExtractor');
const documentParser = require('../src/services/documentParser');
const evaluationService = require('../src/services/evaluationService');

describe('Engine Accuracy & Adversarial Verification Suite', () => {
  // =========================================================================
  // 1. Thesaurus Integrity & Privative / Negation Polarity Guards
  // =========================================================================
  describe('1. Morfoloji, Kutupluluk ve Sözlük Tutarlılığı', () => {
    it('ANTONYM_PAIRS içindeki hiçbir zıt çift asla eş anlamlı sayılmamalıdır', () => {
      for (const [a, b] of thesaurusService.ANTONYM_PAIRS) {
        expect(thesaurusService.areAntonyms(a, b)).toBe(true);
        expect(thesaurusService.areSynonyms(a, b)).toBe(false);
        expect(semanticMatcher.matchSemanticTokens(a, b).matched).toBe(false);
      }
    });

    it('yokluk eki (-sız/-siz) ile sahiplik eki (-lı/-li) zıt anlamlı olarak engellenmelidir', () => {
      const pairs = [
        ['oksijenli', 'oksijensiz'],
        ['granüllü', 'granülsüz'],
        ['zarlı', 'zarsız'],
        ['bağlantılı', 'bağlantısız'],
        ['sıralı', 'sırasız'],
        ['durumlu', 'durumsuz'],
        ['güvenilir', 'güvensizdir'],
        ['bağımlı', 'bağımsız']
      ];
      for (const [pos, neg] of pairs) {
        expect(thesaurusService.areAntonyms(pos, neg)).toBe(true);
        const match = semanticMatcher.matchSemanticTokens(pos, neg);
        expect(match.matched).toBe(false);
      }
      // Kök ve yokluk eki de (bağlantı vs bağlantısız) eşleşmemelidir
      expect(semanticMatcher.tokensMatch('baglanti', 'baglantisiz')).toBe(false);
      expect(semanticMatcher.tokensMatch('gerceklesir', 'gerceklesmez')).toBe(false);
    });

    it('sayısal tokenlar önek veya fuzzy ile farklı sayılarla eşleştirilmemelidir', () => {
      expect(semanticMatcher.matchSemanticTokens('1299', '1299').matched).toBe(true);
      expect(semanticMatcher.matchSemanticTokens('1299', '1298').matched).toBe(false);
      expect(semanticMatcher.matchSemanticTokens('1299', '1453').matched).toBe(false);
      expect(semanticMatcher.matchSemanticTokens('1299', '12990').matched).toBe(false);
      expect(semanticMatcher.matchSemanticTokens('12345', '12346').matched).toBe(false);
    });

    it('OCR karakter karışıklıkları uzun akademik terimlerde güvenle kurtarılmalıdır', () => {
      const m1 = semanticMatcher.matchSemanticTokens('klorop1ast', 'kloroplast');
      expect(m1.matched).toBe(true);
      expect(m1.stage).toBe('fuzzy');

      const m2 = semanticMatcher.matchSemanticTokens('alg0ritma', 'algoritma');
      expect(m2.matched).toBe(true);
      expect(m2.stage).toBe('fuzzy');

      // Güvenlik kalkanları bozulmamış olmalı
      expect(semanticMatcher.matchSemanticTokens('bagisiklik', 'bagimsizlik').matched).toBe(false);
      expect(semanticMatcher.matchSemanticTokens('zar', 'zor').matched).toBe(false);
    });

    it('çoklu Türkçe ekleri ve şimdiki zaman (-iyor) ekleri doğru köke inmelidir', () => {
      expect(thesaurusService.stemTurkishWord('hücrelerimizdeki')).toBe(
        thesaurusService.stemTurkishWord('hücre')
      );
      expect(thesaurusService.stemTurkishWord('bağımsızlığının')).toBe('bagimsiz');
      expect(thesaurusService.stemTurkishWord('özellikleri')).toBe('ozellik');
      expect(thesaurusService.stemTurkishWord('gerçekleşiyor')).toBe('gercekles');
      expect(thesaurusService.stemTurkishWord('üretiliyor')).toBe('uret');
      expect(thesaurusService.stemTurkishWord('durumsuzdur')).toBe('durumsuz');
      expect(thesaurusService.stemTurkishWord('benzersiz')).toBe('benzersiz');
    });
  });

  // =========================================================================
  // 2. Multi-Chunk Grounding & Synonym/MWE Retrieval
  // =========================================================================
  describe('2. Çoklu Parça (Multi-Chunk) Kaynak Bağlılığı ve Eş Anlamlı Getirme', () => {
    it('çoklu chunk içeren belgede tek ortak kelime tekrarı kaynak dışı soruyu geçirmemelidir', () => {
      const multiChunkDocs = [
        {
          fileName: 'ders_notlari.txt',
          text: [
            'Bölüm 1: Veri tabanı sistemlerinde birincil anahtar her satırı benzersiz tanımlar. Veri bütünlüğü önemlidir. '.repeat(4),
            'Bölüm 2: Veri yapılarında yığın son giren ilk çıkar prensibiyle çalışır. Veri erişimi sabit zamandadır. '.repeat(4),
            'Bölüm 3: Bilgisayar ağlarında veri paketleri yönlendiriciler üzerinden hedefe iletilir. Veri iletimi katmanlıdır. '.repeat(4),
            'Bölüm 4: İşletim sistemlerinde sanal bellek büyük veri kümelerinin disk desteğiyle işlenmesini sağlar. '.repeat(4)
          ].join('\n\n')
        }
      ];

      const ragIndex = ragEngine.buildRagIndex(multiChunkDocs);
      expect(ragIndex.chunks.length).toBeGreaterThanOrEqual(4);

      // "veri" kelimesi 4 chunk'ta da geçiyor ama "madenciliği" ve "Apriori" kaynakta HİÇ yok!
      const res = ragEngine.evaluateQuestionWithStrictRag({
        questionNumber: 1,
        questionText: 'Veri madenciliğinde Apriori algoritması nedir?',
        maxPoints: 20,
        studentAnswer: 'Birliktelik kurallarını keşfetmek için sık öğe kümelerini bulan algoritmadır.',
        ragIndex,
        evaluationMode: 'strict'
      });

      expect(res.sourceStatus).toBe('missing_in_sources');
      expect(res.awardedPoints).toBe(0);
    });

    it('soruda eş anlamlı veya MWE/kısaltma kullanıldığında kaynak doğru bulunup puanlanmalıdır', () => {
      const docs = [
        {
          fileName: 'donanim.txt',
          text:
            'Bellek, program komutlarını ve verileri geçici olarak saklar.\n\nMerkezi işlem birimi aritmetik ve mantıksal komutları işler.'
        }
      ];
      const ragIndex = ragEngine.buildRagIndex(docs);

      // Soru "Hafıza" diye soruyor, kaynakta sadece "Bellek" var
      const resSyn = ragEngine.evaluateQuestionWithStrictRag({
        questionNumber: 1,
        questionText: 'Hafıza ne işe yarar?',
        maxPoints: 20,
        studentAnswer: 'Program yönergelerini ve verileri geçici olarak depolar.',
        ragIndex,
        evaluationMode: 'strict'
      });
      expect(resSyn.sourceStatus).toBe('grounded');
      expect(resSyn.awardedPoints).toBeGreaterThanOrEqual(16);

      // Soru "CPU" diye soruyor, kaynakta sadece "Merkezi işlem birimi" var
      const resMwe = ragEngine.evaluateQuestionWithStrictRag({
        questionNumber: 2,
        questionText: 'CPU ne yapar?',
        maxPoints: 20,
        studentAnswer: 'Aritmetik ve mantıksal komutları işler.',
        ragIndex,
        evaluationMode: 'strict'
      });
      expect(resMwe.sourceStatus).toBe('grounded');
      expect(resMwe.awardedPoints).toBeGreaterThanOrEqual(16);
    });
  });

  // =========================================================================
  // 3. Negation (-miyor/-medi), Negated-Antonym Equivalence & Clause-Level Antonyms
  // =========================================================================
  describe('3. Olumsuzluk (-miyor/-medi), Olumsuzlanmış Zıt Anlam ve Tümce Düzeyi Çelişki', () => {
    it('-miyor ve -medi olumsuz fiilleriyle kaynakla çelişen cevapları yakalamalıdır', () => {
      const docs = [
        {
          fileName: 'aglar.txt',
          text: 'TCP protokolü paketlerin sıralı ve güvenilir teslim garantisi sağlar.'
        }
      ];
      const ragIndex = ragEngine.buildRagIndex(docs);

      const resMiyor = ragEngine.evaluateQuestionWithStrictRag({
        questionNumber: 1,
        questionText: 'TCP protokolü teslim garantisi sağlar mı?',
        maxPoints: 20,
        studentAnswer: 'TCP protokolü paketlerin sıralı ve güvenilir teslim garantisi sağlamıyor.',
        ragIndex,
        evaluationMode: 'strict'
      });
      expect(resMiyor.awardedPoints).toBeLessThanOrEqual(4);
      expect(resMiyor.evaluationReasoning).toMatch(/çelişmektedir/i);

      const resMedi = ragEngine.evaluateQuestionWithStrictRag({
        questionNumber: 2,
        questionText: 'TCP protokolü teslim garantisi sağlar mı?',
        maxPoints: 20,
        studentAnswer: 'TCP protokolü güvenilir teslim garantisi sağlamadı.',
        ragIndex,
        evaluationMode: 'strict'
      });
      expect(resMedi.awardedPoints).toBeLessThanOrEqual(4);
      expect(resMedi.evaluationReasoning).toMatch(/çelişmektedir/i);

      // "komedi", "trajedi" gibi kelimeler olumsuz fiil sanılmamalı
      expect(ragEngine.extractExplicitNegationWords('Klasik komedi ve trajedi türleri')).toEqual([]);
    });

    it('oksijenli/oksijensiz ve zarlı/zarsız gibi yokluk eki çelişkilerini yakalamalıdır', () => {
      const docs = [
        {
          fileName: 'biyoloji.txt',
          text:
            'Mitokondri hücrede oksijenli solunum yaparak ATP enerjisi üretir.\n\nRibozom zarsız bir organeldir ve protein sentezi yapar.'
        }
      ];
      const ragIndex = ragEngine.buildRagIndex(docs);

      const resOksijensiz = ragEngine.evaluateQuestionWithStrictRag({
        questionNumber: 1,
        questionText: 'Mitokondri nasıl enerji üretir?',
        maxPoints: 20,
        studentAnswer: 'Mitokondri oksijensiz solunum yaparak ATP enerjisi üretir.',
        ragIndex,
        evaluationMode: 'strict'
      });
      expect(resOksijensiz.awardedPoints).toBeLessThanOrEqual(4);
      expect(resOksijensiz.evaluationReasoning).toMatch(/çelişmektedir/i);

      const resZarli = ragEngine.evaluateQuestionWithStrictRag({
        questionNumber: 2,
        questionText: 'Ribozomun özellikleri nelerdir?',
        maxPoints: 20,
        studentAnswer: 'Ribozom zarlı bir organeldir ve protein sentezi yapar.',
        ragIndex,
        evaluationMode: 'strict'
      });
      expect(resZarli.awardedPoints).toBeLessThanOrEqual(4);
      expect(resZarli.evaluationReasoning).toMatch(/çelişmektedir/i);
    });

    it('olumsuzlanmış zıt anlamlı ifadeleri ("yükselmez, azalır") çelişki değil uyum saymalıdır', () => {
      const docs = [
        {
          fileName: 'iktisat.txt',
          text: 'Enflasyon yükseldiğinde paranın satın alma gücü düşer.'
        }
      ];
      const ragIndex = ragEngine.buildRagIndex(docs);

      const res = ragEngine.evaluateQuestionWithStrictRag({
        questionNumber: 1,
        questionText: 'Enflasyon yükseldiğinde paranın satın alma gücü ne olur?',
        maxPoints: 20,
        studentAnswer: 'Enflasyon artınca paranın satın alma gücü yükselmez, azalır.',
        ragIndex,
        evaluationMode: 'strict'
      });
      expect(res.awardedPoints).toBeGreaterThanOrEqual(16);
      expect(res.evaluationReasoning).not.toMatch(/çelişmektedir/i);
    });

    it('bir tümcedeki olumsuzluk diğer tümcedeki zıt anlamlı çelişkiyi gizlememelidir', () => {
      const docs = [
        {
          fileName: 'ekonomi.txt',
          text: 'Faiz oranı artırıldığında piyasadaki enflasyon düşer ve fiyat istikrarı sağlanır.'
        }
      ];
      const ragIndex = ragEngine.buildRagIndex(docs);

      const res = ragEngine.evaluateQuestionWithStrictRag({
        questionNumber: 1,
        questionText: 'Faiz oranı artırıldığında enflasyon nasıl etkilenir?',
        maxPoints: 20,
        studentAnswer: 'Müdahale olmaz ancak piyasadaki enflasyon yükselir.',
        ragIndex,
        evaluationMode: 'strict'
      });
      expect(res.awardedPoints).toBeLessThanOrEqual(4);
      expect(res.evaluationReasoning).toMatch(/çelişmektedir/i);
    });
  });

  // =========================================================================
  // 4. Multi-Paragraph Comparison Coverage & Entity-Attribute Swap Detection
  // =========================================================================
  describe('4. Karşılaştırma Sorularında Çoklu Paragraf Kapsamı ve Varlık-Nitelik Takası Tespiti', () => {
    const netDocs = [
      {
        fileName: 'bilgisayar_aglari.txt',
        text: [
          'TCP protokolü bağlantı yönelimli, sıralı ve güvenilir veri iletimi sağlar.',
          'UDP bağlantısız ve hızlı çalışır.'
        ].join('\n\n')
      }
    ];

    it('farklı paragraflardaki iki varlığı birlikte getirip doğru karşılaştırmaya tam puan vermelidir', () => {
      const ragIndex = ragEngine.buildRagIndex(netDocs);
      const resCorrect = ragEngine.evaluateQuestionWithStrictRag({
        questionNumber: 1,
        questionText: 'TCP ve UDP protokollerini karşılaştırınız.',
        maxPoints: 20,
        studentAnswer:
          'TCP bağlantı yönelimli, sıralı ve güvenilir veri iletimi sağlar. UDP ise bağlantısız ve hızlı çalışır.',
        ragIndex,
        evaluationMode: 'strict'
      });

      expect(resCorrect.questionType).toBe('comparison');
      expect(resCorrect.awardedPoints).toBeGreaterThanOrEqual(18);
      expect(resCorrect.diagnostics.hasEntitySwap).toBe(false);
    });

    it('TCP ve UDP özelliklerini ters/çapraz eşleştiren cevabı tespit edip çelişki cezası vermelidir', () => {
      const ragIndex = ragEngine.buildRagIndex(netDocs);
      const resSwapped = ragEngine.evaluateQuestionWithStrictRag({
        questionNumber: 1,
        questionText: 'TCP ve UDP protokollerini karşılaştırınız.',
        maxPoints: 20,
        studentAnswer:
          'UDP bağlantı yönelimli, sıralı ve güvenilir veri iletimi sağlar. TCP ise bağlantısız ve hızlı çalışır.',
        ragIndex,
        evaluationMode: 'strict'
      });

      expect(resSwapped.diagnostics.hasEntitySwap).toBe(true);
      expect(resSwapped.awardedPoints).toBeLessThanOrEqual(4);
      expect(resSwapped.evaluationReasoning).toMatch(/çelişmektedir|ters\/çapraz/i);
    });
  });

  // =========================================================================
  // 5. Numeric / Year Fact Verification & Anaphoric Continuation
  // =========================================================================
  describe('5. Sayısal/Tarihsel Olgu Doğrulaması ve Anaforsel Devam Cümlesi', () => {
    it('yanlış yıl veya sayı yazıldığında sayısal uyuşmazlık cezası vermelidir', () => {
      const histDocs = [
        {
          fileName: 'tarih.txt',
          text: 'Osmanlı Devleti 1299 yılında Söğüt ve Domaniç çevresinde Osman Gazi tarafından kurulmuştur.'
        }
      ];
      const ragIndex = ragEngine.buildRagIndex(histDocs);

      const resCorrect = ragEngine.evaluateQuestionWithStrictRag({
        questionNumber: 1,
        questionText: 'Osmanlı Devleti hangi yılda ve kim tarafından kurulmuştur?',
        maxPoints: 20,
        studentAnswer: 'Osmanlı Devleti 1299 yılında Söğüt ve Domaniç çevresinde Osman Gazi tarafından kurulmuştur.',
        ragIndex,
        evaluationMode: 'strict'
      });
      expect(resCorrect.awardedPoints).toBe(20);
      expect(resCorrect.diagnostics.hasNumericMismatch).toBe(false);

      const resWrongYear = ragEngine.evaluateQuestionWithStrictRag({
        questionNumber: 1,
        questionText: 'Osmanlı Devleti hangi yılda ve kim tarafından kurulmuştur?',
        maxPoints: 20,
        studentAnswer: 'Osmanlı Devleti 1453 yılında Söğüt ve Domaniç çevresinde Osman Gazi tarafından kurulmuştur.',
        ragIndex,
        evaluationMode: 'strict'
      });
      expect(resWrongYear.diagnostics.hasNumericMismatch).toBe(true);
      expect(resWrongYear.awardedPoints).toBeLessThanOrEqual(6);
      expect(resWrongYear.evaluationReasoning).toMatch(/1299/);
      expect(resWrongYear.evaluationReasoning).toMatch(/1453/);
    });

    it('anaforsel devam cümlesi ("Bu organel...") öğrenci eksik bıraktığında da referansta tutulmalıdır', () => {
      const bioDocs = [
        {
          fileName: 'hucre.txt',
          text: 'Mitokondri hücrede oksijenli solunumun gerçekleştiği organeldir. Bu organel hücre için gerekli ATP enerjisini üretir.'
        }
      ];
      const ragIndex = ragEngine.buildRagIndex(bioDocs);

      // Öğrenci 2. cümledeki ATP bilgisini tamamen atlamış
      const resPartial = ragEngine.evaluateQuestionWithStrictRag({
        questionNumber: 1,
        questionText: 'Mitokondri nedir?',
        maxPoints: 20,
        studentAnswer: 'Oksijenli solunumun gerçekleştiği organeldir.',
        ragIndex,
        evaluationMode: 'strict'
      });

      const resFull = ragEngine.evaluateQuestionWithStrictRag({
        questionNumber: 1,
        questionText: 'Mitokondri nedir?',
        maxPoints: 20,
        studentAnswer: 'Oksijenli solunumun gerçekleştiği organeldir ve hücre için gerekli ATP enerjisini üretir.',
        ragIndex,
        evaluationMode: 'strict'
      });

      expect(resPartial.awardedPoints).toBeLessThan(20);
      expect(resFull.awardedPoints).toBeGreaterThan(resPartial.awardedPoints);
      expect(resPartial.missingConcepts.some((c) => c === 'atp' || c === 'enerj')).toBe(true);
    });

    it('hibrit modda yalnızca soruyu tekrarlayan cevaba puan vermemelidir', () => {
      const docs = [
        { fileName: 'biyoloji.txt', text: 'Fotosentez kloroplast organelinde gerçekleşir.' }
      ];
      const ragIndex = ragEngine.buildRagIndex(docs);

      const resEcho = ragEngine.evaluateQuestionWithStrictRag({
        questionNumber: 1,
        questionText: 'Kuantum dolanıklık nedir?',
        maxPoints: 20,
        studentAnswer: 'Kuantum dolanıklık.',
        ragIndex,
        evaluationMode: 'hybrid'
      });
      expect(resEcho.awardedPoints).toBe(0);
    });
  });

  // =========================================================================
  // 6. OCR Artifact Repair, Point Parsing, Document Normalization & LLM Auditor
  // =========================================================================
  describe('6. OCR Onarımı, Belge Normalizasyonu ve Uzak LLM Strict RAG Denetimi', () => {
    it('OCR başlık/puan/tireleme hatalarını ve satır içi Cevap ayrımını doğru onarmalıdır', () => {
      const noisyOcr = [
        'S0ru 1 (2O Puam): Fotosentez hangi organelde gerceklesir?',
        'Cevap; Bitkilerde kloroplastta foto-',
        'sentez gerceklesir.',
        '2) [30 p.] Mitokondri nedir? Cevap: ATP ureten organeldir.'
      ].join('\n');

      const parsed = visionExtractor.parseQuestionsFromOcrText(noisyOcr, 'Ön Yüz', 1);
      expect(parsed).toHaveLength(2);
      expect(parsed[0].questionNumber).toBe(1);
      expect(parsed[0].maxPoints).toBe(20);
      expect(parsed[0].studentAnswer).toContain('fotosentez');
      expect(parsed[1].questionNumber).toBe(2);
      expect(parsed[1].maxPoints).toBe(30);
      expect(parsed[1].studentAnswer).toContain('ATP ureten organeldir');

      expect(visionExtractor.extractPointValue('Soru 3 (25 p.)').maxPoints).toBe(25);
      expect(visionExtractor.extractPointValue('Soru 4 Değer: 15 puan').maxPoints).toBe(15);
      expect(visionExtractor.extractPointValue('Soru 5 (30 puanlık)').maxPoints).toBe(30);
    });

    it('documentParser ligatür ve satır sonu tireleme karakterlerini normalize etmelidir', async () => {
      const rawTxt = 'ﬁyat istikrarı ve kloro-\nplast\u00A0organeli ﬂora içinde bulunur.';
      const doc = await documentParser.parseCourseDocument({
        originalname: 'notlar.txt',
        mimetype: 'text/plain',
        buffer: Buffer.from(rawTxt, 'utf8')
      });
      expect(doc.text).toContain('fiyat');
      expect(doc.text).toContain('kloroplast organeli');
      expect(doc.text).toContain('flora');
    });

    it('verifyAndGroundLlmResult uzak LLM halüsinasyonlarını ve boş cevap puanlarını Strict RAG ile engellemelidir', () => {
      const parsedDocs = [
        {
          fileName: 'biyoloji.txt',
          fileType: 'TXT',
          sizeBytes: 120,
          text: 'Fotosentez bitkilerde kloroplast organelinde gerçekleşir ve glikoz ile oksijen üretir.'
        }
      ];
      const ragIndex = ragEngine.buildRagIndex(parsedDocs);

      // Uzak LLM'in kaynak dışı bir soruya halüsinasyonla 18/20, boş cevaba 5/20 verdiği senaryo
      const fakeLlmNormalized = evaluationService.normalizeEvaluationResult(
        {
          questions: [
            {
              questionNumber: 1,
              pageSide: 'Ön Yüz',
              questionText: 'Fotosentez hangi organelde gerçekleşir?',
              maxPoints: 40,
              studentAnswer: 'Kloroplast organelinde gerçekleşir.',
              awardedPoints: 36,
              sourceReference: 'Uydurma_Kaynak.pdf: sayfa 12',
              evaluationReasoning: 'Doğru cevap.'
            },
            {
              questionNumber: 2,
              pageSide: 'Ön Yüz',
              questionText: 'Kuantum bilgisayarlarda Qubit nedir?',
              maxPoints: 30,
              studentAnswer: 'Süperpozisyon durumundaki kuantum bitidir.',
              awardedPoints: 28,
              sourceReference: 'Genel bilgi',
              evaluationReasoning: 'Akademik olarak doğrudur.'
            },
            {
              questionNumber: 3,
              pageSide: 'Ön Yüz',
              questionText: 'Fotosentezde ne üretilir?',
              maxPoints: 30,
              studentAnswer: '(Cevap boş bırakılmış)',
              awardedPoints: 5,
              sourceReference: 'biyoloji.txt',
              evaluationReasoning: 'Kısmi.'
            }
          ]
        },
        parsedDocs,
        [{ pageSide: 'Ön Yüz', fileName: 'on.png' }],
        'strict'
      );

      const audited = evaluationService.verifyAndGroundLlmResult(
        fakeLlmNormalized,
        ragIndex,
        parsedDocs,
        'strict'
      );

      // Q1: Kaynakta var -> puan korunur, uydurma dosya adı gerçek kaynak dosya adıyla ilişkilendirilir, questionType doldurulur
      expect(audited.questions[0].awardedPoints).toBe(36);
      expect(audited.questions[0].sourceReference).toContain('biyoloji.txt');
      expect(audited.questions[0].questionType).toBeTruthy();

      // Q2: Kaynakta HİÇ yok -> Strict RAG denetimi halüsinasyonu 0 puana indirir!
      expect(audited.questions[1].awardedPoints).toBe(0);
      expect(audited.questions[1].sourceStatus).toBe('missing_in_sources');

      // Q3: Boş cevap -> 0 puana indirilir!
      expect(audited.questions[2].awardedPoints).toBe(0);

      // Toplam puanlar yeniden hesaplanmalı: 36 + 0 + 0 = 36 / 100
      expect(audited.totalAwardedPoints).toBe(36);
      expect(audited.totalMaxPoints).toBe(100);
    });
  });
});

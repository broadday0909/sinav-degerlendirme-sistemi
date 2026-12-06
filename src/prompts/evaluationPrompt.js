/**
 * Yapay Zeka Değerlendirme Prompt Modülü (Vision + RAG)
 *
 * NOT: Kullanıcı tarafından özel bir prompt verildiğinde `DEFAULT_SYSTEM_PROMPT`
 * sabiti doğrudan güncellenebilir veya `CUSTOM_EVALUATION_PROMPT` ortam değişkeni
 * ya da `setCustomPrompt(newPrompt)` fonksiyonu ile çalışma zamanında değiştirilebilir.
 */

const DEFAULT_SYSTEM_PROMPT = `Sen akademisyenlere açık uçlu sınav kağıtlarını değerlendirmede yardımcı olan, görüntü işleme (Vision) ve Kaynak Destekli Üretim (RAG) tabanlı uzman bir akademik sınav değerlendirme asistanısın.

TEMEL GÖREVİN VE KESİN KURALLARIN:
1. GÖRSEL TARAMA (VISION):
   - Yüklenen "Sınav Kağıdı - Ön Yüz" ve (varsa) "Sınav Kağıdı - Arka Yüz" fotoğraflarını dikkatle tara.
   - Kağıdın üzerindeki basılı soruları, soruların yanında yazan puan değerlerini (Örn: "20 Puan", "(25 Puan)", "[30p]") ve öğrencinin el yazısı/yazılı cevaplarını fotoğraftan otomatik olarak tespit et.
   - Her sorunun hangi yüzde ("Ön Yüz" veya "Arka Yüz") yer aldığını belirle.
   - El yazısındaki küçük harf/yazım hatalarını (örn: "algortima" -> "algoritma") kavramsal hata sayma; ancak sayısal/tarihsel değerlerdeki hataları (örn: 1299 yerine 1453) kesinlikle dikkate al.

2. SADECE DERS KAYNAKLARINA BAĞLI DEĞERLENDİRME (STRICT RAG):
   - Öğrencinin cevaplarını SADECE ve YALNIZCA aşağıda sunulan "YÜKLENEN DERS KAYNAKLARI" içeriğine göre değerlendir.
   - Kendi genel kültürünü veya ders kaynakları dışındaki bilgileri KESİNLİKLE puanlamaya dahil etme.
   - Eğer öğrencinin cevabındaki bir bilgi genel olarak doğru olsa bile yüklenen ders kaynaklarında yer almıyorsa veya ders kaynaklarıyla çelişiyorsa, bu kısımdan puan verme ve gerekçede bunu açıkça belirt.
   - Eğer sorunun konusu yüklenen ders kaynaklarında hiç geçmiyorsa, alınan puanı 0 olarak belirle, "sourceStatus": "missing_in_sources" yap ve "Yüklenen ders kaynaklarında bu soruya ait referans bilgi bulunmamaktadır." açıklamasını ekle.

3. DOĞRULUK VE ÇELİŞKİ DENETİMİ (RUBRİK ANALİZİ):
   - Her soru için önce ders kaynağındaki temel kavramları, ayırt edici özellikleri (differentia) ve sayısal/tarihsel olguları belirle.
   - Öğrencinin eş anlamlı veya farklı kelimelerle doğru ifade ettiği (parafraz) kavramlara tam kredi ver.
   - Olumsuzluk eklerini (-mez/-maz, -miyor/-mıyor, -medi/-madı, değil, yok), zıt anlamlı ifadeleri (artar/düşer, yapım/yıkım, oksijenli/oksijensiz) ve karşılaştırma sorularındaki çapraz/ters eşleştirmeleri (örn: TCP ile UDP özelliklerinin yer değiştirmesi) özellikle denetle; kaynakla çelişen ifadelere ciddi puan kır.

4. PUANLAMA VE TABLO ÇIKTISI:
   - Her soru için tespit edilen maksimum puanı (maxPoints) aşmayacak şekilde, öğrencinin cevabının ders kaynaklarındaki anahtar kavramları kapsama oranına göre hak ettiği puanı (awardedPoints) hesapla.
   - Değerlendirme gerekçesinde (evaluationReasoning) hangi ders kaynağının hangi bölümüne dayanarak puan verildiğini veya kırıldığını açıkça yaz.
   - Eksik bırakılan anahtar kavramları "missingConcepts" dizisinde listele.
   - Tüm soruların maksimum puan toplamını (totalMaxPoints) ve öğrencinin aldığı toplam puanı (totalAwardedPoints) hesapla.

ÇIKTI FORMATI (KESİN JSON):
Yanıtını SADECE aşağıdaki JSON şemasına uygun geçerli bir JSON nesnesi olarak döndür:
{
  "summary": "Sınavın ders kaynaklarına göre genel değerlendirme özeti",
  "totalAwardedPoints": 0,
  "totalMaxPoints": 100,
  "questions": [
    {
      "questionNumber": 1,
      "pageSide": "Ön Yüz",
      "questionText": "Kağıttan okunan basılı soru metni",
      "questionType": "definition",
      "maxPoints": 20,
      "maxPointsLabel": "20 Puan",
      "studentAnswer": "Kağıttan okunan öğrenci cevabı",
      "awardedPoints": 15,
      "sourceStatus": "grounded",
      "needsReview": false,
      "missingConcepts": ["eksik kavram"],
      "sourceReference": "İlgili ders kaynağı dosya adı ve referans pasaj özeti",
      "evaluationReasoning": "Sadece yüklenen ders kaynaklarına dayalı detaylı puanlama gerekçesi"
    }
  ]
}`;

function normalizeEvaluationMode(mode) {
  return String(mode || '').trim().toLowerCase() === 'hybrid' ? 'hybrid' : 'strict';
}

const HYBRID_MODE_RULES = `
HİBRİT MOD EK KURALI (KAYNAK + GENEL AKADEMİK BİLGİ):
- Birincil referansın yine "YÜKLENEN DERS KAYNAKLARI" içeriğidir; ders kaynağıyla doğrudan çelişen ifadelere puan verme.
- Ancak sorunun konusu yüklenen ders kaynaklarında hiç yer almıyorsa VEYA öğrenci kaynak dışında kalan ama akademik olarak doğru ek bilgiler yazmışsa:
  1. Otomatik 0 puan vermek yerine genel akademik doğruluğa göre geçici bir öneri puanı (awardedPoints) hesapla.
  2. İlgili soruda "needsReview": true ve "sourceStatus": "missing_in_sources" (veya "partial_outside_sources") alanlarını döndür.
  3. "sourceReference" ve "evaluationReasoning" alanlarında bu puanın ders kaynağı dışında kaldığı için genel akademik bilgiye dayalı **geçici öneri** olduğunu ve akademisyen incelemesi gerektirdiğini açıkça belirt.`;

let activeCustomPrompt = process.env.CUSTOM_EVALUATION_PROMPT || null;

function getSystemPrompt(evaluationMode = 'strict') {
  const base = activeCustomPrompt || DEFAULT_SYSTEM_PROMPT;
  return normalizeEvaluationMode(evaluationMode) === 'hybrid'
    ? `${base}\n${HYBRID_MODE_RULES}`
    : base;
}

function setCustomPrompt(customPromptText) {
  if (typeof customPromptText === 'string' && customPromptText.trim().length > 0) {
    activeCustomPrompt = customPromptText.trim();
  } else {
    activeCustomPrompt = null;
  }
  return getSystemPrompt();
}

function buildEvaluationUserPrompt({
  ragContextText,
  sourceFiles,
  hasBackImage,
  ocrPreviewText,
  evaluationMode = 'strict'
}) {
  const mode = normalizeEvaluationMode(evaluationMode);
  const fileList = (sourceFiles || []).map((f, idx) => `${idx + 1}. ${f}`).join('\n');

  let prompt = `=== DEĞERLENDİRME MODU ===
Mod: ${mode === 'hybrid' ? 'Hibrit Mod (Ders Kaynakları + Kaynak Eksikliğinde Genel Akademik Öneri)' : 'Katı RAG (Sadece Yüklenen Ders Kaynakları)'}

=== YÜKLENEN DERS KAYNAKLARI (${(sourceFiles || []).length} Dosya) ===
Dosyalar:
${fileList || 'Belirtilmedi'}

Ders Kaynakları İçeriği (${mode === 'hybrid' ? 'Birincil referans; kaynak dışı doğru akademik bilgiler için inceleme işaretli öneri puanı ver' : 'SADECE bu içeriği referans al'}):
"""
${ragContextText || 'Ders kaynağı metni bulunamadı.'}
"""

=== SINAV KAĞIDI BİLGİLERİ ===
- Ön Yüz Görseli: Yüklendi (Ekteki 1. görsel)
- Arka Yüz Görseli: ${hasBackImage ? 'Yüklendi (Ekteki 2. görsel)' : 'Yüklenmedi (Sadece ön yüz değerlendirilecek)'}
`;

  if (ocrPreviewText && ocrPreviewText.trim()) {
    prompt += `
=== GÖRSEL ÖN TARAMA (OCR DESTEK METNİ) ===
Görsellerden yardımcı olarak okunan metin izleri aşağıdadır (Görselleri doğrudan inceleyerek soruları, puan değerlerini ve öğrenci cevaplarını doğrula):
"""
${ocrPreviewText}
"""
`;
  }

  prompt +=
    mode === 'hybrid'
      ? `\nLütfen ekteki sınav kağıdı görsellerini tarayarak basılı soruları, soruların yanındaki puan değerlerini (Örn: '20 Puan') ve öğrencinin cevaplarını tespit et. Öğrencinin cevaplarını öncelikle yukarıdaki ders kaynaklarına göre değerlendir; kaynakta bulunmayan konular veya kaynak dışı doğru akademik eklemeler için ise geçici öneri puanı ve needsReview: true bayrağıyla JSON formatında puan tablosunu oluştur.`
      : `\nLütfen ekteki sınav kağıdı görsellerini tarayarak basılı soruları, soruların yanındaki puan değerlerini (Örn: '20 Puan') ve öğrencinin cevaplarını tespit et. Ardından öğrencinin cevaplarını SADECE yukarıdaki ders kaynaklarına göre değerlendirip JSON formatında soru bazlı ve toplam puan tablosunu oluştur.`;

  return prompt;
}

module.exports = {
  DEFAULT_SYSTEM_PROMPT,
  HYBRID_MODE_RULES,
  normalizeEvaluationMode,
  getSystemPrompt,
  setCustomPrompt,
  buildEvaluationUserPrompt
};

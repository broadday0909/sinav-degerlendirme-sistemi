/**
 * In-Memory Turkish Thesaurus, Academic Synset Clusters, MWE Registry & Antonyms
 * Zero external dependencies, pure offline execution.
 */

function foldTurkish(text = '') {
  return String(text)
    .replace(/İ/g, 'i')
    .replace(/I/g, 'ı')
    .toLocaleLowerCase('tr-TR')
    .replace(/ı/g, 'i')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .replace(/â/g, 'a')
    .replace(/î/g, 'i')
    .replace(/û/g, 'u');
}

function escapeRegex(str = '') {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isPrivativeToken(word = '') {
  const w = foldTurkish(word).replace(/[^a-z0-9]/g, '');
  if (w.length < 5) return false;
  return /(?:siz|suz|sizlik|suzluk|sizdir|suzdur|sizlar|suzlar|sizi|suzu|size|suze|sizce|suzca)$/.test(w);
}

const NON_NEGATIVE_MEDI_WORDS = new Set([
  'komedi', 'trajedi', 'akamedi', 'paramedi', 'remedi', 'multimedi'
]);

function isNegativeVerbToken(word = '') {
  const w = foldTurkish(word).replace(/[^a-z0-9]/g, '');
  if (w.length < 5) return false;
  if (NON_NEGATIVE_MEDI_WORDS.has(w)) return false;
  if (
    w.endsWith('memektedir') ||
    w.endsWith('mamaktadir') ||
    w.endsWith('memistir') ||
    w.endsWith('mamistir') ||
    w.endsWith('meyecektir') ||
    w.endsWith('mayacaktir') ||
    w.endsWith('meyecek') ||
    w.endsWith('mayacak') ||
    w.endsWith('miyorlar') ||
    w.endsWith('muyorlar') ||
    w.endsWith('miyordu') ||
    w.endsWith('muyordu') ||
    w.endsWith('miyor') ||
    w.endsWith('muyor') ||
    w.endsWith('memis') ||
    w.endsWith('mamis') ||
    w.endsWith('mezler') ||
    w.endsWith('mazlar') ||
    w.endsWith('mezdir') ||
    w.endsWith('mazdir') ||
    w.endsWith('mez') ||
    w.endsWith('maz')
  ) {
    return true;
  }
  if (w.length >= 6 && (w.endsWith('medi') || w.endsWith('madi') || w.endsWith('mediler') || w.endsWith('madilar'))) {
    return true;
  }
  return false;
}

function stemTurkishWord(word) {
  let w = foldTurkish(word).replace(/[^a-z0-9]/g, '');
  if (w.length <= 3) return w;

  // NOT: Olumsuzluk (-mez/-maz/-miyor/-medi) ve yokluk (-siz/-suz) ekleri korunur ki
  // zıt anlamlı/olumsuz kelimeler olumlu kökleriyle aynı köke indirgenmesin!
  const multiCharSuffixes = [
    'ememesidir', 'amamasidir', 'ilmaktadir', 'ilmektedir',
    'abilmektedir', 'ebilmektedir', 'emeyecegini', 'amayacagini',
    'maktadir', 'mektedir', 'ilmistir', 'ulmustur', 'masidir', 'mesidir',
    'larindan', 'lerinden', 'larinda', 'lerinde', 'laridir', 'leridir',
    'lariyla', 'leriyle', 'larimiz', 'lerimiz', 'lariniz', 'leriniz',
    'lardan', 'lerden', 'larina', 'lerine', 'larini', 'lerini',
    'larda', 'lerde', 'larin', 'lerin', 'lari', 'leri',
    'sindaki', 'sindeki', 'ndaki', 'ndeki', 'imiza', 'imize', 'sinda', 'sinde',
    'sinin', 'sunun', 'sini', 'sunu', 'sina', 'suna',
    'ligindan', 'lugundan', 'ligini', 'lugunu', 'liginin', 'lugunun',
    'liginda', 'lugunda', 'ligin', 'lugun', 'ligi', 'lugu',
    'indan', 'inden', 'masina', 'mesine', 'masi', 'mesi', 'dirlar', 'dirler', 'tirlar', 'tirler',
    'emedigi', 'amadigi', 'dugunu', 'tigini', 'likla', 'likle', 'lanmak', 'lenmek',
    'lamak', 'lemek', 'lanma', 'lenme', 'lasma', 'lesme',
    'kullanilarak', 'iyla', 'iyle', 'arak', 'erek', 'ilir', 'ulur', 'ilip', 'ulup',
    'iyordu', 'uyordu', 'iyorlar', 'uyorlar', 'iliyor', 'uluyor', 'iyor', 'uyor',
    'ecektir', 'acaktir', 'ecek', 'acak', 'dikca', 'tikca', 'dukca', 'tukca',
    'daki', 'deki', 'taki', 'teki', 'lama', 'leme',
    'imiz', 'umuz', 'iniz', 'unuz',
    'mak', 'mek', 'mistir', 'mustur', 'dugu', 'tigi', 'digi', 'tugu',
    'dan', 'den', 'tan', 'ten', 'nin', 'nun', 'ini', 'unu', 'nda', 'nde', 'yla', 'yle',
    'lar', 'ler', 'dir', 'tir', 'dur', 'tur', 'lik', 'luk', 'ci', 'cu',
    'da', 'de', 'ta', 'te', 'in', 'un', 'ya', 'ye', 'yi', 'yu', 'si', 'su', 'ip', 'up'
  ];

  // İkinci soyma geçişinde yalnızca çekim ekleri soyulur (yapım eki -lik/-luk korunur ki "özellikleri" -> "özellik" kalsın, "özel" olmasın!)
  const inflectionalPass2Suffixes = [
    'larimiz', 'lerimiz', 'lariniz', 'leriniz',
    'lardan', 'lerden', 'larina', 'lerine', 'larini', 'lerini',
    'larda', 'lerde', 'larin', 'lerin', 'lari', 'leri',
    'imiz', 'umuz', 'iniz', 'unuz',
    'dan', 'den', 'tan', 'ten', 'nin', 'nun', 'ini', 'unu', 'nda', 'nde', 'yla', 'yle',
    'lar', 'ler', 'dir', 'tir', 'dur', 'tur',
    'da', 'de', 'ta', 'te', 'in', 'un'
  ];

  // Sondan eklemeli Türkçe kelimeler için en fazla 2 güvenli soyma geçişi
  // (örn: hücrelerimizdeki -> hücrelerimiz -> hücre; bağımsızlığının -> bağımsız)
  for (let pass = 0; pass < 2; pass++) {
    let stripped = false;
    const candidateSuffixes = pass === 0 ? multiCharSuffixes : inflectionalPass2Suffixes;
    for (const suffix of candidateSuffixes) {
      if (w.length - suffix.length >= 3 && w.endsWith(suffix)) {
        if (pass === 1 && w.length - suffix.length < 4) continue;
        w = w.slice(0, -suffix.length);
        stripped = true;
        break;
      }
    }
    if (!stripped) break;
    // Yokluk ekine (-siz/-suz) ulaşıldıysa daha fazla soyma! (bağımsızlık -> bağımsız)
    if (w.endsWith('siz') || w.endsWith('suz')) break;
  }

  if (w.length >= 5 && !w.endsWith('siz') && !w.endsWith('suz') && !w.endsWith('li') && !w.endsWith('lu')) {
    const singleVowelSuffixes = ['i', 'u', 'a', 'e'];
    for (const sv of singleVowelSuffixes) {
      if (w.endsWith(sv)) {
        w = w.slice(0, -1);
        break;
      }
    }
  }

  if (w.length >= 4) {
    if (w.endsWith('b')) w = w.slice(0, -1) + 'p';
    else if (w.endsWith('d')) w = w.slice(0, -1) + 't';
    else if (w.endsWith('g')) w = w.slice(0, -1) + 'k';
  }

  return w;
}

const SYNSET_CLUSTERS = [
  // Genel Akademik
  ['neden', 'sebep', 'gerekce', 'munasebet'],
  ['sonuc', 'netice', 'hasila'],
  ['amac', 'gaye', 'hedef', 'maksat'],
  ['gorev', 'vazife', 'islev', 'fonksiyon'],
  ['ozellik', 'nitelik', 'vasif', 'karakteristik'],
  ['yontem', 'metot', 'usul', 'teknik', 'tarz'],
  ['tanim', 'tarif'],
  ['arac', 'vasita', 'aygit', 'cihaz'],
  ['oge', 'unsur', 'eleman', 'bilesen'],
  ['iliski', 'baglanti', 'munasebet', 'korelasyon'],
  ['etki', 'tesir'],
  ['onem', 'ehemmiyet'],
  ['kanit', 'delil', 'ispat'],
  ['asama', 'kademe', 'evre', 'safha', 'faz'],
  ['surekli', 'devamli', 'kesintisiz', 'daimi'],
  ['fark', 'ayrim', 'ayrisim'],
  ['onay', 'teyit', 'tasdik'],
  ['cesit', 'tur', 'tip'],
  ['hizlandirmak', 'katalizlemek', 'cabuklastirmak', 'ivmelendirmek', 'hizlandirir', 'katalizler'],
  ['kolaylastirmak', 'rahatlatmak', 'basitlestirmek'],
  ['yavaslatmak', 'geciktirmek', 'frenlemek'],
  ['saglamak', 'temin', 'tedarik', 'saglar', 'temin eder'],
  ['saklamak', 'depolamak', 'muhafaza', 'saklar', 'depolar', 'muhafaza eder'],
  ['yonetmek', 'idare', 'sevk', 'koordine'],
  ['bildirmek', 'haber', 'iletmek', 'aktarmak'],
  ['aciklamak', 'izah', 'serh'],
  ['belirtmek', 'vurgulamak', 'isaret'],
  ['boyut', 'ebat', 'olcu'],
  ['anlam', 'mana'],
  ['cevap', 'yanit'],
  ['soru', 'sual'],
  ['alan', 'saha'],
  ['kural', 'kaide'],
  ['faktor', 'etken'],
  ['surec', 'proses'],
  ['kaynak', 'mense'],
  ['temel', 'esas', 'baslica'],
  ['bagimsiz', 'ozerk', 'otonom'],
  ['denetim', 'kontrol', 'teftis'],
  ['olusum', 'tesekkul', 'meydana gelme'],
  ['katki', 'pay', 'hisse'],
  ['artmak', 'yukselmek', 'artar', 'yukselir', 'artis', 'yukselis', 'artisi', 'yukselisi', 'artiyor', 'yukseliyor', 'artirir', 'arttirir'],
  ['azalmak', 'dusmek', 'azalir', 'duser', 'azalis', 'dusus', 'azalisi', 'dususu', 'azaliyor', 'dusuyor', 'azaltir', 'dusurur'],
  ['onlemek', 'engellemek', 'mani olmak', 'onler', 'engeller'],
  ['korunmak', 'korunum', 'muhafaza etmek'],
  ['donusmek', 'evrilmek', 'degismek', 'donusur'],
  ['dogrusal', 'lineer'],
  ['sirali', 'ardisik'],
  ['gecici', 'ucucu', 'volatile'],
  ['kalici', 'nonvolatile'],
  ['sifreleme', 'kriptografi', 'kriptolama'],
  ['dogrulama', 'validasyon', 'teyit'],
  ['ozyineleme', 'rekursif', 'recursion'],
  ['karmasiklik', 'kompleksite'],
  ['benzersiz', 'tekil', 'essiz', 'unique'],
  ['durumsuz', 'stateless'],
  ['durumlu', 'stateful'],

  // Bilgisayar Bilimleri & Matematik
  ['bellek', 'hafiza', 'ram', 'memory'],
  ['islemci', 'cpu', 'mikroislemci'],
  ['yigin', 'stack'],
  ['kuyruk', 'queue'],
  ['dizi', 'array'],
  ['bagli liste', 'linked list'],
  ['ag', 'network'],
  ['dugum', 'node'],
  ['hata', 'yanlis', 'kusur', 'ariza', 'bug'],
  ['duzenlilestirme', 'regularization'],
  ['asiri ogrenme', 'overfitting', 'ezberleme'],
  ['kilitlenme', 'deadlock'],
  ['protokol', 'iletisim kurali'],
  ['algoritma', 'yordam', 'prosedur'],
  ['veri', 'data', 'malumat'],
  ['komut', 'yonerge', 'talimat', 'instruction'],
  ['yazilim', 'software'],
  ['donanim', 'hardware'],
  ['degisken', 'variable'],
  ['sabit', 'constant'],
  ['dongu', 'loop'],
  ['kosul', 'sart'],
  ['katman', 'layer'],
  ['paket', 'cerceve'],
  ['baglanti tabanli', 'baglanti yonelimli', 'connection oriented'],
  ['baglantisiz', 'connectionless'],
  ['tcp', 'iletim kontrol protokolu', 'transmission control protocol'],
  ['iletisim', 'haberlesme'],
  ['oturum', 'seans', 'session'],
  ['sanal bellek', 'virtual memory'],
  ['sayfalama', 'paging'],
  ['is parcacigi', 'thread'],
  ['indeks', 'dizin'],
  ['sorgu', 'query'],
  ['iliskisel', 'relational'],
  ['birincil anahtar', 'primary key'],
  ['yabanci anahtar', 'foreign key'],
  ['dagitik', 'distributed'],
  ['merkezi', 'centralized'],

  // Biyoloji & Tıp
  ['hucre', 'goze'],
  ['alyuvar', 'eritrosit', 'kirmizi kan hucresi'],
  ['akyuvar', 'lokosit', 'beyaz kan hucresi'],
  ['bagisiklik', 'immunite', 'bagisik'],
  ['kalitim', 'genetik'],
  ['besin', 'gida', 'yiyecek'],
  ['solunum', 'respirasyon'],
  ['parcalama', 'yikim', 'katabolizma', 'hidroliz', 'tahrip'],
  ['birlestirme', 'yapim', 'anabolizma', 'sentez', 'uretim'],
  ['cekirdek', 'nukleus'],
  ['zar', 'membran'],
  ['ceper', 'duvar'],
  ['uretim', 'sentez', 'olusum'],
  ['tuketim', 'sarfiyat', 'harcama'],
  ['organel', 'hucre organi'],
  ['enzim', 'biyokatalizor'],
  ['sentezlemek', 'uretmek', 'imal etmek'],
  ['aerobik', 'oksijenli'],
  ['anaerobik', 'oksijensiz'],
  ['ototrof', 'uretici'],
  ['heterotrof', 'tuketici'],
  ['sindirim', 'digesyon'],
  ['mutasyon', 'genetik degisim'],

  // Fizik & Kimya
  ['iletkenlik', 'kondaktivite'],
  ['direnc', 'rezistans'],
  ['kuvvet', 'guc'],
  ['enerji', 'erke'],
  ['isik', 'foton', 'ziya'],
  ['tepkime', 'reaksiyon'],
  ['erime', 'sivilasma'],
  ['cozelti', 'solusyon'],
  ['donma', 'katilasma'],
  ['buharlasma', 'gazlasma'],
  ['akiskan', 'akici madde'],
  ['yogunluk', 'kesafet'],
  ['basinc', 'tazyik'],
  ['kutle', 'mass'],
  ['ivme', 'hizlanma'],
  ['gerilim', 'voltaj'],
  ['akim', 'amperaj'],

  // Ekonomi & Hukuk
  ['fiyat', 'ucret', 'bedel', 'tutar'],
  ['para', 'nakit', 'likidite'],
  ['denge', 'istikrar', 'stabilite'],
  ['yasa', 'kanun', 'mevzuat'],
  ['yargi', 'mahkeme', 'adalet'],
  ['yurutme', 'hukumet', 'kabine', 'icra'],
  ['yasama', 'meclis', 'parlamento'],
  ['gelir', 'haslat', 'kazanc', 'irat'],
  ['gider', 'masraf', 'harcama'],
  ['borc', 'vecibe', 'yukumluluk'],
  ['alacak', 'tahsilat'],
  ['enflasyon', 'fiyat artisi'],
  ['faiz', 'nema'],
  ['sozlesme', 'akit', 'mukavele'],
  ['ceza', 'yaptirim'],
  ['talep', 'istem'],
  ['arz', 'sunum']
];

const MWE_REGISTRY = [
  ['lifo', 'son giren ilk cikar'],
  ['fifo', 'ilk giren ilk cikar'],
  ['ysa', 'yapay sinir aglari'],
  ['derin sinir aglari', 'yapay sinir aglari'],
  ['fiyat istikrari', 'fiyat dengesi'],
  ['kuvvetler ayriligi', 'gucler ayriligi'],
  ['erkler ayriligi', 'gucler ayriligi'],
  ['geri yayilim', 'backpropagation'],
  ['uc yollu el sikisma', 'uc asamali el sikisma'],
  ['3 way handshake', 'uc yollu el sikisma'],
  ['protein sentezi', 'protein uretimi'],
  ['termodinamigin birinci yasasi', 'enerjinin korunumu yasasi'],
  ['ram', 'rastgele erisimli bellek'],
  ['rom', 'sadece okunabilir bellek'],
  ['cpu', 'merkezi islem birimi'],
  ['os', 'isletim sistemi'],
  ['tcp', 'iletim kontrol protokolu'],
  ['transmission control protocol', 'iletim kontrol protokolu'],
  ['udp', 'kullanici veri blogu protokolu'],
  ['http', 'hiper metin transfer protokolu'],
  ['dns', 'alan adi sistemi'],
  ['sql', 'yapisal sorgulama dili'],
  ['dbms', 'veritabani yonetim sistemi'],
  ['vtys', 'veritabani yonetim sistemi'],
  ['oop', 'nesne yonelimli programlama'],
  ['nyp', 'nesne yonelimli programlama'],
  ['atp', 'adenozin trifosfat'],
  ['dna', 'deoksiribonukleik asit'],
  ['rna', 'ribonukleik asit'],
  ['er', 'endoplazmik retikulum'],
  ['ai', 'yapay zeka'],
  ['yz', 'yapay zeka'],
  ['ml', 'makine ogrenmesi'],
  ['dl', 'derin ogrenme'],
  ['bfs', 'genislik oncelikli arama'],
  ['dfs', 'derinlik oncelikli arama'],
  ['bst', 'ikili arama agaci'],
  ['kdv', 'katma deger vergisi'],
  ['tcmb', 'merkez bankasi'],
  ['gsyh', 'gayri safi yurt ici hasila'],
  ['gsmh', 'gayri safi milli hasila']
];

const ANTONYM_PAIRS = [
  ['artar', 'azalir'],
  ['artar', 'duser'],
  ['artmak', 'azalmak'],
  ['artmak', 'dusmek'],
  ['artiyor', 'azaliyor'],
  ['artiyor', 'dusuyor'],
  ['artisi', 'azalisi'],
  ['artisi', 'dususu'],
  ['artis', 'azalis'],
  ['artis', 'dusus'],
  ['artirir', 'azaltir'],
  ['arttirir', 'azaltir'],
  ['artirir', 'dusurur'],
  ['arttirir', 'dusurur'],
  ['yukselir', 'duser'],
  ['yukselir', 'azalir'],
  ['yukseliyor', 'dusuyor'],
  ['yukseliyor', 'azaliyor'],
  ['yukselmek', 'dusmek'],
  ['yukselmek', 'azalmak'],
  ['yukselis', 'dusus'],
  ['yukselis', 'azalis'],
  ['yuksek', 'dusuk'],
  ['yapim', 'yikim'],
  ['anabolizma', 'katabolizma'],
  ['uretim', 'tuketim'],
  ['uretir', 'tuketir'],
  ['uretici', 'tuketici'],
  ['ototrof', 'heterotrof'],
  ['olumlu', 'olumsuz'],
  ['pozitif', 'negatif'],
  ['ic', 'dis'],
  ['guvenilir', 'guvensiz'],
  ['guvenilir', 'guvenilmez'],
  ['baglantili', 'baglantisiz'],
  ['sirali', 'sirasiz'],
  ['dogru', 'yanlis'],
  ['var', 'yok'],
  ['etkin', 'edilgen'],
  ['aktif', 'pasif'],
  ['hizli', 'yavas'],
  ['sicak', 'soguk'],
  ['kati', 'sivi'],
  ['iletken', 'yalitkan'],
  ['erime', 'donma'],
  ['gelir', 'gider'],
  ['borc', 'alacak'],
  ['enflasyon', 'deflasyon'],
  ['kar', 'zarar'],
  ['gecici', 'kalici'],
  ['senkron', 'asenkron'],
  ['merkezi', 'dagitik'],
  ['acik', 'kapali'],
  ['buyuk', 'kucuk'],
  ['maksimum', 'minimum'],
  ['bagimli', 'bagimsiz'],
  ['statik', 'dinamik'],
  ['homojen', 'heterojen'],
  ['aerobik', 'anaerobik'],
  ['oksijenli', 'oksijensiz'],
  ['prokaryot', 'okaryot'],
  ['asit', 'baz'],
  ['ekzotermik', 'endotermik'],
  ['seri', 'paralel'],
  ['arz', 'talep'],
  ['ihracat', 'ithalat'],
  ['kamu', 'ozel'],
  ['durumlu', 'durumsuz'],
  ['stateful', 'stateless'],
  ['sifreli', 'sifresiz'],
  ['yeterli', 'yetersiz']
];

// In-Memory Index Yapıları
const synonymIndex = new Map();
const antonymIndex = new Map();
const mweMap = new Map();

function addSynonymPair(a, b) {
  if (!a || !b || a === b) return;
  if (!synonymIndex.has(a)) synonymIndex.set(a, new Set());
  if (!synonymIndex.has(b)) synonymIndex.set(b, new Set());
  synonymIndex.get(a).add(b);
  synonymIndex.get(b).add(a);
}

function addAntonymPair(a, b) {
  if (!a || !b || a === b) return;
  if (!antonymIndex.has(a)) antonymIndex.set(a, new Set());
  if (!antonymIndex.has(b)) antonymIndex.set(b, new Set());
  antonymIndex.get(a).add(b);
  antonymIndex.get(b).add(a);
}

// Synset'leri endeksle
for (const cluster of SYNSET_CLUSTERS) {
  for (let i = 0; i < cluster.length; i++) {
    for (let j = i + 1; j < cluster.length; j++) {
      const w1 = foldTurkish(cluster[i]).trim();
      const w2 = foldTurkish(cluster[j]).trim();
      addSynonymPair(w1, w2);

      const s1 = stemTurkishWord(w1);
      const s2 = stemTurkishWord(w2);
      addSynonymPair(s1, s2);
      addSynonymPair(s1, w2);
      addSynonymPair(s2, w1);
    }
  }
}

// Antonym'leri endeksle ve eş anlamlı kümeleri üzerinden güvenli biçimde yay
// (örn: artmak <-> azalmak zıt ise yuksel <-> duser ve yikim <-> sentez de zıt olur)
for (const [w1Raw, w2Raw] of ANTONYM_PAIRS) {
  const w1 = foldTurkish(w1Raw).trim();
  const w2 = foldTurkish(w2Raw).trim();
  addAntonymPair(w1, w2);

  const s1 = stemTurkishWord(w1);
  const s2 = stemTurkishWord(w2);
  addAntonymPair(s1, s2);
  addAntonymPair(s1, w2);
  addAntonymPair(s2, w1);

  const group1 = new Set([w1, s1, ...(synonymIndex.get(w1) || []), ...(synonymIndex.get(s1) || [])]);
  const group2 = new Set([w2, s2, ...(synonymIndex.get(w2) || []), ...(synonymIndex.get(s2) || [])]);
  // Kümeler kesişmiyorsa (ortak üye yoksa) tüm çiftleri zıt anlamlı olarak endeksle
  let overlaps = false;
  for (const g of group1) {
    if (group2.has(g)) {
      overlaps = true;
      break;
    }
  }
  if (!overlaps) {
    for (const a of group1) {
      for (const b of group2) {
        addAntonymPair(a, b);
      }
    }
  }
}

// MWE'leri iki aşamalı endeksle (kanonik eşleştirmeleri koru)
for (const [keyRaw, valRaw] of MWE_REGISTRY) {
  const k = foldTurkish(keyRaw).trim();
  const v = foldTurkish(valRaw).trim();
  if (!mweMap.has(k)) mweMap.set(k, v);
}
for (const [keyRaw, valRaw] of MWE_REGISTRY) {
  const k = foldTurkish(keyRaw).trim();
  const v = foldTurkish(valRaw).trim();
  if (!mweMap.has(v)) mweMap.set(v, k);
}

/**
 * Morfolojik yokluk (-sız/-siz/-suz/-süz) ile sahiplik (-lı/-li/-lu/-lü / -ilir/-ulur) zıtlığını tespit eder.
 * Örn: oksijenli <-> oksijensiz, granüllü <-> granülsüz, bağlantılı <-> bağlantısız, zarlı <-> zarsız, güvenilir <-> güvensiz
 */
function arePrivativeAntonyms(wordA, wordB) {
  if (!wordA || !wordB) return false;
  const checkOrdered = (posWord, privWord) => {
    const privMatch = privWord.match(/^([a-z0-9]{3,}?)(?:siz|suz)(?:dir|dur|lik|luk)?$/);
    if (!privMatch) return false;
    const base = privMatch[1];
    if (base.length < 3) return false;

    const posMatch = posWord.match(/^([a-z0-9]{3,}?)(?:li|lu|ilir|ulur)(?:dir|dur|lik|luk)?$/);
    if (!posMatch) return false;
    const posBase = posMatch[1];

    return posBase === base || (base.length >= 4 && (posBase === `${base}l` || base === `${posBase}l`));
  };
  return checkOrdered(wordA, wordB) || checkOrdered(wordB, wordA);
}

/**
 * İki terimin zıt anlamlı (antonym) olup olmadığını kontrol eder.
 */
function areAntonyms(termA, termB) {
  if (!termA || !termB) return false;
  const fA = foldTurkish(termA).trim();
  const fB = foldTurkish(termB).trim();
  if (fA === fB) return false;

  if (antonymIndex.get(fA)?.has(fB)) return true;

  const sA = stemTurkishWord(fA);
  const sB = stemTurkishWord(fB);
  if (antonymIndex.get(sA)?.has(sB)) return true;
  if (antonymIndex.get(fA)?.has(sB)) return true;
  if (antonymIndex.get(sA)?.has(fB)) return true;

  if (arePrivativeAntonyms(fA, fB) || arePrivativeAntonyms(sA, sB)) {
    return true;
  }

  return false;
}

/**
 * İki terimin eş anlamlı (synonym) olup olmadığını kontrol eder.
 * Zıt anlamlı çiftler kesinlikle eş anlamlı sayılmaz.
 */
function areSynonyms(termA, termB) {
  if (!termA || !termB) return false;
  if (termA === termB) return true;

  const fA = foldTurkish(termA).trim();
  const fB = foldTurkish(termB).trim();
  if (fA === fB) return true;

  // Zıt anlamlılık koruması
  if (areAntonyms(fA, fB)) return false;

  // MWE kontrolü
  if (mweMap.get(fA) === fB || mweMap.get(fB) === fA) return true;
  if (mweMap.has(fA) && mweMap.get(fA) === mweMap.get(fB)) return true;

  // Direkt veya stemmed synset eşleşmesi
  if (synonymIndex.get(fA)?.has(fB)) return true;

  const sA = stemTurkishWord(fA);
  const sB = stemTurkishWord(fB);
  if (sA === sB) return true;

  if (synonymIndex.get(sA)?.has(sB)) return true;
  if (synonymIndex.get(fA)?.has(sB)) return true;
  if (synonymIndex.get(sA)?.has(fB)) return true;

  return false;
}

/**
 * Kısaltma veya çok kelimeli ifadeyi kanonik karşılığına çözümler.
 */
function resolveAcronymOrMwe(phrase) {
  if (!phrase) return null;
  const f = foldTurkish(phrase).trim();
  return mweMap.get(f) || null;
}

/**
 * Verilen metin içindeki MWE eşleşmelerini tespit eder.
 */
function findMweMatches(text) {
  if (!text) return [];
  const folded = foldTurkish(text);
  const matches = [];
  for (const [key, val] of mweMap.entries()) {
    const rx = new RegExp(`(?:^|[^a-z0-9])${escapeRegex(key)}(?:$|[^a-z0-9])`, 'i');
    if (rx.test(folded)) {
      matches.push({ phrase: key, canonical: val });
    }
  }
  return matches;
}

module.exports = {
  foldTurkish,
  stemTurkishWord,
  escapeRegex,
  isPrivativeToken,
  isNegativeVerbToken,
  SYNSET_CLUSTERS,
  MWE_REGISTRY,
  ANTONYM_PAIRS,
  areSynonyms,
  areAntonyms,
  arePrivativeAntonyms,
  resolveAcronymOrMwe,
  findMweMatches
};

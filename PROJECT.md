# Project: Sınav Kağıdı Değerlendirme Sistemi — Batch Modu, Görüntü İyileştirme, Değerlendirme Geçmişi ve Analiz Grafikleri

## Architecture
- **Runtime & Backend**: Node.js v24.18.0, Express v5.1.0 (CommonJS modules in `src/`, `server.js`).
- **Core Processing Engines**:
  - `sharp` v0.34.5: High-speed native image processing (rotation, cropping, contrast/lighting adjustment, CLAHE, SVG rasterization).
  - `tesseract.js` v7.0.0: Offline OCR engine using local `tur.traineddata` & `eng.traineddata`.
  - Strict RAG Engine (`ragEngine.js`): BM25 + trigram concept matcher, contradiction detector, deterministic local scoring.
  - Built-in `node:sqlite`: Zero-dependency, ACID-compliant persistent database for evaluation history.
  - Native SVG Generator: Lightweight, vector-based interactive analytics charts (zero CDN / external client library dependencies).
- **Frontend**: Lightweight vanilla JS/HTML/CSS in `public/` (SPA served by Express).
- **Desktop Wrapper**: Windows C# .NET executable launcher (`SinavDegerlendirmeSistemi.exe`, `exeBuilder.js`).
- **DOM Invariant**: `public/index.html` strictly maintains exactly 3 `<input>`, 0 `<textarea>`, 0 `<select>`, and 1 `<form>` to satisfy regression test assertions. All new UI controls utilize `<button type="button">`, `<div>`, `<span>`, `<canvas>`, and `<svg>`.

## Feature Inventory
| # | Feature | Description | Milestone | Source |
|---|---------|-------------|-----------|--------|
| 1 | Sınav Kağıdı Görüntü İyileştirme (R2) | Döndürme (rotation/deskew), kırpma (crop), kontrast ve aydınlatma iyileştirmesi (CLAHE/normalize); işlenmiş görüntüyü OCR/değerlendirmede kullanma | M1: Image Enhancement | ORIGINAL_REQUEST §R2 |
| 2 | Değerlendirme Geçmişi Kaydı (R3) | Sınav ve öğrenci kağıt değerlendirme sonuçlarının kalıcı depolanması (SQLite), geçmiş sınavları listeleme ve detaylarını yeniden görüntüleme | M2: Evaluation History | ORIGINAL_REQUEST §R3 |
| 3 | Toplu Sınav Kağıdı Değerlendirme (R1) | Çoklu sınav kağıdını (ZIP/dosya listesi) değerlendirme, OCR başlığından öğrenci no ve ad soyad çıkarma, paylaşımlı RAG indeksi, Sınıf Not Listesi (JSON/CSV) üretimi | M3: Batch Evaluation | ORIGINAL_REQUEST §R1 |
| 4 | Soru Bazlı Analiz Grafikleri ve Rapor (R4) | Soru bazında sınıf başarı ortalamaları, başarı yüzdesi, sık karşılaşılan eksik/hatalı kavram analizi, SVG başarı ve kavram grafikleri, özet analiz raporu | M4: Question Analytics | ORIGINAL_REQUEST §R4 |
| 5 | Modern Arayüz ve Kullanıcı Deneyimi (UI) | Toplu/tekli mod geçişi, görüntü iyileştirme önizlemesi, geçmiş değerlendirme çekmecesi/modalı, analiz grafikleri paneli (3 input kısıtı korunarak) | M5: UI Integration | ORIGINAL_REQUEST Acceptance Criteria |
| 6 | Uçtan Uca Doğrulama ve Güçlendirme | E2E test paketinin %100 başarıyla geçmesi, çekişmeli senaryolar ve sınır durum doğrulaması | M6: Final Verification | ORIGINAL_REQUEST Doğrulama |

## Milestones
| # | Name | Scope | Dependencies | Status |
|---|------|-------|-------------|--------|
| M1 | Image Enhancement Engine (R2) | `src/services/imageEnhancer.js`, `visionExtractor.js` hook, `POST /api/image/enhance` | none | DONE |
| M2 | Evaluation History & Persistence (R3) | `src/services/historyStorage.js`, SQLite schema, `GET/DELETE /api/history` | none | DONE |
| M3 | Batch Evaluation & Grade List (R1) | `src/services/batchService.js`, student metadata extraction, `POST /api/evaluate/batch`, Sınıf Not Listesi CSV/JSON | M1, M2 | IN_PROGRESS |
| M4 | Question Analytics & Visual Charts (R4) | `src/services/analyticsService.js`, `src/services/chartGenerator.js`, `GET /api/analysis/:examId`, SVG charts | M2, M3 | PLANNED |
| M5 | Modern UI Integration (R1-R4) | `public/index.html`, `public/app.js`, `public/styles.css` (3 input DOM invariant preserved) | M1, M2, M3, M4 | PLANNED |
| M6 | Final E2E Pass & Hardening | Pass 100% E2E test suite (Tiers 1-4) + Tier 5 adversarial coverage hardening | M1-M5, TEST_READY.md | PLANNED |

## Interface Contracts

### 1. Image Enhancer (`src/services/imageEnhancer.js`)
```javascript
// Enhance exam paper image buffer
async function enhanceExamImage(imageBuffer, options = {}) {
  // options: { rotateAngle, autoDeskew, crop: { left, top, width, height }, brightness, contrast, clahe, binarize }
  // returns: { enhancedBuffer: Buffer, metadata: { width, height, format, appliedOperations } }
}
async function previewEnhancement(imageBuffer, options = {}) {
  // returns: { dataUrl: string, width, height }
}
```

### 2. Evaluation History (`src/services/historyStorage.js`)
```javascript
async function initDatabase(dbPath) // initializes SQLite tables & indexes
async function saveExamEvaluation({ title, courseMaterials, gradeList, rawResults }) // returns examId
async function listPastExams() // returns Array<{ id, title, createdAt, studentCount, classAverage, maxScore }>
async function getExamDetails(examId) // returns full exam record, students, question statistics
async function getEvaluationRecord(evaluationId) // returns single student evaluation detail
async function deleteExamRecord(examId) // cascading deletion
```

### 3. Batch Evaluator (`src/services/batchService.js`)
```javascript
async function evaluateBatchSubmissions({ courseFiles, papers, options = {} }) {
  // papers: Array<{ fileName, frontImageBuffer, backImageBuffer }>
  // returns: ClassGradeList
}
function extractStudentInfoFromOcr(ocrText, fileName) {
  // returns: { studentNumber: string, studentName: string }
}
function exportGradeListToCsv(gradeList) {
  // returns: UTF-8 BOM semicolon-separated CSV string
}
```

### 4. Question Analytics & Charts (`src/services/analyticsService.js` & `chartGenerator.js`)
```javascript
function computeExamAnalytics(examOrGradeList) {
  // returns: ExamAnalysisReport
}
function generateQuestionSuccessChartSvg(questionStats, options = {}) {
  // returns: SVG XML string
}
function generateMissingConceptsChartSvg(missingConceptsList, options = {}) {
  // returns: SVG XML string
}
```

## Code Layout
- `src/services/imageEnhancer.js` — Image preprocessing (rotation, contrast, crop, CLAHE)
- `src/services/historyStorage.js` — SQLite database persistence for evaluations
- `src/services/batchService.js` — Batch evaluation pipeline & student metadata extraction
- `src/services/analyticsService.js` — Question averages, success rates, missing concepts aggregation
- `src/services/chartGenerator.js` — Zero-dependency SVG vector chart generator
- `src/app.js` — Express API route definitions
- `public/index.html` — Main UI (preserving 3 inputs invariant)
- `public/app.js` — Frontend logic & chart rendering
- `public/styles.css` — Modern responsive styles
- `tests/` — Test suites (unit, integration, and E2E)

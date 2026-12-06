# E2E Test Infra: Sınav Kağıdı Değerlendirme Sistemi

## Test Philosophy
- Opaque-box, requirement-driven testing based on ORIGINAL_REQUEST.md.
- Zero dependency on implementation internal structures.
- Methodology: Category-Partition + Boundary Value Analysis (BVA) + Pairwise Combinations + Real-World Workloads.
- Non-destructive execution: Uses in-memory or isolated temporary directories (`os.tmpdir()`) so test runs never pollute production or workspace data.

## Feature Inventory
| # | Feature | Source (requirement) | Tier 1 | Tier 2 | Tier 3 |
|---|---------|---------------------|:------:|:------:|:------:|
| 1 | R1: Batch Mode (Toplu Değerlendirme) & Grade List | ORIGINAL_REQUEST §R1 | 5 | 5 | ✓ |
| 2 | R2: Image Enhancement (Döndürme, Kırpma, Kontrast) | ORIGINAL_REQUEST §R2 | 5 | 5 | ✓ |
| 3 | R3: Evaluation History Persistence & Reload | ORIGINAL_REQUEST §R3 | 5 | 5 | ✓ |
| 4 | R4: Question-based Analytics & Visual Charts | ORIGINAL_REQUEST §R4 | 5 | 5 | ✓ |
| 5 | Regression: Baseline Single Paper & DOM Invariants | ORIGINAL_REQUEST Acceptance Criteria | 5 | 5 | ✓ |

## Test Architecture
- **Test Runner**: Vitest (`npm test` or `npx vitest run`)
- **Location**: `tests/` directory (`tests/evaluation.test.js`, `tests/imageEnhancer.test.js`, `tests/historyStore.test.js`, `tests/batchEvaluation.test.js`, `tests/analytics.test.js`, `tests/e2eSuite.test.js`)
- **Pass/Fail Semantics**: Process exit code 0, all assertions pass, clean teardown of workers and servers.

## Real-World Application Scenarios (Tier 4)
| # | Scenario | Features Exercised | Complexity |
|---|----------|--------------------|------------|
| 1 | Full Class Batch Evaluation: 5 student papers, auto student ID/name extraction, Grade List generation, CSV export | R1, R3 | High |
| 2 | Degraded Exam Paper Ingestion: Inverted/rotated photo with poor lighting, enhanced before OCR, evaluated cleanly | R2, R1 | High |
| 3 | Persistent History & Restart Verification: Batch evaluation saved, app simulated restart, history listed, details inspected | R3, R1 | Medium |
| 4 | Pedagogical Analytics & Diagnostic Charts: Class with mixed mastery, low score on Q2, SVG charts generated, common missing concepts extracted | R4, R1, R3 | High |
| 5 | Complete End-to-End Workflow: Multi-paper batch upload -> Auto-enhancement -> Evaluation -> History save -> Analytics chart generation -> Grade list export | R1, R2, R3, R4 | Very High |

## Coverage Thresholds
- Tier 1: ≥5 per feature (Total ≥ 25 tests)
- Tier 2: ≥5 per feature (Total ≥ 25 tests)
- Tier 3: Pairwise coverage of feature interactions (Total ≥ 10 tests)
- Tier 4: ≥5 realistic application scenarios

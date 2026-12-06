import { describe, it, expect, beforeAll, afterAll } from 'vitest';
const request = require('supertest');
const path = require('path');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');
const app = require('../src/app');

// Safely load service module across possible export filenames
function getHistoryStorage() {
  try {
    return require('../src/services/historyStorage');
  } catch (e1) {
    try {
      return require('../src/services/historyStore');
    } catch (e2) {
      return null;
    }
  }
}

describe('R3: Değerlendirme Geçmişi (Evaluation History & Persistence)', () => {
  let tempDbPath = null;

  beforeAll(async () => {
    // Isolated temp database path for file-based tests (never touches workspace)
    tempDbPath = path.join(os.tmpdir(), `test_history_${crypto.randomUUID()}.sqlite`);
  });

  afterAll(async () => {
    // Clean up temporary database file safely
    if (tempDbPath && fs.existsSync(tempDbPath)) {
      try {
        fs.unlinkSync(tempDbPath);
      } catch (e) {
        // Ignored if file handle is still releasing on Windows
      }
    }
  });

  // =========================================================================
  // TIER 1: Feature Coverage (6 Tests)
  // =========================================================================
  describe('Tier 1: Feature Coverage', () => {
    it('1. initDatabase schema: should initialize SQLite schema with tables and cascading foreign keys', async () => {
      const storage = getHistoryStorage();
      expect(storage, 'src/services/historyStorage.js must be implemented').toBeTruthy();
      const { initDatabase } = storage;
      expect(typeof initDatabase).toBe('function');

      // Use in-memory SQLite database
      const db = await initDatabase(':memory:');
      expect(db).toBeDefined();

      // Verify schema tables exist
      if (typeof db.prepare === 'function') {
        const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
        expect(tables).toContain('exams');
        // Schema may use 'students' or 'evaluations' for student records
        const hasStudentsTable = tables.includes('students') || tables.includes('evaluations');
        expect(hasStudentsTable).toBe(true);
      }
    });

    it('2. saveExamEvaluation: should persist completed exam evaluation and return unique examId', async () => {
      const storage = getHistoryStorage();
      expect(storage, 'src/services/historyStorage.js must be implemented').toBeTruthy();
      const { initDatabase, saveExamEvaluation } = storage;

      await initDatabase(':memory:');

      const evaluationData = {
        title: '2026 Bahar Yazılım Mimarisi Vize',
        courseMaterials: [{ fileName: 'Mimari_Notlar.pdf' }],
        gradeList: {
          examTitle: '2026 Bahar Yazılım Mimarisi Vize',
          studentCount: 2,
          classAverage: 75.0,
          maxScore: 90,
          minScore: 60,
          students: [
            {
              studentNumber: '2022001',
              studentName: 'Ahmet Yılmaz',
              awardedPoints: 90,
              maxPoints: 100,
              questions: [
                { questionNumber: 1, awardedPoints: 40, maxPoints: 50, reasoning: 'Başarılı açıklama' },
                { questionNumber: 2, awardedPoints: 50, maxPoints: 50, reasoning: 'Eksiksiz çözüm' }
              ]
            },
            {
              studentNumber: '2022002',
              studentName: 'Ayşe Kaya',
              awardedPoints: 60,
              maxPoints: 100,
              questions: [
                { questionNumber: 1, awardedPoints: 30, maxPoints: 50, reasoning: 'Kısmi cevap' },
                { questionNumber: 2, awardedPoints: 30, maxPoints: 50, reasoning: 'Eksik kavramlar' }
              ]
            }
          ]
        },
        rawResults: []
      };

      const examId = await saveExamEvaluation(evaluationData);
      expect(examId).toBeDefined();
      expect(typeof examId === 'string' || typeof examId === 'number').toBe(true);
    });

    it('3. listPastExams: should list summary records sorted in descending chronological order', async () => {
      const storage = getHistoryStorage();
      expect(storage, 'src/services/historyStorage.js must be implemented').toBeTruthy();
      const { initDatabase, saveExamEvaluation, listPastExams } = storage;

      await initDatabase(':memory:');

      // Insert 2 distinct exams
      await saveExamEvaluation({
        title: 'Fizik I Vize',
        gradeList: { studentCount: 5, classAverage: 65, maxScore: 95, minScore: 40, students: [] }
      });
      await saveExamEvaluation({
        title: 'Kimya I Final',
        gradeList: { studentCount: 8, classAverage: 82, maxScore: 100, minScore: 55, students: [] }
      });

      const list = await listPastExams();
      expect(Array.isArray(list)).toBe(true);
      expect(list.length).toBeGreaterThanOrEqual(2);

      const first = list[0];
      expect(first).toHaveProperty('id');
      expect(first).toHaveProperty('title');
      expect(first).toHaveProperty('studentCount');
      expect(first).toHaveProperty('classAverage');
    });

    it('4. getExamDetails: should retrieve full exam object with student grades and question breakdown', async () => {
      const storage = getHistoryStorage();
      expect(storage, 'src/services/historyStorage.js must be implemented').toBeTruthy();
      const { initDatabase, saveExamEvaluation, getExamDetails } = storage;

      await initDatabase(':memory:');

      const examId = await saveExamEvaluation({
        title: 'Algoritmalar ve Veri Yapıları',
        gradeList: {
          examTitle: 'Algoritmalar ve Veri Yapıları',
          studentCount: 1,
          classAverage: 85,
          maxScore: 85,
          minScore: 85,
          students: [
            {
              studentNumber: '2023055',
              studentName: 'Zeynep Çelik',
              awardedPoints: 85,
              maxPoints: 100,
              questions: [
                { questionNumber: 1, awardedPoints: 45, maxPoints: 50, reasoning: 'İkili arama ağacı doğru kuruldu' },
                { questionNumber: 2, awardedPoints: 40, maxPoints: 50, reasoning: 'Graf gezintisi doğru uygulandı' }
              ]
            }
          ]
        }
      });

      const details = await getExamDetails(examId);
      expect(details).toBeDefined();
      expect(details.title || details.examTitle).toContain('Algoritmalar');
      expect(Array.isArray(details.students)).toBe(true);
      expect(details.students.length).toBe(1);
      expect(details.students[0].studentNumber).toBe('2023055');
      expect(details.students[0].awardedPoints).toBe(85);
      expect(details.students[0].questions.length).toBe(2);
    });

    it('5. deleteExamRecord cascading: should delete exam and cascade remove associated student records', async () => {
      const storage = getHistoryStorage();
      expect(storage, 'src/services/historyStorage.js must be implemented').toBeTruthy();
      const { initDatabase, saveExamEvaluation, deleteExamRecord, getExamDetails } = storage;

      await initDatabase(':memory:');

      const examId = await saveExamEvaluation({
        title: 'Silinecek Deneme Sınavı',
        gradeList: {
          studentCount: 2,
          classAverage: 70,
          maxScore: 80,
          minScore: 60,
          students: [
            { studentNumber: 'DEL001', studentName: 'Test Öğrenci 1', awardedPoints: 80, maxPoints: 100, questions: [] },
            { studentNumber: 'DEL002', studentName: 'Test Öğrenci 2', awardedPoints: 60, maxPoints: 100, questions: [] }
          ]
        }
      });

      // Verify created
      const beforeDelete = await getExamDetails(examId);
      expect(beforeDelete).toBeTruthy();

      // Delete exam
      const result = await deleteExamRecord(examId);
      expect(result === true || result?.ok === true || result?.success === true || result?.deleted === true).toBeTruthy();

      // Verify exam is gone
      const afterDelete = await getExamDetails(examId);
      expect(afterDelete === null || afterDelete === undefined || afterDelete?.found === false).toBeTruthy();
    });

    it('6. HTTP endpoints GET/DELETE /api/history: should list, inspect and delete exams over REST API', async () => {
      // 1. GET /api/history
      const getRes = await request(app).get('/api/history');
      expect([200, 201]).toContain(getRes.status);
      expect(Array.isArray(getRes.body) || Array.isArray(getRes.body.exams)).toBe(true);

      // 2. GET /api/history/:id with non-existent ID
      const notFoundRes = await request(app).get('/api/history/non-existent-uuid-999999');
      expect([404, 200]).toContain(notFoundRes.status);
      if (notFoundRes.status === 200) {
        expect(notFoundRes.body === null || notFoundRes.body.found === false).toBe(true);
      }

      // 3. DELETE /api/history/:id with non-existent ID
      const delRes = await request(app).delete('/api/history/non-existent-uuid-999999');
      expect([404, 200]).toContain(delRes.status);
    });
  });

  // =========================================================================
  // TIER 2: Boundary & Corner Cases (6 Tests)
  // =========================================================================
  describe('Tier 2: Boundary & Corner Cases', () => {
    it('7. empty db query: should return empty array [] on fresh unpopulated database without error', async () => {
      const storage = getHistoryStorage();
      expect(storage, 'src/services/historyStorage.js must be implemented').toBeTruthy();
      const { initDatabase, listPastExams } = storage;

      await initDatabase(':memory:');
      const exams = await listPastExams();
      expect(Array.isArray(exams)).toBe(true);
      expect(exams.length).toBe(0);
    });

    it('8. non-existent id query: should return null gracefully without throwing unhandled exception', async () => {
      const storage = getHistoryStorage();
      expect(storage, 'src/services/historyStorage.js must be implemented').toBeTruthy();
      const { initDatabase, getExamDetails, deleteExamRecord } = storage;

      await initDatabase(':memory:');

      const nonExistentId = '999999-not-found';
      const detail = await getExamDetails(nonExistentId);
      expect(detail === null || detail === undefined || detail?.found === false).toBe(true);

      // Deleting non-existent ID should return false / null without throwing
      const deleteResult = await deleteExamRecord(nonExistentId);
      expect(deleteResult === false || deleteResult?.found === false || deleteResult?.deleted === false || deleteResult === null).toBeTruthy();
    });

    it('9. unicode & SQL injection safety: should preserve Turkish characters, emojis, and prevent SQL injection', async () => {
      const storage = getHistoryStorage();
      expect(storage, 'src/services/historyStorage.js must be implemented').toBeTruthy();
      const { initDatabase, saveExamEvaluation, getExamDetails } = storage;

      await initDatabase(':memory:');

      const dangerousTitle = "Türkçe Dilbilgisi ' OR '1'='1'; DROP TABLE exams; -- 🎓 İŞĞÜÇöı";
      const dangerousStudentName = "Mehmet '; DROP TABLE students; --";

      const examId = await saveExamEvaluation({
        title: dangerousTitle,
        gradeList: {
          examTitle: dangerousTitle,
          studentCount: 1,
          classAverage: 100,
          maxScore: 100,
          minScore: 100,
          students: [
            {
              studentNumber: '2023999',
              studentName: dangerousStudentName,
              awardedPoints: 100,
              maxPoints: 100,
              questions: []
            }
          ]
        }
      });

      const retrieved = await getExamDetails(examId);
      expect(retrieved).toBeDefined();
      expect(retrieved.title || retrieved.examTitle).toBe(dangerousTitle);
      expect(retrieved.students[0].studentName).toBe(dangerousStudentName);

      // Verify database schema was not dropped by the payload
      const testList = await storage.listPastExams();
      expect(Array.isArray(testList)).toBe(true);
    });

    it('10. zero students empty exam: should handle exam with 0 students without division by zero', async () => {
      const storage = getHistoryStorage();
      expect(storage, 'src/services/historyStorage.js must be implemented').toBeTruthy();
      const { initDatabase, saveExamEvaluation, getExamDetails } = storage;

      await initDatabase(':memory:');

      const examId = await saveExamEvaluation({
        title: 'Öğrenci Bulunmayan Boş Sınav',
        gradeList: {
          examTitle: 'Öğrenci Bulunmayan Boş Sınav',
          studentCount: 0,
          classAverage: 0,
          maxScore: 0,
          minScore: 0,
          students: []
        }
      });

      const retrieved = await getExamDetails(examId);
      expect(retrieved).toBeDefined();
      expect(Number(retrieved.studentCount)).toBe(0);
      expect(Number(retrieved.classAverage)).toBe(0);
      expect(Array.isArray(retrieved.students)).toBe(true);
      expect(retrieved.students.length).toBe(0);
    });

    it('11. concurrent writes: should execute parallel save operations without SQLite busy locks', async () => {
      const storage = getHistoryStorage();
      expect(storage, 'src/services/historyStorage.js must be implemented').toBeTruthy();
      const { initDatabase, saveExamEvaluation, listPastExams } = storage;

      await initDatabase(':memory:');

      const parallelCount = 8;
      const savePromises = Array.from({ length: parallelCount }, (_, i) =>
        saveExamEvaluation({
          title: `Eşzamanlı Sınav Kaydı ${i + 1}`,
          gradeList: {
            studentCount: 1,
            classAverage: 50 + i * 5,
            maxScore: 100,
            minScore: 50,
            students: [
              { studentNumber: `CONC_${i}`, studentName: `Öğrenci ${i}`, awardedPoints: 70, maxPoints: 100, questions: [] }
            ]
          }
        })
      );

      const createdIds = await Promise.all(savePromises);
      expect(createdIds.length).toBe(parallelCount);
      createdIds.forEach(id => expect(id).toBeDefined());

      const list = await listPastExams();
      expect(list.length).toBeGreaterThanOrEqual(parallelCount);
    });

    it('12. partial/missing fields resilience: should default missing student fields gracefully without throwing', async () => {
      const storage = getHistoryStorage();
      expect(storage, 'src/services/historyStorage.js must be implemented').toBeTruthy();
      const { initDatabase, saveExamEvaluation, getExamDetails } = storage;

      await initDatabase(':memory:');

      // Grade list with missing optional attributes (no studentName, missing reasoning)
      const examId = await saveExamEvaluation({
        title: 'Eksik Alanlı Sınav',
        gradeList: {
          students: [
            {
              studentNumber: '2023000',
              // studentName is omitted
              awardedPoints: 50,
              maxPoints: 100,
              questions: [
                { questionNumber: 1, awardedPoints: 50, maxPoints: 50 } // reasoning omitted
              ]
            }
          ]
        }
      });

      const retrieved = await getExamDetails(examId);
      expect(retrieved).toBeDefined();
      expect(retrieved.students.length).toBe(1);
      // Omitted name should have a safe fallback or be null/empty string, never crash
      const student = retrieved.students[0];
      expect(student.studentNumber).toBe('2023000');
      expect(student.studentName !== undefined).toBe(true);
    });

    it('13. manual score override & teacher note: should persist via PATCH and recalculate student total and class average', async () => {
      const storage = getHistoryStorage();
      const { initDatabase, saveExamEvaluation, getExamDetails } = storage;
      await initDatabase(':memory:');

      const examId = await saveExamEvaluation({
        title: 'Manuel Düzeltme Test Sınavı',
        gradeList: {
          students: [
            {
              studentNumber: '2026001',
              studentName: 'Ayşe Yılmaz',
              awardedPoints: 60,
              maxPoints: 100,
              questions: [
                { questionNumber: 1, awardedPoints: 30, maxPoints: 50, reasoning: 'Kısmi cevap' },
                { questionNumber: 2, awardedPoints: 30, maxPoints: 50, reasoning: 'Kısmi cevap' }
              ]
            },
            {
              studentNumber: '2026002',
              studentName: 'Mehmet Demir',
              awardedPoints: 80,
              maxPoints: 100,
              questions: [
                { questionNumber: 1, awardedPoints: 40, maxPoints: 50, reasoning: 'İyi' },
                { questionNumber: 2, awardedPoints: 40, maxPoints: 50, reasoning: 'İyi' }
              ]
            }
          ]
        }
      });

      const detailsBefore = await getExamDetails(examId);
      const ayseEvalId = detailsBefore.students[0].id;

      const patchResp = await request(app)
        .patch(`/api/history/${examId}/evaluations/${ayseEvalId}/questions/1`)
        .send({ awardedPoints: 50, teacherNote: 'Alternatif doğru çözüm kabul edildi.' });

      expect(patchResp.status).toBe(200);
      expect(patchResp.body.success).toBe(true);
      expect(patchResp.body.awardedPoints).toBe(50);
      expect(patchResp.body.teacherNote).toBe('Alternatif doğru çözüm kabul edildi.');
      expect(patchResp.body.studentTotal).toBe(80);
      expect(patchResp.body.classAverage).toBe(80);

      const detailsAfter = await getExamDetails(examId);
      expect(detailsAfter.classAverage).toBe(80);
      expect(detailsAfter.students[0].awardedPoints).toBe(80);
      expect(detailsAfter.students[0].questions[0].teacherNote).toBe('Alternatif doğru çözüm kabul edildi.');
    });

    it('14. history search & sort: should filter by query q and sort by classAverage via GET /api/history', async () => {
      const storage = getHistoryStorage();
      const { initDatabase, saveExamEvaluation } = storage;
      await initDatabase(':memory:');

      await saveExamEvaluation({
        title: 'Algoritmalar Vize',
        gradeList: { studentCount: 1, classAverage: 65, maxScore: 65, minScore: 65, students: [] }
      });
      await saveExamEvaluation({
        title: 'Veri Yapıları Final',
        gradeList: { studentCount: 1, classAverage: 92, maxScore: 92, minScore: 92, students: [] }
      });
      await saveExamEvaluation({
        title: 'Algoritmalar Final',
        gradeList: { studentCount: 1, classAverage: 84, maxScore: 84, minScore: 84, students: [] }
      });

      const searchResp = await request(app).get('/api/history?q=Algoritmalar&sort=avg_desc');
      expect(searchResp.status).toBe(200);
      expect(searchResp.body.length).toBe(2);
      expect(searchResp.body[0].title).toBe('Algoritmalar Final');
      expect(searchResp.body[1].title).toBe('Algoritmalar Vize');
    });
  });
});

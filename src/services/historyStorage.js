const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let activeDb = null;

/**
 * Veritabanı şemasını (tablolar, pragma ve indeksler) kurar
 */
function setupSchema(db) {
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  try {
    db.exec('PRAGMA journal_mode = WAL;');
  } catch (_) {}

  db.exec(`
    CREATE TABLE IF NOT EXISTS exams (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      course_materials TEXT,
      created_at TEXT NOT NULL,
      student_count INTEGER DEFAULT 0,
      class_average REAL DEFAULT 0.0,
      max_score REAL DEFAULT 0.0,
      min_score REAL DEFAULT 0.0
    );

    CREATE TABLE IF NOT EXISTS evaluations (
      id TEXT PRIMARY KEY,
      exam_id TEXT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
      student_number TEXT,
      student_name TEXT,
      total_score REAL DEFAULT 0.0,
      awarded_points REAL DEFAULT 0.0,
      max_points REAL DEFAULT 100.0,
      raw_result TEXT
    );

    CREATE TABLE IF NOT EXISTS question_evaluations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      evaluation_id TEXT NOT NULL REFERENCES evaluations(id) ON DELETE CASCADE,
      question_number INTEGER,
      score REAL DEFAULT 0.0,
      awarded_points REAL DEFAULT 0.0,
      max_score REAL DEFAULT 0.0,
      max_points REAL DEFAULT 0.0,
      feedback TEXT,
      reasoning TEXT,
      missing_concepts TEXT,
      teacher_note TEXT DEFAULT ''
    );

    CREATE INDEX IF NOT EXISTS idx_evaluations_exam_id ON evaluations(exam_id);
    CREATE INDEX IF NOT EXISTS idx_question_evaluations_evaluation_id ON question_evaluations(evaluation_id);
    CREATE INDEX IF NOT EXISTS idx_exams_created_at ON exams(created_at DESC);
  `);

  // Mevcut veritabanları için güvenli teacher_note sütunu göçü
  try {
    db.exec("ALTER TABLE question_evaluations ADD COLUMN teacher_note TEXT DEFAULT ''");
  } catch (_) {}
}

/**
 * Aktif veritabanı bağlantısını temiz bir şekilde kapatır
 */
function closeDatabase() {
  if (activeDb) {
    try {
      activeDb.close();
    } catch (_) {}
    activeDb = null;
  }
}

/**
 * SQLite veritabanını senkron olarak başlatır
 */
function initDatabaseSync(dbPath = 'data/evaluations.db') {
  closeDatabase();

  let dbLocation = dbPath || 'data/evaluations.db';
  if (dbLocation !== ':memory:') {
    const resolved = path.resolve(dbLocation);
    const parentDir = path.dirname(resolved);
    if (!fs.existsSync(parentDir)) {
      fs.mkdirSync(parentDir, { recursive: true });
    }
    dbLocation = resolved;
  }

  const db = new DatabaseSync(dbLocation);
  setupSchema(db);
  activeDb = db;
  return db;
}

/**
 * SQLite veritabanını başlatır (asenkron API uyumluluğu)
 */
async function initDatabase(dbPath = 'data/evaluations.db') {
  return initDatabaseSync(dbPath);
}

/**
 * Aktif veritabanı referansını döner, henüz başlatılmamışsa varsayılan dosya ile başlatır
 */
function getDatabase() {
  if (!activeDb) {
    initDatabaseSync();
  }
  return activeDb;
}

/**
 * Tamamlanan sınav değerlendirmesini ilişkisel veritabanına kaydeder
 */
async function saveExamEvaluation(evaluationData = {}) {
  const db = getDatabase();
  const examId = evaluationData.id || crypto.randomUUID();
  const title = evaluationData.title || (evaluationData.gradeList && evaluationData.gradeList.examTitle) || 'İsimsiz Sınav';
  const courseMaterials = evaluationData.courseMaterials ? JSON.stringify(evaluationData.courseMaterials) : '[]';
  const createdAt = evaluationData.createdAt || new Date().toISOString();

  const gradeList = evaluationData.gradeList || {};
  const students = Array.isArray(gradeList.students) ? gradeList.students : [];
  const studentCount = Number.isFinite(gradeList.studentCount) ? gradeList.studentCount : students.length;

  let classAverage = 0.0;
  let maxScore = 0.0;
  let minScore = 0.0;

  if (students.length > 0) {
    const scores = students.map(s => {
      if (Number.isFinite(s.awardedPoints)) return s.awardedPoints;
      if (Number.isFinite(s.totalAwardedPoints)) return s.totalAwardedPoints;
      if (Number.isFinite(s.totalScore)) return s.totalScore;
      return 0;
    });
    const sum = scores.reduce((a, b) => a + b, 0);
    classAverage = Number.isFinite(gradeList.classAverage) ? gradeList.classAverage : (sum / students.length);
    maxScore = Number.isFinite(gradeList.maxScore) ? gradeList.maxScore : Math.max(...scores);
    minScore = Number.isFinite(gradeList.minScore) ? gradeList.minScore : Math.min(...scores);
  } else {
    classAverage = Number.isFinite(gradeList.classAverage) ? gradeList.classAverage : 0.0;
    maxScore = Number.isFinite(gradeList.maxScore) ? gradeList.maxScore : 0.0;
    minScore = Number.isFinite(gradeList.minScore) ? gradeList.minScore : 0.0;
  }

  // İşlemleri senkronize bir transaction içinde çalıştır
  db.exec('BEGIN TRANSACTION;');
  try {
    const insertExamStmt = db.prepare(`
      INSERT INTO exams (id, title, course_materials, created_at, student_count, class_average, max_score, min_score)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertExamStmt.run(examId, title, courseMaterials, createdAt, studentCount, classAverage, maxScore, minScore);

    const insertEvalStmt = db.prepare(`
      INSERT INTO evaluations (id, exam_id, student_number, student_name, total_score, awarded_points, max_points, raw_result)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertQStmt = db.prepare(`
      INSERT INTO question_evaluations (evaluation_id, question_number, score, awarded_points, max_score, max_points, feedback, reasoning, missing_concepts)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (let i = 0; i < students.length; i++) {
      const s = students[i];
      const evalId = s.id || crypto.randomUUID();
      const studentNumber = s.studentNumber != null ? String(s.studentNumber) : `STU_${i + 1}`;
      const studentName = s.studentName != null ? String(s.studentName) : '';
      const awardedPoints = Number.isFinite(s.awardedPoints)
        ? s.awardedPoints
        : (Number.isFinite(s.totalAwardedPoints) ? s.totalAwardedPoints : 0);
      const maxPoints = Number.isFinite(s.maxPoints)
        ? s.maxPoints
        : (Number.isFinite(s.totalMaxPoints) ? s.totalMaxPoints : 100);
      const totalScore = Number.isFinite(s.totalScore) ? s.totalScore : awardedPoints;
      const rawResult = s.rawResult ? JSON.stringify(s.rawResult) : (s.raw ? JSON.stringify(s.raw) : '{}');

      insertEvalStmt.run(evalId, examId, studentNumber, studentName, totalScore, awardedPoints, maxPoints, rawResult);

      const questions = Array.isArray(s.questions)
        ? s.questions
        : (Array.isArray(s.questionResults) ? s.questionResults : []);

      const parseFiniteNum = (val) => {
        if (val === null || val === undefined || val === '') return null;
        const n = Number(val);
        return Number.isFinite(n) ? n : null;
      };
      for (let j = 0; j < questions.length; j++) {
        const q = questions[j];
        const parsedQNum = parseFiniteNum(q.questionNumber);
        const qNum = parsedQNum !== null ? parsedQNum : (j + 1);
        const parsedAwarded = parseFiniteNum(q.awardedPoints);
        const parsedScoreVal = parseFiniteNum(q.score);
        const qAwarded = parsedAwarded !== null ? parsedAwarded : (parsedScoreVal !== null ? parsedScoreVal : 0);
        const parsedMax = parseFiniteNum(q.maxPoints);
        const parsedMaxScoreVal = parseFiniteNum(q.maxScore);
        const qMax = parsedMax !== null ? parsedMax : (parsedMaxScoreVal !== null ? parsedMaxScoreVal : 0);
        const qScore = parsedScoreVal !== null ? parsedScoreVal : qAwarded;
        const qMaxScore = parsedMaxScoreVal !== null ? parsedMaxScoreVal : qMax;
        const feedback = q.feedback != null ? String(q.feedback) : (q.reasoning != null ? String(q.reasoning) : '');
        const reasoning = q.reasoning != null ? String(q.reasoning) : (q.feedback != null ? String(q.feedback) : '');

        let missing = '';
        if (Array.isArray(q.missingConcepts)) {
          missing = JSON.stringify(q.missingConcepts);
        } else if (typeof q.missingConcepts === 'string') {
          missing = q.missingConcepts;
        } else if (Array.isArray(q.missing_concepts)) {
          missing = JSON.stringify(q.missing_concepts);
        } else if (typeof q.missing_concepts === 'string') {
          missing = q.missing_concepts;
        }

        insertQStmt.run(evalId, qNum, qScore, qAwarded, qMaxScore, qMax, feedback, reasoning, missing);
      }
    }

    db.exec('COMMIT;');
    return examId;
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

/**
 * Geçmiş sınavları kronolojik olarak (en yeniden en eskiye) listeler
 */
async function listPastExams(options = {}) {
  const db = getDatabase();
  const q = typeof options.q === 'string' ? options.q.trim() : '';
  const sort = typeof options.sort === 'string' ? options.sort.trim() : 'newest';

  const orderMap = {
    newest: 'created_at DESC, id DESC',
    oldest: 'created_at ASC, id ASC',
    avg_desc: 'class_average DESC, created_at DESC',
    avg_asc: 'class_average ASC, created_at DESC',
    title_asc: 'LOWER(title) ASC, created_at DESC'
  };
  const orderBy = orderMap[sort] || orderMap.newest;

  const baseSelect = `
    SELECT
      e.id,
      e.title,
      e.course_materials,
      e.created_at,
      e.student_count,
      e.class_average,
      e.max_score,
      e.min_score,
      (
        SELECT GROUP_CONCAT(NULLIF(TRIM(ev.student_name), ''), ', ')
        FROM evaluations ev
        WHERE ev.exam_id = e.id
      ) AS student_names
    FROM exams e
  `;

  let rows;
  if (q) {
    const likePattern = `%${q.toLowerCase()}%`;
    rows = db.prepare(`
      ${baseSelect}
      WHERE LOWER(e.title) LIKE ?
         OR LOWER(e.created_at) LIKE ?
         OR EXISTS (
           SELECT 1 FROM evaluations ev
           WHERE ev.exam_id = e.id
             AND (LOWER(COALESCE(ev.student_name, '')) LIKE ? OR LOWER(COALESCE(ev.student_number, '')) LIKE ?)
         )
      ORDER BY ${orderBy.replace(/\b(created_at|id|class_average|title)\b/g, 'e.$1')}
    `).all(likePattern, likePattern, likePattern, likePattern);
  } else {
    rows = db.prepare(`
      ${baseSelect}
      ORDER BY ${orderBy.replace(/\b(created_at|id|class_average|title)\b/g, 'e.$1')}
    `).all();
  }

  return rows.map(r => ({
    id: r.id,
    title: r.title,
    examTitle: r.title,
    createdAt: r.created_at,
    created_at: r.created_at,
    studentCount: r.student_count,
    student_count: r.student_count,
    studentNames: r.student_names || '',
    classAverage: r.class_average,
    class_average: r.class_average,
    maxScore: r.max_score,
    max_score: r.max_score,
    minScore: r.min_score,
    min_score: r.min_score,
    courseMaterials: safeJsonParse(r.course_materials, [])
  }));
}

/**
 * Tek bir sınavın tüm detaylarını (öğrenci ve soru dökümü ile) döner
 */
async function getExamDetails(examId) {
  if (!examId) return null;
  const db = getDatabase();
  const exam = db.prepare(`
    SELECT id, title, course_materials, created_at, student_count, class_average, max_score, min_score
    FROM exams
    WHERE id = ?
  `).get(examId);

  if (!exam) return null;

  const evalRows = db.prepare(`
    SELECT id, exam_id, student_number, student_name, total_score, awarded_points, max_points, raw_result
    FROM evaluations
    WHERE exam_id = ?
    ORDER BY student_number ASC, id ASC
  `).all(examId);

  const getQuestionsStmt = db.prepare(`
    SELECT id, evaluation_id, question_number, score, awarded_points, max_score, max_points, feedback, reasoning, missing_concepts, teacher_note
    FROM question_evaluations
    WHERE evaluation_id = ?
    ORDER BY question_number ASC, id ASC
  `);

  const students = evalRows.map(e => {
    const qRows = getQuestionsStmt.all(e.id);
    const questions = qRows.map(q => ({
      id: q.id,
      evaluationId: q.evaluation_id,
      questionNumber: q.question_number,
      question_number: q.question_number,
      awardedPoints: q.awarded_points,
      totalAwardedPoints: q.awarded_points,
      maxPoints: q.max_points,
      totalMaxPoints: q.max_points,
      score: q.score,
      maxScore: q.max_score,
      feedback: q.feedback || '',
      reasoning: q.reasoning || '',
      teacherNote: q.teacher_note || '',
      missingConcepts: parseMissingConcepts(q.missing_concepts)
    }));

    return {
      id: e.id,
      examId: e.exam_id,
      studentNumber: e.student_number || '',
      studentName: e.student_name != null ? e.student_name : '',
      awardedPoints: e.awarded_points,
      totalAwardedPoints: e.awarded_points,
      maxPoints: e.max_points,
      totalMaxPoints: e.max_points,
      totalScore: e.total_score,
      rawResult: safeJsonParse(e.raw_result, {}),
      questions,
      questionResults: questions
    };
  });

  return {
    id: exam.id,
    title: exam.title,
    examTitle: exam.title,
    createdAt: exam.created_at,
    created_at: exam.created_at,
    studentCount: exam.student_count,
    student_count: exam.student_count,
    classAverage: exam.class_average,
    class_average: exam.class_average,
    maxScore: exam.max_score,
    max_score: exam.max_score,
    minScore: exam.min_score,
    min_score: exam.min_score,
    courseMaterials: safeJsonParse(exam.course_materials, []),
    students
  };
}

/**
 * Tek bir öğrenci değerlendirme kaydını döner
 */
async function getEvaluationRecord(evaluationId) {
  if (!evaluationId) return null;
  const db = getDatabase();
  const e = db.prepare(`
    SELECT id, exam_id, student_number, student_name, total_score, awarded_points, max_points, raw_result
    FROM evaluations
    WHERE id = ?
  `).get(evaluationId);

  if (!e) return null;

  const qRows = db.prepare(`
    SELECT id, evaluation_id, question_number, score, awarded_points, max_score, max_points, feedback, reasoning, missing_concepts, teacher_note
    FROM question_evaluations
    WHERE evaluation_id = ?
    ORDER BY question_number ASC, id ASC
  `).all(evaluationId);

  const questions = qRows.map(q => ({
    id: q.id,
    evaluationId: q.evaluation_id,
    questionNumber: q.question_number,
    question_number: q.question_number,
    awardedPoints: q.awarded_points,
    totalAwardedPoints: q.awarded_points,
    maxPoints: q.max_points,
    totalMaxPoints: q.max_points,
    score: q.score,
    maxScore: q.max_score,
    feedback: q.feedback || '',
    reasoning: q.reasoning || '',
    teacherNote: q.teacher_note || '',
    missingConcepts: parseMissingConcepts(q.missing_concepts)
  }));

  return {
    id: e.id,
    examId: e.exam_id,
    studentNumber: e.student_number || '',
    studentName: e.student_name != null ? e.student_name : '',
    awardedPoints: e.awarded_points,
    totalAwardedPoints: e.awarded_points,
    maxPoints: e.max_points,
    totalMaxPoints: e.max_points,
    totalScore: e.total_score,
    rawResult: safeJsonParse(e.raw_result, {}),
    questions,
    questionResults: questions
  };
}

/**
 * Öğretmenin belirli bir sorunun puanını ve/veya yorumunu manuel olarak güncellemesini sağlar,
 * öğrenci toplam puanını ve sınav sınıf ortalamasını otomatik olarak yeniden hesaplar.
 */
async function updateQuestionEvaluationOverride({
  examId,
  evaluationId,
  questionNumber,
  awardedPoints,
  teacherNote
} = {}) {
  if (!examId || !evaluationId || questionNumber == null) return null;
  const db = getDatabase();

  const qRow = db.prepare(`
    SELECT qe.id, qe.evaluation_id, qe.question_number, qe.awarded_points, qe.max_points, qe.teacher_note
    FROM question_evaluations qe
    INNER JOIN evaluations ev ON ev.id = qe.evaluation_id
    WHERE ev.exam_id = ? AND qe.evaluation_id = ? AND qe.question_number = ?
  `).get(examId, evaluationId, Number(questionNumber));

  if (!qRow) return null;

  const maxPts = Number(qRow.max_points || 0);
  let nextPoints = Number(qRow.awarded_points || 0);
  if (awardedPoints !== undefined && awardedPoints !== null && awardedPoints !== '') {
    const parsed = Number(awardedPoints);
    if (!Number.isFinite(parsed)) {
      throw new Error('Geçersiz puan değeri.');
    }
    const clamped = maxPts > 0 ? Math.min(maxPts, Math.max(0, parsed)) : Math.max(0, parsed);
    nextPoints = Math.round(clamped * 10) / 10;
  }

  const nextNote = teacherNote !== undefined && teacherNote !== null
    ? String(teacherNote).trim().slice(0, 1000)
    : (qRow.teacher_note || '');

  db.exec('BEGIN TRANSACTION;');
  try {
    db.prepare(`
      UPDATE question_evaluations
      SET awarded_points = ?, score = ?, teacher_note = ?
      WHERE id = ?
    `).run(nextPoints, nextPoints, nextNote, qRow.id);

    const sumRow = db.prepare(`
      SELECT COALESCE(SUM(awarded_points), 0) AS total_awarded
      FROM question_evaluations
      WHERE evaluation_id = ?
    `).get(evaluationId);
    const studentTotal = Math.round(Number(sumRow.total_awarded || 0) * 10) / 10;

    db.prepare(`
      UPDATE evaluations
      SET awarded_points = ?, total_score = ?
      WHERE id = ?
    `).run(studentTotal, studentTotal, evaluationId);

    const examStats = db.prepare(`
      SELECT
        COUNT(*) AS cnt,
        COALESCE(AVG(awarded_points), 0) AS avg_score,
        COALESCE(MAX(awarded_points), 0) AS max_score,
        COALESCE(MIN(awarded_points), 0) AS min_score
      FROM evaluations
      WHERE exam_id = ?
    `).get(examId);

    const classAverage = Math.round(Number(examStats.avg_score || 0) * 100) / 100;
    const maxScore = Math.round(Number(examStats.max_score || 0) * 10) / 10;
    const minScore = Math.round(Number(examStats.min_score || 0) * 10) / 10;

    db.prepare(`
      UPDATE exams
      SET class_average = ?, max_score = ?, min_score = ?
      WHERE id = ?
    `).run(classAverage, maxScore, minScore, examId);

    db.exec('COMMIT;');

    return {
      examId,
      evaluationId,
      questionNumber: Number(questionNumber),
      awardedPoints: nextPoints,
      maxPoints: maxPts,
      teacherNote: nextNote,
      studentTotal,
      classAverage,
      maxScore,
      minScore
    };
  } catch (err) {
    try { db.exec('ROLLBACK;'); } catch (_) {}
    throw err;
  }
}

/**
 * Sınav kaydını ve basamaklı olarak tüm alt değerlendirmelerini siler
 */
async function deleteExamRecord(examId) {
  if (!examId) return false;
  const db = getDatabase();
  const check = db.prepare('SELECT id FROM exams WHERE id = ?').get(examId);
  if (!check) return false;

  const del = db.prepare('DELETE FROM exams WHERE id = ?').run(examId);
  return del.changes > 0;
}

function safeJsonParse(str, fallback) {
  if (!str) return fallback;
  try {
    return JSON.parse(str);
  } catch (_) {
    return fallback;
  }
}

function parseMissingConcepts(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
    if (typeof parsed === 'string' && parsed.trim().length > 0) return [parsed];
    return [];
  } catch (_) {
    return [raw];
  }
}

module.exports = {
  initDatabase,
  getDatabase,
  closeDatabase,
  saveExamEvaluation,
  listPastExams,
  getExamDetails,
  getEvaluationRecord,
  updateQuestionEvaluationOverride,
  deleteExamRecord
};

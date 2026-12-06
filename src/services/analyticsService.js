/**
 * Soru Bazlı Sınav Analizi ve İstatistik Servisi (R4)
 */

function toFiniteNumber(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function roundTo(value, decimals = 2) {
  if (!Number.isFinite(value)) return 0;
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

function normalizeStudentQuestions(student) {
  if (!student || typeof student !== 'object') return [];
  const rawList = Array.isArray(student.questionResults)
    ? student.questionResults
    : Array.isArray(student.questions)
      ? student.questions
      : [];

  return rawList.map((q, idx) => {
    const questionNumber = q.questionNumber ?? q.question_number ?? idx + 1;
    const maxPoints = Math.max(0, toFiniteNumber(q.maxPoints ?? q.maxScore ?? q.totalMaxPoints, 0));
    const awardedPoints = Math.max(
      0,
      toFiniteNumber(q.awardedPoints ?? q.score ?? q.totalAwardedPoints, 0)
    );
    const missingConcepts = Array.isArray(q.missingConcepts)
      ? q.missingConcepts.map((c) => String(c || '').trim()).filter(Boolean)
      : typeof q.missingConcepts === 'string' && q.missingConcepts.trim()
        ? [q.missingConcepts.trim()]
        : [];

    return {
      questionNumber,
      questionText: String(q.questionText || q.question_text || `Soru ${questionNumber}`).trim(),
      awardedPoints,
      maxPoints,
      missingConcepts
    };
  });
}

function computeStudentTotals(student, normalizedQuestions) {
  const qAwarded = normalizedQuestions.reduce((sum, q) => sum + q.awardedPoints, 0);
  const qMax = normalizedQuestions.reduce((sum, q) => sum + q.maxPoints, 0);

  const hasExplicitAwarded =
    student.totalAwardedPoints !== undefined ||
    student.awardedPoints !== undefined ||
    student.totalScore !== undefined;
  const hasExplicitMax =
    student.totalMaxPoints !== undefined || student.maxPoints !== undefined;

  const awarded = hasExplicitAwarded
    ? Math.max(0, toFiniteNumber(student.totalAwardedPoints ?? student.awardedPoints ?? student.totalScore, qAwarded))
    : qAwarded;

  const max = hasExplicitMax
    ? Math.max(0, toFiniteNumber(student.totalMaxPoints ?? student.maxPoints, qMax))
    : qMax;

  return { awarded, max };
}

/**
 * Sınav veya sınıf not listesi üzerinden soru bazlı ortalama, başarı oranı,
 * not dağılımı ve eksik kavram istatistiklerini hesaplar.
 */
function computeExamAnalytics(examOrGradeList) {
  const source = examOrGradeList && typeof examOrGradeList === 'object' ? examOrGradeList : {};
  const examTitle = String(source.examTitle || source.title || 'Sınav Analizi').trim();
  const students = Array.isArray(source.students) ? source.students : [];
  const studentCount = students.length;

  if (studentCount === 0) {
    return {
      examTitle,
      studentCount: 0,
      classAverage: 0,
      classAveragePercentage: 0,
      maxPossibleScore: 0,
      minStudentScore: 0,
      maxStudentScore: 0,
      questionStats: [],
      missingConcepts: [],
      gradeDistribution: [
        { label: '0-49', min: 0, max: 49, count: 0 },
        { label: '50-69', min: 50, max: 69, count: 0 },
        { label: '70-84', min: 70, max: 84, count: 0 },
        { label: '85-100', min: 85, max: 100, count: 0 }
      ],
      summaryText: 'Henüz değerlendirilmiş öğrenci kağıdı bulunmadığı için analiz oluşturulamadı.'
    };
  }

  const questionMap = new Map();
  const conceptMap = new Map();
  const gradeDistribution = [
    { label: '0-49', min: 0, max: 49, count: 0 },
    { label: '50-69', min: 50, max: 69, count: 0 },
    { label: '70-84', min: 70, max: 84, count: 0 },
    { label: '85-100', min: 85, max: 100, count: 0 }
  ];

  let totalStudentAwarded = 0;
  let totalStudentMax = 0;
  let totalPercentageSum = 0;
  let minStudentScore = Infinity;
  let maxStudentScore = -Infinity;

  for (const student of students) {
    const questions = normalizeStudentQuestions(student);
    const { awarded, max } = computeStudentTotals(student, questions);

    totalStudentAwarded += awarded;
    totalStudentMax += max;
    if (awarded < minStudentScore) minStudentScore = awarded;
    if (awarded > maxStudentScore) maxStudentScore = awarded;

    const pct = max > 0 ? Math.max(0, Math.min(100, (awarded / max) * 100)) : 0;
    totalPercentageSum += pct;

    if (pct < 50) {
      gradeDistribution[0].count += 1;
    } else if (pct < 70) {
      gradeDistribution[1].count += 1;
    } else if (pct < 85) {
      gradeDistribution[2].count += 1;
    } else {
      gradeDistribution[3].count += 1;
    }

    for (const q of questions) {
      const key = String(q.questionNumber);
      if (!questionMap.has(key)) {
        questionMap.set(key, {
          questionNumber: q.questionNumber,
          questionText: q.questionText,
          totalAwarded: 0,
          totalMax: 0,
          maxPoints: q.maxPoints,
          attemptCount: 0,
          minScore: Infinity,
          maxScore: -Infinity
        });
      }
      const entry = questionMap.get(key);
      entry.totalAwarded += q.awardedPoints;
      entry.totalMax += q.maxPoints;
      if (q.maxPoints > entry.maxPoints) entry.maxPoints = q.maxPoints;
      entry.attemptCount += 1;
      if (q.awardedPoints < entry.minScore) entry.minScore = q.awardedPoints;
      if (q.awardedPoints > entry.maxScore) entry.maxScore = q.awardedPoints;

      for (const rawConcept of q.missingConcepts) {
        const normalizedKey = rawConcept.toLowerCase();
        if (!conceptMap.has(normalizedKey)) {
          conceptMap.set(normalizedKey, {
            concept: rawConcept,
            name: rawConcept,
            count: 0,
            frequency: 0,
            questionNumbers: new Set()
          });
        }
        const cEntry = conceptMap.get(normalizedKey);
        cEntry.count += 1;
        cEntry.frequency += 1;
        cEntry.questionNumbers.add(q.questionNumber);
      }
    }
  }

  const questionStats = Array.from(questionMap.values())
    .sort((a, b) => Number(a.questionNumber) - Number(b.questionNumber))
    .map((entry) => {
      const avg = entry.attemptCount > 0 ? entry.totalAwarded / entry.attemptCount : 0;
      const avgMax = entry.attemptCount > 0 ? entry.totalMax / entry.attemptCount : entry.maxPoints;
      const effectiveMax = avgMax > 0 ? avgMax : entry.maxPoints;
      const successRate = effectiveMax > 0 ? Math.max(0, Math.min(100, (avg / effectiveMax) * 100)) : 0;

      return {
        questionNumber: entry.questionNumber,
        questionText: entry.questionText,
        maxPoints: roundTo(entry.maxPoints, 2),
        averageScore: roundTo(avg, 2),
        successRate: roundTo(successRate, 2),
        attemptCount: entry.attemptCount,
        minScore: entry.minScore === Infinity ? 0 : roundTo(entry.minScore, 2),
        maxScore: entry.maxScore === -Infinity ? 0 : roundTo(entry.maxScore, 2)
      };
    });

  const missingConcepts = Array.from(conceptMap.values())
    .map((c) => ({
      concept: c.concept,
      name: c.name,
      count: c.count,
      frequency: c.frequency,
      questionNumbers: Array.from(c.questionNumbers).sort((a, b) => Number(a) - Number(b))
    }))
    .sort((a, b) => b.count - a.count || a.concept.localeCompare(b.concept, 'tr'));

  const classAverage = roundTo(totalStudentAwarded / studentCount, 2);
  const maxPossibleScore = roundTo(totalStudentMax / studentCount, 2);
  const classAveragePercentage =
    totalStudentMax > 0
      ? roundTo((totalStudentAwarded / totalStudentMax) * 100, 2)
      : roundTo(totalPercentageSum / studentCount, 2);

  let summaryText = `${examTitle}: ${studentCount} öğrenci değerlendirildi, sınıf ortalaması ${classAverage}/${maxPossibleScore} (%${classAveragePercentage}).`;
  if (questionStats.length > 0) {
    const sortedBySuccess = [...questionStats].sort((a, b) => a.successRate - b.successRate);
    const hardest = sortedBySuccess[0];
    const easiest = sortedBySuccess[sortedBySuccess.length - 1];
    summaryText += ` En yüksek başarı Soru ${easiest.questionNumber} (%${easiest.successRate}), en düşük başarı Soru ${hardest.questionNumber} (%${hardest.successRate}).`;
  }
  if (missingConcepts.length > 0) {
    const topConcepts = missingConcepts
      .slice(0, 3)
      .map((c) => `${c.concept} (${c.count})`)
      .join(', ');
    summaryText += ` En sık eksik kavramlar: ${topConcepts}.`;
  }

  return {
    examTitle,
    studentCount,
    classAverage,
    classAveragePercentage,
    maxPossibleScore,
    minStudentScore: minStudentScore === Infinity ? 0 : roundTo(minStudentScore, 2),
    maxStudentScore: maxStudentScore === -Infinity ? 0 : roundTo(maxStudentScore, 2),
    questionStats,
    missingConcepts,
    gradeDistribution,
    summaryText
  };
}

module.exports = {
  computeExamAnalytics
};

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
const path = require('path');
const request = require('supertest');
const { JSDOM } = require('jsdom');
const app = require('../src/app');
const { terminateOcrWorker } = require('../src/services/visionExtractor');

// Safely load service modules under test (adhering to interface contracts)
let analyticsService;
try {
  analyticsService = require('../src/services/analyticsService');
} catch (e) {
  analyticsService = null;
}

let chartGenerator;
try {
  chartGenerator = require('../src/services/chartGenerator');
} catch (e) {
  chartGenerator = null;
}

let historyStorage;
try {
  historyStorage = require('../src/services/historyStorage');
} catch (e) {
  historyStorage = null;
}

beforeAll(async () => {
  if (historyStorage && typeof historyStorage.initDatabase === 'function') {
    await historyStorage.initDatabase(':memory:');
  }
});

afterAll(async () => {
  await terminateOcrWorker();
  if (historyStorage && typeof historyStorage.closeDatabase === 'function') {
    historyStorage.closeDatabase();
  }
});

describe('R4: Question Analytics & Visual Charts (tests/analytics.test.js)', () => {

  // =========================================================================
  // Tier 1: Feature Coverage (6 tests)
  // =========================================================================

  describe('Tier 1: Feature Coverage', () => {

    it('1. test_analytics_compute_question_averages_and_success_rate: calculates question averages, max points, and success rates accurately', () => {
      expect(analyticsService, 'src/services/analyticsService.js must be implemented').not.toBeNull();
      expect(typeof analyticsService.computeExamAnalytics).toBe('function');

      // Sample grade list representing 4 students across 3 questions
      const gradeList = {
        examTitle: 'Biyoloji Vize',
        studentCount: 4,
        students: [
          {
            studentNumber: '2023001',
            studentName: 'Ali Yılmaz',
            totalAwardedPoints: 40,
            totalMaxPoints: 60,
            questionResults: [
              { questionNumber: 1, awardedPoints: 20, maxPoints: 20 },
              { questionNumber: 2, awardedPoints: 0, maxPoints: 20 },
              { questionNumber: 3, awardedPoints: 20, maxPoints: 20 }
            ]
          },
          {
            studentNumber: '2023002',
            studentName: 'Ayşe Kaya',
            totalAwardedPoints: 45,
            totalMaxPoints: 60,
            questionResults: [
              { questionNumber: 1, awardedPoints: 20, maxPoints: 20 },
              { questionNumber: 2, awardedPoints: 5, maxPoints: 20 },
              { questionNumber: 3, awardedPoints: 20, maxPoints: 20 }
            ]
          },
          {
            studentNumber: '2023003',
            studentName: 'Mehmet Demir',
            totalAwardedPoints: 45,
            totalMaxPoints: 60,
            questionResults: [
              { questionNumber: 1, awardedPoints: 15, maxPoints: 20 },
              { questionNumber: 2, awardedPoints: 10, maxPoints: 20 },
              { questionNumber: 3, awardedPoints: 20, maxPoints: 20 }
            ]
          },
          {
            studentNumber: '2023004',
            studentName: 'Zeynep Çelik',
            totalAwardedPoints: 40,
            totalMaxPoints: 60,
            questionResults: [
              { questionNumber: 1, awardedPoints: 15, maxPoints: 20 },
              { questionNumber: 2, awardedPoints: 5, maxPoints: 20 },
              { questionNumber: 3, awardedPoints: 20, maxPoints: 20 }
            ]
          }
        ]
      };

      const analysis = analyticsService.computeExamAnalytics(gradeList);

      expect(analysis).toBeDefined();
      expect(analysis.studentCount).toBe(4);
      expect(Array.isArray(analysis.questionStats)).toBe(true);
      expect(analysis.questionStats.length).toBe(3);

      // Q1: (20 + 20 + 15 + 15) / 4 = 17.5 / 20 = 87.5%
      const q1 = analysis.questionStats.find(q => String(q.questionNumber) === '1');
      expect(q1).toBeDefined();
      expect(q1.maxPoints).toBe(20);
      expect(q1.averageScore).toBeCloseTo(17.5, 1);
      expect(q1.successRate).toBeCloseTo(87.5, 1);

      // Q2: (0 + 5 + 10 + 5) / 4 = 5.0 / 20 = 25.0%
      const q2 = analysis.questionStats.find(q => String(q.questionNumber) === '2');
      expect(q2).toBeDefined();
      expect(q2.maxPoints).toBe(20);
      expect(q2.averageScore).toBeCloseTo(5.0, 1);
      expect(q2.successRate).toBeCloseTo(25.0, 1);

      // Q3: (20 + 20 + 20 + 20) / 4 = 20.0 / 20 = 100.0%
      const q3 = analysis.questionStats.find(q => String(q.questionNumber) === '3');
      expect(q3).toBeDefined();
      expect(q3.maxPoints).toBe(20);
      expect(q3.averageScore).toBeCloseTo(20.0, 1);
      expect(q3.successRate).toBeCloseTo(100.0, 1);

      // Overall Class Average: (40 + 45 + 45 + 40) / 4 = 42.5 / 60 = 70.83%
      expect(analysis.classAverage).toBeDefined();
      const avgPercentage = analysis.classAveragePercentage ?? (analysis.classAverage / 60 * 100);
      expect(avgPercentage).toBeCloseTo(70.83, 1);
    });

    it('2. test_analytics_extract_common_missing_concepts: aggregates and ranks missing concepts from student answers', () => {
      expect(analyticsService, 'src/services/analyticsService.js must be implemented').not.toBeNull();

      const gradeList = {
        examTitle: 'Biyoloji Vize',
        studentCount: 4,
        students: [
          {
            studentNumber: '2023001',
            questionResults: [
              { questionNumber: 1, missingConcepts: ['Kloroplast'] },
              { questionNumber: 2, missingConcepts: ['Mitokondri', 'ATP Sentezi'] }
            ]
          },
          {
            studentNumber: '2023002',
            questionResults: [
              { questionNumber: 1, missingConcepts: [] },
              { questionNumber: 2, missingConcepts: ['Mitokondri'] }
            ]
          },
          {
            studentNumber: '2023003',
            questionResults: [
              { questionNumber: 1, missingConcepts: [] },
              { questionNumber: 2, missingConcepts: ['Mitokondri', 'Krebs Döngüsü'] }
            ]
          },
          {
            studentNumber: '2023004',
            questionResults: [
              { questionNumber: 1, missingConcepts: ['Kloroplast'] },
              { questionNumber: 2, missingConcepts: ['ATP Sentezi'] }
            ]
          }
        ]
      };

      const analysis = analyticsService.computeExamAnalytics(gradeList);

      expect(analysis.missingConcepts).toBeDefined();
      expect(Array.isArray(analysis.missingConcepts)).toBe(true);

      // Mitokondri should be top missing concept with frequency 3
      const mitokondri = analysis.missingConcepts.find(
        c => (c.concept || c.name || '').toLowerCase().includes('mitokondri')
      );
      expect(mitokondri).toBeDefined();
      expect(mitokondri.count ?? mitokondri.frequency).toBe(3);

      // ATP Sentezi should have frequency 2
      const atp = analysis.missingConcepts.find(
        c => (c.concept || c.name || '').toLowerCase().includes('atp')
      );
      expect(atp).toBeDefined();
      expect(atp.count ?? atp.frequency).toBe(2);

      // Verify descending order of frequency
      for (let i = 0; i < analysis.missingConcepts.length - 1; i++) {
        const countCurrent = analysis.missingConcepts[i].count ?? analysis.missingConcepts[i].frequency ?? 0;
        const countNext = analysis.missingConcepts[i + 1].count ?? analysis.missingConcepts[i + 1].frequency ?? 0;
        expect(countCurrent).toBeGreaterThanOrEqual(countNext);
      }
    });

    it('3. test_analytics_generate_question_success_chart_svg: generates a valid SVG bar chart for question success rates', () => {
      expect(chartGenerator, 'src/services/chartGenerator.js must be implemented').not.toBeNull();
      expect(typeof chartGenerator.generateQuestionSuccessChartSvg).toBe('function');

      const questionStats = [
        { questionNumber: 1, averageScore: 17.5, maxPoints: 20, successRate: 87.5 },
        { questionNumber: 2, averageScore: 5.0, maxPoints: 20, successRate: 25.0 },
        { questionNumber: 3, averageScore: 20.0, maxPoints: 20, successRate: 100.0 }
      ];

      const svg = chartGenerator.generateQuestionSuccessChartSvg(questionStats);

      expect(typeof svg).toBe('string');
      expect(svg.trim().startsWith('<svg')).toBe(true);
      expect(svg.trim().endsWith('</svg>')).toBe(true);

      // SVG must contain graphic elements (rect or path) for bars
      expect(svg).toMatch(/<(rect|path)/);

      // Must contain question labels and success rate indicators
      expect(svg).toMatch(/Soru 1|Q1/i);
      expect(svg).toMatch(/Soru 2|Q2/i);
      expect(svg).toMatch(/Soru 3|Q3/i);
      expect(svg).toMatch(/87\.5|88%|%88|88/);
      expect(svg).toMatch(/25/);
      expect(svg).toMatch(/100/);

      // No external CDN or scripts
      expect(svg).not.toMatch(/<script/i);
      const svgWithoutXmlns = svg.replace(/xmlns=["']http:\/\/www\.w3\.org\/2000\/svg["']/gi, '');
      expect(svgWithoutXmlns).not.toMatch(/http:\/\/|https:\/\//i);
    });

    it('4. test_analytics_generate_missing_concepts_chart_svg: generates a valid SVG chart for missing concepts distribution', () => {
      expect(chartGenerator, 'src/services/chartGenerator.js must be implemented').not.toBeNull();
      expect(typeof chartGenerator.generateMissingConceptsChartSvg).toBe('function');

      const missingConcepts = [
        { concept: 'Mitokondri', count: 5 },
        { concept: 'ATP Sentezi', count: 3 },
        { concept: 'Kloroplast', count: 1 }
      ];

      const svg = chartGenerator.generateMissingConceptsChartSvg(missingConcepts);

      expect(typeof svg).toBe('string');
      expect(svg.trim().startsWith('<svg')).toBe(true);
      expect(svg.trim().endsWith('</svg>')).toBe(true);

      // Must render concept labels
      expect(svg).toContain('Mitokondri');
      expect(svg).toContain('ATP Sentezi');
      expect(svg).toContain('Kloroplast');

      // Bars must be present
      expect(svg).toMatch(/<(rect|path)/);

      // Standalone SVG with zero external dependencies
      expect(svg).not.toMatch(/<script/i);
    });

    it('5. test_analytics_grade_distribution_bins: bins student scores into standard grade brackets', () => {
      expect(analyticsService, 'src/services/analyticsService.js must be implemented').not.toBeNull();

      const gradeList = {
        examTitle: 'Matematik',
        studentCount: 6,
        students: [
          { studentNumber: '01', totalAwardedPoints: 35, totalMaxPoints: 100 }, // 0-49
          { studentNumber: '02', totalAwardedPoints: 55, totalMaxPoints: 100 }, // 50-69
          { studentNumber: '03', totalAwardedPoints: 68, totalMaxPoints: 100 }, // 50-69
          { studentNumber: '04', totalAwardedPoints: 75, totalMaxPoints: 100 }, // 70-84
          { studentNumber: '05', totalAwardedPoints: 88, totalMaxPoints: 100 }, // 85-100
          { studentNumber: '06', totalAwardedPoints: 92, totalMaxPoints: 100 }  // 85-100
        ]
      };

      const analysis = analyticsService.computeExamAnalytics(gradeList);

      expect(analysis.gradeDistribution).toBeDefined();

      // Total counts across all bins must equal the 6 students
      const distribution = analysis.gradeDistribution;
      let totalBinned = 0;
      if (Array.isArray(distribution)) {
        totalBinned = distribution.reduce((sum, bin) => sum + (bin.count ?? bin.studentCount ?? 0), 0);
      } else if (typeof distribution === 'object') {
        totalBinned = Object.values(distribution).reduce((sum, count) => sum + Number(count), 0);
      }
      expect(totalBinned).toBe(6);
    });

    it('6. test_analytics_http_endpoint_get_exam_analysis: returns analysis report via GET /api/analysis/:examId', async () => {
      // 1. Seed an exam into history if historyStorage is implemented
      let examId = 'test-exam-analytics-id';
      if (historyStorage && typeof historyStorage.saveExamEvaluation === 'function') {
        const seedGradeList = {
          examTitle: 'Tarih Sınavı',
          studentCount: 2,
          classAverage: 75,
          students: [
            {
              studentNumber: '2023101',
              studentName: 'Caner Erkin',
              totalAwardedPoints: 80,
              totalMaxPoints: 100,
              questionResults: [
                { questionNumber: 1, awardedPoints: 40, maxPoints: 50 },
                { questionNumber: 2, awardedPoints: 40, maxPoints: 50 }
              ]
            },
            {
              studentNumber: '2023102',
              studentName: 'Burak Yılmaz',
              totalAwardedPoints: 70,
              totalMaxPoints: 100,
              questionResults: [
                { questionNumber: 1, awardedPoints: 30, maxPoints: 50 },
                { questionNumber: 2, awardedPoints: 40, maxPoints: 50 }
              ]
            }
          ]
        };
        const savedId = await historyStorage.saveExamEvaluation({
          title: 'Tarih Sınavı',
          gradeList: seedGradeList
        });
        if (savedId) examId = String(savedId);
      }

      // 2. Query analytics endpoint
      const res = await request(app)
        .get(`/api/analysis/${examId}`)
        .expect('Content-Type', /json/);

      // If implemented, expect 200 and report structure
      if (res.status === 200) {
        expect(res.body).toHaveProperty('questionStats');
        expect(Array.isArray(res.body.questionStats)).toBe(true);
        expect(res.body).toHaveProperty('studentCount');
      } else {
        // If route is implemented but exam not found, 404 is expected
        expect([200, 404]).toContain(res.status);
      }

      // Non-existent exam must return 404
      const notFoundRes = await request(app).get('/api/analysis/non-existent-exam-id-99999');
      expect(notFoundRes.status).toBe(404);
    });

  });

  // =========================================================================
  // Tier 2: Boundary & Corner Cases (6 tests)
  // =========================================================================

  describe('Tier 2: Boundary & Corner Cases', () => {

    it('7. test_analytics_single_student_class: handles exam with exactly 1 student without NaN or division by zero', () => {
      expect(analyticsService, 'src/services/analyticsService.js must be implemented').not.toBeNull();

      const singleStudentExam = {
        examTitle: 'Özel Ders Sınavı',
        studentCount: 1,
        students: [
          {
            studentNumber: '2023999',
            studentName: 'Yalnız Öğrenci',
            totalAwardedPoints: 75,
            totalMaxPoints: 100,
            questionResults: [
              { questionNumber: 1, awardedPoints: 35, maxPoints: 50 },
              { questionNumber: 2, awardedPoints: 40, maxPoints: 50 }
            ]
          }
        ]
      };

      const analysis = analyticsService.computeExamAnalytics(singleStudentExam);

      expect(analysis.studentCount).toBe(1);
      expect(analysis.questionStats.length).toBe(2);

      // Success rates should match individual scores
      const q1 = analysis.questionStats.find(q => String(q.questionNumber) === '1');
      expect(q1.averageScore).toBe(35);
      expect(q1.successRate).toBe(70); // (35 / 50) * 100
      expect(isNaN(q1.successRate)).toBe(false);

      if (chartGenerator) {
        const svg = chartGenerator.generateQuestionSuccessChartSvg(analysis.questionStats);
        expect(svg).not.toContain('NaN');
        expect(svg).not.toContain('Infinity');
      }
    });

    it('8. test_analytics_empty_exam_zero_students: safely handles empty exam without throwing unhandled exceptions', () => {
      expect(analyticsService, 'src/services/analyticsService.js must be implemented').not.toBeNull();

      const emptyExam = {
        examTitle: 'Boş Sınav',
        studentCount: 0,
        students: []
      };

      const analysis = analyticsService.computeExamAnalytics(emptyExam);

      expect(analysis).toBeDefined();
      expect(analysis.studentCount).toBe(0);
      expect(Array.isArray(analysis.questionStats)).toBe(true);
      expect(analysis.questionStats.length).toBe(0);
      expect(analysis.classAverage === 0 || isNaN(analysis.classAverage)).toBe(true);

      if (chartGenerator) {
        const svg1 = chartGenerator.generateQuestionSuccessChartSvg([]);
        expect(typeof svg1).toBe('string');
        expect(svg1.startsWith('<svg')).toBe(true);

        const svg2 = chartGenerator.generateMissingConceptsChartSvg([]);
        expect(typeof svg2).toBe('string');
        expect(svg2.startsWith('<svg')).toBe(true);
      }
    });

    it('9. test_analytics_all_zero_and_all_full_scores: correctly scales 0% and 100% boundary score distributions', () => {
      expect(analyticsService, 'src/services/analyticsService.js must be implemented').not.toBeNull();

      // Case A: All Zero Scores
      const zeroExam = {
        studentCount: 2,
        students: [
          { questionResults: [{ questionNumber: 1, awardedPoints: 0, maxPoints: 20 }] },
          { questionResults: [{ questionNumber: 1, awardedPoints: 0, maxPoints: 20 }] }
        ]
      };
      const zeroAnalysis = analyticsService.computeExamAnalytics(zeroExam);
      expect(zeroAnalysis.questionStats[0].successRate).toBe(0);
      expect(zeroAnalysis.questionStats[0].averageScore).toBe(0);

      // Case B: All Perfect 100% Scores
      const perfectExam = {
        studentCount: 2,
        students: [
          { questionResults: [{ questionNumber: 1, awardedPoints: 20, maxPoints: 20 }] },
          { questionResults: [{ questionNumber: 1, awardedPoints: 20, maxPoints: 20 }] }
        ]
      };
      const perfectAnalysis = analyticsService.computeExamAnalytics(perfectExam);
      expect(perfectAnalysis.questionStats[0].successRate).toBe(100);
      expect(perfectAnalysis.questionStats[0].averageScore).toBe(20);

      if (chartGenerator) {
        const svgZero = chartGenerator.generateQuestionSuccessChartSvg(zeroAnalysis.questionStats);
        expect(svgZero).not.toContain('NaN');
        const svgPerfect = chartGenerator.generateQuestionSuccessChartSvg(perfectAnalysis.questionStats);
        expect(svgPerfect).not.toContain('NaN');
      }
    });

    it('10. test_analytics_svg_xml_escaping: properly escapes XML special characters in concept names and titles', () => {
      expect(chartGenerator, 'src/services/chartGenerator.js must be implemented').not.toBeNull();

      const adversarialConcepts = [
        { concept: 'Kavram & Özdeğer <Arayüz> "Matris" \'Determinant\'', count: 4 },
        { concept: 'İkili Arama Ağaçları (BST) & AVL', count: 2 }
      ];

      const svg = chartGenerator.generateMissingConceptsChartSvg(adversarialConcepts);

      // Unescaped XML control characters inside text must not break XML parsing
      expect(svg).not.toMatch(/<text[^>]*>[^<]*&(?!(amp|lt|gt|quot|apos);)[^<]*<\/text>/);

      // Verify valid XML structure by parsing with JSDOM
      const dom = new JSDOM(svg, { contentType: 'image/svg+xml' });
      const parserErrors = dom.window.document.querySelectorAll('parsererror');
      expect(parserErrors.length).toBe(0);

      const textElements = dom.window.document.querySelectorAll('text');
      expect(textElements.length).toBeGreaterThan(0);
    });

    it('11. test_analytics_svg_responsive_viewbox: ensures chart SVG contains viewBox and responsive attributes', () => {
      expect(chartGenerator, 'src/services/chartGenerator.js must be implemented').not.toBeNull();

      const sampleStats = [
        { questionNumber: 1, averageScore: 15, maxPoints: 20, successRate: 75 }
      ];

      const svg = chartGenerator.generateQuestionSuccessChartSvg(sampleStats);

      // Must specify viewBox and xmlns for responsive rendering
      expect(svg).toMatch(/viewBox=["'][0-9\s.-]+["']/i);
      expect(svg).toMatch(/xmlns=["']http:\/\/www\.w3\.org\/2000\/svg["']/i);

      // Must not contain hardcoded fixed width/height overrides preventing container scaling
      expect(svg).not.toMatch(/style=["'][^"']*width:\s*\d+px\s*!important/i);
    });

    it('12. test_analytics_large_exam_many_questions: efficiently handles exams with 25 questions and 50 students', () => {
      expect(analyticsService, 'src/services/analyticsService.js must be implemented').not.toBeNull();

      const NUM_QUESTIONS = 25;
      const NUM_STUDENTS = 50;

      const largeStudents = [];
      for (let s = 1; s <= NUM_STUDENTS; s++) {
        const questionResults = [];
        for (let q = 1; q <= NUM_QUESTIONS; q++) {
          const awarded = (s * q) % 5; // 0 to 4 points
          questionResults.push({
            questionNumber: q,
            awardedPoints: awarded,
            maxPoints: 4
          });
        }
        largeStudents.push({
          studentNumber: `2023${String(s).padStart(3, '0')}`,
          studentName: `Öğrenci ${s}`,
          totalAwardedPoints: questionResults.reduce((a, b) => a + b.awardedPoints, 0),
          totalMaxPoints: NUM_QUESTIONS * 4,
          questionResults
        });
      }

      const startTime = Date.now();
      const analysis = analyticsService.computeExamAnalytics({
        examTitle: 'Büyük Final Sınavı',
        studentCount: NUM_STUDENTS,
        students: largeStudents
      });
      const durationMs = Date.now() - startTime;

      // Performance check: large exam computation must execute under 500ms
      expect(durationMs).toBeLessThan(500);

      expect(analysis.studentCount).toBe(NUM_STUDENTS);
      expect(analysis.questionStats.length).toBe(NUM_QUESTIONS);

      // Check all 25 questions exist and are correctly sequenced
      for (let q = 1; q <= NUM_QUESTIONS; q++) {
        const stat = analysis.questionStats.find(item => String(item.questionNumber) === String(q));
        expect(stat).toBeDefined();
        expect(stat.maxPoints).toBe(4);
        expect(stat.averageScore).toBeGreaterThanOrEqual(0);
        expect(stat.averageScore).toBeLessThanOrEqual(4);
        expect(stat.successRate).toBeGreaterThanOrEqual(0);
        expect(stat.successRate).toBeLessThanOrEqual(100);
      }

      if (chartGenerator) {
        const svg = chartGenerator.generateQuestionSuccessChartSvg(analysis.questionStats);
        expect(svg).toBeDefined();
        expect(svg.startsWith('<svg')).toBe(true);
        expect(svg.endsWith('</svg>')).toBe(true);
      }
    });

  });

});

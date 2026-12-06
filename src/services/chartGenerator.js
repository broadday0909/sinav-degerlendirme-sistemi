/**
 * Sıfır Bağımlılıklı Vektör (SVG) Analiz Grafik Üreticisi (R4)
 */

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function formatNumber(val, decimals = 1) {
  const num = Number(val);
  if (!Number.isFinite(num)) return '0';
  const rounded = Number(num.toFixed(decimals));
  return String(rounded);
}

function truncateLabel(text, maxLen = 28) {
  const clean = String(text ?? '').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

function getSuccessColor(rate) {
  if (rate >= 75) return '#15803d';
  if (rate >= 50) return '#d97706';
  return '#dc2626';
}

/**
 * Soru bazlı sınıf başarı oranlarını (%) gösteren dikey sütun SVG grafiği üretir.
 */
function generateQuestionSuccessChartSvg(questionStats = [], options = {}) {
  const stats = Array.isArray(questionStats) ? questionStats : [];
  const title = escapeXml(options.title || 'Soru Bazlı Başarı Oranları (%)');

  if (stats.length === 0) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 220" role="img" aria-label="${title}">
  <rect x="0" y="0" width="640" height="220" rx="12" fill="#f8fafc" stroke="#e2e8f0" />
  <text x="320" y="42" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="15" font-weight="700" fill="#0f172a">${title}</text>
  <text x="320" y="122" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="13" fill="#64748b">Henüz soru bazlı analiz verisi bulunmuyor.</text>
</svg>`;
  }

  const barWidth = Math.max(24, Math.min(54, Math.floor(460 / Math.max(stats.length, 1))));
  const gap = Math.max(12, Math.min(28, Math.floor(180 / Math.max(stats.length, 1))));
  const padLeft = 56;
  const padRight = 28;
  const padTop = 52;
  const padBottom = 56;
  const chartHeight = 160;
  const contentWidth = stats.length * (barWidth + gap) + gap;
  const width = Math.max(560, padLeft + contentWidth + padRight);
  const height = padTop + chartHeight + padBottom;
  const baselineY = padTop + chartHeight;

  const gridLines = [0, 25, 50, 75, 100].map((pct) => {
    const y = baselineY - (pct / 100) * chartHeight;
    return `  <line x1="${padLeft}" y1="${y}" x2="${width - padRight}" y2="${y}" stroke="#e2e8f0" stroke-dasharray="${pct === 0 ? 'none' : '3,3'}" />
  <text x="${padLeft - 8}" y="${y + 4}" text-anchor="end" font-family="system-ui, -apple-system, sans-serif" font-size="11" fill="#64748b">%${pct}</text>`;
  });

  const bars = stats.map((q, idx) => {
    const rate = Number.isFinite(Number(q.successRate))
      ? Math.max(0, Math.min(100, Number(q.successRate)))
      : 0;
    const avg = Number.isFinite(Number(q.averageScore)) ? Number(q.averageScore) : 0;
    const maxPts = Number.isFinite(Number(q.maxPoints)) ? Number(q.maxPoints) : 0;
    const barH = Math.max(2, (rate / 100) * chartHeight);
    const x = padLeft + gap + idx * (barWidth + gap);
    const y = baselineY - barH;
    const color = getSuccessColor(rate);
    const qLabel = escapeXml(`Soru ${q.questionNumber ?? idx + 1}`);
    const pctLabel = escapeXml(`%${formatNumber(rate, 1)}`);
    const scoreSub = escapeXml(`${formatNumber(avg, 1)}/${formatNumber(maxPts, 0)}`);

    return `  <g>
    <rect x="${x}" y="${y}" width="${barWidth}" height="${barH}" rx="6" fill="${color}" />
    <text x="${x + barWidth / 2}" y="${Math.max(padTop - 4, y - 6)}" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="11" font-weight="700" fill="#0f172a">${pctLabel}</text>
    <text x="${x + barWidth / 2}" y="${baselineY + 18}" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="11" font-weight="600" fill="#334155">${qLabel}</text>
    <text x="${x + barWidth / 2}" y="${baselineY + 33}" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="10" fill="#64748b">${scoreSub}</text>
  </g>`;
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${title}">
  <rect x="0" y="0" width="${width}" height="${height}" rx="12" fill="#ffffff" stroke="#e2e8f0" />
  <text x="${padLeft}" y="30" font-family="system-ui, -apple-system, sans-serif" font-size="15" font-weight="700" fill="#0f172a">${title}</text>
${gridLines.join('\n')}
${bars.join('\n')}
</svg>`;
}

/**
 * En sık eksik bırakılan / hatalı kavramları yatay çubuk SVG grafiği olarak üretir.
 */
function generateMissingConceptsChartSvg(missingConceptsList = [], options = {}) {
  const concepts = Array.isArray(missingConceptsList) ? missingConceptsList.slice(0, 12) : [];
  const title = escapeXml(options.title || 'En Sık Eksik / Hatalı Kavramlar');

  if (concepts.length === 0) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 200" role="img" aria-label="${title}">
  <rect x="0" y="0" width="640" height="200" rx="12" fill="#f8fafc" stroke="#e2e8f0" />
  <text x="320" y="42" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="15" font-weight="700" fill="#0f172a">${title}</text>
  <text x="320" y="114" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="13" fill="#64748b">Belirgin bir eksik kavram tespit edilmedi.</text>
</svg>`;
  }

  const maxCount = Math.max(
    1,
    ...concepts.map((c) => {
      const val = Number(c.count ?? c.frequency ?? 0);
      return Number.isFinite(val) ? val : 0;
    })
  );

  const width = 680;
  const padTop = 52;
  const padBottom = 24;
  const labelWidth = 220;
  const barAreaWidth = 370;
  const rowHeight = 34;
  const height = padTop + concepts.length * rowHeight + padBottom;

  const rows = concepts.map((item, idx) => {
    const rawName = item.concept || item.name || `Kavram ${idx + 1}`;
    const label = escapeXml(truncateLabel(rawName, 30));
    const fullLabel = escapeXml(rawName);
    const count = Math.max(0, Number(item.count ?? item.frequency ?? 0) || 0);
    const barW = Math.max(6, (count / maxCount) * barAreaWidth);
    const y = padTop + idx * rowHeight;

    return `  <g>
    <title>${fullLabel} (${count})</title>
    <text x="${labelWidth - 12}" y="${y + 17}" text-anchor="end" font-family="system-ui, -apple-system, sans-serif" font-size="12" font-weight="600" fill="#1e293b">${label}</text>
    <rect x="${labelWidth}" y="${y + 4}" width="${barAreaWidth}" height="18" rx="5" fill="#f1f5f9" />
    <rect x="${labelWidth}" y="${y + 4}" width="${barW}" height="18" rx="5" fill="#b45309" />
    <text x="${labelWidth + barW + 8}" y="${y + 17}" font-family="system-ui, -apple-system, sans-serif" font-size="11" font-weight="700" fill="#0f172a">${count} öğrenci</text>
  </g>`;
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${title}">
  <rect x="0" y="0" width="${width}" height="${height}" rx="12" fill="#ffffff" stroke="#e2e8f0" />
  <text x="24" y="30" font-family="system-ui, -apple-system, sans-serif" font-size="15" font-weight="700" fill="#0f172a">${title}</text>
${rows.join('\n')}
</svg>`;
}

module.exports = {
  generateQuestionSuccessChartSvg,
  generateMissingConceptsChartSvg
};

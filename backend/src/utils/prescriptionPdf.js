/**
 * Zero-dependency spec-compliant PDF 1.4 generator for TT 52/2017/TT-BYT prescriptions.
 * Uses Type1 Helvetica / Helvetica-Bold with clean Vietnamese-to-ASCII folding so every
 * PDF reader displays legible content without font embedding or mojibake.
 */

const PAGE_WIDTH = 595; // A4 width in pt
const PAGE_HEIGHT = 842; // A4 height in pt
const MARGIN_LEFT = 42;
const MARGIN_RIGHT = 42;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN_LEFT - MARGIN_RIGHT;
const TOP_Y = 800;
const BOTTOM_Y = 56;

const VULGAR_FRACTIONS = Object.freeze({
  '¼': '1/4',
  '½': '1/2',
  '¾': '3/4',
  '⅐': '1/7',
  '⅑': '1/9',
  '⅒': '1/10',
  '⅓': '1/3',
  '⅔': '2/3',
  '⅕': '1/5',
  '⅖': '2/5',
  '⅗': '3/5',
  '⅘': '4/5',
  '⅙': '1/6',
  '⅚': '5/6',
  '⅛': '1/8',
  '⅜': '3/8',
  '⅝': '5/8',
  '⅞': '7/8',
  '↉': '0/3',
});

const SUPERSCRIPT_MAP = Object.freeze({
  '⁰': '0',
  '¹': '1',
  '²': '2',
  '³': '3',
  '⁴': '4',
  '⁵': '5',
  '⁶': '6',
  '⁷': '7',
  '⁸': '8',
  '⁹': '9',
  '⁺': '+',
  '⁻': '-',
});

const SUBSCRIPT_MAP = Object.freeze({
  '₀': '0',
  '₁': '1',
  '₂': '2',
  '₃': '3',
  '₄': '4',
  '₅': '5',
  '₆': '6',
  '₇': '7',
  '₈': '8',
  '₉': '9',
  '₊': '+',
  '₋': '-',
});

const normalizeClinicalSymbols = (input) =>
  String(input)
    .replace(/㎍/g, 'mcg')
    .replace(/㎎/g, 'mg')
    .replace(/㎏/g, 'kg')
    .replace(/㎖/g, 'ml')
    .replace(/㎕/g, 'mcl')
    .replace(/㎜/g, 'mm')
    .replace(/㎝/g, 'cm')
    .replace(/℃/g, ' C')
    .replace(/℉/g, ' F')
    .replace(/[µμ]g/gi, 'mcg')
    .replace(/[µμ]l/gi, 'mcl')
    .replace(/[µμ]mol/gi, 'mcmol')
    .replace(/[µμ]/g, 'u')
    .replace(/(\d)?⅟/g, (_, prevDigit) => (prevDigit ? `${prevDigit} 1/` : '1/'))
    .replace(/(\d)?([¼½¾⅐⅑⅒⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞↉])/g, (_, prevDigit, frac) =>
      prevDigit ? `${prevDigit} ${VULGAR_FRACTIONS[frac]}` : VULGAR_FRACTIONS[frac],
    )
    .replace(/[⁄∕]/g, '/')
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]+/g, (run) => `^${[...run].map((c) => SUPERSCRIPT_MAP[c]).join('')}`)
    .replace(/[₀₁₂₃₄₅₆₇₈₉₊₋]/g, (c) => SUBSCRIPT_MAP[c])
    .replace(/[×·⋅]/g, 'x')
    .replace(/÷/g, '/')
    .replace(/±/g, '+/-')
    .replace(/≤/g, '<=')
    .replace(/≥/g, '>=')
    .replace(/≠/g, '!=')
    .replace(/≈/g, '~')
    .replace(/−/g, '-')
    .replace(/[–—]/g, '-')
    .replace(/°C/g, ' C')
    .replace(/°/g, ' do ')
    .replace(/‰/g, ' o/oo')
    .replace(/…/g, '...')
    .replace(/•/g, '-')
    .replace(/[\u00A0\u2000-\u200B\u202F\uFEFF]/g, ' ')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"');

const foldVietnamese = (input) => {
  if (input === null || input === undefined) return '';
  return normalizeClinicalSymbols(input)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^\x20-\x7E]/g, '?')
    .replace(/\s+/g, ' ')
    .trim();
};

const escapePdfText = (text) =>
  String(text || '')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');

const wrapText = (rawText, maxChars) => {
  const clean = foldVietnamese(rawText);
  if (!clean) return [];
  const words = clean.split(' ');
  const lines = [];
  let current = '';
  for (const word of words) {
    if (!current) {
      if (word.length <= maxChars) {
        current = word;
      } else {
        for (let i = 0; i < word.length; i += maxChars) {
          lines.push(word.slice(i, i + maxChars));
        }
      }
    } else if (`${current} ${word}`.length <= maxChars) {
      current = `${current} ${word}`;
    } else {
      lines.push(current);
      if (word.length <= maxChars) {
        current = word;
      } else {
        for (let i = 0; i < word.length; i += maxChars) {
          const chunk = word.slice(i, i + maxChars);
          if (i + maxChars < word.length) {
            lines.push(chunk);
          } else {
            current = chunk;
          }
        }
      }
    }
  }
  if (current) lines.push(current);
  return lines;
};

const formatDateVi = (isoOrDate) => {
  if (!isoOrDate) return '-';
  const raw = String(isoOrDate);
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
    const [y, m, d] = raw.slice(0, 10).split('-');
    return `${d}/${m}/${y}`;
  }
  return foldVietnamese(raw);
};

const buildPrescriptionPdfBuffer = (data = {}) => {
  const pages = [];
  let cmds = [];
  let y = TOP_Y;

  const startNewPage = () => {
    if (cmds.length > 0) pages.push(cmds.join('\n'));
    cmds = [];
    y = TOP_Y;
  };

  const ensureSpace = (neededPt) => {
    if (y - neededPt < BOTTOM_Y) {
      startNewPage();
    }
  };

  const drawText = (text, { x = MARGIN_LEFT, size = 10, bold = false, yPos = y } = {}) => {
    const fontKey = bold ? 'F2' : 'F1';
    const safe = escapePdfText(foldVietnamese(text));
    cmds.push(`BT /${fontKey} ${size} Tf 1 0 0 1 ${x} ${yPos} Tm (${safe}) Tj ET`);
  };

  const drawLine = (yPos = y, lineWidth = 0.7) => {
    cmds.push(`${lineWidth} w ${MARGIN_LEFT} ${yPos} m ${MARGIN_LEFT + CONTENT_WIDTH} ${yPos} l S`);
  };

  const drawWrapped = (label, value, { size = 10, maxChars = 90, lineHeight = 14, boldPrefix = false } = {}) => {
    const combined = label ? `${label}: ${value}` : value;
    const lines = wrapText(combined, maxChars);
    for (let idx = 0; idx < lines.length; idx += 1) {
      ensureSpace(lineHeight);
      drawText(lines[idx], { size, bold: boldPrefix && idx === 0, yPos: y });
      y -= lineHeight;
    }
  };

  const clinic = data.clinic || {};
  const patient = data.patient || {};
  const doctor = data.doctor || {};
  const emr = data.emr || null;
  const medicines = Array.isArray(data.medicines) ? data.medicines : [];
  const version = data.version || 1;
  const isAmendment = Boolean(data.isAmendment);

  // Header
  drawText(clinic.name || 'Phong kham Da khoa Quoc te Nano Clinic', { size: 12, bold: true });
  y -= 14;
  if (clinic.address) {
    drawText(`Dia chi: ${clinic.address}`, { size: 9 });
    y -= 12;
  }
  drawText(`Hotline: ${clinic.hotline || '1900 6868'}`, { size: 9 });
  y -= 10;
  drawLine(y, 1.1);
  y -= 22;

  // Title
  drawText('DON THUOC (Chuan Thong tu 52/2017/TT-BYT)', { x: 130, size: 14, bold: true });
  y -= 15;
  const metaHeader = `Ma lich hen: ${data.appointmentNo || data.appointmentId || ''} | Phien ban: v${version}${isAmendment ? ' [BO SUNG SAU HOAN TAT]' : ''}`;
  drawText(metaHeader, { x: 145, size: 9 });
  y -= 18;

  if (isAmendment && data.amendmentReason) {
    drawWrapped('Ly do bo sung/dieu chinh', data.amendmentReason, { size: 9, maxChars: 92, lineHeight: 13, boldPrefix: true });
    y -= 4;
  }

  // Patient section
  drawLine(y, 0.5);
  y -= 14;
  drawText('THONG TIN BENH NHAN', { size: 10, bold: true });
  y -= 14;
  const genderLabel =
    patient.gender === 'Male' ? 'Nam' : patient.gender === 'Female' ? 'Nu' : 'Khac';
  drawWrapped(
    'Ho va ten',
    `${patient.fullName || 'N/A'} | Gioi tinh: ${genderLabel}${patient.dob ? ` | Ngay sinh: ${formatDateVi(patient.dob)}` : ''}`,
    { size: 10, maxChars: 90, lineHeight: 14 },
  );
  drawWrapped(
    'Lien he',
    `SDT: ${patient.phoneNumber || '—'}${emr?.vitals?.weightKg ? ` | Can nang: ${emr.vitals.weightKg} kg` : ''} | Ngay kham: ${formatDateVi(data.appointmentDate)} ${data.appointmentTime || ''}`,
    { size: 10, maxChars: 90, lineHeight: 14 },
  );

  // Diagnosis / EMR section
  y -= 4;
  const diagParts = [];
  if (emr?.icd10Code) diagParts.push(`[${emr.icd10Code}] ${emr.icd10Name || ''}`.trim());
  if (emr?.diagnosis) diagParts.push(emr.diagnosis);
  drawWrapped(
    'Chan doan',
    diagParts.length > 0 ? diagParts.join(' - ') : (data.reason || 'Kham ngoai tru'),
    { size: 10, maxChars: 88, lineHeight: 14, boldPrefix: true },
  );
  if (Array.isArray(emr?.secondaryDiagnoses) && emr.secondaryDiagnoses.length > 0) {
    const secStr = emr.secondaryDiagnoses
      .map((s) => [s.icd10Code, s.diagnosis || s.icd10Name].filter(Boolean).join(' '))
      .filter(Boolean)
      .join('; ');
    if (secStr) drawWrapped('Chan doan phu', secStr, { size: 9, maxChars: 92, lineHeight: 13 });
  }
  if (emr?.vitals) {
    const v = emr.vitals;
    const vParts = [];
    if (v.bloodPressureSys && v.bloodPressureDia) vParts.push(`HA: ${v.bloodPressureSys}/${v.bloodPressureDia} mmHg`);
    if (v.heartRate) vParts.push(`Mach: ${v.heartRate} l/p`);
    if (v.temperatureC) vParts.push(`Nhiet do: ${v.temperatureC} C`);
    if (v.spo2) vParts.push(`SpO2: ${v.spo2}%`);
    if (vParts.length > 0) {
      drawWrapped('Sinh hieu', vParts.join(' | '), { size: 9, maxChars: 92, lineHeight: 13 });
    }
  }

  y -= 6;
  drawLine(y, 0.7);
  y -= 16;

  // Medication list
  drawText('CHI DINH THUOC DIEU TRI', { size: 11, bold: true });
  y -= 16;

  if (medicines.length === 0) {
    drawText('Khong ke thuoc (kham tu van).', { size: 10 });
    y -= 16;
  } else {
    medicines.forEach((med, idx) => {
      ensureSpace(58);
      const headerParts = [`${idx + 1}. ${med.medicineName || 'Thuoc'}`];
      if (med.strength) headerParts.push(`(${med.strength})`);
      if (med.dosageForm) headerParts.push(`- ${med.dosageForm}`);
      if (med.quantity) headerParts.push(`| SL: ${med.quantity}`);
      drawWrapped('', headerParts.join(' '), { size: 10, maxChars: 88, lineHeight: 14, boldPrefix: true });

      const detailParts = [];
      if (med.activeIngredient) detailParts.push(`Hoat chat: ${med.activeIngredient}`);
      if (med.route) detailParts.push(`Duong dung: ${med.route}`);
      if (detailParts.length > 0) {
        drawWrapped('', `   ${detailParts.join(' | ')}`, { size: 9, maxChars: 92, lineHeight: 13 });
      }

      const usageParts = [];
      if (med.dose) usageParts.push(`Lieu moi lan: ${med.dose}`);
      else if (med.dosage) usageParts.push(`Lieu dung: ${med.dosage}`);
      if (med.frequency) usageParts.push(`Tan suat: ${med.frequency}`);
      if (med.durationDays) usageParts.push(`Thoi gian: ${med.durationDays} ngay`);
      else if (med.duration) usageParts.push(`Thoi gian: ${med.duration}`);
      if (usageParts.length > 0) {
        drawWrapped('', `   ${usageParts.join(' | ')}`, { size: 9, maxChars: 92, lineHeight: 13 });
      }

      if (med.instructions) {
        drawWrapped('', `   Huong dan: ${med.instructions}`, { size: 9, maxChars: 92, lineHeight: 13 });
      }
      if (med.allergyWarningAcknowledged && med.allergyOverrideReason) {
        drawWrapped('', `   [Luu y BS: Da danh gia lam sang - ${med.allergyOverrideReason}]`, { size: 8, maxChars: 96, lineHeight: 12 });
      }
      y -= 5;
    });
  }

  // Follow-up & Advice
  ensureSpace(80);
  drawLine(y, 0.5);
  y -= 14;
  if (emr?.treatmentPlan) {
    drawWrapped('Loi dan & Huong xu tri', emr.treatmentPlan, { size: 9.5, maxChars: 90, lineHeight: 13, boldPrefix: true });
  }
  if (emr?.followUpDate) {
    drawWrapped(
      'Ngay tai kham',
      `${formatDateVi(emr.followUpDate)}${emr.followUpInstructions ? ` - ${emr.followUpInstructions}` : ''}`,
      { size: 9.5, maxChars: 90, lineHeight: 13, boldPrefix: true },
    );
  }
  drawWrapped(
    'Luu y',
    'Kham lai ngay khi co dau hieu bat thuong. Don thuoc co gia tri theo quy dinh Thong tu 52/2017/TT-BYT.',
    { size: 8.5, maxChars: 98, lineHeight: 12 },
  );

  // Doctor Signature Block
  ensureSpace(95);
  y -= 14;
  const sigX = 330;
  drawText(`Ngay ke don: ${formatDateVi(data.prescribedAt || data.appointmentDate)}`, { x: sigX, size: 9.5 });
  y -= 14;
  drawText('BAC SI KHAM / KE DON', { x: sigX, size: 10, bold: true });
  y -= 12;
  drawText('(Ky va ghi ro ho ten)', { x: sigX + 6, size: 8.5 });
  y -= 36;
  const doctorDisplay = [doctor.degree, doctor.fullName || 'Bac si'].filter(Boolean).join(' ');
  drawText(doctorDisplay, { x: sigX, size: 10, bold: true });
  y -= 13;
  drawText(`So CCHN: ${doctor.practiceLicenseNo || 'Chua cap nhat'}`, { x: sigX, size: 9 });

  if (cmds.length > 0) pages.push(cmds.join('\n'));

  // Assemble valid PDF 1.4 binary with accurate xref offsets
  const objects = [];
  const addObj = (content) => {
    objects.push(content);
    return objects.length; // 1-based object number
  };

  const catalogObjId = addObj(''); // placeholder #1
  const pagesObjId = addObj(''); // placeholder #2
  const fontRegId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const fontBoldId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');

  const pageIds = [];
  for (const pageStream of pages) {
    const streamLen = Buffer.byteLength(pageStream, 'latin1');
    const contentId = addObj(`<< /Length ${streamLen} >>\nstream\n${pageStream}\nendstream`);
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesObjId} 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 ${fontRegId} 0 R /F2 ${fontBoldId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    pageIds.push(pageId);
  }

  objects[catalogObjId - 1] = `<< /Type /Catalog /Pages ${pagesObjId} 0 R >>`;
  objects[pagesObjId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  const chunks = [];
  const offsets = [0]; // entry 0 is free object
  let bytePos = 0;

  const pushStr = (s) => {
    const buf = Buffer.from(s, 'latin1');
    chunks.push(buf);
    bytePos += buf.length;
  };

  pushStr('%PDF-1.4\n');
  for (let i = 0; i < objects.length; i += 1) {
    offsets.push(bytePos);
    pushStr(`${i + 1} 0 obj\n${objects[i]}\nendobj\n`);
  }

  const xrefOffset = bytePos;
  pushStr(`xref\n0 ${objects.length + 1}\n`);
  pushStr('0000000000 65535 f \n');
  for (let i = 1; i <= objects.length; i += 1) {
    pushStr(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(
    `trailer\n<< /Size ${objects.length + 1} /Root ${catalogObjId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
  );

  return Buffer.concat(chunks);
};

module.exports = {
  buildPrescriptionPdfBuffer,
  foldVietnamese,
};

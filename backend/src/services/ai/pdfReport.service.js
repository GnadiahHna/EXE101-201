const fs = require('fs');
const crypto = require('crypto');
const PDFDocument = require('pdfkit');
const {
  Appointment,
  Prescription,
  PatientProfile,
  User,
  Specialty,
  PdfReportToken,
} = require('../../models');
const { ROLES, APPOINTMENT_STATUSES, AUDIT_ACTIONS } = require('../../constants/enums');
const { configService } = require('../../config/config.service');
const { clock } = require('../clock.service');
const auditService = require('../audit.service');
const ApiError = require('../../utils/ApiError');

const FONT_CANDIDATES_REGULAR = [
  'C:/Windows/Fonts/arial.ttf',
  'C:/Windows/Fonts/tahoma.ttf',
  'C:/Windows/Fonts/segoeui.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf',
  '/usr/share/fonts/TTF/DejaVuSans.ttf',
];

const FONT_CANDIDATES_BOLD = [
  'C:/Windows/Fonts/arialbd.ttf',
  'C:/Windows/Fonts/tahomabd.ttf',
  'C:/Windows/Fonts/segoeuib.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf',
  '/usr/share/fonts/TTF/DejaVuSans-Bold.ttf',
];

function findExistingFile(candidates) {
  for (const candidate of candidates) {
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function stripVietnameseDiacritics(str) {
  if (!str) return '';
  return String(str)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

function signRawToken(rawToken) {
  return crypto
    .createHmac('sha256', configService.pdfTokenSecret)
    .update(rawToken)
    .digest('base64url');
}

function verifySignedToken(signedToken) {
  if (!signedToken || typeof signedToken !== 'string') return false;
  const parts = signedToken.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
  const expectedSig = signRawToken(parts[0]);
  const a = Buffer.from(parts[1]);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function hashToken(signedToken) {
  return crypto.createHash('sha256').update(String(signedToken)).digest('hex');
}

function isValidIsoDate(val) {
  return typeof val === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(val.trim());
}

async function buildCompletedVisitFilter({ numUserId, profileId = null, fromDate = null, toDate = null }) {
  const ownedProfiles = await PatientProfile.find({
    ownerId: numUserId,
  })
    .select('id fullName')
    .lean();

  const ownedProfileIds = ownedProfiles.map((p) => p.id).filter(Boolean);
  let targetProfileName = null;

  if (profileId !== null && profileId !== undefined && String(profileId).trim() !== '') {
    const numProfileId = Number(profileId);
    const matched = ownedProfiles.find((p) => p.id === numProfileId);
    if (!matched) {
      throw new ApiError(404, 'Không tìm thấy hồ sơ bệnh nhân thuộc tài khoản của bạn', 'PROFILE_NOT_FOUND');
    }
    targetProfileName = matched.fullName;
  }

  const ownershipConditions = [{ patientId: numUserId }];
  if (ownedProfileIds.length > 0) {
    ownershipConditions.push({ 'patients.id': { $in: ownedProfileIds } });
  }

  const filter = {
    status: APPOINTMENT_STATUSES.COMPLETED,
    $or: ownershipConditions,
  };

  if (profileId !== null && profileId !== undefined && String(profileId).trim() !== '') {
    filter['patients.id'] = Number(profileId);
  }

  if (isValidIsoDate(fromDate) || isValidIsoDate(toDate)) {
    filter.appointmentDate = {};
    if (isValidIsoDate(fromDate)) {
      filter.appointmentDate.$gte = fromDate.trim();
    }
    if (isValidIsoDate(toDate)) {
      filter.appointmentDate.$lte = toDate.trim();
    }
  }

  return { filter, targetProfileName };
}

/**
 * Step 1-3 (Zero-AI Data): Issue a 5-minute single-use signed token for medical history PDF export.
 * Never returns diagnoses, symptoms, or prescription contents to the LLM.
 */
async function issueMedicalPdfReportToken({ user, profileId = null, fromDate = null, toDate = null }) {
  if (!user || user.userType !== ROLES.PATIENT) {
    throw new ApiError(403, 'Chỉ bệnh nhân mới có quyền xuất báo cáo lịch sử khám', 'FORBIDDEN_ROLE');
  }

  const numUserId = Number(user.id);
  if (!Number.isSafeInteger(numUserId) || numUserId <= 0) {
    throw new ApiError(401, 'Định danh người dùng không hợp lệ', 'INVALID_USER_ID');
  }

  const cleanFrom = isValidIsoDate(fromDate) ? fromDate.trim() : null;
  const cleanTo = isValidIsoDate(toDate) ? toDate.trim() : null;
  const cleanProfileId =
    profileId !== null && profileId !== undefined && Number.isSafeInteger(Number(profileId)) && Number(profileId) > 0
      ? Number(profileId)
      : null;

  const { filter, targetProfileName } = await buildCompletedVisitFilter({
    numUserId,
    profileId: cleanProfileId,
    fromDate: cleanFrom,
    toDate: cleanTo,
  });

  const visitCount = await Appointment.countDocuments(filter);
  const now = clock.now();
  const ttlSeconds = configService.pdfTokenTtlSeconds || 300;
  const expiresAt = new Date(now.getTime() + ttlSeconds * 1000);

  const rawToken = `rpt_${crypto.randomBytes(24).toString('base64url')}`;
  const sig = signRawToken(rawToken);
  const downloadToken = `${rawToken}.${sig}`;
  const tokenHash = hashToken(downloadToken);

  await PdfReportToken.create({
    tokenHash,
    userId: numUserId,
    profileId: cleanProfileId,
    fromDate: cleanFrom,
    toDate: cleanTo,
    visitCount,
    expiresAt,
    consumedAt: null,
  });

  return {
    status: 'SUCCESS',
    visitCount,
    profileId: cleanProfileId,
    profileName: targetProfileName,
    fromDate: cleanFrom,
    toDate: cleanTo,
    downloadToken,
    expiresAt: expiresAt.toISOString(),
    ttlSeconds,
  };
}

/**
 * Step 4: Verify JWT ownership + consume single-use token atomically + render PDF buffer via PDFKit.
 */
async function consumeAndBuildMedicalPdfBuffer({ token, user, req = null }) {
  if (!user || user.userType !== ROLES.PATIENT) {
    throw new ApiError(403, 'Chỉ bệnh nhân mới có quyền tải báo cáo y tế cá nhân', 'FORBIDDEN_ROLE');
  }

  const numUserId = Number(user.id);
  if (!Number.isSafeInteger(numUserId) || numUserId <= 0) {
    throw new ApiError(401, 'Định danh người dùng không hợp lệ', 'INVALID_USER_ID');
  }

  if (!verifySignedToken(token)) {
    throw new ApiError(404, 'Liên kết tải báo cáo không hợp lệ hoặc đã hết hạn', 'REPORT_TOKEN_INVALID');
  }

  const now = clock.now();
  const tokenHash = hashToken(token);

  const tokenDoc = await PdfReportToken.findOneAndUpdate(
    {
      tokenHash,
      userId: numUserId,
      consumedAt: null,
      expiresAt: { $gt: now },
    },
    {
      $set: { consumedAt: now },
    },
    {
      returnDocument: 'after',
    },
  ).lean();

  if (!tokenDoc) {
    throw new ApiError(
      404,
      'Liên kết tải báo cáo không tồn tại, đã được sử dụng hoặc đã quá hạn 5 phút',
      'REPORT_TOKEN_EXPIRED_OR_USED',
    );
  }

  const { filter, targetProfileName } = await buildCompletedVisitFilter({
    numUserId,
    profileId: tokenDoc.profileId,
    fromDate: tokenDoc.fromDate,
    toDate: tokenDoc.toDate,
  });

  const visits = await Appointment.find(filter)
    .sort({ appointmentDate: -1, appointmentTime: -1, id: -1 })
    .lean();

  const appointments = visits.map((visit) => visitForReport(visit, tokenDoc.profileId));
  const doctorIds = [...new Set(appointments.map((a) => a.doctorId).filter(Boolean))];
  const specialtyIds = [...new Set(appointments.map((a) => a.specialtyId).filter(Boolean))];
  const appointmentIds = appointments.filter((a) => !a.groupDetailsHidden).map((a) => a.id).filter(Boolean);

  const [doctors, specialties, allPrescriptions] = await Promise.all([
    doctorIds.length
      ? User.find({ id: { $in: doctorIds } }).select('id fullName degree').lean()
      : [],
    specialtyIds.length
      ? Specialty.find({ id: { $in: specialtyIds } }).select('id name').lean()
      : [],
    appointmentIds.length
      ? Prescription.find({ appointmentId: { $in: appointmentIds } })
          .sort({ version: -1, id: 1 })
          .lean()
      : [],
  ]);

  const doctorMap = new Map(
    doctors.map((d) => [d.id, d.degree ? `${d.degree} ${d.fullName}` : d.fullName]),
  );
  const specialtyMap = new Map(specialties.map((s) => [s.id, s.name]));

  // Keep only latest prescription version per appointment
  const prescriptionsByAppt = new Map();
  for (const p of allPrescriptions) {
    const list = prescriptionsByAppt.get(p.appointmentId) || [];
    list.push(p);
    prescriptionsByAppt.set(p.appointmentId, list);
  }
  for (const [apptId, list] of prescriptionsByAppt.entries()) {
    const latestVersion = list[0]?.version || 1;
    prescriptionsByAppt.set(
      apptId,
      list.filter((item) => (item.version || 1) === latestVersion),
    );
  }

  // Audit log WITHOUT logging medical content
  await auditService
    .log({
      actor: {
        userId: numUserId,
        role: ROLES.PATIENT,
        email: user.email,
      },
      action: AUDIT_ACTIONS.VIEW_PRESCRIPTION,
      resource: {
        type: 'MedicalReportPdf',
        id: String(tokenDoc.id || tokenDoc._id),
      },
      reason: `Bệnh nhân #${numUserId} tải báo cáo PDF lịch sử khám (${appointments.length} lần khám)`,
      changes: {
        visitCount: appointments.length,
        profileId: tokenDoc.profileId,
        fromDate: tokenDoc.fromDate,
        toDate: tokenDoc.toDate,
      },
      req,
    })
    .catch(() => {});

  const buffer = await renderPdfBuffer({
    user,
    targetProfileName,
    fromDate: tokenDoc.fromDate,
    toDate: tokenDoc.toDate,
    appointments,
    doctorMap,
    specialtyMap,
    prescriptionsByAppt,
    generatedAt: now,
  });

  const dateStamp = now.toISOString().slice(0, 10);
  const filename = `lich-su-kham-${numUserId}-${dateStamp}.pdf`;

  return {
    buffer,
    filename,
    visitCount: appointments.length,
  };
}

function renderPdfBuffer({
  user,
  targetProfileName,
  fromDate,
  toDate,
  appointments,
  doctorMap,
  specialtyMap,
  prescriptionsByAppt,
  generatedAt,
}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48 });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const regularFontPath = findExistingFile(FONT_CANDIDATES_REGULAR);
    const boldFontPath = findExistingFile(FONT_CANDIDATES_BOLD) || regularFontPath;
    const hasUnicodeFont = Boolean(regularFontPath);

    const fontRegular = hasUnicodeFont ? 'ClinicRegular' : 'Helvetica';
    const fontBold = hasUnicodeFont ? 'ClinicBold' : 'Helvetica-Bold';
    if (hasUnicodeFont) {
      doc.registerFont('ClinicRegular', regularFontPath);
      doc.registerFont('ClinicBold', boldFontPath);
    }

    const txt = (val) => (hasUnicodeFont ? String(val ?? '') : stripVietnameseDiacritics(val ?? ''));

    // Header
    doc.font(fontBold).fontSize(16).fillColor('#0d6efd').text(txt(configService.clinicName));
    doc
      .font(fontRegular)
      .fontSize(9)
      .fillColor('#555555')
      .text(txt(`Địa chỉ: ${configService.clinicAddress} | Hotline: ${configService.clinicHotline}`));

    doc.moveDown(0.8);
    doc
      .font(fontBold)
      .fontSize(14)
      .fillColor('#111111')
      .text(txt('BÁO CÁO TỔNG HỢP LỊCH SỬ KHÁM BỆNH & ĐƠN THUỐC'), { align: 'center' });
    doc.moveDown(0.6);

    // Patient metadata box
    doc
      .font(fontRegular)
      .fontSize(10)
      .fillColor('#222222')
      .text(txt(`Chủ tài khoản: ${user.fullName || '—'} (${user.email || '—'})`))
      .text(txt(`Hồ sơ lọc: ${targetProfileName || 'Tất cả hồ sơ thuộc tài khoản'}`))
      .text(
        txt(
          `Khoảng thời gian: ${fromDate || 'Từ đầu'} đến ${toDate || 'Hiện tại'} | Tổng số lần khám hoàn tất: ${appointments.length}`,
        ),
      )
      .text(txt(`Ngày xuất báo cáo: ${generatedAt.toLocaleString('vi-VN')}`));

    doc.moveDown(0.8);
    doc.moveTo(48, doc.y).lineTo(547, doc.y).strokeColor('#cccccc').stroke();
    doc.moveDown(0.8);

    if (appointments.length === 0) {
      doc
        .font(fontRegular)
        .fontSize(11)
        .fillColor('#666666')
        .text(txt('Không có lịch sử khám bệnh hoàn tất nào trong khoảng thời gian đã chọn.'));
    } else {
      appointments.forEach((appt, idx) => {
        if (doc.y > 700) {
          doc.addPage();
        }

        const doctorName = doctorMap.get(appt.doctorId) || `Bác sĩ #${appt.doctorId}`;
        const specName = specialtyMap.get(appt.specialtyId) || `Chuyên khoa #${appt.specialtyId}`;
        const patientNames = Array.isArray(appt.patients) && appt.patients.length > 0
          ? appt.patients.map((p) => p.fullName).filter(Boolean).join(', ')
          : user.fullName;

        doc
          .font(fontBold)
          .fontSize(11)
          .fillColor('#0b5ed7')
          .text(
            txt(
              `${idx + 1}. Mã lịch: ${appt.appointmentNo} — Ngày khám: ${appt.appointmentDate} (${appt.appointmentTime})`,
            ),
          );

        doc
          .font(fontRegular)
          .fontSize(10)
          .fillColor('#222222')
          .text(txt(`   • Người khám: ${patientNames} | Hình thức: ${appt.type || 'OFFLINE'}`))
          .text(txt(`   • Chuyên khoa: ${specName} | Bác sĩ: ${doctorName}`));

        if (appt.reason || appt.intake?.symptoms) {
          doc.text(txt(`   • Lý do / Triệu chứng ghi nhận: ${appt.reason || appt.intake?.symptoms}`));
        }

        const meds = prescriptionsByAppt.get(appt.id) || [];
        if (appt.groupDetailsHidden) {
          doc.font(fontRegular).fillColor('#666666').text(txt('   • Lịch nhóm. Đơn thuốc và thông tin chung chưa được tách theo hồ sơ.'));
        } else if (meds.length > 0) {
          doc.font(fontBold).text(txt(`   • Đơn thuốc (${meds.length} mục):`));
          doc.font(fontRegular);
          for (const m of meds) {
            const detailParts = [
              m.dosage || m.dose,
              m.frequency,
              m.duration || (m.durationDays ? `${m.durationDays} ngày` : null),
              m.instructions,
            ].filter(Boolean);
            doc.text(
              txt(`      - ${m.medicineName}${detailParts.length ? `: ${detailParts.join(' | ')}` : ''}`),
            );
          }
        } else {
          doc.font(fontRegular).fillColor('#666666').text(txt('   • Đơn thuốc: Chưa có đơn thuốc đính kèm.'));
        }

        doc.moveDown(0.7);
      });
    }

    doc.moveDown(0.5);
    doc
      .font(fontRegular)
      .fontSize(8)
      .fillColor('#777777')
      .text(
        txt(
          'Tài liệu được trích xuất trực tiếp từ hệ thống cơ sở dữ liệu phòng khám (Zero-AI Data), không đi qua mô hình ngôn ngữ bên thứ ba.',
        ),
        { align: 'center' },
      );

    doc.end();
  });
}

// Group-level intake, reason and prescriptions have no reliable profile attribution.
function visitForReport(visit, profileId) {
  if (!profileId || visit.patients?.length === 1) return visit;
  const patients = (visit.patients || []).filter((p) => p.id === Number(profileId));
  return { ...visit, patients, reason: null, intake: patients[0]?.intake, groupDetailsHidden: true };
}

module.exports = {
  visitForReport,
  issueMedicalPdfReportToken,
  consumeAndBuildMedicalPdfBuffer,
  verifySignedToken,
};

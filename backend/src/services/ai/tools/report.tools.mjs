import { createRequire } from 'node:module';
import { tool } from '@langchain/core/tools';

const require = createRequire(import.meta.url);
const z = require('zod');
const ApiError = require('../../../utils/ApiError');
const { ROLES } = require('../../../constants/enums');
const { issueMedicalPdfReportToken } = require('../pdfReport.service');

function pushUiCard(config, card) {
  if (Array.isArray(config?.configurable?.uiCollector)) {
    config.configurable.uiCollector.push(card);
  }
}

export const exportMedicalPdfTool = tool(
  async ({ profileId, fromDate, toDate }, config) => {
    const user = config?.configurable?.user;
    if (!user || !user.id) {
      pushUiCard(config, {
        type: 'REQUIRE_LOGIN',
        message: 'Vui lòng đăng nhập tài khoản bệnh nhân để xuất báo cáo PDF lịch sử khám.',
      });
      return JSON.stringify({
        ok: false,
        code: 'REQUIRE_LOGIN',
        requiresLogin: true,
        message: 'Người dùng chưa đăng nhập. Hãy mời người dùng đăng nhập để xuất báo cáo PDF.',
      });
    }

    if (user.userType !== ROLES.PATIENT) {
      return JSON.stringify({
        ok: false,
        code: 'FORBIDDEN_ROLE',
        message: 'Chỉ tài khoản Bệnh nhân mới có thể xuất báo cáo lịch sử khám cá nhân.',
      });
    }

    try {
      const issued = await issueMedicalPdfReportToken({
        user,
        profileId: profileId ?? null,
        fromDate: fromDate ?? null,
        toDate: toDate ?? null,
      });

      pushUiCard(config, {
        type: 'PDF_REPORT_CARD',
        visitCount: issued.visitCount,
        profileId: issued.profileId,
        profileName: issued.profileName,
        fromDate: issued.fromDate,
        toDate: issued.toDate,
        downloadToken: issued.downloadToken,
        downloadUrl: `/api/ai-agent/reports/${encodeURIComponent(issued.downloadToken)}`,
        expiresAt: issued.expiresAt,
        ttlSeconds: issued.ttlSeconds,
      });

      // The download token belongs only in the UI card. The model only needs report metadata.
      return JSON.stringify({
        status: issued.status,
        visitCount: issued.visitCount,
        profileName: issued.profileName || 'Tất cả hồ sơ',
        fromDate: issued.fromDate,
        toDate: issued.toDate,
        expiresInMinutes: Math.round((issued.ttlSeconds || 300) / 60),
      });
    } catch (err) {
      if (!(err instanceof ApiError) || err.statusCode >= 500) throw err;
      return JSON.stringify({
        status: 'ERROR',
        code: err.code || 'EXPORT_PDF_FAILED',
        message: err.message || 'Không thể tạo liên kết xuất báo cáo PDF',
      });
    }
  },
  {
    name: 'export_medical_pdf',
    description:
      'Tạo liên kết tải xuống báo cáo PDF tổng hợp lịch sử khám bệnh & đơn thuốc bảo mật (Zero-AI Data, hiệu lực 5 phút, dùng 1 lần). Có thể lọc theo profileId và khoảng ngày fromDate, toDate (YYYY-MM-DD).',
    schema: z.object({
      profileId: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe('ID hồ sơ bệnh nhân cần lọc (để trống nếu xuất toàn bộ hồ sơ của tài khoản)'),
      fromDate: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional()
        .describe('Từ ngày YYYY-MM-DD'),
      toDate: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional()
        .describe('Đến ngày YYYY-MM-DD'),
    }),
  },
);

export const reportTools = [exportMedicalPdfTool];

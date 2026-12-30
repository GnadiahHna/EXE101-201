const mongoose = require('mongoose');
const baseSchemaPlugin = require('./plugins/baseSchema.plugin');

const pdfReportTokenSchema = new mongoose.Schema(
  {
    tokenHash: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    userId: {
      type: Number,
      required: true,
      index: true,
    },
    profileId: {
      type: Number,
      default: null,
    },
    fromDate: {
      type: String,
      default: null,
    },
    toDate: {
      type: String,
      default: null,
    },
    visitCount: {
      type: Number,
      default: 0,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    consumedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  },
);

// MongoDB TTL index: auto-clean expired report tokens after expiry
pdfReportTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

pdfReportTokenSchema.plugin(baseSchemaPlugin, {
  sequenceName: 'pdf_report_tokens',
});

const PdfReportToken = mongoose.model(
  'PdfReportToken',
  pdfReportTokenSchema,
  'pdf_report_tokens',
);

module.exports = PdfReportToken;

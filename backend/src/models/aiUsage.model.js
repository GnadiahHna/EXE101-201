const mongoose = require('mongoose');

const aiUsageSchema = new mongoose.Schema(
  {
    key: {
      type: String, // format: "purpose:YYYY-MM-DD" (app) or "<namespace>:<purpose>:YYYY-MM-DD"
      required: true,
      unique: true,
      index: true,
    },
    namespace: {
      type: String, // 'app' | 'eval' | ...
      default: 'app',
      index: true,
    },
    purpose: {
      type: String, // 'triage' | 'receptionist' | 'intake_summary' | 'embedding' (or prefixed with '<namespace>:')
      required: true,
    },
    date: {
      type: String, // 'YYYY-MM-DD'
      required: true,
    },
    count: {
      type: Number,
      default: 0,
    },
    totalTokens: {
      type: Number,
      default: 0,
    },
    budgetRejectedCount: {
      type: Number,
      default: 0,
    },
    googleQuotaDailyCount: {
      type: Number,
      default: 0,
    },
    googleQuotaRpmCount: {
      type: Number,
      default: 0,
    },
    lastFailureSource: {
      type: String,
      default: null,
    },
    lastFailureAt: {
      type: Date,
      default: null,
    },
    lastRetryAfterText: {
      type: String,
      default: null,
    },
  },
  {
    timestamps: true,
  },
);

const AiUsage = mongoose.model('AiUsage', aiUsageSchema, 'ai_usage');

module.exports = AiUsage;


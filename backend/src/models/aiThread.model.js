const mongoose = require('mongoose');
const baseSchemaPlugin = require('./plugins/baseSchema.plugin');

const aiThreadTurnSchema = new mongoose.Schema(
  {
    turnId: { type: String, required: true },
    role: { type: String, enum: ['user', 'assistant'], required: true },
    text: { type: String, default: '' },
    uiPayload: { type: mongoose.Schema.Types.Mixed, default: null },
    urgency: { type: String, enum: ['normal', 'emergency'], default: 'normal' },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: false },
);

const aiThreadSchema = new mongoose.Schema(
  {
    threadId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      index: true,
    },
    userId: {
      type: Number,
      default: null,
      index: true,
    },
    title: {
      type: String,
      default: 'Cuộc trò chuyện mới',
      trim: true,
      maxlength: 200,
    },
    lastMessagePreview: {
      type: String,
      default: '',
      trim: true,
      maxlength: 300,
    },
    messageCount: {
      type: Number,
      default: 0,
    },
    hasPendingInterrupt: {
      type: Boolean,
      default: false,
    },
    pendingInterrupt: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    turns: {
      type: [aiThreadTurnSchema],
      default: [],
    },
    tokenUsage: {
      inputTokens: { type: Number, default: 0 },
      outputTokens: { type: Number, default: 0 },
      cachedInputTokens: { type: Number, default: 0 },
    },
    isArchived: {
      type: Boolean,
      default: false,
      index: true,
    },
  },
  {
    timestamps: true,
  },
);

aiThreadSchema.index({ userId: 1, isArchived: 1, updatedAt: -1 });

aiThreadSchema.plugin(baseSchemaPlugin, {
  sequenceName: 'ai_threads',
});

const AiThread = mongoose.model('AiThread', aiThreadSchema, 'ai_threads');

module.exports = AiThread;

const mongoose = require('mongoose');
const baseSchemaPlugin = require('./plugins/baseSchema.plugin');

const unansweredQuestionSchema = new mongoose.Schema(
  {
    normalizedQuestion: {
      type: String,
      required: true,
      trim: true,
    },
    questionHash: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    sampleQuestion: {
      type: String,
      required: true,
      trim: true,
    },
    count: {
      type: Number,
      default: 1,
      min: 1,
    },
    status: {
      type: String,
      enum: ['OPEN', 'RESOLVED', 'IGNORED'],
      default: 'OPEN',
      index: true,
    },
    linkedKnowledgeId: {
      type: Number,
      default: null,
    },
    lastAskedAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    timestamps: true,
  },
);

unansweredQuestionSchema.index({ status: 1, count: -1, lastAskedAt: -1 });

unansweredQuestionSchema.plugin(baseSchemaPlugin, {
  sequenceName: 'unanswered_questions',
});

const UnansweredQuestion = mongoose.model(
  'UnansweredQuestion',
  unansweredQuestionSchema,
  'unanswered_questions',
);

module.exports = UnansweredQuestion;

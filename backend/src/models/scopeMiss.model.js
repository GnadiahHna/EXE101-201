const mongoose = require('mongoose');

const scopeMissSchema = new mongoose.Schema(
  {
    questionHash: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    redactedText: {
      type: String,
      required: true,
      maxlength: 500,
    },
    layer: {
      type: String,
      enum: [
        'LAYER1_HARD',
        'LAYER1_ESCALATED',
        'LAYER2_LLM',
        'LAYER2_VETO',
        'LAYER2_CLARIFY',
        'LLM_FIRST_ORCHESTRATOR',
        'FALLBACK_RULE',
        'FALLBACK',
      ],
      required: true,
    },
    scope: {
      type: String,
      enum: ['OFF_TOPIC', 'UNCLEAR'],
      default: 'OFF_TOPIC',
    },
    intent: {
      type: String,
      default: 'guardrail_rejection',
    },
    confidence: {
      type: Number,
      default: null,
    },
    messageLength: {
      type: Number,
      default: 0,
    },
    featureAiReceptionist: {
      type: Boolean,
      default: false,
    },
    count: {
      type: Number,
      default: 1,
    },
    reviewedStatus: {
      type: String,
      enum: ['NEW', 'LABELED', 'IGNORED'],
      default: 'NEW',
      index: true,
    },
    suggestedLabel: {
      type: new mongoose.Schema(
        {
          scope: { type: String },
          intent: { type: String },
        },
        { _id: false },
      ),
      default: null,
    },
    lastSeenAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    collection: 'scope_misses',
    timestamps: true,
  },
);

module.exports = mongoose.model('ScopeMiss', scopeMissSchema);

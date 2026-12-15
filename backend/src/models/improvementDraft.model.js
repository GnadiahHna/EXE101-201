const mongoose = require('mongoose');
const baseSchemaPlugin = require('./plugins/baseSchema.plugin');

const sourceRefSchema = new mongoose.Schema(
  {
    sourceType: {
      type: String,
      enum: ['SCOPE_MISS', 'CLARIFY', 'KB_MISS'],
      required: true,
    },
    refId: {
      type: String,
      required: true,
    },
    text: {
      type: String,
      required: true,
      maxlength: 300,
    },
  },
  { _id: false },
);

const improvementDraftSchema = new mongoose.Schema(
  {
    clusterKey: {
      type: String,
      required: true,
      index: true,
    },
    sourceTypes: {
      type: [String],
      default: [],
    },
    sourceRefs: {
      type: [sourceRefSchema],
      default: [],
    },
    sampleTexts: {
      type: [String],
      default: [],
    },
    totalOccurrences: {
      type: Number,
      default: 1,
    },
    similarityMethod: {
      type: String,
      enum: ['embedding', 'token_jaccard'],
      default: 'token_jaccard',
    },
    targetType: {
      type: String,
      enum: ['SCOPE_EXAMPLE', 'KNOWLEDGE_ENTRY'],
      required: true,
    },
    draftLabel: {
      scope: {
        type: String,
        enum: ['IN_SCOPE', 'UNCLEAR', 'OFF_TOPIC'],
        default: 'IN_SCOPE',
      },
      intent: {
        type: String,
        default: null,
      },
    },
    draftKb: {
      title: { type: String, default: '' },
      answer: { type: String, default: '' },
      tags: { type: [String], default: [] },
      specialtyId: { type: Number, default: null },
    },
    aiGenerated: {
      type: Boolean,
      default: false,
    },
    draftTag: {
      type: String,
      default: 'Nháp AI',
    },
    status: {
      type: String,
      enum: ['PENDING_REVIEW', 'APPROVED', 'REJECTED'],
      default: 'PENDING_REVIEW',
      index: true,
    },
    generatedBy: {
      type: Number,
      default: null,
    },
    reviewedBy: {
      type: Number,
      default: null,
    },
    reviewedAt: {
      type: Date,
      default: null,
    },
    reviewNote: {
      type: String,
      default: '',
    },
    appliedTargetType: {
      type: String,
      enum: ['ScopeExampleCustom', 'KnowledgeEntry', null],
      default: null,
    },
    appliedTargetId: {
      type: Number,
      default: null,
    },
  },
  {
    collection: 'improvement_drafts',
    timestamps: true,
  },
);

improvementDraftSchema.plugin(baseSchemaPlugin, {
  sequenceName: 'improvement_drafts',
});

module.exports = mongoose.model('ImprovementDraft', improvementDraftSchema);

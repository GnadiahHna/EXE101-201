const mongoose = require('mongoose');
const baseSchemaPlugin = require('./plugins/baseSchema.plugin');
const { removeVietnameseTones } = require('../utils/chatText');

function buildKnowledgeSearchText({ title = '', answer = '', tags = [] }) {
  const joined = [title, ...(Array.isArray(tags) ? tags : []), answer]
    .filter(Boolean)
    .join(' ');
  return removeVietnameseTones(joined).replace(/\s+/g, ' ').trim();
}

const knowledgeEntrySchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: true,
      trim: true,
    },
    answer: {
      type: String,
      required: true,
      trim: true,
    },
    tags: {
      type: [String],
      default: [],
    },
    specialtyId: {
      type: Number,
      default: null,
      index: true,
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
    requiresApproval: {
      type: Boolean,
      default: false,
    },
    searchText: {
      type: String,
      default: '',
      index: true,
    },
    version: {
      type: Number,
      default: 1,
    },
    updatedBy: {
      type: Number,
      default: null,
    },
  },
  {
    timestamps: true,
  },
);

knowledgeEntrySchema.pre('validate', async function syncSearchText() {
  this.searchText = buildKnowledgeSearchText({
    title: this.title,
    answer: this.answer,
    tags: this.tags,
  });
});

knowledgeEntrySchema.index(
  {
    title: 'text',
    answer: 'text',
    searchText: 'text',
    tags: 'text',
  },
  {
    default_language: 'none',
    weights: {
      title: 5,
      tags: 4,
      searchText: 3,
      answer: 2,
    },
  },
);

knowledgeEntrySchema.plugin(baseSchemaPlugin, {
  sequenceName: 'knowledge_entries',
});

const KnowledgeEntry = mongoose.model('KnowledgeEntry', knowledgeEntrySchema, 'knowledge_entries');
KnowledgeEntry.buildKnowledgeSearchText = buildKnowledgeSearchText;

// Old installations may still contain the original video, payment and booking FAQs.
// Leave them visible to administrators for review, but stop serving their instructions.
KnowledgeEntry.patientFilter = () => ({
  isActive: true,
  requiresApproval: { $ne: true },
  answer: { $not: /lịch khám Online đã được xác nhận|đối với (?:lịch )?khám Online/i },
});

module.exports = KnowledgeEntry;

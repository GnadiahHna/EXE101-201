const mongoose = require('mongoose');

const scopeExampleCustomSchema = new mongoose.Schema(
  {
    id: {
      type: Number,
      required: true,
      unique: true,
      index: true,
    },
    text: {
      type: String,
      required: true,
      maxlength: 200,
      trim: true,
    },
    normalizedText: {
      type: String,
      required: true,
      index: true,
    },
    scope: {
      type: String,
      enum: ['IN_SCOPE', 'UNCLEAR', 'OFF_TOPIC'],
      required: true,
      index: true,
    },
    intent: {
      type: String,
      default: null,
    },
    sourceMissId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ScopeMiss',
      default: null,
    },
    createdBy: {
      type: Number,
      required: true,
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
  },
  {
    collection: 'scope_examples_custom',
    timestamps: true,
  },
);

scopeExampleCustomSchema.index({ isActive: 1, normalizedText: 1 });

module.exports = mongoose.model('ScopeExampleCustom', scopeExampleCustomSchema);

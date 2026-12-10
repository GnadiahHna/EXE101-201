const mongoose = require('mongoose');

const semanticEmbeddingSchema = new mongoose.Schema(
  {
    cacheKey: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    sourceType: {
      type: String,
      enum: ['scope_base', 'scope_custom', 'kb_title', 'query_cache'],
      required: true,
      index: true,
    },
    sourceId: {
      type: String,
      default: null,
    },
    textHash: {
      type: String,
      required: true,
      index: true,
    },
    contentHash: {
      type: String,
      required: true,
    },
    text: {
      type: String,
      required: true,
      maxlength: 500,
    },
    scope: {
      type: String,
      default: null,
    },
    intent: {
      type: String,
      default: null,
    },
    specialtyId: {
      type: Number,
      default: null,
    },
    modelVersion: {
      type: String,
      required: true,
      index: true,
    },
    vector: {
      type: [Number],
      required: true,
    },
    dimensions: {
      type: Number,
      default: 0,
    },
  },
  {
    collection: 'semantic_embeddings',
    timestamps: true,
  },
);

semanticEmbeddingSchema.index({ sourceType: 1, modelVersion: 1 });
semanticEmbeddingSchema.index({ textHash: 1, modelVersion: 1 });

module.exports = mongoose.model('SemanticEmbedding', semanticEmbeddingSchema);

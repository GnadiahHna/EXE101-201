const mongoose = require('mongoose');
const baseSchemaPlugin = require('./plugins/baseSchema.plugin');
const { HANDOFF_REASONS, HANDOFF_STATUSES, HANDOFF_URGENCIES } = require('../constants/enums');

const handoffMessageSchema = new mongoose.Schema(
  {
    role: { type: String, required: true },
    text: { type: String, required: true },
    timestamp: { type: Date, default: Date.now },
  },
  { _id: false },
);

const handoffTicketSchema = new mongoose.Schema(
  {
    code: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    patientId: {
      type: Number,
      default: null,
      index: true,
    },
    sessionId: {
      type: String,
      required: true,
      index: true,
    },
    reason: {
      type: String,
      enum: HANDOFF_REASONS,
      required: true,
      index: true,
    },
    urgency: {
      type: String,
      enum: HANDOFF_URGENCIES,
      default: 'routine',
      index: true,
    },
    summary: {
      type: String,
      required: true,
      trim: true,
    },
    lastMessages: {
      type: [handoffMessageSchema],
      default: [],
    },
    appointmentId: {
      type: Number,
      default: null,
    },
    contact: {
      phone: { type: String, default: null },
      name: { type: String, default: null },
      note: { type: String, default: null },
    },
    status: {
      type: String,
      enum: HANDOFF_STATUSES,
      default: 'NEW',
      index: true,
    },
    assignedTo: {
      type: Number,
      default: null,
      index: true,
    },
    resolutionNote: {
      type: String,
      default: null,
    },
    repliedToPatient: {
      type: Boolean,
      default: false,
    },
    ackedAt: {
      type: Date,
      default: null,
    },
    resolvedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  },
);

handoffTicketSchema.index({ status: 1, urgency: 1, createdAt: 1 });

handoffTicketSchema.plugin(baseSchemaPlugin, {
  sequenceName: 'handoff_tickets',
});

const HandoffTicket = mongoose.model('HandoffTicket', handoffTicketSchema, 'handoff_tickets');

module.exports = HandoffTicket;

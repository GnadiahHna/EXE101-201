const mongoose = require('mongoose');

const chatTurnSchema = new mongoose.Schema(
  {
    role: {
      type: String,
      enum: ['user', 'assistant'],
      required: true,
    },
    text: {
      type: String,
      required: true,
    },
    intent: {
      type: String,
      default: null,
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false },
);

const listedAppointmentSchema = new mongoose.Schema(
  {
    index: { type: Number, required: true },
    appointmentId: { type: Number, required: true },
    appointmentNo: { type: String, required: true },
    appointmentDate: { type: String, required: true },
    appointmentTime: { type: String, required: true },
    doctorId: { type: Number, required: true },
    doctorName: { type: String, default: '' },
    specialtyId: { type: Number, default: null },
    specialtyName: { type: String, default: '' },
    status: { type: String, required: true },
    type: { type: String, default: 'OFFLINE' },
    finalAmount: { type: Number, default: 0 },
    patientCount: { type: Number, default: 1 },
    rescheduleCount: { type: Number, default: 0 },
  },
  { _id: false },
);

const slotOptionSchema = new mongoose.Schema(
  {
    optionId: { type: String, required: true },
    shiftId: { type: Number, required: true },
    slotId: { type: Number, required: true },
    slotIds: { type: [Number], default: [] },
    date: { type: String, required: true },
    startTime: { type: String, required: true },
    endTime: { type: String, required: true },
    shiftType: { type: String, default: null },
    doctorId: { type: Number, required: true },
    doctorName: { type: String, default: '' },
    specialtyId: { type: Number, default: null },
    specialtyName: { type: String, default: '' },
    consultationFee: { type: Number, default: 0 },
  },
  { _id: false },
);

const pendingActionSchema = new mongoose.Schema(
  {
    pendingActionId: { type: String, required: true },
    type: {
      type: String,
      enum: ['RESCHEDULE', 'CANCEL'],
      required: true,
    },
    status: {
      type: String,
      enum: ['PENDING', 'PROCESSING', 'EXECUTED', 'EXPIRED', 'CANCELLED'],
      default: 'PENDING',
    },
    userId: { type: Number, required: true },
    appointmentId: { type: Number, required: true },
    appointmentNo: { type: String, default: '' },
    targetOptionId: { type: String, default: null },
    targetShiftId: { type: Number, default: null },
    targetSlotIds: { type: [Number], default: [] },
    reason: { type: String, default: '' },
    preview: { type: mongoose.Schema.Types.Mixed, default: {} },
    warnings: { type: [String], default: [] },
    idempotencyKey: { type: String, required: true },
    createdAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
    executedAt: { type: Date, default: null },
    resultSummary: { type: mongoose.Schema.Types.Mixed, default: null },
  },
  { _id: false },
);

const chatSessionSchema = new mongoose.Schema(
  {
    sessionId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    userId: {
      type: Number,
      default: null,
      index: true,
    },
    channel: {
      type: String,
      default: 'web',
    },
    turns: {
      type: [chatTurnSchema],
      default: [],
    },
    listedAppointments: {
      type: [listedAppointmentSchema],
      default: [],
    },
    slotOptions: {
      type: [slotOptionSchema],
      default: [],
    },
    pendingAction: {
      type: pendingActionSchema,
      default: null,
    },
    consecutiveKbMisses: {
      type: Number,
      default: 0,
    },
    handedOff: {
      type: Boolean,
      default: false,
      index: true,
    },
    handoffTicketCode: {
      type: String,
      default: null,
    },
    actionTaken: {
      type: Boolean,
      default: false,
    },
    lastIntent: {
      type: String,
      default: null,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
  },
  {
    timestamps: true,
  },
);

chatSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
chatSessionSchema.index({ 'pendingAction.pendingActionId': 1 }, { sparse: true });

const ChatSession = mongoose.model('ChatSession', chatSessionSchema, 'chat_sessions');

module.exports = ChatSession;

const mongoose = require('mongoose');
const baseSchemaPlugin = require('./plugins/baseSchema.plugin');
const { APPOINTMENT_STATUSES } = require('../constants/enums');

const appointmentPatientSnapshotSchema = new mongoose.Schema(
  {
    id: { type: Number, default: null },
    fullName: { type: String, required: true },
    gender: { type: String, default: 'Other' },
    phoneNumber: { type: String, default: null },
    dob: { type: String, default: null },
    relationship: { type: String, default: null },
    intake: {
      symptoms: { type: String, default: null },
      duration: { type: String, default: null },
      currentMedications: { type: String, default: null },
      allergies: { type: [String], default: [] },
      medicalHistory: { type: [String], default: [] },
      weightKg: { type: Number, default: null },
      heightCm: { type: Number, default: null },
      notes: { type: String, default: null },
    },
    checkedInAt: { type: Date, default: null },
    checkedInBy: { type: Number, default: null },
    checkInMethod: { type: String, enum: ['QR', 'MANUAL'], default: null },
    verificationType: { type: String, enum: ['PHONE_LAST4', 'ID_CARD', 'OTHER'], default: null },
  },
  { _id: false },
);

const appointmentSchema = new mongoose.Schema(
  {
    appointmentNo: {
      type: String,
      required: true,
      unique: true,
    },
    patientId: {
      type: Number,
      required: true,
      index: true,
    },
    doctorId: {
      type: Number,
      required: true,
      index: true,
    },
    specialtyId: {
      type: Number,
      required: true,
      index: true,
    },
    shiftId: {
      type: Number,
      required: true,
      index: true,
    },
    slotIds: {
      type: [Number],
      default: [],
    },
    appointmentDate: {
      type: String, // "YYYY-MM-DD"
      required: true,
      index: true,
    },
    appointmentTime: {
      type: String, // "HH:mm"
      required: true,
    },
    actualStartTime: {
      type: String,
      default: null,
    },
    actualEndTime: {
      type: String,
      default: null,
    },
    type: {
      type: String,
      enum: ['OFFLINE', 'ONLINE'],
      default: 'OFFLINE',
    },
    status: {
      type: String,
      enum: Object.values(APPOINTMENT_STATUSES),
      default: APPOINTMENT_STATUSES.PENDING_CONFIRMATION,
      index: true,
    },
    checkedIn: {
      type: Boolean,
      default: false,
    },
    checkedInAt: {
      type: Date,
      default: null,
    },
    checkedInBy: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
      index: true,
    },
    confirmedBy: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
      index: true,
    },
    confirmedAt: {
      type: Date,
      default: null,
    },
    reason: {
      type: String,
      default: null,
    },
    cancelReason: {
      type: String,
      default: null,
    },
    cancelledAt: {
      type: Date,
      default: null,
    },
    cancelledBy: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
      index: true,
    },
    refundRequired: {
      type: Boolean,
      default: false,
    },
    rescheduledFromId: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
      index: true,
    },
    rescheduledToId: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
      index: true,
    },
    rescheduleCount: {
      type: Number,
      default: 0,
    },
    lastActionSource: {
      type: String,
      default: null,
      index: true,
    },
    joinCode: {
      type: String,
      default: null,
    },
    meetingUrl: {
      type: String,
      default: null,
    },
    meeting: {
      url: { type: String, default: null },
      code: { type: String, default: null },
      createdAt: { type: Date, default: null },
    },
    paymentStatus: {
      type: String,
      default: null,
      index: true,
    },
    patients: {
      type: [appointmentPatientSnapshotSchema],
      default: [],
    },
    voucherId: {
      type: Number,
      default: null,
      index: true,
    },
    voucherCode: {
      type: String,
      default: null,
    },
    userVoucherId: {
      type: Number,
      default: null,
    },
    discountAmount: {
      type: Number,
      default: 0,
    },
    originalAmount: {
      type: Number,
      default: null,
    },
    finalAmount: {
      type: Number,
      default: null,
    },
    // --- Phase 6 Fields ---
    // Reminders tracking
    remindersSent: {
      type: [
        {
          type: { type: String, required: true }, // 'T-24H' | 'T-2H'
          sentAt: { type: Date, required: true },
          channel: { type: String, default: 'email' },
        },
      ],
      default: [],
    },
    // No-show risk scoring
    noShowRisk: {
      type: Number,
      default: 0,
      min: 0,
      max: 1,
    },
    noShowRiskFactors: {
      type: [String],
      default: [],
    },
    // Intake (tiền khám)
    intake: {
      symptoms: { type: String, default: null },
      duration: { type: String, default: null },
      currentMedications: { type: String, default: null },
      allergies: { type: [String], default: [] },
      medicalHistory: { type: [String], default: [] },
      unattributedAllergies: { type: [String], default: undefined },
      unattributedMedicalHistory: { type: [String], default: undefined },
      unattributedCurrentMedications: { type: String, default: undefined },
      weightKg: { type: Number, default: null },
      heightCm: { type: Number, default: null },
      notes: { type: String, default: null },
      submittedAt: { type: Date, default: null },
    },
    prescriptionVersions: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({}),
    },
    prescriptionSyncPending: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({}),
    },
    emrCommittedTokens: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({}),
    },
    emrSyncPending: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({}),
    },
    intakeSummary: {
      type: String,
      default: null,
    },
    intakeSummaryDoc: {
      narrative: { type: mongoose.Schema.Types.Mixed, default: null },
      bullets: { type: [String], default: [] },
      source: { type: String, enum: ['ai', 'rule'], default: 'rule' },
      inputHash: { type: String, default: null },
      promptVersion: { type: String, default: null },
      model: { type: String, default: null },
      generatedAt: { type: Date, default: null },
    },
  },
  {
    timestamps: true,
  },
);

// P0 & Operational Schedule Required Indexes
appointmentSchema.index({ appointmentDate: 1, appointmentTime: 1 });
appointmentSchema.index({ appointmentDate: 1, status: 1 });
appointmentSchema.index({ status: 1, createdAt: 1 });
appointmentSchema.index({ patientId: 1, appointmentDate: 1 });
appointmentSchema.index({ patientId: 1, status: 1, appointmentDate: 1 });
appointmentSchema.index({ doctorId: 1, appointmentDate: 1, status: 1 });
appointmentSchema.index({ shiftId: 1, slotIds: 1 });

appointmentSchema.plugin(baseSchemaPlugin, {
  sequenceName: 'appointments',
});

const Appointment = mongoose.model('Appointment', appointmentSchema, 'appointments');

module.exports = Appointment;


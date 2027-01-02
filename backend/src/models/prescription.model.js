const mongoose = require('mongoose');
const baseSchemaPlugin = require('./plugins/baseSchema.plugin');

const prescriptionSchema = new mongoose.Schema(
  {
    appointmentId: {
      type: Number,
      required: true,
      index: true,
    },
    patientProfileId: {
      type: Number,
      default: null,
      index: true,
    },
    patientIndex: {
      type: Number,
      default: 0,
      min: 0,
      max: 10,
    },
    patientName: {
      type: String,
      default: null,
      trim: true,
    },
    medicineName: {
      type: String,
      required: true,
      trim: true,
    },
    dosage: {
      type: String,
      default: null,
    },
    duration: {
      type: String,
      default: null,
    },
    instructions: {
      type: String,
      default: null,
    },
    // Structured medication details
    strength: {
      type: String,
      default: null,
      trim: true,
    },
    dosageForm: {
      type: String,
      default: null, // e.g., 'Viên nén', 'Siro', 'Gói'
      trim: true,
    },
    dose: {
      type: String,
      default: null, // e.g., '1 viên', '5ml'
      trim: true,
    },
    frequency: {
      type: String,
      default: null, // e.g., '2 lần/ngày (sáng, tối)'
      trim: true,
    },
    durationDays: {
      type: Number,
      default: null,
    },
    route: {
      type: String,
      default: 'Uống', // e.g., 'Uống', 'Bôi ngoài da', 'Tiêm'
      trim: true,
    },
    activeIngredient: {
      type: String,
      default: null,
      trim: true,
    },
    quantity: {
      type: String,
      default: null,
      trim: true,
    },
    allergyWarningAcknowledged: {
      type: Boolean,
      default: false,
    },
    allergyOverrideReason: {
      type: String,
      default: null,
      trim: true,
    },
    version: {
      type: Number,
      default: 1,
    },
    isLatest: {
      type: Boolean,
      default: true,
      index: true,
    },
    supersededAt: {
      type: Date,
      default: null,
    },
    isAmendment: {
      type: Boolean,
      default: false,
    },
    amendmentReason: {
      type: String,
      default: null,
      trim: true,
    },
    prescribedBy: {
      type: Number,
      default: null,
    },
    writeBatchId: {
      type: String,
      default: null,
      index: true,
    },
    isCommitted: {
      type: Boolean,
      default: true,
      index: true,
    },
    lineIndex: {
      type: Number,
      default: null,
    },
  },
  {
    timestamps: true,
  },
);

prescriptionSchema.index({ appointmentId: 1, patientIndex: 1, version: -1, id: 1 });
prescriptionSchema.index({ appointmentId: 1, isLatest: 1, patientIndex: 1 });
prescriptionSchema.index({ patientProfileId: 1, createdAt: -1 });
prescriptionSchema.index(
  { appointmentId: 1, patientIndex: 1, version: 1, lineIndex: 1 },
  { unique: true, partialFilterExpression: { isCommitted: true, lineIndex: { $type: 'number' } } },
);

prescriptionSchema.plugin(baseSchemaPlugin, {
  sequenceName: 'prescriptions',
});

const Prescription = mongoose.model('Prescription', prescriptionSchema, 'prescriptions');

module.exports = Prescription;


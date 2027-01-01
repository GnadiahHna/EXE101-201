const mongoose = require('mongoose');
const baseSchemaPlugin = require('./plugins/baseSchema.plugin');

const secondaryDiagnosisSchema = new mongoose.Schema(
  {
    icd10Code: { type: String, default: null, trim: true, uppercase: true, maxlength: 20 },
    icd10Name: { type: String, default: null, trim: true, maxlength: 255 },
    diagnosis: { type: String, default: null, trim: true, maxlength: 500 },
  },
  { _id: false },
);

const vitalsSchema = new mongoose.Schema(
  {
    bloodPressureSys: { type: Number, default: null },
    bloodPressureDia: { type: Number, default: null },
    heartRate: { type: Number, default: null },
    temperatureC: { type: Number, default: null },
    respiratoryRate: { type: Number, default: null },
    spo2: { type: Number, default: null },
    weightKg: { type: Number, default: null },
    heightCm: { type: Number, default: null },
  },
  { _id: false },
);

const labAttachmentSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 200 },
    category: {
      type: String,
      enum: ['LAB', 'IMAGING', 'REFERRAL', 'OTHER'],
      default: 'LAB',
    },
    url: { type: String, required: true, trim: true, maxlength: 1000 },
    fileName: { type: String, default: null, trim: true, maxlength: 255 },
    notes: { type: String, default: null, trim: true, maxlength: 500 },
    uploadedAt: { type: Date, default: Date.now },
    uploadedBy: { type: Number, default: null },
  },
  { _id: false },
);

const addendumSchema = new mongoose.Schema(
  {
    reason: { type: String, required: true, trim: true, maxlength: 500 },
    content: { type: String, required: true, trim: true, maxlength: 2000 },
    diagnosisUpdate: { type: String, default: null, trim: true, maxlength: 500 },
    followUpDateUpdate: { type: String, default: null, trim: true, maxlength: 20 },
    addedBy: { type: Number, required: true },
    addedByName: { type: String, default: null, trim: true, maxlength: 255 },
    addedAt: { type: Date, default: Date.now },
  },
  { _id: false },
);

const medicalRecordSchema = new mongoose.Schema(
  {
    appointmentId: {
      type: Number,
      required: true,
      index: true,
    },
    patientId: {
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
    doctorId: {
      type: Number,
      required: true,
      index: true,
    },
    chiefComplaint: {
      type: String,
      default: null,
      trim: true,
      maxlength: 1000,
    },
    clinicalExamNotes: {
      type: String,
      default: null,
      trim: true,
      maxlength: 3000,
    },
    internalNotes: {
      type: String,
      default: null,
      trim: true,
      maxlength: 2000,
    },
    diagnosis: {
      type: String,
      default: null,
      trim: true,
      maxlength: 500,
    },
    icd10Code: {
      type: String,
      default: null,
      trim: true,
      uppercase: true,
      maxlength: 20,
    },
    icd10Name: {
      type: String,
      default: null,
      trim: true,
      maxlength: 255,
    },
    secondaryDiagnoses: {
      type: [secondaryDiagnosisSchema],
      default: [],
    },
    vitals: {
      type: vitalsSchema,
      default: () => ({}),
    },
    treatmentPlan: {
      type: String,
      default: null,
      trim: true,
      maxlength: 2000,
    },
    noPrescriptionNeeded: {
      type: Boolean,
      default: false,
    },
    noPrescriptionReason: {
      type: String,
      default: null,
      trim: true,
      maxlength: 500,
    },
    followUpDate: {
      type: String,
      default: null,
      trim: true,
      maxlength: 20,
    },
    followUpInstructions: {
      type: String,
      default: null,
      trim: true,
      maxlength: 500,
    },
    labAttachments: {
      type: [labAttachmentSchema],
      default: [],
    },
    addenda: {
      type: [addendumSchema],
      default: [],
    },
    version: {
      type: Number,
      default: 1,
    },
    completedLocked: {
      type: Boolean,
      default: false,
    },
    isCommitted: {
      type: Boolean,
      default: true,
      index: true,
    },
    writeFenceToken: {
      type: String,
      default: null,
    },
    pendingWrite: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
  },
  {
    timestamps: true,
  },
);

medicalRecordSchema.index({ appointmentId: 1, patientIndex: 1 }, { unique: true });
medicalRecordSchema.index({ doctorId: 1, patientId: 1, createdAt: -1 });
medicalRecordSchema.index({ doctorId: 1, patientProfileId: 1, createdAt: -1 });

medicalRecordSchema.plugin(baseSchemaPlugin, {
  sequenceName: 'medical_records',
});

const MedicalRecord = mongoose.model('MedicalRecord', medicalRecordSchema, 'medical_records');

module.exports = MedicalRecord;

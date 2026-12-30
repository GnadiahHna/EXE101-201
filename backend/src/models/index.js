const { Counter, getNextSequence, syncSequenceFloor } = require('./counter.model');
const User = require('./user.model');
const AuditLog = require('./auditLog.model');
const Specialty = require('./specialty.model');
const Image = require('./image.model');
const DoctorShift = require('./doctorShift.model');
const Appointment = require('./appointment.model');
const Prescription = require('./prescription.model');
const PaymentTransaction = require('./paymentTransaction.model');
const ShiftCancellationRequest = require('./ShiftCancellationRequest');
const RssSource = require('./rssSource.model');
const News = require('./news.model');
const BootstrapState = require('./bootstrapState.model');
const PatientProfile = require('./patientProfile.model');
const OutboxEvent = require('./outboxEvent.model');
const Event = require('./event.model');
const EventRegistration = require('./eventRegistration.model');
const UserEvent = require('./userEvent.model');
const Voucher = require('./voucher.model');
const UserVoucher = require('./userVoucher.model');
const Feedback = require('./feedback.model');
const RefreshToken = require('./refreshToken.model');
const JobLock = require('./jobLock.model');
const AiUsage = require('./aiUsage.model');

module.exports = {
  Counter,
  getNextSequence,
  syncSequenceFloor,
  User,
  RefreshToken,
  JobLock,
  AuditLog,
  Specialty,
  Image,
  DoctorShift,
  Appointment,
  Prescription,
  PaymentTransaction,
  ShiftCancellationRequest,
  RssSource,
  News,
  BootstrapState,
  PatientProfile,
  OutboxEvent,
  Event,
  EventRegistration,
  UserEvent,
  Voucher,
  UserVoucher,
  Feedback,
  AiUsage,
  ChatSession: require('./chatSession.model'),
  KnowledgeEntry: require('./knowledgeEntry.model'),
  UnansweredQuestion: require('./unansweredQuestion.model'),
  HandoffTicket: require('./handoffTicket.model'),
  ScopeMiss: require('./scopeMiss.model'),
  ScopeExampleCustom: require('./scopeExampleCustom.model'),
  SemanticEmbedding: require('./semanticEmbedding.model'),
  ImprovementDraft: require('./improvementDraft.model'),
  Notification: require('./notification.model'),
  Waitlist: require('./waitlist.model'),
  AiThread: require('./aiThread.model'),
  PdfReportToken: require('./pdfReportToken.model'),
};


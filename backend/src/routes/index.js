const fs = require('fs');
const path = require('path');
const { Router } = require('express');
const { getHealth, getReadiness } = require('../controllers/health.controller');
const authRoutes = require('./auth.routes');
const userRoutes = require('./user.routes');
const adminRoutes = require('./admin.routes');
const adminAnalyticsRoutes = require('./adminAnalytics.routes');
const doctorRoutes = require('./doctor.routes');
const receptionistRoutes = require('./receptionist.routes');
const specialtyRoutes = require('./specialty.routes');
const imageRoutes = require('./image.routes');
const patientShiftRoutes = require('./patientShift.routes');
const doctorShiftRoutes = require('./doctorShift.routes');
const patientAppointmentRoutes = require('./patientAppointment.routes');
const doctorAppointmentRoutes = require('./doctorAppointment.routes');
const receptionistAppointmentRoutes = require('./receptionistAppointment.routes');
const doctorPrescriptionRoutes = require('./doctorPrescription.routes');
const rssNewsRoutes = require('./rssNews.routes');
const patientProfileRoutes = require('./patientProfile.routes');
const receptionistEventRoutes = require('./receptionistEvent.routes');
const voucherRoutes = require('./voucher.routes');
const eventRoutes = require('./event.routes');
const receptionRoutes = require('./reception.routes');
const feedbackRoutes = require('./feedback.routes');
const chatRoutes = require('./chat.routes');
const aiReceptionistRoutes = require('./aiReceptionist.routes');
const aiAgentRoutes = require('./aiAgent.routes');

const router = Router();

function loadFeatureRoutes(targetRouter, featuresDir = path.join(__dirname, 'features')) {
  if (!fs.existsSync(featuresDir)) return [];
  const mounted = [];
  const featureFiles = fs
    .readdirSync(featuresDir)
    .filter((file) => file.endsWith('.routes.js'))
    .sort();

  for (const file of featureFiles) {
    const featureModule = require(path.join(featuresDir, file));
    const basePath = featureModule.basePath || featureModule.prefix;
    const featureRouter = featureModule.router || featureModule.default;

    if (basePath && featureRouter) {
      targetRouter.use(basePath, featureRouter);
      mounted.push(basePath);
    }
  }
  return mounted;
}

// --- 1. Dynamic Features Loader (Mount FIRST so Patient feature routes aren't blocked by role guards) ---
loadFeatureRoutes(router);

// --- 2. Core & Legacy Routers ---
router.get('/health', getHealth);
router.get('/ready', getReadiness);

// Mount OAuth2 under /api/oauth2 as well as /oauth2
router.use('/oauth2', require('./oauth.routes'));

// Mount AI Receptionist routes BEFORE broad /admin, /receptionist, /chat mounts
router.use('/', aiReceptionistRoutes);

router.use('/auth', authRoutes);
router.use('/users', userRoutes);
router.use('/admin/analytics', adminAnalyticsRoutes);
router.use('/admin/rss-sources', rssNewsRoutes);
router.use('/admin', adminRoutes);
router.use('/doctors', doctorRoutes);
router.use('/receptionists', receptionistRoutes);
router.use('/reception', receptionistEventRoutes);
router.use('/specialties', specialtyRoutes);
router.use('/images', imageRoutes);
router.use('/shifts', patientShiftRoutes);
router.use('/shifts', doctorShiftRoutes);
router.use('/appointments', patientAppointmentRoutes);
router.use('/appointments', receptionistAppointmentRoutes);
router.use('/appointments', doctorAppointmentRoutes);
router.use('/doctor/appointments', doctorAppointmentRoutes);
router.use('/prescriptions', doctorPrescriptionRoutes);
router.use('/rss-sources', rssNewsRoutes);
router.use('/patients-info', patientProfileRoutes);
router.use('/vouchers', voucherRoutes);
router.use('/events', eventRoutes);
router.use('/reception', receptionRoutes);
router.use('/feedbacks', feedbackRoutes);
router.use('/chat', chatRoutes);
router.use('/ai-agent', aiAgentRoutes);
router.use('/notifications', require('./notification.routes'));
router.use('/waitlist', require('./waitlist.routes'));

router.loadFeatureRoutes = loadFeatureRoutes;
module.exports = router;

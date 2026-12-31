import { Suspense, lazy } from 'react';
import { Spinner } from 'react-bootstrap';
import { Routes, Route } from 'react-router-dom';
import RequireAuth from './_guards/RequireAuth';
import RequireRole from './_guards/RequireRole';
import PublicLayout from '../components/common/PublicLayout';
import Home from '../pages/guest/Home';
import { AppointmentProvider } from '../contexts/AppointmentContext';

// Public & Auth pages (lazy-loaded per route)
const Doctors = lazy(() => import('../pages/guest/Doctors'));
const Services = lazy(() => import('../pages/guest/Services'));
const AboutPage = lazy(() => import('../pages/guest/About'));
const SpecialtyDetail = lazy(() => import('../pages/guest/SpecialtyDetail'));
const Login = lazy(() => import('../pages/authentication/Login'));
const Register = lazy(() => import('../pages/authentication/Register'));
const ForgotPassword = lazy(() => import('../pages/authentication/ForgotPassword'));
const ResetPassword = lazy(() => import('../pages/authentication/ResetPassword'));
const OAuth2Callback = lazy(() => import('../pages/authentication/OAuth2Callback'));
const RegisterAdmin = lazy(() => import('../pages/admin/RegisterAdmin'));
const Appointment = lazy(() => import('../pages/appointments/Appointment'));

// Patient pages
const PatientLayout = lazy(() => import('../components/layout/patientlayouts/PatientLayout'));
const PatientProfile = lazy(() => import('../components/patient/PatientProfile'));
const PatientAppointments = lazy(() => import('../pages/patient/PatientAppointments'));
const PatientHistory = lazy(() => import('../pages/patient/PatientHistory'));
const PatientEvents = lazy(() => import('../pages/patient/PatientEvents'));
const PatientVouchers = lazy(() => import('../pages/patient/PatientVouchers'));
const PatientFeedback = lazy(() => import('../pages/patient/PatientFeedback'));
const AiAssistantPage = lazy(() => import('../pages/patient/AiAssistantPage'));
const AccountSettingsPage = lazy(() => import('../pages/patient/AccountSettingsPage'));

// Error pages
const NotFound = lazy(() => import('../components/errors/NotFound'));
const Forbidden = lazy(() => import('../components/errors/Forbidden'));

// Admin pages
const AdminLayout = lazy(() => import('../components/layout/adminlayouts/AdminLayout'));
const AdminDashboard = lazy(() => import('../pages/admin/AdminDashboard'));
const AdminDoctor = lazy(() => import('../pages/admin/AdminDoctor'));
const AdminSpecialty = lazy(() => import('../pages/admin/AdminSpecialty'));
const AdminReceptionist = lazy(() => import('../pages/admin/AdminReceptionist'));
const AdminCreateUser = lazy(() => import('../pages/admin/AdminCreateUser'));
const AdminDoctorShifts = lazy(() => import('../pages/admin/AdminDoctorShifts'));
const AdminEvents = lazy(() => import('../pages/admin/AdminEvents'));
const AdminVouchers = lazy(() => import('../pages/admin/AdminVouchers'));
const AdminNews = lazy(() => import('../pages/admin/AdminNews'));
const AdminFeedback = lazy(() => import('../pages/admin/AdminFeedback'));
const AdminKnowledge = lazy(() => import('../pages/admin/AdminKnowledge'));
const AdminScopeMisses = lazy(() => import('../pages/admin/AdminScopeMisses'));

// Doctor pages
const DoctorLayout = lazy(() => import('../components/layout/doctorlayouts/DoctorLayout'));
const DoctorDashboard = lazy(() => import('../pages/doctor/DoctorDashboard'));
const DoctorShifts = lazy(() => import('../pages/doctor/DoctorShifts'));
const CreateShift = lazy(() => import('../pages/doctor/CreateShift'));
const DoctorAppointment = lazy(() => import('../pages/doctor/DoctorAppointment'));
const AddPrescription = lazy(() => import('../pages/doctor/AddPrescription'));

// Receptionist & shared staff pages
const RecepLayout = lazy(() => import('../components/layout/receplayouts/RecepLayout'));
const RecepShift = lazy(() => import('../pages/receptionist/RecepShift'));
const RecepDashboard = lazy(() => import('../pages/receptionist/RecepDashboard'));
const RecepAppointment = lazy(() => import('../pages/receptionist/RecepAppointment'));
const RecepEvents = lazy(() => import('../pages/receptionist/RecepEvents'));
const RecepVouchers = lazy(() => import('../pages/receptionist/RecepVouchers'));
const RecepHandoffs = lazy(() => import('../pages/receptionist/RecepHandoffs'));
const ShiftCancellationManagement = lazy(() => import('../pages/common/ShiftCancellationManagement'));

function RouteLoadingFallback() {
  return (
    <div
      className="d-flex flex-column align-items-center justify-content-center py-5 my-5 gap-2 text-muted"
      role="status"
      aria-live="polite"
    >
      <Spinner animation="border" variant="primary" />
      <span className="small fw-medium">Đang tải trang...</span>
    </div>
  );
}

export default function AppRoutes() {
  return (
    <Suspense fallback={<RouteLoadingFallback />}>
      <Routes>
        {/* Guest/public */}
        <Route element={<PublicLayout />}>
          <Route path="/" element={<Home />} />
          <Route path="/doctors" element={<Doctors />} />
          <Route path="/services" element={<Services />} />
          <Route path="/about" element={<AboutPage />} />
          <Route path="/specialty/:id" element={<SpecialtyDetail />} />
          <Route path="/ai-assistant" element={<AiAssistantPage />} />
          <Route path="/chatbot" element={<AiAssistantPage />} />
          <Route path="/login" element={<Login />} />
          <Route path="/register" element={<Register />} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/admin/register-admin" element={<RegisterAdmin />} />
          <Route path="/oauth2/callback" element={<OAuth2Callback />} />

          {/* Patient-only */}
          <Route element={<RequireAuth />}>
            <Route element={<RequireRole allow={['Patient']} />}>
              <Route path="/patient/account" element={<AccountSettingsPage />} />
              <Route
                path="/patient/feedback-center"
                element={
                  <div className="container py-4">
                    <PatientFeedback />
                  </div>
                }
              />
              <Route element={<PatientLayout />}>
                <Route path="/patient/profile" element={<PatientProfile />} />
                <Route path="/patient/appointments" element={<PatientAppointments />} />
                <Route path="/patient/history" element={<PatientHistory />} />
                <Route path="/patient/events" element={<PatientEvents />} />
                <Route path="/patient/vouchers" element={<PatientVouchers />} />
                <Route path="/patient/feedback" element={<PatientFeedback />} />
              </Route>
              <Route
                path="/appointment"
                element={
                  <AppointmentProvider>
                    <Appointment />
                  </AppointmentProvider>
                }
              />
            </Route>
          </Route>
        </Route>

        {/* Admin Area */}
        <Route element={<RequireAuth />}>
          <Route element={<RequireRole allow={['Admin']} />}>
            <Route element={<AdminLayout />}>
              <Route path="/admin/dashboard" element={<AdminDashboard />} />
              <Route path="/admin/doctors" element={<AdminDoctor />} />
              <Route path="/admin/doctors/by-specialty/:specialtyId" element={<AdminDoctor />} />
              <Route path="/admin/create-user" element={<AdminCreateUser />} />
              <Route path="/admin/doctors/:id" element={<AdminDoctor />} />
              <Route path="/admin/update-doctor/:id" element={<AdminDoctor />} />
              <Route path="/admin/receptionists" element={<AdminReceptionist />} />
              <Route path="/admin/receptionists/:id" element={<AdminReceptionist />} />
              <Route path="/admin/receptionists/update/:id" element={<AdminReceptionist />} />
              <Route path="/admin/specialties" element={<AdminSpecialty />} />
              <Route path="/admin/specialties/create" element={<AdminSpecialty />} />
              <Route path="/admin/specialties/update/:id" element={<AdminSpecialty />} />
              <Route path="/admin/shifts" element={<AdminDoctorShifts />} />
              <Route path="/admin/shift-cancellations" element={<ShiftCancellationManagement />} />
              <Route path="/admin/news" element={<AdminNews />} />
              <Route path="/admin/events" element={<AdminEvents />} />
              <Route path="/admin/vouchers" element={<AdminVouchers />} />
              <Route path="/admin/feedbacks" element={<AdminFeedback />} />
              <Route path="/admin/knowledge" element={<AdminKnowledge />} />
              <Route path="/admin/scope-misses" element={<AdminScopeMisses />} />
            </Route>
          </Route>
        </Route>

        {/* Doctor Area */}
        <Route element={<RequireAuth />}>
          <Route element={<RequireRole allow={['Doctor']} />}>
            <Route element={<DoctorLayout />}>
              <Route path="/doctor/dashboard" element={<DoctorDashboard />} />
              <Route path="/doctor/shifts" element={<DoctorShifts />} />
              <Route path="/doctor/shift/create" element={<CreateShift />} />
              <Route path="/doctor/appointments" element={<DoctorAppointment />} />
              <Route path="/doctor/appointment/:id/prescription" element={<AddPrescription />} />
              <Route path="/doctor/patients" element={<DoctorDashboard />} />
            </Route>
          </Route>
        </Route>

        {/* Receptionist Area */}
        <Route element={<RequireAuth />}>
          <Route element={<RequireRole allow={['Receptionist']} />}>
            <Route element={<RecepLayout />}>
              <Route path="/receptionist/dashboard" element={<RecepDashboard />} />
              <Route path="/receptionist/shift" element={<RecepShift />} />
              <Route path="/receptionist/shift-cancellations" element={<ShiftCancellationManagement />} />
              <Route path="/receptionist/appointment" element={<RecepAppointment />} />
              <Route path="/receptionist/events" element={<RecepEvents />} />
              <Route path="/receptionist/vouchers" element={<RecepVouchers />} />
              <Route path="/receptionist/handoffs" element={<RecepHandoffs />} />
              <Route path="/receptionist/knowledge" element={<AdminKnowledge />} />
            </Route>
          </Route>
        </Route>

        {/* Errors */}
        <Route path="/403" element={<Forbidden />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </Suspense>
  );
}

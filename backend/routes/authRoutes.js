const express = require('express');
const authController = require('../controller/authController');
const { protect, restrictTo } = require('../middleware/authMiddleware');
const { authLimiter, otpLimiter } = require('../middleware/securityMiddleware');

const router = express.Router();

// =============================================================================
// PUBLIC AUTHENTICATION & MAINTENANCE STATUS (Unauthenticated Users)
// =============================================================================
router.post('/signup/initiate', authLimiter, authController.initiateRegistration);
router.post('/verify-otp', otpLimiter, authController.verifyRegistrationOTP);
router.post('/login', authLimiter, authController.login);
router.post('/forgot-password', authLimiter, authController.forgotPassword);
router.post('/reset-password/verify-otp', otpLimiter, authController.resetPasswordWithOTP);
router.post('/verify-recovery-otp', otpLimiter, authController.verifyRecoveryOtp);

// Public maintenance status endpoint (so frontend login/banner can check if site is down)
router.get('/maintenance/status', authController.getMaintenanceStatus);

// Public registration mode endpoint (drives the registration form's live behavior)
router.get('/registration-mode', authController.getRegistrationMode);

// =============================================================================
// PROTECTED USER ROUTES (Requires Valid JWT Token)
// =============================================================================
router.use(protect);

router.get('/me', authController.getMe);
router.post('/activity', authController.recordActivity);
router.patch('/update-profile', authController.updateProfile);
router.patch('/update-my-password', authController.updatePasswordInProfile);

// PUCIT Email Linking for Freshers
router.post('/attach-email/initiate', otpLimiter, authController.requestOfficialEmailActivation);
router.post('/attach-email/verify-otp', otpLimiter, authController.verifyOfficialEmailActivation);
router.patch('/update-rollno', authController.updateFresherRollNo);

// =============================================================================
// ADMIN ANALYTICS & MAINTENANCE CONTROL ROUTES (Admin Only)
// =============================================================================
router.get('/admin/analytics', restrictTo('ADMIN'), authController.getAdminAnalytics);
router.get('/admin/users', restrictTo('ADMIN'), authController.getAllUsersAdmin);

// Admin: Activity Log — last active timestamps with role/search/date/active-now filters
router.get('/admin/activity-log', restrictTo('ADMIN'), authController.getActivityLog);

// Admin User Deletion Control Route
router.delete('/admin/users/:userId', restrictTo('ADMIN'), authController.adminDeleteUser);

// Admin: remove stale unverified registration attempts so stuck freshers can re-register
router.post('/admin/cleanup-registrations', restrictTo('ADMIN'), authController.cleanupUnverifiedRegistrations);

// Admin: trace a student's OTP delivery - shows whether an account or a pending
// attempt exists and which inbox the last verification code was sent to.
router.get('/admin/registration-lookup', restrictTo('ADMIN'), authController.adminRegistrationLookup);

// Admin: repair student email/roll integrity (promote official email used as
// personal, delete flaw-group students, dedupe roll numbers). dryRun preview supported.
router.post('/admin/fix-student-email-integrity', restrictTo('ADMIN'), authController.runStudentEmailIntegrityFix);

router.post('/admin/maintenance', restrictTo('ADMIN'), authController.toggleMaintenanceMode);
router.patch('/admin/maintenance', restrictTo('ADMIN'), authController.toggleMaintenanceMode);

// Admin: fresher prefix registration toggle + daily email quota status/control
router.post('/admin/registration-mode', restrictTo('ADMIN'), authController.toggleRegistrationMode);
router.patch('/admin/registration-mode', restrictTo('ADMIN'), authController.toggleRegistrationMode);
router.get('/admin/email-quota', restrictTo('ADMIN'), authController.getEmailQuota);
router.post('/admin/email-quota', restrictTo('ADMIN'), authController.updateEmailQuota);
router.patch('/admin/email-quota', restrictTo('ADMIN'), authController.updateEmailQuota);
router.post('/admin/email-quota/reset', restrictTo('ADMIN'), authController.resetEmailQuota);
router.get('/admin/email-providers', restrictTo('ADMIN'), authController.getEmailProviders);
router.post('/admin/email-test', restrictTo('ADMIN'), authController.sendTestEmail);

// =============================================================================
// ADMIN TEACHER APPROVAL & REJECTION ROUTES (Admin Only)
// =============================================================================
router.get('/admin/pending-teachers', restrictTo('ADMIN'), authController.getPendingTeachers);
router.patch('/admin/approve-teacher/:id', restrictTo('ADMIN'), authController.approvePendingTeacher);
router.patch('/admin/approve-teacher', restrictTo('ADMIN'), authController.approvePendingTeacher);
router.patch('/admin/reject-teacher/:id', restrictTo('ADMIN'), authController.rejectTeacher);

// =============================================================================
// STAFF & ADMIN ACCESSIBLE ROUTES (TA, TEACHER, ADMIN)
// =============================================================================
router.patch(
  '/reset-student-password-staff',
  restrictTo('TA', 'TEACHER', 'ADMIN'),
  authController.resetStudentPasswordByStaff
);

module.exports = router;
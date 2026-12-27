import { lazy, Suspense } from "react";
import { BrowserRouter, Routes, Route, Navigate, useLocation } from "react-router-dom";
import { useAuth } from "./context/AuthContext";
import NotificationBanners from "./components/NotificationBanners";
import ActivityHeartbeat from "./components/ActivityHeartbeat";
import ScrollManager from "./components/ScrollManager";
import ErrorBoundary from "./components/ErrorBoundary";
import { RouteLoading } from "./components/LoadingScreen";

const Login = lazy(() => import("./pages/Login"));
const Register = lazy(() => import("./pages/Register"));
const OtpVerify = lazy(() => import("./pages/OtpVerify"));
const ForgotPassword = lazy(() => import("./pages/ForgotPassword"));
const VerifyRecoveryOtp = lazy(() => import("./pages/VerifyRecoveryOtp"));
const ResetPassword = lazy(() => import("./pages/ResetPassword"));
const Dashboard = lazy(() => import("./pages/Dashboard"));
const ClassroomDetail = lazy(() => import("./pages/ClassroomDetail"));
const MarksSheet = lazy(() => import("./pages/MarksSheet"));
const CompleteMarksSheet = lazy(() => import("./pages/CompleteMarksSheet"));
const LabroomDetail = lazy(() => import("./pages/LabroomDetail"));
const LabMarksSheet = lazy(() => import("./pages/LabMarksSheet"));
const AttendancePage = lazy(() => import("./pages/AttendancePage"));
const AssignmentPage = lazy(() => import("./pages/AssignmentPage"));
const Maintenance = lazy(() => import("./pages/Maintenance"));

// Every route gets the skeleton that matches its final layout, so the very
// first paint of a room, sheet or auth page already looks like the page.
const PageFallback = () => {
  const { pathname } = useLocation();
  return <RouteLoading pathname={pathname} status="Loading portal…" />;
};

// Protected Route Component to block unauthenticated users and enforce Maintenance Mode (Admin only bypass)
const ProtectedRoute = ({ children }) => {
  const { user, loading, maintenance } = useAuth();
  const { pathname } = useLocation();

  if (loading) {
    return <RouteLoading pathname={pathname} status="Verifying your session…" />;
  }

  // Enforce Maintenance Mode Lock: ONLY ADMIN can bypass. Teachers and students are locked out.
  const isAdmin = user && user.role === 'ADMIN';
  if (maintenance?.isUnderMaintenance && !isAdmin) {
    return <Maintenance maintenanceData={maintenance} />;
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  return children;
};

function App() {
  return (
    <BrowserRouter>
      <ScrollManager />
      <ErrorBoundary>
        <Suspense fallback={<PageFallback />}>
          <Routes>
        {/* Public Auth & Password Recovery Routes */}
        <Route path="/login" element={<Login />} />
        <Route path="/register" element={<Register />} />
        <Route path="/otp-verify" element={<OtpVerify />} />
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/verify-recovery-otp" element={<VerifyRecoveryOtp />} />
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route path="/maintenance" element={<Maintenance />} />

        {/* Protected Portal Dashboard & Classroom Routes */}
        <Route
          path="/"
          element={
            <ProtectedRoute>
              <Dashboard />
            </ProtectedRoute>
          }
        />
        <Route
          path="/classroom/:classroomId"
          element={
            <ProtectedRoute>
              <ClassroomDetail />
            </ProtectedRoute>
          }
        />
        <Route
          path="/classroom/:classroomId/sheet/:category/:itemId"
          element={
            <ProtectedRoute>
              <MarksSheet />
            </ProtectedRoute>
          }
        />
        <Route
          path="/classroom/:classroomId/complete/:category"
          element={
            <ProtectedRoute>
              <CompleteMarksSheet />
            </ProtectedRoute>
          }
        />

        <Route
          path="/classroom/:classroomId/attendance"
          element={
            <ProtectedRoute>
              <AttendancePage />
            </ProtectedRoute>
          }
        />

        {/* Protected Labroom & Lab Marksheet Routes (Supporting both singular and plural paths) */}
        <Route
          path="/labroom/:labroomId"
          element={
            <ProtectedRoute>
              <LabroomDetail />
            </ProtectedRoute>
          }
        />
        <Route
          path="/labroom/:labroomId/attendance"
          element={
            <ProtectedRoute>
              <AttendancePage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/labrooms/:labroomId/attendance"
          element={
            <ProtectedRoute>
              <AttendancePage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/labrooms/:labroomId"
          element={
            <ProtectedRoute>
              <LabroomDetail />
            </ProtectedRoute>
          }
        />
        <Route
          path="/labroom/:labroomId/sheet/:category/:itemId"
          element={
            <ProtectedRoute>
              <LabMarksSheet />
            </ProtectedRoute>
          }
        />
        <Route
          path="/labrooms/:labroomId/sheet/:category/:itemId"
          element={
            <ProtectedRoute>
              <LabMarksSheet />
            </ProtectedRoute>
          }
        />
        <Route
          path="/labroom/:labroomId/complete/:category"
          element={
            <ProtectedRoute>
              <CompleteMarksSheet />
            </ProtectedRoute>
          }
        />
        <Route
          path="/labrooms/:labroomId/complete/:category"
          element={
            <ProtectedRoute>
              <CompleteMarksSheet />
            </ProtectedRoute>
          }
        />

        <Route
          path="/assignments/:id"
          element={
            <ProtectedRoute>
              <AssignmentPage />
            </ProtectedRoute>
          }
        />

          {/* Catch-all redirect to home/login */}
          <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </ErrorBoundary>
      <ActivityHeartbeat />
      <NotificationBanners />
    </BrowserRouter>
  );
}

export default App;
import { lazy } from 'react';
import { Navigate, createBrowserRouter } from 'react-router-dom';
import { ProtectedRoute } from '@/context/AuthContext';
import { RouteErrorFallback } from '@/components/ui/AppErrorBoundary';
import { PublicLayout } from '@/layouts/PublicLayout';
import { AdminLayout } from '@/layouts/AdminLayout';

import HomePage from '@/pages/public/HomePage';
import LoginPage from '@/pages/public/LoginPage';
import RegisterPage from '@/pages/public/RegisterPage';
import NotFoundPage from '@/pages/NotFoundPage';

const ForgotPasswordPage = lazy(() => import('@/pages/public/ForgotPasswordPage'));
const ResetPasswordPage = lazy(() => import('@/pages/public/ResetPasswordPage'));
const BookingsPage = lazy(() => import('@/pages/public/BookingsPage'));
const BookingTicketPage = lazy(() => import('@/pages/public/BookingTicketPage'));
const MyBookingsPage = lazy(() => import('@/pages/public/MyBookingsPage'));
const CancellationPolicyPage = lazy(() => import('@/pages/public/CancellationPolicyPage'));
const AccountPage = lazy(() => import('@/pages/public/AccountPage'));
const MembershipPage = lazy(() => import('@/pages/public/membership/MembershipPage'));
const MembershipPassPage = lazy(() => import('@/pages/public/MembershipPassPage'));
const IdCardPage = lazy(() => import('@/pages/public/IdCardPage'));
const PrivacyPolicyPage = lazy(() => import('@/pages/PrivacyPolicyPage'));
const TermsConditionsPage = lazy(() => import('@/pages/TermsConditionsPage'));

const AdminDashboardPage = lazy(() => import('@/pages/admin/AdminDashboardPage'));
const AdminBookingsPage = lazy(() => import('@/pages/admin/AdminBookingsPage'));
const AdminMembershipsPage = lazy(() => import('@/pages/admin/AdminMembershipsPage'));
const AdminFacilitiesPage = lazy(() => import('@/pages/admin/AdminFacilitiesPage'));
const AdminPaymentsPage = lazy(() => import('@/pages/admin/AdminPaymentsPage'));
const AdminAuditLogPage = lazy(() => import('@/pages/admin/AdminAuditLogPage'));
const AdminVerifyPassPage = lazy(() => import('@/pages/admin/AdminVerifyPassPage'));

export const router = createBrowserRouter([
  /* ---------------- Member Portal ---------------- */
  {
    element: <PublicLayout variant="auth" />,
    errorElement: <RouteErrorFallback />,
    children: [
      { path: '/login', element: <LoginPage /> },
      { path: '/register', element: <RegisterPage /> },
      { path: '/forgot-password', element: <ForgotPasswordPage /> },
      { path: '/reset-password', element: <ResetPasswordPage /> },
    ],
  },
  {
    element: <PublicLayout variant="app" />,
    errorElement: <RouteErrorFallback />,
    children: [
      { path: '/', element: <HomePage /> },
      { path: '/bookings', element: <BookingsPage /> },
      { path: '/bookings/ticket', element: <BookingTicketPage /> },
      { path: '/bookings/receipt', element: <BookingTicketPage /> },
      { path: '/my-bookings', element: <MyBookingsPage /> },
      { path: '/cancellation-policy', element: <CancellationPolicyPage /> },
      { path: '/refund-policy', element: <CancellationPolicyPage /> },
      { path: '/privacy-policy', element: <PrivacyPolicyPage /> },
      { path: '/terms', element: <TermsConditionsPage /> },
      { path: '/terms-and-conditions', element: <TermsConditionsPage /> },
      { path: '/account', element: <AccountPage /> },
      { path: '/membership', element: <MembershipPage /> },
      { path: '/membership/pass', element: <MembershipPassPage /> },
      { path: '/id-card', element: <IdCardPage /> },
    ],
  },

  /* ---------------- Staff & Officer Admin ---------------- */
  {
    path: '/admin',
    element: (
      <ProtectedRoute allowedRoles={['STAFF_ADMIN']}>
        <AdminLayout />
      </ProtectedRoute>
    ),
    errorElement: <RouteErrorFallback />,
    children: [
      { index: true, element: <Navigate to="/admin/dashboard" replace /> },
      { path: 'dashboard', element: <AdminDashboardPage /> },
      { path: 'approvals', element: <Navigate to="/admin/dashboard?tab=approvals" replace /> },
      { path: 'facilities', element: <AdminFacilitiesPage /> },
      { path: 'bookings', element: <AdminBookingsPage /> },
      { path: 'members', element: <AdminMembershipsPage /> },
      { path: 'memberships', element: <Navigate to="/admin/members" replace /> },
      { path: 'verify-pass', element: <AdminVerifyPassPage /> },
      { path: 'payments', element: <AdminPaymentsPage /> },
      { path: 'audit-log', element: <AdminAuditLogPage /> },
    ],
  },

  { path: '*', element: <NotFoundPage />, errorElement: <RouteErrorFallback /> },
]);

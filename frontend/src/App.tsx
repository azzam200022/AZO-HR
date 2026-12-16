import { useEffect, type ReactNode } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { Toaster } from "@/components/ui/sonner";
import Navbar from "@/components/layout/Navbar";
import BottomNav from "@/components/layout/BottomNav";
import ManagerBottomNav from "@/components/layout/ManagerBottomNav";
import PresenceTracker from "@/components/layout/PresenceTracker";
import Dashboard from "@/pages/Dashboard";
import Employees from "@/pages/Employees";
import Attendance from "@/pages/Attendance";
import Leaves from "@/pages/Leaves";
import Payroll from "@/pages/Payroll";
import Locations from "@/pages/Locations";
import Discipline from "@/pages/Discipline";
import Messages from "@/pages/Messages";
import MyMessages from "@/pages/portal/MyMessages";
import MyAttendance from "@/pages/portal/MyAttendance";
import MyLog from "@/pages/portal/MyLog";
import MyLeaves from "@/pages/portal/MyLeaves";
import MyProducts from "@/pages/portal/MyProducts";
import MyProfile from "@/pages/portal/MyProfile";
import ManagerAccounts from "@/pages/ManagerAccounts";
import Login from "@/pages/Login";
import PrivacyPolicy from "@/pages/public/PrivacyPolicy";
import DeleteAccount from "@/pages/public/DeleteAccount";
import { AuthProvider, useAuth } from "@/lib/auth";
import { getAuthScreenState } from "@/lib/auth-screen-state";
import { installIconClickSound } from "@/lib/icon-click-sound";
import { warmRoleQueries } from "@/lib/prefetch";
import StartupIntro from "@/components/StartupIntro";

function Splash() {
  return (
    <div className="flex min-h-svh items-center justify-center bg-slate-50">
      <div className="h-10 w-10 animate-spin rounded-full border-4 border-slate-200 border-t-teal-600" />
    </div>
  );
}

function SessionUnavailable({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex min-h-svh items-center justify-center bg-slate-50 px-4" dir="rtl">
      <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-amber-50 text-2xl text-amber-700">
          !
        </div>
        <h1 className="text-lg font-bold text-slate-900">تعذر التحقق من جلسة الدخول</h1>
        <p className="mt-2 text-sm leading-6 text-slate-600">
          لم يتم تسجيل خروجك. لا يمكن الوصول إلى الخادم الآن؛ تحقق من اتصال الإنترنت ثم أعد المحاولة.
        </p>
        <button
          type="button"
          onClick={onRetry}
          className="mt-5 w-full rounded-xl bg-teal-700 px-4 py-3 text-sm font-semibold text-white transition hover:bg-teal-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:ring-offset-2"
        >
          إعادة المحاولة
        </button>
      </div>
    </div>
  );
}

// The server is the real gate (every manager route sits behind require_manager); these
// guards only keep the UI honest about what the session may reach.
function ManagerOnly({ children }: { children: ReactNode }) {
  const { role } = useAuth();
  if (role !== "manager") return <Navigate to="/me" replace />;
  return <>{children}</>;
}

function SuperAdminOnly({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  if (!session?.is_super_admin) return <Navigate to="/" replace />;
  return <>{children}</>;
}

// The portal is employee-only: a manager landing on /me (e.g. the URL left over from a
// previous session on this browser) belongs on the dashboard, not on an empty portal.
function EmployeeOnly({ children }: { children: ReactNode }) {
  const { role } = useAuth();
  if (role !== "employee") return <Navigate to="/" replace />;
  return <>{children}</>;
}

function Shell() {
  const { session, isLoading, sessionCheckUnavailable, retrySessionCheck, role } = useAuth();
  const location = useLocation();

  useEffect(() => {
    if (!role) return;
    return warmRoleQueries(role);
  }, [role]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    window.scrollTo({ top: 0, behavior: "auto" });
  }, [location.pathname]);

  if (location.pathname === "/privacy") return <PrivacyPolicy />;
  if (location.pathname === "/delete-account") return <DeleteAccount />;

  const authScreenState = getAuthScreenState(isLoading, sessionCheckUnavailable, session);
  if (authScreenState === "loading") return <Splash />;
  if (authScreenState === "unavailable") {
    return <SessionUnavailable onRetry={retrySessionCheck} />;
  }
  if (authScreenState === "login") return <Login />;

  const isEmployee = role === "employee";
  const isMessagingScreen = location.pathname === "/messages" || location.pathname === "/me/messages";

  return (
    <div className={isMessagingScreen ? "h-dvh overflow-hidden bg-background text-foreground" : "min-h-svh bg-background text-foreground"}>
      {!isMessagingScreen && <Navbar />}
      {isEmployee && <PresenceTracker />}
      <main
        className={
          isMessagingScreen
            ? "h-full min-h-0 w-full overflow-hidden"
            : isEmployee
              ? "mx-auto min-w-0 w-full max-w-2xl px-3 pt-6 pb-32 sm:px-4 md:px-6"
              : "mx-auto min-w-0 w-full max-w-7xl px-3 pt-6 pb-32 sm:px-4 md:px-8"
        }
      >
        <Routes>
          <Route path="/" element={role === "manager" ? <Dashboard /> : <Navigate to="/me" replace />} />
          <Route
            path="/employees"
            element={
              <ManagerOnly>
                <Employees />
              </ManagerOnly>
            }
          />
          <Route
            path="/attendance"
            element={
              <ManagerOnly>
                <Attendance />
              </ManagerOnly>
            }
          />
          <Route
            path="/leaves"
            element={
              <ManagerOnly>
                <Leaves />
              </ManagerOnly>
            }
          />
          <Route
            path="/requests"
            element={
              <ManagerOnly>
                <Leaves />
              </ManagerOnly>
            }
          />
          <Route
            path="/payroll"
            element={
              <ManagerOnly>
                <Payroll />
              </ManagerOnly>
            }
          />
          <Route
            path="/locations"
            element={
              <ManagerOnly>
                <Locations />
              </ManagerOnly>
            }
          />
          <Route
            path="/discipline"
            element={
              <ManagerOnly>
                <Discipline />
              </ManagerOnly>
            }
          />
          <Route
            path="/messages"
            element={
              <ManagerOnly>
                <Messages />
              </ManagerOnly>
            }
          />
          <Route
            path="/admin/managers"
            element={
              <ManagerOnly>
                <SuperAdminOnly>
                  <ManagerAccounts />
                </SuperAdminOnly>
              </ManagerOnly>
            }
          />
          {/* Employee portal tabs — driven by the bottom navigation bar */}
          <Route
            path="/me/messages"
            element={
              <EmployeeOnly>
                <MyMessages />
              </EmployeeOnly>
            }
          />
          <Route
            path="/me"
            element={
              <EmployeeOnly>
                <MyAttendance />
              </EmployeeOnly>
            }
          />
          <Route
            path="/me/log"
            element={
              <EmployeeOnly>
                <MyLog />
              </EmployeeOnly>
            }
          />
          <Route
            path="/me/leaves"
            element={
              <EmployeeOnly>
                <MyLeaves />
              </EmployeeOnly>
            }
          />
          <Route
            path="/me/requests"
            element={
              <EmployeeOnly>
                <MyLeaves />
              </EmployeeOnly>
            }
          />
          <Route
            path="/me/products"
            element={
              <EmployeeOnly>
                <MyProducts />
              </EmployeeOnly>
            }
          />
          <Route
            path="/me/profile"
            element={
              <EmployeeOnly>
                <MyProfile />
              </EmployeeOnly>
            }
          />
          <Route path="*" element={<Navigate to={role === "manager" ? "/" : "/me"} replace />} />
        </Routes>
      </main>
      {!isMessagingScreen && isEmployee && <BottomNav />}
      {!isMessagingScreen && !isEmployee && <ManagerBottomNav />}
    </div>
  );
}

export default function App() {
  useEffect(() => installIconClickSound(), []);
  const { pathname } = useLocation();
  const isPublicPage = pathname === "/privacy" || pathname === "/delete-account";

  return (
    <AuthProvider>
      <Shell />
      {!isPublicPage && <StartupIntro />}
      <Toaster />
    </AuthProvider>
  );
}

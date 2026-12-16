import { useEffect, useRef, useState } from "react";
import { useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, NavLink } from "react-router-dom";
import { format } from "date-fns";
import { arSA } from "date-fns/locale";
import {
  Download,
  Loader2,
  LogOut,
  Menu,
  MessageSquare,
  Moon,
  RefreshCw,
  Sun,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import EmployeeAvatar from "@/components/EmployeeAvatar";
import { apiGet, getApiOrigin } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { prefetchRouteData } from "@/lib/prefetch";
import { errorText } from "@/lib/format";
import type { Employee } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import NotificationBell from "@/components/layout/NotificationBell";
import EmployeeLocationStatus from "@/components/layout/EmployeeLocationStatus";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { MANAGER_ADMIN_NAV, MANAGER_SIDEBAR_NAV } from "@/components/layout/manager-navigation";
import IconClickSoundToggle from "@/components/layout/IconClickSoundToggle";

export default function Navbar() {
  const { session, role, logout, theme, setTheme } = useAuth();
  const queryClient = useQueryClient();
  const isRefreshing = useIsFetching() > 0;
  const employeeProfileQuery = useQuery({
    queryKey: ["me", "profile"],
    queryFn: () => apiGet<Employee>("/me/profile"),
    enabled: role === "employee" && Boolean(session?.employee_id),
  });
  const [now, setNow] = useState(() => new Date());
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [backupExporting, setBackupExporting] = useState(false);
  const [logoutDialogOpen, setLogoutDialogOpen] = useState(false);

  const handleExportBackup = async () => {
    if (role !== "manager" || backupExporting) return;
    setBackupExporting(true);
    try {
      const { exportEmployeesBackup } = await import("@/lib/employee-backup");
      const res = await exportEmployeesBackup({ scope: "workspace", format: "xlsx" });
      if (res.outcome === "downloaded") {
        toast.success(`تم تنزيل النسخة الاحتياطية لبيانات الموظفين (${res.filename})`);
      } else if (res.outcome === "shared") {
        toast.success("تم تجهيز النسخة الاحتياطية للمشاركة أو الحفظ");
      }
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setBackupExporting(false);
    }
  };
  const touchStart = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (role !== "manager") return;

    const onTouchStart = (event: TouchEvent) => {
      const touch = event.changedTouches[0];
      if (touch) touchStart.current = { x: touch.clientX, y: touch.clientY };
    };
    const onTouchEnd = (event: TouchEvent) => {
      const start = touchStart.current;
      const touch = event.changedTouches[0];
      touchStart.current = null;
      if (!start || !touch) return;

      const deltaX = touch.clientX - start.x;
      const deltaY = touch.clientY - start.y;
      if (Math.abs(deltaX) < 70 || Math.abs(deltaX) < Math.abs(deltaY) * 1.25) return;
      if (drawerOpen && deltaX > 70) {
        setDrawerOpen(false);
      } else if (!drawerOpen && start.x >= window.innerWidth - 28 && deltaX < -70) {
        setDrawerOpen(true);
      }
    };

    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    return () => {
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchend", onTouchEnd);
    };
  }, [drawerOpen, role]);

  return (
    <header className="sticky top-0 z-40 transform-gpu border-b border-slate-200/80 bg-white/90 shadow-xs backdrop-blur-sm">
      <div className="mx-auto flex min-w-0 max-w-7xl items-center gap-2 px-2.5 py-2.5 sm:gap-3 sm:px-4 sm:py-3 md:gap-6 md:px-8 max-[360px]:gap-1 max-[360px]:px-2">
        {role === "employee" ? (
          <div className="flex shrink-0 items-center gap-2.5">
            {employeeProfileQuery.data?.has_photo ? (
              <EmployeeAvatar
                name={employeeProfileQuery.data.name || session?.name || "الموظف"}
                photoUrl={`${getApiOrigin()}/api/me/photo`}
                size="md"
                testId="employee-header-avatar"
              />
            ) : (
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm">
                <Users className="h-5 w-5" />
              </span>
            )}
            <Link to="/me" data-testid="brand-link" className="min-w-0 truncate leading-tight">
              <span
                className="block max-w-32 truncate text-base font-extrabold tracking-tight text-slate-900 sm:max-w-48"
                data-testid="employee-header-name"
                title={employeeProfileQuery.data?.name || session?.name || "الموظف"}
              >
                {employeeProfileQuery.data?.name || session?.name || "الموظف"}
              </span>
            </Link>
          </div>
        ) : (
          <Link to="/" data-testid="brand-link" className="flex shrink-0 items-center gap-2.5">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm">
              <Users className="h-5 w-5" />
            </span>
            <span className="min-w-0 leading-tight">
              <span className="block text-base font-extrabold tracking-tight text-slate-900">مواردي</span>
              <span className="block text-[11px] font-medium text-slate-500 max-[500px]:hidden">إدارة الموارد البشرية</span>
            </span>
          </Link>
        )}

        {role === "manager" && (
          <Button
            type="button"
            size="icon"
            variant="outline"
            onClick={() => setDrawerOpen(true)}
            aria-label="فتح قائمة التنقل"
            aria-expanded={drawerOpen}
            data-testid="manager-menu-btn"
            className="h-10 w-10 shrink-0 rounded-xl border-slate-200 text-slate-700 hover:border-teal-200 hover:bg-teal-50 hover:text-teal-700"
          >
            <Menu className="h-5 w-5" />
          </Button>
        )}

        <div className="ms-auto flex min-w-0 items-center gap-1.5 sm:gap-3 max-[360px]:gap-1">
          <span className="hidden text-xs font-medium text-slate-500 xl:block" data-testid="header-date">
            {format(now, "EEEE، d MMMM yyyy", { locale: arSA })}
          </span>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            onClick={() => void queryClient.invalidateQueries({ refetchType: "active" })}
            disabled={isRefreshing}
            aria-label={isRefreshing ? "جارٍ تحديث البيانات" : "تحديث البيانات"}
            title={isRefreshing ? "جارٍ تحديث البيانات" : "تحديث البيانات"}
            data-testid="refresh-data-btn"
            className="shrink-0"
          >
            <RefreshCw className={cn("h-4 w-4", isRefreshing && "animate-spin")} />
          </Button>
          {role === "manager" ? (
            <NavLink
              to="/messages"
              onPointerEnter={() => prefetchRouteData("/messages", "manager")}
              onTouchStart={() => prefetchRouteData("/messages", "manager")}
              aria-label="الرسائل"
              title="الرسائل"
              data-testid="header-manager-messages-link"
              className={({ isActive }) =>
                cn(
                  "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-teal-50 hover:text-teal-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500",
                  isActive && "bg-teal-50 text-teal-700",
                )
              }
            >
              <MessageSquare className="h-4 w-4" aria-hidden="true" />
            </NavLink>
          ) : (
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
              aria-label={theme === "dark" ? "تفعيل الوضع النهاري" : "تفعيل الوضع الليلي"}
              aria-pressed={theme === "dark"}
              title={theme === "dark" ? "تفعيل الوضع النهاري" : "تفعيل الوضع الليلي"}
              data-testid="theme-toggle-btn"
              className="shrink-0"
            >
              {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </Button>
          )}
          {role === "employee" && (
            <NavLink
              to="/me/messages"
              onPointerEnter={() => prefetchRouteData("/me/messages", "employee")}
              onTouchStart={() => prefetchRouteData("/me/messages", "employee")}
              aria-label="الرسائل"
              title="الرسائل"
              data-testid="header-messages-link"
              className={({ isActive }) =>
                cn(
                  "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-teal-50 hover:text-teal-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500",
                  isActive && "bg-teal-50 text-teal-700",
                )
              }
            >
              <MessageSquare className="h-4 w-4" aria-hidden="true" />
            </NavLink>
          )}
          <NotificationBell audience={role === "manager" ? "manager" : "employee"} />
          <div className="flex min-w-0 shrink-0 items-center gap-1 rounded-full bg-slate-100 py-1 ps-1.5 pe-1 sm:gap-2 sm:ps-3">
            <span
              className="text-[10px] font-medium text-slate-500 max-[500px]:hidden"
              data-testid="current-user-role"
            >
              {role === "manager"
                ? session?.is_super_admin
                  ? "المدير الرئيسي"
                  : "مدير فرعي"
                : "موظف"}
            </span>
            <Button
              size="icon-sm"
              variant="ghost"
              onClick={() => setLogoutDialogOpen(true)}
              aria-label="تسجيل الخروج"
              title="تسجيل الخروج"
              data-testid="logout-btn"
            >
              <LogOut className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </div>

      {role === "manager" && (
        <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
          <SheetContent
            side="right"
            showCloseButton
            className="w-[min(22rem,88vw)] border-slate-200 bg-white p-0"
            data-testid="manager-navigation-drawer"
          >
            <div className="absolute left-4 top-4 z-10 flex items-center gap-1">
              <Button
                type="button"
                size="icon"
                variant="outline"
                onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
                aria-label={theme === "dark" ? "تفعيل الوضع النهاري" : "تفعيل الوضع الليلي"}
                aria-pressed={theme === "dark"}
                title={theme === "dark" ? "تفعيل الوضع النهاري" : "تفعيل الوضع الليلي"}
                data-testid="manager-drawer-theme-toggle"
                className="h-9 w-9 rounded-xl border-slate-200 text-slate-700"
              >
                {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </Button>
              <IconClickSoundToggle />
            </div>
            <SheetHeader className="border-b border-slate-100 px-5 pb-5 pt-10">
              <SheetTitle className="text-lg font-extrabold text-slate-900">قائمة التنقل</SheetTitle>
              <SheetDescription>التنقل بين أقسام الإدارة.</SheetDescription>
            </SheetHeader>
            <nav className="flex-1 space-y-1 overflow-y-auto overscroll-contain p-3" aria-label="أقسام الإدارة">
              {[...MANAGER_SIDEBAR_NAV, ...(session?.is_super_admin ? [MANAGER_ADMIN_NAV] : [])].map(({ to, label, icon: Icon, testid }) => (
                <NavLink
                  key={to}
                  to={to}
                  end={to === "/"}
                  data-testid={testid}
                  onPointerEnter={() => prefetchRouteData(to, "manager")}
                  onTouchStart={() => prefetchRouteData(to, "manager")}
                  onFocus={() => prefetchRouteData(to, "manager")}
                  onClick={() => setDrawerOpen(false)}
                  className={({ isActive }) =>
                    cn(
                      "flex items-center gap-3 rounded-xl px-3.5 py-3 text-sm font-semibold transition-colors",
                      isActive
                        ? "bg-teal-50 text-teal-800"
                        : "text-slate-600 hover:bg-slate-50 hover:text-slate-900",
                    )
                  }
                >
                  {({ isActive }) => (
                    <>
                      <span
                        className={cn(
                          "flex h-9 w-9 items-center justify-center rounded-lg",
                          isActive ? "bg-teal-100 text-teal-700" : "bg-slate-100 text-slate-500",
                        )}
                      >
                        <Icon className="h-4 w-4" />
                      </span>
                      {label}
                    </>
                  )}
                </NavLink>
              ))}
              <div className="mt-2 border-t border-slate-100 pt-2">
                <button
                  type="button"
                  disabled={backupExporting}
                  onClick={() => void handleExportBackup()}
                  data-testid="export-employees-backup-btn"
                  className="flex w-full items-center gap-3 rounded-xl px-3.5 py-3 text-start text-sm font-semibold text-slate-700 transition-colors hover:bg-teal-50 hover:text-teal-800 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-teal-50 text-teal-700">
                    {backupExporting ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Download className="h-4 w-4" />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">تصدير نسخة احتياطية</span>
                    <span className="block truncate text-[11px] font-normal text-slate-500">
                      تصدير بيانات الموظفين والرواتب
                    </span>
                  </span>
                </button>
              </div>
              <EmployeeLocationStatus open={drawerOpen} />
            </nav>
            <div className="border-t border-slate-100 px-5 py-4 text-[11px] text-slate-400">
              اسحب من حافة الشاشة اليمنى لفتح القائمة، واسحب يميناً لإغلاقها.
            </div>
          </SheetContent>
        </Sheet>
      )}

      <Dialog open={logoutDialogOpen} onOpenChange={setLogoutDialogOpen}>
        <DialogContent className="max-w-sm" data-testid="logout-confirm-dialog">
          <DialogTitle>تأكيد تسجيل الخروج</DialogTitle>
          <DialogDescription>
            {role === "employee"
              ? "سيتم إنهاء جلستك وإيقاف تتبع الموقع الجاري. لإبقاء التتبع أثناء الدوام، ألغِ تسجيل الخروج واترك التطبيق في الخلفية."
              : "سيتم إنهاء جلستك الحالية. هل تريد المتابعة؟"}
          </DialogDescription>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setLogoutDialogOpen(false)}
              data-testid="logout-cancel-btn"
            >
              إلغاء
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                setLogoutDialogOpen(false);
                logout();
              }}
              data-testid="logout-confirm-btn"
            >
              تأكيد تسجيل الخروج
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </header>
  );
}

import { apiGet } from "@/lib/api";
import { currentMonthStr, todayStr } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import type {
  AttendanceRecord,
  DashboardStats,
  DisciplineReport,
  Employee,
  EmployeeCycleSummary,
  EmployeePayrollDueSummary,
  EmployeeProduct,
  EmployeeReport,
  LeaveBalance,
  LeaveRequest,
  Message,
  MessageThread,
  MySalaryDeductionsResponse,
  PayrollItem,
  SalaryDeductionRequest,
  WorkLocation,
} from "@/lib/types";

type UserRole = "manager" | "employee" | null;

const lastPrefetchAt = new Map<string, number>();
const PREFETCH_COOLDOWN_MS = 12_000;

function safePrefetch(key: readonly unknown[], path: string) {
  const cacheKey = JSON.stringify(key);
  const now = Date.now();
  const prev = lastPrefetchAt.get(cacheKey) ?? 0;
  if (now - prev < PREFETCH_COOLDOWN_MS) return;
  lastPrefetchAt.set(cacheKey, now);
  void queryClient
    .prefetchQuery({
      queryKey: key,
      queryFn: () => apiGet(path),
      staleTime: 25_000,
    })
    .catch(() => {
      // Prefetching is purely opportunistic.
    });
}

export function resetPrefetchCooldowns() {
  lastPrefetchAt.clear();
}

export function prefetchRouteData(path: string, role: UserRole) {
  if (!role) return;

  if (role === "employee") {
    switch (path) {
      case "/me":
        safePrefetch(["me", "profile"], "/me/profile");
        safePrefetch(["me", "attendance"], "/me/attendance");
        safePrefetch(["me", "cycles"], "/me/cycles?limit=7");
        break;
      case "/me/leaves":
      case "/me/requests":
        safePrefetch(["me", "leaves"], "/me/leaves");
        safePrefetch(["me", "leave-balance"], "/me/leave-balance");
        safePrefetch(["me", "salary-deductions"], "/me/salary-deductions");
        break;
      case "/me/products":
        safePrefetch(["me", "products", "name", ""], "/me/products");
        break;
      case "/me/log":
        safePrefetch(["me", "cycles"], "/me/cycles?limit=7");
        safePrefetch(["me", "report", "cycle", "current"], "/me/report?cycle=current");
        break;
      case "/me/profile":
        safePrefetch(["me", "profile"], "/me/profile");
        safePrefetch(["me", "cycles"], "/me/cycles?limit=7");
        safePrefetch(["me", "report", "cycle", "current"], "/me/report?cycle=current");
        break;
      case "/me/messages":
        safePrefetch(["me", "messages", "group"], "/me/messages?thread=group");
        break;
    }
    return;
  }

  const month = currentMonthStr();
  const today = todayStr();

  switch (path) {
    case "/":
      safePrefetch(["dashboard"], "/dashboard");
      safePrefetch(["employees"], "/employees");
      safePrefetch(["leaves", "pending"], "/leaves?status=pending");
      break;
    case "/employees":
      safePrefetch(["employees"], "/employees");
      safePrefetch(["locations"], "/locations");
      break;
    case "/attendance":
      safePrefetch(["employees"], "/employees");
      safePrefetch(["attendance", today, "all"], `/attendance?date=${today}`);
      break;
    case "/leaves":
    case "/requests":
      safePrefetch(["leaves"], "/leaves");
      safePrefetch(["salary-deductions"], "/salary-deductions");
      safePrefetch(["employees"], "/employees");
      break;
    case "/payroll":
      safePrefetch(["payroll", month], `/payroll?month=${month}`);
      safePrefetch(["payroll", "due-overview"], "/payroll/due-overview");
      safePrefetch(["employees"], "/employees");
      break;
    case "/discipline":
      safePrefetch(["discipline", month], `/reports/discipline?month=${month}`);
      safePrefetch(["employees"], "/employees");
      break;
    case "/locations":
      safePrefetch(["locations"], "/locations");
      break;
    case "/messages":
      safePrefetch(["message-threads"], "/messages/threads");
      break;
  }
}

export function warmRoleQueries(role: UserRole): () => void {
  if (!role || typeof window === "undefined") return () => {};

  const warm = () => {
    if (role === "employee") {
      void Promise.allSettled([
        queryClient.prefetchQuery({
          queryKey: ["me", "leaves"] as const,
          queryFn: () => apiGet<LeaveRequest[]>("/me/leaves"),
        }),
        queryClient.prefetchQuery({
          queryKey: ["me", "leave-balance"] as const,
          queryFn: () => apiGet<LeaveBalance>("/me/leave-balance"),
        }),
        queryClient.prefetchQuery({
          queryKey: ["me", "salary-deductions"] as const,
          queryFn: () => apiGet<MySalaryDeductionsResponse>("/me/salary-deductions"),
        }),
        queryClient.prefetchQuery({
          queryKey: ["me", "cycles"] as const,
          queryFn: () => apiGet<EmployeeCycleSummary[]>("/me/cycles?limit=7"),
        }),
        queryClient.prefetchQuery({
          queryKey: ["me", "report", "cycle", "current"] as const,
          queryFn: () => apiGet<EmployeeReport>("/me/report?cycle=current"),
        }),
        queryClient.prefetchQuery({
          queryKey: ["me", "products", "name", ""] as const,
          queryFn: () => apiGet<EmployeeProduct[]>("/me/products"),
        }),
      ]);
      return;
    }

    const month = currentMonthStr();
    const today = todayStr();
    void Promise.allSettled([
      queryClient.prefetchQuery({
        queryKey: ["dashboard"] as const,
        queryFn: () => apiGet<DashboardStats>("/dashboard"),
      }),
      queryClient.prefetchQuery({
        queryKey: ["employees"] as const,
        queryFn: () => apiGet<Employee[]>("/employees"),
      }),
      queryClient.prefetchQuery({
        queryKey: ["leaves"] as const,
        queryFn: () => apiGet<LeaveRequest[]>("/leaves"),
      }),
      queryClient.prefetchQuery({
        queryKey: ["salary-deductions"] as const,
        queryFn: () => apiGet<SalaryDeductionRequest[]>("/salary-deductions"),
      }),
      queryClient.prefetchQuery({
        queryKey: ["attendance", today, "all"] as const,
        queryFn: () => apiGet<AttendanceRecord[]>(`/attendance?date=${today}`),
      }),
      queryClient.prefetchQuery({
        queryKey: ["payroll", month] as const,
        queryFn: () => apiGet<PayrollItem[]>(`/payroll?month=${month}`),
      }),
      queryClient.prefetchQuery({
        queryKey: ["payroll", "due-overview"] as const,
        queryFn: () => apiGet<EmployeePayrollDueSummary[]>("/payroll/due-overview"),
      }),
      queryClient.prefetchQuery({
        queryKey: ["discipline", month] as const,
        queryFn: () => apiGet<DisciplineReport>(`/reports/discipline?month=${month}`),
      }),
      queryClient.prefetchQuery({
        queryKey: ["locations"] as const,
        queryFn: () => apiGet<WorkLocation[]>("/locations"),
      }),
      queryClient.prefetchQuery({
        queryKey: ["message-threads"] as const,
        queryFn: () => apiGet<MessageThread[]>("/messages/threads"),
      }),
    ]);
  };

  const idleWin = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  if (typeof idleWin.requestIdleCallback === "function") {
    const id = idleWin.requestIdleCallback(warm, { timeout: 1_200 });
    return () => idleWin.cancelIdleCallback?.(id);
  }
  const timer = globalThis.setTimeout(warm, 350);
  return () => globalThis.clearTimeout(timer);
}

// Keep unused type imports referenced cleanly for strict TS checks if needed.
export type _PrefetchTypes = Message;

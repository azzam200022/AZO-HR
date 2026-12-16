import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import {
  CalendarCheck2,
  CalendarDays,
  Clock3,
  History,
  Search,
  Trash2,
} from "lucide-react";
import { apiDelete, apiGet, getApiOrigin } from "@/lib/api";
import { errorText, fmtDate, formatNumber, todayStr } from "@/lib/format";
import {
  consumedLeaveDays,
  leaveConsumptionState,
  leaveDayCount,
  type LeaveConsumptionState,
} from "@/lib/leave-date-range";
import {
  LEAVE_STATUS_LABELS,
  LEAVE_TYPE_LABELS,
  type Employee,
  type EmployeeReport,
  type LeaveRequest,
  type LeaveStatus,
  type SalaryDeductionRequest,
  type TodayResponse,
} from "@/lib/types";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  EmptyState,
  FadeIn,
  LeaveReviewButtons,
  LoadingBlock,
  PageHeader,
  StatusBadge,
} from "@/components/shared";
import EmployeeAvatar from "@/components/EmployeeAvatar";
import SalaryDeductionAdminTab from "@/components/SalaryDeductionAdminTab";
import { cn } from "@/lib/utils";

const TABS: { value: string; label: string }[] = [
  { value: "pending", label: "المعلقة" },
  { value: "approved", label: "المقبولة" },
  { value: "rejected", label: "المرفوضة" },
  { value: "all", label: "الكل" },
];

const TYPE_FILTER_LABELS: Record<string, string> = {
  all: "كل الأنواع",
  annual: "سنوية",
  sick: "مرضية",
  unpaid: "بدون راتب",
};

const STATUS_TONE: Record<LeaveStatus, "amber" | "green" | "red"> = {
  pending: "amber",
  approved: "green",
  rejected: "red",
};

const CONSUMPTION_BADGE: Record<
  LeaveConsumptionState,
  { label: string; tone: "green" | "amber" | "indigo" }
> = {
  consumed: { label: "مستهلكة", tone: "green" },
  active: { label: "جارية الآن", tone: "amber" },
  upcoming: { label: "مقبولة قادمة", tone: "indigo" },
};

const dayCount = (leave: LeaveRequest) => leaveDayCount(leave.start_date, leave.end_date);

const dateRangeLabel = (leave: LeaveRequest) =>
  leave.start_date === leave.end_date
    ? fmtDate(leave.start_date)
    : `${fmtDate(leave.start_date)} ← ${fmtDate(leave.end_date)}`;

const consumptionState = (leave: LeaveRequest, today: string) =>
  leaveConsumptionState(leave.start_date, leave.end_date, today);

const consumedDaysInLeave = (leave: LeaveRequest, today: string) =>
  consumedLeaveDays(leave.start_date, leave.end_date, today);

export default function Leaves() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const section: "leaves" | "deductions" =
    searchParams.get("tab") === "deductions" ? "deductions" : "leaves";
  const handleSectionChange = (value: string) => {
    const next = value === "deductions" ? "deductions" : "leaves";
    setSearchParams(next === "deductions" ? { tab: "deductions" } : {}, { replace: true });
  };
  const [tab, setTab] = useState("pending");
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [historyEmployeeId, setHistoryEmployeeId] = useState<string | null>(null);

  const leavesQuery = useQuery({
    queryKey: ["leaves"],
    queryFn: () => apiGet<LeaveRequest[]>("/leaves"),
  });
  const pendingDeductionsQuery = useQuery({
    queryKey: ["salary-deductions"],
    queryFn: () => apiGet<SalaryDeductionRequest[]>("/salary-deductions"),
  });
  const employeesQuery = useQuery({
    queryKey: ["employees"],
    queryFn: () => apiGet<Employee[]>("/employees"),
  });
  const todayQuery = useQuery({
    queryKey: ["today"],
    queryFn: () => apiGet<TodayResponse>("/today"),
    staleTime: 60_000,
  });
  const reportQuery = useQuery({
    queryKey: ["employees", historyEmployeeId, "report", "current"],
    enabled: historyEmployeeId !== null,
    queryFn: () =>
      apiGet<EmployeeReport>(
        `/employees/${encodeURIComponent(historyEmployeeId!)}/report?cycle=current`,
      ),
  });

  const leaves = leavesQuery.data ?? [];
  const employees = employeesQuery.data ?? [];
  const serverToday = todayQuery.data?.today ?? todayStr();

  const employeeById = (id: string) => employees.find((e) => e.id === id);
  const employeeName = (id: string) => employeeById(id)?.name ?? "—";

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiDelete(`/leaves/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["leaves"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      queryClient.invalidateQueries({ queryKey: ["employees"] });
      queryClient.invalidateQueries({ queryKey: ["payroll"] });
      toast.success("تم حذف الطلب");
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const filtered = leaves.filter((leave) => {
    const emp = employeeById(leave.employee_id);
    const matchesTab = tab === "all" || leave.status === tab;
    const matchesType = typeFilter === "all" || leave.leave_type === typeFilter;
    const term = search.trim().toLowerCase();
    const matchesSearch =
      !term ||
      (emp?.name ?? "").toLowerCase().includes(term) ||
      (emp?.job_title ?? "").toLowerCase().includes(term) ||
      (leave.reason ?? "").toLowerCase().includes(term) ||
      (leave.manager_note ?? "").toLowerCase().includes(term);
    return matchesTab && matchesType && matchesSearch;
  });

  const pendingCount = leaves.filter((l) => l.status === "pending").length;
  const pendingDeductionCount = (pendingDeductionsQuery.data ?? []).filter((d) => d.status === "pending").length;
  const approvedAll = leaves.filter((l) => l.status === "approved");
  const approvedDaysTotal = approvedAll.reduce((sum, l) => sum + dayCount(l), 0);
  const filteredDaysTotal = filtered.reduce((sum, l) => sum + dayCount(l), 0);

  const historyEmployee = historyEmployeeId
    ? (employeeById(historyEmployeeId) ?? reportQuery.data?.employee)
    : undefined;
  const historyBalance = reportQuery.data?.balance;
  const historyApprovedLeaves = historyEmployeeId
    ? leaves
        .filter((l) => l.employee_id === historyEmployeeId && l.status === "approved")
        .sort(
          (a, b) =>
            b.start_date.localeCompare(a.start_date) || b.created_at.localeCompare(a.created_at),
        )
    : [];
  const historyApprovedDaysTotal = historyApprovedLeaves.reduce((sum, l) => sum + dayCount(l), 0);
  const historyConsumedDaysTotal = historyApprovedLeaves.reduce(
    (sum, l) => sum + consumedDaysInLeave(l, serverToday),
    0,
  );
  const historyConsumedRequestsCount = historyApprovedLeaves.filter(
    (l) => l.start_date <= serverToday,
  ).length;

  return (
    <FadeIn>
      <PageHeader
        title="إدارة الطلبات"
        description="مراجعة طلبات الإجازة وطلبات الاستقطاع من الراتب والموافقة عليها أو رفضها."
        testid="leaves-title"
      />

      <Tabs value={section} onValueChange={handleSectionChange} className="mb-5">
        <TabsList className="flex-wrap" data-testid="requests-section-tabs">
          <TabsTrigger value="leaves" data-testid="requests-tab-leaves">
            طلبات الإجازة{pendingCount > 0 ? ` (${formatNumber(pendingCount)})` : ""}
          </TabsTrigger>
          <TabsTrigger value="deductions" data-testid="requests-tab-deductions">
            طلبات الاستقطاع من الراتب
            {pendingDeductionCount > 0 ? ` (${formatNumber(pendingDeductionCount)})` : ""}
          </TabsTrigger>
        </TabsList>
      </Tabs>

      {section === "deductions" ? (
        <SalaryDeductionAdminTab employees={employees} />
      ) : (
        <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative min-w-56 flex-1">
          <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ابحث باسم الموظف أو المسمى الوظيفي أو السبب..."
            className="ps-9"
            data-testid="leaves-search-input"
          />
        </div>
        <Select value={typeFilter} onValueChange={(value: string) => setTypeFilter(value)}>
          <SelectTrigger className="w-44" data-testid="leaves-type-filter">
            <SelectValue>{(v: string) => TYPE_FILTER_LABELS[v] ?? "كل الأنواع"}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">كل الأنواع</SelectItem>
            <SelectItem value="annual">سنوية</SelectItem>
            <SelectItem value="sick">مرضية</SelectItem>
            <SelectItem value="unpaid">بدون راتب</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <Tabs value={tab} onValueChange={(value: string) => setTab(value)} className="mb-4">
        <TabsList data-testid="leaves-tabs" className="flex-wrap">
          {TABS.map((t) => {
            const count =
              t.value === "all"
                ? leaves.length
                : leaves.filter((l) => l.status === t.value).length;
            return (
              <TabsTrigger key={t.value} value={t.value} data-testid={`leave-tab-${t.value}`}>
                {t.label}
                {count > 0 ? ` (${formatNumber(count)})` : ""}
              </TabsTrigger>
            );
          })}
        </TabsList>
      </Tabs>

      <div className="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-xs">
          <p className="flex items-center gap-1.5 text-xs text-slate-500">
            <Clock3 className="h-3.5 w-3.5" />
            طلبات معلقة
          </p>
          <p
            className="text-lg font-bold tabular-nums text-amber-700"
            data-testid="leaves-pending-count"
          >
            {formatNumber(pendingCount)}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-xs">
          <p className="flex items-center gap-1.5 text-xs text-slate-500">
            <CalendarCheck2 className="h-3.5 w-3.5" />
            إجازات موافق عليها
          </p>
          <p
            className="text-lg font-bold tabular-nums text-emerald-700"
            data-testid="leaves-approved-count"
          >
            {formatNumber(approvedAll.length)}
          </p>
          <p className="mt-0.5 text-[11px] tabular-nums text-slate-500">
            إجمالي {formatNumber(approvedDaysTotal)} يوم
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-xs">
          <p className="flex items-center gap-1.5 text-xs text-slate-500">
            <CalendarDays className="h-3.5 w-3.5" />
            المعروض حالياً
          </p>
          <p
            className="text-lg font-bold tabular-nums text-slate-900"
            data-testid="leaves-shown-count"
          >
            {formatNumber(filtered.length)}
          </p>
          <p className="mt-0.5 text-[11px] tabular-nums text-slate-500">
            {formatNumber(filteredDaysTotal)} يوم في القائمة
          </p>
        </div>
      </div>

      {leavesQuery.isLoading ? (
        <LoadingBlock className="h-64" />
      ) : leaves.length === 0 ? (
        <EmptyState
          title="لا توجد طلبات إجازة"
          description="ستظهر طلبات الإجازة المقدمة من الموظفين هنا."
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          title="لا توجد نتائج مطابقة"
          description="جرّب تغيير عبارة البحث أو فلتر النوع أو تبويب الحالة."
        />
      ) : (
        <>
          {/* Mobile card list (zero horizontal scrolling, matching Discipline & Attendance) */}
          <div className="grid gap-3 md:hidden" data-testid="leaves-mobile-list">
            {filtered.map((leave) => {
              const emp = employeeById(leave.employee_id);
              const empName = emp?.name ?? "—";
              return (
                <div
                  key={leave.id}
                  className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs"
                  data-testid={`leave-card-${leave.id}`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <EmployeeAvatar
                        name={empName}
                        photoUrl={
                          emp?.has_photo
                            ? `${getApiOrigin()}/api/employees/${emp.id}/photo`
                            : undefined
                        }
                        testId={`leave-mobile-avatar-${leave.id}`}
                      />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-bold text-slate-900">{empName}</p>
                        <p className="truncate text-xs text-slate-500">{emp?.job_title || "—"}</p>
                      </div>
                    </div>
                    <StatusBadge
                      tone={STATUS_TONE[leave.status]}
                      label={LEAVE_STATUS_LABELS[leave.status]}
                      testid={`leave-mobile-status-${leave.id}`}
                    />
                  </div>

                  <div className="mt-3 grid grid-cols-3 gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs">
                    <div>
                      <span className="block text-[11px] text-slate-500">النوع</span>
                      <span className="font-semibold text-slate-800">
                        {LEAVE_TYPE_LABELS[leave.leave_type]}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[11px] text-slate-500">الفترة</span>
                      <span className="font-semibold tabular-nums text-slate-800">
                        {dateRangeLabel(leave)}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[11px] text-slate-500">الأيام</span>
                      <span className="font-bold tabular-nums text-teal-700">
                        {formatNumber(dayCount(leave))} يوم
                      </span>
                    </div>
                  </div>

                  {(leave.reason || leave.manager_note) && (
                    <div className="mt-2.5 space-y-1 text-xs text-slate-600">
                      {leave.reason && (
                        <p>
                          <span className="font-semibold text-slate-700">السبب: </span>
                          {leave.reason}
                        </p>
                      )}
                      {leave.manager_note && (
                        <p className="text-slate-500">
                          <span className="font-semibold text-slate-600">ملاحظة المدير: </span>
                          {leave.manager_note}
                        </p>
                      )}
                    </div>
                  )}

                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setHistoryEmployeeId(leave.employee_id)}
                      data-testid={`leave-mobile-history-btn-${leave.id}`}
                    >
                      <History className="h-4 w-4" />
                      سجل الإجازات
                    </Button>
                    <div className="flex items-center gap-1.5">
                      {leave.status === "pending" ? (
                        <LeaveReviewButtons
                          leave={{ ...leave, employee_name: empName }}
                          testidPrefix="leave-mobile"
                        />
                      ) : (
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          className="text-red-600 hover:text-red-700"
                          onClick={() => deleteMutation.mutate(leave.id)}
                          data-testid={`leave-mobile-delete-btn-${leave.id}`}
                          title="حذف"
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Compact desktop table without horizontal scrolling */}
          <div className="hidden rounded-2xl border border-slate-200 bg-white shadow-xs md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>الموظف</TableHead>
                  <TableHead>النوع والفترة</TableHead>
                  <TableHead>السبب والملاحظة</TableHead>
                  <TableHead>الحالة</TableHead>
                  <TableHead className="text-end">إجراءات</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((leave) => {
                  const emp = employeeById(leave.employee_id);
                  const empName = emp?.name ?? "—";
                  return (
                    <TableRow key={leave.id} data-testid={`leave-row-${leave.id}`}>
                      <TableCell>
                        <div className="flex items-center gap-3">
                          <EmployeeAvatar
                            name={empName}
                            photoUrl={
                              emp?.has_photo
                                ? `${getApiOrigin()}/api/employees/${emp.id}/photo`
                                : undefined
                            }
                            testId={`leave-avatar-${leave.id}`}
                          />
                          <div>
                            <p className="text-sm font-semibold text-slate-900">{empName}</p>
                            <p className="text-xs text-slate-500">{emp?.job_title || "—"}</p>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="space-y-0.5 text-xs tabular-nums">
                          <p className="font-semibold text-slate-800">
                            <span>{LEAVE_TYPE_LABELS[leave.leave_type]}</span>
                            <span className="ms-2 font-bold text-teal-700">
                              • {formatNumber(dayCount(leave))} يوم
                            </span>
                          </p>
                          <p className="text-[11px] text-slate-500">{dateRangeLabel(leave)}</p>
                        </div>
                      </TableCell>
                      <TableCell className="max-w-56">
                        <div className="space-y-0.5 text-xs">
                          <p className="truncate text-slate-700">{leave.reason || "—"}</p>
                          {leave.manager_note && (
                            <p className="truncate text-[11px] text-slate-500">
                              ملاحظة: {leave.manager_note}
                            </p>
                          )}
                        </div>
                      </TableCell>
                      <TableCell>
                        <StatusBadge
                          tone={STATUS_TONE[leave.status]}
                          label={LEAVE_STATUS_LABELS[leave.status]}
                          testid={`leave-status-${leave.id}`}
                        />
                      </TableCell>
                      <TableCell className="text-end">
                        <div className="flex items-center justify-end gap-1.5">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setHistoryEmployeeId(leave.employee_id)}
                            data-testid={`leave-history-btn-${leave.id}`}
                          >
                            <History className="h-4 w-4" />
                            سجل الإجازات
                          </Button>
                          {leave.status === "pending" ? (
                            <LeaveReviewButtons leave={{ ...leave, employee_name: empName }} />
                          ) : (
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              className="text-red-600 hover:text-red-700"
                              onClick={() => deleteMutation.mutate(leave.id)}
                              data-testid={`leave-delete-btn-${leave.id}`}
                              title="حذف"
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </>
      )}

        </>
      )}

      {/* Employee Approved & Consumed Leaves History Dialog */}
      <Dialog
        open={historyEmployeeId !== null}
        onOpenChange={(open) => !open && setHistoryEmployeeId(null)}
      >
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] max-w-xl overflow-y-auto overscroll-y-contain"
          data-testid="leave-history-dialog"
        >
          <DialogHeader>
            <DialogTitle>
              سجل الإجازات المقبولة والمستهلكة: {historyEmployee?.name ?? employeeName(historyEmployeeId ?? "")}
            </DialogTitle>
            <DialogDescription>
              جميع الإجازات التي تمت الموافقة عليها واستهلكها الموظف مع رصيد الدورة الحالية.
            </DialogDescription>
          </DialogHeader>

          {historyEmployeeId && (
            <div className="space-y-4">
              <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                <div className="flex min-w-0 items-center gap-3">
                  <EmployeeAvatar
                    name={historyEmployee?.name ?? "—"}
                    photoUrl={
                      historyEmployee?.has_photo
                        ? `${getApiOrigin()}/api/employees/${historyEmployee.id}/photo`
                        : undefined
                    }
                    size="md"
                  />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold text-slate-900">
                      {historyEmployee?.name ?? "—"}
                    </p>
                    <p className="truncate text-xs text-slate-600">
                      {historyEmployee?.job_title || "—"}
                    </p>
                    {historyBalance && (
                      <p className="mt-1 text-[11px] tabular-nums text-slate-500" dir="ltr">
                        الدورة الحالية: {fmtDate(historyBalance.cycle_start)} ←{" "}
                        {fmtDate(historyBalance.cycle_end)}
                      </p>
                    )}
                  </div>
                </div>
                <div className="text-end">
                  <p className="text-[11px] text-slate-500">المستهلكة فعلياً</p>
                  <p className="text-lg font-bold tabular-nums text-emerald-700">
                    {formatNumber(historyConsumedRequestsCount)} إجازة
                  </p>
                </div>
              </section>

              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <p className="text-[11px] text-slate-500">إجمالي المقبولة</p>
                  <p
                    className="mt-1 text-sm font-bold tabular-nums text-slate-900"
                    data-testid="leave-history-approved-count"
                  >
                    {formatNumber(historyApprovedLeaves.length)} طلب
                  </p>
                </div>
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3">
                  <p className="text-[11px] text-emerald-700">الأيام المستهلكة</p>
                  <p
                    className="mt-1 text-sm font-bold tabular-nums text-emerald-800"
                    data-testid="leave-history-consumed-days"
                  >
                    {formatNumber(historyConsumedDaysTotal)} يوم
                  </p>
                  <p className="mt-0.5 text-[10px] tabular-nums text-emerald-700/80">
                    من {formatNumber(historyApprovedDaysTotal)} يوم مقبول
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <p className="text-[11px] text-slate-500">مستهلك بالدورة</p>
                  <p
                    className="mt-1 text-sm font-bold tabular-nums text-teal-700"
                    data-testid="leave-history-cycle-used"
                  >
                    {reportQuery.isLoading
                      ? "..."
                      : historyBalance
                        ? `${formatNumber(historyBalance.used)} / ${formatNumber(historyBalance.quota)}`
                        : "—"}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <p className="text-[11px] text-slate-500">المتبقي بالدورة</p>
                  <p
                    className="mt-1 text-sm font-bold tabular-nums text-slate-900"
                    data-testid="leave-history-cycle-remaining"
                  >
                    {reportQuery.isLoading
                      ? "..."
                      : historyBalance
                        ? formatNumber(historyBalance.remaining)
                        : "—"}
                  </p>
                </div>
              </div>

              <div className="space-y-2.5" data-testid="leave-history-list">
                {historyApprovedLeaves.length === 0 ? (
                  <EmptyState
                    title="لا توجد إجازات مقبولة أو مستهلكة"
                    description="لم تتم الموافقة على أي إجازة لهذا الموظف بعد."
                  />
                ) : (
                  historyApprovedLeaves.map((item) => {
                    const state = consumptionState(item, serverToday);
                    const badge = CONSUMPTION_BADGE[state];
                    const inCurrentCycle =
                      historyBalance &&
                      item.start_date >= historyBalance.cycle_start &&
                      item.start_date <= historyBalance.cycle_end;
                    return (
                      <div
                        key={item.id}
                        className={cn(
                          "rounded-xl border border-slate-200 bg-white p-3 text-xs",
                          state === "consumed" && "border-emerald-200/80 bg-emerald-50/20",
                        )}
                        data-testid={`leave-history-item-${item.id}`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-bold text-slate-900">
                              {LEAVE_TYPE_LABELS[item.leave_type]}
                            </span>
                            <StatusBadge tone={badge.tone} label={badge.label} />
                            {inCurrentCycle && (
                              <span className="rounded-full bg-teal-50 px-2 py-0.5 text-[10px] font-semibold text-teal-700">
                                الدورة الحالية
                              </span>
                            )}
                          </div>
                          <span className="font-bold tabular-nums text-slate-800">
                            {formatNumber(dayCount(item))} يوم
                          </span>
                        </div>

                        <p className="mt-1.5 tabular-nums text-slate-600">{dateRangeLabel(item)}</p>

                        {item.reason && (
                          <p className="mt-1.5 text-slate-600">
                            <span className="font-semibold text-slate-700">السبب: </span>
                            {item.reason}
                          </p>
                        )}
                        {item.manager_note && (
                          <p className="mt-1 text-slate-500">
                            <span className="font-semibold text-slate-600">ملاحظة المدير: </span>
                            {item.manager_note}
                          </p>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setHistoryEmployeeId(null)}
              data-testid="leave-history-close-btn"
            >
              إغلاق
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </FadeIn>
  );
}

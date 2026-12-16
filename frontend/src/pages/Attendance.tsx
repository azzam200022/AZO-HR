import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { FileText, Plus, Search, Trash2 } from "lucide-react";
import { apiDelete, apiGet, apiPost, getApiOrigin } from "@/lib/api";
import { durationLabel, errorText, fmtDate, formatNumber, lateLabel, todayStr } from "@/lib/format";
import { resolveActiveCycleSelection, type CycleMode } from "@/lib/employee-cycles";
import {
  ATTENDANCE_STATUS_LABELS,
  type AttendanceRecord,
  type AttendanceStatus,
  type Employee,
  type EmployeeCycleSummary,
  type EmployeeReport,
  type TodayResponse,
} from "@/lib/types";
import { CycleSwitcher } from "@/components/CycleSwitcher";
import EmployeeAvatar from "@/components/EmployeeAvatar";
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
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  ConfirmDeleteDialog,
  EmptyState,
  FadeIn,
  LoadingBlock,
  PageHeader,
  StatusBadge,
} from "@/components/shared";

const attendanceTone = (status: AttendanceStatus): "green" | "red" | "indigo" | "slate" =>
  status === "present"
    ? "green"
    : status === "absent"
      ? "red"
      : status === "leave"
        ? "indigo"
        : "slate";

export default function Attendance() {
  const queryClient = useQueryClient();
  const [dateFilter, setDateFilter] = useState(todayStr());
  const [employeeFilter, setEmployeeFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [viewMode, setViewMode] = useState<"day" | "cycle">("day");
  const [cycleFilter, setCycleFilter] = useState<CycleMode>("current");
  const [selectedPreviousStart, setSelectedPreviousStart] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const [detailsFor, setDetailsFor] = useState<AttendanceRecord | null>(null);
  const [deleting, setDeleting] = useState<AttendanceRecord | null>(null);
  const [form, setForm] = useState({
    employee_id: "",
    date: todayStr(),
    check_in: "09:00",
    check_out: "17:00",
  });
  const [followsToday, setFollowsToday] = useState(true);

  const todayQuery = useQuery({
    queryKey: ["dashboard", "today"],
    queryFn: () => apiGet<TodayResponse>("/dashboard/today"),
    refetchInterval: 60_000,
  });
  const serverToday = todayQuery.data?.today;

  useEffect(() => {
    if (followsToday && serverToday) {
      setDateFilter(serverToday);
    }
  }, [followsToday, serverToday]);

  const employeesQuery = useQuery({
    queryKey: ["employees"],
    queryFn: () => apiGet<Employee[]>("/employees"),
  });
  const employees = employeesQuery.data ?? [];
  const employeeCyclesQuery = useQuery({
    queryKey: ["attendance", "employee-cycles", employeeFilter],
    enabled: viewMode === "cycle" && employeeFilter !== "all",
    queryFn: () =>
      apiGet<EmployeeCycleSummary[]>(`/employees/${encodeURIComponent(employeeFilter)}/cycles?limit=7`),
  });
  const cycleSelection = resolveActiveCycleSelection(
    employeeCyclesQuery.data,
    cycleFilter,
    selectedPreviousStart,
  );
  const targetCycleStart = cycleSelection.activeCycle?.cycle_start ?? "";
  const cycleQuery = useQuery({
    queryKey: [
      "attendance",
      "employee-cycle-report",
      employeeFilter,
      cycleSelection.activeMode,
      targetCycleStart,
    ],
    enabled: viewMode === "cycle" && employeeFilter !== "all",
    queryFn: () =>
      apiGet<EmployeeReport>(
        cycleSelection.activeMode === "previous" && targetCycleStart
          ? `/employees/${encodeURIComponent(employeeFilter)}/report?cycle_start=${encodeURIComponent(targetCycleStart)}`
          : `/employees/${encodeURIComponent(employeeFilter)}/report?cycle=current`,
      ),
  });
  const cycleReport = cycleQuery.data;

  const recordsQuery = useQuery({
    queryKey: ["attendance", dateFilter, employeeFilter],
    enabled: viewMode === "day",
    queryFn: () => {
      const params = new URLSearchParams();
      if (dateFilter) params.set("date", dateFilter);
      if (employeeFilter !== "all") params.set("employee_id", employeeFilter);
      return apiGet<AttendanceRecord[]>(`/attendance?${params.toString()}`);
    },
  });
  const records =
    viewMode === "cycle" ? cycleReport?.attendance.records ?? [] : recordsQuery.data ?? [];
  const recordsLoading = viewMode === "cycle" ? cycleQuery.isLoading : recordsQuery.isLoading;
  const recordsError = viewMode === "cycle" && cycleQuery.isError;

  const employeeById = (id: string) => employees.find((e) => e.id === id);
  const employeeName = (id: string) => employeeById(id)?.name ?? "—";

  const filteredRecords = records.filter((rec) => {
    const emp = employeeById(rec.employee_id);
    const matchesStatus = statusFilter === "all" || rec.status === statusFilter;
    const term = search.trim().toLowerCase();
    const matchesSearch =
      !term ||
      (emp?.name ?? "").toLowerCase().includes(term) ||
      (emp?.job_title ?? "").toLowerCase().includes(term) ||
      rec.date.includes(term);
    return matchesStatus && matchesSearch;
  });

  const activeDetailsRecord = detailsFor
    ? (records.find((r) => r.id === detailsFor.id) ?? detailsFor)
    : null;
  const detailsEmployee = activeDetailsRecord
    ? employeeById(activeDetailsRecord.employee_id)
    : undefined;

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["attendance"] });
    queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    queryClient.invalidateQueries({ queryKey: ["payroll"] });
  };

  const addMutation = useMutation({
    mutationFn: () => apiPost<AttendanceRecord>("/attendance", form),
    onSuccess: () => {
      invalidate();
      setAddOpen(false);
      toast.success("تمت إضافة سجل الحضور");
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiDelete(`/attendance/${id}`),
    onSuccess: () => {
      invalidate();
      setDeleting(null);
      setDetailsFor(null);
      toast.success("تم حذف السجل");
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const activeCount = employees.filter((e) => e.status === "active").length;
  // The attendance rate only means something for a single day — without a date filter the
  // list spans many days and the ratio would exceed 100%.
  const rate =
    viewMode === "day" && dateFilter && activeCount > 0
      ? Math.round((records.filter((r) => r.date === dateFilter && r.status === "present" && r.check_in).length / activeCount) * 100)
      : null;

  const openAdd = () => {
    const firstActive = employees.find((e) => e.status === "active");
    setForm((f) => ({ ...f, employee_id: firstActive?.id ?? "" }));
    setAddOpen(true);
  };

  const renderDelaySummary = (rec: AttendanceRecord) => {
    if (rec.status !== "present") {
      return <span className="text-xs text-slate-400">—</span>;
    }
    const totalDelay = rec.late_minutes + rec.away_minutes;
    if (totalDelay > 0 || (rec.away_intervals?.length ?? 0) > 0) {
      return (
        <span className="text-xs font-semibold tabular-nums text-rose-700">
          تأخير {lateLabel(totalDelay)}
          {rec.away_minutes > 0 && ` (منها ${lateLabel(rec.away_minutes)} خارج الموقع)`}
        </span>
      );
    }
    return <span className="text-xs font-medium text-emerald-700">في الوقت</span>;
  };

  return (
    <FadeIn>
      <PageHeader
        title="سجل الحضور والانصراف"
        description="عرض الحضور اليومي أو كامل دورة الموظف الشهرية، مع إضافة سجلات يدوية."
        testid="attendance-title"
        action={
          <Button onClick={openAdd} data-testid="add-attendance-btn">
            <Plus className="h-4 w-4" />
            تسجيل يدوي
          </Button>
        }
      />

      <div className="mb-3 flex flex-wrap items-center gap-2" role="group" aria-label="نوع عرض الحضور" data-testid="attendance-view-switcher">
        <Button
          type="button"
          variant={viewMode === "day" ? "default" : "outline"}
          aria-pressed={viewMode === "day"}
          onClick={() => setViewMode("day")}
          data-testid="attendance-view-day"
        >
          عرض يوم محدد
        </Button>
        <Button
          type="button"
          variant={viewMode === "cycle" ? "default" : "outline"}
          aria-pressed={viewMode === "cycle"}
          disabled={employeeFilter === "all"}
          onClick={() => setViewMode("cycle")}
          data-testid="attendance-view-cycle"
        >
          دورة الموظف الشهرية
        </Button>
        {employeeFilter === "all" && (
          <span className="text-xs text-slate-500">اختر موظفًا لعرض دورته الشهرية.</span>
        )}
      </div>

      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="relative min-w-52 flex-1">
          <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ابحث باسم الموظف أو التاريخ..."
            className="ps-9"
            data-testid="attendance-search-input"
          />
        </div>
        {viewMode === "day" && (
          <div className="space-y-1">
            <Label className="text-xs text-slate-500">التاريخ</Label>
            <Input
              type="date"
              value={dateFilter}
              onChange={(e) => {
                const selectedDate = e.target.value;
                setDateFilter(selectedDate);
                setFollowsToday(selectedDate === (serverToday ?? todayStr()));
              }}
              className="w-40"
              data-testid="attendance-date-input"
            />
          </div>
        )}
        <div className="space-y-1">
          <Label className="text-xs text-slate-500">الموظف</Label>
          <Select
            value={employeeFilter}
            onValueChange={(value: string) => {
              setEmployeeFilter(value);
              setCycleFilter("current");
              setViewMode(value === "all" ? "day" : "cycle");
            }}
          >
            <SelectTrigger className="w-44" data-testid="attendance-employee-filter">
              <SelectValue>
                {(v: string) => (v === "all" ? "كل الموظفين" : employeeName(v))}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">كل الموظفين</SelectItem>
              {employees.map((emp) => (
                <SelectItem key={emp.id} value={emp.id}>
                  {emp.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label className="text-xs text-slate-500">الحالة</Label>
          <Select value={statusFilter} onValueChange={(value: string) => setStatusFilter(value)}>
            <SelectTrigger className="w-36" data-testid="attendance-status-filter">
              <SelectValue>
                {(v: string) =>
                  v === "all" ? "كل الحالات" : ATTENDANCE_STATUS_LABELS[v as AttendanceStatus]
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">كل الحالات</SelectItem>
              <SelectItem value="present">حضور</SelectItem>
              <SelectItem value="absent">غياب</SelectItem>
              <SelectItem value="leave">إجازة</SelectItem>
              <SelectItem value="holiday">عطلة</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {viewMode === "cycle" && employeeFilter !== "all" && (
          <div className="space-y-1">
            <Label className="text-xs text-slate-500">الدورة الشهرية</Label>
            <CycleSwitcher
              cycles={employeeCyclesQuery.data}
              mode={cycleFilter}
              selectedPreviousStart={selectedPreviousStart}
              onModeChange={setCycleFilter}
              onPreviousCycleChange={setSelectedPreviousStart}
              isLoading={employeeCyclesQuery.isLoading}
              hasError={employeeCyclesQuery.isError}
              testidPrefix="attendance-cycle"
              allowPreviousClickWhenEmpty
              onNoPreviousClick={() => {
                if (employeeCyclesQuery.isError) {
                  toast.error(
                    "تعذّر التحقق من دورات الموظف السابقة. تحقق من الاتصال وحاول مرة أخرى.",
                  );
                  return;
                }
                toast.info("هذا الموظف لا يملك دورات سابقة");
              }}
            />
          </div>
        )}
      </div>

      <div className="mb-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-xs">
          <p className="text-xs text-slate-500">السجلات المعروضة</p>
          <p className="text-lg font-bold tabular-nums text-slate-900" data-testid="attendance-shown-count">
            {formatNumber(filteredRecords.length)}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-xs">
          <p className="text-xs text-slate-500">
            {viewMode === "cycle" ? "فترة الدورة المعروضة" : "نسبة حضور اليوم المحدد"}
          </p>
          <p className="text-sm font-bold tabular-nums text-teal-700" data-testid="attendance-rate">
            {viewMode === "cycle"
              ? cycleReport?.attendance.cycle_start && cycleReport.attendance.cycle_end
                ? `${fmtDate(cycleReport.attendance.cycle_start)} — ${fmtDate(cycleReport.attendance.cycle_end)}`
                : "—"
              : rate === null
                ? "—"
                : `${formatNumber(rate)}%`}
          </p>
        </div>
      </div>

      {recordsLoading ? (
        <LoadingBlock className="h-64" />
      ) : recordsError ? (
        <EmptyState title="تعذّر تحميل سجل الدورة" description="تحقق من الاتصال ثم أعد المحاولة." />
      ) : records.length === 0 ? (
        <EmptyState title="لا توجد سجلات حضور" description="جرّب تغيير الفلتر أو أضف سجلاً يدوياً." />
      ) : filteredRecords.length === 0 ? (
        <EmptyState
          title="لا توجد نتائج مطابقة"
          description="جرّب تغيير عبارة البحث أو فلتر الحالة."
        />
      ) : (
        <>
          {/* Mobile card list (zero horizontal scrolling, matching Employees & Payroll) */}
          <div className="grid gap-3 md:hidden" data-testid="attendance-mobile-list">
            {filteredRecords.map((rec) => {
              const emp = employeeById(rec.employee_id);
              return (
                <div
                  key={rec.id}
                  className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs"
                  data-testid={`attendance-card-${rec.id}`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <EmployeeAvatar
                        name={emp?.name ?? "—"}
                        photoUrl={
                          emp?.has_photo
                            ? `${getApiOrigin()}/api/employees/${emp.id}/photo`
                            : undefined
                        }
                        testId={`attendance-mobile-avatar-${rec.id}`}
                      />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-bold text-slate-900">
                          {emp?.name ?? "—"}
                        </p>
                        <p className="mt-0.5 text-xs tabular-nums text-slate-500">
                          {fmtDate(rec.date)}
                        </p>
                      </div>
                    </div>
                    <StatusBadge
                      tone={attendanceTone(rec.status)}
                      label={ATTENDANCE_STATUS_LABELS[rec.status]}
                      testid={`attendance-mobile-status-${rec.id}`}
                    />
                  </div>

                  <div className="mt-3 grid grid-cols-3 gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs">
                    <div>
                      <span className="block text-[11px] text-slate-500">الحضور</span>
                      <span className="font-semibold tabular-nums text-emerald-700">
                        {rec.status === "present" ? rec.check_in || "—" : "—"}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[11px] text-slate-500">الانصراف</span>
                      <span className="font-semibold tabular-nums text-slate-700">
                        {rec.status === "present" ? rec.check_out || "—" : "—"}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[11px] text-slate-500">مدة العمل</span>
                      <span className="font-semibold tabular-nums text-slate-800">
                        {rec.status === "present"
                          ? durationLabel(rec.check_in, rec.check_out, rec.away_minutes)
                          : "—"}
                      </span>
                    </div>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5">
                    <div data-testid={`attendance-mobile-late-${rec.id}`}>
                      {renderDelaySummary(rec)}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setDetailsFor(rec)}
                        data-testid={`attendance-mobile-details-btn-${rec.id}`}
                      >
                        <FileText className="h-4 w-4" />
                        تفاصيل
                      </Button>
                      {!rec.is_synthetic && !rec.is_archived && (
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          className="text-red-600 hover:text-red-700"
                          onClick={() => setDeleting(rec)}
                          data-testid={`attendance-mobile-delete-btn-${rec.id}`}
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
                  <TableHead>التاريخ</TableHead>
                  <TableHead>الحالة</TableHead>
                  <TableHead>الدوام والالتزام</TableHead>
                  <TableHead className="text-end">إجراءات</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredRecords.map((rec) => {
                  const emp = employeeById(rec.employee_id);
                  return (
                    <TableRow key={rec.id} data-testid={`attendance-row-${rec.id}`}>
                      <TableCell>
                        <div className="flex items-center gap-3">
                          <EmployeeAvatar
                            name={emp?.name ?? "—"}
                            photoUrl={
                              emp?.has_photo
                                ? `${getApiOrigin()}/api/employees/${emp.id}/photo`
                                : undefined
                            }
                            testId={`attendance-avatar-${rec.id}`}
                          />
                          <div>
                            <p className="text-sm font-semibold text-slate-900">
                              {emp?.name ?? "—"}
                            </p>
                            <p className="text-xs text-slate-500">{emp?.job_title || "—"}</p>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell className="text-sm tabular-nums text-slate-600">
                        {fmtDate(rec.date)}
                      </TableCell>
                      <TableCell>
                        <StatusBadge
                          tone={attendanceTone(rec.status)}
                          label={ATTENDANCE_STATUS_LABELS[rec.status]}
                          testid={`attendance-status-${rec.id}`}
                        />
                      </TableCell>
                      <TableCell data-testid={`attendance-late-${rec.id}`}>
                        {rec.status === "present" ? (
                          <div className="space-y-0.5">
                            <p className="text-xs font-semibold tabular-nums text-slate-700">
                              <span dir="ltr">
                                {rec.check_in || "—"} ← {rec.check_out || "—"}
                              </span>{" "}
                              <span className="text-slate-400">
                                ({durationLabel(rec.check_in, rec.check_out, rec.away_minutes)})
                              </span>
                            </p>
                            <div>{renderDelaySummary(rec)}</div>
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </TableCell>
                      <TableCell className="text-end">
                        <div className="flex items-center justify-end gap-1.5">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setDetailsFor(rec)}
                            data-testid={`attendance-details-btn-${rec.id}`}
                          >
                            <FileText className="h-4 w-4" />
                            تفاصيل
                          </Button>
                          {!rec.is_synthetic && !rec.is_archived && (
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              className="text-red-600 hover:text-red-700"
                              onClick={() => setDeleting(rec)}
                              data-testid={`delete-attendance-btn-${rec.id}`}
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

      {/* Attendance Full Details Dialog */}
      <Dialog
        open={activeDetailsRecord !== null}
        onOpenChange={(open) => !open && setDetailsFor(null)}
      >
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] max-w-xl overflow-y-auto overscroll-y-contain"
          data-testid="attendance-details-dialog"
        >
          <DialogHeader>
            <DialogTitle>
              تفاصيل سجل الحضور: {activeDetailsRecord ? employeeName(activeDetailsRecord.employee_id) : ""}
            </DialogTitle>
            <DialogDescription>
              تفاصيل الحضور والانصراف ومدة العمل وفترات الخروج من الموقع.
            </DialogDescription>
          </DialogHeader>

          {activeDetailsRecord && (
            <div className="space-y-4">
              <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                <div className="flex min-w-0 items-center gap-3">
                  <EmployeeAvatar
                    name={detailsEmployee?.name ?? employeeName(activeDetailsRecord.employee_id)}
                    photoUrl={
                      detailsEmployee?.has_photo
                        ? `${getApiOrigin()}/api/employees/${detailsEmployee.id}/photo`
                        : undefined
                    }
                    size="md"
                  />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold text-slate-900">
                      {detailsEmployee?.name ?? employeeName(activeDetailsRecord.employee_id)}
                    </p>
                    <p className="truncate text-xs text-slate-600">
                      {detailsEmployee?.job_title || "—"}
                    </p>
                    <p className="mt-1 text-xs tabular-nums text-slate-500">
                      {fmtDate(activeDetailsRecord.date)}
                    </p>
                  </div>
                </div>
                <StatusBadge
                  tone={attendanceTone(activeDetailsRecord.status)}
                  label={ATTENDANCE_STATUS_LABELS[activeDetailsRecord.status]}
                  testid="attendance-details-status"
                />
              </section>

              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <p className="text-[11px] text-slate-500">الحضور</p>
                  <p className="mt-1 text-sm font-bold tabular-nums text-emerald-700">
                    {activeDetailsRecord.status === "present"
                      ? activeDetailsRecord.check_in || "—"
                      : "—"}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <p className="text-[11px] text-slate-500">الانصراف</p>
                  <p className="mt-1 text-sm font-bold tabular-nums text-slate-800">
                    {activeDetailsRecord.status === "present"
                      ? activeDetailsRecord.check_out || "—"
                      : "—"}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <p className="text-[11px] text-slate-500">مدة العمل</p>
                  <p className="mt-1 text-sm font-bold tabular-nums text-teal-800">
                    {activeDetailsRecord.status === "present"
                      ? durationLabel(
                          activeDetailsRecord.check_in,
                          activeDetailsRecord.check_out,
                          activeDetailsRecord.away_minutes,
                        )
                      : "—"}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <p className="text-[11px] text-slate-500">التأخير الكلي</p>
                  <p className="mt-1 text-sm font-bold tabular-nums text-rose-700">
                    {activeDetailsRecord.status !== "present"
                      ? "—"
                      : activeDetailsRecord.late_minutes + activeDetailsRecord.away_minutes > 0
                        ? lateLabel(
                            activeDetailsRecord.late_minutes + activeDetailsRecord.away_minutes,
                          )
                        : "في الوقت"}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3 sm:col-span-2">
                  <p className="text-[11px] text-slate-500">خارج الموقع أثناء الدوام</p>
                  <p className="mt-1 text-sm font-bold tabular-nums text-amber-700">
                    {activeDetailsRecord.away_minutes > 0
                      ? lateLabel(activeDetailsRecord.away_minutes)
                      : "—"}
                  </p>
                </div>
              </div>

              {!!activeDetailsRecord.away_intervals?.length && (
                <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                  <p className="text-xs font-bold text-slate-800">
                    تفاصيل الخروج من الموقع ({formatNumber(activeDetailsRecord.away_intervals.length)})
                  </p>
                  <div className="space-y-2">
                    {activeDetailsRecord.away_intervals.map((interval, index) => (
                      <div
                        key={`${activeDetailsRecord.id}-away-${index}`}
                        className="rounded-lg border border-slate-200 bg-white p-2.5 text-xs text-slate-600"
                      >
                        <p className="font-semibold text-slate-800">
                          مغادرة {interval.left_at.slice(11, 16)}
                          {interval.returned_at
                            ? ` · عودة ${interval.returned_at.slice(11, 16)}`
                            : interval.ended_by === "shift_end"
                              ? " · أُغلقت عند نهاية الوردية"
                              : interval.ended_by === "check_out"
                                ? " · أُغلقت عند الانصراف"
                                : " · لم تسجل العودة بعد"}
                          {` · ${lateLabel(interval.minutes)}`}
                        </p>
                        {interval.left_lat != null && interval.left_lng != null && (
                          <p dir="ltr" className="mt-1 text-[11px] text-slate-500">
                            خروج: {interval.left_lat.toFixed(6)}, {interval.left_lng.toFixed(6)}
                          </p>
                        )}
                        {interval.return_lat != null && interval.return_lng != null && (
                          <p dir="ltr" className="text-[11px] text-slate-500">
                            عودة: {interval.return_lat.toFixed(6)}, {interval.return_lng.toFixed(6)}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {!activeDetailsRecord.is_synthetic && !activeDetailsRecord.is_archived && (
                <div className="flex items-center justify-end border-t border-slate-100 pt-3">
                  <Button
                    size="sm"
                    variant="outline"
                    className="border-red-200 text-red-600 hover:bg-red-50 hover:text-red-700"
                    onClick={() => setDeleting(activeDetailsRecord)}
                    data-testid="attendance-details-delete-btn"
                  >
                    <Trash2 className="h-4 w-4" />
                    حذف السجل
                  </Button>
                </div>
              )}
            </div>
          )}

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setDetailsFor(null)}
              data-testid="attendance-details-close-btn"
            >
              إغلاق
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>تسجيل حضور يدوي</DialogTitle>
            <DialogDescription>أضف سجل حضور لموظف في تاريخ محدد.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>الموظف</Label>
              <Select
                value={form.employee_id}
                onValueChange={(value: string) => setForm({ ...form, employee_id: value })}
              >
                <SelectTrigger data-testid="manual-employee-select">
                  <SelectValue>{(v: string) => (v ? employeeName(v) : "اختر الموظف")}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {employees.map((emp) => (
                    <SelectItem key={emp.id} value={emp.id}>
                      {emp.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-2">
                <Label htmlFor="att-date">التاريخ</Label>
                <Input
                  id="att-date"
                  type="date"
                  value={form.date}
                  onChange={(e) => setForm({ ...form, date: e.target.value })}
                  data-testid="manual-date-input"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="att-in">الحضور</Label>
                <Input
                  id="att-in"
                  type="time"
                  value={form.check_in}
                  onChange={(e) => setForm({ ...form, check_in: e.target.value })}
                  data-testid="manual-checkin-input"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="att-out">الانصراف</Label>
                <Input
                  id="att-out"
                  type="time"
                  value={form.check_out}
                  onChange={(e) => setForm({ ...form, check_out: e.target.value })}
                  data-testid="manual-checkout-input"
                />
              </div>
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setAddOpen(false)} data-testid="manual-cancel-btn">
              إلغاء
            </Button>
            <Button
              onClick={() => addMutation.mutate()}
              disabled={addMutation.isPending || !form.employee_id}
              data-testid="manual-save-btn"
            >
              إضافة السجل
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDeleteDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title="حذف سجل الحضور"
        description={`سيتم حذف سجل ${deleting ? employeeName(deleting.employee_id) : ""} بتاريخ ${
          deleting ? fmtDate(deleting.date) : ""
        }.`}
        onConfirm={() => deleting && deleteMutation.mutate(deleting.id)}
        testId="confirm-delete-attendance-btn"
      />
    </FadeIn>
  );
}

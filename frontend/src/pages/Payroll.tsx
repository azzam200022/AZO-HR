import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  BadgeCheck,
  FileDown,
  FileSpreadsheet,
  FileText,
  Gift,
  History,
  Loader2,
  Pencil,
  Search,
  Trash2,
} from "lucide-react";

import { apiDelete, apiGet, apiPatch, apiPost, getApiOrigin } from "@/lib/api";
import {
  overdueDaysLabel,
  pickPreferredUnpaidCycleStart,
  resolveItemDueInfo,
  sortEmployeesByDuePriority,
  sortPayrollItemsByDuePriority,
} from "@/lib/payroll-due";
import type { DownloadEmployeePayrollPdfParams } from "@/lib/payroll-pdf";
import EmployeeAvatar from "@/components/EmployeeAvatar";
import EmployeePdfCycleDialog, { type PdfTargetEmployee } from "@/components/EmployeePdfCycleDialog";
import {
  currentMonthStr,
  errorText,
  fmtDate,
  formatIQD,
  formatNumber,
  lateLabel,
  monthLabel,
} from "@/lib/format";
import {
  PAYROLL_STATUS_LABELS,
  type Adjustment,
  type Employee,
  type EmployeePayrollCycle,
  type EmployeePayrollDueSummary,
  type GenerateResult,
  type PayrollItem,
  type PayrollStatus,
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
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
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
  LoadingBlock,
  PageHeader,
  StatusBadge,
} from "@/components/shared";

const CYCLE_STATUS_TEXT: Record<EmployeePayrollCycle["status"], string> = {
  unpaid: "غير مدفوعة",
  draft: "مسوّدة",
  pending_receipt: "بانتظار تأكيد الموظف",
  paid: "تم الدفع والاستلام",
};

export default function Payroll() {
  const queryClient = useQueryClient();
  const [month, setMonth] = useState(currentMonthStr());
  const [editing, setEditing] = useState<PayrollItem | null>(null);
  const [editForm, setEditForm] = useState({ allowances: "0", deductions: "0" });
  const [adjusting, setAdjusting] = useState<PayrollItem | null>(null);
  const [adjustForm, setAdjustForm] = useState<{ kind: "bonus" | "deduction"; amount: string; reason: string }>(
    { kind: "bonus", amount: "", reason: "" },
  );
  const [payDialogOpen, setPayDialogOpen] = useState(false);
  const [payEmployeeId, setPayEmployeeId] = useState("");
  const [payCycleStart, setPayCycleStart] = useState("");
  const [historyDialogOpen, setHistoryDialogOpen] = useState(false);
  const [historyEmployeeId, setHistoryEmployeeId] = useState("");
  const [detailsFor, setDetailsFor] = useState<PayrollItem | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [pdfTargetKey, setPdfTargetKey] = useState<string | null>(null);
  const [pdfPickerOpen, setPdfPickerOpen] = useState(false);
  const [pdfPickerEmployee, setPdfPickerEmployee] = useState<PdfTargetEmployee | null>(null);

  const itemsQuery = useQuery({
    queryKey: ["payroll", month],
    queryFn: () => apiGet<PayrollItem[]>(`/payroll?month=${month}`),
  });
  const dueOverviewQuery = useQuery({
    queryKey: ["payroll", "due-overview"],
    queryFn: () => apiGet<EmployeePayrollDueSummary[]>("/payroll/due-overview"),
  });
  const employeesQuery = useQuery({
    queryKey: ["employees"],
    queryFn: () => apiGet<Employee[]>("/employees"),
  });

  const items = itemsQuery.data ?? [];
  const dueOverview = dueOverviewQuery.data ?? [];
  const dueByEmployee = new Map(dueOverview.map((d) => [d.employee_id, d]));
  const urgentDueEmployees = dueOverview.filter(
    (d) => d.due_status === "overdue" || d.due_status === "due_today",
  );
  const employees = employeesQuery.data ?? [];
  const activeEmployees = sortEmployeesByDuePriority(
    employees.filter((e) => e.status === "active"),
    dueByEmployee,
  );
  const employeeById = (id: string) => employees.find((e) => e.id === id);
  const employeeName = (id: string) => employeeById(id)?.name ?? "—";
  const filteredItems = sortPayrollItemsByDuePriority(
    items.filter((item) => {
      const emp = employeeById(item.employee_id);
      const matchesStatus = statusFilter === "all" || item.status === statusFilter;
      const term = search.trim().toLowerCase();
      const matchesSearch =
        !term ||
        (emp?.name ?? "").toLowerCase().includes(term) ||
        (emp?.job_title ?? "").toLowerCase().includes(term);
      return matchesStatus && matchesSearch;
    }),
    dueByEmployee,
  );
  const activeDetailsItem = detailsFor
    ? (items.find((i) => i.id === detailsFor.id) ?? detailsFor)
    : null;
  const detailsEmployee = activeDetailsItem ? employeeById(activeDetailsItem.employee_id) : undefined;

  const cyclesQuery = useQuery({
    queryKey: ["payroll", "cycles", payEmployeeId],
    queryFn: () => apiGet<EmployeePayrollCycle[]>(`/payroll/cycles/${payEmployeeId}`),
    enabled: payDialogOpen && Boolean(payEmployeeId),
  });

  const historyCyclesQuery = useQuery({
    queryKey: ["payroll", "cycles", historyEmployeeId],
    queryFn: () => apiGet<EmployeePayrollCycle[]>(`/payroll/cycles/${historyEmployeeId}`),
    enabled: historyDialogOpen && Boolean(historyEmployeeId),
  });

  const cycles = cyclesQuery.data ?? [];
  const effectiveCycleStart = pickPreferredUnpaidCycleStart(
    cycles,
    payCycleStart,
    dueByEmployee.get(payEmployeeId),
  );
  const selectedCycle = cycles.find((c) => c.cycle_start === effectiveCycleStart) ?? null;

  const historyCycles = historyCyclesQuery.data ?? [];

  const generateMutation = useMutation({
    mutationFn: () => apiPost<GenerateResult>("/payroll/generate", { month }),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ["payroll"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      toast.success(
        result.created > 0
          ? `تم توليد المسير — ${formatNumber(result.created)} بند جديد، وتحديث خصومات الغياب والتأخير لـ ${formatNumber(result.updated)} بند`
          : `تم تحديث خصومات الغياب والتأخير لـ ${formatNumber(result.updated)} بند في المسير`,
      );
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const updateMutation = useMutation({
    mutationFn: ({
      id,
      body,
    }: {
      id: string;
      body: { allowances?: number; deductions?: number; status?: PayrollStatus };
    }) => apiPatch<PayrollItem>(`/payroll/${id}`, body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["payroll"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      setEditing(null);
      toast.success("تم تحديث بند المسير");
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const payCycleMutation = useMutation({
    mutationFn: ({ employeeId, cycleStart }: { employeeId: string; cycleStart: string }) =>
      apiPost<PayrollItem>("/payroll/pay-cycle", {
        employee_id: employeeId,
        cycle_start: cycleStart,
      }),
    onSuccess: (approvedItem) => {
      queryClient.invalidateQueries({ queryKey: ["payroll"] });
      queryClient.invalidateQueries({ queryKey: ["payroll", "cycles", approvedItem.employee_id] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      setPayDialogOpen(false);
      toast.success(
        `تم إرسال اعتماد الدفع إلى ${employeeName(approvedItem.employee_id)} للدورة ${fmtDate(
          approvedItem.cycle_start,
        )} ← ${fmtDate(approvedItem.cycle_end)} — بانتظار ضغط الموظف على «تم الاستلام»`,
      );
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const totalNet = items.reduce((sum, i) => sum + i.net, 0);
  const totalPaid = items.filter((i) => i.status === "paid").reduce((sum, i) => sum + i.net, 0);

  const adjustmentsQuery = useQuery({
    queryKey: ["adjustments", adjusting?.employee_id ?? ""],
    queryFn: () => apiGet<Adjustment[]>(`/adjustments?employee_id=${adjusting?.employee_id}`),
    enabled: adjusting !== null,
  });

  const adjustMutation = useMutation({
    mutationFn: () =>
      apiPost<Adjustment>("/adjustments", {
        employee_id: adjusting?.employee_id,
        kind: adjustForm.kind,
        amount: Number(adjustForm.amount) || 0,
        reason: adjustForm.reason,
      }),
    onSuccess: () => {
      setAdjustForm({ kind: "bonus", amount: "", reason: "" });
      void queryClient.invalidateQueries({ queryKey: ["adjustments"] });
      void queryClient.invalidateQueries({ queryKey: ["payroll"] });
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      toast.success("تمت إضافة البند وتحديث المسير تلقائياً");
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const deleteAdjustMutation = useMutation({
    mutationFn: (id: string) => apiDelete<{ deleted: boolean }>(`/adjustments/${id}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["adjustments"] });
      void queryClient.invalidateQueries({ queryKey: ["payroll"] });
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      toast.success("تم حذف البند وتحديث المسير تلقائياً");
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const openAdjust = (item: PayrollItem) => {
    setAdjusting(item);
    setAdjustForm({ kind: "bonus", amount: "", reason: "" });
  };

  const submitAdjust = () => {
    if (!adjustForm.reason.trim()) {
      toast.error("اذكر سبب الحافز أو الخصم");
      return;
    }
    if (!adjustForm.amount || Number(adjustForm.amount) <= 0) {
      toast.error("أدخل مبلغاً صحيحاً");
      return;
    }
    adjustMutation.mutate();
  };

  const openEdit = (item: PayrollItem) => {
    setEditing(item);
    setEditForm({ allowances: String(item.allowances), deductions: String(item.deductions) });
  };

  const saveEdit = () => {
    if (!editing) return;
    updateMutation.mutate({
      id: editing.id,
      body: {
        allowances: Number(editForm.allowances) || 0,
        deductions: Number(editForm.deductions) || 0,
      },
    });
  };

  const openPayDialog = (employeeId?: string, cycleStart?: string) => {
    const fallbackEmployeeId = employeeId || activeEmployees[0]?.id || employees[0]?.id || "";
    setPayEmployeeId(fallbackEmployeeId);
    setPayCycleStart(cycleStart ?? "");
    setPayDialogOpen(true);
  };

  const openHistoryDialog = (employeeId?: string) => {
    const fallbackEmployeeId = employeeId || activeEmployees[0]?.id || employees[0]?.id || "";
    setHistoryEmployeeId(fallbackEmployeeId);
    setHistoryDialogOpen(true);
  };

  const openPdfPicker = (employee?: PdfTargetEmployee | null) => {
    setPdfPickerEmployee(employee ?? null);
    setPdfPickerOpen(true);
  };

  const selectablePayEmployees =
    payEmployeeId && !activeEmployees.some((e) => e.id === payEmployeeId)
      ? employees
      : activeEmployees;

  const selectableHistoryEmployees =
    historyEmployeeId && !activeEmployees.some((e) => e.id === historyEmployeeId)
      ? employees
      : activeEmployees;

  const selectablePdfEmployees = [
    ...activeEmployees,
    ...employees.filter((e) => e.status !== "active"),
  ];

  const handleDownloadPdf = async (
    key: string,
    params: DownloadEmployeePayrollPdfParams,
  ) => {
    if (pdfTargetKey) return;
    setPdfTargetKey(key);
    try {
      const { downloadEmployeePayrollPdf } = await import("@/lib/payroll-pdf");
      const result = await downloadEmployeePayrollPdf(params);
      if (result.outcome === "downloaded") {
        toast.success(`تم تحميل كشف الراتب PDF (${result.filename})`);
      } else if (result.outcome === "shared") {
        toast.success("تم تجهيز كشف الراتب PDF للمشاركة أو الحفظ");
      }
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setPdfTargetKey(null);
    }
  };

  const statusTone = (status: PayrollStatus) =>
    status === "paid" ? "green" : status === "pending_receipt" ? "indigo" : "amber";

  return (
    <FadeIn>
      <PageHeader
        title="مسير الرواتب"
        description={`تُحتسب وتُحدَّث رواتب شهر ${monthLabel(month)} تلقائياً عند أي تغيير في الدوام أو الحوافز والخصومات.`}
        testid="payroll-title"
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="month"
              value={month}
              onChange={(e) => e.target.value && setMonth(e.target.value)}
              className="w-40"
              data-testid="payroll-month-input"
            />
            <Button
              variant="outline"
              onClick={() => openPayDialog()}
              disabled={employees.length === 0}
              data-testid="payroll-pay-employee-btn"
            >
              <BadgeCheck className="h-4 w-4" />
              اعتماد دفع
            </Button>
            <Button
              variant="outline"
              onClick={() => openHistoryDialog()}
              disabled={employees.length === 0}
              data-testid="payroll-history-header-btn"
            >
              <History className="h-4 w-4" />
              تاريخ دفع الدورات
            </Button>
            <Button
              variant="outline"
              onClick={() => openPdfPicker(null)}
              disabled={employees.length === 0}
              data-testid="payroll-pdf-header-btn"
            >
              <FileDown className="h-4 w-4" />
              كشف PDF
            </Button>
            <Button
              onClick={() => generateMutation.mutate()}
              disabled={generateMutation.isPending}
              data-testid="payroll-generate-btn"
            >
              <FileSpreadsheet className="h-4 w-4" />
              توليد وتحديث المسير
            </Button>
          </div>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative min-w-56 flex-1">
          <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ابحث باسم الموظف أو المسمى الوظيفي..."
            className="ps-9"
            data-testid="payroll-search-input"
          />
        </div>
        <Select value={statusFilter} onValueChange={(value: string) => setStatusFilter(value)}>
          <SelectTrigger className="w-44" data-testid="payroll-status-filter">
            <SelectValue>
              {(v: string) =>
                v === "all" ? "كل الحالات" : PAYROLL_STATUS_LABELS[v as PayrollStatus]
              }
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">كل الحالات</SelectItem>
            <SelectItem value="draft">مسوّدة</SelectItem>
            <SelectItem value="pending_receipt">بانتظار الاستلام</SelectItem>
            <SelectItem value="paid">تم الدفع</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="mb-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-xs">
          <p className="text-xs text-slate-500">عدد البنود</p>
          <p className="text-xl font-bold tabular-nums text-slate-900" data-testid="payroll-items-count">
            {formatNumber(items.length)}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-xs">
          <p className="text-xs text-slate-500">إجمالي الصافي</p>
          <p className="text-xl font-bold tabular-nums text-teal-700" data-testid="payroll-total-net">
            {formatIQD(totalNet)}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-xs">
          <p className="text-xs text-slate-500">المدفوع والمستلم</p>
          <p className="text-xl font-bold tabular-nums text-emerald-700" data-testid="payroll-total-paid">
            {formatIQD(totalPaid)}
          </p>
        </div>
      </div>

      {urgentDueEmployees.length > 0 && (
        <div
          className="mb-4 rounded-2xl border border-red-200 bg-red-50/60 p-4 shadow-xs"
          data-testid="payroll-due-priority-panel"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-red-900">
                رواتب مستحقة ومتأخرة ({formatNumber(urgentDueEmployees.length)})
              </h2>
              <p className="text-xs text-red-700">
                مرتبة حسب الأكثر تأخراً أولاً لاعتماد الدفع مباشرة.
              </p>
            </div>
          </div>
          <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {urgentDueEmployees.map((dueEmp) => (
              <div
                key={`${dueEmp.employee_id}-${dueEmp.cycle_start}`}
                className="flex items-center justify-between gap-2 rounded-xl border border-red-200/80 bg-white px-3 py-2.5 shadow-2xs"
                data-testid={`payroll-due-priority-card-${dueEmp.employee_id}`}
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-sm font-bold text-slate-900">
                      {dueEmp.employee_name}
                    </span>
                    {dueEmp.due_status === "overdue" ? (
                      <span
                        className="inline-flex items-center rounded-md border border-red-200 bg-red-100 px-2 py-0.5 text-[11px] font-bold text-red-700"
                        data-testid={`payroll-due-panel-overdue-badge-${dueEmp.employee_id}`}
                      >
                        {overdueDaysLabel(dueEmp.overdue_days)}
                      </span>
                    ) : (
                      <span
                        className="inline-flex items-center rounded-md border border-amber-200 bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800"
                        data-testid={`payroll-due-panel-today-badge-${dueEmp.employee_id}`}
                      >
                        مستحق اليوم
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[11px] tabular-nums text-slate-500" dir="ltr">
                    {fmtDate(dueEmp.cycle_start)} ← {fmtDate(dueEmp.cycle_end)}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => openPayDialog(dueEmp.employee_id, dueEmp.cycle_start)}
                  data-testid={`payroll-due-panel-pay-btn-${dueEmp.employee_id}`}
                >
                  <BadgeCheck className="h-4 w-4" />
                  اعتماد الدفع
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}

      {itemsQuery.isLoading ? (
        <LoadingBlock className="h-64" />
      ) : items.length === 0 ? (
        <EmptyState
          title="لا يوجد مسير لهذا الشهر"
          description="اضغط «توليد وتحديث المسير» لإنشاء بنود الرواتب، أو «اعتماد دفع» لتحديد دورة موظف."
        />
      ) : filteredItems.length === 0 ? (
        <EmptyState
          title="لا توجد نتائج مطابقة"
          description="جرّب تغيير عبارة البحث أو فلتر الحالة."
        />
      ) : (
        <>
          {/* Mobile card list (zero horizontal scrolling, matching Employees layout) */}
          <div className="grid gap-3 md:hidden" data-testid="payroll-mobile-list">
            {filteredItems.map((item) => {
              const emp = employeeById(item.employee_id);
              const dueInfo = resolveItemDueInfo(item, dueByEmployee);
              const isOverdue = dueInfo.dueStatus === "overdue";
              const isDueToday = dueInfo.dueStatus === "due_today";
              const isDueTomorrow = dueInfo.dueStatus === "due_tomorrow";
              return (
                <div
                  key={item.id}
                  className={cn(
                    "rounded-2xl border bg-white p-4 shadow-xs",
                    isOverdue ? "border-red-200 bg-red-50/30" : "border-slate-200",
                  )}
                  data-testid={`payroll-card-${item.id}`}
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
                        testId={`payroll-mobile-avatar-${item.id}`}
                      />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="truncate text-sm font-bold text-slate-900">
                            {emp?.name ?? "—"}
                          </p>
                          {isOverdue && (
                            <span
                              className="inline-flex items-center rounded-md border border-red-200 bg-red-100 px-2 py-0.5 text-[11px] font-bold text-red-700"
                              data-testid={`payroll-mobile-overdue-badge-${item.id}`}
                            >
                              {overdueDaysLabel(dueInfo.overdueDays)}
                            </span>
                          )}
                          {isDueToday && (
                            <span
                              className="inline-flex items-center rounded-md border border-amber-200 bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800"
                              data-testid={`payroll-mobile-due-today-badge-${item.id}`}
                            >
                              مستحق اليوم
                            </span>
                          )}
                          {isDueTomorrow && (
                            <span
                              className="inline-flex items-center rounded-md border border-sky-200 bg-sky-100 px-2 py-0.5 text-[11px] font-semibold text-sky-800"
                              data-testid={`payroll-mobile-due-tomorrow-badge-${item.id}`}
                            >
                              يستحق غداً
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 truncate text-xs text-slate-500">
                          {emp?.job_title || "—"}
                        </p>
                        <p className="mt-1 text-[11px] tabular-nums text-slate-500" dir="ltr">
                          {item.cycle_start
                            ? `${fmtDate(item.cycle_start)} ← ${fmtDate(item.cycle_end)}`
                            : "—"}
                        </p>
                      </div>
                    </div>
                    <StatusBadge
                      tone={statusTone(item.status)}
                      label={PAYROLL_STATUS_LABELS[item.status]}
                      testid={`payroll-mobile-status-${item.id}`}
                    />
                  </div>

                  <div className="mt-3 grid grid-cols-2 gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs">
                    <div>
                      <span className="block text-[11px] text-slate-500">الصافي</span>
                      <span className="font-bold tabular-nums text-teal-800">
                        {formatIQD(item.net)}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[11px] text-slate-500">الأساسي</span>
                      <span className="font-semibold tabular-nums text-slate-700">
                        {formatIQD(item.base_salary)}
                      </span>
                    </div>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2.5">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setDetailsFor(item)}
                      data-testid={`payroll-mobile-details-btn-${item.id}`}
                    >
                      <FileText className="h-4 w-4" />
                      تفاصيل
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        openPdfPicker({
                          id: item.employee_id,
                          name: employeeName(item.employee_id),
                        })
                      }
                      data-testid={`payroll-mobile-pdf-btn-${item.id}`}
                      title="اختيار دورة وطباعة كشف PDF"
                    >
                      <FileDown className="h-4 w-4" />
                      PDF
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => openAdjust(item)}
                      data-testid={`payroll-mobile-adjust-btn-${item.id}`}
                    >
                      <Gift className="h-4 w-4" />
                      حافز / خصم
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => openPayDialog(item.employee_id, dueInfo.dueCycleStart || item.cycle_start)}
                      data-testid={`payroll-mobile-mark-paid-btn-${item.id}`}
                    >
                      <BadgeCheck className="h-4 w-4" />
                      اعتماد الدفع
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => openHistoryDialog(item.employee_id)}
                      data-testid={`payroll-mobile-history-btn-${item.id}`}
                    >
                      <History className="h-4 w-4" />
                      تاريخ الدفع
                    </Button>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      onClick={() => openEdit(item)}
                      disabled={item.status !== "draft"}
                      data-testid={`payroll-mobile-edit-btn-${item.id}`}
                      title="تعديل البدلات والاستقطاعات"
                    >
                      <Pencil className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Compact desktop table without horizontal overflow */}
          <div className="hidden rounded-2xl border border-slate-200 bg-white shadow-xs md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>الموظف</TableHead>
                  <TableHead>الدورة</TableHead>
                  <TableHead>الصافي</TableHead>
                  <TableHead>الحالة</TableHead>
                  <TableHead className="text-end">إجراءات</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredItems.map((item) => {
                  const emp = employeeById(item.employee_id);
                  const dueInfo = resolveItemDueInfo(item, dueByEmployee);
                  const isOverdue = dueInfo.dueStatus === "overdue";
                  const isDueToday = dueInfo.dueStatus === "due_today";
                  const isDueTomorrow = dueInfo.dueStatus === "due_tomorrow";
                  return (
                    <TableRow
                      key={item.id}
                      className={isOverdue ? "bg-red-50/40 hover:bg-red-50/70" : undefined}
                      data-testid={`payroll-row-${item.id}`}
                    >
                      <TableCell>
                        <div className="flex items-center gap-3">
                          <EmployeeAvatar
                            name={emp?.name ?? "—"}
                            photoUrl={
                              emp?.has_photo
                                ? `${getApiOrigin()}/api/employees/${emp.id}/photo`
                                : undefined
                            }
                            testId={`payroll-avatar-${item.id}`}
                          />
                          <div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <p className="text-sm font-semibold text-slate-900">
                                {emp?.name ?? "—"}
                              </p>
                              {isOverdue && (
                                <span
                                  className="inline-flex items-center rounded-md border border-red-200 bg-red-100 px-2 py-0.5 text-[11px] font-bold text-red-700"
                                  data-testid={`payroll-overdue-badge-${item.id}`}
                                >
                                  {overdueDaysLabel(dueInfo.overdueDays)}
                                </span>
                              )}
                              {isDueToday && (
                                <span
                                  className="inline-flex items-center rounded-md border border-amber-200 bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800"
                                  data-testid={`payroll-due-today-badge-${item.id}`}
                                >
                                  مستحق اليوم
                                </span>
                              )}
                              {isDueTomorrow && (
                                <span
                                  className="inline-flex items-center rounded-md border border-sky-200 bg-sky-100 px-2 py-0.5 text-[11px] font-semibold text-sky-800"
                                  data-testid={`payroll-due-tomorrow-badge-${item.id}`}
                                >
                                  يستحق غداً
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-slate-500">{emp?.job_title || "—"}</p>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell
                        className="text-xs tabular-nums text-slate-600"
                        dir="ltr"
                        data-testid={`payroll-cycle-${item.id}`}
                      >
                        {item.cycle_start
                          ? `${fmtDate(item.cycle_start)} ← ${fmtDate(item.cycle_end)}`
                          : "—"}
                      </TableCell>
                      <TableCell className="text-sm font-bold tabular-nums text-slate-900">
                        {formatIQD(item.net)}
                      </TableCell>
                      <TableCell>
                        <StatusBadge
                          tone={statusTone(item.status)}
                          label={PAYROLL_STATUS_LABELS[item.status]}
                          testid={`payroll-status-${item.id}`}
                        />
                      </TableCell>
                      <TableCell className="text-end">
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setDetailsFor(item)}
                            data-testid={`payroll-details-btn-${item.id}`}
                          >
                            <FileText className="h-4 w-4" />
                            تفاصيل
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              openPdfPicker({
                                id: item.employee_id,
                                name: employeeName(item.employee_id),
                              })
                            }
                            data-testid={`payroll-pdf-btn-${item.id}`}
                            title="اختيار دورة وطباعة كشف PDF"
                          >
                            <FileDown className="h-4 w-4" />
                            PDF
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => openAdjust(item)}
                            data-testid={`payroll-adjust-btn-${item.id}`}
                            title="إضافة حافز أو خصم بسبب"
                          >
                            <Gift className="h-4 w-4" />
                            حافز / خصم
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => openPayDialog(item.employee_id, dueInfo.dueCycleStart || item.cycle_start)}
                            data-testid={`payroll-mark-paid-btn-${item.id}`}
                          >
                            <BadgeCheck className="h-4 w-4" />
                            اعتماد الدفع
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => openHistoryDialog(item.employee_id)}
                            data-testid={`payroll-history-btn-${item.id}`}
                            title="عرض تاريخ دفع الدورات"
                          >
                            <History className="h-4 w-4" />
                            تاريخ الدفع
                          </Button>
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            onClick={() => openEdit(item)}
                            disabled={item.status !== "draft"}
                            data-testid={`payroll-edit-btn-${item.id}`}
                            title="تعديل البدلات والاستقطاعات"
                          >
                            <Pencil className="h-4 w-4" />
                          </Button>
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

      {/* Bonus / deduction with a mandatory reason */}
      <Dialog open={adjusting !== null} onOpenChange={(open) => !open && setAdjusting(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              حوافز وخصومات: {adjusting ? employeeName(adjusting.employee_id) : ""}
            </DialogTitle>
            <DialogDescription>
              كل بند يحتاج سبباً مذكوراً، ويظهر للموظف في مسير راتبه.
            </DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-2">
              <Label htmlFor="adj-kind">النوع *</Label>
              <select
                id="adj-kind"
                value={adjustForm.kind}
                onChange={(e) =>
                  setAdjustForm({ ...adjustForm, kind: e.target.value as "bonus" | "deduction" })
                }
                className="h-9 w-full rounded-md border border-slate-200 bg-white px-3 text-sm"
                data-testid="adjustment-kind-select"
              >
                <option value="bonus">حافز (زيادة)</option>
                <option value="deduction">خصم</option>
              </select>
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="adj-amount">المبلغ (د.ع) *</Label>
              <Input
                id="adj-amount"
                type="number"
                min={1}
                value={adjustForm.amount}
                onChange={(e) => setAdjustForm({ ...adjustForm, amount: e.target.value })}
                data-testid="adjustment-amount-input"
              />
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="adj-reason">السبب *</Label>
            <Textarea
              id="adj-reason"
              rows={2}
              value={adjustForm.reason}
              onChange={(e) => setAdjustForm({ ...adjustForm, reason: e.target.value })}
              placeholder="مثال: مكافأة إنجاز مشروع / خصم مخالفة إدارية"
              data-testid="adjustment-reason-input"
            />
          </div>
          <div className="max-h-40 space-y-1.5 overflow-y-auto" data-testid="adjustment-history">
            {(adjustmentsQuery.data ?? []).length === 0 ? (
              <p className="text-xs text-slate-500">لا توجد بنود سابقة لهذا الموظف.</p>
            ) : (
              (adjustmentsQuery.data ?? []).map((a) => (
                <div
                  key={a.id}
                  className="flex items-start justify-between gap-2 rounded-lg bg-slate-50 px-2.5 py-2"
                  data-testid={`adjustment-row-${a.id}`}
                >
                  <span className="min-w-0">
                    <span
                      className={cn(
                        "block text-xs font-bold tabular-nums",
                        a.kind === "bonus" ? "text-emerald-700" : "text-rose-700",
                      )}
                    >
                      {a.kind === "bonus" ? "+" : "−"}
                      {formatIQD(a.amount)}
                    </span>
                    <span className="block text-[11px] text-slate-600">{a.reason}</span>
                    <span className="block text-[10px] text-slate-400">
                      {fmtDate(a.date)}
                      {a.settled && " • تمت تسويته"}
                    </span>
                  </span>
                  {!a.settled && (
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      onClick={() => deleteAdjustMutation.mutate(a.id)}
                      data-testid={`adjustment-delete-btn-${a.id}`}
                      title="حذف البند"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
              ))
            )}
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setAdjusting(null)} data-testid="adjustment-close-btn">
              إغلاق
            </Button>
            <Button
              onClick={submitAdjust}
              disabled={adjustMutation.isPending}
              data-testid="adjustment-save-btn"
            >
              إضافة البند
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Cycle-based payment approval dialog */}
      <Dialog open={payDialogOpen} onOpenChange={setPayDialogOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>اعتماد دفع الراتب حسب دورة الموظف</DialogTitle>
            <DialogDescription>
              اختر الموظف والدورة المراد اعتماد دفعها. لا تكتمل عملية الدفع حتى يضغط الموظف على «تم الاستلام».
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="pay-employee-select">الموظف</Label>
              <select
                id="pay-employee-select"
                value={payEmployeeId}
                onChange={(e) => {
                  setPayEmployeeId(e.target.value);
                  setPayCycleStart("");
                }}
                className="h-9 w-full rounded-md border border-slate-200 bg-white px-3 text-sm"
                data-testid="pay-employee-select"
              >
                {selectablePayEmployees.map((emp) => {
                  const due = dueByEmployee.get(emp.id);
                  const suffix =
                    due?.due_status === "overdue"
                      ? ` — ${overdueDaysLabel(due.overdue_days)}`
                      : due?.due_status === "due_today"
                        ? " — مستحق اليوم"
                        : due?.due_status === "due_tomorrow"
                          ? " — يستحق غداً"
                          : "";
                  return (
                    <option key={emp.id} value={emp.id}>
                      {emp.name}
                      {suffix}
                    </option>
                  );
                })}
              </select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="pay-cycle-select">تحديد دورة الموظف</Label>
              {cyclesQuery.isLoading ? (
                <LoadingBlock className="h-10" />
              ) : cyclesQuery.isError ? (
                <p className="rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">
                  تعذّر تحميل دورات الموظف.
                </p>
              ) : cycles.length === 0 ? (
                <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-500">
                  لا توجد دورات متاحة لهذا الموظف.
                </p>
              ) : (
                <select
                  id="pay-cycle-select"
                  value={effectiveCycleStart}
                  onChange={(e) => setPayCycleStart(e.target.value)}
                  className="h-9 w-full rounded-md border border-slate-200 bg-white px-3 text-sm"
                  data-testid="pay-cycle-select"
                >
                  {cycles.map((cycle) => (
                    <option key={cycle.cycle_start} value={cycle.cycle_start}>
                      {cycle.is_current ? "الدورة الحالية" : "دورة سابقة"}:{" "}
                      {fmtDate(cycle.cycle_start)} ← {fmtDate(cycle.cycle_end)} (
                      {CYCLE_STATUS_TEXT[cycle.status]})
                    </option>
                  ))}
                </select>
              )}
            </div>

            {selectedCycle && (
              <div
                className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/80 p-3.5"
                data-testid="pay-cycle-details"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-slate-700">
                      {selectedCycle.is_current ? "الدورة الحالية للموظف" : "دورة الموظف"}
                    </p>
                    <p
                      className="mt-0.5 text-sm font-bold tabular-nums text-slate-900"
                      dir="ltr"
                      data-testid="pay-cycle-dates"
                    >
                      {fmtDate(selectedCycle.cycle_start)} ← {fmtDate(selectedCycle.cycle_end)}
                    </p>
                  </div>
                  <StatusBadge
                    tone={
                      selectedCycle.status === "paid"
                        ? "green"
                        : selectedCycle.status === "pending_receipt"
                          ? "indigo"
                          : selectedCycle.status === "draft"
                            ? "amber"
                            : "slate"
                    }
                    label={CYCLE_STATUS_TEXT[selectedCycle.status]}
                    testid="pay-cycle-status-badge"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                  <div className="rounded-lg bg-white px-2.5 py-2">
                    <span className="block text-[11px] text-slate-500">الأساسي</span>
                    <span className="font-bold tabular-nums text-slate-900">
                      {formatIQD(selectedCycle.base_salary)}
                    </span>
                  </div>
                  <div className="rounded-lg bg-white px-2.5 py-2">
                    <span className="block text-[11px] text-slate-500">البدلات والحوافز</span>
                    <span className="font-bold tabular-nums text-emerald-700">
                      {formatIQD(selectedCycle.allowances + selectedCycle.bonus_total)}
                    </span>
                  </div>
                  <div className="rounded-lg bg-white px-2.5 py-2" data-testid="pay-cycle-overtime-bonus">
                    <span className="block text-[11px] text-slate-500">الوقت الإضافي</span>
                    <span className="font-bold tabular-nums text-emerald-700">
                      {formatIQD(selectedCycle.overtime_bonus ?? 0)}
                    </span>
                    {(selectedCycle.overtime_minutes ?? 0) > 0 && (
                      <span className="block text-[10px] text-emerald-600">
                        {lateLabel(selectedCycle.overtime_minutes ?? 0)}
                      </span>
                    )}
                  </div>
                  <div className="rounded-lg bg-white px-2.5 py-2">
                    <span className="block text-[11px] text-slate-500">الاستقطاعات والخصومات</span>
                    <span className="font-bold tabular-nums text-rose-700">
                      {formatIQD(
                        selectedCycle.deductions +
                          selectedCycle.adjustment_deductions +
                          selectedCycle.late_deduction +
                          selectedCycle.absence_deduction,
                      )}
                    </span>
                  </div>
                  <div className="col-span-2 rounded-lg bg-teal-50 px-3 py-2 sm:col-span-4">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-teal-800">الصافي للدورة</span>
                      <span className="text-sm font-bold tabular-nums text-teal-900" data-testid="pay-cycle-net">
                        {formatIQD(selectedCycle.net)}
                      </span>
                    </div>
                  </div>
                </div>

                {selectedCycle.status === "paid" ? (
                  <p
                    className="rounded-lg bg-emerald-50 px-3 py-2.5 text-xs font-medium leading-relaxed text-emerald-800"
                    data-testid="pay-cycle-already-paid"
                  >
                    تم دفع هذه الدورة وتأكيد استلامها من الموظف
                    {selectedCycle.received_at ? ` بتاريخ ${fmtDate(selectedCycle.received_at)}` : ""}.
                  </p>
                ) : selectedCycle.status === "pending_receipt" ? (
                  <p
                    className="rounded-lg bg-indigo-50 px-3 py-2.5 text-xs font-medium leading-relaxed text-indigo-800"
                    data-testid="pay-cycle-pending-receipt"
                  >
                    تم اعتماد الدفع لهذه الدورة
                    {selectedCycle.payment_approved_at
                      ? ` بتاريخ ${fmtDate(selectedCycle.payment_approved_at)}`
                      : ""}
                    ، والعملية بانتظار ضغط الموظف على «تم الاستلام» لإتمام الدفع.
                  </p>
                ) : (
                  <p className="rounded-lg bg-amber-50 px-3 py-2.5 text-xs leading-relaxed text-amber-800">
                    عند اعتماد الدفع سيصل إشعار للموظف لتأكيد الاستلام، ولن تكتمل عملية الدفع وأرشفة
                    الدورة إلا بعد ضغط الموظف على «تم الاستلام».
                  </p>
                )}
              </div>
            )}
          </div>

          <DialogFooter className="flex-wrap gap-2">
            <Button variant="outline" onClick={() => setPayDialogOpen(false)} data-testid="pay-cancel-btn">
              {selectedCycle?.status === "paid" || selectedCycle?.status === "pending_receipt"
                ? "إغلاق"
                : "إلغاء"}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={!selectedCycle || pdfTargetKey !== null}
              onClick={() =>
                selectedCycle &&
                void handleDownloadPdf(`pay-${payEmployeeId}-${selectedCycle.cycle_start}`, {
                  employeeId: payEmployeeId,
                  cycleStart: selectedCycle.cycle_start,
                  cycleEnd: selectedCycle.cycle_end,
                  cycleOverride: selectedCycle,
                })
              }
              data-testid="pay-pdf-btn"
            >
              {pdfTargetKey === `pay-${payEmployeeId}-${selectedCycle?.cycle_start ?? ""}` ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <FileDown className="h-4 w-4" />
              )}
              تحميل كشف PDF
            </Button>
            <Button
              onClick={() =>
                selectedCycle &&
                payCycleMutation.mutate({
                  employeeId: payEmployeeId,
                  cycleStart: selectedCycle.cycle_start,
                })
              }
              disabled={
                !selectedCycle ||
                selectedCycle.status === "paid" ||
                selectedCycle.status === "pending_receipt" ||
                payCycleMutation.isPending
              }
              data-testid="pay-confirm-btn"
            >
              <BadgeCheck className="h-4 w-4" />
              اعتماد دفع هذه الدورة
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Isolated Cycle Payment History Dialog */}
      <Dialog open={historyDialogOpen} onOpenChange={setHistoryDialogOpen}>
        <DialogContent className="max-h-[85svh] overflow-y-auto sm:max-w-xl" data-testid="payroll-history-dialog">
          <DialogHeader>
            <DialogTitle>تاريخ الدفع للدورات</DialogTitle>
            <DialogDescription>
              سجل دورات الموظف مع تواريخ الاعتماد والاستلام وحالة كل دفعة.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="history-employee-select">الموظف</Label>
              <select
                id="history-employee-select"
                value={historyEmployeeId}
                onChange={(e) => setHistoryEmployeeId(e.target.value)}
                className="h-9 w-full rounded-md border border-slate-200 bg-white px-3 text-sm"
                data-testid="history-employee-select"
              >
                {selectableHistoryEmployees.map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.name}
                  </option>
                ))}
              </select>
            </div>

            {historyCyclesQuery.isLoading ? (
              <LoadingBlock className="h-32" />
            ) : historyCyclesQuery.isError ? (
              <p className="rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">
                تعذّر تحميل سجل دورات الموظف.
              </p>
            ) : historyCycles.length === 0 ? (
              <p className="rounded-lg bg-slate-50 px-3 py-4 text-center text-xs text-slate-500">
                لا توجد دورات مسجلة لهذا الموظف.
              </p>
            ) : (
              <div className="space-y-2.5" data-testid="history-cycles-list">
                {historyCycles.map((cycle) => (
                  <div
                    key={cycle.cycle_start}
                    className="rounded-xl border border-slate-200 bg-slate-50/70 p-3"
                    data-testid={`history-cycle-row-${cycle.cycle_start}`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="text-xs font-semibold text-slate-600">
                          {cycle.is_current ? "الدورة الحالية" : "دورة سابقة"}
                        </span>
                        <p className="text-sm font-bold tabular-nums text-slate-900" dir="ltr">
                          {fmtDate(cycle.cycle_start)} ← {fmtDate(cycle.cycle_end)}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold tabular-nums text-teal-800">
                          {formatIQD(cycle.net)}
                        </span>
                        <StatusBadge
                          tone={
                            cycle.status === "paid"
                              ? "green"
                              : cycle.status === "pending_receipt"
                                ? "indigo"
                                : cycle.status === "draft"
                                  ? "amber"
                                  : "slate"
                          }
                          label={CYCLE_STATUS_TEXT[cycle.status]}
                        />
                      </div>
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-600">
                      <span>
                        اعتماد الإدارة:{" "}
                        <strong className="font-semibold text-slate-800">
                          {cycle.payment_approved_at ? fmtDate(cycle.payment_approved_at) : "لم يُعتمد بعد"}
                        </strong>
                      </span>
                      <span>
                        تأكيد استلام الموظف:{" "}
                        <strong className="font-semibold text-slate-800">
                          {cycle.received_at ?? cycle.paid_at
                            ? fmtDate((cycle.received_at ?? cycle.paid_at) as string)
                            : cycle.status === "pending_receipt"
                              ? "بانتظار الضغط على تم الاستلام"
                              : "—"}
                        </strong>
                      </span>
                      {cycle.status === "paid" && (
                        <span>أُرشف {formatNumber(cycle.archived_days)} يوم حضور</span>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="ms-auto h-7 px-2.5 text-[11px]"
                        disabled={pdfTargetKey !== null}
                        onClick={() =>
                          void handleDownloadPdf(`history-${historyEmployeeId}-${cycle.cycle_start}`, {
                            employeeId: historyEmployeeId,
                            cycleStart: cycle.cycle_start,
                            cycleEnd: cycle.cycle_end,
                            cycleOverride: cycle,
                          })
                        }
                        data-testid={`history-cycle-pdf-btn-${cycle.cycle_start}`}
                      >
                        {pdfTargetKey === `history-${historyEmployeeId}-${cycle.cycle_start}` ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <FileDown className="h-3.5 w-3.5" />
                        )}
                        تحميل PDF
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setHistoryDialogOpen(false)} data-testid="history-close-btn">
              إغلاق
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Employee Payroll Full Details Dialog */}
      <Dialog open={activeDetailsItem !== null} onOpenChange={(open) => !open && setDetailsFor(null)}>
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] max-w-xl overflow-y-auto overscroll-y-contain"
          data-testid="payroll-details-dialog"
        >
          <DialogHeader>
            <DialogTitle>
              تفاصيل راتب: {activeDetailsItem ? employeeName(activeDetailsItem.employee_id) : ""}
            </DialogTitle>
            <DialogDescription>
              ملخص الراتب والحوافز والخصومات والتأخير والغياب للدورة المحددة.
            </DialogDescription>
          </DialogHeader>

          {activeDetailsItem && (
            <div className="space-y-4">
              <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                <div className="flex min-w-0 items-center gap-3">
                  <EmployeeAvatar
                    name={detailsEmployee?.name ?? employeeName(activeDetailsItem.employee_id)}
                    photoUrl={
                      detailsEmployee?.has_photo
                        ? `${getApiOrigin()}/api/employees/${detailsEmployee.id}/photo`
                        : undefined
                    }
                    size="md"
                  />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold text-slate-900">
                      {detailsEmployee?.name ?? employeeName(activeDetailsItem.employee_id)}
                    </p>
                    <p className="truncate text-xs text-slate-600">
                      {detailsEmployee?.job_title || "—"}
                    </p>
                    <p className="mt-1 text-[11px] tabular-nums text-slate-500" dir="ltr">
                      {activeDetailsItem.cycle_start
                        ? `${fmtDate(activeDetailsItem.cycle_start)} ← ${fmtDate(activeDetailsItem.cycle_end)}`
                        : "—"}
                    </p>
                  </div>
                </div>
                <StatusBadge
                  tone={statusTone(activeDetailsItem.status)}
                  label={PAYROLL_STATUS_LABELS[activeDetailsItem.status]}
                  testid="payroll-details-status"
                />
              </section>

              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <p className="text-[11px] text-slate-500">الراتب الأساسي</p>
                  <p className="mt-1 text-sm font-bold tabular-nums text-slate-900">
                    {formatIQD(activeDetailsItem.base_salary)}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <p className="text-[11px] text-slate-500">البدلات</p>
                  <p className="mt-1 text-sm font-bold tabular-nums text-slate-900">
                    {formatIQD(activeDetailsItem.allowances)}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <p className="text-[11px] text-slate-500">الاستقطاعات الثابتة</p>
                  <p className="mt-1 text-sm font-bold tabular-nums text-red-700">
                    {formatIQD(activeDetailsItem.deductions)}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <p className="text-[11px] text-slate-500">الحوافز</p>
                  <p className="mt-1 text-sm font-bold tabular-nums text-emerald-700">
                    {activeDetailsItem.bonus_total > 0
                      ? `+${formatIQD(activeDetailsItem.bonus_total)}`
                      : "—"}
                  </p>
                </div>
                <div
                  className="rounded-xl border border-slate-200 bg-white p-3"
                  data-testid="payroll-details-overtime-bonus"
                >
                  <p className="text-[11px] text-slate-500">الوقت الإضافي</p>
                  <p className="mt-1 text-sm font-bold tabular-nums text-emerald-700">
                    {(activeDetailsItem.overtime_bonus ?? 0) > 0
                      ? `+${formatIQD(activeDetailsItem.overtime_bonus ?? 0)}`
                      : "—"}
                  </p>
                  {(activeDetailsItem.overtime_minutes ?? 0) > 0 && (
                    <p className="mt-0.5 text-[10px] text-emerald-600">
                      {lateLabel(activeDetailsItem.overtime_minutes ?? 0)}
                    </p>
                  )}
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <p className="text-[11px] text-slate-500">خصومات إدارية</p>
                  <p className="mt-1 text-sm font-bold tabular-nums text-rose-700">
                    {activeDetailsItem.adjustment_deductions > 0
                      ? `−${formatIQD(activeDetailsItem.adjustment_deductions)}`
                      : "—"}
                  </p>
                </div>
                <div className="col-span-2 flex items-center justify-between rounded-xl border border-teal-200 bg-teal-50/70 px-4 py-3 sm:col-span-3">
                  <p className="text-xs font-semibold text-teal-700">الصافي النهائي</p>
                  <p className="text-base font-extrabold tabular-nums text-teal-900">
                    {formatIQD(activeDetailsItem.net)}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3">
                  <p className="text-[11px] text-slate-500">دقائق التأخير</p>
                  <p className="mt-1 text-xs font-bold tabular-nums text-slate-800">
                    {activeDetailsItem.late_minutes + activeDetailsItem.away_minutes > 0
                      ? lateLabel(activeDetailsItem.late_minutes + activeDetailsItem.away_minutes)
                      : "في الوقت"}
                  </p>
                  {activeDetailsItem.away_minutes > 0 && (
                    <p className="mt-0.5 text-[10px] text-rose-600">
                      منها {lateLabel(activeDetailsItem.away_minutes)} خارج الموقع
                    </p>
                  )}
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3">
                  <p className="text-[11px] text-slate-500">خصم التأخير</p>
                  <p className="mt-1 text-xs font-bold tabular-nums text-rose-700">
                    {activeDetailsItem.late_deduction > 0
                      ? formatIQD(activeDetailsItem.late_deduction)
                      : "—"}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3">
                  <p className="text-[11px] text-slate-500">خصم الغياب</p>
                  <p className="mt-1 text-xs font-bold tabular-nums text-rose-700">
                    {activeDetailsItem.absence_deduction > 0
                      ? formatIQD(activeDetailsItem.absence_deduction)
                      : "—"}
                  </p>
                  {activeDetailsItem.absence_days > 0 && (
                    <p className="mt-0.5 text-[10px] text-rose-500">
                      {formatNumber(activeDetailsItem.absence_days)} يوم غياب
                    </p>
                  )}
                </div>
              </div>

              {(activeDetailsItem.payment_approved_at ||
                activeDetailsItem.received_at ||
                activeDetailsItem.paid_at) && (
                <div className="flex flex-wrap gap-x-4 gap-y-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
                  {activeDetailsItem.payment_approved_at && (
                    <span>
                      اعتماد الإدارة:{" "}
                      <strong className="text-slate-900">
                        {fmtDate(activeDetailsItem.payment_approved_at)}
                      </strong>
                    </span>
                  )}
                  {(activeDetailsItem.received_at ?? activeDetailsItem.paid_at) && (
                    <span>
                      تأكيد استلام الموظف:{" "}
                      <strong className="text-emerald-800">
                        {fmtDate((activeDetailsItem.received_at ?? activeDetailsItem.paid_at) as string)}
                      </strong>
                    </span>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => openAdjust(activeDetailsItem)}
                  data-testid="payroll-details-adjust-btn"
                >
                  <Gift className="h-4 w-4" />
                  حافز / خصم
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={activeDetailsItem.status !== "draft"}
                  onClick={() => openEdit(activeDetailsItem)}
                  data-testid="payroll-details-edit-btn"
                >
                  <Pencil className="h-4 w-4" />
                  تعديل
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    openPayDialog(activeDetailsItem.employee_id, activeDetailsItem.cycle_start)
                  }
                  data-testid="payroll-details-pay-btn"
                >
                  <BadgeCheck className="h-4 w-4" />
                  اعتماد الدفع
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    openPdfPicker({
                      id: activeDetailsItem.employee_id,
                      name: employeeName(activeDetailsItem.employee_id),
                    })
                  }
                  data-testid="payroll-details-pdf-btn"
                >
                  <FileDown className="h-4 w-4" />
                  تحميل PDF
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => openHistoryDialog(activeDetailsItem.employee_id)}
                  data-testid="payroll-details-history-btn"
                >
                  <History className="h-4 w-4" />
                  تاريخ الدفع
                </Button>
              </div>
            </div>
          )}

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setDetailsFor(null)}
              data-testid="payroll-details-close-btn"
            >
              إغلاق
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>تعديل بند: {editing ? employeeName(editing.employee_id) : ""}</DialogTitle>
            <DialogDescription>
              يُعاد حساب الصافي تلقائياً بعد الحفظ. خصما الغياب والتأخير يُحتسبان من سجل الحضور ولا يُعدّلان يدوياً.
            </DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="pay-allowances">البدلات (د.ع)</Label>
              <Input
                id="pay-allowances"
                type="number"
                min={0}
                value={editForm.allowances}
                onChange={(e) => setEditForm({ ...editForm, allowances: e.target.value })}
                data-testid="payroll-allowances-input"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="pay-deductions">الاستقطاعات (د.ع)</Label>
              <Input
                id="pay-deductions"
                type="number"
                min={0}
                value={editForm.deductions}
                onChange={(e) => setEditForm({ ...editForm, deductions: e.target.value })}
                data-testid="payroll-deductions-input"
              />
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setEditing(null)} data-testid="payroll-cancel-btn">
              إلغاء
            </Button>
            <Button onClick={saveEdit} disabled={updateMutation.isPending} data-testid="payroll-save-btn">
              حفظ
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <EmployeePdfCycleDialog
        employee={pdfPickerEmployee}
        employees={selectablePdfEmployees}
        open={pdfPickerOpen}
        onOpenChange={(open) => {
          setPdfPickerOpen(open);
          if (!open) setPdfPickerEmployee(null);
        }}
      />
    </FadeIn>
  );
}

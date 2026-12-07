import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { BadgeCheck, FileSpreadsheet, Gift, History, Pencil, Trash2 } from "lucide-react";

import { apiDelete, apiGet, apiPatch, apiPost } from "@/lib/api";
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

  const itemsQuery = useQuery({
    queryKey: ["payroll", month],
    queryFn: () => apiGet<PayrollItem[]>(`/payroll?month=${month}`),
  });
  const employeesQuery = useQuery({
    queryKey: ["employees"],
    queryFn: () => apiGet<Employee[]>("/employees"),
  });

  const items = itemsQuery.data ?? [];
  const employees = employeesQuery.data ?? [];
  const activeEmployees = employees.filter((e) => e.status === "active");
  const employeeName = (id: string) => employees.find((e) => e.id === id)?.name ?? "—";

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
  const effectiveCycleStart =
    payCycleStart && cycles.some((c) => c.cycle_start === payCycleStart)
      ? payCycleStart
      : (cycles.find((c) => c.status === "unpaid" || c.status === "draft") ?? cycles[0])
          ?.cycle_start ?? "";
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
    onSuccess: async () => {
      setAdjustForm({ kind: "bonus", amount: "", reason: "" });
      queryClient.invalidateQueries({ queryKey: ["adjustments"] });
      await apiPost<GenerateResult>("/payroll/generate", { month });
      queryClient.invalidateQueries({ queryKey: ["payroll"] });
      toast.success("تمت إضافة البند وتحديث المسير");
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const deleteAdjustMutation = useMutation({
    mutationFn: (id: string) => apiDelete<{ deleted: boolean }>(`/adjustments/${id}`),
    onSuccess: async () => {
      queryClient.invalidateQueries({ queryKey: ["adjustments"] });
      await apiPost<GenerateResult>("/payroll/generate", { month });
      queryClient.invalidateQueries({ queryKey: ["payroll"] });
      toast.success("تم حذف البند");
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

  const selectablePayEmployees =
    payEmployeeId && !activeEmployees.some((e) => e.id === payEmployeeId)
      ? employees
      : activeEmployees;

  const selectableHistoryEmployees =
    historyEmployeeId && !activeEmployees.some((e) => e.id === historyEmployeeId)
      ? employees
      : activeEmployees;

  const statusTone = (status: PayrollStatus) =>
    status === "paid" ? "green" : status === "pending_receipt" ? "indigo" : "amber";

  return (
    <FadeIn>
      <PageHeader
        title="مسير الرواتب"
        description={`توليد واعتماد رواتب شهر ${monthLabel(month)} — خصم الغياب والتأخير ومغادرة الموقع يُحتسب تلقائياً.`}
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

      {itemsQuery.isLoading ? (
        <LoadingBlock className="h-64" />
      ) : items.length === 0 ? (
        <EmptyState
          title="لا يوجد مسير لهذا الشهر"
          description="اضغط «توليد وتحديث المسير» لإنشاء بنود الرواتب، أو «اعتماد دفع» لتحديد دورة موظف."
        />
      ) : (
        <div className="rounded-2xl border border-slate-200 bg-white shadow-xs">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>الموظف</TableHead>
                <TableHead>الأساسي</TableHead>
                <TableHead>البدلات</TableHead>
                <TableHead>الدورة</TableHead>
                <TableHead>الاستقطاعات</TableHead>
                <TableHead>حوافز / خصومات</TableHead>
                <TableHead>دقائق التأخير</TableHead>
                <TableHead>خصم التأخير</TableHead>
                <TableHead>خصم الغياب</TableHead>
                <TableHead>الصافي</TableHead>
                <TableHead>الحالة</TableHead>
                <TableHead className="text-end">إجراءات</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((item) => (
                <TableRow key={item.id} data-testid={`payroll-row-${item.id}`}>
                  <TableCell className="text-sm font-semibold text-slate-900">
                    {employeeName(item.employee_id)}
                  </TableCell>
                  <TableCell className="text-sm tabular-nums text-slate-600">
                    {formatIQD(item.base_salary)}
                  </TableCell>
                  <TableCell className="text-sm tabular-nums text-slate-600">
                    {formatIQD(item.allowances)}
                  </TableCell>
                  <TableCell
                    className="text-[11px] tabular-nums text-slate-500"
                    dir="ltr"
                    data-testid={`payroll-cycle-${item.id}`}
                  >
                    {item.cycle_start ? `${fmtDate(item.cycle_start)} ← ${fmtDate(item.cycle_end)}` : "—"}
                  </TableCell>
                  <TableCell className="text-sm tabular-nums text-red-700">
                    {formatIQD(item.deductions)}
                  </TableCell>
                  <TableCell className="text-xs tabular-nums" data-testid={`payroll-adjustments-${item.id}`}>
                    {item.bonus_total > 0 && (
                      <span className="block text-emerald-700">+{formatIQD(item.bonus_total)}</span>
                    )}
                    {item.adjustment_deductions > 0 && (
                      <span className="block text-rose-700">−{formatIQD(item.adjustment_deductions)}</span>
                    )}
                    {item.bonus_total === 0 && item.adjustment_deductions === 0 && (
                      <span className="text-slate-400">—</span>
                    )}
                  </TableCell>
                  <TableCell
                    className="text-sm tabular-nums text-slate-600"
                    data-testid={`payroll-late-minutes-${item.id}`}
                  >
                    {item.late_minutes + item.away_minutes > 0 ? (
                      <span className="inline-flex flex-col">
                        <span className="text-amber-700">{lateLabel(item.late_minutes + item.away_minutes)}</span>
                        {item.away_minutes > 0 && (
                          <span className="text-[10px] text-rose-600">
                            منها {lateLabel(item.away_minutes)} خارج الموقع
                          </span>
                        )}
                      </span>
                    ) : (
                      <span className="text-emerald-700">في الوقت</span>
                    )}
                  </TableCell>
                  <TableCell
                    className="text-sm tabular-nums text-rose-700"
                    data-testid={`payroll-late-deduction-${item.id}`}
                  >
                    {item.late_deduction > 0 ? formatIQD(item.late_deduction) : <span className="text-slate-400">—</span>}
                  </TableCell>
                  <TableCell
                    className="text-sm tabular-nums text-rose-700"
                    data-testid={`payroll-absence-deduction-${item.id}`}
                  >
                    {item.absence_deduction > 0 ? (
                      <span className="inline-flex flex-col">
                        <span>{formatIQD(item.absence_deduction)}</span>
                        <span className="text-[10px] text-rose-500">
                          {formatNumber(item.absence_days)} يوم غياب
                        </span>
                      </span>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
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
                    <div className="flex items-center justify-end gap-1.5 whitespace-nowrap">
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        onClick={() => openAdjust(item)}
                        data-testid={`payroll-adjust-btn-${item.id}`}
                        title="إضافة حافز أو خصم بسبب"
                      >
                        <Gift className="h-4 w-4" />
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
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => openPayDialog(item.employee_id, item.cycle_start)}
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
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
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
                {selectablePayEmployees.map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.name}
                  </option>
                ))}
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

                <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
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
                  <div className="col-span-2 rounded-lg bg-teal-50 px-3 py-2 sm:col-span-3">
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

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setPayDialogOpen(false)} data-testid="pay-cancel-btn">
              {selectedCycle?.status === "paid" || selectedCycle?.status === "pending_receipt"
                ? "إغلاق"
                : "إلغاء"}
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
    </FadeIn>
  );
}

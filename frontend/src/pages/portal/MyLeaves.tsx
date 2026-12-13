import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { CalendarPlus, Trash2, Wallet } from "lucide-react";
import { apiDelete, apiGet, apiPost } from "@/lib/api";
import { errorText, fmtDate, formatIQD, formatNumber, todayStr } from "@/lib/format";
import { leaveRequestDates, type LeaveDuration } from "@/lib/leave-date-range";
import { validateSalaryDeductionInput } from "@/lib/salary-deduction";
import {
  DEDUCTION_STATUS_LABELS,
  LEAVE_STATUS_LABELS,
  LEAVE_TYPE_LABELS,
  type LeaveBalance,
  type LeaveRequest,
  type LeaveType,
  type MySalaryDeductionsResponse,
  type SalaryDeductionRequest,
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
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  CardSection,
  EmptyState,
  FadeIn,
  LoadingBlock,
  PageHeader,
  StatusBadge,
} from "@/components/shared";

type PortalRequestSection = "leaves" | "deductions";

export default function MyLeaves() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const section: PortalRequestSection =
    searchParams.get("tab") === "deductions" ? "deductions" : "leaves";

  const handleSectionChange = (value: string) => {
    const next: PortalRequestSection = value === "deductions" ? "deductions" : "leaves";
    setSearchParams(next === "deductions" ? { tab: "deductions" } : {}, { replace: true });
  };

  // --- Leaves queries & state ---
  const leavesQuery = useQuery({
    queryKey: ["me", "leaves"],
    queryFn: () => apiGet<LeaveRequest[]>("/me/leaves"),
  });
  const balanceQuery = useQuery({
    queryKey: ["me", "leave-balance"],
    queryFn: () => apiGet<LeaveBalance>("/me/leave-balance"),
  });

  const myLeaves = leavesQuery.data ?? [];
  const balance = balanceQuery.data;
  const quotaExhausted = !!balance && balance.remaining <= 0;

  const [leaveOpen, setLeaveOpen] = useState(false);
  const [leaveForm, setLeaveForm] = useState<{
    leave_type: LeaveType;
    duration: LeaveDuration;
    single_date: string;
    start_date: string;
    end_date: string;
    reason: string;
  }>({
    leave_type: "annual",
    duration: "range",
    single_date: todayStr(),
    start_date: todayStr(),
    end_date: todayStr(),
    reason: "",
  });

  const leaveMutation = useMutation({
    mutationFn: () => {
      const dates = leaveRequestDates(
        leaveForm.duration,
        leaveForm.single_date,
        leaveForm.start_date,
        leaveForm.end_date,
      );
      return apiPost<LeaveRequest>("/me/leaves", {
        leave_type: leaveForm.leave_type,
        ...dates,
        reason: leaveForm.reason,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["me"] });
      setLeaveOpen(false);
      toast.success("تم إرسال طلب الإجازة — بانتظار موافقة المدير");
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const submitLeave = () => {
    const { start_date, end_date } = leaveRequestDates(
      leaveForm.duration,
      leaveForm.single_date,
      leaveForm.start_date,
      leaveForm.end_date,
    );
    if (!start_date || !end_date) {
      toast.error("اختر تاريخ الإجازة");
      return;
    }
    if (end_date < start_date) {
      toast.error("تاريخ النهاية يجب أن يكون بعد تاريخ البداية");
      return;
    }
    leaveMutation.mutate();
  };

  // --- Salary deduction queries & state ---
  const deductionsQuery = useQuery({
    queryKey: ["me", "salary-deductions"],
    queryFn: () => apiGet<MySalaryDeductionsResponse>("/me/salary-deductions"),
  });
  const deductionSummary = deductionsQuery.data?.summary;
  const myDeductions = deductionsQuery.data?.requests ?? [];

  const [deductionOpen, setDeductionOpen] = useState(false);
  const [deductionAmount, setDeductionAmount] = useState("");
  const [deductionReason, setDeductionReason] = useState("");

  const deductionValidation = validateSalaryDeductionInput(
    deductionAmount,
    deductionSummary?.available_net ?? 0,
    deductionSummary?.can_request ?? false,
    deductionSummary?.blocked_reason ?? "",
  );

  const deductionMutation = useMutation({
    mutationFn: () =>
      apiPost<SalaryDeductionRequest>("/me/salary-deductions", {
        amount: deductionValidation.numericAmount,
        reason: deductionReason.trim(),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["me"] });
      setDeductionOpen(false);
      setDeductionAmount("");
      setDeductionReason("");
      toast.success("تم إرسال طلب الاستقطاع من الراتب — بانتظار موافقة الإدارة");
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const cancelDeductionMutation = useMutation({
    mutationFn: (id: string) => apiDelete(`/me/salary-deductions/${id}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["me"] });
      toast.success("تم سحب طلب الاستقطاع");
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const submitDeduction = () => {
    if (!deductionValidation.valid) {
      toast.error(deductionValidation.error ?? "تحقق من المبلغ المطلوب");
      return;
    }
    deductionMutation.mutate();
  };

  return (
    <FadeIn>
      <PageHeader
        title="طلباتي"
        description="تقديم ومتابعة طلبات الإجازة وطلبات الاستقطاع المسبق من الراتب."
        testid="my-leaves-title"
      />

      <Tabs value={section} onValueChange={handleSectionChange} className="mb-5">
        <TabsList className="grid w-full grid-cols-2" data-testid="my-requests-section-tabs">
          <TabsTrigger
            value="leaves"
            className="min-h-10 whitespace-nowrap"
            data-testid="my-requests-tab-leaves"
          >
            طلب إجازة
          </TabsTrigger>
          <TabsTrigger
            value="deductions"
            className="min-h-10 whitespace-nowrap"
            data-testid="my-requests-tab-deductions"
          >
            طلب استقطاع من الراتب
          </TabsTrigger>
        </TabsList>
      </Tabs>

      {section === "leaves" ? (
        <div className="space-y-5">
          {balanceQuery.isLoading ? (
            <LoadingBlock className="h-28" />
          ) : balance ? (
            <div
              className="rounded-2xl border border-teal-100 bg-teal-50/70 p-5 shadow-xs"
              data-testid="leave-balance-box"
            >
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-sm font-semibold text-teal-900">المتبقي هذه الدورة</span>
                <span
                  className="text-2xl font-extrabold tabular-nums text-teal-800"
                  data-testid="leave-remaining"
                >
                  {formatNumber(balance.remaining)} / {formatNumber(balance.quota)}
                </span>
              </div>
              <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-teal-200/60">
                <div
                  className="h-full rounded-full bg-teal-600 transition-all duration-300"
                  style={{
                    width: `${balance.quota > 0 ? Math.min(100, (balance.used / balance.quota) * 100) : 100}%`,
                  }}
                />
              </div>
              <p className="mt-2 text-xs tabular-nums text-teal-800/80">
                الدورة: {fmtDate(balance.cycle_start)} ← {fmtDate(balance.cycle_end)} · المستخدم{" "}
                {formatNumber(balance.used)}
              </p>
            </div>
          ) : null}

          <Button
            className="min-h-11 w-full"
            size="lg"
            onClick={() => setLeaveOpen(true)}
            disabled={quotaExhausted}
            data-testid="my-leave-request-btn"
          >
            <CalendarPlus className="h-4 w-4" />
            {quotaExhausted ? "نفد رصيد الدورة" : "طلب إجازة"}
          </Button>

          {quotaExhausted && (
            <p
              className="rounded-xl bg-amber-50 px-4 py-3 text-xs text-amber-800"
              data-testid="quota-exhausted-note"
            >
              استنفدت عدد الإجازات المسموح ({formatNumber(balance!.quota)}) خلال دورتك الحالية. يمكنك
              التقديم بعد {fmtDate(balance!.cycle_end)}.
            </p>
          )}

          <CardSection title="طلبات الإجازة" testid="my-leaves-card">
            {leavesQuery.isLoading ? (
              <LoadingBlock className="h-40" />
            ) : myLeaves.length === 0 ? (
              <EmptyState title="لا توجد طلبات إجازة" description="قدّم طلب الإجازة الأول." />
            ) : (
              <div className="space-y-2">
                {myLeaves.map((leave) => (
                  <div
                    key={leave.id}
                    data-testid={`my-leave-row-${leave.id}`}
                    className="rounded-xl border border-slate-100 bg-slate-50/60 px-4 py-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-slate-800">
                        {LEAVE_TYPE_LABELS[leave.leave_type]}
                      </span>
                      <StatusBadge
                        tone={
                          leave.status === "pending"
                            ? "amber"
                            : leave.status === "approved"
                              ? "green"
                              : "red"
                        }
                        label={LEAVE_STATUS_LABELS[leave.status]}
                        testid={`my-leave-status-${leave.id}`}
                      />
                    </div>
                    <p className="mt-1 text-xs tabular-nums text-slate-500">
                      {leave.start_date === leave.end_date
                        ? fmtDate(leave.start_date)
                        : `${fmtDate(leave.start_date)} ← ${fmtDate(leave.end_date)}`}
                    </p>
                    {leave.reason && (
                      <p className="mt-1 text-xs text-slate-500">السبب: {leave.reason}</p>
                    )}
                    {leave.manager_note && (
                      <p className="mt-1 text-xs text-slate-500">ملاحظة المدير: {leave.manager_note}</p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </CardSection>
        </div>
      ) : (
        <div className="space-y-5" data-testid="my-deductions-section">
          {deductionsQuery.isLoading ? (
            <LoadingBlock className="h-32" />
          ) : deductionSummary ? (
            <div
              className="rounded-2xl border border-teal-100 bg-teal-50/70 p-5 shadow-xs"
              data-testid="deduction-available-box"
            >
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-sm font-semibold text-teal-900">
                  صافي الراتب المتاح للاستقطاع
                </span>
                <span
                  className="text-2xl font-extrabold tabular-nums text-teal-800"
                  data-testid="deduction-available-net"
                >
                  {formatIQD(deductionSummary.available_net)}
                </span>
              </div>
              <p className="mt-2 text-xs tabular-nums text-teal-800/80">
                الدورة الحالية:{" "}
                <span dir="ltr">
                  {fmtDate(deductionSummary.cycle_start)} ← {fmtDate(deductionSummary.cycle_end)}
                </span>
              </p>
              {(deductionSummary.adjustment_deductions > 0 ||
                deductionSummary.pending_requests_total > 0) && (
                <p className="mt-1.5 text-xs tabular-nums text-teal-900/75">
                  {deductionSummary.adjustment_deductions > 0 && (
                    <span>
                      الاستقطاعات المعتمدة: {formatIQD(deductionSummary.adjustment_deductions)}
                    </span>
                  )}
                  {deductionSummary.adjustment_deductions > 0 &&
                    deductionSummary.pending_requests_total > 0 && <span> · </span>}
                  {deductionSummary.pending_requests_total > 0 && (
                    <span>
                      طلبات قيد المراجعة: {formatIQD(deductionSummary.pending_requests_total)}
                    </span>
                  )}
                </p>
              )}
            </div>
          ) : null}

          <Button
            className="min-h-11 w-full"
            size="lg"
            onClick={() => setDeductionOpen(true)}
            disabled={!deductionSummary?.can_request}
            data-testid="my-deduction-request-btn"
          >
            <Wallet className="h-4 w-4" />
            طلب استقطاع من الراتب
          </Button>

          {deductionSummary && !deductionSummary.can_request && deductionSummary.blocked_reason && (
            <p
              className="rounded-xl bg-amber-50 px-4 py-3 text-xs text-amber-800"
              data-testid="deduction-blocked-note"
            >
              {deductionSummary.blocked_reason}
            </p>
          )}

          <CardSection title="طلبات الاستقطاع من الراتب" testid="my-deductions-card">
            {deductionsQuery.isLoading ? (
              <LoadingBlock className="h-40" />
            ) : myDeductions.length === 0 ? (
              <EmptyState
                title="لا توجد طلبات استقطاع"
                description="يمكنك طلب جزء من راتبك المتاح ليُخصم من دورتك الحالية بعد موافقة الإدارة."
              />
            ) : (
              <div className="space-y-2">
                {myDeductions.map((item) => (
                  <div
                    key={item.id}
                    data-testid={`my-deduction-row-${item.id}`}
                    className="rounded-xl border border-slate-100 bg-slate-50/60 px-4 py-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold tabular-nums text-slate-900">
                        {formatIQD(item.amount)}
                      </span>
                      <StatusBadge
                        tone={
                          item.status === "pending"
                            ? "amber"
                            : item.status === "approved"
                              ? "green"
                              : "red"
                        }
                        label={DEDUCTION_STATUS_LABELS[item.status]}
                        testid={`my-deduction-status-${item.id}`}
                      />
                    </div>
                    <p className="mt-1 text-xs tabular-nums text-slate-500">
                      الدورة:{" "}
                      <span dir="ltr">
                        {fmtDate(item.cycle_start)} ← {fmtDate(item.cycle_end)}
                      </span>
                      {item.date ? ` · ${fmtDate(item.date)}` : ""}
                    </p>
                    {item.reason && (
                      <p className="mt-1 text-xs text-slate-600">السبب: {item.reason}</p>
                    )}
                    {item.manager_note && (
                      <p className="mt-1 text-xs text-slate-500">
                        ملاحظة الإدارة: {item.manager_note}
                      </p>
                    )}
                    {item.status === "approved" && (
                      <p className="mt-1 text-[11px] font-medium text-emerald-700">
                        تمت الموافقة وإضافة الاستقطاع إلى كشف راتب الدورة.
                      </p>
                    )}
                    {item.status === "pending" && (
                      <div className="mt-2 flex justify-end border-t border-slate-200/60 pt-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-8 text-xs text-rose-600 hover:text-rose-700"
                          onClick={() => cancelDeductionMutation.mutate(item.id)}
                          disabled={cancelDeductionMutation.isPending}
                          data-testid={`my-deduction-cancel-btn-${item.id}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          سحب الطلب
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </CardSection>
        </div>
      )}

      {/* Leave request dialog */}
      <Dialog open={leaveOpen} onOpenChange={setLeaveOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>طلب إجازة جديد</DialogTitle>
            <DialogDescription>
              {balance
                ? `المتبقي ${formatNumber(balance.remaining)} من ${formatNumber(balance.quota)} خلال دورتك الحالية (${fmtDate(balance.cycle_start)} ← ${fmtDate(balance.cycle_end)}).`
                : "سيصل طلبك إلى المدير للمراجعة."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>نوع الإجازة</Label>
              <Select
                value={leaveForm.leave_type}
                onValueChange={(v: string) =>
                  setLeaveForm({ ...leaveForm, leave_type: v as LeaveType })
                }
              >
                <SelectTrigger data-testid="leave-type-select">
                  <SelectValue>{(v: string) => LEAVE_TYPE_LABELS[v as LeaveType]}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="annual">سنوية</SelectItem>
                  <SelectItem value="sick">مرضية</SelectItem>
                  <SelectItem value="unpaid">بدون راتب</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>مدة الإجازة</Label>
              <Select
                value={leaveForm.duration}
                onValueChange={(value: string) =>
                  setLeaveForm({ ...leaveForm, duration: value as LeaveDuration })
                }
              >
                <SelectTrigger data-testid="leave-duration-select">
                  <SelectValue>
                    {(value: string) =>
                      value === "single" ? "إجازة يومية (يوم واحد)" : "عدة أيام"
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="range">عدة أيام</SelectItem>
                  <SelectItem value="single">إجازة يومية (يوم واحد)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {leaveForm.duration === "single" ? (
              <div className="space-y-2">
                <Label htmlFor="leave-single-date">تاريخ الإجازة</Label>
                <Input
                  id="leave-single-date"
                  type="date"
                  value={leaveForm.single_date}
                  onChange={(e) => setLeaveForm({ ...leaveForm, single_date: e.target.value })}
                  data-testid="leave-single-date-input"
                />
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-2">
                  <Label htmlFor="leave-start">من تاريخ</Label>
                  <Input
                    id="leave-start"
                    type="date"
                    value={leaveForm.start_date}
                    onChange={(e) => setLeaveForm({ ...leaveForm, start_date: e.target.value })}
                    data-testid="leave-start-input"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="leave-end">إلى تاريخ</Label>
                  <Input
                    id="leave-end"
                    type="date"
                    value={leaveForm.end_date}
                    onChange={(e) => setLeaveForm({ ...leaveForm, end_date: e.target.value })}
                    data-testid="leave-end-input"
                  />
                </div>
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="leave-reason">السبب</Label>
              <Textarea
                id="leave-reason"
                rows={3}
                value={leaveForm.reason}
                onChange={(e) => setLeaveForm({ ...leaveForm, reason: e.target.value })}
                placeholder="اكتب سبب الإجازة (اختياري)"
                data-testid="leave-reason-input"
              />
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button
              variant="outline"
              onClick={() => setLeaveOpen(false)}
              data-testid="leave-cancel-btn"
            >
              إلغاء
            </Button>
            <Button
              onClick={submitLeave}
              disabled={leaveMutation.isPending}
              data-testid="leave-submit-btn"
            >
              إرسال الطلب
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Salary deduction request dialog */}
      <Dialog open={deductionOpen} onOpenChange={setDeductionOpen}>
        <DialogContent className="max-w-md" data-testid="my-deduction-dialog">
          <DialogHeader>
            <DialogTitle>طلب استقطاع من الراتب</DialogTitle>
            <DialogDescription>
              {deductionSummary
                ? `يمكنك طلب مبلغ يصل إلى ${formatIQD(deductionSummary.available_net)} ليُخصم من دورتك الحالية بعد موافقة الإدارة.`
                : "سيصل طلبك إلى الإدارة للموافقة والخصم من دورتك الحالية."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="deduction-amount">المبلغ المطلوب (د.ع)</Label>
                {deductionSummary && (
                  <span className="text-[11px] tabular-nums text-slate-500">
                    الحد الأقصى: {formatIQD(deductionSummary.available_net)}
                  </span>
                )}
              </div>
              <Input
                id="deduction-amount"
                type="number"
                inputMode="numeric"
                min={1}
                max={deductionSummary?.available_net ?? undefined}
                value={deductionAmount}
                onChange={(e) => setDeductionAmount(e.target.value)}
                placeholder="مثال: 150000"
                className="tabular-nums"
                data-testid="deduction-amount-input"
              />
              {deductionAmount.trim() !== "" && !deductionValidation.valid && deductionValidation.error && (
                <p className="text-xs font-medium text-rose-600" data-testid="deduction-validation-error">
                  {deductionValidation.error}
                </p>
              )}
              {deductionValidation.valid && (
                <p className="text-xs tabular-nums text-teal-700" data-testid="deduction-remaining-preview">
                  الصافي المتبقي بعد الاستقطاع: {formatIQD(deductionValidation.remainingAfter)}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="deduction-reason">السبب</Label>
              <Textarea
                id="deduction-reason"
                rows={3}
                value={deductionReason}
                onChange={(e) => setDeductionReason(e.target.value)}
                placeholder="اكتب سبب طلب الاستقطاع (اختياري — يظهر في كشف الراتب)"
                data-testid="deduction-reason-input"
              />
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button
              variant="outline"
              onClick={() => setDeductionOpen(false)}
              data-testid="deduction-cancel-btn"
            >
              إلغاء
            </Button>
            <Button
              onClick={submitDeduction}
              disabled={deductionMutation.isPending || !deductionValidation.valid}
              data-testid="deduction-submit-btn"
            >
              إرسال الطلب
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </FadeIn>
  );
}

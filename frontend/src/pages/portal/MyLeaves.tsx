import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import {
  ArrowRight,
  CalendarDays,
  CalendarPlus,
  ChevronLeft,
  Trash2,
  Wallet,
} from "lucide-react";
import { apiDelete, apiGet, apiPost } from "@/lib/api";
import { errorText, fmtDate, formatIQD, formatNumber, todayStr } from "@/lib/format";
import { leaveRequestDates, type LeaveDuration } from "@/lib/leave-date-range";
import {
  resolvePortalRequestSection,
  validateSalaryDeductionInput,
  type PortalRequestSection,
} from "@/lib/salary-deduction";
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
import { Textarea } from "@/components/ui/textarea";
import {
  CardSection,
  EmptyState,
  FadeIn,
  LoadingBlock,
  PageHeader,
  StatusBadge,
} from "@/components/shared";

export default function MyLeaves() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const section = resolvePortalRequestSection(searchParams.get("tab"));

  const openSection = (next: PortalRequestSection) => {
    setSearchParams({ tab: next });
  };

  const closeSection = () => {
    setSearchParams({});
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

  const otherDeductionsTotal = deductionSummary
    ? deductionSummary.adjustment_deductions + deductionSummary.manual_deductions
    : 0;

  return (
    <FadeIn>
      <PageHeader
        title="طلباتي"
        description={
          section === null
            ? "اختر القسم المطلوب لتقديم ومتابعة طلبات الإجازة أو الاستقطاع من الراتب."
            : section === "leaves"
              ? "تقديم طلب إجازة جديدة ومتابعة رصيد الإجازات في دورتك الحالية."
              : "طلب استقطاع مسبق من مستحقات أيامك المكتملة في دورتك الحالية."
        }
        testid="my-leaves-title"
      />

      {section === null ? (
        <div
          key="chooser"
          className="azo-section-enter grid grid-cols-1 gap-4 sm:grid-cols-2"
          data-testid="my-requests-chooser"
        >
          <button
            type="button"
            onClick={() => openSection("leaves")}
            data-testid="choose-leaves-card"
            className="group flex min-h-44 transform-gpu flex-col justify-between rounded-2xl border border-slate-200 bg-white p-6 text-start shadow-xs transition-[transform,border-color,box-shadow,background-color] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:border-teal-300 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 active:scale-[0.99] dark:border-slate-700/80 dark:bg-slate-800/85 dark:hover:border-teal-500/60 dark:hover:bg-slate-800"
          >
            <div>
              <div className="flex items-start justify-between gap-3">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-teal-500/12 text-teal-600 dark:bg-teal-400/15 dark:text-teal-300">
                  <CalendarDays className="h-6 w-6" />
                </div>
                <ChevronLeft className="h-5 w-5 text-slate-400 transition-transform group-hover:-translate-x-1 group-hover:text-teal-600 dark:text-slate-500 dark:group-hover:text-teal-300" />
              </div>
              <h2 className="mt-4 text-lg font-bold text-slate-900 dark:text-slate-100">
                الإجازات
              </h2>
              <p className="mt-1 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                تقديم طلب إجازة سنوية أو مرضية أو بدون راتب ومتابعة حالة الطلبات.
              </p>
            </div>
            <div className="mt-5 flex items-center justify-between border-t border-slate-200/80 pt-3 text-xs dark:border-slate-700/80">
              <span className="text-slate-500 dark:text-slate-400">رصيد الدورة</span>
              <span className="font-bold tabular-nums text-teal-700 dark:text-teal-300">
                {balance
                  ? `متبقي ${formatNumber(balance.remaining)} من ${formatNumber(balance.quota)}`
                  : `${formatNumber(myLeaves.length)} طلب`}
              </span>
            </div>
          </button>

          <button
            type="button"
            onClick={() => openSection("deductions")}
            data-testid="choose-deductions-card"
            className="group flex min-h-44 transform-gpu flex-col justify-between rounded-2xl border border-slate-200 bg-white p-6 text-start shadow-xs transition-[transform,border-color,box-shadow,background-color] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:border-emerald-300 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 active:scale-[0.99] dark:border-slate-700/80 dark:bg-slate-800/85 dark:hover:border-emerald-500/60 dark:hover:bg-slate-800"
          >
            <div>
              <div className="flex items-start justify-between gap-3">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-emerald-500/12 text-emerald-600 dark:bg-emerald-400/15 dark:text-emerald-300">
                  <Wallet className="h-6 w-6" />
                </div>
                <ChevronLeft className="h-5 w-5 text-slate-400 transition-transform group-hover:-translate-x-1 group-hover:text-emerald-600 dark:text-slate-500 dark:group-hover:text-emerald-300" />
              </div>
              <h2 className="mt-4 text-lg font-bold text-slate-900 dark:text-slate-100">
                استقطاع من الراتب
              </h2>
              <p className="mt-1 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                طلب دفعة مسبقة بحد أقصى صافي مستحقات الأيام المكتملة بعد الخصومات.
              </p>
            </div>
            <div className="mt-5 flex items-center justify-between border-t border-slate-200/80 pt-3 text-xs dark:border-slate-700/80">
              <span className="text-slate-500 dark:text-slate-400">المتاح للاستقطاع</span>
              <span className="font-bold tabular-nums text-emerald-700 dark:text-emerald-300">
                {deductionSummary ? formatIQD(deductionSummary.available_net) : "—"}
              </span>
            </div>
          </button>
        </div>
      ) : (
        <div key={section} className="azo-section-enter">
          <div className="mb-5 flex items-center justify-between gap-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={closeSection}
              data-testid="my-requests-back-btn"
              className="min-h-10 gap-2 rounded-xl border-slate-200 bg-white px-3.5 text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800/90 dark:text-slate-100 dark:hover:bg-slate-800"
            >
              <ArrowRight className="h-4 w-4" />
              العودة إلى طلباتي
            </Button>
            <span className="text-sm font-bold text-slate-700 dark:text-slate-200">
              {section === "leaves" ? "قسم الإجازات" : "قسم استقطاع من الراتب"}
            </span>
          </div>

          {section === "leaves" ? (
            <div className="space-y-5" data-testid="my-leaves-section">
              {balanceQuery.isLoading ? (
                <LoadingBlock className="h-28" />
              ) : balance ? (
                <div
                  className="rounded-2xl border border-teal-200/80 bg-teal-50/80 p-5 shadow-xs dark:border-teal-500/35 dark:bg-teal-950/55"
                  data-testid="leave-balance-box"
                >
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="text-sm font-semibold text-teal-950 dark:text-teal-100">
                      المتبقي هذه الدورة
                    </span>
                    <span
                      className="text-2xl font-extrabold tabular-nums text-teal-800 dark:text-teal-300"
                      data-testid="leave-remaining"
                    >
                      {formatNumber(balance.remaining)} / {formatNumber(balance.quota)}
                    </span>
                  </div>
                  <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-teal-200/70 dark:bg-teal-900/70">
                    <div
                      className="h-full rounded-full bg-teal-600 transition-all duration-300 dark:bg-teal-400"
                      style={{
                        width: `${balance.quota > 0 ? Math.min(100, (balance.used / balance.quota) * 100) : 100}%`,
                      }}
                    />
                  </div>
                  <p className="mt-2 text-xs tabular-nums text-teal-800 dark:text-teal-200/90">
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
                  className="rounded-xl border border-amber-200/80 bg-amber-50 px-4 py-3 text-xs text-amber-800 dark:border-amber-500/35 dark:bg-amber-950/50 dark:text-amber-200"
                  data-testid="quota-exhausted-note"
                >
                  استنفدت عدد الإجازات المسموح ({formatNumber(balance!.quota)}) خلال دورتك الحالية.
                  يمكنك التقديم بعد {fmtDate(balance!.cycle_end)}.
                </p>
              )}

              <CardSection title="طلبات الإجازة" testid="my-leaves-card">
                {leavesQuery.isLoading ? (
                  <LoadingBlock className="h-40" />
                ) : myLeaves.length === 0 ? (
                  <EmptyState title="لا توجد طلبات إجازة" description="قدّم طلب الإجازة الأول." />
                ) : (
                  <div className="space-y-2.5">
                    {myLeaves.map((leave) => (
                      <div
                        key={leave.id}
                        data-testid={`my-leave-row-${leave.id}`}
                        className="rounded-xl border border-slate-200/80 bg-slate-50/70 px-4 py-3 dark:border-slate-700/70 dark:bg-slate-800/55"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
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
                        <p className="mt-1 text-xs tabular-nums text-slate-600 dark:text-slate-300">
                          {leave.start_date === leave.end_date
                            ? fmtDate(leave.start_date)
                            : `${fmtDate(leave.start_date)} ← ${fmtDate(leave.end_date)}`}
                        </p>
                        {leave.reason && (
                          <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                            السبب: {leave.reason}
                          </p>
                        )}
                        {leave.manager_note && (
                          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                            ملاحظة المدير: {leave.manager_note}
                          </p>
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
                <LoadingBlock className="h-36" />
              ) : deductionSummary ? (
                <div
                  className="rounded-2xl border border-teal-200/80 bg-teal-50/80 p-5 shadow-xs dark:border-teal-500/35 dark:bg-teal-950/55"
                  data-testid="deduction-available-box"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-sm font-semibold text-teal-950 dark:text-teal-100">
                      صافي الراتب المتاح للاستقطاع
                    </span>
                    <span
                      className="text-2xl font-extrabold tabular-nums text-teal-800 dark:text-teal-300"
                      data-testid="deduction-available-net"
                    >
                      {formatIQD(deductionSummary.available_net)}
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs tabular-nums text-teal-800 dark:text-teal-200/90">
                    الدورة الحالية:{" "}
                    <span dir="ltr">
                      {fmtDate(deductionSummary.cycle_start)} ← {fmtDate(deductionSummary.cycle_end)}
                    </span>
                  </p>

                  <div className="mt-4 space-y-2 border-t border-teal-200/80 pt-3 text-xs dark:border-teal-500/25">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-teal-900 dark:text-teal-100/90">
                        مستحق الأيام المكتملة ({formatNumber(deductionSummary.completed_days)} يوم)
                      </span>
                      <span
                        className="font-bold tabular-nums text-teal-950 dark:text-teal-50"
                        data-testid="deduction-earned-salary"
                      >
                        {formatIQD(deductionSummary.earned_salary)}
                      </span>
                    </div>
                    {deductionSummary.bonus_total > 0 && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-emerald-800 dark:text-emerald-300">
                          المكافآت والحوافز
                        </span>
                        <span className="font-semibold tabular-nums text-emerald-700 dark:text-emerald-300">
                          + {formatIQD(deductionSummary.bonus_total)}
                        </span>
                      </div>
                    )}
                    {deductionSummary.late_deduction > 0 && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-rose-800 dark:text-rose-300">
                          خصم التأخير والمغادرة
                        </span>
                        <span
                          className="font-semibold tabular-nums text-rose-700 dark:text-rose-300"
                          data-testid="deduction-late-amount"
                        >
                          - {formatIQD(deductionSummary.late_deduction)}
                        </span>
                      </div>
                    )}
                    {deductionSummary.absence_deduction > 0 && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-rose-800 dark:text-rose-300">خصم الغياب</span>
                        <span
                          className="font-semibold tabular-nums text-rose-700 dark:text-rose-300"
                          data-testid="deduction-absence-amount"
                        >
                          - {formatIQD(deductionSummary.absence_deduction)}
                        </span>
                      </div>
                    )}
                    {otherDeductionsTotal > 0 && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-rose-800 dark:text-rose-300">
                          استقطاعات وخصومات معتمدة
                        </span>
                        <span className="font-semibold tabular-nums text-rose-700 dark:text-rose-300">
                          - {formatIQD(otherDeductionsTotal)}
                        </span>
                      </div>
                    )}
                    {deductionSummary.pending_requests_total > 0 && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-amber-800 dark:text-amber-300">
                          طلبات قيد المراجعة
                        </span>
                        <span
                          className="font-semibold tabular-nums text-amber-800 dark:text-amber-300"
                          data-testid="deduction-pending-total"
                        >
                          - {formatIQD(deductionSummary.pending_requests_total)}
                        </span>
                      </div>
                    )}
                  </div>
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

              {deductionSummary &&
                !deductionSummary.can_request &&
                deductionSummary.blocked_reason && (
                  <p
                    className="rounded-xl border border-amber-200/80 bg-amber-50 px-4 py-3 text-xs text-amber-900 dark:border-amber-500/35 dark:bg-amber-950/50 dark:text-amber-200"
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
                    description="يمكنك طلب جزء من مستحقات أيامك المكتملة ليُخصم من دورتك الحالية بعد موافقة الإدارة."
                  />
                ) : (
                  <div className="space-y-2.5">
                    {myDeductions.map((item) => (
                      <div
                        key={item.id}
                        data-testid={`my-deduction-row-${item.id}`}
                        className="rounded-xl border border-slate-200/80 bg-slate-50/70 px-4 py-3 dark:border-slate-700/70 dark:bg-slate-800/55"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-bold tabular-nums text-slate-900 dark:text-slate-100">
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
                        <p className="mt-1 text-xs tabular-nums text-slate-600 dark:text-slate-300">
                          الدورة:{" "}
                          <span dir="ltr">
                            {fmtDate(item.cycle_start)} ← {fmtDate(item.cycle_end)}
                          </span>
                          {item.date ? ` · ${fmtDate(item.date)}` : ""}
                        </p>
                        {item.reason && (
                          <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                            السبب: {item.reason}
                          </p>
                        )}
                        {item.manager_note && (
                          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                            ملاحظة الإدارة: {item.manager_note}
                          </p>
                        )}
                        {item.status === "approved" && (
                          <p className="mt-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                            تمت الموافقة وإضافة الاستقطاع إلى كشف راتب الدورة.
                          </p>
                        )}
                        {item.status === "pending" && (
                          <div className="mt-2 flex justify-end border-t border-slate-200/70 pt-2 dark:border-slate-700/70">
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-8 text-xs text-rose-600 hover:text-rose-700 dark:text-rose-400 dark:hover:text-rose-300"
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
                ? `متاح حتى ${formatIQD(deductionSummary.available_net)} بناءً على ${formatNumber(deductionSummary.completed_days)} يوم مكتمل بعد الخصومات.`
                : "سيصل طلبك إلى الإدارة للموافقة والخصم من دورتك الحالية."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="deduction-amount">المبلغ المطلوب (د.ع)</Label>
                {deductionSummary && (
                  <span className="text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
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
              {deductionAmount.trim() !== "" &&
                !deductionValidation.valid &&
                deductionValidation.error && (
                  <p
                    className="text-xs font-medium text-rose-600 dark:text-rose-400"
                    data-testid="deduction-validation-error"
                  >
                    {deductionValidation.error}
                  </p>
                )}
              {deductionValidation.valid && (
                <p
                  className="text-xs tabular-nums text-teal-700 dark:text-teal-300"
                  data-testid="deduction-remaining-preview"
                >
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

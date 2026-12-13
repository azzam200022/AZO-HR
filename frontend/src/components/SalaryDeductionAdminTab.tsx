import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CheckCircle2, Clock3, Search, Trash2, Wallet } from "lucide-react";
import { apiDelete, apiGet, apiPatch, getApiOrigin } from "@/lib/api";
import { errorText, fmtDate, formatIQD, formatNumber } from "@/lib/format";
import {
  DEDUCTION_STATUS_LABELS,
  type Employee,
  type SalaryDeductionRequest,
  type SalaryDeductionStatus,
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
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState, LoadingBlock, StatusBadge } from "@/components/shared";
import EmployeeAvatar from "@/components/EmployeeAvatar";

const STATUS_TABS: { value: string; label: string }[] = [
  { value: "pending", label: "المعلقة" },
  { value: "approved", label: "المقبولة" },
  { value: "rejected", label: "المرفوضة" },
  { value: "all", label: "الكل" },
];

const STATUS_TONE: Record<SalaryDeductionStatus, "amber" | "green" | "red"> = {
  pending: "amber",
  approved: "green",
  rejected: "red",
};

interface Props {
  employees: Employee[];
}

export default function SalaryDeductionAdminTab({ employees }: Props) {
  const queryClient = useQueryClient();
  const [statusTab, setStatusTab] = useState("pending");
  const [search, setSearch] = useState("");
  const [reviewDialog, setReviewDialog] = useState<{
    item: SalaryDeductionRequest;
    action: "approved" | "rejected";
  } | null>(null);
  const [note, setNote] = useState("");

  const deductionsQuery = useQuery({
    queryKey: ["salary-deductions"],
    queryFn: () => apiGet<SalaryDeductionRequest[]>("/salary-deductions"),
  });

  const requests = deductionsQuery.data ?? [];
  const employeeById = (id: string) => employees.find((e) => e.id === id);

  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: ["salary-deductions"] });
    void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    void queryClient.invalidateQueries({ queryKey: ["payroll"] });
    void queryClient.invalidateQueries({ queryKey: ["adjustments"] });
    void queryClient.invalidateQueries({ queryKey: ["employees"] });
    void queryClient.invalidateQueries({ queryKey: ["me"] });
  };

  const reviewMutation = useMutation({
    mutationFn: ({
      id,
      status,
      manager_note,
    }: {
      id: string;
      status: "approved" | "rejected";
      manager_note?: string;
    }) =>
      apiPatch<SalaryDeductionRequest>(`/salary-deductions/${id}`, {
        status,
        manager_note: manager_note?.trim() ? manager_note.trim() : undefined,
      }),
    onSuccess: (updated) => {
      invalidateAll();
      setReviewDialog(null);
      setNote("");
      toast.success(
        updated.status === "approved"
          ? `تمت الموافقة على استقطاع ${formatIQD(updated.amount)} لـ ${updated.employee_name || "الموظف"} وخصمه من دورته الحالية`
          : `تم رفض طلب استقطاع ${updated.employee_name || "الموظف"}`,
      );
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiDelete(`/salary-deductions/${id}`),
    onSuccess: () => {
      invalidateAll();
      toast.success("تم حذف طلب الاستقطاع");
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const q = search.trim().toLowerCase();
  const filtered = requests.filter((item) => {
    if (statusTab !== "all" && item.status !== statusTab) return false;
    if (!q) return true;
    const emp = employeeById(item.employee_id);
    const haystack = [
      emp?.name ?? item.employee_name,
      emp?.job_title ?? "",
      item.reason,
      item.manager_note,
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(q);
  });

  const pendingList = requests.filter((r) => r.status === "pending");
  const approvedList = requests.filter((r) => r.status === "approved");
  const approvedTotal = approvedList.reduce((acc, r) => acc + r.amount, 0);

  const openReview = (item: SalaryDeductionRequest, action: "approved" | "rejected") => {
    setNote("");
    setReviewDialog({ item, action });
  };

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative min-w-56 flex-1">
          <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ابحث باسم الموظف أو المسمى الوظيفي أو السبب..."
            className="ps-9"
            data-testid="deductions-search-input"
          />
        </div>
      </div>

      <Tabs value={statusTab} onValueChange={setStatusTab} className="mb-4">
        <TabsList data-testid="deductions-status-tabs" className="flex-wrap">
          {STATUS_TABS.map((t) => {
            const count =
              t.value === "all"
                ? requests.length
                : requests.filter((r) => r.status === t.value).length;
            return (
              <TabsTrigger key={t.value} value={t.value} data-testid={`deduction-tab-${t.value}`}>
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
            طلبات استقطاع معلّقة
          </p>
          <p
            className="mt-1 text-lg font-bold tabular-nums text-amber-700"
            data-testid="deductions-pending-count"
          >
            {formatNumber(pendingList.length)}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-xs">
          <p className="flex items-center gap-1.5 text-xs text-slate-500">
            <CheckCircle2 className="h-3.5 w-3.5" />
            طلبات مقبولة
          </p>
          <p
            className="mt-1 text-lg font-bold tabular-nums text-emerald-700"
            data-testid="deductions-approved-count"
          >
            {formatNumber(approvedList.length)}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-xs">
          <p className="flex items-center gap-1.5 text-xs text-slate-500">
            <Wallet className="h-3.5 w-3.5" />
            إجمالي الاستقطاعات المعتمدة
          </p>
          <p
            className="mt-1 text-lg font-bold tabular-nums text-slate-900"
            data-testid="deductions-approved-total"
          >
            {formatIQD(approvedTotal)}
          </p>
        </div>
      </div>

      {deductionsQuery.isLoading ? (
        <LoadingBlock className="h-64" />
      ) : requests.length === 0 ? (
        <EmptyState
          title="لا توجد طلبات استقطاع من الراتب"
          description="ستظهر هنا طلبات الاستقطاع المسبق المقدمة من الموظفين للموافقة أو الرفض."
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          title="لا توجد نتائج مطابقة"
          description="جرّب تغيير عبارة البحث أو تبويب الحالة."
        />
      ) : (
        <>
          <div className="grid gap-3 md:hidden" data-testid="deductions-mobile-list">
            {filtered.map((item) => {
              const emp = employeeById(item.employee_id);
              const empName = emp?.name ?? (item.employee_name || "—");
              return (
                <div
                  key={item.id}
                  className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs"
                  data-testid={`deduction-card-${item.id}`}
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
                      />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-bold text-slate-900">{empName}</p>
                        <p className="truncate text-xs text-slate-500">{emp?.job_title || "—"}</p>
                      </div>
                    </div>
                    <StatusBadge
                      tone={STATUS_TONE[item.status]}
                      label={DEDUCTION_STATUS_LABELS[item.status]}
                      testid={`deduction-mobile-status-${item.id}`}
                    />
                  </div>

                  <div className="mt-3 grid grid-cols-2 gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs">
                    <div>
                      <span className="block text-[11px] text-slate-500">المبلغ المطلوب</span>
                      <span className="font-bold tabular-nums text-slate-900">
                        {formatIQD(item.amount)}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[11px] text-slate-500">
                        {item.status === "pending" && item.available_net != null
                          ? "الصافي المتاح بالدورة"
                          : "الدورة"}
                      </span>
                      <span className="font-semibold tabular-nums text-teal-700" dir="ltr">
                        {item.status === "pending" && item.available_net != null
                          ? formatIQD(item.available_net)
                          : `${fmtDate(item.cycle_start)} ← ${fmtDate(item.cycle_end)}`}
                      </span>
                    </div>
                  </div>

                  <p className="mt-2 text-[11px] tabular-nums text-slate-500">
                    الدورة: <span dir="ltr">{fmtDate(item.cycle_start)} ← {fmtDate(item.cycle_end)}</span>
                    {item.date ? ` · التقديم: ${fmtDate(item.date)}` : ""}
                  </p>

                  {item.reason && (
                    <p className="mt-1.5 text-xs text-slate-600">
                      <span className="font-semibold text-slate-700">السبب: </span>
                      {item.reason}
                    </p>
                  )}
                  {item.manager_note && (
                    <p className="mt-1 text-xs text-slate-500">
                      <span className="font-semibold text-slate-600">ملاحظة الإدارة: </span>
                      {item.manager_note}
                    </p>
                  )}

                  <div className="mt-3 flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-2.5">
                    {item.status === "pending" ? (
                      <>
                        <Button
                          size="sm"
                          onClick={() => openReview(item, "approved")}
                          data-testid={`deduction-mobile-approve-${item.id}`}
                        >
                          موافقة
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => openReview(item, "rejected")}
                          data-testid={`deduction-mobile-reject-${item.id}`}
                        >
                          رفض
                        </Button>
                      </>
                    ) : item.status === "rejected" ? (
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        className="text-red-600 hover:text-red-700"
                        onClick={() => deleteMutation.mutate(item.id)}
                        data-testid={`deduction-mobile-delete-${item.id}`}
                        title="حذف"
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="hidden rounded-2xl border border-slate-200 bg-white shadow-xs md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>الموظف</TableHead>
                  <TableHead>المبلغ والدورة</TableHead>
                  <TableHead>السبب والملاحظة</TableHead>
                  <TableHead>الحالة</TableHead>
                  <TableHead className="text-end">إجراءات</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((item) => {
                  const emp = employeeById(item.employee_id);
                  const empName = emp?.name ?? (item.employee_name || "—");
                  return (
                    <TableRow key={item.id} data-testid={`deduction-row-${item.id}`}>
                      <TableCell>
                        <div className="flex items-center gap-3">
                          <EmployeeAvatar
                            name={empName}
                            photoUrl={
                              emp?.has_photo
                                ? `${getApiOrigin()}/api/employees/${emp.id}/photo`
                                : undefined
                            }
                          />
                          <div>
                            <p className="text-sm font-semibold text-slate-900">{empName}</p>
                            <p className="text-xs text-slate-500">{emp?.job_title || "—"}</p>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="space-y-0.5 text-xs tabular-nums">
                          <p className="text-sm font-bold text-slate-900">{formatIQD(item.amount)}</p>
                          {item.status === "pending" && item.available_net != null && (
                            <p className="text-[11px] font-medium text-teal-700">
                              المتاح بالدورة: {formatIQD(item.available_net)}
                            </p>
                          )}
                          <p className="text-slate-500" dir="ltr">
                            {fmtDate(item.cycle_start)} ← {fmtDate(item.cycle_end)}
                          </p>
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="max-w-xs space-y-0.5 text-xs text-slate-600">
                          <p className="truncate">{item.reason || "—"}</p>
                          {item.manager_note && (
                            <p className="truncate text-slate-400">ملاحظة: {item.manager_note}</p>
                          )}
                        </div>
                      </TableCell>
                      <TableCell>
                        <StatusBadge
                          tone={STATUS_TONE[item.status]}
                          label={DEDUCTION_STATUS_LABELS[item.status]}
                          testid={`deduction-status-${item.id}`}
                        />
                      </TableCell>
                      <TableCell className="text-end">
                        <div className="flex items-center justify-end gap-1.5">
                          {item.status === "pending" ? (
                            <>
                              <Button
                                size="sm"
                                onClick={() => openReview(item, "approved")}
                                data-testid={`deduction-approve-btn-${item.id}`}
                              >
                                موافقة
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => openReview(item, "rejected")}
                                data-testid={`deduction-reject-btn-${item.id}`}
                              >
                                رفض
                              </Button>
                            </>
                          ) : item.status === "rejected" ? (
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              className="text-red-600 hover:text-red-700"
                              onClick={() => deleteMutation.mutate(item.id)}
                              data-testid={`deduction-delete-btn-${item.id}`}
                              title="حذف"
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          ) : (
                            <span className="text-xs text-slate-400">مضاف للمسير</span>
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

      <Dialog open={reviewDialog !== null} onOpenChange={(open) => !open && setReviewDialog(null)}>
        <DialogContent className="max-w-md" data-testid="deduction-review-dialog">
          <DialogHeader>
            <DialogTitle>
              {reviewDialog?.action === "approved"
                ? `الموافقة على استقطاع ${reviewDialog.item.employee_name || "الموظف"}`
                : `رفض طلب استقطاع ${reviewDialog?.item.employee_name || "الموظف"}`}
            </DialogTitle>
            <DialogDescription>
              {reviewDialog?.action === "approved"
                ? `سيُعتمد مبلغ ${formatIQD(reviewDialog.item.amount)} ويُخصم تلقائياً من دورة الموظف الحالية (${fmtDate(reviewDialog.item.cycle_start)} ← ${fmtDate(reviewDialog.item.cycle_end)}).`
                : `يمكنك كتابة ملاحظة للموظف توضح سبب عدم الموافقة على مبلغ ${reviewDialog ? formatIQD(reviewDialog.item.amount) : ""}.`}
            </DialogDescription>
          </DialogHeader>
          <Textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="ملاحظة الإدارة (اختياري)"
            rows={3}
            data-testid="deduction-review-note-input"
          />
          <DialogFooter className="gap-2">
            <Button
              variant="outline"
              onClick={() => setReviewDialog(null)}
              data-testid="deduction-review-cancel-btn"
            >
              إلغاء
            </Button>
            <Button
              variant={reviewDialog?.action === "rejected" ? "destructive" : "default"}
              disabled={reviewMutation.isPending || !reviewDialog}
              onClick={() =>
                reviewDialog &&
                reviewMutation.mutate({
                  id: reviewDialog.item.id,
                  status: reviewDialog.action,
                  manager_note: note,
                })
              }
              data-testid="deduction-review-confirm-btn"
            >
              {reviewDialog?.action === "approved" ? "تأكيد الموافقة والخصم" : "تأكيد الرفض"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CalendarRange, CheckCircle2, FileDown, Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { apiGet } from "@/lib/api";
import { errorText, fmtDate, formatIQD } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { Employee, EmployeePayrollCycle } from "@/lib/types";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { LoadingBlock, StatusBadge } from "@/components/shared";

const CYCLE_STATUS_TEXT: Record<EmployeePayrollCycle["status"], string> = {
  unpaid: "غير مدفوعة",
  draft: "مسوّدة",
  pending_receipt: "بانتظار تأكيد الموظف",
  paid: "تم الدفع والاستلام",
};

const CYCLE_STATUS_TONE: Record<
  EmployeePayrollCycle["status"],
  "green" | "indigo" | "amber" | "slate"
> = {
  paid: "green",
  pending_receipt: "indigo",
  draft: "amber",
  unpaid: "slate",
};

export interface PdfTargetEmployee {
  id: string;
  name: string;
}

export interface EmployeePdfCycleDialogProps {
  employee?: PdfTargetEmployee | null;
  employees?: Employee[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export default function EmployeePdfCycleDialog({
  employee = null,
  employees,
  open,
  onOpenChange,
}: EmployeePdfCycleDialogProps) {
  const [pickedEmployeeId, setPickedEmployeeId] = useState("");
  const [selection, setSelection] = useState<{ employeeId: string; cycleStart: string }>({
    employeeId: "",
    cycleStart: "",
  });
  const [downloading, setDownloading] = useState(false);

  const allowEmployeePick = !employee && Boolean(employees && employees.length > 0);
  const activeEmployee: PdfTargetEmployee | null =
    employee ??
    employees?.find((emp) => emp.id === pickedEmployeeId) ??
    employees?.[0] ??
    null;

  const cyclesQuery = useQuery({
    queryKey: ["employee-pdf-cycles", activeEmployee?.id],
    queryFn: () =>
      apiGet<EmployeePayrollCycle[]>(
        `/payroll/cycles/${encodeURIComponent(activeEmployee!.id)}?limit=36`,
      ),
    enabled: open && Boolean(activeEmployee?.id),
  });

  const cycles = cyclesQuery.data ?? [];
  const selectedCycleStart =
    activeEmployee && selection.employeeId === activeEmployee.id ? selection.cycleStart : "";
  const selectedCycle =
    cycles.find((cycle) => cycle.cycle_start === selectedCycleStart) ?? null;

  const handleOpenChange = (nextOpen: boolean) => {
    if (downloading) return;
    if (!nextOpen) {
      setPickedEmployeeId("");
      setSelection({ employeeId: "", cycleStart: "" });
    }
    onOpenChange(nextOpen);
  };

  const handleConfirmDownload = async () => {
    if (!activeEmployee || !selectedCycle || downloading) return;
    setDownloading(true);
    try {
      const { downloadEmployeePayrollPdf } = await import("@/lib/payroll-pdf");
      const res = await downloadEmployeePayrollPdf({
        employeeId: activeEmployee.id,
        cycleStart: selectedCycle.cycle_start,
        cycleEnd: selectedCycle.cycle_end,
        cycleOverride: selectedCycle,
      });
      if (res.outcome === "downloaded") {
        toast.success(`تم تحميل كشف الراتب والحضور PDF (${res.filename})`);
      } else if (res.outcome === "shared") {
        toast.success("تم تجهيز كشف الراتب والحضور PDF للمشاركة أو الحفظ");
      }
      if (res.outcome !== "cancelled") {
        setPickedEmployeeId("");
        setSelection({ employeeId: "", cycleStart: "" });
        onOpenChange(false);
      }
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setDownloading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="max-h-[90dvh] w-[calc(100%-1rem)] max-w-lg overflow-y-auto overscroll-y-contain"
        data-testid="employee-pdf-cycle-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CalendarRange className="h-5 w-5 text-teal-700" />
            <span>
              {employee
                ? `تحديد دورة الطباعة: ${employee.name}`
                : "طباعة كشف PDF لدورة محددة"}
            </span>
          </DialogTitle>
          <DialogDescription>
            {allowEmployeePick
              ? "اختر الموظف ثم حدّد الدورة المالية المطلوبة لطباعة كشف PDF الخاص بها فقط."
              : "اختر الدورة المالية المطلوبة قبل طباعة كشف PDF لتضمين بيانات هذه الدورة فقط."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {allowEmployeePick && employees && (
            <div className="space-y-1.5">
              <Label htmlFor="pdf-employee-select">الموظف</Label>
              <select
                id="pdf-employee-select"
                value={activeEmployee?.id ?? ""}
                disabled={downloading}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setPickedEmployeeId(nextId);
                  setSelection({ employeeId: nextId, cycleStart: "" });
                }}
                className="h-9 w-full rounded-md border border-slate-200 bg-white px-3 text-sm"
                data-testid="pdf-employee-select"
              >
                {employees.map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {!activeEmployee ? (
            <p className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-6 text-center text-xs text-slate-500">
              لا يوجد موظفون متاحون لطباعة الكشف.
            </p>
          ) : cyclesQuery.isLoading ? (
            <LoadingBlock className="h-44" />
          ) : cyclesQuery.isError ? (
            <div
              className="space-y-2.5 rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-800"
              data-testid="pdf-cycles-error"
            >
              <p>تعذّر تحميل دورات الموظف. تحقق من الاتصال ثم أعد المحاولة.</p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void cyclesQuery.refetch()}
                data-testid="pdf-cycles-retry-btn"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                إعادة المحاولة
              </Button>
            </div>
          ) : cycles.length === 0 ? (
            <p
              className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-6 text-center text-xs text-slate-500"
              data-testid="pdf-cycles-empty"
            >
              لا توجد دورات مسجّلة لهذا الموظف.
            </p>
          ) : (
            <>
              <div
                className="max-h-[44dvh] space-y-2 overflow-y-auto pe-1"
                role="radiogroup"
                aria-label="اختيار دورة طباعة كشف الموظف"
                data-testid="pdf-cycles-list"
              >
                {cycles.map((cycle) => {
                  const isSelected = selectedCycleStart === cycle.cycle_start;
                  return (
                    <button
                      key={cycle.cycle_start}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      disabled={downloading}
                      onClick={() =>
                        setSelection({
                          employeeId: activeEmployee.id,
                          cycleStart: cycle.cycle_start,
                        })
                      }
                      className={cn(
                        "w-full rounded-xl border p-3 text-start transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:ring-offset-1",
                        isSelected
                          ? "border-teal-600 bg-teal-50/70 ring-1 ring-teal-600"
                          : "border-slate-200 bg-white hover:border-teal-300 hover:bg-slate-50/80",
                      )}
                      data-testid={`pdf-cycle-option-${cycle.cycle_start}`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-2">
                            <span
                              className={cn(
                                "text-[11px] font-semibold",
                                cycle.is_current ? "text-teal-700" : "text-slate-500",
                              )}
                            >
                              {cycle.is_current ? "الدورة الحالية" : "دورة سابقة"}
                            </span>
                            <StatusBadge
                              tone={CYCLE_STATUS_TONE[cycle.status]}
                              label={CYCLE_STATUS_TEXT[cycle.status]}
                            />
                          </div>
                          <p
                            className="text-sm font-bold tabular-nums text-slate-900"
                            dir="ltr"
                          >
                            {fmtDate(cycle.cycle_start)} ← {fmtDate(cycle.cycle_end)}
                          </p>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          <div className="text-end">
                            <span className="block text-[10px] font-medium text-slate-500">
                              الصافي للدورة
                            </span>
                            <span className="text-xs font-bold tabular-nums text-teal-800">
                              {formatIQD(cycle.net)}
                            </span>
                          </div>
                          <CheckCircle2
                            className={cn(
                              "h-5 w-5 transition-opacity",
                              isSelected ? "text-teal-700 opacity-100" : "text-slate-300 opacity-60",
                            )}
                          />
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>

              <p className="rounded-lg bg-slate-50 px-3 py-2 text-[11px] leading-relaxed text-slate-600">
                {selectedCycle
                  ? `سيتم طباعة كشف الدورة من ${fmtDate(selectedCycle.cycle_start)} إلى ${fmtDate(selectedCycle.cycle_end)} فقط.`
                  : "حدّد إحدى الدورات أعلاه لتفعيل طباعة كشف PDF."}
              </p>
            </>
          )}
        </div>

        <DialogFooter className="gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={downloading}
            onClick={() => handleOpenChange(false)}
            data-testid="pdf-cycle-cancel-btn"
          >
            إلغاء
          </Button>
          <Button
            type="button"
            disabled={!selectedCycle || downloading}
            onClick={() => void handleConfirmDownload()}
            data-testid="pdf-cycle-confirm-btn"
          >
            {downloading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <FileDown className="h-4 w-4" />
            )}
            طباعة كشف PDF
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

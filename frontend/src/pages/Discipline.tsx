import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Award, Clock, Clock3, FileText, MapPinOff, Search, TrendingDown } from "lucide-react";
import { apiGet, getApiOrigin } from "@/lib/api";
import {
  currentMonthStr,
  fmtDate,
  formatIQD,
  formatNumber,
  lateLabel,
  monthLabel,
  shiftLabel,
} from "@/lib/format";
import type { DisciplineReport, DisciplineRow, Employee } from "@/lib/types";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { EmptyState, FadeIn, LoadingBlock, PageHeader } from "@/components/shared";
import EmployeeAvatar from "@/components/EmployeeAvatar";
import { cn } from "@/lib/utils";

const rankTone = (rank: number) =>
  rank === 1
    ? "bg-amber-100 text-amber-800"
    : rank === 2
      ? "bg-slate-200 text-slate-700"
      : rank === 3
        ? "bg-orange-100 text-orange-800"
        : "bg-slate-100 text-slate-500";

const scoreTone = (score: number) =>
  score >= 90
    ? "text-emerald-700"
    : score >= 70
      ? "text-teal-700"
      : score >= 50
        ? "text-amber-700"
        : "text-rose-700";

const FILTER_LABELS: Record<string, string> = {
  all: "كل المستويات",
  excellent: "التزام ممتاز (٩٠٪+)",
  delayed: "لديهم غياب أو تأخير أو خصم",
};

export default function Discipline() {
  const [month, setMonth] = useState(currentMonthStr());
  const [search, setSearch] = useState("");
  const [commitmentFilter, setCommitmentFilter] = useState("all");
  const [detailsFor, setDetailsFor] = useState<DisciplineRow | null>(null);

  const reportQuery = useQuery({
    queryKey: ["discipline", month],
    queryFn: () => apiGet<DisciplineReport>(`/reports/discipline?month=${month}`),
  });
  const employeesQuery = useQuery({
    queryKey: ["employees"],
    queryFn: () => apiGet<Employee[]>("/employees"),
  });

  const report = reportQuery.data;
  const rows = report?.rows ?? [];
  const employees = employeesQuery.data ?? [];
  const employeeById = (id: string) => employees.find((e) => e.id === id);

  const filteredRows = rows.filter((row) => {
    const term = search.trim().toLowerCase();
    const matchesSearch =
      !term ||
      row.name.toLowerCase().includes(term) ||
      (row.job_title ?? "").toLowerCase().includes(term);
    const matchesCommitment =
      commitmentFilter === "all" ||
      (commitmentFilter === "excellent" && row.days_present > 0 && row.score >= 90) ||
      (commitmentFilter === "delayed" && (row.absent_days > 0 || row.total_late_minutes > 0 || row.deduction > 0 || row.absence_deduction > 0));
    return matchesSearch && matchesCommitment;
  });

  const activeDetailsRow = detailsFor
    ? (rows.find((r) => r.employee_id === detailsFor.employee_id) ?? detailsFor)
    : null;
  const detailsEmployee = activeDetailsRow ? employeeById(activeDetailsRow.employee_id) : undefined;

  return (
    <FadeIn>
      <PageHeader
        title="تقرير الانضباط"
        description={`ترتيب الموظفين حسب الأقل غياباً ثم الأقل تأخيراً خلال ${monthLabel(month)}.`}
        testid="discipline-title"
        action={
          <Input
            type="month"
            value={month}
            onChange={(e) => e.target.value && setMonth(e.target.value)}
            className="w-40"
            data-testid="discipline-month-input"
          />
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
            data-testid="discipline-search-input"
          />
        </div>
        <Select value={commitmentFilter} onValueChange={(value: string) => setCommitmentFilter(value)}>
          <SelectTrigger className="w-48" data-testid="discipline-commitment-filter">
            <SelectValue>{(v: string) => FILTER_LABELS[v] ?? "كل المستويات"}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">كل المستويات</SelectItem>
            <SelectItem value="excellent">التزام ممتاز (٩٠٪+)</SelectItem>
            <SelectItem value="delayed">لديهم غياب أو تأخير أو خصم</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-xs">
          <p className="flex items-center gap-1.5 text-xs text-slate-500">
            <Award className="h-3.5 w-3.5" />
            الأكثر انضباطاً
          </p>
          <p className="text-lg font-bold text-slate-900" data-testid="discipline-top-employee">
            {rows.find((r) => r.days_present > 0)?.name ?? "—"}
          </p>
          {(() => {
            const top = rows.find((r) => r.days_present > 0);
            if (!top) return null;
            return (
              <p className="mt-0.5 text-[11px] text-slate-500">
                {top.absent_days === 0 ? "بدون غياب" : `${formatNumber(top.absent_days)} غياب`} •{" "}
                {top.total_late_minutes === 0 ? "بدون تأخير" : lateLabel(top.total_late_minutes)}
              </p>
            );
          })()}
        </div>
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-xs">
          <p className="flex items-center gap-1.5 text-xs text-slate-500">
            <Clock3 className="h-3.5 w-3.5" />
            إجمالي دقائق التأخير
          </p>
          <p className="text-lg font-bold tabular-nums text-amber-700" data-testid="discipline-total-late">
            {formatNumber(report?.total_late_minutes ?? 0)} دقيقة
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-xs">
          <p className="flex items-center gap-1.5 text-xs text-slate-500">
            <TrendingDown className="h-3.5 w-3.5" />
            إجمالي خصم التأخير
          </p>
          <p className="text-lg font-bold tabular-nums text-rose-700" data-testid="discipline-total-deduction">
            {formatIQD(report?.total_deduction ?? 0)}
          </p>
        </div>
      </div>

      {reportQuery.isLoading ? (
        <LoadingBlock className="h-64" />
      ) : rows.length === 0 ? (
        <EmptyState
          title="لا توجد بيانات انضباط"
          description="لا يوجد موظفون نشِطون أو سجلات حضور خلال هذا الشهر."
        />
      ) : filteredRows.length === 0 ? (
        <EmptyState
          title="لا توجد نتائج مطابقة"
          description="جرّب تغيير عبارة البحث أو فلتر الالتزام."
        />
      ) : (
        <>
          {/* Mobile card list (zero horizontal scrolling, matching Employees & Payroll) */}
          <div className="grid gap-3 md:hidden" data-testid="discipline-mobile-list">
            {filteredRows.map((row) => {
              const emp = employeeById(row.employee_id);
              return (
                <div
                  key={row.employee_id}
                  className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs"
                  data-testid={`discipline-card-${row.employee_id}`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className={cn(
                          "flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold",
                          rankTone(row.rank),
                        )}
                      >
                        {formatNumber(row.rank)}
                      </span>
                      <EmployeeAvatar
                        name={row.name}
                        photoUrl={
                          emp?.has_photo
                            ? `${getApiOrigin()}/api/employees/${emp.id}/photo`
                            : undefined
                        }
                        testId={`discipline-mobile-avatar-${row.employee_id}`}
                      />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-bold text-slate-900">{row.name}</p>
                        <p className="mt-0.5 truncate text-xs text-slate-500">
                          {row.job_title || "—"}
                        </p>
                      </div>
                    </div>
                    {row.days_present === 0 ? (
                      <span className="shrink-0 rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-500">
                        لا حضور
                      </span>
                    ) : (
                      <span
                        className={cn(
                          "shrink-0 rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-bold tabular-nums",
                          scoreTone(row.score),
                        )}
                      >
                        {formatNumber(row.score)}%
                      </span>
                    )}
                  </div>

                  <div className="mt-3 grid grid-cols-2 gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs sm:grid-cols-4">
                    <div>
                      <span className="block text-[11px] text-slate-500">الحضور</span>
                      <span className="font-bold tabular-nums text-slate-800">
                        {formatNumber(row.days_present)} يوم
                      </span>
                    </div>
                    <div>
                      <span className="block text-[11px] text-slate-500">الغياب</span>
                      <span
                        className={cn(
                          "font-bold tabular-nums",
                          row.absent_days > 0 ? "text-rose-700" : "text-emerald-700",
                        )}
                      >
                        {row.absent_days > 0 ? `${formatNumber(row.absent_days)} يوم` : "لا غياب"}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[11px] text-slate-500">مجموع التأخير</span>
                      <span className="font-semibold tabular-nums text-amber-700">
                        {row.total_late_minutes > 0 ? lateLabel(row.total_late_minutes) : "في الوقت"}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[11px] text-slate-500">إجمالي الخصم</span>
                      <span className="font-bold tabular-nums text-rose-700">
                        {row.deduction + row.absence_deduction > 0
                          ? formatIQD(row.deduction + row.absence_deduction)
                          : "—"}
                      </span>
                    </div>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5">
                    <span className="inline-flex items-center gap-1 text-[11px] tabular-nums text-slate-500">
                      <Clock className="h-3.5 w-3.5 text-teal-600" />
                      <span dir="ltr">{shiftLabel(row.shift_start, row.shift_end)}</span>
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setDetailsFor(row)}
                      data-testid={`discipline-mobile-details-btn-${row.employee_id}`}
                    >
                      <FileText className="h-4 w-4" />
                      تفاصيل
                    </Button>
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
                  <TableHead>الترتيب</TableHead>
                  <TableHead>الموظف</TableHead>
                  <TableHead>الغياب والتأخير</TableHead>
                  <TableHead>درجة الالتزام</TableHead>
                  <TableHead className="text-end">إجراءات</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredRows.map((row) => {
                  const emp = employeeById(row.employee_id);
                  return (
                    <TableRow key={row.employee_id} data-testid={`discipline-row-${row.employee_id}`}>
                      <TableCell>
                        <span
                          className={cn(
                            "flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold",
                            rankTone(row.rank),
                          )}
                          data-testid={`discipline-rank-${row.employee_id}`}
                        >
                          {formatNumber(row.rank)}
                        </span>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-3">
                          <EmployeeAvatar
                            name={row.name}
                            photoUrl={
                              emp?.has_photo
                                ? `${getApiOrigin()}/api/employees/${emp.id}/photo`
                                : undefined
                            }
                            testId={`discipline-avatar-${row.employee_id}`}
                          />
                          <div>
                            <p className="text-sm font-semibold text-slate-900">{row.name}</p>
                            <p className="text-xs text-slate-500">{row.job_title || "—"}</p>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="space-y-0.5 text-xs tabular-nums">
                          <p className="font-semibold text-slate-800">
                            <span className={row.absent_days > 0 ? "text-rose-700" : "text-emerald-700"}>
                              {row.absent_days > 0
                                ? `${formatNumber(row.absent_days)} يوم غياب`
                                : "لا غياب"}
                            </span>
                            <span className="ms-2 text-slate-500">
                              • {formatNumber(row.days_present)} حضور
                            </span>
                          </p>
                          <p className="text-[11px]">
                            <span className={row.total_late_minutes > 0 ? "text-amber-700 font-semibold" : "text-slate-500"}>
                              {row.total_late_minutes > 0
                                ? `تأخير: ${lateLabel(row.total_late_minutes)}`
                                : "بدون تأخير"}
                            </span>
                            {row.deduction > 0 && (
                              <span className="ms-2 font-semibold text-rose-700">
                                • خصم تأخير: {formatIQD(row.deduction)}
                              </span>
                            )}
                            {row.absence_deduction > 0 && (
                              <span className="ms-2 font-semibold text-rose-700">
                                • خصم غياب: {formatIQD(row.absence_deduction)}
                              </span>
                            )}
                          </p>
                        </div>
                      </TableCell>
                      <TableCell>
                        {row.days_present === 0 ? (
                          <span
                            className="text-xs text-slate-400"
                            data-testid={`discipline-score-${row.employee_id}`}
                          >
                            لا حضور هذا الشهر
                          </span>
                        ) : (
                          <div className="flex items-center gap-2">
                            <span
                              className={cn("text-sm font-bold tabular-nums", scoreTone(row.score))}
                              data-testid={`discipline-score-${row.employee_id}`}
                            >
                              {formatNumber(row.score)}%
                            </span>
                            <span className="h-1.5 w-16 overflow-hidden rounded-full bg-slate-100">
                              <span
                                className="block h-full rounded-full bg-gradient-to-l from-teal-500 to-teal-600 transition-[width] duration-500"
                                style={{ width: `${row.score}%` }}
                              />
                            </span>
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="text-end">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setDetailsFor(row)}
                          data-testid={`discipline-details-btn-${row.employee_id}`}
                        >
                          <FileText className="h-4 w-4" />
                          تفاصيل
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </>
      )}

      {/* Discipline Full Details Dialog */}
      <Dialog
        open={activeDetailsRow !== null}
        onOpenChange={(open) => !open && setDetailsFor(null)}
      >
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] max-w-xl overflow-y-auto overscroll-y-contain"
          data-testid="discipline-details-dialog"
        >
          <DialogHeader>
            <DialogTitle>تفاصيل الانضباط: {activeDetailsRow?.name ?? ""}</DialogTitle>
            <DialogDescription>
              ملخص الحضور والالتزام والتأخير ومغادرة الموقع للموظف.
            </DialogDescription>
          </DialogHeader>

          {activeDetailsRow && (
            <div className="space-y-4">
              <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                <div className="flex min-w-0 items-center gap-3">
                  <span
                    className={cn(
                      "flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold",
                      rankTone(activeDetailsRow.rank),
                    )}
                  >
                    {formatNumber(activeDetailsRow.rank)}
                  </span>
                  <EmployeeAvatar
                    name={activeDetailsRow.name}
                    photoUrl={
                      detailsEmployee?.has_photo
                        ? `${getApiOrigin()}/api/employees/${detailsEmployee.id}/photo`
                        : undefined
                    }
                    size="md"
                  />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold text-slate-900">
                      {activeDetailsRow.name}
                    </p>
                    <p className="truncate text-xs text-slate-600">
                      {activeDetailsRow.job_title || "—"}
                    </p>
                    <p className="mt-1 flex flex-wrap items-center gap-2 text-[11px] tabular-nums text-slate-500">
                      <span dir="ltr">
                        {shiftLabel(activeDetailsRow.shift_start, activeDetailsRow.shift_end)}
                      </span>
                      {activeDetailsRow.cycle_start && activeDetailsRow.cycle_end && (
                        <span dir="ltr">
                          • {fmtDate(activeDetailsRow.cycle_start)} ←{" "}
                          {fmtDate(activeDetailsRow.cycle_end)}
                        </span>
                      )}
                    </p>
                  </div>
                </div>
                <div className="text-end">
                  <p className="text-[11px] text-slate-500">درجة الالتزام</p>
                  <p
                    className={cn(
                      "text-lg font-bold tabular-nums",
                      activeDetailsRow.days_present === 0
                        ? "text-slate-400"
                        : scoreTone(activeDetailsRow.score),
                    )}
                  >
                    {activeDetailsRow.days_present === 0
                      ? "لا حضور"
                      : `${formatNumber(activeDetailsRow.score)}%`}
                  </p>
                </div>
              </section>

              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <p className="text-[11px] text-slate-500">أيام الحضور</p>
                  <p className="mt-1 text-sm font-bold tabular-nums text-slate-900">
                    {formatNumber(activeDetailsRow.days_present)}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <p className="text-[11px] text-slate-500">أيام الغياب</p>
                  <p
                    className={cn(
                      "mt-1 text-sm font-bold tabular-nums",
                      activeDetailsRow.absent_days > 0 ? "text-rose-700" : "text-emerald-700",
                    )}
                  >
                    {formatNumber(activeDetailsRow.absent_days)}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <p className="text-[11px] text-slate-500">في الوقت</p>
                  <p className="mt-1 text-sm font-bold tabular-nums text-emerald-700">
                    {formatNumber(activeDetailsRow.on_time_days)}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <p className="text-[11px] text-slate-500">أيام التأخير</p>
                  <p className="mt-1 text-sm font-bold tabular-nums text-amber-700">
                    {formatNumber(activeDetailsRow.late_days)}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <p className="text-[11px] text-slate-500">مجموع التأخير</p>
                  <p className="mt-1 text-sm font-bold tabular-nums text-slate-800">
                    {activeDetailsRow.total_late_minutes > 0
                      ? lateLabel(activeDetailsRow.total_late_minutes)
                      : "في الوقت"}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <p className="text-[11px] text-slate-500">مغادرة الموقع</p>
                  <p className="mt-1 flex items-center gap-1 text-sm font-bold tabular-nums text-rose-700">
                    {activeDetailsRow.away_minutes > 0 ? (
                      <>
                        <MapPinOff className="h-3.5 w-3.5" />
                        {lateLabel(activeDetailsRow.away_minutes)}
                      </>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </p>
                </div>
                <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-3">
                  <p className="text-[11px] text-rose-700">خصم التأخير</p>
                  <p
                    className="mt-1 text-sm font-bold tabular-nums text-rose-800"
                    data-testid="discipline-details-late-deduction"
                  >
                    {activeDetailsRow.deduction > 0 ? formatIQD(activeDetailsRow.deduction) : "—"}
                  </p>
                </div>
                <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-3">
                  <p className="text-[11px] text-rose-700">خصم الغياب</p>
                  <p
                    className="mt-1 text-sm font-bold tabular-nums text-rose-800"
                    data-testid="discipline-details-absence-deduction"
                  >
                    {activeDetailsRow.absence_deduction > 0
                      ? formatIQD(activeDetailsRow.absence_deduction)
                      : "—"}
                  </p>
                </div>
              </div>
            </div>
          )}

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setDetailsFor(null)}
              data-testid="discipline-details-close-btn"
            >
              إغلاق
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </FadeIn>
  );
}

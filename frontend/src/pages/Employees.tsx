import { useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Clock, Copy, FileText, KeyRound, MapPin, Pencil, Plus, ScanFace, Search, Trash2, UserRoundCheck, UserRoundX } from "lucide-react";
import { apiDelete, apiGet, apiPatch, apiPost, apiPut, getApiOrigin } from "@/lib/api";
import { preloadFaceRecognition, startFrontCameraStream } from "@/lib/face-recognition";
import { preparePhotoData } from "@/lib/photo-upload";
import { errorText, fmtDate, formatIQD, shiftLabel, todayStr } from "@/lib/format";
import { cn } from "@/lib/utils";
import { DEFAULT_WORK_DAYS, WORK_DAYS, workDaysLabel } from "@/lib/work-days";
import { resolveActiveCycleSelection, type CycleMode } from "@/lib/employee-cycles";
import { EMPLOYEE_STATUS_LABELS, type Employee, type EmployeeCycleSummary, type EmployeeReport, type EmployeeStatus, type WorkLocation } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { CycleSwitcher } from "@/components/CycleSwitcher";
import EmployeeAvatar from "@/components/EmployeeAvatar";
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
  PageHeader,
  StatusBadge,
} from "@/components/shared";
import EmployeeReportPanel from "@/components/EmployeeReportPanel";
import FaceCameraDialog from "@/components/FaceCameraDialog";



interface EmployeeForm {
  name: string;
  job_title: string;
  email: string;
  password: string;
  phone: string;
  photo_data: string | null;
  base_salary: string;
  allowances: string;
  hire_date: string;
  status: EmployeeStatus;
  location_id: string;
  shift_start: string;
  shift_end: string;
  work_days: number[];
  grace_minutes: string;
  overtime_enabled: boolean;
  overtime_min_minutes: string;
  allow_multi_device: boolean;
  monthly_leave_quota: string;
  payroll_cycle_start: string;
  face_descriptor: number[] | null;
  clear_face_descriptor: boolean;
}

const EMPTY_FORM: EmployeeForm = {
  name: "",
  job_title: "",
  email: "",
  password: "",
  phone: "",
  photo_data: null,
  base_salary: "",
  allowances: "0",
  hire_date: todayStr(),
  status: "active",
  location_id: "",
  shift_start: "08:00",
  shift_end: "16:00",
  work_days: DEFAULT_WORK_DAYS,
  grace_minutes: "5",
  overtime_enabled: false,
  overtime_min_minutes: "0",
  allow_multi_device: false,
  monthly_leave_quota: "2",
  payroll_cycle_start: "",
  face_descriptor: null,
  clear_face_descriptor: false,
};

export default function Employees() {
  useEffect(() => {
    const timer = window.setTimeout(() => {
      preloadFaceRecognition();
    }, 500);
    return () => window.clearTimeout(timer);
  }, []);
  const queryClient = useQueryClient();
  const photoInputRef = useRef<HTMLInputElement>(null);
  const { data: employees = [], isLoading } = useQuery({
    queryKey: ["employees"],
    queryFn: () => apiGet<Employee[]>("/employees"),
  });
  const { data: locations = [] } = useQuery({
    queryKey: ["locations"],
    queryFn: () => apiGet<WorkLocation[]>("/locations"),
  });
  const locationName = (id: string) => locations.find((l) => l.id === id)?.name ?? "";

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<Employee | null>(null);
  const [form, setForm] = useState<EmployeeForm>(EMPTY_FORM);
  const [deleting, setDeleting] = useState<Employee | null>(null);
  const [reportFor, setReportFor] = useState<Employee | null>(null);
  const [faceEnrollFor, setFaceEnrollFor] = useState<Employee | null>(null);
  const [faceEnrollStreamPromise, setFaceEnrollStreamPromise] = useState<Promise<MediaStream> | null>(null);
  const [formFaceCaptureOpen, setFormFaceCaptureOpen] = useState(false);
  const [formFaceStreamPromise, setFormFaceStreamPromise] = useState<Promise<MediaStream> | null>(null);
  const [selectedAdjustmentsCycle, setSelectedAdjustmentsCycle] =
    useState<CycleMode>("current");
  const [selectedPreviousStart, setSelectedPreviousStart] = useState("");
  const [selectedAttendanceCycle, setSelectedAttendanceCycle] =
    useState<CycleMode>("current");
  const [selectedAttendancePreviousStart, setSelectedAttendancePreviousStart] = useState("");

  const employeeCyclesQuery = useQuery({
    queryKey: ["employee-cycles", reportFor?.id],
    queryFn: () =>
      apiGet<EmployeeCycleSummary[]>(
        `/employees/${encodeURIComponent(reportFor!.id)}/cycles?limit=7`,
      ),
    enabled: !!reportFor,
  });
  const adjustmentsSelection = resolveActiveCycleSelection(
    employeeCyclesQuery.data,
    selectedAdjustmentsCycle,
    selectedPreviousStart,
  );
  const attendanceSelection = resolveActiveCycleSelection(
    employeeCyclesQuery.data,
    selectedAttendanceCycle,
    selectedAttendancePreviousStart,
  );
  const currentReportQuery = useQuery({
    queryKey: ["employee-report", reportFor?.id, "cycle", "current"],
    queryFn: () =>
      apiGet<EmployeeReport>(`/employees/${encodeURIComponent(reportFor!.id)}/report?cycle=current`),
    enabled: !!reportFor,
  });
  const previousReportQuery = useQuery({
    queryKey: [
      "employee-report",
      reportFor?.id,
      "cycle_start",
      attendanceSelection.selectedPreviousCycle?.cycle_start ?? "",
    ],
    queryFn: () =>
      apiGet<EmployeeReport>(
        `/employees/${encodeURIComponent(reportFor!.id)}/report?cycle_start=${encodeURIComponent(attendanceSelection.selectedPreviousCycle!.cycle_start)}`,
      ),
    enabled:
      Boolean(reportFor) &&
      attendanceSelection.activeMode === "previous" &&
      Boolean(attendanceSelection.selectedPreviousCycle?.cycle_start),
  });
  const activeAdjustmentsCycle = adjustmentsSelection.activeCycle;
  const adjustmentsPath =
    reportFor && activeAdjustmentsCycle?.cycle_start && activeAdjustmentsCycle.cycle_end
      ? `/adjustments?employee_id=${encodeURIComponent(reportFor.id)}&cycle_start=${activeAdjustmentsCycle.cycle_start}&cycle_end=${activeAdjustmentsCycle.cycle_end}`
      : "";

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["employees"] });
    queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    queryClient.invalidateQueries({ queryKey: ["payroll"] });
  };

  const saveMutation = useMutation({
    mutationFn: (payload: EmployeeForm) => {
      if (!editing && payload.password) {
        if (!payload.email.trim()) {
          throw new Error("أضف البريد الإلكتروني قبل تعيين كلمة مرور للدخول");
        }
        if (payload.password.trim().length < 6) {
          throw new Error("كلمة المرور يجب أن تكون 6 أحرف على الأقل");
        }
      }
      const { password, clear_face_descriptor, ...employeeFields } = payload;
      const body = {
        ...employeeFields,
        photo_data: payload.photo_data ?? undefined,
        face_descriptor: payload.face_descriptor ?? undefined,
        ...(payload.face_descriptor ? { liveness_verified: true } : {}),
        base_salary: Number(payload.base_salary) || 0,
        allowances: Number(payload.allowances) || 0,
        monthly_leave_quota: Number(payload.monthly_leave_quota) || 0,
        grace_minutes: Number(payload.grace_minutes) || 0,
        overtime_enabled: payload.overtime_enabled,
        overtime_min_minutes: Math.max(0, Math.min(720, Math.floor(Number(payload.overtime_min_minutes) || 0))),
        allow_multi_device: payload.allow_multi_device,
        payroll_cycle_start: payload.payroll_cycle_start || "",
      };
      return editing
        ? apiPut<Employee>(`/employees/${editing.id}`, {
            ...body,
            ...(clear_face_descriptor && !payload.face_descriptor ? { clear_face_descriptor: true } : {}),
          })
        : apiPost<Employee>("/employees", { ...body, password });
    },
    onSuccess: () => {
      invalidate();
      setDialogOpen(false);
      toast.success(editing ? "تم تحديث بيانات الموظف" : "تمت إضافة الموظف بنجاح");
      setEditing(null);
      setForm(EMPTY_FORM);
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const toggleMutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: EmployeeStatus }) =>
      apiPatch<Employee>(`/employees/${id}`, { status }),
    onSuccess: () => {
      invalidate();
      toast.success("تم تحديث حالة الموظف");
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiDelete(`/employees/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries(); // employee delete cascades to attendance/leaves/payroll
      setDeleting(null);
      toast.success("تم حذف الموظف وجميع سجلاته");
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const toggleLoginMutation = useMutation({
    mutationFn: ({ id, can_login }: { id: string; can_login: boolean }) =>
      apiPatch<Employee>(`/employees/${id}`, { can_login }),
    onSuccess: (emp) => {
      invalidate();
      toast.success(emp.can_login ? "تم تفعيل دخول الموظف" : "تم تعطيل دخول الموظف");
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const copyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      toast.success(`تم نسخ الرمز ${code}`);
    } catch {
      toast.error("تعذر النسخ — انسخ الرمز يدوياً");
    }
  };


  const filtered = useMemo(
    () =>
      employees.filter((emp) => {
        const q = search.trim();
        const matches =
          !q || emp.name.includes(q) || emp.job_title.includes(q) || emp.email.includes(q);
        return matches && (statusFilter === "all" || emp.status === statusFilter);
      }),
    [employees, search, statusFilter],
  );

  const openDetails = (emp: Employee) => {
    setSelectedAdjustmentsCycle("current");
    setSelectedPreviousStart("");
    setSelectedAttendanceCycle("current");
    setSelectedAttendancePreviousStart("");
    setReportFor(emp);
  };

  const openAdd = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setDialogOpen(true);
  };

  const openEdit = (emp: Employee) => {
    setEditing(emp);
    setForm({
      name: emp.name,
      job_title: emp.job_title,
      email: emp.email,
      password: "",
      phone: emp.phone,
      photo_data: null,
      base_salary: String(emp.base_salary),
      allowances: String(emp.allowances),
      hire_date: emp.hire_date,
      status: emp.status,
      location_id: emp.location_id,
      shift_start: emp.shift_start,
      shift_end: emp.shift_end,
      work_days: emp.work_days ?? DEFAULT_WORK_DAYS,
      grace_minutes: String(emp.grace_minutes),
      overtime_enabled: Boolean(emp.overtime_enabled),
      overtime_min_minutes: String(emp.overtime_min_minutes ?? 0),
      allow_multi_device: Boolean(emp.allow_multi_device),
      monthly_leave_quota: String(emp.monthly_leave_quota),
      payroll_cycle_start: emp.payroll_cycle_start,
      face_descriptor: null,
      clear_face_descriptor: false,
    });
    setDialogOpen(true);
  };

  const selectPhoto = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const photoData = await preparePhotoData(file);
      setForm((current) => ({ ...current, photo_data: photoData }));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "تعذرت معالجة الصورة");
    }
  };

  const submit = () => {
    if (!form.name.trim() || !form.job_title.trim() || !form.hire_date) {
      toast.error("الاسم والمسمى الوظيفي وتاريخ التعيين حقول مطلوبة");
      return;
    }
    if (!form.base_salary || Number(form.base_salary) <= 0) {
      toast.error("أدخل راتباً أساسياً صحيحاً");
      return;
    }
    if (form.work_days.length === 0) {
      toast.error("اختر يوم دوام واحداً على الأقل");
      return;
    }
    if (form.overtime_enabled) {
      const rawMin = Number(form.overtime_min_minutes);
      if (!Number.isInteger(rawMin) || rawMin < 0 || rawMin > 720) {
        toast.error("الحد الأدنى للوقت الإضافي يجب أن يكون عدداً صحيحاً بين 0 و 720 دقيقة");
        return;
      }
    }
    saveMutation.mutate(form);
  };

  const toggleWorkDay = (day: number) => {
    setForm((current) => ({
      ...current,
      work_days: current.work_days.includes(day)
        ? current.work_days.filter((value) => value !== day)
        : [...current.work_days, day].sort((a, b) => a - b),
    }));
  };

  const existingPhotoUrl =
    editing?.has_photo && form.photo_data === null
      ? `${getApiOrigin()}/api/employees/${editing.id}/photo`
      : undefined;
  const previewPhoto = form.photo_data || existingPhotoUrl;
  const canRemovePhoto = Boolean(form.photo_data) || Boolean(existingPhotoUrl);

  return (
    <FadeIn>
      <PageHeader
        title="إدارة الموظفين"
        description="إضافة وتحديث ملفات الموظفين ورواتبهم."
        testid="employees-title"
        action={
          <Button onClick={openAdd} data-testid="add-employee-btn">
            <Plus className="h-4 w-4" />
            إضافة موظف
          </Button>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative min-w-56 flex-1">
          <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ابحث بالاسم أو المسمى الوظيفي أو البريد..."
            className="ps-9"
            data-testid="employee-search-input"
          />
        </div>
        <Select value={statusFilter} onValueChange={(value: string) => setStatusFilter(value)}>
          <SelectTrigger className="w-40" data-testid="employee-status-filter">
            <SelectValue>
              {(v: string) =>
                v === "all" ? "كل الحالات" : EMPLOYEE_STATUS_LABELS[v as EmployeeStatus]
              }
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">كل الحالات</SelectItem>
            <SelectItem value="active">نشِط</SelectItem>
            <SelectItem value="inactive">موقوف</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {isLoading ? (
        <div className="h-64 animate-pulse rounded-2xl border border-slate-200 bg-slate-100" />
      ) : filtered.length === 0 ? (
        <EmptyState title="لا يوجد موظفون" description="ابدأ بإضافة موظف جديد." />
      ) : (
        <>
          <div className="grid gap-3 md:hidden" data-testid="employee-mobile-list">
            {filtered.map((emp) => (
              <button
                key={emp.id}
                type="button"
                className="flex w-full items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 text-start shadow-xs transition hover:border-teal-200 hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:ring-offset-2"
                onClick={() => openDetails(emp)}
                aria-label={`عرض تفاصيل الموظف ${emp.name}`}
                data-testid={`employee-card-${emp.id}`}
              >
                <div className="flex min-w-0 items-center gap-3">
                  <EmployeeAvatar
                    name={emp.name}
                    photoUrl={
                      emp.has_photo
                        ? `${getApiOrigin()}/api/employees/${emp.id}/photo`
                        : undefined
                    }
                    testId={`employee-mobile-avatar-${emp.id}`}
                  />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold text-slate-900">{emp.name}</p>
                    <p className="mt-0.5 truncate text-xs text-slate-600">{emp.job_title}</p>
                    <p className="mt-1 text-[11px] font-medium text-teal-700">اضغط لعرض التفاصيل</p>
                  </div>
                </div>
                <StatusBadge
                  tone={emp.status === "active" ? "green" : "slate"}
                  label={EMPLOYEE_STATUS_LABELS[emp.status]}
                  testid={`employee-mobile-status-${emp.id}`}
                />
              </button>
            ))}
          </div>

          <div className="hidden rounded-2xl border border-slate-200 bg-white shadow-xs md:block">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>الموظف</TableHead>
                <TableHead>المسمى الوظيفي</TableHead>
                <TableHead>الدوام وأيامه</TableHead>
                <TableHead>موقع العمل</TableHead>
                <TableHead>رمز الدخول</TableHead>
                <TableHead>إجازات/شهر</TableHead>
                <TableHead>تاريخ التعيين</TableHead>
                <TableHead>الراتب الأساسي</TableHead>
                <TableHead>البدلات</TableHead>
                <TableHead>الحالة</TableHead>
                <TableHead className="text-end">إجراءات</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((emp) => (
                <TableRow key={emp.id} data-testid={`employee-row-${emp.id}`}>
                  <TableCell>
                    <div className="flex items-center gap-3">
                      <EmployeeAvatar
                        name={emp.name}
                        photoUrl={
                          emp.has_photo
                            ? `${getApiOrigin()}/api/employees/${emp.id}/photo`
                            : undefined
                        }
                        testId={`employee-avatar-${emp.id}`}
                      />
                      <div>
                        <p className="text-sm font-semibold text-slate-900">{emp.name}</p>
                        <p className="text-xs text-slate-500">{emp.email || "—"}</p>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="text-sm text-slate-600">{emp.job_title}</TableCell>
                  <TableCell data-testid={`employee-shift-${emp.id}`}>
                    <div className="space-y-1">
                      <span className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2 py-1 text-[11px] font-semibold tabular-nums text-slate-700">
                        <Clock className="h-3 w-3 text-teal-600" />
                        <span dir="ltr">{shiftLabel(emp.shift_start, emp.shift_end)}</span>
                      </span>
                      <span className="block max-w-48 text-[10px] leading-relaxed text-slate-500">
                        {workDaysLabel(emp.work_days)}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell className="text-xs" data-testid={`employee-location-${emp.id}`}>
                    {emp.location_id ? (
                      <span className="inline-flex items-center gap-1 font-medium text-slate-700">
                        <MapPin className="h-3.5 w-3.5 text-teal-600" />
                        {locationName(emp.location_id) || "موقع محذوف"}
                      </span>
                    ) : (
                      <span className="text-slate-400">بدون تقييد</span>
                    )}
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => copyCode(emp.access_code)}
                        className={cn(
                          "inline-flex items-center gap-1 rounded-lg px-2 py-1 font-mono text-xs font-bold tabular-nums transition-colors",
                          emp.can_login
                            ? "bg-teal-50 text-teal-800 hover:bg-teal-100"
                            : "bg-slate-100 text-slate-400 line-through",
                        )}
                        dir="ltr"
                        title="انسخ الرمز"
                        data-testid={`employee-code-${emp.id}`}
                      >
                        <Copy className="h-3 w-3" />
                        {emp.access_code || "—"}
                      </button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        className={emp.can_login ? "text-slate-500" : "text-amber-600"}
                        onClick={() =>
                          toggleLoginMutation.mutate({ id: emp.id, can_login: !emp.can_login })
                        }
                        data-testid={`toggle-login-btn-${emp.id}`}
                        title={emp.can_login ? "تعطيل الدخول" : "تفعيل الدخول"}
                      >
                        <KeyRound className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </TableCell>
                  <TableCell
                    className="text-center text-sm font-semibold tabular-nums text-slate-700"
                    data-testid={`employee-quota-${emp.id}`}
                  >
                    {emp.monthly_leave_quota}
                  </TableCell>
                  <TableCell className="text-sm tabular-nums text-slate-600">
                    {fmtDate(emp.hire_date)}
                  </TableCell>
                  <TableCell className="text-sm font-semibold tabular-nums text-slate-900">
                    {formatIQD(emp.base_salary)}
                  </TableCell>
                  <TableCell className="text-sm tabular-nums text-slate-600">
                    {formatIQD(emp.allowances)}
                  </TableCell>
                  <TableCell>
                    <StatusBadge
                      tone={emp.status === "active" ? "green" : "slate"}
                      label={EMPLOYEE_STATUS_LABELS[emp.status]}
                      testid={`employee-status-${emp.id}`}
                    />
                  </TableCell>
                  <TableCell className="text-end">
                    <div className="flex items-center justify-end gap-1.5">
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        onClick={() => openDetails(emp)}
                        data-testid={`employee-report-btn-${emp.id}`}
                        title="الملف الشخصي وتقرير الدورات"
                      >
                        <FileText className="h-4 w-4" />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        className={emp.has_face_descriptor ? "text-teal-700 hover:text-teal-800" : "text-slate-500"}
                        onClick={() => {
                          setFaceEnrollStreamPromise(startFrontCameraStream());
                          setFaceEnrollFor(emp);
                        }}
                        data-testid={`enroll-face-btn-${emp.id}`}
                        title={emp.has_face_descriptor ? "تحديث بصمة الوجه" : "تسجيل بصمة الوجه"}
                      >
                        <ScanFace className="h-4 w-4" />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        onClick={() => openEdit(emp)}
                        data-testid={`edit-employee-btn-${emp.id}`}
                        title="تعديل"
                      >
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        onClick={() =>
                          toggleMutation.mutate({
                            id: emp.id,
                            status: emp.status === "active" ? "inactive" : "active",
                          })
                        }
                        data-testid={`toggle-employee-status-${emp.id}`}
                        title={emp.status === "active" ? "إيقاف" : "تنشيط"}
                      >
                        {emp.status === "active" ? (
                          <UserRoundX className="h-4 w-4" />
                        ) : (
                          <UserRoundCheck className="h-4 w-4" />
                        )}
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        className="text-red-600 hover:text-red-700"
                        onClick={() => setDeleting(emp)}
                        data-testid={`delete-employee-btn-${emp.id}`}
                        title="حذف"
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          </div>
        </>
      )}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] max-w-2xl overflow-y-auto overscroll-y-contain">
          <DialogHeader>
            <DialogTitle>{editing ? `تعديل بيانات: ${editing.name}` : "إضافة موظف جديد"}</DialogTitle>
            <DialogDescription>أدخل بيانات الموظف الوظيفية والمالية.</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="emp-photo-file">صورة الموظف</Label>
              <div className="flex items-center gap-3 rounded-xl border border-slate-200 p-3">
                {previewPhoto ? (
                  <img
                    src={previewPhoto}
                    alt={`معاينة صورة ${form.name || "الموظف"}`}
                    className="h-16 w-16 shrink-0 rounded-full object-cover ring-1 ring-slate-200"
                  />
                ) : (
                  <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-teal-50 text-lg font-bold text-teal-700">
                    {form.name.trim().slice(0, 1) || "؟"}
                  </span>
                )}
                <div className="min-w-0 space-y-2">
                  <input
                    ref={photoInputRef}
                    id="emp-photo-file"
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="sr-only"
                    onChange={selectPhoto}
                    data-testid="employee-photo-input"
                  />
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => photoInputRef.current?.click()}
                      data-testid="choose-employee-photo-btn"
                    >
                      {previewPhoto ? "تغيير الصورة" : "اختيار صورة"}
                    </Button>
                    {canRemovePhoto && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setForm((current) => ({ ...current, photo_data: "" }))}
                        data-testid="remove-employee-photo-btn"
                      >
                        إزالة الصورة
                      </Button>
                    )}
                  </div>
                  <p className="text-xs leading-relaxed text-slate-500">
                    JPG أو PNG أو WebP. تُضغط الصورة تلقائياً لتناسب سجل الموظف.
                  </p>
                </div>
              </div>
            </div>
            <div className="space-y-2 sm:col-span-2" data-testid="employee-form-face-section">
              <Label>بصمة الوجه (بصمة واحدة فقط لكل موظف)</Label>
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                <div className="min-w-0 space-y-1">
                  {form.face_descriptor ? (
                    <StatusBadge
                      tone="green"
                      label="تم التقاط بصمة الوجه (جاهزة للحفظ)"
                      testid="employee-form-face-status"
                    />
                  ) : editing?.has_face_descriptor && !form.clear_face_descriptor ? (
                    <StatusBadge
                      tone="green"
                      label="بصمة واحدة مسجّلة"
                      testid="employee-form-face-status"
                    />
                  ) : (
                    <StatusBadge
                      tone="amber"
                      label="غير مسجلة"
                      testid="employee-form-face-status"
                    />
                  )}
                  <p className="text-xs text-slate-500">
                    تُلتقط ملامح وجه الموظف تلقائياً مع التحقق من الحيوية (لكل موظف بصمة وجه واحدة).
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="border-teal-200 bg-teal-50 text-teal-800 hover:bg-teal-100"
                    onClick={() => {
                      setFormFaceStreamPromise(startFrontCameraStream());
                      setFormFaceCaptureOpen(true);
                    }}
                    data-testid="employee-form-face-btn"
                  >
                    <ScanFace className="h-4 w-4" />
                    تسجيل بصمة الوجه
                  </Button>
                  {(form.face_descriptor || (editing?.has_face_descriptor && !form.clear_face_descriptor)) && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="text-rose-600 hover:bg-rose-50 hover:text-rose-700"
                      onClick={() =>
                        setForm((current) => ({
                          ...current,
                          face_descriptor: null,
                          clear_face_descriptor: Boolean(editing?.has_face_descriptor),
                        }))
                      }
                      data-testid="employee-form-face-clear-btn"
                    >
                      إزالة البصمة
                    </Button>
                  )}
                </div>
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="emp-name">الاسم الكامل *</Label>
              <Input
                id="emp-name"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="مثال: محمد العبدالله"
                data-testid="employee-name-input"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="emp-job">المسمى الوظيفي *</Label>
              <Input
                id="emp-job"
                value={form.job_title}
                onChange={(e) => setForm({ ...form, job_title: e.target.value })}
                placeholder="مثال: مهندس برمجيات"
                data-testid="employee-job-title-input"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="emp-email">البريد الإلكتروني</Label>
              <Input
                id="emp-email"
                type="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                placeholder="name@company.sa"
                data-testid="employee-email-input"
              />
            </div>
            {!editing && (
              <div className="space-y-2">
                <Label htmlFor="emp-login-password">كلمة مرور دخول التطبيق (اختيارية)</Label>
                <Input
                  id="emp-login-password"
                  type="password"
                  value={form.password}
                  onChange={(e) => setForm({ ...form, password: e.target.value })}
                  autoComplete="new-password"
                  dir="ltr"
                  data-testid="employee-login-password-input"
                />
                <p className="text-xs leading-relaxed text-slate-500">
                  للدخول بالبريد وكلمة المرور. اتركها فارغة لاستخدام رمز الدخول فقط.
                </p>
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="emp-phone">رقم الجوال</Label>
              <Input
                id="emp-phone"
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                placeholder="05xxxxxxxx"
                data-testid="employee-phone-input"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="emp-salary">الراتب الأساسي (د.ع) *</Label>
              <Input
                id="emp-salary"
                type="number"
                min={0}
                value={form.base_salary}
                onChange={(e) => setForm({ ...form, base_salary: e.target.value })}
                data-testid="employee-salary-input"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="emp-allowances">البدلات (د.ع)</Label>
              <Input
                id="emp-allowances"
                type="number"
                min={0}
                value={form.allowances}
                onChange={(e) => setForm({ ...form, allowances: e.target.value })}
                data-testid="employee-allowances-input"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="emp-hire-date">تاريخ التعيين *</Label>
              <Input
                id="emp-hire-date"
                type="date"
                value={form.hire_date}
                onChange={(e) => setForm({ ...form, hire_date: e.target.value })}
                data-testid="employee-hire-date-input"
              />
            </div>
            <div className="space-y-2">
              <Label>الحالة</Label>
              <Select
                value={form.status}
                onValueChange={(value: string) =>
                  setForm({ ...form, status: value as EmployeeStatus })
                }
              >
                <SelectTrigger data-testid="employee-status-select">
                  <SelectValue>{(v: string) => EMPLOYEE_STATUS_LABELS[v as EmployeeStatus]}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">نشِط</SelectItem>
                  <SelectItem value="inactive">موقوف</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="shift-start">بداية الدوام *</Label>
              <Input
                id="shift-start"
                type="time"
                value={form.shift_start}
                onChange={(e) => setForm({ ...form, shift_start: e.target.value })}
                data-testid="employee-shift-start-input"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="shift-end">نهاية الدوام *</Label>
              <Input
                id="shift-end"
                type="time"
                value={form.shift_end}
                onChange={(e) => setForm({ ...form, shift_end: e.target.value })}
                data-testid="employee-shift-end-input"
              />
              <p className="text-[11px] text-slate-500">
                للمناوبة المسائية اختر 16:00 إلى 00:00 — النظام يحتسب العبور بعد منتصف الليل.
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="grace-minutes">مدة السماح (دقائق)</Label>
              <Input
                id="grace-minutes"
                type="number"
                min={0}
                value={form.grace_minutes}
                onChange={(e) => setForm({ ...form, grace_minutes: e.target.value })}
                data-testid="employee-grace-input"
              />
              <p className="text-[11px] text-slate-500">
                الحضور حتى بداية الدوام + مدة السماح لا يُحتسب تأخيراً؛ وبعدها يُحتسب التأخير من
                بداية الدوام نفسها (مثال: دوام 08:00 وسماح 5 ← الحضور 08:05 صفر، و08:06 يساوي 6 دقائق).
              </p>
            </div>
            <fieldset
              className="space-y-2 border-0 p-0 sm:col-span-2"
              data-testid="employee-work-days-field"
            >
              <legend className="text-sm font-medium">أيام الدوام *</legend>
              <p className="text-[11px] text-slate-500">
                حدد أيام عمل هذا الموظف. الأيام غير المحددة لا يُحتسب فيها تأخير أو خصم مغادرة الموقع.
              </p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {WORK_DAYS.map((day) => (
                  <label
                    key={day.value}
                    className={cn(
                      "flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm transition-colors",
                      form.work_days.includes(day.value)
                        ? "border-teal-300 bg-teal-50 text-teal-900"
                        : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50",
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={form.work_days.includes(day.value)}
                      onChange={() => toggleWorkDay(day.value)}
                      className="h-4 w-4 accent-teal-700"
                      aria-label={day.label}
                      data-testid={`employee-work-day-${day.value}`}
                    />
                    <span>{day.label}</span>
                  </label>
                ))}
              </div>
              {form.work_days.length === 0 && (
                <p className="text-xs font-medium text-red-600">اختر يوم دوام واحداً على الأقل.</p>
              )}
            </fieldset>
            <div className="space-y-2">
              <Label htmlFor="emp-cycle-start">بداية دورة الراتب (اختياري)</Label>
              <Input
                id="emp-cycle-start"
                type="date"
                value={form.payroll_cycle_start}
                onChange={(e) => setForm({ ...form, payroll_cycle_start: e.target.value })}
                data-testid="employee-cycle-start-input"
              />
              <p className="text-[11px] leading-relaxed text-slate-500">
                اتركه فارغاً ليُحتسب الشهر من تاريخ المباشرة. الدورة تمتد شهراً كاملاً من هذا
                التاريخ، وتأخير كل دورة يُحسب عليها وحدها.
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="emp-quota">عدد الإجازات المسموح بها شهرياً *</Label>
              <Input
                id="emp-quota"
                type="number"
                min={0}
                value={form.monthly_leave_quota}
                onChange={(e) => setForm({ ...form, monthly_leave_quota: e.target.value })}
                data-testid="employee-quota-input"
              />
              <p className="text-[11px] text-slate-500">
                تُحتسب الدورة من تاريخ مباشرة الموظف (مثلاً مباشرة يوم 15 → دورة 15 إلى 14)، وعند
                نفاد العدد لا يستطيع طلب إجازة أخرى حتى بداية الدورة التالية.
              </p>
            </div>
            <div className="space-y-2">
              <Label>موقع العمل (تقييد الحضور)</Label>
              <Select
                value={form.location_id || "none"}
                onValueChange={(value: string) =>
                  setForm({ ...form, location_id: value === "none" ? "" : value })
                }
              >
                <SelectTrigger data-testid="employee-location-select">
                  <SelectValue>
                    {(v: string) => (v === "none" ? "بدون تقييد جغرافي" : locationName(v as string))}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">بدون تقييد جغرافي</SelectItem>
                  {locations.map((loc) => (
                    <SelectItem key={loc.id} value={loc.id}>
                      {loc.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3 sm:col-span-2">
              <label className="flex min-h-11 cursor-pointer items-start gap-3">
                <input
                  type="checkbox"
                  checked={form.overtime_enabled}
                  onChange={(e) =>
                    setForm({ ...form, overtime_enabled: e.target.checked })
                  }
                  className="mt-1 h-4 w-4 shrink-0 accent-teal-700"
                  data-testid="employee-overtime-enabled-input"
                />
                <span className="min-w-0 flex-1 space-y-0.5">
                  <span className="block text-sm font-semibold text-slate-900">
                    تفعيل حساب الوقت الإضافي كحافز
                  </span>
                  <span className="block text-[11px] leading-relaxed text-slate-500">
                    يُحتسب الوقت الزائد بعد نهاية الدوام بنفس أجر الساعة العادية ويظهر في خانة مستقلة باسم «الوقت الإضافي».
                  </span>
                </span>
              </label>
              {form.overtime_enabled && (
                <div className="space-y-1.5 border-t border-slate-200/80 pt-3">
                  <Label htmlFor="emp-overtime-min">
                    الحد الأدنى لاحتساب الوقت الزائد (دقائق)
                  </Label>
                  <Input
                    id="emp-overtime-min"
                    type="number"
                    min={0}
                    max={720}
                    step={1}
                    value={form.overtime_min_minutes}
                    onChange={(e) =>
                      setForm({ ...form, overtime_min_minutes: e.target.value })
                    }
                    className="max-w-44 bg-white"
                    data-testid="employee-overtime-min-minutes-input"
                  />
                  <p className="text-[11px] text-slate-500">
                    لا يُحتسب الوقت الإضافي لليوم إلا إذا بلغ الوقت الزائد بعد نهاية الدوام هذا العدد من الدقائق على الأقل (0 يعني من أول دقيقة).
                  </p>
                </div>
              )}
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 sm:col-span-2">
              <label className="flex min-h-11 cursor-pointer items-start gap-3">
                <input
                  type="checkbox"
                  checked={form.allow_multi_device}
                  onChange={(e) =>
                    setForm({ ...form, allow_multi_device: e.target.checked })
                  }
                  className="mt-1 h-4 w-4 shrink-0 accent-teal-700"
                  data-testid="employee-allow-multi-device-input"
                />
                <span className="min-w-0 flex-1 space-y-0.5">
                  <span className="block text-sm font-semibold text-slate-900">
                    السماح بالدخول من أكثر من جهاز دون موافقة
                  </span>
                  <span className="block text-[11px] leading-relaxed text-slate-500">
                    يمكن لهذا الحساب تسجيل الدخول من عدة أجهزة في الوقت نفسه دون طلب موافقة الإدارة، مع بقاء الجلسات مفتوحة على جميع الأجهزة.
                  </span>
                </span>
              </label>
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setDialogOpen(false)} data-testid="employee-cancel-btn">
              إلغاء
            </Button>
            <Button onClick={submit} disabled={saveMutation.isPending} data-testid="employee-save-btn">
              {editing ? "حفظ التعديلات" : "إضافة الموظف"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={reportFor !== null} onOpenChange={(open) => !open && setReportFor(null)}>
        <DialogContent className="max-h-[90dvh] w-[calc(100%-1rem)] max-w-2xl overflow-y-auto overscroll-y-contain sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {reportFor ? `ملف الموظف: ${reportFor.name}` : "الملف الشخصي وتقرير الدورات"}
            </DialogTitle>
            <DialogDescription>
              بيانات الموظف وملخص الحضور والإجازات والحوافز والخصومات.
            </DialogDescription>
          </DialogHeader>
          {reportFor && (
            <section
              className="space-y-4 rounded-2xl border border-slate-200 bg-white p-3 sm:p-4"
              data-testid="employee-profile-details"
            >
              <div className="flex min-w-0 items-center gap-3">
                <EmployeeAvatar
                  name={reportFor.name}
                  photoUrl={
                    reportFor.has_photo
                      ? `${getApiOrigin()}/api/employees/${reportFor.id}/photo`
                      : undefined
                  }
                  testId={`employee-detail-avatar-${reportFor.id}`}
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-bold text-slate-900">{reportFor.name}</p>
                  <p className="truncate text-xs text-slate-500">{reportFor.job_title}</p>
                </div>
                <StatusBadge
                  tone={reportFor.status === "active" ? "green" : "slate"}
                  label={EMPLOYEE_STATUS_LABELS[reportFor.status]}
                />
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="min-w-0 rounded-xl bg-slate-50 p-3">
                  <p className="text-[11px] font-medium text-slate-500">رقم الجوال</p>
                  <p className="mt-1 break-words text-xs font-semibold text-slate-800" dir="ltr">
                    {reportFor.phone || "غير مسجل"}
                  </p>
                </div>
                <div className="min-w-0 rounded-xl bg-slate-50 p-3">
                  <p className="text-[11px] font-medium text-slate-500">البريد الإلكتروني</p>
                  <p className="mt-1 break-all text-xs font-semibold text-slate-800" dir="ltr">
                    {reportFor.email || "غير مسجل"}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-50 p-3">
                  <p className="text-[11px] font-medium text-slate-500">الراتب الأساسي</p>
                  <p className="mt-1 text-xs font-bold tabular-nums text-slate-900">
                    {formatIQD(reportFor.base_salary)}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-50 p-3">
                  <p className="text-[11px] font-medium text-slate-500">البدلات</p>
                  <p className="mt-1 text-xs font-bold tabular-nums text-slate-900">
                    {formatIQD(reportFor.allowances)}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-50 p-3">
                  <p className="text-[11px] font-medium text-slate-500">الدوام</p>
                  <p className="mt-1 text-xs font-bold tabular-nums text-slate-900" dir="ltr">
                    {shiftLabel(reportFor.shift_start, reportFor.shift_end)}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-500">
                    {workDaysLabel(reportFor.work_days)} · سماح {reportFor.grace_minutes} د
                  </p>
                  {reportFor.overtime_enabled && (
                    <p
                      className="mt-1 text-[11px] font-medium text-teal-700"
                      data-testid={`employee-overtime-summary-${reportFor.id}`}
                    >
                      الوقت الإضافي مفعّل (حد أدنى {reportFor.overtime_min_minutes ?? 0} د)
                    </p>
                  )}
                </div>
                <div className="rounded-xl bg-slate-50 p-3">
                  <p className="text-[11px] font-medium text-slate-500">موقع العمل</p>
                  <p className="mt-1 text-xs font-semibold text-slate-800">
                    {reportFor.location_id
                      ? locationName(reportFor.location_id) || "موقع محذوف"
                      : "بدون تقييد جغرافي"}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-teal-100 bg-teal-50/70 p-3">
                <div className="min-w-0">
                  <p className="text-[11px] font-medium text-teal-800">رمز الدخول</p>
                  <p className="mt-1 font-mono text-sm font-bold tabular-nums text-teal-900" dir="ltr">
                    {reportFor.access_code || "—"}
                    <span className="ms-2 font-sans text-[11px] font-medium">
                      {reportFor.can_login ? "الدخول مفعّل" : "الدخول معطّل"}
                    </span>
                  </p>
                  {reportFor.allow_multi_device && (
                    <p
                      className="mt-0.5 text-[11px] font-medium text-teal-700"
                      data-testid={`employee-multi-device-summary-${reportFor.id}`}
                    >
                      مسموح بالدخول من أكثر من جهاز دون موافقة
                    </p>
                  )}
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => copyCode(reportFor.access_code)}
                  disabled={!reportFor.access_code}
                  data-testid={`copy-employee-code-${reportFor.id}`}
                >
                  <Copy className="h-4 w-4" />
                  نسخ الرمز
                </Button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/80 p-3">
                <div className="min-w-0">
                  <p className="text-[11px] font-medium text-slate-500">بصمة الوجه</p>
                  <div className="mt-1 flex items-center gap-2">
                    <StatusBadge
                      tone={reportFor.has_face_descriptor ? "green" : "amber"}
                      label={reportFor.has_face_descriptor ? "بصمة واحدة مسجّلة" : "غير مسجلة"}
                      testid={`employee-face-status-${reportFor.id}`}
                    />
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="border-teal-200 bg-teal-50 text-teal-800 hover:bg-teal-100"
                  onClick={() => {
                    setFaceEnrollStreamPromise(startFrontCameraStream());
                    setFaceEnrollFor(reportFor);
                  }}
                  data-testid={`enroll-face-details-btn-${reportFor.id}`}
                >
                  <ScanFace className="h-4 w-4" />
                  تسجيل بصمة الوجه
                </Button>
              </div>

              <div className="grid grid-cols-2 gap-2 border-t border-slate-100 pt-3">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    const employee = reportFor;
                    setReportFor(null);
                    openEdit(employee);
                  }}
                  data-testid={`edit-employee-from-details-${reportFor.id}`}
                >
                  <Pencil className="h-4 w-4" />
                  تعديل
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="border-red-200 text-red-600 hover:bg-red-50 hover:text-red-700"
                  onClick={() => {
                    const employee = reportFor;
                    setReportFor(null);
                    setDeleting(employee);
                  }}
                  data-testid={`delete-employee-from-details-${reportFor.id}`}
                >
                  <Trash2 className="h-4 w-4" />
                  حذف
                </Button>
              </div>
            </section>
          )}
          <EmployeeReportPanel
            report={currentReportQuery.data}
            attendanceReport={
              attendanceSelection.activeMode === "previous"
                ? previousReportQuery.data?.attendance
                : undefined
            }
            isLoading={
              currentReportQuery.isLoading ||
              employeeCyclesQuery.isLoading ||
              (attendanceSelection.activeMode === "previous" && previousReportQuery.isLoading)
            }
            showMonthPicker={false}
            reportLabel={
              attendanceSelection.activeMode === "current"
                ? "تقرير حضور الدورة الحالية"
                : "تقرير حضور دورات الموظف السابقة"
            }
            adjustmentsPath={adjustmentsPath}
            adjustmentsCycleSelector={
              <div className="mb-2 space-y-1">
                <CycleSwitcher
                  cycles={employeeCyclesQuery.data}
                  mode={selectedAdjustmentsCycle}
                  selectedPreviousStart={selectedPreviousStart}
                  onModeChange={setSelectedAdjustmentsCycle}
                  onPreviousCycleChange={setSelectedPreviousStart}
                  isLoading={employeeCyclesQuery.isLoading}
                  hasError={employeeCyclesQuery.isError}
                  label="دورة الحوافز والخصومات"
                  testidPrefix="manager-adjustments"
                />
                {employeeCyclesQuery.isError && (
                  <p className="text-[11px] text-rose-700">
                    تعذّر تحميل بيانات الدورات. تحقق من الاتصال ثم أعد المحاولة.
                  </p>
                )}
                {employeeCyclesQuery.isSuccess && !adjustmentsSelection.hasPreviousCycles && (
                  <p className="text-[11px] text-slate-500">
                    لا توجد دورات سابقة لهذا الموظف.
                  </p>
                )}
              </div>
            }
            attendanceCycleSelector={
              <div className="mb-2 space-y-1">
                <CycleSwitcher
                  cycles={employeeCyclesQuery.data}
                  mode={selectedAttendanceCycle}
                  selectedPreviousStart={selectedAttendancePreviousStart}
                  onModeChange={setSelectedAttendanceCycle}
                  onPreviousCycleChange={setSelectedAttendancePreviousStart}
                  isLoading={employeeCyclesQuery.isLoading}
                  hasError={employeeCyclesQuery.isError}
                  label="دورة الحضور"
                  testidPrefix="manager-attendance"
                />
                {employeeCyclesQuery.isError && (
                  <p className="text-[11px] text-rose-700">
                    تعذّر تحميل بيانات الدورات. تحقق من الاتصال ثم أعد المحاولة.
                  </p>
                )}
                {employeeCyclesQuery.isSuccess && !attendanceSelection.hasPreviousCycles && (
                  <p className="text-[11px] text-slate-500">
                    لا توجد دورات سابقة لهذا الموظف.
                  </p>
                )}
                {attendanceSelection.activeMode === "previous" && previousReportQuery.isError && (
                  <p className="text-[11px] text-rose-700">
                    تعذّر تحميل تقرير الدورة المحددة. تحقق من الاتصال ثم أعد المحاولة.
                  </p>
                )}
              </div>
            }
            showSalary
            showAttendanceLog={false}
            showIdentity={false}
            testidPrefix="manager-report"
          />
        </DialogContent>
      </Dialog>

      <FaceCameraDialog
        mode="enroll"
        open={faceEnrollFor !== null}
        onOpenChange={(open) => {
          if (!open) {
            setFaceEnrollFor(null);
            setFaceEnrollStreamPromise(null);
          }
        }}
        employee={faceEnrollFor}
        initialStreamPromise={faceEnrollStreamPromise}
        onEnrolled={(updated) => {
          setFaceEnrollFor(null);
          setFaceEnrollStreamPromise(null);
          setReportFor((current) => (current?.id === updated.id ? updated : current));
        }}
      />

      <FaceCameraDialog
        mode="capture"
        open={formFaceCaptureOpen}
        onOpenChange={(open) => {
          setFormFaceCaptureOpen(open);
          if (!open) setFormFaceStreamPromise(null);
        }}
        employeeName={form.name.trim() || editing?.name || "موظف جديد"}
        initialStreamPromise={formFaceStreamPromise}
        onCaptured={(descriptor) => {
          setForm((current) => ({
            ...current,
            face_descriptor: descriptor,
            clear_face_descriptor: false,
          }));
        }}
      />

      <ConfirmDeleteDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={`حذف الموظف: ${deleting?.name ?? ""}`}
        description="سيتم حذف الموظف وجميع سجلات حضوره وإجازاته ورواتب. لا يمكن التراجع عن هذا الإجراء."
        onConfirm={() => deleting && deleteMutation.mutate(deleting.id)}
        testId="confirm-delete-employee-btn"
      />
    </FadeIn>
  );
}
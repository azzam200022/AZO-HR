import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CalendarClock, CirclePause, CirclePlay, Download, Loader2, Pencil, Plus, ShieldCheck, Users } from "lucide-react";
import { apiGet, apiPatch, apiPost } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { EmployeeBackupScope } from "@/lib/employee-backup";
import { errorText, formatNumber } from "@/lib/format";
import type { ManagerAccount } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PageHeader } from "@/components/shared";

interface ManagerForm {
  name: string;
  email: string;
  password: string;
  phone: string;
  organization: string;
  valid_from: string;
  valid_until: string;
}

const EMPTY_FORM: ManagerForm = {
  name: "",
  email: "",
  password: "",
  phone: "",
  organization: "",
  valid_from: "",
  valid_until: "",
};

const STATUS_LABEL: Record<ManagerAccount["status"], string> = {
  active: "نشط",
  scheduled: "لم يبدأ التفعيل",
  expired: "انتهت الفترة",
  disabled: "موقوف",
};

function accountDate(value: string | null) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("ar-IQ", {
    dateStyle: "medium",
    timeZone: "Asia/Baghdad",
  }).format(new Date(value));
}

function startOfIraqDate(value: string) {
  return value ? new Date(`${value}T00:00:00+03:00`).toISOString() : null;
}

function endOfIraqDate(value: string) {
  return value ? new Date(`${value}T23:59:59.999+03:00`).toISOString() : null;
}

function inputDate(value: string | null) {
  if (!value) return "";
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Baghdad" }).format(
    new Date(value),
  );
}

export default function ManagerAccounts() {
  const queryClient = useQueryClient();
  const { role, session } = useAuth();
  const canExportBackup = role === "manager" && Boolean(session?.is_super_admin);
  const { data: managers = [], isLoading } = useQuery({
    queryKey: ["admin-managers"],
    queryFn: () => apiGet<ManagerAccount[]>("/admin/managers"),
  });
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<ManagerAccount | null>(null);
  const [form, setForm] = useState<ManagerForm>(EMPTY_FORM);
  const [confirming, setConfirming] = useState<ManagerAccount | null>(null);
  const [backupTarget, setBackupTarget] = useState<string | null>(null);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["admin-managers"] });
  };

  const handleExportBackup = async (targetKey: string, scope: EmployeeBackupScope) => {
    if (!canExportBackup || backupTarget) return;
    setBackupTarget(targetKey);
    try {
      const { exportEmployeesBackup } = await import("@/lib/employee-backup");
      const res = await exportEmployeesBackup({ scope, format: "xlsx" });
      if (res.outcome === "downloaded") {
        toast.success(`تم تنزيل النسخة الاحتياطية (${res.filename})`);
      } else if (res.outcome === "shared") {
        toast.success("تم تجهيز النسخة الاحتياطية للمشاركة أو الحفظ");
      }
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setBackupTarget(null);
    }
  };

  const saveMutation = useMutation({
    mutationFn: () => {
      const payload = {
        name: form.name.trim(),
        email: form.email.trim().toLowerCase(),
        phone: form.phone.trim(),
        organization: form.organization.trim(),
        valid_from: startOfIraqDate(form.valid_from),
        valid_until: endOfIraqDate(form.valid_until),
        ...(form.password ? { password: form.password } : {}),
      };
      return editing
        ? apiPatch<ManagerAccount>(`/admin/managers/${editing.id}`, payload)
        : apiPost<ManagerAccount>("/admin/managers", payload);
    },
    onSuccess: () => {
      invalidate();
      setDialogOpen(false);
      setEditing(null);
      setForm(EMPTY_FORM);
      toast.success(editing ? "تم تحديث حساب المدير" : "تم إنشاء حساب المدير");
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const statusMutation = useMutation({
    mutationFn: (manager: ManagerAccount) =>
      apiPatch<ManagerAccount>(`/admin/managers/${manager.id}`, {
        is_active: !manager.is_active,
      }),
    onSuccess: (manager) => {
      invalidate();
      setConfirming(null);
      toast.success(manager.is_active ? "تم تفعيل الحساب والسماح بدخول موظفيه" : "تم إيقاف الحساب ومنع دخول المدير وموظفيه");
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const activeCount = useMemo(
    () => managers.filter((manager) => manager.status === "active").length,
    [managers],
  );
  const totalEmployees = useMemo(
    () => managers.reduce((sum, manager) => sum + (manager.employee_count ?? 0), 0),
    [managers],
  );

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setDialogOpen(true);
  };

  const openEdit = (manager: ManagerAccount) => {
    setEditing(manager);
    setForm({
      name: manager.name,
      email: manager.email,
      password: "",
      phone: manager.phone,
      organization: manager.organization,
      valid_from: inputDate(manager.valid_from),
      valid_until: inputDate(manager.valid_until),
    });
    setDialogOpen(true);
  };

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!form.name.trim() || !form.email.trim()) {
      toast.error("الاسم والبريد الإلكتروني مطلوبان");
      return;
    }
    if (!editing && form.password.length < 8) {
      toast.error("كلمة المرور يجب أن تكون 8 أحرف على الأقل");
      return;
    }
    if (form.valid_from && form.valid_until && form.valid_until < form.valid_from) {
      toast.error("تاريخ الانتهاء يجب أن يكون بعد تاريخ بدء التفعيل");
      return;
    }
    saveMutation.mutate();
  };

  return (
    <div dir="rtl" className="space-y-6">
      <PageHeader
        title="إدارة حسابات المدراء"
        description="أنشئ حساباً مستقلاً لكل جهة، وحدد فترة التفعيل وأوقف الوصول عند الحاجة."
        action={
          <div className="flex flex-wrap items-center gap-2">
            {canExportBackup && (
              <Button
                type="button"
                variant="outline"
                disabled={backupTarget !== null || isLoading}
                onClick={() => void handleExportBackup("all", "all-organizations")}
                data-testid="export-all-organizations-backup-btn"
              >
                {backupTarget === "all" ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Download className="h-4 w-4" />
                )}
                تصدير نسخة احتياطية شاملة
              </Button>
            )}
            <Button onClick={openCreate} data-testid="add-manager-btn">
              <Plus className="h-4 w-4" />
              إضافة مدير
            </Button>
          </div>
        }
      />

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-teal-50 text-teal-700">
              <Users className="h-5 w-5" />
            </span>
            <div>
              <p className="text-xs text-slate-500">إجمالي المدراء الفرعيين</p>
              <p className="text-xl font-bold text-slate-900">{managers.length}</p>
            </div>
          </div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
              <ShieldCheck className="h-5 w-5" />
            </span>
            <div>
              <p className="text-xs text-slate-500">حسابات مفعّلة الآن</p>
              <p className="text-xl font-bold text-slate-900">{activeCount}</p>
            </div>
          </div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-50 text-sky-700">
              <Users className="h-5 w-5" />
            </span>
            <div>
              <p className="text-xs text-slate-500">إجمالي الموظفين التابعين</p>
              <p className="text-xl font-bold tabular-nums text-slate-900" data-testid="managers-total-employees">
                {formatNumber(totalEmployees)}
              </p>
            </div>
          </div>
        </div>
      </div>

      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
        <div className="border-b border-slate-100 px-4 py-3">
          <h2 className="font-bold text-slate-900">المدراء الفرعيون</h2>
          <p className="mt-1 text-xs text-slate-500">المدير الرئيسي لا يظهر هنا ولا يمكن إيقافه. إيقاف أي مدير يمنع دخوله ودخول موظفيه مؤقتاً مع حفظ البيانات.</p>
        </div>
        {isLoading ? (
          <div className="h-40 animate-pulse bg-slate-50" />
        ) : managers.length === 0 ? (
          <div className="px-5 py-14 text-center">
            <Users className="mx-auto h-8 w-8 text-slate-300" />
            <p className="mt-3 font-semibold text-slate-700">لا توجد حسابات مدراء فرعيين</p>
            <p className="mt-1 text-sm text-slate-500">أضف أول مدير ليبدأ بإدارة مساحة عمله الخاصة.</p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {managers.map((manager) => (
              <article
                key={manager.id}
                className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between"
                data-testid={`manager-row-${manager.id}`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-bold text-slate-900">{manager.name}</h3>
                    <span
                      className={
                        manager.status === "active"
                          ? "rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700"
                          : "rounded-full bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-700"
                      }
                    >
                      {STATUS_LABEL[manager.status]}
                    </span>
                    <span className="text-xs text-slate-500">
                      {manager.is_active ? "مسموح بالدخول" : "الدخول موقوف (مع موظفيه)"}
                    </span>
                    <span
                      className="inline-flex items-center gap-1 rounded-full bg-teal-50 px-2.5 py-0.5 text-xs font-semibold text-teal-700"
                      data-testid={`manager-employee-count-${manager.id}`}
                    >
                      <Users className="h-3.5 w-3.5" />
                      {formatNumber(manager.employee_count ?? 0)} موظف
                    </span>
                  </div>
                  <p className="mt-1 text-sm text-slate-600" dir="ltr">{manager.email}</p>
                  <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-500">
                    <span className="inline-flex items-center gap-1.5">
                      <CalendarClock className="h-3.5 w-3.5" />
                      يبدأ: {accountDate(manager.valid_from)}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <CalendarClock className="h-3.5 w-3.5" />
                      ينتهي: {accountDate(manager.valid_until)}
                    </span>
                    {manager.organization && <span>{manager.organization}</span>}
                    {manager.phone && <span dir="ltr">{manager.phone}</span>}
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {canExportBackup && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={backupTarget !== null}
                      onClick={() =>
                        void handleExportBackup(`mgr-${manager.id}`, {
                          managerId: manager.id,
                          organizationLabel: manager.organization || manager.name,
                        })
                      }
                      data-testid={`export-manager-backup-${manager.id}`}
                    >
                      {backupTarget === `mgr-${manager.id}` ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Download className="h-4 w-4" />
                      )}
                      نسخة احتياطية
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => openEdit(manager)}
                    data-testid={`edit-manager-${manager.id}`}
                  >
                    <Pencil className="h-4 w-4" />
                    تعديل
                  </Button>
                  <Button
                    type="button"
                    variant={manager.is_active ? "destructive" : "outline"}
                    onClick={() => setConfirming(manager)}
                    data-testid={`toggle-manager-${manager.id}`}
                  >
                    {manager.is_active ? (
                      <><CirclePause className="h-4 w-4" /> إيقاف</>
                    ) : (
                      <><CirclePlay className="h-4 w-4" /> تفعيل</>
                    )}
                  </Button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl" data-testid="manager-form-dialog">
          <DialogHeader>
            <DialogTitle>{editing ? "تعديل حساب المدير" : "إنشاء حساب مدير فرعي"}</DialogTitle>
            <DialogDescription>
              سيحصل المدير على مساحة HR مستقلة. كلمة المرور لا تظهر مجدداً بعد الحفظ.
            </DialogDescription>
          </DialogHeader>
          <form className="space-y-4" onSubmit={submit}>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="manager-name">اسم المدير</Label>
                <Input id="manager-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
              </div>
              <div className="space-y-2">
                <Label htmlFor="manager-email">البريد الإلكتروني</Label>
                <Input id="manager-email" type="email" dir="ltr" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required />
              </div>
              <div className="space-y-2">
                <Label htmlFor="manager-password">{editing ? "كلمة مرور جديدة (اختياري)" : "كلمة المرور"}</Label>
                <Input id="manager-password" type="password" dir="ltr" minLength={8} autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required={!editing} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="manager-phone">رقم الهاتف</Label>
                <Input id="manager-phone" dir="ltr" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
              </div>
              <div className="space-y-2 sm:col-span-2">
                <Label htmlFor="manager-organization">الجهة أو الشركة</Label>
                <Input id="manager-organization" value={form.organization} onChange={(e) => setForm({ ...form, organization: e.target.value })} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="manager-valid-from">تاريخ بدء التفعيل</Label>
                <Input id="manager-valid-from" type="date" value={form.valid_from} onChange={(e) => setForm({ ...form, valid_from: e.target.value })} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="manager-valid-until">تاريخ انتهاء التفعيل</Label>
                <Input id="manager-valid-until" type="date" value={form.valid_until} onChange={(e) => setForm({ ...form, valid_until: e.target.value })} />
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>إلغاء</Button>
              <Button type="submit" disabled={saveMutation.isPending}>
                {saveMutation.isPending ? "جارٍ الحفظ…" : editing ? "حفظ التعديلات" : "إنشاء الحساب"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(confirming)} onOpenChange={(open) => !open && setConfirming(null)}>
        <DialogContent className="sm:max-w-md" data-testid="manager-status-confirm-dialog">
          <DialogHeader>
            <DialogTitle>{confirming?.is_active ? "تأكيد إيقاف المدير" : "تأكيد تفعيل المدير"}</DialogTitle>
            <DialogDescription>
              {confirming?.is_active
                ? `سيُمنع ${confirming.name} وجميع الموظفين المرتبطين بحسابه (${formatNumber(
                    confirming.employee_count ?? 0,
                  )} موظف) من الدخول فوراً، وستُنهى جلساتهم النشطة حتى إعادة التفعيل.`
                : `سيُسمح لـ ${confirming?.name} وموظفيه بالدخول إذا كان تاريخ التفعيل سارياً. هل تريد المتابعة؟`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setConfirming(null)}>إلغاء</Button>
            <Button
              type="button"
              variant={confirming?.is_active ? "destructive" : "default"}
              disabled={!confirming || statusMutation.isPending}
              onClick={() => confirming && statusMutation.mutate(confirming)}
            >
              {confirming?.is_active ? "إيقاف الحساب" : "تفعيل الحساب"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

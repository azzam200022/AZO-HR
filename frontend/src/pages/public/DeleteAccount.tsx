import { useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { CheckCircle2 } from "lucide-react";
import { apiPost } from "@/lib/api";
import { errorText } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import PublicLayout, { Section } from "@/pages/public/PublicLayout";

type DeletionRequest = { id: string; status: string; created_at: string; scheduled_for: string };

export default function DeleteAccount() {
  const [form, setForm] = useState({ contact: "", credential: "", reason: "" });
  const submit = useMutation({
    mutationFn: () => apiPost<DeletionRequest>("/public/account-deletion", form),
    onSuccess: () => setForm((current) => ({ ...current, credential: "" })),
  });
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    submit.mutate();
  };
  const deletionDate = submit.data?.scheduled_for
    ? new Date(submit.data.scheduled_for).toLocaleDateString("ar-IQ")
    : "بعد 30 يوماً";

  return (
    <PublicLayout title="طلب حذف حساب AZO HR">
      <Section heading="يمكنك الطلب دون إعادة تثبيت التطبيق">
        <p>أرسل الطلب من هذه الصفحة أو من الملف الشخصي داخل AZO HR. نتحقق من ملكية الحساب باستخدام البريد أو الهاتف المسجّل ورمز الدخول أو كلمة المرور. لا تُحفظ بيانات التحقق ضمن الطلب.</p>
        <p>إذا كانت بيانات الدخول تطابق حسابات لدى أكثر من جهة عمل، أرسل الطلب من التطبيق بعد اختيار الحساب المطلوب.</p>
      </Section>
      <Section heading="البيانات التي تُحذف">
        <p>عند اكتمال المهلة، يحذف النظام ملف الحساب وصورته وسجلات الحضور والموقع والإجازات والرواتب والحوافز والخصومات والرسائل ومرفقاتها المرتبطة بالحساب، والرسائل الجماعية القديمة التي يمكن التحقق من صاحبها دون التباس، والمنتجات والإشعارات وجلسات الدخول ورموز الأجهزة والاشتراكات. إذا تعذر تحديد صاحب رسالة قديمة بأمان، تبقى لتجنب حذف رسالة موظف آخر.</p>
      </Section>
      <Section heading="مدة التنفيذ وإلغاء الطلب">
        <p>يبدأ العدّ التنازلي لمدة 30 يوماً فور التحقق من الطلب. يُرسل إشعار إلى مدير جهة العمل فقط، ولا يحتاج الطلب إلى موافقته. يبقى الحساب متاحاً خلال المهلة؛ تسجيل الدخول بنجاح أو إلغاء الطلب من التطبيق يوقف الحذف. بعد انقضاء المهلة ينفّذ النظام حذف البيانات تلقائياً.</p>
      </Section>
      <Section heading="إرسال طلب حذف الحساب">
        {submit.isSuccess ? (
          <p className="flex items-center gap-2 rounded-2xl bg-emerald-50 p-4 font-semibold text-emerald-800" data-testid="public-delete-success">
            <CheckCircle2 className="h-5 w-5 shrink-0" /> تم جدولة حذف الحساب تلقائياً في {deletionDate}. أُبلغ المدير فقط. تسجيل الدخول قبل ذلك يلغي الطلب تلقائياً.
          </p>
        ) : (
          <form onSubmit={onSubmit} className="space-y-4" data-testid="public-delete-form">
            <div className="space-y-1.5">
              <Label htmlFor="del-contact">البريد أو رقم الهاتف المسجّل</Label>
              <Input id="del-contact" required minLength={3} maxLength={160} dir="ltr" autoComplete="username" value={form.contact} onChange={(e) => setForm({ ...form, contact: e.target.value })} data-testid="public-delete-contact-input" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="del-credential">رمز الدخول أو كلمة المرور</Label>
              <Input id="del-credential" required type="password" autoComplete="current-password" value={form.credential} onChange={(e) => setForm({ ...form, credential: e.target.value })} data-testid="public-delete-credential-input" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="del-reason">السبب (اختياري)</Label>
              <Textarea id="del-reason" maxLength={500} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} data-testid="public-delete-reason-input" />
            </div>
            {submit.isError && <p className="text-rose-700" data-testid="public-delete-error">{errorText(submit.error)}</p>}
            <Button type="submit" disabled={submit.isPending} data-testid="public-delete-submit-btn">
              تحقق وجدول حذف الحساب
            </Button>
          </form>
        )}
      </Section>
    </PublicLayout>
  );
}

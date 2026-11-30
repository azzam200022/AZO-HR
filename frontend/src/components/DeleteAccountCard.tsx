import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { apiGet, apiPost } from "@/lib/api";
import { errorText } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";

type DeletionRequest = { id: string; status: string; created_at: string; scheduled_for: string } | null;

export default function DeleteAccountCard() {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const requestQuery = useQuery({
    queryKey: ["me", "account-deletion"],
    queryFn: () => apiGet<DeletionRequest>("/me/account-deletion"),
  });
  const submit = useMutation({
    mutationFn: () => apiPost<DeletionRequest>("/me/account-deletion", { reason }),
    onSuccess: (saved) => {
      queryClient.setQueryData(["me", "account-deletion"], saved);
      setOpen(false);
      toast.success("تم جدولة الحذف بعد 30 يوماً، وأُبلغ المدير دون الحاجة إلى موافقته");
    },
    onError: (error) => toast.error(errorText(error)),
  });
  const cancel = useMutation({
    mutationFn: () => apiPost<{ cancelled: boolean }>("/me/account-deletion/cancel", {}),
    onSuccess: (result) => {
      queryClient.setQueryData(["me", "account-deletion"], null);
      toast.success(result.cancelled ? "تم إلغاء طلب حذف الحساب" : "لا يوجد طلب حذف قيد الانتظار");
    },
    onError: (error) => toast.error(errorText(error)),
  });
  const pending = requestQuery.data?.status === "pending";
  const deletionDate = requestQuery.data?.scheduled_for
    ? new Date(requestQuery.data.scheduled_for).toLocaleDateString("ar-IQ")
    : "";

  return (
    <div className="mt-4 rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-xs" data-testid="account-privacy-card">
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm font-semibold text-slate-800">حذف الحساب</span>
        {pending ? (
          <span className="text-xs font-semibold text-amber-700" data-testid="account-deletion-pending">الحذف مجدول</span>
        ) : (
          <Button type="button" size="sm" variant="destructive" onClick={() => setOpen(true)} data-testid="account-deletion-open-btn">
            طلب الحذف
          </Button>
        )}
      </div>
      {pending && (
        <div className="mt-3 space-y-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-950" data-testid="account-deletion-schedule">
          <p>سيُحذف الحساب وسجلاته تلقائياً بعد 30 يوماً{deletionDate ? "، في " + deletionDate : ""}. أُبلغ المدير، ولا يحتاج الطلب إلى موافقته.</p>
          <p>تسجيل الدخول قبل الموعد يلغي الطلب تلقائياً، ويمكنك إلغاؤه الآن أيضاً.</p>
          <Button type="button" size="sm" variant="outline" disabled={cancel.isPending} onClick={() => cancel.mutate()} data-testid="account-deletion-cancel-request-btn">
            إلغاء طلب الحذف
          </Button>
        </div>
      )}
      <Link to="/privacy" className="mt-3 block border-t border-slate-100 pt-3 text-sm font-semibold text-teal-700" data-testid="profile-privacy-link">
        سياسة الخصوصية
      </Link>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-sm" dir="rtl" data-testid="account-deletion-dialog">
          <DialogTitle>حذف حسابك</DialogTitle>
          <DialogDescription>
            يبدأ العدّ التنازلي لمدة 30 يوماً فور الطلب. سيُخطر المدير فقط؛ لا يحتاج الحذف إلى موافقته. تسجيل الدخول قبل اكتمال المهلة يلغي الطلب تلقائياً.
          </DialogDescription>
          <Textarea placeholder="السبب (اختياري)" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} data-testid="account-deletion-reason-input" />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} data-testid="account-deletion-cancel-btn">رجوع</Button>
            <Button type="button" variant="destructive" disabled={submit.isPending} onClick={() => submit.mutate()} data-testid="account-deletion-confirm-btn">
              تأكيد طلب الحذف
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

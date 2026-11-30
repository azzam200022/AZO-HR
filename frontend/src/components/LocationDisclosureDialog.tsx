import { MapPin, BellRing, ShieldCheck } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";

const POINTS = [
  { icon: MapPin, text: "يستخدم التطبيق إحداثيات موقعك ودقتها ووقت التقاطها للتحقق من وجودك في موقع العمل وحساب الحضور والتأخير. إذا تجاوزت مهلة السماح المحددة لوردتك، تُحتسب دقائق التأخير من بداية الوردية. في Android وiOS يبدأ التتبع بعد موافقتك وتسجيل الحضور عندما يكون لموظفك موقع عمل محدد؛ يستهدف Android تحديثاً كل 5 ثوانٍ، وقد تختلف الوتيرة في iOS." },
  { icon: BellRing, text: "إذا غادرت موقع العمل أثناء الوردية، يمنحك النظام مهلة 5 دقائق قبل احتساب مدة الخروج. بعد نهاية الوردية قد يستمر التتبع حتى يرصد مغادرتك ويسجل الانصراف. يظهر إشعار دائم في Android ومؤشر موقع في iOS أثناء التتبع." },
  { icon: ShieldCheck, text: "تُرسل نقاط الموقع إلى خوادم AZO HR. عند انقطاع الإنترنت تُحفظ على جهازك حتى مزامنتها؛ يرفض الخادم النقاط الأقدم من 30 يوماً، وقد تبقى النسخة المحلية حتى المزامنة أو حذف بيانات التطبيق. لا يُحفظ مسار كامل في سجل الحضور، وتُسجل تفاصيل المغادرة والعودة. ترى أنت سجلك، ويراه المديرون المخولون في تقارير الدوام. إيقاف الإعداد من ملفك الشخصي يمنع تسجيل الحضور الذاتي إلى أن تعيد تفعيله." },
  { icon: MapPin, text: "في المتصفح لا يوجد تتبع مستمر في الخلفية؛ يستخدم التطبيق موقعاً لحظياً عند تسجيل الحضور فقط إذا كان موقع عملك محدداً." },
];

export function LocationDisclosureDialog({
  open,
  onAccept,
  onDecline,
}: {
  open: boolean;
  onAccept: () => void;
  onDecline: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onDecline()}>
      <DialogContent className="max-w-md" dir="rtl" data-testid="location-disclosure-dialog">
        <DialogTitle>استخدام موقعك أثناء الدوام</DialogTitle>
        <DialogDescription data-testid="location-disclosure-prepermission">قبل أي طلب إذن من نظام الجهاز، يشرح لك هذا الإفصاح ما يُجمع ولماذا. لا نطلب الإذن ولا نبدأ التتبع قبل اختيارك «موافق، متابعة»؛ ثم يظهر طلب النظام إذا كان الإذن مطلوباً.</DialogDescription>
        <div className="max-h-[55vh] space-y-3 overflow-y-auto">
          <ul className="space-y-3">
            {POINTS.map(({ icon: Icon, text }) => (
              <li key={text} className="flex gap-3 text-sm leading-6 text-slate-700">
                <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-teal-50 text-teal-700">
                  <Icon className="h-4 w-4" />
                </span>
                {text}
              </li>
            ))}
          </ul>
        </div>
        <Link
          to="/privacy"
          className="text-xs font-semibold text-teal-700 underline-offset-4 hover:underline"
          data-testid="location-disclosure-privacy-link"
        >
          اقرأ سياسة الخصوصية كاملة
        </Link>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onDecline} data-testid="location-disclosure-decline-btn">
            ليس الآن
          </Button>
          <Button type="button" onClick={onAccept} data-testid="location-disclosure-accept-btn">
            موافق، متابعة
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

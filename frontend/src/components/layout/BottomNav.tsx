import { NavLink } from "react-router-dom";
import { CalendarDays, ClipboardList, Fingerprint, Package, UserRound } from "lucide-react";
import { prefetchRouteData } from "@/lib/prefetch";
import { cn } from "@/lib/utils";

// Employee bottom navigation (RTL): leaves and materials on the right, the raised punch button
// in the middle, and the log/profile links together on the left. Messages live in the header.
export default function BottomNav() {
  const warm = (path: string) => () => prefetchRouteData(path, "employee");

  return (
    <nav
      className="fixed inset-x-0 bottom-0 z-50 transform-gpu border-t border-slate-200 bg-white/95 pb-[env(safe-area-inset-bottom)] shadow-[0_-4px_16px_-6px_rgba(15,23,42,0.18)] backdrop-blur-sm"
      data-testid="portal-bottom-nav"
    >
      <div className="mx-auto grid max-w-md grid-cols-3 items-end px-5 pt-2 pb-2.5">
        {/* right: leaves and expiry dates */}
        <div className="grid grid-cols-2 items-end gap-0.5">
          <NavLink
            to="/me/leaves"
            data-testid="bottom-nav-leaves"
            onPointerEnter={warm("/me/leaves")}
            onTouchStart={warm("/me/leaves")}
            onFocus={warm("/me/leaves")}
            className={({ isActive }) =>
              cn(
                "flex flex-col items-center gap-1 rounded-xl py-1.5 text-[11px] font-semibold transition-[color,transform] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.94]",
                isActive ? "text-teal-700" : "text-slate-400 hover:text-slate-600",
              )
            }
          >
            {({ isActive }) => (
              <>
                <CalendarDays className={cn("h-5 w-5 transition-transform duration-200", isActive && "scale-110")} />
                طلباتي
              </>
            )}
          </NavLink>
          <NavLink
            to="/me/products"
            data-testid="bottom-nav-products"
            onPointerEnter={warm("/me/products")}
            onTouchStart={warm("/me/products")}
            onFocus={warm("/me/products")}
            className={({ isActive }) =>
              cn(
                "flex flex-col items-center gap-1 rounded-xl py-1.5 text-[10px] font-semibold transition-[color,transform] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.94]",
                isActive ? "text-teal-700" : "text-slate-400 hover:text-slate-600",
              )
            }
          >
            {({ isActive }) => (
              <>
                <Package className={cn("h-5 w-5 transition-transform duration-200", isActive && "scale-110")} />
                المواد
              </>
            )}
          </NavLink>
        </div>

        {/* center: the punch screen — raised fingerprint */}
        <NavLink
          to="/me"
          end
          data-testid="bottom-nav-punch"
          onPointerEnter={warm("/me")}
          onTouchStart={warm("/me")}
          onFocus={warm("/me")}
          className="flex flex-col items-center transition-transform duration-150 active:scale-[0.94]"
        >
          {({ isActive }) => (
            <>
              <span
                className={cn(
                  "-mt-7 flex h-16 w-16 transform-gpu items-center justify-center rounded-full border-4 border-background shadow-lg transition-[transform,background-color,box-shadow] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
                  isActive
                    ? "scale-105 bg-gradient-to-br from-teal-500 to-teal-700 text-white"
                    : "bg-slate-100 text-slate-400 hover:bg-slate-200",
                )}
              >
                <Fingerprint className="h-8 w-8" strokeWidth={1.75} />
              </span>
              <span
                className={cn(
                  "mt-1 text-[11px] font-bold transition-colors duration-150",
                  isActive ? "text-teal-700" : "text-slate-400",
                )}
              >
                البصمة
              </span>
            </>
          )}
        </NavLink>

        {/* left: personal log next to profile */}
        <div className="grid grid-cols-2 items-end gap-1">
          <NavLink
            to="/me/log"
            data-testid="bottom-nav-log"
            onPointerEnter={warm("/me/log")}
            onTouchStart={warm("/me/log")}
            onFocus={warm("/me/log")}
            className={({ isActive }) =>
              cn(
                "flex flex-col items-center gap-1 rounded-xl py-1.5 text-[11px] font-semibold transition-[color,transform] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.94]",
                isActive ? "text-teal-700" : "text-slate-400 hover:text-slate-600",
              )
            }
          >
            {({ isActive }) => (
              <>
                <ClipboardList className={cn("h-5 w-5 transition-transform duration-200", isActive && "scale-110")} />
                سجلي
              </>
            )}
          </NavLink>
          <NavLink
            to="/me/profile"
            data-testid="bottom-nav-profile"
            onPointerEnter={warm("/me/profile")}
            onTouchStart={warm("/me/profile")}
            onFocus={warm("/me/profile")}
            className={({ isActive }) =>
              cn(
                "flex flex-col items-center gap-1 rounded-xl py-1.5 text-[11px] font-semibold transition-[color,transform] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.94]",
                isActive ? "text-teal-700" : "text-slate-400 hover:text-slate-600",
              )
            }
          >
            {({ isActive }) => (
              <>
                <UserRound className={cn("h-5 w-5 transition-transform duration-200", isActive && "scale-110")} />
                ملفي
              </>
            )}
          </NavLink>
        </div>
      </div>
    </nav>
  );
}

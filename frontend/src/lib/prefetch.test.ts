import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "./queryClient";
import { prefetchRouteData, resetPrefetchCooldowns } from "./prefetch";

describe("queryClient & route prefetch smoothness", () => {
  beforeEach(() => {
    resetPrefetchCooldowns();
    queryClient.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("configures smart staleTime, gcTime, and keeps previous placeholder data", () => {
    const defaults = queryClient.getDefaultOptions().queries;
    expect(defaults?.staleTime).toBeGreaterThanOrEqual(20_000);
    expect(defaults?.gcTime).toBeGreaterThanOrEqual(5 * 60_000);
    expect(defaults?.refetchOnWindowFocus).toBe(false);
    const placeholderFn = defaults?.placeholderData as ((prev: unknown) => unknown) | undefined;
    expect(typeof placeholderFn).toBe("function");
    expect(placeholderFn?.([{ id: "1" }])).toEqual([{ id: "1" }]);
  });

  it("prefetches employee leave & deduction data with cooldown deduplication", () => {
    const spy = vi.spyOn(queryClient, "prefetchQuery").mockResolvedValue(undefined);

    prefetchRouteData("/me/leaves", "employee");
    expect(spy).toHaveBeenCalledTimes(3);
    expect(spy.mock.calls.map((c) => c[0].queryKey)).toEqual([
      ["me", "leaves"],
      ["me", "leave-balance"],
      ["me", "salary-deductions"],
    ]);

    // Immediate repeated hover/touch should be deduplicated by cooldown.
    prefetchRouteData("/me/leaves", "employee");
    expect(spy).toHaveBeenCalledTimes(3);

    resetPrefetchCooldowns();
    prefetchRouteData("/me/leaves", "employee");
    expect(spy).toHaveBeenCalledTimes(6);
  });

  it("prefetches manager payroll & dashboard routes only for manager role", () => {
    const spy = vi.spyOn(queryClient, "prefetchQuery").mockResolvedValue(undefined);

    prefetchRouteData("/payroll", null);
    expect(spy).not.toHaveBeenCalled();

    prefetchRouteData("/payroll", "manager");
    expect(spy).toHaveBeenCalledTimes(3);
    expect(spy.mock.calls[0]?.[0].queryKey?.[0]).toBe("payroll");
    expect(spy.mock.calls[1]?.[0].queryKey).toEqual(["payroll", "due-overview"]);
    expect(spy.mock.calls[2]?.[0].queryKey).toEqual(["employees"]);
  });
});

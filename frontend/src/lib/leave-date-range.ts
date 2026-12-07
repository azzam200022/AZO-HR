export type LeaveDuration = "single" | "range";
export type LeaveConsumptionState = "consumed" | "active" | "upcoming";

export function leaveRequestDates(
  duration: LeaveDuration,
  singleDate: string,
  startDate: string,
  endDate: string,
): { start_date: string; end_date: string } {
  return duration === "single"
    ? { start_date: singleDate, end_date: singleDate }
    : { start_date: startDate, end_date: endDate };
}

export function leaveDayCount(startDate: string, endDate: string): number {
  return Math.max(1, Math.round((Date.parse(endDate) - Date.parse(startDate)) / 86_400_000) + 1);
}

export function leaveConsumptionState(
  startDate: string,
  endDate: string,
  today: string,
): LeaveConsumptionState {
  if (endDate <= today) return "consumed";
  if (startDate <= today) return "active";
  return "upcoming";
}

export function consumedLeaveDays(startDate: string, endDate: string, today: string): number {
  if (startDate > today) return 0;
  if (endDate <= today) return leaveDayCount(startDate, endDate);
  return Math.max(1, Math.round((Date.parse(today) - Date.parse(startDate)) / 86_400_000) + 1);
}

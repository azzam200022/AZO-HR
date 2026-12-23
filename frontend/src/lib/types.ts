// Hand-written mirrors of the Pydantic models in backend/models/hr.py — nothing infers
// across the HTTP boundary, so when a model changes there, change it here in the same edit.
export type EmployeeStatus = "active" | "inactive";
export type LeaveStatus = "pending" | "approved" | "rejected";
export type LeaveType = "annual" | "sick" | "unpaid";
export type AttendanceStatus = "present" | "absent" | "leave" | "holiday";
export type PayrollStatus = "draft" | "pending_receipt" | "paid";

export interface Employee {
  id: string;
  name: string;
  job_title: string;
  email: string;
  phone: string;
  has_photo?: boolean;
  has_password?: boolean;
  has_face_descriptor?: boolean;
  face_enrolled_at?: string | null;
  base_salary: number;
  allowances: number;
  hire_date: string;
  status: EmployeeStatus;
  location_id: string; // "" = no geofence restriction
  shift_start: string; // HH:MM — this employee's own working hours
  shift_end: string; // HH:MM — may wrap past midnight (16:00 → 00:00)
  work_days: number[]; // Python weekdays: Monday=0 through Sunday=6
  grace_minutes: number; // late grace window
  monthly_leave_quota: number; // leaves allowed per hire-date cycle
  payroll_cycle_start: string; // custom cycle anchor; "" = use hire_date
  overtime_enabled?: boolean;
  overtime_min_minutes?: number;
  allow_multi_device?: boolean;
  access_code: string; // login code issued by the manager
  can_login: boolean;
  created_at: string;
}

export interface LeaveBalance {
  cycle_start: string;
  cycle_end: string;
  quota: number;
  used: number;
  remaining: number;
}

export interface MonthlyAttendanceReport {
  month: string;
  cycle_start: string;
  cycle_end: string;
  days_present: number;
  days_absent: number;
  days_complete: number;
  total_minutes: number;
  avg_check_in: string;
  late_days: number;
  total_late_minutes: number;
  total_away_minutes: number;
  on_time_days: number;
  shift_start: string;
  shift_end: string;
  grace_minutes: number;
  records: AttendanceRecord[];
}

export interface EmployeeReport {
  employee: Employee;
  location_name: string;
  attendance: MonthlyAttendanceReport;
  leaves: LeaveRequest[];
  balance: LeaveBalance;
}

export interface SessionInfo {
  authenticated: boolean;
  role: "manager" | "employee" | null;
  email: string;
  name: string;
  employee_id: string;
  is_super_admin: boolean;
  account_deletion_cancelled?: boolean;
}

export interface ManagerAccount {
  id: string;
  email: string;
  name: string;
  phone: string;
  organization: string;
  is_active: boolean;
  status: "active" | "scheduled" | "expired" | "disabled";
  valid_from: string | null;
  valid_until: string | null;
  employee_count: number;
  created_at: string;
}

export interface AwayInterval {
  left_at: string;
  counting_started_at: string | null;
  left_lat: number | null;
  left_lng: number | null;
  left_distance_m: number | null;
  left_accuracy_m: number | null;
  returned_at: string;
  return_lat: number | null;
  return_lng: number | null;
  return_distance_m: number | null;
  return_accuracy_m: number | null;
  closed_at: string;
  ended_by: "return" | "shift_end" | "check_out" | "";
  minutes: number;
}

export interface AccessCodeResult {
  employee_id: string;
  access_code: string;
}

export interface LogoutResult {
  ok: boolean;
}

export interface SelfPasswordResult {
  ok: boolean;
  has_password: boolean;
}

export interface WorkLocation {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  radius_m: number;
  created_at: string;
}

export interface TrackingConsent {
  enabled: boolean;
}

export interface FaceDescriptorView {
  has_face_descriptor: boolean;
  descriptor: number[] | null;
  face_enrolled_at: string | null;
}

export interface AttendanceRecord {
  id: string;
  employee_id: string;
  date: string; // YYYY-MM-DD
  status: AttendanceStatus;
  is_synthetic: boolean;
  is_archived: boolean;
  check_in: string; // HH:MM — "" when unknown
  check_in_at: string | null; // precise UTC instant for live elapsed time
  check_out: string; // HH:MM
  check_out_at: string | null; // precise local-zone instant for offline event replay
  location_id: string; // "" when punch had no geofence
  distance_m: number | null;
  late_minutes: number; // minutes late against the employee's shift start
  away_minutes: number; // minutes spent outside the work location during the shift
  outside_since: string; // HH:MM while currently away, "" when inside
  outside_since_at: string; // exact instant of the current departure
  away_started_at: string | null; // exact instant when the one-minute grace ends
  away_intervals: AwayInterval[];
  last_seen: string; // HH:MM of the last location heartbeat
  created_at: string;
}

export interface PresenceStatus {
  inside: boolean;
  location_confident: boolean;
  state_pending: boolean;
  distance_m: number | null;
  away_minutes: number;
  late_minutes: number;
  total_late_minutes: number;
  tracking: boolean;
  checked_out: boolean;
  outside_since_at: string;
  away_started_at: string;
  away_intervals: AwayInterval[];
}

export interface LeaveRequest {
  id: string;
  employee_id: string;
  leave_type: LeaveType;
  start_date: string;
  end_date: string;
  reason: string;
  status: LeaveStatus;
  manager_note: string;
  created_at: string;
}

export interface LeaveWithEmployee extends LeaveRequest {
  employee_name: string;
}

export type ProductExpiryStatus = "far" | "near" | "expired";

export interface ProductExpiryBatch {
  id: string;
  expiry_date: string;
  days_remaining: number;
  status: ProductExpiryStatus;
  handled: boolean;
  handled_at: string | null;
}

export interface EmployeeProduct {
  id: string;
  name: string;
  barcode: string | null;
  expiry_dates: ProductExpiryBatch[];
  custom_reminder_days: number | null;
  has_photo: boolean;
  created_at: string;
}

export interface EmployeeProductUpdate {
  name?: string;
  barcode?: string | null;
  add_expiry_date?: string;
  custom_reminder_days?: number | null;
  photo_data?: string | null;
}

export type PayrollDueStatus =
  | "overdue"
  | "due_today"
  | "due_tomorrow"
  | "upcoming"
  | "pending_receipt"
  | "paid";

export interface PayrollItem {
  id: string;
  employee_id: string;
  month: string; // YYYY-MM the cycle starts in
  base_salary: number;
  allowances: number;
  deductions: number; // manual deductions
  late_minutes: number;
  away_minutes: number;
  late_deduction: number; // auto deduction for lateness + time away
  absence_days: number;
  absence_deduction: number; // one base-salary day per absent workday
  bonus_total: number; // manual bonuses inside the cycle
  overtime_minutes?: number; // extra post-shift minutes eligible for bonus
  overtime_bonus?: number; // bonus for overtime at regular hourly rate
  adjustment_deductions: number; // manual deductions inside the cycle
  cycle_start: string;
  cycle_end: string;
  archived_days: number; // attendance days archived when paid
  net: number;
  status: PayrollStatus;
  payment_approved_at?: string | null;
  paid_at?: string | null;
  received_at?: string | null;
  created_at: string;
  due_status?: PayrollDueStatus;
  overdue_days?: number;
  due_date?: string;
  due_cycle_start?: string;
  due_cycle_end?: string;
}

export interface EmployeePayrollDueSummary {
  employee_id: string;
  employee_name: string;
  job_title: string;
  has_photo: boolean;
  due_status: PayrollDueStatus;
  overdue_days: number;
  due_date: string;
  cycle_start: string;
  cycle_end: string;
  cycle_status: EmployeePayrollCycleStatus;
}

export interface EmployeeCycleSummary {
  cycle_start: string;
  cycle_end: string;
  label: string;
  is_current: boolean;
}

export type EmployeePayrollCycleStatus = "unpaid" | "draft" | "pending_receipt" | "paid";

export interface EmployeePayrollCycle {
  employee_id: string;
  cycle_start: string;
  cycle_end: string;
  label: string;
  is_current: boolean;
  status: EmployeePayrollCycleStatus;
  payroll_id: string | null;
  base_salary: number;
  allowances: number;
  deductions: number;
  late_minutes: number;
  away_minutes: number;
  late_deduction: number;
  absence_days: number;
  absence_deduction: number;
  bonus_total: number;
  overtime_minutes?: number;
  overtime_bonus?: number;
  adjustment_deductions: number;
  archived_days: number;
  net: number;
  payment_approved_at?: string | null;
  paid_at?: string | null;
  received_at?: string | null;
}

export interface Adjustment {
  id: string;
  employee_id: string;
  employee_name: string;
  kind: "bonus" | "deduction";
  amount: number;
  reason: string;
  date: string;
  cycle_start: string;
  cycle_end: string;
  settled: boolean;
  created_at: string;
}

export interface AppNotification {
  id: string;
  kind: "late" | "left_site" | "returned_site" | "message" | "bonus" | "deduction" | "attendance" | "payroll" | "leave_request" | "leave_status" | "deduction_request" | "deduction_status" | "shift_reminder" | "product_expiry" | "device_change" | "account_deletion";
  audience: "manager" | "employee";
  employee_id: string;
  employee_name: string;
  date: string;
  at_time: string;
  minutes: number;
  message: string;
  device_request_id?: string;
  read: boolean;
  created_at: string;
}

export interface DeviceChangeRequest {
  id: string;
  employee_id: string;
  employee_name: string;
  device_hint: string;
  created_at: string;
}

export interface MessageAttachment {
  kind: "image" | "audio";
  mime_type: string;
  size_bytes: number;
}

export interface MessageAttachmentUpload {
  kind: "image";
  mime_type: string;
  data_url: string;
}

export interface Message {
  id: string;
  thread: "direct" | "group";
  employee_id: string;
  sender: "manager" | "employee";
  sender_name: string;
  body: string;
  attachment: MessageAttachment | null;
  read_by_manager: boolean;
  read_by_employee: boolean;
  created_at: string;
}

export interface MessageThread {
  thread: "direct" | "group";
  employee_id: string;
  name: string;
  job_title: string;
  has_photo: boolean;
  messages: number;
  unread: number;
  last_body: string;
  last_at: string;
}

export interface BroadcastResult {
  sent: number;
}

export interface MarkAllResult {
  updated: number;
}

export interface NotificationSummary {
  unread: number;
  total: number;
}

export interface DisciplineRow {
  employee_id: string;
  name: string;
  job_title: string;
  shift_start: string;
  shift_end: string;
  cycle_start: string;
  cycle_end: string;
  days_present: number;
  absent_days: number;
  late_days: number;
  on_time_days: number;
  late_minutes: number;
  away_minutes: number;
  total_late_minutes: number;
  avg_late_minutes: number;
  deduction: number;
  absence_deduction: number;
  score: number;
  rank: number;
}

export interface DisciplineReport {
  month: string;
  rows: DisciplineRow[];
  employees: number;
  total_absent_days?: number;
  total_late_minutes: number;
  total_deduction: number;
  total_absence_deduction?: number;
}

export interface TrendPoint {
  date: string;
  present: number;
}

export interface AbsentEmployeeSummary {
  employee_id: string;
  name: string;
  job_title: string;
  absent_days: number;
  absence_deduction: number;
}

export interface DashboardStats {
  total_employees: number;
  active_employees: number;
  present_today: number;
  absent_today: number;
  absent_days_month: number;
  absent_employees_month: number;
  absence_deduction_month: number;
  pending_leaves: number;
  pending_deductions?: number;
  payroll_month: string;
  payroll_total: number;
  attendance_trend: TrendPoint[];
  leave_breakdown: Record<LeaveStatus, number>;
  recent_leaves: LeaveWithEmployee[];
  top_absent_employees: AbsentEmployeeSummary[];
}

export interface GenerateResult {
  month: string;
  created: number;
  updated: number;
}

export interface DeleteResult {
  id: string;
  deleted: boolean;
}

export interface TodayResponse {
  today: string;
  now_hhmm: string;
  now_utc: string;
}

// Arabic label maps
export const ATTENDANCE_STATUS_LABELS: Record<AttendanceStatus, string> = {
  present: "حضور",
  absent: "غياب",
  leave: "إجازة",
  holiday: "عطلة",
};

export const LEAVE_TYPE_LABELS: Record<LeaveType, string> = {
  annual: "سنوية",
  sick: "مرضية",
  unpaid: "بدون راتب",
};

export const LEAVE_STATUS_LABELS: Record<LeaveStatus, string> = {
  pending: "معلّق",
  approved: "مقبولة",
  rejected: "مرفوضة",
};

export const PAYROLL_STATUS_LABELS: Record<PayrollStatus, string> = {
  draft: "مسوّدة",
  pending_receipt: "بانتظار الاستلام",
  paid: "تم الدفع",
};

export const EMPLOYEE_PAYROLL_STATUS_LABELS: Record<PayrollStatus, string> = {
  draft: "قيد المراجعة",
  pending_receipt: "بانتظار تأكيد الاستلام",
  paid: "تم استلام راتب الدفعة",
};

export const EMPLOYEE_STATUS_LABELS: Record<EmployeeStatus, string> = {
  active: "نشِط",
  inactive: "موقوف",
};
export type SalaryDeductionStatus = "pending" | "approved" | "rejected";

export interface SalaryDeductionRequest {
  id: string;
  employee_id: string;
  employee_name: string;
  amount: number;
  reason: string;
  date: string;
  cycle_start: string;
  cycle_end: string;
  status: SalaryDeductionStatus;
  manager_note: string;
  adjustment_id: string;
  available_net?: number | null;
  created_at: string;
  reviewed_at?: string | null;
}

export interface SalaryDeductionSummary {
  cycle_start: string;
  cycle_end: string;
  cycle_status: EmployeePayrollCycleStatus;
  can_request: boolean;
  blocked_reason: string;
  completed_days: number;
  earned_salary: number;
  base_salary: number;
  allowances: number;
  bonus_total: number;
  overtime_bonus?: number;
  late_deduction: number;
  absence_deduction: number;
  manual_deductions: number;
  adjustment_deductions: number;
  pending_requests_total: number;
  current_net: number;
  available_net: number;
}

export interface MySalaryDeductionsResponse {
  summary: SalaryDeductionSummary;
  requests: SalaryDeductionRequest[];
}

export const DEDUCTION_STATUS_LABELS: Record<SalaryDeductionStatus, string> = {
  pending: "قيد المراجعة",
  approved: "مقبول",
  rejected: "مرفوض",
};

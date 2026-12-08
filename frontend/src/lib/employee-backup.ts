import { apiGetBytes } from "@/lib/api";
import { saveFileBytes } from "@/lib/file-download";
import { todayStr } from "@/lib/format";

export type BackupFormat = "xlsx" | "csv" | "json";

export type EmployeeBackupScope =
  | "workspace"
  | "all-organizations"
  | { managerId: string; organizationLabel?: string };

const MIME_BY_FORMAT: Record<BackupFormat, string> = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  csv: "text/csv; charset=utf-8",
  json: "application/json; charset=utf-8",
};

export function backupEndpointPath(
  scope: EmployeeBackupScope = "workspace",
  format: BackupFormat = "xlsx",
): string {
  const query = `?format=${encodeURIComponent(format)}`;
  if (scope === "workspace") {
    return `/employees/backup${query}`;
  }
  if (scope === "all-organizations") {
    return `/admin/managers/employees-backup${query}`;
  }
  return `/admin/managers/${encodeURIComponent(scope.managerId)}/employees-backup${query}`;
}

export function defaultBackupFilename(
  scope: EmployeeBackupScope = "workspace",
  format: BackupFormat = "xlsx",
  dateStr = todayStr(),
): string {
  if (scope === "all-organizations") {
    return `نسخة-احتياطية-شاملة-للموظفين-${dateStr}.${format}`;
  }
  if (typeof scope === "object") {
    const cleanOrg = (scope.organizationLabel ?? "").trim().replace(/[/\\:*?"<>|]+/g, "-");
    if (cleanOrg) {
      return `نسخة-احتياطية-${cleanOrg}-${dateStr}.${format}`;
    }
    return `نسخة-احتياطية-المؤسسة-${dateStr}.${format}`;
  }
  return `نسخة-احتياطية-الموظفين-${dateStr}.${format}`;
}

export async function exportEmployeesBackup({
  scope = "workspace",
  format = "xlsx",
}: {
  scope?: EmployeeBackupScope;
  format?: BackupFormat;
} = {}): Promise<{ filename: string; outcome: "downloaded" | "shared" | "cancelled" }> {
  const path = backupEndpointPath(scope, format);
  const { bytes, filename, contentType } = await apiGetBytes(path);
  const resolvedFilename = filename || defaultBackupFilename(scope, format);
  const resolvedMime = contentType || MIME_BY_FORMAT[format];
  const title = "نسخة احتياطية لبيانات الموظفين — AZO HR";
  const outcome = await saveFileBytes(bytes, resolvedFilename, resolvedMime, title);
  return { filename: resolvedFilename, outcome };
}

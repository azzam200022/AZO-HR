import { describe, expect, it } from "vitest";

import { backupEndpointPath, defaultBackupFilename } from "@/lib/employee-backup";
import { parseContentDispositionFilename } from "@/lib/file-download";

describe("employee-backup", () => {
  it("builds correct endpoints for workspace manager and primary super-admin scopes", () => {
    expect(backupEndpointPath("workspace", "xlsx")).toBe("/employees/backup?format=xlsx");
    expect(backupEndpointPath("workspace", "csv")).toBe("/employees/backup?format=csv");
    expect(backupEndpointPath("all-organizations", "xlsx")).toBe(
      "/admin/managers/employees-backup?format=xlsx",
    );
    expect(
      backupEndpointPath({ managerId: "mgr-123", organizationLabel: "شركة النور" }, "xlsx"),
    ).toBe("/admin/managers/mgr-123/employees-backup?format=xlsx");
  });

  it("parses UTF-8 and ASCII Content-Disposition filenames cleanly", () => {
    expect(
      parseContentDispositionFilename(
        "attachment; filename=\"azo-employees-backup-2026-12-08.xlsx\"; filename*=UTF-8''%D9%86%D8%B3%D8%AE%D8%A9-%D8%A7%D8%AD%D8%AA%D9%8A%D8%A7%D8%B7%D9%8A%D8%A9-%D8%A7%D9%84%D9%85%D9%88%D8%B8%D9%81%D9%8A%D9%86-2026-12-08.xlsx",
      ),
    ).toBe("نسخة-احتياطية-الموظفين-2026-12-08.xlsx");
    expect(
      parseContentDispositionFilename('attachment; filename="azo-employees-backup.xlsx"'),
    ).toBe("azo-employees-backup.xlsx");
    expect(parseContentDispositionFilename(null)).toBeNull();
  });

  it("generates clear Arabic default backup filenames", () => {
    expect(defaultBackupFilename("workspace", "xlsx", "2026-12-08")).toBe(
      "نسخة-احتياطية-الموظفين-2026-12-08.xlsx",
    );
    expect(defaultBackupFilename("all-organizations", "xlsx", "2026-12-08")).toBe(
      "نسخة-احتياطية-شاملة-للموظفين-2026-12-08.xlsx",
    );
    expect(
      defaultBackupFilename({ managerId: "mgr-1", organizationLabel: "فرع / بغداد" }, "xlsx", "2026-12-08"),
    ).toBe("نسخة-احتياطية-فرع - بغداد-2026-12-08.xlsx");
  });
});

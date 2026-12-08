import { Capacitor } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { jsPDF } from "jspdf";

import { apiGet } from "@/lib/api";
import { formatNumber } from "@/lib/format";
import {
  buildPayrollPdfDocument,
  type PayrollPdfCycleSummary,
  type PayrollPdfDocument,
} from "@/lib/payroll-pdf-model";
import type {
  Adjustment,
  AttendanceStatus,
  EmployeePayrollCycle,
  EmployeePayrollCycleStatus,
  EmployeeReport,
} from "@/lib/types";

const PAGE_W = 1588; // A4 @ 192 DPI (210mm)
const PAGE_H = 2246; // A4 @ 192 DPI (297mm)
const MARGIN_X = 76;
const MARGIN_TOP = 72;
const MARGIN_BOTTOM = 76;
const FOOTER_H = 56;
const MAX_Y = PAGE_H - MARGIN_BOTTOM - FOOTER_H;
const CONTENT_W = PAGE_W - MARGIN_X * 2;
const RIGHT_X = PAGE_W - MARGIN_X;
const LEFT_X = MARGIN_X;
const FONT_FAMILY = "'Cairo Variable', 'Cairo', 'Segoe UI', Tahoma, sans-serif";

const PALETTE = {
  teal900: "#134e4a",
  teal700: "#0f766e",
  teal600: "#0d9488",
  teal100: "#ccfbf1",
  teal50: "#f0fdfa",
  slate900: "#0f172a",
  slate700: "#334155",
  slate600: "#475569",
  slate500: "#64748b",
  slate400: "#94a3b8",
  slate200: "#e2e8f0",
  slate100: "#f1f5f9",
  slate50: "#f8fafc",
  white: "#ffffff",
  emerald700: "#047857",
  emerald50: "#ecfdf5",
  rose700: "#be123c",
  rose50: "#fff1f2",
  amber800: "#92400e",
  amber50: "#fffbeb",
  indigo700: "#4338ca",
  indigo50: "#eef2ff",
  sky700: "#0369a1",
  sky50: "#f0f9ff",
};

const CYCLE_BADGE_STYLE: Record<EmployeePayrollCycleStatus, { bg: string; fg: string }> = {
  paid: { bg: PALETTE.emerald50, fg: PALETTE.emerald700 },
  pending_receipt: { bg: PALETTE.indigo50, fg: PALETTE.indigo700 },
  draft: { bg: PALETTE.amber50, fg: PALETTE.amber800 },
  unpaid: { bg: PALETTE.slate100, fg: PALETTE.slate600 },
};

const ATTENDANCE_BADGE_STYLE: Record<AttendanceStatus, { bg: string; fg: string }> = {
  present: { bg: PALETTE.emerald50, fg: PALETTE.emerald700 },
  absent: { bg: PALETTE.rose50, fg: PALETTE.rose700 },
  leave: { bg: PALETTE.sky50, fg: PALETTE.sky700 },
  holiday: { bg: PALETTE.slate100, fg: PALETTE.slate600 },
};

function makeFont(weight: 400 | 600 | 700, sizePx: number): string {
  return `${weight} ${sizePx}px ${FONT_FAMILY}`;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fill?: string,
  stroke?: string,
  lineWidth = 1.5,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  if (stroke) {
    ctx.lineWidth = lineWidth;
    ctx.strokeStyle = stroke;
    ctx.stroke();
  }
  ctx.restore();
}

function drawText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  options: {
    font: string;
    color?: string;
    align?: CanvasTextAlign;
    dir?: CanvasDirection;
    baseline?: CanvasTextBaseline;
    maxWidth?: number;
  },
): void {
  ctx.save();
  ctx.font = options.font;
  ctx.fillStyle = options.color ?? PALETTE.slate900;
  ctx.direction = options.dir ?? "rtl";
  ctx.textAlign = options.align ?? "right";
  ctx.textBaseline = options.baseline ?? "middle";
  if (options.maxWidth !== undefined) {
    ctx.fillText(text, x, y, options.maxWidth);
  } else {
    ctx.fillText(text, x, y);
  }
  ctx.restore();
}

function wrapLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  font: string,
  maxWidth: number,
): string[] {
  const trimmed = text.trim();
  if (!trimmed) return ["—"];
  ctx.save();
  ctx.font = font;
  const words = trimmed.split(/\s+/);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      if (ctx.measureText(word).width <= maxWidth) {
        current = word;
      } else {
        // Hard-break a single long token
        let slice = "";
        for (const ch of word) {
          if (ctx.measureText(slice + ch).width > maxWidth && slice) {
            lines.push(slice);
            slice = ch;
          } else {
            slice += ch;
          }
        }
        current = slice;
      }
    }
  }
  if (current) lines.push(current);
  ctx.restore();
  return lines.length > 0 ? lines : ["—"];
}

function createPageCanvas(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement("canvas");
  canvas.width = PAGE_W;
  canvas.height = PAGE_H;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("تعذر تهيئة محرك رسم التقرير (Canvas 2D).");
  }
  ctx.fillStyle = PALETTE.white;
  ctx.fillRect(0, 0, PAGE_W, PAGE_H);
  return { canvas, ctx };
}

interface PageCursor {
  pages: HTMLCanvasElement[];
  ctx: CanvasRenderingContext2D;
  y: number;
}

function startNewPage(cursor: PageCursor, docModel: PayrollPdfDocument): void {
  const { canvas, ctx } = createPageCanvas();
  cursor.pages.push(canvas);
  cursor.ctx = ctx;

  // Compact continuation header
  drawRoundedRect(ctx, MARGIN_X, MARGIN_TOP, CONTENT_W, 64, 14, PALETTE.slate50, PALETTE.slate200);
  drawText(ctx, `تابع: ${docModel.title}`, RIGHT_X - 24, MARGIN_TOP + 32, {
    font: makeFont(700, 24),
    color: PALETTE.slate900,
    align: "right",
    maxWidth: 760,
  });
  drawText(ctx, docModel.cyclePeriodText, LEFT_X + 24, MARGIN_TOP + 32, {
    font: makeFont(600, 22),
    color: PALETTE.teal700,
    align: "left",
    dir: "ltr",
  });
  cursor.y = MARGIN_TOP + 88;
}

function ensureSpace(cursor: PageCursor, neededHeight: number, docModel: PayrollPdfDocument): boolean {
  if (cursor.y + neededHeight <= MAX_Y) return false;
  startNewPage(cursor, docModel);
  return true;
}

function drawSectionHeading(cursor: PageCursor, title: string, badge?: string): void {
  const { ctx, y } = cursor;
  ctx.save();
  ctx.fillStyle = PALETTE.teal700;
  ctx.fillRect(RIGHT_X - 8, y + 6, 8, 28);
  ctx.restore();
  drawText(ctx, title, RIGHT_X - 22, y + 21, {
    font: makeFont(700, 27),
    color: PALETTE.slate900,
    align: "right",
  });
  if (badge) {
    drawText(ctx, badge, LEFT_X, y + 21, {
      font: makeFont(600, 21),
      color: PALETTE.slate500,
      align: "left",
    });
  }
  cursor.y += 48;
}

function drawPill(
  ctx: CanvasRenderingContext2D,
  label: string,
  centerX: number,
  centerY: number,
  w: number,
  h: number,
  bg: string,
  fg: string,
  fontSize = 19,
): void {
  drawRoundedRect(ctx, centerX - w / 2, centerY - h / 2, w, h, h / 2, bg);
  drawText(ctx, label, centerX, centerY + 1, {
    font: makeFont(700, fontSize),
    color: fg,
    align: "center",
    maxWidth: w - 16,
  });
}

function drawAttendanceTableHeader(cursor: PageCursor): void {
  const { ctx, y } = cursor;
  const h = 50;
  drawRoundedRect(ctx, MARGIN_X, y, CONTENT_W, h, 10, PALETTE.slate100, PALETTE.slate200);
  // Columns from right to left across CONTENT_W (1436px):
  // Day(150) | Date(180) | Status(160) | In(150) | Out(150) | Duration(180) | Late/Away(466)
  const cols = [
    { label: "اليوم", x: RIGHT_X - 75 },
    { label: "التاريخ", x: RIGHT_X - 240 },
    { label: "الحالة", x: RIGHT_X - 410 },
    { label: "الحضور", x: RIGHT_X - 565 },
    { label: "الانصراف", x: RIGHT_X - 715 },
    { label: "المدة", x: RIGHT_X - 880 },
    { label: "التأخير / خارج الموقع", x: RIGHT_X - 1203 },
  ];
  for (const col of cols) {
    drawText(ctx, col.label, col.x, y + h / 2, {
      font: makeFont(700, 20),
      color: PALETTE.slate700,
      align: "center",
    });
  }
  cursor.y += h + 6;
}

export async function renderPayrollPdfPages(docModel: PayrollPdfDocument): Promise<HTMLCanvasElement[]> {
  if (typeof document !== "undefined" && "fonts" in document) {
    try {
      await document.fonts.ready;
    } catch {
      // Continue with fallback fonts if browser fonts API throws
    }
  }

  const first = createPageCanvas();
  const cursor: PageCursor = {
    pages: [first.canvas],
    ctx: first.ctx,
    y: MARGIN_TOP,
  };

  // 1. Top Header Banner
  {
    const { ctx, y } = cursor;
    const bannerH = 148;
    drawRoundedRect(ctx, MARGIN_X, y, CONTENT_W, bannerH, 20, PALETTE.teal900);
    drawText(ctx, "كشف راتب وتقرير حضور شهري", RIGHT_X - 34, y + 48, {
      font: makeFont(700, 36),
      color: PALETTE.white,
      align: "right",
    });
    drawText(
      ctx,
      `مواردي (AZO HR)  •  تاريخ الإصدار: ${docModel.generatedAtText}`,
      RIGHT_X - 34,
      y + 100,
      {
        font: makeFont(400, 22),
        color: PALETTE.teal100,
        align: "right",
      },
    );

    const statusColors = CYCLE_BADGE_STYLE[docModel.cycleStatus];
    drawPill(ctx, docModel.cycleStatusLabel, LEFT_X + 150, y + 48, 250, 44, statusColors.bg, statusColors.fg, 20);
    drawText(ctx, docModel.cyclePeriodText, LEFT_X + 26, y + 104, {
      font: makeFont(700, 23),
      color: PALETTE.white,
      align: "left",
      dir: "ltr",
    });
    cursor.y += bannerH + 26;
  }

  // 2. Employee Info Card (2 columns x 4 rows)
  {
    const { ctx, y } = cursor;
    const cardH = 224;
    drawRoundedRect(ctx, MARGIN_X, y, CONTENT_W, cardH, 18, PALETTE.slate50, PALETTE.slate200);
    const infoPairs: Array<[string, string, boolean?]> = [
      ["اسم الموظف", docModel.employeeInfo.name],
      ["المسمى الوظيفي", docModel.employeeInfo.jobTitle],
      ["موقع العمل", docModel.employeeInfo.locationName],
      ["ساعات الدوام", docModel.employeeInfo.shiftText],
      ["أيام العمل", docModel.employeeInfo.workDaysText],
      ["تاريخ التعيين", docModel.employeeInfo.hireDateText],
      ["اعتماد الدفع", docModel.employeeInfo.approvedAtText],
      ["تأكيد الاستلام", docModel.employeeInfo.receivedAtText],
    ];
    const colW = CONTENT_W / 2;
    infoPairs.forEach(([label, val, ltr], idx) => {
      const col = idx % 2; // 0 = right column, 1 = left column
      const row = Math.floor(idx / 2);
      const cellRight = RIGHT_X - 28 - col * colW;
      const cellY = y + 34 + row * 50;
      drawText(ctx, `${label}:`, cellRight, cellY, {
        font: makeFont(600, 21),
        color: PALETTE.slate500,
        align: "right",
      });
      drawText(ctx, val, cellRight - 170, cellY, {
        font: makeFont(700, 22),
        color: PALETTE.slate900,
        align: "right",
        dir: ltr ? "ltr" : "rtl",
        maxWidth: colW - 210,
      });
    });
    cursor.y += cardH + 28;
  }

  // 3. Financial Summary Section
  {
    ensureSpace(cursor, 520, docModel);
    drawSectionHeading(cursor, "الملخص المالي وتفاصيل الراتب", docModel.cyclePeriodText);
    const { ctx, y } = cursor;

    const rowH = 48;
    const tableH = 46 + docModel.financialRows.length * rowH + 86;
    drawRoundedRect(ctx, MARGIN_X, y, CONTENT_W, tableH, 16, PALETTE.white, PALETTE.slate200);

    // Table header
    drawRoundedRect(ctx, MARGIN_X, y, CONTENT_W, 46, 16, PALETTE.slate100);
    ctx.fillRect(MARGIN_X, y + 30, CONTENT_W, 16);
    drawText(ctx, "البند المالي", RIGHT_X - 28, y + 23, {
      font: makeFont(700, 21),
      color: PALETTE.slate700,
      align: "right",
    });
    drawText(ctx, "التفاصيل / الملاحظة", RIGHT_X - 380, y + 23, {
      font: makeFont(700, 21),
      color: PALETTE.slate700,
      align: "right",
    });
    drawText(ctx, "المبلغ", LEFT_X + 28, y + 23, {
      font: makeFont(700, 21),
      color: PALETTE.slate700,
      align: "left",
    });

    docModel.financialRows.forEach((row, idx) => {
      const ry = y + 46 + idx * rowH;
      if (idx % 2 === 1) {
        ctx.fillStyle = PALETTE.slate50;
        ctx.fillRect(MARGIN_X + 2, ry, CONTENT_W - 4, rowH);
      }
      ctx.fillStyle = PALETTE.slate200;
      ctx.fillRect(MARGIN_X, ry, CONTENT_W, 1);

      const amountColor =
        row.tone === "positive"
          ? PALETTE.emerald700
          : row.tone === "negative"
            ? PALETTE.rose700
            : PALETTE.slate900;

      drawText(ctx, row.label, RIGHT_X - 28, ry + rowH / 2, {
        font: makeFont(700, 22),
        color: PALETTE.slate900,
        align: "right",
        maxWidth: 330,
      });
      drawText(ctx, row.note, RIGHT_X - 380, ry + rowH / 2, {
        font: makeFont(400, 20),
        color: PALETTE.slate600,
        align: "right",
        maxWidth: 680,
      });
      drawText(ctx, row.amountText, LEFT_X + 28, ry + rowH / 2, {
        font: makeFont(700, 22),
        color: amountColor,
        align: "left",
        maxWidth: 300,
      });
    });

    // Net Salary Summary Strip inside financial card
    const netY = y + 46 + docModel.financialRows.length * rowH;
    drawRoundedRect(ctx, MARGIN_X + 10, netY + 10, CONTENT_W - 20, 66, 12, PALETTE.teal50, PALETTE.teal100);
    drawText(
      ctx,
      `إجمالي المستحقات: ${docModel.grossEarningsText}   •   إجمالي الخصومات: ${docModel.totalDeductionsText}`,
      RIGHT_X - 30,
      netY + 43,
      {
        font: makeFont(600, 20),
        color: PALETTE.teal700,
        align: "right",
        maxWidth: 900,
      },
    );
    drawText(ctx, `الصافي: ${docModel.netSalaryText}`, LEFT_X + 30, netY + 43, {
      font: makeFont(700, 28),
      color: PALETTE.teal900,
      align: "left",
      maxWidth: 460,
    });

    cursor.y += tableH + 28;
  }

  // 4. Itemized Bonuses & Administrative Deductions
  {
    ensureSpace(cursor, 150, docModel);
    drawSectionHeading(
      cursor,
      "تفاصيل الحوافز والخصومات الإدارية",
      `${formatNumber(docModel.adjustments.length)} بند`,
    );

    if (docModel.adjustments.length === 0) {
      const { ctx, y } = cursor;
      drawRoundedRect(ctx, MARGIN_X, y, CONTENT_W, 58, 12, PALETTE.slate50, PALETTE.slate200);
      drawText(ctx, "لا توجد حوافز أو خصومات إدارية مسجّلة في هذه الدورة.", RIGHT_X - 28, y + 29, {
        font: makeFont(400, 21),
        color: PALETTE.slate500,
        align: "right",
      });
      cursor.y += 84;
    } else {
      const drawAdjHeader = () => {
        const { ctx, y } = cursor;
        drawRoundedRect(ctx, MARGIN_X, y, CONTENT_W, 46, 10, PALETTE.slate100, PALETTE.slate200);
        drawText(ctx, "التاريخ", RIGHT_X - 90, y + 23, { font: makeFont(700, 20), color: PALETTE.slate700, align: "center" });
        drawText(ctx, "النوع", RIGHT_X - 240, y + 23, { font: makeFont(700, 20), color: PALETTE.slate700, align: "center" });
        drawText(ctx, "السبب", RIGHT_X - 340, y + 23, { font: makeFont(700, 20), color: PALETTE.slate700, align: "right" });
        drawText(ctx, "الحالة", LEFT_X + 260, y + 23, { font: makeFont(700, 20), color: PALETTE.slate700, align: "center" });
        drawText(ctx, "المبلغ", LEFT_X + 28, y + 23, { font: makeFont(700, 20), color: PALETTE.slate700, align: "left" });
        cursor.y += 52;
      };

      drawAdjHeader();

      docModel.adjustments.forEach((adj, idx) => {
        const reasonFont = makeFont(400, 20);
        const lines = wrapLines(cursor.ctx, adj.reason, reasonFont, 690);
        const rowH = Math.max(48, 22 + lines.length * 28);
        if (ensureSpace(cursor, rowH + 6, docModel)) {
          drawAdjHeader();
        }
        const { ctx, y } = cursor;
        drawRoundedRect(
          ctx,
          MARGIN_X,
          y,
          CONTENT_W,
          rowH,
          8,
          idx % 2 === 1 ? PALETTE.slate50 : PALETTE.white,
          PALETTE.slate200,
          1,
        );
        const midY = y + rowH / 2;
        drawText(ctx, adj.dateText, RIGHT_X - 90, midY, {
          font: makeFont(600, 20),
          color: PALETTE.slate700,
          align: "center",
        });
        const pillBg = adj.kind === "bonus" ? PALETTE.emerald50 : PALETTE.rose50;
        const pillFg = adj.kind === "bonus" ? PALETTE.emerald700 : PALETTE.rose700;
        drawPill(ctx, adj.kindLabel, RIGHT_X - 240, midY, 100, 32, pillBg, pillFg, 18);

        lines.forEach((line, lineIdx) => {
          drawText(ctx, line, RIGHT_X - 340, y + 24 + lineIdx * 28, {
            font: reasonFont,
            color: PALETTE.slate900,
            align: "right",
            maxWidth: 690,
          });
        });

        drawText(ctx, adj.settledLabel, LEFT_X + 260, midY, {
          font: makeFont(600, 19),
          color: PALETTE.slate500,
          align: "center",
        });
        drawText(ctx, adj.amountText, LEFT_X + 28, midY, {
          font: makeFont(700, 21),
          color: pillFg,
          align: "left",
        });
        cursor.y += rowH + 4;
      });
      cursor.y += 22;
    }
  }

  // 5. Attendance & Discipline Summary
  {
    const needed = docModel.attendanceAwayWarning ? 290 : 230;
    ensureSpace(cursor, needed, docModel);
    drawSectionHeading(cursor, "ملخص الحضور والانضباط الشهري");
    const { ctx, y } = cursor;
    const cols = 4;
    const gap = 14;
    const cardW = (CONTENT_W - gap * (cols - 1)) / cols;
    const cardH = 74;

    docModel.attendanceSummary.forEach((stat, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const x = RIGHT_X - (col + 1) * cardW - col * gap;
      const cy = y + row * (cardH + gap);
      drawRoundedRect(ctx, x, cy, cardW, cardH, 12, PALETTE.slate50, PALETTE.slate200);
      drawText(ctx, stat.label, x + cardW - 18, cy + 23, {
        font: makeFont(600, 19),
        color: PALETTE.slate500,
        align: "right",
        maxWidth: cardW - 32,
      });
      drawText(ctx, stat.value, x + cardW - 18, cy + 52, {
        font: makeFont(700, 23),
        color: PALETTE.slate900,
        align: "right",
        maxWidth: cardW - 32,
      });
    });

    cursor.y += 2 * cardH + gap + 12;

    if (docModel.attendanceAwayWarning) {
      drawRoundedRect(cursor.ctx, MARGIN_X, cursor.y, CONTENT_W, 48, 10, PALETTE.amber50, PALETTE.slate200);
      drawText(cursor.ctx, docModel.attendanceAwayWarning, RIGHT_X - 24, cursor.y + 24, {
        font: makeFont(600, 20),
        color: PALETTE.amber800,
        align: "right",
        maxWidth: CONTENT_W - 48,
      });
      cursor.y += 64;
    } else {
      cursor.y += 14;
    }
  }

  // 6. Leaves in cycle (if any)
  if (docModel.leavesInCycle.length > 0) {
    ensureSpace(cursor, 140, docModel);
    drawSectionHeading(
      cursor,
      "الإجازات خلال هذه الدورة",
      `${formatNumber(docModel.leavesInCycle.length)} إجازة`,
    );
    for (const leave of docModel.leavesInCycle) {
      ensureSpace(cursor, 58, docModel);
      const { ctx, y } = cursor;
      drawRoundedRect(ctx, MARGIN_X, y, CONTENT_W, 50, 10, PALETTE.slate50, PALETTE.slate200);
      drawText(ctx, `${leave.leaveTypeLabel} (${leave.statusLabel})`, RIGHT_X - 24, y + 25, {
        font: makeFont(700, 20),
        color: PALETTE.slate900,
        align: "right",
      });
      drawText(ctx, leave.reason, RIGHT_X - 380, y + 25, {
        font: makeFont(400, 19),
        color: PALETTE.slate600,
        align: "right",
        maxWidth: 600,
      });
      drawText(ctx, leave.periodText, LEFT_X + 24, y + 25, {
        font: makeFont(600, 20),
        color: PALETTE.slate700,
        align: "left",
        dir: "ltr",
      });
      cursor.y += 56;
    }
    cursor.y += 16;
  }

  // 7. Full Monthly / Cycle Daily Attendance Table
  {
    ensureSpace(cursor, 180, docModel);
    drawSectionHeading(
      cursor,
      "السجل اليومي الكامل للحضور طول الشهر / الدورة",
      `${formatNumber(docModel.dailyRecords.length)} يوم`,
    );

    if (docModel.dailyRecords.length === 0) {
      drawRoundedRect(cursor.ctx, MARGIN_X, cursor.y, CONTENT_W, 58, 12, PALETTE.slate50, PALETTE.slate200);
      drawText(cursor.ctx, "لا توجد سجلات حضور مسجّلة في هذه الدورة.", RIGHT_X - 28, cursor.y + 29, {
        font: makeFont(400, 21),
        color: PALETTE.slate500,
        align: "right",
      });
      cursor.y += 74;
    } else {
      drawAttendanceTableHeader(cursor);

      docModel.dailyRecords.forEach((rec, idx) => {
        const rowH = rec.awayNote ? 64 : 46;
        if (ensureSpace(cursor, rowH + 4, docModel)) {
          drawAttendanceTableHeader(cursor);
        }
        const { ctx, y } = cursor;
        drawRoundedRect(
          ctx,
          MARGIN_X,
          y,
          CONTENT_W,
          rowH,
          8,
          idx % 2 === 1 ? PALETTE.slate50 : PALETTE.white,
          PALETTE.slate200,
          1,
        );
        const midY = y + rowH / 2;

        drawText(ctx, rec.weekday, RIGHT_X - 75, midY, {
          font: makeFont(600, 19),
          color: PALETTE.slate700,
          align: "center",
          maxWidth: 136,
        });
        drawText(ctx, rec.dateText, RIGHT_X - 240, midY, {
          font: makeFont(700, 19),
          color: PALETTE.slate900,
          align: "center",
          maxWidth: 170,
        });

        const statusStyle = ATTENDANCE_BADGE_STYLE[rec.status];
        drawPill(ctx, rec.statusLabel, RIGHT_X - 410, midY, 114, 30, statusStyle.bg, statusStyle.fg, 17);

        drawText(ctx, rec.checkIn, RIGHT_X - 565, midY, {
          font: makeFont(700, 19),
          color: rec.status === "present" ? PALETTE.emerald700 : PALETTE.slate400,
          align: "center",
        });
        drawText(ctx, rec.checkOut, RIGHT_X - 715, midY, {
          font: makeFont(700, 19),
          color: rec.status === "present" ? PALETTE.slate700 : PALETTE.slate400,
          align: "center",
        });
        drawText(ctx, rec.duration, RIGHT_X - 880, midY, {
          font: makeFont(600, 19),
          color: rec.status === "present" ? PALETTE.teal700 : PALETTE.slate400,
          align: "center",
          maxWidth: 165,
        });

        if (rec.awayNote) {
          drawText(ctx, rec.lateText, RIGHT_X - 1203, y + 21, {
            font: makeFont(700, 19),
            color: rec.hasPenalty ? PALETTE.rose700 : PALETTE.slate400,
            align: "center",
            maxWidth: 440,
          });
          drawText(ctx, rec.awayNote, RIGHT_X - 1203, y + 46, {
            font: makeFont(400, 16),
            color: PALETTE.amber800,
            align: "center",
            maxWidth: 440,
          });
        } else {
          drawText(ctx, rec.lateText, RIGHT_X - 1203, midY, {
            font: makeFont(rec.hasPenalty ? 700 : 400, 19),
            color: rec.hasPenalty ? PALETTE.rose700 : PALETTE.slate400,
            align: "center",
            maxWidth: 440,
          });
        }

        cursor.y += rowH + 3;
      });
    }
  }

  // 8. Stamp Footers on all pages
  const totalPages = cursor.pages.length;
  cursor.pages.forEach((canvas, index) => {
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const lineY = PAGE_H - MARGIN_BOTTOM - 26;
    ctx.fillStyle = PALETTE.slate200;
    ctx.fillRect(MARGIN_X, lineY, CONTENT_W, 1.5);

    const footerY = PAGE_H - MARGIN_BOTTOM + 4;
    drawText(ctx, "مواردي (AZO HR) — وثيقة راتب وحضور رسمية", RIGHT_X, footerY, {
      font: makeFont(600, 18),
      color: PALETTE.slate500,
      align: "right",
    });
    drawText(ctx, docModel.employeeInfo.name, PAGE_W / 2, footerY, {
      font: makeFont(600, 18),
      color: PALETTE.slate500,
      align: "center",
      maxWidth: 420,
    });
    drawText(ctx, `صفحة ${formatNumber(index + 1)} من ${formatNumber(totalPages)}`, LEFT_X, footerY, {
      font: makeFont(600, 18),
      color: PALETTE.slate500,
      align: "left",
    });
  });

  return cursor.pages;
}

export function buildPdfFromCanvases(canvases: HTMLCanvasElement[]): Uint8Array {
  if (canvases.length === 0) {
    throw new Error("لا توجد صفحات لتوليد ملف PDF.");
  }
  const pdf = new jsPDF({
    orientation: "portrait",
    unit: "mm",
    format: "a4",
    compress: true,
  });

  canvases.forEach((canvas, idx) => {
    if (idx > 0) pdf.addPage("a4", "portrait");
    const dataUrl = canvas.toDataURL("image/jpeg", 0.92);
    pdf.addImage(dataUrl, "JPEG", 0, 0, 210, 297, undefined, "FAST");
  });

  return new Uint8Array(pdf.output("arraybuffer"));
}

export async function generatePayrollPdfBytes(docModel: PayrollPdfDocument): Promise<Uint8Array> {
  const canvases = await renderPayrollPdfPages(docModel);
  return buildPdfFromCanvases(canvases);
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function isShareCancelledError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const msg = "message" in error && typeof error.message === "string" ? error.message.toLowerCase() : "";
  return msg.includes("cancel") || msg.includes("abort");
}

export async function savePdfBytes(
  bytes: Uint8Array,
  filename: string,
  title: string,
): Promise<"downloaded" | "shared" | "cancelled"> {
  if (Capacitor.isNativePlatform()) {
    const base64 = uint8ArrayToBase64(bytes);
    const written = await Filesystem.writeFile({
      path: filename,
      data: base64,
      directory: Directory.Cache,
    });
    try {
      await Share.share({
        title,
        text: title,
        url: written.uri,
        dialogTitle: title,
      });
      return "shared";
    } catch (error) {
      if (isShareCancelledError(error)) return "cancelled";
      throw error;
    }
  }

  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  window.setTimeout(() => {
    link.remove();
    URL.revokeObjectURL(url);
  }, 15_000);
  return "downloaded";
}

function cycleSummaryFromReport(report: EmployeeReport): PayrollPdfCycleSummary {
  const baseSalary = report.employee.base_salary ?? 0;
  const allowances = report.employee.allowances ?? 0;
  return {
    cycle_start: report.attendance.cycle_start,
    cycle_end: report.attendance.cycle_end,
    status: "unpaid",
    base_salary: baseSalary,
    allowances,
    deductions: 0,
    bonus_total: 0,
    adjustment_deductions: 0,
    late_minutes: report.attendance.total_late_minutes - report.attendance.total_away_minutes,
    away_minutes: report.attendance.total_away_minutes,
    late_deduction: 0,
    absence_days: report.attendance.days_absent,
    absence_deduction: 0,
    net: baseSalary + allowances,
  };
}

export interface DownloadEmployeePayrollPdfParams {
  employeeId: string;
  cycleStart: string;
  cycleEnd?: string;
  cycleOverride?: PayrollPdfCycleSummary;
}

export async function fetchPayrollPdfDocument({
  employeeId,
  cycleStart,
  cycleEnd,
  cycleOverride,
}: DownloadEmployeePayrollPdfParams): Promise<PayrollPdfDocument> {
  const reportPromise = apiGet<EmployeeReport>(
    `/employees/${encodeURIComponent(employeeId)}/report?cycle_start=${encodeURIComponent(cycleStart)}`,
  );
  const cyclesPromise = cycleOverride
    ? Promise.resolve<EmployeePayrollCycle[] | null>(null)
    : apiGet<EmployeePayrollCycle[]>(`/payroll/cycles/${encodeURIComponent(employeeId)}`);

  const [report, cycles] = await Promise.all([reportPromise, cyclesPromise]);
  const resolvedStart = cycleOverride?.cycle_start || report.attendance.cycle_start || cycleStart;
  const resolvedEnd = cycleOverride?.cycle_end || cycleEnd || report.attendance.cycle_end;

  const adjustments = await apiGet<Adjustment[]>(
    `/adjustments?employee_id=${encodeURIComponent(employeeId)}&cycle_start=${encodeURIComponent(resolvedStart)}&cycle_end=${encodeURIComponent(resolvedEnd)}`,
  );

  const cycleSummary: PayrollPdfCycleSummary =
    cycleOverride ??
    cycles?.find((c) => c.cycle_start === resolvedStart) ??
    cycleSummaryFromReport(report);

  return buildPayrollPdfDocument({
    report,
    cycle: cycleSummary,
    adjustments,
  });
}

export async function downloadEmployeePayrollPdf(
  params: DownloadEmployeePayrollPdfParams,
): Promise<{ filename: string; outcome: "downloaded" | "shared" | "cancelled" }> {
  const docModel = await fetchPayrollPdfDocument(params);
  const bytes = await generatePayrollPdfBytes(docModel);
  const outcome = await savePdfBytes(bytes, docModel.filename, docModel.title);
  return { filename: docModel.filename, outcome };
}

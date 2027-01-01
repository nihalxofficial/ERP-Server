import { gzipSync, gunzipSync } from "node:zlib";
import { getStoreTimeZone } from "../../config/env";
import { decryptSecret, encryptSecret } from "../../utils/crypto";
import { createAppError } from "../../middlewares/errorHandler";
import { prisma } from "../../prisma";
import {
  dateKeyInTimeZone,
  shiftDateKey,
  zonedDateTimeToDate,
} from "../../utils/timezone";
import { invalidateStoreCache } from "../stores/stores.service";
import { normalizeStockBackupTables } from "./backup-normalize";

export type BackupFrequency = "off" | "daily" | "weekly";

export interface BackupSummary {
  id: number;
  fileName: string;
  trigger: string;
  status: string;
  size: number;
  recordCount: number;
  error: string | null;
  createdAt: string;
  hasPayload: boolean;
}

export interface BackupScheduleConfig {
  frequency: BackupFrequency;
  retention: number;
  time: string;
  timeZone: string;
  lastScheduledAt: string | null;
}

export interface BackupSnapshot {
  version: 1;
  exportedAt: string;
  tables: Record<string, Array<Record<string, unknown>>>;
}

const SETTING_KEYS = {
  frequency: "backup.frequency",
  retention: "backup.retention",
  time: "backup.time",
  lastScheduledAt: "backup.lastScheduledAt",
} as const;

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const DEFAULT_BACKUP_TIME = "00:00";

const SERIAL_TABLES = [
  "Store",
  "WooCommerceStore",
  "OrderStatusSnapshot",
  "SteadFastStore",
  "ShopifyStore",
  "Role",
  "RolePermission",
  "Expense",
  "ErpProductMeta",
  "OrderStockLine",
  "Reminder",
  "OrderNote",
  "StockLog",
  "LowStockAlert",
  "OrderAssignment",
  "OrderActivity",
  "CustomerNote",
  "ReceivedLog",
  "Employee",
  "Attendance",
  "EmployeeTask",
  "UserAttendance",
  "Notification",
  "CourierBooking",
  "ActivityLog",
  "PayoutSync",
  "PayoutParcel",
  "UserPermission",
  "UserStore",
  "OrderTimeline",
  "ScanEvent",
  "ScanEventItem",
  "ExpenseCategory",
  "CustomerAssignment",
  "UserNotification",
];

function formatFileName(date = new Date()): string {
  const stamp = date.toISOString().replace(/[:.]/g, "-").slice(0, 19);
  return `erp-backup-${stamp}.json`;
}

async function getBackupSchedule(): Promise<BackupScheduleConfig> {
  const rows = await prisma.setting.findMany({
    where: {
      key: {
        in: [
          SETTING_KEYS.frequency,
          SETTING_KEYS.retention,
          SETTING_KEYS.time,
          SETTING_KEYS.lastScheduledAt,
        ],
      },
    },
  });
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const rawFreq = map.get(SETTING_KEYS.frequency);
  const frequency: BackupFrequency =
    rawFreq === "daily" || rawFreq === "weekly" ? rawFreq : "off";
  const parsedRetention = Number(map.get(SETTING_KEYS.retention));
  const retention =
    Number.isInteger(parsedRetention) &&
    parsedRetention >= 1 &&
    parsedRetention <= 90
      ? parsedRetention
      : 14;
  const rawTime = map.get(SETTING_KEYS.time);
  const time =
    rawTime && TIME_PATTERN.test(rawTime) ? rawTime : DEFAULT_BACKUP_TIME;
  const lastScheduledAt = map.get(SETTING_KEYS.lastScheduledAt) || null;

  return {
    frequency,
    retention,
    time,
    timeZone: getStoreTimeZone(),
    lastScheduledAt,
  };
}

export async function updateBackupSchedule(input: {
  frequency: BackupFrequency;
  retention: number;
  time?: string;
}): Promise<BackupScheduleConfig> {
  const operations = [
    prisma.setting.upsert({
      where: { key: SETTING_KEYS.frequency },
      update: { value: input.frequency },
      create: { key: SETTING_KEYS.frequency, value: input.frequency },
    }),
    prisma.setting.upsert({
      where: { key: SETTING_KEYS.retention },
      update: { value: String(input.retention) },
      create: { key: SETTING_KEYS.retention, value: String(input.retention) },
    }),
  ];

  if (input.time && TIME_PATTERN.test(input.time)) {
    operations.push(
      prisma.setting.upsert({
        where: { key: SETTING_KEYS.time },
        update: { value: input.time },
        create: { key: SETTING_KEYS.time, value: input.time },
      }),
    );
  }

  await prisma.$transaction(operations);

  return getBackupSchedule();
}

function mapBackupRow(row: {
  id: number;
  fileName: string;
  trigger: string;
  status: string;
  size: number | null;
  recordCount: number | null;
  error: string | null;
  createdAt: Date;
  payload?: Uint8Array | null;
}): BackupSummary {
  return {
    id: row.id,
    fileName: row.fileName || `erp-backup-${row.id}.json`,
    trigger: row.trigger || "manual",
    status: row.status,
    size: row.size ?? 0,
    recordCount: row.recordCount ?? 0,
    error: row.error ?? null,
    createdAt: row.createdAt.toISOString(),
    hasPayload: Boolean(row.size && row.size > 0),
  };
}

export async function listBackups(): Promise<{
  backups: BackupSummary[];
  schedule: BackupScheduleConfig;
}> {
  const [rows, schedule] = await Promise.all([
    prisma.backupLog.findMany({
      orderBy: { createdAt: "desc" },
      take: 20,
      select: {
        id: true,
        fileName: true,
        trigger: true,
        status: true,
        size: true,
        recordCount: true,
        error: true,
        createdAt: true,
      },
    }),
    getBackupSchedule(),
  ]);

  return {
    backups: rows.map(mapBackupRow),
    schedule,
  };
}

async function pruneOldBackups(retention: number) {
  const rows = await prisma.backupLog.findMany({
    where: { status: "success" },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });

  await prisma.backupLog.deleteMany({
    where: {
      status: "failed",
      createdAt: { lt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) },
    },
  });

  if (rows.length <= retention) return;
  const idsToDelete = rows.slice(retention).map((r) => r.id);
  await prisma.backupLog.deleteMany({
    where: { id: { in: idsToDelete } },
  });
}

export async function createBackup(
  trigger: "manual" | "scheduled" | "pre-restore" = "manual",
): Promise<BackupSummary> {
  const now = new Date();
  const fileName = formatFileName(now);

  if (!process.env.ENCRYPTION_KEY?.trim()) {
    throw createAppError("ENCRYPTION_KEY is required for backups.", 500);
  }


  try {
    const [
      stores,
      wooStores,
      sfStores,
      shopifyStores,
      roles,
      rolePermissions,
      settings,
      expenses,
      erpProductMeta,
      orderStockLines,
      reminders,
      orderNotes,
      stockLogs,
      lowStockAlerts,
      orderAssignments,
      orderActivities,
      customerNotes,
      receivedLogs,
      employees,
      attendances,
      employeeTasks,
      userAttendances,
      notifications,
      courierBookings,
      users,
      accounts,
      payoutSyncs,
      payoutParcels,
      activityLogs,
      userPermissions,
      userStores,
      orderTimelines,
      scanEvents,
      scanEventItems,
      expenseCategories,
      customerAssignments,
      userNotifications,
      orderStatusSnapshots,
    ] = await Promise.all([
      prisma.store.findMany(),
      prisma.wooCommerceStore.findMany(),
      prisma.steadFastStore.findMany(),
      prisma.shopifyStore.findMany(),
      prisma.role.findMany(),
      prisma.rolePermission.findMany(),
      prisma.setting.findMany(),
      prisma.expense.findMany(),
      prisma.erpProductMeta.findMany(),
      prisma.orderStockLine.findMany(),
      prisma.reminder.findMany(),
      prisma.orderNote.findMany(),
      prisma.stockLog.findMany(),
      prisma.lowStockAlert.findMany(),
      prisma.orderAssignment.findMany(),
      prisma.orderActivity.findMany(),
      prisma.customerNote.findMany(),
      prisma.receivedLog.findMany(),
      prisma.employee.findMany(),
      prisma.attendance.findMany(),
      prisma.employeeTask.findMany(),
      prisma.userAttendance.findMany(),
      prisma.notification.findMany(),
      prisma.courierBooking.findMany(),
      prisma.user.findMany(),
      prisma.account.findMany(),
      prisma.payoutSync.findMany(),
      prisma.payoutParcel.findMany(),
      prisma.activityLog.findMany({ orderBy: { id: "desc" } }),
      prisma.userPermission.findMany(),
      prisma.userStore.findMany(),
      prisma.orderTimeline.findMany({ orderBy: { id: "desc" } }),
      prisma.scanEvent.findMany({ orderBy: { id: "desc" } }),
      prisma.scanEventItem.findMany({ orderBy: { id: "desc" } }),
      prisma.expenseCategory.findMany(),
      prisma.customerAssignment.findMany(),
      prisma.userNotification.findMany({ orderBy: { id: "desc" } }),
      prisma.orderStatusSnapshot.findMany(),
    ]);

    const tables = {
      stores,
      wooStores,
      sfStores,
      shopifyStores,
      roles,
      rolePermissions,
      settings,
      expenses,
      erpProductMeta,
      orderStockLines,
      reminders,
      orderNotes,
      stockLogs,
      lowStockAlerts,
      orderAssignments,
      orderActivities,
      customerNotes,
      receivedLogs,
      employees,
      attendances,
      employeeTasks,
      userAttendances,
      notifications,
      courierBookings,
      users,
      accounts,
      payoutSyncs,
      payoutParcels,
      activityLogs,
      userPermissions,
      userStores,
      orderTimelines,
      scanEvents,
      scanEventItems,
      expenseCategories,
      customerAssignments,
      userNotifications,
      orderStatusSnapshots,
    };

    const recordCount = Object.values(tables).reduce(
      (sum, list) => sum + list.length,
      0,
    );

    const snapshot: BackupSnapshot = {
      version: 1,
      exportedAt: now.toISOString(),
      tables: tables as unknown as Record<string, Array<Record<string, unknown>>>,
    };

    const jsonText = JSON.stringify(snapshot);
    const gzipBase64 = gzipSync(Buffer.from(jsonText, "utf8"), {
      level: 6,
    }).toString("base64");
    const encrypted = encryptSecret(`gz:${gzipBase64}`);
    const payload = Buffer.from(encrypted, "utf8");
    const compressed = payload;

    const created = await prisma.backupLog.create({
      data: {
        fileName,
        trigger,
        status: "success",
        size: compressed.length,
        recordCount,
        payload: compressed,
      },
      select: {
        id: true,
        fileName: true,
        trigger: true,
        status: true,
        size: true,
        recordCount: true,
        error: true,
        createdAt: true,
      },
    });

    const schedule = await getBackupSchedule();
    await pruneOldBackups(schedule.retention);

    return mapBackupRow(created);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Backup generation failed.";
    await prisma.backupLog.create({
      data: {
        fileName,
        trigger,
        status: "failed",
        size: 0,
        recordCount: 0,
        error: message,
      },
    });
    throw createAppError(message, 500);
  }
}

export async function downloadBackup(id: number): Promise<{
  fileName: string;
  content: string;
  size: number;
}> {
  const row = await prisma.backupLog.findUnique({ where: { id } });
  if (!row || !row.payload) {
    throw createAppError("Backup snapshot not found.", 404);
  }

  const content = Buffer.from(row.payload).toString("utf8");
  return {
    fileName: `${row.fileName || `erp-backup-${row.id}.json`}.enc`,
    content,
    size: row.size ?? Buffer.byteLength(content, "utf8"),
  };
}

export async function deleteBackup(id: number): Promise<{
  deleted: true;
  id: number;
}> {
  const row = await prisma.backupLog.findUnique({ where: { id } });
  if (!row) {
    throw createAppError("Backup not found.", 404);
  }

  await prisma.backupLog.delete({ where: { id } });
  return { deleted: true, id };
}

function asRows<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

export async function restoreFromSnapshot(
  snapshot: BackupSnapshot,
): Promise<{ restoredRecords: number; warnings: string[] }> {
  const t = snapshot.tables;
  if (!t || typeof t !== "object") {
    throw createAppError("Invalid backup snapshot format.", 422);
  }

  for (const key of [
    "stores", "wooStores", "sfStores", "shopifyStores",
    "roles", "rolePermissions", "settings", "expenses",
    "reminders", "orderNotes", "stockLogs",
    "lowStockAlerts", "orderAssignments", "orderActivities",
    "customerNotes", "receivedLogs", "employees", "attendances",
    "employeeTasks", "userAttendances", "notifications",
    "courierBookings", "users", "accounts", "payoutSyncs",
    "activityLogs", "userPermissions", "userStores",
    "orderTimelines", "scanEvents", "scanEventItems",
    "expenseCategories", "customerAssignments",
    "userNotifications", "orderStatusSnapshots",
  ]) {
    if (!Array.isArray(t[key])) {
      throw createAppError(`Backup is missing required table: ${key}.`, 422);
    }
  }

  const hasErpProductMeta =
    Array.isArray(t.erpProductMeta) || Array.isArray(t.productCosts);
  if (!hasErpProductMeta) {
    throw createAppError(
      "Backup is missing required table: erpProductMeta.",
      422,
    );
  }

  const normalized = normalizeStockBackupTables(t);
  const warnings = [...normalized.warnings];
  await createBackup("pre-restore");

  let restoredRecords = 0;

  await prisma.$transaction(
    async (tx) => {
      // Clear child tables before parent tables
      await tx.session.deleteMany();
      await tx.account.deleteMany();
      await tx.user.deleteMany();

      await tx.wooCommerceStore.deleteMany();
      await tx.steadFastStore.deleteMany();
      await tx.shopifyStore.deleteMany();
      await tx.store.deleteMany();

      await tx.attendance.deleteMany();
      await tx.employee.deleteMany();

      await tx.rolePermission.deleteMany();
      await tx.role.deleteMany();
      await tx.setting.deleteMany();
      await tx.expense.deleteMany();
      await tx.orderStockLine.deleteMany();
      await tx.erpProductMeta.deleteMany();
      await tx.reminder.deleteMany();
      await tx.orderNote.deleteMany();
      await tx.stockLog.deleteMany();
      await tx.lowStockAlert.deleteMany();
      await tx.orderAssignment.deleteMany();
      await tx.orderActivity.deleteMany();
      await tx.customerNote.deleteMany();
      await tx.receivedLog.deleteMany();
      await tx.employeeTask.deleteMany();
      await tx.userAttendance.deleteMany();
      await tx.notification.deleteMany();
      await tx.courierBooking.deleteMany();
      await tx.payoutParcel.deleteMany();
      await tx.payoutSync.deleteMany();
      await tx.activityLog.deleteMany();
      await tx.scanEventItem.deleteMany();
      await tx.scanEvent.deleteMany();
      await tx.userNotification.deleteMany();
      await tx.orderStatusSnapshot.deleteMany();
      await tx.customerAssignment.deleteMany();
      await tx.orderTimeline.deleteMany();
      await tx.userPermission.deleteMany();
      await tx.userStore.deleteMany();
      await tx.expenseCategory.deleteMany();

      const insert = async <T extends Record<string, unknown>>(
        key: string,
        fn: (data: T[]) => Promise<{ count: number }>,
      ) => {
        const rows = asRows<T>(t[key]);
        if (rows.length === 0) return;
        const res = await fn(rows);
        restoredRecords += res.count;
      };

      await insert("stores", (data) =>
        tx.store.createMany({ data: data as never }),
      );
      await insert("wooStores", (data) =>
        tx.wooCommerceStore.createMany({ data: data as never }),
      );
      await insert("sfStores", (data) =>
        tx.steadFastStore.createMany({ data: data as never }),
      );
      await insert("shopifyStores", (data) =>
        tx.shopifyStore.createMany({ data: data as never }),
      );
      await insert("roles", (data) =>
        tx.role.createMany({ data: data as never }),
      );
      await insert("rolePermissions", (data) =>
        tx.rolePermission.createMany({ data: data as never }),
      );
      await insert("settings", (data) =>
        tx.setting.createMany({ data: data as never }),
      );
      await insert("expenses", (data) =>
        tx.expense.createMany({ data: data as never }),
      );
      if (normalized.erpProductMeta.length > 0) {
        const created = await tx.erpProductMeta.createMany({
          data: normalized.erpProductMeta as never[],
        });
        restoredRecords += created.count;
      }
      if (normalized.orderStockLines.length > 0) {
        const created = await tx.orderStockLine.createMany({
          data: normalized.orderStockLines as never[],
        });
        restoredRecords += created.count;
      }
      await insert("reminders", (data) =>
        tx.reminder.createMany({ data: data as never }),
      );
      await insert("orderNotes", (data) =>
        tx.orderNote.createMany({ data: data as never }),
      );
      if (normalized.stockLogs.length > 0) {
        const created = await tx.stockLog.createMany({
          data: normalized.stockLogs as never[],
        });
        restoredRecords += created.count;
      }
      if (normalized.lowStockAlerts.length > 0) {
        const created = await tx.lowStockAlert.createMany({
          data: normalized.lowStockAlerts as never[],
        });
        restoredRecords += created.count;
      }
      await insert("orderAssignments", (data) =>
        tx.orderAssignment.createMany({ data: data as never }),
      );
      await insert("orderActivities", (data) =>
        tx.orderActivity.createMany({ data: data as never }),
      );
      await insert("customerNotes", (data) =>
        tx.customerNote.createMany({ data: data as never }),
      );
      await insert("receivedLogs", (data) =>
        tx.receivedLog.createMany({ data: data as never }),
      );
      await insert("employees", (data) =>
        tx.employee.createMany({ data: data as never }),
      );
      await insert("attendances", (data) =>
        tx.attendance.createMany({ data: data as never }),
      );
      await insert("employeeTasks", (data) =>
        tx.employeeTask.createMany({ data: data as never }),
      );
      await insert("userAttendances", (data) =>
        tx.userAttendance.createMany({ data: data as never }),
      );
      await insert("notifications", (data) =>
        tx.notification.createMany({ data: data as never }),
      );
      await insert("courierBookings", (data) =>
        tx.courierBooking.createMany({ data: data as never }),
      );
      await insert("payoutSyncs", (data) =>
        tx.payoutSync.createMany({ data: data as never }),
      );
      await insert("payoutParcels", (data) =>
        tx.payoutParcel.createMany({ data: data as never, skipDuplicates: true }),
      );
      await insert("users", (data) =>
        tx.user.createMany({ data: data as never }),
      );
      await insert("accounts", (data) =>
        tx.account.createMany({ data: data as never }),
      );
      await insert("activityLogs", (data) =>
        tx.activityLog.createMany({ data: data as never }),
      );
      await insert("userPermissions", (data) =>
        tx.userPermission.createMany({ data: data as never }),
      );
      await insert("userStores", (data) =>
        tx.userStore.createMany({ data: data as never }),
      );
      await insert("orderTimelines", (data) =>
        tx.orderTimeline.createMany({ data: data as never }),
      );
      await insert("expenseCategories", (data) =>
        tx.expenseCategory.createMany({ data: data as never }),
      );
      await insert("scanEvents", (data) =>
        tx.scanEvent.createMany({ data: data as never }),
      );
      if (normalized.scanEventItems.length > 0) {
        const created = await tx.scanEventItem.createMany({
          data: normalized.scanEventItems as never[],
        });
        restoredRecords += created.count;
      }
      await insert("customerAssignments", (data) =>
        tx.customerAssignment.createMany({ data: data as never }),
      );
      await insert("userNotifications", (data) =>
        tx.userNotification.createMany({ data: data as never }),
      );
      await insert("orderStatusSnapshots", (data) =>
        tx.orderStatusSnapshot.createMany({ data: data as never }),
      );

      // Reset PostgreSQL serial sequences so subsequent inserts do not collide on id.
      for (const table of SERIAL_TABLES) {
        await tx.$executeRawUnsafe(
          `SELECT setval(pg_get_serial_sequence('"${table}"', 'id'), COALESCE((SELECT MAX(id) FROM "${table}"), 0) + 1, false)`,
        );
      }
    },
    { timeout: 180_000 },
  );

  invalidateStoreCache();
  return { restoredRecords, warnings };
}

export async function restoreFromContent(content: string) {
  const trimmed = content.trim();
  if (!trimmed) {
    throw createAppError("Backup content is empty.", 422);
  }

  let jsonText = trimmed;
  if (trimmed.startsWith("enc:")) {
    jsonText = decryptSecret(trimmed);
    if (!jsonText) {
      throw createAppError(
        "Could not decrypt the backup file. Check ENCRYPTION_KEY.",
        422,
      );
    }
  }

  if (jsonText.startsWith("gz:")) {
    try {
      jsonText = gunzipSync(
        Buffer.from(jsonText.slice(3), "base64"),
      ).toString("utf8");
    } catch {
      throw createAppError("Invalid compressed backup file content.", 422);
    }
  }

  let snapshot: BackupSnapshot;
  try {
    snapshot = JSON.parse(jsonText) as BackupSnapshot;
  } catch {
    throw createAppError("Invalid backup file content.", 422);
  }

  return restoreFromSnapshot(snapshot);
}

export async function restoreBackupById(id: number) {
  const downloaded = await downloadBackup(id);
  return restoreFromContent(downloaded.content);
}

export async function runScheduledBackupIfDue(): Promise<{
  ran: boolean;
  reason: string;
  backup?: BackupSummary;
}> {
  const schedule = await getBackupSchedule();
  if (schedule.frequency === "off") {
    return { ran: false, reason: "Backup schedule is off." };
  }

  const now = new Date();
  const nowMs = now.getTime();
  const timeZone = schedule.timeZone;
  const todayKey = dateKeyInTimeZone(now, timeZone);
  const todaySlot = zonedDateTimeToDate(todayKey, schedule.time, timeZone);
  const latestDailySlot =
    nowMs >= todaySlot.getTime()
      ? todaySlot
      : zonedDateTimeToDate(
          shiftDateKey(todayKey, -1),
          schedule.time,
          timeZone,
        );

  const lastRun = schedule.lastScheduledAt
    ? new Date(schedule.lastScheduledAt)
    : null;

  let due = false;
  if (
    schedule.frequency === "weekly" &&
    lastRun &&
    Number.isFinite(lastRun.getTime())
  ) {
    const targetKey = shiftDateKey(dateKeyInTimeZone(lastRun, timeZone), 7);
    const target = zonedDateTimeToDate(targetKey, schedule.time, timeZone);
    due = nowMs >= target.getTime();
  } else {
    due =
      !lastRun ||
      !Number.isFinite(lastRun.getTime()) ||
      lastRun.getTime() < latestDailySlot.getTime();
  }

  if (!due) {
    return { ran: false, reason: "Next scheduled backup is not due yet." };
  }

  const backup = await createBackup("scheduled");
  await prisma.setting.upsert({
    where: { key: SETTING_KEYS.lastScheduledAt },
    update: { value: now.toISOString() },
    create: {
      key: SETTING_KEYS.lastScheduledAt,
      value: now.toISOString(),
    },
  });

  return { ran: true, reason: "Scheduled backup completed.", backup };
}


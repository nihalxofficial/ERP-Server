import { Buffer } from "node:buffer";
import { resetExternalBreaker } from "../../utils/http";
import {
  getCurrencyDisplay,
  getSteadfastConfig,
  getSteadfastPickupAddressId,
  getSteadfastStatus,
  getSteadfastWebhookToken,
  getStoreTimeZone,
  getWooCommerceConfig,
  getWooCommerceStatus,
  getWooCommerceWebhookSecret,
  isSteadfastAutoBookEnabled,
  type SteadfastConfig,
  type WooCommerceConfig,
} from "../../config/env";
import { createAppError } from "../../middlewares/errorHandler";
import { prisma } from "../../prisma";
import { decryptSecret, encryptSecret } from "../../utils/crypto";
import { getContextRole, getContextStoreId } from "../../utils/requestContext";

export interface StoreIntegrationView {
  id: number;
  name: string;
  domain: string;
  currency: string;
  currencySymbol: string;
  timeZone: string;
  isActive: boolean;
  woocommerce: {
    domain: string;
    consumerKey: string;
    hasConsumerSecret: boolean;
    consumerSecretMasked: string;
    hasWebhookSecret: boolean;
    webhookSecretMasked: string;
    wordpressUsername: string;
    hasWordpressPassword: boolean;
    wordpressPasswordMasked: string;
    status: string;
    lastError: string | null;
    lastCheckedAt: string | null;
    lastSyncedAt: string | null;
  };
  steadfast: {
    apiKey: string;
    name: string;
    hasSecretKey: boolean;
    secretKeyMasked: string;
    hasWebhookToken: boolean;
    webhookTokenMasked: string;
    baseUrl: string;
    autoBook: boolean;
    pickupAddressId: number;
    status: string;
    lastError: string | null;
    lastCheckedAt: string | null;
    lastSyncedAt: string | null;
  };
  createdAt: string;
  updatedAt: string;
}

const DEFAULT_SF_BASE = "https://portal.packzy.com/api/v1";

function maskSecret(value?: string | null): string {
  const raw = (value ?? "").trim();
  if (!raw) return "";
  if (raw.length <= 6) return "••••••";
  return `${raw.slice(0, 3)}••••${raw.slice(-4)}`;
}

function cleanUrl(value?: string | null): string {
  return (value ?? "").trim().replace(/\/+$/, "");
}

// Short-lived in-memory cache for active store credentials; invalidated on every store mutation.
let cachedActiveStore: {
  expiresAt: number;
  store: Awaited<ReturnType<typeof fetchActiveStoreRow>> | null;
} | null = null;

export function invalidateStoreCache() {
  cachedActiveStore = null;
}

async function fetchActiveStoreRow() {
  return prisma.store.findFirst({
    where: { isActive: true },
    include: { woocommerce: true, steadfast: true },
    orderBy: { id: "asc" },
  });
}

async function getActiveStoreRow() {
  const now = Date.now();
  if (cachedActiveStore && cachedActiveStore.expiresAt > now) {
    return cachedActiveStore.store;
  }

  await ensureInitialStoreSeeded();
  const store = await fetchActiveStoreRow();
  cachedActiveStore = { expiresAt: now + 15_000, store };
  return store;
}

// Request-scoped selection: the Woo the user picked in the navbar. Falls back
// to the active store so a single setup keeps working everywhere.
async function getSelectedStoreRow() {
  const id = getContextStoreId();
  if (id) {
    const row = await prisma.store.findUnique({
      where: { id },
      include: { woocommerce: true, steadfast: true },
    });
    if (row) return row;
  }

  // A non-admin with no accessible store must not fall back to the active store.
  const role = getContextRole();
  if (role && role !== "admin") {
    throw createAppError("You do not have access to any store.", 403);
  }

  return getActiveStoreRow();
}

async function ensureInitialStoreSeeded() {
  const count = await prisma.store.count();
  if (count > 0) return;

  const wooStatus = getWooCommerceStatus();
  const sfStatus = getSteadfastStatus();
  const { currency, currencySymbol } = getCurrencyDisplay();
  const timeZone = getStoreTimeZone();
  const envWoo = wooStatus.configured ? getWooCommerceConfig() : null;
  const envSf = sfStatus.configured ? getSteadfastConfig() : null;
  const webhookSecret = getWooCommerceWebhookSecret() ?? "";
  const sfWebhookToken = getSteadfastWebhookToken() ?? "";
  const autoBook = isSteadfastAutoBookEnabled();

  try {
    await prisma.store.create({
    data: {
      id: 1,
      name: "Primary Store",
      domain: envWoo?.storeUrl ?? "",
      isActive: true,
      currency,
      currencySymbol,
      timeZone,
      woocommerce: {
        create: {
          name: "Primary WooCommerce",
          domain: envWoo?.storeUrl ?? "",
          consumerKey: envWoo?.consumerKey ?? "",
          consumerSecret: encryptSecret(envWoo?.consumerSecret ?? ""),
          webhookSecret: webhookSecret ? encryptSecret(webhookSecret) : null,
          status: envWoo ? "connected" : "disconnected",
        },
      },
      steadfast: {
        create: {
          name: "Primary SteadFast",
          apiKey: envSf?.apiKey ?? "",
          secretKey: encryptSecret(envSf?.secretKey ?? ""),
          webhookToken: sfWebhookToken ? encryptSecret(sfWebhookToken) : null,
          baseUrl: envSf?.baseUrl ?? DEFAULT_SF_BASE,
          autoBook,
          pickupAddressId: getSteadfastPickupAddressId(),
          status: envSf ? "connected" : "disconnected",
        },
      },
    },
    });
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") return;
    throw error;
  }
}

// Two Woo slots by default (WooCommerce1 / WooCommerce2). Admin configures
// each; the site selector chooses which one operations run against.
async function ensureWooStoreSlots() {
  await ensureInitialStoreSeeded();
  const count = await prisma.store.count();
  if (count >= 2) return;
  await prisma.store.create({
    data: {
      name: count === 0 ? "WooCommerce1" : "WooCommerce2",
      domain: "",
      isActive: count === 0,
      woocommerce: {
        create: {
          name: count === 0 ? "WooCommerce1" : "WooCommerce2",
          domain: "",
          consumerKey: "",
          consumerSecret: "",
          status: "disconnected",
        },
      },
    },
  });
}

// SteadFast is shared across Woo stores. Prefer the first usable SteadFast
// row so configuring any store still works, with the primary store first.
async function getSteadfastRows() {
  await ensureWooStoreSlots();
  return prisma.steadFastStore.findMany({
    orderBy: [{ storeId: "asc" }, { id: "asc" }],
  });
}

function isUsableSteadfastRow(row: {
  status: string;
  apiKey: string;
  secretKey: string;
}): boolean {
  return Boolean(
    row.status !== "disconnected" &&
      row.apiKey &&
      decryptSecret(row.secretKey),
  );
}

function mapStore(
  row: Awaited<ReturnType<typeof prisma.store.findMany<{ include: { woocommerce: true; steadfast: true } }>>>[number],
): StoreIntegrationView {
  const woo = row.woocommerce[0];
  const sf = row.steadfast[0];
  const wooSecret = decryptSecret(woo?.consumerSecret);
  const wooWebhook = decryptSecret(woo?.webhookSecret);
  const wordpressPassword = decryptSecret(woo?.wordpressApplicationPassword);
  const sfSecret = decryptSecret(sf?.secretKey);
  const sfWebhook = decryptSecret(sf?.webhookToken);

  return {
    id: row.id,
    name: row.name,
    domain: row.domain ?? "",
    currency: row.currency,
    currencySymbol: row.currencySymbol,
    timeZone: row.timeZone,
    isActive: row.isActive,
    woocommerce: {
      domain: woo?.domain ?? row.domain ?? "",
      consumerKey: woo?.consumerKey ?? "",
      hasConsumerSecret: Boolean(wooSecret),
      consumerSecretMasked: maskSecret(wooSecret),
      hasWebhookSecret: Boolean(wooWebhook),
      webhookSecretMasked: maskSecret(wooWebhook),
      wordpressUsername: woo?.wordpressUsername ?? "",
      hasWordpressPassword: Boolean(wordpressPassword),
      wordpressPasswordMasked: maskSecret(wordpressPassword),
      status: woo?.status ?? "disconnected",
      lastError: woo?.lastError ?? null,
      lastCheckedAt: woo?.lastCheckedAt ? woo.lastCheckedAt.toISOString() : null,
      lastSyncedAt: woo?.lastSyncedAt ? woo.lastSyncedAt.toISOString() : null,
    },
    steadfast: {
      apiKey: sf?.apiKey ?? "",
      name: sf?.name ?? "",
      hasSecretKey: Boolean(sfSecret),
      secretKeyMasked: maskSecret(sfSecret),
      hasWebhookToken: Boolean(sfWebhook),
      webhookTokenMasked: maskSecret(sfWebhook),
      baseUrl: sf?.baseUrl ?? DEFAULT_SF_BASE,
      autoBook: sf?.autoBook ?? true,
      pickupAddressId: sf?.pickupAddressId ?? 1,
      status: sf?.status ?? "disconnected",
      lastError: sf?.lastError ?? null,
      lastCheckedAt: sf?.lastCheckedAt ? sf.lastCheckedAt.toISOString() : null,
      lastSyncedAt: sf?.lastSyncedAt ? sf.lastSyncedAt.toISOString() : null,
    },
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listStores(): Promise<{
  stores: StoreIntegrationView[];
  activeStoreId: number | null;
}> {
  await ensureWooStoreSlots();
  const rows = await prisma.store.findMany({
    include: { woocommerce: true, steadfast: true },
    orderBy: [{ isActive: "desc" }, { id: "asc" }],
  });

  const stores = rows.map(mapStore);
  const active = stores.find((s) => s.isActive) ?? stores[0] ?? null;

  return {
    stores,
    activeStoreId: active ? active.id : null,
  };
}

export interface WooStoreOption {
  id: number;
  name: string;
  domain: string;
}

// Request-scoped store ID:
// - If a request context set a storeId, return it.
// - If running as a non-admin user (role present and !== "admin") with NO store,
//   do NOT fall back to the active store (fail closed).
// - Webhooks and cron jobs run without a user role, so they still fall back.
export async function getCurrentStoreId(): Promise<number | null> {
  const contextId = getContextStoreId();
  if (contextId) return contextId;
  const role = getContextRole();
  if (role && role !== "admin") return null;
  const active = await getActiveStoreRow();
  return active?.id ?? null;
}

export async function requireCurrentStoreId(): Promise<number> {
  const storeId = await getCurrentStoreId();
  if (!storeId) {
    throw createAppError("No store selected or you do not have access to a store.", 403);
  }
  return storeId;
}

// One-time migration: assign existing rows without a store to the current store.
export async function backfillStoreIds(): Promise<void> {
  const storeId = await getCurrentStoreId();
  if (!storeId) return;
  await Promise.all([
    prisma.expense.updateMany({ where: { storeId: null }, data: { storeId } }),
    prisma.erpProductMeta.updateMany({ where: { storeId: null }, data: { storeId } }),
    prisma.expenseCategory.updateMany({ where: { storeId: null }, data: { storeId } }),
    prisma.reminder.updateMany({ where: { storeId: null }, data: { storeId } }),
    prisma.orderNote.updateMany({ where: { storeId: null }, data: { storeId } }),
    prisma.stockLog.updateMany({ where: { storeId: null }, data: { storeId } }),
    prisma.lowStockAlert.updateMany({ where: { storeId: null }, data: { storeId } }),
    prisma.customerNote.updateMany({ where: { storeId: null }, data: { storeId } }),
    prisma.courierBooking.updateMany({ where: { storeId: null }, data: { storeId } }),
    prisma.receivedLog.updateMany({ where: { storeId: null }, data: { storeId } }),
    prisma.scanEvent.updateMany({ where: { storeId: null }, data: { storeId } }),
    prisma.orderTimeline.updateMany({ where: { storeId: null }, data: { storeId } }),
    prisma.orderActivity.updateMany({ where: { storeId: null }, data: { storeId } }),
    prisma.orderAssignment.updateMany({ where: { storeId: null }, data: { storeId } }),
  ]);
}

export async function resolveSteadfastWebhookToken(): Promise<string> {
  try {
    const rows = await getSteadfastRows();
    for (const row of rows) {
      const token = decryptSecret(row.webhookToken);
      if (token) return token;
    }
  } catch {
    // Fall back to the environment token.
  }
  return getSteadfastWebhookToken() || "";
}

export async function resolveSteadfastPickupAddressId(): Promise<number> {
  try {
    const rows = await getSteadfastRows();
    const sf = rows.find(isUsableSteadfastRow) ?? rows[0];
    const value = sf?.pickupAddressId;
    if (value && value > 0) return value;
  } catch {
    // Fall back to the environment/default pickup address.
  }
  return getSteadfastPickupAddressId();
}

// Stores that have a usable WooCommerce connection (used by the selector).
export async function listWooStores(): Promise<WooStoreOption[]> {
  await ensureWooStoreSlots();
  const rows = await prisma.store.findMany({
    include: { woocommerce: true },
    orderBy: [{ isActive: "desc" }, { id: "asc" }],
  });

  return rows
    .filter((row) => {
      const woo = row.woocommerce[0];
      return Boolean(
        woo &&
          woo.status !== "disconnected" &&
          woo.domain &&
          woo.consumerKey,
      );
    })
    .map((row) => ({
      id: row.id,
      name: row.name,
      domain: row.woocommerce[0]?.domain ?? row.domain ?? "",
    }));
}

async function getUserStoreRows(userId: string) {
  return prisma.userStore.findMany({
    where: { userId },
    select: { storeId: true },
  });
}

export async function canAccessStore(
  userId: string,
  role: string,
  storeId: number,
): Promise<boolean> {
  if (role === "admin") return true;
  if (!storeId || storeId <= 0) return false;

  const rows = await getUserStoreRows(userId);
  return rows.some((row) => row.storeId === storeId);
}

export async function assertAssigneeStoreAccess(
  assigneeId: string,
  storeId: number | null,
): Promise<void> {
  if (!storeId || storeId <= 0) return;
  const user = await prisma.user.findUnique({
    where: { id: assigneeId },
    select: { id: true, role: true },
  });
  if (!user) {
    throw createAppError("Assignee not found.", 404);
  }
  if (user.role === "admin") return;
  const allowed = await canAccessStore(user.id, user.role, storeId);
  if (!allowed) {
    throw createAppError(
      "This employee does not have access to the selected store.",
      403,
    );
  }
}

export async function listAccessibleWooStores(
  userId: string,
  role: string,
): Promise<WooStoreOption[]> {
  const stores = await listWooStores();
  if (role === "admin") return stores;

  const rows = await getUserStoreRows(userId);
  const allowed = new Set(rows.map((row) => row.storeId));
  return stores.filter((store) => allowed.has(store.id));
}

export async function createStore(input: {
  name: string;
  domain?: string;
  currency?: string;
  currencySymbol?: string;
  timeZone?: string;
  isActive?: boolean;
  woocommerce?: {
    domain?: string;
    consumerKey?: string;
    consumerSecret?: string;
    webhookSecret?: string;
    wordpressUsername?: string;
    wordpressApplicationPassword?: string;
    enabled?: boolean;
  };
  steadfast?: {
    name?: string;
    apiKey?: string;
    secretKey?: string;
    webhookToken?: string;
    baseUrl?: string;
    autoBook?: boolean;
    pickupAddressId?: number;
    enabled?: boolean;
  };
}): Promise<StoreIntegrationView> {
  const existingCount = await prisma.store.count();
  const shouldActivate = Boolean(input.isActive) || existingCount === 0;
  const wooDomain = cleanUrl(input.woocommerce?.domain || input.domain);
  const wooKey = (input.woocommerce?.consumerKey ?? "").trim();
  const wooSecret = (input.woocommerce?.consumerSecret ?? "").trim();
  const sfKey = (input.steadfast?.apiKey ?? "").trim();
  const sfSecret = (input.steadfast?.secretKey ?? "").trim();
  const sfWebhook = (input.steadfast?.webhookToken ?? "").trim();

  const wooConnected =
    input.woocommerce?.enabled !== false &&
    Boolean(wooDomain && wooKey && wooSecret);
  const sfConnected =
    input.steadfast?.enabled !== false && Boolean(sfKey && sfSecret);

  const created = await prisma.$transaction(async (tx) => {
    if (shouldActivate) {
      await tx.store.updateMany({ data: { isActive: false } });
    }

    return tx.store.create({
      data: {
        name: input.name.trim(),
        domain: cleanUrl(input.domain) || wooDomain,
        isActive: shouldActivate,
        currency: (input.currency ?? "BDT").toUpperCase(),
        currencySymbol: input.currencySymbol ?? "৳",
        timeZone: input.timeZone ?? "Asia/Dhaka",
        woocommerce: {
          create: {
            name: `${input.name.trim()} WooCommerce`,
            domain: wooDomain,
            consumerKey: wooKey,
            consumerSecret: encryptSecret(wooSecret),
            webhookSecret: (input.woocommerce?.webhookSecret ?? "").trim()
              ? encryptSecret((input.woocommerce?.webhookSecret ?? "").trim())
              : null,
            wordpressUsername: (input.woocommerce?.wordpressUsername ?? "").trim(),
            wordpressApplicationPassword: (input.woocommerce?.wordpressApplicationPassword ?? "").trim()
              ? encryptSecret((input.woocommerce?.wordpressApplicationPassword ?? "").trim())
              : "",
            status: wooConnected ? "connected" : "disconnected",
          },
        },
        steadfast: {
        create: {
          name:
            (input.steadfast?.name ?? "").trim() ||
            `${input.name.trim()} SteadFast`,
          apiKey: sfKey,
            secretKey: encryptSecret(sfSecret),
            webhookToken: sfWebhook ? encryptSecret(sfWebhook) : null,
            baseUrl: cleanUrl(input.steadfast?.baseUrl) || DEFAULT_SF_BASE,
            autoBook: input.steadfast?.autoBook ?? true,
            pickupAddressId:
              input.steadfast?.pickupAddressId &&
              input.steadfast.pickupAddressId > 0
                ? input.steadfast.pickupAddressId
                : 1,
            status: sfConnected ? "connected" : "disconnected",
          },
        },
      },
      include: { woocommerce: true, steadfast: true },
    });
  });

  invalidateStoreCache();
  return mapStore(created);
}

export async function updateStore(
  id: number,
  input: {
    name?: string;
    domain?: string;
    currency?: string;
    currencySymbol?: string;
    timeZone?: string;
    woocommerce?: {
      domain?: string;
      consumerKey?: string;
      consumerSecret?: string;
      webhookSecret?: string;
      wordpressUsername?: string;
      wordpressApplicationPassword?: string;
      enabled?: boolean;
    };
    steadfast?: {
      name?: string;
      apiKey?: string;
      secretKey?: string;
      webhookToken?: string;
      baseUrl?: string;
      autoBook?: boolean;
      pickupAddressId?: number;
      enabled?: boolean;
    };
  },
): Promise<StoreIntegrationView> {
  const existing = await prisma.store.findUnique({
    where: { id },
    include: { woocommerce: true, steadfast: true },
  });

  if (!existing) {
    throw createAppError("Store not found.", 404);
  }

  const wooRow = existing.woocommerce[0];
  const sfRow = existing.steadfast[0];

  await prisma.$transaction(async (tx) => {
    await tx.store.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.domain !== undefined ? { domain: cleanUrl(input.domain) } : {}),
        ...(input.currency !== undefined
          ? { currency: input.currency.toUpperCase() }
          : {}),
        ...(input.currencySymbol !== undefined
          ? { currencySymbol: input.currencySymbol }
          : {}),
        ...(input.timeZone !== undefined ? { timeZone: input.timeZone } : {}),
      },
    });

    if (input.woocommerce) {
      const nextDomain =
        input.woocommerce.domain !== undefined
          ? cleanUrl(input.woocommerce.domain)
          : (wooRow?.domain ?? "");
      const nextKey =
        input.woocommerce.consumerKey !== undefined
          ? input.woocommerce.consumerKey.trim()
          : (wooRow?.consumerKey ?? "");
      const nextSecret =
        input.woocommerce.consumerSecret && input.woocommerce.consumerSecret.trim()
          ? encryptSecret(input.woocommerce.consumerSecret.trim())
          : (wooRow?.consumerSecret ?? "");
      const nextWebhook =
        input.woocommerce.webhookSecret && input.woocommerce.webhookSecret.trim()
          ? encryptSecret(input.woocommerce.webhookSecret.trim())
          : (wooRow?.webhookSecret ?? null);
      const nextWordpressUsername =
        input.woocommerce.wordpressUsername !== undefined
          ? input.woocommerce.wordpressUsername.trim()
          : (wooRow?.wordpressUsername ?? "");
      const nextWordpressPassword =
        input.woocommerce.wordpressApplicationPassword &&
        input.woocommerce.wordpressApplicationPassword.trim()
          ? encryptSecret(
              input.woocommerce.wordpressApplicationPassword.trim(),
            )
          : (wooRow?.wordpressApplicationPassword ?? "");

      const hasAll = Boolean(nextDomain && nextKey && nextSecret);
      const nextStatus =
        input.woocommerce.enabled === false
          ? "disconnected"
          : hasAll
            ? "connected"
            : "disconnected";

      if (wooRow) {
        await tx.wooCommerceStore.update({
          where: { id: wooRow.id },
          data: {
            domain: nextDomain,
            consumerKey: nextKey,
            consumerSecret: nextSecret,
            webhookSecret: nextWebhook,
            wordpressUsername: nextWordpressUsername,
            wordpressApplicationPassword: nextWordpressPassword,
            status: nextStatus,
            lastError: null,
          },
        });
      } else {
        await tx.wooCommerceStore.create({
          data: {
            storeId: id,
            name: `${input.name ?? existing.name} WooCommerce`,
            domain: nextDomain,
            consumerKey: nextKey,
            consumerSecret: nextSecret,
            webhookSecret: nextWebhook,
            wordpressUsername: nextWordpressUsername,
            wordpressApplicationPassword: nextWordpressPassword,
            status: nextStatus,
          },
        });
      }
    }

    if (input.steadfast) {
      const nextKey =
        input.steadfast.apiKey !== undefined
          ? input.steadfast.apiKey.trim()
          : (sfRow?.apiKey ?? "");
      const nextSecret =
        input.steadfast.secretKey && input.steadfast.secretKey.trim()
          ? encryptSecret(input.steadfast.secretKey.trim())
          : (sfRow?.secretKey ?? "");
      const nextBase =
        input.steadfast.baseUrl !== undefined
          ? cleanUrl(input.steadfast.baseUrl) || DEFAULT_SF_BASE
          : (sfRow?.baseUrl ?? DEFAULT_SF_BASE);
      const nextAutoBook =
        input.steadfast.autoBook !== undefined
          ? input.steadfast.autoBook
          : (sfRow?.autoBook ?? true);
      const nextPickupAddressId =
        input.steadfast.pickupAddressId &&
        input.steadfast.pickupAddressId > 0
          ? input.steadfast.pickupAddressId
          : (sfRow?.pickupAddressId ?? 1);
      const nextWebhookToken =
        input.steadfast.webhookToken && input.steadfast.webhookToken.trim()
          ? encryptSecret(input.steadfast.webhookToken.trim())
          : (sfRow?.webhookToken ?? null);
      const nextSfName =
        (input.steadfast.name ?? "").trim() ||
        sfRow?.name ||
        `${existing.name} SteadFast`;

      const hasAll = Boolean(nextKey && nextSecret);
      const nextStatus =
        input.steadfast.enabled === false
          ? "disconnected"
          : hasAll
            ? "connected"
            : "disconnected";

      if (sfRow) {
        await tx.steadFastStore.update({
          where: { id: sfRow.id },
          data: {
            name: nextSfName,
            apiKey: nextKey,
            secretKey: nextSecret,
            webhookToken: nextWebhookToken,
            baseUrl: nextBase,
            autoBook: nextAutoBook,
            pickupAddressId: nextPickupAddressId,
            status: nextStatus,
            lastError: null,
          },
        });
      } else {
        await tx.steadFastStore.create({
          data: {
            storeId: id,
            name: nextSfName,
            apiKey: nextKey,
            secretKey: nextSecret,
            webhookToken: nextWebhookToken,
            baseUrl: nextBase,
            autoBook: nextAutoBook,
            pickupAddressId: nextPickupAddressId,
            status: nextStatus,
          },
        });
      }
    }
  });

  invalidateStoreCache();
  const updated = await prisma.store.findUniqueOrThrow({
    where: { id },
    include: { woocommerce: true, steadfast: true },
  });
  return mapStore(updated);
}

export async function activateStore(id: number): Promise<StoreIntegrationView> {
  const existing = await prisma.store.findUnique({ where: { id } });
  if (!existing) {
    throw createAppError("Store not found.", 404);
  }

  await prisma.$transaction([
    prisma.store.updateMany({ data: { isActive: false } }),
    prisma.store.update({ where: { id }, data: { isActive: true } }),
  ]);

  invalidateStoreCache();
  const updated = await prisma.store.findUniqueOrThrow({
    where: { id },
    include: { woocommerce: true, steadfast: true },
  });
  return mapStore(updated);
}

export async function deleteStore(id: number): Promise<{ deleted: true; id: number }> {
  const existing = await prisma.store.findUnique({ where: { id } });
  if (!existing) {
    throw createAppError("Store not found.", 404);
  }

  await prisma.store.delete({ where: { id } });

  if (existing.isActive) {
    const fallback = await prisma.store.findFirst({ orderBy: { id: "asc" } });
    if (fallback) {
      await prisma.store.update({
        where: { id: fallback.id },
        data: { isActive: true },
      });
    }
  }

  invalidateStoreCache();
  return { deleted: true, id };
}

export async function testWooCommerceConnection(id: number) {
  const store = await prisma.store.findUnique({
    where: { id },
    include: { woocommerce: true },
  });
  if (!store) throw createAppError("Store not found.", 404);

  const woo = store.woocommerce[0];
  const domain = cleanUrl(woo?.domain ?? store.domain);
  const key = woo?.consumerKey?.trim() ?? "";
  const secret = decryptSecret(woo?.consumerSecret);

  if (!domain || !key || !secret) {
    throw createAppError(
      "WooCommerce store URL, consumer key, and consumer secret are required before testing.",
      422,
    );
  }

  const startedAt = Date.now();
  let ok = false;
  let message = "";

  try {
    const response = await fetch(`${domain}/wp-json/wc/v3/orders?per_page=1`, {
      headers: {
        Accept: "application/json",
        Authorization: `Basic ${Buffer.from(`${key}:${secret}`).toString("base64")}`,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    });

    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as {
        message?: string;
      } | null;
      message = body?.message
        ? `HTTP ${response.status}: ${body.message}`
        : `HTTP ${response.status} from WooCommerce`;
    } else {
      ok = true;
      message = "WooCommerce REST API reachable and authenticated.";
    }
  } catch (error) {
    message = error instanceof Error ? error.message : "Connection failed.";
  }

  const latencyMs = Date.now() - startedAt;
  const now = new Date();

  if (woo) {
    await prisma.wooCommerceStore.update({
      where: { id: woo.id },
      data: {
        status: ok ? "connected" : "error",
        lastError: ok ? null : message,
        lastCheckedAt: now,
        ...(ok ? { lastSyncedAt: now } : {}),
      },
    });
  }

  invalidateStoreCache();
  return {
    ok,
    status: ok ? "connected" : "error",
    latencyMs,
    message,
    checkedAt: now.toISOString(),
  };
}

export async function disconnectWooCommerce(
  id: number,
  clearCredentials = false,
) {
  const store = await prisma.store.findUnique({
    where: { id },
    include: { woocommerce: true },
  });
  if (!store) throw createAppError("Store not found.", 404);

  const woo = store.woocommerce[0];
  if (woo) {
    await prisma.wooCommerceStore.update({
      where: { id: woo.id },
      data: {
        status: "disconnected",
        lastError: null,
        ...(clearCredentials
          ? { consumerKey: "", consumerSecret: "", webhookSecret: null }
          : {}),
      },
    });
  }

  invalidateStoreCache();
  const updated = await prisma.store.findUniqueOrThrow({
    where: { id },
    include: { woocommerce: true, steadfast: true },
  });
  return mapStore(updated);
}

export async function testSteadfastConnection(id: number) {
  const store = await prisma.store.findUnique({
    where: { id },
    include: { steadfast: true },
  });
  if (!store) throw createAppError("Store not found.", 404);

  const sf = store.steadfast[0];
  const apiKey = sf?.apiKey?.trim() ?? "";
  const secretKey = decryptSecret(sf?.secretKey);
  const baseUrl = cleanUrl(sf?.baseUrl) || DEFAULT_SF_BASE;

  if (!apiKey || !secretKey) {
    throw createAppError(
      "SteadFast API key and secret key are required before testing.",
      422,
    );
  }

  const startedAt = Date.now();
  let ok = false;
  let balance: number | null = null;
  let message = "";

  try {
    const response = await fetch(`${baseUrl}/get_balance`, {
      headers: {
        "Api-Key": apiKey,
        "Secret-Key": secretKey,
        Accept: "application/json",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    });

    const body = (await response.json().catch(() => null)) as {
      status?: number;
      current_balance?: number;
      message?: string;
    } | null;

    if (!response.ok) {
      message = body?.message
        ? `HTTP ${response.status}: ${body.message}`
        : `HTTP ${response.status} from SteadFast`;
    } else {
      ok = true;
      balance = Number(body?.current_balance ?? 0);
      message = "SteadFast API reachable and authenticated.";
    }
  } catch (error) {
    message = error instanceof Error ? error.message : "Connection failed.";
  }

  const latencyMs = Date.now() - startedAt;
  const now = new Date();

  if (ok) {
    resetExternalBreaker();
  }

  if (sf) {
    await prisma.steadFastStore.update({
      where: { id: sf.id },
      data: {
        status: ok ? "connected" : "error",
        lastError: ok ? null : message,
        lastCheckedAt: now,
        ...(ok ? { lastSyncedAt: now } : {}),
      },
    });
  }

  invalidateStoreCache();
  return {
    ok,
    status: ok ? "connected" : "error",
    latencyMs,
    balance,
    message,
    checkedAt: now.toISOString(),
  };
}

export async function disconnectSteadfast(id: number, clearCredentials = false) {
  const store = await prisma.store.findUnique({
    where: { id },
    include: { steadfast: true },
  });
  if (!store) throw createAppError("Store not found.", 404);

  const sf = store.steadfast[0];
  if (sf) {
    await prisma.steadFastStore.update({
      where: { id: sf.id },
      data: {
        status: "disconnected",
        lastError: null,
        ...(clearCredentials ? { apiKey: "", secretKey: "" } : {}),
      },
    });
  }

  invalidateStoreCache();
  const updated = await prisma.store.findUniqueOrThrow({
    where: { id },
    include: { woocommerce: true, steadfast: true },
  });
  return mapStore(updated);
}

// WordPress uploads must use the WordPress account saved on the selected store.
// No env fallback: otherwise an image could land in a different store's media.
export async function resolveWordpressCredentials(): Promise<{
  username: string;
  password: string;
}> {
  const row = await getSelectedStoreRow();
  const woo = row?.woocommerce[0];

  return {
    username: woo?.wordpressUsername?.trim() ?? "",
    password: decryptSecret(woo?.wordpressApplicationPassword),
  };
}

export async function resolveWooCommerceConfig(): Promise<WooCommerceConfig> {
  try {
    const active = await getSelectedStoreRow();
    if (active) {
      const woo = active.woocommerce[0];
      if (!woo || woo.status === "disconnected") {
        throw createAppError(
          `WooCommerce is disconnected for "${active.name}". Connect it in Settings -> Stores.`,
          503,
        );
      }
      const wooSecret = decryptSecret(woo.consumerSecret);
      if (!woo.domain || !woo.consumerKey || !wooSecret) {
        throw createAppError(
          `WooCommerce credentials are incomplete for "${active.name}".`,
          503,
        );
      }
      return {
        storeUrl: cleanUrl(woo.domain),
        consumerKey: woo.consumerKey,
        consumerSecret: wooSecret,
        currency: active.currency,
        currencySymbol: active.currencySymbol,
        timeZone: active.timeZone,
      };
    }
  } catch (error) {
    if (error && typeof error === "object" && "status" in error) {
      throw error;
    }
  }

  return getWooCommerceConfig();
}

export async function resolveSteadfastConfig(): Promise<SteadfastConfig> {
  try {
    const rows = await getSteadfastRows();
    const sf = rows.find(isUsableSteadfastRow);
    if (sf) {
      return {
        apiKey: sf.apiKey,
        secretKey: decryptSecret(sf.secretKey),
        baseUrl: cleanUrl(sf.baseUrl) || DEFAULT_SF_BASE,
      };
    }
    if (rows.length > 0) {
      throw createAppError(
        `SteadFast is not connected${rows[0]?.name ? ` for "${rows[0].name}"` : ""}. Save the API key and secret in Settings -> Stores.`,
        503,
      );
    }
  } catch (error) {
    if (error && typeof error === "object" && "status" in error) {
      throw error;
    }
  }

  return getSteadfastConfig();
}

export async function resolveIntegrationAvailability(): Promise<{
  wooConfigured: boolean;
  steadfastConfigured: boolean;
  currency: string;
  currencySymbol: string;
  timeZone: string;
  webhookSecret: string | null;
  autoBook: boolean;
}> {
  try {
    const active = await getSelectedStoreRow();
    if (active) {
      const woo = active.woocommerce[0];
      const rows = await getSteadfastRows();
      const sf = rows.find(isUsableSteadfastRow) ?? rows[0];
      return {
        wooConfigured: Boolean(
          woo &&
            woo.status !== "disconnected" &&
            woo.domain &&
            woo.consumerKey &&
            woo.consumerSecret,
        ),
        steadfastConfigured: Boolean(sf && isUsableSteadfastRow(sf)),
        currency: active.currency,
        currencySymbol: active.currencySymbol,
        timeZone: active.timeZone,
        webhookSecret:
          (woo?.webhookSecret ? decryptSecret(woo.webhookSecret) : "") ||
          getWooCommerceWebhookSecret(),
        autoBook: sf ? sf.autoBook : isSteadfastAutoBookEnabled(),
      };
    }
  } catch {
    // Fallback to environment variables when DB is unavailable.
  }

  const { currency, currencySymbol } = getCurrencyDisplay();
  return {
    wooConfigured: getWooCommerceStatus().configured,
    steadfastConfigured: getSteadfastStatus().configured,
    currency,
    currencySymbol,
    timeZone: getStoreTimeZone(),
    webhookSecret: getWooCommerceWebhookSecret(),
    autoBook: isSteadfastAutoBookEnabled(),
  };
}



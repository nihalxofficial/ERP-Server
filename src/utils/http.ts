import { createHash } from "node:crypto";
import { createAppError } from "../middlewares/errorHandler";

const HTML_PATTERN = /<!doctype|<html[\s>]|<\/?body[\s>]|<\/?div[\s>]/i;

function looksLikeHtml(value: string): boolean {
  return HTML_PATTERN.test(value);
}

function cleanMessage(value: unknown, depth = 0): string {
  if (depth > 4) return "";

  if (typeof value === "string") {
    const text = value.trim();
    if (!text || looksLikeHtml(text)) return "";
    return text.length > 300 ? `${text.slice(0, 300)}…` : text;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const message = cleanMessage(item, depth + 1);
      if (message) return message;
    }
    return "";
  }

  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = [
      "message",
      "error",
      "detail",
      "details",
      "reason",
      "title",
      "errors",
      "data",
      "status",
    ];
    for (const key of keys) {
      if (key in record) {
        const message = cleanMessage(record[key], depth + 1);
        if (message) return message;
      }
    }
  }

  return "";
}

function validationDetails(data: unknown): string {
  if (!data || typeof data !== "object" || Array.isArray(data)) return "";

  const errors = (data as Record<string, unknown>).errors;
  if (!errors || typeof errors !== "object" || Array.isArray(errors)) return "";

  const parts: string[] = [];
  for (const [field, value] of Object.entries(
    errors as Record<string, unknown>,
  )) {
    const message = cleanMessage(value);
    if (!message) continue;
    parts.push(`${field.replace(/_/g, " ")}: ${message}`);
    if (parts.length >= 3) break;
  }

  return parts.join(" ");
}

function apiLevelError(
  data: unknown,
): { message: string; status: number } | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;

  const record = data as Record<string, unknown>;
  const status = record.status;
  const failed =
    record.success === false ||
    record.ok === false ||
    (typeof status === "number" && status >= 400) ||
    (typeof status === "string" &&
      /^(error|failed|fail|rejected)$/i.test(status.trim()));

  if (!failed) return null;

  const rawValidation = validationDetails(data);
  const rawClean = cleanMessage(data);
  const combined = rawValidation || rawClean;
  const duplicateInvoice =
    /invoice.*already.*taken|already.*taken.*invoice|duplicate.*invoice/i.test(
      combined,
    )
      ? "SteadFast rejected this invoice because it has already been used on SteadFast. Please enter a different custom invoice."
      : "";
  const message = duplicateInvoice || combined;
  const statusCode =
    typeof status === "number" && status >= 400 ? status : undefined;

  return {
    message: message || "The external service rejected the request.",
    status:
      statusCode && statusCode >= 400 && statusCode < 500 ? statusCode : 502,
  };
}

function fallbackMessage(status: number): string {
  if (status === 401 || status === 403) {
    return "The external service rejected the integration credentials. Check the store settings and reconnect.";
  }
  if (status >= 400 && status < 500) {
    return "The external service rejected the request. Check the entered details and try again.";
  }
  return "The external service is unavailable right now. Please try again.";
}

interface BreakerEntry {
  until: number;
  message: string;
}

const BREAKER_MS = 10 * 60 * 1000;
const externalBreakers = new Map<string, BreakerEntry>();

function headerValue(headers: HeadersInit | undefined, name: string): string {
  if (!headers) return "";
  const lower = name.toLowerCase();
  if (headers instanceof Headers) {
    return headers.get(name) ?? headers.get(lower) ?? "";
  }
  if (Array.isArray(headers)) {
    const found = headers.find(([key]) => key.toLowerCase() === lower);
    return found ? found[1] : "";
  }
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return String(value ?? "");
  }
  return "";
}

function endpointGroupForPath(pathname: string): string {
  const path = pathname.toLowerCase();
  if (path.includes("/fraud_check")) return "fraud_check";
  if (path.includes("/create_order")) return "booking";
  if (path.includes("/status_") || path.includes("/trackings_")) return "tracking";
  if (path.includes("return_request")) return "returns";
  if (path.includes("/payments")) return "payments";
  if (
    path.includes("/parcel_states") ||
    path.includes("/stats") ||
    path.includes("/get_balance")
  ) {
    return "stats";
  }
  if (path.includes("/wp-json/wc/")) return "woocommerce";
  const seg = path.split("/").filter(Boolean)[0] ?? "other";
  return seg;
}

function breakerScopes(url: string, init: RequestInit): {
  authScope: string;
  rateScope: string;
} {
  let host = "external";
  let pathname = "/";
  try {
    const parsed = new URL(url);
    host = parsed.host.toLowerCase();
    pathname = parsed.pathname;
  } catch {
    // Keep fallback host/path for malformed URLs.
  }

  const rawKey =
    headerValue(init.headers, "Api-Key") ||
    headerValue(init.headers, "Authorization") ||
    "anon";
  const keyHash = createHash("sha256")
    .update(rawKey)
    .digest("hex")
    .slice(0, 12);
  const service = pathname.toLowerCase().includes("/wp-json/wc/")
    ? "woo"
    : headerValue(init.headers, "Api-Key")
      ? "steadfast"
      : host;
  const authScope = `${service}:${host}:${keyHash}`;
  const rateScope = `${authScope}:${endpointGroupForPath(pathname)}`;
  return { authScope, rateScope };
}

function activeBreaker(scope: string): BreakerEntry | null {
  const entry = externalBreakers.get(scope);
  if (!entry) return null;
  if (Date.now() >= entry.until) {
    externalBreakers.delete(scope);
    return null;
  }
  return entry;
}

export function resetExternalBreaker(scope?: string): void {
  if (scope) {
    externalBreakers.delete(scope);
    return;
  }
  externalBreakers.clear();
}

export async function serverFetch<T>(
  url: string,
  init: RequestInit = {},
): Promise<T> {
  const { authScope, rateScope } = breakerScopes(url, init);
  const blocked = activeBreaker(authScope) ?? activeBreaker(rateScope);
  if (blocked) {
    throw createAppError(
      blocked.message ||
        "External service key check required. Calls are paused after an authentication or lockout failure.",
      503,
    );
  }

  const response = await fetch(url, {
    ...init,
    cache: "no-store",
    signal: AbortSignal.timeout(30_000),
  });

  if (response.status === 401) {
    let pathname = "/";
    try {
      pathname = new URL(url).pathname;
    } catch {
      // Keep fallback pathname.
    }
    const group = endpointGroupForPath(pathname);
    // SteadFast returns HTTP 401 for "not found" lookups as well as bad
    // credentials. Those resource lookups must not pause unrelated endpoints
    // such as /get_balance and /stats for the next 10 minutes.
    if (!["tracking", "returns", "payments"].includes(group)) {
      externalBreakers.set(authScope, {
        until: Date.now() + BREAKER_MS,
        message:
          "External service key check required. Calls with this API key are paused for 10 minutes after an authentication failure. Fix the key and test the connection.",
      });
    }
  } else if (response.status === 429) {
    externalBreakers.set(rateScope, {
      until: Date.now() + BREAKER_MS,
      message:
        "External service rate limit reached for this endpoint group. Calls to this group are paused for 10 minutes; other endpoints remain active.",
    });
  }

  const rawBody = await response.text().catch(() => "");
  let data: unknown = null;
  if (rawBody.trim()) {
    try {
      data = JSON.parse(rawBody) as unknown;
    } catch {
      data = rawBody;
    }
  }

  if (!response.ok) {
    const rawMessage = cleanMessage(data);
    const generic = /given data was invalid/i.test(rawMessage);
    const skuMessage = /invalid or duplicated sku/i.test(rawMessage)
      ? "This SKU is already in use by another product or variation. Use a unique SKU or leave it blank."
      : "";
    const message =
      validationDetails(data) ||
      skuMessage ||
      (generic ? "" : rawMessage) ||
      fallbackMessage(response.status);
    const status =
      response.status === 401 || response.status === 403
        ? 502
        : response.status >= 400 && response.status < 500
          ? response.status
          : 502;
    throw createAppError(message, status);
  }

  const rejected = apiLevelError(data);
  if (rejected) {
    throw createAppError(rejected.message, rejected.status);
  }

  resetExternalBreaker(authScope);
  resetExternalBreaker(rateScope);
  return data as T;
}

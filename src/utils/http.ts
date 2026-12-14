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

let externalBreakerUntil = 0;
let externalBreakerMessage = "";

export function resetExternalBreaker(): void {
  externalBreakerUntil = 0;
  externalBreakerMessage = "";
}

export async function serverFetch<T>(
  url: string,
  init: RequestInit = {},
): Promise<T> {
  if (Date.now() < externalBreakerUntil) {
    throw createAppError(
      externalBreakerMessage ||
        "External service key check required. Calls are paused after an authentication or lockout failure.",
      503,
    );
  }

  const response = await fetch(url, {
    ...init,
    cache: "no-store",
    signal: AbortSignal.timeout(30_000),
  });

  if (response.status === 401 || response.status === 429) {
    externalBreakerUntil = Date.now() + 10 * 60 * 1000;
    externalBreakerMessage =
      "External service key check required. Calls are paused for 10 minutes after an authentication or lockout failure. Fix the key and test the connection.";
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

  resetExternalBreaker();
  return data as T;
}

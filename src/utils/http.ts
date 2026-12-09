import { createAppError } from "../middlewares/errorHandler";

export async function serverFetch<T>(
  url: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await fetch(url, {
    ...init,
    cache: "no-store",
    signal: AbortSignal.timeout(30_000),
  });

  const data = (await response.json().catch(() => null)) as unknown;

  if (!response.ok) {
    const rawMessage =
      data && typeof data === "object" && "message" in data
        ? String(data.message).trim()
        : "";
    const status =
      response.status === 401 || response.status === 403
        ? 502
        : response.status >= 400 && response.status < 500
          ? response.status
          : 502;
    const message = /invalid or duplicated sku/i.test(rawMessage)
      ? "This SKU is already in use by another product or variation. Use a unique SKU or leave it blank."
      : rawMessage || `Request failed (HTTP ${response.status}).`;
    throw createAppError(message, status);
  }

  return data as T;
}

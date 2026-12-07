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
    const message =
      data && typeof data === "object" && "message" in data
        ? String(data.message)
        : "";
    const status =
      response.status >= 400 && response.status < 500 ? response.status : 502;
    throw createAppError(
      `HTTP ${response.status}${message ? `: ${message}` : ""}`,
      status,
    );
  }

  return data as T;
}

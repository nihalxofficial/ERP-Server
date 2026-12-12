import { AsyncLocalStorage } from "node:async_hooks";

interface RequestContext {
  storeId?: number;
  role?: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

export function runWithStore<T>(
  storeId: number | undefined,
  fn: () => T,
  role?: string,
): T {
  return storage.run({ storeId, role }, fn);
}

export function getContextStoreId(): number | undefined {
  return storage.getStore()?.storeId;
}

export function getContextRole(): string | undefined {
  return storage.getStore()?.role;
}

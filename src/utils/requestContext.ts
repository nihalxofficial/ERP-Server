import { AsyncLocalStorage } from "node:async_hooks";

interface RequestContext {
  storeId?: number;
}

const storage = new AsyncLocalStorage<RequestContext>();

export function runWithStore<T>(storeId: number | undefined, fn: () => T): T {
  return storage.run({ storeId }, fn);
}

export function getContextStoreId(): number | undefined {
  return storage.getStore()?.storeId;
}

export function toPaisa(value: unknown): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.round(number * 100);
}

export function fromPaisa(paisa: number): number {
  return Math.round(paisa) / 100;
}

export interface CodSource {
  total?: string | number | null;
  date_paid?: string | null;
  payment_method?: string | null;
  refunds?: Array<{ total?: string | number | null }> | null;
  meta_data?: Array<{ key?: string; value?: unknown }> | null;
}

export function orderCodCapPaisa(order: CodSource): number {
  const overrideMeta = (order.meta_data ?? []).find(
    (item) => item?.key === "_erp_cod_amount",
  );
  if (overrideMeta && overrideMeta.value !== undefined && overrideMeta.value !== null && String(overrideMeta.value).trim() !== "") {
    const overrideNum = Number(overrideMeta.value);
    if (Number.isFinite(overrideNum) && overrideNum >= 0) {
      return toPaisa(overrideNum);
    }
  }
  const total = toPaisa(order.total);
  const refunded = (order.refunds ?? []).reduce(
    (sum, refund) => sum + Math.abs(toPaisa(refund?.total)),
    0,
  );
  const paid = Boolean(order.date_paid);
  const cap = paid ? 0 : Math.max(0, total - refunded);
  const method = (order.payment_method ?? "").toLowerCase();
  return method === "cod" || method === "" ? cap : 0;
}

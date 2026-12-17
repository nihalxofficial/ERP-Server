import type { WooOrder } from "../types";

export function metaText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) {
    return value
      .map((entry) => String(entry ?? "").trim())
      .filter(Boolean)
      .join(", ");
  }
  if (typeof value === "object") {
    try {
      return JSON.stringify(value);
    } catch {
      return "";
    }
  }
  return String(value).trim();
}

export function sizeFromMeta(
  entries?: Array<{ key?: unknown; value: unknown }>,
): string {
  if (!entries || entries.length === 0) return "";
  const keys = entries.map((entry) => String(entry.key ?? "").trim());
  const preferred = keys.findIndex((key) =>
    /^(size|billing_size|shipping_size|_billing_size|pa_size|attribute_pa_size|product_size)$/i.test(
      key,
    ),
  );
  if (preferred >= 0) {
    const value = metaText(entries[preferred].value);
    if (value) return value;
  }
  for (const entry of entries) {
    if (!/size/i.test(String(entry.key ?? ""))) continue;
    const value = metaText(entry.value);
    if (value) return value;
  }
  return "";
}

export function lineItemSize(item: {
  meta_data?: Array<{ key: string; value: unknown }>;
}): string {
  return sizeFromMeta(item.meta_data);
}

export function summarizeOrderForCourier(order: WooOrder): {
  productName: string;
  size: string;
} {
  const items = order.line_items ?? [];
  const orderMetaSize = sizeFromMeta(order.meta_data);
  const sizes = Array.from(
    new Set(
      [
        ...items.map((item) => lineItemSize(item) || orderMetaSize),
        ...(orderMetaSize ? [orderMetaSize] : []),
      ].filter((size) => Boolean(size)),
    ),
  );
  const productMeta = (order.meta_data ?? []).find(
    (entry) => entry.key === "_erp_product_name",
  );
  const productName =
    metaText(productMeta?.value) ||
    items
      .map((item) => String(item.name ?? "").trim())
      .filter(Boolean)
      .join(", ");

  return { productName, size: sizes.join(", ") };
}

export function orderItemDescription(order: WooOrder): string {
  const { productName, size } = summarizeOrderForCourier(order);
  return [productName, size ? `Size: ${size}` : ""]
    .filter(Boolean)
    .join(" · ")
    .slice(0, 200);
}

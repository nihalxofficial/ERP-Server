import type { WooOrder } from "../types";
import {
  metaText,
  normalizeSize,
  resolveOrderLineSize,
  sizeFromMeta,
  type SizeMetaEntry,
} from "./size-resolver";

export { metaText, sizeFromMeta };

export function lineItemSize(
  item: {
    variation_id?: number;
    meta_data?: Array<{ key: string; value: unknown; display_key?: string; display_value?: unknown }>;
  },
  orderMeta?: SizeMetaEntry[],
  totalLineItems?: number,
  lineItemIndex?: number,
): string {
  const resolved = resolveOrderLineSize({
    lineItem: item,
    orderMeta,
    totalLineItems,
    lineItemIndex,
  });
  return resolved.needsReview ? "" : normalizeSize(resolved.size);
}

export function summarizeOrderForCourier(order: WooOrder): {
  productName: string;
  size: string;
} {
  const items = order.line_items ?? [];
  const sizes = Array.from(
    new Set(
      items
        .map((item, index) =>
          lineItemSize(item, order.meta_data, items.length, index),
        )
        .filter((size) => Boolean(size)),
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

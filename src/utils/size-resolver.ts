import type { WooOrder, WooOrderMeta } from "../types";

export const SIZE_NEEDS_REVIEW = "needs review";

export type SizeSource =
  | "line_meta"
  | "variation"
  | "order_meta"
  | "unsized"
  | "needs_review";

export interface ResolvedSize {
  size: string;
  source: SizeSource;
  needsReview: boolean;
}

export interface SizeMetaEntry {
  key?: unknown;
  display_key?: unknown;
  value?: unknown;
  display_value?: unknown;
}

const PREFERRED_SIZE_KEY =
  /^(size|billing_size|shipping_size|_billing_size|pa_size|attribute_pa_size|product_size|select size|choose size|your size)$/i;

const SIZE_ALIASES: Record<string, string> = {
  xxs: "XXS",
  xs: "XS",
  s: "S",
  m: "M",
  l: "L",
  xl: "XL",
  xxl: "2XL",
  "2xl": "2XL",
  xxxl: "3XL",
  "3xl": "3XL",
  xxxxl: "4XL",
  "4xl": "4XL",
  xxxxxl: "5XL",
  "5xl": "5XL",
  "6xl": "6XL",
};

const SIZE_PREFIX_PATTERN =
  /^(?:size\s*[:\-]?\s*)?(xxs|xs|s|m|l|xl|xxl|xxxl|xxxxl|xxxxxl|[2-6]xl)(?=$|[\s\-–—(|])/i;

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

export function normalizeSize(raw: unknown): string {
  const cleaned = metaText(raw).replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  const match = SIZE_PREFIX_PATTERN.exec(cleaned);
  if (match) {
    const token = match[1].toLowerCase();
    const alias = SIZE_ALIASES[token];
    if (alias) return alias;
  }
  return cleaned;
}

function entryKeys(entry: SizeMetaEntry): string[] {
  return [
    String(entry.key ?? "").trim(),
    String(entry.display_key ?? "").trim(),
  ].filter(Boolean);
}

function entryValue(entry: SizeMetaEntry): string {
  const display = normalizeSize(entry.display_value);
  if (display) return display;
  return normalizeSize(entry.value);
}

export function sizeFromMeta(entries?: SizeMetaEntry[]): string {
  if (!entries || entries.length === 0) return "";

  for (const entry of entries) {
    const keys = entryKeys(entry);
    if (keys.some((key) => PREFERRED_SIZE_KEY.test(key))) {
      const value = entryValue(entry);
      if (value) return value;
    }
  }

  for (const entry of entries) {
    const keys = entryKeys(entry);
    if (keys.some((key) => /^_erp_/i.test(key))) continue;
    if (keys.some((key) => /size/i.test(key))) {
      const value = entryValue(entry);
      if (value) return value;
    }
  }

  return "";
}

export interface VariationAttribute {
  id?: number;
  name?: string;
  slug?: string;
  option?: string;
}

export function sizeFromVariationAttributes(
  attributes?: VariationAttribute[],
): string {
  if (!attributes || attributes.length === 0) return "";

  for (const attr of attributes) {
    const name = String(attr.name ?? "").trim();
    const slug = String(attr.slug ?? "").trim();
    if (
      PREFERRED_SIZE_KEY.test(name) ||
      PREFERRED_SIZE_KEY.test(slug) ||
      /size/i.test(name) ||
      /size/i.test(slug)
    ) {
      const option = normalizeSize(attr.option);
      if (option) return option;
    }
  }

  return "";
}

export function resolveOrderLineSize(params: {
  lineItem: {
    product_id?: number;
    variation_id?: number;
    meta_data?: Array<WooOrderMeta | SizeMetaEntry>;
  };
  orderMeta?: Array<WooOrderMeta | SizeMetaEntry>;
  totalLineItems?: number;
  lineItemIndex?: number;
  isMainItem?: boolean;
  variationAttributes?: VariationAttribute[];
  productHasSizes?: boolean;
}): ResolvedSize {
  // 1. Line meta (including display_key / display_value)
  const fromLine = sizeFromMeta(params.lineItem.meta_data as SizeMetaEntry[]);
  if (fromLine) {
    return { size: fromLine, source: "line_meta", needsReview: false };
  }

  // 2. Variation attributes by variation_id
  if ((params.lineItem.variation_id ?? 0) > 0) {
    const fromVariation = sizeFromVariationAttributes(
      params.variationAttributes,
    );
    if (fromVariation) {
      return { size: fromVariation, source: "variation", needsReview: false };
    }
  }

  // 3. Order meta (`_billing_size`) applies to the main product only.
  // The main product is the first line item; bump/upsell items never reuse it.
  const totalLineItems = Math.max(1, params.totalLineItems ?? 1);
  const isMainItem =
    params.isMainItem ??
    (params.lineItemIndex !== undefined
      ? params.lineItemIndex === 0
      : totalLineItems === 1);
  if (isMainItem) {
    const fromOrder = sizeFromMeta(params.orderMeta as SizeMetaEntry[]);
    if (fromOrder) {
      return { size: fromOrder, source: "order_meta", needsReview: false };
    }
  }

  // 4. Fallback: "needs review" when a size is expected, else unsized ("")
  const expectsSize =
    params.productHasSizes === true || (params.lineItem.variation_id ?? 0) > 0;
  if (expectsSize) {
    return {
      size: SIZE_NEEDS_REVIEW,
      source: "needs_review",
      needsReview: true,
    };
  }

  return { size: "", source: "unsized", needsReview: false };
}

export function resolveAllOrderLineSizes(
  order: WooOrder,
  options?: {
    variationAttributesById?: Map<number, VariationAttribute[]>;
    sizedProductIds?: Set<number>;
  },
): Array<{
  lineItemId: number;
  productId: number;
  variationId: number;
  name: string;
  sku: string;
  quantity: number;
  resolved: ResolvedSize;
}> {
  const lineItems = order.line_items ?? [];
  return lineItems.map((item, index) => {
    const variationId = Number(item.variation_id) || 0;
    const productId = Number(item.product_id) || 0;
    const resolved = resolveOrderLineSize({
      lineItem: item,
      orderMeta: order.meta_data,
      totalLineItems: lineItems.length,
      lineItemIndex: index,
      isMainItem: index === 0,
      variationAttributes:
        variationId > 0
          ? options?.variationAttributesById?.get(variationId)
          : undefined,
      productHasSizes:
        options?.sizedProductIds !== undefined
          ? options.sizedProductIds.has(productId)
          : variationId > 0
            ? true
            : undefined,
    });
    return {
      lineItemId: Number(item.id) || index + 1,
      productId,
      variationId,
      name: String(item.name ?? `Product #${productId}`),
      sku: String(item.sku ?? ""),
      quantity: Number(item.quantity) || 0,
      resolved,
    };
  });
}

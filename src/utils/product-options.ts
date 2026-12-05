import type {
  ProductSortKey,
  ProductStockFilter,
  ProductTypeFilter,
  WooProductStatus,
} from "../types";

const PRODUCT_STOCK_OPTIONS: Array<{
  value: ProductStockFilter;
  label: string;
}> = [
  { value: "all", label: "All stock" },
  { value: "instock", label: "In stock" },
  { value: "low", label: "Low stock" },
  { value: "outofstock", label: "Out of stock" },
];

const PRODUCT_TYPE_OPTIONS: Array<{
  value: ProductTypeFilter;
  label: string;
}> = [
  { value: "all", label: "All types" },
  { value: "simple", label: "Simple" },
  { value: "variable", label: "Variable" },
];

const PRODUCT_SORT_OPTIONS: Array<{
  value: ProductSortKey;
  label: string;
}> = [
  { value: "date-desc", label: "Newest first" },
  { value: "date-asc", label: "Oldest first" },
  { value: "name-asc", label: "Name A–Z" },
  { value: "name-desc", label: "Name Z–A" },
  { value: "price-asc", label: "Price low to high" },
  { value: "price-desc", label: "Price high to low" },
];

const PRODUCT_STATUS_OPTIONS: Array<{
  value: WooProductStatus;
  label: string;
}> = [
  { value: "publish", label: "Published" },
  { value: "draft", label: "Draft" },
  { value: "pending", label: "Pending" },
  { value: "private", label: "Private" },
];

export const LOW_STOCK_FALLBACK = 2;

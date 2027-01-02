import type { DashboardRangeKey, MetricSource, MetricTone } from "./index";

export type OrderMetricKey = "total" | "pending" | "confirmed" | "cancelled";

export interface OrderMetric {
  key: OrderMetricKey;
  label: string;
  tone: MetricTone;
  source: MetricSource;
  value: number | null;
  note: string;
}

export interface FinancialMetric {
  label: "Revenue" | "Gross Profit" | "Net Profit" | "Receivable";
  amount: number | null;
  subtitle: string;
  note: string;
  source: MetricSource;
  partial?: boolean;
}

export interface SalesPoint {
  label: string;
  amount: number;
}

export type SalesPeriod = "daily" | "weekly" | "monthly";

export interface TopProduct {
  id: number;
  name: string;
  quantity: number;
  revenue: number;
}

export interface RecentOrder {
  id: number;
  number: string;
  customer: string;
  status: string;
  total: number;
  date: string;
  dateLabel: string;
}

export interface TopCustomer {
  key: string;
  name: string;
  orders: number;
  spend: number;
}

export interface StockHealth {
  totalProducts: number;
  lowStock: number;
  outOfStock: number;
}

export interface OrderStatusTotal {
  slug: string;
  name: string;
  total: number;
}

export interface AnomalousWooOrder {
  orderId: number;
  orderNumber: string;
  period?: string;
  quantity: number;
  total: number;
  reason: string;
}

export interface SalesReport {
  totalSales: number;
  totalOrders: number;
  totals: Record<string, { sales: number; orders: number }>;
  excludedOrders?: AnomalousWooOrder[];
}

export interface WooOrderMeta {
  key: string;
  value: unknown;
}

interface WooOrderLineItem {
  id?: number;
  product_id: number;
  variation_id?: number;
  name?: string;
  sku?: string;
  price?: string;
  subtotal?: string;
  quantity: number;
  total: string;
  meta_data?: WooOrderMeta[];
}

export type WooProductType = "simple" | "variable" | "grouped" | "external";
export type WooProductStatus = "draft" | "pending" | "private" | "publish";

interface WooProductAttribute {
  id?: number;
  name: string;
  position?: number;
  visible?: boolean;
  variation?: boolean;
  options: string[];
}

interface WooProductVariationAttribute {
  id?: number;
  name: string;
  option: string;
}

export interface WooProduct {
  id: number;
  name?: string;
  sku?: string;
  type?: WooProductType;
  status?: WooProductStatus;
  description?: string;
  short_description?: string;
  price?: string;
  regular_price?: string;
  sale_price?: string;
  stock_status?: string;
  stock_quantity?: number | null;
  manage_stock?: boolean;
  low_stock_amount?: number | null;
  date_created?: string;
  parent_id?: number;
  attributes?: WooProductAttribute[];
  categories?: Array<{ id: number; name?: string }>;
  variations?: number[];
  images?: Array<{ id?: number; src: string; name?: string; alt?: string }>;
  meta_data?: WooOrderMeta[];
  cost_of_goods_sold?: {
    values?: Array<{ defined_value?: number | string }>;
  };
}

export interface WooProductVariation {
  id: number;
  parent_id: number;
  sku?: string;
  status?: WooProductStatus;
  price?: string;
  regular_price?: string;
  sale_price?: string;
  manage_stock?: boolean;
  stock_quantity?: number | null;
  stock_status?: string;
  image?: { id?: number; src?: string } | null;
  attributes: WooProductVariationAttribute[];
}

export type ProductStockFilter = "all" | "low" | "outofstock" | "instock";
export type ProductTypeFilter = "all" | "simple" | "variable";
export type ProductSortKey =
  | "date-desc"
  | "date-asc"
  | "name-asc"
  | "name-desc"
  | "price-asc"
  | "price-desc";

export interface ProductListFilters {
  q: string;
  page: number;
  stock: ProductStockFilter;
  type: ProductTypeFilter;
  sort: ProductSortKey;
}

export interface ProductSizeStock {
  size: string;
  stock: number;
  cost: number;
}

export interface ProductListItem {
  id: number;
  name: string;
  sku: string;
  type: WooProductType;
  status: WooProductStatus;
  price: number;
  stockQuantity: number | null;
  stockStatus: string;
  manageStock: boolean;
  lowStockAmount: number | null;
  isSized?: boolean;
  sizeStocks?: ProductSizeStock[];
  attributes: string[];
  variationCount: number;
  image: string;
  dateCreated: string;
}

export interface WooProductCategory {
  id: number;
  name: string;
  slug: string;
  parent: number;
  description: string;
  count: number;
  image?: { src: string } | null;
}

export interface ProductCategoryCreateInput {
  name: string;
  parent?: number;
  description?: string;
  imageUrl?: string;
}

export interface ProductCategoryUpdateInput {
  name?: string;
  parent?: number;
  description?: string;
  imageUrl?: string;
}

export interface ProductDetail extends ProductListItem {
  description: string;
  shortDescription: string;
  images: string[];
  regularPrice: number;
  salePrice: number;
  categories: string[];
  categoryIds: number[];
  attributeOptions: Array<{ name: string; options: string[] }>;
  variations: WooProductVariation[];
}

export interface ProductVariationInput {
  attributes?: WooProductVariationAttribute[];
  sku?: string;
  status?: WooProductStatus;
  regularPrice?: string;
  salePrice?: string;
  manageStock?: boolean;
  stockQuantity?: number;
  lowStockAmount?: number;
  imageUrl?: string;
  imageId?: number | null;
}

export interface ProductStats {
  total: number;
  inStock: number;
  outOfStock: number;
  variable: number;
}

export interface ProductsPageData {
  products: ProductListItem[];
  filters: ProductListFilters;
  page: number;
  perPage: number;
  totalPages: number;
  totalResults: number;
  stats: ProductStats;
  currencySymbol: string;
  warnings: string[];
}

interface ProductVariantCreateInput {
  attributes: WooProductVariationAttribute[];
  sku?: string;
  regularPrice?: string;
  salePrice?: string;
  manageStock?: boolean;
  stockQuantity: number;
  lowStockAmount?: number;
  imageUrl?: string;
  imageId?: number | null;
}

export interface ProductCreateInput {
  name: string;
  sku?: string;
  type: "simple" | "variable";
  status: WooProductStatus;
  regularPrice?: string;
  salePrice?: string;
  manageStock: boolean;
  stockQuantity?: number;
  lowStockAmount?: number;
  description?: string;
  imageUrl?: string;
  imageId?: number | null;
  categoryIds?: number[];
  attributes?: WooProductAttribute[];
  variants?: ProductVariantCreateInput[];
}

export interface ProductUpdateInput {
  name?: string;
  sku?: string;
  type?: "simple" | "variable";
  status?: WooProductStatus;
  regularPrice?: string;
  salePrice?: string;
  manageStock?: boolean;
  stockQuantity?: number;
  lowStockAmount?: number;
  description?: string;
  imageUrl?: string;
  imageId?: number | null;
  categoryIds?: number[];
  attributes?: WooProductAttribute[];
}

export interface ProductBulkStockInput {
  ids: number[];
  action: "set" | "add" | "subtract";
  quantity: number;
  size?: string;
  note?: string;
}

type CustomerFilterKey = "all" | "repeat" | "cancelled" | "single";

type CustomerSortKey =
  | "recent"
  | "orders-desc"
  | "spent-desc"
  | "cancelled-desc";

export interface CustomerListFilters {
  q: string;
  page: number;
  filter: CustomerFilterKey;
  sort: CustomerSortKey;
}

export interface CustomerListItem {
  id: string;
  name: string;
  phone: string;
  email: string;
  city: string;
  address: string;
  ordersCount: number;
  cancelledCount: number;
  totalSpent: number;
  lastOrderDate: string;
  lastOrderId: number | null;
}

export interface CustomerStats {
  totalCustomers: number;
  repeatCustomers: number;
  totalOrders: number;
  customersWithCancellations: number;
}

export interface CustomersPageData {
  customers: CustomerListItem[];
  filters: CustomerListFilters;
  page: number;
  perPage: number;
  totalPages: number;
  totalResults: number;
  stats: CustomerStats;
  currencySymbol: string;
  warnings: string[];
}

export interface CustomerOrderSummary {
  id: number;
  number: string;
  status: string;
  dateCreated: string;
  total: number;
  itemsCount: number;
  paymentMethod: string;
}

interface CustomerFraudScore {
  deliveryRatio: number | null;
  cancellationRatio: number | null;
  totalReports: number;
  volumeBand?: string;
}

export interface CustomerDetail {
  customer: CustomerListItem;
  orders: CustomerOrderSummary[];
  cancelledOrders: CustomerOrderSummary[];
  fraudScore: CustomerFraudScore | null;
  currencySymbol: string;
  insights: CustomerInsights;
}

export interface CustomerInsights {
  assignedEmployee: { id: string; name: string } | null;
  averageOrderValue: number;
  firstOrderDate: string | null;
  lastOrderDate: string | null;
  daysSinceLastOrder: number | null;
  repeat: boolean;
  refundedTotal: number;
  codCount: number;
  prepaidCount: number;
  statusCounts: {
    completed: number;
    processing: number;
    pending: number;
    cancelled: number;
    other: number;
  };
  preferredPaymentMethod: string;
  topProducts: Array<{ name: string; quantity: number; revenue: number }>;
}

export interface ProductBulkStatusResult {
  updated: number[];
  failed: Array<{ id: number; error: string }>;
}

export interface ProductStockAdjustmentInput {
  direction: "in" | "out" | "set";
  quantity: number;
  variationId?: number;
  size?: string;
  note?: string;
}

export interface ProductCreateResult {
  product: WooProduct;
  variationsCreated: number;
  warnings: string[];
}

interface WooOrderBilling {
  first_name?: string;
  last_name?: string;
  email?: string;
  company?: string;
  phone?: string;
  address_1?: string;
  address_2?: string;
  city?: string;
  state?: string;
  postcode?: string;
  country?: string;
}

export interface WooOrder {
  id: number;
  number?: string;
  status: string;
  date_created: string;
  date_paid?: string | null;
  date_completed?: string | null;
  total: string;
  subtotal?: string;
  discount_total?: string;
  shipping_total?: string;
  payment_method?: string;
  payment_method_title?: string;
  transaction_id?: string;
  customer_note?: string;
  currency?: string;
  billing?: WooOrderBilling;
  shipping?: WooOrderBilling;
  meta_data?: WooOrderMeta[];
  line_items?: WooOrderLineItem[];
  refunds?: Array<{
    id?: number;
    total?: string | number;
    date_created?: string;
    line_items?: Array<{
      product_id?: number;
      variation_id?: number;
      refund_total?: string | number;
      total?: string | number;
    }>;
  }>;
}

export interface WooOrderNote {
  id: number;
  note: string;
  date_created: string;
  customer_note: boolean;
}

type WooOrderStatus =
  | "pending"
  | "processing"
  | "on-hold"
  | "completed"
  | "cancelled"
  | "refunded"
  | "failed"
  | "trash";

export interface OrderListItem {
  id: number;
  number: string;
  customer: string;
  email: string;
  phone: string;
  status: string;
  total: number;
  items: number;
  date: string;
  dateLabel: string;
  paymentMethod: string;
  city: string;
  assigneeName?: string;
  courierConsignmentId?: string | null;
  courierTrackingCode?: string | null;
  isDuplicate?: boolean;
  duplicateCount?: number;
}

export interface OrderLineItemView {
  id: number;
  name: string;
  sku: string;
  size: string;
  quantity: number;
  price: number;
  subtotal: number;
  total: number;
}

export interface OrderNoteView {
  id: number;
  note: string;
  dateLabel: string;
  customerNote: boolean;
}

export interface OrderDetail {
  id: number;
  number: string;
  status: string;
  total: number;
  codCap: number;
  subtotal: number;
  shippingTotal: number;
  discountTotal: number;
  refundedTotal: number;
  paid: boolean;
  currency: string;
  currencySymbol: string;
  dateLabel: string;
  datePaidLabel: string;
  dateCompletedLabel: string;
  customerName: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  company: string;
  address: string;
  address1: string;
  address2: string;
  city: string;
  state: string;
  postcode: string;
  country: string;
  paymentMethod: string;
  paymentMethodId: string;
  transactionId: string;
  customerNote: string;
  productName: string;
  invoice: string;
  size: string;
  courier: {
    consignmentId: string;
    trackingCode: string;
    status: string;
  };
  items: OrderLineItemView[];
  notes: OrderNoteView[];
}

export interface OrderActivityItem {
  id: number;
  orderId: number;
  action: string;
  detail: string | null;
  actorId: string | null;
  actorName: string | null;
  createdAt: string;
}

export interface OrderAssignmentItem {
  id: number;
  orderId: number;
  assigneeId: string;
  assigneeName: string | null;
  status: string;
  note: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OrderStats {
  totalOrders: number;
  totalRevenue: number;
  averageOrderValue: number;
  statusTotals: OrderStatusTotal[];
  rangeLabel: string;
  startDate: string;
  endDate: string;
  updatedAt: string;
}

export type OrderSortKey =
  | "date-desc"
  | "date-asc"
  | "id-desc"
  | "id-asc"
  | "modified-desc";

export interface OrderListFilters {
  status: string;
  search: string;
  page: number;
  range: DashboardRangeKey;
  sort: OrderSortKey;
}

export interface OrderListPageData {
  orders: OrderListItem[];
  page: number;
  perPage: number;
  hasMore: boolean;
  totalPages: number;
  totalResults: number;
  stats: OrderStats;
  currencySymbol: string;
  filters: OrderListFilters;
  warnings: string[];
}

export interface OrderUpdateInput {
  status?: WooOrderStatus;
  name?: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  company?: string;
  address?: string;
  address2?: string;
  city?: string;
  state?: string;
  postcode?: string;
  country?: string;
  codAmount?: number;
  productName?: string;
  invoice?: string;
  customerNote?: string;
}

export interface OrderNoteInput {
  note: string;
  customerNote?: boolean;
  actorId?: string;
  actorName?: string;
  actorRole?: string;
}

export interface OrderBulkUpdateInput {
  ids: number[];
  status: WooOrderStatus;
}

export interface OrderBulkResult {
  updated: number[];
  failed: Array<{ id: number; error: string }>;
  booked: number[];
  bookingErrors: Array<{ id: number; error: string }>;
}

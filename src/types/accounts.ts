export type AccountsRangeKey =
  | "today"
  | "7days"
  | "30days"
  | "90days"
  | "6months"
  | "1year"
  | "all";

interface AccountsRange {
  key: AccountsRangeKey;
  label: string;
  startDate: string;
  endDate: string;
}

export interface AccountsMonthRow {
  key: string;
  label: string;
  orders: number;
  revenue: number;
  cost: number;
  profit: number;
}

export interface ProductProfitRow {
  productId: number;
  name: string;
  quantity: number;
  revenue: number;
  cost: number;
  profit: number | null;
  costKnown: boolean;
}

export interface AccountsPayout {
  id: string;
  amount: number;
  method: string;
  parcels: number | null;
  storeParcels?: number;
  storeCod?: number;
  unmatchedParcels?: number;
  charges?: number;
  netTotal?: number;
  dateLabel: string;
}

export interface AccountsPaymentParcel {
  consignmentId: string;
  invoice: string;
  trackingCode: string;
  amount: number;
  status: string;
}

export interface AccountsPaymentDetail {
  id: string;
  storeId?: number | null;
  storeName?: string;
  amount: number;
  dueBills?: number;
  paidBills?: number;
  charges?: number;
  netTotal?: number;
  storeCod?: number;
  storeParcelCount?: number;
  method: string;
  status: string;
  dateLabel: string;
  parcels: AccountsPaymentParcel[];
}

export interface AccountsData {
  storeId?: number | null;
  storeName?: string;
  lastSyncedAt?: string | null;
  currencySymbol: string;
  range: AccountsRange;
  revenue: number;
  orders: number;
  averageOrderValue: number;
  productRevenue: number;
  cogs: number;
  costedRevenue: number;
  grossProfit: number;
  expensesTotal: number;
  returnCharges: number;
  netProfit: number;
  payoutReceived: number;
  receivable: number;
  coverage: number;
  monthly: AccountsMonthRow[];
  productRows: ProductProfitRow[];
  missingCostProducts: number;
  balance: number | null;
  codInTransit: number;
  payouts: AccountsPayout[];
  payoutsTotal: number;
  payoutsCount?: number;
  payoutsPage?: number;
  payoutsTotalPages?: number;
  payoutsTotalAmount?: number;
  ordersScanned: number;
  ordersTruncated: boolean;
  warnings: string[];
  notes: string[];
}

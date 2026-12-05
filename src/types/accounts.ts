export type AccountsRangeKey =
  | "7days"
  | "30days"
  | "90days"
  | "6months"
  | "1year";

export interface AccountsRange {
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
  dateLabel: string;
}

export interface AccountsData {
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
  coverage: number;
  monthly: AccountsMonthRow[];
  productRows: ProductProfitRow[];
  missingCostProducts: number;
  balance: number | null;
  codInTransit: number;
  payouts: AccountsPayout[];
  payoutsTotal: number;
  ordersScanned: number;
  ordersTruncated: boolean;
  warnings: string[];
  notes: string[];
}

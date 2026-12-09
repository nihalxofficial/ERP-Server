const CURRENCY_SYMBOLS: Record<string, string> = {
  BDT: "৳",
  USD: "$",
  EUR: "€",
  GBP: "£",
  INR: "₹",
};

const WOOCOMMERCE_KEYS = [
  "WOOCOMMERCE_STORE_URL",
  "WOOCOMMERCE_CONSUMER_KEY",
  "WOOCOMMERCE_CONSUMER_SECRET",
] as const;

const STEADFAST_KEYS = [
  "STEADFAST_API_KEY",
  "STEADFAST_SECRET_KEY",
] as const;

export interface IntegrationStatus {
  configured: boolean;
  missing: string[];
}

export interface WooCommerceConfig {
  storeUrl: string;
  consumerKey: string;
  consumerSecret: string;
  currency: string;
  currencySymbol: string;
  timeZone: string;
}

export interface SteadfastConfig {
  apiKey: string;
  secretKey: string;
  baseUrl: string;
}

function read(name: string): string | undefined {
  const value = process.env[name];
  return value && value.trim() !== "" ? value.trim() : undefined;
}

export function getWooCommerceStatus(): IntegrationStatus {
  const missing = WOOCOMMERCE_KEYS.filter((key) => !read(key));
  return { configured: missing.length === 0, missing };
}

export function getWooCommerceConfig(): WooCommerceConfig {
  const status = getWooCommerceStatus();

  if (!status.configured) {
    throw new Error(
      `WooCommerce is not configured. Missing: ${status.missing.join(", ")}.`,
    );
  }

  const currency = (read("WOOCOMMERCE_CURRENCY") ?? "BDT").toUpperCase();

  return {
    storeUrl: (read("WOOCOMMERCE_STORE_URL") ?? "").replace(/\/+$/, ""),
    consumerKey: read("WOOCOMMERCE_CONSUMER_KEY") ?? "",
    consumerSecret: read("WOOCOMMERCE_CONSUMER_SECRET") ?? "",
    currency,
    currencySymbol:
      read("WOOCOMMERCE_CURRENCY_SYMBOL") ??
      CURRENCY_SYMBOLS[currency] ??
      currency,
    timeZone: getStoreTimeZone(),
  };
}

export function getSteadfastStatus(): IntegrationStatus {
  const missing = STEADFAST_KEYS.filter((key) => !read(key));
  return { configured: missing.length === 0, missing };
}

export function getSteadfastPickupAddressId(): number {
  const value = Number(read("STEADFAST_PICKUP_ADDRESS_ID"));
  return Number.isInteger(value) && value > 0 ? value : 1;
}

export function getSteadfastWebhookToken(): string | null {
  return read("STEADFAST_WEBHOOK_TOKEN") ?? null;
}

export function getSteadfastConfig(): SteadfastConfig {
  const status = getSteadfastStatus();

  if (!status.configured) {
    throw new Error(
      `Steadfast is not configured. Missing: ${status.missing.join(", ")}.`,
    );
  }

  return {
    apiKey: read("STEADFAST_API_KEY") ?? "",
    secretKey: read("STEADFAST_SECRET_KEY") ?? "",
    baseUrl: "https://portal.packzy.com/api/v1",
  };
}

export function getWooCommerceWebhookSecret(): string | null {
  return read("WOOCOMMERCE_WEBHOOK_SECRET") ?? null;
}

export function isSteadfastAutoBookEnabled(): boolean {
  return read("STEADFAST_AUTO_BOOK") !== "false";
}

export function getCurrencyDisplay(): {
  currency: string;
  currencySymbol: string;
} {
  const currency = (read("WOOCOMMERCE_CURRENCY") ?? "BDT").toUpperCase();
  return {
    currency,
    currencySymbol:
      read("WOOCOMMERCE_CURRENCY_SYMBOL") ??
      CURRENCY_SYMBOLS[currency] ??
      currency,
  };
}

export function getStoreTimeZone(): string {
  const timeZone = read("WOOCOMMERCE_TIMEZONE") ?? "Asia/Dhaka";

  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date());
    return timeZone;
  } catch {
    return "Asia/Dhaka";
  }
}

const GENERIC_PATH_SEGMENTS = new Set([
  "t",
  "track",
  "tracking",
  "parcel",
  "parcels",
  "status",
  "consignment",
  "consignments",
  "order",
  "orders",
  "detail",
  "details",
  "index.php",
]);

const TRACKING_QUERY_KEYS = [
  "consignment_id",
  "cid",
  "tracking_code",
  "tracking",
  "code",
  "invoice",
  "q",
];

function stripNoise(value: string): string {
  return value.replace(/[\u0000-\u001F\u007F\u200B-\u200D\uFEFF]/g, "").trim();
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function looksLikeTrackingUrl(value: string): boolean {
  if (/^https?:\/\//i.test(value)) return true;
  if (/^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+\/\S+/i.test(value)) return true;
  if (/^\/(?:t|track|tracking)\/\S+/i.test(value)) return true;
  return false;
}

export function extractScanCode(raw: string): string {
  const cleaned = stripNoise(String(raw ?? ""));
  if (!cleaned) return "";

  if (!looksLikeTrackingUrl(cleaned)) {
    return cleaned;
  }

  let parsed: URL;
  try {
    const withScheme = /^https?:\/\//i.test(cleaned)
      ? cleaned
      : cleaned.startsWith("/")
        ? `https://steadfast.local${cleaned}`
        : `https://${cleaned}`;
    parsed = new URL(withScheme);
  } catch {
    return cleaned;
  }

  for (const key of TRACKING_QUERY_KEYS) {
    const param = stripNoise(parsed.searchParams.get(key) ?? "");
    if (param) return safeDecode(param);
  }

  const segments = parsed.pathname
    .split("/")
    .map((segment) => stripNoise(safeDecode(segment)))
    .filter(Boolean);

  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const segment = segments[i];
    if (!GENERIC_PATH_SEGMENTS.has(segment.toLowerCase())) {
      return segment;
    }
  }

  return cleaned;
}

export function buildScanDedupeKey(input: {
  storeId: number | string;
  consignmentId?: string | null;
  trackingCode?: string | null;
  invoice?: string | null;
}): string {
  const identity = [input.consignmentId, input.trackingCode, input.invoice]
    .map((value) => String(value ?? "").trim())
    .find(Boolean);
  return `${input.storeId}:${identity ?? ""}`;
}

export type ScanLookupField = "consignmentId" | "trackingCode" | "invoice";
export type ScanRemoteMode = "cid" | "tracking" | "invoice";

export interface ScanBookingMatch {
  id: number;
  storeId: number | null;
  consignmentId: string | null;
  trackingCode: string | null;
  invoice: string;
  orderId: number | null;
  lastStatus: string | null;
}

export interface ScanRemoteResult {
  consignmentId?: string;
  trackingCode?: string;
  invoice?: string;
  deliveryStatus?: string;
  returnStatus?: string;
}

export interface ScanLookupFailure {
  step: string;
  query: string;
  error: string;
}

export type ScanResolveOutcome =
  | {
      ok: true;
      normalizedCode: string;
      matchedBy: ScanLookupField;
      booking: ScanBookingMatch;
      tracking: ScanRemoteResult | null;
      failures: ScanLookupFailure[];
    }
  | {
      ok: false;
      normalizedCode: string;
      status: 404 | 409 | 422;
      reason:
        | "empty"
        | "another_store"
        | "not_booked_in_erp"
        | "no_order_linked";
      message: string;
      otherStoreId?: number | null;
      tracking: ScanRemoteResult | null;
      failures: ScanLookupFailure[];
    };

export const SCAN_LOOKUP_PRIORITY: ReadonlyArray<{
  field: ScanLookupField;
  remoteMode: ScanRemoteMode;
}> = [
  { field: "consignmentId", remoteMode: "cid" },
  { field: "trackingCode", remoteMode: "tracking" },
  { field: "invoice", remoteMode: "invoice" },
];

export async function resolveScanBooking(params: {
  rawCode: string;
  storeId: number | null;
  findLocal: (
    field: ScanLookupField,
    value: string,
    scope: "current" | "other",
  ) => Promise<ScanBookingMatch | null>;
  lookupRemote: (
    mode: ScanRemoteMode,
    value: string,
  ) => Promise<ScanRemoteResult | null>;
}): Promise<ScanResolveOutcome> {
  const normalizedCode = extractScanCode(params.rawCode);
  const failures: ScanLookupFailure[] = [];

  if (!normalizedCode) {
    return {
      ok: false,
      normalizedCode: "",
      status: 422,
      reason: "empty",
      message: "Scan a barcode first.",
      tracking: null,
      failures,
    };
  }

  let booking: ScanBookingMatch | null = null;
  let matchedBy: ScanLookupField | null = null;

  for (const { field } of SCAN_LOOKUP_PRIORITY) {
    const found = await params.findLocal(field, normalizedCode, "current");
    if (found) {
      booking = found;
      matchedBy = field;
      break;
    }
    failures.push({
      step: `local:${field}`,
      query: normalizedCode,
      error: "not found in current store",
    });
  }

  let tracking: ScanRemoteResult | null = null;

  if (booking?.consignmentId) {
    try {
      tracking = await params.lookupRemote("cid", booking.consignmentId);
    } catch (error) {
      failures.push({
        step: "steadfast:cid",
        query: booking.consignmentId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  } else if (booking) {
    const followUps: Array<{ mode: ScanRemoteMode; value: string }> = [
      ...(booking.trackingCode
        ? [{ mode: "tracking" as const, value: booking.trackingCode }]
        : []),
      ...(booking.invoice
        ? [{ mode: "invoice" as const, value: booking.invoice }]
        : []),
    ];
    for (const lookup of followUps) {
      try {
        tracking = await params.lookupRemote(lookup.mode, lookup.value);
        if (tracking?.consignmentId) {
          tracking = await params
            .lookupRemote("cid", tracking.consignmentId)
            .catch(() => tracking);
        }
        if (tracking) break;
      } catch (error) {
        failures.push({
          step: `steadfast:${lookup.mode}`,
          query: lookup.value,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  } else {
    for (const { remoteMode } of SCAN_LOOKUP_PRIORITY) {
      try {
        tracking = await params.lookupRemote(remoteMode, normalizedCode);
        if (tracking) break;
        failures.push({
          step: `steadfast:${remoteMode}`,
          query: normalizedCode,
          error: "empty response",
        });
      } catch (error) {
        failures.push({
          step: `steadfast:${remoteMode}`,
          query: normalizedCode,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  const remoteCandidates: Array<{ field: ScanLookupField; value: string }> =
    tracking
      ? (
          [
            {
              field: "consignmentId" as const,
              value: stripNoise(String(tracking.consignmentId ?? "")),
            },
            {
              field: "trackingCode" as const,
              value: stripNoise(String(tracking.trackingCode ?? "")),
            },
            {
              field: "invoice" as const,
              value: stripNoise(String(tracking.invoice ?? "")),
            },
          ] as const
        ).filter(
          (entry) =>
            Boolean(entry.value) &&
            entry.value.toLowerCase() !== normalizedCode.toLowerCase(),
        )
      : [];

  if (!booking && remoteCandidates.length > 0) {
    for (const candidate of remoteCandidates) {
      const found = await params.findLocal(
        candidate.field,
        candidate.value,
        "current",
      );
      if (found) {
        booking = found;
        matchedBy = candidate.field;
        break;
      }
      failures.push({
        step: `local_after_steadfast:${candidate.field}`,
        query: candidate.value,
        error: "not found in current store",
      });
    }
  }

  if (!booking) {
    if (params.storeId) {
      const otherCandidates: Array<{ field: ScanLookupField; value: string }> = [
        ...SCAN_LOOKUP_PRIORITY.map(({ field }) => ({
          field,
          value: normalizedCode,
        })),
        ...remoteCandidates,
      ];
      for (const candidate of otherCandidates) {
        const otherStore = await params.findLocal(
          candidate.field,
          candidate.value,
          "other",
        );
        if (otherStore) {
          return {
            ok: false,
            normalizedCode,
            status: 409,
            reason: "another_store",
            otherStoreId: otherStore.storeId,
            message: `Parcel "${normalizedCode}" belongs to another store (#${otherStore.storeId ?? "unknown"}). Switch to that store and scan again.`,
            tracking,
            failures,
          };
        }
      }
    }

    return {
      ok: false,
      normalizedCode,
      status: 404,
      reason: "not_booked_in_erp",
      message: tracking
        ? `Parcel "${normalizedCode}" exists in SteadFast but is not booked in ERP.`
        : `Parcel "${normalizedCode}" is not booked in ERP and was not found in SteadFast.`,
      tracking,
      failures,
    };
  }

  if (!booking.orderId) {
    return {
      ok: false,
      normalizedCode,
      status: 404,
      reason: "no_order_linked",
      message: `Parcel "${normalizedCode}" was found in ERP, but no order is linked to it.`,
      tracking,
      failures,
    };
  }

  return {
    ok: true,
    normalizedCode,
    matchedBy: matchedBy ?? "consignmentId",
    booking,
    tracking,
    failures,
  };
}

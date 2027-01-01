import type { Prisma } from "../../generated/prisma/client";
import type { CourierStateFilter } from "../../types";

export const ACTIVE_BOOKING_STATUSES = [
  "booked",
  "linked",
  "pending",
  "manual_link",
];

export type CourierBucketKey =
  | "in_review"
  | "delivery_processing"
  | "cod_processing"
  | "return_requests"
  | "delivered"
  | "cancelled"
  | "hold"
  | "exceptional"
  | "manual_link";

export const COURIER_BUCKET_KEYS: readonly CourierBucketKey[] = [
  "in_review",
  "delivery_processing",
  "cod_processing",
  "return_requests",
  "delivered",
  "cancelled",
  "hold",
  "exceptional",
  "manual_link",
];

export const COURIER_BUCKET_LABELS: Record<CourierBucketKey, string> = {
  in_review: "In Review",
  delivery_processing: "Delivery Processing",
  cod_processing: "COD Processing",
  return_requests: "Return Requests",
  delivered: "Delivered",
  cancelled: "Cancelled",
  hold: "On Hold",
  exceptional: "Exceptional",
  manual_link: "Manual Link",
};

export const DELIVERED_STATUSES = ["delivered"];
export const CANCELLED_STATUSES = ["cancelled"];
export const HOLD_STATUSES = ["hold"];
export const EXCEPTIONAL_STATUSES = ["exceptional"];
export const COD_PROCESSING_STATUSES = ["partial_delivered", "cod_processing"];
export const IN_REVIEW_STATUSES = ["", "in_review"];
export const RETURN_MARKER_STATUSES = ["return_requests", "return_requested"];
export const RESOLVED_RETURN_STATUSES = ["completed", "cancelled"];

export const RECONCILE_FINISHED_STATUSES = [
  "delivered",
  "cancelled_return_received",
  "partial_delivered_return_received",
];

export function isApprovalPending(status: string): boolean {
  return status.trim().toLowerCase().endsWith("_approval_pending");
}

export function isResolvedReturnStatus(status: string): boolean {
  const normalized = status.trim().toLowerCase();
  return (
    RESOLVED_RETURN_STATUSES.includes(normalized) ||
    normalized.endsWith("_return_received")
  );
}

export function isPartialDeliveredStatus(status: string | null | undefined): boolean {
  const normalized = (status ?? "").trim().toLowerCase();
  return (
    normalized === "partial_delivered" ||
    normalized.startsWith("partial_delivered_")
  );
}

export function classifyBookingState(booking: {
  status?: string;
  lastStatus: string | null;
  returnReason: string | null;
  requestedAt: Date | null;
}): { bucket: CourierBucketKey; isPending: boolean } {
  if (booking.status === "manual_link") {
    return { bucket: "manual_link", isPending: false };
  }
  const status = (booking.lastStatus ?? "").trim().toLowerCase();
  if (
    !isResolvedReturnStatus(status) &&
    (booking.requestedAt ||
      booking.returnReason ||
      RETURN_MARKER_STATUSES.includes(status) ||
      /_return_/i.test(status))
  ) {
    return { bucket: "return_requests", isPending: false };
  }
  if (DELIVERED_STATUSES.includes(status)) {
    return { bucket: "delivered", isPending: false };
  }
  if (CANCELLED_STATUSES.includes(status)) {
    return { bucket: "cancelled", isPending: false };
  }
  if (HOLD_STATUSES.includes(status)) {
    return { bucket: "hold", isPending: false };
  }
  if (EXCEPTIONAL_STATUSES.includes(status)) {
    return { bucket: "exceptional", isPending: false };
  }
  if (COD_PROCESSING_STATUSES.includes(status) || isApprovalPending(status)) {
    return { bucket: "cod_processing", isPending: false };
  }
  if (!status || IN_REVIEW_STATUSES.includes(status)) {
    return { bucket: "in_review", isPending: false };
  }
  return { bucket: "delivery_processing", isPending: status === "pending" };
}

export function buildCourierStateWhere(
  filter: CourierStateFilter,
): Prisma.CourierBookingWhereInput {
  if (filter === "all") return {};
  if (filter === "manual_link") return { status: "manual_link" };

  const notManualLink: Prisma.CourierBookingWhereInput = {
    NOT: { status: "manual_link" },
  };
  const returnCondition: Prisma.CourierBookingWhereInput = {
    AND: [
      notManualLink,
      {
        OR: [
          { requestedAt: { not: null } },
          { returnReason: { not: null } },
          { lastStatus: { contains: "_return_", mode: "insensitive" } },
          { lastStatus: { in: RETURN_MARKER_STATUSES, mode: "insensitive" } },
        ],
      },
      {
        NOT: {
          OR: [
            { lastStatus: { endsWith: "_return_received", mode: "insensitive" } },
            { lastStatus: { in: RESOLVED_RETURN_STATUSES, mode: "insensitive" } },
          ],
        },
      },
    ],
  };

  if (filter === "return_requests") return returnCondition;

  const notReturn: Prisma.CourierBookingWhereInput = {
    AND: [notManualLink, { NOT: returnCondition }],
  };

  if (filter === "delivered") {
    return {
      AND: [notReturn, { lastStatus: { in: DELIVERED_STATUSES, mode: "insensitive" } }],
    };
  }
  if (filter === "cancelled") {
    return {
      AND: [notReturn, { lastStatus: { in: CANCELLED_STATUSES, mode: "insensitive" } }],
    };
  }
  if (filter === "hold") {
    return {
      AND: [notReturn, { lastStatus: { in: HOLD_STATUSES, mode: "insensitive" } }],
    };
  }
  if (filter === "exceptional") {
    return {
      AND: [notReturn, { lastStatus: { in: EXCEPTIONAL_STATUSES, mode: "insensitive" } }],
    };
  }
  if (filter === "cod_processing") {
    return {
      AND: [
        notReturn,
        {
          OR: [
            { lastStatus: { in: COD_PROCESSING_STATUSES, mode: "insensitive" } },
            { lastStatus: { endsWith: "_approval_pending", mode: "insensitive" } },
          ],
        },
      ],
    };
  }
  if (filter === "in_review") {
    return {
      AND: [
        notReturn,
        {
          OR: [
            { lastStatus: null },
            { lastStatus: { in: IN_REVIEW_STATUSES, mode: "insensitive" } },
          ],
        },
      ],
    };
  }
  if (filter === "pending") {
    return {
      AND: [
        notReturn,
        { lastStatus: { equals: "pending", mode: "insensitive" } },
      ],
    };
  }
  // delivery_processing: everything active that isn't another bucket.
  return {
    AND: [
      notReturn,
      { lastStatus: { not: null } },
      {
        lastStatus: {
          notIn: [
            ...IN_REVIEW_STATUSES,
            ...DELIVERED_STATUSES,
            ...CANCELLED_STATUSES,
            ...HOLD_STATUSES,
            ...EXCEPTIONAL_STATUSES,
            ...COD_PROCESSING_STATUSES,
            ...RETURN_MARKER_STATUSES,
          ],
          mode: "insensitive",
        },
      },
      { NOT: { lastStatus: { endsWith: "_approval_pending", mode: "insensitive" } } },
    ],
  };
}

import { prisma } from "../../prisma";
import { getStoreTimeZone } from "../../config/env";
import { zonedDayRange } from "../../utils/timezone";
import { ACTIVE_BOOKING_STATUSES } from "./courier-status";
import {
  aggregateCourierBookings,
  type StoreCourierSummary,
} from "./courier-summary";

export async function getStoreCourierSummary(params: {
  storeId: number | null;
  startDate?: string;
  endDate?: string;
  timeZone?: string;
  latestLimit?: number;
}): Promise<StoreCourierSummary> {
  const timeZone = params.timeZone || getStoreTimeZone();
  const createdAtFilter: { gte?: Date; lte?: Date } = {};

  if (params.startDate && params.startDate !== "2000-01-01") {
    createdAtFilter.gte = zonedDayRange(params.startDate, timeZone).start;
  }
  if (params.endDate) {
    createdAtFilter.lte = zonedDayRange(params.endDate, timeZone).end;
  }

  const bookings = await prisma.courierBooking.findMany({
    where: {
      ...(params.storeId ? { storeId: params.storeId } : {}),
      status: { in: ACTIVE_BOOKING_STATUSES },
      ...(Object.keys(createdAtFilter).length > 0
        ? { createdAt: createdAtFilter }
        : {}),
    },
    select: {
      id: true,
      storeId: true,
      orderId: true,
      invoice: true,
      consignmentId: true,
      trackingCode: true,
      recipientName: true,
      recipientPhone: true,
      recipientAddress: true,
      codAmount: true,
      status: true,
      lastStatus: true,
      returnReason: true,
      requestedAt: true,
      lastSyncedAt: true,
      createdAt: true,
    },
    orderBy: { createdAt: "desc" },
  });

  return aggregateCourierBookings(bookings, {
    storeId: params.storeId,
    startDate: params.startDate,
    endDate: params.endDate,
    timeZone,
    latestLimit: params.latestLimit,
  });
}

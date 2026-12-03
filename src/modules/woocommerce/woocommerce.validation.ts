import { z } from "zod";

export const orderBodySchema = z
  .object({
    firstName: z.string().min(1),
    address: z.string().min(1),
    productId: z.number().int().positive(),
    quantity: z.number().int().positive(),
  })
  .passthrough();

export const productBodySchema = z
  .object({
    name: z.string().min(1),
    type: z.enum(["simple", "variable"]),
    status: z.enum(["publish", "draft", "pending", "private"]),
    regularPrice: z.string().min(1),
  })
  .passthrough();

export const stockBodySchema = z
  .object({
    direction: z.enum(["in", "out"]),
    quantity: z.number().int().positive(),
    variationId: z.number().int().positive().optional(),
  })
  .passthrough();

export const noteBodySchema = z
  .object({
    note: z.string().min(1),
    customerNote: z.boolean().optional(),
  })
  .passthrough();

export const categoryBodySchema = z
  .object({ name: z.string().min(1) })
  .passthrough();

export const variationBodySchema = z
  .object({
    attributes: z.array(z.object({ name: z.string(), option: z.string() })),
    regularPrice: z.string().min(1),
  })
  .passthrough();

export const bulkStockBodySchema = z
  .object({
    ids: z.array(z.number().int().positive()).min(1).max(50),
    action: z.enum(["set", "add", "remove"]),
    quantity: z.number().int().nonnegative(),
  })
  .passthrough();

export const bulkStatusBodySchema = z
  .object({
    ids: z.array(z.number().int().positive()).min(1).max(50),
    status: z.enum(["publish", "draft", "pending", "private"]),
  })
  .passthrough();
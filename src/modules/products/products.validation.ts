import { z } from "zod";

const productStatusSchema = z.enum(["publish", "draft", "pending", "private"]);

export const productsQuerySchema = z.object({
  q: z.string().max(100).optional().default(""),
  page: z.coerce.number().int().min(1).max(999).optional().default(1),
  stock: z
    .enum(["all", "instock", "low", "outofstock"])
    .optional()
    .default("all"),
  type: z.enum(["all", "simple", "variable"]).optional().default("all"),
  sort: z
    .enum([
      "date-desc",
      "date-asc",
      "name-asc",
      "name-desc",
      "price-asc",
      "price-desc",
    ])
    .optional()
    .default("date-desc"),
});

export const createProductBodySchema = z.object({
  name: z.string().trim().min(1, "Product name is required."),
  sku: z.string().optional(),
  type: z.enum(["simple", "variable"]).optional().default("simple"),
  status: productStatusSchema.optional().default("publish"),
  regularPrice: z.string().optional(),
  salePrice: z.string().optional(),
  manageStock: z.boolean().optional().default(false),
  stockQuantity: z.coerce.number().int().min(0).optional(),
  lowStockAmount: z.coerce.number().int().min(0).optional(),
  description: z.string().optional(),
  imageUrl: z.string().optional(),
  imageId: z.coerce.number().int().positive().nullable().optional(),
  categoryIds: z.array(z.coerce.number().int().positive()).optional(),
  attributes: z
    .array(
      z.object({
        id: z.coerce.number().int().min(0).optional(),
        name: z.string().trim().min(1),
        options: z.array(z.string()),
        position: z.coerce.number().int().min(0).optional(),
        variation: z.boolean().optional(),
        visible: z.boolean().optional(),
      }),
    )
    .optional(),
  variants: z
    .array(
      z.object({
        attributes: z.array(
          z.object({ name: z.string(), option: z.string() }),
        ),
        sku: z.string().optional(),
        regularPrice: z.string().optional(),
        salePrice: z.string().optional(),
        manageStock: z.boolean().optional(),
        stockQuantity: z.coerce.number().int().min(0),
        lowStockAmount: z.coerce.number().int().min(0).optional(),
        imageUrl: z.string().optional(),
        imageId: z.coerce.number().int().positive().nullable().optional(),
      }),
    )
    .optional(),
});

export const updateProductBodySchema = z.object({
  name: z.string().trim().min(1).optional(),
  sku: z.string().optional(),
  type: z.enum(["simple", "variable"]).optional(),
  status: productStatusSchema.optional(),
  regularPrice: z.string().optional(),
  salePrice: z.string().optional(),
  manageStock: z.boolean().optional(),
  stockQuantity: z.coerce.number().int().min(0).optional(),
  lowStockAmount: z.coerce.number().int().min(0).optional(),
  description: z.string().optional(),
  imageUrl: z.string().optional(),
  imageId: z.coerce.number().int().positive().nullable().optional(),
  categoryIds: z.array(z.coerce.number().int().positive()).optional(),
  attributes: z
    .array(
      z.object({
        id: z.coerce.number().int().min(0).optional(),
        name: z.string().trim().min(1),
        options: z.array(z.string()),
        position: z.coerce.number().int().min(0).optional(),
        variation: z.boolean().optional(),
        visible: z.boolean().optional(),
      }),
    )
    .optional(),
});

export const stockAdjustmentBodySchema = z.object({
  direction: z.enum(["in", "out", "set"]),
  quantity: z.coerce.number().int().min(0, "Quantity must be 0 or more."),
  size: z.string().trim().max(50).optional(),
  note: z.string().trim().max(500).optional(),
});

export const sizeReviewResolveBodySchema = z.object({
  size: z.string().trim().min(1, "Choose a size.").max(50),
});

export const bulkStockBodySchema = z.object({
  ids: z
    .array(z.coerce.number().int().positive())
    .min(1, "Select at least 1 product.")
    .max(50, "Select at most 50 products."),
  action: z.enum(["set", "add", "subtract"]),
  quantity: z.coerce.number().int().min(0, "Quantity must be 0 or more."),
  size: z.string().trim().max(50).optional(),
  note: z.string().trim().max(500).optional(),
});

export const bulkStatusBodySchema = z.object({
  ids: z
    .array(z.coerce.number().int().positive())
    .min(1, "Select at least 1 product.")
    .max(50, "Select at most 50 products."),
  status: productStatusSchema,
});

export const variationBodySchema = z.object({
  attributes: z
    .array(z.object({ name: z.string(), option: z.string() }))
    .optional(),
  sku: z.string().optional(),
  status: productStatusSchema.optional(),
  regularPrice: z.string().optional(),
  salePrice: z.string().optional(),
  manageStock: z.boolean().optional(),
  stockQuantity: z.coerce.number().int().min(0).optional(),
  lowStockAmount: z.coerce.number().int().min(0).optional(),
  imageUrl: z.string().optional(),
  imageId: z.coerce.number().int().positive().nullable().optional(),
});

export const categoryCreateBodySchema = z.object({
  name: z.string().trim().min(1, "Category name is required."),
  parent: z.coerce.number().int().min(0).optional(),
  description: z.string().optional(),
  imageUrl: z.string().optional(),
});

export const categoryUpdateBodySchema = z.object({
  name: z.string().trim().min(1).optional(),
  parent: z.coerce.number().int().min(0).optional(),
  description: z.string().optional(),
  imageUrl: z.string().optional(),
});

export const restockBodySchema = z.object({
  items: z
    .array(
      z.object({
        productId: z.coerce.number().int().positive(),
        variationId: z.coerce.number().int().positive().optional(),
        quantity: z.coerce.number().int().positive(),
        orderNumber: z.string().trim().optional(),
        orderId: z.coerce.number().int().positive().optional(),
      }),
    )
    .min(1, "Select at least 1 item to restock."),
});


export const costBodySchema = z.object({
  cost: z.coerce.number().min(0),
  note: z.string().optional(),
});

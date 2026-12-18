DO $$
BEGIN
  IF to_regclass('"ProductCost"') IS NOT NULL
     AND to_regclass('"ErpProductMeta"') IS NULL THEN
    ALTER TABLE "ProductCost" RENAME TO "ErpProductMeta";
  END IF;
END $$;

ALTER TABLE IF EXISTS "ErpProductMeta"
  ADD COLUMN IF NOT EXISTS "stock" INTEGER NOT NULL DEFAULT 10;

DO $$
BEGIN
  IF to_regclass('"ProductCost_pkey"') IS NOT NULL
     AND to_regclass('"ErpProductMeta_pkey"') IS NULL THEN
    ALTER INDEX "ProductCost_pkey" RENAME TO "ErpProductMeta_pkey";
  END IF;

  IF to_regclass('"ProductCost_storeId_productId_key"') IS NOT NULL
     AND to_regclass('"ErpProductMeta_storeId_productId_key"') IS NULL THEN
    ALTER INDEX "ProductCost_storeId_productId_key"
      RENAME TO "ErpProductMeta_storeId_productId_key";
  END IF;

  IF to_regclass('"ProductCost_storeId_idx"') IS NOT NULL
     AND to_regclass('"ErpProductMeta_storeId_idx"') IS NULL THEN
    ALTER INDEX "ProductCost_storeId_idx"
      RENAME TO "ErpProductMeta_storeId_idx";
  END IF;
END $$;

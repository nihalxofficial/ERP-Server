import type { Request, Response } from "express";
import { resolveWooCommerceConfig } from "../stores/stores.service";
import { success } from "../../utils/apiResponse";
import asyncHandler from "../../utils/asyncHandler";

const ALLOWED_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

export const uploadImage = asyncHandler(
  async (req: Request, res: Response) => {
    const username = process.env.WORDPRESS_USERNAME;
    const password = process.env.WORDPRESS_APPLICATION_PASSWORD;

    if (!username || !password) {
      return res.status(503).json({
        error: "WordPress upload is not configured.",
      });
    }

    const file = (req as Request & { file?: Express.Multer.File }).file;

    if (!file) {
      return res.status(422).json({ error: "Image file is required." });
    }

    if (!ALLOWED_TYPES.has(file.mimetype)) {
      return res
        .status(422)
        .json({ error: "Use a JPG, PNG, WEBP, or GIF image." });
    }

    try {
      const storeUrl = (await resolveWooCommerceConfig()).storeUrl.replace(/\/+$/, "");
      const auth = Buffer.from(`${username}:${password}`).toString("base64");

      const response = await fetch(`${storeUrl}/wp-json/wp/v2/media`, {
        method: "POST",
        headers: {
          Authorization: `Basic ${auth}`,
          "Content-Disposition": `attachment; filename="${file.originalname}"`,
          "Content-Type": file.mimetype,
        },
        body: new Uint8Array(file.buffer),
      });

      const payload = (await response.json()) as {
        id?: number;
        source_url?: string;
        message?: string;
      };

      if (!response.ok || !payload.source_url) {
        throw new Error(payload.message ?? "WordPress upload failed.");
      }

      success(res, { url: payload.source_url, id: payload.id ?? null });
    } catch (error) {
      return res.status(502).json({
        error:
          error instanceof Error ? error.message : "Image could not be uploaded.",
      });
    }
  },
);

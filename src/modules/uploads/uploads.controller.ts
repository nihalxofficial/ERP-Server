import { Buffer } from "node:buffer";
import type { Request, Response } from "express";
import { getImageUploadKey } from "../../config/env";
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
    const key = getImageUploadKey();

    if (!key) {
      return res.status(503).json({ error: "Image upload is not configured." });
    }

    const file = (req as Request & { file?: Express.Multer.File }).file;

    if (!file) {
      return res.status(422).json({ error: "Image file is required." });
    }

    if (!ALLOWED_TYPES.has(file.mimetype)) {
      return res.status(422).json({ error: "Use a JPG, PNG, WEBP, or GIF image." });
    }

    try {
      const image = Buffer.from(file.buffer).toString("base64");
      const body = new FormData();
      body.set("image", image);
      body.set("name", file.originalname.replace(/\.[^.]+$/, "").slice(0, 60));

      const response = await fetch(
        `https://api.imgbb.com/1/upload?key=${encodeURIComponent(key)}`,
        { method: "POST", body },
      );
      const payload = (await response.json()) as {
        data?: { display_url?: string; url?: string };
        error?: { message?: string };
      };

      if (!response.ok || !payload.data) {
        throw new Error(payload.error?.message ?? "Image upload failed.");
      }

      const url = payload.data.display_url ?? payload.data.url ?? "";

      if (!url) {
        throw new Error("The image service did not return a URL.");
      }

      success(res, { url });
    } catch (error) {
      return res.status(502).json({
        error:
          error instanceof Error ? error.message : "Image could not be uploaded.",
      });
    }
  },
);
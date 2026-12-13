import { basename } from "node:path";
import type { Request, Response } from "express";
import {
  resolveWooCommerceConfig,
  resolveWordpressCredentials,
} from "../stores/stores.service";
import { success } from "../../utils/apiResponse";
import asyncHandler from "../../utils/asyncHandler";

function validImageSignature(buffer: Buffer): boolean {
  if (buffer.length < 12) return false;
  const jpg = buffer[0] === 0xff && buffer[1] === 0xd8;
  const png = buffer
    .subarray(0, 8)
    .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const gif = buffer.subarray(0, 3).toString() === "GIF";
  const webp =
    buffer.subarray(0, 4).toString() === "RIFF" &&
    buffer.subarray(8, 12).toString() === "WEBP";
  return jpg || png || gif || webp;
}

const ALLOWED_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

export const uploadImage = asyncHandler(
  async (req: Request, res: Response) => {
    const { username, password } = await resolveWordpressCredentials();

    if (!username || !password) {
      return res.status(503).json({
        success: false,
        message:
          "WordPress media upload is not configured. Add the WordPress username and application password in Settings -> Stores.",
      });
    }

    const file = (req as Request & { file?: Express.Multer.File }).file;

    if (!file) {
      return res
        .status(422)
        .json({ success: false, message: "Image file is required." });
    }

    if (!ALLOWED_TYPES.has(file.mimetype) || !validImageSignature(file.buffer)) {
      return res.status(422).json({
        success: false,
        message: "Use a valid JPG, PNG, WEBP, or GIF image.",
      });
    }

    try {
      const storeUrl = (await resolveWooCommerceConfig()).storeUrl.replace(
        /\/+$/,
        "",
      );
      const safeName = basename(file.originalname || "image.png")
        .replace(/[\r\n"]/g, "_")
        .slice(0, 120);
      const auth = Buffer.from(`${username}:${password}`).toString("base64");

      const response = await fetch(`${storeUrl}/wp-json/wp/v2/media`, {
        method: "POST",
        headers: {
          Authorization: `Basic ${auth}`,
          "Content-Disposition": `attachment; filename="${safeName}"`,
          "Content-Type": file.mimetype,
        },
        body: new Uint8Array(file.buffer),
        signal: AbortSignal.timeout(30_000),
      });

      const payload = (await response.json().catch(() => null)) as {
        id?: number;
        source_url?: string;
        message?: string;
      } | null;

      if (!response.ok || !payload?.source_url) {
        throw new Error(
          payload?.message ??
            `WordPress upload failed (HTTP ${response.status}).`,
        );
      }

      success(res, { url: payload.source_url, id: payload.id ?? null });
    } catch (error) {
      return res.status(502).json({
        success: false,
        message:
          error instanceof Error ? error.message : "Image could not be uploaded.",
      });
    }
  },
);

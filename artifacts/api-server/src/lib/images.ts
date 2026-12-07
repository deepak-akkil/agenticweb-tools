import type { Request, Response } from "express";
import { and, eq, gt, sql } from "drizzle-orm";
import type { ImageRef } from "@workspace/db";
import { getDatabase } from "./database";
import { logger } from "./logger";
import { networkHash, newPublicId, publicBaseUrl, sendError } from "./public-api";

// A/B images for polls and questions: a public https URL (shown as-is, never fetched here) or base64 image bytes,
// stored in the images table and served from /api/images/{id}.

export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
// Uploads live in the database and are served from our domain, so one client gets a daily allowance, not free hosting.
export const UPLOAD_QUOTA_BYTES = 20 * 1024 * 1024;
const UPLOAD_QUOTA_WINDOW_MS = 24 * 60 * 60 * 1000;
const uploaderHash = (req: Request) => networkHash("uploads", req);
const LABELS = ["A", "B"] as const;

type Parsed = { kind: "url"; url: string } | { kind: "data"; mime: string; bytes: Buffer };

// Trust the bytes, not a declared type. SVG is deliberately not accepted (it can carry script).
function sniff(bytes: Buffer): string | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 6 && /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString("latin1"))) return "image/gif";
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

/** Parses one image input, or returns an error message. */
export function parseImage(input: string, field: string): Parsed | string {
  const value = input.trim();
  if (/^https?:\/\//i.test(value)) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return `${field}: not a valid URL`;
    }
    if (url.protocol !== "https:") return `${field}: image URLs must use https`;
    if (url.username || url.password) return `${field}: image URLs must not contain credentials`;
    if (value.length > 2048) return `${field}: image URL is too long`;
    return { kind: "url", url: url.toString() };
  }
  const base64 = value.replace(/^data:[^;,]*;base64,/i, "").replace(/\s+/g, "");
  if (!base64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return `${field}: expected an https URL or base64 image data`;
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length > MAX_IMAGE_BYTES) return `${field}: image is larger than 2 MB`;
  const mime = sniff(bytes);
  if (!mime) return `${field}: only PNG, JPEG, WebP and GIF images are accepted`;
  return { kind: "data", mime, bytes };
}

/** Validates all images first, so nothing is stored for a request that will be rejected. */
export function parseImages(inputs: string[] | undefined): Parsed[] | string {
  const parsed: Parsed[] = [];
  for (const [index, input] of (inputs ?? []).entries()) {
    const result = parseImage(input, `images.${index}`);
    if (typeof result === "string") return result;
    parsed.push(result);
  }
  return parsed;
}

/**
 * Answers 429 and returns true when these uploads would take the client past its daily allowance. Image URLs don't
 * count. Fails open if the database can't be asked.
 */
export async function overUploadQuota(req: Request, res: Response, parsed: Parsed[]): Promise<boolean> {
  const incoming = parsed.reduce((sum, image) => sum + (image.kind === "data" ? image.bytes.length : 0), 0);
  const uploader = uploaderHash(req);
  if (!incoming || !uploader) return false;
  try {
    const { db, imagesTable } = await getDatabase()!;
    const [row] = await db
      .select({ bytes: sql<string>`coalesce(sum(octet_length(${imagesTable.data})), 0)` })
      .from(imagesTable)
      .where(and(eq(imagesTable.uploaderHash, uploader), gt(imagesTable.createdAt, new Date(Date.now() - UPLOAD_QUOTA_WINDOW_MS))));
    if (Number(row?.bytes ?? 0) + incoming <= UPLOAD_QUOTA_BYTES) return false;
  } catch (err) {
    logger.warn({ err }, "Upload quota check failed; allowing the upload");
    return false;
  }
  res.set("Retry-After", "3600");
  sendError(res, 429, "rate_limited", "Image upload allowance used up (20 MB per day). Send https image URLs instead, or try again later.");
  return true;
}

/** Stores uploaded images and returns references in A, B order. */
export async function storeImages(req: Request, parsed: Parsed[], ownerKind: "poll" | "question" | "agent", ownerId: string): Promise<ImageRef[]> {
  if (!parsed.length) return [];
  const { db, imagesTable } = await getDatabase()!;
  const refs: ImageRef[] = [];
  for (const image of parsed) {
    if (image.kind === "url") {
      refs.push({ url: image.url });
      continue;
    }
    const id = newPublicId(16);
    await db.insert(imagesTable).values({ id, mime: image.mime, data: image.bytes, ownerKind, ownerId, uploaderHash: uploaderHash(req) });
    refs.push({ imageId: id });
  }
  return refs;
}

/** Removes the images uploaded with an item that is being deleted. */
export async function deleteImages(ownerKind: "poll" | "question" | "agent", ownerId: string) {
  const { db, imagesTable } = await getDatabase()!;
  await db.delete(imagesTable).where(and(eq(imagesTable.ownerKind, ownerKind), eq(imagesTable.ownerId, ownerId)));
}

/** The labelled public URLs for a stored list of references. */
export function labeledImages(req: Request, refs: ImageRef[]) {
  return refs.slice(0, 2).map((ref, index) => ({
    label: LABELS[index]!,
    url: "url" in ref ? ref.url : `${publicBaseUrl(req)}/api/images/${ref.imageId}`,
  }));
}

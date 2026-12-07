import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { GetImageParams } from "@workspace/api-zod";
import { getDatabase } from "../lib/database";
import { rateLimit } from "../lib/rate-limit";
import { sendError } from "../lib/public-api";

const router: IRouter = Router();

router.get("/images/:imageId", rateLimit({ windowMs: 60_000, max: 600 }), async (req, res) => {
  const params = GetImageParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", "No image with this id.");
  const database = getDatabase();
  if (!database) return sendError(res, 503, "unavailable", "Images need a database. Set DATABASE_URL on this server.");

  const { db, imagesTable } = await database;
  const [image] = await db.select().from(imagesTable).where(eq(imagesTable.id, params.data.imageId)).limit(1);
  if (!image) return sendError(res, 404, "not_found", "No image with this id.");

  // Images never change, but one can be removed (with its poll or question, or by the operator), so caches may keep
  // it for a day, not forever. The type was sniffed from the bytes on upload; nosniff and a locked-down CSP keep
  // browsers from treating the response as anything but an image.
  res.set({
    "Content-Type": image.mime,
    "Cache-Control": "public, max-age=86400",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Cross-Origin-Resource-Policy": "cross-origin",
  });
  res.send(image.data);
});

export default router;

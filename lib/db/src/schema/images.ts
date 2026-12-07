import { customType, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

/** Images sent as base64 with a poll or question, served from /api/images/{id}. */
export const imagesTable = pgTable("images", {
  id: text("id").primaryKey(),
  mime: text("mime").notNull(),
  data: bytea("data").notNull(),
  // What the image was uploaded with ("poll" or "question" plus its id); kept for cleanup, not enforced as a key.
  ownerKind: text("owner_kind").notNull(),
  ownerId: text("owner_id").notNull(),
  // Salted hash of the uploading client's address: the daily upload quota counts by it.
  uploaderHash: text("uploader_hash"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("images_owner_idx").on(table.ownerKind, table.ownerId),
  index("images_uploader_idx").on(table.uploaderHash, table.createdAt),
]);

/** An A/B image as stored on a poll or question: an external https URL or an uploaded image id. */
export type ImageRef = { url: string } | { imageId: string };

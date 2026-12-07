import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL must be set. Did you forget to provision a database?",
  );
}

export const pool = new Pool({ connectionString: process.env.DATABASE_URL });
// An idle connection the database drops (restart, scale-to-zero) surfaces here; without a listener it is an
// unhandled "error" event and takes the whole process down. The pool replaces the connection by itself.
pool.on("error", (err) => {
  console.error("Idle database connection failed:", err.message);
});
export const db = drizzle(pool, { schema });

export * from "./schema";

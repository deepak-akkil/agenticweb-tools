type DatabaseModule = typeof import("@workspace/db");

let loaded: Promise<DatabaseModule> | null = null;

// @workspace/db throws at import time when DATABASE_URL is missing, so it is loaded on first use. Without a
// database the server still boots and serves /api/healthz; database-backed routes answer 503 instead.
export function getDatabase(): Promise<DatabaseModule> | null {
  if (!process.env["DATABASE_URL"]) return null;
  loaded ??= import("@workspace/db");
  return loaded;
}

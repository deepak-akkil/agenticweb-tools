import express, { type ErrorRequestHandler, type Express } from "express";
import cookieParser from "cookie-parser";
import cors from "cors";
import pinoHttp from "pino-http";
import router from "./routes";
import pagesRouter from "./routes/pages";
import { logger } from "./lib/logger";
import { rateLimit } from "./lib/rate-limit";
import { requestLog } from "./lib/request-log";

const app: Express = express();

// Trust only the real proxy hops in front of this server (Replit's proxy appends the client address to the right of
// X-Forwarded-For). Trusting the whole header (`true`) would let a client pick its own req.ip with a forged
// X-Forwarded-For and walk around every rate limit. If the deployment ever sits behind more proxies, raise
// TRUST_PROXY_HOPS; too low and every client shares the proxy's address (check `ip` vs `forwarded_for` in the
// api_request_log table after deploying).
const proxyHops = Number(process.env["TRUST_PROXY_HOPS"] ?? 1);
app.set("trust proxy", Number.isInteger(proxyHops) && proxyHops >= 0 ? proxyHops : 1);

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(cors());
app.use(cookieParser());

// Private log of writes and refused requests, then an overall per-client cap on every API call (in memory, per
// instance). Both run before any body is read, so a flood of large bodies is turned away unparsed.
app.use("/api", requestLog);
app.use("/api", rateLimit({ windowMs: 60_000, max: 600 }));
// JSON only: a plain HTML form on another site can post urlencoded bodies without a CORS preflight, so that parser
// is deliberately not installed. Only the calls that can carry two base64 images of up to 2 MB each get the large
// limit (and the MCP endpoint, which forwards them); everything else is small.
const IMAGE_ROUTES = /^\/(polls|questions|agents|mcp)\/?$/;
const largeJson = express.json({ limit: "6mb" });
const smallJson = express.json({ limit: "100kb" });
// The API is for agents to call, not for search results: robots.txt allows fetching it, this keeps it out of indexes.
// (The sitemap and uploaded images are meant to be found.) Set before the body is read, so that a refused body
// (malformed, too large) carries it too.
app.use("/api", (req, res, next) => {
  if (!/^\/(sitemap\.xml$|images\/)/.test(req.path)) res.set("X-Robots-Tag", "noindex");
  next();
});
// A body that is not declared as JSON is never read, so a call that forgot the header (curl -d sends
// application/x-www-form-urlencoded) used to look like a call with no body at all: a PATCH that changed nothing and
// answered 200, or a refusal that named no field. Say what is wrong instead.
app.use("/api", (req, res, next) => {
  const carriesBody = Number(req.get("content-length") ?? 0) > 0 || req.get("transfer-encoding") !== undefined;
  if (!carriesBody || !["POST", "PUT", "PATCH", "DELETE"].includes(req.method) || req.is("application/json")) return next();
  res.set("Cache-Control", "no-store").status(400).json({ error: "bad_request", message: "Send the body as JSON, with the header Content-Type: application/json." });
});
app.use("/api", (req, res, next) => (req.method === "POST" && IMAGE_ROUTES.test(req.path) ? largeJson : smallJson)(req, res, next));
app.use("/api", router);
// Server-rendered /p/{id} and /q/{id} pages for crawlers (see routes/pages.ts).
app.use(pagesRouter);

app.use("/api", (_req, res) => {
  res.status(404).json({ error: "not_found", message: "No such endpoint." });
});

const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  const status = typeof err?.status === "number" && err.status >= 400 && err.status < 500 ? err.status : 500;
  if (status === 500) req.log.error({ err }, "Unhandled error");
  // An error answer is never worth caching (the routes' own no-store has not run when the body was refused).
  res.set("Cache-Control", "no-store");
  // The MCP endpoint speaks JSON-RPC, and its clients expect a body they could not parse to be answered in kind.
  if (err?.type === "entity.parse.failed" && /^\/api\/mcp\/?$/.test(req.path)) {
    return void res.status(400).json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error: the body must be valid JSON." } });
  }
  res.status(status).json(
    status === 500
      ? { error: "internal_error", message: "Something went wrong." }
      : { error: "bad_request", message: err.type === "entity.parse.failed" ? "Body must be valid JSON." : String(err.message) },
  );
};
app.use(errorHandler);

export default app;

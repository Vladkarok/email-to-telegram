import { randomUUID } from "crypto";
import { parse as parseQs } from "querystring";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import { registerRoutes } from "./routes/index.js";
import { getLogger } from "../utils/logger.js";
import { recordHttpRequest } from "../observability/metrics.js";
import type { AppConfig } from "../config.js";

declare module "fastify" {
  interface FastifyRequest {
    rawBody?: Buffer;
  }
  interface FastifyContextConfig {
    rawBody?: boolean;
  }
}

function setRawBody(req: FastifyRequest, body: Buffer): void {
  req.rawBody = body;
}

/** Every route but /inbound/raw takes a small JSON or form body. */
const DEFAULT_BODY_LIMIT_BYTES = 64 * 1024;
/** Time to receive a whole request, body included. Never limits a response. */
const REQUEST_TIMEOUT_MS = 60_000;
const HEADERS_TIMEOUT_MS = 15_000;
/** How often Node looks for connections past either timeout. */
const CONNECTIONS_CHECKING_INTERVAL_MS = 5_000;

export async function createHttpServer(config: AppConfig): Promise<FastifyInstance> {
  let warnedUntrustedProxyHeaders = false;
  const app = Fastify({
    logger: false,
    bodyLimit: DEFAULT_BODY_LIMIT_BYTES,
    requestTimeout: REQUEST_TIMEOUT_MS,
    // Node server options: Fastify ignores these two at the top level.
    http: {
      headersTimeout: HEADERS_TIMEOUT_MS,
      connectionsCheckingInterval: CONNECTIONS_CHECKING_INTERVAL_MS,
    },
    // Assign each request a UUID so it can be threaded through async pipeline logs.
    genReqId: () => randomUUID(),
    // Enable only when the app is reachable exclusively through a trusted reverse proxy.
    trustProxy: Boolean(config.trustProxy),
  });

  await app.register(helmet);
  await app.register(rateLimit, {
    global: false, // per-route limits only; apply explicitly on each route
  });

  app.addHook("onRequest", (req, _reply, done) => {
    if (
      !config.trustProxy &&
      !warnedUntrustedProxyHeaders &&
      req.headers["x-forwarded-for"] != null
    ) {
      warnedUntrustedProxyHeaders = true;
      getLogger().warn(
        "X-Forwarded-For received while TRUST_PROXY=false; reverse-proxy deployments should set TRUST_PROXY=true or client rate limits collapse to the proxy IP",
      );
    }
    done();
  });

  app.addHook("onResponse", async (req, reply) => {
    recordHttpRequest({
      route: req.routeOptions.url ?? "unknown",
      method: req.method,
      statusCode: reply.statusCode,
      durationSeconds: reply.elapsedTime / 1000,
    });
  });

  // Capture raw bytes for both content types used by the Cloudflare Worker.
  // Must be done in the parser (before the body is transformed) — a preValidation
  // hook is too late because req.body is already a parsed object by then.

  app.addContentTypeParser("application/json", { parseAs: "buffer" }, (req, body: Buffer, done) => {
    try {
      setRawBody(req, body);
      done(null, JSON.parse(body.toString("utf-8")) as Record<string, unknown>);
    } catch (err: unknown) {
      done(err instanceof Error ? err : new Error(String(err)));
    }
  });

  app.addContentTypeParser(
    "application/octet-stream",
    { parseAs: "buffer" },
    (req, body: Buffer, done) => {
      setRawBody(req, body);
      done(null, body);
    },
  );

  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "buffer" },
    (_req, body: Buffer, done) => {
      try {
        done(null, parseQs(body.toString("utf-8")));
      } catch (err: unknown) {
        done(err instanceof Error ? err : new Error(String(err)));
      }
    },
  );

  await registerRoutes(app, config);

  // Return an empty 404 for unknown routes — avoids leaking framework details.
  app.setNotFoundHandler((_req, reply) => {
    void reply.status(404).send();
  });

  return app;
}

export async function startHttpServer(
  app: FastifyInstance,
  port: number,
  host = "0.0.0.0",
): Promise<void> {
  await app.listen({ port, host });
  getLogger().info({ port, host }, "HTTP server listening");
}

import { createHash } from "node:crypto";

import type { NextFunction, Request, RequestHandler, Response } from "express";

/**
 * Paid-response replay for x402 sellers, on the official payment-identifier extension.
 *
 * A buyer that paid but lost the answer (a dropped connection, a proxy timeout) resends the same
 * signed payment, with the same payment id. If this seller already settled that payment, it sends
 * the stored response again instead of settling: the buyer gets what it paid for, and the chain
 * cannot settle the same signed authorization twice anyway. The store is in memory, per process.
 */

const ID_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
const STORED_HEADERS = ["content-type", "payment-response", "x-payment-response"];

export interface ReplayOptions {
  /** How long a paid response stays available for a resend. Default 10 minutes. */
  ttlMs?: number;
  /** Most responses kept; the oldest go first. Default 1,000. */
  maxEntries?: number;
  /** Larger responses are not kept. Default 1 MiB. */
  maxBodyBytes?: number;
  /** How long a resend waits for the first request with its id to finish. Default 30 s. */
  waitMs?: number;
  now?: () => number;
}

interface StoredResponse {
  method: string;
  url: string;
  fingerprint: string;
  status: number;
  headers: Record<string, string>;
  body: Buffer;
  storedAt: number;
}

/** The payment id of an x402 payment header and a fingerprint of the signed payment in it. */
export function readPaymentHeader(header: string): { id: string; fingerprint: string } | null {
  try {
    const payload = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as {
      payload?: unknown;
      extensions?: { "payment-identifier"?: { info?: { id?: unknown } } };
    };
    const id = payload.extensions?.["payment-identifier"]?.info?.id;
    if (typeof id !== "string" || !ID_PATTERN.test(id) || payload.payload === undefined) {
      return null;
    }
    return { id, fingerprint: createHash("sha256").update(JSON.stringify(payload.payload)).digest("hex") };
  } catch {
    return null;
  }
}

function settledOnChain(header: string | undefined): boolean {
  if (!header) {
    return false;
  }
  try {
    const settle = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as {
      success?: unknown;
      transaction?: unknown;
    };
    return settle.success === true && typeof settle.transaction === "string" && settle.transaction !== "";
  } catch {
    return false;
  }
}

function toBuffer(chunk: unknown, encoding: unknown): Buffer | null {
  if (chunk === undefined || chunk === null || typeof chunk === "function") {
    return null;
  }
  if (typeof chunk === "string") {
    return Buffer.from(chunk, typeof encoding === "string" ? (encoding as BufferEncoding) : "utf8");
  }
  if (chunk instanceof Uint8Array) {
    return Buffer.from(chunk);
  }
  return null;
}

/** Puts paid-response replay in front of an x402 payment middleware. */
export function withReplay(inner: RequestHandler, opts: ReplayOptions = {}): RequestHandler {
  const ttlMs = opts.ttlMs ?? 10 * 60_000;
  const maxEntries = opts.maxEntries ?? 1_000;
  const maxBodyBytes = opts.maxBodyBytes ?? 1024 * 1024;
  const waitMs = opts.waitMs ?? 30_000;
  const now = opts.now ?? Date.now;
  const stored = new Map<string, StoredResponse>();
  const inflight = new Map<string, Promise<void>>();

  function lookup(id: string): StoredResponse | undefined {
    const hit = stored.get(id);
    if (hit && now() - hit.storedAt > ttlMs) {
      stored.delete(id);
      return undefined;
    }
    return hit;
  }

  function keep(id: string, entry: StoredResponse): void {
    stored.delete(id);
    stored.set(id, entry);
    for (const [key, value] of stored) {
      if (stored.size <= maxEntries && now() - value.storedAt <= ttlMs) {
        break;
      }
      stored.delete(key);
    }
  }

  function capture(id: string, fingerprint: string, req: Request, res: Response): void {
    let finished!: () => void;
    const done = new Promise<void>((resolve) => (finished = resolve));
    inflight.set(id, done);
    res.once("close", () => {
      if (inflight.get(id) === done) {
        inflight.delete(id);
      }
      finished();
    });

    const chunks: Buffer[] = [];
    let size = 0;
    const collect = (chunk: unknown, encoding: unknown) => {
      const buffer = toBuffer(chunk, encoding);
      if (buffer && size <= maxBodyBytes) {
        size += buffer.length;
        chunks.push(buffer);
      }
    };
    const write = res.write.bind(res) as (...args: unknown[]) => boolean;
    const end = res.end.bind(res) as (...args: unknown[]) => Response;
    res.write = ((chunk: unknown, ...rest: unknown[]) => {
      collect(chunk, rest[0]);
      return write(chunk, ...rest);
    }) as Response["write"];
    res.end = ((chunk?: unknown, ...rest: unknown[]) => {
      collect(chunk, rest[0]);
      const paymentResponse = res.getHeader("payment-response") ?? res.getHeader("x-payment-response");
      if (res.statusCode < 400 && size <= maxBodyBytes && settledOnChain(paymentResponse?.toString())) {
        const headers: Record<string, string> = {};
        for (const name of STORED_HEADERS) {
          const value = res.getHeader(name);
          if (value !== undefined) {
            headers[name] = value.toString();
          }
        }
        keep(id, {
          method: req.method,
          url: req.originalUrl,
          fingerprint,
          status: res.statusCode,
          headers,
          body: Buffer.concat(chunks),
          storedAt: now(),
        });
      }
      return end(chunk, ...rest);
    }) as Response["end"];
  }

  return (req: Request, res: Response, next: NextFunction) => {
    const header = req.get("payment-signature") ?? req.get("x-payment");
    const paid = header ? readPaymentHeader(header) : null;
    if (!paid) {
      inner(req, res, next);
      return;
    }
    void (async () => {
      const pending = inflight.get(paid.id);
      if (pending) {
        await Promise.race([pending, new Promise((resolve) => setTimeout(resolve, waitMs).unref())]);
      }
      const hit = lookup(paid.id);
      if (hit && hit.fingerprint !== paid.fingerprint) {
        res.status(409).json({
          error: "payment_id_reused",
          message: "This payment id was already used with a different signed payment.",
        });
        return;
      }
      if (hit && hit.method === req.method && hit.url === req.originalUrl) {
        res.status(hit.status);
        for (const [name, value] of Object.entries(hit.headers)) {
          res.setHeader(name, value);
        }
        res.setHeader("leash-replayed", paid.id);
        res.end(hit.body);
        return;
      }
      capture(paid.id, paid.fingerprint, req, res);
      inner(req, res, next);
    })().catch(next);
  };
}

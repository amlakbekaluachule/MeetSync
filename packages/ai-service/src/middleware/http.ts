import { randomUUID } from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { logger } from '../utils/logger';

/**
 * Cross-cutting HTTP hardening shared by every MeetSync service
 * (duplicated per package so each service deploys independently):
 * security headers, request ids + structured access logs, CORS origin
 * parsing, and a dependency-free fixed-window rate limiter.
 *
 * The limiter is per-process by design: it blunts abuse on a single
 * instance with zero infrastructure. For strict global limits across
 * replicas, put the same window in Redis (see docs/SCALING.md) or at
 * the edge (Render/Cloudflare) — the interface stays identical.
 */

export function parseOrigins(...values: Array<string | undefined>): string[] {
  const origins = values
    .flatMap((v) => (v || '').split(','))
    .map((v) => v.trim())
    .filter(Boolean);
  return origins.length > 0 ? [...new Set(origins)] : ['http://localhost:3000'];
}

/** CORS origin callback: exact allow-list, plus same-origin/no-origin tools. */
export function corsOrigin(allowed: string[]) {
  return (
    origin: string | undefined,
    callback: (err: Error | null, allow?: boolean) => void
  ): void => {
    if (!origin || allowed.includes(origin)) callback(null, true);
    else callback(new Error(`Origin ${origin} is not allowed by CORS`));
  };
}

export function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), display-capture=(self)');
  if (process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  res.removeHeader('X-Powered-By');
  next();
}

export interface RequestWithId extends Request {
  requestId?: string;
}

export function requestContext(req: RequestWithId, res: Response, next: NextFunction): void {
  const incoming = req.headers['x-request-id'];
  req.requestId =
    typeof incoming === 'string' && /^[\w-]{8,128}$/.test(incoming) ? incoming : randomUUID();
  res.setHeader('X-Request-Id', req.requestId);
  const started = process.hrtime.bigint();
  res.on('finish', () => {
    if (req.path === '/health') return; // keep health probes out of the logs
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    logger.info(
      `${req.method} ${req.originalUrl} ${res.statusCode} ${ms.toFixed(1)}ms rid=${req.requestId}`
    );
  });
  next();
}

interface Bucket {
  count: number;
  resetAt: number;
}

export interface RateLimitOptions {
  windowMs: number;
  max: number;
  /** Env vars that can override windowMs/max at deploy time. */
  envPrefix?: string;
  message?: string;
}

export function rateLimit(options: RateLimitOptions) {
  const windowMs = Number(
    (options.envPrefix && process.env[`${options.envPrefix}_WINDOW_MS`]) || options.windowMs
  );
  const max = Number(
    (options.envPrefix && process.env[`${options.envPrefix}_MAX`]) || options.max
  );
  const buckets = new Map<string, Bucket>();
  let lastSweep = Date.now();

  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.path === '/health') return next();
    const now = Date.now();
    if (now - lastSweep > windowMs) {
      lastSweep = now;
      for (const [key, bucket] of buckets) if (bucket.resetAt <= now) buckets.delete(key);
    }
    const key = `${req.ip || req.socket.remoteAddress || 'unknown'}:${req.baseUrl}${req.path}`;
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    res.setHeader('RateLimit-Limit', String(max));
    res.setHeader('RateLimit-Remaining', String(Math.max(0, max - bucket.count)));
    res.setHeader('RateLimit-Reset', String(Math.ceil((bucket.resetAt - now) / 1000)));
    if (bucket.count > max) {
      res.setHeader('Retry-After', String(Math.ceil((bucket.resetAt - now) / 1000)));
      res.status(429).json({
        error: options.message || 'Too many requests, please retry later',
      });
      return;
    }
    next();
  };
}

/** Sensible defaults: generous API limit, strict auth limit. */
export const apiRateLimit = () =>
  rateLimit({ windowMs: 60_000, max: 300, envPrefix: 'RATE_LIMIT_API' });
export const authRateLimit = () =>
  rateLimit({
    windowMs: 15 * 60_000,
    max: 30,
    envPrefix: 'RATE_LIMIT_AUTH',
    message: 'Too many authentication attempts, please retry later',
  });

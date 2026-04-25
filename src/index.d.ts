import type { IncomingMessage, ServerResponse } from 'node:http';

export interface RateLimitResult {
  allowed: boolean;
  skipped?: boolean;
  key?: string;
  limit: number;
  remaining: number;
  resetAt: Date;
  retryAfterMs: number;
}

export interface RateLimitInput {
  key?: string;
  cost?: number;
  req?: IncomingMessage & {
    ip?: string;
    headers?: Record<string, string | string[] | undefined>;
  };
  res?: ServerResponse;
  [property: string]: unknown;
}

export interface RateLimitStore {
  get(key: string): Promise<Bucket | undefined> | Bucket | undefined;
  set(key: string, bucket: Bucket): Promise<void> | void;
  delete?(key: string): Promise<void> | void;
}

export interface Bucket {
  tokens: number;
  updatedAt: number;
  expiresAt: number;
}

export interface RateLimiterOptions {
  limit?: number;
  windowMs?: number;
  store?: RateLimitStore;
  keyGenerator?: (input: RateLimitInput) => string | Promise<string>;
  skip?: (input: RateLimitInput) => boolean | Promise<boolean>;
  onLimit?: (input: RateLimitInput, result: RateLimitResult) => void | Promise<void>;
  now?: () => number;
  statusCode?: number;
  message?: string;
  headers?: boolean;
  handler?: (
    req: RateLimitInput['req'],
    res: ServerResponse,
    next: (error?: unknown) => void,
    result: RateLimitResult
  ) => void;
}

export class MemoryStore implements RateLimitStore {
  constructor(options?: { cleanupIntervalMs?: number; now?: () => number });
  get(key: string): Promise<Bucket | undefined>;
  set(key: string, bucket: Bucket): Promise<void>;
  delete(key: string): Promise<void>;
  cleanup(): void;
  close(): void;
}

export function createRateLimiter(options?: RateLimiterOptions): {
  check(input?: RateLimitInput): Promise<RateLimitResult>;
  middleware(options?: RateLimiterOptions): (req: RateLimitInput['req'], res: ServerResponse, next: (error?: unknown) => void) => Promise<void>;
};

export function expressRateLimit(options?: RateLimiterOptions): (req: RateLimitInput['req'], res: ServerResponse, next: (error?: unknown) => void) => Promise<void>;

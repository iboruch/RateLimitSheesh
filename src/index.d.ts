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
  consume?(
    key: string,
    options: ConsumeOptions
  ): Promise<ConsumeResult> | ConsumeResult;
}

export interface Bucket {
  tokens: number;
  updatedAt: number;
  expiresAt: number;
}

export interface ConsumeOptions {
  cost: number;
  limit: number;
  windowMs: number;
  now: number;
}

export interface ConsumeResult {
  allowed: boolean;
  tokens: number;
  remaining: number;
  resetAt: Date;
  retryAfterMs: number;
  bucket?: Bucket;
}

export interface RedisClientLike {
  get(key: string): Promise<string | null> | string | null;
  set(
    key: string,
    value: string,
    optionsOrMode?: { PX: number } | 'PX',
    ttlMs?: number
  ): Promise<unknown> | unknown;
  del(key: string): Promise<unknown> | unknown;
  eval(
    script: string,
    optionsOrNumKeys: { keys: string[]; arguments: string[] } | number,
    ...args: string[]
  ): Promise<unknown[]> | unknown[];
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
  consume(key: string, options: ConsumeOptions): Promise<ConsumeResult>;
  cleanup(): void;
  close(): void;
}

export class RedisStore implements RateLimitStore {
  constructor(options: { client: RedisClientLike; prefix?: string; now?: () => number });
  get(key: string): Promise<Bucket | undefined>;
  set(key: string, bucket: Bucket): Promise<void>;
  delete(key: string): Promise<void>;
  consume(key: string, options: ConsumeOptions): Promise<ConsumeResult>;
}

export function createRateLimiter(options?: RateLimiterOptions): {
  check(input?: RateLimitInput): Promise<RateLimitResult>;
  middleware(options?: RateLimiterOptions): (req: RateLimitInput['req'], res: ServerResponse, next: (error?: unknown) => void) => Promise<void>;
};

export function expressRateLimit(options?: RateLimiterOptions): (req: RateLimitInput['req'], res: ServerResponse, next: (error?: unknown) => void) => Promise<void>;

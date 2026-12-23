import Redis from 'ioredis';
import dns from 'dns';
import { URL } from 'url';

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  retryAfterSeconds: number;
}

export type LoginReservation = { backend: 'redis' | 'memory'; accountKey: string; pairKey: string; token: string };
export type LoginAdmission = { allowed: true; reservation: LoginReservation } | { allowed: false; retryAfterSeconds: number };
type LoginCount = { count: number; expires: number };
type LoginState = { global?: LoginCount; pairs: Map<string, LoginCount>; inFlight: Map<string, { pairKey: string; expires: number }>; slot?: LoginCount };

export interface SharedStoreConfig {
  redisUrl?: string;
  redisHost?: string;
  redisPort?: number;
  redisPassword?: string;
}

class SharedStore {
  private redisClient: Redis | null = null;
  private isRedisConnected = false;
  private memoryRateLimits = new Map<string, { count: number; resetTime: number }>();
  private memoryLogin = new Map<string, LoginState>();
  private memoryCleanupTimer: NodeJS.Timeout | null = null;

  constructor() {
    this.initMemoryCleanup();
    this.initRedis();
  }

  private initMemoryCleanup(): void {
    this.memoryCleanupTimer = setInterval(() => {
      const now = Date.now();
      for (const [key, data] of this.memoryRateLimits.entries()) {
        if (now > data.resetTime) {
          this.memoryRateLimits.delete(key);
        }
      }
      for (const [key, state] of this.memoryLogin) {
        for (const [token, entry] of state.inFlight) if (entry.expires <= now) state.inFlight.delete(token);
        for (const [pair, entry] of state.pairs) if (entry.expires <= now) state.pairs.delete(pair);
        if (state.global?.expires && state.global.expires <= now) state.global = undefined;
        if (state.slot?.expires && state.slot.expires <= now) state.slot = undefined;
        if (!state.global && !state.slot && !state.pairs.size && !state.inFlight.size) this.memoryLogin.delete(key);
      }
    }, 2 * 60 * 1000);

    if (this.memoryCleanupTimer.unref) {
      this.memoryCleanupTimer.unref();
    }
  }

  private closeRedisSilently(): void {
    this.isRedisConnected = false;
    try {
      this.redisClient?.disconnect();
    } catch (_) {}
    this.redisClient = null;
  }

  private initRedis(): void {
    const rawUrl = process.env.REDIS_URL?.trim();
    const rawHost = process.env.REDIS_HOST?.trim();
    const redisPort = Number(process.env.REDIS_PORT) || 6379;
    const redisPassword = process.env.REDIS_PASSWORD || undefined;

    if (!rawUrl && !rawHost) {
      console.log('[SharedStore] No REDIS_URL or REDIS_HOST configured. Using active in-memory store adapter (single-node mode).');
      return;
    }

    // Determine target hostname for pre-flight resolution check
    let targetHost = rawHost || '';
    if (rawUrl) {
      try {
        const parsed = new URL(rawUrl);
        targetHost = parsed.hostname;
      } catch (_) {
        targetHost = rawUrl.split('@').pop()?.split(':')[0] || '';
      }
    }

    if (!targetHost) {
      console.log('[SharedStore] Notice: Redis host not specified. Operating with active in-memory store adapter.');
      return;
    }

    // Pre-flight check: Verify if the Redis host is resolvable in the current network environment.
    // This prevents noise and DNS resolution errors (e.g. Render private hostnames red-* when running outside the internal VPC).
    dns.lookup(targetHost, (dnsErr, address) => {
      if (dnsErr || !address) {
        console.log(`[SharedStore] Notice: Redis host '${targetHost}' is not reachable in this environment (${dnsErr?.code || 'UNRESOLVABLE'}). Running with in-memory adapter.`);
        return;
      }

      // Hostname is resolvable; attempt clean lazy connection
      this.connectRedis(rawUrl, targetHost, redisPort, redisPassword);
    });
  }

  private connectRedis(
    redisUrl?: string,
    redisHost?: string,
    redisPort?: number,
    redisPassword?: string
  ): void {
    try {
      const redisOptions = {
        lazyConnect: true,
        enableReadyCheck: true,
        maxRetriesPerRequest: 1,
        connectTimeout: 4000,
        retryStrategy: (times: number) => {
          if (times > 3) {
            this.closeRedisSilently();
            return null; // Stop reconnecting after 3 attempts, rely on memory fallback
          }
          return Math.min(times * 300, 1500);
        },
      };

      if (redisUrl) {
        const masked = redisUrl.replace(/:([^@/]+)@/, ':****@');
        console.log(`[SharedStore] Connecting to distributed Redis store at: ${masked}`);
        this.redisClient = new Redis(redisUrl, redisOptions);
      } else if (redisHost) {
        console.log(`[SharedStore] Connecting to distributed Redis store at: ${redisHost}:${redisPort}`);
        this.redisClient = new Redis({
          host: redisHost,
          port: redisPort,
          password: redisPassword,
          ...redisOptions,
        });
      }

      if (!this.redisClient) return;

      this.redisClient.on('error', (err: any) => {
        this.isRedisConnected = false;
        if (err.code === 'EAI_AGAIN' || err.code === 'ENOTFOUND' || err.code === 'ECONNREFUSED') {
          this.closeRedisSilently();
        }
      });

      this.redisClient.on('connect', () => {
        this.isRedisConnected = true;
      });

      this.redisClient.on('ready', () => {
        this.isRedisConnected = true;
      });

      this.redisClient.on('close', () => {
        this.isRedisConnected = false;
      });

      this.redisClient
        .connect()
        .then(() => {
          this.isRedisConnected = true;
          console.log('[SharedStore] Successfully connected to distributed Redis store.');
        })
        .catch((err: any) => {
          this.closeRedisSilently();
          console.log(`[SharedStore] Notice: Redis connection unavailable (${err.message}). Seamlessly active in in-memory mode.`);
        });
    } catch (err: any) {
      this.closeRedisSilently();
      console.log(`[SharedStore] Notice: Redis client initialization skipped (${err.message}). Operating in in-memory mode.`);
    }
  }

  public isRedisActive(): boolean {
    return Boolean(this.isRedisConnected && this.redisClient && this.redisClient.status === 'ready');
  }

  public async reserveLoginAttempt(accountKey: string, pairKey: string, token: string): Promise<LoginAdmission> {
    const useRedis = this.isRedisActive();
    if (process.env.NODE_ENV === 'production' && !useRedis) throw new Error('LOGIN_SECURITY_STORE_UNAVAILABLE');
    if (useRedis && this.redisClient) {
      const script = `
        local t = redis.call('TIME'); local now = t[1] * 1000 + math.floor(t[2] / 1000)
        redis.call('ZREMRANGEBYSCORE', KEYS[3], '-inf', now)
        redis.call('ZREMRANGEBYSCORE', KEYS[4], '-inf', now)
        local failed = tonumber(redis.call('GET', KEYS[1]) or '0')
        local active = redis.call('ZCARD', KEYS[3])
        if failed + active >= 6 then
          local ttl = redis.call('PTTL', KEYS[1]); local first = redis.call('ZRANGE', KEYS[3], 0, 0, 'WITHSCORES')
          if #first > 0 then local wait = tonumber(first[2]) - now; if ttl < 0 or wait < ttl then ttl = wait end end
          return {0, math.max(1, math.ceil(math.max(1,ttl)/1000))}
        end
        local global = tonumber(redis.call('GET', KEYS[2]) or '0') + redis.call('ZCARD', KEYS[4])
        if global >= 30 then
          if redis.call('EXISTS', KEYS[5]) == 1 then return {0, math.max(1,math.ceil(redis.call('PTTL', KEYS[5])/1000))} end
          redis.call('SET', KEYS[5], '1', 'PX', 30000)
        end
        redis.call('ZADD', KEYS[3], now + 120000, ARGV[1]); redis.call('PEXPIRE', KEYS[3], 120000)
        redis.call('ZADD', KEYS[4], now + 120000, ARGV[1]); redis.call('PEXPIRE', KEYS[4], 120000)
        return {1, 0}
      `;
      try {
        const result = await this.redisClient.eval(script, 5, `ratelimit:${pairKey}`, `ratelimit:${accountKey}`, `loginflight:${pairKey}`, `loginflight:${accountKey}`, `loginrisk:${accountKey}`, token) as [number, number];
        return Number(result[0]) === 1 ? { allowed: true, reservation: { backend: 'redis', accountKey, pairKey, token } } : { allowed: false, retryAfterSeconds: Number(result[1]) };
      } catch { throw new Error('LOGIN_SECURITY_STORE_UNAVAILABLE'); }
    }
    // No await in this branch: admission and reservation are atomic within one process.
    const now = Date.now();
    const state: LoginState = this.memoryLogin.get(accountKey) ?? { pairs: new Map(), inFlight: new Map() };
    this.memoryLogin.set(accountKey, state);
    for (const [id, entry] of state.inFlight) if (entry.expires <= now) state.inFlight.delete(id);
    for (const [pair, entry] of state.pairs) if (entry.expires <= now) state.pairs.delete(pair);
    if (state.global && state.global.expires <= now) state.global = undefined;
    if (state.slot && state.slot.expires <= now) state.slot = undefined;
    const pairFailures = state.pairs.get(pairKey);
    const pairFlights = [...state.inFlight.values()].filter((entry) => entry.pairKey === pairKey);
    if ((pairFailures?.count ?? 0) + pairFlights.length >= 6) {
      const expiries = [pairFailures?.expires, ...pairFlights.map((entry) => entry.expires)].filter((value): value is number => typeof value === 'number');
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((Math.min(...expiries) - now) / 1000)) };
    }
    if ((state.global?.count ?? 0) + state.inFlight.size >= 30) {
      if (state.slot) return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((state.slot.expires - now) / 1000)) };
      state.slot = { count: 1, expires: now + 30000 };
    }
    state.inFlight.set(token, { pairKey, expires: now + 120000 });
    return { allowed: true, reservation: { backend: 'memory', accountKey, pairKey, token } };
  }

  public async finalizeLoginAttempt(reservation: LoginReservation, outcome: 'failure' | 'release'): Promise<{ pairCount: number; retryAfterSeconds: number; finalized: boolean }> {
    const { accountKey, pairKey, token, backend } = reservation;
    if (backend === 'redis') {
      if (!this.isRedisActive() || !this.redisClient) throw new Error('LOGIN_SECURITY_STORE_UNAVAILABLE');
      const script = `
        local t = redis.call('TIME'); local now = t[1] * 1000 + math.floor(t[2] / 1000)
        local score = redis.call('ZSCORE', KEYS[3], ARGV[1])
        if not score or tonumber(score) <= now then return {0, 0, 0} end
        redis.call('ZREM', KEYS[3], ARGV[1]); redis.call('ZREM', KEYS[4], ARGV[1])
        if ARGV[2] == 'failure' then
          local pair = redis.call('INCR', KEYS[1]); if pair == 1 then redis.call('PEXPIRE', KEYS[1], 900000) end
          local global = redis.call('INCR', KEYS[2]); if global == 1 then redis.call('PEXPIRE', KEYS[2], 900000) end
          return {1, pair, math.max(1,math.ceil(redis.call('PTTL', KEYS[1])/1000))}
        end
        return {1, 0, 0}
      `;
      try {
        const result = await this.redisClient.eval(script, 4, `ratelimit:${pairKey}`, `ratelimit:${accountKey}`, `loginflight:${pairKey}`, `loginflight:${accountKey}`, token, outcome) as [number, number, number];
        return { finalized: Number(result[0]) === 1, pairCount: Number(result[1]), retryAfterSeconds: Number(result[2]) };
      } catch { throw new Error('LOGIN_SECURITY_STORE_UNAVAILABLE'); }
    }
    if (process.env.NODE_ENV === 'production') throw new Error('LOGIN_SECURITY_STORE_UNAVAILABLE');
    const state = this.memoryLogin.get(accountKey);
    const entry = state?.inFlight.get(token);
    if (!state || !entry || entry.expires <= Date.now() || entry.pairKey !== pairKey) return { finalized: false, pairCount: 0, retryAfterSeconds: 0 };
    state.inFlight.delete(token);
    if (outcome !== 'failure') return { finalized: true, pairCount: 0, retryAfterSeconds: 0 };
    const now = Date.now();
    const prior = state.pairs.get(pairKey);
    const pair = prior && prior.expires > now ? prior : { count: 0, expires: now + 900000 };
    pair.count++;
    state.pairs.set(pairKey, pair);
    const global = state.global && state.global.expires > now ? state.global : { count: 0, expires: now + 900000 };
    global.count++;
    state.global = global;
    return { finalized: true, pairCount: pair.count, retryAfterSeconds: Math.max(1, Math.ceil((pair.expires - now) / 1000)) };
  }

  /**
   * Distributed rate limit evaluation. Uses atomic Redis increments or safe local memory fallback.
   */
  public async checkRateLimit(
    key: string,
    max: number,
    windowMs: number
  ): Promise<RateLimitResult> {
    const now = Date.now();

    // 1. If Redis is active, perform atomic distributed rate limiting
    if (this.isRedisActive() && this.redisClient) {
      try {
        const redisKey = `ratelimit:${key}`;
        // Lua script ensures atomic INCR and PEXPIRE on first access
        const luaScript = `
          local current = redis.call('INCR', KEYS[1])
          if current == 1 then
            redis.call('PEXPIRE', KEYS[1], ARGV[1])
          end
          local ttl = redis.call('PTTL', KEYS[1])
          return { current, ttl }
        `;

        const res = (await this.redisClient.eval(
          luaScript,
          1,
          redisKey,
          windowMs
        )) as [number, number];

        const count = Number(res[0]);
        const ttlMs = Number(res[1]) > 0 ? Number(res[1]) : windowMs;
        const retryAfterSeconds = Math.max(1, Math.ceil(ttlMs / 1000));

        return {
          allowed: count <= max,
          count,
          retryAfterSeconds,
        };
      } catch (_) {
        // Safe fallback to in-memory evaluation
      }
    }

    // 2. Safe in-memory fallback
    const record = this.memoryRateLimits.get(key);
    if (!record || now > record.resetTime) {
      this.memoryRateLimits.set(key, { count: 1, resetTime: now + windowMs });
      return { allowed: true, count: 1, retryAfterSeconds: Math.ceil(windowMs / 1000) };
    }

    record.count++;
    const retryAfterSeconds = Math.max(1, Math.ceil((record.resetTime - now) / 1000));

    return {
      allowed: record.count <= max,
      count: record.count,
      retryAfterSeconds,
    };
  }

  public getStatus() {
    return {
      type: this.isRedisActive() ? 'redis' : 'in-memory',
      isRedisConnected: this.isRedisConnected,
      isRedisActive: this.isRedisActive(),
    };
  }

  public async close(): Promise<void> {
    if (this.memoryCleanupTimer) {
      clearInterval(this.memoryCleanupTimer);
      this.memoryCleanupTimer = null;
    }
    this.closeRedisSilently();
  }
}

export const sharedStore = new SharedStore();

import 'dotenv/config';

import express from 'express';
import { createServer as createViteServer } from 'vite';
import routes from './backend/routes.ts';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import {
  closeMongoDB,
  connectMongoDB,
  registerConnectionListeners,
  stopBackgroundMongoReconnect,
} from './backend/database.ts';
import { runLocalSuperAdminStartup } from './backend/services/localSuperAdminInit.ts';
import { createHealthRouter } from './backend/routes/health.ts';
import { getJwtSecret, parseCookies } from './backend/middleware/auth.ts';
import { createRateLimiter } from './backend/middleware/rateLimiter.ts';
import { errorHandler } from './backend/middleware/errorHandler.ts';
import { requestIdMiddleware } from './backend/middleware/requestContext.ts';
import { startAssessmentDeadlineWorker } from './backend/services/assessmentDeadlineWorker.ts';

const apiIngressRateLimiter = createRateLimiter({
  prefix: 'api_ingress',
  windowMs: 60 * 1000,
  max: 600,
  message: 'Too many API requests. Please try again shortly.',
});

async function startServer() {
  const app = express();

  // SEC-03: Configure Express 'trust proxy' to prevent X-Forwarded-For IP spoofing
  // - In production (e.g. Google Cloud Run or reverse proxy), trust 1 proxy hop by default
  //   so req.ip is extracted from the trusted proxy header rather than client-controlled input.
  // - Allow explicit override via TRUST_PROXY (e.g. '1', '2', 'loopback', 'true', 'false').
  // - In development/test, default to 'loopback' to allow local testing while preventing spoofing.
  const rawTrustProxy = process.env.TRUST_PROXY?.trim();
  let trustProxySetting: boolean | number | string | string[];
  if (rawTrustProxy !== undefined && rawTrustProxy !== '') {
    if (rawTrustProxy === 'true') {
      trustProxySetting = true;
    } else if (rawTrustProxy === 'false') {
      trustProxySetting = false;
    } else if (!isNaN(Number(rawTrustProxy))) {
      trustProxySetting = parseInt(rawTrustProxy, 10);
    } else if (rawTrustProxy.includes(',')) {
      trustProxySetting = rawTrustProxy.split(',').map((s) => s.trim());
    } else {
      trustProxySetting = rawTrustProxy;
    }
  } else {
    trustProxySetting = process.env.NODE_ENV === 'production' ? 1 : 'loopback';
  }
  app.set('trust proxy', trustProxySetting);

  app.use(requestIdMiddleware);

  // Parse command line arguments (--port, --host)
  let cliPort: number | undefined;
  let cliHost: string | undefined;
  for (let i = 2; i < process.argv.length; i++) {
    const arg = process.argv[i];
    if (arg === '--port' && process.argv[i + 1]) {
      const p = parseInt(process.argv[i + 1], 10);
      if (!isNaN(p) && p > 0) cliPort = p;
    } else if (arg.startsWith('--port=')) {
      const p = parseInt(arg.split('=')[1], 10);
      if (!isNaN(p) && p > 0) cliPort = p;
    } else if (arg === '--host' && process.argv[i + 1]) {
      cliHost = process.argv[i + 1];
    } else if (arg.startsWith('--host=')) {
      cliHost = arg.split('=')[1];
    }
  }

  // Port configuration:
  // - In AI Studio and Nginx proxy setups, the dev server listens on port 3000 (proxied from 8080).
  // - If DEFAULT_APP_PORT is defined (e.g. 3000), prefer it over PORT (which Nginx binds on 8080).
  // - In standalone production Cloud Run containers without Nginx, bind to process.env.PORT.
  const isDevCommand = process.env.npm_lifecycle_event === 'dev' || process.env.NODE_ENV !== 'production';
  const defaultPort = Number(process.env.DEFAULT_APP_PORT) || 3000;
  let targetPort: number;
  if (cliPort) {
    targetPort = cliPort;
  } else if (process.env.DEFAULT_APP_PORT) {
    targetPort = Number(process.env.DEFAULT_APP_PORT);
  } else if (isDevCommand) {
    targetPort = 3000;
  } else {
    targetPort = Number(process.env.PORT) || 3000;
  }

  const fallbackPort = 3000;
  const HOST = cliHost || process.env.HOST || '0.0.0.0';

  // SEC-05: JWT_SECRET validation at startup. In production, fails immediately if missing or < 32 chars.
  getJwtSecret();

  // Register database connection lifecycle listeners
  registerConnectionListeners();

  // Connect to the configured database and verify/initialize Super Admin before starting
  // Vite or the HTTP server. Never treat a connection or query failure as "not found".
  const dbInfo = await connectMongoDB();
  if (!dbInfo.isConnected) {
    console.error('Error: Database connection failed. Startup aborted.');
    await closeMongoDB();
    process.exitCode = 1;
    return;
  }

  const initResult = await runLocalSuperAdminStartup();
  if (initResult.status !== 'exists' && initResult.status !== 'created') {
    await closeMongoDB();
    process.exitCode = initResult.exitCode;
    return;
  }

  // SEC-MED-05 & SEC-05: HTTP Security Headers Middleware & Hardened CSP
  app.use((req, res, next) => {
    const nonce = crypto.randomBytes(16).toString('base64');
    res.locals.nonce = nonce;

    // Parse incoming cookies into req.cookies
    if (!req.cookies) {
      req.cookies = parseCookies(req.headers.cookie);
    }

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    res.setHeader('X-XSS-Protection', '1; mode=block');

    // Hardened CSP: No unsafe-eval, no raw unsafe-inline for scripts (nonce-guarded), strict base-uri and object-src
    const cspDirectives = [
      "default-src 'self'",
      `script-src 'self' 'nonce-${nonce}'`,
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com data:",
      "img-src 'self' data: blob: https:",
      "connect-src 'self' ws: wss:",
      "frame-ancestors 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join('; ');

    const isCspReportOnly = process.env.CSP_REPORT_ONLY === 'true';
    if (isCspReportOnly) {
      res.setHeader('Content-Security-Policy-Report-Only', cspDirectives);
    } else {
      res.setHeader('Content-Security-Policy', cspDirectives);
    }

    next();
  });

  // Normalize consecutive slashes in request paths to prevent path confusion (e.g. "//788887" -> "/788887", "//api" -> "/api")
  app.use((req, _res, next) => {
    const [pathname, ...queryParts] = req.url.split('?');
    const normalizedPath = pathname.replace(/\/+/g, '/');
    if (normalizedPath !== pathname) {
      req.url = queryParts.length > 0 ? `${normalizedPath}?${queryParts.join('?')}` : normalizedPath;
    }
    next();
  });

  // Limit API traffic using req.ip (and the configured trusted-proxy setting)
  // before any route-specific JSON parser can buffer a request body.
  app.use('/api', apiIngressRateLimiter);

  // Root liveness and API readiness probes; public responses omit connection details.
  app.use(createHealthRouter());

  // Serve downloadable static assets
  app.use(express.static(path.resolve(process.cwd(), 'public')));

  // Mount API endpoints
  app.use('/api', routes);

  // 404 Catch-All for unmatched /api/* endpoints
  // Ensures unknown API requests return HTTP 404 JSON in both dev and production
  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });
  app.all('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  // Determine whether running in production mode
  const distPath = path.resolve(process.cwd(), 'dist');
  const hasDist = fs.existsSync(path.resolve(distPath, 'index.html'));
  const isProduction = Boolean(hasDist && process.env.NODE_ENV === 'production' && process.env.npm_lifecycle_event !== 'dev');

  let viteServer: Awaited<ReturnType<typeof createViteServer>> | null = null;
  if (isProduction && hasDist) {
    console.log(`[System] Running in production mode, serving built SPA from: ${distPath}`);
    app.use(express.static(distPath));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path === '/health') {
        return next();
      }
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  } else {
    console.log('[System] Running in development mode with Vite middleware');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'custom',
      html: {
        cspNonce: '__VITE_CSP_NONCE__',
      },
    });
    viteServer = vite;
    app.use(vite.middlewares);

    app.get('*', async (req, res, next) => {
      if (
        req.path.startsWith('/api') ||
        req.path === '/health' ||
        req.path === '/favicon.ico'
      ) {
        return next();
      }

      const accept = req.headers.accept || '';
      const secFetchDest = req.headers['sec-fetch-dest'];
      const ext = path.extname(req.path);
      if (
        secFetchDest === 'script' ||
        secFetchDest === 'style' ||
        secFetchDest === 'image' ||
        secFetchDest === 'font' ||
        (ext && ext !== '.html') ||
        (accept && !accept.includes('text/html') && !accept.includes('*/*'))
      ) {
        return next();
      }

      try {
        const templatePath = path.resolve(process.cwd(), 'index.html');
        let html = await fs.promises.readFile(templatePath, 'utf-8');
        html = await vite.transformIndexHtml('/index.html', html, req.originalUrl);
        const nonce = String(res.locals.nonce || '');
        html = html.replace(/__VITE_CSP_NONCE__/g, () => nonce);
        res.status(200).set('Content-Type', 'text/html; charset=utf-8').send(html);
      } catch (err) {
        next(err);
      }
    });
  }

  // Final application-level error boundary. Keep it after route and SPA middleware.
  app.use(errorHandler);

  let activeServer: any = null;
  const stopAssessmentDeadlineWorker = startAssessmentDeadlineWorker();

  function startListening(port: number, fallback?: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const serverInstance = app.listen(port, HOST);
      const onError = (err: NodeJS.ErrnoException) => {
        serverInstance.removeListener('listening', onListening);
        if (err.code === 'EADDRINUSE' && fallback && fallback !== port) {
          console.warn(`[System] Port ${port} is in use (EADDRINUSE), attempting fallback to port ${fallback}...`);
          startListening(fallback).then(resolve, reject);
        } else {
          reject(err);
        }
      };
      const onListening = () => {
        serverInstance.removeListener('error', onError);
        activeServer = serverInstance;
        console.log(`[System] Server listening on ${HOST}:${port} (mode: ${isProduction ? 'production' : 'development'})`);
        resolve();
      };
      serverInstance.once('error', onError);
      serverInstance.once('listening', onListening);
    });
  }

  let shuttingDown = false;
  const cleanShutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    stopBackgroundMongoReconnect();
    const finishShutdown = async () => {
      await stopAssessmentDeadlineWorker();
      if (viteServer) {
        await viteServer.close().catch(() => undefined);
      }
      await closeMongoDB();
      process.exit(0);
    };
    if (activeServer) {
      activeServer.close(() => {
        void finishShutdown();
      });
    } else {
      void finishShutdown();
    }
  };
  process.on('SIGTERM', cleanShutdown);
  process.on('SIGINT', cleanShutdown);

  process.on('unhandledRejection', (reason) => {
    console.warn(JSON.stringify({ timestamp: new Date().toISOString(), event: 'unhandledRejection', errorType: reason instanceof Error ? 'Error' : typeof reason }));
  });

  try {
    await startListening(targetPort, fallbackPort);
    console.log('Application started successfully.');
  } catch (err: any) {
    await stopAssessmentDeadlineWorker();
    console.error(`[System] Server listen error:`, err?.message || err);
    if (viteServer) {
      await viteServer.close().catch(() => undefined);
    }
    await closeMongoDB();
    process.exitCode = 1;
  }
}

startServer().catch(async (err) => {
  console.error('[System] Failed to start server:', err?.message || err);
  await closeMongoDB();
  process.exit(1);
});


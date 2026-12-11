# System Architecture

## Application at a glance

The checked-in browser application uses React, TypeScript, and Vite. An Express server provides the `/api` HTTP API, connects to MongoDB through Mongoose, and serves the frontend. In development, Express runs Vite in middleware mode; after a build, it serves the frontend from `dist/` when running in production mode.

```text
Browser
  │
  ├── React + TypeScript UI
  │     index.html → src/main.tsx → src/App.tsx
  │
  └── HTTP requests to /api
          │
          ▼
      Express server (server.ts)
          ├── API router (backend/routes.ts)
          ├── Middleware and backend services (backend/)
          └── Mongoose models (database/models.ts)
                    │
                    ▼
                 MongoDB
```

The API is implemented as HTTP routes and is not tied in its route definitions to a specific UI framework. The checked-in client is React. Older documentation mentions Flutter Web and Android, but this repository does not include Flutter source or build configuration; that does not determine whether a Flutter client is maintained or supported elsewhere.

## Responsibilities

### Frontend

- `index.html` is the Vite HTML entry and loads `src/main.tsx`.
- `src/main.tsx` mounts the React app; `src/App.tsx` manages the application shell, session flow, and role-based portal selection.
- `src/components/` contains the Super Admin and School Admin dashboards, Student portal, publishing and question-bank interfaces, previews, reports, and shared interface components.
- `src/context/` contains React context, and `src/utils/` contains frontend utilities.
- The browser UI calls the backend API using `/api` paths.

### Backend

- `server.ts` configures Express, security and rate-limit middleware, static file serving, API mounting, and Vite integration in development.
- `backend/routes.ts` defines the API router. Authentication and role checks are supported by `backend/middleware/`; reusable backend behavior is in `backend/services/`.
- `backend/database.ts` manages the MongoDB connection. `database/models.ts` defines the Mongoose models and schemas.
- In production mode, `server.ts` serves the built frontend from `dist/` as well as the API.

### Database and scripts

- `database/models.ts` defines persisted application entities, including users, schools, questions, assessments, assignments, sessions, history, and templates.
- `backend/database.ts` accepts `MONGO_URI` as the only connection URI and enforces `puzzles_assessment_dev` as the only database. A conflicting legacy `MONGO_DB_NAME` causes startup to fail before connecting.
- Normal startup and reconnection only connect; they do not create collections, indexes, or administrator records. Automatic Mongoose collection and index creation are disabled.
- `scripts/provision-mongodb.ts` is invoked only by `npm run db:provision` to explicitly create missing collections and critical indexes, then create the initial administrator only if none exists.
- `scripts/provision-mongodb-indexes.ts` is invoked only by `npm run db:provision-indexes` to explicitly provision declared model indexes.
- Both explicit scripts validate the active connection against `puzzles_assessment_dev`; neither script is part of server startup.

The application does not support a separate local-test, staging, or alternate database name. Database credentials and the URI host belong in the private `.env` file and must not be logged.

## Repository layout

```text
project-root/
├── backend/
│   ├── middleware/
│   │   ├── auth.ts
│   │   └── rateLimiter.ts
│   ├── services/
│   │   ├── authSessions.ts
│   │   ├── questionScoring.ts
│   │   ├── randomEngine.ts
│   │   ├── s3Service.ts
│   │   ├── sharedStore.ts
│   │   └── studentQuestionSerializer.ts
│   ├── database.ts
│   ├── routes.ts
│   └── types.ts
├── database/
│   └── models.ts
├── docs/
│   ├── architecture.md
│   ├── requirements.md
│   └── FLUTTER_BACKEND_SETUP.md
├── public/
├── scripts/
│   ├── provision-mongodb.ts
│   └── provision-mongodb-indexes.ts
├── src/
│   ├── components/
│   ├── context/
│   ├── utils/
│   ├── App.tsx
│   ├── index.css
│   ├── main.tsx
│   └── types.ts
├── index.html
├── server.ts
├── package.json
├── tsconfig.json
└── vite.config.ts
```

## Development and build flow

The commands below match the scripts in the root `package.json`:

| Command | Script behavior |
| --- | --- |
| `npm run dev` | Runs `tsx server.ts`. The server starts Express and attaches Vite middleware for the frontend. |
| `npm run build` | Runs `vite build`, then bundles `server.ts` with esbuild to `dist/server.js`. |
| `npm start` | Runs `node dist/server.js`. Build first so the bundled server and frontend output exist. |
| `npm run preview` | Runs `vite preview` for the built frontend. |
| `npm run db:provision` | Explicitly provisions missing collections, critical indexes, and the initial administrator in `puzzles_assessment_dev`; server startup does not run it. |
| `npm run db:provision-indexes` | Runs `tsx scripts/provision-mongodb-indexes.ts`. |

The production-serving branch in `server.ts` requires `dist/index.html`, `NODE_ENV` to be `production`, and the process not to be running as the `dev` npm script. The production start command is therefore intended to follow `npm run build`.

## Client and platform scope

The current repository contains the React/Vite web client and the Express API. The API uses HTTP routes and can be called by a compatible client, but this repository alone cannot confirm support status for a separately maintained Flutter Web or Android client. `docs/FLUTTER_BACKEND_SETUP.md` contains Flutter-oriented setup guidance; its presence is historical documentation evidence, not proof of current external support status.

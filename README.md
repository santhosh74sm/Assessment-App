# Puzzles Assessment App

A school assessment platform with Super Admin and Student portals. It supports question-bank management, selected or rule-based random assessments, timed student attempts, and assessment history and reports.

## Technology stack

- **Frontend:** React 19, TypeScript, and Vite
- **Backend:** Node.js and Express
- **Database:** MongoDB with Mongoose
- **Authentication:** JWT-based sessions with a forced first-login password change
- **Assessment selection:** Rule-based adaptive question selection

The checked-in web application is the React/Vite client. The backend exposes an HTTP API under `/api`. The repository does not contain the Flutter client source or its build configuration; references to Flutter in older documentation do not establish whether a separately maintained Flutter client is supported.

## Project structure

```text
.
├── backend/
│   ├── middleware/       # Authentication and rate limiting
│   ├── services/         # Sessions, scoring, selection, storage, serialization
│   ├── database.ts       # MongoDB connection and related setup
│   ├── routes.ts         # Express API router
│   └── types.ts          # Backend type re-exports
├── database/
│   └── models.ts         # Mongoose schemas and models
├── docs/                 # Architecture, requirements, and setup documentation
├── public/               # Public files, including question-upload assets
├── scripts/
│   └── provision-mongodb-indexes.ts
├── src/
│   ├── components/       # React portal and feature components
│   ├── context/          # React contexts
│   ├── utils/            # Frontend utilities
│   ├── App.tsx           # Application shell and portal selection
│   └── main.tsx          # React/Vite browser entry point
├── index.html            # Vite HTML entry
├── server.ts             # Express server and Vite integration
├── vite.config.ts
├── package.json
└── tsconfig.json
```

## Run the application

Install dependencies with `npm install`, then use the scripts defined in `package.json`:

```bash
# Development: runs server.ts with tsx; the server uses Vite middleware.
npm run dev

# Build the frontend and bundle the Express server to dist/server.js.
npm run build

# Start the bundled server (run the build first).
npm start
```

`npm run preview` runs Vite's frontend preview command. The production start script is `npm start`, which runs the bundled Express server. The optional `npm run db:provision-indexes` script runs `scripts/provision-mongodb-indexes.ts`.

## Database configuration

`puzzles_assessment_dev` is the only database supported by this application. Set the MongoDB connection URI with `MONGO_URI`; the application forces the URI path and Mongoose database option to `puzzles_assessment_dev`. `MONGODB_URI` is not supported. A legacy `MONGO_DB_NAME` value is accepted only when it exactly matches the required database; a different value stops startup before connecting. Keep connection credentials in the private `.env` file and out of logs.

Normal server startup verifies the active MongoDB connection and checks whether a Super Admin account exists (by role) before starting the HTTP server:

- **If a Super Admin exists:** Startup continues normally without prompting or modifying existing accounts.
- **If no Super Admin exists in local development:** An interactive terminal prompt asks whether to create the initial Super Admin in the connected database. Passwords must be at least 8 characters long (AUTH-03), with hidden input and confirmation. The chosen password is final (no forced password change immediately after initialization).
- **If no Super Admin exists in production or non-local environments:** Interactive prompts are disabled and startup fails safely.
- **Explicit index provisioning:** Collections and declared indexes can still be provisioned explicitly with:

```bash
# Provisions declared indexes for all application models.
npm run db:provision-indexes
```

There is no public HTTP endpoint, browser setup UI, hardcoded default credential, or standalone provisioning script for initial Super Admin creation.

## Roles and capabilities

- **Super Admin:** Manage schools and students, question groups and questions, assessment publishing, templates, and reports/history.
- **School Admin:** Access the school-scoped portal represented by the application.
- **Student:** View assigned assessments, complete timed attempts, and view personal reports.

Authentication, authorization, assessment rules, persistence, and API responses are implemented in the backend. The React frontend presents the browser experience and calls that API. See [the architecture overview](docs/architecture.md) and [requirements](docs/requirements.md) for more detail.

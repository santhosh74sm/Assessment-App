# Puzzles Assessment App

A school assessment platform with Super Admin, School Admin, and Student portals. It supports question-bank management, selected or rule-based random assessments, timed student attempts, and assessment history and reports.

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

## Roles and capabilities

- **Super Admin:** Manage schools and school administrators, question groups and questions, assessment publishing, templates, and reports/history.
- **School Admin:** Access the school-scoped portal represented by the application.
- **Student:** View assigned assessments, complete timed attempts, and view personal reports.

Authentication, authorization, assessment rules, persistence, and API responses are implemented in the backend. The React frontend presents the browser experience and calls that API. See [the architecture overview](docs/architecture.md) and [requirements](docs/requirements.md) for more detail.

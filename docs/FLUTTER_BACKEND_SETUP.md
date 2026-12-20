# Puzzles App — Node.js + Express Backend Setup Guide

This guide is for running the **Node.js + Express + MongoDB** backend alongside your Flutter frontend located at:
`C:\Users\DELL\OneDrive\Documents\New folder\puzzles_app`

---

## 1. Directory Structure

Place the `backend` folder inside your `puzzles_app` project (or alongside it) without modifying any Flutter files:

```text
puzzles_app/
│
├── android/                   # Flutter Android files (Untouched)
├── ios/                       # Flutter iOS files (Untouched)
├── lib/                       # Flutter source code (Untouched)
├── pubspec.yaml               # Flutter dependencies (Untouched)
│
└── backend/                   # Node.js + Express Backend
    ├── server.ts              # Express HTTP server & API mounting
    ├── package.json           # Backend dependencies (express, mongoose, bcryptjs, jsonwebtoken, etc.)
    ├── tsconfig.json          # TypeScript config
    ├── .env                   # Private environment file including MONGO_URI and JWT settings
    │
    ├── backend/database.ts    # MongoDB connection; fixed target: puzzles_assessment_dev
    ├── database/models.ts     # Mongoose schemas and models
    │
    ├── middleware/
    │   └── auth.ts            # JWT authentication and school isolation middleware
    │
    ├── services/
    │   └── randomEngine.ts    # Rule-based adaptive question selection engine (zero AI)
    │
    └── routes.ts              # API endpoints for Flutter frontend & Admin web portal
```

---

## 2. Requirements & Prerequisites

1. **MongoDB Server**: Configure `MONGO_URI` in the private `.env` file for the intended MongoDB deployment. The application always targets `puzzles_assessment_dev`; it does not select another database from the URI path or a database-name setting. `MONGODB_URI` is not supported. A conflicting legacy `MONGO_DB_NAME` value is rejected before connecting.
2. **Node.js**: Node.js 18+ or 20+ installed.

---

## 3. Quick Start

### Step 1: Install Dependencies
```bash
npm install
```

### Step 2: Start the Backend Server
```bash
npm run dev
```
Server starts on: `http://localhost:3000` (or `http://10.0.2.2:3000` when accessed from the Android Emulator).

Normal server startup connects to the configured database and verifies whether a Super Admin exists (by role) before starting the HTTP server. Explicit index provisioning is available via `npm run db:provision-indexes`.

---

## 4. Initial Super Admin Setup

On local development startup against a database without any `super_admin` account, the backend terminal prompts interactively to create the initial Super Admin in the connected database:
- Username must be valid and unique (case-insensitive across usernames and Student IDs).
- Password must be at least 8 characters long (AUTH-03; maximum 72 UTF-8 bytes; no mandatory complexity rules) with hidden input and confirmation.
- The operator-selected password is final (`mustChangePassword: false`).
- Interactive initialization is disabled in production and non-local environments; production fails safely if no Super Admin exists.

---

## 5. API Endpoints Available for the Flutter Frontend

- `GET  /api/health` — System & MongoDB connection health check
- `GET  /api/database/status` — Live status of `puzzles_assessment_dev`
- `POST /api/auth/login` — Authentication for all roles, returns JWT token
- `POST /api/auth/change-password` — Password update endpoint (minimum 8 characters, AUTH-03)
- `GET  /api/student/tests` — Tests assigned to authenticated student
- `POST /api/student/tests/:id/start` — Start a test attempt (consumes attempt)
- `POST /api/student/tests/:id/submit` — Submit answers and calculate normalized score
- `GET  /api/student/timeline` — Student personal test history and scores
- `GET  /api/schools` — School list (Admin)
- `POST /api/publish` — Publish test to school/class/section

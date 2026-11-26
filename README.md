# APL 2026 - Backend Server

Standalone Node.js / Express.js / PostgreSQL backend for the **Acceleron Premier League (APL 2026)** betting application.

## Setup

1. Install dependencies:
   ```bash
   npm install
   ```

2. Configure environment variables:
   Copy `.env.example` to `.env` (if not already present) and adjust PostgreSQL/JWT/admin settings as needed.

3. Ensure PostgreSQL is running (default port `5433`), then seed the database:
   ```bash
   npm run db:seed
   ```

4. Start the backend server:
   ```bash
   # Standard start
   npm start

   # Watch mode (auto-reload on file changes)
   npm run dev
   ```

   On Windows, you can also run `start-services.bat` to start the local PostgreSQL engine (`.\pgdata` on port `5433`), run `db/seed.js`, and start `server.js`.

## Health Check

- `GET /api/health` -> `http://localhost:5000/api/health`

import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import apiRoutes from './routes/api.js';
import { initAndSeedDb } from './db/seed.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, '.env') });

const app = express();
const PORT = process.env.PORT || 5000;

const allowedOrigins = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(',').map((s) => s.trim()).filter(Boolean)
  : null;

// Enable CORS for frontend
app.use(cors({
  origin: allowedOrigins && allowedOrigins.length > 0 ? allowedOrigins : '*',
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'x-admin-pin'],
}));

app.use(express.json());

// Request logger
app.use((req, res, next) => {
  if (req.path.startsWith('/api')) {
    console.log(`📡 [${req.method}] ${req.path}`);
  }
  next();
});

let dbInitPromise = null;

export function ensureDbInitialized() {
  if (!dbInitPromise) {
    dbInitPromise = initAndSeedDb().catch((err) => {
      dbInitPromise = null;
      throw err;
    });
  }
  return dbInitPromise;
}

// Root status endpoint
app.get('/', (req, res) => {
  res.json({
    status: 'online',
    service: 'APL 2026 Betting API',
    timestamp: new Date().toISOString(),
  });
});

// Ensure database schema & seed exist before serving any /api request (needed for cold serverless starts)
app.use('/api', async (req, res, next) => {
  try {
    await ensureDbInitialized();
    return next();
  } catch (err) {
    console.error('Database initialization error:', err);
    return res.status(500).json({
      success: false,
      message: 'Database initialization failed.',
    });
  }
});

// Health endpoint
app.get('/api/health', (req, res) => {
  res.json({
    status: 'online',
    timestamp: new Date().toISOString(),
    database: process.env.DATABASE_URL ? 'PostgreSQL (Neon/Cloud)' : 'PostgreSQL',
  });
});

// API Routes
app.use('/api', apiRoutes);

// Start HTTP listener when running locally (Vercel invokes the exported Express app directly)
if (!process.env.VERCEL) {
  ensureDbInitialized()
    .then(() => {
      app.listen(PORT, () => {
        console.log(`🚀 APL 2026 Backend Server running on http://localhost:${PORT}`);
        console.log(
          process.env.DATABASE_URL
            ? '📊 Connected to cloud PostgreSQL via DATABASE_URL'
            : `📊 Connected to PostgreSQL database on port ${process.env.PGPORT || 5433}`
        );
      });
    })
    .catch((err) => {
      console.error('Failed to initialize server:', err);
      process.exit(1);
    });
}

export default app;

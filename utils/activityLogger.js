import { query } from '../config/db.js';

/**
 * Extracts the best-effort client IP address, accounting for reverse proxies (Vercel / Nginx).
 */
export const getClientIp = (req) => {
  if (!req) return null;
  const forwarded = req.headers?.['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim().slice(0, 100);
  }
  if (Array.isArray(forwarded) && forwarded.length > 0) {
    return String(forwarded[0]).split(',')[0].trim().slice(0, 100);
  }
  const realIp = req.headers?.['x-real-ip'] || req.ip || req.socket?.remoteAddress || null;
  return realIp ? String(realIp).trim().slice(0, 100) : null;
};

/**
 * Records a player authentication lifecycle event ('login' or 'logout') into Neon/PostgreSQL.
 * Awaited before sending HTTP responses so serverless runtimes do not freeze before flush,
 * while failing soft on logging errors so user auth is not blocked by transient telemetry issues.
 */
export const logUserActivity = async ({
  req = null,
  userId = null,
  email,
  playerName = null,
  eventType,
  authMethod = 'email_otp',
  details = {},
}) => {
  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase().slice(0, 255) : '';
  if (!cleanEmail || (eventType !== 'login' && eventType !== 'logout')) {
    return false;
  }

  const ipAddress = getClientIp(req);
  const rawUa = req?.headers?.['user-agent'];
  const userAgent = rawUa ? String(rawUa).slice(0, 1000) : null;
  const cleanName = playerName ? String(playerName).trim().slice(0, 255) : null;

  try {
    await query(
      `INSERT INTO user_activity_logs (
        user_id, email, player_name, event_type, auth_method, ip_address, user_agent, details
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
      [
        userId || null,
        cleanEmail,
        cleanName,
        eventType,
        String(authMethod || 'email_otp').slice(0, 50),
        ipAddress,
        userAgent,
        JSON.stringify(details && typeof details === 'object' ? details : {}),
      ]
    );
    return true;
  } catch (err) {
    console.error('Failed to persist user activity log:', err.message);
    return false;
  }
};

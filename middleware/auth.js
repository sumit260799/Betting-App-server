import jwt from 'jsonwebtoken';
import { query } from '../config/db.js';
import { validateAllowedEmail } from '../utils/emailValidator.js';

export function getJwtSecret() {
  const secret = process.env.JWT_SECRET ? String(process.env.JWT_SECRET).trim() : '';
  return secret || null;
}

export const authenticateToken = async (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ success: false, message: 'Authentication required. Please login.' });
  }

  const jwtSecret = getJwtSecret();
  if (!jwtSecret) {
    console.error('JWT_SECRET environment variable is not configured.');
    return res.status(500).json({ success: false, message: 'Server configuration error: JWT_SECRET is not set.' });
  }

  try {
    const decoded = jwt.verify(token, jwtSecret);
    const userRes = await query('SELECT id, email, name, balance, COALESCE(winnings_balance, 0) AS winnings_balance, role FROM users WHERE id = $1', [decoded.id]);
    
    if (userRes.rows.length === 0) {
      return res.status(401).json({ success: false, message: 'User not found or session expired.' });
    }

    const emailCheck = validateAllowedEmail(userRes.rows[0].email);
    if (!emailCheck.valid) {
      return res.status(403).json({ success: false, message: emailCheck.message });
    }

    req.user = userRes.rows[0];
    next();
  } catch {
    return res.status(403).json({ success: false, message: 'Invalid or expired session token.' });
  }
};

import jwt from 'jsonwebtoken';
import { query } from '../config/db.js';

export const authenticateToken = async (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ success: false, message: 'Authentication required. Please login.' });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET || 'apl_betting_secret_key_2026_super_secure');
    const userRes = await query('SELECT id, email, name, balance, COALESCE(winnings_balance, 0) AS winnings_balance, role FROM users WHERE id = $1', [decoded.id]);
    
    if (userRes.rows.length === 0) {
      return res.status(401).json({ success: false, message: 'User not found or session expired.' });
    }

    req.user = userRes.rows[0];
    next();
  } catch {
    return res.status(403).json({ success: false, message: 'Invalid or expired session token.' });
  }
};

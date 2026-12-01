import jwt from 'jsonwebtoken';
import { query } from '../config/db.js';
import { getJwtSecret } from '../middleware/auth.js';
import { logUserActivity } from '../utils/activityLogger.js';
import { validateAllowedEmail } from '../utils/emailValidator.js';
import { isMailerConfigured, sendOtpEmail } from '../utils/mailer.js';

// Send OTP to email
export const sendOtp = async (req, res) => {
  try {
    const { email } = req.body;
    const emailCheck = validateAllowedEmail(email);
    if (!emailCheck.valid) {
      return res.status(emailCheck.statusCode).json({ success: false, message: emailCheck.message });
    }

    const cleanEmail = emailCheck.cleanEmail;

    // Generate 6-digit random OTP
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

    // Delete any previous OTPs for this email
    await query('DELETE FROM otp_codes WHERE email = $1', [cleanEmail]);

    // Insert new OTP
    await query(
      'INSERT INTO otp_codes (email, otp, expires_at) VALUES ($1, $2, $3)',
      [cleanEmail, otp, expiresAt]
    );

    if (isMailerConfigured()) {
      try {
        await sendOtpEmail(cleanEmail, otp);
        console.log(`📧 [APL AUTH] OTP email sent to ${cleanEmail}`);
        return res.json({
          success: true,
          emailSent: true,
          message: `OTP has been sent to ${cleanEmail}. Please check your inbox.`
        });
      } catch (mailErr) {
        await query('DELETE FROM otp_codes WHERE email = $1', [cleanEmail]);
        console.error('sendOtp email error:', mailErr);
        return res.status(500).json({
          success: false,
          message: 'Failed to send OTP email. Please check SMTP configuration.'
        });
      }
    }

    console.log(`🔑 [APL AUTH] OTP for ${cleanEmail}: ${otp}`);

    return res.json({
      success: true,
      emailSent: false,
      message: `OTP generated for ${cleanEmail} (SMTP not configured).`,
      demoOtp: otp
    });
  } catch (err) {
    console.error('sendOtp error:', err);
    return res.status(500).json({ success: false, message: 'Failed to send OTP. Server error.' });
  }
};

// Verify OTP and Login / Register
export const verifyOtp = async (req, res) => {
  try {
    const jwtSecret = getJwtSecret();
    if (!jwtSecret) {
      console.error('JWT_SECRET environment variable is not configured.');
      return res.status(500).json({ success: false, message: 'Server configuration error: JWT_SECRET is not set.' });
    }

    const { email, otp, name } = req.body;
    if (!email || !otp) {
      return res.status(400).json({ success: false, message: 'Email and OTP are required.' });
    }

    const emailCheck = validateAllowedEmail(email);
    if (!emailCheck.valid) {
      return res.status(emailCheck.statusCode).json({ success: false, message: emailCheck.message });
    }

    const cleanEmail = emailCheck.cleanEmail;
    const cleanOtp = String(otp).trim();

    // Check OTP in database (allow dummy OTP '123456' ONLY when explicitly opted in via env)
    const allowDemoOtp = process.env.ALLOW_DEMO_OTP === 'true';
    const usedDemoOtp = allowDemoOtp && cleanOtp === '123456';
    let isValidOtp = usedDemoOtp;

    if (!isValidOtp) {
      const otpRes = await query(
        'SELECT * FROM otp_codes WHERE email = $1 AND otp = $2 AND expires_at > NOW()',
        [cleanEmail, cleanOtp]
      );
      if (otpRes.rows.length > 0) {
        isValidOtp = true;
        // Delete used OTP
        await query('DELETE FROM otp_codes WHERE email = $1', [cleanEmail]);
      }
    }

    if (!isValidOtp) {
      return res.status(400).json({ success: false, message: 'Invalid or expired OTP. Please try again.' });
    }

    // Find or create user
    let userRes = await query('SELECT * FROM users WHERE email = $1', [cleanEmail]);
    const isNewUser = userRes.rows.length === 0;
    let user;

    if (isNewUser) {
      // Derive nice display name
      const displayName = name?.trim() || cleanEmail.split('@')[0].replace(/[._]/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
      const userId = `u_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`;

      // New real-money accounts start with ₹0.00 balance until a deposit is approved
      const insertRes = await query(
        `INSERT INTO users (id, email, name, balance, winnings_balance, role) VALUES ($1, $2, $3, 0.00, 0.00, 'player') RETURNING *`,
        [userId, cleanEmail, displayName]
      );
      user = insertRes.rows[0];
    } else {
      user = userRes.rows[0];
    }

    // Generate JWT Token (valid for 7 days)
    const token = jwt.sign(
      { id: user.id, email: user.email, role: user.role },
      jwtSecret,
      { expiresIn: '7d' }
    );

    await logUserActivity({
      req,
      userId: user.id,
      email: user.email,
      playerName: user.name,
      eventType: 'login',
      authMethod: usedDemoOtp ? 'demo_otp' : 'email_otp',
      details: {
        isNewUser,
        role: user.role || 'player',
      },
    });

    return res.json({
      success: true,
      message: 'Logged in successfully!',
      token,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        balance: parseFloat(user.balance),
        winningsBalance: parseFloat(user.winnings_balance || 0),
        role: user.role
      }
    });
  } catch (err) {
    console.error('verifyOtp error:', err);
    return res.status(500).json({ success: false, message: 'Authentication error. Server error.' });
  }
};

// Get current user profile
export const getMe = async (req, res) => {
  try {
    return res.json({
      success: true,
      user: {
        id: req.user.id,
        email: req.user.email,
        name: req.user.name,
        balance: parseFloat(req.user.balance),
        winningsBalance: parseFloat(req.user.winnings_balance || 0),
        role: req.user.role
      }
    });
  } catch (err) {
    console.error('getMe error:', err);
    return res.status(500).json({ success: false, message: 'Failed to fetch user profile.' });
  }
};

// Free self-service test credits are disabled; players add real money via UPI deposit approval
export const addFunds = async (req, res) => {
  return res.status(403).json({
    success: false,
    message: 'Free credits are disabled. Please add money using UPI QR and submit your UTR for admin approval.',
  });
};

// Log user logout event to audit table (accepts valid or expired signed tokens)
export const logoutUser = async (req, res) => {
  try {
    const jwtSecret = getJwtSecret();
    if (!jwtSecret) {
      console.error('JWT_SECRET environment variable is not configured.');
      return res.status(500).json({ success: false, message: 'Server configuration error: JWT_SECRET is not set.' });
    }

    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];
    if (!token) {
      return res.status(400).json({ success: false, message: 'Authentication token is required to log out.' });
    }

    let decoded;
    let tokenExpired = false;
    try {
      decoded = jwt.verify(token, jwtSecret);
    } catch (verifyErr) {
      if (verifyErr?.name === 'TokenExpiredError') {
        decoded = jwt.verify(token, jwtSecret, { ignoreExpiration: true });
        tokenExpired = true;
      } else {
        return res.status(401).json({ success: false, message: 'Invalid authentication token.' });
      }
    }

    let userId = decoded?.id || null;
    let email = decoded?.email || null;
    let playerName = null;
    let role = decoded?.role || 'player';

    if (userId) {
      const userRes = await query('SELECT id, email, name, role FROM users WHERE id = $1', [userId]);
      if (userRes.rows.length > 0) {
        const dbUser = userRes.rows[0];
        userId = dbUser.id;
        email = dbUser.email;
        playerName = dbUser.name;
        role = dbUser.role || role;
      }
    }

    if (email) {
      await logUserActivity({
        req,
        userId,
        email,
        playerName,
        eventType: 'logout',
        authMethod: 'jwt',
        details: {
          role,
          tokenExpired,
        },
      });
    }

    return res.json({
      success: true,
      message: 'Logged out successfully.',
    });
  } catch (err) {
    console.error('Error during logout audit:', err);
    return res.status(500).json({ success: false, message: 'Server error during logout.' });
  }
};

import nodemailer from 'nodemailer';

let cachedTransporter = null;

/**
 * Checks whether the required SMTP environment variables are configured.
 */
export function isMailerConfigured() {
  return Boolean(
    process.env.SMTP_HOST &&
    process.env.SMTP_USER &&
    process.env.SMTP_PASS
  );
}

/**
 * Returns a configured Nodemailer transporter using SMTP settings from .env.
 */
export function getTransporter() {
  if (cachedTransporter) {
    return cachedTransporter;
  }

  const port = Number(process.env.SMTP_PORT || 587);
  cachedTransporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure: port === 465,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });

  return cachedTransporter;
}

/**
 * Sends a 6-digit login OTP email to the specified recipient.
 */
export async function sendOtpEmail(toEmail, otp) {
  const transporter = getTransporter();
  const fromAddress = process.env.SMTP_FROM || `"APL 2026 Betting Hub" <${process.env.SMTP_USER}>`;

  return transporter.sendMail({
    from: fromAddress,
    to: toEmail,
    subject: `Your APL 2026 Login OTP: ${otp}`,
    text: `Your APL 2026 verification OTP is ${otp}. This code expires in 10 minutes. If you did not request this login, please ignore this email.`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; background: #0f172a; color: #f8fafc; border-radius: 16px;">
        <h2 style="margin: 0 0 8px; color: #fbbf24;">APL 2026 Betting Hub</h2>
        <p style="margin: 0 0 20px; color: #cbd5e1; font-size: 14px;">
          Use the verification code below to sign in to your account:
        </p>
        <div style="background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 16px; text-align: center; margin-bottom: 20px;">
          <span style="font-size: 32px; font-weight: bold; letter-spacing: 8px; color: #fbbf24; font-family: monospace;">
            ${otp}
          </span>
        </div>
        <p style="margin: 0; color: #94a3b8; font-size: 12px;">
          This OTP is valid for 10 minutes. If you did not request this email, you can safely ignore it.
        </p>
      </div>
    `,
  });
}

export const ALLOWED_LOGIN_DOMAIN = 'acceleronsolutions.io';

/**
 * Strictly validates that an email address belongs exclusively to @acceleronsolutions.io.
 * Blocks personal domains (e.g. gmail.com, outlook.com) as well as subdomain or multi-@ spoofing.
 */
export function validateAllowedEmail(rawEmail) {
  const cleanEmail = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : '';

  if (!cleanEmail || cleanEmail.length > 254 || /\s/.test(cleanEmail)) {
    return {
      valid: false,
      cleanEmail,
      statusCode: 400,
      message: `Please provide a valid @${ALLOWED_LOGIN_DOMAIN} email address.`,
    };
  }

  const parts = cleanEmail.split('@');
  if (parts.length !== 2) {
    return {
      valid: false,
      cleanEmail,
      statusCode: 400,
      message: `Please provide a valid @${ALLOWED_LOGIN_DOMAIN} email address.`,
    };
  }

  const [localPart, domain] = parts;
  if (
    !localPart ||
    localPart.startsWith('.') ||
    localPart.endsWith('.') ||
    localPart.includes('..') ||
    !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/i.test(localPart)
  ) {
    return {
      valid: false,
      cleanEmail,
      statusCode: 400,
      message: `Please provide a valid @${ALLOWED_LOGIN_DOMAIN} email address.`,
    };
  }

  if (domain !== ALLOWED_LOGIN_DOMAIN) {
    return {
      valid: false,
      cleanEmail,
      statusCode: 403,
      message: `Only @${ALLOWED_LOGIN_DOMAIN} email addresses are allowed to sign in.`,
    };
  }

  return {
    valid: true,
    cleanEmail,
    statusCode: 200,
    message: null,
  };
}

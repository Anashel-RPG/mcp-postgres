/**
 * TOTP (Time-based One-Time Password) implementation
 * Compatible with Google Authenticator and other TOTP apps
 * Uses WebCrypto API - no external dependencies
 */

// Base32 alphabet (RFC 4648)
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/**
 * Encode bytes to Base32
 */
export function base32Encode(buffer: Uint8Array): string {
  let result = '';
  let bits = 0;
  let value = 0;

  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;

    while (bits >= 5) {
      bits -= 5;
      result += BASE32_ALPHABET[(value >>> bits) & 0x1f];
    }
  }

  if (bits > 0) {
    result += BASE32_ALPHABET[(value << (5 - bits)) & 0x1f];
  }

  return result;
}

/**
 * Decode Base32 to bytes
 */
export function base32Decode(encoded: string): Uint8Array {
  const cleaned = encoded.toUpperCase().replace(/[^A-Z2-7]/g, '');
  const result: number[] = [];
  let bits = 0;
  let value = 0;

  for (const char of cleaned) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index === -1) continue;

    value = (value << 5) | index;
    bits += 5;

    if (bits >= 8) {
      bits -= 8;
      result.push((value >>> bits) & 0xff);
    }
  }

  return new Uint8Array(result);
}

/**
 * Generate a random TOTP secret (20 bytes = 160 bits)
 */
export function generateTotpSecret(): string {
  const bytes = new Uint8Array(20);
  crypto.getRandomValues(bytes);
  return base32Encode(bytes);
}

/**
 * Generate HMAC-SHA1 (required for TOTP compatibility with Google Authenticator)
 */
async function hmacSha1(key: Uint8Array, message: Uint8Array): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    key,
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign']
  );

  const signature = await crypto.subtle.sign('HMAC', cryptoKey, message);
  return new Uint8Array(signature);
}

/**
 * Generate TOTP code for a given time
 */
export async function generateTotp(
  secretB32: string,
  timeStepSeconds = 30,
  digits = 6,
  time = Date.now()
): Promise<string> {
  const secret = base32Decode(secretB32);
  const counter = Math.floor(time / 1000 / timeStepSeconds);

  // Convert counter to 8-byte big-endian
  const counterBytes = new Uint8Array(8);
  let temp = counter;
  for (let i = 7; i >= 0; i--) {
    counterBytes[i] = temp & 0xff;
    temp = Math.floor(temp / 256);
  }

  // Generate HMAC
  const hmac = await hmacSha1(secret, counterBytes);

  // Dynamic truncation (RFC 4226)
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  // Get the last 'digits' digits
  const otp = binary % Math.pow(10, digits);
  return otp.toString().padStart(digits, '0');
}

/**
 * Verify TOTP code with window for clock drift
 */
export async function verifyTotp(
  secretB32: string,
  code: string,
  window = 1,
  timeStepSeconds = 30
): Promise<{ valid: boolean; drift: number }> {
  const now = Date.now();

  // Check current and adjacent time windows
  for (let i = -window; i <= window; i++) {
    const time = now + i * timeStepSeconds * 1000;
    const expected = await generateTotp(secretB32, timeStepSeconds, 6, time);

    if (timingSafeEqual(code, expected)) {
      return { valid: true, drift: i };
    }
  }

  return { valid: false, drift: 0 };
}

/**
 * Timing-safe string comparison
 */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) {
    // Still do comparison to maintain constant time
    let result = 0;
    for (let i = 0; i < a.length; i++) {
      result |= a.charCodeAt(i) ^ (b.charCodeAt(i % b.length) || 0);
    }
    return false;
  }

  let result = 0;
  for (let i = 0; i < a.length; i++) {
    result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return result === 0;
}

/**
 * Generate otpauth URI for QR code
 */
export function generateOtpAuthUri(
  secretB32: string,
  issuer: string,
  account: string
): string {
  const encodedIssuer = encodeURIComponent(issuer);
  const encodedAccount = encodeURIComponent(account);
  const encodedSecret = secretB32.replace(/=/g, '');

  return `otpauth://totp/${encodedIssuer}:${encodedAccount}?secret=${encodedSecret}&issuer=${encodedIssuer}&algorithm=SHA1&digits=6&period=30`;
}

/**
 * Generate QR code as SVG string (standards-compliant, scannable by authenticator apps)
 */
export async function generateQrCodeSvg(data: string, size = 240): Promise<string> {
  // Use a mature QR implementation with proper Reed–Solomon ECC and automatic version selection.
  const QRCode = await import('qrcode');
  return QRCode.toString(data, {
    type: 'svg',
    width: size,
    margin: 4, // quiet zone for scanner reliability
    errorCorrectionLevel: 'M',
    color: {
      dark: '#000000',
      light: '#FFFFFF',
    },
  });
}

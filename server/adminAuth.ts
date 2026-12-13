import crypto from 'crypto';
import { isHttpsRequest, parseCookies, readJsonBody } from './httpUtils';

const ADMIN_COOKIE_NAME = 'royal_admin_session';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

function getAdminPassword(): string | null {
  const pwd = process.env.ADMIN_PASSWORD;
  return pwd && pwd.length > 0 ? pwd : null;
}

function getSessionSecret(): string | null {
  if (process.env.ADMIN_SESSION_SECRET) {
    return process.env.ADMIN_SESSION_SECRET;
  }
  const pwd = getAdminPassword();
  if (!pwd) return null;
  const material = `${pwd}:${process.env.SUPABASE_SERVICE_ROLE_KEY || 'royal-admin-salt'}`;
  return crypto.createHash('sha256').update(material).digest('hex');
}

function constantTimeMatch(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function signPayload(payloadB64: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
}

export function createAdminSessionToken(): string | null {
  const secret = getSessionSecret();
  if (!secret) return null;

  const payload = {
    role: 'admin',
    exp: Date.now() + SESSION_TTL_MS,
    nonce: crypto.randomBytes(8).toString('hex'),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signPayload(payloadB64, secret);
  return `${payloadB64}.${sig}`;
}

export function verifyAdminSessionToken(token: string | undefined): boolean {
  if (!token) return false;
  const secret = getSessionSecret();
  if (!secret) return false;

  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payloadB64, sig] = parts;
  if (!payloadB64 || !sig) return false;

  const expectedSig = signPayload(payloadB64, secret);
  if (!constantTimeMatch(sig, expectedSig)) return false;

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (parsed?.role !== 'admin') return false;
    if (typeof parsed?.exp !== 'number' || parsed.exp < Date.now()) return false;
    return true;
  } catch {
    return false;
  }
}

export function isAdminAuthenticatedRequest(req: any): boolean {
  const cookies = parseCookies(req);
  return verifyAdminSessionToken(cookies[ADMIN_COOKIE_NAME]);
}

export function requireAdmin(req: any, res: any): boolean {
  if (!getAdminPassword()) {
    res.status(503).json({ error: 'ADMIN_PASSWORD is not configured on the server.' });
    return false;
  }
  if (!isAdminAuthenticatedRequest(req)) {
    res.status(401).json({ error: 'Admin authentication required.' });
    return false;
  }
  return true;
}

function buildCookieHeader(value: string, maxAgeSeconds: number, req: any): string {
  const parts = [
    `${ADMIN_COOKIE_NAME}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (process.env.NODE_ENV === 'production' || isHttpsRequest(req)) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export async function handleAdminLogin(req: any, res: any) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const configuredPassword = getAdminPassword();
  if (!configuredPassword) {
    return res.status(503).json({
      error: 'ADMIN_PASSWORD is not configured on the server. Set ADMIN_PASSWORD in your environment.',
    });
  }

  try {
    const body = await readJsonBody(req);
    const password = typeof body?.password === 'string' ? body.password : '';
    if (!password) {
      return res.status(400).json({ error: 'Password is required.' });
    }

    if (!constantTimeMatch(password, configuredPassword)) {
      return res.status(401).json({ error: 'Invalid admin password.' });
    }

    const token = createAdminSessionToken();
    if (!token) {
      return res.status(500).json({ error: 'Failed to create admin session.' });
    }

    res.setHeader('Set-Cookie', buildCookieHeader(token, Math.floor(SESSION_TTL_MS / 1000), req));
    return res.status(200).json({ authenticated: true });
  } catch (err: any) {
    return res.status(400).json({ error: err?.message || 'Invalid request body.' });
  }
}

export async function handleAdminLogout(req: any, res: any) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  res.setHeader('Set-Cookie', buildCookieHeader('', 0, req));
  return res.status(200).json({ authenticated: false });
}

export async function handleAdminSession(req: any, res: any) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  return res.status(200).json({
    authenticated: isAdminAuthenticatedRequest(req),
    configured: Boolean(getAdminPassword()),
  });
}

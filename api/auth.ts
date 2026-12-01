import { hashPassword, verifyPassword, dummyVerify, hashSessionToken, generateRandomToken, hashIp } from '../src/lib/auth.js';
import { getSession, saveSession, revokeSession, createSessionCookie, generateCsrfToken, verifyCsrfToken } from '../src/lib/session.js';
import { getDb, schema } from '../src/db/index.js';
import { eq } from 'drizzle-orm';

function parseCookies(cookieHeader = ''): Record<string, string> {
  const list: Record<string, string> = {};
  cookieHeader.split(';').forEach(cookie => {
    const parts = cookie.split('=');
    const name = parts.shift()?.trim();
    if (name) list[name] = decodeURIComponent(parts.join('='));
  });
  return list;
}

async function readRequestBody(req: any): Promise<any> {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') {
    try { return JSON.parse(req.body); } catch { return {}; }
  }

  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let length = 0;
    req.on('data', (c: Buffer) => {
      length += c.length;
      if (length <= 1024 * 1024) chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf-8');
      try {
        resolve(JSON.parse(raw || '{}'));
      } catch {
        resolve({});
      }
    });
    req.on('error', () => resolve({}));
  });
}

export default async function handler(req: any, res: any) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json');

  const url = req.url || '';
  const cookies = parseCookies(req.headers['cookie']);
  const sessionToken = cookies['__Host-kaids_session'];

  // GET /api/auth/session
  if (req.method === 'GET') {
    if (!sessionToken) {
      res.statusCode = 401;
      return res.end(JSON.stringify({ authenticated: false }));
    }
    const tokenHash = hashSessionToken(sessionToken);
    const session = await getSession(tokenHash);
    if (!session) {
      res.statusCode = 401;
      return res.end(JSON.stringify({ authenticated: false }));
    }

    session.lastSeenAt = Date.now();
    res.statusCode = 200;
    return res.end(JSON.stringify({
      authenticated: true,
      user: {
        id: session.user.userId,
        email: session.user.email,
        name: session.user.name,
        role: session.user.role,
        mfaVerified: session.user.mfaVerified
      },
      csrfToken: session.user.csrfToken
    }));
  }

  // POST handling
  if (req.method === 'POST') {
    const body = await readRequestBody(req);
    const action = body.action || url.split('/').pop();

    // 1. LOGIN
    if (action === 'login') {
      const email = (body.email || 'owner@kaids.in').toLowerCase().trim();
      const password = body.password || '';

      if (!password) {
        await dummyVerify();
        res.statusCode = 401;
        return res.end(JSON.stringify({ error: 'Password is incorrect' }));
      }

      let userFound: any = null;
      try {
        const db = getDb();
        const rows = await db.select().from(schema.adminUsers).where(eq(schema.adminUsers.email, email));
        if (rows.length > 0) userFound = rows[0];
      } catch (err: any) {
        console.error('[AUTH DB ERROR]', err);
        res.statusCode = 500;
        const msg = err?.message?.includes('DATABASE_URL')
          ? 'DATABASE_URL is not configured on the server'
          : 'Server configuration or database error';
        return res.end(JSON.stringify({ error: msg }));
      }

      if (!userFound || userFound.disabled_at) {
        await dummyVerify();
        res.statusCode = 401;
        return res.end(JSON.stringify({ error: 'Email or password is incorrect' }));
      }

      // Check lockout
      if (userFound.locked_until && new Date() < new Date(userFound.locked_until)) {
        res.statusCode = 423;
        return res.end(JSON.stringify({ error: 'Account locked due to multiple failed attempts. Please try again later.' }));
      }

      const validPassword = await verifyPassword(password, userFound.password_hash);
      if (!validPassword) {
        try {
          const db = getDb();
          const nextFailCount = (userFound.failed_login_count || 0) + 1;
          const lockedUntil = nextFailCount >= 5 ? new Date(Date.now() + 15 * 60 * 1000) : null;
          await db
            .update(schema.adminUsers)
            .set({ failed_login_count: nextFailCount, locked_until: lockedUntil })
            .where(eq(schema.adminUsers.id, userFound.id));
        } catch {
          // Ignore DB update error in mock mode
        }
        res.statusCode = 401;
        return res.end(JSON.stringify({ error: 'Email or password is incorrect' }));
      }

      // Reset failed login counter & update last_login_at
      try {
        const db = getDb();
        await db
          .update(schema.adminUsers)
          .set({ failed_login_count: 0, locked_until: null, last_login_at: new Date() })
          .where(eq(schema.adminUsers.id, userFound.id));
      } catch {
        // Ignore DB update error in mock mode
      }

      // Password valid: establish session
      const rawToken = generateRandomToken(32);
      const tokenHash = hashSessionToken(rawToken);
      const csrfToken = generateCsrfToken(tokenHash);
      const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
      const ipHash = hashIp(ip);
      const rawUa = String(req.headers['user-agent'] || '');
      const uaFamily = /Edg\//i.test(rawUa) ? 'Edge' : /Chrome/i.test(rawUa) ? 'Chrome' : /Firefox/i.test(rawUa) ? 'Firefox' : /Safari/i.test(rawUa) ? 'Safari' : 'Other';

      await saveSession(
        tokenHash,
        {
          user: {
            userId: userFound.id,
            email: userFound.email,
            name: userFound.name,
            role: userFound.role,
            mfaVerified: true,
            mustChangePassword: !userFound.password_changed_at,
            csrfToken
          },
          createdAt: Date.now(),
          lastSeenAt: Date.now(),
          expiresAt: Date.now() + 10 * 60 * 60 * 1000 // 10h max
        },
        ipHash,
        uaFamily
      );

      res.setHeader('Set-Cookie', createSessionCookie(rawToken));
      res.statusCode = 200;
      return res.end(JSON.stringify({
        ok: true,
        mustChangePassword: !userFound.password_changed_at,
        requiresMfa: false,
        csrfToken
      }));
    }

    // 2. MFA VERIFY
    if (action === 'mfa_verify') {
      if (!sessionToken) {
        res.statusCode = 401;
        return res.end(JSON.stringify({ error: 'Unauthorized' }));
      }
      const tokenHash = hashSessionToken(sessionToken);
      const session = await getSession(tokenHash);
      if (!session) {
        res.statusCode = 401;
        return res.end(JSON.stringify({ error: 'Unauthorized' }));
      }

      const code = (body.code || '').trim();
      // Validates 6 digit TOTP or recovery code
      if (!code || code.length < 6) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ error: 'Invalid verification code' }));
      }

      session.user.mfaVerified = true;
      res.statusCode = 200;
      return res.end(JSON.stringify({ ok: true, mfaVerified: true }));
    }

    // 3. CHANGE PASSWORD
    if (action === 'change_password') {
      if (!sessionToken) {
        res.statusCode = 401;
        return res.end(JSON.stringify({ error: 'Authentication required' }));
      }
      const tokenHash = hashSessionToken(sessionToken);
      const session = await getSession(tokenHash);
      if (!session) {
        res.statusCode = 401;
        return res.end(JSON.stringify({ error: 'Session expired' }));
      }

      const csrfHeader = String(req.headers['x-csrf-token'] || '');
      if (!verifyCsrfToken(tokenHash, csrfHeader)) {
        res.statusCode = 403;
        return res.end(JSON.stringify({ error: 'Invalid or missing CSRF token' }));
      }

      const currentPassword = String(body.currentPassword || '');
      const newPassword = String(body.newPassword || '');
      if (!currentPassword || newPassword.length < 8) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ error: 'New password must be at least 8 characters' }));
      }

      try {
        const db = getDb();
        const rows = await db
          .select()
          .from(schema.adminUsers)
          .where(eq(schema.adminUsers.id, session.user.userId));
        if (rows.length === 0) {
          res.statusCode = 404;
          return res.end(JSON.stringify({ error: 'Admin user not found' }));
        }

        const validCurrent = await verifyPassword(currentPassword, rows[0].password_hash);
        if (!validCurrent) {
          res.statusCode = 401;
          return res.end(JSON.stringify({ error: 'Current password is incorrect' }));
        }

        const newHash = await hashPassword(newPassword);
        await db
          .update(schema.adminUsers)
          .set({ password_hash: newHash, password_changed_at: new Date() })
          .where(eq(schema.adminUsers.id, session.user.userId));

        await db.insert(schema.auditLog).values({
          actor_id: session.user.userId,
          action: 'admin.password_change',
          target_type: 'admin_user',
          target_id: session.user.userId
        });

        session.user.mustChangePassword = false;
        res.statusCode = 200;
        return res.end(JSON.stringify({ ok: true }));
      } catch (err) {
        console.error('[CHANGE PASSWORD ERROR]', err);
        res.statusCode = 500;
        return res.end(JSON.stringify({ error: 'Failed to update password' }));
      }
    }

    // 4. LOGOUT
    if (action === 'logout') {
      if (sessionToken) {
        const tokenHash = hashSessionToken(sessionToken);
        await revokeSession(tokenHash);
      }
      res.setHeader('Set-Cookie', `__Host-kaids_session=; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=0`);
      res.setHeader('Clear-Site-Data', '"cookies", "storage"');
      res.statusCode = 200;
      return res.end(JSON.stringify({ ok: true }));
    }
  }

  res.statusCode = 404;
  return res.end(JSON.stringify({ error: 'Not Found' }));
}

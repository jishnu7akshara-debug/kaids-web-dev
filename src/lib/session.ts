import crypto from 'node:crypto';
import { getEnv } from './env.js';
import { getDb, schema } from '../db/index.js';
import { and, eq, gt, isNull } from 'drizzle-orm';

export interface SessionData {
  userId: string;
  email: string;
  name: string;
  role: 'owner' | 'admin' | 'viewer';
  mfaVerified: boolean;
  mustChangePassword: boolean;
  csrfToken: string;
}

export interface StoredSession {
  user: SessionData;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
}

// In-memory sessions cache backed by PostgreSQL sessions table
export const activeSessions = new Map<string, StoredSession>();

export async function saveSession(
  tokenHash: string,
  session: StoredSession,
  ipHash = 'unknown',
  userAgentFamily = 'unknown'
): Promise<void> {
  activeSessions.set(tokenHash, session);
  try {
    const db = getDb();
    await db
      .insert(schema.sessions)
      .values({
        id: tokenHash,
        user_id: session.user.userId,
        created_at: new Date(session.createdAt),
        last_seen_at: new Date(session.lastSeenAt),
        expires_at: new Date(session.expiresAt),
        ip_hash: ipHash,
        user_agent_family: userAgentFamily,
        mfa_verified_at: session.user.mfaVerified ? new Date() : null
      })
      .onConflictDoNothing();
  } catch {
    // Allow in-memory fallback when DB is unavailable (e.g. unit/integration tests)
  }
}

export async function getSession(tokenHash: string): Promise<StoredSession | null> {
  const cached = activeSessions.get(tokenHash);
  if (cached) {
    if (Date.now() > cached.expiresAt) {
      activeSessions.delete(tokenHash);
      return null;
    }
    return cached;
  }

  try {
    const db = getDb();
    const now = new Date();
    const rows = await db
      .select({
        session: schema.sessions,
        user: schema.adminUsers
      })
      .from(schema.sessions)
      .innerJoin(schema.adminUsers, eq(schema.sessions.user_id, schema.adminUsers.id))
      .where(
        and(
          eq(schema.sessions.id, tokenHash),
          isNull(schema.sessions.revoked_at),
          gt(schema.sessions.expires_at, now),
          isNull(schema.adminUsers.disabled_at)
        )
      )
      .limit(1);

    if (rows.length === 0) return null;

    const { session: dbSess, user: dbUser } = rows[0];
    const restored: StoredSession = {
      user: {
        userId: dbUser.id,
        email: dbUser.email,
        name: dbUser.name,
        role: dbUser.role,
        mfaVerified: Boolean(dbSess.mfa_verified_at),
        mustChangePassword: !dbUser.password_changed_at,
        csrfToken: generateCsrfToken(tokenHash)
      },
      createdAt: dbSess.created_at.getTime(),
      lastSeenAt: dbSess.last_seen_at.getTime(),
      expiresAt: dbSess.expires_at.getTime()
    };

    activeSessions.set(tokenHash, restored);
    return restored;
  } catch {
    return null;
  }
}

export async function revokeSession(tokenHash: string): Promise<void> {
  activeSessions.delete(tokenHash);
  try {
    const db = getDb();
    await db
      .update(schema.sessions)
      .set({ revoked_at: new Date() })
      .where(eq(schema.sessions.id, tokenHash));
  } catch {
    // Ignore DB errors during fallback logout
  }
}

export function createSessionCookie(token: string): string {
  // __Host- prefix requires Secure; Path=/; no Domain
  return `__Host-kaids_session=${token}; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=36000`;
}

export function generateCsrfToken(sessionId: string): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error('SESSION_SECRET is not configured');
  }
  return crypto.createHmac('sha256', secret).update(sessionId).digest('hex');
}

export function verifyCsrfToken(sessionId: string, token: string): boolean {
  if (!token || !sessionId) return false;
  const expected = generateCsrfToken(sessionId);
  try {
    return crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected));
  } catch {
    return false;
  }
}

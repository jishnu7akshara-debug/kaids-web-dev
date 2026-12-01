import fs from 'node:fs';
import path from 'node:path';
import { getSession, verifyCsrfToken } from '../src/lib/session.js';
import { hashSessionToken } from '../src/lib/auth.js';
import { getDb, schema } from '../src/db/index.js';
import { eq, desc, asc, ilike, and, or, isNull, gte, inArray, sql } from 'drizzle-orm';

function parseCookies(cookieHeader = ''): Record<string, string> {
  const list: Record<string, string> = {};
  cookieHeader.split(';').forEach(cookie => {
    const parts = cookie.split('=');
    const name = parts.shift()?.trim();
    if (name) list[name] = decodeURIComponent(parts.join('='));
  });
  return list;
}

export function sanitizeCsvCell(value: any): string {
  if (value === null || value === undefined) return '';
  const str = String(value).trim();
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str.replace(/"/g, '""');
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
      if (length <= 5 * 1024 * 1024) chunks.push(c);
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

function parseDimensionsFromBuffer(buf: Buffer, mimeType: string): { width: number; height: number } {
  // SVG dimensions
  if (mimeType.includes('svg')) {
    const text = buf.toString('utf-8');
    const vb = text.match(/viewBox=["']\s*([0-9.-]+)\s+([0-9.-]+)\s+([0-9.-]+)\s+([0-9.-]+)\s*["']/i);
    if (vb) {
      return { width: Math.round(parseFloat(vb[3])), height: Math.round(parseFloat(vb[4])) };
    }
    const w = text.match(/width=["']([0-9.]+)["']/i);
    const h = text.match(/height=["']([0-9.]+)["']/i);
    if (w && h) {
      return { width: Math.round(parseFloat(w[1])), height: Math.round(parseFloat(h[1])) };
    }
  }

  // PNG dimensions: bytes 16-24
  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return {
      width: buf.readUInt32BE(16),
      height: buf.readUInt32BE(20)
    };
  }

  // WEBP dimensions
  if (buf.length >= 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const format = buf.toString('ascii', 12, 16);
    if (format === 'VP8X' && buf.length >= 30) {
      const w = 1 + buf.readUIntLE(24, 3);
      const h = 1 + buf.readUIntLE(27, 3);
      return { width: w, height: h };
    } else if (format === 'VP8 ' && buf.length >= 30) {
      const w = buf.readUInt16LE(26) & 0x3fff;
      const h = buf.readUInt16LE(28) & 0x3fff;
      return { width: w, height: h };
    } else if (format === 'VP8L' && buf.length >= 25) {
      const b1 = buf[21];
      const b2 = buf[22];
      const b3 = buf[23];
      const b4 = buf[24];
      const w = 1 + (((b2 & 0x3f) << 8) | b1);
      const h = 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6));
      return { width: w, height: h };
    }
  }

  return { width: 300, height: 150 };
}

export default async function handler(req: any, res: any) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json');

  const cookies = parseCookies(req.headers['cookie']);
  const sessionToken = cookies['__Host-kaids_session'];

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

  // Check CSRF token on mutating requests (POST, PATCH, PUT, DELETE)
  if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method)) {
    const csrfHeader = req.headers['x-csrf-token'];
    if (!verifyCsrfToken(tokenHash, csrfHeader)) {
      res.statusCode = 403;
      return res.end(JSON.stringify({ error: 'Invalid or missing CSRF token' }));
    }
  }

  const user = session.user;
  const fullUrl = new URL(req.url || '/', 'http://localhost');
  const query = Object.fromEntries(fullUrl.searchParams.entries());
  const pathname = query.__path || fullUrl.pathname;

  // 1. Dashboard Metrics (GET /api/admin/dashboard)
  if (req.method === 'GET' && (pathname.endsWith('/dashboard') || query.action === 'dashboard')) {
    try {
      const db = getDb();
      const startOfToday = new Date();
      startOfToday.setHours(0, 0, 0, 0);
      const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

      const [todayRes, weekRes, unassignedRes, followUpRes, recentEnquiries] = await Promise.all([
        db.select({ count: sql<number>`count(*)::int` }).from(schema.enquiries).where(and(gte(schema.enquiries.created_at, startOfToday), isNull(schema.enquiries.anonymised_at))),
        db.select({ count: sql<number>`count(*)::int` }).from(schema.enquiries).where(and(gte(schema.enquiries.created_at, sevenDaysAgo), isNull(schema.enquiries.anonymised_at))),
        db.select({ count: sql<number>`count(*)::int` }).from(schema.enquiries).where(and(eq(schema.enquiries.status, 'new'), isNull(schema.enquiries.assigned_to), isNull(schema.enquiries.anonymised_at))),
        db.select({ count: sql<number>`count(*)::int` }).from(schema.enquiries).where(and(inArray(schema.enquiries.status, ['new', 'contacted', 'in_progress']), isNull(schema.enquiries.anonymised_at))),
        db.select({
          id: schema.enquiries.id,
          name: schema.enquiries.name,
          phone: schema.enquiries.phone,
          company: schema.enquiries.company,
          service: schema.enquiries.service,
          status: schema.enquiries.status,
          created_at: schema.enquiries.created_at
        })
          .from(schema.enquiries)
          .where(isNull(schema.enquiries.anonymised_at))
          .orderBy(desc(schema.enquiries.created_at))
          .limit(10)
      ]);

      res.statusCode = 200;
      return res.end(JSON.stringify({
        counts: {
          newToday: todayRes[0]?.count ?? 0,
          newThisWeek: weekRes[0]?.count ?? 0,
          unassignedNew: unassignedRes[0]?.count ?? 0,
          needingFollowUp: followUpRes[0]?.count ?? 0
        },
        recentEnquiries
      }));
    } catch (err: any) {
      console.error('[DASHBOARD ERROR]', err);
      res.statusCode = 500;
      return res.end(JSON.stringify({ error: 'Failed to load dashboard metrics' }));
    }
  }

  // 2. CSV Export (POST /api/admin/enquiries/export or ?action=export)
  if (req.method === 'POST' && (pathname.includes('/export') || query.action === 'export')) {
    if (user.role === 'viewer') {
      res.statusCode = 403;
      return res.end(JSON.stringify({ error: 'Forbidden. Export requires Admin or Owner role.' }));
    }

    try {
      const db = getDb();
      const rows = await db
        .select({
          id: schema.enquiries.id,
          created_at: schema.enquiries.created_at,
          name: schema.enquiries.name,
          phone: schema.enquiries.phone,
          email: schema.enquiries.email,
          company: schema.enquiries.company,
          service: schema.enquiries.service,
          status: schema.enquiries.status
        })
        .from(schema.enquiries)
        .where(isNull(schema.enquiries.anonymised_at))
        .orderBy(desc(schema.enquiries.created_at));

      await db.insert(schema.auditLog).values({
        actor_id: user.userId,
        action: 'enquiries.export',
        target_type: 'enquiry',
        metadata: { count: rows.length }
      });

      const csvHeader = 'ID,Received,Name,Phone,Email,Company,Service,Status\r\n';
      const csvRows = rows.map(r =>
        `"${sanitizeCsvCell(r.id)}","${sanitizeCsvCell(r.created_at?.toISOString() || '')}","${sanitizeCsvCell(r.name)}","${sanitizeCsvCell(r.phone)}","${sanitizeCsvCell(r.email || '')}","${sanitizeCsvCell(r.company || '')}","${sanitizeCsvCell(r.service || '')}","${sanitizeCsvCell(r.status)}"`
      ).join('\r\n');
      const fullCsv = '\uFEFF' + csvHeader + csvRows;

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="kaids-enquiries-${new Date().toISOString().split('T')[0]}.csv"`);
      res.statusCode = 200;
      return res.end(fullCsv);
    } catch (err: any) {
      console.error('[EXPORT ERROR]', err);
      res.statusCode = 500;
      return res.end(JSON.stringify({ error: 'Failed to export enquiries' }));
    }
  }

  // 2.1 Enquiries List & Update (GET /api/admin/enquiries, PATCH /api/admin/enquiries/:id)
  const enquiryIdMatch = pathname.match(/\/enquiries\/([a-f0-9-]+)/i);
  const targetEnquiryId = enquiryIdMatch ? enquiryIdMatch[1] : (query.id || null);

  if (req.method === 'GET' && (pathname.endsWith('/enquiries') || pathname.endsWith('/enquiries/'))) {
    try {
      const db = getDb();
      const searchQ = (query.q || '').trim();
      const statusFilter = query.status;

      const conditions: any[] = [isNull(schema.enquiries.anonymised_at)];
      if (statusFilter && statusFilter !== 'all') {
        conditions.push(eq(schema.enquiries.status, statusFilter as any));
      }
      if (searchQ) {
        conditions.push(
          or(
            ilike(schema.enquiries.name, `%${searchQ}%`),
            ilike(schema.enquiries.company, `%${searchQ}%`),
            ilike(schema.enquiries.phone, `%${searchQ}%`),
            ilike(schema.enquiries.email, `%${searchQ}%`),
            ilike(schema.enquiries.service, `%${searchQ}%`)
          )
        );
      }

      const rows = await db
        .select({
          id: schema.enquiries.id,
          name: schema.enquiries.name,
          phone: schema.enquiries.phone,
          email: schema.enquiries.email,
          company: schema.enquiries.company,
          service: schema.enquiries.service,
          message: schema.enquiries.message,
          status: schema.enquiries.status,
          source_page: schema.enquiries.source_page,
          created_at: schema.enquiries.created_at,
          updated_at: schema.enquiries.updated_at
        })
        .from(schema.enquiries)
        .where(and(...conditions))
        .orderBy(desc(schema.enquiries.created_at))
        .limit(200);

      res.statusCode = 200;
      return res.end(JSON.stringify({ enquiries: rows, total: rows.length }));
    } catch (err: any) {
      console.error('[ENQUIRIES GET ERROR]', err);
      res.statusCode = 500;
      return res.end(JSON.stringify({ error: 'Failed to retrieve enquiries' }));
    }
  }

  if (req.method === 'PATCH' && pathname.includes('/enquiries/')) {
    if (user.role === 'viewer') {
      res.statusCode = 403;
      return res.end(JSON.stringify({ error: 'Forbidden: Viewer cannot update enquiries' }));
    }
    if (!targetEnquiryId) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: 'Enquiry ID is required' }));
    }

    const allowedStatuses = ['new', 'contacted', 'in_progress', 'won', 'closed', 'spam'];
    const body = await readRequestBody(req);
    const nextStatus = String(body.status || '').trim();
    if (!allowedStatuses.includes(nextStatus)) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: 'Invalid enquiry status' }));
    }

    try {
      const db = getDb();
      const existing = await db.select().from(schema.enquiries).where(eq(schema.enquiries.id, targetEnquiryId));
      if (existing.length === 0) {
        res.statusCode = 404;
        return res.end(JSON.stringify({ error: 'Enquiry not found' }));
      }

      const prevStatus = existing[0].status;
      const isClosed = ['won', 'closed', 'spam'].includes(nextStatus);
      const [updated] = await db
        .update(schema.enquiries)
        .set({
          status: nextStatus as any,
          updated_at: new Date(),
          closed_at: isClosed ? new Date() : null
        })
        .where(eq(schema.enquiries.id, targetEnquiryId))
        .returning();

      await db.insert(schema.enquiryEvents).values({
        enquiry_id: targetEnquiryId,
        actor_id: user.userId,
        type: 'status_change',
        from_value: prevStatus,
        to_value: nextStatus
      });

      await db.insert(schema.auditLog).values({
        actor_id: user.userId,
        action: 'enquiry.status_update',
        target_type: 'enquiry',
        target_id: targetEnquiryId,
        metadata: { from: prevStatus, to: nextStatus }
      });

      res.statusCode = 200;
      return res.end(JSON.stringify({ enquiry: updated }));
    } catch (err: any) {
      console.error('[ENQUIRIES PATCH ERROR]', err);
      res.statusCode = 500;
      return res.end(JSON.stringify({ error: 'Failed to update enquiry' }));
    }
  }

  // 3. Health Endpoint (GET /api/admin/health)
  if (req.method === 'GET' && pathname.endsWith('/health')) {
    let dbConnected = false;
    try {
      const db = getDb();
      await db.execute(sql`SELECT 1`);
      dbConnected = true;
    } catch {
      dbConnected = false;
    }
    res.statusCode = dbConnected ? 200 : 503;
    return res.end(JSON.stringify({
      status: dbConnected ? 'healthy' : 'degraded',
      database: dbConnected ? 'connected' : 'disconnected',
      timestamp: new Date().toISOString()
    }));
  }

  // 3.1 Privacy Requests (GET/POST /api/admin/privacy, PATCH /api/admin/privacy/:id)
  const privacyIdMatch = pathname.match(/\/privacy\/([a-f0-9-]+)/i);
  const targetPrivacyId = privacyIdMatch ? privacyIdMatch[1] : null;

  if (req.method === 'GET' && (pathname.endsWith('/privacy') || pathname.endsWith('/privacy/'))) {
    try {
      const db = getDb();
      const rows = await db
        .select()
        .from(schema.privacyRequests)
        .orderBy(desc(schema.privacyRequests.received_at))
        .limit(100);
      res.statusCode = 200;
      return res.end(JSON.stringify({ requests: rows }));
    } catch (err: any) {
      console.error('[PRIVACY GET ERROR]', err);
      res.statusCode = 500;
      return res.end(JSON.stringify({ error: 'Failed to load privacy requests' }));
    }
  }

  if (req.method === 'POST' && (pathname.endsWith('/privacy') || pathname.endsWith('/privacy/'))) {
    if (user.role === 'viewer') {
      res.statusCode = 403;
      return res.end(JSON.stringify({ error: 'Forbidden' }));
    }
    const body = await readRequestBody(req);
    const requesterName = String(body.requester_name || '').trim();
    const requesterContact = String(body.requester_contact || '').trim();
    const channel = ['email', 'phone', 'form'].includes(body.channel) ? body.channel : 'email';
    const type = ['access', 'correction', 'erasure', 'withdraw_consent', 'grievance', 'nominate'].includes(body.type)
      ? body.type
      : 'access';

    if (!requesterName || !requesterContact) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: 'Requester name and contact are required' }));
    }

    try {
      const db = getDb();
      const dueBy = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
      const [created] = await db
        .insert(schema.privacyRequests)
        .values({
          channel,
          requester_name: requesterName,
          requester_contact: requesterContact,
          type,
          due_by: dueBy,
          handled_by: user.userId
        })
        .returning();

      await db.insert(schema.auditLog).values({
        actor_id: user.userId,
        action: 'privacy.create',
        target_type: 'privacy_request',
        target_id: created.id,
        metadata: { type, channel }
      });

      res.statusCode = 201;
      return res.end(JSON.stringify({ request: created }));
    } catch (err: any) {
      console.error('[PRIVACY POST ERROR]', err);
      res.statusCode = 500;
      return res.end(JSON.stringify({ error: 'Failed to create privacy request' }));
    }
  }

  if (req.method === 'PATCH' && targetPrivacyId) {
    if (user.role === 'viewer') {
      res.statusCode = 403;
      return res.end(JSON.stringify({ error: 'Forbidden' }));
    }
    const body = await readRequestBody(req);
    const status = String(body.status || '').trim();
    const allowed = ['received', 'verifying', 'in_progress', 'completed', 'rejected'];
    if (!allowed.includes(status)) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: 'Invalid privacy request status' }));
    }

    try {
      const db = getDb();
      const [updated] = await db
        .update(schema.privacyRequests)
        .set({
          status: status as any,
          handled_by: user.userId,
          resolution_note: body.resolution_note !== undefined ? String(body.resolution_note) : undefined,
          completed_at: ['completed', 'rejected'].includes(status) ? new Date() : null
        })
        .where(eq(schema.privacyRequests.id, targetPrivacyId))
        .returning();

      if (!updated) {
        res.statusCode = 404;
        return res.end(JSON.stringify({ error: 'Privacy request not found' }));
      }

      await db.insert(schema.auditLog).values({
        actor_id: user.userId,
        action: 'privacy.update',
        target_type: 'privacy_request',
        target_id: targetPrivacyId,
        metadata: { status }
      });

      res.statusCode = 200;
      return res.end(JSON.stringify({ request: updated }));
    } catch (err: any) {
      console.error('[PRIVACY PATCH ERROR]', err);
      res.statusCode = 500;
      return res.end(JSON.stringify({ error: 'Failed to update privacy request' }));
    }
  }

  // 3.2 Audit Log (GET /api/admin/audit)
  if (req.method === 'GET' && (pathname.endsWith('/audit') || pathname.endsWith('/audit/'))) {
    try {
      const db = getDb();
      const rows = await db
        .select({
          id: schema.auditLog.id,
          at: schema.auditLog.at,
          action: schema.auditLog.action,
          target_type: schema.auditLog.target_type,
          target_id: schema.auditLog.target_id,
          metadata: schema.auditLog.metadata,
          actor_email: schema.adminUsers.email,
          actor_name: schema.adminUsers.name
        })
        .from(schema.auditLog)
        .leftJoin(schema.adminUsers, eq(schema.auditLog.actor_id, schema.adminUsers.id))
        .orderBy(desc(schema.auditLog.at))
        .limit(100);

      res.statusCode = 200;
      return res.end(JSON.stringify({ logs: rows }));
    } catch (err: any) {
      console.error('[AUDIT GET ERROR]', err);
      res.statusCode = 500;
      return res.end(JSON.stringify({ error: 'Failed to load audit log' }));
    }
  }

  // 3.3 Settings (GET/PATCH /api/admin/settings)
  if (pathname.endsWith('/settings') || pathname.endsWith('/settings/')) {
    if (req.method === 'GET') {
      try {
        const db = getDb();
        const rows = await db.select().from(schema.settings).where(eq(schema.settings.id, 1));
        const current = rows[0] || {
          id: 1,
          notification_inboxes: process.env.NOTIFY_TO || '',
          retention_months: 24,
          turnstile_enabled: 'false',
          privacy_contact_block: 'Karnataka Industrial Documentation Services (KAIDS), Bengaluru'
        };
        res.statusCode = 200;
        return res.end(JSON.stringify({ settings: current }));
      } catch (err: any) {
        console.error('[SETTINGS GET ERROR]', err);
        res.statusCode = 500;
        return res.end(JSON.stringify({ error: 'Failed to load settings' }));
      }
    }

    if (req.method === 'PATCH') {
      if (user.role === 'viewer') {
        res.statusCode = 403;
        return res.end(JSON.stringify({ error: 'Forbidden' }));
      }
      const body = await readRequestBody(req);
      const notificationInboxes = String(body.notification_inboxes || '').trim();
      const retentionMonths = Math.max(1, Math.min(120, parseInt(body.retention_months, 10) || 24));
      const turnstileEnabled = body.turnstile_enabled === 'true' || body.turnstile_enabled === true ? 'true' : 'false';
      const privacyContactBlock = String(body.privacy_contact_block || '').trim();

      try {
        const db = getDb();
        const [saved] = await db
          .insert(schema.settings)
          .values({
            id: 1,
            notification_inboxes: notificationInboxes,
            retention_months: retentionMonths,
            turnstile_enabled: turnstileEnabled,
            privacy_contact_block: privacyContactBlock
          })
          .onConflictDoUpdate({
            target: schema.settings.id,
            set: {
              notification_inboxes: notificationInboxes,
              retention_months: retentionMonths,
              turnstile_enabled: turnstileEnabled,
              privacy_contact_block: privacyContactBlock
            }
          })
          .returning();

        await db.insert(schema.auditLog).values({
          actor_id: user.userId,
          action: 'settings.update',
          target_type: 'settings',
          target_id: '1',
          metadata: { retentionMonths, turnstileEnabled }
        });

        res.statusCode = 200;
        return res.end(JSON.stringify({ settings: saved }));
      } catch (err: any) {
        console.error('[SETTINGS PATCH ERROR]', err);
        res.statusCode = 500;
        return res.end(JSON.stringify({ error: 'Failed to update settings' }));
      }
    }
  }

  // 4. CLIENT MANAGER ENDPOINTS

  // Helper: extract ID from /api/admin/clients/:id or ?id=:id
  const clientIdMatch = pathname.match(/\/clients\/([a-f0-9-]+)/i);
  const targetClientId = clientIdMatch ? clientIdMatch[1] : (query.id || null);

  // 4.1 GET /api/admin/clients
  if (req.method === 'GET' && (pathname.endsWith('/clients') || pathname.endsWith('/clients/'))) {
    try {
      const db = getDb();
      const searchQ = (query.q || '').trim();
      const statusFilter = query.status;
      const showDeleted = query.show_deleted === 'true';

      const conditions: any[] = [];
      if (!showDeleted) {
        conditions.push(isNull(schema.clients.deleted_at));
      }
      if (statusFilter && statusFilter !== 'all') {
        conditions.push(eq(schema.clients.status, statusFilter as any));
      }
      if (searchQ) {
        conditions.push(
          or(
            ilike(schema.clients.name, `%${searchQ}%`),
            ilike(schema.clients.location, `%${searchQ}%`)
          )
        );
      }

      const clientRows = await db
        .select()
        .from(schema.clients)
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(asc(schema.clients.sort_order), desc(schema.clients.created_at));

      res.statusCode = 200;
      return res.end(JSON.stringify({ clients: clientRows, total: clientRows.length }));
    } catch (err: any) {
      console.error('[CLIENTS GET ERROR]', err);
      res.statusCode = 500;
      return res.end(JSON.stringify({ error: 'Failed to retrieve clients' }));
    }
  }

  // 4.2 POST /api/admin/clients (Create Client)
  if (req.method === 'POST' && (pathname.endsWith('/clients') || pathname.endsWith('/clients/'))) {
    if (user.role === 'viewer') {
      res.statusCode = 403;
      return res.end(JSON.stringify({ error: 'Forbidden: Viewer cannot create clients' }));
    }

    try {
      const body = await readRequestBody(req);
      const name = (body.name || '').trim();
      if (!name || name.length < 2 || name.length > 120) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ error: 'Client name must be between 2 and 120 characters' }));
      }

      const db = getDb();
      // Check unique name among non-deleted
      const existing = await db
        .select()
        .from(schema.clients)
        .where(and(isNull(schema.clients.deleted_at), sql`lower(${schema.clients.name}) = lower(${name})`));

      if (existing.length > 0) {
        res.statusCode = 409;
        return res.end(JSON.stringify({ error: 'A client with this name already exists' }));
      }

      // Determine next sort_order
      const maxOrderRes = await db
        .select({ maxOrder: sql<number>`COALESCE(MAX(${schema.clients.sort_order}), 0)` })
        .from(schema.clients)
        .where(isNull(schema.clients.deleted_at));

      const nextOrder = (maxOrderRes[0]?.maxOrder || 0) + 1;

      const [newClient] = await db
        .insert(schema.clients)
        .values({
          name,
          location: body.location ? String(body.location).trim() : null,
          logo_key: body.logo_key || null,
          logo_w: body.logo_w ? parseInt(body.logo_w, 10) : null,
          logo_h: body.logo_h ? parseInt(body.logo_h, 10) : null,
          show_home_strip: Boolean(body.show_home_strip),
          show_logo_grid: Boolean(body.show_logo_grid),
          show_name_list: body.show_name_list !== undefined ? Boolean(body.show_name_list) : true,
          sort_order: nextOrder,
          status: body.status === 'hidden' ? 'hidden' : 'published',
          created_by: user.name || user.email,
          updated_by: user.name || user.email
        })
        .returning();

      // Log audit
      await db.insert(schema.auditLog).values({
        actor_id: user.userId,
        action: 'client.create',
        target_type: 'client',
        target_id: newClient.id,
        metadata: { name: newClient.name, sort_order: newClient.sort_order }
      });

      res.statusCode = 201;
      return res.end(JSON.stringify({ client: newClient }));
    } catch (err: any) {
      console.error('[CLIENTS POST ERROR]', err);
      res.statusCode = 500;
      return res.end(JSON.stringify({ error: 'Failed to create client' }));
    }
  }

  // 4.3 POST /api/admin/clients/reorder
  if (req.method === 'POST' && pathname.includes('/clients/reorder')) {
    if (user.role === 'viewer') {
      res.statusCode = 403;
      return res.end(JSON.stringify({ error: 'Forbidden' }));
    }

    try {
      const body = await readRequestBody(req);
      const ids: string[] = Array.isArray(body.ids) ? body.ids : [];
      const db = getDb();

      for (let i = 0; i < ids.length; i++) {
        await db
          .update(schema.clients)
          .set({ sort_order: i + 1, updated_at: new Date() })
          .where(eq(schema.clients.id, ids[i]));
      }

      await db.insert(schema.auditLog).values({
        actor_id: user.userId,
        action: 'client.reorder',
        target_type: 'client',
        metadata: { count: ids.length }
      });

      res.statusCode = 200;
      return res.end(JSON.stringify({ success: true, count: ids.length }));
    } catch (err: any) {
      console.error('[CLIENTS REORDER ERROR]', err);
      res.statusCode = 500;
      return res.end(JSON.stringify({ error: 'Failed to reorder clients' }));
    }
  }

  // 4.4 POST /api/admin/clients/restore
  if (req.method === 'POST' && (pathname.includes('/restore') || query.action === 'restore')) {
    if (user.role === 'viewer') {
      res.statusCode = 403;
      return res.end(JSON.stringify({ error: 'Forbidden' }));
    }

    const body = await readRequestBody(req);
    const idToRestore = targetClientId || body.id;
    if (!idToRestore) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: 'Client ID is required' }));
    }

    try {
      const db = getDb();
      const [restored] = await db
        .update(schema.clients)
        .set({ deleted_at: null, updated_by: user.name || user.email, updated_at: new Date() })
        .where(eq(schema.clients.id, idToRestore))
        .returning();

      await db.insert(schema.auditLog).values({
        actor_id: user.userId,
        action: 'client.restore',
        target_type: 'client',
        target_id: idToRestore
      });

      res.statusCode = 200;
      return res.end(JSON.stringify({ success: true, client: restored }));
    } catch (err: any) {
      console.error('[CLIENTS RESTORE ERROR]', err);
      res.statusCode = 500;
      return res.end(JSON.stringify({ error: 'Failed to restore client' }));
    }
  }

  // 4.5 PATCH /api/admin/clients/:id
  if (req.method === 'PATCH' && (targetClientId || pathname.includes('/clients/'))) {
    if (user.role === 'viewer') {
      res.statusCode = 403;
      return res.end(JSON.stringify({ error: 'Forbidden' }));
    }

    const body = await readRequestBody(req);
    const idToUpdate = targetClientId || body.id;
    if (!idToUpdate) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: 'Client ID is required' }));
    }

    try {
      const db = getDb();
      const existing = await db.select().from(schema.clients).where(eq(schema.clients.id, idToUpdate));
      if (existing.length === 0) {
        res.statusCode = 404;
        return res.end(JSON.stringify({ error: 'Client not found' }));
      }

      const updates: any = {
        updated_by: user.name || user.email,
        updated_at: new Date()
      };

      if (body.name !== undefined) {
        const name = String(body.name).trim();
        if (name.length < 2 || name.length > 120) {
          res.statusCode = 400;
          return res.end(JSON.stringify({ error: 'Client name must be between 2 and 120 characters' }));
        }
        // Unique check if name changed
        if (name.toLowerCase() !== existing[0].name.toLowerCase()) {
          const dup = await db
            .select()
            .from(schema.clients)
            .where(and(isNull(schema.clients.deleted_at), sql`lower(${schema.clients.name}) = lower(${name})`));
          if (dup.length > 0) {
            res.statusCode = 409;
            return res.end(JSON.stringify({ error: 'A client with this name already exists' }));
          }
        }
        updates.name = name;
      }

      if (body.location !== undefined) updates.location = body.location ? String(body.location).trim() : null;
      if (body.logo_key !== undefined) updates.logo_key = body.logo_key || null;
      if (body.logo_w !== undefined) updates.logo_w = body.logo_w ? parseInt(body.logo_w, 10) : null;
      if (body.logo_h !== undefined) updates.logo_h = body.logo_h ? parseInt(body.logo_h, 10) : null;
      if (body.show_home_strip !== undefined) updates.show_home_strip = Boolean(body.show_home_strip);
      if (body.show_logo_grid !== undefined) updates.show_logo_grid = Boolean(body.show_logo_grid);
      if (body.show_name_list !== undefined) updates.show_name_list = Boolean(body.show_name_list);
      if (body.status !== undefined) updates.status = body.status === 'hidden' ? 'hidden' : 'published';

      const [updated] = await db
        .update(schema.clients)
        .set(updates)
        .where(eq(schema.clients.id, idToUpdate))
        .returning();

      await db.insert(schema.auditLog).values({
        actor_id: user.userId,
        action: 'client.update',
        target_type: 'client',
        target_id: idToUpdate,
        metadata: { updatedFields: Object.keys(updates) }
      });

      res.statusCode = 200;
      return res.end(JSON.stringify({ client: updated }));
    } catch (err: any) {
      console.error('[CLIENTS PATCH ERROR]', err);
      res.statusCode = 500;
      return res.end(JSON.stringify({ error: 'Failed to update client' }));
    }
  }

  // 4.6 DELETE /api/admin/clients/:id (Soft delete)
  if (req.method === 'DELETE' && (targetClientId || pathname.includes('/clients/'))) {
    if (user.role === 'viewer') {
      res.statusCode = 403;
      return res.end(JSON.stringify({ error: 'Forbidden' }));
    }

    const idToDelete = targetClientId || query.id;
    if (!idToDelete) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: 'Client ID is required' }));
    }

    try {
      const db = getDb();
      const [deleted] = await db
        .update(schema.clients)
        .set({ deleted_at: new Date(), updated_by: user.name || user.email, updated_at: new Date() })
        .where(eq(schema.clients.id, idToDelete))
        .returning();

      await db.insert(schema.auditLog).values({
        actor_id: user.userId,
        action: 'client.delete',
        target_type: 'client',
        target_id: idToDelete
      });

      res.statusCode = 200;
      return res.end(JSON.stringify({ success: true, client: deleted }));
    } catch (err: any) {
      console.error('[CLIENTS DELETE ERROR]', err);
      res.statusCode = 500;
      return res.end(JSON.stringify({ error: 'Failed to delete client' }));
    }
  }

  // 4.7 POST /api/admin/clients/logo (Upload logo)
  if (req.method === 'POST' && pathname.includes('/clients/logo')) {
    if (user.role === 'viewer') {
      res.statusCode = 403;
      return res.end(JSON.stringify({ error: 'Forbidden' }));
    }

    try {
      const body = await readRequestBody(req);
      const rawData = body.data;
      const originalFilename = body.filename || 'logo.webp';
      const mimeType = body.mimeType || 'image/webp';

      const allowedTypes = ['image/png', 'image/webp', 'image/jpeg', 'image/svg+xml'];
      if (!allowedTypes.includes(mimeType)) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ error: 'Invalid file format. Allowed: PNG, WebP, JPEG, SVG.' }));
      }

      if (!rawData) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ error: 'Logo data is required' }));
      }

      // Convert base64 data to buffer
      const base64Clean = rawData.replace(/^data:image\/[a-z+]+;base64,/, '');
      const buf = Buffer.from(base64Clean, 'base64');

      if (buf.length > 2 * 1024 * 1024) {
        res.statusCode = 413;
        return res.end(JSON.stringify({ error: 'Logo file size exceeds 2 MB limit' }));
      }

      // Sanitize SVG if SVG
      let finalBuf = buf;
      if (mimeType.includes('svg')) {
        let svgStr = buf.toString('utf-8');
        // Strip script tags and on* handlers
        svgStr = svgStr.replace(/<script[\s\S]*?<\/script>/gi, '');
        svgStr = svgStr.replace(/\son\w+=["'][^"']*["']/gi, '');
        finalBuf = Buffer.from(svgStr, 'utf-8');
      }

      const ext = path.extname(originalFilename) || (mimeType.includes('png') ? '.png' : mimeType.includes('svg') ? '.svg' : '.webp');
      const baseSlug = path.basename(originalFilename, ext).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'client-logo';
      const finalFileName = `${baseSlug}-${Date.now()}${ext}`;
      const savePath = path.join(process.cwd(), 'assets', 'img', 'clients', finalFileName);

      fs.writeFileSync(savePath, finalBuf);
      const dimensions = parseDimensionsFromBuffer(finalBuf, mimeType);

      const logoKey = `assets/img/clients/${finalFileName}`;

      res.statusCode = 200;
      return res.end(JSON.stringify({
        logo_key: logoKey,
        logo_w: dimensions.width,
        logo_h: dimensions.height
      }));
    } catch (err: any) {
      console.error('[CLIENT LOGO UPLOAD ERROR]', err);
      res.statusCode = 500;
      return res.end(JSON.stringify({ error: 'Failed to upload logo' }));
    }
  }

  // 4.8 POST /api/admin/publish & GET /api/admin/publish/status
  if ((pathname.endsWith('/publish') || query.action === 'publish')) {
    if (req.method === 'POST') {
      if (user.role === 'viewer') {
        res.statusCode = 403;
        return res.end(JSON.stringify({ error: 'Forbidden' }));
      }

      try {
        // @ts-ignore
        const { injectClients } = await import('../build/inject-clients.mjs');
        const result = await injectClients();
        const db = getDb();
        await db.insert(schema.auditLog).values({
          actor_id: user.userId,
          action: 'site.publish',
          target_type: 'site',
          metadata: { totalClients: result.totalClients }
        });

        res.statusCode = 200;
        return res.end(JSON.stringify({
          success: true,
          updatedFiles: result.updatedFiles,
          totalClients: result.totalClients,
          timestamp: new Date().toISOString()
        }));
      } catch (err: any) {
        console.error('[PUBLISH ERROR]', err);
        res.statusCode = 500;
        return res.end(JSON.stringify({ error: 'Publish failed: ' + err.message }));
      }
    }

    if (req.method === 'GET') {
      res.statusCode = 200;
      return res.end(JSON.stringify({
        status: 'ready',
        lastPublished: new Date().toISOString()
      }));
    }
  }

  res.statusCode = 200;
  return res.end(JSON.stringify({ ok: true, user: user.email }));
}

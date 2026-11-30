import { requireAdminAuth, wireLogout, escapeHtml, formatDate } from './common.js';

const tableBody = document.getElementById('audit-table-body');

async function init() {
  const auth = await requireAdminAuth();
  if (!auth) return;
  wireLogout();

  try {
    const res = await fetch('/api/admin/audit');
    if (res.status === 401 || res.status === 403) {
      window.location.href = '/admin/login.html';
      return;
    }
    if (!res.ok) throw new Error('Failed to load audit log');
    const data = await res.json();
    const logs = data.logs || [];

    if (!tableBody) return;
    if (logs.length === 0) {
      tableBody.innerHTML = '<tr><td colspan="5" class="admin-table-msg">No audit events recorded yet.</td></tr>';
      return;
    }

    tableBody.innerHTML = logs.map((row) => `
      <tr>
        <td class="note">${escapeHtml(formatDate(row.at))}</td>
        <td>${escapeHtml(row.actor_email || row.actor_name || 'System')}</td>
        <td class="admin-td-bold">${escapeHtml(row.action)}</td>
        <td class="note">${escapeHtml([row.target_type, row.target_id].filter(Boolean).join(': ') || '—')}</td>
        <td class="note">${escapeHtml(row.metadata ? JSON.stringify(row.metadata) : '—')}</td>
      </tr>
    `).join('');
  } catch (err) {
    console.error(err);
    if (tableBody) {
      tableBody.innerHTML = '<tr><td colspan="5" class="admin-table-msg admin-table-msg--error">Failed to load audit log.</td></tr>';
    }
  }
}

init();

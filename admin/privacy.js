import { requireAdminAuth, wireLogout, escapeHtml, formatDate } from './common.js';

let csrfToken = '';

const tableBody = document.getElementById('privacy-table-body');
const overlay = document.getElementById('privacy-drawer-overlay');
const btnAdd = document.getElementById('btn-add-request');
const btnClose = document.getElementById('btn-close-drawer');
const btnCancel = document.getElementById('btn-cancel-drawer');
const btnSave = document.getElementById('btn-save-request');
const reqName = document.getElementById('req-name');
const reqContact = document.getElementById('req-contact');
const reqType = document.getElementById('req-type');
const reqChannel = document.getElementById('req-channel');
const errBox = document.getElementById('privacy-error');

const STATUS_OPTIONS = ['received', 'verifying', 'in_progress', 'completed', 'rejected'];

async function init() {
  const auth = await requireAdminAuth();
  if (!auth) return;
  csrfToken = auth.csrfToken;
  wireLogout();

  btnAdd?.addEventListener('click', openDrawer);
  btnClose?.addEventListener('click', closeDrawer);
  btnCancel?.addEventListener('click', closeDrawer);
  btnSave?.addEventListener('click', saveRequest);

  overlay?.addEventListener('click', (e) => {
    if (e.target === overlay) closeDrawer();
  });

  tableBody?.addEventListener('change', async (e) => {
    const sel = e.target.closest('select[data-action="status"]');
    if (!sel) return;
    await updateStatus(sel.getAttribute('data-id'), sel.value);
  });

  await loadRequests();
}

function openDrawer() {
  if (errBox) {
    errBox.textContent = '';
    errBox.classList.add('is-hidden');
  }
  if (reqName) reqName.value = '';
  if (reqContact) reqContact.value = '';
  overlay?.classList.add('is-open');
  overlay?.setAttribute('aria-hidden', 'false');
  reqName?.focus();
}

function closeDrawer() {
  overlay?.classList.remove('is-open');
  overlay?.setAttribute('aria-hidden', 'true');
}

async function loadRequests() {
  try {
    const res = await fetch('/api/admin/privacy');
    if (res.status === 401 || res.status === 403) {
      window.location.href = '/admin/login.html';
      return;
    }
    if (!res.ok) throw new Error('Failed to load privacy requests');
    const data = await res.json();
    renderTable(data.requests || []);
  } catch (err) {
    console.error(err);
    if (tableBody) {
      tableBody.innerHTML = '<tr><td colspan="7" class="admin-table-msg admin-table-msg--error">Failed to load privacy requests.</td></tr>';
    }
  }
}

function renderTable(rows) {
  if (!tableBody) return;
  if (rows.length === 0) {
    tableBody.innerHTML = '<tr><td colspan="7" class="admin-table-msg">No privacy requests logged.</td></tr>';
    return;
  }

  tableBody.innerHTML = rows.map((r) => {
    const opts = STATUS_OPTIONS.map((s) =>
      `<option value="${s}" ${r.status === s ? 'selected' : ''}>${s.replace('_', ' ')}</option>`
    ).join('');

    return `
      <tr>
        <td class="note">${escapeHtml(formatDate(r.received_at))}</td>
        <td>
          <div class="admin-td-bold">${escapeHtml(r.requester_name)}</div>
          <div class="note">${escapeHtml(r.requester_contact)}</div>
        </td>
        <td>${escapeHtml(r.type.replace('_', ' '))}</td>
        <td>${escapeHtml(r.channel)}</td>
        <td class="note">${escapeHtml(formatDate(r.due_by))}</td>
        <td><span class="status-chip" data-status="${escapeHtml(r.status)}">${escapeHtml(r.status.replace('_', ' '))}</span></td>
        <td>
          <select class="admin-status-select" data-action="status" data-id="${escapeHtml(r.id)}">
            ${opts}
          </select>
        </td>
      </tr>
    `;
  }).join('');
}

async function saveRequest() {
  const requester_name = (reqName?.value || '').trim();
  const requester_contact = (reqContact?.value || '').trim();
  if (!requester_name || !requester_contact) {
    if (errBox) {
      errBox.textContent = 'Requester name and contact are required.';
      errBox.classList.remove('is-hidden');
    }
    return;
  }

  try {
    const res = await fetch('/api/admin/privacy', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-csrf-token': csrfToken
      },
      body: JSON.stringify({
        requester_name,
        requester_contact,
        type: reqType?.value || 'access',
        channel: reqChannel?.value || 'email'
      })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Failed to save request');
    }
    closeDrawer();
    await loadRequests();
  } catch (err) {
    if (errBox) {
      errBox.textContent = err.message;
      errBox.classList.remove('is-hidden');
    }
  }
}

async function updateStatus(id, status) {
  try {
    const res = await fetch(`/api/admin/privacy/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'x-csrf-token': csrfToken
      },
      body: JSON.stringify({ status })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Failed to update status');
    }
    await loadRequests();
  } catch (err) {
    alert(err.message);
    await loadRequests();
  }
}

init();

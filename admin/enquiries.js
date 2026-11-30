import { requireAdminAuth, wireLogout, escapeHtml, formatDate } from './common.js';

let csrfToken = '';
let allEnquiries = [];

const tableBody = document.getElementById('enquiry-table-body');
const searchBox = document.getElementById('search-box');
const statusFilter = document.getElementById('status-filter');
const countLabel = document.getElementById('enquiry-count');
const exportBtn = document.getElementById('export-btn');

const STATUS_OPTIONS = [
  { value: 'new', label: 'New' },
  { value: 'contacted', label: 'Contacted' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'won', label: 'Won' },
  { value: 'closed', label: 'Closed' },
  { value: 'spam', label: 'Spam' }
];

async function init() {
  const auth = await requireAdminAuth();
  if (!auth) return;
  csrfToken = auth.csrfToken;
  wireLogout();

  searchBox?.addEventListener('input', () => loadEnquiries());
  statusFilter?.addEventListener('change', () => loadEnquiries());
  exportBtn?.addEventListener('click', handleExport);

  tableBody?.addEventListener('change', async (e) => {
    const select = e.target.closest('select[data-action="status"]');
    if (!select) return;
    const id = select.getAttribute('data-id');
    const nextStatus = select.value;
    await updateStatus(id, nextStatus);
  });

  await loadEnquiries();
}

async function loadEnquiries() {
  const q = (searchBox?.value || '').trim();
  const status = statusFilter?.value || 'all';
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (status !== 'all') params.set('status', status);

  try {
    const res = await fetch(`/api/admin/enquiries?${params.toString()}`);
    if (res.status === 401 || res.status === 403) {
      window.location.href = '/admin/login.html';
      return;
    }
    if (!res.ok) throw new Error('Failed to load enquiries');

    const data = await res.json();
    allEnquiries = data.enquiries || [];
    renderTable(allEnquiries);
  } catch (err) {
    console.error('Error loading enquiries:', err);
    if (tableBody) {
      tableBody.innerHTML = '<tr><td colspan="6" class="admin-table-msg admin-table-msg--error">Failed to load enquiries.</td></tr>';
    }
  }
}

function renderTable(rows) {
  if (countLabel) {
    countLabel.textContent = `Showing ${rows.length} enquir${rows.length === 1 ? 'y' : 'ies'}`;
  }
  if (!tableBody) return;

  if (rows.length === 0) {
    tableBody.innerHTML = '<tr><td colspan="6" class="admin-table-msg">No enquiries found matching the filter criteria.</td></tr>';
    return;
  }

  tableBody.innerHTML = rows.map((enq) => {
    const optionsHtml = STATUS_OPTIONS.map((opt) =>
      `<option value="${opt.value}" ${enq.status === opt.value ? 'selected' : ''}>${opt.label}</option>`
    ).join('');

    return `
      <tr data-enquiry-id="${escapeHtml(enq.id)}">
        <td class="note">${escapeHtml(formatDate(enq.created_at))}</td>
        <td>
          <div class="admin-td-bold">${escapeHtml(enq.name)}</div>
          ${enq.company ? `<div class="note">${escapeHtml(enq.company)}</div>` : ''}
        </td>
        <td><a href="tel:${escapeHtml(enq.phone)}" class="text-link">${escapeHtml(enq.phone)}</a></td>
        <td>${escapeHtml(enq.service || 'General')}</td>
        <td><span class="status-chip" data-status="${escapeHtml(enq.status)}">${escapeHtml(enq.status.replace('_', ' '))}</span></td>
        <td>
          <select class="admin-status-select" data-action="status" data-id="${escapeHtml(enq.id)}" aria-label="Update status for ${escapeHtml(enq.name)}">
            ${optionsHtml}
          </select>
        </td>
      </tr>
    `;
  }).join('');
}

async function updateStatus(id, status) {
  try {
    const res = await fetch(`/api/admin/enquiries/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'x-csrf-token': csrfToken
      },
      body: JSON.stringify({ status })
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Failed to update status');
    }
    await loadEnquiries();
  } catch (err) {
    alert(err.message);
    await loadEnquiries();
  }
}

async function handleExport() {
  try {
    const res = await fetch('/api/admin/enquiries/export', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-csrf-token': csrfToken
      }
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      alert(err.error || 'Export requires Admin permissions');
      return;
    }
    const blob = await res.blob();
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kaids-enquiries-${new Date().toISOString().split('T')[0]}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.URL.revokeObjectURL(url);
  } catch {
    alert('Network error while exporting');
  }
}

init();

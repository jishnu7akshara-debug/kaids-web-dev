import { escapeHtml, formatDate, wireLogout } from './common.js';

let csrfToken = '';
let allClients = [];
let isPublishing = false;

const loginModal = document.getElementById('login-modal');
const adminApp = document.getElementById('admin-app');
const loginForm = document.getElementById('portal-login-form');
const loginPass = document.getElementById('portal-password');
const loginError = document.getElementById('portal-login-error');
const loginBtn = document.getElementById('portal-login-btn');

const topbarTitle = document.getElementById('topbar-title');
const topbarActions = document.getElementById('topbar-actions');
const sidebarUserLabel = document.getElementById('sidebar-user-label');

const TAB_TITLES = {
  overview: 'Operational Overview',
  enquiries: 'Lead Enquiries',
  clients: 'Corporate Clients Directory',
  privacy: 'DPDP Privacy Requests',
  audit: 'System Audit Log',
  settings: 'System Settings & Security'
};

const ENQ_STATUS_OPTIONS = [
  { value: 'new', label: 'New' },
  { value: 'contacted', label: 'Contacted' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'won', label: 'Won' },
  { value: 'closed', label: 'Closed' },
  { value: 'spam', label: 'Spam' }
];

const PRIVACY_STATUS_OPTIONS = ['received', 'verifying', 'in_progress', 'completed', 'rejected'];

// ==================== AUTH & BOOTSTRAP ====================
async function checkSession() {
  try {
    const res = await fetch('/api/auth');
    if (!res.ok) {
      showLogin();
      return;
    }
    const data = await res.json();
    if (!data.authenticated) {
      showLogin();
      return;
    }
    csrfToken = data.csrfToken || '';
    if (sidebarUserLabel && data.user?.name) {
      sidebarUserLabel.textContent = `Signed in: ${data.user.name}`;
    }
    showApp();
  } catch {
    showLogin();
  }
}

function showLogin() {
  loginModal?.classList.remove('is-hidden');
  adminApp?.classList.add('is-hidden');
}

function showApp() {
  loginModal?.classList.add('is-hidden');
  adminApp?.classList.remove('is-hidden');
  switchTab('overview');
  loadAllCounts();
}

loginForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (loginError) loginError.textContent = '';
  if (loginBtn) loginBtn.disabled = true;

  try {
    const res = await fetch('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'login', password: loginPass?.value || '' })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (loginError) loginError.textContent = data.error || 'Password is incorrect';
      return;
    }
    csrfToken = data.csrfToken || '';
    if (loginPass) loginPass.value = '';
    await checkSession();
  } catch {
    if (loginError) loginError.textContent = 'Network error. Please try again.';
  } finally {
    if (loginBtn) loginBtn.disabled = false;
  }
});

wireLogout('logout-btn');

// ==================== TAB NAVIGATION ====================
document.querySelectorAll('.tab-btn[data-tab]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const tab = btn.getAttribute('data-tab');
    if (tab) switchTab(tab);
  });
});

document.getElementById('btn-goto-enquiries')?.addEventListener('click', () => switchTab('enquiries'));

function switchTab(tab) {
  document.querySelectorAll('.tab-btn[data-tab]').forEach((b) => {
    b.classList.toggle('active', b.getAttribute('data-tab') === tab);
  });
  document.querySelectorAll('.portal-tab').forEach((sec) => {
    sec.classList.toggle('is-hidden', sec.id !== `tab-${tab}`);
  });
  if (topbarTitle) topbarTitle.textContent = TAB_TITLES[tab] || 'Executive Console';
  renderTopbarActions(tab);

  if (tab === 'overview') loadOverview();
  if (tab === 'enquiries') loadEnquiries();
  if (tab === 'clients') loadClients();
  if (tab === 'privacy') loadPrivacyRequests();
  if (tab === 'audit') loadAuditLog();
  if (tab === 'settings') loadSettings();
}

function renderTopbarActions(tab) {
  if (!topbarActions) return;
  if (tab === 'enquiries') {
    topbarActions.innerHTML = '<button type="button" class="btn btn-quiet btn-header-sm" id="btn-export-csv">Export CSV</button>';
    document.getElementById('btn-export-csv')?.addEventListener('click', exportCsv);
  } else if (tab === 'clients') {
    topbarActions.innerHTML = `
      <button type="button" class="btn btn-quiet btn-header-sm" id="btn-publish">Publish Changes</button>
      <button type="button" class="btn btn-header-sm" id="btn-add-client">+ Add Client</button>
    `;
    document.getElementById('btn-publish')?.addEventListener('click', publishSite);
    document.getElementById('btn-add-client')?.addEventListener('click', () => openClientDrawer());
  } else if (tab === 'privacy') {
    topbarActions.innerHTML = '<button type="button" class="btn btn-header-sm" id="btn-add-privacy">+ Log Request</button>';
    document.getElementById('btn-add-privacy')?.addEventListener('click', openPrivacyDrawer);
  } else {
    topbarActions.innerHTML = '';
  }
}

async function loadAllCounts() {
  try {
    const [enqRes, cliRes, privRes] = await Promise.all([
      fetch('/api/admin/enquiries'),
      fetch('/api/admin/clients'),
      fetch('/api/admin/privacy')
    ]);
    if (enqRes.ok) {
      const d = await enqRes.json();
      const el = document.getElementById('count-enq');
      if (el) el.textContent = String((d.enquiries || []).length);
    }
    if (cliRes.ok) {
      const d = await cliRes.json();
      const count = (d.clients || []).length;
      const el = document.getElementById('count-clients');
      const metric = document.getElementById('metric-clients');
      if (el) el.textContent = String(count);
      if (metric) metric.textContent = String(count);
    }
    if (privRes.ok) {
      const d = await privRes.json();
      const el = document.getElementById('count-privacy');
      if (el) el.textContent = String((d.requests || []).length);
    }
  } catch {
    // non-fatal badge sync
  }
}

// ==================== OVERVIEW ====================
async function loadOverview() {
  const rowsEl = document.getElementById('overview-enquiry-rows');
  try {
    const res = await fetch('/api/admin/dashboard');
    if (res.status === 401) return showLogin();
    if (!res.ok) throw new Error('Failed to load dashboard');
    const data = await res.json();
    const c = data.counts || {};
    const setText = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = String(val ?? 0);
    };
    setText('metric-today', c.newToday);
    setText('metric-week', c.newThisWeek);
    setText('metric-unassigned', c.unassignedNew);
    setText('metric-followup', c.needingFollowUp);

    const recent = data.recentEnquiries || [];
    if (!rowsEl) return;
    if (recent.length === 0) {
      rowsEl.innerHTML = '<tr><td colspan="5" class="admin-table-msg">No enquiries received yet.</td></tr>';
      return;
    }
    rowsEl.innerHTML = recent.map((enq) => `
      <tr>
        <td class="admin-td-bold">${escapeHtml(enq.name)}</td>
        <td><a href="tel:${escapeHtml(enq.phone)}" class="text-link">${escapeHtml(enq.phone)}</a></td>
        <td>${escapeHtml(enq.service || 'General')}</td>
        <td><span class="status-chip" data-status="${escapeHtml(enq.status)}">${escapeHtml(enq.status.replace('_', ' '))}</span></td>
        <td><button type="button" class="btn btn-quiet btn-sm" data-goto-enq="true">Review</button></td>
      </tr>
    `).join('');
    rowsEl.querySelectorAll('[data-goto-enq]').forEach((b) => {
      b.addEventListener('click', () => switchTab('enquiries'));
    });
  } catch {
    if (rowsEl) rowsEl.innerHTML = '<tr><td colspan="5" class="admin-table-msg admin-table-msg--error">Failed to load dashboard data.</td></tr>';
  }
}

// ==================== ENQUIRIES ====================
const enqSearch = document.getElementById('enq-search');
const enqStatusFilter = document.getElementById('enq-status-filter');
const enqTableBody = document.getElementById('enq-table-body');
const enqCountLabel = document.getElementById('enq-count-label');

enqSearch?.addEventListener('input', loadEnquiries);
enqStatusFilter?.addEventListener('change', loadEnquiries);
enqTableBody?.addEventListener('change', async (e) => {
  const sel = e.target.closest('select[data-action="enq-status"]');
  if (!sel) return;
  const id = sel.getAttribute('data-id');
  try {
    const res = await fetch(`/api/admin/enquiries/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
      body: JSON.stringify({ status: sel.value })
    });
    if (!res.ok) throw new Error('Failed to update status');
    await loadEnquiries();
    loadAllCounts();
  } catch (err) {
    alert(err.message);
    await loadEnquiries();
  }
});

async function loadEnquiries() {
  const params = new URLSearchParams();
  if (enqSearch?.value.trim()) params.set('q', enqSearch.value.trim());
  if (enqStatusFilter?.value && enqStatusFilter.value !== 'all') params.set('status', enqStatusFilter.value);

  try {
    const res = await fetch(`/api/admin/enquiries?${params.toString()}`);
    if (res.status === 401) return showLogin();
    if (!res.ok) throw new Error('Failed to load enquiries');
    const data = await res.json();
    const rows = data.enquiries || [];
    if (enqCountLabel) enqCountLabel.textContent = `Showing ${rows.length} enquir${rows.length === 1 ? 'y' : 'ies'}`;
    if (!enqTableBody) return;
    if (rows.length === 0) {
      enqTableBody.innerHTML = '<tr><td colspan="6" class="admin-table-msg">No enquiries found matching the filter criteria.</td></tr>';
      return;
    }
    enqTableBody.innerHTML = rows.map((enq) => {
      const opts = ENQ_STATUS_OPTIONS.map((o) =>
        `<option value="${o.value}" ${enq.status === o.value ? 'selected' : ''}>${o.label}</option>`
      ).join('');
      return `
        <tr>
          <td class="note">${escapeHtml(formatDate(enq.created_at))}</td>
          <td>
            <div class="admin-td-bold">${escapeHtml(enq.name)}</div>
            ${enq.company ? `<div class="note">${escapeHtml(enq.company)}</div>` : ''}
          </td>
          <td><a href="tel:${escapeHtml(enq.phone)}" class="text-link">${escapeHtml(enq.phone)}</a></td>
          <td>${escapeHtml(enq.service || 'General')}</td>
          <td><span class="status-chip" data-status="${escapeHtml(enq.status)}">${escapeHtml(enq.status.replace('_', ' '))}</span></td>
          <td>
            <select class="admin-status-select" data-action="enq-status" data-id="${escapeHtml(enq.id)}">${opts}</select>
          </td>
        </tr>
      `;
    }).join('');
  } catch {
    if (enqTableBody) enqTableBody.innerHTML = '<tr><td colspan="6" class="admin-table-msg admin-table-msg--error">Failed to load enquiries.</td></tr>';
  }
}

async function exportCsv() {
  try {
    const res = await fetch('/api/admin/enquiries/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken }
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      alert(err.error || 'Export failed');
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

// ==================== CLIENTS ====================
const clientSearch = document.getElementById('client-search');
const clientStatusFilter = document.getElementById('client-status-filter');
const clientTableBody = document.getElementById('client-table-body');
const clientTotalCount = document.getElementById('client-total-count');
const clientDrawerOverlay = document.getElementById('client-drawer-overlay');
const drawerTitle = document.getElementById('drawer-title');
const fieldId = document.getElementById('field-client-id');
const fieldName = document.getElementById('field-name');
const fieldLocation = document.getElementById('field-location');
const fieldLogoKey = document.getElementById('field-logo-key');
const fieldLogoW = document.getElementById('field-logo-w');
const fieldLogoH = document.getElementById('field-logo-h');
const checkHomeStrip = document.getElementById('check-home-strip');
const checkLogoGrid = document.getElementById('check-logo-grid');
const checkNameList = document.getElementById('check-name-list');
const fieldStatus = document.getElementById('field-status');
const nameError = document.getElementById('name-error');
const btnSaveClient = document.getElementById('btn-save-client');
const dropzone = document.getElementById('logo-dropzone');
const fileInput = document.getElementById('logo-file-input');
const dropzoneEmpty = document.getElementById('dropzone-empty');
const dropzonePreview = document.getElementById('dropzone-preview');
const previewImg = document.getElementById('logo-preview-img');
const dimensionsInfo = document.getElementById('logo-dimensions-info');
const btnRemoveLogo = document.getElementById('btn-remove-logo');

clientSearch?.addEventListener('input', loadClients);
clientStatusFilter?.addEventListener('change', loadClients);
document.getElementById('btn-close-client-drawer')?.addEventListener('click', closeClientDrawer);
document.getElementById('btn-cancel-client-drawer')?.addEventListener('click', closeClientDrawer);
clientDrawerOverlay?.addEventListener('click', (e) => {
  if (e.target === clientDrawerOverlay) closeClientDrawer();
});
btnSaveClient?.addEventListener('click', saveClient);

dropzone?.addEventListener('click', (e) => {
  if (e.target === btnRemoveLogo) return;
  fileInput?.click();
});
fileInput?.addEventListener('change', () => {
  if (fileInput.files?.[0]) handleLogoUpload(fileInput.files[0]);
});
btnRemoveLogo?.addEventListener('click', (e) => {
  e.stopPropagation();
  if (fieldLogoKey) fieldLogoKey.value = '';
  if (fieldLogoW) fieldLogoW.value = '';
  if (fieldLogoH) fieldLogoH.value = '';
  if (previewImg) previewImg.src = '';
  dropzonePreview?.classList.add('is-hidden');
  dropzoneEmpty?.classList.remove('is-hidden');
  if (checkHomeStrip) checkHomeStrip.checked = false;
  if (checkLogoGrid) checkLogoGrid.checked = false;
});

clientTableBody?.addEventListener('click', (e) => {
  const target = e.target.closest('button');
  if (!target) return;
  const action = target.getAttribute('data-action');
  const clientId = target.getAttribute('data-id');
  const client = allClients.find((c) => c.id === clientId);

  if (action === 'edit' && client) openClientDrawer(client);
  else if (action === 'toggle-status') toggleClientStatus(clientId, target.getAttribute('data-current'));
  else if (action === 'delete') deleteClient(clientId);
  else if (action === 'restore') restoreClient(clientId);
  else if (action === 'move-up') {
    const idx = allClients.findIndex((c) => c.id === clientId);
    handleReorder(idx, idx - 1);
  } else if (action === 'move-down') {
    const idx = allClients.findIndex((c) => c.id === clientId);
    handleReorder(idx, idx + 1);
  }
});

async function loadClients() {
  const q = (clientSearch?.value || '').trim();
  const filter = clientStatusFilter?.value || 'all';
  const isTrash = filter === 'trash';
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (isTrash) params.set('show_deleted', 'true');
  else if (filter !== 'all') params.set('status', filter);

  try {
    const res = await fetch(`/api/admin/clients?${params.toString()}`);
    if (res.status === 401) return showLogin();
    if (!res.ok) throw new Error('Failed to load clients');
    const data = await res.json();
    allClients = data.clients || [];
    renderClientsTable(allClients, isTrash);
  } catch {
    if (clientTableBody) clientTableBody.innerHTML = '<tr><td colspan="6" class="admin-table-msg admin-table-msg--error">Error loading clients.</td></tr>';
  }
}

function renderClientsTable(clients, isTrash) {
  if (clientTotalCount) clientTotalCount.textContent = `${clients.length} client${clients.length === 1 ? '' : 's'} listed`;
  if (!clientTableBody) return;
  if (clients.length === 0) {
    clientTableBody.innerHTML = '<tr><td colspan="6" class="admin-table-msg">No clients found matching the filter criteria.</td></tr>';
    return;
  }

  clientTableBody.innerHTML = clients.map((client, index) => {
    const isDeleted = Boolean(client.deleted_at);
    const logoHtml = client.logo_key
      ? `<img class="client-logo-thumb" src="/${escapeHtml(client.logo_key)}" alt="" loading="lazy">`
      : '<div class="client-logo-placeholder">No logo</div>';
    const statusBadge = isDeleted
      ? '<span class="status-chip" data-status="deleted">Deleted</span>'
      : `<span class="status-chip" data-status="${escapeHtml(client.status)}">${escapeHtml(client.status)}</span>`;
    const placementChips = `
      <div class="placement-tags">
        <span class="placement-tag ${client.show_home_strip ? 'is-active' : ''}">Home</span>
        <span class="placement-tag ${client.show_logo_grid ? 'is-active' : ''}">Grid</span>
        <span class="placement-tag ${client.show_name_list ? 'is-active' : ''}">Directory</span>
      </div>
    `;
    const orderControls = isTrash
      ? '<span class="note">—</span>'
      : `<div class="order-controls">
          <button type="button" class="order-btn" data-action="move-up" data-id="${escapeHtml(client.id)}" ${index === 0 ? 'disabled' : ''} title="Move up">&#9650;</button>
          <button type="button" class="order-btn" data-action="move-down" data-id="${escapeHtml(client.id)}" ${index === clients.length - 1 ? 'disabled' : ''} title="Move down">&#9660;</button>
        </div>`;
    const actionsHtml = isDeleted
      ? `<button type="button" class="btn btn-quiet btn-sm" data-action="restore" data-id="${escapeHtml(client.id)}">Restore</button>`
      : `<div class="admin-row-actions">
          <button type="button" class="btn btn-quiet btn-sm" data-action="edit" data-id="${escapeHtml(client.id)}">Edit</button>
          <button type="button" class="btn btn-quiet btn-sm" data-action="toggle-status" data-id="${escapeHtml(client.id)}" data-current="${escapeHtml(client.status)}">${client.status === 'published' ? 'Hide' : 'Show'}</button>
          <button type="button" class="btn btn-quiet btn-sm btn-danger" data-action="delete" data-id="${escapeHtml(client.id)}">Delete</button>
        </div>`;

    return `
      <tr>
        <td>${orderControls}</td>
        <td>${logoHtml}</td>
        <td>
          <div class="admin-client-name">${escapeHtml(client.name)}</div>
          ${client.location ? `<div class="note">${escapeHtml(client.location)}</div>` : ''}
        </td>
        <td>${placementChips}</td>
        <td>${statusBadge}</td>
        <td>${actionsHtml}</td>
      </tr>
    `;
  }).join('');
}

function openClientDrawer(client = null) {
  nameError?.classList.add('is-hidden');
  if (nameError) nameError.textContent = '';

  if (client) {
    if (drawerTitle) drawerTitle.textContent = 'Edit Client';
    if (fieldId) fieldId.value = client.id;
    if (fieldName) fieldName.value = client.name || '';
    if (fieldLocation) fieldLocation.value = client.location || '';
    if (fieldLogoKey) fieldLogoKey.value = client.logo_key || '';
    if (fieldLogoW) fieldLogoW.value = client.logo_w || '';
    if (fieldLogoH) fieldLogoH.value = client.logo_h || '';
    if (checkHomeStrip) checkHomeStrip.checked = Boolean(client.show_home_strip);
    if (checkLogoGrid) checkLogoGrid.checked = Boolean(client.show_logo_grid);
    if (checkNameList) checkNameList.checked = Boolean(client.show_name_list);
    if (fieldStatus) fieldStatus.value = client.status || 'published';

    if (client.logo_key) {
      if (previewImg) previewImg.src = `/${client.logo_key}`;
      if (dimensionsInfo) dimensionsInfo.textContent = client.logo_w && client.logo_h ? `${client.logo_w} × ${client.logo_h} px` : '';
      dropzoneEmpty?.classList.add('is-hidden');
      dropzonePreview?.classList.remove('is-hidden');
    } else {
      dropzoneEmpty?.classList.remove('is-hidden');
      dropzonePreview?.classList.add('is-hidden');
    }
  } else {
    if (drawerTitle) drawerTitle.textContent = 'Add Client';
    if (fieldId) fieldId.value = '';
    if (fieldName) fieldName.value = '';
    if (fieldLocation) fieldLocation.value = '';
    if (fieldLogoKey) fieldLogoKey.value = '';
    if (fieldLogoW) fieldLogoW.value = '';
    if (fieldLogoH) fieldLogoH.value = '';
    if (checkHomeStrip) checkHomeStrip.checked = false;
    if (checkLogoGrid) checkLogoGrid.checked = false;
    if (checkNameList) checkNameList.checked = true;
    if (fieldStatus) fieldStatus.value = 'published';
    dropzoneEmpty?.classList.remove('is-hidden');
    dropzonePreview?.classList.add('is-hidden');
  }

  clientDrawerOverlay?.classList.add('is-open');
  clientDrawerOverlay?.setAttribute('aria-hidden', 'false');
  fieldName?.focus();
}

function closeClientDrawer() {
  clientDrawerOverlay?.classList.remove('is-open');
  clientDrawerOverlay?.setAttribute('aria-hidden', 'true');
}

async function saveClient() {
  const id = fieldId?.value || '';
  const name = (fieldName?.value || '').trim();
  if (!name || name.length < 2 || name.length > 120) {
    if (nameError) {
      nameError.textContent = 'Company name must be between 2 and 120 characters';
      nameError.classList.remove('is-hidden');
    }
    return;
  }

  const payload = {
    name,
    location: (fieldLocation?.value || '').trim() || null,
    logo_key: (fieldLogoKey?.value || '').trim() || null,
    logo_w: fieldLogoW?.value ? parseInt(fieldLogoW.value, 10) : null,
    logo_h: fieldLogoH?.value ? parseInt(fieldLogoH.value, 10) : null,
    show_home_strip: Boolean(checkHomeStrip?.checked),
    show_logo_grid: Boolean(checkLogoGrid?.checked),
    show_name_list: Boolean(checkNameList?.checked),
    status: fieldStatus?.value || 'published'
  };

  if (btnSaveClient) {
    btnSaveClient.disabled = true;
    btnSaveClient.textContent = 'Saving...';
  }
  try {
    const res = await fetch(id ? `/api/admin/clients/${encodeURIComponent(id)}` : '/api/admin/clients', {
      method: id ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
      body: JSON.stringify(payload)
    });
    if (res.status === 409) {
      if (nameError) {
        nameError.textContent = 'A client with this name already exists';
        nameError.classList.remove('is-hidden');
      }
      return;
    }
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Failed to save client');
    }
    closeClientDrawer();
    await loadClients();
    loadAllCounts();
  } catch (err) {
    alert(err.message);
  } finally {
    if (btnSaveClient) {
      btnSaveClient.disabled = false;
      btnSaveClient.textContent = 'Save Client';
    }
  }
}

async function handleReorder(fromIndex, toIndex) {
  if (toIndex < 0 || toIndex >= allClients.length) return;
  const reordered = [...allClients];
  const [moved] = reordered.splice(fromIndex, 1);
  reordered.splice(toIndex, 0, moved);
  renderClientsTable(reordered, clientStatusFilter?.value === 'trash');

  try {
    const res = await fetch('/api/admin/clients/reorder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
      body: JSON.stringify({ ids: reordered.map((c) => c.id) })
    });
    if (!res.ok) throw new Error('Reorder failed');
    allClients = reordered;
  } catch {
    await loadClients();
  }
}

async function toggleClientStatus(clientId, currentStatus) {
  const newStatus = currentStatus === 'published' ? 'hidden' : 'published';
  try {
    const res = await fetch(`/api/admin/clients/${encodeURIComponent(clientId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
      body: JSON.stringify({ status: newStatus })
    });
    if (!res.ok) throw new Error('Failed to update status');
    await loadClients();
  } catch (err) {
    alert(err.message);
  }
}

async function deleteClient(clientId) {
  if (!confirm('Move this client to Trash?')) return;
  try {
    const res = await fetch(`/api/admin/clients/${encodeURIComponent(clientId)}`, {
      method: 'DELETE',
      headers: { 'x-csrf-token': csrfToken }
    });
    if (!res.ok) throw new Error('Failed to delete client');
    await loadClients();
    loadAllCounts();
  } catch (err) {
    alert(err.message);
  }
}

async function restoreClient(clientId) {
  try {
    const res = await fetch('/api/admin/clients/restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
      body: JSON.stringify({ id: clientId })
    });
    if (!res.ok) throw new Error('Failed to restore client');
    await loadClients();
    loadAllCounts();
  } catch (err) {
    alert(err.message);
  }
}

async function handleLogoUpload(file) {
  if (file.size > 2 * 1024 * 1024) {
    alert('File size exceeds 2 MB limit');
    return;
  }
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const res = await fetch('/api/admin/clients/logo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify({ data: reader.result, filename: file.name, mimeType: file.type })
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Failed to upload logo');
      }
      const d = await res.json();
      if (fieldLogoKey) fieldLogoKey.value = d.logo_key;
      if (fieldLogoW) fieldLogoW.value = d.logo_w || '';
      if (fieldLogoH) fieldLogoH.value = d.logo_h || '';
      if (previewImg) previewImg.src = `/${d.logo_key}`;
      if (dimensionsInfo) dimensionsInfo.textContent = `${d.logo_w} × ${d.logo_h} px`;
      dropzoneEmpty?.classList.add('is-hidden');
      dropzonePreview?.classList.remove('is-hidden');
      if (checkHomeStrip) checkHomeStrip.checked = true;
      if (checkLogoGrid) checkLogoGrid.checked = true;
    } catch (err) {
      alert(err.message);
    }
  };
  reader.readAsDataURL(file);
}

async function publishSite() {
  if (isPublishing) return;
  const btn = document.getElementById('btn-publish');
  isPublishing = true;
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Publishing...';
  }
  try {
    const res = await fetch('/api/admin/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken }
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Publish failed');
    }
    const data = await res.json();
    if (btn) btn.textContent = `Published (${data.totalClients} clients)`;
    setTimeout(() => {
      if (btn) {
        btn.textContent = 'Publish Changes';
        btn.disabled = false;
      }
      isPublishing = false;
    }, 3000);
  } catch (err) {
    alert(err.message);
    if (btn) {
      btn.textContent = 'Publish Changes';
      btn.disabled = false;
    }
    isPublishing = false;
  }
}

// ==================== PRIVACY REQUESTS ====================
const privacyBody = document.getElementById('privacy-table-body');
const privacyOverlay = document.getElementById('privacy-drawer-overlay');
const reqName = document.getElementById('req-name');
const reqContact = document.getElementById('req-contact');
const reqType = document.getElementById('req-type');
const reqChannel = document.getElementById('req-channel');
const privacyErr = document.getElementById('privacy-error');

document.getElementById('btn-close-privacy-drawer')?.addEventListener('click', closePrivacyDrawer);
document.getElementById('btn-cancel-privacy-drawer')?.addEventListener('click', closePrivacyDrawer);
document.getElementById('btn-save-privacy')?.addEventListener('click', savePrivacyRequest);
privacyOverlay?.addEventListener('click', (e) => {
  if (e.target === privacyOverlay) closePrivacyDrawer();
});

privacyBody?.addEventListener('change', async (e) => {
  const sel = e.target.closest('select[data-action="privacy-status"]');
  if (!sel) return;
  try {
    const res = await fetch(`/api/admin/privacy/${encodeURIComponent(sel.getAttribute('data-id'))}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
      body: JSON.stringify({ status: sel.value })
    });
    if (!res.ok) throw new Error('Failed to update privacy request');
    await loadPrivacyRequests();
  } catch (err) {
    alert(err.message);
    await loadPrivacyRequests();
  }
});

function openPrivacyDrawer() {
  privacyErr?.classList.add('is-hidden');
  if (reqName) reqName.value = '';
  if (reqContact) reqContact.value = '';
  privacyOverlay?.classList.add('is-open');
  privacyOverlay?.setAttribute('aria-hidden', 'false');
  reqName?.focus();
}

function closePrivacyDrawer() {
  privacyOverlay?.classList.remove('is-open');
  privacyOverlay?.setAttribute('aria-hidden', 'true');
}

async function loadPrivacyRequests() {
  try {
    const res = await fetch('/api/admin/privacy');
    if (res.status === 401) return showLogin();
    if (!res.ok) throw new Error('Failed to load privacy requests');
    const data = await res.json();
    const rows = data.requests || [];
    if (!privacyBody) return;
    if (rows.length === 0) {
      privacyBody.innerHTML = '<tr><td colspan="7" class="admin-table-msg">No privacy requests logged.</td></tr>';
      return;
    }
    privacyBody.innerHTML = rows.map((r) => {
      const opts = PRIVACY_STATUS_OPTIONS.map((s) =>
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
          <td><select class="admin-status-select" data-action="privacy-status" data-id="${escapeHtml(r.id)}">${opts}</select></td>
        </tr>
      `;
    }).join('');
  } catch {
    if (privacyBody) privacyBody.innerHTML = '<tr><td colspan="7" class="admin-table-msg admin-table-msg--error">Failed to load privacy requests.</td></tr>';
  }
}

async function savePrivacyRequest() {
  const requester_name = (reqName?.value || '').trim();
  const requester_contact = (reqContact?.value || '').trim();
  if (!requester_name || !requester_contact) {
    if (privacyErr) {
      privacyErr.textContent = 'Requester name and contact are required.';
      privacyErr.classList.remove('is-hidden');
    }
    return;
  }
  try {
    const res = await fetch('/api/admin/privacy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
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
    closePrivacyDrawer();
    await loadPrivacyRequests();
    loadAllCounts();
  } catch (err) {
    if (privacyErr) {
      privacyErr.textContent = err.message;
      privacyErr.classList.remove('is-hidden');
    }
  }
}

// ==================== AUDIT LOG ====================
async function loadAuditLog() {
  const auditBody = document.getElementById('audit-table-body');
  try {
    const res = await fetch('/api/admin/audit');
    if (res.status === 401) return showLogin();
    if (!res.ok) throw new Error('Failed to load audit log');
    const data = await res.json();
    const logs = data.logs || [];
    if (!auditBody) return;
    if (logs.length === 0) {
      auditBody.innerHTML = '<tr><td colspan="5" class="admin-table-msg">No audit events recorded yet.</td></tr>';
      return;
    }
    auditBody.innerHTML = logs.map((row) => `
      <tr>
        <td class="note">${escapeHtml(formatDate(row.at))}</td>
        <td>${escapeHtml(row.actor_email || row.actor_name || 'System')}</td>
        <td class="admin-td-bold">${escapeHtml(row.action)}</td>
        <td class="note">${escapeHtml([row.target_type, row.target_id].filter(Boolean).join(': ') || '—')}</td>
        <td class="note">${escapeHtml(row.metadata ? JSON.stringify(row.metadata) : '—')}</td>
      </tr>
    `).join('');
  } catch {
    if (auditBody) auditBody.innerHTML = '<tr><td colspan="5" class="admin-table-msg admin-table-msg--error">Failed to load audit log.</td></tr>';
  }
}

// ==================== SETTINGS & PASSWORD ====================
const settingsForm = document.getElementById('settings-form');
const inboxesInput = document.getElementById('set-inboxes');
const retentionInput = document.getElementById('set-retention');
const turnstileInput = document.getElementById('set-turnstile');
const privacyInput = document.getElementById('set-privacy-contact');
const settingsStatus = document.getElementById('settings-status');
const saveSettingsBtn = document.getElementById('btn-save-settings');

const pwdForm = document.getElementById('password-form');
const pwdCurrent = document.getElementById('pwd-current');
const pwdNew = document.getElementById('pwd-new');
const pwdConfirm = document.getElementById('pwd-confirm');
const pwdStatus = document.getElementById('password-status');
const pwdBtn = document.getElementById('btn-change-password');

async function loadSettings() {
  try {
    const res = await fetch('/api/admin/settings');
    if (res.status === 401) return showLogin();
    if (!res.ok) throw new Error('Failed to load settings');
    const data = await res.json();
    const s = data.settings || {};
    if (inboxesInput) inboxesInput.value = s.notification_inboxes || '';
    if (retentionInput) retentionInput.value = String(s.retention_months || 24);
    if (turnstileInput) turnstileInput.checked = s.turnstile_enabled === 'true';
    if (privacyInput) privacyInput.value = s.privacy_contact_block || '';
    settingsStatus?.classList.add('is-hidden');
  } catch (err) {
    if (settingsStatus) {
      settingsStatus.textContent = err.message;
      settingsStatus.classList.remove('is-hidden');
      settingsStatus.classList.add('admin-field-error');
    }
  }
}

settingsForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (saveSettingsBtn) saveSettingsBtn.disabled = true;
  try {
    const res = await fetch('/api/admin/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
      body: JSON.stringify({
        notification_inboxes: inboxesInput?.value || '',
        retention_months: Number(retentionInput?.value || 24),
        turnstile_enabled: Boolean(turnstileInput?.checked),
        privacy_contact_block: privacyInput?.value || ''
      })
    });
    if (!res.ok) throw new Error('Failed to save settings');
    if (settingsStatus) {
      settingsStatus.textContent = 'Settings saved successfully.';
      settingsStatus.classList.remove('is-hidden', 'admin-field-error');
    }
  } catch (err) {
    if (settingsStatus) {
      settingsStatus.textContent = err.message;
      settingsStatus.classList.remove('is-hidden');
      settingsStatus.classList.add('admin-field-error');
    }
  } finally {
    if (saveSettingsBtn) saveSettingsBtn.disabled = false;
  }
});

pwdForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const currentPassword = pwdCurrent?.value || '';
  const newPassword = pwdNew?.value || '';
  const confirmPassword = pwdConfirm?.value || '';

  const showPwdMsg = (msg, isErr) => {
    if (!pwdStatus) return;
    pwdStatus.textContent = msg;
    pwdStatus.classList.remove('is-hidden');
    pwdStatus.classList.toggle('admin-field-error', isErr);
  };

  if (newPassword.length < 8) return showPwdMsg('New password must be at least 8 characters.', true);
  if (newPassword !== confirmPassword) return showPwdMsg('New password and confirmation do not match.', true);

  if (pwdBtn) pwdBtn.disabled = true;
  try {
    const res = await fetch('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
      body: JSON.stringify({ action: 'change_password', currentPassword, newPassword })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Failed to update password');
    if (pwdCurrent) pwdCurrent.value = '';
    if (pwdNew) pwdNew.value = '';
    if (pwdConfirm) pwdConfirm.value = '';
    showPwdMsg('Admin password updated successfully.', false);
  } catch (err) {
    showPwdMsg(err.message, true);
  } finally {
    if (pwdBtn) pwdBtn.disabled = false;
  }
}

);

checkSession();

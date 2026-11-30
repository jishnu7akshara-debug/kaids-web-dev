import { requireAdminAuth, wireLogout, escapeHtml } from './common.js';

const metricToday = document.getElementById('metric-today');
const metricWeek = document.getElementById('metric-week');
const metricUnassigned = document.getElementById('metric-unassigned');
const metricFollowup = document.getElementById('metric-followup');
const enquiryRows = document.getElementById('enquiry-rows');

async function loadDashboard() {
  const auth = await requireAdminAuth();
  if (!auth) return;
  wireLogout();

  try {
    const res = await fetch('/api/admin/dashboard');
    if (res.status === 401 || res.status === 403) {
      window.location.href = '/admin/login.html';
      return;
    }
    if (!res.ok) throw new Error('Failed to load dashboard');

    const data = await res.json();
    const counts = data.counts || {};
    if (metricToday) metricToday.textContent = String(counts.newToday ?? 0);
    if (metricWeek) metricWeek.textContent = String(counts.newThisWeek ?? 0);
    if (metricUnassigned) metricUnassigned.textContent = String(counts.unassignedNew ?? 0);
    if (metricFollowup) metricFollowup.textContent = String(counts.needingFollowUp ?? 0);

    const recent = Array.isArray(data.recentEnquiries) ? data.recentEnquiries : [];
    if (!enquiryRows) return;

    if (recent.length === 0) {
      enquiryRows.innerHTML = '<tr><td colspan="5" class="admin-table-msg">No enquiries received yet.</td></tr>';
      return;
    }

    enquiryRows.innerHTML = recent.map((enq) => `
      <tr>
        <td class="admin-td-bold">${escapeHtml(enq.name)}</td>
        <td><a href="tel:${escapeHtml(enq.phone)}" class="text-link">${escapeHtml(enq.phone)}</a></td>
        <td>${escapeHtml(enq.service || 'General')}</td>
        <td><span class="status-chip" data-status="${escapeHtml(enq.status)}">${escapeHtml(enq.status.replace('_', ' '))}</span></td>
        <td><a href="/admin/enquiries.html?id=${encodeURIComponent(enq.id)}" class="text-link">Review</a></td>
      </tr>
    `).join('');
  } catch (err) {
    console.error('Dashboard error:', err);
    if (enquiryRows) {
      enquiryRows.innerHTML = '<tr><td colspan="5" class="admin-table-msg admin-table-msg--error">Failed to load dashboard data.</td></tr>';
    }
  }
}

loadDashboard();

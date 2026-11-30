import { requireAdminAuth, wireLogout } from './common.js';

let csrfToken = '';

const form = document.getElementById('settings-form');
const inboxesInput = document.getElementById('set-inboxes');
const retentionInput = document.getElementById('set-retention');
const turnstileInput = document.getElementById('set-turnstile');
const privacyInput = document.getElementById('set-privacy-contact');
const statusEl = document.getElementById('settings-status');
const saveBtn = document.getElementById('btn-save-settings');

async function init() {
  const auth = await requireAdminAuth();
  if (!auth) return;
  csrfToken = auth.csrfToken;
  wireLogout();

  try {
    const res = await fetch('/api/admin/settings');
    if (res.status === 401 || res.status === 403) {
      window.location.href = '/admin/login.html';
      return;
    }
    if (!res.ok) throw new Error('Failed to load settings');
    const data = await res.json();
    const s = data.settings || {};
    if (inboxesInput) inboxesInput.value = s.notification_inboxes || '';
    if (retentionInput) retentionInput.value = String(s.retention_months || 24);
    if (turnstileInput) turnstileInput.checked = s.turnstile_enabled === 'true';
    if (privacyInput) privacyInput.value = s.privacy_contact_block || '';
  } catch (err) {
    showStatus(err.message, true);
  }

  form?.addEventListener('submit', saveSettings);
}

function showStatus(msg, isError = false) {
  if (!statusEl) return;
  statusEl.textContent = msg;
  statusEl.classList.remove('is-hidden');
  statusEl.classList.toggle('admin-field-error', isError);
}

async function saveSettings(e) {
  e.preventDefault();
  if (saveBtn) saveBtn.disabled = true;
  try {
    const res = await fetch('/api/admin/settings', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'x-csrf-token': csrfToken
      },
      body: JSON.stringify({
        notification_inboxes: inboxesInput?.value || '',
        retention_months: Number(retentionInput?.value || 24),
        turnstile_enabled: Boolean(turnstileInput?.checked),
        privacy_contact_block: privacyInput?.value || ''
      })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Failed to save settings');
    }
    showStatus('Settings saved successfully.', false);
  } catch (err) {
    showStatus(err.message, true);
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
}

init();

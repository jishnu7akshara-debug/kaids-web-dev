import { requireAdminAuth, wireLogout } from './common.js';

let csrfToken = '';

const form = document.getElementById('settings-form');
const inboxesInput = document.getElementById('set-inboxes');
const retentionInput = document.getElementById('set-retention');
const turnstileInput = document.getElementById('set-turnstile');
const privacyInput = document.getElementById('set-privacy-contact');
const statusEl = document.getElementById('settings-status');
const saveBtn = document.getElementById('btn-save-settings');

const pwdForm = document.getElementById('password-form');
const pwdCurrent = document.getElementById('pwd-current');
const pwdNew = document.getElementById('pwd-new');
const pwdConfirm = document.getElementById('pwd-confirm');
const pwdStatus = document.getElementById('password-status');
const pwdBtn = document.getElementById('btn-change-password');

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
  pwdForm?.addEventListener('submit', changePassword);
}

function showPasswordStatus(msg, isError = false) {
  if (!pwdStatus) return;
  pwdStatus.textContent = msg;
  pwdStatus.classList.remove('is-hidden');
  pwdStatus.classList.toggle('admin-field-error', isError);
}

async function changePassword(e) {
  e.preventDefault();
  const currentPassword = pwdCurrent?.value || '';
  const newPassword = pwdNew?.value || '';
  const confirmPassword = pwdConfirm?.value || '';

  if (newPassword.length < 8) {
    showPasswordStatus('New password must be at least 8 characters.', true);
    return;
  }
  if (newPassword !== confirmPassword) {
    showPasswordStatus('New password and confirmation do not match.', true);
    return;
  }

  if (pwdBtn) pwdBtn.disabled = true;
  try {
    const res = await fetch('/api/auth', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-csrf-token': csrfToken
      },
      body: JSON.stringify({
        action: 'change_password',
        currentPassword,
        newPassword
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Failed to update password');
    }
    if (pwdCurrent) pwdCurrent.value = '';
    if (pwdNew) pwdNew.value = '';
    if (pwdConfirm) pwdConfirm.value = '';
    showPasswordStatus('Admin password updated successfully.', false);
  } catch (err) {
    showPasswordStatus(err.message, true);
  } finally {
    if (pwdBtn) pwdBtn.disabled = false;
  }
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

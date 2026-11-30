export function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function formatDate(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

export async function requireAdminAuth() {
  const res = await fetch('/api/auth');
  if (!res.ok) {
    window.location.href = '/admin/login.html';
    return null;
  }
  const data = await res.json();
  if (!data.authenticated) {
    window.location.href = '/admin/login.html';
    return null;
  }
  return data;
}

export function wireLogout(buttonId = 'logout-btn') {
  document.getElementById(buttonId)?.addEventListener('click', async () => {
    try {
      await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'logout' })
      });
    } finally {
      window.location.href = '/admin/login.html';
    }
  });
}

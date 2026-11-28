/**
 * my.contacts.js — Lịch sử liên hệ của người dùng (/me/contacts)
 */
(function () {
  'use strict';

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    const div = document.createElement('div');
    div.textContent = String(str);
    return div.innerHTML;
  }

  function formatDate(dateStr) {
    if (!dateStr) return '—';
    try {
      const d = new Date(dateStr);
      if (isNaN(d.getTime())) return dateStr;
      const pad = (n) => String(n).padStart(2, '0');
      return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    } catch (_e) {
      return dateStr;
    }
  }

  document.addEventListener('DOMContentLoaded', async () => {
    const loadingEl = document.getElementById('myContactsLoading');
    const emptyEl = document.getElementById('myContactsEmpty');
    const listEl = document.getElementById('myContactsList');

    try {
      const res = await fetch('/api/me/contacts?limit=30', {
        headers: { Accept: 'application/json' },
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message || 'Không thể tải danh sách liên hệ');

      const items = json.data || [];
      if (items.length === 0) {
        if (emptyEl) emptyEl.classList.remove('d-none');
        return;
      }

      if (listEl) {
        listEl.classList.remove('d-none');
        listEl.innerHTML = items
          .map((c) => {
            let badge = '<span class="badge bg-danger-subtle text-danger">Mới gửi</span>';
            if (c.status === 'read') badge = '<span class="badge bg-secondary-subtle text-secondary">Đã xem</span>';
            if (c.status === 'replied') badge = '<span class="badge bg-success-subtle text-success">Đã phản hồi</span>';

            return `
              <div class="card border-0 shadow-sm rounded-4">
                <div class="card-body p-4">
                  <div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2">
                    <h6 class="fw-bold mb-0 text-dark">${escapeHtml(c.subject)}</h6>
                    <div class="d-flex align-items-center gap-2">
                      ${badge}
                      <small class="text-muted">${formatDate(c.createDate)}</small>
                    </div>
                  </div>
                  <p class="text-secondary small mb-0" style="white-space: pre-line;">${escapeHtml(c.message)}</p>
                </div>
              </div>
            `;
          })
          .join('');
      }
    } catch (err) {
      if (window.showToast) window.showToast('error', err.message);
      if (emptyEl) emptyEl.classList.remove('d-none');
    } finally {
      if (loadingEl) loadingEl.classList.add('d-none');
    }
  });
})();

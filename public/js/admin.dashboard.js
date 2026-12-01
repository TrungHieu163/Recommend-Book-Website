/**
 * admin.dashboard.js — Quản lý trang Dashboard admin
 */
(function () {
  'use strict';

  function formatNumber(n) {
    if (n === null || n === undefined) return '—';
    return Number(n).toLocaleString('vi-VN');
  }

  function formatTime(date) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())} ${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()}`;
  }

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    const div = document.createElement('div');
    div.textContent = String(str);
    return div.innerHTML;
  }

  function renderTopFavorited(items) {
    const el = document.getElementById('topFavoritedList');
    if (!el) return;
    if (!items || items.length === 0) {
      el.innerHTML = '<div class="text-muted py-3">Chưa có lượt yêu thích nào.</div>';
      return;
    }

    const rankColors = ['bg-warning text-dark', 'bg-secondary text-white', 'bg-danger-subtle text-danger'];
    el.innerHTML = `<ul class="list-group list-group-flush">${items
      .map((b, idx) => {
        const rankClass = rankColors[idx] || 'bg-light text-secondary border';
        return `
          <li class="list-group-item d-flex justify-content-between align-items-center px-0 py-2">
            <div class="d-flex align-items-center gap-3 text-truncate me-2">
              <span class="badge rounded-circle d-inline-flex align-items-center justify-content-center fw-bold ${rankClass}" style="width: 28px; height: 28px; min-width: 28px;">
                ${idx + 1}
              </span>
              <div class="text-truncate">
                <a href="/books/${b.id}" class="fw-semibold text-decoration-none text-dark d-block text-truncate">${escapeHtml(b.productName)}</a>
                <span class="text-muted" style="font-size: 0.78rem;">${escapeHtml(b.author || 'Chưa rõ tác giả')} &bull; ${escapeHtml(b.productType || 'Sách')}</span>
              </div>
            </div>
            <span class="badge bg-danger-subtle text-danger rounded-pill px-2 py-1">
              <i class="bi bi-heart-fill me-1"></i>${formatNumber(b.favoriteCount)}
            </span>
          </li>
        `;
      })
      .join('')}</ul>`;
  }

  function renderGenreDistribution(items) {
    const el = document.getElementById('genreDistributionList');
    if (!el) return;
    if (!items || items.length === 0) {
      el.innerHTML = '<div class="text-muted">Chưa có dữ liệu thể loại.</div>';
      return;
    }
    const max = Math.max(...items.map((i) => i.count), 1);
    el.innerHTML = items
      .map((item) => {
        const pct = Math.round((item.count / max) * 100);
        return `
          <div class="mb-2">
            <div class="d-flex justify-content-between mb-1">
              <span class="fw-semibold text-dark text-truncate" style="max-width: 75%;">${escapeHtml(item.productType)}</span>
              <span class="text-muted">${formatNumber(item.count)}</span>
            </div>
            <div class="progress" style="height: 6px;">
              <div class="progress-bar bg-primary" style="width: ${pct}%"></div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  function renderTopReviewed(items) {
    const el = document.getElementById('topReviewedList');
    if (!el) return;
    if (!items || items.length === 0) {
      el.innerHTML = '<div class="text-muted">Chưa có đánh giá bình luận nào.</div>';
      return;
    }
    el.innerHTML = `<ul class="list-group list-group-flush">${items
      .map(
        (b) => `
        <li class="list-group-item d-flex justify-content-between align-items-center px-0">
          <div class="text-truncate me-2">
            <a href="/books/${b.id}" class="fw-semibold text-decoration-none text-dark">${escapeHtml(b.productName)}</a>
            <div class="text-muted" style="font-size: 0.78rem;">${escapeHtml(b.author || '—')}</div>
          </div>
          <span class="badge bg-warning-subtle text-dark rounded-pill"><i class="bi bi-star-fill text-warning me-1"></i>${b.avgRating} (${formatNumber(b.reviewCount)})</span>
        </li>
      `,
      )
      .join('')}</ul>`;
  }

  function renderRecentUsers(items) {
    const el = document.getElementById('recentUsersList');
    if (!el) return;
    if (!items || items.length === 0) {
      el.innerHTML = '<div class="text-muted">Chưa có người dùng nào.</div>';
      return;
    }
    el.innerHTML = `<ul class="list-group list-group-flush">${items
      .map(
        (u) => `
        <li class="list-group-item d-flex justify-content-between align-items-center px-0">
          <div class="text-truncate me-2">
            <div class="fw-semibold text-dark text-truncate">${escapeHtml(u.fullName)}</div>
            <div class="text-muted text-truncate" style="font-size: 0.78rem;">${escapeHtml(u.email)}</div>
          </div>
          <span class="badge ${u.role === 'admin' ? 'bg-warning text-dark' : 'bg-secondary-subtle text-secondary'}">${u.role === 'admin' ? 'Quản trị' : 'Thành viên'}</span>
        </li>
      `,
      )
      .join('')}</ul>`;
  }

  async function loadStats() {
    try {
      const res = await fetch('/api/admin/stats', {
        headers: { Accept: 'application/json' },
      });

      if (!res.ok) throw new Error('Không thể tải thống kê');

      const json = await res.json();
      const s = json.data || {};

      // Thẻ tổng quan
      document.getElementById('statTotalBooks').textContent = formatNumber(s.totalBooks);
      document.getElementById('statGenreCount').textContent = formatNumber(s.genreCount);
      document.getElementById('statTotalUsers').textContent = formatNumber(s.totalUsers);
      document.getElementById('statAdminCount').textContent = formatNumber(s.adminCount);
      document.getElementById('statLockedUsers').textContent = formatNumber(s.lockedUsers);
      document.getElementById('statNewContacts').textContent = formatNumber(s.newContacts);
      document.getElementById('statRepliedContacts').textContent = formatNumber(s.repliedContacts);

      // BXH & Hàng 3
      renderTopFavorited(s.topFavoritedBooks || []);
      renderGenreDistribution(s.booksByGenre || []);
      renderTopReviewed(s.topReviewedBooks || []);
      renderRecentUsers(s.recentUsers || []);

      document.getElementById('dashboardUpdateTime').textContent = formatTime(new Date());
    } catch (err) {
      console.error('Dashboard stats error:', err);
      const ids = ['statTotalBooks', 'statTotalUsers', 'statNewContacts'];
      ids.forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.innerHTML = '<span class="text-danger">—</span>';
      });
      const favEl = document.getElementById('topFavoritedList');
      if (favEl) favEl.innerHTML = '<div class="text-danger small">Không thể tải bảng xếp hạng.</div>';
    }
  }

  document.addEventListener('DOMContentLoaded', loadStats);
})();

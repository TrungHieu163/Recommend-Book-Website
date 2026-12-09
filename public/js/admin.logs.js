/**
 * admin.logs.js — Giao diện xem & lọc Nhật ký truy cập (Access Log) cho Admin
 */
(function () {
  'use strict';

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    const div = document.createElement('div');
    div.textContent = String(str);
    return div.innerHTML;
  }

  function getCsrfToken() {
    const meta = document.querySelector('meta[name="csrf-token"]');
    return meta ? meta.getAttribute('content') : '';
  }

  function methodBadgeClass(method) {
    switch (String(method || '').toUpperCase()) {
      case 'GET':
        return 'bg-primary-subtle text-primary border border-primary-subtle';
      case 'POST':
        return 'bg-success-subtle text-success border border-success-subtle';
      case 'PUT':
      case 'PATCH':
        return 'bg-warning-subtle text-dark border border-warning-subtle';
      case 'DELETE':
        return 'bg-danger-subtle text-danger border border-danger-subtle';
      default:
        return 'bg-light text-secondary border';
    }
  }

  function statusBadgeClass(status) {
    const code = Number(status) || 0;
    if (code >= 500) return 'bg-danger text-white';
    if (code >= 400) return 'bg-warning text-dark';
    if (code >= 300) return 'bg-info-subtle text-dark border';
    return 'bg-success-subtle text-success border border-success-subtle';
  }

  function formatTime(isoStr) {
    try {
      return new Date(isoStr).toLocaleString('vi-VN', { hour12: false });
    } catch (_e) {
      return isoStr || '—';
    }
  }

  class AdminLogsController {
    constructor() {
      this.tbody = document.getElementById('accessLogsTableBody');
      if (!this.tbody) return;

      this.searchInput = document.getElementById('logSearchInput');
      this.methodFilter = document.getElementById('logMethodFilter');
      this.statusFilter = document.getElementById('logStatusFilter');
      this.filterCount = document.getElementById('logFilterCount');
      this.paginationNav = document.getElementById('logsPaginationNav');
      this.topPathsEl = document.getElementById('logTopPaths');
      this.btnRefresh = document.getElementById('btnRefreshLogs');
      this.btnClear = document.getElementById('btnClearLogs');
      this.autoRefreshSwitch = document.getElementById('autoRefreshLogsSwitch');

      this.statTotal = document.getElementById('logStatTotal');
      this.statBuckets = document.getElementById('logStatBuckets');
      this.statErrors = document.getElementById('logStatErrors');
      this.statErrorBuckets = document.getElementById('logStatErrorBuckets');
      this.statAvgMs = document.getElementById('logStatAvgMs');
      this.statIps = document.getElementById('logStatIps');

      this.page = 1;
      this.timer = null;
      this.searchDebounce = null;

      this.bindEvents();
      this.loadLogs();
    }

    bindEvents() {
      if (this.searchInput) {
        this.searchInput.addEventListener('input', () => {
          clearTimeout(this.searchDebounce);
          this.searchDebounce = setTimeout(() => {
            this.page = 1;
            this.loadLogs();
          }, 250);
        });
      }

      [this.methodFilter, this.statusFilter].forEach((el) => {
        if (el) {
          el.addEventListener('change', () => {
            this.page = 1;
            this.loadLogs();
          });
        }
      });

      if (this.btnRefresh) {
        this.btnRefresh.addEventListener('click', () => this.loadLogs());
      }

      if (this.btnClear) {
        this.btnClear.addEventListener('click', () => this.clearLogs());
      }

      if (this.autoRefreshSwitch) {
        this.autoRefreshSwitch.addEventListener('change', () => {
          if (this.autoRefreshSwitch.checked) {
            this.timer = setInterval(() => this.loadLogs(), 5000);
          } else if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
          }
        });
      }
    }

    async loadLogs() {
      const qs = new URLSearchParams();
      if (this.searchInput && this.searchInput.value.trim()) qs.set('q', this.searchInput.value.trim());
      if (this.methodFilter && this.methodFilter.value) qs.set('method', this.methodFilter.value);
      if (this.statusFilter && this.statusFilter.value) qs.set('statusGroup', this.statusFilter.value);
      qs.set('page', String(this.page));
      qs.set('limit', '30');

      try {
        const res = await fetch(`/api/admin/logs?${qs.toString()}`, {
          headers: { Accept: 'application/json' },
        });
        if (!res.ok) throw new Error('Không thể tải nhật ký truy cập');
        const payload = await res.json();

        this.renderSummary(payload.summary || {});
        this.renderTable(payload.data || []);
        this.renderPagination(payload.pagination || { page: 1, totalPages: 1, total: 0 });
      } catch (err) {
        this.tbody.innerHTML = `<tr><td colspan="8" class="text-center py-4 text-danger">${escapeHtml(err.message)}</td></tr>`;
      }
    }

    renderSummary(summary) {
      const buckets = summary.statusBuckets || {};
      if (this.statTotal) this.statTotal.textContent = String(summary.totalRequests ?? 0);
      if (this.statBuckets) this.statBuckets.textContent = `2xx: ${buckets['2xx'] || 0} • 3xx: ${buckets['3xx'] || 0}`;
      if (this.statErrors) this.statErrors.textContent = String(summary.errorCount ?? 0);
      if (this.statErrorBuckets) this.statErrorBuckets.textContent = `4xx: ${buckets['4xx'] || 0} • 5xx: ${buckets['5xx'] || 0}`;
      if (this.statAvgMs) this.statAvgMs.textContent = `${summary.avgDurationMs ?? 0} ms`;
      if (this.statIps) this.statIps.textContent = String(summary.uniqueIps ?? 0);

      if (this.topPathsEl) {
        const topPaths = Array.isArray(summary.topPaths) ? summary.topPaths : [];
        if (topPaths.length === 0) {
          this.topPathsEl.innerHTML = '<div class="text-muted">Chưa có dữ liệu truy cập.</div>';
          return;
        }
        const maxCount = Math.max(1, topPaths[0].count || 1);
        this.topPathsEl.innerHTML = topPaths
          .map((item) => {
            const pct = Math.max(6, Math.round((item.count / maxCount) * 100));
            return `
              <div class="d-flex align-items-center gap-3">
                <code class="text-dark text-truncate" style="min-width: 180px; max-width: 280px;">${escapeHtml(item.path)}</code>
                <div class="progress flex-grow-1" style="height: 8px; background: var(--bw-surface-warm);">
                  <div class="progress-bar bg-primary" style="width: ${pct}%;"></div>
                </div>
                <span class="fw-semibold text-dark text-end" style="min-width: 48px;">${item.count}</span>
              </div>
            `;
          })
          .join('');
      }
    }

    renderTable(rows) {
      if (!rows || rows.length === 0) {
        this.tbody.innerHTML = '<tr><td colspan="8" class="text-center py-4 text-muted">Không có bản ghi log nào khớp bộ lọc.</td></tr>';
        return;
      }

      this.tbody.innerHTML = rows
        .map(
          (row) => `
          <tr>
            <td class="font-monospace text-muted" style="font-size: 0.78rem;">${escapeHtml(formatTime(row.timestamp))}</td>
            <td><span class="badge font-monospace ${methodBadgeClass(row.method)}">${escapeHtml(row.method)}</span></td>
            <td class="font-monospace text-dark text-break" style="font-size: 0.82rem;">${escapeHtml(row.path)}</td>
            <td><span class="badge font-monospace ${statusBadgeClass(row.status)}">${escapeHtml(row.status)}</span></td>
            <td class="font-monospace text-muted">${escapeHtml(row.durationMs)} ms</td>
            <td class="font-monospace text-muted">${escapeHtml(row.ip)}</td>
            <td class="text-truncate" style="max-width: 160px;" title="${escapeHtml(row.user)}">${escapeHtml(row.user)}</td>
            <td class="text-muted">${escapeHtml(row.agent || '—')}</td>
          </tr>
        `,
        )
        .join('');
    }

    renderPagination(pagination) {
      if (this.filterCount) {
        this.filterCount.textContent = `${pagination.total || 0} bản ghi`;
      }
      if (!this.paginationNav) return;

      const { page, totalPages } = pagination;
      if (totalPages <= 1) {
        this.paginationNav.innerHTML = '';
        return;
      }

      let html = `
        <li class="page-item ${page <= 1 ? 'disabled' : ''}">
          <button class="page-link" data-page="${page - 1}">&laquo; Trước</button>
        </li>
        <li class="page-item disabled"><span class="page-link">Trang ${page} / ${totalPages}</span></li>
        <li class="page-item ${page >= totalPages ? 'disabled' : ''}">
          <button class="page-link" data-page="${page + 1}">Sau &raquo;</button>
        </li>
      `;
      this.paginationNav.innerHTML = html;

      this.paginationNav.querySelectorAll('button[data-page]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const target = parseInt(btn.getAttribute('data-page'), 10);
          if (target >= 1 && target <= totalPages) {
            this.page = target;
            this.loadLogs();
          }
        });
      });
    }

    async clearLogs() {
      if (!window.confirm('Bạn có chắc chắn muốn xóa toàn bộ nhật ký truy cập?')) return;
      try {
        const res = await fetch('/api/admin/logs', {
          method: 'DELETE',
          headers: {
            'X-CSRF-Token': getCsrfToken(),
            Accept: 'application/json',
          },
        });
        if (!res.ok) throw new Error('Không thể xóa nhật ký');
        this.page = 1;
        this.loadLogs();
      } catch (err) {
        window.alert(err.message || 'Lỗi khi xóa log');
      }
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    new AdminLogsController();
  });
})();

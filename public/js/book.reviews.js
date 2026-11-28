/**
 * book.reviews.js — Đánh giá & Bình luận công khai trên trang chi tiết sách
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

  function getCsrfToken() {
    const metaTag = document.querySelector('meta[name="csrf-token"]');
    if (metaTag) return metaTag.getAttribute('content');
    const inputTag = document.querySelector('input[name="_csrf"]');
    if (inputTag) return inputTag.value;
    return '';
  }

  function renderStars(rating) {
    let html = '';
    for (let i = 1; i <= 5; i++) {
      html += `<i class="bi bi-star${i <= rating ? '-fill text-warning' : ' text-secondary'} me-1"></i>`;
    }
    return html;
  }

  document.addEventListener('DOMContentLoaded', () => {
    const section = document.getElementById('bookReviewsSection');
    if (!section) return;

    const bookId = section.getAttribute('data-book-id');
    const currentUserId = Number(section.getAttribute('data-user-id') || 0);
    const currentUserRole = section.getAttribute('data-user-role') || '';

    const summaryEl = document.getElementById('reviewsSummaryBadge');
    const listEl = document.getElementById('reviewsList');
    const form = document.getElementById('reviewForm');
    const ratingInput = document.getElementById('reviewRatingInput');
    const starBtns = document.querySelectorAll('.review-star-btn');

    function updateStarPicker(val) {
      if (ratingInput) ratingInput.value = String(val);
      starBtns.forEach((btn) => {
        const starVal = Number(btn.getAttribute('data-value'));
        const icon = btn.querySelector('i');
        if (!icon) return;
        if (starVal <= val) {
          icon.classList.remove('bi-star', 'text-secondary');
          icon.classList.add('bi-star-fill', 'text-warning');
        } else {
          icon.classList.remove('bi-star-fill', 'text-warning');
          icon.classList.add('bi-star', 'text-secondary');
        }
      });
    }

    starBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        updateStarPicker(Number(btn.getAttribute('data-value')));
      });
    });

    async function loadReviews() {
      try {
        const res = await fetch(`/api/books/${bookId}/reviews?limit=20`, {
          headers: { Accept: 'application/json' },
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error?.message || 'Lỗi tải bình luận');

        const summary = json.summary || { averageRating: 0, totalReviews: 0 };
        if (summaryEl) {
          summaryEl.innerHTML =
            summary.totalReviews > 0
              ? `<i class="bi bi-star-fill text-warning me-1"></i><strong>${summary.averageRating}/5</strong> (${summary.totalReviews} đánh giá)`
              : 'Chưa có đánh giá';
        }

        const reviews = json.data || [];
        if (reviews.length === 0) {
          listEl.innerHTML = '<div class="text-muted small py-3">Chưa có bình luận nào. Hãy là người đầu tiên nhận xét cuốn sách này!</div>';
          return;
        }

        listEl.innerHTML = reviews
          .map((r) => {
            const authorName = r.user?.fullName || 'Độc giả';
            const canDelete = currentUserId && (r.userId === currentUserId || currentUserRole === 'admin');
            return `
              <div class="border-bottom py-3">
                <div class="d-flex justify-content-between align-items-start mb-1">
                  <div>
                    <span class="fw-semibold text-dark">${escapeHtml(authorName)}</span>
                    <span class="ms-2 small">${renderStars(r.rating)}</span>
                  </div>
                  <div class="d-flex align-items-center gap-2">
                    <small class="text-muted">${formatDate(r.createDate)}</small>
                    ${
                      canDelete
                        ? `<button type="button" class="btn btn-link btn-sm text-danger p-0 btn-delete-review" data-review-id="${r.id}" title="Xóa bình luận"><i class="bi bi-trash"></i></button>`
                        : ''
                    }
                  </div>
                </div>
                ${r.comment ? `<p class="mb-0 text-secondary small" style="white-space: pre-line;">${escapeHtml(r.comment)}</p>` : ''}
              </div>
            `;
          })
          .join('');

        listEl.querySelectorAll('.btn-delete-review').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const reviewId = btn.getAttribute('data-review-id');
            if (!window.confirm('Bạn muốn xóa bình luận này?')) return;
            try {
              const resDel = await fetch(`/api/books/${bookId}/reviews/${reviewId}`, {
                method: 'DELETE',
                headers: {
                  'X-CSRF-Token': getCsrfToken(),
                  Accept: 'application/json',
                },
              });
              const jsonDel = await resDel.json();
              if (!resDel.ok) throw new Error(jsonDel.error?.message || 'Không thể xóa bình luận');
              if (window.showToast) window.showToast('success', 'Đã xóa bình luận');
              loadReviews();
            } catch (err) {
              if (window.showToast) window.showToast('error', err.message);
            }
          });
        });
      } catch (_err) {
        if (listEl) listEl.innerHTML = '<div class="text-muted small">Không thể tải bình luận lúc này.</div>';
      }
    }

    if (form) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const rating = Number(ratingInput?.value || 5);
        const comment = document.getElementById('reviewCommentInput')?.value.trim() || '';

        try {
          const res = await fetch(`/api/books/${bookId}/reviews`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-CSRF-Token': getCsrfToken(),
              Accept: 'application/json',
            },
            body: JSON.stringify({ rating, comment }),
          });
          const json = await res.json();
          if (!res.ok) throw new Error(json.error?.message || 'Không thể gửi đánh giá');

          if (window.showToast) window.showToast('success', json.message || 'Đã gửi đánh giá!');
          const commentEl = document.getElementById('reviewCommentInput');
          if (commentEl) commentEl.value = '';
          loadReviews();
        } catch (err) {
          if (window.showToast) window.showToast('error', err.message);
        }
      });
    }

    loadReviews();
  });
})();

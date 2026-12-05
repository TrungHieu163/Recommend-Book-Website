'use strict';

/**
 * SearchService — Điều phối tìm kiếm (B sở hữu)
 *
 * Hợp đồng: search({ q, productType, page, limit }), indexBook(book),
 * removeBook(id), reindexAll().
 *
 * Chọn provider theo SEARCH_PROVIDER: 'meili' hoặc 'db' (mặc định).
 * Meilisearch lỗi → tự rơi về DB (Phase 6).
 */

const env = require('../../config/env');

// Luôn có provider DB sẵn sàng
const dbProvider = require('./db.provider');

// Provider hiện tại (có circuit-breaker tự khôi phục Meilisearch sau cooldown)
let activeProvider = dbProvider;
let meiliProvider = null;
let meiliDisabledUntil = 0;
const MEILI_COOLDOWN_MS = parseInt(process.env.MEILI_COOLDOWN_MS || '30000', 10);

/**
 * Khởi tạo hoặc tự khôi phục Meilisearch provider sau thời gian cooldown
 */
function initMeiliIfNeeded() {
  if (env.search.provider !== 'meili') {
    activeProvider = dbProvider;
    return;
  }

  if (Date.now() < meiliDisabledUntil) {
    activeProvider = dbProvider;
    return;
  }

  if (!meiliProvider) {
    try {
      meiliProvider = require('./meili.provider');
    } catch (err) {
      console.warn('[SearchService] Không thể nạp meili.provider, dùng DB fallback:', err.message);
      meiliDisabledUntil = Date.now() + MEILI_COOLDOWN_MS;
      activeProvider = dbProvider;
      return;
    }
  }

  activeProvider = meiliProvider;
}

/**
 * Tìm kiếm sách — ủy quyền cho provider đang hoạt động
 * @param {object} params
 * @param {string}  [params.q]
 * @param {string}  [params.productType]
 * @param {number}  [params.page=1]
 * @param {number}  [params.limit=15]
 */
async function search(params = {}) {
  initMeiliIfNeeded();

  try {
    return await activeProvider.search(params);
  } catch (err) {
    // Nếu Meilisearch lỗi, tạm chuyển sang DB trong thời gian cooldown rồi tự thử lại
    if (activeProvider !== dbProvider) {
      console.warn('[SearchService] Meilisearch lỗi, chuyển sang DB fallback:', err.message);
      meiliDisabledUntil = Date.now() + MEILI_COOLDOWN_MS;
      activeProvider = dbProvider;
      return await dbProvider.search(params);
    }
    throw err;
  }
}

/**
 * Đánh chỉ mục 1 sách (khi thêm/sửa/sao chép)
 * @param {object} book
 */
async function indexBook(book) {
  initMeiliIfNeeded();
  if (activeProvider.indexBook) {
    try {
      await activeProvider.indexBook(book);
    } catch (err) {
      console.warn('[SearchService] indexBook lỗi:', err.message);
    }
  }
}

/**
 * Xóa 1 sách khỏi chỉ mục
 * @param {number|string} id
 */
async function removeBook(id) {
  initMeiliIfNeeded();
  if (activeProvider.removeBook) {
    try {
      await activeProvider.removeBook(id);
    } catch (err) {
      console.warn('[SearchService] removeBook lỗi:', err.message);
    }
  }
}

/**
 * Đánh lại toàn bộ chỉ mục
 */
async function reindexAll() {
  initMeiliIfNeeded();
  if (activeProvider.reindexAll) {
    try {
      await activeProvider.reindexAll();
    } catch (err) {
      console.warn('[SearchService] reindexAll lỗi:', err.message);
    }
  }
}

module.exports = {
  search,
  indexBook,
  removeBook,
  reindexAll,
};

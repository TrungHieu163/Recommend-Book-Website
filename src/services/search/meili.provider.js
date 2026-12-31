'use strict';

/**
 * meili.provider.js — Tìm kiếm với Meilisearch (B sở hữu, AI-2)
 * Sử dụng native fetch, cấu hình searchableAttributes và filterableAttributes
 */

const env = require('../../config/env');
const models = require('../../models');

const INDEX_NAME = 'books';
const MEILI_TIMEOUT_MS = parseInt(process.env.MEILI_TIMEOUT_MS || '5000', 10);

async function fetchWithTimeout(url, options = {}, timeoutMs = MEILI_TIMEOUT_MS) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new Error(`Meilisearch quá thời gian chờ (${timeoutMs}ms)`);
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

function getMeiliHeaders() {
  const headers = { 'Content-Type': 'application/json' };
  if (env.search.meiliMasterKey) {
    headers['Authorization'] = `Bearer ${env.search.meiliMasterKey}`;
  }
  return headers;
}

/**
 * Đảm bảo index books tồn tại với primaryKey = "id" (tránh lỗi multiple_candidates giữa "id" và "productId")
 */
async function ensureIndexPrimaryKey() {
  try {
    await fetchWithTimeout(`${env.search.meiliHost}/indexes`, {
      method: 'POST',
      headers: getMeiliHeaders(),
      body: JSON.stringify({ uid: INDEX_NAME, primaryKey: 'id' }),
    });
    await fetchWithTimeout(`${env.search.meiliHost}/indexes/${INDEX_NAME}`, {
      method: 'PATCH',
      headers: getMeiliHeaders(),
      body: JSON.stringify({ primaryKey: 'id' }),
    });
  } catch (_err) {
    // Bỏ qua nếu index đã có primaryKey
  }
}

/**
 * Cấu hình settings cho index books (searchableAttributes, filterableAttributes)
 */
async function configureSettings() {
  try {
    await ensureIndexPrimaryKey();
    const res = await fetchWithTimeout(`${env.search.meiliHost}/indexes/${INDEX_NAME}/settings`, {
      method: 'PATCH',
      headers: getMeiliHeaders(),
      body: JSON.stringify({
        searchableAttributes: [
          'productName',
          'author',
          'productId',
          'isbn',
          'publisher',
          'tags',
          'productType',
          'description',
        ],
        filterableAttributes: ['productType', 'tags', 'publishYear', 'author'],
        sortableAttributes: ['createDate', 'publishYear', 'productName'],
      }),
    });
    if (!res.ok) {
      const txt = await res.text();
      console.warn('[MeiliProvider] Cấu hình settings thất bại:', txt);
    }
  } catch (err) {
    console.warn('[MeiliProvider] Không thể kết nối Meilisearch để cấu hình:', err.message);
  }
}

/**
 * Chuyển model Book thành Meilisearch document
 */
function bookToDoc(book) {
  const plain = book.toJSON ? book.toJSON() : book;
  return {
    id: plain.id,
    productId: plain.productId,
    productName: plain.productName,
    productType: plain.productType,
    author: plain.author || '',
    publisher: plain.publisher || '',
    publishYear: plain.publishYear || null,
    isbn: plain.isbn || '',
    tags: Array.isArray(plain.tags) ? plain.tags : [],
    description: plain.description || '',
    pathImage: plain.pathImage || '/images/no-cover.png',
    createDate: plain.createDate,
    updateDate: plain.updateDate,
  };
}

/**
 * Tìm kiếm sách qua Meilisearch
 */
async function search({ q = '', productType, page = 1, limit = 15 } = {}) {
  const offset = (page - 1) * limit;
  const filter = [];

  if (productType && typeof productType === 'string' && productType.trim()) {
    const safeType = productType.trim().normalize('NFC').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    filter.push(`productType = "${safeType}"`);
  }

  const payload = {
    q: String(q || '').normalize('NFC').trim(),
    limit,
    offset,
  };

  if (filter.length > 0) {
    payload.filter = filter;
  }

  const res = await fetchWithTimeout(`${env.search.meiliHost}/indexes/${INDEX_NAME}/search`, {
    method: 'POST',
    headers: getMeiliHeaders(),
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    throw new Error(`Meilisearch trả lỗi HTTP ${res.status}: ${await res.text()}`);
  }

  const result = await res.json();
  const total = result.estimatedTotalHits || result.totalHits || 0;
  const totalPages = Math.ceil(total / limit) || 0;

  return {
    data: result.hits || [],
    pagination: {
      page,
      limit,
      total,
      totalPages,
    },
  };
}

/**
 * Thêm hoặc cập nhật 1 sách trong Meilisearch
 */
async function indexBook(book) {
  const doc = bookToDoc(book);
  const res = await fetchWithTimeout(
    `${env.search.meiliHost}/indexes/${INDEX_NAME}/documents?primaryKey=id`,
    {
      method: 'POST',
      headers: getMeiliHeaders(),
      body: JSON.stringify([doc]),
    },
  );

  if (!res.ok) {
    throw new Error(`Lỗi cập nhật index Meilisearch: ${await res.text()}`);
  }
}

/**
 * Xóa 1 sách khỏi Meilisearch
 */
async function removeBook(id) {
  const res = await fetchWithTimeout(`${env.search.meiliHost}/indexes/${INDEX_NAME}/documents/${id}`, {
    method: 'DELETE',
    headers: getMeiliHeaders(),
  });

  if (!res.ok) {
    throw new Error(`Lỗi xóa index Meilisearch: ${await res.text()}`);
  }
}

/**
 * Đánh lại toàn bộ chỉ mục sách vào Meilisearch
 */
async function reindexAll() {
  await configureSettings();

  const books = await models.Book.findAll({
    order: [['id', 'ASC']],
  });

  const docs = books.map(bookToDoc);
  if (docs.length === 0) return 0;

  const res = await fetchWithTimeout(
    `${env.search.meiliHost}/indexes/${INDEX_NAME}/documents?primaryKey=id`,
    {
      method: 'POST',
      headers: getMeiliHeaders(),
      body: JSON.stringify(docs),
    },
    Math.max(MEILI_TIMEOUT_MS, 15000),
  );

  if (!res.ok) {
    throw new Error(`Lỗi nạp danh sách vào Meilisearch: ${await res.text()}`);
  }

  // Chờ task bất đồng bộ của Meilisearch hoàn tất để phát hiện ngay nếu có lỗi index
  const taskInfo = await res.json().catch(() => null);
  const taskUid = taskInfo && taskInfo.taskUid;
  if (taskUid !== undefined && taskUid !== null) {
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 250));
      const tRes = await fetchWithTimeout(`${env.search.meiliHost}/tasks/${taskUid}`, {
        headers: getMeiliHeaders(),
      });
      if (!tRes.ok) break;
      const tData = await tRes.json();
      if (tData.status === 'succeeded') break;
      if (tData.status === 'failed') {
        throw new Error(
          `Meilisearch index thất bại: ${tData.error?.message || tData.error?.code || 'Lỗi không xác định'}`,
        );
      }
    }
  }

  return docs.length;
}

module.exports = {
  search,
  indexBook,
  removeBook,
  reindexAll,
  configureSettings,
};

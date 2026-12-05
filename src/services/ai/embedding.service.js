'use strict';

/**
 * embedding.service.js — Dịch vụ quản lý vector embedding sách (B sở hữu, AI-4)
 * Quản lý tính toán hash, lưu trữ DB và chỉ mục trong bộ nhớ (In-memory Index)
 */

const crypto = require('crypto');
const models = require('../../models');
const env = require('../../config/env');

// Thư viện LLM Client (do C phụ trách; nếu chưa có thì dùng mock)
let llmClient;
try {
  llmClient = require('./llm.client');
} catch (_e) {
  llmClient = {
    embedText: async () => null,
  };
}

/**
 * Chỉ mục vector trong RAM: Map<bookId, Float32Array> (vector chuẩn hóa L2 norm = 1)
 */
const vectorIndex = new Map();

/**
 * Tạo văn bản phục vụ embedding theo quy định tài liệu 06 mục 2
 * "{productName}. Tác giả: {author}. Thể loại: {productType}. Chủ đề: {tags}. {description}"
 */
function buildEmbeddingText(book) {
  const tagsStr = Array.isArray(book.tags) ? book.tags.join(', ') : '';
  const text = `${book.productName || ''}. Tác giả: ${book.author || 'Chưa rõ'}. Thể loại: ${book.productType || ''}. Chủ đề: ${tagsStr}. ${book.description || ''}`;
  return text.slice(0, 2000).trim();
}

/**
 * Tính SHA-256 hash của chuỗi văn bản
 */
function computeTextHash(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * Kiểm tra vector hợp lệ (mảng không rỗng, mọi phần tử đều là số hữu hạn)
 */
function isValidVector(vector) {
  if ((!Array.isArray(vector) && !ArrayBuffer.isView(vector)) || vector.length === 0) {
    return false;
  }
  for (let i = 0; i < vector.length; i++) {
    if (typeof vector[i] !== 'number' || !Number.isFinite(vector[i])) {
      return false;
    }
  }
  return true;
}

/**
 * Chuẩn hóa vector về độ dài L2 = 1 (khi đó cosine similarity = tích vô hướng dot product)
 */
function normalizeVector(vector) {
  if (!isValidVector(vector)) {
    return new Float32Array(0);
  }
  let sumSq = 0;
  for (let i = 0; i < vector.length; i++) {
    sumSq += vector[i] * vector[i];
  }
  const norm = Math.sqrt(sumSq);
  if (!Number.isFinite(norm) || norm === 0) {
    return new Float32Array(0);
  }
  const normalized = new Float32Array(vector.length);
  for (let i = 0; i < vector.length; i++) {
    normalized[i] = vector[i] / norm;
  }
  return normalized;
}

/**
 * Tính cosine similarity giữa 2 vector đã chuẩn hóa (tích vô hướng)
 */
function dotProduct(vecA, vecB) {
  if (!isValidVector(vecA) || !isValidVector(vecB) || vecA.length !== vecB.length) {
    return 0;
  }
  let dot = 0;
  for (let i = 0; i < vecA.length; i++) {
    dot += vecA[i] * vecB[i];
  }
  return Number.isFinite(dot) ? dot : 0;
}

/**
 * Khởi tạo chỉ mục trong bộ nhớ từ database khi khởi động server
 */
async function initVectorIndex() {
  try {
    const embeddings = await models.BookEmbedding.findAll({
      attributes: ['bookId', 'embedding'],
    });

    vectorIndex.clear();
    for (const record of embeddings) {
      if (isValidVector(record.embedding)) {
        const normalized = normalizeVector(record.embedding);
        if (normalized.length > 0) {
          vectorIndex.set(record.bookId, normalized);
        }
      }
    }
  } catch (err) {
    console.warn('[EmbeddingService] Chưa thể nạp chỉ mục vector:', err.message);
  }
}

/**
 * Cập nhật/Tạo embedding cho một cuốn sách (chạy bất đồng bộ nền)
 */
async function syncBookEmbedding(book) {
  if (env.ai.provider === 'none' || !llmClient.embedText) return null;

  try {
    const text = buildEmbeddingText(book);
    const hash = computeTextHash(text);
    const currentModel = env.ai.embedModel || 'text-embedding-004';

    // Kiểm tra xem đã có embedding chưa và hash có đổi không
    const existing = await models.BookEmbedding.findByPk(book.id);
    if (existing && existing.textHash === hash && existing.model === currentModel) {
      // Đã có embedding mới nhất, nạp vào map nếu chưa có
      if (!vectorIndex.has(book.id) && isValidVector(existing.embedding)) {
        const normalized = normalizeVector(existing.embedding);
        if (normalized.length > 0) {
          vectorIndex.set(book.id, normalized);
        }
      }
      return existing;
    }

    // Gọi LLM Client tạo embedding
    const rawVector = await llmClient.embedText(text);
    if (!isValidVector(rawVector)) {
      return null;
    }

    const normalized = normalizeVector(rawVector);
    if (normalized.length === 0) {
      return null;
    }

    // Lưu vào database
    const saved = await models.BookEmbedding.upsert({
      bookId: book.id,
      embedding: rawVector,
      textHash: hash,
      model: currentModel,
    });

    // Cập nhật chỉ mục RAM
    vectorIndex.set(book.id, normalized);
    return saved;
  } catch (err) {
    console.warn(`[EmbeddingService] Lỗi tạo embedding cho sách ID ${book.id}:`, err.message);
    return null;
  }
}

/**
 * Xóa sách khỏi chỉ mục RAM
 */
function removeVectorFromIndex(bookId) {
  vectorIndex.delete(parseInt(bookId, 10));
}

/**
 * Tìm kiếm các sách có độ tương đồng ngữ nghĩa cao nhất với vector truy vấn
 * @param {number[]} queryVector Vector truy vấn
 * @param {number} topK Số lượng kết quả lấy ra
 * @returns {Array<{ bookId: number, score: number }>}
 */
function findSimilarVectors(queryVector, topK = 20) {
  if (!isValidVector(queryVector) || vectorIndex.size === 0) return [];

  const normQuery = normalizeVector(queryVector);
  if (normQuery.length === 0) return [];

  const scored = [];

  for (const [bookId, targetVec] of vectorIndex.entries()) {
    if (!targetVec || targetVec.length !== normQuery.length) {
      continue;
    }
    const score = dotProduct(normQuery, targetVec);
    if (Number.isFinite(score)) {
      scored.push({ bookId, score });
    }
  }

  // Sắp xếp điểm tương đồng giảm dần
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK);
}

module.exports = {
  buildEmbeddingText,
  computeTextHash,
  normalizeVector,
  dotProduct,
  initVectorIndex,
  syncBookEmbedding,
  removeVectorFromIndex,
  findSimilarVectors,
  vectorIndex,
};

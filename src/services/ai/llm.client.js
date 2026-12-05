'use strict';

/**
 * llm.client.js — Adapter giao tiếp các mô hình AI/LLM (C sở hữu, AI lõi)
 * Cung cấp giao diện chuẩn:
 * - generateText({ system, messages, temperature, maxTokens }) -> Promise<string>
 * - generateJson({ system, messages, schemaHint })             -> Promise<object>
 * - embedText(textOrArray)                                     -> Promise<number[] | number[][]>
 *
 * Tính năng:
 * - LRU cache cho embedding truy vấn (tối đa 200 câu)
 * - Thử lại tối đa 1 lần với lỗi mạng tạm thời
 * - Bọc lỗi thành AppError('AI_UNAVAILABLE', 503)
 * - Hỗ trợ mock provider trong unit test
 */

const AppError = require('../../utils/AppError');
const env = require('../../config/env');
const geminiProvider = require('./providers/gemini.provider');
const ollamaProvider = require('./providers/ollama.provider');
const noneProvider = require('./providers/none.provider');

// Cache embedding truy vấn trong bộ nhớ (Map, tối đa 200 truy vấn)
const MAX_CACHE_ENTRIES = 200;
const queryEmbeddingCache = new Map();

// Custom mock provider dùng trong unit test (nếu có)
let customProvider = null;

/**
 * Lấy provider hiện tại dựa trên cấu hình
 */
function getActiveProvider() {
  if (customProvider) {
    return customProvider;
  }

  const providerName = (env.ai.provider || 'gemini').toLowerCase();
  switch (providerName) {
    case 'gemini':
      return geminiProvider;
    case 'ollama':
      return ollamaProvider;
    case 'none':
    case 'disabled':
      return noneProvider;
    default:
      return geminiProvider;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRateLimitError(err) {
  if (!err) return false;
  return (
    err.details?.status === 429 ||
    err.status === 429 ||
    err.statusCode === 429 ||
    String(err.message || '').includes('429') ||
    String(err.details?.raw || '').includes('429')
  );
}

function isRetryableError(err) {
  if (!err) return false;
  if (isRateLimitError(err)) return true;
  if (err.details?.timeout || err.details?.network) return true;
  if (err.details?.status >= 500 || err.details?.status === 408) return true;
  return !(err instanceof AppError);
}

function getFallbackProvider(primaryProvider) {
  if (customProvider || primaryProvider === noneProvider) {
    return null;
  }

  const fallbackName = String(env.ai.fallbackProvider || '').trim().toLowerCase();
  if (fallbackName === 'none' || fallbackName === 'disabled') {
    return null;
  }
  if (fallbackName === 'ollama' && primaryProvider !== ollamaProvider) {
    return ollamaProvider;
  }
  if (fallbackName === 'gemini' && primaryProvider !== geminiProvider) {
    return geminiProvider;
  }
  if (!fallbackName && primaryProvider === geminiProvider) {
    return ollamaProvider;
  }

  return null;
}

/**
 * Thực thi một tác vụ AI kèm exponential backoff khi 429/lỗi mạng và fallback sang Ollama
 */
async function executeWithRetry(operationName, fn, fallbackFn = null) {
  const maxRetries = 2;
  const baseDelayMs = env.isTest ? 10 : 400;
  let lastError = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt < maxRetries && isRetryableError(err)) {
        const delayMs = baseDelayMs * Math.pow(2, attempt);
        await sleep(delayMs);
        continue;
      }
      break;
    }
  }

  if (typeof fallbackFn === 'function') {
    try {
      return await fallbackFn();
    } catch (_fallbackErr) {
      // Giữ lại lỗi gốc từ provider chính nếu fallback cũng thất bại
    }
  }

  if (lastError instanceof AppError) {
    throw lastError;
  }

  throw new AppError(
    'AI_UNAVAILABLE',
    `Dịch vụ AI tạm thời không khả dụng (${operationName}): ${lastError?.message || 'Lỗi không xác định'}`,
    503,
  );
}

/**
 * Sinh văn bản từ prompt
 */
async function generateText(options = {}) {
  const provider = getActiveProvider();
  if (typeof provider.generateText !== 'function') {
    throw new AppError('AI_UNAVAILABLE', 'Provider không hỗ trợ phương thức generateText', 503);
  }

  const fallback = getFallbackProvider(provider);
  const fallbackFn =
    fallback && typeof fallback.generateText === 'function' ? () => fallback.generateText(options) : null;

  return executeWithRetry('generateText', () => provider.generateText(options), fallbackFn);
}

/**
 * Sinh phản hồi JSON có cấu trúc
 */
async function generateJson(options = {}) {
  const provider = getActiveProvider();
  if (typeof provider.generateJson !== 'function') {
    throw new AppError('AI_UNAVAILABLE', 'Provider không hỗ trợ phương thức generateJson', 503);
  }

  const fallback = getFallbackProvider(provider);
  const fallbackFn =
    fallback && typeof fallback.generateJson === 'function' ? () => fallback.generateJson(options) : null;

  return executeWithRetry('generateJson', () => provider.generateJson(options), fallbackFn);
}

/**
 * Tạo vector embedding (có cache cho chuỗi đơn)
 */
async function embedText(textOrArray) {
  const isArray = Array.isArray(textOrArray);

  // Nếu là mảng, gọi provider trực tiếp không qua cache câu đơn
  if (isArray) {
    const provider = getActiveProvider();
    if (typeof provider.embedText !== 'function') {
      throw new AppError('AI_UNAVAILABLE', 'Provider không hỗ trợ phương thức embedText', 503);
    }
    const fallback = getFallbackProvider(provider);
    const fallbackFn =
      fallback && typeof fallback.embedText === 'function' ? () => fallback.embedText(textOrArray) : null;
    return executeWithRetry('embedText (batch)', () => provider.embedText(textOrArray), fallbackFn);
  }

  // Nếu là chuỗi đơn, kiểm tra cache trước
  const query = String(textOrArray || '').trim();
  if (!query) {
    return [];
  }

  if (queryEmbeddingCache.has(query)) {
    return queryEmbeddingCache.get(query);
  }

  const provider = getActiveProvider();
  if (typeof provider.embedText !== 'function') {
    throw new AppError('AI_UNAVAILABLE', 'Provider không hỗ trợ phương thức embedText', 503);
  }

  const fallback = getFallbackProvider(provider);
  const fallbackFn = fallback && typeof fallback.embedText === 'function' ? () => fallback.embedText(query) : null;

  const vector = await executeWithRetry('embedText', () => provider.embedText(query), fallbackFn);

  // Lưu vào cache
  if (Array.isArray(vector) && vector.length > 0) {
    if (queryEmbeddingCache.size >= MAX_CACHE_ENTRIES) {
      // Xóa phần tử đầu tiên (cũ nhất)
      const oldestKey = queryEmbeddingCache.keys().next().value;
      queryEmbeddingCache.delete(oldestKey);
    }
    queryEmbeddingCache.set(query, vector);
  }

  return vector;
}

/**
 * Xóa cache embedding (tiện ích cho testing)
 */
function clearCache() {
  queryEmbeddingCache.clear();
}

/**
 * Cài đặt custom mock provider (tiện ích cho testing)
 */
function setCustomProvider(mock) {
  customProvider = mock;
}

module.exports = {
  generateText,
  generateJson,
  embedText,
  clearCache,
  setCustomProvider,
};

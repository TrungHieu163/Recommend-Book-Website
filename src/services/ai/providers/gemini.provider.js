'use strict';

/**
 * gemini.provider.js — Nhà cung cấp Google Gemini API (C sở hữu, AI lõi)
 * Hỗ trợ cả khóa Google AI Studio (AIza...) và Google Cloud Express (AQ...)
 */

const AppError = require('../../../utils/AppError');
const env = require('../../../config/env');

const AI_STUDIO_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
const VERTEX_EXPRESS_BASE_URL = 'https://aiplatform.googleapis.com/v1/publishers/google';

function getBaseUrl() {
  if (process.env.AI_BASE_URL && process.env.AI_BASE_URL.trim()) {
    return process.env.AI_BASE_URL.trim().replace(/\/+$/, '');
  }
  if (String(process.env.GEMINI_ENDPOINT || '').trim().toLowerCase() === 'vertex') {
    return VERTEX_EXPRESS_BASE_URL;
  }
  // Google AI Studio hiện cấp cả key AIza... lẫn định dạng mới AQ... — mặc định gọi thẳng generativelanguage.googleapis.com
  return AI_STUDIO_BASE_URL;
}

function normalizeVector(vector) {
  if (!Array.isArray(vector) || vector.length === 0) return vector;
  let sumSq = 0;
  for (let i = 0; i < vector.length; i++) {
    sumSq += vector[i] * vector[i];
  }
  const norm = Math.sqrt(sumSq);
  if (norm === 0) return vector;
  return vector.map((val) => val / norm);
}

function buildGeminiContents(messages) {
  if (!Array.isArray(messages)) {
    return [{ role: 'user', parts: [{ text: String(messages || '') }] }];
  }

  return messages.map((msg) => {
    const role = msg.role === 'assistant' || msg.role === 'model' ? 'model' : 'user';
    const text = typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content);
    return {
      role,
      parts: [{ text }],
    };
  });
}

let currentKeyIndex = 0;

function getApiKeys() {
  const rawKeys = [process.env.AI_API_KEYS || '', env.ai.apiKey || '']
    .join(',')
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean);
  return Array.from(new Set(rawKeys));
}

function parseJsonSafe(rawText, defaultValue = {}) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    return defaultValue;
  }

  let text = rawText.trim();
  const fencedMatch = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fencedMatch && fencedMatch[1]) {
    text = fencedMatch[1].trim();
  }

  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : defaultValue;
  } catch (_e) {
    const jsonBlockMatch = text.match(/\{[\s\S]*\}/);
    if (jsonBlockMatch) {
      try {
        const parsed = JSON.parse(jsonBlockMatch[0]);
        return parsed && typeof parsed === 'object' ? parsed : defaultValue;
      } catch (_innerErr) {
        return defaultValue;
      }
    }
    return defaultValue;
  }
}

async function callGeminiApi(path, body) {
  const keys = getApiKeys();
  if (keys.length === 0) {
    throw new AppError('AI_UNAVAILABLE', 'Chưa cấu hình AI_API_KEY cho dịch vụ Gemini', 503, {
      status: 401,
    });
  }

  let lastError = null;

  for (let attempt = 0; attempt < keys.length; attempt++) {
    const keyIdx = (currentKeyIndex + attempt) % keys.length;
    const apiKey = keys[keyIdx];
    const baseUrl = getBaseUrl(apiKey);
    const url = `${baseUrl}${path}`;
    const endpoint = `${url}${url.includes('?') ? '&' : '?'}key=${apiKey}`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), env.ai.timeoutMs);

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errText = await response.text();
        let errMsg = `Gemini API HTTP ${response.status}`;
        try {
          const parsed = JSON.parse(errText);
          if (parsed.error && parsed.error.message) {
            errMsg = parsed.error.message;
          }
        } catch (_e) {
          errMsg = errText || errMsg;
        }

        if (response.status === 429) {
          currentKeyIndex = (keyIdx + 1) % keys.length;
          lastError = new AppError('AI_UNAVAILABLE', 'Đã vượt quá hạn mức gọi AI (429 Too Many Requests)', 503, {
            status: 429,
            raw: errMsg,
          });
          if (attempt < keys.length - 1) {
            continue;
          }
          throw lastError;
        }

        throw new AppError('AI_UNAVAILABLE', `Lỗi dịch vụ Gemini: ${errMsg}`, 503, {
          status: response.status,
          raw: errMsg,
        });
      }

      currentKeyIndex = keyIdx;
      return await response.json();
    } catch (error) {
      clearTimeout(timeoutId);

      if (error.name === 'AbortError') {
        throw new AppError('AI_UNAVAILABLE', `Gọi AI quá thời gian chờ (${env.ai.timeoutMs}ms)`, 503, {
          status: 408,
          timeout: true,
        });
      }

      if (error instanceof AppError) {
        if (error.details?.status === 429 && attempt < keys.length - 1) {
          lastError = error;
          continue;
        }
        throw error;
      }

      throw new AppError('AI_UNAVAILABLE', `Không thể kết nối tới Google Gemini: ${error.message}`, 503, {
        network: true,
      });
    }
  }

  throw lastError || new AppError('AI_UNAVAILABLE', 'Không thể gọi dịch vụ Google Gemini', 503);
}

async function generateText({ system, messages, temperature = 0.7, maxTokens = 1000 } = {}) {
  const model = env.ai.model || 'gemini-3.8-flash';
  const path = `/models/${model}:generateContent`;

  const payload = {
    contents: buildGeminiContents(messages),
    generationConfig: {
      temperature,
      maxOutputTokens: maxTokens,
    },
  };

  if (system) {
    payload.systemInstruction = {
      parts: [{ text: system }],
    };
  }

  const result = await callGeminiApi(path, payload);
  const text = result.candidates?.[0]?.content?.parts?.[0]?.text;
  return text ? text.trim() : '';
}

async function generateJson({ system, messages, schemaHint, maxTokens = 1000 } = {}) {
  const model = env.ai.model || 'gemini-3.8-flash';
  const path = `/models/${model}:generateContent`;

  let systemPrompt = system || 'Bạn là trợ lý AI trả lời dữ liệu định dạng JSON.';
  if (schemaHint) {
    systemPrompt += ` Yêu cầu cấu trúc JSON như sau: ${JSON.stringify(schemaHint)}`;
  }

  const payload = {
    contents: buildGeminiContents(messages),
    systemInstruction: {
      parts: [{ text: systemPrompt }],
    },
    generationConfig: {
      responseMimeType: 'application/json',
      temperature: 0.2,
      maxOutputTokens: maxTokens,
    },
  };

  const result = await callGeminiApi(path, payload);
  const text = result.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
  return parseJsonSafe(text, {});
}

async function embedText(textOrArray) {
  const isArray = Array.isArray(textOrArray);
  const embedModel = env.ai.embedModel || 'gemini-embedding-001';
  const dimensions = env.ai.embedDimensions || 768;

  if (isArray) {
    if (textOrArray.length === 0) return [];

    const path = `/models/${embedModel}:batchEmbedContents`;
    const requests = textOrArray.map((t) => ({
      model: `models/${embedModel}`,
      content: { parts: [{ text: String(t || '').slice(0, 2000) }] },
      outputDimensionality: dimensions,
    }));

    const result = await callGeminiApi(path, { requests });
    const rawEmbeddings = result.embeddings || [];
    return rawEmbeddings.map((item) => normalizeVector(item.values || []));
  }

  const singleText = String(textOrArray || '').slice(0, 2000);
  const path = `/models/${embedModel}:embedContent`;
  const payload = {
    content: { parts: [{ text: singleText }] },
    outputDimensionality: dimensions,
  };

  const result = await callGeminiApi(path, payload);
  const values = result.embedding?.values || [];
  return normalizeVector(values);
}

module.exports = {
  generateText,
  generateJson,
  embedText,
  normalizeVector,
};
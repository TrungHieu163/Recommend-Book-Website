'use strict';

/**
 * accessLog.service.js — Ghi & phân tích nhật ký truy cập HTTP (Access Log kiểu GoAccess)
 * Lưu định dạng JSON Lines vào logs/access.log kèm bộ đệm vòng trong RAM (2000 bản ghi gần nhất).
 */

const fs = require('fs');
const path = require('path');

const LOG_DIR = path.join(__dirname, '..', '..', 'logs');
const LOG_FILE = path.join(LOG_DIR, 'access.log');
const MAX_BUFFER_ENTRIES = 2000;
const STATIC_PREFIXES = ['/css/', '/js/', '/images/', '/uploads/', '/favicon.ico'];

const entries = [];
let initialized = false;

function ensureLogDir() {
  if (!fs.existsSync(LOG_DIR)) {
    fs.mkdirSync(LOG_DIR, { recursive: true });
  }
}

function hydrateFromDisk() {
  if (initialized) return;
  initialized = true;
  try {
    if (!fs.existsSync(LOG_FILE)) return;
    const raw = fs.readFileSync(LOG_FILE, 'utf8');
    if (!raw.trim()) return;
    const lines = raw.trim().split(/\r?\n/).slice(-MAX_BUFFER_ENTRIES);
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line);
        if (parsed && parsed.timestamp && parsed.method && parsed.path) {
          entries.push(parsed);
        }
      } catch (_e) {
        // Bỏ qua dòng không hợp lệ
      }
    }
  } catch (_err) {
    // Bỏ qua lỗi đọc file log ban đầu
  }
}

function shouldSkipPath(urlPath) {
  const clean = String(urlPath || '');
  if (!clean) return true;
  if (clean.startsWith('/api/admin/logs')) return true;
  return STATIC_PREFIXES.some((prefix) => clean.startsWith(prefix));
}

function normalizeIp(ip) {
  const s = String(ip || '').trim();
  if (s === '::1') return '127.0.0.1';
  if (s.startsWith('::ffff:')) return s.slice(7);
  return s || 'unknown';
}

function shortenUserAgent(ua) {
  const s = String(ua || '').trim();
  if (!s) return '—';
  if (/Edg\//i.test(s)) return 'Edge';
  if (/Chrome\//i.test(s) && !/Edg\//i.test(s)) return 'Chrome';
  if (/Firefox\//i.test(s)) return 'Firefox';
  if (/Safari\//i.test(s) && !/Chrome\//i.test(s)) return 'Safari';
  if (/curl/i.test(s)) return 'curl';
  return s.slice(0, 40);
}

/**
 * Ghi nhận 1 lượt truy cập HTTP
 */
function record(entry, { persist = true } = {}) {
  hydrateFromDisk();

  const cleanEntry = {
    timestamp: entry.timestamp || new Date().toISOString(),
    method: String(entry.method || 'GET').toUpperCase(),
    path: String(entry.path || '/').slice(0, 300),
    status: Number(entry.status) || 200,
    durationMs: Math.max(0, Math.round(Number(entry.durationMs) || 0)),
    ip: normalizeIp(entry.ip),
    user: String(entry.user || 'guest').slice(0, 100),
    agent: shortenUserAgent(entry.userAgent || entry.agent),
  };

  entries.push(cleanEntry);
  if (entries.length > MAX_BUFFER_ENTRIES) {
    entries.shift();
  }

  if (persist) {
    try {
      ensureLogDir();
      fs.appendFile(LOG_FILE, `${JSON.stringify(cleanEntry)}\n`, 'utf8', () => {});
    } catch (_err) {
      // Không làm gián đoạn request nếu ghi log đĩa lỗi
    }
  }

  return cleanEntry;
}

/**
 * Express middleware ghi nhận HTTP access log (bỏ qua tài nguyên tĩnh)
 */
function createAccessLogMiddleware({ isTest = false } = {}) {
  return (req, res, next) => {
    const reqPath = req.originalUrl || req.url || '/';
    if (shouldSkipPath(reqPath)) {
      return next();
    }

    const startNs = process.hrtime.bigint();
    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - startNs) / 1e6;
      const userLabel = req.user ? req.user.email || `user#${req.user.id}` : 'guest';
      record(
        {
          timestamp: new Date().toISOString(),
          method: req.method,
          path: reqPath.split('?')[0],
          status: res.statusCode,
          durationMs,
          ip: req.ip || req.socket?.remoteAddress,
          user: userLabel,
          userAgent: req.get('user-agent'),
        },
        { persist: !isTest },
      );
    });

    return next();
  };
}

/**
 * Truy vấn log có lọc, phân trang & thống kê tổng hợp (kiểu GoAccess)
 */
function queryLogs({ q = '', method = '', statusGroup = '', page = 1, limit = 30 } = {}) {
  hydrateFromDisk();

  const cleanQ = String(q || '').trim().toLowerCase();
  const cleanMethod = String(method || '').trim().toUpperCase();
  const cleanStatusGroup = String(statusGroup || '').trim().toLowerCase();
  const safeLimit = Math.min(100, Math.max(10, parseInt(limit, 10) || 30));
  const safePage = Math.max(1, parseInt(page, 10) || 1);

  // Mới nhất lên đầu
  const reversed = [...entries].reverse();

  const filtered = reversed.filter((item) => {
    if (cleanMethod && item.method !== cleanMethod) return false;
    if (cleanStatusGroup) {
      const group = `${Math.floor(item.status / 100)}xx`;
      if (group !== cleanStatusGroup) return false;
    }
    if (cleanQ) {
      const hay = `${item.path} ${item.ip} ${item.user} ${item.method} ${item.status} ${item.agent}`.toLowerCase();
      if (!hay.includes(cleanQ)) return false;
    }
    return true;
  });

  // Thống kê tổng quan trên toàn bộ tập log hiện có
  let errorCount = 0;
  let totalDuration = 0;
  const ipSet = new Set();
  const statusBuckets = { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 };
  const pathCounts = new Map();

  for (const item of entries) {
    totalDuration += item.durationMs || 0;
    if (item.ip) ipSet.add(item.ip);
    const bucket = `${Math.floor(item.status / 100)}xx`;
    if (statusBuckets[bucket] !== undefined) statusBuckets[bucket]++;
    if (item.status >= 400) errorCount++;
    pathCounts.set(item.path, (pathCounts.get(item.path) || 0) + 1);
  }

  const topPaths = Array.from(pathCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([p, count]) => ({ path: p, count }));

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / safeLimit));
  const currentPage = Math.min(safePage, totalPages);
  const start = (currentPage - 1) * safeLimit;
  const data = filtered.slice(start, start + safeLimit);

  return {
    data,
    pagination: {
      page: currentPage,
      limit: safeLimit,
      total,
      totalPages,
    },
    summary: {
      totalRequests: entries.length,
      errorCount,
      avgDurationMs: entries.length > 0 ? Math.round(totalDuration / entries.length) : 0,
      uniqueIps: ipSet.size,
      statusBuckets,
      topPaths,
    },
  };
}

function clearLogs({ persist = true } = {}) {
  hydrateFromDisk();
  entries.length = 0;
  if (persist) {
    try {
      ensureLogDir();
      fs.writeFileSync(LOG_FILE, '', 'utf8');
    } catch (_err) {
      // Bỏ qua lỗi ghi file
    }
  }
}

function getLogFilePath() {
  ensureLogDir();
  if (!fs.existsSync(LOG_FILE)) {
    fs.writeFileSync(LOG_FILE, '', 'utf8');
  }
  return LOG_FILE;
}

module.exports = {
  record,
  createAccessLogMiddleware,
  queryLogs,
  clearLogs,
  getLogFilePath,
  shouldSkipPath,
};

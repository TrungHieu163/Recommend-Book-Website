'use strict';

/**
 * otp.service.js — Quản lý mã xác thực OTP 6 chữ số qua email cho Đăng ký & Quên mật khẩu
 */

const crypto = require('crypto');
const AppError = require('../utils/AppError');
const env = require('../config/env');

const OTP_TTL_MS = 10 * 60 * 1000; // 10 phút
const RESEND_COOLDOWN_MS = 30 * 1000; // 30 giây giữa 2 lần gửi lại
const MAX_ATTEMPTS = 5;

// Map<`${purpose}:${email}`, { codeHash, expiresAt, attempts, lastSentAt }>
const otpStore = new Map();

function buildKey(purpose, email) {
  return `${String(purpose || '').trim().toLowerCase()}:${String(email || '').trim().toLowerCase()}`;
}

function hashCode(code) {
  return crypto.createHash('sha256').update(String(code || '').trim()).digest('hex');
}

function issueOtp({ purpose, email }) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) {
    throw new AppError('VALIDATION_ERROR', 'Địa chỉ email không hợp lệ', 400);
  }

  const key = buildKey(purpose, cleanEmail);
  const now = Date.now();
  const existing = otpStore.get(key);

  if (!env.isTest && existing && now - existing.lastSentAt < RESEND_COOLDOWN_MS) {
    const waitSec = Math.ceil((RESEND_COOLDOWN_MS - (now - existing.lastSentAt)) / 1000);
    throw new AppError('TOO_MANY_REQUESTS', `Vui lòng đợi ${waitSec} giây trước khi gửi lại mã xác thực`, 429);
  }

  const code = String(crypto.randomInt(100000, 1000000));
  const expiresAt = now + OTP_TTL_MS;

  otpStore.set(key, {
    codeHash: hashCode(code),
    expiresAt,
    attempts: 0,
    lastSentAt: now,
  });

  return {
    code,
    expiresAt: new Date(expiresAt),
    ttlMinutes: Math.round(OTP_TTL_MS / 60000),
  };
}

function verifyOtp({ purpose, email, code, consume = true }) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanCode = String(code || '').trim();

  if (!/^\d{6}$/.test(cleanCode)) {
    throw new AppError('BAD_REQUEST', 'Mã xác thực phải gồm đúng 6 chữ số', 400);
  }

  const key = buildKey(purpose, cleanEmail);
  const record = otpStore.get(key);

  if (!record || Date.now() > record.expiresAt) {
    otpStore.delete(key);
    throw new AppError('BAD_REQUEST', 'Mã xác thực không tồn tại hoặc đã hết hạn. Vui lòng gửi lại mã mới.', 400);
  }

  if (record.attempts >= MAX_ATTEMPTS) {
    otpStore.delete(key);
    throw new AppError('BAD_REQUEST', 'Bạn đã nhập sai mã quá nhiều lần. Vui lòng yêu cầu mã mới.', 400);
  }

  const inputHash = hashCode(cleanCode);
  const isMatch = crypto.timingSafeEqual(Buffer.from(inputHash), Buffer.from(record.codeHash));

  if (!isMatch) {
    record.attempts += 1;
    const remaining = MAX_ATTEMPTS - record.attempts;
    if (remaining <= 0) {
      otpStore.delete(key);
      throw new AppError('BAD_REQUEST', 'Bạn đã nhập sai mã quá nhiều lần. Vui lòng yêu cầu mã mới.', 400);
    }
    throw new AppError('BAD_REQUEST', `Mã xác thực không chính xác (còn ${remaining} lần thử).`, 400);
  }

  if (consume) {
    otpStore.delete(key);
  }

  return true;
}

function consumeOtp({ purpose, email }) {
  otpStore.delete(buildKey(purpose, email));
}

function clearAll() {
  otpStore.clear();
}

module.exports = {
  issueOtp,
  verifyOtp,
  consumeOtp,
  clearAll,
};

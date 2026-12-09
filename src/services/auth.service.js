'use strict';

/**
 * auth.service.js — Dịch vụ quản lý xác thực và người dùng (C sở hữu, F12, F13, F16)
 */

const crypto = require('crypto');
const { Op } = require('sequelize');
const bcrypt = require('bcryptjs');
const models = require('../models');
const AppError = require('../utils/AppError');

/**
 * Đăng ký tài khoản người dùng mới
 */
async function register({ fullName, email, password, phone, preferredGenres = [] }) {
  const cleanEmail = String(email || '').toLowerCase().trim();

  // Kiểm tra email duy nhất
  const existingUser = await models.User.findOne({ where: { email: cleanEmail } });
  if (existingUser) {
    throw new AppError('DUPLICATE_KEY', 'Email này đã được đăng ký tài khoản', 409, {
      field: 'email',
    });
  }

  // Băm mật khẩu bằng bcryptjs (cost factor 10)
  const passwordHash = await bcrypt.hash(password, 10);

  // Tạo người dùng với role mặc định là 'user'
  const newUser = await models.User.create({
    fullName: fullName.trim(),
    email: cleanEmail,
    passwordHash,
    phone: phone ? phone.trim() : null,
    preferredGenres: Array.isArray(preferredGenres) ? preferredGenres : [],
    role: 'user',
  });

  return newUser.toJSON();
}

/**
 * Đăng nhập tài khoản
 */
async function login({ email, password }) {
  const cleanEmail = String(email || '').toLowerCase().trim();

  // Truy vấn kèm trường password_hash qua scope withPassword
  const user = await models.User.scope('withPassword').findOne({
    where: { email: cleanEmail },
  });

  if (!user) {
    throw new AppError('UNAUTHORIZED', 'Email hoặc mật khẩu không chính xác', 401);
  }

  const isMatch = await user.comparePassword(password);
  if (!isMatch) {
    throw new AppError('UNAUTHORIZED', 'Email hoặc mật khẩu không chính xác', 401);
  }

  if (user.isActive === false) {
    throw new AppError('FORBIDDEN', 'Tài khoản của bạn đã bị khóa. Vui lòng liên hệ quản trị viên.', 403);
  }

  return user.toJSON();
}

/**
 * Lấy thông tin người dùng theo ID
 */
async function getUserById(id) {
  const user = await models.User.findByPk(id);
  if (!user) {
    throw new AppError('NOT_FOUND', 'Không tìm thấy thông tin người dùng', 404);
  }
  return user.toJSON();
}

/**
 * Đổi mật khẩu người dùng
 */
async function changePassword({ userId, currentPassword, newPassword }) {
  const user = await models.User.scope('withPassword').findByPk(userId);
  if (!user) {
    throw new AppError('NOT_FOUND', 'Không tìm thấy tài khoản', 404);
  }

  const isMatch = await user.comparePassword(currentPassword);
  if (!isMatch) {
    throw new AppError('BAD_REQUEST', 'Mật khẩu hiện tại không đúng', 400);
  }

  const isSameAsOld = await user.comparePassword(newPassword);
  if (isSameAsOld) {
    throw new AppError('BAD_REQUEST', 'Mật khẩu mới không được trùng với mật khẩu cũ', 400);
  }

  const passwordHash = await bcrypt.hash(newPassword, 10);
  await user.update({ passwordHash });

  return { success: true, message: 'Đổi mật khẩu thành công' };
}

/**
 * Cập nhật thông tin hồ sơ & thể loại sở thích
 */
async function updateProfile({ userId, fullName, phone, preferredGenres }) {
  const user = await models.User.findByPk(userId);
  if (!user) {
    throw new AppError('NOT_FOUND', 'Không tìm thấy tài khoản', 404);
  }

  const updates = {};
  if (fullName !== undefined) updates.fullName = fullName.trim();
  if (phone !== undefined) updates.phone = phone ? phone.trim() : null;
  if (preferredGenres !== undefined && Array.isArray(preferredGenres)) {
    updates.preferredGenres = preferredGenres.slice(0, 5);
  }

  await user.update(updates);
  return user.toJSON();
}

/**
 * Tạo token đặt lại mật khẩu (hết hạn sau 15 phút)
 */
async function requestPasswordReset(email) {
  const cleanEmail = String(email || '').toLowerCase().trim();
  const user = await models.User.findOne({ where: { email: cleanEmail } });
  if (!user) {
    return null;
  }

  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

  await user.update({
    resetTokenHash: tokenHash,
    resetTokenExpires: expiresAt,
  });

  return { token: rawToken, expiresAt, fullName: user.fullName };
}

/**
 * Đặt lại mật khẩu từ token hợp lệ
 */
async function resetPassword({ token, newPassword }) {
  if (!token || typeof token !== 'string') {
    throw new AppError('BAD_REQUEST', 'Liên kết đặt lại mật khẩu không hợp lệ', 400);
  }

  const tokenHash = crypto.createHash('sha256').update(token.trim()).digest('hex');
  const user = await models.User.scope('withResetToken').findOne({
    where: {
      resetTokenHash: tokenHash,
      resetTokenExpires: { [Op.gt]: new Date() },
    },
    attributes: { include: ['passwordHash'] },
  });

  if (!user) {
    throw new AppError('BAD_REQUEST', 'Liên kết đặt lại mật khẩu không hợp lệ hoặc đã hết hạn', 400);
  }

  const isSameAsOld = await user.comparePassword(newPassword);
  if (isSameAsOld) {
    throw new AppError('BAD_REQUEST', 'Mật khẩu mới không được trùng với mật khẩu cũ', 400);
  }

  const passwordHash = await bcrypt.hash(newPassword, 10);
  await user.update({
    passwordHash,
    resetTokenHash: null,
    resetTokenExpires: null,
  });

  return { success: true, message: 'Đặt lại mật khẩu thành công' };
}

/**
 * Đặt lại mật khẩu theo email (sau khi đã xác thực mã OTP) — cấm trùng mật khẩu cũ
 */
async function resetPasswordByEmail({ email, newPassword }) {
  const cleanEmail = String(email || '').toLowerCase().trim();
  const user = await models.User.scope('withPassword').findOne({
    where: { email: cleanEmail },
  });

  if (!user) {
    throw new AppError('BAD_REQUEST', 'Không tìm thấy tài khoản tương ứng với email này', 400);
  }

  const isSameAsOld = await user.comparePassword(newPassword);
  if (isSameAsOld) {
    throw new AppError('BAD_REQUEST', 'Mật khẩu mới không được trùng với mật khẩu cũ', 400);
  }

  const passwordHash = await bcrypt.hash(newPassword, 10);
  await user.update({
    passwordHash,
    resetTokenHash: null,
    resetTokenExpires: null,
  });

  return { success: true, message: 'Đặt lại mật khẩu thành công' };
}

async function findUserByEmail(email) {
  const cleanEmail = String(email || '').toLowerCase().trim();
  return models.User.findOne({ where: { email: cleanEmail } });
}

module.exports = {
  register,
  login,
  getUserById,
  changePassword,
  updateProfile,
  requestPasswordReset,
  resetPassword,
  resetPasswordByEmail,
  findUserByEmail,
};

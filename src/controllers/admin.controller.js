'use strict';

/**
 * admin.controller.js — Bộ điều khiển quản trị: Dashboard stats & User management
 */

const { Op, fn, col, literal } = require('sequelize');
const models = require('../models');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const escapeLike = require('../utils/escapeLike');
const accessLogService = require('../services/accessLog.service');

/**
 * GET /api/admin/stats — Thống kê tổng quan cho Dashboard
 */
const getStats = asyncHandler(async (req, res) => {
  const [
    totalBooks,
    totalUsers,
    adminCount,
    lockedUsers,
    totalReviews,
    newContacts,
    repliedContacts,
    genreCount,
    booksByGenre,
    recentUsers,
    topReviewedRaw,
    topFavoritedRaw,
  ] = await Promise.all([
    models.Book ? models.Book.count() : 0,
    models.User ? models.User.count() : 0,
    models.User ? models.User.count({ where: { role: 'admin' } }) : 0,
    models.User ? models.User.count({ where: { isActive: false } }) : 0,
    models.BookReview ? models.BookReview.count() : 0,
    models.Contact ? models.Contact.count({ where: { status: 'new' } }) : 0,
    models.Contact ? models.Contact.count({ where: { status: 'replied' } }) : 0,
    models.Book ? models.Book.count({ distinct: true, col: 'productType' }) : 0,
    models.Book
      ? models.Book.findAll({
          attributes: ['productType', [fn('COUNT', col('id')), 'count']],
          group: ['productType'],
          order: [[literal('count'), 'DESC']],
          limit: 8,
          raw: true,
        })
      : [],
    models.User
      ? models.User.findAll({
          attributes: ['id', 'fullName', 'email', 'role', 'isActive', 'createDate'],
          order: [['id', 'DESC']],
          limit: 5,
        })
      : [],
    models.BookReview && models.Book
      ? models.BookReview.findAll({
          attributes: [
            'bookId',
            [fn('AVG', col('rating')), 'avgRating'],
            [fn('COUNT', col('BookReview.id')), 'reviewCount'],
          ],
          include: [
            {
              model: models.Book,
              as: 'book',
              attributes: ['id', 'productName', 'author', 'productType'],
            },
          ],
          group: ['bookId', 'book.id'],
          order: [[literal('reviewCount'), 'DESC'], [literal('avgRating'), 'DESC']],
          limit: 5,
        })
      : [],
    models.Favorite && models.Book
      ? models.Favorite.findAll({
          attributes: ['bookId', [fn('COUNT', col('Favorite.id')), 'favoriteCount']],
          include: [
            {
              model: models.Book,
              as: 'book',
              attributes: ['id', 'productName', 'author', 'productType'],
            },
          ],
          group: ['bookId', 'book.id'],
          order: [[literal('favoriteCount'), 'DESC']],
          limit: 5,
        })
      : [],
  ]);

  const topReviewedBooks = (topReviewedRaw || [])
    .filter((item) => item.book)
    .map((item) => ({
      id: item.book.id,
      productName: item.book.productName,
      author: item.book.author,
      productType: item.book.productType,
      avgRating: Number(Number(item.get('avgRating') || 0).toFixed(1)),
      reviewCount: Number(item.get('reviewCount') || 0),
    }));

  const topFavoritedBooks = (topFavoritedRaw || [])
    .filter((item) => item.book)
    .map((item) => ({
      id: item.book.id,
      productName: item.book.productName,
      author: item.book.author,
      productType: item.book.productType,
      favoriteCount: Number(item.get('favoriteCount') || 0),
    }));

  return res.json({
    data: {
      totalBooks,
      totalUsers,
      adminCount,
      lockedUsers,
      totalReviews,
      newContacts,
      repliedContacts,
      genreCount,
      booksByGenre: (booksByGenre || []).map((g) => ({
        productType: g.productType || 'Khác',
        count: Number(g.count || 0),
      })),
      recentUsers,
      topReviewedBooks,
      topFavoritedBooks,
    },
  });
});

/**
 * GET /api/admin/users — Danh sách người dùng (phân trang, tìm kiếm, lọc)
 */
const getUsers = asyncHandler(async (req, res) => {
  if (!models.User) {
    throw new AppError('SERVER_ERROR', 'Model User chưa sẵn sàng', 500);
  }

  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 15));
  const offset = (page - 1) * limit;

  const where = {};
  if (req.query.role && ['admin', 'user'].includes(req.query.role)) {
    where.role = req.query.role;
  }
  if (req.query.status === 'active') {
    where.isActive = true;
  } else if (req.query.status === 'locked') {
    where.isActive = false;
  }

  const q = String(req.query.q || '').trim();
  if (q) {
    const pattern = `%${escapeLike(q)}%`;
    where[Op.or] = [
      { fullName: { [Op.like]: pattern } },
      { email: { [Op.like]: pattern } },
    ];
  }

  const { count: total, rows: users } = await models.User.findAndCountAll({
    where,
    order: [['id', 'DESC']],
    limit,
    offset,
    attributes: ['id', 'fullName', 'email', 'phone', 'preferredGenres', 'role', 'isActive', 'createDate'],
  });

  return res.json({
    data: users,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit) || 1,
    },
  });
});

/**
 * PATCH /api/admin/users/:id — Cập nhật vai trò / trạng thái tài khoản
 */
const updateUser = asyncHandler(async (req, res) => {
  if (!models.User) {
    throw new AppError('SERVER_ERROR', 'Model User chưa sẵn sàng', 500);
  }

  const userId = parseInt(req.params.id, 10);
  if (!userId) {
    throw new AppError('VALIDATION_ERROR', 'ID người dùng không hợp lệ', 400);
  }

  if (req.user && req.user.id === userId) {
    throw new AppError('FORBIDDEN', 'Không thể tự thay đổi vai trò hoặc khóa chính mình', 403);
  }

  const user = await models.User.findByPk(userId);
  if (!user) {
    throw new AppError('NOT_FOUND', 'Không tìm thấy người dùng', 404);
  }

  const { role, isActive } = req.body;
  if (role !== undefined) {
    if (!['admin', 'user'].includes(role)) {
      throw new AppError('VALIDATION_ERROR', 'Vai trò không hợp lệ', 400);
    }
    user.role = role;
  }
  if (typeof isActive === 'boolean') {
    user.isActive = isActive;
  }

  await user.save();

  return res.json({
    data: user,
    message: 'Cập nhật người dùng thành công',
  });
});

/**
 * DELETE /api/admin/users/:id — Xóa người dùng
 */
const deleteUser = asyncHandler(async (req, res) => {
  if (!models.User) {
    throw new AppError('SERVER_ERROR', 'Model User chưa sẵn sàng', 500);
  }

  const userId = parseInt(req.params.id, 10);
  if (!userId) {
    throw new AppError('VALIDATION_ERROR', 'ID người dùng không hợp lệ', 400);
  }

  if (req.user && req.user.id === userId) {
    throw new AppError('FORBIDDEN', 'Không thể tự xóa tài khoản của chính mình', 403);
  }

  const user = await models.User.findByPk(userId);
  if (!user) {
    throw new AppError('NOT_FOUND', 'Không tìm thấy người dùng', 404);
  }

  await user.destroy();

  return res.json({
    success: true,
    message: 'Đã xóa tài khoản người dùng',
  });
});

/**
 * GET /api/admin/logs — Danh sách nhật ký truy cập (Access Log) kèm thống kê
 */
const getAccessLogs = asyncHandler(async (req, res) => {
  const { q, method, statusGroup, page, limit } = req.query;
  const result = accessLogService.queryLogs({ q, method, statusGroup, page, limit });
  return res.json({
    success: true,
    ...result,
  });
});

/**
 * GET /api/admin/logs/download — Tải file access.log thô
 */
const downloadAccessLogs = asyncHandler(async (req, res) => {
  const filePath = accessLogService.getLogFilePath();
  return res.download(filePath, 'access.log');
});

/**
 * DELETE /api/admin/logs — Xóa toàn bộ nhật ký truy cập
 */
const clearAccessLogs = asyncHandler(async (req, res) => {
  accessLogService.clearLogs();
  return res.json({
    success: true,
    message: 'Đã xóa toàn bộ nhật ký truy cập',
  });
});

module.exports = {
  getStats,
  getUsers,
  updateUser,
  deleteUser,
  getAccessLogs,
  downloadAccessLogs,
  clearAccessLogs,
};

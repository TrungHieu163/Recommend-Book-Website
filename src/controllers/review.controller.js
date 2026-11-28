'use strict';

/**
 * review.controller.js — Đánh giá & Bình luận công khai cho sách
 */

const { fn, col } = require('sequelize');
const models = require('../models');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');

/**
 * GET /api/books/:id/reviews — Lấy danh sách bình luận và điểm trung bình
 */
const listReviews = asyncHandler(async (req, res) => {
  const bookId = parseInt(req.params.id, 10);
  if (!bookId) {
    throw new AppError('VALIDATION_ERROR', 'Mã sách không hợp lệ', 400);
  }

  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 10));
  const offset = (page - 1) * limit;

  const [{ count: total, rows }, summaryRow] = await Promise.all([
    models.BookReview.findAndCountAll({
      where: { bookId },
      include: [
        {
          model: models.User,
          as: 'user',
          attributes: ['id', 'fullName', 'role'],
        },
      ],
      order: [['createDate', 'DESC']],
      limit,
      offset,
    }),
    models.BookReview.findOne({
      where: { bookId },
      attributes: [
        [fn('AVG', col('rating')), 'averageRating'],
        [fn('COUNT', col('id')), 'totalReviews'],
      ],
      raw: true,
    }),
  ]);

  const totalReviews = Number(summaryRow?.totalReviews || 0);
  const averageRating = totalReviews > 0 ? Number(Number(summaryRow.averageRating).toFixed(1)) : 0;

  return res.json({
    data: rows,
    summary: {
      averageRating,
      totalReviews,
    },
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit) || 1,
    },
  });
});

/**
 * POST /api/books/:id/reviews — Tạo hoặc cập nhật đánh giá của người dùng
 */
const upsertReview = asyncHandler(async (req, res) => {
  const bookId = parseInt(req.params.id, 10);
  if (!bookId) {
    throw new AppError('VALIDATION_ERROR', 'Mã sách không hợp lệ', 400);
  }

  const book = await models.Book.findByPk(bookId);
  if (!book) {
    throw new AppError('NOT_FOUND', 'Không tìm thấy sách', 404);
  }

  const rating = parseInt(req.body.rating, 10);
  if (isNaN(rating) || rating < 1 || rating > 5) {
    throw new AppError('VALIDATION_ERROR', 'Số sao đánh giá phải từ 1 đến 5', 400);
  }

  const comment = req.body.comment !== undefined ? String(req.body.comment).trim() : '';
  if (comment.length > 1000) {
    throw new AppError('VALIDATION_ERROR', 'Bình luận không được vượt quá 1000 ký tự', 400);
  }

  let review = await models.BookReview.findOne({
    where: { userId: req.user.id, bookId },
  });

  if (review) {
    review.rating = rating;
    review.comment = comment || null;
    await review.save();
  } else {
    review = await models.BookReview.create({
      userId: req.user.id,
      bookId,
      rating,
      comment: comment || null,
    });
  }

  return res.status(201).json({
    data: review,
    message: 'Đã lưu đánh giá của bạn',
  });
});

/**
 * DELETE /api/books/:id/reviews/:reviewId — Xóa bình luận (chủ sở hữu hoặc Admin)
 */
const deleteReview = asyncHandler(async (req, res) => {
  const bookId = parseInt(req.params.id, 10);
  const reviewId = parseInt(req.params.reviewId, 10);
  if (!bookId || !reviewId) {
    throw new AppError('VALIDATION_ERROR', 'Tham số không hợp lệ', 400);
  }

  const review = await models.BookReview.findOne({
    where: { id: reviewId, bookId },
  });

  if (!review) {
    throw new AppError('NOT_FOUND', 'Không tìm thấy bình luận', 404);
  }

  const isOwner = req.user && review.userId === req.user.id;
  const isAdmin = req.user && req.user.role === 'admin';
  if (!isOwner && !isAdmin) {
    throw new AppError('FORBIDDEN', 'Bạn không có quyền xóa bình luận này', 403);
  }

  await review.destroy();
  return res.json({
    success: true,
    message: 'Đã xóa bình luận',
  });
});

module.exports = {
  listReviews,
  upsertReview,
  deleteReview,
};

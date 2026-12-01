'use strict';

const express = require('express');
const router = express.Router();
const reviewController = require('../controllers/review.controller');
const { requireAuth } = require('../middlewares/auth');

// Công khai: xem đánh giá & bình luận
router.get('/:id/reviews', reviewController.listReviews);

// Đăng nhập: thêm / sửa / xóa bình luận
router.post('/:id/reviews', requireAuth, reviewController.upsertReview);
router.delete('/:id/reviews/:reviewId', requireAuth, reviewController.deleteReview);

module.exports = router;

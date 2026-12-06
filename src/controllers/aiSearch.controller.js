'use strict';

/**
 * aiSearch.controller.js — Controller tìm kiếm thông minh AI (B sở hữu, AI-4)
 */

const smartSearch = require('../services/ai/smartSearch.service');
const asyncHandler = require('../utils/asyncHandler');
const AppError = require('../utils/AppError');

const MAX_QUERY_LENGTH = 300;
const MAX_LIMIT = 50;

/**
 * POST /api/ai/search — Tìm sách theo nội dung và thể loại
 */
const searchAi = asyncHandler(async (req, res) => {
  const body = req.body || {};
  const query = typeof body.query === 'string' ? body.query.trim() : '';
  const productType = typeof body.productType === 'string' && body.productType.trim() ? body.productType.trim() : undefined;

  if (!query) {
    throw new AppError('VALIDATION_ERROR', 'Vui lòng nhập nội dung cần tìm', 400);
  }
  if (query.length > MAX_QUERY_LENGTH) {
    throw new AppError('VALIDATION_ERROR', `Nội dung tìm kiếm không được vượt quá ${MAX_QUERY_LENGTH} ký tự`, 400);
  }

  const parsedLimit = parseInt(body.limit, 10);
  const limit = Number.isFinite(parsedLimit) ? Math.min(MAX_LIMIT, Math.max(1, parsedLimit)) : 12;

  const result = await smartSearch.search({
    query,
    productType,
    limit,
  });

  return res.status(200).json({
    success: true,
    data: result.data,
    interpretation: result.interpretation,
  });
});

module.exports = {
  searchAi,
};

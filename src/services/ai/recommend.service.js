'use strict';

/**
 * recommend.service.js — Dịch vụ Đề xuất cá nhân hóa & Sách tương tự (AI-4, C sở hữu)
 */

const { Op } = require('sequelize');
const models = require('../../models');
const embeddingService = require('./embedding.service');
const AppError = require('../../utils/AppError');

const MIN_SIMILAR_SCORE = parseFloat(process.env.AI_SIMILAR_THRESHOLD || '0.35');
const MIN_FOR_YOU_SCORE = parseFloat(process.env.AI_FOR_YOU_THRESHOLD || '0.25');

function normalizeBaseTitle(str) {
  return String(str || '')
    .replace(/\(.*?\)/g, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeSimple(str) {
  const norm = normalizeBaseTitle(str);
  if (!norm) return new Set();
  return new Set(norm.split(' ').filter((w) => w.length >= 3));
}

/**
 * Chuẩn hóa vector float về độ dài L2 = 1
 */
function normalizeVector(vector) {
  let sumSq = 0;
  for (let i = 0; i < vector.length; i++) {
    sumSq += vector[i] * vector[i];
  }
  const norm = Math.sqrt(sumSq) || 1e-12;
  const normalized = new Float32Array(vector.length);
  for (let i = 0; i < vector.length; i++) {
    normalized[i] = vector[i] / norm;
  }
  return normalized;
}

/**
 * Đảm bảo đa dạng thể loại và loại bỏ trùng lặp ID / tên ấn bản giống nhau
 */
function diversifyBooks(books, limit, maxPerGenre = 2, excludedTitles = new Set()) {
  if (!Array.isArray(books) || books.length === 0) return [];

  const unique = [];
  const seenIds = new Set();
  const seenTitles = new Set(excludedTitles);

  for (const b of books) {
    if (!b || seenIds.has(b.id)) continue;
    const baseTitle = normalizeBaseTitle(b.productName);
    if (baseTitle && seenTitles.has(baseTitle)) continue;
    seenIds.add(b.id);
    if (baseTitle) seenTitles.add(baseTitle);
    unique.push(b);
  }

  const picked = [];
  const overflow = [];
  const genreCounts = new Map();

  for (const b of unique) {
    const genre = b.productType || '__other__';
    const count = genreCounts.get(genre) || 0;
    if (count < maxPerGenre) {
      picked.push(b);
      genreCounts.set(genre, count + 1);
      if (picked.length >= limit) return picked;
    } else {
      overflow.push(b);
    }
  }

  // Nếu chưa đủ limit, bổ sung dần từ overflow
  for (const b of overflow) {
    picked.push(b);
    if (picked.length >= limit) break;
  }

  return picked;
}

class RecommendService {
  /**
   * Đề xuất sách tương tự theo nội dung (GET /api/books/:id/similar)
   * Sử dụng vector embedding cosine similarity (có ngưỡng lọc), kết hợp fallback content-based đa tiêu chí
   */
  async getSimilarBooks(bookId, limit = 6) {
    const id = parseInt(bookId, 10);
    if (!id) {
      throw new AppError('VALIDATION_ERROR', 'ID sách không hợp lệ', 400);
    }

    const targetBook = await models.Book.findByPk(id, {
      include: [{ model: models.BookBuyLink, as: 'buyLinks' }],
    });

    if (!targetBook) {
      throw new AppError('NOT_FOUND', 'Không tìm thấy cuốn sách yêu cầu', 404);
    }

    const maxLimit = Math.min(20, Math.max(1, parseInt(limit, 10) || 6));
    const targetBaseTitle = normalizeBaseTitle(targetBook.productName);
    const excludedTitles = targetBaseTitle ? new Set([targetBaseTitle]) : new Set();

    // 1. Thử tìm kiếm tương tự bằng Vector Embedding (lọc ngưỡng cosine similarity)
    const targetVec = embeddingService.vectorIndex ? embeddingService.vectorIndex.get(id) : null;
    if (targetVec) {
      const vectorMatches = embeddingService.findSimilarVectors(targetVec, maxLimit * 3);
      const filteredIds = vectorMatches
        .filter((m) => m.bookId !== id && m.score >= MIN_SIMILAR_SCORE)
        .map((m) => m.bookId);

      if (filteredIds.length > 0) {
        const foundBooks = await models.Book.findAll({
          where: { id: { [Op.in]: filteredIds } },
          include: [{ model: models.BookBuyLink, as: 'buyLinks' }],
        });

        const bookMap = new Map(foundBooks.map((b) => [b.id, b]));
        const sortedBooks = [];
        for (const bid of filteredIds) {
          if (bookMap.has(bid)) sortedBooks.push(bookMap.get(bid));
        }

        const cleanVectorBooks = diversifyBooks(sortedBooks, maxLimit, maxLimit, excludedTitles);
        if (cleanVectorBooks.length >= maxLimit) {
          return cleanVectorBooks;
        }
      }
    }

    // 2. Phương án dự phòng Content-based: ưu tiên truy vấn sách cùng thể loại hoặc cùng tác giả trước (tránh chỉ lấy 100 sách đầu bảng)
    const candidateWhere = { id: { [Op.ne]: id } };
    const orFilters = [];
    if (targetBook.productType) {
      orFilters.push({ productType: targetBook.productType });
    }
    if (targetBook.author && targetBook.author.trim()) {
      orFilters.push({ author: targetBook.author.trim() });
    }
    if (orFilters.length > 0) {
      candidateWhere[Op.or] = orFilters;
    }

    const candidateBooks = await models.Book.findAll({
      where: candidateWhere,
      include: [{ model: models.BookBuyLink, as: 'buyLinks' }],
      limit: 150,
    });

    if (candidateBooks.length < maxLimit) {
      const fallbackBooks = await models.Book.findAll({
        where: { id: { [Op.ne]: id } },
        include: [{ model: models.BookBuyLink, as: 'buyLinks' }],
        limit: 100,
      });
      const existingIds = new Set(candidateBooks.map((b) => b.id));
      for (const b of fallbackBooks) {
        if (!existingIds.has(b.id)) {
          candidateBooks.push(b);
        }
      }
    }

    const targetAuthor = (targetBook.author || '').trim().toLowerCase();
    const targetType = (targetBook.productType || '').trim().toLowerCase();
    const targetTags = Array.isArray(targetBook.tags)
      ? targetBook.tags.map((t) => String(t).trim().toLowerCase())
      : [];
    const targetTitleTokens = tokenizeSimple(targetBook.productName);

    const scored = candidateBooks.map((cand) => {
      let score = 0;
      const candAuthor = (cand.author || '').trim().toLowerCase();
      const candType = (cand.productType || '').trim().toLowerCase();
      const candTags = Array.isArray(cand.tags)
        ? cand.tags.map((t) => String(t).trim().toLowerCase())
        : [];

      if (candType && candType === targetType) score += 3;
      if (candAuthor && candAuthor === targetAuthor) score += 3.5;

      const commonTagsCount = candTags.filter((t) => targetTags.includes(t)).length;
      score += commonTagsCount * 1.5;

      const candTitleTokens = tokenizeSimple(cand.productName);
      let sharedTitleWords = 0;
      for (const w of candTitleTokens) {
        if (targetTitleTokens.has(w)) sharedTitleWords++;
      }
      score += Math.min(2.5, sharedTitleWords * 0.5);

      return { book: cand, score };
    });

    // Sắp xếp điểm giảm dần, sau đó theo ngày tạo mới nhất
    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return new Date(b.book.createDate || 0) - new Date(a.book.createDate || 0);
    });

    return diversifyBooks(
      scored.map((item) => item.book),
      maxLimit,
      maxLimit,
      excludedTitles,
    );
  }

  /**
   * Lấy tập sách đa dạng thể loại cho Cold Start (tránh toàn bộ kết quả rơi vào 1 thể loại mới seed sau cùng)
   */
  async getDiverseNewestBooks(limit, excludedIds = new Set()) {
    try {
      if (models.sequelize && typeof models.sequelize.fn === 'function') {
        const typeRows = await models.Book.findAll({
          attributes: [[models.sequelize.fn('DISTINCT', models.sequelize.col('product_type')), 'productType']],
          raw: true,
        });
        const genres = typeRows.map((r) => r.productType).filter(Boolean);

        if (genres.length > 1) {
          const perGenre = Math.max(1, Math.ceil(limit / genres.length) + 1);
          const genreBuckets = await Promise.all(
            genres.map((genre) => {
              const where = { productType: genre };
              if (excludedIds.size > 0) {
                where.id = { [Op.notIn]: Array.from(excludedIds) };
              }
              return models.Book.findAll({
                where,
                include: [{ model: models.BookBuyLink, as: 'buyLinks' }],
                order: [['createDate', 'DESC']],
                limit: perGenre,
              });
            }),
          );

          // Trộn round-robin giữa các thể loại để mỗi lượt hiển thị đều phong phú
          const interleaved = [];
          const maxLen = Math.max(...genreBuckets.map((b) => b.length), 0);
          for (let i = 0; i < maxLen; i++) {
            for (const bucket of genreBuckets) {
              if (bucket[i]) interleaved.push(bucket[i]);
            }
          }

          if (interleaved.length > 0) {
            return diversifyBooks(interleaved, limit, Math.max(1, Math.ceil(limit / genres.length)));
          }
        }
      }
    } catch (_err) {
      // Fallback sang truy vấn sách mới nhất thông thường
    }

    const newestQuery = {
      include: [{ model: models.BookBuyLink, as: 'buyLinks' }],
      order: [['createDate', 'DESC']],
      limit: limit * 2,
    };
    if (excludedIds.size > 0) {
      newestQuery.where = { id: { [Op.notIn]: Array.from(excludedIds) } };
    }
    const rows = await models.Book.findAll(newestQuery);
    return diversifyBooks(rows, limit, Math.max(2, Math.ceil(limit / 2)));
  }

  /**
   * Đề xuất cá nhân hóa "Dành cho bạn" (GET /api/ai/recommend/for-me)
   * Tính vector sở thích người dùng từ sách yêu thích, hỗ trợ khởi đầu lạnh đa dạng thể loại (Cold Start)
   */
  async getForYouRecommendations({ user = null, limit = 8 } = {}) {
    const maxLimit = Math.min(20, Math.max(1, parseInt(limit, 10) || 8));
    const favoritedBookIds = new Set();

    // A. Người dùng đã đăng nhập: Tính toán dựa trên Sách yêu thích
    if (user && user.id) {
      const favorites = await models.Favorite.findAll({
        where: { userId: user.id },
      });

      if (favorites.length > 0) {
        favorites.forEach((f) => favoritedBookIds.add(f.bookId));

        // 1. Tính vector sở thích có trọng số
        let weightedSum = null;
        let validWeightCount = 0;

        for (const fav of favorites) {
          // Bỏ qua nếu đánh giá <= 2 sao (ghét/không thích)
          if (fav.rating !== null && fav.rating !== undefined && fav.rating <= 2) {
            continue;
          }

          let weight = 1.0;
          if (fav.rating >= 4) weight = 1.5;
          else if (fav.rating === 3) weight = 1.0;

          const vec = embeddingService.vectorIndex ? embeddingService.vectorIndex.get(fav.bookId) : null;
          if (vec && vec.length > 0) {
            if (!weightedSum) {
              weightedSum = new Float32Array(vec.length);
            }
            if (vec.length !== weightedSum.length) {
              continue;
            }
            for (let i = 0; i < vec.length; i++) {
              weightedSum[i] += vec[i] * weight;
            }
            validWeightCount++;
          }
        }

        // 2. Nếu tính được vector sở thích từ embedding
        if (weightedSum && validWeightCount > 0) {
          const userPrefVector = normalizeVector(weightedSum);
          const candidates = embeddingService.findSimilarVectors(userPrefVector, 60);

          // Loại các sách đã thích và lọc ngưỡng tương đồng tối thiểu
          const candidateMatches = candidates.filter(
            (m) => !favoritedBookIds.has(m.bookId) && m.score >= MIN_FOR_YOU_SCORE,
          );

          if (candidateMatches.length > 0) {
            const candidateIds = candidateMatches.slice(0, 40).map((m) => m.bookId);
            const foundBooks = await models.Book.findAll({
              where: { id: { [Op.in]: candidateIds } },
              include: [{ model: models.BookBuyLink, as: 'buyLinks' }],
            });

            const preferredGenres = Array.isArray(user.preferredGenres) ? user.preferredGenres : [];
            const scoreMap = new Map(candidateMatches.map((m) => [m.bookId, m.score]));

            // Áp dụng thưởng +0.1 nếu sách thuộc thể loại yêu thích của người dùng
            foundBooks.forEach((book) => {
              let finalScore = scoreMap.get(book.id) || 0;
              if (preferredGenres.includes(book.productType)) {
                finalScore += 0.1;
              }
              book.setDataValue('recScore', finalScore);
            });

            foundBooks.sort((a, b) => b.getDataValue('recScore') - a.getDataValue('recScore'));
            return diversifyBooks(foundBooks, maxLimit, Math.max(2, Math.ceil(maxLimit / 2)));
          }
        }
      }

      // Khởi đầu lạnh cho người dùng mới chưa có yêu thích nhưng có thể loại quan tâm
      const userGenres = Array.isArray(user.preferredGenres) ? user.preferredGenres : [];
      if (userGenres.length > 0) {
        const genreWhere = { productType: { [Op.in]: userGenres } };
        if (favoritedBookIds.size > 0) {
          genreWhere.id = { [Op.notIn]: Array.from(favoritedBookIds) };
        }
        const genreBooks = await models.Book.findAll({
          where: genreWhere,
          include: [{ model: models.BookBuyLink, as: 'buyLinks' }],
          order: [['createDate', 'DESC']],
          limit: maxLimit * 3,
        });

        if (genreBooks.length > 0) {
          return diversifyBooks(genreBooks, maxLimit, Math.max(2, Math.ceil(maxLimit / userGenres.length)));
        }
      }
    }

    // B. Khởi đầu lạnh chung (Cold Start cho khách hoặc người dùng chưa có dữ liệu):
    // Lấy sách "Được yêu thích nhiều nhất", nếu thiếu thì bổ sung sách đa dạng thể loại
    try {
      const favQuery = {
        attributes: [
          'bookId',
          [models.sequelize.fn('COUNT', models.sequelize.col('book_id')), 'favCount'],
        ],
        group: ['bookId'],
        order: [[models.sequelize.literal('favCount'), 'DESC']],
        limit: maxLimit * 2,
        raw: true,
      };
      if (favoritedBookIds.size > 0) {
        favQuery.where = { bookId: { [Op.notIn]: Array.from(favoritedBookIds) } };
      }

      const topFavorites = await models.Favorite.findAll(favQuery);
      const topBookIds = topFavorites.map((f) => f.bookId);

      if (topBookIds.length > 0) {
        const popularBooksRaw = await models.Book.findAll({
          where: { id: { [Op.in]: topBookIds } },
          include: [{ model: models.BookBuyLink, as: 'buyLinks' }],
        });

        // Khôi phục đúng thứ tự độ phổ biến theo topBookIds và đảm bảo đa dạng thể loại
        const popularMap = new Map(popularBooksRaw.map((b) => [b.id, b]));
        const popularOrdered = topBookIds.map((bid) => popularMap.get(bid)).filter(Boolean);
        const popularBooks = diversifyBooks(popularOrdered, maxLimit, Math.max(2, Math.ceil(maxLimit / 2)));

        if (popularBooks.length >= maxLimit) {
          return popularBooks.slice(0, maxLimit);
        }

        // Bổ sung thêm sách mới đa dạng thể loại cho đủ limit (loại trừ sách đã thích/đã lấy)
        const excludedIds = new Set([...popularBooks.map((b) => b.id), ...favoritedBookIds]);
        const remainingLimit = maxLimit - popularBooks.length;
        const diverseNewBooks = await this.getDiverseNewestBooks(remainingLimit, excludedIds);

        return [...popularBooks, ...diverseNewBooks].slice(0, maxLimit);
      }
    } catch (_err) {
      // Bỏ qua lỗi truy vấn favorites nếu DB trống
    }

    // Cuối cùng: Danh sách sách mới đa dạng thể loại (loại trừ sách đã thích/đánh giá thấp)
    return this.getDiverseNewestBooks(maxLimit, favoritedBookIds);
  }
}

module.exports = new RecommendService();

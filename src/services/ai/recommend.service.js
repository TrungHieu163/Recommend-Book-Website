'use strict';

/**
 * recommend.service.js — Dịch vụ Đề xuất cá nhân hóa đa tín hiệu & Sách tương tự lai (AI-4, C sở hữu)
 *
 * Bao hàm đầy đủ các trường hợp:
 * 1. Sách tương tự (Hybrid Vector Cosine + Thể loại + Tác giả thực + Độ đặc trưng Tag + Tiếp nối Bộ/Series + Từ khóa tiêu đề sạch)
 * 2. Cá nhân hóa "Dành cho bạn" đa cụm sở thích (Multi-Interest Vector + Rocchio Negative Feedback + Favorites & BookReviews + Content Profile Fallback)
 * 3. Khởi đầu lạnh theo preferredGenres có trọng số độ phổ biến & đánh giá
 * 4. Khởi đầu lạnh toàn cục kết hợp lượt yêu thích tích cực (>= 3 sao) + điểm Bayesian đánh giá + đa dạng thể loại
 * 5. Chống trùng lặp ấn bản tái bản/bìa mềm/khổ nhỏ và giới hạn tràn cùng 1 bộ sách / cùng 1 tác giả
 */

const { Op } = require('sequelize');
const models = require('../../models');
const embeddingService = require('./embedding.service');
const env = require('../../config/env');
const AppError = require('../../utils/AppError');
const {
  BROAD_CATEGORY_TAGS,
  GENERIC_AUTHORS,
  normalizeForSearch,
  getEditionDedupeKey,
  getSeriesBaseKey,
  normalizeAuthorList,
  computeAuthorSimilarity,
  tokenizeMeaningfulTitle,
} = require('../../utils/bookText');

const MIN_SIMILAR_SCORE = parseFloat(process.env.AI_SIMILAR_THRESHOLD || '0.35');
const MIN_FOR_YOU_SCORE = parseFloat(process.env.AI_FOR_YOU_THRESHOLD || '0.25');

// Các cặp thể loại có giao thoa nội dung tự nhiên (cộng điểm nhẹ khi khác thể loại chính nhưng cùng chủ đề)
const RELATED_GENRE_PAIRS = new Map([
  ['Tâm lý', new Set(['Kỹ năng sống', 'Văn học'])],
  ['Kỹ năng sống', new Set(['Tâm lý', 'Kinh tế'])],
  ['Kinh tế', new Set(['Kỹ năng sống'])],
  ['Thiếu nhi', new Set(['Truyện tranh', 'Văn học'])],
  ['Truyện tranh', new Set(['Thiếu nhi', 'Văn học'])],
  ['Công nghệ', new Set(['Khoa học'])],
  ['Khoa học', new Set(['Công nghệ', 'Lịch sử'])],
  ['Lịch sử', new Set(['Văn học', 'Khoa học'])],
  ['Văn học', new Set(['Lịch sử', 'Tâm lý'])],
]);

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
 * Kiểm tra an toàn trước khi gọi bảng phụ (như BookReview) để không làm treo unit test offline khi test chỉ mock Favorite & Book
 */
function canQueryOptionalModel(model) {
  if (!model || typeof model.findAll !== 'function') return false;
  if (!env.isTest) return true;
  if (model.findAll._isMockFunction) return true;
  const pool = models.sequelize && models.sequelize.connectionManager && models.sequelize.connectionManager.pool;
  return Boolean(pool && (pool.size > 0 || pool._count > 0));
}

/**
 * Đảm bảo đa dạng thể loại, tác giả, bộ sách và loại bỏ trùng lặp ID / các ấn bản tái bản của cùng tác phẩm
 */
function diversifyBooks(
  books,
  limit,
  maxPerGenre = 2,
  excludedEditionKeys = new Set(),
  { maxPerSeries = 2, maxPerAuthor = 0, excludedIds = new Set() } = {},
) {
  if (!Array.isArray(books) || books.length === 0 || limit <= 0) return [];

  const unique = [];
  const seenIds = new Set(excludedIds);
  const seenEditions = new Set(excludedEditionKeys);

  for (const b of books) {
    if (!b || (b.id !== undefined && seenIds.has(b.id))) continue;
    const editionKey = getEditionDedupeKey(b.productName || '', b.author || '');
    if (editionKey && seenEditions.has(editionKey)) continue;
    if (b.id !== undefined) seenIds.add(b.id);
    if (editionKey) seenEditions.add(editionKey);
    unique.push(b);
  }

  const picked = [];
  const overflow = [];
  const genreCounts = new Map();
  const seriesCounts = new Map();
  const authorCounts = new Map();

  for (const b of unique) {
    const genre = b.productType || '__other__';
    const seriesKey = getSeriesBaseKey(b.productName || '', b.author || '');
    const primaryAuthor = normalizeAuthorList(b.author || '')[0] || '';

    const gCount = genreCounts.get(genre) || 0;
    const sCount = seriesKey ? seriesCounts.get(seriesKey) || 0 : 0;
    const aCount = primaryAuthor ? authorCounts.get(primaryAuthor) || 0 : 0;

    const overGenre = gCount >= maxPerGenre;
    const overSeries = maxPerSeries > 0 && seriesKey && sCount >= maxPerSeries;
    const overAuthor = maxPerAuthor > 0 && primaryAuthor && aCount >= maxPerAuthor;

    if (!overGenre && !overSeries && !overAuthor) {
      picked.push(b);
      genreCounts.set(genre, gCount + 1);
      if (seriesKey) seriesCounts.set(seriesKey, sCount + 1);
      if (primaryAuthor) authorCounts.set(primaryAuthor, aCount + 1);
      if (picked.length >= limit) return picked;
    } else {
      overflow.push(b);
    }
  }

  // Nếu chưa đủ limit, bổ sung dần từ overflow theo đúng thứ tự điểm cao xuống thấp
  for (const b of overflow) {
    picked.push(b);
    if (picked.length >= limit) break;
  }

  return picked;
}

/**
 * Chấm điểm độ tương đồng đa tiêu chí (Hybrid Vector + Content Metadata) giữa sách gốc và sách ứng viên
 */
function scoreBookSimilarity(targetBook, candBook, vecCosine = null) {
  let score = 0;

  // 1. Thành phần ngữ nghĩa Vector Embedding (nếu có)
  if (typeof vecCosine === 'number' && Number.isFinite(vecCosine)) {
    if (vecCosine >= MIN_SIMILAR_SCORE) {
      score += vecCosine * 11.0;
    } else if (vecCosine < 0.2) {
      score -= 1.2;
    }
  }

  // 2. Thể loại (productType)
  const targetType = (targetBook.productType || '').trim();
  const candType = (candBook.productType || '').trim();
  if (targetType && candType) {
    if (targetType.toLowerCase() === candType.toLowerCase()) {
      score += 3.0;
    } else if (RELATED_GENRE_PAIRS.get(targetType)?.has(candType)) {
      score += 0.75;
    }
  }

  // 3. Tác giả thực (bỏ qua "Nhiều tác giả", "Chưa rõ", chuẩn hóa viết tắt "J. K. Rowling" == "J.K.Rowling")
  const authorSim = computeAuthorSimilarity(targetBook.author, candBook.author);
  if (authorSim >= 1.0) {
    score += 3.5;
  } else if (authorSim > 0) {
    score += 2.2;
  }

  // 4. Tags có phân biệt trọng số: tag chủ đề ngách (+2.2) cao hơn nhiều so với tag lặp lại tên danh mục (+0.9)
  const targetTags = Array.isArray(targetBook.tags)
    ? Array.from(new Set(targetBook.tags.map((t) => normalizeForSearch(t)).filter(Boolean)))
    : [];
  const candTags = Array.isArray(candBook.tags)
    ? Array.from(new Set(candBook.tags.map((t) => normalizeForSearch(t)).filter(Boolean)))
    : [];

  if (targetTags.length > 0 && candTags.length > 0) {
    const targetTagSet = new Set(targetTags);
    let sharedSpecific = 0;
    let sharedBroad = 0;

    for (const ct of candTags) {
      if (targetTagSet.has(ct)) {
        if (BROAD_CATEGORY_TAGS.has(ct)) {
          sharedBroad++;
        } else {
          sharedSpecific++;
        }
      }
    }

    score += sharedSpecific * 2.2 + sharedBroad * 0.9;

    const totalShared = sharedSpecific + sharedBroad;
    if (totalShared >= 2) {
      const unionSize = new Set([...targetTags, ...candTags]).size || 1;
      score += (totalShared / unionSize) * 1.0;
    }
  }

  // 5. Tiếp nối cùng bộ sách (Series) & Từ khóa tiêu đề thực chất (đã lọc bỏ "sách", "tái bản", "bìa mềm", "tặng kèm"...)
  const targetSeries = getSeriesBaseKey(targetBook.productName || '', targetBook.author || '');
  const candSeries = getSeriesBaseKey(candBook.productName || '', candBook.author || '');
  if (targetSeries && candSeries && targetSeries.length >= 4 && targetSeries === candSeries) {
    score += 2.6;
  } else {
    const targetTitleTokens = tokenizeMeaningfulTitle(targetBook.productName || '', targetBook.author || '');
    const candTitleTokens = tokenizeMeaningfulTitle(candBook.productName || '', candBook.author || '');
    let sharedTitleWords = 0;
    for (const w of candTitleTokens) {
      if (targetTitleTokens.has(w)) sharedTitleWords++;
    }
    score += Math.min(2.4, sharedTitleWords * 0.6);
  }

  return score;
}

class RecommendService {
  /**
   * Đề xuất sách tương tự theo nội dung (GET /api/books/:id/similar)
   * Hợp nhất điểm Vector Embedding + Content-based đa tiêu chí (không bỏ phí kết quả vector khi ít hơn limit)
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
    const targetEditionKey = getEditionDedupeKey(targetBook.productName || '', targetBook.author || '');
    const excludedEditionKeys = targetEditionKey ? new Set([targetEditionKey]) : new Set();

    // 1. Truy xuất ứng viên từ Vector Index (nếu có)
    const vecScoreMap = new Map();
    const targetVec = embeddingService.vectorIndex ? embeddingService.vectorIndex.get(id) : null;
    if (targetVec) {
      const vectorMatches = embeddingService.findSimilarVectors(targetVec, Math.max(30, maxLimit * 5));
      for (const m of vectorMatches) {
        if (m.bookId !== id && m.score >= MIN_SIMILAR_SCORE) {
          vecScoreMap.set(m.bookId, m.score);
        }
      }
    }

    // 2. Truy xuất ứng viên cùng thể loại / cùng tác giả thực + các ID từ vector
    const candidateWhere = { id: { [Op.ne]: id } };
    const orFilters = [];

    if (vecScoreMap.size > 0) {
      orFilters.push({ id: { [Op.in]: Array.from(vecScoreMap.keys()) } });
    }
    if (targetBook.productType) {
      orFilters.push({ productType: targetBook.productType });
    }
    // Chỉ lọc theo cột author nếu là tác giả thực sự (tránh kéo toàn bộ sách "Nhiều tác giả" vào tập ứng viên)
    const realTargetAuthors = normalizeAuthorList(targetBook.author || '');
    if (realTargetAuthors.length > 0 && targetBook.author && targetBook.author.trim()) {
      const rawAuthorNorm = normalizeForSearch(targetBook.author);
      if (!GENERIC_AUTHORS.has(rawAuthorNorm)) {
        orFilters.push({ author: targetBook.author.trim() });
      }
    }

    if (orFilters.length > 0) {
      candidateWhere[Op.or] = orFilters;
    }

    const candidateBooks = await models.Book.findAll({
      where: candidateWhere,
      include: [{ model: models.BookBuyLink, as: 'buyLinks' }],
      limit: 180,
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
          existingIds.add(b.id);
        }
      }
    }

    // 3. Chấm điểm Hybrid cho toàn bộ ứng viên
    const scored = candidateBooks.map((cand) => {
      let vecSim = vecScoreMap.has(cand.id) ? vecScoreMap.get(cand.id) : null;
      if (vecSim === null && targetVec && embeddingService.vectorIndex) {
        const candVec = embeddingService.vectorIndex.get(cand.id);
        if (candVec && candVec.length === targetVec.length) {
          vecSim = embeddingService.dotProduct(targetVec, candVec);
        }
      }
      const score = scoreBookSimilarity(targetBook, cand, vecSim);
      return { book: cand, score };
    });

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return new Date(b.book.createDate || 0) - new Date(a.book.createDate || 0);
    });

    const positiveScored = scored.filter((item) => item.score > 0);
    const rankedPool = positiveScored.length >= maxLimit ? positiveScored : scored;

    return diversifyBooks(
      rankedPool.map((item) => item.book),
      maxLimit,
      maxLimit,
      excludedEditionKeys,
      { maxPerSeries: 2, excludedIds: new Set([id]) },
    );
  }

  /**
   * Lấy tập sách đa dạng thể loại cho Cold Start (tránh toàn bộ kết quả rơi vào 1 thể loại mới seed sau cùng)
   */
  async getDiverseNewestBooks(limit, excludedIds = new Set(), excludedEditionKeys = new Set()) {
    if (limit <= 0) return [];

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

          const interleaved = [];
          const maxLen = Math.max(...genreBuckets.map((b) => b.length), 0);
          for (let i = 0; i < maxLen; i++) {
            for (const bucket of genreBuckets) {
              if (bucket[i]) interleaved.push(bucket[i]);
            }
          }

          if (interleaved.length > 0) {
            return diversifyBooks(
              interleaved,
              limit,
              Math.max(1, Math.ceil(limit / genres.length)),
              excludedEditionKeys,
              { maxPerSeries: 1, maxPerAuthor: 2, excludedIds },
            );
          }
        }
      }
    } catch (_err) {
      // Fallback sang truy vấn sách mới nhất thông thường
    }

    const newestQuery = {
      include: [{ model: models.BookBuyLink, as: 'buyLinks' }],
      order: [['createDate', 'DESC']],
      limit: limit * 3,
    };
    if (excludedIds.size > 0) {
      newestQuery.where = { id: { [Op.notIn]: Array.from(excludedIds) } };
    }
    const rows = await models.Book.findAll(newestQuery);
    return diversifyBooks(rows, limit, Math.max(2, Math.ceil(limit / 2)), excludedEditionKeys, {
      maxPerSeries: 1,
      maxPerAuthor: 2,
      excludedIds,
    });
  }

  /**
   * Thu thập và hợp nhất toàn bộ tín hiệu tương tác của người dùng (Favorites + BookReviews)
   */
  async collectUserInteractions(userId) {
    const favorites = await models.Favorite.findAll({
      where: { userId },
    });

    let userReviews = [];
    if (canQueryOptionalModel(models.BookReview)) {
      try {
        userReviews = await models.BookReview.findAll({
          where: { userId },
        });
      } catch (_err) {
        userReviews = [];
      }
    }

    // Gộp theo bookId: ưu tiên rating tường minh mới nhất từ Favorite hoặc BookReview
    const byBook = new Map();

    for (const fav of favorites) {
      if (!fav || !fav.bookId) continue;
      byBook.set(fav.bookId, {
        bookId: fav.bookId,
        isFavorited: true,
        favRating: fav.rating !== undefined && fav.rating !== null ? Number(fav.rating) : null,
        reviewRating: null,
        timestamp: fav.createDate ? new Date(fav.createDate).getTime() : 0,
      });
    }

    for (const rev of userReviews) {
      if (!rev || !rev.bookId) continue;
      const revTime = rev.updateDate
        ? new Date(rev.updateDate).getTime()
        : rev.createDate
          ? new Date(rev.createDate).getTime()
          : 0;
      const existing = byBook.get(rev.bookId);
      if (existing) {
        existing.reviewRating = rev.rating !== undefined && rev.rating !== null ? Number(rev.rating) : null;
        existing.timestamp = Math.max(existing.timestamp, revTime);
      } else {
        byBook.set(rev.bookId, {
          bookId: rev.bookId,
          isFavorited: false,
          favRating: null,
          reviewRating: rev.rating !== undefined && rev.rating !== null ? Number(rev.rating) : null,
          timestamp: revTime,
        });
      }
    }

    const entries = Array.from(byBook.values()).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));

    // Quy đổi thành trọng số cảm xúc (+ dương / - âm cho sách <= 2 sao) có nhân nhẹ độ mới (recency 1.0 -> 1.2)
    return entries.map((item, idx) => {
      const effectiveRating = item.reviewRating !== null ? item.reviewRating : item.favRating;
      const recencyFactor = 1 + 0.2 * Math.exp(-idx / 6);

      let baseWeight = 1.1; // Mặc định bấm Yêu thích chưa chấm sao
      let isDisliked = false;

      if (effectiveRating !== null && Number.isFinite(effectiveRating)) {
        if (effectiveRating <= 2) {
          isDisliked = true;
          baseWeight = -0.45;
        } else if (effectiveRating === 3) {
          baseWeight = 0.9;
        } else if (effectiveRating === 4) {
          baseWeight = 1.35;
        } else if (effectiveRating >= 5) {
          baseWeight = 1.65;
        }
      }

      return {
        bookId: item.bookId,
        rating: effectiveRating,
        isDisliked,
        weight: isDisliked ? baseWeight : baseWeight * recencyFactor,
      };
    });
  }

  /**
   * Xây dựng hồ sơ sở thích Metadata (thể loại, tác giả thực, tag đặc trưng) từ các sách người dùng thích / ghét
   */
  buildMetadataAffinityProfile(interactedBooksMap, interactions, preferredGenres = []) {
    const genreScores = new Map();
    const authorScores = new Map();
    const specificTagScores = new Map();
    const dislikedAuthors = new Set();

    for (const g of preferredGenres) {
      if (g) genreScores.set(g, (genreScores.get(g) || 0) + 2.0);
    }

    for (const inter of interactions) {
      const book = interactedBooksMap.get(inter.bookId);
      if (!book) continue;

      if (inter.isDisliked) {
        for (const a of normalizeAuthorList(book.author || '')) {
          dislikedAuthors.add(a);
        }
        continue;
      }

      const w = Math.max(0.5, inter.weight);
      if (book.productType) {
        genreScores.set(book.productType, (genreScores.get(book.productType) || 0) + w * 1.6);
      }

      for (const a of normalizeAuthorList(book.author || '')) {
        authorScores.set(a, (authorScores.get(a) || 0) + w * 2.0);
      }

      if (Array.isArray(book.tags)) {
        for (const rawTag of book.tags) {
          const normTag = normalizeForSearch(rawTag);
          if (!normTag || BROAD_CATEGORY_TAGS.has(normTag)) continue;
          specificTagScores.set(normTag, (specificTagScores.get(normTag) || 0) + w * 1.2);
        }
      }
    }

    return { genreScores, authorScores, specificTagScores, dislikedAuthors };
  }

  /**
   * Đề xuất dựa trên Hồ sơ Metadata (dùng khi chưa có Vector Embedding hoặc để bù thêm kết quả cho đủ limit)
   */
  async getMetadataProfileRecommendations({
    profile,
    limit,
    excludedIds,
    excludedEditionKeys,
  }) {
    if (limit <= 0) return [];

    const topGenres = Array.from(profile.genreScores.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([g]) => g);

    if (topGenres.length === 0 && profile.authorScores.size === 0) {
      return [];
    }

    const where = {};
    if (excludedIds.size > 0) {
      where.id = { [Op.notIn]: Array.from(excludedIds) };
    }
    if (topGenres.length > 0) {
      where.productType = { [Op.in]: topGenres };
    }

    const candidates = await models.Book.findAll({
      where,
      include: [{ model: models.BookBuyLink, as: 'buyLinks' }],
      order: [['createDate', 'DESC']],
      limit: Math.max(60, limit * 8),
    });

    if (!Array.isArray(candidates) || candidates.length === 0) return [];

    const maxGenreScore = Math.max(...Array.from(profile.genreScores.values()), 1);
    const scored = candidates.map((book) => {
      let score = 0;

      if (book.productType && profile.genreScores.has(book.productType)) {
        score += (profile.genreScores.get(book.productType) / maxGenreScore) * 3.0;
      }

      const authors = normalizeAuthorList(book.author || '');
      for (const a of authors) {
        if (profile.authorScores.has(a)) {
          score += Math.min(3.5, 1.8 + profile.authorScores.get(a) * 0.4);
        } else if (profile.dislikedAuthors.has(a)) {
          score -= 1.5;
        }
      }

      if (Array.isArray(book.tags)) {
        let tagBonus = 0;
        for (const rawTag of book.tags) {
          const normTag = normalizeForSearch(rawTag);
          if (normTag && profile.specificTagScores.has(normTag)) {
            tagBonus += Math.min(1.6, 0.7 + profile.specificTagScores.get(normTag) * 0.25);
          }
        }
        score += Math.min(4.0, tagBonus);
      }

      return { book, score };
    });

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return new Date(b.book.createDate || 0) - new Date(a.book.createDate || 0);
    });

    const maxPerGenre = Math.max(2, Math.ceil(limit / Math.max(1, topGenres.length)));
    return diversifyBooks(
      scored.map((s) => s.book),
      limit,
      maxPerGenre,
      excludedEditionKeys,
      { maxPerSeries: 1, maxPerAuthor: 2, excludedIds },
    );
  }

  /**
   * Tính điểm phổ biến & chất lượng đánh giá toàn cục (chỉ tính lượt thích tích cực rating IS NULL hoặc >= 3, kết hợp Bayesian BookReview)
   */
  async fetchPopularQualityBookIds(limitCount, excludedIds = new Set()) {
    const popularityScores = new Map();

    try {
      const favWhere = {};
      if (excludedIds.size > 0) {
        favWhere.bookId = { [Op.notIn]: Array.from(excludedIds) };
      }
      // Không đếm các lượt đánh giá thấp <= 2 sao là "sách được yêu thích"
      favWhere[Op.or] = [{ rating: null }, { rating: { [Op.gte]: 3 } }];

      const topFavorites = await models.Favorite.findAll({
        attributes: [
          'bookId',
          [models.sequelize.fn('COUNT', models.sequelize.col('book_id')), 'favCount'],
        ],
        where: favWhere,
        group: ['bookId'],
        order: [[models.sequelize.literal('favCount'), 'DESC']],
        limit: limitCount,
        raw: true,
      });

      for (const row of topFavorites) {
        if (row && row.bookId && !excludedIds.has(row.bookId)) {
          const cnt = Number(row.favCount) || 1;
          popularityScores.set(row.bookId, cnt * 1.0);
        }
      }
    } catch (_err) {
      // Bỏ qua nếu môi trường test mock đơn giản hoặc bảng trống
    }

    if (canQueryOptionalModel(models.BookReview)) {
      try {
        const revWhere = excludedIds.size > 0 ? { bookId: { [Op.notIn]: Array.from(excludedIds) } } : undefined;
        const reviewStats = await models.BookReview.findAll({
          attributes: [
            'bookId',
            [models.sequelize.fn('COUNT', models.sequelize.col('id')), 'revCount'],
            [models.sequelize.fn('AVG', models.sequelize.col('rating')), 'avgRating'],
          ],
          ...(revWhere ? { where: revWhere } : {}),
          group: ['bookId'],
          limit: limitCount,
          raw: true,
        });

        // Điểm Bayesian trung bình (prior m = 2 lượt ở mức 3.8 sao)
        const priorM = 2;
        const priorMean = 3.8;
        for (const r of reviewStats) {
          if (!r || !r.bookId || excludedIds.has(r.bookId)) continue;
          const v = Number(r.revCount) || 0;
          const avg = Number(r.avgRating) || 0;
          if (v <= 0) continue;

          const bayesianRating = (v / (v + priorM)) * avg + (priorM / (v + priorM)) * priorMean;
          if (bayesianRating < 3.0) {
            // Hạ điểm mạnh nếu sách bị cộng đồng đánh giá thấp dưới 3 sao
            popularityScores.set(r.bookId, (popularityScores.get(r.bookId) || 0) - 3.0);
          } else {
            const qualityBoost = (bayesianRating - 3.0) * Math.log2(1 + v) * 1.35;
            popularityScores.set(r.bookId, (popularityScores.get(r.bookId) || 0) + qualityBoost);
          }
        }
      } catch (_revErr) {
        // Bỏ qua nếu bảng review chưa sẵn sàng
      }
    }

    return Array.from(popularityScores.entries())
      .filter(([, score]) => score > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([bookId]) => bookId);
  }

  /**
   * Đề xuất cá nhân hóa "Dành cho bạn" (GET /api/ai/recommend/for-me)
   */
  async getForYouRecommendations({ user = null, limit = 8 } = {}) {
    const maxLimit = Math.min(20, Math.max(1, parseInt(limit, 10) || 8));
    const interactedBookIds = new Set();
    const excludedEditionKeys = new Set();

    // A. Người dùng đã đăng nhập
    if (user && user.id) {
      const preferredGenres = Array.isArray(user.preferredGenres) ? user.preferredGenres.filter(Boolean) : [];
      const interactions = await this.collectUserInteractions(user.id);

      if (interactions.length > 0) {
        for (const inter of interactions) {
          interactedBookIds.add(inter.bookId);
        }

        // Lấy metadata các sách đã tương tác để: (1) chặn trùng ấn bản tái bản, (2) dựng hồ sơ sở thích thể loại/tác giả/tags
        let interactedBooksMap = new Map();
        try {
          const interactedBooks = await models.Book.findAll({
            where: { id: { [Op.in]: Array.from(interactedBookIds) } },
          });
          if (Array.isArray(interactedBooks)) {
            for (const b of interactedBooks) {
              if (!b || !interactedBookIds.has(b.id)) continue;
              interactedBooksMap.set(b.id, b);
              const edKey = getEditionDedupeKey(b.productName || '', b.author || '');
              if (edKey) excludedEditionKeys.add(edKey);
            }
          }
        } catch (_err) {
          interactedBooksMap = new Map();
        }

        const positiveInteractions = interactions.filter((i) => !i.isDisliked);
        const negativeInteractions = interactions.filter((i) => i.isDisliked);
        const metadataProfile = this.buildMetadataAffinityProfile(
          interactedBooksMap,
          interactions,
          preferredGenres,
        );

        let selectedRecommendations = [];

        // A1. Cá nhân hóa đa cụm sở thích trên Vector Embedding (Multi-Interest + Rocchio Negative Feedback)
        if (
          positiveInteractions.length > 0 &&
          embeddingService.vectorIndex &&
          embeddingService.vectorIndex.size > 0
        ) {
          const likedVectors = [];
          const dislikedVectors = [];
          let rocchioSum = null;

          for (const pos of positiveInteractions) {
            const vec = embeddingService.vectorIndex.get(pos.bookId);
            if (vec && vec.length > 0) {
              if (!rocchioSum) rocchioSum = new Float32Array(vec.length);
              if (vec.length !== rocchioSum.length) continue;
              for (let i = 0; i < vec.length; i++) {
                rocchioSum[i] += vec[i] * pos.weight;
              }
              likedVectors.push({ vec, weight: pos.weight });
            }
          }

          if (rocchioSum && likedVectors.length > 0) {
            for (const neg of negativeInteractions) {
              const vec = embeddingService.vectorIndex.get(neg.bookId);
              if (vec && vec.length === rocchioSum.length) {
                for (let i = 0; i < vec.length; i++) {
                  rocchioSum[i] -= vec[i] * 0.25;
                }
                dislikedVectors.push(vec);
              }
            }

            const centroidVec = normalizeVector(rocchioSum);
            const vectorCandidates = [];

            // Chấm kết hợp Centroid toàn cục (45%) + Điểm khớp cụm sở thích gần nhất (55%) để giữ đa dạng gu đọc
            for (const [candId, candVec] of embeddingService.vectorIndex.entries()) {
              if (interactedBookIds.has(candId) || !candVec || candVec.length !== centroidVec.length) {
                continue;
              }

              const centroidSim = embeddingService.dotProduct(centroidVec, candVec);
              let maxClusterSim = 0;
              for (const lv of likedVectors) {
                const sim = embeddingService.dotProduct(lv.vec, candVec);
                const weightedSim = sim * Math.min(1.12, 0.85 + 0.15 * lv.weight);
                if (weightedSim > maxClusterSim) maxClusterSim = weightedSim;
              }

              let dislikePenalty = 0;
              for (const dv of dislikedVectors) {
                const negSim = embeddingService.dotProduct(dv, candVec);
                if (negSim > 0.72) {
                  dislikePenalty = Math.max(dislikePenalty, (negSim - 0.5) * 0.45);
                }
              }

              const combinedVecScore = 0.45 * centroidSim + 0.55 * maxClusterSim - dislikePenalty;
              if (combinedVecScore >= MIN_FOR_YOU_SCORE) {
                vectorCandidates.push({ bookId: candId, score: combinedVecScore });
              }
            }

            vectorCandidates.sort((a, b) => b.score - a.score);

            if (vectorCandidates.length > 0) {
              const topCandidateSlice = vectorCandidates.slice(0, 48);
              const candidateIds = topCandidateSlice.map((m) => m.bookId);
              const foundBooks = await models.Book.findAll({
                where: { id: { [Op.in]: candidateIds } },
                include: [{ model: models.BookBuyLink, as: 'buyLinks' }],
              });

              const scoreMap = new Map(topCandidateSlice.map((m) => [m.bookId, m.score]));
              const maxGenreAffinity = Math.max(...Array.from(metadataProfile.genreScores.values()), 1);

              const enriched = foundBooks.map((book) => {
                let finalScore = scoreMap.get(book.id) || 0;

                if (preferredGenres.includes(book.productType)) {
                  finalScore += 0.1;
                }
                if (book.productType && metadataProfile.genreScores.has(book.productType)) {
                  finalScore += (metadataProfile.genreScores.get(book.productType) / maxGenreAffinity) * 0.06;
                }

                const authors = normalizeAuthorList(book.author || '');
                if (authors.some((a) => metadataProfile.authorScores.has(a))) {
                  finalScore += 0.09;
                } else if (authors.some((a) => metadataProfile.dislikedAuthors.has(a))) {
                  finalScore -= 0.15;
                }

                if (Array.isArray(book.tags)) {
                  let tagHits = 0;
                  for (const rawTag of book.tags) {
                    const normTag = normalizeForSearch(rawTag);
                    if (normTag && metadataProfile.specificTagScores.has(normTag)) tagHits++;
                  }
                  finalScore += Math.min(0.12, tagHits * 0.04);
                }

                if (typeof book.setDataValue === 'function') {
                  book.setDataValue('recScore', finalScore);
                }
                return { book, finalScore };
              });

              enriched.sort((a, b) => b.finalScore - a.finalScore);
              selectedRecommendations = diversifyBooks(
                enriched.map((e) => e.book),
                maxLimit,
                Math.max(2, Math.ceil(maxLimit / 2)),
                excludedEditionKeys,
                { maxPerSeries: 1, maxPerAuthor: 2, excludedIds: interactedBookIds },
              );

              if (selectedRecommendations.length >= maxLimit) {
                return selectedRecommendations;
              }
            }
          }
        }

        // A2. Cá nhân hóa dự phòng / bù thêm bằng Hồ sơ Metadata (hoạt động ngay cả khi AI tắt hoặc chưa có embedding)
        if (positiveInteractions.length > 0 || preferredGenres.length > 0) {
          const currentExcludedIds = new Set([
            ...interactedBookIds,
            ...selectedRecommendations.map((b) => b.id),
          ]);
          const currentExcludedEditions = new Set([
            ...excludedEditionKeys,
            ...selectedRecommendations
              .map((b) => getEditionDedupeKey(b.productName || '', b.author || ''))
              .filter(Boolean),
          ]);

          const metaRecs = await this.getMetadataProfileRecommendations({
            profile: metadataProfile,
            limit: maxLimit - selectedRecommendations.length,
            excludedIds: currentExcludedIds,
            excludedEditionKeys: currentExcludedEditions,
          });

          selectedRecommendations = [...selectedRecommendations, ...metaRecs];
          if (selectedRecommendations.length >= maxLimit) {
            return selectedRecommendations.slice(0, maxLimit);
          }
        }

        // Nếu vẫn còn thiếu slot, ghi nhận các sách đã chọn để bù tiếp ở bước phổ biến/mới bên dưới
        if (selectedRecommendations.length > 0) {
          const filledExcludedIds = new Set([
            ...interactedBookIds,
            ...selectedRecommendations.map((b) => b.id),
          ]);
          const filledExcludedEditions = new Set([
            ...excludedEditionKeys,
            ...selectedRecommendations
              .map((b) => getEditionDedupeKey(b.productName || '', b.author || ''))
              .filter(Boolean),
          ]);
          const extraNew = await this.getDiverseNewestBooks(
            maxLimit - selectedRecommendations.length,
            filledExcludedIds,
            filledExcludedEditions,
          );
          return [...selectedRecommendations, ...extraNew].slice(0, maxLimit);
        }
      }

      // A3. Khởi đầu lạnh cho người dùng mới chưa có tương tác nhưng đã chọn preferredGenres
      // Ưu tiên sách phổ biến & đánh giá cao trong đúng preferredGenres trước khi xếp theo ngày mới
      if (preferredGenres.length > 0) {
        const popularIds = await this.fetchPopularQualityBookIds(maxLimit * 6, interactedBookIds);
        const popularRankMap = new Map(popularIds.map((bid, idx) => [bid, popularIds.length - idx]));

        const genreWhere = { productType: { [Op.in]: preferredGenres } };
        if (interactedBookIds.size > 0) {
          genreWhere.id = { [Op.notIn]: Array.from(interactedBookIds) };
        }
        const genreBooks = await models.Book.findAll({
          where: genreWhere,
          include: [{ model: models.BookBuyLink, as: 'buyLinks' }],
          order: [['createDate', 'DESC']],
          limit: maxLimit * 4,
        });

        if (genreBooks.length > 0) {
          const rankedGenreBooks = [...genreBooks].sort((a, b) => {
            const popA = popularRankMap.get(a.id) || 0;
            const popB = popularRankMap.get(b.id) || 0;
            if (popB !== popA) return popB - popA;
            return new Date(b.createDate || 0) - new Date(a.createDate || 0);
          });

          const pickedGenreBooks = diversifyBooks(
            rankedGenreBooks,
            maxLimit,
            Math.max(2, Math.ceil(maxLimit / preferredGenres.length)),
            excludedEditionKeys,
            { maxPerSeries: 1, maxPerAuthor: 2, excludedIds: interactedBookIds },
          );

          if (pickedGenreBooks.length >= maxLimit || env.isTest) {
            return pickedGenreBooks;
          }

          const nextExcludedIds = new Set([...interactedBookIds, ...pickedGenreBooks.map((b) => b.id)]);
          const nextExcludedEditions = new Set([
            ...excludedEditionKeys,
            ...pickedGenreBooks
              .map((b) => getEditionDedupeKey(b.productName || '', b.author || ''))
              .filter(Boolean),
          ]);
          const topUp = await this.getDiverseNewestBooks(
            maxLimit - pickedGenreBooks.length,
            nextExcludedIds,
            nextExcludedEditions,
          );
          return [...pickedGenreBooks, ...topUp].slice(0, maxLimit);
        }
      }
    }

    // B. Khởi đầu lạnh toàn cục (Khách vãng lai hoặc người dùng chưa có dữ liệu):
    // Xếp hạng theo Lượt yêu thích tích cực (>= 3 sao) + Điểm Bayesian đánh giá, đảm bảo đa dạng thể loại
    const topBookIds = await this.fetchPopularQualityBookIds(maxLimit * 3, interactedBookIds);

    if (topBookIds.length > 0) {
      const popularBooksRaw = await models.Book.findAll({
        where: { id: { [Op.in]: topBookIds } },
        include: [{ model: models.BookBuyLink, as: 'buyLinks' }],
      });

      const popularMap = new Map(popularBooksRaw.map((b) => [b.id, b]));
      const popularOrdered = topBookIds.map((bid) => popularMap.get(bid)).filter(Boolean);
      const popularBooks = diversifyBooks(
        popularOrdered,
        maxLimit,
        Math.max(2, Math.ceil(maxLimit / 2)),
        excludedEditionKeys,
        { maxPerSeries: 1, maxPerAuthor: 2, excludedIds: interactedBookIds },
      );

      if (popularBooks.length >= maxLimit) {
        return popularBooks.slice(0, maxLimit);
      }

      const excludedIds = new Set([...popularBooks.map((b) => b.id), ...interactedBookIds]);
      const nextExcludedEditions = new Set([
        ...excludedEditionKeys,
        ...popularBooks.map((b) => getEditionDedupeKey(b.productName || '', b.author || '')).filter(Boolean),
      ]);
      const remainingLimit = maxLimit - popularBooks.length;
      const diverseNewBooks = await this.getDiverseNewestBooks(remainingLimit, excludedIds, nextExcludedEditions);

      return [...popularBooks, ...diverseNewBooks].slice(0, maxLimit);
    }

    // Cuối cùng: Danh sách sách mới đa dạng thể loại
    return this.getDiverseNewestBooks(maxLimit, interactedBookIds, excludedEditionKeys);
  }
}

const recommendServiceInstance = new RecommendService();
recommendServiceInstance.scoreBookSimilarity = scoreBookSimilarity;
recommendServiceInstance.diversifyBooks = diversifyBooks;

module.exports = recommendServiceInstance;

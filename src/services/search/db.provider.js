'use strict';

/**
 * db.provider.js — Tìm kiếm bằng MySQL đa tầng: Khớp chính xác + Cụm từ + Đa từ không liền kề (AND) + Cứu hộ truy vấn dài/gõ sai
 * Fallback khi không có Meilisearch hoặc SEARCH_PROVIDER=db, đồng thời cung cấp bộ dựng truy vấn cho book.service.js
 */

const { Op } = require('sequelize');
const models = require('../../models');
const escapeLike = require('../../utils/escapeLike');
const { toNFC, normalizeForSearch, findFuzzyMatches } = require('../../utils/bookText');

// Từ đệm hội thoại chỉ lược bỏ khi câu tìm kiếm còn từ khóa nội dung khác
const QUERY_FILLER_WORDS = new Set([
  'sach',
  'cuon',
  'quyen',
  'tim',
  'kiem',
  'goi',
  'y',
  'cho',
  'toi',
  'minh',
  'ban',
  'muon',
  'doc',
  'xem',
  'giup',
  've',
  'hay',
  'nhat',
  'nao',
  'nhung',
  'cac',
  'mot',
  'vai',
]);

/**
 * Tách từ khóa có nghĩa phục vụ tìm kiếm đa từ không liền kề
 */
function extractQueryTokens(normalizedQuery) {
  if (!normalizedQuery) return [];
  const rawTokens = normalizedQuery.split(' ').filter(Boolean);

  // Giữ từ >= 2 ký tự, hoặc chữ số tập/cấp độ (vd: "conan 107", "hsk 4", "tap 1") khi đi kèm từ khác
  const validTokens = rawTokens.filter(
    (t) => t.length >= 2 || (rawTokens.length >= 2 && /^\d{1,4}$/.test(t)),
  );

  const meaningful = validTokens.filter((t) => !QUERY_FILLER_WORDS.has(t));
  const chosen = meaningful.length > 0 ? meaningful : validTokens;

  // Khử trùng và giới hạn tối đa 8 token trong mệnh đề SQL
  return Array.from(new Set(chosen)).slice(0, 8);
}

/**
 * Dựng điều kiện khớp 1 token đơn lẻ trên search_text và các cột chính (tương thích cả dữ liệu cũ chưa cập nhật search_text)
 */
function buildSingleTokenCondition(token) {
  const esc = escapeLike(token);
  return {
    [Op.or]: [
      { searchText: { [Op.like]: `%${esc}%` } },
      { productName: { [Op.like]: `%${esc}%` } },
      { author: { [Op.like]: `%${esc}%` } },
      { publisher: { [Op.like]: `%${esc}%` } },
      { productType: { [Op.like]: `%${esc}%` } },
      { productId: { [Op.like]: `%${esc}%` } },
      { isbn: { [Op.like]: `%${esc}%` } },
    ],
  };
}

/**
 * Xây dựng mệnh đề WHERE và ORDER tối ưu cho tìm kiếm từ khóa MySQL
 */
function buildKeywordQuery({
  q,
  productType,
  sortField = 'createDate',
  sortDirection = 'DESC',
  enableRelevanceOrder = true,
} = {}) {
  const where = {};

  if (productType && typeof productType === 'string' && productType.trim()) {
    where.productType = toNFC(productType).trim();
  }

  let order = [[sortField, sortDirection]];
  let tokens = [];
  let rawKeyword = '';
  let normalizedKeyword = '';

  if (q && typeof q === 'string' && q.trim().length > 0) {
    rawKeyword = toNFC(q).trim();
    normalizedKeyword = normalizeForSearch(rawKeyword);
    tokens = extractQueryTokens(normalizedKeyword);

    const escapedRaw = escapeLike(rawKeyword);
    const escapedNormalized = escapeLike(normalizedKeyword);
    const compactCode = rawKeyword.replace(/[-_\s.]/g, '');
    const escapedCompactCode = escapeLike(compactCode);

    const orConditions = [
      { productName: { [Op.like]: `%${escapedRaw}%` } },
      { productId: { [Op.like]: `%${escapedRaw}%` } },
      { author: { [Op.like]: `%${escapedRaw}%` } },
      { publisher: { [Op.like]: `%${escapedRaw}%` } },
      { isbn: { [Op.like]: `%${escapedRaw}%` } },
      { productType: { [Op.like]: `%${escapedRaw}%` } },
    ];

    // Hỗ trợ tìm ISBN hoặc mã sách có/không dấu gạch ngang (vd: 978-604-... vs 978604...)
    if (compactCode.length >= 5 && compactCode !== rawKeyword && /^[A-Za-z0-9]+$/.test(compactCode)) {
      orConditions.push({ productId: { [Op.like]: `%${escapedCompactCode}%` } });
      orConditions.push({ isbn: { [Op.like]: `%${escapedCompactCode}%` } });
    }

    if (escapedNormalized) {
      orConditions.push({ searchText: { [Op.like]: `%${escapedNormalized}%` } });
    }

    // Hỗ trợ tìm đa từ không liền kề / đảo trật tự từ / bỏ qua từ đệm ("sách lịch sử việt nam", "conan tập 107", "vật lý vũ trụ")
    if (tokens.length >= 2) {
      orConditions.push({
        [Op.and]: tokens.map((tok) => buildSingleTokenCondition(tok)),
      });
    } else if (tokens.length === 1 && tokens[0] !== normalizedKeyword) {
      orConditions.push(buildSingleTokenCondition(tokens[0]));
    }

    where[Op.or] = orConditions;

    // Sắp xếp ưu tiên độ khớp thực tế (khớp mã/ISBN/tên cốt lõi kể cả tiền tố "Sách " -> khớp đầu tên/tác giả -> khớp cụm -> đa từ)
    if (
      enableRelevanceOrder &&
      models.sequelize &&
      typeof models.sequelize.escape === 'function'
    ) {
      const meaningfulPhrase = tokens.join(' ');
      const sqlExact = models.sequelize.escape(rawKeyword);
      const sqlSachExact = models.sequelize.escape(`Sách ${rawKeyword}`);
      const sqlPrefix = models.sequelize.escape(`${escapedRaw}%`);
      const sqlSachPrefix = models.sequelize.escape(`Sách ${escapedRaw}%`);
      const sqlContains = models.sequelize.escape(`%${escapedRaw}%`);
      const sqlCompact = models.sequelize.escape(compactCode);
      const sqlNormContains = models.sequelize.escape(
        `%${escapeLike(meaningfulPhrase || normalizedKeyword)}%`,
      );

      order = [
        [
          models.sequelize.literal(
            `CASE ` +
              `WHEN product_id = ${sqlExact} OR product_id = ${sqlCompact} OR isbn = ${sqlExact} OR isbn = ${sqlCompact} OR product_name = ${sqlExact} OR product_name = ${sqlSachExact} THEN 0 ` +
              `WHEN product_name LIKE ${sqlPrefix} OR product_name LIKE ${sqlSachPrefix} OR author = ${sqlExact} THEN 1 ` +
              `WHEN product_name LIKE ${sqlContains} OR author LIKE ${sqlContains} OR publisher = ${sqlExact} THEN 2 ` +
              `WHEN search_text LIKE ${sqlNormContains} THEN 3 ` +
              `ELSE 4 END`,
          ),
          'ASC',
        ],
        [sortField, sortDirection],
      ];
    }
  }

  return { where, order, tokens, rawKeyword, normalizedKeyword };
}

/**
 * Truy vấn cứu hộ mềm (Majority-Token Match) khi câu truy vấn tự nhiên dài (>= 3 từ khóa) không khớp tuyệt đối 100% mọi từ
 * Yêu cầu khớp ít nhất >= 60% số từ khóa có nghĩa và xếp hạng theo số từ khớp giảm dần
 */
async function executeSoftTokenRescue({
  tokens,
  productType,
  limit,
  offset,
  sortField = 'createDate',
  sortDirection = 'DESC',
}) {
  if (
    !Array.isArray(tokens) ||
    tokens.length < 3 ||
    !models.sequelize ||
    typeof models.sequelize.escape !== 'function'
  ) {
    return null;
  }

  const minRequired = Math.max(2, Math.ceil(tokens.length * 0.6));
  const matchExprParts = tokens.map((tok) => {
    const pattern = models.sequelize.escape(`%${escapeLike(tok)}%`);
    return `(CASE WHEN COALESCE(search_text, '') LIKE ${pattern} OR product_name LIKE ${pattern} OR COALESCE(author, '') LIKE ${pattern} THEN 1 ELSE 0 END)`;
  });

  const sumExpr = `(${matchExprParts.join(' + ')})`;
  const rescueWhere = {
    [Op.and]: [models.sequelize.literal(`${sumExpr} >= ${minRequired}`)],
  };

  if (productType && typeof productType === 'string' && productType.trim()) {
    rescueWhere.productType = toNFC(productType).trim();
  }

  const rescueOrder = [
    [models.sequelize.literal(sumExpr), 'DESC'],
    [sortField, sortDirection],
  ];

  return models.Book.findAndCountAll({
    where: rescueWhere,
    order: rescueOrder,
    limit,
    offset,
  });
}

/**
 * Cứu hộ lỗi gõ sai chính tả nhẹ (1-3 từ, vd: "harry poter", "doraemom", "sapien") ngay cả khi tắt chế độ AI
 * Chỉ kích hoạt khi truy vấn gốc trả về 0 kết quả
 */
async function executeFuzzyTypoRescue({
  tokens,
  productType,
  limit,
  offset,
  sortField = 'createDate',
  sortDirection = 'DESC',
  enableRelevanceOrder = true,
}) {
  if (!Array.isArray(tokens) || tokens.length === 0 || tokens.length > 4) {
    return null;
  }

  try {
    const smartSearch = require('../ai/smartSearch.service');
    if (typeof smartSearch.getCachedVocabulary !== 'function') return null;
    const vocab = await smartSearch.getCachedVocabulary();
    if (!vocab || vocab.size === 0) return null;

    let correctedAny = false;
    const correctedTokens = tokens.map((tok) => {
      if (tok.length < 4 || vocab.has(tok) || /\d/.test(tok)) return tok;
      const matches = findFuzzyMatches(tok, vocab, 1);
      if (matches.length > 0) {
        correctedAny = true;
        return matches[0].term;
      }
      return tok;
    });

    if (!correctedAny) return null;

    const correctedPhrase = correctedTokens.join(' ');
    const { where, order } = buildKeywordQuery({
      q: correctedPhrase,
      productType,
      sortField,
      sortDirection,
      enableRelevanceOrder,
    });

    return await models.Book.findAndCountAll({
      where,
      order,
      limit,
      offset,
    });
  } catch (_err) {
    return null;
  }
}

/**
 * Tìm kiếm sách bằng MySQL (SearchService fallback / provider 'db')
 * @param {object} params
 * @param {string}  [params.q]           Từ khóa
 * @param {string}  [params.productType] Lọc thể loại
 * @param {number}  [params.page=1]
 * @param {number}  [params.limit=15]
 */
async function search({ q, productType, page = 1, limit = 15 } = {}) {
  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const safeLimit = Math.max(1, parseInt(limit, 10) || 15);
  const offset = (safePage - 1) * safeLimit;

  const { where, order, tokens } = buildKeywordQuery({
    q,
    productType,
    sortField: 'createDate',
    sortDirection: 'DESC',
    enableRelevanceOrder: true,
  });

  let { count, rows } = await models.Book.findAndCountAll({
    where,
    order,
    limit: safeLimit,
    offset,
  });

  // Nếu câu dài >= 3 từ khóa chưa khớp cứng hết mọi từ, tự động cứu hộ theo đa số từ khóa
  if (count === 0 && tokens.length >= 3) {
    const rescued = await executeSoftTokenRescue({
      tokens,
      productType,
      limit: safeLimit,
      offset,
    });
    if (rescued && rescued.count > 0) {
      count = rescued.count;
      rows = rescued.rows;
    }
  }

  // Nếu vẫn 0 kết quả ở truy vấn ngắn (1-4 từ), thử sửa lỗi gõ sai chính tả từ kho từ vựng
  if (count === 0 && tokens.length >= 1 && tokens.length <= 4) {
    const fuzzyRescued = await executeFuzzyTypoRescue({
      tokens,
      productType,
      limit: safeLimit,
      offset,
    });
    if (fuzzyRescued && fuzzyRescued.count > 0) {
      count = fuzzyRescued.count;
      rows = fuzzyRescued.rows;
    }
  }

  const totalPages = Math.ceil(count / safeLimit) || 0;

  return {
    data: rows,
    pagination: {
      page: safePage,
      limit: safeLimit,
      total: count,
      totalPages,
    },
  };
}

module.exports = {
  search,
  buildKeywordQuery,
  executeSoftTokenRescue,
  executeFuzzyTypoRescue,
  extractQueryTokens,
};

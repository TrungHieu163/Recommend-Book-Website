'use strict';

/**
 * metadata.service.js — Dịch vụ AI gợi ý thể loại & tags từ mô tả sách (A sở hữu, AI-6)
 */

const models = require('../../models');
const llmClient = require('./llm.client');
const AppError = require('../../utils/AppError');

/**
 * Gợi ý thể loại và từ khóa từ thông tin sách
 * @param {object} params
 * @param {string} params.productName
 * @param {string} params.description
 * @param {string} [params.author]
 * @returns {Promise<{ productType: string|null, tags: string[] }>}
 */
async function suggestMetadata({ productName = '', description = '', author = '' } = {}) {
  const name = String(productName || '').trim();
  const desc = String(description || '').trim();
  const auth = String(author || '').trim();

  if (!name && !desc) {
    throw new AppError('VALIDATION_ERROR', 'Vui lòng cung cấp ít nhất tên sách hoặc mô tả nội dung', 400);
  }

  // 1. Lấy danh sách thể loại sách hiện có trong cơ sở dữ liệu
  let validGenres = [];
  try {
    const typeRows = await models.Book.findAll({
      attributes: [[models.sequelize.fn('DISTINCT', models.sequelize.col('product_type')), 'productType']],
      raw: true,
    });
    validGenres = typeRows.map((r) => r.productType).filter(Boolean);
  } catch (_e) {
    validGenres = [];
  }

  if (validGenres.length === 0) {
    validGenres = [
      'Văn học',
      'Kinh tế',
      'Kỹ năng sống',
      'Tâm lý',
      'Thiếu nhi',
      'Công nghệ',
      'Lịch sử',
      'Khoa học',
      'Ngoại ngữ',
      'Truyện tranh',
    ];
  }

  // 2. Dựng prompt gửi tới LLM
  const systemPrompt = `Bạn là trợ lý biên tập sách thông minh. Hãy phân tích thông tin sách để gợi ý thể loại và từ khóa chủ đề (tags).
Quy tắc:
1. Thể loại (productType): Chọn 1 thể loại phù hợp nhất trong danh sách sau: [${validGenres.join(', ')}]. Nếu không có trong danh sách, trả về null.
2. Từ khóa (tags): LUÔN đề xuất từ 3 đến 5 từ khóa chủ đề súc tích bằng tiếng Việt chữ thường, không chứa dấu #, mỗi tag không quá 30 ký tự (dù chỉ có tên sách, hãy suy luận theo nhan đề hoặc nội dung tác phẩm).
3. Chỉ trả về đúng JSON có 2 khóa: { "productType": string|null, "tags": string[] }.
Ví dụ: { "productType": "Văn học", "tags": ["tiểu thuyết", "kinh điển", "phiêu lưu"] }`;

  const userContent = `Tên sách: ${name || 'Chưa rõ'}\nTác giả: ${auth || 'Chưa rõ'}\nMô tả nội dung:\n${desc || 'Không có mô tả'}`;

  // 3. Gọi LLM Adapter
  let llmResult;
  try {
    llmResult = await llmClient.generateJson({
      system: systemPrompt,
      messages: [{ role: 'user', content: userContent }],
      schemaHint: '{ "productType": "string|null", "tags": ["string"] }',
    });
  } catch (err) {
    if (err instanceof AppError) {
      throw err;
    }
    throw new AppError('AI_UNAVAILABLE', 'Dịch vụ AI hiện không khả dụng, vui lòng thử lại sau', 503);
  }

  if (!llmResult || typeof llmResult !== 'object') {
    throw new AppError('AI_UNAVAILABLE', 'Phản hồi từ AI không đúng định dạng', 503);
  }

  const payload = llmResult.data && typeof llmResult.data === 'object' ? llmResult.data : llmResult;

  // 4. Hậu kiểm kết quả (hỗ trợ cả các tên khóa biến thể từ model nhỏ)
  let productType = null;
  const rawType = payload.productType || payload.product_type || payload.genre || payload.category;
  if (rawType && typeof rawType === 'string') {
    const cleanType = rawType.toLowerCase().trim();
    const matchedGenre =
      validGenres.find((g) => g.toLowerCase().trim() === cleanType) ||
      validGenres.find((g) => cleanType.includes(g.toLowerCase().trim()) || g.toLowerCase().trim().includes(cleanType));
    productType = matchedGenre || null;
  }

  let tags = [];
  const rawTagsSource = payload.tags || payload.keywords || payload.tag;
  const tagList = Array.isArray(rawTagsSource)
    ? rawTagsSource
    : typeof rawTagsSource === 'string'
      ? rawTagsSource.split(',')
      : [];

  if (tagList.length > 0) {
    const rawTags = tagList
      .map((t) =>
        String(t || '')
          .replace(/^#+/, '')
          .trim()
          .toLowerCase(),
      )
      .filter((t) => t.length > 0 && t.length <= 30);

    // Loại bỏ trùng lặp và lấy tối đa 6 tags
    tags = Array.from(new Set(rawTags)).slice(0, 6);
  }

  return {
    productType,
    tags,
  };
}

module.exports = {
  suggestMetadata,
};

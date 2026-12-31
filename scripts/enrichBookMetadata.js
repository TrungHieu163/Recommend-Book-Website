'use strict';

/**
 * scripts/enrichBookMetadata.js — Làm giàu mô tả nội dung (3-5 câu tiếng Việt),
 * chuẩn hóa lại thể loại (10 danh mục chuẩn) và tags chủ đề bằng AI (Gemini / Ollama).
 *
 * Tính năng tối ưu cho gói miễn phí Gemini API:
 * - Tự động gom lô (mặc định 8 cuốn / 1 request với Gemini, 1 cuốn với Ollama) -> giảm ~8 lần số lượt gọi API
 * - Tự động giãn cách giữa các lô (--delay, mặc định 4500ms cho Gemini) để tránh chạm giới hạn RPM
 * - Tự động nghỉ chờ backoff (15s -> 30s -> 60s) khi gặp 429; dừng an toàn nếu hết hạn mức ngày (RPD)
 * - Chạy tiếp (resumable): các cuốn đã có mô tả thật sẽ tự động bỏ qua ở lần chạy sau
 *
 * Chạy:
 *   node scripts/enrichBookMetadata.js                      # tự động chạy toàn bộ sách đang có mô tả mẫu
 *   node scripts/enrichBookMetadata.js --limit=24           # test thử 24 cuốn (3 lô × 8 cuốn)
 *   node scripts/enrichBookMetadata.js --batch-size=10 --delay=5000
 *   node scripts/enrichBookMetadata.js --product-id=BK01111 # làm lại riêng 1 mã sách
 *   node scripts/enrichBookMetadata.js --from-id=BK00978 --force  # viết lại toàn bộ từ BK00978 trở đi
 */

const { Op } = require('sequelize');
const models = require('../src/models');
const llmClient = require('../src/services/ai/llm.client');
const SearchService = require('../src/services/search');
const env = require('../src/config/env');

const VALID_GENRES = [
  'Công nghệ',
  'Khoa học',
  'Kinh tế',
  'Kỹ năng sống',
  'Lịch sử',
  'Ngoại ngữ',
  'Tâm lý',
  'Thiếu nhi',
  'Truyện tranh',
  'Văn học',
];
const VALID_GENRE_SET = new Set(VALID_GENRES);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseArgs(argv) {
  const isGemini = String(env.ai.provider || '').toLowerCase() === 'gemini';
  const opts = {
    limit: 0,
    productId: '',
    fromId: '',
    force: false,
    batchSize: isGemini ? 8 : 1,
    delayMs: isGemini ? 4500 : 0,
  };

  for (const arg of argv.slice(2)) {
    if (arg === '--force') {
      opts.force = true;
      continue;
    }
    const [k, v] = arg.split('=');
    if (k === '--limit' && v) opts.limit = Math.max(1, parseInt(v, 10) || 0);
    if (k === '--product-id' && v) opts.productId = v.trim().toUpperCase();
    if (k === '--from-id' && v) opts.fromId = v.trim().toUpperCase();
    if (k === '--batch-size' && v) opts.batchSize = Math.min(15, Math.max(1, parseInt(v, 10) || 1));
    if (k === '--delay' && v) opts.delayMs = Math.max(0, parseInt(v, 10) || 0);
  }
  return opts;
}

function sanitizeTags(rawTags, productType) {
  const result = [];
  const seen = new Set();

  const add = (t) => {
    const clean = String(t || '')
      .trim()
      .toLowerCase()
      .replace(/^#+/, '')
      .slice(0, 30);
    if (clean.length >= 2 && !seen.has(clean)) {
      seen.add(clean);
      result.push(clean);
    }
  };

  if (productType) add(productType);
  if (Array.isArray(rawTags)) {
    for (const t of rawTags) {
      add(t);
      if (result.length >= 6) break;
    }
  }
  return result.slice(0, 6);
}

function buildBatchPrompt(books) {
  const listText = books
    .map(
      (b, idx) =>
        `${idx + 1}. productId="${b.productId}" | Tên: "${b.productName}" | Tác giả: "${b.author || 'Chưa rõ'}" | NXB: "${b.publisher || 'Chưa rõ'}" | Thể loại cũ: "${b.productType || 'Chưa rõ'}"`,
    )
    .join('\n');

  return `Hãy phân loại và viết mô tả chuẩn tiếng Việt cho ${books.length} cuốn sách dưới đây:
${listText}

Yêu cầu BẮT BUỘC cho TỪNG cuốn (giữ đúng productId):
1. "productType": Chọn ĐÚNG 1 thể loại từ danh sách cố định: ${JSON.stringify(VALID_GENRES)}.
   - Lưu ý: Manga/comic (One Piece, Conan, Doraemon, Naruto, Dragon Ball, Light Novel...) -> "Truyện tranh"; Lập trình/Excel/AI -> "Công nghệ"; Học tiếng Anh/Nhật/Hàn/Trung -> "Ngoại ngữ"; Nuôi dạy con/Ehon/tô màu/truyện cho bé -> "Thiếu nhi".
2. "tags": Mảng 3 đến 5 từ khóa chủ đề tiếng Việt ngắn gọn, chữ thường (mỗi tag <= 30 ký tự, ví dụ: "truyện tranh", "manga nhật bản", "trinh thám", "tài chính", "chữa lành", "tiểu thuyết"...).
3. "description": Đoạn mô tả tiếng Việt tự nhiên dài 3–5 câu (khoảng 250–550 ký tự) giới thiệu đúng nội dung chính, chủ đề cốt lõi, điểm hấp dẫn và đối tượng phù hợp của cuốn sách. Tuyệt đối KHÔNG bịa giá bán/khuyến mãi, KHÔNG viết câu khuôn mẫu "là ấn phẩm thuộc dòng...".

Chỉ trả về JSON hợp lệ dạng:
{
  "items": [
    { "productId": "BKxxxxx", "productType": "...", "tags": ["..."], "description": "..." }
  ]
}`;
}

function isRateLimitError(err) {
  if (!err) return false;
  const msg = String(err.message || '');
  return err.details?.status === 429 || err.status === 429 || msg.includes('429');
}

async function generateBatchWithBackoff(books, maxRetries = 3) {
  const backoffSeconds = [15, 30, 60];
  const maxTokens = Math.min(8000, books.length * 480 + 400);

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await llmClient.generateJson({
        system:
          'Bạn là biên tập viên sách chuyên nghiệp của BookWeb. Chỉ trả về duy nhất JSON hợp lệ theo cấu trúc {"items": [{"productId": string, "productType": string, "tags": string[], "description": string}]}.',
        messages: [{ role: 'user', content: buildBatchPrompt(books) }],
        maxTokens,
      });
    } catch (err) {
      if (isRateLimitError(err) && attempt < maxRetries) {
        const waitSec = backoffSeconds[attempt] || 60;
        console.warn(`⏳ Gặp giới hạn 429, tạm nghỉ ${waitSec}s rồi thử lại (lần ${attempt + 1}/${maxRetries})...`);
        await sleep(waitSec * 1000);
        continue;
      }
      throw err;
    }
  }
  return null;
}

async function enrichBatch(books) {
  const res = await generateBatchWithBackoff(books);

  // Chấp nhận cả { items: [...] } lẫn trường hợp batch 1 cuốn trả object phẳng { productType, tags, description }
  let items = [];
  if (res && Array.isArray(res.items)) {
    items = res.items;
  } else if (res && Array.isArray(res)) {
    items = res;
  } else if (res && typeof res === 'object' && books.length === 1 && res.description) {
    items = [{ ...res, productId: books[0].productId }];
  }

  const byProductId = new Map();
  for (const item of items) {
    if (item && typeof item === 'object' && item.productId) {
      byProductId.set(String(item.productId).trim().toUpperCase(), item);
    }
  }

  const results = [];
  for (const book of books) {
    const pid = String(book.productId || '').toUpperCase();
    const item = byProductId.get(pid);
    if (!item) {
      results.push({ book, updated: false, reason: 'AI không trả về mã sách này' });
      continue;
    }

    const newDesc = String(item.description || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 2000);

    if (newDesc.length < 60 || newDesc.includes('là ấn phẩm thuộc dòng')) {
      results.push({ book, updated: false, reason: 'Mô tả quá ngắn hoặc còn mẫu cũ' });
      continue;
    }

    const suggestedType = typeof item.productType === 'string' ? item.productType.trim() : '';
    const finalType = VALID_GENRE_SET.has(suggestedType) ? suggestedType : book.productType;
    const finalTags = sanitizeTags(item.tags, finalType);

    await book.update({
      productType: finalType,
      tags: finalTags.length > 0 ? finalTags : book.tags,
      description: newDesc,
    });

    try {
      await SearchService.indexBook(book);
    } catch (_err) {
      // Bỏ qua nếu Meilisearch chưa chạy
    }

    results.push({ book, updated: true, productType: finalType, tags: finalTags });
  }

  return results;
}

async function run() {
  const opts = parseArgs(process.argv);
  console.log('='.repeat(72));
  console.log(
    `LÀM GIÀU MÔ TẢ & PHÂN LOẠI SÁCH (Provider: ${env.ai.provider} | Model: ${env.ai.model} | Lô: ${opts.batchSize} cuốn/req | Nghỉ: ${opts.delayMs}ms)`,
  );
  console.log('='.repeat(72));

  await models.sequelize.authenticate();

  let where;
  if (opts.productId) {
    where = { productId: opts.productId };
  } else if (opts.fromId && opts.force) {
    where = { productId: { [Op.gte]: opts.fromId } };
  } else {
    where = {
      [Op.or]: [
        { description: { [Op.like]: '%là ấn phẩm thuộc dòng%' } },
        { description: null },
        { description: '' },
      ],
    };
    if (opts.fromId) {
      where.productId = { [Op.gte]: opts.fromId };
    }
  }

  const queryOpts = { where, order: [['id', 'ASC']] };
  if (opts.limit > 0) queryOpts.limit = opts.limit;

  const books = await models.Book.findAll(queryOpts);
  const totalBatches = Math.ceil(books.length / opts.batchSize);
  console.log(`Tìm thấy ${books.length} cuốn cần xử lý (${totalBatches} lượt gọi AI).\n`);

  if (books.length === 0) {
    await models.sequelize.close();
    process.exit(0);
  }

  let successCount = 0;
  let failCount = 0;
  let stoppedEarlyByQuota = false;

  for (let bIdx = 0; bIdx < books.length; bIdx += opts.batchSize) {
    const batch = books.slice(bIdx, bIdx + opts.batchSize);
    const batchNum = Math.floor(bIdx / opts.batchSize) + 1;
    console.log(
      `--- Lô ${batchNum}/${totalBatches} (${batch[0].productId} → ${batch[batch.length - 1].productId}) ---`,
    );

    try {
      const outcomes = await enrichBatch(batch);
      for (const o of outcomes) {
        if (o.updated) {
          successCount++;
          console.log(`  ✓ ${o.book.productId} "${o.book.productName}" -> [${o.productType}] (${o.tags.join(', ')})`);
        } else {
          failCount++;
          console.warn(`  ⚠ ${o.book.productId} "${o.book.productName}" bỏ qua (${o.reason})`);
        }
      }
    } catch (err) {
      failCount += batch.length;
      console.error(`  ✗ Lô ${batchNum} lỗi: ${err.message}`);
      if (isRateLimitError(err)) {
        stoppedEarlyByQuota = true;
        console.warn(
          '\n⚠ Đã hết hạn mức API sau 3 lần chờ (429). Dừng an toàn — các cuốn đã xong đều đã lưu DB. Bạn chỉ cần chạy lại đúng lệnh này sau (hoặc đổi API key) để tiếp tục phần còn lại.',
        );
        break;
      }
    }

    if (opts.delayMs > 0 && bIdx + opts.batchSize < books.length) {
      await sleep(opts.delayMs);
    }
  }

  console.log('\n' + '='.repeat(72));
  console.log(
    `HOÀN TẤT${stoppedEarlyByQuota ? ' (TẠM DỪNG DO HẾT QUOTA)' : ''}: Thành công ${successCount}/${books.length} | Bỏ qua/Lỗi: ${failCount}`,
  );
  console.log('Bước tiếp theo (dùng Ollama trong .env): chạy "node scripts/embed.js" rồi khởi động lại server.');
  console.log('='.repeat(72));

  await models.sequelize.close();
  process.exit(0);
}

if (require.main === module) {
  run().catch((err) => {
    console.error('[EnrichBookMetadata] Lỗi:', err);
    process.exit(1);
  });
}

module.exports = { enrichBatch, sanitizeTags, buildBatchPrompt };

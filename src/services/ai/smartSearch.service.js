'use strict';

/**
 * smartSearch.service.js — Tìm kiếm lai 3 tầng: Từ khóa DB/Meili + BM25F (Bigram & Synonym) + Vector Ngữ nghĩa (RRF)
 * Hợp đồng: smartSearch.search({ query, productType, limit })
 */

const { Op } = require('sequelize');
const models = require('../../models');
const SearchService = require('../search');
const embeddingService = require('./embedding.service');
const env = require('../../config/env');

let llmClient;
try {
  llmClient = require('./llm.client');
} catch (_e) {
  llmClient = null;
}

// Hằng số cho thuật toán Reciprocal Rank Fusion và ngưỡng tương đồng cosine
const RRF_K = 60;
const MIN_SIMILARITY_THRESHOLD = parseFloat(process.env.AI_SIMILARITY_THRESHOLD || '0.35');
const LEXICAL_CACHE_TTL_MS = 60 * 1000;

function normalizeForMatch(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Chỉ loại bỏ từ hư từ/từ đệm giao tiếp, giữ lại từ mang nghĩa (tuoi, lon, moi, tre...) để BM25 IDF tự cân trọng số
const STOP_WORDS = new Set([
  'co', 'khong', 'ma', 'cho', 'toi', 'minh', 'ban', 'oi', 'a', 'nha', 'nhe',
  'tim', 'giup', 'goi', 'y', 've', 'sach', 'cuon', 'quyen', 'nao', 'gi',
  'hay', 'la', 'cua', 'va', 'voi', 'trong', 'mot', 'nhung', 'cac', 'duoc',
  'muon', 'doc', 'xem', 'hoi', 'thu', 'nay', 'kia', 'do', 'day', 'vay', 'the',
  'danh', 'can', 'nen', 'rat', 'nhieu', 'de', 'khi', 'qua', 'cung', 'nhu',
  'sau', 'truoc', 'tu', 'den', 'tap', 'bo', 'combo', 'nhat', 'tot', 'nhung',
]);

// Bộ quy tắc thể loại bám sát 10 danh mục thực tế trong kho sách
const CATALOG_GENRE_RULES = [
  {
    genre: 'Tâm lý',
    phrases: [
      'tam ly', 'tam ly hoc', 'chua lanh', 'cam xuc', 'lo au', 'tram cam',
      'ap luc', 'stress', 'thau hieu', 'hanh phuc', 'tu chua lanh', 'ton thuong',
      'an yen', 'binh an', 'chanh niem', 'noi tam', 'tam hon', 'co don', 'buon',
    ],
  },
  {
    genre: 'Kỹ năng sống',
    phrases: [
      'ky nang song', 'ky nang mem', 'phat trien ban than', 'tu duy song',
      'thoi quen', 'giao tiep', 'di lam', 'cong so', 'quan ly thoi gian',
      'tu duy', 'thanh cong', 'nghe nghiep', 'huong nghiep', 'ky luat', 'dong luc',
      'truong thanh', 'tuoi tre', 'moi lon', 'tuoi moi lon', 'tuoi day thi', 'tuoi teen',
    ],
  },
  {
    genre: 'Kinh tế',
    phrases: [
      'kinh te', 'kinh doanh', 'tai chinh', 'dau tu', 'chung khoan',
      'khoi nghiep', 'quan tri', 'marketing', 'ban hang', 'tien bac', 'lam giau',
    ],
  },
  {
    genre: 'Công nghệ',
    phrases: [
      'cong nghe', 'cong nghe so', 'lap trinh', 'tin hoc', 'tri tue nhan tao',
      'phan mem', 'khoa hoc du lieu', 'mang may tinh', 'an ninh mang',
      'python', 'javascript', 'java', 'nodejs', 'react',
    ],
  },
  {
    genre: 'Khoa học',
    phrases: [
      'khoa hoc', 'vat ly', 'vu tru', 'sinh hoc', 'hoa hoc', 'toan hoc',
      'thien van', 'tien hoa', 'kham pha', 'tu nhien', 'nao bo',
    ],
  },
  {
    genre: 'Lịch sử',
    phrases: [
      'lich su', 'lich su viet nam', 'lich su the gioi', 'chien tranh',
      'co dai', 'trieu dai', 'van hoa', 'khao cuu', 'dia ly',
    ],
  },
  {
    genre: 'Văn học',
    phrases: [
      'van hoc', 'tieu thuyet', 'trinh tham', 'lang man', 'truyen ngan',
      'kinh dien', 'tho ca', 'tan van', 'hoi ky', 'gia tuong', 'ky ao', 'tinh yeu',
    ],
  },
  {
    genre: 'Thiếu nhi',
    phrases: [
      'thieu nhi', 'tre em', 'giao duc tre', 'truyen thieu nhi', 'co tich',
      'cho be', 'mau giao', 'tuoi tho', 'hoc duong', 'nuoi day con', 'hoc sinh',
    ],
  },
  {
    genre: 'Truyện tranh',
    phrases: [
      'truyen tranh', 'manga', 'comic', 'conan', 'doraemon', 'anime',
      'truyen giai tri', 'hai huoc', 'light novel',
    ],
  },
  {
    genre: 'Ngoại ngữ',
    phrases: [
      'ngoai ngu', 'hoc ngoai ngu', 'tieng anh', 'tieng nhat', 'tieng han',
      'tieng trung', 'ielts', 'toeic', 'ngu phap', 'tu vung',
    ],
  },
];

// Mở rộng khái niệm/đồng nghĩa tiếng Việt (trọng số thấp hơn từ gốc để tăng recall cho câu tự nhiên)
const CONCEPT_EXPANSIONS = [
  {
    triggers: ['moi lon', 'tuoi moi lon', 'tuoi teen', 'vi thanh nien', 'tuoi day thi', 'thanh thieu nien'],
    expands: ['tuoi tre', 'truong thanh', 'hoc duong', 'thieu nien', 'ky nang song', 'tam ly', 'phat trien ban than', 'tu duy song'],
    genres: ['Kỹ năng sống', 'Tâm lý', 'Thiếu nhi', 'Văn học'],
  },
  {
    triggers: ['di lam', 'moi di lam', 'ra truong', 'cong so', 'van phong', 'su nghiep'],
    expands: ['nghe nghiep', 'cong viec', 'ky nang mem', 'phat trien ban than', 'giao tiep', 'thanh cong'],
    genres: ['Kỹ năng sống', 'Tâm lý', 'Kinh tế'],
  },
  {
    triggers: ['chua lanh', 'ap luc', 'stress', 'met moi', 'co don', 'lo au', 'tram cam', 'ton thuong'],
    expands: ['chua lanh', 'tam ly', 'cam xuc', 'an yen', 'hanh phuc', 'tu duy song', 'noi tam'],
    genres: ['Tâm lý', 'Kỹ năng sống'],
  },
  {
    triggers: ['lam giau', 'quan ly tien', 'tu do tai chinh', 'dau tu', 'khoi nghiep'],
    expands: ['tai chinh', 'kinh doanh', 'kinh te', 'quan tri', 'dau tu'],
    genres: ['Kinh tế'],
  },
  {
    triggers: ['day con', 'nuoi day con', 'cha me', 'tre em', 'cho be'],
    expands: ['giao duc tre', 'thieu nhi', 'gia dinh', 'hoc duong'],
    genres: ['Thiếu nhi', 'Kỹ năng sống'],
  },
  {
    triggers: ['hoc code', 'lap trinh', 'tri tue nhan tao', 'may hoc', 'phan mem'],
    expands: ['cong nghe', 'tin hoc', 'lap trinh', 'cong nghe so'],
    genres: ['Công nghệ'],
  },
  {
    triggers: ['pha an', 'suy luan', 'toi pham', 'trinh tham', 'tham tu', 'dieu tra'],
    expands: ['trinh tham', 'tham tu', 'vu an', 'pha an', 'suy luan', 'dieu tra', 'hinh su', 'bi an'],
    genres: ['Văn học', 'Truyện tranh'],
  },
  {
    triggers: ['ngon tinh', 'tinh cam', 'tinh yeu', 'lang man'],
    expands: ['lang man', 'tieu thuyet', 'van hoc'],
    genres: ['Văn học'],
  },
];

function containsPhrase(paddedNormalizedQuery, phrase) {
  return paddedNormalizedQuery.includes(` ${phrase} `);
}

function tokenizeWithBigrams(rawText) {
  const normalized = normalizeForMatch(rawText);
  if (!normalized) return [];
  const words = normalized
    .split(' ')
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));

  const terms = [...words];
  for (let i = 0; i < words.length - 1; i++) {
    terms.push(`${words[i]}_${words[i + 1]}`);
  }
  return terms;
}

function countTermFreqs(terms) {
  const tf = new Map();
  for (const t of terms) {
    tf.set(t, (tf.get(t) || 0) + 1);
  }
  return tf;
}

/**
 * Suy luận nhanh thể loại, cụm từ khóa chủ đề và từ mở rộng khái niệm từ truy vấn tiếng Việt
 */
function extractLocalIntent(rawQuery) {
  const normalized = normalizeForMatch(rawQuery);
  const padded = ` ${normalized} `;
  const genres = [];
  const phrases = [];
  const expandedPhrases = [];

  for (const rule of CATALOG_GENRE_RULES) {
    let matchedGenre = false;
    for (const phrase of rule.phrases) {
      if (containsPhrase(padded, phrase)) {
        matchedGenre = true;
        if (!phrases.includes(phrase)) {
          phrases.push(phrase);
        }
      }
    }
    if (matchedGenre && !genres.includes(rule.genre)) {
      genres.push(rule.genre);
    }
  }

  for (const exp of CONCEPT_EXPANSIONS) {
    if (exp.triggers.some((tr) => containsPhrase(padded, tr))) {
      for (const g of exp.genres) {
        if (!genres.includes(g)) genres.push(g);
      }
      for (const e of exp.expands) {
        if (!expandedPhrases.includes(e)) expandedPhrases.push(e);
      }
    }
  }

  phrases.sort((a, b) => b.split(' ').length - a.split(' ').length || b.length - a.length);
  return { genres, phrases, expandedPhrases };
}

function extractCleanKeywords(rawQuery) {
  const normalized = normalizeForMatch(rawQuery);
  return normalized
    .split(' ')
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

// --- Chỉ mục BM25F trong RAM (tự làm mới theo TTL, không phụ thuộc Meilisearch) ---
let lexicalCache = {
  builtAt: 0,
  docs: [],
  idf: new Map(),
  avgFieldLen: { name: 1, tags: 1, type: 1, author: 1, desc: 1 },
};

function invalidateLexicalIndex() {
  lexicalCache.builtAt = 0;
}

async function getLexicalIndex() {
  const now = Date.now();
  if (lexicalCache.docs.length > 0 && now - lexicalCache.builtAt < LEXICAL_CACHE_TTL_MS) {
    return lexicalCache;
  }

  if (!models || !models.Book || typeof models.Book.findAll !== 'function') {
    return null;
  }

  try {
    const books = await models.Book.findAll({
      attributes: [
        'id',
        'productId',
        'productName',
        'productType',
        'author',
        'publisher',
        'publishYear',
        'isbn',
        'tags',
        'description',
        'pathImage',
        'createDate',
        'updateDate',
      ],
    });

    if (!Array.isArray(books) || books.length === 0) {
      return null;
    }

    const df = new Map();
    const docs = [];
    let sumName = 0;
    let sumTags = 0;
    let sumType = 0;
    let sumAuthor = 0;
    let sumDesc = 0;

    for (const book of books) {
      const nameTerms = tokenizeWithBigrams(book.productName || '');
      const tagsText = Array.isArray(book.tags) ? book.tags.join(' ') : '';
      const tagsTerms = tokenizeWithBigrams(tagsText);
      const typeTerms = tokenizeWithBigrams(book.productType || '');
      const authorTerms = tokenizeWithBigrams(book.author || '');
      const descTerms = tokenizeWithBigrams(String(book.description || '').slice(0, 1200));

      sumName += nameTerms.length;
      sumTags += tagsTerms.length;
      sumType += typeTerms.length;
      sumAuthor += authorTerms.length;
      sumDesc += descTerms.length;

      const docTerms = new Set([...nameTerms, ...tagsTerms, ...typeTerms, ...authorTerms, ...descTerms]);
      for (const t of docTerms) {
        df.set(t, (df.get(t) || 0) + 1);
      }

      docs.push({
        book,
        normName: normalizeForMatch(book.productName || ''),
        normTags: normalizeForMatch(tagsText),
        normType: normalizeForMatch(book.productType || ''),
        normAuthor: normalizeForMatch(book.author || ''),
        tfName: countTermFreqs(nameTerms),
        tfTags: countTermFreqs(tagsTerms),
        tfType: countTermFreqs(typeTerms),
        tfAuthor: countTermFreqs(authorTerms),
        tfDesc: countTermFreqs(descTerms),
        lenName: nameTerms.length || 1,
        lenTags: tagsTerms.length || 1,
        lenType: typeTerms.length || 1,
        lenAuthor: authorTerms.length || 1,
        lenDesc: descTerms.length || 1,
      });
    }

    const N = docs.length;
    const idf = new Map();
    for (const [term, freq] of df.entries()) {
      idf.set(term, Math.log(1 + (N - freq + 0.5) / (freq + 0.5)));
    }

    lexicalCache = {
      builtAt: now,
      docs,
      idf,
      avgFieldLen: {
        name: sumName / N || 1,
        tags: sumTags / N || 1,
        type: sumType / N || 1,
        author: sumAuthor / N || 1,
        desc: sumDesc / N || 1,
      },
    };
    return lexicalCache;
  } catch (_err) {
    return null;
  }
}

function searchBM25F(index, { query, expandedPhrases = [], inferredGenres = [], productType = '', topK = 25 }) {
  if (!index || index.docs.length === 0) return [];

  const queryTerms = tokenizeWithBigrams(query);
  const weightedTerms = new Map();

  for (const t of queryTerms) {
    const isBigram = t.includes('_');
    const baseWeight = isBigram ? 2.2 : 1.0;
    weightedTerms.set(t, Math.max(weightedTerms.get(t) || 0, baseWeight));
  }

  for (const phrase of expandedPhrases) {
    for (const t of tokenizeWithBigrams(phrase)) {
      const isBigram = t.includes('_');
      const expWeight = isBigram ? 1.1 : 0.45;
      if (!weightedTerms.has(t)) {
        weightedTerms.set(t, expWeight);
      }
    }
  }

  if (weightedTerms.size === 0) return [];

  const k1 = 1.2;
  const b = 0.75;
  const avg = index.avgFieldLen;
  const targetType = productType ? productType.trim() : '';
  const scored = [];

  for (const doc of index.docs) {
    if (targetType && doc.book.productType !== targetType) {
      continue;
    }

    let score = 0;
    let matchedPrimaryCount = 0;

    for (const [term, qWeight] of weightedTerms.entries()) {
      const idfVal = index.idf.get(term);
      if (!idfVal) continue;

      const fName = doc.tfName.get(term) || 0;
      const fTags = doc.tfTags.get(term) || 0;
      const fType = doc.tfType.get(term) || 0;
      const fAuthor = doc.tfAuthor.get(term) || 0;
      const fDesc = doc.tfDesc.get(term) || 0;

      if (fName === 0 && fTags === 0 && fType === 0 && fAuthor === 0 && fDesc === 0) {
        continue;
      }

      // Tính tần suất có trọng số theo trường (BM25F)
      const normTf =
        (fName * 3.5) / (1 - b + b * (doc.lenName / avg.name)) +
        (fTags * 3.0) / (1 - b + b * (doc.lenTags / avg.tags)) +
        (fType * 2.5) / (1 - b + b * (doc.lenType / avg.type)) +
        (fAuthor * 2.5) / (1 - b + b * (doc.lenAuthor / avg.author)) +
        (fDesc * 1.0) / (1 - b + b * (doc.lenDesc / avg.desc));

      const bm25Term = idfVal * ((normTf * (k1 + 1)) / (normTf + k1));
      score += bm25Term * qWeight;

      if (qWeight >= 1.0) {
        matchedPrimaryCount++;
      }
    }

    if (score > 0) {
      // Thưởng thêm nếu khớp đồng thời nhiều từ/cụm của câu gốc
      if (matchedPrimaryCount >= 2) {
        score *= 1 + Math.min(0.45, (matchedPrimaryCount - 1) * 0.15);
      }
      if (inferredGenres.length > 0 && inferredGenres.includes(doc.book.productType)) {
        score *= 1.35;
      }
      scored.push({ book: doc.book, score });
    }
  }

  if (scored.length === 0) return [];

  scored.sort((a, b) => b.score - a.score);
  const topScore = scored[0].score;
  const minCut = Math.max(1.2, topScore * 0.2);

  return scored
    .filter((item) => item.score >= minCut)
    .slice(0, topK)
    .map((item) => item.book);
}

/**
 * Tìm kiếm lai (Hybrid Search) bằng RRF:
 * 1. Hiểu truy vấn (local catalog intent + tùy chọn LLM AI_INTENT_STEP)
 * 2. Lấy danh sách từ khóa từ SearchService (DB/Meilisearch)
 * 3. Lấy danh sách BM25F (bigram tiếng Việt + mở rộng khái niệm)
 * 4. Lấy danh sách ngữ nghĩa từ Vector Index (lọc ngưỡng cosine similarity)
 * 5. Hợp nhất điểm RRF + boost khớp chuẩn + lọc thể loại & chống trùng ấn bản
 */
async function search({ query, productType, limit = 12 } = {}) {
  const cleanQuery = (query || '').trim();
  const resultInterpretation = {
    genres: [],
    keywords: [],
  };

  if (!cleanQuery) {
    return { data: [], interpretation: resultInterpretation };
  }

  // 1. Trích xuất ý định nội bộ từ danh mục thể loại/tags + tùy chọn LLM (nếu bật AI_INTENT_STEP)
  const localIntent = extractLocalIntent(cleanQuery);
  resultInterpretation.genres = [...localIntent.genres];
  resultInterpretation.keywords = [...localIntent.phrases];

  if (env.ai.intentStep && llmClient && typeof llmClient.generateJson === 'function') {
    try {
      const intentPrompt = `Phân tích câu tìm kiếm sách của người dùng: "${cleanQuery}". Trích xuất danh sách thể loại sách (genres) và từ khóa chính (keywords).`;
      const intent = await llmClient.generateJson({
        system: 'Bạn là chuyên gia trích xuất ý định tìm kiếm sách. Trả về JSON { "genres": string[], "keywords": string[] }',
        messages: [{ role: 'user', content: intentPrompt }],
      });
      if (intent && Array.isArray(intent.genres)) {
        resultInterpretation.genres = Array.from(new Set([...resultInterpretation.genres, ...intent.genres]));
      }
      if (intent && Array.isArray(intent.keywords)) {
        resultInterpretation.keywords = Array.from(new Set([...resultInterpretation.keywords, ...intent.keywords]));
      }
    } catch (_err) {
      // Lỗi hiểu truy vấn thì bỏ qua, không làm gián đoạn tìm kiếm
    }
  }

  // 2. Lấy danh sách từ khóa qua SearchService (khớp trực tiếp DB/Meilisearch)
  let keywordResults = [];
  try {
    const kwRes = await SearchService.search({
      q: cleanQuery,
      productType,
      page: 1,
      limit: 25,
    });
    keywordResults = kwRes.data || [];

    if (keywordResults.length === 0) {
      const tokens = extractCleanKeywords(cleanQuery);
      if (tokens.length > 0) {
        const phraseQuery = tokens.join(' ');
        if (phraseQuery !== cleanQuery.toLowerCase()) {
          const phraseRes = await SearchService.search({
            q: phraseQuery,
            productType,
            page: 1,
            limit: 25,
          });
          keywordResults = phraseRes.data || [];
        }
      }
    }
  } catch (err) {
    console.warn('[SmartSearch] Lỗi tìm kiếm từ khóa:', err.message);
  }

  // 3. Tìm kiếm từ vựng nâng cao BM25F (hỗ trợ cụm từ tiếng Việt, IDF tự động & mở rộng khái niệm)
  let bm25Results = [];
  try {
    const lexicalIndex = await getLexicalIndex();
    if (lexicalIndex) {
      bm25Results = searchBM25F(lexicalIndex, {
        query: cleanQuery,
        expandedPhrases: [...resultInterpretation.keywords, ...localIntent.expandedPhrases],
        inferredGenres: resultInterpretation.genres,
        productType,
        topK: 25,
      });
    }
  } catch (err) {
    console.warn('[SmartSearch] Lỗi tìm kiếm BM25F:', err.message);
  }

  // 4. Lấy danh sách ngữ nghĩa qua Embedding (lọc ngưỡng cosine similarity)
  let semanticMatches = [];
  if (env.ai.provider !== 'none' && llmClient && typeof llmClient.embedText === 'function') {
    try {
      const queryVec = await llmClient.embedText(cleanQuery);
      if (queryVec && Array.isArray(queryVec) && queryVec.length > 0) {
        const rawMatches = embeddingService.findSimilarVectors(queryVec, 25);
        semanticMatches = rawMatches.filter((m) => m.score >= MIN_SIMILARITY_THRESHOLD);
      }
    } catch (err) {
      console.warn('[SmartSearch] Lỗi embedding truy vấn:', err.message);
    }
  }

  // Nếu không có cả BM25F lẫn ngữ nghĩa (ví dụ trong môi trường unit test mock thuần SearchService)
  if (semanticMatches.length === 0 && bm25Results.length === 0) {
    return {
      data: keywordResults.slice(0, limit),
      interpretation: resultInterpretation,
    };
  }

  // 5. Hợp nhất 3 nguồn bằng Reciprocal Rank Fusion (RRF)
  const scoreMap = new Map(); // bookId -> { rrfScore, book }

  // 5a. Điểm từ danh sách từ khóa trực tiếp (SearchService)
  keywordResults.forEach((book, rank) => {
    const bookId = book.id;
    const rrf = 1 / (RRF_K + (rank + 1));
    const entry = scoreMap.get(bookId) || { rrfScore: 0, book };
    entry.rrfScore += rrf;
    scoreMap.set(bookId, entry);
  });

  // 5b. Điểm từ danh sách BM25F (trọng số 1.15 nhờ độ chính xác cao trên tên/tags/cụm tiếng Việt)
  bm25Results.forEach((book, rank) => {
    const bookId = book.id;
    const rrf = 1.15 / (RRF_K + (rank + 1));
    const entry = scoreMap.get(bookId) || { rrfScore: 0, book };
    entry.rrfScore += rrf;
    scoreMap.set(bookId, entry);
  });

  // 5c. Lấy instance sách từ danh sách ngữ nghĩa nếu chưa có trong map
  const missingBookIds = semanticMatches
    .map((m) => m.bookId)
    .filter((id) => !scoreMap.has(id));

  if (missingBookIds.length > 0) {
    const extraBooks = await models.Book.findAll({
      where: { id: { [Op.in]: missingBookIds } },
    });
    for (const b of extraBooks) {
      scoreMap.set(b.id, { rrfScore: 0, book: b });
    }
  }

  // 5d. Cộng điểm từ danh sách ngữ nghĩa (có hệ số theo điểm cosine thực tế)
  semanticMatches.forEach((match, rank) => {
    const entry = scoreMap.get(match.bookId);
    if (entry) {
      const simWeight = 0.8 + Math.min(0.6, Math.max(0, match.score));
      entry.rrfScore += simWeight / (RRF_K + (rank + 1));
    }
  });

  // Cộng boost ưu tiên sách khớp chính xác tên sách / mã sách / tác giả
  const normQuery = normalizeForMatch(cleanQuery);
  if (normQuery.length >= 2) {
    for (const entry of scoreMap.values()) {
      const normName = normalizeForMatch(entry.book.productName);
      const normAuthor = normalizeForMatch(entry.book.author);
      const normCode = normalizeForMatch(entry.book.productId);

      if (normName === normQuery || normCode === normQuery) {
        entry.rrfScore += 0.06;
      } else if (normAuthor === normQuery || (normName && normName.startsWith(normQuery))) {
        entry.rrfScore += 0.03;
      } else if (
        (normName && normName.includes(normQuery)) ||
        (normAuthor && normAuthor.includes(normQuery))
      ) {
        entry.rrfScore += 0.015;
      }
    }
  }

  // Áp dụng hệ số thể loại ưu tiên kết quả đúng ngữ cảnh (và hạ điểm thể loại lệch)
  if (resultInterpretation.genres.length > 0) {
    for (const entry of scoreMap.values()) {
      if (resultInterpretation.genres.includes(entry.book.productType)) {
        entry.rrfScore *= 1.45;
      } else {
        entry.rrfScore *= 0.7;
      }
    }
  }

  // Sắp xếp điểm giảm dần
  let fusedBooks = Array.from(scoreMap.values())
    .sort((a, b) => b.rrfScore - a.rrfScore)
    .map((item) => item.book);

  // Lọc thể loại nếu người dùng yêu cầu lọc cứng
  if (productType && productType.trim()) {
    fusedBooks = fusedBooks.filter((b) => b.productType === productType.trim());
  }

  // Chống trùng lặp tên sách giống hệt nhau (ví dụ nhiều ấn bản tái bản/bản sao) ở top đầu
  const deduped = [];
  const seenTitles = new Set();
  for (const b of fusedBooks) {
    const titleKey = normalizeForMatch(String(b.productName || '').replace(/\(.*?\)/g, ''));
    if (titleKey && seenTitles.has(titleKey)) {
      continue;
    }
    if (titleKey) seenTitles.add(titleKey);
    deduped.push(b);
    if (deduped.length >= limit) break;
  }

  return {
    data: deduped,
    interpretation: resultInterpretation,
  };
}

function expandTopicTerms(topic) {
  const norm = normalizeForMatch(topic);
  if (!norm) return [];
  const padded = ` ${norm} `;
  const terms = new Set([norm]);

  for (const exp of CONCEPT_EXPANSIONS) {
    if (exp.triggers.some((t) => containsPhrase(padded, t))) {
      for (const e of exp.expands) {
        terms.add(e);
      }
    }
  }
  return Array.from(terms).filter((t) => t.length >= 2);
}

module.exports = {
  search,
  RRF_K,
  invalidateLexicalIndex,
  expandTopicTerms,
};

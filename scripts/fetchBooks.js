'use strict';

/**
 * scripts/fetchBooks.js — Thu thập sách từ Google Books API (truy vấn tiếng Việt ngắn gọn)
 * kết hợp Open Library Subjects API & Search API, chuẩn hóa đúng định dạng books.zip của BookWeb,
 * tải ảnh bìa hợp lệ (magic bytes) và đóng gói thành các file .zip sẵn sàng import tại /admin/books.
 *
 * Chạy: node scripts/fetchBooks.js --per-genre=100 --chunk-size=500 --out-prefix=books_extra
 */

const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const { createBookSchema } = require('../src/validators/book.schema');
const imageService = require('../src/services/image.service');
const { getEditionDedupeKey, normalizeForSearch } = require('../src/utils/bookText');

const GOOGLE_BOOKS_API_KEY = process.env.GOOGLE_BOOKS_API_KEY || '';
const FETCH_TIMEOUT_MS = 12000;
const CURRENT_YEAR = new Date().getFullYear();

// 10 thể loại chuẩn của BookWeb: truy vấn ngắn 1-2 từ (tránh AND quá gắt) + Open Library Subject Slugs
const GENRE_PLANS = [
  {
    productType: 'Công nghệ',
    baseTags: ['công nghệ', 'công nghệ số'],
    googleQueries: [
      { q: 'lập trình', lang: 'vi', subTags: ['lập trình'] },
      { q: 'trí tuệ nhân tạo', lang: 'vi', subTags: ['trí tuệ nhân tạo'] },
      { q: 'tin học', lang: 'vi', subTags: ['tin học', 'tin học ứng dụng'] },
      { q: 'python', lang: 'vi', subTags: ['lập trình'] },
    ],
    openLibrarySubjects: [
      { slug: 'computer_science', subTags: ['lập trình', 'tin học'] },
      { slug: 'programming', subTags: ['lập trình'] },
      { slug: 'artificial_intelligence', subTags: ['trí tuệ nhân tạo'] },
    ],
  },
  {
    productType: 'Khoa học',
    baseTags: ['khoa học', 'khám phá'],
    googleQueries: [
      { q: 'khoa học', lang: 'vi', subTags: ['khám phá'] },
      { q: 'vũ trụ', lang: 'vi', subTags: ['vật lý - vũ trụ'] },
      { q: 'sinh học', lang: 'vi', subTags: ['y sinh học'] },
      { q: 'vật lý', lang: 'vi', subTags: ['vật lý - vũ trụ'] },
    ],
    openLibrarySubjects: [
      { slug: 'astronomy', subTags: ['vật lý - vũ trụ'] },
      { slug: 'physics', subTags: ['vật lý - vũ trụ'] },
      { slug: 'biology', subTags: ['y sinh học'] },
    ],
  },
  {
    productType: 'Kinh tế',
    baseTags: ['kinh tế', 'kinh doanh'],
    googleQueries: [
      { q: 'kinh tế', lang: 'vi', subTags: ['kinh tế học'] },
      { q: 'tài chính', lang: 'vi', subTags: ['tài chính', 'tài chính cá nhân'] },
      { q: 'khởi nghiệp', lang: 'vi', subTags: ['khởi nghiệp', 'doanh nhân'] },
      { q: 'marketing', lang: 'vi', subTags: ['marketing'] },
      { q: 'quản trị', lang: 'vi', subTags: ['quản trị'] },
    ],
    openLibrarySubjects: [
      { slug: 'economics', subTags: ['kinh tế học'] },
      { slug: 'finance', subTags: ['tài chính'] },
      { slug: 'entrepreneurship', subTags: ['khởi nghiệp', 'quản trị'] },
    ],
  },
  {
    productType: 'Kỹ năng sống',
    baseTags: ['kỹ năng sống', 'kỹ năng mềm'],
    googleQueries: [
      { q: 'kỹ năng sống', lang: 'vi', subTags: ['phát triển bản thân'] },
      { q: 'giao tiếp', lang: 'vi', subTags: ['tư duy sống'] },
      { q: 'thói quen', lang: 'vi', subTags: ['phát triển bản thân'] },
      { q: 'lãnh đạo', lang: 'vi', subTags: ['tư duy sống'] },
      { q: 'ẩm thực', lang: 'vi', subTags: ['ẩm thực'] },
    ],
    openLibrarySubjects: [
      { slug: 'self-help', subTags: ['phát triển bản thân', 'tư duy sống'] },
      { slug: 'success', subTags: ['phát triển bản thân'] },
      { slug: 'leadership', subTags: ['đàm phán', 'tư duy sống'] },
    ],
  },
  {
    productType: 'Lịch sử',
    baseTags: ['lịch sử'],
    googleQueries: [
      { q: 'lịch sử việt nam', lang: 'vi', subTags: ['lịch sử việt nam'] },
      { q: 'lịch sử thế giới', lang: 'vi', subTags: ['lịch sử thế giới'] },
      { q: 'văn hóa việt nam', lang: 'vi', subTags: ['lịch sử việt nam', 'văn hóa - khảo cứu'] },
      { q: 'tiểu sử', lang: 'vi', subTags: ['tiểu sử - nhân vật'] },
    ],
    openLibrarySubjects: [
      { slug: 'world_history', subTags: ['lịch sử thế giới'] },
      { slug: 'ancient_history', subTags: ['lịch sử thế giới', 'văn hóa - khảo cứu'] },
      { slug: 'biography', subTags: ['tiểu sử - nhân vật'] },
    ],
  },
  {
    productType: 'Ngoại ngữ',
    baseTags: ['ngoại ngữ', 'học ngoại ngữ'],
    googleQueries: [
      { q: 'tiếng hàn', lang: 'vi', subTags: ['tiếng hàn'] },
      { q: 'tiếng nhật', lang: 'vi', subTags: ['tiếng nhật'] },
      { q: 'tiếng trung', lang: 'vi', subTags: ['tiếng trung'] },
      { q: 'tiếng anh', lang: 'vi', subTags: ['tiếng anh'] },
      { q: 'ielts', lang: 'vi', subTags: ['tiếng anh'] },
    ],
    openLibrarySubjects: [
      { slug: 'korean_language', subTags: ['tiếng hàn'] },
      { slug: 'japanese_language', subTags: ['tiếng nhật'] },
      { slug: 'chinese_language', subTags: ['tiếng trung'] },
      { slug: 'english_language', subTags: ['tiếng anh'] },
    ],
  },
  {
    productType: 'Tâm lý',
    baseTags: ['tâm lý', 'tâm lý học'],
    googleQueries: [
      { q: 'tâm lý học', lang: 'vi', subTags: ['tâm lý học'] },
      { q: 'chữa lành', lang: 'vi', subTags: ['chữa lành'] },
      { q: 'triết học', lang: 'vi', subTags: ['triết học', 'triết lý sống'] },
      { q: 'cảm xúc', lang: 'vi', subTags: ['chữa lành'] },
    ],
    openLibrarySubjects: [
      { slug: 'psychology', subTags: ['tâm lý học'] },
      { slug: 'mental_health', subTags: ['chữa lành'] },
      { slug: 'philosophy', subTags: ['triết học', 'triết lý sống'] },
    ],
  },
  {
    productType: 'Thiếu nhi',
    baseTags: ['thiếu nhi', 'giáo dục trẻ'],
    googleQueries: [
      { q: 'thiếu nhi', lang: 'vi', subTags: ['truyện thiếu nhi'] },
      { q: 'cổ tích', lang: 'vi', subTags: ['truyện thiếu nhi', 'truyện cổ tích'] },
      { q: 'nuôi dạy con', lang: 'vi', subTags: ['nuôi dạy con', 'gia đình'] },
      { q: 'trẻ em', lang: 'vi', subTags: ['truyện thiếu nhi'] },
    ],
    openLibrarySubjects: [
      { slug: 'juvenile_fiction', subTags: ['truyện thiếu nhi'] },
      { slug: 'fairy_tales', subTags: ['truyện cổ tích', 'truyện thiếu nhi'] },
      { slug: 'parenting', subTags: ['nuôi dạy con', 'gia đình'] },
    ],
  },
  {
    productType: 'Truyện tranh',
    baseTags: ['truyện tranh', 'truyện giải trí'],
    googleQueries: [
      { q: 'truyện tranh', lang: 'vi', subTags: ['tranh minh họa'] },
      { q: 'manga', lang: 'vi', subTags: ['manga nhật bản'] },
      { q: 'comic', lang: 'vi', subTags: ['tranh minh họa'] },
      { q: 'doraemon', lang: 'vi', subTags: ['manga nhật bản', 'hài hước'] },
    ],
    openLibrarySubjects: [
      { slug: 'manga', subTags: ['manga nhật bản'] },
      { slug: 'comics', subTags: ['tranh minh họa', 'hài hước'] },
      { slug: 'graphic_novels', subTags: ['tranh minh họa', 'giả tưởng'] },
    ],
  },
  {
    productType: 'Văn học',
    baseTags: ['văn học', 'tiểu thuyết'],
    googleQueries: [
      { q: 'tiểu thuyết', lang: 'vi', subTags: ['tiểu thuyết'] },
      { q: 'truyện ngắn', lang: 'vi', subTags: ['truyện ngắn'] },
      { q: 'trinh thám', lang: 'vi', subTags: ['trinh thám'] },
      { q: 'tản văn', lang: 'vi', subTags: ['tản văn'] },
    ],
    openLibrarySubjects: [
      { slug: 'mystery', subTags: ['trinh thám'] },
      { slug: 'classic_literature', subTags: ['kinh điển'] },
      { slug: 'romance', subTags: ['lãng mạn'] },
      { slug: 'fantasy', subTags: ['giả tưởng'] },
    ],
  },
];

function parseArgs(argv) {
  const opts = {
    perGenre: 100,
    chunkSize: 500,
    startId: null,
    outPrefix: 'books_extra',
  };
  for (const arg of argv.slice(2)) {
    const [k, v] = arg.split('=');
    if (k === '--per-genre' && v) opts.perGenre = Math.max(1, parseInt(v, 10) || 100);
    if (k === '--chunk-size' && v) opts.chunkSize = Math.min(900, Math.max(50, parseInt(v, 10) || 500));
    if (k === '--start-id' && v) opts.startId = Math.max(1, parseInt(v, 10) || 978);
    if (k === '--out-prefix' && v) opts.outPrefix = v.trim();
  }
  return opts;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJsonWithTimeout(url, retries = 1) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'BookWebCatalogBuilder/1.0',
        },
      });
      clearTimeout(timer);
      if (res.status === 429) {
        if (attempt < retries) {
          await sleep(1000);
          continue;
        }
        return null;
      }
      if (!res.ok) return null;
      return await res.json();
    } catch (_err) {
      clearTimeout(timer);
      if (attempt < retries) {
        await sleep(400);
      }
    }
  }
  return null;
}

async function downloadValidImage(url) {
  if (!url || typeof url !== 'string') return null;
  const safeUrl = url.replace(/^http:\/\//i, 'https://');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(safeUrl, {
      signal: controller.signal,
      headers: { 'User-Agent': 'BookWebCatalogBuilder/1.0' },
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const arrayBuf = await res.arrayBuffer();
    const buf = Buffer.from(arrayBuf);
    if (buf.length < 1500 || buf.length > 2 * 1024 * 1024) return null;
    const ext = imageService.detectExtensionFromMagicBytes(buf);
    if (!ext) return null;
    return { buffer: buf, ext };
  } catch (_err) {
    clearTimeout(timer);
    return null;
  }
}

function cleanText(str, maxLen = 200) {
  return String(str || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function parseYear(raw) {
  if (!raw) return undefined;
  const m = String(raw).match(/\b(1[89]\d{2}|20\d{2})\b/);
  if (!m) return undefined;
  const y = parseInt(m[1], 10);
  if (y < 1000 || y > CURRENT_YEAR + 1) return undefined;
  return y;
}

function loadExistingCatalogState() {
  const existingKeys = new Set();
  const existingIsbns = new Set();
  let maxIdNum = 0;

  const zipPath = path.join(__dirname, '..', 'books.zip');
  if (fs.existsSync(zipPath)) {
    try {
      const zip = new AdmZip(zipPath);
      const dataEntry = zip.getEntries().find((e) => !e.isDirectory && e.entryName.endsWith('.json'));
      if (dataEntry) {
        const books = JSON.parse(dataEntry.getData().toString('utf8'));
        for (const b of books) {
          const key = getEditionDedupeKey(b.productName || '', b.author || '');
          if (key) existingKeys.add(key);
          if (b.isbn) existingIsbns.add(String(b.isbn).replace(/[-\s]/g, ''));
          const m = String(b.productId || '').match(/^BK(\d+)$/i);
          if (m) maxIdNum = Math.max(maxIdNum, parseInt(m[1], 10));
        }
      }
    } catch (err) {
      console.warn('[FetchBooks] Không đọc được books.zip để khử trùng:', err.message);
    }
  }

  return { existingKeys, existingIsbns, nextIdNum: maxIdNum + 1 || 978 };
}

function buildTags(baseTags, subTags, title, description) {
  const set = new Set([...baseTags, ...subTags].map((t) => String(t).trim().toLowerCase()).filter(Boolean));
  const combined = ` ${normalizeForSearch(`${title} ${description}`)} `;

  const keywordTagMap = [
    ['python', 'lập trình'],
    ['javascript', 'lập trình'],
    ['cpp', 'lập trình'],
    ['machine learning', 'trí tuệ nhân tạo'],
    ['tri tue nhan tao', 'trí tuệ nhân tạo'],
    ['excel', 'tin học ứng dụng'],
    ['tieng han', 'tiếng hàn'],
    ['korean', 'tiếng hàn'],
    ['tieng nhat', 'tiếng nhật'],
    ['japanese', 'tiếng nhật'],
    ['tieng trung', 'tiếng trung'],
    ['chinese', 'tiếng trung'],
    ['ielts', 'tiếng anh'],
    ['toeic', 'tiếng anh'],
    ['trinh tham', 'trinh thám'],
    ['mystery', 'trinh thám'],
    ['detective', 'trinh thám'],
    ['chua lanh', 'chữa lành'],
    ['triet hoc', 'triết học'],
    ['stoic', 'triết học'],
    ['nuoi day con', 'nuôi dạy con'],
    ['parenting', 'nuôi dạy con'],
    ['chung khoan', 'tài chính'],
    ['dau tu', 'tài chính'],
    ['khoi nghiep', 'khởi nghiệp'],
    ['startup', 'khởi nghiệp'],
    ['marketing', 'marketing'],
    ['vu tru', 'vật lý - vũ trụ'],
    ['astronomy', 'vật lý - vũ trụ'],
    ['manga', 'manga nhật bản'],
  ];

  for (const [kw, tag] of keywordTagMap) {
    if (combined.includes(kw)) set.add(tag);
  }

  return Array.from(set).slice(0, 6);
}

/**
 * Thu thập ứng viên tiếng Việt từ Google Books API (truy vấn ngắn gọn)
 */
async function fetchFromGoogleBooks({ q, lang, subTags }, productType, baseTags) {
  const params = new URLSearchParams({
    q,
    printType: 'books',
    maxResults: '40',
  });
  if (lang) params.set('langRestrict', lang);
  if (GOOGLE_BOOKS_API_KEY) params.set('key', GOOGLE_BOOKS_API_KEY);

  const url = `https://www.googleapis.com/books/v1/volumes?${params.toString()}`;
  const json = await fetchJsonWithTimeout(url);
  if (!json || !Array.isArray(json.items)) return [];

  const candidates = [];
  for (const item of json.items) {
    const info = item.volumeInfo || {};
    const title = cleanText(info.title, 190);
    if (!title || title.length < 2) continue;

    const authors = Array.isArray(info.authors) ? cleanText(info.authors.join(', '), 145) : '';
    const publisher = cleanText(info.publisher || '', 145);
    const publishYear = parseYear(info.publishedDate);
    const identifiers = Array.isArray(info.industryIdentifiers) ? info.industryIdentifiers : [];
    const isbnObj =
      identifiers.find((x) => x.type === 'ISBN_13') || identifiers.find((x) => x.type === 'ISBN_10');
    const isbn = isbnObj && isbnObj.identifier ? cleanText(isbnObj.identifier, 20) : '';

    const imageLinks = info.imageLinks || {};
    const coverUrl = imageLinks.thumbnail || imageLinks.smallThumbnail || '';
    if (!coverUrl) continue;

    let description = cleanText(info.description || '', 1500);
    if (description.length < 30) {
      const subDesc = Array.isArray(info.categories) ? info.categories.join(', ') : productType;
      description = `Cuốn sách "${title}"${authors ? ` của tác giả ${authors}` : ''} thuộc nhóm ${productType} (${subDesc}), cung cấp kiến thức và nội dung chọn lọc dành cho độc giả quan tâm chủ đề này.`;
    }

    const infoLink = info.infoLink || info.canonicalVolumeLink || '';
    const buyLinks =
      infoLink && /^https?:\/\//i.test(infoLink)
        ? [{ store: 'Google Books', url: infoLink.slice(0, 480) }]
        : [];

    candidates.push({
      productName: title,
      author: authors || 'Đang cập nhật',
      productType,
      publisher: publisher || 'Đang cập nhật',
      publishYear,
      isbn: isbn || null,
      tags: buildTags(baseTags, subTags, title, description),
      description,
      buyLinks,
      coverUrl,
    });
  }

  return candidates;
}

/**
 * Thu thập nhanh từ Open Library Subjects API (120 đầu sách / 1 lần gọi, có sẵn cover_id)
 */
async function fetchFromOpenLibrarySubject({ slug, subTags }, productType, baseTags, limit = 120) {
  const url = `https://openlibrary.org/subjects/${encodeURIComponent(slug)}.json?limit=${limit}`;
  const json = await fetchJsonWithTimeout(url);
  if (!json || !Array.isArray(json.works)) return [];

  const candidates = [];
  for (const work of json.works) {
    const title = cleanText(work.title, 190);
    if (!title || title.length < 2 || !work.cover_id) continue;

    const authors = Array.isArray(work.authors)
      ? cleanText(
          work.authors
            .map((a) => a && a.name)
            .filter(Boolean)
            .slice(0, 2)
            .join(', '),
          145,
        )
      : '';
    if (!authors) continue;

    const publishYear = parseYear(work.first_publish_year);
    const coverUrl = `https://covers.openlibrary.org/b/id/${work.cover_id}-M.jpg`;
    const subjects = Array.isArray(work.subject) ? work.subject.slice(0, 5).join(', ') : subTags.join(', ');

    const description = `Tác phẩm "${title}" của tác giả ${authors}, thuộc danh mục ${productType}. Nội dung tập trung vào chủ đề: ${subjects || productType}${publishYear ? ` (xuất bản lần đầu năm ${publishYear})` : ''}.`;
    const workUrl = work.key ? `https://openlibrary.org${work.key}` : '';
    const buyLinks = workUrl ? [{ store: 'Open Library', url: workUrl.slice(0, 480) }] : [];

    candidates.push({
      productName: title,
      author: authors,
      productType,
      publisher: 'Open Library Edition',
      publishYear,
      isbn: null,
      tags: buildTags(baseTags, subTags, title, `${description} ${subjects}`),
      description: description.slice(0, 1500),
      buyLinks,
      coverUrl,
    });
  }

  return candidates;
}

/**
 * Tải ảnh bìa theo lô song song
 */
async function attachImagesInBatches(rawCandidates, neededCount, concurrency = 16) {
  const accepted = [];
  for (let i = 0; i < rawCandidates.length && accepted.length < neededCount; i += concurrency) {
    const batch = rawCandidates.slice(i, i + concurrency);
    const results = await Promise.all(
      batch.map(async (cand) => {
        const img = await downloadValidImage(cand.coverUrl);
        if (!img) return null;
        return { cand, img };
      }),
    );

    for (const r of results) {
      if (r && accepted.length < neededCount) {
        accepted.push(r);
      }
    }
  }
  return accepted;
}

async function run() {
  const opts = parseArgs(process.argv);
  const { existingKeys, existingIsbns, nextIdNum } = loadExistingCatalogState();
  let currentIdNum = opts.startId || nextIdNum;

  console.log('='.repeat(70));
  console.log(
    `BẮT ĐẦU THU THẬP SÁCH MỚI: mục tiêu ${opts.perGenre} cuốn/thể loại × 10 thể loại = ${opts.perGenre * 10} cuốn`,
  );
  console.log(`Đã nạp ${existingKeys.size} đầu sách hiện có từ books.zip để tránh trùng lặp.`);
  console.log(`Mã sách mới bắt đầu từ: BK${String(currentIdNum).padStart(5, '0')}`);
  console.log('='.repeat(70));

  const allCollected = [];

  for (const plan of GENRE_PLANS) {
    const genreCandidates = [];
    const seenLocalKeys = new Set();

    const tryPushCandidate = (cand) => {
      const edKey = getEditionDedupeKey(cand.productName, cand.author);
      if (!edKey || existingKeys.has(edKey) || seenLocalKeys.has(edKey)) return;
      const cleanIsbn = cand.isbn ? String(cand.isbn).replace(/[-\s]/g, '') : '';
      if (cleanIsbn && existingIsbns.has(cleanIsbn)) return;

      const check = createBookSchema.safeParse({
        productId: '',
        productName: cand.productName,
        productType: cand.productType,
        author: cand.author,
        publisher: cand.publisher,
        publishYear: cand.publishYear,
        isbn: cand.isbn || '',
        description: cand.description,
        pathImage: '',
        tags: cand.tags,
        buyLinks: cand.buyLinks,
      });
      if (!check.success) return;

      seenLocalKeys.add(edKey);
      genreCandidates.push(cand);
    };

    // 1. Ưu tiên Google Books tiếng Việt
    for (const gq of plan.googleQueries) {
      if (genreCandidates.length >= Math.ceil(opts.perGenre * 1.4)) break;
      const items = await fetchFromGoogleBooks(gq, plan.productType, plan.baseTags);
      items.forEach(tryPushCandidate);
      await sleep(120);
    }

    // 2. Bổ sung nhanh từ Open Library Subjects API để đảm bảo đủ 100% mục tiêu
    if (genreCandidates.length < Math.ceil(opts.perGenre * 1.4)) {
      for (const subj of plan.openLibrarySubjects) {
        if (genreCandidates.length >= Math.ceil(opts.perGenre * 1.5)) break;
        const items = await fetchFromOpenLibrarySubject(subj, plan.productType, plan.baseTags, 120);
        items.forEach(tryPushCandidate);
      }
    }

    // 3. Tải ảnh bìa thực tế & kiểm tra magic bytes
    const withImages = await attachImagesInBatches(genreCandidates, opts.perGenre, 16);

    let genreAdded = 0;
    for (const { cand, img } of withImages) {
      const productId = `BK${String(currentIdNum).padStart(5, '0')}`;
      currentIdNum++;

      const ext = img.ext === '.png' ? '.png' : img.ext === '.webp' ? '.webp' : '.jpg';
      const imgEntryName = `images/${productId}${ext}`;

      const book = {
        productId,
        productName: cand.productName,
        author: cand.author,
        productType: cand.productType,
        publisher: cand.publisher,
        ...(cand.publishYear ? { publishYear: cand.publishYear } : {}),
        isbn: cand.isbn || '',
        tags: cand.tags,
        description: cand.description,
        buyLinks: cand.buyLinks,
        pathImage: imgEntryName,
      };

      const edKey = getEditionDedupeKey(book.productName, book.author);
      if (edKey) existingKeys.add(edKey);
      if (book.isbn) existingIsbns.add(String(book.isbn).replace(/[-\s]/g, ''));

      allCollected.push({ book, imgBuffer: img.buffer, imgEntryName });
      genreAdded++;
    }

    console.log(
      `✓ [${plan.productType}] ứng viên hợp lệ: ${genreCandidates.length} | đã tải ảnh & đóng gói: ${genreAdded}/${opts.perGenre}`,
    );
  }

  if (allCollected.length === 0) {
    console.error('Không thu thập được cuốn sách nào. Vui lòng kiểm tra kết nối mạng.');
    process.exit(1);
  }

  const outDir = path.join(__dirname, '..');
  const createdZips = [];
  const totalChunks = Math.ceil(allCollected.length / opts.chunkSize);

  for (let c = 0; c < totalChunks; c++) {
    const slice = allCollected.slice(c * opts.chunkSize, (c + 1) * opts.chunkSize);
    const zip = new AdmZip();
    const booksPayload = slice.map((item) => item.book);

    zip.addFile('books.json', Buffer.from(JSON.stringify(booksPayload, null, 2), 'utf8'));
    for (const item of slice) {
      zip.addFile(item.imgEntryName, item.imgBuffer);
    }

    const zipFilename =
      totalChunks === 1 ? `${opts.outPrefix}.zip` : `${opts.outPrefix}_part${c + 1}.zip`;
    const zipFullPath = path.join(outDir, zipFilename);
    zip.writeZip(zipFullPath);

    const sizeMb = (fs.statSync(zipFullPath).size / (1024 * 1024)).toFixed(2);
    createdZips.push({ filename: zipFilename, count: slice.length, sizeMb });
  }

  console.log('\n' + '='.repeat(70));
  console.log(`HOÀN TẤT THU THẬP: ${allCollected.length} cuốn sách mới (kèm ảnh bìa hợp lệ).`);
  for (const z of createdZips) {
    console.log(`  📦 ${z.filename}: ${z.count} cuốn | ${z.sizeMb} MB`);
  }
  console.log('Cách nhập vào BookWeb: mở /admin/books -> Nhập dữ liệu -> chọn từng file .zip (chế độ Bỏ qua trùng).');
  console.log('Sau khi nhập xong, chạy "node scripts/embed.js" để tạo vector embedding cho sách mới.');
  console.log('='.repeat(70));
}

if (require.main === module) {
  run().catch((err) => {
    console.error('[FetchBooks] Lỗi:', err);
    process.exit(1);
  });
}

module.exports = { GENRE_PLANS, cleanText, parseYear, buildTags };

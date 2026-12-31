'use strict';

/**
 * scripts/buildViBooksZip.js — Chuyển đổi bộ dataset sách tiếng Việt công khai
 * (bmd1905/Tiki-Books-Exploration) sang đúng định dạng gói .zip của BookWeb:
 * - 100% sách tiếng Việt thật, khử trùng tuyệt đối với 977 cuốn trong books.zip
 * - Ánh xạ chính xác về 10 thể loại chuẩn (productType) và tags chủ đề ngách
 * - Tải ảnh bìa thực tế & xác thực magic bytes
 * - Tự động chia gói <= 500 cuốn/ZIP (nằm gọn dưới giới hạn MAX_ENTRIES = 1000)
 *
 * Chạy: node scripts/buildViBooksZip.js --limit=1000 --chunk-size=500 --out-prefix=books_vi
 */

const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const { createBookSchema } = require('../src/validators/book.schema');
const imageService = require('../src/services/image.service');
const { getEditionDedupeKey, extractCoreTitle, normalizeForSearch } = require('../src/utils/bookText');

const DATASET_URL =
  'https://raw.githubusercontent.com/bmd1905/Tiki-Books-Exploration/main/data/book_data.csv';
const FETCH_TIMEOUT_MS = 12000;
const VIETNAMESE_CHAR_RE =
  /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;

// Bỏ qua các mặt hàng không phải sách (lịch, sổ tay, văn phòng phẩm, thẻ học...)
const NON_BOOK_RE =
  /(?:^|\s)(?:lịch\s+(?:bloc|để\s+bàn|treo\s+tường)|sổ\s+tay|bút\s+bi|bộ\s+thẻ\s+flashcard|đồ\s+chơi|bàn\s+cờ|túi\s+tote|bookmark)(?=\s|$)/i;

function parseCsv(str) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQ = false;
  for (let i = 0; i < str.length; i++) {
    const c = str[i];
    if (inQ) {
      if (c === '"' && str[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') {
        inQ = false;
      } else {
        cell += c;
      }
    } else if (c === '"') {
      inQ = true;
    } else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && str[i + 1] === '\n') i++;
      row.push(cell);
      if (row.length > 1) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += c;
    }
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function parseArgs(argv) {
  const opts = { limit: 1000, chunkSize: 500, outPrefix: 'books_vi', startId: null };
  for (const arg of argv.slice(2)) {
    const [k, v] = arg.split('=');
    if (k === '--limit' && v) opts.limit = Math.max(1, parseInt(v, 10) || 1000);
    if (k === '--chunk-size' && v) opts.chunkSize = Math.min(900, Math.max(50, parseInt(v, 10) || 500));
    if (k === '--out-prefix' && v) opts.outPrefix = v.trim();
    if (k === '--start-id' && v) opts.startId = Math.max(1, parseInt(v, 10) || 978);
  }
  return opts;
}

function loadExistingCatalog() {
  const existingEdKeys = new Set();
  const existingCoreTitles = new Set();
  let maxIdNum = 0;

  const zipPath = path.join(__dirname, '..', 'books.zip');
  if (fs.existsSync(zipPath)) {
    const zip = new AdmZip(zipPath);
    const dataEntry = zip.getEntries().find((e) => !e.isDirectory && e.entryName.endsWith('.json'));
    if (dataEntry) {
      const books = JSON.parse(dataEntry.getData().toString('utf8'));
      for (const b of books) {
        const ek = getEditionDedupeKey(b.productName || '', b.author || '');
        const ct = extractCoreTitle(b.productName || '', b.author || '');
        if (ek) existingEdKeys.add(ek);
        if (ct) existingCoreTitles.add(ct);
        const m = String(b.productId || '').match(/^BK(\d+)$/i);
        if (m) maxIdNum = Math.max(maxIdNum, parseInt(m[1], 10));
      }
    }
  }
  return { existingEdKeys, existingCoreTitles, nextIdNum: maxIdNum + 1 || 978 };
}

/**
 * Ánh xạ thể loại gốc (Tiki) + tên sách sang đúng 1 trong 10 productType chuẩn & tags ngách của BookWeb
 */
function mapCategoryAndTags(rawCategory, title) {
  const cat = normalizeForSearch(rawCategory);
  const normTitle = ` ${normalizeForSearch(title)} `;
  const both = ` ${cat} ${normTitle} `;

  // 1. Ngoại ngữ
  if (
    cat.includes('tieng anh') ||
    cat.includes('tieng hoa') ||
    cat.includes('tieng trung') ||
    cat.includes('tieng nhat') ||
    cat.includes('tieng han') ||
    cat.includes('ngoai ngu') ||
    /\b(?:ielts|toeic|hsk|jlpt|topik|kanji|hiragana)\b/.test(both)
  ) {
    const tags = ['ngoại ngữ', 'học ngoại ngữ'];
    if (cat.includes('tieng anh') || /\b(?:ielts|toeic|english|tieng anh)\b/.test(both)) tags.push('tiếng anh');
    else if (cat.includes('tieng hoa') || cat.includes('tieng trung') || /\b(?:hsk|tieng trung|tieng hoa|chu han)\b/.test(both)) tags.push('tiếng trung');
    else if (cat.includes('tieng nhat') || /\b(?:jlpt|kanji|hiragana|tieng nhat)\b/.test(both)) tags.push('tiếng nhật');
    else if (cat.includes('tieng han') || /\b(?:topik|tieng han)\b/.test(both)) tags.push('tiếng hàn');
    return { productType: 'Ngoại ngữ', tags };
  }

  // 2. Công nghệ
  if (
    cat.includes('cong nghe') ||
    cat.includes('tin hoc') ||
    cat.includes('lap trinh') ||
    /\b(?:python|javascript|java|cpp|csharp|excel|word|powerpoint|lap trinh|tri tue nhan tao|machine learning|an ninh mang|phan mem)\b/.test(both)
  ) {
    const tags = ['công nghệ', 'công nghệ số'];
    if (/\b(?:excel|word|powerpoint|tin hoc)\b/.test(both)) tags.push('tin học', 'tin học ứng dụng');
    if (/\b(?:lap trinh|python|javascript|java|cpp|csharp|code|thuat toan)\b/.test(both)) tags.push('lập trình');
    if (/\b(?:tri tue nhan tao|machine learning|deep learning|ai_tech)\b/.test(both)) tags.push('trí tuệ nhân tạo');
    return { productType: 'Công nghệ', tags };
  }

  // 3. Truyện tranh (kiểm tra cả thể loại gốc lẫn tên các bộ manga/comic nổi tiếng)
  if (
    (cat.includes('truyen tranh') && !cat.includes('ehon')) ||
    cat.includes('manga') ||
    cat.includes('comic') ||
    cat.includes('light novel') ||
    /\b(?:one piece|doraemon|conan|naruto|dragon ball|thanh guom diet quy|spy x family|jujutsu kaisen|attack on titan|bleach|slam dunk|shin cau be but chi|pokemon|fairy tail|hunter x hunter|tokyo revengers|chainsaw man|my hero academia)\b/.test(
      normTitle,
    )
  ) {
    const tags = ['truyện tranh', 'truyện giải trí'];
    if (cat.includes('light novel')) tags.push('light novel', 'giả tưởng');
    else tags.push('manga nhật bản');
    if (/\b(?:trinh tham|conan|tham tu)\b/.test(both)) tags.push('trinh thám');
    return { productType: 'Truyện tranh', tags };
  }

  // 4. Thiếu nhi
  if (
    cat.includes('thieu nhi') ||
    cat.includes('cho be') ||
    cat.includes('ehon') ||
    cat.includes('to mau') ||
    cat.includes('lam cha me') ||
    cat.includes('nuoi day con') ||
    cat.includes('kien thuc ky nang cho tre') ||
    cat.includes('dao duc ky nang song cho tre')
  ) {
    const tags = ['thiếu nhi', 'giáo dục trẻ'];
    if (cat.includes('ehon')) tags.push('truyện ehon', 'tranh minh họa');
    if (cat.includes('to mau')) tags.push('tô màu');
    if (cat.includes('lam cha me') || cat.includes('nuoi day con')) tags.push('nuôi dạy con', 'gia đình');
    if (cat.includes('thieu nhi') || cat.includes('cho be')) tags.push('truyện thiếu nhi');
    return { productType: 'Thiếu nhi', tags };
  }

  // 5. Lịch sử
  if (cat.includes('lich su') || cat.includes('tieu su') || cat.includes('hoi ky') || cat.includes('van hoa')) {
    const tags = ['lịch sử'];
    if (cat.includes('viet nam') || normTitle.includes(' viet nam ')) tags.push('lịch sử việt nam');
    else if (cat.includes('the gioi')) tags.push('lịch sử thế giới');
    if (cat.includes('tieu su') || cat.includes('hoi ky')) tags.push('tiểu sử - nhân vật');
    if (cat.includes('van hoa') || cat.includes('khao cuu')) tags.push('văn hóa - khảo cứu');
    return { productType: 'Lịch sử', tags };
  }

  // 6. Khoa học
  if (
    cat.includes('khoa hoc') ||
    cat.includes('bach khoa') ||
    cat.includes('y hoc') ||
    cat.includes('suc khoe') ||
    cat.includes('vu tru') ||
    cat.includes('vat ly') ||
    cat.includes('sinh hoc')
  ) {
    const tags = ['khoa học', 'khám phá'];
    if (/\b(?:vu tru|thien van|vat ly|ho den|luong tu)\b/.test(both)) tags.push('vật lý - vũ trụ');
    if (/\b(?:y hoc|suc khoe|dinh duong|nao bo|sinh hoc|co the)\b/.test(both)) tags.push('y sinh học');
    return { productType: 'Khoa học', tags };
  }

  // 7. Kinh tế
  if (
    cat.includes('kinh te') ||
    cat.includes('kinh doanh') ||
    cat.includes('tai chinh') ||
    cat.includes('marketing') ||
    cat.includes('ban hang') ||
    cat.includes('quan tri') ||
    cat.includes('lanh dao') ||
    cat.includes('khoi nghiep') ||
    cat.includes('dau tu') ||
    cat.includes('chung khoan')
  ) {
    const tags = ['kinh tế', 'kinh doanh'];
    if (cat.includes('tai chinh') || /\b(?:tai chinh|tien|dau tu|chung khoan)\b/.test(both)) tags.push('tài chính');
    if (cat.includes('marketing') || cat.includes('ban hang')) tags.push('marketing');
    if (cat.includes('quan tri') || cat.includes('lanh dao')) tags.push('quản trị');
    if (cat.includes('khoi nghiep') || normTitle.includes(' khoi nghiep ')) tags.push('khởi nghiệp');
    if (cat.includes('kinh te hoc')) tags.push('kinh tế học');
    return { productType: 'Kinh tế', tags };
  }

  // 8. Tâm lý
  if (
    cat.includes('tam ly') ||
    cat.includes('triet hoc') ||
    cat.includes('chiem tinh') ||
    cat.includes('phong thuy') ||
    cat.includes('ton giao') ||
    cat.includes('tam linh') ||
    /\b(?:chua lanh|cam xuc|lo au|tram cam|chanh niem|tam ly|triet hoc|khac ky)\b/.test(both)
  ) {
    const tags = ['tâm lý', 'tâm lý học'];
    if (/\b(?:chua lanh|an yen|binh an|cam xuc|lo au|tram cam)\b/.test(both)) tags.push('chữa lành');
    if (cat.includes('triet hoc') || normTitle.includes(' triet ')) tags.push('triết học', 'triết lý sống');
    if (cat.includes('chiem tinh')) tags.push('chiêm tinh học');
    if (cat.includes('phong thuy')) tags.push('phong thủy');
    return { productType: 'Tâm lý', tags };
  }

  // 9. Kỹ năng sống
  if (
    cat.includes('ky nang') ||
    cat.includes('tu duy') ||
    cat.includes('song dep') ||
    cat.includes('nau an') ||
    cat.includes('am thuc') ||
    cat.includes('giao duc') ||
    cat.includes('luyen thi')
  ) {
    const tags = ['kỹ năng sống', 'kỹ năng mềm'];
    if (cat.includes('nau an') || cat.includes('am thuc')) tags.push('ẩm thực');
    else tags.push('phát triển bản thân', 'tư duy sống');
    if (/\b(?:dam phan|thuyet phuc|giao tiep)\b/.test(both)) tags.push('đàm phán');
    return { productType: 'Kỹ năng sống', tags };
  }

  // 10. Văn học (Tiểu thuyết, truyện ngắn, tản văn, trinh thám, kinh điển, đam mỹ, ngôn tình, thơ...)
  const tags = ['văn học'];
  if (cat.includes('tieu thuyet')) tags.push('tiểu thuyết');
  if (cat.includes('truyen ngan') || cat.includes('tan van')) tags.push('truyện ngắn', 'tản văn');
  if (cat.includes('truyen dai')) tags.push('truyện dài');
  if (cat.includes('trinh tham')) tags.push('trinh thám', 'tiểu thuyết');
  if (cat.includes('kinh dien')) tags.push('kinh điển', 'tiểu thuyết');
  if (cat.includes('dam my')) tags.push('đam mỹ', 'lãng mạn');
  if (cat.includes('ngon tinh')) tags.push('ngôn tình', 'lãng mạn');
  if (cat.includes('gia tuong') || cat.includes('huyen bi') || cat.includes('phieu luu')) tags.push('giả tưởng');
  if (cat.includes('tho')) tags.push('thơ ca');
  if (tags.length === 1) tags.push('tiểu thuyết');

  return { productType: 'Văn học', tags: Array.from(new Set(tags)).slice(0, 6) };
}

async function downloadValidImage(url) {
  if (!url || !/^https?:\/\//i.test(url)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 BookWebCatalog/1.0' },
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 1500 || buf.length > 2 * 1024 * 1024) return null;
    const ext = imageService.detectExtensionFromMagicBytes(buf);
    if (!ext) return null;
    return { buffer: buf, ext };
  } catch (_err) {
    clearTimeout(timer);
    return null;
  }
}

async function run() {
  const opts = parseArgs(process.argv);
  const { existingEdKeys, existingCoreTitles, nextIdNum } = loadExistingCatalog();
  let currentIdNum = opts.startId || nextIdNum;

  console.log('='.repeat(70));
  console.log(`TẢI & CHUẨN HÓA SÁCH TIẾNG VIỆT (mục tiêu tối đa ${opts.limit} cuốn)`);
  console.log(`Đã nạp ${existingEdKeys.size} đầu sách từ books.zip để khử trùng tuyệt đối.`);
  console.log('='.repeat(70));

  const res = await fetch(DATASET_URL);
  if (!res.ok) {
    throw new Error(`Không tải được dataset CSV (HTTP ${res.status})`);
  }
  const csvText = await res.text();
  const rows = parseCsv(csvText);
  const header = rows[0];

  const seenEd = new Set();
  const seenCore = new Set();
  const candidates = [];

  for (let i = 1; i < rows.length; i++) {
    const raw = {};
    header.forEach((h, idx) => {
      raw[h] = (rows[i][idx] || '').trim();
    });

    const title = raw.title.replace(/\s+/g, ' ').trim().slice(0, 195);
    if (!title || title.length < 2 || !VIETNAMESE_CHAR_RE.test(title)) continue;
    if (NON_BOOK_RE.test(title)) continue;
    if (!raw.cover_link || !/^https?:\/\//i.test(raw.cover_link)) continue;

    const author = (raw.authors || 'Nhiều tác giả').replace(/\s+/g, ' ').trim().slice(0, 145);
    const publisher = (raw.manufacturer || 'Đang cập nhật').replace(/\s+/g, ' ').trim().slice(0, 145);
    const origCategory = raw.catagory || 'Sách tiếng Việt';

    const edKey = getEditionDedupeKey(title, author);
    const coreTitle = extractCoreTitle(title, author);
    if (!edKey || !coreTitle) continue;
    if (existingEdKeys.has(edKey) || existingCoreTitles.has(coreTitle)) continue;
    if (seenEd.has(edKey) || seenCore.has(coreTitle)) continue;

    const { productType, tags } = mapCategoryAndTags(origCategory, title);
    const pages = parseInt(raw.pages, 10);
    const reviews = parseInt(raw.n_review, 10);
    const avgRating = parseFloat(raw.avg_rating);

    const detailsParts = [];
    if (Number.isFinite(pages) && pages > 10) detailsParts.push(`độ dài ${pages} trang`);
    if (Number.isFinite(avgRating) && avgRating >= 3.5 && Number.isFinite(reviews) && reviews >= 10) {
      detailsParts.push(`được cộng đồng bạn đọc đánh giá ${avgRating.toFixed(1)}/5 sao (${reviews} lượt nhận xét)`);
    }

    const description = `"${title}" là ấn phẩm thuộc dòng ${origCategory} (${productType}) của tác giả ${author}, do ${publisher} phát hành${detailsParts.length ? `, ${detailsParts.join(', ')}` : ''}. Cuốn sách mang đến góc nhìn chọn lọc và nội dung giá trị cho độc giả quan tâm chủ đề ${tags.join(', ')}.`;

    // Kiểm tra schema trước khi tải ảnh
    const check = createBookSchema.safeParse({
      productId: '',
      productName: title,
      productType,
      author,
      publisher,
      isbn: '',
      description,
      pathImage: '',
      tags,
      buyLinks: [],
    });
    if (!check.success) continue;

    seenEd.add(edKey);
    seenCore.add(coreTitle);

    candidates.push({
      productName: title,
      author,
      productType,
      publisher,
      isbn: '',
      tags,
      description,
      buyLinks: [],
      coverUrl: raw.cover_link,
      popularityScore: (Number.isFinite(reviews) ? reviews : 0) * (Number.isFinite(avgRating) ? avgRating : 4),
    });
  }

  // Ưu tiên chọn các cuốn sách tiếng Việt phổ biến & được đánh giá cao nhất, đồng thời cân bằng các thể loại
  candidates.sort((a, b) => b.popularityScore - a.popularityScore);
  console.log(`Tổng ứng viên 100% tiếng Việt không trùng books.zip: ${candidates.length} cuốn.`);

  // Tải ảnh bìa song song theo lô (concurrency = 20)
  const accepted = [];
  const concurrency = 20;
  for (let i = 0; i < candidates.length && accepted.length < opts.limit; i += concurrency) {
    const batch = candidates.slice(i, i + concurrency);
    const results = await Promise.all(
      batch.map(async (cand) => {
        const img = await downloadValidImage(cand.coverUrl);
        if (!img) return null;
        return { cand, img };
      }),
    );
    for (const r of results) {
      if (r && accepted.length < opts.limit) {
        accepted.push(r);
      }
    }
    if ((i / concurrency) % 5 === 0) {
      console.log(`  ... đã tải xong ảnh bìa: ${accepted.length}/${Math.min(opts.limit, candidates.length)}`);
    }
  }

  const genreStats = new Map();
  const finalRecords = [];

  for (const { cand, img } of accepted) {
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
      isbn: '',
      tags: cand.tags,
      description: cand.description,
      buyLinks: cand.buyLinks,
      pathImage: imgEntryName,
    };

    genreStats.set(book.productType, (genreStats.get(book.productType) || 0) + 1);
    finalRecords.push({ book, imgBuffer: img.buffer, imgEntryName });
  }

  // Đóng gói thành các file ZIP <= chunkSize cuốn VÀ <= 42 MB (an toàn dưới ngưỡng MAX_IMPORT_ZIP_MB = 50 MB)
  const outDir = path.join(__dirname, '..');
  const maxZipBytes = 42 * 1024 * 1024;
  const chunks = [];
  let curChunk = [];
  let curBytes = 0;

  for (const item of finalRecords) {
    const estBytes = item.imgBuffer.length + 1200;
    if (curChunk.length > 0 && (curChunk.length >= opts.chunkSize || curBytes + estBytes > maxZipBytes)) {
      chunks.push(curChunk);
      curChunk = [];
      curBytes = 0;
    }
    curChunk.push(item);
    curBytes += estBytes;
  }
  if (curChunk.length > 0) chunks.push(curChunk);

  const zipSummaries = [];
  for (let c = 0; c < chunks.length; c++) {
    const slice = chunks[c];
    const zip = new AdmZip();
    zip.addFile('books.json', Buffer.from(JSON.stringify(slice.map((x) => x.book), null, 2), 'utf8'));
    for (const item of slice) {
      zip.addFile(item.imgEntryName, item.imgBuffer);
    }

    const zipFilename = chunks.length === 1 ? `${opts.outPrefix}.zip` : `${opts.outPrefix}_part${c + 1}.zip`;
    const zipFullPath = path.join(outDir, zipFilename);
    zip.writeZip(zipFullPath);
    const sizeMb = (fs.statSync(zipFullPath).size / (1024 * 1024)).toFixed(2);
    zipSummaries.push({ filename: zipFilename, count: slice.length, sizeMb });
  }

  console.log('\n' + '='.repeat(70));
  console.log(`HOÀN TẤT: ${finalRecords.length} cuốn sách 100% TIẾNG VIỆT (kèm ảnh bìa hợp lệ).`);
  console.log('Phân bổ theo thể loại:');
  for (const [g, cnt] of [...genreStats.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  - ${g}: ${cnt} cuốn`);
  }
  console.log('Các gói ZIP đã xuất:');
  for (const z of zipSummaries) {
    console.log(`  📦 ${z.filename}: ${z.count} cuốn | ${z.sizeMb} MB`);
  }
  console.log('='.repeat(70));
}

if (require.main === module) {
  run().catch((err) => {
    console.error('[BuildViBooksZip] Lỗi:', err);
    process.exit(1);
  });
}

module.exports = { mapCategoryAndTags, parseCsv };

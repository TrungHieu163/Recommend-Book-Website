'use strict';

/**
 * bookText.js — Bộ chuẩn hóa văn bản, tên tác phẩm gốc, tập/quyển, tác giả và độ đo mờ (fuzzy)
 * Dùng chung cho Search (DB/Meili), SmartSearch (BM25F + RRF), Chatbot và RecommendService.
 */

// Các tác giả mang tính chất giữ chỗ / tổng hợp — KHÔNG được cộng điểm "cùng tác giả" khi đề xuất
const GENERIC_AUTHORS = new Set([
  'nhieu tac gia',
  'chua ro',
  'khong ro',
  'chua cap nhat',
  'tac gia chua cap nhat',
  'khuyet danh',
  'vo danh',
  'anonymous',
  'unknown',
  'n a',
  'na',
  'none',
  'tong hop',
  'suu tam',
  'ban bien tap',
  'nhom tac gia',
  'nhom bien soan',
  'vien ngon ngu',
  'nha xuat ban',
  'nxb',
  'first news',
  'alphabooks',
  'alpha books',
  'nha nam',
  'kim dong',
  'nxb tre',
  'stk',
  'vn guide',
]);

// Từ khóa bao bì / hình thức xuất bản gây nhiễu khi so khớp từ khóa tiêu đề giữa 2 cuốn sách
const TITLE_PACKAGING_WORDS = new Set([
  'sach',
  'cuon',
  'quyen',
  'bo',
  'combo',
  'boxset',
  'tron',
  'tap',
  'phan',
  'tai',
  'ban',
  'bia',
  'mem',
  'cung',
  'kho',
  'nho',
  'lon',
  'chon',
  'le',
  'kem',
  'tang',
  'qua',
  'phien',
  'moi',
  'dac',
  'biet',
  'mau',
  'tranh',
  'minh',
  'hoa',
  'file',
  'mp3',
  'audio',
  'book',
  'edition',
  'deluxe',
  'ultimate',
  'bookmark',
  'so',
  'tay',
  'phu',
  'luc',
]);

// Các tag lặp lại tên danh mục hoặc quá rộng (~100 sách/danh mục), cần giảm trọng số so với tag ngách
const BROAD_CATEGORY_TAGS = new Set([
  'van hoc',
  'kinh te',
  'kinh doanh',
  'ky nang song',
  'ky nang mem',
  'tam ly',
  'tam ly hoc',
  'cong nghe',
  'cong nghe so',
  'khoa hoc',
  'kham pha',
  'lich su',
  'thieu nhi',
  'giao duc tre',
  'truyen tranh',
  'ngoai ngu',
  'hoc ngoai ngu',
]);

/**
 * Chuẩn hóa Unicode NFC an toàn
 */
function toNFC(str) {
  if (!str || typeof str !== 'string') return '';
  return str.normalize('NFC');
}

/**
 * Bảo toàn các ký hiệu công nghệ đặc biệt (C++, C#, .NET, Node.js, chữ viết tắt J.K.) trước khi bỏ dấu câu
 */
function preserveSpecialTokens(raw) {
  return (
    toNFC(raw)
      // C/C++ -> c_lang cpp; "lập trình C" / "ngôn ngữ C" -> giữ token c_lang
      .replace(/\bC\s*\/\s*C\+\+(?=\s|$|[.,!?;:)\]])/gi, ' c_lang cpp ')
      .replace(/\b(lập\s+trình|ngôn\s+ngữ)\s+C(?=\s|$|[.,!?;:)\]])/gi, '$1 c_lang ')
      // C++ -> cpp
      .replace(/\bC\+\+(?=\s|$|[.,!?;:)\]/])/gi, ' cpp ')
      // C# -> csharp
      .replace(/\bC#(?=\s|$|[.,!?;:)\]/])/gi, ' csharp ')
      // .NET -> dotnet (chỉ khi đứng độc lập hoặc sau khoảng trắng/ngoặc, không bắt .net trong tên miền)
      .replace(/(^|[\s([/])\.NET\b/gi, '$1 dotnet ')
      // Node.js, React.js, Vue.js, Next.js, Express.js -> nodejs, reactjs...
      .replace(/\b(node|react|vue|next|nest|nuxt|express|three|chart|d3)\.js\b/gi, '$1js')
      // Gộp chữ viết tắt tên tác giả kiểu "J. K. Rowling" hoặc "J.K. Rowling" -> "JK Rowling"
      .replace(/\b([A-Za-z])\.\s*([A-Za-z])\.(?:\s*([A-Za-z])\.)?/g, (_m, a, b, c) => `${a}${b}${c || ''} `)
  );
}

/**
 * Chuẩn hóa chuỗi phục vụ tìm kiếm/so khớp không dấu:
 * - NFC -> bảo toàn C++/C#/.NET/Node.js/J.K.
 * - Bỏ dấu tiếng Việt, đ/Đ -> d, chữ thường
 * - Thay mọi dấu câu còn lại bằng khoảng trắng
 */
function normalizeForSearch(text) {
  if (text === null || text === undefined) return '';
  const str = typeof text === 'string' ? text : String(text);
  if (!str) return '';

  return preserveSpecialTokens(str)
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_+\s]/gu, ' ')
    .replace(/\+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Trích xuất ký hiệu tập/phần/trình độ từ tên sách để phân biệt các tập khác nhau trong cùng bộ sách
 * Ví dụ: "(Tập 1)" -> "vol_1", "Phần II" -> "part_ii", "HSK 4" -> "hsk_4"
 */
function extractVolumeMarker(productName) {
  const norm = normalizeForSearch(productName);
  if (!norm) return '';

  // Tránh coi "tập lẻ", "chọn tập", "trọn bộ 7 tập", "bộ 2 cuốn" là số thứ tự tập đơn lẻ
  // Bắt "tap 1", "tap 107", "phan 2", "phan ii", "quyen 3", "season 0"
  const volMatches = [];
  const volRegex = /\b(?:tap|phan|quyen|season|vol|volume)\s+(\d{1,4}|i{1,3}|iv|vi{0,3}|ix|xi{0,3})\b/g;
  let m;
  while ((m = volRegex.exec(norm)) !== null) {
    volMatches.push(`${m[1]}_${m[2]}`);
  }
  if (volMatches.length > 0) {
    return volMatches.join('|');
  }

  // Bắt số trình độ ngoại ngữ hoặc số thứ tự ngay sau tên riêng: "hsk 4", "yct 1", "beartown 1"
  const levelMatch = norm.match(/\b(hsk|yct|jlpt|topik)\s*(\d)\b/);
  if (levelMatch) {
    return `${levelMatch[1]}_${levelMatch[2]}`;
  }

  return '';
}

/**
 * Kiểm tra xem một cụm nằm trong ngoặc hoặc sau dấu gạch ngang có phải là thông tin phụ bản / bao bì / quà tặng không
 */
function isEditionOrPackagingClause(normClause, normAuthors = []) {
  if (!normClause) return true;

  // Khớp tên tác giả hoặc dịch giả ở hậu tố tiêu đề ("- Nguyễn Nhật Ánh", "- Phương dịch", "- NXB Trẻ")
  if (normAuthors.some((a) => a.length >= 4 && (normClause === a || normClause.includes(a)))) {
    return true;
  }
  if (/\b(?:dich|bien soan|chu bien|hieu dinh|nxb|nha xuat ban|first news|times book|alphabooks|nha nam|kim dong)\b/.test(normClause)) {
    return true;
  }

  // Các cụm mô tả hình thức sách / tái bản / quà tặng / combo
  const packagingPatterns = [
    /^tai ban(?:\s+\d{4})?$/,
    /^bia\s+(?:mem|cung)(?:\s+tai ban)?$/,
    /^kho\s+(?:nho|lon)$/,
    /^ban\s+(?:mau|dac biet|dich goc|gioi han|moi|ky niem).*$/,
    /^phien ban.*$/,
    /^chon tap(?:\s+le)?$/,
    /^tu tap\s+\d+.*$/,
    /^(?:kem|tang|qua tang|tang kem)\b.*$/,
    /^\d+\s+phien ban.*$/,
    /^(?:bo|tron bo)\s+\d+\s+(?:cuon|tap|quyen).*$/,
    /^(?:ultimate|deluxe|special|collector)\s+edition$/,
    /^dung cho cac phien ban.*$/,
    /^phan\s+(?:co ban|nang cao).*$/,
    /^stk$/,
  ];

  return packagingPatterns.some((re) => re.test(normClause));
}

/**
 * Rút trích tên sách cốt lõi (đã bỏ tiền tố "Sách/Combo/Boxset", thông tin tái bản/bìa mềm/quà tặng và hậu tố tên tác giả)
 * Phục vụ:
 * 1) So khớp chính xác khi người dùng gõ "Nhà Giả Kim" (tên DB là "Sách Nhà Giả Kim (Tái Bản)")
 * 2) Cơ sở để tạo khóa chống trùng lặp ấn bản
 */
function extractCoreTitle(productName, author = '') {
  const raw = toNFC(productName).trim();
  if (!raw) return '';

  const normAuthors = normalizeAuthorList(author);

  // 1. Bỏ các cụm trong ngoặc đơn/ngoặc vuông nếu là thông tin ấn bản/quà tặng/tác giả (giữ lại nếu là Tập/Phần quan trọng sẽ xử lý riêng)
  let cleaned = raw.replace(/\(([^)]*)\)|\[([^\]]*)\]/g, (full, p1, p2) => {
    const inner = normalizeForSearch(p1 || p2 || '');
    if (!inner) return ' ';
    if (/^(?:tap|phan|quyen|season|vol)\s+(\d+|[ivx]+)$/.test(inner)) {
      return ` ${inner} `;
    }
    if (isEditionOrPackagingClause(inner, normAuthors)) {
      return ' ';
    }
    // Nếu trong ngoặc rất dài (> 6 từ, thường là câu quảng cáo phụ) thì lược bỏ khỏi coreTitle
    if (inner.split(' ').length > 6) {
      return ' ';
    }
    return ` ${p1 || p2} `;
  });

  // 2. Bỏ tiền tố thương mại đầu dòng theo vòng lặp (vd: "Sách - Trọn Bộ Giáo Trình", "Combo 2 cuốn Sách ...")
  let prevCleaned = '';
  while (cleaned !== prevCleaned) {
    prevCleaned = cleaned;
    cleaned = cleaned
      .replace(/^(?:sách|truyện\s+dành\s+cho\s+thiếu\s+nhi)\s*[-:–—]+\s*/i, '')
      .replace(/^sách\s+/i, '')
      .replace(/^(?:combo\s+\d*\s*(?:cuốn|quyển|tập|bộ)?\s*[-:–—]?\s*)/i, '')
      .replace(/^(?:boxset|trọn\s+bộ|bộ\s+sách|bộ\s+truyện)\s*[-:–—]?\s*/i, '');
  }

  // 3. Tách theo dấu gạch ngang " - " / " – " / " — " và loại bỏ các vế hậu tố là tái bản / bìa / quà tặng / tên tác giả / NXB
  const segments = cleaned
    .split(/\s*[-–—]\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const keptSegments = [];
  for (let i = 0; i < segments.length; i++) {
    const normSeg = normalizeForSearch(segments[i]);
    if (!normSeg) continue;
    if (i > 0 && isEditionOrPackagingClause(normSeg, normAuthors)) {
      continue;
    }
    keptSegments.push(normSeg);
  }

  const joined = (keptSegments.length > 0 ? keptSegments.join(' ') : normalizeForSearch(cleaned))
    .replace(/\b(?:tai ban(?:\s+\d{4})?|bia mem|bia cung|kho nho|kho lon|chon tap le|chon tap)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return joined || normalizeForSearch(raw);
}

/**
 * Tạo khóa định danh tác phẩm để chống trùng lặp ấn bản (Edition Deduplication Key):
 * - Gộp các bản tái bản / bìa cứng / bìa mềm / khổ nhỏ / có hoặc không hậu tố tác giả về CÙNG 1 khóa
 *   (vd: "Sách Việt Nam Sử Lược (Bìa Mềm)" == "Sách Việt Nam Sử Lược (Bìa Cứng) - Tái Bản")
 * - NHƯNG giữ riêng các Tập khác nhau ("Dạy Con Làm Giàu Tập 1" != "Dạy Con Làm Giàu Tập 2")
 *   và giữ riêng các phụ đề chuyên môn khác nhau ("Nhập Môn Lập Trình Thi Đấu - Python" != "... - C/C++")
 */
function getEditionDedupeKey(productName, author = '') {
  const raw = toNFC(productName).trim();
  if (!raw) return '';

  const volMarker = extractVolumeMarker(raw);
  let core = extractCoreTitle(raw, author);

  // Loại bỏ ký hiệu "tap 1", "phan 2" khỏi phần chữ để chuẩn hóa rồi đính kèm volMarker thống nhất ở cuối
  core = core
    .replace(/\b(?:tap|phan|quyen|season|vol|volume)\s+(\d{1,4}|i{1,3}|iv|vi{0,3}|ix|xi{0,3})\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Nếu tiêu đề có phần phụ đề giải thích dài sau tên chính (vd: "AI - Lợi Và Hại - AI Snake Oil" vs "Sách AI - Lợi Và Hại",
  // hoặc "Đắc Nhân Tâm - Bản Dịch Gốc Từ Nguyễn Hiến Lê" vs "Đắc Nhân Tâm"), kiểm tra vế đầu tiên
  const rawCleanedPrefix = raw
    .replace(/^(?:combo\s+\d*\s*(?:cuốn|quyển|tập|bộ)?\s*|boxset\s+|bộ\s+sách\s+|sách\s*[-:–—]?\s*)/i, '')
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ');
  const dashParts = rawCleanedPrefix
    .split(/\s*[-–—:]\s+/)
    .map((p) =>
      normalizeForSearch(p)
        .replace(/\b(?:tap|phan|quyen|season|vol|volume)\s+(\d{1,4}|i{1,3}|iv|vi{0,3}|ix|xi{0,3})\b/g, ' ')
        .replace(/\b(?:tai ban(?:\s+\d{4})?|bia mem|bia cung|kho nho|kho lon)\b/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter(Boolean);

  // Chỉ rút về vế đầu nếu vế đầu đã đủ đặc trưng (>= 3 từ, không phải tên chung như "tin hoc", "khoa hoc kham pha", "nhap mon lap trinh thi dau" có hậu tố ngôn ngữ ngắn)
  if (dashParts.length >= 2) {
    const firstPart = dashParts[0];
    const secondPart = dashParts[1];
    const firstWordCount = firstPart.split(' ').length;
    const secondWordCount = secondPart.split(' ').length;
    const GENERIC_SERIES_PREFIXES = new Set([
      'khoa hoc kham pha',
      'lich su viet nam bang tranh',
      'lich su van minh the gioi',
      'nhap mon lap trinh thi dau',
      'be tap ke chuyen',
      'cam nang sinh ton',
      'who chuyen ke ve danh nhan the gioi',
      'truyen tranh lop hoc xa stress',
    ]);

    if (firstWordCount >= 3 && secondWordCount >= 4 && !GENERIC_SERIES_PREFIXES.has(firstPart)) {
      core = firstPart;
    }
  }

  return volMarker ? `${core}::${volMarker}` : core;
}

/**
 * Rút trích tên bộ sách (Series Key) không kèm số tập — dùng để nhận diện Tập tiếp theo hoặc giới hạn số tập cùng bộ
 */
function getSeriesBaseKey(productName, author = '') {
  const key = getEditionDedupeKey(productName, author);
  return key.split('::')[0] || '';
}

/**
 * Chuẩn hóa danh sách tác giả thực sự (tách đồng tác giả, bỏ học hàm/vai trò, loại bỏ "Nhiều tác giả"/"Chưa rõ")
 * @param {string} authorStr
 * @returns {string[]} Mảng tên tác giả chuẩn hóa không dấu
 */
function normalizeAuthorList(authorStr) {
  if (!authorStr || typeof authorStr !== 'string') return [];

  const parts = toNFC(authorStr)
    .replace(/\([^)]*\)/g, ' ')
    .split(/[,;&/]+|\s+và\s+|\s+&\s+/i);

  const result = [];
  for (const part of parts) {
    const norm = normalizeForSearch(part)
      // Bỏ học hàm, học vị, vai trò biên dịch
      .replace(/^(?:gs|pgs|ts|ths|bs|dr|prof|mr|mrs|ms)\s+/g, '')
      .replace(/\s+(?:bien soan|chu bien|dich|hieu dinh|suu tam|minh hoa|ke)$/g, '')
      .trim();

    if (!norm || norm.length < 2) continue;
    if (GENERIC_AUTHORS.has(norm)) continue;
    if (!result.includes(norm)) {
      result.push(norm);
    }
  }

  return result;
}

/**
 * Tính mức độ trùng khớp tác giả giữa 2 cuốn sách:
 * - 1.0: Trùng hoàn toàn tác giả chính
 * - 0.65: Có ít nhất 1 đồng tác giả chung
 * - 0: Khác tác giả hoặc một trong hai là "Nhiều tác giả"/"Chưa rõ"
 */
function computeAuthorSimilarity(authorA, authorB) {
  const listA = normalizeAuthorList(authorA);
  const listB = normalizeAuthorList(authorB);
  if (listA.length === 0 || listB.length === 0) return 0;

  // Chuẩn hóa thêm trường hợp viết dính chữ viết tắt ("jk rowling" vs "j k rowling")
  const compactA = listA.map((a) => a.replace(/\b([a-z])\s+([a-z])\b/g, '$1$2'));
  const compactB = new Set(listB.map((b) => b.replace(/\b([a-z])\s+([a-z])\b/g, '$1$2')));

  let shared = 0;
  for (const a of compactA) {
    if (compactB.has(a)) shared++;
  }
  if (shared === 0) return 0;
  if (shared === compactA.length && shared === compactB.size) return 1.0;
  return 0.65;
}

/**
 * Tách các từ khóa mang nội dung thực sự của tên sách (loại bỏ từ bao bì như "sách", "bìa", "mềm", "tái", "bản", "tặng", "kèm")
 */
function tokenizeMeaningfulTitle(productName, author = '') {
  const core = extractCoreTitle(productName, author);
  if (!core) return new Set();
  return new Set(
    core
      .split(' ')
      .filter((w) => w.length >= 2 && !TITLE_PACKAGING_WORDS.has(w) && !/^\d+$/.test(w)),
  );
}

/**
 * Khoảng cách chỉnh sửa Damerau-Levenshtein có giới hạn (optimal string alignment)
 * Trả về maxDist + 1 ngay khi vượt ngưỡng để chạy cực nhanh (< 0.2ms trên toàn bộ từ điển)
 */
function boundedEditDistance(a, b, maxDist = 2) {
  if (a === b) return 0;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  if (la === 0) return lb <= maxDist ? lb : maxDist + 1;
  if (lb === 0) return la <= maxDist ? la : maxDist + 1;

  // Mảng 3 dòng cho Damerau-Levenshtein (chèn, xóa, thay thế, đảo 2 ký tự liền kề)
  let prev2 = new Array(lb + 1);
  let prev1 = new Array(lb + 1);
  let curr = new Array(lb + 1);

  for (let j = 0; j <= lb; j++) prev1[j] = j;

  for (let i = 1; i <= la; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    const ca = a.charCodeAt(i - 1);

    for (let j = 1; j <= lb; j++) {
      const cb = b.charCodeAt(j - 1);
      const cost = ca === cb ? 0 : 1;
      let val = Math.min(
        prev1[j] + 1, // xóa
        curr[j - 1] + 1, // chèn
        prev1[j - 1] + cost, // thay thế
      );

      // Đảo chỗ 2 ký tự kề nhau (vd: "poter" / "teh" / "tma")
      if (i > 1 && j > 1 && ca === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === cb) {
        val = Math.min(val, prev2[j - 2] + 1);
      }

      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }

    if (rowMin > maxDist) return maxDist + 1;

    const tmp = prev2;
    prev2 = prev1;
    prev1 = curr;
    curr = tmp;
  }

  return prev1[lb];
}

/**
 * Tìm các từ gần đúng nhất trong từ điển cho một từ khóa gõ sai (chỉ kích hoạt cho từ >= 4 ký tự không có trong từ điển)
 * @param {string} token Từ khóa đã chuẩn hóa không dấu
 * @param {Iterable<string>} vocabulary Tập từ vựng trong chỉ mục
 * @param {number} maxMatches Số từ gợi ý tối đa
 * @returns {Array<{ term: string, similarity: number }>}
 */
function findFuzzyMatches(token, vocabulary, maxMatches = 2) {
  if (!token || token.length < 4 || !vocabulary) return [];
  // Không fuzzy trên chuỗi thuần số / mã sách để tránh khớp nhầm BK00012 sang BK00013
  if (/\d/.test(token)) return [];

  const maxDist = token.length >= 8 ? 2 : 1;
  const c0 = token.charCodeAt(0);
  const c1 = token.charCodeAt(1);
  const candidates = [];

  for (const cand of vocabulary) {
    if (!cand || cand.length < 4 || cand === token || /\d/.test(cand)) continue;
    if (Math.abs(cand.length - token.length) > maxDist) continue;

    // Ký tự đầu phải khớp, hoặc là phép đảo 2 ký tự đầu tiên (tăng tốc gấp 20 lần & chặn nhiễu tiếng Việt như "tien" -> "toan")
    const d0 = cand.charCodeAt(0);
    const sameStart = d0 === c0;
    const swappedStart = d0 === c1 && cand.charCodeAt(1) === c0;
    if (!sameStart && !swappedStart) continue;

    // Trường hợp gõ thiếu hậu tố 1-2 ký tự ở từ dài (vd: "sapien" -> "sapiens", "sherlock" / "holme" -> "holmes")
    if (token.length >= 5 && cand.startsWith(token) && cand.length - token.length <= 2) {
      candidates.push({ term: cand, dist: 1, similarity: 0.88 });
      continue;
    }

    const dist = boundedEditDistance(token, cand, maxDist);
    if (dist <= maxDist) {
      const similarity = 1 - dist / Math.max(token.length, cand.length);
      if (similarity >= 0.72) {
        candidates.push({ term: cand, dist, similarity });
      }
    }
  }

  candidates.sort((a, b) => a.dist - b.dist || b.similarity - a.similarity || a.term.length - b.term.length);
  return candidates.slice(0, maxMatches).map(({ term, similarity }) => ({ term, similarity }));
}

module.exports = {
  GENERIC_AUTHORS,
  TITLE_PACKAGING_WORDS,
  BROAD_CATEGORY_TAGS,
  toNFC,
  preserveSpecialTokens,
  normalizeForSearch,
  extractVolumeMarker,
  extractCoreTitle,
  getEditionDedupeKey,
  getSeriesBaseKey,
  normalizeAuthorList,
  computeAuthorSimilarity,
  tokenizeMeaningfulTitle,
  boundedEditDistance,
  findFuzzyMatches,
};

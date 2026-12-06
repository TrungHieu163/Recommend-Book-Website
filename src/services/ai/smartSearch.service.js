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
// bge-m3 (Ollama) cho điểm cosine nền cao hơn Gemini nên cần ngưỡng cao hơn để lọc nhiễu (có thể ghi đè bằng AI_SIMILARITY_THRESHOLD)
const MIN_SIMILARITY_THRESHOLD = process.env.AI_SIMILARITY_THRESHOLD
  ? parseFloat(process.env.AI_SIMILARITY_THRESHOLD)
  : String(env.ai.provider || '').toLowerCase() === 'ollama'
    ? 0.5
    : 0.35;
// Chỉ giữ các kết quả ngữ nghĩa nằm trong khoảng này so với điểm cao nhất (tránh kéo theo sách "na ná" không liên quan)
const SEMANTIC_RELATIVE_MARGIN = parseFloat(process.env.AI_SIMILARITY_MARGIN || '0.12');
const LEXICAL_CACHE_TTL_MS = 60 * 1000;
const VALID_GENRES = new Set([
  'Công nghệ', 'Khoa học', 'Kinh tế', 'Kỹ năng sống', 'Lịch sử',
  'Ngoại ngữ', 'Tâm lý', 'Thiếu nhi', 'Truyện tranh', 'Văn học',
]);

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

// Quy tắc nhận diện từ viết tắt / ngữ cảnh nhạy dấu & hoa-thường TRƯỚC khi bỏ dấu tiếng Việt
// (Tránh nhầm "IT" công nghệ với "ít" số lượng, hoặc "AI" trí tuệ nhân tạo với đại từ "ai")
const RAW_ACCURATE_RULES = [
  {
    // "IT" viết hoa, hoặc "it" không dấu đi kèm ngữ cảnh nghề nghiệp/học tập ("sinh viên it", "ngành it", "dân it", "học it", "làm it")
    regex:
      /\bIT\b|(?:^|\s)(?:sinh\s+viên|ngành|dân|học|làm|chuyên\s+ngành|mảng|công\s+ty|việc\s+làm|kỹ\s+sư|tài\s+liệu)\s+it(?=\s|$)/,
    genres: ['Công nghệ'],
    primaryTags: ['lap trinh', 'tin hoc', 'cong nghe so'],
    expands: ['cong nghe', 'cong nghe so', 'lap trinh', 'tin hoc', 'phan mem', 'mang bao mat'],
  },
  {
    // "AI" viết hoa, "A.I", hoặc các thuật ngữ GenAI/LLM rõ ràng (không bắt đại từ "ai" viết thường trong "sách cho ai buồn")
    regex:
      /\bAI\b|\bA\.I\.?\b|(?:^|\s)(?:học|làm|công\s+nghệ|ứng\s+dụng|mô\s+hình|tác\s+nhân)\s+ai(?=\s|$)|\b(?:chatgpt|gpt|llm|genai|copilot|prompt\s*engineering)\b/i,
    genres: ['Công nghệ'],
    primaryTags: ['tri tue nhan tao', 'cong nghe so'],
    expands: ['tri tue nhan tao', 'cong nghe', 'cong nghe so', 'lap trinh'],
  },
  {
    regex: /\b(?:CNTT|cntt|dev|coder|developer|backend|frontend|fullstack|devops|tester|qa|cyber\s*security|iot|blockchain|docker|kubernetes|linux|git|golang|rust|typescript|kotlin|swift|flutter|c\+\+|c#)\b/i,
    genres: ['Công nghệ'],
    primaryTags: ['lap trinh', 'cong nghe so'],
    expands: ['cong nghe', 'cong nghe so', 'lap trinh', 'tin hoc', 'phan mem'],
  },
  {
    regex: /\b(?:CEO|CFO|CMO|COO|HR|KPI|OKR|B2B|B2C|SME|IPO|GDP|FDI|SEO)\b/,
    genres: ['Kinh tế'],
    primaryTags: ['quan tri', 'kinh doanh'],
    expands: ['kinh doanh', 'kinh te', 'quan tri', 'marketing', 'tai chinh', 'doanh nhan'],
  },
  {
    regex: /\b(?:ADHD|OCD|PTSD|MBTI|EQ)\b|\b(?:overthinking|burnout|gaslighting|healing|introvert|extrovert)\b/i,
    genres: ['Tâm lý', 'Kỹ năng sống'],
    primaryTags: ['tam ly hoc', 'chua lanh'],
    expands: ['tam ly', 'tam ly hoc', 'chua lanh', 'cam xuc', 'tu duy song'],
  },
];
// Bộ quy tắc thể loại bám sát 10 danh mục & toàn bộ tags thực tế trong kho sách
const CATALOG_GENRE_RULES = [
  {
    genre: 'Tâm lý',
    phrases: [
      'tam ly', 'tam ly hoc', 'chua lanh', 'cam xuc', 'lo au', 'tram cam',
      'ap luc', 'stress', 'thau hieu', 'hanh phuc', 'tu chua lanh', 'ton thuong',
      'an yen', 'binh an', 'chanh niem', 'noi tam', 'tam hon', 'co don', 'buon',
      'triet hoc', 'triet ly song', 'chiem tinh hoc', 'phong thuy',
    ],
  },
  {
    genre: 'Kỹ năng sống',
    phrases: [
      'ky nang song', 'ky nang mem', 'phat trien ban than', 'tu duy song',
      'thoi quen', 'giao tiep', 'di lam', 'cong so', 'quan ly thoi gian',
      'tu duy', 'thanh cong', 'nghe nghiep', 'huong nghiep', 'ky luat', 'dong luc',
      'truong thanh', 'tuoi tre', 'moi lon', 'tuoi moi lon', 'tuoi day thi', 'tuoi teen',
      'dam phan', 'thuyet phuc', 'tri hoan', 'am thuc', 'phong thuy', 'triet ly song',
    ],
  },
  {
    genre: 'Kinh tế',
    phrases: [
      'kinh te', 'kinh te hoc', 'kinh doanh', 'tai chinh', 'tai chinh ca nhan',
      'dau tu', 'chung khoan', 'khoi nghiep', 'startup', 'quan tri', 'marketing',
      'ban hang', 'tien bac', 'lam giau', 'doanh nhan', 'dam phan',
    ],
  },
  {
    genre: 'Công nghệ',
    phrases: [
      'cong nghe', 'cong nghe so', 'lap trinh', 'tin hoc', 'tin hoc ung dung',
      'tri tue nhan tao', 'phan mem', 'khoa hoc du lieu', 'mang may tinh',
      'an ninh mang', 'mang bao mat', 'bao mat', 'machine learning', 'deep learning',
      'python', 'javascript', 'java', 'nodejs', 'react', 'sql', 'excel',
    ],
  },
  {
    genre: 'Khoa học',
    phrases: [
      'khoa hoc', 'vat ly', 'vu tru', 'vat ly vu tru', 'sinh hoc', 'y sinh hoc',
      'hoa hoc', 'toan hoc', 'thien van', 'tien hoa', 'kham pha', 'tu nhien',
      'nao bo', 'luong tu', 'y hoc', 'suc khoe', 'chiem tinh hoc',
    ],
  },
  {
    genre: 'Lịch sử',
    phrases: [
      'lich su', 'lich su viet nam', 'lich su the gioi', 'chien tranh',
      'co dai', 'trieu dai', 'van hoa', 'khao cuu', 'van hoa khao cuu',
      'dia ly', 'tieu su', 'nhan vat', 'danh nhan',
    ],
  },
  {
    genre: 'Văn học',
    phrases: [
      'van hoc', 'tieu thuyet', 'trinh tham', 'lang man', 'ngon tinh', 'dam my',
      'truyen ngan', 'truyen dai', 'van xuoi', 'kinh dien', 'tho ca', 'tan van',
      'hoi ky', 'gia tuong', 'ky ao', 'tinh yeu', 'chuyen the', 'hoc duong',
    ],
  },
  {
    genre: 'Thiếu nhi',
    phrases: [
      'thieu nhi', 'tre em', 'giao duc tre', 'truyen thieu nhi', 'khoa hoc thieu nhi',
      'co tich', 'truyen co tich', 'truyen ehon', 'ehon', 'to mau', 'tranh minh hoa',
      'cho be', 'mau giao', 'tuoi tho', 'hoc duong', 'nuoi day con', 'hoc sinh', 'gia dinh',
    ],
  },
  {
    genre: 'Truyện tranh',
    phrases: [
      'truyen tranh', 'manga', 'manga nhat ban', 'comic', 'conan', 'doraemon', 'anime',
      'truyen giai tri', 'hai huoc', 'light novel', 'the thao', 'tranh minh hoa', 'chuyen the',
    ],
  },
  {
    genre: 'Ngoại ngữ',
    phrases: [
      'ngoai ngu', 'hoc ngoai ngu', 'tieng anh', 'tieng nhat', 'tieng han',
      'tieng trung', 'hoa ngu', 'ielts', 'toeic', 'hsk', 'jlpt', 'topik',
      'ngu phap', 'tu vung', 'kanji', 'chu han',
    ],
  },
];

// Mở rộng khái niệm/đồng nghĩa tiếng Việt bao phủ toàn bộ chủ đề & tags thực tế trong kho sách
const CONCEPT_EXPANSIONS = [
  {
    triggers: [
      'dam my', 'bl', 'boy love', 'boys love', 'tinh yeu dong gioi', 'dong tinh',
      'nam nam', '2 nguoi dan ong', 'hai nguoi dan ong', '2 chang trai', 'hai chang trai',
      '2 anh chang', 'hai anh chang', '2 nam', 'hai nam', 'lgbt', 'dan ong yeu nhau',
      'trai yeu trai', 'nam yeu nam',
    ],
    primaryTags: ['dam my'],
    expands: ['dam my', 'lang man', 'tinh yeu', 'tieu thuyet', 'van hoc'],
    genres: ['Văn học', 'Truyện tranh'],
  },
  {
    triggers: ['ngon tinh', 'tinh cam', 'tinh yeu', 'lang man', 'chuyen tinh', 'yeu duong', 'thanh xuan'],
    primaryTags: ['lang man', 'ngon tinh'],
    expands: ['lang man', 'ngon tinh', 'tieu thuyet', 'hoc duong', 'van hoc'],
    genres: ['Văn học'],
  },
  {
    triggers: ['pha an', 'suy luan', 'toi pham', 'trinh tham', 'tham tu', 'dieu tra', 'vu an', 'an mang', 'hinh su', 'bi an'],
    primaryTags: ['trinh tham'],
    expands: ['trinh tham', 'tham tu', 'vu an', 'pha an', 'suy luan', 'dieu tra', 'hinh su', 'bi an'],
    genres: ['Văn học', 'Truyện tranh'],
  },
  {
    triggers: [
      'gia tuong', 'ky ao', 'fantasy', 'phep thuat', 'phu thuy', 'xuyen khong', 'xuyen sach',
      'xuyen nhanh', 'he thong', 'trong sinh', 'trung sinh', 'di gioi', 'isekai', 'light novel',
      'vien tuong', 'hau tan the', 'cyberpunk', 'dystopia', 'tien hiep', 'kiem hiep', 'co trang',
    ],
    primaryTags: ['gia tuong'],
    expands: ['gia tuong', 'light novel', 'chuyen the', 'manga nhat ban'],
    genres: ['Văn học', 'Truyện tranh'],
  },
  {
    triggers: ['hai huoc', 'vui nhon', 'giai tri', 'truyen cuoi', 'doi thuong', 'wibu', 'otaku', 'shonen', 'shounen', 'seinen', 'romcom'],
    primaryTags: ['hai huoc', 'truyen giai tri'],
    expands: ['hai huoc', 'truyen giai tri', 'truyen tranh', 'manga nhat ban', 'hoc duong'],
    genres: ['Truyện tranh', 'Thiếu nhi', 'Văn học'],
  },
  {
    triggers: ['the thao', 'bong da', 'bong ro', 'bong chuyen', 'chay bo', 'vo thuat', 'dau vo'],
    primaryTags: ['the thao'],
    expands: ['the thao', 'truyen tranh', 'manga nhat ban', 'hoc duong'],
    genres: ['Truyện tranh'],
  },
  {
    triggers: ['am thuc', 'nau an', 'mon an', 'dau bep', 'do an', 'an uong', 'tra dao', 'ca phe', 'banh ngot', 'pha che'],
    primaryTags: ['am thuc'],
    expands: ['am thuc', 'ky nang song', 'van hoa khao cuu'],
    genres: ['Kỹ năng sống', 'Truyện tranh', 'Văn học'],
  },
  {
    triggers: [
      'moi lon', 'tuoi moi lon', 'tuoi teen', 'vi thanh nien', 'tuoi day thi', 'thanh thieu nien',
      'tuoi tre', 'truong thanh', 'tuoi 20', 'gen z', 'mat phuong huong', 'khung hoang tuoi tre',
    ],
    primaryTags: ['phat trien ban than', 'hoc duong'],
    expands: ['tuoi tre', 'truong thanh', 'hoc duong', 'thieu nien', 'ky nang song', 'tam ly', 'phat trien ban than', 'tu duy song'],
    genres: ['Kỹ năng sống', 'Tâm lý', 'Thiếu nhi', 'Văn học'],
  },
  {
    triggers: [
      'di lam', 'moi di lam', 'ra truong', 'cong so', 'van phong', 'dan van phong', 'su nghiep',
      'dam phan', 'thuyet phuc', 'giao tiep', 'tri hoan', 'chua benh luoi', 'luoi bieng',
      'mat tap trung', 'deep work', 'thoi quen', 'dong luc', 'ky luat', 'freelancer', 'lanh dao',
    ],
    primaryTags: ['ky nang mem', 'phat trien ban than'],
    expands: ['nghe nghiep', 'cong viec', 'ky nang mem', 'ky nang song', 'phat trien ban than', 'dam phan', 'tu duy song'],
    genres: ['Kỹ năng sống', 'Tâm lý', 'Kinh tế'],
  },
  {
    triggers: [
      'chua lanh', 'ap luc', 'stress', 'met moi', 'burnout', 'kiet suc', 'co don', 'lo au',
      'tram cam', 'ton thuong', 'buon ba', 'khung hoang', 'an yen', 'binh an', 'chanh niem',
      'nguoi huong noi', 'huong noi', 'suy nghi qua nhieu', 'mat ngu', 'that tinh', 'chia tay',
    ],
    primaryTags: ['chua lanh', 'tam ly hoc'],
    expands: ['chua lanh', 'tam ly', 'tam ly hoc', 'cam xuc', 'an yen', 'hanh phuc', 'tu duy song', 'noi tam'],
    genres: ['Tâm lý', 'Kỹ năng sống'],
  },
  {
    triggers: ['triet hoc', 'triet ly', 'triet ly song', 'khac ky', 'stoic', 'nhan sinh', 'y nghia cuoc song', 'hien sinh'],
    primaryTags: ['triet hoc', 'triet ly song'],
    expands: ['triet hoc', 'triet ly song', 'tu duy song', 'tam ly hoc'],
    genres: ['Tâm lý', 'Kỹ năng sống', 'Khoa học', 'Lịch sử'],
  },
  {
    triggers: ['phong thuy', 'chiem tinh', 'chiem tinh hoc', 'cung hoang dao', 'tarot', 'tu vi', 'than so hoc', 'tam linh', 'kinh dich'],
    primaryTags: ['phong thuy', 'chiem tinh hoc'],
    expands: ['phong thuy', 'chiem tinh hoc', 'van hoa khao cuu'],
    genres: ['Kỹ năng sống', 'Tâm lý', 'Khoa học'],
  },
  {
    triggers: [
      'lam giau', 'quan ly tien', 'quan ly chi tieu', 'tiet kiem tien', 'tu do tai chinh',
      'tai chinh ca nhan', 'dau tu', 'chung khoan', 'co phieu', 'trai phieu', 'bat dong san',
      'crypto', 'tien dien tu', 'khoi nghiep', 'startup', 'doanh nhan', 'marketing', 'thuong hieu',
      'ban hang', 'ban hang online', 'thuong mai dien tu', 'mo quan', 'mo tiem', 'mo cua hang',
      'buon ban', 'quan tri', 'nhan su', 'ke toan',
      'vi mo', 'vi mo kinh te', 'lam phat', 'chuoi cung ung', 'logistics',
    ],
    primaryTags: ['tai chinh', 'kinh doanh'],
    expands: ['tai chinh', 'tai chinh ca nhan', 'kinh doanh', 'kinh te', 'kinh te hoc', 'quan tri', 'marketing', 'khoi nghiep', 'doanh nhan'],
    genres: ['Kinh tế'],
  },
  {
    triggers: [
      'day con', 'nuoi day con', 'cha me', 'lam cha me', 'tre em', 'cho be', 'ehon', 'truyen ehon',
      'co tich', 'to mau', 'mau giao', 'gia dinh', 'montessori', 'an dam', 'mang thai', 'ba bau',
      'ke chuyen cho be', 'doc truoc khi ngu',
    ],
    primaryTags: ['thieu nhi', 'giao duc tre'],
    expands: ['giao duc tre', 'thieu nhi', 'truyen thieu nhi', 'nuoi day con', 'truyen ehon', 'truyen co tich', 'to mau', 'khoa hoc thieu nhi', 'gia dinh'],
    genres: ['Thiếu nhi', 'Kỹ năng sống'],
  },
  {
    triggers: [
      'hoc code', 'lap trinh', 'tri tue nhan tao', 'may hoc', 'machine learning', 'deep learning',
      'phan mem', 'ky su phan mem', 'khoa hoc may tinh', 'he thong thong tin', 'mang may tinh',
      'tin hoc', 'excel', 'word', 'powerpoint', 'office', 'bao mat', 'an ninh mang', 'mang bao mat',
      'khoa hoc du lieu', 'phan tich du lieu', 'co so du lieu', 'thuat toan', 'cau truc du lieu',
    ],
    primaryTags: ['lap trinh', 'cong nghe so'],
    expands: ['cong nghe', 'cong nghe so', 'tin hoc', 'tin hoc ung dung', 'lap trinh', 'tri tue nhan tao', 'mang bao mat'],
    genres: ['Công nghệ'],
  },
  {
    triggers: [
      'vu tru', 'thien van', 'vat ly', 'luong tu', 'thuyet tuong doi', 'ho den', 'lo den',
      'hanh tinh', 'sinh hoc', 'di truyen', 'gen', 'y sinh', 'y hoc', 'y khoa', 'bac si',
      'suc khoe', 'dinh duong', 'mien dich', 'nao bo', 'than kinh', 'tien hoa', 'kham pha', 'khi hau',
    ],
    primaryTags: ['khoa hoc', 'kham pha'],
    expands: ['khoa hoc', 'kham pha', 'vat ly vu tru', 'y sinh hoc'],
    genres: ['Khoa học'],
  },
  {
    triggers: [
      'lich su viet nam', 'su viet', 'trieu dai', 'chien tranh', 'khang chien', 'lich su the gioi',
      'the chien', 'co dai', 'van minh', 'van hoa', 'khao cuu', 'khao co', 'phong tuc',
      'tieu su', 'danh nhan', 'nhan vat lich su', 'dia chinh tri', 'ngoai giao', 'quan su',
    ],
    primaryTags: ['lich su', 'van hoa khao cuu'],
    expands: ['lich su', 'lich su viet nam', 'lich su the gioi', 'van hoa khao cuu', 'tieu su nhan vat'],
    genres: ['Lịch sử'],
  },
  {
    triggers: ['tieng anh', 'ielts', 'toeic', 'anh van'],
    primaryTags: ['tieng anh'],
    expands: ['tieng anh', 'ngoai ngu', 'hoc ngoai ngu'],
    genres: ['Ngoại ngữ'],
  },
  {
    triggers: ['tieng trung', 'hoa ngu', 'hsk', 'chu han', 'tieng hoa'],
    primaryTags: ['tieng trung'],
    expands: ['tieng trung', 'ngoai ngu', 'hoc ngoai ngu'],
    genres: ['Ngoại ngữ'],
  },
  {
    triggers: ['tieng nhat', 'jlpt', 'kanji', 'nhat ngu'],
    primaryTags: ['tieng nhat'],
    expands: ['tieng nhat', 'ngoai ngu', 'hoc ngoai ngu'],
    genres: ['Ngoại ngữ'],
  },
  {
    triggers: ['tieng han', 'topik', 'han ngu'],
    primaryTags: ['tieng han'],
    expands: ['tieng han', 'ngoai ngu', 'hoc ngoai ngu'],
    genres: ['Ngoại ngữ'],
  },
  {
    triggers: ['ngu phap', 'tu vung', 'hoc ngoai ngu', 'ngoai ngu'],
    primaryTags: ['hoc ngoai ngu'],
    expands: ['ngoai ngu', 'hoc ngoai ngu'],
    genres: ['Ngoại ngữ'],
  },
  {
    triggers: ['tan van', 'truyen ngan', 'van xuoi', 'truyen dai', 'tho ca', 'tap tho', 'kinh dien', 'van hoc kinh dien'],
    primaryTags: ['van hoc'],
    expands: ['van hoc', 'tieu thuyet', 'truyen ngan', 'truyen dai', 'tan van', 'van xuoi', 'tho ca', 'kinh dien'],
    genres: ['Văn học'],
  },
];

function containsPhrase(paddedNormalizedQuery, phrase) {
  return paddedNormalizedQuery.includes(` ${phrase} `);
}

function tokenizeWithBigrams(rawText) {
  // Loại bỏ từ tiếng Việt "ít"/"ịt" có dấu trước khi bỏ dấu để tránh khớp nhầm với từ viết tắt "IT" (Công nghệ thông tin)
  const preCleaned = String(rawText || '').replace(/(?:^|\s)[íìỉĩị]t(?=\s|$|[.,!?;:])/gi, ' ');
  const normalized = normalizeForMatch(preCleaned);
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
  const rawStr = String(rawQuery || '').trim();
  const normalized = normalizeForMatch(rawStr);
  const padded = ` ${normalized} `;
  const genres = [];
  const phrases = [];
  const expandedPhrases = [];
  const primaryTags = [];

  for (const rawRule of RAW_ACCURATE_RULES) {
    if (rawRule.regex.test(rawStr)) {
      for (const g of rawRule.genres) {
        if (!genres.includes(g)) genres.push(g);
      }
      for (const pt of rawRule.primaryTags || []) {
        if (!primaryTags.includes(pt)) primaryTags.push(pt);
        if (!phrases.includes(pt)) phrases.push(pt);
      }
      for (const e of rawRule.expands || []) {
        if (!expandedPhrases.includes(e)) expandedPhrases.push(e);
      }
    }
  }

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
      if (Array.isArray(exp.primaryTags)) {
        for (const pt of exp.primaryTags) {
          if (!primaryTags.includes(pt)) primaryTags.push(pt);
          if (!phrases.includes(pt)) phrases.push(pt);
        }
      }
      for (const e of exp.expands) {
        if (!expandedPhrases.includes(e)) expandedPhrases.push(e);
      }
    }
  }

  phrases.sort((a, b) => b.split(' ').length - a.split(' ').length || b.length - a.length);
  return { genres, phrases, expandedPhrases, primaryTags };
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

function searchBM25F(
  index,
  { query, expandedPhrases = [], primaryTags = [], inferredGenres = [], productType = '', topK = 25 },
) {
  if (!index || index.docs.length === 0) return [];

  const queryTerms = tokenizeWithBigrams(query);
  const weightedTerms = new Map();

  for (const t of queryTerms) {
    const isBigram = t.includes('_');
    const baseWeight = isBigram ? 2.2 : 1.0;
    weightedTerms.set(t, Math.max(weightedTerms.get(t) || 0, baseWeight));
  }

  for (const tag of primaryTags) {
    for (const t of tokenizeWithBigrams(tag)) {
      const isBigram = t.includes('_');
      const tagWeight = isBigram ? 2.6 : 1.5;
      weightedTerms.set(t, Math.max(weightedTerms.get(t) || 0, tagWeight));
    }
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
      if (primaryTags.length > 0 && doc.normTags) {
        const paddedTags = ` ${doc.normTags} `;
        const matchedPrimaryTagCount = primaryTags.filter((pt) => containsPhrase(paddedTags, pt)).length;
        if (matchedPrimaryTagCount > 0) {
          score *= 1 + Math.min(0.9, matchedPrimaryTagCount * 0.55);
        }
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

// Cache kết quả phân tích ý định bằng LLM cho các câu truy vấn ngách (tối đa 200 câu)
const llmIntentCache = new Map();
const KNOWN_CATALOG_TAGS = new Set([
  'ky nang song', 'truyen tranh', 'tam ly hoc', 'lang man', 'van hoc', 'kinh te',
  'kinh doanh', 'ky nang mem', 'cong nghe', 'cong nghe so', 'khoa hoc', 'kham pha',
  'lich su', 'thieu nhi', 'giao duc tre', 'ngoai ngu', 'hoc ngoai ngu', 'hoc duong',
  'tam ly', 'chua lanh', 'tu duy song', 'tieu thuyet', 'trinh tham', 'truyen giai tri',
  'truyen thieu nhi', 'lich su viet nam', 'hai huoc', 'quan tri', 'phat trien ban thân',
  'phat trien ban than', 'tin hoc', 'tieng trung', 'tieng anh', 'lap trinh',
  'lich su the gioi', 'tai chinh', 'tri tue nhan tao', 'gia dinh', 'tin hoc ung dung',
  'van hoa khao cuu', 'vat ly vu tru', 'tranh minh hoa', 'marketing', 'khoa hoc thieu nhi',
  'triet hoc', 'manga nhat ban', 'chuyen the', 'tieu su nhan vat', 'the thao',
  'khoi nghiep', 'dam my', 'gia tuong', 'truyen ngan', 'van xuoi', 'y sinh hoc',
  'giao duc', 'truyen dai', 'kinh te hoc', 'am thuc', 'tan van', 'phong thuy',
  'to mau', 'doanh nhan', 'dam phan', 'nuoi day con', 'tai chinh ca nhan',
  'mang bao mat', 'chiem tinh hoc', 'light novel', 'tieng nhat', 'ngon tinh',
  'triet ly song', 'truyen ehon', 'kinh dien', 'truyen co tich', 'tho ca', 'tieng han',
]);

/**
 * Tìm kiếm lai (Hybrid Search) bằng RRF:
 * 1. Hiểu truy vấn (local catalog intent + tự động gọi LLM cho câu ngách chưa khớp quy tắc)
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

  // 1. Trích xuất ý định nội bộ từ danh mục thể loại/tags + tự động dùng LLM khi câu truy vấn ngách chưa bắt được thể loại
  const localIntent = extractLocalIntent(cleanQuery);
  resultInterpretation.genres = [...localIntent.genres];
  resultInterpretation.keywords = [...localIntent.phrases];

  const wordCount = cleanQuery.split(/\s+/).filter(Boolean).length;
  const shouldAutoRunLlmIntent =
    !env.isTest &&
    env.ai.provider !== 'none' &&
    process.env.AI_INTENT_STEP !== 'false' &&
    localIntent.genres.length === 0 &&
    wordCount >= 3;

  if ((env.ai.intentStep || shouldAutoRunLlmIntent) && llmClient && typeof llmClient.generateJson === 'function') {
    try {
      const cacheKey = cleanQuery.toLowerCase();
      let intent = llmIntentCache.get(cacheKey);
      if (!intent) {
        const intentPrompt = `Câu tìm kiếm sách của người dùng: "${cleanQuery}".
Hãy chọn tối đa 2 thể loại phù hợp nhất từ danh sách cố định sau: ["Công nghệ", "Khoa học", "Kinh tế", "Kỹ năng sống", "Lịch sử", "Ngoại ngữ", "Tâm lý", "Thiếu nhi", "Truyện tranh", "Văn học"].
Đồng thời trích xuất 1 đến 4 từ khóa chủ đề tiếng Việt ngắn gọn (ví dụ: "lập trình", "chữa lành", "tài chính", "đam mỹ", "trinh thám", "ẩm thực", "nuôi dạy con"...).`;
        intent = await llmClient.generateJson({
          system:
            'Bạn là bộ phân tích ý định tìm kiếm sách của BookWeb. Chỉ trả về JSON hợp lệ dạng { "genres": string[], "keywords": string[] }.',
          messages: [{ role: 'user', content: intentPrompt }],
          maxTokens: 200,
        });
        if (intent && (Array.isArray(intent.genres) || Array.isArray(intent.keywords))) {
          if (llmIntentCache.size >= 200) {
            llmIntentCache.delete(llmIntentCache.keys().next().value);
          }
          llmIntentCache.set(cacheKey, intent);
        }
      }

      if (intent && Array.isArray(intent.genres)) {
        const validIntentGenres = intent.genres.filter((g) => typeof g === 'string' && VALID_GENRES.has(g.trim()));
        resultInterpretation.genres = Array.from(
          new Set([...resultInterpretation.genres, ...validIntentGenres.map((g) => g.trim())]),
        );
      }
      if (intent && Array.isArray(intent.keywords)) {
        const cleanKeywords = intent.keywords
          .filter((k) => typeof k === 'string' && k.trim().length >= 2)
          .map((k) => normalizeForMatch(k))
          .filter(Boolean)
          .slice(0, 6);
        resultInterpretation.keywords = Array.from(new Set([...resultInterpretation.keywords, ...cleanKeywords]));
        for (const kw of cleanKeywords) {
          if (KNOWN_CATALOG_TAGS.has(kw) && !localIntent.primaryTags.includes(kw)) {
            localIntent.primaryTags.push(kw);
          }
          if (!localIntent.expandedPhrases.includes(kw)) {
            localIntent.expandedPhrases.push(kw);
          }
        }
      }
    } catch (_err) {
      // Lỗi hiểu truy vấn thì bỏ qua, không làm gián đoạn tìm kiếm
    }
  }

  // 2-4. Chạy song song 3 nguồn truy xuất để giảm độ trễ (đặc biệt khi gọi embedding qua Ollama/Gemini)
  const keywordTask = (async () => {
    try {
      const kwRes = await SearchService.search({
        q: cleanQuery,
        productType,
        page: 1,
        limit: 25,
      });
      let results = kwRes.data || [];

      if (results.length === 0) {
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
            results = phraseRes.data || [];
          }
        }
      }
      return results;
    } catch (err) {
      console.warn('[SmartSearch] Lỗi tìm kiếm từ khóa:', err.message);
      return [];
    }
  })();

  const bm25Task = (async () => {
    try {
      const lexicalIndex = await getLexicalIndex();
      if (!lexicalIndex) return [];
      return searchBM25F(lexicalIndex, {
        query: cleanQuery,
        expandedPhrases: [...resultInterpretation.keywords, ...localIntent.expandedPhrases],
        primaryTags: localIntent.primaryTags,
        inferredGenres: resultInterpretation.genres,
        productType,
        topK: 25,
      });
    } catch (err) {
      console.warn('[SmartSearch] Lỗi tìm kiếm BM25F:', err.message);
      return [];
    }
  })();

  const semanticTask = (async () => {
    // Bỏ qua gọi embedding nếu AI tắt hoặc chưa có vector sách nào (tránh chờ timeout vô ích)
    if (
      env.ai.provider === 'none' ||
      !llmClient ||
      typeof llmClient.embedText !== 'function' ||
      !embeddingService.vectorIndex ||
      embeddingService.vectorIndex.size === 0
    ) {
      return [];
    }
    try {
      const queryVec = await llmClient.embedText(cleanQuery);
      if (!queryVec || queryVec.length === 0) return [];

      const rawMatches = embeddingService.findSimilarVectors(queryVec, 25);
      if (rawMatches.length === 0) return [];

      const topScore = rawMatches[0].score;
      const cutoff = Math.max(MIN_SIMILARITY_THRESHOLD, topScore - SEMANTIC_RELATIVE_MARGIN);
      return rawMatches.filter((m) => m.score >= cutoff);
    } catch (err) {
      console.warn('[SmartSearch] Lỗi embedding truy vấn:', err.message);
      return [];
    }
  })();

  const [keywordResults, bm25Results, semanticMatches] = await Promise.all([keywordTask, bm25Task, semanticTask]);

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

  // Áp dụng hệ số thể loại ưu tiên kết quả đúng ngữ cảnh (và hạ điểm mạnh thể loại lệch như sách Ngoại ngữ có từ "Hackers" khi tìm sách Công nghệ)
  if (resultInterpretation.genres.length > 0) {
    for (const entry of scoreMap.values()) {
      if (resultInterpretation.genres.includes(entry.book.productType)) {
        entry.rrfScore *= 1.45;
      } else {
        entry.rrfScore *= 0.55;
      }
    }
  }

  // Ưu tiên mạnh các cuốn khớp đúng primaryTags của khái niệm truy vấn (sau khi gộp RRF với vector embedding)
  if (localIntent.primaryTags.length > 0) {
    let hasAnyPrimaryTagMatch = false;
    const tagMatchCounts = new Map();

    for (const [bookId, entry] of scoreMap.entries()) {
      const tagsArr = Array.isArray(entry.book.tags) ? entry.book.tags : [];
      const paddedTags = ` ${normalizeForMatch(tagsArr.join(' '))} `;
      const matchedCount = localIntent.primaryTags.filter((pt) => containsPhrase(paddedTags, pt)).length;
      tagMatchCounts.set(bookId, matchedCount);
      if (matchedCount > 0) hasAnyPrimaryTagMatch = true;
    }

    if (hasAnyPrimaryTagMatch) {
      for (const [bookId, entry] of scoreMap.entries()) {
        const matchedCount = tagMatchCounts.get(bookId) || 0;
        if (matchedCount > 0) {
          entry.rrfScore *= 1 + Math.min(1.5, matchedCount * 1.25);
        } else {
          entry.rrfScore *= 0.65;
        }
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
  extractLocalIntent,
};

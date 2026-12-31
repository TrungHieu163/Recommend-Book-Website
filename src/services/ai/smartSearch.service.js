'use strict';

/**
 * smartSearch.service.js — Tìm kiếm lai 3 tầng: Từ khóa DB/Meili + BM25F (Bigram, Fuzzy Typo, Synonym) + Vector Ngữ nghĩa (RRF)
 * Hợp đồng: smartSearch.search({ query, productType, limit })
 */

const { Op } = require('sequelize');
const models = require('../../models');
const SearchService = require('../search');
const embeddingService = require('./embedding.service');
const env = require('../../config/env');
const {
  BROAD_CATEGORY_TAGS,
  toNFC,
  normalizeForSearch,
  extractCoreTitle,
  getEditionDedupeKey,
  normalizeAuthorList,
  findFuzzyMatches,
} = require('../../utils/bookText');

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
  return normalizeForSearch(str);
}

// Chỉ loại bỏ từ hư từ/từ đệm giao tiếp; đưa 'ai' và 'it' thường vào STOP_WORDS để không nhầm đại từ "ai" / số lượng "ít"
// với trí tuệ nhân tạo (đã được bảo toàn riêng thành token 'ai_tech') và công nghệ thông tin ('it_tech')
const STOP_WORDS = new Set([
  'ai', 'it',
  'co', 'khong', 'ma', 'cho', 'toi', 'minh', 'ban', 'oi', 'a', 'nha', 'nhe',
  'tim', 'giup', 'goi', 'y', 've', 'sach', 'cuon', 'quyen', 'nao', 'gi',
  'hay', 'la', 'cua', 'va', 'voi', 'trong', 'mot', 'nhung', 'cac', 'duoc',
  'muon', 'doc', 'xem', 'hoi', 'thu', 'nay', 'kia', 'do', 'day', 'vay', 'the',
  'danh', 'can', 'nen', 'rat', 'nhieu', 'de', 'khi', 'qua', 'cung', 'nhu',
  'sau', 'truoc', 'tu', 'den', 'tap', 'bo', 'combo', 'nhat', 'tot',
]);

// Nhận diện ngữ cảnh công nghệ "AI" và "IT" chính xác TRƯỚC khi hạ chữ thường / bỏ dấu
const AI_UPPER_STRICT_REGEX =
  /\bAI\b|\bA\.I\.?\b|(?:^|\s)(?:học|tự\s+học|làm\s+chủ|công\s+nghệ|ứng\s+dụng|mô\s+hình|tác\s+nhân|kỷ\s+nguyên|thời\s+đại|lộ\s+trình)\s+ai(?=\s|$|[.,!?;:])/;

const AI_KEYWORDS_ANYCASE_REGEX = /\b(?:chatgpt|gpt|llm|genai|copilot|prompt\s*engineering)\b/i;

const IT_UPPER_STRICT_REGEX =
  /\bIT\b|(?:^|\s)(?:sinh\s+viên|ngành|dân|học|làm|chuyên\s+ngành|mảng|công\s+ty|việc\s+làm|kỹ\s+sư|tài\s+liệu|sách)\s+it(?=\s|$|[.,!?;:])/;

function hasAiTechSignal(rawText) {
  const nfc = toNFC(rawText);
  return AI_UPPER_STRICT_REGEX.test(nfc) || AI_KEYWORDS_ANYCASE_REGEX.test(nfc);
}

function hasItTechSignal(rawText) {
  const nfc = toNFC(rawText);
  return IT_UPPER_STRICT_REGEX.test(nfc);
}

// Quy tắc nhận diện từ viết tắt / ngữ cảnh nhạy dấu & hoa-thường TRƯỚC khi bỏ dấu tiếng Việt
const RAW_ACCURATE_RULES = [
  {
    test: (raw) => hasItTechSignal(raw),
    genres: ['Công nghệ'],
    primaryTags: ['lap trinh', 'tin hoc', 'cong nghe so'],
    expands: ['cong nghe', 'cong nghe so', 'lap trinh', 'tin hoc', 'phan mem', 'mang bao mat'],
  },
  {
    test: (raw) => hasAiTechSignal(raw),
    genres: ['Công nghệ'],
    primaryTags: ['tri tue nhan tao', 'cong nghe so'],
    expands: ['tri tue nhan tao', 'cong nghe', 'cong nghe so', 'lap trinh', 'ai_tech'],
  },
  {
    regex:
      /\b(?:CNTT|cntt|dev|coder|developer|backend|frontend|fullstack|devops|tester|qa|cyber\s*security|iot|blockchain|docker|kubernetes|linux|git|golang|rust|typescript|kotlin|swift|flutter|c\+\+|c#|(?<=^|\s)\.net)\b/i,
    genres: ['Công nghệ'],
    primaryTags: ['lap trinh', 'cong nghe so'],
    expands: ['cong nghe', 'cong nghe so', 'lap trinh', 'tin hoc', 'phan mem'],
  },
  {
    regex: /\b(?:CEO|CFO|CMO|COO|HR|KPI|OKR|B2B|B2C|SME|IPO|GDP|FDI|SEO|MBA)\b/,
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
      'triet hoc', 'triet ly song', 'chiem tinh hoc', 'phong thuy', 'tam linh',
      'tien kiep', 'luan hoi', 'nhan qua',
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
      'lanh dao', 'ung xu', 'dac nhan tam',
    ],
  },
  {
    genre: 'Kinh tế',
    phrases: [
      'kinh te', 'kinh te hoc', 'kinh doanh', 'tai chinh', 'tai chinh ca nhan',
      'dau tu', 'chung khoan', 'khoi nghiep', 'startup', 'quan tri', 'marketing',
      'ban hang', 'tien bac', 'tien te', 've tien', 'dong tien', 'lam giau',
      'cha giau cha ngheo', 'day con lam giau', 'doanh nhan', 'dam phan', 'lam phat',
    ],
  },
  {
    genre: 'Công nghệ',
    phrases: [
      'cong nghe', 'cong nghe so', 'lap trinh', 'tin hoc', 'tin hoc ung dung',
      'tri tue nhan tao', 'phan mem', 'khoa hoc du lieu', 'mang may tinh',
      'an ninh mang', 'mang bao mat', 'bao mat', 'machine learning', 'deep learning',
      'hoc may', 'giai thuat', 'thuat toan', 'cau truc du lieu',
      'python', 'javascript', 'java', 'nodejs', 'reactjs', 'vuejs', 'nextjs', 'cpp', 'csharp', 'dotnet', 'sql', 'excel',
    ],
  },
  {
    genre: 'Khoa học',
    phrases: [
      'khoa hoc', 'vat ly', 'vu tru', 'vat ly vu tru', 'sinh hoc', 'y sinh hoc',
      'hoa hoc', 'toan hoc', 'thien van', 'tien hoa', 'kham pha', 'tu nhien',
      'nao bo', 'tri nho', 'than kinh', 'luong tu', 'ho den', 'lo den', 'y hoc', 'suc khoe', 'chiem tinh hoc',
    ],
  },
  {
    genre: 'Lịch sử',
    phrases: [
      'lich su', 'lich su viet nam', 'lich su the gioi', 'lich su loai nguoi', 'sapiens',
      'chien tranh', 'the chien', 'co dai', 'trieu dai', 'van hoa', 'khao cuu', 'van hoa khao cuu',
      'dia ly', 'tieu su', 'nhan vat', 'danh nhan',
    ],
  },
  {
    genre: 'Văn học',
    phrases: [
      'van hoc', 'tieu thuyet', 'trinh tham', 'lang man', 'ngon tinh', 'dam my',
      'truyen ngan', 'truyen dai', 'van xuoi', 'kinh dien', 'tho ca', 'tan van',
      'hoi ky', 'gia tuong', 'ky ao', 'tinh yeu', 'chuyen the', 'hoc duong',
      'khoa hoc vien tuong', 'vien tuong', 'hien thuc',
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
      'truyen tranh', 'manga', 'manga nhat ban', 'comic', 'conan', 'doraemon', 'one piece', 'dragon ball', 'anime',
      'truyen giai tri', 'hai huoc', 'light novel', 'the thao', 'tranh minh hoa', 'chuyen the',
    ],
  },
  {
    genre: 'Ngoại ngữ',
    phrases: [
      'ngoai ngu', 'hoc ngoai ngu', 'tieng anh', 'tieng nhat', 'tieng han',
      'tieng trung', 'hoa ngu', 'ielts', 'toeic', 'hsk', 'yct', 'jlpt', 'topik',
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
    triggers: ['trinh tham nhat ban', 'trinh tham nhat', 'van hoc trinh tham nhat'],
    primaryTags: ['trinh tham'],
    expands: ['trinh tham', 'higashino keigo', 'conan', 'tham tu', 'pha an', 'bi an', 'manga nhat ban'],
    genres: ['Văn học', 'Truyện tranh'],
  },
  {
    triggers: ['pha an', 'suy luan', 'toi pham', 'trinh tham', 'tham tu', 'dieu tra', 'vu an', 'an mang', 'hinh su', 'bi an', 'kinh di'],
    primaryTags: ['trinh tham'],
    expands: ['trinh tham', 'tham tu', 'vu an', 'pha an', 'suy luan', 'dieu tra', 'hinh su', 'bi an'],
    genres: ['Văn học', 'Truyện tranh'],
  },
  {
    triggers: [
      'gia tuong', 'ky ao', 'fantasy', 'phep thuat', 'phu thuy', 'xuyen khong', 'xuyen sach',
      'xuyen nhanh', 'he thong', 'trong sinh', 'trung sinh', 'di gioi', 'isekai', 'light novel',
      'vien tuong', 'khoa hoc vien tuong', 'du hanh thoi gian', 'hau tan the', 'cyberpunk', 'dystopia', 'tien hiep', 'kiem hiep', 'co trang',
    ],
    primaryTags: ['gia tuong'],
    expands: ['gia tuong', 'light novel', 'chuyen the', 'manga nhat ban', 'phieu luu'],
    genres: ['Văn học', 'Truyện tranh', 'Thiếu nhi'],
  },
  {
    triggers: ['hai huoc', 'vui nhon', 'giai tri', 'truyen cuoi', 'doi thuong', 'wibu', 'otaku', 'shonen', 'shounen', 'seinen', 'romcom'],
    primaryTags: ['hai huoc', 'truyen giai tri'],
    expands: ['hai huoc', 'truyen giai tri', 'truyen tranh', 'manga nhat ban', 'hoc duong'],
    genres: ['Truyện tranh', 'Thiếu nhi', 'Văn học'],
  },
  {
    triggers: ['the thao', 'bong da', 'bong ro', 'bong chuyen', 'chay bo', 'vo thuat', 'dau vo', 'co vay', 'co vua'],
    primaryTags: ['the thao'],
    expands: ['the thao', 'truyen tranh', 'manga nhat ban', 'hoc duong'],
    genres: ['Truyện tranh', 'Kỹ năng sống'],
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
      'giao tiep', 'kheo an noi', 'an noi', 'ung xu', 'thu phuc long nguoi',
      'bat bao dong', 'lang nghe', 'tro chuyen',
    ],
    primaryTags: [],
    expands: ['giao tiep', 'an noi', 'ung xu', 'dac nhan tam', 'thuyet phuc', 'ngon tu'],
    genres: ['Kỹ năng sống', 'Kinh tế', 'Tâm lý'],
  },
  {
    triggers: ['dam phan', 'thuyet phuc', 'thuong luong'],
    primaryTags: ['dam phan'],
    expands: ['dam phan', 'thuyet phuc', 'giao tiep', 'kinh doanh'],
    genres: ['Kinh tế', 'Kỹ năng sống'],
  },
  {
    triggers: [
      'tri hoan', 'chua benh luoi', 'luoi bieng', 'mat tap trung', 'tap trung',
      'deep work', 'thoi quen', 'dong luc', 'ky luat', 'quan ly thoi gian', 'hieu suat',
    ],
    primaryTags: ['phat trien ban than'],
    expands: ['thoi quen', 'ky luat', 'tap trung', 'quan ly thoi gian', 'phat trien ban than', 'tu duy song'],
    genres: ['Kỹ năng sống', 'Tâm lý'],
  },
  {
    triggers: [
      'di lam', 'moi di lam', 'ra truong', 'cong so', 'van phong', 'dan van phong',
      'su nghiep', 'freelancer', 'lanh dao', 'doi ngu',
    ],
    primaryTags: ['ky nang mem', 'quan tri'],
    expands: ['nghe nghiep', 'cong viec', 'lanh dao', 'quan tri', 'ky nang mem', 'phat trien ban than'],
    genres: ['Kỹ năng sống', 'Kinh tế', 'Tâm lý'],
  },
  {
    triggers: [
      'chua lanh', 'ap luc', 'stress', 'met moi', 'burnout', 'kiet suc', 'co don', 'lo au',
      'tram cam', 'ton thuong', 'vet thuong tam hon', 'buon ba', 'khung hoang', 'an yen', 'binh an', 'binh yen', 'chanh niem',
      'nguoi huong noi', 'huong noi', 'suy nghi qua nhieu', 'mat ngu', 'that tinh', 'chia tay',
    ],
    primaryTags: ['chua lanh', 'tam ly hoc'],
    expands: ['chua lanh', 'tam ly', 'tam ly hoc', 'cam xuc', 'an yen', 'binh yen', 'hanh phuc', 'tu duy song', 'noi tam'],
    genres: ['Tâm lý', 'Kỹ năng sống'],
  },
  {
    triggers: [
      'triet hoc', 'triet ly', 'triet ly song', 'khac ky', 'stoic', 'nhan sinh', 'y nghia cuoc song', 'hien sinh',
      'tien kiep', 'luan hoi', 'nhan qua', 'phat giao', 'thien dinh',
    ],
    primaryTags: ['triet hoc', 'triet ly song'],
    expands: ['triet hoc', 'triet ly song', 'tu duy song', 'tam ly hoc', 'tam linh', 'chua lanh'],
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
      'lam giau', 'day con lam giau', 'cha giau cha ngheo', 'quan ly tien', 'quan ly chi tieu', 'tiet kiem tien', 'tu do tai chinh',
      'tai chinh ca nhan', 'tam ly hoc ve tien', 'tam ly hanh vi ve tien', 'dau tu', 'chung khoan', 'co phieu', 'trai phieu', 'bat dong san',
      'crypto', 'tien dien tu', 'khoi nghiep', 'khoi nghiep tinh gon', 'startup', 'doanh nhan', 'marketing', 'thuong hieu',
      'ban hang', 'ban hang online', 'thuong mai dien tu', 'mo quan', 'mo tiem', 'mo cua hang',
      'buon ban', 'quan tri', 'nhan su', 'ke toan',
      'vi mo', 'kinh te hoc vi mo', 'vi mo kinh te', 'lam phat', 'tien te', 'chuoi cung ung', 'logistics',
    ],
    primaryTags: ['tai chinh', 'kinh doanh'],
    expands: ['tai chinh', 'tai chinh ca nhan', 'kinh doanh', 'kinh te', 'kinh te hoc', 'quan tri', 'marketing', 'khoi nghiep', 'doanh nhan'],
    genres: ['Kinh tế'],
  },
  {
    triggers: [
      'nuoi day con', 'day con', 'cha me', 'lam cha me', 'tre em', 'cho be', 'ehon', 'truyen ehon',
      'co tich', 'to mau', 'mau giao', 'gia dinh', 'montessori', 'an dam', 'mang thai', 'ba bau',
      'ke chuyen cho be', 'doc truoc khi ngu', 'tam ly tre em',
    ],
    primaryTags: ['nuoi day con', 'giao duc tre'],
    expands: ['nuoi day con', 'giao duc tre', 'thieu nhi', 'truyen thieu nhi', 'truyen ehon', 'truyen co tich', 'to mau', 'khoa hoc thieu nhi', 'gia dinh'],
    genres: ['Thiếu nhi', 'Kỹ năng sống', 'Tâm lý'],
  },
  {
    triggers: ['tin hoc', 'tin hoc van phong', 'excel', 'word', 'powerpoint', 'office', 'google sheets'],
    primaryTags: ['tin hoc ung dung', 'tin hoc'],
    expands: ['tin hoc', 'tin hoc ung dung', 'excel', 'van phong', 'cong nghe'],
    genres: ['Công nghệ'],
  },
  {
    triggers: [
      'hoc code', 'lap trinh', 'phan mem', 'ky su phan mem', 'khoa hoc may tinh',
      'he thong thong tin', 'co so du lieu', 'thuat toan', 'giai thuat', 'cau truc du lieu',
    ],
    primaryTags: ['lap trinh'],
    expands: ['lap trinh', 'cong nghe', 'phan mem', 'thuat toan'],
    genres: ['Công nghệ'],
  },
  {
    triggers: [
      'tri tue nhan tao', 'may hoc', 'hoc may', 'machine learning', 'deep learning',
      'khoa hoc du lieu', 'phan tich du lieu',
    ],
    primaryTags: ['tri tue nhan tao'],
    expands: ['tri tue nhan tao', 'hoc may', 'lap trinh', 'cong nghe'],
    genres: ['Công nghệ'],
  },
  {
    triggers: ['bao mat', 'an ninh mang', 'mang bao mat', 'mang may tinh'],
    primaryTags: ['mang bao mat'],
    expands: ['mang bao mat', 'an ninh mang', 'cong nghe', 'tin hoc'],
    genres: ['Công nghệ'],
  },
  {
    triggers: [
      'vu tru', 'thien van', 'vat ly', 'luong tu', 'thuyet tuong doi', 'ho den', 'lo den',
      'hanh tinh', 'sinh hoc', 'di truyen', 'gen', 'y sinh', 'y hoc', 'y khoa', 'bac si',
      'suc khoe', 'dinh duong', 'mien dich', 'nao bo', 'tri nho', 'than kinh', 'tien hoa', 'kham pha', 'khi hau',
    ],
    primaryTags: ['khoa hoc', 'kham pha'],
    expands: ['khoa hoc', 'kham pha', 'vat ly vu tru', 'y sinh hoc'],
    genres: ['Khoa học'],
  },
  {
    triggers: [
      'lich su viet nam', 'su viet', 'trieu dai', 'chien tranh', 'khang chien', 'lich su the gioi', 'lich su loai nguoi',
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
    expands: ['tieng anh', 'ielts', 'toeic', 'english'],
    genres: ['Ngoại ngữ'],
  },
  {
    triggers: ['tieng trung', 'hoa ngu', 'hsk', 'yct', 'chu han', 'tieng hoa'],
    primaryTags: ['tieng trung'],
    expands: ['tieng trung', 'hsk', 'han ngu', 'chu han', 'hoa ngu'],
    genres: ['Ngoại ngữ'],
  },
  {
    triggers: ['tieng nhat', 'jlpt', 'kanji', 'hiragana', 'katakana', 'nhat ngu'],
    primaryTags: ['tieng nhat'],
    expands: ['tieng nhat', 'nhat ngu', 'hiragana', 'kanji', 'jlpt'],
    genres: ['Ngoại ngữ'],
  },
  {
    triggers: ['tieng han', 'topik', 'han ngu'],
    primaryTags: ['tieng han'],
    expands: ['tieng han', 'topik'],
    genres: ['Ngoại ngữ'],
  },
  {
    triggers: ['ngu phap', 'tu vung', 'hoc ngoai ngu', 'ngoai ngu'],
    primaryTags: ['hoc ngoai ngu'],
    expands: ['ngoai ngu', 'hoc ngoai ngu'],
    genres: ['Ngoại ngữ'],
  },
  {
    triggers: ['tan van', 'truyen ngan', 'van xuoi', 'truyen dai', 'tho ca', 'tap tho', 'kinh dien', 'van hoc kinh dien', 'van hoc viet nam'],
    primaryTags: ['van hoc'],
    expands: ['van hoc', 'tieu thuyet', 'truyen ngan', 'truyen dai', 'tan van', 'van xuoi', 'tho ca', 'kinh dien'],
    genres: ['Văn học'],
  },
  {
    // Mở rộng ngữ cảnh "cho người mới bắt đầu" mà không áp đặt thể loại cứng
    triggers: ['cho nguoi moi', 'nguoi moi bat dau', 'nhap mon', 'vo long', 'tu co ban'],
    primaryTags: [],
    expands: ['nhap mon', 'co ban', 'cho nguoi moi', 'bat dau', 'toan tap', 'cam nang'],
    genres: [],
  },
];

function containsPhrase(paddedNormalizedQuery, phrase) {
  return paddedNormalizedQuery.includes(` ${phrase} `);
}

const EXCLUSIVE_LANGUAGE_TAGS = ['tieng anh', 'tieng trung', 'tieng nhat', 'tieng han'];

function computeLanguageMismatchFactor(paddedTags, primaryTags = []) {
  if (!paddedTags || !Array.isArray(primaryTags) || primaryTags.length === 0) return 1.0;
  const requestedLangs = primaryTags.filter((pt) => EXCLUSIVE_LANGUAGE_TAGS.includes(pt));
  if (requestedLangs.length === 0) return 1.0;

  const matchesRequested = requestedLangs.some((lang) => containsPhrase(paddedTags, lang));
  if (matchesRequested) return 1.45;

  const otherLangs = EXCLUSIVE_LANGUAGE_TAGS.filter((lang) => !requestedLangs.includes(lang));
  const matchesOtherLang = otherLangs.some((lang) => containsPhrase(paddedTags, lang));
  return matchesOtherLang ? 0.18 : 0.28;
}

/**
 * Tách phần phủ định / loại trừ trong câu truy vấn tự nhiên
 * Ví dụ: "sách lịch sử không phải truyện tranh", "tiểu thuyết tình cảm không thích đam mỹ", "sách thiếu nhi trừ tô màu"
 * Bảo toàn tuyệt đối các tên sách có chữ "không" như "Không Gia Đình", "Xuyên Không", "Không Thể Nói"
 */
function parseQueryNegations(rawQuery) {
  const nfc = toNFC(rawQuery).trim();
  const emptyResult = {
    positiveQuery: nfc,
    excludedGenres: [],
    excludedTags: [],
    excludedTitlePhrases: [],
  };
  if (!nfc) return emptyResult;

  const normalized = normalizeForMatch(nfc);
  // Bảo vệ cụm "xuyen khong", "khong gian", "hang khong", "chan khong" trước khi quét phủ định
  const protectedNorm = normalized.replace(/\b(?:xuyen|khong\s+gian|hang|chan|hu)\s+khong\b/g, ' ');

  const negationRegex =
    /(?:^|\s)(?:khong\s+phai(?:\s+la)?(?:\s+sach|\s+the\s+loai)?|khong\s+(?:lay|chon|doc|thich|muon|can|goi\s+y)(?:\s+sach|\s+the\s+loai)?|dung\s+(?:lay|chon|goi\s+y)(?:\s+sach|\s+the\s+loai)?|ngoai\s+tru(?:\s+sach|\s+the\s+loai)?|loai\s+tru(?:\s+sach|\s+the\s+loai)?|tru\s+(?:sach\s+|the\s+loai\s+)?(?=(?:truyen\s+tranh|manga|comic|dam\s+my|ngon\s+tinh|thieu\s+nhi|to\s+mau|kinh\s+te|tam\s+ly|ky\s+nang|lich\s+su|khoa\s+hoc|cong\s+nghe|ngoai\s+ngu|van\s+hoc)))\s*([a-z0-9\s]{2,40})/g;

  const excludedGenres = [];
  const excludedTags = [];
  const excludedTitlePhrases = [];
  const matchedSpans = [];

  let match;
  while ((match = negationRegex.exec(protectedNorm)) !== null) {
    const negClause = match[1].trim();
    if (!negClause) continue;
    const paddedNeg = ` ${negClause} `;
    let recognized = false;

    const genreExclusionMap = [
      {
        genre: 'Truyện tranh',
        terms: ['truyen tranh', 'tranh truyen', 'bang tranh', 'manga', 'comic', 'anime'],
        tags: ['truyen tranh', 'manga nhat ban'],
        titlePhrases: ['truyen tranh', 'tranh truyen', 'bang tranh', 'manga', 'comic'],
      },
      {
        genre: 'Thiếu nhi',
        terms: ['thieu nhi', 'tre em', 'cho be'],
        tags: ['thieu nhi', 'truyen thieu nhi'],
        titlePhrases: ['cho be', 'mau giao'],
      },
      {
        genre: 'Văn học',
        terms: ['van hoc'],
        tags: ['van hoc'],
        titlePhrases: [],
      },
      { genre: 'Kinh tế', terms: ['kinh te', 'kinh doanh'], tags: ['kinh te', 'kinh doanh'], titlePhrases: [] },
      { genre: 'Tâm lý', terms: ['tam ly'], tags: ['tam ly', 'tam ly hoc'], titlePhrases: [] },
      { genre: 'Kỹ năng sống', terms: ['ky nang song', 'self help'], tags: ['ky nang song'], titlePhrases: [] },
      { genre: 'Lịch sử', terms: ['lich su'], tags: ['lich su'], titlePhrases: [] },
      { genre: 'Khoa học', terms: ['khoa hoc'], tags: ['khoa hoc'], titlePhrases: [] },
      { genre: 'Công nghệ', terms: ['cong nghe', 'lap trinh'], tags: ['cong nghe', 'lap trinh'], titlePhrases: [] },
      { genre: 'Ngoại ngữ', terms: ['ngoai ngu'], tags: ['ngoai ngu', 'hoc ngoai ngu'], titlePhrases: [] },
    ];

    for (const item of genreExclusionMap) {
      if (item.terms.some((t) => containsPhrase(paddedNeg, t))) {
        if (!excludedGenres.includes(item.genre)) excludedGenres.push(item.genre);
        for (const tg of item.tags) {
          if (!excludedTags.includes(tg)) excludedTags.push(tg);
        }
        for (const tp of item.titlePhrases || []) {
          if (!excludedTitlePhrases.includes(tp)) excludedTitlePhrases.push(tp);
        }
        recognized = true;
      }
    }

    const specificTagExclusions = [
      'tieu thuyet', 'dam my', 'ngon tinh', 'lang man', 'trinh tham', 'gia tuong', 'to mau', 'truyen ehon',
      'hai huoc', 'light novel', 'chiem tinh hoc', 'phong thuy',
    ];
    for (const tg of specificTagExclusions) {
      if (containsPhrase(paddedNeg, tg) || (tg === 'dam my' && containsPhrase(paddedNeg, 'bl'))) {
        if (!excludedTags.includes(tg)) excludedTags.push(tg);
        if (['to mau', 'truyen ehon', 'light novel'].includes(tg) && !excludedTitlePhrases.includes(tg)) {
          excludedTitlePhrases.push(tg);
        }
        recognized = true;
      }
    }

    if (recognized) {
      matchedSpans.push(match[0].trim());
    }
  }

  if (matchedSpans.length === 0) {
    return emptyResult;
  }

  // Cắt chính xác cụm phủ định (kể cả khi nằm ở giữa câu như "sách không phải tiểu thuyết về triết học khắc kỷ")
  // mà KHÔNG nuốt mất phần chủ đề phía sau giới từ "về / của / cho / dành cho..."
  const NEGATED_TARGET_PATTERN =
    '(?:truyện\\s+tranh|tranh\\s+truyện|bằng\\s+tranh|truyen\\s+tranh|tranh\\s+truyen|bang\\s+tranh|manga\\s+nhật\\s+bản|manga\\s+nhat\\s+ban|manga|comic|anime|thiếu\\s+nhi|thieu\\s+nhi|trẻ\\s+em|tre\\s+em|cho\\s+bé|cho\\s+be|văn\\s+học|van\\s+hoc|tiểu\\s+thuyết|tieu\\s+thuyet|kinh\\s+tế|kinh\\s+te|kinh\\s+doanh|tâm\\s+lý(?:\\s+học)?|tam\\s+ly(?:\\s+hoc)?|kỹ\\s+năng\\s+sống|ky\\s+nang\\s+song|self[\\s-]*help|lịch\\s+sử|lich\\s+su|khoa\\s+học|khoa\\s+hoc|công\\s+nghệ|cong\\s+nghe|lập\\s+trình|lap\\s+trinh|ngoại\\s+ngữ|ngoai\\s+ngu|đam\\s+mỹ|dam\\s+my|boy\\s*love|bl|ngôn\\s+tình|ngon\\s+tinh|lãng\\s+mạn|lang\\s+man|trinh\\s+thám|trinh\\s+tham|giả\\s+tưởng|gia\\s+tuong|tô\\s+màu|to\\s+mau|truyện\\s+ehon|truyen\\s+ehon|ehon|hài\\s+hước|hai\\s+huoc|light\\s+novel|chiêm\\s+tinh(?:\\s+học)?|chiem\\s+tinh(?:\\s+hoc)?|phong\\s+thủy|phong\\s+thuy)';
  const stripNegClauseRegex = new RegExp(
    `(?:,\\s*|\\s+|^)(?:nhưng\\s+|mà\\s+|nhung\\s+|ma\\s+)?(?:không\\s+phải(?:\\s+là)?|khong\\s+phai(?:\\s+la)?|không\\s+(?:lấy|chọn|đọc|thích|muốn|cần|gợi\\s+ý)|khong\\s+(?:lay|chon|doc|thich|muon|can|goi\\s+y)|đừng\\s+(?:lấy|chọn|gợi\\s+ý)|dung\\s+(?:lay|chon|goi\\s+y)|ngoại\\s+trừ|ngoai\\s+tru|loại\\s+trừ|loai\\s+tru|trừ|tru)(?:\\s+sách|\\s+sach|\\s+truyện(?!\\s+tranh|\\s+ehon)|\\s+truyen(?!\\s+tranh|\\s+ehon)|\\s+thể\\s+loại|\\s+the\\s+loai)?\\s+${NEGATED_TARGET_PATTERN}`,
    'gi',
  );

  const positiveRaw = nfc.replace(stripNegClauseRegex, ' ').replace(/\s+/g, ' ').trim();

  return {
    positiveQuery: positiveRaw || nfc,
    excludedGenres,
    excludedTags,
    excludedTitlePhrases,
  };
}

/**
 * Nhận diện ràng buộc năm xuất bản nếu người dùng nêu rõ (vd: "sách công nghệ 2025", "xuất bản năm 2024")
 */
function extractYearConstraint(rawQuery) {
  const norm = normalizeForMatch(rawQuery);
  if (!norm) return null;
  const explicitMatch = norm.match(/\b(?:nam|xuat ban|xb|moi|phat hanh)\s+(20\d{2}|19\d{2})\b/);
  if (explicitMatch) {
    return parseInt(explicitMatch[1], 10);
  }
  // Năm gần đây (2022-2029) đứng cuối câu tìm kiếm chủ đề (không bắt "1984" hay "2001" là tên tiểu thuyết)
  const recentYearMatch = norm.match(/\b(202[2-9])\b/);
  if (recentYearMatch && norm.split(' ').length >= 3) {
    return parseInt(recentYearMatch[1], 10);
  }
  return null;
}

/**
 * Tách token kèm bigram tiếng Việt, bảo toàn token đặc biệt (ai_tech, it_tech, cpp, csharp, tap_1, hsk_4...)
 */
function tokenizeWithBigrams(rawText) {
  const nfc = toNFC(rawText);
  if (!nfc) return [];

  const injectedTokens = [];
  if (hasAiTechSignal(nfc)) injectedTokens.push('ai_tech');
  if (hasItTechSignal(nfc)) injectedTokens.push('it_tech');

  // Loại bỏ từ tiếng Việt "ít"/"ịt" có dấu trước khi bỏ dấu
  const preCleaned = nfc.replace(/(?:^|\s)[íìỉĩị]t(?=\s|$|[.,!?;:])/gi, ' ');
  let normalized = normalizeForMatch(preCleaned);
  if (!normalized && injectedTokens.length === 0) return [];

  // Gộp ký hiệu tập/phần/cấp độ đi kèm chữ số để không bị rớt chữ số 1 ký tự ("tap 1" -> "tap_1", "hsk 4" -> "hsk hsk_4")
  normalized = normalized.replace(
    /\b(tap|phan|quyen|season|vol|hsk|yct|jlpt|topik|lop)\s+(\d{1,4}|i{1,3}|iv|vi{0,3}|ix)\b/g,
    (_m, prefix, num) => {
      if (['hsk', 'yct', 'jlpt', 'topik'].includes(prefix)) {
        return `${prefix} ${prefix}_${num}`;
      }
      return `${prefix}_${num}`;
    },
  );

  // Giữ bigram tên riêng + số tập 1 chữ số (vd: "beartown 1" -> "beartown beartown_1")
  const rawWords = normalized.split(' ').filter(Boolean);
  const numberedCompounds = [];
  for (let i = 0; i < rawWords.length - 1; i++) {
    if (rawWords[i].length >= 3 && !STOP_WORDS.has(rawWords[i]) && /^\d$/.test(rawWords[i + 1])) {
      numberedCompounds.push(`${rawWords[i]}_${rawWords[i + 1]}`);
    }
  }

  const words = rawWords.filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
  const terms = [...injectedTokens, ...words, ...numberedCompounds];

  for (let i = 0; i < words.length - 1; i++) {
    if (!words[i].includes('_') && !words[i + 1].includes('_')) {
      terms.push(`${words[i]}_${words[i + 1]}`);
    }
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
  const { positiveQuery, excludedGenres, excludedTags, excludedTitlePhrases } = parseQueryNegations(rawQuery);
  const rawStr = String(positiveQuery || '').trim();
  const normalized = normalizeForMatch(rawStr);
  const padded = ` ${normalized} `;
  const genres = [];
  const phrases = [];
  const expandedPhrases = [];
  const primaryTags = [];

  for (const rawRule of RAW_ACCURATE_RULES) {
    const matched = typeof rawRule.test === 'function' ? rawRule.test(rawStr) : rawRule.regex.test(rawStr);
    if (matched) {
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

  // Xử lý đặc biệt: "dạy con làm giàu" / "cha giàu cha nghèo" là sách Kinh tế - Tài chính, không phải sách Thiếu nhi
  const isRichDadQuery =
    containsPhrase(padded, 'day con lam giau') || containsPhrase(padded, 'cha giau cha ngheo');

  for (const exp of CONCEPT_EXPANSIONS) {
    if (isRichDadQuery && exp.primaryTags.includes('thieu nhi')) {
      continue;
    }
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

  // Loại bỏ các thể loại / tag đã bị người dùng phủ định rõ ràng
  const finalGenres = genres.filter((g) => !excludedGenres.includes(g));
  const finalPrimaryTags = primaryTags.filter((pt) => !excludedTags.includes(pt));

  phrases.sort((a, b) => b.split(' ').length - a.split(' ').length || b.length - a.length);
  return {
    genres: finalGenres,
    phrases,
    expandedPhrases,
    primaryTags: finalPrimaryTags,
    excludedGenres,
    excludedTags,
    excludedTitlePhrases,
    positiveQuery: rawStr,
  };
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
  vocab: new Set(),
  avgFieldLen: { name: 1, tags: 1, type: 1, author: 1, meta: 1, desc: 1 },
};

function invalidateLexicalIndex() {
  lexicalCache.builtAt = 0;
}

/**
 * Xây dựng cấu trúc chỉ mục từ vựng & BM25F từ mảng sách (tách riêng để dễ kiểm thử trên bộ dữ liệu lớn)
 */
function buildLexicalIndexFromBooks(books) {
  if (!Array.isArray(books) || books.length === 0) return null;

  const df = new Map();
  const vocab = new Set();
  const docs = [];
  let sumName = 0;
  let sumTags = 0;
  let sumType = 0;
  let sumAuthor = 0;
  let sumMeta = 0;
  let sumDesc = 0;

  for (const book of books) {
    const nameTerms = tokenizeWithBigrams(book.productName || '');
    const tagsText = Array.isArray(book.tags) ? book.tags.join(' ') : '';
    const tagsTerms = tokenizeWithBigrams(tagsText);
    const typeTerms = tokenizeWithBigrams(book.productType || '');
    const authorTerms = tokenizeWithBigrams(book.author || '');
    const compactIsbn = book.isbn ? String(book.isbn).replace(/[-\s]/g, '') : '';
    const metaRaw = [
      book.productId || '',
      book.publisher || '',
      book.publishYear ? String(book.publishYear) : '',
      book.isbn || '',
      compactIsbn,
    ].join(' ');
    const metaTerms = tokenizeWithBigrams(metaRaw);
    const descTerms = tokenizeWithBigrams(String(book.description || '').slice(0, 1400));

    sumName += nameTerms.length;
    sumTags += tagsTerms.length;
    sumType += typeTerms.length;
    sumAuthor += authorTerms.length;
    sumMeta += metaTerms.length;
    sumDesc += descTerms.length;

    // Đưa các từ đơn từ tên sách, tác giả, tags, thể loại, nhà xuất bản vào từ điển phục vụ sửa lỗi chính tả (fuzzy)
    for (const t of [...nameTerms, ...tagsTerms, ...typeTerms, ...authorTerms, ...metaTerms]) {
      if (!t.includes('_') && t.length >= 4 && !/\d/.test(t)) {
        vocab.add(t);
      }
    }

    const docTerms = new Set([
      ...nameTerms,
      ...tagsTerms,
      ...typeTerms,
      ...authorTerms,
      ...metaTerms,
      ...descTerms,
    ]);
    for (const t of docTerms) {
      df.set(t, (df.get(t) || 0) + 1);
    }

    docs.push({
      book,
      coreTitle: extractCoreTitle(book.productName || '', book.author || ''),
      normName: normalizeForMatch(book.productName || ''),
      normTags: normalizeForMatch(tagsText),
      normType: normalizeForMatch(book.productType || ''),
      normAuthor: normalizeForMatch(book.author || ''),
      normMeta: normalizeForMatch(metaRaw),
      tfName: countTermFreqs(nameTerms),
      tfTags: countTermFreqs(tagsTerms),
      tfType: countTermFreqs(typeTerms),
      tfAuthor: countTermFreqs(authorTerms),
      tfMeta: countTermFreqs(metaTerms),
      tfDesc: countTermFreqs(descTerms),
      lenName: nameTerms.length || 1,
      lenTags: tagsTerms.length || 1,
      lenType: typeTerms.length || 1,
      lenAuthor: authorTerms.length || 1,
      lenMeta: metaTerms.length || 1,
      lenDesc: descTerms.length || 1,
    });
  }

  const N = docs.length;
  const idf = new Map();
  for (const [term, freq] of df.entries()) {
    idf.set(term, Math.log(1 + (N - freq + 0.5) / (freq + 0.5)));
  }

  return {
    builtAt: Date.now(),
    docs,
    idf,
    vocab,
    avgFieldLen: {
      name: sumName / N || 1,
      tags: sumTags / N || 1,
      type: sumType / N || 1,
      author: sumAuthor / N || 1,
      meta: sumMeta / N || 1,
      desc: sumDesc / N || 1,
    },
  };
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

    const built = buildLexicalIndexFromBooks(books);
    if (!built) return null;

    lexicalCache = built;
    return lexicalCache;
  } catch (_err) {
    return null;
  }
}

function searchBM25F(
  index,
  {
    query,
    expandedPhrases = [],
    primaryTags = [],
    inferredGenres = [],
    excludedGenres = [],
    excludedTags = [],
    excludedTitlePhrases = [],
    yearConstraint = null,
    productType = '',
    topK = 25,
  },
) {
  if (!index || index.docs.length === 0) return [];

  const queryTerms = tokenizeWithBigrams(query);
  const weightedTerms = new Map();
  const actualQueryTermSet = new Set();
  const resolvedUnigrams = [];

  // 1. Nạp token gốc của người dùng với trọng số cao nhất (luôn ưu tiên từ khóa thực sự người dùng gõ hơn tag suy luận)
  for (const t of queryTerms) {
    const isBigram = t.includes('_') && !/^(?:ai_tech|it_tech|(?:tap|phan|quyen|season|vol|hsk|yct|jlpt|topik|lop)_.+)$/.test(t);
    if (index.idf.has(t)) {
      const baseWeight = isBigram ? 3.2 : 1.5;
      weightedTerms.set(t, Math.max(weightedTerms.get(t) || 0, baseWeight));
      actualQueryTermSet.add(t);
      if (!isBigram) resolvedUnigrams.push(t);
    } else if (!isBigram && t.length >= 4 && index.vocab && index.vocab.size > 0) {
      const fuzzy = findFuzzyMatches(t, index.vocab, 2);
      for (const fm of fuzzy) {
        const fuzzyWeight = Number((1.15 * fm.similarity).toFixed(3));
        weightedTerms.set(fm.term, Math.max(weightedTerms.get(fm.term) || 0, fuzzyWeight));
        actualQueryTermSet.add(fm.term);
      }
      resolvedUnigrams.push(fuzzy.length > 0 ? fuzzy[0].term : t);
    }
  }

  // Tái tạo bigram sau khi sửa lỗi chính tả (vd: "harry poter" -> "harry" + "potter" -> "harry_potter")
  for (let i = 0; i < resolvedUnigrams.length - 1; i++) {
    const bg = `${resolvedUnigrams[i]}_${resolvedUnigrams[i + 1]}`;
    if (!weightedTerms.has(bg) && index.idf.has(bg)) {
      weightedTerms.set(bg, 2.4);
      actualQueryTermSet.add(bg);
    }
  }

  // 2. Nạp primaryTags đặc trưng (chỉ cộng nhẹ cho tag rộng như "cong nghe so", "ky nang mem" để không đè mất từ khóa cụ thể như "excel", "giao tiep")
  for (const tag of primaryTags) {
    const isBroadTag = BROAD_CATEGORY_TAGS.has(tag);
    for (const t of tokenizeWithBigrams(tag)) {
      const isBigram = t.includes('_');
      const tagWeight = isBroadTag ? (isBigram ? 0.75 : 0.35) : isBigram ? 1.6 : 0.85;
      if (!weightedTerms.has(t)) {
        weightedTerms.set(t, tagWeight);
      }
    }
  }

  for (const phrase of expandedPhrases) {
    for (const t of tokenizeWithBigrams(phrase)) {
      const isBigram = t.includes('_');
      const expWeight = isBigram ? 0.85 : 0.35;
      if (!weightedTerms.has(t)) {
        weightedTerms.set(t, expWeight);
      }
    }
  }

  if (weightedTerms.size === 0) return [];

  const k1 = 1.2;
  const b = 0.75;
  const avg = index.avgFieldLen;
  const targetType = productType ? toNFC(productType).trim() : '';
  const scored = [];

  for (const doc of index.docs) {
    if (targetType && doc.book.productType !== targetType) {
      continue;
    }
    if (!targetType && excludedGenres.length > 0 && excludedGenres.includes(doc.book.productType)) {
      continue;
    }
    if (excludedTags.length > 0 && doc.normTags) {
      const paddedTags = ` ${doc.normTags} `;
      if (excludedTags.some((et) => containsPhrase(paddedTags, et))) {
        continue;
      }
    }
    if (excludedTitlePhrases.length > 0 && doc.normName) {
      const paddedName = ` ${doc.normName} `;
      if (excludedTitlePhrases.some((tp) => containsPhrase(paddedName, tp))) {
        continue;
      }
    }

    let score = 0;
    let matchedActualCount = 0;
    let titleActualHits = 0;

    for (const [term, qWeight] of weightedTerms.entries()) {
      const idfVal = index.idf.get(term);
      if (!idfVal) continue;

      const fName = doc.tfName.get(term) || 0;
      const fTags = doc.tfTags.get(term) || 0;
      const fType = doc.tfType.get(term) || 0;
      const fAuthor = doc.tfAuthor.get(term) || 0;
      const fMeta = doc.tfMeta ? doc.tfMeta.get(term) || 0 : 0;
      const fDesc = doc.tfDesc.get(term) || 0;

      if (fName === 0 && fTags === 0 && fType === 0 && fAuthor === 0 && fMeta === 0 && fDesc === 0) {
        continue;
      }

      // Tính tần suất có trọng số theo trường (BM25F)
      const normTf =
        (fName * 3.8) / (1 - b + b * (doc.lenName / avg.name)) +
        (fTags * 2.8) / (1 - b + b * (doc.lenTags / avg.tags)) +
        (fAuthor * 3.0) / (1 - b + b * (doc.lenAuthor / avg.author)) +
        (fMeta * 2.8) / (1 - b + b * ((doc.lenMeta || 1) / (avg.meta || 1))) +
        (fType * 2.2) / (1 - b + b * (doc.lenType / avg.type)) +
        (fDesc * 1.0) / (1 - b + b * (doc.lenDesc / avg.desc));

      const bm25Term = idfVal * ((normTf * (k1 + 1)) / (normTf + k1));
      score += bm25Term * qWeight;

      if (actualQueryTermSet.has(term)) {
        matchedActualCount++;
        if (fName > 0 || fAuthor > 0) {
          titleActualHits++;
        }
      }
    }

    if (score > 0) {
      const directStrength = computeDirectMatchStrength(doc.book, query, doc.coreTitle);

      // Nếu câu gốc có từ khóa nằm trong từ điển nhưng sách chỉ khớp qua từ đồng nghĩa suy luận (matchedActualCount === 0),
      // giảm nhẹ hệ số để không bao giờ lấn át cuốn sách chứa đúng từ khóa người dùng gõ (vd: "Excel", "Giao tiếp")
      if (actualQueryTermSet.size > 0 && matchedActualCount === 0) {
        score *= 0.55;
      } else {
        if (matchedActualCount >= 2) {
          score *= 1 + Math.min(0.55, (matchedActualCount - 1) * 0.18);
        }
        if (titleActualHits >= 1) {
          score *= 1 + Math.min(0.6, titleActualHits * 0.22);
        }
      }

      if (directStrength >= 0.85) {
        score *= 1.65;
      } else if (inferredGenres.length > 0 && inferredGenres.includes(doc.book.productType)) {
        score *= 1.3;
      }
      if (primaryTags.length > 0 && doc.normTags) {
        const paddedTags = ` ${doc.normTags} `;
        const specificPrimaryTags = primaryTags.filter((pt) => !BROAD_CATEGORY_TAGS.has(pt));
        const matchedSpecificCount = specificPrimaryTags.filter((pt) => containsPhrase(paddedTags, pt)).length;
        if (matchedSpecificCount > 0) {
          score *= 1 + Math.min(0.55, matchedSpecificCount * 0.35);
        }
        score *= computeLanguageMismatchFactor(paddedTags, primaryTags);
      }
      if (yearConstraint && Number(doc.book.publishYear) === yearConstraint) {
        score *= 1.3;
      }
      scored.push({ book: doc.book, score });
    }
  }

  if (scored.length === 0) return [];

  scored.sort((a, b) => b.score - a.score);
  const topScore = scored[0].score;
  const minCut = Math.max(1.2, topScore * 0.18);

  return scored
    .filter((item) => item.score >= minCut)
    .slice(0, topK)
    .map((item) => item.book);
}

/**
 * Đo mức độ khớp trực tiếp của truy vấn với Tên sách cốt lõi / Mã sách / ISBN / Tác giả / NXB
 * Giúp ưu tiên tuyệt đối khi người dùng tìm đích danh sách ("Tâm Lý Học Về Tiền", "Komi Nữ Thần Sợ Giao Tiếp")
 * và bảo vệ sách đó khỏi bị phạt nhầm bởi bộ suy luận thể loại chủ đề.
 */
function stripConversationalQuestionWrappers(normStr) {
  if (!normStr) return '';
  return normStr
    .replace(
      /^(?:cho\s+(?:toi|minh)\s+(?:hoi|tim|xem|xin)|goi\s+y(?:\s+cho\s+(?:toi|minh))?|tim\s+(?:giup|sach|cuon)?|mua(?:\s+sach)?|hoi\s+ve|co\s+sach)\s+/,
      '',
    )
    .replace(/^(?:\d+\s+)?(?:cuon|quyen|bo|sach|tac\s+pham)(?:\s+sach)?\s+(?:cua\s+(?:tac\s+gia\s+)?|do\s+)?/, '')
    .replace(/^(?:cua\s+(?:tac\s+gia\s+)?|tac\s+gia\s+)/, '')
    .replace(
      /\s+(?:noi\s+ve\s+(?:noi\s+dung\s+)?gi|noi\s+dung\s+la\s+gi|la\s+sach\s+gi|thuoc\s+the\s+loai\s+(?:gi|nao)|co\s+trong\s+kho\s+khong|co\s+ban\s+khong|co\s+hay\s+khong|co\s+khong|mua\s+o\s+dau|o\s+dau|gia\s+bao\s+nhieu|cua\s+(?:tac\s+gia\s+)?(?:ai|nao)(?:\s+viet)?|ai\s+viet|viet(?:\s+hay\s+nhat)?|tom\s+tat(?:\s+noi\s+dung)?)$/,
      '',
    )
    .replace(/^(?:sach|cuon|quyen|truyen)\s+/, '')
    .trim();
}

function computeDirectMatchStrength(book, rawQuery, precomputedCoreTitle = '') {
  const normRaw = normalizeForMatch(rawQuery);
  if (!normRaw || normRaw.length < 2) return 0;

  // Bỏ từ mở đầu & hậu tố câu hỏi hội thoại ("Sách ... có không", "... nói về nội dung gì") khi so khớp với coreTitle
  const strippedQuery = stripConversationalQuestionWrappers(normRaw) || normRaw;
  const compactQuery = String(rawQuery || '')
    .replace(/[-_\s.]/g, '')
    .toLowerCase();

  const normCode = normalizeForMatch(book.productId);
  const compactIsbn = String(book.isbn || '')
    .replace(/[-_\s.]/g, '')
    .toLowerCase();
  const coreTitle = precomputedCoreTitle || extractCoreTitle(book.productName || '', book.author || '');
  const normFullName = normalizeForMatch(book.productName || '');
  const normAuthors = normalizeAuthorList(book.author || '');
  const normPublisher = normalizeForMatch(book.publisher || '');

  // 1. Khớp chính xác 100% mã sách, ISBN hoặc tên sách cốt lõi
  if (
    (normCode && (normCode === normRaw || normCode === compactQuery)) ||
    (compactIsbn && compactQuery.length >= 8 && compactIsbn === compactQuery) ||
    (coreTitle && (coreTitle === normRaw || coreTitle === strippedQuery)) ||
    (normFullName && normFullName === normRaw)
  ) {
    return 1.0;
  }

  // 2. Khớp chính xác tên tác giả hoặc khớp đầu tên sách cốt lõi / bao phủ >= 85% từ khóa tên sách
  if (normAuthors.some((a) => a === normRaw || a === strippedQuery)) {
    return 0.9;
  }

  if (coreTitle && strippedQuery.length >= 6 && coreTitle.startsWith(strippedQuery)) {
    return 0.85;
  }

  const queryWords = strippedQuery.split(' ').filter((w) => w.length >= 2);
  if (coreTitle && queryWords.length >= 3) {
    const titleWordSet = new Set(coreTitle.split(' ').filter((w) => w.length >= 2));
    if (titleWordSet.size >= 3) {
      const hitCount = queryWords.filter((w) => titleWordSet.has(w)).length;
      const recallOnTitle = hitCount / titleWordSet.size;
      const precisionOnQuery = hitCount / queryWords.length;
      if (recallOnTitle >= 0.85 && precisionOnQuery >= 0.75) {
        return 0.85;
      }
    }
  }

  // 3. Khớp chuỗi con trong tên sách cốt lõi / tác giả / nhà xuất bản
  if (
    (coreTitle && strippedQuery.length >= 4 && coreTitle.includes(strippedQuery)) ||
    normAuthors.some((a) => strippedQuery.length >= 4 && a.includes(strippedQuery)) ||
    (normPublisher && strippedQuery.length >= 4 && (normPublisher === strippedQuery || normPublisher === normRaw))
  ) {
    return 0.55;
  }

  return 0;
}

// Cache kết quả phân tích ý định bằng LLM cho các câu truy vấn ngách (tối đa 200 câu)
const llmIntentCache = new Map();
const KNOWN_CATALOG_TAGS = new Set([
  'ky nang song', 'truyen tranh', 'tam ly hoc', 'lang man', 'van hoc', 'kinh te',
  'kinh doanh', 'ky nang mem', 'cong nghe', 'cong nghe so', 'khoa hoc', 'kham pha',
  'lich su', 'thieu nhi', 'giao duc tre', 'ngoai ngu', 'hoc ngoai ngu', 'hoc duong',
  'tam ly', 'chua lanh', 'tu duy song', 'tieu thuyet', 'trinh tham', 'truyen giai tri',
  'truyen thieu nhi', 'lich su viet nam', 'hai huoc', 'quan tri', 'phat trien ban than',
  'tin hoc', 'tieng trung', 'tieng anh', 'lap trinh',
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
 * 1. Tách phủ định + trích xuất ý định nội bộ + tự động gọi LLM cho câu truy vấn ngách
 * 2. Lấy danh sách từ khóa từ SearchService (DB/Meilisearch)
 * 3. Lấy danh sách BM25F (bigram tiếng Việt + sửa lỗi chính tả + mở rộng khái niệm)
 * 4. Lấy danh sách ngữ nghĩa từ Vector Index (lọc ngưỡng cosine similarity)
 * 5. Hợp nhất điểm RRF + bảo vệ khớp trực tiếp tên sách/tác giả + lọc loại trừ & chống trùng ấn bản
 */
async function search({
  query,
  productType,
  limit = 12,
  excludedGenres: extraExcludedGenres = [],
  excludedTags: extraExcludedTags = [],
  excludedTitlePhrases: extraExcludedTitlePhrases = [],
} = {}) {
  const cleanQuery = toNFC(query || '').trim();
  const resultInterpretation = {
    genres: [],
    keywords: [],
  };

  if (!cleanQuery) {
    return { data: [], interpretation: resultInterpretation };
  }

  // 1. Trích xuất phủ định, ràng buộc năm và ý định danh mục
  const localIntent = extractLocalIntent(cleanQuery);
  for (const eg of extraExcludedGenres) {
    if (eg && !localIntent.excludedGenres.includes(eg)) localIntent.excludedGenres.push(eg);
  }
  for (const et of extraExcludedTags) {
    if (et && !localIntent.excludedTags.includes(et)) localIntent.excludedTags.push(et);
  }
  for (const tp of extraExcludedTitlePhrases) {
    if (tp && !localIntent.excludedTitlePhrases.includes(tp)) localIntent.excludedTitlePhrases.push(tp);
  }
  localIntent.genres = localIntent.genres.filter((g) => !localIntent.excludedGenres.includes(g));
  localIntent.primaryTags = localIntent.primaryTags.filter((pt) => !localIntent.excludedTags.includes(pt));
  const positiveQuery = localIntent.positiveQuery || cleanQuery;
  const yearConstraint = extractYearConstraint(positiveQuery);

  resultInterpretation.genres = [...localIntent.genres];
  resultInterpretation.keywords = [...localIntent.phrases];

  const wordCount = positiveQuery.split(/\s+/).filter(Boolean).length;
  const shouldAutoRunLlmIntent =
    !env.isTest &&
    env.ai.provider !== 'none' &&
    process.env.AI_INTENT_STEP !== 'false' &&
    localIntent.genres.length === 0 &&
    wordCount >= 3;

  if ((env.ai.intentStep || shouldAutoRunLlmIntent) && llmClient && typeof llmClient.generateJson === 'function') {
    try {
      const cacheKey = positiveQuery.toLowerCase();
      let intent = llmIntentCache.get(cacheKey);
      if (!intent) {
        const intentPrompt = `Câu tìm kiếm sách của người dùng: "${positiveQuery}".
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
        const validIntentGenres = intent.genres
          .map((g) => (typeof g === 'string' ? g.trim() : ''))
          .filter((g) => VALID_GENRES.has(g) && !localIntent.excludedGenres.includes(g));
        resultInterpretation.genres = Array.from(
          new Set([...resultInterpretation.genres, ...validIntentGenres]),
        );
      }
      if (intent && Array.isArray(intent.keywords)) {
        const cleanKeywords = intent.keywords
          .filter((k) => typeof k === 'string' && k.trim().length >= 2)
          .map((k) => normalizeForMatch(k))
          .filter((k) => Boolean(k) && !localIntent.excludedTags.includes(k))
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

  // 2-4. Chạy song song 3 nguồn truy xuất để giảm độ trễ
  const keywordTask = (async () => {
    try {
      const kwRes = await SearchService.search({
        q: positiveQuery,
        productType,
        page: 1,
        limit: 25,
      });
      let results = kwRes.data || [];

      if (results.length === 0) {
        const tokens = extractCleanKeywords(positiveQuery);
        if (tokens.length > 0) {
          const phraseQuery = tokens.join(' ');
          if (phraseQuery !== positiveQuery.toLowerCase()) {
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
        query: positiveQuery,
        expandedPhrases: [...resultInterpretation.keywords, ...localIntent.expandedPhrases],
        primaryTags: localIntent.primaryTags,
        inferredGenres: resultInterpretation.genres,
        excludedGenres: localIntent.excludedGenres,
        excludedTags: localIntent.excludedTags,
        excludedTitlePhrases: localIntent.excludedTitlePhrases,
        yearConstraint,
        productType,
        topK: 28,
      });
    } catch (err) {
      console.warn('[SmartSearch] Lỗi tìm kiếm BM25F:', err.message);
      return [];
    }
  })();

  const semanticTask = (async () => {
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
      const queryVec = await llmClient.embedText(positiveQuery);
      if (!queryVec || queryVec.length === 0) return [];

      const rawMatches = embeddingService.findSimilarVectors(queryVec, 28);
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

  // Lọc loại trừ phủ định dùng chung
  const targetType = productType && productType.trim() ? toNFC(productType).trim() : '';
  const passesExclusions = (book) => {
    if (!book) return false;
    if (targetType && book.productType !== targetType) return false;
    if (!targetType && localIntent.excludedGenres.length > 0 && localIntent.excludedGenres.includes(book.productType)) {
      return false;
    }
    if (localIntent.excludedTags.length > 0 && Array.isArray(book.tags) && book.tags.length > 0) {
      const paddedTags = ` ${normalizeForMatch(book.tags.join(' '))} `;
      if (localIntent.excludedTags.some((et) => containsPhrase(paddedTags, et))) {
        return false;
      }
    }
    if (localIntent.excludedTitlePhrases.length > 0 && book.productName) {
      const paddedName = ` ${normalizeForMatch(book.productName)} `;
      if (localIntent.excludedTitlePhrases.some((tp) => containsPhrase(paddedName, tp))) {
        return false;
      }
    }
    return true;
  };

  // Nếu không có cả BM25F lẫn ngữ nghĩa (ví dụ trong môi trường unit test mock thuần SearchService)
  if (semanticMatches.length === 0 && bm25Results.length === 0) {
    return {
      data: keywordResults.filter(passesExclusions).slice(0, limit),
      interpretation: resultInterpretation,
    };
  }

  // 5. Hợp nhất 3 nguồn bằng Reciprocal Rank Fusion (RRF)
  const scoreMap = new Map(); // bookId -> { rrfScore, book }

  // 5a. Điểm từ danh sách từ khóa trực tiếp (SearchService)
  keywordResults.forEach((book, rank) => {
    if (!passesExclusions(book)) return;
    const bookId = book.id;
    const rrf = 1 / (RRF_K + (rank + 1));
    const entry = scoreMap.get(bookId) || { rrfScore: 0, book };
    entry.rrfScore += rrf;
    scoreMap.set(bookId, entry);
  });

  // 5b. Điểm từ danh sách BM25F (trọng số 1.18 nhờ độ chính xác cao trên tên/tags/cụm tiếng Việt & fuzzy)
  bm25Results.forEach((book, rank) => {
    if (!passesExclusions(book)) return;
    const bookId = book.id;
    const rrf = 1.18 / (RRF_K + (rank + 1));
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
      if (passesExclusions(b)) {
        scoreMap.set(b.id, { rrfScore: 0, book: b });
      }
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

  // 5e. Tính độ khớp trực tiếp Tên sách / Mã / ISBN / Tác giả / NXB và bảo vệ khỏi bị phạt nhầm thể loại
  const directStrengthMap = new Map();
  for (const [bookId, entry] of scoreMap.entries()) {
    const strength = computeDirectMatchStrength(entry.book, positiveQuery);
    directStrengthMap.set(bookId, strength);

    if (strength >= 1.0) {
      entry.rrfScore += 0.12;
    } else if (strength >= 0.85) {
      entry.rrfScore += 0.06;
    } else if (strength >= 0.5) {
      entry.rrfScore += 0.022;
    }

    if (yearConstraint && Number(entry.book.publishYear) === yearConstraint) {
      entry.rrfScore *= 1.3;
    }
  }

  // Áp dụng hệ số thể loại ưu tiên kết quả đúng ngữ cảnh (KHÔNG phạt sách khớp trực tiếp tên/tác giả như "Tâm Lý Học Về Tiền")
  if (resultInterpretation.genres.length > 0) {
    for (const [bookId, entry] of scoreMap.entries()) {
      const strength = directStrengthMap.get(bookId) || 0;
      if (resultInterpretation.genres.includes(entry.book.productType)) {
        entry.rrfScore *= 1.45;
      } else if (strength >= 0.85) {
        // Giữ nguyên điểm cho sách khớp trực tiếp tiêu đề / tác giả
      } else if (strength >= 0.5) {
        entry.rrfScore *= 0.85;
      } else {
        entry.rrfScore *= 0.55;
      }
    }
  }

  // Ưu tiên các cuốn khớp đúng primaryTags đặc trưng (không áp đặt quá nặng cho tag danh mục rộng như "ky nang mem", "cong nghe so")
  const specificIntentTags = localIntent.primaryTags.filter((pt) => !BROAD_CATEGORY_TAGS.has(pt));
  if (specificIntentTags.length > 0) {
    let hasAnyPrimaryTagMatch = false;
    const tagMatchCounts = new Map();

    for (const [bookId, entry] of scoreMap.entries()) {
      const tagsArr = Array.isArray(entry.book.tags) ? entry.book.tags : [];
      const paddedTags = ` ${normalizeForMatch(tagsArr.join(' '))} `;
      const matchedCount = specificIntentTags.filter((pt) => containsPhrase(paddedTags, pt)).length;
      tagMatchCounts.set(bookId, matchedCount);
      if (matchedCount > 0) hasAnyPrimaryTagMatch = true;
    }

    if (hasAnyPrimaryTagMatch) {
      for (const [bookId, entry] of scoreMap.entries()) {
        const matchedCount = tagMatchCounts.get(bookId) || 0;
        const strength = directStrengthMap.get(bookId) || 0;
        const tagsArr = Array.isArray(entry.book.tags) ? entry.book.tags : [];
        const paddedTags = ` ${normalizeForMatch(tagsArr.join(' '))} `;
        if (matchedCount > 0) {
          entry.rrfScore *= 1 + Math.min(0.65, matchedCount * 0.4);
        } else if (strength < 0.5) {
          entry.rrfScore *= 0.82;
        }
        if (strength < 0.85) {
          entry.rrfScore *= computeLanguageMismatchFactor(paddedTags, localIntent.primaryTags);
        }
      }
    }
  }

  // Sắp xếp điểm giảm dần
  const fusedBooks = Array.from(scoreMap.values())
    .sort((a, b) => b.rrfScore - a.rrfScore)
    .map((item) => item.book);

  // Chống trùng lặp ấn bản tái bản/khổ nhỏ/bìa mềm thông minh nhưng giữ nguyên các Tập khác nhau của cùng bộ
  const deduped = [];
  const seenEditionKeys = new Set();
  for (const b of fusedBooks) {
    const editionKey = getEditionDedupeKey(b.productName || '', b.author || '');
    if (editionKey && seenEditionKeys.has(editionKey)) {
      continue;
    }
    if (editionKey) seenEditionKeys.add(editionKey);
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

async function getCachedVocabulary() {
  const idx = await getLexicalIndex();
  return idx && idx.vocab ? idx.vocab : null;
}

module.exports = {
  search,
  RRF_K,
  invalidateLexicalIndex,
  getCachedVocabulary,
  expandTopicTerms,
  extractLocalIntent,
  parseQueryNegations,
  tokenizeWithBigrams,
  buildLexicalIndexFromBooks,
  searchBM25F,
  computeDirectMatchStrength,
};

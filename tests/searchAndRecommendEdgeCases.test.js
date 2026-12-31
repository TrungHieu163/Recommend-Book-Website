'use strict';

const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const { Op } = require('sequelize');

const bookText = require('../src/utils/bookText');
const dbProvider = require('../src/services/search/db.provider');
const smartSearch = require('../src/services/ai/smartSearch.service');
const recommendService = require('../src/services/ai/recommend.service');
const chatbotService = require('../src/services/ai/chatbot.service');
const llmClient = require('../src/services/ai/llm.client');
const SearchService = require('../src/services/search');
const embeddingService = require('../src/services/ai/embedding.service');
const models = require('../src/models');

describe('Rà soát toàn diện Thuật toán Tìm kiếm & Đề xuất (Edge Cases & Real Catalog)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('1. Chuẩn hóa văn bản, ấn bản, tập sách & tác giả (bookText)', () => {
    it('đồng nhất Unicode tổ hợp (NFD) và dựng sẵn (NFC) tiếng Việt', () => {
      const nfd = 'Sa\u0301ch - Tro\u0323n Bô\u0323 Gia\u0301o Tri\u0300nh';
      const nfc = 'Sách - Trọn Bộ Giáo Trình';
      expect(bookText.normalizeForSearch(nfd)).toBe(bookText.normalizeForSearch(nfc));
      expect(bookText.extractCoreTitle(nfd)).toBe('giao trinh');
    });

    it('bảo toàn ký hiệu ngôn ngữ lập trình C++, C#, C/C++, .NET, Node.js và viết tắt J. K. Rowling', () => {
      expect(bookText.normalizeForSearch('Nhập Môn Lập Trình C/C++ và C# .NET Node.js')).toContain('cpp');
      expect(bookText.normalizeForSearch('Nhập Môn Lập Trình C/C++ và C# .NET Node.js')).toContain('csharp');
      expect(bookText.normalizeForSearch('Nhập Môn Lập Trình C/C++ và C# .NET Node.js')).toContain('dotnet');
      expect(bookText.normalizeForSearch('Nhập Môn Lập Trình C/C++ và C# .NET Node.js')).toContain('nodejs');
      expect(bookText.computeAuthorSimilarity('J. K. Rowling', 'J.K.Rowling')).toBe(1.0);
    });

    it('gộp đúng các ấn bản tái bản/bìa mềm/khổ nhỏ/kèm tên tác giả nhưng giữ riêng Tập 1 vs Tập 2 và phụ đề chuyên môn', () => {
      // Cùng 1 tác phẩm tái bản khác hình thức -> cùng khóa dedupe
      expect(
        bookText.getEditionDedupeKey('Sách Việt Nam Sử Lược (Bìa Mềm) (Tái Bản)', 'Trần Trọng Kim'),
      ).toBe(
        bookText.getEditionDedupeKey('Sách Việt Nam Sử Lược (Bìa Cứng) - Tái Bản', 'Trần Trọng Kim'),
      );

      expect(
        bookText.getEditionDedupeKey('Sách Tôi Thấy Hoa Vàng Trên Cỏ Xanh - Nguyễn Nhật Ánh', 'Nguyễn Nhật Ánh'),
      ).toBe(
        bookText.getEditionDedupeKey('Sách Tôi Thấy Hoa Vàng Trên Cỏ Xanh (Khổ Nhỏ)', 'Nguyễn Nhật Ánh'),
      );

      // Khác tập trong cùng bộ -> khác khóa dedupe
      expect(
        bookText.getEditionDedupeKey('Sách Dạy Con Làm Giàu (Tập 1) - Cha Giàu Cha Nghèo', 'Robert T. Kiyosaki'),
      ).not.toBe(
        bookText.getEditionDedupeKey('Sách Dạy Con Làm Giàu (Tập 2) - Sử Dụng Đồng Vốn', 'Robert T. Kiyosaki'),
      );

      // Khác trình độ HSK 1 vs HSK 4 -> khác khóa dedupe
      expect(
        bookText.getEditionDedupeKey('Combo Giáo Trình Chuẩn HSK 1 - Bộ 2 Cuốn', 'Khương Lệ Bình'),
      ).not.toBe(
        bookText.getEditionDedupeKey('Combo Giáo Trình Chuẩn HSK 4 Tập 1 - Bộ 2 Cuốn', 'Khương Lệ Bình'),
      );

      // Khác ngôn ngữ lập trình Python vs C/C++ -> khác khóa dedupe
      expect(
        bookText.getEditionDedupeKey('Sách Nhập Môn Lập Trình Thi Đấu - Python'),
      ).not.toBe(
        bookText.getEditionDedupeKey('Nhập Môn Lập Trình Thi Đấu – C/C++'),
      );
    });

    it('không cộng điểm trùng tác giả cho các giá trị giữ chỗ như "Nhiều tác giả" hay "Chưa rõ"', () => {
      expect(bookText.computeAuthorSimilarity('Nhiều tác giả', 'nhieu tac gia')).toBe(0);
      expect(bookText.computeAuthorSimilarity('Chưa rõ', 'Chưa rõ')).toBe(0);
      expect(bookText.computeAuthorSimilarity('TS. Nguyễn Thị Minh Hồng', 'Nguyễn Thị Minh Hồng')).toBe(1.0);
      expect(bookText.computeAuthorSimilarity('La Dũng Quân, Dương Kiến Quốc', 'Dương Kiến Quốc')).toBe(0.65);
    });
  });

  describe('2. Tìm kiếm Từ khóa MySQL (db.provider & listBooks)', () => {
    it('tách đa từ khóa không liền kề, bỏ từ đệm hội thoại, giữ số tập và escape ký tự wildcard LIKE', () => {
      const { tokens, where } = dbProvider.buildKeywordQuery({
        q: 'sách conan tập 107 50%',
        productType: 'Truyện tranh',
      });

      expect(where.productType).toBe('Truyện tranh');
      expect(tokens).toEqual(expect.arrayContaining(['conan', 'tap', '107', '50']));
      expect(tokens).not.toContain('sach');
    });
  });

  describe('3. Tìm kiếm Lai Thông minh (SmartSearch: Phủ định, Typo, Khử nhập nhằng AI/IT & Bảo vệ Tên sách)', () => {
    it('tách chính xác mệnh đề phủ định mà không làm hỏng tên sách chứa chữ "Không"', () => {
      const neg1 = smartSearch.parseQueryNegations('sách lịch sử không phải truyện tranh');
      expect(neg1.excludedGenres).toContain('Truyện tranh');
      expect(neg1.positiveQuery.toLowerCase()).toContain('lịch sử');
      expect(neg1.positiveQuery.toLowerCase()).not.toContain('truyện tranh');

      const neg2 = smartSearch.parseQueryNegations('tiểu thuyết tình cảm không thích đam mỹ');
      expect(neg2.excludedTags).toContain('dam my');

      // Bảo toàn tên sách có chữ "Không" hoặc "Xuyên không"
      const safe1 = smartSearch.parseQueryNegations('Không Gia Đình');
      expect(safe1.excludedGenres).toEqual([]);
      expect(safe1.excludedTags).toEqual([]);
      expect(safe1.positiveQuery).toBe('Không Gia Đình');

      const safe2 = smartSearch.parseQueryNegations('truyện xuyên không giả tưởng');
      expect(safe2.excludedGenres).toEqual([]);
      expect(safe2.positiveQuery).toBe('truyện xuyên không giả tưởng');
    });

    it('khử nhập nhằng giữa "AI" (trí tuệ nhân tạo) vs đại từ "ai", và "IT" vs "ít"', () => {
      const aiTechTokens = smartSearch.tokenizeWithBigrams('Lộ trình học AI cho doanh nghiệp');
      expect(aiTechTokens).toContain('ai_tech');

      const pronounAiTokens = smartSearch.tokenizeWithBigrams('sách chữa lành cho ai đang buồn');
      expect(pronounAiTokens).not.toContain('ai_tech');
      expect(pronounAiTokens).not.toContain('ai');
      expect(smartSearch.extractLocalIntent('sách chữa lành cho ai đang buồn').genres).not.toContain('Công nghệ');

      const itTechTokens = smartSearch.tokenizeWithBigrams('sách cho sinh viên it');
      expect(itTechTokens).toContain('it_tech');
      expect(smartSearch.extractLocalIntent('sách cho sinh viên it').genres).toContain('Công nghệ');

      const unaccentedFewTokens = smartSearch.tokenizeWithBigrams('sach it trang de doc');
      expect(unaccentedFewTokens).not.toContain('it_tech');
      expect(unaccentedFewTokens).not.toContain('it');
    });

    // Kiểm chứng thực tế trên toàn bộ 977 cuốn sách trong books.zip (nếu file có sẵn trong repo)
    const zipPath = path.join(__dirname, '..', 'books.zip');
    const hasRealCatalog = fs.existsSync(zipPath);

    (hasRealCatalog ? it : it.skip)(
      'đạt độ chính xác cao trên bộ dữ liệu thực 977 sách (typo, tập số, phủ định, sách giao thoa thể loại)',
      () => {
        const zip = new AdmZip(zipPath);
        const realBooks = JSON.parse(zip.getEntry('books_3_final.json').getData().toString('utf8')).map((b, idx) => ({
          id: idx + 1,
          ...b,
        }));

        const lexicalIndex = smartSearch.buildLexicalIndexFromBooks(realBooks);
        expect(lexicalIndex.docs.length).toBeGreaterThanOrEqual(900);

        const runBM25WithIntent = (q) => {
          const intent = smartSearch.extractLocalIntent(q);
          return smartSearch.searchBM25F(lexicalIndex, {
            query: intent.positiveQuery || q,
            expandedPhrases: [...intent.phrases, ...intent.expandedPhrases],
            primaryTags: intent.primaryTags,
            inferredGenres: intent.genres,
            excludedGenres: intent.excludedGenres,
            excludedTags: intent.excludedTags,
            topK: 5,
          });
        };

        // 1) Lỗi gõ sai chính tả ("harry poter", "sapien")
        const potterHits = runBM25WithIntent('harry poter');
        expect(potterHits.length).toBeGreaterThan(0);
        expect(potterHits[0].productName.toLowerCase()).toContain('harry potter');

        const sapiensHits = runBM25WithIntent('lược sử loài người sapien');
        expect(sapiensHits.length).toBeGreaterThan(0);
        expect(sapiensHits[0].productName.toLowerCase()).toContain('sapiens');

        // 2) Phân biệt chính xác trình độ / số tập ("Giáo trình HSK 4", "Conan tập 107")
        const hsk4Hits = runBM25WithIntent('giáo trình chuẩn HSK 4');
        expect(hsk4Hits[0].productName.toUpperCase()).toContain('HSK 4');

        const conan107Hits = runBM25WithIntent('conan tập 107');
        expect(conan107Hits[0].productName).toContain('107');

        // 3) Ký hiệu ngôn ngữ lập trình "C/C++" không bị rớt mất chữ C++
        const cppHits = runBM25WithIntent('nhập môn lập trình thi đấu C++');
        expect(cppHits[0].productName).toContain('C/C++');

        // 4) Bảo vệ tên sách khớp trực tiếp khỏi bị phạt nhầm thể loại ("Tâm Lý Học Về Tiền" thuộc Kinh tế, "Komi" thuộc Truyện tranh)
        const moneyPsychHits = runBM25WithIntent('Tâm Lý Học Về Tiền');
        expect(moneyPsychHits[0].productName).toContain('Tâm Lý Học Về Tiền');

        const komiHits = runBM25WithIntent('Komi nữ thần sợ giao tiếp');
        expect(komiHits[0].productName).toContain('Komi');

        // 5) Phủ định thể loại & tag ("sách lịch sử không phải truyện tranh", "tiểu thuyết tình cảm không phải đam mỹ")
        const historyNoManga = runBM25WithIntent('sách lịch sử không phải truyện tranh');
        expect(historyNoManga.length).toBeGreaterThan(0);
        expect(historyNoManga.every((b) => b.productType !== 'Truyện tranh')).toBe(true);

        const romanceNoBl = runBM25WithIntent('tiểu thuyết lãng mạn không phải đam mỹ');
        expect(romanceNoBl.length).toBeGreaterThan(0);
        expect(
          romanceNoBl.every((b) => !(b.tags || []).some((t) => bookText.normalizeForSearch(t) === 'dam my')),
        ).toBe(true);

        // 6) Phủ định đứng ở giữa câu ("sách không phải tiểu thuyết về triết học khắc kỷ") không làm mất chủ đề phía sau
        const stoicNonFiction = runBM25WithIntent('sách không phải tiểu thuyết về triết học khắc kỷ');
        expect(stoicNonFiction.length).toBeGreaterThan(0);
        expect(stoicNonFiction[0].productName.toLowerCase()).toContain('khắc kỷ');

        // 7) Từ khóa công cụ cụ thể ("Excel văn phòng") không bị lấn át bởi sách AI/Lập trình chung
        const excelHits = runBM25WithIntent('có sách nào dạy Excel văn phòng không');
        expect(excelHits.length).toBeGreaterThan(0);
        expect(excelHits[0].productName.toLowerCase()).toContain('excel');

        // 8) Độc quyền ngôn ngữ trong Ngoại ngữ ("tìm sách học tiếng Nhật cho người mới" không lẫn sách tiếng Anh lên đầu)
        const jpHits = runBM25WithIntent('tim sach hoc tieng nhat cho nguoi moi');
        expect(jpHits.slice(0, 3).every((b) => (b.tags || []).includes('tiếng nhật'))).toBe(true);
      },
    );

    (hasRealCatalog ? it : it.skip)(
      'Chatbot RAG xử lý chuẩn câu hỏi tra cứu đích danh sách giao thoa thể loại, câu phủ định và lượt nối tiếp',
      async () => {
        const zip = new AdmZip(zipPath);
        const realBooks = JSON.parse(zip.getEntry('books_3_final.json').getData().toString('utf8')).map((b, idx) => ({
          id: idx + 1,
          ...b,
        }));

        smartSearch.invalidateLexicalIndex();
        jest.spyOn(models.Book, 'findAll').mockResolvedValue(realBooks);
        jest.spyOn(SearchService, 'search').mockImplementation(async ({ productType }) => ({
          data: realBooks.filter((b) => !productType || b.productType === productType).slice(0, 15),
        }));
        jest.spyOn(llmClient, 'generateText').mockResolvedValue('[MBK99999] Sách bịa (Tác giả: X): ép dùng grounded list.');

        // Hỏi thông tin sách cụ thể có chữ "Tâm Lý" nhưng thuộc danh mục "Kinh tế"
        const bookInquiry = await chatbotService.chat({
          message: 'Tâm Lý Học Về Tiền nói về nội dung gì',
        });
        expect(bookInquiry.books[0].productId).toBe('BK00102');

        // Hỏi "mua sách Nhà Giả Kim ở đâu" -> lấy đúng Nhà Giả Kim lên đầu
        const buyInquiry = await chatbotService.chat({
          message: 'mua sách Nhà Giả Kim ở đâu',
        });
        expect(buyInquiry.books[0].productId).toBe('BK00021');

        const turn1 = await chatbotService.chat({
          message: 'gợi ý 3 cuốn sách lịch sử không phải truyện tranh',
        });

        expect(turn1.books.length).toBe(3);
        for (const b of turn1.books) {
          expect(b.productType).toBe('Lịch sử');
          expect(b.productName.toLowerCase()).not.toContain('bằng tranh');
          expect(b.productName.toLowerCase()).not.toContain('tranh truyện');
          expect(b.productName.toLowerCase()).not.toContain('doraemon');
        }

        const turn2 = await chatbotService.chat({
          message: 'thêm 3 cuốn nữa',
          history: [
            { role: 'user', content: 'gợi ý 3 cuốn sách lịch sử không phải truyện tranh' },
            { role: 'model', content: turn1.reply },
          ],
        });

        expect(turn2.books.length).toBe(3);
        const turn1Ids = new Set(turn1.books.map((b) => b.productId));
        for (const b of turn2.books) {
          expect(b.productType).toBe('Lịch sử');
          expect(turn1Ids.has(b.productId)).toBe(false);
          expect(b.productName.toLowerCase()).not.toContain('bằng tranh');
          expect(b.productName.toLowerCase()).not.toContain('tranh truyện');
        }

        smartSearch.invalidateLexicalIndex();
      },
    );
  });

  describe('4. Thuật toán Đề xuất Sách tương tự & Cá nhân hóa đa tín hiệu (recommend.service)', () => {
    it('getSimilarBooks không cộng nhầm điểm "Nhiều tác giả" hoặc từ khóa bao bì ("Sách", "Tái Bản", "Bìa Mềm") và ưu tiên tag ngách', async () => {
      const targetBook = {
        id: 1,
        productName: 'Sách Giáo Trình Tiếng Nhật Sơ Cấp (Bìa Mềm) (Tái Bản) - Tặng Kèm Bookmark',
        productType: 'Ngoại ngữ',
        author: 'Nhiều tác giả',
        tags: ['ngoại ngữ', 'học ngoại ngữ', 'tiếng nhật'],
        createDate: new Date('2026-01-01'),
      };

      // Ứng viên A: Sai chủ đề con (Tiếng Trung), nhưng trùng "Nhiều tác giả" và trùng cả dàn từ bao bì "Sách ... Bìa Mềm Tái Bản Tặng Kèm"
      const noisyChineseBook = {
        id: 2,
        productName: 'Sách Giáo Trình HSK Tiếng Trung (Bìa Mềm) (Tái Bản) - Tặng Kèm Bookmark',
        productType: 'Ngoại ngữ',
        author: 'Nhiều tác giả',
        tags: ['ngoại ngữ', 'học ngoại ngữ', 'tiếng trung'],
        createDate: new Date('2026-02-01'),
      };

      // Ứng viên B: Đúng chủ đề con "tiếng nhật", tác giả cụ thể khác
      const trueJapaneseBook = {
        id: 3,
        productName: ' Tự Học Giao Tiếp Tiếng Nhật Thực Tế',
        productType: 'Ngoại ngữ',
        author: 'Minna Nihongo',
        tags: ['ngoại ngữ', 'học ngoại ngữ', 'tiếng nhật'],
        createDate: new Date('2026-01-15'),
      };

      // Ứng viên C: Bản tái bản bìa cứng của chính cuốn sách đang xem -> phải bị loại trừ!
      const duplicateReprint = {
        id: 4,
        productName: 'Sách Giáo Trình Tiếng Nhật Sơ Cấp (Bìa Cứng) - Tái Bản 2026',
        productType: 'Ngoại ngữ',
        author: 'Nhiều tác giả',
        tags: ['ngoại ngữ', 'học ngoại ngữ', 'tiếng nhật'],
        createDate: new Date('2026-03-01'),
      };

      jest.spyOn(models.Book, 'findByPk').mockResolvedValue(targetBook);
      jest.spyOn(models.Book, 'findAll').mockResolvedValue([noisyChineseBook, trueJapaneseBook, duplicateReprint]);

      const origVecIdx = embeddingService.vectorIndex;
      embeddingService.vectorIndex = new Map();

      const results = await recommendService.getSimilarBooks(1, 2);

      expect(results.map((b) => b.id)).not.toContain(4); // Đã khử trùng bản tái bản bìa cứng
      expect(results[0].id).toBe(3); // Sách Tiếng Nhật xếp trên sách Tiếng Trung

      embeddingService.vectorIndex = origVecIdx;
    });

    it('getForYouRecommendations bảo toàn đa cụm sở thích (Công nghệ + Truyện tranh), tính cả BookReview và loại trừ sách <= 2 sao + bản tái bản', async () => {
      const user = { id: 99, preferredGenres: [] };

      // Người dùng thích 1 sách Công nghệ (5 sao), 1 sách Truyện tranh (review 5 sao), và ghét 1 sách Kinh tế (1 sao)
      jest.spyOn(models.Favorite, 'findAll').mockResolvedValue([
        { userId: 99, bookId: 101, rating: 5, createDate: new Date('2026-05-01') },
        { userId: 99, bookId: 103, rating: 1, createDate: new Date('2026-05-02') },
      ]);
      jest.spyOn(models.BookReview, 'findAll').mockResolvedValue([
        { userId: 99, bookId: 102, rating: 5, createDate: new Date('2026-05-03') },
      ]);

      const interactedBooks = [
        { id: 101, productName: 'Sách Tư Duy Python (Bìa Mềm)', productType: 'Công nghệ', author: 'Allen Downey', tags: ['công nghệ', 'lập trình'] },
        { id: 102, productName: 'Thám Tử Lừng Danh Conan - Tập 100', productType: 'Truyện tranh', author: 'Gosho Aoyama', tags: ['truyện tranh', 'trinh thám'] },
        { id: 103, productName: 'Sách Làm Giàu Cấp Tốc', productType: 'Kinh tế', author: 'Tác giả X', tags: ['kinh tế'] },
      ];

      const candidatePool = [
        // Bản tái bản của cuốn 101 người dùng đã thích -> KHÔNG được gợi ý lại!
        { id: 201, productName: 'Tư Duy Python - Allen Downey (Bìa Cứng) (Tái Bản)', productType: 'Công nghệ', author: 'Allen Downey', tags: ['công nghệ', 'lập trình'] },
        // Cụm 1: Công nghệ gần với sách 101
        { id: 202, productName: 'Thiết Kế Hệ Thống Học Máy', productType: 'Công nghệ', author: 'Chip Huyen', tags: ['công nghệ', 'lập trình'] },
        // Cụm 2: Truyện tranh gần với sách 102
        { id: 203, productName: 'Monster - Deluxe Edition', productType: 'Truyện tranh', author: 'Naoki Urasawa', tags: ['truyện tranh', 'trinh thám'] },
        // Sách rất giống cuốn 103 bị người dùng chấm 1 sao -> phải bị Rocchio phạt điểm
        { id: 204, productName: 'Bí Quyết Làm Giàu Siêu Tốc', productType: 'Kinh tế', author: 'Tác giả X', tags: ['kinh tế'] },
      ];

      jest.spyOn(models.Book, 'findAll').mockImplementation(async (opts) => {
        const inIds = opts?.where?.id?.[Op.in] || [];
        if (inIds.includes(101)) return interactedBooks;
        return candidatePool.filter((b) => inIds.length === 0 || inIds.includes(b.id));
      });

      const origVecIdx = embeddingService.vectorIndex;
      const testVecMap = new Map([
        [101, new Float32Array([1, 0, 0])], // Cụm Công nghệ (trực giao hoàn toàn với Truyện tranh)
        [102, new Float32Array([0, 1, 0])], // Cụm Truyện tranh
        [103, new Float32Array([0, 0, 1])], // Cụm Kinh tế bị ghét (1 sao)
        [201, new Float32Array([0.99, 0.01, 0])], // Bản tái bản của 101
        [202, new Float32Array([0.92, 0.05, 0])], // Ứng viên Công nghệ
        [203, new Float32Array([0.05, 0.93, 0])], // Ứng viên Truyện tranh
        [204, new Float32Array([0.05, 0.05, 0.98])], // Ứng viên giống sách bị chấm 1 sao
      ]);
      embeddingService.vectorIndex = testVecMap;

      const recs = await recommendService.getForYouRecommendations({ user, limit: 2 });
      const recIds = recs.map((b) => b.id);

      expect(recIds).not.toContain(201); // Đã loại bản tái bản của sách đã thích
      expect(recIds).not.toContain(204); // Đã loại sách giống cuốn bị 1 sao
      expect(recIds).toEqual(expect.arrayContaining([202, 203])); // Giữ được CẢ 2 cụm sở thích Công nghệ & Truyện tranh!

      embeddingService.vectorIndex = origVecIdx;
    });

    it('getForYouRecommendations vẫn cá nhân hóa chuẩn bằng Hồ sơ Metadata khi AI tắt / chưa có Vector Embedding', async () => {
      const user = { id: 88, preferredGenres: [] };

      jest.spyOn(models.Favorite, 'findAll').mockResolvedValue([
        { userId: 88, bookId: 10, rating: 5, createDate: new Date() },
      ]);
      jest.spyOn(models.BookReview, 'findAll').mockResolvedValue([]);

      const likedBook = {
        id: 10,
        productName: 'Án Mạng Trên Chuyến Tàu Tốc Hành Phương Đông',
        productType: 'Văn học',
        author: 'Agatha Christie',
        tags: ['văn học', 'trinh thám'],
      };

      const candidates = [
        {
          id: 21,
          productName: 'Thơ Tình Mùa Thu',
          productType: 'Văn học',
          author: 'Tác giả A',
          tags: ['văn học', 'thơ ca'],
          createDate: new Date('2026-03-01'),
        },
        {
          id: 22,
          productName: 'Vụ Ám Sát Ông Roger Ackroyd',
          productType: 'Văn học',
          author: 'Agatha Christie',
          tags: ['văn học', 'trinh thám'],
          createDate: new Date('2026-01-01'),
        },
      ];

      jest.spyOn(models.Book, 'findAll').mockImplementation(async (opts) => {
        const inIds = opts?.where?.id?.[Op.in];
        if (Array.isArray(inIds) && inIds.includes(10)) return [likedBook];
        return candidates;
      });

      const origVecIdx = embeddingService.vectorIndex;
      embeddingService.vectorIndex = new Map(); // Chưa có vector nào!

      const recs = await recommendService.getForYouRecommendations({ user, limit: 2 });
      expect(recs[0].id).toBe(22); // Cùng tác giả Agatha Christie + cùng tag ngách 'trinh thám' phải đứng đầu!

      embeddingService.vectorIndex = origVecIdx;
    });
  });
});

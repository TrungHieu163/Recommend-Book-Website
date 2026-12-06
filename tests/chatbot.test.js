'use strict';

const fs = require('fs');
const path = require('path');
const chatbotService = require('../src/services/ai/chatbot.service');
const smartSearch = require('../src/services/ai/smartSearch.service');
const llmClient = require('../src/services/ai/llm.client');

describe('AI-1 — Chatbot tư vấn sách RAG (chatbot.service, chatbot.js & chatbot-widget)', () => {
  const scriptPath = path.join(__dirname, '..', 'public', 'js', 'chatbot.js');
  const templatePath = path.join(
    __dirname,
    '..',
    'src',
    'views',
    'partials',
    'chatbot-widget.ejs',
  );

  it('file public/js/chatbot.js tồn tại và có cú pháp JavaScript hợp lệ', () => {
    expect(fs.existsSync(scriptPath)).toBe(true);
    const code = fs.readFileSync(scriptPath, 'utf8');
    expect(code.length).toBeGreaterThan(100);
    expect(() => new Function(code)).not.toThrow();
  });

  it('template chatbot-widget.ejs chứa đầy đủ các thành phần widget chatbot', () => {
    expect(fs.existsSync(templatePath)).toBe(true);
    const content = fs.readFileSync(templatePath, 'utf8');

    // Nút nổi bật/tắt (Alt+B)
    expect(content).toContain('id="btnChatbotToggle"');

    // Cửa sổ chat
    expect(content).toContain('id="chatbotWindow"');
    expect(content).toContain('id="chatbotMessages"');
    expect(content).toContain('id="chatbotForm"');
    expect(content).toContain('id="chatbotInput"');
    expect(content).toContain('id="chatbotTyping"');
    expect(content).toContain('id="btnChatbotClear"');
    expect(content).toContain('id="btnChatbotClose"');

    // Nhúng script chatbot.js
    expect(content).toContain('src="/js/chatbot.js"');
  });

  describe('ChatbotService Unit Tests', () => {
    it('ném lỗi VALIDATION_ERROR khi tin nhắn trống hoặc chỉ chứa khoảng trắng', async () => {
      await expect(chatbotService.chat({ message: '' })).rejects.toThrow('không được để trống');
      await expect(chatbotService.chat({ message: '   ' })).rejects.toThrow('không được để trống');
    });

    it('ném lỗi VALIDATION_ERROR khi tin nhắn dài hơn 500 ký tự', async () => {
      const longMessage = 'a'.repeat(501);
      await expect(chatbotService.chat({ message: longMessage })).rejects.toThrow('quá 500 ký tự');
    });

    it('thực hiện quy trình RAG thành công và trích xuất sách được gợi ý', async () => {
      const mockBook = {
        id: 1,
        productId: 'BK00001',
        productName: 'Đắc Nhân Tâm',
        author: 'Dale Carnegie',
        productType: 'Kỹ năng sống',
        description: 'Cuốn sách nghệ thuật ứng xử và kết nối con người.',
      };

      jest.spyOn(smartSearch, 'search').mockResolvedValue({
        data: [mockBook],
      });

      jest.spyOn(llmClient, 'generateText').mockResolvedValue(
        'Bạn nên đọc cuốn [BK00001] Đắc Nhân Tâm vì nó rất phù hợp với bạn.',
      );

      const result = await chatbotService.chat({
        message: 'Gợi ý cho tôi sách kỹ năng giao tiếp',
        user: { id: 1, preferredGenres: ['Kỹ năng sống'] },
      });

      expect(result.reply).toContain('Đắc Nhân Tâm');
      expect(Array.isArray(result.books)).toBe(true);
      expect(result.books.length).toBe(1);
      expect(result.books[0].productId).toBe('BK00001');

      smartSearch.search.mockRestore();
      llmClient.generateText.mockRestore();
    });

    it('trả về phản hồi dự phòng thân thiện khi LLM lỗi nhưng có sách tìm được', async () => {
      const mockBook = {
        id: 2,
        productId: 'BK00002',
        productName: 'Nhà Giả Kim',
        author: 'Paulo Coelho',
      };

      jest.spyOn(smartSearch, 'search').mockResolvedValue({
        data: [mockBook],
      });

      jest.spyOn(llmClient, 'generateText').mockRejectedValue(
        new Error('LLM Rate limit / Timeout'),
      );

      const result = await chatbotService.chat({
        message: 'Gợi ý sách văn học',
      });

      expect(result.fallback).toBe(true);
      expect(result.reply).toContain('tạm thời gián đoạn');
      expect(result.books.length).toBe(1);

      smartSearch.search.mockRestore();
      llmClient.generateText.mockRestore();
    });

    it('chặn mã sách bịa đặt dạng [MBK...] không có gạch đầu dòng và đảm bảo books khớp với reply', async () => {
      const mockBooks = [
        {
          id: 10,
          productId: 'BK00413',
          productName: 'Combo 3 Cuốn Sách Học Sinh',
          author: 'Phạm Quang Huấn',
          productType: 'Thiếu nhi',
          description: 'Sách kỹ năng cho học sinh.',
        },
        {
          id: 11,
          productId: 'BK00749',
          productName: 'Sách 3+ Cùng Bé Lớn Khôn',
          author: 'Trương Hiếu Linh',
          productType: 'Thiếu nhi',
          description: 'Sách giáo dục sớm cho bé.',
        },
      ];

      jest.spyOn(smartSearch, 'search').mockResolvedValue({
        data: mockBooks,
      });

      jest.spyOn(llmClient, 'generateText').mockResolvedValue(
        '[MBK00819] "Frieren - Pháp Sư Tiễn Táng" (Tác giả: Kanehito Yamada): Câu chuyện hấp dẫn.\n[MBK00853] "Spy X Family Tập 10" (Tác giả: Tatsuya Endo): Hành động giả tưởng.',
      );

      const result = await chatbotService.chat({
        message: 'Gợi ý thêm 2 cuốn ngẫu nhiên',
      });

      expect(result.reply).not.toContain('MBK00819');
      expect(result.reply).toContain('[BK00413]');
      expect(result.reply).toContain('[BK00749]');
      expect(result.books.map((b) => b.productId)).toEqual(['BK00413', 'BK00749']);

      smartSearch.search.mockRestore();
      llmClient.generateText.mockRestore();
    });

    it('loại bỏ sách đã gợi ý ở lượt trước và giữ chủ đề gốc khi người dùng hỏi "Thêm 4 cuốn nữa"', async () => {
      const mockBooks = [
        { id: 1, productId: 'BK00001', productName: 'Truyện A', author: 'Tác giả A', productType: 'Truyện tranh' },
        { id: 2, productId: 'BK00002', productName: 'Truyện B', author: 'Tác giả B', productType: 'Truyện tranh' },
        { id: 3, productId: 'BK00003', productName: 'Truyện C', author: 'Tác giả C', productType: 'Truyện tranh' },
        { id: 4, productId: 'BK00004', productName: 'Truyện D', author: 'Tác giả D', productType: 'Truyện tranh' },
        { id: 5, productId: 'BK00005', productName: 'Truyện E', author: 'Tác giả E', productType: 'Truyện tranh' },
        { id: 6, productId: 'BK00006', productName: 'Truyện F', author: 'Tác giả F', productType: 'Truyện tranh' },
      ];

      const searchSpy = jest.spyOn(smartSearch, 'search').mockResolvedValue({
        data: mockBooks,
        interpretation: { genres: ['Truyện tranh'], keywords: [] },
      });

      jest.spyOn(llmClient, 'generateText').mockResolvedValue(
        '- [BK00003] Truyện C (Tác giả: Tác giả C): Hay.\n- [BK00004] Truyện D (Tác giả: Tác giả D): Hấp dẫn.\n- [BK00005] Truyện E (Tác giả: Tác giả E): Thú vị.\n- [BK00006] Truyện F (Tác giả: Tác giả F): Đáng đọc.',
      );

      const result = await chatbotService.chat({
        message: 'Thêm 4 cuốn nữa',
        history: [
          { role: 'user', content: 'Gợi ý truyện tranh hay' },
          {
            role: 'model',
            content: '- [BK00001] Truyện A (Tác giả: Tác giả A): Hay.\n- [BK00002] Truyện B (Tác giả: Tác giả B): Vui.',
          },
        ],
      });

      expect(searchSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          query: 'Gợi ý truyện tranh hay',
        }),
      );
      const returnedIds = result.books.map((b) => b.productId);
      expect(returnedIds).not.toContain('BK00001');
      expect(returnedIds).not.toContain('BK00002');
      expect(returnedIds).toEqual(['BK00003', 'BK00004', 'BK00005', 'BK00006']);

      smartSearch.search.mockRestore();
      llmClient.generateText.mockRestore();
    });

    it('từ chối lịch sự câu hỏi giải thích thuật toán ngoài phạm vi như "giải thích quicksort"', async () => {
      const result = await chatbotService.chat({
        message: 'giải thích quicksort',
      });

      expect(result.books).toEqual([]);
      expect(result.reply).toContain('chỉ hỗ trợ');
    });

    it('chuyển đúng sang thể loại Kinh tế khi trước đó đang hỏi về sách Tâm lý', async () => {
      const searchSpy = jest.spyOn(smartSearch, 'search').mockResolvedValue({
        data: [
          {
            id: 30,
            productId: 'BK00110',
            productName: 'Nhà Đầu Tư Thông Minh',
            author: 'Benjamin Graham',
            productType: 'Kinh tế',
          },
        ],
        interpretation: { genres: ['Kinh tế'], keywords: ['kinh te'] },
      });

      jest.spyOn(llmClient, 'generateText').mockResolvedValue(
        '[BK00110] Nhà Đầu Tư Thông Minh (Tác giả: Benjamin Graham): Kinh điển về đầu tư giá trị.',
      );

      const result = await chatbotService.chat({
        message: 'gợi ý 4 cuốn sách kinh tế hay',
        history: [
          { role: 'user', content: 'gợi ý sách tâm lý chữa lành' },
          {
            role: 'model',
            content: '[BK00347] Sách Đi Làm Hạnh Phúc (Tác giả: Maggie): Chữa lành tâm lý.',
          },
        ],
      });

      expect(searchSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          productType: 'Kinh tế',
        }),
      );
      expect(searchSpy.mock.calls[0][0].query).not.toContain('tâm lý');
      expect(result.books.map((b) => b.productId)).toEqual(['BK00110']);

      smartSearch.search.mockRestore();
      llmClient.generateText.mockRestore();
    });

    it('giữ nguyên chủ đề "truyện tranh trinh thám" khi người dùng hỏi tiếp "còn truyện nữa không"', async () => {
      const searchSpy = jest.spyOn(smartSearch, 'search').mockResolvedValue({
        data: [
          {
            id: 20,
            productId: 'BK00831',
            productName: 'Combo Thám Tử Lừng Danh Conan',
            author: 'Gosho Aoyama',
            productType: 'Truyện tranh',
          },
        ],
        interpretation: { genres: ['Truyện tranh'], keywords: [] },
      });

      jest.spyOn(llmClient, 'generateText').mockResolvedValue(
        '[BK00831] Combo Thám Tử Lừng Danh Conan (Tác giả: Gosho Aoyama): Truyện tranh trinh thám kinh điển.',
      );

      const result = await chatbotService.chat({
        message: 'còn truyện nữa không',
        history: [
          { role: 'user', content: 'truyện tranh trinh thám' },
          {
            role: 'model',
            content: '[BK00817] Hồ Sơ Mật The Top Secret Season 0 (Tác giả: Reiko Shimizu): Điều tra phá án.',
          },
        ],
      });

      expect(searchSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          query: 'trinh thám',
          productType: 'Truyện tranh',
        }),
      );
      expect(result.books.map((b) => b.productId)).toEqual(['BK00831']);

      smartSearch.search.mockRestore();
      llmClient.generateText.mockRestore();
    });
  });
});

'use strict';

const fs = require('fs');
const path = require('path');
const accessLogService = require('../src/services/accessLog.service');

describe('Admin Access Log Service & UI', () => {
  beforeEach(() => {
    accessLogService.clearLogs({ persist: false });
  });

  it('bỏ qua các đường dẫn tài nguyên tĩnh và chính endpoint /api/admin/logs', () => {
    expect(accessLogService.shouldSkipPath('/css/style.css')).toBe(true);
    expect(accessLogService.shouldSkipPath('/js/store.js')).toBe(true);
    expect(accessLogService.shouldSkipPath('/uploads/books/abc.jpg')).toBe(true);
    expect(accessLogService.shouldSkipPath('/api/admin/logs?page=1')).toBe(true);
    expect(accessLogService.shouldSkipPath('/api/ai/search')).toBe(false);
    expect(accessLogService.shouldSkipPath('/books/12')).toBe(false);
  });

  it('ghi nhận log, lọc theo method/status/từ khóa và tính đúng thống kê GoAccess-style', () => {
    accessLogService.record(
      { method: 'GET', path: '/books/1', status: 200, durationMs: 20, ip: '::ffff:127.0.0.1', user: 'a@test.com' },
      { persist: false },
    );
    accessLogService.record(
      { method: 'POST', path: '/api/ai/search', status: 200, durationMs: 120, ip: '127.0.0.1', user: 'a@test.com' },
      { persist: false },
    );
    accessLogService.record(
      { method: 'GET', path: '/books/9999', status: 404, durationMs: 10, ip: '10.0.0.2', user: 'guest' },
      { persist: false },
    );

    const all = accessLogService.queryLogs();
    expect(all.data).toHaveLength(3);
    expect(all.summary.totalRequests).toBe(3);
    expect(all.summary.errorCount).toBe(1);
    expect(all.summary.uniqueIps).toBe(2);
    expect(all.summary.avgDurationMs).toBe(50);

    const onlyErrors = accessLogService.queryLogs({ statusGroup: '4xx' });
    expect(onlyErrors.data).toHaveLength(1);
    expect(onlyErrors.data[0].path).toBe('/books/9999');

    const onlyPost = accessLogService.queryLogs({ method: 'POST', q: 'search' });
    expect(onlyPost.data).toHaveLength(1);
    expect(onlyPost.data[0].path).toBe('/api/ai/search');
  });

  it('file public/js/admin.logs.js và view admin/logs.ejs tồn tại và hợp lệ', () => {
    const jsPath = path.join(__dirname, '..', 'public', 'js', 'admin.logs.js');
    const ejsPath = path.join(__dirname, '..', 'src', 'views', 'admin', 'logs.ejs');
    expect(fs.existsSync(jsPath)).toBe(true);
    expect(fs.existsSync(ejsPath)).toBe(true);
    expect(() => new Function(fs.readFileSync(jsPath, 'utf8'))).not.toThrow();
  });
});

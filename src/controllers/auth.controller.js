'use strict';

/**
 * auth.controller.js — Bộ điều khiển xác thực người dùng (C sở hữu, F12, F13)
 * Hỗ trợ cả API JSON và render giao diện EJS
 */

const crypto = require('crypto');
const authService = require('../services/auth.service');
const models = require('../models');
const {
  registerSchema,
  loginSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
} = require('../validators/auth.schema');

/**
 * Lấy danh sách thể loại sách hiện có cho chips chọn thể loại khi đăng ký
 */
async function getAvailableGenres() {
  const defaultGenres = [
    'Văn học',
    'Kinh tế',
    'Công nghệ',
    'Kỹ năng sống',
    'Tâm lý',
    'Khoa học',
    'Lịch sử',
    'Ngoại ngữ',
  ];

  try {
    if (models.Book) {
      const types = await models.Book.findAll({
        attributes: ['productType'],
        group: ['productType'],
        raw: true,
      });
      const dbGenres = types.map((t) => t.productType).filter(Boolean);
      if (dbGenres.length > 0) return dbGenres;
    }
  } catch (_e) {
    // Fallback về mảng mặc định nếu DB lỗi
  }

  return defaultGenres;
}

/**
 * Lọc đường dẫn chuyển tiếp để chống open redirect và tránh lặp về trang login/register
 */
function sanitizeNextUrl(url) {
  if (typeof url === 'string' && url.startsWith('/') && !url.startsWith('//')) {
    const lower = url.toLowerCase();
    if (
      lower.startsWith('/login') ||
      lower.startsWith('/auth/login') ||
      lower.startsWith('/register') ||
      lower.startsWith('/auth/register')
    ) {
      return '/';
    }
    return url;
  }
  return '/';
}

/**
 * Thiết lập và lưu session vào store (MySQL) trước khi gửi response/redirect
 */
function establishUserSession(req, userId, { regenerate = false } = {}) {
  return new Promise((resolve, reject) => {
    if (!req.session) {
      return resolve();
    }

    const saveWithUser = () => {
      req.session.userId = userId;
      if (!req.session.csrfToken) {
        req.session.csrfToken = crypto.randomBytes(32).toString('hex');
      }
      if (typeof req.session.save === 'function') {
        req.session.save((saveErr) => {
          if (saveErr) return reject(saveErr);
          return resolve();
        });
      } else {
        return resolve();
      }
    };

    if (regenerate && typeof req.session.regenerate === 'function') {
      req.session.regenerate((regenErr) => {
        if (regenErr) return reject(regenErr);
        return saveWithUser();
      });
    } else {
      saveWithUser();
    }
  });
}

// ==================== API HANDLERS ====================

async function apiRegister(req, res) {
  const user = await authService.register(req.body);

  await establishUserSession(req, user.id, { regenerate: false });

  return res.status(201).json({
    success: true,
    message: 'Đăng ký tài khoản thành công',
    data: user,
  });
}

async function apiLogin(req, res) {
  const user = await authService.login(req.body);

  try {
    await establishUserSession(req, user.id, { regenerate: true });
  } catch (_err) {
    return res.status(500).json({ success: false, message: 'Không thể khởi tạo phiên đăng nhập. Vui lòng thử lại.' });
  }

  return res.json({
    success: true,
    message: 'Đăng nhập thành công',
    data: user,
  });
}

async function apiLogout(req, res) {
  if (req.session) {
    req.session.destroy(() => {
      res.clearCookie('bookweb_sid');
      return res.json({
        success: true,
        message: 'Đăng xuất thành công',
      });
    });
    return;
  }

  return res.json({
    success: true,
    message: 'Đăng xuất thành công',
  });
}

async function apiMe(req, res) {
  return res.json({
    success: true,
    data: req.user ? req.user.toJSON() : null,
  });
}

// ==================== PAGE (EJS) HANDLERS ====================

async function renderLogin(req, res) {
  if (req.user) {
    return res.redirect('/');
  }

  const nextUrl = sanitizeNextUrl(req.query.next);
  return res.render('auth/login', {
    title: 'Đăng nhập',
    activeNav: 'login',
    nextUrl,
    email: '',
    error: null,
    resetSuccess: req.query.reset === 'success',
  });
}

async function renderRegister(req, res) {
  if (req.user) {
    return res.redirect('/');
  }

  const genres = await getAvailableGenres();
  return res.render('auth/register', {
    title: 'Đăng ký tài khoản',
    activeNav: 'register',
    availableGenres: genres,
    formData: {},
    error: null,
  });
}

async function handleWebLogin(req, res) {
  const nextUrl = sanitizeNextUrl(req.body.next || req.query.next);
  const enteredEmail = typeof req.body?.email === 'string' ? req.body.email.trim() : '';

  const parsed = loginSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).render('auth/login', {
      title: 'Đăng nhập',
      activeNav: 'login',
      nextUrl,
      email: enteredEmail,
      error: parsed.error.issues[0]?.message || 'Vui lòng nhập đầy đủ email và mật khẩu.',
      resetSuccess: false,
    });
  }

  try {
    const user = await authService.login(parsed.data);
    await establishUserSession(req, user.id, { regenerate: true });
    return res.redirect(nextUrl);
  } catch (error) {
    return res.status(error.statusCode || 400).render('auth/login', {
      title: 'Đăng nhập',
      activeNav: 'login',
      nextUrl,
      email: enteredEmail,
      error: error.message || 'Đăng nhập thất bại. Vui lòng kiểm tra lại thông tin.',
      resetSuccess: false,
    });
  }
}

async function handleWebRegister(req, res) {
  const genres = await getAvailableGenres();
  const formData = {
    fullName: typeof req.body?.fullName === 'string' ? req.body.fullName.trim() : '',
    email: typeof req.body?.email === 'string' ? req.body.email.trim() : '',
    phone: typeof req.body?.phone === 'string' ? req.body.phone.trim() : '',
  };

  try {
    const body = { ...(req.body || {}) };
    if (typeof body.preferredGenres === 'string') {
      try {
        body.preferredGenres = JSON.parse(body.preferredGenres);
      } catch (_e) {
        body.preferredGenres = body.preferredGenres
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
      }
    }

    const parsed = registerSchema.safeParse(body);
    if (!parsed.success) {
      return res.status(400).render('auth/register', {
        title: 'Đăng ký tài khoản',
        activeNav: 'register',
        availableGenres: genres,
        formData,
        error: parsed.error.issues[0]?.message || 'Thông tin đăng ký chưa hợp lệ.',
      });
    }

    const user = await authService.register(parsed.data);
    await establishUserSession(req, user.id, { regenerate: true });
    return res.redirect('/');
  } catch (error) {
    return res.status(error.statusCode || 400).render('auth/register', {
      title: 'Đăng ký tài khoản',
      activeNav: 'register',
      availableGenres: genres,
      formData,
      error: error.message || 'Đăng ký thất bại. Vui lòng thử lại.',
    });
  }
}

function handleWebLogout(req, res) {
  if (req.session) {
    req.session.destroy(() => {
      res.clearCookie('bookweb_sid');
      return res.redirect('/');
    });
    return;
  }
  return res.redirect('/');
}

function renderForgotPassword(req, res) {
  if (req.user) {
    return res.redirect('/');
  }
  return res.render('auth/forgot-password', {
    title: 'Quên mật khẩu',
    activeNav: 'login',
    error: null,
    successMessage: null,
    resetLink: null,
  });
}

async function handleWebForgotPassword(req, res) {
  const parsed = forgotPasswordSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).render('auth/forgot-password', {
      title: 'Quên mật khẩu',
      activeNav: 'login',
      error: parsed.error.issues[0]?.message || 'Địa chỉ email không hợp lệ.',
      successMessage: null,
      resetLink: null,
    });
  }

  const result = await authService.requestPasswordReset(parsed.data.email);
  const resetLink = result ? `/reset-password?token=${encodeURIComponent(result.token)}` : null;

  return res.render('auth/forgot-password', {
    title: 'Quên mật khẩu',
    activeNav: 'login',
    error: null,
    successMessage: 'Nếu email tồn tại trong hệ thống, liên kết đặt lại mật khẩu (hiệu lực 15 phút) đã được tạo.',
    resetLink,
  });
}

function renderResetPassword(req, res) {
  if (req.user) {
    return res.redirect('/');
  }
  const token = String(req.query.token || '').trim();
  return res.render('auth/reset-password', {
    title: 'Đặt lại mật khẩu',
    activeNav: 'login',
    token,
    error: token ? null : 'Thiếu mã xác thực đặt lại mật khẩu.',
  });
}

async function handleWebResetPassword(req, res) {
  const token = String(req.body?.token || '').trim();
  const parsed = resetPasswordSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).render('auth/reset-password', {
      title: 'Đặt lại mật khẩu',
      activeNav: 'login',
      token,
      error: parsed.error.issues[0]?.message || 'Thông tin mật khẩu mới chưa hợp lệ.',
    });
  }

  try {
    await authService.resetPassword(parsed.data);
    return res.redirect('/login?reset=success');
  } catch (error) {
    return res.status(error.statusCode || 400).render('auth/reset-password', {
      title: 'Đặt lại mật khẩu',
      activeNav: 'login',
      token,
      error: error.message || 'Không thể đặt lại mật khẩu. Vui lòng thử lại.',
    });
  }
}

module.exports = {
  apiRegister,
  apiLogin,
  apiLogout,
  apiMe,
  renderLogin,
  renderRegister,
  handleWebLogin,
  handleWebRegister,
  handleWebLogout,
  renderForgotPassword,
  handleWebForgotPassword,
  renderResetPassword,
  handleWebResetPassword,
};

'use strict';

const FIELD_LABELS = {
  fullName: 'Họ và tên',
  full_name: 'Họ và tên',
  email: 'Địa chỉ email',
  password: 'Mật khẩu',
  confirmPassword: 'Xác nhận mật khẩu',
  currentPassword: 'Mật khẩu hiện tại',
  newPassword: 'Mật khẩu mới',
  confirmNewPassword: 'Xác nhận mật khẩu mới',
  phone: 'Số điện thoại',
  preferredGenres: 'Thể loại yêu thích',
  subject: 'Chủ đề',
  message: 'Nội dung tin nhắn',
  adminReply: 'Nội dung phản hồi',
  status: 'Trạng thái',
  productId: 'Mã sách',
  product_id: 'Mã sách',
  productName: 'Tên sách',
  product_name: 'Tên sách',
  productType: 'Thể loại sách',
  product_type: 'Thể loại sách',
  author: 'Tác giả',
  publisher: 'Nhà xuất bản',
  publishYear: 'Năm xuất bản',
  isbn: 'Mã ISBN',
  description: 'Mô tả',
  pathImage: 'Ảnh bìa',
  tags: 'Từ khóa',
  buyLinks: 'Đường dẫn mua sách',
  rating: 'Đánh giá sao',
  comment: 'Bình luận',
  token: 'Mã xác thực',
  role: 'Vai trò',
  ids: 'Danh sách mục đã chọn',
};

function getFieldLabel(field) {
  if (!field) return 'Dữ liệu';
  const base = String(field).split('.')[0];
  return FIELD_LABELS[field] || FIELD_LABELS[base] || 'Dữ liệu';
}

function humanizeZodMessage(issue) {
  const raw = String(issue.message || '');
  const label = getFieldLabel(issue.path && issue.path.join('.'));

  if (raw.startsWith('Invalid input:') || raw.includes('received undefined')) {
    return `${label} không được để trống hoặc không đúng định dạng.`;
  }
  if (raw.startsWith('Too small:')) {
    return `${label} quá ngắn hoặc nhỏ hơn mức tối thiểu.`;
  }
  if (raw.startsWith('Too big:')) {
    return `${label} vượt quá giới hạn cho phép.`;
  }
  if (raw.startsWith('Invalid option:')) {
    return `${label} không hợp lệ.`;
  }
  return raw;
}

function humanizeSequelizeError(errItem) {
  const label = getFieldLabel(errItem.path);
  const raw = String(errItem.message || '');

  if (raw.includes('cannot be null')) {
    return `${label} không được để trống.`;
  }
  if (raw.includes('isEmail')) {
    return 'Địa chỉ email không đúng định dạng.';
  }
  if (raw.includes('Validation len')) {
    return `${label} không đúng độ dài cho phép.`;
  }
  if (raw.includes('must be unique')) {
    return `${label} đã tồn tại trong hệ thống.`;
  }
  if (/^[A-Za-z0-9_. ]+$/.test(raw)) {
    return `${label} không hợp lệ.`;
  }
  return raw;
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  let statusCode = err.statusCode || 500;
  let code = err.code || 'INTERNAL_ERROR';
  let message = err.message || 'Đã có lỗi xảy ra trên hệ thống';
  let details = err.details || null;

  // Lỗi Zod validation
  if (err.name === 'ZodError') {
    statusCode = 400;
    code = 'VALIDATION_ERROR';
    details = (err.issues || []).map((issue) => ({
      field: issue.path.join('.'),
      message: humanizeZodMessage(issue),
    }));
    message = details.length > 0 ? details[0].message : 'Dữ liệu nhập vào không hợp lệ.';
  }

  // Lỗi Sequelize
  if (err.name === 'SequelizeValidationError') {
    statusCode = 400;
    code = 'VALIDATION_ERROR';
    details = (err.errors || []).map((e) => ({
      field: e.path,
      message: humanizeSequelizeError(e),
    }));
    message = details.length > 0 ? details[0].message : 'Dữ liệu nhập vào không hợp lệ.';
  } else if (err.name === 'SequelizeUniqueConstraintError') {
    statusCode = 409;
    code = 'DUPLICATE_KEY';
    details = (err.errors || []).map((e) => ({
      field: e.path,
      message: `${getFieldLabel(e.path)} đã tồn tại trong hệ thống.`,
    }));
    message = details.length > 0 ? details[0].message : 'Dữ liệu đã tồn tại trong hệ thống.';
  } else if (err.name === 'SequelizeForeignKeyConstraintError') {
    statusCode = 409;
    code = 'FOREIGN_KEY_CONFLICT';
    message = 'Dữ liệu liên kết không hợp lệ hoặc đang được sử dụng.';
  }

  // Lỗi Multer (Upload)
  if (err.name === 'MulterError') {
    statusCode = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    code = err.code === 'LIMIT_FILE_SIZE' ? 'PAYLOAD_TOO_LARGE' : 'UPLOAD_ERROR';
    message =
      err.code === 'LIMIT_FILE_SIZE'
        ? 'Dung lượng tệp vượt quá giới hạn cho phép.'
        : 'Không thể tải tệp lên. Vui lòng kiểm tra định dạng tệp.';
  }

  // Log lỗi nội bộ 500 và không để lộ chi tiết kỹ thuật ra giao diện người dùng
  if (statusCode >= 500) {
    console.error('[Error]', err);
    if (!err.isOperational) {
      message = 'Hệ thống đang gặp sự cố tạm thời. Vui lòng thử lại sau.';
    }
  }

  // Định dạng phản hồi cho API hoặc request JSON
  const isApiRequest = req.originalUrl.startsWith('/api') || req.xhr || req.headers.accept?.includes('application/json');

  if (isApiRequest || !res.render) {
    return res.status(statusCode).json({
      success: false,
      error: {
        code,
        message,
        ...(details ? { details } : {}),
      },
    });
  }

  // Trang thông báo lỗi HTML
  try {
    return res.status(statusCode).render('errors/500', {
      statusCode,
      message,
    });
  } catch (_renderErr) {
    return res.status(statusCode).send(`<h1>Lỗi ${statusCode}</h1><p>${message}</p>`);
  }
}

module.exports = errorHandler;

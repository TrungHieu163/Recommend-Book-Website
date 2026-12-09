'use strict';

/**
 * mail.service.js — Gửi email thật qua SMTP (Nodemailer) cho đăng ký & quên mật khẩu
 */

const nodemailer = require('nodemailer');
const env = require('../config/env');

let cachedTransporter = null;

function isConfigured() {
  return Boolean(!env.isTest && env.mail && env.mail.host && env.mail.user && env.mail.pass);
}

function getTransporter() {
  if (!isConfigured()) return null;
  if (!cachedTransporter) {
    cachedTransporter = nodemailer.createTransport({
      host: env.mail.host,
      port: env.mail.port || 587,
      secure: Boolean(env.mail.secure),
      auth: {
        user: env.mail.user,
        pass: env.mail.pass,
      },
    });
  }
  return cachedTransporter;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function wrapEmailLayout(title, bodyHtml) {
  return `
    <div style="background:#faf7f2;padding:32px 16px;font-family:'Segoe UI',Roboto,Arial,sans-serif;color:#1c1917;">
      <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e6dfd2;border-radius:14px;overflow:hidden;">
        <div style="background:#1e4d3b;color:#faf7f2;padding:20px 24px;">
          <div style="font-size:20px;font-weight:700;letter-spacing:-0.01em;">BookWeb</div>
          <div style="font-size:12px;opacity:0.85;margin-top:2px;">${escapeHtml(title)}</div>
        </div>
        <div style="padding:24px;line-height:1.65;font-size:15px;">
          ${bodyHtml}
        </div>
        <div style="padding:16px 24px;background:#f3ede2;color:#6b655e;font-size:12px;text-align:center;">
          Email được gửi tự động từ hệ thống BookWeb. Vui lòng không trả lời email này.
        </div>
      </div>
    </div>
  `;
}

async function sendMail({ to, subject, text, html }) {
  const transporter = getTransporter();
  if (!transporter) {
    return { sent: false, reason: 'not_configured' };
  }

  try {
    const info = await transporter.sendMail({
      from: env.mail.from,
      to,
      subject,
      text,
      html,
    });
    return { sent: true, messageId: info.messageId };
  } catch (err) {
    console.warn(`[MailService] Không thể gửi email tới ${to}:`, err.message);
    return { sent: false, reason: 'error', error: err.message };
  }
}

async function sendWelcomeEmail({ to, fullName, baseUrl = 'http://localhost:3000' }) {
  const name = escapeHtml(fullName || 'bạn');
  const safeUrl = escapeHtml(baseUrl);

  return sendMail({
    to,
    subject: 'Chào mừng bạn đến với BookWeb!',
    text: `Xin chào ${fullName || 'bạn'},\n\nTài khoản BookWeb của bạn đã được đăng ký thành công với email ${to}.\nKhám phá kho sách ngay tại: ${baseUrl}\n\nTrân trọng,\nBookWeb`,
    html: wrapEmailLayout(
      'Đăng ký tài khoản thành công',
      `
        <p style="margin-top:0;">Xin chào <strong>${name}</strong>,</p>
        <p>Tài khoản của bạn tại <strong>BookWeb</strong> đã được tạo thành công. Bạn có thể lưu sách yêu thích, đánh giá sách và nhận gợi ý đọc sách cá nhân hóa.</p>
        <p style="margin:24px 0;">
          <a href="${safeUrl}" style="display:inline-block;background:#1e4d3b;color:#ffffff;text-decoration:none;padding:11px 22px;border-radius:999px;font-weight:600;font-size:14px;">
            Khám phá kho sách ngay
          </a>
        </p>
        <p style="color:#6b655e;font-size:13px;margin-bottom:0;">Nếu bạn không thực hiện đăng ký này, bạn có thể bỏ qua email này.</p>
      `,
    ),
  });
}

async function sendPasswordResetEmail({ to, fullName, resetUrl, expiresMinutes = 15 }) {
  const name = escapeHtml(fullName || 'bạn');
  const safeUrl = escapeHtml(resetUrl);

  return sendMail({
    to,
    subject: 'Đặt lại mật khẩu tài khoản BookWeb',
    text: `Xin chào ${fullName || 'bạn'},\n\nBạn vừa yêu cầu đặt lại mật khẩu cho tài khoản BookWeb.\nTruy cập liên kết sau (có hiệu lực trong ${expiresMinutes} phút):\n${resetUrl}\n\nNếu bạn không yêu cầu, hãy bỏ qua email này.\nBookWeb`,
    html: wrapEmailLayout(
      'Yêu cầu đặt lại mật khẩu',
      `
        <p style="margin-top:0;">Xin chào <strong>${name}</strong>,</p>
        <p>Chúng tôi nhận được yêu cầu đặt lại mật khẩu cho tài khoản gắn với email này. Nhấn vào nút bên dưới để tạo mật khẩu mới (liên kết có hiệu lực trong <strong>${expiresMinutes} phút</strong>):</p>
        <p style="margin:24px 0;">
          <a href="${safeUrl}" style="display:inline-block;background:#1e4d3b;color:#ffffff;text-decoration:none;padding:11px 22px;border-radius:999px;font-weight:600;font-size:14px;">
            Đặt lại mật khẩu
          </a>
        </p>
        <p style="font-size:12px;color:#6b655e;word-break:break-all;">Hoặc dán đường dẫn này vào trình duyệt:<br>${safeUrl}</p>
        <p style="color:#6b655e;font-size:13px;margin-bottom:0;">Nếu bạn không yêu cầu đổi mật khẩu, hãy bỏ qua email này — tài khoản của bạn vẫn an toàn.</p>
      `,
    ),
  });
}

async function sendOtpEmail({ to, purpose = 'register', code, fullName = '', expiresMinutes = 10 }) {
  const isReset = purpose === 'reset';
  const name = escapeHtml(fullName || 'bạn');
  const safeCode = escapeHtml(code);
  const subject = isReset
    ? `[BookWeb] Mã xác thực đặt lại mật khẩu: ${code}`
    : `[BookWeb] Mã xác thực đăng ký tài khoản: ${code}`;
  const headerSubtitle = isReset ? 'Xác thực đặt lại mật khẩu' : 'Xác thực email đăng ký';
  const actionText = isReset
    ? 'đặt lại mật khẩu tài khoản BookWeb'
    : 'hoàn tất đăng ký tài khoản tại BookWeb';

  return sendMail({
    to,
    subject,
    text: `Xin chào ${fullName || 'bạn'},\n\nMã xác thực (OTP) để ${actionText} của bạn là: ${code}\nMã có hiệu lực trong ${expiresMinutes} phút.\n\nNếu bạn không yêu cầu mã này, hãy bỏ qua email.\nBookWeb`,
    html: wrapEmailLayout(
      headerSubtitle,
      `
        <p style="margin-top:0;">Xin chào <strong>${name}</strong>,</p>
        <p>Sử dụng mã xác thực 6 chữ số bên dưới để ${actionText}:</p>
        <div style="margin:24px 0;text-align:center;">
          <span style="display:inline-block;background:#f3ede2;border:1px solid #d5cbb9;border-radius:12px;padding:14px 28px;font-family:Consolas,monospace;font-size:28px;font-weight:700;letter-spacing:8px;color:#1e4d3b;">
            ${safeCode}
          </span>
        </div>
        <p style="color:#6b655e;font-size:13px;">Mã có hiệu lực trong <strong>${expiresMinutes} phút</strong>. Tuyệt đối không chia sẻ mã này cho người khác.</p>
        <p style="color:#6b655e;font-size:13px;margin-bottom:0;">Nếu bạn không thực hiện yêu cầu này, hãy bỏ qua email này.</p>
      `,
    ),
  });
}

function resetTransporter() {
  cachedTransporter = null;
}

module.exports = {
  isConfigured,
  sendMail,
  sendWelcomeEmail,
  sendPasswordResetEmail,
  sendOtpEmail,
  resetTransporter,
};

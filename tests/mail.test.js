'use strict';

const nodemailer = require('nodemailer');
const env = require('../src/config/env');
const mailService = require('../src/services/mail.service');

describe('MailService (SMTP Nodemailer)', () => {
  const originalIsTest = env.isTest;
  const originalMail = { ...env.mail };

  afterEach(() => {
    env.isTest = originalIsTest;
    Object.assign(env.mail, originalMail);
    mailService.resetTransporter();
    jest.restoreAllMocks();
  });

  it('trả về { sent: false, reason: "not_configured" } khi thiếu cấu hình SMTP hoặc đang ở môi trường test', async () => {
    const res = await mailService.sendWelcomeEmail({
      to: 'reader@example.com',
      fullName: 'Độc giả',
    });
    expect(res).toEqual({ sent: false, reason: 'not_configured' });
  });

  it('gửi email chào mừng và email đặt lại mật khẩu khi đã cấu hình SMTP', async () => {
    env.isTest = false;
    env.mail.host = 'smtp.gmail.com';
    env.mail.port = 587;
    env.mail.secure = false;
    env.mail.user = 'sender@gmail.com';
    env.mail.pass = 'app-password-16ch';
    env.mail.from = '"BookWeb" <sender@gmail.com>';

    const sendMailMock = jest.fn().mockResolvedValue({ messageId: '<msg-123@bookweb>' });
    jest.spyOn(nodemailer, 'createTransport').mockReturnValue({ sendMail: sendMailMock });

    const welcomeRes = await mailService.sendWelcomeEmail({
      to: 'user@example.com',
      fullName: 'Nguyễn Văn A',
      baseUrl: 'http://localhost:3000',
    });
    expect(welcomeRes).toEqual({ sent: true, messageId: '<msg-123@bookweb>' });
    expect(sendMailMock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'user@example.com',
        subject: expect.stringContaining('BookWeb'),
      }),
    );

    const resetRes = await mailService.sendPasswordResetEmail({
      to: 'user@example.com',
      fullName: 'Nguyễn Văn A',
      resetUrl: 'http://localhost:3000/reset-password?token=abc123',
    });
    expect(resetRes.sent).toBe(true);
    expect(sendMailMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        to: 'user@example.com',
        html: expect.stringContaining('http://localhost:3000/reset-password?token=abc123'),
      }),
    );
  });
});

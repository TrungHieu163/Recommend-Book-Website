'use strict';

const otpService = require('../src/services/otp.service');
const authService = require('../src/services/auth.service');
const models = require('../src/models');

describe('OTP Verification & Old Password Reuse Guard', () => {
  afterEach(() => {
    otpService.clearAll();
    jest.restoreAllMocks();
  });

  it('tạo mã OTP 6 số, xác thực đúng và chỉ dùng được 1 lần khi consume=true', () => {
    const { code } = otpService.issueOtp({ purpose: 'register', email: 'User@Example.com' });
    expect(code).toMatch(/^\d{6}$/);

    expect(otpService.verifyOtp({ purpose: 'register', email: 'user@example.com', code })).toBe(true);
    expect(() => otpService.verifyOtp({ purpose: 'register', email: 'user@example.com', code })).toThrow('không tồn tại hoặc đã hết hạn');
  });

  it('từ chối mã OTP sai và khóa sau 5 lần nhập sai', () => {
    const { code } = otpService.issueOtp({ purpose: 'reset', email: 'a@example.com' });
    const wrongCode = code === '000000' ? '111111' : '000000';

    for (let i = 0; i < 4; i++) {
      expect(() => otpService.verifyOtp({ purpose: 'reset', email: 'a@example.com', code: wrongCode })).toThrow('không chính xác');
    }
    expect(() => otpService.verifyOtp({ purpose: 'reset', email: 'a@example.com', code: wrongCode })).toThrow('quá nhiều lần');
    // Sau khi bị khóa thì kể cả mã đúng cũng không còn hiệu lực
    expect(() => otpService.verifyOtp({ purpose: 'reset', email: 'a@example.com', code })).toThrow('không tồn tại hoặc đã hết hạn');
  });

  it('chặn đặt mật khẩu mới trùng mật khẩu cũ trong resetPasswordByEmail', async () => {
    const mockUser = {
      comparePassword: jest.fn().mockResolvedValue(true),
      update: jest.fn(),
    };
    jest.spyOn(models.User, 'scope').mockReturnValue({
      findOne: jest.fn().mockResolvedValue(mockUser),
    });

    await expect(
      authService.resetPasswordByEmail({ email: 'a@example.com', newPassword: 'OldPassword1' }),
    ).rejects.toThrow('Mật khẩu mới không được trùng với mật khẩu cũ');
    expect(mockUser.update).not.toHaveBeenCalled();
  });

  it('chặn đổi mật khẩu mới trùng mật khẩu cũ trong changePassword', async () => {
    const mockUser = {
      comparePassword: jest.fn().mockResolvedValue(true),
      update: jest.fn(),
    };
    jest.spyOn(models.User, 'scope').mockReturnValue({
      findByPk: jest.fn().mockResolvedValue(mockUser),
    });

    await expect(
      authService.changePassword({ userId: 1, currentPassword: 'OldPassword1', newPassword: 'OldPassword1' }),
    ).rejects.toThrow('Mật khẩu mới không được trùng với mật khẩu cũ');
    expect(mockUser.update).not.toHaveBeenCalled();
  });
});

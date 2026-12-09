'use strict';

/**
 * auth.schema.js — Schema kiểm chuẩn dữ liệu xác thực & tài khoản (C sở hữu, F12, F13, F16)
 */

const { z } = require('zod');

const registerSchema = z
  .object({
    fullName: z
      .string({ error: 'Vui lòng nhập họ và tên' })
      .trim()
      .min(2, 'Họ tên phải có ít nhất 2 ký tự')
      .max(100, 'Họ tên không được vượt quá 100 ký tự'),
    email: z
      .string({ error: 'Vui lòng nhập địa chỉ email' })
      .trim()
      .email('Định dạng email không hợp lệ')
      .max(255, 'Email tối đa 255 ký tự')
      .toLowerCase(),
    password: z
      .string({ error: 'Vui lòng nhập mật khẩu' })
      .min(8, 'Mật khẩu phải có ít nhất 8 ký tự')
      .max(100, 'Mật khẩu tối đa 100 ký tự')
      .regex(/^(?=.*[A-Za-z])(?=.*\d)/, 'Mật khẩu phải chứa cả chữ cái và chữ số'),
    confirmPassword: z.string({ error: 'Vui lòng xác nhận mật khẩu' }).min(1, 'Vui lòng xác nhận mật khẩu'),
    phone: z
      .string()
      .trim()
      .max(20, 'Số điện thoại tối đa 20 ký tự')
      .optional()
      .or(z.literal('')),
    preferredGenres: z
      .array(z.string().trim())
      .max(5, 'Chỉ được chọn tối đa 5 thể loại yêu thích')
      .optional()
      .default([]),
    otp: z
      .string()
      .trim()
      .regex(/^\d{6}$/, 'Mã xác thực email phải gồm đúng 6 chữ số')
      .optional()
      .or(z.literal('')),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: 'Mật khẩu xác nhận không khớp',
    path: ['confirmPassword'],
  });

const loginSchema = z.object({
  email: z
    .string({ error: 'Vui lòng nhập địa chỉ email' })
    .trim()
    .email('Định dạng email không hợp lệ')
    .toLowerCase(),
  password: z.string({ error: 'Vui lòng nhập mật khẩu' }).min(1, 'Vui lòng nhập mật khẩu'),
});

const changePasswordSchema = z
  .object({
    currentPassword: z
      .string({ error: 'Vui lòng nhập mật khẩu hiện tại' })
      .min(1, 'Vui lòng nhập mật khẩu hiện tại'),
    newPassword: z
      .string({ error: 'Vui lòng nhập mật khẩu mới' })
      .min(8, 'Mật khẩu mới phải có ít nhất 8 ký tự')
      .max(100, 'Mật khẩu tối đa 100 ký tự')
      .regex(/^(?=.*[A-Za-z])(?=.*\d)/, 'Mật khẩu mới phải chứa cả chữ và số'),
    confirmNewPassword: z.string({ error: 'Vui lòng xác nhận mật khẩu mới' }).min(1, 'Vui lòng xác nhận mật khẩu mới'),
  })
  .refine((data) => data.newPassword === data.confirmNewPassword, {
    message: 'Xác nhận mật khẩu mới không khớp',
    path: ['confirmNewPassword'],
  });

const updateProfileSchema = z.object({
  fullName: z
    .string({ error: 'Họ tên không hợp lệ' })
    .trim()
    .min(2, 'Họ tên phải có ít nhất 2 ký tự')
    .max(100, 'Họ tên không được vượt quá 100 ký tự')
    .optional(),
  phone: z
    .string()
    .trim()
    .max(20, 'Số điện thoại tối đa 20 ký tự')
    .optional()
    .or(z.literal('')),
  preferredGenres: z
    .array(z.string().trim())
    .max(5, 'Chỉ được chọn tối đa 5 thể loại yêu thích')
    .optional(),
});

const forgotPasswordSchema = z.object({
  email: z
    .string({ error: 'Vui lòng nhập địa chỉ email' })
    .trim()
    .email('Định dạng email không hợp lệ')
    .toLowerCase(),
});

const resetPasswordSchema = z
  .object({
    token: z.string({ error: 'Mã xác thực không hợp lệ' }).min(1, 'Mã xác thực không hợp lệ'),
    newPassword: z
      .string({ error: 'Vui lòng nhập mật khẩu mới' })
      .min(8, 'Mật khẩu mới phải có ít nhất 8 ký tự')
      .max(100, 'Mật khẩu tối đa 100 ký tự')
      .regex(/^(?=.*[A-Za-z])(?=.*\d)/, 'Mật khẩu mới phải chứa cả chữ và số'),
    confirmNewPassword: z.string({ error: 'Vui lòng xác nhận mật khẩu mới' }).min(1, 'Vui lòng xác nhận mật khẩu mới'),
  })
  .refine((data) => data.newPassword === data.confirmNewPassword, {
    message: 'Xác nhận mật khẩu mới không khớp',
    path: ['confirmNewPassword'],
  });

const resetPasswordByOtpSchema = z
  .object({
    email: z
      .string({ error: 'Vui lòng nhập địa chỉ email' })
      .trim()
      .email('Định dạng email không hợp lệ')
      .toLowerCase(),
    otp: z
      .string({ error: 'Vui lòng nhập mã xác thực 6 chữ số' })
      .trim()
      .regex(/^\d{6}$/, 'Mã xác thực phải gồm đúng 6 chữ số'),
    newPassword: z
      .string({ error: 'Vui lòng nhập mật khẩu mới' })
      .min(8, 'Mật khẩu mới phải có ít nhất 8 ký tự')
      .max(100, 'Mật khẩu tối đa 100 ký tự')
      .regex(/^(?=.*[A-Za-z])(?=.*\d)/, 'Mật khẩu mới phải chứa cả chữ và số'),
    confirmNewPassword: z.string({ error: 'Vui lòng xác nhận mật khẩu mới' }).min(1, 'Vui lòng xác nhận mật khẩu mới'),
  })
  .refine((data) => data.newPassword === data.confirmNewPassword, {
    message: 'Xác nhận mật khẩu mới không khớp',
    path: ['confirmNewPassword'],
  });

module.exports = {
  registerSchema,
  loginSchema,
  changePasswordSchema,
  updateProfileSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  resetPasswordByOtpSchema,
};

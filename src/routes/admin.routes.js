'use strict';

/**
 * admin.routes.js — API routes cho quản trị: Dashboard stats & User management
 */

const express = require('express');
const router = express.Router();
const adminController = require('../controllers/admin.controller');
const { requireAdmin } = require('../middlewares/auth');

// Bảo vệ tất cả các route trong /api/admin/*
router.use(requireAdmin);

// GET /api/admin/stats — Thống kê tổng quan
router.get('/stats', adminController.getStats);

// GET /api/admin/users — Danh sách người dùng (phân trang, tìm kiếm, lọc)
router.get('/users', adminController.getUsers);

// PATCH /api/admin/users/:id — Cập nhật vai trò / trạng thái khóa
router.patch('/users/:id', adminController.updateUser);

// DELETE /api/admin/users/:id — Xóa người dùng
router.delete('/users/:id', adminController.deleteUser);

// GET /api/admin/logs — Xem nhật ký truy cập (Access Log)
router.get('/logs', adminController.getAccessLogs);

// GET /api/admin/logs/download — Tải file access.log
router.get('/logs/download', adminController.downloadAccessLogs);

// DELETE /api/admin/logs — Xóa nhật ký truy cập
router.delete('/logs', adminController.clearAccessLogs);

module.exports = router;

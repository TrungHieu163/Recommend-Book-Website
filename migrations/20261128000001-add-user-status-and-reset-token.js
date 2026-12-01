'use strict';

/**
 * Migration bổ sung trạng thái tài khoản (is_active) và token đặt lại mật khẩu cho bảng users
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('users', 'is_active', {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    });
    await queryInterface.addColumn('users', 'reset_token_hash', {
      type: Sequelize.STRING(128),
      allowNull: true,
    });
    await queryInterface.addColumn('users', 'reset_token_expires', {
      type: Sequelize.DATE,
      allowNull: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('users', 'reset_token_expires');
    await queryInterface.removeColumn('users', 'reset_token_hash');
    await queryInterface.removeColumn('users', 'is_active');
  },
};

'use strict';

/**
 * Migration thêm cột user_seen_reply vào bảng contacts để báo hiệu khi admin phản hồi
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('contacts', 'user_seen_reply', {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('contacts', 'user_seen_reply');
  },
};

'use strict';

/**
 * Migration bổ sung nội dung phản hồi của admin vào bảng contacts
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('contacts', 'admin_reply', {
      type: Sequelize.TEXT,
      allowNull: true,
    });
    await queryInterface.addColumn('contacts', 'replied_at', {
      type: Sequelize.DATE,
      allowNull: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('contacts', 'replied_at');
    await queryInterface.removeColumn('contacts', 'admin_reply');
  },
};

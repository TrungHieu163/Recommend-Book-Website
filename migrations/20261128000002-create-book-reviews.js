'use strict';

/**
 * Migration tạo bảng book_reviews — Đánh giá & bình luận công khai trên trang chi tiết sách
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable(
      'book_reviews',
      {
        id: {
          type: Sequelize.INTEGER.UNSIGNED,
          autoIncrement: true,
          primaryKey: true,
          allowNull: false,
        },
        book_id: {
          type: Sequelize.INTEGER.UNSIGNED,
          allowNull: false,
          references: {
            model: 'books',
            key: 'id',
          },
          onDelete: 'CASCADE',
          onUpdate: 'CASCADE',
        },
        user_id: {
          type: Sequelize.INTEGER.UNSIGNED,
          allowNull: false,
          references: {
            model: 'users',
            key: 'id',
          },
          onDelete: 'CASCADE',
          onUpdate: 'CASCADE',
        },
        rating: {
          type: Sequelize.TINYINT.UNSIGNED,
          allowNull: false,
        },
        comment: {
          type: Sequelize.TEXT,
          allowNull: true,
        },
        create_date: {
          type: Sequelize.DATE,
          allowNull: false,
          defaultValue: Sequelize.fn('NOW'),
        },
        update_date: {
          type: Sequelize.DATE,
          allowNull: false,
          defaultValue: Sequelize.fn('NOW'),
        },
      },
      {
        charset: 'utf8mb4',
        collate: 'utf8mb4_unicode_ci',
      },
    );

    await queryInterface.addIndex('book_reviews', ['user_id', 'book_id'], {
      unique: true,
      name: 'uk_book_reviews_user_book',
    });
    await queryInterface.addIndex('book_reviews', ['book_id'], {
      name: 'idx_book_reviews_book_id',
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('book_reviews');
  },
};

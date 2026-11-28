'use strict';

const { Model } = require('sequelize');

/**
 * BookReview.js — Model Đánh giá & Bình luận công khai cho sách
 */
class BookReview extends Model {
  static associate(models) {
    if (models.User) {
      this.belongsTo(models.User, {
        foreignKey: 'userId',
        as: 'user',
        onDelete: 'CASCADE',
      });
    }
    if (models.Book) {
      this.belongsTo(models.Book, {
        foreignKey: 'bookId',
        as: 'book',
        onDelete: 'CASCADE',
      });
    }
  }

  static initModel(sequelize, DataTypes) {
    return this.init(
      {
        id: {
          type: DataTypes.INTEGER.UNSIGNED,
          autoIncrement: true,
          primaryKey: true,
          allowNull: false,
        },
        bookId: {
          type: DataTypes.INTEGER.UNSIGNED,
          allowNull: false,
          field: 'book_id',
        },
        userId: {
          type: DataTypes.INTEGER.UNSIGNED,
          allowNull: false,
          field: 'user_id',
        },
        rating: {
          type: DataTypes.TINYINT.UNSIGNED,
          allowNull: false,
          validate: {
            min: 1,
            max: 5,
          },
        },
        comment: {
          type: DataTypes.TEXT,
          allowNull: true,
        },
        createDate: {
          type: DataTypes.DATE,
          allowNull: false,
          defaultValue: DataTypes.NOW,
          field: 'create_date',
        },
        updateDate: {
          type: DataTypes.DATE,
          allowNull: false,
          defaultValue: DataTypes.NOW,
          field: 'update_date',
        },
      },
      {
        sequelize,
        modelName: 'BookReview',
        tableName: 'book_reviews',
        timestamps: true,
        createdAt: 'createDate',
        updatedAt: 'updateDate',
        underscored: true,
      },
    );
  }
}

module.exports = BookReview;

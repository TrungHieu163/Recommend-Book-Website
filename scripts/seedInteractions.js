'use strict';

/**
 * scripts/seedInteractions.js — Tạo dữ liệu mẫu Người dùng, Lượt thích (Favorites) và Đánh giá (BookReviews)
 * Giúp có số liệu thực tế cho BXH /admin và thuật toán đề xuất (RecommendService).
 * An toàn chạy lại nhiều lần (Idempotent: không tạo trùng user/favorite/review).
 *
 * Chạy: npm run seed:interactions
 */

const bcrypt = require('bcryptjs');
const models = require('../src/models');
const { sequelize } = models;

const DEMO_USERS = [
  { fullName: 'Minh Anh', email: 'minhanh.demo@bookweb.local', preferredGenres: ['Tâm lý', 'Kỹ năng sống'] },
  { fullName: 'Hoàng Nam', email: 'hoangnam.demo@bookweb.local', preferredGenres: ['Công nghệ', 'Khoa học'] },
  { fullName: 'Thu Thảo', email: 'thuthao.demo@bookweb.local', preferredGenres: ['Văn học', 'Tâm lý'] },
  { fullName: 'Gia Huy', email: 'giahuy.demo@bookweb.local', preferredGenres: ['Kinh tế', 'Kỹ năng sống'] },
  { fullName: 'Khánh Linh', email: 'khanhlinh.demo@bookweb.local', preferredGenres: ['Ngoại ngữ', 'Kỹ năng sống'] },
  { fullName: 'Đức Mạnh', email: 'ducmanh.demo@bookweb.local', preferredGenres: ['Lịch sử', 'Văn học'] },
  { fullName: 'Bảo Ngọc', email: 'baongoc.demo@bookweb.local', preferredGenres: ['Thiếu nhi', 'Truyện tranh'] },
  { fullName: 'Tuấn Kiệt', email: 'tuankiet.demo@bookweb.local', preferredGenres: ['Công nghệ', 'Kinh tế'] },
  { fullName: 'Thanh Hà', email: 'thanhha.demo@bookweb.local', preferredGenres: ['Tâm lý', 'Văn học'] },
  { fullName: 'Quốc Bảo', email: 'quocbao.demo@bookweb.local', preferredGenres: ['Khoa học', 'Lịch sử'] },
  { fullName: 'Phương Vy', email: 'phuongvy.demo@bookweb.local', preferredGenres: ['Truyện tranh', 'Văn học'] },
  { fullName: 'Trung Hiếu', email: 'trunghieu.demo@bookweb.local', preferredGenres: ['Công nghệ', 'Kỹ năng sống'] },
  { fullName: 'Lan Hương', email: 'lanhuong.demo@bookweb.local', preferredGenres: ['Ngoại ngữ', 'Tâm lý'] },
  { fullName: 'Anh Khoa', email: 'anhkhoa.demo@bookweb.local', preferredGenres: ['Kinh tế', 'Lịch sử'] },
  { fullName: 'Ngọc Diệp', email: 'ngocdiep.demo@bookweb.local', preferredGenres: ['Thiếu nhi', 'Kỹ năng sống'] },
  { fullName: 'Văn Long', email: 'vanlong.demo@bookweb.local', preferredGenres: ['Khoa học', 'Công nghệ'] },
];

const REVIEW_COMMENTS = {
  5: [
    'Cuốn sách rất hay, nội dung sâu sắc và dễ áp dụng vào thực tế.',
    'Đọc một mạch không rời mắt, xứng đáng nằm trong tủ sách gối đầu giường.',
    'Kiến thức trình bày logic, ví dụ gần gũi, rất đáng tiền mua.',
    'Mình đã đọc lại lần thứ hai mà vẫn thấy nhiều góc nhìn mới mẻ.',
    'Rất phù hợp cho người mới tìm hiểu chủ đề này, giọng văn cuốn hút.',
  ],
  4: [
    'Nội dung ổn, nhiều ý tưởng thực tế dù một vài chương hơi dài.',
    'Sách viết dễ hiểu, trình bày rõ ràng, rất hữu ích cho công việc và học tập.',
    'Khá hay, giúp mình thay đổi nhiều thói quen tư duy tích cực hơn.',
    'Chất lượng nội dung tốt, đáng đọc vào cuối tuần.',
  ],
  3: [
    'Nội dung ở mức ổn, phù hợp để đọc tham khảo thêm.',
    'Một số phần hơi lý thuyết nhưng nhìn chung vẫn có điểm hữu ích.',
  ],
};

function pickFromArray(arr, seedIndex) {
  return arr[seedIndex % arr.length];
}

async function seedInteractions() {
  console.info('[SeedInteractions] Bắt đầu tạo dữ liệu tương tác mẫu...');

  await sequelize.authenticate();

  const allBooks = await models.Book.findAll({
    attributes: ['id', 'productId', 'productName', 'productType'],
    order: [['id', 'ASC']],
    raw: true,
  });

  if (allBooks.length === 0) {
    console.warn('[SeedInteractions] Kho sách đang trống. Hãy chạy npm run seed trước.');
    process.exit(0);
  }

  // Gom sách theo thể loại để mỗi user chọn sách bám sát gu đọc + 1 số sách hot chung
  const booksByGenre = new Map();
  for (const b of allBooks) {
    if (!booksByGenre.has(b.productType)) {
      booksByGenre.set(b.productType, []);
    }
    booksByGenre.get(b.productType).push(b);
  }

  // Chọn ~18 cuốn nổi bật rải đều các thể loại để tạo BXH rõ rệt (nhiều lượt thích/đánh giá)
  const featuredBooks = [];
  for (const [, list] of booksByGenre.entries()) {
    featuredBooks.push(...list.slice(0, 2));
  }

  const demoPasswordHash = await bcrypt.hash('Demo@123456', 10);
  const createdUsers = [];

  for (const profile of DEMO_USERS) {
    const [user] = await models.User.findOrCreate({
      where: { email: profile.email },
      defaults: {
        fullName: profile.fullName,
        email: profile.email,
        passwordHash: demoPasswordHash,
        role: 'user',
        preferredGenres: profile.preferredGenres,
      },
    });
    createdUsers.push({ user, preferredGenres: profile.preferredGenres });
  }

  let addedFavorites = 0;
  let addedReviews = 0;

  for (let uIdx = 0; uIdx < createdUsers.length; uIdx++) {
    const { user, preferredGenres } = createdUsers[uIdx];
    const selectedBooks = new Map();

    // 1. Mỗi user thích 6 cuốn đúng thể loại quan tâm
    for (const genre of preferredGenres) {
      const pool = booksByGenre.get(genre) || [];
      for (let k = 0; k < Math.min(3, pool.length); k++) {
        const book = pool[(uIdx * 3 + k) % pool.length];
        selectedBooks.set(book.id, { book, rating: (uIdx + k) % 4 === 0 ? 4 : 5 });
      }
    }

    // 2. Thêm 3-4 cuốn nổi bật chung để tạo độ chụm cho BXH sách được yêu thích / đánh giá nhiều
    for (let f = 0; f < Math.min(4, featuredBooks.length); f++) {
      const book = featuredBooks[(uIdx * 2 + f) % featuredBooks.length];
      if (!selectedBooks.has(book.id)) {
        const rating = (uIdx + f) % 5 === 0 ? 3 : (uIdx + f) % 2 === 0 ? 5 : 4;
        selectedBooks.set(book.id, { book, rating });
      }
    }

    // Ghi Favorites (idempotent)
    for (const { book, rating } of selectedBooks.values()) {
      const [, created] = await models.Favorite.findOrCreate({
        where: { userId: user.id, bookId: book.id },
        defaults: {
          userId: user.id,
          bookId: book.id,
          rating,
        },
      });
      if (created) addedFavorites++;
    }

    // Ghi BookReviews cho 5 cuốn đầu trong danh sách yêu thích của mỗi user (idempotent)
    const reviewTargets = Array.from(selectedBooks.values()).slice(0, 5);
    for (let rIdx = 0; rIdx < reviewTargets.length; rIdx++) {
      const { book, rating } = reviewTargets[rIdx];
      const existingReview = await models.BookReview.findOne({
        where: { userId: user.id, bookId: book.id },
      });

      if (!existingReview) {
        const comments = REVIEW_COMMENTS[rating] || REVIEW_COMMENTS[4];
        await models.BookReview.create({
          userId: user.id,
          bookId: book.id,
          rating,
          comment: pickFromArray(comments, uIdx + rIdx),
        });
        addedReviews++;
      }
    }
  }

  console.info(
    `[SeedInteractions] Hoàn tất: ${createdUsers.length} user mẫu | +${addedFavorites} lượt thích | +${addedReviews} đánh giá.`,
  );
  console.info('[SeedInteractions] Mật khẩu chung các tài khoản mẫu (*.demo@bookweb.local): Demo@123456');

  await sequelize.close();
  process.exit(0);
}

if (require.main === module) {
  seedInteractions().catch((err) => {
    console.error('[SeedInteractions] Lỗi:', err);
    process.exit(1);
  });
}

module.exports = { seedInteractions };

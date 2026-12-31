'use strict';

/**
 * scripts/seedInteractions.js — Tạo dữ liệu mẫu Người dùng, Lượt thích (Favorites) và Đánh giá (BookReviews)
 * chân thực (bình luận theo từng thể loại & số sao, thời gian rải tự nhiên 90 ngày, phân bố độ hot thực tế).
 * An toàn chạy lại nhiều lần (Idempotent: không tạo trùng user/favorite/review).
 *
 * Chạy: npm run seed:interactions (hoặc node scripts/seedInteractions.js)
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
  { fullName: 'Hải Yến', email: 'haiyen.demo@bookweb.local', preferredGenres: ['Văn học', 'Lịch sử'] },
  { fullName: 'Quang Minh', email: 'quangminh.demo@bookweb.local', preferredGenres: ['Công nghệ', 'Truyện tranh'] },
  { fullName: 'Thùy Dương', email: 'thuyduong.demo@bookweb.local', preferredGenres: ['Tâm lý', 'Thiếu nhi'] },
  { fullName: 'Mạnh Dũng', email: 'manhdung.demo@bookweb.local', preferredGenres: ['Kinh tế', 'Khoa học'] },
  { fullName: 'Nhật Hạ', email: 'nhatha.demo@bookweb.local', preferredGenres: ['Văn học', 'Ngoại ngữ'] },
  { fullName: 'Hữu Phước', email: 'huuphuoc.demo@bookweb.local', preferredGenres: ['Lịch sử', 'Kinh tế'] },
  { fullName: 'Kim Ngân', email: 'kimngan.demo@bookweb.local', preferredGenres: ['Kỹ năng sống', 'Kinh tế'] },
  { fullName: 'Trọng Nghĩa', email: 'trongnghia.demo@bookweb.local', preferredGenres: ['Truyện tranh', 'Khoa học'] },
  { fullName: 'Mai Phương', email: 'maiphuong.demo@bookweb.local', preferredGenres: ['Thiếu nhi', 'Ngoại ngữ'] },
  { fullName: 'Thành Đạt', email: 'thanhdat.demo@bookweb.local', preferredGenres: ['Công nghệ', 'Kỹ năng sống'] },
  { fullName: 'Yến Nhi', email: 'yennhi.demo@bookweb.local', preferredGenres: ['Văn học', 'Truyện tranh'] },
  { fullName: 'Việt Hoàng', email: 'viethoang.demo@bookweb.local', preferredGenres: ['Kinh tế', 'Tâm lý'] },
  { fullName: 'Bích Trâm', email: 'bichtram.demo@bookweb.local', preferredGenres: ['Tâm lý', 'Kỹ năng sống'] },
  { fullName: 'Hồng Sơn', email: 'hongson.demo@bookweb.local', preferredGenres: ['Lịch sử', 'Khoa học'] },
  { fullName: 'Khả Hân', email: 'khahan.demo@bookweb.local', preferredGenres: ['Ngoại ngữ', 'Văn học'] },
  { fullName: 'Đình Khôi', email: 'dinhkhoi.demo@bookweb.local', preferredGenres: ['Công nghệ', 'Khoa học'] },
  { fullName: 'Tuyết Mai', email: 'tuyetmai.demo@bookweb.local', preferredGenres: ['Thiếu nhi', 'Tâm lý'] },
  { fullName: 'Chí Công', email: 'chicong.demo@bookweb.local', preferredGenres: ['Kinh tế', 'Kỹ năng sống'] },
  { fullName: 'Ngọc Ánh', email: 'ngocanh.demo@bookweb.local', preferredGenres: ['Văn học', 'Tâm lý'] },
  { fullName: 'Minh Triết', email: 'minhtriet.demo@bookweb.local', preferredGenres: ['Khoa học', 'Tâm lý'] },
  { fullName: 'Thảo Nguyên', email: 'thaonguyen.demo@bookweb.local', preferredGenres: ['Truyện tranh', 'Thiếu nhi'] },
  { fullName: 'Xuân Bách', email: 'xuanbach.demo@bookweb.local', preferredGenres: ['Lịch sử', 'Văn học'] },
  { fullName: 'Hoài Thương', email: 'hoaithuong.demo@bookweb.local', preferredGenres: ['Ngoại ngữ', 'Kinh tế'] },
  { fullName: 'Tiến Đạt', email: 'tiendat.demo@bookweb.local', preferredGenres: ['Công nghệ', 'Lịch sử'] },
  { fullName: 'Tú Uyên', email: 'tuuyen.demo@bookweb.local', preferredGenres: ['Văn học', 'Kỹ năng sống'] },
  { fullName: 'Phúc Thịnh', email: 'phucthinh.demo@bookweb.local', preferredGenres: ['Kinh tế', 'Công nghệ'] },
  { fullName: 'Diệu Linh', email: 'dieulinh.demo@bookweb.local', preferredGenres: ['Tâm lý', 'Ngoại ngữ'] },
  { fullName: 'Anh Tuấn', email: 'anhtuan.demo@bookweb.local', preferredGenres: ['Truyện tranh', 'Kỹ năng sống'] },
  { fullName: 'Cẩm Tú', email: 'camtu.demo@bookweb.local', preferredGenres: ['Thiếu nhi', 'Văn học'] },
];

// Bình luận tự nhiên phân hóa theo từng thể loại & mức sao
const GENRE_COMMENTS = {
  'Văn học': {
    5: [
      'Văn phong mượt mà, đọc xong vẫn còn dư âm rất lâu. Đúng kiểu tác phẩm đáng đọc lại nhiều lần.',
      'Cốt truyện cuốn hút từ những trang đầu, nhân vật được xây dựng có chiều sâu và rất đời.',
      'Dịch thuật trau chuốt, giữ được nhịp cảm xúc tự nhiên. Mình đọc một mạch hết cuối tuần.',
      'Tác phẩm giàu cảm xúc, nhiều đoạn khiến mình phải dừng lại suy ngẫm khá lâu.',
    ],
    4: [
      'Nội dung hay, cảm xúc nhẹ nhàng và dễ đồng cảm. Đoạn giữa hơi chậm một chút nhưng kết rất trọn vẹn.',
      'Câu chuyện có nhiều tình tiết bất ngờ, đọc thư giãn buổi tối rất ổn.',
      'Giọng văn gần gũi, dễ đọc, phù hợp với người thích dòng tiểu thuyết giàu nội tâm.',
    ],
    3: [
      'Ý tưởng câu chuyện ổn nhưng nhịp truyện hơi dàn trải ở vài chương đầu.',
      'Đọc giải trí nhẹ nhàng thì được, tuy nhiên chưa tạo được cao trào mạnh như mình kỳ vọng.',
    ],
    2: [
      'Gu cá nhân mình không hợp lối kể chuyện chậm kiểu này lắm, đọc hơi khó vào nhịp.',
    ],
  },
  'Truyện tranh': {
    5: [
      'Nét vẽ đẹp và chi tiết, nhịp truyện cực cuốn. Đọc tập nào cũng thấy hóng tập tiếp theo!',
      'Bản in rõ nét, giấy đẹp, lời thoại dịch tự nhiên và hài hước đúng chất manga gốc.',
      'Tình tiết gay cấn, tạo hình nhân vật ấn tượng, rất đáng để sưu tầm trọn bộ.',
    ],
    4: [
      'Truyện giải trí rất tốt, vừa hài hước vừa có những đoạn cảm động bất ngờ.',
      'Nét vẽ ổn áp, cốt truyện dễ theo dõi, phù hợp đọc xả stress sau giờ học/làm việc.',
    ],
    3: [
      'Nội dung ở mức ổn, vài đoạn chuyển cảnh hơi nhanh nhưng tổng thể vẫn dễ thương.',
    ],
    2: [
      'Tập này diễn biến hơi ngắn, cảm giác chưa giải quyết được nhiều tình tiết chính.',
    ],
  },
  'Công nghệ': {
    5: [
      'Kiến thức trình bày hệ thống, ví dụ thực hành rõ ràng và sát với dự án thực tế.',
      'Rất hữu ích cho cả người mới lẫn người đã đi làm muốn củng cố lại nền tảng tư duy kỹ thuật.',
      'Tác giả giải thích các khái niệm phức tạp theo cách cực kỳ dễ hiểu, không bị nặng lý thuyết suông.',
    ],
    4: [
      'Nội dung thực tế, nhiều mẹo hay áp dụng ngay vào công việc hàng ngày được.',
      'Bố cục mạch lạc, có ví dụ minh họa cụ thể. Nếu có thêm bài tập nâng cao cuối chương thì tuyệt hơn nữa.',
    ],
    3: [
      'Sách tổng quan kiến thức khá ổn, nhưng một vài phần đã hơi cũ so với phiên bản công cụ mới.',
    ],
    2: [
      'Phần giải thích hơi ngắn gọn, người hoàn toàn mới có thể sẽ cần tra cứu thêm bên ngoài.',
    ],
  },
  'Kinh tế': {
    5: [
      'Góc nhìn sắc bén về tài chính và quản trị, nhiều bài học thực chiến rất đáng suy ngẫm.',
      'Sách giúp mình thay đổi hẳn cách nhìn về quản lý dòng tiền và đầu tư dài hạn.',
      'Dẫn chứng thực tế phong phú, không hô hào sáo rỗng mà đi thẳng vào bản chất vấn đề.',
    ],
    4: [
      'Nhiều ý tưởng kinh doanh hay và dễ liên hệ với bối cảnh hiện nay. Đáng đọc cho người đi làm.',
      'Trình bày logic, dễ nắm bắt kể cả với người không chuyên về tài chính - kinh tế.',
    ],
    3: [
      'Một số ví dụ chủ yếu lấy từ thị trường Mỹ nên khi áp dụng ở Việt Nam cần tự điều chỉnh thêm.',
    ],
    2: [
      'Nội dung hơi lặp lại ý ở các chương sau, có thể tóm gọn hơn.',
    ],
  },
  'Kỹ năng sống': {
    5: [
      'Rất thực tế, có từng bước nhỏ để áp dụng ngay vào thói quen sinh hoạt và công việc mỗi ngày.',
      'Đọc xong thấy có thêm động lực rõ rệt, giọng văn gần gũi chứ không kiểu dạy đời.',
      'Cuốn sách gối đầu giường đúng nghĩa, mỗi lần mất phương hướng mở ra đọc lại đều thấy sáng ra.',
    ],
    4: [
      'Nhiều lời khuyên thiết thực cho người trẻ và dân công sở, dễ đọc và dễ ghi chú lại.',
      'Nội dung tích cực, ví dụ gần gũi, giúp mình cải thiện khá nhiều cách quản lý thời gian.',
    ],
    3: [
      'Thông điệp tốt nhưng một số ý khá quen thuộc nếu bạn đã đọc nhiều sách self-help trước đó.',
    ],
    2: [
      'Cảm giác hơi lý thuyết ở một vài chương, cần nhiều ví dụ thực tế hơn.',
    ],
  },
  'Tâm lý': {
    5: [
      'Đọc như có người đang lắng nghe và gọi tên đúng những cảm xúc mình từng trải qua, rất chữa lành.',
      'Phân tích tâm lý sâu sắc nhưng cách diễn đạt lại vô cùng dịu dàng, dễ tiếp nhận.',
      'Giúp mình hiểu bản thân và học cách đối diện với áp lực, lo âu một cách bình tĩnh hơn.',
    ],
    4: [
      'Nhiều góc nhìn mới mẻ về hành vi con người, đọc vừa cuốn vừa rút ra được nhiều điều cho các mối quan hệ.',
      'Sách nhẹ nhàng, phù hợp đọc chậm vào buổi tối để thư giãn đầu óc.',
    ],
    3: [
      'Nội dung khá hay, tuy nhiên một vài thuật ngữ tâm lý học hơi chuyên sâu nên đọc phải chậm lại.',
    ],
    2: [
      'Hơi thiên về trải nghiệm cá nhân của tác giả hơn là phân tích khoa học.',
    ],
  },
  'Khoa học': {
    5: [
      'Mở mang tầm mắt thực sự! Những kiến thức khoa học tưởng chừng khô khan lại được kể đầy mê hoặc.',
      'Tác giả dẫn dắt rất thông minh, đọc xong thấy thế giới tự nhiên và vũ trụ thú vị hơn hẳn.',
      'Thông tin chính xác, có chiều sâu nhưng vẫn đủ gần gũi cho độc giả đại chúng.',
    ],
    4: [
      'Nhiều phát hiện khoa học thú vị, trình bày trực quan và dễ hình dung.',
      'Sách rất kích thích trí tò mò, đọc giải trí mà vẫn học thêm được khối kiến thức hay.',
    ],
    3: [
      'Kiến thức bổ ích nhưng vài chương có nhiều thuật ngữ chuyên ngành hơi khó nuốt.',
    ],
    2: [
      'Hơi nặng kiến thức hàn lâm so với mức độ đọc phổ thông mình mong đợi.',
    ],
  },
  'Lịch sử': {
    5: [
      'Tư liệu phong phú, góc nhìn khách quan và giàu chiều sâu. Đọc cuốn như xem một bộ phim tài liệu sống động.',
      'Giúp mình xâu chuỗi lại nhiều giai đoạn lịch sử quan trọng một cách rõ ràng, dễ nhớ.',
      'Công trình biên soạn công phu, rất đáng có trên kệ sách gia đình.',
    ],
    4: [
      'Cách kể chuyện lịch sử hấp dẫn, không bị khô cứng như sách giáo khoa.',
      'Nhiều chi tiết khảo cứu thú vị mà trước giờ mình chưa từng biết tới.',
    ],
    3: [
      'Nội dung chuẩn xác và nghiêm túc, nhưng chữ hơi dày nên cần kiên nhẫn đọc từng phần.',
    ],
    2: [
      'Trình bày hơi nặng tính niên biểu, ít hình ảnh hoặc bản đồ minh họa đi kèm.',
    ],
  },
  'Thiếu nhi': {
    5: [
      'Bé nhà mình mê tít, tối nào trước khi đi ngủ cũng đòi đọc cùng. Minh họa tươi sáng, nội dung nhân văn.',
      'Câu chuyện hồn nhiên, trong trẻo và lồng ghép bài học giáo dục rất khéo léo cho trẻ nhỏ.',
      'Sách đẹp từ hình thức đến nội dung, rất thích hợp làm quà tặng cho các bé.',
    ],
    4: [
      'Nội dung dễ thương, chữ to rõ ràng giúp bé tập đọc rất tốt.',
      'Màu sắc bắt mắt, câu chuyện ngắn gọn vừa sức tập trung của trẻ.',
    ],
    3: [
      'Tranh đẹp nhưng nội dung hơi ngắn, bé đọc 10 phút là hết cả cuốn.',
    ],
    2: [
      'Phù hợp với bé nhỏ tuổi hơn, bé nhà mình lớn hơn chút nên thấy hơi đơn giản.',
    ],
  },
  'Ngoại ngữ': {
    5: [
      'Bài học chia lộ trình rõ ràng, giải thích ngữ pháp dễ hiểu và có nhiều ví dụ giao tiếp thực tế.',
      'Rất phù hợp cho người tự học ở nhà, trình bày khoa học giúp nhớ từ vựng lâu hơn.',
      'Mình ôn thi theo cuốn này thấy tiến bộ rõ rệt phần đọc hiểu và cấu trúc câu.',
    ],
    4: [
      'Nội dung bám sát thực tế, bài tập luyện tập đa dạng và có đáp án đối chiếu tiện lợi.',
      'Bố cục thoáng, dễ tra cứu lại khi cần ôn tập nhanh.',
    ],
    3: [
      'Sách ổn cho mức cơ bản, bạn nào muốn luyện nâng cao sẽ cần mua thêm sách bài tập chuyên sâu.',
    ],
    2: [
      'Phần giải thích một số mẫu câu hơi vắn tắt, người mới bắt đầu hoàn toàn có thể hơi bỡ ngỡ.',
    ],
  },
};

const DEFAULT_COMMENTS = GENRE_COMMENTS['Kỹ năng sống'];

// Bộ sinh số giả ngẫu nhiên có seed cố định để kết quả tái lập được và tự nhiên
function seededHash(a, b) {
  let x = ((a * 2654435761) ^ (b * 2246822519)) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 2246822507) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 3266489909) >>> 0;
  return (x ^ (x >>> 16)) >>> 0;
}

function pickFromArray(arr, seed) {
  return arr[seed % arr.length];
}

function randomPastDate(seed, maxDaysAgo = 90) {
  const daysAgo = (seed % maxDaysAgo) + 1;
  const hoursOffset = (seed >>> 7) % 24;
  const minutesOffset = (seed >>> 12) % 60;
  const ms = Date.now() - (daysAgo * 86400 + hoursOffset * 3600 + minutesOffset * 60) * 1000;
  return new Date(ms);
}

function pickRealisticRating(seed) {
  const r = seed % 100;
  if (r < 54) return 5; // 54% -> 5 sao
  if (r < 84) return 4; // 30% -> 4 sao
  if (r < 95) return 3; // 11% -> 3 sao
  return 2; // 5% -> 2 sao (tạo phản hồi âm thực tế cho thuật toán đề xuất)
}

function pickComment(productType, rating, seed) {
  const bucket = GENRE_COMMENTS[productType] || DEFAULT_COMMENTS;
  const list = bucket[rating] || bucket[4] || DEFAULT_COMMENTS[4];
  return pickFromArray(list, seed);
}

async function seedInteractions() {
  console.info('[SeedInteractions] Bắt đầu tạo dữ liệu tương tác cộng đồng chân thực...');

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

  // Gom sách theo thể loại
  const booksByGenre = new Map();
  for (const b of allBooks) {
    if (!booksByGenre.has(b.productType)) {
      booksByGenre.set(b.productType, []);
    }
    booksByGenre.get(b.productType).push(b);
  }

  // Chọn nhóm sách nổi bật (top 5 mỗi thể loại = ~50 cuốn) để tạo độ chụm BXH thực tế
  const featuredBooks = [];
  for (const [, list] of booksByGenre.entries()) {
    featuredBooks.push(...list.slice(0, 5));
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

  // Tải sẵn danh sách favorites & reviews hiện có để bỏ qua cực nhanh (tránh query từng dòng)
  const [existingFavs, existingReviews] = await Promise.all([
    models.Favorite.findAll({ attributes: ['userId', 'bookId'], raw: true }),
    models.BookReview.findAll({ attributes: ['userId', 'bookId'], raw: true }),
  ]);

  const existingFavSet = new Set(existingFavs.map((f) => `${f.userId}:${f.bookId}`));
  const existingRevSet = new Set(existingReviews.map((r) => `${r.userId}:${r.bookId}`));

  const newFavRows = [];
  const newReviewRows = [];

  for (let uIdx = 0; uIdx < createdUsers.length; uIdx++) {
    const { user, preferredGenres } = createdUsers[uIdx];
    const selectedBooks = new Map();

    // 1. Mỗi người dùng tương tác 10–14 cuốn thuộc đúng thể loại yêu thích (trải đều cả sách cũ lẫn sách mới)
    for (let gIdx = 0; gIdx < preferredGenres.length; gIdx++) {
      const genre = preferredGenres[gIdx];
      const pool = booksByGenre.get(genre) || [];
      if (pool.length === 0) continue;

      const countInGenre = Math.min(6, pool.length);
      for (let k = 0; k < countInGenre; k++) {
        // Phối hợp: 2 cuốn đầu thiên về sách nổi bật của thể loại, 4 cuốn sau rải đều khắp kho (kể cả sách mới import)
        const h = seededHash(uIdx + 17, gIdx * 100 + k * 31);
        const idx = k < 2 ? h % Math.min(12, pool.length) : h % pool.length;
        const book = pool[idx];
        if (!selectedBooks.has(book.id)) {
          selectedBooks.set(book.id, {
            book,
            rating: pickRealisticRating(seededHash(user.id, book.id)),
            shouldReview: k < 4, // ~65% sách thích sẽ có kèm bình luận chi tiết
          });
        }
      }
    }

    // 2. Thêm 4–5 cuốn nổi bật chung (tạo BXH sách hot & điểm đánh giá cao rõ nét)
    for (let f = 0; f < Math.min(5, featuredBooks.length); f++) {
      const h = seededHash(uIdx + 99, f * 43);
      const book = featuredBooks[h % featuredBooks.length];
      if (!selectedBooks.has(book.id)) {
        selectedBooks.set(book.id, {
          book,
          rating: pickRealisticRating(seededHash(user.id + 5, book.id)),
          shouldReview: f < 3,
        });
      }
    }

    for (const { book, rating, shouldReview } of selectedBooks.values()) {
      const key = `${user.id}:${book.id}`;
      const ts = randomPastDate(seededHash(user.id * 13, book.id * 7), 90);

      // Chỉ lưu vào Yêu thích nếu không phải đánh giá 2 sao (hoặc ~30% vẫn lưu với rating 2 để test lọc phản hồi âm)
      const saveAsFav = rating >= 3 || seededHash(user.id, book.id) % 3 === 0;
      if (saveAsFav && !existingFavSet.has(key)) {
        existingFavSet.add(key);
        newFavRows.push({
          userId: user.id,
          bookId: book.id,
          // Một số lượt thích chỉ bấm tim chưa chấm sao (null), sát hành vi thực tế
          rating: seededHash(user.id + 3, book.id) % 5 === 0 ? null : rating,
          createDate: ts,
        });
      }

      if (shouldReview && !existingRevSet.has(key)) {
        existingRevSet.add(key);
        const revDate = new Date(ts.getTime() + ((seededHash(user.id, book.id) % 180) + 5) * 60000);
        newReviewRows.push({
          userId: user.id,
          bookId: book.id,
          rating,
          comment: pickComment(book.productType, rating, seededHash(user.id * 29, book.id * 11)),
          createDate: revDate,
          updateDate: revDate,
        });
      }
    }
  }

  // Ghi theo lô để cực nhanh (< 1 giây cho hàng trăm bản ghi)
  if (newFavRows.length > 0) {
    await models.Favorite.bulkCreate(newFavRows, { ignoreDuplicates: true });
  }
  if (newReviewRows.length > 0) {
    await models.BookReview.bulkCreate(newReviewRows, { ignoreDuplicates: true });
  }

  const [totalUsers, totalFavs, totalReviews] = await Promise.all([
    models.User.count(),
    models.Favorite.count(),
    models.BookReview.count(),
  ]);

  console.info(
    `[SeedInteractions] Hoàn tất: +${newFavRows.length} lượt thích | +${newReviewRows.length} đánh giá mới.`,
  );
  console.info(
    `[SeedInteractions] Tổng toàn hệ thống hiện tại: ${totalUsers} người dùng | ${totalFavs} lượt thích | ${totalReviews} đánh giá & bình luận.`,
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

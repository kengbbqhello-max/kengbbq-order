// v13: ảnh cho từng PHÂN LOẠI (mọi sản phẩm cùng phân loại dùng chung 1 ảnh). Ảnh vuông 400x400 WebP (8–50 KB) nằm sẵn trong /img/pl/,
// tên phân loại được khớp theo từ khóa (không dấu) nên phân loại tạo sau này tự có ảnh, không cần thao tác gì.
// Ảnh: Pexels (miễn phí dùng cho mục đích thương mại, không bắt buộc ghi nguồn), xem public/img/pl/NGUON.txt.
// shortcut: khớp theo từ khóa trong tên; tên phân loại lạ dùng ảnh chung "khac". Cần ảnh riêng cho từng phân loại thì thêm cột image vào bảng categories.
const norm = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase();
const RULES = [ // thứ tự quan trọng: "nước chấm" phải vào gia vị trước khi "nước" vào đồ uống
  ['haisan', /hai san|\btom\b|\bmuc\b|\bca\b|ngheu|so diep|\bcua\b|\boc\b|bach tuoc|sashimi/],
  ['giavi', /gia vi|\bsot\b|cham|tuong|dau an|nuoc mam|bo toi|muoi/],
  ['douong', /uong|\bbia\b|ngot|suoi|\bnuoc\b|\btra\b|ca phe|soda|ruou|sinh to|nuoc ep|coca|pepsi/],
  ['bo', /\bbo\b|thit bo|wagyu|bap bo|nac vai/],
  ['heo', /\bheo\b|\blon\b|ba chi|nac dam|suon|thit heo|chan gio/],
  ['ga', /\bga\b|\bvit\b|canh ga|dui ga|thit ga|long ga/],
  ['chebien', /xuc xich|\bcha\b|che bien|dong lanh|\bvien\b|thit nguoi|lap xuong|pate/],
  ['rau', /\brau\b|cu qua|cu cai|\bqua\b|\bnam\b|salad|sa lach|dau hu|trung|\bhanh\b/],
  ['traicay', /trai cay|hoa qua|\bcam\b|dua hau|chuoi|xoai|\btao\b/],
  ['mi', /\bmi\b|\bbun\b|\bpho\b|\bcom\b|\bgao\b|\bbanh\b|do kho|\bkho\b|snack/],
];
export const catKey = name => { const n = norm(name); return RULES.find(([, re]) => re.test(n))?.[0] ?? 'khac'; };
export const catImgUrl = name => `/img/pl/${catKey(name)}.webp`;
export const CAT_KEYS = ['bo', 'heo', 'ga', 'haisan', 'rau', 'traicay', 'douong', 'mi', 'giavi', 'chebien', 'khac'];

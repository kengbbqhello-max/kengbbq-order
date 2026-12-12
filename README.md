# TỔNG KHO & CHI NHÁNH ORDER · Kẻng BBQ

Phần mềm quản lý tổng kho và bán hàng cho Kẻng BBQ (1 kho), giao diện tiếng Việt, tiền tính bằng VND. Gồm 2 web dùng chung 1 database:

- **TỔNG KHO** (web quản trị, cổng 3000): cho admin, quản lý kho, nhân viên.
- **CHI NHÁNH ORDER** (web đặt hàng, cổng 3001): cho các chi nhánh / khách đặt hàng.

**Giao diện:** cùng bộ nhận diện nâu theo logo Kẻng BBQ, kiểu app hiện đại, có 2 bố cục khác nhau:
- **Máy tính:** TỔNG KHO có thanh menu bên trái; CHI NHÁNH ORDER có cột phân loại, lưới sản phẩm và giỏ hàng cố định bên phải.
- **Điện thoại:** thanh trên có logo, **thanh tab dưới** như app (TỔNG KHO: 4 mục chính + "Thêm" mở toàn bộ menu; CHI NHÁNH ORDER: Đặt hàng, Giỏ hàng, Đơn của tôi, Tài khoản), nút phân loại dạng biểu tượng, sản phẩm 2 cột, hộp thoại trượt từ dưới lên.

Tính năng:

- **Phân quyền:** Admin, Quản lý kho, Nhân viên, và tài khoản Khách hàng (do admin tạo).
- **Sản phẩm:** giá bán, giá vốn, SKU, mã vạch, **tồn tối thiểu (min) bắt buộc khi tạo**, **phân loại** (tạo / đổi tên / xóa phân loại, lọc sản phẩm theo phân loại). Danh sách sản phẩm **chia nhóm theo phân loại**; bấm ▲ ▼ để **sắp xếp lại** thứ tự sản phẩm trong nhóm và thứ tự các phân loại.
- **Giá theo thời giá:** bật ô "Giá theo thời giá" cho sản phẩm giá lên xuống theo ngày (thịt, hải sản…). Khi bán tại quầy và khi xác nhận đơn khách đặt, nhân viên nhập **đơn giá lúc đó** (ô viền cam, điền sẵn giá gần nhất); khi nhập hàng, **bắt buộc nhập giá nhập**. Giá bán / giá vốn trong sản phẩm là **giá tham khảo**, tự cập nhật theo lần bán / nhập gần nhất. Khách đặt hàng thấy "giá tham khảo, chốt khi kho xác nhận" và không tự sửa được giá. Sản phẩm thường vẫn khóa giá như cũ.
- **Đơn nhập hàng:** lên đơn nhiều sản phẩm cùng lúc, giá nhập từng dòng, **phí ship**, chọn nhà cung cấp, **Đã thanh toán / Chưa thanh toán**. Lưu là cộng kho ngay. Theo dõi trạng thái thanh toán, trả tiền từng phần, **trả hàng cho NCC** (trừ kho, giảm tiền đơn nhập).
- **Khách hàng:** thông tin khách, lịch sử mua hàng, tạo đơn bán cho khách, **trả hàng / hoàn tiền**, **công nợ** và thu nợ (tiền thu trừ vào đơn nợ cũ nhất trước).
- **Nhà cung cấp:** thông tin NCC, lịch sử nhập hàng, tạo đơn nhập, trả hàng NCC, **nợ phải trả** và trả nợ.
- **Chọn thanh toán khi lên đơn:** bán tại quầy, xác nhận đơn khách đặt, giao hàng xong và nhập hàng đều chọn được **Đã thanh toán** hoặc **Chưa thanh toán** (ghi nợ). Đơn ghi nợ phải chọn khách hàng / nhà cung cấp.
- **Cảnh báo hết hàng:** mặt hàng có tồn ≤ min hiện cảnh báo ở thanh bên trên mọi trang, tô màu trong danh sách sản phẩm và hiện trên Dashboard.
- **Kho:** nhập kho, kiểm kho (điều chỉnh tồn thực tế), **báo hủy hàng**, lịch sử tăng/giảm tồn kho.
- **Lô nhập theo ngày:** mỗi ngày nhập của một sản phẩm tạo một **SKU lô riêng** (VD: `BO01-261207` = nhập ngày 07/12/2026).
- **In tem:** tem có tên, giá, **ngày nhập** và mã vạch SKU lô. Quét SKU lô ở quầy vẫn ra đúng sản phẩm. In **1, 2 hoặc 3 tem / trang** (máy tem cuộn 1–3 cột) hoặc nhiều tem trên giấy A4.
- **Xuất kho theo lô, nhập trước xuất trước (FIFO):** mỗi lô (ngày nhập) có số lượng còn lại. Bán quầy, đơn khách, báo hủy tự trừ lô cũ nhất trước. Quét tem lô ở quầy thì trừ đúng lô đó; nếu lô nhập trước vẫn còn hàng, màn hình **cảnh báo** (kèm rung trên điện thoại) nhưng **vẫn cho bán**. Lịch sử kho ghi lô đã xuất. Hàng hoàn kho (hủy đơn, kiểm kho tăng) và hàng có từ trước khi dùng lô được tính là "chưa theo lô" và xuất trước.
- **Tìm sản phẩm không dấu:** gõ "ba chi bo", "MÌ GÓI"… vẫn ra đúng sản phẩm, ở mọi ô tìm.
- **Quét mã vạch bằng camera điện thoại:** nút **📷 Quét** ở Bán tại quầy, Nhập hàng, Kiểm kho và Báo hủy (xuất kho), In tem. Đọc được mã vạch sản phẩm, SKU lô trên tem và mã QR.
- **Bán tại quầy:** quét mã vạch tìm sản phẩm, trừ kho ngay, in hóa đơn.
- **Web đặt hàng riêng cho khách** (cổng 3001, tách hẳn khỏi trang quản trị): khách quét QR, đăng nhập (có ô **Ghi nhớ đăng nhập** — ghi nhớ thì dùng cả năm), nhập thông tin giao hàng **một lần duy nhất**, chọn hàng theo **từng phân loại** (nút phân loại ở đầu trang, sản phẩm chia nhóm đúng thứ tự kho đã sắp xếp) và đặt. **Số lượng đặt không bị giới hạn bởi tồn kho** — kho chốt số giao thực tế khi xác nhận. Khách trả tiền khi nhận hàng (COD). Có thể "Thêm vào màn hình chính" trên điện thoại để dùng như app.
- **Xác nhận từng sản phẩm:** nhân viên kiểm từng mã hàng trong đơn, sửa **số lượng giao thực tế**. Hệ thống tính lại tổng tiền, trừ kho đúng số giao, và **in bill mới** (phiếu giao A4 hoặc bill 80 mm). Bill in **đen trắng** cho nhanh, có cột **SL đặt hàng**, **SL giao thực tế** và **ô trống "Đã nhận"** cuối mỗi dòng để khách tick khi nhận hàng.
- **Dùng chung kho:** đơn tại quầy và đơn khách đặt trừ cùng một tồn kho, không bán âm kho.
- **Dashboard:** doanh thu, lãi gộp, bán chạy, cảnh báo hết hàng, **báo hủy hàng**, **hàng lệch thực tế so với lý thuyết**, đơn chờ xử lý, **công nợ khách hàng (phải thu)** và **nợ nhà cung cấp (phải trả)**.

## Cài đặt và chạy

Yêu cầu duy nhất là **Node.js 22.13 trở lên**, tải tại https://nodejs.org (chọn bản LTS). Không cần cài database.

Trên Windows, nhấp đúp file `chay.bat`. Hoặc mở PowerShell trong thư mục này rồi chạy:

```powershell
npm install
```

```powershell
npm start
```

Phần mềm chạy 2 web dùng chung 1 database:

- **Web quản trị (nhân sự):** http://localhost:3000
- **Web đặt hàng (khách):** http://localhost:3001

Mở web quản trị và đăng nhập bằng tài khoản mặc định: tên **admin**, mật khẩu **admin123**.
**Hãy đổi mật khẩu ngay** bằng nút "Đổi mật khẩu" ở thanh bên.

Lần chạy đầu, phần mềm tạo sẵn vài sản phẩm mẫu. Dữ liệu nằm trong thư mục `data/`. Database của bản cũ được **tự nâng cấp** khi chạy bản mới, không mất dữ liệu.

## Trên internet (Cloudflare, miễn phí)

App vẫn chạy trên máy tính ở kho; Cloudflare mở 2 địa chỉ công khai, có HTTPS, không cần mở cổng modem:

| Web | Địa chỉ |
| --- | --- |
| **TỔNG KHO** (quản trị) | https://tongkhokeng.kengbbq-hello.workers.dev |
| **CHI NHÁNH ORDER** (đặt hàng) | https://orderkeng.kengbbq-hello.workers.dev |

Cách hoạt động: khách mở địa chỉ `*.workers.dev` → **Worker** trên Cloudflare (code ở `cloudflare/worker.js`) → **Workers VPC** → **đường hầm `kengbbq`** (dịch vụ Windows *Cloudflared*, tự chạy khi bật máy) → app trên máy này (cổng 3000 / 3001). Worker gửi kèm IP thật của người dùng, nên giới hạn đăng nhập sai vẫn tính riêng từng người.

- **TỔNG KHO được bảo vệ thêm bằng Cloudflare Access** (Zero Trust Free): trước trang đăng nhập của app, Cloudflare hỏi email và gửi mã xác minh; chỉ người có trong danh sách được vào. Sửa danh sách: Cloudflare → Workers & Pages → tongkhokeng → tab **Access**. CHI NHÁNH ORDER không bị chặn. Trong mạng Wi-Fi kho, địa chỉ `http://192.168.x.x:3000` vẫn vào thẳng như trước.
- **Máy kho phải bật và có mạng.** Khi máy tắt, 2 địa chỉ hiện trang "Máy chủ ở kho đang tắt hoặc mất mạng".
- **App tự chạy khi đăng nhập Windows** (lối tắt "TONG KHO Keng BBQ" trong thư mục Startup, chạy `chay.bat` thu nhỏ). Đừng tắt cửa sổ đó.
- **Mã QR đặt hàng** dùng địa chỉ CHI NHÁNH ORDER ở trên (biến `SHOP_URL` trong `chay.bat`).
- **Cập nhật Worker** sau khi sửa `cloudflare/worker.js`: trong thư mục `cloudflare`, chạy `npx.cmd wrangler deploy --env=""` (TỔNG KHO) và `npx.cmd wrangler deploy --env order` (CHI NHÁNH ORDER).
- Workers VPC đang **miễn phí trong giai đoạn thử nghiệm (beta)** của Cloudflare; gói Worker miễn phí cho 100.000 lượt truy cập/ngày. Nếu sau này Cloudflare tính phí, có thể mua tên miền riêng và trỏ thẳng vào đường hầm.

## Mở và chạy bằng VS Code

1. Mở VS Code → **File → Open Folder…** → chọn thư mục `quan-ly-cua-hang` (thư mục có file `server.js`, không chọn thư mục cha).
2. Lần đầu: mở terminal (**Terminal → New Terminal**), gõ `npm install`. Terminal của thư mục này đã được đặt dùng Command Prompt, vì Windows chặn lệnh npm trong PowerShell.
3. Bấm **F5** (hoặc khung **Run and Debug** → chọn **Chạy app (TỔNG KHO + CHI NHÁNH ORDER)** → nút ▶). Trang quản trị tự mở trong trình duyệt.
4. Mở trang:
   - **TỔNG KHO (quản trị):** http://localhost:3000
   - **CHI NHÁNH ORDER (đặt hàng):** http://localhost:3001
   - Bấm giữ **Ctrl** rồi bấm vào địa chỉ trong terminal để mở. Muốn xem ngay trong VS Code: **Ctrl+Shift+P** → gõ **Simple Browser: Show** → dán địa chỉ.
5. Dừng app: bấm nút ■ (Stop) trên thanh debug, hoặc **Shift+F5**.
6. Chạy bài test: chọn **Chạy bài test** trong Run and Debug rồi bấm ▶ (hoặc gõ `npm test` trong terminal).

Không chạy cùng lúc `chay.bat` và VS Code: app sẽ báo "Cổng 3000 đang được dùng". Tắt một cửa sổ rồi chạy lại.

## Dùng thử theo từng bước

1. **Tài khoản → Nhân sự:** tạo tài khoản cho nhân viên và quản lý kho.
2. **Tài khoản → Khách hàng đặt hàng:** tạo tài khoản cho từng khách (chi nhánh, nhà hàng). Có thể nhập sẵn SĐT và địa chỉ giao, hoặc để khách tự nhập ở lần đầu.
3. **Sản phẩm:** bấm **🏷 Phân loại** để tạo phân loại (▲ ▼ đổi thứ tự phân loại), rồi thêm sản phẩm, điền SKU, mã vạch, giá, **tồn min** và chọn phân loại. Bấm ▲ ▼ cạnh sản phẩm để sắp xếp thứ tự trong nhóm (nút này hiện khi không tìm kiếm / không lọc tồn min). Web đặt hàng của khách hiện đúng thứ tự này.
4. **Nhà cung cấp:** thêm nhà cung cấp (tên, SĐT, ghi chú STK…).
5. **Nhập hàng:** chọn nhà cung cấp, quét mã hoặc gõ tên / SKU rồi bấm chọn, sửa số lượng và giá nhập, nhập **phí ship**, chọn **Đã / Chưa thanh toán**, bấm Lưu. Sau khi lưu, hệ thống hiện SKU lô của ngày hôm nay kèm nút "In tem". Bấm một đơn ở "Đơn nhập gần đây" để thanh toán thêm hoặc **trả hàng NCC**.
6. **In tem:** gõ tên / SKU (bấm chọn trong danh sách hiện ra) hoặc bấm 📷 Quét, chọn lô (ngày nhập), khổ tem, số tem / trang, rồi bấm In.
7. **Bán tại quầy:** đặt con trỏ vào ô quét, quét mã (hoặc gõ tên rồi Enter), chọn khách hàng (nếu có) và **Đã / Chưa thanh toán**, rồi bấm Thanh toán (phím tắt F9). Bán ghi nợ phải chọn khách.
8. **Khách hàng:** thêm khách, xem lịch sử mua và công nợ, bấm **Tạo đơn bán**, **Thu tiền** khi khách trả nợ. Bấm vào một đơn để làm **trả hàng / hoàn tiền**.
9. **QR đặt hàng:** in mã QR gửi khách. Khách quét mã, đăng nhập một lần, sau đó mở là đặt được ngay.
10. **Đơn hàng:** bấm vào đơn chờ xác nhận, sửa "SL giao thực tế" từng dòng nếu cần (0 = không giao), chọn **Đã / Chưa thanh toán**, bấm **Xác nhận đơn & trừ kho**, rồi in bill mới. Khi bấm "Đã giao", hệ thống hỏi khách đã trả tiền chưa (COD). Đơn còn nợ có nút **Thu tiền**; đơn đã bán / đã giao có ô **SL trả** để làm trả hàng.
11. **Kho → Báo hủy hàng / Điều chỉnh tồn:** ghi nhận hàng hỏng, hết hạn, hoặc chênh lệch khi kiểm kho.
12. **Dashboard** (chỉ Admin): xem doanh thu, hàng hủy, hàng lệch, cảnh báo hết hàng, công nợ phải thu và phải trả.

**Công nợ được tính thế nào:** nợ của một đơn = tổng tiền − đã thanh toán. Đơn chờ xác nhận và đơn đã hủy không tính nợ. Trả hàng làm giảm tổng tiền đơn; nếu đơn đã trả tiền nhiều hơn tổng mới thì phần chênh được ghi là **hoàn tiền**. Khách tạo ở trang Khách hàng chưa đăng nhập được web đặt hàng; muốn cho khách đặt online, admin vào **Tài khoản → Khách hàng đặt hàng** bấm "Đặt lại mật khẩu" cho khách đó (tên đăng nhập = mã khách, VD `kh00012`).

## Quyền của từng vai trò

| | Admin | Quản lý kho | Nhân viên | Khách hàng |
| --- | :-: | :-: | :-: | :-: |
| Dashboard, quản lý tài khoản | ✔ | | | |
| Thêm/sửa sản phẩm, giá, SKU, tồn min | ✔ | ✔ | | |
| Nhập hàng, nhà cung cấp, nợ NCC, kiểm kho, báo hủy, lịch sử kho, in tem | ✔ | ✔ | | |
| Bán tại quầy, xác nhận và xử lý đơn, khách hàng, thu nợ, trả hàng | ✔ | | ✔ | |
| Xem sản phẩm, tồn kho và cảnh báo hết hàng | ✔ | ✔ | ✔ | |
| Hủy đơn tại quầy (hoàn kho) | ✔ | | | |
| Xem hàng (tên, giá, còn/hết), đặt hàng, xem đơn của mình | | | | ✔ |

Tài khoản khách chỉ đăng nhập được ở web đặt hàng (cổng 3001); đăng nhập ở web quản trị sẽ bị từ chối, và ngược lại nhân viên không đăng nhập được web khách. Hai web dùng cookie riêng. Khách không mở được trang quản trị, không thấy số tồn kho, giá vốn hay SKU, và chỉ xem được đơn của chính mình. Mọi API đều kiểm tra quyền phía server.

## Để khách quét QR đặt hàng được

Điện thoại của khách phải vào được máy chạy phần mềm:

- **Cùng Wi-Fi (đơn giản nhất):** khi khởi động, phần mềm in ra dòng "Web đặt hàng (khách): http://192.168.x.x:3001". Mã QR trong trang **QR đặt hàng** dùng sẵn địa chỉ này. Nếu Windows hỏi có cho Node.js qua tường lửa không, hãy chọn **Allow** cho mạng Private.
- **Khách ở bất kỳ đâu:** đưa phần mềm lên một VPS có tên miền và HTTPS, rồi đặt biến `SHOP_URL` (xem bên dưới).

## Cấu hình (không bắt buộc)

Đặt biến môi trường trước khi chạy `npm start`. Ví dụ trong PowerShell:

```powershell
$env:STORE_NAME="Tổng Kho Kẻng BBQ"; $env:STORE_PHONE="0901234567"; npm start
```

| biến | mặc định | ý nghĩa |
| --- | --- | --- |
| `PORT` | 3000 | cổng web quản trị |
| `SHOP_PORT` | 3001 | cổng web đặt hàng của khách |
| `HTTPS_PORT` | 3443 | cổng HTTPS của web quản trị (để quét bằng camera điện thoại); đặt `0` để tắt |
| `STORE_NAME` | TỔNG KHO | tên web quản trị |
| `SHOP_NAME` | CHI NHÁNH ORDER | tên web đặt hàng, hiện trên mã QR |
| `STORE_PHONE` | (trống) | số điện thoại cửa hàng |
| `SHOP_URL` | tự lấy IP mạng LAN | địa chỉ web khách dùng trong mã QR, ví dụ `https://dathang.tenmien.vn` |
| `ADMIN_PASSWORD` | admin123 | mật khẩu admin, **chỉ dùng khi tạo database lần đầu** |
| `SEED_DEMO` | 1 | đặt `0` để không tạo sản phẩm mẫu lần đầu |
| `DB_FILE` | data/cuahang.db | đường dẫn file dữ liệu |

## Máy quét mã vạch và máy in

- **Máy quét mã vạch:** dùng loại USB hoặc Bluetooth ở chế độ bàn phím (đa số máy bán ở Việt Nam đều chạy chế độ này mặc định), không cần cài driver. Quét vào ô đang có con trỏ là xong.
- **Máy in hóa đơn và máy in tem:** phần mềm in qua hộp thoại in của trình duyệt. Hãy cài driver máy in trên Windows, rồi trong hộp thoại in chọn đúng máy, chỉnh khổ giấy theo tem (ví dụ 50×30 mm) và tắt phần "Đầu trang và chân trang" (Headers and footers).
- **Quét bằng camera điện thoại:** trình duyệt chỉ cho mở camera khi trang chạy HTTPS. Vì vậy phần mềm mở thêm cổng **3443** (HTTPS, chứng chỉ tự tạo lưu trong `data/`). Trên điện thoại cùng Wi-Fi, mở địa chỉ `https://192.168.x.x:3443` mà server in ra; lần đầu trình duyệt cảnh báo "không riêng tư", bấm **Nâng cao → Tiếp tục**, rồi cho phép dùng camera. Nếu mở bằng `http://` thì nút 📷 Quét chuyển sang chế độ **chụp ảnh mã vạch**.

## Sao lưu

Toàn bộ dữ liệu nằm trong thư mục `data/`. Hãy tắt phần mềm rồi copy thư mục này sang USB hoặc Google Drive định kỳ.

## Kiểm thử

```powershell
npm test
```

Bài test chạy toàn bộ luồng trên database tạm: phân quyền 4 vai trò, lô nhập theo ngày, bán quầy, khách đặt hàng, xác nhận với số lượng giao thực tế (tính lại bill, trừ kho đúng số giao), hủy/hoàn kho, báo hủy hàng, lệch kiểm kê, cảnh báo tồn min, dashboard, và nâng cấp database bản cũ, xuất kho theo lô (FIFO, cảnh báo quét lô mới khi lô cũ còn hàng), tìm không dấu, phân loại, đơn nhập có phí ship, công nợ khách / NCC, trả hàng hoàn tiền.

## Cấu trúc mã nguồn

```
server.js        toàn bộ API, phân quyền, chặn trang quản trị
db.js            mở SQLite, tạo admin, hàm trừ/hoàn kho có ghi lịch sử
schema.sql       cấu trúc bảng
public/          giao diện quản trị (HTML + JS thuần, không cần build)
shop-server.js   web đặt hàng của khách (cổng riêng)
common.js        phần dùng chung: đăng nhập, kiểm tra input, tạo đơn
public-shop/     trang của web đặt hàng (cần tài khoản khách)
public/logo.png  logo Kẻng BBQ
test/            bài test
```

## Sao lưu và khôi phục (cả chuỗi, dùng chung mọi trang)
- Tự động: tác vụ Windows chạy `scripts/sao-luu.mjs` mỗi giờ, chỉ sao lưu khi bản gần nhất quá chu kỳ. Đổi chu kỳ: `node scripts/dat-lich-sao-luu.mjs 6h|12h|24h|48h|7d` (xem: `... xem`). Mặc định 48 giờ.
- Ngay lập tức: hub tổng, tab **Sao lưu** → file `.kbbak` mã hóa bằng mật khẩu (PBKDF2 + AES-GCM, mã hóa ngay trong trình duyệt).
- Khôi phục: `node scripts/khoi-phuc.mjs <file>` (xem trước), `--db "<địa chỉ>"` (so với đích), thêm `--thuc-hien` mới ghi. Một giao dịch, bảng đích đã có dữ liệu thì bỏ qua, giữ nguyên id, đặt lại bộ đếm.

## Phiếu giao và báo lệch của chi nhánh (demo, chờ duyệt deploy)
- Chạy `supabase/11-bao-lech.sql` trước khi đẩy. Trang Đơn hàng (admin) có mục "Chi nhánh báo lệch": Duyệt thì sửa đơn theo số thực nhận (hàng về kho, tiền/công nợ tự tính), Từ chối phải ghi lý do.

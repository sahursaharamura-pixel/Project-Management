/* TẦNG SERVICE — trợ lý AI phân tích dự án.
   Gồm 2 phần tách bạch:
     1. gomNguCanh()  — lấy & tóm tắt dữ liệu dự án (gọn để tiết kiệm token)
     2. hoiClaude()   — gọi Anthropic API; Claude có các công cụ:
          - doc_van_ban                : mở văn bản đính kèm tình hình triển khai
          - doc_file_tai_len           : mở file người dùng vừa tải lên khung chat
          - de_xuat_hang_muc_moi       : đề xuất thêm hạng mục (KHÔNG ghi DB)
          - de_xuat_cap_nhat_tinh_hinh : đề xuất cập nhật tình hình (KHÔNG ghi DB)
        Đề xuất chỉ được trả về cho giao diện dưới dạng thẻ; người dùng sửa rồi
        bấm "Áp dụng" mới gọi API thêm/sửa sẵn có (có kiểm tra quyền như thường).

   THAY ĐỔI KỸ THUẬT so với bản cũ: dùng fetch (có sẵn từ Node 18) thay cho
   https.request dạng callback. Lý do: callback nằm trong async handler nên lỗi
   KHÔNG được asyncHandler bắt -> có thể làm treo request. Dùng fetch/await thì
   lỗi chảy đúng về middleware xử lý lỗi. Nội dung request và mọi thông báo lỗi
   trả về cho client giữ NGUYÊN như cũ. */
const projectRepo  = require('../repositories/project.repo');
const itemRepo     = require('../repositories/item.repo');
const tinhHinhRepo = require('../repositories/tinhHinh.repo');
const archiveRepo  = require('../repositories/archive.repo');
const fileRepo     = require('../repositories/tinhHinhFile.repo');
const fileService  = require('./tinhHinhFile.service');
const chatFile     = require('./chatFile.service');
const rules        = require('./status.rules');
const siteService  = require('./site.service');
const { badRequest, AppError } = require('../utils/AppError');

const API_URL      = 'https://api.anthropic.com/v1/messages';
const API_VERSION  = '2023-06-01';
const MODEL        = 'claude-haiku-4-5-20251001';
const MAX_TOKENS   = 4096;  // đủ cho nhiều đề xuất trong 1 câu trả lời
const SO_TIN_TINH_HINH = 3;   // mỗi dự án gửi kèm 3 bản tin tình hình mới nhất
const SO_VONG_TOI_DA   = 8;   // số lượt tối đa Claude được gọi công cụ / 1 câu hỏi
const SO_DE_XUAT_TOI_DA = 20; // số thẻ đề xuất tối đa / 1 câu hỏi
const SO_FILE_TOI_DA    = 5;  // số file đính kèm tối đa / 1 câu hỏi

/* Công cụ đọc: không gửi sẵn mọi file để tiết kiệm token, Claude tự mở khi cần. */
const CONG_CU_DOC = [{
  name: 'doc_van_ban',
  description: 'Đọc toàn bộ nội dung một văn bản (PDF/Word/Excel) đính kèm trong tình hình triển khai. '
             + 'Dùng khi câu hỏi liên quan tới nội dung văn bản; file_id lấy từ mục van_ban_dinh_kem trong DỮ LIỆU.',
  input_schema: {
    type: 'object',
    properties: { file_id: { type: 'integer', description: 'file_id của văn bản cần đọc' } },
    required: ['file_id'],
  },
}, {
  name: 'doc_file_tai_len',
  description: 'Đọc nội dung một file (PDF/Word/Excel) người dùng đã tải lên khung chat. '
             + 'file_id có dạng "cf_..." nằm trong ghi chú [Tệp đính kèm ...] ở tin nhắn của người dùng.',
  input_schema: {
    type: 'object',
    properties: { file_id: { type: 'string', description: 'file_id dạng cf_...' } },
    required: ['file_id'],
  },
}];

/* Công cụ đề xuất: chỉ tạo thẻ đề xuất cho người dùng duyệt, KHÔNG ghi gì vào DB.
   Chỉ đưa cho tài khoản có quyền nhập liệu (lãnh đạo chỉ xem). */
const NGAY = { type: 'string', description: 'Ngày dạng YYYY-MM-DD; bỏ trống nếu văn bản không nêu' };
const CONG_CU_DE_XUAT = [{
  name: 'de_xuat_hang_muc_moi',
  description: 'Đề xuất THÊM MỚI một hạng mục vào dự án dựa trên nội dung file/câu hỏi. Mỗi lần gọi = 1 hạng mục. '
             + 'Chỉ đề xuất hạng mục CHƯA có trong DỮ LIỆU. Công cụ chỉ tạo thẻ đề xuất để người dùng duyệt, không lưu dữ liệu.',
  input_schema: {
    type: 'object',
    properties: {
      project_id: { type: 'integer', description: 'id dự án trong DỮ LIỆU' },
      parent_id:  { type: 'integer', description: 'id hạng mục lớn (nếu là hạng mục con); bỏ trống nếu là hạng mục lớn' },
      name:       { type: 'string',  description: 'Tên hạng mục, ngắn gọn' },
      group_name: { type: 'string',  description: 'Nhóm hạng mục (nếu có)' },
      contractor: { type: 'string',  description: 'Đơn vị thực hiện / nhà thầu (nếu có)' },
      start_date: NGAY,
      end_date:   NGAY,
      note:       { type: 'string',  description: 'Ghi chú ngắn' },
      ly_do:      { type: 'string',  description: 'Căn cứ đề xuất, trích ý từ văn bản (1-2 câu)' },
    },
    required: ['project_id', 'name', 'ly_do'],
  },
}, {
  name: 'de_xuat_cap_nhat_tinh_hinh',
  description: 'Đề xuất thêm một bản cập nhật tình hình triển khai cho hạng mục ĐÃ CÓ trong DỮ LIỆU. Mỗi lần gọi = 1 hạng mục. '
             + 'Công cụ chỉ tạo thẻ đề xuất để người dùng duyệt, không lưu dữ liệu.',
  input_schema: {
    type: 'object',
    properties: {
      item_id:  { type: 'integer', description: 'id hạng mục trong DỮ LIỆU' },
      noi_dung: { type: 'string',  description: 'Nội dung tình hình triển khai, viết sẵn để lưu (ngắn gọn, có số liệu/ngày tháng)' },
      ly_do:    { type: 'string',  description: 'Căn cứ đề xuất, trích ý từ văn bản (1-2 câu)' },
      file_id:  { type: 'string',  description: 'file_id (cf_...) của file làm căn cứ, để đính kèm khi áp dụng; bỏ trống nếu không có' },
    },
    required: ['item_id', 'noi_dung', 'ly_do'],
  },
}];

const loi = (msg) => new AppError(500, msg);

/* Key chưa cấu hình -> báo rõ ràng, thay vì để API trả lỗi thô khó hiểu. */
function kiemTraApiKey(apiKey) {
  if (!apiKey || apiKey === 'YOUR_API_KEY_HERE' || !apiKey.startsWith('sk-ant-')) {
    throw loi('Chatbot chưa được cấu hình: CLAUDE_API_KEY trong config.js đang là key mẫu. '
            + 'Hãy điền key thật (bắt đầu bằng sk-ant-) rồi khởi động lại ứng dụng.');
  }
}

/* ── GOM & TÓM TẮT DỮ LIỆU ────────────────────────────────── */
/* Chỉ gom dữ liệu của site đang làm việc -> trợ lý AI không thấy dự án site khác. */
async function gomNguCanh(site) {
  const [projects, items, tinhHinh, archives, vanBan] = await Promise.all([
    projectRepo.findAllActive(site),
    itemRepo.findAll(site),
    tinhHinhRepo.findAll(site),
    archiveRepo.findIds(site),
    fileRepo.findAllKemHangMuc(site),
  ]);

  const tomTat = projects.map(p => {
    const hangMuc = items.filter(i => i.project_id === p.id);
    const idHangMuc = new Set(hangMuc.map(i => i.id));

    const tinMoiNhat = tinhHinh
      .filter(t => idHangMuc.has(t.item_id))
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
      .slice(0, SO_TIN_TINH_HINH);

    return {
      id: p.id, name: p.name, code: p.code,
      start_date: p.start_date, end_date: p.end_date,
      budget: p.budget,
      stats: {
        total:   hangMuc.length,
        done:    rules.demHoanThanh(hangMuc),
        inprog:  rules.demDangLam(hangMuc),
        overdue: rules.demQuaHan(hangMuc),
        slow:    rules.demChamTienDo(hangMuc),
      },
      items: hangMuc.map(i => ({
        id: i.id, parent_id: i.parent_id || undefined,
        name: i.name, status: i.status,
        hang_muc_cha: i.parent_id ? (hangMuc.find(c => c.id === i.parent_id)?.name || '') : undefined,
        start_date: i.start_date, end_date: i.end_date,
        assignee: i.assignee, group_name: i.group_name,
        note: i.note,
      })),
      tinh_hinh_gan_nhat: tinMoiNhat.map(t => ({
        noi_dung: t.noi_dung,
        created_at: t.created_at,
        item_name: hangMuc.find(i => i.id === t.item_id)?.name || '',
      })),
      van_ban_dinh_kem: vanBan
        .filter(f => f.project_id === p.id)
        .map(f => ({
          file_id: f.id, ten: f.ten_goc, created_at: f.created_at,
          item_name: hangMuc.find(i => i.id === f.item_id)?.name || '',
        })),
    };
  });

  /* Chỉ cho phép đọc văn bản thuộc các dự án đang hoạt động đã liệt kê ở trên. */
  const fileIdHopLe = new Set(tomTat.flatMap(p => p.van_ban_dinh_kem.map(f => f.file_id)));

  return { tomTat, soDuAnLuuTru: archives.length, fileIdHopLe };
}

function taoSystemPrompt({ tomTat, soDuAnLuuTru }, duocDeXuat) {
  const today = new Date().toLocaleDateString('vi-VN');
  return `Bạn là trợ lý AI phân tích dự án. Hôm nay ${today}.

DỮ LIỆU:
${JSON.stringify(tomTat, null, 2)}
Dự án đã lưu trữ: ${soDuAnLuuTru}

QUY TẮC TRẢ LỜI (bắt buộc tuân thủ):
- Chỉ trả lời đúng nội dung được hỏi, không thêm thông tin ngoài phạm vi câu hỏi, không suy diễn rộng ra các việc khác không được hỏi tới
- Trả lời thẳng vào câu hỏi, đúng trọng tâm — không chào hỏi, không mở đầu kiểu "Chào bạn", "Tôi thấy rằng", không có câu dẫn hay câu kết thừa, không tóm tắt lại câu hỏi
- Ngắn gọn, súc tích, tối đa 150 từ trừ khi được yêu cầu chi tiết
- Dùng số liệu cụ thể, không nói chung chung
- TUYỆT ĐỐI KHÔNG vẽ bảng markdown (không dùng ký tự |, không kẻ bảng) vì khung chat rất hẹp, bảng sẽ vỡ layout — thay vào đó liệt kê từng dòng theo dạng "Tên: giá trị" hoặc gạch đầu dòng
- Nếu liệt kê nhiều hơn 2 mục thì dùng gạch đầu dòng (-), mỗi mục 1 dòng ngắn
- Khi cần nhấn mạnh tên công việc/hạng mục ở đầu dòng, in đậm ĐÚNG phần tên đó bằng cú pháp **tên** (không để lẫn dấu ** ra ngoài chuỗi in đậm, không in đậm cả câu)
- Không dùng heading #
- Không bịa thêm thông tin ngoài dữ liệu đã cho
- Mục van_ban_dinh_kem chỉ có TÊN văn bản. Khi câu hỏi cần nội dung văn bản (nội dung, số liệu, kết luận, tóm tắt...), PHẢI gọi công cụ doc_van_ban với file_id tương ứng để đọc trước khi trả lời; khi trả lời dựa vào văn bản thì nêu tên văn bản làm nguồn
- Các tin nhắn trước trong hội thoại là ngữ cảnh: hiểu các câu hỏi nối tiếp ("dự án đó", "còn hạng mục kia", "chi tiết hơn") theo nội dung đã trao đổi. Nếu câu trả lời cũ khác với DỮ LIỆU hiện tại thì luôn theo DỮ LIỆU hiện tại
- Nếu cần nội dung văn bản đã đọc ở lượt trước thì gọi lại doc_van_ban, không dựa vào trí nhớ
- Khi tin nhắn có [Tệp đính kèm ...]: PHẢI gọi doc_file_tai_len để đọc file trước khi trả lời về nội dung file
${duocDeXuat ? `
ĐỀ XUẤT TỪ VĂN BẢN / EXCEL:
- Khi người dùng nhờ đề xuất (hoặc gửi file kèm yêu cầu cập nhật/thêm), đọc file rồi đối chiếu với DỮ LIỆU:
  + Việc/hạng mục chưa có -> gọi de_xuat_hang_muc_moi (đúng project_id; nếu là việc con của hạng mục lớn thì điền parent_id)
  + Hạng mục đã có và văn bản nêu tiến độ/kết quả/vướng mắc mới -> gọi de_xuat_cap_nhat_tinh_hinh, kèm file_id của file làm căn cứ
- Nếu không rõ file thuộc dự án nào thì hỏi lại người dùng, không đoán
- Không đề xuất trùng hạng mục đã có; không bịa ngày tháng, số liệu không có trong văn bản
- Gọi nhiều công cụ đề xuất cùng lúc được. Sau đó chỉ trả lời ngắn: đã tạo bao nhiêu đề xuất, nhắc người dùng xem lại và bấm "Áp dụng". KHÔNG nói là đã lưu`
: `
- Tài khoản này chỉ có quyền xem: không đề xuất thêm/sửa dữ liệu, chỉ tóm tắt và phân tích`}`;
}

/* Dịch mã lỗi của Anthropic sang thông báo tiếng Việt dễ hiểu. */
function dichLoiAPI(err) {
  if (err.type === 'authentication_error' || err.type === 'permission_error') {
    return 'API key Claude không hợp lệ hoặc đã bị thu hồi. Kiểm tra CLAUDE_API_KEY trong config.js.';
  }
  if (err.type === 'rate_limit_error') {
    return 'Vượt giới hạn gọi API, thử lại sau ít phút.';
  }
  return err.message;
}

/* ── GỌI CLAUDE API ───────────────────────────────────────── */
/* ── LỊCH SỬ HỘI THOẠI ────────────────────────────────────────
   Lịch sử chỉ nằm ở trình duyệt, mỗi lần hỏi gửi kèm lên; server không lưu.
   Giới hạn cứng ở đây (không tin client) để token mỗi lần gọi có trần cố định:
   - tối đa LICH_SU_TOI_DA tin gần nhất
   - mỗi tin cắt còn KY_TU_TOI_DA_MOI_TIN ký tự
   Chỉ giữ text hỏi/đáp, KHÔNG giữ nội dung văn bản AI đã đọc qua công cụ. */
const LICH_SU_TOI_DA       = 10;
const KY_TU_TOI_DA_MOI_TIN = 1000;

function chuanHoaLichSu(lichSu) {
  if (!Array.isArray(lichSu)) return [];
  const sach = [];
  for (const m of lichSu.slice(-LICH_SU_TOI_DA)) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
    if (typeof m.content !== 'string' || !m.content.trim()) continue;
    const content = m.content.trim().slice(0, KY_TU_TOI_DA_MOI_TIN);
    /* API yêu cầu user/assistant xen kẽ -> gộp 2 tin liền nhau cùng vai */
    const cuoi = sach[sach.length - 1];
    if (cuoi && cuoi.role === m.role) cuoi.content += '\n' + content;
    else sach.push({ role: m.role, content });
  }
  /* Phải mở đầu bằng user và kết thúc bằng assistant (câu hỏi mới nối sau) */
  while (sach.length && sach[0].role !== 'user') sach.shift();
  while (sach.length && sach[sach.length - 1].role !== 'assistant') sach.pop();
  return sach;
}

const duocNhapLieu = (nguoiDung) => nguoiDung?.cap_bac !== 'lanh_dao';
const ngayHopLe = (d) => (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null);
const chu = (v, max = 500) => String(v ?? '').trim().slice(0, max);

/* Gắn ghi chú file vào câu hỏi để Claude (và lịch sử các lượt sau) biết file_id. */
async function ganGhiChuFile(nguoiDung, cauHoi, fileIds) {
  if (!Array.isArray(fileIds) || !fileIds.length) return cauHoi;
  const files = await Promise.all(fileIds.slice(0, SO_FILE_TOI_DA)
    .map(id => chatFile.layCuaNguoiDung(nguoiDung, id)));
  const ghiChu = files.map(f => `[Tệp đính kèm: "${f.tenGoc}" (file_id: ${f.id})]`).join('\n');
  /* Ghi chú đặt TRƯỚC câu hỏi để khi lịch sử bị cắt bớt (1000 ký tự/tin) vẫn còn file_id */
  return `${ghiChu}\n\n${cauHoi}`;
}

/* Trả về { reply, proposals, user_message }:
   - proposals   : các thẻ đề xuất (đã kiểm tra hợp lệ với dữ liệu site) để giao diện hiển thị
   - user_message: câu hỏi đã gắn ghi chú file -> giao diện lưu vào lịch sử hội thoại */
async function hoiClaude(apiKey, cauHoi, nguoiDung, lichSu, fileIds) {
  cauHoi = String(cauHoi || '').trim();
  if (!cauHoi && fileIds?.length) cauHoi = 'Đọc file đính kèm và tóm tắt nội dung chính.';
  if (!cauHoi) throw badRequest('Thiếu câu hỏi');
  kiemTraApiKey(apiKey);

  const userMessage = await ganGhiChuFile(nguoiDung, cauHoi, fileIds);
  const duocDeXuat = duocNhapLieu(nguoiDung);
  const nguCanh = await gomNguCanh(siteService.siteCua(nguoiDung));
  const system  = taoSystemPrompt(nguCanh, duocDeXuat);
  const congCu  = duocDeXuat ? [...CONG_CU_DOC, ...CONG_CU_DE_XUAT] : CONG_CU_DOC;
  const messages = [...chuanHoaLichSu(lichSu), { role: 'user', content: userMessage }];
  const proposals = [];

  for (let vong = 0; ; vong++) {
    const parsed = await goiAPI(apiKey, {
      model:      MODEL,
      max_tokens: MAX_TOKENS,
      system,
      messages,
      /* Hết lượt gọi công cụ -> không đưa công cụ nữa, buộc Claude trả lời luôn. */
      ...(vong < SO_VONG_TOI_DA ? { tools: congCu } : {}),
    });

    if (parsed.stop_reason !== 'tool_use') {
      const text = (parsed.content || [])
        .filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
      return {
        reply: text || (proposals.length ? `Đã tạo ${proposals.length} đề xuất, cậu xem lại và bấm "Áp dụng".` : 'Không có phản hồi'),
        proposals,
        user_message: userMessage,
      };
    }

    messages.push({ role: 'assistant', content: parsed.content });
    const ketQua = [];
    /* Chạy tuần tự để thứ tự thẻ đề xuất giữ đúng thứ tự Claude đưa ra. */
    for (const b of parsed.content.filter(b => b.type === 'tool_use')) {
      ketQua.push(await chayCongCu(b, { nguCanh, nguoiDung, duocDeXuat, proposals }));
    }
    messages.push({ role: 'user', content: ketQua });
  }
}

/* Thực thi 1 lời gọi công cụ -> tool_result. Lỗi trả lại cho Claude (is_error)
   để nó tự sửa hoặc báo người dùng, không làm hỏng cả câu hỏi. */
async function chayCongCu(block, { nguCanh, nguoiDung, duocDeXuat, proposals }) {
  const ketQua = (content, isError) => ({
    type: 'tool_result', tool_use_id: block.id, content, ...(isError ? { is_error: true } : {}),
  });
  const input = block.input || {};
  try {
    switch (block.name) {
      case 'doc_van_ban': {
        const fileId = Number(input.file_id);
        if (!nguCanh.fileIdHopLe.has(fileId)) return ketQua('Không tìm thấy văn bản với file_id này', true);
        return ketQua(await fileService.docChoAI(fileId));
      }
      case 'doc_file_tai_len':
        return ketQua(await chatFile.docChoAI(nguoiDung, input.file_id));

      case 'de_xuat_hang_muc_moi':
      case 'de_xuat_cap_nhat_tinh_hinh': {
        if (!duocDeXuat) return ketQua('Tài khoản này không có quyền nhập liệu', true);
        if (proposals.length >= SO_DE_XUAT_TOI_DA) {
          return ketQua(`Đã đủ ${SO_DE_XUAT_TOI_DA} đề xuất, dừng đề xuất và trả lời người dùng`, true);
        }
        const dx = block.name === 'de_xuat_hang_muc_moi'
          ? await taoDeXuatHangMuc(input, nguCanh)
          : await taoDeXuatTinhHinh(input, nguCanh, nguoiDung);
        dx.id = proposals.length + 1;
        proposals.push(dx);
        return ketQua(`Đã tạo thẻ đề xuất #${dx.id}. Người dùng sẽ tự xem lại và bấm Áp dụng (dữ liệu CHƯA được lưu).`);
      }
      default:
        return ketQua('Công cụ không tồn tại', true);
    }
  } catch (e) {
    return ketQua(e.message || 'Lỗi khi chạy công cụ', true);
  }
}

/* Kiểm tra đề xuất với DỮ LIỆU của site (Claude có thể nhầm id) — lỗi ném ra
   sẽ được trả lại Claude để nó sửa. API thêm thật vẫn kiểm tra lại lần nữa. */
function timDuAn(nguCanh, projectId) {
  const p = nguCanh.tomTat.find(d => d.id === Number(projectId));
  if (!p) throw new Error('project_id không có trong DỮ LIỆU');
  return p;
}

async function taoDeXuatHangMuc(input, nguCanh) {
  const p = timDuAn(nguCanh, input.project_id);
  const name = chu(input.name, 255);
  if (!name) throw new Error('Thiếu tên hạng mục');
  let parent = null;
  if (input.parent_id) {
    parent = p.items.find(i => i.id === Number(input.parent_id));
    if (!parent) throw new Error('parent_id không thuộc dự án đã chọn');
    if (parent.parent_id) throw new Error('parent_id phải là hạng mục lớn (chỉ có 1 cấp hạng mục con)');
  }
  const trung = p.items.find(i => i.name.trim().toLowerCase() === name.toLowerCase());
  if (trung) throw new Error(`Hạng mục "${trung.name}" đã có (id ${trung.id}); nếu cần thì đề xuất cập nhật tình hình thay vì thêm mới`);
  return {
    loai: 'hang_muc_moi',
    project_id: p.id, project_name: p.name,
    parent_id: parent?.id || null, parent_name: parent?.name || '',
    name,
    group_name: chu(input.group_name, 255),
    contractor: chu(input.contractor, 255),
    start_date: ngayHopLe(input.start_date),
    end_date:   ngayHopLe(input.end_date),
    note:       chu(input.note, 1000),
    ly_do:      chu(input.ly_do, 500),
  };
}

async function taoDeXuatTinhHinh(input, nguCanh, nguoiDung) {
  const itemId = Number(input.item_id);
  const p = nguCanh.tomTat.find(d => d.items.some(i => i.id === itemId));
  if (!p) throw new Error('item_id không có trong DỮ LIỆU');
  const item = p.items.find(i => i.id === itemId);
  const noiDung = chu(input.noi_dung, 5000);
  if (!noiDung) throw new Error('Thiếu nội dung tình hình');
  let file = null;
  if (input.file_id) {
    try { file = await chatFile.layCuaNguoiDung(nguoiDung, input.file_id); } catch { file = null; }
  }
  return {
    loai: 'cap_nhat_tinh_hinh',
    item_id: item.id, item_name: item.name, project_name: p.name,
    noi_dung: noiDung,
    ly_do: chu(input.ly_do, 500),
    file_id: file?.id || null, file_ten: file?.tenGoc || '',
  };
}

async function goiAPI(apiKey, body) {
  let res;
  try {
    res = await fetch(API_URL, {
      method: 'POST',
      headers: {
        'Content-Type':      'application/json',
        'x-api-key':         apiKey,
        'anthropic-version': API_VERSION,
      },
      body: JSON.stringify(body),
    });
  } catch (e) {
    /* Không nối được tới api.anthropic.com (mất mạng, firewall chặn...) */
    throw loi(e.message);
  }

  let parsed;
  try {
    parsed = await res.json();
  } catch {
    throw loi('Lỗi phân tích phản hồi');
  }

  if (parsed.error) throw loi(dichLoiAPI(parsed.error));
  return parsed;
}

module.exports = { hoiClaude, gomNguCanh, chuanHoaLichSu };

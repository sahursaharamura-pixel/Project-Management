/* TẦNG SERVICE — file tải TẠM lên khung chat trợ lý AI (PDF, Word, Excel).

   - Lưu ở uploads/chat-tam/ (ngoài public), tên ngẫu nhiên, kèm 1 file .json
     ghi người tải + site + tên gốc. Không ghi DB.
   - Chỉ người đã tải lên mới đọc/dùng được file của mình.
   - Tự xóa sau THOI_GIAN_SONG (dọn khi có lượt tải mới và định kỳ mỗi giờ).
   - Khi người dùng bấm "Áp dụng" đề xuất cập nhật tình hình, file được chép
     sang văn bản đính kèm chính thức qua tinhHinhFile.service.tai(). */
const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');
const vanBan      = require('../utils/docVanBan');
const siteService = require('./site.service');
const tinhHinhFile = require('./tinhHinhFile.service');
const { badRequest, notFound } = require('../utils/AppError');

const THU_MUC = path.join(__dirname, '..', 'uploads', 'chat-tam');
const DUNG_LUONG_TOI_DA = 20 * 1024 * 1024;     // 20 MB / file
const THOI_GIAN_SONG    = 4 * 60 * 60 * 1000;   // 4 giờ
const DINH_DANG_ID      = /^cf_[0-9a-f]{24}$/;

const duongDanMeta = (id) => path.join(THU_MUC, id + '.json');

async function tai(nguoiDung, tenGoc, buffer) {
  tenGoc = path.basename(String(tenGoc || '')).trim().slice(0, 255);
  if (buffer?.length > DUNG_LUONG_TOI_DA) throw badRequest('File vượt quá 20 MB');
  const kq = vanBan.kiemTraFile(tenGoc, buffer);
  if (kq.loi) throw badRequest(kq.loi.startsWith('Chỉ cho phép')
    ? 'Chatbot chỉ đọc được file PDF, Word hoặc Excel (.pdf, .doc, .docx, .xls, .xlsx)' : kq.loi);

  const id = 'cf_' + crypto.randomBytes(12).toString('hex');
  const meta = {
    id, tenGoc, mime: kq.mime, tenLuu: id + kq.duoi, kichThuoc: buffer.length,
    userId: nguoiDung.id, site: siteService.siteCua(nguoiDung), taoLuc: Date.now(),
  };
  await fs.promises.mkdir(THU_MUC, { recursive: true });
  await fs.promises.writeFile(path.join(THU_MUC, meta.tenLuu), buffer);
  await fs.promises.writeFile(duongDanMeta(id), JSON.stringify(meta));

  donFileHetHan().catch(() => {});
  return { id, ten: tenGoc, kich_thuoc: buffer.length };
}

/* Lấy file tạm của CHÍNH người dùng này (khác người / hết hạn -> coi như không có). */
async function layCuaNguoiDung(nguoiDung, id) {
  if (!DINH_DANG_ID.test(String(id))) throw notFound('Không tìm thấy file đã tải lên');
  let meta;
  try {
    meta = JSON.parse(await fs.promises.readFile(duongDanMeta(id), 'utf8'));
  } catch {
    throw notFound('Không tìm thấy file đã tải lên (có thể đã hết hạn 4 giờ, hãy tải lại)');
  }
  const duongDan = path.join(THU_MUC, path.basename(meta.tenLuu));
  if (meta.userId !== nguoiDung.id || meta.site !== siteService.siteCua(nguoiDung)
      || Date.now() - meta.taoLuc > THOI_GIAN_SONG || !fs.existsSync(duongDan)) {
    throw notFound('Không tìm thấy file đã tải lên (có thể đã hết hạn 4 giờ, hãy tải lại)');
  }
  return { ...meta, duongDan };
}

async function docChoAI(nguoiDung, id) {
  const f = await layCuaNguoiDung(nguoiDung, id);
  return vanBan.docChoAI({ duongDan: f.duongDan, mime: f.mime, tenGoc: f.tenGoc });
}

/* Chép file tạm thành văn bản đính kèm chính thức của 1 bản ghi tình hình. */
async function dinhKemVaoTinhHinh(nguoiDung, id, tinhHinhId) {
  const f = await layCuaNguoiDung(nguoiDung, id);
  const buffer = await fs.promises.readFile(f.duongDan);
  return tinhHinhFile.tai(nguoiDung, tinhHinhId, f.tenGoc, buffer);
}

/* Xóa file tạm quá hạn (theo thời điểm sửa file trên đĩa, nên vẫn dọn được
   cả file mồ côi sau khi server khởi động lại). */
async function donFileHetHan() {
  let ten;
  try { ten = await fs.promises.readdir(THU_MUC); } catch { return; }
  const nguong = Date.now() - THOI_GIAN_SONG;
  await Promise.all(ten.map(async t => {
    const p = path.join(THU_MUC, t);
    try {
      if ((await fs.promises.stat(p)).mtimeMs < nguong) await fs.promises.unlink(p);
    } catch { /* bỏ qua file đang bị khóa / đã bị xóa */ }
  }));
}

setInterval(() => donFileHetHan().catch(() => {}), 60 * 60 * 1000).unref();

module.exports = { DUNG_LUONG_TOI_DA, tai, layCuaNguoiDung, docChoAI, dinhKemVaoTinhHinh, donFileHetHan };

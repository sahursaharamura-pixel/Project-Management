/* TẦNG SERVICE — văn bản đính kèm (PDF, Word, Excel) của tình hình triển khai.
   File lưu trên đĩa ở uploads/tinh-hinh/ (NGOÀI thư mục public, nên chỉ
   tải được qua API có kiểm tra đăng nhập), tên file lưu là chuỗi ngẫu nhiên
   để không trùng và không lộ tên gốc; tên gốc giữ trong DB. */
const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');
const fileRepo     = require('../repositories/tinhHinhFile.repo');
const tinhHinhRepo = require('../repositories/tinhHinh.repo');
const audit        = require('./audit.service');
const siteService  = require('./site.service');
const { badRequest, notFound } = require('../utils/AppError');

const THU_MUC = path.join(__dirname, '..', 'uploads', 'tinh-hinh');
const DUNG_LUONG_TOI_DA = 20 * 1024 * 1024; // 20 MB / file

const vanBan = require('../utils/docVanBan');

const duongDan = (tenLuu) => path.join(THU_MUC, path.basename(tenLuu));

/* Gắn danh sách file vào từng bản ghi tình hình: l.files = [...] */
async function ganFile(logs) {
  const files = await fileRepo.findByTinhHinhIds(logs.map(l => l.id));
  return logs.map(l => ({
    ...l,
    files: files
      .filter(f => f.tinh_hinh_id === l.id)
      .map(({ id, ten_goc, mime, kich_thuoc }) => ({ id, ten_goc, mime, kich_thuoc })),
  }));
}

/* Chặn xem/xóa văn bản thuộc site khác. */
async function kiemTraFileCuaSite(nguoiDung, id) {
  siteService.kiemTraThuoc(siteService.siteCua(nguoiDung), await fileRepo.findSite(id), 'Không tìm thấy file');
}

async function tai(nguoiDung, tinhHinhId, tenGoc, buffer) {
  siteService.kiemTraThuoc(siteService.siteCua(nguoiDung), await tinhHinhRepo.findSite(tinhHinhId),
    'Không tìm thấy cập nhật tình hình');
  const log = await tinhHinhRepo.findById(tinhHinhId);
  if (!log) throw notFound('Không tìm thấy cập nhật tình hình');

  tenGoc = path.basename(String(tenGoc || '')).trim().slice(0, 255);
  if (buffer?.length > DUNG_LUONG_TOI_DA) throw badRequest('File vượt quá 20 MB');
  const kq = vanBan.kiemTraFile(tenGoc, buffer);
  if (kq.loi) throw badRequest(kq.loi.startsWith('Chỉ cho phép')
    ? 'Chỉ cho phép đính kèm file PDF, Word hoặc Excel (.pdf, .doc, .docx, .xls, .xlsx)' : kq.loi);
  const { duoi, mime } = kq;

  const tenLuu = crypto.randomBytes(16).toString('hex') + duoi;
  await fs.promises.mkdir(THU_MUC, { recursive: true });
  await fs.promises.writeFile(duongDan(tenLuu), buffer);

  const id = await fileRepo.insert({
    tinhHinhId, tenGoc, tenLuu, mime, kichThuoc: buffer.length,
  });
  await audit.ghiNhatKy({
    user: nguoiDung, action: 'create', entity: 'tinh_hinh',
    entity_id: tinhHinhId, entity_name: tenGoc, detail: 'Đính kèm văn bản',
  });
  return id;
}

/* Người dùng mở văn bản qua API -> kiểm tra site trước. */
async function layFileCuaNguoiDung(nguoiDung, id) {
  await kiemTraFileCuaSite(nguoiDung, id);
  return layFile(id);
}

async function layFile(id) {
  const f = await fileRepo.findById(id);
  if (!f || !fs.existsSync(duongDan(f.ten_luu))) throw notFound('Không tìm thấy file');
  return { ...f, duongDan: duongDan(f.ten_luu) };
}

/* ── ĐỌC NỘI DUNG CHO TRỢ LÝ AI ──────────────────────────────
   Dùng utils/docVanBan.js. Kết quả trích chữ (Word/Excel) được nhớ tạm theo
   tên file lưu (file đính kèm không bao giờ bị sửa) để hỏi lại không phải trích lại. */
const boNhoVanBan = new Map();

async function trichCoNho(duongDanFile) {
  const khoa = path.basename(duongDanFile);
  if (boNhoVanBan.has(khoa)) return boNhoVanBan.get(khoa);
  const text = await vanBan.trichChu(duongDanFile);
  if (boNhoVanBan.size >= 100) boNhoVanBan.delete(boNhoVanBan.keys().next().value);
  boNhoVanBan.set(khoa, text);
  return text;
}

/* Trả về mảng content block theo định dạng Anthropic API (dùng trong tool_result). */
async function docChoAI(id) {
  const f = await layFile(id);
  return vanBan.docChoAI({ duongDan: f.duongDan, mime: f.mime, tenGoc: f.ten_goc }, trichCoNho);
}

async function xoa(nguoiDung, id) {
  await kiemTraFileCuaSite(nguoiDung, id);
  const f = await fileRepo.findById(id);
  if (!f) throw notFound('Không tìm thấy file');
  await fileRepo.remove(id);
  await xoaTrenDia([f]);
  await audit.ghiNhatKy({
    user: nguoiDung, action: 'delete', entity: 'tinh_hinh',
    entity_id: f.tinh_hinh_id, entity_name: f.ten_goc, detail: 'Xóa văn bản đính kèm',
  });
}

/* Dọn file trên đĩa sau khi bản ghi DB đã bị xóa (trực tiếp hoặc do CASCADE).
   Lỗi xóa file không làm hỏng thao tác chính. */
async function xoaTrenDia(rows) {
  await Promise.all(rows.map(r =>
    fs.promises.unlink(duongDan(r.ten_luu)).catch(() => {})
  ));
}


module.exports = {
  DUNG_LUONG_TOI_DA, ganFile, tai, layFile, layFileCuaNguoiDung, docChoAI, xoa, xoaTrenDia,
};

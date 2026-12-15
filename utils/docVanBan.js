/* ĐỌC NỘI DUNG VĂN BẢN CHO TRỢ LÝ AI — dùng chung cho:
     - văn bản đính kèm tình hình triển khai (services/tinhHinhFile.service.js)
     - file tải tạm lên khung chat         (services/chatFile.service.js)

   Định dạng hỗ trợ:
     - PDF : gửi nguyên file (base64) để Claude tự đọc — đọc được cả PDF scan
     - Word: trích chữ (mammoth cho .docx, word-extractor cho .doc)
     - Excel (.xlsx, .xls): trích từng sheet thành dạng CSV (SheetJS)

   Mọi nội dung chữ đều bị cắt còn SO_KY_TU_TOI_DA để không vượt giới hạn token. */
const fs   = require('fs');
const path = require('path');

const SO_KY_TU_TOI_DA   = 60000;
const SO_DONG_TOI_DA_MOI_SHEET = 2000;

/* Đuôi file -> MIME + chữ ký đầu file (chặn đổi đuôi file lạ thành .pdf).
   Lưu ý: .doc và .xls cùng chữ ký OLE2; .docx và .xlsx cùng chữ ký ZIP. */
const LOAI_FILE = {
  '.pdf':  { mime: 'application/pdf',    chuKy: '25504446' },         // %PDF
  '.doc':  { mime: 'application/msword', chuKy: 'd0cf11e0a1b11ae1' }, // OLE2
  '.docx': { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', chuKy: '504b0304' }, // ZIP
  '.xls':  { mime: 'application/vnd.ms-excel', chuKy: 'd0cf11e0a1b11ae1' }, // OLE2
  '.xlsx': { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', chuKy: '504b0304' }, // ZIP
};

const LA_EXCEL = new Set(['.xls', '.xlsx']);

/* Kiểm tra tên + nội dung file. Trả về { duoi, mime } hoặc ném lỗi (thông điệp tiếng Việt). */
function kiemTraFile(tenGoc, buffer, duoiChoPhep = Object.keys(LOAI_FILE)) {
  const duoi = path.extname(tenGoc).toLowerCase();
  const loai = duoiChoPhep.includes(duoi) ? LOAI_FILE[duoi] : null;
  if (!tenGoc || !loai) {
    return { loi: `Chỉ cho phép file ${duoiChoPhep.join(', ')}` };
  }
  if (!Buffer.isBuffer(buffer) || !buffer.length) return { loi: 'File rỗng' };
  if (!buffer.subarray(0, loai.chuKy.length / 2).equals(Buffer.from(loai.chuKy, 'hex'))) {
    return { loi: `Nội dung file "${tenGoc}" không đúng định dạng ${duoi}` };
  }
  return { duoi, mime: loai.mime };
}

const catBot = (text) => text.length > SO_KY_TU_TOI_DA
  ? text.slice(0, SO_KY_TU_TOI_DA) + '\n\n[... nội dung quá dài, phần còn lại đã bị lược bớt]'
  : text;

async function trichWord(duongDan) {
  let text;
  if (path.extname(duongDan).toLowerCase() === '.docx') {
    const mammoth = require('mammoth');
    text = (await mammoth.extractRawText({ path: duongDan })).value;
  } else {
    const WordExtractor = require('word-extractor');
    text = (await new WordExtractor().extract(duongDan)).getBody();
  }
  return catBot(String(text || '').replace(/\n{3,}/g, '\n\n').trim());
}

/* Excel -> mỗi sheet một khối "=== Sheet: tên ===" + CSV. Bỏ dòng trống,
   chỉ lấy tối đa SO_DONG_TOI_DA_MOI_SHEET dòng mỗi sheet (sheetRows giới hạn
   ngay lúc đọc nên file lớn không làm tràn bộ nhớ). */
async function trichExcel(duongDan) {
  const XLSX = require('@e965/xlsx');
  const buffer = await fs.promises.readFile(duongDan);
  const wb = XLSX.read(buffer, {
    type: 'buffer', dense: true, cellDates: true,
    sheetRows: SO_DONG_TOI_DA_MOI_SHEET + 1,
  });
  const phan = wb.SheetNames.map(ten => {
    const csv = XLSX.utils.sheet_to_csv(wb.Sheets[ten], { blankrows: false, dateNF: 'dd/mm/yyyy' })
      .split('\n').filter(d => d.replace(/,/g, '').trim()).join('\n');
    return `=== Sheet: ${ten} ===\n${csv || '(sheet trống)'}`;
  });
  return catBot(phan.join('\n\n'));
}

async function trichChu(duongDan) {
  return LA_EXCEL.has(path.extname(duongDan).toLowerCase())
    ? trichExcel(duongDan)
    : trichWord(duongDan);
}

/* Trả về mảng content block theo định dạng Anthropic API (dùng trong tool_result).
   trichChuCoNho: hàm trích chữ có bộ nhớ tạm (tùy chọn) do nơi gọi cung cấp. */
async function docChoAI({ duongDan, mime, tenGoc }, trichChuCoNho = trichChu) {
  if (mime === 'application/pdf') {
    const data = await fs.promises.readFile(duongDan);
    return [{
      type: 'document',
      source: { type: 'base64', media_type: 'application/pdf', data: data.toString('base64') },
      title: tenGoc,
    }];
  }
  const text = await trichChuCoNho(duongDan);
  const loai = LA_EXCEL.has(path.extname(duongDan).toLowerCase()) ? 'Bảng tính' : 'Văn bản';
  return [{
    type: 'text',
    text: `${loai} "${tenGoc}":\n\n${text || '(Không trích được chữ nào từ file này)'}`,
  }];
}

module.exports = { LOAI_FILE, kiemTraFile, trichChu, docChoAI };

/* TẦNG ROUTE — chỉ điều phối HTTP. Toàn bộ nghiệp vụ gom dữ liệu và
   gọi Claude API đã nằm ở services/chat.service.js. */
const express = require('express');
const router  = express.Router();

const chatService = require('../services/chat.service');
const chatFile    = require('../services/chatFile.service');
const ah = require('../middleware/asyncHandler');
const { requireAuth, requireNhapLieu } = require('../middleware/auth');

module.exports = (apiKey) => {

  router.post('/chat', requireAuth, ah(async (req, res) => {
    const { message, history, file_ids } = req.body || {};
    res.json(await chatService.hoiClaude(apiKey, message, req.session.user, history, file_ids));
  }));

  /* File tải tạm lên khung chat: body = nội dung file nhị phân thô,
     tên gốc ở header X-File-Name (encodeURIComponent) — giống upload văn bản tình hình. */
  router.post('/chat/files', requireAuth,
    express.raw({ type: () => true, limit: chatFile.DUNG_LUONG_TOI_DA }),
    ah(async (req, res) => {
      const tenGoc = decodeURIComponent(req.headers['x-file-name'] || '');
      res.json(await chatFile.tai(req.session.user, tenGoc, req.body));
    }));

  /* Áp dụng đề xuất cập nhật tình hình: đính kèm file tạm vào bản ghi tình hình vừa tạo */
  router.post('/chat/files/:id/attach', requireNhapLieu, ah(async (req, res) => {
    const tinhHinhId = parseInt(req.body?.tinh_hinh_id);
    res.json({ id: await chatFile.dinhKemVaoTinhHinh(req.session.user, req.params.id, tinhHinhId) });
  }));

  return router;
};

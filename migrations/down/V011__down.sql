-- V011 回滚：删除发票上传档案表（已上传文件保留在 uploads/ 目录，便于人工导出）
DROP TABLE IF EXISTS finance.invoice_file;

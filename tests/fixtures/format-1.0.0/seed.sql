-- 样本数据全部为虚构，只使用 v1.0.0 当时就有的列
INSERT INTO cards(id, name, bank, color, card_image, bill_day, repay_day, lead_days, limit_amount, notes, sort_order, created_at, updated_at)
VALUES (1, '测试卡', '示例银行', '#4F6EF7', '', 5, 25, 3, 10000, '', 0, '2026-01-01T00:00:00', '2026-01-01T00:00:00');
INSERT INTO bills(card_id, period, amount, due_date, paid, created_at, updated_at)
VALUES (1, '2026-01', 1234.5, '2026-01-25', 0, '2026-01-01T00:00:00', '2026-01-01T00:00:00');
INSERT INTO settings(key, value) VALUES ('app_name', 'Fiscus');

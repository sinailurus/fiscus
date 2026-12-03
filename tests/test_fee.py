# -*- coding: utf-8 -*-
"""年费逻辑重做专项验证（1.2.6-beta.2）：

- 未填年费日期也能保存并显示（「保存后无记录」回归）
- 刚性年费 / 量化减免条件（笔数/金额/积分）/ 手动减免 / 终生免年费 的入账判定
- 年费日到达：入账进当期账单、周期滚转、进度清零、防重复入账
"""
import datetime
import os
import sqlite3
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ["DATA_DIR"] = tempfile.mkdtemp(prefix="fiscus_feetest_")

import app.reminders as R          # noqa: E402
from app import db as app_db       # noqa: E402
from app.feebilling import _should_charge, run_billing_pass   # noqa: E402
from app.schedule import next_monthly                        # noqa: E402

results = []


def check(name, ok, extra=""):
    results.append((name, ok))
    print(f"{'PASS' if ok else 'FAIL'}  {name}  {extra}")


app_db.init_db()
conn = sqlite3.connect(os.path.join(os.environ["DATA_DIR"], "fiscus.db"))
conn.row_factory = sqlite3.Row

today = datetime.date.today()
now = datetime.datetime.now().isoformat(timespec="seconds")


def add_card(name, card_type="credit", repay_day=10):
    cur = conn.execute(
        "INSERT INTO cards (name, bank, repay_day, card_type, created_at, updated_at)"
        " VALUES (?,?,?,?,?,?)", (name, "测试银行", repay_day, card_type, now, now))
    return cur.lastrowid


def set_fee(card_id, **kw):
    cols = ("amount, next_date, rule_note, rigid, lifetime, waiver_type, "
            "target_value, done_value, waived_manual, charged_for")
    defaults = dict(amount=800, next_date="", rule_note="", rigid=0, lifetime=0,
                    waiver_type="", target_value=0, done_value=0,
                    waived_manual=0, charged_for="")
    defaults.update(kw)
    conn.execute(
        f"INSERT INTO fees (card_id, {cols}, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
        (card_id, defaults["amount"], defaults["next_date"], defaults["rule_note"],
         defaults["rigid"], defaults["lifetime"], defaults["waiver_type"],
         defaults["target_value"], defaults["done_value"], defaults["waived_manual"],
         defaults["charged_for"], now))

def card_state(card_id):
    row = conn.execute("SELECT * FROM cards WHERE id=?", (card_id,)).fetchone()
    return R.card_state(conn, row)


# ---- 1. 回归：未填年费日期也显示 ----
c1 = add_card("无日期卡")
set_fee(c1, amount=800, rule_note="刷 6 次免")
st = card_state(c1)["fee"]
check("未填日期年费仍显示", st is not None and st["amount"] == 800, str(st))
check("未填日期无倒计时", st["days"] is None and st["next_date"] == "")

# ---- 2. 入账判定矩阵 ----
def fee_row(**kw):
    row = dict(amount=800, rigid=0, lifetime=0, waiver_type="", target_value=0,
               done_value=0, waived_manual=0)
    row.update(kw)
    return row

check("刚性→入账", _should_charge(fee_row(rigid=1)))
check("量化未达标→入账", _should_charge(fee_row(waiver_type="count", target_value=6, done_value=3)))
check("量化达标→不入账", not _should_charge(fee_row(waiver_type="count", target_value=6, done_value=6)))
check("金额未达标→入账", _should_charge(fee_row(waiver_type="amount", target_value=50000, done_value=100)))
check("积分达标→不入账", not _should_charge(fee_row(waiver_type="points", target_value=5000, done_value=5000)))
check("未量化→不入账", not _should_charge(fee_row()))
check("终生免年费→不入账", not _should_charge(fee_row(rigid=1, lifetime=1)))
check("手动减免→不入账（覆盖刚性）", not _should_charge(fee_row(rigid=1, waived_manual=1)))
check("手动减免→不入账（未达标）",
      not _should_charge(fee_row(waiver_type="count", target_value=6, done_value=1, waived_manual=1)))

# ---- 3. 年费日到达：刚性卡入账 ----
c2 = add_card("刚性卡", repay_day=10)
fee_day = today - datetime.timedelta(days=1)          # 昨天到期，扫描应补处理
set_fee(c2, amount=800, next_date=fee_day.isoformat(), rigid=1)
n = run_billing_pass(conn, base=today)
row = conn.execute("SELECT * FROM fees WHERE card_id=?", (c2,)).fetchone()
bill = conn.execute("SELECT * FROM bills WHERE card_id=?", (c2,)).fetchone()
check("刚性入账处理 1 条", n == 1, f"n={n}")
check("账单已建含年费", bill is not None and bill["amount"] == 800, str(dict(bill) if bill else None))
check("账单期=年费日月份", bill["period"] == fee_day.isoformat()[:7])
check("账单截止日=当年还款日", bill["due_date"] == next_monthly(10, fee_day).isoformat())
check("周期滚转次年", row["next_date"] == (fee_day.replace(year=fee_day.year + 1)).isoformat(),
      row["next_date"])
check("charged_for 防重", row["charged_for"] == fee_day.isoformat())
n2 = run_billing_pass(conn, base=today)
check("二次扫描不重复入账", n2 == 0 and conn.execute(
    "SELECT COUNT(*) FROM bills WHERE card_id=?", (c2,)).fetchone()[0] == 1)

# ---- 4. 达标卡：不入账但滚转 ----
c3 = add_card("达标卡")
set_fee(c3, amount=800, next_date=(today - datetime.timedelta(days=1)).isoformat(),
        waiver_type="count", target_value=6, done_value=6)
run_billing_pass(conn, base=today)
row = conn.execute("SELECT * FROM fees WHERE card_id=?", (c3,)).fetchone()
check("达标不入账", conn.execute("SELECT COUNT(*) FROM bills WHERE card_id=?", (c3,)).fetchone()[0] == 0)
check("达标滚转+进度清零", row["done_value"] == 0 and row["next_date"] >
      today.isoformat(), f"done={row['done_value']} nd={row['next_date']}")

# ---- 5. 手动减免：不入账，滚转后复位 ----
c4 = add_card("手动减免卡")
set_fee(c4, amount=800, next_date=(today - datetime.timedelta(days=1)).isoformat(),
        rigid=1, waived_manual=1)
run_billing_pass(conn, base=today)
row = conn.execute("SELECT * FROM fees WHERE card_id=?", (c4,)).fetchone()
check("手动减免不入账", conn.execute("SELECT COUNT(*) FROM bills WHERE card_id=?", (c4,)).fetchone()[0] == 0)
check("滚转后手动减免复位", row["waived_manual"] == 0)

# ---- 6. 终生免年费：完全不处理 ----
c5 = add_card("终生免卡")
old_day = (today - datetime.timedelta(days=30)).isoformat()
set_fee(c5, amount=800, next_date=old_day, lifetime=1)
run_billing_pass(conn, base=today)
row = conn.execute("SELECT * FROM fees WHERE card_id=?", (c5,)).fetchone()
check("终生免不入账不滚转", conn.execute(
    "SELECT COUNT(*) FROM bills WHERE card_id=?", (c5,)).fetchone()[0] == 0
    and row["next_date"] == old_day)
check("终生免无年费提醒", card_state(c5)["fee"]["alert"] is False)
check("终生免显示状态", card_state(c5)["fee"]["lifetime"] is True)

# ---- 7. 借记卡：不入账但滚转 ----
c6 = add_card("借记卡", card_type="debit", repay_day=0)
set_fee(c6, amount=50, next_date=(today - datetime.timedelta(days=1)).isoformat(), rigid=1)
run_billing_pass(conn, base=today)
row = conn.execute("SELECT * FROM fees WHERE card_id=?", (c6,)).fetchone()
check("借记卡不入账", conn.execute("SELECT COUNT(*) FROM bills WHERE card_id=?", (c6,)).fetchone()[0] == 0)
check("借记卡滚转", row["next_date"] > today.isoformat())

# ---- 8. 已有账单追加不覆盖 ----
bill = conn.execute("SELECT * FROM bills WHERE card_id=? AND period=?",
                    (c2, fee_day.isoformat()[:7])).fetchone()
conn.execute("UPDATE bills SET amount=1000 WHERE id=?", (bill["id"],))
conn.execute("UPDATE fees SET charged_for='', next_date=? WHERE card_id=?",
             (fee_day.isoformat(), c2))
run_billing_pass(conn, base=today)
bill = conn.execute("SELECT * FROM bills WHERE card_id=? AND period=?",
                    (c2, fee_day.isoformat()[:7])).fetchone()
check("已有账单追加年费", bill["amount"] == 1800, str(bill["amount"]))

# ---- 9. 旧数据迁移：目标笔数 → 笔数量化 ----
c7 = add_card("旧数据卡")
conn.execute(
    "INSERT INTO fees (card_id, amount, next_date, target_count, done_count, updated_at)"
    " VALUES (?,?,?,?,?,?)", (c7, 800, "2027-01-01", 6, 2, now))
conn.commit()
app_db.init_db()          # 重跑迁移
row = conn.execute("SELECT * FROM fees WHERE card_id=?", (c7,)).fetchone()
check("旧目标笔数迁移为笔数条件", row["waiver_type"] == "count" and row["target_value"] == 6
      and row["done_value"] == 2, f"{row['waiver_type']}/{row['target_value']}")
check("迁移后状态含进度", card_state(c7)["fee"]["waived_possible"] is True)

# ---- 10. 状态层：手动减免与达标显示 ----
conn.execute("UPDATE fees SET waiver_type='count', target_value=6, done_value=3 WHERE card_id=?", (c7,))
st = card_state(c7)["fee"]
check("未达标显示还差", st["remaining"] == 3 and st["waived"] is False)
conn.execute("UPDATE fees SET waived_manual=1 WHERE card_id=?", (c7,))
st = card_state(c7)["fee"]
check("手动减免达标态", st["waived"] is True and st["waived_manual"] is True)

conn.close()
fails = [n for n, ok in results if not ok]
print(f"\n{'='*40}\n年费专项 {len(results) - len(fails)}/{len(results)} 通过")
if fails:
    print("失败项：", fails)
    sys.exit(1)

# -*- coding: utf-8 -*-
"""年费自动入账（1.2.6-beta.2）。

规则（产品口径）：
- 刚性年费，或量化减免条件（笔数/金额/积分）在年费收取日前未达标 →
  年费金额在年费收取日计入该卡当期账单（信用卡）；
- 减免条件已达标、手动勾选「本周期年费已减免」、或未设置量化条件 → 不入账；
- 「终生（有效期内）免年费」的卡完全不参与入账与年费提醒；
- 每个周期只处理一次：处理完滚动次年、进度清零、手动减免复位，
  charged_for 记录已处理的年费日防止重复入账。
"""
import time
import traceback

from .db import get_setting, set_setting
from .schedule import add_years, next_monthly, parse, today


def _should_charge(fee) -> bool:
    """入账判定。fee 为 fees 表行。"""
    if fee["lifetime"]:
        return False
    if fee["waived_manual"]:
        return False          # 手动减免可覆盖刚性年费（用户主动豁免当期）
    if fee["rigid"]:
        return True
    if fee["waiver_type"] in ("count", "amount", "points") and fee["target_value"] > 0:
        return fee["done_value"] < fee["target_value"]
    return False              # 未量化条件无法自动判定，不入账（提醒照常）


def run_billing_pass(conn, base=None) -> int:
    """扫描全部卡片年费，对到达收取日的周期做入账/滚转。返回处理条数。"""
    base = base or today()
    processed = 0
    fees = conn.execute(
        "SELECT f.*, c.card_type, c.repay_day, c.deleted_at "
        "FROM fees f JOIN cards c ON c.id = f.card_id "
        "WHERE c.deleted_at='' AND f.next_date != '' AND f.charged_for != f.next_date"
    ).fetchall()
    for fee in fees:
        if fee["lifetime"]:
            continue          # 终生免年费：完全不参与入账与周期滚转
        nd = parse(fee["next_date"])
        if nd is None or nd > base:
            continue
        if _should_charge(fee) and fee["card_type"] == "credit" and fee["amount"] > 0:
            period = nd.isoformat()[:7]
            due = next_monthly(fee["repay_day"], nd).isoformat()
            bill = conn.execute(
                "SELECT id, amount FROM bills WHERE card_id=? AND period=?",
                (fee["card_id"], period)).fetchone()
            now = time.strftime("%Y-%m-%dT%H:%M:%S")
            if bill:
                # 已标记还清的历史账单也追加（保持账目完整，用户可自行撤销重记）
                conn.execute(
                    "UPDATE bills SET amount=?, updated_at=? WHERE id=?",
                    (round(bill["amount"] + fee["amount"], 2), now, bill["id"]))
            else:
                conn.execute(
                    "INSERT INTO bills (card_id, period, amount, due_date, paid, "
                    "created_at, updated_at) VALUES (?,?,?,?,0,?,?)",
                    (fee["card_id"], period, fee["amount"], due, now, now))
        # 无论入账与否，本周期处理完毕：滚转次年、进度清零、手动减免复位
        conn.execute(
            "UPDATE fees SET next_date=?, done_value=0, done_count=0, waived_manual=0, "
            "charged_for=?, updated_at=? WHERE id=?",
            (add_years(nd, 1).isoformat(), fee["next_date"],
             time.strftime("%Y-%m-%dT%H:%M:%S"), fee["id"]))
        processed += 1
    return processed


def fee_billing_loop() -> None:
    """后台线程：启动先跑一遍（补处理停机期间到期的周期），之后每天跑一次。"""
    try:
        from .db import db
        with db() as conn:
            run_billing_pass(conn)
    except Exception:
        traceback.print_exc()
    while True:
        time.sleep(3600)
        try:
            from .db import db
            with db() as conn:
                key = "last_fee_billing_date"
                if get_setting(conn, key, "") == today().isoformat():
                    continue
                run_billing_pass(conn)
                set_setting(conn, key, today().isoformat())
        except Exception:
            traceback.print_exc()

# -*- coding: utf-8 -*-
"""提醒快照：卡片、账单、年费、权益的当前状态一次算清。

页内概览条、卡面徽章、日历视图、邮件提醒共用这一份计算，
保证任何入口看到的倒计时完全一致。
"""
import datetime
import sqlite3

from .db import get_setting
from .schedule import add_years, next_monthly, parse, roll_next, today

URGENT_DAYS_DEFAULT = 3      # 橙色临期阈值（天）
FEE_LEAD_DEFAULT = 30        # 年费提前提醒（天）
BENEFIT_LEAD_DEFAULT = 14    # 权益清零提前提醒（天）

CARD_FIELDS = (
    "id", "name", "bank", "color", "card_image", "bill_day",
    "repay_day", "lead_days", "limit_amount", "notes", "sort_order",
    "bank_logo", "report_combined", "network", "level", "card_type",
)


def _urgent_days(conn: sqlite3.Connection) -> int:
    try:
        return int(get_setting(conn, "notify_urgent_days", str(URGENT_DAYS_DEFAULT)) or URGENT_DAYS_DEFAULT)
    except ValueError:
        return URGENT_DAYS_DEFAULT


def card_state(conn: sqlite3.Connection, row: sqlite3.Row, base: datetime.date | None = None) -> dict:
    """单张卡的展示状态（下次还款、金额、年费、权益）。"""
    base = base or today()
    card = {k: row[k] for k in CARD_FIELDS}
    card["image_url"] = f"/api/cards/image/{row['card_image']}" if row["card_image"] else ""
    card["bank_logo_url"] = f"/api/cards/bank-logo/{row['bank_logo']}" if row["bank_logo"] else ""

    # ---- 借记卡：无账单无还款，跳过还款倒计时（中性值：不欠款、不进提醒与汇总） ----
    if row["card_type"] == "debit":
        card.update({
            "next_due": "", "next_due_days": None, "next_period": "",
            "bill_amount": None, "bill_paid": True, "bill_id": None,
        })
        return _fee_benefit_state(conn, row, card, base)

    # ---- 还款：有未还账单 → 最早一期未还账单锚定倒计时（SubDeck 前期同款教训：
    #      不许惰性滚动吞掉逾期义务，过期=负数天，还清才看下个周期）----
    unpaid = conn.execute(
        "SELECT * FROM bills WHERE card_id=? AND paid=0 ORDER BY period LIMIT 1",
        (row["id"],),
    ).fetchone()
    if unpaid:
        period = unpaid["period"]
        due_date = (
            parse(unpaid["due_date"]) if unpaid["due_date"]
            else next_monthly(row["repay_day"], parse(f"{period}-01"))
        )
        bill = unpaid
    else:
        next_due = next_monthly(row["repay_day"], base)
        period = next_due.isoformat()[:7]                   # 该还款日所属账单期 YYYY-MM
        bill = conn.execute(
            "SELECT * FROM bills WHERE card_id=? AND period=?", (row["id"], period)
        ).fetchone()
        due_date = parse(bill["due_date"]) if bill and bill["due_date"] else next_due
    days = (due_date - base).days
    card["next_due"] = due_date.isoformat()
    card["next_due_days"] = days
    card["next_period"] = period
    card["bill_amount"] = bill["amount"] if bill else None   # None=未录入金额
    card["bill_paid"] = bool(bill["paid"]) if bill else False
    card["bill_id"] = bill["id"] if bill else None
    return _fee_benefit_state(conn, row, card, base)


def _fee_benefit_state(conn: sqlite3.Connection, row: sqlite3.Row, card: dict, base: datetime.date) -> dict:
    """年费 + 权益状态（信用卡与借记卡共用）。"""
    # ---- 年费 ----
    fee = conn.execute("SELECT * FROM fees WHERE card_id=?", (row["id"],)).fetchone()
    fee_state = None
    # 1.2.6-beta.2 修复：next_date 不再是硬前置（此前未填日期时保存成功但不显示=「无记录」假象）
    if fee and (fee["amount"] > 0 or fee["target_value"] > 0 or fee["rule_note"]):
        rigid = bool(fee["rigid"])
        lifetime = bool(fee["lifetime"])
        nd = parse(fee["next_date"])
        fee_days = (nd - base).days if nd else None
        wtype = "" if (rigid or lifetime) else fee["waiver_type"]
        has_target = wtype in ("count", "amount", "points") and fee["target_value"] > 0
        need = fee["target_value"] - fee["done_value"]
        waived_manual = bool(fee["waived_manual"])
        fee_state = {
            "amount": fee["amount"],
            "next_date": nd.isoformat() if nd else "",
            "days": fee_days,
            "rule_note": fee["rule_note"],
            "rigid": rigid,
            "lifetime": lifetime,
            "waived_manual": waived_manual,
            "waiver_type": wtype,
            "target_value": fee["target_value"],
            "done_value": fee["done_value"],
            "remaining": round(max(0, need), 2),
            "waived_possible": has_target,
            # 达成判定：手动勾选当期已减免 > 量化条件达标；终生免年费恒为 True
            "waived": True if lifetime or waived_manual
                      else ((fee["done_value"] >= fee["target_value"]) if has_target else None),
            # 终生免年费不产生年费提醒
            "alert": (not lifetime) and fee_days is not None and fee_days <= FEE_LEAD_DEFAULT
                     and (rigid or not has_target or need > 0),
        }
    card["fee"] = fee_state

    # ---- 权益 ----
    benefits = []
    for b in conn.execute(
        "SELECT * FROM benefits WHERE card_id=? ORDER BY id", (row["id"],)
    ).fetchall():
        remaining = max(0, b["total"] - b["used"])
        exp = b["expire_date"] if b["expire_type"] == "date" else roll_next(b["next_reset"], b["cycle"])
        exp_d = parse(exp)
        exp_days = (exp_d - base).days if exp_d else None
        benefits.append({
            "id": b["id"], "name": b["name"], "total": b["total"], "used": b["used"],
            "remaining": remaining,
            "expire_type": b["expire_type"], "expire_date": exp,
            "days": exp_days,
            "alert": remaining > 0 and exp_days is not None and exp_days <= BENEFIT_LEAD_DEFAULT,
        })
    card["benefits"] = benefits
    card["benefit_alert"] = any(b["alert"] for b in benefits)
    return card


def snapshot(conn: sqlite3.Connection) -> dict:
    """全局快照：卡列表状态 + 概览汇总 + 未来事件流。"""
    base = today()
    urgent = _urgent_days(conn)
    cards = []
    for row in conn.execute("SELECT * FROM cards WHERE deleted_at='' ORDER BY sort_order, id"):
        cards.append(card_state(conn, row, base))

    # 概览：未还卡金额合计 + 最近一个临期事件
    total_due = 0.0
    has_unpaid = False
    nearest = None                      # (days, 文案, card_id)
    events = []                         # 未来 60 天事件流（日历/时间线共用）
    for c in cards:
        if c["card_type"] == "debit":
            continue   # 借记卡：无账单无还款，不进汇总与事件流
        if not c["bill_paid"]:
            has_unpaid = True
            if c["bill_amount"] is not None:
                total_due += c["bill_amount"]
        if c["bill_paid"]:
            label = f"{c['name']} · 本期已还"
        elif c["next_due_days"] < 0:
            label = f"{c['name']} · 已逾期 {-c['next_due_days']} 天"
        else:
            label = f"{c['name']} · {c['next_due'][5:]} 到期"
        cand = (c["next_due_days"], label, c["id"])
        if not c["bill_paid"] and (nearest is None or cand[0] < nearest[0]):
            nearest = cand
        events.append({
            "date": c["next_due"], "days": c["next_due_days"], "kind": "repay",
            "card_id": c["id"], "card_name": c["name"], "title": "还款日",
            "amount": c["bill_amount"], "paid": c["bill_paid"],
        })
        f = c["fee"]
        if f and f["alert"] and f["days"] is not None:
            events.append({
                "date": f["next_date"], "days": f["days"], "kind": "fee",
                "card_id": c["id"], "card_name": c["name"], "title": "年费",
                "remaining": f["remaining"], "amount": f["amount"],
                "rigid": f["rigid"],
            })
        for b in c["benefits"]:
            if b["alert"]:
                events.append({
                    "date": b["expire_date"], "days": b["days"], "kind": "benefit",
                    "card_id": c["id"], "card_name": c["name"], "title": f"{b['name']}清零",
                    "remaining": b["remaining"],
                })
    events.sort(key=lambda e: (e["date"], e["kind"]))

    return {
        "today": base.isoformat(),
        "urgent_days": urgent,
        "cards": cards,
        "summary": {
            "total_due": round(total_due, 2),
            "has_unpaid": has_unpaid,
            "nearest": {"days": nearest[0], "text": nearest[1], "card_id": nearest[2]} if nearest else None,
        },
        "events": events,
    }


def notify_entries(conn: sqlite3.Connection, lead_days: int) -> list[dict]:
    """邮件扫描（双节点，2026-11-26 定稿）：

    - statement：当天为账单日 → 出账提醒一次（出的是本期账单，注意下期还款日）；
    - repay：最后还款日前 N 天及当天 → 还款提醒（已还的不催）。
      N 取卡级 lead_days（0 = 跟随全局 lead_days）。
    """
    base = today()
    out = []
    snap = snapshot(conn)
    for c in snap["cards"]:
        if c["card_type"] == "debit":
            continue   # 借记卡：无账单无还款，不出账单日提醒与还款提醒
        # 节点一：账单日当天，出账提醒
        if c["bill_day"] and base.day == c["bill_day"]:
            out.append({
                "kind": "statement", "card": c["name"], "title": "账单日出账",
                "date": base.isoformat(), "days": 0,
                "detail": f"本期账单已出，最后还款日 {c['next_due']}",
                "bank": c["bank"], "color": c["color"],
                "image_url": c["image_url"], "bank_logo_url": c["bank_logo_url"],
                "bill_day": c["bill_day"],
            })
        # 节点二：还款日前 N 天及当天（N = 卡级 lead_days 或全局）
        lead = c["lead_days"] if c["lead_days"] else lead_days
        if not c["bill_paid"] and c["next_due_days"] <= lead:
            amount = "未录入金额" if c["bill_amount"] is None else f"{c['bill_amount']:g} 元"
            out.append({
                "kind": "repay", "card": c["name"], "title": "还款提醒",
                "date": c["next_due"], "days": c["next_due_days"],
                "detail": f"应还 {amount}；宽限以银行 App 显示为准",
                "bank": c["bank"], "color": c["color"],
                "image_url": c["image_url"], "bank_logo_url": c["bank_logo_url"],
                "bill_day": c["bill_day"],
                "combined": bool(c["report_combined"]),
            })
        f = c["fee"]
        if f and f["alert"] and f["days"] is not None and f["days"] <= lead_days:
            unit = {"count": "笔", "amount": "元", "points": "分"}.get(f["waiver_type"], "")
            if f["rigid"]:
                extra = "（刚性年费，年费日计入账单）"
            elif f["waived_manual"]:
                extra = "（本周期已减免）"
            elif f["waived_possible"] and f["remaining"] > 0:
                extra = f"，还差 {f['remaining']:g} {unit}免年费"
            elif f["waived_possible"]:
                extra = "（减免条件已达标）"
            else:
                extra = ""
            out.append({
                "kind": "fee", "card": c["name"], "title": "年费提醒",
                "date": f["next_date"], "days": f["days"],
                "detail": f"年费 {f['amount']:g} 元{extra or '，即将收取'}",
            })
        for b in c["benefits"]:
            if b["alert"] and b["days"] <= lead_days:
                out.append({
                    "kind": "benefit", "card": c["name"], "title": f"{b['name']}即将清零",
                    "date": b["expire_date"], "days": b["days"],
                    "detail": f"剩 {b['remaining']} 次，{b['expire_date'][5:]} 失效",
                })
    return out

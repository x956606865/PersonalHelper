"""Run against native PostgreSQL or a workbench URI using default psycopg adapters."""
import json
import os
from datetime import datetime, timezone

import psycopg

query = """
SELECT order_no, status, created_at FROM ops.driver_orders
WHERE order_no = %s AND created_at >= %s AND created_at < %s
"""
start = datetime.fromisoformat("2026-11-26T08:00:00.123456+08:00")
end = datetime.fromisoformat("2026-11-27T08:00:00.123456+08:00")
orders = []
with psycopg.connect(os.environ["DATABASE_URL"], application_name="QA 订单核对") as conn:
    for number in (42, 577481):
        [(order_no, status, created_at)] = conn.execute(query, (number, start, end)).fetchall()
        orders.append([order_no, status, created_at.astimezone(timezone.utc).isoformat()])
    try:
        conn.execute("SELECT phone FROM ops.driver_orders WHERE order_no = %s", (42,))
    except psycopg.DatabaseError as error:
        denial = error.sqlstate
        conn.rollback()
    else:
        raise AssertionError("手机号读取应被拒绝")

print(json.dumps({"driver": psycopg.__version__, "orders": orders, "denial": denial}, ensure_ascii=False))

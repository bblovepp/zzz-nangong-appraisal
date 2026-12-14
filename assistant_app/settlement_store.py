"""Per-user confirmed 富豪场 results, independent of the OCR history."""
import base64
from contextlib import closing
from datetime import date
import hashlib
import json
import os
from pathlib import Path
import secrets
import sqlite3


def checked_record(row):
    if not isinstance(row,dict):
        raise ValueError("无效的结算记录。")
    pairs = row.get("counts")
    if not (isinstance(pairs,list) and len(pairs)==5 and
            all(isinstance(p,list) and len(p)==2 and all(type(v) is int for v in p)
                and 0 <= p[0] <= p[1] <= p[0]*12 for p in pairs)
            and sum(p[1] for p in pairs) <= 120
            and (not row.get("active") or any(p[0] for p in pairs))):
        raise ValueError("请检查五种品质的件数和占格，总占格须在 1～120 格。")
    note, day = row.get("note",""), row.get("day","")
    if not isinstance(note,str) or len(note)>160 or not isinstance(day,str):
        raise ValueError("日期或备注无效。")
    try:
        day = date.fromisoformat(day).isoformat()
    except ValueError:
        raise ValueError("请检查结算日期。") from None
    data = dict(day=day,counts=pairs,note=note,active=row.get("active") is True)
    for field in ("value","cost"):
        amount = row.get(field)
        if amount is not None and not (type(amount) is int and 0 <= amount <= 999999999):
            raise ValueError("金额请填非负整数原币。")
        data[field] = amount
    return data


class Settlements:
    def __init__(self):
        base = Path(os.environ.get("LOCALAPPDATA",Path.home())) / "南宫羽估价计算器"
        self.path = base / "settlements.sqlite3"

    def connect(self):
        self.path.parent.mkdir(parents=True,exist_ok=True)
        db = sqlite3.connect(self.path,timeout=4)
        db.execute("""CREATE TABLE IF NOT EXISTS results(
            id TEXT PRIMARY KEY, rev INTEGER NOT NULL, data TEXT NOT NULL,
            digest TEXT UNIQUE, photo BLOB)""")
        return db

    def records(self):
        with closing(self.connect()) as db:
            return [dict(json.loads(data),id=key,rev=rev,hasPhoto=bool(pic)) for key,rev,data,pic in
                    db.execute("SELECT id,rev,data,digest IS NOT NULL FROM results ORDER BY rowid DESC")]

    def image(self,key):
        with closing(self.connect()) as db:
            row = db.execute("SELECT photo FROM results WHERE id=?",(key,)).fetchone()
            return row[0] if row else None

    def change(self, payload):
        if not isinstance(payload,dict):
            raise ValueError("无效的操作。")
        key, rev, action = payload.get("id"), payload.get("rev"), payload.get("action")
        if action not in ("save","delete") or (key is not None and
                (not isinstance(key,str) or type(rev) is not int)):
            raise ValueError("无效的操作。")
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            if action=="delete":
                cursor = db.execute("DELETE FROM results WHERE id=? AND rev=?",(key,rev))
            else:
                data = json.dumps(checked_record(payload),ensure_ascii=False)
                if key is not None:
                    cursor = db.execute("UPDATE results SET data=?,rev=rev+1 WHERE id=? AND rev=?",
                                        (data,key,rev))
                else:
                    digest = photo = None
                    if payload.get("photo"):
                        raw = payload["photo"]
                        if not isinstance(raw,str) or not raw.startswith("data:image/jpeg;base64,"):
                            raise ValueError("截图格式无效。")
                        photo = base64.b64decode(raw.split(",",1)[1],validate=True)
                        if not photo.startswith(b"\xff\xd8\xff"):
                            raise ValueError("截图格式无效。")
                        digest = hashlib.sha256(photo).hexdigest()
                        if db.execute("SELECT 1 FROM results WHERE digest=?",(digest,)).fetchone():
                            raise ValueError("这张截图已保存，请在下方记录里修改。")
                    cursor = db.execute("INSERT INTO results VALUES(?,1,?,?,?)",
                                        (secrets.token_hex(16),data,digest,photo))
            if not cursor.rowcount:
                raise ValueError("这条结算已在其他窗口修改或删除，请刷新后核对。")

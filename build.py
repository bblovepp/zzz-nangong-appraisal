"""Resolve the local catalog and embed item icons for the calculator."""
import base64
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def assemble(matches):
    catalog = read_json(ROOT / "catalog.json")
    ids = {row["id"] for row in catalog}
    if matches.keys() - ids:
        raise ValueError("核图结果含有未知的截图编号")
    used = set()
    packed = []
    for row in catalog:
        choices = {item["gameId"]: item["name"] for item in row["candidates"]}
        key = row["id"]
        confirmed = row.get("confirmed")
        game_id = matches.get(key, confirmed)
        if game_id is None and len(choices) == 1:
            game_id = next(iter(choices))
        if game_id is not None:
            if game_id not in choices or game_id in used or (confirmed and confirmed != game_id):
                raise ValueError(f"{key} 的映射有重复或与已核数据冲突")
            used.add(game_id)
        data = (ROOT / "icons" / f"{key}.webp").read_bytes()
        icon = "data:image/webp;base64," + base64.b64encode(data).decode("ascii")
        fields = [row[k] for k in ("rarity", "type", "width", "height", "price", "count")]
        fields.extend([choices.get(game_id), icon])
        if game_id is None:
            fields.append(list(choices.values()))
        packed.append(fields)
    return packed, len(used)

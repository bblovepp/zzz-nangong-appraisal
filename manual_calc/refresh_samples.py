"""Regenerate the offline rich-room snapshot from pinned, data-only GitHub files."""
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
from urllib.request import urlopen

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
GRADES = 'ZSABC'
TYPES = ['音像文件', '收藏纪念', '战术装备', '工业物资', '珠宝饰品', '日用服饰']
SOURCES = {
    'catalog': ('Wuwang777/zzz-auction', '04945b788c3d5988072a898c6a06b4e2a4917afc',
                'assets/strategies/calc_exact/auction-data-3.4.json',
                '8f4a3157abfadd8940b2aefba86a01ecd564498c8e2924429737468d7c0691fa'),
    'items': ('yyRobin1134/auction-tycoon', 'cdc3552d98c9d0f6ce62d969841e49d9e70dc3ba',
              'auction_tycoon/item_priors.json',
              '1eba05db7dc0e39821be10c04946657206f80a182cf2df71ddbf328d1f2a9747'),
    'boards': ('caop23/ZenlessZoneZero-Auction', '25e25d2ba9822370e34ce91cbfba825bdbcc3975',
               'data/replays/valuation-samples.json',
               '53dc11dd577b9250a105537419c0fbb7889f8c169a8d657893c754b61988d210'),
    'grades': ('LLsetnow/ZZZ-Auction-Sim', '2621458e60dea962b81f56ac6e91e303cb6f4a81',
               'data/matches_dataset.json',
               '394483965c37404e5345f12b725a64bcaa58e03f89fe1bbb009013dc779436fa'),
    'vip_grid': ('abradakabera-byte/zzz-auction-helper', '71a1443adf969cf47899f11a521b2244ea7d7a29',
              'data/my_vip_stats.json',
              '04022092bed6fc178573fc4ed21962071f2c41a27b2228d019e46a06cad17a4c'),
    'vip_history': ('abradakabera-byte/zzz-auction-helper', '71a1443adf969cf47899f11a521b2244ea7d7a29',
              'data/history.json',
              'c5d2a101b6e792e4011d76d15c97c602623be9a54191cda40088b454b075eddb'),
    'rooms': ('abradakabera-byte/zzz-auction-helper', '71a1443adf969cf47899f11a521b2244ea7d7a29',
              'data/bidking_meta.json',
              '6d44c66a0a94d65ce9805878641e425e408e2c159efa48573b5413250c9cf3a9'),
}


def fetch(key):
    repo, commit, name, digest = SOURCES[key]
    with urlopen(f'https://raw.githubusercontent.com/{repo}/{commit}/{name}', timeout=30) as f:
        data = f.read()
    if sha256(data).hexdigest() != digest:
        raise ValueError(f'Unexpected source content in {name}')
    return json.loads(data)


def item_key(row):
    return GRADES[row['rarity']], TYPES[row['type']], row['width'], row['height'], row['price']


def validate_catalog(upstream, catalog):
    matches = json.loads((ROOT/'neon-matches.json').read_bytes())
    expected = {i['id']: (i['q'],i['cat'],i['w'],i['h'],i['price']) for i in upstream['items']}
    for i in catalog:
        game_id = matches.get(i['id'], i.get('confirmed') or i['candidates'][0]['gameId'])
        if expected.pop(game_id) != item_key(i):
            raise ValueError(f'Check catalog item {game_id} before changing its weights')
    if expected or len(catalog) != 355 or upstream['priceStep'] != 50:
        raise ValueError('Catalog changed')


def add_verified_grids(catalog, baseline, quality):
    # Room 3 is the 100,000-entry rich venue. Verify the room and match each
    # board against its independently published settlement. Do not use the
    # reconstructed prices or item identities for catalogue weights.
    from datetime import datetime
    stages = fetch('rooms')['stages']
    if not any((s['stage_id'], s['key'], s['entry_fee']) == (3, 'vip', 100000)
               for s in stages):
        raise ValueError('Unverified rich venue')
    history = {(s['real_value'], s['paid']): datetime.fromisoformat(s['timestamp'])
               for s in fetch('vip_history') if s['room_type'] == 'vip'}
    source = fetch('vip_grid')['rooms']['vip']
    sizes = {g: {i['width'] * i['height'] for i in catalog if GRADES[i['rarity']] == g}
             for g in GRADES}
    seen, extra = set(), Counter()
    for row in source['rounds']:
        if row['grid_verified'] is not True:
            continue
        key = row['real_value'], row['paid']
        date = datetime.fromisoformat(row['timestamp'])
        stats = row['rarity_stats']
        n, area = row['items_count'], row['occupied_cells']
        if (key in seen or key not in history or abs((date-history[key]).total_seconds()) > 2
                or not '2026-12-12' <= date.date().isoformat() <= '2026-12-17'
                or not 0 < n <= area <= 120 or area < 90 or set(stats) != set(GRADES)
                or sum(v['count'] for v in stats.values()) != n
                or sum(v['cells'] for v in stats.values()) != area
                or row['real_value'] <= 0
                or abs(row['reconstructed_value']-row['real_value']) > .08*row['real_value']):
            raise ValueError('Inconsistent VIP board '+row['timestamp'])
        for j, g in enumerate(GRADES):
            count, cells = stats[g]['count'], stats[g]['cells']
            if not 0 <= count <= cells <= area:
                raise ValueError('Invalid counts for '+g)
            possible = {0}
            for _ in range(count):
                possible = {a+b for a in possible for b in sizes[g] if a+b <= cells}
            if cells not in possible:
                raise ValueError('Invalid grade occupancy for '+g)
            baseline[j][0] += count
            baseline[j][1] += cells
            extra[g] += count
        seen.add(key)
    if len(seen) != source['aggregated']['verified_count']:
        raise ValueError('Unexpected number of VIP grids')
    quality.update(extra)
    return len(seen), extra.total()


def snapshot():
    catalog = json.loads((ROOT/'catalog.json').read_bytes())
    validate_catalog(fetch('catalog'), catalog)
    variants = Counter(map(item_key, catalog))
    valid_prices = {(g, w*h, p) for g, _, w, h, p in variants}

    # Four Auction-Lab settlements and three individually checked Bilibili boards.
    baseline = [[8,26],[74,240],[94,291],[34,80],[31,76]]
    boards = fetch('boards')
    for board in boards.values():
        if not 0 < sum(a*len(vals) for _,a,vals in board) <= 120:
            raise ValueError('Invalid occupied tile total')
        for g, a, prices in board:
            if any((g,a,p) not in valid_prices for p in prices):
                raise ValueError('Unknown price/area combination')
            baseline[GRADES.index(g)][0] += len(prices)
            baseline[GRADES.index(g)][1] += a*len(prices)

    # This source reports grouped observations, not individual names.
    items = fetch('items')
    n = items['reconciled_live']
    if n != items['exclusions']['rich_tier'] or items['reconciled_archive']:
        raise ValueError('Check venue breakdown')
    freq, excluded = Counter(), []
    for g,t,w,h,p,count in items['counts']:
        if (g,w*h,p) not in valid_prices or count <= 0:
            raise ValueError('Invalid observation')
        baseline[GRADES.index(g)][0] += count
        baseline[GRADES.index(g)][1] += count*w*h
        if (g,t,w,h,p) in variants:
            freq[g,t,w,h,p] += count
        else:
            excluded.append([g,t,w,h,p,count])

    # Counts only. These records do not report separate tile totals for each grade.
    ids, quality = set(), Counter()
    for row in fetch('grades')['records']:
        if (row['venue'] != '富豪场' or row['entry_fee'] != 100000 or
                not '20261206' <= row['match_dir'][:8] <= '20261208' or
                not isinstance(row['won'], bool) or row['match_id'] in ids):
            continue
        counts = row['quality_counts']
        if (set(counts) != set(GRADES) or min(counts.values()) < 0 or
                not 0 < sum(counts.values()) == row['item_count'] <= row['occupied_cells'] <= 120 or
                row['box_value'] != row['winner_net'] + row['winner_total_cost']):
            raise ValueError('Check settlement ' + row['match_id'])
        ids.add(row['match_id'])
        quality.update(counts)

    extra_boards, extra_count = add_verified_grids(catalog, baseline, quality)

    # Jeffreys smoothing over distinct (grade, category, width, height, price)
    # groups. Share a group's mass once between all catalog names it covers.
    alpha = 0.5
    by_grade = Counter()
    for k in variants:
        by_grade[k[0]] += freq[k] + alpha
    weights = {}
    for i in catalog:
        k = item_key(i)
        weights[i['id']] = quality[k[0]] / quality.total() * (freq[k]+alpha) / by_grade[k[0]] / variants[k]
    if abs(sum(weights.values())-1) > 1e-10 or min(weights.values()) <= 0:
        raise ValueError('Invalid probability distribution')
    return dict(asOf='2026-12-26', boardCount=7+len(boards)+n+extra_boards, tiles=baseline,
                additionalBoards=extra_boards, additionalCount=extra_count,
                qualityBoards=len(ids)+extra_boards, qualityCounts=[quality[g] for g in GRADES],
                itemBoards=n, itemCount=freq.total(), excluded=excluded, alpha=alpha, weights=weights)


if __name__ == '__main__':
    data = snapshot()
    print({k:v for k,v in data.items() if k != 'weights'})
    (HERE/'rich-data.json').write_text(json.dumps(data, ensure_ascii=False, indent=2)+'\n', encoding='utf8')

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
    'catalog': ('Wuwang777/zzz-auction', 'f20755279356b372bd1663f7582aac99d41b86b2',
                'assets/strategies/calc_exact/auction-data-3.4.json',
                '8f4a3157abfadd8940b2aefba86a01ecd564498c8e2924429737468d7c0691fa'),
    'items': ('yyRobin1134/auction-tycoon', '2bc15860076f163281c4a787ce8a6347327fcb41',
              'auction_tycoon/item_priors.json',
              '1eba05db7dc0e39821be10c04946657206f80a182cf2df71ddbf328d1f2a9747'),
    'boards': ('caop23/ZenlessZoneZero-Auction', '3427bdefddbd311568c2543366983ea97eb0ba95',
               'data/replays/valuation-samples.json',
               '53dc11dd577b9250a105537419c0fbb7889f8c169a8d657893c754b61988d210'),
    'grades': ('LLsetnow/ZZZ-Auction-Sim', '2621458e60dea962b81f56ac6e91e303cb6f4a81',
               'data/matches_dataset.json',
               '394483965c37404e5345f12b725a64bcaa58e03f89fe1bbb009013dc779436fa'),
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
    return dict(asOf='2026-12-14', boardCount=7+len(boards)+n, tiles=baseline,
                qualityBoards=len(ids), qualityCounts=[quality[g] for g in GRADES],
                itemBoards=n, itemCount=freq.total(), excluded=excluded, alpha=alpha, weights=weights)


if __name__ == '__main__':
    data = snapshot()
    print({k:v for k,v in data.items() if k != 'weights'})
    (HERE/'rich-data.json').write_text(json.dumps(data, ensure_ascii=False, indent=2)+'\n', encoding='utf8')

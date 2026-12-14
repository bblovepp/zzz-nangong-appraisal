(function (global) {
  'use strict';

  function gcd(a, b) {
    while (b) [a, b] = [b, a % b];
    return a;
  }

  function intField(value, min, max, label) {
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new Error(label + '应为 ' + min + '～' + max + ' 的整数。');
    }
    return value;
  }

  function scaledAverage(value, precision) {
    const raw = String(value == null ? '' : value).trim().replace(/，/g, ',');
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(raw)) {
      throw new Error('请输入完整的正数均价。');
    }
    const [whole, decimals = ''] = raw.replace(/,/g, '').split('.');
    if (/[1-9]/.test(decimals.slice(precision))) {
      throw new Error('均价的小数位超出所选显示精度。');
    }
    const scaled = Number(whole) * 10 ** precision +
      Number(decimals.slice(0, precision).padEnd(precision, '0'));
    if (!Number.isSafeInteger(scaled) || scaled <= 0 || scaled > 1e11) {
      throw new Error('均价须为有效范围内的正数。');
    }
    return scaled;
  }

  function normalizeItems(items) {
    if (!Array.isArray(items) || !items.length) throw new Error('所选分组没有目录物品。');
    // For equal prices, the smallest item always admits at least as many layouts by area.
    const lowestArea = new Map();
    for (const [index, {p, a}] of items.entries()) {
      intField(p, 1, 100000000, '目录单价');
      intField(a, 1, 120, '目录占格');
      if (!lowestArea.has(p) || a < lowestArea.get(p).a) lowestArea.set(p, {p, a, index});
    }
    return Array.from(lowestArea.values()).sort((x, y) => x.p - y.p);
  }

  function boundsByArea(items, maxCount, maxArea) {
    const types = new Map();
    for (const {p, a} of items) {
      const range = types.get(a) || {a, low: p, high: p};
      range.low = Math.min(range.low, p);
      range.high = Math.max(range.high, p);
      types.set(a, range);
    }
    const lows = [new Float64Array(maxArea + 1)];
    const highs = [new Float64Array(maxArea + 1)];
    for (let n = 1; n <= maxCount; n++) {
      const low = new Float64Array(maxArea + 1).fill(Infinity);
      const high = new Float64Array(maxArea + 1).fill(-Infinity);
      for (const t of types.values()) {
        for (let budget = t.a; budget <= maxArea; budget++) {
          low[budget] = Math.min(low[budget], lows[n - 1][budget - t.a] + t.low);
          high[budget] = Math.max(high[budget], highs[n - 1][budget - t.a] + t.high);
        }
      }
      lows.push(low);
      highs.push(high);
    }
    return {lows, highs};
  }

  function totalsForCount(n, scaled, precision, rounding, budget, bounds, step) {
    const scale = 10 ** precision;
    let low, high;
    if (rounding === 'nearest') {
      // Closed endpoints retain both possibilities at an exact half of a display unit.
      low = Math.ceil((2 * scaled - 1) * n / (2 * scale));
      high = Math.floor((2 * scaled + 1) * n / (2 * scale));
    } else {
      low = Math.ceil(scaled * n / scale);
      high = Math.ceil((scaled + 1) * n / scale) - 1;
    }
    low = Math.max(low, bounds.lows[n][budget]);
    high = Math.min(high, bounds.highs[n][budget]);
    const totals = [];
    for (let t = Math.ceil(low / step) * step; t <= high; t += step) totals.push(t);
    return totals;
  }

  function lowerBound(prices, target) {
    let l = 0, r = prices.length;
    while (l < r) {
      const mid = (l + r) >>> 1;
      if (prices[mid] < target) l = mid + 1;
      else r = mid;
    }
    return l;
  }

  function bestPairs(pool) {
    const best = new Map();
    for (let i = 0; i < pool.length; i++) {
      for (let j = i; j < pool.length; j++) {
        const price = pool[i].p + pool[j].p;
        const area = pool[i].a + pool[j].a;
        if (!best.has(price) || area < best.get(price).area) {
          best.set(price, {area, indices: [pool[i].index, pool[j].index]});
        }
      }
    }
    return best;
  }

  function findWitness(n, total, budget, pool, bounds, previous, work, pairs) {
    const minArea = Math.min(...pool.map(row => row.a));
    const minPrice = pool[0].p;
    const maxPrice = pool[pool.length - 1].p;
    const choices = pool.filter(({p, a}) => a + (n - 1) * minArea <= budget &&
      p + (n - 1) * minPrice <= total && p + (n - 1) * maxPrice >= total);
    if (!choices.length) return false;
    const prices = choices.map(r => r.p);
    const base = prices[0];
    const prefix = [];
    let diffStep = 0;
    const byPrice = new Map();
    for (const item of choices) {
      diffStep = gcd(diffStep, item.p - base);
      prefix.push(diffStep);
      byPrice.set(item.p, item);
    }
    if (diffStep && (total - n * base) % diffStep) return false;
    const singleItem = byPrice.get(total / n);
    if (singleItem && n * singleItem.a <= budget) {
      return {area: n * singleItem.a, indices: Array(n).fill(singleItem.index)};
    }
    if (choices.length === 1 || n === 1) return false;
    if (n === 2) {
      const pair = pairs.get(total);
      return pair && pair.area <= budget ? pair : false;
    }

    // Combining two already constructed smaller groups is also a concrete witness.
    for (let left = 1; left <= Math.floor(n / 2); left++) {
      const a = previous[left], b = previous[n - left];
      if (!a || !b) continue;
      for (const [subtotal, first] of a) {
        const second = b.get(total - subtotal);
        if (second && first.area + second.area <= budget) {
          return {area: first.area + second.area, indices: first.indices.concat(second.indices)};
        }
      }
    }
    // A repeated price plus two or three individual items often resolves sparse totals.
    for (const anchor of choices) {
      const pair = pairs.get(total - anchor.p * (n - 2));
      if (pair && anchor.a * (n - 2) + pair.area <= budget) {
        return {area: anchor.a * (n - 2) + pair.area, indices: Array(n - 2).fill(anchor.index).concat(pair.indices)};
      }
    }
    if (n === 3) return false;
    for (const anchor of choices) {
      const bulkArea = anchor.a * (n - 3), remaining = total - anchor.p * (n - 3);
      if (bulkArea + 3 * minArea > budget || remaining < 3 * base) continue;
      for (const single of choices) {
        const pair = pairs.get(remaining - single.p);
        if (pair && bulkArea + single.a + pair.area <= budget) {
          return {area: bulkArea + single.a + pair.area,
            indices: Array(n - 3).fill(anchor.index).concat(single.index, pair.indices)};
        }
      }
    }
    if (n === 4) return false;
    const pivot = lowerBound(prices, total / n);
    for (let i = pivot - 1; i >= 0; i--) {
      const left = choices[i];
      for (let j = pivot; j < choices.length; j++) {
        const right = choices[j];
        const rightCount = (total - n * left.p) / (right.p - left.p);
        if (!Number.isInteger(rightCount) || rightCount < 0 || rightCount > n) continue;
        const area = (n - rightCount) * left.a + rightCount * right.a;
        if (area <= budget) {
          return {area, indices: Array(n - rightCount).fill(left.index).concat(Array(rightCount).fill(right.index))};
        }
      }
    }
    if (choices.length === 2) return false;

    // Traverse price multisets in descending order; a work limit never rules a row out.
    let local = Math.min(16000, work.remaining);
    function search(count, target, space, last) {
      if (bounds.lows[count][space] > target || bounds.highs[count][space] < target ||
          count * base > target || count * prices[last] < target) return false;
      if (prefix[last] && (target - count * base) % prefix[last]) return false;
      if (count === 1) {
        const item = byPrice.get(target);
        return item && target <= prices[last] && item.a <= space ? {area: item.a, indices: [item.index]} : false;
      }
      const first = lowerBound(prices, target / count);
      const maxItem = target - (count - 1) * base;
      for (let j = first; j <= last && prices[j] <= maxItem; j++) {
        if (local <= 0) return null;
        local--; work.remaining--;
        const candidate = choices[j];
        if (candidate.a + (count - 1) * minArea > space) continue;
        const rest = search(count - 1, target - candidate.p, space - candidate.a, j);
        if (rest === null) return null;
        if (rest !== false) {
          rest.area += candidate.a;
          rest.indices.push(candidate.index);
          return rest;
        }
      }
      return false;
    }
    return search(n, total, budget, choices.length - 1);
  }

  function solve({average, precision = 2, rounding = 'nearest', minCount = 1,
                  maxCount = 120, maxArea = 120, items}) {
    intField(precision, 0, 2, '小数位数');
    intField(minCount, 1, 120, '最少件数');
    intField(maxCount, 1, 120, '最多件数');
    intField(maxArea, 1, 120, '占格上限');
    if (minCount > maxCount) throw new Error('最少件数不能大于最多件数。');
    if (rounding !== 'nearest' && rounding !== 'truncate') throw new Error('未知的均价显示规则。');
    const scaled = scaledAverage(average, precision);
    const pool = normalizeItems(items);
    const step = pool.reduce((g, row) => gcd(g, row.p), 0);
    const minPrice = pool[0].p, maxPrice = pool[pool.length - 1].p;
    const last = Math.min(maxCount, Math.floor(maxArea / Math.min(...pool.map(row => row.a))));
    const rows = [], previous = [];
    const work = {remaining: 180000};
    if (last < minCount) return {rows, step, minPrice, maxPrice};
    const bounds = boundsByArea(pool, last, maxArea);
    const pairs = bestPairs(pool);
    for (let n = minCount; n <= last; n++) {
      const totals = totalsForCount(n, scaled, precision, rounding, maxArea, bounds, step);
      for (const total of totals) {
        const witness = findWitness(n, total, maxArea, pool, bounds, previous, work, pairs);
        if (witness === false) continue;
        if (witness !== null) {
          if (!previous[n]) previous[n] = new Map();
          previous[n].set(total, witness);
        }
        const row = {count: n, total, status: witness === null ? 'possible' : 'confirmed'};
        if (witness) row.witness = witness.indices;
        rows.push(row);
      }
    }
    return {rows, step, minPrice, maxPrice};
  }


  function tailSpec(value, precision, mode) {
    intField(precision, 1, 2, '小数位数');
    const text = String(value == null ? '' : value).normalize('NFKC').trim();
    const match = /^(?:0?\.)?(\d+)$/.exec(text);
    if (!match || match[1].length > (mode === 'lastDigit' ? 1 : precision)) {
      throw new Error(mode === 'lastDigit' ? '最后一位请填 0～9 的一个数字。' : '请填显示的小数部分，例如 .50。');
    }
    const suffix = match[1];
    const scale = 10 ** precision;
    const tail = Number(suffix.padEnd(precision, '0'));
    return {
      matches: display => mode === 'lastDigit' ? display % 10 === Number(suffix) : display === tail,
      description: mode === 'lastDigit'
        ? (precision === 2 ? '百分位为 ' : '十分位为 ') + suffix
        : '小数部分 .' + String(tail).padStart(precision, '0'),
      scale
    };
  }

  // Addition of n catalog prices can only reach certain remainders modulo n.
  function matchesRemainder(remainder, n, spec, rounding) {
    const numerator = remainder * spec.scale;
    const lower = Math.floor(numerator / n);
    if (rounding === 'truncate') return spec.matches(lower);
    const doubled = 2 * (numerator - lower * n);
    return (doubled <= n && spec.matches(lower)) ||
      (doubled >= n && spec.matches((lower + 1) % spec.scale));
  }

  function latticeLimits(n, base, step, period, allowed, lo, hi) {
    let low = Infinity, high = -Infinity;
    const origin = n * base;
    const lowUnit = Math.ceil((lo - origin) / step);
    const highUnit = Math.floor((hi - origin) / step);
    for (let i = 0; i < period; i++) {
      if (!allowed[i]) continue;
      const left = lowUnit + ((i - lowUnit) % period + period) % period;
      const right = highUnit - ((highUnit - i) % period + period) % period;
      if (left > right) continue;
      low = Math.min(low, origin + left * step);
      high = Math.max(high, origin + right * step);
    }
    return {low, high};
  }

  function boundWitness(pool, count, space, values) {
    const indices = [];
    for (; count > 0; count--) {
      const item = pool.find(({p, a}) => a <= space && values[count-1][space-a] + p === values[count][space]);
      indices.push(item.index);
      space -= item.a;
    }
    return indices;
  }

  function exactTailLimits(pool, n, cap, base, step, period, minArea, allowed, work) {
    const constrained = n * Math.max(...pool.map(item => item.a)) > cap;
    const slack = constrained ? cap - n * minArea : 0;
    const size = (slack + 1) * period;
    // Same residue and tile cost: only the two extreme prices can set a bound.
    const choices = new Map();
    for (const item of pool) {
      const extra = constrained ? item.a - minArea : 0;
      if (extra > slack) continue;
      const residue = ((item.p - base) / step) % period;
      const key = extra * period + residue;
      const before = choices.get(key);
      if (before) {
        if (item.p < before.low.p) before.low = item;
        if (item.p > before.high.p) before.high = item;
      } else choices.set(key, {extra, residue, low:item, high:item});
    }
    const options = [...choices.values()];
    const cost = n * size * options.length;
    if (cost > Math.min(1200000, work.dp)) return null;
    work.dp -= cost;
    let low = new Float64Array(size).fill(Infinity);
    let high = new Float64Array(size).fill(-Infinity);
    let nextLow = new Float64Array(size), nextHigh = new Float64Array(size);
    // Each choice determines the previous area and residue, so only its index is needed.
    const lowChoice = new Uint16Array(n * size), highChoice = new Uint16Array(n * size);
    low[0] = high[0] = 0;
    for (let count = 0; count < n; count++) {
      nextLow.fill(Infinity); nextHigh.fill(-Infinity);
      for (let at = 0; at < size; at++) {
        if (low[at] === Infinity) continue;
        const cells = Math.floor(at / period), prev = at % period;
        for (let k = 0; k < options.length; k++) {
          const item = options[k];
          const space = cells + item.extra;
          if (space > slack) continue;
          const pos = space * period + (prev + item.residue) % period;
          if (low[at] + item.low.p < nextLow[pos]) {
            nextLow[pos] = low[at] + item.low.p;
            lowChoice[count * size + pos] = k;
          }
          if (high[at] + item.high.p > nextHigh[pos]) {
            nextHigh[pos] = high[at] + item.high.p;
            highChoice[count * size + pos] = k;
          }
        }
      }
      [low, nextLow] = [nextLow, low];
      [high, nextHigh] = [nextHigh, high];
    }
    let bottom = Infinity, top = -Infinity, bottomAt = -1, topAt = -1;
    for (let i = 0; i < size; i++) {
      if (allowed[i % period]) {
        if (low[i] < bottom) {bottom = low[i]; bottomAt = i;}
        if (high[i] > top) {top = high[i]; topAt = i;}
      }
    }
    function recover(at, trace, side) {
      if (at < 0) return null;
      const indices = [];
      for (let count = n - 1; count >= 0; count--) {
        const choice = options[trace[count * size + at]];
        indices.push(choice[side].index);
        const cells = Math.floor(at / period) - choice.extra;
        const residue = (at % period - choice.residue + period) % period;
        at = cells * period + residue;
      }
      return indices;
    }
    return {low:bottom, high:top, lowWitness:recover(bottomAt,lowChoice,'low'),
      highWitness:recover(topAt,highChoice,'high')};
  }

  function solveTail({tail, mode = 'fraction', precision = 2, rounding = 'nearest',
                      minCount = 1, maxCount = 120, maxArea = 120, items}) {
    intField(minCount, 1, 120, '最少件数');
    intField(maxCount, 1, 120, '最多件数');
    intField(maxArea, 1, 120, '占格上限');
    if (minCount > maxCount) throw new Error('最少件数不能大于最多件数。');
    if (!['fraction','lastDigit'].includes(mode)) throw new Error('未知的尾数输入方式。');
    if (!['nearest','truncate'].includes(rounding)) throw new Error('未知的均价显示规则。');
    const spec = tailSpec(tail, precision, mode);
    const pool = normalizeItems(items);
    const minArea = Math.min(...pool.map(item => item.a));
    const last = Math.min(maxCount, Math.floor(maxArea / minArea));
    const bounds = boundsByArea(pool, last, maxArea);
    const pairs = bestPairs(pool);
    const work = {dp:20000000, remaining:60000};
    const rows = [];
    for (let count = minCount; count <= last; count++) {
      const eligible = pool.filter(({a}) => a + (count - 1) * minArea <= maxArea);
      const base = eligible[0].p;
      const step = eligible.reduce((g,item) => gcd(g,item.p - base),0) || 1;
      const period = count / gcd(count, step);
      const allowed = Array.from({length:period}, (_,i) =>
        matchesRemainder((i * step) % count,count,spec,rounding));
      if (!allowed.some(Boolean)) continue;
      let low = bounds.lows[count][maxArea], high = bounds.highs[count][maxArea];
      let verified = true, lowWitness, highWitness;
      if (allowed.every(Boolean)) {
        lowWitness = boundWitness(eligible, count, maxArea, bounds.lows);
        highWitness = low === high ? lowWitness : boundWitness(eligible, count, maxArea, bounds.highs);
      } else {
        const exact = exactTailLimits(eligible,count,maxArea,base,step,period,minArea,allowed,work);
        if (exact) {
          ({low, high, lowWitness, highWitness} = exact);
        } else {
          const limits = latticeLimits(count,base,step,period,allowed,low,high);
          low = limits.low; high = limits.high;
          if (low > high) continue;
          const left = findWitness(count,low,maxArea,eligible,bounds,[],work,pairs);
          if (left === false && low === high) continue;
          const right = low === high ? left : findWitness(count,high,maxArea,eligible,bounds,[],work,pairs);
          verified = Boolean(left && right);
          if (verified) {lowWitness = left.indices; highWitness = right.indices;}
        }
      }
      if (low <= high) {
        const row = {n:count,lo:low,hi:high,verified};
        if (verified) {row.lowWitness = lowWitness; row.highWitness = highWitness;}
        rows.push(row);
      }
    }
    return {rows, description:spec.description};
  }

  const api = {solve, solveTail};
  global.AvgEngine = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis === 'undefined' ? window : globalThis);

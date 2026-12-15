(function (global) {
  'use strict';

  function mount(host, compute, context) {
    const section = document.createElement('section');
    section.className = 'mean-ocr';
    section.innerHTML = [
      '<h2>开局收藏与均价识别</h2>',
      '<div class="controls" data-ocr-controls>',
      '<button type="button" class="primary" data-ocr-capture>识别游戏画面</button>',
      '<button type="button" data-ocr-open>导入截图</button>',
      '<button type="button" data-watch aria-pressed="false">开启自动识别</button>',
      '<select data-interval aria-label="自动识别间隔"><option value="1">每 1 秒</option><option value="2" selected>每 2 秒</option><option value="3">每 3 秒</option><option value="5">每 5 秒</option></select>',
      '<label class="watch-fill"><input type="checkbox" data-autofill checked>回填新均价</label>',
      '<input type="file" accept="image/png,image/jpeg,image/webp,image/bmp,.bmp" data-ocr-file hidden>',
      '</div>',
      '<p class="hint" data-watch-state role="status" hidden></p>',
      '<p class="hint" data-ocr-hint></p>',
      '<p class="ocr-status" role="status" data-ocr-status></p>',
      '<details data-ocr-preview hidden><summary>查看这次截到的游戏画面</summary>',
      '<img alt="本次识别时截取的游戏画面" style="display:block;max-width:100%;height:auto;margin-top:8px">',
      '<a download="绝区零-均价识别原图.png" hidden>保存这次原图</a></details>',
      '<div class="ocr-choices" data-ocr-choices></div>',
      '<section class="ocr-history" data-ocr-history hidden aria-label="最近识别">',
      '<h3>最近三条识别记录</h3><ol data-ocr-history-list></ol></section>'
    ].join('');
    host.prepend(section);
    const find = selector => section.querySelector(selector);
    const controls = find('[data-ocr-controls]');
    const hint = find('[data-ocr-hint]');
    const status = find('[data-ocr-status]');
    const choices = find('[data-ocr-choices]');
    const captureButton = find('[data-ocr-capture]');
    const preview = find('[data-ocr-preview]');
    const previewImage = preview.querySelector('img');
    const download = preview.querySelector('a');
    const fileInput = find('[data-ocr-file]');
    const desktop = location.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)
      && location.pathname.endsWith('/');
    if (!desktop) {
      controls.hidden = true;
      hint.textContent = '离线网页可手动输入均价。需要识别游戏画面或截图时，请解压 Windows 版并运行「南宫羽估价助手.exe」。';
      return;
    }
    let session = new EventSource('session');
    window.addEventListener('pagehide', () => session.close());
    window.addEventListener('pageshow', event => { if (event.persisted) session = new EventSource('session'); });
    const form = host.querySelector('form');
    const field = name => form.elements.namedItem(name);
    const precisionHint = document.createElement('p');
    precisionHint.className = 'hint';
    precisionHint.textContent = '识别完整均价时，按当前设置与线索小数位数中较高的精度试算。';
    form.querySelector('details').append(precisionHint);
    hint.textContent = '开局先露出收藏轮廓，再打开「已有线索 → 记录」。右侧自动合计收藏和线索净增。也可用 Ctrl + V 粘贴游戏截图或整条均价线索。';
    let pending = null;
    let reads = Promise.resolve();
    const historyPanel = find('[data-ocr-history]');
    const historyList = find('[data-ocr-history-list]');
    let historyUpdated = false;
    const watch = find('[data-watch]'), interval = find('[data-interval]');
    const watchState = find('[data-watch-state]'), fill = find('[data-autofill]');
    const round = global.RoundSummary.mount(context,form,recall,clearRound);
    let watching = false, epoch = 0, timer;
    function report(text) {
      watchState.hidden = false;
      watchState.textContent = text;
    }
    function pause() {
      if (!watching) return;
      watching = false;
      epoch++;
      clearTimeout(timer);
      watch.setAttribute('aria-pressed','false');
      watch.textContent = '开启自动识别';
      report('已暂停，保留本局汇总。');
    }
    function schedule(id, ms) {
      timer = setTimeout(() => {
        reads = reads.then(async () => {
          if (id !== epoch || !watching) return;
          const start = performance.now();
          if (!pending && !host.hidden) await read({method:'watch',id});
          if (id === epoch && watching) {
            schedule(id,Math.max(250,1000*Number(interval.value)-(performance.now()-start)));
          }
        });
      },ms);
    }
    watch.onclick = () => {
      if (watching) return pause();
      watching = true;
      watch.setAttribute('aria-pressed','true');
      watch.textContent = '暂停自动识别';
      report('自动识别中 · 正在检查棋盘和线索记录。');
      schedule(++epoch,0);
    };
    window.addEventListener('pagehide',pause);

    function clearRound() {
      pause();
      clearRecognition();
      resetPreview();
      historyUpdated = true;
      showHistory([]);
      round.reset();
      for (const name of ['value','quality','category','shape','area','least','most']) field(name).value = '';
      compute();
      report('已清空本局。下一局露出棋盘后，点「开启自动识别」。');
      // Let an in-flight OCR finish first, then discard its history before any new read.
      reads = reads.then(async () => {
        try {
          const response = await fetch('ocr/clear',{method:'POST',credentials:'omit'});
          if (!response.ok) throw new Error();
        } catch {
          setError('本局汇总已清空，最近三条未能清除，请再点一次「清空本局」。');
        }
      });
    }

    function recall(c,r) {
      clearRecognition();
      use(c.mean,false,c.count ?? (c.pick && r.n === c.pick ? c.pick : undefined),c.tiles);
    }

    function showHistory(entries) {
      const rows = document.createDocumentFragment();
      for (const entry of entries.slice(0, 3)) {
        const row = document.createElement('li');
        if (entry.mode) {
          const button = document.createElement('button');
          button.type = 'button';
          const label = document.createElement('span');
          label.textContent = entry.text;
          const action = document.createElement('span');
          action.className = 'history-action';
          action.textContent = '回填';
          button.append(label, action);
          button.addEventListener('click', () => {
            clearRecognition();
            use(entry, false);
          });
          row.append(button);
        } else {
          row.textContent = entry.text;
        }
        rows.append(row);
      }
      historyList.replaceChildren(rows);
      historyPanel.hidden = !historyList.childElementCount;
    }

    async function loadHistory() {
      try {
        const response = await fetch('ocr/history', {credentials: 'omit'});
        if (!response.ok) return;
        const result = await response.json();
        // A capture may finish before the initial history request returns.
        if (!historyUpdated && Array.isArray(result.history)) showHistory(result.history);
      } catch {
        // New OCR results will also supply the latest history.
      }
    }
    loadHistory();

    function clearRecognition() {
      pending = null;
      captureButton.disabled = false;
      choices.replaceChildren();
      status.textContent = '';
      status.classList.remove('warn');
      section.removeAttribute('aria-busy');
    }

    function setError(message) {
      status.classList.add('warn');
      status.textContent = message;
    }

    function use(clue, latest, count, tiles) {
      const places = clue.mode === 'full' ? Math.max(Number(field('precision').value), clue.precision) : clue.precision;
      for (const name of ['mode', 'value', 'unit', 'quality', 'category', 'shape']) {
        field(name).value = clue[name] ?? '';
      }
      field('precision').value = String(places);
      field('least').value = field('most').value = count || '';
      field('area').value = tiles || '';
      compute();
      status.classList.remove('warn');
      status.textContent = (latest ? '已填入最新均价：' : '已填入：') + clue.text +
        (clue.category === '4' ? '（珠宝只用于反推，不计入合计）' : '');
    }

    function showCandidates(candidates, latestIndex, message, history) {
      const hasLatest = Number.isInteger(latestIndex) && latestIndex >= 0 && latestIndex < candidates.length;
      if (hasLatest && Array.isArray(history) && candidates.every(clue =>
        history.some(entry => entry.mode && entry.text === clue.text))) {
        // Each candidate already has its own recall button in the history.
        use(candidates[latestIndex], true);
        return;
      }
      function select(index) {
        use(candidates[index], hasLatest && index === latestIndex);
        Array.from(choices.children).forEach((button, i) => {
          button.setAttribute('aria-pressed', String(i === index));
          button.classList.toggle('primary', i === index);
        });
      }
      if (candidates.length === 1 && latestIndex !== null) {
        select(0);
        return;
      }
      candidates.forEach((clue, index) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = (hasLatest && index === latestIndex ? '最新 · ' : '') + clue.text;
        button.setAttribute('aria-pressed', 'false');
        button.addEventListener('click', () => select(index));
        choices.append(button);
      });
      if (hasLatest) select(latestIndex);
      else status.textContent = message || '识别到 ' + candidates.length + ' 条均价线索，点选要使用的一条。';
    }

    function resetPreview() {
      preview.hidden = true;
      preview.open = false;
      previewImage.removeAttribute('src');
      download.hidden = true;
      download.removeAttribute('href');
    }

    function recognize(method, body) {
      if (method === 'capture' && pending?.method === 'capture') return;
      clearRecognition();
      resetPreview();
      if (!watching) watchState.hidden=true;
      const request = {method, body};
      pending = request;
      captureButton.disabled = method === 'capture';
      section.setAttribute('aria-busy', 'true');
      status.textContent = method === 'capture' ? '正在读取游戏所在的屏幕。如果游戏被遮住，请在 3 秒内切回。' : '正在识别棋盘和均价线索…';
      // Windows OCR finishes an active read even when the browser cancels its request.
      reads = reads.then(() => read(request));
    }

    async function read(request) {
      const {method, body} = request;
      const auto = method === 'watch';
      const valid = () => auto ? request.id === epoch && watching && !pending : pending === request;
      if (!valid()) return;
      try {
        const response = await fetch('ocr/' + method, {
          method: 'POST',
          credentials: 'omit',
          headers: body ? {'Content-Type': body.type || 'application/octet-stream'} : {},
          body
        });
        const result = await response.json();
        if (!valid()) return;
        if (!response.ok) throw new Error(result.message || '读取失败，请重新识别。');
        if (result.skip) {
          report(result.skip === 'same' ? '自动识别中 · 棋盘和记录未变，等待新线索。' :
            '自动识别中 · 等待完整棋盘或「已有线索 → 记录」。');
          return;
        }
        const update = round.ingest(result,auto);
        const clues = [...(result.candidates || []), ...(result.facts || [])];
        const onlyJewels = clues.length > 0 && clues.every(c => c.category === '4');
        if (auto) {
          report('自动识别中 · '+(onlyJewels && !result.board ? '珠宝线索不计入合计。' :
            update.changed ? '已更新本局汇总。' :
            result.facts?.length || result.candidates?.length ? '没有新增线索。' : '未读到可用线索。'));
          if (!update.changed && !result.preview) return;
          resetPreview();
        }
        if (Array.isArray(result.history)) {
          historyUpdated = true;
          showHistory(result.history);
        }
        if ((auto || method === 'capture') && typeof result.preview === 'string' && result.preview.startsWith('data:image/jpeg;base64,')) {
          previewImage.src = result.preview;
          preview.hidden = false;
          if (typeof result.original === 'string' && /^ocr\/frame\/[A-Za-z0-9_-]+\.png$/.test(result.original)) {
            download.href = result.original;
            download.hidden = false;
          }
        }
        if (!Array.isArray(result.candidates) || !result.candidates.length) {
          if (result.board && !result.facts?.length && !result.recognizedInfo && result.latestIndex !== null) {
            status.classList.remove('warn');
            status.textContent = result.board.covered ? '棋盘右侧被遮挡，收起记录后再识别完整盘面。' :
              '已识别收藏，点右侧轮廓查看物品价格和概率。';
          } else if (result.facts?.length || (result.recognizedInfo === true && result.message)) {
            status.classList.remove('warn');
            status.textContent = onlyJewels ? '已识别珠宝线索，留作心算。' : result.message;
          } else {
            setError(result.message || '没有识别到单件均价，请截取包含线索文字和完整数字的区域。');
          }
        } else if (auto && (!fill.checked || !update.newest || form.contains(document.activeElement))) {
          status.textContent = result.latestIndex !== null && result.candidates.every(c => c.category === '4')
            ? '珠宝均价只用于反推，可从最近三条识别记录回填。'
            : result.message || '均价已记入本局，点右侧「反推」可回填。';
          status.classList.toggle('warn',result.latestIndex === null);
        } else {
          choices.replaceChildren();
          showCandidates(result.candidates, result.latestIndex, result.message, result.history);
        }
      } catch (error) {
        if (!valid()) return;
        if (auto) {
          if (error instanceof TypeError || error instanceof SyntaxError) {
            pause();
            report('未能连接本机识别服务，已暂停。请重新打开计算器。');
          } else report('自动识别中 · '+error.message);
          return;
        }
        setError(error instanceof TypeError || error instanceof SyntaxError
          ? '未能连接本机识别服务，请重新运行「南宫羽估价助手.exe」。' : error.message);
      } finally {
        if (pending === request) {
          pending = null;
          captureButton.disabled = false;
          section.removeAttribute('aria-busy');
        }
      }
    }

    captureButton.addEventListener('click', () => recognize('capture', null));
    find('[data-ocr-open]').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => {
      const image = fileInput.files[0];
      fileInput.value = '';
      if (image) recognize('image', image);
    });
    document.addEventListener('paste', event => {
      if (host.hidden) return;
      const image = Array.from(event.clipboardData?.items || [])
        .find(item => item.kind === 'file' && item.type.startsWith('image/'))?.getAsFile();
      if (image) {
        event.preventDefault();
        recognize('image', image);
      }
    });
    form.addEventListener('input', clearRecognition);
    form.addEventListener('change', clearRecognition);
    form.addEventListener('submit', clearRecognition);
    form.querySelector('[data-example]').addEventListener('click', clearRecognition);
    return {panel:round.panel,pause};
  }
  global.MeanOCR = {mount};
})(globalThis);

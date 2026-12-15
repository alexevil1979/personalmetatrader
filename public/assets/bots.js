'use strict';
(() => {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  const TF_LBL = { '1': 'M1', '3': 'M3', '5': 'M5', '15': 'M15', '30': 'M30', '60': 'H1', '120': 'H2', '240': 'H4', '360': 'H6', '720': 'H12', D: 'D1' };
  const COLORS = ['#2962ff', '#26a69a', '#ab47bc', '#ff9800', '#ef5350', '#00bcd4', '#ffd54f'];

  let csrf = '', bots = [], chart = null, chartSeries = [], chartMode = 'bots', bTab = 'trades';
  let livePrices = {}, ws = null, wsSubs = '', wsTimer = null, renderRaf = null;
  let scriptsList = [];
  let inspBotId = 0, inspReqSeq = 0, inspData = null, cChart = null, cMain = null, cExtras = [], cPriceLines = [], cMarkersApi = null;
  let emergState = null, guard = null;

  async function api(m, p, body) {
    const o = { method: m, credentials: 'same-origin', headers: { 'X-CSRF-Token': csrf } };
    if (body !== undefined) { o.headers['Content-Type'] = 'application/json'; o.body = JSON.stringify(body); }
    const r = await fetch('/api/' + p, o);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
    return j;
  }

  function applyTheme(t) {
    const light = t === 'light';
    document.documentElement.classList.toggle('light', light);
    document.body.classList.toggle('light', light);
    const themeOpts = {
      layout: { background: { color: light ? '#ffffff' : '#0e1117' }, textColor: light ? '#1b1f2a' : '#d1d4dc' },
      grid: { vertLines: { color: light ? '#e5e8ef' : '#1b212e' }, horzLines: { color: light ? '#e5e8ef' : '#1b212e' } },
    };
    if (chart) chart.applyOptions(themeOpts);
    if (cChart) cChart.applyOptions(themeOpts);
  }

  function fmtUsd(v, sign = false) {
    const n = Number(v || 0);
    const s = sign ? (n > 0 ? '+' : n < 0 ? '−' : '') : (n < 0 ? '−' : '');
    return s + '$' + Math.abs(n).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function fmtPct(v) {
    const n = Number(v || 0);
    return (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n).toFixed(2) + '%';
  }
  function fmtPx(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    return n >= 1000 ? n.toFixed(2) : n >= 10 ? n.toFixed(3) : n.toFixed(4);
  }
  function fmtDt(ts) {
    if (!ts) return '—';
    return new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ts * 1000));
  }
  function fmtUptime(startTs, endTs) {
    const s = Math.max(0, Math.floor((endTs || Math.floor(Date.now() / 1000)) - startTs));
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    if (d > 0) return `${d}д ${h}ч`;
    if (h > 0) return `${h}ч ${m}м`;
    return `${m}м`;
  }

  function ruEntryTag(id, dir) {
    const s = String(id ?? '');
    if (/^Long$/i.test(s)) return 'Лонг';
    if (/^Short$/i.test(s)) return 'Шорт';
    let m = /^Pyr(\d+)[LS]?$/i.exec(s);
    if (m) return 'Доливка ' + m[1];
    if (/^Pyr[LS]?$/i.test(s)) return 'Доливка';
    m = /^V(\d+)_([LS])$/i.exec(s);
    if (m) return (m[2].toUpperCase() === 'L' ? 'Лонг V' : 'Шорт V') + m[1];
    if (/^DCA0$/i.test(s)) return 'Старт DCA';
    m = /^DCA(\d+)$/i.exec(s);
    if (m) return 'Усредн. ' + m[1];
    return s || (dir > 0 ? 'Лонг' : 'Шорт');
  }
  function ruExitTag(comment, net) {
    const c = String(comment || '').trim();
    if (/^SL P1$/i.test(c)) return 'SL Дол.1';
    if (/^SL P2$/i.test(c)) return 'SL Дол.2';
    if (/^SL$/i.test(c)) return net >= 0 ? 'БУ' : 'SL';
    if (/^Trail$/i.test(c)) return net >= 0 ? 'Трейл+' : 'Трейл';
    if (/^TP1$/i.test(c)) return 'TP1';
    if (/^TP$/i.test(c)) return 'TP';
    if (/^Mid$/i.test(c)) return 'TP Средняя';
    if (/^TP DCA$/i.test(c)) return 'TP сетки';
    if (/^SL Grid$/i.test(c)) return 'SL сетки';
    if (/^MomExit$/i.test(c)) return 'Выход';
    if (/^UT Exit$/i.test(c)) return 'Выход UT';
    if (/^DC20 Exit$/i.test(c)) return 'Выход DC';
    if (/^NY Close$/i.test(c)) return 'Конец NY';
    if (/^Exit [LS]$/i.test(c)) return 'Смена тренда';
    if (/^Экстр\./i.test(c)) return 'Экстр.';
    if (/^Ручн\./i.test(c)) return 'Ручн.';
    if (/^Закрыть все/i.test(c)) return 'Закр. все';
    if (/^reverse by /i.test(c)) return 'Переворот';
    return c || 'Закрытие';
  }
  function ruEntryReason(comment, id, dir) {
    const c = String(comment || '').trim(), s = String(id || '').trim();
    const d = dir > 0 ? 'вверх (LONG)' : 'вниз (SHORT)';
    let m = /^Pyr(\d+)/i.exec(s);
    if (m) return `Доливка ${m[1]} по тренду`;
    if (/^Pyr/i.test(s)) return 'Доливка по тренду';
    if (/^Brk/i.test(c)) return `Пробой сигнальной линии ${d}`;
    if (/^Ret/i.test(c)) return `Ретест сигнальной линии ${d}`;
    if (/NWE/i.test(c)) return `Пробой конверта NWE ${d}`;
    if (/NB|Noise/i.test(c)) return `Пробой 8б + Noise Band + ER ${d}`;
    if (/VWMA/i.test(c)) return `Пересечение VWMA + EMA50 ${d}`;
    return c || `Сигнал стратегии ${d}`;
  }

  function renderCommandBar() {
    let running = 0, paused = 0, openLegs = 0, botsOpen = 0;
    let totCap = 0, totEq = 0, totExp = 0, totOpenPnl = 0, maxDd = 0;
    let nearestRisk = null;

    for (const b of bots) {
      const lm = liveBotMetrics(b);
      if (b.status === 'running') running++; else paused++;
      totCap += lm.cap;
      totEq += lm.eq;
      if (lm.ddPct > maxDd) maxDd = lm.ddPct;
      if (lm.open.length) {
        botsOpen++;
        openLegs += lm.open.length;
        totOpenPnl += lm.openPnlNet;
        const qty = lm.open.reduce((s, o) => s + Number(o.qty || 0), 0);
        totExp += qty * lm.lastPx;

        const lvls = (b.snapshot && b.snapshot.levels) || {};
        const sl0 = lvls['SL 1-й ноги'] ?? lvls['Стоп SL 1-й ноги'] ?? null;
        if (sl0 && lm.lastPx > 0) {
          const dist = Math.abs((Number(sl0) - lm.lastPx) / lm.lastPx * 100);
          if (!nearestRisk || dist < nearestRisk.dist) {
            nearestRisk = { id: b.id, name: b.name, dist, label: `Ближ. SL: ${b.symbol} (−${dist.toFixed(2)}%)` };
          }
        }
      }
    }

    const curDdPct = totCap > 0 && totEq < totCap ? ((totCap - totEq) / totCap) * 100 : 0;
    const ddShow = Math.max(curDdPct, maxDd);
    const ddCls = ddShow >= 12 ? 'danger' : ddShow >= 5 ? 'warn' : 'ok';
    const lev = totEq > 0 ? (totExp / totEq) : 0;
    const pnlCls = totOpenPnl >= 0 ? 'up' : 'dn';

    $('#bRiskRadar').innerHTML = [
      `<span class="b-risk-pill ${running > 0 ? 'ok' : 'warn'}">${running > 0 ? '●' : '❚❚'} Боты: <b>${running}/${bots.length}</b></span>`,
      `<span class="b-risk-pill">Экспозиция: <b>$${Math.round(totExp).toLocaleString('ru-RU')}</b> (${lev.toFixed(2)}×)</span>`,
      `<span class="b-risk-pill">Откр. P&amp;L: <b class="${pnlCls}">${fmtUsd(totOpenPnl, true)}</b> (${openLegs} ног)</span>`,
      `<span class="b-risk-pill ${ddCls}">Макс. DD: <b>${ddShow.toFixed(2)}%</b></span>`,
      nearestRisk ? `<button type="button" class="b-risk-pill warn b-risk-link" data-goto-bot="${nearestRisk.id}" title="Открыть график этого бота">${esc(nearestRisk.label)}</button>` : '',
    ].join('');

    $('#bCloseAllCnt').textContent = String(openLegs);
    $('#bKillSwitch').disabled = bots.length === 0 || (running === 0 && openLegs === 0);
    $('#bCloseAllBtn').disabled = openLegs === 0;
    $('#bPauseAllBtn').disabled = running === 0;
    $('#bResumeAllBtn').disabled = paused === 0;

    const gBtn = $('#bGuardBtn');
    if (guard) {
      if (guard.enabled) {
        const parts = [];
        if (guard.max_portfolio_dd_pct > 0) parts.push(`−${guard.max_portfolio_dd_pct}% портф.`);
        if (guard.max_bot_dd_pct > 0) parts.push(`−${guard.max_bot_dd_pct}% бот`);
        if (guard.max_daily_loss_usd > 0) parts.push(`−$${guard.max_daily_loss_usd}/24ч`);
        gBtn.textContent = `🛡 Авто-стоп: ${parts.length ? parts.join(' / ') : 'вкл'}${guard.tgConfigured && guard.notify_tg ? ' · TG' : ''}`;
        gBtn.className = 'btn-guard on';
      } else {
        gBtn.textContent = '🛡 Авто-защита: ВЫКЛ';
        gBtn.className = 'btn-guard off';
      }
      const bnr = $('#bGuardBanner');
      if (guard.last_trigger_msg) {
        $('#bGuardBannerTxt').textContent = `🚨 Сработала авто-защита (${fmtDt(guard.last_triggered_at)}): ${guard.last_trigger_msg}`;
        bnr.classList.remove('hidden');
      } else {
        bnr.classList.add('hidden');
      }
    }
  }

  function liveBotMetrics(b) {
    const snap = b.snapshot || {};
    const m = snap.metrics || {};
    const cap = Number(m.initialCapital ?? b.initial_capital ?? 500);
    const open = snap.openTrades || [];
    const lastPx = (b.status === 'running' && livePrices[b.symbol]) ? livePrices[b.symbol] : Number(snap.lastPrice || 0);
    let openPnlLive = Number(m.openProfit || 0);
    if (open.length && lastPx > 0) {
      openPnlLive = open.reduce((acc, t) => acc + Number(t.dir || 1) * (lastPx - Number(t.price || 0)) * Number(t.qty || 0), 0);
    }
    const baseOpen = Number(m.openProfit || 0);
    const delta = open.length ? (openPnlLive - baseOpen) : 0;
    const commOpen = open.reduce((acc, t) => acc + Number(t.commIn || 0), 0);
    const openPnlNet = openPnlLive - commOpen;
    const eq = Number(m.finalEquity ?? cap) + delta;
    const net = eq - cap;
    const netPct = cap > 0 ? (net / cap) * 100 : 0;
    return {
      cap, eq, net, netPct, openPnl: openPnlLive, commOpen, openPnlNet, lastPx, open,
      closed: snap.trades || [],
      trades: Number(m.trades || 0),
      wins: Number(m.wins || 0),
      losses: Number(m.losses || 0),
      winRate: Number(m.winRate || 0),
      pf: m.profitFactor ?? null,
      ddPct: Number(m.maxDrawdownPct || 0),
      commPaid: Number(m.commissionPaid || 0),
    };
  }

  function renderSummary() {
    let totCap = 0, totEq = 0, totOpen = 0, totTrd = 0, totWins = 0, totLoss = 0, maxDd = 0, running = 0;
    for (const b of bots) {
      const lm = liveBotMetrics(b);
      totCap += lm.cap; totEq += lm.eq;
      totOpen += lm.open.length;
      totTrd += lm.trades; totWins += lm.wins; totLoss += lm.losses;
      if (lm.ddPct > maxDd) maxDd = lm.ddPct;
      if (b.status === 'running') running++;
    }
    const totNet = totEq - totCap;
    const totPct = totCap > 0 ? (totNet / totCap) * 100 : 0;
    const wr = totTrd > 0 ? (totWins / totTrd) * 100 : 0;
    const cls = totNet >= 0 ? 'up' : 'dn';
    const livePill = $('#bLiveStat');
    livePill.textContent = `${running}/${bots.length} работают 24/7`;
    livePill.className = 'b-pill ' + (running > 0 ? 'on' : '');

    $('#bSummary').innerHTML = [
      ['Стартовый депозит', fmtUsd(totCap), `${bots.length} ботов`],
      ['Текущий капитал', fmtUsd(totEq), 'вкл. открытые позиции'],
      ['Общий P&L', `<span class="${cls}">${fmtUsd(totNet, true)}</span>`, `<span class="${cls}">${fmtPct(totPct)}</span>`],
      ['Открыто ног', String(totOpen), totOpen ? 'в рынке сейчас' : 'ожидание сигнала'],
      ['Закрытых сделок', `${totTrd}`, `${totWins}+ / ${totLoss}− (WR ${wr.toFixed(1)}%)`],
      ['Макс. просадка (пик)', `<span class="dn">${maxDd.toFixed(2)}%</span>`, 'макс. по ботам'],
    ].map(([lbl, val, sub]) => `<div class="b-kpi"><span>${lbl}</span><b>${val}</b><small>${sub}</small></div>`).join('');
  }

  function initChart() {
    if (chart) return;
    const light = document.body.classList.contains('light');
    chart = LightweightCharts.createChart($('#bChart'), {
      autoSize: true,
      layout: { background: { color: light ? '#ffffff' : '#0e1117' }, textColor: light ? '#1b1f2a' : '#d1d4dc' },
      grid: { vertLines: { color: light ? '#e5e8ef' : '#1b212e' }, horzLines: { color: light ? '#e5e8ef' : '#1b212e' } },
      rightPriceScale: { borderColor: '#262d3a' },
      timeScale: { borderColor: '#262d3a', timeVisible: true },
    });
  }

  function renderChart() {
    initChart();
    chartSeries.forEach((s) => { try { chart.removeSeries(s); } catch { /* gone */ } });
    chartSeries = [];
    if (!bots.length) return;

    const cleanPts = (raw, fallbackCap, liveEq, endTs) => {
      const m = new Map();
      for (const pt of raw || []) {
        if (!Array.isArray(pt) || pt.length < 2) continue;
        const t = Math.floor(Number(pt[0])), v = Number(pt[1]);
        if (Number.isFinite(t) && Number.isFinite(v)) m.set(t, v);
      }
      if (m.size === 0) m.set(Math.floor(Date.now() / 1000) - 60, fallbackCap);
      const tNow = Math.max(...m.keys(), endTs || Math.floor(Date.now() / 1000));
      m.set(tNow, Number(liveEq));
      return [...m.entries()].sort((a, b) => a[0] - b[0]).map(([time, value]) => ({ time, value }));
    };

    if (chartMode === 'portfolio') {
      const allT = new Set();
      const seriesByBot = bots.map((b) => {
        const lm = liveBotMetrics(b);
        const pts = cleanPts((b.snapshot && b.snapshot.equity) || [], lm.cap, lm.eq, b.paused_at || undefined);
        pts.forEach((p) => allT.add(p.time));
        return { cap: lm.cap, pts };
      });
      const ts = [...allT].sort((a, b) => a - b);
      const idx = new Array(seriesByBot.length).fill(0);
      const totData = ts.map((t) => {
        let sum = 0;
        seriesByBot.forEach((sb, k) => {
          while (idx[k] + 1 < sb.pts.length && sb.pts[idx[k] + 1].time <= t) idx[k]++;
          sum += sb.pts[idx[k]] ? sb.pts[idx[k]].value : sb.cap;
        });
        return { time: t, value: Number(sum.toFixed(2)) };
      });
      const s = chart.addSeries(LightweightCharts.AreaSeries, {
        lineColor: '#26a69a', topColor: 'rgba(38,166,154,.28)', bottomColor: 'rgba(38,166,154,.02)', lineWidth: 2, title: 'Портфель',
      });
      s.setData(totData);
      chartSeries.push(s);
    } else {
      bots.forEach((b, k) => {
        const lm = liveBotMetrics(b);
        const pts = cleanPts((b.snapshot && b.snapshot.equity) || [], lm.cap, lm.eq, b.paused_at || undefined);
        const col = COLORS[k % COLORS.length];
        const s = chart.addSeries(LightweightCharts.LineSeries, { color: col, lineWidth: 2, title: b.symbol + ' ' + (TF_LBL[b.tf] || b.tf) });
        s.setData(pts);
        chartSeries.push(s);
      });
    }
    chart.timeScale().fitContent();
  }

  function initCandleChart() {
    if (cChart) return;
    const light = document.body.classList.contains('light');
    cChart = LightweightCharts.createChart($('#bCandleChart'), {
      autoSize: true,
      layout: { background: { color: light ? '#ffffff' : '#0e1117' }, textColor: light ? '#1b1f2a' : '#d1d4dc' },
      grid: { vertLines: { color: light ? '#e5e8ef' : '#1b212e' }, horzLines: { color: light ? '#e5e8ef' : '#1b212e' } },
      crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
      rightPriceScale: { borderColor: '#262d3a' },
      timeScale: { borderColor: '#262d3a', timeVisible: true, rightOffset: 8 },
    });
    cMain = cChart.addSeries(LightweightCharts.CandlestickSeries, {
      upColor: '#26a69a', downColor: '#ef5350',
      borderUpColor: '#26a69a', borderDownColor: '#ef5350',
      wickUpColor: '#26a69a', wickDownColor: '#ef5350',
    });
    cMarkersApi = LightweightCharts.createSeriesMarkers(cMain, []);
  }

  function renderInspTabs() {
    if (!bots.length) { $('#bInspector').classList.add('hidden'); return; }
    $('#bInspector').classList.remove('hidden');
    const cur = bots.find((x) => x.id === inspBotId);
    if (cur) $('#bInspTitle').textContent = `График: ${cur.name}`;
    $('#bInspTabs').innerHTML = bots.map((b, idx) => {
      const col = COLORS[idx % COLORS.length];
      const lm = liveBotMetrics(b);
      let stBadge = '<span class="b-insp-tab-st flat">Ждёт</span>';
      if (lm.open.length) {
        const isL = Number(lm.open[0].dir || 1) > 0;
        stBadge = `<span class="b-insp-tab-st ${isL ? 'open-l' : 'open-s'}">${isL ? 'LONG' : 'SHORT'} ${fmtUsd(lm.openPnlNet, true)}</span>`;
      }
      return `<button type="button" class="b-insp-tab${b.id === inspBotId ? ' on' : ''}" data-insp="${b.id}">
        <span class="b-insp-dot" style="background:${col}"></span>
        <span>${esc(b.name)}</span>
        ${stBadge}
      </button>`;
    }).join('');
  }

  function clearInspectorOverlays() {
    cExtras.forEach((s) => { try { cChart.removeSeries(s); } catch { /* ignore */ } });
    cExtras = [];
    if (cMain) {
      cPriceLines.forEach((pl) => { try { cMain.removePriceLine(pl); } catch { /* ignore */ } });
    }
    cPriceLines = [];
  }

  function renderInspAnalysis() {
    const box = $('#bInspAnalysis');
    if (!inspData || !inspData.analysis) { box.innerHTML = 'Нет данных анализа'; return; }
    const bot = inspData.bot || {};
    const an = inspData.analysis || {};
    const candles = inspData.candles || [];
    const lastC = candles[candles.length - 1] || {};
    const livePx = (bot.status === 'running' && livePrices[bot.symbol]) ? livePrices[bot.symbol] : Number(lastC.close || 0);
    const fmtDist = (target) => {
      if (!Number.isFinite(Number(target)) || !livePx) return '';
      const p = ((Number(target) - livePx) / livePx) * 100;
      return `${p >= 0 ? '+' : '−'}${Math.abs(p).toFixed(2)}%`;
    };
    const clsDir = an.direction === 'LONG' ? 'open-l' : 'open-s';

    let mainHtml = '';
    if (an.mode === 'open' && an.position) {
      const pos = an.position;
      const openRow = (bot.snapshot && bot.snapshot.openTrades) ? bot.snapshot.openTrades : [];
      const dirNum = an.direction === 'LONG' ? 1 : -1;
      let upnlLive = pos.unrealizedPnl;
      let commOpen = Number(pos.commIn || 0);
      if (openRow.length && livePx > 0) {
        upnlLive = openRow.reduce((s, o) => s + dirNum * (livePx - Number(o.price || 0)) * Number(o.qty || 0), 0);
        commOpen = openRow.reduce((s, o) => s + Number(o.commIn || 0), 0);
      }
      const netUpnl = upnlLive - commOpen;
      const reasonTxt = pos.entryReason || (openRow[0] ? ruEntryReason(openRow[0].comment, openRow[0].id, dirNum) : '');
      const slRiskTxt = pos.slRiskUsd !== null && pos.slRiskUsd !== undefined ? ` / −$${Number(pos.slRiskUsd).toFixed(0)}` : '';
      mainHtml = `
        <div class="bi-top">
          <span class="bi-badge ${clsDir}">В ПОЗИЦИИ: ${esc(an.direction)} (${pos.legsCount} ${pos.legsCount === 1 ? 'нога' : 'ноги'})</span>
          <b class="${netUpnl >= 0 ? 'up' : 'dn'}" title="С учётом комиссии входа −$${commOpen.toFixed(2)}">${fmtUsd(netUpnl, true)} <small style="font-weight:400;color:var(--mut)">(ком. −$${commOpen.toFixed(2)})</small></b>
        </div>
        <div class="bi-box">
          <div class="bi-box-title">Активная позиция и уровни</div>
          ${reasonTxt ? `<div class="bi-reason"><b>Причина входа:</b> ${esc(reasonTxt)}${pos.entryTime ? ` · <span style="color:var(--mut)">${fmtDt(pos.entryTime)}</span>` : ''}</div>` : ''}
          <div class="bi-kv-grid">
            <div class="bi-kv"><span>Средний вход</span><b>${fmtPx(pos.avgEntry)}</b></div>
            <div class="bi-kv"><span>Объём / Номинал</span><b>${Number(pos.totalQty).toFixed(4)} (~$${Math.round(pos.totalQty * livePx)})</b></div>
            <div class="bi-kv"><span>SL 1-й ноги</span><b class="dn">${pos.sl0 !== null ? `${fmtPx(pos.sl0)} (${fmtDist(pos.sl0)}${slRiskTxt})` : '—'}</b></div>
            ${(pos.tpTarget !== null && pos.tpTarget !== undefined) ? `<div class="bi-kv"><span>Активный TP</span><b class="up">${fmtPx(pos.tpTarget)} (${fmtDist(pos.tpTarget)} / +$${Number(pos.tpProfitUsd || 0).toFixed(0)})</b></div>` : ''}
            <div class="bi-kv"><span>Цель пирамидинга</span><b style="color:#ff9800">${pos.pyrTarget !== null ? `${fmtPx(pos.pyrTarget)} (${fmtDist(pos.pyrTarget)})` : 'Макс. ног'}</b></div>
          </div>
          ${pos.legs && pos.legs.length ? `<div class="bi-legs">${pos.legs.map((l) => {
            const lpnl = dirNum * (livePx - Number(l.price || 0)) * Number(l.qty || 0);
            return `<div class="bi-leg-row"><span>${esc(l.tag)} @ ${fmtPx(l.price)}</span><b class="${lpnl >= 0 ? 'up' : 'dn'}">${fmtUsd(lpnl, true)}</b></div>`;
          }).join('')}</div>` : ''}
          <div class="bi-emerg-row">
            <button type="button" class="btn-warn" data-insp-act="close" data-id="${bot.id}">✕ Закрыть позицию</button>
            <button type="button" class="btn-danger" data-insp-act="stop" data-id="${bot.id}">🛑 Закрыть + Пауза</button>
          </div>
        </div>`;
    } else if (an.plan) {
      const pl = an.plan;
      mainHtml = `
        <div class="bi-top">
          <span class="bi-badge flat">ПОИСК ВХОДА: ${esc(pl.side)}</span>
          <span style="font-size:11px;color:${an.macroAligned ? '#26a69a' : '#ff9800'};font-weight:600">
            ${an.macroAligned ? '● Фильтры D1+H1 согласованы' : '● Есть конфликт D1/H1'}
          </span>
        </div>
        <div class="bi-box">
          <div class="bi-box-title">Планируемая сделка (${esc(pl.triggerLabel)})</div>
          <div class="bi-kv-grid">
            <div class="bi-kv"><span>Триггер входа</span><b class="${pl.side === 'LONG' ? 'up' : 'dn'}">${pl.triggerPrice !== null ? `${fmtPx(pl.triggerPrice)} (${fmtDist(pl.triggerPrice)})` : 'По сигналу'}</b></div>
            <div class="bi-kv"><span>План. размер</span><b>~$${Math.round(pl.estNotionalUsd)} (${pl.estLev}× · риск $${pl.estRiskUsd.toFixed(1)})</b></div>
            <div class="bi-kv"><span>План. Стоп (SL)</span><b class="dn">${pl.slPrice !== null ? fmtPx(pl.slPrice) : '—'}</b></div>
            <div class="bi-kv"><span>План. Доливка 1</span><b style="color:#ff9800">${pl.pyr1Price !== null ? `${fmtPx(pl.pyr1Price)} (+${pl.pyr1R}R)` : 'Выкл'}</b></div>
          </div>
        </div>`;
    }

    const chkHtml = (an.checklist || []).length ? `
      <div class="bi-box">
        <div class="bi-box-title">Чек-лист условий сейчас</div>
        <div class="bi-chk">${an.checklist.map((c) => `
          <div class="bi-chk-row">
            <span class="bi-chk-ic ${c.ok ? 'ok' : 'no'}">${c.ok ? '✓' : '✗'}</span>
            <div><b>${esc(c.label)}:</b> <span style="color:var(--mut)">${esc(c.value)}</span></div>
          </div>`).join('')}
        </div>
      </div>` : '';

    const stepsHtml = (an.nextSteps || []).length ? `
      <div class="bi-box">
        <div class="bi-box-title">Что будет дальше</div>
        <ul class="bi-steps">${an.nextSteps.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>
      </div>` : '';

    box.innerHTML = mainHtml + chkHtml + stepsHtml;
  }

  function updateInspLivePrice() {
    if (!inspData || !inspData.bot || inspData.bot.id !== inspBotId) return;
    const bot = inspData.bot;
    const candles = inspData.candles || [];
    const last = candles[candles.length - 1];
    const px = (bot.status === 'running' && livePrices[bot.symbol]) ? livePrices[bot.symbol] : Number(last ? last.close : 0);
    if (!px) return;
    if (last && last.close > 0 && Math.abs(px - last.close) / last.close > 0.35) return;
    $('#bInspPx').innerHTML = `${esc(bot.symbol)} · ${esc(TF_LBL[bot.tf] || bot.tf)}: <b>${fmtPx(px)}</b>`;
    if (cMain && last) {
      cMain.update({
        time: last.time,
        open: last.open,
        high: Math.max(last.high, px),
        low: Math.min(last.low, px),
        close: px,
      });
    }
    renderInspAnalysis();
  }

  function renderInspector() {
    if (!inspData || !inspData.bot || inspData.bot.id !== inspBotId) return;
    renderInspTabs();
    initCandleChart();
    clearInspectorOverlays();

    const candles = inspData.candles || [];
    cMain.setData(candles);
    const digits = Math.min(6, Math.max(2, Number(inspData.digits || 2)));
    cMain.applyOptions({ priceFormat: { type: 'price', precision: digits, minMove: Number(inspData.tickSize || 0.01) } });
    try { cChart.priceScale('right').applyOptions({ autoScale: true }); } catch { /* ignore */ }

    const scaleD1 = $('#bInspScaleD1') ? $('#bInspScaleD1').checked : false;
    const legendItems = [];
    for (const pl of inspData.plots || []) {
      const isLvl = /^(SL|Стоп|Уровень|Пирамида)/i.test(pl.title);
      const isD1 = /^D1/i.test(pl.title);
      const opts = {
        color: pl.color || '#2962ff',
        lineWidth: isLvl ? 1 : Math.min(2, pl.width || 1),
        lineStyle: isLvl ? LightweightCharts.LineStyle.Dashed : LightweightCharts.LineStyle.Solid,
        priceLineVisible: false,
        lastValueVisible: !isLvl && !(isD1 && !scaleD1),
        crosshairMarkerVisible: false,
        title: pl.title,
      };
      if (isD1 && !scaleD1) {
        opts.autoscaleInfoProvider = () => null;
      }
      const ls = cChart.addSeries(LightweightCharts.LineSeries, opts);
      ls.setData(pl.data || []);
      cExtras.push(ls);
      legendItems.push(`<span class="b-leg-item"><span class="b-leg-sw" style="background:${esc(pl.color || '#2962ff')}"></span>${esc(pl.title)}</span>`);
    }

    const lines = (inspData.analysis && inspData.analysis.priceLines) ? inspData.analysis.priceLines : [];
    for (const l of lines) {
      const pl = cMain.createPriceLine({
        price: Number(l.price),
        color: l.color || '#ff9800',
        lineWidth: l.lineWidth || (l.lineStyle === 0 ? 2 : 1),
        lineStyle: l.lineStyle === 0 ? LightweightCharts.LineStyle.Solid : (l.lineStyle === 3 ? LightweightCharts.LineStyle.Dotted : LightweightCharts.LineStyle.Dashed),
        axisLabelVisible: true,
        title: l.title || '',
      });
      cPriceLines.push(pl);
      legendItems.push(`<span class="b-leg-item"><span class="b-leg-sw" style="background:${esc(l.color || '#ff9800')};height:2px"></span>${esc(l.title)}: ${fmtPx(l.price)}</span>`);
    }

    $('#bInspLegend').innerHTML = legendItems.join('');

    const markers = (inspData.markers || []).map((m) => ({
      time: m.time,
      position: m.position,
      color: m.color,
      shape: m.shape,
      size: m.size || 1,
      text: m.text,
    }));
    if (cMarkersApi && typeof cMarkersApi.setMarkers === 'function') {
      cMarkersApi.setMarkers(markers);
    }

    if (candles.length > 0) {
      const openPos = inspData.analysis && inspData.analysis.position;
      let fromIdx = Math.max(0, candles.length - 85);
      if (openPos && openPos.entryTime) {
        const ei = candles.findIndex((c) => c.time >= openPos.entryTime);
        if (ei >= 0) fromIdx = Math.max(0, Math.min(fromIdx, ei - 15));
      }
      const step = candles.length > 1 ? (candles[candles.length - 1].time - candles[candles.length - 2].time) : 3600;
      cChart.timeScale().setVisibleRange({ from: candles[fromIdx].time, to: candles[candles.length - 1].time + step * 4 });
    }
    updateInspLivePrice();
  }

  async function loadInspector(botId, scroll = false) {
    if (!botId) return;
    const seq = ++inspReqSeq;
    inspBotId = botId;
    inspData = null;
    renderInspTabs();
    renderGrid();
    const cur = bots.find((x) => x.id === botId);
    if (cur) {
      const lm = liveBotMetrics(cur);
      $('#bInspPx').innerHTML = `${esc(cur.symbol)} · ${esc(TF_LBL[cur.tf] || cur.tf)}: <b>${fmtPx(lm.lastPx)}</b>`;
    }
    $('#bInspAnalysis').innerHTML = '<div style="color:var(--mut);padding:12px">Загрузка свечей и расчёт уровней…</div>';
    if (scroll) {
      $('#bInspector').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
    try {
      const data = await api('GET', `bots/${botId}/chart`);
      if (seq !== inspReqSeq || inspBotId !== botId) return;
      inspData = data;
      renderInspector();
    } catch (e) {
      if (seq === inspReqSeq) {
        $('#bInspAnalysis').innerHTML = `<div class="bc-err">Ошибка загрузки графика: ${esc(e.message)}</div>`;
      }
    }
  }

  function renderGrid() {
    if (!bots.length) {
      $('#bGrid').innerHTML = `<div class="bot-empty">
        <div>Запущенных тестовых ботов пока нет.</div>
        <button type="button" id="bSeedBtn" class="btnpri">🚀 Запустить 4 рекомендованных бота по $500</button>
      </div>`;
      $('#bSeedBtn').onclick = async () => {
        const j = await api('POST', 'bots/seed');
        bots = j.bots || [];
        syncWs(); fullRender();
      };
      return;
    }

    $('#bGrid').innerHTML = bots.map((b, idx) => {
      const lm = liveBotMetrics(b);
      const snap = b.snapshot || {};
      const ctx = snap.context || {};
      const levels = snap.levels || {};
      const cls = lm.net >= 0 ? 'up' : 'dn';
      const dotCol = COLORS[idx % COLORS.length];
      const pfStr = lm.pf === null ? (lm.wins > 0 ? '∞' : '—') : Number(lm.pf).toFixed(2);
      const isRun = b.status === 'running';
      const presetTxt = (b.inputs && b.inputs.preset) ? String(b.inputs.preset) : '';

      let posHtml = '';
      if (lm.open.length) {
        const main = lm.open[0];
        const dirBadge = main.dir > 0 ? '<span class="bc-dir up">LONG</span>' : '<span class="bc-dir dn">SHORT</span>';
        const opCls = lm.openPnlNet >= 0 ? 'up' : 'dn';
        const totQty = lm.open.reduce((a, t) => a + Number(t.qty || 0), 0);
        const slVal = levels['SL 1-й ноги'] ?? levels['Стоп SL 1-й ноги'] ?? null;
        const p1Val = levels['Уровень пирамидинга'] ?? levels['Пирамида / TP'] ?? null;
        const whyTxt = ruEntryReason(main.comment, main.id, main.dir);
        posHtml = `<div class="bc-pos">
          <div>${dirBadge} <b>${lm.open.length}</b> ${lm.open.length === 1 ? 'нога' : 'ноги'} · вход <b>${fmtPx(main.price)}</b> · <b>${totQty.toFixed(4)}</b></div>
          <div class="${opCls}" style="font-weight:700" title="Чистый P&L с учётом комиссии входа −$${lm.commOpen.toFixed(2)}">${fmtUsd(lm.openPnlNet, true)}</div>
          <div class="bc-lvls">${esc(whyTxt)}${(slVal || p1Val) ? ` · ${slVal ? `SL: <b>${fmtPx(slVal)}</b>` : ''}${slVal && p1Val ? ' · ' : ''}${p1Val ? `Пир.: <b>${fmtPx(p1Val)}</b>` : ''}` : ''}</div>
        </div>`;
      } else {
        posHtml = `<div class="bc-pos flat">
          <span>Нет открытых позиций · ${esc(ctx.bias || 'Ожидание сигнала')}</span>
        </div>`;
      }

      return `<div class="bot-card${isRun ? '' : ' paused'}${lm.open.length ? ' has-open' : ''}${b.id === inspBotId ? ' inspected' : ''}" data-bid="${b.id}">
        <div class="bc-head">
          <span class="bc-dot" style="background:${dotCol}"></span>
          <b class="bc-name">${esc(b.name)}</b>
          <span class="bc-tag">${esc(b.symbol)} · ${esc(TF_LBL[b.tf] || b.tf)}</span>
          <span class="bc-st ${isRun ? 'on' : ''}">${isRun ? '● 24/7' : '❚❚ Пауза'}</span>
        </div>
        ${presetTxt ? `<div class="bc-preset">${esc(presetTxt)}</div>` : ''}
        <div class="bc-hero">
          <div class="bc-eq"><span>Капитал</span><b>${fmtUsd(lm.eq)}</b></div>
          <div class="bc-pnl"><span>P&amp;L со старта</span><b class="${cls}">${fmtUsd(lm.net, true)} <small>(${fmtPct(lm.netPct)})</small></b></div>
          <div class="bc-px"><span>${esc(b.symbol)}</span><b>${fmtPx(lm.lastPx)}</b></div>
        </div>
        ${posHtml}
        <div class="bc-stats">
          <div><span>Старт</span><b>$${lm.cap.toFixed(0)} · ${fmtDt(b.started_at)}</b></div>
          <div><span>В работе</span><b>${fmtUptime(b.started_at, b.paused_at || undefined)} (${snap.barsSinceStart || 0} бар.)</b></div>
          <div><span>Сделок / WR</span><b>${lm.trades} (${lm.wins}+/${lm.losses}−) · ${lm.winRate.toFixed(1)}%</b></div>
          <div><span>PF / Макс. DD</span><b>${pfStr} / <span class="dn">${lm.ddPct.toFixed(2)}%</span></b></div>
        </div>
        ${b.last_error ? `<div class="bc-err">Ошибка: ${esc(b.last_error)}</div>` : ''}
        <div class="bc-acts">
          <button type="button" class="bc-chart-btn" data-act="chart" data-id="${b.id}">📈 График и план</button>
          ${lm.open.length ? `<button type="button" class="bc-btn-warn" data-act="close" data-id="${b.id}" title="Закрыть открытую позицию (бот продолжит работу)">✕ Закрыть</button><button type="button" class="bc-btn-danger" data-act="stop" data-id="${b.id}" title="Экстренно закрыть позицию и поставить бота на паузу">🛑 Стоп</button>` : ''}
          <button type="button" data-act="${isRun ? 'pause' : 'resume'}" data-id="${b.id}">${isRun ? 'Пауза' : 'Продолжить'}</button>
          <button type="button" data-act="reset" data-id="${b.id}" title="Сбросить историю и начать с $500 прямо сейчас">Сброс $${lm.cap.toFixed(0)}</button>
          <a class="bc-link" href="/tester?category=${encodeURIComponent(b.category)}&symbol=${encodeURIComponent(b.symbol)}&tf=${encodeURIComponent(b.tf)}" target="_blank">Тестер ↗</a>
          <span class="grow"></span>
          <button type="button" data-act="del" data-id="${b.id}" class="bc-del" title="Удалить бота">✕</button>
        </div>
      </div>`;
    }).join('');
  }

  function renderTables() {
    const flt = $('#bFilterBot').value;
    const prevVal = flt;
    $('#bFilterBot').innerHTML = '<option value="">Все боты</option>' + bots.map((b) => `<option value="${b.id}">${esc(b.name)}</option>`).join('');
    if ([...$('#bFilterBot').options].some((o) => o.value === prevVal)) $('#bFilterBot').value = prevVal;

    const list = flt ? bots.filter((b) => String(b.id) === flt) : bots;
    const openRows = [], closedRows = [], logRows = [];
    for (const b of list) {
      const lm = liveBotMetrics(b);
      for (const o of lm.open) {
        const upnl = Number(o.dir || 1) * (lm.lastPx - Number(o.price || 0)) * Number(o.qty || 0);
        openRows.push({ b, o, px: lm.lastPx, upnl });
      }
      for (const c of lm.closed) closedRows.push({ b, c });
      for (const ev of (b.events || [])) logRows.push({ b, ev });
    }
    closedRows.sort((a, b) => Number(b.c.exitTime || 0) - Number(a.c.exitTime || 0));
    logRows.sort((a, b) => Number(b.ev.time || 0) - Number(a.ev.time || 0));
    $('#bOpenCnt').textContent = String(openRows.length);
    $('#bTrdCnt').textContent = String(closedRows.length);
    $('#bLogCnt').textContent = String(logRows.length);

    $('#bTabOpen').innerHTML = openRows.length
      ? `<table class="b-tbl"><thead><tr><th>Бот</th><th>Пара</th><th>Позиция</th><th>Вход</th><th>Тек. цена</th><th>Объём</th><th>MFE / MAE</th><th>Нереализ. P&amp;L</th><th>Открыта</th><th>Действия</th></tr></thead><tbody>${
          openRows.map(({ b, o, px, upnl }) => `<tr>
            <td>${esc(b.name)}</td>
            <td>${esc(b.symbol)} (${esc(TF_LBL[b.tf] || b.tf)})</td>
            <td class="${o.dir > 0 ? 'up' : 'dn'}">${esc(ruEntryTag(o.id, o.dir))}</td>
            <td>${fmtPx(o.price)}</td>
            <td>${fmtPx(px)}</td>
            <td>${Number(o.qty || 0).toFixed(4)}</td>
            <td><span class="up">+${Number(o.mfe || 0).toFixed(1)}$</span> / <span class="dn">${Number(o.mae || 0).toFixed(1)}$</span></td>
            <td class="${upnl >= 0 ? 'up' : 'dn'}" style="font-weight:700">${fmtUsd(upnl, true)}</td>
            <td>${fmtDt(o.time)}</td>
            <td style="white-space:nowrap">
              <button type="button" data-tbl-act="chart" data-id="${b.id}" title="На график">📈</button>
              <button type="button" class="bc-btn-warn" data-tbl-act="close" data-id="${b.id}" title="Закрыть позицию">✕ Закрыть</button>
            </td>
          </tr>`).join('')
        }</tbody></table>`
      : '<div class="b-empty-tbl">Открытых позиций сейчас нет — боты ждут закрытый бар с подтверждённым сигналом.</div>';

    const logMeta = {
      emergency_stop: ['stop', 'ЭКСТР. СТОП'],
      close: ['close', 'Закрытие'],
      pause: ['pause', 'Пауза'],
      resume: ['resume', 'Запуск'],
      reset: ['reset', 'Сброс'],
    };
    $('#bTabLog').innerHTML = logRows.length
      ? `<table class="b-tbl"><thead><tr><th>Время</th><th>Бот</th><th>Пара</th><th>Действие</th><th>Цена</th><th>Причина / Комментарий</th></tr></thead><tbody>${
          logRows.map(({ b, ev }) => {
            const [cls, lbl] = logMeta[ev.type] || ['pause', ev.type || 'Событие'];
            return `<tr>
              <td>${fmtDt(ev.time)}</td>
              <td>${esc(b.name)}</td>
              <td>${esc(b.symbol)} (${esc(TF_LBL[b.tf] || b.tf)})</td>
              <td><span class="b-log-badge ${cls}">${esc(lbl)}</span></td>
              <td>${ev.price ? fmtPx(ev.price) : '—'}</td>
              <td>${esc(ev.reason || '—')}</td>
            </tr>`;
          }).join('')
        }</tbody></table>`
      : '<div class="b-empty-tbl">Экстренных остановок, пауз и ручных закрытий пока не было.</div>';

    $('#bTabTrades').innerHTML = closedRows.length
      ? `<table class="b-tbl"><thead><tr><th>Бот</th><th>Пара</th><th>Нога</th><th>Вход</th><th>Выход</th><th>Причина</th><th>Объём</th><th>MFE / MAE</th><th>Комиссия</th><th>Чистый P&amp;L</th></tr></thead><tbody>${
          closedRows.map(({ b, c }) => `<tr>
            <td>${esc(b.name)}</td>
            <td>${esc(b.symbol)} (${esc(TF_LBL[b.tf] || b.tf)})</td>
            <td class="${c.dir > 0 ? 'up' : 'dn'}">${esc(ruEntryTag(c.id, c.dir))}</td>
            <td>${fmtPx(c.entryPrice)} <small>${fmtDt(c.entryTime)}</small></td>
            <td>${fmtPx(c.exitPrice)} <small>${fmtDt(c.exitTime)}</small></td>
            <td>${esc(ruExitTag(c.exitComment, c.net))}</td>
            <td>${Number(c.qty || 0).toFixed(4)}</td>
            <td><span class="up">+${Number(c.mfe || 0).toFixed(1)}$</span> / <span class="dn">${Number(c.mae || 0).toFixed(1)}$</span></td>
            <td>${fmtUsd(c.commission || 0)}</td>
            <td class="${c.net >= 0 ? 'up' : 'dn'}" style="font-weight:700">${fmtUsd(c.net, true)}</td>
          </tr>`).join('')
        }</tbody></table>`
      : '<div class="b-empty-tbl">Закрытых сделок со старта пока нет — история появится автоматически после закрытия первых сделок.</div>';
  }

  function renderActivePositions() {
    const rows = [];
    let totNet = 0;
    for (const b of bots) {
      const lm = liveBotMetrics(b);
      if (!lm.open.length) continue;
      const snap = b.snapshot || {};
      const lvls = snap.levels || {};
      const main = lm.open[0];
      const dir = Number(main.dir || 1);
      const totQty = lm.open.reduce((s, o) => s + Number(o.qty || 0), 0);
      const wSum = lm.open.reduce((s, o) => s + Number(o.qty || 0) * Number(o.price || 0), 0);
      const avgPx = totQty > 0 ? wSum / totQty : Number(main.price || 0);
      const sl = lvls['SL 1-й ноги'] ?? lvls['Стоп SL 1-й ноги'] ?? null;
      const pyr = lvls['Уровень пирамидинга'] ?? lvls['Пирамида / TP'] ?? null;
      const slPct = (sl && lm.lastPx > 0) ? ((Number(sl) - lm.lastPx) / lm.lastPx * 100) : null;
      const pyrPct = (pyr && lm.lastPx > 0) ? ((Number(pyr) - lm.lastPx) / lm.lastPx * 100) : null;
      const slUsd = sl ? Math.abs(Number(sl) - avgPx) * totQty : null;
      const notl = totQty * lm.lastPx;
      const pnlPct = lm.cap > 0 ? (lm.openPnlNet / lm.cap * 100) : 0;
      totNet += lm.openPnlNet;
      rows.push({ b, lm, main, dir, totQty, avgPx, sl, slPct, slUsd, pyr, pyrPct, notl, pnlPct });
    }

    $('#bActiveCnt').textContent = String(rows.length);
    const pEl = $('#bActivePnl');
    if (rows.length) {
      pEl.innerHTML = `<span class="${totNet >= 0 ? 'up' : 'dn'}">Чистый: ${fmtUsd(totNet, true)}</span>`;
      pEl.classList.remove('hidden');
    } else {
      pEl.classList.add('hidden');
    }

    $('#bActivePositions').innerHTML = rows.length
      ? `<table class="b-tbl"><thead><tr>
          <th>Бот · Пара</th><th>Позиция и причина входа</th><th>Вход → Сейчас</th><th>Объём / Номинал</th><th>Стоп-лосс (SL)</th><th>Цель доливки</th><th>Чистый P&amp;L</th><th>Управление</th>
        </tr></thead><tbody>${rows.map(({ b, lm, main, dir, totQty, avgPx, sl, slPct, slUsd, pyr, pyrPct, notl, pnlPct }) => `
          <tr class="b-pos-row" data-pos-id="${b.id}">
            <td><b>${esc(b.name)}</b><br><small>${esc(b.symbol)} · ${esc(TF_LBL[b.tf] || b.tf)}</small></td>
            <td>
              <span class="bc-dir ${dir > 0 ? 'up' : 'dn'}">${dir > 0 ? 'LONG' : 'SHORT'}</span>
              <b>${lm.open.length} ${lm.open.length === 1 ? 'нога' : 'ноги'}</b> · <small>${fmtDt(main.time)}</small><br>
              <small>${esc(ruEntryReason(main.comment, main.id, dir))}</small>
            </td>
            <td><b>${fmtPx(avgPx)}</b> → <b>${fmtPx(lm.lastPx)}</b></td>
            <td><b>${totQty.toFixed(4)}</b><br><small>~$${Math.round(notl)}</small></td>
            <td class="dn">${sl !== null ? `<b>${fmtPx(sl)}</b><br><small>${slPct >= 0 ? '+' : '−'}${Math.abs(slPct).toFixed(2)}% (−$${slUsd.toFixed(0)})</small>` : '—'}</td>
            <td style="color:#ff9800">${pyr !== null ? `<b>${fmtPx(pyr)}</b><br><small>${pyrPct >= 0 ? '+' : '−'}${Math.abs(pyrPct).toFixed(2)}%</small>` : 'Макс. ног'}</td>
            <td class="${lm.openPnlNet >= 0 ? 'up' : 'dn'}" style="font-weight:700">${fmtUsd(lm.openPnlNet, true)} <small>(${fmtPct(pnlPct)})</small><br><small style="color:var(--mut);font-weight:400">ком. −$${lm.commOpen.toFixed(2)}</small></td>
            <td style="white-space:nowrap">
              <button type="button" class="bc-chart-btn" data-act="chart" data-id="${b.id}" title="Показать на графике">📈 На график</button>
              <button type="button" class="bc-btn-warn" data-act="close" data-id="${b.id}" title="Закрыть позицию сейчас">✕</button>
              <button type="button" class="bc-btn-danger" data-act="stop" data-id="${b.id}" title="Закрыть и поставить на паузу">🛑</button>
            </td>
          </tr>`).join('')}</tbody></table>`
      : '<div class="b-empty-tbl" style="padding:12px">Сейчас открытых позиций нет — все боты в ожидании подтверждённого сигнала (условия и уровни входа видны на графике ниже).</div>';
  }

  function fullRender() {
    renderCommandBar();
    renderSummary();
    renderActivePositions();
    renderGrid();
    renderInspTabs();
    renderTables();
    renderChart();
  }

  function scheduleLiveUpdate() {
    if (renderRaf) return;
    renderRaf = setTimeout(() => {
      renderRaf = null;
      renderCommandBar();
      renderSummary();
      renderActivePositions();
      renderInspTabs();
      if (!$('#bGrid').querySelector('button:active, a:active')) renderGrid();
      if (bTab === 'open') renderTables();
      updateInspLivePrice();
    }, 800);
  }

  function syncWs() {
    const syms = [...new Set(bots.filter((b) => b.status === 'running').map((b) => b.symbol))].sort();
    const key = syms.join(',');
    if (key === wsSubs && ws && ws.readyState <= 1) return;
    wsSubs = key;
    if (ws) { try { ws.close(); } catch { /* ignore */ } ws = null; }
    clearInterval(wsTimer); wsTimer = null;
    if (!syms.length) { $('#bWsStat').textContent = 'Bybit WS: пауза'; return; }

    $('#bWsStat').textContent = 'Bybit WS: подключение…';
    ws = new WebSocket('wss://stream.bybit.com/v5/public/linear');
    ws.onopen = () => {
      $('#bWsStat').textContent = `Bybit WS: live (${syms.join(', ')})`;
      ws.send(JSON.stringify({ op: 'subscribe', args: syms.map((s) => 'tickers.' + s) }));
      wsTimer = setInterval(() => { if (ws && ws.readyState === 1) ws.send(JSON.stringify({ op: 'ping' })); }, 20000);
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (!msg.topic || !msg.topic.startsWith('tickers.') || !msg.data) return;
        const sym = msg.topic.slice(8);
        const px = parseFloat(msg.data.lastPrice || msg.data.markPrice);
        if (Number.isFinite(px) && px > 0) {
          livePrices[sym] = px;
          scheduleLiveUpdate();
        }
      } catch { /* ignore */ }
    };
    ws.onclose = () => {
      $('#bWsStat').textContent = 'Bybit WS: переподключение…';
      clearInterval(wsTimer); wsTimer = null;
      setTimeout(syncWs, 4000);
    };
    ws.onerror = () => { try { ws.close(); } catch { /* ignore */ } };
  }

  async function loadBots(quiet = false) {
    if (!quiet) $('#bLiveStat').textContent = 'Загрузка…';
    const j = await api('GET', 'bots');
    bots = j.bots || [];
    if (j.guard) guard = j.guard;
    syncWs();
    if (!quiet) fullRender();
    else { renderCommandBar(); renderSummary(); renderActivePositions(); renderGrid(); renderInspTabs(); renderTables(); renderChart(); }
  }

  function openEmergencyModal(mode, botId = 0) {
    const b = botId ? bots.find((x) => x.id === botId) : null;
    const openLegs = bots.reduce((s, x) => s + ((x.snapshot && x.snapshot.openTrades) ? x.snapshot.openTrades.length : 0), 0);
    const runningCnt = bots.filter((x) => x.status === 'running').length;
    const pausedCnt = bots.filter((x) => x.status === 'paused').length;
    const totOpenPnl = bots.reduce((s, x) => s + liveBotMetrics(x).openPnlNet, 0);

    const cfg = {
      kill_all: {
        title: '🚨 ЭКСТРЕННЫЙ СТОП ВСЕХ БОТОВ',
        desc: `Немедленно закрыть все открытые позиции (<b>${openLegs}</b> ног, текущ. P&amp;L <b class="${totOpenPnl >= 0 ? 'up' : 'dn'}">${fmtUsd(totOpenPnl, true)}</b>) по текущей рыночной цене и поставить всех ботов (<b>${runningCnt}</b>) на паузу до вашего запуска.`,
        btn: '🚨 Остановить всех и закрыть всё',
        btnCls: 'btn-danger',
        defReason: 'Экстренный стоп',
      },
      close_all: {
        title: '✕ Закрыть все открытые позиции',
        desc: `Принудительно закрыть <b>${openLegs}</b> открытых позиций по текущим ценам (суммарный P&amp;L <b class="${totOpenPnl >= 0 ? 'up' : 'dn'}">${fmtUsd(totOpenPnl, true)}</b>). Боты останутся включёнными и будут ждать следующий новый сигнал.`,
        btn: '✕ Закрыть все позиции',
        btnCls: 'btn-warn',
        defReason: 'Фиксация всех позиций',
      },
      pause_all: {
        title: '❚❚ Поставить всех ботов на паузу',
        desc: `Остановить поиск новых входов у <b>${runningCnt}</b> активных ботов. Уже открытые позиции (если есть) остаются под защитой своих SL.`,
        btn: '❚❚ Поставить всех на паузу',
        btnCls: 'btnpri',
        defReason: 'Пауза торговли',
      },
      resume_all: {
        title: '▶ Запустить всех ботов',
        desc: `Возобновить работу <b>${pausedCnt}</b> остановленных ботов с текущего момента (в период паузы новые сделки не открываются).`,
        btn: '▶ Запустить всех ботов',
        btnCls: 'btnpri',
        defReason: 'Возобновление работы',
      },
      bot_close: {
        title: `✕ Закрыть позицию · ${b ? b.name : ''}`,
        desc: b ? `Закрыть открытые ноги бота «<b>${esc(b.name)}</b>» по текущей цене <b>${fmtPx(liveBotMetrics(b).lastPx)}</b> (чистый P&amp;L <b class="${liveBotMetrics(b).openPnlNet >= 0 ? 'up' : 'dn'}">${fmtUsd(liveBotMetrics(b).openPnlNet, true)}</b>). Бот продолжит искать новые сигналы.` : '',
        btn: '✕ Закрыть позицию сейчас',
        btnCls: 'btn-warn',
        defReason: 'Ручное закрытие',
      },
      bot_stop: {
        title: `🛑 Экстренный стоп · ${b ? b.name : ''}`,
        desc: b ? `Немедленно закрыть открытую позицию бота «<b>${esc(b.name)}</b>» по цене <b>${fmtPx(liveBotMetrics(b).lastPx)}</b> и поставить бота на паузу.` : '',
        btn: '🛑 Закрыть и остановить бота',
        btnCls: 'btn-danger',
        defReason: 'Экстренный стоп',
      },
    }[mode];
    if (!cfg) return;

    emergState = { mode, botId };
    $('#bEmergTitle').textContent = cfg.title;
    $('#bEmergDesc').innerHTML = cfg.desc;
    $('#bEmergReason').value = '';
    $('#bEmergMsg').textContent = '';
    const confirmBtn = $('#bEmergConfirm');
    confirmBtn.textContent = cfg.btn;
    confirmBtn.className = cfg.btnCls;
    confirmBtn.disabled = false;
    document.querySelectorAll('#bEmergChips button').forEach((c) => c.classList.remove('on'));
    $('#bEmergDlg').classList.remove('hidden');
  }

  function openGuardModal() {
    const g = guard || {
      enabled: true, max_portfolio_dd_pct: 15, max_bot_dd_pct: 25, max_daily_loss_usd: 0,
      auto_action: 'kill_all', notify_tg: true, notify_trades: true, tgConfigured: false,
    };
    $('#bgEnabled').checked = !!g.enabled;
    $('#bgPortDd').value = g.max_portfolio_dd_pct ?? 15;
    $('#bgBotDd').value = g.max_bot_dd_pct ?? 25;
    $('#bgDayLoss').value = g.max_daily_loss_usd ?? 0;
    $('#bgAction').value = g.auto_action || 'kill_all';
    $('#bgNotifyTg').checked = !!g.notify_tg;
    $('#bgNotifyTrades').checked = !!g.notify_trades;
    $('#bGuardTgStat').innerHTML = g.tgConfigured
      ? '✅ Telegram-бот подключён (уведомления будут приходить мгновенно).'
      : '⚠️ Telegram-токен не настроен — укажите его в <a href="/" target="_blank">настройках алертов на главной</a> (кнопка «Алерт» → Telegram).';
    const lastEl = $('#bGuardLastTrig');
    if (g.last_trigger_msg) {
      lastEl.textContent = `Последнее срабатывание (${fmtDt(g.last_triggered_at)}): ${g.last_trigger_msg}`;
      lastEl.classList.remove('hidden');
    } else {
      lastEl.classList.add('hidden');
    }
    $('#bGuardMsg').textContent = '';
    $('#bGuardSave').disabled = false;
    $('#bGuardDlg').classList.remove('hidden');
  }

  async function loadScriptsForModal() {
    if (!scriptsList.length) {
      const j = await api('GET', 'mql/scripts');
      scriptsList = (j.scripts || []).filter((s) => s.lang === 'pine');
    }
    $('#bFormScript').innerHTML = scriptsList.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('');
    await updateModalPresets();
  }

  async function updateModalPresets() {
    const sid = +$('#bFormScript').value;
    const wrap = $('#bFormPresetWrap'), sel = $('#bFormPreset');
    wrap.classList.add('hidden'); sel.innerHTML = '';
    if (!sid) return;
    try {
      const j = await api('GET', 'mql/scripts/' + sid);
      const src = String(j.source || '');
      const m = /preset\s*=\s*input\.string\s*\([^[]*options\s*=\s*\[([\s\S]*?)\]/m.exec(src);
      if (m) {
        const opts = [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]).filter((x) => !/^Ручной|^Manual/i.test(x));
        if (opts.length) {
          sel.innerHTML = opts.map((o) => `<option value="${esc(o)}">${esc(o)}</option>`).join('');
          wrap.classList.remove('hidden');
        }
      }
    } catch { /* ignore */ }
  }

  async function boot() {
    const me = await fetch('/api/auth/me', { credentials: 'same-origin' }).then((r) => r.json());
    if (!me.user) { location.href = '/'; return; }
    csrf = me.csrf;
    $('#bUser').textContent = me.user.email;

    try {
      const st = JSON.parse(localStorage.getItem('pmt.state') || '{}');
      if (st.theme === 'light' || st.theme === 'dark') { $('#bTheme').value = st.theme; applyTheme(st.theme); }
    } catch { /* ignore */ }
    $('#bTheme').onchange = (e) => applyTheme(e.target.value);

    $('#bChartMode').onclick = (e) => {
      const b = e.target.closest('[data-cm]'); if (!b) return;
      chartMode = b.dataset.cm;
      document.querySelectorAll('#bChartMode button').forEach((x) => x.classList.toggle('on', x === b));
      renderChart();
    };
    document.querySelectorAll('[data-btab]').forEach((btn) => {
      btn.onclick = () => {
        bTab = btn.dataset.btab;
        document.querySelectorAll('[data-btab]').forEach((x) => x.classList.toggle('on', x === btn));
        $('#bTabOpen').classList.toggle('hidden', bTab !== 'open');
        $('#bTabTrades').classList.toggle('hidden', bTab !== 'trades');
        $('#bTabLog').classList.toggle('hidden', bTab !== 'log');
      };
    });
    $('#bFilterBot').onchange = renderTables;

    $('#bKillSwitch').onclick = () => openEmergencyModal('kill_all');
    $('#bCloseAllBtn').onclick = () => openEmergencyModal('close_all');
    $('#bPauseAllBtn').onclick = () => openEmergencyModal('pause_all');
    $('#bResumeAllBtn').onclick = () => openEmergencyModal('resume_all');

    $('#bRiskRadar').onclick = (e) => {
      const btn = e.target.closest('[data-goto-bot]');
      if (btn) loadInspector(+btn.dataset.gotoBot, true);
    };
    $('#bInspAnalysis').onclick = (e) => {
      const btn = e.target.closest('[data-insp-act]');
      if (!btn) return;
      openEmergencyModal(btn.dataset.inspAct === 'stop' ? 'bot_stop' : 'bot_close', +btn.dataset.id);
    };
    $('#bTabOpen').onclick = (e) => {
      const btn = e.target.closest('[data-tbl-act]');
      if (!btn) return;
      const id = +btn.dataset.id;
      if (btn.dataset.tblAct === 'chart') loadInspector(id, true);
      else if (btn.dataset.tblAct === 'close') openEmergencyModal('bot_close', id);
    };

    $('#bEmergClose').onclick = $('#bEmergCancel').onclick = () => $('#bEmergDlg').classList.add('hidden');
    $('#bEmergChips').onclick = (e) => {
      const b = e.target.closest('[data-reason]');
      if (!b) return;
      document.querySelectorAll('#bEmergChips button').forEach((x) => x.classList.toggle('on', x === b));
      $('#bEmergReason').value = b.dataset.reason;
    };
    $('#bEmergForm').onsubmit = async (e) => {
      e.preventDefault();
      if (!emergState) return;
      const btn = $('#bEmergConfirm'), msg = $('#bEmergMsg');
      btn.disabled = true;
      msg.textContent = 'Выполнение команды и пересчёт брокера…';
      msg.style.color = 'var(--mut)';
      const reason = $('#bEmergReason').value.trim();
      try {
        if (emergState.mode === 'bot_close' || emergState.mode === 'bot_stop') {
          const b = bots.find((x) => x.id === emergState.botId);
          const act = emergState.mode === 'bot_stop' ? 'stop' : 'close';
          const px = b ? liveBotMetrics(b).lastPx : undefined;
          const updated = await api('POST', `bots/${emergState.botId}/${act}`, { reason, price: px });
          bots = bots.map((x) => (x.id === emergState.botId ? updated : x));
        } else {
          const res = await api('POST', 'bots/emergency', { action: emergState.mode, reason, prices: livePrices });
          bots = res.bots || [];
          if (res.guard) guard = res.guard;
        }
        $('#bEmergDlg').classList.add('hidden');
        syncWs(); fullRender();
        if (inspBotId) loadInspector(inspBotId, false);
      } catch (err) {
        msg.textContent = err.message;
        msg.style.color = 'var(--dn)';
        btn.disabled = false;
      }
    };

    $('#bGuardBtn').onclick = openGuardModal;
    $('#bGuardClose').onclick = $('#bGuardCancel').onclick = () => $('#bGuardDlg').classList.add('hidden');
    $('#bGuardBannerHide').onclick = async () => {
      try {
        const res = await api('POST', 'bots/guard', { clear_alert: true });
        if (res.guard) guard = res.guard;
        renderCommandBar();
      } catch { /* ignore */ }
    };
    $('#bGuardForm').onsubmit = async (e) => {
      e.preventDefault();
      const btn = $('#bGuardSave'), msg = $('#bGuardMsg');
      btn.disabled = true;
      msg.textContent = 'Сохранение…'; msg.style.color = 'var(--mut)';
      try {
        const res = await api('POST', 'bots/guard', {
          enabled: $('#bgEnabled').checked,
          max_portfolio_dd_pct: parseFloat($('#bgPortDd').value) || 0,
          max_bot_dd_pct: parseFloat($('#bgBotDd').value) || 0,
          max_daily_loss_usd: parseFloat($('#bgDayLoss').value) || 0,
          auto_action: $('#bgAction').value,
          notify_tg: $('#bgNotifyTg').checked,
          notify_trades: $('#bgNotifyTrades').checked,
          clear_alert: true,
        });
        if (res.guard) guard = res.guard;
        $('#bGuardDlg').classList.add('hidden');
        renderCommandBar();
      } catch (err) {
        msg.textContent = err.message; msg.style.color = 'var(--dn)';
        btn.disabled = false;
      }
    };

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        $('#bEmergDlg').classList.add('hidden');
        $('#bAddDlg').classList.add('hidden');
        $('#bGuardDlg').classList.add('hidden');
      }
    });

    $('#bRefresh').onclick = async () => {
      const btn = $('#bRefresh');
      btn.disabled = true; btn.textContent = 'Пересчёт…';
      try {
        const j = await api('POST', 'bots/refresh');
        bots = j.bots || [];
        if (j.guard) guard = j.guard;
        syncWs(); fullRender();
        if (inspBotId) loadInspector(inspBotId, false);
      } catch (e) {
        alert(e.message);
      } finally {
        btn.disabled = false; btn.textContent = '↻ Обновить';
      }
    };

    $('#bInspTabs').onclick = (e) => {
      const b = e.target.closest('[data-insp]');
      if (b) loadInspector(+b.dataset.insp, false);
    };
    $('#bInspScaleD1').onchange = () => { if (inspData) renderInspector(); };
    $('#bActivePositions').onclick = (e) => {
      const btn = e.target.closest('[data-act]');
      if (btn) {
        const act = btn.dataset.act, id = +btn.dataset.id;
        if (act === 'chart') loadInspector(id, true);
        else if (act === 'close' || act === 'stop') openEmergencyModal(act === 'stop' ? 'bot_stop' : 'bot_close', id);
        return;
      }
      const row = e.target.closest('[data-pos-id]');
      if (row) loadInspector(+row.dataset.posId, true);
    };
    $('#bInspReload').onclick = () => { if (inspBotId) loadInspector(inspBotId, false); };

    $('#bGrid').onclick = async (e) => {
      const btn = e.target.closest('[data-act]'); if (!btn) return;
      const act = btn.dataset.act, id = +btn.dataset.id;
      if (act === 'chart') {
        loadInspector(id, true);
        return;
      }
      if (act === 'close' || act === 'stop') {
        openEmergencyModal(act === 'stop' ? 'bot_stop' : 'bot_close', id);
        return;
      }
      const b = bots.find((x) => x.id === id);
      if (act === 'del' && !confirm(`Удалить тестового бота «${b ? b.name : id}»?`)) return;
      if (act === 'reset' && !confirm(`Сбросить баланс бота «${b ? b.name : id}» до $${b ? b.initial_capital : 500} и начать отсчёт заново с этого момента?`)) return;
      btn.disabled = true;
      try {
        if (act === 'del') {
          await api('DELETE', 'bots/' + id);
          bots = bots.filter((x) => x.id !== id);
          if (inspBotId === id) {
            inspBotId = bots.length ? bots[0].id : 0;
            inspData = null;
          }
        } else {
          const updated = await api('POST', `bots/${id}/${act}`);
          bots = bots.map((x) => (x.id === id ? updated : x));
        }
        syncWs(); fullRender();
        if (inspBotId && (act === 'del' || act === 'reset' || act === 'resume')) loadInspector(inspBotId, false);
        else renderInspTabs();
      } catch (err) {
        alert(err.message);
      } finally {
        btn.disabled = false;
      }
    };

    $('#bAddBtn').onclick = async () => {
      $('#bFormMsg').textContent = '';
      $('#bAddDlg').classList.remove('hidden');
      await loadScriptsForModal();
    };
    $('#bAddClose').onclick = $('#bAddCancel').onclick = () => $('#bAddDlg').classList.add('hidden');
    $('#bFormScript').onchange = updateModalPresets;
    $('#bAddForm').onsubmit = async (e) => {
      e.preventDefault();
      const msg = $('#bFormMsg'); msg.textContent = 'Запуск и первичный расчёт…'; msg.style.color = 'var(--mut)';
      const inputs = {};
      if (!$('#bFormPresetWrap').classList.contains('hidden') && $('#bFormPreset').value) {
        inputs.preset = $('#bFormPreset').value;
      }
      try {
        const created = await api('POST', 'bots', {
          script_id: +$('#bFormScript').value,
          symbol: $('#bFormSym').value.trim().toUpperCase(),
          tf: $('#bFormTf').value,
          initial_capital: parseFloat($('#bFormCap').value) || 500,
          commission_value: parseFloat($('#bFormComm').value) || 0.055,
          name: $('#bFormName').value.trim(),
          inputs,
        });
        bots.push(created);
        $('#bAddDlg').classList.add('hidden');
        syncWs(); fullRender();
        loadInspector(created.id, true);
      } catch (err) {
        msg.textContent = err.message; msg.style.color = 'var(--dn)';
      }
    };

    await loadBots(false);
    if (bots.length && !inspBotId) {
      const openBot = bots.find((b) => b.snapshot && b.snapshot.openTrades && b.snapshot.openTrades.length);
      loadInspector((openBot || bots[0]).id, false);
    }
    setInterval(() => loadBots(true).catch(() => {}), 30000);
  }

  boot().catch((e) => { $('#bLiveStat').textContent = 'Ошибка: ' + e.message; });
})();

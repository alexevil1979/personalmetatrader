// node tests/templates_and_ta.test.js — Execute every built-in Pine v5 template & verify TA Rating engine
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { run, describe } = require('../pine/engine');
const PMTInd = require('../public/assets/indicators.js');
const { computeTaSummary } = require('../public/assets/market_panels.js');

// ---- 1) Extract PINE_TEMPLATE and PINE_PRO_TEMPLATES verbatim from terminal.js ----
const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'assets', 'terminal.js'), 'utf8');
const mTpl = src.match(/const PINE_TEMPLATE = (`[\s\S]*?`);\r?\n\s*const PINE_PRO_TEMPLATES = (\{[\s\S]*?\r?\n\s*\});/);
assert.ok(mTpl, 'Could not locate PINE_TEMPLATE / PINE_PRO_TEMPLATES in terminal.js');
const sandbox = {};
vm.runInNewContext(`var PINE_TEMPLATE = ${mTpl[1]}; var PINE_PRO_TEMPLATES = ${mTpl[2]};`, sandbox);

const baseT = 1700000000;
function makeOscCandles(n = 320) {
  const out = [];
  let prev = 100;
  for (let i = 0; i < n; i++) {
    const wave = Math.sin(i / 7) * 14 + Math.sin(i / 23) * 8 + i * 0.03;
    const c = Math.max(20, 100 + wave);
    const o = prev;
    const h = Math.max(o, c) + 1.8;
    const l = Math.min(o, c) - 1.8;
    prev = c;
    out.push({ time: baseT + i * 3600, open: o, high: h, low: l, close: c, volume: 100 + (i % 50) * 5 });
  }
  return out;
}
function makeTrendCandles(n, dir) {
  const out = [];
  let px = dir > 0 ? 100 : 500;
  for (let i = 0; i < n; i++) {
    const o = px;
    const c = Math.max(5, o + dir * 1.1 + Math.sin(i / 3) * 0.35);
    const h = Math.max(o, c) + 0.6;
    const l = Math.min(o, c) - 0.6;
    px = c;
    out.push({ time: baseT + i * 3600, open: o, high: h, low: l, close: c, volume: 200 });
  }
  return out;
}

const osc = makeOscCandles(320);
const exec = (code) => run({ source: code, candles: osc, inputs: {}, symbol: 'BTCUSDT', periodMin: 60, point: 0.01, extra: {} });

const rBase = exec(sandbox.PINE_TEMPLATE);
assert.ok(rBase.ok, 'PINE_TEMPLATE failed: ' + rBase.error);
assert.ok(rBase.plots.length >= 1, 'PINE_TEMPLATE should plot SMA');
assert.ok(rBase.labels.length > 0, 'PINE_TEMPLATE should emit crossover labels');

const keys = Object.keys(sandbox.PINE_PRO_TEMPLATES);
assert.strictEqual(keys.length, 8, 'Expected 8 PINE_PRO_TEMPLATES');

for (const k of keys) {
  const [title, code] = sandbox.PINE_PRO_TEMPLATES[k];
  const r = exec(code);
  assert.ok(r.ok, `Template ${k} (${title}) failed: ${r.error} (line ${r.line})`);
  assert.ok(r.info, `Template ${k} missing info`);

  if (k === 'ema_cross' || k === 'rsi_trail' || k === 'pivot_brk' || k === 'ma_cross_2bar_strat') {
    assert.strictEqual(r.info.isStrategy, true, `${k} must be a strategy`);
    if (k !== 'ma_cross_2bar_strat') {
      assert.ok(r.strategy && r.strategy.trades.length > 0, `${k} should produce trades`);
    }
    const m = r.strategy.metrics;
    assert.ok(Number.isFinite(m.netProfit) && Number.isFinite(m.winRate) && Number.isFinite(m.maxDrawdownPct), `${k} metrics must be finite`);
  } else if (k === 'supertrend_al') {
    assert.ok(r.plots.length >= 1, 'supertrend_al should produce plot');
    assert.ok(r.labels.length > 0 || r.alerts.length > 0, 'supertrend_al should produce flip labels/alerts');
  } else if (k === 'bb_fill') {
    assert.strictEqual(r.plots.length, 3, 'bb_fill should have 3 plots');
    assert.ok(r.fills && r.fills.length > 0, 'bb_fill should have fill area');
  } else if (k === 'macd_bar') {
    assert.strictEqual(r.plots.length, 3, 'macd_bar should have 3 plots');
    assert.ok(r.barcolors && r.barcolors.length > 0, 'macd_bar should emit barcolor');
  } else if (k === 'ma_cross_2bar') {
    assert.strictEqual(r.plots.length, 1, 'ma_cross_2bar should plot MA');
    assert.ok(r.labels.length > 0, 'ma_cross_2bar should emit reversal labels');
  }
}

// Deterministic verification of ma_cross_2bar state machine (2-bar confirm + single-bar dip reset)
const ma2Code = fs.readFileSync(path.join(__dirname, '..', 'pine', 'samples', 'ma_cross_2bar.pine'), 'utf8');
const ma2Candles = [];
for (let i = 0; i < 25; i++) {
  const c = 100 + i * 2;
  const o = c - 1;
  ma2Candles.push({ time: baseT + i * 300, open: o, high: c + 0.5, low: o - 0.5, close: c, volume: 100 });
}
const customBars = [
  [147, 148, 109, 110], // 25: single-bar dip below MA (bearish, dnCount=1)
  [111, 151, 110, 150], // 26: recovery above MA -> resets armedDown, no signal
  [149, 150, 114, 115], // 27: cross down #1 below MA (bearish, dnCount=1)
  [115, 120, 114, 119], // 28: bullish pullback staying below MA -> dnCount stays 1 (not reset)
  [119, 120, 104, 105], // 29: 2nd bearish close below MA -> 1st ▼ (Пробой MA) expected here
  [105, 112, 100, 102], // 30: away below MA #1
  [102, 110, 99, 101],  // 31: away below MA #2
  [101, 132, 100, 108], // 32: early touch after only 2 away bars (<3) -> no retest, resets awayBars
  [108, 112, 103, 105], // 33: away below MA #1
  [105, 110, 101, 104], // 34: away below MA #2
  [104, 109, 100, 103], // 35: away below MA #3
  [103, 132, 101, 122], // 36: touch within 35 min after 3 away bars (even closing > MA) -> 2nd ▼ (Ретест MA)
  [122, 130, 104, 105], // 37: another MA touch -> no 3rd ▼ (waitRetest already cleared)
  [106, 152, 105, 150], // 38: cross up #1 above MA (bullish, upCount=1)
  [150, 151, 145, 146], // 39: bearish pullback above MA -> upCount stays 1
  [146, 160, 145, 158], // 40: 2nd bullish close above MA -> 1st ▲ (Пробой MA) expected here
  [158, 162, 154, 160], // 41: away above MA #1
  [160, 164, 156, 162], // 42: away above MA #2
  [162, 166, 158, 164], // 43: away above MA #3
  [164, 165, 115, 152], // 44: touch within 20 min after 3 away bars -> 2nd ▲ (Ретест MA) expected here
  [150, 151, 105, 108], // 45: cross down #1 (dnCount=1)
  [108, 110, 100, 102], // 46: cross down #2 -> 1st ▼ (Пробой MA) expected here
];
for (let k = 0; k < 13; k++) {
  customBars.push([102, 110, 99, 101]); // 47..59: 13 M5 bars away below MA (65 min elapsed after bar#46)
}
customBars.push([101, 135, 100, 105]); // 60: MA touch at +70 min (> 60 min) -> must NOT fire 2nd ▼

customBars.forEach(([o, h, l, c], k) => {
  ma2Candles.push({ time: baseT + (25 + k) * 300, open: o, high: h, low: l, close: c, volume: 100 });
});
const rMa2 = run({ source: ma2Code, candles: ma2Candles, inputs: {}, symbol: 'BTCUSDT', periodMin: 5, point: 0.01, extra: {} });
assert.ok(rMa2.ok, 'ma_cross_2bar sample failed: ' + rMa2.error);
assert.strictEqual(rMa2.labels.length, 5, `Expected 5 labels (3 breakout + 2 retest), got ${rMa2.labels.length}: ${JSON.stringify(rMa2.labels)}`);
const exp = [
  { x: 29, text: '▼', tooltip: 'Пробой MA', semi: true },
  { x: 36, text: '▼', tooltip: 'Ретест MA', semi: false },
  { x: 40, text: '▲', tooltip: 'Пробой MA', semi: true },
  { x: 44, text: '▲', tooltip: 'Ретест MA', semi: false },
  { x: 46, text: '▼', tooltip: 'Пробой MA', semi: true },
];
exp.forEach((e, i) => {
  const lb = rMa2.labels[i];
  assert.strictEqual(lb.text, e.text, `label[${i}] text`);
  assert.strictEqual(lb.x, e.x, `label[${i}] bar index`);
  assert.strictEqual(rMa2.times[lb.x], ma2Candles[e.x].time, `label[${i}] timestamp`);
  assert.strictEqual(lb.tooltip, e.tooltip, `label[${i}] tooltip`);
  assert.strictEqual(String(lb.color).startsWith('rgba('), e.semi, `label[${i}] transparency=${e.semi} (${lb.color})`);
});

const dMa2 = describe(ma2Code);
assert.ok(dMa2.ok, 'describe(ma2Code) failed');
assert.strictEqual(dMa2.info.inputs.length, 16, `Expected 16 inputs for ma_cross_2bar, got ${dMa2.info.inputs.length}`);
const byNm = Object.fromEntries(dMa2.info.inputs.map((x) => [x.name, x]));
assert.strictEqual(byNm.maColor.kind, 'color', 'maColor input kind must be color');
assert.strictEqual(byNm.maColor.default, '#2962FF', 'maColor default must resolve color.blue');
assert.strictEqual(byNm.upColor.default, '#4CAF50', 'upColor default must resolve color.green');
assert.strictEqual(byNm.dnColor.default, '#F23645', 'dnColor default must resolve color.red');

const rMa2Custom = run({
  source: ma2Code,
  candles: ma2Candles,
  inputs: { maColor: '#FF9800', maWidth: 3, showBreakout: false, requireConsecutive: true, retestSameSide: true, firstTransp: 20 },
  symbol: 'BTCUSDT',
  periodMin: 5,
  point: 0.01,
  extra: {},
});
assert.ok(rMa2Custom.ok, 'ma_cross_2bar custom inputs failed: ' + rMa2Custom.error);
assert.strictEqual(rMa2Custom.plots[0].color, '#FF9800', 'maColor override must apply to plot color');
assert.strictEqual(rMa2Custom.plots[0].width, 3, 'maWidth override must apply to plot width');
// With showBreakout=false and requireConsecutive=true: bar 27+28+29 fails strict consecutive down because bar 28 is green;
// bar 36 closes > MA so retestSameSide=true skips bar 36; bar 38+39+40 fails strict consecutive up (bar 39 red) => 0 breakout & 0 retest on that fixture.
assert.strictEqual(rMa2Custom.labels.length, 0, 'Custom strict/hidden options must filter accordingly');

const ma2StratCode = fs.readFileSync(path.join(__dirname, '..', 'pine', 'samples', 'ma_cross_2bar_strategy.pine'), 'utf8');
const oscM5 = makeOscCandles(600).map((c, idx) => ({ ...c, time: baseT + idx * 300 }));
const rStrat1 = run({
  source: ma2StratCode,
  candles: oscM5,
  inputs: { maType: 'SMA', len: 50, maSrc: 'close', confirmBars: 2, onlyDirCandles: true, requireConsecutive: false, retestMinAway: 1, retestMaxMin: 90, retestSameSide: false, entryMode: 'Ретест MA', slPct: 2.5, tpPct: 0, reverseOnOpp: true },
  symbol: 'BTCUSDT',
  periodMin: 5,
  point: 0.01,
  extra: {},
});
assert.ok(rStrat1.ok && rStrat1.strategy && rStrat1.strategy.trades.length > 0, 'ma_cross_2bar_strategy Preset 1-style run should produce trades');
const rStrat2 = run({
  source: ma2StratCode,
  candles: oscM5,
  inputs: { maType: 'EMA', len: 50, maSrc: 'hlc3', confirmBars: 2, onlyDirCandles: true, requireConsecutive: false, retestMinAway: 1, retestMaxMin: 90, retestSameSide: false, entryMode: 'Ретест MA', slPct: 2.5, tpPct: 5.0, reverseOnOpp: false },
  symbol: 'BTCUSDT',
  periodMin: 5,
  point: 0.01,
  extra: {},
});
assert.ok(rStrat2.ok && rStrat2.strategy && rStrat2.strategy.trades.length > 0, 'ma_cross_2bar_strategy Preset 2-style SL/TP run should produce trades');

console.log(`OK all 9 built-in Pine v5 templates executed cleanly (${keys.join(', ')})`);

// ---- 2) TA Rating Engine (20 signals: 8 oscillators + 12 MAs) ----
assert.strictEqual(computeTaSummary(osc.slice(0, 10), PMTInd), null, 'returns null on < 25 candles');

const upTa = computeTaSummary(makeTrendCandles(300, 1), PMTInd);
assert.ok(upTa, 'upTa should compute');
assert.strictEqual(upTa.osc.length, 8, '8 oscillators');
assert.strictEqual(upTa.ma.length, 12, '12 moving averages');
assert.strictEqual(upTa.tAll.buy + upTa.tAll.neu + upTa.tAll.sell, 20, '20 total signals');
assert.ok(upTa.osc.concat(upTa.ma).every((x) => x.val !== '—'), 'all 20 signal values should be populated on 300 bars');
assert.ok(upTa.score > 0.2, `uptrend score should be bullish (>0.2), got ${upTa.score}`);

const dnTa = computeTaSummary(makeTrendCandles(300, -1), PMTInd);
assert.ok(dnTa && dnTa.score < -0.2, `downtrend score should be bearish (<-0.2), got ${dnTa && dnTa.score}`);

console.log(`OK TA Rating engine: uptrend score=${upTa.score.toFixed(2)} (${upTa.verdict[0]}), downtrend score=${dnTa.score.toFixed(2)} (${dnTa.verdict[0]})`);

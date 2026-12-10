'use strict';
(() => {
  const $ = (s) => document.querySelector(s);
  const esc = (x) => String(x).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const nf = (x, d = 2) => (x === null || x === undefined || Number.isNaN(x) ? '—' : Number(x).toLocaleString('ru-RU', { maximumFractionDigits: d, minimumFractionDigits: d }));
  const fdt = (t) => new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ');
  const tMsg = (t, bad) => { const el = $('#testMsg'); el.textContent = t || ''; el.className = bad ? 'dn' : 'up'; };

  let csrf = '', tChart = null, tLast = null, tShown = 0, tPctMode = false, tTab = 'over', optRows = [], curInputsMeta = [];

  const PRESETS = {
    bot7_noise: {
      scriptName: 'Bot 7: Noise Band + ER [Algovibes] PRO',
      cat: 'linear', sym: 'ETHUSDT', tf: '60', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'PRO Универсал (H1): ER>0.30 + NoiseBand 14д + Пир.2× + 7д (Риск 3%)' },
    },
    bot1_sqz: {
      scriptName: 'Bot 1: Squeeze Momentum [LazyBear] PRO',
      cat: 'linear', sym: 'BTCUSDT', tf: '60', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'PRO Баланс (H1): Пир.2× (+50%@2.5R/5R) + 7д пауза · D1 EMA50 · Риск 3% ≤3x' },
    },
    bot2_utst: {
      scriptName: 'Bot 2: UT Bot + Supertrend PRO',
      cat: 'linear', sym: 'ETHUSDT', tf: '60', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'PRO Баланс (H1): key=4 · ST(3) · Пир.2× + 7д пауза (Риск 3% ≤3x)' },
    },
    bot3_donch: {
      scriptName: 'Bot 3: Donchian Turtle + Hybrid PRO',
      cat: 'linear', sym: 'BTCUSDT', tf: '60', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'PRO Гибрид (H1): Donchian 55 + Range BB (ADX<20) · Пир.2× · Риск 3%' },
    },
    bot4_jesse: {
      scriptName: 'Bot 4: Jesse MTF VWMA Trend PRO',
      cat: 'linear', sym: 'ETHUSDT', tf: '240', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'PRO Баланс (H4): VWMA 50 + D1 EMA50 + Пир.2× + 7д пауза (Риск 3% ≤3x)' },
    },
    bot5_nfi: {
      scriptName: 'Bot 5: NFI Lite (NostalgiaForInfinity) PRO',
      cat: 'linear', sym: 'BTCUSDT', tf: '240', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'PRO Баланс (H1): Откат EMA20 + RSI<38 + D1 EMA50 · Пир.2× (Риск 3%)' },
    },
    bot6_passiv: {
      scriptName: 'Bot 6: Passivbot Adaptive Grid/DCA',
      cat: 'linear', sym: 'ETHUSDT', tf: '60', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'D1-Тренд DCA (H1): Лимит-сетка 1.5×ATR · 5 ордеров · TP 1.5% · SL 12%' },
    },
    nwe_v2_bal: {
      scriptName: 'Nadaraya-Watson Envelope v2 (PRO)',
      cat: 'linear', sym: 'BTCUSDT', tf: '60', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'Баланс PRO (H1): Пир.2× (+50%@2.5R/5R) + АнтиМарт ×1.5 (Риск 4% ≤5x)', hBw: 12.0, mult: 3.0, emaLen: 200, d1EmaLen: 50, slAtr: 3.5, riskPct: 4.0, maxLev: 3.5, winMult: 1.5, winMaxSteps: 2, skipAfterSl: 0, pyr1R: 2.5, pyr2R: 5.0, pyrPct: 50.0, pyrMaxLev: 5.0, pyrSlMode: 'В БУ 1-й ноги' },
    },
    nwe_v2_sniper: {
      scriptName: 'Nadaraya-Watson Envelope v2 (PRO)',
      cat: 'linear', sym: 'BTCUSDT', tf: '60', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'Снайпер PRO (H1): Пир.+75%@3R + Пропуск 1 SL + АнтиМарт ×1.5 (Риск 4% ≤5.5x)', hBw: 12.0, mult: 3.0, emaLen: 200, d1EmaLen: 50, slAtr: 3.5, riskPct: 4.0, maxLev: 4.0, winMult: 1.5, winMaxSteps: 2, skipAfterSl: 1, pyr1R: 3.0, pyr2R: 0.0, pyrPct: 75.0, pyrMaxLev: 5.5, pyrSlMode: 'В БУ 1-й ноги' },
    },
    nwe_v2_turbo: {
      scriptName: 'Nadaraya-Watson Envelope v2 (PRO)',
      cat: 'linear', sym: 'BTCUSDT', tf: '60', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'Турбо PRO (H1): Пир.2× (+75%@3R/6R) + Пропуск 1 SL + Анти ×1.5 (Риск 5% ≤6x)', hBw: 12.0, mult: 3.0, emaLen: 200, d1EmaLen: 50, slAtr: 3.5, riskPct: 5.0, maxLev: 4.0, winMult: 1.5, winMaxSteps: 2, skipAfterSl: 1, pyr1R: 3.0, pyr2R: 6.0, pyrPct: 75.0, pyrMaxLev: 6.0, pyrSlMode: 'В БУ 1-й ноги' },
    },
    nwe_v2_safe: {
      scriptName: 'Nadaraya-Watson Envelope v2 (PRO)',
      cat: 'linear', sym: 'BTCUSDT', tf: '60', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'Сейф PRO (H1): Пир.+50%@3R + Пропуск 1 SL + Анти ×1.25 (Риск 3% ≤4.5x)', hBw: 12.0, mult: 3.0, emaLen: 200, d1EmaLen: 50, slAtr: 3.5, riskPct: 3.0, maxLev: 3.0, winMult: 1.25, winMaxSteps: 2, skipAfterSl: 1, pyr1R: 3.0, pyr2R: 0.0, pyrPct: 50.0, pyrMaxLev: 4.5, pyrSlMode: 'В БУ 1-й ноги' },
    },
    nwe_v2_alt: {
      scriptName: 'Nadaraya-Watson Envelope v2 (PRO)',
      cat: 'linear', sym: 'BTCUSDT', tf: '60', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'Альт-Универсал PRO (H1): h=16 · D1 EMA50 · Пир.+75%@3R + Анти ×1.5 (Риск 4% ≤5.5x)', hBw: 16.0, mult: 3.0, emaLen: 0, d1EmaLen: 50, slAtr: 3.0, riskPct: 4.0, maxLev: 3.5, winMult: 1.5, winMaxSteps: 2, skipAfterSl: 0, pyr1R: 3.0, pyr2R: 0.0, pyrPct: 75.0, pyrMaxLev: 5.5, pyrSlMode: 'В БУ 1-й ноги' },
    },
    nwe_h1_bal: {
      scriptName: 'Nadaraya-Watson Envelope — Strategy',
      cat: 'linear', sym: 'BTCUSDT', tf: '60', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'PRO H1 Баланс: Пробой h=12 m=3 · D1 EMA50 + EMA200 · SL 3.5 ATR (Риск 3% ≤3x ×1.25)', hBw: 12.0, mult: 3.0, sigMode: 'Пробой конверта (Тренд)', emaLen: 200, d1EmaLen: 50, reverseOnOpp: true, slAtr: 3.5, riskPct: 3.0, maxLev: 3.0, winMult: 1.25 },
    },
    nwe_h1_uni: {
      scriptName: 'Nadaraya-Watson Envelope — Strategy',
      cat: 'linear', sym: 'BTCUSDT', tf: '60', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'PRO H1 Универсал: Пробой h=16 m=3 · D1 EMA50 · SL 3.0 ATR (Риск 3% ≤3x ×1.25)', hBw: 16.0, mult: 3.0, sigMode: 'Пробой конверта (Тренд)', emaLen: 0, d1EmaLen: 50, reverseOnOpp: true, slAtr: 3.0, riskPct: 3.0, maxLev: 3.0, winMult: 1.25 },
    },
    nwe_h1_safe: {
      scriptName: 'Nadaraya-Watson Envelope — Strategy',
      cat: 'linear', sym: 'BTCUSDT', tf: '60', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'PRO H1 Сейф: Пробой h=12 m=3 · D1 EMA50 · SL 3.5 ATR (Риск 2% ≤2.5x)', hBw: 12.0, mult: 3.0, sigMode: 'Пробой конверта (Тренд)', emaLen: 0, d1EmaLen: 50, reverseOnOpp: true, slAtr: 3.5, riskPct: 2.0, maxLev: 2.5, winMult: 1.0 },
    },
    nwe_m15_pro: {
      scriptName: 'Nadaraya-Watson Envelope — Strategy',
      cat: 'linear', sym: 'BTCUSDT', tf: '15', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'PRO M15: Пробой h=12 m=3 · D1 EMA50 · SL 3.5 ATR (Риск 2.5% ≤2.5x)', hBw: 12.0, mult: 3.0, sigMode: 'Пробой конверта (Тренд)', emaLen: 0, d1EmaLen: 50, reverseOnOpp: true, slAtr: 3.5, riskPct: 2.5, maxLev: 2.5, winMult: 1.0 },
    },
    ma_h1_pro: {
      scriptName: 'MA Cross + Retest Strategy',
      cat: 'linear', sym: 'BTCUSDT', tf: '60', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'v3 Баланс PRO (H1): Анти-Флэт 7д + Пир.+50%@3R (Риск 3% ≤4.5x)', maType: 'WMA', len: 50, confirmBars: 2, entryMode: 'Оба сигнала', retestMaxBars: 36, emaLen: 200, d1EmaLen: 50, cdAfterWinHrs: 168, bigWinR: 3.0, beR: 0.0, reverseOnOpp: true, slAtr: 3.0, riskPct: 3.0, maxLev: 3.0, winMult: 1.25, pyr1R: 3.0, pyr2R: 0.0, pyrPct: 50.0, pyrMaxLev: 4.5, pyrSlMode: 'В БУ 1-й ноги' },
    },
    ma_h1_v3_bal2: {
      scriptName: 'MA Cross + Retest Strategy',
      cat: 'linear', sym: 'BTCUSDT', tf: '60', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'v3 Баланс 2× Пир. (H1): Анти-Флэт 7д + Пир.+50%@2.5R/5R (Риск 3% ≤5x)', maType: 'WMA', len: 50, confirmBars: 2, entryMode: 'Оба сигнала', retestMaxBars: 36, emaLen: 200, d1EmaLen: 50, cdAfterWinHrs: 168, bigWinR: 3.0, beR: 0.0, reverseOnOpp: true, slAtr: 3.0, riskPct: 3.0, maxLev: 3.0, winMult: 1.25, pyr1R: 2.5, pyr2R: 5.0, pyrPct: 50.0, pyrMaxLev: 5.0, pyrSlMode: 'В БУ 1-й ноги' },
    },
    ma_h1_v3_turbo: {
      scriptName: 'MA Cross + Retest Strategy',
      cat: 'linear', sym: 'BTCUSDT', tf: '60', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'v3 Турбо PRO (H1): Анти-Флэт 7д + Пир.+75%@3R + Анти ×1.5 (Риск 4% ≤5.5x)', maType: 'WMA', len: 50, confirmBars: 2, entryMode: 'Оба сигнала', retestMaxBars: 36, emaLen: 200, d1EmaLen: 50, cdAfterWinHrs: 168, bigWinR: 3.0, beR: 0.0, reverseOnOpp: true, slAtr: 3.0, riskPct: 4.0, maxLev: 3.5, winMult: 1.5, pyr1R: 3.0, pyr2R: 0.0, pyrPct: 75.0, pyrMaxLev: 5.5, pyrSlMode: 'В БУ 1-й ноги' },
    },
    ma_h1_v3_safe: {
      scriptName: 'MA Cross + Retest Strategy',
      cat: 'linear', sym: 'BTCUSDT', tf: '60', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'v3 Сейф PRO (H1): Анти-Флэт 7д + BE@3R (без пирамидинга, Риск 3% ≤3x)', maType: 'WMA', len: 50, confirmBars: 2, entryMode: 'Оба сигнала', retestMaxBars: 36, emaLen: 200, d1EmaLen: 50, cdAfterWinHrs: 168, bigWinR: 3.0, beR: 3.0, reverseOnOpp: true, slAtr: 3.0, riskPct: 3.0, maxLev: 3.0, winMult: 1.25, pyr1R: 0.0, pyr2R: 0.0, pyrPct: 50.0, pyrMaxLev: 3.0, pyrSlMode: 'В БУ 1-й ноги' },
    },
    ma_h1_w24: {
      scriptName: 'MA Cross + Retest Strategy',
      cat: 'linear', sym: 'BTCUSDT', tf: '60', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'PRO H1 WMA 24: c=3 · Пробой · D1 EMA50 + EMA200 · SL 3 ATR (Риск 3% ≤3x)', maType: 'WMA', len: 24, confirmBars: 3, entryMode: 'Пробой MA', emaLen: 200, d1EmaLen: 50, reverseOnOpp: true, slAtr: 3.0, riskPct: 3.0, maxLev: 3.0, winMult: 1.25 },
    },
    ma_h4_pro: {
      scriptName: 'MA Cross + Retest Strategy',
      cat: 'linear', sym: 'BTCUSDT', tf: '240', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'PRO H4 Универсал: WMA 24 c=3 · Оба · EMA200 · SL 3 ATR (Риск 3% ≤3x)', maType: 'WMA', len: 24, confirmBars: 3, entryMode: 'Оба сигнала', retestMaxBars: 24, emaLen: 200, d1EmaLen: 0, reverseOnOpp: true, slAtr: 3.0, riskPct: 3.0, maxLev: 3.0, winMult: 1.25 },
    },
    pctf_h1: {
      scriptName: 'Price Channel + Trend Flip — Strategy',
      cat: 'linear', sym: 'BTCUSDT', tf: '60', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'PRO Универсал (H1): H4+D1+EMA200 · SL 4.5 / Trail 8→3.5 ATR (Риск 3% ×1.25)', htfFilter: 'По H4 + D1', emaLen: 200, exitOnFlip: false, slAtr: 4.5, tpAtr: 0, trailActAtr: 8.0, trailAtr: 3.5, riskPct: 3.0, maxLev: 3.0, winMult: 1.25 },
    },
    pctf_h1_1x: {
      scriptName: 'Price Channel + Trend Flip — Strategy',
      cat: 'linear', sym: 'BTCUSDT', tf: '60', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'PRO 1x Без плеча (H1): H4+D1+EMA200 · SL 3.5 / Trail 8→4.0 ATR', htfFilter: 'По H4 + D1', emaLen: 200, exitOnFlip: false, slAtr: 3.5, tpAtr: 0, trailActAtr: 8.0, trailAtr: 4.0, riskPct: 0, maxLev: 1.0, winMult: 1.0 },
    },
    pctf_h1_safe: {
      scriptName: 'Price Channel + Trend Flip — Strategy',
      cat: 'linear', sym: 'BTCUSDT', tf: '60', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'PRO Сейф (H1): H4+D1+EMA200 · SL 4.5 / Trail 8→3.5 ATR (Риск 2% ≤2.5x)', htfFilter: 'По H4 + D1', emaLen: 200, exitOnFlip: false, slAtr: 4.5, tpAtr: 0, trailActAtr: 8.0, trailAtr: 3.5, riskPct: 2.0, maxLev: 2.5, winMult: 1.0 },
    },
    step_v3_h1: {
      scriptName: 'Step Pullback v3 (Adaptive PRO)',
      cat: 'linear', sym: 'BTCUSDT', tf: '60', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'PRO H1 Универсал: H1 ATR ×3.5 · SL 125% · Пир.2× (Риск 4% ≤5x)' },
    },
    step_v3_h1_safe: {
      scriptName: 'Step Pullback v3 (Adaptive PRO)',
      cat: 'linear', sym: 'BTCUSDT', tf: '60', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'PRO H1 Сейф: H1 ATR ×3.5 · SL 125% · Пир.+50% (Риск 3% ≤4.5x)' },
    },
    step_v3_h4: {
      scriptName: 'Step Pullback v3 (Adaptive PRO)',
      cat: 'linear', sym: 'BTCUSDT', tf: '240', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'PRO H4 Снайпер (D1+EMA200): D1 ATR ×1.4 · SL 100% · Пир.2× (Риск 4% ≤5x)' },
    },
    step_v2_bal: {
      scriptName: 'Step Pullback v2 (PRO)',
      cat: 'linear', sym: 'BTCUSDT', tf: '15', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'Баланс PRO (M15): Пир.+50%@3R + АнтиМарт ×1.5 (Риск 4% ≤5x)', stepPts: 4200, tpOverPct: 15.0, slStepPct: 30, ddTrigPct: 65, startDir: 'Short', riskPct: 4.0, maxLev: 3.5, winMult: 1.5, winMaxSteps: 2, lossMult: 1.0, pyrR: 3.0, pyrPct: 50, pyrMaxLev: 5.0, pyrSlMode: 'В БУ 1-й ноги', tp1R: 0, tp1Pct: 0, tp1MoveBe: false, skipAfterSl: 2, rearmOnVirtSl: false },
    },
    step_v2_turbo: {
      scriptName: 'Step Pullback v2 (PRO)',
      cat: 'linear', sym: 'BTCUSDT', tf: '15', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'Турбо (M15): Пир.+50%@3R + АнтиМарт ×1.5 (Риск 5% ≤5x)', stepPts: 4200, tpOverPct: 15.0, slStepPct: 30, ddTrigPct: 65, startDir: 'Short', riskPct: 5.0, maxLev: 4.0, winMult: 1.5, winMaxSteps: 2, lossMult: 1.0, pyrR: 3.0, pyrPct: 50, pyrMaxLev: 5.0, pyrSlMode: 'В БУ 1-й ноги', tp1R: 0, tp1Pct: 0, tp1MoveBe: false, skipAfterSl: 2, rearmOnVirtSl: false },
    },
    step_v2_safe: {
      scriptName: 'Step Pullback v2 (PRO)',
      cat: 'linear', sym: 'BTCUSDT', tf: '15', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'Сейф (M15): Пир.+50%@3R (Риск 3.5% ≤3.5x)', stepPts: 4200, tpOverPct: 15.0, slStepPct: 30, ddTrigPct: 65, startDir: 'Short', riskPct: 3.5, maxLev: 2.5, winMult: 1.0, winMaxSteps: 2, lossMult: 1.0, pyrR: 3.0, pyrPct: 50, pyrMaxLev: 3.5, pyrSlMode: 'В БУ 1-й ноги', tp1R: 0, tp1Pct: 0, tp1MoveBe: false, skipAfterSl: 2, rearmOnVirtSl: false },
    },
    step_v2_top2: {
      scriptName: 'Step Pullback v2 (PRO)',
      cat: 'linear', sym: 'BTCUSDT', tf: '15', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'Топ-2 PRO (M15 OOS): 1800 / SL 80% + Пир.+50%@3R + Анти ×1.5', stepPts: 1800, tpOverPct: 10.0, slStepPct: 80, ddTrigPct: 20, startDir: 'Long', riskPct: 5.0, maxLev: 4.0, winMult: 1.5, winMaxSteps: 2, lossMult: 1.0, pyrR: 3.0, pyrPct: 50, pyrMaxLev: 5.0, pyrSlMode: 'В БУ 1-й ноги', tp1R: 0, tp1Pct: 0, tp1MoveBe: false, skipAfterSl: 2, rearmOnVirtSl: false },
    },
    step_v1_opt: {
      scriptName: 'Step Pullback v1 (Лимитка + Динам. TP)',
      cat: 'linear', sym: 'BTCUSDT', tf: '15', period: '180', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'Топ-1 (M15): 4200 / 15% / SL 30% (Пр.2, Риск 5% ≤3x)', stepPts: 4200, tpOverPct: 15.0, slStepPct: 30, ddTrigPct: 65, startDir: 'Short', riskPct: 5.0, maxLev: 3.0, skipAfterSl: 2, rearmOnVirtSl: false, showLevels: true },
    },
    step_v1_1800: {
      scriptName: 'Step Pullback v1 (Лимитка + Динам. TP)',
      cat: 'linear', sym: 'BTCUSDT', tf: '15', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'Топ-2 (M15 OOS): 1800 / 10% / SL 80% (Пр.2, Риск 5% ≤3x)', stepPts: 1800, tpOverPct: 10.0, slStepPct: 80, ddTrigPct: 20, startDir: 'Long', riskPct: 5.0, maxLev: 3.0, skipAfterSl: 2, rearmOnVirtSl: false, showLevels: true },
    },
    step_v1: {
      scriptName: 'Step Pullback v1 (Лимитка + Динам. TP)',
      cat: 'linear', sym: 'BTCUSDT', tf: '60', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: { preset: 'Топ-3 (H1 1x): 3500 / 10% / SL 50% (Без плеча)', stepPts: 3500, tpOverPct: 10.0, slStepPct: 50, ddTrigPct: 1, startDir: 'Long', riskPct: 0, maxLev: 1.0, skipAfterSl: 0, rearmOnVirtSl: false, showLevels: true },
    },
    m1_v5: {
      scriptName: 'M1 V5: Гибрид (V1+V2+V3)',
      cat: 'linear', sym: 'BTCUSDT', tf: '1', period: '150', cap: '10000', comm: '0.055', slip: '0',
      inputs: {
        comboMode: 'Тройной (V1+V2+V3)', htfMaLen: 1440, useTrail: true,
        v2RevPct: 1.5, v2MinImpL: 1.0, v2FastMaLen: 50, v2SlRetrace: 0.75, v2TpMult: 1.25, maxLegs: 2,
        v3Win: 240, v3Stretch: 1.3, v3RsiMin: 62,
        v1MaLen: 200, v1MaxProg: 0.65,
      },
    },
    m1_v2: {
      scriptName: 'M1 V2: Откат к 0.5 (AB=CD)',
      cat: 'linear', sym: 'BTCUSDT', tf: '1', period: '150', cap: '10000', comm: '0.055', slip: '0',
      inputs: {
        revPct: 1.5, zzCount: 10, minImpL: 1.0, tolFrac: 0.1, failFrac: 0.85,
        fastMaLen: 50, htfMaLen: 2880, maxLegs: 2, slRetrace: 0.75, tpMult: 1.25, useTrail: false,
      },
    },
    m1_v3: {
      scriptName: 'M1 V3: Возврат к 0.5 (Перелёт)',
      cat: 'linear', sym: 'BTCUSDT', tf: '1', period: '150', cap: '10000', comm: '0.055', slip: '0',
      inputs: {
        boxWin: 240, stretchMult: 1.2, maxExtAge: 45, revPct: 1.0,
        fastMaLen: 34, htfMaLen: 1440, rsiLen: 14, rsiMin: 62, tpToMid: 0.9, slBuf: 0.3, cooldown: 30,
      },
    },
    m1_v1: {
      scriptName: 'M1 V1: Запас хода + MA',
      cat: 'linear', sym: 'BTCUSDT', tf: '1', period: '150', cap: '10000', comm: '0.055', slip: '0',
      inputs: {
        maType: 'EMA', maLen: 200, entryMode: 'Ретест MA', confirmBars: 2, retMinAway: 3, retMaxMin: 60,
        revPct: 1.0, zzCount: 10, maxProg: 0.65, tpMult: 1.1, slMult: 0.9, revOnOpp: false,
      },
    },
    m1_v4: {
      scriptName: 'M1 V4: Пробой 0.5 (Слом импульса)',
      cat: 'linear', sym: 'BTCUSDT', tf: '1', period: '150', cap: '10000', comm: '0.055', slip: '0',
      inputs: {
        revPct: 1.0, minImpL: 1.0, confirmBars: 10, useFastMa: true, fastMaLen: 34, htfMaLen: 2880, slMult: 1.0, tpMult: 0.9,
      },
    },
    p1: {
      scriptName: 'MA Cross + Retest Strategy',
      cat: 'linear', sym: 'BTCUSDT', tf: '5', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: {
        maType: 'SMA', len: 200, maSrc: 'close',
        confirmBars: 3, onlyDirCandles: true, requireConsecutive: true,
        retestMinAway: 3, retestMaxMin: 30, retestSameSide: true,
        entryMode: 'Ретест MA', slPct: 2.5, tpPct: 0.0, reverseOnOpp: true,
      },
    },
    p2: {
      scriptName: 'MA Cross + Retest Strategy',
      cat: 'linear', sym: 'BTCUSDT', tf: '5', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: {
        maType: 'EMA', len: 150, maSrc: 'hlc3',
        confirmBars: 3, onlyDirCandles: true, requireConsecutive: true,
        retestMinAway: 5, retestMaxMin: 30, retestSameSide: false,
        entryMode: 'Ретест MA', slPct: 2.5, tpPct: 5.0, reverseOnOpp: false,
      },
    },
    base: {
      scriptName: 'MA Cross + Retest Strategy',
      cat: 'linear', sym: 'BTCUSDT', tf: '5', period: '730', cap: '10000', comm: '0.055', slip: '0',
      inputs: {
        maType: 'WMA', len: 24, maSrc: 'close',
        confirmBars: 2, onlyDirCandles: true, requireConsecutive: false,
        retestMinAway: 3, retestMaxMin: 60, retestSameSide: false,
        entryMode: 'Оба сигнала', slPct: 1.5, tpPct: 3.0, reverseOnOpp: false,
      },
    },
  };

  function chartTheme() {
    const light = document.documentElement.classList.contains('light');
    return {
      bg: light ? '#ffffff' : '#0e1117',
      txt: light ? '#1b1f2a' : '#d1d4dc',
      grid: light ? '#e5e9f0' : '#1b212d',
    };
  }
  function applyTheme(theme) {
    const light = theme === 'light';
    document.documentElement.classList.toggle('light', light);
    document.body.classList.toggle('light', light);
    try {
      const s = JSON.parse(localStorage.getItem('pmt.state') || '{}');
      s.theme = light ? 'light' : 'dark';
      localStorage.setItem('pmt.state', JSON.stringify(s));
    } catch { /* ignore */ }
    if (tLast) tShowResult(tLast);
  }

  async function call(method, path, params, body, retried) {
    const opt = { method, headers: { 'X-CSRF-Token': csrf }, credentials: 'same-origin' };
    if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    const r = await fetch('/api/' + path + (params ? '?' + new URLSearchParams(params) : ''), opt);
    const j = await r.json().catch(() => ({}));
    if ((r.status === 401 || (r.status === 403 && j.error === 'csrf')) && !retried) {
      const me = await fetch('/api/auth/me', { credentials: 'same-origin' }).then((x) => x.json()).catch(() => ({}));
      if (me.user) { csrf = me.csrf; return call(method, path, params, body, true); }
    }
    if (r.status === 401) { location.href = '/'; throw new Error('Требуется авторизация'); }
    if (!r.ok) throw new Error(j.error || r.status);
    return j;
  }

  function renderMqlInput(q, cur, attr) {
    const lbl = esc(q.title || q.name);
    if (q.options && q.options.length) {
      return `<label>${lbl} <select ${attr} data-k="${q.kind}">${q.options.map((o) => `<option value="${esc(o)}"${String(o) === String(cur) ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`;
    }
    if (q.kind === 'bool') return `<label>${lbl} <input type="checkbox" ${attr} data-k="bool" ${cur ? 'checked' : ''}></label>`;
    if (q.kind === 'color') {
      const hex = /^#[0-9a-f]{6}$/i.test(String(cur || '')) ? String(cur) : '#2962FF';
      return `<label>${lbl} <input type="color" ${attr} data-k="color" value="${esc(hex)}"></label>`;
    }
    const rng = (q.min !== undefined && q.min !== null ? ` min="${q.min}"` : '') + (q.max !== undefined && q.max !== null ? ` max="${q.max}"` : '');
    const stp = q.step !== undefined && q.step !== null ? q.step : (q.kind === 'int' ? 1 : 'any');
    return `<label>${lbl} <input type="${q.kind === 'string' ? 'text' : 'number'}" step="${stp}"${rng} ${attr} data-k="${q.kind}" value="${esc(cur ?? '')}"></label>`;
  }

  function readInputVal(el) {
    const k = el.dataset.k;
    if (k === 'bool') return el.checked;
    if (k === 'string' || k === 'color') return el.value;
    return k === 'int' ? parseInt(el.value, 10) : parseFloat(el.value);
  }

  function collectInputs() {
    const inputs = {};
    document.querySelectorAll('#tInputs [data-ti]').forEach((i) => { inputs[i.dataset.ti] = readInputVal(i); });
    return inputs;
  }

  function applyInputValues(vals) {
    if (!vals || typeof vals !== 'object') return;
    for (const [k, v] of Object.entries(vals)) {
      const el = document.querySelector(`#tInputs [data-ti="${k}"]`);
      if (!el) continue;
      if (el.dataset.k === 'bool') el.checked = !!v;
      else el.value = String(v);
    }
  }

  function buildMonthlyReturnsHtml(eq) {
    if (!Array.isArray(eq) || eq.length < 2) return '';
    const byYm = new Map();
    for (const [ts, val] of eq) {
      const d = new Date(ts * 1000), ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
      if (!byYm.has(ym)) byYm.set(ym, { first: val, last: val });
      else byYm.get(ym).last = val;
    }
    const years = {};
    let prevEnd = eq[0][1];
    for (const [ym, rng] of [...byYm.entries()].sort()) {
      const [y, mo] = ym.split('-'), base = prevEnd || rng.first || 1;
      const pct = ((rng.last - base) / base) * 100;
      (years[y] = years[y] || {})[+mo] = pct;
      years[y].end = rng.last;
      if (years[y].start === undefined) years[y].start = base;
      prevEnd = rng.last;
    }
    const MON = ['Янв', 'Фев', 'Мар', 'Апр', 'Май', 'Июн', 'Июл', 'Авг', 'Сен', 'Окт', 'Ноя', 'Дек'];
    let h = '<div class="ot-sec" style="margin-top:14px;font-weight:700">Доходность по месяцам (%)</div><table class="mret-tbl"><thead><tr><th>Год</th>'
      + MON.map((m) => `<th>${m}</th>`).join('') + '<th>Год %</th></tr></thead><tbody>';
    for (const y of Object.keys(years).sort()) {
      const row = years[y];
      h += `<tr><td><b>${y}</b></td>`;
      for (let m = 1; m <= 12; m++) {
        const v = row[m];
        h += v === undefined ? '<td>—</td>' : `<td class="${v >= 0 ? 'mret-pos' : 'mret-neg'}">${v >= 0 ? '+' : ''}${v.toFixed(1)}%</td>`;
      }
      const yp = row.start ? ((row.end - row.start) / row.start) * 100 : 0;
      h += `<td class="${yp >= 0 ? 'mret-pos' : 'mret-neg'}"><b>${yp >= 0 ? '+' : ''}${yp.toFixed(1)}%</b></td></tr>`;
    }
    return h + '</tbody></table>';
  }

  function renderTesterPerf(r) {
    const m = r.metrics, l = m.long || m, s = m.short || m;
    const fSigned = (v, d = 2, suf = '') => `<span class="${v >= 0 ? 'up' : 'dn'}">${nf(v, d)}${suf}</span>`;
    const rows = [
      ['Чистая прибыль', fSigned(m.netProfit), fSigned(l.netProfit), fSigned(s.netProfit)],
      ['Валовая прибыль', nf(m.grossProfit), nf(l.grossProfit), nf(s.grossProfit)],
      ['Валовый убыток', nf(m.grossLoss), nf(l.grossLoss), nf(s.grossLoss)],
      ['Сделок', m.trades, l.trades, s.trades],
      ['Прибыль / Убыток', `${m.wins} / ${m.losses}`, `${l.wins} / ${l.losses}`, `${s.wins} / ${s.losses}`],
      ['Win Rate', nf(m.winRate, 1) + '%', nf(l.winRate, 1) + '%', nf(s.winRate, 1) + '%'],
      ['Profit Factor', m.profitFactor === null ? '∞' : nf(m.profitFactor, 3), l.profitFactor === null ? '∞' : nf(l.profitFactor, 3), s.profitFactor === null ? '∞' : nf(s.profitFactor, 3)],
      ['Средняя сделка (EV)', nf(m.avgTrade), nf(l.avgTrade), nf(s.avgTrade)],
      ['Средняя прибыль', nf(m.avgWin), nf(l.avgWin), nf(s.avgWin)],
      ['Средний убыток', nf(m.avgLoss), nf(l.avgLoss), nf(s.avgLoss)],
      ['Risk / Reward', m.riskReward === null ? '—' : nf(m.riskReward), l.riskReward === null ? '—' : nf(l.riskReward), s.riskReward === null ? '—' : nf(s.riskReward)],
      ['Макс. победа', nf(m.largestWin), nf(l.largestWin), nf(s.largestWin)],
      ['Макс. убыток', nf(m.largestLoss), nf(l.largestLoss), nf(s.largestLoss)],
      ['Макс. серия побед / пор.', `${m.maxConsecWins} / ${m.maxConsecLosses}`, `${l.maxConsecWins} / ${l.maxConsecLosses}`, `${s.maxConsecWins} / ${s.maxConsecLosses}`],
      ['Сред. баров в сделке', nf(m.avgBarsInTrade, 1), nf(l.avgBarsInTrade, 1), nf(s.avgBarsInTrade, 1)],
    ];
    $('#tPerfTable').innerHTML = `<table class="perf-tbl"><thead><tr><th>Показатель</th><th>Все</th><th>Long</th><th>Short</th></tr></thead><tbody>`
      + rows.map(([k, a, b, c]) => `<tr><td>${k}</td><td>${a}</td><td>${b}</td><td>${c}</td></tr>`).join('')
      + `<tr><td>Sharpe / Sortino</td><td colspan="3">${m.sharpe === null ? '—' : nf(m.sharpe, 2)} / ${m.sortino === null ? '—' : nf(m.sortino, 2)}</td></tr>`
      + `<tr><td>CAGR / Recovery</td><td colspan="3">${m.cagr === null ? '—' : nf(m.cagr, 1) + '%'} / ${m.recoveryFactor === null ? '—' : nf(m.recoveryFactor, 2)}</td></tr>`
      + `<tr><td>Макс. просадка / Run-up</td><td colspan="3"><span class="dn">${nf(m.maxDrawdownPct)}%</span> (${nf(m.maxDrawdown)}) / <span class="up">${nf(m.maxRunUpPct)}%</span> (${nf(m.maxRunUp)})</td></tr>`
      + `<tr><td>Экспозиция / Комиссии / Buy&amp;Hold</td><td colspan="3">${nf(m.exposurePct, 1)}% · ${nf(m.commissionPaid)} · ${nf(m.buyHoldPct)}%</td></tr>`
      + '</tbody></table>' + buildMonthlyReturnsHtml(r.equity);
  }

  function tMoreTrades() {
    const r = tLast; if (!r) return;
    const rows = r.trades.slice().reverse().slice(tShown, tShown + 100);
    if (!tShown) $('#tTrades').innerHTML = '<table><thead><tr><th>#</th><th>Напр.</th><th>Вход</th><th>Цена</th><th>Выход</th><th>Цена</th><th>Объём</th><th>P&amp;L</th><th>MFE</th><th>MAE</th><th>Причина</th></tr></thead><tbody></tbody></table><button id="tMore" class="hidden" style="margin-top:8px">Показать ещё</button>';
    const body = $('#tTrades tbody');
    body.insertAdjacentHTML('beforeend', rows.map((x, i) => `<tr><td>${r.trades.length - tShown - i}</td><td class="${x.dir > 0 ? 'up' : 'dn'}">${x.dir > 0 ? 'Long' : 'Short'}</td><td>${fdt(x.entryTime)}</td><td>${nf(x.entryPrice)}</td><td>${fdt(x.exitTime)}</td><td>${nf(x.exitPrice)}</td><td>${nf(x.qty, 4)}</td><td class="${x.net >= 0 ? 'up' : 'dn'}">${nf(x.net)}</td><td class="up">${x.mfe !== undefined ? nf(x.mfe) : '—'}</td><td class="dn">${x.mae !== undefined ? nf(x.mae) : '—'}</td><td>${esc(x.exitComment || '')}</td></tr>`).join(''));
    tShown += rows.length; const more = $('#tMore'); more.classList.toggle('hidden', tShown >= r.trades.length); more.onclick = tMoreTrades;
  }

  function tShowResult(r) {
    tLast = r; const m = r.metrics, cls = (v) => (v >= 0 ? 'up' : 'dn');
    $('#tMetrics').innerHTML = [
      ['Чистая прибыль', `<span class="${cls(m.netProfit)}">${nf(m.netProfit)} (${nf(m.netProfitPct)}%)</span>`], ['Итоговый капитал', nf(m.finalEquity)],
      ['Сделок (L/S)', `${m.trades} (${(m.long && m.long.trades) || 0}/${(m.short && m.short.trades) || 0})`], ['Win rate', nf(m.winRate, 1) + '%'],
      ['Profit factor', m.profitFactor === null ? '∞' : nf(m.profitFactor, 3)], ['Макс. просадка', `<span class="dn">${nf(m.maxDrawdownPct)}%</span> (${nf(m.maxDrawdown)})`],
      ['Макс. Run-up', `<span class="up">${nf(m.maxRunUpPct ?? 0)}%</span> (${nf(m.maxRunUp ?? 0)})`], ['Sharpe / Sortino', `${m.sharpe === null || m.sharpe === undefined ? '—' : nf(m.sharpe, 2)} / ${m.sortino === null || m.sortino === undefined ? '—' : nf(m.sortino, 2)}`],
      ['Средняя прибыль', nf(m.avgWin)], ['Средний убыток', nf(m.avgLoss)], ['Risk/Reward', m.riskReward === null ? '—' : nf(m.riskReward)],
      ['Комиссии', nf(m.commissionPaid)], ['Экспозиция / Баров', `${nf(m.exposurePct ?? 0, 1)}% · ${nf(m.avgBarsInTrade, 1)}`],
      ['CAGR', m.cagr === null || m.cagr === undefined ? '—' : nf(m.cagr, 1) + '%'], ['Buy & Hold', `${nf(m.buyHoldPct)}%`],
    ].map(([k, v]) => `<div class="mc"><span>${k}</span><b>${v}</b></div>`).join('');
    if (tChart) { tChart.remove(); tChart = null; }
    const t = chartTheme(), LC = LightweightCharts, cap = m.initialCapital || 1;
    tChart = LC.createChart($('#tChart'), { autoSize: true, layout: { background: { color: t.bg }, textColor: t.txt }, grid: { vertLines: { color: t.grid }, horzLines: { color: t.grid } }, timeScale: { timeVisible: true }, rightPriceScale: { borderColor: t.grid } });
    const eq = tChart.addSeries(LC.AreaSeries, { lineColor: '#2962ff', topColor: 'rgba(41,98,255,0.28)', bottomColor: 'rgba(41,98,255,0)', priceLineVisible: false });
    eq.setData(r.equity.map(([time, value]) => ({ time, value: tPctMode ? ((value - cap) / cap) * 100 : value })));
    if (Array.isArray(r.buyHold) && r.buyHold.length) {
      const bh = tChart.addSeries(LC.LineSeries, { color: '#ff9800', lineWidth: 1, lineStyle: 2, priceLineVisible: false, lastValueVisible: false });
      bh.setData(r.buyHold.map(([time, value]) => ({ time, value: tPctMode ? ((value - cap) / cap) * 100 : value })));
    }
    let peak = -Infinity; const dd = tChart.addSeries(LC.HistogramSeries, { priceScaleId: 'dd', color: 'rgba(239,83,80,0.55)', priceLineVisible: false, lastValueVisible: false });
    dd.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    dd.setData(r.equity.map(([time, value]) => { peak = Math.max(peak, value); return { time, value: -((peak - value) / peak) * 100 }; }));
    tChart.timeScale().fitContent();
    renderTesterPerf(r);
    const inP = (r.params && r.params.inputs) ? Object.entries(r.params.inputs).map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('') : '';
    $('#tProps').innerHTML = `<div class="mgrid">${[
      ['Символ', esc(r.symbol || '—')], ['Таймфрейм', esc(r.tf || '—')],
      ['Период', `${fdt(r.from).slice(0, 10)} → ${fdt(r.to).slice(0, 10)}`], ['Баров', m.bars ?? r.bars ?? '—'],
      ['Начальный капитал', nf(cap)], ['Открытых сделок', m.openTrades ?? 0],
    ].map(([k, v]) => `<div class="mc"><span>${k}</span><b>${v}</b></div>`).join('')}</div>`
      + (inP ? `<div class="sub" style="margin-top:12px;font-weight:700">Параметры запуска</div><div class="mgrid" style="margin-top:6px">${inP}</div>` : '');
    tShown = 0; $('#tTrades').innerHTML = ''; tMoreTrades();
    if (r.params && r.params.inputs) applyInputValues(r.params.inputs);
  }

  function exportTesterCsv() {
    if (!tLast || !tLast.trades || !tLast.trades.length) { tMsg('Нет сделок для экспорта', true); return; }
    const escCsv = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const head = ['#', 'Dir', 'EntryTime', 'EntryPrice', 'ExitTime', 'ExitPrice', 'Qty', 'Net', 'MFE', 'MAE', 'Comment'];
    const lines = [head.join(',')];
    tLast.trades.forEach((x, idx) => {
      lines.push([idx + 1, x.dir > 0 ? 'Long' : 'Short', fdt(x.entryTime), x.entryPrice, fdt(x.exitTime), x.exitPrice, x.qty, x.net, x.mfe ?? '', x.mae ?? '', escCsv(x.exitComment || '')].join(','));
    });
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = `trades_${tLast.symbol || 'test'}_${tLast.testId || ''}.csv`;
    a.click(); URL.revokeObjectURL(a.href);
  }

  async function tDescribe() {
    if (!$('#tScript').value) return;
    $('#tInputs').innerHTML = '<span style="color:var(--mut)">Разбор…</span>';
    const d = await call('POST', `mql/scripts/${$('#tScript').value}/describe`);
    if (!d.ok) { $('#tInputs').innerHTML = `<div class="dn">Ошибка: ${esc(d.error)}${d.line ? ` (строка ${d.line})` : ''}</div>`; return; }
    if (!d.info.isStrategy) { $('#tInputs').innerHTML = '<div class="dn">Это индикатор: в скрипте нет strategy(...). Выберите стратегию.</div>'; return; }
    curInputsMeta = d.info.inputs || [];
    let html = '', curGrp = '';
    curInputsMeta.forEach((q) => {
      const grp = q.group || '';
      if (grp && grp !== curGrp) { curGrp = grp; html += `<div style="font-size:10px;text-transform:uppercase;color:var(--acc);font-weight:700;margin-top:4px">${esc(grp)}</div>`; }
      html += renderMqlInput(q, q.default, `data-ti="${esc(q.name)}"`);
    });
    $('#tInputs').innerHTML = html || '<span style="color:var(--mut)">Параметров нет</span>';
    const numInputs = curInputsMeta.filter((q) => q.kind === 'int' || q.kind === 'double' || q.kind === 'float');
    const optsHtml = numInputs.map((q) => `<option value="${esc(q.name)}">${esc(q.title || q.name)}</option>`).join('');
    $('#tOptP1').innerHTML = optsHtml || '<option value="">нет числовых</option>';
    $('#tOptP2').innerHTML = '<option value="">— нет —</option>' + optsHtml;
    if (numInputs[0]) { const v = +numInputs[0].default || 10; $('#tOptMin1').value = Math.max(1, Math.round(v * 0.5)); $('#tOptMax1').value = Math.round(v * 2); $('#tOptStep1').value = numInputs[0].kind === 'int' ? Math.max(1, Math.round(v * 0.25)) : +(v * 0.25).toFixed(2); }
  }

  async function tFillScripts() {
    const j = await call('GET', 'mql/scripts'), el = $('#tScript'), keep = el.value;
    const list = j.scripts.filter((x) => x.lang === 'pine');
    el.innerHTML = list.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('') || '<option value="">нет Pine-скриптов</option>';
    if (keep && list.some((x) => String(x.id) === String(keep))) el.value = keep;
    else {
      const def = list.find((x) => x.name.includes('M1 V5:')) || list.find((x) => x.name.includes('MA Cross + Retest Strategy'));
      if (def) el.value = String(def.id);
    }
    if (el.value) await tDescribe();
  }

  async function tHistory() {
    const j = await call('GET', 'tester/history');
    $('#tHist').innerHTML = j.tests.map((x) => {
      const np = x.net_pct !== null && x.net_pct !== undefined ? `${+x.net_pct >= 0 ? '+' : ''}${nf(+x.net_pct, 1)}%` : `${nf(+x.net, 0)}`;
      const pf = x.profit_factor !== null && x.profit_factor !== undefined ? `PF ${nf(+x.profit_factor, 2)}` : '';
      return `<div class="mrow" data-tid="${x.id}"><span>${esc(x.strategy)}<br><small>${esc(x.symbol)} M${esc(x.tf)} · ${x.trades} сд. · ${pf}</small></span><span class="${+x.net >= 0 ? 'up' : 'dn'}">${np}<button data-tdel="${x.id}" title="Удалить">✕</button></span></div>`;
    }).join('') || '<div style="color:var(--mut)">Пока пусто</div>';
    return j.tests;
  }

  async function runTest() {
    const id = +$('#tScript').value; if (!id) { tMsg('Выберите стратегию', true); return; }
    const inputs = collectInputs();
    const pVal = $('#tPeriod').value, to = Math.floor(Date.now() / 1000);
    const body = { id, category: $('#tCat').value, symbol: $('#tSym').value.trim().toUpperCase(), tf: $('#tTf').value, to, inputs };
    if (pVal === 'all') { body.period = 'all'; body.from = 0; } else body.from = to - (+pVal) * 86400;
    const num = (sel, key) => { const v = $(sel).value.trim(); if (v !== '') body[key] = parseFloat(v); };
    num('#tCap', 'initial_capital'); num('#tComm', 'commission_value'); num('#tSlip', 'slippage_ticks');
    if ($('#tComm').value.trim() !== '') body.commission_type = 'percent';
    $('#tRun').disabled = true; tMsg('Считаю бэктест (до 220к баров)…');
    try {
      const r = await call('POST', 'tester/run', null, body);
      if (!r.ok) { tMsg(r.error + (r.line ? ` (строка ${r.line})` : ''), true); }
      else {
        r.symbol = body.symbol; r.tf = body.tf; r.params = { inputs };
        tShowResult(r);
        tMsg(`#${r.testId} · ${r.bars} баров · ${(r.ms / 1000).toFixed(1)} с`);
        await tHistory();
      }
    } catch (e) { tMsg(e.message, true); }
    $('#tRun').disabled = false;
  }

  async function applyPreset(key, runNow) {
    const p = PRESETS[key]; if (!p) return;
    document.querySelectorAll('#tPresets .preset-btn').forEach((b) => b.classList.toggle('on', b.dataset.preset === key));
    const opts = [...$('#tScript').options];
    const targetName = p.scriptName || 'MA Cross + Retest Strategy';
    const scOpt = opts.find((o) => o.textContent === targetName) || opts.find((o) => o.textContent.includes(targetName));
    if (!scOpt) { tMsg(`Стратегия «${targetName}» не найдена в библиотеке`, true); return; }
    if ($('#tScript').value !== scOpt.value) { $('#tScript').value = scOpt.value; await tDescribe(); }
    $('#tCat').value = p.cat;
    $('#tSym').value = p.sym;
    $('#tTf').value = p.tf;
    $('#tPeriod').value = p.period;
    $('#tCap').value = p.cap;
    $('#tComm').value = p.comm;
    $('#tSlip').value = p.slip;
    applyInputValues(p.inputs);
    if (runNow) await runTest();
  }

  async function boot() {
    const TFL = [['1', 'M1'], ['3', 'M3'], ['5', 'M5'], ['15', 'M15'], ['30', 'M30'], ['60', 'H1'], ['120', 'H2'], ['240', 'H4'], ['D', 'D1']];
    $('#tTf').innerHTML = TFL.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
    $('#tTheme').value = document.documentElement.classList.contains('light') ? 'light' : 'dark';
    $('#tTheme').onchange = (e) => applyTheme(e.target.value);

    const me = await fetch('/api/auth/me', { credentials: 'same-origin' }).then((r) => r.json()).catch(() => ({}));
    if (!me.user) { location.href = '/'; return; }
    csrf = me.csrf;
    $('#tUser').textContent = me.user.email;

    const qp = new URLSearchParams(location.search);
    if (qp.get('category')) $('#tCat').value = qp.get('category');
    if (qp.get('symbol')) $('#tSym').value = qp.get('symbol').toUpperCase();
    if (qp.get('tf') && [...$('#tTf').options].some((o) => o.value === qp.get('tf'))) $('#tTf').value = qp.get('tf');

    $('#testTabs').onclick = (e) => {
      const b = e.target.closest('[data-tt]'); if (!b) return;
      tTab = b.dataset.tt;
      $('#testTabs').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
      $('#tPanOver').classList.toggle('hidden', tTab !== 'over');
      $('#tPanPerf').classList.toggle('hidden', tTab !== 'perf');
      $('#tPanTrades').classList.toggle('hidden', tTab !== 'trades');
      $('#tPanProps').classList.toggle('hidden', tTab !== 'props');
      $('#tPanOpt').classList.toggle('hidden', tTab !== 'opt');
      if (tTab === 'over' && tChart) tChart.timeScale().fitContent();
    };
    $('#tPctMode').onclick = () => { tPctMode = !tPctMode; $('#tPctMode').classList.toggle('on', tPctMode); if (tLast) tShowResult(tLast); };
    $('#tCsvBtn').onclick = exportTesterCsv;
    $('#tScript').onchange = () => tDescribe().catch((e) => tMsg(e.message, true));
    $('#tRun').onclick = runTest;
    $('#tPresets').onclick = (e) => {
      const b = e.target.closest('[data-preset]');
      if (b) applyPreset(b.dataset.preset, true).catch((err) => tMsg(err.message, true));
    };
    $('#tHist').onclick = async (e) => {
      const del = e.target.dataset.tdel; if (del) { await call('DELETE', 'tester/' + del); tHistory(); return; }
      const row = e.target.closest('.mrow'); if (!row) return;
      try {
        const r = await call('GET', 'tester/' + row.dataset.tid);
        tShowResult(r);
        tMsg(`#${r.testId} · ${r.symbol} M${r.tf} · ${fdt(r.from).slice(0, 10)} → ${fdt(r.to).slice(0, 10)}`);
      } catch (x) { tMsg(x.message, true); }
    };
    $('#tOptRun').onclick = async () => {
      const id = +$('#tScript').value, p1 = $('#tOptP1').value, p2 = $('#tOptP2').value;
      if (!id || !p1) { tMsg('Выберите стратегию и параметр оптимизации', true); return; }
      const grid = [{ name: p1, min: parseFloat($('#tOptMin1').value), max: parseFloat($('#tOptMax1').value), step: parseFloat($('#tOptStep1').value) }];
      if (p2 && p2 !== p1) grid.push({ name: p2, min: parseFloat($('#tOptMin2').value), max: parseFloat($('#tOptMax2').value), step: parseFloat($('#tOptStep2').value) });
      const inputs = collectInputs();
      const pVal = $('#tPeriod').value, to = Math.floor(Date.now() / 1000);
      const body = { id, category: $('#tCat').value, symbol: $('#tSym').value.trim().toUpperCase(), tf: $('#tTf').value, to, inputs, grid, metric: $('#tOptMetric').value };
      if (pVal === 'all') { body.period = 'all'; body.from = 0; } else body.from = to - (+pVal) * 86400;
      const num = (sel, key) => { const v = $(sel).value.trim(); if (v !== '') body[key] = parseFloat(v); };
      num('#tCap', 'initial_capital'); num('#tComm', 'commission_value'); num('#tSlip', 'slippage_ticks'); if ($('#tComm').value.trim() !== '') body.commission_type = 'percent';
      $('#tOptRun').disabled = true; $('#tOptOut').innerHTML = '<div style="padding:12px;color:var(--mut)">Оптимизация сетки параметров…</div>';
      try {
        const res = await call('POST', 'tester/optimize', null, body);
        if (!res.ok) { tMsg(res.error || 'Ошибка оптимизации', true); }
        else {
          optRows = res.results || [];
          tMsg(`Проверено комбинаций: ${res.tested} · ${res.bars} баров · ${(res.ms / 1000).toFixed(1)} с`);
          $('#tOptOut').innerHTML = optRows.length ? `<table class="opt-tbl"><thead><tr><th>Параметры</th><th>Net Profit</th><th>Profit %</th><th>Сделок</th><th>Win Rate</th><th>PF</th><th>Sharpe</th><th>Макс. DD</th></tr></thead><tbody>${
            optRows.map((row, idx) => `<tr data-oidx="${idx}"><td><b>${esc(Object.entries(row.params).map(([k, v]) => `${k}=${v}`).join(', '))}</b></td><td class="${row.netProfit >= 0 ? 'up' : 'dn'}">${nf(row.netProfit)}</td><td class="${row.netProfitPct >= 0 ? 'up' : 'dn'}">${nf(row.netProfitPct)}%</td><td>${row.trades}</td><td>${nf(row.winRate, 1)}%</td><td>${row.profitFactor === null ? '∞' : nf(row.profitFactor, 2)}</td><td>${row.sharpe === null ? '—' : nf(row.sharpe, 2)}</td><td class="dn">${nf(row.maxDrawdownPct)}%</td></tr>`).join('')
          }</tbody></table>` : '<div style="padding:12px;color:var(--mut)">Нет успешных прогонов</div>';
        }
      } catch (e) { tMsg(e.message, true); $('#tOptOut').innerHTML = `<div class="dn" style="padding:12px">${esc(e.message)}</div>`; }
      $('#tOptRun').disabled = false;
    };
    $('#tOptOut').onclick = (e) => {
      const tr = e.target.closest('tr[data-oidx]'); if (!tr) return;
      const row = optRows[+tr.dataset.oidx]; if (!row) return;
      applyInputValues(row.params);
      $('#testTabs [data-tt="over"]').click();
      runTest();
    };

    try {
      await tFillScripts();
      const hist = await tHistory();
      if (hist && hist.length) {
        const latest = await call('GET', 'tester/' + hist[0].id);
        tShowResult(latest);
        tMsg(`#${latest.testId} · ${latest.strategy} · ${latest.symbol} M${latest.tf} · ${fdt(latest.from).slice(0, 10)} → ${fdt(latest.to).slice(0, 10)}`);
      }
    } catch (e) { tMsg(e.message, true); }
  }
  boot();
})();

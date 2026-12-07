<?php
declare(strict_types=1);

namespace PMT\Core;

use InvalidArgumentException;
use PMT\Bybit\Market;
use PMT\Mql\Scripts;

/**
 * Continuous 24/7 paper-trading bots: forward-tests Pine strategies from started_at with real Bybit candles
 * (warm-up bars before started_at compute indicators/D1 filters accurately without trading).
 */
final class PaperBots
{
    private const PERIOD_MIN = [
        '1' => 1, '3' => 3, '5' => 5, '15' => 15, '30' => 30,
        '60' => 60, '120' => 120, '240' => 240, '360' => 360, '720' => 720,
        'D' => 1440, 'W' => 10080, 'M' => 43200,
    ];

    public static function list(int $uid): array
    {
        $st = Db::pdo()->prepare(
            'SELECT b.*, s.name AS script_name, s.current_version
             FROM paper_bots b
             LEFT JOIN custom_scripts s ON s.id = b.script_id AND s.user_id = b.user_id
             WHERE b.user_id = ?
             ORDER BY b.id ASC'
        );
        $st->execute([$uid]);
        $out = [];
        foreach ($st->fetchAll() as $r) {
            $out[] = self::formatRow($r);
        }
        return $out;
    }

    public static function get(int $uid, int $id): array
    {
        $st = Db::pdo()->prepare(
            'SELECT b.*, s.name AS script_name, s.current_version
             FROM paper_bots b
             LEFT JOIN custom_scripts s ON s.id = b.script_id AND s.user_id = b.user_id
             WHERE b.user_id = ? AND b.id = ?'
        );
        $st->execute([$uid, $id]);
        $r = $st->fetch();
        if (!$r) {
            throw new InvalidArgumentException('Бот не найден');
        }
        return self::formatRow($r);
    }

    public static function create(int $uid, array $b): array
    {
        $sid = (int) ($b['script_id'] ?? 0);
        $srow = Scripts::row($uid, $sid);
        if (($srow['lang'] ?? '') !== 'pine') {
            throw new InvalidArgumentException('Поддерживаются только Pine-стратегии (strategy(...))');
        }
        $cat = Market::checkCategory((string) ($b['category'] ?? 'linear'));
        $sym = Market::checkSymbol(strtoupper(trim((string) ($b['symbol'] ?? 'BTCUSDT'))));
        $tf = Market::checkTf((string) ($b['tf'] ?? '60'));
        $cap = isset($b['initial_capital']) && is_numeric($b['initial_capital'])
            ? max(10.0, min(1e7, (float) $b['initial_capital']))
            : 500.0;
        $comm = isset($b['commission_value']) && is_numeric($b['commission_value'])
            ? max(0.0, min(5.0, (float) $b['commission_value']))
            : 0.055;
        $inputs = is_array($b['inputs'] ?? null) ? $b['inputs'] : [];
        foreach ($inputs as $k => $v) {
            if (!is_string($k) || !preg_match('/^\w{1,64}$/', $k) || !is_scalar($v)) {
                throw new InvalidArgumentException('Некорректный параметр стратегии: ' . (string) $k);
            }
        }
        $source = Scripts::source($uid, $sid, 'pine', (int) $srow['current_version']);
        $desc = Scripts::exec(['mode' => 'describe', 'lang' => 'pine', 'source' => $source]);
        if (!($desc['ok'] ?? false)) {
            throw new InvalidArgumentException($desc['error'] ?? 'Ошибка разбора скрипта');
        }
        if (!($desc['info']['isStrategy'] ?? false)) {
            throw new InvalidArgumentException('Выбранный скрипт не является стратегией (нет strategy(...))');
        }

        $name = trim((string) ($b['name'] ?? ''));
        if ($name === '') {
            $name = (string) ($srow['name'] ?? 'Strategy Bot');
        }
        $name = mb_substr($name, 0, 120);
        $startedAt = isset($b['started_at']) && is_numeric($b['started_at']) && (int) $b['started_at'] > 0
            ? (int) $b['started_at']
            : time();

        $pdo = Db::pdo();
        $st = $pdo->prepare(
            'INSERT INTO paper_bots (user_id, name, script_id, category, symbol, tf, inputs_json, initial_capital, commission_value, status, started_at)
             VALUES (?,?,?,?,?,?,?,?,?,?,?)'
        );
        $st->execute([
            $uid, $name, $sid, $cat, $sym, $tf,
            json_encode((object) $inputs, JSON_UNESCAPED_UNICODE),
            round($cap, 2), round($comm, 5), 'running', $startedAt,
        ]);
        $id = (int) $pdo->lastInsertId();
        $row = self::rawRow($uid, $id);
        return self::evaluateRow($row);
    }

    public static function action(int $uid, int $id, string $act, array $b = []): array
    {
        $row = self::rawRow($uid, $id);
        $pdo = Db::pdo();
        if ($act === 'pause') {
            if ($row['status'] !== 'paused') {
                $pdo->prepare("UPDATE paper_bots SET status='paused', paused_at=? WHERE id=? AND user_id=?")
                    ->execute([time(), $id, $uid]);
            }
            return self::get($uid, $id);
        }
        if ($act === 'resume') {
            $pdo->prepare("UPDATE paper_bots SET status='running', paused_at=NULL WHERE id=? AND user_id=?")
                ->execute([$id, $uid]);
            return self::evaluateRow(self::rawRow($uid, $id));
        }
        if ($act === 'reset') {
            $cap = isset($b['initial_capital']) && is_numeric($b['initial_capital'])
                ? max(10.0, min(1e7, (float) $b['initial_capital']))
                : (float) $row['initial_capital'];
            $now = time();
            $pdo->prepare("UPDATE paper_bots SET initial_capital=?, status='running', started_at=?, paused_at=NULL, last_error=NULL WHERE id=? AND user_id=?")
                ->execute([round($cap, 2), $now, $id, $uid]);
            return self::evaluateRow(self::rawRow($uid, $id));
        }
        if ($act === 'refresh') {
            return self::evaluateRow($row);
        }
        throw new InvalidArgumentException('Неизвестное действие');
    }

    public static function delete(int $uid, int $id): void
    {
        $st = Db::pdo()->prepare('DELETE FROM paper_bots WHERE id=? AND user_id=?');
        $st->execute([$id, $uid]);
        if ($st->rowCount() === 0) {
            throw new InvalidArgumentException('Бот не найден');
        }
    }

    public static function refreshUser(int $uid, ?int $id = null): array
    {
        if ($id !== null) {
            self::evaluateRow(self::rawRow($uid, $id));
        } else {
            $st = Db::pdo()->prepare("SELECT * FROM paper_bots WHERE user_id=? AND status='running' ORDER BY id");
            $st->execute([$uid]);
            foreach ($st->fetchAll() as $r) {
                self::evaluateRow($r);
            }
        }
        return self::list($uid);
    }

    public static function refreshAllDue(int $maxAgeSec = 55): int
    {
        $cutoff = time() - max(10, $maxAgeSec);
        $st = Db::pdo()->prepare("SELECT * FROM paper_bots WHERE status='running' AND (last_run_at IS NULL OR last_run_at <= ?) ORDER BY id");
        $st->execute([$cutoff]);
        $rows = $st->fetchAll();
        $n = 0;
        foreach ($rows as $r) {
            self::evaluateRow($r);
            $n++;
        }
        return $n;
    }

    /** Seeds the 4 recommended top bots ($500 each, started right now) if not already created for this user. */
    public static function seedTopFour(int $uid): array
    {
        $specs = [
            [
                'script_id' => 27,
                'name' => 'NWE v2 PRO · BTC H1',
                'symbol' => 'BTCUSDT',
                'tf' => '60',
                'inputs' => ['preset' => 'Баланс PRO (H1): Пир.2× (+50%@2.5R/5R) + АнтиМарт ×1.5 (Риск 4% ≤5x)'],
            ],
            [
                'script_id' => 17,
                'name' => 'MA Cross v3 · ETH H1',
                'symbol' => 'ETHUSDT',
                'tf' => '60',
                'inputs' => ['preset' => 'v3 Баланс 2× Пир. (H1): Анти-Флэт 7д + Пир.+50%@2.5R/5R (Риск 3% ≤5x)'],
            ],
            [
                'script_id' => 35,
                'name' => 'Bot 7: Noise Band + ER · ETH H1',
                'symbol' => 'ETHUSDT',
                'tf' => '60',
                'inputs' => ['preset' => 'PRO Универсал (H1): ER>0.30 + NoiseBand 14д + Пир.2× + 7д (Риск 3%)'],
            ],
            [
                'script_id' => 32,
                'name' => 'Bot 4: Jesse VWMA · SOL H4',
                'symbol' => 'SOLUSDT',
                'tf' => '240',
                'inputs' => ['preset' => 'PRO Баланс (H4): VWMA 50 + D1 EMA50 + Пир.2× + 7д пауза (Риск 3% ≤3x)'],
            ],
        ];
        $existing = self::list($uid);
        $now = time();
        foreach ($specs as $sp) {
            $dup = false;
            foreach ($existing as $ex) {
                if ((int) $ex['script_id'] === $sp['script_id'] && $ex['symbol'] === $sp['symbol'] && $ex['tf'] === $sp['tf']) {
                    $dup = true;
                    break;
                }
            }
            if ($dup) {
                continue;
            }
            // Verify script belongs to user
            $st = Db::pdo()->prepare('SELECT id FROM custom_scripts WHERE user_id=? AND id=?');
            $st->execute([$uid, $sp['script_id']]);
            if (!$st->fetchColumn()) {
                continue;
            }
            self::create($uid, [
                'script_id' => $sp['script_id'],
                'name' => $sp['name'],
                'category' => 'linear',
                'symbol' => $sp['symbol'],
                'tf' => $sp['tf'],
                'initial_capital' => 500.0,
                'commission_value' => 0.055,
                'started_at' => $now,
                'inputs' => $sp['inputs'],
            ]);
        }
        return self::list($uid);
    }

    public static function evaluateRow(array $row): array
    {
        $pdo = Db::pdo();
        $id = (int) $row['id'];
        $uid = (int) $row['user_id'];
        $sid = (int) $row['script_id'];
        $cat = (string) $row['category'];
        $sym = (string) $row['symbol'];
        $tf = (string) $row['tf'];
        $startedAt = (int) $row['started_at'];
        $cap = (float) $row['initial_capital'];
        $comm = (float) $row['commission_value'];
        $inputs = json_decode((string) ($row['inputs_json'] ?? '{}'), true);
        if (!is_array($inputs)) {
            $inputs = [];
        }
        $endTs = ($row['status'] === 'paused' && !empty($row['paused_at'])) ? (int) $row['paused_at'] : time();
        $mainSec = self::PERIOD_MIN[$tf] * 60;

        try {
            $srow = Scripts::row($uid, $sid);
            $source = Scripts::source($uid, $sid, 'pine', (int) $srow['current_version']);
            $desc = Scripts::exec(['mode' => 'describe', 'lang' => 'pine', 'source' => $source]);
            if (!($desc['ok'] ?? false)) {
                throw new InvalidArgumentException($desc['error'] ?? 'describe failed');
            }

            // Refresh latest candles from Bybit cleanly (graceful fallback to DB cache on transient error)
            try {
                Market::candles($cat, $sym, $tf, null, 200);
            } catch (\Throwable) {
                // ignore transient upstream error
            }
            $candles = Market::candlesRange($cat, $sym, $tf, $startedAt - 600 * $mainSec, $endTs + $mainSec, 220000);
            if (count($candles) < 30) {
                throw new InvalidArgumentException('Недостаточно свечей для расчёта');
            }

            $extra = [];
            foreach ($desc['info']['securityTfs'] ?? [] as $stf) {
                $stf = (string) $stf;
                if ($stf === $tf || !isset(self::PERIOD_MIN[$stf])) {
                    continue;
                }
                try {
                    Market::candles($cat, $sym, $stf, null, 15);
                } catch (\Throwable) {
                    // ignore
                }
                $sec = self::PERIOD_MIN[$stf] * 60;
                $need = min(20000, (int) ceil(count($candles) * $mainSec / max(60, $sec)) + 160);
                $htf = Market::candlesRange($cat, $sym, $stf, $startedAt - 600 * $mainSec - $sec * 150, $endTs + $sec, max(400, $need));
                $extra[$stf] = $htf ?: $candles;
            }

            $info = $pdo->prepare('SELECT price_scale, tick_size FROM trading_symbols WHERE exchange_id=1 AND category=? AND symbol=?');
            $info->execute([$cat, $sym]);
            $si = $info->fetch() ?: ['price_scale' => 2, 'tick_size' => 0.01];

            $res = Scripts::exec([
                'mode' => 'run', 'lang' => 'pine', 'source' => $source, 'candles' => $candles,
                'inputs' => (object) $inputs, 'extra' => (object) $extra,
                'symbol' => $sym, 'periodMin' => self::PERIOD_MIN[$tf],
                'digits' => (int) $si['price_scale'], 'point' => (float) $si['tick_size'],
                'tester' => (object) [
                    'initial_capital' => $cap,
                    'commission_type' => 'percent',
                    'commission_value' => $comm,
                    'start_time' => $startedAt,
                ],
            ], 55);

            if (!($res['ok'] ?? false) || !isset($res['strategy'])) {
                throw new InvalidArgumentException($res['error'] ?? 'engine failed');
            }

            $snap = self::buildSnapshot($res, $candles, $startedAt, $endTs, $cap);
            $pdo->prepare('UPDATE paper_bots SET snapshot_json=?, last_run_at=?, last_error=NULL WHERE id=?')
                ->execute([json_encode($snap, JSON_UNESCAPED_UNICODE), time(), $id]);
        } catch (\Throwable $e) {
            $msg = mb_substr($e->getMessage(), 0, 480);
            $pdo->prepare('UPDATE paper_bots SET last_run_at=?, last_error=? WHERE id=?')
                ->execute([time(), $msg, $id]);
            error_log("[pmt-bots] bot #$id ($sym $tf): " . $msg);
        }

        return self::get($uid, $id);
    }

    private static function buildSnapshot(array $res, array $candles, int $startedAt, int $endTs, float $cap): array
    {
        $S = $res['strategy'];
        $m = $S['metrics'] ?? [];
        $times = $res['times'] ?? [];
        $n = count($times);
        $lastC = $candles[count($candles) - 1] ?? ['close' => 0, 'time' => 0];
        $lastPx = (float) ($lastC['close'] ?? 0);

        $barsSince = 0;
        $eqSeries = $S['equity'] ?? [];
        $eqPts = [[$startedAt, round($cap, 2)]];
        $liveIdx = [];
        for ($i = 0; $i < $n; $i++) {
            if (($times[$i] ?? 0) >= $startedAt) {
                $barsSince++;
                if (isset($eqSeries[$i]) && $eqSeries[$i] !== null) {
                    $liveIdx[] = $i;
                }
            }
        }
        $step = max(1, intdiv(max(1, count($liveIdx)), 400));
        foreach ($liveIdx as $k => $i) {
            if ($k % $step === 0 || $k === count($liveIdx) - 1) {
                $eqPts[] = [(int) $times[$i], round((float) $eqSeries[$i], 2)];
            }
        }
        $finalEq = (float) ($m['finalEquity'] ?? $cap);
        $nowT = max($startedAt, min($endTs, time()));
        if ($nowT > $eqPts[count($eqPts) - 1][0]) {
            $eqPts[] = [$nowT, round($finalEq, 2)];
        }

        // Extract active SL / pyramid / D1 EMA / EMA200 values from the latest bar plots
        $levels = [];
        $d1Ema = null;
        $ema200 = null;
        $lastPlotIdx = max(0, $n - 1);
        foreach ($res['plots'] ?? [] as $pl) {
            $title = (string) ($pl['title'] ?? '');
            $vals = $pl['values'] ?? [];
            $v = $vals[$lastPlotIdx] ?? null;
            if ($v === null || !is_numeric($v)) {
                continue;
            }
            $fv = round((float) $v, 6);
            if (preg_match('/D1\s*EMA|D1/i', $title)) {
                $d1Ema = $fv;
            } elseif (preg_match('/EMA\s*200|EMA тренда/i', $title)) {
                $ema200 = $fv;
            } elseif (preg_match('/^(SL 1-й ноги|Стоп SL 1-й ноги|SL доливки 1|SL доливки 2|Уровень пирамидинга|Пирамида \/ TP)/i', $title)) {
                $levels[$title] = $fv;
            }
        }

        $bias = 'Ожидание закрытого сигнала';
        if ($d1Ema !== null && $lastPx > 0) {
            $bias = $lastPx > $d1Ema
                ? 'Цена выше D1 EMA50 → тренд ВВЕРХ (ищет Long)'
                : 'Цена ниже D1 EMA50 → тренд ВНИЗ (ищет Short)';
        }

        $closed = array_values(array_filter($S['trades'] ?? [], static fn(array $t): bool => ($t['entryTime'] ?? 0) >= $startedAt));

        return [
            'lastPrice' => $lastPx,
            'lastBarTime' => (int) ($lastC['time'] ?? 0),
            'evaluatedAt' => time(),
            'endTs' => $endTs,
            'barsSinceStart' => $barsSince,
            'metrics' => [
                'initialCapital' => $cap,
                'finalEquity' => round($finalEq, 4),
                'netProfit' => round((float) ($m['netProfit'] ?? 0), 4),
                'netProfitPct' => round((float) ($m['netProfitPct'] ?? 0), 2),
                'closedProfit' => round((float) ($m['closedProfit'] ?? 0), 4),
                'openProfit' => round((float) ($m['openProfit'] ?? 0), 4),
                'trades' => (int) ($m['trades'] ?? 0),
                'wins' => (int) ($m['wins'] ?? 0),
                'losses' => (int) ($m['losses'] ?? 0),
                'winRate' => round((float) ($m['winRate'] ?? 0), 1),
                'profitFactor' => $m['profitFactor'] === null ? null : round((float) $m['profitFactor'], 2),
                'maxDrawdown' => round((float) ($m['maxDrawdown'] ?? 0), 4),
                'maxDrawdownPct' => round((float) ($m['maxDrawdownPct'] ?? 0), 2),
                'commissionPaid' => round((float) ($m['commissionPaid'] ?? 0), 4),
                'openTrades' => (int) ($m['openTrades'] ?? 0),
            ],
            'openTrades' => array_values($S['openTrades'] ?? []),
            'trades' => array_slice($closed, -300),
            'levels' => (object) $levels,
            'context' => [
                'd1Ema' => $d1Ema,
                'ema200' => $ema200,
                'bias' => $bias,
            ],
            'equity' => $eqPts,
        ];
    }

    private static function rawRow(int $uid, int $id): array
    {
        $st = Db::pdo()->prepare('SELECT * FROM paper_bots WHERE id=? AND user_id=?');
        $st->execute([$id, $uid]);
        $r = $st->fetch();
        if (!$r) {
            throw new InvalidArgumentException('Бот не найден');
        }
        return $r;
    }

    private static function formatRow(array $r): array
    {
        $inputs = json_decode((string) ($r['inputs_json'] ?? '{}'), true);
        $snap = !empty($r['snapshot_json']) ? json_decode((string) $r['snapshot_json'], true) : null;
        return [
            'id' => (int) $r['id'],
            'user_id' => (int) $r['user_id'],
            'name' => (string) $r['name'],
            'script_id' => (int) $r['script_id'],
            'script_name' => (string) ($r['script_name'] ?? ''),
            'version' => (int) ($r['current_version'] ?? 1),
            'category' => (string) $r['category'],
            'symbol' => (string) $r['symbol'],
            'tf' => (string) $r['tf'],
            'inputs' => is_array($inputs) ? $inputs : (object) [],
            'initial_capital' => (float) $r['initial_capital'],
            'commission_value' => (float) $r['commission_value'],
            'status' => (string) $r['status'],
            'started_at' => (int) $r['started_at'],
            'paused_at' => $r['paused_at'] !== null ? (int) $r['paused_at'] : null,
            'last_run_at' => $r['last_run_at'] !== null ? (int) $r['last_run_at'] : null,
            'last_error' => $r['last_error'],
            'snapshot' => is_array($snap) ? $snap : null,
        ];
    }
}

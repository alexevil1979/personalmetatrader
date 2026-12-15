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
        $now = time();
        $reason = mb_substr(trim((string) ($b['reason'] ?? '')), 0, 120);
        $clientPx = isset($b['price']) && is_numeric($b['price']) ? (float) $b['price'] : null;

        if ($act === 'pause') {
            if ($row['status'] !== 'paused') {
                self::appendEvents($id, $row['manual_events_json'] ?? null, [[
                    'type' => 'pause',
                    'time' => $now,
                    'reason' => $reason !== '' ? $reason : 'Пауза вручную',
                ]]);
                $pdo->prepare("UPDATE paper_bots SET status='paused', paused_at=? WHERE id=? AND user_id=?")
                    ->execute([$now, $id, $uid]);
            }
            return self::get($uid, $id);
        }
        if ($act === 'resume') {
            $evs = [];
            if (!empty($row['paused_at'])) {
                $evs[] = ['type' => 'block', 'from' => (int) $row['paused_at'], 'to' => $now];
            }
            $evs[] = ['type' => 'resume', 'time' => $now, 'reason' => $reason !== '' ? $reason : 'Возобновление работы'];
            self::appendEvents($id, $row['manual_events_json'] ?? null, $evs);
            $pdo->prepare("UPDATE paper_bots SET status='running', paused_at=NULL WHERE id=? AND user_id=?")
                ->execute([$id, $uid]);
            return self::evaluateRow(self::rawRow($uid, $id));
        }
        if ($act === 'close') {
            $fillPx = self::resolveFillPrice($row, $clientPx);
            $why = $reason !== '' ? ('Ручн. ' . $reason) : 'Ручн. закрытие';
            self::appendEvents($id, $row['manual_events_json'] ?? null, [[
                'type' => 'close',
                'time' => $now,
                'price' => $fillPx,
                'reason' => $why,
            ]]);
            return self::evaluateRow(self::rawRow($uid, $id));
        }
        if ($act === 'stop') {
            $fillPx = self::resolveFillPrice($row, $clientPx);
            $why = $reason !== '' ? ('Экстр. ' . $reason) : 'Экстр. стоп бота';
            self::appendEvents($id, $row['manual_events_json'] ?? null, [
                ['type' => 'close', 'time' => $now, 'price' => $fillPx, 'reason' => $why],
                ['type' => 'emergency_stop', 'time' => $now, 'price' => $fillPx, 'reason' => $why],
            ]);
            $pdo->prepare("UPDATE paper_bots SET status='paused', paused_at=? WHERE id=? AND user_id=?")
                ->execute([$now, $id, $uid]);
            return self::evaluateRow(self::rawRow($uid, $id));
        }
        if ($act === 'reset') {
            $cap = isset($b['initial_capital']) && is_numeric($b['initial_capital'])
                ? max(10.0, min(1e7, (float) $b['initial_capital']))
                : (float) $row['initial_capital'];
            $resetEv = json_encode([['type' => 'reset', 'time' => $now, 'reason' => $reason !== '' ? $reason : 'Сброс баланса']], JSON_UNESCAPED_UNICODE);
            $pdo->prepare("UPDATE paper_bots SET initial_capital=?, status='running', started_at=?, paused_at=NULL, last_error=NULL, manual_events_json=? WHERE id=? AND user_id=?")
                ->execute([round($cap, 2), $now, $resetEv, $id, $uid]);
            return self::evaluateRow(self::rawRow($uid, $id));
        }
        if ($act === 'refresh') {
            return self::evaluateRow($row);
        }
        throw new InvalidArgumentException('Неизвестное действие');
    }

    /** Mass emergency control across all user's bots: kill_all, close_all, pause_all, resume_all. */
    public static function emergency(int $uid, array $b): array
    {
        $act = (string) ($b['action'] ?? '');
        if (!in_array($act, ['kill_all', 'close_all', 'pause_all', 'resume_all'], true)) {
            throw new InvalidArgumentException('Неизвестное экстренное действие');
        }
        $prices = is_array($b['prices'] ?? null) ? $b['prices'] : [];
        $reason = mb_substr(trim((string) ($b['reason'] ?? '')), 0, 120);
        $pdo = Db::pdo();
        $st = $pdo->prepare('SELECT * FROM paper_bots WHERE user_id=? ORDER BY id ASC');
        $st->execute([$uid]);
        $rows = $st->fetchAll();

        $now = time();
        $cntBots = 0;
        $cntClosed = 0;

        foreach ($rows as $r) {
            $bid = (int) $r['id'];
            $sym = (string) $r['symbol'];
            $snap = !empty($r['snapshot_json']) ? json_decode((string) $r['snapshot_json'], true) : [];
            $hasOpen = !empty($snap['openTrades']);
            $clientPx = isset($prices[$sym]) && is_numeric($prices[$sym]) ? (float) $prices[$sym] : null;

            if ($act === 'kill_all') {
                if ($hasOpen || $r['status'] === 'running') {
                    $evs = [];
                    $fillPx = null;
                    if ($hasOpen) {
                        $fillPx = self::resolveFillPrice($r, $clientPx);
                        $evs[] = ['type' => 'close', 'time' => $now, 'price' => $fillPx, 'reason' => $reason !== '' ? ('Экстр. ' . $reason) : 'Экстр. СТОП'];
                        $cntClosed++;
                    }
                    $evs[] = ['type' => 'emergency_stop', 'time' => $now, 'price' => $fillPx, 'reason' => $reason !== '' ? $reason : 'Экстренный стоп всех ботов'];
                    self::appendEvents($bid, $r['manual_events_json'] ?? null, $evs);
                    $pdo->prepare("UPDATE paper_bots SET status='paused', paused_at=? WHERE id=? AND user_id=?")
                        ->execute([$now, $bid, $uid]);
                    self::evaluateRow(self::rawRow($uid, $bid));
                    $cntBots++;
                }
            } elseif ($act === 'close_all') {
                if ($hasOpen) {
                    $fillPx = self::resolveFillPrice($r, $clientPx);
                    self::appendEvents($bid, $r['manual_events_json'] ?? null, [[
                        'type' => 'close',
                        'time' => $now,
                        'price' => $fillPx,
                        'reason' => $reason !== '' ? ('Закрыть все: ' . $reason) : 'Закрыть все позиции',
                    ]]);
                    self::evaluateRow(self::rawRow($uid, $bid));
                    $cntClosed++;
                    $cntBots++;
                }
            } elseif ($act === 'pause_all') {
                if ($r['status'] === 'running') {
                    self::appendEvents($bid, $r['manual_events_json'] ?? null, [[
                        'type' => 'pause',
                        'time' => $now,
                        'reason' => $reason !== '' ? $reason : 'Пауза всех ботов',
                    ]]);
                    $pdo->prepare("UPDATE paper_bots SET status='paused', paused_at=? WHERE id=? AND user_id=?")
                        ->execute([$now, $bid, $uid]);
                    $cntBots++;
                }
            } elseif ($act === 'resume_all') {
                if ($r['status'] === 'paused') {
                    $evs = [];
                    if (!empty($r['paused_at'])) {
                        $evs[] = ['type' => 'block', 'from' => (int) $r['paused_at'], 'to' => $now];
                    }
                    $evs[] = ['type' => 'resume', 'time' => $now, 'reason' => $reason !== '' ? $reason : 'Запуск всех ботов'];
                    self::appendEvents($bid, $r['manual_events_json'] ?? null, $evs);
                    $pdo->prepare("UPDATE paper_bots SET status='running', paused_at=NULL WHERE id=? AND user_id=?")
                        ->execute([$bid, $uid]);
                    self::evaluateRow(self::rawRow($uid, $bid));
                    $cntBots++;
                }
            }
        }

        $res = [
            'bots' => self::list($uid),
            'affected' => ['bots' => $cntBots, 'closedPositions' => $cntClosed],
            'guard' => self::getGuard($uid),
            'serverTime' => time(),
        ];
        if ($cntBots > 0 && empty($b['_from_guard']) && ($act === 'kill_all' || $act === 'close_all')) {
            $g = $res['guard'];
            if (!empty($g['notify_tg'])) {
                $lbl = $act === 'kill_all' ? '🚨 ЭКСТРЕННЫЙ СТОП' : '✕ Закрытие всех позиций';
                self::sendTg($uid, "{$lbl} (PMT)\nЗатронуто ботов: {$cntBots}, закрыто позиций: {$cntClosed}" . ($reason !== '' ? "\nПричина: {$reason}" : ''));
            }
        }
        return $res;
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
        $now = time();
        $st = Db::pdo()->query("SELECT * FROM paper_bots WHERE status='running' ORDER BY id");
        $rows = $st->fetchAll();
        $n = 0;
        foreach ($rows as $r) {
            $tf = (string) ($r['tf'] ?? '60');
            $mainSec = (self::PERIOD_MIN[$tf] ?? 60) * 60;
            $lastRun = !empty($r['last_run_at']) ? (int) $r['last_run_at'] : 0;
            $snap = !empty($r['snapshot_json']) ? json_decode((string) $r['snapshot_json'], true) : null;
            $lastBar = is_array($snap) ? (int) ($snap['lastBarTime'] ?? 0) : 0;

            $curOpen = (int) (floor($now / $mainSec) * $mainSec);
            $expectedClosedBar = $curOpen - $mainSec;
            $barDue = ($lastBar === 0)
                || ($lastBar < $expectedClosedBar && ($now - $curOpen) >= 8 && ($now - $lastRun) >= 45);
            $errDue = !empty($r['last_error']) && ($now - $lastRun) >= 120;
            $syncDue = ($now - $lastRun) >= 900;

            if ($barDue || $errDue || $syncDue) {
                self::evaluateRow($r);
                $n++;
            }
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

    private static function runPine(array $row, int $endTs): array
    {
        $pdo = Db::pdo();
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
        $mainSec = self::PERIOD_MIN[$tf] * 60;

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

        $events = self::decodeEvents($row['manual_events_json'] ?? null);
        $forceCloses = [];
        $blockWindows = [];
        foreach ($events as $ev) {
            $tp = (string) ($ev['type'] ?? '');
            if ($tp === 'close' && (int) ($ev['time'] ?? 0) >= $startedAt) {
                $forceCloses[] = [
                    'time' => (int) $ev['time'],
                    'price' => isset($ev['price']) && is_numeric($ev['price']) ? (float) $ev['price'] : null,
                    'reason' => (string) ($ev['reason'] ?? 'Экстр. закрытие'),
                ];
            } elseif ($tp === 'block' && (int) ($ev['to'] ?? 0) >= $startedAt) {
                $blockWindows[] = [
                    'from' => (int) ($ev['from'] ?? 0),
                    'to' => (int) $ev['to'],
                ];
            }
        }
        if ($row['status'] === 'paused' && !empty($row['paused_at'])) {
            $blockWindows[] = ['from' => (int) $row['paused_at'], 'to' => $endTs];
        }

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
                'force_closes' => $forceCloses,
                'block_windows' => $blockWindows,
            ],
        ], 55);

        if (!($res['ok'] ?? false) || !isset($res['strategy'])) {
            throw new InvalidArgumentException($res['error'] ?? 'engine failed');
        }

        return [
            'res' => $res,
            'candles' => $candles,
            'si' => $si,
            'srow' => $srow,
            'inputs' => $inputs,
            'startedAt' => $startedAt,
            'endTs' => $endTs,
            'cap' => $cap,
        ];
    }

    public static function evaluateRow(array $row): array
    {
        $pdo = Db::pdo();
        $id = (int) $row['id'];
        $uid = (int) $row['user_id'];
        $sym = (string) $row['symbol'];
        $tf = (string) $row['tf'];
        $endTs = ($row['status'] === 'paused' && !empty($row['paused_at'])) ? (int) $row['paused_at'] : time();

        try {
            $prevSnap = !empty($row['snapshot_json']) ? json_decode((string) $row['snapshot_json'], true) : null;
            $run = self::runPine($row, $endTs);
            $snap = self::buildSnapshot($run['res'], $run['candles'], $run['startedAt'], $endTs, $run['cap']);
            $pdo->prepare('UPDATE paper_bots SET snapshot_json=?, last_run_at=?, last_error=NULL WHERE id=?')
                ->execute([json_encode($snap, JSON_UNESCAPED_UNICODE), time(), $id]);
            if (is_array($prevSnap)) {
                self::notifyTradeChanges($uid, $row, $prevSnap, $snap);
            }
        } catch (\Throwable $e) {
            $msg = mb_substr($e->getMessage(), 0, 480);
            $pdo->prepare('UPDATE paper_bots SET last_run_at=?, last_error=? WHERE id=?')
                ->execute([time(), $msg, $id]);
            error_log("[pmt-bots] bot #$id ($sym $tf): " . $msg);
        }

        return self::get($uid, $id);
    }

    /** Build chart candles, strategy plots, trade markers, and live tactical analysis for a bot. */
    public static function chartData(int $uid, int $id): array
    {
        $bot = self::get($uid, $id);
        $row = self::rawRow($uid, $id);
        $endTs = ($row['status'] === 'paused' && !empty($row['paused_at'])) ? (int) $row['paused_at'] : time();
        $run = self::runPine($row, $endTs);
        $res = $run['res'];
        $candles = $run['candles'];
        $times = $res['times'] ?? [];
        $n = count($candles);
        $sliceStart = max(0, $n - 160);
        $sliceCandles = array_slice($candles, $sliceStart);
        $minTime = (int) ($sliceCandles[0]['time'] ?? 0);

        $outCandles = [];
        foreach ($sliceCandles as $c) {
            $outCandles[] = [
                'time' => (int) $c['time'],
                'open' => (float) $c['open'],
                'high' => (float) $c['high'],
                'low' => (float) $c['low'],
                'close' => (float) $c['close'],
                'volume' => (float) ($c['volume'] ?? 0),
            ];
        }

        $plots = [];
        foreach ($res['plots'] ?? [] as $pl) {
            $title = (string) ($pl['title'] ?? '');
            $vals = $pl['values'] ?? [];
            $data = [];
            $hasVal = false;
            for ($i = $sliceStart; $i < $n; $i++) {
                $t = (int) ($times[$i] ?? ($candles[$i]['time'] ?? 0));
                if ($t <= 0) {
                    continue;
                }
                $v = $vals[$i] ?? null;
                if ($v !== null && is_numeric($v) && is_finite((float) $v)) {
                    $hasVal = true;
                    $data[] = ['time' => $t, 'value' => round((float) $v, 6)];
                } else {
                    $data[] = ['time' => $t];
                }
            }
            if ($hasVal) {
                $plots[] = [
                    'title' => $title,
                    'color' => (string) ($pl['color'] ?? '#2962ff'),
                    'width' => max(1, (int) ($pl['width'] ?? 1)),
                    'style' => (string) ($pl['style'] ?? 'line'),
                    'data' => $data,
                ];
            }
        }

        $scale = (int) ($run['si']['price_scale'] ?? 2);
        return [
            'bot' => $bot,
            'digits' => $scale,
            'tickSize' => (float) ($run['si']['tick_size'] ?? 0.01),
            'candles' => $outCandles,
            'plots' => $plots,
            'markers' => self::buildChartMarkers($res['strategy'] ?? [], $minTime, (int) $row['started_at'], $scale),
            'analysis' => self::buildLiveAnalysis($row, $run['srow'], $run['inputs'], $res, $candles, $scale),
        ];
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
            } elseif (preg_match('/^(SL 1-й ноги|Стоп SL 1-й ноги|Стоп SL|Активный TP|Лимитка входа|SL доливки 1|SL доливки 2|Уровень пирамидинга|Пирамида \/ TP)/i', $title)) {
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

    private static function buildChartMarkers(array $strat, int $minTime, int $startedAt, int $scale = 2): array
    {
        $markers = [];
        $cut = max($minTime, $startedAt);
        foreach ($strat['trades'] ?? [] as $t) {
            $et = (int) ($t['entryTime'] ?? 0);
            $xt = (int) ($t['exitTime'] ?? 0);
            $dir = (int) ($t['dir'] ?? 1);
            if ($et >= $cut) {
                $markers[] = [
                    'time' => $et,
                    'position' => $dir > 0 ? 'belowBar' : 'aboveBar',
                    'color' => $dir > 0 ? '#26a69a' : '#ef5350',
                    'shape' => $dir > 0 ? 'arrowUp' : 'arrowDown',
                    'text' => self::ruEntryLabel((string) ($t['id'] ?? ''), $dir),
                ];
            }
            if ($xt >= $cut && $xt > 0) {
                $net = (float) ($t['net'] ?? 0);
                $sign = $net >= 0 ? '+' : '−';
                $markers[] = [
                    'time' => $xt,
                    'position' => $dir > 0 ? 'aboveBar' : 'belowBar',
                    'color' => $net >= 0 ? '#26a69a' : '#ef5350',
                    'shape' => 'circle',
                    'text' => $sign . '$' . number_format(abs($net), 1, '.', ''),
                ];
            }
        }
        foreach ($strat['openTrades'] ?? [] as $o) {
            $et = (int) ($o['time'] ?? 0);
            $dir = (int) ($o['dir'] ?? 1);
            $id = (string) ($o['id'] ?? '');
            $ep = round((float) ($o['price'] ?? 0), $scale);
            $isPyr = preg_match('/^Pyr/i', $id) === 1;
            if ($et >= $minTime) {
                $markers[] = [
                    'time' => $et,
                    'position' => $dir > 0 ? 'belowBar' : 'aboveBar',
                    'color' => $dir > 0 ? '#26a69a' : '#ef5350',
                    'shape' => $dir > 0 ? 'arrowUp' : 'arrowDown',
                    'size' => 2,
                    'text' => ($isPyr ? 'ДОЛИВКА @ ' : ($dir > 0 ? 'ВХОД LONG @ ' : 'ВХОД SHORT @ ')) . $ep,
                ];
            }
        }
        usort($markers, static fn(array $a, array $b): int => $a['time'] <=> $b['time']);
        return $markers;
    }

    private static function ruEntryLabel(string $id, int $dir): string
    {
        if (preg_match('/^Long$/i', $id)) return 'Лонг';
        if (preg_match('/^Short$/i', $id)) return 'Шорт';
        if (preg_match('/^Pyr(\d+)[LS]?$/i', $id, $m)) return 'Доливка ' . $m[1];
        if (preg_match('/^Pyr[LS]?$/i', $id)) return 'Доливка';
        return $id !== '' ? $id : ($dir > 0 ? 'Лонг' : 'Шорт');
    }

    private static function ruEntryReason(string $comment, string $id, int $dir): string
    {
        $c = trim($comment);
        $d = $dir > 0 ? 'вверх (LONG)' : 'вниз (SHORT)';
        if (preg_match('/^Pyr(\d+)/i', $id, $m)) {
            return "Доливка {$m[1]} по тренду";
        }
        if (preg_match('/^Pyr/i', $id)) {
            return 'Доливка по тренду';
        }
        if (preg_match('/^Brk/i', $c)) {
            return "Пробой сигнальной линии {$d}";
        }
        if (preg_match('/^Ret/i', $c)) {
            return "Ретест сигнальной линии {$d}";
        }
        if (preg_match('/NWE/i', $c)) {
            return "Пробой конверта NWE {$d}";
        }
        if (preg_match('/NB|Noise/i', $c)) {
            return "Пробой канала 8б + Noise Band + ER {$d}";
        }
        if (preg_match('/VWMA/i', $c)) {
            return "Пересечение VWMA + EMA50 {$d}";
        }
        return $c !== '' ? $c : "Сигнал стратегии {$d}";
    }

    private static function calcAtr14(array $candles): float
    {
        $cnt = count($candles);
        if ($cnt < 2) {
            return 0.0;
        }
        $start = max(1, $cnt - 120);
        $rma = null;
        for ($i = $start; $i < $cnt; $i++) {
            $h = (float) $candles[$i]['high'];
            $l = (float) $candles[$i]['low'];
            $pc = (float) $candles[$i - 1]['close'];
            $tr = max($h - $l, abs($h - $pc), abs($l - $pc));
            $rma = $rma === null ? $tr : ($rma * 13.0 + $tr) / 14.0;
        }
        return (float) ($rma ?? 0.0);
    }

    private static function detectBotParams(string $name, string $preset): array
    {
        $p = ['kind' => 'generic', 'riskPct' => 3.0, 'maxLev' => 3.0, 'slAtr' => 3.5, 'pyr1R' => 2.5, 'pyr2R' => 5.0, 'pyrPct' => 50.0, 'erMin' => 0.30, 'cdHrs' => 168];
        if (preg_match('/NWE|Nadaraya/i', $name)) {
            $p['kind'] = 'nwe';
            $p['riskPct'] = str_contains($preset, 'Турбо') ? 5.0 : (str_contains($preset, 'Сейф') ? 3.0 : 4.0);
            $p['maxLev'] = (str_contains($preset, 'Турбо') || str_contains($preset, 'Снайпер')) ? 4.0 : (str_contains($preset, 'Сейф') ? 3.0 : 3.5);
            $p['slAtr'] = str_contains($preset, 'Альт') ? 3.0 : 3.5;
            if (str_contains($preset, 'Снайпер') || str_contains($preset, 'Сейф') || str_contains($preset, 'Альт')) {
                $p['pyr1R'] = 3.0;
                $p['pyr2R'] = 0.0;
            } elseif (str_contains($preset, 'Турбо PRO')) {
                $p['pyr1R'] = 3.0;
                $p['pyr2R'] = 6.0;
            }
            $p['pyrPct'] = (str_contains($preset, 'Снайпер') || str_contains($preset, 'Турбо PRO') || str_contains($preset, 'Альт')) ? 75.0 : 50.0;
            $p['cdHrs'] = 0;
        } elseif (preg_match('/MA\s*Cross/i', $name)) {
            $p['kind'] = 'macross';
            $p['slAtr'] = 3.0;
            $p['riskPct'] = str_contains($preset, 'Турбо') ? 4.0 : 3.0;
            $p['maxLev'] = str_contains($preset, 'Турбо') ? 3.5 : 3.0;
            if (str_contains($preset, '2×') || str_contains($preset, '2x')) {
                $p['pyr1R'] = 2.5;
                $p['pyr2R'] = 5.0;
            } elseif (str_contains($preset, 'Сейф')) {
                $p['pyr1R'] = 0.0;
                $p['pyr2R'] = 0.0;
            } else {
                $p['pyr1R'] = 3.0;
                $p['pyr2R'] = 0.0;
            }
            $p['pyrPct'] = str_contains($preset, 'Турбо') ? 75.0 : 50.0;
        } elseif (preg_match('/Noise\s*Band|Bot\s*7|Algovibes/i', $name)) {
            $p['kind'] = 'bot7';
            $p['erMin'] = str_contains($preset, '0.40') ? 0.40 : 0.30;
        } elseif (preg_match('/Jesse|VWMA|Bot\s*4/i', $name)) {
            $p['kind'] = 'bot4';
        } elseif (preg_match('/Step\s*Pullback/i', $name)) {
            $p['kind'] = 'step_pullback';
            $p['riskPct'] = str_contains($preset, '1x') ? 0.0 : (str_contains($preset, 'Сейф') ? 3.0 : (str_contains($preset, 'Турбо') ? 5.0 : 4.0));
            $p['maxLev'] = str_contains($preset, '1x') ? 1.0 : (str_contains($preset, 'Сейф') ? 3.0 : 3.5);
            $p['pyr1R'] = str_contains($preset, '1x') ? 0.0 : 2.5;
            $p['pyr2R'] = str_contains($preset, 'Пир.2×') ? 5.0 : 0.0;
        }
        return $p;
    }

    private static function buildLiveAnalysis(array $row, array $srow, array $inputs, array $res, array $candles, int $scale): array
    {
        $S = $res['strategy'] ?? [];
        $open = array_values($S['openTrades'] ?? []);
        $closed = array_values($S['trades'] ?? []);
        $eq = (float) ($S['metrics']['finalEquity'] ?? $row['initial_capital']);
        $n = count($candles);
        $lastC = $candles[$n - 1] ?? [];
        $px = (float) ($lastC['close'] ?? 0);
        $atr = self::calcAtr14($candles);

        $scriptName = (string) ($srow['name'] ?? $row['name']);
        $preset = (string) ($inputs['preset'] ?? '');
        $p = self::detectBotParams($scriptName, $preset);

        $plotLast = [];
        $plotSeries = [];
        foreach ($res['plots'] ?? [] as $pl) {
            $title = (string) ($pl['title'] ?? '');
            $vals = $pl['values'] ?? [];
            $plotSeries[$title] = $vals;
            $lv = $vals[$n - 1] ?? null;
            if ($lv !== null && is_numeric($lv) && is_finite((float) $lv)) {
                $plotLast[$title] = round((float) $lv, $scale + 2);
            }
        }

        $d1Ema = $plotLast['D1 EMA50'] ?? $plotLast['D1 EMA макро'] ?? null;
        $ema200 = $plotLast['EMA200'] ?? $plotLast['EMA тренда'] ?? null;
        $pctDiff = static fn(float $target): float => $px > 0 ? round(($target - $px) / $px * 100.0, 2) : 0.0;

        // Determine macro alignment and target direction
        $d1Dir = $d1Ema !== null ? ($px >= $d1Ema ? 1 : -1) : null;
        $emaDir = $ema200 !== null ? ($px >= $ema200 ? 1 : -1) : null;
        $macroAligned = ($d1Dir === null || $emaDir === null || $d1Dir === $emaDir);
        $targetDir = $d1Dir ?? $emaDir ?? 1;

        $checklist = [];
        if ($d1Ema !== null) {
            $ok = $open ? ((int) $open[0]['dir'] === $d1Dir) : ($px >= $d1Ema ? true : $targetDir < 0);
            $checklist[] = [
                'label' => 'Макро D1 EMA50',
                'ok' => $d1Dir === ($open ? (int) $open[0]['dir'] : $targetDir),
                'value' => $px >= $d1Ema ? 'Цена выше (' . $pctDiff($d1Ema) . '% до пробоя)' : 'Цена ниже (+' . abs($pctDiff($d1Ema)) . '% до пробоя)',
                'level' => round($d1Ema, $scale),
            ];
        }
        if ($ema200 !== null) {
            $wantDir = $open ? (int) $open[0]['dir'] : $targetDir;
            $emaOk = ($wantDir > 0 ? $px > $ema200 : $px < $ema200);
            $checklist[] = [
                'label' => 'Тренд H1 EMA200',
                'ok' => $emaOk,
                'value' => ($px >= $ema200 ? 'Цена выше ' : 'Цена ниже ') . round($ema200, $scale) . ' (' . ($pctDiff($ema200) >= 0 ? '+' : '') . $pctDiff($ema200) . '%)',
                'level' => round($ema200, $scale),
            ];
        }

        // Check if strategy might be in 7-day post-big-win cooldown
        $cooldownInfo = null;
        if ($p['cdHrs'] > 0 && $closed) {
            $lastExit = 0;
            foreach ($closed as $ct) {
                $xt = (int) ($ct['exitTime'] ?? 0);
                if ($xt > $lastExit) {
                    $lastExit = $xt;
                }
            }
            if ($lastExit > 0) {
                $groupNet = 0.0;
                $groupQty = 0.0;
                foreach ($closed as $ct) {
                    if (abs((int) ($ct['exitTime'] ?? 0) - $lastExit) <= 3600) {
                        $groupNet += (float) ($ct['net'] ?? 0);
                        $groupQty += (float) ($ct['qty'] ?? 0);
                    }
                }
                $est1R = ($atr > 0 && $groupQty > 0) ? ($groupQty * $p['slAtr'] * $atr) : 0.0;
                $estR = $est1R > 0 ? ($groupNet / $est1R) : 0.0;
                $remSec = ($lastExit + $p['cdHrs'] * 3600) - (int) ($lastC['time'] ?? time());
                if ($estR >= 3.0 && $remSec > 0 && !$open) {
                    $days = floor($remSec / 86400);
                    $hrs = floor(($remSec % 86400) / 3600);
                    $cooldownInfo = "Возможна пауза Анти-Флэт (7д) после крупного профита ~+" . round($estR, 1) . "R (осталось ~{$days}д {$hrs}ч)";
                }
            }
        }

        // OPEN POSITION MODE
        if ($open) {
            $main = $open[0];
            $dir = (int) ($main['dir'] ?? 1);
            $dirLbl = $dir > 0 ? 'LONG' : 'SHORT';
            $totQty = 0.0;
            $wSum = 0.0;
            $upnl = 0.0;
            $commIn = 0.0;
            $legs = [];
            foreach ($open as $o) {
                $q = (float) ($o['qty'] ?? 0);
                $ep = (float) ($o['price'] ?? 0);
                $ci = (float) ($o['commIn'] ?? 0);
                $pnl = $dir * ($px - $ep) * $q;
                $totQty += $q;
                $wSum += $q * $ep;
                $upnl += $pnl;
                $commIn += $ci;
                $legs[] = [
                    'tag' => self::ruEntryLabel((string) ($o['id'] ?? ''), $dir),
                    'reason' => self::ruEntryReason((string) ($o['comment'] ?? ''), (string) ($o['id'] ?? ''), $dir),
                    'price' => round($ep, $scale),
                    'qty' => round($q, 4),
                    'commIn' => round($ci, 2),
                    'pnl' => round($pnl, 2),
                    'time' => (int) ($o['time'] ?? 0),
                ];
            }
            $netUpnl = $upnl - $commIn;
            $avgEntry = $totQty > 0 ? round($wSum / $totQty, $scale) : round((float) $main['price'], $scale);
            $sl0 = $plotLast['SL 1-й ноги'] ?? $plotLast['Стоп SL 1-й ноги'] ?? $plotLast['Стоп SL'] ?? null;
            $sl1 = $plotLast['SL доливки 1'] ?? null;
            $sl2 = $plotLast['SL доливки 2'] ?? null;
            $pyr = $plotLast['Уровень пирамидинга'] ?? $plotLast['Пирамида / TP'] ?? null;
            $tpAct = $plotLast['Активный TP'] ?? null;

            $slRiskUsd = $sl0 !== null ? round(abs($sl0 - $avgEntry) * $totQty, 2) : null;
            $pyrProfitUsd = $pyr !== null ? round(abs($pyr - $avgEntry) * $totQty, 2) : null;
            $entryPrice = round((float) $main['price'], $scale);

            $priceLines = [
                ['price' => (float) $main['price'], 'color' => '#2962ff', 'lineStyle' => 0, 'lineWidth' => 2, 'title' => "ВХОД {$dirLbl} @ {$entryPrice}"],
            ];
            if ($sl0 !== null) {
                $slTag = $slRiskUsd !== null ? ' (-$' . number_format($slRiskUsd, 0, '.', '') . ')' : '';
                $priceLines[] = ['price' => $sl0, 'color' => '#ef5350', 'lineStyle' => 0, 'lineWidth' => 2, 'title' => 'SL' . $slTag];
            }
            if ($tpAct !== null) {
                $tpUsd = round(abs($tpAct - $avgEntry) * $totQty, 0);
                $priceLines[] = ['price' => $tpAct, 'color' => '#26a69a', 'lineStyle' => 0, 'lineWidth' => 2, 'title' => "TP (+\${$tpUsd})"];
            }
            if ($sl1 !== null) {
                $priceLines[] = ['price' => $sl1, 'color' => '#ff7043', 'lineStyle' => 2, 'lineWidth' => 1, 'title' => 'SL доливки 1'];
            }
            if ($sl2 !== null) {
                $priceLines[] = ['price' => $sl2, 'color' => '#ffa726', 'lineStyle' => 2, 'lineWidth' => 1, 'title' => 'SL доливки 2'];
            }
            if ($pyr !== null) {
                $pyrTag = $pyrProfitUsd !== null ? ' (+$' . number_format($pyrProfitUsd, 0, '.', '') . ')' : '';
                $priceLines[] = ['price' => $pyr, 'color' => '#ff9800', 'lineStyle' => 2, 'lineWidth' => 1, 'title' => 'ДОЛИВКА' . $pyrTag];
            }

            $nextSteps = [];
            $tpUsd = $tpAct !== null ? round(abs($tpAct - $avgEntry) * $totQty, 2) : null;
            if ($pyr !== null) {
                $pyrDist = $pctDiff($pyr);
                $nextNum = count($open);
                $nextSteps[] = "При достижении цены " . round($pyr, $scale) . " (" . ($pyrDist >= 0 ? '+' : '') . $pyrDist . "%) откроется Доливка {$nextNum} (+{$p['pyrPct']}% от 1-й ноги), а стоп 1-й ноги перейдёт в защиту (БУ).";
            } else {
                $nextSteps[] = 'Все запланированные доливки уже открыты (максимум пирамидинга достигнут).';
            }
            if ($tpAct !== null) {
                $tpDist = $pctDiff($tpAct);
                $nextSteps[] = "Целевой тейк-профит (Активный TP): " . round($tpAct, $scale) . " (" . ($tpDist >= 0 ? '+' : '') . $tpDist . "%, потенциал ~+$" . number_format($tpUsd, 2, '.', '') . ").";
            }
            if ($sl0 !== null) {
                $slDist = $pctDiff($sl0);
                $isBe = ($dir > 0 && $sl0 >= (float) $main['price']) || ($dir < 0 && $sl0 <= (float) $main['price']);
                $nextSteps[] = ($isBe ? 'Стоп 1-й ноги уже защищён (в БУ/плюсе) на ' : 'Защитный стоп-лосс 1-й ноги стоит на ') . round($sl0, $scale) . " ({$slDist}% от цены" . ($slRiskUsd !== null ? ", риск ~-$" . number_format($slRiskUsd, 2, '.', '') : '') . ").";
            }
            if ($p['kind'] === 'step_pullback' && str_contains($preset, 'Универсал')) {
                $nextSteps[] = 'Разворот направления происходит автоматически только после срабатывания SL.';
            } else {
                $nextSteps[] = "Досрочное закрытие сработает при обратном сигнале стратегии в сторону " . ($dir > 0 ? 'SHORT' : 'LONG') . '.';
            }

            return [
                'mode' => 'open',
                'direction' => $dirLbl,
                'macroAligned' => $macroAligned,
                'atr' => round($atr, $scale + 1),
                'checklist' => $checklist,
                'position' => [
                    'legsCount' => count($open),
                    'avgEntry' => $avgEntry,
                    'firstEntry' => $entryPrice,
                    'entryTime' => (int) ($main['time'] ?? 0),
                    'entryReason' => self::ruEntryReason((string) ($main['comment'] ?? ''), (string) ($main['id'] ?? ''), $dir),
                    'totalQty' => round($totQty, 4),
                    'notionalUsd' => round($totQty * $px, 2),
                    'unrealizedPnl' => round($upnl, 2),
                    'commIn' => round($commIn, 2),
                    'netPnl' => round($netUpnl, 2),
                    'sl0' => $sl0 !== null ? round($sl0, $scale) : null,
                    'sl0DistPct' => $sl0 !== null ? $pctDiff($sl0) : null,
                    'slRiskUsd' => $slRiskUsd,
                    'tpTarget' => $tpAct !== null ? round($tpAct, $scale) : null,
                    'tpDistPct' => $tpAct !== null ? $pctDiff($tpAct) : null,
                    'tpProfitUsd' => $tpUsd,
                    'sl1' => $sl1 !== null ? round($sl1, $scale) : null,
                    'sl2' => $sl2 !== null ? round($sl2, $scale) : null,
                    'pyrTarget' => $pyr !== null ? round($pyr, $scale) : null,
                    'pyrDistPct' => $pyr !== null ? $pctDiff($pyr) : null,
                    'pyrProfitUsd' => $pyrProfitUsd,
                    'legs' => $legs,
                ],
                'nextSteps' => $nextSteps,
                'priceLines' => $priceLines,
            ];
        }

        // FLAT MODE: Compute exact planned trigger level, SL, Pyramiding target, and conditions
        $sideLbl = $targetDir > 0 ? 'LONG' : 'SHORT';
        $trig = null;
        $trigLabel = '';
        $nextSteps = [];

        if ($p['kind'] === 'nwe') {
            $up = $plotLast['NWE Upper'] ?? null;
            $dn = $plotLast['NWE Lower'] ?? null;
            $trig = $targetDir > 0 ? $up : $dn;
            $trigLabel = $targetDir > 0 ? 'Закрытие H1 выше NWE Upper' : 'Закрытие H1 ниже NWE Lower';
            if ($trig !== null) {
                $ok = $targetDir > 0 ? ($px > $trig) : ($px < $trig);
                $checklist[] = [
                    'label' => $targetDir > 0 ? 'Пробой NWE Upper' : 'Пробой NWE Lower',
                    'ok' => $ok,
                    'value' => 'Уровень ' . round($trig, $scale) . ' (' . ($pctDiff($trig) >= 0 ? '+' : '') . $pctDiff($trig) . '%)',
                    'level' => round($trig, $scale),
                ];
            }
        } elseif ($p['kind'] === 'macross') {
            $ma = $plotLast['Сигнальная MA'] ?? null;
            $trig = $ma;
            $trigLabel = ($targetDir > 0 ? '2 свечи выше' : '2 свечи ниже') . ' или ретест WMA 50';
            if ($ma !== null) {
                $maVals = $plotSeries['Сигнальная MA'] ?? [];
                $barsOk = 0;
                for ($k = $n - 1; $k >= max(0, $n - 2); $k--) {
                    $mv = $maVals[$k] ?? null;
                    $cv = (float) ($candles[$k]['close'] ?? 0);
                    if ($mv !== null && is_numeric($mv) && (($targetDir > 0 && $cv > (float) $mv) || ($targetDir < 0 && $cv < (float) $mv))) {
                        $barsOk++;
                    }
                }
                $checklist[] = [
                    'label' => 'Пробой/ретест WMA 50',
                    'ok' => $barsOk >= 2,
                    'value' => "WMA50 " . round($ma, $scale) . " (" . ($pctDiff($ma) >= 0 ? '+' : '') . $pctDiff($ma) . "%) · {$barsOk}/2 свечей",
                    'level' => round($ma, $scale),
                ];
            }
        } elseif ($p['kind'] === 'bot7') {
            $ema16 = $plotLast['EMA16'] ?? null;
            $ema16Arr = $plotSeries['EMA16'] ?? [];
            $ema16Prev = $ema16Arr[$n - 2] ?? null;
            $nbUp = $plotLast['Noise Band Upper'] ?? null;
            $nbDn = $plotLast['Noise Band Lower'] ?? null;
            // 8-bar breakout (high/low of previous 8 bars)
            $hh = null;
            $ll = null;
            for ($k = max(0, $n - 9); $k < $n - 1; $k++) {
                $h = (float) $candles[$k]['high'];
                $l = (float) $candles[$k]['low'];
                $hh = $hh === null ? $h : max($hh, $h);
                $ll = $ll === null ? $l : min($ll, $l);
            }
            // Wilder/Kaufman Efficiency Ratio (20)
            $erVal = 0.0;
            if ($n >= 21) {
                $den = 0.0;
                for ($k = $n - 20; $k < $n; $k++) {
                    $den += abs((float) $candles[$k]['close'] - (float) $candles[$k - 1]['close']);
                }
                if ($den > 0.0) {
                    $erVal = abs($px - (float) $candles[$n - 21]['close']) / $den;
                }
            }
            $erOk = $erVal > $p['erMin'];
            $checklist[] = [
                'label' => 'Фильтр шума ER(20)',
                'ok' => $erOk,
                'value' => 'ER = ' . number_format($erVal, 2) . ($erOk ? ' > ' : ' ≤ ') . number_format($p['erMin'], 2) . ' (порог)',
                'level' => null,
            ];
            if ($ema16 !== null) {
                $emaSlopeOk = $ema16Prev !== null ? ($targetDir > 0 ? $ema16 > (float) $ema16Prev : $ema16 < (float) $ema16Prev) : false;
                $emaSideOk = $targetDir > 0 ? ($px > $ema16 && $emaSlopeOk) : ($px < $ema16 && $emaSlopeOk);
                $checklist[] = [
                    'label' => 'Быстрая EMA16',
                    'ok' => $emaSideOk,
                    'value' => ($emaSlopeOk ? 'Наклон по тренду' : 'Наклон против') . ' · ' . round($ema16, $scale),
                    'level' => round($ema16, $scale),
                ];
            }
            if ($targetDir > 0) {
                $trig = ($hh !== null && $nbUp !== null) ? max($hh, $nbUp) : ($nbUp ?? $hh);
                $trigLabel = 'Пробой 8-бар High + Noise Band Upper';
            } else {
                $trig = ($ll !== null && $nbDn !== null) ? min($ll, $nbDn) : ($nbDn ?? $ll);
                $trigLabel = 'Пробой 8-бар Low + Noise Band Lower';
            }
            if ($trig !== null) {
                $checklist[] = [
                    'label' => $targetDir > 0 ? 'Канал 8б + Noise Band Up' : 'Канал 8б + Noise Band Low',
                    'ok' => $targetDir > 0 ? ($px > $trig) : ($px < $trig),
                    'value' => 'Цель пробоя ' . round($trig, $scale) . ' (' . ($pctDiff($trig) >= 0 ? '+' : '') . $pctDiff($trig) . '%)',
                    'level' => round($trig, $scale),
                ];
            }
        } elseif ($p['kind'] === 'bot4') {
            $vwma = $plotLast['VWMA'] ?? null;
            $emaSig = $plotLast['EMA подтверждения'] ?? null;
            $trig = $vwma;
            $trigLabel = $targetDir > 0 ? 'Пересечение вверх VWMA 50 выше EMA50' : 'Пересечение вниз VWMA 50 ниже EMA50';
            if ($vwma !== null) {
                $checklist[] = [
                    'label' => 'VWMA 50',
                    'ok' => $targetDir > 0 ? $px > $vwma : $px < $vwma,
                    'value' => round($vwma, $scale) . ' (' . ($pctDiff($vwma) >= 0 ? '+' : '') . $pctDiff($vwma) . '%)',
                    'level' => round($vwma, $scale),
                ];
            }
            if ($emaSig !== null) {
                $checklist[] = [
                    'label' => 'EMA50 подтверждения',
                    'ok' => $targetDir > 0 ? $px > $emaSig : $px < $emaSig,
                    'value' => round($emaSig, $scale) . ' (' . ($pctDiff($emaSig) >= 0 ? '+' : '') . $pctDiff($emaSig) . '%)',
                    'level' => round($emaSig, $scale),
                ];
            }
        } elseif ($p['kind'] === 'step_pullback') {
            $lmt = $plotLast['Лимитка входа'] ?? null;
            if ($lmt !== null) {
                $targetDir = $lmt < $px ? 1 : -1;
                $sideLbl = $targetDir > 0 ? 'LONG' : 'SHORT';
                $trig = $lmt;
                $trigLabel = 'Лимитный ордер на откате ' . ($targetDir > 0 ? 'вверх (LONG)' : 'вниз (SHORT)');
                $checklist[] = [
                    'label' => 'Активная лимитка входа',
                    'ok' => false,
                    'value' => "Ордер @ " . round($lmt, $scale) . ' (' . ($pctDiff($lmt) >= 0 ? '+' : '') . $pctDiff($lmt) . '%)',
                    'level' => round($lmt, $scale),
                ];
            } else {
                $trigLabel = 'Ожидание согласования фильтра D1+EMA200 (или сброса базы)';
            }
        }

        // If macro filters disagree, note whichever level blocks full alignment
        if (!$macroAligned) {
            $blockLvl = ($d1Dir === $targetDir) ? $ema200 : $d1Ema;
            $blockName = ($d1Dir === $targetDir) ? 'EMA200' : 'D1 EMA50';
            if ($blockLvl !== null) {
                $nextSteps[] = "Фильтры {$blockName} и D1/H1 сейчас расходятся — для входа {$sideLbl} цене сначала нужно закрепиться за {$blockName} (" . round($blockLvl, $scale) . ", " . ($pctDiff($blockLvl) >= 0 ? '+' : '') . $pctDiff($blockLvl) . '%).';
            }
        }
        if ($cooldownInfo !== null) {
            $checklist[] = ['label' => 'Пауза Анти-Флэт (7д)', 'ok' => false, 'value' => $cooldownInfo, 'level' => null];
            $nextSteps[] = $cooldownInfo . '.';
        }

        $rDist = $p['slAtr'] * $atr;
        $planEntry = $trig ?? $px;
        $planSl = ($rDist > 0) ? round($planEntry - $targetDir * $rDist, $scale) : null;
        $planPyr1 = ($rDist > 0 && $p['pyr1R'] > 0) ? round($planEntry + $targetDir * $p['pyr1R'] * $rDist, $scale) : null;
        $planPyr2 = ($rDist > 0 && $p['pyr2R'] > 0) ? round($planEntry + $targetDir * $p['pyr2R'] * $rDist, $scale) : null;

        $riskUsd = $eq * ($p['riskPct'] / 100.0);
        $rawQty = ($rDist > 0) ? ($riskUsd / $rDist) : 0.0;
        $maxQty = ($planEntry > 0) ? ($eq * $p['maxLev'] / $planEntry) : 0.0;
        $estQty = min($rawQty, $maxQty);
        $estNotional = $estQty * $planEntry;
        $estLev = $eq > 0 ? ($estNotional / $eq) : 0.0;

        $priceLines = [];
        if ($trig !== null) {
            $priceLines[] = [
                'price' => round($trig, $scale),
                'color' => $targetDir > 0 ? '#26a69a' : '#ef5350',
                'lineStyle' => 2,
                'title' => "План вход {$sideLbl}",
            ];
        }
        if ($planSl !== null) {
            $priceLines[] = [
                'price' => $planSl,
                'color' => '#ef5350',
                'lineStyle' => 3,
                'title' => 'План SL (-1R)',
            ];
        }
        if ($planPyr1 !== null) {
            $priceLines[] = [
                'price' => $planPyr1,
                'color' => '#ff9800',
                'lineStyle' => 3,
                'title' => "План Доливка 1 (+{$p['pyr1R']}R)",
            ];
        }

        if ($trig !== null) {
            $nextSteps[] = "Триггер входа {$sideLbl}: {$trigLabel} на уровне " . round($trig, $scale) . " (" . ($pctDiff($trig) >= 0 ? '+' : '') . $pctDiff($trig) . "% от текущей цены) по закрытию бара.";
        }
        if ($planSl !== null) {
            $nextSteps[] = "При срабатывании входа откроется ~$" . number_format($estNotional, 0, '.', ' ') . " (" . number_format($estLev, 1) . "× плечо, риск ~$" . number_format(min($riskUsd, $estQty * $rDist), 2) . ") со стопом на {$planSl}" . ($planPyr1 !== null ? " и доливкой 1 на {$planPyr1}." : '.');
        }
        $isFlipSp = ($p['kind'] === 'step_pullback') && (str_contains($preset, 'Универсал') || str_contains($preset, 'H1 Сейф'));
        if ($isFlipSp) {
            $nextSteps[] = 'Разворот направления в этой конфигурации происходит автоматически после срабатывания SL (без привязки к пробою D1 EMA50).';
        } elseif ($d1Ema !== null && $macroAligned) {
            $revLbl = $targetDir > 0 ? 'SHORT' : 'LONG';
            $nextSteps[] = "Если цена пробьёт D1 EMA50 (" . round($d1Ema, $scale) . ", " . ($pctDiff($d1Ema) >= 0 ? '+' : '') . $pctDiff($d1Ema) . "%), бот сменит режим поиска на {$revLbl}.";
        }

        return [
            'mode' => 'flat',
            'direction' => $sideLbl,
            'macroAligned' => $macroAligned,
            'atr' => round($atr, $scale + 1),
            'checklist' => $checklist,
            'plan' => [
                'side' => $sideLbl,
                'triggerLabel' => $trigLabel ?: "Сигнал {$sideLbl}",
                'triggerPrice' => $trig !== null ? round($trig, $scale) : null,
                'triggerDistPct' => $trig !== null ? $pctDiff($trig) : null,
                'slPrice' => $planSl,
                'pyr1Price' => $planPyr1,
                'pyr2Price' => $planPyr2,
                'pyr1R' => $p['pyr1R'],
                'pyr2R' => $p['pyr2R'],
                'estRiskUsd' => round(min($riskUsd, $estQty * $rDist), 2),
                'estNotionalUsd' => round($estNotional, 2),
                'estLev' => round($estLev, 2),
                'estQty' => round($estQty, 4),
            ],
            'nextSteps' => $nextSteps,
            'priceLines' => $priceLines,
        ];
    }

    private static function decodeEvents(?string $json): array
    {
        if (!$json) {
            return [];
        }
        $arr = json_decode($json, true);
        return is_array($arr) ? array_values(array_filter($arr, 'is_array')) : [];
    }

    private static function appendEvents(int $id, ?string $curJson, array $newEvs): array
    {
        $events = self::decodeEvents($curJson);
        foreach ($newEvs as $ev) {
            $events[] = $ev;
        }
        if (count($events) > 100) {
            $events = array_slice($events, -100);
        }
        Db::pdo()->prepare('UPDATE paper_bots SET manual_events_json=? WHERE id=?')
            ->execute([json_encode($events, JSON_UNESCAPED_UNICODE), $id]);
        return $events;
    }

    private static function liveTickers(array $bots): array
    {
        $cats = [];
        foreach ($bots as $b) {
            $cats[(string) ($b['category'] ?? 'linear')] = true;
        }
        $out = [];
        foreach (array_keys($cats) as $cat) {
            try {
                $t = Market::tickers($cat);
                if (is_array($t)) {
                    $out[$cat] = $t;
                }
            } catch (\Throwable) {
                // ignore transient upstream ticker failure
            }
        }
        return $out;
    }

    private static function resolveFillPrice(array $row, ?float $clientPx): float
    {
        $mktPx = 0.0;
        $cat = (string) $row['category'];
        $sym = (string) $row['symbol'];
        try {
            $t = Market::tickers($cat);
            if (isset($t[$sym]['last']) && is_numeric($t[$sym]['last'])) {
                $mktPx = (float) $t[$sym]['last'];
            }
        } catch (\Throwable) {
            // fallback to closed candle
        }
        if ($mktPx <= 0.0) {
            try {
                $fresh = Market::candles($cat, $sym, (string) $row['tf'], null, 2);
                if ($fresh) {
                    $mktPx = (float) ($fresh[count($fresh) - 1]['close'] ?? 0);
                }
            } catch (\Throwable) {
                // fallback to latest snapshot price
            }
        }
        if ($mktPx <= 0.0 && !empty($row['snapshot_json'])) {
            $snap = json_decode((string) $row['snapshot_json'], true);
            $mktPx = (float) ($snap['lastPrice'] ?? 0);
        }
        if ($clientPx !== null && $clientPx > 0.0) {
            if ($mktPx <= 0.0 || abs($clientPx - $mktPx) / $mktPx <= 0.05) {
                return $clientPx;
            }
        }
        return $mktPx > 0.0 ? $mktPx : (float) ($clientPx ?? 0.0);
    }

    /** Return risk guard configuration & Telegram readiness for a user. */
    public static function getGuard(int $uid): array
    {
        $st = Db::pdo()->prepare('SELECT * FROM paper_bot_guards WHERE user_id=?');
        $st->execute([$uid]);
        $r = $st->fetch();
        return [
            'enabled' => $r ? (bool) $r['enabled'] : true,
            'max_portfolio_dd_pct' => $r ? (float) $r['max_portfolio_dd_pct'] : 15.0,
            'max_bot_dd_pct' => $r ? (float) $r['max_bot_dd_pct'] : 25.0,
            'max_daily_loss_usd' => $r ? (float) $r['max_daily_loss_usd'] : 0.0,
            'auto_action' => $r ? (string) $r['auto_action'] : 'kill_all',
            'notify_tg' => $r ? (bool) $r['notify_tg'] : true,
            'notify_trades' => $r ? (bool) $r['notify_trades'] : true,
            'last_triggered_at' => ($r && $r['last_triggered_at'] !== null) ? (int) $r['last_triggered_at'] : null,
            'last_trigger_msg' => $r ? ($r['last_trigger_msg'] ?? null) : null,
            'tgConfigured' => self::tgConfig($uid) !== null,
        ];
    }

    /** Save user's 24/7 drawdown auto-guard & Telegram notification settings. */
    public static function saveGuard(int $uid, array $b): array
    {
        $cur = self::getGuard($uid);
        $enabled = array_key_exists('enabled', $b) ? (bool) $b['enabled'] : $cur['enabled'];
        $portDd = array_key_exists('max_portfolio_dd_pct', $b) && is_numeric($b['max_portfolio_dd_pct'])
            ? max(0.0, min(95.0, (float) $b['max_portfolio_dd_pct']))
            : $cur['max_portfolio_dd_pct'];
        $botDd = array_key_exists('max_bot_dd_pct', $b) && is_numeric($b['max_bot_dd_pct'])
            ? max(0.0, min(95.0, (float) $b['max_bot_dd_pct']))
            : $cur['max_bot_dd_pct'];
        $dayLoss = array_key_exists('max_daily_loss_usd', $b) && is_numeric($b['max_daily_loss_usd'])
            ? max(0.0, min(1000000.0, (float) $b['max_daily_loss_usd']))
            : $cur['max_daily_loss_usd'];
        $act = (string) ($b['auto_action'] ?? $cur['auto_action']);
        if (!in_array($act, ['alert_only', 'pause_all', 'kill_all'], true)) {
            $act = 'kill_all';
        }
        $notifyTg = array_key_exists('notify_tg', $b) ? (bool) $b['notify_tg'] : $cur['notify_tg'];
        $notifyTrades = array_key_exists('notify_trades', $b) ? (bool) $b['notify_trades'] : $cur['notify_trades'];
        $clearAlert = !empty($b['clear_alert']);

        $pdo = Db::pdo();
        $sql = 'INSERT INTO paper_bot_guards (user_id, enabled, max_portfolio_dd_pct, max_bot_dd_pct, max_daily_loss_usd, auto_action, notify_tg, notify_trades)
                VALUES (?,?,?,?,?,?,?,?)
                ON DUPLICATE KEY UPDATE
                  enabled=VALUES(enabled),
                  max_portfolio_dd_pct=VALUES(max_portfolio_dd_pct),
                  max_bot_dd_pct=VALUES(max_bot_dd_pct),
                  max_daily_loss_usd=VALUES(max_daily_loss_usd),
                  auto_action=VALUES(auto_action),
                  notify_tg=VALUES(notify_tg),
                  notify_trades=VALUES(notify_trades)';
        if ($clearAlert) {
            $sql .= ', last_triggered_at=NULL, last_trigger_msg=NULL';
        }
        $pdo->prepare($sql)->execute([
            $uid,
            $enabled ? 1 : 0,
            round($portDd, 2),
            round($botDd, 2),
            round($dayLoss, 2),
            $act,
            $notifyTg ? 1 : 0,
            $notifyTrades ? 1 : 0,
        ]);
        return self::getGuard($uid);
    }

    /** Check drawdown / daily-loss guards across all users (called by 24/7 worker). */
    public static function checkAllGuards(): void
    {
        $uids = Db::pdo()->query('SELECT DISTINCT user_id FROM paper_bots')->fetchAll(\PDO::FETCH_COLUMN);
        foreach ($uids as $uid) {
            try {
                self::checkUserGuard((int) $uid);
            } catch (\Throwable $e) {
                error_log("[pmt-bots] guard uid=$uid error: " . $e->getMessage());
            }
        }
    }

    public static function checkUserGuard(int $uid): void
    {
        $g = self::getGuard($uid);
        if (!$g['enabled']) {
            return;
        }
        $bots = self::list($uid);
        if (!$bots) {
            return;
        }

        $tickers = self::liveTickers($bots);
        $liveBotView = static function (array $b) use ($tickers): array {
            $snap = $b['snapshot'] ?? [];
            $m = $snap['metrics'] ?? [];
            $cap = (float) ($m['initialCapital'] ?? $b['initial_capital']);
            $baseEq = (float) ($m['finalEquity'] ?? $cap);
            $baseOpen = (float) ($m['openProfit'] ?? 0.0);
            $open = $snap['openTrades'] ?? [];
            $cat = (string) ($b['category'] ?? 'linear');
            $sym = (string) ($b['symbol'] ?? '');
            $tPx = isset($tickers[$cat][$sym]['last']) && is_numeric($tickers[$cat][$sym]['last'])
                ? (float) $tickers[$cat][$sym]['last']
                : 0.0;
            $liveOpen = $baseOpen;
            if ($open && $tPx > 0.0) {
                $liveOpen = 0.0;
                foreach ($open as $o) {
                    $liveOpen += ((int) ($o['dir'] ?? 1)) * ($tPx - (float) ($o['price'] ?? 0)) * (float) ($o['qty'] ?? 0);
                }
            }
            $eq = $open ? ($baseEq + ($liveOpen - $baseOpen)) : $baseEq;
            return ['cap' => $cap, 'eq' => $eq, 'openProfit' => $liveOpen, 'livePx' => $tPx];
        };

        $changed = false;
        // 1. Per-bot live drawdown limit (checks intrabar ticker price!)
        if ($g['max_bot_dd_pct'] > 0.0) {
            foreach ($bots as $b) {
                if ($b['status'] !== 'running' && empty($b['snapshot']['openTrades'])) {
                    continue;
                }
                $lv = $liveBotView($b);
                $cap = $lv['cap'];
                $eq = $lv['eq'];
                $botDd = ($cap > 0.0 && $eq < $cap) ? (($cap - $eq) / $cap * 100.0) : 0.0;
                if ($botDd >= $g['max_bot_dd_pct']) {
                    if ($g['auto_action'] === 'alert_only' && $g['last_triggered_at'] !== null && (time() - $g['last_triggered_at']) < 600) {
                        continue;
                    }
                    $msg = "Авто-стоп «{$b['name']}»: просадка -" . number_format($botDd, 2, '.', '') . "% ≥ лимита {$g['max_bot_dd_pct']}%";
                    if ($g['auto_action'] === 'kill_all') {
                        self::action($uid, (int) $b['id'], 'stop', ['reason' => $msg, 'price' => $lv['livePx'] > 0 ? $lv['livePx'] : null]);
                        $changed = true;
                    } elseif ($g['auto_action'] === 'pause_all' && $b['status'] === 'running') {
                        self::action($uid, (int) $b['id'], 'pause', ['reason' => $msg]);
                        $changed = true;
                    }
                    self::recordGuardTrigger($uid, $g, $msg);
                    if ($g['notify_tg']) {
                        self::sendTg($uid, "🛑 АВТО-ЗАЩИТА БОТА (PMT)\n{$msg}");
                    }
                    $g = self::getGuard($uid);
                }
            }
        }

        if ($changed) {
            $bots = self::list($uid);
        }

        // 2. Portfolio live drawdown & 24h loss limit
        $totCap = 0.0;
        $totEq = 0.0;
        $runningCnt = 0;
        $openCnt = 0;
        $dailyPnl = 0.0;
        $dayCut = time() - 86400;
        $flatPrices = [];

        foreach ($bots as $b) {
            $snap = $b['snapshot'] ?? [];
            $lv = $liveBotView($b);
            $totCap += $lv['cap'];
            $totEq += $lv['eq'];
            if ($lv['livePx'] > 0.0) {
                $flatPrices[(string) $b['symbol']] = $lv['livePx'];
            }
            if ($b['status'] === 'running') {
                $runningCnt++;
            }
            $openCnt += count($snap['openTrades'] ?? []);
            $dailyPnl += $lv['openProfit'];
            foreach ($snap['trades'] ?? [] as $tr) {
                if ((int) ($tr['exitTime'] ?? 0) >= $dayCut) {
                    $dailyPnl += (float) ($tr['net'] ?? 0.0);
                }
            }
        }

        if ($runningCnt === 0 && $openCnt === 0) {
            return;
        }

        $portDd = ($totCap > 0.0 && $totEq < $totCap) ? (($totCap - $totEq) / $totCap * 100.0) : 0.0;
        $dailyLoss = $dailyPnl < 0.0 ? -$dailyPnl : 0.0;

        $ddHit = $g['max_portfolio_dd_pct'] > 0.0 && $portDd >= $g['max_portfolio_dd_pct'];
        $dayHit = $g['max_daily_loss_usd'] > 0.0 && $dailyLoss >= $g['max_daily_loss_usd'];
        if (!$ddHit && !$dayHit) {
            return;
        }
        if ($g['auto_action'] === 'alert_only' && $g['last_triggered_at'] !== null && (time() - $g['last_triggered_at']) < 600) {
            return;
        }

        $reasons = [];
        if ($ddHit) {
            $reasons[] = "просадка портфеля -" . number_format($portDd, 2, '.', '') . "% (лимит {$g['max_portfolio_dd_pct']}%)";
        }
        if ($dayHit) {
            $reasons[] = "убыток за 24ч -$" . number_format($dailyLoss, 2, '.', '') . " (лимит \${$g['max_daily_loss_usd']})";
        }
        $msg = 'Авто-защита портфеля: ' . implode(', ', $reasons);

        if ($g['auto_action'] === 'kill_all' || $g['auto_action'] === 'pause_all') {
            self::emergency($uid, [
                'action' => $g['auto_action'],
                'reason' => $msg,
                'prices' => $flatPrices,
                '_from_guard' => true,
            ]);
        }
        self::recordGuardTrigger($uid, $g, $msg);
        if ($g['notify_tg']) {
            self::sendTg($uid, "🚨 АВТО-ЗАЩИТА ПОРТФЕЛЯ (PMT)\n{$msg}\nДействие: " . ($g['auto_action'] === 'kill_all' ? 'Закрыты все позиции и боты остановлены' : ($g['auto_action'] === 'pause_all' ? 'Боты поставлены на паузу' : 'Только оповещение')));
        }
    }

    private static function recordGuardTrigger(int $uid, array $g, string $msg): void
    {
        $now = time();
        $msg = mb_substr($msg, 0, 480);
        Db::pdo()->prepare(
            'INSERT INTO paper_bot_guards (user_id, enabled, max_portfolio_dd_pct, max_bot_dd_pct, max_daily_loss_usd, auto_action, notify_tg, notify_trades, last_triggered_at, last_trigger_msg)
             VALUES (?,?,?,?,?,?,?,?,?,?)
             ON DUPLICATE KEY UPDATE last_triggered_at=VALUES(last_triggered_at), last_trigger_msg=VALUES(last_trigger_msg)'
        )->execute([
            $uid,
            $g['enabled'] ? 1 : 0,
            $g['max_portfolio_dd_pct'],
            $g['max_bot_dd_pct'],
            $g['max_daily_loss_usd'],
            $g['auto_action'],
            $g['notify_tg'] ? 1 : 0,
            $g['notify_trades'] ? 1 : 0,
            $now,
            $msg,
        ]);
    }

    private static function notifyTradeChanges(int $uid, array $row, array $prevSnap, array $newSnap): void
    {
        $g = self::getGuard($uid);
        if (!$g['notify_tg'] || !$g['notify_trades']) {
            return;
        }
        $name = (string) $row['name'];
        $sym = (string) $row['symbol'];

        $prevClosed = $prevSnap['trades'] ?? [];
        $newClosed = $newSnap['trades'] ?? [];
        if (count($newClosed) > count($prevClosed)) {
            $added = array_slice($newClosed, count($prevClosed));
            foreach ($added as $t) {
                $net = (float) ($t['net'] ?? 0.0);
                $icon = $net >= 0 ? '✅' : '🔻';
                $dirLbl = ((int) ($t['dir'] ?? 1)) > 0 ? 'LONG' : 'SHORT';
                $sign = $net >= 0 ? '+' : '-';
                $txt = "{$icon} Закрыта сделка · {$name}\n{$sym} {$dirLbl} (" . self::ruEntryLabel((string) ($t['id'] ?? ''), (int) ($t['dir'] ?? 1)) . ")\nВыход: " . ($t['exitPrice'] ?? '') . " (" . ($t['exitComment'] ?? 'Закрытие') . ")\nP&L: {$sign}$" . number_format(abs($net), 2, '.', '');
                self::sendTg($uid, $txt);
            }
        }

        $prevKeys = [];
        foreach ($prevSnap['openTrades'] ?? [] as $o) {
            $prevKeys[((string) ($o['id'] ?? '')) . '@' . ((int) ($o['time'] ?? 0))] = true;
        }
        foreach ($newSnap['openTrades'] ?? [] as $o) {
            $k = ((string) ($o['id'] ?? '')) . '@' . ((int) ($o['time'] ?? 0));
            if (!isset($prevKeys[$k])) {
                $dirLbl = ((int) ($o['dir'] ?? 1)) > 0 ? 'LONG' : 'SHORT';
                $tag = self::ruEntryLabel((string) ($o['id'] ?? ''), (int) ($o['dir'] ?? 1));
                $txt = "📈 Новая позиция · {$name}\n{$sym} {$dirLbl} ({$tag})\nЦена входа: " . ($o['price'] ?? '') . " · Объём: " . number_format((float) ($o['qty'] ?? 0), 4, '.', '');
                self::sendTg($uid, $txt);
            }
        }
    }

    /** @return array{token:string,chat:string,proxy:string}|null */
    private static function tgConfig(int $uid): ?array
    {
        $st = Db::pdo()->prepare('SELECT telegram_token, telegram_chat, tg_proxy FROM user_notify WHERE user_id=?');
        $st->execute([$uid]);
        $s = $st->fetch() ?: [];
        $dbTok = Crypto::decrypt($s['telegram_token'] ?? null);
        $tok = $dbTok !== '' ? $dbTok : (string) Env::get('TELEGRAM_BOT_TOKEN', '');
        $chat = !empty($s['telegram_chat']) ? (string) $s['telegram_chat'] : (string) Env::get('TELEGRAM_CHAT_ID', '');
        if ($tok === '' || $chat === '') {
            return null;
        }
        $dbProxy = Crypto::decrypt($s['tg_proxy'] ?? null);
        $proxy = $dbProxy !== '' ? $dbProxy : (string) Env::get('TELEGRAM_PROXY', '');
        return ['token' => $tok, 'chat' => $chat, 'proxy' => $proxy];
    }

    private static function sendTg(int $uid, string $text): bool
    {
        try {
            $cfg = self::tgConfig($uid);
            if ($cfg === null) {
                return false;
            }
            $r = Tg::call($cfg['token'], 'sendMessage', ['chat_id' => $cfg['chat'], 'text' => $text], $cfg['proxy'], 6);
            return (bool) ($r['ok'] ?? false);
        } catch (\Throwable $e) {
            error_log('[pmt-bots] tg notify error: ' . $e->getMessage());
            return false;
        }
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
            'events' => array_slice(array_values(array_filter(
                self::decodeEvents($r['manual_events_json'] ?? null),
                static fn(array $e): bool => ($e['type'] ?? '') !== 'block'
            )), -40),
        ];
    }
}

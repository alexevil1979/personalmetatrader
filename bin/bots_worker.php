<?php
declare(strict_types=1);

// 24/7 paper-trading bots worker: re-evaluates all running bots every 30-55s using fresh Bybit candles
// and persists snapshots into MySQL (paper_bots.snapshot_json). Runs as systemd service: deploy/pmt-bots.service.

require dirname(__DIR__) . '/src/bootstrap.php';

use PMT\Core\Db;
use PMT\Core\PaperBots;

const BOTS_LOOP_SLEEP_SEC = 30;
const BOTS_REFRESH_AGE_SEC = 50;

error_log('[pmt-bots] worker started');

while (true) {
    $t0 = microtime(true);
    try {
        Db::ensureAlive();
        PaperBots::refreshAllDue(BOTS_REFRESH_AGE_SEC);
        PaperBots::checkAllGuards();
    } catch (Throwable $e) {
        $msg = $e->getMessage();
        if (stripos($msg, 'gone away') !== false || stripos($msg, 'Lost connection') !== false || str_contains($msg, '2006') || str_contains($msg, '2013')) {
            Db::reset();
            error_log('[pmt-bots] mysql connection lost, resetting PDO: ' . $msg);
        } else {
            error_log('[pmt-bots] loop error: ' . $msg);
        }
    }
    $spent = (int) round(microtime(true) - $t0);
    sleep(max(5, BOTS_LOOP_SLEEP_SEC - $spent));
}

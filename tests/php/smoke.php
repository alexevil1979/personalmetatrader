<?php
declare(strict_types=1);

// PHP syntax lint + core unit smoke tests (no DB required).
if (PHP_SAPI !== 'cli') {
    exit(1);
}

$root = dirname(__DIR__, 2);
require $root . '/src/bootstrap.php';

use PMT\Bybit\Client;
use PMT\Bybit\HistorySync;
use PMT\Bybit\Market;
use PMT\Core\Alerts;
use PMT\Core\Crypto;
use PMT\Core\Env;
use PMT\Core\IndicatorSignals;
use PMT\Core\Paper;
use PMT\Core\Tg;

function assertSameVal(mixed $expected, mixed $actual, string $label): void
{
    if ($expected !== $actual) {
        fwrite(STDERR, "FAIL [$label]: expected " . var_export($expected, true) . ", got " . var_export($actual, true) . "\n");
        exit(1);
    }
}

function assertThrows(callable $fn, string $label): void
{
    try {
        $fn();
    } catch (Throwable) {
        return;
    }
    fwrite(STDERR, "FAIL [$label]: expected exception\n");
    exit(1);
}

// 1. PHP syntax check across all PHP files
$it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($root));
$linted = 0;
foreach ($it as $file) {
    /** @var SplFileInfo $file */
    if (!$file->isFile() || $file->getExtension() !== 'php') {
        continue;
    }
    $path = $file->getPathname();
    if (str_contains($path, DIRECTORY_SEPARATOR . '.git' . DIRECTORY_SEPARATOR)) {
        continue;
    }
    $cmd = escapeshellarg(PHP_BINARY) . ' -l ' . escapeshellarg($path) . ' 2>&1';
    exec($cmd, $out, $rc);
    if ($rc !== 0) {
        fwrite(STDERR, "LINT FAIL [$path]:\n" . implode("\n", $out) . "\n");
        exit(1);
    }
    $linted++;
}
echo "OK php -l ($linted files)\n";

// 2. Crypto tests (secretbox + legacy plaintext fallback + mask)
Env::set('APP_KEY', base64_encode(random_bytes(32)));
$secret = '123456789:AABBCCDDEEFFggHHiiJJkkLLmmNNooPPqq';
if (extension_loaded('sodium')) {
    $enc = Crypto::encrypt($secret);
    assertSameVal(true, str_starts_with($enc, 'enc:v1:'), 'crypto prefix');
    assertSameVal($secret, Crypto::decrypt($enc), 'crypto roundtrip');
    assertSameVal('', Crypto::encrypt(''), 'crypto empty encrypt');
    echo "OK Crypto (sodium)\n";
} else {
    echo "SKIP Crypto encrypt/decrypt (sodium ext not loaded in local PHP)\n";
}
assertSameVal('', Crypto::decrypt(''), 'crypto empty decrypt');
assertSameVal('', Crypto::decrypt(null), 'crypto null decrypt');
assertSameVal('legacy-plain-token', Crypto::decrypt('legacy-plain-token'), 'crypto legacy fallback');
assertSameVal('1234••••PPqq', Crypto::mask($secret), 'crypto mask');
assertSameVal('••••', Crypto::mask('short'), 'crypto mask short');
assertSameVal('', Crypto::mask(''), 'crypto mask empty');
echo "OK Crypto mask/fallback\n";

// 3. Tg::proxyOpts tests
assertSameVal([], Tg::proxyOpts(''), 'tg proxy empty');
$p1 = Tg::proxyOpts('socks5://user:p%40ss@127.0.0.1:1080');
assertSameVal(true, is_array($p1) && $p1[CURLOPT_PROXY] === '127.0.0.1:1080' && $p1[CURLOPT_PROXYUSERPWD] === 'user:p@ss', 'tg proxy socks5 auth');
assertSameVal(null, Tg::proxyOpts('ftp://127.0.0.1:21'), 'tg proxy invalid scheme');
assertSameVal(null, Tg::proxyOpts('http://no-port'), 'tg proxy missing port');
echo "OK Tg::proxyOpts\n";

// 4. Market input validation tests
assertSameVal('linear', Market::checkCategory('linear'), 'market cat');
assertSameVal('BTCUSDT', Market::checkSymbol('BTCUSDT'), 'market sym');
assertSameVal('240', Market::checkTf('240'), 'market tf');
assertThrows(static fn() => Market::checkCategory('futures'), 'market bad cat');
assertThrows(static fn() => Market::checkSymbol('btc-usdt'), 'market bad sym');
assertThrows(static fn() => Market::checkTf('999'), 'market bad tf');
echo "OK Market validation\n";

// 5. Alerts SSRF webhook validation & message formatting
assertSameVal(null, Alerts::validateWebhook(''), 'alerts empty webhook');
assertSameVal('https://8.8.8.8/hook', Alerts::validateWebhook('https://8.8.8.8/hook'), 'alerts public IP webhook');
assertThrows(static fn() => Alerts::validateWebhook('http://127.0.0.1/hook'), 'alerts block loopback');
assertThrows(static fn() => Alerts::validateWebhook('http://192.168.1.152/hook'), 'alerts block LAN');
assertThrows(static fn() => Alerts::validateWebhook('http://10.0.0.1/hook'), 'alerts block 10.x');
assertThrows(static fn() => Alerts::validateWebhook('http://169.254.169.254/latest'), 'alerts block metadata IP');
assertThrows(static fn() => Alerts::validateWebhook('http://localhost/hook'), 'alerts block localhost');
assertThrows(static fn() => Alerts::validateWebhook('ftp://8.8.8.8/hook'), 'alerts block ftp');
assertSameVal('BTCUSDT: 95000 (Breakout)', Alerts::formatMessage('{{ticker}}: {{price}} ({{name}})', ['symbol' => 'BTCUSDT', 'price' => '95000', 'name' => 'Breakout']), 'alerts formatMessage');
echo "OK Alerts validation\n";

// 6. Paper trading PnL calculation unit tests
$pLong = Paper::calcPnl('long', 100.0, 110.0, 2.0, 0.1);
assertSameVal(true, abs($pLong['gross'] - 20.0) < 1e-9 && abs($pLong['commission'] - 0.22) < 1e-9 && abs($pLong['net'] - 19.78) < 1e-9, 'paper long profit');
$pShort = Paper::calcPnl('short', 200.0, 180.0, 1.5, 0.055);
assertSameVal(true, abs($pShort['gross'] - 30.0) < 1e-9 && abs($pShort['net'] - (30.0 - 0.1485)) < 1e-9, 'paper short profit');
echo "OK Paper::calcPnl\n";

// 7. Bybit HMAC-SHA256 signature determinism
$sig = Client::buildSign('1700000000000', 'mykey', '5000', 'accountType=UNIFIED', 'mysecret');
assertSameVal(hash_hmac('sha256', '1700000000000mykey5000accountType=UNIFIED', 'mysecret'), $sig, 'bybit buildSign');
echo "OK Bybit::buildSign\n";

// 8. HistorySync timeframe coverage & disk guardrails
assertSameVal(true, HistorySync::minFreeGb() >= 5.0, 'history minFreeGb');
assertSameVal(true, HistorySync::freeDiskGb(__DIR__) > 0.0, 'history freeDiskGb');
assertSameVal(count(Market::TF), count(Market::HIGH_TFS) + count(Market::LOW_TFS), 'market tf partition');
foreach (HistorySync::EXCHANGE_TFS as $htf) {
    assertSameVal($htf, Market::checkTf($htf), 'exchange tf valid ' . $htf);
}
foreach (HistorySync::DEFAULT_WATCH as $wsym) {
    assertSameVal($wsym, Market::checkSymbol($wsym), 'default watch valid ' . $wsym);
}
echo "OK HistorySync\n";

// 9. IndicatorSignals extraction, deduplication, formatting & pane collection
$res = [
    'ok' => true,
    'times' => [1000, 4600, 8200],
    'labels' => [
        ['x' => 1, 'y' => 60100.5, 'text' => '▼', 'xloc' => 'bar_index', 'style' => 'label_down', 'tooltip' => 'Ретест MA'],
        ['x' => 2, 'y' => 59800.0, 'text' => '▲', 'xloc' => 'bar_index', 'style' => 'label_up'],
        ['x' => 2, 'y' => 59810.0, 'text' => 'BUY', 'xloc' => 'bar_index', 'style' => 'label_up'],
        ['x' => 8200000, 'y' => 59800.0, 'text' => '▲', 'xloc' => 'bar_time', 'style' => 'label_up'],
    ],
    'shapes' => [
        ['bar' => 0, 'style' => 'triangleup', 'text' => ''],
        ['bar' => 2, 'style' => 'triangleup', 'text' => '▲'],
        ['bar' => 1, 'style' => 'triangledown', 'text' => ''],
    ],
    'alerts' => [
        ['bar' => 2, 'message' => 'Custom Alert'],
    ],
];
$s0 = IndicatorSignals::extractBarSignals($res, 1000);
assertSameVal(1, count($s0), 'bar 1000 blank triangleup shape');
assertSameVal('up', $s0[0]['dir'], 'bar 1000 up');
$s2 = IndicatorSignals::extractBarSignals($res, 8200);
assertSameVal(2, count($s2), 'bar 8200 deduped signals (up + alert)');
assertSameVal('up', $s2[0]['dir'], 'bar 8200 up');
assertSameVal('alert', $s2[1]['dir'], 'bar 8200 alert');
$s1 = IndicatorSignals::extractBarSignals($res, 4600);
assertSameVal(2, count($s1), 'bar 4600 keeps distinct note from label tooltip');
assertSameVal('down', $s1[0]['dir'], 'bar 4600 down');
assertSameVal('Ретест MA', $s1[0]['note'] ?? '', 'bar 4600 note');
$msg = IndicatorSignals::formatTelegramMessage('BTCUSDT', '60', 'Nadaraya-Watson Envelope [LuxAlgo]', $s2[0], 59950.25, 8200);
assertSameVal(true, str_contains($msg, 'BTCUSDT (H1)') && str_contains($msg, 'ВВЕРХ (▲)') && str_contains($msg, '59 950.25'), 'formatTelegramMessage');
$msgNote = IndicatorSignals::formatTelegramMessage('BTCUSDT', '5', 'MA Cross', $s1[0], 60100.5, 4600);
assertSameVal(true, str_contains($msgNote, 'ВНИЗ (▼) · Ретест MA'), 'formatTelegramMessage with note');
$subs = IndicatorSignals::collectUserIndicators([
    'panes' => [
        ['category' => 'linear', 'symbol' => 'BTCUSDT', 'tf' => '60', 'indicators' => [
            ['type' => 'rsi'],
            ['type' => 'mql', 'scriptId' => 13, 'name' => 'NWE', 'visible' => true, 'params' => ['h' => 8]],
            ['type' => 'mql', 'scriptId' => 12, 'name' => 'Hidden', 'visible' => false, 'params' => []],
        ]],
        ['category' => 'linear', 'symbol' => 'BTCUSDT', 'tf' => '60', 'indicators' => [
            ['type' => 'mql', 'scriptId' => 13, 'name' => 'NWE dup', 'visible' => true, 'params' => ['h' => 8]],
        ]],
    ],
]);
assertSameVal(1, count($subs), 'collectUserIndicators dedupes and filters hidden');
assertSameVal('M5', IndicatorSignals::tfLabel('5'), 'tfLabel M5');
assertSameVal('H1', IndicatorSignals::tfLabel('60'), 'tfLabel H1');
assertSameVal('D1', IndicatorSignals::tfLabel('D'), 'tfLabel D1');
echo "OK IndicatorSignals\n";

echo "ALL PHP SMOKE TESTS PASSED\n";

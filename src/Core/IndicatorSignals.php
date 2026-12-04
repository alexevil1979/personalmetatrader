<?php
declare(strict_types=1);

namespace PMT\Core;

use PMT\Bybit\Market;

/** Extracts closed-bar triangle & alert signals from Pine/MQL results and collects active chart indicators. */
final class IndicatorSignals
{
    public const TF_LABELS = [
        '1' => 'M1', '3' => 'M3', '5' => 'M5', '15' => 'M15', '30' => 'M30',
        '60' => 'H1', '120' => 'H2', '240' => 'H4', '360' => 'H6', '720' => 'H12',
        'D' => 'D1', 'W' => 'W1', 'M' => 'MN',
    ];

    public static function tfLabel(string $tf): string
    {
        return self::TF_LABELS[$tf] ?? $tf;
    }

    /**
     * Collect unique visible custom scripts (`type === 'mql'`) configured across a user's panes.
     *
     * @return array<int, array{key:string,category:string,symbol:string,tf:string,scriptId:int,name:string,params:array}>
     */
    public static function collectUserIndicators(array $settings): array
    {
        $out = [];
        foreach ($settings['panes'] ?? [] as $pane) {
            if (!is_array($pane)) {
                continue;
            }
            $cat = (string) ($pane['category'] ?? 'linear');
            $sym = (string) ($pane['symbol'] ?? '');
            $tf = (string) ($pane['tf'] ?? '60');
            if (!in_array($cat, Market::CATEGORIES, true) || !preg_match('/^[A-Z0-9]{2,30}$/', $sym) || !array_key_exists($tf, Market::TF)) {
                continue;
            }
            foreach ($pane['indicators'] ?? [] as $inst) {
                if (!is_array($inst) || ($inst['type'] ?? '') !== 'mql' || ($inst['visible'] ?? true) === false) {
                    continue;
                }
                $scriptId = (int) ($inst['scriptId'] ?? 0);
                if ($scriptId <= 0) {
                    continue;
                }
                $params = is_array($inst['params'] ?? null) ? $inst['params'] : [];
                ksort($params);
                $paramHash = substr(sha1((string) json_encode($params)), 0, 8);
                $key = "{$cat}|{$sym}|{$tf}|{$scriptId}|{$paramHash}";
                if (isset($out[$key])) {
                    continue;
                }
                $out[$key] = [
                    'key' => $key,
                    'category' => $cat,
                    'symbol' => $sym,
                    'tf' => $tf,
                    'scriptId' => $scriptId,
                    'name' => (string) ($inst['name'] ?? ('Script #' . $scriptId)),
                    'params' => $params,
                ];
            }
        }
        return array_values($out);
    }

    /**
     * Extract triangle signals (▲ / ▼, triangleup / triangledown) and script alert() events on exact $targetBarTime.
     *
     * @return array<int, array{dir:string,text:string,price:?float}>
     */
    public static function extractBarSignals(array $res, int $targetBarTime): array
    {
        if (empty($res['ok']) || empty($res['times']) || !is_array($res['times'])) {
            return [];
        }
        $idx = null;
        foreach ($res['times'] as $i => $t) {
            if ((int) $t === $targetBarTime) {
                $idx = (int) $i;
                break;
            }
        }
        if ($idx === null) {
            return [];
        }

        $signals = [];
        $seen = [];
        $push = static function (string $dir, string $text, ?float $price, string $note = '') use (&$signals, &$seen): void {
            $k = $dir . '|' . $text . '|' . $note;
            if (isset($seen[$k])) {
                return;
            }
            $seen[$k] = true;
            $item = ['dir' => $dir, 'text' => $text, 'price' => $price];
            if ($note !== '') {
                $item['note'] = $note;
            }
            $signals[] = $item;
        };

        foreach ($res['labels'] ?? [] as $lb) {
            if (!is_array($lb)) {
                continue;
            }
            $xloc = (string) ($lb['xloc'] ?? 'bar_index');
            $x = $lb['x'] ?? null;
            if ($x === null || !is_numeric($x)) {
                continue;
            }
            $match = $xloc === 'bar_time'
                ? (intdiv((int) $x, 1000) === $targetBarTime)
                : ((int) $x === $idx);
            if (!$match) {
                continue;
            }
            $txt = trim((string) ($lb['text'] ?? ''));
            $style = strtolower((string) ($lb['style'] ?? ''));
            $hasUp = str_contains($txt, '▲') || $style === 'triangleup';
            $hasDn = str_contains($txt, '▼') || $style === 'triangledown';
            $px = isset($lb['y']) && is_numeric($lb['y']) ? (float) $lb['y'] : null;
            $note = trim((string) ($lb['tooltip'] ?? ''));
            if ($hasUp && !$hasDn) {
                $push('up', $txt !== '' ? $txt : '▲', $px, $note);
            } elseif ($hasDn && !$hasUp) {
                $push('down', $txt !== '' ? $txt : '▼', $px, $note);
            }
        }

        foreach ($res['shapes'] ?? [] as $sh) {
            if (!is_array($sh) || (int) ($sh['bar'] ?? -1) !== $idx) {
                continue;
            }
            $txt = trim((string) ($sh['text'] ?? ''));
            $style = strtolower((string) ($sh['style'] ?? ''));
            if ($style === 'triangleup' || (str_contains($txt, '▲') && !str_contains($txt, '▼'))) {
                $push('up', $txt !== '' ? $txt : '▲', null);
            } elseif ($style === 'triangledown' || (str_contains($txt, '▼') && !str_contains($txt, '▲'))) {
                $push('down', $txt !== '' ? $txt : '▼', null);
            }
        }

        foreach ($res['alerts'] ?? [] as $al) {
            if (!is_array($al) || (int) ($al['bar'] ?? -1) !== $idx) {
                continue;
            }
            $msg = trim((string) ($al['message'] ?? ($al['title'] ?? '')));
            if ($msg !== '') {
                $push('alert', $msg, null);
            }
        }

        return $signals;
    }

    public static function formatTelegramMessage(string $symbol, string $tf, string $indicatorName, array $sig, ?float $closePrice, int $barTime): string
    {
        $tfLbl = self::tfLabel($tf);
        $dir = (string) ($sig['dir'] ?? '');
        $icon = $dir === 'up' ? '🟢 ▲' : ($dir === 'down' ? '🔴 ▼' : '🔔');
        $note = trim((string) ($sig['note'] ?? ''));
        $noteSfx = $note !== '' ? ' · ' . $note : '';
        $kind = $dir === 'up'
            ? 'Сигнал: ВВЕРХ (▲)' . $noteSfx
            : ($dir === 'down' ? 'Сигнал: ВНИЗ (▼)' . $noteSfx : 'Сигнал: ' . (string) ($sig['text'] ?? 'Alert'));

        $fmtPx = static fn(?float $v): string => $v === null ? '—' : rtrim(rtrim(number_format($v, 8, '.', ' '), '0'), '.');
        $px = $closePrice ?? ($sig['price'] ?? null);
        $barStr = gmdate('Y-m-d H:i', $barTime) . ' UTC';

        return "{$icon} {$symbol} ({$tfLbl}) · {$indicatorName}\n{$kind}\nЦена закрытия: " . $fmtPx($px) . "\nСвеча: {$barStr}";
    }
}

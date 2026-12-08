// Every amount on screen goes through here, so it always says which money it is: test dollars are shown as
// dollars; practice coins (CKB) show their dollar value at the market price the server states, marked "≈".

import { coinInfo, coins, SCREEN_COIN, usd, usdOf } from '@/lib/format';
import { UNITS_PER_COIN, type CoinId } from '@/lib/contract';

interface MoneyProps {
  /** In the coin's smallest unit (1 coin = 100,000,000 units). */
  units: number;
  /** Dollars per whole coin. Null hides the dollar part (never guessed). Ignored for a dollar coin. */
  rate: number | null | undefined;
  /** The coin the amount is in. Default: the coin this site pays in. */
  coin?: CoinId;
  /** "long": names the money. "short": number only, where the row already says which money. */
  unit?: 'long' | 'short' | 'none';
  /** Show "+": money arriving. */
  plus?: boolean;
  className?: string;
  usdClassName?: string;
}

export function Money({ units, rate, coin, unit = 'long', plus = false, className = '', usdClassName = 'text-ink-3' }: MoneyProps) {
  const c = coinInfo(coin);
  if (c.usdPerCoin === 1) {
    return (
      <span className={`whitespace-nowrap ${className}`}>
        <span className="font-mono tabular-nums">
          {plus && '+'}
          {usd(units / UNITS_PER_COIN)}
        </span>
        {unit === 'long' && <span className={`font-normal ${usdClassName}`}> in {c.words}</span>}
      </span>
    );
  }
  const one = units === UNITS_PER_COIN;
  const words = one ? c.words.replace(/s$/, '') : c.words;
  const word = unit === 'none' ? '' : unit === 'long' ? ` ${words}` : ` ${c.symbol}`;
  return (
    <span className={`whitespace-nowrap ${className}`}>
      <span className="font-mono tabular-nums">
        {plus && '+'}
        {coins(units)}
      </span>
      {word}
      {rate != null && c.id === SCREEN_COIN.id && (
        <span className={`font-normal ${usdClassName}`}>
          {' '}
          ≈ <span className="font-mono tabular-nums">{usdOf(units, rate)}</span>
        </span>
      )}
    </span>
  );
}

// Every amount on screen goes through here, so practice money is always labelled as practice money
// and the demo dollar value is always marked "demo".

import { coins, demoUsd } from '@/lib/format';
import { SHANNONS_PER_CKB } from '@/lib/contract';

interface MoneyProps {
  shannons: number;
  /** Demo dollars per practice coin, from the server. Null hides the dollar part (never guessed). */
  rate: number | null | undefined;
  /** "long": 3 practice coins. "short": 3 coins (only where the bar or row already says practice money). */
  unit?: 'long' | 'short' | 'none';
  /** Show "+": money arriving. */
  plus?: boolean;
  className?: string;
  usdClassName?: string;
}

export function Money({ shannons, rate, unit = 'long', plus = false, className = '', usdClassName = 'text-ink-3' }: MoneyProps) {
  const one = shannons === SHANNONS_PER_CKB;
  const word = unit === 'none' ? '' : unit === 'long' ? (one ? ' practice coin' : ' practice coins') : one ? ' coin' : ' coins';
  return (
    <span className={`whitespace-nowrap ${className}`}>
      <span className="font-mono tabular-nums">
        {plus && '+'}
        {coins(shannons)}
      </span>
      {word}
      {rate != null && (
        <span className={`font-normal ${usdClassName}`}>
          {' '}
          ≈ <span className="font-mono tabular-nums">{demoUsd(shannons, rate)}</span> demo
        </span>
      )}
    </span>
  );
}

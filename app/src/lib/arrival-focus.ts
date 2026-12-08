// Puts keyboard focus on a screen's main button, so Enter carries a keyboard user onward, without moving the page.
// React's autoFocus scrolls to the button: on a phone that put the title and any warning out of sight on arrival.

import { useCallback } from 'react';

export function useArrivalFocus() {
  return useCallback((button: HTMLButtonElement | null) => {
    button?.focus({ preventScroll: true });
  }, []);
}

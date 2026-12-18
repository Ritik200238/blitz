'use client';
// Light or dark. Kept in this browser; until it is pressed, the device's own setting is followed.

export function ThemeToggle() {
  const flip = () => {
    const root = document.documentElement;
    const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
    root.dataset.theme = next;
    try {
      localStorage.setItem('blitz.theme', next);
    } catch {
      /* storage blocked: the choice lasts as long as this page */
    }
  };
  return (
    <button type="button" onClick={flip} aria-label="Switch between light and dark" title="Light or dark" className="grid size-11 shrink-0 place-items-center rounded-full hover:bg-sunk">
      <svg viewBox="0 0 24 24" className="size-5" aria-hidden="true">
        <circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" strokeWidth="2" />
        <path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" />
      </svg>
    </button>
  );
}

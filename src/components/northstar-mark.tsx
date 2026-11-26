/** Northstar Labs mark: an original four-point star over a directory-tree stroke. */
export function NorthstarMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" className={className} fill="none">
      <rect x="1" y="1" width="30" height="30" rx="7" className="fill-primary" />
      <path d="M16 5.5 18.4 13.6 26.5 16 18.4 18.4 16 26.5 13.6 18.4 5.5 16 13.6 13.6Z" className="fill-primary-foreground" />
      <circle cx="16" cy="16" r="2.2" className="fill-primary" />
    </svg>
  );
}

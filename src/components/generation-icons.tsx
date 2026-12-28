// Inline the supplied paths so the switch can inherit its active and inactive colors.
export function StudioIcon({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12.2 5.5H6.5a3 3 0 0 0-3 3v8a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-4.3" />
      <path d="M10 9.6L14.6 12.5L10 15.4V9.6Z" />
      <path d="M18.5 2L19.45 4.55L22 5.5L19.45 6.45L18.5 9L17.55 6.45L15 5.5L17.55 4.55L18.5 2Z" />
    </svg>
  );
}

export function PremiumIcon({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M6.5 4.5H17.5L21 9.5L12 20.5L3 9.5L6.5 4.5Z" />
      <path d="M3 9.5H21" />
      <path d="M6.5 4.5L8.5 9.5" />
      <path d="M17.5 4.5L15.5 9.5" />
      <path d="M12 4.5L8.5 9.5L12 20.5L15.5 9.5L12 4.5Z" stroke="var(--diamond-accent, #A3E635)" />
    </svg>
  );
}

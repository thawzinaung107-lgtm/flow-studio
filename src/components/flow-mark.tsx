export function FlowMark({ className = "size-8" }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} role="img" aria-label="Flow Studio">
      <rect width="32" height="32" rx="8" className="fill-primary" />
      <g className="fill-primary-foreground">
        <rect x="8" y="8" width="16" height="4.5" rx="2.25" />
        <rect x="8" y="15" width="10" height="4.5" rx="2.25" />
        <rect x="8" y="19.5" width="4.5" height="5" rx="2.25" />
        <circle cx="21.5" cy="22" r="3" />
      </g>
    </svg>
  );
}

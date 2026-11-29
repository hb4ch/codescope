export function Icon({ name }: { name: string }) {
  return <span className={`codicon codicon-${name}`} aria-hidden="true" />;
}

export function Logo() {
  return (
    <span className="brand-mark" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none">
        <path d="M5 5.2A2.2 2.2 0 0 1 7.2 3H19v14H7.2A2.2 2.2 0 0 0 5 19.2V5.2Z" />
        <path d="M5 19.2A2.2 2.2 0 0 1 7.2 17H19v4H7.2A2.2 2.2 0 0 1 5 19.2Z" />
        <path className="brand-spark" d="m13.7 6 .6 1.7 1.7.6-1.7.6-.6 1.7-.6-1.7-1.7-.6 1.7-.6.6-1.7Z" />
        <path d="M8.5 13.5h7" />
      </svg>
    </span>
  );
}

function getInitials(name: string): string {
  const parts = name
    .replace(/^Demo\s+/i, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ''}${parts[parts.length - 1]![0] ?? ''}`.toUpperCase();
}

export function MemberAvatar({ name, size = 'sm' }: { name: string; size?: 'xs' | 'sm' | 'md' }) {
  const dims = size === 'xs' ? 'w-5 h-5 text-[10px]' : size === 'md' ? 'w-8 h-8 text-xs' : 'w-6 h-6 text-[10px]';
  return (
    <span
      className={`inline-flex items-center justify-center shrink-0 font-semibold font-mono-tabular ${dims}`}
      style={{
        backgroundColor: 'var(--bg-subtle)',
        color: 'var(--ink-primary)',
        border: '1px solid var(--border-strong)',
        borderRadius: '4px',
      }}
      title={name}
      aria-hidden="true"
    >
      {getInitials(name)}
    </span>
  );
}

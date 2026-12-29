'use client';
import { useRef, useState } from 'react';
import { commitCanvasNumber } from '@/domain/canvas';

interface Props { label: string; value: number; min: number; max: number; disabled?: boolean; onCommit: (value: number) => void }
export function CanvasNumberField({ label, value, min, max, disabled, onCommit }: Props) {
  const [editing, setEditing] = useState(false);
  const [raw, setRaw] = useState('');
  const cancelled = useRef(false);
  return <label className="canvas-field">{label}
    <input aria-label={label} type="number" step="any" className="cadence-input w-full" value={editing ? raw : String(value)} min={min} max={max} disabled={disabled}
      onFocus={event => { cancelled.current = false; setRaw(String(value)); setEditing(true); event.currentTarget.select(); }}
      onChange={event => { setRaw(event.target.value); setEditing(true); }}
      onBlur={event => {
        if (!cancelled.current) {
          const next = commitCanvasNumber(event.currentTarget.value, value, min, max);
          if (next !== value) onCommit(next);
        }
        setEditing(false); cancelled.current = false;
      }}
      onKeyDown={event => {
        if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancelled.current = true; event.currentTarget.blur(); }
      }}
    />
  </label>;
}

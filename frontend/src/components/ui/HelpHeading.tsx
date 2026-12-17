import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Info } from 'lucide-react';

type Props = {
  title: string;
  help?: string;
  as?: 'h1' | 'h2';
  id?: string;
  className?: string;
};

export function HelpHeading({ title, help, as: Tag = 'h2', id, className = 'section-title' }: Props) {
  const heading = <Tag className={className} id={id}>{title}</Tag>;
  if (!help) return heading;
  return <div className="help-heading">{heading}<HeadingInfo title={title} text={help} /></div>;
}

function HeadingInfo({ title, text }: { title: string; text: string }) {
  const id = useId();
  const anchor = useRef<HTMLSpanElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  const [mode, setMode] = useState<'hover' | 'focus' | 'pinned' | null>(null);
  const open = mode !== null;

  useLayoutEffect(() => {
    if (!open) return;
    const target = anchor.current!;
    const bubble = tip.current!;
    const position = () => {
      const rect = target.getBoundingClientRect();
      const { clientWidth, clientHeight } = document.documentElement;
      if (rect.bottom < 0 || rect.top > clientHeight) { setMode(null); return; }
      const left = Math.min(rect.left, clientWidth - bubble.offsetWidth - 12);
      const above = rect.top - bubble.offsetHeight;
      const top = rect.bottom + bubble.offsetHeight > clientHeight - 12 && above >= 12 ? above : rect.bottom;
      bubble.style.left = Math.max(12, left) + 'px';
      bubble.style.top = Math.max(12, Math.min(top, clientHeight - bubble.offsetHeight - 12)) + 'px';
    };
    const dismiss = (event: PointerEvent) => {
      if (!target.contains(event.target as Node)) setMode(null);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setMode(null); };
    position();
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
      document.removeEventListener('pointerdown', dismiss, true);
      document.removeEventListener('keydown', escape);
    };
  }, [open, text]);

  return <span ref={anchor} className="heading-info"
    onPointerEnter={event => { if (event.pointerType === 'mouse') setMode(current => current || 'hover'); }}
    onPointerLeave={() => setMode(current => current === 'hover' ? null : current)}>
    <button type="button" aria-label={`Information om ${title}`} aria-describedby={id} aria-expanded={open}
      onFocus={event => { if (event.currentTarget.matches(':focus-visible')) setMode('focus'); }}
      onBlur={() => setMode(null)}
      onClick={() => setMode(current => current === 'pinned' || current === 'focus' ? null : 'pinned')}>
      <Info size={19} aria-hidden="true" />
    </button>
    <span ref={tip} id={id} role="tooltip" hidden={!open}>{text}</span>
  </span>;
}

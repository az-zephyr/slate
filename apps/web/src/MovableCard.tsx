import { type ReactNode, useLayoutEffect, useRef } from 'react';
import { isMobilePortraitViewport, type Point, placeCard } from './card-placement';

function isFlowOnlyViewport(): boolean {
  return typeof window !== 'undefined' && isMobilePortraitViewport(window.innerWidth);
}

export interface MovableCardProps {
  storageKey?: string;
  point?: Point | null;
  onPointChange?: (point: Point | null) => void;
  className?: string;
  floating?: boolean;
  children: ReactNode;
}

function applyPosition(el: HTMLDivElement, next: Point | null, floating: boolean) {
  if (isFlowOnlyViewport()) {
    el.style.left = '';
    el.style.top = '';
    if (!floating) el.style.zIndex = '';
    return;
  }
  const wall = el.parentElement!;
  const pos = next && placeCard(next, wall.clientWidth - el.offsetWidth);
  el.style.left = pos ? `${pos.x - Number(el.dataset.originX)}px` : '';
  el.style.top = pos ? `${pos.y - Number(el.dataset.originY)}px` : '';
  if (!floating) el.style.zIndex = pos ? '1' : '';
}

function syncLayout(el: HTMLDivElement, point: Point | null, floating: boolean) {
  el.style.left = '';
  el.style.top = '';
  el.dataset.originX = floating ? '0' : String(el.offsetLeft);
  el.dataset.originY = floating ? '0' : String(el.offsetTop);
  applyPosition(el, point, floating);
}

export function MovableCard({
  storageKey,
  point,
  onPointChange,
  className,
  floating = false,
  children,
}: MovableCardProps) {
  const slot = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  const saved = useRef<Point | null>(point ?? null);
  const controlled = point !== undefined;

  useLayoutEffect(() => {
    if (controlled) {
      saved.current = point ?? null;
    } else if (storageKey) {
      try {
        const value = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
        saved.current = Number.isFinite(value?.x) && Number.isFinite(value?.y) ? value : null;
      } catch (error) {
        console.warn(error);
      }
    }
  }, [storageKey, controlled, point]);

  useLayoutEffect(() => {
    const el = slot.current!;
    const wall = el.parentElement!;
    const relayout = () => {
      if (drag.current?.moved) return;
      syncLayout(el, saved.current, floating);
    };
    const observer = new ResizeObserver(relayout);
    observer.observe(wall);
    observer.observe(el);
    return () => observer.disconnect();
  }, [floating]);

  useLayoutEffect(() => {
    if (drag.current?.moved || !slot.current) return;
    syncLayout(slot.current, saved.current, floating);
  });

  function save(next: Point | null) {
    saved.current = next;
    if (slot.current) applyPosition(slot.current, next, floating);
    if (onPointChange) {
      onPointChange(next);
      return;
    }
    if (!storageKey) return;
    try {
      if (next) localStorage.setItem(storageKey, JSON.stringify(next));
      else localStorage.removeItem(storageKey);
    } catch (error) {
      console.warn(error);
    }
  }

  return (
    <div
      ref={slot}
      className={className}
      style={
        floating
          ? { position: 'absolute', gridColumn: '1 / 2', width: '100%', minWidth: 0 }
          : { position: 'relative', minWidth: 0 }
      }
      onPointerDown={e => {
        if (isFlowOnlyViewport()) return;
        const target = e.target as HTMLElement;
        const onTape = Boolean(target.closest('.card-tape-handle'));
        if (!e.isPrimary || e.button !== 0 || (!onTape && target.closest('button,a,input,textarea'))) return;
        if (e.pointerType === 'touch' && !onTape) return;
        const box = e.currentTarget.getBoundingClientRect();
        drag.current = { id: e.pointerId, x: e.clientX - box.left, y: e.clientY - box.top, moved: false };
      }}
      onPointerMove={e => {
        const d = drag.current;
        if (!d || d.id !== e.pointerId || !e.buttons) return;
        const el = e.currentTarget;
        const wall = el.parentElement!.getBoundingClientRect();
        const x = e.clientX - wall.left - d.x;
        const y = e.clientY - wall.top - d.y;
        const currentX = el.getBoundingClientRect().left - wall.left;
        const currentY = el.getBoundingClientRect().top - wall.top;
        if (!d.moved && Math.hypot(x - currentX, y - currentY) < 5) return;
        d.moved = true;
        el.setPointerCapture(e.pointerId);
        applyPosition(el, { x, y }, floating);
        el.style.zIndex = floating ? '6' : '3';
      }}
      onPointerCancel={() => {
        drag.current = null;
        if (floating && slot.current) slot.current.style.zIndex = '';
        if (slot.current) applyPosition(slot.current, saved.current, floating);
      }}
      onPointerUp={e => {
        if (drag.current?.moved) {
          const el = e.currentTarget;
          const wall = el.parentElement!.getBoundingClientRect();
          const box = el.getBoundingClientRect();
          const finalPoint = placeCard({ x: box.left - wall.left, y: box.top - wall.top }, wall.width - el.offsetWidth);
          if (floating) el.style.zIndex = '';
          save(finalPoint);
        }
        drag.current = null;
      }}
    >
      {children}
      <div
        className="card-tape-handle"
        aria-hidden="true"
        onClick={e => {
          e.stopPropagation();
        }}
      />
    </div>
  );
}

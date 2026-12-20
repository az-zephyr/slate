import { GripHorizontal } from 'lucide-react';
import { type ReactNode, useLayoutEffect, useRef } from 'react';
import { type Point, placeCard } from './card-placement';
import { useI18n } from './i18n';

export function MovableCard({ storageKey, children }: { storageKey: string; children: ReactNode }) {
  const { t } = useI18n();
  const slot = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  const saved = useRef<Point | null>(null);

  function renderPosition(point: Point | null) {
    const el = slot.current!;
    const wall = el.parentElement!;
    const pos = point && placeCard(point, wall.clientWidth - el.offsetWidth);
    el.style.left = pos ? pos.x - Number(el.dataset.originX) + 'px' : '';
    el.style.top = pos ? pos.y - Number(el.dataset.originY) + 'px' : '';
    el.style.zIndex = pos ? '1' : '';
  }

  useLayoutEffect(() => {
    const el = slot.current!;
    const wall = el.parentElement!;
    try {
      const value = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
      saved.current = Number.isFinite(value?.x) && Number.isFinite(value?.y) ? value : null;
    } catch (error) {
      console.warn(error);
    }
    function layout() {
      el.style.left = '';
      el.style.top = '';
      el.dataset.originX = String(el.offsetLeft);
      el.dataset.originY = String(el.offsetTop);
      renderPosition(saved.current);
    }
    layout();
    const observer = new ResizeObserver(layout);
    observer.observe(wall);
    observer.observe(el);
    return () => observer.disconnect();
  });

  function save(point: Point | null) {
    saved.current = point;
    renderPosition(point);
    try {
      if (point) localStorage.setItem(storageKey, JSON.stringify(point));
      else localStorage.removeItem(storageKey);
    } catch (error) {
      console.warn(error);
    }
  }
  const label = t('board.moveCard');
  return (
    <div
      ref={slot}
      style={{ position: 'relative', minWidth: 0 }}
      onPointerDown={e => {
        const target = e.target as HTMLElement;
        if (!e.isPrimary || e.button !== 0 || target.closest('button:not(.move-grip),a,input,textarea')) return;
        if (e.pointerType === 'touch' && !target.closest('.move-grip')) return;
        const box = e.currentTarget.getBoundingClientRect();
        drag.current = { id: e.pointerId, x: e.clientX - box.left, y: e.clientY - box.top, moved: false };
      }}
      onPointerMove={e => {
        const d = drag.current;
        if (!d || d.id !== e.pointerId || !e.buttons) return;
        const el = e.currentTarget;
        const wall = el.parentElement!.getBoundingClientRect();
        const x = e.clientX - wall.left - d.x,
          y = e.clientY - wall.top - d.y;
        if (!d.moved && Math.hypot(x - el.offsetLeft, y - el.offsetTop) < 5) return;
        d.moved = true;
        el.setPointerCapture(e.pointerId);
        renderPosition({ x, y });
        el.style.zIndex = '3';
      }}
      onPointerCancel={() => {
        drag.current = null;
        renderPosition(saved.current);
      }}
      onPointerUp={e => {
        if (drag.current?.moved) save({ x: e.currentTarget.offsetLeft, y: e.currentTarget.offsetTop });
        drag.current = null;
      }}
    >
      {children}
      <button
        type="button"
        className="move-grip"
        aria-label={label}
        title={label}
        style={{
          position: 'absolute',
          left: '50%',
          transform: 'translateX(-50%)',
          top: -6,
          cursor: 'grab',
          touchAction: 'none',
          background: 'transparent',
          border: 0,
          color: 'var(--ink-muted)',
          padding: '0 12px',
          zIndex: 4,
        }}
        onDoubleClick={() => save(null)}
        onKeyDown={e => {
          const el = slot.current!;
          const { offsetLeft: x, offsetTop: y } = el;
          if (e.key === 'Home') save(null);
          else if (e.key.startsWith('Arrow'))
            save(
              placeCard(
                {
                  x: x + 12 * (Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft')),
                  y: y + 12 * (Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp')),
                },
                el.parentElement!.clientWidth - el.offsetWidth,
              ),
            );
          else return;
          e.preventDefault();
        }}
      >
        <GripHorizontal size={16} />
      </button>
    </div>
  );
}

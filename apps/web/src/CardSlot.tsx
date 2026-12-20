import { Plus } from 'lucide-react';
import { type RefObject, useRef } from 'react';
import { type Point, placeCard } from './card-placement';
import { useI18n } from './i18n';

export function CardSlot({
  surface,
  onDrop,
}: {
  surface: RefObject<HTMLDivElement | null>;
  onDrop: (point: Point | null) => void;
}) {
  const { t } = useI18n();
  const start = useRef<Point | null>(null);
  const ghost = useRef<HTMLSpanElement>(null);
  const label = t('board.cardSlot');
  function cancel() {
    start.current = null;
    ghost.current!.hidden = true;
  }
  return (
    <>
      <button
        type="button"
        className="card-slot"
        title={label}
        aria-label={label}
        onClick={e => {
          if (e.detail === 0) onDrop(null);
        }}
        onKeyDown={e => {
          if (e.key === 'Escape') cancel();
        }}
        onPointerDown={e => {
          if (!e.isPrimary || e.button !== 0) return;
          e.currentTarget.focus();
          e.currentTarget.setPointerCapture(e.pointerId);
          start.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerMove={e => {
          const from = start.current;
          if (!from || !e.isPrimary) return;
          const preview = ghost.current!;
          if (preview.hidden && Math.hypot(e.clientX - from.x, e.clientY - from.y) < 5) return;
          preview.hidden = false;
          preview.style.left = `${e.clientX}px`;
          preview.style.top = `${e.clientY}px`;
        }}
        onPointerCancel={cancel}
        onLostPointerCapture={cancel}
        onPointerUp={e => {
          if (!start.current || !e.isPrimary) return;
          const clicked = ghost.current!.hidden;
          cancel();
          if (clicked) {
            onDrop(null);
            return;
          }
          const el = surface.current!;
          const box = el.getBoundingClientRect();
          const frame = el.parentElement!.getBoundingClientRect();
          const { clientX: x, clientY: y } = e;
          if (
            x < box.left ||
            x > box.right ||
            y < Math.max(box.top, frame.top) ||
            y > frame.bottom ||
            e.currentTarget.contains(document.elementFromPoint(x, y))
          )
            return;
          const width = el.querySelector('.card-wall-grid')?.firstElementChild?.getBoundingClientRect().width ?? 0;
          onDrop(placeCard({ x: x - box.left - 24, y: y - box.top - 20 }, box.width - width));
        }}
      >
        <Plus size={24} />
      </button>
      <span hidden ref={ghost} className="slot-preview" aria-hidden="true">
        <Plus />
      </span>
    </>
  );
}

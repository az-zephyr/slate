import { Plus } from 'lucide-react';
import { type RefObject, useEffect, useRef } from 'react';
import { getGrabOffset, isMobilePortraitViewport, type Point, placeCard, type Rect } from './card-placement';
import { useI18n } from './i18n';

const PREVIEW_SIZE = { width: 228, height: 122 };
const DRAG_THRESHOLD = 5;

function isInsideRect(x: number, y: number, rect: Rect) {
  return x >= rect.left && x <= rect.left + rect.width && y >= rect.top && y <= rect.top + rect.height;
}

function isValidDropPoint(x: number, y: number, slotRect: Rect, surfaceEl: HTMLDivElement | null) {
  if (!surfaceEl || isInsideRect(x, y, slotRect)) return false;
  const box = surfaceEl.getBoundingClientRect();
  const frame = surfaceEl.parentElement?.getBoundingClientRect() ?? box;
  return x >= box.left && x <= box.right && y >= Math.max(box.top, frame.top) && y <= frame.bottom;
}

export function CardSlot({
  surface,
  onDrop,
}: {
  surface: RefObject<HTMLDivElement | null>;
  onDrop: (point: Point | null) => void;
}) {
  const { t } = useI18n();
  const slotRef = useRef<HTMLButtonElement>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const previewCard = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    pointerId: number;
    start: Point;
    slotRect: Rect;
    offset: Point;
    dragging: boolean;
  } | null>(null);
  const label = t('board.cardSlot');
  const shortLabel = t('board.cardSlotShort');

  function cancel() {
    drag.current = null;
    if (slotRef.current) delete slotRef.current.dataset.dragging;
    if (ghost.current) {
      ghost.current.hidden = true;
      delete ghost.current.dataset.outside;
    }
    document.body.classList.remove('is-grabbing-card');
  }

  useEffect(() => {
    return () => {
      document.body.classList.remove('is-grabbing-card');
    };
  }, []);

  return (
    <>
      <button
        ref={slotRef}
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
          const rect = e.currentTarget.getBoundingClientRect();
          const slotRect: Rect = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
          const start = { x: e.clientX, y: e.clientY };
          drag.current = {
            pointerId: e.pointerId,
            start,
            slotRect,
            offset: getGrabOffset(start, slotRect, PREVIEW_SIZE),
            dragging: false,
          };
        }}
        onPointerMove={e => {
          if (typeof window !== 'undefined' && isMobilePortraitViewport(window.innerWidth)) return;
          const d = drag.current;
          if (!d || d.pointerId !== e.pointerId || !e.isPrimary) return;
          if (!d.dragging) {
            if (Math.hypot(e.clientX - d.start.x, e.clientY - d.start.y) < DRAG_THRESHOLD) return;
            d.dragging = true;
            if (slotRef.current) slotRef.current.dataset.dragging = 'true';
            if (previewCard.current) {
              previewCard.current.style.transformOrigin = `${d.offset.x}px ${d.offset.y}px`;
            }
            if (ghost.current) ghost.current.hidden = false;
            document.body.classList.add('is-grabbing-card');
          }
          const preview = ghost.current;
          if (!preview) return;
          preview.style.transform = `translate3d(${e.clientX - d.offset.x}px, ${e.clientY - d.offset.y}px, 0)`;
          preview.dataset.outside = isValidDropPoint(e.clientX, e.clientY, d.slotRect, surface.current)
            ? 'false'
            : 'true';
        }}
        onPointerCancel={cancel}
        onLostPointerCapture={cancel}
        onPointerUp={e => {
          const d = drag.current;
          if (!d || d.pointerId !== e.pointerId || !e.isPrimary) return;
          const { dragging, slotRect, offset } = d;
          cancel();
          if (!dragging) {
            onDrop(null);
            return;
          }
          const el = surface.current;
          if (!el || !isValidDropPoint(e.clientX, e.clientY, slotRect, el)) return;
          const box = el.getBoundingClientRect();
          const width =
            el.querySelector('.card-wall-grid')?.firstElementChild?.getBoundingClientRect().width ??
            Math.min(280, box.width);
          onDrop(
            placeCard({ x: e.clientX - box.left - offset.x, y: e.clientY - box.top - offset.y }, box.width - width),
          );
        }}
      >
        <span className="card-slot-sheet sheet-blue color-blue" aria-hidden="true" />
        <span className="card-slot-sheet sheet-green color-green" aria-hidden="true" />
        <span className="card-slot-sheet sheet-yellow color-yellow" aria-hidden="true" />
        <span className="card-slot-sheet top" aria-hidden="true">
          <span className="card-slot-tape" />
          <span className="card-slot-head">
            <span className="card-slot-badge">
              <Plus size={13} strokeWidth={2.6} />
            </span>
            <span className="card-slot-label">{shortLabel}</span>
          </span>
          <span className="card-slot-lines">
            <span />
            <span />
          </span>
          <span className="card-slot-mini-foot">
            <span className="card-slot-mini-tag" />
            <span className="card-slot-mini-cta" />
          </span>
        </span>
      </button>

      <div hidden ref={ghost} className="slot-preview" aria-hidden="true">
        <div ref={previewCard} className="slot-preview-card">
          <span className="slot-preview-tape" />
          <span className="slot-preview-title" />
          <span className="slot-preview-line" />
          <span className="slot-preview-line short" />
        </div>
      </div>
    </>
  );
}

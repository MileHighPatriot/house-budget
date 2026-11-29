import { useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';

interface Props<T> {
  items: T[];
  idOf: (item: T) => string;
  nameOf: (item: T) => string;
  /** Called on drop (or an arrow key) with the item's id and its new position. */
  onMove: (id: string, toIndex: number) => void;
  /** Renders a row. Put `handle` where the grip should sit. */
  render: (item: T, handle: ReactNode, index: number) => ReactNode;
  testId?: string;
}

interface Drag { id: string; from: number; over: number; dy: number; height: number }
const EDGE = 90; // px from the top or bottom where the page starts to scroll
const SPEED = 14;

/**
 * A list that can be reordered by dragging a row's handle. Dragging starts
 * only from the handle (which opts out of touch scrolling), so the rest of
 * the row scrolls the page as usual. Arrow keys on the handle move the row too.
 */
export function SortableList<T>({ items, idOf, nameOf, onMove, render, testId }: Props<T>) {
  const listRef = useRef<HTMLUListElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const live = useRef<Drag | null>(null);

  const start = (e: ReactPointerEvent<HTMLButtonElement>, id: string, from: number) => {
    if (e.button !== undefined && e.button > 0) return;
    const list = listRef.current;
    if (!list) return;
    e.preventDefault();
    const rows = [...list.children] as HTMLElement[];
    const rects = rows.map((el) => el.getBoundingClientRect());
    const startY = e.clientY;
    const startScroll = window.scrollY;
    let pointerY = e.clientY;
    let frame = 0;
    const set = (d: Drag | null) => { live.current = d; setDrag(d); };
    set({ id, from, over: from, dy: 0, height: rects[from].height });

    const update = () => {
      const dy = pointerY - startY + (window.scrollY - startScroll);
      // Follow the handle, not the middle of the row: a row can be a tall block
      // (a category with its parts), and its handle sits at the top.
      const probe = rects[from].top + Math.min(rects[from].height / 2, 28) + dy;
      // the new position is how many other rows have their middle above that point
      let over = 0;
      rects.forEach((r, i) => { if (i !== from && r.top + Math.min(r.height / 2, 28) < probe) over += 1; });
      set({ id, from, over, dy, height: rects[from].height });
    };
    const tick = () => {
      // scroll the page while the pointer is held near an edge
      if (pointerY < EDGE) window.scrollBy(0, -SPEED);
      else if (pointerY > window.innerHeight - EDGE) window.scrollBy(0, SPEED);
      update();
      frame = requestAnimationFrame(tick);
    };
    const move = (ev: PointerEvent) => { pointerY = ev.clientY; update(); };
    const finish = (commit: boolean) => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      const end = live.current;
      set(null);
      if (commit && end && end.over !== end.from) onMove(id, end.over);
    };
    const up = () => finish(true);
    const cancel = () => finish(false);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    frame = requestAnimationFrame(tick);
  };

  const key = (e: KeyboardEvent<HTMLButtonElement>, id: string, index: number) => {
    const to = e.key === 'ArrowUp' ? index - 1 : e.key === 'ArrowDown' ? index + 1 : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : -1;
    if (to < 0 || to >= items.length || to === index) return;
    e.preventDefault();
    onMove(id, to);
    // keep the keyboard on the same row after it moves
    const list = listRef.current;
    requestAnimationFrame(() => (list?.children[to]?.querySelector('.handle') as HTMLElement | null)?.focus());
  };

  return (
    <ul className="list sortable" ref={listRef} data-testid={testId} data-dragging={drag ? drag.id : undefined}>
      {items.map((item, index) => {
        const id = idOf(item);
        let shift = 0;
        if (drag && drag.id !== id) {
          if (drag.from < index && index <= drag.over) shift = -drag.height;
          else if (drag.over <= index && index < drag.from) shift = drag.height;
        }
        const dragging = drag?.id === id;
        const handle = (
          <button
            type="button" className="handle"
            aria-label={`Reorder ${nameOf(item)}: drag, or use the up and down arrow keys`}
            onPointerDown={(e) => start(e, id, index)}
            onKeyDown={(e) => key(e, id, index)}
          >
            <span aria-hidden="true">⠿</span>
          </button>
        );
        return (
          <li
            key={id} data-sort-id={id} className={dragging ? 'dragging' : undefined}
            style={dragging ? { transform: `translateY(${drag!.dy}px)` } : shift ? { transform: `translateY(${shift}px)` } : undefined}
          >
            {render(item, handle, index)}
          </li>
        );
      })}
    </ul>
  );
}

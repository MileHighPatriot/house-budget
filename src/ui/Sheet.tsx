import { useEffect, useState, type ReactNode } from 'react';
import { useApp, type QuickTab } from './ctx';
import { FormBody, type FormSpec } from './Form';
import { billSpec, expenseSpec, incomeSpec } from './forms';

export function Sheet({ title, children }: { title: string; children: ReactNode }) {
  const { close } = useApp();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    const before = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = before; };
  }, [close]);
  return (
    <div className="overlay" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title}>
        <div className="sheet-head">
          <h2>{title}</h2>
          <button type="button" className="btn ghost" onClick={close}>Close</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function FormSheet({ spec }: { spec: FormSpec }) {
  const { close } = useApp();
  return (
    <Sheet title={spec.title}>
      <FormBody key={spec.title} spec={spec} onDone={close} />
    </Sheet>
  );
}

const TABS: { key: QuickTab; label: string }[] = [
  { key: 'expense', label: 'Expense' },
  { key: 'income', label: 'Income' },
  { key: 'bill', label: 'Bill' },
];

/** The floating + button's sheet: Expense, Income or Bill. */
export function QuickAdd({ start }: { start: QuickTab }) {
  const ctx = useApp();
  const [tab, setTab] = useState<QuickTab>(start);
  const spec = tab === 'expense' ? expenseSpec(ctx) : tab === 'income' ? incomeSpec(ctx) : billSpec(ctx);
  return (
    <Sheet title="Quick add">
      <div className="seg" role="tablist">
        {TABS.map((t) => (
          <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)}>
            {t.label}
          </button>
        ))}
      </div>
      <FormBody key={tab} spec={spec} onDone={ctx.close} />
    </Sheet>
  );
}

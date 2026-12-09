import { useState, type FormEvent } from 'react';
import { parseMoney } from '../lib/money';

export type Values = Record<string, string | boolean>;

export interface Field {
  key: string;
  label: string;
  type: 'money' | 'text' | 'date' | 'datetime' | 'number' | 'select' | 'toggle';
  options?: { value: string; label: string }[];
  /** Money and text fields may be left blank, and a list may have a blank choice. */
  optional?: boolean;
  showIf?: (values: Values) => boolean;
  placeholder?: string;
  /** Text fields: earlier answers offered as you type. Anything else can still be typed. */
  suggestions?: string[];
}

export interface FormAction {
  label: string;
  danger?: boolean;
  /** Runs, then the sheet closes (unless it opens another one itself). */
  run: () => void;
  keepOpen?: boolean;
}

export interface FormSpec {
  title: string;
  note?: string;
  fields: Field[];
  values: Values;
  /** A "confirm" badge shown above the form (for suggestions). */
  badge?: string;
  /** Lets one field fill in another: called with the new values and the key that changed. */
  derive?: (values: Values, changed: string) => Values;
  submitLabel?: string;
  /** Return a message to show an error and keep the form open. */
  onSubmit: (values: Values) => string | void;
  actions?: FormAction[];
  /** Buttons shown above the fields: the things people come here to do most. */
  topActions?: FormAction[];
}

export const str = (v: Values[string] | undefined): string => (typeof v === 'string' ? v.trim() : '');
/** Cents from a money field; 0 when blank. */
export const money = (v: Values[string] | undefined): number => parseMoney(str(v)) ?? 0;

export function FormBody({ spec, onDone }: { spec: FormSpec; onDone: () => void }) {
  const [values, setValues] = useState<Values>(spec.values);
  const [error, setError] = useState('');
  const set = (key: string, value: string | boolean) =>
    setValues((v) => {
      const next = { ...v, [key]: value };
      return spec.derive ? spec.derive(next, key) : next;
    });
  const shown = spec.fields.filter((f) => !f.showIf || f.showIf(values));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    for (const f of shown) {
      const raw = str(values[f.key]);
      if (f.type === 'toggle') continue;
      if (!raw) {
        if (f.optional) continue;
        return setError(`${f.label}: please fill this in.`);
      }
      if (f.type === 'money' && parseMoney(raw) === null) return setError(`${f.label}: enter an amount like 50.00.`);
      if (f.type === 'number' && !/^-?\d+$/.test(raw)) return setError(`${f.label}: enter a whole number.`);
    }
    const problem = spec.onSubmit(values);
    if (problem) return setError(problem);
    onDone();
  };

  return (
    <form onSubmit={submit} noValidate>
      {spec.badge && <p className="note"><span className="badge badge-confirm">{spec.badge}</span></p>}
      {spec.note && <p className="note">{spec.note}</p>}
      {spec.topActions && spec.topActions.length > 0 && (
        <div className="btns" style={{ marginBottom: 12 }}>
          {spec.topActions.map((a) => (
            <button key={a.label} type="button" className="btn block" onClick={() => { a.run(); if (!a.keepOpen) onDone(); }}>
              {a.label}
            </button>
          ))}
        </div>
      )}
      {shown.map((f) =>
        f.type === 'toggle' ? (
          <button
            key={f.key} type="button" role="switch" className="switch"
            aria-checked={values[f.key] === true} onClick={() => set(f.key, values[f.key] !== true)}
          >
            {f.label}
            <i />
          </button>
        ) : (
          <label key={f.key} className="field">
            <span>{f.label}</span>
            {f.type === 'select' ? (
              <select name={f.key} value={str(values[f.key])} onChange={(e) => set(f.key, e.target.value)}>
                {f.options!.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            ) : (
              <input
                name={f.key}
                list={f.suggestions?.length ? `suggest-${f.key}` : undefined}
                type={f.type === 'date' ? 'date' : f.type === 'datetime' ? 'datetime-local' : 'text'}
                inputMode={f.type === 'money' ? 'decimal' : f.type === 'number' ? 'numeric' : undefined}
                value={String(values[f.key] ?? '')}
                placeholder={f.placeholder ?? (f.type === 'money' ? '0.00' : undefined)}
                autoComplete="off"
                onChange={(e) => set(f.key, e.target.value)}
              />
            )}
            {f.suggestions && f.suggestions.length > 0 && (
              <datalist id={`suggest-${f.key}`}>{f.suggestions.map((v) => <option key={v} value={v} />)}</datalist>
            )}
          </label>
        ),
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <button type="submit" className="btn primary block">{spec.submitLabel ?? 'Save'}</button>
      {spec.actions && spec.actions.length > 0 && (
        <div className="btns" style={{ marginTop: 10 }}>
          {spec.actions.map((a) => (
            <button
              key={a.label} type="button" className={`btn${a.danger ? ' danger' : ''}`}
              onClick={() => { a.run(); if (!a.keepOpen) onDone(); }}
            >
              {a.label}
            </button>
          ))}
        </div>
      )}
    </form>
  );
}

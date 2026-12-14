import { useLayoutEffect, useRef, useState, type FormEvent, type InputHTMLAttributes, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Archive, Edit2, Plus, Search, Tags, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { AppShell, ConfirmDialog, Dialog, EmptyState, StatusBadge } from './ui/design';
import { IdentityMark } from './ui/IdentityMark';
import { QueryError } from './ui/QueryError';
import { refreshProjectQueries } from '../utils/projectQueries';
import './Register.css';

const registers = {
  kund: {
    key: 'customers', title: 'Kunder', label: 'Kundregister', placeholder: 'Sök kund eller kontakt',
    consequence: 'Kunden kan inte väljas för nya projekt. Befintliga projekt finns kvar.',
  },
  användare: {
    key: 'users', title: 'Användare', label: 'Användarregister', placeholder: 'Sök namn, e-post eller roll',
    consequence: 'Personen kan inte längre logga in. Tidigare tidrapporter finns kvar.',
  },
  aktivitet: {
    key: 'activities', title: 'Aktiviteter', label: 'Aktivitetsregister', placeholder: 'Sök aktivitet eller kod',
    consequence: 'En oanvänd aktivitet tas bort permanent. Har den använts på en tidrad inaktiveras den och historiken finns kvar.',
  },
};
type Item = { id: string; name: string; active: boolean };
type Status = 'active' | 'inactive' | 'all';
const filters = [['active', 'Aktiva'], ['inactive', 'Inaktiva'], ['all', 'Alla']] as const;

type RegisterProps<T extends Item> = {
  kind: keyof typeof registers;
  items: T[];
  summary?: string;
  retryRefresh?: () => void;
  searchFields: (item: T) => Array<string | null | undefined>;
  renderRow: (item: T) => ReactNode;
  renderFields: (item?: T) => ReactNode;
  save: (form: FormData, item?: T) => Promise<T> | null;
  remove: (id: string) => Promise<unknown>;
};

function errorText(error: Error) {
  return error instanceof TypeError
    ? 'Servern svarade inte. Kontrollera anslutningen och om ändringen sparades innan du försöker igen.'
    : error.message;
}

export function Register<T extends Item>({ kind, items, summary, retryRefresh, searchFields, renderRow, renderFields, save, remove }: RegisterProps<T>) {
  const { key, title, label, placeholder, consequence } = registers[kind];
  const initialStatus = kind === 'kund' ? 'active' : 'all';
  const removeLabel = kind === 'aktivitet' ? 'Ta bort' : 'Inaktivera';
  const RemoveIcon = kind === 'aktivitet' ? Trash2 : Archive;
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<Status>(initialStatus);
  const [editor, setEditor] = useState<T | 'new' | null>(null);
  const [removing, setRemoving] = useState<T | null>(null);
  const editing = editor && editor !== 'new' ? editor : undefined;
  const busy = useRef(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const lastAction = useRef<{ button: HTMLElement; index: number } | null>(null);
  const client = useQueryClient();
  const query = search.trim().toLocaleLowerCase('sv');
  const visible = items.filter(item =>
    (status === 'all' || item.active === (status === 'active')) &&
    (!query || [item.name, ...searchFields(item)].some(value => value?.toLocaleLowerCase('sv').includes(query)))
  );

  // A refetch can remove the button the dialog just returned focus to.
  useLayoutEffect(() => {
    const action = lastAction.current;
    if (!action || action.button.isConnected || editor || removing) return;
    lastAction.current = null;
    if (document.activeElement !== document.body) return;
    const buttons = list.current?.querySelectorAll<HTMLButtonElement>('.register-actions button:first-child');
    const nearest = buttons?.[Math.min(action.index, buttons.length - 1)];
    (nearest ?? searchInput.current)?.focus();
  }, [items, editor, removing]);

  const saveItem = useMutation({
    // Register changes need an immediate result, never a deferred write on reconnect.
    networkMode: 'always',
    gcTime: 0,
    mutationFn: async (form: FormData) => save(form, editing),
    onSuccess: saved => {
      setEditor(null);
      if (!saved) { toast.success('Inga ändringar att spara'); return; }
      toast.success(editing ? 'Ändringarna sparades' : `${saved.name} skapades`);
      void client.invalidateQueries({ queryKey: [key] });
      if (editing) void refreshProjectQueries(client);
      if (editing && kind === 'användare') {
        void client.invalidateQueries({ queryKey: ['weekLocks'] });
        void client.invalidateQueries({ queryKey: ['team-week-summary'] });
      }
    },
    onSettled: () => { busy.current = false; },
  });
  const removeItem = useMutation({
    networkMode: 'always',
    mutationFn: remove,
    onSuccess: () => {
      setRemoving(null);
      toast.success(kind === 'aktivitet' ? 'Aktiviteten kan inte längre väljas för ny tid' : `${removing?.name} inaktiverades`);
      void client.invalidateQueries({ queryKey: [key] });
    },
    onSettled: () => { busy.current = false; },
  });
  function openEditor(item: T | 'new', trigger: HTMLButtonElement) {
    trigger.focus({ preventScroll: true });
    saveItem.reset();
    setEditor(item);
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current || !editor) return;
    busy.current = true;
    saveItem.mutate(new FormData(event.currentTarget));
  }
  const closeEditor = () => { if (!busy.current) setEditor(null); };

  return <AppShell><div className="register">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h1 className="page-title">{title}</h1>
      <button type="button" className="btn-primary" aria-haspopup="dialog" onClick={event => openEditor('new', event.currentTarget)}>
        <Plus size={16} aria-hidden="true" />Ny {kind}
      </button>
    </header>
    {retryRefresh && <QueryError title="Listan kunde inte uppdateras" description="Visar senast hämtade uppgifter. Kontrollera anslutningen och försök igen." onRetry={retryRefresh} />}
    <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
      <label className="relative min-w-0 flex-1 basis-72">
        <span className="sr-only">Sök {kind}</span>
        <Search size={16} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-graphite-400" />
        <input ref={searchInput} type="search" value={search} onChange={event => setSearch(event.target.value)} className="input pl-9" placeholder={placeholder} />
      </label>
      <div role="group" aria-label="Status" className="grid w-full grid-cols-3 gap-1 sm:w-auto">
        {filters.map(([value, name]) => (
          <button type="button" key={value} aria-pressed={status === value} onClick={() => setStatus(value)}
            className="min-h-11 rounded-lg border border-transparent px-3 text-[13px] font-medium text-graphite-600 hover:bg-graphite-50 aria-pressed:border-primary-200 aria-pressed:bg-primary-50 aria-pressed:text-primary-800">
            {name}
          </button>
        ))}
      </div>
    </div>
    <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 py-2 text-xs text-graphite-600">
      <p role="status">{visible.length !== items.length && `${visible.length} av `}{items.length} {items.length === 1 ? kind : title.toLocaleLowerCase('sv')}</p>
      {summary && <p>{summary}</p>}
    </div>
    <section aria-label={label}>
      {!visible.length ? <EmptyState title={items.length ? 'Inga träffar' : 'Registret är tomt'} /> : (
        <ul ref={list} className="divide-y divide-graphite-200 border-y border-graphite-200">
          {visible.map((item, index) => (
            <li key={item.id} className="register-row">
              {kind === 'aktivitet'
                ? <span className="identity-mark border-graphite-200 bg-graphite-50 text-graphite-600"><Tags size={16} aria-hidden="true" /></span>
                : <IdentityMark name={item.name} person={kind === 'användare'} />}
              <div className="register-info">{renderRow(item)}</div>
              <StatusBadge quiet label={item.active ? 'Aktiv' : 'Inaktiv'} tone={item.active ? 'green' : 'gray'} />
              <div className="register-actions" onFocus={event => { lastAction.current = { button: event.target, index }; }}>
                <button type="button" className="icon-button border-transparent bg-transparent" aria-haspopup="dialog"
                  aria-label={`Redigera ${kind} ${item.name}`} title={`Redigera ${kind}`} onClick={event => openEditor(item, event.currentTarget)}>
                  <Edit2 size={16} aria-hidden="true" />
                </button>
                {(item.active || kind === 'aktivitet') && (
                  <button type="button" className="icon-button border-transparent bg-transparent hover:bg-rose-50 hover:text-rose-700" aria-haspopup="dialog"
                    aria-label={`${removeLabel} ${kind} ${item.name}`} title={`${removeLabel} ${kind}`}
                    onClick={event => { event.currentTarget.focus({ preventScroll: true }); removeItem.reset(); setRemoving(item); }}>
                    <RemoveIcon size={16} aria-hidden="true" />
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {!visible.length && items.length > 0 && (
        <div className="mt-2 text-center">
          <button type="button" className="btn-secondary" onClick={() => { setSearch(''); setStatus(initialStatus); }}>Rensa urval</button>
        </div>
      )}
    </section>
    <Dialog open={Boolean(editor)} onClose={closeEditor} title={`${editing ? 'Redigera' : 'Ny'} ${kind}`} description={editing?.name}
      footer={<div className="flex flex-wrap justify-end gap-2">
        {saveItem.isError && <p role="alert" className="w-full text-sm text-rose-700">{errorText(saveItem.error)}</p>}
        <button type="button" className="btn-secondary" onClick={closeEditor} disabled={saveItem.isPending}>Avbryt</button>
        <button type="submit" form="register-form" className="btn-primary" disabled={saveItem.isPending}>
          {saveItem.isPending ? 'Sparar…' : editing ? 'Spara' : 'Skapa'}
        </button>
      </div>}>
      {editor && <form id="register-form" onSubmit={submit}>
        <fieldset disabled={saveItem.isPending} className="grid min-w-0 gap-3 sm:gap-4">
          <RegisterField name="name" label="Namn *" defaultValue={editing?.name} minLength={2} required />
          {renderFields(editing)}
        </fieldset>
      </form>}
    </Dialog>
    <ConfirmDialog open={Boolean(removing)} onClose={() => { if (!busy.current) setRemoving(null); }}
      onConfirm={() => {
        if (!removing || busy.current) return;
        busy.current = true;
        removeItem.mutate(removing.id);
      }}
      title={`${removeLabel} ${kind}`} description={removing?.name} consequence={consequence}
      confirmLabel={removeLabel} isLoading={removeItem.isPending} error={removeItem.error ? errorText(removeItem.error) : undefined} />
  </div></AppShell>;
}

export function RegisterField({ label, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return <label className="min-w-0"><span className="label">{label}</span><input {...props} className="input" /></label>;
}

// Compare the editable values to the snapshot from when this dialog opened.
export function changedFields<T extends object>(original: T, values: Partial<T>): Partial<T> | null {
  const changes = Object.entries(values).filter(([field, value]) => {
    const before = original[field as keyof T];
    if (typeof before !== 'string') return (before ?? null) !== value;
    // Single-line inputs strip line breaks. Email inputs also trim outer spaces.
    const singleLine = before.replace(/[\r\n]/g, '');
    const normalized = field === 'email' ? singleLine.trim() : singleLine;
    return (normalized || null) !== value;
  });
  return changes.length ? Object.fromEntries(changes) as Partial<T> : null;
}

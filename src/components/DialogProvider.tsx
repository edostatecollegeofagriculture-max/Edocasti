import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';

type DialogRequest = {
  id: number;
  title: string;
  message: string;
  kind: 'alert' | 'confirm';
  resolve: (value: boolean) => void;
};

type DialogContextValue = {
  showAlert: (message: string, title?: string) => Promise<void>;
  showConfirm: (message: string, title?: string) => Promise<boolean>;
};

const DialogContext = createContext<DialogContextValue | null>(null);

export const useAppDialog = () => {
  const value = useContext(DialogContext);
  if (!value) throw new Error('useAppDialog must be used within DialogProvider');
  return value;
};

export const DialogProvider: React.FC<React.PropsWithChildren> = ({ children }) => {
  const [requests, setRequests] = useState<DialogRequest[]>([]);
  const dialogRef = useRef<HTMLElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const restoreFocusPendingRef = useRef(false);
  const nextIdRef = useRef(0);
  const request = requests[0] ?? null;

  const enqueue = useCallback((
    message: string,
    title: string,
    kind: DialogRequest['kind'],
    resolve: (value: boolean) => void,
  ) => {
    if (requests.length === 0 && !restoreFocusRef.current && document.activeElement instanceof HTMLElement) {
      restoreFocusRef.current = document.activeElement;
    }
    nextIdRef.current += 1;
    const nextRequest: DialogRequest = {
      id: nextIdRef.current,
      title,
      message,
      kind,
      resolve,
    };
    setRequests((current) => [...current, nextRequest]);
  }, [requests.length]);

  const showAlert = useCallback((message: string, title = 'Notice') => new Promise<void>((resolve) => {
    enqueue(message, title, 'alert', () => resolve());
  }), [enqueue]);

  const showConfirm = useCallback((message: string, title = 'Please confirm') => new Promise<boolean>((resolve) => {
    enqueue(message, title, 'confirm', resolve);
  }), [enqueue]);

  const close = useCallback((accepted: boolean) => {
    const current = requests[0];
    if (!current) return;
    current.resolve(accepted);
    if (requests.length === 1) restoreFocusPendingRef.current = true;
    setRequests((items) => items.slice(1));
  }, [requests]);

  useEffect(() => {
    if (!request) {
      if (restoreFocusPendingRef.current) {
        restoreFocusPendingRef.current = false;
        restoreFocusRef.current?.focus();
        restoreFocusRef.current = null;
      }
      return;
    }

    const dialog = dialogRef.current;
    const focusable = () => dialog?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ) ?? [];
    focusable()[0]?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close(false);
        return;
      }
      if (event.key !== 'Tab') return;

      const elements = Array.from(focusable());
      if (elements.length === 0) {
        event.preventDefault();
        dialog?.focus();
        return;
      }

      const first = elements[0];
      const last = elements[elements.length - 1];
      if (event.shiftKey && (document.activeElement === first || !dialog?.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !dialog?.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [request, close]);

  return (
    <DialogContext.Provider value={{ showAlert, showConfirm }}>
      {children}
      {request && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/60 p-4" role="presentation">
          <section
            ref={dialogRef}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="app-dialog-title"
            aria-describedby="app-dialog-message"
            tabIndex={-1}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-700 dark:bg-slate-900"
          >
            <h2 id="app-dialog-title" className="text-lg font-bold text-slate-900 dark:text-white">{request.title}</h2>
            <p id="app-dialog-message" className="mt-3 whitespace-pre-line text-sm leading-6 text-slate-700 dark:text-slate-200">{request.message}</p>
            <div className="mt-6 flex justify-end gap-3">
              {request.kind === 'confirm' && (
                <button
                  type="button"
                  onClick={() => close(false)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  Cancel
                </button>
              )}
              <button
                type="button"
                onClick={() => close(true)}
                className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800"
              >
                {request.kind === 'confirm' ? 'Confirm' : 'OK'}
              </button>
            </div>
          </section>
        </div>
      )}
    </DialogContext.Provider>
  );
};

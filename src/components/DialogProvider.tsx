import React, { createContext, useCallback, useContext, useState } from 'react';

type DialogRequest = {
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
  const [request, setRequest] = useState<DialogRequest | null>(null);
  const showAlert = useCallback((message: string, title = 'Notice') => new Promise<void>((resolve) => {
    setRequest({ title, message, kind: 'alert', resolve: () => resolve() });
  }), []);
  const showConfirm = useCallback((message: string, title = 'Please confirm') => new Promise<boolean>((resolve) => {
    setRequest({ title, message, kind: 'confirm', resolve });
  }), []);
  const close = (accepted: boolean) => {
    request?.resolve(accepted);
    setRequest(null);
  };

  return (
    <DialogContext.Provider value={{ showAlert, showConfirm }}>
      {children}
      {request && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/60 p-4" role="presentation">
          <section role="alertdialog" aria-modal="true" aria-labelledby="app-dialog-title" aria-describedby="app-dialog-message"
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-700 dark:bg-slate-900">
            <h2 id="app-dialog-title" className="text-lg font-bold text-slate-900 dark:text-white">{request.title}</h2>
            <p id="app-dialog-message" className="mt-3 whitespace-pre-line text-sm leading-6 text-slate-700 dark:text-slate-200">{request.message}</p>
            <div className="mt-6 flex justify-end gap-3">
              {request.kind === 'confirm' && <button type="button" autoFocus onClick={() => close(false)} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800">Cancel</button>}
              <button type="button" autoFocus={request.kind === 'alert'} onClick={() => close(true)} className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800">{request.kind === 'confirm' ? 'Confirm' : 'OK'}</button>
            </div>
          </section>
        </div>
      )}
    </DialogContext.Provider>
  );
};

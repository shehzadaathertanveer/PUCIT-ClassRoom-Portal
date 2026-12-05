import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  CheckCircleIcon,
  ExclamationTriangleIcon,
  InformationCircleIcon,
  ShieldExclamationIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';

const UIContext = createContext(null);

let toastSeq = 0;

const TOAST_ICONS = {
  success: CheckCircleIcon,
  error: ShieldExclamationIcon,
  warning: ExclamationTriangleIcon,
  info: InformationCircleIcon,
};

/**
 * UIProvider owns every transient surface that used to be a browser native
 * `window.confirm` / `window.alert` / ad-hoc toast:
 *
 *   const { toast, confirm, alert } = useUI();
 *   if (!(await confirm({ title, message, tone: 'danger' }))) return;
 *   toast('Saved.', 'success');
 *
 * `confirm` resolves to true/false, `alert` resolves to true when dismissed.
 * Both render inside a portal on top of any page modal (z-index 200).
 */
export const UIProvider = ({ children }) => {
  const [toasts, setToasts] = useState([]);
  const [dialog, setDialog] = useState(null);
  const confirmButtonRef = useRef(null);

  const dismissToast = useCallback((id) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const toast = useCallback(
    (message, type = 'success', options = {}) => {
      if (!message) return null;
      const id = ++toastSeq;
      const safeType = TOAST_ICONS[type] ? type : 'info';
      const duration = options.duration ?? (safeType === 'error' ? 6500 : 4200);
      setToasts((prev) => [...prev.slice(-3), { id, message, type: safeType }]);
      if (duration > 0) {
        window.setTimeout(() => dismissToast(id), duration);
      }
      return id;
    },
    [dismissToast]
  );

  const openDialog = useCallback(
    (config) => new Promise((resolve) => {
      setDialog({ ...config, resolve });
    }),
    []
  );

  const confirmDialog = useCallback(
    (options = {}) => {
      const opts = typeof options === 'string' ? { message: options } : options;
      return openDialog({
        variant: 'confirm',
        tone: 'default',
        confirmLabel: 'Confirm',
        cancelLabel: 'Cancel',
        ...opts,
      });
    },
    [openDialog]
  );

  const alertDialog = useCallback(
    (options = {}) => {
      const opts = typeof options === 'string' ? { message: options } : options;
      return openDialog({
        variant: 'alert',
        tone: 'default',
        confirmLabel: 'Okay',
        ...opts,
      });
    },
    [openDialog]
  );

  const closeDialog = useCallback((result) => {
    setDialog((current) => {
      if (current?.resolve) current.resolve(result);
      return null;
    });
  }, []);

  useEffect(() => {
    if (!dialog) return undefined;

    const handleKey = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeDialog(false);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        closeDialog(true);
      }
    };

    document.addEventListener('keydown', handleKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const focusTimer = window.setTimeout(() => confirmButtonRef.current?.focus(), 40);

    return () => {
      document.removeEventListener('keydown', handleKey);
      document.body.style.overflow = previousOverflow;
      window.clearTimeout(focusTimer);
    };
  }, [dialog, closeDialog]);

  const value = useMemo(
    () => ({ toast, confirm: confirmDialog, alert: alertDialog }),
    [toast, confirmDialog, alertDialog]
  );

  const isDanger = dialog?.tone === 'danger';
  const isWarning = dialog?.tone === 'warning';
  const dialogToneClass = isDanger ? 'is-danger' : isWarning ? 'is-warning' : 'is-info';
  const DialogIcon = isDanger
    ? ExclamationTriangleIcon
    : isWarning
      ? ExclamationTriangleIcon
      : InformationCircleIcon;

  return (
    <UIContext.Provider value={value}>
      {children}

      {createPortal(
        <>
          <div className="ui-toast-region" aria-live="polite" aria-atomic="false">
            {toasts.map((item) => {
              const ToastIcon = TOAST_ICONS[item.type];
              return (
                <div key={item.id} className={`ui-toast ui-toast-${item.type}`} role="status">
                  <span className="ui-toast-icon" aria-hidden="true">
                    <ToastIcon className="h-5 w-5" />
                  </span>
                  <p className="ui-toast-text">{item.message}</p>
                  <button
                    type="button"
                    className="ui-toast-close"
                    onClick={() => dismissToast(item.id)}
                    aria-label="Dismiss notification"
                  >
                    <XMarkIcon className="h-4 w-4" />
                  </button>
                </div>
              );
            })}
          </div>

          {dialog && (
            <div
              className="ui-dialog-scrim"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) closeDialog(false);
              }}
            >
              <div
                className={`ui-dialog ${dialogToneClass}`}
                role="alertdialog"
                aria-modal="true"
                aria-labelledby="ui-dialog-title"
                aria-describedby={dialog.message ? 'ui-dialog-message' : undefined}
              >
                <div className="ui-dialog-header">
                  <span className="ui-dialog-icon" aria-hidden="true">
                    <DialogIcon className="h-6 w-6" />
                  </span>
                  <button
                    type="button"
                    className="ui-dialog-dismiss"
                    onClick={() => closeDialog(false)}
                    aria-label="Close dialog"
                  >
                    <XMarkIcon className="h-4 w-4" />
                  </button>
                </div>

                <div className="ui-dialog-body">
                  {dialog.title && (
                    <h2 id="ui-dialog-title" className="ui-dialog-title">{dialog.title}</h2>
                  )}
                  {dialog.message && (
                    <div id="ui-dialog-message" className="ui-dialog-message">
                      {dialog.message}
                    </div>
                  )}
                </div>

                <div className="ui-dialog-actions">
                  {dialog.variant === 'confirm' && (
                    <button
                      type="button"
                      className="lm-btn-ghost ui-dialog-cancel"
                      onClick={() => closeDialog(false)}
                    >
                      {dialog.cancelLabel}
                    </button>
                  )}
                  <button
                    ref={confirmButtonRef}
                    type="button"
                    className={`lm-btn ui-dialog-confirm ${isDanger ? 'ui-btn-danger' : ''}`}
                    onClick={() => closeDialog(true)}
                  >
                    {dialog.confirmLabel}
                  </button>
                </div>
              </div>
            </div>
          )}
        </>,
        document.body
      )}
    </UIContext.Provider>
  );
};

export const useUI = () => {
  const context = useContext(UIContext);
  if (!context) throw new Error('useUI must be used inside a UIProvider');
  return context;
};

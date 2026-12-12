import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { TRANSLATIONS } from '../i18n/translations.ts';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error.message || 'An unexpected error occurred.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('RackStock ErrorBoundary:', error, info);
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    let lang: 'en' | 'hi' = 'en';
    try {
      if (typeof window !== 'undefined' && window.localStorage.getItem('rackstock_lang') === 'hi') {
        lang = 'hi';
      }
    } catch {
      lang = 'en';
    }
    const tr = TRANSLATIONS[lang];

    let readable = this.state.message || tr.unexpectedErrorFallback;
    try {
      const parsed = JSON.parse(this.state.message) as {
        error?: string;
        operationType?: string;
        path?: string;
      };
      if (parsed.error) {
        readable = `${parsed.error}${parsed.path ? ` (${parsed.operationType} ${parsed.path})` : ''}`;
      }
    } catch {
      // plain string message
    }

    return (
      <div className="min-h-screen flex items-center justify-center p-6 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
        <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 text-center space-y-4">
          <AlertTriangle className="w-9 h-9 text-red-600 dark:text-red-400 mx-auto" />
          <h1 className="text-lg font-semibold">{tr.appName}</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 break-words">
            {readable}
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="min-h-[42px] px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-medium inline-flex items-center gap-2"
          >
            <RefreshCw className="w-4 h-4" aria-hidden="true" />
            <span>{tr.reloadBtn}</span>
          </button>
        </div>
      </div>
    );
  }
}

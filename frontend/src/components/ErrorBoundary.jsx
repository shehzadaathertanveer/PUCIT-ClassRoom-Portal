import { Component } from 'react';
import { ExclamationTriangleIcon, ArrowPathIcon, HomeIcon } from '@heroicons/react/24/outline';

export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error) {
    return {
      hasError: true,
      errorMessage: error?.message || 'An unexpected view error occurred.',
    };
  }

  componentDidCatch(error, info) {
    console.error('Portal view error:', error, info?.componentStack);
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="lm-canvas relative min-h-dvh flex items-center justify-center p-4 text-slate-100">
        <div className="lm-ambient" />
        <div className="lm-topline" />
        <div className="lm-card relative z-10 w-full max-w-md border-rose-500/35 p-6 sm:p-8 text-center space-y-4">
          <div className="mx-auto inline-grid h-12 w-12 place-items-center rounded-2xl border border-rose-400/30 bg-rose-500/15 text-rose-300">
            <ExclamationTriangleIcon className="w-6 h-6" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-base sm:text-lg font-extrabold text-slate-100">
              Something went wrong on this page
            </h1>
            <p className="text-xs text-slate-400 leading-relaxed break-words">
              {this.state.errorMessage}
            </p>
          </div>
          <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="lm-btn flex-1"
            >
              <ArrowPathIcon className="w-4 h-4" />
              Reload Page
            </button>
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false, errorMessage: '' });
                window.location.href = '/';
              }}
              className="lm-btn-ghost flex-1"
            >
              <HomeIcon className="w-4 h-4" />
              Dashboard
            </button>
          </div>
        </div>
      </div>
    );
  }
}

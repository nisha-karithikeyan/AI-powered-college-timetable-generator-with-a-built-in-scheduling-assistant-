import React, { Component, type ErrorInfo, type ReactNode } from 'react'
import { AlertTriangle, RotateCcw, ChevronDown, ChevronUp } from 'lucide-react'

interface ErrorBoundaryProps {
  children: ReactNode
  section?: string
  fallback?: ReactNode | ((reset: () => void) => ReactNode)
  className?: string
}

interface ErrorBoundaryState {
  hasError: boolean
  error: Error | null
  showDetails: boolean
}

/**
 * Robust React Error Boundary to catch render crashes in subtrees or widgets
 * and display a graceful degradation card instead of crashing the entire page.
 */
export default class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props)
    this.state = {
      hasError: false,
      error: null,
      showDetails: false,
    }
  }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { hasError: true, error }
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error(`[ErrorBoundary] Caught error in ${this.props.section || 'component'}:`, error, errorInfo)
  }

  reset = () => {
    this.setState({ hasError: false, error: null, showDetails: false })
  }

  render() {
    if (this.state.hasError) {
      if (typeof this.props.fallback === 'function') {
        return this.props.fallback(this.reset)
      }
      if (this.props.fallback) {
        return this.props.fallback
      }

      const sectionName = this.props.section ? ` (${this.props.section})` : ''

      return (
        <div
          role="alert"
          className={`rounded-2xl border border-rose-200/50 dark:border-rose-900/30 bg-rose-50/40 dark:bg-rose-950/20 p-5 sm:p-6 backdrop-blur-md shadow-sm my-3 ${this.props.className || ''}`}
        >
          <div className="flex items-start gap-3.5">
            <div className="p-2.5 rounded-xl bg-rose-100 dark:bg-rose-900/50 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div className="flex-1 min-w-0">
              <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                Couldn't load this section{sectionName}
              </h3>
              <p className="mt-1 text-xs sm:text-[0.8125rem] text-slate-600 dark:text-slate-300 leading-relaxed">
                An unexpected error prevented this part of the screen from rendering. Other sections and navigation continue to work normally.
              </p>

              <div className="mt-3.5 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={this.reset}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-600 bg-rose-600 hover:bg-rose-700 text-white shadow-sm transition active:scale-95 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Try again
                </button>

                {this.state.error && (
                  <button
                    type="button"
                    onClick={() => this.setState(s => ({ showDetails: !s.showDetails }))}
                    className="inline-flex items-center gap-1 text-xs font-500 text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 underline cursor-pointer"
                  >
                    {this.state.showDetails ? 'Hide technical details' : 'Show technical details'}
                    {this.state.showDetails ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </button>
                )}
              </div>

              {this.state.showDetails && this.state.error && (
                <div className="mt-3 p-3 rounded-lg bg-slate-900 text-slate-200 text-xs font-mono overflow-auto max-h-40 border border-slate-800">
                  <div className="font-bold text-rose-400">{this.state.error.name}: {this.state.error.message}</div>
                  {this.state.error.stack && (
                    <pre className="mt-1.5 text-[11px] text-slate-400 whitespace-pre-wrap leading-tight">
                      {this.state.error.stack}
                    </pre>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )
    }

    return this.props.children
  }
}

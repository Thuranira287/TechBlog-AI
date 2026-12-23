import React, { Component } from 'react';

class ErrorBoundary extends Component {
  constructor(props) {
    super(props);

    this.state = {
      hasError: false,
    };
  }

  static getDerivedStateFromError() {
    return {
      hasError: true,
    };
  }

  componentDidCatch(error, errorInfo) {
    // Keep detailed diagnostics out of production browser consoles.
    if (import.meta.env.DEV) {
      console.error('[ErrorBoundary] React rendering error:', error);
      console.error(
        '[ErrorBoundary] Component stack:',
        errorInfo?.componentStack
      );
    }
  }

  handleReload = () => {
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <main className="min-h-screen flex items-center justify-center bg-gray-950 px-6 py-12 text-white">
          <section className="w-full max-w-lg rounded-xl border border-gray-800 bg-gray-900 p-8 text-center shadow-xl">
            <div className="mb-5 text-5xl" aria-hidden="true">
              ⚠️
            </div>

            <h1 className="mb-3 text-2xl font-bold">
              Something went wrong
            </h1>

            <p className="mb-7 text-gray-400">
              TechBlog AI encountered an unexpected problem while displaying
              this page. Please reload and try again.
            </p>

            <button
              type="button"
              onClick={this.handleReload}
              className="rounded-lg bg-blue-600 px-6 py-3 font-semibold text-white transition hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-400 focus:ring-offset-2 focus:ring-offset-gray-900"
            >
              Reload page
            </button>
          </section>
        </main>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
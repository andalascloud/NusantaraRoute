import { Check, ChevronDown, ChevronUp, Copy } from 'lucide-react';
import { useState } from 'react';
import type { ApiExchangeLog } from '../types/api';

interface ApiInspectorDrawerProps {
  exchange: ApiExchangeLog | null;
}

export function ApiInspectorDrawer({ exchange }: ApiInspectorDrawerProps) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'response' | 'request' | 'curl'>('response');
  const [copied, setCopied] = useState(false);

  if (!exchange) return null;

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const curlCommand =
    exchange.method === 'GET'
      ? `curl -X GET "${origin}${exchange.endpoint}" \\\n  -H "Accept: application/json, application/geo+json"`
      : `curl -X POST "${origin}${exchange.endpoint}" \\\n  -H "Content-Type: application/json; charset=utf-8" \\\n  -H "Accept: application/json, application/geo+json" \\\n  -d '${JSON.stringify(exchange.requestBody ?? {}, null, 2)}'`;

  const displayContent =
    tab === 'curl'
      ? curlCommand
      : tab === 'request'
        ? JSON.stringify(exchange.requestBody ?? {}, null, 2)
        : JSON.stringify(exchange.responseBody ?? {}, null, 2);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(displayContent);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  const isSuccess = exchange.status >= 200 && exchange.status < 300;

  return (
    <div className="border-t border-slate-200 bg-white shrink-0">
      <div className="px-4 h-10 flex items-center justify-between gap-4">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-3 text-xs font-medium text-slate-700 hover:text-slate-900 cursor-pointer min-w-0"
        >
          {open ? <ChevronDown className="w-4 h-4 shrink-0" /> : <ChevronUp className="w-4 h-4 shrink-0" />}
          <span className="font-mono font-semibold text-slate-900">{exchange.method}</span>
          <span className="font-mono text-slate-700 truncate">{exchange.endpoint}</span>
          <span aria-hidden="true" className="text-slate-300">·</span>
          <span className={`font-mono tabular-nums font-medium ${isSuccess ? 'text-emerald-700' : 'text-red-700'}`}>
            HTTP {exchange.status}
          </span>
          <span aria-hidden="true" className="text-slate-300">·</span>
          <span className="font-mono tabular-nums text-slate-500">{exchange.durationMs} ms</span>
        </button>

        <div className="flex items-center gap-2 shrink-0">
          {open && (
            <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-md">
              {(['response', 'request', 'curl'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTab(t)}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                    tab === t ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {t === 'response' ? 'Respons JSON' : t === 'request' ? 'Request Body' : 'cURL'}
                </button>
              ))}
            </div>
          )}
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-600 hover:text-slate-900 border border-slate-200 rounded hover:bg-slate-50 cursor-pointer whitespace-nowrap"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copied ? 'Tersalin' : 'Salin'}</span>
          </button>
        </div>
      </div>

      {open && (
        <div className="border-t border-slate-200 bg-slate-900 text-slate-100 p-4 max-h-64 overflow-auto">
          <pre className="text-xs font-mono leading-relaxed whitespace-pre-wrap break-words">
            {displayContent}
          </pre>
        </div>
      )}
    </div>
  );
}

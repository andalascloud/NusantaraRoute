import { Check, ChevronDown, Copy, LogOut, User } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { NavTab, UserPublicRecord, UserRole } from '../types/api';

interface TopBarProps {
  activeTab: NavTab;
  onTabChange: (tab: NavTab) => void;
  user: UserPublicRecord;
  onLogout: () => Promise<void>;
}

const NAV_ITEMS: { id: NavTab; label: string; minRoles?: UserRole[] }[] = [
  { id: 'console', label: 'Konsol Peta' },
  { id: 'datasets', label: 'Mesin & PMTiles' },
  { id: 'spatial', label: 'Kelola Data', minRoles: ['admin', 'editor'] },
  { id: 'monitoring', label: 'Monitoring' },
  { id: 'docs', label: 'Dokumentasi API' },
  { id: 'qgis', label: 'Panduan QGIS' },
];

const ROLE_LABELS: Record<UserRole, string> = {
  admin: 'Admin',
  editor: 'Editor',
  viewer: 'Viewer',
};

export function TopBar({ activeTab, onTabChange, user, onLogout }: TopBarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const visibleNavItems = NAV_ITEMS.filter(
    (item) => !item.minRoles || item.minRoles.includes(user.role),
  );

  const handleCopyBaseUrl = async () => {
    const baseUrl = `${window.location.origin}/ors`;
    try {
      await navigator.clipboard.writeText(baseUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <header className="h-14 bg-white border-b border-slate-200 px-6 flex items-center justify-between gap-6 shrink-0 z-30">
      {/* Zone 1: Single text element wordmark */}
      <button
        type="button"
        onClick={() => onTabChange('console')}
        className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded"
      >
        NusantaraRoute
      </button>

      {/* Zone 2: Concise single-line navigation links filtered by role */}
      <nav aria-label="Navigasi utama" className="hidden md:flex items-center gap-6">
        {visibleNavItems.map((item) => {
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onTabChange(item.id)}
              className={`py-4 text-sm font-medium whitespace-nowrap shrink-0 border-b-2 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                isActive
                  ? 'border-blue-600 text-slate-900'
                  : 'border-transparent text-slate-600 hover:text-slate-900 hover:border-slate-300'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </nav>

      {/* Zone 3: Single compact account & action dropdown */}
      <div ref={menuRef} className="relative flex items-center shrink-0">
        <button
          type="button"
          onClick={() => setMenuOpen((v) => !v)}
          className="inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
        >
          <User className="w-3.5 h-3.5 text-blue-600 shrink-0" />
          <span className="max-w-[140px] truncate">{user.displayName}</span>
          <span className="text-slate-400" aria-hidden="true">·</span>
          <span className="text-slate-600">{ROLE_LABELS[user.role]}</span>
          <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
        </button>

        {menuOpen && (
          <div className="absolute right-0 top-full mt-1.5 w-60 bg-white border border-slate-200 rounded-md shadow-lg py-1.5 z-50 text-xs">
            <div className="px-3.5 py-2 border-b border-slate-100">
              <div className="font-semibold text-slate-900 truncate">{user.displayName}</div>
              <div className="text-[11px] text-slate-500 font-mono truncate">
                @{user.username} · Peran {ROLE_LABELS[user.role]}
              </div>
            </div>

            <button
              type="button"
              onClick={() => void handleCopyBaseUrl()}
              className="w-full px-3.5 py-2 text-left text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
            >
              {copied ? (
                <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              ) : (
                <Copy className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              )}
              <span>{copied ? 'Base URL (/ors) Tersalin' : 'Salin Base URL QGIS (/ors)'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                void onLogout();
              }}
              className="w-full px-3.5 py-2 text-left text-red-700 hover:bg-red-50 flex items-center gap-2 border-t border-slate-100 mt-1 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5 shrink-0" />
              <span>Keluar Sesi</span>
            </button>
          </div>
        )}
      </div>
    </header>
  );
}

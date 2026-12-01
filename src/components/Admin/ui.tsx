import React from "react";

/** Carte de métrique « chiffre clé ». */
export const StatCard: React.FC<{
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  icon?: React.ReactNode;
  accent?: string; // ex: "text-emerald-600"
  live?: boolean;
}> = ({ label, value, sub, icon, accent = "text-slate-900", live }) => (
  <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
    <div className="flex items-center justify-between">
      <span className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</span>
      <span className="flex items-center gap-1.5 text-slate-400">
        {live && (
          <span className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-2 w-2 animate-ping rounded-full bg-emerald-400 opacity-75" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
          </span>
        )}
        {icon}
      </span>
    </div>
    <div className={`mt-2 text-3xl font-bold tabular-nums ${accent}`}>{value}</div>
    {sub && <div className="mt-1 text-xs text-slate-500">{sub}</div>}
  </div>
);

/** Conteneur de section avec titre. */
export const Section: React.FC<{
  title: string;
  icon?: React.ReactNode;
  right?: React.ReactNode;
  children: React.ReactNode;
}> = ({ title, icon, right, children }) => (
  <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
    <div className="mb-4 flex items-center justify-between gap-3">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-800">
        {icon}
        {title}
      </h2>
      {right}
    </div>
    {children}
  </section>
);

/** Liste de barres horizontales (classement / répartition). */
export const BarList: React.FC<{
  items: { label: React.ReactNode; value: number; hint?: string }[];
  format?: (v: number) => string;
  color?: string; // classe de fond, ex "bg-indigo-500"
  emptyLabel?: string;
}> = ({ items, format = (v) => v.toLocaleString(), color = "bg-indigo-500", emptyLabel = "Aucune donnée" }) => {
  if (items.length === 0) return <p className="text-sm text-slate-400">{emptyLabel}</p>;
  const max = Math.max(...items.map((i) => i.value), 1);
  return (
    <div className="space-y-2">
      {items.map((item, i) => (
        <div key={i} className="flex items-center gap-3">
          <div className="w-28 shrink-0 truncate text-sm text-slate-600" title={item.hint}>
            {item.label}
          </div>
          <div className="relative h-5 flex-1 overflow-hidden rounded bg-slate-100">
            <div
              className={`h-full rounded ${color}`}
              style={{ width: `${Math.max((item.value / max) * 100, 2)}%` }}
            />
          </div>
          <div className="w-16 shrink-0 text-right text-sm font-medium tabular-nums text-slate-700">
            {format(item.value)}
          </div>
        </div>
      ))}
    </div>
  );
};

/** Histogramme vertical simple (SVG) pour une distribution de valeurs. */
export const Histogram: React.FC<{
  bins: { label: string; count: number }[];
  color?: string;
  emptyLabel?: string;
}> = ({ bins, color = "#6366f1", emptyLabel = "Aucune donnée" }) => {
  if (bins.length === 0 || bins.every((b) => b.count === 0))
    return <p className="text-sm text-slate-400">{emptyLabel}</p>;
  const max = Math.max(...bins.map((b) => b.count), 1);
  return (
    <div className="flex items-end gap-1" style={{ height: 140 }}>
      {bins.map((b, i) => (
        <div key={i} className="flex min-w-0 flex-1 flex-col items-center gap-1">
          <div className="text-[10px] font-medium tabular-nums text-slate-500">{b.count || ""}</div>
          <div
            className="w-full rounded-t transition-all"
            style={{
              height: `${(b.count / max) * 100}%`,
              minHeight: b.count > 0 ? 3 : 0,
              backgroundColor: color,
            }}
            title={`${b.label}: ${b.count}`}
          />
          <div className="w-full truncate text-center text-[10px] text-slate-400">{b.label}</div>
        </div>
      ))}
    </div>
  );
};

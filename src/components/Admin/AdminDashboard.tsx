import React, { useEffect, useMemo, useState } from "react";
import {
  Activity,
  Crown,
  Gauge,
  Layers,
  LogOut,
  RefreshCw,
  Trophy,
  Users,
  Clock,
  Database as DbIcon,
  Loader2,
  Ghost,
} from "lucide-react";
import { levelStorage, PRESENCE_FRESH_MS } from "../../utils/levelStorage";
import { AllLeaderboards, LevelMeta, PresenceEntry, SolvedRecord, UserWin } from "../../types/admin";
import { RankedEntry } from "../../types/game";
import { BarList, Histogram, Section, StatCard } from "./ui";

const GRID_SIZES = [5, 6, 7, 8, 9, 10, 11, 12];

const fmtTime = (s: number) => {
  if (!isFinite(s) || s < 0) return "—";
  const m = Math.floor(s / 60);
  const sec = Math.round(s % 60);
  return `${m}:${sec.toString().padStart(2, "0")}`;
};

const fmtDuration = (ms: number) => {
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}min`;
  const h = Math.floor(min / 60);
  return `${h}h${(min % 60).toString().padStart(2, "0")}`;
};

const dayKey = (ts: number) => {
  const d = new Date(ts);
  return `${d.getFullYear()}-${(d.getMonth() + 1).toString().padStart(2, "0")}-${d
    .getDate()
    .toString()
    .padStart(2, "0")}`;
};

const median = (arr: number[]) => {
  if (arr.length === 0) return NaN;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

export const AdminDashboard: React.FC = () => {
  // Données temps réel
  const [gamesWon, setGamesWon] = useState<number | null>(null);
  const [presence, setPresence] = useState<PresenceEntry[]>([]);
  const [now, setNow] = useState(Date.now());

  // Données chargées
  const [leaderboards, setLeaderboards] = useState<AllLeaderboards>({});
  const [levels, setLevels] = useState<LevelMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [lastRefresh, setLastRefresh] = useState<number>(Date.now());

  // Distribution : grille sélectionnée
  const [distGrid, setDistGrid] = useState(8);

  // Progression + victoires par joueur (à la demande)
  const [solved, setSolved] = useState<SolvedRecord[] | null>(null);
  const [wins, setWins] = useState<UserWin[] | null>(null);
  const [solvedLoading, setSolvedLoading] = useState(false);
  const [solvedError, setSolvedError] = useState<string | null>(null);

  const loadData = async () => {
    setLoading(true);
    const [lb, lv] = await Promise.all([levelStorage.getAllLeaderboards(), levelStorage.getAllLevelsMeta()]);
    setLeaderboards(lb);
    setLevels(lv);
    setLoading(false);
    setLastRefresh(Date.now());
  };

  useEffect(() => {
    loadData();
    const unsubWon = levelStorage.subscribeToGamesWon(setGamesWon);
    const unsubPresence = levelStorage.subscribePresenceDetailed(setPresence);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      unsubWon();
      unsubPresence();
      clearInterval(tick);
    };
  }, []);

  const loadSolved = async () => {
    setSolvedLoading(true);
    setSolvedError(null);
    try {
      const data = await levelStorage.getAllUsersStats();
      setSolved(data.solved);
      setWins(data.wins);
    } catch {
      setSolvedError("Lecture refusée. Vérifie que ton UID est bien dans le nœud `admins` et que les règles sont déployées.");
    } finally {
      setSolvedLoading(false);
    }
  };

  // ── Agrégats leaderboards ────────────────────────────────────────────────
  const allEntries = useMemo<RankedEntry[]>(
    () => GRID_SIZES.flatMap((s) => leaderboards[s] ?? []),
    [leaderboards]
  );

  const uniquePlayers = useMemo(() => new Set(allEntries.map((e) => e.userId)).size, [allEntries]);
  const uniqueNames = useMemo(
    () => new Set(allEntries.map((e) => e.playerName.toLowerCase())).size,
    [allEntries]
  );

  const perGrid = useMemo(
    () =>
      GRID_SIZES.map((size) => {
        const rows = leaderboards[size] ?? [];
        const times = rows.map((r) => r.time);
        return {
          size,
          count: rows.length,
          best: times.length ? Math.min(...times) : NaN,
          median: median(times),
          avg: times.length ? times.reduce((a, b) => a + b, 0) / times.length : NaN,
        };
      }),
    [leaderboards]
  );

  // Top joueurs : nombre de grilles où ils sont classés + meilleur rang
  const topPlayers = useMemo(() => {
    const map = new Map<string, { name: string; grids: Set<number>; bestRank: number; entries: number }>();
    for (const e of allEntries) {
      const k = e.playerName.toLowerCase();
      const cur = map.get(k) ?? { name: e.playerName, grids: new Set<number>(), bestRank: Infinity, entries: 0 };
      cur.grids.add(e.gridSize);
      cur.bestRank = Math.min(cur.bestRank, e.rank);
      cur.entries += 1;
      map.set(k, cur);
    }
    return [...map.values()]
      .sort((a, b) => b.grids.size - a.grids.size || a.bestRank - b.bestRank)
      .slice(0, 12);
  }, [allEntries]);

  // Derniers scores
  const recent = useMemo(
    () => [...allEntries].sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0)).slice(0, 15),
    [allEntries]
  );

  // Activité : records par jour sur 14 jours
  const activity = useMemo(() => {
    const days: { label: string; count: number }[] = [];
    const counts = new Map<string, number>();
    for (const e of allEntries) {
      if (!e.timestamp) continue;
      const k = dayKey(e.timestamp);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    for (let i = 13; i >= 0; i--) {
      const d = new Date();
      d.setHours(0, 0, 0, 0);
      d.setDate(d.getDate() - i);
      const k = dayKey(d.getTime());
      days.push({ label: `${d.getDate()}/${d.getMonth() + 1}`, count: counts.get(k) ?? 0 });
    }
    return days;
  }, [allEntries]);

  // Distribution des temps pour la grille sélectionnée
  const timeDistribution = useMemo(() => {
    const rows = leaderboards[distGrid] ?? [];
    const times = rows.map((r) => r.time);
    if (times.length === 0) return [];
    const min = Math.min(...times);
    const max = Math.max(...times);
    const binCount = 10;
    const span = Math.max(max - min, 1);
    const step = span / binCount;
    const bins = Array.from({ length: binCount }, (_, i) => ({
      label: fmtTime(min + i * step),
      count: 0,
    }));
    for (const t of times) {
      let idx = Math.floor((t - min) / step);
      if (idx >= binCount) idx = binCount - 1;
      if (idx < 0) idx = 0;
      bins[idx].count += 1;
    }
    return bins;
  }, [leaderboards, distGrid]);

  // ── Agrégats niveaux ─────────────────────────────────────────────────────
  const levelsByGrid = useMemo(() => {
    const m = new Map<number, number>();
    for (const l of levels) m.set(l.gridSize, (m.get(l.gridSize) ?? 0) + 1);
    return GRID_SIZES.map((s) => ({ label: `${s}×${s}`, value: m.get(s) ?? 0 }));
  }, [levels]);

  const levelsByComplexity = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of levels) m.set(l.complexity, (m.get(l.complexity) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value }));
  }, [levels]);

  // ── Agrégats progression (solved) ────────────────────────────────────────
  const solvedStats = useMemo(() => {
    if (!solved) return null;
    const perUser = new Map<string, number>();
    const perLevel = new Map<string, number>();
    for (const r of solved) {
      perUser.set(r.uid, (perUser.get(r.uid) ?? 0) + 1);
      perLevel.set(r.levelKey, (perLevel.get(r.levelKey) ?? 0) + 1);
    }
    const counts = [...perUser.values()];
    // Histogramme : joueurs par tranche de niveaux résolus
    const buckets = [
      { label: "1", lo: 1, hi: 1 },
      { label: "2-5", lo: 2, hi: 5 },
      { label: "6-10", lo: 6, hi: 10 },
      { label: "11-25", lo: 11, hi: 25 },
      { label: "26-50", lo: 26, hi: 50 },
      { label: "50+", lo: 51, hi: Infinity },
    ];
    const hist = buckets.map((b) => ({
      label: b.label,
      count: counts.filter((c) => c >= b.lo && c <= b.hi).length,
    }));
    const topLevels = [...perLevel.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([key, value]) => ({ label: key.slice(0, 14) + "…", value, hint: key }));
    return {
      totalRecords: solved.length,
      players: perUser.size,
      avgPerPlayer: perUser.size ? solved.length / perUser.size : 0,
      hist,
      topLevels,
    };
  }, [solved]);

  // ── Agrégats victoires attribuées (users/{uid}/games_won) ────────────────
  const winsStats = useMemo(() => {
    if (!wins) return null;
    const attributed = wins.reduce((s, w) => s + w.gamesWon, 0);
    const byGrid = new Map<number, number>();
    for (const w of wins) {
      for (const [size, n] of Object.entries(w.byGrid)) {
        byGrid.set(Number(size), (byGrid.get(Number(size)) ?? 0) + n);
      }
    }
    const topWinners = [...wins]
      .filter((w) => w.gamesWon > 0)
      .sort((a, b) => b.gamesWon - a.gamesWon)
      .slice(0, 12)
      .map((w) => ({ label: w.uid.slice(0, 8) + "…", value: w.gamesWon, hint: w.uid }));
    const perGridBars = GRID_SIZES.map((s) => ({ label: `${s}×${s}`, value: byGrid.get(s) ?? 0 }));
    return {
      attributed,
      players: wins.filter((w) => w.gamesWon > 0).length,
      topWinners,
      perGridBars,
    };
  }, [wins]);

  // Part des victoires attribuées à un joueur vs le compteur global.
  const attributionRate = useMemo(() => {
    if (!winsStats || !gamesWon) return null;
    return Math.min(100, Math.round((winsStats.attributed / gamesWon) * 100));
  }, [winsStats, gamesWon]);

  // Présences "fraîches" (rafraîchies récemment = vraiment en ligne) vs fantômes
  // (onglets fermés brutalement / crashs jamais nettoyés côté Firebase).
  const freshPresence = useMemo(
    () => presence.filter((p) => p.timestamp > now - PRESENCE_FRESH_MS).sort((a, b) => a.timestamp - b.timestamp),
    [presence, now]
  );
  const ghostPresence = useMemo(
    () => presence.filter((p) => p.timestamp <= now - PRESENCE_FRESH_MS).sort((a, b) => a.timestamp - b.timestamp),
    [presence, now]
  );

  return (
    <div className="min-h-screen bg-slate-50">
      {/* Barre supérieure */}
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3">
          <div className="flex items-center gap-2">
            <Crown className="h-5 w-5 text-indigo-600" />
            <span className="font-semibold text-slate-900">Queens Game — Admin</span>
          </div>
          <div className="flex items-center gap-3">
            <span className="hidden text-xs text-slate-400 sm:inline">
              MàJ {new Date(lastRefresh).toLocaleTimeString()}
            </span>
            <button
              onClick={loadData}
              disabled={loading}
              className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
              Actualiser
            </button>
            <button
              onClick={() => levelStorage.adminSignOut()}
              className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-800"
            >
              <LogOut className="h-4 w-4" />
              <span className="hidden sm:inline">Déconnexion</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-6 px-4 py-6">
        {/* Chiffres clés */}
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <StatCard
            label="Parties gagnées"
            value={gamesWon !== null ? gamesWon.toLocaleString() : "…"}
            icon={<Trophy className="h-4 w-4" />}
            accent="text-amber-600"
            live
            sub="Compteur global temps réel"
          />
          <StatCard
            label="En ligne"
            value={freshPresence.length}
            icon={<Users className="h-4 w-4" />}
            accent="text-emerald-600"
            live
            sub={
              ghostPresence.length
                ? `${ghostPresence.length} présence(s) fantôme(s) ignorée(s)`
                : freshPresence.length
                ? "joueur(s) actif(s)"
                : "personne connectée"
            }
          />
          <StatCard
            label="Joueurs classés"
            value={uniquePlayers.toLocaleString()}
            icon={<Gauge className="h-4 w-4" />}
            accent="text-indigo-600"
            sub={`${uniqueNames} pseudo(s) distinct(s)`}
          />
          <StatCard
            label="Niveaux en cache"
            value={levels.length.toLocaleString()}
            icon={<DbIcon className="h-4 w-4" />}
            accent="text-slate-900"
            sub="generated_levels_v1"
          />
        </div>

        {/* Activité + En ligne */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="lg:col-span-2">
            <Section title="Records enregistrés — 14 derniers jours" icon={<Activity className="h-4 w-4 text-indigo-500" />}>
              <Histogram bins={activity} />
              <p className="mt-3 text-xs text-slate-400">
                Chaque barre = nombre de records (meilleurs temps) enregistrés ce jour-là. C'est un indicateur
                d'activité, à ne pas confondre avec les {gamesWon?.toLocaleString() ?? "—"} parties gagnées : seuls les
                records personnels créent une entrée horodatée.
              </p>
            </Section>
          </div>
          <Section title="Connectés maintenant" icon={<Users className="h-4 w-4 text-emerald-500" />}>
            {freshPresence.length === 0 ? (
              <p className="text-sm text-slate-400">Personne en ligne.</p>
            ) : (
              <ul className="space-y-2">
                {freshPresence.map((p) => (
                  <li key={p.uid} className="flex items-center justify-between text-sm">
                    <span className="flex items-center gap-2 text-slate-600">
                      <span className="h-2 w-2 rounded-full bg-emerald-500" />
                      <span className="font-mono text-xs text-slate-400">{p.uid.slice(0, 8)}…</span>
                    </span>
                    <span className="flex items-center gap-1 text-xs text-slate-400">
                      <Clock className="h-3 w-3" />
                      {p.timestamp ? fmtDuration(now - p.timestamp) : "—"}
                    </span>
                  </li>
                ))}
              </ul>
            )}

            {ghostPresence.length > 0 && (
              <div className="mt-4 border-t border-slate-100 pt-3">
                <p className="mb-2 flex items-center gap-1.5 text-xs font-medium text-amber-600">
                  <Ghost className="h-3.5 w-3.5" />
                  {ghostPresence.length} présence(s) fantôme(s)
                </p>
                <ul className="space-y-1.5">
                  {ghostPresence.map((p) => (
                    <li key={p.uid} className="flex items-center justify-between text-xs text-slate-400">
                      <span className="font-mono">{p.uid.slice(0, 8)}…</span>
                      <span>inactive depuis {p.timestamp ? fmtDuration(now - p.timestamp) : "—"}</span>
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-[11px] leading-snug text-slate-400">
                  Entrées jamais nettoyées (onglet fermé brutalement). Déjà exclues du compteur ; supprimables
                  dans la console Firebase (<code>presence/users</code>).
                </p>
              </div>
            )}
          </Section>
        </div>

        {/* Leaderboards par grille */}
        <Section title="Classements par taille de grille" icon={<Trophy className="h-4 w-4 text-amber-500" />}>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-400">
                  <th className="pb-2 pr-4 font-medium">Grille</th>
                  <th className="pb-2 pr-4 font-medium">Joueurs classés</th>
                  <th className="pb-2 pr-4 font-medium">Meilleur temps</th>
                  <th className="pb-2 pr-4 font-medium">Médian</th>
                  <th className="pb-2 font-medium">Moyen</th>
                </tr>
              </thead>
              <tbody>
                {perGrid.map((g) => (
                  <tr key={g.size} className="border-b border-slate-100 last:border-0">
                    <td className="py-2 pr-4 font-medium text-slate-700">{g.size}×{g.size}</td>
                    <td className="py-2 pr-4 tabular-nums text-slate-600">{g.count}</td>
                    <td className="py-2 pr-4 tabular-nums text-emerald-600">{fmtTime(g.best)}</td>
                    <td className="py-2 pr-4 tabular-nums text-slate-600">{fmtTime(g.median)}</td>
                    <td className="py-2 tabular-nums text-slate-600">{fmtTime(g.avg)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>

        {/* Distribution des temps + Top joueurs */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Section
            title="Distribution des temps"
            icon={<Gauge className="h-4 w-4 text-indigo-500" />}
            right={
              <select
                value={distGrid}
                onChange={(e) => setDistGrid(Number(e.target.value))}
                className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-sm text-slate-700"
              >
                {GRID_SIZES.map((s) => (
                  <option key={s} value={s}>
                    {s}×{s}
                  </option>
                ))}
              </select>
            }
          >
            <Histogram bins={timeDistribution} emptyLabel="Aucun score sur cette grille" />
            <p className="mt-3 text-xs text-slate-400">Répartition des meilleurs temps des joueurs (axe : temps).</p>
          </Section>

          <Section title="Top joueurs" icon={<Crown className="h-4 w-4 text-amber-500" />}>
            <BarList
              color="bg-amber-500"
              items={topPlayers.map((p) => ({
                label: p.name,
                value: p.grids.size,
                hint: `${p.entries} score(s), meilleur rang #${p.bestRank}`,
              }))}
              format={(v) => `${v} grille${v > 1 ? "s" : ""}`}
              emptyLabel="Aucun joueur classé"
            />
            <p className="mt-3 text-xs text-slate-400">Classé par nombre de grilles où le joueur figure.</p>
          </Section>
        </div>

        {/* Niveaux générés */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Section title="Niveaux en cache par grille" icon={<Layers className="h-4 w-4 text-slate-500" />}>
            <BarList color="bg-slate-400" items={levelsByGrid} />
          </Section>
          <Section title="Niveaux par complexité" icon={<Layers className="h-4 w-4 text-slate-500" />}>
            <BarList color="bg-indigo-400" items={levelsByComplexity} emptyLabel="Aucune donnée de complexité" />
          </Section>
        </div>

        {/* Derniers scores */}
        <Section title="Derniers records" icon={<Activity className="h-4 w-4 text-indigo-500" />}>
          {recent.length === 0 ? (
            <p className="text-sm text-slate-400">Aucun score.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {recent.map((e) => (
                <li key={e.key} className="flex items-center justify-between py-2 text-sm">
                  <span className="flex items-center gap-3">
                    <span className="inline-flex h-6 w-10 items-center justify-center rounded bg-slate-100 text-xs font-medium text-slate-600">
                      {e.gridSize}×{e.gridSize}
                    </span>
                    <span className="font-medium text-slate-700">{e.playerName}</span>
                  </span>
                  <span className="flex items-center gap-4 text-xs">
                    <span className="tabular-nums text-emerald-600">{fmtTime(e.time)}</span>
                    <span className="w-28 text-right text-slate-400">
                      {e.timestamp ? new Date(e.timestamp).toLocaleString() : "—"}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Section>

        {/* Progression joueurs (à la demande) */}
        <Section
          title="Joueurs — progression & victoires"
          icon={<Users className="h-4 w-4 text-indigo-500" />}
          right={
            <button
              onClick={loadSolved}
              disabled={solvedLoading}
              className="flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-sm font-medium text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
            >
              {solvedLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <DbIcon className="h-4 w-4" />}
              {solved ? "Recharger" : "Charger les joueurs"}
            </button>
          }
        >
          {solvedError && <p className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-600">{solvedError}</p>}
          {!solved && !solvedError && (
            <p className="text-sm text-slate-400">
              Lecture globale de l'arbre <code className="rounded bg-slate-100 px-1">users</code> (réservée admin) :
              progression (<code className="rounded bg-slate-100 px-1">solved_levels</code>) et victoires attribuées
              (<code className="rounded bg-slate-100 px-1">games_won</code>). Chargée uniquement sur demande.
            </p>
          )}

          {winsStats && (
            <div className="mb-6 space-y-5">
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                <StatCard
                  label="Victoires attribuées"
                  value={winsStats.attributed.toLocaleString()}
                  icon={<Trophy className="h-4 w-4" />}
                  accent="text-amber-600"
                  sub={
                    attributionRate !== null
                      ? `${attributionRate}% des ${gamesWon?.toLocaleString() ?? "—"} parties gagnées`
                      : "depuis l'activation du suivi"
                  }
                />
                <StatCard label="Joueurs gagnants" value={winsStats.players.toLocaleString()} accent="text-emerald-600" />
                <StatCard
                  label="Non attribuées (historique)"
                  value={Math.max((gamesWon ?? 0) - winsStats.attributed, 0).toLocaleString()}
                  accent="text-slate-900"
                  sub="victoires d'avant le suivi"
                />
              </div>
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                <div>
                  <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Top joueurs par victoires
                  </h3>
                  <BarList
                    color="bg-amber-500"
                    items={winsStats.topWinners}
                    format={(v) => `${v} victoire${v > 1 ? "s" : ""}`}
                    emptyLabel="Aucune victoire attribuée pour l'instant"
                  />
                </div>
                <div>
                  <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Victoires attribuées par grille
                  </h3>
                  <BarList color="bg-indigo-400" items={winsStats.perGridBars} />
                </div>
              </div>
              <p className="text-xs text-slate-400">
                L'attribution démarre au déploiement de cette fonctionnalité : les victoires antérieures restent
                comptées globalement mais sans joueur associé.
              </p>
            </div>
          )}
          {solvedStats && (
            <div className="space-y-5">
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                <StatCard label="Niveaux résolus (total)" value={solvedStats.totalRecords.toLocaleString()} accent="text-indigo-600" />
                <StatCard label="Joueurs avec progression" value={solvedStats.players.toLocaleString()} accent="text-emerald-600" />
                <StatCard label="Moyenne / joueur" value={solvedStats.avgPerPlayer.toFixed(1)} accent="text-slate-900" />
              </div>
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                <div>
                  <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Joueurs par niveaux résolus
                  </h3>
                  <Histogram bins={solvedStats.hist} color="#10b981" />
                </div>
                <div>
                  <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Niveaux les plus résolus
                  </h3>
                  <BarList color="bg-indigo-500" items={solvedStats.topLevels} />
                </div>
              </div>
            </div>
          )}
        </Section>

        <p className="pb-6 text-center text-xs text-slate-400">
          Données lues en direct depuis Firebase. Les parties gagnées alimentent un compteur global et, depuis
          l'activation du suivi, sont aussi attribuées au joueur ; les classements ne gardent que le meilleur temps
          par joueur et par grille.
        </p>
      </main>
    </div>
  );
};

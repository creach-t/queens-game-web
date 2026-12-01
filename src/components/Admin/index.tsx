import React, { useEffect, useState } from "react";
import { Crown, Loader2, Lock, LogOut } from "lucide-react";
import { levelStorage } from "../../utils/levelStorage";
import { AdminDashboard } from "./AdminDashboard";

type AuthPhase = "loading" | "anonymous" | "not-admin" | "admin";

export const AdminApp: React.FC = () => {
  const [phase, setPhase] = useState<AuthPhase>("loading");

  // Formulaire
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const unsub = levelStorage.subscribeAuth(async (user) => {
      if (!user || user.isAnonymous) {
        setPhase("anonymous");
        return;
      }
      setPhase("loading");
      const isAdmin = await levelStorage.checkIsAdmin();
      setPhase(isAdmin ? "admin" : "not-admin");
    });
    return unsub;
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    const res = await levelStorage.adminSignIn(email.trim(), password);
    if (!res.ok) setError(res.error ?? "Échec de connexion");
    setSubmitting(false);
    // Le changement d'état est géré par subscribeAuth.
  };

  if (phase === "admin") return <AdminDashboard />;

  if (phase === "loading") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <Loader2 className="h-6 w-6 animate-spin text-slate-400" />
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-slate-100 to-slate-200 px-4">
      <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-8 shadow-lg">
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-indigo-100">
            <Crown className="h-6 w-6 text-indigo-600" />
          </div>
          <h1 className="text-lg font-semibold text-slate-900">Admin — Queens Game</h1>
          <p className="mt-1 text-sm text-slate-500">Accès réservé</p>
        </div>

        {phase === "not-admin" ? (
          <div className="space-y-4 text-center">
            <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-700">
              Connecté, mais ce compte n'est pas administrateur.
            </p>
            <button
              onClick={() => levelStorage.adminSignOut()}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50"
            >
              <LogOut className="h-4 w-4" />
              Se déconnecter
            </button>
          </div>
        ) : (
          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">E-mail</label>
              <input
                type="email"
                autoComplete="username"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100"
                placeholder="admin@exemple.fr"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Mot de passe</label>
              <input
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100"
                placeholder="••••••••"
              />
            </div>
            {error && <p className="rounded-lg bg-red-50 p-2.5 text-sm text-red-600">{error}</p>}
            <button
              type="submit"
              disabled={submitting}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
            >
              {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Lock className="h-4 w-4" />}
              Se connecter
            </button>
          </form>
        )}
      </div>
    </div>
  );
};

export default AdminApp;

import { initializeApp, FirebaseOptions } from "firebase/app";
import { Auth, User, getAuth, onAuthStateChanged, signInAnonymously, signInWithEmailAndPassword, signOut } from "firebase/auth";
import { Database, DatabaseReference, get, getDatabase, ref, push, query, orderByChild, limitToFirst, onValue, onDisconnect } from "firebase/database";
import { REGION_COLORS } from "../constants";
import { StoredLevel, GameState, LeaderboardEntry, LeaderboardData, SaveScoreResult, LeaderboardPage, RankedEntry } from "../types/game";
import { AllLeaderboards, LevelMeta, PresenceEntry, SolvedRecord, UserWin, UsersStats } from "../types/admin";

/** Sur la route /admin on ne force PAS la connexion anonyme : l'admin se connecte en e-mail/mot de passe. */
const IS_ADMIN_ROUTE =
  typeof window !== "undefined" &&
  window.location.pathname.replace(/\/+$/, "") === "/admin";

/** Intervalle de rafraîchissement de la présence (heartbeat), en ms. */
const PRESENCE_HEARTBEAT_MS = 60_000;
/**
 * Fenêtre de fraîcheur : une présence n'est comptée "en ligne" que si son timestamp
 * a été rafraîchi dans ce délai. Évite de compter les présences fantômes (onglets
 * fermés brutalement, crashs) qui ne se nettoient jamais côté Firebase.
 */
export const PRESENCE_FRESH_MS = 5 * 60_000;

/** Compte uniquement les présences rafraîchies récemment (ignore les fantômes). */
function countFreshPresence(val: Record<string, { timestamp?: number }>): number {
  const now = Date.now();
  return Object.values(val).filter((v) => (v?.timestamp ?? 0) > now - PRESENCE_FRESH_MS).length;
}

class LevelStorage {
  private db: Database | null = null;
  private auth: Auth | null = null;
  private isAvailable: boolean = false;
  private isAuthenticated: boolean = false;
  private authPromise: Promise<void> | null = null;

  // Cache pour éviter les requêtes répétées
  private leaderboardCache: Map<number, { data: LeaderboardData; timestamp: number }> = new Map();
  private readonly CACHE_DURATION = 30000; // 30 secondes

  // Presence tracking
  private presenceHeartbeat: ReturnType<typeof setInterval> | null = null;
  private presenceUnsubscribe: (() => void) | null = null;
  private userPresenceRef: DatabaseReference | null = null;
  private onlineCountUnsubscribe: (() => void) | null = null;

  constructor(firebaseConfig: FirebaseOptions) {
    try {
      if (!firebaseConfig.databaseURL) {
        throw new Error("Configuration Firebase invalide : databaseURL manquant");
      }

      const app = initializeApp(firebaseConfig);
      this.db = getDatabase(app);
      this.auth = getAuth(app);
      this.isAvailable = true;

      this.authPromise = this.initAuth();
    } catch (error) {
      console.error("Erreur initialisation Firebase:", error);
      this.isAvailable = false;
    }
  }

  private async initAuth(): Promise<void> {
    const auth = this.auth;
    if (!auth) return;

    return new Promise((resolve) => {
      onAuthStateChanged(auth, async (user) => {
        if (user) {
          this.isAuthenticated = true;
          resolve();
        } else if (IS_ADMIN_ROUTE) {
          // Page admin : pas de connexion anonyme, on attend le login e-mail.
          this.isAuthenticated = false;
          resolve();
        } else {
          try {
            await signInAnonymously(auth);
          } catch (error) {
            console.error("Erreur authentification anonyme:", error);
            resolve();
          }
        }
      });
    });
  }

  private async waitForAuth(): Promise<boolean> {
    if (!this.isAvailable || !this.authPromise) {
      return false;
    }

    try {
      await this.authPromise;
      return this.isAuthenticated;
    } catch {
      return false;
    }
  }

  /**
   * Récupère le nombre de niveaux disponibles par taille de grille
   */
  async getLevelCounts(): Promise<Record<number, number>> {
    if (!this.isAvailable || !this.db) {
      return {};
    }

    try {
      const levelsRef = ref(this.db, "generated_levels_v1");
      const snapshot = await get(levelsRef);

      if (!snapshot.exists()) {
        return {};
      }

      const allLevels = snapshot.val();
      const counts: Record<number, number> = {};

      for (const level of Object.values(allLevels)) {
        const levelData = level as any;
        const gridSize = levelData.gridSize;
        counts[gridSize] = (counts[gridSize] || 0) + 1;
      }

      return counts;
    } catch (error) {
      console.warn("Erreur récupération compteurs:", error);
      return {};
    }
  }

  /**
   * Récupère un niveau aléatoire depuis Firebase avec pondération
   * Favorise les niveaux non-résolus (70% chance) vs résolus (30% chance)
   */
  async getRandomLevel(
    gridSize: number,
    complexity?: string
  ): Promise<StoredLevel | null> {
    if (!this.isAvailable || !this.db) {
      return null;
    }

    try {
      await this.waitForAuth();

      const levelsRef = ref(this.db, "generated_levels_v1");
      const snapshot = await get(levelsRef);

      if (!snapshot.exists()) {
        return null;
      }

      const allLevels = snapshot.val();
      const matchingLevels: { key: string; data: any }[] = [];

      // Filtrer par gridSize + complexité
      for (const [key, level] of Object.entries(allLevels)) {
        const levelData = level as any;
        if (levelData.gridSize === gridSize) {
          if (!complexity || levelData.complexity === complexity) {
            matchingLevels.push({ key, data: levelData });
          }
        }
      }

      if (matchingLevels.length === 0) {
        return null;
      }

      // Charger les niveaux résolus
      const solvedSet = await this.getSolvedLevels();

      // Séparer résolus vs non-résolus
      const unsolvedLevels = matchingLevels.filter(l => !solvedSet.has(l.key));
      const solvedLevels = matchingLevels.filter(l => solvedSet.has(l.key));

      console.log(`[LevelSelection] ${unsolvedLevels.length} non-résolus, ${solvedLevels.length} résolus`);

      // Pondération: 70% non-résolus, 30% résolus
      let selectedLevel: { key: string; data: any };

      if (unsolvedLevels.length > 0 && (solvedLevels.length === 0 || Math.random() < 0.7)) {
        // Choisir un niveau non-résolu
        selectedLevel = unsolvedLevels[Math.floor(Math.random() * unsolvedLevels.length)];
        console.log(`[LevelSelection] Niveau non-résolu sélectionné: ${selectedLevel.key}`);
      } else if (solvedLevels.length > 0) {
        // Choisir un niveau résolu (30% chance ou si pas de non-résolus)
        selectedLevel = solvedLevels[Math.floor(Math.random() * solvedLevels.length)];
        console.log(`[LevelSelection] Niveau résolu re-sélectionné: ${selectedLevel.key}`);
      } else {
        // Fallback (ne devrait jamais arriver)
        selectedLevel = matchingLevels[Math.floor(Math.random() * matchingLevels.length)];
      }

      return {
        key: selectedLevel.key,
        gridSize: selectedLevel.data.gridSize,
        complexity: selectedLevel.data.complexity,
        regions: selectedLevel.data.regions,
        createdAt: selectedLevel.data.createdAt,
      };
    } catch {
      return null;
    }
  }

  /**
   * Enregistre un score dans le leaderboard (une entrée par joueur et par taille de grille).
   * Règle : on garde toujours le meilleur temps du joueur.
   * Renvoie un résultat explicite (statut + rang + total) pour un feedback UI clair :
   *  - created   : première fois que ce joueur est classé sur cette grille
   *  - improved  : le joueur avait déjà un score, celui-ci est meilleur → mis à jour
   *  - unchanged : le joueur avait déjà un meilleur (ou égal) temps → rien n'est écrit
   *  - error     : Firebase indisponible / non authentifié
   */
  async saveScore(
    gridSize: number,
    time: number,
    playerName: string
  ): Promise<SaveScoreResult> {
    if (!this.isAvailable || !this.db || !this.auth?.currentUser) {
      return { status: "error", time };
    }

    try {
      const userId = this.auth.currentUser.uid;
      const leaderboardRef = ref(this.db, `leaderboards/grid_${gridSize}`);
      const snapshot = await get(leaderboardRef);

      // Collecte de toutes les entrées + repérage du meilleur temps existant du joueur
      const nameLower = playerName.toLowerCase();
      const rows: { key: string; time: number; nameLower: string }[] = [];
      let existingEntryKey: string | null = null;
      let existingBestTime: number | null = null;

      if (snapshot.exists()) {
        snapshot.forEach((child) => {
          const entry = child.val() as LeaderboardEntry;
          rows.push({ key: child.key as string, time: entry.time, nameLower: entry.playerName.toLowerCase() });
          if (entry.playerName.toLowerCase() === nameLower) {
            if (existingBestTime === null || entry.time < existingBestTime) {
              existingBestTime = entry.time;
              existingEntryKey = child.key;
            }
          }
        });
      }

      // Déterminer le statut et le temps effectif du joueur après l'opération
      let status: SaveScoreResult["status"];
      let effectiveTime: number;
      const entry: LeaderboardEntry = { userId, playerName, time, timestamp: Date.now(), gridSize };

      if (existingBestTime === null) {
        status = "created";
        effectiveTime = time;
        await push(leaderboardRef, entry);
        rows.push({ key: "__new__", time, nameLower });
        console.log(`[Leaderboard] Nouveau score pour ${playerName}: ${time}s`);
      } else if (time < existingBestTime) {
        status = "improved";
        effectiveTime = time;
        const { set } = await import("firebase/database");
        await set(ref(this.db, `leaderboards/grid_${gridSize}/${existingEntryKey!}`), entry);
        const r = rows.find((x) => x.key === existingEntryKey);
        if (r) r.time = time;
        console.log(`[Leaderboard] Record amélioré pour ${playerName}: ${existingBestTime}s → ${time}s`);
      } else {
        status = "unchanged";
        effectiveTime = existingBestTime;
        console.log(`[Leaderboard] Score conservé pour ${playerName}: meilleur temps ${existingBestTime}s (run ${time}s)`);
      }

      // Rang : 1 + nombre de joueurs strictement plus rapides.
      // On réduit au meilleur temps par nom pour être robuste aux éventuels doublons legacy.
      const bestByName = new Map<string, number>();
      for (const r of rows) {
        const cur = bestByName.get(r.nameLower);
        if (cur === undefined || r.time < cur) bestByName.set(r.nameLower, r.time);
      }
      const times = [...bestByName.values()];
      const total = times.length;
      const rank = 1 + times.filter((t) => t < effectiveTime).length;

      // N'invalider le cache que si le classement a effectivement changé
      if (status !== "unchanged") {
        this.invalidateLeaderboardCache(gridSize);
      }

      return {
        status,
        time,
        previousBestTime: existingBestTime ?? undefined,
        rank,
        total,
      };
    } catch (error) {
      console.error("Erreur sauvegarde score:", error);
      return { status: "error", time };
    }
  }

  /**
   * Récupère une page du leaderboard complet, triée par temps croissant.
   * Pagination par curseur (`startAfter`) — ne lit jamais toute la collection.
   * @param startRank rang absolu de la première entrée de la page (1 pour la 1ʳᵉ page)
   */
  async getLeaderboardPage(
    gridSize: number,
    pageSize: number,
    cursor?: { time: number; key: string } | null,
    startRank: number = 1
  ): Promise<LeaderboardPage> {
    if (!this.isAvailable || !this.db) {
      return { entries: [], nextCursor: null, hasMore: false };
    }

    try {
      const { startAfter } = await import("firebase/database");
      const base = ref(this.db, `leaderboards/grid_${gridSize}`);

      // pageSize + 1 pour savoir s'il reste une page suivante
      const q = cursor
        ? query(base, orderByChild("time"), startAfter(cursor.time, cursor.key), limitToFirst(pageSize + 1))
        : query(base, orderByChild("time"), limitToFirst(pageSize + 1));

      const snapshot = await get(q);
      if (!snapshot.exists()) {
        return { entries: [], nextCursor: null, hasMore: false };
      }

      const raw: { key: string; entry: LeaderboardEntry }[] = [];
      snapshot.forEach((child) => {
        raw.push({ key: child.key as string, entry: child.val() as LeaderboardEntry });
      });

      const hasMore = raw.length > pageSize;
      const pageRows = hasMore ? raw.slice(0, pageSize) : raw;

      const entries: RankedEntry[] = pageRows.map((r, i) => ({
        ...r.entry,
        key: r.key,
        rank: startRank + i,
      }));

      const last = pageRows[pageRows.length - 1];
      const nextCursor = hasMore && last ? { time: last.entry.time, key: last.key } : null;

      return { entries, nextCursor, hasMore };
    } catch (error) {
      console.error("Erreur récupération page leaderboard:", error);
      return { entries: [], nextCursor: null, hasMore: false };
    }
  }

  /** UID de l'utilisateur anonyme courant (pour surligner ses propres entrées) */
  getCurrentUserId(): string | null {
    return this.auth?.currentUser?.uid ?? null;
  }

  /**
   * Récupère le top 3 des scores pour une taille de grille (avec cache)
   */
  async getLeaderboard(gridSize: number): Promise<LeaderboardData> {
    if (!this.isAvailable || !this.db) {
      return { entries: [] };
    }

    // Vérifier le cache
    const cached = this.leaderboardCache.get(gridSize);
    const now = Date.now();
    if (cached && (now - cached.timestamp) < this.CACHE_DURATION) {
      console.log(`[Cache] Leaderboard ${gridSize}x${gridSize} depuis cache`);
      return cached.data;
    }

    try {
      console.log(`[Firebase] Chargement leaderboard ${gridSize}x${gridSize}`);
      const leaderboardRef = ref(this.db, `leaderboards/grid_${gridSize}`);
      const topQuery = query(leaderboardRef, orderByChild("time"), limitToFirst(3));
      const snapshot = await get(topQuery);

      if (!snapshot.exists()) {
        const emptyData = { entries: [] };
        this.leaderboardCache.set(gridSize, { data: emptyData, timestamp: now });
        return emptyData;
      }

      const entries: LeaderboardEntry[] = [];
      snapshot.forEach((child) => {
        entries.push(child.val() as LeaderboardEntry);
      });

      // Trier par temps (croissant)
      entries.sort((a, b) => a.time - b.time);

      // Trouver le meilleur score de l'utilisateur actuel
      let userBest: LeaderboardEntry | undefined;
      if (this.auth?.currentUser) {
        const userId = this.auth.currentUser.uid;
        userBest = entries.find((e) => e.userId === userId);
      }

      const result = { entries: entries.slice(0, 3), userBest };

      // Mettre en cache
      this.leaderboardCache.set(gridSize, { data: result, timestamp: now });

      return result;
    } catch (error) {
      console.error("Erreur récupération leaderboard:", error);
      return { entries: [] };
    }
  }

  /**
   * Invalide le cache du leaderboard pour une taille de grille
   */
  invalidateLeaderboardCache(gridSize: number): void {
    this.leaderboardCache.delete(gridSize);
    console.log(`[Cache] Invalidé pour ${gridSize}x${gridSize}`);
  }

  /**
   * Démarre le suivi de présence pour l'utilisateur actuel
   */
  async startPresenceTracking(): Promise<void> {
    if (!this.isAvailable || !this.db) {
      console.warn('[Presence] Firebase non disponible');
      return;
    }

    await this.waitForAuth();

    if (!this.auth?.currentUser) {
      console.warn('[Presence] Utilisateur non authentifié');
      return;
    }

    const userId = this.auth.currentUser.uid;
    this.userPresenceRef = ref(this.db, `presence/users/${userId}`);

    // Surveiller l'état de connexion
    const connectedRef = ref(this.db, '.info/connected');

    const unsubscribe = onValue(connectedRef, async (snapshot) => {
      if (snapshot.val() === true) {
        // Guard: vérifier que la référence existe toujours
        if (!this.userPresenceRef) {
          console.warn('[Presence] Référence nulle, reconnexion ignorée');
          return;
        }

        // Connecté - définir la présence
        const { set } = await import("firebase/database");
        await set(this.userPresenceRef, {
          timestamp: Date.now()
        });

        // Guard avant onDisconnect
        if (this.userPresenceRef) {
          onDisconnect(this.userPresenceRef).remove();
        }

        // Heartbeat : rafraîchit périodiquement le timestamp tant que l'onglet vit,
        // pour qu'une vraie session reste "fraîche" et qu'une session morte expire.
        if (this.presenceHeartbeat) clearInterval(this.presenceHeartbeat);
        this.presenceHeartbeat = setInterval(() => {
          if (this.userPresenceRef) {
            set(this.userPresenceRef, { timestamp: Date.now() }).catch(() => {});
          }
        }, PRESENCE_HEARTBEAT_MS);

        console.log('[Presence] Utilisateur marqué en ligne');
      }
    });

    this.presenceUnsubscribe = unsubscribe;
  }

  /**
   * S'abonne au nombre de joueurs en ligne
   * @param callback Fonction appelée avec le nombre de joueurs en ligne
   * @returns Fonction de désabonnement
   */
  subscribeToOnlineCount(callback: (count: number) => void): () => void {
    const db = this.db;
    if (!this.isAvailable || !db) {
      callback(0);
      return () => {};
    }

    // Attendre l'authentification avant de s'abonner
    this.waitForAuth().then((isAuthenticated) => {
      if (!isAuthenticated) {
        console.warn('[Presence] Lecture impossible: non authentifié');
        callback(0);
        return;
      }

      const presenceRef = ref(db, 'presence/users');

      const unsubscribe = onValue(presenceRef, (snapshot) => {
        const count = snapshot.exists()
          ? countFreshPresence(snapshot.val())
          : 0;

        console.log(`[Presence] ${count} joueur(s) en ligne (frais)`);
        callback(count);
      }, (error) => {
        console.error('[Presence] Erreur listener:', error);
        callback(0);
      });

      // Stocker pour cleanup
      this.onlineCountUnsubscribe = unsubscribe;
    });

    // Retourner fonction de cleanup
    return () => {
      if (this.onlineCountUnsubscribe) {
        this.onlineCountUnsubscribe();
        this.onlineCountUnsubscribe = null;
      }
    };
  }

  /**
   * Arrête le suivi de présence
   */
  async stopPresenceTracking(): Promise<void> {
    // Arrêter le heartbeat
    if (this.presenceHeartbeat) {
      clearInterval(this.presenceHeartbeat);
      this.presenceHeartbeat = null;
    }

    // CRITIQUE: Désabonner le listener AVANT de nullifier la référence
    if (this.presenceUnsubscribe) {
      this.presenceUnsubscribe();
      this.presenceUnsubscribe = null;
    }

    // Ensuite supprimer la présence
    if (this.userPresenceRef) {
      try {
        const { remove } = await import("firebase/database");
        await remove(this.userPresenceRef);
        console.log('[Presence] Utilisateur marqué hors ligne');
      } catch (error) {
        console.error('[Presence] Erreur suppression:', error);
      }
      this.userPresenceRef = null;
    }
  }

  /**
   * Incrémente le compteur de parties gagnées
   */
  async incrementGamesWon(gridSize?: number): Promise<void> {
    if (!this.isAvailable || !this.db) {
      return;
    }

    try {
      const { runTransaction } = await import("firebase/database");

      // 1) Compteur global (toujours autorisé, public)
      await runTransaction(ref(this.db, "stats/total_games_won"), (v) => (v || 0) + 1);
      console.log(`[Stats] Partie gagnée incrémentée`);

      // 2) Attribution au joueur courant (best-effort : requiert les règles
      //    users/{uid}/games_won). En cas de refus, le compteur global reste correct.
      const uid = this.auth?.currentUser?.uid;
      if (uid) {
        try {
          await runTransaction(ref(this.db, `users/${uid}/games_won`), (v) => (v || 0) + 1);
          if (typeof gridSize === "number") {
            await runTransaction(ref(this.db, `users/${uid}/wins_by_grid/${gridSize}`), (v) => (v || 0) + 1);
          }
        } catch (e) {
          console.warn("[Stats] Attribution de la victoire au joueur impossible (règles à publier ?)", e);
        }
      }
    } catch (error) {
      console.error("Erreur incrémentation parties gagnées:", error);
    }
  }

  /**
   * S'abonner au compteur de parties gagnées (temps réel)
   */
  subscribeToGamesWon(callback: (count: number) => void): () => void {
    if (!this.isAvailable || !this.db) {
      callback(0);
      return () => {};
    }

    const statsRef = ref(this.db, 'stats/total_games_won');
    const unsubscribe = onValue(statsRef, (snapshot) => {
      const count = snapshot.exists() ? (snapshot.val() as number) : 0;
      console.log(`[Stats] Parties gagnées mises à jour: ${count}`);
      callback(count);
    });

    return unsubscribe;
  }

  /**
   * Marque un niveau comme résolu pour l'utilisateur actuel
   */
  async markLevelAsSolved(levelKey: string): Promise<void> {
    if (!this.isAvailable || !this.db || !this.auth?.currentUser) {
      return;
    }

    try {
      const { set } = await import("firebase/database");
      const userId = this.auth.currentUser.uid;
      const solvedRef = ref(this.db, `users/${userId}/solved_levels/${levelKey}`);

      await set(solvedRef, {
        timestamp: Date.now(),
      });

      console.log(`[SolvedLevels] Niveau ${levelKey} marqué comme résolu`);
    } catch (error) {
      console.error("Erreur marquage niveau résolu:", error);
    }
  }

  /**
   * Récupère les niveaux résolus par l'utilisateur
   */
  async getSolvedLevels(): Promise<Set<string>> {
    if (!this.isAvailable || !this.db || !this.auth?.currentUser) {
      return new Set();
    }

    try {
      const userId = this.auth.currentUser.uid;
      const solvedRef = ref(this.db, `users/${userId}/solved_levels`);
      const snapshot = await get(solvedRef);

      if (!snapshot.exists()) {
        return new Set();
      }

      const solvedKeys = Object.keys(snapshot.val());
      console.log(`[SolvedLevels] ${solvedKeys.length} niveaux résolus chargés`);
      return new Set(solvedKeys);
    } catch (error) {
      console.error("Erreur récupération niveaux résolus:", error);
      return new Set();
    }
  }

  // ────────────────────────────────────────────────────────────────────────
  // ADMIN — authentification e-mail/mot de passe + lectures agrégées
  // Toutes ces lectures reposent sur les règles Firebase (nœud `admins/{uid}`).
  // ────────────────────────────────────────────────────────────────────────

  /** Utilisateur Firebase courant (null si déconnecté). */
  getCurrentUser(): User | null {
    return this.auth?.currentUser ?? null;
  }

  /** S'abonne à l'état d'auth Firebase. Renvoie une fonction de désabonnement. */
  subscribeAuth(callback: (user: User | null) => void): () => void {
    if (!this.auth) {
      callback(null);
      return () => {};
    }
    return onAuthStateChanged(this.auth, callback);
  }

  /** Connexion admin par e-mail / mot de passe. */
  async adminSignIn(email: string, password: string): Promise<{ ok: boolean; error?: string }> {
    if (!this.isAvailable || !this.auth) {
      return { ok: false, error: "Firebase indisponible" };
    }
    try {
      await signInWithEmailAndPassword(this.auth, email, password);
      this.isAuthenticated = true;
      return { ok: true };
    } catch (error: any) {
      const code = error?.code ?? "";
      const msg =
        code === "auth/invalid-credential" || code === "auth/wrong-password" || code === "auth/user-not-found"
          ? "E-mail ou mot de passe incorrect"
          : code === "auth/too-many-requests"
          ? "Trop de tentatives, réessaie plus tard"
          : "Échec de connexion";
      return { ok: false, error: msg };
    }
  }

  /** Déconnexion de l'admin. */
  async adminSignOut(): Promise<void> {
    if (this.auth) {
      await signOut(this.auth);
      this.isAuthenticated = false;
    }
  }

  /**
   * Vérifie que l'utilisateur courant est admin (présent dans le nœud `admins`).
   * Repose sur les règles : seul un admin peut lire `admins/{uid}`.
   */
  async checkIsAdmin(): Promise<boolean> {
    if (!this.isAvailable || !this.db || !this.auth?.currentUser) {
      return false;
    }
    try {
      const uid = this.auth.currentUser.uid;
      const snapshot = await get(ref(this.db, `admins/${uid}`));
      return snapshot.exists() && snapshot.val() !== false;
    } catch {
      return false;
    }
  }

  /**
   * Lit l'intégralité des leaderboards (grilles 5→12), triés par temps croissant,
   * chaque entrée enrichie de sa clé et de son rang.
   */
  async getAllLeaderboards(): Promise<AllLeaderboards> {
    const result: AllLeaderboards = {};
    if (!this.isAvailable || !this.db) return result;

    const sizes = [5, 6, 7, 8, 9, 10, 11, 12];
    await Promise.all(
      sizes.map(async (size) => {
        try {
          const q = query(ref(this.db!, `leaderboards/grid_${size}`), orderByChild("time"));
          const snapshot = await get(q);
          if (!snapshot.exists()) {
            result[size] = [];
            return;
          }
          const rows: RankedEntry[] = [];
          snapshot.forEach((child) => {
            const entry = child.val() as LeaderboardEntry;
            rows.push({ ...entry, key: child.key as string, rank: 0 });
          });
          rows.sort((a, b) => a.time - b.time);
          rows.forEach((r, i) => (r.rank = i + 1));
          result[size] = rows;
        } catch (error) {
          console.error(`[Admin] Erreur leaderboard grid_${size}:`, error);
          result[size] = [];
        }
      })
    );
    return result;
  }

  /** Lit les métadonnées de tous les niveaux générés en cache (public). */
  async getAllLevelsMeta(): Promise<LevelMeta[]> {
    if (!this.isAvailable || !this.db) return [];
    try {
      const snapshot = await get(ref(this.db, "generated_levels_v1"));
      if (!snapshot.exists()) return [];
      const all = snapshot.val();
      return Object.entries(all).map(([key, v]) => {
        const data = v as any;
        return {
          key,
          gridSize: data.gridSize,
          complexity: data.complexity ?? "unknown",
          createdAt: data.createdAt ?? 0,
        };
      });
    } catch (error) {
      console.error("[Admin] Erreur lecture niveaux:", error);
      return [];
    }
  }

  /** S'abonne en temps réel au détail des joueurs connectés (presence). */
  subscribePresenceDetailed(callback: (entries: PresenceEntry[]) => void): () => void {
    const db = this.db;
    if (!this.isAvailable || !db) {
      callback([]);
      return () => {};
    }
    const presenceRef = ref(db, "presence/users");
    const unsubscribe = onValue(
      presenceRef,
      (snapshot) => {
        if (!snapshot.exists()) {
          callback([]);
          return;
        }
        const val = snapshot.val() as Record<string, { timestamp?: number }>;
        const entries: PresenceEntry[] = Object.entries(val).map(([uid, v]) => ({
          uid,
          timestamp: v?.timestamp ?? 0,
        }));
        callback(entries);
      },
      (error) => {
        console.error("[Admin] Erreur presence:", error);
        callback([]);
      }
    );
    return unsubscribe;
  }

  /**
   * Lit l'arbre `users` de TOUS les joueurs (réservé admin) en une seule requête :
   * progression (solved_levels) ET victoires attribuées (games_won / wins_by_grid).
   * Lecture volumineuse : à déclencher à la demande, pas au chargement.
   */
  async getAllUsersStats(): Promise<UsersStats> {
    if (!this.isAvailable || !this.db || !this.auth?.currentUser) return { solved: [], wins: [] };
    try {
      const snapshot = await get(ref(this.db, "users"));
      if (!snapshot.exists()) return { solved: [], wins: [] };

      const solved: SolvedRecord[] = [];
      const wins: UserWin[] = [];
      const users = snapshot.val() as Record<
        string,
        {
          solved_levels?: Record<string, { timestamp?: number }>;
          games_won?: number;
          wins_by_grid?: Record<string, number>;
        }
      >;

      for (const [uid, data] of Object.entries(users)) {
        const solvedLevels = data?.solved_levels;
        if (solvedLevels) {
          for (const [levelKey, v] of Object.entries(solvedLevels)) {
            solved.push({ uid, levelKey, timestamp: v?.timestamp ?? 0 });
          }
        }
        const gamesWon = typeof data?.games_won === "number" ? data.games_won : 0;
        if (gamesWon > 0 || data?.wins_by_grid) {
          const byGrid: Record<number, number> = {};
          for (const [size, n] of Object.entries(data?.wins_by_grid ?? {})) {
            byGrid[Number(size)] = typeof n === "number" ? n : 0;
          }
          wins.push({ uid, gamesWon, byGrid });
        }
      }

      return { solved, wins };
    } catch (error) {
      console.error("[Admin] Erreur lecture users (droits insuffisants ?):", error);
      throw error;
    }
  }

  /**
   * Convertit un niveau stocké en GameState
   */
  convertToGameState(storedLevel: StoredLevel): GameState {
    const regions = storedLevel.regions.map((storedRegion) => ({
      id: storedRegion.id,
      color: REGION_COLORS[storedRegion.id % REGION_COLORS.length],
      cells: storedRegion.cells,
      hasQueen: false,
      queenPosition: storedRegion.queenPosition,
    }));

    // Pré-construire une Map cellule→région pour O(1) lookup
    const cellToRegion = new Map<string, { id: number; color: string }>();
    for (const region of regions) {
      for (const cell of region.cells) {
        cellToRegion.set(`${cell.row}-${cell.col}`, {
          id: region.id,
          color: region.color,
        });
      }
    }

    const board = Array(storedLevel.gridSize)
      .fill(null)
      .map(() => Array(storedLevel.gridSize).fill(null));

    for (let row = 0; row < storedLevel.gridSize; row++) {
      for (let col = 0; col < storedLevel.gridSize; col++) {
        const regionInfo = cellToRegion.get(`${row}-${col}`);

        board[row][col] = {
          row,
          col,
          regionId: regionInfo?.id ?? 0,
          regionColor: regionInfo?.color ?? REGION_COLORS[0],
          state: "empty",
          isHighlighted: false,
          isConflict: false,
        };
      }
    }

    return {
      board,
      regions,
      gridSize: storedLevel.gridSize,
      queensPlaced: 0,
      queensRequired: storedLevel.gridSize,
      isCompleted: false,
      moveCount: 0,
      solution: regions.map((r) => r.queenPosition),
      levelKey: storedLevel.key,
    };
  }
}

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  databaseURL: import.meta.env.VITE_FIREBASE_DATABASE_URL,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

export const levelStorage = new LevelStorage(firebaseConfig);

import { RankedEntry } from "./game";

/** Un joueur actuellement connecté (nœud presence/users/{uid}) */
export interface PresenceEntry {
  uid: string;
  /** Timestamp (ms) de la dernière mise en ligne */
  timestamp: number;
}

/** Métadonnées d'un niveau généré stocké (generated_levels_v1) */
export interface LevelMeta {
  key: string;
  gridSize: number;
  complexity: string;
  createdAt: number;
}

/** Une entrée solved_levels d'un joueur (lecture admin globale) */
export interface SolvedRecord {
  uid: string;
  levelKey: string;
  timestamp: number;
}

/** Victoires attribuées à un joueur (users/{uid}/games_won + wins_by_grid) */
export interface UserWin {
  uid: string;
  gamesWon: number;
  byGrid: Record<number, number>;
}

/** Agrégat de la lecture admin de l'arbre users (une seule lecture) */
export interface UsersStats {
  solved: SolvedRecord[];
  wins: UserWin[];
}

/** Leaderboards complets, par taille de grille */
export type AllLeaderboards = Record<number, RankedEntry[]>;

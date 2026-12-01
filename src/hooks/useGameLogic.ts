import { useState, useCallback, useRef, useEffect } from 'react';
import { GameState, SaveScoreResult, ProgressiveHint } from '../types/game';
import { updateConflicts, validateCompleteGameState, getPlacedQueens, computeProgressiveHint } from '../lib/rules';
import { resetGameBoard } from '../utils/gameUtils';
import { levelStorage } from '../utils/levelStorage';
import { requestClientLevel } from '../utils/generatorClient';

const EMPTY_GAME_STATE: GameState = {
  board: [],
  regions: [],
  gridSize: 6,
  queensPlaced: 0,
  queensRequired: 6,
  isCompleted: false,
  moveCount: 0,
};

const GRID_SIZE_STORAGE_KEY = 'queens-game-grid-size';

// Paramètres du système d'indice
const HINT_COOLDOWN_S = 10; // délai entre deux indices (secondes)

// Pénalité affichée sur le bouton selon le palier courant (le palier réel peut différer,
// ex. une erreur détectée coûte moins). Voir HINT_PENALTIES dans rules.ts.
const displayedPenaltyForStage = (stage: number): number =>
  stage <= 0 ? 5 : stage === 1 ? 10 : 15;

const getInitialGridSize = (): number => {
  const saved = localStorage.getItem(GRID_SIZE_STORAGE_KEY);
  if (saved) {
    const size = parseInt(saved, 10);
    if (size >= 5 && size <= 12) {
      return size;
    }
  }
  return 6;
};

export function useGameLogic(initialGridSize?: number) {
  const startingSize = initialGridSize || getInitialGridSize();

  const [gameState, setGameState] = useState<GameState>({
    ...EMPTY_GAME_STATE,
    gridSize: startingSize,
    queensRequired: startingSize,
  });
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Système d'indice progressif
  const [hint, setHint] = useState<ProgressiveHint | null>(null);
  const [hintStage, setHintStage] = useState(0); // 0 → élimination, 1 → déduction, 2+ → révélation
  const [hintCooldown, setHintCooldown] = useState(0); // secondes restantes (0 = prêt)
  const [hintsUsed, setHintsUsed] = useState(0);
  const hintCooldownRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Timer via useRef — indépendant du state du jeu
  const [gameTime, setGameTime] = useState(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const startTimer = useCallback(() => {
    if (timerRef.current) return;
    timerRef.current = setInterval(() => {
      setGameTime(prev => prev + 1);
    }, 1000);
  }, []);

  const stopTimer = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const resetTimer = useCallback(() => {
    stopTimer();
    setGameTime(0);
  }, [stopTimer]);

  // Cleanup timer on unmount
  useEffect(() => {
    return () => {
      if (timerRef.current) {
        clearInterval(timerRef.current);
      }
    };
  }, []);

  // Démarrer le timer dès que la grille est visible (chargement terminé)
  useEffect(() => {
    if (!isLoading && gameState.board.length > 0 && !gameState.isCompleted) {
      startTimer();
    }
  }, [isLoading, gameState.board.length, gameState.isCompleted, startTimer]);

  // Stop timer on completion (pas de sauvegarde automatique, l'utilisateur doit entrer son nom)
  useEffect(() => {
    if (gameState.isCompleted) {
      stopTimer();
    }
  }, [gameState.isCompleted, stopTimer]);

  // Incrémenter le compteur de victoires à la complétion
  const hasIncrementedVictory = useRef(false);

  useEffect(() => {
    if (gameState.isCompleted && gameState.board.length > 0) {
      // Guard contre StrictMode + éviter double increment
      if (!hasIncrementedVictory.current) {
        hasIncrementedVictory.current = true;

        // Incrémenter compteur global + attribuer la victoire au joueur
        levelStorage.incrementGamesWon(gameState.gridSize);

        // Marquer niveau comme résolu
        if (gameState.levelKey) {
          levelStorage.markLevelAsSolved(gameState.levelKey);
        }
      }
    }
  }, [gameState.isCompleted, gameState.board.length, gameState.levelKey, gameState.gridSize]);

  // Reset guard on new level
  useEffect(() => {
    if (!isLoading) {
      hasIncrementedVictory.current = false;
    }
  }, [isLoading]);

  // Démarre le cooldown d'indice via un unique interval (évite toute fuite/accumulation)
  const startHintCooldown = useCallback(() => {
    if (hintCooldownRef.current) clearInterval(hintCooldownRef.current);
    setHintCooldown(HINT_COOLDOWN_S);
    hintCooldownRef.current = setInterval(() => {
      setHintCooldown(prev => {
        if (prev <= 1) {
          if (hintCooldownRef.current) {
            clearInterval(hintCooldownRef.current);
            hintCooldownRef.current = null;
          }
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
  }, []);

  // Nettoyage de l'interval de cooldown au démontage
  useEffect(() => {
    return () => {
      if (hintCooldownRef.current) clearInterval(hintCooldownRef.current);
    };
  }, []);

  // Effacer l'indice affiché et remettre les paliers à zéro quand une reine bouge
  useEffect(() => {
    setHint(null);
    setHintStage(0);
  }, [gameState.queensPlaced]);

  // Anti-course : ignore les chargements obsolètes si l'utilisateur enchaîne les clics.
  const loadIdRef = useRef(0);

  // Chargement d'un niveau : génération client (Web Worker) d'abord, repli Firebase.
  const loadLevel = useCallback(async (gridSize: number) => {
    const loadId = ++loadIdRef.current;
    setIsLoading(true);
    setError(null);
    resetTimer();

    // Réinitialiser l'état d'indice pour le nouveau niveau
    if (hintCooldownRef.current) {
      clearInterval(hintCooldownRef.current);
      hintCooldownRef.current = null;
    }
    setHint(null);
    setHintStage(0);
    setHintCooldown(0);
    setHintsUsed(0);

    try {
      // 1. Génération 100 % client (hors thread principal). Instantané ≤10, rapide 11-12.
      const generated = await requestClientLevel(gridSize);
      if (loadIdRef.current !== loadId) return; // un chargement plus récent a pris le relais
      if (generated) {
        setGameState(generated);
        return;
      }

      // 2. Repli Firebase si le budget de génération a été dépassé (grandes grilles).
      const storedLevel = await levelStorage.getRandomLevel(gridSize);
      if (loadIdRef.current !== loadId) return;
      if (storedLevel) {
        setGameState(levelStorage.convertToGameState(storedLevel));
        return;
      }

      setError(`Impossible de générer un niveau ${gridSize}x${gridSize}`);
    } catch (err) {
      if (loadIdRef.current !== loadId) return;
      setError('Erreur lors du chargement du niveau');
      console.error('Level loading error:', err);
    } finally {
      if (loadIdRef.current === loadId) setIsLoading(false);
    }
  }, [resetTimer]);

  // Chargement initial
  useEffect(() => {
    loadLevel(startingSize);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Clic sur une cellule — UN SEUL setGameState, validation synchrone
  const handleCellClick = useCallback((row: number, col: number) => {
    if (isLoading) return;

    setGameState(prevState => {
      if (prevState.isCompleted) return prevState;

      // Clone intelligent : seule la cellule cliquée est dupliquée
      const newBoard = prevState.board.map((boardRow, r) =>
        boardRow.map((cell, c) => {
          if (r === row && c === col) return { ...cell };
          return cell;
        })
      );

      const cell = newBoard[row][col];

      // Cycle : empty → marked → queen → empty
      switch (cell.state) {
        case 'empty':
          cell.state = 'marked';
          break;
        case 'marked':
          cell.state = 'queen';
          break;
        case 'queen':
          cell.state = 'empty';
          break;
      }

      // Compter les reines et mettre à jour les régions en une passe
      let queensPlaced = 0;
      const regionIndexMap = new Map<number, number>();
      const newRegions = prevState.regions.map((region, idx) => {
        regionIndexMap.set(region.id, idx);
        return {
          ...region,
          hasQueen: false,
          queenPosition: undefined as { row: number; col: number } | undefined,
        };
      });

      for (let r = 0; r < prevState.gridSize; r++) {
        for (let c = 0; c < prevState.gridSize; c++) {
          if (newBoard[r][c].state === 'queen') {
            queensPlaced++;
            const regionIdx = regionIndexMap.get(newBoard[r][c].regionId);
            if (regionIdx !== undefined) {
              newRegions[regionIdx].hasQueen = true;
              newRegions[regionIdx].queenPosition = { row: r, col: c };
            }
          }
        }
      }

      // Validation synchrone des conflits
      let validatedBoard = newBoard;
      if (queensPlaced > 0) {
        validatedBoard = updateConflicts(newBoard, newRegions);
      } else {
        // Nettoyer les flags de conflit quand il n'y a plus de reines
        validatedBoard = newBoard.map(boardRow =>
          boardRow.map(c => ({
            ...c,
            isConflict: false,
            isInConflictLine: false,
            isInConflictColumn: false,
            isInConflictRegion: false,
            isAroundConflictQueen: false,
          }))
        );
      }

      // Vérification synchrone de la complétion
      let isCompleted = false;
      if (queensPlaced === prevState.gridSize) {
        const queens = getPlacedQueens(validatedBoard);
        const result = validateCompleteGameState(queens, newRegions, prevState.gridSize);
        isCompleted = result.isValid;
      }

      return {
        ...prevState,
        board: validatedBoard,
        regions: newRegions,
        queensPlaced,
        isCompleted,
        moveCount: prevState.moveCount + 1,
      };
    });
  }, [isLoading]);

  // Marquage rapide d'une croix (❌) — utilisé par le glisser (souris/tactile) et le clic droit.
  //   'mark'   : pose une croix sur une case vide (no-op sinon) — pose en série
  //   'unmark' : retire une croix sur une case barrée (no-op sinon) — effacement en série
  //   'toggle' : bascule vide ↔ barrée (laisse les reines intactes) — clic droit
  // Ne touche jamais aux reines : le cycle complet reste géré par handleCellClick.
  const markCell = useCallback(
    (row: number, col: number, action: 'mark' | 'unmark' | 'toggle' = 'mark') => {
      if (isLoading) return;

      setGameState(prevState => {
        if (prevState.isCompleted) return prevState;

        const current = prevState.board[row][col].state;
        let next: 'empty' | 'marked' | null = null;
        switch (action) {
          case 'mark':
            if (current === 'empty') next = 'marked';
            break;
          case 'unmark':
            if (current === 'marked') next = 'empty';
            break;
          case 'toggle':
            if (current === 'empty') next = 'marked';
            else if (current === 'marked') next = 'empty';
            break;
        }
        if (next === null) return prevState; // aucun changement (reine ou état déjà bon)

        const newBoard = prevState.board.map((boardRow, r) =>
          boardRow.map((cell, c) => {
            if (r === row && c === col) return { ...cell, state: next as 'empty' | 'marked' };
            return cell;
          })
        );

        return {
          ...prevState,
          board: newBoard,
          moveCount: prevState.moveCount + 1,
        };
      });
    },
    [isLoading]
  );

  // Indice progressif : erreur joueur → zones interdites → déduction → révélation.
  // Ne pénalise que si utilisé ; cooldown pour éviter le spam ; pénalité selon le palier.
  const showHint = useCallback(() => {
    if (isLoading || hintCooldown > 0) return;
    if (gameState.isCompleted || gameState.board.length === 0) return;

    const result = computeProgressiveHint(
      gameState.board,
      gameState.regions,
      gameState.gridSize,
      gameState.solution,
      hintStage
    );
    if (!result) return; // rien à suggérer (grille déjà résolue)

    setHint(result);
    setGameTime(prev => prev + result.penalty);
    setHintsUsed(n => n + 1);

    // Monter d'un palier vers l'aide suivante ; erreur et révélation ne consomment pas la progression
    if (result.level === 'elimination') setHintStage(s => Math.max(s, 1));
    else if (result.level === 'deduction') setHintStage(s => Math.max(s, 2));

    startHintCooldown();
  }, [
    isLoading,
    hintCooldown,
    gameState.isCompleted,
    gameState.board,
    gameState.regions,
    gameState.gridSize,
    gameState.solution,
    hintStage,
    startHintCooldown,
  ]);

  // Masquer manuellement l'indice affiché (bouton fermer de la bannière)
  const dismissHint = useCallback(() => setHint(null), []);

  // Reset du jeu (même niveau) - le timer continue
  const resetGame = useCallback(() => {
    setGameState(prevState => resetGameBoard(prevState));
    setHint(null);
    setHintStage(0);
    // Le timer continue de tourner, on ne le reset pas
  }, []);

  // Nouveau jeu (charge un nouveau niveau)
  const newGame = useCallback(async (gridSize?: number) => {
    const size = gridSize || gameState.gridSize;
    await loadLevel(size);
  }, [gameState.gridSize, loadLevel]);

  // Changement de taille de grille
  const changeGridSizeOnly = useCallback(async (gridSize: number) => {
    localStorage.setItem(GRID_SIZE_STORAGE_KEY, String(gridSize));
    await loadLevel(gridSize);
  }, [loadLevel]);

  // Sauvegarde du score avec nom du joueur
  const saveScore = useCallback(async (playerName: string): Promise<SaveScoreResult> => {
    if (!gameState.isCompleted) return { status: 'error', time: gameTime };

    return await levelStorage.saveScore(
      gameState.gridSize,
      gameTime,
      playerName
    );
  }, [gameState.isCompleted, gameState.gridSize, gameTime]);

  return {
    gameState,
    handleCellClick,
    markCell,
    resetGame,
    newGame,
    changeGridSizeOnly,
    saveScore,
    gameTime,
    isLoading,
    isGenerating: isLoading,
    error,
    // Indice progressif
    showHint,
    dismissHint,
    hint,
    hintCooldown,
    hintsUsed,
    hintPenalty: displayedPenaltyForStage(hintStage),
  };
}

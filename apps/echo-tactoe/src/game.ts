/** Tic-tac-toe rules. Pure: no I/O, no clock. Cells are 0..8, row by row. */
export type Mark = "X" | "O";
export type Board = readonly (Mark | null)[];
export type Outcome = Mark | "draw" | null;

export const LINES: readonly (readonly [number, number, number])[] = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 3, 6], [1, 4, 7], [2, 5, 8],
  [0, 4, 8], [2, 4, 6],
];

export const emptyBoard = (): Board => Array<Mark | null>(9).fill(null);

/** Whose turn it is after `moveCount` moves. X always starts. */
export const turnAfter = (moveCount: number): Mark => (moveCount % 2 === 0 ? "X" : "O");

export function winningLine(board: Board): readonly [number, number, number] | null {
  for (const l of LINES) {
    const m = board[l[0]];
    if (m && m === board[l[1]] && m === board[l[2]]) return l;
  }
  return null;
}

export function outcome(board: Board): Outcome {
  const l = winningLine(board);
  if (l) return board[l[0]]!;
  return board.every((c) => c !== null) ? "draw" : null;
}

/** The board after `mark` plays `cell`, or null if the move is illegal. Never mutates `board`. */
export function applyMove(board: Board, cell: number, mark: Mark): Board | null {
  if (!Number.isInteger(cell) || cell < 0 || cell > 8 || board[cell] !== null || outcome(board) !== null) return null;
  const next = board.slice();
  next[cell] = mark;
  return next;
}

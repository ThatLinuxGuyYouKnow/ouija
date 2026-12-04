import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { applyMove, emptyBoard, LINES, outcome, turnAfter, winningLine, type Board } from "../src/index.js";
import { runs } from "./config.js";

/** Plays cells in order, alternating X/O, stopping at the first illegal move. */
function play(cells: number[]): { board: Board; played: number } {
  let board = emptyBoard();
  let played = 0;
  for (const c of cells) {
    const next = applyMove(board, c, turnAfter(played));
    if (!next) break;
    board = next;
    played++;
  }
  return { board, played };
}

describe("slice 1: game rules", () => {
  it("an empty board has no outcome and X starts", () => {
    expect(outcome(emptyBoard())).toBeNull();
    expect(turnAfter(0)).toBe("X");
    expect(turnAfter(1)).toBe("O");
  });

  it("each of the 8 lines wins for the mark that fills it", () => {
    for (const l of LINES) {
      const b = emptyBoard().slice();
      for (const c of l) b[c] = "O";
      expect(outcome(b)).toBe("O");
      expect(winningLine(b)).toEqual(l);
    }
  });

  it("a known full board with no line is a draw", () => {
    const b = ["X", "O", "X", "X", "O", "O", "O", "X", "X"] as const;
    expect(outcome(b)).toBe("draw");
  });

  it("rejects occupied cells, out-of-range cells and moves after the game ended", () => {
    const b = applyMove(emptyBoard(), 4, "X")!;
    expect(applyMove(b, 4, "O")).toBeNull();
    expect(applyMove(b, 9, "O")).toBeNull();
    expect(applyMove(b, -1, "O")).toBeNull();
    expect(applyMove(b, 1.5, "O")).toBeNull();
    expect(play([0, 3, 1, 4, 2, 5]).played).toBe(5); // X won on move 5; 6th rejected
  });

  it("applyMove never mutates its input board", () => {
    const b = emptyBoard();
    const frozen = JSON.stringify(b);
    applyMove(b, 0, "X");
    expect(JSON.stringify(b)).toBe(frozen);
  });

  it("any sequence of legal moves: marks placed equals moves played, X count - O count is 0 or 1, and a draw only when full", () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 8 }), { maxLength: 20 }), (cells) => {
        const { board, played } = play(cells);
        const x = board.filter((c) => c === "X").length;
        const o = board.filter((c) => c === "O").length;
        expect(x + o).toBe(played);
        expect(x - o).toBeGreaterThanOrEqual(0);
        expect(x - o).toBeLessThanOrEqual(1);
        if (outcome(board) === "draw") expect(played).toBe(9);
      }),
      { numRuns: runs(300) },
    );
  });
});

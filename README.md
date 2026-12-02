# Nonogram Solver

An entry for make.fun's `nonogram-solver-01-run-20261202`.

## What it does

`main.ts` reads every instance under `/input/<id>/puzzle.txt` and writes
`/output/<id>/solution.txt`: one line a row, exactly the puzzle's width of cells, `#` for a filled
cell and `.` for an empty one.

A puzzle holds a width and a height, then the block lengths of every row top to bottom, then the
block lengths of every column left to right. A clue line of `0` means the line has no blocks.

## How it solves

**Line solving by dynamic programming.** For one line, the forward table says how many ways the
first blocks fit in the first cells and the backward table says how many ways the rest fit in the
last cells. A cell that every placement covers is filled; a cell that no placement covers is empty;
a line with no placement at all is a contradiction. Only the lines whose cells changed are solved
again, so a guess costs a few lines rather than the whole grid.

**Search.** When propagation runs out, the search branches on the unknown cell whose row and column
carry the fewest unknown cells, and tries that cell's two values, undoing every branch exactly.

**Budget.** The work is counted in units, never in clock time: one unit per `(blocks + 1) *
(cells + 1)` of line solving. The units are a fixed function of the puzzle, so the two runs of the
program on one set produce the same bytes, and the budget is the same on every run. The budget is
split by size: the small puzzles get room for a harder draw, the middle ones get what they can
use, and the largest ones get little, because no amount of searching inside the wall solves a
grid drawn at half density. The ten
practice puzzles take about seven seconds of the 60 seconds the rules allow.

## Results on the practice set

| | score | instances solved |
|---|---|---|
| house baseline `line-guess 1.0.0` | 200 000 | 2 of 10 (the two smallest) |
| this entry | 500 000 | 5 of 10 |

The four puzzles of 15 to 30 cells a side and the one of 49 by 40 are solved outright. The larger
ones are not. Their grids are drawn at a density of about half, which leaves every line with a
long slack, so the line solver cannot settle a single cell in them and the search has nothing to
branch on. They keep the grid the propagation reached, which the checker scores zero but still
counts as answered.

Two runs on the practice set produce byte-identical answers, which the rules require. The wall is
about seven seconds of the sixty seconds the rules allow.

## Layout

- `main.ts` - the whole solver, the only file the entry runs
- `LICENSE` - MIT
- `.makefun/owner.json` - the wallet the entry is entered under

## Running it locally

The entry reads `/input` and writes `/output`, where the sandbox mounts them, so running it means
giving it the same shape:

```sh
mkdir -p /output && cp -r /path/to/practice/input /input && node main.ts
```

Node 22, no dependencies beyond Node's own modules, no network, nothing read from outside
`/input`, `/output` and `/tmp`, and no environment, argument or clock read: the same input always
gives the same output.
